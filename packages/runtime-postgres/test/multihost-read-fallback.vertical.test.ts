// Replica-preferring multi-host PostgreSQL connection strings (`-ro:5432,-r:5432`)
// run through `createApplicationPostgresQueryRuntime` and the shared pool's bounded
// multi-host `socket` dialer:
// - Fresh connections always prefer the standby (-ro) host first.
// - When -ro refuses connections (even under concurrent max > 1 demand), every pool
//   connection fails over immediately to -r with zero shared-retries backoff storm.
// - Once -ro recovers, fresh connections prefer -ro again.
// - When BOTH hosts refuse connections, queries reject promptly (no ECONNREFUSED
//   spin loop) and pool slots remain reusable once a host returns.
import { createServer } from 'node:net';
import { describe, expect, test } from 'vitest';
import {
  createApplicationPostgresMultiHostSocket,
  parseApplicationPostgresTcpConnection,
} from '../src/multihost-connection.js';
import { createApplicationPostgresQueryRuntime } from '../src/query-runtime.js';
import { startScriptedPostgresServer } from './fixtures/scripted-postgres-server.mjs';
import postgres from 'postgres';

interface ScriptedSession {
  readonly statements: string[];
  readonly socket: { destroy(): void };
}

interface ScriptedServer {
  readonly port: number;
  readonly sessions: ScriptedSession[];
  readonly server: { close(cb?: () => void): void };
}

async function closeServer(instance: ScriptedServer): Promise<void> {
  for (const session of instance.sessions) session.socket.destroy();
  await new Promise<void>((resolve) => {
    instance.server.close(() => resolve());
  });
}

async function reserveUnusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected TCP port');
  const { port } = address;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('multi-host replica-preferring PostgreSQL read connections', () => {
  test('prefers the first host, fails over concurrently on ECONNREFUSED, and snaps back after recovery via createApplicationPostgresQueryRuntime', async () => {
    let roServer: ScriptedServer = await startScriptedPostgresServer();
    const roPort = roServer.port;
    const rServer: ScriptedServer = await startScriptedPostgresServer();
    const rPort = rServer.port;
    const url = `postgresql://reader:secret@127.0.0.1:${roPort},127.0.0.1:${rPort}/app`;

    try {
      // 1. Both hosts healthy: query runtime connects exclusively to the first (-ro) host.
      const userStatements = (server: ScriptedServer) =>
        server.sessions.flatMap((session) => session.statements).filter((statement) => !statement.includes('pg_catalog.pg_type'));
      const healthy = createApplicationPostgresQueryRuntime(url);
      try {
        await healthy.client.unsafe('select 1');
        expect(userStatements(roServer)).toEqual(['select 1']);
        expect(rServer.sessions).toHaveLength(0);
      } finally {
        await healthy.client.end({ timeout: 1 });
      }

      // 2. First (-ro) host down from startup under concurrent max: 4 load:
      //    all 4 queries fail over promptly to -r with zero escalating backoff storm.
      await closeServer(roServer);
      const degradedOptions = {
        host: ['127.0.0.1'],
        port: [roPort],
        socket: createApplicationPostgresMultiHostSocket({
          hosts: ['127.0.0.1', '127.0.0.1'],
          ports: [roPort, rPort],
          connectTimeoutSeconds: 5,
        }),
        max: 4,
        prepare: false,
        fetch_types: false,
        connect_timeout: 5,
        idle_timeout: 0,
        onnotice: () => {},
      };
      // typecast: postgres.js supports paired host/port arrays and socket factories at runtime though its public Options type omits them.
      const degraded = postgres(url, degradedOptions as unknown as NonNullable<Parameters<typeof postgres>[1]>);
      try {
        const started = Date.now();
        await Promise.all([
          degraded.unsafe('select 21'),
          degraded.unsafe('select 22'),
          degraded.unsafe('select 23'),
          degraded.unsafe('select 24'),
        ]);
        const elapsedMs = Date.now() - started;
        expect(elapsedMs).toBeLessThan(1_000);
        const rStatements = rServer.sessions.flatMap((session) => session.statements).sort();
        expect(rStatements).toEqual(['select 21', 'select 22', 'select 23', 'select 24']);
      } finally {
        await degraded.end({ timeout: 1 });
      }

      // 3. After -ro recovers, a fresh query runtime prefers -ro again (not pinned to -r).
      roServer = await startScriptedPostgresServer({ port: roPort });
      const recovered = createApplicationPostgresQueryRuntime(`${url}?application_name=recovery-check`);
      try {
        await recovered.client.unsafe('select 3');
        expect(userStatements(roServer)).toEqual(['select 3']);
        expect(userStatements(rServer)).toHaveLength(4);
      } finally {
        await recovered.client.end({ timeout: 1 });
      }
    } finally {
      await closeServer(roServer).catch(() => {});
      await closeServer(rServer).catch(() => {});
    }
  });

  test('rejects promptly when both hosts refuse connections and recovers cleanly without leaking pool slots', async () => {
    const deadRoPort = await reserveUnusedPort();
    const deadRPort = await reserveUnusedPort();
    const url = `postgresql://reader:secret@127.0.0.1:${deadRoPort},127.0.0.1:${deadRPort}/app`;
    const deadOptions = {
      host: ['127.0.0.1'],
      port: [deadRoPort],
      socket: createApplicationPostgresMultiHostSocket({
        hosts: ['127.0.0.1', '127.0.0.1'],
        ports: [deadRoPort, deadRPort],
        connectTimeoutSeconds: 5,
      }),
      max: 1,
      prepare: false,
      fetch_types: false,
      connect_timeout: 5,
      idle_timeout: 0,
      onnotice: () => {},
    };
    // typecast: postgres.js supports paired host/port arrays and socket factories at runtime though its public Options type omits them.
    const sql = postgres(url, deadOptions as unknown as NonNullable<Parameters<typeof postgres>[1]>);

    let recoveredServer: ScriptedServer | undefined;
    try {
      const started = Date.now();
      await expect(sql.unsafe('select 1')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
      expect(Date.now() - started).toBeLessThan(1_000);

      // The single pool slot (max: 1) was returned to closed and serves work immediately once -r returns.
      recoveredServer = await startScriptedPostgresServer({ port: deadRPort });
      await sql.unsafe('select 2');
      expect(recoveredServer.sessions.flatMap((session) => session.statements)).toEqual(['select 2']);
    } finally {
      await sql.end({ timeout: 1 });
      if (recoveredServer) await closeServer(recoveredServer).catch(() => {});
    }
  });

  test('parses valid multi-host TCP URLs including IPv6 and rejects unsafe variants', () => {
    expect(parseApplicationPostgresTcpConnection('postgresql://reader:pw@ro.internal:5432,r.internal:5433/app?sslmode=require'))
      .toMatchObject({ hosts: ['ro.internal', 'r.internal'], ports: [5432, 5433], user: 'reader', database: 'app' });
    expect(parseApplicationPostgresTcpConnection('postgres://reader:pw@[::1]:5432,[::1]:5433/app'))
      .toMatchObject({ hosts: ['::1', '::1'], ports: [5432, 5433], user: 'reader', database: 'app' });

    for (const invalid of [
      'postgres://reader:pw@/tmp,r.internal:5432/app',
      'postgres://reader:pw@%2Ftmp,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:5432,/app',
      'postgres://reader:pw@,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:5432,,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:99999,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:0,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:abc,r.internal:5432/app',
      'postgres://reader:pw@ro.internal:,r.internal:5432/app',
    ]) {
      expect(() => parseApplicationPostgresTcpConnection(invalid)).toThrow('explicit TCP connection URL');
    }
  });
});
