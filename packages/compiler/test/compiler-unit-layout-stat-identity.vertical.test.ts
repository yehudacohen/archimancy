import { chmod, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureLayoutStatIdentity, sameLayoutStatIdentity } from '../src/bundling/compiler-execution-unit.js';

// The Local warm compiler may stand an unchanged stat identity in for the full
// installation layout walk. Any doubt falls back to the full walk.
it('matches only when device, inode, size, mtime and ctime of every observed entry are unchanged', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-layout-identity-')));
  try {
    const directory = join(root, 'node_modules', 'neutral-package'), manifest = join(directory, 'package.json');
    await mkdir(directory, { recursive: true });
    await writeFile(manifest, '{"name":"neutral-package","version":"1.0.0"}');
    const identity = await captureLayoutStatIdentity([root, directory, manifest]);
    if (!identity) throw new Error('NEUTRAL_IDENTITY_REQUIRED');
    expect(await sameLayoutStatIdentity(identity)).toBe(true);

    // Only the change time moves (same mode, same bytes, same mtime): fall back.
    await chmod(manifest, 0o644);
    expect(await sameLayoutStatIdentity(identity)).toBe(false);

    const refreshed = await captureLayoutStatIdentity([root, directory, manifest]);
    if (!refreshed) throw new Error('NEUTRAL_IDENTITY_REQUIRED');
    expect(await sameLayoutStatIdentity(refreshed)).toBe(true);
    // A new entry in an observed directory changes that directory's identity.
    await writeFile(join(directory, 'added.js'), 'export {};');
    expect(await sameLayoutStatIdentity(refreshed)).toBe(false);

    const again = await captureLayoutStatIdentity([manifest]);
    if (!again) throw new Error('NEUTRAL_IDENTITY_REQUIRED');
    await utimes(manifest, new Date(0), new Date(0));
    expect(await sameLayoutStatIdentity(again)).toBe(false);
    // An entry that disappears is a doubt, never a match; so is an empty identity.
    await rm(manifest);
    expect(await sameLayoutStatIdentity(again)).toBe(false);
    expect(await sameLayoutStatIdentity([])).toBe(false);
    // An entry the walk found absent (an optional namespace) must stay absent.
    const absent = await captureLayoutStatIdentity([directory, manifest]);
    if (!absent) throw new Error('NEUTRAL_IDENTITY_REQUIRED');
    expect(await sameLayoutStatIdentity(absent)).toBe(true);
    await writeFile(manifest, '{}');
    expect(await sameLayoutStatIdentity(absent)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
