import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { event } from '../src/index.js';
import {
  executeFunctionNativePostgresModelInsert,
  type FunctionNativePostgresModelEditExecution,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

interface RecordedOutboxRow {
  readonly id: string;
  readonly scope: string;
  readonly contractName: string;
  readonly contractVersion: string;
  readonly partitionKey: string;
  readonly envelope: Readonly<Record<string, unknown>>;
  readonly payload: Readonly<Record<string, unknown>>;
}

interface RecordedPublicStreamRow {
  readonly id: string;
  readonly contractName: string;
  readonly contractVersion: string;
  readonly partitionKey: string;
  readonly envelope: Readonly<Record<string, unknown>>;
  readonly payload: Readonly<Record<string, unknown>>;
}

function createFakeNativeTransaction(options: { readonly conflictOnInsert?: boolean } = {}) {
  const outboxRows: RecordedOutboxRow[] = [];
  const publicStreamRows: RecordedPublicStreamRow[] = [];
  const insertedRows: Array<Readonly<Record<string, unknown>>> = [];
  const changeRows: Array<readonly unknown[]> = [];

  const unwrapJson = (value: unknown): Readonly<Record<string, unknown>> => {
    if (typeof value === 'string') {
      // typecast: test double parses serialized JSONB parameter values written by the runtime.
      return JSON.parse(value) as Readonly<Record<string, unknown>>;
    }
    if (value && typeof value === 'object') {
      const candidate = Reflect.get(value, 'value') ?? value;
      // typecast: test double unwraps postgres json parameter wrapper objects.
      return candidate as Readonly<Record<string, unknown>>;
    }
    return {};
  };

  const transaction: ApplicationPostgresTransactionSql = {
    json(value: unknown) {
      return { value };
    },
    async unsafe(query: string, params: readonly unknown[] = []) {
      const normalized = query.trim();
      if (normalized.startsWith('SELECT output, error, model_revision, model_snapshot, model_deleted FROM archimancy_command_results')) {
        return [];
      }
      if (normalized.startsWith('SELECT id, input FROM archimancy_command_inbox')) {
        return [];
      }
      if (normalized.startsWith('INSERT INTO "published_assets"') || normalized.startsWith('INSERT INTO "public"."published_assets"')) {
        if (options.conflictOnInsert) return [];
        const row = {
          id: params[0],
          title: params[1],
          source_url: params[2],
          revision: params[3],
        };
        insertedRows.push(row);
        return [row];
      }
      if (normalized.startsWith('INSERT INTO "secondary_items"') || normalized.startsWith('INSERT INTO "public"."secondary_items"')) {
        const row = {
          id: params[0],
          label: params[1],
        };
        insertedRows.push(row);
        return [row];
      }
      if (normalized.startsWith('INSERT INTO archimancy_event_outbox')) {
        outboxRows.push({
          id: String(params[0]),
          scope: String(params[1]),
          contractName: String(params[2]),
          contractVersion: String(params[3]),
          partitionKey: String(params[4]),
          envelope: unwrapJson(params[5]),
          payload: unwrapJson(params[6]),
        });
        return [];
      }
      if (normalized.startsWith('INSERT INTO archimancy_public_stream_events')) {
        publicStreamRows.push({
          id: String(params[0]),
          contractName: String(params[1]),
          contractVersion: String(params[2]),
          partitionKey: String(params[3]),
          envelope: unwrapJson(params[4]),
          payload: unwrapJson(params[5]),
        });
        return [];
      }
      if (normalized.startsWith('INSERT INTO archimancy_model_changes')) {
        changeRows.push(params);
        return [];
      }
      return [];
    },
  };

  return { transaction, outboxRows, publicStreamRows, insertedRows, changeRows };
}

const publishedAssetRuntime: ApplicationRuntimeModelContract = {
  name: 'PublishedAsset',
  tableName: 'published_assets',
  database: 'application',
  provider: 'postgres',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_DB_APPLICATION_URL',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    schema: 'public',
    identity: { property: 'id', column: 'id' },
    revision: { property: 'revision', column: 'revision' },
    columns: [
      { property: 'id', column: 'id', nullable: false, logicalType: 'string' },
      { property: 'title', column: 'title', nullable: false, logicalType: 'string' },
      { property: 'sourceUrl', column: 'source_url', nullable: false, logicalType: 'string' },
      { property: 'revision', column: 'revision', nullable: false, logicalType: 'string' },
    ],
  },
};

const secondaryItemRuntime: ApplicationRuntimeModelContract = {
  name: 'SecondaryItem',
  tableName: 'secondary_items',
  database: 'application',
  provider: 'postgres',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_DB_APPLICATION_URL',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    schema: 'public',
    identity: { property: 'id', column: 'id' },
    columns: [
      { property: 'id', column: 'id', nullable: false, logicalType: 'string' },
      { property: 'label', column: 'label', nullable: false, logicalType: 'string' },
    ],
  },
};

const publishedAssetLifecycleEvents: NonNullable<FunctionNativePostgresModelEditExecution['lifecycleEvents']> = {
  created: event('models.PublishedAsset.created.v1', {
    payload: type({
      operation: "'create'",
      identity: 'string',
      value: { id: 'string', title: 'string', sourceUrl: 'string', revision: 'string' },
      'revision?': 'string',
    }),
  }),
  updated: event('models.PublishedAsset.updated.v1', {
    payload: type({
      operation: "'update'",
      identity: 'string',
      previous: { id: 'string', title: 'string', sourceUrl: 'string', revision: 'string' },
      current: { id: 'string', title: 'string', sourceUrl: 'string', revision: 'string' },
      changed: 'string[]',
      'revision?': 'string',
    }),
  }),
  deleted: event('models.PublishedAsset.deleted.v1', {
    payload: type({
      operation: "'delete'",
      identity: 'string',
      previous: { id: 'string', title: 'string', sourceUrl: 'string', revision: 'string' },
      tombstone: { identity: 'string', deleted: 'true' },
      'revision?': 'string',
    }),
  }),
};

const secondaryItemLifecycleEvents: NonNullable<FunctionNativePostgresModelEditExecution['lifecycleEvents']> = {
  created: event('models.SecondaryItem.created.v1', {
    payload: type({
      operation: "'create'",
      identity: 'string',
      value: { id: 'string', label: 'string' },
      'revision?': 'string',
    }),
  }),
  updated: event('models.SecondaryItem.updated.v1', {
    payload: type({
      operation: "'update'",
      identity: 'string',
      previous: { id: 'string', label: 'string' },
      current: { id: 'string', label: 'string' },
      changed: 'string[]',
      'revision?': 'string',
    }),
  }),
  deleted: event('models.SecondaryItem.deleted.v1', {
    payload: type({
      operation: "'delete'",
      identity: 'string',
      previous: { id: 'string', label: 'string' },
      tombstone: { identity: 'string', deleted: 'true' },
      'revision?': 'string',
    }),
  }),
};

describe('function-native Model.insert emits models.<Model>.created.v1 into archimancy_event_outbox', () => {
  it('emits models.<Model>.created.v1 atomically into archimancy_event_outbox and archimancy_public_stream_events with committed value and revision', async () => {
    const fake = createFakeNativeTransaction();
    const execution: FunctionNativePostgresModelEditExecution = {
      bindingId: 'feed.asset-publications',
      model: publishedAssetRuntime,
      models: [publishedAssetRuntime],
      outbox: [],
      lifecycleEvents: publishedAssetLifecycleEvents,
      databaseUrl: 'postgres://archimancy@127.0.0.1:5432/application',
      transaction: fake.transaction,
      delivery: {
        id: 'feed-item:pub-1',
        idempotencyKey: 'feed-item:pub-1',
        input: null,
        correlationId: 'corr-feed-1',
        causationId: 'cause-feed-1',
        recordedAt: '2026-12-03T12:00:00.000Z',
        context: {
          values: { principalScope: 'tenant-1' },
          digest: 'a'.repeat(64),
          changeScopes: { global: 'b'.repeat(64) },
        },
      },
    };

    const inserted = await executeFunctionNativePostgresModelInsert(execution, {
      id: 'asset-001',
      spec: { id: 'asset-001', title: 'Public Domain Etching', sourceUrl: 'https://assets.example.test/001.png' },
    });

    expect(inserted.id).toBe('asset-001');
    expect(inserted.revision).toBeTruthy();

    expect(fake.outboxRows).toHaveLength(1);
    const outboxEvent = fake.outboxRows[0];
    expect(outboxEvent?.contractName).toBe('models.PublishedAsset.created');
    expect(outboxEvent?.contractVersion).toBe('v1');
    expect(outboxEvent?.partitionKey).toBe('asset-001');
    // The outbox row refers to the public stream event, which holds the payload once.
    expect(outboxEvent?.payload).toEqual({});
    expect(fake.publicStreamRows.find(row => row.id === outboxEvent?.id)?.payload).toEqual({
      operation: 'create',
      identity: 'asset-001',
      value: {
        id: 'asset-001',
        title: 'Public Domain Etching',
        sourceUrl: 'https://assets.example.test/001.png',
        revision: inserted.revision,
      },
      revision: inserted.revision,
    });
    const streamed = fake.publicStreamRows.find(row => row.id === outboxEvent?.id);
    expect(streamed?.envelope.correlationId).toBe('corr-feed-1');
    expect(streamed?.envelope.causationId).toBe('feed-item:pub-1');

    expect(fake.publicStreamRows).toHaveLength(1);
    expect(fake.publicStreamRows[0]?.contractName).toBe('models.PublishedAsset.created');
    expect(fake.publicStreamRows[0]?.partitionKey).toBe('asset-001');
  });

  it('emits the target model created event when inserting into a secondary writeModel', async () => {
    const fake = createFakeNativeTransaction();
    const execution: FunctionNativePostgresModelEditExecution = {
      bindingId: 'feed.multi-model',
      model: publishedAssetRuntime,
      models: [publishedAssetRuntime, secondaryItemRuntime],
      outbox: [],
      lifecycleEvents: publishedAssetLifecycleEvents,
      writeModels: {
        PublishedAsset: { lifecycleEvents: publishedAssetLifecycleEvents },
        SecondaryItem: { lifecycleEvents: secondaryItemLifecycleEvents },
      },
      databaseUrl: 'postgres://archimancy@127.0.0.1:5432/application',
      transaction: fake.transaction,
      delivery: {
        id: 'feed-item:sec-1',
        idempotencyKey: 'feed-item:sec-1',
        input: null,
        recordedAt: '2026-12-03T12:00:00.000Z',
        context: { values: {}, digest: 'a'.repeat(64), changeScopes: { global: 'b'.repeat(64) } },
      },
    };

    const inserted = await executeFunctionNativePostgresModelInsert(execution, {
      model: 'SecondaryItem',
      id: 'sec-1',
      spec: { id: 'sec-1', label: 'Derived Entry' },
    });

    expect(inserted.id).toBe('sec-1');
    expect(fake.outboxRows).toHaveLength(1);
    expect(fake.outboxRows[0]?.contractName).toBe('models.SecondaryItem.created');
    expect(fake.publicStreamRows.find(row => row.id === fake.outboxRows[0]?.id)?.payload).toEqual({
      operation: 'create',
      identity: 'sec-1',
      value: { id: 'sec-1', label: 'Derived Entry' },
      revision: inserted.revision,
    });
  });

  it('emits ZERO created events on duplicate targetExists conflict and fails closed when lifecycleEvents.created is missing or mismatched', async () => {
    const conflictFake = createFakeNativeTransaction({ conflictOnInsert: true });
    const baseExecution: FunctionNativePostgresModelEditExecution = {
      bindingId: 'feed.asset-publications',
      model: publishedAssetRuntime,
      models: [publishedAssetRuntime],
      outbox: [],
      lifecycleEvents: publishedAssetLifecycleEvents,
      databaseUrl: 'postgres://archimancy@127.0.0.1:5432/application',
      transaction: conflictFake.transaction,
      delivery: {
        id: 'feed-item:dup-1',
        idempotencyKey: 'feed-item:dup-1',
        input: null,
        recordedAt: '2026-12-03T12:00:00.000Z',
        context: { values: {}, digest: 'a'.repeat(64), changeScopes: { global: 'b'.repeat(64) } },
      },
    };

    await expect(
      executeFunctionNativePostgresModelInsert(baseExecution, {
        id: 'asset-existing',
        spec: { id: 'asset-existing', title: 'Duplicate', sourceUrl: 'https://assets.example.test/dup.png' },
      }),
    ).rejects.toThrow();
    expect(conflictFake.outboxRows).toHaveLength(0);

    // Missing lifecycleEvents.created fails closed
    const { created: _omitCreated, ...withoutCreated } = publishedAssetLifecycleEvents;
    await expect(
      executeFunctionNativePostgresModelInsert(
        { ...baseExecution, lifecycleEvents: withoutCreated },
        { id: 'asset-missing', spec: { id: 'asset-missing', title: 'Missing', sourceUrl: 'https://assets.example.test/m.png' } },
      ),
    ).rejects.toThrow('archimancy-function-native-lifecycle-contract-missing');

    // Foreign/mismatched lifecycleEvents.created fails closed
    const foreignFake = createFakeNativeTransaction();
    const foreignCreated = secondaryItemLifecycleEvents.created;
    if (!foreignCreated) throw new Error('Expected the secondary item created lifecycle event.');
    await expect(
      executeFunctionNativePostgresModelInsert(
        {
          ...baseExecution,
          transaction: foreignFake.transaction,
          lifecycleEvents: {
            ...publishedAssetLifecycleEvents,
            created: foreignCreated,
          },
        },
        { id: 'asset-foreign', spec: { id: 'asset-foreign', title: 'Foreign', sourceUrl: 'https://assets.example.test/f.png' } },
      ),
    ).rejects.toThrow('archimancy-function-native-lifecycle-contract-invalid');
  });
});
