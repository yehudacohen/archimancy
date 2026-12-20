/** Neutral live control: existing API-owned restricted SQL only, no administrator/grant path. */
import { randomUUID } from 'node:crypto';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { ApplicationOperationCatalogManager, PostgresApplicationOperationCatalogRepository } from '@archimancy/operations';
import type { ApplicationPostgresSql } from '../../../archimancy/src/postgres-runtime-contract.js';
import { applicationProcessStartupBounds, resolveApplicationProcessStartupHostPolicy } from '../../../deployment-alchemy/src/application-process-startup-policy.js';
import type { ApplicationLocalPostgresStartupWaitObservation } from '../../../deployment-alchemy/src/local-postgres-connection.js';
function gate() { let resolve = () => {}; const promise = new Promise<void>(next => { resolve = next; }); return { resolve, promise }; }
function requireFact(value: unknown, code: string): asserts value { if (!value) throw new Error(code); }
export async function runRealCatalogWaitProof(input: {
  readonly client: () => Promise<ApplicationPostgresSql>;
  readonly assertCurrent: () => Promise<void>;
  readonly observe: () => Promise<ApplicationLocalPostgresStartupWaitObservation>;
}) {
  await input.assertCurrent();
  const clients: ApplicationPostgresSql[] = [];
  const release = gate(), entered = gate();
  let held: Promise<unknown> | undefined;
  let poisonedPath = false, poisonedActivityView = false, poisonedLocksView = false;
  const pending: Promise<unknown>[] = [];
  const application = `neutral-catalog-${randomUUID()}`;
  const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application,
    revision: 'r1', digest: `sha256:${'1'.repeat(64)}`, state: 'proposed', operations: [] };
  try {
    // A fixture concurrency cohort, not a production startup or pool limit.
    for (let index = 0; index < 25; index += 1) clients.push(await input.client());
    const holder = clients[0]; requireFact(holder, 'CATALOG_WAIT_HOLDER_MISSING');
    const pids = await Promise.all(clients.map(async client => {
      const rows = await client.unsafe('SELECT pg_backend_pid() AS pid');
      requireFact(Number.isSafeInteger(rows[0]?.pid), 'CATALOG_WAIT_PID_INVALID'); return Number(rows[0]?.pid);
    }));
    requireFact(new Set(pids).size === 25, 'CATALOG_WAIT_CLIENTS_NOT_INDEPENDENT');
    const present = await holder.unsafe("SELECT pg_catalog.to_regclass('public.pg_stat_activity') AS activity, pg_catalog.to_regclass('public.pg_locks') AS locks");
    requireFact(present[0]?.activity === null && present[0]?.locks === null, 'CATALOG_WAIT_FOREIGN_LOOKALIKE_PRESENT');
    const defaults = await holder.unsafe(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_db_role_setting r,
      pg_catalog.unnest(r.setconfig) setting WHERE r.setrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
      AND setting LIKE 'search_path=%') AS configured`);
    requireFact(defaults[0]?.configured === false, 'CATALOG_WAIT_EXISTING_ROLE_PATH_REFUSED');
    // Only this disposable API-owned role/database: fail if any lookalike exists.
    // PostgreSQL permits an ordinary role to change its own session defaults.
    await holder.unsafe(`CREATE VIEW public.pg_stat_activity AS SELECT 1::integer AS pid,
      pg_catalog.now() AS backend_start, 'private-fixture'::text AS state, 'private-fixture'::text AS wait_event_type,
      'private-fixture'::text AS wait_event, current_database()::name AS datname, current_user::name AS usename`); poisonedActivityView = true;
    await holder.unsafe("CREATE VIEW public.pg_locks AS SELECT 1::integer AS pid, 'private-fixture'::text AS locktype, 'private-fixture'::text AS mode, false AS granted");
    poisonedLocksView = true;
    await holder.unsafe('ALTER ROLE archimancy_runtime SET search_path TO public, pg_catalog'); poisonedPath = true;
    held = holder.begin(async tx => {
      await tx.unsafe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))', [`archimancy.catalog:${application}`]);
      entered.resolve(); await release.promise;
    }).then(() => undefined, cause => { entered.resolve(); return cause; });
    await entered.promise;
    const points = new Map<number, string>();
    const repositories = clients.slice(1).map((client, index) =>
      new PostgresApplicationOperationCatalogRepository(client, point => { points.set(index, point); }));
    for (const repository of repositories) pending.push(repository.transaction(application, () =>
      new ApplicationOperationCatalogManager(repository).stage(catalog)).then(value => ({ value }), cause => ({ cause })));
    // Observe the real SQL lock wait, not just the JS point set before await.
    let snapshot: ApplicationLocalPostgresStartupWaitObservation | undefined;
    const deadline = Date.now() + 10_000;
    for (;;) {
      snapshot = await input.observe();
      const waiting = snapshot.activity?.filter(row => pids.slice(1).includes(row.pid)
        && row.waitEventType === 'Lock' && row.waitEvent === 'advisory') ?? [];
      if (waiting.length === 24) break;
      requireFact(Date.now() < deadline, 'CATALOG_WAIT_RESTRICTED_SNAPSHOT_NOT_OBSERVED');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    requireFact([...points.values()].length === 24 && [...points.values()].every(point => point === 'advisory-lock'),
      'CATALOG_WAIT_FRONTIER_NOT_LOCK');
    requireFact(snapshot.locks?.filter(row => pids.slice(1).includes(row.pid)
      && row.lockType === 'advisory' && !row.granted).length === 24, 'CATALOG_WAIT_LOCK_ROWS_MISSING');
    const blockedSnapshot = snapshot;
    release.resolve(); requireFact(await held === undefined, 'CATALOG_WAIT_HOLDER_FAILED');
    for (const outcome of await Promise.all(pending)) {
      if (outcome && typeof outcome === 'object' && Object.hasOwn(outcome, 'cause')) throw Object.getOwnPropertyDescriptor(outcome, 'cause')?.value;
    }
    requireFact([...points.values()].every(point => point === 'complete'), 'CATALOG_WAIT_STAGE_DID_NOT_FINISH');
    const rows = await holder.unsafe('SELECT count(*)::integer AS count FROM archimancy_operation_catalogs WHERE application=$1', [application]);
    requireFact(rows[0]?.count === 1, 'CATALOG_WAIT_STAGING_NOT_CONVERGED');
    await input.assertCurrent();
    const seed = new ApplicationOperationCatalogManager(new PostgresApplicationOperationCatalogRepository(holder));
    await seed.activate(application, catalog.revision);
    while (clients.length < 36) clients.push(await input.client());
    let exclusiveTransactions = 0, effects = 0;
    const delayedManagers = clients.slice(1, 36).map(client => {
      const delay = async () => { await new Promise(resolve => setTimeout(resolve, 200)); };
      const delayed: ApplicationPostgresSql = {
        async unsafe(query, parameters) { await delay(); if (/^(INSERT|UPDATE|DELETE)/u.test(query)) effects += 1; return client.unsafe(query, parameters); },
        async begin(work) {
          exclusiveTransactions += 1;
          return client.begin(transaction => work({ ...transaction, async unsafe(query, parameters) {
            await delay(); if (/^(INSERT|UPDATE|DELETE)/u.test(query)) effects += 1; return transaction.unsafe(query, parameters);
          } }));
        }, end: options => client.end(options),
      };
      return new ApplicationOperationCatalogManager(new PostgresApplicationOperationCatalogRepository(delayed));
    });
    const derived = applicationProcessStartupBounds(300, 35, resolveApplicationProcessStartupHostPolicy({
      maximumConcurrentStarts: 4, maximumStartupTimeoutMs: 10_000, maximumQueueWaitMs: 10_000 }));
    const began = performance.now();
    await Promise.all(delayedManagers.map(async manager => {
      requireFact((await manager.stage(catalog)).catalog.state === 'active', 'CATALOG_EQUAL_STAGE_STATE_INVALID');
      requireFact((await manager.activate(application, catalog.revision)).catalog.state === 'active', 'CATALOG_EQUAL_ACTIVATE_STATE_INVALID');
    }));
    const equalElapsedMs = performance.now() - began;
    requireFact(equalElapsedMs < derived.startupTimeoutMs, 'CATALOG_ALREADY_ACTIVE_LATENCY_DEADLINE');
    requireFact(exclusiveTransactions === 0 && effects === 0, 'CATALOG_EQUAL_PREPARATION_EFFECTS');
    await input.assertCurrent();
    const coldApplication = `${application}-cold`;
    const coldCatalog = { ...catalog, application: coldApplication };
    let coldEffects = 0, acquired = 0, maximumWriters = 0, activeWriters = 0, blockingLocks = 0;
    const coldManagers = clients.slice(1, 36).map(client => {
      let inTransaction = false;
      const delayed: ApplicationPostgresSql = {
        async unsafe(query, parameters) {
          requireFact(!inTransaction, 'CATALOG_COLD_POOL_ESCAPE');
          await new Promise(resolve => setTimeout(resolve, 200)); return client.unsafe(query, parameters);
        },
        async begin(work) {
          inTransaction = true; let owns = false;
          try { return await client.begin(transaction => work({ ...transaction, async unsafe(query, parameters) {
            await new Promise(resolve => setTimeout(resolve, 200));
            if (query.includes('pg_advisory_xact_lock')) blockingLocks += 1;
            const rows = await transaction.unsafe(query, parameters);
            if (query.includes('pg_try_advisory_xact_lock') && rows[0]?.acquired === true) {
              owns = true; acquired += 1; activeWriters += 1; maximumWriters = Math.max(maximumWriters, activeWriters);
            }
            if (/^(INSERT|UPDATE|DELETE)/u.test(query)) coldEffects += 1;
            return rows;
          } })); }
          finally { inTransaction = false; if (owns) activeWriters -= 1; }
        }, end: options => client.end(options),
      };
      return new ApplicationOperationCatalogManager(new PostgresApplicationOperationCatalogRepository(delayed));
    });
    const coldBegan = performance.now();
    const coldPending = coldManagers.map(async manager => {
      requireFact((await manager.stage(coldCatalog)).catalog.digest === coldCatalog.digest, 'CATALOG_COLD_STAGE_INVALID');
      requireFact((await manager.activate(coldApplication, coldCatalog.revision)).catalog.state === 'active', 'CATALOG_COLD_ACTIVATE_INVALID');
    });
    pending.push(...coldPending);
    await Promise.all(coldPending);
    const coldElapsedMs = performance.now() - coldBegan;
    requireFact(coldElapsedMs < derived.startupTimeoutMs, 'CATALOG_COLD_LATENCY_DEADLINE');
    requireFact(blockingLocks === 0 && maximumWriters === 1 && coldEffects === 2, 'CATALOG_COLD_SINGLE_WRITER_INVALID');
    const coldRows = await holder.unsafe('SELECT count(*)::integer AS count FROM archimancy_operation_catalogs WHERE application=$1', [coldApplication]);
    requireFact(coldRows[0]?.count === 1, 'CATALOG_COLD_ROWS_INVALID');
    await holder.unsafe('DELETE FROM archimancy_operation_catalogs WHERE application=$1', [coldApplication]);
    await input.assertCurrent();
    return { cold: { concurrentStagers: 35, injectedClientLatencyMs: 200, elapsedMs: coldElapsedMs,
      derivedDeadlineMs: derived.startupTimeoutMs, acquired, maximumWriters, effects: coldEffects, blockingLocks }, equalAlreadyActive: { concurrentStagers: 35, injectedClientLatencyMs: 200,
      elapsedMs: equalElapsedMs, derivedDeadlineMs: derived.startupTimeoutMs, exclusiveTransactions, effects }, concurrentStagers: 24, matchingRestrictedWaiters: 24, matchingAdvisoryWaitLocks: 24,
      maximumConnections: blockedSnapshot.maximumConnections, completed: 24, catalogRows: 1,
      restrictedRoleOnly: true, hostileRoleSearchPathAndViewsIgnored: true, observationIncludesNoQueryText: !JSON.stringify(blockedSnapshot).includes('SELECT ') };
  } finally {
    release.resolve(); await held; await Promise.allSettled(pending);
    if (poisonedPath && clients[0]) await clients[0].unsafe('ALTER ROLE archimancy_runtime RESET search_path');
    if (poisonedLocksView && clients[0]) await clients[0].unsafe('DROP VIEW public.pg_locks');
    if (poisonedActivityView && clients[0]) await clients[0].unsafe('DROP VIEW public.pg_stat_activity');
    if (clients[0]) await clients[0].unsafe('DELETE FROM archimancy_operation_catalogs WHERE application IN ($1,$2)', [application, `${application}-cold`]);
    await Promise.all(clients.map(client => client.end({ timeout: 1 })));
  }
}
