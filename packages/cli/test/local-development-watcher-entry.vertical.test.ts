import { expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ watch: vi.fn() }));
vi.mock('chokidar', () => ({ watch: seam.watch }));
// A regression routing the detector-only entry through the command dispatcher
// must fail during import, before the checks below can pass.
vi.mock('../src/cli-implementation.js', () => { throw new Error('NEUTRAL_COMMAND_DISPATCH_LOADED'); });
import { type LocalDevelopmentWatcherOptions, startLocalDevelopmentWatcher } from '@archimancy/cli/local-development-watcher';
import { startLocalDevelopmentWatcher as maintainedWatcher } from '../src/local-development-watcher.js';

it('imports the exact maintained detector without evaluating command routing or opening a watcher', () => {
  expect(startLocalDevelopmentWatcher).toBe(maintainedWatcher);
  expect(seam.watch).not.toHaveBeenCalled();
  const cancellation = new AbortController(); cancellation.abort();
  const options = { projectRoot: '/neutral/project', applicationEntrypoint: '/neutral/project/src/app.ts',
    outDir: '/neutral/project/.archimancy/output', signal: cancellation.signal, async rebuild() {}, onError() {} } satisfies LocalDevelopmentWatcherOptions;
  expect(() => startLocalDevelopmentWatcher(options)).toThrow('LOCAL_DEVELOPMENT_WATCHER_RETIRED');
  expect(seam.watch).not.toHaveBeenCalled();
});
