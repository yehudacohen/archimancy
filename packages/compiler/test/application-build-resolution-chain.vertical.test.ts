import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { build, version, type Plugin, type PluginBuild } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { captureCompilerMetadataFence, observeAbsentImplicitCompilerConfiguration } from '../src/bundling/compiler-build-configuration-witness.js';
import { ArtifactBuildByteCache, completeArtifactWitness } from '../src/bundling/artifact-build-cache.js';
import { createPrivateArtifactByteCacheStore } from '../src/bundling/artifact-byte-cache-store.js';
import { applicationBuildInputLoader } from '../src/bundling/application-build-input-loader.js';
import { captureApplicationBuildResolutionChain, observeApplicationBuildResolutionRequests } from '../src/bundling/application-build-resolution-capture.js';
import { observeApplicationBuildMetafileResolutions, observeApplicationBuildResolutionCoverage } from '../src/bundling/application-build-resolution-coverage.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { handlerSourceMetadataPlugin } from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { reproveApplicationBuildMetafilePaths, reproveApplicationBuildResolutions } from '../src/bundling/application-build-resolution-replay.js';
import { neutralBuildCacheDirectory } from './fixtures/neutral-build-cache-directory.js';

// Use real disposable esbuild contexts here. The qualified compiler port
// lifetime is outside this neutral fixture.
const port = vi.hoisted(() => Object.freeze({}));
vi.mock('../src/bundling/compiler-owned-api-port.js', async original => ({
  ...await original<typeof import('../src/bundling/compiler-owned-api-port.js')>(),
  currentCompilerOwnedApiPort: () => port,
}));
vi.mock('../src/bundling/compiler-esbuild-api.js', async original => ({
  ...await original<typeof import('../src/bundling/compiler-esbuild-api.js')>(),
  // static-import-exception: loaded inside this test's isolated scope.
  context: (await import('esbuild')).context,
}));

it('matches ordinary esbuild output and metadata while observing the maintained workspace alias and native fallback', async () => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-workspace-resolver-');
  vi.stubEnv('ARCHIMANCY_WORKSPACE_ROOT', root);
  try {
    const alias = join(root, 'packages/core/src/index.ts');
    const entrypoint = join(root, 'entry.mjs');
    const vendor = join(root, 'node_modules/neutral-fallback');
    const manifest = join(vendor, 'package.json');
    const setExport = (path: string) => writeFile(manifest, JSON.stringify({ name: 'neutral-fallback', exports: path }), { mode: 0o600 });
    await mkdir(dirname(alias), { recursive: true });
    await writeFile(alias, 'export const workspaceValue = 7;', { mode: 0o600 });
    await mkdir(vendor, { recursive: true });
    await writeFile(join(vendor, 'first.mjs'), 'export const fallbackValue = 3;', { mode: 0o600 });
    await writeFile(join(vendor, 'second.mjs'), 'export const fallbackValue = 3;', { mode: 0o600 });
    await setExport('./first.mjs');
    await writeFile(entrypoint, "import { workspaceValue } from '@archimancy/core'; import { fallbackValue } from 'neutral-fallback'; export const result = workspaceValue + fallbackValue;", { mode: 0o600 });
    const ownedPlugins = () => [
      handlerSourceMetadataPlugin(entrypoint, { includeMaintainedPackages: false }),
      archimancyWorkspaceSourcePlugin(),
    ];
    const options = {
      absWorkingDir: root, entryPoints: [entrypoint], outfile: join(root, 'out.mjs'),
      platform: 'node', format: 'esm', write: false, metafile: true, bundle: true,
    } as const;
    const requests = observeApplicationBuildResolutionRequests();
    const ordinary = await build({ ...options, entryPoints: [...options.entryPoints], plugins: [requests.plugin, ...ownedPlugins()] });
    const captured = requests.match({ entrypoint, workingDirectory: root, metafile: ordinary.metafile });
    if (!captured) throw Error('NEUTRAL_ORDINARY_RESOLUTIONS_REQUIRED');
    const replayPaths = () => reproveApplicationBuildMetafilePaths({ ...options, entryPoints: [...options.entryPoints], plugins: ownedPlugins() }, captured);
    expect(await replayPaths()).toBe(true);
    expect(await reproveApplicationBuildMetafilePaths(
      { ...options, absWorkingDir: dirname(root), entryPoints: [...options.entryPoints] }, captured,
    )).toBe(false);
    expect(await reproveApplicationBuildMetafilePaths({ ...options, entryPoints: [alias] }, captured)).toBe(false);
    const projection = (metafile: typeof ordinary.metafile) => observeApplicationBuildMetafileResolutions({
      entrypoint, workingDirectory: root, metafile,
    });
    expect(projection(ordinary.metafile)).toEqual({ runtimeMarkers: [], paths: [
      { query: { specifier: entrypoint, importer: '', resolveDir: root, kind: 'entry-point' }, path: entrypoint, external: false },
      { query: { specifier: '@archimancy/core', importer: entrypoint, resolveDir: root, kind: 'import-statement' }, path: alias, external: false },
      { query: { specifier: 'neutral-fallback', importer: entrypoint, resolveDir: root, kind: 'import-statement' },
        path: join(vendor, 'first.mjs'), external: false },
    ] });
    const witness = new ArtifactWitnessSession();
    const selected = captureApplicationBuildResolutionChain(witness, ownedPlugins(), applicationBuildInputLoader(witness));
    const observed = await build({ ...options, entryPoints: [...options.entryPoints], plugins: [...selected] });
    expect(observed.outputFiles?.map(file => file.contents)).toEqual(ordinary.outputFiles?.map(file => file.contents));
    expect(observed.metafile).toEqual(ordinary.metafile);
    const input = {
      entrypoint, workingDirectory: root, metafile: observed.metafile, witness: witness.snapshot(),
    };
    const coverage = observeApplicationBuildResolutionCoverage(input);
    expect(coverage?.queries.map(row => row.specifier)).toEqual([entrypoint, '@archimancy/core', 'neutral-fallback']);
    expect(coverage?.consumed.find(row => row.query.includes('@archimancy/core'))?.outcome)
      .toBe(JSON.stringify([alias, 'file', '', false, true]));
    expect(witness.snapshot().ineligible).toEqual([]);
    const replay = (session: ArtifactWitnessSession) => reproveApplicationBuildResolutions(
      { ...options, entryPoints: [...options.entryPoints], plugins: ownedPlugins() }, input, session,
    );
    expect(await replay(new ArtifactWitnessSession())).toBe(true);
    await setExport('./second.mjs');
    expect(await replayPaths()).toBe(false);
    // The chosen file changes even when its contents and every input byte
    // count are the same. This evidence comes from two uninstrumented builds.
    const retargeted = await build({ ...options, entryPoints: [...options.entryPoints], plugins: ownedPlugins() });
    expect(projection(retargeted.metafile)?.paths.find(row => row.query.specifier === 'neutral-fallback')?.path).toBe(join(vendor, 'second.mjs'));
    const changed = new ArtifactWitnessSession();
    expect(await replay(changed)).toBe(false);
    expect(changed.snapshot().ineligible).toEqual(['resolution-changed']);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it('restores a neutral SDK output from disk after fresh path and input checks, then recompiles an edited helper', async () => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-replayed-disk-build-');
  try {
    const entrypoint = join(root, 'entry.mjs'), helper = join(root, 'helper.mjs');
    const source = "export { value } from './helper.mjs';";
    await writeFile(entrypoint, source);
    await writeFile(helper, 'export const value = 11;');
    const options = { absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', minify: true,
      write: false, metafile: true, tsconfigRaw: { compilerOptions: {} } } as const; // typecast: Closed, neutral fixture options.
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const identity = { supplierDigest: hash(version), optionsDigest: hash(JSON.stringify(options)), generatedInputsDigest: hash(source) };
    const store = join(root, 'cache');
    await mkdir(store, { mode: 0o700 });
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    // Exactly the fixture's two declared JavaScript files and its pre-build
    // observed configuration. The production HTTP emitter has an open graph.
    const evidence = async (metadata: NonNullable<Awaited<ReturnType<typeof captureCompilerMetadataFence>>>) => {
      const session = new ArtifactWitnessSession();
      for (const name of [entrypoint, helper]) session.file(name, await readFile(name));
      const current = await metadata.assertCurrent();
      const proof = completeArtifactWitness(session, {
        configurationClosed: current, resolutionsClosed: true, pluginLoadsClosed: true,
      });
      return { ...proof, snapshot: { ...proof.snapshot,
        files: [...proof.snapshot.files, ...metadata.snapshot.files].sort((x,y) => x.path.localeCompare(y.path)),
        probes: metadata.snapshot.probes,
      } };
    };
    let emittedBuilds = 0;
    const compare = async (outDir: string, expected?: Parameters<typeof reproveApplicationBuildMetafilePaths>[1]) => {
      const metadata = await captureCompilerMetadataFence([root], [root]);
      if (!metadata) throw Error('NEUTRAL_METADATA_PROOF_REQUIRED');
      const layout = { root: outDir, entrypoint: 'runtime.mjs' };
      const settings = { ...options, entryPoints: [entrypoint], outfile: join(layout.root, layout.entrypoint) };
      const cache = new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(store));
      const retained = expected && await cache.lookupPlaced(identity, layout, async () =>
        await reproveApplicationBuildMetafilePaths(settings, expected) ? evidence(metadata) : undefined);
      if (retained && retained.hit) return { output: Buffer.from(retained.outputs[0]?.contents ?? []), observed: expected, hit: true };
      const requests = observeApplicationBuildResolutionRequests();
      emittedBuilds++;
      const result = await build({ ...settings, plugins: [requests.plugin] });
      const observed = requests.match({ entrypoint, workingDirectory: root, metafile: result.metafile });
      if (!observed || observed.runtimeMarkers.length !== 0 || !await reproveApplicationBuildMetafilePaths(settings, observed))
        throw Error('NEUTRAL_PATH_REPLAY_REQUIRED');
      const outputs = result.outputFiles.map(row => ({ path: row.path, mode: 0o600, contents: row.contents }));
      const proved = await evidence(metadata);
      expect(proved.configurationClosed).toBe(true);
      expect(await revalidateArtifactFileWitnesses(proved.snapshot)).toBeUndefined();
      expect(await cache.publishPlaced(identity, layout, proved, outputs)).toBe(true);
      return { output: Buffer.from(outputs[0]?.contents ?? []), observed, hit: false };
    };
    const first = await compare(join(root, 'first'));
    const unchanged = await compare(join(root, 'unchanged'), first.observed);
    expect([first.hit, unchanged.hit, emittedBuilds]).toEqual([false, true, 1]);
    expect(unchanged.output.equals(first.output)).toBe(true);
    await writeFile(helper, 'export const value = 17;');
    const edited = await compare(join(root, 'edited'), first.observed);
    expect([edited.hit, emittedBuilds]).toEqual([false, 2]);
    expect(edited.output.equals(first.output)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([false, true])('reports a runtime marker without assuming its origin (literal import: %s)', async literal => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-runtime-metafile-marker-');
  try {
    const entrypoint = join(root, 'entry.mjs');
    await writeFile(entrypoint, `${literal ? "import '<runtime>'; " : ''}export function marker() { return 1; }`, { mode: 0o600 });
    const requests = observeApplicationBuildResolutionRequests();
    let callbacks = 0;
    const observer: Plugin = { name: 'neutral-runtime-marker-observer', setup(owner) {
      owner.onResolve({ filter: /^<runtime>$/ }, () => { callbacks++; return undefined; });
    } };
    const result = await build({ absWorkingDir: root, entryPoints: [entrypoint], bundle: true, write: false,
      external: literal ? ['<runtime>'] : [], keepNames: true, format: 'esm', platform: 'node', metafile: true, logLevel: 'silent',
      plugins: [requests.plugin, observer] });
    const markers = literal ? [entrypoint, entrypoint] : [entrypoint];
    const row = { path: '<runtime>', kind: 'import-statement', external: true };
    expect(result.metafile.inputs['entry.mjs']?.imports).toEqual(markers.map(() => row));
    expect(callbacks).toBe(literal ? 1 : 0);
    const input = { entrypoint, workingDirectory: root, metafile: result.metafile };
    expect(observeApplicationBuildMetafileResolutions(input)?.runtimeMarkers).toEqual(markers);
    expect(requests.match(input)?.runtimeMarkers).toEqual(literal ? undefined : markers);
    expect(observeApplicationBuildResolutionCoverage({ ...input, witness: new ArtifactWitnessSession().snapshot() })).toBeUndefined();
    expect(result.outputFiles[0]?.text.includes('import "<runtime>"')).toBe(literal);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('runs each original matching resolver once, with private marker removed and original callback errors retained', async () => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-workspace-resolver-');
  try {
    const entrypoint = join(root, 'entry.mjs');
    await writeFile(entrypoint, "import 'neutral-refusal';", { mode: 0o600 });
    const failure = Error('Original resolver failure');
    const fallthrough = vi.fn(() => undefined);
    const reject = vi.fn<Parameters<PluginBuild['onResolve']>[1]>(() => { throw failure; });
    const plugin: Plugin = { name: 'neutral-workspace', setup(owner) {
      owner.onResolve({ filter: /^neutral-refusal$/ }, fallthrough);
      owner.onResolve({ filter: /^neutral-refusal$/ }, reject);
    } };
    const witness = new ArtifactWitnessSession();
    const plugins = captureApplicationBuildResolutionChain(witness, [plugin], applicationBuildInputLoader(witness));
    await expect(build({ absWorkingDir: root, entryPoints: [entrypoint], bundle: true, write: false,
      metafile: true, plugins: [...plugins], logLevel: 'silent',
    })).rejects.toMatchObject({ errors: [expect.objectContaining({ pluginName: 'neutral-workspace', detail: failure })] });
    expect(fallthrough).toHaveBeenCalledTimes(1);
    expect(reject).toHaveBeenCalledOnce();
    expect(reject.mock.calls[0]?.[0]?.pluginData).toBeUndefined();
    expect(witness.snapshot().ineligible).toContain('resolution-unclosed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('detects a new implicit tsconfig even when unchanged sources and resolution paths emit different code', async () => {
  const directory = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-implicit-config-');
  try {
    const entrypoint = join(directory, 'entry.ts');
    await writeFile(entrypoint, "export class Example { field = 1; }");
    const options = { absWorkingDir: directory, entryPoints: [entrypoint], bundle: true,
      format: 'esm', target: 'es2020', write: false, metafile: true } as const;
    const emit = () => build({ ...options, entryPoints: [...options.entryPoints] });
    const initial = await emit();
    const paths = observeApplicationBuildMetafileResolutions({ entrypoint, workingDirectory: directory, metafile: initial.metafile });
    if (!paths) throw Error('Missing neutral configuration fixture resolution paths');
    const witness = new ArtifactWitnessSession();
    await observeAbsentImplicitCompilerConfiguration(witness, paths);
    const tsconfig = join(directory, 'tsconfig.json');
    const snapshot = witness.snapshot();
    expect(snapshot.probes).toContainEqual({ path: tsconfig, present: false, kind: 'absent' });
    expect(await revalidateArtifactFileWitnesses(snapshot)).toBeUndefined();
    await writeFile(tsconfig, JSON.stringify({ extends: './base.json' }));
    await writeFile(join(directory, 'base.json'), JSON.stringify({ compilerOptions: { useDefineForClassFields: false } }));
    expect(await revalidateArtifactFileWitnesses(snapshot)).toBe('probe-changed');
    const changed = await emit();
    const changedPaths = observeApplicationBuildMetafileResolutions({ entrypoint, workingDirectory: directory, metafile: changed.metafile });
    expect(changedPaths?.paths).toEqual(paths.paths);
    expect(changed.outputFiles[0]?.text).not.toEqual(initial.outputFiles[0]?.text);
    const fresh = new ArtifactWitnessSession();
    await observeAbsentImplicitCompilerConfiguration(fresh, paths);
    expect(fresh.snapshot().probes).toEqual([]);
    expect(fresh.snapshot().files).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('fences SDK package metadata before building and refuses changed side effects or a new parser config', async () => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-native-metadata-');
  try {
    const entrypoint = join(root, 'entry.mjs'), vendor = join(root, 'node_modules', 'neutral-effect');
    await mkdir(vendor, { recursive: true });
    await writeFile(entrypoint, "import 'neutral-effect'; export const value = 1;");
    await writeFile(join(vendor, 'index.mjs'), 'globalThis.neutralEffect = true;');
    const manifest = join(vendor, 'package.json');
    const setSideEffects = (sideEffects: boolean) => writeFile(manifest,
      JSON.stringify({ name: 'neutral-effect', exports: './index.mjs', sideEffects }));
    const emit = () => build({
      absWorkingDir: root, entryPoints: [entrypoint], bundle: true, format: 'esm',
      write: false, metafile: true, logLevel: 'silent',
    });
    await setSideEffects(true);
    const before = await captureCompilerMetadataFence([root, vendor], [root]);
    if (!before) throw Error('Expected closed neutral package metadata');
    const first = await emit();
    expect(await before.assertCurrent()).toBe(true);
    expect(before.snapshot.files.map(row => row.path)).toContain(manifest);
    await setSideEffects(false);
    expect(await before.assertCurrent()).toBe(false);
    const changed = await emit();
    expect(changed.metafile.inputs).toEqual(first.metafile.inputs);
    expect(changed.outputFiles[0]?.text).not.toEqual(first.outputFiles[0]?.text);
    const after = await captureCompilerMetadataFence([root, vendor], [root]);
    if (!after) throw Error('Expected the edited neutral package metadata');
    expect(await after.assertCurrent()).toBe(true);
    await setSideEffects(true);
    await setSideEffects(false);
    expect(await after.assertCurrent()).toBe(false);
    const restored = await captureCompilerMetadataFence([root, vendor], [root]);
    if (!restored) throw Error('Expected recaptured package metadata');
    await writeFile(join(root, 'tsconfig.json'), '{"extends":"./elsewhere.json"}');
    expect(await restored.assertCurrent()).toBe(false);
    expect(await captureCompilerMetadataFence([root, vendor], [root])).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('leaves an unresolved optional require to the bundler, as an ordinary build does, and does not close the inputs', async () => {
  const root = await neutralBuildCacheDirectory('sdk-resolution', 'neutral-optional-require-');
  try {
    const entrypoint = join(root, 'entry.cjs');
    await writeFile(entrypoint, "let optional; try { optional = require('neutral-absent-optional'); } catch {} module.exports = { present: Boolean(optional) };", { mode: 0o600 });
    const ownedPlugins = () => [handlerSourceMetadataPlugin(entrypoint, { includeMaintainedPackages: false }), archimancyWorkspaceSourcePlugin()];
    const options = { absWorkingDir: root, entryPoints: [entrypoint], outfile: join(root, 'out.cjs'), platform: 'node', format: 'cjs',
      write: false, metafile: true, bundle: true, logLevel: 'silent' } as const;
    const ordinary = await build({ ...options, entryPoints: [...options.entryPoints], plugins: ownedPlugins() });
    const witness = new ArtifactWitnessSession();
    const selected = captureApplicationBuildResolutionChain(witness, ownedPlugins(), applicationBuildInputLoader(witness));
    const observed = await build({ ...options, entryPoints: [...options.entryPoints], plugins: [...selected] });
    expect(observed.errors).toEqual([]);
    expect(observed.outputFiles?.map(file => file.text)).toEqual(ordinary.outputFiles?.map(file => file.text));
    expect(witness.snapshot().ineligible).toContain('resolution-unclosed');
  } finally { await rm(root, { recursive: true, force: true }); }
});
