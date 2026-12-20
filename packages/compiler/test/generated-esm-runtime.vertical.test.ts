import { createHash } from 'node:crypto';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { generatedEsmGlobalDefinitions } from '../src/node-module-resolution.js';
import { pathToFileURL } from 'node:url';
import { nativeRuntimePackagePlugin } from '../src/pipeline/runtime-entrypoint.js';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from './fixtures/native-package.js';
const exec = promisify(execFile);

it('emitted ESM keeps native ESM probes absent and real CommonJS wrapper exports intact on Node and Bun', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-esm-format-'));
  try {
    await writeFile(join(root, 'probe.mjs'), `import { basename } from 'node:path';
var freeExports = typeof exports == 'object' && exports && !exports.nodeType && exports;
var freeModule = freeExports && typeof module == 'object' && module && !module.nodeType && module;
export const native = freeModule && freeModule.exports === freeExports;
export const name = basename('/neutral');`);
    await writeFile(join(root, 'legacy.cjs'), "module.exports = { sentinel: 'wrapped-commonjs' };\n");
    await writeFile(join(root, 'entry.mjs'), `import { native, name } from './probe.mjs'; import legacy from './legacy.cjs';
if(native || name !== 'neutral' || legacy.sentinel !== 'wrapped-commonjs') throw new Error('FORMAT_CONTRACT_INVALID');
console.log('esm-and-commonjs-qualified');`);
    const output = join(root, 'emitted.mjs');
    await build({ entryPoints: [join(root, 'entry.mjs')], outfile: output, bundle: true, format: 'esm', platform: 'node',
      target: 'node22', minify: true, define: generatedEsmGlobalDefinitions() });
    await assertLocalRuntimeEntrypoint({ workload: 'agent.neutral', source: output, digest: `sha256:${createHash('sha256').update(await readFile(output)).digest('hex')}` });
    for (const executable of [process.execPath, ...[process.env.ARCHIMANCY_TEST_BUN, process.env.ARCHIMANCY_TEST_BUN_COMPAT].filter((value): value is string => Boolean(value))]) {
      const result = await exec(executable, [output], { env: {}, cwd: root, timeout: 10_000 });
      expect(result.stdout.trim()).toBe('esm-and-commonjs-qualified');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps import and require bound to the installed tree and refuses to ship host binaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-import-'));
  try {
    const installation = join(root, 'installation');
    const { loader } = await installNativeFixture(installation);
    const entrypoint = join(installation, 'entry.mjs');
    const output = join(root, 'isolated-output/runtime.mjs');
    await writeFile(entrypoint, `import { value } from ${JSON.stringify(nativeFixtureName)};
const legacy = require(${JSON.stringify(nativeFixtureName)});
console.log(value, legacy.value);`);
    const options = { entryPoints: [entrypoint], outfile: output, bundle: true, platform: 'node', format: 'esm',
      metafile: true, logLevel: 'silent',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    } satisfies import('esbuild').BuildOptions;
    const result = await build({ ...options, plugins: [nativeRuntimePackagePlugin('local')] });
    expect(Object.values(result.metafile?.outputs ?? {}).flatMap(entry => entry.imports)).toContainEqual(
      expect.objectContaining({ path: pathToFileURL(await realpath(join(loader, 'index.cjs'))).href, external: true }));
    const started = await exec(process.execPath, [output], { env: {}, cwd: root, timeout: 10_000 });
    expect(started.stdout.trim()).toBe(`${nativeFixtureValue} ${nativeFixtureValue}`);
    await expect(build({ ...options, write: false, plugins: [nativeRuntimePackagePlugin('kubernetes')] }))
      .rejects.toThrow(`NATIVE_RUNTIME_IMAGE_INSTALLATION_REQUIRED: package=${nativeFixtureName}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves a generated import from the application when its output tree contains another install', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-owner-'));
  try {
    const application = join(root, 'application');
    const staged = join(root, 'staged');
    const { loader } = await installNativeFixture(application);
    const { payload } = await installNativeFixture(staged);
    await writeFile(join(payload, `${process.platform}-${process.arch}.fixture`), 'shadow');
    const entrypoint = join(staged, 'worker.generated.mjs');
    const output = join(staged, 'worker.mjs');
    await writeFile(entrypoint, `import { value } from ${JSON.stringify(nativeFixtureName)}; console.log(value);`);
    await build({ entryPoints: [entrypoint], outfile: output, bundle: true, platform: 'node', format: 'esm',
      plugins: [nativeRuntimePackagePlugin('local', join(application, 'app.ts'))] });
    expect(await readFile(output, 'utf8')).toContain(pathToFileURL(await realpath(join(loader, 'index.cjs'))).href);
    const started = await exec(process.execPath, [output], { env: {}, cwd: staged, timeout: 10_000 });
    expect(started.stdout.trim()).toBe(nativeFixtureValue);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['binding.gyp', 'prebuilds/platform.node'])('recognizes %s without a platform dependency', async member => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-layout-'));
  try {
    const owner = join(root, 'installation');
    const pkg = join(owner, 'node_modules', 'neutral-native');
    const path = join(pkg, member);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '');
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'neutral-native', main: 'index.cjs' }));
    await writeFile(join(pkg, 'index.cjs'), 'module.exports = __dirname;');
    const result = await build({ stdin: { contents: "import location from 'neutral-native'; console.log(location);", resolveDir: owner },
      bundle: true, platform: 'node', format: 'esm', write: false, plugins: [nativeRuntimePackagePlugin('local')] });
    expect(result.outputFiles[0]?.text).toContain(pathToFileURL(await realpath(join(pkg, 'index.cjs'))).href);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps an installed facade package external when it dynamically imports a direct native dependency', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-facade-'));
  try {
    const installation = join(root, 'installation');
    await installNativeFixture(installation);
    const facade = join(installation, 'node_modules', '@neutral/dynamic-native-facade');
    await mkdir(facade, { recursive: true });
    await writeFile(join(facade, 'package.json'), JSON.stringify({
      name: '@neutral/dynamic-native-facade', version: '1.0.0', type: 'module', main: 'index.mjs',
      dependencies: { [nativeFixtureName]: '1.0.0' },
    }));
    const [scope, pkg] = nativeFixtureName.split('/');
    await writeFile(join(facade, 'index.mjs'),
      `export async function load() { const loaded = await import([${JSON.stringify(scope)}, ${JSON.stringify(pkg)}].join('/')); return loaded.value; }\n`);
    const entrypoint = join(installation, 'entry.mjs');
    const output = join(root, 'isolated-output/runtime.mjs');
    await writeFile(entrypoint, "import { load } from '@neutral/dynamic-native-facade'; console.log(await load());\n");
    const options = { entryPoints: [entrypoint], outfile: output, bundle: true, platform: 'node', format: 'esm',
      metafile: true, logLevel: 'silent' } satisfies import('esbuild').BuildOptions;
    const result = await build({ ...options, plugins: [nativeRuntimePackagePlugin('local')] });
    expect(Object.values(result.metafile?.outputs ?? {}).flatMap(entry => entry.imports)).toContainEqual(
      expect.objectContaining({ path: pathToFileURL(await realpath(join(facade, 'index.mjs'))).href, external: true }));
    const started = await exec(process.execPath, [output], { env: {}, cwd: root, timeout: 10_000 });
    expect(started.stdout.trim()).toBe(nativeFixtureValue);
    await expect(build({ ...options, write: false, plugins: [nativeRuntimePackagePlugin('kubernetes')] }))
      .rejects.toThrow('NATIVE_RUNTIME_IMAGE_INSTALLATION_REQUIRED: package=@neutral/dynamic-native-facade');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('accepts guarded CommonJS probes but refuses free access and missing imports without execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-entrypoint-refusals-'));
  try {
    const source = join(root, 'entry.mjs');
    const check = async (code: string) => {
      await writeFile(source, code);
      return assertLocalRuntimeEntrypoint({ workload: 'runtime:agent:neutral', source,
        digest: `sha256:${createHash('sha256').update(code).digest('hex')}` });
    };
    await expect(check(`import { basename } from 'node:path';
var freeExports = typeof exports == 'object' && exports && !exports.nodeType && exports;
var freeModule = freeExports && typeof module == 'object' && module && !module.nodeType && module;
console.log(freeModule && freeModule.exports === freeExports, basename('/neutral'));`))
      .resolves.toBeUndefined();
    await expect(check('console.log(module.exports);'))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED: workload=runtime:agent:neutral specifier=module/exports');
    await expect(check("import '@neutral/missing'; throw new Error('MUST_NOT_EXECUTE');"))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=runtime:agent:neutral specifier=@neutral/missing');
    await expect(check("import { basename } from 'node:path'; throw new Error('MUST_NOT_EXECUTE');"))
      .resolves.toBeUndefined();
    await expect(check("const object = {module: 1, exports: 2}; function legacy(module, exports) {module.exports = exports;} throw new Error('MUST_NOT_EXECUTE');"))
      .resolves.toBeUndefined();
    await expect(check("import {" )).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
    await writeFile(source, 'export const changed = true;');
    await expect(assertLocalRuntimeEntrypoint({ workload: 'neutral', source, digest: `sha256:${'0'.repeat(64)}` }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});
