// typecast-file-boundary: Recording Drizzle adapters retain no SQL authority and preserve exact transaction-local parameter assertions.
import type { ApplicationExecutionPrincipal, ApplicationPrincipal } from '@archimancy/core';
import { applicationRequestContextValues, createApplicationRelationalContext, postgres, trustedContext, type ApplicationDatabaseBinding, type ApplicationDatabaseClient } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { PgDialect, pgTable, text } from 'drizzle-orm/pg-core';
import { expect, test } from 'vitest';

const human: ApplicationPrincipal = {
  id: 'actor-human', kind: 'human', authenticationMethod: 'session',
  identity: { id: 'identity-neutral', kind: 'human', issuer: 'https://identity.example.test', subject: 'neutral' },
  audience: ['neutral'], trustedContextDigest: 'context-1', catalogRevision: 'catalog-1',
  authorityRevision: 'authority-1', admittedAt: '2026-10-24T12:00:00.000Z',
};
const execution: ApplicationExecutionPrincipal = {
  ...human, id: 'actor-execution', kind: 'execution', authenticationMethod: 'workload-identity',
  executionKind: 'agent', executionId: 'neutral-run', attempt: 1, workloadIdentity: human.identity,
  causalPrincipalId: human.id, causalPrincipal: human.identity, causalGrantIds: [],
  deadline: '2026-10-24T12:05:00.000Z', cancellationRevision: 'cancel-1', bindings: [], effectiveAuthority: [],
};
const { causalPrincipalId: _causalPrincipalId, ...unattributedExecution } = execution;
const actorCases = [
  { name: 'human ignores causal override', principal: { ...human, causalPrincipalId: 'ignored-causal' }, causal: human.id },
  { name: 'ordinary service ignores causal override', principal: { ...human, id: 'actor-service', kind: 'service' as const, authenticationMethod: 'workload-identity', causalPrincipalId: 'ignored-causal' }, causal: 'actor-service' },
  { name: 'execution uses admitted requester', principal: execution, causal: human.id },
  { name: 'durable task uses admitted requester', principal: { ...human, id: 'actor-task', kind: 'service' as const, authenticationMethod: 'archimancy-task-service-principal/v1', causalPrincipalId: human.id }, causal: human.id },
  { name: 'unattributed execution clears causal actor', principal: unattributedExecution, causal: '' },
];
function fixture(values: Readonly<Record<string, unknown>>, options: { global?: boolean; setting?: string; failSetting?: string } = {}) {
  const scope = trustedContext('organizationId', { schema: type('string') });
  const schema = { records: pgTable('neutral_records', { id: text('id').primaryKey() }) };
  const binding: ApplicationDatabaseBinding<typeof schema> = {
    kind: 'applicationDatabase', name: 'neutral', schema,
    provider: { kind: 'postgres', name: 'neutral', database: 'neutral', provision: false },
    ...(!options.global ? { access: postgres.rls({ context: scope, column: 'organizationId', ...(options.setting ? { setting: options.setting } : {}) }) } : {}),
  };
  const statements: { sql: string; params: unknown[] }[] = [];
  const settings = new Map([['archimancy.principal.id', 'stale-actor'], ['archimancy.principal.causal_id', 'stale-causal']]);
  let transactions = 0;
  const tx = { async execute(value: unknown) {
    const query = new PgDialect().sqlToQuery(value as never);
    statements.push(query);
    if (query.params[0] === options.failSetting && options.failSetting) throw new Error('neutral actor installation refused');
    if (query.sql === 'select set_config($1, $2, true)') settings.set(String(query.params[0]), String(query.params[1]));
    return [{ sequence: 0 }];
  } };
  const db = { async transaction<TResult>(handler: (value: typeof tx) => Promise<TResult>) { transactions += 1; return handler(tx); } };
  const context = createApplicationRelationalContext({
    databases: [{ binding, db: db as unknown as ApplicationDatabaseClient<typeof schema> }],
    admittedContext: { values, digestSecret: 'test-only-secret' },
  });
  return { binding, context, statements, settings, transactions: () => transactions };
}
for (const mode of ['run', 'snapshot', 'transaction'] as const) {
  test.each(actorCases)(`${mode} installs $name before application work`, async ({ principal, causal }) => {
    const f = fixture(applicationRequestContextValues(principal, 'authority-1', { organizationId: 'organization-neutral' }));
    let calls = 0;
    const handler = () => {
      calls += 1;
      expect(f.settings.get('archimancy.principal.id')).toBe(principal.id);
      expect(f.settings.get('archimancy.principal.causal_id')).toBe(causal);
      expect(f.settings.get('archimancy.context.organizationId')).toBe('organization-neutral');
      expect(f.context.trustedContext).not.toHaveProperty('archimancy.com/principal');
    };
    if (mode === 'snapshot') {
      await f.context.snapshot(f.binding, async () => {
        const before = f.statements.length;
        await f.context.run(f.binding, handler);
        expect(f.statements).toHaveLength(before);
      });
      expect(f.statements[0]?.sql).toContain('set transaction isolation level repeatable read read only');
    } else if (mode === 'transaction') await f.context.transaction(f.binding, handler);
    else await f.context.run(f.binding, handler);
    expect(calls).toBe(1);
    expect(f.transactions()).toBe(1);
    expect(f.statements.filter((query) => query.params[0] === 'archimancy.principal.id')).toHaveLength(1);
    expect(f.statements.filter((query) => query.params[0] === 'archimancy.principal.causal_id')).toHaveLength(1);
  });
  test.each([undefined, { id: 'malformed-actor' }])(`${mode} clears a missing or malformed actor without inventing a scope`, async (encoded) => {
    const f = fixture(encoded ? { 'archimancy.com/principal': encoded } : {}, { global: true });
    const handler = () => {
      expect(f.settings.get('archimancy.principal.id')).toBe('');
      expect(f.settings.get('archimancy.principal.causal_id')).toBe('');
      expect(f.statements.some((query) => query.params[0] === 'archimancy.context.organizationId')).toBe(false);
    };
    if (mode === 'transaction') await f.context.transaction(f.binding, handler);
    else if (mode === 'snapshot') await f.context.snapshot(f.binding, handler);
    else await f.context.run(f.binding, handler);
  });
  test.each(['archimancy.principal.id', 'archimancy.principal.causal_id', 'ARCHIMANCY.PRINCIPAL.ID', 'ARCHIMANCY.PRINCIPAL.CAUSAL_ID', 'Archimancy.Principal.Id', 'Archimancy.Principal.Causal_Id'])(`${mode} refuses reserved scope-setting collision %s before any SQL`, async (setting) => {
    const f = fixture({ organizationId: 'organization-neutral' }, { setting });
    const handler = async () => { throw new Error('Unexpected application work.'); };
    const operation = mode === 'transaction' ? f.context.transaction(f.binding, handler) : mode === 'snapshot' ? f.context.snapshot(f.binding, handler) : f.context.run(f.binding, handler);
    await expect(operation).rejects.toThrow('reserved actor attribution setting');
    expect(f.transactions()).toBe(0);
    expect(f.statements).toHaveLength(0);
  });
  test(`${mode} refuses mutated admitted principal before opening a transaction`, async () => {
    const values = applicationRequestContextValues(human, 'authority-1', { organizationId: 'organization-neutral' });
    const f = fixture(values);
    const encoded = Reflect.get(values, 'archimancy.com/principal');
    if (!encoded || typeof encoded !== 'object') throw new Error('Expected canonical principal fixture.');
    Reflect.set(encoded, 'id', 'mutated-actor');
    const handler = async () => { throw new Error('Unexpected application work.'); };
    const operation = mode === 'transaction' ? f.context.transaction(f.binding, handler) : mode === 'snapshot' ? f.context.snapshot(f.binding, handler) : f.context.run(f.binding, handler);
    await expect(operation).rejects.toThrow('admitted authority context changed');
    expect(f.transactions()).toBe(0);
    expect(f.statements).toHaveLength(0);
  });
  test.each(['archimancy.principal.id', 'archimancy.principal.causal_id'])(`${mode} never enters application work after %s installation failure`, async (failSetting) => {
    const f = fixture({ organizationId: 'organization-neutral' }, { failSetting });
    let called = false;
    const handler = async () => { called = true; };
    const operation = mode === 'transaction' ? f.context.transaction(f.binding, handler) : mode === 'snapshot' ? f.context.snapshot(f.binding, handler) : f.context.run(f.binding, handler);
    await expect(operation).rejects.toThrow('neutral actor installation refused');
    expect(called).toBe(false);
  });
}
