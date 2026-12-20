// typecast-file-boundary: runtime tests assemble minimal SQL transaction doubles and command harnesses for deterministic verification.
import { createHash } from 'node:crypto';
import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { canonicalJsonV1String, type ApplicationCommandHandlerNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationModelOperationContract,
  applicationModelOperationRequestDigest,
  runApplicationModelOperation,
} from '../src/application-model-operations.js';
import type {
  ApplicationModelCommandContext,
  ApplicationModelCommandInitializeContext,
  ApplicationModelCommandTarget,
  ApplicationRuntimeModelContract,
} from '../src/application-models.js';
import { encodeNativeIdentity } from '../src/native-model-identity.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function createInMemoryCommandTransaction(initialRows: Record<string, Map<string, Record<string, unknown>>> = {}) {
  const tables = new Map<string, Map<string, Record<string, unknown>>>(
    Object.entries(initialRows).map(([name, rows]) => [name, new Map(rows)]),
  );
  const queries: Array<{ query: string; parameters: readonly unknown[] }> = [];
  const results = new Map<string, Record<string, unknown>>();
  const transaction: ApplicationPostgresTransactionSql = {
    json: (value) => value,
    async unsafe(query, parameters = []) {
      queries.push({ query, parameters });
      if (query.startsWith('SELECT * FROM archimancy_command_results') || query.includes('FROM archimancy_command_results')) {
        const scope = String(parameters[0]);
        const found = results.get(scope);
        return found ? [found] : [];
      }
      if (query.startsWith('INSERT INTO archimancy_command_results')) {
        results.set(String(parameters[0]), {
          output: parameters[1],
          error: null,
          model_revision: parameters[2],
          model_snapshot: parameters[3],
          model_deleted: parameters[4],
        });
        return [];
      }
      const selectMatch = /^SELECT\b.+FROM (?:"[^"]+"\.)?"([^"]+)" WHERE "?id"? = \$1/u.exec(query);
      if (selectMatch?.[1]) {
        const table = tables.get(selectMatch[1]);
        const row = table?.get(String(parameters[0]));
        return row ? [{ ...row }] : [];
      }
      const tupleSelectMatch = /^SELECT\b.+FROM (?:"[^"]+"\.)?"([^"]+)" WHERE (?:"item_key" = \$1 AND "tenant_id" = \$2|"tenant_id" = \$1 AND "item_key" = \$2)/u.exec(query);
      if (tupleSelectMatch?.[1]) {
        const table = tables.get(tupleSelectMatch[1]);
        const itemFirst = query.includes('"item_key" = $1');
        const tenantId = String(itemFirst ? parameters[1] : parameters[0]);
        const itemKey = String(itemFirst ? parameters[0] : parameters[1]);
        const row = table?.get(`${tenantId}:${itemKey}`);
        return row ? [{ ...row }] : [];
      }
      const insertMatch = /^INSERT INTO (?:"[^"]+"\.)?"([^"]+)" \(([^)]+)\)/u.exec(query);
      if (insertMatch?.[1] && insertMatch[2] && !insertMatch[1].startsWith('archimancy_')) {
        const tableName = insertMatch[1];
        const table = tables.get(tableName) ?? new Map<string, Record<string, unknown>>();
        tables.set(tableName, table);
        if (tableName === 'neutral_tuple_siblings') {
          const cols = insertMatch[2].split(',').map((col) => col.trim().replace(/^"|"$/gu, ''));
          const record: Record<string, unknown> = {};
          cols.forEach((col, index) => {
            record[col] = parameters[index];
          });
          table.set(`${String(record.tenant_id)}:${String(record.item_key)}`, record);
          return [record];
        }
        const id = String(parameters[0]);
        const spec = typeof parameters[1] === 'object' && parameters[1] !== null
          ? parameters[1] as Record<string, unknown>
          : {};
        const revision = String(parameters[2] ?? 'rev-1');
        const record = { id, spec, status: null, revision };
        table.set(id, record);
        return [record];
      }
      const updateMatch = /^UPDATE (?:"[^"]+"\.)?"([^"]+)"/u.exec(query);
      if (updateMatch?.[1] && !updateMatch[1].startsWith('archimancy_')) {
        const tableName = updateMatch[1];
        const table = tables.get(tableName) ?? new Map<string, Record<string, unknown>>();
        tables.set(tableName, table);
        if (tableName === 'neutral_tuple_siblings') {
          const itemFirst = query.includes('"item_key" = $2');
          const quantity = Number(parameters[0]);
          const tenantId = String(itemFirst ? parameters[2] : parameters[1]);
          const itemKey = String(itemFirst ? parameters[1] : parameters[2]);
          const record = { tenant_id: tenantId, item_key: itemKey, quantity };
          table.set(`${tenantId}:${itemKey}`, record);
          return [record];
        }
        const id = String(parameters[0]);
        const existing = table.get(id);
        if (!existing) return [];
        const updated = { ...existing, spec: parameters[1], status: parameters[2], revision: parameters[3] };
        table.set(id, updated);
        return [updated];
      }
      const deleteTupleMatch = /^DELETE FROM (?:"[^"]+"\.)?"neutral_tuple_siblings" WHERE \(?(?:"item_key" = \$1 AND "tenant_id" = \$2|"tenant_id" = \$1 AND "item_key" = \$2)\)?/u.exec(query);
      if (deleteTupleMatch) {
        const table = tables.get('neutral_tuple_siblings');
        const itemFirst = query.includes('"item_key" = $1');
        const tenantId = String(itemFirst ? parameters[1] : parameters[0]);
        const itemKey = String(itemFirst ? parameters[0] : parameters[1]);
        const removed = table?.get(`${tenantId}:${itemKey}`);
        table?.delete(`${tenantId}:${itemKey}`);
        return removed ? [removed] : [];
      }
      return [];
    },
  };
  return { transaction, tables, queries, results };
}

describe('F6-B command runtime: missing allow, context-aware initialize, and composite-tuple sibling models', () => {
  const baseModel: ApplicationRuntimeModelContract = {
    name: 'AlertRule',
    tableName: 'neutral_alert_rules',
    provider: 'postgres',
    database: 'alerts',
    clusterName: 'alerts',
    secretName: 'alerts-db',
    secretKey: 'uri',
    connectionEnvName: 'ALERTS_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };

  it('supports missing: "allow" when the target row does not exist without inserting a phantom row', async () => {
    const harness = createInMemoryCommandTransaction();
    let seenValue: unknown = 'sentinel';
    const outcome = await executePostgresModelCommand({
      bindingId: 'AlertRule-alerts.confirm.v1',
      command: { name: 'alerts.confirm', version: 'v1' },
      model: baseModel,
      transaction: harness.transaction,
      missing: 'allow',
      message: {
        id: 'msg-allow-1',
        input: { ruleId: 'rule-missing' },
        targetKey: 'rule-missing',
        idempotencyKey: 'confirm-rule-missing',
      },
      handler: async (target) => {
        seenValue = target.value;
        return { status: target.value ? 'confirmed' : 'missing' };
      },
    });
    expect(seenValue).toBeUndefined();
    expect(outcome.output).toEqual({ status: 'missing' });
    expect(harness.tables.get('neutral_alert_rules')?.size ?? 0).toBe(0);
    expect(harness.queries.some((q) => q.query.startsWith('INSERT INTO "neutral_alert_rules"'))).toBe(false);
    expect(harness.queries.some((q) => q.query.startsWith('UPDATE "neutral_alert_rules"'))).toBe(false);
  });

  it('allows a missing: "allow" handler to create the absent target when it calls target.patch({ spec })', async () => {
    const harness = createInMemoryCommandTransaction();
    const outcome = await executePostgresModelCommand({
      bindingId: 'AlertRule-alerts.upsert.v1',
      command: { name: 'alerts.upsert', version: 'v1' },
      model: baseModel,
      transaction: harness.transaction,
      missing: 'allow',
      message: {
        id: 'msg-allow-2',
        input: { ruleId: 'rule-new', threshold: 42 },
        targetKey: 'rule-new',
        idempotencyKey: 'upsert-rule-new',
      },
      handler: async (target, input: { ruleId: string; threshold: number }) => {
        if (!target.value) {
          target.patch({ spec: { id: input.ruleId, threshold: input.threshold } });
        }
        return { created: true, threshold: input.threshold };
      },
    });
    expect(outcome.output).toEqual({ created: true, threshold: 42 });
    expect(harness.tables.get('neutral_alert_rules')?.get('rule-new')).toMatchObject({
      id: 'rule-new',
      spec: { id: 'rule-new', threshold: 42 },
    });
  });

  it('passes principal, trustedContext, now, and id into missing.initialize(input, targetKey, context)', async () => {
    const harness = createInMemoryCommandTransaction();
    let capturedContext: ApplicationModelCommandInitializeContext | undefined;
    const outcome = await executePostgresModelCommand({
      bindingId: 'AlertRule-alerts.create-owner.v1',
      command: { name: 'alerts.createOwner', version: 'v1' },
      model: baseModel,
      transaction: harness.transaction,
      message: {
        id: 'msg-init-ctx-1',
        input: { label: 'daily' },
        targetKey: 'owner-rule-1',
        idempotencyKey: 'init-ctx-1',
        recordedAt: '2026-12-01T14:00:00.000Z',
        context: {
          values: {
            'archimancy.com/principal': {
              id: 'user-77',
              kind: 'human',
              identity: {
                id: 'user-77',
                kind: 'human',
                issuer: 'https://auth.example.test',
                subject: 'sub-77',
              },
              authenticationMethod: 'oidc',
              audience: ['neutral-alerts'],
              roles: ['member'],
              trustedContextDigest: 'sha256:test-digest',
              catalogRevision: 'cat-1',
              authorityRevision: 'rev-1',
              admittedAt: '2026-12-01T14:00:00.000Z',
            },
            workspaceId: 'ws-9',
          },
          digest: 'sha256:test-digest',
        },
      },
      initialize: (input: { label: string }, targetKey, context) => {
        capturedContext = context;
        return {
          id: targetKey,
          label: input.label,
          ownerId: context.principal?.id ?? 'unknown',
          workspaceId: String(context.trustedContext.workspaceId),
          createdAt: context.now,
          seedId: context.id('seed'),
        };
      },
      handler: async (target) => ({ ownerId: String(Reflect.get(target.value, 'ownerId')) }),
    });
    expect(capturedContext?.principal?.id).toBe('user-77');
    expect(capturedContext?.trustedContext).toEqual({ workspaceId: 'ws-9' });
    expect(capturedContext?.now).toBe('2026-12-01T14:00:00.000Z');
    expect(outcome.output).toEqual({ ownerId: 'user-77' });
    expect(harness.tables.get('neutral_alert_rules')?.get('owner-rule-1')).toMatchObject({
      spec: {
        ownerId: 'user-77',
        workspaceId: 'ws-9',
        createdAt: '2026-12-01T14:00:00.000Z',
      },
    });
  });

  it('supports composite-tuple sibling model create/get/patch/delete inside a command transaction', async () => {
    const tupleSiblingModel: ApplicationRuntimeModelContract = {
      name: 'TupleSibling',
      tableName: 'neutral_tuple_siblings',
      provider: 'postgres',
      storageShape: 'native-relational',
      database: 'alerts',
      clusterName: 'alerts',
      secretName: 'alerts-db',
      secretKey: 'uri',
      connectionEnvName: 'ALERTS_DATABASE_URL',
      constraints: [],
      indexes: [],
      retention: { mode: 'retain' },
      nativeRelational: {
        schema: 'public',
        identity: {
          property: 'tenantId',
          column: 'tenant_id',
          tuple: {
            apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1',
            fields: [
              { property: 'tenantId', column: 'tenant_id', valueType: 'text' },
              { property: 'itemKey', column: 'item_key', valueType: 'text' },
            ],
          },
        },
        columns: [
          { property: 'tenantId', column: 'tenant_id', logicalType: 'string', nullable: false },
          { property: 'itemKey', column: 'item_key', logicalType: 'string', nullable: false },
          { property: 'quantity', column: 'quantity', logicalType: 'number', nullable: false },
        ],
      },
    };
    const harness = createInMemoryCommandTransaction({
      neutral_alert_rules: new Map([['rule-1', { id: 'rule-1', spec: { id: 'rule-1' }, status: null, revision: 'rev-0' }]]),
    });
    const tupleId = { tenantId: 't-1', itemKey: 'sku-9' };
    const tupleIdentity = tupleSiblingModel.nativeRelational?.identity;
    if (!tupleIdentity) throw new Error('Expected nativeRelational identity on tuple sibling model.');
    const expectedEncoded = encodeNativeIdentity(tupleIdentity, tupleId);

    const outcome = await executePostgresModelCommand({
      bindingId: 'AlertRule-alerts.sync-sibling.v1',
      command: { name: 'alerts.syncSibling', version: 'v1' },
      model: baseModel,
      models: [baseModel, tupleSiblingModel],
      transaction: harness.transaction,
      message: {
        id: 'msg-tuple-1',
        input: {},
        targetKey: 'rule-1',
        idempotencyKey: 'tuple-1',
        context: {
          values: {},
          digest: 'sha256:tuple-test-digest',
          changeScopes: { global: '0'.repeat(64) },
        },
      },
      handler: async (_target, _input, context) => {
        const sibling = context.models.TupleSibling;
        if (!sibling) throw new Error('Expected TupleSibling participant client.');
        const created = await sibling.create({ spec: { tenantId: 't-1', itemKey: 'sku-9', quantity: 2 } });
        const loaded = await sibling.get({ id: tupleId as unknown as string });
        const patched = await sibling.patch({ id: tupleId as unknown as string }, { spec: { quantity: 5 } });
        await sibling.delete({ id: tupleId as unknown as string });
        const afterDelete = await sibling.get({ id: tupleId as unknown as string });
        return {
          createdId: created.id,
          loadedQuantity: Reflect.get(loaded?.spec ?? {}, 'quantity'),
          patchedQuantity: Reflect.get(patched.spec, 'quantity'),
          deletedGone: afterDelete === undefined,
        };
      },
    });

    expect(outcome.output).toEqual({
      createdId: expectedEncoded,
      loadedQuantity: 2,
      patchedQuantity: 5,
      deletedGone: true,
    });
  });
});

describe('F6-C Model.operation configurable requestDigest', () => {
  function setupModels() {
    const items = model('neutral_digest_items', {
      id: field.text('id').primaryKey(),
      generation: field.integer('generation').notNull(),
      value: field.text('value').notNull(),
    }, { name: 'DigestItem' });
    const hexRecords = model('neutral_digest_hex_records', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      outcome: field.text('outcome').notNull().default('rejected'),
      rejectionCode: field.text('rejection_code').notNull().default(''),
    }, { name: 'DigestHexRecord' });
    const optOutRecords = model('neutral_digest_optout_records', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      outcome: field.text('outcome').notNull().default('rejected'),
    }, { name: 'DigestOptOutRecord' });
    const application = app('neutral-model-op-digest');
    const database = application.database.postgres('items', { schema: { items, hexRecords, optOutRecords } });
    const DigestItem = application.model(items, { name: 'DigestItem', database });
    const DigestHexRecord = application.model(hexRecords, { name: 'DigestHexRecord', database });
    const DigestOptOutRecord = application.model(optOutRecords, { name: 'DigestOptOutRecord', database });
    return { application, DigestItem, DigestHexRecord, DigestOptOutRecord };
  }

  it('preserves default sha256-prefixed digest and supports hex, raw request, spread-tagged, and opt-out modes', async () => {
    const req = { itemId: 'i-1', value: 'alpha' };
    const defaultDigest = applicationModelOperationRequestDigest('DigestItem.update', req);
    expect(defaultDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);

    const bareHex = applicationModelOperationRequestDigest('DigestItem.update', req, { format: 'hex' });
    expect(bareHex).toBe(defaultDigest.slice('sha256:'.length));

    const requestOnlyHex = applicationModelOperationRequestDigest('DigestItem.update', req, { format: 'hex', payload: 'request' });
    expect(requestOnlyHex).toBe(createHash('sha256').update(canonicalJsonV1String(req)).digest('hex'));

    const spreadTaggedHex = applicationModelOperationRequestDigest('DigestItem.update', req, {
      format: 'hex',
      payload: { tagField: 'format', tagValue: 'policy.v1', mode: 'spread' },
    });
    expect(spreadTaggedHex).toBe(
      createHash('sha256').update(canonicalJsonV1String({ format: 'policy.v1', ...req })).digest('hex'),
    );

    const { application, DigestItem, DigestHexRecord, DigestOptOutRecord } = setupModels();
    const requestSchema = type({ request: { itemId: 'string > 0', value: 'string' }, '+': 'reject' });

    DigestItem.operation(
      'applyTagged',
      {
        input: requestSchema,
        record: DigestHexRecord,
        requestDigest: {
          format: 'hex',
          payload: { tagField: 'format', tagValue: 'policy.v1', mode: 'spread' },
        },
      },
      async ({ request }, context) => {
        const current = await context.target(request.itemId);
        current.update({ value: request.value });
        return { outcome: 'applied' };
      },
    );

    DigestItem.operation(
      'applyCustomDigest',
      {
        input: requestSchema,
        record: DigestOptOutRecord,
        requestDigest: false,
      },
      async ({ request }, context) => {
        const current = await context.target(request.itemId);
        current.update({ value: request.value });
        return { outcome: 'applied', requestDigest: `custom:${request.itemId}` };
      },
    );

    const graph = applicationGraphFor(application.composition);
    const handlers = graph?.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler') ?? [];
    const hexHandler = handlers.find((node) => node.name === 'DigestHexRecord-models.DigestHexRecord.create.v1');
    const optOutHandler = handlers.find((node) => node.name === 'DigestOptOutRecord-models.DigestOptOutRecord.create.v1');
    expect(hexHandler?.handlerSource).toContain('"requestDigest":{"format":"hex","payload":{"tagField":"format","tagValue":"policy.v1","mode":"spread"}}');
    expect(optOutHandler?.handlerSource).not.toContain('"requestDigest":"requestDigest"');

    // Runtime execution check for both spread-tagged hex and opt-out custom digest.
    let recordedHex: Record<string, unknown> = {};
    const hexContract: ApplicationModelOperationContract = {
      apiVersion: 'archimancy.modelOperation/v1',
      name: 'applyTagged',
      model: 'DigestItem',
      modelIdentity: 'id',
      record: 'DigestHexRecord',
      recordIdentity: 'id',
      input: ['request'],
      rejections: [],
      stamps: { requestDigest: 'requestDigest', outcome: 'outcome', rejection: 'rejectionCode' },
      requestDigest: { format: 'hex', payload: { tagField: 'format', tagValue: 'policy.v1', mode: 'spread' } },
    };
    const makeContext = () => ({
      now: '2026-12-01T14:00:00.000Z',
      models: {
        DigestItem: {
          async get() { return undefined; },
          async create(value: unknown) { return value; },
          async patch(_ref: unknown, patch: unknown) { return patch; },
        },
      },
    }) as unknown as ApplicationModelCommandContext;
    await runApplicationModelOperation(
      hexContract,
      { identity: 'op-hex', value: {}, patch(patch: { spec: Record<string, unknown> }) { recordedHex = { ...recordedHex, ...patch.spec }; } } as unknown as ApplicationModelCommandTarget<object, object>,
      { id: 'op-hex', request: req },
      makeContext(),
      async () => ({ outcome: 'applied' }),
    );
    expect(recordedHex.requestDigest).toBe(
      applicationModelOperationRequestDigest('DigestItem.applyTagged', { request: req }, hexContract.requestDigest),
    );
    expect(String(recordedHex.requestDigest)).toMatch(/^[a-f0-9]{64}$/u);

    let recordedOptOut: Record<string, unknown> = {};
    const optOutContract: ApplicationModelOperationContract = {
      apiVersion: 'archimancy.modelOperation/v1',
      name: 'applyCustomDigest',
      model: 'DigestItem',
      modelIdentity: 'id',
      record: 'DigestOptOutRecord',
      recordIdentity: 'id',
      input: ['request'],
      rejections: [],
      stamps: { outcome: 'outcome' },
    };
    await runApplicationModelOperation(
      optOutContract,
      { identity: 'op-custom', value: {}, patch(patch: { spec: Record<string, unknown> }) { recordedOptOut = { ...recordedOptOut, ...patch.spec }; } } as unknown as ApplicationModelCommandTarget<object, object>,
      { id: 'op-custom', request: req },
      makeContext(),
      async () => ({ outcome: 'applied', requestDigest: 'custom-domain-digest-001' }),
    );
    expect(recordedOptOut.requestDigest).toBe('custom-domain-digest-001');
  });

  it('rejects invalid requestDigest configurations fail-closed', () => {
    const { DigestItem, DigestHexRecord } = setupModels();
    const requestSchema = type({ request: { itemId: 'string > 0', value: 'string' }, '+': 'reject' });
    expect(() => DigestItem.operation(
      'badFormat',
      { input: requestSchema, record: DigestHexRecord, requestDigest: { format: 'base64' as never } },
      async () => ({ outcome: 'ok' }),
    )).toThrow('ARCHIMANCY_MODEL_OPERATION_DIGEST_INVALID');
    expect(() => DigestItem.operation(
      'badPayload',
      { input: requestSchema, record: DigestHexRecord, requestDigest: { format: 'hex', payload: { tagField: '', tagValue: 'v1' } } },
      async () => ({ outcome: 'ok' }),
    )).toThrow('ARCHIMANCY_MODEL_OPERATION_DIGEST_INVALID');
  });
});
