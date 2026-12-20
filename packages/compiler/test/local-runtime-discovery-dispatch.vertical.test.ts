// Controlled SOURCE dispatch regression only. The scratch proof is a deferred
// inert seam, NOT a genuine root/custody proof. spawn always throws before an OS
// child can exist. No filesystem fixture, emitted entry, SDK/API or provider.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  runIsolatedLocalRuntimeCompiler, startOwnedLocalDevQueryCompiler,
  snapshotLocalRuntimeCompilerEmissionDescriptor,
} from '../src/pipeline/local-runtime-compiler-process.js';

const control = vi.hoisted(() => ({
  calls: 0, blockAt: 1, entered: (): void => {}, gate: Promise.resolve(),
  spawn: vi.fn((): never => { throw new Error('NEUTRAL_SPAWN_REACHED'); }),
  descriptor: Object.freeze({
    kind: 'archimancy.privateRuntimeDiscoveryRoot/v3',
    privateRoot: '/private/tmp/neutral-never-opened-dispatch-owner',
    directory: '/private/tmp/neutral-never-opened-dispatch-owner/runtime/inert-data-only',
    privateRootIdentity: { device: 1, inode: 1, mode: 0o40700, uid: 501, gid: 20 },
    runtimeRootIdentity: { device: 1, inode: 2, mode: 0o40700, uid: 501, gid: 20 },
    directoryIdentity: { device: 1, inode: 3, mode: 0o40700, uid: 501, gid: 20 },
    inventory: { maximumEntries: 32, maximumBytes: 1024, maximumDepth: 1 },
  }),
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: control.spawn,
}));
vi.mock('../src/pipeline/local-runtime-discovery-root.js', () => ({
  // The real codec/root grant is tested separately. Only the actual callers'
  // cancellation/deadline behavior after a deliberately yielding proof is under
  // test here; these DATA values must never reach a real dispatch.
  snapshotRuntimeDiscoveryRoot: () => control.descriptor,
  assertOriginalInputRuntimeDiscoveryRoot: async () => {
    control.calls++;
    if (control.calls === control.blockAt) { control.entered(); await control.gate; }
  },
}));

function input() {
  return snapshotLocalRuntimeCompilerEmissionDescriptor({
    entrypoint: '/private/tmp/neutral-dispatch-source.ts', compositionName: 'neutral',
    profile: 'Local', outDir: '/private/tmp/neutral-never-opened-dispatch-out',
    sourceBundleDigest: `sha256:${'a'.repeat(64)}`,
    graphDigest: `sha256:${'b'.repeat(64)}`,
    sourcePlanDigest: `sha256:${'c'.repeat(64)}`,
    requirementsDigest: `sha256:${'d'.repeat(64)}`,
    expectedRuntimeSourceIdentity: `sha256:${'e'.repeat(64)}`,
    retainedOutputBudgetBytes: 1024, configurationEnvironment: {},
    privateConfiguration: [], privateCredentialMetadata: [],
    captureRuntimeFootprint: true, discoveryRoot: control.descriptor,
  });
}
const policy = { heapMiB: 64, timeoutMs: 1000, maximumGroupRssMiB: 128 };
type Route = 'cold' | 'warm';
type Loss = 'cancelled' | 'expired';
const routes: readonly Route[] = ['cold', 'warm'];
const losses: readonly Loss[] = ['cancelled', 'expired'];
const locations = [1, 2];
function dispatch(route: Route, signal: AbortSignal) {
  const value = input();
  return route === 'cold'
    ? runIsolatedLocalRuntimeCompiler(value, policy, undefined, signal)
    : startOwnedLocalDevQueryCompiler(policy, signal, '/private/tmp', value);
}
beforeEach(() => {
  control.calls = 0; control.blockAt = 1;
  control.entered = () => {}; control.gate = Promise.resolve();
  control.spawn.mockClear();
});
afterEach(() => { vi.restoreAllMocks(); });

for (const route of routes) for (const location of locations) for (const loss of losses) {
  it(`${route} proof ${location} cannot dispatch after ${loss}`, async () => {
    let enter: () => void = () => {}, release: () => void = () => {}, now = 0;
    const started = new Promise<void>(resolve => { enter = resolve; });
    const resumed = new Promise<void>(resolve => { release = resolve; });
    control.blockAt = location; control.entered = enter; control.gate = resumed;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const abort = new AbortController();
    const pending = dispatch(route, abort.signal);
    const rejected = expect(pending).rejects.toThrow(loss === 'cancelled'
      ? 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' : 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
    try {
      await started;
      expect(control.calls).toBe(location);
      if (loss === 'cancelled') abort.abort(); else now = 1001;
      release(); await rejected;
      expect(control.spawn).not.toHaveBeenCalled();
    } finally { release(); await pending.catch(() => {}); }
  });
}
for (const route of routes) it(`${route} pre-aborted owner performs no scratch proof or dispatch`, async () => {
  const abort = new AbortController(); abort.abort();
  await expect(dispatch(route, abort.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(control.calls).toBe(0); expect(control.spawn).not.toHaveBeenCalled();
});
