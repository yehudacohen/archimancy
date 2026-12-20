import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { withApplicationAlchemyOperationalLease, withDeploymentLease } from '../src/deployment-lease.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });

it('uses atomic epoch authority through the existing operation-wide runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-runner-'));
  try {
    await withApplicationAlchemyOperationalLease({ stateRoot: root, owner: 'first' }, identity, async lease => {
      expect(lease.epoch).toBe(1);
      expect(await lease.commitRecord({ key: 'plan', expectedRevision: 0, value: { profile: 'development' } })).toBe(1);
      await withDeploymentLease({ stateRoot: root, lease }, identity, async () => {
        await lease.assertCurrent();
        await expect(acquireApplicationAlchemyOperationalLease(root, identity, {
          owner: 'contender', acquireTimeoutMs: 30, retryIntervalMs: 5,
        })).rejects.toThrow('locked');
      });
    });
    await withApplicationAlchemyOperationalLease({ stateRoot: root, owner: 'second' }, identity, async lease => {
      expect(lease.epoch).toBe(2);
      expect(await lease.readRecord('plan')).toEqual({ revision: 1, value: { profile: 'development' } });
      await expect(lease.commitRecord({ key: 'plan', expectedRevision: 0, value: {} })).rejects.toThrow('revision changed');
      expect(await lease.commitRecord({ key: 'plan', expectedRevision: 1, value: { profile: 'production' } })).toBe(2);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses expired borrowed authority before invoking the operation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-expired-'));
  let now = 1000;
  let invoked = false;
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'first', ttlMs: 100, now: () => now });
  try {
    now = 1100;
    await expect(withDeploymentLease({ stateRoot: root, lease }, identity, async () => { invoked = true; }))
      .rejects.toThrow('expired or ownership was lost');
    expect(invoked).toBe(false);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('does not report operation success after its epoch expires', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-result-'));
  let now = 1000;
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'first', ttlMs: 100, now: () => now });
  try {
    await expect(withDeploymentLease({ stateRoot: root, lease }, identity, async () => { now = 1100; return 'unfenced-result'; }))
      .rejects.toThrow('expired or ownership was lost');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
