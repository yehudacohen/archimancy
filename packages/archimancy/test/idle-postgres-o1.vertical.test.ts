// typecast-file-boundary: PGlite query adapter bridges WASM PostgreSQL into the ApplicationPostgresSql runtime contract for EXPLAIN plan verification.
import { PGlite } from '@electric-sql/pglite';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { applicationModelMigrationSql } from '../src/application-models.js';
import {
  app,
  applicationRelationalFrameworkMigrationSql,
  enforcePostgresApplicationStreamRetention,
  event,
  postgres,
  trustedContext,
} from '../src/index.js';
import {
  ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL,
  maintainPostgresCommandBookkeeping,
  compactPostgresModelChanges,
  computeIdlePollDelayMs,
  createAdaptiveIdlePoller,
  observePostgresOutboxLag,
  relayPostgresEventOutbox,
  subscribePostgresNotifyWakeup,
} from '../src/processor-runtime.js';
import { type } from '../src/dsl.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

interface PlanNode {
  readonly 'Node Type'?: string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'Actual Rows'?: number;
  readonly 'Actual Loops'?: number;
  readonly Plans?: readonly PlanNode[];
}

function explainedPlan(result: { readonly rows: readonly { readonly 'QUERY PLAN': readonly { readonly Plan: PlanNode }[] }[] }): PlanNode {
  const plan = result.rows[0]?.['QUERY PLAN'][0]?.Plan;
  if (!plan) throw new Error('EXPLAIN returned no plan.');
  return plan;
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [root];
  for (const child of root.Plans ?? []) {
    nodes.push(...collectPlanNodes(child));
  }
  return nodes;
}

function pgliteSqlAdapter(engine: PGlite): ApplicationPostgresSql & { endCalls: number } {
  let endCalls = 0;
  const tx: ApplicationPostgresTransactionSql = {
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      const result = await engine.query<Record<string, unknown>>(query, [...parameters]);
      return result.rows;
    },
    json(value: unknown) {
      return JSON.stringify(value);
    },
  };
  return {
    get endCalls() {
      return endCalls;
    },
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      const result = await engine.query<Record<string, unknown>>(query, [...parameters]);
      return result.rows;
    },
    async begin<TResult>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>) {
      await engine.exec('BEGIN');
      try {
        const result = await operation(tx);
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
    json(value: unknown) {
      return JSON.stringify(value);
    },
    async end() {
      endCalls += 1;
    },
  };
}

describe('Idle PostgreSQL O(1) indexing, compaction, and adaptive backoff', () => {
  test('maintains O(1) indexed idle scans with 2,000+ historical rows across outbox, inbox, model changes, and stream retention', async () => {
    const engine = new PGlite();
    try {
      const items = pgTable('neutral_items', {
        id: text('id').primaryKey(),
        tenantId: text('tenant_id').notNull(),
        title: text('title').notNull(),
      });
      const application = app('neutral-idle-o1', { namespace: 'neutral-idle' });
      const database = application.database.postgres('main', {
        schema: { items },
        access: postgres.rls({ context: trustedContext('tenantId', { schema: type('string') }), column: 'tenantId' }),
      });
      const Item = application.model(items, { name: 'Item', database });
      await engine.exec('CREATE TABLE neutral_items (id text PRIMARY KEY, tenant_id text NOT NULL, title text NOT NULL);');
      await engine.exec(applicationRelationalFrameworkMigrationSql(database, [Item]));
      await engine.exec(applicationModelMigrationSql({
        name: 'Item',
        tableName: 'neutral_items',
        provider: 'postgres',
        database: 'main',
        clusterName: 'main',
        secretName: 'main-app',
        secretKey: 'uri',
        connectionEnvName: 'ARCHIMANCY_DB_MAIN_URL',
        constraints: [],
        indexes: [],
        retention: { mode: 'retain' },
      }));

      // Seed 2,000 historical completed/published rows across all bookkeeping tables.
      await engine.exec(`
        INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at)
        SELECT 'scope-' || g, 'binding.item.update', 'Item', 'item-' || g, 'idem-' || g, 'msg-' || g, '{}'::jsonb,
               now() - interval '5 minutes'
        FROM generate_series(1, 2000) AS g;

        INSERT INTO archimancy_command_results (scope, output, error, model_revision, model_snapshot, model_deleted, completed_at)
        SELECT 'scope-' || g, '{}'::jsonb, NULL, 'rev-' || g, '{}'::jsonb, false, now() - interval '5 minutes'
        FROM generate_series(1, 2000) AS g;

        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at)
        SELECT 'evt-' || g, 'scope-' || g, 'items.updated', 'v1', 'item-' || g,
               jsonb_build_object('id', 'evt-' || g, 'contract', jsonb_build_object('name', 'items.updated', 'version', 'v1'), 'payload', '{}'::jsonb),
               '{}'::jsonb, now() - interval '4 minutes', now() - interval '5 minutes'
        FROM generate_series(1, 2000) AS g;

        INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, revision, context_digest, changed_fields, recorded_at, shared_copy)
        SELECT g, 'Item', 'update', to_jsonb('item-' || g), 'rev-' || g, 'digest-a', '["title"]'::jsonb,
               now() - interval '2 hours', false
        FROM generate_series(1, 2000) AS g;

        UPDATE archimancy_model_change_commit_frontier SET position = 2000 WHERE singleton = true;

        INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
        SELECT 'pub-' || g, 'items.updated', 'v1', 'item-' || g, '{}'::jsonb, '{}'::jsonb, 'digest-a', now() - interval '1 minute'
        FROM generate_series(1, 2000) AS g;

        ANALYZE archimancy_command_inbox;
        ANALYZE archimancy_command_results;
        ANALYZE archimancy_event_outbox;
        ANALYZE archimancy_command_outbox;
        ANALYZE archimancy_model_changes;
        ANALYZE archimancy_public_stream_events;
      `);

      // 1. Idle outbox relay query must use partial deliverable index and scan 0 rows (no Seq Scan).
      const outboxExplain = await engine.query<{ 'QUERY PLAN': readonly { Plan: PlanNode }[] }>(
        `EXPLAIN (ANALYZE, FORMAT JSON)
         SELECT id, envelope FROM archimancy_event_outbox
         WHERE published_at IS NULL
           AND refusal IS NULL
           AND (envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'
         ORDER BY created_at, id LIMIT 100`,
      );
      const outboxNodes = collectPlanNodes(explainedPlan(outboxExplain));
      expect(outboxNodes.some((node) => node['Node Type'] === 'Seq Scan')).toBe(false);
      expect(outboxNodes[0]?.['Actual Rows']).toBe(0);

      // 2. Idle command inbox cleanup query must use composite cleanup index (no Seq Scan on inbox or outbox).
      const inboxExplain = await engine.query<{ 'QUERY PLAN': readonly { Plan: PlanNode }[] }>(
        `EXPLAIN (ANALYZE, FORMAT JSON)
         SELECT inbox.scope FROM archimancy_command_inbox inbox
         WHERE inbox.binding_id = ANY($1::text[])
           AND inbox.received_at < now() - make_interval(secs => 3600)
           AND EXISTS (SELECT 1 FROM archimancy_command_results result WHERE result.scope = inbox.scope)
           AND NOT EXISTS (SELECT 1 FROM archimancy_event_outbox event_outbox WHERE event_outbox.scope = inbox.scope AND (event_outbox.published_at IS NULL OR event_outbox.published_at >= now() - make_interval(secs => 3600)))
           AND NOT EXISTS (SELECT 1 FROM archimancy_command_outbox command_outbox WHERE command_outbox.scope = inbox.scope AND (command_outbox.published_at IS NULL OR command_outbox.published_at >= now() - make_interval(secs => 3600)))
         ORDER BY inbox.received_at, inbox.scope LIMIT 1000`,
        [['binding.item.update']],
      );
      const inboxNodes = collectPlanNodes(explainedPlan(inboxExplain));
      expect(inboxNodes.some((node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'archimancy_command_inbox')).toBe(false);
      expect(inboxNodes[0]?.['Actual Rows']).toBe(0);

      // 3. Idle search changes query on 2,000 rows must use O(1) LATERAL index probes (zero Seq Scan on archimancy_model_changes).
      const changesExplain = await engine.query<{ 'QUERY PLAN': readonly { Plan: PlanNode }[] }>(
        `EXPLAIN (ANALYZE, FORMAT JSON)
         SELECT
           "frontier"."position" AS high_watermark,
           GREATEST(
             COALESCE("retention_floor_probe"."floor", "frontier"."position" + 1),
             COALESCE("retention_invalidation_probe"."invalidation_position" + 1, 0)
           ) AS retention_floor,
           "changes"."sequence",
           "changes"."commit_position"
         FROM "archimancy_model_change_commit_frontier" AS "frontier"
         LEFT JOIN LATERAL (
           SELECT MIN("first_row"."commit_position") AS floor
           FROM unnest(ARRAY['Item']::text[]) AS "target"("model")
           LEFT JOIN LATERAL (
             SELECT "retained"."commit_position"
             FROM "archimancy_model_changes" AS "retained"
             WHERE "retained"."model" = "target"."model"
             ORDER BY "retained"."commit_position" ASC
             LIMIT 1
           ) AS "first_row" ON true
         ) AS "retention_floor_probe" ON true
         LEFT JOIN LATERAL (
           SELECT MAX("inv_row"."commit_position") AS invalidation_position
           FROM unnest(ARRAY['Item']::text[]) AS "target"("model")
           LEFT JOIN LATERAL (
             SELECT "retained"."commit_position"
             FROM "archimancy_model_changes" AS "retained"
             WHERE "retained"."model" = "target"."model"
               AND "retained"."operation" IN ('invalidate', 'reset')
               AND NOT "retained"."shared_copy"
               AND ("retained"."identity" IS NULL OR "retained"."identity" = 'null'::jsonb)
             ORDER BY "retained"."commit_position" DESC
             LIMIT 1
           ) AS "inv_row" ON true
         ) AS "retention_invalidation_probe" ON true
         LEFT JOIN LATERAL (
           SELECT "candidate".*
           FROM "archimancy_model_changes" AS "candidate"
           WHERE "candidate"."commit_position" > $1
             AND "candidate"."model" IN ('Item')
             AND NOT "candidate"."shared_copy"
           ORDER BY "candidate"."commit_position", "candidate"."sequence"
           LIMIT $2
         ) AS "changes" ON true
         WHERE "frontier"."singleton" = true
         ORDER BY "changes"."commit_position", "changes"."sequence"`,
        [2000, 250],
      );
      const changesNodes = collectPlanNodes(explainedPlan(changesExplain));
      expect(changesNodes.some((node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'archimancy_model_changes')).toBe(false);
      const scannedModelChangeRows = changesNodes
        .filter((node) => node['Relation Name'] === 'archimancy_model_changes')
        .reduce((sum, node) => sum + (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1), 0);
      expect(scannedModelChangeRows).toBeLessThanOrEqual(2);

      // 4. Pooled sql reuse on relay, lag, cleanup, retention, and cursor-aware model-changes compaction.
      const sql = pgliteSqlAdapter(engine);
      const relay = await relayPostgresEventOutbox({
        sql,
        eventLog: {
          async publish() {
            throw new Error('Should not publish when no pending rows exist');
          },
        },
      });
      expect(relay).toEqual({ selected: 0, published: 0, duplicates: 0, messageIds: [] });

      const lag = await observePostgresOutboxLag({ sql });
      expect(lag.pendingEvents).toBe(0);
      expect(lag.pendingCommands).toBe(0);

      const cleanup = await maintainPostgresCommandBookkeeping({
        sql,
        bindingIds: ['binding.item.update'],
        daysAhead: 1,
        // Keep yesterday's empty partition created by the framework migration regardless of UTC hour.
        retention: { publishedOutboxWindowSeconds: 48 * 60 * 60 },
      });
      expect(cleanup).toEqual({ created: 0, dropped: [], retainedUnpublished: [], defaultPurged: 0 });

      // Cursor-aware model-changes compaction deletes strictly < safeBeforeCommitPosition in bounded batches.
      const compacted = await compactPostgresModelChanges({
        sql,
        safeBeforeCommitPosition: 1501,
        retentionSeconds: 3600,
        batchSize: 500,
      });
      expect(compacted.deleted).toBe(500);
      const remainingAboveCursor = await engine.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM archimancy_model_changes WHERE commit_position >= 1501',
      );
      expect(Number(remainingAboveCursor.rows[0]?.count)).toBe(500);

      // Stream retention precheck deletes 0 when within age and maxMessages limits without full scan.
      const retentionResult = await enforcePostgresApplicationStreamRetention({
        sql,
        stream: application.stream(event('items.updated.v1', { payload: type({}) }), {
          database,
          retention: { maxAgeSeconds: 3600, maxMessages: 5000 },
          partitionBy: () => 'p',
          authorize: async () => true,
        }),
      });
      expect(retentionResult.deleted).toBe(0);

      // Persistent sql pool was reused and never closed by any helper.
      expect(sql.endCalls).toBe(0);
    } finally {
      await engine.close();
    }
  }, 30_000);

  test('adaptive idle poller backs off exponentially with jitter and wakes immediately on NOTIFY / local writes', async () => {
    const low = [1, 2, 3, 4, 5, 6].map((n) => computeIdlePollDelayMs(n, { minMs: 250, maxMs: 5_000, random: () => 0 }));
    const high = [1, 2, 3, 4, 5, 6].map((n) => computeIdlePollDelayMs(n, { minMs: 250, maxMs: 5_000, random: () => 1 }));
    expect(low).toEqual([125, 250, 500, 1_000, 2_000, 2_500]);
    expect(high).toEqual([250, 500, 1_000, 2_000, 4_000, 5_000]);
    expect(computeIdlePollDelayMs(0, { minMs: 250, maxMs: 5_000 })).toBe(0);

    const poller = createAdaptiveIdlePoller({ minMs: 250, maxMs: 5_000, random: () => 1 });
    expect(poller.recordIdle()).toBe(250);
    expect(poller.recordIdle()).toBe(500);
    expect(poller.currentIdleCount()).toBe(2);

    // Simulate Postgres LISTEN/NOTIFY firing while worker is sleeping for 5s.
    let notifyCallback: (() => void) | undefined;
    let unlistened = false;
    const fakeListenSql = {
      async listen(channel: string, onNotify: () => void) {
        expect(channel).toBe(ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL);
        notifyCallback = onNotify;
        return { async unlisten() { unlistened = true; } };
      },
    };
    const subscription = await subscribePostgresNotifyWakeup(fakeListenSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => poller.wake());
    expect(subscription.active).toBe(true);

    const startedAt = Date.now();
    setTimeout(() => notifyCallback?.(), 15);
    const outcome = await poller.wait(5_000);
    expect(outcome).toBe('woken');
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(poller.currentIdleCount()).toBe(0);

    await subscription.close();
    expect(unlistened).toBe(true);

    // A transaction-mode pooler gives a connection no session: LISTEN would stay silent, so none is opened.
    let pooledListens = 0;
    const pooled = await subscribePostgresNotifyWakeup({ async listen() { pooledListens += 1; return { async unlisten() {} }; } },
      ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => undefined, { env: { ARCHIMANCY_POSTGRES_POOLING: 'transaction', ARCHIMANCY_PG_NOTIFY_WAKEUP: 'on' } });
    expect(pooled.active).toBe(false);
    expect(pooledListens).toBe(0);

    // Graceful fallback when sql driver has no .listen() method.
    const fallback = await subscribePostgresNotifyWakeup({}, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => undefined);
    expect(fallback.active).toBe(false);
    await fallback.close();

    // Process-wide LISTEN multiplexing: two subscribers sharing the same database key open strictly 1 LISTEN.
    let listenCalls = 0;
    let unlistenCalls = 0;
    let dispatch: (() => void) | undefined;
    const sharedSql = {
      async listen(_channel: string, onNotify: () => void) {
        listenCalls += 1;
        dispatch = onNotify;
        return { async unlisten() { unlistenCalls += 1; } };
      },
    };
    const wakes: string[] = [];
    const subA = await subscribePostgresNotifyWakeup(sharedSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => wakes.push('a'), { key: 'postgres://shared-db' });
    const subB = await subscribePostgresNotifyWakeup(sharedSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => wakes.push('b'), { key: 'postgres://shared-db' });
    expect(subA.active).toBe(true);
    expect(subB.active).toBe(true);
    expect(listenCalls).toBe(1);
    dispatch?.();
    expect(wakes).toEqual(['a', 'b']);
    await subA.close();
    expect(unlistenCalls).toBe(0);
    await subB.close();
    expect(unlistenCalls).toBe(1);

    // Group-member threads and ARCHIMANCY_PG_NOTIFY_WAKEUP=off skip LISTEN cleanly (0 extra connections).
    const grouped = await subscribePostgresNotifyWakeup(sharedSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => undefined, { key: 'postgres://group-db', groupMember: true });
    expect(grouped.active).toBe(false);
    expect(listenCalls).toBe(1);
    const disabledByEnv = await subscribePostgresNotifyWakeup(sharedSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => undefined, { key: 'postgres://env-db', env: { ARCHIMANCY_PG_NOTIFY_WAKEUP: 'off' } });
    expect(disabledByEnv.active).toBe(false);
    expect(listenCalls).toBe(1);

    // Fails open gracefully on PostgreSQL 53300 too_many_connections.
    const overloadedSql = {
      async listen() {
        throw Object.assign(new Error('sorry, too many clients already'), { code: '53300' });
      },
    };
    const failedOpen = await subscribePostgresNotifyWakeup(overloadedSql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => undefined, { key: 'postgres://overloaded-db' });
    expect(failedOpen.active).toBe(false);
    await failedOpen.close();
  });
});
