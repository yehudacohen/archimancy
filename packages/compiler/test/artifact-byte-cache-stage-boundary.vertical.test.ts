import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Stats } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { ArtifactBuildByteCache, completeArtifactWitness } from '../src/bundling/artifact-build-cache.js';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { createPrivateArtifactByteCacheStore } from '../src/bundling/artifact-byte-cache-store.js';

// Real store/publication/cleanup. The wrapper only inserts an owned test file
// labelled foreign-to-the-cache-writer before its actual cleanup function.
const probe = vi.hoisted(() => {
  const stages: string[] = [];
  return { calls: 0, stages };
});
vi.mock('../src/bundling/artifact-cache-stage.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-stage.js')>();
  return { ...actual, async removeOwnArtifactCacheStage(path: string, directory: Stats, entry: Stats | undefined) {
    probe.calls++; probe.stages.push(path); await writeFile(join(path, 'foreign'), 'keep-neutral');
    return actual.removeOwnArtifactCacheStage(path, directory, entry);
  } };
});
it('actual publication keeps foreign stage contents, releases only its lock and never prunes them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cache-stage-boundary-'));
  try {
    const cacheRoot = join(root, 'cache'), cache = new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(cacheRoot));
    const identity = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
    const witness = completeArtifactWitness(new ArtifactWitnessSession(), { configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true });
    const output = { path: join(root, 'neutral.mjs'), mode: 0o600, contents: Buffer.from('export const neutral=1;') };
    expect(await cache.publish(identity, witness, [output])).toBe(true); expect(probe.calls).toBe(2);
    for (const stage of probe.stages) expect(await readFile(join(stage, 'foreign'), 'utf8')).toBe('keep-neutral');
    expect((await readdir(cacheRoot)).includes('.write-lock')).toBe(false);
    expect(await cache.publish({ ...identity, generatedInputsDigest: 'd'.repeat(64) }, witness, [output])).toBe(false);
    for (const stage of probe.stages) expect(await readFile(join(stage, 'foreign'), 'utf8')).toBe('keep-neutral');
  } finally { await rm(root, { recursive: true, force: true }); }
});
