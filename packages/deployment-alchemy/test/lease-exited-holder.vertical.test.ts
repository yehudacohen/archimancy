// typecast-file-boundary: the test reads and rewrites the persisted lease JSON records it inspects.
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { acquireApplicationAlchemyLease, releaseApplicationAlchemyLeaseOfExitedHolder } from '../src/lease.js';

const identity = { key: 'exited-holder-fixture', digest: `sha256:${'a'.repeat(64)}` } as const;
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function root(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'archimancy-lease-'));
  roots.push(created);
  return created;
}
const leaseFiles = async (directory: string) => (await readdir(join(directory, 'leases'))).sort();

/** A lease acquired by a process that then stopped without releasing it, as an interrupted apply leaves it. */
async function abandoned(directory: string, holder: { readonly host: string; readonly pid: number } | undefined) {
  const lease = await acquireApplicationAlchemyLease(directory, identity, { owner: 'interrupted-apply', ttlMs: 60_000 });
  for (const file of [`${identity.key}.json`, `${identity.key}.json.inflight`]) {
    const path = join(directory, 'leases', file);
    const { holder: _own, ...record } = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    await writeFile(path, JSON.stringify(holder ? { ...record, holder } : record));
  }
  return lease;
}

describe('releasing the lease of an exited holder', () => {
  test('a new lease records its holder process, and an exited holder\'s lease is released and recorded', async () => {
    const directory = await root();
    const lease = await acquireApplicationAlchemyLease(directory, identity, { owner: 'apply', ttlMs: 60_000 });
    const persisted = JSON.parse(await readFile(join(directory, 'leases', `${identity.key}.json.inflight`), 'utf8')) as { readonly holder?: unknown };
    expect(persisted.holder).toEqual({ host: hostname(), pid: process.pid });
    await lease.release();

    await abandoned(directory, { host: hostname(), pid: 424242 });
    // The fence keeps every other writer out until the release.
    await expect(acquireApplicationAlchemyLease(directory, identity, { owner: 'next', acquireTimeoutMs: 50 })).rejects.toThrow(/unresolved in-flight work/u);
    const released = await releaseApplicationAlchemyLeaseOfExitedHolder(directory, identity, { isRunning: () => false, now: () => Date.parse('2026-11-20T12:00:00Z') });
    expect(released).toMatchObject({ status: 'released', owner: 'interrupted-apply', holder: { host: hostname(), pid: 424242 } });
    expect(await leaseFiles(directory)).toEqual([`${identity.key}.releases.jsonl`]);
    const recorded = JSON.parse((await readFile(join(directory, 'leases', `${identity.key}.releases.jsonl`), 'utf8')).trim()) as Record<string, unknown>;
    expect(recorded).toMatchObject({ releasedAt: '2026-11-20T12:00:00.000Z', owner: 'interrupted-apply', holder: { host: hostname(), pid: 424242 }, reason: 'holder process is not running' });
    const next = await acquireApplicationAlchemyLease(directory, identity, { owner: 'next' });
    await next.release();
    expect(await releaseApplicationAlchemyLeaseOfExitedHolder(directory, identity)).toEqual({ status: 'free' });
  });

  test('refuses while the holder runs, from another host, or with no recorded holder, and leaves the lease in place', async () => {
    const running = await root();
    await abandoned(running, { host: hostname(), pid: 424242 });
    await expect(releaseApplicationAlchemyLeaseOfExitedHolder(running, identity, { isRunning: (pid) => pid === 424242 })).rejects.toThrow(/^LEASE_HOLDER_RUNNING: .*process 424242, which is still running\. Nothing was released\./u);
    expect(await leaseFiles(running)).toEqual([`${identity.key}.json`, `${identity.key}.json.inflight`]);

    const self = await root();
    await abandoned(self, { host: hostname(), pid: process.pid });
    await expect(releaseApplicationAlchemyLeaseOfExitedHolder(self, identity, { isRunning: () => false })).rejects.toThrow(/^LEASE_HOLDER_RUNNING/u);

    const remote = await root();
    await abandoned(remote, { host: 'another-host.invalid', pid: 424242 });
    await expect(releaseApplicationAlchemyLeaseOfExitedHolder(remote, identity, { isRunning: () => false })).rejects.toThrow(/^LEASE_HOLDER_ON_OTHER_HOST: .*another-host\.invalid/u);
    expect(await leaseFiles(remote)).toEqual([`${identity.key}.json`, `${identity.key}.json.inflight`]);

    const unknown = await root();
    await abandoned(unknown, undefined);
    await expect(releaseApplicationAlchemyLeaseOfExitedHolder(unknown, identity, { isRunning: () => false })).rejects.toThrow(/^LEASE_HOLDER_UNKNOWN: .*interrupted-apply/u);
    expect(await leaseFiles(unknown)).toEqual([`${identity.key}.json`, `${identity.key}.json.inflight`]);
  });

  test('the default probe treats this process as running and an unused process id as exited', async () => {
    const directory = await root();
    // Process ids are bounded well below this on every supported platform.
    await abandoned(directory, { host: hostname(), pid: 2_147_483_000 });
    expect(await releaseApplicationAlchemyLeaseOfExitedHolder(directory, identity)).toMatchObject({ status: 'released' });
  });
});
