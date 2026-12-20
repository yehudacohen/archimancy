import { generatedNodeRuntimeMainFields, generatedReactiveDependencies, generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { build, transform } from 'esbuild';
import { describe, expect, it } from 'vitest';

const exec = promisify(execFile);

describe('generated runtime dependency roots', () => {
  it.each([
    ['ordinary', (root: string) => join(root, 'node_modules/@archimancy/compiler')],
    ['Bun isolated', (root: string) => join(root, 'node_modules/.bun/compiler-fixture/node_modules/@archimancy/compiler')],
  ])('resolves compiler-owned dependencies in the %s layout', async (_layout, compilerPath) => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-generated-dependency-'));
    try {
      const compiler = compilerPath(root);
      const dependency = join(dirname(compiler), 'runtime-fixture');
      const helper = join(compiler, 'dist/node-module-resolution.mjs');
      const generated = join(root, 'generated/runtime.mjs');
      await mkdir(dirname(helper), { recursive: true });
      await mkdir(dependency, { recursive: true });
      await mkdir(dirname(generated), { recursive: true });
      await writeFile(join(dependency, 'package.json'), JSON.stringify({
        name: '@archimancy/runtime-fixture', type: 'module', exports: './implementation.mjs',
      }));
      await writeFile(join(dependency, 'implementation.mjs'), "export const sentinel = 'owned';\n");
      const source = await readFile(new URL('../src/node-module-resolution.ts', import.meta.url), 'utf8');
      await writeFile(helper, (await transform(source, { loader: 'ts', format: 'esm' })).code);
      await writeFile(generated, "import { sentinel } from '@archimancy/runtime-fixture'; export { sentinel };\n");
      const probe = join(compiler, 'dist/probe.mjs');
      await writeFile(probe, `
import { createRequire } from 'node:module';
import { generatedRuntimeNodePaths } from './node-module-resolution.mjs';
console.log(JSON.stringify({
  dependency: createRequire(import.meta.url).resolve('@archimancy/runtime-fixture'),
  nodePaths: generatedRuntimeNodePaths(${JSON.stringify(root)}),
}));
`);
      const { stdout } = await exec(process.execPath, [probe], { cwd: root });
      // typecast: The controlled probe emits this exact JSON record for the fixture assertion.
      const observed = JSON.parse(stdout) as { dependency: string; nodePaths: string[] };
      expect(observed.dependency).toBe(await realpath(join(dependency, 'implementation.mjs')));
      expect(observed.nodePaths).toContain(await realpath(dirname(dirname(dependency))));
      const result = await build({ entryPoints: [generated], absWorkingDir: root,
        bundle: true, write: false, platform: 'node', format: 'esm',
        nodePaths: observed.nodePaths, logLevel: 'silent',
      });
      expect(Buffer.from(result.outputFiles[0]?.contents ?? []).toString()).toContain('owned');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it.each([
  ['ordinary', 'node_modules/@archimancy/compiler'],
  ['Bun isolated', 'node_modules/.bun/compiler-fixture/node_modules/@archimancy/compiler'],
])('preserves nested application dependency resolution before %s compiler dependencies', async (_layout, layout) => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-generated-nested-dependency-'));
  try {
    const compiler = join(root, 'tooling', layout), project = join(root, 'application');
    const sourceDirectory = join(project, 'src', 'server');
    const generated = join(root, 'detached-output', 'runtime.mjs');
    const helper = join(compiler, 'dist', 'node-module-resolution.mjs');
    const applicationOnly = join(project, 'node_modules/@archimancy/application-fixture');
    const applicationShared = join(project, 'node_modules/@archimancy/shared-fixture');
    const compilerShared = join(dirname(dirname(compiler)), '@archimancy/shared-fixture');
    const dependencies: readonly (readonly [string, string])[] = [[applicationOnly, 'application-only'], [applicationShared, 'application-priority'], [compilerShared, 'compiler-priority']];
    for (const [path, value] of dependencies) {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'package.json'), JSON.stringify({ type: 'module', exports: './index.mjs' }));
      await writeFile(join(path, 'index.mjs'), `export const value = ${JSON.stringify(value)};`);
    }
    await mkdir(dirname(helper), { recursive: true });
    await mkdir(sourceDirectory, { recursive: true });
    await mkdir(dirname(generated), { recursive: true });
    await writeFile(helper, (await transform(await readFile(new URL('../src/node-module-resolution.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'esm' })).code);
    await writeFile(generated, "import { value as only } from '@archimancy/application-fixture'; import { value as shared } from '@archimancy/shared-fixture'; export { only, shared };\n");
    const probe = join(compiler, 'dist', 'probe.mjs');
    await writeFile(probe, `import { createRequire } from 'node:module';
import { generatedRuntimeNodePaths } from './node-module-resolution.mjs';
const sourceRequire = createRequire(${JSON.stringify(join(sourceDirectory, 'authored.mjs'))});
console.log(JSON.stringify({ dependency: sourceRequire.resolve('@archimancy/application-fixture'), nodePaths: generatedRuntimeNodePaths(${JSON.stringify(sourceDirectory)}) }));`);
    const { stdout } = await exec(process.execPath, [probe], { cwd: root, timeout: 10_000, maxBuffer: 64 * 1024 });
    // typecast: This own fixture emits only the declared normal Node lookup result and path list.
    const observed = JSON.parse(stdout) as { dependency: string; nodePaths: string[] };
    expect(observed.dependency).toBe(await realpath(join(applicationOnly, 'index.mjs')));
    const result = await build({ entryPoints: [generated], absWorkingDir: root, bundle: true,
      write: false, platform: 'node', format: 'esm', nodePaths: observed.nodePaths, logLevel: 'silent' });
    const bytes = Buffer.from(result.outputFiles[0]?.contents ?? []).toString();
    expect(bytes).toContain('application-only');
    expect(bytes).toContain('application-priority');
    expect(bytes).not.toContain('compiler-priority');
    expect(observed.nodePaths.filter(path => path.endsWith('/node_modules/node_modules'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves the selected same-version runtime for a detached generated bundle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-generated-cohort-'));
  const incidental = join(root, 'incidental');
  const selected = join(root, 'selected');
  const entry = join(root, 'generated', 'worker.mjs');
  try {
    for (const [application, source] of [
      [incidental, 'export const legacy = true;'],
      [selected, 'export const createSelectedRuntime = () => "selected-fixture";'],
    ] as const) {
      const runtime = join(application, 'node_modules', '@neutral', 'runtime');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'package.json'), JSON.stringify({
        name: '@neutral/runtime', version: '0.1.0', type: 'module', exports: { './sql': './sql.mjs' },
      }));
      await writeFile(join(runtime, 'sql.mjs'), source);
    }
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(entry, 'export { createSelectedRuntime } from "@neutral/runtime/sql";');
    const bundle = (root: string) => build({
      absWorkingDir: incidental, entryPoints: [entry], nodePaths: [...generatedRuntimeNodePaths(root)],
      bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
    });
    await expect(bundle(incidental)).rejects.toThrow(/No matching export.*createSelectedRuntime/u);
    const result = await bundle(selected);
    expect(result.outputFiles[0]?.text).toContain('selected-fixture');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['detached', 'caller-owned', 'symlinked'])('uses the selected application for generated framework imports (%s output)', async layout => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-generated-reactive-resolution-')));
  try {
    const caller = join(root, 'caller');
    const selected = join(root, 'selected');
    const authored = join(selected, 'src', 'query.mjs');
    const outputDirectory = join(layout === 'detached' ? root : caller, 'output');
    const generated = join(outputDirectory, 'gateway.generated.mjs');
    const specifier = '@archimancy/archimancy/query-runtime';
    for (const [project, version, marker] of [[caller, '0.8.0', 'caller-legacy'], [selected, '0.1.0', 'selected-snapshot-only']] as const) {
      const runtime = join(project, 'node_modules', '@archimancy', 'archimancy');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'package.json'), JSON.stringify({
        name: '@archimancy/archimancy', version, type: 'module', exports: { './query-runtime': { import: './runtime.mjs', require: './legacy.cjs' } },
      }));
      await writeFile(join(runtime, 'runtime.mjs'), `export const marker = ${JSON.stringify(marker)};`);
      await writeFile(join(runtime, 'legacy.cjs'), `exports.marker = ${JSON.stringify(`${marker}-require`)};`);
    }
    await mkdir(dirname(authored), { recursive: true });
    await mkdir(dirname(generated), { recursive: true });
    await writeFile(authored, `export { marker } from ${JSON.stringify(specifier)};`);
    const callerModule = join(caller, 'ordinary.mjs');
    await writeFile(callerModule, `export { marker } from ${JSON.stringify(specifier)};`);
    await writeFile(generated, `export { marker as generated } from ${JSON.stringify(specifier)};
export { marker as authored } from ${JSON.stringify(authored)};
export { marker as incidental } from ${JSON.stringify(callerModule)};`);
    let selectedEntry = authored;
    let generatedEntry = generated;
    if (layout === 'symlinked') {
      const selectedAlias = join(caller, 'selected-alias');
      const outputAlias = join(root, 'output-alias');
      await symlink(selected, selectedAlias);
      await symlink(outputDirectory, outputAlias);
      selectedEntry = join(selectedAlias, 'src', 'query.mjs');
      generatedEntry = join(outputAlias, 'gateway.generated.mjs');
    }
    const dependencies = await generatedReactiveDependencies(selectedEntry, [generatedEntry]);
    const bundle = (nodePaths: string[], plugins: Parameters<typeof build>[0]['plugins'] = []) => build({
      entryPoints: [generatedEntry], absWorkingDir: caller, nodePaths, plugins,
      bundle: true, write: false, format: 'esm', platform: 'node', metafile: true, logLevel: 'silent',
    });
    const legacy = await bundle([...generatedRuntimeNodePaths(caller)]);
    const read = async ({ outputFiles }: typeof legacy): Promise<unknown> => {
      const source = outputFiles?.[0];
      if (!source) throw new Error('Missing neutral gateway output');
      // static-import-exception: loads a module generated during this test.
      return import(`data:text/javascript;base64,${Buffer.from(source.contents).toString('base64')}`);
    };
    expect(await read(legacy)).toMatchObject({ generated: 'caller-legacy', authored: 'selected-snapshot-only', incidental: 'caller-legacy' });
    const corrected = await bundle(dependencies.nodePaths, [dependencies.plugin]);
    expect(await read(corrected)).toMatchObject({ generated: 'selected-snapshot-only', authored: 'selected-snapshot-only', incidental: 'caller-legacy' });
    if (layout !== 'detached') {
      expect(await read(await bundle(dependencies.nodePaths))).toMatchObject({ generated: 'caller-legacy', authored: 'selected-snapshot-only' });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('runs portable generated Node gateway JSON with bundled ESM vendor internals', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-generated-node-vendor-')));
  try {
    const entry = join(root, 'entry.ts'), output = join(root, 'portable', 'runtime.mjs');
    await mkdir(dirname(output));
    await writeFile(entry, `import { parseUnambiguousGatewayJson as parse } from ${JSON.stringify(resolve('packages/archimancy/src/gateway-json.ts'))};
const value = parse('{"valid":1}');
let rejected = false; try { parse('{"key":1,"key":2}'); } catch { rejected = true; }
if (value.valid !== 1 || !rejected) throw new Error('Gateway JSON contract failed');
console.log('portable gateway JSON passed');`);
    await build({ entryPoints: [entry], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      mainFields: generatedNodeRuntimeMainFields(),
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
    const bytes = await readFile(output, 'utf8');
    expect(bytes).not.toMatch(/(?:from|import\()\s*["']file:/u);
    const result = await exec(process.execPath, [output], { cwd: dirname(output) });
    expect(result.stdout.trim()).toBe('portable gateway JSON passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});
