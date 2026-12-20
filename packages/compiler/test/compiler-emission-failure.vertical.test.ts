import * as executionVocabularyModule from '../src/application-containers/execution-files.js';
import { assertFinalizedGeneratedExecutionArtifact } from '../src/application-containers/execution-file-finalization.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import * as boundaryVocabularyModule from '../src/pipeline/compilation-failure-phase.js';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { assertGeneratedRuntimeExecutionFilesCurrent, generatedRuntimeExecutionFileChecks } from '../src/application-containers/execution-files.js';
import { readExecutionFileFinalizationDiagnostic, throwLocalRuntimeCompilerEmissionFailure } from '../src/application-containers/execution-file-diagnostic.js';
import { createCompilationObservation, observeCompilationPhase, observeCompilationSync } from '../src/pipeline/compilation-observation.js';
import { compilerEmissionBoundaries, withCompilerEmissionBoundary, compilationFailurePhase } from '../src/pipeline/compilation-failure-phase.js';
import { issuedCompilerEmissionFailure, issuedCompilerEmissionResultFailure, readCompilerEmissionFailure, withCompilerArtifactEmissionResult } from '../src/pipeline/compiler-emission-failure.js';
import { readCompilerFailureCause, redactedCompilerFailureMessage } from '../src/pipeline/compiler-failure-cause.js';
import { localRuntimeCompilerFailureReply } from '../src/pipeline/local-runtime-compiler-failure-reply.js';
import { type LocalRuntimeCompilerProcessRequest, localRuntimeCompilerBinding, LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, readLocalRuntimeCompilerProcessReply } from '../src/pipeline/local-runtime-compiler-process.js';

const request = (): LocalRuntimeCompilerProcessRequest => {
  const hash = 'a'.repeat(64), input = { entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
    retainedOutputBudgetBytes: 700 * 1024 * 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  return { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'b'.repeat(64), binding: localRuntimeCompilerBinding(input), input,
    timeBudgetMs: 1000, maximumGroupRssBytes: 8192 * 1024 * 1024 };
};
/** The closed part of a diagnostic, without its redacted cause. */
function closed(failure: unknown): unknown {
  if (!failure || typeof failure !== 'object') return failure;
  const { cause: _cause, ...rest } = failure as Record<string, unknown>; // typecast: test projection of a decoded diagnostic.
  return rest;
}

function bridge(error: unknown): unknown {
  try { throwLocalRuntimeCompilerEmissionFailure(error); } catch (cause) { return cause; }
}

it.each([false, true])('retains the actual artifact Result catch through bridge and strict child round-trip (numeric observation=%s)', async observed => {
  const cause = new Error('PRIVATE_CAUSE /private/file KEY=value'), getter = vi.fn(() => { throw new Error('PRIVATE_GETTER'); });
  Object.defineProperty(cause, 'code', { get: getter });
  const use = () => withCompilerArtifactEmissionResult(() => observeCompilationPhase('artifact-emission', async () =>
    observeCompilationSync('emit-reactive', () => { throw cause; })));
  const numeric = observed ? createCompilationObservation() : undefined;
  const result = numeric ? await numeric.run(use) : await use();
  expect(result.ok).toBe(false); if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(result.error).toMatchObject({ code: 'BUNDLE_INVALID', message: cause.message, context: {} });
  const diagnostic = { phase: 'emit-reactive', category: 'unknown', check: 'unknown' };
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual(diagnostic);
  // Later mutation of public Result data cannot replace the captured record.
  Object.assign(result.error, { message: 'CHANGED_PRIVATE_MESSAGE', emissionFailure: { phase: 'emit-host' } });
  const thrown = bridge(result.error);
  expect(thrown).toMatchObject({ message: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure: diagnostic });
  // toHaveProperty eagerly formats its expected Error, invoking hostile
  // getters in the test framework. Compare identity without formatting it.
  expect(Object.getOwnPropertyDescriptor(thrown, 'cause')?.value === cause).toBe(true);
  expect(closed(issuedCompilerEmissionFailure(thrown))).toEqual(diagnostic);
  expect(Object.getOwnPropertyDescriptor(thrown, 'cause')?.enumerable).toBe(false);
  const req = request(), frame = localRuntimeCompilerFailureReply(thrown, req);
  expect(frame).toEqual({ apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: false,
    code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure: { ...diagnostic,
      cause: { errorClass: 'Error', code: 'PRIVATE_CAUSE', message: 'PRIVATE_CAUSE <path>/file KEY=<redacted>', at: expect.stringMatching(/\.ts:\d+$/u) } } });
  const decoded = readLocalRuntimeCompilerProcessReply(frame, req);
  expect(decoded).toEqual(frame); expect(Object.isFrozen(decoded)).toBe(true);
  if (decoded?.kind !== 'result' || decoded.ok) throw new Error('NEUTRAL_FAILURE_FRAME_REQUIRED');
  expect(Object.isFrozen(decoded.emissionFailure)).toBe(true);
  // The cause names the error, but never a path, an assigned value or a getter's output.
  for (const sentinel of ['/private/file', 'KEY=value', 'CHANGED_PRIVATE_MESSAGE', 'PRIVATE_GETTER']) {
    expect(JSON.stringify(frame)).not.toContain(sentinel);
  }
  if (numeric) expect(JSON.stringify(numeric.snapshot())).not.toContain('PRIVATE_CAUSE');
  expect(getter).not.toHaveBeenCalled();
});

it('records innermost propagated identity independently of concurrent phases and a closed numeric scope', async () => {
  let release: () => void = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  const first = new Error('PRIVATE_FIRST'), second = new Error('PRIVATE_SECOND'), numeric = createCompilationObservation();
  const work = numeric.run(async () => {
    const one = withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', async () => {
      await wait; return observeCompilationSync('bundling', () => { throw first; });
    }));
    const two = withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-host', async () => { throw second; }));
    return { one, two };
  });
  const pending = await work; expect(numeric.snapshot().state).toBe('complete'); release();
  const [one, two] = await Promise.all([pending.one, pending.two]);
  if (one.ok || two.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(one.error)?.emissionFailure.phase).toBe('bundling');
  expect(issuedCompilerEmissionResultFailure(two.error)?.emissionFailure.phase).toBe('emit-host');
  // Reusing the object in a NEW producer call must describe that call.
  const again = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('artifact-storage', async () => { throw first; }));
  if (again.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(again.error)?.emissionFailure.phase).toBe('artifact-storage');
});

it('isolates concurrent producer calls that reject with the exact same reused Error', async () => {
  const cause = new Error('PRIVATE_REUSED_CAUSE');
  let release: () => void = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  const first = withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', async () => { await wait; throw cause; }));
  const second = withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-host', async () => { await wait; throw cause; }));
  release();
  const [one, two] = await Promise.all([first, second]);
  if (one.ok || two.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(one.error)?.emissionFailure.phase).toBe('emit-reactive');
  expect(issuedCompilerEmissionResultFailure(two.error)?.emissionFailure.phase).toBe('emit-host');
});

it('restores the outer producer map after a nested producer catch with the same Error', async () => {
  const cause = new Error('PRIVATE_NESTED_CAUSE');
  let innerPhase: string | undefined;
  const outer = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-host', async () => {
    const inner = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', async () =>
      observeCompilationSync('bundling', () => { throw cause; })));
    if (!inner.ok) innerPhase = issuedCompilerEmissionResultFailure(inner.error)?.emissionFailure.phase;
    throw cause;
  }));
  if (outer.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(innerPhase).toBe('bundling');
  expect(issuedCompilerEmissionResultFailure(outer.error)?.emissionFailure.phase).toBe('emit-host');
});

it('ignores observations outside a producer and seals late descendants before the Error is reused', async () => {
  const cause = new Error('PRIVATE_LATE_CAUSE');
  // An earlier phase outside any artifact Result catch cannot lend authority
  // or stale attribution to the subsequent owning catch.
  await expect(observeCompilationPhase('artifact-storage', async () => { throw cause; })).rejects.toBe(cause);
  const outside = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (outside.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(outside.error)?.emissionFailure.phase).toBe('artifact-emission');
  let release: () => void = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  let late: Promise<never> | undefined;
  const owner = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-host', async () => {
    late = observeCompilationPhase('bundling', async () => {
      await wait;
      // This code runs in the old inherited scope, after its catch/result.
      expect(compilationFailurePhase(cause)).toBeUndefined();
      const lateCause = new Error('PRIVATE_NEW_LATE_CAUSE');
      try { observeCompilationSync('lowering', () => { throw lateCause; }); } catch { /* Intentionally observed detached rejection. */ }
      expect(compilationFailurePhase(lateCause)).toBeUndefined();
      throw cause;
    });
    void late.catch(() => undefined);
    throw cause;
  }));
  if (owner.ok || !late) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const issued = issuedCompilerEmissionResultFailure(owner.error);
  expect(issued?.emissionFailure.phase).toBe('emit-host');
  release(); await expect(late).rejects.toBe(cause);
  expect(issuedCompilerEmissionResultFailure(owner.error)).toBe(issued);
  expect(issued?.emissionFailure.phase).toBe('emit-host');
  const after = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (after.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(after.error)?.emissionFailure.phase).toBe('artifact-emission');
});

it.each([false, true])('reports first same-object observation within one producer, never message identity (reuse=%s)', async reuse => {
  const first = new Error('SAME_NEUTRAL_MESSAGE'), final = reuse ? first : new Error('SAME_NEUTRAL_MESSAGE');
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-host', async () => {
    try { observeCompilationSync('bundling', () => { throw first; }); } catch { /* A handled observation does not issue a new Error identity. */ }
    return observeCompilationPhase('emit-reactive', async () => { throw final; });
  }));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({
    phase: reuse ? 'bundling' : 'emit-reactive', category: 'unknown', check: 'unknown',
  });
});

it('uses explicit unknown diagnostics and the owning fallback without classifying text or invoking hooks', async () => {
  let reads = 0; const deny = () => { reads++; throw new Error('PRIVATE_HOOK'); };
  const accessor = Object.defineProperty(new Error(), 'message', { get: deny });
  const proxy = new Proxy({}, { get: deny, getOwnPropertyDescriptor: deny, ownKeys: deny, getPrototypeOf: deny });
  for (const cause of [undefined, null, false, 'PRIVATE_TEXT', accessor, proxy, { code: 'file-read', phase: 'emit-reactive' }]) {
    // Deliberate invalid runtime label must never enter the phase registry.
    const result = await withCompilerArtifactEmissionResult(() => Reflect.apply(observeCompilationPhase, undefined,
      ['/PRIVATE_PHASE', async () => { throw cause; }]));
    if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    const diagnostic = { phase: 'artifact-emission', category: 'unknown', check: 'unknown' };
    expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual(diagnostic);
    expect(localRuntimeCompilerFailureReply(bridge(result.error), request())).toMatchObject({ emissionFailure: diagnostic });
  }
  expect(reads).toBe(0);
});

it('uses only the actual execution-file issuer for the closed check category', async () => {
  // Invalid contract refuses before filesystem access. This is the real
  // verifier-issued object, not a fake code/message-shaped failure.
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', async () => {
    await Reflect.apply(assertGeneratedRuntimeExecutionFilesCurrent, undefined, ['/neutral/context', '/neutral', {}]);
    throw new Error('NEUTRAL_VERIFIER_MUST_REFUSE');
  }));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({ phase: 'emit-reactive', category: 'execution-files', check: 'contract' });
  const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
  expect(readLocalRuntimeCompilerProcessReply(frame, req)).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED',
    emissionFailure: { phase: 'emit-reactive', category: 'execution-files', check: 'contract' } });
});

it('does not issue producer identity for copied Results or authored diagnostic properties and preserves passthrough Result identity', async () => {
  const result = await withCompilerArtifactEmissionResult(async () => { throw new Error('PRIVATE_CAUSE'); });
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const copy = { ...result.error };
  expect(issuedCompilerEmissionResultFailure(copy)).toBeUndefined();
  expect(issuedCompilerEmissionFailure(bridge(copy))).toBeUndefined();
  const spoof = Object.assign(new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'), { emissionFailure: { phase: 'emit-host', category: 'unknown', check: 'unknown' } });
  expect(issuedCompilerEmissionFailure(spoof)).toBeUndefined();
  expect(localRuntimeCompilerFailureReply(spoof, request())).not.toHaveProperty('emissionFailure');
  const success = { ok: true as const, value: { neutral: true } }; // typecast: Fixed Result success discriminator.
  expect(await withCompilerArtifactEmissionResult(async () => success)).toBe(success);
  expect(await withCompilerArtifactEmissionResult(async () => result)).toBe(result);
});

it('strictly couples the closed schema to the refusal code and request without invoking getters or proxies', () => {
  const req = request(), diagnostic = { phase: 'emit-reactive', category: 'unknown', check: 'unknown' };
  const base = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: false, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED' };
  let reads = 0; const deny = () => { reads++; throw new Error('PRIVATE_HOOK'); };
  const invalid = [null, [], {}, { ...diagnostic, phase: '/private/path' }, { ...diagnostic, category: 'filesystem' },
    { ...diagnostic, check: 'file-read' }, { ...diagnostic, category: 'execution-files' }, { ...diagnostic, private: 'SECRET' },
    { ...diagnostic, [Symbol('private')]: true }, Object.defineProperty({ ...diagnostic }, 'phase', { enumerable: true, get: deny }),
    new Proxy({}, { get: deny, getPrototypeOf: deny, ownKeys: deny, getOwnPropertyDescriptor: deny })];
  for (const emissionFailure of invalid) {
    expect(readCompilerEmissionFailure(emissionFailure)).toBeUndefined();
    expect(readLocalRuntimeCompilerProcessReply({ ...base, emissionFailure }, req)).toBeUndefined();
  }
  expect(readLocalRuntimeCompilerProcessReply({ ...base, emissionFailure: undefined }, req)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...base, emissionFailure: diagnostic, nonce: 'c'.repeat(64) }, req)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...base, emissionFailure: diagnostic, binding: 'sha256:' + 'c'.repeat(64) }, req)).toBeUndefined();
  for (const code of ['LOCAL_RUNTIME_EXECUTION_FILES_INVALID', 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', 'LOCAL_RUNTIME_ENTRYPOINT_INVALID']) {
    expect(readLocalRuntimeCompilerProcessReply({ ...base, code, emissionFailure: diagnostic }, req)).toBeUndefined();
  }
  expect(reads).toBe(0);
});

it('preserves the existing execution-file Result grammar and graph-mismatch corridors', async () => {
  const message = 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=9 stage=post-policy check=file-absent kind=source-map';
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', async () => { throw new Error(message); }));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
  expect(frame).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', executionFilesFailure: message });
  expect(frame).not.toHaveProperty('emissionFailure'); expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
  const cause = Object.assign(new Error('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH'), { graphMismatch: { memberKind: 'graph', pathClass: 'configuration' } });
  const mismatch = localRuntimeCompilerFailureReply(cause, req);
  expect(readLocalRuntimeCompilerProcessReply(mismatch, req)).toEqual(mismatch);
  expect(mismatch).toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', graphMismatch: { memberKind: 'graph', pathClass: 'configuration' } });
});


it.each(compilerEmissionBoundaries)('round-trips the exact closed boundary %s through the actual Result/bridge/child decoder', async boundary => {
  const original = Object.assign(new Error('PRIVATE_CAUSE /private/path'), { check: 'PRIVATE_CHECK' });
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', () =>
    withCompilerEmissionBoundary('reactive-planning', () => withCompilerEmissionBoundary(boundary, async () => { throw original; }))));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const emissionFailure = { phase: 'emit-reactive', category: 'emission-boundary', check: boundary };
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual(emissionFailure);
  const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
  expect(readLocalRuntimeCompilerProcessReply(frame, req)).toMatchObject({ emissionFailure });
  expect(JSON.stringify(frame)).not.toContain('PRIVATE_CHECK'); expect(JSON.stringify(frame)).not.toContain('/private/path');
  expect(readCompilerEmissionFailure({ ...emissionFailure, check: '/private/unknown' })).toBeUndefined();
  expect(readCompilerEmissionFailure({ ...emissionFailure, category: 'unknown' })).toBeUndefined();
});

it('does not carry a reused boundary across concurrent, subsequent or closed producer scopes', async () => {
  const cause = new Error('PRIVATE_SAME_OBJECT');
  const emit = (boundary: 'reactive-gateway' | 'reactive-planning') => withCompilerArtifactEmissionResult(() =>
    withCompilerEmissionBoundary(boundary, async () => { await Promise.resolve(); throw cause; }));
  const [one, two] = await Promise.all([emit('reactive-gateway'), emit('reactive-planning')]);
  if (one.ok || two.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(one.error)?.emissionFailure.check).toBe('reactive-gateway');
  expect(issuedCompilerEmissionResultFailure(two.error)?.emissionFailure.check).toBe('reactive-planning');
  const unwrapped = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (unwrapped.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(unwrapped.error)?.emissionFailure.category).toBe('unknown');
});

it('records the actual reactive entry planning failure before any output or bundle emission', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { emitGeneratedApplicationReactive } = await import('../src/application-reactive/index.js');
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', () =>
    Reflect.apply(emitGeneratedApplicationReactive, undefined, [{ graph: { nodes: undefined }, executionTarget: 'local' }])));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({ phase: 'emit-reactive', category: 'emission-boundary', check: 'reactive-planning' });
}, 60_000);


it('rejects invalid boundary labels without inspecting thrown getters/proxies or accepting authored check properties', async () => {
  let reads = 0; const deny = () => { reads++; throw new Error('PRIVATE_BOUNDARY_HOOK'); };
  const proxy = new Proxy({}, { get: deny, getOwnPropertyDescriptor: deny, ownKeys: deny, getPrototypeOf: deny });
  for (const cause of [null, 'PRIVATE', proxy, Object.assign(new Error('PRIVATE'), { check: 'reactive-gateway' })]) {
    const result = await withCompilerArtifactEmissionResult(() => Reflect.apply(withCompilerEmissionBoundary, undefined,
      ['/private/invalid-boundary', async () => { throw cause; }]));
    if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({ phase: 'artifact-emission', category: 'unknown', check: 'unknown' });
  }
  expect(reads).toBe(0);
});

it('keeps actual execution-file checks more specific than an enclosing diagnostic boundary', async () => {
  const result = await withCompilerArtifactEmissionResult(() => withCompilerEmissionBoundary('execution-file-finalization', async () => {
    await Reflect.apply(assertGeneratedRuntimeExecutionFilesCurrent, undefined, ['/neutral/context', '/neutral', {}]);
    throw new Error('NEUTRAL_VERIFIER_MUST_REFUSE');
  }));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({ phase: 'artifact-emission', category: 'execution-files', check: 'contract' });
});


it('seals late boundary descendants and restores an outer producer after a nested producer using the same Error', async () => {
  const cause = new Error('PRIVATE_LATE_BOUNDARY');
  let release: () => void = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  let late: Promise<never> | undefined;
  await withCompilerArtifactEmissionResult(async () => {
    late = withCompilerEmissionBoundary('reactive-gateway', async () => { await wait; throw cause; });
    return { ok: true, value: undefined };
  });
  release(); await expect(late).rejects.toBe(cause);
  const next = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (next.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(next.error)?.emissionFailure.category).toBe('unknown');
  const outer = await withCompilerArtifactEmissionResult(() => withCompilerEmissionBoundary('reactive-planning', async () => {
    const inner = await withCompilerArtifactEmissionResult(() => withCompilerEmissionBoundary('reactive-gateway', async () => { throw cause; }));
    if (inner.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    expect(issuedCompilerEmissionResultFailure(inner.error)?.emissionFailure.check).toBe('reactive-gateway');
    throw cause;
  }));
  if (outer.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(outer.error)?.emissionFailure.check).toBe('reactive-planning');
});

it('captures the actual source-map policy and execution-finalization rejection boundaries', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { emitGeneratedApplicationFamilyWithSourceMapPolicy } = await import('../src/generated-application-source-map-policy.js');
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { withGeneratedExecutionFileFinalization, finalizeGeneratedExecutionArtifact } = await import('../src/application-containers/execution-file-finalization.js');
  // A new neutral regular file rejects the directory contract on every OS.
  // No external body, generated program, runtime child or provider is used.
  const root = await mkdtemp(join(tmpdir(), 'neutral-emission-policy-'));
  try {
    const file = join(root, 'not-a-directory'); await writeFile(file, 'neutral', { mode: 0o600, flag: 'wx' });
    const policy = await withCompilerArtifactEmissionResult(async () => {
      await emitGeneratedApplicationFamilyWithSourceMapPolicy(file, 'reactive', { emit: false }, async () => undefined);
      throw new Error('NEUTRAL_POLICY_MUST_REFUSE');
    });
    if (policy.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    expect(closed(issuedCompilerEmissionResultFailure(policy.error)?.emissionFailure)).toEqual({ phase: 'artifact-emission', category: 'emission-boundary', check: 'artifact-source-map-policy' });
  } finally { await rm(root, { recursive: true, force: true }); }
  const finalized = await withCompilerArtifactEmissionResult(() => withGeneratedExecutionFileFinalization('/neutral/root', { emit: false }, () =>
    Reflect.apply(finalizeGeneratedExecutionArtifact, undefined, [{ manifestPath: '/different/root/artifact.manifest.json', container: {} }])));
  if (finalized.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(finalized.error)?.emissionFailure)).toEqual({ phase: 'artifact-emission', category: 'emission-boundary', check: 'execution-file-finalization' });
});


it.each([
  ['Could not resolve "PRIVATE_SPECIFIER"', 'bundle-resolution'],
  ['No matching export in "/private/vendor.js" for import "PRIVATE_EXPORT"', 'bundle-missing-export'],
] as const)('preserves the original build error and sends only the reported module binding check', async (message, check) => {
  const cause = new Error(`Build failed with 1 error:\n/private/importer.js:3:9: ERROR: ${message}`);
  const errors = vi.fn(() => { throw new Error('PRIVATE_GETTER'); });
  Object.defineProperty(cause, 'errors', { get: errors });
  const fail = () => Promise.reject(cause);
  const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('bundling', fail));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const local = bridge(result.error);
  expect(Object.getOwnPropertyDescriptor(local, 'cause')?.value === cause).toBe(true);
  const req = request(), reply = localRuntimeCompilerFailureReply(local, req);
  expect(readLocalRuntimeCompilerProcessReply(reply, req)).toMatchObject({
    emissionFailure: { phase: 'bundling', category: 'emission-boundary', check },
  });
  // The build error itself is named (file name, line, text); its directory is not.
  expect(JSON.stringify(reply)).toContain(`importer.js:3: ${message.replace('/private/vendor.js', '<path>/vendor.js')}`.replaceAll('"', '\\"'));
  expect(JSON.stringify(reply)).not.toMatch(/\/private/u);
  expect(errors).not.toHaveBeenCalled();
  const outside = await withCompilerArtifactEmissionResult(fail);
  if (outside.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(outside.error)?.emissionFailure)).toEqual({
    phase: 'artifact-emission', category: 'unknown', check: 'unknown',
  });
});

it('keeps the runtime boundary vocabulary immutable against extension, replacement and copied rebinding', async () => {
  const expected = ['reactive-planning', 'reactive-gateway', 'reactive-projection', 'reactive-search-projection', 'reactive-stream-processor', 'reactive-schedule-control', 'reactive-feed-worker', 'artifact-source-map-policy', 'execution-file-finalization', 'reactive-stream-layout', 'reactive-stream-contracts', 'reactive-stream-callbacks', 'reactive-stream-source', 'reactive-stream-runtime-contract', 'reactive-stream-batch', 'reactive-stream-artifact', 'bundle-resolution', 'bundle-missing-export'];
  const privateValue = '/PRIVATE_BOUNDARY_MUST_NOT_BE_ACCEPTED';
  expect(Object.isFrozen(compilerEmissionBoundaries)).toBe(true);
  expect(Reflect.set(compilerEmissionBoundaries, '0', privateValue)).toBe(false);
  expect(Reflect.set(compilerEmissionBoundaries, String(compilerEmissionBoundaries.length), privateValue)).toBe(false);
  expect(Reflect.deleteProperty(compilerEmissionBoundaries, '0')).toBe(false);
  expect(() => Reflect.apply(Array.prototype.push, compilerEmissionBoundaries, [privateValue])).toThrow(TypeError);
  expect(() => Object.defineProperty(compilerEmissionBoundaries, '0', { value: privateValue })).toThrow(TypeError);
  const rebound = { compilerEmissionBoundaries }; Reflect.set(rebound, 'compilerEmissionBoundaries', [privateValue]);
  expect(rebound.compilerEmissionBoundaries).toEqual([privateValue]); expect(compilerEmissionBoundaries).toEqual(expected);
  const result = await withCompilerArtifactEmissionResult(() => Reflect.apply(withCompilerEmissionBoundary, undefined,
    [privateValue, async () => { throw new Error('PRIVATE_CAUSE'); }]));
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(closed(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure)).toEqual({ phase: 'artifact-emission', category: 'unknown', check: 'unknown' });
  expect(readCompilerEmissionFailure({ phase: 'emit-reactive', category: 'emission-boundary', check: privateValue })).toBeUndefined();
  for (const check of expected) expect(readCompilerEmissionFailure({ phase: 'emit-reactive', category: 'emission-boundary', check })).toEqual({ phase: 'emit-reactive', category: 'emission-boundary', check });
});


it('keeps the lexical producer and decoder predicate fixed across an attempted actual module vocabulary rebinding', async () => {
  const original = boundaryVocabularyModule.compilerEmissionBoundaries;
  const privateValue = '/PRIVATE_REBIND_MUST_NOT_BE_ACCEPTED';
  const rebound = Reflect.set(boundaryVocabularyModule, 'compilerEmissionBoundaries', [privateValue]);
  try {
    // Real ESM namespaces refuse rebinding. If a test-loader facade permits it,
    // the original defining-module predicate must still retain its lexical set.
    expect(boundaryVocabularyModule.readCompilerEmissionBoundary(privateValue)).toBeUndefined();
    expect(boundaryVocabularyModule.readCompilerEmissionBoundary('reactive-gateway')).toBe('reactive-gateway');
    expect(readCompilerEmissionFailure({ phase: 'emit-reactive', category: 'emission-boundary', check: privateValue })).toBeUndefined();
    const result = await withCompilerArtifactEmissionResult(() => Reflect.apply(withCompilerEmissionBoundary, undefined,
      [privateValue, async () => { throw new Error('PRIVATE_REBIND_CAUSE'); }]));
    if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    expect(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure.category).toBe('unknown');
  } finally {
    if (rebound) expect(Reflect.set(boundaryVocabularyModule, 'compilerEmissionBoundaries', original)).toBe(true);
  }
});


it('preserves every fixed execution-file check through both decoders and strict IPC', () => {
  const expected = ['contract', 'root-path', 'root-currentness', 'contract-digest', 'reader-identity',
    'context-stat', 'context-type', 'context-permissions', 'context-currentness', 'file-stat', 'file-absent',
    'file-type', 'file-layout', 'file-permissions', 'file-open', 'file-currentness', 'file-read', 'file-digest'];
  expect(generatedRuntimeExecutionFileChecks).toEqual(expected);
  const req = request();
  for (const check of expected) {
    const emissionFailure = { phase: 'emit-reactive', category: 'execution-files', check };
    expect(readCompilerEmissionFailure(emissionFailure)).toEqual(emissionFailure);
    expect(readLocalRuntimeCompilerProcessReply({ apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding,
      kind: 'result', ok: false, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure }, req))
      .toMatchObject({ emissionFailure });
    const message = `LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=0 stage=post-policy check=${check} kind=entrypoint`;
    expect(readExecutionFileFinalizationDiagnostic(message)).toMatchObject({ check });
    const frame = localRuntimeCompilerFailureReply(bridge(message), req);
    expect(frame).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', executionFilesFailure: message });
    expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
  }
});

it('freezes the actual execution-file vocabulary against replacement, extension and deletion', () => {
  const invented = 'invented-neutral-check';
  expect(Object.isFrozen(generatedRuntimeExecutionFileChecks)).toBe(true);
  expect(Reflect.set(generatedRuntimeExecutionFileChecks, '0', invented)).toBe(false);
  expect(Reflect.set(generatedRuntimeExecutionFileChecks, String(generatedRuntimeExecutionFileChecks.length), invented)).toBe(false);
  expect(Reflect.deleteProperty(generatedRuntimeExecutionFileChecks, '0')).toBe(false);
  expect(() => Reflect.apply(Array.prototype.push, generatedRuntimeExecutionFileChecks, [invented])).toThrow(TypeError);
  expect(() => Object.defineProperty(generatedRuntimeExecutionFileChecks, '0', { value: invented })).toThrow(TypeError);
  const emissionFailure = { phase: 'emit-reactive', category: 'execution-files', check: invented };
  expect(readCompilerEmissionFailure(emissionFailure)).toBeUndefined();
  expect(readExecutionFileFinalizationDiagnostic(
    `LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=0 stage=post-policy check=${invented} kind=entrypoint`,
  )).toBeUndefined();
  const req = request();
  expect(readLocalRuntimeCompilerProcessReply({ apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding,
    kind: 'result', ok: false, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure }, req)).toBeUndefined();
});

it('keeps both execution-file readers lexical across attempted actual module collection rebinding', () => {
  const original = executionVocabularyModule.generatedRuntimeExecutionFileChecks;
  const invented = 'invented-neutral-check';
  const rebound = Reflect.set(executionVocabularyModule, 'generatedRuntimeExecutionFileChecks', [invented]);
  try {
    // Real ESM namespaces reject this. Loader facades may permit it, so the
    // defining-module predicate must independently retain the original set.
    expect(executionVocabularyModule.readGeneratedRuntimeExecutionFileCheck(invented)).toBeUndefined();
    expect(executionVocabularyModule.readGeneratedRuntimeExecutionFileCheck('file-digest')).toBe('file-digest');
    expect(readCompilerEmissionFailure({ phase: 'emit-reactive', category: 'execution-files', check: invented })).toBeUndefined();
    expect(readCompilerEmissionFailure({ phase: 'emit-reactive', category: 'execution-files', check: 'file-digest' }))
      .toEqual({ phase: 'emit-reactive', category: 'execution-files', check: 'file-digest' });
    const message = (check: string) => `LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=0 stage=post-policy check=${check} kind=entrypoint`;
    expect(readExecutionFileFinalizationDiagnostic(message(invented))).toBeUndefined();
    expect(readExecutionFileFinalizationDiagnostic(message('file-digest'))).toMatchObject({ check: 'file-digest' });
  } finally {
    if (rebound) expect(Reflect.set(executionVocabularyModule, 'generatedRuntimeExecutionFileChecks', original)).toBe(true);
  }
});


it('preserves an actual shared-module byte refusal through finalization Result bridge and the bound child decoder', async () => {
  // Canonical path: the closure refuses a symlinked root such as macOS /var.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-shared-diagnostic-')));
  try {
    const directory = join(root, 'entry'), chunks = join(root, 'chunks');
    await mkdir(directory, { mode: 0o700 }); await mkdir(chunks, { mode: 0o700 });
    const entrypoint = join(directory, 'runtime.mjs'), shared = join(chunks, 'common.mjs');
    await writeFile(entrypoint, "export { value } from '../chunks/common.mjs';", { mode: 0o600 });
    await writeFile(shared, 'export const value=1;', { mode: 0o600 });
    const closure = await captureGeneratedRuntimeModuleClosure(root, entrypoint, [entrypoint, shared]);
    const container = await emitGeneratedApplicationContainer({ graphName: 'neutral', workloadName: 'entry', role: 'queryGateway',
      artifactDir: directory, sourcePath: entrypoint, sourceDigest: closure.digest, entrypoint: '/app/runtime.mjs',
      baseImage: 'node:22-alpine@sha256:' + '1'.repeat(64), moduleClosure: closure });
    // Equal-length actual file change reaches the digest check, not a fake
    // error message or a new capture/rebaseline of the original expected set.
    await writeFile(shared, 'export const value=2;');
    const result = await withCompilerArtifactEmissionResult(async () => {
      await assertFinalizedGeneratedExecutionArtifact(
        { container, manifestPath: join(directory, 'runtime.manifest.json') }, root, 4, 'post-policy');
      return { ok: true, value: undefined };
    });
    if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
    const message = 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=4 stage=post-policy check=file-digest kind=module';
    expect(frame).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', executionFilesFailure: message });
    expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
    expect(readExecutionFileFinalizationDiagnostic(message)).toEqual({ family: 'reactive', index: 4, stage: 'post-policy', check: 'file-digest', memberKind: 'module' });
    for (const check of ['file-absent', 'file-currentness']) {
      const closed = message.replace('file-digest', check);
      expect(readExecutionFileFinalizationDiagnostic(closed)?.memberKind).toBe('module');
      expect(readLocalRuntimeCompilerProcessReply({ ...frame, executionFilesFailure: closed }, req)).toMatchObject({ executionFilesFailure: closed });
    }
    expect(JSON.stringify(frame)).not.toContain(root); expect(JSON.stringify(frame)).not.toContain('common.mjs');
    for (const invalid of [message + '\n/private/path', message.replace('kind=module', 'kind=module-/private'), message.replace('check=file-digest', 'check=unknown')]) {
      expect(readExecutionFileFinalizationDiagnostic(invalid)).toBeUndefined();
      expect(readLocalRuntimeCompilerProcessReply({ ...frame, executionFilesFailure: invalid }, req)).toBeUndefined();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('preserves the actual nested emission stack through the local Result bridge and request wrapper, never a copied Result', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { localDevQueryRequestCause } = await import('../src/pipeline/local-dev-query-protocol.js');
  const root = new Error('NEUTRAL_ROOT_STACK');
  const original = new Error('NEUTRAL_EMISSION_FAILURE', { cause: root });
  const result = await withCompilerArtifactEmissionResult(async () => { throw original; });
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  Object.assign(result.error, { cause: new Error('NEUTRAL_FORGED_PUBLIC_CAUSE') });
  const propagated = bridge(result.error);
  if (!(propagated instanceof Error)) throw new Error('NEUTRAL_ERROR_REQUIRED');
  const wrapped = localDevQueryRequestCause(propagated);
  expect(wrapped.cause).toBe(propagated);
  expect(propagated.cause).toBe(original);
  expect(original.cause).toBe(root);
  expect(original.stack).toContain('NEUTRAL_EMISSION_FAILURE');
  expect(bridge({ ...result.error })).not.toHaveProperty('cause');
  const req = request(), reply = localRuntimeCompilerFailureReply(propagated, req);
  expect(readLocalRuntimeCompilerProcessReply(reply, req)).toEqual(reply);
  expect(JSON.stringify(reply)).not.toContain('NEUTRAL_ROOT_STACK');
  // The reply names the actual thrown error, never a public Result mutation.
  expect(reply).toMatchObject({ emissionFailure: { cause: { code: 'NEUTRAL_EMISSION_FAILURE' } } });
  expect(JSON.stringify(reply)).not.toContain('NEUTRAL_FORGED_PUBLIC_CAUSE');
});

it('names the underlying error of an unclassified failure: class, code, redacted message and framework frame', async () => {
  const cause = new TypeError('Runtime secret readers of neutral require a selected plan at /Users/someone/app/src/index.ts with TOKEN=abc123 via postgres://user:pw@db/x');
  const result = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  const failure = issuedCompilerEmissionResultFailure(result.error)?.emissionFailure;
  expect(failure).toMatchObject({ phase: 'artifact-emission', category: 'unknown', check: 'unknown', cause: { errorClass: 'TypeError',
    message: 'Runtime secret readers of neutral require a selected plan at <path>/index.ts with TOKEN=<redacted> via postgres://<redacted>@db/x' } });
  expect(failure?.cause).not.toHaveProperty('code');
  const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
  expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
  for (const sentinel of ['someone', 'abc123', 'pw@']) expect(JSON.stringify(frame)).not.toContain(sentinel);
  const coded = await withCompilerArtifactEmissionResult(async () => { throw Object.assign(new Error('refused'), { code: 'NEUTRAL_REFUSED' }); });
  if (coded.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(coded.error)?.emissionFailure.cause).toMatchObject({ errorClass: 'Error', code: 'NEUTRAL_REFUSED', message: 'refused' });
  // A decoded cause must already be redacted and bounded.
  const diagnostic = { phase: 'emit-reactive', category: 'unknown', check: 'unknown' };
  expect(readCompilerEmissionFailure({ ...diagnostic, cause: { errorClass: 'Error', message: 'at /private/secret/path' } })).toBeUndefined();
  expect(readCompilerEmissionFailure({ ...diagnostic, cause: { errorClass: 'Error', message: 'x'.repeat(801) } })).toBeUndefined();
  expect(readCompilerEmissionFailure({ ...diagnostic, cause: { errorClass: 'Mystery' } })).toBeUndefined();
  expect(readCompilerEmissionFailure({ ...diagnostic, cause: { errorClass: 'Error', extra: 1 } })).toBeUndefined();
  expect(redactedCompilerFailureMessage('line one\nline two')).toBe('line one');
});

it('redacts lowercase secret assignments, Bearer and Basic credentials and JSON secret fields, and keeps near misses readable', async () => {
  const redacted: ReadonlyArray<readonly [string, string]> = [
    ['refused password=hunter2 for ann', 'refused password=<redacted> for ann'],
    ['db_password = "two words" here', 'db_password = <redacted> here'],
    ["client_secret='s3cr3t' and token=abc123", 'client_secret=<redacted> and token=<redacted>'],
    ['GET ?access_token=abc123&page=2', 'GET ?access_token=<redacted>&page=2'],
    ['api_key=k1 apikey=k2 x-api-key=k3 secret=k4', 'api_key=<redacted> apikey=<redacted> x-api-key=<redacted> secret=<redacted>'],
    ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.c2ln', 'Authorization: Bearer <redacted>'],
    ['authorization=Basic dXNlcjpwYXNz', 'authorization=<redacted> <redacted>'],
    ['bad header Basic dXNl/cjpw/YXNz=', 'bad header Basic <redacted>'],
    ['{"password": "hunter2", "user": "ann"}', '{"password": "<redacted>", "user": "ann"}'],
    ['{"token":"t-1","secret": "esc\\"aped"}', '{"token":"<redacted>","secret": "<redacted>"}'],
    ['{"authorization": "Bearer eyJ0eXAiOiJKV1Qi"}', '{"authorization": "<redacted>"}'],
    ['{"refreshToken": "abc", "password": "unterminated', '{"refreshToken": "<redacted>", "password": "<redacted>'],
  ];
  for (const [input, expected] of redacted) {
    expect(redactedCompilerFailureMessage(input)).toBe(expected);
    // The strict decoder requires an already redacted message, so redaction must be idempotent.
    expect(redactedCompilerFailureMessage(expected)).toBe(expected);
    expect(readCompilerFailureCause({ errorClass: 'Error', message: expected })).toEqual({ errorClass: 'Error', message: expected });
  }
  const readable = [
    'tokenKey=HATCHET_CLIENT_TOKEN_KEY secretName=hatchet-worker tokens=3 check=x key=record-1 passwordless=true',
    'Basic validation failed; Bearer authentication-required; Bearer short1',
    '{"tokenKey": "token", "secretName": "hatchet-worker", "user": "ann", "tokens": 3}',
  ];
  for (const input of readable) expect(redactedCompilerFailureMessage(input)).toBe(input);
  // Still first line only and bounded.
  expect(redactedCompilerFailureMessage('kept\npassword=hunter2')).toBe('kept');
  expect(redactedCompilerFailureMessage(`${'x'.repeat(795)} password=hunter2`)).toBe(`${'x'.repeat(795)} pass`);
  // Through the actual emission Result and the closed IPC reply: none of the secrets leave.
  const cause = new Error('Provider refused {"password": "hunter2"} with Authorization: Bearer eyJhbGciOi1x and api_key=k-777');
  const result = await withCompilerArtifactEmissionResult(async () => { throw cause; });
  if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
  expect(issuedCompilerEmissionResultFailure(result.error)?.emissionFailure.cause).toMatchObject({
    message: 'Provider refused {"password": "<redacted>"} with Authorization: Bearer <redacted> and api_key=<redacted>' });
  const req = request(), frame = localRuntimeCompilerFailureReply(bridge(result.error), req);
  expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
  for (const sentinel of ['hunter2', 'eyJhbGciOi1x', 'k-777']) expect(JSON.stringify(frame)).not.toContain(sentinel);
});

it('names each esbuild error (file name, line, text) in a bundling refusal, redacted', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-bundling-failure-')));
  try {
    const entry = join(root, 'entry.ts');
    await writeFile(entry, "import { absent } from './missing-neutral.js';\nimport { other } from 'neutral-unresolvable';\nexport const value = [absent, other, 'NEUTRAL_TOKEN=private'];\n");
    // static-import-exception: esbuild loads only for this real bundling case.
    const { build } = await import('esbuild');
    const failure = await build({ entryPoints: [entry], bundle: true, write: false, logLevel: 'silent', platform: 'node' }).then(() => undefined, (error: unknown) => error);
    const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('bundling', async () => { throw failure; }));
    const issued = !result.ok ? issuedCompilerEmissionResultFailure(result.error) : undefined;
    const message = issued?.emissionFailure.cause?.message ?? '';
    expect(message).toMatch(/^Build failed with 2 errors: entry\.ts:1: Could not resolve "\.\/missing-neutral\.js"; entry\.ts:2: Could not resolve "neutral-unresolvable"/u);
    expect(message).not.toContain(root);
    expect(readCompilerFailureCause(issued?.emissionFailure.cause)).toEqual(issued?.emissionFailure.cause);
  } finally { await rm(root, { recursive: true, force: true }); }
});
