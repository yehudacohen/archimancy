import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { afterEach, expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { absoluteExternalPackagePlugin, bundleApplicationCompositionRuntimeEntrypoint } from '../src/pipeline/runtime-entrypoint.js';

const directories: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function fixture() {
  const root = resolve('.archimancy-tmp');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'vendor-resolution-'));
  directories.push(directory);
  return { directory, entrypoint: join(directory, 'application.ts') };
}

it('discovers an authored application using the real UMD parser without relocating its relative requires', async () => {
  const { directory, entrypoint } = await fixture();
  await writeFile(entrypoint, `
    import { app, applicationGraphFor } from '@archimancy/archimancy';
    import { visit } from 'jsonc-parser';
    let properties = 0;
    visit('{"first": 1, "second": {"nested": true}}', { onObjectProperty() { properties++; } });
    const application = app('umd-parser-' + properties);
    export const composition = application.composition;
    export const applicationName = applicationGraphFor(composition)?.metadata.name;
  `);
  const direct = await discoverApplicationGraphWithExports(entrypoint);
  expect(direct.ok ? direct.value.graph.metadata.name : direct.error).toBe('umd-parser-3');

  const output = await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, join(directory, 'runtime.mjs'));
  expect(await readFile(output, 'utf8')).not.toContain('const formatter = require("./impl/format")');
  const loaded = await execFileAsync(process.execPath, [
    '--input-type=module', '--eval',
    'const { applicationName } = await import(process.argv[1]); if (applicationName !== "umd-parser-3") process.exitCode = 2;',
    pathToFileURL(output).href,
  ]);
  expect(loaded.stdout).toBe('');
}, 60_000);

it('preserves bare and node-prefixed builtins through authored discovery and the deployed Node module', async () => {
  const { directory, entrypoint } = await fixture();
  await writeFile(entrypoint, `
    import { app } from '@archimancy/archimancy';
    import { existsSync } from 'fs';
    import { existsSync as prefixedExists } from 'node:fs';
    import { readFile } from 'fs/promises';
    import { readFile as prefixedRead } from 'node:fs/promises';
    import { basename } from 'path';
    import { basename as prefixedBase } from 'node:path';
    import { EventEmitter } from 'events';
    export const compatible = existsSync === prefixedExists && readFile === prefixedRead
      && basename === prefixedBase && basename('parent/leaf') === 'leaf'
      && new EventEmitter().listenerCount('fixture') === 0;
    export const composition = app(compatible ? 'builtin-compatible' : 'builtin-broken').composition;
  `);
  const discovered = await discoverApplicationGraphWithExports(entrypoint);
  expect(discovered.ok ? discovered.value.graph.metadata.name : discovered.error).toBe('builtin-compatible');
  const output = await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, join(directory, 'runtime.mjs'));
  const loaded = await execFileAsync(process.execPath, [
    '--input-type=module', '--eval',
    'const { compatible } = await import(process.argv[1]); if (!compatible) process.exitCode = 2;',
    pathToFileURL(output).href,
  ]);
  expect(loaded.stdout).toBe('');
}, 60_000);

it('anchors a real UMD dependency reached through an absolute-file framework barrel', async () => {
  const { directory, entrypoint } = await fixture();
  const parser = createRequire(import.meta.url).resolve('jsonc-parser');
  const barrel = join(directory, 'parser-barrel.ts');
  await writeFile(barrel, `export { visit } from ${JSON.stringify(parser)};`);
  await writeFile(entrypoint, `
    import { app } from '@archimancy/archimancy';
    import { visit } from './parser-barrel';
    let count = 0;
    visit('{"one": 1, "two": 2}', { onObjectProperty() { count++; } });
    export const composition = app('absolute-vendor-' + count).composition;
  `);
  const discovered = await discoverApplicationGraphWithExports(entrypoint);
  expect(discovered.ok ? discovered.value.graph.metadata.name : discovered.error).toBe('absolute-vendor-2');
  const runtime = await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, join(directory, 'runtime.mjs'));
  const result = await execFileAsync(process.execPath, ['--input-type=module', '--eval',
    'await import(process.argv[1]);', pathToFileURL(runtime).href]);
  expect(result.stderr).not.toContain('Cannot find module');
}, 60_000);

it('preserves builtin aliases, explicitly external packages and virtual resolver namespaces', async () => {
  const { directory, entrypoint } = await fixture();
  const vendor = join(directory, 'node_modules', '@example', 'external-vendor');
  await mkdir(vendor, { recursive: true });
  await writeFile(join(vendor, 'package.json'), JSON.stringify({ name: '@example/external-vendor', main: './index.cjs' }));
  await writeFile(join(vendor, 'index.cjs'), 'exports.value = "external-value";');
  await writeFile(entrypoint, `
    import { existsSync } from 'filesystem-alias';
    import { readFile } from 'promises-alias';
    import { basename } from 'path-alias';
    import { value } from 'external-alias';
    import { value as virtualValue } from 'virtual-fixture';
    export const compatible = typeof existsSync === 'function' && typeof readFile === 'function'
      && basename('parent/leaf') === 'leaf' && value === 'external-value' && virtualValue === 'virtual-value';
  `);
  const output = join(directory, 'aliased-runtime.mjs');
  await build({
    absWorkingDir: directory, entryPoints: [entrypoint], outfile: output,
    bundle: true, format: 'esm', platform: 'node', target: 'node22',
    alias: { 'filesystem-alias': 'fs', 'promises-alias': 'fs/promises', 'path-alias': 'node:path',
      'external-alias': '@example/external-vendor' },
    external: ['@example/external-vendor'], plugins: [absoluteExternalPackagePlugin(), {
      name: 'virtual-vendor-fixture',
      setup(context) {
        context.onResolve({ filter: /^virtual-fixture$/ }, () => ({ path: 'value', namespace: 'inert-vendor' }));
        context.onLoad({ filter: /.*/, namespace: 'inert-vendor' }, () => ({ contents: 'export const value = "virtual-value";', loader: 'js' }));
      },
    }],
  });
  const bundled = await readFile(output, 'utf8');
  expect(bundled).toContain('from "@example/external-vendor"');
  const loaded = await execFileAsync(process.execPath, [
    '--input-type=module', '--eval',
    'const { compatible } = await import(process.argv[1]); if (!compatible) process.exitCode = 2;',
    pathToFileURL(output).href,
  ]);
  expect(loaded.stdout).toBe('');
}, 30_000);

it('keeps an unrelated UMD dependency at its installed Node entrypoint rather than selecting its browser module', async () => {
  const { directory, entrypoint } = await fixture();
  const vendor = join(directory, 'node_modules', '@example', 'umd-vendor');
  await mkdir(join(vendor, 'impl'), { recursive: true });
  await writeFile(join(vendor, 'package.json'), JSON.stringify({
    name: '@example/umd-vendor', main: './index.cjs', module: './browser.mjs',
  }));
  await writeFile(join(vendor, 'index.cjs'), `
    (function(factory) { factory(require, exports); })(function(require, exports) {
      exports.value = require('./impl/value.cjs').value;
    });
  `);
  await writeFile(join(vendor, 'impl', 'value.cjs'), 'exports.value = "node-relative";');
  await writeFile(join(vendor, 'browser.mjs'), 'export const value = "wrong-browser";');
  await writeFile(entrypoint, `
    import { app } from '@archimancy/archimancy';
    import { value } from '@example/umd-vendor';
    const application = app(value);
    export const composition = application.composition;
  `);
  const result = await discoverApplicationGraphWithExports(entrypoint);
  expect(result.ok ? result.value.graph.metadata.name : result.error).toBe('node-relative');
}, 60_000);

// Like isolated-discovery.vertical.test.ts, this invokes the emitted worker:
// build the compiler package before selecting this qualification case.
it('discovers the real UMD dependency through the emitted isolated worker', async () => {
  const { entrypoint } = await fixture();
  await writeFile(entrypoint, `
    import { app } from '@archimancy/archimancy';
    import { visit } from 'jsonc-parser';
    import { basename } from 'path';
    import { readFile } from 'fs/promises';
    let properties = 0;
    visit('{"value": true}', { onObjectProperty() { properties++; } });
    export const composition = app(basename('fixture/isolated-umd-') + properties
      + (typeof readFile === 'function' ? '' : '-broken')).composition;
  `);
  const result = await discoverApplicationGraphWithExports(entrypoint, undefined, { isolation: 'worker' });
  expect(result.ok ? result.value.graph.metadata.name : result.error).toBe('isolated-umd-1');
}, 120_000);
