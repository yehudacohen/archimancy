// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual Source observer/shared wire and witness class; plugin registrations and
// invocations are inert. No SDK, Native, Worker, compiler or application executes.
import { expect, it, vi } from 'vitest';
import type { OnResolveArgs, OnResolveResult, Plugin, ResolveOptions } from 'esbuild';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { captureApplicationBuildResolutionChain, captureApplicationBuildPluginResolutions, captureStandaloneApplicationBuildInputs } from '../internal/application-build-resolution-capture.js';
import { applicationBuildInputLoader } from '../internal/application-build-input-loader.js';
import { applicationBuildResolutionWire } from '../internal/application-build-resolution-wire.js';
const args = (): OnResolveArgs => ({ path: 'neutral-package', importer: '/neutral/entry.ts', resolveDir: '/neutral', namespace: 'file', kind: 'import-statement', pluginData: undefined, with: {} });
const outcome = (): OnResolveResult => ({ path: '/neutral/vendor.js', namespace: 'file', suffix: '', external: false, sideEffects: true, errors: [], warnings: [] });
function fixture(callback: (value: OnResolveArgs) => OnResolveResult | null | undefined | Promise<OnResolveResult | null | undefined>) {
  const witness = new ArtifactWitnessSession(); let registered: typeof callback | undefined;
  const filter = { filter: /^neutral/u }, untouched = vi.fn();
  const plugin: Plugin = { name: 'actual-neutral-current-supplier', setup(owner) { owner.onResolve(filter, callback); owner.onEnd(untouched); } };
  const wrapped = captureApplicationBuildPluginResolutions(plugin, witness);
  Reflect.apply(wrapped.setup, undefined, [{ onResolve(options: unknown, value: typeof callback) { expect(options).toBe(filter); registered = value; }, onEnd: untouched }]);
  expect(wrapped.name).toBe(plugin.name); expect(untouched).toHaveBeenCalledWith(untouched);
  return { witness, wrapped, call(value = args()) { if (!registered) throw Error('NEUTRAL_CALLBACK_REQUIRED'); return registered(value); } };
}
it('records the actual fully explicit callback return in the exact fresh-replay wire and returns that same object', async () => {
  const result = outcome(), input = args(), callback = vi.fn(() => result), f = fixture(callback);
  expect(await f.call(input)).toBe(result); expect(callback).toHaveBeenCalledExactlyOnceWith(input);
  const expected = { query: '["esbuild-resolve/v1","neutral-package","/neutral/entry.ts","/neutral","import-statement"]', outcome: '["/neutral/vendor.js","file","",false,true]' };
  expect(f.witness.snapshot().resolutions).toEqual([expected]);
  expect(applicationBuildResolutionWire({ specifier: input.path, importer: input.importer, resolveDir: input.resolveDir, kind: input.kind }, { path: '/neutral/vendor.js', namespace: 'file', suffix: '', external: false, sideEffects: true })).toEqual(expected);
  expect(f.witness.snapshot().ineligible).toEqual([]); expect(f.witness.snapshot().files).toEqual([]);
  expect(f.wrapped).not.toHaveProperty('resolutionsClosed');
});
it('captures the original request before the real callback can mutate its argument object', async () => {
  const f = fixture(input => { input.path = 'changed-by-supplier'; return outcome(); }); await f.call();
  expect(JSON.parse(f.witness.snapshot().resolutions[0]!.query)[1]).toBe('neutral-package');
});
it.each(['undefined', 'null', 'partial', 'warnings', 'errors', 'pluginData', 'watchFiles'] as const)('preserves %s result behavior while refusing a complete resolution observation', async kind => {
  const value = kind === 'undefined' ? undefined : kind === 'null' ? null : outcome();
  if (value && kind === 'partial') delete value.sideEffects;
  if (value && kind === 'pluginData') value.pluginData = {};
  if (value && kind === 'watchFiles') value.watchFiles = ['/neutral/untracked'];
  if (value && kind === 'warnings') value.warnings = [{ text: 'NEUTRAL' }];
  if (value && kind === 'errors') value.errors = [{ text: 'NEUTRAL' }];
  const f = fixture(() => value); expect(await f.call()).toBe(value); expect(f.witness.snapshot().resolutions).toEqual([]); expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed');
});
it.each(['attributes', 'pluginData', 'namespace', 'relative', 'kind'] as const)('does not reinterpret unsupported %s query semantics', async kind => {
  const value = args(); if (kind === 'attributes') value.with = { type: 'json' }; if (kind === 'pluginData') value.pluginData = {}; if (kind === 'namespace') value.namespace = 'virtual'; if (kind === 'relative') value.resolveDir = './neutral';
  if (kind === 'kind') value.kind = 'url-token';
  const result = outcome(), callback = vi.fn(() => result), f = fixture(callback); expect(await f.call(value)).toBe(result); expect(callback).toHaveBeenCalledExactlyOnceWith(value); expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed'); expect(f.witness.snapshot().resolutions).toEqual([]);
});
it('keeps the original callback failure identity and makes any partial capture ineligible', async () => {
  const cause = Error('NEUTRAL_SUPPLIER_FAILURE'), f = fixture(() => { throw cause; }); await expect(f.call()).rejects.toBe(cause); expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed');
});
it('does not invoke accessor/proxy or inherited-result hooks to manufacture resolution data', async () => {
  let hooks = 0; const deny = () => { hooks++; throw Error('NEUTRAL_HOOK'); };
  const accessor = outcome(); Object.defineProperty(accessor, 'sideEffects', { get: deny });
  for (const result of [accessor, new Proxy(outcome(), { getPrototypeOf: deny, getOwnPropertyDescriptor: deny }), Object.create(outcome())]) {
    const f = fixture(() => result); expect(await f.call()).toBe(result); expect(f.witness.snapshot().resolutions).toEqual([]); expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed');
  }
  expect(hooks).toBe(0);
});
it('retains conflicting consumed outcomes as an existing changed-resolution miss', async () => {
  let selected = '/neutral/one.js'; const f = fixture(() => ({ ...outcome(), path: selected })); await f.call(); selected = '/neutral/two.js'; await f.call();
  expect(f.witness.snapshot().ineligible).toContain('resolution-changed');
});
it('bounds observation calls without changing subsequent actual callback returns', async () => {
  const result = outcome(), f = fixture(() => result); for (let index = 0; index < 16385; index++) expect(await f.call()).toBe(result);
  expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed'); expect(f.witness.snapshot().resolutions).toHaveLength(1);
});
it('bounds aggregate private query/outcome metadata rather than granting unbounded observation', async () => {
  const result = outcome(), f = fixture(() => result), input = args(); input.path = 'x'.repeat(32768);
  for (let index = 0; index < 140; index++) expect(await f.call(input)).toBe(result);
  expect(f.witness.snapshot().ineligible).toEqual([]);
  for (let index = 140; index < 560; index++) expect(await f.call(input)).toBe(result);
  expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed');
});
it('preserves the plain setup receiver used by the installed SDK and the original setup rejection', async () => {
  const witness = new ArtifactWitnessSession(), cause = Error('NEUTRAL_SETUP_FAILURE'); let receiver: unknown = 'not-called';
  const plugin: Plugin = { name: 'neutral', setup(this: unknown) { receiver = this; throw cause; } };
  expect(() => Reflect.apply(captureApplicationBuildPluginResolutions(plugin, witness).setup, undefined, [{}])).toThrow(cause); expect(receiver).toBeUndefined();
});

it('passes through the exact asynchronous setup lifetime instead of swallowing its pending work', async () => {
  let complete: (() => void) | undefined; const pending = new Promise<void>(resolve => { complete = resolve; });
  const plugin: Plugin = { name: 'neutral-pending', setup() { return pending; } }, witness = new ArtifactWitnessSession();
  const returned = Reflect.apply(captureApplicationBuildPluginResolutions(plugin, witness).setup, undefined, [{}]); expect(returned).toBe(pending);
  complete?.(); await returned;
});

it.each(['attributes', 'errors', 'warnings'] as const)('keeps custom-prototype nested %s metadata unclosed without changing callback behavior', async kind => {
  const input = args(), result = outcome(); let hooks = 0;
  const prototype = Object.defineProperty({ type: 'json' }, 'NEUTRAL_INHERITED_METADATA', { get() { hooks++; throw Error('NEUTRAL_HOOK'); } });
  if (kind === 'attributes') Object.setPrototypeOf(input.with, prototype);
  else Object.setPrototypeOf(result[kind], prototype);
  const callback = vi.fn((value: OnResolveArgs) => { if (kind === 'attributes') expect(Reflect.get(value.with, 'type')).toBe('json'); return result; }), f = fixture(callback);
  expect(await f.call(input)).toBe(result); expect(callback).toHaveBeenCalledExactlyOnceWith(input);
  expect(f.witness.snapshot().resolutions).toEqual([]); expect(f.witness.snapshot().ineligible).toContain('resolution-unclosed'); expect(hooks).toBe(0);
});

it('does not bypass the exact-final-byte-plugin identity guard when composing resolver observation', () => {
  const witness = new ArtifactWitnessSession(), bytePlugin = applicationBuildInputLoader(witness), decorated = captureApplicationBuildPluginResolutions(bytePlugin, witness);
  let loads = 0; const owner = { initialOptions: { plugins: [decorated] }, onLoad() { loads++; } };
  Reflect.apply(decorated.setup, undefined, [owner]); expect(loads).toBe(0); expect(witness.snapshot().ineligible).toContain('plugin-unclosed');
});

it('retains supported empty null-prototype attributes without inferring native fallthrough completeness', async () => {
  const input = args(); input.with = Object.create(null); const result = outcome(), f = fixture(() => result); expect(await f.call(input)).toBe(result);
  expect(f.witness.snapshot().ineligible).toEqual([]); expect(f.witness.snapshot().resolutions).toHaveLength(1); expect(f.wrapped).not.toHaveProperty('resolutionsClosed');
});

function standaloneFixture(mode: 'consume' | 'shadow' = 'consume') {
  const witness = new ArtifactWitnessSession();
  const plugins = mode === 'consume' ? captureStandaloneApplicationBuildInputs(witness)
    : captureApplicationBuildResolutionChain(witness, [], applicationBuildInputLoader(witness), 'shadow');
  const [resolver] = plugins;
  if (!resolver) throw Error('NEUTRAL_RESOLVER_REQUIRED');
  let start: (() => void) | undefined, end: (() => void) | undefined;
  let callback: ((input: OnResolveArgs) => Promise<OnResolveResult | undefined>) | undefined;
  const result = outcome();
  const resolve = vi.fn(async (path: string, options: ResolveOptions) => {
    expect(await callback?.({ ...args(), path, pluginData: options.pluginData })).toBeUndefined();
    return result;
  });
  const owner = {
    initialOptions: { plugins: [...plugins] },
    onStart(hook: () => void) { start = hook; },
    onEnd(hook: () => void) { end = hook; },
    onResolve(_filter: unknown, hook: typeof callback) { callback = hook; },
    resolve,
  };
  return { witness, owner, result, resolve, register: () => Reflect.apply(resolver.setup, undefined, [owner]),
    start: () => start?.(), end: () => end?.(), call: (input: OnResolveArgs) => callback?.(input) };
}

it('uses the exact native resolution result once, and pairs it with the last parser-byte loader', async () => {
  const f = standaloneFixture();
  expect(f.owner.initialOptions.plugins.map(plugin => plugin.name)).toEqual([
    'archimancy-standalone-native-resolution', 'archimancy-outer-build-input-bytes',
  ]);
  f.register();
  f.start();
  const input = args();
  expect(await f.call(input)).toBe(f.result);
  expect(f.resolve).toHaveBeenCalledTimes(1);
  expect(f.resolve.mock.calls[0]).toEqual([input.path, {
    namespace: 'file', importer: input.importer, resolveDir: input.resolveDir, kind: input.kind, with: {}, pluginData: {},
  }]);
  expect(f.witness.snapshot().resolutions).toEqual([applicationBuildResolutionWire({
    specifier: input.path, importer: input.importer, resolveDir: input.resolveDir, kind: input.kind,
  }, { path: '/neutral/vendor.js', namespace: 'file', suffix: '', external: false, sideEffects: true })]);
  expect(f.witness.snapshot().ineligible).toEqual([]);
});

it('never recursively resolves when a competing or substituted plugin is registered', async () => {
  const f = standaloneFixture();
  const second = f.owner.initialOptions.plugins[1];
  if (!second) throw Error('NEUTRAL_INPUT_LOADER_REQUIRED');
  f.owner.initialOptions.plugins[1] = { ...second };
  f.register();
  f.start();
  expect(await f.call(args())).toBeUndefined();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
});

it('does not replay before the build starts or accept a second rebuild', async () => {
  const f = standaloneFixture();
  f.register();
  expect(await f.call(args())).toBeUndefined();
  f.start();
  f.start();
  expect(await f.call(args())).toBeUndefined();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
});

it('does not reopen a resolver after the build joins', async () => {
  const f = standaloneFixture();
  f.register();
  f.start();
  f.end();
  expect(await f.call(args())).toBeUndefined();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
});

it('rejects an unsupported recursion marker carrier without inspecting proxy data', async () => {
  const f = standaloneFixture();
  const getOwnPropertyDescriptor = vi.fn(() => { throw Error('NEUTRAL_PROXY_HOOK'); });
  f.register();
  f.start();
  expect(await f.call(new Proxy(args(), { getOwnPropertyDescriptor }))).toBeUndefined();
  expect(getOwnPropertyDescriptor).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
});

it('keeps the actual native resolver error and leaves the witness ineligible', async () => {
  const f = standaloneFixture();
  const cause = Error('NEUTRAL_NATIVE_FAILURE');
  f.resolve.mockRejectedValueOnce(cause);
  f.register();
  f.start();
  await expect(f.call(args())).rejects.toBe(cause);
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
  expect(f.witness.snapshot().resolutions).toEqual([]);
});

it('leaves selection to the original resolver when the shadow recheck throws', async () => {
  const f = standaloneFixture('shadow');
  f.resolve.mockRejectedValueOnce(Error('NEUTRAL_SHADOW_FAILURE'));
  f.register();
  f.start();
  expect(await f.call(args())).toBeUndefined();
  expect(f.resolve).toHaveBeenCalledTimes(1);
  expect(f.witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
  expect(f.witness.snapshot().resolutions).toEqual([]);
});
