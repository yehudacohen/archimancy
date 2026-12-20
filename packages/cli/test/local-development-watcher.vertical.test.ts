// Inert event transport and fake clock. No filesystem watcher/socket, compiler,
// process, provider or API lifetime is created by these dispatch-policy tests.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ watch: vi.fn() }));
vi.mock('chokidar', () => ({ watch: seam.watch }));
import { startLocalDevelopmentWatcher } from '../src/local-development-command.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('CHOKIDAR_USEPOLLING', undefined); vi.stubEnv('CHOKIDAR_INTERVAL', undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

function fixture() {
  const events = new EventEmitter(), rawClose = vi.fn(async () => {});
  const transport = Object.assign(events, { close: rawClose }); seam.watch.mockReturnValue(transport);
  const abort = new AbortController(), rebuild = vi.fn(async (_changes: readonly string[]) => {}), onError = vi.fn();
  const options = { projectRoot: '/neutral/project', applicationEntrypoint: '/neutral/project/src/app.ts',
    outDir: '/neutral/project/.archimancy/build', signal: abort.signal, rebuild, onError };
  return { events, rawClose, abort, rebuild, onError, options, open: () => startLocalDevelopmentWatcher(options) };
}

it('uses bounded polling by default while preserving authored roots and output/dependency exclusions', async () => {
  const f = fixture(), watcher = f.open();
  try {
    expect(seam.watch.mock.calls[0]?.[0]).toEqual([
      '/neutral/project/src/app.ts', '/neutral/project/src', '/neutral/project/package.json',
    ]);
    const options = seam.watch.mock.calls[0]?.[1];
    expect(options).toMatchObject({ usePolling: true, interval: 250, binaryInterval: 250,
      ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 75, pollInterval: 20 } });
    for (const path of ['/neutral/project/.archimancy/build', '/neutral/project/.archimancy/build/runtime.mjs',
      '/neutral/project/.git/index', '/neutral/project/node_modules/dependency/index.js', '/outside/file.ts']) {
      expect(options.ignored(path)).toBe(true);
    }
    expect(options.ignored('/neutral/project/src/app.ts')).toBe(false);
    expect(options.ignored('/neutral/project/..draft/app.ts')).toBe(false);
    expect(options.ignored('/neutral/project/src/..draft/app.ts')).toBe(false);
    expect(options.ignored('/neutral/project/.archimancy/build/..cache/generated.js')).toBe(true);
    expect(options.ignored('/neutral/project-neighbor/src/app.ts')).toBe(true);
  } finally { await watcher.close(); }
});

it.each([
  ['CHOKIDAR_USEPOLLING', 'false'], ['CHOKIDAR_USEPOLLING', '0'], ['CHOKIDAR_USEPOLLING', ''],
  ['CHOKIDAR_INTERVAL', '24'], ['CHOKIDAR_INTERVAL', '1001'], ['CHOKIDAR_INTERVAL', '250junk'],
  ['CHOKIDAR_INTERVAL', '1e3'], ['CHOKIDAR_INTERVAL', 'Infinity'],
])('refuses incompatible %s=%s before opening a watch handle', (key, value) => {
  vi.stubEnv(key, value); const f = fixture();
  expect(f.open).toThrow('LOCAL_DEVELOPMENT_WATCH_POLICY_UNSUPPORTED');
  expect(seam.watch).not.toHaveBeenCalled(); expect(f.rebuild).not.toHaveBeenCalled();
});

it.each(['25', '1000', '0250'])('honours a bounded decimal polling override %s', async interval => {
  vi.stubEnv('CHOKIDAR_USEPOLLING', 'TRUE'); vi.stubEnv('CHOKIDAR_INTERVAL', interval);
  const f = fixture(), watcher = f.open();
  try { expect(seam.watch.mock.calls[0]?.[1]).toMatchObject({ usePolling: true, interval: Number(interval) }); }
  finally { await watcher.close(); }
});

it('coalesces and serializes edits without dropping paths received during a held rebuild', async () => {
  const f = fixture(); let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  f.rebuild.mockImplementationOnce(async () => { await held; });
  const watcher = f.open();
  try {
    f.events.emit('change', '/neutral/project/src/b.ts'); f.events.emit('add', '/neutral/project/src/a.ts');
    f.events.emit('change', '/neutral/project/src/a.ts'); await vi.advanceTimersByTimeAsync(100);
    expect(f.rebuild).toHaveBeenNthCalledWith(1, ['/neutral/project/src/a.ts', '/neutral/project/src/b.ts']);
    f.events.emit('unlink', '/neutral/project/src/c.ts'); await vi.advanceTimersByTimeAsync(100);
    expect(f.rebuild).toHaveBeenCalledOnce();
    release(); await vi.runAllTimersAsync();
    expect(f.rebuild).toHaveBeenNthCalledWith(2, ['/neutral/project/src/c.ts']);
  } finally { release(); await watcher.close(); }
});

it('drains a later authored save after a held rebuild fails without retrying the failed batch', async () => {
  const f = fixture(), failure = new Error('NEUTRAL_UPDATE_FAILED');
  let reject = (_cause: Error) => {};
  const held = new Promise<void>((_resolve, rejectHeld) => { reject = rejectHeld; });
  f.rebuild.mockImplementationOnce(async () => { await held; });
  const watcher = f.open();
  try {
    f.events.emit('change', '/neutral/project/src/first.ts');
    await vi.advanceTimersByTimeAsync(100);
    f.events.emit('change', '/neutral/project/src/later.ts');
    f.events.emit('change', '/neutral/project/src/later.ts');
    await vi.advanceTimersByTimeAsync(100);
    expect(f.rebuild).toHaveBeenCalledOnce();
    reject(failure); await vi.runAllTimersAsync();
    expect(f.onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(f.rebuild.mock.calls).toEqual([
      [['/neutral/project/src/first.ts']],
      [['/neutral/project/src/later.ts']],
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.rebuild).toHaveBeenCalledTimes(2);
  } finally { await watcher.close(); }
});

it('lets the error owner retire queued saves before another rebuild is dispatched', async () => {
  const f = fixture(), failure = new Error('NEUTRAL_UPDATE_FAILED');
  let reject = (_cause: Error) => {};
  const held = new Promise<void>((_resolve, rejectHeld) => { reject = rejectHeld; });
  f.rebuild.mockImplementationOnce(async () => { await held; });
  const watcher = f.open();
  f.onError.mockImplementation(() => { void watcher.close(); });
  try {
    f.events.emit('change', '/neutral/project/src/first.ts');
    await vi.advanceTimersByTimeAsync(100);
    f.events.emit('change', '/neutral/project/src/later.ts');
    await vi.advanceTimersByTimeAsync(100);
    reject(failure); await vi.runAllTimersAsync(); await watcher.close();
    expect(f.onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(f.rebuild).toHaveBeenCalledOnce();
    expect(f.rawClose).toHaveBeenCalledOnce();
  } finally { await watcher.close(); }
});

it('suppresses a rejected in-flight update notification after owner abort', async () => {
  const f = fixture();
  let reject = (_cause: Error) => {};
  const held = new Promise<void>((_resolve, rejectHeld) => { reject = rejectHeld; });
  f.rebuild.mockImplementationOnce(async () => { await held; });
  const watcher = f.open();
  try {
    f.events.emit('change', '/neutral/project/src/first.ts');
    await vi.advanceTimersByTimeAsync(100);
    f.events.emit('change', '/neutral/project/src/later.ts');
    f.abort.abort(); await watcher.close();
    reject(new Error('NEUTRAL_LATE_UPDATE_FAILED')); await vi.runAllTimersAsync();
    expect(f.onError).not.toHaveBeenCalled();
    expect(f.rebuild).toHaveBeenCalledOnce();
  } finally { await watcher.close(); }
});

it('retires queued and late dispatch on explicit close and joins the same transport close once', async () => {
  const f = fixture(), watcher = f.open(); f.events.emit('change', f.options.applicationEntrypoint);
  const closing = watcher.close(); expect(watcher.close()).toBe(closing); await closing;
  f.events.emit('change', '/neutral/project/src/late.ts'); f.events.emit('error', new Error('LATE_WATCH_ERROR'));
  await vi.runAllTimersAsync();
  expect(f.rebuild).not.toHaveBeenCalled(); expect(f.onError).not.toHaveBeenCalled();
  expect(f.rawClose).toHaveBeenCalledOnce();
});

it('abort retires detection without waiting for an already accepted API-owned rebuild', async () => {
  const f = fixture(); let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  f.rebuild.mockImplementationOnce(async () => { await held; });
  const watcher = f.open();
  try {
    f.events.emit('change', f.options.applicationEntrypoint); await vi.advanceTimersByTimeAsync(100);
    f.events.emit('change', '/neutral/project/src/pending.ts'); f.abort.abort();
    await watcher.close(); expect(f.rawClose).toHaveBeenCalledOnce();
    release(); await vi.runAllTimersAsync(); expect(f.rebuild).toHaveBeenCalledOnce();
  } finally { release(); await watcher.close(); }
});

it('keeps transport-close failure visible to the owner after the abort notification', async () => {
  const f = fixture(), failure = new Error('NEUTRAL_WATCH_CLOSE_FAILURE');
  f.rawClose.mockRejectedValue(failure); const watcher = f.open(); f.abort.abort();
  await expect(watcher.close()).rejects.toBe(failure); await expect(watcher.close()).rejects.toBe(failure);
  expect(f.rawClose).toHaveBeenCalledOnce();
});

it('refuses an already-aborted owner before selecting detection', () => {
  const f = fixture(); f.abort.abort(); expect(f.open).toThrow('LOCAL_DEVELOPMENT_WATCHER_RETIRED');
  expect(seam.watch).not.toHaveBeenCalled();
});

it('ignores only the reserved unique compiler discovery directory components',async()=>{
 const f=fixture(),watcher=f.open();
 try{
  const options=seam.watch.mock.calls[0]?.[1];
  for(const path of ['/neutral/project/src/.archimancy-tmp-discovery-Ab12Cd','/neutral/project/src/nested/.archimancy-tmp-discovery-123xyz/entrypoint.mjs'])expect(options.ignored(path)).toBe(true);
  for(const path of ['/neutral/project/src/app.ts','/neutral/project/src/.archimancy-tmp-discovery-authored/app.ts','/neutral/project/src/.archimancy-tmp-discovery-Ab12Cd.ts'])expect(options.ignored(path)).toBe(false);
 }finally{await watcher.close();}
});
