import { appendFile, chmod, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { describeArtifactOutputPlacement } from '../src/bundling/artifact-output-placement.js';
import { assertArtifactOutputPlacementCurrent } from '../src/bundling/artifact-output-reproof.js';

const probe = vi.hoisted((): { calls: number; bytes: number; mutate?: (() => Promise<void>) | undefined } => ({ calls: 0, bytes: 0 }));
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, async visitArtifactCacheWire(expected: number, maximum: number, read: (buffer: Buffer, length: number) => Promise<number>, consume: (chunk: Buffer) => void) {
    probe.calls++; let first = true;
    await actual.visitArtifactCacheWire(expected, maximum, async (buffer, length) => {
      const count = await read(buffer, length); probe.bytes += count;
      if (first) { first = false; await probe.mutate?.(); }
      return count;
    }, consume);
  } };
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'neutral-artifact-placement-'));
  const root = join(home, 'placed'); await mkdir(root, { mode: 0o700 });
  const path = join(root, 'runtime.mjs'), contents = Buffer.alloc(2 * 65536 + 7, 65);
  await writeFile(path, contents, { mode: 0o600 });
  const description = describeArtifactOutputPlacement(root, path, [{ path, contents, mode: 0o600 }]);
  return { home, root: realpathSync(root), path, contents, description, close: () => rm(home, { recursive: true, force: true }) };
}

it('re-proves actual bounded bytes at a different private generation location without writing anything', async () => {
  const f = await fixture();
  try {
    const other = join(f.home, 'other'); await mkdir(other, { mode: 0o700 });
    await writeFile(join(other, 'runtime.mjs'), f.contents, { mode: 0o600 });
    await mkdir(join(other, 'assets'), { mode: 0o700 });
    const asset = Buffer.from('{"neutral":true}'); await writeFile(join(other, 'assets/schema.json'), asset, { mode: 0o644 });
    const complete = describeArtifactOutputPlacement(f.root, f.path, [
      { path: f.path, contents: f.contents, mode: 0o600 },
      { path: join(f.root, 'assets/schema.json'), contents: asset, mode: 0o644 },
    ]);
    const before = await readFile(join(other, 'runtime.mjs'));
    await expect(assertArtifactOutputPlacementCurrent(other, complete)).resolves.toBeUndefined();
    expect(await readFile(join(other, 'runtime.mjs'))).toEqual(before);
  } finally { await f.close(); }
});

it('refuses copied descriptions before any descriptor consumption', async () => {
  const f = await fixture();
  try {
    probe.calls = 0;
    await expect(assertArtifactOutputPlacementCurrent('/nonexistent-neutral-placement', { ...f.description })).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
    expect(probe.calls).toBe(0);
  } finally { await f.close(); }
});

it('rejects changed bytes, permissions, extra members and missing output while preserving all files', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, Buffer.alloc(f.contents.byteLength, 66));
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    await writeFile(f.path, f.contents);
    await appendFile(f.path, 'changed');
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    await writeFile(f.path, f.contents); await chmod(f.path, 0o644);
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    await chmod(f.path, 0o600); const extra = join(f.root, 'foreign.txt'); await writeFile(extra, 'preserve');
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect(await readFile(extra, 'utf8')).toBe('preserve');
    await rm(extra); await rename(f.path, join(f.home, 'retained.mjs'));
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect(await readFile(join(f.home, 'retained.mjs'))).toEqual(f.contents);
  } finally { await f.close(); }
});

it('refuses linked files and a linked root even if their bytes and modes match', async () => {
  const f = await fixture();
  try {
    await link(f.path, join(f.home, 'same-inode.mjs'));
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    await rm(join(f.home, 'same-inode.mjs'));
    const linkRoot = join(f.home, 'link-root'); await symlink(f.root, linkRoot);
    await expect(assertArtifactOutputPlacementCurrent(linkRoot, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    await rename(f.path, join(f.home, 'source.mjs')); await symlink(join(f.home, 'source.mjs'), f.path);
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
  } finally { await f.close(); }
});

it('detects growth during the real descriptor read after consuming at most the captured size plus one', async () => {
  const f = await fixture();
  try {
    probe.calls = 0; probe.bytes = 0; probe.mutate = () => appendFile(f.path, Buffer.alloc(1024 * 1024));
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect(probe.calls).toBe(1); expect(probe.bytes).toBe(f.contents.byteLength + 1);
  } finally { probe.mutate = undefined; await f.close(); }
});

it('detects a same-byte inode replacement or an extra member arriving during the read', async () => {
  const f = await fixture();
  try {
    probe.mutate = async () => { await rename(f.path, join(f.home, 'original.mjs')); await writeFile(f.path, f.contents, { mode: 0o600 }); };
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect(await readFile(join(f.home, 'original.mjs'))).toEqual(f.contents);
    probe.mutate = () => writeFile(join(f.root, 'late-extra'), 'preserve');
    await expect(assertArtifactOutputPlacementCurrent(f.root, f.description)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect(await readFile(join(f.root, 'late-extra'), 'utf8')).toBe('preserve');
  } finally { probe.mutate = undefined; await f.close(); }
});
