import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationCommandBookkeepingPostgresSchemaStatements } from '@archimancy/operations';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApplicationMessageEnvelope } from '../src/dsl.js';
import type { EventLogPublishAcknowledgement } from '../src/event-log-runtime.js';
import { observePostgresOutboxLag, relayPostgresEventOutbox } from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

const hasLocalPostgres =
  spawnSync('which', ['initdb'], { stdio: 'ignore' }).status === 0
  && spawnSync('which', ['postgres'], { stdio: 'ignore' }).status === 0;

interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'CTE Name'?: string;
  readonly 'Actual Loops'?: number;
  readonly 'Actual Rows'?: number;
  readonly 'Shared Hit Blocks'?: number;
  readonly Plans?: readonly PlanNode[];
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [];
  const visit = (node: PlanNode) => {
    nodes.push(node);
    for (const child of node.Plans ?? []) visit(child);
  };
  visit(root);
  return nodes;
}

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

describe.skipIf(!hasLocalPostgres)('event outbox refused_floors query plan on PostgreSQL', () => {
  let dataDir = '';
  let fixtureDayStartIso = '';
  let child: ReturnType<typeof spawn> | undefined;
  let sql: postgres.Sql | undefined;
  let holder: postgres.Sql | undefined;
  let adapter: ApplicationPostgresSql;
  let lastQuery = '';
  let lastParams: readonly unknown[] = [];

  const captureSql = (): ApplicationPostgresSql => ({
    unsafe: async (text, parameters = []) => {
      lastQuery = text;
      lastParams = parameters;
      return adapter.unsafe(text, parameters);
    },
    begin: adapter.begin,
    end: adapter.end,
  });

  const requireSql = (): postgres.Sql => {
    if (!sql) throw new Error('PostgreSQL client is not initialized.');
    return sql;
  };
  const requireHolder = (): postgres.Sql => {
    if (!holder) throw new Error('PostgreSQL holder client is not initialized.');
    return holder;
  };

  const explainCaptured = async (): Promise<{ readonly plan: PlanNode; readonly nodes: readonly PlanNode[] }> => {
    const rows = await requireSql().unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${lastQuery}`, [...lastParams] as postgres.ParameterOrJSON<never>[]); // typecast: forwards the captured query parameters directly to postgres.js EXPLAIN.
    const raw = rows[0]?.['QUERY PLAN'] as readonly { readonly Plan: PlanNode }[] | undefined; // typecast: PostgreSQL FORMAT JSON returns a single-element array wrapping the plan tree.
    const plan = raw?.[0]?.Plan;
    if (!plan) throw new Error('Expected EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) plan output.');
    return { plan, nodes: collectPlanNodes(plan) };
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'archimancy-outbox-plan-'));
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
      '-c', 'max_connections=20',
    ], { stdio: 'pipe' });
    child = proc;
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

    const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
    sql = postgres(url, { max: 2, onnotice: () => {} });
    holder = postgres(url, { max: 1, onnotice: () => {} });
    for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
      await sql.unsafe(statement);
    }
    // Capture yesterday's UTC partition start once so all fixture rows land in one daily partition
    // even across 00:00Z–06:00Z UTC (or if the suite itself crosses UTC midnight).
    const [dayRow] = await sql<{ day_start: string }[]>`
      SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 day')::text AS day_start
    `;
    const dayStart = dayRow?.day_start;
    if (!dayStart) throw new Error('Expected PostgreSQL UTC partition start timestamp.');
    fixtureDayStartIso = dayStart;
    adapter = {
      unsafe: async (text, parameters = []) =>
        (await requireSql().unsafe(text, [...parameters] as postgres.ParameterOrJSON<never>[])) as unknown as readonly Record<string, unknown>[], // typecast: postgres.js returns untyped rows matching ApplicationPostgresSql.
      begin: async () => {
        throw new Error('The event outbox relay runs no transaction.');
      },
      end: async () => {},
    };
  }, 30_000);

  afterAll(async () => {
    await holder?.unsafe('ROLLBACK').catch(() => {});
    await holder?.end({ timeout: 1 }).catch(() => {});
    await sql?.end({ timeout: 1 }).catch(() => {});
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('avoids deliverable_by_partition random heap fetches and skips refused_floors when refused count is zero', async () => {
    // Insert 20,000 rows as unpublished, hold an open snapshot so LP_DEAD cannot be set,
    // and mark them published in-place to match a busy unvacuumed production partition.
    await requireSql().unsafe(`
      INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at)
      SELECT
        'hist-' || g,
        'scope-hist-' || g,
        'neutral.changed',
        'v1',
        'pk-' || (g % 250),
        '{"id":"hist","kind":"event","contract":{"name":"neutral.changed","version":"v1"},"payload":{}}'::jsonb,
        '{}'::jsonb,
        NULL,
        ${`'${fixtureDayStartIso}'::timestamptz`} + ((g % 43200) || ' seconds')::interval
      FROM generate_series(1, 20000) g
    `);
    await requireHolder().unsafe('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await requireHolder().unsafe('SELECT count(*) FROM archimancy_event_outbox');
    await requireSql().unsafe('UPDATE archimancy_event_outbox SET published_at = now()');

    const lagEmpty = await observePostgresOutboxLag({ sql: captureSql() });
    expect(lagEmpty).toMatchObject({ pendingEvents: 0, pendingCommands: 0, refusedEvents: 0, heldEvents: 0 });
    const lagEmptyPlan = await explainCaptured();

    // Must not scan populated partitions sequentially.
    const seqScansOnPopulated = lagEmptyPlan.nodes.filter(
      (node) => node['Node Type'] === 'Seq Scan'
        && (node['Relation Name']?.startsWith('archimancy_event_outbox') ?? false)
        && (node['Actual Loops'] ?? 0) > 0
        && (node['Shared Hit Blocks'] ?? 0) > 0,
    );
    expect(seqScansOnPopulated).toEqual([]);

    // Must choose heap-correlated `created_at_id_idx` rather than `partition_key_created_at_id_idx`.
    const usedByPartitionIndex = lagEmptyPlan.nodes.some(
      (node) => (node['Index Name']?.includes('partition_key_created_at_id_idx') ?? false)
        && !(node['Index Name']?.includes('idx1') ?? false)
        && (node['Actual Loops'] ?? 0) > 0
        && (node['Shared Hit Blocks'] ?? 0) > 10,
    );
    expect(usedByPartitionIndex).toBe(false);

    // refused_floors CTE must never execute when refused_count = 0.
    const refusedFloorsExecuted = lagEmptyPlan.nodes.some(
      (node) => node['Node Type'] === 'CTE Scan'
        && node['CTE Name'] === 'refused_floors'
        && (node['Actual Loops'] ?? 0) > 0,
    );
    expect(refusedFloorsExecuted).toBe(false);

    // Insert 1 pending event on a healthy partition and verify exact lag and plan again.
    await requireSql().unsafe(`
      INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
      VALUES ('pending-healthy', 'scope-ph', 'neutral.changed', 'v1', 'pk-healthy', '{"id":"pending-healthy","kind":"event","contract":{"name":"neutral.changed","version":"v1"},"payload":{}}'::jsonb, '{}'::jsonb, ${`'${fixtureDayStartIso}'::timestamptz`} + interval '12 hours')
    `);
    const lagOne = await observePostgresOutboxLag({ sql: captureSql() });
    expect(lagOne).toMatchObject({ pendingEvents: 1, refusedEvents: 0, heldEvents: 0 });
    const lagOnePlan = await explainCaptured();
    expect(
      lagOnePlan.nodes.some(
        (node) => node['Node Type'] === 'CTE Scan'
          && node['CTE Name'] === 'refused_floors'
          && (node['Actual Loops'] ?? 0) > 0,
      ),
    ).toBe(false);

    await requireHolder().unsafe('ROLLBACK');
  });

  it('scopes probeSql refused_floors to probe partition keys and preserves head-of-line blocking', async () => {
    // Seed 200 refused rows (1% of the 20k partition) across 20 partitions and 1 pending row behind a refused head.
    // Note: at extreme refused fractions (> ~2% of a partition), PostgreSQL's independence assumption for
    // `published_at IS NULL AND refusal IS NULL` overestimates deliverable rows on un-limited lag scans.
    await requireSql().unsafe(`
      INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      SELECT
        'ref-' || g,
        'scope-ref-' || g,
        'neutral.changed',
        'v1',
        'pk-ref-' || (g % 20),
        jsonb_build_object('id', 'ref-' || g, 'kind', 'event', 'contract', jsonb_build_object('name', 'neutral.changed', 'version', 'v1'), 'payload', '{}'::jsonb),
        '{}'::jsonb,
        ${`'${fixtureDayStartIso}'::timestamptz`} + interval '11 hours 50 minutes' + (g || ' milliseconds')::interval,
        jsonb_build_object('code', 'archimancy-eventlog-message-refused', 'message', 'Refused')
      FROM generate_series(1, 200) g
    `);
    await requireSql().unsafe(`
      INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
      VALUES (
        'held-after-ref',
        'scope-held',
        'neutral.changed',
        'v1',
        'pk-ref-1',
        '{"id":"held-after-ref","kind":"event","contract":{"name":"neutral.changed","version":"v1"},"payload":{}}'::jsonb,
        '{}'::jsonb,
        ${`'${fixtureDayStartIso}'::timestamptz`} + interval '11 hours 59 minutes'
      )
    `);
    await requireSql().unsafe('VACUUM ANALYZE archimancy_event_outbox');

    // Observe lag with both refused and held rows present.
    const lag = await observePostgresOutboxLag({ sql: captureSql() });
    expect(lag).toMatchObject({ pendingEvents: 1, refusedEvents: 200, heldEvents: 1 });
    const lagPlan = await explainCaptured();
    expect(
      lagPlan.nodes.filter(
        (node) => node['Node Type'] === 'Seq Scan'
          && (node['Relation Name']?.startsWith('archimancy_event_outbox') ?? false)
          && (node['Actual Loops'] ?? 0) > 0
          && (node['Shared Hit Blocks'] ?? 0) > 0,
      ),
    ).toEqual([]);

    // Probe relay: delivers `pending-healthy` and holds `held-after-ref`, never scanning unrelated refused rows.
    const delivered: string[] = [];
    const log = {
      async publish(envelope: ApplicationMessageEnvelope<object>): Promise<EventLogPublishAcknowledgement> {
        delivered.push(envelope.id);
        return { stream: 'NEUTRAL', sequence: delivered.length, duplicate: false, subject: 'neutral.events', messageId: envelope.id };
      },
    };
    const result = await relayPostgresEventOutbox({ sql: captureSql(), eventLog: log });
    expect(result).toMatchObject({ published: 1, messageIds: ['pending-healthy'] });
    expect(delivered).toEqual(['pending-healthy']);

    // Check probeSql plan for the captured query (with rows reset to verify live EXPLAIN).
    await requireSql().unsafe("UPDATE archimancy_event_outbox SET published_at = NULL WHERE id = 'pending-healthy'");
    const probePlan = await explainCaptured();
    expect(
      probePlan.nodes.filter(
        (node) => node['Node Type'] === 'Seq Scan'
          && (node['Relation Name']?.startsWith('archimancy_event_outbox') ?? false)
          && (node['Actual Loops'] ?? 0) > 0
          && (node['Shared Hit Blocks'] ?? 0) > 0,
      ),
    ).toEqual([]);
    const refusedFloorScan = probePlan.nodes.find(
      (node) => node['Node Type'] === 'CTE Scan' && node['CTE Name'] === 'refused_floors',
    );
    expect(refusedFloorScan?.['Actual Rows'] ?? 0).toBeLessThanOrEqual(1);
  });
});
