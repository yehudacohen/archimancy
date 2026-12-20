import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });

it('fences state writes by current epoch and preserves successor state after takeover', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-fenced-state-'));
  const first = await openApplicationAtomicLeaseStore(root);
  const second = await openApplicationAtomicLeaseStore(root);
  try {
    const original = await first.acquire({ ...identity, owner: 'first', token: 'first', now: 1000, ttlMs: 100 });
    if (!original) throw new Error('Missing original authority');
    expect(await first.commitRecord(original, { key: 'plan', expectedRevision: 0, value: { phase: 'prepared' }, now: 1000 })).toBe(1);
    const successor = await second.acquire({ ...identity, owner: 'second', token: 'second', now: 1100, ttlMs: 100 });
    if (!successor) throw new Error('Missing successor authority');
    expect(await second.commitRecord(successor, { key: 'plan', expectedRevision: 1, value: { phase: 'admitted' }, now: 1101 })).toBe(2);
    expect(await first.commitRecord(original, { key: 'plan', expectedRevision: 2, value: { phase: 'stale' }, now: 1101 })).toBeUndefined();
    expect(await first.commitRecord(original, { key: 'new-stale-record', expectedRevision: 0, value: {}, now: 1101 })).toBeUndefined();
    expect(await second.readRecord(identity, 'plan')).toEqual({ revision: 2, value: { phase: 'admitted' } });
    expect(await second.readRecord(identity, 'new-stale-record')).toBeUndefined();
    expect(await second.readRecord({ ...identity, digest: `sha256:${'f'.repeat(64)}` }, 'plan')).toBeUndefined();
  } finally { first.close(); second.close(); await rm(root, { recursive: true, force: true }); }
});

it('compares revisions atomically across connections and retains committed state after reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-revision-state-'));
  const first = await openApplicationAtomicLeaseStore(root);
  const second = await openApplicationAtomicLeaseStore(root);
  try {
    const claim = await first.acquire({ ...identity, owner: 'owner', token: 'token', now: 1000, ttlMs: 100 });
    if (!claim) throw new Error('Missing authority');
    expect(await first.commitRecord(claim, { key: 'plan', expectedRevision: 7, value: {}, now: 1000 })).toBeUndefined();
    const results = await Promise.all([
      first.commitRecord(claim, { key: 'plan', expectedRevision: 0, value: { candidate: 'a' }, now: 1000 }),
      second.commitRecord(claim, { key: 'plan', expectedRevision: 0, value: { candidate: 'b' }, now: 1000 }),
    ]);
    expect(results.filter(result => result !== undefined)).toEqual([1]);
    const record = await first.readRecord(identity, 'plan');
    expect(await first.commitRecord(claim, { key: 'plan', expectedRevision: 1, value: {}, now: 1100 })).toBeUndefined();
    first.close(); second.close();
    const reopened = await openApplicationAtomicLeaseStore(root);
    try { expect(await reopened.readRecord(identity, 'plan')).toEqual(record); }
    finally { reopened.close(); }
  } finally { first.close(); second.close(); await rm(root, { recursive: true, force: true }); }
});

it('applies the shared credential guard before committing deployment records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-private-state-'));
  const store = await openApplicationAtomicLeaseStore(root);
  try {
    const claim = await store.acquire({ ...identity, owner: 'owner', token: 'token', now: 1000, ttlMs: 100 });
    if (!claim) throw new Error('Missing authority');
    for (const value of [{ password: 'private-fixture-value' }, { __redacted__: 'private-fixture-value' }, { kind: 'Secret', stringData: { value: 'private-fixture-value' } }]) {
      await expect(store.commitRecord(claim, { key: 'plan', expectedRevision: 0, value, now: 1000 })).rejects.toThrow('Alchemy state');
    }
    expect(await store.readRecord(identity, 'plan')).toBeUndefined();
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});
