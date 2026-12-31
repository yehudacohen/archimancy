// typecast-file-boundary: throwaway local PostgreSQL catalog queries and legacy schema upgrade checks.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applicationJobStorePostgresSchemaStatements,
  createPostgresApplicationJobStore,
} from '../src/job-store.js';
import {
  applicationQueryBatchStorePostgresSchemaStatements,
  createPostgresApplicationQueryBatchRuntime,
} from '../src/query-batch.js';

function hasLocalPostgresBinaries(): boolean {
  const initdb = spawnSync('initdb', ['--version'], { encoding: 'utf8' });
  const pg = spawnSync('postgres', ['--version'], { encoding: 'utf8' });
  return initdb.status === 0 && pg.status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Expected numeric TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function startTempPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-job-schema-upgrade-'));
  const dataDir = join(dir, 'data');
  await rm(dataDir, { recursive: true, force: true });
  const init = spawnSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    encoding: 'utf8',
  });
  if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
  const port = await freePort();
  const child = spawn('postgres', ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1', '-k', ''], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    const probe = postgres(url, { max: 1, connect_timeout: 1 });
    try {
      await probe`SELECT 1`;
      ready = true;
      await probe.end({ timeout: 1 });
      break;
    } catch {
      await probe.end({ timeout: 1 }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!ready) {
    child.kill('SIGTERM');
    throw new Error(`postgres failed to become ready: ${stderr}`);
  }
  return {
    url,
    port,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function createLegacyTables(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    DROP TABLE IF EXISTS archimancy_query_batch_receipts, archimancy_query_batch_items, archimancy_query_batch_scans, archimancy_job_runs, archimancy_public_stream_events CASCADE;
    CREATE TABLE archimancy_public_stream_events (id text PRIMARY KEY);
    CREATE TABLE archimancy_job_runs (
      application_id text NOT NULL,
      deployment_id text NOT NULL,
      run_id text NOT NULL,
      job_id text NOT NULL,
      admitted_at timestamptz NOT NULL,
      input jsonb NOT NULL,
      input_digest text NOT NULL,
      admission jsonb NOT NULL,
      phase text NOT NULL CHECK (phase IN ('queued', 'running', 'terminal')),
      attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
      maximum_attempts integer NOT NULL CHECK (maximum_attempts >= 1),
      available_at timestamptz NOT NULL,
      deadline timestamptz,
      idempotency_scope text,
      lease_owner text,
      lease_epoch integer NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
      lease_expires_at timestamptz,
      progress jsonb,
      progress_digest text,
      progress_expires_at timestamptz,
      cancellation jsonb,
      outcome jsonb,
      outcome_digest text,
      terminal_at timestamptz,
      result_expires_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (application_id, deployment_id, run_id),
      UNIQUE (application_id, deployment_id, idempotency_scope),
      CHECK ((phase = 'terminal') = (terminal_at IS NOT NULL)),
      CHECK (phase = 'terminal' OR outcome IS NULL)
    );
    CREATE TABLE archimancy_query_batch_scans (
      application_id text NOT NULL,
      deployment_id text NOT NULL,
      run_id text NOT NULL,
      selection_digest text NOT NULL,
      scan_id text PRIMARY KEY,
      consistency_mode text NOT NULL CHECK (consistency_mode = 'repeatableSnapshot'),
      consistency_revision text NOT NULL,
      batch_size integer NOT NULL CHECK (batch_size > 0),
      item_count integer NOT NULL CHECK (item_count >= 0),
      terminal_ordinal integer NOT NULL CHECK (terminal_ordinal >= 0),
      committed_ordinal integer NOT NULL DEFAULT -1 CHECK (committed_ordinal >= -1),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'succeeded')),
      expires_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (application_id, deployment_id, run_id, selection_digest)
    );
    CREATE TABLE archimancy_query_batch_items (
      scan_id text NOT NULL REFERENCES archimancy_query_batch_scans(scan_id) ON DELETE CASCADE,
      item_index integer NOT NULL CHECK (item_index >= 0),
      window_ordinal integer NOT NULL CHECK (window_ordinal >= 0),
      value jsonb NOT NULL,
      PRIMARY KEY (scan_id, item_index)
    );
    CREATE TABLE archimancy_query_batch_receipts (
      scan_id text NOT NULL REFERENCES archimancy_query_batch_scans(scan_id) ON DELETE CASCADE,
      window_ordinal integer NOT NULL CHECK (window_ordinal >= 0),
      window_id text NOT NULL,
      outcome text NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
      completed_at timestamptz NOT NULL,
      PRIMARY KEY (scan_id, window_ordinal)
    );
    INSERT INTO archimancy_query_batch_scans (
      application_id, deployment_id, run_id, selection_digest, scan_id,
      consistency_mode, consistency_revision, batch_size, item_count,
      terminal_ordinal, committed_ordinal, status, expires_at
    ) VALUES (
      'app', 'staging', 'run-legacy', 'digest-legacy', 'scan-legacy',
      'repeatableSnapshot', 'rev-1', 10, 0, 0, -1, 'active', now() + interval '1 hour'
    );
  `);
}

async function columnState(sql: postgres.Sql, table: string) {
  return sql<{ readonly attname: string; readonly attnotnull: boolean }[]>`
    SELECT attname, attnotnull
    FROM pg_catalog.pg_attribute
    WHERE attrelid = pg_catalog.to_regclass(${table})
      AND attnum > 0
      AND NOT attisdropped
    ORDER BY attname
  `;
}

async function indexNames(sql: postgres.Sql, table: string) {
  const rows = await sql<{ readonly indexname: string }[]>`
    SELECT indexname FROM pg_catalog.pg_indexes WHERE schemaname = current_schema() AND tablename = ${table} ORDER BY indexname
  `;
  return rows.map((row) => row.indexname);
}

describe.skipIf(!hasLocalPostgresBinaries())('job-store and query-batch legacy PostgreSQL schema upgrades', () => {
  let pg: Awaited<ReturnType<typeof startTempPostgres>> | undefined;
  let sql: postgres.Sql | undefined;

  beforeAll(async () => {
    pg = await startTempPostgres();
    sql = postgres(pg.url, { max: 4 });
  }, 30_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await pg?.stop();
  });

  it('upgrades legacy pre-existing tables via migration statement lists before creating intent_key index', async () => {
    if (!sql) throw new Error('Expected PostgreSQL connection.');
    await createLegacyTables(sql);

    for (const statement of applicationJobStorePostgresSchemaStatements) {
      await sql.unsafe(statement);
    }
    for (const statement of applicationQueryBatchStorePostgresSchemaStatements) {
      await sql.unsafe(statement);
    }

    const jobCols = (await columnState(sql, 'archimancy_job_runs')).map((row) => row.attname);
    for (const expected of ['events', 'intent_key', 'provider_dispatch', 'provider_execution', 'provider_cleanups']) {
      expect(jobCols).toContain(expected);
    }
    const jobIndexes = await indexNames(sql, 'archimancy_job_runs');
    expect(jobIndexes).toEqual(expect.arrayContaining([
      'archimancy_job_runs_intent',
      'archimancy_job_runs_legacy_intent',
      'archimancy_job_runs_claim',
    ]));

    const scanCols = new Map((await columnState(sql, 'archimancy_query_batch_scans')).map((row) => [row.attname, row.attnotnull]));
    expect(scanCols.get('active_fence')).toBe(true);
    expect(scanCols.get('admission_digest')).toBe(true);
    const [legacyScan] = await sql<{ readonly active_fence: string; readonly admission_digest: string }[]>`
      SELECT active_fence, admission_digest FROM archimancy_query_batch_scans WHERE scan_id = 'scan-legacy'
    `;
    expect(legacyScan).toEqual({
      active_fence: 'legacy-unfenced',
      admission_digest: 'legacy-unverified',
    });
    expect(await indexNames(sql, 'archimancy_query_batch_items')).toContain('archimancy_query_batch_items_window');
  }, 30_000);

  it('upgrades legacy tables in ensureJobStore/ensureQueryBatchStore and skips DDL for non-DDL roles once migrated', async () => {
    if (!sql || !pg) throw new Error('Expected PostgreSQL connection.');
    await createLegacyTables(sql);

    // 1. ensureJobStore does not return early when upgraded columns/indexes are missing.
    const jobStore = createPostgresApplicationJobStore({
      databaseUrl: pg.url,
      applicationId: 'app',
      deploymentId: 'staging',
    });
    try {
      await expect(jobStore.read('absent-run')).resolves.toBeUndefined();
    } finally {
      await jobStore.close();
    }
    const upgradedJobCols = (await columnState(sql, 'archimancy_job_runs')).map((row) => row.attname);
    for (const expected of ['events', 'intent_key', 'provider_dispatch', 'provider_execution', 'provider_cleanups']) {
      expect(upgradedJobCols).toContain(expected);
    }
    expect(await indexNames(sql, 'archimancy_job_runs')).toEqual(expect.arrayContaining([
      'archimancy_job_runs_intent',
      'archimancy_job_runs_legacy_intent',
      'archimancy_job_runs_claim',
    ]));

    // 2. ensureQueryBatchStore does not return early when active_fence/admission_digest are missing.
    const batchRuntime = createPostgresApplicationQueryBatchRuntime({
      databaseUrl: pg.url,
      applicationId: 'app',
      deploymentId: 'staging',
    });
    try {
      await expect(batchRuntime.prepare({
        runId: 'run-legacy',
        selection: { digest: 'digest-legacy' } as never,
        input: {},
        consistency: { mode: 'repeatableSnapshot' },
        batchSize: 10,
        executionFence: 'fence-2',
        authorityRevision: 'rev-1',
        trustedContext: {},
      })).rejects.toThrow(/QUERY_BATCH_ADMISSION_CONFLICT/u);
    } finally {
      await batchRuntime.close();
    }
    const scanCols = new Map((await columnState(sql, 'archimancy_query_batch_scans')).map((row) => [row.attname, row.attnotnull]));
    expect(scanCols.get('active_fence')).toBe(true);
    expect(scanCols.get('admission_digest')).toBe(true);

    // 3. A least-privilege login role without CREATE or ownership runs cleanly with zero DDL.
    await sql.unsafe(`
      DROP ROLE IF EXISTS archimancy_job_reader;
      CREATE ROLE archimancy_job_reader LOGIN PASSWORD 'neutral-pass' NOINHERIT;
      REVOKE CREATE ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO archimancy_job_reader;
      GRANT SELECT, INSERT, UPDATE, DELETE ON archimancy_job_runs, archimancy_public_stream_events,
        archimancy_query_batch_scans, archimancy_query_batch_items, archimancy_query_batch_receipts
        TO archimancy_job_reader;
    `);
    const restrictedUrl = `postgres://archimancy_job_reader:neutral-pass@127.0.0.1:${pg.port}/postgres`;
    const restrictedJobStore = createPostgresApplicationJobStore({
      databaseUrl: restrictedUrl,
      applicationId: 'app',
      deploymentId: 'staging',
    });
    try {
      await expect(restrictedJobStore.read('absent-run')).resolves.toBeUndefined();
    } finally {
      await restrictedJobStore.close();
    }
    const restrictedBatch = createPostgresApplicationQueryBatchRuntime({
      databaseUrl: restrictedUrl,
      applicationId: 'app',
      deploymentId: 'staging',
    });
    try {
      await expect(restrictedBatch.prepare({
        runId: 'run-legacy',
        selection: { digest: 'digest-legacy' } as never,
        input: {},
        consistency: { mode: 'repeatableSnapshot' },
        batchSize: 10,
        executionFence: 'fence-3',
        authorityRevision: 'rev-1',
        trustedContext: {},
      })).rejects.toThrow(/QUERY_BATCH_ADMISSION_CONFLICT/u);
    } finally {
      await restrictedBatch.close();
    }
  }, 30_000);
});
