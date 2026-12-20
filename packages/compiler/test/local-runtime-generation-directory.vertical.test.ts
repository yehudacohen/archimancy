import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { createLocalRuntimeGenerationDirectory } from '../src/pipeline/local-runtime-generation-directory.js';

it('keeps issued bytes intact when the same content key is emitted again', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-directory-')));
  try {
    const first = await createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64));
    await writeFile(join(first, 'runtime.mjs'), 'first-issued-bytes', { flag: 'wx', mode: 0o600 });
    const second = await createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64));
    await writeFile(join(second, 'runtime.mjs'), 'new-emission', { mode: 0o600 });
    expect(first).not.toBe(second); expect(dirname(first)).toBe(join(root, 'runtime'));
    expect(await readFile(join(first, 'runtime.mjs'), 'utf8')).toBe('first-issued-bytes');
    expect(await readFile(join(second, 'runtime.mjs'), 'utf8')).toBe('new-emission');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('does not write through a foreign runtime symlink', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-link-')));
  const foreign = await realpath(await mkdtemp(join(tmpdir(), 'neutral-foreign-generation-')));
  try {
    await writeFile(join(foreign, 'marker'), 'foreign'); await symlink(foreign, join(root, 'runtime'));
    await expect(createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64))).rejects.toThrow('DIRECTORY_INVALID');
    expect(await readdir(foreign)).toEqual(['marker']);
    expect(await readFile(join(foreign, 'marker'), 'utf8')).toBe('foreign');
  } finally { await rm(root, { recursive: true, force: true }); await rm(foreign, { recursive: true, force: true }); }
});
it('refuses a weak private root and an invalid key before creating output', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-mode-')));
  try {
    await chmod(root, 0o755);
    await expect(createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64))).rejects.toThrow('DIRECTORY_INVALID');
    await chmod(root, 0o700);
    await expect(createLocalRuntimeGenerationDirectory(root, '../escape')).rejects.toThrow('DIRECTORY_INVALID');
    await expect(access(join(root, 'runtime'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('never opens a legacy same-key directory for writing', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-existing-')));
  try {
    const legacy = join(root, 'runtime', 'a'.repeat(64)); await mkdir(legacy, { recursive: true, mode: 0o700 });
    await writeFile(join(legacy, 'runtime.mjs'), 'legacy-owned-bytes');
    const fresh = await createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64));
    expect(fresh).not.toBe(legacy); expect(await readdir(legacy)).toEqual(['runtime.mjs']);
    expect(await readFile(join(legacy, 'runtime.mjs'), 'utf8')).toBe('legacy-owned-bytes');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('names a missing private root without creating it or exposing its path', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-missing-')));
  const missing = join(parent, 'private-root');
  try {
    await expect(createLocalRuntimeGenerationDirectory(missing, 'a'.repeat(64)))
      .rejects.toThrow(/^LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID$/u);
    expect(await readdir(parent)).toEqual([]);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
it('refuses a linked caller root before touching the target', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-root-link-')));
  const target = join(parent, 'target'), linked = join(parent, 'linked');
  try {
    await mkdir(target, { mode: 0o700 }); await writeFile(join(target, 'marker'), 'keep-target');
    await symlink(target, linked);
    await expect(createLocalRuntimeGenerationDirectory(linked, 'a'.repeat(64))).rejects.toThrow('DIRECTORY_INVALID');
    expect(await readdir(target)).toEqual(['marker']);
    expect(await readFile(join(target, 'marker'), 'utf8')).toBe('keep-target');
  } finally { await rm(parent, { recursive: true, force: true }); }
});
it('allocates distinct owned private paths for concurrent same-key misses', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-concurrent-')));
  try {
    const outputs = await Promise.all(Array.from({ length: 8 }, () => createLocalRuntimeGenerationDirectory(root, 'a'.repeat(64))));
    expect(new Set(outputs).size).toBe(outputs.length);
    await Promise.all(outputs.map(async (output, index) => {
      const info = await lstat(output);
      expect(info.mode & 0o777).toBe(0o700); expect(info.uid).toBe(process.getuid?.());
      await writeFile(join(output, 'runtime.mjs'), `issued-${index}`, { flag: 'wx', mode: 0o600 });
    }));
    for (const [index, output] of outputs.entries()) expect(await readFile(join(output, 'runtime.mjs'), 'utf8')).toBe(`issued-${index}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});
