import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
// Maintained storage, container emission and genuine Local query lowering over
// neutral executable bytes. Joined-writer origin alone is inert. No compiler
// process, real query producer, API update or serving-PID claim is made here.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId, createApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

const receiptSeam = vi.hoisted(() => ({ writers: new WeakMap<object, string>() }));
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual, assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
    if (receiptSeam.writers.get(value) === directory) return;
    actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
  } };
});
function isDigest(value: string): value is `sha256:${string}` { return /^sha256:[a-f0-9]{64}$/u.test(value); }
async function fixture(maximumPins = 8, maximumEntries = 64) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-original-path-')));
  const selected = localRuntimeWorkloadFixture(undefined, undefined, { additionalReceiver: true });
  const gateways = selected.graph.nodes.filter(value => value.kind === 'gateway');
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', {
    maximumGenerations: 8, maximumStoredBytes: 8 * 65536, maximumPins,
    inventory: { maximumEntries, maximumBytes: 65536, maximumDepth: 8 },
  });
  const storage = owner.generations; if (!storage) throw new Error('MISSING_NEUTRAL_GENERATION_STORAGE');
  const generation = async (alpha = 'initial', beta = 'stable', sidecar = 'same', location = false, executionFiles = false, map = 'fixed-map') => {
    const allocation = await storage.allocate('a'.repeat(64));
    const artifacts: ApplicationRuntimeArtifact[] = [];
    for (const [index, value] of [alpha, beta].entries()) {
      const gateway = gateways[index]; if (!gateway) throw new Error('MISSING_NEUTRAL_GATEWAY');
      const directory = join(allocation.directory, String(index)); await mkdir(directory, { mode: 0o700 });
      const path = join(directory, 'runtime.mjs');
      const text = location ? "import fs from 'node:fs'; export const value=fs;" : `export const value=${JSON.stringify(value)};`;
      await writeFile(path, text, { mode: 0o600 });
      await writeFile(join(directory, 'asset.sql'), sidecar, { mode: 0o600 });
      if (executionFiles) {
        await writeFile(join(directory, 'runtime.mjs.map'), map, { mode: 0o600 });
        await writeFile(join(directory, 'esbuild-meta.json'), JSON.stringify({ output: allocation.directory }), { mode: 0o600 });
      }
      const digest = 'sha256:' + createHash('sha256').update(text).digest('hex');
      if (!isDigest(digest)) throw new Error('MISSING_NEUTRAL_SOURCE_DIGEST');
      const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name,
        workloadName: gateway.id, role: 'reactive', artifactDir: directory, sourcePath: path, sourceDigest: digest,
        entrypoint: '/app/runtime.mjs', recordExecutionFiles: executionFiles,
        ...(executionFiles ? { sourceMapPath: join(directory, 'runtime.mjs.map') } : {}), baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
      if (!isDigest(container.sourceDigest)) throw new Error('MISSING_NEUTRAL_CONTAINER_DIGEST');
      artifacts.push({ ...selected.artifact, nodeId: gateway.id, name: gateway.id, executionNodeIds: [gateway.id],
        source: path, digest, container: { ...container, sourceDigest: container.sourceDigest } });
    }
    const receipt = Object.freeze({ directory: allocation.directory }); receiptSeam.writers.set(receipt, allocation.directory);
    return { allocation, artifacts, retained: await storage.complete(allocation, receipt) };
  };
  const lower = (artifacts: readonly ApplicationRuntimeArtifact[], cwd: string, directories: readonly { artifactId: string; cwd: string }[] = []) =>
    compileLocalRuntimeWorkloadContributions({ ...selected, artifacts, cwd, artifactWorkingDirectories: directories,
      ports: artifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 + index })) });
  const prepare = async (g: Awaited<ReturnType<typeof generation>>) => {
    const prepared = await owner.prepare(g.artifacts, lower(g.artifacts, g.allocation.directory), selected.graph, g.retained);
    const workloads = lower(prepared.artifacts, g.allocation.directory, prepared.workingDirectories); owner.bind(workloads, prepared);
    return { prepared, workloads };
  };
  return { root, owner, selected, generation, lower, prepare, commit: (workloads: ApplicationLocalRuntimeWorkloadContract) => owner.commitServingRoot(workloads, async () => {}), close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}

it('keeps qualified query bytes at their first original directory and selects only the unchanged sibling on update', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(), one = await f.prepare(before);
    expect(one.prepared.artifacts.map(value => value.source)).toEqual(before.artifacts.map(value => value.source));
    const after = await f.generation('updated'), two = await f.prepare(after);
    expect(two.prepared.artifacts[0]?.source).toBe(after.artifacts[0]?.source);
    expect(two.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
    expect(two.prepared.artifacts[1]?.source).not.toBe(after.artifacts[1]?.source);
    expect(one.workloads.processes[1]?.props).toEqual(two.workloads.processes[1]?.props);
    expect(one.workloads.processes[0]?.props.configurationDigest).not.toBe(two.workloads.processes[0]?.props.configurationDigest);
    expect(two.prepared.workingDirectories[1]?.cwd).toBe(dirname(before.artifacts[1]?.source ?? ''));
    expect(two.prepared.launchIdentities.map(value => value?.family)).toEqual(['query-gateway', 'query-gateway']);
    await assertLocalRuntimeOutputReuseCurrent(one.workloads); await assertLocalRuntimeOutputReuseCurrent(two.workloads);
    await f.owner.close();
    expect(await readFile(before.artifacts[1]?.source ?? '', 'utf8')).toContain('stable');
    await expect(assertLocalRuntimeOutputReuseCurrent(two.workloads)).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});

it('keeps a fresh original path when an unlisted context asset changes despite identical entry bytes', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(), one = await f.prepare(before);
    const after = await f.generation('initial', 'stable', 'changed'), two = await f.prepare(after);
    expect(before.artifacts[1]?.digest).toBe(after.artifacts[1]?.digest);
    expect(two.prepared.artifacts[1]?.source).toBe(after.artifacts[1]?.source);
    expect(two.prepared.artifacts[1]?.source).not.toBe(one.prepared.artifacts[1]?.source);
  } finally { await f.close(); }
});

it('binds the retained origin pin as well as the fresh-generation pin to successor workload currentness', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(); await f.prepare(before);
    const after = await f.generation('updated'), two = await f.prepare(after);
    await writeFile(join(dirname(before.artifacts[1]?.source ?? ''), 'asset.sql'), 'tampered old asset');
    await expect(assertLocalRuntimeOutputReuseCurrent(two.workloads)).rejects.toThrow('INVENTORY_CHANGED');
  } finally { await f.close(); }
});

it('does not commit candidates or release earlier pins when a later artifact fails preparation', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(), one = await f.prepare(before);
    const failed = await f.generation('new-content');
    const last = failed.artifacts[1]; if (!last) throw new Error('MISSING_NEUTRAL_SIBLING');
    failed.artifacts[1] = { ...last, digest: `sha256:${'0'.repeat(64)}` };
    await expect(f.prepare(failed)).rejects.toThrow('LAUNCH_SOURCE_CHANGED');
    await assertLocalRuntimeOutputReuseCurrent(one.workloads);
    const after = await f.generation('new-content'), two = await f.prepare(after);
    expect(two.prepared.artifacts[0]?.source).toBe(after.artifacts[0]?.source);
    expect(two.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
    await assertLocalRuntimeOutputReuseCurrent(two.workloads);
  } finally { await f.close(); }
});

it('does not bypass the existing location-builtin refusal with a completed inventory and pin', async () => {
  const f = await fixture();
  try {
    const before = await f.generation('initial', 'stable', 'same', true); await f.prepare(before);
    const after = await f.generation('initial', 'stable', 'same', true), two = await f.prepare(after);
    expect(two.prepared.artifacts.map(value => value.source)).toEqual(after.artifacts.map(value => value.source));
    expect(two.prepared.workingDirectories).toEqual([]); expect(two.prepared.launchIdentities).toEqual([undefined, undefined]);
  } finally { await f.close(); }
});


it('preserves new runtime metadata while selecting identical stored bytes at the original path', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(), one = await f.prepare(before);
    const after = await f.generation();
    const sibling = after.artifacts[1]; if (!sibling) throw new Error('MISSING_NEUTRAL_SIBLING');
    after.artifacts[1] = { ...sibling, readiness: { path: '/readyz', port: 8080 } };
    const two = await f.prepare(after);
    expect(two.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
    expect(two.prepared.artifacts[1]?.readiness?.path).toBe('/readyz');
    expect(one.workloads.processes[1]?.props.healthUrl).not.toBe(two.workloads.processes[1]?.props.healthUrl);
    expect(one.workloads.processes[1]?.props.configurationDigest).not.toBe(two.workloads.processes[1]?.props.configurationDigest);
  } finally { await f.close(); }
});

it('does not select an old candidate when the fresh-generation pin budget falls back to clean output', async () => {
  const f = await fixture(1);
  try {
    const observation = createCompilationObservation();
    await observation.run(async () => {
      const before = await f.generation(); await f.prepare(before);
      const after = await f.generation(), two = await f.prepare(after);
      expect(two.prepared.artifacts.map(value => value.source)).toEqual(after.artifacts.map(value => value.source));
      expect(two.prepared.workingDirectories).toEqual([]); expect(two.prepared.launchIdentities).toEqual([undefined, undefined]);
      expect(f.owner.retentionObservation()).toMatchObject({ activePins: 1, pinRefusals: 1 });
    });
    expect(observation.snapshot().generationRoots).toEqual(f.owner.rootReferenceObservation());
    expect(observation.snapshot().generationRoots).toMatchObject({ boundRoots: 2, pendingPreparations: 0, servingRoots: 0,
      pinCapFallbacks: 1, candidateCapFallbacks: 0, lastCleanFallback: 'pin-capacity' });
    expect(JSON.stringify(observation.snapshot())).not.toContain(f.root);
  } finally { await f.close(); }
});

it('refuses a changed retained generation instead of silently selecting a fresh candidate', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(); await f.prepare(before);
    await writeFile(join(dirname(before.artifacts[1]?.source ?? ''), 'asset.sql'), 'changed old asset');
    const after = await f.generation('updated');
    await expect(f.prepare(after)).rejects.toThrow('INVENTORY_CHANGED');
    expect(await readFile(join(dirname(before.artifacts[1]?.source ?? ''), 'asset.sql'), 'utf8')).toBe('changed old asset');
  } finally { await f.close(); }
});


it('bounds the candidate index by the explicit host inventory-entry limit and falls back without comparison proofs', async () => {
  const f = await fixture(8, 10);
  try {
    for (let index = 0; index < 5; index++) {
      const generation = await f.generation('alpha-' + index, 'beta-' + index);
      const prepared = await f.prepare(generation);
      expect(prepared.prepared.workingDirectories).toHaveLength(2);
    }
    const after = await f.generation('alpha-over-cap', 'beta-over-cap'), two = await f.prepare(after);
    expect(two.prepared.artifacts.map(value => value.source)).toEqual(after.artifacts.map(value => value.source));
    expect(two.prepared.workingDirectories).toEqual([]); expect(two.prepared.launchIdentities).toEqual([undefined, undefined]);
    await assertLocalRuntimeOutputReuseCurrent(two.workloads);
    expect(f.owner.rootReferenceObservation()).toMatchObject({ candidateCapFallbacks: 2, lastCleanFallback: 'candidate-capacity' });
  } finally { await f.close(); }
});


it('retires predecessor-only pins after serving commit and keeps unchanged-origin pins through repeated updates', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before);
    await f.commit(first.workloads);
    let current = first;
    for (let index = 1; index <= 5; index++) {
      const generation = await f.generation('changed-' + index), next = await f.prepare(generation);
      expect(next.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
      expect(next.prepared.launchIdentities.every(Boolean)).toBe(true);
      await f.commit(next.workloads);
      await assertLocalRuntimeOutputReuseCurrent(next.workloads);
      await expect(assertLocalRuntimeOutputReuseCurrent(current.workloads)).rejects.toThrow('OUTPUT_REUSE_UNISSUED');
      expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2, pinRefusals: 0 });
      expect(f.owner.rootReferenceObservation()).toMatchObject({ boundRoots: 1, pendingPreparations: 0, servingRoots: 1, retiredRoots: index });
      current = next;
    }
    await f.commit(current.workloads); // Same-root recovery is idempotent.
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2, pinRefusals: 0 });
  } finally { await f.close(); }
});
it('reacquires and rehashes an old byte candidate after its serving root has retired', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const changed = await f.generation('changed', 'also-changed'), second = await f.prepare(changed); await f.commit(second.workloads);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 1, releasedPins: 1 });
    const reverted = await f.generation(), third = await f.prepare(reverted);
    expect(third.prepared.artifacts.map(value => value.source)).toEqual(before.artifacts.map(value => value.source));
    await f.commit(third.workloads); await assertLocalRuntimeOutputReuseCurrent(third.workloads);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2, pinRefusals: 0 });
  } finally { await f.close(); }
});
it('does not turn retirement into a tamper fallback or accept copied root objects', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    await expect(f.commit(structuredClone(first.workloads))).rejects.toThrow('OUTPUT_REUSE_UNISSUED');
    const changed = await f.generation('changed', 'also-changed'), second = await f.prepare(changed); await f.commit(second.workloads);
    await writeFile(join(dirname(before.artifacts[0]?.source ?? ''), 'asset.sql'), 'tampered retired asset');
    const reverted = await f.generation(); await expect(f.prepare(reverted)).rejects.toThrow('INVENTORY_CHANGED');
    await assertLocalRuntimeOutputReuseCurrent(second.workloads);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 1 });
  } finally { await f.close(); }
});
it('keeps pending and uncertain preparation pins until the owner joins close', async () => {
  const f = await fixture(4);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const pending = await f.generation('pending', 'pending'), unused = await f.prepare(pending);
    const changed = await f.generation('changed', 'changed'), second = await f.prepare(changed); await f.commit(second.workloads);
    await assertLocalRuntimeOutputReuseCurrent(unused.workloads);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2 });
    await f.owner.close(); expect(f.owner.retentionObservation()).toMatchObject({ activePins: 0, state: 'closed' });
    await expect(f.commit(second.workloads)).rejects.toThrow('OUTPUT_REUSE_UNISSUED');
  } finally { await f.close(); }
});

it('holds a shared predecessor pin for an issued preparation that has not yet bound a root', async () => {
  const f = await fixture(4);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const preparing = await f.generation();
    const unbound = await f.owner.prepare(preparing.artifacts, f.lower(preparing.artifacts, preparing.allocation.directory), f.selected.graph, preparing.retained);
    const changed = await f.generation('changed', 'changed'), second = await f.prepare(changed); await f.commit(second.workloads);
    const late = f.lower(unbound.artifacts, preparing.allocation.directory, unbound.workingDirectories);
    f.owner.bind(late, unbound); await assertLocalRuntimeOutputReuseCurrent(late);
    expect(unbound.artifacts.map(value => value.source)).toEqual(before.artifacts.map(value => value.source));
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 3 });
    expect(f.owner.rootReferenceObservation()).toMatchObject({ boundRoots: 2, pendingPreparations: 0, retiredRoots: 1 });
  } finally { await f.close(); }
});

it('keeps the serving predecessor and every pin when currentness fails after the successor reproof', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const changed = await f.generation('changed', 'changed'), second = await f.prepare(changed);
    let checks = 0; const cause = new Error('neutral-claim-lost');
    await expect(f.owner.commitServingRoot(second.workloads, async () => { if (++checks === 2) throw cause; })).rejects.toBe(cause);
    await assertLocalRuntimeOutputReuseCurrent(first.workloads); await assertLocalRuntimeOutputReuseCurrent(second.workloads);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2, releasedPins: 0 });
    await f.commit(second.workloads); expect(f.owner.retentionObservation()).toMatchObject({ activePins: 1, releasedPins: 1 });
  } finally { await f.close(); }
});

it('lets a fresh clean fallback retire its predecessor without granting any old-path proof', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const fresh = await f.generation('clean', 'clean'); const clean = f.lower(fresh.artifacts, fresh.allocation.directory);
    expect(() => f.owner.bindCleanRoot(structuredClone(clean))).toThrow('OUTPUT_REUSE_UNISSUED');
    f.owner.bindCleanRoot(clean); await f.commit(clean);
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 0, releasedPins: 1 });
    expect(clean.processes.map(value => value.props.args[0])).toEqual(fresh.artifacts.map(value => value.source));
    await assertLocalRuntimeOutputReuseCurrent(clean);
    await expect(assertLocalRuntimeOutputReuseCurrent(first.workloads)).rejects.toThrow('OUTPUT_REUSE_UNISSUED');
  } finally { await f.close(); }
});

it('joins a paused retirement decision before close releases any generation pins', async () => {
  const f = await fixture(3);
  try {
    const before = await f.generation(), first = await f.prepare(before); await f.commit(first.workloads);
    const changed = await f.generation('changed', 'changed'), second = await f.prepare(changed);
    let resume = () => {}, entered = () => {}, checks = 0;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const committing = f.owner.commitServingRoot(second.workloads, async () => { if (++checks === 2) { entered(); await paused; } });
    const refusal = expect(committing).rejects.toThrow('UNISSUED');
    await reached;
    let closed = false; const closing = f.owner.close().then(() => { closed = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve)); expect(closed).toBe(false);
      expect(f.owner.retentionObservation()).toMatchObject({ activePins: 2, releasedPins: 0 });
      expect(f.owner.rootReferenceObservation()).toMatchObject({ state: 'closing', retiredRoots: 0 });
      const storage = f.owner.generations; if (!storage) throw new Error('MISSING_STORAGE');
      await expect(storage.allocate('b'.repeat(64))).rejects.toThrow('UNISSUED');
    } finally { resume(); await refusal; await closing; }
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 0, state: 'closed' });
    expect(f.owner.rootReferenceObservation()).toMatchObject({ state: 'closed', boundRoots: 0, pendingPreparations: 0, servingRoots: 0 });
  } finally { await f.close(); }
});


it('selects verified execution files despite generation metadata churn only after closed resolver screening', async () => {
  const f = await fixture();
  try {
    const before = await f.generation('initial', 'stable', 'one', false, true), first = await f.prepare(before);
    const after = await f.generation('updated', 'stable', 'two', false, true), next = await f.prepare(after);
    expect(await readFile(join(dirname(before.artifacts[1]?.source ?? ''), 'esbuild-meta.json'), 'utf8'))
      .not.toBe(await readFile(join(dirname(after.artifacts[1]?.source ?? ''), 'esbuild-meta.json'), 'utf8'));
    expect(next.prepared.artifacts[0]?.source).toBe(after.artifacts[0]?.source);
    expect(next.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
    expect(next.prepared.launchIdentities[1]?.executionFilesDigest).toBe(before.artifacts[1]?.container?.executionFiles?.digest);
    expect(next.workloads.processes[1]?.props).toEqual(first.workloads.processes[1]?.props);
    await assertLocalRuntimeOutputReuseCurrent(next.workloads);
    // Omitted bookkeeping is still covered by the complete retained pin.
    await writeFile(join(dirname(before.artifacts[1]?.source ?? ''), 'esbuild-meta.json'), 'tamper');
    await expect(assertLocalRuntimeOutputReuseCurrent(next.workloads)).rejects.toThrow('INVENTORY_CHANGED');
  } finally { await f.close(); }
});

it('reuses verified execution files when only an image-excluded source map changes with identical entry bytes', async () => {
  const f = await fixture();
  try {
    const before = await f.generation('initial', 'stable', 'same', false, true, 'map-one'), first = await f.prepare(before);
    const after = await f.generation('initial', 'stable', 'same', false, true, 'map-two'), next = await f.prepare(after);
    expect(before.artifacts[1]?.digest).toBe(after.artifacts[1]?.digest);
    expect(next.prepared.artifacts[1]?.source).toBe(before.artifacts[1]?.source);
    expect(first.prepared.launchIdentities[1]?.digest).toBe(next.prepared.launchIdentities[1]?.digest);
  } finally { await f.close(); }
});

it('does not turn a selected-file contract into an fs resolver exemption', async () => {
  const f = await fixture();
  try {
    const before = await f.generation('initial', 'stable', 'same', true, true); await f.prepare(before);
    const after = await f.generation('initial', 'stable', 'same', true, true), next = await f.prepare(after);
    expect(next.prepared.artifacts.map(value => value.source)).toEqual(after.artifacts.map(value => value.source));
    expect(next.prepared.launchIdentities).toEqual([undefined, undefined]);
  } finally { await f.close(); }
});

it('refuses a correctly encoded but false selected-file claim instead of falling back or reusing', async () => {
  const f = await fixture();
  try {
    const generation = await f.generation('initial', 'stable', 'same', false, true);
    const artifact = generation.artifacts[1], files = artifact?.container?.executionFiles;
    if (!artifact?.container || !files) throw new Error('MISSING_NEUTRAL_EXECUTION_FILES');
    generation.artifacts[1] = { ...artifact, container: { ...artifact.container, executionFiles:
      createApplicationRuntimeExecutionFiles(files.files.map(file => file.kind === 'dockerfile'
        ? { ...file, digest: `sha256:${'0'.repeat(64)}` } : file)) } };
    await expect(f.prepare(generation)).rejects.toThrow('EXECUTION_FILES_INVALID');
  } finally { await f.close(); }
});


it('does not infer missing selected-file evidence when only generation bookkeeping differs', async () => {
  const f = await fixture();
  try {
    const omit = (artifact: ApplicationRuntimeArtifact): ApplicationRuntimeArtifact => {
      if (!artifact.container) throw new Error('MISSING_NEUTRAL_CONTAINER');
      const { executionFiles: omitted, ...container } = artifact.container; void omitted;
      return { ...artifact, container };
    };
    const before = await f.generation('initial', 'stable', 'same', false, true);
    before.artifacts = before.artifacts.map(omit); await f.prepare(before);
    const after = await f.generation('initial', 'stable', 'same', false, true);
    after.artifacts = after.artifacts.map(omit); const next = await f.prepare(after);
    expect(next.prepared.artifacts.map(value => value.source)).toEqual(after.artifacts.map(value => value.source));
    expect(next.prepared.launchIdentities.every(value => value?.executionFilesDigest === undefined)).toBe(true);
  } finally { await f.close(); }
});
