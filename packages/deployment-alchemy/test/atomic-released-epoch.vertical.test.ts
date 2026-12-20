import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
const identity = applicationAlchemyOperationalIdentity({ application: 'neutral-retirement', name: 'development' });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-released-epoch-'));
  const store = await openApplicationAtomicLeaseStore(root);
  return { root, store, async close() { store.close(); await rm(root, { recursive: true, force: true }); } };
}
const successor = { ...identity, owner: 'retirement-owner', token: 'retirement-token', now: 2000, ttlMs: 100, priorEpoch: 1 };
it('never invents a released prior row', async () => {
  const f = await fixture();
  try {
    expect(await f.store.acquireReleasedEpoch(successor)).toBeUndefined();
    expect((await f.store.acquire({ ...identity, owner: 'first', token: 'first', now: 2000, ttlMs: 100 }))?.epoch).toBe(1);
  } finally { await f.close(); }
});
it('refuses an expired owner until the exact owner explicitly releases', async () => {
  const f = await fixture();
  try {
    const old = await f.store.acquire({ ...identity, owner: 'original', token: 'original', now: 1000, ttlMs: 100 });
    if (!old) throw new Error('Missing original claim');
    expect(await f.store.isCurrent(old, 2000)).toBe(false);
    expect(await f.store.acquireReleasedEpoch(successor)).toBeUndefined();
    expect(await f.store.release(old)).toBe(true);
    const next = await f.store.acquireReleasedEpoch(successor);
    expect(next?.epoch).toBe(2); if (!next) throw new Error('Missing released successor');
    expect(await f.store.release(old)).toBe(false); expect(await f.store.renew(old, 2001, 100)).toBe(false);
    expect(await f.store.release(next)).toBe(true);
  } finally { await f.close(); }
});
it('arbitrates one exact released successor across reopened connections without rewriting unknown records', async () => {
  const f = await fixture(); let second: Awaited<ReturnType<typeof openApplicationAtomicLeaseStore>> | undefined;
  try {
    const old = await f.store.acquire({ ...identity, owner: 'original', token: 'original', now: 1000, ttlMs: 100 });
    if (!old) throw new Error('Missing original claim');
    const value = { apiVersion: 'neutral.unknown/v1', phase: 'effect-pending', original: 'exact-history' };
    expect(await f.store.commitRecord(old, { key: 'native/pending', expectedRevision: 0, value, now: 1001 })).toBe(1);
    const original = await f.store.readRecord(identity, 'native/pending');
    expect(await f.store.release(old)).toBe(true);
    second = await openApplicationAtomicLeaseStore(f.root);
    const candidates = await Promise.all([f.store.acquireReleasedEpoch(successor),
      second.acquireReleasedEpoch({ ...successor, owner: 'competitor', token: 'competitor' })]);
    const winners = candidates.filter(claim => claim !== undefined); expect(winners).toHaveLength(1);
    const winner = winners[0]; if (!winner) throw new Error('No released winner'); expect(winner.epoch).toBe(2);
    expect(await second.readRecord(identity, 'native/pending')).toEqual(original);
    expect(await second.release(winner)).toBe(true);
    expect(await f.store.acquireReleasedEpoch(successor)).toBeUndefined();
    expect((await f.store.acquireReleasedEpoch({ ...successor, priorEpoch: 2 }))?.epoch).toBe(3);
    expect(await f.store.readRecord(identity, 'native/pending')).toEqual(original);
  } finally { second?.close(); await f.close(); }
});
it('does not reinterpret ordinary expired acquisition as explicit prior release', async () => {
  const f = await fixture();
  try {
    const old = await f.store.acquire({ ...identity, owner: 'original', token: 'original', now: 1000, ttlMs: 100 });
    if (!old) throw new Error('Missing original claim');
    const fresh = await f.store.acquire({ ...identity, owner: 'other', token: 'other', now: 2000, ttlMs: 100 });
    expect(fresh?.epoch).toBe(2); expect(await f.store.release(old)).toBe(false);
    expect(await f.store.acquireReleasedEpoch(successor)).toBeUndefined();
    if (!fresh) throw new Error('Missing ordinary successor'); expect(await f.store.release(fresh)).toBe(true);
    expect(await f.store.acquireReleasedEpoch(successor)).toBeUndefined();
  } finally { await f.close(); }
});
it('refuses foreign digest, wrong epoch and invalid epoch bounds without changing records', async () => {
  const f = await fixture();
  try {
    const old = await f.store.acquire({ ...identity, owner: 'original', token: 'original', now: 1000, ttlMs: 100 });
    if (!old) throw new Error('Missing original claim'); await f.store.release(old);
    expect(await f.store.acquireReleasedEpoch({ ...successor, digest: `sha256:${'f'.repeat(64)}` })).toBeUndefined();
    expect(await f.store.acquireReleasedEpoch({ ...successor, priorEpoch: 2 })).toBeUndefined();
    for (const priorEpoch of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER]) {
      await expect(f.store.acquireReleasedEpoch({ ...successor, priorEpoch })).rejects.toThrow('released lease epoch');
    }
    expect((await f.store.acquireReleasedEpoch(successor))?.epoch).toBe(2);
  } finally { await f.close(); }
});
