// typecast-file-boundary: throwaway local PostgreSQL catalog queries and benchmark fixtures.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import { PostgresApplicationOperationalObservationRepository, prepareApplicationOperationalObservationPostgres } from '../../operations/src/observations.js';
import { canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  closePostgresModelCommandRuntime,
  executeFunctionNativePostgresModelEdit,
  executeFunctionNativePostgresTransaction,
  executePostgresModelCommand,
  type FunctionNativePostgresNestedOperation,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { createApplicationFunctionNativeOperationHandle } from '../src/stream-worker-runtime.js';

function hasLocalPostgresBinaries(): boolean {
  const initdb = spawnSync('initdb', ['--version'], { encoding: 'utf8' });
  const postgres = spawnSync('postgres', ['--version'], { encoding: 'utf8' });
  return initdb.status === 0 && postgres.status === 0;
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

async function startThrowawayPostgres(): Promise<{
  readonly url: string;
  readonly stop: () => Promise<void>;
}> {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-wal-test-'));
  const data = join(directory, 'data');
  const init = spawnSync('initdb', ['-D', data, '-U', 'bench', '--auth=trust', '--no-sync', '-E', 'UTF8'], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (init.status !== 0) {
    await rm(directory, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr}`);
  }
  const port = await freePort();
  const child = spawn(
    'postgres',
    ['-D', data, '-k', directory, '-h', '127.0.0.1', '-p', String(port), '-c', 'fsync=off'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  const url = `postgres://bench@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      await rm(directory, { recursive: true, force: true });
      throw new Error(`postgres exited early: ${stderr}`);
    }
    const probe = await createApplicationPostgresSql(url, { max: 1 });
    try {
      await probe.unsafe('SELECT 1');
      ready = true;
      await probe.end();
      break;
    } catch {
      await probe.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!ready) {
    child.kill('SIGTERM');
    await rm(directory, { recursive: true, force: true });
    throw new Error(`postgres did not become ready: ${stderr}`);
  }
  return {
    url,
    async stop() {
      child.kill('SIGINT');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', () => resolve());
      });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function nativeModel(
  name: string,
  table: string,
  columns: readonly { readonly property: string; readonly column: string; readonly valueType: string }[],
): ApplicationRuntimeModelContract {
  return {
    name,
    tableName: table,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application',
    secretName: 'application-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_WAL_TEST_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
    storageShape: 'native-relational',
    nativeRelational: {
      schema: 'public',
      identity: { property: 'id', column: 'id' },
      revision: { property: 'revision', column: 'revision' },
      columns: columns.map((column) => ({
        property: column.property,
        column: column.column,
        logicalType: column.valueType,
        nullable: false,
      })),
    },
  };
}

const documentModel = nativeModel('WalDocument', 'wal_documents', [
  { property: 'id', column: 'id', valueType: 'string' },
  { property: 'title', column: 'title', valueType: 'string' },
  { property: 'revision', column: 'revision', valueType: 'string' },
]);
const itemModel = nativeModel('WalItem', 'wal_items', [
  { property: 'id', column: 'id', valueType: 'string' },
  { property: 'documentId', column: 'document_id', valueType: 'string' },
  { property: 'ordinal', column: 'ordinal', valueType: 'number' },
  { property: 'payload', column: 'payload', valueType: 'json' },
  { property: 'revision', column: 'revision', valueType: 'string' },
]);

const admittedContext = Object.freeze({
  values: {},
  digest: 'a'.repeat(64),
  changeScopes: { global: 'b'.repeat(64) },
});

async function measureWalBytes(sql: ApplicationPostgresSql, work: () => Promise<void>): Promise<number> {
  const startRows = await sql.unsafe('SELECT pg_current_wal_lsn()::text AS lsn') as readonly { readonly lsn: string }[];
  const startLsn = startRows[0]?.lsn;
  if (!startLsn) throw new Error('Expected start LSN.');
  await work();
  const endRows = await sql.unsafe('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn)::bigint AS bytes', [startLsn]) as readonly { readonly bytes: string | number }[];
  return Number(endRows[0]?.bytes ?? 0);
}

describe.runIf(hasLocalPostgresBinaries())('PostgreSQL 17 WAL write-amplification regression guards', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;

  beforeAll(async () => {
    pg = await startThrowawayPostgres();
    sql = await createApplicationPostgresSql(pg.url, { max: 4 });
    await sql.unsafe(`
      CREATE TABLE wal_documents (id text PRIMARY KEY, title text NOT NULL, revision text NOT NULL);
      CREATE TABLE wal_items (id text PRIMARY KEY, document_id text NOT NULL, ordinal integer NOT NULL, payload jsonb NOT NULL, revision text NOT NULL);
      CREATE INDEX wal_items_document ON wal_items (document_id, ordinal);
    `);
    await sql.unsafe(frameworkMigrationSql([]));
    await prepareApplicationOperationalObservationPostgres(sql);
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  it('cuts WAL >60% on a 25-write batch when unconsumed lifecycle events are suppressed and model changes coalesce to invalidation granularity', async () => {
    const db = sql;
    if (!db) throw new Error('Expected database.');
    const docEvent = { id: 'models.WalDocument.updated.v1', name: 'models.WalDocument.updated', version: 'v1' };
    const itemEvent = { id: 'models.WalItem.created.v1', name: 'models.WalItem.created', version: 'v1' };
    const createItemHandle = createApplicationFunctionNativeOperationHandle<{ readonly id: string } & Record<string, unknown>, object>({
      operation: {
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: 'models.WalItem.create.v1',
        model: 'WalItem',
        name: 'create',
        operation: 'create',
        transport: 'command',
      },
      command: { id: 'models.WalItem.create.v1' },
      key: (input) => input.id,
    });

    const runBatch = async (prefix: string, optimized: boolean) => {
      const nestedItem: FunctionNativePostgresNestedOperation = {
        operationId: 'models.WalItem.create.v1',
        bindingId: 'WalItem.create',
        operation: 'create',
        command: { name: 'models.WalItem.create', version: 'v1' },
        errors: [],
        schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
        model: itemModel,
        models: [itemModel],
        selfRead: false,
        historyModels: [],
        retry: { mode: 'never' },
        history: false,
        // typecast: minimal event definition contract for kernel tests.
        outbox: [itemEvent as never],
        ...(optimized ? { suppressedEvents: [itemEvent.id], changeLogGranularity: 'invalidation' as const } : {}),
        commands: [],
        ordering: 'serial',
        initialize: (input) => input,
        async handler(target, _input, commandContext) {
          // typecast: minimal event definition contract for kernel tests.
          commandContext.emit(itemEvent as never, { operation: 'create', identity: target.id, value: target.value });
          return {};
        },
      };

      const docId = `${prefix}-doc`;
      await db.begin((transaction) => executePostgresModelCommand<Record<string, unknown>, object, object, object>({
        bindingId: 'wal.batch',
        command: { name: 'function-native.wal.batch', version: 'v1' },
        model: documentModel,
        models: [documentModel, itemModel],
        selfRead: true,
        history: false,
        // typecast: minimal event definition contract for kernel tests.
        outbox: [docEvent as never],
        ...(optimized ? { suppressedEvents: [docEvent.id], changeLogGranularity: 'invalidation' as const } : {}),
        commands: [],
        atomicOperations: [nestedItem],
        ordering: 'serial',
        missing: 'allow',
        retry: { mode: 'never' },
        preserveUnchangedTarget: true,
        message: {
          id: `${prefix}-msg`,
          input: { docId },
          targetKey: docId,
          idempotencyKey: `${prefix}-msg`,
          recordedAt: '2026-12-08T12:00:00.000Z',
          context: admittedContext,
        },
        transaction,
        async handler(target, _input, commandContext) {
          target.patch({ spec: { id: docId, title: `Doc ${prefix}` } });
          for (let i = 0; i < 24; i += 1) {
            await createItemHandle({
              id: `${prefix}-item-${i}`,
              documentId: docId,
              ordinal: i,
              payload: { summary: `Neutral item ${i}`, tags: ['a', 'b'] },
            });
          }
          // typecast: minimal event definition contract for kernel tests.
          commandContext.emit(docEvent as never, { operation: 'update', identity: docId, current: target.value });
          return { count: 24 };
        },
      }));
    };

    // Warm up pages/indexes once before measuring.
    await runBatch('warmup-a', false);
    await runBatch('warmup-b', true);
    await db.unsafe('TRUNCATE archimancy_public_stream_events, archimancy_event_outbox, archimancy_model_changes, archimancy_command_results, archimancy_command_inbox CASCADE');

    const beforeBytes = await measureWalBytes(db, () => runBatch('before', false));
    const [beforeCounts] = await db.unsafe(`
      SELECT
        (SELECT count(*)::int FROM archimancy_public_stream_events) AS stream_events,
        (SELECT count(*)::int FROM archimancy_event_outbox) AS outbox_rows,
        (SELECT count(*)::int FROM archimancy_model_changes) AS model_changes
    `) as readonly { readonly stream_events: number; readonly outbox_rows: number; readonly model_changes: number }[];
    expect(beforeCounts).toEqual({ stream_events: 25, outbox_rows: 25, model_changes: 25 });

    await db.unsafe('TRUNCATE archimancy_public_stream_events, archimancy_event_outbox, archimancy_model_changes, archimancy_command_results, archimancy_command_inbox CASCADE');

    const afterBytes = await measureWalBytes(db, () => runBatch('after', true));
    const [afterCounts] = await db.unsafe(`
      SELECT
        (SELECT count(*)::int FROM archimancy_public_stream_events) AS stream_events,
        (SELECT count(*)::int FROM archimancy_event_outbox) AS outbox_rows,
        (SELECT count(*)::int FROM archimancy_model_changes) AS model_changes
    `) as readonly { readonly stream_events: number; readonly outbox_rows: number; readonly model_changes: number }[];
    // Unconsumed lifecycle events produce 0 stream/outbox rows; 25 model writes across 2 models coalesce to 2 invalidation rows.
    expect(afterCounts).toEqual({ stream_events: 0, outbox_rows: 0, model_changes: 2 });
    expect(afterBytes).toBeLessThan(beforeBytes * 0.4);
  }, 60_000);

  it('records one outer inbox and result row for a 20-write function-native transaction and replays without re-running nested writes', async () => {
    const db = sql;
    const url = pg?.url;
    if (!db || !url) throw new Error('Expected database.');
    await db.unsafe('TRUNCATE archimancy_command_results, archimancy_command_inbox CASCADE');
    let handlerCalls = 0;
    const createItemHandle = createApplicationFunctionNativeOperationHandle<{ readonly id: string } & Record<string, unknown>, { readonly id: string }>({
      operation: {
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: 'models.WalItem.create.v1',
        model: 'WalItem',
        name: 'create',
        operation: 'create',
        transport: 'command',
      },
      command: { id: 'models.WalItem.create.v1' },
      key: (input) => input.id,
    });
    const nestedItem: FunctionNativePostgresNestedOperation = {
      operationId: 'models.WalItem.create.v1',
      bindingId: 'WalItem.create',
      operation: 'create',
      command: { name: 'models.WalItem.create', version: 'v1' },
      errors: [],
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: itemModel,
      models: [itemModel],
      selfRead: false,
      historyModels: [],
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      changeLogGranularity: 'invalidation',
      commands: [],
      ordering: 'serial',
      initialize: (input) => input,
      async handler(target) {
        handlerCalls += 1;
        return { id: target.id };
      },
    };
    const delivery = {
      id: 'fn-batch-delivery-1',
      idempotencyKey: 'fn-batch-delivery-1',
      input: { batch: 'alpha' },
      recordedAt: '2026-12-08T12:00:00.000Z',
      context: admittedContext,
    };
    const run = (input: JsonValue = delivery.input) => executeFunctionNativePostgresTransaction(
      {
        bindingId: 'wal.fn-batch',
        databaseUrl: url,
        connectionModel: itemModel,
        operations: [nestedItem],
        delivery: { ...delivery, input },
      },
      async () => {
        const ids: string[] = [];
        for (let i = 0; i < 20; i += 1) {
          const out = await createItemHandle({
            id: `fn-batch-item-${i}`,
            documentId: 'fn-batch-doc',
            ordinal: i,
            payload: { index: i },
          });
          ids.push(out.id);
        }
        return ids;
      },
    );

    const first = await run();
    expect(first).toHaveLength(20);
    expect(handlerCalls).toBe(20);
    const [counts] = await db.unsafe(`
      SELECT
        (SELECT count(*)::int FROM archimancy_command_inbox) AS inbox_rows,
        (SELECT count(*)::int FROM archimancy_command_results) AS result_rows
    `) as readonly { readonly inbox_rows: number; readonly result_rows: number }[];
    expect(counts).toEqual({ inbox_rows: 1, result_rows: 1 });

    // Replay returns the exact original 20 outputs without re-invoking any nested command.
    const replayed = await run();
    expect(replayed).toEqual(first);
    expect(handlerCalls).toBe(20);

    // Conflicting input fails closed on replay.
    await expect(run({ batch: 'different' })).rejects.toThrow('archimancy-command-input-conflict');
  }, 60_000);

  it('stores a compact digest instead of >4KB raw submitted input in archimancy_command_inbox while preserving replay conflict detection', async () => {
    const db = sql;
    const url = pg?.url;
    if (!db || !url) throw new Error('Expected database.');
    await db.unsafe('TRUNCATE archimancy_command_results, archimancy_command_inbox CASCADE');
    await db.unsafe("INSERT INTO wal_documents (id, title, revision) VALUES ('large-doc', 'Initial', 'rev-0')");
    const largeBlob = 'x'.repeat(48_000);
    const largeInputA = { blob: largeBlob, meta: { b: 2, a: 1 } };
    const largeInputReordered = { meta: { a: 1, b: 2 }, blob: largeBlob };
    const largeInputMutated = { blob: `${largeBlob.slice(0, -1)}y`, meta: { b: 2, a: 1 } };

    const editExecution = (input: JsonValue) => ({
      bindingId: 'wal.large-input',
      model: documentModel,
      models: [documentModel],
      outbox: [],
      lifecycleEvents: { consumedOnly: true },
      changeLogGranularity: 'invalidation' as const,
      databaseUrl: pg!.url,
      delivery: {
        id: 'large-input-delivery',
        idempotencyKey: 'large-input-delivery',
        input,
        recordedAt: '2026-12-08T12:00:00.000Z',
        context: admittedContext,
      },
    });

    await executeFunctionNativePostgresModelEdit(editExecution(largeInputA), {
      model: 'WalDocument',
      identity: 'large-doc',
      handler: async (doc) => {
        await doc.update({ title: 'Updated' });
        return { ok: true };
      },
    });

    const [inboxRow] = await db.unsafe(
      'SELECT input, octet_length(input::text)::int AS bytes FROM archimancy_command_inbox LIMIT 1',
    ) as readonly { readonly input: Record<string, unknown>; readonly bytes: number }[];
    expect(inboxRow?.input.canonicalInput).toBeUndefined();
    expect(typeof inboxRow?.input.inputDigest).toBe('string');
    expect(inboxRow?.input.inputBytes).toBeGreaterThan(48_000);
    expect(inboxRow?.bytes).toBeLessThan(200);

    // Identical payload with reordered keys replays cleanly.
    await expect(executeFunctionNativePostgresModelEdit(editExecution(largeInputReordered), {
      model: 'WalDocument',
      identity: 'large-doc',
      handler: async () => ({ ok: false }),
    })).resolves.toEqual({ ok: true });

    // Single-byte mutation fails closed with input conflict.
    await expect(executeFunctionNativePostgresModelEdit(editExecution(largeInputMutated), {
      model: 'WalDocument',
      identity: 'large-doc',
      handler: async () => ({ ok: false }),
    })).rejects.toThrow('archimancy-command-input-conflict');
  }, 60_000);

  it('skips no-op archimancy_operational_observations updates in SQL across pods with zero WAL bytes', async () => {
    const db = sql;
    if (!db) throw new Error('Expected database.');
    const storeA = new PostgresApplicationOperationalObservationRepository(db, 'neutral-app');
    const storeB = new PostgresApplicationOperationalObservationRepository(db, 'neutral-app');

    const baseObservation = {
      id: 'obs-neutral-1',
      domain: 'eventConsumer' as const,
      subject: 'neutral-subject',
      authority: 'delivery' as const,
      state: 'ready' as const,
      source: 'neutral-worker',
      evidence: { pending: 0 },
      observedAt: '2026-12-08T12:00:00.000Z',
      expiresAt: '2026-12-08T12:05:00.000Z',
    };
    await storeA.upsert(baseObservation);
    const [initialTuple] = await db.unsafe(
      "SELECT ctid::text AS ctid FROM archimancy_operational_observations WHERE application = 'neutral-app' AND id = 'obs-neutral-1'",
    ) as readonly { readonly ctid: string }[];

    // Second pod (fresh in-memory cache) upserting identical state 5 seconds later skips the heap/index update (ctid unchanged).
    const noopWal = await measureWalBytes(db, async () => {
      await storeB.upsert({
        ...baseObservation,
        observedAt: '2026-12-08T12:00:05.000Z',
        expiresAt: '2026-12-08T12:05:05.000Z',
      });
    });
    const [afterNoopTuple] = await db.unsafe(
      "SELECT ctid::text AS ctid FROM archimancy_operational_observations WHERE application = 'neutral-app' AND id = 'obs-neutral-1'",
    ) as readonly { readonly ctid: string }[];
    expect(afterNoopTuple?.ctid).toBe(initialTuple?.ctid);
    expect(noopWal).toBeLessThan(200);

    // Semantic state change updates immediately (ctid advances and writes real WAL).
    const changeWal = await measureWalBytes(db, async () => {
      await storeB.upsert({
        ...baseObservation,
        state: 'degraded',
        reason: 'backlog-detected',
        evidence: { pending: 42 },
        observedAt: '2026-12-08T12:00:06.000Z',
        expiresAt: '2026-12-08T12:05:06.000Z',
      });
    });
    const [afterChangeTuple] = await db.unsafe(
      "SELECT ctid::text AS ctid FROM archimancy_operational_observations WHERE application = 'neutral-app' AND id = 'obs-neutral-1'",
    ) as readonly { readonly ctid: string }[];
    expect(afterChangeTuple?.ctid).not.toBe(initialTuple?.ctid);
    expect(changeWal).toBeGreaterThan(noopWal * 3);
    const listed = await storeA.list({ domain: 'eventConsumer' });
    expect(listed.find((entry) => entry.id === 'obs-neutral-1')?.state).toBe('degraded');
  }, 60_000);

  it('replays inline and compact submitted-input envelopes across rolling upgrades on real PostgreSQL 17', async () => {
    const db = sql;
    const url = pg?.url;
    if (!db || !url) throw new Error('Expected database.');
    await db.unsafe('TRUNCATE archimancy_command_results, archimancy_command_inbox CASCADE');
    await db.unsafe("INSERT INTO wal_documents (id, title, revision) VALUES ('cross-doc', 'Before', 'rev-0')");

    const smallInput = { title: 'Cross', note: 'neutral-cross-envelope-payload' };
    const smallCanonical = canonicalJsonV1String(smallInput);
    const smallDigest = createHash('sha256').update(smallCanonical).digest('hex');
    const smallCompact = { inputDigest: smallDigest, inputBytes: Buffer.byteLength(smallCanonical, 'utf8') };

    const editExecution = (deliveryId: string, input: JsonValue) => ({
      bindingId: 'wal.cross-envelope',
      model: documentModel,
      models: [documentModel],
      outbox: [],
      lifecycleEvents: { consumedOnly: true },
      changeLogGranularity: 'invalidation' as const,
      databaseUrl: url,
      delivery: {
        id: deliveryId,
        idempotencyKey: deliveryId,
        input,
        recordedAt: '2026-12-08T12:00:00.000Z',
        context: admittedContext,
      },
    });

    // 1. Write an inline row (<= 4KB), then rewrite the stored row to its compact envelope
    //    (simulating a pre/post-upgrade row in archimancy_command_inbox) and replay with the same input.
    await executeFunctionNativePostgresModelEdit(editExecution('compact-stored-inline-replay', smallInput), {
      model: 'WalDocument',
      identity: 'cross-doc',
      handler: async (doc) => {
        await doc.update({ title: 'After' });
        return { ok: true };
      },
    });
    await db.unsafe(
      'UPDATE archimancy_command_inbox SET input = $1::text::jsonb WHERE idempotency_key = $2',
      [JSON.stringify(smallCompact), 'compact-stored-inline-replay'],
    );
    await expect(executeFunctionNativePostgresModelEdit(editExecution('compact-stored-inline-replay', smallInput), {
      model: 'WalDocument',
      identity: 'cross-doc',
      handler: async () => ({ ok: false }),
    })).resolves.toEqual({ ok: true });

    // A mutated input with a different digest still fails closed with archimancy-command-input-conflict.
    await expect(executeFunctionNativePostgresModelEdit(
      editExecution('compact-stored-inline-replay', { ...smallInput, note: 'mutated' }),
      {
        model: 'WalDocument',
        identity: 'cross-doc',
        handler: async () => ({ ok: false }),
      },
    )).rejects.toThrow('archimancy-command-input-conflict');

    // 2. Write a compact row (> 4KB), rewrite it to its inline envelope, and replay with the large input.
    const largeBlob = 'z'.repeat(8_192);
    const largeInput = { blob: largeBlob, meta: 'neutral' };
    const largeCanonical = canonicalJsonV1String(largeInput);
    const largeInline = {
      canonicalInput: largeCanonical,
      inputDigest: createHash('sha256').update(largeCanonical).digest('hex'),
    };
    await executeFunctionNativePostgresModelEdit(editExecution('inline-stored-compact-replay', largeInput), {
      model: 'WalDocument',
      identity: 'cross-doc',
      handler: async (doc) => {
        await doc.update({ title: 'AfterLarge' });
        return { ok: 'large' };
      },
    });
    await db.unsafe(
      'UPDATE archimancy_command_inbox SET input = $1::text::jsonb WHERE idempotency_key = $2',
      [JSON.stringify(largeInline), 'inline-stored-compact-replay'],
    );
    await expect(executeFunctionNativePostgresModelEdit(editExecution('inline-stored-compact-replay', largeInput), {
      model: 'WalDocument',
      identity: 'cross-doc',
      handler: async () => ({ ok: false }),
    })).resolves.toEqual({ ok: 'large' });
    await expect(executeFunctionNativePostgresModelEdit(
      editExecution('inline-stored-compact-replay', { blob: largeBlob, meta: 'changed' }),
      {
        model: 'WalDocument',
        identity: 'cross-doc',
        handler: async () => ({ ok: false }),
      },
    )).rejects.toThrow('archimancy-command-input-conflict');
  }, 60_000);
});
