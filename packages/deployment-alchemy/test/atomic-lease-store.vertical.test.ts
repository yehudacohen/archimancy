import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'local' });

it('arbitrates independent connections and preserves fencing epochs across reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-atomic-lease-'));
  const first = await openApplicationAtomicLeaseStore(root);
  const second = await openApplicationAtomicLeaseStore(root);
  try {
    const results = await Promise.all([
      first.acquire({ ...identity, owner: 'first', token: 'first-token', now: 1000, ttlMs: 100 }),
      second.acquire({ ...identity, owner: 'second', token: 'second-token', now: 1000, ttlMs: 100 }),
    ]);
    const winners = results.filter(result => result !== undefined);
    expect(winners).toHaveLength(1);
    const original = winners[0];
    if (!original) throw new Error('No lease winner');
    expect(original.epoch).toBe(1);
    const [renewed, successor] = await Promise.all([
      first.renew(original, 1100, 100),
      second.acquire({ ...identity, owner: 'successor', token: 'successor-token', now: 1100, ttlMs: 100 }),
    ]);
    expect(renewed).toBe(false);
    expect(successor?.epoch).toBe(2);
    if (!successor) throw new Error('No successor');
    expect(await first.release(original)).toBe(false);
    expect(await first.renew(original, 1101, 100)).toBe(false);
    expect(await second.renew(successor, 1101, 100)).toBe(true);
    expect(await second.release(successor)).toBe(true);
    first.close(); second.close();
    const reopened = await openApplicationAtomicLeaseStore(root);
    try {
      const next = await reopened.acquire({ ...identity, owner: 'restarted', token: 'restarted-token', now: 1200, ttlMs: 100 });
      expect(next?.epoch).toBe(3);
      if (!next) throw new Error('No restarted claim');
      expect(await reopened.release(successor)).toBe(false);
      expect(await reopened.release(next)).toBe(true);
    } finally { reopened.close(); }
  } finally { first.close(); second.close(); await rm(root, { recursive: true, force: true }); }
});

it('does not change identity authority or accept an incorrect epoch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-atomic-identity-'));
  const store = await openApplicationAtomicLeaseStore(root);
  try {
    const original = await store.acquire({ ...identity, owner: 'owner', token: 'token', now: 1000, ttlMs: 100 });
    if (!original) throw new Error('No original claim');
    expect(await store.acquire({ ...identity, digest: `sha256:${'f'.repeat(64)}`, owner: 'foreign', token: 'foreign', now: 2000, ttlMs: 100 })).toBeUndefined();
    expect(await store.release({ ...original, epoch: 2 })).toBe(false);
    expect(await store.renew(original, 1100, 100)).toBe(false);
    expect(await store.release(original)).toBe(true);
    await expect(store.acquire({ ...identity, owner: 'owner', token: 'token', now: 1000, ttlMs: Number.NaN })).rejects.toThrow('time bounds');
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

it('arbitrates separate processes through the same SQLite authority', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-atomic-processes-'));
  const store = await openApplicationAtomicLeaseStore(root);
  store.close();
  const run = promisify(execFile);
  // Rebuild packages before this test: child processes exercise emitted ESM.
  const source = new URL('../dist/atomic-lease-store.js', import.meta.url).href;
  try {
    const results = await Promise.all(Array.from({ length: 4 }, async (_, index) => {
      const program = `import { openApplicationAtomicLeaseStore } from ${JSON.stringify(source)};
        const store = await openApplicationAtomicLeaseStore(${JSON.stringify(root)});
        try { const claim = await store.acquire(${JSON.stringify({ ...identity, owner: `process-${index}`, token: `token-${index}`, now: 1000, ttlMs: 100 })});
          console.log(JSON.stringify({ acquired: !!claim, epoch: claim?.epoch }));
        } finally { store.close(); }`;
      const flags = process.versions.bun ? ['--no-env-file', '--eval'] : ['--input-type=module', '--eval'];
      const result = await run(process.execPath, [...flags, program], { timeout: 15000, maxBuffer: 16384 });
      return JSON.parse(result.stdout);
    }));
    expect(results.filter(result => result.acquired)).toEqual([{ acquired: true, epoch: 1 }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
