// Real filesystem directory custody only; no compiler child or provider runs.
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import {
  allocateLocalRuntimeGeneration, assertAllocatedLocalRuntimeGenerationCurrent,
  assertCompletedLocalRuntimeGenerationDirectoryCurrent, completeAllocatedLocalRuntimeGeneration,
} from '../src/pipeline/local-runtime-generation-directory.js';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-allocation-')));
  const allocation = await allocateLocalRuntimeGeneration(root, 'a'.repeat(64));
  return { root, allocation, close: () => rm(root, { recursive: true, force: true }) };
}

it('retains prospective ancestry while sibling allocations and emitted files change timestamps', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'neutral runtime', { mode: 0o600 });
    const sibling = await allocateLocalRuntimeGeneration(f.root, 'a'.repeat(64));
    expect(sibling.directory).not.toBe(f.allocation.directory); expect(Object.isFrozen(f.allocation)).toBe(true);
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(f.allocation)).resolves.toBeUndefined();
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(sibling)).resolves.toBeUndefined();
  } finally { await f.close(); }
});

it('refuses structural, inherited and trapping copies without inspecting receipt fields', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const proxy = new Proxy(f.allocation, { get() { reads++; throw new Error('RECEIPT_FIELDS_MUST_NOT_BE_READ'); } });
    for (const copied of [{ ...f.allocation }, Object.create(f.allocation), proxy]) {
      await expect(assertAllocatedLocalRuntimeGenerationCurrent(copied)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
    }
    expect(reads).toBe(0);
    await expect(assertCompletedLocalRuntimeGenerationDirectoryCurrent(f.allocation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
  } finally { await f.close(); }
});

it('refuses a replacement generation at the same path and preserves both old and replacement bytes', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.allocation.directory, 'old'), 'old-owned');
    const moved = f.allocation.directory + '-retained'; await rename(f.allocation.directory, moved);
    await mkdir(f.allocation.directory, { mode: 0o700 }); await writeFile(join(f.allocation.directory, 'new'), 'foreign-replacement');
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(f.allocation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
    expect(await readFile(join(moved, 'old'), 'utf8')).toBe('old-owned');
    expect(await readFile(join(f.allocation.directory, 'new'), 'utf8')).toBe('foreign-replacement');
  } finally { await f.close(); }
});

it('refuses a replaced runtime parent even if the same generation inode is moved beneath it', async () => {
  const f = await fixture();
  try {
    const parent = join(f.root, 'runtime'), saved = join(f.root, 'saved-runtime');
    await rename(parent, saved); await mkdir(parent, { mode: 0o700 });
    const name = f.allocation.directory.slice(parent.length + 1); await rename(join(saved, name), f.allocation.directory);
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(f.allocation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
  } finally { await f.close(); }
});

it('refuses weakened or linked generation directories without following or modifying the target', async () => {
  const f = await fixture(); const target = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-foreign-')));
  try {
    await chmod(f.allocation.directory, 0o755);
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(f.allocation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
    await chmod(f.allocation.directory, 0o700); await rename(f.allocation.directory, f.allocation.directory + '-saved');
    await writeFile(join(target, 'marker'), 'preserve-foreign'); await symlink(target, f.allocation.directory);
    await expect(assertAllocatedLocalRuntimeGenerationCurrent(f.allocation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
    expect(await readFile(join(target, 'marker'), 'utf8')).toBe('preserve-foreign');
  } finally { await f.close(); await rm(target, { recursive: true, force: true }); }
});

it('refuses a forged writer before touching a missing allocated directory and never issues a completed token', async () => {
  const f = await fixture();
  try {
    await rm(f.allocation.directory, { recursive: true });
    await expect(completeAllocatedLocalRuntimeGeneration(f.allocation, { directory: f.allocation.directory }))
      .rejects.toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    await expect(assertCompletedLocalRuntimeGenerationDirectoryCurrent({ directory: f.allocation.directory }))
      .rejects.toThrow('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
  } finally { await f.close(); }
});
