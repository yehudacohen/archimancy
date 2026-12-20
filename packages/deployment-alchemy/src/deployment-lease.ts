import { applicationReaggregateFailure } from './application-failure-diagnostics.js';
import type { ApplicationAlchemyStackIdentity } from './identity.js';
import {
  type ApplicationAlchemyLease,
  type ApplicationAlchemyLeaseIdentity,
  acquireApplicationAlchemyLease,
} from "./lease.js";
import type { ApplicationAlchemyOperationalIdentity } from './operational-identity.js';
import type { ApplicationAlchemyOperationalLease } from './operational-lease.js';
import type { ApplicationAlchemyLeaseProvider } from './remote-state.js';

/** Default stack/operational lease TTL (5 minutes), preventing false expiry during heavy plan/apply bursts. */
export const DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS = 5 * 60_000;

/** Default cloud deployment lease TTL (10 minutes) for multi-hundred-resource remote apply and teardown runs. */
export const DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS = 10 * 60_000;

/** Maximum interval between background lease renewals (30 seconds) so long TTLs still renew frequently. */
export const MAXIMUM_APPLICATION_ALCHEMY_HEARTBEAT_INTERVAL_MS = 30_000;

/** Computes the bounded heartbeat renewal cadence for a lease TTL. */
export function applicationAlchemyLeaseHeartbeatIntervalMs(ttlMs: number): number {
  return Math.max(
    100,
    Math.min(Math.floor(ttlMs / 3), MAXIMUM_APPLICATION_ALCHEMY_HEARTBEAT_INTERVAL_MS),
  );
}

export interface ApplicationAlchemyLeaseOptions {
  readonly stateRoot: string;
  /** Takes the lease from a shared store instead of `stateRoot`, when state is shared between hosts. */
  readonly leaseProvider?: ApplicationAlchemyLeaseProvider;
  readonly owner?: string;
  readonly leaseTtlMs?: number;
  /** Existing operation-wide lease held by a migration coordinator. */
  readonly lease?: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>;
}

export async function withDeploymentLease<T>(
  options: ApplicationAlchemyLeaseOptions,
  stack: ApplicationAlchemyLeaseIdentity,
  operation: (lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>) => Promise<T>,
): Promise<T> {
  const ttlMs = options.leaseTtlMs ?? DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS;
  const borrowedLease = options.lease;
  if (borrowedLease) {
    assertLeaseIdentity(borrowedLease, stack);
    return runWithHeartbeat(borrowedLease, ttlMs, () => operation(borrowedLease), false);
  }
  const lease = options.leaseProvider
    ? await options.leaseProvider.acquire(stack, { owner: options.owner ?? `pid-${process.pid}`, ttlMs })
    : await acquireApplicationAlchemyLease(options.stateRoot, stack, {
      owner: options.owner ?? `pid-${process.pid}`,
      ttlMs,
      acquireTimeoutMs: 10_000,
    });
  return runWithHeartbeat(lease, ttlMs, () => operation(lease), true);
}

/**
 * Holds one stack lease across planning, migration fencing, apply, readiness,
 * and legacy-state retirement. Nested deployment operations borrow the lease.
 */
export async function withApplicationAlchemyDeploymentLease<T, TIdentity extends ApplicationAlchemyLeaseIdentity = ApplicationAlchemyStackIdentity>(
  options: Omit<ApplicationAlchemyLeaseOptions, 'lease'>,
  stack: TIdentity,
  operation: (lease: ApplicationAlchemyLease<TIdentity>) => Promise<T>,
): Promise<T> {
  const ttlMs = options.leaseTtlMs ?? DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS;
  const lease = options.leaseProvider
    ? await options.leaseProvider.acquire(stack, { owner: options.owner ?? `pid-${process.pid}`, ttlMs })
    : await acquireApplicationAlchemyLease(options.stateRoot, stack, {
      owner: options.owner ?? `pid-${process.pid}`,
      ttlMs,
      acquireTimeoutMs: 10_000,
    });
  return runWithHeartbeat(lease, ttlMs, () => operation(lease), true);
}

/** @internal Uses the shared runner; never changes the legacy acquisition path. */
export async function withApplicationAlchemyOperationalLease<T>(
  options: Omit<ApplicationAlchemyLeaseOptions, 'lease'>,
  identity: ApplicationAlchemyOperationalIdentity,
  operation: (lease: ApplicationAlchemyOperationalLease) => Promise<T>,
): Promise<T> {
  // static-import-exception: Load the native libSQL-backed operational authority only when selected; legacy file leases do not require it.
  const { acquireApplicationAlchemyOperationalLease } = await import('./operational-lease.js');
  const ttlMs = options.leaseTtlMs ?? DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS;
  const lease = await acquireApplicationAlchemyOperationalLease(options.stateRoot, identity, {
    owner: options.owner ?? `pid-${process.pid}`, ttlMs,
  });
  return runWithHeartbeat(lease, ttlMs, () => operation(lease), true);
}

async function runWithHeartbeat<T>(
  lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>,
  ttlMs: number,
  operation: () => Promise<T>,
  release: boolean,
): Promise<T> {
  let heartbeatFailure: { readonly cause: unknown } | undefined;
  let releaseFailure: { readonly cause: unknown } | undefined;
  let pendingHeartbeat: Promise<void> | undefined;
  const interval = setInterval(() => {
    if (pendingHeartbeat || heartbeatFailure) return;
    pendingHeartbeat = Promise.resolve().then(() => lease.heartbeat()).catch((cause: unknown) => {
      // The first failed renewal is the causal loss of authority. Preserve it
      // even when later timer ticks merely observe the now-expired lease.
      heartbeatFailure ??= { cause };
    }).finally(() => { pendingHeartbeat = undefined; });
  }, applicationAlchemyLeaseHeartbeatIntervalMs(ttlMs));
  let outcome: { readonly status: 'succeeded'; readonly value: T }
    | { readonly status: 'failed'; readonly causes: readonly unknown[] };
  try {
    await lease.assertCurrent?.();
    outcome = { status: 'succeeded', value: await operation() };
  } catch (cause) {
    outcome = { status: 'failed', causes: [cause] };
  } finally {
    clearInterval(interval);
    // A renewal already writing the lease must retire before release; otherwise
    // its atomic rename could recreate the lease after the fence was removed.
    await pendingHeartbeat;
  }
  // A subsequent currentness check inside the provider may report only expiry.
  // Retain the actual failed renewal which first caused loss of authority.
  if (heartbeatFailure) {
    const cause = heartbeatFailure.cause;
    if (outcome.status === 'succeeded') outcome = { status: 'failed', causes: [cause] };
    else if (!outcome.causes.some(existing => Object.is(existing, cause))) {
      outcome = { status: 'failed', causes: [...outcome.causes, cause] };
    }
  }
  if (outcome.status === 'succeeded') {
    try {
      await lease.assertCurrent?.();
    } catch (cause) {
      outcome = { status: 'failed', causes: [cause] };
    }
  }
  const operationCauses = outcome.status === 'failed' ? [...outcome.causes] : [];
  if (release) {
    try {
      await lease.release();
    } catch (cause) {
      releaseFailure = { cause };
      if (outcome.status === 'succeeded') outcome = { status: 'failed', causes: [cause] };
      else if (!outcome.causes.some(existing => Object.is(existing, cause))) {
        outcome = { status: 'failed', causes: [...outcome.causes, cause] };
      }
    }
  }
  if (outcome.status === 'failed') {
    const retirement = releaseFailure ? [releaseFailure.cause] : [];
    throw applicationReaggregateFailure(operationCauses, retirement, 'Alchemy deployment authority failed.');
  }
  return outcome.value;
}

function assertLeaseIdentity(
  lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>,
  stack: ApplicationAlchemyLeaseIdentity,
): void {
  if (lease.identity.key !== stack.key || lease.identity.digest !== stack.digest) {
    throw new Error(
      `Alchemy Stack lease ${lease.identity.key} cannot authorize deployment ${stack.key}.`,
    );
  }
}
