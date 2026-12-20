// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual one-shot Source body and existing witness DATA; owned context/API
// seams are inert. No native helper, SDK, worker, application or graph executes.
import { expect, it, vi, beforeEach } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
const state = vi.hoisted(() => ({ port: {} as object | undefined, creates: 0, rebuilds: 0, resolves: 0, disposes: 0,
  creatingFault: false, rebuildFault: false, resolveFault: false, closeFault: false, omitStart: false, duplicateStart: false,
  running: false, callbacks: [] as (() => unknown)[], received: [] as string[], onCreate: undefined as (() => void) | undefined,
  onResolve: undefined as (() => void) | undefined, returnedPluginData: false }));
vi.mock('../src/bundling/compiler-owned-api-port.js', () => ({ currentCompilerOwnedApiPort: () => state.port }));
vi.mock('../src/bundling/compiler-esbuild-api.js', () => ({ context: async (options: { plugins: { setup(build: unknown): unknown }[]; write: boolean; stdin: { contents: string }; entryPoints?: unknown }) => {
  state.creates++; expect(options.write).toBe(false); expect(options.stdin.contents).toBe(''); expect(options.entryPoints).toBeUndefined();
  state.onCreate?.(); if (state.creatingFault) throw Error('NEUTRAL_CREATE_REFUSAL');
  const callbacks: (() => unknown)[] = [];
  const builder = { onStart(callback: () => unknown) { callbacks.push(callback); state.callbacks.push(callback); },
    async resolve(specifier: string) {
      expect(state.running).toBe(true); state.resolves++; state.received.push(specifier); state.onResolve?.();
      if (state.resolveFault) throw Error('NEUTRAL_PRIVATE_RESOLUTION_DETAIL');
      return { path: '/neutral/vendor.js', namespace: 'file', suffix: '', external: false, sideEffects: true, errors: [], warnings: [], pluginData: state.returnedPluginData ? {} : undefined };
    } };
  for (const plugin of options.plugins) await plugin.setup(builder);
  return { async rebuild() {
    state.rebuilds++; state.running = true;
    try { if (!state.omitStart) for (const start of callbacks) { await start(); if (state.duplicateStart) await start(); } if (state.rebuildFault) throw Error('NEUTRAL_AFTER_CALLBACK_CURRENTNESS_FAILURE'); return { errors: [], warnings: [] }; }
    finally { state.running = false; }
  }, async dispose() { expect(state.running).toBe(false); state.disposes++; if (state.closeFault) throw Error('NEUTRAL_DISPOSAL_UNKNOWN'); } };
} }));
import { replayApplicationBuildResolutions } from '../internal/application-build-resolution-replay.js';
const options = { absWorkingDir: '/neutral', entryPoints: ['/neutral/app.ts'], bundle: true };
const query = () => ({ specifier: 'neutral-package', importer: '/neutral/app.ts', resolveDir: '/neutral', kind: 'import-statement' as const });
beforeEach(() => Object.assign(state, { port: {}, creates: 0, rebuilds: 0, resolves: 0, disposes: 0, creatingFault: false, rebuildFault: false, resolveFault: false, closeFault: false, omitStart: false, duplicateStart: false, running: false, callbacks: [], received: [], onCreate: undefined, onResolve: undefined, returnedPluginData: false }));
it('resolves only inside the actual tracked rebuild and registers DATA after disposal', async () => {
  const session = new ArtifactWitnessSession(); state.onResolve = () => { expect(session.snapshot().resolutions).toEqual([]); expect(state.disposes).toBe(0); };
  const rows = await replayApplicationBuildResolutions(options, [query()], session);
  expect([state.creates, state.rebuilds, state.resolves, state.disposes]).toEqual([1, 1, 1, 1]);
  expect(session.snapshot().resolutions).toEqual(rows); expect(session.snapshot().ineligible).toEqual([]);
  expect(rows).toHaveLength(1); expect(rows[0]?.query).toContain('neutral-package'); expect(rows[0]?.outcome).toContain('/neutral/vendor.js');
  expect(options.entryPoints).toEqual(['/neutral/app.ts']);
});
it('refuses a missing genuine-owner seam before any context/fallback', async () => {
  state.port = undefined; await expect(replayApplicationBuildResolutions(options, [query()], new ArtifactWitnessSession())).rejects.toThrow('check=owner'); expect(state.creates).toBe(0);
});
it.each(['creatingFault', 'resolveFault', 'rebuildFault', 'closeFault', 'omitStart', 'duplicateStart', 'returnedPluginData'] as const)('%s cannot register successful replay DATA and still joins its returned context', async fault => {
  state[fault] = true; const session = new ArtifactWitnessSession();
  await expect(replayApplicationBuildResolutions(options, [query()], session)).rejects.toThrow('APPLICATION_BUILD_RESOLUTION_REPLAY_UNAVAILABLE');
  expect(state.disposes).toBe(fault === 'creatingFault' ? 0 : 1); expect(session.snapshot().resolutions).toEqual([]); expect(session.snapshot().ineligible).toContain('resolution-unclosed');
});
it('snapshots caller queries before the first context await', async () => {
  const selected = query(); state.onCreate = () => { selected.specifier = 'CHANGED'; };
  await replayApplicationBuildResolutions(options, [selected], new ArtifactWitnessSession()); expect(state.received).toEqual(['neutral-package']);
});
it('an owner replaced while the native callback is pending refuses before any DATA commitment', async () => {
  state.onResolve = () => { state.port = {}; }; const session = new ArtifactWitnessSession();
  await expect(replayApplicationBuildResolutions(options, [query()], session)).rejects.toThrow('check=resolution'); expect(state.disposes).toBe(1); expect(session.snapshot().resolutions).toEqual([]);
});
it('a captured callback invoked outside rebuild cannot perform any resolver operation', async () => {
  await replayApplicationBuildResolutions(options, [query()], new ArtifactWitnessSession()); const start = state.callbacks[0]; expect(start).toBeDefined();
  await expect(start?.()).rejects.toThrow('check=protocol'); expect(state.resolves).toBe(1);
});
it('rejects accessors/proxies, unsupported modes and URI schemes without executing hooks or Native work', async () => {
  let hooks = 0; const deny = () => { hooks++; throw Error('PRIVATE'); };
  const bad = [Object.defineProperty(query(), 'specifier', { get: deny }), new Proxy(query(), { ownKeys: deny, getPrototypeOf: deny }), { ...query(), namespace: 'virtual' }, { ...query(), specifier: 'https://example.invalid' }, { ...query(), kind: 'url-token' }];
  for (const value of bad) await expect(Reflect.apply(replayApplicationBuildResolutions, undefined, [options, [value], new ArtifactWitnessSession()])).rejects.toThrow('check=input');
  expect(hooks).toBe(0); expect(state.creates).toBe(0);
});

it('rejects implicit injected source instead of treating empty stdin as an input-free resolver build', async () => {
  await expect(replayApplicationBuildResolutions({ ...options, inject: ['/neutral/injected.ts'] }, [query()], new ArtifactWitnessSession())).rejects.toThrow('check=input');
  expect(state.creates).toBe(0);
});
