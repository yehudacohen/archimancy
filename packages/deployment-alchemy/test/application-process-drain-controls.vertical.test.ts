import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { waitForApplicationProcessGroupExit } from '../src/application-process-group-exit.js';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

// Extract only the actual private custody helpers. No ApplicationProcess provider,
// child process, listener, Alchemy resource or operating-system signal is created.
async function drain(processSurface: { readonly platform: string; kill(pid: number, signal: number | string): void },
  spawn: () => EventEmitter = () => { throw new Error('Unexpected mocked spawn'); }) {
  const path = new URL('../src/application-process-resource.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = new Set(['startProcess', 'assertProcessSourceArtifact', 'stopProcess', 'signalProcess', 'waitForExit', 'processExists', 'boundedProcessExists', 'isAbsentProcess']);
  const statements = parsed.statements.filter(statement => ts.isFunctionDeclaration(statement)
    && statement.name && names.has(statement.name.text));
  expect(statements).toHaveLength(names.size);
  // The VM owns a synthetic module URL; no authored module or private preload executes.
  const extracted = statements.map(statement => statement.getText(parsed)).join('\n').replaceAll('import.meta.url', 'moduleUrl');
  const executable = ts.transpileModule(extracted, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const runtime: {
    stop: (owned: { readonly pid: number; readonly exited: boolean; readonly closed: Promise<void> },
      current: () => Promise<void>, timeoutMs?: number) => Promise<void>;
    start: (props: { readonly executable: string; readonly args: readonly string[]; readonly cwd: string;
      readonly shutdownTimeoutMs: number }, env: Readonly<Record<string, string>>, current: () => Promise<void>) => Promise<{ stop(): Promise<void> }>;
  } = runInNewContext(`${executable}; ({ stop: stopProcess, start: startProcess })`, {
    performance, waitForApplicationProcessGroupExit, process: processSurface, spawn, Date, Error, Promise, setTimeout, URL, moduleUrl: 'file:///neutral/application-process-resource.ts',
  });
  return runtime;
}

afterEach(() => vi.useRealTimers());

it('honors a selected grace longer than the old five-second default before force-kill', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  let exitedAt = Infinity, killed = false;
  const signals: string[] = [];
  const child = Object.assign(new EventEmitter(), { pid: 42 });
  const { start } = await drain({ platform: 'darwin', kill(pid, signal) {
    expect(pid).toBe(-42);
    if (killed || Date.now() >= exitedAt) {
      child.emit('exit'); child.emit('close');
      throw Object.assign(new Error('absent'), { code: 'ESRCH' });
    }
    if (signal === 'SIGTERM') { signals.push(signal); exitedAt = Date.now() + 6000; }
    if (signal === 'SIGKILL') { signals.push(signal); killed = true; }
  } }, () => { Promise.resolve().then(() => child.emit('spawn')); return child; });
  const current = vi.fn(async () => {});
  const owned = await start({ executable: '/private/inert/node', args: [], cwd: '/private/inert', shutdownTimeoutMs: 15000 }, {}, current);
  const result = owned.stop();
  expect(owned.stop()).toBe(result);
  await vi.advanceTimersByTimeAsync(6100); await result;
  expect(signals).toEqual(['SIGTERM']);
  expect(killed).toBe(false);
  expect(current).toHaveBeenCalled();
});

it('forces a stuck owned group only at its finite selected deadline and rechecks authority', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  let present = true;
  const signals: { readonly signal: string; readonly time: number }[] = [];
  const { stop } = await drain({ platform: 'darwin', kill(_pid, signal) {
    if (!present) throw Object.assign(new Error('absent'), { code: 'ESRCH' });
    if (typeof signal === 'string') signals.push({ signal, time: Date.now() });
    if (signal === 'SIGKILL') present = false;
  } });
  const current = vi.fn(async () => {});
  const result = stop({ pid: 42, exited: true, closed: Promise.resolve() }, current, 3000);
  await vi.advanceTimersByTimeAsync(3100); await result;
  expect(signals).toEqual([{ signal: 'SIGTERM', time: 0 }, { signal: 'SIGKILL', time: 3000 }]);
  expect(present).toBe(false);
  expect(current).toHaveBeenCalled();
});

it('preserves a falsy authority loss and sends no later force-kill under stale custody', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const signals: string[] = [];
  const { stop } = await drain({ platform: 'darwin', kill(_pid, signal) {
    if (typeof signal === 'string') signals.push(signal);
  } });
  await expect(stop({ pid: 42, exited: false, closed: Promise.resolve() }, async () => {
    if (signals.length) throw false;
  }, 3000)).rejects.toBe(false);
  expect(signals).toEqual(['SIGTERM']);
});

it('joins the original child close after natural exit and exact owned group absence', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 42 });
  const signals: string[] = [];
  const { start } = await drain({ platform: 'darwin', kill(pid, signal) {
    expect(pid).toBe(-42);
    if (typeof signal === 'string') signals.push(signal);
    throw Object.assign(new Error('known original group absent'), { code: 'ESRCH' });
  } }, () => { Promise.resolve().then(() => child.emit('spawn')); return child; });
  const current = vi.fn(async () => {});
  const owned = await start({ executable: '/private/inert/node', args: [], cwd: '/private/inert', shutdownTimeoutMs: 500 }, {}, current);
  child.emit('exit', 0);
  let settled = false;
  const stopped = owned.stop();
  void stopped.then(() => { settled = true; });
  expect(owned.stop()).toBe(stopped);
  // Controlled child events model Node's distinct exit/close ordering. No
  // pipe, foreign process group, service or native signal is created.
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(settled).toBe(false);
  const beforeClose = current.mock.calls.length;
  child.emit('close', 0);
  await stopped;
  expect(current.mock.calls.length).toBeGreaterThan(beforeClose);
  expect(settled).toBe(true);
  expect(signals).toEqual([]);
});

it('preserves final falsy currentness loss after joining an already absent original child', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 42 });
  let closed = false;
  const signals: string[] = [];
  const { start } = await drain({ platform: 'darwin', kill(pid, signal) {
    expect(pid).toBe(-42);
    if (typeof signal === 'string') signals.push(signal);
    throw Object.assign(new Error('known original group absent'), { code: 'ESRCH' });
  } }, () => { Promise.resolve().then(() => child.emit('spawn')); return child; });
  const current = async () => { if (closed) throw 0; };
  const owned = await start({ executable: '/private/inert/node', args: [], cwd: '/private/inert', shutdownTimeoutMs: 500 }, {}, current);
  child.emit('exit', 0);
  const stopped = owned.stop();
  const failure = expect(stopped).rejects.toBe(0);
  await new Promise<void>(resolve => setImmediate(resolve));
  closed = true;
  child.emit('close', 0);
  await failure;
  expect(owned.stop()).toBe(stopped);
  expect(signals).toEqual([]);
});


// typecast: closed inert syscall cases; real OS ownership is not asserted by this VM fixture.
it.each(['group-probe', 'signal-send'] as const)('preserves a denied exact-group %s observation without broadening cleanup', async check => {
  const denied = Object.assign(new Error('inert-permission-denied'), { code: 'EPERM' });
  const signals: Array<number | string> = [];
  const { stop } = await drain({ platform: 'darwin', kill(pid, signal) {
    expect(pid).toBe(-42); signals.push(signal);
    if (check === 'group-probe' || signal === 'SIGTERM') throw denied;
  } });
  const failure = await stop({ pid: 42, exited: false, closed: Promise.resolve() }, async () => {}).then(() => undefined, (error: unknown) => error);
  if (check === 'group-probe') {
    // A denied probe is retried within the bounded grace, then reported as
    // unavailable custody with the exact denial as its cause.
    expect(failure).toMatchObject({ code: 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE', cause: denied, applicationProcessRetirementCheck: 'group-probe' });
    expect(signals.length).toBeGreaterThan(1);
    expect(signals.every(signal => signal === 0)).toBe(true);
  } else {
    expect(failure).toBe(denied);
    expect(Object.getOwnPropertyDescriptor(denied, 'applicationProcessRetirementCheck')?.value).toBe(check);
    expect(signals).toEqual([0, 0, 'SIGTERM']);
  }
  // Inert syscall classification only; no real OS ownership/permission proof.
});
