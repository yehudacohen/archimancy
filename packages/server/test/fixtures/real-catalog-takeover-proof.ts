/** Neutral API-owned restricted PostgreSQL proof; opt-in, never an administrator connection. */
import { randomUUID } from 'node:crypto';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { ApplicationOperationCatalogManager, PostgresApplicationOperationCatalogRepository } from '@archimancy/operations';
import type { ApplicationPostgresSql } from '../../../archimancy/src/postgres-runtime-contract.js';
function gate() { let resolve = () => {}; const promise = new Promise<void>(next => { resolve = next; }); return { resolve, promise }; }
function requireFact(value: unknown, code: string): asserts value { if (!value) throw new Error(code); }
export async function runRealCatalogTakeoverProof(input: {
  readonly client: () => Promise<ApplicationPostgresSql>; readonly assertCurrent: () => Promise<void>;
}) {
  await input.assertCurrent();
  const clients: ApplicationPostgresSql[] = [];
  const entered = gate(), abort = gate(), polling = gate();
  let winner: Promise<unknown> | undefined, follower: Promise<unknown> | undefined;
  const application = `neutral-catalog-abort-${randomUUID()}`;
  const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application,
    revision: 'r1', digest: `sha256:${'2'.repeat(64)}`, state: 'proposed', operations: [] };
  const primary = new Error('NEUTRAL_CATALOG_WINNER_ABORT');
  let followerOpen = false, busyAttempts = 0;
  try {
    for (let index = 0; index < 3; index += 1) clients.push(await input.client());
    const first = clients[0], second = clients[1], control = clients[2];
    requireFact(first && second && control, 'CATALOG_TAKEOVER_CLIENT_MISSING');
    const leader = new PostgresApplicationOperationCatalogRepository(first);
    const wrapped: ApplicationPostgresSql = {
      unsafe: (query, parameters) => { requireFact(!followerOpen, 'CATALOG_TAKEOVER_POOL_ESCAPE'); return second.unsafe(query, parameters); },
      async begin(work) {
        followerOpen = true;
        try { return await second.begin(transaction => work({ ...transaction, async unsafe(query, parameters) {
          const rows = await transaction.unsafe(query, parameters);
          if (query.includes('pg_try_advisory_xact_lock') && rows[0]?.acquired === false) busyAttempts += 1;
          return rows;
        } })); } finally { followerOpen = false; }
      }, end: options => second.end(options),
    };
    const contender = new PostgresApplicationOperationCatalogRepository(wrapped, point => {
      if (point === 'preparation-poll' && busyAttempts > 0 && !followerOpen) polling.resolve();
    });
    winner = leader.preparationTransaction(application, async () => undefined, async () => {
      await new ApplicationOperationCatalogManager(leader).stage(catalog);
      entered.resolve(); await abort.promise; throw primary;
    }).then(value => ({ value }), cause => ({ cause }));
    await Promise.race([entered.promise, winner.then(outcome => {
      if (outcome && typeof outcome === 'object' && Object.hasOwn(outcome, 'cause')) throw Reflect.get(outcome, 'cause');
      throw new Error('CATALOG_TAKEOVER_WINNER_COMPLETED_EARLY');
    })]);
    follower = new ApplicationOperationCatalogManager(contender).stage(catalog).then(value => ({ value }), cause => ({ cause }));
    await Promise.race([polling.promise, follower.then(outcome => {
      if (outcome && typeof outcome === 'object' && Object.hasOwn(outcome, 'cause')) throw Reflect.get(outcome, 'cause');
      throw new Error('CATALOG_TAKEOVER_FOLLOWER_COMPLETED_EARLY');
    })]);
    const before = await control.unsafe('SELECT count(*)::integer AS count FROM archimancy_operation_catalogs WHERE application=$1', [application]);
    requireFact(before[0]?.count === 0, 'CATALOG_TAKEOVER_UNCOMMITTED_ROW_VISIBLE');
    requireFact(!followerOpen && busyAttempts > 0, 'CATALOG_TAKEOVER_FOLLOWER_HOLDS_TRANSACTION');
    abort.resolve(); const failure = await winner;
    requireFact(failure && typeof failure === 'object' && Reflect.get(failure, 'cause') === primary, 'CATALOG_TAKEOVER_PRIMARY_CHANGED');
    const outcome = await follower;
    if (outcome && typeof outcome === 'object' && Object.hasOwn(outcome, 'cause')) throw Reflect.get(outcome, 'cause');
    const manager = new ApplicationOperationCatalogManager(contender);
    requireFact((await manager.activate(application, catalog.revision)).catalog.state === 'active', 'CATALOG_TAKEOVER_ACTIVATION_INVALID');
    const after = await control.unsafe('SELECT count(*)::integer AS count FROM archimancy_operation_catalogs WHERE application=$1', [application]);
    requireFact(after[0]?.count === 1, 'CATALOG_TAKEOVER_ROWS_INVALID');
    await input.assertCurrent();
    return { winnerAborted: true, exactPrimaryPreserved: true, busyAttempts,
      uncommittedRowsVisible: 0, finalRows: 1, finalState: 'active', restrictedRoleOnly: true };
  } finally {
    abort.resolve(); await Promise.allSettled([winner, follower]);
    if (clients[2]) await clients[2].unsafe('DELETE FROM archimancy_operation_catalogs WHERE application=$1', [application]);
    await Promise.all(clients.map(client => client.end({ timeout: 1 })));
  }
}
