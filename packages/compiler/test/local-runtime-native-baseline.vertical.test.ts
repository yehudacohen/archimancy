// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert source integration: the REAL native compile function, manifest reader,
// generation inventory/publisher/pins and nominal lowering run over private files.
// Joined compiler result/completion, parser and explicit toolchain-absence are
// inert seams. Native toolchain construction is a throwing inverse, not a live
// probe. No authored source, child, esbuild context, provider or app executes.
// Selected integrity-only regressions below delegate to the real owner scope,
// configuration validator and byte checker after nominal fixture compilation;
// their syntax parser/compiler-child seams still cannot launch a real child.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { assertApiLocalApplicationRuntimeConfiguration, captureLocalRuntimeNativeBaseline, compileApiLocalApplicationRuntime, createApiLocalQueryCompilerLifetime, localApplicationRuntimeSourceIdentity,
  releaseLocalRuntimeNativeBaseline, reproveLocalRuntimeNativeBaseline, reproveLocalRuntimeNativeBaselineLowering } from '../src/pipeline/local-application-runtime.js';
import type { LocalRuntimeCompilerEmissionDescriptor, LocalRuntimeCompilerEmissionResult } from '../src/pipeline/local-runtime-compiler-process.js';
import { isLocalRuntimePreflightOwnerCancellation } from '../src/pipeline/local-runtime-preflight-process.js';
import { snapshotLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint-data.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

const seam = vi.hoisted(() => ({
  produce: undefined as undefined | ((input: LocalRuntimeCompilerEmissionDescriptor) => Promise<LocalRuntimeCompilerEmissionResult>),
  origins: new WeakMap<object, { input: LocalRuntimeCompilerEmissionDescriptor; writer: Readonly<{ directory: string }> }>(),
  writers: new WeakMap<object, string>(), parseCalls: 0, refuseParse: false,
  realValidation: false, insideRealEntrypoint: false, lastRealFailure: undefined as unknown,
  pretendFailure: undefined as Error | undefined,
  heldOpenSource: undefined as string | undefined, openWait: undefined as Promise<void> | undefined,
  openCount: 0, changeAtOpen: false, recognizeOwnerCancellation: true,
  installedToolchain: false, toolchainEvents: [] as string[],
}));
// Forward real filesystem behavior. Only an exact neutral byte-check open can
// be held or mutated by the fixture; no ESM namespace spy or fake read result.
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, async open(...args: Parameters<typeof actual.open>) {
    const handle = await actual.open(...args);
    try {
      if (seam.insideRealEntrypoint && args[0] === seam.heldOpenSource) {
        seam.openCount++;
        await seam.openWait;
        if (seam.changeAtOpen && seam.openCount === 1) {
          await actual.writeFile(args[0], 'export const neutral="other";', { mode: 0o600 });
        }
      }
      return handle;
    } catch (cause) { await handle.close(); throw cause; }
  } };
});
// Causal removal control for the one corrected configuration-catch bridge.
// The owner scope and cancellation Error are still genuinely Source-issued.
vi.mock('../src/pipeline/local-runtime-preflight-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-preflight-process.js')>();
  return { ...actual, isLocalRuntimePreflightOwnerCancellation: (cause: unknown) =>
    seam.recognizeOwnerCancellation && actual.isLocalRuntimePreflightOwnerCancellation(cause) };
});
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual,
    async runIsolatedLocalRuntimeCompiler(input: LocalRuntimeCompilerEmissionDescriptor) {
      // There is deliberately NO fallback to a real child.
      if (!seam.produce) throw Error('NEUTRAL_INERT_PRODUCER_REQUIRED');
      const snapshot = actual.snapshotLocalRuntimeCompilerEmissionDescriptor(input), result = await seam.produce(snapshot);
      const writer = Object.freeze({ directory: snapshot.outDir });
      seam.writers.set(writer, snapshot.outDir); seam.origins.set(result, { input: snapshot, writer }); return result;
    },
    isIssuedLocalRuntimeCompilerEmissionResult(value: object) { return seam.origins.has(value); },
    localRuntimeCompilerEmissionInput(value: object) { const origin = seam.origins.get(value); if (!origin) throw Error('NEUTRAL_UNISSUED'); return origin.input; },
    localRuntimeCompilerGenerationCompletion(value: object) { const origin = seam.origins.get(value); if (!origin) throw Error('NEUTRAL_UNISSUED'); return origin.writer; },
    assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
      if (seam.writers.get(value) !== directory) actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
    },
  };
});
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-entrypoint-validation.js')>();
  const parse = async (input: Parameters<typeof actual.assertLocalRuntimeEntrypoint>[0]) => {
    seam.parseCalls++; if (seam.refuseParse) throw Error('NEUTRAL_PARSER_REFUSAL');
    if (!seam.realValidation) return;
    seam.insideRealEntrypoint = true;
    try {
      if (seam.pretendFailure) throw seam.pretendFailure;
      await actual.assertLocalRuntimeEntrypoint(input);
    } catch (cause) { seam.lastRealFailure = cause; throw cause; }
    finally { seam.insideRealEntrypoint = false; }
  };
  return { ...actual,
    withIsolatedNativeRuntimePreflight: async <T>(run: () => Promise<T>,
      policy?: Parameters<typeof actual.withIsolatedNativeRuntimePreflight>[1], signal?: AbortSignal) =>
      seam.realValidation ? actual.withIsolatedNativeRuntimePreflight(run, policy, signal) : run(),
    assertLocalRuntimeEntrypoint: parse,
    assertLocalRuntimeEntrypoints: async (inputs: readonly Parameters<typeof actual.assertLocalRuntimeEntrypoint>[0][]) => {
      for (const input of inputs) await parse(input);
    } };
});
// Do not let an already-published workspace portable manifest turn this
// real-function source fixture into native SDK/toolchain execution.
vi.mock('../src/bundling/compiler-owned-toolchain-artifact.js', async original => {
  const actual = await original<typeof import('../src/bundling/compiler-owned-toolchain-artifact.js')>();
  return { ...actual, usesInstalledCompilerOwnedToolchain: async () => seam.installedToolchain,
    createCompilerOwnedToolchain() {
      if (!seam.installedToolchain) throw Error('NEUTRAL_NATIVE_TOOLCHAIN_MUST_NOT_OPEN');
      return {
        async initialize() { seam.toolchainEvents.push('initialize'); },
        async close() { seam.toolchainEvents.push('close'); },
      };
    } };
});
afterEach(() => {
  seam.produce = undefined; seam.parseCalls = 0; seam.refuseParse = false;
  seam.realValidation = false; seam.insideRealEntrypoint = false; seam.lastRealFailure = undefined;
  seam.pretendFailure = undefined; seam.heldOpenSource = undefined; seam.openWait = undefined;
  seam.openCount = 0; seam.changeAtOpen = false; seam.recognizeOwnerCancellation = true; vi.restoreAllMocks();
  seam.installedToolchain = false; seam.toolchainEvents.length = 0;
});
const digest = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;
async function fixture(retain: boolean | 'memo-only' = true, maximumBytes = 65536, maximumStoredBytes = 262144) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-baseline-')));
  const selected = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'),
    retain === 'memo-only' ? null : 'eligible-http-and-query',
    retain === 'memo-only' ? undefined : { maximumGenerations: 4, maximumStoredBytes, maximumPins: 4, inventory: { maximumEntries: 64, maximumBytes, maximumDepth: 8 } });
  const entrypoint = join(root, 'app.ts'); await writeFile(entrypoint, '// Neutral descriptor only; never imported.');
  let lastInput: LocalRuntimeCompilerEmissionDescriptor | undefined;
  seam.produce = async input => {
    lastInput = input;
    const http = [];
    for (const name of ['alpha', 'beta']) {
      const artifactDir = join(input.outDir, name), source = join(artifactDir, 'runtime.mjs');
      const text = `export const neutral=${JSON.stringify(name)};`, hash = digest(text);
      await mkdir(artifactDir, { mode: 0o700 }); await writeFile(source, text, { mode: 0o600 });
      const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name, workloadName: name,
        role: 'http', artifactDir, sourcePath: source, sourceDigest: hash, entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
      http.push({ nodeId: `server.${name}`, name, source, digest: hash, executionNodeIds: [`server.${name}`], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 }, container });
    }
    const manifest = JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, http, migrations: [] } });
    const manifestJsonPath = join(input.outDir, 'typekro/typekro-composition.json');
    await mkdir(dirname(manifestJsonPath), { mode: 0o700 }); await writeFile(manifestJsonPath, manifest, { mode: 0o600 });
    // Match the current emission codec's complete footprint/reference DATA.
    // Original compile child and unit-opening remain inert; this is not a
    // transferable genuine compiler-unit token or a physical qualification.
    const runtimeFootprint = snapshotLocalDevRuntimeFootprint({
      state: 'complete', sourceBundleDigest: input.sourceBundleDigest,
      compilerUnit: { digest: digest('neutral-unit'), manifestDigest: digest('neutral-manifest'),
        layoutDigest: digest('neutral-layout'), tupleDigest: digest('neutral-tuple'), files: 1 },
      bundleURL: 'file:///neutral/discovery.mjs', roots: [root],
      baseline: { tuple: 'neutral', imports: [], files: [] }, resolutions: [], hostEntrypoint: join(root, 'host.mjs'),
    });
    return Object.freeze({ manifestJsonPath, manifestDigest: digest(manifest), consumedWeb: false,
      privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [],
      ...(input.captureRuntimeFootprint ? { runtimeFootprint } : {}) });
  };
  const input = { ...selected, entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    ...(retain ? { outputReuseLifetime: owner } : {}), configurationEnvironment: { NEUTRAL_LABEL: 'before' },
    sourceBundleDigest: digest('neutral'), sourceGraphDigest: digestApplicationDeploymentValue(selected.graph), sourcePlanDigest: digestApplicationDeploymentValue(selected.plan),
    expectedRuntimeSourceIdentity: await localApplicationRuntimeSourceIdentity(selected.graph, entrypoint) };
  return { root, owner, input, graph: selected.graph, lastInput: () => lastInput,
    compile: () => compileApiLocalApplicationRuntime(input),
    close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}

it('selects the memo compiler for an installed full Local startup with ordinary launch placement', async () => {
  const f = await fixture('memo-only');
  seam.installedToolchain = true;
  try {
    const root = await f.compile();
    const descriptor = f.lastInput();
    expect(descriptor?.captureRuntimeFootprint).toBe(true);
    expect(descriptor).not.toHaveProperty('requireRootQueryBaseline');
    expect(descriptor).not.toHaveProperty('discoveryRoot');
    expect(f.owner.placementEnabled).toBe(false);
    expect(root.processes).toHaveLength(2);
    expect(root.processes.map(process => process.props.cwd)).toEqual([descriptor?.outDir, descriptor?.outDir]);
    expect(seam.toolchainEvents).toEqual(['initialize']);
  } finally { await f.close(); }
  expect(seam.toolchainEvents).toEqual(['initialize', 'close']);
});

it('links only the successful native root to its immutable cold input after issuer Ready', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(); expect(seam.parseCalls).toBe(2); expect(root.processes).toHaveLength(2);
    await expect(captureLocalRuntimeNativeBaseline(root, f.graph)).rejects.toThrow('UNISSUED');
    // Explicit inert Ready seam: no live root, effect or claim qualification.
    await f.owner.commitServingRoot(root, async () => {});
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph);
    f.input.configurationEnvironment.NEUTRAL_LABEL = 'after';
    const baseline = await reproveLocalRuntimeNativeBaseline(token, f.graph);
    expect(baseline.workloads).toBe(root); expect(baseline.graph).toBe(f.graph); expect(baseline.input).toBe(f.lastInput());
    expect(baseline.input.configurationEnvironment).toEqual({ NEUTRAL_LABEL: 'before' }); expect(Object.isFrozen(baseline.input)).toBe(true);
    releaseLocalRuntimeNativeBaseline(token); releaseLocalRuntimeNativeBaseline(token);
    await expect(reproveLocalRuntimeNativeBaseline(token, f.graph)).rejects.toThrow('check=released');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});
it('refuses copies, foreign equal graphs and trapping handles before token field reads', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(); await f.owner.commitServingRoot(root, async () => {});
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph); let reads = 0;
    const trapped = new Proxy(token, { get() { reads++; throw Error('NEUTRAL_NO_FIELD_READS'); } });
    for (const value of [{ ...root }, { kind: 'native-runtime-baseline' }, trapped, undefined]) {
      await expect(captureLocalRuntimeNativeBaseline(value, f.graph)).rejects.toThrow('check=origin');
      await expect(reproveLocalRuntimeNativeBaseline(value, f.graph)).rejects.toThrow('check=origin');
      expect(() => releaseLocalRuntimeNativeBaseline(value)).toThrow('check=origin');
    }
    expect(reads).toBe(0);
    await expect(captureLocalRuntimeNativeBaseline(root, structuredClone(f.graph))).rejects.toThrow('check=graph');
    await expect(reproveLocalRuntimeNativeBaseline(token, structuredClone(f.graph))).rejects.toThrow('check=graph');
  } finally { await f.close(); }
});
it('retains historical bytes across a new Ready root without reissuing the retired root', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(); await f.owner.commitServingRoot(root, async () => {});
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph);
    const next = await f.compile(); await f.owner.commitServingRoot(next, async () => {});
    await expect(assertLocalRuntimeOutputReuseCurrent(root)).rejects.toThrow('UNISSUED');
    expect((await reproveLocalRuntimeNativeBaseline(token, f.graph)).workloads).toBe(root);
    await expect(captureLocalRuntimeNativeBaseline(root, f.graph)).rejects.toThrow('UNISSUED');
    await f.owner.close(); await expect(reproveLocalRuntimeNativeBaseline(token, f.graph)).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});
it('does not register a clean compile without complete retained storage', async () => {
  const f = await fixture(false);
  try { const root = await f.compile(); await expect(captureLocalRuntimeNativeBaseline(root, f.graph)).rejects.toThrow('check=origin'); }
  finally { await f.close(); }
});
it('rechecks actual retained bytes rather than accepting the native token as currentness', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(); await f.owner.commitServingRoot(root, async () => {});
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph), input = f.lastInput(); if (!input) throw Error('NEUTRAL_NO_INPUT');
    await writeFile(join(input.outDir, 'alpha/runtime.mjs'), 'changed', { mode: 0o600 });
    await expect(reproveLocalRuntimeNativeBaseline(token, f.graph)).rejects.toThrow('INVENTORY_CHANGED');
  } finally { await f.close(); }
});
it('retains no baseline origin from a parser-refused compilation', async () => {
  const f = await fixture();
  try { seam.refuseParse = true; await expect(f.compile()).rejects.toThrow('NEUTRAL_PARSER_REFUSAL'); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0); }
  finally { await f.close(); }
});

it('retains the final selected native lowering, and refuses nested input mutation', async () => {
  const f = await fixture();
  try {
    const externalConfiguration: { implementationId: string; environment: { name: string; value: string }[] }[] = [];
    const root = await compileApiLocalApplicationRuntime({ ...f.input, externalConfiguration });
    await f.owner.commitServingRoot(root, async () => {}); // Explicit inert Ready seam.
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph);
    const before = await reproveLocalRuntimeNativeBaselineLowering(token, f.graph);
    expect(before.lowering.graph).toBe(f.graph); expect(before.lowering.plan).toBe(f.input.plan);
    expect(before.lowering.requirements).toBe(f.input.requirements);
    expect(before.lowering.artifacts).toEqual(root.processes.map(row => row.artifact));
    expect(before.lowering.artifactWorkingDirectories).toEqual(root.processes.map(row => ({
      artifactId: `${row.artifact.role}:${row.artifact.nodeId}`, cwd: row.props.cwd,
    })));
    expect(Object.isFrozen(before.lowering)).toBe(true);
    // Ports are already frozen by their source owner. The emission migration
    // input is a separate nested array; mutation must invalidate the anchor.
    const migrations = before.lowering.migrations; if (!migrations) throw Error('NEUTRAL_MIGRATION_INPUT_REQUIRED');
    expect(Reflect.set(migrations, '0', { id: 'foreign' })).toBe(true);
    await expect(reproveLocalRuntimeNativeBaselineLowering(token, f.graph)).rejects.toThrow('check=lowering');
  } finally { await f.close(); }
});


it('required warm refuses real allocation capacity before compiler emission or parser work', async () => {
  const f = await fixture(true, 65536, 1);
  try {
    await expect(compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true }))
      .rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
    expect(f.lastInput()).toBeUndefined(); expect(seam.parseCalls).toBe(0);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});

it('required warm refuses real completed inventory capacity before parser and native baseline registration', async () => {
  const f = await fixture(true, 1);
  try {
    await expect(compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true }))
      .rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
    expect(f.lastInput()).toBeDefined(); expect(seam.parseCalls).toBe(0);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});

it('optional compilation retains clean cold fallback without granting later required warm eligibility', async () => {
  const f = await fixture(true, 1);
  try {
    const root = await f.compile(); expect(root.processes).toHaveLength(2); expect(seam.parseCalls).toBe(2);
    await expect(createApiLocalQueryCompilerLifetime(root, undefined, async () => root, new AbortController().signal))
      .rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
  } finally { await f.close(); }
});

it('required warm still runs successful native parser checks before any baseline can be issued', async () => {
  const f = await fixture();
  try {
    const root = await compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true });
    expect(seam.parseCalls).toBe(2);
    await expect(captureLocalRuntimeNativeBaseline(root, f.graph)).rejects.toThrow('UNISSUED');
    await f.owner.commitServingRoot(root, async () => {}); // Existing explicit inert Ready seam.
    const token = await captureLocalRuntimeNativeBaseline(root, f.graph);
    expect((await reproveLocalRuntimeNativeBaseline(token, f.graph)).workloads).toBe(root);
    releaseLocalRuntimeNativeBaseline(token);
  } finally { await f.close(); }
});

it('required warm preserves parser failure and cannot turn refusal into a retained root', async () => {
  const f = await fixture();
  try {
    seam.refuseParse = true;
    await expect(compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true }))
      .rejects.toThrow('NEUTRAL_PARSER_REFUSAL');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});

it('invalid required-tier scalar refuses before compiler emission', async () => {
  const f = await fixture();
  try {
    Object.defineProperty(f.input, 'requireRootQueryBaseline', { value: false });
    await expect(f.compile()).rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
    expect(f.lastInput()).toBeUndefined(); expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});

it('required warm leaves noncapacity compiler failures unchanged', async () => {
  const f = await fixture(), failure = Error('NEUTRAL_NONCAPACITY_EMISSION_REFUSAL');
  try {
    seam.produce = async () => { throw failure; };
    await expect(compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true })).rejects.toBe(failure);
    expect(seam.parseCalls).toBe(0); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});
it('required warm does not replace owner cancellation with a capacity classification', async () => {
  const f = await fixture(true, 1), cancellation = new AbortController();
  try {
    cancellation.abort();
    await expect(compileApiLocalApplicationRuntime({ ...f.input, compilerSignal: cancellation.signal, requireRootQueryBaseline: true }))
      .rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(f.lastInput()).toBeUndefined(); expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});
it('required warm cannot manufacture a retained origin when no owner was supplied', async () => {
  const f = await fixture(false);
  try {
    await expect(compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true }))
      .rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
    expect(f.lastInput()).toBeUndefined(); expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});

// The compile/lowering/manifest/generation origin above stays nominal. Only these
// integrity-only checks delegate through the REAL configuration validator,
// owner scope, byte checker and descriptor reads. No parser child can launch.
it('accepts unchanged nominal bytes through actual integrity-only configuration validation', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(), before = seam.parseCalls;
    seam.realValidation = true;
    await assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'integrity-only' });
    expect(seam.parseCalls - before).toBe(2); expect(seam.lastRealFailure).toBeUndefined();
  } finally { await f.close(); }
});

it.each([true, false])('actual awaited integrity-only cancellation keeps its Source identity only with the owned bridge enabled (%s)', async recognized => {
  const f = await fixture(), owner = new AbortController();
  let release: () => void = () => { throw Error('NEUTRAL_OPEN_WAIT_NOT_INITIALIZED'); };
  const hold = new Promise<void>(resolve => { release = resolve; });
  let validating: Promise<void> | undefined;
  try {
    const root = await f.compile(), input = f.lastInput(); if (!input) throw Error('NEUTRAL_NO_INPUT');
    seam.realValidation = true; seam.recognizeOwnerCancellation = recognized;
    seam.heldOpenSource = join(input.outDir, 'alpha/runtime.mjs'); seam.openWait = hold;
    validating = assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'integrity-only', compilerSignal: owner.signal });
    void validating.catch(() => {});
    await vi.waitFor(() => expect(seam.openCount).toBe(1));
    owner.abort(); release();
    const cause = await validating.then(() => { throw Error('NEUTRAL_CANCELLED_SUCCESS'); }, failure => failure);
    if (recognized) {
      expect(cause).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
      expect(cause).toBe(seam.lastRealFailure);
      expect(isLocalRuntimePreflightOwnerCancellation(cause)).toBe(true);
    } else {
      expect(cause).not.toBe(seam.lastRealFailure);
      expect(cause.message).toMatch(/^LOCAL_RUNTIME_ENTRYPOINT_INVALID/);
      expect(seam.lastRealFailure).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    }
  } finally { release(); await validating?.catch(() => {}); await f.close(); }
});

it('keeps a real changed-byte refusal from the actual integrity-only checker', async () => {
  const f = await fixture();
  try {
    const root = await f.compile(), input = f.lastInput(); if (!input) throw Error('NEUTRAL_NO_INPUT');
    seam.realValidation = true;
    // Mutation is after nominal pin/currentness admission, at the original
    // descriptor read itself; it does not bypass an earlier failing guard.
    seam.heldOpenSource = join(input.outDir, 'alpha/runtime.mjs'); seam.changeAtOpen = true;
    const cause = await assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'integrity-only' })
      .then(() => { throw Error('NEUTRAL_CHANGED_SUCCESS'); }, failure => failure);
    expect(seam.openCount).toBe(1); expect(cause).toBe(seam.lastRealFailure);
    expect(cause).toBeInstanceOf(Error);
    expect(cause.message).toMatch(/^LOCAL_RUNTIME_ENTRYPOINT_CHANGED/);
    expect(isLocalRuntimePreflightOwnerCancellation(cause)).toBe(false);
  } finally { await f.close(); }
});

it('does not exempt a copied cancellation code or message from the actual configuration guard', async () => {
  const f = await fixture();
  try {
    const root = await f.compile();
    seam.realValidation = true;
    const lookalike = Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'), { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    seam.pretendFailure = lookalike;
    expect(isLocalRuntimePreflightOwnerCancellation(lookalike)).toBe(false);
    const cause = await assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'integrity-only' })
      .then(() => { throw Error('NEUTRAL_FORGED_SUCCESS'); }, failure => failure);
    expect(cause).not.toBe(lookalike);
    expect(cause).toBeInstanceOf(Error); expect(cause.message).toMatch(/^LOCAL_RUNTIME_ENTRYPOINT_INVALID/);
  } finally { await f.close(); }
});
