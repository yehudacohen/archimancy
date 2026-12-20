import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Result } from '@archimancy/core';
import { applicationDiscoveryWorkerProgress, applicationDiscoveryWorkerReply,
  readApplicationDiscoveryWorkerProgress, readApplicationDiscoveryWorkerReply } from '../src/pipeline/application-discovery-reply.js';
import { inheritLocalRuntimeCompilerDiscoveryFailure, issuedCompilerDiscoveryResultFailure,
  localRuntimeCompilerDiscoveryFailure, recordCompilerDiscoveryResultFailure } from '../src/pipeline/compiler-discovery-failure.js';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';
import { discoverApplicationGraphInWorker } from '../src/pipeline/isolated-application-discovery.js';

const workerControl = vi.hoisted(() => ({
  reply: false,
  postMessage: vi.fn<(value: unknown) => void>(),
  terminate: vi.fn(async () => 0),
}));

vi.mock('node:worker_threads', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { EventEmitter } = await import('node:events');
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { applicationDiscoveryWorkerProgress, applicationDiscoveryWorkerReply } = await import('../src/pipeline/application-discovery-reply.js');
  return {
    isMainThread: false,
    threadId: 1,
    parentPort: { postMessage: workerControl.postMessage },
    workerData: {
      requestId: 'a'.repeat(64), directory: '/neutral', entrypoint: '/neutral/application.ts',
      compositionName: undefined, hosted: undefined,
    },
    Worker: class extends EventEmitter {
      constructor(_url: URL, { workerData }: { workerData: { requestId: string } }) {
        super();
        const id = workerData.requestId;
        queueMicrotask(() => {
          this.emit('message', applicationDiscoveryWorkerProgress(id, 'bundling'));
          this.emit('message', applicationDiscoveryWorkerProgress(id, 'evaluating'));
          this.emit('message', applicationDiscoveryWorkerProgress(id, 'bundling'));
          if (workerControl.reply) this.emit('message', applicationDiscoveryWorkerReply({ ok: true, value: {} }, id));
        });
      }
      terminate = workerControl.terminate;
    },
  };
});

vi.mock('../src/pipeline/index.js', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { observeCompilationPhase } = await import('../src/pipeline/compilation-observation.js');
  return {
    async discoverApplicationGraphWithExports() {
      await observeCompilationPhase('bundling', async () => {});
      await observeCompilationPhase('discovery-evaluation', async () => {});
      return { ok: true, value: {} };
    },
  };
});

const requestId = 'a'.repeat(64);
const failure = (): Result<never> => ({ ok: false, error: {
  code: 'BUNDLE_INVALID', message: 'NEUTRAL_PRIVATE_RESULT_MESSAGE', severity: 'error', context: {},
} });
const labels = [
  'js:javascript:complete', 'ts:node-typescript:complete', 'ts:node-typescript:fallback',
  'ts:esbuild:complete', 'ts:esbuild:fallback', 'tsx:esbuild:complete', 'tsx:esbuild:fallback',
  'jsx:esbuild:complete', 'jsx:esbuild:fallback',
] as const;

it.each(labels)('preserves the actual issued %s observation through paired structured clone and server wrapper inheritance', label => {
  let reads = 0;
  const cause = new SyntaxError('NEUTRAL_PRIVATE_SOURCE');
  Object.defineProperties(cause, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { value: label },
    diagnostic: { get() { reads++; throw new Error('NEUTRAL_PRIVATE_DIAGNOSTIC'); } },
  });
  const original = recordCompilerDiscoveryResultFailure(failure(), 'entrypoint-evaluation', cause);
  const detail = issuedCompilerDiscoveryResultFailure(original);
  const frame = applicationDiscoveryWorkerReply(original, requestId);
  const cloned = structuredClone(frame);
  const decoded = readApplicationDiscoveryWorkerReply<never>(cloned, requestId);
  expect(decoded).toEqual(original);
  expect(decoded).not.toBe(original);
  expect(issuedCompilerDiscoveryResultFailure(decoded)).toEqual(detail);
  const outer = new Error('NEUTRAL_OWNING_SERVER_WRAPPER');
  expect(inheritLocalRuntimeCompilerDiscoveryFailure(outer, [decoded])).toBe(outer);
  expect(localRuntimeCompilerDiscoveryFailure(outer)).toEqual(detail);
  expect(Object.isFrozen(localRuntimeCompilerDiscoveryFailure(outer))).toBe(true);
  expect(JSON.stringify(detail)).not.toContain('NEUTRAL_PRIVATE');
  expect(reads).toBe(0);
});

it('keeps positive Result payload and unobserved failure separate without issuing a diagnostic', () => {
  const positive: Result<{ value: number }> = { ok: true, value: { value: 1 } };
  for (const input of [positive, failure()]) {
    const decoded = readApplicationDiscoveryWorkerReply(structuredClone(applicationDiscoveryWorkerReply(input, requestId)), requestId);
    expect(decoded).toEqual(input);
    expect(issuedCompilerDiscoveryResultFailure(decoded)).toBeUndefined();
  }
});

it.each([
  { requestId: 'b'.repeat(64) }, { requestId: undefined }, { schema: 'unknown' },
  { extra: 'NEUTRAL_PRIVATE' }, { discoveryFailure: undefined },
  { discoveryFailure: { stage: 'unknown' } },
  { discoveryFailure: { stage: 'worker-timeout' } },
  { discoveryFailure: { stage: 'worker-timeout', workerStep: 'NEUTRAL_PRIVATE_VALUE' } },
  { discoveryFailure: { stage: 'entrypoint-evaluation', workerStep: 'evaluating' } },
  { discoveryFailure: { stage: 'entrypoint-evaluation', extra: 'NEUTRAL_PRIVATE' } },
  { discoveryFailure: { stage: 'entrypoint-evaluation', routeTransform: 'ts:node-typescript:complete' } },
])('refuses wrong binding/shape/correlation without issuing the received Result: %j', patch => {
  const frame = { ...applicationDiscoveryWorkerReply(failure(), requestId), ...patch };
  expect(readApplicationDiscoveryWorkerReply(frame, requestId)).toBeUndefined();
});

it('rejects a failure observation on a successful Result', () => {
  const input: Result<number> = { ok: true, value: 1 };
  expect(readApplicationDiscoveryWorkerReply({
    ...applicationDiscoveryWorkerReply(input, requestId), discoveryFailure: { stage: 'entrypoint-setup' },
  }, requestId)).toBeUndefined();
});

it('never invokes envelope/status/payload accessors, proxy hooks or inherited fields', () => {
  let reads = 0;
  const trap = () => { reads++; throw new Error('NEUTRAL_GETTER'); };
  const frame = applicationDiscoveryWorkerReply(failure(), requestId);
  const accessor = { ...frame }; Object.defineProperty(accessor, 'discoveryFailure', { enumerable: true, get: trap });
  const status = {}; Object.defineProperty(status, 'ok', { enumerable: true, get: trap });
  const payload = { ok: false }; Object.defineProperty(payload, 'error', { enumerable: true, get: trap });
  const nonEnumerable = { ok: false }; Object.defineProperty(nonEnumerable, 'error', { value: {}, enumerable: false });
  const proxy = new Proxy(frame, { getPrototypeOf: trap, ownKeys: trap });
  const inherited = Object.create(frame);
  for (const value of [accessor, proxy, inherited, { ...frame, result: status }, { ...frame, result: payload }, { ...frame, result: nonEnumerable }]) {
    expect(readApplicationDiscoveryWorkerReply(value, requestId)).toBeUndefined();
  }
  expect(reads).toBe(0);
});

it('does not let copied Results/decoded DTOs/error fields manufacture inheritance', () => {
  const issued = recordCompilerDiscoveryResultFailure(failure(), 'profile-plan');
  for (const source of [{ ...issued }, issuedCompilerDiscoveryResultFailure(issued), new Error('NEUTRAL_LOOKALIKE')]) {
    const target = new Error('NEUTRAL_TARGET');
    inheritLocalRuntimeCompilerDiscoveryFailure(target, [source]);
    expect(localRuntimeCompilerDiscoveryFailure(target)).toBeUndefined();
  }
});

it('preserves first observation and does not inspect target or source private errors', () => {
  let reads = 0;
  const first = recordCompilerDiscoveryResultFailure(failure(), 'entrypoint-exports');
  const later = recordCompilerDiscoveryResultFailure(failure(), 'profile-plan');
  const target = new AggregateError([], 'NEUTRAL_AGGREGATE');
  for (const key of ['errors', 'cause', 'message', 'code', 'diagnostic']) {
    Object.defineProperty(target, key, { get() { reads++; throw new Error('NEUTRAL_GETTER'); } });
  }
  inheritLocalRuntimeCompilerDiscoveryFailure(target, [first]);
  inheritLocalRuntimeCompilerDiscoveryFailure(target, [later]);
  expect(localRuntimeCompilerDiscoveryFailure(target)).toEqual({ stage: 'entrypoint-exports' });
  expect(reads).toBe(0);
});

it('bounds inheritance to sixteen actual operation identities and rejects proxy/accessor lists', () => {
  let reads = 0;
  const issued = recordCompilerDiscoveryResultFailure(failure(), 'entrypoint-setup');
  const values = Array.from({ length: 16 }, () => ({})); values.push(issued);
  const target = new Error('NEUTRAL_TARGET');
  inheritLocalRuntimeCompilerDiscoveryFailure(target, values);
  expect(localRuntimeCompilerDiscoveryFailure(target)).toBeUndefined();
  const accessor: unknown[] = []; Object.defineProperty(accessor, '0', { get() { reads++; throw new Error('NEUTRAL_GETTER'); } });
  const proxy = new Proxy([issued], { getOwnPropertyDescriptor() { reads++; throw new Error('NEUTRAL_PROXY'); } });
  for (const list of [accessor, proxy]) {
    inheritLocalRuntimeCompilerDiscoveryFailure(target, list);
    expect(localRuntimeCompilerDiscoveryFailure(target)).toBeUndefined();
  }
  const proxyTarget = new Proxy(new Error('NEUTRAL_PROXY_TARGET'), {});
  inheritLocalRuntimeCompilerDiscoveryFailure(proxyTarget, [issued]);
  expect(localRuntimeCompilerDiscoveryFailure(proxyTarget)).toBeUndefined();
  expect(reads).toBe(0);
});

it('rejects unpaired legacy frames and malformed producer identities', () => {
  expect(readApplicationDiscoveryWorkerReply(failure(), requestId)).toBeUndefined();
  expect(() => applicationDiscoveryWorkerReply(failure(), 'bad')).toThrow('APPLICATION_DISCOVERY_REPLY_INVALID');
});


it.each(['module-load', 'api-shape', 'transform-call'] as const)('keeps the correlated %s frontier across the actual paired Worker Result identity', phase => {
  const cause = new SyntaxError('NEUTRAL_PRIVATE_CAUSE');
  Object.defineProperties(cause, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { value: 'tsx:esbuild:fallback' },
    routeTransformFailure: { value: phase },
  });
  const source = recordCompilerDiscoveryResultFailure(failure(), 'entrypoint-evaluation', cause);
  const received = readApplicationDiscoveryWorkerReply(structuredClone(applicationDiscoveryWorkerReply(source, requestId)), requestId);
  const error = inheritLocalRuntimeCompilerDiscoveryFailure(new Error('NEUTRAL_WRAPPER'), [received]);
  expect(localRuntimeCompilerDiscoveryFailure(error)).toEqual({
    stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code',
    routeTransform: 'tsx:esbuild:fallback', routeTransformFailure: phase,
  });
});


it('accepts only request-bound fixed progress with no Result or private payload', () => {
  const frame = applicationDiscoveryWorkerProgress(requestId, 'evaluating');
  expect(readApplicationDiscoveryWorkerProgress(structuredClone(frame), requestId)).toBe('evaluating');
  for (const invalid of [
    { ...frame, requestId: 'b'.repeat(64) },
    { ...frame, step: 'NEUTRAL_PRIVATE_VALUE' },
    { ...frame, result: failure() },
  ]) expect(readApplicationDiscoveryWorkerProgress(invalid, requestId)).toBeUndefined();
  expect(readApplicationDiscoveryWorkerReply(frame, requestId)).toBeUndefined();
});

it.each([false, true])('receives progress before terminal discovery result (reply=%s)', async reply => {
  workerControl.reply = reply;
  workerControl.terminate.mockClear();
  const root = await mkdtemp(join(tmpdir(), 'archimancy-discovery-deadline-test-'));
  try {
    const result = await withDiscoveryTemporaryRoot(root, () =>
      discoverApplicationGraphInWorker('/neutral/application.ts', undefined, { timeoutMs: 20 }));
    expect(workerControl.terminate).toHaveBeenCalledOnce();
    expect(await readdir(root)).toEqual([]);
    if (reply) {
      expect(result).toEqual({ ok: true, value: {} });
      expect(issuedCompilerDiscoveryResultFailure(result)).toBeUndefined();
    } else {
      expect(result).toMatchObject({ ok: false, error: { message: 'Isolated application discovery exceeded 20ms.' } });
      const error = inheritLocalRuntimeCompilerDiscoveryFailure(new Error('NEUTRAL_ADMISSION_FAILURE'), [result]);
      expect(localRuntimeCompilerDiscoveryFailure(error)).toEqual({ stage: 'worker-timeout', workerStep: 'evaluating' });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


it('sends each observed step once from the worker before its final result', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  await import('../src/pipeline/application-discovery-worker.js');
  const messages = workerControl.postMessage.mock.calls.map(([message]) => message);
  expect(messages.slice(0, -1).map(message => readApplicationDiscoveryWorkerProgress(message, requestId)))
    .toEqual(['discovering', 'bundling', 'evaluating', 'after-evaluation', 'reply']);
  expect(readApplicationDiscoveryWorkerReply(messages.at(-1), requestId)).toEqual({ ok: true, value: {} });
});
