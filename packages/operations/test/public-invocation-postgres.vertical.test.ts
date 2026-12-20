import { initialPublicInvocationCapacityState, publicInvocationCapacityKey } from '../src/public-invocation-capacity-state.js';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationOperationCatalog } from '@archimancy/core';
import { applicationPublicInvocationOriginalKeyV2 } from '@archimancy/core/admission';
import { PostgresPublicInvocationRepository } from '../src/public-invocation-postgres.js';
import { PublicInvocationOwner, type PublicInvocationTransaction } from '../src/public-invocation-owner.js';
import type { ApplicationAuthorityPostgresSql, ApplicationAuthorityPostgresTransaction } from '../src/postgres.js';

const operationId = 'archimancy://http/public/operations/write';
const catalogDigest = `sha256:${'1'.repeat(64)}`;
const inputDigest = `sha256:${'3'.repeat(64)}`;
const policyContent = { ...publicPolicyContractFixture(), apiVersion: 'archimancy.public-invocation-policy/v2', application: 'neutral',
  catalogRevision: 'catalog-1', catalogDigest, operationId, operationVersion: 'operation-1',
  policyRevision: 'policy-1', origin: 'https://public.example.test', allowLoopbackHttp: false,
  enabled: true, maximumLifetimeMs: 50_000 };
const policyDigest = `sha256:${createHash('sha256').update(canonicalJsonV1String(policyContent)).digest('hex')}`;
const binding = { application: 'neutral', catalogRevision: 'catalog-1', catalogDigest, policyDigest };
const request = { operationId, origin: 'https://public.example.test', inputDigest,
  idempotencyKey: 'original', deadlineUnixMs: 60_000 };
const encodedReceipt = JSON.stringify({ ...request, apiVersion: 'archimancy.public-invocation/v2',
  subject: 'public-invocation', purpose: 'invoke', receiptId: '11111111-1111-1111-1111-111111111111',
  application: 'neutral', operationVersion: 'operation-1', catalogRevision: 'catalog-1',
  authorityRevision: '7', policyRevision: 'policy-1', issuedAtUnixMs: 1_000, expiresAtUnixMs: 51_000 });
const originalKey = `sha256:${createHash('sha256').update(
  applicationPublicInvocationOriginalKeyV2('neutral', operationId, request.idempotencyKey),
).digest('hex')}`;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function parsed(value: string | undefined): Record<string, unknown> {
  if (value === undefined) throw new Error('ENCODED_FIXTURE_MISSING');
  return JSON.parse(value);
}
function fixture() {
  const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral',
    revision: 'catalog-1', digest: catalogDigest, state: 'active', operations: [{
      apiVersion: 'archimancy.operation/v1alpha1', id: operationId, version: 'operation-1', name: 'write', kind: 'http.route',
      input: { digest: inputDigest, schema: {} }, output: { digest: inputDigest, schema: {} }, errors: {},
      authority: { classification: 'public', grantable: false, delegable: false,
        checks: ['admission', 'execution', 'pre-commit'], defaultScope: { kind: 'all' } },
      transports: [{ id: 'public.write', transport: 'http', route: { name: 'write', method: 'POST', path: '/write' } }],
      placement: { nodeId: 'handler.write', runtime: 'server' },
    }] };
  const policy: Record<string, unknown> = { ...policyContent, policyDigest };
  const state: {
    catalogs: ApplicationOperationCatalog[];
    policyRows: Record<string, unknown>[];
    revisions: Record<string, unknown>[];
    originals: Map<string, string>;
    capacities: Map<string, string>;
    queries: { query: string; parameters: readonly unknown[] }[];
    starts: number; commits: number; rollbacks: number;
    beforeQuery: ((query: string, parameters: readonly unknown[]) => Promise<void>) | undefined;
    beforeCommit: (() => Promise<void>) | undefined;
    commitError: Error | undefined;
    clockRows: Record<string, unknown>[];
  } = { catalogs: [catalog], policyRows: [{ document: JSON.stringify(policy) }], revisions: [{ revision: '7' }],
    originals: new Map(), capacities: new Map([null, operationId].map(id => [publicInvocationCapacityKey('neutral', id),
      canonicalJsonV1String(initialPublicInvocationCapacityState('neutral', id))])), queries: [], starts: 0, commits: 0, rollbacks: 0,
    beforeQuery: undefined, beforeCommit: undefined, commitError: undefined, clockRows: [{ admission_time_ms: '1000' }] };
  // Inert SQL contract double, NOT a PostgreSQL engine, lock/concurrency test,
  // deployment policy writer, or evidence that real provider commit succeeded.
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe() { throw new Error('QUERY_ESCAPED_OWNING_TRANSACTION'); },
    async begin<T>(use: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T> {
      state.starts++;
      const staged = new Map(state.originals);
      const stagedCapacity = new Map(state.capacities);
      const transaction: ApplicationAuthorityPostgresTransaction = {
        async unsafe(query, parameters = []) {
          state.queries.push({ query, parameters }); await state.beforeQuery?.(query, parameters);
          if (query.includes('pg_advisory_xact_lock')) return [];
          if (query.includes('AS admission_time_ms')) return state.clockRows;
          if (query.startsWith('SELECT revision, digest'))
            return state.catalogs
              .filter(value => value.state === 'active')
              .map(value => ({ revision: value.revision, digest: value.digest }));
          if (query.startsWith('SELECT state, digest, revision'))
            return state.catalogs
              .filter(value => !query.includes('revision = $2') || value.revision === parameters[1])
              .map(value => ({ revision: value.revision, state: value.state, digest: value.digest }));
          if (query.startsWith('SELECT document FROM archimancy_operation_catalogs')) {
            const matched = query.includes('revision = $2')
              ? state.catalogs.filter(value => value.revision === parameters[1])
              : state.catalogs;
            return matched.map(value => ({ document: JSON.stringify(value) }));
          }
          if (query.startsWith('SELECT revision::text')) return state.revisions;
          if (query.startsWith('SELECT document::text')) {
            if (parameters[1] === 'public-invocation-policy-v2') return state.policyRows;
            if (parameters[1] === 'public-invocation-capacity-v2') {
              const value = stagedCapacity.get(String(parameters[2])); return value === undefined ? [] : [{ document: value }];
            }
            if (parameters[1] !== 'public-invocation-original-v2') throw new Error('UNKNOWN_RECORD_KIND');
            const key = String(parameters[2]), value = staged.get(key);
            return value === undefined ? [] : [{ document: value }];
          }
          if (query.startsWith('UPDATE archimancy_authority_records SET document')) {
            expect(parameters[1]).toBe('public-invocation-capacity-v2'); const key = String(parameters[2]);
            if (stagedCapacity.get(key) !== parameters[4]) return [];
            stagedCapacity.set(key, String(parameters[3])); return [{ id: key }];
          }
          if (query.startsWith('INSERT INTO archimancy_authority_records')) {
            expect(parameters[0]).toBe('neutral'); expect(parameters[1]).toBe('public-invocation-original-v2');
            const key = String(parameters[2]);
            if (staged.has(key)) return [];
            staged.set(key, String(parameters[3])); return [{ id: key }];
          }
          throw new Error('UNEXPECTED_SQL_CONTRACT');
        },
      };
      try {
        const result = await use(transaction);
        await state.beforeCommit?.();
        if (state.commitError) throw state.commitError;
        state.originals = staged; state.capacities = stagedCapacity; state.commits++;
        return result;
      } catch (cause) { state.rollbacks++; throw cause; }
    },
  };
  const repository = new PostgresPublicInvocationRepository(sql, binding);
  return { state, catalog, policy, sql, repository,
    setPolicy: () => { state.policyRows = [{ document: JSON.stringify(policy) }]; } };
}

describe('private canonical public invocation PostgreSQL contract, inert SQL only', () => {
  it('uses one outer begin and existing catalog-then-authority locks before canonical reads', async () => {
    const { state, repository } = fixture();
    const encoded = await repository.transaction(transaction => transaction.currentPolicy(operationId));
    expect(parsed(encoded)).toMatchObject({ application: 'neutral', authorityRevision: '7', policyRevision: 'policy-1' });
    expect(state.starts).toBe(1); expect(state.commits).toBe(1);
    expect(state.queries.slice(0, 2).map(value => value.parameters[0]))
      .toEqual(['archimancy.catalog:neutral', 'archimancy.authority:neutral']);
    expect(state.queries[2]?.query).toContain('FROM archimancy_operation_catalogs');
    expect(state.queries.some(value => /CREATE|ALTER|DELETE|UPDATE/u.test(value.query))).toBe(false);
  });
  it('connects the actual private owner to canonical reads and an original insert in one transaction', async () => {
    const { state, repository } = fixture();
    const owner = new PublicInvocationOwner(repository, 'neutral', () => 1_000);
    const result = await owner.withInvocation(JSON.stringify(request), async issued => {
      expect(state.originals.size).toBe(0); expect(state.commits).toBe(0);
      await owner.assertCurrent(issued); return issued.data.receiptId;
    });
    expect(state.originals.size).toBe(1);
    expect(parsed(state.originals.get(originalKey))).toMatchObject({ receiptId: result, authorityRevision: '7' });
    expect(state.starts).toBe(1); expect(state.commits).toBe(1);
    expect(state.queries.some(value => value.query.startsWith('UPDATE archimancy_authority_revisions'))).toBe(false);
    await owner.close();
  });
  it('waits for the actual outer commit promise and retires callback scope before it settles', async () => {
    const { state, repository } = fixture(), entered = deferred(), release = deferred();
    state.beforeCommit = async () => { entered.resolve(); await release.promise; };
    let escaped: PublicInvocationTransaction | undefined, settled = false;
    const operation = repository.transaction(async transaction => { escaped = transaction; return 'callback-result'; });
    void operation.then(() => { settled = true; });
    await entered.promise;
    expect(settled).toBe(false); expect(state.commits).toBe(0);
    const queries = state.queries.length;
    if (!escaped) throw new Error('FRAME_FIXTURE_MISSING');
    await expect(escaped.currentPolicy(operationId)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.queries).toHaveLength(queries);
    release.resolve(); expect(await operation).toBe('callback-result'); expect(state.commits).toBe(1);
  });
  it('preserves actual commit rejection rather than promoting callback completion', async () => {
    const { state, repository } = fixture(), cause = new Error('NEUTRAL_COMMIT_UNKNOWN');
    state.commitError = cause;
    await expect(repository.transaction(async transaction => {
      await transaction.insertOriginal(originalKey, encodedReceipt); return 'not-committed';
    })).rejects.toBe(cause);
    expect(state.originals.size).toBe(0); expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('preserves callback errors and does not report a commit', async () => {
    const { state, repository } = fixture(), cause = new Error('NEUTRAL_CALLBACK_FAILED');
    await expect(repository.transaction(async () => { throw cause; })).rejects.toBe(cause);
    expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('refuses nested repository transactions instead of relabelling a borrowed frame as commit', async () => {
    const { state, repository } = fixture();
    await expect(repository.transaction(async () => repository.transaction(async () => 'nested')))
      .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.starts).toBe(1); expect(state.commits).toBe(0);
  });
  it('does not authorize an otherwise public route without an explicit canonical v2 policy', async () => {
    const { state, repository } = fixture(); state.policyRows = [];
    expect(await repository.transaction(transaction => transaction.currentPolicy(operationId))).toBeUndefined();
    expect(state.queries.some(value => value.query.startsWith('INSERT'))).toBe(false);
  });
  const policyMismatches: readonly (readonly [string, unknown])[] = [
    ['apiVersion', 'archimancy.public-invocation-policy/v1'], ['application', 'foreign'],
    ['catalogRevision', 'catalog-2'], ['catalogDigest', `sha256:${'4'.repeat(64)}`],
    ['policyDigest', `sha256:${'5'.repeat(64)}`], ['operationId', 'archimancy://http/other/operations/write'],
    ['operationVersion', 'operation-2'], ['enabled', false], ['maximumLifetimeMs', 60_001],
    ['origin', 'http://public.example.test'], ['policyRevision', ''],
  ];
  for (const [field, value] of policyMismatches) it(`rejects canonical policy mismatch: ${field}`, async () => {
    const { policy, repository, setPolicy, state } = fixture(); policy[field] = value; setPolicy();
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId)))
      .rejects.toThrow();
    expect(state.commits).toBe(0);
  });
  for (const count of [0, 2]) it(`requires exactly one active catalog, observed ${count}`, async () => {
    const { state, catalog, repository } = fixture(); state.catalogs = Array.from({ length: count }, () => catalog);
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId)))
      .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
  it('rejects stale deployed catalog binding before the policy lookup', async () => {
    const { state, catalog, repository } = fixture(); state.catalogs = [{ ...catalog, digest: `sha256:${'6'.repeat(64)}` }];
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
    expect(state.queries.some(value => value.parameters[1] === 'public-invocation-policy-v2')).toBe(false);
  });
  it('requires a current public POST route with all protected boundaries', async () => {
    const { catalog, state, repository } = fixture();
    state.catalogs = [{ ...catalog, operations: catalog.operations.map(operation => ({ ...operation,
      authority: { ...operation.authority, checks: [] } })) }];
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
  });
  for (const revision of [undefined, 7, '-1', '07', '9223372036854775808'])
    it(`does not manufacture authority revision from malformed or missing row: ${String(revision)}`, async () => {
      const { state, repository } = fixture(); state.revisions = revision === undefined ? [] : [{ revision }];
      await expect(repository.transaction(transaction => transaction.currentPolicy(operationId)))
        .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    });
  for (const mode of ['duplicate', 'unknown-field', 'oversized'])
    it(`rejects a noncanonical policy row set: ${mode}`, async () => {
      const { state, policy, repository, setPolicy } = fixture();
      if (mode === 'duplicate') state.policyRows.push({ ...state.policyRows[0] });
      else if (mode === 'unknown-field') { policy.extra = true; setPolicy(); }
      else state.policyRows = [{ document: ' '.repeat(8_193) }];
      await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
      expect(state.commits).toBe(0);
    });
  for (const mode of ['query', 'private', 'get'])
    it(`does not widen operation eligibility: ${mode}`, async () => {
      const { state, catalog, repository } = fixture();
      state.catalogs = [{ ...catalog, operations: catalog.operations.map(operation => ({ ...operation,
        kind: mode === 'query' ? 'query' : operation.kind,
        authority: { ...operation.authority, classification: mode === 'private' ? 'assigned' : 'public' },
        transports: operation.transports.map(transport => ({ ...transport,
          ...(transport.route ? { route: { ...transport.route, method: mode === 'get' ? 'GET' : 'POST' } } : {}) })),
      })) }];
      await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
      expect(state.queries.some(value => value.parameters[1] === 'public-invocation-policy-v2')).toBe(false);
    });
  it('authenticates actual canonical policy content rather than trusting its copied digest label', async () => {
    const { policy, repository, setPolicy } = fixture();
    policy.origin = 'https://changed.example.test'; setPolicy();
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
  });
  it('does not let a changed row rebaseline the selected compiled policy digest', async () => {
    const { policy, repository, setPolicy } = fixture();
    policy.maximumLifetimeMs = 40_000;
    const content = Object.fromEntries(Object.entries(policy).filter(([key]) => key !== 'policyDigest'));
    policy.policyDigest = `sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}`;
    setPolicy();
    await expect(repository.transaction(transaction => transaction.currentPolicy(operationId))).rejects.toThrow();
  });
  it('preserves a synchronous driver throw without entering work or committing', async () => {
    const cause = new Error('NEUTRAL_SYNCHRONOUS_DRIVER_THROW');
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe() { throw new Error('MUST_NOT_USE_POOL_QUERY'); },
      async begin<T>(use: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T> {
        return use({ unsafe() { throw cause; } });
      },
    };
    const repository = new PostgresPublicInvocationRepository(sql, binding);
    let callbacks = 0;
    await expect(repository.transaction(async () => { callbacks++; })).rejects.toBe(cause);
    expect(callbacks).toBe(0);
  });
  it('reads current authority revision afresh rather than caching a previous policy projection', async () => {
    const { state, repository } = fixture();
    await repository.transaction(async transaction => {
      expect(parsed(await transaction.currentPolicy(operationId)).authorityRevision).toBe('7');
      state.revisions = [{ revision: '8' }];
      expect(parsed(await transaction.currentPolicy(operationId)).authorityRevision).toBe('8');
    });
  });
  it('keeps the stable original and refuses a conflicting insert without overwrite or revision bump', async () => {
    const { state, repository } = fixture(); state.originals.set(originalKey, encodedReceipt);
    await expect(repository.transaction(transaction => transaction.insertOriginal(originalKey, encodedReceipt))).rejects.toThrow();
    expect(state.originals.get(originalKey)).toBe(encodedReceipt); expect(state.commits).toBe(0);
    expect(state.queries.at(-1)?.query).toContain('DO NOTHING RETURNING id');
  });
  it('validates original application and coordinate correspondence on read', async () => {
    const { state, repository } = fixture(); state.originals.set(originalKey, encodedReceipt.replace('"idempotencyKey":"original"', '"idempotencyKey":"different"'));
    await expect(repository.transaction(transaction => transaction.original(originalKey))).rejects.toThrow();
  });
  it('refuses an invalid original key before any original read or insert', async () => {
    const { state, repository } = fixture();
    await expect(repository.transaction(transaction => transaction.original('not-a-digest'))).rejects.toThrow();
    expect(state.queries).toHaveLength(2);
  });
  it('reproves canonical policy before insertion and does not store stale receipt revisions', async () => {
    const { state, repository } = fixture(); state.revisions = [{ revision: '8' }];
    await expect(repository.transaction(transaction => transaction.insertOriginal(originalKey, encodedReceipt))).rejects.toThrow();
    expect(state.queries.some(value => value.query.startsWith('INSERT'))).toBe(false);
  });
  it('does not turn an original read failure into absence and a new insertion', async () => {
    const { state, repository } = fixture(), cause = new Error('NEUTRAL_ORIGINAL_READ_FAILED');
    state.beforeQuery = async (_query, parameters) => {
      if (parameters[1] === 'public-invocation-original-v2') throw cause;
    };
    const owner = new PublicInvocationOwner(repository, 'neutral', () => 1_000);
    await expect(owner.withInvocation(JSON.stringify(request), async () => {})).rejects.toBe(cause);
    expect(state.queries.some(value => value.query.startsWith('INSERT'))).toBe(false);
  });
  it('does not commit over a caught driver failure', async () => {
    const { state, repository } = fixture(), cause = new Error('NEUTRAL_DRIVER_READ_FAILED');
    state.beforeQuery = async (_query, parameters) => {
      if (parameters[1] === 'public-invocation-original-v2') throw cause;
    };
    await expect(repository.transaction(async transaction => {
      await transaction.original(originalKey).catch(() => undefined);
      return 'caught-but-not-committed';
    })).rejects.toBe(cause);
    expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('retires further query dispatch after a caught driver failure and retains the first cause', async () => {
    const { state, repository } = fixture(), cause = new Error('NEUTRAL_FIRST_DRIVER_FAILURE');
    state.beforeQuery = async (_query, parameters) => {
      if (parameters[1] === 'public-invocation-original-v2') throw cause;
    };
    await expect(repository.transaction(async transaction => {
      await transaction.original(originalKey).catch(() => undefined);
      const before = state.queries.length;
      await expect(transaction.currentPolicy(operationId)).rejects.toBe(cause);
      expect(state.queries).toHaveLength(before);
    })).rejects.toBe(cause);
    expect(state.commits).toBe(0);
  });
  it('joins accepted driver work before returning from the outer transaction callback', async () => {
    const { state, repository } = fixture(), entered = deferred(), release = deferred();
    state.beforeQuery = async (_query, parameters) => {
      if (parameters[1] === 'public-invocation-original-v2') { entered.resolve(); await release.promise; }
    };
    let settled = false;
    const operation = repository.transaction(async transaction => {
      // A deliberately detached read must not leave actual driver work live
      // when the owning outer begin is allowed to commit/retire.
      void transaction.original(originalKey).catch(() => undefined);
      await entered.promise;
      return 'callback-finished';
    });
    const observed = operation.catch(error => error);
    void operation.then(() => { settled = true; }, () => { settled = true; });
    await entered.promise;
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    expect(settled).toBe(false); expect(state.commits).toBe(0);
    release.resolve();
    expect(await observed).toBeInstanceOf(Error);
    expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('rolls back a detached accepted insert whose driver completes after callback retirement', async () => {
    const { state, repository } = fixture(), entered = deferred(), release = deferred();
    state.beforeQuery = async query => {
      if (query.startsWith('INSERT INTO archimancy_authority_records')) { entered.resolve(); await release.promise; }
    };
    let settled = false;
    const operation = repository.transaction(async transaction => {
      void transaction.insertOriginal(originalKey, encodedReceipt).catch(() => undefined);
      await entered.promise;
      return 'MUST_NOT_COMMIT';
    });
    const observed = operation.catch(error => error);
    void operation.then(() => { settled = true; }, () => { settled = true; });
    await entered.promise;
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    expect(settled).toBe(false); expect(state.commits).toBe(0);
    release.resolve();
    expect(await observed).toBeInstanceOf(Error);
    expect(state.originals.size).toBe(0); expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('does not commit over a caught logical validation failure after a successful driver read', async () => {
    const { state, repository } = fixture();
    state.originals.set(originalKey, encodedReceipt.replace('"idempotencyKey":"original"', '"idempotencyKey":"different"'));
    await expect(repository.transaction(async transaction => {
      await transaction.original(originalKey).catch(() => undefined);
      return 'MUST_NOT_COMMIT';
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('does not let a captured transaction frame run queries from another async context', async () => {
    const { state, repository } = fixture(), entered = deferred(), release = deferred();
    let escaped: PublicInvocationTransaction | undefined;
    const operation = repository.transaction(async transaction => { escaped = transaction; entered.resolve(); await release.promise; });
    await entered.promise;
    const before = state.queries.length;
    if (!escaped) throw new Error('FRAME_FIXTURE_MISSING');
    await expect(escaped.original(originalKey)).rejects.toThrow(); expect(state.queries).toHaveLength(before);
    release.resolve(); await operation;
  });
});

// New admission-time controls exercise the actual canonical repository methods
// against the inert driver above; real database time is a separate PGlite case.
it('reads fixed live SQL admission time only after canonical locks with no caller timestamp input', async () => {
  const { state, repository } = fixture();
  const result = await repository.transaction(async transaction => {
    if (!transaction.admissionTimeUnixMs) throw new Error('MISSING_CANONICAL_CLOCK');
    return transaction.admissionTimeUnixMs();
  });
  expect(result).toBe(1000); expect(state.starts).toBe(1); expect(state.commits).toBe(1);
  const query = state.queries[2]; expect(query?.query).toContain('clock_timestamp()');
  expect(query?.query).not.toContain('now()'); expect(query?.parameters).toEqual([]);
  expect(state.queries.slice(0, 2).map(value => value.parameters[0]))
    .toEqual(['archimancy.catalog:neutral', 'archimancy.authority:neutral']);
});
it('taints the owning transaction on caught SQL time validation failure after driver success', async () => {
  const { state, repository } = fixture(); state.clockRows = [{ admission_time_ms: 'rounded-or-missing' }];
  await expect(repository.transaction(async transaction => {
    if (!transaction.admissionTimeUnixMs) throw new Error('MISSING_CANONICAL_CLOCK');
    await transaction.admissionTimeUnixMs().catch(() => undefined); return 'MUST_NOT_COMMIT';
  })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
});
it('retires captured SQL time readers before they can dispatch from another or completed frame', async () => {
  const { state, repository } = fixture(); let captured: PublicInvocationTransaction | undefined;
  await repository.transaction(async transaction => { captured = transaction; });
  if (!captured?.admissionTimeUnixMs) throw new Error('MISSING_CANONICAL_CLOCK');
  const before = state.queries.length;
  await expect(captured.admissionTimeUnixMs()).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  expect(state.queries).toHaveLength(before);
});
it('joins a detached accepted SQL time query and refuses completion after canonical retirement', async () => {
  const { state, repository } = fixture(), entered = deferred(), release = deferred(); let settled = false;
  state.beforeQuery = async query => { if (query.includes('AS admission_time_ms')) { entered.resolve(); await release.promise; } };
  const operation = repository.transaction(async transaction => {
    if (!transaction.admissionTimeUnixMs) throw new Error('MISSING_CANONICAL_CLOCK');
    void transaction.admissionTimeUnixMs().catch(() => undefined); await entered.promise;
  });
  const observed = operation.then(value => ({ value }), error => ({ error }));
  void operation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await Promise.race([entered.promise, operation.then(() => { throw new Error('OWNER_RETURNED_BEFORE_TIME_QUERY'); })]);
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    expect(settled).toBe(false); expect(state.commits).toBe(0); release.resolve();
    expect(await observed).toHaveProperty('error'); expect(state.commits).toBe(0); expect(state.rollbacks).toBe(1);
  } finally { release.resolve(); await Promise.allSettled([operation]); }
});
