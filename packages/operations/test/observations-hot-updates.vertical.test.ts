import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import type { ApplicationAuthorityPostgresSql } from '../src/postgres.js';
import {
  PostgresApplicationOperationalObservationRepository,
  prepareApplicationOperationalObservationPostgres,
  rebuildLegacyObservationIndexesConcurrently,
} from '../src/observations.js';

const hasLocalPostgres =
  spawnSync('which', ['initdb'], { stdio: 'ignore' }).status === 0
  && spawnSync('which', ['postgres'], { stdio: 'ignore' }).status === 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate ephemeral TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

describe.skipIf(!hasLocalPostgres)('archimancy_operational_observations HOT updates and legacy migration', () => {
  it('migrates legacy indexed observed_at columns, applies fillfactor=70, keeps idle heartbeats HOT, and persists transitions immediately', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'archimancy-obs-hot-'));
    const port = await freePort();
    execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-sync'], { stdio: 'pipe' });
    const proc = spawn('postgres', [
      '-D', dataDir,
      '-p', String(port),
      '-k', '',
      '-h', '127.0.0.1',
      '-c', 'fsync=off',
      '-c', 'synchronous_commit=off',
      '-c', 'autovacuum=off',
      '-c', 'max_connections=10',
    ], { stdio: 'pipe' });

    let sql: postgres.Sql | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('PostgreSQL startup timed out.')), 10_000);
        proc.stderr?.on('data', (chunk: Buffer) => {
          if (chunk.toString().includes('ready to accept connections')) {
            clearTimeout(timer);
            resolve();
          }
        });
        proc.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`PostgreSQL exited before ready (${code}).`));
        });
      });

      sql = postgres(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 2, onnotice: () => {} });
      const pg = sql;
      const adapter: ApplicationAuthorityPostgresSql = {
        // typecast: postgres.js returns untyped rows matching ApplicationAuthorityPostgresSql.
        unsafe: async (text, parameters = []) => (await pg.unsafe(text, [...parameters] as postgres.ParameterOrJSON<never>[])) as unknown as readonly Record<string, unknown>[],
        begin: async <T>(handler: (transaction: ApplicationAuthorityPostgresSql) => Promise<T>): Promise<T> =>
          // typecast: postgres.js begin infers UnwrapPromiseArray<T>.
          pg.begin(async (tx) =>
            handler({
              // typecast: postgres.js transaction returns untyped rows matching ApplicationAuthorityPostgresSql.
              unsafe: async (text, parameters = []) => (await tx.unsafe(text, [...parameters] as postgres.ParameterOrJSON<never>[])) as unknown as readonly Record<string, unknown>[],
              begin: async () => {
                throw new Error('Nested transactions are unused in this test.');
              },
            }),
          ) as unknown as Promise<T>,
      };

      // Seed the legacy schema layout (no fillfactor, observed_at in both secondary indexes).
      await pg.unsafe(`CREATE TABLE archimancy_operational_observations (
        application text NOT NULL,
        id text NOT NULL,
        domain text NOT NULL,
        subject text NOT NULL,
        authority text NOT NULL,
        state text NOT NULL,
        reason text,
        source text NOT NULL,
        causal_id text,
        evidence jsonb NOT NULL,
        observed_at timestamptz NOT NULL,
        expires_at timestamptz,
        PRIMARY KEY (application, id)
      )`);
      await pg.unsafe(`CREATE INDEX archimancy_operational_observations_domain_state_idx
        ON archimancy_operational_observations (application, domain, state, observed_at)`);
      await pg.unsafe(`CREATE INDEX archimancy_operational_observations_subject_idx
        ON archimancy_operational_observations (application, subject, observed_at)`);

      // Startup SQL applies fillfactor=70 (SHARE UPDATE EXCLUSIVE) and leaves
      // legacy observed_at indexes untouched (zero blocking DROP/CREATE INDEX).
      await prepareApplicationOperationalObservationPostgres(adapter);
      await prepareApplicationOperationalObservationPostgres(adapter);

      const relOpts = await pg<{ reloptions: string[] | null }[]>`
        SELECT reloptions FROM pg_catalog.pg_class WHERE relname = 'archimancy_operational_observations'
      `;
      expect(relOpts[0]?.reloptions).toEqual(['fillfactor=70']);

      const afterStartupIndexes = await pg<{ relname: string; def: string }[]>`
        SELECT c.relname, pg_catalog.pg_get_indexdef(c.oid) AS def
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname LIKE 'archimancy_operational_observations_%_idx'
        ORDER BY c.relname
      `;
      expect(afterStartupIndexes.map((row) => row.relname)).toEqual([
        'archimancy_operational_observations_domain_state_idx',
        'archimancy_operational_observations_subject_idx',
      ]);

      // Calling the concurrent helper inside a transaction fails loudly.
      await expect(
        adapter.begin((tx) => rebuildLegacyObservationIndexesConcurrently(tx)),
      ).rejects.toThrow(/outside a transaction block/iu);

      // Out-of-transaction concurrent rebuild creates canonical *_hot_idx indexes
      // BEFORE dropping legacy *_idx indexes, then is a no-op on repeat calls.
      const rebuildResult = await rebuildLegacyObservationIndexesConcurrently(adapter);
      expect(rebuildResult).toEqual({
        created: [
          'archimancy_operational_observations_domain_state_hot_idx',
          'archimancy_operational_observations_subject_hot_idx',
        ],
        dropped: [
          'archimancy_operational_observations_domain_state_idx',
          'archimancy_operational_observations_subject_idx',
        ],
      });
      expect(await rebuildLegacyObservationIndexesConcurrently(adapter)).toEqual({
        created: [],
        dropped: [],
      });

      // Re-running startup SQL after concurrent rebuild creates zero duplicate indexes.
      await prepareApplicationOperationalObservationPostgres(adapter);

      const indexDefs = await pg<{ relname: string; def: string }[]>`
        SELECT c.relname, pg_catalog.pg_get_indexdef(c.oid) AS def
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname LIKE 'archimancy_operational_observations_%_idx'
        ORDER BY c.relname
      `;
      expect(indexDefs.map((row) => row.relname)).toEqual([
        'archimancy_operational_observations_domain_state_hot_idx',
        'archimancy_operational_observations_subject_hot_idx',
      ]);
      for (const index of indexDefs) {
        expect(index.def).not.toContain('observed_at');
      }

      const repo = new PostgresApplicationOperationalObservationRepository(adapter, 'neutral-app');
      const baseMs = Date.parse('2026-12-30T00:00:00.000Z');
      await repo.upsert({
        id: 'gateway:primary',
        domain: 'gateway',
        subject: 'primary',
        authority: 'provider',
        state: 'ready',
        source: 'neutral-gateway',
        evidence: {},
        observedAt: new Date(baseMs).toISOString(),
        expiresAt: new Date(baseMs + 90_000).toISOString(),
      });

      // Reset stats and run 20 idle heartbeat refreshes (each >= 30s apart so every one updates PostgreSQL).
      await pg.unsafe('SELECT pg_stat_clear_snapshot()');
      const beforeRows = await pg<{ upd: string; hot: string }[]>`
        SELECT n_tup_upd::text AS upd, n_tup_hot_upd::text AS hot
        FROM pg_stat_user_tables
        WHERE relname = 'archimancy_operational_observations'
      `;
      const beforeUpd = Number(beforeRows[0]?.upd ?? 0);
      const beforeHot = Number(beforeRows[0]?.hot ?? 0);

      for (let i = 1; i <= 20; i += 1) {
        const at = baseMs + i * 31_000;
        await repo.upsert({
          id: 'gateway:primary',
          domain: 'gateway',
          subject: 'primary',
          authority: 'provider',
          state: 'ready',
          source: 'neutral-gateway',
          evidence: {},
          observedAt: new Date(at).toISOString(),
          expiresAt: new Date(at + 90_000).toISOString(),
        });
      }

      await pg.unsafe('SELECT pg_stat_clear_snapshot()');
      // Statistics updates are visible reliably on the next query / brief flush.
      let deltaUpd = 0;
      let deltaHot = 0;
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        await pg.unsafe('SELECT pg_stat_force_next_flush()');
        const afterRows = await pg<{ upd: string; hot: string }[]>`
          SELECT n_tup_upd::text AS upd, n_tup_hot_upd::text AS hot
          FROM pg_stat_user_tables
          WHERE relname = 'archimancy_operational_observations'
        `;
        deltaUpd = Number(afterRows[0]?.upd ?? 0) - beforeUpd;
        deltaHot = Number(afterRows[0]?.hot ?? 0) - beforeHot;
        if (deltaUpd >= 20) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(deltaUpd).toBe(20);
      expect(deltaHot).toBe(20);

      // State transitions still persist immediately and surface in list() ordered by observed_at DESC.
      const degradedAt = baseMs + 20 * 31_000 + 5_000;
      await repo.upsert({
        id: 'gateway:primary',
        domain: 'gateway',
        subject: 'primary',
        authority: 'provider',
        state: 'degraded',
        reason: 'latency-spike',
        source: 'neutral-gateway',
        evidence: { p99Ms: 950 },
        observedAt: new Date(degradedAt).toISOString(),
        expiresAt: new Date(degradedAt + 90_000).toISOString(),
      });
      const listed = await repo.list({ domain: 'gateway', limit: 10 });
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ id: 'gateway:primary', state: 'degraded', reason: 'latency-spike' });
      // Fresh table path: creates fillfactor=70 and canonical *_hot_idx indexes directly.
      await pg.unsafe('DROP TABLE archimancy_operational_observations');
      await prepareApplicationOperationalObservationPostgres(adapter);
      const freshOpts = await pg<{ reloptions: string[] | null }[]>`
        SELECT reloptions FROM pg_catalog.pg_class WHERE relname = 'archimancy_operational_observations'
      `;
      expect(freshOpts[0]?.reloptions).toEqual(['fillfactor=70']);
      const freshIndexes = await pg<{ relname: string; def: string }[]>`
        SELECT c.relname, pg_catalog.pg_get_indexdef(c.oid) AS def
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname LIKE 'archimancy_operational_observations_%_idx'
        ORDER BY c.relname
      `;
      expect(freshIndexes.map((row) => row.relname)).toEqual([
        'archimancy_operational_observations_domain_state_hot_idx',
        'archimancy_operational_observations_subject_hot_idx',
      ]);
      for (const index of freshIndexes) {
        expect(index.def).not.toContain('observed_at');
      }
      expect(await rebuildLegacyObservationIndexesConcurrently(adapter)).toEqual({
        created: [],
        dropped: [],
      });
    } finally {
      await sql?.end({ timeout: 1 }).catch(() => {});
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('never drops an actively building invalid index and recovers cleanly on invalid leftovers or race errors', async () => {
    const statements: string[] = [];
    const activeBuildSql: Pick<ApplicationAuthorityPostgresSql, 'unsafe'> = {
      async unsafe(text, parameters = []) {
        statements.push(text);
        if (text.includes('pg_stat_progress_create_index')) {
          const name = String(parameters[0] ?? '');
          if (name.endsWith('_hot_idx')) {
            return [{ valid: false, building: true, definition: `CREATE INDEX ${name} ON archimancy_operational_observations (application)` }];
          }
          return [{ valid: true, building: false, definition: `CREATE INDEX ${name} ON archimancy_operational_observations (application, domain, state, observed_at)` }];
        }
        throw new Error(`Unexpected DDL during active build: ${text}`);
      },
    };
    expect(await rebuildLegacyObservationIndexesConcurrently(activeBuildSql)).toEqual({
      created: [],
      dropped: [],
    });
    expect(statements.every((stmt) => !stmt.includes('DROP INDEX'))).toBe(true);

    // Invalid leftover (building=false) is dropped concurrently before recreating, and 42P07 race is tolerated.
    const leftoverOps: string[] = [];
    let hotInspections = 0;
    const leftoverSql: Pick<ApplicationAuthorityPostgresSql, 'unsafe'> = {
      async unsafe(text, parameters = []) {
        if (text.includes('pg_stat_progress_create_index')) {
          const name = String(parameters[0] ?? '');
          if (name === 'archimancy_operational_observations_domain_state_hot_idx') {
            hotInspections += 1;
            return hotInspections === 1
              ? [{ valid: false, building: false, definition: 'INVALID' }]
              : [{ valid: true, building: false, definition: 'CREATE INDEX archimancy_operational_observations_domain_state_hot_idx ON archimancy_operational_observations (application, domain, state)' }];
          }
          if (name === 'archimancy_operational_observations_domain_state_idx') {
            return [{ valid: true, building: false, definition: 'CREATE INDEX archimancy_operational_observations_domain_state_idx ON archimancy_operational_observations (application, domain, state, observed_at)' }];
          }
          return [];
        }
        leftoverOps.push(text);
        if (text.startsWith('CREATE INDEX CONCURRENTLY')) {
          throw Object.assign(new Error('relation already exists'), { code: '42P07' });
        }
        return [];
      },
    };
    expect(await rebuildLegacyObservationIndexesConcurrently(leftoverSql)).toEqual({
      created: [],
      dropped: ['archimancy_operational_observations_domain_state_idx'],
    });
    expect(leftoverOps).toEqual([
      'DROP INDEX CONCURRENTLY IF EXISTS archimancy_operational_observations_domain_state_hot_idx',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS archimancy_operational_observations_domain_state_hot_idx ON archimancy_operational_observations (application, domain, state)',
      'DROP INDEX CONCURRENTLY IF EXISTS archimancy_operational_observations_domain_state_idx',
    ]);
  });
});
