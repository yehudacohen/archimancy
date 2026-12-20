import { expect, it, vi, afterEach } from 'vitest';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { ApplicationOperationCatalogManager, PostgresApplicationOperationCatalogRepository } from '../src/index.js';
import type { ApplicationAuthorityPostgresSql, ApplicationAuthorityPostgresTransaction } from '../src/postgres.js';
const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-cold-catalog', revision: 'r1', digest: `sha256:${'1'.repeat(64)}`, state: 'proposed', operations: [] };
afterEach(() => vi.useRealTimers());

it('polls outside transactions, has one cold writer, and never queues an exclusive advisory wait', async () => {
  let locked = false, writes = 0, maximumWriters = 0, activeWriters = 0;
  let documents: ApplicationOperationCatalog[] = [];
  const clients = Array.from({ length: 35 }, () => {
    let inTransaction = false;
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe(query) {
        expect(inTransaction).toBe(false);
        expect(query.includes('SELECT document') || query.includes('SELECT revision, state, digest')).toBe(true);
        return documents.map(document => ({ document }));
      },
      async begin(work) {
        inTransaction = true; let owns = false; let staged = documents;
        const tx: ApplicationAuthorityPostgresTransaction = { async unsafe(query, parameters = []) {
          await new Promise(resolve => setTimeout(resolve, 2));
          if (query.includes('pg_try_advisory_xact_lock')) {
            expect(parameters).toEqual([`archimancy.catalog.prepare:${catalog.application}`]);
            if (locked) return [{ acquired: false }];
            owns = true; locked = true; activeWriters += 1; maximumWriters = Math.max(maximumWriters, activeWriters);
            return [{ acquired: true }];
          }
          if (query.includes('pg_advisory_xact_lock')) {
            if (!owns) throw new Error('FOLLOWER_MUST_NOT_QUEUE_BLOCKING_LOCK');
            expect(parameters).toEqual([`archimancy.catalog:${catalog.application}`]);
            return [];
          }
          if (query.includes("set_config('lock_timeout', '0', true)")) {
            expect(owns).toBe(true);
            return [{ lock_timeout: '0' }];
          }
          expect(owns).toBe(true);
          if (query.includes('SELECT document') || query.includes('SELECT revision, state, digest')) return staged.map(document => ({ document }));
          if (query.startsWith('INSERT INTO archimancy_operation_catalogs')) {
            const document = JSON.parse(String(parameters[4])); staged = [document]; writes += 1; return [];
          }
          throw new Error('UNEXPECTED_QUERY');
        } };
        try { const result = await work(tx); if (owns) documents = staged; return result; }
        finally { inTransaction = false; if (owns) { locked = false; activeWriters -= 1; } }
      },
    };
    return new ApplicationOperationCatalogManager(new PostgresApplicationOperationCatalogRepository(sql));
  });
  await Promise.all(clients.map(async manager => {
    expect((await manager.stage(catalog)).catalog.digest).toBe(catalog.digest);
    expect((await manager.activate(catalog.application, catalog.revision)).catalog.state).toBe('active');
  }));
  expect(writes).toBe(2); expect(maximumWriters).toBe(1); expect(locked).toBe(false);
  expect(documents).toHaveLength(1); expect(documents[0]?.state).toBe('active');
});

it('bounds follower polling without running writes and keeps SQL failures unchanged', async () => {
  vi.useFakeTimers(); const work = vi.fn(async () => 'must-not-run'); let open = false;
  const sql: ApplicationAuthorityPostgresSql = {
    unsafe: async () => [], async begin(callback) {
      open = true; try { return await callback({ unsafe: async () => [{ acquired: false }] }); } finally { open = false; }
    },
  };
  const repository = new PostgresApplicationOperationCatalogRepository(sql);
  const pending = repository.preparationTransaction('neutral', async () => { expect(open).toBe(false); return undefined; }, work);
  const assertion = expect(pending).rejects.toThrow('APPLICATION_CATALOG_PREPARATION_TIMEOUT');
  await vi.advanceTimersByTimeAsync(90000); await assertion; expect(work).not.toHaveBeenCalled(); expect(open).toBe(false);
  const failure = new Error('NEUTRAL_SQL_FAILURE');
  const failed = new PostgresApplicationOperationCatalogRepository({ unsafe: async () => [], begin: async () => { throw failure; } });
  await expect(failed.preparationTransaction('neutral', async () => undefined, work)).rejects.toBe(failure);
});


it('uses the same pg_catalog-qualified lock in every catalog entry: exclusive to write, shared to bind', async () => {
  const queries: string[] = []; const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query) { queries.push(query); return []; }, async begin(work) { return work(sql); },
  };
  const repository = new PostgresApplicationOperationCatalogRepository(sql);
  await repository.transaction('neutral', async () => {});
  await repository.withinTransaction('neutral', sql, async () => {});
  await repository.put({ ...catalog, application: 'neutral', state: 'staged' });
  const exclusive = 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))';
  expect(queries.filter(query => query.includes('advisory_xact_lock'))).toEqual([exclusive,
    'SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))', exclusive]);
});


it('a follower takes over an aborted cold winner without seeing its uncommitted row', async () => {
  let release!: () => void, entered!: () => void, polling!: () => void;
  const abortGate = new Promise<void>(resolve => { release = resolve; });
  const winnerEntered = new Promise<void>(resolve => { entered = resolve; });
  const followerPolling = new Promise<void>(resolve => { polling = resolve; });
  let locked = false, documents: ApplicationOperationCatalog[] = [], busyAttempts = 0;
  const client = () => {
    let open = false;
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe(query) { expect(open).toBe(false); expect(query.includes('SELECT document') || query.includes('SELECT revision, state, digest')).toBe(true); return documents.map(document => ({ document })); },
      async begin(work) {
        open = true; let owns = false, staged = documents;
        const tx: ApplicationAuthorityPostgresTransaction = { async unsafe(query, parameters = []) {
          if (query.includes('pg_try_advisory_xact_lock')) {
            if (locked) { busyAttempts += 1; return [{ acquired: false }]; }
            locked = true; owns = true; return [{ acquired: true }];
          }
          if (query.includes('pg_advisory_xact_lock') || query.includes("set_config('lock_timeout', '0', true)")) {
            expect(owns).toBe(true);
            return [];
          }
          expect(owns).toBe(true);
          if (query.includes('SELECT document') || query.includes('SELECT revision, state, digest')) return staged.map(document => ({ document }));
          if (query.startsWith('INSERT')) { staged = [JSON.parse(String(parameters[4]))]; return []; }
          throw new Error('UNEXPECTED_TAKEOVER_QUERY');
        } };
        try { const value = await work(tx); if (owns) documents = staged; return value; }
        finally { open = false; if (owns) locked = false; }
      },
    };
    return { sql, open: () => open };
  };
  const first = client(), second = client();
  const winner = new PostgresApplicationOperationCatalogRepository(first.sql);
  const follower = new PostgresApplicationOperationCatalogRepository(second.sql, point => {
    if (point === 'preparation-poll' && busyAttempts > 0) { expect(second.open()).toBe(false); polling(); }
  });
  const primary = new Error('NEUTRAL_WINNER_ABORT');
  const failing = winner.preparationTransaction(catalog.application, async () => undefined, async () => {
    await new ApplicationOperationCatalogManager(winner).stage(catalog); entered(); await abortGate; throw primary;
  });
  const failureAssertion = expect(failing).rejects.toBe(primary);
  await winnerEntered;
  const staged = new ApplicationOperationCatalogManager(follower).stage(catalog);
  try {
    await followerPolling; expect(documents).toEqual([]); expect(locked).toBe(true);
    release(); await failureAssertion;
    expect((await staged).catalog.state).toBe('staged');
    expect(documents).toHaveLength(1); expect(documents[0]?.digest).toBe(catalog.digest); expect(locked).toBe(false);
  } finally { release(); await Promise.allSettled([failing, staged]); }
});
