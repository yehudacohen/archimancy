import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readdir, realpath, rmdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { applicationLocalFixedCapacityHostKind, applicationLocalFixedCapacityImageFile } from '@archimancy/deployment-contract';
import { type FixedBackingAllocation, fixedBackingCustody } from './local-fixed-capacity-custody.js';

// Process-local membership is used only to distinguish concurrently owned
// disposable probes from prior failed/crashed directories. It grants no image adoption.
const activeHostProbes = new Set<string>();

/** Host-only preflight. Never reads, mounts, adopts, or deletes an application backing. */
export async function probeApplicationLocalFixedCapacityHost(privateRoot: string, signal: AbortSignal = AbortSignal.timeout(60_000)) {
  if (typeof privateRoot !== 'string' || !isAbsolute(privateRoot) || resolve(privateRoot) !== privateRoot || privateRoot === '/' || /[\r\n\0:]/u.test(privateRoot)) {
    throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_ROOT_INVALID');
  }
  const kind = applicationLocalFixedCapacityHostKind(process.platform);
  if (!kind) throw new Error('LOCAL_FIXED_BACKING_PLATFORM_OR_AUTHORITY_INVALID');
  signal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  if (signal.aborted) throw new Error('LOCAL_FIXED_BACKING_CANCELLED');
  const identity = async (path: string) => {
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n
      || (process.getuid && stat.uid !== BigInt(process.getuid())) || await realpath(path) !== path) {
      throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_ROOT_INVALID');
    }
    return `${stat.dev}:${stat.ino}`;
  };
  const rootIdentity = await identity(privateRoot);
  // Refuse nonempty prior probe directories (including a crash before the
  // quarantine record). Active probes in this process may run concurrently.
  for (const name of await readdir(privateRoot)) {
    if (!name.startsWith('fixed-backing-host-probe-')) continue;
    const prior = join(privateRoot, name);
    if (activeHostProbes.has(prior)) continue;
    try {
      await identity(prior);
      const contents = await readdir(prior);
      if (contents.length && !activeHostProbes.has(prior)) throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_QUARANTINED');
    } catch (cause) {
      if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') continue;
      throw cause;
    }
  }
  const started = performance.now();
  const probeRoot = await mkdtemp(join(privateRoot, 'fixed-backing-host-probe-'));
  const probeIdentity = await identity(probeRoot);
  const assertCurrent = async () => {
    if (await identity(privateRoot) !== rootIdentity || await identity(probeRoot) !== probeIdentity) {
      throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_CUSTODY_CHANGED');
    }
  };
  // The real backend's supported geometry is 1GiB virtual, sparse on disk.
  // Reuse it rather than assuming a smaller image proves this backend.
  const allocation: FixedBackingAllocation = Object.freeze({ bindingId: 'host-mount-health-probe',
    imagePath: join(probeRoot, 'image', applicationLocalFixedCapacityImageFile(kind)),
    mountPath: join(probeRoot, 'image/mount'), capacityBytes: 1_073_741_824, deletion: 'delete' });
  const custody = fixedBackingCustody({ assertCurrent, signal }, allocation, randomBytes(32));
  activeHostProbes.add(probeRoot);
  try {
    let image: Awaited<ReturnType<typeof custody.freshImage>> | undefined;
    let mounted: Awaited<ReturnType<typeof custody.mount>> | undefined;
    let primary: { readonly cause: unknown } | undefined;
    try {
      image = await custody.freshImage(allocation);
      mounted = await custody.mount(image);
      await custody.assertMounted(mounted);
      const marker = await open(join(allocation.mountPath, 'probe'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await marker.writeFile('archimancy-fixed-backing-host-probe/v1\n'); await marker.sync(); }
      finally { await marker.close(); }
    } catch (cause) { primary = { cause }; }
    try {
      if (mounted) await custody.detach(mounted);
      if (image) await custody.destroyDetached(image.identity);
      else {
        // A command that failed before creating any image may leave only the
        // empty private child directory. rmdir never removes files or mounts.
        try { await assertCurrent(); await rmdir(join(probeRoot, 'image')); }
        catch (cause) {
          if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ENOENT') throw cause;
        }
      }
      // No recursive deletion: absence/empty directory is the retirement proof.
      await assertCurrent(); await rmdir(probeRoot);
    } catch (cleanup) {
      try {
        await assertCurrent();
        const journal = await open(join(probeRoot, 'quarantine.json'),
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          await journal.writeFile(JSON.stringify({ apiVersion: 'archimancy.fixedBackingHostProbeQuarantine/v1alpha1',
            outcome: 'quarantined', cleanupRequired: true, elapsedMs: Math.round(performance.now() - started),
            authority: 'none-operator-diagnostic-only' }) + '\n');
          await journal.sync();
        } finally { await journal.close(); }
      } catch {
        throw new AggregateError([...(primary ? [primary.cause] : []), cleanup,
          new Error('LOCAL_FIXED_BACKING_HOST_PROBE_QUARANTINE_RECORD_UNAVAILABLE')],
        'LOCAL_FIXED_BACKING_HOST_PROBE_AND_CLEANUP_FAILED', { cause: primary ? primary.cause : cleanup });
      }
      if (primary) throw new AggregateError([primary.cause, cleanup], 'LOCAL_FIXED_BACKING_HOST_PROBE_AND_CLEANUP_FAILED', { cause: primary.cause });
      throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_CLEANUP_INCOMPLETE', { cause: cleanup });
    }
    if (primary) throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_FAILED', { cause: primary.cause });
    return Object.freeze({ state: 'ready' as const, elapsedMs: Math.round(performance.now() - started) });
  } finally { activeHostProbes.delete(probeRoot); }
}
