import { appendFile, lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ArtifactBuildByteCache, completeArtifactWitness } from '../src/bundling/artifact-build-cache.js';
import { ArtifactWitnessSession, artifactReadFile } from '../src/bundling/artifact-build-witnesses.js';
import { createPrivateArtifactByteCacheStore } from '../src/bundling/artifact-byte-cache-store.js';

// Actual store/codec/cache and real descriptor I/O. The wrapper only schedules
// an owned fixture mutation at the first descriptor chunk and counts bytes.
const probe = vi.hoisted((): { calls: number; consumed: number; expected: number; mutate: (() => Promise<void>) | undefined } =>
  ({ calls: 0, consumed: 0, expected: 0, mutate: undefined }));
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, async readArtifactCacheWire(expected: number, maximum: number, read: (buffer: Buffer, length: number) => Promise<number>) {
    probe.calls++; probe.expected = expected; let first = true;
    return actual.readArtifactCacheWire(expected, maximum, async (buffer, length) => {
      const count = await read(buffer, length); probe.consumed += count;
      if (first) { first = false; await probe.mutate?.(); }
      return count;
    });
  } };
});

it('the actual private-store read stops growth before codec allocation and falls back to a clean miss', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cache-read-boundary-'));
  try {
    const source = join(root, 'input.ts'); await writeFile(source, 'export const neutral = 1;');
    const witness = async () => {
      const session = new ArtifactWitnessSession(); await session.run(() => artifactReadFile(source, 'utf8'));
      return completeArtifactWitness(session, { configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true });
    };
    const cacheRoot = join(root, 'cache'), cache = new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(cacheRoot));
    const identity = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
    const contents = Buffer.from('export const neutral = "' + 'x'.repeat(80_000) + '";');
    expect(await cache.publish(identity, await witness(), [{ path: join(root, 'output.mjs'), mode: 0o600, contents }])).toBe(true);
    expect((await cache.lookup(identity, () => witness())).hit).toBe(true);
    // The current store reads a small manifest followed by its separate digest-addressed body.
    expect(probe.calls).toBe(2); expect(probe.expected).toBe(contents.length);
    const names = (await readdir(cacheRoot)).filter(name => /^[a-f0-9]{64}\.json$/u.test(name));
    expect(names).toHaveLength(1); const name = names[0]; if (!name) throw Error('NEUTRAL_CACHE_ENTRY_MISSING');
    const manifest = join(cacheRoot, name), manifestBytes = (await lstat(manifest)).size;
    probe.calls = 0; probe.consumed = 0; probe.mutate = () => appendFile(manifest, Buffer.alloc(1024 * 1024, 88));
    expect(await cache.lookup(identity, () => witness())).toMatchObject({ hit: false, reason: 'read-indeterminate' });
    expect(probe.calls).toBe(1); expect(probe.expected).toBe(manifestBytes);
    expect(probe.consumed).toBe(manifestBytes + 1);
  } finally { probe.mutate = undefined; await rm(root, { recursive: true, force: true }); }
});
