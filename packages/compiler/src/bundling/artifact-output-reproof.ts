import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { isDescribedArtifactOutputPlacement, type ArtifactOutputPlacementDescription } from './artifact-output-placement.js';
import { visitArtifactCacheWire } from './artifact-cache-wire.js';

const changed = () => new Error('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
const uid = () => process.geteuid?.() ?? process.getuid?.();
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino
  && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode && a.nlink === b.nlink
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
// A description is issued by the placement owner. Keep only its most recent
// exact placement and publish the stamps only after the whole check has joined.
const verified = new WeakMap<ArtifactOutputPlacementDescription, {
  readonly root: string;
  readonly files: ReadonlyMap<string, BigIntStats>;
}>();

/** @internal Point-in-time byte and named-file reproof in a private placement
 * directory. Never writes, adopts resources, returns an execution grant or
 * proves the supplied set includes external/native runtime dependencies. An
 * immutable publisher/lifetime pin and fresh authority remain separate gates. */
export async function assertArtifactOutputPlacementCurrent(root: string, description: ArtifactOutputPlacementDescription): Promise<void> {
  if (!isDescribedArtifactOutputPlacement(description)) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  try {
    if (!isAbsolute(root) || resolve(root) !== root || uid() === undefined || await realpath(root) !== root) throw changed();
    const previous = verified.get(description);
    const stamps = new Map<string, BigIntStats>();
    const files = new Map(description.entries.map(entry => [entry.path, entry]));
    const directories = new Map<string, BigIntStats | undefined>([['', undefined]]);
    for (const entry of description.entries) {
      const segments = entry.path.split('/');
      for (let count = 1; count < segments.length; count++) directories.set(segments.slice(0, count).join('/'), undefined);
    }
    const directory = async (name: string): Promise<void> => {
      const info = await lstat(join(root, name), { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink() || Number(info.uid) !== uid() || (info.mode & 0o777n) !== 0o700n) throw changed();
      const original = directories.get(name);
      if (original && !same(original, info)) throw changed();
      directories.set(name, info);
    };
    const parents = async (name: string): Promise<void> => {
      await directory('');
      const segments = name.split('/');
      for (let count = 1; count < segments.length; count++) await directory(segments.slice(0, count).join('/'));
    };
    await directory('');
    const queue = [''], seenFiles = new Set<string>(), seenDirectories = new Set<string>(['']);
    for (let index = 0; index < queue.length; index++) {
      const name = queue[index]; if (name === undefined) throw changed();
      await directory(name);
      const stream = await opendir(join(root, name), { bufferSize: 1 });
      try {
        for (;;) {
          const entry = await stream.read(); if (!entry) break;
          const path = name ? name + '/' + entry.name : entry.name;
          if (directories.has(path)) {
            if (seenDirectories.has(path)) throw changed();
            await directory(path); seenDirectories.add(path); queue.push(path);
          } else if (files.has(path)) {
            if (seenFiles.has(path) || !entry.isFile()) throw changed();
            seenFiles.add(path);
          } else throw changed();
        }
      } finally { await stream.close(); }
    }
    if (seenFiles.size !== files.size || seenDirectories.size !== directories.size) throw changed();
    for (const entry of description.entries) {
      await parents(entry.path);
      const path = join(root, entry.path);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || Number(before.uid) !== uid() || before.nlink !== 1n
          || (before.mode & 0o777n) !== BigInt(entry.mode) || before.size !== BigInt(entry.bytes)) throw changed();
        const original = previous?.root === root ? previous.files.get(entry.path) : undefined;
        if (!original || !same(original, before)) {
          const hash = createHash('sha256');
          await visitArtifactCacheWire(entry.bytes, description.logicalBytes,
            async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead,
            chunk => { hash.update(chunk); });
          if ('sha256:' + hash.digest('hex') !== entry.digest) throw changed();
        }
        const after = await handle.stat({ bigint: true }), named = await lstat(path, { bigint: true });
        if (!after.isFile() || !named.isFile() || !same(before, after) || !same(before, named)) throw changed();
        stamps.set(entry.path, before);
      } finally { await handle.close(); }
      await parents(entry.path);
    }
    for (const name of directories.keys()) await directory(name);
    verified.set(description, { root, files: stamps });
  } catch { verified.delete(description); throw changed(); }
}
