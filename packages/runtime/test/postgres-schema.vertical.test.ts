// Intended location: packages/runtime/test/postgres-schema.vertical.test.ts.
// Real helper; deterministic external transaction/lock model; no SQL server.
import { expect, it } from 'vitest';
import { withPostgresSharedSchema, resolvePostgresSharedSchemaHostPolicy,
  MAX_POSTGRES_SHARED_SCHEMA_LOCK_TIMEOUT_MS, type PostgresSharedSchemaTransaction } from '../src/postgres-schema.js';
function deferred<T>() { let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(accept => { resolve = accept; }); return { promise, resolve }; }
type Outcome = { readonly state: 'fulfilled' } | { readonly state: 'rejected'; readonly cause: unknown };
const terminal = (promise: Promise<void>): Promise<Outcome> => promise.then(() => ({ state: 'fulfilled' }), cause => ({ state: 'rejected', cause }));
async function reach<T>(gate: Promise<T>, outcome: Promise<Outcome>) {
  // typecast: Preserve the two literal frontier/outcome discriminators in this wire-model race.
  const result = await Promise.race([gate.then(value => ({ kind: 'gate' as const, value })), outcome.then(value => ({ kind: 'terminal' as const, value }))]);
  if (result.kind === 'terminal') throw new Error('Schema initializer terminated before serialization frontier',
    { cause: result.value.state === 'rejected' ? result.value.cause : undefined });
  return result.value;
}
interface Event { readonly owner: number; readonly kind: string; readonly query?: string; readonly parameters?: readonly string[]; }
function wire(options: { readonly lockFailure?: unknown; readonly pauseFirstDdl?: boolean; readonly beginGate?: Promise<void> } = {}) {
  let owners = 0; let firstDdlSeen = false;
  const events: Event[] = []; const locks = new Map<string, number>();
  const queues: { readonly key: string; readonly owner: number; readonly ready: () => void }[] = [];
  const firstDdl = deferred<void>(), secondWaiter = deferred<void>(), release = deferred<void>();
  const client = (schema = 'neutral_schema') => ({
    async begin(work: (transaction: PostgresSharedSchemaTransaction) => Promise<void>) {
      const owner = ++owners; events.push({ owner, kind: 'begin' }); await options.beginGate;
      let committed = false;
      try {
        await work({ async unsafe(query, parameters = []) {
          events.push({ owner, kind: 'query', query, parameters: [...parameters] });
          if (query === 'SELECT pg_catalog.current_schema() AS schema') return [{ schema }];
          if (query.includes('pg_advisory_xact_lock')) {
            if (Object.hasOwn(options, 'lockFailure')) throw options.lockFailure;
            const key = parameters[0];
            if (typeof key !== 'string') throw new Error('Neutral schema lock key missing');
            if (locks.has(key) && locks.get(key) !== owner) {
              const ready = deferred<void>(); queues.push({ key, owner, ready: () => ready.resolve() });
              secondWaiter.resolve(); await ready.promise;
            } else locks.set(key, owner);
          }
          if (query.startsWith('CREATE TABLE') && !firstDdlSeen) {
            firstDdlSeen = true; firstDdl.resolve(); if (options.pauseFirstDdl) await release.promise;
          }
          return [];
        } });
        committed = true;
      } finally {
        events.push({ owner, kind: committed ? 'commit' : 'rollback' });
        for (const [key, held] of locks) if (held === owner) {
          locks.delete(key); events.push({ owner, kind: 'release' });
          const index = queues.findIndex(item => item.key === key);
          if (index >= 0) { const next = queues.splice(index, 1)[0]; if (next) { locks.set(key, next.owner); next.ready(); } }
        }
      }
    },
  });
  return { events, locks, queues, client, firstDdl: firstDdl.promise, secondWaiter: secondWaiter.promise, release: () => release.resolve() };
}
const ddl = 'CREATE TABLE IF NOT EXISTS "neutral_schema"."neutral_rows" (id text PRIMARY KEY)';

it('binds a finite local timeout before the schema lock and preserves original DDL bytes in one transaction', async () => {
  const f = wire();
  await withPostgresSharedSchema(f.client(), { hostPolicy: { lockTimeoutMs: 1234 }, additionalLockIdentities: ['legacy-b','legacy-a','legacy-b'] },
    async transaction => { await transaction.unsafe(ddl); });
  const queries = f.events.filter(event => event.kind === 'query');
  expect(queries[0]).toMatchObject({ query: "SELECT pg_catalog.set_config('lock_timeout', $1, true)", parameters: ['1234ms'] });
  expect(queries[1]?.query).toBe('SELECT pg_catalog.current_schema() AS schema');
  expect(queries.filter(event => event.query?.includes('pg_advisory_xact_lock')).map(event => event.parameters?.[0]))
    .toEqual(['["archimancy.postgres-shared-schema/v1","neutral_schema"]','legacy-a','legacy-b']);
  expect(queries.at(-1)?.query).toBe(ddl);
  expect(new Set(queries.map(event => event.owner)).size).toBe(1);
  expect(f.events.some(event => event.kind === 'commit')).toBe(true); expect(f.locks.size).toBe(0);
});
it('distinct families in the same namespace block before their shared DDL even with different legacy keys', async () => {
  const f = wire({ pauseFirstDdl: true });
  const one = terminal(withPostgresSharedSchema(f.client(), { additionalLockIdentities: ['family-alpha'] }, async transaction => { await transaction.unsafe(ddl); }));
  let two: Promise<Outcome> | undefined;
  try {
    await reach(f.firstDdl, one);
    two = terminal(withPostgresSharedSchema(f.client(), { additionalLockIdentities: ['family-beta'] }, async transaction => { await transaction.unsafe(ddl); }));
    await reach(f.secondWaiter, two);
    expect(f.events.filter(event => event.query === ddl)).toHaveLength(1);
    f.release(); expect(await one).toEqual({ state: 'fulfilled' }); expect(await two).toEqual({ state: 'fulfilled' });
    expect(f.events.filter(event => event.query === ddl)).toHaveLength(2);
  } finally { f.release(); await one; if (two) await two; }
});
it('unrelated explicitly selected namespaces can initialize while another namespace is blocked', async () => {
  const f = wire({ pauseFirstDdl: true });
  const one = terminal(withPostgresSharedSchema(f.client(), { schema: 'neutral_one' }, async transaction => { await transaction.unsafe('CREATE TABLE IF NOT EXISTS "neutral_one"."neutral_rows" (id text PRIMARY KEY)'); }));
  try {
    await reach(f.firstDdl, one);
    await withPostgresSharedSchema(f.client(), { schema: 'neutral_two' }, async transaction => { await transaction.unsafe('CREATE TABLE IF NOT EXISTS "neutral_two"."neutral_rows" (id text PRIMARY KEY)'); });
    expect(f.events.some(event => event.owner === 2 && event.kind === 'commit')).toBe(true);
  } finally { f.release(); await one; }
});
it('snapshots host timeout before transaction opening can suspend', async () => {
  const gate = deferred<void>(); const f = wire({ beginGate: gate.promise }); const policy = { lockTimeoutMs: 4567 };
  const operation = withPostgresSharedSchema(f.client(), { schema: 'neutral_schema', hostPolicy: policy }, async transaction => { await transaction.unsafe(ddl); });
  policy.lockTimeoutMs = 60_000; gate.resolve(); await operation;
  expect(f.events.find(event => event.query?.includes('set_config'))?.parameters).toEqual(['4567ms']);
});
it.each([0,-1,0.5,NaN,Infinity,MAX_POSTGRES_SHARED_SCHEMA_LOCK_TIMEOUT_MS+1])('refuses invalid host wait %s before opening a transaction', async lockTimeoutMs => {
  const f = wire(); await expect(withPostgresSharedSchema(f.client(), { hostPolicy: { lockTimeoutMs } }, async () => { throw new Error('Unexpected DDL'); }))
    .rejects.toThrow('HOST_POLICY_INVALID'); expect(f.events).toEqual([]);
});
it('rejects policy accessors without evaluating them and freezes a genuine captured policy', () => {
  let reads = 0; const accessor = { get lockTimeoutMs() { reads++; return 100; } };
  expect(() => resolvePostgresSharedSchemaHostPolicy(accessor)).toThrow('HOST_POLICY_INVALID'); expect(reads).toBe(0);
  const host = { lockTimeoutMs: 2345 }; const selected = resolvePostgresSharedSchemaHostPolicy(host); host.lockTimeoutMs = 3000;
  expect(selected.lockTimeoutMs).toBe(2345); expect(Object.isFrozen(selected)).toBe(true);
});
it('preserves exact lock-timeout SQL failure, rolls back and never retries or calls DDL', async () => {
  const primary = Object.assign(new Error('Neutral lock wait exhausted'), { code: '55P03' }); const f = wire({ lockFailure: primary });
  await expect(withPostgresSharedSchema(f.client(), { schema: 'neutral_schema' }, async transaction => { await transaction.unsafe(ddl); })).rejects.toBe(primary);
  expect(f.events.filter(event => event.kind === 'begin')).toHaveLength(1);
  expect(f.events.filter(event => event.query === ddl)).toHaveLength(0); expect(f.events.at(-1)?.kind).toBe('rollback');
});
it('DDL failure rolls back, preserves the primary object and releases a queued schema owner', async () => {
  const primary = new Error('Neutral DDL failed'); const f = wire({ pauseFirstDdl: true });
  const one = terminal(withPostgresSharedSchema(f.client(), {}, async transaction => { await transaction.unsafe(ddl); throw primary; }));
  let two: Promise<Outcome> | undefined;
  try {
    await reach(f.firstDdl, one); two = terminal(withPostgresSharedSchema(f.client(), {}, async transaction => { await transaction.unsafe(ddl); }));
    await reach(f.secondWaiter, two); f.release();
    expect(await one).toEqual({ state: 'rejected', cause: primary }); expect(await two).toEqual({ state: 'fulfilled' });
    const rollback = f.events.findIndex(event => event.owner === 1 && event.kind === 'rollback');
    const successor = f.events.findIndex(event => event.owner === 2 && event.query === ddl);
    expect(rollback).toBeGreaterThanOrEqual(0); expect(successor).toBeGreaterThan(rollback); expect(f.locks.size).toBe(0);
  } finally { f.release(); await one; if (two) await two; }
});
