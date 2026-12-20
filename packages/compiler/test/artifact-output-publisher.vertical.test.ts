import type { ArtifactBuildOutput } from '../src/bundling/artifact-build-cache.js';
import { mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';
import { describeArtifactOutputPlacement } from '../src/bundling/artifact-output-placement.js';
import * as cacheWire from '../src/bundling/artifact-cache-wire.js';

const probe = vi.hoisted((): { run?: (() => Promise<void>) | undefined } => ({}));
vi.mock('../src/bundling/artifact-output-reproof.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-output-reproof.js')>();
  return { ...actual, async assertArtifactOutputPlacementCurrent(...args: Parameters<typeof actual.assertArtifactOutputPlacementCurrent>) {
    if (probe.run) { const run = probe.run; probe.run = undefined; await run(); }
    return actual.assertArtifactOutputPlacementCurrent(...args);
  } };
});

const outputs = (root: string) => [
  { path: join(root, 'runtime.mjs'), mode: 0o600, contents: Buffer.from('export const neutral=1;') },
  { path: join(root, 'assets/schema.json'), mode: 0o644, contents: Buffer.from('{"neutral":true}') },
] satisfies [ArtifactBuildOutput, ArtifactBuildOutput];
async function fixture(policy?: Parameters<typeof createPrivateArtifactOutputPublisher>[1]) {
  const home = await mkdtemp(join(tmpdir(), 'neutral-output-publication-')), root = join(home, 'cache');
  const publisher = await createPrivateArtifactOutputPublisher(root, policy);
  return { home, root, publisher, async close() { probe.run = undefined; await publisher.close(); await rm(home, { recursive: true, force: true }); } };
}

it('publishes a complete immutable set and preserves its physical path across generations and a new publisher lifetime', async () => {
  const f = await fixture();
  try {
    const first = await f.publisher.publish('/private/input-one', '/private/input-one/runtime.mjs', outputs('/private/input-one'));
    const second = await f.publisher.publish('/private/input-two', '/private/input-two/runtime.mjs', outputs('/private/input-two'));
    expect(second).toEqual(first);
    expect(await readFile(first.entrypoint, 'utf8')).toBe('export const neutral=1;');
    const pin = await f.publisher.pin(first); await pin.assertCurrent();
    await expect(f.publisher.close()).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_PINNED');
    await pin.assertCurrent(); pin.release(); pin.release();
    await expect(pin.assertCurrent()).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    await f.publisher.close();
    const successor = await createPrivateArtifactOutputPublisher(f.root);
    try {
      const description = describeArtifactOutputPlacement('/private/input-three', '/private/input-three/runtime.mjs', outputs('/private/input-three'));
      const found = await successor.find(description.entrypoint, description.entries);
      expect(found).toEqual(first);
      expect(await successor.find(description.entrypoint,
        description.entries.map(row => ({ ...row, digest: 'sha256:' + 'a'.repeat(64) })))).toBeUndefined();
      expect(await readdir(f.root)).toHaveLength(3);
    }
    finally { await successor.close(); }
  } finally { await f.close(); }
});

it('snapshots caller bytes before async work and serializes concurrent equal publications', async () => {
  const f = await fixture();
  try {
    const source = outputs('/private/input');
    const one = f.publisher.publish('/private/input', '/private/input/runtime.mjs', source);
    source[0].contents.fill(88);
    const [first, second] = await Promise.all([one, f.publisher.publish('/private/other', '/private/other/runtime.mjs', outputs('/private/other'))]);
    expect(second).toEqual(first); expect(await readFile(first.entrypoint, 'utf8')).toBe('export const neutral=1;');
    expect((await readdir(f.root)).filter(name => name.startsWith('object-'))).toHaveLength(1);
  } finally { await f.close(); }
});

it('refuses copied placement references and detects asset tampering under a pin', async () => {
  const f = await fixture();
  try {
    const placed = await f.publisher.publish('/private/input', '/private/input/runtime.mjs', outputs('/private/input'));
    await expect(f.publisher.pin({ ...placed })).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    const pin = await f.publisher.pin(placed);
    const reads = vi.spyOn(cacheWire, 'visitArtifactCacheWire');
    try {
      await pin.assertCurrent();
      expect(reads).not.toHaveBeenCalled();
      const before = await stat(placed.entrypoint);
      await writeFile(placed.entrypoint, 'export const neutral=2;');
      await utimes(placed.entrypoint, before.atime, before.mtime);
      await expect(pin.assertCurrent()).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
      expect(reads).toHaveBeenCalled();
    } finally { reads.mockRestore(); pin.release(); }
  } finally { await f.close(); }
});

it('never overwrites a foreign empty pointer or a link, and preserves unknown root members', async () => {
  const f = await fixture();
  try {
    const source = outputs('/private/input'), description = describeArtifactOutputPlacement('/private/input', '/private/input/runtime.mjs', source);
    const pointer = join(f.root, description.digest.slice(7) + '.json'); await writeFile(pointer, '', { mode: 0o600 });
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', source)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    expect(await readFile(pointer)).toHaveLength(0); await rm(pointer);
    const foreign = join(f.home, 'foreign'); await writeFile(foreign, 'preserve', { mode: 0o600 }); await symlink(foreign, pointer);
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', source)).rejects.toThrow();
    expect(await readFile(foreign, 'utf8')).toBe('preserve'); await rm(pointer);
    const unknown = join(f.root, 'unknown'); await writeFile(unknown, 'preserve');
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', source)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    expect(await readFile(unknown, 'utf8')).toBe('preserve');
  } finally { await f.close(); }
});

it('enforces aggregate quota without eviction and refuses a second owner while the publisher is active', async () => {
  const f = await fixture({ maximumPlacements: 1, maximumStoredBytes: 65536, maximumOutputBytes: 1024, maximumOutputs: 4 });
  try {
    const first = await f.publisher.publish('/private/input', '/private/input/runtime.mjs', outputs('/private/input'));
    await expect(createPrivateArtifactOutputPublisher(f.root)).rejects.toThrow();
    const changed = outputs('/private/input'); changed[0].contents = Buffer.from('export const neutral=2;');
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', changed)).rejects.toMatchObject({
      message: 'ARTIFACT_OUTPUT_PUBLICATION_BUDGET_EXCEEDED',
      cause: { message: 'ARTIFACT_OUTPUT_PUBLICATION_CAPACITY limit=placements observed=2 maximum=1' },
    });
    expect(await readFile(first.entrypoint, 'utf8')).toBe('export const neutral=1;');
  } finally { await f.close(); }
});

it('withholds the pointer on a failed stage and preserves a foreign member inserted during validation', async () => {
  const f = await fixture();
  try {
    let foreign = '';
    probe.run = async () => {
      const names = (await readdir(f.root)).filter(name => name.startsWith('object-'));
      const name = names[0]; if (!name) throw Error('NEUTRAL_OWN_STAGE_MISSING');
      foreign = join(f.root, name, 'foreign'); await writeFile(foreign, 'preserve');
    };
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', outputs('/private/input'))).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    expect((await readdir(f.root)).filter(name => name.endsWith('.json'))).toEqual([]);
    expect(await readFile(foreign, 'utf8')).toBe('preserve');
  } finally { await f.close(); }
});

it('a no-clobber commit preserves a pointer inserted after the earlier absence check', async () => {
  const f = await fixture();
  try {
    const source = outputs('/private/input'), description = describeArtifactOutputPlacement('/private/input', '/private/input/runtime.mjs', source);
    const pointer = join(f.root, description.digest.slice(7) + '.json');
    probe.run = () => writeFile(pointer, 'preserve', { mode: 0o600 });
    await expect(f.publisher.publish('/private/input', '/private/input/runtime.mjs', source)).rejects.toThrow();
    expect(await readFile(pointer, 'utf8')).toBe('preserve');
  } finally { await f.close(); }
});

it('joins admitted publication before close and prevents new calls while closing', async () => {
  const f = await fixture();
  try {
    const published = f.publisher.publish('/private/input', '/private/input/runtime.mjs', outputs('/private/input'));
    const closing = f.publisher.close();
    await expect(f.publisher.publish('/private/later', '/private/later/runtime.mjs', outputs('/private/later'))).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    const placed = await published; await closing;
    expect(await readFile(placed.entrypoint, 'utf8')).toBe('export const neutral=1;');
  } finally { await f.close(); }
});

it('does not report a current pin after release and publisher close during reproof', async () => {
  const f = await fixture();
  try {
    const placed = await f.publisher.publish('/private/input', '/private/input/runtime.mjs', outputs('/private/input'));
    const pin = await f.publisher.pin(placed);
    let entered: () => void = () => {}, resume: () => void = () => {};
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    probe.run = async () => { entered(); await gate; };
    const checking = pin.assertCurrent(); void checking.catch(() => {});
    await started; pin.release(); await f.publisher.close(); resume();
    await expect(checking).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
  } finally { await f.close(); }
});
