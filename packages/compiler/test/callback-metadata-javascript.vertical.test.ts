import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { handlerSourceMetadataPlugin, instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-handler-instrumentation.js';
const exec = promisify(execFile);
const dependencies: Plugin = { name: 'neutral-metadata-resolution', setup(context) {
  context.onResolve({ filter: /^[A-Za-z@]/ }, async args => {
    if (args.path.startsWith('@archimancy/') || args.path.startsWith('node:') || args.pluginData === 'neutral-resolution') return undefined;
    const resolved = await context.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, pluginData: 'neutral-resolution' });
    if (resolved.errors.length) return { errors: resolved.errors };
    return { path: resolved.path, external: true };
  });
} };
it('emits matching genuine discovery/runtime provider metadata without child callback TypeScript erasure', async () => {
  const entrypoint = new URL('./fixtures/minified-provider-guard.ts', import.meta.url).pathname;
  const root = await mkdtemp(join(tmpdir(), 'neutral-callback-metadata-js-'));
  try {
    const results: unknown[] = [];
    let runtimeFile: string | undefined;
    for (const runtime of [false, true]) {
      const file = join(root, runtime ? 'runtime.mjs' : 'discovery.mjs');
      await build({ entryPoints: [entrypoint], outfile: file, bundle: true, platform: 'node', format: 'esm', minify: true,
        nodePaths: [...generatedRuntimeNodePaths()], plugins: [handlerSourceMetadataPlugin(entrypoint,
          // A runtime bundle is compiled against its graph; only then does it skip callback source resolution.
          runtime ? (() => {
            const runtimeGraph = applicationGraphFor(app('neutral-minified-provider-guard'));
            if (!runtimeGraph) throw new Error('Expected neutral minified provider guard graph.');
            return { includeMaintainedPackages: false, runtimeGraph };
          })() : {}),
          archimancyWorkspaceSourcePlugin(), dependencies],
        banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } });
      if (runtime) runtimeFile = file;
      const runner = join(root, runtime ? 'run-runtime.mjs' : 'run-discovery.mjs');
      await writeFile(runner, `import { createRequire, syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url); const module = require('node:module'); let strips = 0; let callbackStrips = 0;
module.stripTypeScriptTypes = source => { strips += 1; if (source.startsWith('const __archimancyRouteHandler = ')) callbackStrips += 1; throw new Error('CHILD_TYPESCRIPT_STRIPPING_REFUSED'); };
syncBuiltinESMExports();
const emitted = await import(${JSON.stringify(file)});
const plan = emitted.createPlan(); const contract = plan.implementations[0].privateRuntime;
if (contract.construct.unresolved || contract.validate.unresolved) throw new Error('CALLBACK_PROVENANCE_UNRESOLVED');
console.log(JSON.stringify({ callbackStrips, construct: contract.construct.source,
  constructorDigest: createHash('sha256').update(JSON.stringify(contract.construct)).digest('hex'),
  constructorLocation: contract.construct.location, guardPresent: Boolean(contract.validate.source) }));
`);
      const result = await exec(process.execPath, [runner], { timeout: 30_000, maxBuffer: 1024 * 1024 });
      expect(result.stderr).not.toContain('stripTypeScriptTypes');
      results.push(JSON.parse(result.stdout.trim()));
    }
    expect(results[0]).toMatchObject({ callbackStrips: 0, guardPresent: true });
    expect(results[1]).toEqual(results[0]);
    expect(JSON.stringify(results)).not.toContain('Promise<ApplicationIdentityProvider');
    if (!runtimeFile) throw new Error('Missing emitted runtime');
    const benchmark = join(root, 'measure-startup.mjs');
    await writeFile(benchmark, `import { createServer } from 'node:http';
const began = performance.now(); const emitted = await import(${JSON.stringify(runtimeFile)});
const plan = emitted.createPlan(); if (!plan.implementations[0]?.privateRuntime?.construct?.source) throw new Error('MISSING_CONSTRUCTOR');
const server = createServer((_request, response) => response.end('neutral-ready'));
server.listen(0, '127.0.0.1', () => { console.log(JSON.stringify({ listenerAfterImportMs: performance.now() - began })); server.close(); });
`);
    const measure = async () => {
      const began = performance.now();
      const result = await exec(process.execPath, [benchmark], { timeout: 30_000, maxBuffer: 1024 * 1024 });
      return { processToExitMs: performance.now() - began, ...JSON.parse(result.stdout.trim()) };
    };
    const single = await measure();
    // Neutral fixture cohort, not a production concurrency policy. Each child
    // gets a fresh VM; OS filesystem caches are warm in both cases.
    const concurrent = await Promise.all(Array.from({ length: 35 }, measure));
    const sorted = concurrent.map(value => value.processToExitMs).sort((a, b) => a - b);
    expect(concurrent.every(value => value.listenerAfterImportMs < 30_000)).toBe(true);
    // Compare a bounded fixture launch queue without changing generated code.
    const bounded: Awaited<ReturnType<typeof measure>>[] = [];
    const boundedBegan = performance.now(); let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (;;) { const index = next++; if (index >= 35) return; bounded[index] = await measure(); }
    }));
    const measurement = { bundleBytes: (await readFile(runtimeFile)).byteLength,
      cohort: 35, single, concurrentMedianProcessToExitMs: sorted[17], concurrentMaximumProcessToExitMs: sorted[34],
      maximumListenerAfterImportMs: Math.max(...concurrent.map(value => value.listenerAfterImportMs)),
      boundedParallelism: 4, boundedCohortElapsedMs: performance.now() - boundedBegan,
      boundedMaximumProcessToExitMs: Math.max(...bounded.map(value => value.processToExitMs)),
      boundedMaximumListenerAfterImportMs: Math.max(...bounded.map(value => value.listenerAfterImportMs)),
      scope: 'fresh process with warm OS caches; neutral registration/listener, no SQL/context bootstrap; bounded queue is fixture-only, provider enforcement separately tested' };
    const receipt = process.env.ARCHIMANCY_CALLBACK_STARTUP_COST_RECEIPT;
    if (receipt) await writeFile(receipt, JSON.stringify(measurement, null, 2) + '\n');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


it('preserves valid ESM callback syntax before downstream callback policy and erases types in module grammar', () => {
  const javascript = "const api = application.http('neutral'); api.post('echo', '/echo', {}, () => import.meta.url);";
  const typed = "const api = application.http('neutral'); api.post('echo', '/echo', {}, async (request: { id: string }) => import.meta.url + request.id);";
  const emitted = instrumentApplicationCallbackRegistrations(javascript, '/neutral/module.ts');
  expect(emitted).toContain('source: "() => import.meta.url"');
  const erased = instrumentApplicationCallbackRegistrations(typed, '/neutral/module.ts');
  expect(erased).toContain('import.meta.url');
  expect(erased).not.toContain('source: "async (request:');
});
