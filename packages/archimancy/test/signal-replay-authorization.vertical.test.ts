import { type } from '@archimancy/archimancy/dsl';
import { expect, it } from 'vitest';
import { createApplicationSignalGateway } from '../src/signal-gateway.js';
import { ApplicationSignalAuthorizationDeniedError, createMemoryApplicationSignalStore, createPostgresApplicationSignalStore,
  type ApplicationSignalStore, type ApplicationSignalStoredInstance } from '../src/signal-runtime.js';
import type { ApplicationSignalDefinition } from '../src/application-signals.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

// Inert storage/authority ports only. No connection, application, provider,
// grant issuance, PostgreSQL process or real identity is created.
const definition: ApplicationSignalDefinition = { kind: 'applicationSignalDefinition', id: 'neutral-decision.v1', name: 'neutral-decision',
  version: 'v1', input: type({}), actions: { approve: type({}), reject: type({}) } };
const actor = { id: 'neutral-original' };
const decidedAt = '2026-01-01T01:00:00.000Z';
const backends: readonly ('memory' | 'postgres')[] = ['memory', 'postgres'];
async function resolvedStore(backend: 'memory' | 'postgres'): Promise<{
  store: ApplicationSignalStore; instance: ApplicationSignalStoredInstance; transaction?: ApplicationPostgresTransactionSql; writes: string[];
}> {
  const memory = createMemoryApplicationSignalStore();
  const issued = await memory.issue({ occurrenceKey: 'neutral-once', definition, input: {}, issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z', target: {}, access: { mode: 'authorize', selectors: [] }, issueReceipt: { id: 'neutral-issued' } });
  const { instance } = await memory.resolve({ id: issued.instance.id, action: 'approve', input: {}, actor, decidedAt, idempotencyKey: 'winner-key' },
    () => ({ id: 'neutral-committed-receipt' }));
  if (backend === 'memory') return { store: memory, instance, writes: [] };
  const writes: string[] = [];
  const row = { id: instance.id, occurrence_key: instance.occurrenceKey, contract_id: instance.contract.id, contract_name: instance.contract.name,
    contract_version: instance.contract.version, input: instance.input, actions: instance.actions, action_bindings: instance.actionBindings,
    issued_at: instance.issuedAt, expires_at: instance.expiresAt, target: instance.target, access: instance.access,
    issue_receipt: instance.issueReceipt, terminal: instance.terminal };
  const transaction: ApplicationPostgresTransactionSql = { json: value => value, unsafe: async (query, parameters) => {
    if (query === 'SELECT pg_catalog.current_schema() AS schema') return [{ schema: 'public' }];
    if (query.startsWith('SELECT * FROM archimancy_signals')) return [row];
    if (query.startsWith('SELECT action FROM archimancy_signal_resolutions')) return parameters?.[1] === 'winner-key' ? [{ action: 'approve' }] : [];
    if (/^(?:INSERT|UPDATE|DELETE)/u.test(query)) writes.push(query);
    return [];
  } };
  const sql: ApplicationPostgresSql = { unsafe: transaction.unsafe, json: value => value,
    begin: use => use(transaction), end: async () => {} };
  const store = createPostgresApplicationSignalStore({ sql });
  await store.read(instance.id); writes.length = 0; // Finish ordinary schema setup before observing replay writes.
  return { store, instance, transaction, writes };
}

it.each(backends)('requires authorization before same-key and other-key terminal returns (%s)', async backend => {
  const f = await resolvedStore(backend);
  const denial = new ApplicationSignalAuthorizationDeniedError();
  for (const idempotencyKey of ['winner-key', 'different-key']) {
    let checked = 0, finalized = 0;
    await expect(f.store.resolve({ id: f.instance.id, action: 'approve', input: {}, actor, decidedAt, idempotencyKey }, (request, context) => {
      checked++; expect(request.signal.terminal).toEqual(f.instance.terminal); expect(context.transaction).toBe(f.transaction); throw denial;
    }, async () => { finalized++; })).rejects.toBe(denial);
    expect(checked).toBe(1); expect(finalized).toBe(0);
  }
  expect((await f.store.read(f.instance.id))?.terminal).toEqual(f.instance.terminal);
  expect(f.writes).toEqual([]);
});

it.each(backends)('preserves the committed receipt on an authorized replay without finalization (%s)', async backend => {
  const f = await resolvedStore(backend); let finalized = 0, authorized = 0;
  const result = await f.store.resolve({ id: f.instance.id, action: 'approve', input: {}, actor, decidedAt, idempotencyKey: 'winner-key' },
    (_request, context) => { authorized++; expect(context.transaction).toBe(f.transaction); return { id: 'neutral-fresh-read' }; },
    async () => { finalized++; });
  expect(result.replay).toBe('idempotent'); expect(result.instance.terminal).toEqual(f.instance.terminal);
  expect(authorized).toBe(1); expect(finalized).toBe(0); expect(f.writes).toEqual([]);
});

it.each(backends)('requires even trusted receipt callers to supply authority before retained responses (%s)', async backend => {
  const f = await resolvedStore(backend);
  for (const idempotencyKey of ['winner-key', 'different-key']) {
    await expect(f.store.resolve({ id: f.instance.id, action: 'approve', input: {}, actor, decidedAt, idempotencyKey }))
      .rejects.toThrow('requires an authorization receipt');
  }
  expect((await f.store.read(f.instance.id))?.terminal).toEqual(f.instance.terminal); expect(f.writes).toEqual([]);
});

it.each(backends)('uses current read authority for HTTP replay after the action grant is retired (%s)', async backend => {
  const f = await resolvedStore(backend); let readable = true, readChecks = 0, actionChecks = 0, finalizations = 0;
  const gateway = createApplicationSignalGateway({ store: f.store, definitions: [definition],
    authenticate: () => ({ actor, principal: { id: actor.id } }),
    authorizeRead: ({ signal, transaction }) => {
      readChecks++; expect(signal.terminal).toEqual(f.instance.terminal); expect(transaction).toBe(f.transaction);
      return readable ? { id: 'neutral-current-read' } : false;
    },
    authorizeAction: () => { actionChecks++; throw new Error('Retired one-time action authority must not be rerun.'); },
    finalizeAction: async () => { finalizations++; } });
  const request = (key: string) => new Request(`https://neutral.test/__archimancy/v1/signals/${definition.id}/${f.instance.id}/actions/approve`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: {}, idempotencyKey: key }) });
  const replay = await gateway.handle(request('winner-key')); expect(replay?.status).toBe(200);
  expect(await replay?.json()).toMatchObject({ status: 'resolved', receipt: { id: 'neutral-committed-receipt' } });
  readable = false;
  for (const key of ['winner-key', 'different-key']) {
    const denied = await gateway.handle(request(key)); expect(denied?.status).toBe(403);
    expect(await denied?.json()).toEqual({ error: 'forbidden' });
  }
  expect(readChecks).toBe(3); expect(actionChecks).toBe(0); expect(finalizations).toBe(0); expect(f.writes).toEqual([]);
});
