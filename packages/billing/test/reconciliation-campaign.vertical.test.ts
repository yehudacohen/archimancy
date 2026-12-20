// typecast-file-boundary: The migration fixture deliberately constructs retained untyped rows to exercise the upgrade boundary.
import { describe, expect, it } from 'vitest';
import {
  assertBillingExactMigrationBarrier,
  assertCurrentBillingObservationAuthorization,
  BILLING_EXACT_MIGRATION_VERSION,
  BILLING_OBSERVATION_SCOPE,
  type BillingRetainedMigrationCheckpoint,
  type BillingRetainedMigrationStore,
  type BillingSubscriptionEffectObservationAuthorization,
  type BillingSubscriptionTarget,
  billingEffectClaimMatches,
  LocalPayments,
  migrateBillingRetainedRows,
} from '../src/index.js';

const target: BillingSubscriptionTarget = {
  subscriptionId: 'sub-1',
  principalScope: 'tenant-1',
  provider: 'local',
  providerSubscriptionId: 'provider-sub-1',
  generation: '7',
};

function migrationStore(subscriptionCount: number, effectCount: number): BillingRetainedMigrationStore & { checkpoint?: BillingRetainedMigrationCheckpoint } {
  const subscriptions = Array.from({ length: subscriptionCount }, (_, index) => ({ value: { id: `sub-${String(index).padStart(6, '0')}`, generation: '', effectClaimId: null } as Record<string, unknown> }));
  const effects = Array.from({ length: effectCount }, (_, index) => ({ value: { id: `effect-${String(index).padStart(6, '0')}`, generation: '', payload: undefined } as Record<string, unknown> }));
  const store: BillingRetainedMigrationStore & { checkpoint?: BillingRetainedMigrationCheckpoint } = {
    subscriptions: pageModel(subscriptions),
    effects: pageModel(effects),
    async readCheckpoint() { return this.checkpoint; },
    async compareAndSetCheckpoint(expected, next) {
      if (JSON.stringify(this.checkpoint) !== JSON.stringify(expected)) return false;
      this.checkpoint = Object.freeze({ ...next });
      return true;
    },
  };
  return store;
}

function pageModel(rows: { value: Record<string, unknown> }[]) {
  return {
    async page(input: { readonly afterId?: string; readonly limit: number }) {
      return rows.filter(row => String(row.value.id) > (input.afterId ?? '')).slice(0, input.limit);
    },
    async edit(id: string, patch: Readonly<Record<string, unknown>>, guard?: { readonly claimAbsent: true }) {
      const row = rows.find(item => item.value.id === id);
      if (!row) throw new Error(`missing ${id}`);
      if (guard?.claimAbsent && row.value.effectClaimId) return false;
      Object.assign(row.value, patch);
      return true;
    },
  };
}

describe('billing distributed exact reconciliation campaign', () => {
  it('uses exact owner/epoch fencing so predecessor cleanup cannot erase a successor', () => {
    const predecessor = { effectId: 'effect-1', owner: 'worker-a', epoch: 8 };
    const successor = { effectClaimId: 'effect-1', effectClaimOwner: 'worker-b', effectClaimEpoch: 9 };
    expect(billingEffectClaimMatches(successor, predecessor)).toBe(false);
    expect(billingEffectClaimMatches(successor, { effectId: 'effect-1', owner: 'worker-b', epoch: 9 })).toBe(true);
  });

  it('fails exact admission until the operation barrier and every retained row are current', () => {
    const migrated = { migrationVersion: BILLING_EXACT_MIGRATION_VERSION };
    expect(() => assertBillingExactMigrationBarrier(undefined, migrated)).toThrow(/completed migration/);
    expect(() => assertBillingExactMigrationBarrier({ requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'effects' }, migrated)).toThrow(/completed migration/);
    expect(() => assertBillingExactMigrationBarrier({ requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'complete' }, {})).toThrow(/unmigrated retained subscription/);
    expect(() => assertBillingExactMigrationBarrier({ requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'complete' }, migrated, {})).toThrow(/unmigrated retained effect/);
    expect(() => assertBillingExactMigrationBarrier({ requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'complete' }, migrated, migrated)).not.toThrow();
  });

  it('migrates more than 10,000 retained rows through durable cursors and reruns idempotently', async () => {
    const store = migrationStore(10_005, 10_005);
    const first = await migrateBillingRetainedRows({ store, pageSize: 997 });
    expect(first).toEqual({ subscriptionsBackfilled: 10_005, effectsBackfilled: 10_005, effectsCompatibilityMarked: 10_005, effectsRetired: 0, pages: 22, deferred: 0, complete: true });
    expect(store.checkpoint).toEqual({ requiredVersion: BILLING_EXACT_MIGRATION_VERSION, phase: 'complete' });
    const second = await migrateBillingRetainedRows({ store, pageSize: 997 });
    expect(second).toEqual({ subscriptionsBackfilled: 0, effectsBackfilled: 0, effectsCompatibilityMarked: 0, effectsRetired: 0, pages: 0, deferred: 0, complete: true });
  });

  it('requires the current database authority record to bind principal, scope, version, expiry, signature, effect, and target', () => {
    const authorization: BillingSubscriptionEffectObservationAuthorization = {
      authorityId: 'authority-1', principalId: 'operator-1', principalScope: target.principalScope,
      scope: BILLING_OBSERVATION_SCOPE, authorizationVersion: '42', expiresAt: '2099-01-01T00:00:00.000Z',
      signature: 'gateway-signature', effectId: 'effect-1', target,
    };
    const current = { id: authorization.authorityId, principalId: authorization.principalId, scope: authorization.scope, authorizationVersion: authorization.authorizationVersion, expiresAt: authorization.expiresAt, signature: authorization.signature, effectId: authorization.effectId, ...target, active: true };
    expect(() => assertCurrentBillingObservationAuthorization('effect-1', target, authorization, current)).not.toThrow();
    for (const patch of [{ active: false }, { signature: 'forged' }, { authorizationVersion: '41' }, { generation: '6' }, { expiresAt: '2020-01-01T00:00:00.000Z' }]) {
      expect(() => assertCurrentBillingObservationAuthorization('effect-1', target, authorization, { ...current, ...patch })).toThrow();
    }
    expect(() => assertCurrentBillingObservationAuthorization('effect-1', target, authorization, undefined)).toThrow(/absent/);
  });

  it('makes provider entry a mandatory structured result and observes the same effect without resubmission', async () => {
    const provider = LocalPayments.simulated({ clock: () => new Date('2026-09-13T00:00:00.000Z') });
    const input = { principalScope: target.principalScope, providerSubscriptionId: target.providerSubscriptionId, items: [{ price: 'pro' }], timing: 'immediate' as const, idempotencyKey: 'effect-1' };
    await expect(provider.observeSubscriptionChange?.(input)).resolves.toEqual({ state: 'not_found' });
    const dispatched = await provider.dispatchSubscriptionChange?.(input);
    expect(dispatched).toMatchObject({ providerCallEntered: true, outcome: 'applied' });
    await expect(provider.observeSubscriptionChange?.(input)).resolves.toMatchObject({ state: 'applied', providerReference: target.providerSubscriptionId });
  });
});
