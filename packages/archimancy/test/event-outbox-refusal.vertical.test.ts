// typecast-file-boundary: PGlite returns untyped rows from the fixed bookkeeping queries, as PostgreSQL does.
import { type ApplicationAuthorityPostgresSql, applicationCommandBookkeepingPostgresSchemaStatements, PostgresApplicationEventOutboxRefusalRepository } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplicationMessageEnvelope } from '../src/dsl.js';
import { ApplicationEventLogRefusalError } from '../src/event-log-refusal.js';
import type { EventLogPublishAcknowledgement } from '../src/event-log-runtime.js';
import { observePostgresOutboxLag, relayPostgresEventOutbox } from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

/** An event log that accepts every event except those `refuse` or `fail` name, and records what it took. */
function eventLog(options: { readonly refuse?: (id: string) => boolean; readonly fail?: (id: string) => boolean } = {}) {
  const attempts: string[] = [];
  const delivered: string[] = [];
  return {
    attempts,
    delivered,
    async publish(envelope: ApplicationMessageEnvelope<object>): Promise<EventLogPublishAcknowledgement> {
      attempts.push(envelope.id);
      if (options.refuse?.(envelope.id)) {
        throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', `the event log refused ${envelope.id}: over its message limit`);
      }
      if (options.fail?.(envelope.id)) throw new Error('neutral event log unavailable');
      delivered.push(envelope.id);
      return { stream: 'NEUTRAL', sequence: delivered.length, duplicate: false, subject: 'neutral.events', messageId: envelope.id };
    },
  };
}

describe('event outbox relay under a permanent event-log refusal', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;

  beforeEach(async () => {
    engine = new PGlite();
    for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) await engine.exec(statement);
    sql = {
      unsafe: async (text, parameters = []) => (await engine.query<Record<string, unknown>>(text, [...parameters])).rows,
      begin: async () => { throw new Error('The event outbox relay runs no transaction.'); },
      end: async () => {},
    };
  });

  afterEach(async () => {
    await engine.close();
  });

  const insertEvent = async (id: string, createdAt: string, partitionKey = id) => {
    const envelope = { id, kind: 'event', contract: { name: 'neutral.changed', version: 'v1' }, partitionKey, occurredAt: createdAt, payload: { id } };
    await engine.query(
      'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)',
      [id, `scope-${id}`, 'neutral.changed', 'v1', partitionKey, JSON.stringify(envelope), JSON.stringify(envelope.payload), createdAt],
    );
  };
  const row = async (id: string) =>
    (await engine.query<{ published_at: unknown; refusal: unknown }>('SELECT published_at, refusal FROM archimancy_event_outbox WHERE id = $1', [id])).rows[0];

  it('settles a refused event as refused and delivers the events behind it in other partitions', async () => {
    await insertEvent('event-refused', '2026-01-01T00:00:00.000Z');
    await insertEvent('event-behind', '2026-01-01T00:00:01.000Z');
    const log = eventLog({ refuse: id => id === 'event-refused' });

    const first = await relayPostgresEventOutbox({ sql, eventLog: log });
    expect(first).toMatchObject({ published: 1, messageIds: ['event-behind'], refused: [{ messageId: 'event-refused', code: 'archimancy-eventlog-message-refused' }] });
    expect(log.delivered).toEqual(['event-behind']);

    // The refusal stays on the row, which is not delivered and not retried: it waits for an operator.
    const refused = await row('event-refused');
    expect(refused?.published_at).toBeNull();
    expect(refused?.refusal).toEqual({ code: 'archimancy-eventlog-message-refused', message: 'archimancy-eventlog-message-refused: the event log refused event-refused: over its message limit' });
    await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ selected: 0, published: 0 });
    expect(log.attempts.filter(id => id === 'event-refused')).toHaveLength(1);

    // Lag counts what the relay still has to deliver; the refused event is reported on its own.
    await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ pendingEvents: 0, refusedEvents: 1 });
  });

  it('keeps retrying a transient failure in order until the event log takes it', async () => {
    await insertEvent('event-first', '2026-01-01T00:00:00.000Z', 'p1');
    await insertEvent('event-second', '2026-01-01T00:00:01.000Z', 'p1');
    let unavailable = true;
    const log = eventLog({ fail: () => unavailable });

    await expect(relayPostgresEventOutbox({ sql, eventLog: log })).rejects.toThrow('neutral event log unavailable');
    expect(await row('event-first')).toEqual({ published_at: null, refusal: null });
    await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ pendingEvents: 2, refusedEvents: 0 });

    unavailable = false;
    await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 2, messageIds: ['event-first', 'event-second'] });
    expect(log.delivered).toEqual(['event-first', 'event-second']);
    expect((await row('event-first'))?.published_at).not.toBeNull();
  });

  it('lets an operator replay a refused event after the fix, or dismiss it', async () => {
    await insertEvent('event-replayed', '2026-01-01T00:00:00.000Z');
    await insertEvent('event-dismissed', '2026-01-01T00:00:01.000Z');
    let refusing = true;
    const log = eventLog({ refuse: () => refusing });
    await relayPostgresEventOutbox({ sql, eventLog: log });
    // typecast: the PGlite adapter serves the repository's single-statement reads and updates like PostgreSQL.
    const refusals = new PostgresApplicationEventOutboxRefusalRepository(sql as unknown as ApplicationAuthorityPostgresSql);

    await expect(refusals.count()).resolves.toBe(2);
    await expect(refusals.list()).resolves.toEqual([
      expect.objectContaining({ eventId: 'event-replayed', contractName: 'neutral.changed', contractVersion: 'v1', partitionKey: 'event-replayed', heldEvents: 0, refusal: expect.objectContaining({ code: 'archimancy-eventlog-message-refused' }) }),
      expect.objectContaining({ eventId: 'event-dismissed' }),
    ]);

    // The event log is fixed: a replayed event goes back to the relay and is delivered under its own id.
    refusing = false;
    await expect(refusals.replay('event-replayed')).resolves.toBe(true);
    await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 1, messageIds: ['event-replayed'] });
    expect(log.delivered).toEqual(['event-replayed']);
    await expect(refusals.replay('event-replayed')).resolves.toBe(false);

    // A dismissed event is settled undelivered; it keeps its refusal and retention may now remove it.
    await expect(refusals.dismiss('event-dismissed')).resolves.toBe(true);
    const dismissed = await row('event-dismissed');
    expect(dismissed?.published_at).not.toBeNull();
    expect(dismissed?.refusal).toMatchObject({ code: 'archimancy-eventlog-message-refused' });
    await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ selected: 0 });
    await expect(refusals.count()).resolves.toBe(0);
    await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ pendingEvents: 0, refusedEvents: 0 });
  });

  describe('holding the events behind a refusal in its partition', () => {
    const a1 = 'aggregate-a-1';
    const a2 = 'aggregate-a-2';
    const a3 = 'aggregate-a-3';
    const b1 = 'aggregate-b-1';
    const insertEvents = async () => {
      await insertEvent(a1, '2026-01-01T00:00:00.000Z', 'aggregate-a');
      await insertEvent(a2, '2026-01-01T00:00:01.000Z', 'aggregate-a');
      await insertEvent(b1, '2026-01-01T00:00:02.000Z', 'aggregate-b');
    };
    // typecast: the PGlite adapter serves the repository's single-statement reads and updates like PostgreSQL.
    const repository = () => new PostgresApplicationEventOutboxRefusalRepository(sql as unknown as ApplicationAuthorityPostgresSql);

    it('holds the later events of a refused event\'s partition and delivers the other partitions', async () => {
      await insertEvents();
      const log = eventLog({ refuse: id => id === a1 });

      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 1, messageIds: [b1], refused: [{ messageId: a1 }] });
      expect(log.attempts).toEqual([a1, b1]);
      // The held event is not refused itself, and later relays leave it alone.
      expect(await row(a2)).toEqual({ published_at: null, refusal: null });
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ selected: 0 });
      expect(log.attempts).toEqual([a1, b1]);
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ pendingEvents: 0, refusedEvents: 1, heldEvents: 1 });
      await expect(repository().list()).resolves.toEqual([expect.objectContaining({ eventId: a1, partitionKey: 'aggregate-a', heldEvents: 1 })]);
    });

    it('holds an event added to the partition while its refusal stands', async () => {
      await insertEvents();
      const log = eventLog({ refuse: id => id === a1 });
      await relayPostgresEventOutbox({ sql, eventLog: log });

      await insertEvent(a3, '2026-01-01T00:00:03.000Z', 'aggregate-a');
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ selected: 0 });
      expect(log.attempts).toEqual([a1, b1]);
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ refusedEvents: 1, heldEvents: 2 });
      await expect(repository().list()).resolves.toEqual([expect.objectContaining({ eventId: a1, heldEvents: 2 })]);
    });

    it('delivers the refused event and then its held events in order on replay', async () => {
      await insertEvents();
      let refusing = true;
      const log = eventLog({ refuse: id => refusing && id === a1 });
      await relayPostgresEventOutbox({ sql, eventLog: log });
      await insertEvent(a3, '2026-01-01T00:00:03.000Z', 'aggregate-a');

      // Refused again on replay: the held events stay held.
      await expect(repository().replay(a1)).resolves.toBe(true);
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 0, refused: [{ messageId: a1 }] });
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ refusedEvents: 1, heldEvents: 2 });

      refusing = false;
      await expect(repository().replay(a1)).resolves.toBe(true);
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 3, messageIds: [a1, a2, a3] });
      expect(log.delivered).toEqual([b1, a1, a2, a3]);
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ pendingEvents: 0, refusedEvents: 0, heldEvents: 0 });
    });

    it('releases the held events when the refused event is dismissed', async () => {
      await insertEvents();
      const log = eventLog({ refuse: id => id === a1 });
      await relayPostgresEventOutbox({ sql, eventLog: log });

      await expect(repository().dismiss(a1)).resolves.toBe(true);
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({ published: 1, messageIds: [a2] });
      expect(log.delivered).toEqual([b1, a2]);
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({ refusedEvents: 0, heldEvents: 0 });
    });

    it('delivers earlier unrefused rows before a refused row on the same partition and holds only later rows', async () => {
      await insertEvent('aggregate-a-0', '2026-01-01T00:00:00.000Z', 'aggregate-a');
      await insertEvent('aggregate-a-1', '2026-01-01T00:00:01.000Z', 'aggregate-a');
      await insertEvent('aggregate-a-2', '2026-01-01T00:00:02.000Z', 'aggregate-a');
      await insertEvent('aggregate-b-1', '2026-01-01T00:00:03.000Z', 'aggregate-b');
      // Mark the middle row as already refused (simulating a pre-existing refusal behind an earlier unrefused row).
      await engine.query(
        'UPDATE archimancy_event_outbox SET refusal = $2::jsonb WHERE id = $1',
        ['aggregate-a-1', JSON.stringify({ code: 'archimancy-eventlog-message-refused', message: 'Permanent refusal.' })],
      );

      const log = eventLog();
      await expect(relayPostgresEventOutbox({ sql, eventLog: log })).resolves.toMatchObject({
        published: 2,
        messageIds: ['aggregate-a-0', 'aggregate-b-1'],
      });
      expect(log.delivered).toEqual(['aggregate-a-0', 'aggregate-b-1']);
      expect(await row('aggregate-a-2')).toEqual({ published_at: null, refusal: null });
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({
        pendingEvents: 0,
        refusedEvents: 1,
        heldEvents: 1,
      });
    });

    it('materializes refused floors once and defers public stream join past LIMIT', async () => {
      let capturedSql = '';
      const recordingSql: ApplicationPostgresSql = {
        unsafe: async (text, parameters = []) => {
          if (text.includes('refused_floors AS MATERIALIZED')) capturedSql = text;
          return sql.unsafe(text, parameters);
        },
        begin: sql.begin,
        end: sql.end,
      };
      await insertEvents();
      const log = eventLog({ refuse: id => id === a1 });
      await relayPostgresEventOutbox({ sql: recordingSql, eventLog: log });

      expect(capturedSql).toContain('refused_floors AS MATERIALIZED');
      expect(capturedSql).toContain('r.partition_key IN (SELECT p.partition_key FROM probe p)');
      expect(capturedSql).not.toContain('NOT EXISTS');
      expect(capturedSql.indexOf('LIMIT $1')).toBeLessThan(capturedSql.indexOf('archimancy_public_stream_events'));
      expect(capturedSql).not.toContain('stream.recorded_at');
      expect(capturedSql).not.toContain("interval '1 hour'");
    });

    it('preserves public-stream envelopes across UTC midnight, clock skew, and multi-day late processing', async () => {
      // Ensure explicit daily partitions across UTC midnight and multiple days apart.
      await engine.exec(`
        CREATE TABLE IF NOT EXISTS archimancy_public_stream_events_p20260110 PARTITION OF archimancy_public_stream_events FOR VALUES FROM ('2026-01-10T00:00:00Z') TO ('2026-01-11T00:00:00Z');
        CREATE TABLE IF NOT EXISTS archimancy_public_stream_events_p20260111 PARTITION OF archimancy_public_stream_events FOR VALUES FROM ('2026-01-11T00:00:00Z') TO ('2026-01-12T00:00:00Z');
        CREATE TABLE IF NOT EXISTS archimancy_public_stream_events_p20260112 PARTITION OF archimancy_public_stream_events FOR VALUES FROM ('2026-01-12T00:00:00Z') TO ('2026-01-13T00:00:00Z');
        CREATE TABLE IF NOT EXISTS archimancy_public_stream_events_p20260113 PARTITION OF archimancy_public_stream_events FOR VALUES FROM ('2026-01-13T00:00:00Z') TO ('2026-01-14T00:00:00Z');
      `);
      const insertStreamBacked = async (id: string, outboxCreatedAt: string, streamRecordedAt: string) => {
        const envelope = { id, kind: 'event', contract: { name: 'neutral.changed', version: 'v1' }, partitionKey: id, occurredAt: streamRecordedAt };
        const payload = { id };
        await engine.query(
          'INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, recorded_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)',
          [id, 'neutral.changed', 'v1', id, JSON.stringify(envelope), JSON.stringify(payload), streamRecordedAt],
        );
        await engine.query(
          'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6)',
          [id, `scope-${id}`, 'neutral.changed', 'v1', id, outboxCreatedAt],
        );
      };
      // +10m across UTC midnight, -10m before outbox.created_at, and 3 days later (late processing across daily partitions).
      await insertStreamBacked('skew-plus', '2026-01-11T23:55:00.000Z', '2026-01-12T00:05:00.000Z');
      await insertStreamBacked('skew-minus', '2026-01-11T23:55:00.000Z', '2026-01-11T23:45:00.000Z');
      await insertStreamBacked('skew-prev-day', '2026-01-11T00:05:00.000Z', '2026-01-10T23:55:00.000Z');
      await insertStreamBacked('late-prev-days', '2026-01-13T00:05:00.000Z', '2026-01-10T00:05:00.000Z');

      const log = eventLog();
      const result = await relayPostgresEventOutbox({ sql, eventLog: log });
      expect(result).toMatchObject({ selected: 4, published: 4 });
      expect(result.refused ?? []).toEqual([]);
      expect(new Set(result.messageIds)).toEqual(new Set(['skew-plus', 'skew-minus', 'skew-prev-day', 'late-prev-days']));
      expect(new Set(log.delivered)).toEqual(new Set(['skew-plus', 'skew-minus', 'skew-prev-day', 'late-prev-days']));
    });

    it('creates archimancy_event_outbox_deliverable, drops legacy archimancy_event_outbox_pending, and uses it in candidates', async () => {
      // Simulate a pre-upgrade DB that carries the legacy index and lacks the new deliverable index.
      await engine.exec('DROP INDEX IF EXISTS archimancy_event_outbox_deliverable');
      await engine.exec('CREATE INDEX IF NOT EXISTS archimancy_event_outbox_pending ON archimancy_event_outbox (created_at, id) WHERE published_at IS NULL');

      const before = (await engine.query<{ relname: string }>(
        "SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname IN ('archimancy_event_outbox_pending', 'archimancy_event_outbox_deliverable') ORDER BY c.relname",
      )).rows.map(r => r.relname);
      expect(before).toEqual(['archimancy_event_outbox_pending']);

      for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) await engine.exec(statement);

      const after = (await engine.query<{ relname: string }>(
        "SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname IN ('archimancy_event_outbox_pending', 'archimancy_event_outbox_deliverable') ORDER BY c.relname",
      )).rows.map(r => r.relname);
      expect(after).toEqual(['archimancy_event_outbox_deliverable']);

      let capturedSql = '';
      const recordingSql: ApplicationPostgresSql = {
        unsafe: async (text, parameters = []) => {
          if (text.includes('refused_floors AS MATERIALIZED')) capturedSql = text;
          return sql.unsafe(text, parameters);
        },
        begin: sql.begin,
        end: sql.end,
      };
      await insertEvent('deliverable-1', '2026-01-01T00:00:00.000Z', 'p-del');
      await relayPostgresEventOutbox({ sql: recordingSql, eventLog: eventLog() });
      const planRows = (await engine.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${capturedSql.replace('$1', '100')}`)).rows;
      const planText = planRows.map(r => r['QUERY PLAN']).join('\n');
      expect(planText).toMatch(/archimancy_event_outbox_[a-z0-9_]*created_at_id_idx/u);
    });

    it('skips large refused backlogs via partition skip-scan without scanning blocked rows', async () => {
      // Seed 2 old refused heads, 2 pre-refusal deliverable rows on p-ref-1,
      // 1 healthy row before the backlog (sandwich case), 5000 blocked rows after the refused heads,
      // and 4 fresh deliverable rows on the healthy partition after the backlog.
      await engine.exec(`
        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
        VALUES
          ('ref-head-1', 's-rh1', 'neutral.changed', 'v1', 'p-ref-1', jsonb_build_object('id','ref-head-1','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:03Z', jsonb_build_object('code','archimancy-eventlog-message-refused','message','bad')),
          ('ref-head-2', 's-rh2', 'neutral.changed', 'v1', 'p-ref-2', jsonb_build_object('id','ref-head-2','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:04Z', jsonb_build_object('code','archimancy-eventlog-message-refused','message','bad'));

        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
        VALUES
          ('healthy-before', 's-hb', 'neutral.changed', 'v1', 'p-healthy', jsonb_build_object('id','healthy-before','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:00Z'),
          ('pre-ref-1', 's-pr1', 'neutral.changed', 'v1', 'p-ref-1', jsonb_build_object('id','pre-ref-1','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:01Z'),
          ('pre-ref-2', 's-pr2', 'neutral.changed', 'v1', 'p-ref-1', jsonb_build_object('id','pre-ref-2','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:02Z');

        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
        SELECT
          'blocked-' || g,
          's-blk-' || g,
          'neutral.changed', 'v1',
          CASE WHEN g % 2 = 0 THEN 'p-ref-1' ELSE 'p-ref-2' END,
          jsonb_build_object('id','blocked-' || g,'kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()),
          '{}'::jsonb,
          '2026-01-02T00:00:00Z'::timestamptz + (g || ' seconds')::interval
        FROM generate_series(1, 5000) g;

        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
        SELECT
          'healthy-after-' || g,
          's-ha-' || g,
          'neutral.changed', 'v1',
          'p-healthy',
          jsonb_build_object('id','healthy-after-' || g,'kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()),
          '{}'::jsonb,
          '2026-01-10T00:00:00Z'::timestamptz + (g || ' seconds')::interval
        FROM generate_series(1, 4) g;
      `);
      await engine.exec('VACUUM ANALYZE archimancy_event_outbox');

      const queries: string[] = [];
      const recordingSql: ApplicationPostgresSql = {
        unsafe: async (text, parameters = []) => {
          queries.push(text);
          return sql.unsafe(text, parameters);
        },
        begin: sql.begin,
        end: sql.end,
      };
      const log = eventLog();
      // First poll sees 3 eligible pre-backlog rows inside the mixed probe window and returns them
      // directly from Stage 1 without triggering the recursive skip-scan.
      const firstResult = await relayPostgresEventOutbox({ sql: recordingSql, eventLog: log, limit: 100 });
      expect(firstResult.selected).toBe(3);
      expect(firstResult.published).toBe(3);
      expect(new Set(firstResult.messageIds)).toEqual(new Set(['healthy-before', 'pre-ref-1', 'pre-ref-2']));
      expect(log.delivered.filter(id => id.startsWith('pre-ref-'))).toEqual(['pre-ref-1', 'pre-ref-2']);
      expect(queries.some(query => query.includes('WITH RECURSIVE'))).toBe(false);

      // Second poll hits a full window of 100 blocked rows (0 eligible) and triggers the skip-scan
      // to jump directly over all 5000 blocked rows and deliver the healthy rows behind them.
      const secondResult = await relayPostgresEventOutbox({ sql: recordingSql, eventLog: log, limit: 100 });
      expect(secondResult.selected).toBe(4);
      expect(secondResult.published).toBe(4);
      expect(secondResult.messageIds).toEqual([
        'healthy-after-1',
        'healthy-after-2',
        'healthy-after-3',
        'healthy-after-4',
      ]);
      expect(log.delivered.filter(id => id.startsWith('healthy-'))).toEqual([
        'healthy-before',
        'healthy-after-1',
        'healthy-after-2',
        'healthy-after-3',
        'healthy-after-4',
      ]);

      // Confirm blocked rows remain unpublished and refused heads remain refused.
      const blockedCount = (await engine.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM archimancy_event_outbox WHERE id LIKE 'blocked-%' AND published_at IS NULL AND refusal IS NULL",
      )).rows[0]?.count;
      expect(blockedCount).toBe('5000');

      const skipScanQuery = queries.find(query => query.includes('WITH RECURSIVE'));
      expect(skipScanQuery).toBeDefined();
      const planRows = (await engine.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (ANALYZE, BUFFERS) ${(skipScanQuery ?? '').replaceAll('$1', '100')}`,
      )).rows;
      const planText = planRows.map(row => row['QUERY PLAN']).join('\n');
      expect(planText).toMatch(/archimancy_event_outbox_[a-z0-9_]*partition_key_created_at_id_idx/u);
      expect(planText).not.toMatch(/Rows Removed by Filter:\s*[1-9]\d{2,}/u);
    });

    it('returns eligible rows directly from Stage 1 on a mixed probe window without running skip-scan', async () => {
      await engine.exec(`
        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
        VALUES
          ('mix-ref', 's-mr', 'neutral.changed', 'v1', 'p-mix-ref', jsonb_build_object('id','mix-ref','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:00Z', jsonb_build_object('code','archimancy-eventlog-message-refused','message','bad'));

        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
        VALUES
          ('mix-blk-1', 's-mb1', 'neutral.changed', 'v1', 'p-mix-ref', jsonb_build_object('id','mix-blk-1','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:01Z'),
          ('mix-blk-2', 's-mb2', 'neutral.changed', 'v1', 'p-mix-ref', jsonb_build_object('id','mix-blk-2','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:02Z'),
          ('mix-ok-1', 's-mo1', 'neutral.changed', 'v1', 'p-mix-ok-1', jsonb_build_object('id','mix-ok-1','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:03Z'),
          ('mix-ok-2', 's-mo2', 'neutral.changed', 'v1', 'p-mix-ok-2', jsonb_build_object('id','mix-ok-2','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:04Z'),
          ('mix-ok-3', 's-mo3', 'neutral.changed', 'v1', 'p-mix-ok-3', jsonb_build_object('id','mix-ok-3','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:05Z'),
          ('mix-ok-4', 's-mo4', 'neutral.changed', 'v1', 'p-mix-ok-4', jsonb_build_object('id','mix-ok-4','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:06Z'),
          ('mix-ok-5', 's-mo5', 'neutral.changed', 'v1', 'p-mix-ok-5', jsonb_build_object('id','mix-ok-5','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:07Z');
      `);

      const queries: string[] = [];
      const recordingSql: ApplicationPostgresSql = {
        unsafe: async (text, parameters = []) => {
          queries.push(text);
          return sql.unsafe(text, parameters);
        },
        begin: sql.begin,
        end: sql.end,
      };
      const log = eventLog();
      const result = await relayPostgresEventOutbox({ sql: recordingSql, eventLog: log, limit: 5 });
      expect(result.selected).toBe(3);
      expect(result.published).toBe(3);
      expect(new Set(result.messageIds)).toEqual(new Set(['mix-ok-1', 'mix-ok-2', 'mix-ok-3']));
      expect(queries.some(query => query.includes('WITH RECURSIVE'))).toBe(false);
    });

    it('refuses pointer-only rows with missing stream event rows per-row without aborting healthy partitions or breaking FIFO', async () => {
      // Partition p-poison: missing-stream-row head followed by a valid row that must stay held.
      await engine.query(
        'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6)',
        ['poison-head', 'scope-poison-head', 'neutral.changed', 'v1', 'p-poison', '2026-01-01T00:00:00.000Z'],
      );
      await insertEvent('poison-behind', '2026-01-01T00:00:01.000Z', 'p-poison');
      // Healthy partitions after the poison pill must deliver in the same tick.
      await insertEvent('healthy-1', '2026-01-01T00:00:02.000Z', 'p-healthy-1');
      await insertEvent('healthy-2', '2026-01-01T00:00:03.000Z', 'p-healthy-2');

      const log = eventLog();
      const first = await relayPostgresEventOutbox({ sql, eventLog: log });
      expect(first.selected).toBe(4);
      expect(first.published).toBe(2);
      expect(new Set(first.messageIds)).toEqual(new Set(['healthy-1', 'healthy-2']));
      expect(first.refused).toEqual([
        { messageId: 'poison-head', code: 'archimancy-eventlog-outbox-missing-stream-row' },
      ]);

      // Poison head is recorded with a permanent refusal, healthy rows are delivered, and poison-behind stays held.
      const poisonRow = await row('poison-head');
      expect(poisonRow?.published_at).toBeNull();
      expect(poisonRow?.refusal).toMatchObject({
        code: 'archimancy-eventlog-outbox-missing-stream-row',
      });
      expect(await row('poison-behind')).toEqual({ published_at: null, refusal: null });
      expect(log.delivered.sort()).toEqual(['healthy-1', 'healthy-2']);

      // Subsequent tick does not retry poison-head or deliver poison-behind out of order.
      const second = await relayPostgresEventOutbox({ sql, eventLog: log });
      expect(second.selected).toBe(0);
      expect(second.published).toBe(0);
      await expect(observePostgresOutboxLag({ sql })).resolves.toMatchObject({
        pendingEvents: 0,
        refusedEvents: 1,
        heldEvents: 1,
      });
    });

    it('isolates missing-stream-row and malformed-envelope poison pills in publishBatch mode', async () => {
      await engine.query(
        'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6)',
        ['batch-poison', 'scope-bp', 'neutral.changed', 'v1', 'p-bp', '2026-01-01T00:00:00.000Z'],
      );
      await insertEvent('batch-bp-behind', '2026-01-01T00:00:01.000Z', 'p-bp');
      await engine.query(
        'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)',
        ['batch-malformed', 'scope-bm', 'neutral.changed', 'v1', 'p-bm', JSON.stringify({ id: 'batch-malformed', contract: null, payload: null }), '{}', '2026-01-01T00:00:02.000Z'],
      );
      await insertEvent('batch-healthy-1', '2026-01-01T00:00:03.000Z', 'p-ok-1');
      await insertEvent('batch-healthy-2', '2026-01-01T00:00:04.000Z', 'p-ok-2');

      const delivered: string[] = [];
      const result = await relayPostgresEventOutbox({
        sql,
        eventLog: {
          async publish(envelope) {
            delivered.push(envelope.id);
            return { stream: 'NEUTRAL', sequence: delivered.length, duplicate: false, subject: 'neutral.events', messageId: envelope.id };
          },
          async publishBatch(envelopes) {
            return envelopes.map((envelope, index) => {
              delivered.push(envelope.id);
              return { stream: 'NEUTRAL', sequence: index + 1, duplicate: false, subject: 'neutral.events', messageId: envelope.id };
            });
          },
        },
      });
      expect(result.selected).toBe(5);
      expect(result.published).toBe(2);
      expect(result.messageIds).toEqual(['batch-healthy-1', 'batch-healthy-2']);
      expect(result.refused).toEqual([
        { messageId: 'batch-poison', code: 'archimancy-eventlog-outbox-missing-stream-row' },
        { messageId: 'batch-malformed', code: 'archimancy-eventlog-outbox-invalid' },
      ]);
      expect(delivered).toEqual(['batch-healthy-1', 'batch-healthy-2']);
      expect(await row('batch-bp-behind')).toEqual({ published_at: null, refusal: null });
    });

    it('isolates missing-stream-row poison pills discovered via Stage 2 skip-scan', async () => {
      await engine.exec(`
        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
        VALUES ('ss-ref-head', 's-srh', 'neutral.changed', 'v1', 'p-ss-ref', jsonb_build_object('id','ss-ref-head','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:00Z', jsonb_build_object('code','archimancy-eventlog-message-refused','message','bad'));
        INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
        VALUES
          ('ss-blk-1', 's-sb1', 'neutral.changed', 'v1', 'p-ss-ref', jsonb_build_object('id','ss-blk-1','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:01Z'),
          ('ss-blk-2', 's-sb2', 'neutral.changed', 'v1', 'p-ss-ref', jsonb_build_object('id','ss-blk-2','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:02Z'),
          ('ss-poison', 's-sp', 'neutral.changed', 'v1', 'p-ss-poison', NULL, NULL, '2026-01-01T00:00:03Z'),
          ('ss-healthy', 's-sh', 'neutral.changed', 'v1', 'p-ss-ok', jsonb_build_object('id','ss-healthy','kind','event','contract',jsonb_build_object('name','neutral.changed','version','v1'),'payload',jsonb_build_object()), '{}'::jsonb, '2026-01-01T00:00:04Z');
      `);
      const log = eventLog();
      // limit=2 fills the Stage 1 probe with blocked rows so Stage 2 skip-scan runs and picks ss-poison + ss-healthy.
      const result = await relayPostgresEventOutbox({ sql, eventLog: log, limit: 2 });
      expect(result.selected).toBe(2);
      expect(result.published).toBe(1);
      expect(result.messageIds).toEqual(['ss-healthy']);
      expect(result.refused).toEqual([
        { messageId: 'ss-poison', code: 'archimancy-eventlog-outbox-missing-stream-row' },
      ]);
      expect((await row('ss-poison'))?.refusal).toMatchObject({
        code: 'archimancy-eventlog-outbox-missing-stream-row',
      });
    });
  });
});
