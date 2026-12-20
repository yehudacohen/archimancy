import { expect, it, vi } from 'vitest';
const processBoundary = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: () => { processBoundary.calls++; throw new Error('INERT_PRE_SPAWN_REFUSAL'); } };
});
import { runIsolatedLocalRuntimeCompiler } from '../src/pipeline/local-runtime-compiler-process.js';
import { retainRequiredColdGenerationOnFailure as retain,retainWarmQueryGenerationOnFailure } from '../src/pipeline/local-runtime-private-generation-failure.js';
const input = { outDir: '/neutral/private/runtime/original-generation', captureRuntimeFootprint: true, requireRootQueryBaseline: true } as const;
it('retains only the original parent directory on the same Error without public enumeration or message changes', () => {
  const cause = new Error('inner');
  const error = new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', { cause });
  const stack = error.stack;
  retain(error, input);
  expect(Object.getOwnPropertyDescriptor(error, 'compilerGenerationDirectory')).toEqual({ value: input.outDir, enumerable: false, configurable: false, writable: false });
  expect(error.message).toBe('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
  expect(error.stack).toBe(stack);
  expect(error.cause).toBe(cause);
  expect(JSON.stringify(error)).not.toContain(input.outDir);
  expect({ ...error }).not.toHaveProperty('compilerGenerationDirectory');
});
it('does not add a locator to ordinary cold, non-required captures or nonnative/proxy errors', () => {
  for (const request of [{ outDir: input.outDir }, { outDir: input.outDir, captureRuntimeFootprint: true }, { outDir: input.outDir, requireRootQueryBaseline: true }] as const) {
    const error = new Error('original'); retain(error, request);
    expect(Object.hasOwn(error, 'compilerGenerationDirectory')).toBe(false);
  }
  const plain = { message: 'original' }; retain(plain, input);
  expect(Object.hasOwn(plain, 'compilerGenerationDirectory')).toBe(false);
  const proxied = new Proxy(new Error('original'), { defineProperty() { throw new Error('trap'); } });
  expect(() => retain(proxied, input)).not.toThrow();
});
it('never overwrites existing metadata, invokes its getter or replaces a frozen Error', () => {
  let reads = 0;
  const occupied = new Error('original');
  Object.defineProperty(occupied, 'compilerGenerationDirectory', { get() { reads++; return 'other'; } });
  retain(occupied, input); expect(reads).toBe(0);
  const frozen = Object.freeze(new Error('original'));
  expect(() => retain(frozen, input)).not.toThrow();
  expect(Object.hasOwn(frozen, 'compilerGenerationDirectory')).toBe(false);
});
it('rejects malformed/noncanonical directory coordinates without reading any filesystem body', () => {
  for (const outDir of ['relative', '/neutral/../other', '/neutral/\0bad', '/neutral/\nother', '/' + 'a'.repeat(32768)]) {
    const error = new Error('original'); retain(error, { ...input, outDir });
    expect(Object.hasOwn(error, 'compilerGenerationDirectory')).toBe(false);
  }
});

it('retains the original request coordinate through the actual parent failure path for bounded private capture', async () => {
  const digest = 'a'.repeat(64);
  const descriptor = { entrypoint: '/neutral/source/application.ts', compositionName: 'neutral', profile: 'local', outDir: input.outDir,
    sourceBundleDigest: digest, graphDigest: digest, sourcePlanDigest: digest, requirementsDigest: digest,
    expectedRuntimeSourceIdentity: digest, retainedOutputBudgetBytes: 700 * 1024 * 1024,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const before = processBoundary.calls;
  for (const required of [false, true]) {
    let caught: unknown;
    try {
      await runIsolatedLocalRuntimeCompiler({ ...descriptor, ...(required ? { captureRuntimeFootprint: true, requireRootQueryBaseline: true } : {}) }, { heapMiB: 64, timeoutMs: 3000 });
    } catch (cause) { caught = cause; }
    expect(caught).toBeInstanceOf(Error);
    if (!(caught instanceof Error)) throw new Error('EXPECTED_ORIGINAL_PARENT_FAILURE');
    expect(caught.message).toBe('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE');
    // The owner-private capture reads bounded own DATA, including nonenumerable
    // fields, without invoking a getter or serializing the general Error graph.
    const row = Object.getOwnPropertyDescriptor(caught, 'compilerGenerationDirectory');
    const privateCapture = row && Object.hasOwn(row, 'value') && typeof row.value === 'string' && row.value.length <= 32768
      ? { compilerGenerationDirectory: row.value } : {};
    expect(privateCapture).toEqual(required ? { compilerGenerationDirectory: descriptor.outDir } : {});
    expect(JSON.stringify(caught)).not.toContain(descriptor.outDir);
  }
  expect(processBoundary.calls - before).toBe(2); // both calls refused synchronously; NO child was created
});


it('retains the warm parent-owned coordinate without projecting it through the public initialization reader',async()=>{
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const{localRuntimeQueryCompilerInitializationError,localRuntimeQueryCompilerInitializationFailure}=await import('../src/pipeline/local-query-compiler-initialization-failure.js');
  const error=localRuntimeQueryCompilerInitializationError({compilerFailurePhase:'baseline-emission-reactive-gateway'});
  const publicBefore=localRuntimeQueryCompilerInitializationFailure(error);
  retainWarmQueryGenerationOnFailure(error,{outDir:input.outDir});
  expect(Object.getOwnPropertyDescriptor(error,'compilerGenerationDirectory')).toMatchObject({value:input.outDir,enumerable:false});
  expect(localRuntimeQueryCompilerInitializationFailure(error)).toEqual(publicBefore);
  expect(JSON.stringify(error)).not.toContain(input.outDir);expect(JSON.stringify(publicBefore)).not.toContain(input.outDir);
});
it('does not let a warm locator overwrite a prior slot, invoke a getter or annotate invalid/foreign errors',()=>{
  let hooks=0;const occupied=new Error();Object.defineProperty(occupied,'compilerGenerationDirectory',{get(){hooks++;return 'PRIVATE';}});
  retainWarmQueryGenerationOnFailure(occupied,{outDir:input.outDir});expect(hooks).toBe(0);
  for(const error of [Object.freeze(new Error()),new Proxy(new Error(),{defineProperty(){hooks++;throw Error('HOOK');}})])expect(()=>retainWarmQueryGenerationOnFailure(error,{outDir:input.outDir})).not.toThrow();
  const malformed=new Error();retainWarmQueryGenerationOnFailure(malformed,{outDir:'relative'});expect(Object.hasOwn(malformed,'compilerGenerationDirectory')).toBe(false);expect(hooks).toBe(0);
});
