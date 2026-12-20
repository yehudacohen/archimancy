import { publicInvocationCapacityKey, decodePublicInvocationCapacityState } from '../src/public-invocation-capacity-state.js';
import { ApplicationAuthorityService } from '../src/authority.js';
import { publicNativeChildFixture, publicNativeChildOperation, publicNativeChildManifest } from './public-invocation-native-child-fixture.js';
import { applicationConfigurationBindingVersion } from '@archimancy/core';
import { createApplicationPublicInvocationPolicySet } from '../src/public-invocation-policy-projection.js';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';
import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationOperationCatalog } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { ApplicationOperationCatalogManager } from '../src/catalog.js';
import { prepareApplicationAuthorityPostgres, PostgresApplicationOperationCatalogRepository, PostgresApplicationAuthorityRepository,
  type ApplicationAuthorityPostgresSql, type ApplicationAuthorityPostgresTransaction } from '../src/postgres.js';
import { PostgresPublicInvocationPolicyPublisher } from '../src/public-invocation-policy-publisher.js';
import { decodePublicInvocationPolicyRecord, type PublicInvocationPolicyRecord } from '../src/public-invocation-policy-record.js';
import { PostgresPublicInvocationRepository } from '../src/public-invocation-postgres.js';
import { PublicInvocationOwner } from '../src/public-invocation-owner.js';
import { decodePublicInvocationPolicySet, decodePublicInvocationPreviousDigests } from '../src/public-invocation-policy-set.js';

const application = 'neutral-policy-publication';
const operationId = 'archimancy://http/public/operations/write';
const catalogDigest = `sha256:${'1'.repeat(64)}`;
const inputDigest = `sha256:${'2'.repeat(64)}`;
const proposed: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application,
  revision: 'catalog-1', digest: catalogDigest, state: 'proposed',
  operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: operationId,
    version: 'operation-1', name: 'write', kind: 'http.route',
    input: { digest: inputDigest, schema: {} }, output: { digest: inputDigest, schema: {} }, errors: {},
    authority: { classification: 'public', grantable: false, delegable: false,
      checks: ['admission', 'execution', 'pre-commit'], defaultScope: { kind: 'all' } },
    transports: [{ id: 'public.write', transport: 'http', route: { name: 'write', method: 'POST', path: '/write' } }],
    placement: { nodeId: 'handler.write', runtime: 'server' } }],
};
function record(changes: Partial<Omit<PublicInvocationPolicyRecord, 'policyDigest'>> = {}) {
  const content = { ...publicPolicyContractFixture(), apiVersion: 'archimancy.public-invocation-policy/v2', application,
    catalogRevision: 'catalog-1', catalogDigest, operationId, operationVersion: 'operation-1',
    policyRevision: 'policy-1', origin: 'https://public.example.test', allowLoopbackHttp: false,
    enabled: true, maximumLifetimeMs: 50_000, ...changes };
  const policyDigest = `sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}`;
  return decodePublicInvocationPolicyRecord(JSON.stringify({ ...content, policyDigest }));
}
function binding(policy: PublicInvocationPolicyRecord) {
  return { application: policy.application, catalogRevision: policy.catalogRevision,
    catalogDigest: policy.catalogDigest, policyDigest: policy.policyDigest };
}
function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(operations: ApplicationOperationCatalog['operations'] = proposed.operations) {
  const database = new PGlite();
  const queries: { receiver: 'pool' | 'transaction'; query: string; parameters: readonly unknown[] }[] = [];
  const state: { transaction: ApplicationAuthorityPostgresTransaction | undefined; starts: number; commitError: Error | undefined; commitGate: Promise<void> | undefined; beforeCommit: (() => void) | undefined;
    beforeQuery: ((query: string, transaction: ApplicationAuthorityPostgresTransaction, parameters: readonly unknown[]) => Promise<void>) | undefined;
  } = { transaction: undefined, starts: 0, commitError: undefined, commitGate: undefined, beforeCommit: undefined, beforeQuery: undefined };
  let transactionOpen = false;
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query, parameters = []) {
      if (transactionOpen) throw new Error('POOL_ESCAPE');
      queries.push({ receiver: 'pool', query, parameters });
      return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    async begin(work) {
      if (transactionOpen) throw new Error('NESTED_BEGIN_ESCAPE');
      state.starts++;
      return database.transaction(async connection => {
        transactionOpen = true;
        const direct: ApplicationAuthorityPostgresTransaction = {
          async unsafe(query, parameters = []) {
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        };
        const transaction: ApplicationAuthorityPostgresTransaction = {
          async unsafe(query, parameters = []) {
            queries.push({ receiver: 'transaction', query, parameters });
            await state.beforeQuery?.(query, direct, parameters);
            return direct.unsafe(query, parameters);
          },
        };
        state.transaction = transaction;
        try {
          const result = await work(transaction);
          state.beforeCommit?.();
          await state.commitGate;
          if (state.commitError) throw state.commitError;
          return result;
        } finally { transactionOpen = false; }
      });
    },
  };
  try {
    await prepareApplicationAuthorityPostgres(sql);
    const catalogs = new PostgresApplicationOperationCatalogRepository(sql);
    const manager = new ApplicationOperationCatalogManager(catalogs);
    await manager.stage({ ...proposed, operations });
    const active = (await manager.activate(application, proposed.revision)).catalog;
    const policy = record();
    const publisher = new PostgresPublicInvocationPolicyPublisher(sql, binding(policy));
    const stored = async () => (await database.query<{ kind: string; id: string; document: string }>(
      'SELECT kind, id, document::text AS document FROM archimancy_authority_records WHERE application = $1 ORDER BY kind, id', [application])).rows;
    const revision = async () => (await database.query<{ revision: string }>(
      'SELECT revision::text AS revision FROM archimancy_authority_revisions WHERE application = $1', [application])).rows[0]?.revision;
    return { database, sql, state, queries, catalogs, active, policy, publisher, stored, revision };
  } catch (cause) { await database.close(); throw cause; }
}

// Real controlled memory SQL and actual canonical repositories/publisher/reader.
// Fixture policy hashes exercise binding, not genuine compiler/deployment authority.
// No network PostgreSQL, replica lock-wait, public route or runtime selection proof.
describe('unselected canonical public policy publication on controlled PGlite', () => {
  it('keeps the shared policy DATA closed, hash-bound, bounded and HTTPS-or-explicit-loopback only', () => {
    const valid = record();
    const content = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'policyDigest'));
    const encode = (changes: Record<string, unknown>) => {
      const value = { ...content, ...changes };
      return JSON.stringify({ ...value, policyDigest: `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}` });
    };
    for (const change of [{ unknown: true }, { enabled: 'true' }, { maximumLifetimeMs: 0 },
      { maximumLifetimeMs: 60_001 }, { origin: 'https://public.example.test/path' },
      { origin: 'http://public.example.test', allowLoopbackHttp: true },
      { origin: 'http://localhost:3000', allowLoopbackHttp: false }, { policyRevision: '' }]) {
      expect(() => decodePublicInvocationPolicyRecord(encode(change))).toThrow();
    }
    expect(() => decodePublicInvocationPolicyRecord(JSON.stringify({ ...valid, maximumLifetimeMs: 1 }))).toThrow();
    expect(() => decodePublicInvocationPolicyRecord(' '.repeat(8_193))).toThrow();
    expect(decodePublicInvocationPolicyRecord(encode({ origin: 'http://localhost:3000', allowLoopbackHttp: true })))
      .toMatchObject({ origin: 'http://localhost:3000', allowLoopbackHttp: true });
    expect(decodePublicInvocationPolicyRecord(encode({ enabled: false })).enabled).toBe(false);
  });

  it('publishes under catalog then authority locks on one connection and is idempotent across a new writer', async () => {
    const owned = await fixture();
    try {
      const before = owned.queries.length;
      const starts = owned.state.starts;
      expect(await owned.publisher.publish(JSON.stringify(owned.policy))).toEqual({ changed: true,
        catalogRevision: 'catalog-1', policyDigest: owned.policy.policyDigest, authorityRevision: '1' });
      const work = owned.queries.slice(before);
      expect(owned.state.starts - starts).toBe(1);
      expect(work.every(row => row.receiver === 'transaction')).toBe(true);
      expect(work.slice(0, 2).map(row => row.parameters[0]))
        .toEqual([`archimancy.catalog:${application}`, `archimancy.authority:${application}`]);
      expect(work.findIndex(row => row.query.startsWith('INSERT INTO archimancy_authority_records'))).toBeGreaterThan(2);
      const records = await owned.stored();
      expect(records.filter(row => row.kind === 'public-invocation-policy-v2').map(row => row.id)).toEqual([operationId]);
      expect(records.filter(row => row.kind === 'public-invocation-capacity-v2').map(row => row.id).sort())
        .toEqual([publicInvocationCapacityKey(application, null), publicInvocationCapacityKey(application, operationId)].sort());
      const selectedBinding = binding(owned.policy);
      const restarted = new PostgresPublicInvocationPolicyPublisher(owned.sql, selectedBinding);
      selectedBinding.policyDigest = `sha256:${'9'.repeat(64)}`;
      expect(await restarted.publish(JSON.stringify(owned.policy), `sha256:${'9'.repeat(64)}`))
        .toMatchObject({ changed: false, authorityRevision: '1' });
      expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);

  it('publishes the whole budget contract with CAS/revision and preserves canonical originals', async () => {
    const owned = await fixture();
    try {
      await owned.publisher.publish(JSON.stringify(owned.policy));
      const owner = new PublicInvocationOwner(new PostgresPublicInvocationRepository(owned.sql, binding(owned.policy)), application, () => 1_000);
      try {
        await owner.withInvocation(JSON.stringify({ operationId, origin: owned.policy.origin, inputDigest,
          idempotencyKey: 'budget-original', deadlineUnixMs: 60_000 }), async () => 'ok');
      } finally { await owner.close(); }
      const originals = (await owned.stored()).filter(row => row.kind === 'public-invocation-original-v2');
      const capacity = (await owned.stored()).filter(row => row.kind === 'public-invocation-capacity-v2');
      expect(capacity).toHaveLength(2);
      for (const row of capacity) {
        const operation = row.id === publicInvocationCapacityKey(application, null) ? null : operationId;
        const state = decodePublicInvocationCapacityState(row.document, application, operation);
        expect(state.buckets.reduce((total, pair) => total + pair[1], 0)).toBe(1);
        // The legacy private receipt clock is 1000, but this canonical charge
        // must use actual SQL time, not an uncharged/host-time fallback.
        expect(state.lastObservedUnixMs).toBeGreaterThan(1000);
      }
      const changed = record({ budgets: { ...owned.policy.budgets,
        operation: { ...owned.policy.budgets.operation, maximumRequests: 10 } },
        replay: { ...owned.policy.replay, maximumResultBytes: 2_048 } });
      expect(changed.policyDigest).not.toBe(owned.policy.policyDigest);
      const publisher = new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(changed));
      await expect(publisher.publish(JSON.stringify(changed))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(await publisher.publish(JSON.stringify(changed), owned.policy.policyDigest)).toMatchObject({ changed: true, authorityRevision: '2' });
      const repository = new PostgresPublicInvocationRepository(owned.sql, binding(changed));
      const current = await repository.transaction(transaction => transaction.currentPolicy(operationId));
      if (!current) throw new Error('CURRENT_POLICY_MISSING');
      expect(JSON.parse(current)).toMatchObject({ budgets: changed.budgets, replay: changed.replay,
        transport: changed.transport, credentialHandling: changed.credentialHandling,
        resultVisibility: changed.resultVisibility, effects: changed.effects, authorityRevision: '2' });
      expect((await owned.stored()).filter(row => row.kind === 'public-invocation-original-v2')).toEqual(originals);
      expect((await owned.stored()).filter(row => row.kind === 'public-invocation-capacity-v2')).toEqual(capacity);
      expect(await owned.revision()).toBe('2');
    } finally { await owned.database.close(); }
  }, 30_000);

  it('uses explicit previous content CAS and preserves all original records when policy is replaced and disabled', async () => {
    const owned = await fixture();
    try {
      await owned.publisher.publish(JSON.stringify(owned.policy));
      const repository = new PostgresPublicInvocationRepository(owned.sql, binding(owned.policy));
      const owner = new PublicInvocationOwner(repository, application, () => 1_000);
      try {
        await owner.withInvocation(JSON.stringify({ operationId, origin: owned.policy.origin, inputDigest, idempotencyKey: 'stable-original', deadlineUnixMs: 60_000 }), async () => 'ok');
      } finally { await owner.close(); }
      const original = (await owned.stored()).filter(row => row.kind === 'public-invocation-original-v2');
      expect(original).toHaveLength(1);
      const changed = record({ policyRevision: 'policy-2', maximumLifetimeMs: 40_000 });
      const next = new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(changed));
      await expect(next.publish(JSON.stringify(changed))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      await expect(next.publish(JSON.stringify(changed), `sha256:${'9'.repeat(64)}`)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(await owned.revision()).toBe('1');
      expect(await next.publish(JSON.stringify(changed), owned.policy.policyDigest)).toMatchObject({ changed: true, authorityRevision: '2' });
      const disabled = record({ policyRevision: 'policy-3', enabled: false });
      const revoker = new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(disabled));
      expect(await revoker.publish(JSON.stringify(disabled), changed.policyDigest)).toMatchObject({ changed: true, authorityRevision: '3' });
      expect((await owned.stored()).filter(row => row.kind === 'public-invocation-original-v2')).toEqual(original);
      const disabledReader = new PostgresPublicInvocationRepository(owned.sql, binding(disabled));
      await expect(disabledReader.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    } finally { await owned.database.close(); }
  }, 30_000);

  it('requires the bound exact content before beginning and refuses previous-token insertion into an empty namespace', async () => {
    const owned = await fixture();
    try {
      const starts = owned.state.starts;
      await expect(owned.publisher.publish(JSON.stringify({ ...owned.policy, maximumLifetimeMs: 1 }))).rejects.toThrow();
      await expect(owned.publisher.publish(JSON.stringify(record({ application: 'other-application' })))).rejects.toThrow();
      await expect(owned.publisher.publish(JSON.stringify(owned.policy), 'not-a-digest')).rejects.toThrow();
      for (const difference of [{ application: 'different' }, { catalogRevision: 'catalog-2' },
        { catalogDigest: `sha256:${'9'.repeat(64)}` }]) {
        const mismatched = new PostgresPublicInvocationPolicyPublisher(owned.sql, { ...binding(owned.policy), ...difference });
        await expect(mismatched.publish(JSON.stringify(owned.policy))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      }
      expect(owned.state.starts).toBe(starts);
      await expect(owned.publisher.publish(JSON.stringify(owned.policy), owned.policy.policyDigest)).rejects.toThrow();
      expect(await owned.stored()).toEqual([]);
      expect(await owned.revision()).toBeUndefined();
    } finally { await owned.database.close(); }
  }, 30_000);

  it.each(['catalog', 'operation', 'checks', 'transport', 'classification', 'anonymous', 'retired', 'multiple'])(
    'refuses a mismatched current %s before publishing any row or revision', async dimension => {
      const owned = await fixture();
      try {
        const operation = owned.active.operations[0];
        if (!operation) throw new Error('OPERATION_FIXTURE_REQUIRED');
        let changed: ApplicationOperationCatalog = owned.active;
        if (dimension === 'catalog') changed = { ...changed, digest: `sha256:${'9'.repeat(64)}` };
        if (dimension === 'operation') changed = { ...changed, operations: [{ ...operation, version: 'operation-2' }] };
        if (dimension === 'checks') changed = { ...changed, operations: [{ ...operation, authority: { ...operation.authority, checks: ['admission', 'execution'] } }] };
        if (dimension === 'transport') changed = { ...changed, operations: [{ ...operation, transports: [{ id: 'wrong-method', transport: 'http', route: { name: 'write', method: 'GET', path: '/write' } }] }] };
        if (dimension === 'classification') changed = { ...changed, operations: [{ ...operation, authority: { ...operation.authority, classification: 'assigned' } }] };
        if (dimension === 'anonymous') changed = { ...changed, operations: [{ ...operation, authority: { ...operation.authority, anonymousAccess: true } }] };
        if (dimension === 'retired') changed = { ...changed, state: 'retired' };
        if (dimension === 'multiple') await owned.catalogs.put({ ...changed, revision: 'catalog-2' });
        await owned.catalogs.put(changed);
        await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toThrow();
        expect(await owned.stored()).toEqual([]);
        expect(await owned.revision()).toBeUndefined();
      } finally { await owned.database.close(); }
    }, 30_000);

  it('fails closed on a malformed predecessor instead of overwriting or repairing it', async () => {
    const owned = await fixture();
    try {
      await owned.sql.unsafe('INSERT INTO archimancy_authority_records (application, kind, id, document) VALUES ($1,$2,$3,$4::jsonb)',
        [application, 'public-invocation-policy-v2', operationId, JSON.stringify({ unknown: true })]);
      const before = await owned.stored();
      await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toThrow();
      expect(await owned.stored()).toEqual(before);
      expect(await owned.revision()).toBeUndefined();
    } finally { await owned.database.close(); }
  }, 30_000);

  it('requires the exact old document in the update predicate and rolls back a mismatch', async () => {
    const owned = await fixture();
    try {
      await owned.publisher.publish(JSON.stringify(owned.policy));
      const before = await owned.stored();
      const changed = record({ policyRevision: 'policy-2' });
      const next = new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(changed));
      owned.state.beforeQuery = async (query, transaction) => {
        if (query.startsWith('UPDATE archimancy_authority_records SET document = $4')) {
          await transaction.unsafe('UPDATE archimancy_authority_records SET document = $4::jsonb WHERE application = $1 AND kind = $2 AND id = $3',
            [application, 'public-invocation-policy-v2', operationId, JSON.stringify({ ...owned.policy, unexpected: true })]);
        }
      };
      await expect(next.publish(JSON.stringify(changed), owned.policy.policyDigest)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(await owned.stored()).toEqual(before);
      expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);

  it('does not acknowledge handler completion before the outer commit and preserves rollback failure identity', async () => {
    const owned = await fixture();
    const gate = deferred();
    const entered = deferred();
    const failure = new Error('CONTROLLED_COMMIT_FAILURE');
    let settled = false;
    try {
      owned.state.commitGate = gate.promise;
      owned.state.commitError = failure;
      owned.state.beforeCommit = () => { entered.resolve(); };
      const publication = owned.publisher.publish(JSON.stringify(owned.policy));
      void publication.then(() => { settled = true; }, () => { settled = true; });
      await entered.promise;
      expect(settled).toBe(false);
      gate.resolve();
      await expect(publication).rejects.toBe(failure);
      expect(await owned.stored()).toEqual([]);
      expect(await owned.revision()).toBeUndefined();
    } finally { gate.resolve(); await owned.database.close(); }
  }, 30_000);

  it('captures the exact owning query method before awaits instead of following later handle mutation', async () => {
    const owned = await fixture();
    let changed = false;
    try {
      owned.state.beforeQuery = async query => {
        if (!changed && query.includes('pg_advisory_xact_lock')) {
          changed = true;
          if (!owned.state.transaction) throw new Error('TRANSACTION_FIXTURE_REQUIRED');
          owned.state.transaction.unsafe = async () => { throw new Error('MUST_NOT_FOLLOW_REPLACEMENT_METHOD'); };
        }
      };
      expect(await owned.publisher.publish(JSON.stringify(owned.policy))).toMatchObject({ changed: true, authorityRevision: '1' });
      expect(changed).toBe(true);
    } finally { await owned.database.close(); }
  }, 30_000);

  it('refuses a reentrant publication before opening another transaction', async () => {
    const owned = await fixture();
    let observed = false;
    try {
      const starts = owned.state.starts;
      owned.state.beforeQuery = async query => {
        if (!observed && query.includes('pg_advisory_xact_lock')) {
          observed = true;
          await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
        }
      };
      await owned.publisher.publish(JSON.stringify(owned.policy));
      expect(observed).toBe(true);
      expect(owned.state.starts - starts).toBe(1);
    } finally { await owned.database.close(); }
  }, 30_000);
});


const secondOperationId = 'archimancy://http/public/operations/write-second';
function publicationOperations(): ApplicationOperationCatalog['operations'] {
  const first = proposed.operations[0];
  if (!first) throw new Error('FIRST_OPERATION_REQUIRED');
  return [first, { ...first, id: secondOperationId, name: 'write-second', transports: [
    { id: 'public.second', transport: 'http', route: { name: 'second', method: 'POST', path: '/second' } },
  ] }];
}
function setRecord(policies: readonly PublicInvocationPolicyRecord[]) {
  const ordered = [...policies].sort((left, right) => left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0);
  const content = { apiVersion: 'archimancy.public-invocation-policy-set/v2', application,
    catalogRevision: 'catalog-1', catalogDigest, policies: ordered };
  return { ...content, policySetDigest: `sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}` };
}
function setBinding(set: ReturnType<typeof setRecord>) {
  return { application: set.application, catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest,
    policySetDigest: set.policySetDigest };
}
function previousPolicies(policies: readonly PublicInvocationPolicyRecord[]) {
  return JSON.stringify(policies.map(policy => ({ operationId: policy.operationId, policyDigest: policy.policyDigest })));
}

describe('private exact policy-set publication, controlled PGlite and closed DATA only', () => {
  it('decodes one exact member set with canonical code-unit ordering and rejects unbound membership', () => {
    const first = record(), second = record({ operationId: secondOperationId }), set = setRecord([second, first]);
    expect(decodePublicInvocationPolicySet(JSON.stringify({ ...set, policies: [second, first] })))
      .toMatchObject({ policies: [first, second], policySetDigest: set.policySetDigest });
    const decoded = decodePublicInvocationPolicySet(JSON.stringify(set));
    expect(Object.isFrozen(decoded)).toBe(true); expect(Object.isFrozen(decoded.policies)).toBe(true);
    for (const policies of [[], [first, first], [first, record({ application: 'foreign', operationId: secondOperationId })],
      [first, record({ operationId: secondOperationId, catalogRevision: 'catalog-other' })]])
      expect(() => decodePublicInvocationPolicySet(JSON.stringify({ ...setRecord(policies), policies }))).toThrow();
    expect(() => decodePublicInvocationPolicySet(JSON.stringify({ ...set, policies: [first] }))).toThrow();
    expect(() => decodePublicInvocationPolicySet(JSON.stringify({ ...set, unknown: true }))).toThrow();
    expect(() => decodePublicInvocationPolicySet(' '.repeat(2_097_153))).toThrow();
  });
  it('refuses over-cap member count and invalid previous-member coordinates without callbacks', () => {
    const many = Array.from({ length: 257 }, (_, index) => record({ operationId: `archimancy://http/public/operations/write-${index}` }));
    expect(() => decodePublicInvocationPolicySet(JSON.stringify(setRecord(many)))).toThrow();
    const first = record(), second = record({ operationId: secondOperationId });
    for (const value of [[{ operationId: 'foreign', policyDigest: first.policyDigest }],
      [{ operationId, policyDigest: first.policyDigest }, { operationId, policyDigest: first.policyDigest }],
      [{ operationId, policyDigest: first.policyDigest, extra: true }], [{ operationId, policyDigest: 'invalid' }]])
      expect(() => decodePublicInvocationPreviousDigests(JSON.stringify(value), [first, second])).toThrow();
    expect(() => decodePublicInvocationPreviousDigests(' '.repeat(131_073), [first])).toThrow();
    let touched = false;
    expect(() => Reflect.apply(decodePublicInvocationPolicySet, undefined, [{ toString() { touched = true; return '{}'; } }])).toThrow();
    expect(touched).toBe(false);
    const nested = `${'['.repeat(12_000)}0${']'.repeat(12_000)}`;
    const set = setRecord([first]);
    const deepMember = JSON.stringify({ ...set, policies: [] }).replace('"policies":[]', `"policies":[${nested}]`);
    expect(() => decodePublicInvocationPolicySet(deepMember)).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
  it('captures exact non-proxy own binding data and keeps single/set modes distinct', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), second = record({ operationId: secondOperationId }), set = setRecord([first, second]);
      let touched = false;
      const accessor = { ...setBinding(set), get policySetDigest() { touched = true; return set.policySetDigest; } };
      expect(() => new PostgresPublicInvocationPolicyPublisher(owned.sql, accessor)).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(() => new PostgresPublicInvocationPolicyPublisher(owned.sql,
        new Proxy(setBinding(set), { ownKeys() { touched = true; return []; } }))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(touched).toBe(false);
      const publisher = new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)), starts = owned.state.starts;
      await expect(publisher.publish(JSON.stringify(first))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      await expect(owned.publisher.publishSet(JSON.stringify(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      await expect(publisher.publishSet(JSON.stringify(setRecord([first])))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(owned.state.starts).toBe(starts); expect(await owned.stored()).toEqual([]);
    } finally { await owned.database.close(); }
  }, 30_000);
  it('publishes every bound member in one actual transaction and one revision, then is idempotent', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const policies = [record(), record({ operationId: secondOperationId })], set = setRecord(policies);
      const publisher = new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set));
      const starts = owned.state.starts, before = owned.queries.length;
      expect(await publisher.publishSet(JSON.stringify(set))).toMatchObject({ changed: true, authorityRevision: '1', policySetDigest: set.policySetDigest });
      expect(owned.state.starts - starts).toBe(1);
      const queries = owned.queries.slice(before);
      expect(queries.every(row => row.receiver === 'transaction')).toBe(true);
      expect(queries.slice(0, 2).map(row => row.parameters[0]))
        .toEqual([`archimancy.catalog:${application}`, `archimancy.authority:${application}`]);
      expect(queries.filter(row => row.query.startsWith('UPDATE archimancy_authority_revisions'))).toHaveLength(1);
      const records = await owned.stored();
      expect(records.filter(row => row.kind === 'public-invocation-policy-v2').map(row => row.id)).toEqual([operationId, secondOperationId].sort());
      expect(records.filter(row => row.kind === 'public-invocation-capacity-v2').map(row => row.id).sort())
        .toEqual([publicInvocationCapacityKey(application, null), publicInvocationCapacityKey(application, operationId),
          publicInvocationCapacityKey(application, secondOperationId)].sort());
      const restarted = new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set));
      expect(await restarted.publishSet(JSON.stringify(set))).toMatchObject({ changed: false, authorityRevision: '1' });
      expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);
  it('refuses a conflicting single update and permits the complete coherent application-budget change', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const policies = [record(), record({ operationId: secondOperationId })], set = setRecord(policies);
      await new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)).publishSet(JSON.stringify(set));
      const first = policies[0]; if (!first) throw new Error('FIRST_POLICY_REQUIRED');
      const changed = policies.map(policy => record({ operationId: policy.operationId,
        budgets: { ...policy.budgets, application: { ...policy.budgets.application, maximumRequests: 200 } } }));
      const one = changed[0]; if (!one) throw new Error('FIRST_POLICY_REQUIRED');
      const before = await owned.stored();
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(one))
        .publish(JSON.stringify(one), first.policyDigest)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe('1');
      const next = setRecord(changed);
      expect(await new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(next))
        .publishSet(JSON.stringify(next), previousPolicies(policies))).toMatchObject({ changed: true, authorityRevision: '2' });
    } finally { await owned.database.close(); }
  }, 30_000);
  it('rejects conflicting resulting budgets on initial publication before inserting any member', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), second = record({ operationId: secondOperationId,
        budgets: { ...first.budgets, application: { ...first.budgets.application, maximumConcurrent: 9 } } });
      const set = setRecord([first, second]), starts = owned.state.starts;
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)).publishSet(JSON.stringify(set)))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(owned.state.starts).toBe(starts);
      expect(await owned.stored()).toEqual([]); expect(await owned.revision()).toBeUndefined();
      expect(owned.queries.filter(row => row.query.startsWith('INSERT INTO archimancy_authority_records'))).toEqual([]);
    } finally { await owned.database.close(); }
  }, 30_000);
  it('rolls back the first actual update when a later member has stale previous content', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const policies = [record(), record({ operationId: secondOperationId })], set = setRecord(policies);
      await new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)).publishSet(JSON.stringify(set));
      const before = await owned.stored(), first = policies[0], second = policies[1];
      if (!first || !second) throw new Error('TWO_POLICIES_REQUIRED');
      const changed = policies.map(policy => record({ operationId: policy.operationId, policyRevision: 'policy-2' })), next = setRecord(changed);
      const prior = JSON.stringify([{ operationId: first.operationId, policyDigest: first.policyDigest },
        { operationId: second.operationId, policyDigest: `sha256:${'9'.repeat(64)}` }]);
      const queryStart = owned.queries.length;
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(next)).publishSet(JSON.stringify(next), prior))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(owned.queries.slice(queryStart).some(row => row.query.startsWith('UPDATE archimancy_authority_records SET document'))).toBe(true);
      expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);
  it('post-validates untargeted actual stored budgets rather than only intended replacements', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), second = record({ operationId: secondOperationId }), initial = setRecord([first, second]);
      await new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(initial)).publishSet(JSON.stringify(initial));
      const before = await owned.stored(), subset = setRecord([first]);
      const corrupted = record({ operationId: secondOperationId,
        budgets: { ...second.budgets, application: { ...second.budgets.application, maximumRequests: 200 } } });
      let reads = 0;
      owned.state.beforeQuery = async (query, transaction) => {
        if (query.startsWith('SELECT id, document::text') && ++reads === 2)
          await transaction.unsafe('UPDATE archimancy_authority_records SET document = $4::jsonb WHERE application = $1 AND kind = $2 AND id = $3',
            [application, 'public-invocation-policy-v2', secondOperationId, JSON.stringify(corrupted)]);
      };
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(subset)).publishSet(JSON.stringify(subset)))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(reads).toBe(2); expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);
  it('preserves untargeted complete content even when its application budget remains coherent', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), second = record({ operationId: secondOperationId }), initial = setRecord([first, second]);
      await new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(initial)).publishSet(JSON.stringify(initial));
      const before = await owned.stored(), subset = setRecord([first]);
      const corrupted = record({ operationId: secondOperationId, maximumLifetimeMs: 40_000 });
      let reads = 0;
      owned.state.beforeQuery = async (query, transaction) => {
        if (query.startsWith('SELECT id, document::text') && ++reads === 2)
          await transaction.unsafe('UPDATE archimancy_authority_records SET document = $4::jsonb WHERE application = $1 AND kind = $2 AND id = $3',
            [application, 'public-invocation-policy-v2', secondOperationId, JSON.stringify(corrupted)]);
      };
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(subset)).publishSet(JSON.stringify(subset)))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(reads).toBe(2); expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe('1');
    } finally { await owned.database.close(); }
  }, 30_000);
  it('rejects valid but changed targeted member content after writes before acknowledging the set', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), set = setRecord([first, record({ operationId: secondOperationId })]);
      const corrupted = record({ maximumLifetimeMs: 40_000 });
      let reads = 0;
      owned.state.beforeQuery = async (query, transaction) => {
        if (query.startsWith('SELECT id, document::text') && ++reads === 2)
          await transaction.unsafe('UPDATE archimancy_authority_records SET document = $4::jsonb WHERE application = $1 AND kind = $2 AND id = $3',
            [application, 'public-invocation-policy-v2', operationId, JSON.stringify(corrupted)]);
      };
      await expect(new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)).publishSet(JSON.stringify(set)))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(reads).toBe(2); expect(await owned.stored()).toEqual([]); expect(await owned.revision()).toBeUndefined();
    } finally { await owned.database.close(); }
  }, 30_000);
  it('joins actual outer commit failure instead of acknowledging a successful set callback', async () => {
    const owned = await fixture(publicationOperations()), gate = deferred(), entered = deferred(), cause = new Error('CONTROLLED_SET_COMMIT_FAILURE');
    let settled = false;
    try {
      const set = setRecord([record(), record({ operationId: secondOperationId })]);
      owned.state.commitGate = gate.promise; owned.state.commitError = cause; owned.state.beforeCommit = () => entered.resolve();
      const publication = new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)).publishSet(JSON.stringify(set));
      void publication.then(() => { settled = true; }, () => { settled = true; });
      await entered.promise; expect(settled).toBe(false); gate.resolve();
      await expect(publication).rejects.toBe(cause); expect(await owned.stored()).toEqual([]); expect(await owned.revision()).toBeUndefined();
    } finally { gate.resolve(); await owned.database.close(); }
  }, 30_000);
  it('refuses cross-method reentry before opening a second outer transaction', async () => {
    const owned = await fixture(publicationOperations());
    try {
      const first = record(), set = setRecord([first, record({ operationId: secondOperationId })]);
      const publisher = new PostgresPublicInvocationPolicyPublisher(owned.sql, setBinding(set)), starts = owned.state.starts;
      let observed = false;
      owned.state.beforeQuery = async query => {
        if (!observed && query.includes('pg_advisory_xact_lock')) {
          observed = true;
          await expect(publisher.publishSet(JSON.stringify(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
          await expect(publisher.publish(JSON.stringify(first))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
        }
      };
      await publisher.publishSet(JSON.stringify(set)); expect(observed).toBe(true); expect(owned.state.starts - starts).toBe(1);
    } finally { await owned.database.close(); }
  }, 30_000);
});


function projectedSet() {
  return createApplicationPublicInvocationPolicySet(proposed, [{ declaration: {
    ...publicPolicyContractFixture(), apiVersion: 'archimancy.public-invocation-declaration/v2', operationId,
    enabled: true, origin: { apiVersion: applicationConfigurationBindingVersion, kind: 'config', source: 'environment',
      reference: 'PUBLIC_ORIGIN', required: true, valueType: 'url', urlProtocols: ['https:'] },
    allowLoopbackHttp: false, maximumLifetimeMs: 50_000,
  }, origin: 'https://public.example.test', policyRevision: 'compiled-policy-1' }]);
}

it('projects proposed catalog DATA, then delegates repository publication to the original active-catalog transaction', async () => {
  const owned = await fixture();
  try {
    const set = projectedSet();
    expect(proposed.state).toBe('proposed');
    const repository = new PostgresApplicationAuthorityRepository(owned.sql, application);
    const result = await repository.publishPublicInvocationPolicies({ application, catalogRevision: set.catalogRevision,
      catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest }, canonicalJsonV1String(set));
    expect(result).toMatchObject({ changed: true, policySetDigest: set.policySetDigest, authorityRevision: '1' });
    const stored = (await owned.stored()).find(value => value.kind === 'public-invocation-policy-v2');
    expect(stored && JSON.parse(stored.document)).toEqual(set.policies[0]);
  } finally { await owned.database.close(); }
}, 30_000);

it('captures the repository deployment binding before import/driver awaits and rejects accessor/foreign application bindings', async () => {
  const owned = await fixture();
  try {
    const set = projectedSet(), repository = new PostgresApplicationAuthorityRepository(owned.sql, application);
    const selected = { application, catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest };
    const pending = repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set));
    selected.application = 'foreign'; selected.policySetDigest = `sha256:${'f'.repeat(64)}`;
    await expect(pending).resolves.toMatchObject({ changed: true, policySetDigest: set.policySetDigest });
    const starts = owned.state.starts;
    await expect(repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    let reads = 0;
    const accessor = { ...selected, get application() { reads++; return application; } };
    await expect(repository.publishPublicInvocationPolicies(accessor, canonicalJsonV1String(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(reads).toBe(0); expect(owned.state.starts).toBe(starts);
  } finally { await owned.database.close(); }
}, 30_000);

it('does not compose policy publication into an unrelated ambient transaction or swallow original commit failure', async () => {
  const owned = await fixture();
  try {
    const set = projectedSet(), repository = new PostgresApplicationAuthorityRepository(owned.sql, application);
    const selected = { application, catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest };
    await owned.sql.begin(transaction => repository.withinTransaction(transaction, async () => {
      await expect(repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    }));
    const failure = new Error('NEUTRAL_OUTER_COMMIT_FAILED'); owned.state.commitError = failure;
    await expect(repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set))).rejects.toBe(failure);
    expect((await owned.stored()).filter(value => value.kind === 'public-invocation-policy-v2')).toEqual([]);
  } finally { await owned.database.close(); }
}, 30_000);


it('keeps repository publication reentry closed across import and driver callbacks', async () => {
  const owned = await fixture();
  try {
    const set = projectedSet(), repository = new PostgresApplicationAuthorityRepository(owned.sql, application);
    const selected = { application, catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest };
    let observed = false;
    owned.state.beforeQuery = async () => {
      if (observed) return; observed = true;
      await expect(repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    };
    const starts = owned.state.starts;
    await expect(repository.publishPublicInvocationPolicies(selected, canonicalJsonV1String(set))).resolves.toMatchObject({ changed: true });
    expect(observed).toBe(true); expect(owned.state.starts).toBe(starts + 1);
  } finally { await owned.database.close(); }
}, 30_000);

async function childPublicationFixture() {
  const owned = await fixture([...proposed.operations, publicNativeChildOperation()]);
  const child = publicNativeChildFixture(), policy = record({ nativeChildren: [child] });
  const authority = new ApplicationAuthorityService(new PostgresApplicationAuthorityRepository(owned.sql, application));
  const publisher = new PostgresPublicInvocationPolicyPublisher(owned.sql, binding(policy));
  const repository = new PostgresPublicInvocationRepository(owned.sql, binding(policy));
  return { ...owned, child, policy, authority, publisher, repository };
}
it('does not publish a typed child purpose before its exact existing application permission is actually reconciled', async () => {
  const owned = await childPublicationFixture();
  try {
    await expect(owned.publisher.publish(canonicalJsonV1String(owned.policy))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect((await owned.stored()).filter(row => row.kind === 'public-invocation-policy-v2')).toEqual([]);
  } finally { await owned.database.close(); }
}, 30_000);
it('uses the existing actual canonical permission lifecycle for child policy publication and owner reproof without creating a principal', async () => {
  const owned = await childPublicationFixture();
  const owner = new PublicInvocationOwner(owned.repository, application, () => 1000);
  try {
    await owned.authority.reconcileStaticAuthorityManifest(publicNativeChildManifest(application), proposed.revision, []);
    await owned.publisher.publish(canonicalJsonV1String(owned.policy));
    const result = await owner.withInvocation(JSON.stringify({ operationId, inputDigest, idempotencyKey: 'child-purpose',
      origin: owned.policy.origin, deadlineUnixMs: 60000 }), async issued => {
        await owner.assertCurrent(issued); return owner.commandCarrier(issued, owned.child.operationId, inputDigest);
      });
    expect(result).toContain(owned.child.operationId);
    const records = await owned.stored(); expect(records.some(row => row.kind === 'permission')).toBe(true);
    expect(records.some(row => row.kind === 'role' || row.kind === 'grant')).toBe(false);
    const reads = owned.queries.filter(row => row.parameters[1] === 'permission' && row.query.startsWith('SELECT document::text'));
    expect(reads.length).toBeGreaterThan(1); expect(reads.every(row => row.receiver === 'transaction')).toBe(true);
    // This is closed DATA propagation only. No handler, native model or child
    // execution is selected by the canonical policy/clock/permission result.
  } finally { await owner.close(); await owned.database.close(); }
}, 30_000);
it('refuses retired child permission on both current read and unchanged policy publication, preserving the original policy', async () => {
  const owned = await childPublicationFixture();
  try {
    await owned.authority.reconcileStaticAuthorityManifest(publicNativeChildManifest(application), proposed.revision, []);
    await owned.publisher.publish(canonicalJsonV1String(owned.policy));
    const stored = (await owned.stored()).find(row => row.kind === 'public-invocation-policy-v2')?.document;
    await owned.authority.reconcileStaticAuthorityManifest({ ...publicNativeChildManifest(application),
      revision: `sha256:${'e'.repeat(64)}`, permissions: [] }, proposed.revision, []);
    await expect(owned.repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    await expect(owned.publisher.publish(canonicalJsonV1String(owned.policy))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect((await owned.stored()).find(row => row.kind === 'public-invocation-policy-v2')?.document).toBe(stored);
  } finally { await owned.database.close(); }
}, 30_000);
it('rolls back a caught post-driver child permission validation failure in the real canonical repository frame', async () => {
  const owned = await childPublicationFixture();
  try {
    await owned.authority.reconcileStaticAuthorityManifest(publicNativeChildManifest(application), proposed.revision, []);
    await owned.publisher.publish(canonicalJsonV1String(owned.policy));
    const before = (await owned.stored()).find(row => row.kind === 'permission')?.document;
    owned.state.beforeQuery = async (query, transaction, parameters) => {
      if (query.startsWith('SELECT document::text') && parameters[1] === 'permission') {
        await transaction.unsafe("UPDATE archimancy_authority_records SET document = jsonb_set(document, '{grantable}', 'true'::jsonb) WHERE application = $1 AND kind = 'permission' AND id = $2",
          [application, owned.child.permission.id]);
      }
    };
    await expect(owned.repository.transaction(async transaction => {
      await transaction.currentPolicy(operationId).catch(() => undefined); return 'MUST_NOT_COMMIT';
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    owned.state.beforeQuery = undefined;
    expect((await owned.stored()).find(row => row.kind === 'permission')?.document).toBe(before);
  } finally { await owned.database.close(); }
}, 30_000);


// Capacity integration controls use the same real controlled SQL fixture and
// canonical publisher. They remain UNRUN and do not qualify deployed locks,
// replica concurrency, native authority or public browser admission.
it.each([null, operationId])('refuses a missing retained counter %s instead of recreating it on policy publication', async operation => {
  const owned = await fixture();
  try {
    await owned.publisher.publish(JSON.stringify(owned.policy));
    await owned.database.query('DELETE FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
      [application, 'public-invocation-capacity-v2', publicInvocationCapacityKey(application, operation)]);
    const before = await owned.stored(), revision = await owned.revision();
    await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toThrow('CAPACITY_UNAVAILABLE');
    expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe(revision);
  } finally { await owned.database.close(); }
}, 30_000);
it('refuses retained originals without policy/counters instead of interpreting that namespace as fresh', async () => {
  const owned = await fixture();
  try {
    await owned.publisher.publish(JSON.stringify(owned.policy));
    const owner = new PublicInvocationOwner(new PostgresPublicInvocationRepository(owned.sql, binding(owned.policy)), application, () => 1000);
    try { await owner.withInvocation(JSON.stringify({ operationId, origin: owned.policy.origin, inputDigest,
      idempotencyKey: 'retained-before-capacity-migration', deadlineUnixMs: 60_000 }), async () => 'internal'); }
    finally { await owner.close(); }
    // Model a retained old namespace, not a migration implementation or new
    // production cleanup path. Its actual original must survive this refusal.
    await owned.database.query('DELETE FROM archimancy_authority_records WHERE application = $1 AND kind IN ($2, $3)',
      [application, 'public-invocation-policy-v2', 'public-invocation-capacity-v2']);
    const before = await owned.stored(); expect(before).toHaveLength(1);
    expect(before[0]?.kind).toBe('public-invocation-original-v2');
    await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toThrow('CAPACITY_UNAVAILABLE');
    expect(await owned.stored()).toEqual(before);
  } finally { await owned.database.close(); }
}, 30_000);
it('rolls back fresh counter initialization when its actual owning policy publication cannot commit', async () => {
  const owned = await fixture(), cause = new Error('NEUTRAL_CAPACITY_POLICY_COMMIT_FAILED');
  try {
    const before = await owned.stored(), revision = await owned.revision();
    owned.state.commitError = cause;
    await expect(owned.publisher.publish(JSON.stringify(owned.policy))).rejects.toBe(cause);
    expect(await owned.stored()).toEqual(before); expect(await owned.revision()).toBe(revision);
  } finally { await owned.database.close(); }
}, 30_000);


it('refuses non-string repository deployment binding DATA before entering the original publisher transaction', async () => {
  const owned = await fixture();
  try {
    const set = projectedSet(), repository = new PostgresApplicationAuthorityRepository(owned.sql, application);
    const nominal = { application, catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest };
    const starts = owned.state.starts;
    for (const key of ['application', 'catalogRevision', 'catalogDigest', 'policySetDigest'] as const) {
      for (const value of [undefined, null, 1, {}]) {
        await expect(Reflect.apply(repository.publishPublicInvocationPolicies, repository, [{ ...nominal, [key]: value }, canonicalJsonV1String(set)]))
          .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      }
    }
    expect(owned.state.starts).toBe(starts);
    await expect(repository.publishPublicInvocationPolicies(nominal, canonicalJsonV1String(set))).resolves.toMatchObject({ changed: true });
  } finally { await owned.database.close(); }
}, 30_000);
