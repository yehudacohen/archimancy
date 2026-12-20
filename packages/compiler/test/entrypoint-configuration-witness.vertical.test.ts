import type { BuildOptions, Plugin, PluginBuild } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { compilerDiscoveryConfigurationPlugin } from '../src/pipeline/entrypoint-configuration-witness.js';
import { compilerBuildConfigurationPlugin } from '../src/bundling/compiler-build-configuration-witness.js';

function fixture(options: Readonly<{ witness?: ArtifactWitnessSession; metafile?: boolean }> = {}) {
  const witness = options.witness ?? new ArtifactWitnessSession();
  const first = { name: 'neutral-first', setup() {} } satisfies Plugin;
  const second = { name: 'neutral-second', setup() {} } satisfies Plugin;
  const canonical: BuildOptions = {
    absWorkingDir: '/neutral', entryPoints: ['/neutral/app.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22',
    nodePaths: ['/neutral/node_modules'], tsconfigRaw: { compilerOptions: {} }, outfile: '/neutral/out.mjs',
    banner: { js: 'neutral fixed banner' }, external: ['node:fs'], plugins: [first, second],
  };
  const observer = compilerDiscoveryConfigurationPlugin(witness, canonical);
  const actual: BuildOptions = { ...canonical, plugins: [first, second, observer], write: false, metafile: options.metafile ?? true };
  let start: Parameters<PluginBuild['onStart']>[0] | undefined;
  let end: Parameters<PluginBuild['onEnd']>[0] | undefined;
  observer.setup({ initialOptions: actual, onStart(use) { start = use; }, onEnd(use) { end = use; } });
  if (!start || !end) throw Error('NEUTRAL_CONFIGURATION_NOT_REGISTERED');
  return { witness, canonical, actual, first, second, observer, start, end,
    finish: () => end?.({ errors: [], warnings: [], mangleCache: undefined, outputFiles: undefined, metafile: undefined }) };
}

it('records the actual canonical options plus allowed final overrides without modifying them or retaining their contents', async () => {
  const f = fixture(); const before = JSON.stringify(f.actual);
  expect(await f.start()).toBeUndefined(); expect(await f.finish()).toBeUndefined();
  expect(JSON.stringify(f.actual)).toBe(before);
  expect(f.witness.snapshot().ineligible).toEqual([]); expect(f.witness.snapshot().virtual).toHaveLength(1);
  expect(f.witness.snapshot().virtual[0]?.label).toBe('compiler-discovery-configuration/v1');
  expect(JSON.stringify(f.witness.snapshot())).not.toContain('neutral fixed banner');
  expect(f.witness.snapshot().files).toHaveLength(0); // This is not package/native configuration-file closure.
});

it.each(['workingDirectory', 'target', 'outfile', 'entry', 'banner', 'tsconfig', 'nodePaths'])('refuses changed Source-owned %s configuration as eligibility only', async change => {
  const f = fixture();
  if (change === 'workingDirectory') f.actual.absWorkingDir = '/neutral/other';
  if (change === 'target') f.actual.target = 'node24';
  if (change === 'outfile') f.actual.outfile = '/neutral/other.mjs';
  if (change === 'entry') f.actual.entryPoints = ['/neutral/other.ts'];
  if (change === 'banner') f.actual.banner = { js: 'MUST_NOT_LEAK' };
  if (change === 'tsconfig') f.actual.tsconfigRaw = { compilerOptions: { jsx: 'preserve' } };
  if (change === 'nodePaths') f.actual.nodePaths = ['/neutral/other'];
  expect(await f.start()).toBeUndefined(); await f.finish();
  expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
  expect(f.witness.snapshot().virtual).toHaveLength(0);
  expect(JSON.stringify(f.witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});

it.each(['unknown-option', 'known-getter', 'nested-getter', 'symbol', 'proxy'])('does not invoke or serialize %s values', async shape => {
  const f = fixture(); let reads = 0;
  if (shape === 'unknown-option') Object.defineProperty(f.actual, 'unknown', { enumerable: true, get() { reads++; return 'MUST_NOT_LEAK'; } });
  if (shape === 'known-getter') Object.defineProperty(f.actual, 'entryPoints', { enumerable: true, get() { reads++; return ['MUST_NOT_LEAK']; } });
  if (shape === 'nested-getter') f.actual.banner = { get js() { reads++; return 'MUST_NOT_LEAK'; } };
  if (shape === 'symbol') Object.defineProperty(f.actual, Symbol('private'), { enumerable: true, get() { reads++; return 'MUST_NOT_LEAK'; } });
  if (shape === 'proxy') f.actual.banner = new Proxy({}, { ownKeys() { reads++; throw Error('MUST_NOT_LEAK'); } });
  await f.start(); await f.finish();
  expect(reads).toBe(0); expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
  expect(JSON.stringify(f.witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});

it.each(['copy', 'order', 'extra', 'name', 'setup', 'observer-name', 'observer-setup'])('binds the original plugin vector and detects %s substitution without running setup', async shape => {
  const f = fixture();
  if (shape === 'copy') f.actual.plugins = [{ ...f.first }, f.second, f.observer];
  if (shape === 'order') f.actual.plugins = [f.second, f.first, f.observer];
  if (shape === 'extra') f.actual.plugins = [f.first, f.second, f.observer, { name: 'extra', setup() { throw Error('MUST_NOT_RUN'); } }];
  if (shape === 'name') f.first.name = 'changed';
  if (shape === 'setup') f.first.setup = () => { throw Error('MUST_NOT_RUN'); };
  if (shape === 'observer-name') f.observer.name = 'changed';
  if (shape === 'observer-setup') f.observer.setup = () => {};
  await f.start(); await f.finish();
  expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
});

it('detects after-start mutation and handles unmatched/overlapping lifecycle callbacks conservatively', async () => {
  const f = fixture(); await f.start(); f.actual.write = true;
  expect(await f.finish()).toBeUndefined(); expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
  const overlap = fixture(); await overlap.start(); await overlap.start(); await overlap.finish();
  expect(overlap.witness.snapshot().ineligible).toContain('configuration-unclosed');
  const unmatched = fixture(); await unmatched.finish();
  expect(unmatched.witness.snapshot().ineligible).toContain('configuration-unclosed');
});

it('records stable repeated configuration once and changed allowed overrides as a changed virtual input', async () => {
  const f = fixture(); await f.start(); await f.finish(); await f.start(); await f.finish();
  expect(f.witness.snapshot().virtual).toHaveLength(1); expect(f.witness.snapshot().ineligible).toEqual([]);
  const changed = fixture({ witness: f.witness, metafile: false });
  await changed.start(); await changed.finish();
  expect(f.witness.snapshot().ineligible).toContain('virtual-changed');
});

it('rejects unsupported override types and oversized nested values before issuing a fingerprint', async () => {
  const wrong = fixture(); Object.defineProperty(wrong.actual, 'write', { enumerable: true, value: 'MUST_NOT_LEAK' });
  await wrong.start(); await wrong.finish(); expect(wrong.witness.snapshot().virtual).toHaveLength(0);
  const large = fixture(); large.actual.banner = { js: 'n'.repeat(65537) };
  await large.start(); await large.finish(); expect(large.witness.snapshot().virtual).toHaveLength(0);
  expect(large.witness.snapshot().ineligible).toContain('configuration-unclosed');
});

it('does not invoke inherited object/array toJSON accessors while encoding known options', async () => {
  const f = fixture(); let reads = 0;
  Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, get() { reads++; throw Error('MUST_NOT_RUN'); } });
  Object.defineProperty(Array.prototype, 'toJSON', { configurable: true, get() { reads++; throw Error('MUST_NOT_RUN'); } });
  try { await f.start(); await f.finish(); expect(reads).toBe(0); expect(f.witness.observation().incomplete).toBe(false); }
  finally { Reflect.deleteProperty(Object.prototype, 'toJSON'); Reflect.deleteProperty(Array.prototype, 'toJSON'); }
});

it('does not invoke a constructor plugins accessor when expected configuration cannot be observed', async () => {
  const witness = new ArtifactWitnessSession(); let reads = 0;
  const source: BuildOptions = { target: 'node22' };
  Object.defineProperty(source, 'plugins', { enumerable: true, get() { reads++; return []; } });
  const observer = compilerDiscoveryConfigurationPlugin(witness, source);
  let start: Parameters<PluginBuild['onStart']>[0] | undefined;
  observer.setup({ initialOptions: source, onStart(use) { start = use; }, onEnd() {} });
  await start?.(); expect(reads).toBe(0); expect(witness.snapshot().ineligible).toContain('configuration-unclosed');
});

it('rejects unknown nested keys before even reading their descriptors', async () => {
  const f = fixture(); let reads = 0;
  const nested = { secret: 'MUST_NOT_READ' };
  Object.defineProperty(f.actual, 'tsconfigRaw', { enumerable: true, value: { compilerOptions: nested } });
  const inspect = vi.spyOn(Object, 'getOwnPropertyDescriptor').mockImplementation((target, key) => {
    if (target === nested && key === 'secret') reads++;
    return Reflect.getOwnPropertyDescriptor(target, key);
  });
  try {
    await f.start(); await f.finish();
    expect(reads).toBe(0); expect(f.witness.snapshot().virtual).toHaveLength(0);
    expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
  } finally { inspect.mockRestore(); }
});

it('does not reinterpret a retained context flag changed between setup and its first build', async () => {
  const f = fixture(); f.actual.metafile = false;
  await f.start(); await f.finish();
  expect(f.witness.snapshot().virtual).toHaveLength(0);
  expect(f.witness.snapshot().ineligible).toContain('configuration-unclosed');
});

it.each(['sourcemap', 'define', 'write'] as const)('rejects a late HTTP %s change before recording options', async key => {
  const witness = new ArtifactWitnessSession();
  const loader: Plugin = { name: 'neutral-loader', setup() {} };
  const expected: BuildOptions = { sourcemap: 'external', define: { module: 'undefined' }, metafile: true, plugins: [loader] };
  const observer = compilerBuildConfigurationPlugin(witness, expected, 'http');
  const actual: BuildOptions = { ...expected, plugins: [loader, observer] };
  let start: Parameters<PluginBuild['onStart']>[0] | undefined;
  let end: Parameters<PluginBuild['onEnd']>[0] | undefined;
  observer.setup({ initialOptions: actual, onStart(use) { start = use; }, onEnd(use) { end = use; } });
  if (!start || !end) throw Error('Missing HTTP configuration callbacks');
  if (key === 'sourcemap') actual.sourcemap = 'inline';
  if (key === 'define') actual.define = { module: '0' };
  if (key === 'write') actual.write = false;
  await start();
  await end({ errors: [], warnings: [], mangleCache: undefined, outputFiles: undefined, metafile: undefined });
  expect(witness.snapshot().virtual).toEqual([]);
  expect(witness.snapshot().ineligible).toEqual(['configuration-unclosed']);
});
