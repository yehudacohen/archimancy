import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applicationPostgresRetainedMigrationClientArgumentsForTest } from '../src/postgres-retained-migration-executor.js';
import { executeApplicationPostgresRetainedMigrationPsql } from '../src/postgres-retained-migration-psql.js';

const serverName = 'database.neutral.svc';
let directory: string;
let declared: string;
let unrelated: string;
let server: Server;
let port: number;
/** Startup messages the server read after a completed TLS handshake. */
const startups: string[] = [];

function selfSignedAuthority(name: string): { readonly key: Buffer; readonly cert: string } {
  const keyPath = join(directory, `${name}-key.pem`);
  const certPath = join(directory, `${name}-cert.pem`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-subj', `/CN=${serverName}`, '-addext', `subjectAltName=DNS:${serverName}`], { stdio: 'ignore' });
  return { key: readFileSync(keyPath), cert: readFileSync(certPath, 'utf8') };
}

/** A TLS-required PostgreSQL endpoint: it accepts only an SSLRequest, then answers the startup with 28P01. */
function tlsRequiredServer(identity: { readonly key: Buffer; readonly cert: string }): Server {
  return createServer((socket: Socket) => {
    socket.once('data', request => {
      if (request.length !== 8 || request.readInt32BE(4) !== 80877103) { socket.destroy(); return; }
      socket.write('S');
      const secure = new TLSSocket(socket, { isServer: true, key: identity.key, cert: identity.cert });
      secure.on('error', () => secure.destroy());
      secure.once('data', startup => {
        startups.push(startup.subarray(8).toString('utf8').split('\0').filter(Boolean).join(' '));
        const fields = Buffer.from('SFATAL\0VFATAL\0C28P01\0Mpassword authentication failed\0\0', 'utf8');
        const message = Buffer.alloc(5 + fields.length);
        message.write('E', 0);
        message.writeInt32BE(4 + fields.length, 1);
        fields.copy(message, 5);
        secure.end(message);
      });
    });
    socket.on('error', () => socket.destroy());
  });
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'archimancy-postgres-tls-'));
  const identity = selfSignedAuthority('server');
  declared = identity.cert;
  unrelated = selfSignedAuthority('unrelated').cert;
  server = tlsRequiredServer(identity);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing the TLS server port');
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

const connection = () => `postgres://selected:secret@127.0.0.1:${port}/application?sslmode=require`;

it('reaches a TLS-required server through the declared CA with postgres-js, and refuses an unrelated CA', async () => {
  const connect = async (certificateAuthority: string) => {
    const sql = postgres(applicationPostgresRetainedMigrationClientArgumentsForTest(connection(),
      { certificateAuthority, serverName }).options);
    try { return await sql`SELECT 1`.then(() => 'connected', (error: unknown) => error); } finally { await sql.end({ timeout: 0 }); }
  };
  startups.length = 0;
  // The handshake completed and the server read the startup; it then refused the password.
  expect(await connect(declared)).toMatchObject({ code: '28P01' });
  expect(startups).toEqual([expect.stringContaining('user selected database application')]);
  const refused = await connect(unrelated);
  expect(refused).toBeInstanceOf(Error);
  expect(refused).not.toMatchObject({ code: '28P01' });
  expect(startups).toHaveLength(1);
  // An encrypted URI never runs without a declared authority, and is never downgraded.
  expect(() => applicationPostgresRetainedMigrationClientArgumentsForTest(connection()))
    .toThrow('POSTGRES_RETAINED_MIGRATION_TLS_AUTHORITY_REQUIRED');
});

it('reaches the same server through the declared CA with psql, and refuses an unrelated CA', async () => {
  startups.length = 0;
  await expect(executeApplicationPostgresRetainedMigrationPsql('SELECT 1;\n', connection(), undefined,
    { certificateAuthority: declared, serverName })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_FAILED');
  expect(startups).toEqual([expect.stringContaining('user selected database application')]);
  await expect(executeApplicationPostgresRetainedMigrationPsql('SELECT 1;\n', connection(), undefined,
    { certificateAuthority: unrelated, serverName })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_FAILED');
  expect(startups).toHaveLength(1);
  await expect(executeApplicationPostgresRetainedMigrationPsql('SELECT 1;\n', connection()))
    .rejects.toThrow('POSTGRES_RETAINED_MIGRATION_TLS_AUTHORITY_REQUIRED');
}, 30_000);
