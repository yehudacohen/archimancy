import { constants, type Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { assertLocalDevReactiveWriterWritable, localDevReactiveBuildOwnerIdentity } from '../bundling/local-dev-reactive-build-owner.js';
import { readArtifactCacheWire } from '../bundling/artifact-cache-wire.js';

interface OwnedControl { readonly stat: Stats; readonly digest: string; }
const controls = new WeakMap<object, Map<string, OwnedControl>>();
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const valid = (s: Stats) => s.isFile() && !s.isSymbolicLink() && s.uid === process.geteuid?.() && s.nlink === 1 && (s.mode & 0o777) === 0o600;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fail = () => Error('SHARED_RUNTIME_CONTAINER_CONTROL_CHANGED');

/** Fixed emitter control files only. A warm writer may replace ONLY the exact
 * inode/bytes it previously created; no pathname adoption, chmod, unlink or
 * publisher-object mutation. The caller must first exclude immutable roots. */
export async function writeGeneratedRuntimeControlFile(path: string, text: string): Promise<void> {
  assertLocalDevReactiveWriterWritable();
  const owner = localDevReactiveBuildOwnerIdentity(), known = owner ? controls.get(owner)?.get(path) : undefined;
  const contents = Buffer.from(text);
  if (contents.length > 1024 * 1024) throw fail();
  // A missing known inode is a refusal, never creation under an old claim.
  // Cold emission into an earlier output directory rewrites its own control
  // file in place; a warm writer never adopts a file it did not create.
  const fd = known
    ? await open(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    : await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | (owner ? constants.O_EXCL : constants.O_TRUNC), 0o600);
  let committed: Stats | undefined;
  try {
    const before = await fd.stat(), named = await lstat(path);
    if (!valid(before) || !same(before, named)) throw fail();
    if (known) {
      if (!same(known.stat, before)) throw fail();
      const previous = await readArtifactCacheWire(before.size, 1024 * 1024,
        async (buffer, length) => (await fd.read(buffer, 0, length, null)).bytesRead);
      if (hash(previous) !== known.digest || !same(before, await fd.stat()) || !same(before, await lstat(path))) throw fail();
      assertLocalDevReactiveWriterWritable();
      await fd.truncate(0);
    } else if (before.size !== 0) throw fail();
    for (let offset = 0; offset < contents.length;) {
      assertLocalDevReactiveWriterWritable();
      const result = await fd.write(contents, offset, contents.length - offset, offset);
      if (!result.bytesWritten) throw fail(); offset += result.bytesWritten;
    }
    await fd.sync();
    committed = await fd.stat();
    if (!valid(committed) || committed.size !== contents.length || !same(committed, await lstat(path))) throw fail();
  } finally { await fd.close(); }
  // A sync/close failure never commits a new expected preimage.
  if (owner && committed) {
    let rows = controls.get(owner); if (!rows) { rows = new Map(); controls.set(owner, rows); }
    rows.set(path, { stat: committed, digest: hash(contents) });
  }
}
