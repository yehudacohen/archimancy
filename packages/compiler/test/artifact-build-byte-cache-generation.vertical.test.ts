// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ArtifactByteCacheEntry, ArtifactByteCacheStore, CompleteArtifactBuildWitness } from '../src/bundling/artifact-build-cache.js';
import type { ArtifactWitnessSnapshot } from '../src/bundling/artifact-build-witnesses.js';

const controls = vi.hoisted(() => ({ before: undefined as undefined | (() => Promise<void>) }));
vi.mock('../src/bundling/artifact-build-witnesses.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/bundling/artifact-build-witnesses.js')>();
  return { ...actual, async revalidateArtifactFileWitnesses(snapshot: ArtifactWitnessSnapshot) {
    await controls.before?.();
    return actual.revalidateArtifactFileWitnesses(snapshot);
  } };
});
import { ArtifactBuildByteCache } from '../src/bundling/artifact-build-cache.js';
import { ArtifactWitnessSession, artifactReadFile } from '../src/bundling/artifact-build-witnesses.js';

afterEach(() => { controls.before = undefined; });
const identity = () => ({ supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) });
const bytes = (value: string) => new TextEncoder().encode(value);
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
function deferred() {
  let resolve: () => void = () => { throw new Error('DEFERRED_NOT_READY'); };
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function mutableWitness(value: CompleteArtifactBuildWitness) {
  const snapshot = value.snapshot;
  return { configurationClosed: value.configurationClosed, resolutionsClosed: value.resolutionsClosed, pluginLoadsClosed: value.pluginLoadsClosed,
    snapshot: { files: snapshot.files.map(row => ({ ...row })), probes: snapshot.probes.map(row => ({ ...row })),
      links: snapshot.links.map(row => ({ ...row })), virtual: snapshot.virtual.map(row => ({ ...row })),
      resolutions: snapshot.resolutions.map(row => ({ ...row })), ineligible: [...snapshot.ineligible] } };
}
function pauseNext() {
  const entered = deferred(), release = deferred();
  controls.before = async () => { controls.before = undefined; entered.resolve(); await release.promise; };
  return { entered: entered.promise, release: release.resolve };
}
async function fixture(use: (value: {
  source: string; output: { path: string; mode: number; contents: Uint8Array };
  evidence(): Promise<ReturnType<typeof mutableWitness>>;
  saved: { key: string; entry: ArtifactByteCacheEntry }[]; store: ArtifactByteCacheStore;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cache-generation-')), source = join(root, 'source.ts');
  await writeFile(source, 'export const neutral=1;');
  const saved: { key: string; entry: ArtifactByteCacheEntry }[] = [];
  const store: ArtifactByteCacheStore = { async read(key) { return saved.find(row => row.key === key)?.entry; },
    async write(key, entry) { saved.push({ key, entry }); } };
  const evidence = async () => {
    const session = new ArtifactWitnessSession();
    await session.run(() => artifactReadFile(source, 'utf8'));
    return mutableWitness({ snapshot: session.snapshot(), configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true });
  };
  try { await use({ source, output: { path: join(root, 'result.mjs'), mode: 0o600, contents: bytes('original-output') }, evidence, saved, store }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

it('publishes one original identity, witness and output snapshot across revalidation', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store), request = identity(), witness = await f.evidence();
    const outputs = [f.output], pause = pauseNext();
    const pending = cache.publish(request, witness, outputs);
    await pause.entered;
    try {
      request.supplierDigest = 'd'.repeat(64); witness.configurationClosed = false; witness.snapshot.files.length = 0;
      f.output.contents.fill(0); f.output.path += '.later'; f.output.mode = 0o777;
      outputs.push({ path: f.output.path, mode: 0o777, contents: bytes('later') });
    } finally { pause.release(); }
    expect(await pending).toBe(true);
    const stored = f.saved[0]?.entry;
    expect(stored?.identity).toEqual(identity());
    expect(stored?.witness.configurationClosed).toBe(true);
    expect(stored?.witness.snapshot.files).toHaveLength(1);
    expect(stored?.outputs).toHaveLength(1);
    expect(stored?.outputs[0]).toMatchObject({ mode: 0o600, contents: bytes('original-output') });
    expect(stored?.outputs[0]?.path).not.toBe(f.output.path);
    expect(Object.isFrozen(request)).toBe(false);
  });
});

it('cannot hide a changed source by clearing caller witnesses during publication', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store), witness = await f.evidence(), pause = pauseNext();
    const pending = cache.publish(identity(), witness, [f.output]);
    await pause.entered;
    try { await writeFile(f.source, 'export const neutral=2;'); witness.snapshot.files.length = 0; }
    finally { pause.release(); }
    expect(await pending).toBe(false); expect(f.saved).toHaveLength(0);
  });
});

it('binds a lookup identity before an asynchronous store read', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store);
    expect(await cache.publish(identity(), await f.evidence(), [f.output])).toBe(true);
    const entered = deferred(), release = deferred(), originalRead = f.store.read;
    f.store.read = async key => { const selected = await originalRead(key); entered.resolve(); await release.promise; return selected; };
    const request = identity(), pending = cache.lookup(request, f.evidence);
    await entered.promise;
    try { request.supplierDigest = 'd'.repeat(64); } finally { release.resolve(); }
    const result = await pending;
    expect(result.hit).toBe(true);
    if (!result.hit) throw new Error('ORIGINAL_LOOKUP_NOT_BOUND');
    expect(result.outputs[0]?.contents).toEqual(bytes('original-output'));
  });
});

it('does not adopt a store output changed while the producer replay is awaited', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store);
    expect(await cache.publish(identity(), await f.evidence(), [f.output])).toBe(true);
    const first = f.saved[0]; if (!first) throw new Error('MISSING_CACHE_ENTRY');
    const mutable = { identity: { ...first.entry.identity }, witness: mutableWitness(first.entry.witness),
      outputs: first.entry.outputs.map(row => ({ ...row, contents: new Uint8Array(row.contents) })) };
    first.entry = mutable;
    const entered = deferred(), release = deferred();
    const pending = cache.lookup(identity(), async () => { entered.resolve(); await release.promise; return f.evidence(); });
    await entered.promise;
    try {
      const output = mutable.outputs[0]; if (!output) throw new Error('MISSING_OUTPUT');
      output.contents = bytes('later-output'); output.digest = digest(output.contents); output.path += '.later';
    } finally { release.resolve(); }
    const result = await pending;
    expect(result.hit).toBe(true);
    if (!result.hit) throw new Error('ORIGINAL_STORE_SNAPSHOT_LOST');
    expect(result.outputs[0]?.contents).toEqual(bytes('original-output'));
    expect(result.outputs[0]?.path).toBe(f.output.path);
  });
});

it('cannot hide a file change by mutating the fresh replay witness during its revalidation', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store);
    expect(await cache.publish(identity(), await f.evidence(), [f.output])).toBe(true);
    const fresh = await f.evidence(), entered = deferred(), release = deferred(); let calls = 0;
    controls.before = async () => { if (++calls === 2) { entered.resolve(); await release.promise; } };
    const pending = cache.lookup(identity(), async () => fresh);
    await entered.promise;
    try { await writeFile(f.source, 'export const neutral=2;'); fresh.snapshot.files.length = 0; }
    finally { release.resolve(); }
    expect((await pending).hit).toBe(false);
    expect(await readFile(f.source, 'utf8')).toBe('export const neutral=2;');
  });
});

it('keeps incomplete closure cold-only without starting file revalidation or store publication', async () => {
  await fixture(async f => {
    const cache = new ArtifactBuildByteCache(f.store), witness = await f.evidence(); let calls = 0;
    controls.before = async () => { calls++; };
    expect(await cache.publish(identity(), { ...witness, configurationClosed: false }, [f.output])).toBe(false);
    expect(calls).toBe(0); expect(f.saved).toHaveLength(0);
  });
});
