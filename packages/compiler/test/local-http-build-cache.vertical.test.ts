// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { BuildOptions } from 'esbuild';
import type { ApplicationGraph } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { linkLocalQueryMembers, prepareLocalQueryMemberLink } from '../src/application-reactive/local-query-member-link.js';
import { localQueryCallbackModuleName } from '../src/application-reactive/local-query-members.js';
import { ArtifactBuildByteCache } from '../src/bundling/artifact-build-cache.js';
import { collectGeneratedBuildInputs, writeGeneratedBuildInput } from '../src/bundling/generated-build-input.js';
import { compileLocalArtifactWithBuildMemo as compileLocalHttpWithByteCache, withLocalArtifactBuildMemoUnit } from '../src/bundling/local-artifact-build-memo.js';
import { assertLocalDevReactiveWriterWritable, buildReactive, createLocalDevReactiveBuildOwner, writeLocalDevReactiveGeneratedInput } from '../src/bundling/local-dev-reactive-build-owner.js';
import { localDevQueryStageDirectory } from '../src/pipeline/local-dev-query-stage.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { neutralBuildCacheDirectory } from './fixtures/neutral-build-cache-directory.js';

// The compiler-unit process boundary is represented by inert test handles.
// The maintained cache driver, resolver, disk store and SDK builds execute.
const owner = vi.hoisted(() => ({
  processRoot: '', builds: 0, refuseReplayClose: false, refuseBuildSupplier: false,
  onReplayClosed: async () => {},
  supplier: Object.freeze({ version: 'test', apiDigest: 'neutral-api', executableDigest: 'neutral-native' }),
  unit: Object.freeze({ kind: 'compiler-execution-unit-owner' as const }),
  reference: Object.freeze<{ digest: string }>({ digest: 'neutral-compiler-unit' }),
  cacheIdentity: 'neutral-build-cache-unit',
  unitChecks: 0,
  refuseUnitAt: -1,
}));
vi.mock('../src/bundling/compiler-owned-api-port.js', () => ({
  currentCompilerOwnedApiPort: () => owner.unit,
  reproveCompilerOwnedBuildSupplier: () => owner.supplier,
  compilerOwnedApiReference: () => ({ apiURL: pathToFileURL(join(owner.processRoot,
    'compiler-toolchain/object-11111111-1111-1111-1111-111111111111/node_modules/esbuild/lib/main.js')).href }),
  compilerOwnedBuildSupplier: () => owner.refuseBuildSupplier ? undefined : owner.supplier,
}));
vi.mock('../src/bundling/compiler-execution-unit.js', () => ({
  assertCompilerExecutionUnitCurrent: async () => {
    if (++owner.unitChecks === owner.refuseUnitAt) throw Error('NEUTRAL_UNIT_CHANGED');
  },
  compilerExecutionUnitReference: () => owner.reference,
  compilerExecutionUnitBuildCacheIdentity: () => owner.cacheIdentity,
}));
vi.mock('../src/bundling/compiler-esbuild-api.js', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const sdk = await import('esbuild');
  return {
    ...sdk,
    async context(options: BuildOptions) {
      const work = await sdk.context(options);
      return {
        ...work,
        async dispose() {
          await work.dispose();
          if (owner.refuseReplayClose) throw Error('Neutral SDK close proof unavailable.');
          await owner.onReplayClosed();
        },
      };
    },
  };
});
vi.mock('../src/bundling/observed-esbuild.js', async original => ({
  ...await original<typeof import('../src/bundling/observed-esbuild.js')>(),
  async build(options: BuildOptions) {
    owner.builds++;
    // static-import-exception: loaded inside this test's isolated scope.
    return (await import('esbuild')).build(options);
  },
}));

it('reuses only the unaffected artifact across two installed dependency trees', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-side-cache-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  try {
    process.chdir(root);
    async function installation(name: string, counterVersion: string) {
      const workspace = join(root, name);
      const installed = join(workspace, 'node_modules');
      const versions = { 'neutral-counter': counterVersion, 'neutral-label': '1.0.0' };
      for (const [name, version] of Object.entries(versions)) {
        const directory = join(installed, name);
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version, type: 'module', exports: './index.mjs' }));
        await writeFile(join(directory, 'index.mjs'), `export const value = ${JSON.stringify(version)};`);
      }
      await writeFile(join(workspace, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: versions }));
      await writeFile(join(workspace, 'tsconfig.json'), '{ /* parser input */ "compilerOptions": { "target": "ES2022" } }');
      return { workspace, installed, directories: [workspace, ...Object.keys(versions).map(name => join(installed, name))] };
    }
    const original = await installation('incumbent-workspace', '1.0.0');
    const candidate = await installation('candidate-workspace', '2.0.0');
    const third = await installation('metadata-workspace', '2.0.0');
    const manifest = join(third.workspace, 'package.json');
    await writeFile(manifest, JSON.stringify({ name: 'fixture', type: 'module',
      dependencies: { 'neutral-counter': '2.0.0', 'neutral-label': '1.0.0' } }));
    async function emit(install: typeof original, generation: string, target: string, dependency: string) {
      const out = join(root, 'runtime', `${'a'.repeat(64)}-${generation}`, 'typekro', 'http', target);
      const entrypoint = join(out, 'http.generated.ts'), outfile = join(out, 'http.mjs');
      const { inputs } = await collectGeneratedBuildInputs(async () => {
        await mkdir(out, { recursive: true });
        await writeGeneratedBuildInput(entrypoint, `export { value } from ${JSON.stringify(dependency)};`);
      });
      const plugin = { name: 'neutral', setup() {} };
      const result = await compileLocalHttpWithByteCache({
        options: { entryPoints: [entrypoint], outfile, nodePaths: [install.installed], metafile: true,
          bundle: true, platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
        plugins: [plugin], metadataPlugin: plugin,
        // typecast: the compiler unit is represented by the inert fixture handle.
        unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
        cwd: root, baseDirectories: install.directories, readRoots: [root], target, envelopeDigest: 'fixture',
        workspace: { root: install.workspace, entry: 'app.ts' }, generatedInputs: inputs,
      });
      return { result, outfile };
    }
    const first = '11111111-1111-1111-1111-111111111111';
    const next = '22222222-2222-2222-2222-222222222222';
    const originalCounter = await emit(original, first, 'counter', 'neutral-counter');
    const originalLabel = await emit(original, first, 'label', 'neutral-label');
    expect([originalCounter.result?.hit, originalLabel.result?.hit, owner.builds]).toEqual([false, false, 2]);
    expect(originalLabel.result?.inputFingerprint).toMatch(/^sha256:/u);
    const counter = await emit(candidate, next, 'counter', 'neutral-counter');
    const label = await emit(candidate, next, 'label', 'neutral-label');
    expect([counter.result?.hit, label.result?.hit, owner.builds]).toEqual([false, true, 3]);
    expect(await readFile(counter.outfile, 'utf8')).toContain('2.0.0');
    expect(await readFile(label.outfile)).toEqual(await readFile(originalLabel.outfile));
    expect(await readFile(label.outfile + '.map', 'utf8')).toContain('candidate-workspace/node_modules/neutral-label/index.mjs');
    const program = `const modules = await Promise.all(process.argv.slice(1).map(path => import(path)));
      console.log(modules.map(module => module.value).join(','));`;
    const serving = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program,
      pathToFileURL(counter.outfile).href, pathToFileURL(label.outfile).href]);
    expect(serving.stdout.trim()).toBe('2.0.0,1.0.0');
    const changedMetadata = await emit(third, '33333333-3333-3333-3333-333333333333', 'label', 'neutral-label');
    expect([changedMetadata.result?.hit, owner.builds]).toEqual([false, 4]);
  } finally {
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it('restores the grouped launcher and all member programs and invalidates the group on a member dependency edit', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-group-cache-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  try {
    const helper = join(root, 'helper.ts');
    await writeFile(helper, 'export const value = 1;');
    process.chdir(root);
    const launch = async (generation: string) => {
      const outdir = join(root, 'runtime', `${'a'.repeat(64)}-${generation}`, 'typekro', 'reactive', 'pair');
      const rows = [
        { out: 'runtime', file: 'group.generated.ts', source: "export const left = new URL('./members/left/runtime.mjs', import.meta.url);" },
        { out: 'members/left/runtime', file: 'members/left/stream-processor.generated.ts',
          source: `export { value } from ${JSON.stringify(relative(join(outdir, 'members', 'left'), helper))};` },
        { out: 'members/right/runtime', file: 'members/right/stream-processor.generated.ts', source: 'export const value = 2;' },
      ];
      const { inputs } = await collectGeneratedBuildInputs(async () => {
        for (const row of rows) {
          const path = join(outdir, row.file);
          await mkdir(dirname(path), { recursive: true });
          await writeGeneratedBuildInput(path, row.source);
        }
      });
      const noop = { name: 'neutral', setup() {} };
      const result = await compileLocalHttpWithByteCache({
        options: { entryPoints: rows.map(row => ({ in: join(outdir, row.file), out: row.out })), outdir,
          outExtension: { '.js': '.mjs' }, metafile: true, bundle: true, splitting: false,
          platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
        plugins: [noop], metadataPlugin: noop,
        // typecast: the inert nominal boundary above supplies the compiler unit.
        unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
        cwd: root, baseDirectories: [root], readRoots: [root], target: 'pair', envelopeDigest: 'fixture',
        generatedInputs: inputs, layout: { family: 'reactive', generatedEntry: 'group.generated.ts' },
      });
      const output = await Promise.all(rows.map(async ({ out }) => {
        const program = join(outdir, `${out}.mjs`);
        return { program, code: await readFile(program), map: await readFile(`${program}.map`) };
      }));
      return { result, output };
    };
    const first = await launch('11111111-1111-1111-1111-111111111111');
    expect([first.result?.hit, owner.builds]).toEqual([false, 1]);
    const unchanged = await launch('22222222-2222-2222-2222-222222222222');
    expect([unchanged.result?.hit, owner.builds]).toEqual([true, 1]);
    for (const [index, current] of unchanged.output.entries()) {
      expect(current.code).toEqual(first.output[index]?.code);
      expect(current.map).toEqual(first.output[index]?.map);
      expect(Object.keys(unchanged.result?.metafile.outputs ?? {}).map(path => resolve(root, path))).toContain(current.program);
    }
    await writeFile(helper, 'export const value = 9;');
    const edited = await launch('33333333-3333-3333-3333-333333333333');
    expect([edited.result?.hit, owner.builds]).toEqual([false, 2]);
    expect(edited.output[0]?.code).toEqual(first.output[0]?.code);
    expect(edited.output[1]?.code).not.toEqual(first.output[1]?.code);
    expect(edited.output[2]?.code).toEqual(first.output[2]?.code);
  } finally {
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it('persists one exact-coordinate SDK build, uses it unchanged and invalidates an edited import', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-http-cache-driver-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  try {
    const out = join(root, 'http');
    const entrypoint = join(out, 'http.generated.ts'), outfile = join(out, 'http.mjs');
    const helper = join(out, 'helper.js');
    await mkdir(out);
    const source = "import { value } from './helper.js'; export const result = value;";
    await writeFile(entrypoint, source);
    await writeFile(helper, 'export const value = 8;');
    process.chdir(root);
    const noop = { name: 'neutral', setup() {} };
    const input = {
      options: { entryPoints: [entrypoint], outfile, metafile: true, bundle: true,
        platform: 'node', format: 'esm', sourcemap: 'external' },
      plugins: [noop, noop],
      // typecast: test-only handle, checked by the inert nominal boundary above.
      unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
      cwd: root, baseDirectories: [root, out], readRoots: [root],
      target: 'echo', envelopeDigest: 'fixture',
      generatedInputs: [{ path: entrypoint, bytes: Buffer.byteLength(source),
        digest: createHash('sha256').update(source).digest('hex') }],
    } satisfies Parameters<typeof compileLocalHttpWithByteCache>[0];
    const observation = createCompilationObservation();
    const first = await observation.run(() => compileLocalHttpWithByteCache(input));
    expect(observation.snapshot().phases).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'cache-http-stored', calls: 1 })]));
    const body = await readFile(outfile);
    const map = await readFile(outfile + '.map');
    expect([first?.hit, owner.builds]).toEqual([false, 1]);
    const unchanged = await compileLocalHttpWithByteCache(input);
    expect([unchanged?.hit, owner.builds]).toEqual([true, 1]);
    expect(unchanged?.metafile).toEqual(first?.metafile);
    expect(await readFile(outfile)).toEqual(body);
    expect(await readFile(outfile + '.map')).toEqual(map);
    await writeFile(helper, 'export const value = 9;');
    const changed = await compileLocalHttpWithByteCache(input);
    expect([changed?.hit, owner.builds]).toEqual([false, 2]);
    const changedBody = await readFile(outfile);
    expect(changedBody).not.toEqual(body);

    owner.refuseReplayClose = true;
    await expect(compileLocalHttpWithByteCache(input)).rejects.toThrow('check=close-incomplete');
    expect(owner.builds).toBe(2); // A failed join must not be treated as a cache miss.
    expect(await readFile(outfile)).toEqual(changedBody);

    await writeFile(helper, 'export const value = 10;');
    await expect(compileLocalHttpWithByteCache(input)).rejects.toThrow('check=close-incomplete');
    expect(owner.builds).toBe(3); // Miss built once, but publishes nothing without a join.
    expect(await readFile(outfile)).toEqual(changedBody);
    owner.refuseReplayClose = false;
    owner.refuseBuildSupplier = true;
    const refused = createCompilationObservation();
    const originalBuild = await refused.run(() => compileLocalHttpWithByteCache(input));
    expect([originalBuild?.hit, owner.builds]).toEqual([false, 4]);
    expect(refused.snapshot().phases).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'cache-http-build-refused', calls: 1 }),
    ]));
    expect(await readFile(outfile)).not.toEqual(changedBody);

    owner.refuseBuildSupplier = false;
    await writeFile(helper, 'export const value = 11;');
    owner.onReplayClosed = () => writeFile(join(out, 'tsconfig.json'), '{}');
    const changedConfiguration = createCompilationObservation();
    const afterReplay = await changedConfiguration.run(() => compileLocalHttpWithByteCache(input));
    expect([afterReplay?.hit, owner.builds]).toEqual([false, 5]);
    expect(changedConfiguration.snapshot().phases).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'cache-http-freshness-refused', calls: 1 }),
    ]));
  } finally {
    owner.refuseReplayClose = false;
    owner.refuseBuildSupplier = false;
    owner.onReplayClosed = async () => {};
    vi.restoreAllMocks();
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { family: 'http', generatedEntry: 'http.generated.ts' },
  { family: 'processors', generatedEntry: 'processor.generated.ts' },
  { family: 'reactive', generatedEntry: 'stream-processor.generated.ts' },
  { family: 'agents', generatedEntry: 'agent.generated.ts' },
  { family: 'lakehouse-publishers', generatedEntry: 'publisher.local.generated.ts' },
] as const)('reuses unchanged $family targets and builds only the consumer of an edited transitive input', async (layout) => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-http-sibling-cache-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  const originalReference = owner.reference;
  const originalIdentity = owner.cacheIdentity;
  try {
    const helper = join(root, 'shared.mjs');
    const leaf = join(root, 'leaf.mjs');
    const stableHelper = join(root, 'stable.mjs');
    await writeFile(helper, "export { value } from './leaf.mjs';");
    await writeFile(leaf, 'export const value = 8;');
    await writeFile(stableHelper, 'export const value = 10;');
    process.chdir(root);
    const makeTarget = async (suffix: string, target = 'echo', dependency = helper) => {
      const directory = join(root, 'runtime', 'a'.repeat(64) + '-' + suffix,
        'typekro', layout.family, target);
      await mkdir(directory, { recursive: true });
      const source = `import { value } from '${relative(directory, dependency)}'; export const result = value;`;
      const entrypoint = join(directory, layout.generatedEntry);
      const outfile = join(directory, layout.family === 'reactive' ? 'runtime.mjs' : layout.generatedEntry.replace('.generated.ts', '.mjs'));
      const { inputs } = await collectGeneratedBuildInputs(() => writeGeneratedBuildInput(entrypoint, source));
      const noop = { name: 'neutral', setup() {} };
      const input = {
        options: { entryPoints: [entrypoint], outfile, metafile: true, bundle: true,
          platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
        plugins: [noop, noop],
        // typecast: this test uses real SDK builds with the inert owner above.
        unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
        cwd: root, baseDirectories: [root], readRoots: [root],
        target, envelopeDigest: 'fixture', generatedInputs: inputs, layout,
      } satisfies Parameters<typeof compileLocalHttpWithByteCache>[0];
      return { directory, outfile, entrypoint, input };
    };
    const lookup = vi.spyOn(ArtifactBuildByteCache.prototype, 'lookupPlaced');
    const publication = vi.spyOn(ArtifactBuildByteCache.prototype, 'publishPlaced');
    const startup = async (suffix: string) => {
      const echo = await makeTarget(suffix);
      const stable = await makeTarget(suffix, 'stable', stableHelper);
      const buildsBefore = owner.builds;
      const results = await Promise.all([echo, stable].map(target => compileLocalHttpWithByteCache(target.input)));
      return { echo, stable, results, builds: owner.builds - buildsBefore };
    };
    const initial = await startup('11111111-1111-1111-1111-111111111111');
    const first = initial.echo;
    expect(initial.results.map(result => result?.hit)).toEqual([false, false]);
    expect(initial.builds).toBe(2);
    const body = await readFile(first.outfile), map = await readFile(first.outfile + '.map');
    const stableBody = await readFile(initial.stable.outfile);
    expect(await Promise.all(publication.mock.results.map(result => result.value))).toEqual([true, true]);
    await rm(first.entrypoint);
    await rm(initial.stable.entrypoint);
    owner.reference = Object.freeze({ digest: 'reopened-compiler-unit' });
    const reopened = await startup('22222222-2222-2222-2222-222222222222');
    const second = reopened.echo;
    const [fromDisk] = reopened.results;
    expect(reopened.results.map(result => result?.hit)).toEqual([true, true]);
    expect(reopened.builds).toBe(0);
    expect(await readFile(second.outfile)).toEqual(body);
    expect(await readFile(second.outfile + '.map')).toEqual(map);
    expect(await readFile(reopened.stable.outfile)).toEqual(stableBody);
    // static-import-exception: loaded inside this test's isolated scope.
    const { build } = await import('esbuild');
    const uninstrumented = await build({ ...second.input.options, absWorkingDir: root, write: false });
    expect(uninstrumented.outputFiles?.find(file => file.path === second.outfile)?.contents)
      .toEqual(new Uint8Array(body));
    expect(uninstrumented.outputFiles?.find(file => file.path === second.outfile + '.map')?.contents)
      .toEqual(new Uint8Array(map));
    expect(JSON.stringify(fromDisk?.metafile)).toBe(JSON.stringify(uninstrumented.metafile));
    const storedBody = join(root, 'http-bundle-bytes', createHash('sha256').update(body).digest('hex') + '.blob');
    const storedStat = await stat(storedBody), placedStat = await stat(second.outfile);
    expect(placedStat.ino).not.toBe(storedStat.ino);
    expect([storedStat.nlink, placedStat.nlink]).toEqual([1, 1]);
    await writeFile(second.outfile, 'independent runtime output');
    expect(await readFile(storedBody)).toEqual(body);
    await writeFile(leaf, 'export const value = 9;');
    owner.reference = Object.freeze({ digest: 'changed-input-compiler-unit' });
    const edited = await startup('33333333-3333-3333-3333-333333333333');
    expect(edited.results.map(result => result?.hit)).toEqual([false, true]);
    expect(edited.builds).toBe(1);
    expect(await readFile(edited.echo.outfile)).not.toEqual(body);
    expect(await readFile(edited.stable.outfile)).toEqual(stableBody);

    owner.cacheIdentity = 'changed-build-cache-unit';
    const differentCompiler = await makeTarget('55555555-5555-5555-5555-555555555555');
    expect([(await compileLocalHttpWithByteCache(differentCompiler.input))?.hit, owner.builds]).toEqual([false, 4]);

    // Even when bytes and the last record still match, unsupported implicit
    // configuration must return control to the ordinary emitter.
    await writeFile(join(root, 'tsconfig.json'), '{}');
    const configured = await makeTarget('44444444-4444-4444-4444-444444444444');
    const diagnostic = createCompilationObservation();
    expect(await diagnostic.run(() => compileLocalHttpWithByteCache(configured.input))).toBeUndefined();
    expect(diagnostic.snapshot().phases).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'cache-http-config-unavailable', calls: 1 }),
    ]));
    expect(owner.builds).toBe(4);
    expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(5);
  } finally {
    owner.reference = originalReference;
    owner.cacheIdentity = originalIdentity;
    vi.restoreAllMocks();
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it('learns a bundled dependency directory omitted by discovery and fences it in the next generation', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-http-input-dirs-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  try {
    const dependency = join(root, 'node_modules', 'neutral-dep');
    const direct = join(dependency, 'direct'), transitive = join(dependency, 'transitive');
    await mkdir(direct, { recursive: true });
    await mkdir(transitive);
    await writeFile(join(dependency, 'package.json'), JSON.stringify({
      name: 'neutral-dep', type: 'module', exports: './direct/index.js',
    }));
    await writeFile(join(direct, 'index.js'), "export { value } from '../transitive/helper.js';");
    const helper = join(transitive, 'helper.js');
    await writeFile(helper, 'export const value = 8;');
    process.chdir(root);
    const generation = async (digit: string) => {
      const directory = join(root, 'runtime', 'a'.repeat(64) + '-' + digit.repeat(8) + '-1111-1111-1111-111111111111',
        'typekro', 'http', 'echo');
      await mkdir(directory, { recursive: true });
      const entrypoint = join(directory, 'http.generated.ts'), outfile = join(directory, 'http.mjs');
      const source = "export { value } from 'neutral-dep';";
      await writeFile(entrypoint, source);
      const noop = { name: 'neutral', setup() {} };
      const input = {
        options: { entryPoints: [entrypoint], outfile, metafile: true, bundle: true,
          platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
        plugins: [noop, noop],
        // typecast: test-only handle for the real SDK and filesystem boundary.
        unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
        cwd: root, baseDirectories: [root, direct], readRoots: [root],
        target: 'echo', envelopeDigest: 'fixture',
        generatedInputs: [{ path: entrypoint, bytes: Buffer.byteLength(source),
          digest: createHash('sha256').update(source).digest('hex') }],
      } satisfies Parameters<typeof compileLocalHttpWithByteCache>[0];
      const observation = createCompilationObservation();
      const result = await observation.run(() => compileLocalHttpWithByteCache(input));
      return { result, outfile, phases: observation.snapshot().phases };
    };
    const first = await generation('1');
    expect([first.result?.hit, owner.builds]).toEqual([false, 1]);
    expect(first.phases).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'cache-http-directories-refused' })]));
    const body = await readFile(first.outfile);

    const second = await generation('2');
    expect([second.result?.hit, owner.builds]).toEqual([false, 2]);
    expect(second.phases).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'cache-http-stored' })]));
    expect(await readFile(second.outfile)).toEqual(body);
    const lookup = vi.spyOn(ArtifactBuildByteCache.prototype, 'lookupPlaced');
    const unchanged = await generation('3');
    const lookupResult = await lookup.mock.results[0]?.value;
    lookup.mockRestore();
    expect([unchanged.result?.hit, owner.builds], lookupResult?.hit === false ? lookupResult.reason : undefined).toEqual([true, 2]);
    expect(await readFile(unchanged.outfile)).toEqual(body);

    await writeFile(helper, 'export const value = 9;');
    const edited = await generation('4');
    expect([edited.result?.hit, owner.builds]).toEqual([false, 3]);
    expect(await readFile(edited.outfile)).not.toEqual(body);

    await writeFile(join(transitive, 'tsconfig.json'), '{}');
    const configured = await generation('5');
    expect([configured.result?.hit, owner.builds]).toEqual([false, 4]);
    expect(configured.phases).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'cache-http-directories-refused' })]));
  } finally {
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the first complete SDK output when an HTTP import emits CSS siblings', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-local-http-css-');
  const initialCwd = process.cwd();
  owner.processRoot = root;
  owner.builds = 0;
  const publication = vi.spyOn(ArtifactBuildByteCache.prototype, 'publishPlaced');
  try {
    const entrypoint = join(root, 'http.generated.ts'), outfile = join(root, 'http.mjs');
    const source = "import './extra.css'; export const result = 1;";
    await writeFile(entrypoint, source);
    await writeFile(join(root, 'extra.css'), 'body { color: red; }');
    process.chdir(root);
    const started = vi.fn();
    const input = {
      options: { entryPoints: [entrypoint], outfile, metafile: true, bundle: true,
        platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
      plugins: [{ name: 'neutral', setup(build) { build.onStart(started); } }, { name: 'workspace', setup() {} }],
      // typecast: test-only nominal handle for the real SDK output boundary.
      unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
      cwd: root, baseDirectories: [root], readRoots: [root],
      target: 'echo', envelopeDigest: 'fixture',
      generatedInputs: [{ path: entrypoint, bytes: Buffer.byteLength(source),
        digest: createHash('sha256').update(source).digest('hex') }],
    } satisfies Parameters<typeof compileLocalHttpWithByteCache>[0];
    const observation = createCompilationObservation();
    const result = await observation.run(() => compileLocalHttpWithByteCache(input));
    expect(observation.snapshot().phases).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'cache-http-layout-refused', calls: 1 })]));
    expect(result?.hit).toBe(false);
    expect(owner.builds).toBe(1);
    expect(started).toHaveBeenCalledOnce();
    expect(publication).not.toHaveBeenCalled();

    // static-import-exception: loaded inside this test's isolated scope.
    const { build } = await import('esbuild');
    const expected = await build({ ...input.options, absWorkingDir: root, write: false });
    expect(expected.outputFiles?.map(file => relative(root, file.path)).sort())
      .toEqual(['http.css', 'http.css.map', 'http.mjs', 'http.mjs.map']);
    for (const file of expected.outputFiles ?? []) {
      expect(await readFile(file.path)).toEqual(Buffer.from(file.contents));
    }
    expect(JSON.stringify(result?.metafile)).toBe(JSON.stringify(expected.metafile));
  } finally {
    vi.restoreAllMocks();
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});

it('reuses a Local gateway across output generations and invalidates each consumed dependency dimension', async () => {
  const root = await neutralBuildCacheDirectory('local-http', 'neutral-gateway-build-memo-');
  const initialCwd = process.cwd();
  const originalIdentity = owner.cacheIdentity;
  owner.processRoot = root;
  owner.builds = 0;
  const facade = join(root, 'facade.mjs');
  // typecast: This inert graph is bound by the real reactive owner. No
  // graph operations, product modules or runtime authority are selected.
  const graph = { nodes: [] } as unknown as ApplicationGraph;
  process.chdir(root);
  const reactive = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: facade });
  try {
    const firstLeaf = join(root, 'first.mjs'), secondLeaf = join(root, 'second.mjs');
    await writeFile(facade, "export { value } from 'chosen-leaf';");
    await writeFile(firstLeaf, 'export const value = 1;');
    await writeFile(secondLeaf, 'export const value = 2;');
    let selectedLeaf = firstLeaf;
    const metadataPlugin = { name: 'neutral-metadata', setup() {} };
    const resolutionPlugin = {
      name: 'neutral-resolution',
      setup(build: import('esbuild').PluginBuild) {
        build.onResolve({ filter: /^chosen-leaf$/ }, () => ({ path: selectedLeaf }));
      },
    };
    const member = Object.freeze({ handlerSource: '() => 1' });
    const key = localQueryCallbackModuleName('query.neutral');
    const emit = async (index: number, warm = false, body: string = member.handlerSource) => {
      const id = String(index).repeat(8) + '-1111-1111-1111-111111111111';
      const directory = join(localDevQueryStageDirectory(join(root, 'runtime', 'a'.repeat(64) + '-' + id)), 'echo');
      await mkdir(directory, { recursive: true });
      const link = prepareLocalQueryMemberLink(member, key, body, [], undefined, body);
      if (!link) throw Error('NEUTRAL_MEMBER_LINK_REQUIRED');
      const source = `export { value } from '${relative(directory, facade)}';\n${link.source}`;
      const entrypoint = join(directory, 'gateway.generated.ts'), outfile = join(directory, 'runtime.mjs');
      const { inputs } = await collectGeneratedBuildInputs(() => writeLocalDevReactiveGeneratedInput(entrypoint, source, false));
      const result = await compileLocalHttpWithByteCache({
        options: { entryPoints: [entrypoint], outfile, metafile: true, bundle: true,
          platform: 'node', format: 'esm', minify: true, sourcemap: 'external', sourcesContent: false },
        plugins: [metadataPlugin, resolutionPlugin], metadataPlugin,
        // typecast: real SDK/disk path with the inert nominal compiler unit above.
        unit: owner.unit as unknown as Parameters<typeof compileLocalHttpWithByteCache>[0]['unit'],
        cwd: root, baseDirectories: [root], readRoots: [root], target: 'echo', envelopeDigest: 'neutral-envelope',
        layout: { family: 'reactive', generatedEntry: 'gateway.generated.ts' },
        generatedInputs: inputs,
        ...(warm ? {
          emit: (options: Parameters<typeof buildReactive>[0]) => buildReactive(options, graph, facade, true, true),
          assertWritable: assertLocalDevReactiveWriterWritable,
        } : {}),
      });
      const base = await readFile(outfile, 'utf8');
      return { hit: result?.hit, output: linkLocalQueryMembers(base, [link.link]), inputFingerprint: result?.inputFingerprint };
    };
    const initial = await emit(1);
    expect([initial.hit, owner.builds]).toEqual([false, 1]);
    expect(initial.inputFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(await reactive.run(() => emit(2, true))).toEqual({ ...initial, hit: true });
    expect(owner.builds).toBe(1);
    expect(reactive.observation().builds).toBe(0);
    const linkedEdit = await reactive.run(() => emit(0, true, '() => 2'));
    expect(linkedEdit.hit).toBe(true);
    expect(linkedEdit.inputFingerprint).toBe(initial.inputFingerprint);
    expect(linkedEdit.output).not.toBe(initial.output);
    expect(reactive.observation().builds).toBe(0);
    await writeFile(firstLeaf, 'export const value = 3;');
    const edited = await reactive.run(() => emit(3, true));
    expect([edited.hit, owner.builds, reactive.observation().builds]).toEqual([false, 1, 1]);
    expect(edited.output).not.toEqual(initial.output);
    expect(edited.inputFingerprint).not.toEqual(initial.inputFingerprint);
    expect(await emit(4)).toEqual({ ...edited, hit: true });
    // Resolver choice changes without edits to either target or the importer.
    selectedLeaf = secondLeaf;
    const rebound = await emit(5);
    expect([rebound.hit, owner.builds]).toEqual([false, 2]);
    expect(rebound.output).not.toEqual(edited.output);
    owner.cacheIdentity = 'neutral-changed-gateway-unit';
    expect((await emit(6)).hit).toBe(false);
    expect(owner.builds).toBe(3);
    // typecast: the test's inert nominal owner supplies the real memo boundary.
    const unit = owner.unit as unknown as Parameters<typeof withLocalArtifactBuildMemoUnit>[0];
    const checks = owner.unitChecks;
    await withLocalArtifactBuildMemoUnit(unit, async () => {
      expect((await emit(7)).hit).toBe(true);
      expect((await emit(8)).hit).toBe(true);
    });
    expect(owner.unitChecks - checks).toBe(2);
    owner.refuseUnitAt = owner.unitChecks + 2;
    await expect(withLocalArtifactBuildMemoUnit(unit, async () => emit(9))).rejects.toThrow('NEUTRAL_UNIT_CHANGED');
  } finally {
    owner.cacheIdentity = originalIdentity;
    owner.refuseUnitAt = -1;
    await reactive.close();
    process.chdir(initialCwd);
    await rm(root, { recursive: true, force: true });
  }
});
