import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { applicationLocalFixedCapacityIdentityStore } from '../src/local-fixed-capacity-identity-store.js';
import type { FixedBackingAllocation, FixedBackingIdentity } from '../src/local-fixed-capacity-custody.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationAlchemyOperationalStateService } from '../src/operational-state.js';

const operation = applicationAlchemyOperationalIdentity({ application: 'neutral-retained-capacity', name: 'development' });
const allocation: FixedBackingAllocation = { bindingId: 'neutral-events', imagePath: '/private/neutral/owned/data.sparseimage',
  mountPath: '/private/neutral/owned/mount', capacityBytes: 1_073_741_824, deletion: 'retain' };
// Inert record identities: these tests exercise actual SQLite authority, not a disk or a mount grant.
const image: FixedBackingIdentity = { ...allocation, directoryIdentity: '11:12', fileIdentity: '11:13',
  imageUUID: '12345678-1234-1234-1234-123456789ABC' };
const key = 'native-fixed-backing/identity-v1/' + createHash('sha256').update(allocation.bindingId).digest('hex');

it('keeps image custody after Alchemy removes its retained state, across a clean lease epoch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-fixed-identity-state-'));
  const first = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'first-api' });
  try {
    const identities = applicationLocalFixedCapacityIdentityStore(first);
    await identities.persist(allocation, image);
    const state = applicationAlchemyOperationalStateService(first);
    await Effect.runPromise(state.setOutput({ stack: operation.key, stage: 'local', value: { imageIdentity: image } }));
    await Effect.runPromise(state.deleteStack({ stack: operation.key }));
    expect(await Effect.runPromise(state.getOutput({ stack: operation.key, stage: 'local' }))).toBeUndefined();
    await first.release();
    const second = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'second-api' });
    try {
      expect(second.epoch).toBeGreaterThan(first.epoch);
      const restored = applicationLocalFixedCapacityIdentityStore(second);
      expect(await restored.read(allocation)).toEqual(image);
      await restored.persist(allocation, image);
      expect((await second.readRecord(key))?.revision).toBe(1);
      await expect(restored.persist(allocation, { ...image, fileIdentity: '11:99' }))
        .rejects.toThrow('RETAINED_IDENTITY_CHANGED');
      await expect(restored.read({ ...allocation, mountPath: '/private/foreign/mount' }))
        .rejects.toThrow('RETAINED_DECLARATION_CHANGED');
    } finally { await second.release(); }
  } finally { await first.release(); await rm(root, { recursive: true, force: true }); }
});

it('does not let a stale epoch read or rewrite a retained identity after takeover', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-fixed-identity-stale-'));
  let now = 1000;
  const first = await acquireApplicationAlchemyOperationalLease(root, operation,
    { owner: 'first', ttlMs: 100, now: () => now });
  const stale = applicationLocalFixedCapacityIdentityStore(first);
  await stale.persist(allocation, image);
  now = 1100;
  const second = await acquireApplicationAlchemyOperationalLease(root, operation,
    { owner: 'second', ttlMs: 100, now: () => now });
  try {
    await expect(stale.read(allocation)).rejects.toThrow('ownership was lost');
    await expect(stale.persist(allocation, image)).rejects.toThrow('ownership was lost');
    expect(await applicationLocalFixedCapacityIdentityStore(second).read(allocation)).toEqual(image);
  } finally {
    await expect(first.release()).rejects.toThrow('ownership was lost');
    await second.release(); await rm(root, { recursive: true, force: true });
  }
});

it.each(['tombstone', 'future-epoch', 'extra-field', 'malformed-identity', 'replacement'])
('refuses %s durable custody instead of treating it as fresh absence', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-fixed-identity-invalid-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'owner' });
  try {
    const value = { apiVersion: 'archimancy.localFixedCapacityIdentity/v1alpha1', createdEpoch: lease.epoch, identity: image };
    const invalid: unknown = kind === 'tombstone' ? null
      : kind === 'future-epoch' ? { ...value, createdEpoch: lease.epoch + 1 }
      : kind === 'extra-field' ? { ...value, grant: true }
      : kind === 'malformed-identity' ? { ...value, identity: { ...image, fileIdentity: 'foreign' } } : value;
    const revision = await lease.commitRecord({ key, expectedRevision: 0, value: invalid });
    if (kind === 'replacement') await lease.commitRecord({ key, expectedRevision: revision, value });
    const identities = applicationLocalFixedCapacityIdentityStore(lease);
    await expect(identities.read(allocation)).rejects.toThrow('RETAINED_RECORD_INVALID');
    await expect(identities.persist(allocation, image)).rejects.toThrow('RETAINED_RECORD_INVALID');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
