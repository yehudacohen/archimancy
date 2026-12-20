import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { visitArtifactCacheDirectory } from '../src/bundling/artifact-cache-directory.js';
import { expect, it, vi } from 'vitest';
import { ArtifactBuildByteCache, completeArtifactWitness } from '../src/bundling/artifact-build-cache.js';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { createPrivateArtifactByteCacheStore } from '../src/bundling/artifact-byte-cache-store.js';

// Actual store + real directory descriptor; count only actual requested names.
const probe = vi.hoisted(() => ({ calls: 0, reads: 0, inspected: 0 }));
vi.mock('../src/bundling/artifact-cache-directory.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-directory.js')>();
  return { ...actual, async visitArtifactCacheDirectory(maximum: number, read: () => Promise<string | undefined>, inspect: (name: string) => Promise<void>) {
    probe.calls++;
    return actual.visitArtifactCacheDirectory(maximum, async () => { probe.reads++; return read(); }, async name => { probe.inspected++; await inspect(name); });
  } };
});
const identity = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
async function fixture(use: (root: string, cacheRoot: string, cache: ArtifactBuildByteCache) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cache-directory-')), cacheRoot = join(root, 'cache');
  try {
    await writeFile(join(root, 'marker'), 'own-root');
    const store = createPrivateArtifactByteCacheStore(cacheRoot, { maximumEntryBytes: 65536, maximumStoredBytes: 262144, maximumEntries: 2 });
    const cache = new ArtifactBuildByteCache(store);
    await store.read('0'.repeat(64)); probe.calls = 0; probe.reads = 0; probe.inspected = 0;
    await use(root, cacheRoot, cache);
  } finally { await rm(root, { recursive: true, force: true }); }
}
const witness = () => completeArtifactWitness(new ArtifactWitnessSession(), { configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true });
const output = (root: string) => [{ path: join(root, 'neutral.mjs'), mode: 0o600, contents: Buffer.from('export const neutral=1;') }];
it('stops real directory intake at quota plus one key and its own lock', async () => {
  await fixture(async (root, cacheRoot, cache) => {
    for (const digit of ['1', '2', '3']) await writeFile(join(cacheRoot, digit.repeat(64) + '.json'), '{}', { mode: 0o600 });
    expect(await cache.publish(identity, witness(), output(root))).toBe(false);
    expect(probe.calls).toBe(1); expect(probe.reads).toBeLessThanOrEqual(4); expect(probe.inspected).toBe(2);
    expect((await readdir(cacheRoot)).includes('.write-lock')).toBe(false);
    expect(await readFile(join(cacheRoot, '3'.repeat(64) + '.json'), 'utf8')).toBe('{}');
  });
});
it('unknown directory members disable writes without deletion', async () => {
  await fixture(async (root, cacheRoot, cache) => {
    await writeFile(join(cacheRoot, 'foreign'), 'keep-neutral', { mode: 0o600 });
    expect(await cache.publish(identity, witness(), output(root))).toBe(false);
    expect(probe.calls).toBe(1); expect(await readFile(join(cacheRoot, 'foreign'), 'utf8')).toBe('keep-neutral');
    expect((await readdir(cacheRoot)).includes('.write-lock')).toBe(false);
  });
});
it('still permits owned-key replacement at the exact entry quota', async () => {
  await fixture(async (root, _cacheRoot, cache) => {
    const second = { ...identity, generatedInputsDigest: 'd'.repeat(64) };
    expect(await cache.publish(identity, witness(), output(root))).toBe(true);
    expect(await cache.publish(second, witness(), output(root))).toBe(true);
    expect(await cache.publish(identity, witness(), output(root))).toBe(true);
    expect((await cache.lookup(identity, async () => witness())).hit).toBe(true);
  });
});

it('preserves a zero-byte existing key instead of treating it as an absent entry', async () => {
  await fixture(async (root, cacheRoot, cache) => {
    const key = createHash('sha256').update(JSON.stringify([identity.supplierDigest, identity.optionsDigest, identity.generatedInputsDigest])).digest('hex');
    const path = join(cacheRoot, key + '.json'); await writeFile(path, Buffer.alloc(0), { mode: 0o600 });
    expect(await cache.publish(identity, witness(), output(root))).toBe(false);
    expect(await readFile(path)).toEqual(Buffer.alloc(0));
    expect((await readdir(cacheRoot)).includes('.write-lock')).toBe(false);
  });
});
it('duplicate lock markers cannot make descriptor intake unbounded', async () => {
  let calls = 0;
  await expect(visitArtifactCacheDirectory(2, async () => { calls++; return calls <= 2 ? '.write-lock' : undefined; }, async () => {})).rejects.toThrow('Artifact byte cache custody');
  expect(calls).toBe(2);
});
