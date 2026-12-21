import type { ApplicationAuthorizationBoundary, ApplicationOperationCatalog } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { type ApplicationAuthorityPostgresSql, type ApplicationAuthorityPostgresTransaction, createApplicationOperationAuthorityRuntime, ApplicationOperationCatalogManager, PostgresApplicationOperationCatalogRepository } from '../src/index.js';

const operationId: `archimancy://${string}` = 'archimancy://models/Record/operations/create';
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'transaction-observation',
  revision: 'r1', digest: `sha256:${'1'.repeat(64)}`, state: 'proposed',
  operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: operationId, version: 'v1', name: 'create', kind: 'model.create',
    input: { digest: `sha256:${'2'.repeat(64)}`, schema: {} }, output: { digest: `sha256:${'3'.repeat(64)}`, schema: {} }, errors: {},
    authority: { classification: 'assigned', grantable: true, delegable: false, checks: ['execution'], defaultScope: { kind: 'all' } },
    transports: [], placement: { nodeId: 'handler:Record.create', runtime: 'command-processor' } }],
};

async function fixture(selectedCatalog: ApplicationOperationCatalog = catalog) {
  const database = new PGlite();
  let transactionOpen = false;
  let outsideWrites = 0;
  let insideWrites = 0;
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query, parameters = []) {
      // Fail quickly at the original transport defect, without substituting
      // an authority decision. The engine cannot use its pool while held.
      if (transactionOpen) throw new Error('OWNING_TRANSACTION_ESCAPE');
      if (query.startsWith('INSERT INTO archimancy_operational_observations')) outsideWrites += 1;
      return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    async begin(work) {
      return database.transaction(async connection => {
        transactionOpen = true;
        const transaction: ApplicationAuthorityPostgresTransaction = {
          async unsafe(query, parameters = []) {
            if (query.startsWith('INSERT INTO archimancy_operational_observations')) insideWrites += 1;
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        };
        try { return await work(transaction); } finally { transactionOpen = false; }
      });
    },
  };
  const runtime = createApplicationOperationAuthorityRuntime({ application: selectedCatalog.application, catalog: selectedCatalog, sql });
  const active = await runtime.prepare();
  // typecast: preserve the genuine fixture identity discriminator for the canonical grant/principal APIs.
  const identity = { id: 'identity:operator', kind: 'human' as const, issuer: 'unit-identity-provider', subject: 'operator' };
  await runtime.assignGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:create', origin: 'application', identity,
    operationIds: [operationId], scope: { kind: 'all' }, audiences: ['records-administration'], transports: ['control-plane'],
    issuedBy: identity, catalogRevision: active.revision, authorityRevision: await runtime.authorityRevision(), createdAt: new Date().toISOString() });
  const trustedContextDigest = `sha256:${'4'.repeat(64)}`;
  const principal = await runtime.admitPrincipal({ id: 'principal:operator', identity,
    audience: ['records-administration'], authenticationMethod: 'unit-identity-provider' }, trustedContextDigest);
  const request: Parameters<typeof runtime.authorize>[0] = { principal, operationId, target: { kind: 'all' }, audience: 'records-administration',
    transport: 'control-plane', inputDigest: `sha256:${'5'.repeat(64)}`, trustedContextDigest };
  const observation = async () => (await database.query<Record<string, unknown>>('SELECT id, state, causal_id, evidence, observed_at FROM archimancy_operational_observations ORDER BY id')).rows;
  return { database, sql, runtime, request, observation, writes: () => ({ outsideWrites, insideWrites }) };
}

it('uses real canonical authorization and observations on the owning transaction, restores nesting, and rolls both back', async () => {
  const owned = await fixture();
  try {
    const before = await owned.observation();
    await expect(owned.sql.begin(transaction => owned.runtime.withinTransaction(transaction, async () => {
      expect((await owned.runtime.authorize(owned.request)).allowed).toBe(true);
      await owned.runtime.withinTransaction(transaction, async () => {
        expect((await owned.runtime.authorize({ ...owned.request, audience: 'not-granted' })).allowed).toBe(false);
      });
      expect((await owned.runtime.authorize(owned.request)).allowed).toBe(true);
      await expect(owned.runtime.withinTransaction({ unsafe: transaction.unsafe }, async () => {})).rejects.toThrow('AUTHORITY_TRANSACTION_MISMATCH');
      throw new Error('Abort the owning command.');
    }))).rejects.toThrow('Abort the owning command');
    expect(await owned.observation()).toEqual(before);
    expect(owned.writes().insideWrites).toBe(3);
    const outsideBefore = owned.writes().outsideWrites;
    expect((await owned.runtime.authorize(owned.request)).allowed).toBe(true);
    expect(owned.writes().outsideWrites).toBe(outsideBefore + 1);
    expect((await owned.observation()).some(row => row.id === `authority:operation:${operationId}`)).toBe(true);
  } finally { await owned.database.close(); }
}, 30_000);

// A workload that observes inside the owning transaction (signal issuance does) must not wait for a second
// pool connection while that transaction holds its connection and the application's authority locks.
it('writes an observation made inside an owning transaction on that transaction, never on the pool', async () => {
  const owned = await fixture();
  try {
    const observation = { id: 'workload:owning-transaction', domain: 'workflow' as const, subject: 'neutral-signal',
      authority: 'canonical' as const, state: 'waiting' as const, source: 'neutral-workload', evidence: { neutral: true },
      observedAt: new Date().toISOString() };
    const abort = new Error('ROLL_BACK_NEUTRAL_OBSERVATION');
    await expect(owned.sql.begin(transaction => owned.runtime.withinTransaction(transaction, async () => {
      await owned.runtime.observe(observation);
      throw abort;
    }))).rejects.toBe(abort);
    expect((await owned.observation()).some(row => row.id === observation.id)).toBe(false);
    await owned.runtime.observe(observation);
    expect((await owned.observation()).some(row => row.id === observation.id)).toBe(true);
  } finally { await owned.database.close(); }
}, 30_000);

it('revalidation retains the exact owning transaction, observes its revocation, and restores after rollback', async () => {
  const checks: readonly ApplicationAuthorizationBoundary[] = ['execution', 'pre-commit'];
  const protectedCatalog: ApplicationOperationCatalog = { ...catalog,
    operations: catalog.operations.map(operation => ({ ...operation, authority: { ...operation.authority, checks } })) };
  const owned = await fixture(protectedCatalog);
  try {
    const authorization = await owned.runtime.authorize(owned.request);
    if (!authorization.allowed) throw new Error('GENUINE_AUTHORIZATION_FIXTURE_REQUIRED');
    let foreignQueries = 0;
    const foreign: ApplicationAuthorityPostgresTransaction = {
      async unsafe() { foreignQueries++; throw new Error('MUST_NOT_QUERY_FOREIGN_TRANSACTION'); },
    };
    const abort = new Error('ROLL_BACK_NEUTRAL_REVALIDATION');
    await expect(owned.sql.begin(transaction => owned.runtime.withinTransaction(transaction, async () => {
      expect((await owned.runtime.revalidate(authorization.receipt, 'pre-commit',
        owned.request.trustedContextDigest, transaction)).allowed).toBe(true);
      await expect(owned.runtime.revalidate(authorization.receipt, 'pre-commit',
        owned.request.trustedContextDigest, foreign)).rejects.toThrow('AUTHORITY_TRANSACTION_MISMATCH');
      expect(foreignQueries).toBe(0);
      await owned.runtime.revokeGrant('grant:create', 'neutral same-transaction revocation', transaction);
      expect((await owned.runtime.revalidate(authorization.receipt, 'pre-commit',
        owned.request.trustedContextDigest, transaction)).allowed).toBe(false);
      throw abort;
    }))).rejects.toBe(abort);
    expect((await owned.runtime.revalidate(authorization.receipt, 'pre-commit',
      owned.request.trustedContextDigest)).allowed).toBe(true);
    expect(foreignQueries).toBe(0);
  } finally { await owned.database.close(); }
}, 30_000);

it('isolates concurrent owning contexts on one runtime and restores ordinary pool behavior after both', async () => {
  const left = await fixture(); const right = await fixture();
  let arrived = 0; let release: (() => void) | undefined;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const enter = async () => { arrived += 1; if (arrived === 2) release?.(); await ready; };
  try {
    await Promise.all([left, right].map(owned => owned.sql.begin(transaction => left.runtime.withinTransaction(transaction, async () => {
      await enter();
      expect((await left.runtime.authorize(left.request)).allowed).toBe(true);
    }))));
    expect(left.writes().insideWrites).toBe(1); expect(right.writes().insideWrites).toBe(1);
    for (const owned of [left, right]) {
      expect((await owned.observation()).some(row => row.id === `authority:operation:${operationId}`)).toBe(true);
    }
    const outsideBefore = left.writes().outsideWrites;
    expect((await left.runtime.authorize(left.request)).allowed).toBe(true);
    expect(left.writes().outsideWrites).toBe(outsideBefore + 1);
  } finally { await left.database.close(); await right.database.close(); }
}, 30_000);

// PGlite executes the real repository/catalog SQL; these latches are observations,
// not evidence of PostgreSQL network or lock-wait behavior.
it.each(['authority-schema', 'catalog-stage', 'catalog-activate', 'observation-schema', 'observation-write'])(
  'reports the genuine pending preparation frontier without advancing or changing SQL (%s)', async phase => {
    const owned = await fixture();
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const arrived = new Promise<void>(resolve => { entered = resolve; });
    let held = false;
    let queries = 0;
    let transactions = 0;
    let snapshots = 0;
    const intercept = async (frontier: string) => {
      if (!held && frontier === phase) { held = true; entered(); await gate; }
      queries += 1;
    };
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe(query, parameters = []) {
        if (query.includes('FROM archimancy_operation_catalogs') && query.includes('ORDER BY revision')) {
          snapshots += 1; await intercept(snapshots === 1 ? 'catalog-stage' : 'catalog-activate'); return owned.sql.unsafe(query, parameters);
        }
        const frontier = query.includes('archimancy_operational_observations')
          ? query.startsWith('INSERT') ? 'observation-write' : 'observation-schema' : 'authority-schema';
        await intercept(frontier); return owned.sql.unsafe(query, parameters);
      },
      async begin(work) {
        transactions += 1;
        await intercept(transactions === 1 ? 'catalog-stage' : 'catalog-activate');
        return owned.sql.begin(transaction => work({ async unsafe(query, parameters = []) {
          queries += 1; return transaction.unsafe(query, parameters);
        } }));
      },
    };
    const runtime = createApplicationOperationAuthorityRuntime({ application: catalog.application, catalog, sql, schemaMode: 'verify' });
    try {
      expect(runtime.preparationPhase).toBe('idle');
      const preparation = runtime.prepare();
      expect(runtime.prepare()).toBe(preparation);
      await arrived;
      expect(runtime.preparationPhase).toBe(phase);
      const before = queries;
      for (let read = 0; read < 10; read += 1) expect(runtime.preparationPhase).toBe(phase);
      expect(queries).toBe(before);
      release();
      await expect(preparation).resolves.toMatchObject({ state: 'active' });
      expect(runtime.preparationPhase).toBe('ready');
      const finished = queries;
      expect(runtime.prepare()).toBe(preparation);
      await runtime.prepare();
      expect(queries).toBe(finished);
    } finally { release(); await owned.database.close(); }
  }, 30_000);


it.each(['connection-acquisition', 'advisory-try-lock', 'catalog-read-list', 'catalog-write', 'commit'])(
  'reports the exact held catalog await on one owning transaction without pool escape or relocking (%s)', async point => {
    const owned = await fixture();
    let release: () => void = () => {}; let entered: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const arrived = new Promise<void>(resolve => { entered = resolve; });
    let held = false, transactions = 0;
    const queries: { receiver: 'pool' | 'transaction'; query: string }[] = [];
    const intercept = async (actual: string) => { if (!held && actual === point) { held = true; entered(); await gate; } };
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe(query, parameters = []) { queries.push({ receiver: 'pool', query }); return owned.sql.unsafe(query, parameters); },
      async begin(work) {
        transactions += 1; const stage = transactions === 1;
        if (stage) await intercept('connection-acquisition');
        return owned.sql.begin(async transaction => {
          const value = await work({ async unsafe(query, parameters = []) {
            if (stage) {
              if (query.includes('advisory_xact_lock')) await intercept('advisory-try-lock');
              else if (query.includes('FROM archimancy_operation_catalogs') && query.includes('revision = $2')) await intercept('catalog-read-existing');
              else if (query.includes('FROM archimancy_operation_catalogs')) await intercept('catalog-read-list');
              else if (query.startsWith('INSERT INTO archimancy_operation_catalogs')) await intercept('catalog-write');
            }
            queries.push({ receiver: 'transaction', query }); return transaction.unsafe(query, parameters);
          } });
          if (stage) await intercept('commit');
          return value;
        });
      },
    };
    const application = 'neutral-catalog-await-' + point;
    const runtime = createApplicationOperationAuthorityRuntime({ application, catalog: { ...catalog, application }, sql, schemaMode: 'verify' });
    try {
      const preparation = runtime.prepare();
      await arrived;
      expect(runtime.preparationWaitPoint).toMatchObject({ phase: 'catalog-stage', point });
      const observation = runtime.preparationWaitPoint;
      expect(Object.isFrozen(observation)).toBe(true);
      const before = queries.length;
      for (let read = 0; read < 10; read += 1) expect(runtime.preparationWaitPoint).toBe(observation);
      expect(queries.length).toBe(before);
      release(); await expect(preparation).resolves.toMatchObject({ state: 'active' });
      expect(runtime.preparationWaitPoint).toBeUndefined();
      const outside = queries.filter(query => query.receiver === 'pool' && query.query.includes('archimancy_operation_catalogs') && !query.query.includes('LIMIT 0'));
      expect(outside).toHaveLength(4); // Initial preflight and winner recheck for stage/activation.
      expect(outside.every(query => {
        const normalized = query.query.replace(/\s+/g, ' ').trim();
        return normalized === "SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND (state = 'active' OR revision = ANY($2::text[])) ORDER BY revision"
          || normalized === "SELECT revision, state, digest FROM archimancy_operation_catalogs WHERE application = $1 AND (state = 'active' OR revision = ANY($2::text[])) ORDER BY revision"
          || normalized === 'SELECT state, digest, revision FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision';
      })).toBe(true);
      expect(queries.filter(query => query.query.includes('pg_try_advisory_xact_lock'))).toHaveLength(2);
      expect(queries.filter(query => query.query.includes('pg_advisory_xact_lock('))).toHaveLength(2);
      expect(transactions).toBe(2); // One stage, one activation, no put() re-lock.
    } finally { release(); await owned.database.close(); }
  }, 30_000);


it('isolates a throwing catalog observer from real transaction results and exact SQL failures', async () => {
  const owned = await fixture();
  try {
    const repository = new PostgresApplicationOperationCatalogRepository(owned.sql, () => { throw new Error('neutral observation failure'); });
    const manager = new ApplicationOperationCatalogManager(repository);
    const application = 'neutral-observer-isolation';
    await expect(manager.stage({ ...catalog, application })).resolves.toMatchObject({ catalog: { state: 'staged' } });
    const cause = new Error('neutral SQL failure');
    const failed = new PostgresApplicationOperationCatalogRepository({
      unsafe: async () => { throw cause; }, begin: async () => { throw cause; },
    }, () => { throw new Error('must not replace primary'); });
    await expect(failed.transaction(application, async () => 'not reached')).rejects.toBe(cause);
  } finally { await owned.database.close(); }
}, 30_000);


it('clears a completed catalog read before an unobserved reference query and isolates cleanup failure', async () => {
  let point: string | undefined;
  const primary = new Error('neutral-reference-query-failure');
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query) {
      if (query.includes('FROM archimancy_operation_catalogs')) return [];
      if (query.includes('FROM archimancy_operation_catalog_references')) {
        expect(point).toBeUndefined(); throw primary;
      }
      return [];
    },
    async begin(work) { return work(sql); },
  };
  const repository = new PostgresApplicationOperationCatalogRepository(sql, value => { point = value; }, () => { point = undefined; });
  await repository.get('neutral-stage', 'r1'); expect(point).toBeUndefined();
  await expect(repository.references('neutral-stage', 'r1')).rejects.toBe(primary);
  const failed = new PostgresApplicationOperationCatalogRepository({ ...sql, async unsafe() { throw primary; } },
    value => { point = value; }, () => { point = undefined; throw new Error('neutral-observer-cleanup-failure'); });
  await expect(failed.get('neutral-stage', 'r1')).rejects.toBe(primary); expect(point).toBeUndefined();
});
it('an older completed query cannot clear the newer in-flight catalog observation', async () => {
  let point: string | undefined; let releaseFirst = () => {}; let releaseSecond = () => {};
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query) { if (query.includes('ORDER BY revision')) await second; else await first; return []; },
    async begin(work) { return work(sql); },
  };
  const repository = new PostgresApplicationOperationCatalogRepository(sql, value => { point = value; }, () => { point = undefined; });
  const earlier = repository.get('neutral-overlap', 'r1');
  const later = repository.list('neutral-overlap');
  try {
    expect(point).toBe('catalog-read-list'); releaseFirst(); await earlier;
    expect(point).toBe('catalog-read-list'); releaseSecond(); await later;
    expect(point).toBeUndefined();
  } finally { releaseFirst(); releaseSecond(); await Promise.allSettled([earlier, later]); }
});

it('equal already-active preparation uses a consistent read without exclusive transactions or writes', async () => {
  const owned = await fixture();
  try {
    let transactions = 0, writes = 0;
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe(query, parameters) { if (/^(INSERT|UPDATE|DELETE)/u.test(query)) writes += 1; return owned.sql.unsafe(query, parameters); },
      async begin(work) { transactions += 1; return owned.sql.begin(work); },
    };
    const repository = new PostgresApplicationOperationCatalogRepository(sql);
    const manager = new ApplicationOperationCatalogManager(repository);
    const before = { transactions, writes };
    const transition = await manager.stage(catalog);
    expect(transition.catalog.state).toBe('active'); expect(transition.predecessor?.revision).toBe('r1');
    expect(transition.compatibility?.compatible).toBe(true);
    expect(await manager.activate(catalog.application, catalog.revision)).toMatchObject({ catalog: { state: 'active', digest: catalog.digest } });
    expect({ transactions, writes }).toEqual(before);
    await expect(manager.stage({ ...catalog, digest: `sha256:${'9'.repeat(64)}` })).rejects.toMatchObject({ code: 'CATALOG_REVISION_CONFLICT' });
    expect(transactions).toBe(before.transactions + 1); expect(writes).toBe(before.writes);
  } finally { await owned.database.close(); }
});
