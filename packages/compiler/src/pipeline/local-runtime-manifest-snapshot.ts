import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';

/** @internal Metadata receipt only; no source, credential or workload authority. */
export interface LocalRuntimeArtifactManifestSnapshot { readonly path: string; readonly digest: string; }
const snapshots = new WeakMap<object, unknown>();
function immutableJson(value: unknown): unknown {
  const queue: { value: unknown; depth: number }[] = [{ value, depth: 0 }]; let count = 0;
  while (queue.length) {
    const entry = queue.pop(); if (!entry) break;
    if (++count > 131072 || entry.depth > 64) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    if (entry.value && typeof entry.value === 'object') {
      for (const value of Object.values(entry.value)) queue.push({ value, depth: entry.depth + 1 });
      Object.freeze(entry.value);
    }
  }
  return value;
}
/** The same verified immutable JSON must drive migration, runtime and host
 * inventories. Re-reading a mutable path between inventories permits ABA mixing. */
export function localRuntimeManifestSnapshotValue(snapshot: LocalRuntimeArtifactManifestSnapshot, path: string): unknown {
  if (!snapshots.has(snapshot) || snapshot.path !== path) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
  return snapshots.get(snapshot);
}
/** Bounded exact-file handoff. Parsing JSON itself confers no workload authority. */
export async function readLocalRuntimeArtifactManifestSnapshot(expectedPath: string, receivedPath: string, digest: string): Promise<LocalRuntimeArtifactManifestSnapshot> {
  if (receivedPath !== expectedPath || await realpath(expectedPath) !== expectedPath) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
  const handle = await open(expectedPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > 16n * 1024n * 1024n || (process.getuid && before.uid !== BigInt(process.getuid()))) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    const bytes = await handle.readFile(), after = await handle.stat({ bigint: true }), named = await lstat(expectedPath, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.dev !== named.dev || before.ino !== named.ino || named.isSymbolicLink() || named.size !== before.size
      || BigInt(bytes.byteLength) !== before.size || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    const snapshot = Object.freeze({ path: expectedPath, digest });
    snapshots.set(snapshot, immutableJson(JSON.parse(bytes.toString('utf8'))));
    return snapshot;
  } finally { await handle.close(); }
}
