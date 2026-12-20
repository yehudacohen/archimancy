import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applicationAlchemyLeaseHeartbeatIntervalMs,
  DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS,
  DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS,
  MAXIMUM_APPLICATION_ALCHEMY_HEARTBEAT_INTERVAL_MS,
  withApplicationAlchemyDeploymentLease,
  withDeploymentLease,
} from '../src/deployment-lease.js';
import type { ApplicationAlchemyLease, ApplicationAlchemyLeaseIdentity } from '../src/lease.js';
import type { ApplicationAlchemyLeaseProvider } from '../src/remote-state.js';

const stack: ApplicationAlchemyLeaseIdentity = {
  key: 'neutral-cloud-stack',
  digest: `sha256:${'a'.repeat(64)}`,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('Alchemy stack lease TTL and bounded heartbeat renewal', () => {
  it('caps heartbeat renewal cadence at 30s for long TTLs while preserving ttlMs/3 for short test TTLs', () => {
    expect(DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS).toBeGreaterThanOrEqual(10 * 60_000);
    expect(MAXIMUM_APPLICATION_ALCHEMY_HEARTBEAT_INTERVAL_MS).toBe(30_000);

    expect(applicationAlchemyLeaseHeartbeatIntervalMs(300)).toBe(100);
    expect(applicationAlchemyLeaseHeartbeatIntervalMs(2_000)).toBe(666);
    expect(applicationAlchemyLeaseHeartbeatIntervalMs(60_000)).toBe(20_000);
    expect(applicationAlchemyLeaseHeartbeatIntervalMs(5 * 60_000)).toBe(30_000);
    expect(applicationAlchemyLeaseHeartbeatIntervalMs(10 * 60_000)).toBe(30_000);
    expect(applicationAlchemyLeaseHeartbeatIntervalMs(30 * 60_000)).toBe(30_000);
  });

  it('renews frequently across a 10+ minute cloud apply and survives a multi-minute post-apply pause without expiring', async () => {
    vi.useFakeTimers();
    let nowMs = Date.parse('2026-12-02T12:00:00.000Z');
    vi.setSystemTime(nowMs);

    let acquiredTtlMs = 0;
    let expiresAtMs = 0;
    let heartbeats = 0;
    let released = false;

    const leaseProvider: ApplicationAlchemyLeaseProvider = {
      async acquire(identity, options) {
        acquiredTtlMs = options.ttlMs;
        expiresAtMs = nowMs + options.ttlMs;
        const lease: ApplicationAlchemyLease<typeof identity> = {
          identity,
          owner: options.owner,
          token: 'token-1',
          acquiredAt: new Date(nowMs).toISOString(),
          async assertCurrent() {
            if (nowMs >= expiresAtMs) {
              throw new Error(`Alchemy Stack lease ${identity.key} expired; acquire new authority before continuing.`);
            }
          },
          async heartbeat() {
            if (nowMs >= expiresAtMs) {
              throw new Error(`Alchemy Stack lease ${identity.key} expired; acquire new authority before continuing.`);
            }
            heartbeats += 1;
            expiresAtMs = nowMs + options.ttlMs;
          },
          async release() {
            released = true;
          },
        };
        return lease;
      },
    };

    let finishApply!: () => void;
    const applyGate = new Promise<void>((resolve) => { finishApply = resolve; });

    const run = withApplicationAlchemyDeploymentLease(
      {
        stateRoot: '/unused',
        leaseProvider,
        owner: 'cloud-apply',
        leaseTtlMs: DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS,
      },
      stack,
      async () => {
        await applyGate;
        return 'applied-667';
      },
    );

    // Advance 9m 30s (570s) in 30s steps so background heartbeats fire every 30s.
    for (let step = 0; step < 19; step += 1) {
      nowMs += 30_000;
      await vi.advanceTimersByTimeAsync(30_000);
    }

    expect(acquiredTtlMs).toBe(DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS);
    expect(heartbeats).toBe(19);

    // Simulate a 3-minute post-apply synchronous teardown stall where no timers fire:
    // because TTL is 10 minutes and heartbeat ran 0s ago, lease remains valid on final assertCurrent().
    nowMs += 3 * 60_000;
    finishApply();

    await expect(run).resolves.toBe('applied-667');
    expect(released).toBe(true);
  });

  it('uses the 5-minute default TTL when leaseTtlMs is omitted in withDeploymentLease', async () => {
    let observedTtlMs = 0;
    const leaseProvider: ApplicationAlchemyLeaseProvider = {
      async acquire(identity, options) {
        observedTtlMs = options.ttlMs;
        return {
          identity,
          owner: options.owner,
          token: 'token-default',
          acquiredAt: new Date().toISOString(),
          async heartbeat() {},
          async release() {},
        };
      },
    };

    await withDeploymentLease({ stateRoot: '/unused', leaseProvider, owner: 'default-caller' }, stack, async () => 'ok');
    expect(observedTtlMs).toBe(DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS);
  });
});
