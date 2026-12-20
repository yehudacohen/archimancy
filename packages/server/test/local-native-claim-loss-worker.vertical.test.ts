import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openApplicationAtomicLeaseStore } from '@archimancy/deployment-alchemy/atomic-lease-store';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';

// Actual maintained keeper Worker and SQLite; no provider or application child.
// The unchanged worker transport comes from the canonical fcbf531a build.
test('real keeper delivery cancels a pending wait while the original claim runner still joins it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-real-claim-loss-'));
  const store = await openLocalNativeAtomicOperationStore(root, {
    application: 'notes', operationId: 'local', apiOwner: 'owner', leaseTtlMs: 150,
  });
  const competitor = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  let finish = () => {}, entered = () => {}, signalObserved = () => {};
  const joined = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const notified = new Promise<void>(resolve => { signalObserved = resolve; });
  let settled = false;
  let successor: Awaited<ReturnType<typeof competitor.acquire>>;
  if (!store.withClaim) throw new Error('Missing neutral claim capability');
  const operation = store.withClaim('local', async claim => {
    const lease = claim.lease;
    if (!lease?.authorityLost) throw new Error('Missing native claim loss signal');
    const lost = lease.authorityLost;
    lost.addEventListener('abort', signalObserved, { once: true });
    try {
      // Simulates a host-time discontinuity and a successor epoch through the
      // real atomic acquisition protocol; no timer/worker callback is mocked.
      successor = await competitor.acquire({ ...lease.identity, owner: 'successor', token: 'neutral-successor',
        now: Date.now() + 60_000, ttlMs: 30_000 });
      expect(successor?.epoch).toBe(claim.epoch + 1);
      entered();
      await notified;
      expect(lost.aborted).toBe(true);
      expect(lost.reason).toHaveProperty('code', 'LOCAL_NATIVE_OPERATION_CLAIM_LOST');
      await joined;
      await expect(claim.assertCurrent()).rejects.toBe(lost.reason);
    } finally { lost.removeEventListener('abort', signalObserved); }
  });
  const outcome = operation.then(value => ({ ok: true, value }), cause => ({ ok: false, cause }));
  void outcome.then(() => { settled = true; });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([ready, outcome.then(() => { throw new Error('Claim failed before controlled loss'); })]);
    await Promise.race([notified, new Promise<void>((_, reject) => { timeout = setTimeout(() => reject(new Error('Missing real keeper notification')), 3000); })]);
    expect(settled).toBe(false);
    finish();
    const terminal = await outcome;
    expect(terminal.ok).toBe(false);
    // Release of the stale epoch refuses too; the successor is not released.
    if (!successor) throw new Error('Missing neutral successor claim');
    expect(await competitor.isCurrent(successor, Date.now() + 60_000)).toBe(true);
  } finally {
    if (timeout) clearTimeout(timeout);
    signalObserved(); finish(); await outcome;
    store.close(); competitor.close();
    await rm(root, { recursive: true, force: true });
  }
}, 10_000);
