import { AsyncResource } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
// Real wrapper/planner/observation, explicit inert parser/process seams. No child.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { assertLocalRuntimeEntrypoint, assertLocalRuntimeEntrypoints, withIsolatedNativeRuntimePreflight, withNativeRuntimePreflightBatchQualification } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { runIsolatedLocalRuntimePreflight, runIsolatedLocalRuntimePreflightBatch, runIsolatedLocalRuntimePreflightBatchWithRotation } from '../src/pipeline/local-runtime-preflight-process.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';
vi.mock('../src/pipeline/local-runtime-preflight-core.js', () => ({ assertLocalRuntimeEntrypointInParser:vi.fn(async () => {}) }));
vi.mock('../src/pipeline/local-runtime-preflight-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-preflight-process.js')>();
  const batch = vi.fn<typeof actual.runIsolatedLocalRuntimePreflightBatch>().mockResolvedValue(undefined);
  return { ...actual,runIsolatedLocalRuntimePreflight:vi.fn(async () => {}),runIsolatedLocalRuntimePreflightBatch:batch,
    runIsolatedLocalRuntimePreflightBatchWithRotation:vi.fn<typeof actual.runIsolatedLocalRuntimePreflightBatchWithRotation>(
      (entries, policy) => batch(entries, policy)) };
});
const input = (name = 'read') => ({ workload:`reactive:query.${name}`,source:`/neutral/${name}.mjs`,digest:`sha256:${'a'.repeat(64)}` });
const qualified = <T>(use: () => Promise<T>) => withNativeRuntimePreflightBatchQualification(() => withIsolatedNativeRuntimePreflight(use,{ heapMiB:64,timeoutMs:1000 }));
beforeEach(() => { vi.clearAllMocks(); vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockReset().mockResolvedValue(undefined); });
afterEach(() => { vi.restoreAllMocks(); });
it('selects existing bounded batches for normal isolated admission and keeps the CLI in-process', async () => {
  await withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints([input('a'),input('b')]));
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled(); expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledExactlyOnceWith([expect.objectContaining(input('a')),expect.objectContaining(input('b'))],expect.any(Object));
  await assertLocalRuntimeEntrypoints([input('c')]); expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledOnce();
});
it('uses full descriptor chunks plus joined-boundary rotation for normal 120-second member budgets only', async () => {
  const entries = Array.from({ length: 129 }, (_, index) => input(`normal-${index}`));
  await withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints(entries), { heapMiB: 64, timeoutMs: 120000 });
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatchWithRotation).mock.calls.map(call => call[0].length)).toEqual([128, 1]);
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatchWithRotation).mock.calls.flatMap(call => call[0].map(entry => entry.source)))
    .toEqual(entries.map(entry => entry.source));
  vi.mocked(runIsolatedLocalRuntimePreflightBatchWithRotation).mockClear();
  await qualified(() => assertLocalRuntimeEntrypoints([input('strict')]));
  expect(runIsolatedLocalRuntimePreflightBatchWithRotation).not.toHaveBeenCalled();
});
it('does not select batch parsing without the normal isolated native boundary', async () => {
  await withNativeRuntimePreflightBatchQualification(() => assertLocalRuntimeEntrypoints([input()]));
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledOnce(); expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
});
it('uses bounded joined batches for the exact 129-member set inside the isolated resource scope', async () => {
  const entries = Array.from({ length:129 }, (_, index) => input(String(index)));
  await qualified(() => assertLocalRuntimeEntrypoints(entries));
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatch).mock.calls.map(call => call[0].length)).toEqual([128,1]);
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatch).mock.calls.flatMap(call => call[0].map(entry => entry.source))).toEqual(entries.map(entry => entry.source));
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenLastCalledWith([expect.objectContaining(input('128'))],{ heapMiB:64,timeoutMs:1000 });
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled(); expect(assertLocalRuntimeEntrypointInParser).not.toHaveBeenCalled();
  await withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints([input('later')]));
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledTimes(3);
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
});
it('keeps integrity-only work in place and never submits it to the parser cache', async () => {
  const events: string[] = [];
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementation(async entries => { events.push(entries.map(entry => entry.workload).join(',')); });
  vi.mocked(assertLocalRuntimeEntrypointInParser).mockImplementationOnce(async () => { events.push('integrity'); });
  const asset = { ...input('asset'),validation:'bytes-only' as const,expectedBytes:4,importRoot:'/neutral' };
  await qualified(() => assertLocalRuntimeEntrypoints([input('first'),asset,input('last')]));
  expect(events).toEqual(['reactive:query.first','integrity','reactive:query.last']);
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledExactlyOnceWith({ ...asset,moduleFormat:'esm' });
});
it('does not return or advance before the existing parser owner joins', async () => {
  let release = () => {}; const joined = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(() => joined);
  let done = false;
  const work = qualified(() => assertLocalRuntimeEntrypoints(Array.from({ length:129 }, (_, index) => input(String(index))))).then(() => { done = true; });
  await vi.waitFor(() => expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce());
  expect(done).toBe(false); release(); await work;
  expect(done).toBe(true); expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledTimes(2);
});
it('snapshots the entire descriptor set before awaiting the first batch', async () => {
  let release = () => {}; const joined = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(() => joined);
  const entries = Array.from({ length:129 }, (_, index) => input(String(index)));
  const work = qualified(() => assertLocalRuntimeEntrypoints(entries));
  await vi.waitFor(() => expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce());
  const last = entries[128]; if (!last) throw Error('MISSING_NEUTRAL_MEMBER'); last.source = '/neutral/changed.mjs'; entries.length = 0;
  release(); await work;
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatch).mock.calls[1]?.[0][0]?.source).toBe('/neutral/128.mjs');
});
it('keeps the exact first refusal, names its checked member and stops later batches', async () => {
  const cause = Object.assign(new Error('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED'),{ code:'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED',inputIndex:1,specifier:'@neutral/missing' });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockRejectedValueOnce(cause);
  await expect(qualified(() => assertLocalRuntimeEntrypoints(Array.from({ length:129 }, (_, index) => input(String(index)))))).rejects.toBe(cause);
  expect(cause.message).toBe('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=reactive:query.1 specifier=@neutral/missing');
  expect(cause).toHaveProperty('entryIndex',1); expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce();
});
it('maps the member frontier to its whole-inventory index in later chunks', async () => {
  const cause = Object.assign(new Error('LOCAL_RUNTIME_ENTRYPOINT_CHANGED'),{ code:'LOCAL_RUNTIME_ENTRYPOINT_CHANGED',inputIndex:0 });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockResolvedValueOnce(undefined).mockRejectedValueOnce(cause);
  await expect(qualified(() => assertLocalRuntimeEntrypoints(Array.from({ length:129 }, (_, index) => input(String(index)))))).rejects.toBe(cause);
  expect(cause).toHaveProperty('entryIndex',128); expect(cause.message).toContain('workload=reactive:query.128');
});
it.each([undefined,-1,1,NaN])('does not invent a failed member for an unbound batch frontier %s', async inputIndex => {
  const cause = Object.assign(new Error('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE'),{ code:'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE',inputIndex });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockRejectedValueOnce(cause);
  await expect(qualified(() => assertLocalRuntimeEntrypoints([input()]))).rejects.toBe(cause);
  expect(cause.message).toBe('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE'); expect(cause).not.toHaveProperty('entryIndex');
});
it('rejects a malformed later descriptor before invoking any parser owner', async () => {
  await expect(qualified(() => assertLocalRuntimeEntrypoints([input(),{ ...input(),source:'relative' }]))).rejects.toHaveProperty('code','LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
});
it('counts a batch refusal as one failed preflight phase without leaking source paths', async () => {
  const cause = Object.assign(new Error('LOCAL_RUNTIME_ENTRYPOINT_CHANGED'),{ code:'LOCAL_RUNTIME_ENTRYPOINT_CHANGED',inputIndex:0 });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockRejectedValueOnce(cause);
  const observation = createCompilationObservation();
  await expect(observation.run(() => qualified(() => assertLocalRuntimeEntrypoints([input()])))).rejects.toBe(cause);
  expect(observation.snapshot().phases).toMatchObject([
    { phase:'preflight',calls:1,failures:1,active:0 },
    { phase:'preflight-parser-batch',calls:1,failures:1,active:0 },
  ]);
  expect(JSON.stringify(observation.snapshot())).not.toContain('/neutral');
});


it.each(['local','kubernetes'] as const)('routes the real ten-member inventory through the qualified native set only for %s', async target => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-preflight-inventory-'));
  try {
    const source = 'throw new Error("NEUTRAL_SOURCE_MUST_NOT_EXECUTE");', digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
    await writeFile(join(root,'entry.mjs'),source,{ mode:0o600 });
    const entries = Array.from({ length:10 }, (_, index) => ({ name:`query-${index}`,nodeId:`gateway.query-${index}`,source:'entry.mjs',digest,executionNodeIds:[`gateway.query-${index}`] }));
    const manifest = join(root,'bundle.json');
    const save = (values: unknown) => writeFile(manifest,JSON.stringify({ apiVersion:'archimancy.com/v1alpha1',kind:'TypeKroCompositionBundle',
      spec:{ runtimeSchemaValidationProtocol:jsonSchemaCallableValidationProtocol,reactive:values } }));
    await save(entries);
    const artifacts = await qualified(() => readLocalRuntimeArtifacts(manifest,root,target));
    expect(artifacts).toHaveLength(10);
    if (target === 'local') {
      expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce();
      expect(vi.mocked(runIsolatedLocalRuntimePreflightBatch).mock.calls[0]?.[0].map(entry => entry.workload))
        .toEqual(entries.map(entry => `reactive:${entry.nodeId}`));
    } else expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
    vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockClear();
    await save(entries.map((entry,index) => index === 9 ? { ...entry,digest:`sha256:${'0'.repeat(64)}` } : entry));
    await expect(qualified(() => readLocalRuntimeArtifacts(manifest,root,target))).rejects.toThrow('digest mismatch');
    expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  } finally { await rm(root,{ recursive:true,force:true }); }
});

it.each([false,true])('expires the private qualification on owner return (throws=%s)', async throws => {
  let later = async () => {};
  const use = async () => {
    later = AsyncResource.bind(() => assertLocalRuntimeEntrypoints([input('late')]));
    if (throws) throw Error('NEUTRAL_QUALIFICATION_FAILED');
  };
  if (throws) await expect(qualified(use)).rejects.toThrow('NEUTRAL_QUALIFICATION_FAILED');
  else await qualified(use);
  await later();
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledOnce();
});


it('does not require a private qualification wrapper to join the normal native set', async () => {
  let release = () => {};
  const joined = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(() => joined);
  let complete = false;
  const entries = [input('first'), input('second')];
  const work = withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints(entries), { heapMiB:64, timeoutMs:1000 })
    .then(() => { complete = true; });
  await vi.waitFor(() => expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce());
  expect(complete).toBe(false);
  release(); await work;
  expect(complete).toBe(true);
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledWith(
    [expect.objectContaining(input('first')),expect.objectContaining(input('second'))], { heapMiB:64, timeoutMs:1000 });
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
});

it.each([false,true])('expires the normal API batch session on callback settlement (throws=%s)', async throws => {
  let later = async () => {};
  const use = async () => {
    later = AsyncResource.bind(() => assertLocalRuntimeEntrypoints([input('normal-late')]));
    if (throws) throw Error('NEUTRAL_NORMAL_SCOPE_FAILED');
  };
  if (throws) await expect(withIsolatedNativeRuntimePreflight(use)).rejects.toThrow('NEUTRAL_NORMAL_SCOPE_FAILED');
  else await withIsolatedNativeRuntimePreflight(use);
  await later();
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledOnce();
});


it('keeps the original serial first-refusal frontier after count capacity without traversing the tail', async () => {
  const entries = Array.from({ length:16385 }, (_, index) => input(String(index)));
  const cause = Object.assign(new Error('LOCAL_RUNTIME_ENTRYPOINT_DIGEST_MISMATCH'), { code:'LOCAL_RUNTIME_ENTRYPOINT_DIGEST_MISMATCH' });
  vi.mocked(runIsolatedLocalRuntimePreflight).mockRejectedValueOnce(cause);
  await expect(withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints(entries))).rejects.toBe(cause);
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledExactlyOnceWith(entries[0],expect.any(Object));
});

it('does not fall back from a native parser refusal in the normal session', async () => {
  const cause = Object.assign(new Error('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE'), { code:'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE' });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockRejectedValueOnce(cause);
  await expect(withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints([input()]))).rejects.toBe(cause);
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
});

it('uses joined-boundary rotation rather than pre-splitting fast ordinary members by worst-case duration', async () => {
  await withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoints(Array.from({length:11},(_,index)=>input(String(index)))),
    {heapMiB:64,timeoutMs:60000});
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatchWithRotation).mock.calls.map(call=>call[0].length)).toEqual([11]);
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
});
it('retains the original owner when one member policy exceeds the existing whole-batch cap', async () => {
  await withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints([input()]),
    {heapMiB:64,timeoutMs:600001});
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledExactlyOnceWith(input(),{heapMiB:64,timeoutMs:600001});
});

it.each([false,true])('retires an inner normal session while its outer session remains active (throws=%s)', async throws => {
  let afterInner = async () => {};
  const outerPolicy = {heapMiB:128,timeoutMs:2000};
  const innerPolicy = {heapMiB:64,timeoutMs:1000};
  await withIsolatedNativeRuntimePreflight(async () => {
    const inner = async () => {
      afterInner = AsyncResource.bind(() => assertLocalRuntimeEntrypoints([input('inner-late')]));
      if (throws) throw Error('NEUTRAL_INNER_SCOPE_FAILED');
    };
    if (throws) await expect(withIsolatedNativeRuntimePreflight(inner,innerPolicy)).rejects.toThrow('NEUTRAL_INNER_SCOPE_FAILED');
    else await withIsolatedNativeRuntimePreflight(inner,innerPolicy);
    await afterInner();
    expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
    expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledExactlyOnceWith(input('inner-late'),innerPolicy);
    await assertLocalRuntimeEntrypoints([input('outer-active')]);
    expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining(input('outer-active'))],outerPolicy);
  },outerPolicy);
});


it.each<{ mode: 'parsed' | 'bytes-only' }>([{mode:'parsed'},{mode:'bytes-only'}])('observes the real parent-only $mode dispatcher without claiming a parser child', async ({mode}) => {
  const observation = createCompilationObservation();
  const entry: Parameters<typeof assertLocalRuntimeEntrypoint>[0] = mode === 'bytes-only'
    ? { ...input('parent-asset'), validation:'bytes-only', expectedBytes:4, importRoot:'/neutral' }
    : input('parent-parsed');
  await observation.run(() => assertLocalRuntimeEntrypoint(entry));
  const dispatch = 'preflight-in-process';
  expect(observation.snapshot().phases.map(row => [row.phase,row.calls,row.failures,row.active]))
    .toEqual([['preflight',1,0,0],[dispatch,1,0,0]]);
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledExactlyOnceWith(entry);
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(JSON.stringify(observation.snapshot())).not.toContain('/neutral');
});

it('observes one isolated single-owner invocation and preserves its exact rejection', async () => {
  const observation = createCompilationObservation(), cause = new Error('NEUTRAL_OWNER_REFUSAL');
  vi.mocked(runIsolatedLocalRuntimePreflight).mockRejectedValueOnce(cause);
  await expect(observation.run(() => withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoint(input('single')), {heapMiB:64,timeoutMs:1000}))).rejects.toBe(cause);
  expect(observation.snapshot().phases.map(row => [row.phase,row.calls,row.failures,row.active]))
    .toEqual([['preflight',1,1,0],['preflight-parser-single',1,1,0]]);
  expect(runIsolatedLocalRuntimePreflight).toHaveBeenCalledExactlyOnceWith(input('single'), {heapMiB:64,timeoutMs:1000});
  expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
  expect(assertLocalRuntimeEntrypointInParser).not.toHaveBeenCalled();
  expect(JSON.stringify(observation.snapshot())).not.toContain('NEUTRAL_OWNER_REFUSAL');
});

it('counts two parser-owner dispatches for 129 members and separately observes the parent integrity check', async () => {
  const observation = createCompilationObservation();
  const entries = Array.from({length:129}, (_,index) => input(String(index)));
  const asset: Parameters<typeof assertLocalRuntimeEntrypoint>[0] = {...input('tail-asset'),validation:'bytes-only',expectedBytes:4,importRoot:'/neutral'};
  await observation.run(() => qualified(() => assertLocalRuntimeEntrypoints([...entries,asset])));
  expect(vi.mocked(runIsolatedLocalRuntimePreflightBatch).mock.calls.map(call => call[0].length)).toEqual([128,1]);
  expect(observation.snapshot().phases.map(row => [row.phase,row.calls,row.failures,row.active]))
    .toEqual([['preflight',3,0,0],['preflight-integrity',1,0,0],['preflight-parser-batch',2,0,0]]);
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledExactlyOnceWith({...asset,moduleFormat:'esm'});
});

it('keeps an observed batch active until the original parser owner settles', async () => {
  let release = () => {};
  const joined = new Promise<void>(resolve => {release=resolve;});
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(() => joined);
  const observation = createCompilationObservation();
  const work = observation.run(() => qualified(() => assertLocalRuntimeEntrypoints([input('held')])));
  try {
    await vi.waitFor(() => expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce());
    expect(observation.snapshot().phases.map(row => [row.phase,row.calls,row.active]))
      .toEqual([['preflight',1,1],['preflight-parser-batch',1,1]]);
    release(); await work;
    expect(observation.snapshot().phases.every(row => row.active===0 && row.failures===0)).toBe(true);
  } finally {release();await work.catch(() => undefined);}
});


it('does not add a validation getter read before the existing parent checker', async () => {
  const entry=input('getter-guard');let reads=0;
  Object.defineProperty(entry,'validation',{get(){reads++;throw Error('UNEXPECTED_DIAGNOSTIC_GETTER');}});
  const observation=createCompilationObservation();
  await observation.run(() => assertLocalRuntimeEntrypoint(entry));
  expect(reads).toBe(0);
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledOnce();
  expect(vi.mocked(assertLocalRuntimeEntrypointInParser).mock.calls[0]?.[0]).toBe(entry);
  expect(observation.snapshot().phases.map(row=>row.phase)).toEqual(['preflight','preflight-in-process']);
});

it('stops before a second descriptor batch after original-owner cancellation during the first joined batch', async () => {
  const owner = new AbortController();
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(async () => { owner.abort(); });
  await expect(withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoints(Array.from({ length: 129 }, (_, index) => input(String(index)))),
    { heapMiB: 64, timeoutMs: 1000 }, owner.signal,
  )).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce();
});

it('withholds an integrity-only result when its original owner cancels during the awaited byte check', async () => {
  const owner = new AbortController();
  vi.mocked(assertLocalRuntimeEntrypointInParser).mockImplementationOnce(async () => { owner.abort(); });
  await expect(withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoint({ ...input('asset'), validation: 'bytes-only', expectedBytes: 4, importRoot: '/neutral' }),
    { heapMiB: 64, timeoutMs: 1000 }, owner.signal,
  )).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(assertLocalRuntimeEntrypointInParser).toHaveBeenCalledOnce();
  expect(runIsolatedLocalRuntimePreflight).not.toHaveBeenCalled();
});

it('does not read or parse inputs for an already-cancelled isolated scope', async () => {
  const owner = new AbortController(); owner.abort();
  const use = vi.fn(() => assertLocalRuntimeEntrypoints([input()]));
  await expect(withIsolatedNativeRuntimePreflight(use, { heapMiB: 64, timeoutMs: 1000 }, owner.signal))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(use).not.toHaveBeenCalled(); expect(runIsolatedLocalRuntimePreflightBatch).not.toHaveBeenCalled();
});

it('preserves an original parser refusal when its owner also cancels', async () => {
  const owner = new AbortController();
  const failure = Object.assign(Error('NEUTRAL_ORIGINAL_PARSER_REFUSAL'), { code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID' });
  vi.mocked(runIsolatedLocalRuntimePreflightBatch).mockImplementationOnce(async () => { owner.abort(); throw failure; });
  await expect(withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoints([input()]), { heapMiB: 64, timeoutMs: 1000 }, owner.signal,
  )).rejects.toBe(failure);
  expect(runIsolatedLocalRuntimePreflightBatch).toHaveBeenCalledOnce();
});
