// typecast-file-boundary: PGlite implements the production PostgreSQL client contract; test-only faults wrap that typed boundary.
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ApplicationPaymentProvider,
  BILLING_EXACT_MIGRATION_ID,
  BILLING_EXACT_MIGRATION_VERSION,
  BILLING_OBSERVATION_SCOPE,
  type BillingExactDurableStore,
  type BillingPostgresClient,
  type BillingSubscriptionEffectObservationAuthorization,
  type BillingSubscriptionTarget,
  createBillingExactCoordinator,
  createBillingPostgresExactStore,
  migrateBillingRetainedRows,
} from '../src/index.js';

const databases: PGlite[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(database => database.close())));

describe('production PostgreSQL exact Billing aggregate', () => {
  for (const operation of ['change', 'cancel'] as const) {
    it(`uses one rollback-safe production transaction for ${operation} claim and receipt`, async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, `rollback-${operation}`);
      const durable = createBillingPostgresExactStore(postgresClient(database));
      const faulted: BillingExactDurableStore = {
        ...durable,
        atomic(subscriptionId, handler) {
          return durable.atomic(subscriptionId, async transaction => {
            await handler(transaction);
            throw new Error('fault after durable writes');
          });
        },
      };
      let submissions = 0;
      const coordinator = createBillingExactCoordinator({
        store: faulted,
        payments: provider({ dispatch: async () => { submissions += 1; return applied(target); } }),
      });
      await expect(invoke(coordinator, operation, target)).rejects.toThrow(/fault after/);
      expect(submissions).toBe(0);
      expect((await durable.getSubscription(target.subscriptionId))?.value.effectClaimId).toBeNull();
      expect((await database.query('SELECT id FROM archimancy_billing_subscription_effects')).rows).toEqual([]);
    });

    it(`coordinates independent ${operation} workers and replacement through production exports`, async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, `workers-${operation}`);
      const storeA = createBillingPostgresExactStore(postgresClient(database));
      const storeB = createBillingPostgresExactStore(postgresClient(database));
      let releaseProvider!: () => void;
      const providerGate = new Promise<void>(resolve => { releaseProvider = resolve; });
      let submissions = 0;
      const payments = provider({ dispatch: async () => { submissions += 1; await providerGate; return applied(target); } });
      const workerA = createBillingExactCoordinator({ store: storeA, payments, owner: () => 'worker-a' });
      const workerB = createBillingExactCoordinator({ store: storeB, payments, owner: () => 'worker-b' });
      const first = invoke(workerA, operation, target);
      await waitForClaim(storeB, target.subscriptionId);
      await expect(workerB.replaceFromProvider(webhook(target, '2026-09-14T00:00:00.000Z'))).rejects.toThrow(/active exact effect claim/);
      await expect(invoke(workerB, operation, target)).resolves.toMatchObject({ state: 'pending' });
      const conflicting = operation === 'change'
        ? workerB.change({ intentId: intentId(operation, target), expectedRevision: '1', target, plan: 'enterprise', timing: 'immediate' })
        : workerB.cancel({ intentId: intentId(operation, target), expectedRevision: '1', target, timing: 'periodEnd' });
      await expect(conflicting).rejects.toThrow(/identity conflicts/);
      expect(submissions).toBe(1);
      releaseProvider();
      await expect(first).resolves.toMatchObject({ state: 'applied' });
      await expect(invoke(workerB, operation, target)).resolves.toMatchObject({ state: 'applied' });
      expect(submissions).toBe(1);
      expect((await storeA.getSubscription(target.subscriptionId))?.value).toMatchObject({
        providerSubscriptionId: target.providerSubscriptionId, generation: target.generation, effectClaimId: null,
      });
      const receipts = await database.query<{ state: string; claim_owner: string; claim_epoch: number }>('SELECT state, claim_owner, claim_epoch FROM archimancy_billing_subscription_effects');
      expect(receipts.rows).toEqual([{ state: 'applied', claim_owner: 'worker-a', claim_epoch: 1 }]);
    });

    it(`treats an unstructured ${operation} throw as unknown and recovers without replay`, async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, `throw-${operation}`);
      const storeA = createBillingPostgresExactStore(postgresClient(database));
      const storeB = createBillingPostgresExactStore(postgresClient(database));
      let submissions = 0;
      let observedApplied = false;
      const payments = provider({
        dispatch: async () => { submissions += 1; throw new Error('connection lost after provider acceptance'); },
        observe: async () => observedApplied ? { state: 'applied', providerReference: target.providerSubscriptionId, effectiveAt: '2026-09-13T00:00:00.000Z' } : { state: 'unknown' },
      });
      const workerA = createBillingExactCoordinator({ store: storeA, payments, now: () => new Date('2026-09-13T00:00:00.000Z'), owner: () => 'worker-a' });
      await expect(invoke(workerA, operation, target)).resolves.toMatchObject({ state: 'unknown', dispatchState: 'dispatch_started' });
      expect(submissions).toBe(1);
      observedApplied = true;
      const workerB = createBillingExactCoordinator({ store: storeB, payments, now: () => new Date('2026-09-13T00:10:00.000Z'), owner: () => 'worker-b' });
      await expect(invoke(workerB, operation, target)).resolves.toMatchObject({ state: 'applied' });
      expect(submissions).toBe(1);
      expect((await storeA.getSubscription(target.subscriptionId))?.value.effectClaimId).toBeNull();
      expect((await storeA.getEffect((await invoke(workerB, operation, target)).effectId))?.value).toMatchObject({ claimOwner: 'worker-b', claimEpoch: 2, state: 'applied' });
      expect(submissions).toBe(1);
    });

    it(`keeps ${operation} successor fencing when a predecessor finishes after takeover`, async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, `predecessor-${operation}`);
      const storeA = createBillingPostgresExactStore(postgresClient(database));
      const storeB = createBillingPostgresExactStore(postgresClient(database));
      let releaseProvider!: () => void;
      const gate = new Promise<void>(resolve => { releaseProvider = resolve; });
      let observedApplied = false;
      let submissions = 0;
      const payments = provider({
        dispatch: async () => { submissions += 1; await gate; return applied(target); },
        observe: async () => observedApplied ? { state: 'applied', providerReference: target.providerSubscriptionId, effectiveAt: '2026-09-13T00:00:00.000Z' } : { state: 'unknown' },
      });
      const predecessor = createBillingExactCoordinator({ store: storeA, payments, now: () => new Date('2026-09-13T00:00:00.000Z'), owner: () => 'worker-a' });
      const first = invoke(predecessor, operation, target);
      await waitForClaim(storeB, target.subscriptionId);
      const successor = createBillingExactCoordinator({ store: storeB, payments, now: () => new Date('2026-09-13T00:10:00.000Z'), owner: () => 'worker-b' });
      await expect(invoke(successor, operation, target)).resolves.toMatchObject({ state: 'pending' });
      expect((await storeA.getSubscription(target.subscriptionId))?.value).toMatchObject({ effectClaimOwner: 'worker-b', effectClaimEpoch: 2 });
      releaseProvider();
      await expect(first).resolves.toMatchObject({ state: 'pending' });
      expect((await storeA.getSubscription(target.subscriptionId))?.value).toMatchObject({ effectClaimOwner: 'worker-b', effectClaimEpoch: 2 });
      observedApplied = true;
      const recovery = createBillingExactCoordinator({ store: storeB, payments, now: () => new Date('2026-09-13T00:20:00.000Z'), owner: () => 'worker-c' });
      await expect(invoke(recovery, operation, target)).resolves.toMatchObject({ state: 'applied' });
      expect((await storeA.getSubscription(target.subscriptionId))?.value.effectClaimId).toBeNull();
      expect(submissions).toBe(1);
    });

    // This case migrates 10,005 PostgreSQL rows and runs on the shared test host.
    it(`defers ${operation} live claims, resolves unknown without replay, and resumes retained migration`, { timeout: 30_000 }, async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, `resolution-${operation}`);
      const storeA = createBillingPostgresExactStore(postgresClient(database));
      const storeB = createBillingPostgresExactStore(postgresClient(database));
      let submissions = 0;
      const payments = provider({ dispatch: async () => { submissions += 1; throw new Error('unknown acceptance'); } });
      const workerA = createBillingExactCoordinator({ store: storeA, payments, owner: () => 'worker-a' });
      const unknown = await invoke(workerA, operation, target);
      expect(unknown.state).toBe('unknown');
      await database.query("UPDATE archimancy_billing_migration_checkpoints SET phase = 'subscriptions', subscription_cursor = NULL, effect_cursor = NULL, completed_at = NULL WHERE id = $1", [BILLING_EXACT_MIGRATION_ID]);
      await database.query(`INSERT INTO archimancy_subscriptions
        (id, principal_scope, plan_id, provider, provider_customer_id, provider_subscription_id, status, period_start, period_end, provider_occurred_at, generation, revision)
        SELECT 'retained-' || lpad(value::text, 6, '0'), 'tenant-' || value::text, 'legacy', 'test', 'customer-' || value::text,
          'provider-' || value::text, 'active', '2026-01-01', '2027-01-01', '2026-01-01', '', '1'
        FROM generate_series(1, 10005) value`);
      const paused = await migrateBillingRetainedRows({ store: storeB, pageSize: 997 });
      expect(paused).toMatchObject({ deferred: 1, complete: false });
      expect(paused.pages).toBeGreaterThan(10);
      expect((await storeB.getSubscription(target.subscriptionId))?.value.effectClaimId).toBe(unknown.effectId);
      const authority = authorization(target, unknown.effectId);
      await seedAuthorization(database, authority);
      const resolver = createBillingExactCoordinator({ store: storeB, payments, owner: () => 'worker-b' });
      await expect(resolver.resolveUnknown({ effectId: unknown.effectId, target, reauthorization: { ...authority, signature: 'forged' }, reason: 'forged resolution' })).rejects.toThrow(/signature is stale or mismatched/);
      expect((await storeA.getSubscription(target.subscriptionId))?.value.effectClaimId).toBe(unknown.effectId);
      await expect(resolver.resolveUnknown({ effectId: unknown.effectId, target, reauthorization: authority, reason: 'provider observation is unsupported; operator forbids replay' })).resolves.toMatchObject({
        state: 'unknown', resolution: 'authorized_no_replay', resolvedAuthorityId: authority.authorityId,
      });
      const migrated = await migrateBillingRetainedRows({ store: storeB, pageSize: 997 });
      expect(migrated.complete).toBe(true);
      expect(paused.pages + migrated.pages).toBeGreaterThan(10);
      await expect(migrateBillingRetainedRows({ store: storeA, pageSize: 997 })).resolves.toMatchObject({ pages: 0, complete: true });
      const unmigrated = await database.query<{ count: number }>("SELECT count(*)::integer AS count FROM archimancy_subscriptions WHERE id LIKE 'retained-%' AND migration_version IS DISTINCT FROM $1", [BILLING_EXACT_MIGRATION_VERSION]);
      expect(unmigrated.rows[0]?.count).toBe(0);
      await expect(invoke(resolver, operation, target)).resolves.toMatchObject({ state: 'unknown', resolution: 'authorized_no_replay' });
      expect(submissions).toBe(1);
      await expect(resolver.replaceFromProvider(webhook(target, '2026-09-14T00:00:00.000Z'))).resolves.toBe('updated');
      expect((await storeA.getEffect(unknown.effectId))?.value).toMatchObject({ state: 'unknown', resolution: 'authorized_no_replay', resolvedAuthorityId: authority.authorityId });
    });
  }
});

async function billingDatabase(): Promise<PGlite> {
  const database = new PGlite();
  databases.push(database);
  await database.exec(`
    CREATE TABLE archimancy_subscriptions (
      id text PRIMARY KEY, principal_scope text NOT NULL UNIQUE, plan_id text NOT NULL, provider text NOT NULL,
      provider_customer_id text NOT NULL, provider_subscription_id text NOT NULL, status text NOT NULL,
      period_start timestamptz NOT NULL, period_end timestamptz NOT NULL, provider_occurred_at timestamptz NOT NULL,
      generation text NOT NULL DEFAULT '1', migration_version text, effect_claim_id text, effect_claim_state text,
      effect_claim_owner text, effect_claim_epoch bigint NOT NULL DEFAULT 0, effect_claim_lease_expires_at timestamptz,
      revision text NOT NULL DEFAULT '1'
    );
    CREATE TABLE archimancy_billing_subscription_effects (
      id text PRIMARY KEY, intent_id text UNIQUE, expected_revision text, identity_version text NOT NULL DEFAULT 'intent-v1',
      subscription_id text NOT NULL, principal_scope text NOT NULL, provider text NOT NULL,
      provider_subscription_id text NOT NULL, generation text NOT NULL, operation text NOT NULL, payload_digest text NOT NULL,
      payload jsonb, migration_version text, claim_owner text, claim_epoch bigint NOT NULL DEFAULT 0,
      claim_lease_expires_at timestamptz, state text NOT NULL DEFAULT 'pending', dispatch_state text NOT NULL DEFAULT 'reserved',
      dispatch_started_at timestamptz, provider_outcome_at timestamptz, provider_reference text, effective_at timestamptz,
      error text, resolution text, resolved_at timestamptz, resolved_authority_id text, revision text NOT NULL DEFAULT '1'
    );
    CREATE TABLE archimancy_billing_migration_checkpoints (
      id text PRIMARY KEY, required_version text NOT NULL, phase text NOT NULL, subscription_cursor text, effect_cursor text,
      completed_at timestamptz, revision text NOT NULL DEFAULT '1'
    );
    CREATE TABLE archimancy_billing_observation_authorizations (
      id text PRIMARY KEY, principal_id text NOT NULL, principal_scope text NOT NULL, scope text NOT NULL,
      authorization_version text NOT NULL, signature text NOT NULL, expires_at timestamptz NOT NULL, effect_id text NOT NULL,
      subscription_id text NOT NULL, provider text NOT NULL, provider_subscription_id text NOT NULL, generation text NOT NULL,
      active boolean NOT NULL DEFAULT true, revision text NOT NULL DEFAULT '1'
    );
  `);
  return database;
}

function postgresClient(database: PGlite): BillingPostgresClient {
  const query = <TRow extends Record<string, unknown>>(statement: string, parameters?: readonly unknown[]) =>
    database.query<TRow>(statement, parameters ? [...parameters] : undefined);
  return {
    query,
    transaction: handler => database.transaction(transaction => handler({
      query: <TRow extends Record<string, unknown>>(statement: string, parameters?: readonly unknown[]) =>
        transaction.query<TRow>(statement, parameters ? [...parameters] : undefined),
    })),
  };
}

async function seedReadyTarget(database: PGlite, suffix: string): Promise<BillingSubscriptionTarget> {
  const target = { subscriptionId: `sub-${suffix}`, principalScope: `tenant-${suffix}`, provider: 'test', providerSubscriptionId: `provider-${suffix}`, generation: '7' };
  await database.query(`INSERT INTO archimancy_subscriptions
    (id, principal_scope, plan_id, provider, provider_customer_id, provider_subscription_id, status, period_start, period_end, provider_occurred_at, generation, migration_version)
    VALUES ($1, $2, 'starter', $3, $4, $5, 'active', '2026-01-01', '2027-01-01', '2026-01-01', $6, $7)`,
  [target.subscriptionId, target.principalScope, target.provider, `customer-${suffix}`, target.providerSubscriptionId, target.generation, BILLING_EXACT_MIGRATION_VERSION]);
  await database.query(`INSERT INTO archimancy_billing_migration_checkpoints (id, required_version, phase, completed_at)
    VALUES ($1, $2, 'complete', '2026-09-13')`, [BILLING_EXACT_MIGRATION_ID, BILLING_EXACT_MIGRATION_VERSION]);
  return target;
}

function provider(options: { dispatch: () => Promise<unknown>; observe?: () => Promise<unknown> }): ApplicationPaymentProvider {
  const changeDispatch = options.dispatch as NonNullable<ApplicationPaymentProvider['dispatchSubscriptionChange']>;
  const cancellationDispatch = options.dispatch as NonNullable<ApplicationPaymentProvider['dispatchSubscriptionCancellation']>;
  const observe = options.observe as NonNullable<ApplicationPaymentProvider['observeSubscriptionChange']> | undefined;
  return {
    provider: 'test', kind: 'test', mode: 'simulated',
    capabilities: { checkout: true, portal: true, subscriptionChanges: true, scheduledChanges: true, meteredUsage: false },
    async startCheckout() { throw new Error('unused'); }, async openPortal() { throw new Error('unused'); },
    dispatchSubscriptionChange: changeDispatch, dispatchSubscriptionCancellation: cancellationDispatch,
    ...(observe ? { observeSubscriptionChange: observe, observeSubscriptionCancellation: observe } : {}),
  };
}

function applied(target: BillingSubscriptionTarget) {
  return { providerCallEntered: true as const, outcome: 'applied' as const, result: { provider: target.provider, providerSubscriptionId: target.providerSubscriptionId, state: 'applied' as const, effectiveAt: '2026-09-13T00:00:00.000Z' } };
}

function invoke(coordinator: ReturnType<typeof createBillingExactCoordinator>, operation: 'change' | 'cancel', target: BillingSubscriptionTarget) {
  const exact = { intentId: intentId(operation, target), expectedRevision: '1', target };
  return operation === 'change' ? coordinator.change({ ...exact, plan: 'pro', timing: 'immediate' }) : coordinator.cancel({ ...exact, timing: 'immediate' });
}

function intentId(operation: 'change' | 'cancel', target: BillingSubscriptionTarget): string {
  return `intent-${operation}-${target.subscriptionId}`;
}

async function waitForClaim(store: ReturnType<typeof createBillingPostgresExactStore>, subscriptionId: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await store.getSubscription(subscriptionId))?.value.effectClaimId) return;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  throw new Error('claim was not durably visible');
}

function authorization(target: BillingSubscriptionTarget, effectId: string): BillingSubscriptionEffectObservationAuthorization {
  return { authorityId: `authority-${effectId}`, principalId: 'operator-1', principalScope: target.principalScope, scope: BILLING_OBSERVATION_SCOPE, authorizationVersion: '1', expiresAt: '2099-01-01T00:00:00.000Z', signature: 'signed', effectId, target };
}

async function seedAuthorization(database: PGlite, value: BillingSubscriptionEffectObservationAuthorization): Promise<void> {
  await database.query(`INSERT INTO archimancy_billing_observation_authorizations
    (id, principal_id, principal_scope, scope, authorization_version, signature, expires_at, effect_id, subscription_id, provider, provider_subscription_id, generation)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [value.authorityId, value.principalId, value.principalScope, value.scope, value.authorizationVersion, value.signature, value.expiresAt, value.effectId, value.target.subscriptionId, value.target.provider, value.target.providerSubscriptionId, value.target.generation]);
}

function webhook(target: BillingSubscriptionTarget, occurredAt: string) {
  return { provider: target.provider, id: `event-${occurredAt}`, customerId: 'customer-new', subscriptionId: target.subscriptionId, principalScope: target.principalScope, plan: 'pro', status: 'active' as const, occurredAt, periodStart: '2026-09-14T00:00:00.000Z', periodEnd: '2027-09-14T00:00:00.000Z', rawType: 'subscription.updated' };
}
