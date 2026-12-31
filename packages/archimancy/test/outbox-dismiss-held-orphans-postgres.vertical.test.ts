// typecast-file-boundary: throwaway local PostgreSQL client shim adapts postgres.js tagged/unsafe calls for outbox recovery verification.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dismissUnrecoverableEventOutbox } from '../src/outbox-refusal.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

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
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-held-orphans-'));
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
    async stop() {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe.skipIf(!hasLocalPostgresBinaries())('dismissUnrecoverableEventOutbox includeHeldOrphans on real PostgreSQL', () => {
  let pg: Awaited<ReturnType<typeof startTempPostgres>> | undefined;
  let sql: postgres.Sql | undefined;

  beforeAll(async () => {
    pg = await startTempPostgres();
    sql = postgres(pg.url, { max: 2 });
    await sql.unsafe(`
      CREATE TABLE archimancy_event_outbox (
        id text NOT NULL,
        sequence bigint NOT NULL,
        scope text NOT NULL,
        contract_name text NOT NULL,
        contract_version text NOT NULL,
        partition_key text NOT NULL,
        envelope jsonb,
        payload jsonb,
        published_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        refusal jsonb,
        PRIMARY KEY (id, created_at)
      ) PARTITION BY RANGE (created_at);
      CREATE TABLE archimancy_event_outbox_p20260101 PARTITION OF archimancy_event_outbox
        FOR VALUES FROM ('2026-01-01T00:00:00.000Z') TO ('2026-01-02T00:00:00.000Z');
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL PRIMARY KEY,
        envelope jsonb NOT NULL,
        payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO archimancy_public_stream_events (id, envelope, payload)
      VALUES ('evt-live-stream', '{"id":"evt-live-stream"}'::jsonb, '{}'::jsonb);
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal)
      VALUES
        ('evt-refused', 1, 's1', 'item.changed', '1', 'p1', NULL, NULL, NULL, '2026-01-01T01:00:00.000Z', '{"code":"archimancy-eventlog-message-refused","message":"legacy refusal"}'::jsonb),
        ('evt-held-orphan', 2, 's2', 'item.changed', '1', 'p1', NULL, NULL, NULL, '2026-01-01T02:00:00.000Z', NULL),
        ('evt-held-inline', 3, 's3', 'item.changed', '1', 'p1', '{"id":"evt-held-inline"}'::jsonb, '{}'::jsonb, NULL, '2026-01-01T03:00:00.000Z', NULL),
        ('evt-live-stream', 4, 's4', 'item.changed', '1', 'p1', NULL, NULL, NULL, '2026-01-01T04:00:00.000Z', NULL);
    `);
  }, 30_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await pg?.stop();
  });

  it('keeps default behavior unchanged, dry-runs safely, and settles only held pointer orphans on opt-in apply', async () => {
    if (!sql) throw new Error('Expected PostgreSQL connection.');
    const db = sql;
    const client: Pick<ApplicationPostgresSql, 'unsafe' | 'begin'> = {
      unsafe: (query, parameters = []) => db.unsafe(query, [...parameters] as never),
      begin: async <TResult>(
        operation: Parameters<ApplicationPostgresSql['begin']>[0],
      ): Promise<TResult> =>
        // typecast: postgres.js types begin() with UnwrapPromiseArray<T> rather than generic TResult.
        (await db.begin((tx) =>
          operation({
            unsafe: (query, parameters = []) => tx.unsafe(query, [...parameters] as never),
            json: (value) => tx.json(value as never),
          }),
        )) as TResult,
    };

    // Default leaves held orphans untouched (matches only evt-refused).
    const defaultResult = await dismissUnrecoverableEventOutbox({ sql: client });
    expect(defaultResult.candidateCount).toBe(1);

    // Opt-in dry-run reports both evt-refused and evt-held-orphan with zero mutation.
    const dryRun = await dismissUnrecoverableEventOutbox({ sql: client, includeHeldOrphans: true });
    expect(dryRun.candidateCount).toBe(2);
    expect(dryRun.dismissedCount).toBe(0);
    expect(dryRun.skippedRecoverable).toBe(2);

    // Opt-in apply dismisses only evt-refused and evt-held-orphan with published_at = created_at.
    const applied = await dismissUnrecoverableEventOutbox({
      sql: client,
      includeHeldOrphans: true,
      apply: true,
      reason: 'neutral-cleanup',
    });
    expect(applied.dismissedIds).toEqual(['evt-refused', 'evt-held-orphan']);
    expect(applied.remaining).toBe(0);

    const rows = await sql<{ readonly id: string; readonly published_at: Date | null; readonly created_at: Date; readonly refusal: Record<string, unknown> | null }[]>`
      SELECT id, published_at, created_at, refusal FROM archimancy_event_outbox ORDER BY sequence
    `;
    expect(rows[0]?.published_at?.toISOString()).toBe(rows[0]?.created_at.toISOString());
    expect(rows[1]?.published_at?.toISOString()).toBe(rows[1]?.created_at.toISOString());
    expect(rows[1]?.refusal).toMatchObject({
      code: 'archimancy-eventlog-outbox-missing-stream-row',
      heldOrphan: true,
      dismissed: true,
      dismissedReason: 'neutral-cleanup',
    });
    expect(rows[2]?.published_at).toBeNull();
    expect(rows[3]?.published_at).toBeNull();
  }, 30_000);
});
