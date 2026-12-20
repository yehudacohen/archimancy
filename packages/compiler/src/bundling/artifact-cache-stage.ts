import type { Stats } from 'node:fs';
import { lstat, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const missing = (cause: unknown) => cause instanceof Error && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT';
const same = (first: Stats, second: Stats) => first.dev === second.dev && first.ino === second.ino;

/** @internal Own publication-stage cleanup, not retained-state recovery.
 * Never recurse: a replacement directory, replaced entry or extra member is
 * retained. Metadata comes from this writer's mkdtemp/open descriptors. */
export async function removeOwnArtifactCacheStage(path: string, created: Stats, entry: Stats | undefined): Promise<void> {
  const uid = process.geteuid?.() ?? process.getuid?.();
  if (uid === undefined) return;
  let named: Stats;
  try { named = await lstat(path); } catch (cause) { if (missing(cause)) return; throw cause; }
  if (!created.isDirectory() || created.uid !== uid || (created.mode & 0o777) !== 0o700
    || !same(created, named) || !named.isDirectory() || named.isSymbolicLink() || named.uid !== uid || (named.mode & 0o777) !== 0o700) return;
  if (entry) {
    const member = join(path, 'entry');
    try {
      const current = await lstat(member);
      if (entry.isFile() && entry.uid === uid && same(entry, current) && current.isFile() && !current.isSymbolicLink()
        && current.uid === uid && current.nlink === 1 && (current.mode & 0o777) === 0o600) await unlink(member);
    } catch (cause) { if (!missing(cause)) throw cause; }
  }
  // ENOTEMPTY preserves an inserted/foreign member; the cache caller retains
  // the primary result and never turns cleanup into compilation authority.
  await rmdir(path);
}
