// typecast-file-boundary: PGlite implements the production PostgreSQL adapter and controlled providers expose typed effect ledgers.
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ApplicationPaymentProvider,
  BILLING_EXACT_INTENT_IDENTITY_VERSION,
  BILLING_EXACT_MIGRATION_ID,
  BILLING_EXACT_MIGRATION_VERSION,
  BILLING_OBSERVATION_SCOPE,
  BILLING_RETAINED_EFFECT_IDENTITY_VERSION,
  type BillingPostgresClient,
  type BillingSubscriptionEffectObservationAuthorization,
  type BillingSubscriptionTarget,
  createBillingExactCoordinator,
  createBillingPostgresExactStore,
  migrateBillingRetainedRows,
} from '../src/index.js';

const databases: PGlite[] = [];
afterEach(async () => Promise.all(databases.splice(0).map(database => database.close())));

type CampaignState = 'PASS' | 'FAIL' | 'BLOCKED';
interface CampaignResult {
  readonly name: string;
  readonly state: CampaignState;
  readonly error?: string;
}

function campaign() {
  const results: CampaignResult[] = [];
  return {
    results,
    async run(name: string, dependencies: readonly string[], execute: () => Promise<void>) {
      if (dependencies.some(dependency => results.find(result => result.name === dependency)?.state !== 'PASS')) {
        results.push({ name, state: 'BLOCKED' });
        return;
      }
      try {
        await execute();
        results.push({ name, state: 'PASS' });
      } catch (error) {
        results.push({ name, state: 'FAIL', error: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}

describe('durable recurring Billing intent campaign', () => {
  it('projects a fresh same-second cancellation and fences a stale snapshot at the subscription revision', async () => {
    const database = await billingDatabase();
    const target = await seedReadyTarget(database, 'refreshed');
    const store = createBillingPostgresExactStore(postgresClient(database));
    const coordinator = createBillingExactCoordinator({ store, payments: controlledProvider(target).provider });
    const active = providerEvent(target, 'paid', 'active', '2026-09-13T00:01:00.000Z');
    await expect(coordinator.replaceFromProvider(active)).resolves.toBe('updated');
    const paidRevision = await subscriptionRevision(database, target.subscriptionId);
    const cancelled = { ...active, id: 'event-cancelled', status: 'cancelled' as const, cancelAtPeriodEnd: false };
    await expect(coordinator.replaceFromProvider(cancelled, paidRevision)).resolves.toBe('updated');
    await expect(coordinator.replaceFromProvider(active, paidRevision)).rejects.toThrow('expected revision is stale');
    expect((await store.getSubscription(target.subscriptionId))?.value).toMatchObject({ planId: 'paid', status: 'cancelled' });
    const finalRevision = await subscriptionRevision(database, target.subscriptionId);
    await expect(coordinator.replaceFromProvider({ ...cancelled, id: 'event-reordered' }, finalRevision)).resolves.toBe('stale');
    expect(await subscriptionRevision(database, target.subscriptionId)).toBe(finalRevision);
    const repurchase = { ...active, id: 'event-repurchase', subscriptionId: 'subscription-repurchase' };
    await expect(coordinator.replaceFromProvider(repurchase, finalRevision, target.subscriptionId)).resolves.toBe('updated');
    const repurchasedRevision = await subscriptionRevision(database, target.subscriptionId);
    await expect(coordinator.replaceFromProvider(cancelled, repurchasedRevision, target.subscriptionId)).resolves.toBe('stale');
    expect((await store.getSubscription(target.subscriptionId))?.value).toMatchObject({
      providerSubscriptionId: repurchase.subscriptionId, generation: '8', status: 'active',
    });
  });

  it('executes A to B to A across revisions and restart without collapsing the final intent', async () => {
    const run = campaign();
    await run.run('recurring plan sequence', [], async () => {
      const database = await billingDatabase();
      const target = await seedReadyTarget(database, 'recurring');
      const controlled = controlledProvider(target);
      const store = createBillingPostgresExactStore(postgresClient(database));
      let coordinator = createBillingExactCoordinator({ store, payments: controlled.provider, owner: () => 'worker-a' });

      const revision0 = await subscriptionRevision(database, target.subscriptionId);
      const intentA1 = { intentId: 'intent-a-1', expectedRevision: revision0, target, plan: 'A', timing: 'immediate' as const };
      const effectA1 = await coordinator.change(intentA1);
      expect(effectA1).toMatchObject({ intentId: intentA1.intentId, expectedRevision: revision0, state: 'applied' });
      expect((await store.getEffect(effectA1.effectId))?.value).toMatchObject({
        intentId: intentA1.intentId,
        expectedRevision: revision0,
        identityVersion: BILLING_EXACT_INTENT_IDENTITY_VERSION,
        payload: { plan: 'A', timing: 'immediate', proration: 'none' },
        ...target,
      });
      await coordinator.replaceFromProvider(providerEvent(target, 'A', 'active', '2026-09-13T00:01:00.000Z'));
      const revision1 = await subscriptionRevision(database, target.subscriptionId);

      const intentB = { intentId: 'intent-b', expectedRevision: revision1, target, plan: 'B', timing: 'immediate' as const };
      const effectB = await coordinator.change(intentB);
      await coordinator.replaceFromProvider(providerEvent(target, 'B', 'active', '2026-09-13T00:02:00.000Z'));
      const revision2 = await subscriptionRevision(database, target.subscriptionId);

      coordinator = createBillingExactCoordinator({
        store: createBillingPostgresExactStore(postgresClient(database)),
        payments: controlled.provider,
        owner: () => 'worker-after-restart',
      });
      const intentA2 = { intentId: 'intent-a-2', expectedRevision: revision2, target, plan: 'A', timing: 'immediate' as const };
      const effectA2 = await coordinator.change(intentA2);
      await coordinator.replaceFromProvider(providerEvent(target, 'A', 'active', '2026-09-13T00:03:00.000Z'));

      expect(new Set([effectA1.effectId, effectB.effectId, effectA2.effectId]).size).toBe(3);
      expect(controlled.calls).toHaveLength(3);
      expect(controlled.plan).toBe('A');
      expect((await store.getSubscription(target.subscriptionId))?.value).toMatchObject({ planId: 'A', generation: target.generation });

      const duplicate = await createBillingExactCoordinator({
        store: createBillingPostgresExactStore(postgresClient(database)),
        payments: controlled.provider,
      }).change(intentA2);
      expect(duplicate).toEqual(effectA2);
      expect(controlled.calls).toHaveLength(3);

      await expect(coordinator.change({ ...intentA2, plan: 'B' })).rejects.toThrow(/identity conflicts/);
      await expect(coordinator.change({ ...intentA2, expectedRevision: await subscriptionRevision(database, target.subscriptionId) })).rejects.toThrow(/identity conflicts/);
      await expect(coordinator.change({ ...intentA2, target: { ...target, generation: '6' } })).rejects.toThrow(/identity conflicts/);
      await expect(coordinator.change({ ...intentA2, intentId: 'intent-stale', expectedRevision: revision1 })).rejects.toThrow(/expected revision is stale/);
      expect(controlled.calls).toHaveLength(3);

      await coordinator.replaceFromProvider({ ...providerEvent(target, 'A', 'active', '2026-09-13T00:04:00.000Z'), provider: 'replacement' });
      const priorAuthority = authorization(target, effectA2.effectId);
      await seedAuthorization(database, priorAuthority);
      await expect(coordinator.observe({ effectId: effectA2.effectId, target, reauthorization: priorAuthority })).resolves.toEqual(effectA2);
      await expect(coordinator.change({
        ...intentA2,
        intentId: 'intent-old-generation',
        expectedRevision: await subscriptionRevision(database, target.subscriptionId),
      })).rejects.toThrow(/stale or mismatched/);
      expect((await store.getSubscription(target.subscriptionId))?.value.generation).toBe('8');
      expect(controlled.calls).toHaveLength(3);
    });

    await run.run('duplicate depends on recurring sequence', ['recurring plan sequence'], async () => {});
    await run.run('independent campaign tail', [], async () => {});
    expect(run.results).toEqual([
      { name: 'recurring plan sequence', state: 'PASS' },
      { name: 'duplicate depends on recurring sequence', state: 'PASS' },
      { name: 'independent campaign tail', state: 'PASS' },
    ]);
  });

  it('recovers concurrent reservation and provider success with lost acknowledgement without replay', async () => {
    const database = await billingDatabase();
    const target = await seedReadyTarget(database, 'lost-ack');
    const storeA = createBillingPostgresExactStore(postgresClient(database));
    const storeB = createBillingPostgresExactStore(postgresClient(database));
    const controlled = controlledProvider(target, { loseFirstAcknowledgement: true });
    const exact = { intentId: 'intent-lost-ack', expectedRevision: '1', target, plan: 'pro', timing: 'immediate' as const };
    const first = await createBillingExactCoordinator({
      store: storeA,
      payments: controlled.provider,
      now: () => new Date('2026-09-13T00:00:00.000Z'),
      owner: () => 'worker-a',
    }).change(exact);
    expect(first).toMatchObject({ state: 'unknown', dispatchState: 'dispatch_started' });
    expect(controlled.calls).toHaveLength(1);

    const recovered = await createBillingExactCoordinator({
      store: storeB,
      payments: controlled.provider,
      now: () => new Date('2026-09-13T00:01:00.000Z'),
      owner: () => 'worker-after-restart',
    }).change(exact);
    expect(recovered).toMatchObject({ effectId: first.effectId, state: 'applied', intentId: exact.intentId, expectedRevision: '1' });
    expect(controlled.calls).toHaveLength(1);
    await expect(createBillingExactCoordinator({ store: storeA, payments: controlled.provider }).change(exact)).resolves.toEqual(recovered);
    expect(controlled.calls).toHaveLength(1);
  });

  it('dispatches a second cancellation after a same-generation resume correction', async () => {
    const database = await billingDatabase();
    const target = await seedReadyTarget(database, 'cancel-again');
    const store = createBillingPostgresExactStore(postgresClient(database));
    const controlled = controlledProvider(target);
    const coordinator = createBillingExactCoordinator({ store, payments: controlled.provider });

    const first = await coordinator.cancel({ intentId: 'cancel-1', expectedRevision: '1', target, timing: 'immediate' });
    await coordinator.replaceFromProvider(providerEvent(target, 'starter', 'cancelled', '2026-09-13T00:01:00.000Z'));
    await coordinator.replaceFromProvider(providerEvent(target, 'starter', 'active', '2026-09-13T00:02:00.000Z'));
    const second = await coordinator.cancel({
      intentId: 'cancel-2',
      expectedRevision: await subscriptionRevision(database, target.subscriptionId),
      target,
      timing: 'immediate',
    });

    expect(first.effectId).not.toBe(second.effectId);
    expect(controlled.calls).toHaveLength(2);
    expect((await store.getSubscription(target.subscriptionId))?.value.generation).toBe(target.generation);
  });

  it('preserves retained pending, unknown, and applied effects for authorized zero-replay recovery', async () => {
    const database = await billingDatabase(false);
    const target = await seedLegacyTarget(database, 'retained');
    const retained = [
      { id: 'billing-effect-legacy-pending', state: 'pending', dispatchState: 'reserved', payload: null },
      { id: 'billing-effect-legacy-unknown', state: 'unknown', dispatchState: 'dispatch_started', payload: { plan: 'legacy', timing: 'immediate' } },
      { id: 'billing-effect-legacy-applied', state: 'applied', dispatchState: 'provider_outcome', payload: { plan: 'legacy', timing: 'immediate' } },
    ] as const;
    for (const effect of retained) await seedLegacyEffect(database, target, effect);
    const store = createBillingPostgresExactStore(postgresClient(database));
    const migration = await migrateBillingRetainedRows({ store, pageSize: 2 });
    expect(migration).toMatchObject({ effectsCompatibilityMarked: 3, effectsRetired: 0, complete: true });

    let providerCalls = 0;
    const payments = controlledProvider(target, { onCall: () => { providerCalls += 1; } }).provider;
    const coordinator = createBillingExactCoordinator({ store, payments });
    for (const effect of retained) {
      const row = (await store.getEffect(effect.id))?.value;
      expect(row).toMatchObject({ id: effect.id, state: effect.state, identityVersion: BILLING_RETAINED_EFFECT_IDENTITY_VERSION });
      expect(row?.intentId).toBeNull();
      expect(row?.expectedRevision).toBeNull();
      const authority = authorization(target, effect.id);
      await seedAuthorization(database, authority);
      if (effect.state === 'applied') {
        await expect(coordinator.observe({ effectId: effect.id, target, reauthorization: authority })).resolves.toMatchObject({ effectId: effect.id, state: 'applied' });
      } else {
        await expect(coordinator.resolveUnknown({ effectId: effect.id, target, reauthorization: authority, reason: 'retained effect requires zero replay' })).resolves.toMatchObject({
          effectId: effect.id,
          state: effect.state,
          resolution: 'authorized_no_replay',
        });
      }
    }
    expect(providerCalls).toBe(0);

    const newEffect = await coordinator.change({
      intentId: 'new-intent-repeating-legacy-payload',
      expectedRevision: await subscriptionRevision(database, target.subscriptionId),
      target,
      plan: 'legacy',
      timing: 'immediate',
    });
    expect(newEffect).toMatchObject({
      intentId: 'new-intent-repeating-legacy-payload',
      state: 'applied',
    });
    expect(newEffect.effectId).not.toBe(retained[2].id);
    expect((await store.getEffect(newEffect.effectId))?.value.identityVersion).toBe(BILLING_EXACT_INTENT_IDENTITY_VERSION);
  });

  it('continues independent cases and marks dependent cases blocked after failure', async () => {
    const run = campaign();
    await run.run('failed prerequisite', [], async () => { throw new Error('controlled failure'); });
    await run.run('dependent case', ['failed prerequisite'], async () => { throw new Error('must not run'); });
    await run.run('independent case', [], async () => {});
    expect(run.results).toEqual([
      { name: 'failed prerequisite', state: 'FAIL', error: 'controlled failure' },
      { name: 'dependent case', state: 'BLOCKED' },
      { name: 'independent case', state: 'PASS' },
    ]);
  });
});

async function billingDatabase(currentSchema = true): Promise<PGlite> {
  const database = new PGlite();
  databases.push(database);
  await database.exec(`
    CREATE TABLE archimancy_subscriptions (
      id text PRIMARY KEY, principal_scope text NOT NULL UNIQUE, plan_id text NOT NULL, provider text NOT NULL,
      provider_customer_id text NOT NULL, provider_subscription_id text NOT NULL, status text NOT NULL,
      cancel_at_period_end boolean NOT NULL DEFAULT false,
      period_start timestamptz NOT NULL, period_end timestamptz NOT NULL, provider_occurred_at timestamptz NOT NULL,
      generation text NOT NULL DEFAULT '1', migration_version text, effect_claim_id text, effect_claim_state text,
      effect_claim_owner text, effect_claim_epoch bigint NOT NULL DEFAULT 0, effect_claim_lease_expires_at timestamptz,
      revision text NOT NULL DEFAULT '1'
    );
    CREATE TABLE archimancy_billing_subscription_effects (
      id text PRIMARY KEY, intent_id text UNIQUE, expected_revision text, identity_version text,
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
  if (!currentSchema) {
    await database.query(`INSERT INTO archimancy_billing_migration_checkpoints (id, required_version, phase, completed_at)
      VALUES ($1, 'c700-v2', 'complete', '2026-09-12')`, [BILLING_EXACT_MIGRATION_ID]);
  }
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
  const target = await seedSubscription(database, suffix, BILLING_EXACT_MIGRATION_VERSION);
  await database.query(`INSERT INTO archimancy_billing_migration_checkpoints (id, required_version, phase, completed_at)
    VALUES ($1, $2, 'complete', '2026-09-13')`, [BILLING_EXACT_MIGRATION_ID, BILLING_EXACT_MIGRATION_VERSION]);
  return target;
}

function seedLegacyTarget(database: PGlite, suffix: string): Promise<BillingSubscriptionTarget> {
  return seedSubscription(database, suffix, 'c700-v2');
}

async function seedSubscription(database: PGlite, suffix: string, migrationVersion: string): Promise<BillingSubscriptionTarget> {
  const subscriptionId = `sub-${suffix}`;
  const target = { subscriptionId, principalScope: `tenant-${suffix}`, provider: 'test', providerSubscriptionId: subscriptionId, generation: '7' };
  await database.query(`INSERT INTO archimancy_subscriptions
    (id, principal_scope, plan_id, provider, provider_customer_id, provider_subscription_id, status, period_start, period_end, provider_occurred_at, generation, migration_version)
    VALUES ($1, $2, 'starter', $3, $4, $5, 'active', '2026-01-01', '2027-01-01', '2026-01-01', $6, $7)`,
  [target.subscriptionId, target.principalScope, target.provider, `customer-${suffix}`, target.providerSubscriptionId, target.generation, migrationVersion]);
  return target;
}

async function subscriptionRevision(database: PGlite, subscriptionId: string): Promise<string> {
  const result = await database.query<{ revision: string }>('SELECT revision FROM archimancy_subscriptions WHERE id = $1', [subscriptionId]);
  return String(result.rows[0]?.revision);
}

function providerEvent(target: BillingSubscriptionTarget, plan: string, status: 'active' | 'cancelled', occurredAt: string) {
  return {
    provider: target.provider,
    id: `event-${occurredAt}`,
    customerId: 'customer-current',
    subscriptionId: target.subscriptionId,
    principalScope: target.principalScope,
    plan,
    status,
    occurredAt,
    periodStart: '2026-09-13T00:00:00.000Z',
    periodEnd: '2027-09-13T00:00:00.000Z',
    rawType: 'subscription.updated',
  } as const;
}

function controlledProvider(
  target: BillingSubscriptionTarget,
  options: { readonly loseFirstAcknowledgement?: boolean; readonly onCall?: () => void } = {},
): { readonly provider: ApplicationPaymentProvider; readonly calls: string[]; readonly plan: string | undefined } {
  const calls: string[] = [];
  const outcomes = new Map<string, { readonly kind: 'change' | 'cancel'; readonly plan?: string | undefined }>();
  let loseAcknowledgement = options.loseFirstAcknowledgement === true;
  let plan: string | undefined;
  const enter = (kind: 'change' | 'cancel', input: { readonly idempotencyKey: string; readonly items?: readonly { readonly price: string }[] }) => {
    if (!outcomes.has(input.idempotencyKey)) {
      calls.push(input.idempotencyKey);
      options.onCall?.();
      const outcome: { readonly kind: 'change' | 'cancel'; readonly plan?: string | undefined } = {
        kind,
        ...(kind === 'change' ? { plan: input.items?.[0]?.price } : {}),
      };
      outcomes.set(input.idempotencyKey, outcome);
      plan = outcome.plan;
    }
    if (loseAcknowledgement) {
      loseAcknowledgement = false;
      throw new Error('provider accepted but acknowledgement was lost');
    }
  };
  const observe = async (input: { readonly idempotencyKey: string }) => outcomes.has(input.idempotencyKey)
    ? { state: 'applied' as const, providerReference: target.providerSubscriptionId, effectiveAt: '2026-09-13T00:00:00.000Z' }
    : { state: 'not_found' as const };
  const provider: ApplicationPaymentProvider = {
    provider: target.provider,
    kind: 'controlled',
    mode: 'simulated',
    capabilities: { checkout: true, portal: true, subscriptionChanges: true, scheduledChanges: true, meteredUsage: false },
    async startCheckout() { throw new Error('unused'); },
    async openPortal() { throw new Error('unused'); },
    async dispatchSubscriptionChange(input) {
      enter('change', input);
      return appliedChange(target);
    },
    async dispatchSubscriptionCancellation(input) {
      enter('cancel', input);
      return appliedCancellation(target);
    },
    observeSubscriptionChange: observe,
    observeSubscriptionCancellation: observe,
  };
  return { provider, calls, get plan() { return plan; } };
}

function appliedChange(target: BillingSubscriptionTarget) {
  return {
    providerCallEntered: true as const,
    outcome: 'applied' as const,
    result: {
      provider: target.provider,
      providerSubscriptionId: target.providerSubscriptionId,
      state: 'applied' as const,
      effectiveAt: '2026-09-13T00:00:00.000Z',
    },
  };
}

function appliedCancellation(target: BillingSubscriptionTarget) {
  return {
    providerCallEntered: true as const,
    outcome: 'applied' as const,
    result: {
      provider: target.provider,
      providerSubscriptionId: target.providerSubscriptionId,
      cancelled: true,
      effectiveAt: '2026-09-13T00:00:00.000Z',
    },
  };
}

async function seedLegacyEffect(
  database: PGlite,
  target: BillingSubscriptionTarget,
  effect: { readonly id: string; readonly state: string; readonly dispatchState: string; readonly payload: unknown },
): Promise<void> {
  await database.query(`INSERT INTO archimancy_billing_subscription_effects
    (id, intent_id, expected_revision, identity_version, subscription_id, principal_scope, provider, provider_subscription_id,
      generation, operation, payload_digest, payload, migration_version, state, dispatch_state, provider_reference, effective_at)
    VALUES ($1, NULL, NULL, NULL, $2, $3, $4, $5, $6, 'change', 'legacy-digest', $7::jsonb, 'c700-v2', $8, $9, $10, $11)`, [
    effect.id,
    target.subscriptionId,
    target.principalScope,
    target.provider,
    target.providerSubscriptionId,
    target.generation,
    JSON.stringify(effect.payload),
    effect.state,
    effect.dispatchState,
    effect.state === 'applied' ? target.providerSubscriptionId : null,
    effect.state === 'applied' ? '2026-09-12T00:00:00.000Z' : null,
  ]);
}

function authorization(target: BillingSubscriptionTarget, effectId: string): BillingSubscriptionEffectObservationAuthorization {
  return {
    authorityId: `authority-${effectId}`,
    principalId: 'operator-1',
    principalScope: target.principalScope,
    scope: BILLING_OBSERVATION_SCOPE,
    authorizationVersion: '1',
    expiresAt: '2099-01-01T00:00:00.000Z',
    signature: 'signed',
    effectId,
    target,
  };
}

async function seedAuthorization(database: PGlite, value: BillingSubscriptionEffectObservationAuthorization): Promise<void> {
  await database.query(`INSERT INTO archimancy_billing_observation_authorizations
    (id, principal_id, principal_scope, scope, authorization_version, signature, expires_at, effect_id, subscription_id, provider, provider_subscription_id, generation)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [
    value.authorityId,
    value.principalId,
    value.principalScope,
    value.scope,
    value.authorizationVersion,
    value.signature,
    value.expiresAt,
    value.effectId,
    value.target.subscriptionId,
    value.target.provider,
    value.target.providerSubscriptionId,
    value.target.generation,
  ]);
}
