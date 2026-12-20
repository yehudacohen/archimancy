// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Source-level capacity branches over real storage, inventory, publication and
// genuine lowering. ONLY joined-writer validation has an inert test receipt seam.
// No compiler child/native handoff or real writer-origin qualification is claimed.
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { afterEach, expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { createLocalApplicationEnvironment } from '../../deployment-alchemy/src/local-application-environment.js';
import { installLocalApplicationScheduleRuntime } from '../../archimancy/src/application-schedule-local-runtime.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent, localRuntimeGenerationInventoryCurrentnessObservation } from '../src/pipeline/local-runtime-generation-inventory.js';
import { readLocalRuntimeGenerationCustody } from '../src/pipeline/local-runtime-generation-custody.js';
import { createLocalRuntimeGenerationRetention, optionalLocalRuntimeGenerationRetention } from '../src/pipeline/local-runtime-generation-retention.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

// Only the new advisory-write wait is intercepted. Inventory and filesystem
// remain real; joined writer origin retains this file's existing inert seam.
const custodyWriteProbe = vi.hoisted((): { after?: () => Promise<void> } => ({}));
vi.mock('../src/pipeline/local-runtime-generation-custody.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pipeline/local-runtime-generation-custody.js')>();
  return { ...actual, recordLocalRuntimeGenerationCustody: async (...args: Parameters<typeof actual.recordLocalRuntimeGenerationCustody>) => {
    try { return await actual.recordLocalRuntimeGenerationCustody(...args); }
    finally { await custodyWriteProbe.after?.(); }
  } };
});
afterEach(() => { delete custodyWriteProbe.after; });

const reproofDirectoryProbe = vi.hoisted((): { before: (() => Promise<void>) | undefined } => ({ before: undefined }));
vi.mock('../src/pipeline/local-runtime-generation-directory.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pipeline/local-runtime-generation-directory.js')>();
  return { ...actual, assertCompletedLocalRuntimeGenerationDirectoryCurrent: async (
    ...args: Parameters<typeof actual.assertCompletedLocalRuntimeGenerationDirectoryCurrent>
  ) => {
    await reproofDirectoryProbe.before?.();
    return actual.assertCompletedLocalRuntimeGenerationDirectoryCurrent(...args);
  } };
});
afterEach(() => { reproofDirectoryProbe.before = undefined; });

const pendingRead = vi.hoisted(() => ({ hold: undefined as undefined | (() => Promise<void>) }));
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (...args: Parameters<typeof actual.visitArtifactCacheWire>) => {
    const hold = pendingRead.hold; pendingRead.hold = undefined; await hold?.(); return actual.visitArtifactCacheWire(...args);
  } };
});
const receiptSeam = vi.hoisted(() => ({ writers: new WeakMap<object, string>() }));
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual, assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
    if (receiptSeam.writers.get(value) === directory) return;
    actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
  } };
});
function inertJoinedWriter(directory: string) {
  const receipt = Object.freeze({ directory }); receiptSeam.writers.set(receipt, directory); return receipt;
}
const policy = (maximumPins = 0, maximumEntries = 64) => ({ maximumGenerations: 2, maximumStoredBytes: 131072, maximumPins,
  inventory: { maximumEntries, maximumBytes: 65536, maximumDepth: 8 } });
async function fixture(maximumPins = 0, maximumEntries = 64, supplied = policy(maximumPins, maximumEntries)) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-quota-branches-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', supplied);
  const storage = owner.generations; if (!storage) throw new Error('MISSING_NEUTRAL_STORAGE');
  const allocation = await storage.allocate('a'.repeat(64));
  return { root, owner, storage, allocation, close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}
async function artifact(root: string, name: string, body = name): Promise<ApplicationRuntimeArtifact> {
  const directory = join(root, name), source = join(directory, 'runtime.mjs'), text = `export const body=${JSON.stringify(body)};`;
  await mkdir(directory, { mode: 0o700 }); await writeFile(source, text, { mode: 0o600 });
  const digest = `sha256:${createHash('sha256').update(text).digest('hex')}` as const; // typecast: Supplier-generated SHA256 discriminator for inert fixture bytes.
  const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-generation-quota', workloadName: name,
    role: 'http', artifactDir: directory, sourcePath: source, sourceDigest: digest, entrypoint: '/app/runtime.mjs',
    baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
  if (!/^sha256:[a-f0-9]{64}$/u.test(container.sourceDigest)) throw new Error('MISSING_NEUTRAL_CONTAINER_DIGEST');
  return { nodeId: 'server.' + name, name, role: 'http', source, digest, readiness: { path: '/ready', port: 8080 }, executionNodeIds: ['server.' + name], databaseConsumerNodeIds: [],
    container: { ...container, sourceDigest: container.sourceDigest as `sha256:${string}` } }; // typecast: Checked real container-emitter digest preserves the wire discriminator.
}
function lower(cwd: string, artifacts: readonly ApplicationRuntimeArtifact[], artifactWorkingDirectories: readonly { artifactId: string; cwd: string }[] = []) {
  return compileLocalRuntimeWorkloadContributions({ ...localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true }), cwd, artifacts, artifactWorkingDirectories,
    ports: artifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 + index })) });
}

it('takes the real zero-pin prepare branch with original artifact order, cwd and no comparison proof', async () => {
  const f = await fixture();
  try {
    const originals = [await artifact(f.allocation.directory, 'alpha'), await artifact(f.allocation.directory, 'beta')];
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const originalWorkloads = lower(f.allocation.directory, originals);
    const prepared = await f.owner.prepare(originals, originalWorkloads, undefined, generation);
    expect(prepared.artifacts).toEqual(originals);
    expect(prepared.artifacts.map(value => value.source)).toEqual(originals.map(value => value.source));
    expect(prepared.workingDirectories).toEqual([]); expect(prepared.launchIdentities).toEqual([undefined, undefined]);
    const clean = lower(f.allocation.directory, prepared.artifacts); f.owner.bind(clean, prepared);
    expect(clean.processes.map(value => value.props)).toEqual(originalWorkloads.processes.map(value => value.props));
    await assertLocalRuntimeOutputReuseCurrent(clean);
    // No retained proof is installed by fallback. Entrypoint validation remains
    // a separate native gate; this does not claim a mutated artifact can start.
    await writeFile(join(f.allocation.directory, 'unreferenced-asset'), 'extra', { mode: 0o600 });
    await assertLocalRuntimeOutputReuseCurrent(clean);
    for (const original of originals) expect(await readFile(original.source, 'utf8')).toContain(original.name);
  } finally { await f.close(); }
});

it('takes real complete inventory capacity refusal without minting a retained token or changing output', async () => {
  const f = await fixture(1, 0), file = join(f.allocation.directory, 'runtime.mjs');
  try {
    await writeFile(file, 'export const inert=true;', { mode: 0o600 });
    const writer = inertJoinedWriter(f.allocation.directory);
    await expect(f.storage.complete(f.allocation, writer)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED');
    expect(await optionalLocalRuntimeGenerationRetention(() => f.storage.complete(f.allocation, writer))).toBeUndefined();
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 1, completedGenerations: 0, inventoryRefusals: 2, activePins: 0,
      lastInventoryBudgetRefusal: { limit: 'entries', observed: 1, maximum: 0 } });
    expect(Object.isFrozen(f.owner.retentionObservation()?.lastInventoryBudgetRefusal)).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('export const inert=true;');
    await expect(f.storage.complete(f.allocation, { ...writer })).rejects.toThrow('COMPLETION_UNISSUED');
    await expect(f.storage.pin({ directory: f.allocation.directory, inventory: { digest: 'unissued', logicalBytes: 0, directories: [], files: [] } })).rejects.toThrow('RETENTION_UNISSUED');
  } finally { await f.close(); }
});

it('refuses changed generation bytes before considering the zero-pin capacity fallback', async () => {
  const f = await fixture();
  try {
    const original = await artifact(f.allocation.directory, 'alpha');
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await writeFile(join(f.allocation.directory, 'new-asset'), 'extra', { mode: 0o600 });
    await expect(f.owner.prepare([original], lower(f.allocation.directory, [original]), undefined, generation)).rejects.toThrow('INVENTORY_CHANGED');
  } finally { await f.close(); }
});

it('keeps real local scheduler writes and retained actor state outside the complete generation inventory', async () => {
  const f = await fixture();
  let scheduler: Awaited<ReturnType<typeof installLocalApplicationScheduleRuntime>> | undefined;
  try {
    const original = await artifact(f.allocation.directory, 'alpha');
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const input = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true, localActors: true, localSchedules: true });
    const lowerStateful = () => compileLocalRuntimeWorkloadContributions({ ...input, cwd: f.allocation.directory,
      artifacts: [original], ports: [{ artifactId: applicationRuntimeArtifactId(original), port: 24390 }] });
    const scope = { root: join(f.root, 'api-state'), application: input.plan.application, profile: input.plan.profile.id };
    const environment = createLocalApplicationEnvironment(new Map(), undefined, undefined, undefined, scope);
    const compiled = lowerStateful(); environment.select(compiled);
    const process = compiled.processes[0];
    if (!process) throw new Error('MISSING_NEUTRAL_RECEIVER');
    const values = await environment.resolve(process.props);
    const statePath = values.ARCHIMANCY_SCHEDULE_STATE_PATH, actorPath = values.ARCHIMANCY_ACTOR_STATE_PATH;
    if (!statePath || !actorPath) throw new Error('MISSING_NEUTRAL_STATE_PATH');
    expect(statePath.startsWith(scope.root + '/')).toBe(true);
    expect(actorPath.startsWith(f.allocation.directory + '/')).toBe(false);
    scheduler = await installLocalApplicationScheduleRuntime({ applicationId: scope.application,
      environmentId: scope.profile, schedules: [], statePath });
    expect(JSON.parse(await readFile(statePath + '.lock', 'utf8')).applicationId).toBe(scope.application);
    // Neutral state bytes test path continuity, not actor invocation authority.
    await writeFile(actorPath, '{"neutral":"retained"}', { mode: 0o600 });
    await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory);
    await scheduler.stop(); scheduler = undefined;
    const reopened = createLocalApplicationEnvironment(new Map(), undefined, undefined, undefined, { ...scope });
    reopened.select(compiled);
    const nextValues = await reopened.resolve(process.props);
    expect(nextValues.ARCHIMANCY_ACTOR_STATE_PATH).toBe(actorPath);
    expect(await readFile(nextValues.ARCHIMANCY_ACTOR_STATE_PATH ?? '', 'utf8')).toBe('{"neutral":"retained"}');
    await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory);
    // No ignored members or post-start rebaseline: an unrelated generation
    // addition still fails the unchanged complete inventory guard.
    await writeFile(join(f.allocation.directory, 'unrelated-added-member'), 'new', { mode: 0o600 });
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory)).rejects.toThrow('INVENTORY_CHANGED');
  } finally { await scheduler?.stop(); await f.close(); }
});

it('observes pin-cap fallback and idempotent releases without recycling generation reservations', async () => {
  const f = await fixture(1); const file = join(f.allocation.directory, 'runtime.mjs');
  try {
    await writeFile(file, 'export const value=1;', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const pin = await f.storage.pin(generation);
    expect(f.owner.retentionObservation()).toMatchObject({ completedGenerations: 1, activePins: 1, releasedPins: 0 });
    expect(await optionalLocalRuntimeGenerationRetention(() => f.storage.pin(generation))).toBeUndefined();
    expect(f.owner.retentionObservation()).toMatchObject({ activePins: 1, pinRefusals: 1 });
    pin.release(); pin.release();
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 1, completedGenerations: 1, activePins: 0, releasedPins: 1 });
    await expect(pin.assertCurrent()).rejects.toThrow('RETENTION_UNISSUED');
    await f.storage.pin(generation); await f.owner.close();
    expect(f.owner.retentionObservation()).toMatchObject({ state: 'closed', activePins: 0, releasedPins: 2, allocatedGenerations: 1 });
    expect(await readFile(file, 'utf8')).toBe('export const value=1;');
  } finally { await f.close(); }
});


async function retainedRoot(f: Awaited<ReturnType<typeof fixture>>, key: string, body: string, sharedSibling = false) {
  const allocation = key === 'a' ? f.allocation : await f.storage.allocate(key.repeat(64));
  const artifacts = [await artifact(allocation.directory, 'alpha', body), ...(sharedSibling ? [await artifact(allocation.directory, 'beta', 'stable')] : [])];
  const generation = await f.storage.complete(allocation, inertJoinedWriter(allocation.directory));
  const prepared = await f.owner.prepare(artifacts, lower(allocation.directory, artifacts), undefined, generation);
  const workloads = lower(allocation.directory, prepared.artifacts, prepared.workingDirectories); f.owner.bind(workloads, prepared);
  // Test seam: a source-owned Ready boundary callback, no live root/readiness.
  await f.owner.commitServingRoot(workloads, async () => {});
  return workloads;
}
it('holds the complete historical baseline pins across a later Ready root without reissuing the retired root', async () => {
  const f = await fixture(2);
  try {
    const first = await retainedRoot(f, 'a', 'before');
    const reference = await f.owner.captureBaselineReference(first);
    expect(f.storage.observation().activePins).toBe(1);
    await retainedRoot(f, 'b', 'after');
    expect(f.storage.observation().activePins).toBe(2);
    await expect(assertLocalRuntimeOutputReuseCurrent(first)).rejects.toThrow('UNISSUED');
    await expect(f.owner.reproveBaselineReference(reference)).resolves.toBe(first);
    f.owner.releaseBaselineReference(reference); f.owner.releaseBaselineReference(reference);
    expect(f.storage.observation().activePins).toBe(1);
    await expect(f.owner.reproveBaselineReference(reference)).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});
it('keeps shared serving pins after the warm baseline hold is released', async () => {
  const f = await fixture(2);
  try {
    const first = await retainedRoot(f, 'a', 'before', true), reference = await f.owner.captureBaselineReference(first);
    const second = await retainedRoot(f, 'b', 'after', true);
    f.owner.releaseBaselineReference(reference);
    expect(f.storage.observation().activePins).toBe(2);
    await assertLocalRuntimeOutputReuseCurrent(second);
  } finally { await f.close(); }
});
it('requires the exact serving completed root and same owner before baseline capture or field reads', async () => {
  const f = await fixture(2), foreign = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'foreign'), 'eligible-http', policy(2));
  try {
    const first = await retainedRoot(f, 'a', 'before'), reference = await f.owner.captureBaselineReference(first);
    await expect(f.owner.captureBaselineReference(structuredClone(first))).rejects.toThrow('UNISSUED');
    await expect(foreign.captureBaselineReference(first)).rejects.toThrow('UNISSUED');
    await expect(foreign.reproveBaselineReference(reference)).rejects.toThrow('UNISSUED');
    let reads = 0;
    const proxy = new Proxy(reference, { get() { reads++; throw Error('NEUTRAL_NO_FIELDS'); } });
    await expect(f.owner.reproveBaselineReference(proxy)).rejects.toThrow('UNISSUED');
    expect(() => f.owner.releaseBaselineReference({ ...reference })).toThrow('UNISSUED');
    expect(reads).toBe(0);
    await retainedRoot(f, 'b', 'after');
    await expect(f.owner.captureBaselineReference(first)).rejects.toThrow('UNISSUED');
    await f.owner.close();
    await expect(f.owner.reproveBaselineReference(reference)).rejects.toThrow('UNISSUED');
    f.owner.releaseBaselineReference(reference);
    expect(f.owner.baselineReferenceObservation()).toEqual({ state: 'closed', activeReferences: 0, maximumReferences: 2 });
  } finally { await foreign.close(); await f.close(); }
});
it('refuses a clean quota-fallback root rather than claiming it has a complete pinned baseline', async () => {
  const f = await fixture(0);
  try {
    const allocation = f.allocation, artifacts = [await artifact(allocation.directory, 'alpha')];
    const workloads = lower(allocation.directory, artifacts); f.owner.bindCleanRoot(workloads);
    await f.owner.commitServingRoot(workloads, async () => {});
    await expect(f.owner.captureBaselineReference(workloads)).rejects.toThrow('UNISSUED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});
it('bounds private baseline references independently of physical pins and restores capacity on idempotent release', async () => {
  const f = await fixture(2);
  try {
    const root = await retainedRoot(f, 'a', 'before');
    const first = await f.owner.captureBaselineReference(root), second = await f.owner.captureBaselineReference(root);
    await expect(f.owner.captureBaselineReference(root)).rejects.toThrow('REFERENCE_BUDGET_EXCEEDED');
    expect(f.owner.baselineReferenceObservation()).toEqual({ state: 'open', activeReferences: 2, maximumReferences: 2 });
    expect(f.storage.observation().activePins).toBe(1);
    f.owner.releaseBaselineReference(first); f.owner.releaseBaselineReference(first);
    const third = await f.owner.captureBaselineReference(root);
    await expect(f.owner.reproveBaselineReference(second)).resolves.toBe(root);
    await expect(f.owner.reproveBaselineReference(third)).resolves.toBe(root);
  } finally { await f.close(); }
});
it('detects a changed historical baseline after Ready retirement rather than trusting a retained counter', async () => {
  const f = await fixture(2);
  try {
    const first = await retainedRoot(f, 'a', 'before'), reference = await f.owner.captureBaselineReference(first);
    await retainedRoot(f, 'b', 'after');
    await writeFile(first.processes[0]?.artifact.source ?? '', 'export const foreignBytes = true;');
    await expect(f.owner.reproveBaselineReference(reference)).rejects.toThrow('INVENTORY_CHANGED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});


it('refuses byte-only publisher roots even when every supplied artifact is immutably placed', async () => {
  const f = await fixture(2);
  try {
    const artifacts = [await artifact(f.allocation.directory, 'alpha')];
    const prepared = await f.owner.prepare(artifacts, lower(f.allocation.directory, artifacts));
    expect(prepared.workingDirectories.length).toBe(1);
    const workloads = lower(f.allocation.directory, prepared.artifacts, prepared.workingDirectories);
    f.owner.bind(workloads, prepared); await f.owner.commitServingRoot(workloads, async () => {});
    await expect(f.owner.captureBaselineReference(workloads)).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});
it('joins an accepted baseline file reproof before owner close releases its real pins', async () => {
  const f = await fixture(2); let release: () => void = () => {}, entered: () => void = () => {};
  const reading = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  let checking: Promise<unknown> | undefined;
  try {
    const root = await retainedRoot(f, 'a', 'before'), reference = await f.owner.captureBaselineReference(root);
    const source = root.processes[0]?.artifact.source;
    if (!source) throw Error('MISSING_NEUTRAL_ARTIFACT');
    // Force the currentness check down the joined byte-read path without
    // changing the sealed content.
    await utimes(source, 1700000000, 1700000000);
    pendingRead.hold = async () => { entered(); await held; };
    checking = f.owner.reproveBaselineReference(reference); void checking.catch(() => {}); await reading;
    let joined = false; const closing = f.owner.close().then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false);
    expect(f.storage.observation()).toMatchObject({ state: 'open', activePins: 1 });
    expect(f.owner.baselineReferenceObservation()).toEqual({ state: 'closing', activeReferences: 1, maximumReferences: 2 });
    release(); await expect(checking).rejects.toThrow('UNISSUED'); await closing;
    expect(joined).toBe(true); expect(f.storage.observation().activePins).toBe(0);
  } finally { release(); pendingRead.hold = undefined; await checking?.catch(() => {}); await f.close(); }
});


it.each(['membership', 'metadata'] as const)('refuses a partial or retargeted complete-generation %s binding', async mode => { // typecast: closed neutral complete-binding cases.
  const f = await fixture(2);
  try {
    const artifacts = [await artifact(f.allocation.directory, 'alpha'), await artifact(f.allocation.directory, 'beta')];
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const full = await f.owner.prepare(artifacts, lower(f.allocation.directory, artifacts), undefined, generation);
    const workloads = lower(f.allocation.directory, full.artifacts, full.workingDirectories); f.owner.bind(workloads, full);
    const first = artifacts[0]; if (!first) throw Error('NEUTRAL_ARTIFACT');
    const supplied = mode === 'membership' ? [first] : [{ ...first, readiness: { path: '/other', port: 8080 } }, ...artifacts.slice(1)];
    const partial = await f.owner.prepare(supplied, workloads, undefined, generation);
    expect(() => f.owner.bind(workloads, partial)).toThrow('UNISSUED');
  } finally { await f.close(); }
});

it.each([
  { perGeneration: 268, total: 1073, expected: 'cold-inventory-refusal' },
  { perGeneration: 1024, total: 1073, expected: 'warm-reservation-refusal' },
  { perGeneration: 1024, total: 2048, expected: 'two-pins-plus-recovery-reservation' },
])('accounts for cold bytes, NEXT reservation and pinned recovery under independent explicit caps: $expected', async selected => {
  // Small real neutral bytes model the same arithmetic. These are not original
  // totals, new defaults or a genuine compiler-origin/Ready/launch proof.
  const supplied = { maximumGenerations: 3, maximumStoredBytes: selected.total, maximumPins: 2,
    inventory: { maximumEntries: 64, maximumBytes: selected.perGeneration, maximumDepth: 8 } };
  const f = await fixture(2, 64, supplied);
  try {
    const coldFile = join(f.allocation.directory, 'cold.mjs');
    await writeFile(coldFile, 'c'.repeat(930), { mode: 0o600 });
    const writer = inertJoinedWriter(f.allocation.directory);
    if (selected.expected === 'cold-inventory-refusal') {
      await expect(f.storage.complete(f.allocation, writer)).rejects.toThrow('INVENTORY_BUDGET_EXCEEDED');
      expect(f.storage.observation()).toMatchObject({ completedGenerations: 0,
        lastInventoryBudgetRefusal: { limit: 'bytes', observed: 930, maximum: 268 } });
      return;
    }
    const cold = await f.storage.complete(f.allocation, writer), coldPin = await f.storage.pin(cold);
    expect(f.storage.observation()).toMatchObject({ chargedBytes: 930, activePins: 1 });
    if (selected.expected === 'warm-reservation-refusal') {
      await expect(f.storage.allocate('b'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
      expect(f.storage.observation()).toMatchObject({ chargedBytes: 930, allocatedGenerations: 1, storedBytesRefusals: 1 });
      await coldPin.assertCurrent(); return;
    }
    const next = await f.storage.allocate('b'.repeat(64));
    expect(f.storage.observation().chargedBytes).toBe(1954);
    await writeFile(join(next.directory, 'warm.mjs'), 'w'.repeat(64), { mode: 0o600 });
    const warm = await f.storage.complete(next, inertJoinedWriter(next.directory)), warmPin = await f.storage.pin(warm);
    expect(f.storage.observation()).toMatchObject({ chargedBytes: 994, activePins: 2 });
    await coldPin.assertCurrent(); await warmPin.assertCurrent();
    await f.storage.allocate('c'.repeat(64));
    expect(f.storage.observation()).toMatchObject({ chargedBytes: 2018, allocatedGenerations: 3, activePins: 2 });
    await expect(f.storage.allocate('d'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    await coldPin.assertCurrent(); await warmPin.assertCurrent();
    expect(await readFile(coldFile, 'utf8')).toBe('c'.repeat(930));
  } finally { await f.close(); }
});


it('records a closed negative comparison from the original reproof and preserves the same refusal', async () => {
  const f = await fixture(1);
  try {
    const file = join(f.allocation.directory, 'runtime.mjs');
    await writeFile(file, 'original', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await writeFile(file, 'modified', { mode: 0o600 });
    await expect(f.storage.pin(generation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    expect(f.owner.retentionObservation()).toMatchObject({ inventoryCurrentnessRefusals: 1,
      lastInventoryCurrentnessRefusal: { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: true,
        changes: { addedFiles: 0, removedFiles: 0, changedFiles: 1, addedDirectories: 0, removedDirectories: 0, changedDirectories: 0,
          familyMask: 4096, logicalBytesDirection: 'same' } } });
    const sample = f.owner.retentionObservation();
    expect(Object.isFrozen(sample?.lastInventoryCurrentnessRefusal)).toBe(true);
    expect(JSON.stringify(sample)).not.toContain(file);
    expect(JSON.stringify(sample)).not.toContain('modified');
  } finally { await f.close(); }
});

it('reuses verified bytes through the warm pin and rehashes an edited file even with restored mtime', async () => {
  const f = await fixture(1);
  try {
    const file = join(f.allocation.directory, 'runtime.mjs');
    await writeFile(file, 'original', { mode: 0o600 });
    await utimes(file, 1700000000, 1700000000);
    const before = await stat(file, { bigint: true });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const pin = await f.storage.pin(generation);
    pendingRead.hold = async () => { throw Error('NEUTRAL_UNCHANGED_FILE_WAS_READ'); };
    try { await pin.assertRetainedFilesCurrent(); }
    finally { pendingRead.hold = undefined; }
    await writeFile(file, 'modified');
    await utimes(file, 1700000000, 1700000000);
    const after = await stat(file, { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.size).toBe(before.size);
    await expect(pin.assertRetainedFilesCurrent()).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    pin.release();
    await expect(pin.assertRetainedFilesCurrent()).rejects.toThrow('LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED');
  } finally { await f.close(); }
});

it('keeps a post-seal runtime-relative file addition ineligible and projects only its fixed artifact family', async () => {
  const f = await fixture(1);
  try {
    const context = join(f.allocation.directory, 'reactive'); await mkdir(context, { mode: 0o700 });
    await writeFile(join(context, 'runtime.mjs'), 'export const value = 1;', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const pin = await f.storage.pin(generation);
    await writeFile(join(context, 'NEUTRAL_RUNTIME_STATE'), 'NEUTRAL_PRIVATE_CONTENT', { mode: 0o600 });
    await expect(pin.assertCurrent()).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    const detail = f.owner.retentionObservation()?.lastInventoryCurrentnessRefusal;
    expect(detail).toEqual({ phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: false,
      changes: { addedFiles: 1, removedFiles: 0, changedFiles: 0, addedDirectories: 0, removedDirectories: 0, changedDirectories: 0,
        familyMask: 128, logicalBytesDirection: 'increase' } });
    expect(Object.isFrozen(detail?.changes)).toBe(true);
    expect(JSON.stringify(detail)).not.toMatch(/NEUTRAL|sha256:|\/runtime/u);
    // The failure does not rebaseline; removing the observation cannot turn it
    // into an issued replacement generation or bypass the same full guard.
    await expect(pin.assertCurrent()).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
  } finally { await f.close(); }
});

it('preserves nominal unknown-field and owner failures without reclassifying them as inventory comparisons', async () => {
  const f = await fixture(1);
  try {
    const file = join(f.allocation.directory, 'runtime.mjs');
    await writeFile(file, 'original', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await expect(f.storage.pin({ ...generation })).rejects.toThrow('RETENTION_UNISSUED');
    expect(f.owner.retentionObservation()?.inventoryCurrentnessRefusals).toBe(0);
    expect(f.owner.retentionObservation()?.lastInventoryCurrentnessRefusal).toBeUndefined();
  } finally { await f.close(); }
});


it('keeps original root-currentness refusal distinct from inventory comparison', async () => {
  const f = await fixture(1);
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'unchanged', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await chmod(f.allocation.directory, 0o755);
    await expect(f.storage.pin(generation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    expect(f.owner.retentionObservation()?.lastInventoryCurrentnessRefusal).toEqual({ phase: 'directory-before' });
  } finally { await f.close(); }
});

it('records visitor refusal without reading copied or proxy error fields', async () => {
  const f = await fixture(1); let reads = 0;
  try {
    const file = join(f.allocation.directory, 'runtime.mjs');
    await writeFile(file, 'unchanged', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await chmod(file, 0o666);
    let cause: unknown;
    try { await f.storage.pin(generation); } catch (value) { cause = value; }
    expect(cause).toBeInstanceOf(Error);
    expect(localRuntimeGenerationInventoryCurrentnessObservation(cause)).toEqual({ phase: 'inventory-observation' });
    for (const copied of [{ phase: 'inventory-observation' },
      { get phase() { reads++; throw new Error('NEUTRAL_GETTER'); } },
      new Proxy({}, { get() { reads++; throw new Error('NEUTRAL_PROXY'); }, ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
      expect(localRuntimeGenerationInventoryCurrentnessObservation(copied)).toBeUndefined();
    }
    expect(reads).toBe(0);
  } finally { await f.close(); }
});

it('does not convert a genuine bounded reproof overflow into optional clean retention fallback', async () => {
  const f = await fixture(1, 2);
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'a', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await writeFile(join(f.allocation.directory, 'second'), 'b', { mode: 0o600 });
    await writeFile(join(f.allocation.directory, 'third'), 'c', { mode: 0o600 });
    await expect(optionalLocalRuntimeGenerationRetention(() => f.storage.pin(generation))).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    expect(f.owner.retentionObservation()?.lastInventoryCurrentnessRefusal).toEqual({
      phase: 'inventory-observation', budget: { limit: 'entries', observed: 3, maximum: 2 } });
  } finally { await f.close(); }
});

it('carries a delayed parent reproof refusal through the existing compilation observation scope', async () => {
  const f = await fixture(1), progress = createCompilationObservation();
  try {
    const file = join(f.allocation.directory, 'runtime.mjs');
    await writeFile(file, 'original', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await writeFile(file, 'modified', { mode: 0o600 });
    await expect(progress.run(async () => { await Promise.resolve(); return f.storage.pin(generation); }))
      .rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    expect(progress.snapshot()).toMatchObject({ state: 'failed', generationRetention: {
      inventoryCurrentnessRefusals: 1,
      lastInventoryCurrentnessRefusal: { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: true } } });
    expect(JSON.stringify(progress.snapshot())).not.toContain(file);
    expect(JSON.stringify(progress.snapshot())).not.toContain('modified');
  } finally { await f.close(); }
});


it('distinguishes a final real directory refusal after the full visitor completed', async () => {
  const f = await fixture(1); let checks = 0;
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'unchanged', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    // Test-only deterministic scheduling. The SECOND actual nominal-directory
    // guard sees a real changed mode; the production proof is never bypassed.
    reproofDirectoryProbe.before = async () => {
      checks++;
      if (checks === 2) await chmod(f.allocation.directory, 0o755);
    };
    await expect(f.storage.pin(generation)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
    expect(checks).toBe(2);
    expect(f.owner.retentionObservation()?.lastInventoryCurrentnessRefusal).toEqual({ phase: 'directory-after' });
    expect(f.owner.retentionObservation()?.inventoryCurrentnessRefusals).toBe(1);
  } finally { reproofDirectoryProbe.before = undefined; await f.close(); }
});

it('writes a durable custody record for each completed generation, outside the generation directory', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'export const value=1;', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    const record = await readLocalRuntimeGenerationCustody(dirname(dirname(f.allocation.directory)), basename(f.allocation.directory));
    expect(record).toMatchObject({ origin: 'created', state: 'recorded', recordedBy: 'archimancy.localRuntimeGenerationRetention' });
    expect(record.inventory.digest).toBe(generation.inventory.digest);
    expect(record.inventory.files.map(file => file.path)).toEqual(['runtime.mjs']);
    // The record is not a member of the generation, so the original inventory still holds.
    await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory);
  } finally { await f.close(); }
});

it('does not fail a generation when its custody record cannot be written, and says so without paths', async () => {
  const f = await fixture(); const warnings: { message: string; code: string }[] = [];
  const spy = vi.spyOn(process, 'emitWarning').mockImplementation((message: string | Error, options?: unknown) => {
    warnings.push({ message: String(message), code: String(Reflect.get(Object(options), 'code')) });
  });
  try {
    await writeFile(join(dirname(dirname(f.allocation.directory)), 'runtime-custody'), 'blocks the record directory', { mode: 0o600 });
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'export const value=1;', { mode: 0o600 });
    const generation = await f.storage.complete(f.allocation, inertJoinedWriter(f.allocation.directory));
    await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe('ARCHIMANCY_RUNTIME_GENERATION_CUSTODY_WRITE_FAILED');
    expect(warnings[0]?.message).toContain('publication state not established');
    expect(warnings[0]?.message).not.toContain('generation left unrecorded');
    expect(warnings[0]?.message).not.toContain(f.root);
  } finally { spy.mockRestore(); await f.close(); }
});


it.each([
  { stop: 'owner-loss', writeFails: false }, { stop: 'owner-loss', writeFails: true },
  { stop: 'close', writeFails: false }, { stop: 'close', writeFails: true },
])('refuses retained publication on $stop during advisory write, writeFails=$writeFails', async selected => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-custody-currentness-')));
  const lost = new Error('NEUTRAL_OWNER_EXPIRED'); let ownerLost = false;
  const store = createLocalRuntimeGenerationRetention(root, policy(), async () => { if (ownerLost) throw lost; });
  let closing: Promise<void> | undefined;
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  try {
    const allocation = await store.allocate('a'.repeat(64));
    await writeFile(join(allocation.directory, 'runtime.mjs'), 'export const neutral=true;', { mode: 0o600 });
    if (selected.writeFails) await writeFile(join(root, 'runtime-custody'), 'neutral record-directory blocker', { mode: 0o600 });
    custodyWriteProbe.after = async () => {
      if (selected.stop === 'owner-loss') ownerLost = true;
      else closing = store.close(); // do not await the currently executing serial call
    };
    const completing = store.complete(allocation, inertJoinedWriter(allocation.directory));
    if (selected.stop === 'owner-loss') await expect(completing).rejects.toBe(lost);
    else await expect(completing).rejects.toThrow('RETENTION_UNISSUED');
    expect(store.observation()).toMatchObject({ completedGenerations: 0, activePins: 0, chargedBytes: policy().inventory.maximumBytes });
    expect(warning).toHaveBeenCalledTimes(selected.writeFails ? 1 : 0);
    expect(await readFile(join(allocation.directory, 'runtime.mjs'), 'utf8')).toBe('export const neutral=true;');
    await closing;
  } finally { delete custodyWriteProbe.after; warning.mockRestore(); await store.close(); await rm(root, { recursive: true, force: true }); }
});


it('does not turn a consequential unresolved publication into an unrecorded warning or retained success', async () => {
  const f = await fixture();
  // Existing same-function write seam: this control isolates the retention catch,
  // while the custody test independently faults the real temp unlink boundary.
  const original = new Error('neutral-private-IO-failure');
  const failure = new Error('LOCAL_RUNTIME_GENERATION_CUSTODY_RECORD_PUBLICATION_UNRESOLVED', { cause: original });
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  try {
    await writeFile(join(f.allocation.directory, 'runtime.mjs'), 'export const neutral=true;', { mode: 0o600 });
    custodyWriteProbe.after = async () => { throw failure; };
    const writer = inertJoinedWriter(f.allocation.directory);
    await expect(f.storage.complete(f.allocation, writer)).rejects.toBe(failure);
    delete custodyWriteProbe.after; // an apparent later success cannot erase this original failed publication
    await expect(f.storage.complete(f.allocation, writer)).rejects.toBe(failure);
    expect(failure.cause).toBe(original); expect(warning).not.toHaveBeenCalled();
    expect(f.storage.observation()).toMatchObject({ completedGenerations: 0, activePins: 0, chargedBytes: policy().inventory.maximumBytes });
  } finally { delete custodyWriteProbe.after; warning.mockRestore(); await f.close(); }
});
