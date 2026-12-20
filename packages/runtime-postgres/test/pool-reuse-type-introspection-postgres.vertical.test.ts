import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { createApplicationPostgresSql } from '../src/sql.js';

const run = promisify(execFile);

function resolvePostgresBinaries(): string | undefined {
  const configured = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
  if (configured && existsSync(join(configured, 'initdb')) && existsSync(join(configured, 'pg_ctl'))) {
    return configured;
  }
  const candidates = [
    ...(process.env.PATH?.split(':') ?? []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const directory of candidates) {
    if (!directory) continue;
    if (existsSync(join(directory, 'initdb')) && existsSync(join(directory, 'pg_ctl'))) {
      return directory;
    }
  }
  return undefined;
}

const postgresBinaries = resolvePostgresBinaries();

async function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (!address || typeof address === 'string') reject(new Error('Missing ephemeral port'));
        else resolve(address.port);
      });
    });
  });
}

async function startDisposablePostgres(binaries: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-pool-reuse-pg-')));
  const data = join(root, 'data');
  const logFile = join(root, 'postgres.log');
  const pg = (name: string, args: string[]) => run(join(binaries, name), args, {
    timeout: 30_000,
    env: { PATH: `${binaries}:${dirname(binaries)}`, LC_ALL: 'C' },
  });
  await mkdir(data, { recursive: true });
  const port = await reservePort();
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  await pg('pg_ctl', [
    '-D',
    data,
    '-l',
    logFile,
    '-o',
    `-h 127.0.0.1 -k '' -p ${port} -c log_statement=all -c max_connections=32`,
    '-w',
    'start',
  ]);
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  return {
    url,
    logFile,
    async stop() {
      await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

describe('PostgreSQL process-scoped pool connection reuse', () => {
  let server: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;

  afterAll(async () => {
    await server?.stop();
  });

  const maybeIt = postgresBinaries ? it : it.skip;

  maybeIt('reuses pooled connections across repeated queries and transactions without repeating pg_type introspection on real PostgreSQL', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const pool = createApplicationPostgresSql(server.url, { max: 2, prepare: false });
    try {
      // Run 30 sequential + concurrent operations through the shared process-scoped pool.
      for (let round = 0; round < 10; round += 1) {
        const [a, b] = await Promise.all([
          pool.unsafe('SELECT $1::int AS n', [round]),
          pool.begin(async (tx) => tx.unsafe('SELECT $1::int AS n', [round + 100])),
        ]);
        expect(Number(a[0]?.n)).toBe(round);
        expect(Number(b[0]?.n)).toBe(round + 100);
      }
      for (let step = 0; step < 10; step += 1) {
        const rows = await pool.unsafe('SELECT $1::int AS n', [step]);
        expect(Number(rows[0]?.n)).toBe(step);
      }
      const logText = await readFile(server.logFile, 'utf8');
      const typeFetches = (logText.match(/select b\.oid, b\.typarray/giu) ?? []).length;
      // At most one type-catalog fetch per connection slot in the pool (max: 2),
      // never once per operation across the 30 repeated operations.
      expect(typeFetches).toBeGreaterThanOrEqual(1);
      expect(typeFetches).toBeLessThanOrEqual(2);
    } finally {
      await pool.end({ timeout: 2 }).catch(() => {});
    }
  });
});
