import { chmod, lstat, mkdir, mkdtemp, open, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { removeOwnArtifactCacheStage } from '../src/bundling/artifact-cache-stage.js';

async function fixture(use: (root: string, stage: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cache-stage-')), stage = await mkdtemp(join(root, '.stage-'));
  try { await use(root, stage); } finally { await rm(root, { recursive: true, force: true }); }
}
async function entry(stage: string) {
  const handle = await open(join(stage, 'entry'), 'wx', 0o600);
  try { await handle.writeFile('owned-neutral'); return await handle.stat(); } finally { await handle.close(); }
}
it('removes only its original entry and empty owned directory', async () => {
  await fixture(async (_root, stage) => {
    await removeOwnArtifactCacheStage(stage, await lstat(stage), await entry(stage));
    await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
it('preserves a foreign directory at the former stage name', async () => {
  await fixture(async (root, stage) => {
    const identity = await lstat(stage); await entry(stage); await rename(stage, join(root, 'parked-own-stage'));
    await mkdir(stage, { mode: 0o700 }); const replacement = await lstat(stage);
    await removeOwnArtifactCacheStage(stage, identity, undefined);
    expect((await lstat(stage)).ino).toBe(replacement.ino);
    await writeFile(join(stage, 'foreign'), 'keep-neutral');
    await removeOwnArtifactCacheStage(stage, identity, undefined);
    expect(await readFile(join(stage, 'foreign'), 'utf8')).toBe('keep-neutral');
    expect(await readFile(join(root, 'parked-own-stage', 'entry'), 'utf8')).toBe('owned-neutral');
  });
});
it('keeps inserted members and leaves the nonempty stage', async () => {
  await fixture(async (_root, stage) => {
    const identity = await lstat(stage), file = await entry(stage);
    await writeFile(join(stage, 'foreign'), 'keep-neutral');
    await expect(removeOwnArtifactCacheStage(stage, identity, file)).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    expect(await readFile(join(stage, 'foreign'), 'utf8')).toBe('keep-neutral');
    await expect(lstat(join(stage, 'entry'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
it('keeps a replacement entry inode and a symlink directory', async () => {
  await fixture(async (root, stage) => {
    const identity = await lstat(stage), file = await entry(stage);
    await rename(join(stage, 'entry'), join(root, 'parked-own-entry')); await writeFile(join(stage, 'entry'), 'replacement', { mode: 0o600 });
    await expect(removeOwnArtifactCacheStage(stage, identity, file)).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    expect(await readFile(join(stage, 'entry'), 'utf8')).toBe('replacement');
    await rename(stage, join(root, 'parked-own-directory')); await symlink(join(root, 'parked-own-directory'), stage);
    await removeOwnArtifactCacheStage(stage, identity, file);
    expect((await lstat(stage)).isSymbolicLink()).toBe(true);
  });
});
it('refuses cleanup when stage permissions changed', async () => {
  await fixture(async (_root, stage) => {
    const identity = await lstat(stage), file = await entry(stage); await chmod(stage, 0o755);
    await removeOwnArtifactCacheStage(stage, identity, file);
    expect(await readFile(join(stage, 'entry'), 'utf8')).toBe('owned-neutral');
  });
});
