import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { bundleGeneratedApplicationServerSourceBundle, generatedApplicationServerHonoEntrypointSource } from '../src/application-server-bundle.js';

const originalCwd = process.cwd();
afterEach(() => process.chdir(originalCwd));

it('keeps application packages external across nested cache, directory and escape siblings while bundling the framework runtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'archimancy-server-bundle-cache-'));
  try {
    const write = (path: string, source: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, source); };
    write(join(root, 'node_modules/package-a/package.json'), JSON.stringify({ name: 'package-a', type: 'module' }));
    write(join(root, 'node_modules/package-a/index.js'), "export { value } from '@neutral/runtime'; export { real } from '@neutral/real'; export { outside } from '@neutral/escape';\n");
    // This is a regular archive-cache file produced by a package manager, not
    // a package directory and never executable source.
    write(join(root, 'node_modules/package-a/node_modules/@neutral/runtime'), '\x1f\x8bnot-source');
    write(join(root, 'node_modules/@neutral/runtime/package.json'), JSON.stringify({ name: '@neutral/runtime', type: 'module' }));
    write(join(root, 'node_modules/@neutral/runtime/index.js'), 'export const value = 1;\n');
    write(join(root, 'node_modules/package-a/node_modules/@neutral/real/package.json'), JSON.stringify({ name: '@neutral/real', type: 'module' }));
    write(join(root, 'node_modules/package-a/node_modules/@neutral/real/index.js'), 'export const real = 1;\n');
    write(join(root, 'outside-runtime.js'), 'export const outside = 1;\n');
    symlinkSync(join(root, 'outside-runtime.js'), join(root, 'node_modules/package-a/node_modules/@neutral/escape'));
    process.chdir(root);
    const output = bundleGeneratedApplicationServerSourceBundle('server.mjs', {
      'server.mjs': "import { Hono } from 'hono'; import { value } from 'package-a'; export { Hono, value };\n",
    });
    expect(output['server.mjs']).toContain("from \"package-a\"");
    expect(output['server.mjs']).not.toContain("from \"hono\"");
    const runtimeOutput = bundleGeneratedApplicationServerSourceBundle('server.mjs', {
      'server.mjs': "import { Hono } from 'hono'; export { Hono };\n",
    });
    write(join(root, 'runtime/server.mjs'), runtimeOutput['server.mjs'] ?? '');
    const result = spawnSync('node', ['--input-type=module', '--eval', "import('./runtime/server.mjs').then(({ Hono }) => { if (typeof Hono !== 'function') process.exit(2); })"], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('bundles hono ESM entrypoint cleanly even after a deleted temp cwd initialized esbuild', () => {
  const deleted = mkdtempSync(join(tmpdir(), 'archimancy-server-bundle-deleted-cwd-'));
  process.chdir(deleted);
  bundleGeneratedApplicationServerSourceBundle('server.mjs', {
    'server.mjs': "import { Hono } from 'hono'; export { Hono };\n",
  });
  process.chdir(originalCwd);
  rmSync(deleted, { recursive: true, force: true });
  const output = bundleGeneratedApplicationServerSourceBundle('server.mjs', {
    'server.mjs': "import { Hono } from 'hono'; export { Hono };\n",
  });
  expect(output['server.mjs']).toContain('Hono');
  expect(output['server.mjs']).not.toContain('dist/cjs/index.js');
});


it('reports the actual server entry, keep-alive timeouts, and listening event without moving or granting readiness', () => {
  const source = ts.createSourceFile('server.mjs', generatedApplicationServerHonoEntrypointSource(), ts.ScriptTarget.Latest, true);
  const entry = source.statements.find(node => ts.isTryStatement(node) && node.getText(source).includes('main-module-entered'));
  const serverDecl = source.statements.find(node => ts.isVariableStatement(node) && node.getText(source).startsWith('const server = createServer('));
  const timeoutSetup = source.statements.find(node => ts.isExpressionStatement(node) && node.getText(source).includes('ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS'));
  const listener = source.statements.find(node => ts.isExpressionStatement(node) && node.getText(source).startsWith("server.once('listening'"));
  if (!entry || !serverDecl || !timeoutSetup || !listener) throw new Error('Missing actual generated entry/server/timeouts/listener');
  const phases: string[] = []; let bound: () => void = () => {};
  const server = {
    keepAliveTimeout: 5_000,
    headersTimeout: 60_000,
    once(event: string, callback: () => void) { expect(event).toBe('listening'); bound = callback; return server; },
    listen(port: number, host: string) { expect(port).toBe(8080); expect(host).toBe('0.0.0.0'); return server; },
  };
  runInNewContext([entry, serverDecl, timeoutSetup, listener].map(node => node.getText(source)).join('\n'), {
    createServer: () => server,
    process: { env: {} },
    Symbol,
    globalThis: { [Symbol.for('archimancy.internal.startup-phase/v1')]: (phase: string) => phases.push(phase) },
  });
  expect(server.keepAliveTimeout).toBe(65_000);
  expect(server.headersTimeout).toBe(66_000);
  expect(phases).toEqual(['main-module-entered']);
  bound(); expect(phases).toEqual(['main-module-entered', 'listener-bound']);
});
