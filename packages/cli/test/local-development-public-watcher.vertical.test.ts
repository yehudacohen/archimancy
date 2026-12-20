import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ watch: vi.fn() }));
vi.mock('chokidar', () => ({ watch: seam.watch }));
import { type LocalDevelopmentWatcherOptions, startLocalDevelopmentWatcher } from '../src/cli.js';
import { startLocalDevelopmentWatcher as commandWatcher } from '../src/local-development-command.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

it('publishes the same maintained detector without opening a watcher during import', () => {
  expect(startLocalDevelopmentWatcher).toBe(commandWatcher);
  expect(seam.watch).not.toHaveBeenCalled();
  const abort = new AbortController(); abort.abort();
  expect(() => startLocalDevelopmentWatcher({ projectRoot:'/neutral/project', applicationEntrypoint:'/neutral/project/src/app.ts',
    outDir:'/neutral/project/.archimancy/output', signal:abort.signal, async rebuild(){}, onError(){} }))
    .toThrow('LOCAL_DEVELOPMENT_WATCHER_RETIRED');
  expect(seam.watch).not.toHaveBeenCalled();
});

it('lets the existing API owner supply automatic updates and keeps accepted update ownership outside detector close', async () => {
  vi.useFakeTimers(); vi.stubEnv('CHOKIDAR_USEPOLLING',undefined); vi.stubEnv('CHOKIDAR_INTERVAL',undefined);
  const events=new EventEmitter(),close=vi.fn(async()=>{});
  seam.watch.mockReturnValue(Object.assign(events,{close}));
  const abort=new AbortController();let release=()=>{};
  const accepted=new Promise<void>(resolve=>{release=resolve;});
  const update=vi.fn(async(_changes:readonly string[])=>accepted),onError=vi.fn();
  const options={projectRoot:'/neutral/project',applicationEntrypoint:'/neutral/project/src/app.ts',
    outDir:'/neutral/project/.archimancy/output',signal:abort.signal,rebuild:update,onError} satisfies LocalDevelopmentWatcherOptions;
  const watcher=startLocalDevelopmentWatcher(options);
  try {
    events.emit('change',options.applicationEntrypoint);await vi.advanceTimersByTimeAsync(100);
    expect(update).toHaveBeenCalledExactlyOnceWith([options.applicationEntrypoint]);
    events.emit('change','/neutral/project/src/queued.ts');abort.abort();
    await watcher.close();expect(close).toHaveBeenCalledOnce();
    release();await vi.runAllTimersAsync();expect(update).toHaveBeenCalledOnce();expect(onError).not.toHaveBeenCalled();
  } finally {release();await watcher.close();}
});
