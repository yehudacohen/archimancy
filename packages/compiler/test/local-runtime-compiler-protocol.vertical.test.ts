import { readExecutionFileFinalizationDiagnostic, throwLocalRuntimeCompilerEmissionFailure } from '../src/application-containers/execution-file-diagnostic.js';
import { expect, it, vi } from 'vitest';
import { type LocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerProcessRequest, DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY, isIssuedLocalRuntimeCompilerEmissionResult, localRuntimeCompilerBinding, localRuntimeCompilerDiscoveryFrameFits, localRuntimeCompilerWarmEnvelopeMatches,
  LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, readLocalRuntimeCompilerProcessReply, readLocalRuntimeCompilerProcessRequest,
  resolveLocalRuntimeCompilerProcessPolicy, snapshotLocalRuntimeCompilerEmissionDescriptor, snapshotLocalRuntimeCompilerEmissionResult,
  snapshotLocalRuntimeCompilerJson } from '../src/pipeline/local-runtime-compiler-process.js';

const hash = 'a'.repeat(64);
const input = () => ({ entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
  sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash, retainedOutputBudgetBytes: 700 * 1024 * 1024,
  configurationEnvironment: { NEUTRAL_VALUE: 'not-a-process-environment-fallback' }, privateConfiguration: [], privateCredentialMetadata: [] });
const result = () => ({ manifestJsonPath: '/neutral/output/typekro/typekro-composition.json', manifestDigest: `sha256:${hash}`, consumedWeb: false,
  privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [] });
const mebibyte = 1024 * 1024;
const request = (): LocalRuntimeCompilerProcessRequest => ({ apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'b'.repeat(64), binding: localRuntimeCompilerBinding(input()), input: input(), timeBudgetMs: 1000, maximumGroupRssBytes: 8192 * mebibyte, proofDeadlineMs: 1000 });

it('copies and freezes policy with closed host bounds and rejects accessors or proxies without reading them', () => {
  expect(resolveLocalRuntimeCompilerProcessPolicy()).toEqual({ heapMiB: 4096, timeoutMs: 3600000, maximumGroupRssMiB: 8192, proofDeadlineMs: 30_000 }); expect(Object.isFrozen(DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY)).toBe(true);
  for (const value of [{ heapMiB: 8, timeoutMs: 1 }, { heapMiB: 16384, timeoutMs: 2147483647 }])
    expect(resolveLocalRuntimeCompilerProcessPolicy(value)).toEqual({ ...value, maximumGroupRssMiB: value.heapMiB * 2, proofDeadlineMs: 30_000 });
  for (const maximumGroupRssMiB of [1, 131072]) expect(resolveLocalRuntimeCompilerProcessPolicy({ heapMiB: 64, timeoutMs: 1, maximumGroupRssMiB }))
    .toEqual({ heapMiB: 64, timeoutMs: 1, maximumGroupRssMiB, proofDeadlineMs: 30_000 });
  for (const proofDeadlineMs of [0, -1, 120_001, 1.5, NaN, Infinity, undefined])
    expect(() => resolveLocalRuntimeCompilerProcessPolicy({ heapMiB: 64, timeoutMs: 120_000, proofDeadlineMs })).toThrow('LOCAL_RUNTIME_COMPILER_POLICY_INVALID');
  for (const value of [{ heapMiB: 7, timeoutMs: 1 }, { heapMiB: 16385, timeoutMs: 1 }, { heapMiB: 64, timeoutMs: 0 },
    { heapMiB: 64, timeoutMs: 2147483648 }, { heapMiB: 64.5, timeoutMs: 1 }, { heapMiB: Number.NaN, timeoutMs: 1 }, { heapMiB: 64, timeoutMs: Number.POSITIVE_INFINITY }, { heapMiB: 64, timeoutMs: 1, extra: true }])
    expect(() => resolveLocalRuntimeCompilerProcessPolicy(value)).toThrow('LOCAL_RUNTIME_COMPILER_POLICY_INVALID');
  for (const maximumGroupRssMiB of [0, -1, 131073, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined])
    expect(() => resolveLocalRuntimeCompilerProcessPolicy({ heapMiB: 64, timeoutMs: 1, maximumGroupRssMiB })).toThrow('LOCAL_RUNTIME_COMPILER_POLICY_INVALID');
  const getter = vi.fn(() => 64), trap = vi.fn(() => { throw new Error('PRIVATE_POLICY_VALUE'); });
  expect(() => resolveLocalRuntimeCompilerProcessPolicy(Object.defineProperty({ timeoutMs: 1 }, 'heapMiB', { enumerable: true, get: getter }))).toThrow('POLICY_INVALID');
  expect(() => resolveLocalRuntimeCompilerProcessPolicy(Object.defineProperty({ heapMiB: 64, timeoutMs: 1 }, 'maximumGroupRssMiB', { enumerable: true, get: getter }))).toThrow('POLICY_INVALID');
  expect(() => resolveLocalRuntimeCompilerProcessPolicy(Object.defineProperty({ heapMiB: 64, timeoutMs: 1 }, 'extra', { enumerable: true, get: getter }))).toThrow('POLICY_INVALID');
  expect(() => resolveLocalRuntimeCompilerProcessPolicy(new Proxy({ heapMiB: 64, timeoutMs: 1 }, { ownKeys: trap }))).toThrow('POLICY_INVALID');
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
  const mutable = { heapMiB: 64, timeoutMs: 1, maximumGroupRssMiB: 256 }, copied = resolveLocalRuntimeCompilerProcessPolicy(mutable);
  mutable.heapMiB = 128; mutable.maximumGroupRssMiB = 512;
  expect(copied).toEqual({ heapMiB: 64, timeoutMs: 1, maximumGroupRssMiB: 256, proofDeadlineMs: 30_000 }); expect(Object.isFrozen(copied)).toBe(true);
});

it('canonical request bindings include every supplied descriptor value independently of object insertion order', () => {
  const descriptor = input(), baseline = localRuntimeCompilerBinding(descriptor);
  expect(localRuntimeCompilerBinding(snapshotLocalRuntimeCompilerEmissionDescriptor(Object.fromEntries(Object.entries(descriptor).reverse())))).toBe(baseline);
  const original = request(); expect(readLocalRuntimeCompilerProcessRequest(original)?.binding).toBe(baseline);
  for (const change of [{ entrypoint: '/neutral/changed.ts' }, { compositionName: 'another' }, { profile: 'another' }, { outDir: '/neutral/another' },
    { sourceBundleDigest: 'c'.repeat(64) }, { graphDigest: 'c'.repeat(64) }, { sourcePlanDigest: 'c'.repeat(64) }, { requirementsDigest: 'c'.repeat(64) },
    { expectedRuntimeSourceIdentity: 'c'.repeat(64) }, { retainedOutputBudgetBytes: 1 }, { configurationEnvironment: { NEUTRAL_VALUE: 'changed' } }, { privateConfiguration: [{ neutral: 1 }] }, { privateCredentialMetadata: [{ neutral: 1 }] }])
    expect(readLocalRuntimeCompilerProcessRequest({ ...original, input: { ...descriptor, ...change } })).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessRequest({ ...original, nonce: 'invalid' })).toBeUndefined();
  for (const timeBudgetMs of [0, -1, 0.5, 2147483648, Infinity, Number.NaN, undefined])
    expect(readLocalRuntimeCompilerProcessRequest({ ...original, timeBudgetMs })).toBeUndefined();
  for (const maximumGroupRssBytes of [0, -1, 0.5, 131072 * mebibyte + 1, Infinity, Number.NaN, undefined])
    expect(readLocalRuntimeCompilerProcessRequest({ ...original, maximumGroupRssBytes })).toBeUndefined();
  for (const proofDeadlineMs of [0, -1, 0.5, 120_001, Infinity, NaN])
    expect(readLocalRuntimeCompilerProcessRequest({ ...original, proofDeadlineMs })).toBeUndefined();
  const { maximumGroupRssBytes: _rss, ...missingRss } = original;
  const { timeBudgetMs: _time, ...missingTime } = original;
  expect(readLocalRuntimeCompilerProcessRequest(missingRss)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessRequest(missingTime)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessRequest({ ...original, graph: {} })).toBeUndefined();
  const copied = snapshotLocalRuntimeCompilerEmissionDescriptor(descriptor); descriptor.configurationEnvironment.NEUTRAL_VALUE = 'mutated';
  expect(copied.configurationEnvironment.NEUTRAL_VALUE).toBe('not-a-process-environment-fallback'); expect(Object.isFrozen(copied.configurationEnvironment)).toBe(true);
});

it('captures distinct host budgets without changing semantic artifact bindings', () => {
  const descriptor = input(), binding = localRuntimeCompilerBinding(descriptor), original = request();
  for (const policy of [{ heapMiB: 64, timeoutMs: 5, maximumGroupRssMiB: 1 },
    { heapMiB: 128, timeoutMs: 2147483647, maximumGroupRssMiB: 131072, proofDeadlineMs: 60_000 }]) {
    const captured = resolveLocalRuntimeCompilerProcessPolicy(policy);
    if (typeof captured.maximumGroupRssMiB !== 'number') throw new Error('Missing captured RSS budget');
    const candidate = { ...original, timeBudgetMs: captured.timeoutMs, maximumGroupRssBytes: captured.maximumGroupRssMiB * mebibyte,
      proofDeadlineMs: captured.proofDeadlineMs };
    const decoded = readLocalRuntimeCompilerProcessRequest(candidate);
    expect(decoded).toEqual({ ...candidate, proofDeadlineMs: Math.min(candidate.proofDeadlineMs, candidate.timeBudgetMs) });
    expect(decoded?.binding).toBe(binding);
    expect(Object.isFrozen(decoded)).toBe(true);
  }
  const getter = vi.fn(() => mebibyte);
  expect(readLocalRuntimeCompilerProcessRequest(Object.defineProperty({ ...original }, 'maximumGroupRssBytes', { enumerable: true, get: getter }))).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
});

it('bounded opaque JSON rejects executable values, getter/proxy traps, holes, cycles and oversized or overdeep data', () => {
  const getter = vi.fn(() => 'PRIVATE_GETTER'), trap = vi.fn(() => { throw new Error('PRIVATE_PROXY'); });
  const accessor = Object.defineProperty({}, 'value', { enumerable: true, get: getter });
  const proxy = new Proxy({}, { ownKeys: trap }); const cycle: { value?: unknown } = {}; cycle.value = cycle;
  let deep: unknown = null; for (let index = 0; index < 66; index++) deep = { nested: deep };
  for (const value of [accessor, proxy, cycle, Array(1), () => true, undefined, BigInt(1), { symbol: Symbol('PRIVATE_SYMBOL') }, 'x'.repeat(8 * 1024 * 1024 + 1), deep])
    expect(() => snapshotLocalRuntimeCompilerJson(value)).toThrow('INPUT_INVALID');
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
  expect(snapshotLocalRuntimeCompilerJson({ nullable: null, scalar: [true, false, 0, 'neutral'] })).toEqual({ nullable: null, scalar: [true, false, 0, 'neutral'] });
});

it('success is a closed data result and decoding never mints the nominal process result token', () => {
  const req = request(), value = result(), frame = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: true, result: value };
  const decoded = readLocalRuntimeCompilerProcessReply(frame, req);
  expect(decoded).toMatchObject({ kind: 'result', ok: true, result: value });
  if (!decoded || decoded.kind !== 'result' || !decoded.ok) throw new Error('Missing neutral decoded result');
  expect(isIssuedLocalRuntimeCompilerEmissionResult(decoded.result)).toBe(false);
  expect(isIssuedLocalRuntimeCompilerEmissionResult(snapshotLocalRuntimeCompilerEmissionResult(value))).toBe(false);
  for (const change of [{ nonce: 'c'.repeat(64) }, { binding: `sha256:${'c'.repeat(64)}` }, { rawError: 'PRIVATE_ERROR_SOURCE' }, { kind: 'unknown' }])
    expect(readLocalRuntimeCompilerProcessReply({ ...frame, ...change }, req)).toBeUndefined();
  for (const change of [{ manifestDigest: hash }, { manifestJsonPath: 'relative.json' }, { manifestJsonPath: '/neutral/foreign/typekro-composition.json' }, { consumedWeb: 1 }, { privateConfigurationFiles: [{ path: '/neutral/file', digest: hash }] },
    { capturedHostMembers: [{ workload: 'neutral', source: '/neutral/source', digest: `sha256:${hash}`, unexpectedSource: 'PRIVATE_SOURCE' }] }, { error: 'PRIVATE_ERROR' }])
    expect(readLocalRuntimeCompilerProcessReply({ ...frame, result: { ...value, ...change } }, req)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: false, code: 'PRIVATE_ERROR_SOURCE' }, req)).toBeUndefined();
});

it('progress carries only fixed compilation phases or numeric bundle observations', () => {
  const req = request(), base = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'observation' };
  const memory = { rssBytes: 1, heapUsedBytes: 1, heapTotalBytes: 1, externalBytes: 1, arrayBufferBytes: 1, maximumRssKiB: 1 };
  const progress = { kind: 'compilation', observation: { apiVersion: 'archimancy.compilationObservation/v1alpha1', state: 'active', elapsedMs: 1,
    process: { mainThread: true, threadId: 0 }, phases: [{ phase: 'bundling', calls: 1, active: 1, failures: 0, inclusiveMs: 0, firstStartedMs: 0 }], memory } };
  expect(readLocalRuntimeCompilerProcessReply({ ...base, observation: progress }, req)).toMatchObject({ observation: progress });
  const bundle = { kind: 'bundling', outputPathDigest: `sha256:${hash}`, index: 1, entryCount: 2, durationMs: 3, memory };
  expect(readLocalRuntimeCompilerProcessReply({ ...base, observation: bundle }, req)).toMatchObject({ observation: bundle });
  for (const value of [{ ...bundle, index: -1 }, { ...bundle, source: '/PRIVATE_SOURCE_PATH' }, { ...bundle, memory: { ...memory, heapUsedBytes: Number.NaN } },
    { ...progress, observation: { ...progress.observation, phases: [{ ...progress.observation.phases[0], phase: 'PRIVATE_APPLICATION_NAME' }] } },
    { ...progress, observation: { ...progress.observation, phases: Array.from({ length: 13 }, () => progress.observation.phases[0]) } }])
    expect(readLocalRuntimeCompilerProcessReply({ ...base, observation: value }, req)).toBeUndefined();
});

it('binds the optional server-owned authority module and rejects a returned authority path outside that generation', () => {
  const descriptor = { ...input(), localResourceAuthorityModule: '/neutral/server-owned-authority.js' };
  expect(localRuntimeCompilerBinding(descriptor)).not.toBe(localRuntimeCompilerBinding(input()));
  const req = { ...request(), input: descriptor, binding: localRuntimeCompilerBinding(descriptor) };
  const base = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: true };
  expect(readLocalRuntimeCompilerProcessReply({ ...base, result: { ...result(), resourceAuthority: { source: '/neutral/output/local-resource-authority.mjs', digest: 'sha256:' + hash } } }, req)).toMatchObject({ ok: true });
  expect(readLocalRuntimeCompilerProcessReply({ ...base, result: { ...result(), resourceAuthority: { source: '/foreign/local-resource-authority.mjs', digest: 'sha256:' + hash } } }, req)).toBeUndefined();
  // A scheduler-only selection can request the fixed source yet emit no gateway.
  expect(readLocalRuntimeCompilerProcessReply({ ...base, result: result() }, req)).toMatchObject({ ok: true });
  const ordinary = request();
  expect(readLocalRuntimeCompilerProcessReply({ ...base, binding: ordinary.binding, result: { ...result(), resourceAuthority: { source: '/neutral/output/local-resource-authority.mjs', digest: 'sha256:' + hash } } }, ordinary)).toBeUndefined();
});


it('carries bounded explicit-update progress and preflight input-byte counts through the compiler codec', () => {
  const req = request(), base = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'observation' };
  const rows = ['refresh', 'apply-readiness', 'ready-commit', 'preflight'].map(phase => ({ phase, calls: 1, active: 0, failures: 0,
    inclusiveMs: 1, firstStartedMs: 0, inputBytes: 123 }));
  const progress = { kind: 'compilation', observation: { apiVersion: 'archimancy.compilationObservation/v1alpha1', state: 'active', elapsedMs: 1,
    process: { mainThread: true, threadId: 0 }, phases: rows } };
  expect(readLocalRuntimeCompilerProcessReply({ ...base, observation: progress }, req)).toMatchObject({ observation: progress });
  for (const inputBytes of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 'private-bytes']) {
    expect(readLocalRuntimeCompilerProcessReply({ ...base, observation: { ...progress, observation: { ...progress.observation,
      phases: [{ ...rows[0], inputBytes }] } } }, req)).toBeUndefined();
  }
});


it('copies only closed nonnegative phase CPU through child progress and retains legacy rows', () => {
  const req = request(), base = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'observation' };
  const row = { phase: 'emit-reactive', calls: 2, active: 0, failures: 0, inclusiveMs: 300, firstStartedMs: 1 };
  const wrap = (extra: object) => ({ ...base, observation: { kind: 'compilation', observation: {
    apiVersion: 'archimancy.compilationObservation/v1alpha1', state: 'active', elapsedMs: 400,
    process: { mainThread: true, threadId: 0 }, phases: [{ ...row, ...extra }] } } });
  const processCpu = { userMs: 25.125, systemMs: 10, measuredCalls: 1, unavailableCalls: 1 };
  expect(readLocalRuntimeCompilerProcessReply(wrap({ processCpu }), req)).toEqual(wrap({ processCpu }));
  expect(readLocalRuntimeCompilerProcessReply(wrap({}), req)).toEqual(wrap({}));
  for (const cpu of [{ ...processCpu, userMs: NaN }, { ...processCpu, systemMs: -1 },
    { ...processCpu, measuredCalls: 1.5 }, { ...processCpu, unavailableCalls: Infinity },
    { ...processCpu, privateText: 'PRIVATE_NOT_CPU' }, { userMs: 1 }]) {
    expect(readLocalRuntimeCompilerProcessReply(wrap({ processCpu: cpu }), req)).toBeUndefined();
  }
});


it('preserves only closed execution-file diagnostics through Result and the bound child reply', () => {
  const req = request();
  const message = 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=9 stage=post-policy check=file-absent kind=source-map';
  const context = { family: 'reactive', index: 9, stage: 'post-policy', check: 'file-absent', memberKind: 'source-map' };
  expect(readExecutionFileFinalizationDiagnostic(message)).toEqual(context);
  let thrown: unknown; try { throwLocalRuntimeCompilerEmissionFailure(message); } catch (cause) { thrown = cause; }
  expect(thrown).toMatchObject({ message, code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context });
  expect(thrown).not.toHaveProperty('cause');
  const frame = { apiVersion: req.apiVersion, nonce: req.nonce, binding: req.binding, kind: 'result', ok: false,
    code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', executionFilesFailure: message };
  expect(readLocalRuntimeCompilerProcessReply(frame, req)).toEqual(frame);
  for (const invalid of [message + '\n/private/secret', message + '\n', message.replace('reactive', 'private-member'), message.replace('file-absent', 'unknown-check'),
    message.replace('source-map', 'private-kind'), message.replace('post-policy', 'unvalidated'), message.replace('index=9', 'index=-1'),
    message.replace('index=9', 'index=9007199254740992'), { message }, 'x'.repeat(1000)]) {
    expect(readExecutionFileFinalizationDiagnostic(invalid)).toBeUndefined();
    expect(readLocalRuntimeCompilerProcessReply({ ...frame, executionFilesFailure: invalid }, req)).toBeUndefined();
    expect(() => throwLocalRuntimeCompilerEmissionFailure(invalid)).toThrow('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
  }
  expect(readLocalRuntimeCompilerProcessReply({ ...frame, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED' }, req)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...frame, nonce: 'c'.repeat(64) }, req)).toBeUndefined();
  const getter = vi.fn(() => message);
  const hostile = Object.defineProperty({ ...frame }, 'executionFilesFailure', { enumerable: true, get: getter });
  expect(readLocalRuntimeCompilerProcessReply(hostile, req)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
});


it('binds qualification selection into the original request and refuses unrequested, missing or foreign emission data', () => {
  const candidate = { kind:'qualification-emission-candidate',workerId:'workflow-worker.neutral',sourcePath:'/neutral/output/worker/workflow-worker.mjs',
    digest:`sha256:${hash}`,sizeBytes:42,generatedSourceDigest:`sha256:${'c'.repeat(64)}`,membershipDigest:`sha256:${'d'.repeat(64)}` };
  const descriptor = { ...input(),workflowQualificationWorkerId:candidate.workerId };
  const req = { ...request(),input:descriptor,binding:localRuntimeCompilerBinding(descriptor) };
  const reply = (data: unknown) => ({ apiVersion:req.apiVersion,nonce:req.nonce,binding:req.binding,kind:'result',ok:true,result:data });
  expect(readLocalRuntimeCompilerProcessRequest(req)?.input.workflowQualificationWorkerId).toBe(candidate.workerId);
  expect(req.binding).not.toBe(localRuntimeCompilerBinding(input()));
  expect(readLocalRuntimeCompilerProcessRequest({ ...req,input:{ ...descriptor,workflowQualificationWorkerId:'other' } })).toBeUndefined();
  const accepted = readLocalRuntimeCompilerProcessReply(reply({ ...result(),workflowQualification:candidate }),req);
  expect(accepted).toMatchObject({ kind:'result',ok:true,result:{ workflowQualification:candidate } });
  if (accepted?.kind !== 'result' || !accepted.ok) throw new Error('NEUTRAL_DATA_MISSING');
  expect(Object.isFrozen(accepted.result.workflowQualification)).toBe(true);
  expect(isIssuedLocalRuntimeCompilerEmissionResult(accepted.result)).toBe(false);
  expect(readLocalRuntimeCompilerProcessReply(reply(result()),req)).toBeUndefined();
  for (const change of [{ workerId:'other' },{ sourcePath:'/neutral/output-sibling/worker.mjs' },{ sourcePath:'/neutral/worker.mjs' },
    { sizeBytes:descriptor.retainedOutputBudgetBytes+1 },{ unexpected:true }])
    expect(readLocalRuntimeCompilerProcessReply(reply({ ...result(),workflowQualification:{ ...candidate,...change } }),req)).toBeUndefined();
  const ordinary = request();
  expect(readLocalRuntimeCompilerProcessReply({ ...reply({ ...result(),workflowQualification:candidate }),binding:ordinary.binding },ordinary)).toBeUndefined();
});
it('rejects malformed private qualification selectors without invoking getters', () => {
  let reads = 0;
  for (const workflowQualificationWorkerId of ['',true,{},'x'.repeat(4097),'private\nvalue'])
    expect(() => snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(),workflowQualificationWorkerId })).toThrow();
  expect(() => snapshotLocalRuntimeCompilerEmissionDescriptor(Object.defineProperty(input(),'workflowQualificationWorkerId',{
    enumerable:true,get() { reads++; throw new Error('PRIVATE'); },
  }))).toThrow(); expect(reads).toBe(0);
});

it('binds cold footprint capture to the cold reply and carries an immutable warm baseline as data only',()=>{
 const cold=snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),captureRuntimeFootprint:true});
 const coldRequest={...request(),input:cold,binding:localRuntimeCompilerBinding(cold)};
 const reply={apiVersion:coldRequest.apiVersion,nonce:coldRequest.nonce,binding:coldRequest.binding,kind:'result',ok:true,result:result()};
 expect(readLocalRuntimeCompilerProcessReply(reply,coldRequest)).toBeUndefined();
 const unavailable={state:'unavailable',check:'unobserved'};
 expect(readLocalRuntimeCompilerProcessReply({...reply,result:{...result(),runtimeFootprint:unavailable}},coldRequest)).toMatchObject({ok:true,result:{runtimeFootprint:unavailable}});
 expect(readLocalRuntimeCompilerProcessReply({...reply,result:{...result(),runtimeFootprint:unavailable},binding:request().binding},request())).toBeUndefined();
 const warm=snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),runtimeFootprintBaseline:unavailable});
 expect(localRuntimeCompilerBinding(warm)).not.toBe(localRuntimeCompilerBinding(input()));
 expect(Object.isFrozen(warm.runtimeFootprintBaseline)).toBe(true);
 expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),captureRuntimeFootprint:true,runtimeFootprintBaseline:unavailable})).toThrow('INPUT_INVALID');
 expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),captureRuntimeFootprint:false})).toThrow('INPUT_INVALID');
 expect(isIssuedLocalRuntimeCompilerEmissionResult({...result(),runtimeFootprint:unavailable})).toBe(false);
});
it('refuses an independently decoded complete footprint for a different cold source',()=>{
 const baseline={state:'complete',sourceBundleDigest:'sha256:'+'b'.repeat(64),bundleURL:'file:///neutral/bundle.mjs',roots:['/neutral'],hostEntrypoint:'/neutral/compiler.js',baseline:{tuple:'Node22',imports:[],files:[]},resolutions:[]};
 expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),runtimeFootprintBaseline:baseline})).toThrow('INPUT_INVALID');
 const cold=snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),captureRuntimeFootprint:true});const req={...request(),input:cold,binding:localRuntimeCompilerBinding(cold)};
 expect(readLocalRuntimeCompilerProcessReply({apiVersion:req.apiVersion,nonce:req.nonce,binding:req.binding,kind:'result',ok:true,result:{...result(),runtimeFootprint:baseline}},req)).toBeUndefined();
});
it('retains closed cold-refusal diagnostics across the actual IPC decoder without granting origin',()=>{
 const cold=snapshotLocalRuntimeCompilerEmissionDescriptor({...input(),captureRuntimeFootprint:true}),req={...request(),input:cold,binding:localRuntimeCompilerBinding(cold)};
 const diagnostics={metadataBytes:321,witnessCount:5,observedReadBytes:123,subphase:'observer',files:2,resolutions:3,unobserved:1,missingDirect:0,unsupportedMembers:0,checks:[{code:'resolve-without-load',count:1}],misses:[{code:'resolution-unclosed',count:1}],targets:[{kind:'javascript',loaded:2,unobserved:1}]};
 const footprint={state:'unavailable',check:'unobserved',diagnostics};
 const reply={apiVersion:req.apiVersion,nonce:req.nonce,binding:req.binding,kind:'result',ok:true,result:{...result(),runtimeFootprint:footprint}};
 const copied=readLocalRuntimeCompilerProcessReply(reply,req);expect(copied).toMatchObject({ok:true,result:{runtimeFootprint:footprint}});
 if(copied?.kind!=='result'||!copied.ok)throw Error('NEUTRAL_REPLY');
 expect(isIssuedLocalRuntimeCompilerEmissionResult(copied.result)).toBe(false);
 expect(Object.isFrozen(copied.result.runtimeFootprint)).toBe(true);
 const check=diagnostics.checks[0];if(!check)throw Error('NEUTRAL_CHECK');check.count=99;expect(copied.result.runtimeFootprint).toMatchObject({diagnostics:{checks:[{code:'resolve-without-load',count:1}]}});
 for(const invalid of [{...diagnostics,subphase:'PRIVATE_PATH'},{...diagnostics,files:65536},{...diagnostics,checks:[{code:'PRIVATE_MESSAGE',count:1}]}]){
  expect(readLocalRuntimeCompilerProcessReply({...reply,result:{...result(),runtimeFootprint:{...footprint,diagnostics:invalid}}},req)).toBeUndefined();
 }
});

// Exact finite timing vocabulary survives the actual compiler IPC decoder.
it.each(['runtime-footprint-finalize','runtime-footprint-observer','runtime-footprint-members','runtime-footprint-capture','runtime-footprint-compare','runtime-footprint-encode','runtime-footprint-close'])('accepts only numeric timing for %s',phase=>{
  const req=request();const progress={kind:'compilation',observation:{apiVersion:'archimancy.compilationObservation/v1alpha1',state:'active',elapsedMs:10,process:{mainThread:true,threadId:0},phases:[{phase,calls:1,active:0,failures:0,inclusiveMs:2,firstStartedMs:1,lastFinishedMs:3}]}};
  const frame={apiVersion:req.apiVersion,nonce:req.nonce,binding:req.binding,kind:'observation',observation:progress};
  expect(readLocalRuntimeCompilerProcessReply(frame,req)).toMatchObject({observation:progress});
  expect(readLocalRuntimeCompilerProcessReply({...frame,observation:{...progress,observation:{...progress.observation,phases:[{...progress.observation.phases[0],phase:'PRIVATE_NAME'}]}}},req)).toBeUndefined();
});


it('memoizes only supplier-owned immutable emission snapshots, never mutable caller identities', () => {
  const mutable={...input(),privateConfiguration:[{nested:['before']}]};
  const snapshot=snapshotLocalRuntimeCompilerEmissionDescriptor(mutable),before=localRuntimeCompilerBinding(snapshot);
  expect(snapshotLocalRuntimeCompilerEmissionDescriptor(snapshot)).toBe(snapshot);
  expect(Object.isFrozen(snapshot.privateConfiguration[0])).toBe(true);
  expect(Reflect.set(snapshot.configurationEnvironment,'NEUTRAL_VALUE','corrupt')).toBe(false);
  mutable.configurationEnvironment.NEUTRAL_VALUE='after';mutable.privateConfiguration[0]?.nested.splice(0,1,'after');
  expect(snapshot.configurationEnvironment.NEUTRAL_VALUE).toBe('not-a-process-environment-fallback');
  expect(snapshot.privateConfiguration).toEqual([{nested:['before']}]);
  expect(localRuntimeCompilerBinding(snapshot)).toBe(before);
  expect(localRuntimeCompilerBinding(mutable)).not.toBe(before);
  expect(localRuntimeCompilerBinding(JSON.parse(JSON.stringify(snapshot)))).toBe(before);
  expect(localRuntimeCompilerBinding(snapshotLocalRuntimeCompilerEmissionDescriptor(Object.fromEntries(Object.entries(snapshot).reverse())))).toBe(before);
});
it('does not promote caller freeze, clones, accessors or proxies into the owned snapshot cache', () => {
  const frozen=Object.freeze(input()),copy=snapshotLocalRuntimeCompilerEmissionDescriptor(frozen),before=localRuntimeCompilerBinding(frozen);
  expect(copy).not.toBe(frozen);frozen.configurationEnvironment.NEUTRAL_VALUE='changed';
  expect(localRuntimeCompilerBinding(frozen)).not.toBe(before);
  expect(copy.configurationEnvironment.NEUTRAL_VALUE).toBe('not-a-process-environment-fallback');
  let reads=0;const proxy=new Proxy(copy,{get(){reads++;throw Error('PRIVATE_TRAP');}});
  const getter=Object.defineProperty(input(),'profile',{enumerable:true,get(){reads++;throw Error('PRIVATE_TRAP');}});
  expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor(proxy)).toThrow();
  expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor(getter)).toThrow();expect(reads).toBe(0);
  expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor({...copy,graphDigest:'invalid'})).toThrow();
});


it('binds path-free first-root rejection progress without issuing a cold result and refuses foreign or private frames',()=>{
 const req=request(),refusal={predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'file',roots:[{role:'discovery',up:1}]};
 const frame={apiVersion:req.apiVersion,nonce:req.nonce,binding:req.binding,kind:'observation',observation:{kind:'root-refusal',refusal}};
 const decoded=readLocalRuntimeCompilerProcessReply(frame,req);expect(decoded).toEqual(frame);expect(isIssuedLocalRuntimeCompilerEmissionResult(decoded)).toBe(false);
 for(const invalid of [{...frame,nonce:'c'.repeat(64)},{...frame,binding:'sha256:'+'c'.repeat(64)},{...frame,observation:{kind:'root-refusal',refusal:{...refusal,targetURL:'file:///PRIVATE_ROOT/code.mjs'}}},{...frame,observation:{kind:'root-refusal',refusal:{...refusal,roots:[{role:'source',up:129}]}}}])expect(readLocalRuntimeCompilerProcessReply(invalid,req)).toBeUndefined();
});


it('binds the cold-only required-root policy and removes it only in the existing warm envelope transition',()=>{
 const cold:LocalRuntimeCompilerEmissionDescriptor={...input(),captureRuntimeFootprint:true,requireRootQueryBaseline:true},footprint={state:'unavailable',check:'unobserved'};
 const captured=snapshotLocalRuntimeCompilerEmissionDescriptor(cold);expect(captured.requireRootQueryBaseline).toBe(true);
 expect(localRuntimeCompilerBinding(cold)).not.toBe(localRuntimeCompilerBinding({...input(),captureRuntimeFootprint:true}));
 expect(localRuntimeCompilerWarmEnvelopeMatches(cold,{...input(),outDir:'/neutral/warm',runtimeFootprintBaseline:footprint},footprint)).toBe(true);
 for(const invalid of [{...input(),requireRootQueryBaseline:true},{...cold,requireRootQueryBaseline:false},{...cold,requireRootQueryBaseline:'true'},{...cold,runtimeFootprintBaseline:footprint}])expect(()=>snapshotLocalRuntimeCompilerEmissionDescriptor(invalid)).toThrow('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
});

it('allows large structured prepared-discovery frames up to 64 MiB while keeping request descriptors capped at 8 MiB', () => {
  const tenMiB = 'x'.repeat(10 * mebibyte);
  const sixtyFiveMiB = 'x'.repeat(65 * mebibyte);
  expect(localRuntimeCompilerDiscoveryFrameFits({ schema: 'archimancy.application-discovery-reply/v1', payload: tenMiB })).toBe(true);
  expect(localRuntimeCompilerDiscoveryFrameFits({ schema: 'archimancy.application-discovery-reply/v1', payload: sixtyFiveMiB })).toBe(false);
  expect(() => snapshotLocalRuntimeCompilerJson({ payload: tenMiB })).toThrow('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
});
