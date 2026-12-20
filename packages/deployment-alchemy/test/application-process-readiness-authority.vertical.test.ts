import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { isNativeError } from 'node:util/types';
import ts from 'typescript';

import { expect, it, vi } from 'vitest';
import { registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation } from '../src/application-failure-diagnostics.js';
import { isRecoverableLocalApplicationFailure } from '../../server/src/local-application-recovery.js';

/** Globals the sliced provider functions read from the Node realm. */
const slicedSourceGlobals = { process, URL, isNativeError, performance };

it.each([false, undefined, 0, new Error('one-shot authority lost')])('preserves a nested one-shot readiness fence failure %s', async cause => {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = new Set(['waitForReady', 'applicationProcessReadiness', 'darwinLoopbackReadinessSelfConnect', 'applicationProcessReadinessUnavailable']);
  const statements = parsed.statements.filter(statement => ts.isFunctionDeclaration(statement)
    && statement.name && names.has(statement.name.text));
  expect(statements).toHaveLength(names.size);
  const executable = ts.transpileModule(statements.map(statement => statement.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let checks = 0, fetches = 0;
  const current = async () => { if (++checks === 3) throw cause; };
  const wait: (owned: { readonly exited: boolean; readonly closed: Promise<void> },
    props: { readonly startupTimeoutMs: number; readonly healthUrl: string },
    values: Readonly<Record<string, string>>, current: () => Promise<void>, diagnostic: { workloadId: string; privateMessage: (value: string) => string }) => Promise<void> = runInNewContext(
      `${executable}; waitForReady`, { ...slicedSourceGlobals, exports: {}, Date, Error, Promise, setTimeout, AbortSignal,
        fetch: async () => { fetches++; return { ok: true, body: { cancel: async () => {} } }; } });
  await expect(wait({ exited: false, closed: new Promise(() => {}) },
    { startupTimeoutMs: 100, healthUrl: 'http://127.0.0.1:1/health' }, {}, current, { workloadId: 'neutral', privateMessage: value => value })).rejects.toBe(cause);
  expect(checks).toBe(3);
  expect(fetches).toBe(1);
});


it.each([undefined, false, 0])('reports an unavailable HTTP transport as unready while preserving a later fence failure %s', async authorityFailure => {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const statements = parsed.statements.filter(value => ts.isFunctionDeclaration(value)
    && ['applicationProcessReadiness', 'darwinLoopbackReadinessSelfConnect', 'applicationProcessReadinessUnavailable'].includes(value.name?.text ?? ''));
  expect(statements).toHaveLength(3);
  const executable = ts.transpileModule(statements.map(statement => statement.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const check: (props: { healthUrl: string }, values: Readonly<Record<string, string>>, deadline: number,
    current: () => Promise<void>, fetcher: () => Promise<never>) => Promise<boolean> = runInNewContext(
      `${executable}; applicationProcessReadiness`, { ...slicedSourceGlobals, exports: {}, Date, Error, Promise, AbortSignal });
  const fetcher = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }) }); };
  expect(await check({ healthUrl: 'http://127.0.0.1:1/ready' }, {}, Date.now() + 1000, async () => {}, fetcher)).toBe(false);
  let checks = 0;
  await expect(check({ healthUrl: 'http://127.0.0.1:1/ready' }, {}, Date.now() + 1000,
    async () => { if (++checks === 2) throw authorityFailure; }, fetcher)).rejects.toBe(authorityFailure);
  expect(checks).toBe(2);
});

async function readinessHarness(fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  current: () => Promise<void> = async () => {}) {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8'), parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const statements = parsed.statements.filter(value => ts.isFunctionDeclaration(value)
    && ['waitForReady', 'applicationProcessReadiness', 'darwinLoopbackReadinessSelfConnect', 'applicationProcessReadinessUnavailable', 'observeStartupReadinessBody', 'attachStartupFrame', 'refreshStartupObservation'].includes(value.name?.text ?? ''));
  expect(statements).toHaveLength(7);
  const executable = ts.transpileModule(statements.map(value => value.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const run = runInNewContext(`${executable}; ({ check: applicationProcessReadiness, wait: waitForReady })`, {
    ...slicedSourceGlobals, exports: {}, Date, Error, Promise, Buffer, AbortSignal, setTimeout, fetch: fetcher, registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation,
  });
  const props = { healthUrl: 'http://127.0.0.1:1/ready', startupTimeoutMs: 100 };
  return { check: () => run.check(props, {}, Date.now() + 1000, current, fetcher),
    wait: () => run.wait({ exited: false, closed: new Promise(() => {}) }, props, {}, current,
      { workloadId: 'neutral', privateMessage: (value: string) => value }) };
}

it.each([undefined, false, 0, new TypeError('fetch failed'), { code: 'ECONNREFUSED' }])
  ('preserves unknown/falsy fetch failure in readiness and startup %s', async cause => {
    const h = await readinessHarness(async () => { throw cause; });
    await expect(h.check()).rejects.toBe(cause);
    await expect(h.wait()).rejects.toBe(cause);
  });

it.each([undefined, false, 0, new Error('unknown body retirement')])
  ('preserves unknown/falsy probe body failure %s', async cause => {
    const h = await readinessHarness(async () => {
      const response = new Response('probe');
      if (!response.body) throw new Error('Missing controlled probe stream');
      Object.defineProperty(response.body, 'cancel', { value: async () => { throw cause; } });
      return response;
    });
    await expect(h.check()).rejects.toBe(cause);
  });

it('marks a known socket closure during probe body retirement unready only after the currentness fence', async () => {
  const current = vi.fn(async () => {});
  const h = await readinessHarness(async () => {
    const response = new Response('probe');
    if (!response.body) throw new Error('Missing controlled probe stream');
    Object.defineProperty(response.body, 'cancel', { value: async () => {
      throw Object.assign(new Error('owned socket closed'), { code: 'UND_ERR_SOCKET' });
    } });
    return response;
  }, current);
  await expect(h.check()).resolves.toBe(false);
  expect(current).toHaveBeenCalledTimes(2);
});

it('treats only the probe-owned timeout reason as an unavailable transport', async () => {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const text = await readFile(path, 'utf8'), parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(value => ts.isFunctionDeclaration(value)
    && value.name?.text === 'applicationProcessReadinessUnavailable');
  if (!declaration) throw new Error('Missing owning timeout classifier');
  const executable = ts.transpileModule(declaration.getText(parsed), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const unavailable = runInNewContext(`${executable}; applicationProcessReadinessUnavailable`, { ...slicedSourceGlobals, exports: {}, Error });
  const controller = new AbortController(), reason = new Error('probe-owned timeout');
  controller.abort(reason);
  expect(unavailable(reason, controller.signal)).toBe(true);
  expect(unavailable(new Error('unrelated failure'), controller.signal)).toBe(false);
  expect(unavailable(false, controller.signal)).toBe(false);
});

it('passes a refused HTTP probe through the actual root checkReady and existing recovery classifier', async () => {
  const refused = async () => { throw new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }),
  }); };
  const h = await readinessHarness(refused);
  const path = new URL('../src/local-postgres-fenced-execution.ts', import.meta.url).pathname;
  const text = await readFile(path, 'utf8'), parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const bodies: ts.Block[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && node.body && ts.isIdentifier(node.name) && node.name.text === 'checkReady') bodies.push(node.body);
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'checkReady'
      && ts.isArrowFunction(node.initializer) && ts.isCallExpression(node.initializer.body)) {
      const callback = node.initializer.body.arguments[0];
      if (callback && ts.isArrowFunction(callback) && ts.isBlock(callback.body)) bodies.push(callback.body);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed); expect(bodies).toHaveLength(1);
  const body = bodies[0]; if (!body) throw new Error('Missing source root readiness body');
  const executable = ts.transpileModule(`async function checkReady() ${body.getText(parsed)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const noop = async () => {};
  const check = runInNewContext(`${executable}; checkReady`, { ...slicedSourceGlobals, Error, Date,
    observeRecovery: noop, observeCheck: noop, checkNative: noop, checkManaged: noop, checkObjects: noop, checkRivets: noop, checkWorkflows: noop,
    authorityDirectory: undefined, assertCurrent: noop, assertCanExecute: noop,
    currentWorkloads: { processes: [{ props: { healthUrl: 'http://127.0.0.1:1/ready' } }] },
    environment: { resolve: async () => ({}) }, confirmProcessReady: h.check, fetch: refused,
    observedRecovery: undefined, executionSignal: new AbortController().signal,
  });
  const cause = await check().then(() => undefined, (value: unknown) => value);
  expect(cause).toBeInstanceOf(Error);
  expect(cause.message).toBe('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
  expect(isRecoverableLocalApplicationFailure(cause)).toBe(true);
});


it('accepts a successful primary response through intact startup fences', async () => {
  const current = vi.fn(async () => {});
  const fetcher = vi.fn(async () => new Response('ready', { status: 200 }));
  const h = await readinessHarness(fetcher, current);
  await expect(h.wait()).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(current).toHaveBeenCalledTimes(4);
});

it.each([undefined, false, 0, new Error('neutral primary read failure')])
  ('keeps the exact primary body read failure when body retirement also fails %s', async primary => {
    const h = await readinessHarness(async () => {
      const response = new Response('health', { status: 503, headers: { 'content-type': 'application/json' } });
      if (!response.body) throw new Error('Missing controlled health body');
      Object.defineProperty(response.body, 'getReader', { value: () => ({
        read: async () => { throw primary; },
        cancel: async () => { throw new Error('neutral secondary retirement failure'); },
        releaseLock: () => {},
      }) });
      return response;
    });
    await expect(h.wait()).rejects.toBe(primary);
  });


it('preserves an initial authority rejection even when its prototype inspection throws', async () => {
  const cause = new Proxy({}, { getPrototypeOf() { throw new Error('neutral observation failure'); } });
  const fetcher = vi.fn(async () => new Response('ready', { status: 200 }));
  const h = await readinessHarness(fetcher, async () => { throw cause; });
  await expect(h.wait()).rejects.toBe(cause);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each(['silent', 'output', 'reported', 'first-cycle'])('always retains a truthful phase and exact deadline without guessing load or extending readiness (%s)', async mode => {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8'), parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = ['waitForReady', 'applicationProcessReadiness', 'darwinLoopbackReadinessSelfConnect', 'applicationProcessReadinessUnavailable', 'observeStartupReadinessBody', 'refreshStartupObservation'];
  const statements = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text));
  expect(statements).toHaveLength(names.length);
  const executable = ts.transpileModule(statements.map(node => node.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let now = 1000;
  const wait = runInNewContext(executable + '; waitForReady', { ...slicedSourceGlobals, exports: {}, registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation, Error, TypeError, Date: { now: () => now }, Buffer, AbortSignal,
    setTimeout: (callback: () => void) => { callback(); return 0; },
    fetch: async () => {
      now = 1101;
      if (mode === 'first-cycle') return Response.json({ ready: false, lastSuccessfulCycleAt: 0 }, { status: 503 });
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }) });
    },
  });
  let failure: unknown;
  const diagnostic = { workloadId: 'neutral-clock', privateMessage: (text: string) => text, spawnedAt: 900,
    ...(mode === 'output' ? { firstStdoutAt: 950 } : {}),
    ...(mode === 'reported' ? { startupPhase: 'private-constructor-pending', startupPhaseAt: 950 } : {}) };
  try {
    await wait({ exited: false, closed: new Promise(() => {}), pid: 123, child: { exitCode: null, signalCode: null } },
      { startupTimeoutMs: 100, healthUrl: 'http://127.0.0.1:1/ready' }, {}, async () => {}, diagnostic);
  } catch (cause) { failure = cause; }
  expect(failure).toMatchObject({ code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', workloadId: 'neutral-clock', pid: 123,
    readinessStartedAtUnixMs: 1000, readinessDeadlineAtUnixMs: 1100, readinessElapsedMs: 101, startupTimeoutMs: 100,
    exitCode: null, signal: null, startupPhase: mode === 'silent' ? 'child-spawned' : mode === 'output' ? 'child-output-observed'
      : mode === 'reported' ? 'private-constructor-pending' : 'health-probe-responded' });
  if (mode === 'first-cycle') expect(failure).toMatchObject({ readiness: { classification: 'first-cycle-pending', ready: false } });
});

it('keeps a later bearer 401 paired with its check when the next primary attempt has no response', async () => {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8'), parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = ['waitForReady', 'applicationProcessReadiness', 'darwinLoopbackReadinessSelfConnect', 'applicationProcessReadinessUnavailable', 'observeStartupReadinessBody', 'refreshStartupObservation'];
  const statements = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text));
  expect(statements).toHaveLength(names.length);
  const executable = ts.transpileModule(statements.map(node => node.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let now = 1000, calls = 0;
  const token = 'neutral-private-bearer';
  const primary = 'http://127.0.0.1:41001/healthz', additional = 'http://127.0.0.1:41002/readyz';
  const wait = runInNewContext(executable + '; waitForReady', { ...slicedSourceGlobals, exports: {}, registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation, Error, TypeError, Buffer, AbortSignal, Date: { now: () => now },
    setTimeout: (callback: () => void) => { callback(); return 0; },
    fetch: async (url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) { expect(url).toBe(primary); now = 1020; return new Response('', { status: 200 }); }
      if (calls === 2) { expect(url).toBe(additional); expect(init?.headers).toEqual({ authorization: 'Bearer ' + token }); now = 1040; return new Response('', { status: 401 }); }
      expect(url).toBe(primary); now = 1101;
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }) });
    },
  });
  let failure: unknown;
  try {
    await wait({ exited: false, closed: new Promise(() => {}), pid: 321, child: { exitCode: null, signalCode: null } },
      { startupTimeoutMs: 100, healthUrl: primary, readinessChecks: [{ url: additional, bearerEnvironmentName: 'TOKEN', tokenFormat: 'literal' }] },
      { TOKEN: token }, async () => {}, { workloadId: 'neutral-two-probes', privateMessage: (text: string) => text });
  } catch (cause) { failure = cause; }
  expect(calls).toBe(3);
  expect(failure).toMatchObject({ code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', pid: 321, lastProbeOutcome: 'no-response', reason: 'probe-unavailable',
    lastReadinessCheckIndex: 0, lastReadinessCheckKind: 'primary', lastReadinessCheckUsesBearer: false,
    lastHttpStatus: 401, lastHttpStatusCheckIndex: 1, lastHttpStatusCheckKind: 'additional', lastHttpStatusCheckUsesBearer: true });
  if (!failure || typeof failure !== 'object') throw new Error('Missing owning diagnostic');
  expect(Object.getOwnPropertyDescriptor(failure, 'privateReadinessCheckUrl')).toMatchObject({ value: primary, enumerable: false });
  expect(Object.getOwnPropertyDescriptor(failure, 'privateLastHttpStatusCheckUrl')).toMatchObject({ value: additional, enumerable: false });
  expect(JSON.stringify(failure)).not.toContain(primary); expect(JSON.stringify(failure)).not.toContain(additional);
  expect(JSON.stringify(failure)).not.toContain(token);
});
