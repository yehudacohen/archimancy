// typecast-file-boundary: the PGlite adapter implements the framework's narrow PostgreSQL contract.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { applicationCommandBookkeepingPostgresSchemaStatements } from '@archimancy/operations';
import { type } from 'arktype';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApplicationRuntimeModelContract, applicationModelMigrationSql } from '../src/application-models.js';
import { type ApplicationMessageEnvelope, event } from '../src/dsl.js';
import { executePostgresModelCommand, type PostgresModelCommandEventDefinition } from '../src/model-command-postgres-runtime.js';
import { archivePostgresCommandBookkeepingPartitions, createLocalDirectoryBookkeepingArchiveSink, resolveBookkeepingArchiveFromEnvironment } from '../src/postgres-bookkeeping-archive.js';
import { compactPostgresModelChangesToFrontier, maintainPostgresCommandBookkeeping, pruneRetiredPostgresStreamProcessorCheckpoints, readPostgresModelHistory, relayPostgresEventOutbox } from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

const day = 24 * 60 * 60 * 1000;

describe('command bookkeeping retention', { timeout: 30_000 }, () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;
  const record = model('Record', 'retained_records');

  beforeEach(async () => {
    engine = new PGlite();
    sql = postgresAdapter(engine);
  });

  afterEach(async () => {
    await engine.close();
  });

  it('creates every bookkeeping table partitioned by day with a DEFAULT partition', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const parents = await engine.query<{ relname: string }>(
      "SELECT relname FROM pg_class WHERE relkind = 'p' AND relname LIKE 'archimancy_%' ORDER BY relname",
    );
    expect(parents.rows.map(row => row.relname)).toEqual([
      'archimancy_command_admissions', 'archimancy_command_inbox', 'archimancy_command_outbox', 'archimancy_command_results',
      'archimancy_event_outbox', 'archimancy_model_history', 'archimancy_public_stream_events',
    ]);
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const partitions = await engine.query<{ relname: string }>(
      "SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'archimancy_command_inbox'::regclass ORDER BY c.relname",
    );
    const names = partitions.rows.map(row => row.relname);
    expect(names).toContain('archimancy_command_inbox_default');
    expect(names).toContain(`archimancy_command_inbox_p${today}`);
    // The migration prepares yesterday, today and tomorrow; maintenance prepares the coming week.
    expect(names.filter(name => /_p\d{8}$/.test(name))).toHaveLength(3);
    await expect(maintainPostgresCommandBookkeeping({ sql })).resolves.toMatchObject({ created: 7 * 6 });
    // Running the migration again changes nothing.
    await engine.exec(applicationModelMigrationSql(record));
    const again = await engine.query("SELECT count(*)::int AS count FROM pg_inherits WHERE inhparent = 'archimancy_command_inbox'::regclass");
    expect(again.rows).toEqual([{ count: 10 }]);
  });

  it('adopts an older unpartitioned deployment without copying its rows', async () => {
    for (const statement of legacySchema) await engine.exec(statement);
    await engine.query("INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at) VALUES ('old-scope', 'binding', 'Record', 'r1', 'k1', 'm1', '{}', now() - interval '20 days')");
    await engine.query("INSERT INTO archimancy_command_results (scope, output, error, model_revision, completed_at) VALUES ('old-scope', '{}', NULL, 'rev-1', now() - interval '20 days')");
    await engine.query("INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at) VALUES ('old-event', 'old-scope', 'record.changed', 'v1', 'r1', '{}', '{}', now() - interval '19 days', now() - interval '20 days')");
    const before = await engine.query<{ sequence: number }>('SELECT sequence FROM archimancy_event_outbox');

    await engine.exec(applicationModelMigrationSql(record));

    const legacy = await engine.query<{ relname: string; bound: string }>(
      "SELECT c.relname, pg_get_expr(c.relpartbound, c.oid) AS bound FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'archimancy_command_inbox'::regclass AND c.relname = 'archimancy_command_inbox_legacy'",
    );
    expect(legacy.rows[0]?.bound).toMatch(/^FOR VALUES FROM \(MINVALUE\) TO \('/);
    await expect(engine.query('SELECT result.model_revision FROM archimancy_command_results result JOIN archimancy_command_inbox inbox ON inbox.scope = result.scope'))
      .resolves.toMatchObject({ rows: [{ model_revision: 'rev-1' }] });
    const foreignKeys = await engine.query("SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text LIKE 'archimancy_%'");
    expect(foreignKeys.rows).toEqual([]);
    // The event sequence continues after the adopted rows.
    await engine.query("INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload) VALUES ('new-event', 's', 'record.changed', 'v1', 'r1', $1::jsonb, '{}')", [envelope('new-event')]);
    const after = await engine.query<{ sequence: number }>("SELECT sequence FROM archimancy_event_outbox WHERE id = 'new-event'");
    expect(Number(after.rows[0]?.sequence)).toBeGreaterThan(Number(before.rows[0]?.sequence));

    // The adopted partition is dropped whole once it leaves the window. Rows
    // written before the next day boundary land in it too, so the event
    // outbox's adopted partition waits for its unpublished event.
    const later = new Date(Date.now() + 10 * day).toISOString();
    const purged = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(purged.dropped).toEqual(expect.arrayContaining(['archimancy_command_admissions_legacy', 'archimancy_command_inbox_legacy', 'archimancy_command_results_legacy', 'archimancy_public_stream_events_legacy']));
    expect(purged.retainedUnpublished).toContain('archimancy_event_outbox_legacy');
    await relayPostgresEventOutbox({ sql, eventLog: { async publish(envelope) { return acknowledgement(envelope.id); } } });
    await expect(maintainPostgresCommandBookkeeping({ sql, now: later })).resolves.toMatchObject({ dropped: expect.arrayContaining(['archimancy_event_outbox_legacy']) });
    await expect(engine.query("SELECT count(*)::int AS count FROM archimancy_command_inbox WHERE scope = 'old-scope'"))
      .resolves.toMatchObject({ rows: [{ count: 0 }] });
  });

  it('replays the original result inside the replay window and purges it by dropping its partition afterwards', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const run = () => sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'record.rename',
      operation: 'update',
      command: { name: 'models.Record.rename', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: record,
      models: [record],
      ordering: 'serial', retry: { mode: 'never' }, history: true, outbox: [], commands: [],
      missing: 'initialize',
      initialize: () => ({ title: 'initial' }),
      message: { id: 'rename-1', input: { title: 'renamed' }, targetKey: 'r1', idempotencyKey: 'rename-1' },
      transaction,
      async handler(target, input) {
        target.patch({ spec: { title: String(Reflect.get(input, 'title')) } });
        return { title: String(Reflect.get(input, 'title')) };
      },
    }));
    const first = await run();
    expect(first.replayed).toBe(false);

    // Inside the default 24h window maintenance keeps today's rows and the delivery replays.
    const todayForReplay = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const early = await maintainPostgresCommandBookkeeping({ sql, now: new Date(Date.now() + 1 * day).toISOString() });
    expect(early.dropped).not.toContain(`archimancy_command_inbox_p${todayForReplay}`);
    await expect(run()).resolves.toMatchObject({ replayed: true, model: { revision: first.model.revision } });

    // After the replay window the inbox and result partitions are dropped while a longer audit window keeps history.
    const late = await maintainPostgresCommandBookkeeping({
      sql,
      now: new Date(Date.now() + 4 * day).toISOString(),
      retention: { replayWindowSeconds: 48 * 3600, auditWindowSeconds: 10 * day },
    });
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    expect(late.dropped).toEqual(expect.arrayContaining([`archimancy_command_inbox_p${today}`, `archimancy_command_results_p${today}`]));
    expect(late.dropped).not.toContain(`archimancy_model_history_p${today}`);
    await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_command_inbox')).resolves.toMatchObject({ rows: [{ count: 0 }] });
    await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_model_history')).resolves.toMatchObject({ rows: [{ count: 1 }] });
  });

  it('keeps an outbox partition with an unpublished row until it is published, then purges it', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await engine.query("INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload) VALUES ('pending-event', 's', 'record.changed', 'v1', 'r1', $1::jsonb, '{}')",
      [envelope('pending-event')]);
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(Date.now() + 3 * day).toISOString();

    const retained = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(retained.retainedUnpublished).toContain(`archimancy_event_outbox_p${today}`);
    await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_event_outbox')).resolves.toMatchObject({ rows: [{ count: 1 }] });

    const published: string[] = [];
    await relayPostgresEventOutbox({ sql, eventLog: { async publish(envelope) { published.push(envelope.id); return acknowledgement(envelope.id); } } });
    expect(published).toEqual(['pending-event']);
    const purged = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(purged.dropped).toContain(`archimancy_event_outbox_p${today}`);
  });

  it('records the stream retention floor before dropping public stream partitions', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await engine.query("INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at) VALUES ('event-1', 'record.changed', 'v1', 'r1', '{}', '{}', 'digest', now())");
    const sequence = await engine.query<{ sequence: number }>('SELECT sequence FROM archimancy_public_stream_events');
    await maintainPostgresCommandBookkeeping({ sql, now: new Date(Date.now() + 9 * day).toISOString() });
    const floors = await engine.query<{ context_digest: string; deleted_through: number }>('SELECT context_digest, deleted_through FROM archimancy_public_stream_retention_floors ORDER BY context_digest');
    expect(floors.rows.map(row => [row.context_digest, Number(row.deleted_through)])).toEqual([
      ['', Number(sequence.rows[0]?.sequence)], ['digest', Number(sequence.rows[0]?.sequence)],
    ]);
  });

  it('keeps a replay inside its window idempotent after older deliveries are purged', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    // A delivery recorded long ago sits outside the prepared days; its rows are purged in bounded batches.
    await engine.query("INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at) VALUES ('old-scope', 'record.rename', 'Record', 'r0', 'old', 'old', '{}', now() - interval '30 days')");
    await engine.query("INSERT INTO archimancy_command_results (scope, output, error, model_revision, completed_at) VALUES ('old-scope', '{}', NULL, 'rev-0', now() - interval '30 days')");
    const first = await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-1', 'renamed')));
    const purged = await maintainPostgresCommandBookkeeping({ sql });
    expect(purged.defaultPurged).toBe(2);
    await expect(engine.query("SELECT count(*)::int AS count FROM archimancy_command_inbox WHERE scope = 'old-scope'")).resolves.toMatchObject({ rows: [{ count: 0 }] });
    const replay = await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-1', 'renamed')));
    expect(replay).toMatchObject({ replayed: true, output: first.output, model: { revision: first.model.revision } });
  });

  it('records history as the changed fields and reads every entry back, older full snapshots included', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-1', 'first')));
    await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-2', 'second', { note: 'kept' })));
    await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-3', 'third', { note: 'kept' })));
    await engine.query("INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at) VALUES ('legacy-entry', 'legacy', 'Record', 'r1', $1::jsonb, $2::jsonb, 'rev-legacy', now() + interval '1 minute')",
      [JSON.stringify({ id: 'r1', spec: { title: 'third', note: 'kept' } }), JSON.stringify({ id: 'r1', spec: { title: 'fourth', note: 'kept' } })]);

    const entries = await readPostgresModelHistory({ sql, model: 'Record', targetKey: 'r1' });
    expect(entries.map(entry => [entry.change, entry.before, entry.after])).toEqual([
      ['insert', undefined, expect.objectContaining({ id: 'r1', spec: { title: 'first' } })],
      ['update', { spec: { title: 'first', note: null } }, { spec: { title: 'second', note: 'kept' } }],
      ['update', { spec: { title: 'second' } }, { spec: { title: 'third' } }],
      ['snapshot', { id: 'r1', spec: { title: 'third', note: 'kept' } }, { id: 'r1', spec: { title: 'fourth', note: 'kept' } }],
    ]);
    const page = await readPostgresModelHistory({ sql, model: 'Record', targetKey: 'r1', after: entries[1] ?? { recordedAt: '', id: '' }, limit: 1 });
    expect(page.map(entry => entry.revision)).toEqual([entries[2]?.revision]);
    // Every update keeps only what changed: the unchanged field is in no update entry.
    const stored = await engine.query<{ change: string; after_state: unknown }>("SELECT change, after_state FROM archimancy_model_history WHERE change = 'update' ORDER BY recorded_at, id");
    expect(stored.rows.map(row => row.after_state)).toEqual([{ spec: { title: 'second', note: 'kept' } }, { spec: { title: 'third' } }]);
  });

  it('stores each event once on the public stream and still delivers it at least once from the outbox', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const result = await sql.begin(transaction => executePostgresModelCommand({ ...rename(transaction, 'rename-1', 'renamed', {}, true), outbox: [RecordChanged] }));
    const [emitted] = result.events;
    if (!emitted) throw new Error('expected one event');

    // The outbox row refers to the stream event; the stream keeps the payload once, outside its envelope.
    await expect(engine.query('SELECT envelope, payload FROM archimancy_event_outbox')).resolves.toMatchObject({ rows: [{ envelope: null, payload: null }] });
    const streamed = await engine.query<{ envelope: Record<string, unknown>; payload: unknown }>('SELECT envelope, payload FROM archimancy_public_stream_events');
    expect(streamed.rows[0]?.payload).toEqual({ title: 'renamed' });
    expect(streamed.rows[0]?.envelope).not.toHaveProperty('payload');
    expect(streamed.rows[0]?.envelope).toMatchObject({ id: emitted.id, causationId: 'rename-1' });

    // The first delivery is published but not acknowledged locally, so it is delivered again.
    const delivered: ApplicationMessageEnvelope<object>[] = [];
    const eventLog = { async publish(envelope: ApplicationMessageEnvelope<object>) { delivered.push(envelope); return acknowledgement(envelope.id); } };
    await expect(relayPostgresEventOutbox({ sql, eventLog, onPublishAcknowledged: () => { throw new Error('lost acknowledgement'); } })).rejects.toThrow('lost acknowledgement');

    // Past the stream window, maintenance self-inlines the unpublished pointer row into the outbox
    // (with full envelope + payload), releases the expired stream partition without losing the event,
    // and keeps the outbox partition held until the event is published.
    const later = new Date(Date.now() + 9 * day).toISOString();
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const maintained = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(maintained.retainedUnpublished).toContain(`archimancy_event_outbox_p${today}`);
    expect(maintained.retainedUnpublished).not.toContain(`archimancy_public_stream_events_p${today}`);
    expect(maintained.dropped).toContain(`archimancy_public_stream_events_p${today}`);
    await expect(engine.query('SELECT envelope, payload FROM archimancy_event_outbox')).resolves.toMatchObject({
      rows: [{
        envelope: { id: emitted.id, causationId: 'rename-1', payload: { title: 'renamed' } },
        payload: { title: 'renamed' },
      }],
    });

    await expect(relayPostgresEventOutbox({ sql, eventLog })).resolves.toMatchObject({ selected: 1, published: 1 });
    expect(delivered).toHaveLength(2);
    expect(delivered[1]).toEqual(delivered[0]);
    expect(delivered[0]).toMatchObject({ id: emitted.id, payload: { title: 'renamed' }, causationId: 'rename-1', partitionKey: 'r1' });
    await expect(relayPostgresEventOutbox({ sql, eventLog })).resolves.toMatchObject({ selected: 0 });

    // Once the published row is purged the outbox partition is dropped too.
    const purged = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(purged.dropped).toContain(`archimancy_event_outbox_p${today}`);
  });

  it('rejects retention windows shorter than one hour', async () => {
    await expect(maintainPostgresCommandBookkeeping({ sql, retention: { replayWindowSeconds: 60 } }))
      .rejects.toThrow('archimancy-command-bookkeeping-retention-invalid');
  });

  it('publishes the schema statements once for every caller', () => {
    expect(applicationCommandBookkeepingPostgresSchemaStatements.join('\n')).toContain('PARTITION BY RANGE (received_at)');
  });

  it('refuses to drop unarchived bookkeeping partitions when requireArchive is true, then archives to gzip NDJSON and drops cleanly', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await sql.begin(transaction => executePostgresModelCommand({ ...rename(transaction, 'rename-1', 'first', {}, true), outbox: [RecordChanged] }));
    await sql.begin(transaction => executePostgresModelCommand({ ...rename(transaction, 'rename-2', 'second', {}, true), outbox: [RecordChanged] }));
    await engine.query("INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at) VALUES ('adm-1', 'models.Record.rename', 'record.rename', 'cmd-1', '{\"application\":\"demo\"}', now())");
    await relayPostgresEventOutbox({ sql, eventLog: { async publish(env) { return acknowledgement(env.id); } } });

    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(Date.now() + 4 * day).toISOString();

    // Before archiving, requireArchive holds back all archivable tables (including inbox/results) while still dropping non-archivable event_outbox.
    const held = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
    expect(held.retainedUnarchived).toEqual(expect.arrayContaining([
      `archimancy_model_history_p${today}`,
      `archimancy_public_stream_events_p${today}`,
      `archimancy_command_admissions_p${today}`,
      `archimancy_command_inbox_p${today}`,
      `archimancy_command_results_p${today}`,
    ]));
    expect(held.dropped).not.toContain(`archimancy_model_history_p${today}`);
    expect(held.dropped).not.toContain(`archimancy_command_inbox_p${today}`);
    expect(held.dropped).not.toContain(`archimancy_command_results_p${today}`);
    expect(held.dropped).toContain(`archimancy_event_outbox_p${today}`);

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-bookkeeping-archive-test-'));
    try {
      const sink = createLocalDirectoryBookkeepingArchiveSink(archiveDir);
      const baseUri = `file://${archiveDir}`;
      const progressEvents: number[] = [];
      const archived = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink,
        baseUri,
        now: later,
        batchSize: 1,
        maxPartUncompressedBytes: 128,
        onProgress: ({ partIndex }) => { progressEvents.push(partIndex); },
      });
      expect(archived.archived.map(item => item.partition)).toEqual(expect.arrayContaining([
        `archimancy_model_history_p${today}`,
        `archimancy_public_stream_events_p${today}`,
        `archimancy_command_admissions_p${today}`,
        `archimancy_command_inbox_p${today}`,
        `archimancy_command_results_p${today}`,
      ]));
      const historyReceipt = archived.archived.find(item => item.table === 'archimancy_model_history' && item.partition === `archimancy_model_history_p${today}`);
      expect(historyReceipt).toBeDefined();
      expect(historyReceipt?.rowCount).toBe(2);
      expect(historyReceipt?.partCount).toBeGreaterThanOrEqual(2);
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);

      // Verify manifest and gzipped part content on disk.
      const manifestRaw = await readFile(join(archiveDir, `table=archimancy_model_history/partition=archimancy_model_history_p${today}/manifest.json`), 'utf8');
      const manifest = JSON.parse(manifestRaw) as { rowCount: number; parts: readonly { uri: string }[] };
      expect(manifest.rowCount).toBe(2);
      const allLines = (await Promise.all(manifest.parts.map(async (part) => {
        const bytes = await readFile(part.uri.replace(/^file:\/\//u, ''));
        return gunzipSync(bytes).toString('utf8').trim().split('\n');
      }))).flat();
      expect(allLines).toHaveLength(2);
      expect(allLines.map(line => JSON.parse(line).model)).toEqual(['Record', 'Record']);

      // Maintenance now drops every archived partition cleanly.
      const purged = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
      expect(purged.retainedUnarchived).toEqual([]);
      expect(purged.dropped).toEqual(expect.arrayContaining([
        `archimancy_model_history_p${today}`,
        `archimancy_public_stream_events_p${today}`,
        `archimancy_command_admissions_p${today}`,
        `archimancy_command_inbox_p${today}`,
        `archimancy_command_results_p${today}`,
      ]));
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_model_history')).resolves.toMatchObject({ rows: [{ count: 0 }] });
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_public_stream_events')).resolves.toMatchObject({ rows: [{ count: 0 }] });
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_command_admissions')).resolves.toMatchObject({ rows: [{ count: 0 }] });
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_command_inbox')).resolves.toMatchObject({ rows: [{ count: 0 }] });
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_command_results')).resolves.toMatchObject({ rows: [{ count: 0 }] });
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('archives adopted legacy partitions and drops retired archimancy_model_transitions once legacy history is archived', async () => {
    for (const statement of legacySchema) await engine.exec(statement);
    await engine.exec('CREATE TABLE archimancy_model_transitions (id text PRIMARY KEY, recorded_at timestamptz NOT NULL DEFAULT now())');
    await engine.query("INSERT INTO archimancy_model_transitions (id) VALUES ('retired-1')");
    await engine.query("INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at) VALUES ('s1', 'binding', 'Record', 'r1', 'k1', 'm1', '{}', now() - interval '10 days')");
    await engine.query("INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at) VALUES ('hist-legacy-1', 's1', 'Record', 'r1', '{}', '{\"title\":\"old\"}', 'rev-1', now() - interval '10 days')");
    await engine.exec(applicationModelMigrationSql(record));

    const later = new Date(Date.now() + 4 * day).toISOString();
    const beforeArchive = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
    expect(beforeArchive.retainedUnarchived).toContain('archimancy_model_history_legacy');
    // Retired transition table stays until legacy model history is archived and dropped.
    await expect(engine.query("SELECT to_regclass('archimancy_model_transitions') IS NOT NULL AS exists")).resolves.toMatchObject({ rows: [{ exists: true }] });

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-legacy-archive-test-'));
    try {
      await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
      });
      const afterArchive = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
      expect(afterArchive.dropped).toEqual(expect.arrayContaining(['archimancy_model_history_legacy', 'archimancy_model_transitions']));
      await expect(engine.query("SELECT to_regclass('archimancy_model_transitions') IS NOT NULL AS exists")).resolves.toMatchObject({ rows: [{ exists: false }] });
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('drops each archived partition incrementally before uploading the next, fails closed on upload error, and retains unpublished outbox partitions', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await sql.begin(transaction => executePostgresModelCommand({ ...rename(transaction, 'inc-1', 'one', {}, true), outbox: [RecordChanged] }));
    // Keep one outbox event unpublished so its partition stays protected throughout incremental cleanup.
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(Date.now() + 4 * day).toISOString();

    const relationPresent = async (name: string): Promise<boolean> => {
      const rows = await engine.query<{ exists: boolean }>('SELECT to_regclass($1) IS NOT NULL AS exists', [name]);
      return Boolean(rows.rows[0]?.exists);
    };

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-incremental-archive-'));
    try {
      const localSink = createLocalDirectoryBookkeepingArchiveSink(archiveDir);
      const baseUri = `file://${archiveDir}`;
      const uploadOrder: string[] = [];
      const droppedBeforeNextUpload: Record<string, boolean> = {};
      const outboxPartition = `archimancy_event_outbox_p${today}`;
      let firstPartition: string | undefined;
      let secondPartition: string | undefined;
      let failedOnce = false;

      const sawUpload = new Set<string>();
      const failingSink = {
        async putObject(uri: string, bytes: Uint8Array, contentType: string): Promise<void> {
          const match = /\/partition=([^/]+)\//u.exec(uri);
          const partitionName = match?.[1] ?? '';
          if (partitionName && !sawUpload.has(partitionName)) {
            sawUpload.add(partitionName);
            uploadOrder.push(partitionName);
            if (!firstPartition) {
              firstPartition = partitionName;
            } else if (!secondPartition) {
              secondPartition = partitionName;
              // Partition #1 must already be dropped before partition #2 begins uploading.
              droppedBeforeNextUpload[firstPartition] = !(await relationPresent(firstPartition));
              failedOnce = true;
              throw new Error('simulated object storage outage on partition #2');
            }
          }
          await localSink.putObject(uri, bytes, contentType);
        },
      };

      const retainedChecks: string[] = [];
      await expect(archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink: failingSink,
        baseUri,
        now: later,
        onPartitionArchived: async () => {
          const maintenance = await maintainPostgresCommandBookkeeping({
            sql,
            now: later,
            requireArchive: true,
            daysAhead: 0,
          });
          retainedChecks.push(...maintenance.retainedUnpublished);
        },
      })).rejects.toThrow('simulated object storage outage on partition #2');

      expect(failedOnce).toBe(true);
      expect(uploadOrder.length).toBeGreaterThanOrEqual(2);
      expect(firstPartition).toBeTruthy();
      expect(secondPartition).toBeTruthy();
      if (!firstPartition || !secondPartition) throw new Error('Expected at least two archivable partitions.');

      // Partition #1 was already dropped before partition #2 started uploading and stays dropped.
      expect(droppedBeforeNextUpload[firstPartition]).toBe(true);
      expect(await relationPresent(firstPartition)).toBe(false);
      // Partition #2 failed upload: no receipt committed and partition remains intact.
      expect(await relationPresent(secondPartition)).toBe(true);
      const receipts = await engine.query<{ partition_name: string }>('SELECT partition_name FROM archimancy_bookkeeping_archive_receipts');
      expect(receipts.rows.map(row => row.partition_name)).toEqual([firstPartition]);
      // Unpublished outbox partition was never dropped.
      expect(retainedChecks).toContain(outboxPartition);
      expect(await relationPresent(outboxPartition)).toBe(true);
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('compacts acknowledged model changes in bounded batches without removing unread or recent rows', async () => {
    await engine.exec(`CREATE TABLE archimancy_model_changes (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      commit_position bigint,
      model text NOT NULL,
      operation text NOT NULL,
      identity jsonb,
      revision text,
      context_digest text NOT NULL,
      changed_fields jsonb,
      recorded_at timestamptz NOT NULL
    )`);
    await engine.query(`INSERT INTO archimancy_model_changes (commit_position, model, operation, context_digest, recorded_at) VALUES
      (1, 'Record', 'insert', 'd', now() - interval '48 hours'),
      (2, 'Record', 'update', 'd', now() - interval '36 hours'),
      (3, 'Record', 'update', 'd', now() - interval '30 hours'),
      (4, 'Record', 'update', 'd', now() - interval '30 hours'),
      (5, 'Record', 'update', 'd', now() - interval '2 hours')`);
    const compacted = await compactPostgresModelChangesToFrontier({
      sql,
      safeBeforeCommitPosition: 4,
      retentionSeconds: 24 * 3600,
      batchSize: 2,
      maxBatches: 5,
    });
    expect(compacted.deleted).toBe(3);
    const remaining = await engine.query<{ commit_position: number }>('SELECT commit_position::int FROM archimancy_model_changes ORDER BY commit_position');
    expect(remaining.rows.map(row => row.commit_position)).toEqual([4, 5]);
  });

  it('prunes retired undeclared stream processor checkpoints at sequence=0 so they never pin compaction while active declared processors still protect unread rows', async () => {
    await engine.exec(`CREATE TABLE archimancy_model_changes (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      commit_position bigint,
      model text NOT NULL,
      operation text NOT NULL,
      identity jsonb,
      revision text,
      context_digest text NOT NULL,
      changed_fields jsonb,
      recorded_at timestamptz NOT NULL
    )`);
    await engine.exec(`CREATE TABLE archimancy_stream_processor_checkpoints (
      processor text NOT NULL,
      stream text NOT NULL,
      sequence bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      lease_owner text,
      lease_fence bigint NOT NULL DEFAULT 0,
      lease_expires_at timestamptz,
      PRIMARY KEY (processor, stream)
    )`);
    await engine.query(`INSERT INTO archimancy_model_changes (commit_position, model, operation, context_digest, recorded_at) VALUES
      (1, 'Record', 'insert', 'd', now() - interval '6 hours'),
      (2, 'Record', 'update', 'd', now() - interval '5 hours'),
      (3, 'Record', 'update', 'd', now() - interval '4 hours'),
      (4, 'Record', 'update', 'd', now() - interval '4 hours'),
      (5, 'Record', 'update', 'd', now() - interval '30 minutes')`);
    // Retired processor stuck at sequence=0 for days, plus an active declared processor at sequence=3 and a satellite cursor.
    await engine.query(`INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence, updated_at, lease_expires_at) VALUES
      ('retired-old-processor', 'models.Old.created.v1', 0, now() - interval '5 days', now() - interval '5 days'),
      ('active-declared-processor', 'models.Record.updated.v1', 3, now(), now() + interval '30 seconds'),
      ('hub.stream@sat-instance-1', 'hub.stream', 0, now() - interval '5 days', NULL)`);

    const compacted = await compactPostgresModelChangesToFrontier({
      sql,
      safeBeforeCommitPosition: 10,
      retentionSeconds: 2 * 3600,
      declaredProcessors: ['active-declared-processor'],
      respectActiveCheckpoints: true,
      batchSize: 10,
      maxBatches: 5,
    });
    expect(compacted.prunedCheckpoints).toBe(1);
    expect(compacted.deleted).toBe(2); // commit_positions 1 and 2 (< active sequence 3), protecting 3, 4, and recent 5
    const remainingChanges = await engine.query<{ commit_position: number }>('SELECT commit_position::int FROM archimancy_model_changes ORDER BY commit_position');
    expect(remainingChanges.rows.map(row => row.commit_position)).toEqual([3, 4, 5]);
    const remainingCheckpoints = await engine.query<{ processor: string }>('SELECT processor FROM archimancy_stream_processor_checkpoints ORDER BY processor');
    expect(remainingCheckpoints.rows.map(row => row.processor)).toEqual(['active-declared-processor', 'hub.stream@sat-instance-1']);
  });

  it('ignores 42501 permission denied when pruning retired checkpoints so model_changes compaction still drains old rows', async () => {
    await engine.exec(`CREATE TABLE archimancy_model_changes (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      commit_position bigint,
      model text NOT NULL,
      operation text NOT NULL,
      identity jsonb,
      revision text,
      context_digest text NOT NULL,
      changed_fields jsonb,
      recorded_at timestamptz NOT NULL
    )`);
    await engine.exec(`CREATE TABLE archimancy_stream_processor_checkpoints (
      processor text NOT NULL,
      stream text NOT NULL,
      sequence bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      lease_owner text,
      lease_fence bigint NOT NULL DEFAULT 0,
      lease_expires_at timestamptz,
      PRIMARY KEY (processor, stream)
    )`);
    await engine.query(`INSERT INTO archimancy_model_changes (commit_position, model, operation, context_digest, recorded_at) VALUES
      (1, 'Record', 'insert', 'd', now() - interval '6 hours'),
      (2, 'Record', 'update', 'd', now() - interval '5 hours'),
      (3, 'Record', 'update', 'd', now() - interval '30 minutes')`);

    const restrictedSql = {
      ...sql,
      unsafe: async (text: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]> => {
        if (text.includes('DELETE FROM archimancy_stream_processor_checkpoints')) {
          throw Object.assign(new Error('permission denied for table archimancy_stream_processor_checkpoints'), { code: '42501' });
        }
        return sql.unsafe(text, parameters);
      },
    };

    expect(await pruneRetiredPostgresStreamProcessorCheckpoints({
      sql: restrictedSql,
      declaredProcessors: ['active-processor'],
    })).toBe(0);

    const compacted = await compactPostgresModelChangesToFrontier({
      sql: restrictedSql,
      safeBeforeCommitPosition: 10,
      retentionSeconds: 2 * 3600,
      declaredProcessors: ['active-processor'],
      batchSize: 10,
      maxBatches: 5,
    });
    expect(compacted).toEqual({ deleted: 2 });
    const remainingChanges = await engine.query<{ commit_position: number }>('SELECT commit_position::int FROM archimancy_model_changes ORDER BY commit_position');
    expect(remainingChanges.rows.map(row => row.commit_position)).toEqual([3]);
  });

  it('archives and prunes archimancy_command_outbox (published only), archimancy_public_stream_events_legacy, and unpartitioned archimancy_authority_audit strictly after archive receipts', async () => {
    for (const statement of legacySchema) await engine.exec(statement);
    await engine.exec(`CREATE TABLE archimancy_authority_audit (
      application text NOT NULL,
      id text NOT NULL,
      document jsonb NOT NULL,
      occurred_at timestamptz NOT NULL,
      PRIMARY KEY (application, id)
    )`);
    const oldDay = new Date(Date.now() - 4 * day);
    const oldDayStr = oldDay.toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(Date.now() + 2 * day).toISOString();
    await engine.query("INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at) VALUES ('legacy-ev-1', 'record.changed', 'v1', 'r1', '{}', '{\"v\":1}', 'd', now() - interval '5 days')");
    await engine.query("INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at) VALUES ('s-old', 'b', 'Record', 'r1', 'k', 'm', '{}', now() - interval '5 days')");
    await engine.query("INSERT INTO archimancy_command_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at) VALUES ('cmd-out-1', 's-old', 'models.Record.rename', 'v1', 'r1', '{}', '{}', NULL, now() - interval '5 days')");
    await engine.query('INSERT INTO archimancy_authority_audit (application, id, document, occurred_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz)', ['demo-app', 'audit-old-1', '{"action":"grant"}', oldDay.toISOString()]);
    await engine.query('INSERT INTO archimancy_authority_audit (application, id, document, occurred_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz)', ['demo-app', 'audit-fresh-1', '{"action":"grant"}', later]);
    await engine.exec(applicationModelMigrationSql(record));

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-full-archive-test-'));
    try {
      const sink = createLocalDirectoryBookkeepingArchiveSink(archiveDir);
      const baseUri = `file://${archiveDir}`;

      // Before archiving: legacy public stream & authority_audit are held unarchived; unpublished command_outbox stays retainedUnpublished.
      const held = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
      expect(held.retainedUnarchived).toEqual(expect.arrayContaining([
        'archimancy_public_stream_events_legacy',
        `archimancy_authority_audit_p${oldDayStr}`,
      ]));
      expect(held.retainedUnpublished).toContain('archimancy_command_outbox_legacy');

      // Archiving while command_outbox_legacy is unpublished archives legacy stream + authority_audit but skips unpublished command_outbox_legacy.
      const firstArchive = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink,
        baseUri,
        now: later,
      });
      expect(firstArchive.archived.map(item => item.partition)).toEqual(expect.arrayContaining([
        'archimancy_public_stream_events_legacy',
        `archimancy_authority_audit_p${oldDayStr}`,
      ]));
      expect(firstArchive.archived.map(item => item.partition)).not.toContain('archimancy_command_outbox_legacy');

      // Mark command_outbox row published, then archive + maintain cleanly.
      await engine.query("UPDATE archimancy_command_outbox SET published_at = now() - interval '3 days' WHERE id = 'cmd-out-1'");
      const secondArchive = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink,
        baseUri,
        now: later,
      });
      expect(secondArchive.archived.map(item => item.partition)).toContain('archimancy_command_outbox_legacy');

      const purged = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
      expect(purged.dropped).toEqual(expect.arrayContaining([
        'archimancy_public_stream_events_legacy',
        'archimancy_command_outbox_legacy',
      ]));
      expect(purged.defaultPurged).toBeGreaterThanOrEqual(1);
      // Old archived authority_audit row is pruned while fresh row remains intact.
      const auditRemaining = await engine.query<{ id: string }>('SELECT id FROM archimancy_authority_audit ORDER BY id');
      expect(auditRemaining.rows.map(row => row.id)).toEqual(['audit-fresh-1']);
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('archives unpartitioned archimancy_authority_audit across multiple time-ordered keyset pages without duplicates or gaps', async () => {
    for (const statement of legacySchema) await engine.exec(statement);
    await engine.exec(`CREATE TABLE archimancy_authority_audit (
      application text NOT NULL,
      id text NOT NULL,
      document jsonb NOT NULL,
      occurred_at timestamptz NOT NULL,
      PRIMARY KEY (application, id)
    )`);
    await engine.exec(`CREATE INDEX archimancy_authority_audit_occurred_at_keyset_idx
      ON archimancy_authority_audit (occurred_at, application, id)`);
    const oldDayBase = Date.UTC(2026, 11, 10, 0, 0, 0);
    const seedRows = [
      ['app-b', 'id-1', new Date(oldDayBase + 1_000).toISOString()],
      ['app-a', 'id-2', new Date(oldDayBase + 1_000).toISOString()],
      ['app-a', 'id-1', new Date(oldDayBase + 1_000).toISOString()],
      ['app-b', 'id-2', new Date(oldDayBase + 60_000).toISOString()],
      ['app-a', 'id-3', new Date(oldDayBase + 120_000).toISOString()],
      ['app-b', 'id-3', new Date(oldDayBase + 180_000).toISOString()],
    ] as const;
    for (const [app, id, ts] of seedRows) {
      await engine.query(
        'INSERT INTO archimancy_authority_audit (application, id, document, occurred_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz)',
        [app, id, JSON.stringify({ id }), ts],
      );
    }
    await engine.exec(applicationModelMigrationSql(record));

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-audit-keyset-test-'));
    try {
      const sink = createLocalDirectoryBookkeepingArchiveSink(archiveDir);
      const baseUri = `file://${archiveDir}`;
      const result = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink,
        baseUri,
        batchSize: 2,
        now: new Date(Date.UTC(2026, 11, 15, 0, 0, 0)).toISOString(),
      });
      const auditResult = result.archived.find(item => item.table === 'archimancy_authority_audit');
      expect(auditResult).toBeDefined();
      expect(auditResult?.rowCount).toBe(seedRows.length);
      const manifestPath = fileURLToPath(auditResult!.archiveUri);
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
        readonly parts: readonly { readonly uri: string }[];
      };
      const lines: Array<{ readonly application: string; readonly id: string; readonly occurred_at: string }> = [];
      for (const part of manifest.parts) {
        const gz = await readFile(fileURLToPath(part.uri));
        const text = gunzipSync(gz).toString('utf8').trim();
        for (const line of text.split('\n').filter(Boolean)) {
          lines.push(JSON.parse(line) as { readonly application: string; readonly id: string; readonly occurred_at: string });
        }
      }
      expect(lines.map(r => `${r.occurred_at}|${r.application}|${r.id}`)).toEqual([
        `${new Date(oldDayBase + 1_000).toISOString()}|app-a|id-1`,
        `${new Date(oldDayBase + 1_000).toISOString()}|app-a|id-2`,
        `${new Date(oldDayBase + 1_000).toISOString()}|app-b|id-1`,
        `${new Date(oldDayBase + 60_000).toISOString()}|app-b|id-2`,
        `${new Date(oldDayBase + 120_000).toISOString()}|app-a|id-3`,
        `${new Date(oldDayBase + 180_000).toISOString()}|app-b|id-3`,
      ]);
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('resolves archive targets from explicit URI or S3 object storage environment', () => {
    expect(resolveBookkeepingArchiveFromEnvironment('demo-app', {})).toBeUndefined();
    expect(resolveBookkeepingArchiveFromEnvironment('demo-app', {
      ARCHIMANCY_OBJECT_STORAGE_ENABLED: 'false',
      ARCHIMANCY_OBJECT_STORAGE_BUCKET: 'my-bucket',
    })).toBeUndefined();
    expect(resolveBookkeepingArchiveFromEnvironment('Demo App', {
      ARCHIMANCY_OBJECT_STORAGE_ENABLED: 'true',
      ARCHIMANCY_OBJECT_STORAGE_BUCKET: 'my-bucket',
      ARCHIMANCY_OBJECT_STORAGE_PREFIX: 'staging/data',
      ARCHIMANCY_OBJECT_STORAGE_REGION: 'us-east-1',
    })?.baseUri).toBe('s3://my-bucket/staging/data/bookkeeping-archive/demo-app');
    expect(resolveBookkeepingArchiveFromEnvironment('demo-app', {
      ARCHIMANCY_BOOKKEEPING_ARCHIVE_URI: 'file:///tmp/custom-archive/',
    })?.baseUri).toBe('file:///tmp/custom-archive');
  });

  it('suppresses archimancy_model_changes writes when changeLogGranularity is none while emitting exact entries for row and invalidation', async () => {
    await engine.exec(`CREATE TABLE archimancy_model_changes (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      commit_position bigint,
      model text NOT NULL,
      operation text NOT NULL,
      identity jsonb,
      revision text,
      context_digest text NOT NULL,
      changed_fields jsonb,
      recorded_at timestamptz NOT NULL,
      shared_copy boolean NOT NULL DEFAULT false
    )`);
    await engine.exec('CREATE TABLE IF NOT EXISTS native_items (id text PRIMARY KEY, title text NOT NULL)');
    await engine.exec(applicationModelMigrationSql(record));
    const nativeModel: ApplicationRuntimeModelContract = {
      ...model('NativeItem', 'native_items'),
      storageShape: 'native-relational',
      nativeRelational: {
        schema: 'public',
        identity: { column: 'id', property: 'id' },
        columns: [
          { column: 'id', property: 'id', logicalType: 'text', nullable: false },
          { column: 'title', property: 'title', logicalType: 'text', nullable: false },
        ],
        foreignKeys: [],
      },
    };
    const runNative = (id: string, targetKey: string, granularity: 'row' | 'invalidation' | 'none') =>
      sql.begin(transaction => executePostgresModelCommand({
        bindingId: 'native.create',
        operation: 'create',
        command: { name: 'models.NativeItem.create', version: 'v1' },
        schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
        model: nativeModel,
        models: [nativeModel],
        ordering: 'serial',
        retry: { mode: 'never' },
        history: false,
        outbox: [],
        commands: [],
        changeLogGranularity: granularity,
        initialize: (input) => input,
        handler: async () => ({ ok: true }),
        message: {
          id,
          input: { id: targetKey, title: `Title ${targetKey}` },
          targetKey,
          idempotencyKey: id,
          context: { digest: 'a'.repeat(64), values: {}, changeScopes: { global: 'a'.repeat(64) } },
        },
        transaction,
      }));

    await runNative('cmd-none', 'item-none', 'none');
    await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_model_changes')).resolves.toMatchObject({ rows: [{ count: 0 }] });

    await runNative('cmd-inv', 'item-inv', 'invalidation');
    await runNative('cmd-row', 'item-row', 'row');
    const rows = await engine.query<{ operation: string; identity: string | null }>('SELECT operation, identity::text AS identity FROM archimancy_model_changes ORDER BY sequence ASC');
    expect(rows.rows).toEqual([
      { operation: 'invalidate', identity: null },
      { operation: 'insert', identity: '"item-row"' },
    ]);
  });

  it('executes zero DDL and acquires zero AccessExclusiveLock on steady-state maintenance (existing, expired, and legacy-covered partitions) while still creating missing future partitions', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    // Anchor at 18:00 UTC so publishedOutboxWindowSeconds (12h) already expired yesterday's outbox partitions.
    const todayUtc1800 = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), 18, 0, 0));
    const atIso = todayUtc1800.toISOString();
    // First pass prepares all partitions through +7 days and drops yesterday's expired outbox partitions.
    await maintainPostgresCommandBookkeeping({ sql, now: atIso });

    // Install a strict ddl_command_start event trigger that throws an uncaught P0001 error if ANY
    // CREATE TABLE / ALTER TABLE / DROP TABLE is even attempted during steady-state maintenance.
    await engine.exec(`
      CREATE OR REPLACE FUNCTION test_forbid_partition_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF tg_tag IN ('CREATE TABLE', 'ALTER TABLE', 'DROP TABLE') THEN
          RAISE EXCEPTION 'UNEXPECTED_STEADY_STATE_DDL: %', tg_tag;
        END IF;
      END;
      $$;
      CREATE EVENT TRIGGER test_forbid_partition_ddl_trigger
        ON ddl_command_start EXECUTE FUNCTION test_forbid_partition_ddl();
    `);

    const steadyLocks = await engine.transaction(async (tx) => {
      const res = await tx.query<{ result: { readonly created: number; readonly dropped: readonly string[] } }>(
        'SELECT archimancy_maintain_command_bookkeeping($1, $2, $3, $4, true, $5::timestamptz, 7, false) AS result',
        [24 * 3600, 24 * 3600, 12 * 3600, 24 * 3600, atIso],
      );
      expect(res.rows[0]?.result.created).toBe(0);
      expect(res.rows[0]?.result.dropped).toEqual([]);
      const locks = await tx.query<{ relname: string; mode: string }>(
        `SELECT c.relname, l.mode
         FROM pg_locks l
         JOIN pg_class c ON c.oid = l.relation
         WHERE l.pid = pg_backend_pid()
           AND c.relname LIKE 'archimancy_%'
           AND l.mode IN ('AccessExclusiveLock', 'ShareUpdateExclusiveLock')`,
      );
      const lockTimeout = await tx.query<{ value: string }>("SELECT current_setting('lock_timeout') AS value");
      expect(lockTimeout.rows[0]?.value).toBe('0');
      return locks.rows;
    });
    expect(steadyLocks).toEqual([]);

    // Remove the strict trigger and verify missing future partitions (+2 days ahead) are still created cleanly.
    await engine.exec('DROP EVENT TRIGGER test_forbid_partition_ddl_trigger');
    const twoDaysLater = new Date(todayUtc1800.getTime() + 2 * day).toISOString();
    const createdFuture = await maintainPostgresCommandBookkeeping({ sql, now: twoDaysLater, purge: false });
    expect(createdFuture.created).toBe(7 * 2);

    // Verify the installed maintenance function bounds DDL with 2000ms lock_timeout and catches lock_not_available.
    const fnSource = await engine.query<{ def: string }>(
      "SELECT pg_get_functiondef('archimancy_maintain_command_bookkeeping(integer,integer,integer,integer,boolean,timestamp with time zone,integer,boolean)'::regprocedure) AS def",
    );
    expect(fnSource.rows[0]?.def).toContain("set_config('lock_timeout', '2000ms', true)");
    expect(fnSource.rows[0]?.def).toContain('lock_not_available');
  });

  it('skips legacy-covered day ranges without taking AccessExclusiveLock on *_default during steady-state maintenance', async () => {
    for (const statement of legacySchema) await engine.exec(statement);
    await engine.exec(applicationModelMigrationSql(record));
    // Prepare the upcoming week once (creating only partitions after *_legacy's upper bound).
    await maintainPostgresCommandBookkeeping({ sql, purge: false });

    // Confirm yesterday/today are covered by *_legacy rather than named _pYYYYMMDD partitions,
    // and prove a second maintenance tick attempts ZERO DDL and takes ZERO AccessExclusiveLock.
    await engine.exec(`
      CREATE OR REPLACE FUNCTION test_forbid_legacy_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF tg_tag IN ('CREATE TABLE', 'ALTER TABLE', 'DROP TABLE') THEN
          RAISE EXCEPTION 'UNEXPECTED_LEGACY_OVERLAP_DDL: %', tg_tag;
        END IF;
      END;
      $$;
      CREATE EVENT TRIGGER test_forbid_legacy_ddl_trigger
        ON ddl_command_start EXECUTE FUNCTION test_forbid_legacy_ddl();
    `);

    const legacySteadyLocks = await engine.transaction(async (tx) => {
      const res = await tx.query<{ result: { readonly created: number } }>(
        'SELECT archimancy_maintain_command_bookkeeping($1, $2, $3, $4, false, now(), 7, false) AS result',
        [24 * 3600, 24 * 3600, 12 * 3600, 24 * 3600],
      );
      expect(res.rows[0]?.result.created).toBe(0);
      const locks = await tx.query<{ relname: string; mode: string }>(
        `SELECT c.relname, l.mode
         FROM pg_locks l
         JOIN pg_class c ON c.oid = l.relation
         WHERE l.pid = pg_backend_pid()
           AND c.relname LIKE 'archimancy_%'
           AND l.mode IN ('AccessExclusiveLock', 'ShareUpdateExclusiveLock')`,
      );
      return locks.rows;
    });
    expect(legacySteadyLocks).toEqual([]);
  });

  it('detaches expired partitions concurrently outside any transaction block and never acquires catalog advisory locks inside archimancy_maintain_command_bookkeeping', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await sql.begin(transaction => executePostgresModelCommand(rename(transaction, 'rename-concurrent', 'concurrent')));
    // Drop only the default partition on archimancy_model_history so PostgreSQL executes DETACH PARTITION CONCURRENTLY natively.
    await engine.exec('DROP TABLE archimancy_model_history_default');

    // Verify archimancy_maintain_command_bookkeeping neither drops attached partitions inline nor acquires archimancy.catalog:* advisory locks.
    const fnSource = await engine.query<{ def: string }>(
      "SELECT pg_get_functiondef('archimancy_maintain_command_bookkeeping(integer,integer,integer,integer,boolean,timestamp with time zone,integer,boolean)'::regprocedure) AS def",
    );
    expect(fnSource.rows[0]?.def).not.toContain("archimancy.catalog:");
    expect(fnSource.rows[0]?.def).toContain('eligibleForDetach');

    const executedOutsideTx: string[] = [];
    const spyingSql: ApplicationPostgresSql = {
      ...sql,
      async unsafe(query, parameters) {
        executedOutsideTx.push(query);
        return sql.unsafe(query, parameters);
      },
    };

    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(Date.now() + 3 * day).toISOString();
    const result = await maintainPostgresCommandBookkeeping({ sql: spyingSql, now: later });
    const historyPartition = `archimancy_model_history_p${today}`;
    expect(result.dropped).toContain(historyPartition);
    expect(executedOutsideTx.some(query =>
      query.includes(`ALTER TABLE "public"."archimancy_model_history" DETACH PARTITION "public"."${historyPartition}" CONCURRENTLY`))).toBe(true);
    expect(executedOutsideTx.some(query =>
      query.includes('archimancy_finalize_detached_bookkeeping_partition'))).toBe(true);
    await expect(engine.query(`SELECT to_regclass('${historyPartition}') AS rel`)).resolves.toMatchObject({ rows: [{ rel: null }] });
  });

  it('recovers interrupted DETACH CONCURRENTLY via FINALIZE and drops already-detached standalone orphan partitions with catalog cleanup', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    await engine.exec(`
      CREATE TABLE IF NOT EXISTS archimancy_operation_catalog_references (
        application text NOT NULL,
        revision text NOT NULL,
        kind text NOT NULL,
        reference_id text NOT NULL,
        PRIMARY KEY (application, revision, kind, reference_id)
      );
    `);
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const admissionsPartition = `archimancy_command_admissions_p${today}`;
    const receipt = JSON.stringify({ application: 'neutral-app', catalogRevision: 'rev-1', principal: { id: 'p1', kind: 'user', identity: {} } });
    await engine.query(
      `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
       VALUES ('scope-orphan', 'models.Record.rename.v1', 'record.rename', 'cmd-orphan-1', $1::jsonb, now())`,
      [receipt],
    );
    await engine.query(
      `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id)
       VALUES ('neutral-app', 'rev-1', 'envelope', 'cmd-orphan-1')`,
    );

    // Simulate a crash after DETACH succeeded and before archimancy_finalize_detached_bookkeeping_partition ran DROP TABLE.
    await engine.exec(`ALTER TABLE archimancy_command_admissions DETACH PARTITION ${admissionsPartition}`);
    const later = new Date(Date.now() + 3 * day).toISOString();
    const recovered = await maintainPostgresCommandBookkeeping({ sql, now: later });
    expect(recovered.dropped).toContain(admissionsPartition);
    await expect(engine.query(`SELECT to_regclass('${admissionsPartition}') AS rel`)).resolves.toMatchObject({ rows: [{ rel: null }] });
    await expect(engine.query("SELECT count(*)::int AS count FROM archimancy_operation_catalog_references WHERE reference_id = 'cmd-orphan-1'"))
      .resolves.toMatchObject({ rows: [{ count: 0 }] });

    // Verify FINALIZE path when pg_inherits.inhdetachpending = true is reported by archimancy_maintain_command_bookkeeping.
    const finalizeCalls: string[] = [];
    const fakeFinalizeTx: ApplicationPostgresTransactionSql = {
      async unsafe(query) {
        finalizeCalls.push(query);
        if (query.includes('archimancy_maintain_command_bookkeeping(')) {
          return [{
            result: {
              created: 0,
              dropped: [],
              retainedUnpublished: [],
              retainedUnarchived: [],
              defaultPurged: 0,
              detachedPendingDrop: [],
              eligibleForDetach: [{
                schema: 'public',
                table: 'archimancy_model_history',
                partition: 'archimancy_model_history_p20260101',
                kind: 'audit',
                detachPending: true,
              }],
            },
          }];
        }
        if (query.includes('archimancy_finalize_detached_bookkeeping_partition(')) {
          return [{ dropped: true }];
        }
        return [];
      },
      json: value => JSON.stringify(value),
    };
    const fakeFinalizeSql: ApplicationPostgresSql = {
      ...fakeFinalizeTx,
      begin: async operation => operation(fakeFinalizeTx),
      end: async () => undefined,
    };
    const finalized = await maintainPostgresCommandBookkeeping({ sql: fakeFinalizeSql });
    expect(finalized.dropped).toEqual(['archimancy_model_history_p20260101']);
    expect(finalizeCalls).toContain('ALTER TABLE "public"."archimancy_model_history" DETACH PARTITION "public"."archimancy_model_history_p20260101" FINALIZE');
    expect(finalizeCalls.some(query => query.includes('DETACH PARTITION') && query.includes('CONCURRENTLY'))).toBe(false);
  });

  it('archives expired physical partitions via sequential Tid Range Scan with zero skipped or duplicated rows across sparse pages', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const now = new Date();
    const today = now.toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(now.getTime() + 4 * day).toISOString();

    // Populate > 35 heap pages per partition (with sparse deleted gaps and out-of-order keys).
    const expectedScopes: string[] = [];
    const expectedStreamIds: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      const scope = `scope-${String((i * 37) % 97).padStart(2, '0')}-${String(i).padStart(3, '0')}`;
      const streamId = `evt-${String((i * 53) % 97).padStart(2, '0')}-${String(i).padStart(3, '0')}`;
      const pad = 'x'.repeat(3_500);
      await engine.query(
        'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)',
        [scope, 'binding', 'Record', `r-${i}`, `k-${i}`, `m-${i}`, JSON.stringify({ pad, i }), now.toISOString()],
      );
      await engine.query(
        'INSERT INTO archimancy_command_results (scope, output, model_revision, model_deleted, completed_at) VALUES ($1, $2::jsonb, $3, false, $4::timestamptz)',
        [scope, JSON.stringify({ pad, i }), `rev-${i}`, now.toISOString()],
      );
      await engine.query(
        'INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9::timestamptz)',
        [streamId, i + 1, 'record.changed', 'v1', `p-${i % 4}`, JSON.stringify({ id: streamId, pad }), JSON.stringify({ i }), 'ctx-1', now.toISOString()],
      );
      if (i >= 15 && i < 35) {
        await engine.query('DELETE FROM archimancy_command_results WHERE scope = $1', [scope]);
        await engine.query('DELETE FROM archimancy_command_inbox WHERE scope = $1', [scope]);
        await engine.query('DELETE FROM archimancy_public_stream_events WHERE id = $1', [streamId]);
      } else {
        expectedScopes.push(scope);
        expectedStreamIds.push(streamId);
      }
    }

    const capturedPlans: { table: string; query: string; params: readonly unknown[] }[] = [];
    const spyingSql: ApplicationPostgresSql = {
      ...sql,
      async unsafe(query, parameters) {
        const rows = await sql.unsafe(query, parameters);
        if (query.includes('WHERE ctid >=')) {
          for (const table of ['archimancy_command_results', 'archimancy_command_inbox', 'archimancy_public_stream_events']) {
            if (query.includes(`"${table}_p${today}"`)) {
              capturedPlans.push({ table, query, params: [...(parameters ?? [])] });
            }
          }
        }
        return rows;
      },
    };

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-tid-archive-test-'));
    try {
      const archived = await archivePostgresCommandBookkeepingPartitions({
        sql: spyingSql,
        application: 'demo-app',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
        batchSize: 10,
        maxPartUncompressedBytes: 64 * 1024,
      });

      expect(capturedPlans.length).toBeGreaterThanOrEqual(3);
      for (const table of ['archimancy_command_results', 'archimancy_command_inbox', 'archimancy_public_stream_events']) {
        const sample = capturedPlans.find(entry => entry.table === table && entry.query.includes('ctid <'));
        expect(sample, `expected Tid Range Scan query for ${table}`).toBeDefined();
        const plan = await engine.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN (FORMAT TEXT) ${sample?.query}`,
          [...(sample?.params ?? [])],
        );
        const planText = plan.rows.map(row => row['QUERY PLAN']).join('\n');
        expect(planText).toContain('Tid Range Scan');
        expect(planText).not.toContain('Sort');
        expect(planText).not.toContain('Index Scan');
      }

      for (const [table, keyField, expected] of [
        ['archimancy_command_results', 'scope', expectedScopes],
        ['archimancy_command_inbox', 'scope', expectedScopes],
        ['archimancy_public_stream_events', 'id', expectedStreamIds],
      ] as const) {
        const receipt = archived.archived.find(item => item.table === table && item.partition === `${table}_p${today}`);
        expect(receipt).toBeDefined();
        expect(receipt?.rowCount).toBe(expected.length);
        const manifestRaw = await readFile(join(archiveDir, `table=${table}/partition=${table}_p${today}/manifest.json`), 'utf8');
        const manifest = JSON.parse(manifestRaw) as { parts: readonly { uri: string; rowCount: number }[] };
        for (const part of manifest.parts) {
          expect(part.rowCount).toBeGreaterThan(0);
        }
        const archivedKeys: string[] = [];
        for (const part of manifest.parts) {
          const bytes = await readFile(part.uri.replace(/^file:\/\//u, ''));
          for (const line of gunzipSync(bytes).toString('utf8').trim().split('\n')) {
            archivedKeys.push(String(JSON.parse(line)[keyField]));
          }
        }
        expect(archivedKeys.sort()).toEqual([...expected].sort());
      }
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('aborts fail-closed before writing the archive receipt when a ctid scan row count disagrees with count(*)', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const now = new Date();
    const today = now.toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(now.getTime() + 4 * day).toISOString();
    for (let i = 0; i < 3; i += 1) {
      await engine.query(
        'INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9::timestamptz)',
        [`evt-mismatch-${i}`, i + 1, 'record.changed', 'v1', 'p-0', JSON.stringify({ id: `evt-mismatch-${i}` }), JSON.stringify({ i }), 'ctx-1', now.toISOString()],
      );
    }

    let droppedOne = false;
    const mismatchSql: ApplicationPostgresSql = {
      ...sql,
      async unsafe(query, parameters) {
        const rows = await sql.unsafe(query, parameters);
        if (!droppedOne && query.includes(`"archimancy_public_stream_events_p${today}"`) && query.includes('WHERE ctid >=') && rows.length > 0) {
          droppedOne = true;
          return rows.slice(1);
        }
        return rows;
      },
    };
    const onPartitionArchived = vi.fn();
    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-tid-mismatch-test-'));
    try {
      await expect(archivePostgresCommandBookkeepingPartitions({
        sql: mismatchSql,
        application: 'demo-app',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
        batchSize: 10,
      })).rejects.toThrow(/archimancy-bookkeeping-archive-count-mismatch:.*scanned 2 row\(s\), expected 3/u);

      expect(onPartitionArchived).not.toHaveBeenCalled();
      const receipts = await engine.query<{ total: number }>(
        "SELECT count(*)::int AS total FROM archimancy_bookkeeping_archive_receipts WHERE table_name = 'archimancy_public_stream_events' AND partition_name = $1",
        [`archimancy_public_stream_events_p${today}`],
      );
      expect(receipts.rows[0]?.total).toBe(0);
      await expect(readFile(join(archiveDir, `table=archimancy_public_stream_events/partition=archimancy_public_stream_events_p${today}/manifest.json`), 'utf8')).rejects.toThrow();
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });

  it('aborts fail-closed when count(*) verification returns no usable count, and succeeds on empty partitions (0 === 0)', async () => {
    await engine.exec(applicationModelMigrationSql(record));
    const now = new Date();
    const today = now.toISOString().slice(0, 10).replaceAll('-', '');
    const later = new Date(now.getTime() + 4 * day).toISOString();

    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-tid-empty-test-'));
    try {
      // First verify unavailable count fails closed without writing a receipt.
      const unavailableSql: ApplicationPostgresSql = {
        ...sql,
        async unsafe(query, parameters) {
          if (query.includes('SELECT count(*)::bigint AS total FROM')) {
            return [];
          }
          return sql.unsafe(query, parameters);
        },
      };
      const onPartitionArchived = vi.fn();
      await expect(archivePostgresCommandBookkeepingPartitions({
        sql: unavailableSql,
        application: 'demo-app',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
        onPartitionArchived,
      })).rejects.toThrow(/archimancy-bookkeeping-archive-count-unavailable/u);
      expect(onPartitionArchived).not.toHaveBeenCalled();
      expect((await engine.query<{ total: number }>(
        "SELECT count(*)::int AS total FROM archimancy_bookkeeping_archive_receipts WHERE table_name = 'archimancy_public_stream_events' AND partition_name = $1",
        [`archimancy_public_stream_events_p${today}`],
      )).rows[0]?.total).toBe(0);

      // Next verify normal empty partitions pass 0 === 0 and write receipts.
      const archived = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'demo-app',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
      });
      const receipt = archived.archived.find(item => item.table === 'archimancy_public_stream_events' && item.partition === `archimancy_public_stream_events_p${today}`);
      expect(receipt).toBeDefined();
      expect(receipt?.rowCount).toBe(0);
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  });
});

const legacySchema = [
  'CREATE TABLE archimancy_command_admissions (scope text PRIMARY KEY, command text NOT NULL, binding_id text NOT NULL, command_id text NOT NULL, authorization_receipt jsonb NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now())',
  'CREATE UNIQUE INDEX archimancy_command_admissions_intent_key ON archimancy_command_admissions (scope)',
  'CREATE TABLE archimancy_command_inbox (scope text PRIMARY KEY, binding_id text NOT NULL, model text NOT NULL, target_key text NOT NULL, idempotency_key text NOT NULL, message_id text NOT NULL, input jsonb NOT NULL, authorization_receipt jsonb, received_at timestamptz NOT NULL DEFAULT now())',
  'CREATE INDEX archimancy_command_inbox_cleanup ON archimancy_command_inbox (binding_id, received_at, scope)',
  'CREATE TABLE archimancy_command_results (scope text PRIMARY KEY REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, output jsonb, error jsonb, model_revision text NOT NULL, model_snapshot jsonb, model_deleted boolean NOT NULL DEFAULT false, completed_at timestamptz NOT NULL DEFAULT now(), CHECK ((output IS NULL) <> (error IS NULL)))',
  'CREATE TABLE archimancy_model_history (id text PRIMARY KEY, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, model text NOT NULL, target_key text NOT NULL, before_state jsonb NOT NULL, after_state jsonb NOT NULL, model_revision text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now())',
  'CREATE TABLE archimancy_event_outbox (id text PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())',
  'CREATE UNIQUE INDEX archimancy_event_outbox_sequence ON archimancy_event_outbox (sequence)',
  'CREATE TABLE archimancy_public_stream_events (id text PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, context_digest text, recorded_at timestamptz NOT NULL)',
  'CREATE UNIQUE INDEX archimancy_public_stream_events_sequence ON archimancy_public_stream_events (sequence)',
  'CREATE TABLE archimancy_command_outbox (id text PRIMARY KEY, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())',
];

const RecordChanged = {
  ...event('record.changed.v1', { payload: type({ title: 'string' }) }),
  partition: () => 'r1',
} satisfies PostgresModelCommandEventDefinition;

function rename(transaction: ApplicationPostgresTransactionSql, id: string, title: string, extra: Record<string, string> = {}, emit = false) {
  const record = model('Record', 'retained_records');
  return {
    bindingId: 'record.rename',
    operation: 'update' as const,
    command: { name: 'models.Record.rename', version: 'v1' },
    schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
    model: record,
    models: [record],
    ordering: 'serial' as const, retry: { mode: 'never' as const }, history: true, outbox: [] as PostgresModelCommandEventDefinition[], commands: [],
    missing: 'initialize' as const,
    initialize: () => ({ title: 'initial' }),
    message: { id, input: { title }, targetKey: 'r1', idempotencyKey: id },
    transaction,
    async handler(target: { patch(patch: { readonly spec: Record<string, string> }): void }, _input: unknown, context: { emit(definition: typeof RecordChanged, payload: { readonly title: string }): void }) {
      target.patch({ spec: { title, ...extra } });
      if (emit) context.emit(RecordChanged, { title });
      return { title };
    },
  };
}

function acknowledgement(messageId: string) {
  return { duplicate: false, sequence: 1, stream: 'events', subject: 'events.record.changed', messageId };
}

function envelope(id: string): string {
  return JSON.stringify({ id, contract: { name: 'record.changed', version: 'v1' }, payload: {}, recordedAt: new Date().toISOString(), partitionKey: 'r1' });
}

function model(name: string, tableName: string): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application-db',
    secretName: 'application-db-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_APPLICATION_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };
}

function postgresAdapter(engine: PGlite): ApplicationPostgresSql {
  const transactionAdapter = (database: PGlite | Transaction): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters) {
      if (query.includes('pg_advisory_xact_lock(')) return [];
      const result = await database.query<Record<string, unknown>>(query, [...(parameters ?? [])]);
      return result.rows;
    },
    json: value => JSON.stringify(value),
  });
  return {
    ...transactionAdapter(engine),
    begin: operation => engine.transaction(transaction => operation(transactionAdapter(transaction))),
    end: async () => undefined,
  };
}
