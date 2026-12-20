import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
const exec = promisify(execFile);

it('genuine emitted agent with an imported ESM vendor probe loads on the selected Bun and Node before initialization', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-agent-native-format-'));
  try {
    const modules = join(root, 'node_modules'); const vendor = join(modules, '@neutral/esm-probe');
    await mkdir(vendor, { recursive: true });
    await symlink(resolve('node_modules/@archimancy'), join(modules, '@archimancy'), 'dir');
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    await writeFile(join(vendor, 'package.json'), JSON.stringify({ name: '@neutral/esm-probe', type: 'module', exports: './probe.mjs' }));
    await writeFile(join(vendor, 'probe.mjs'), `var freeExports = typeof exports == 'object' && exports && !exports.nodeType && exports;
var freeModule = freeExports && typeof module == 'object' && module && !module.nodeType && module;
export function featureProbe() { return freeModule && freeModule.exports === freeExports ? 'commonjs' : 'recorded'; }`);
    const fixture = await readFile(new URL('./fixtures/v08-agent-actor-app.ts', import.meta.url), 'utf8');
    const entrypoint = join(root, 'application.ts');
    await writeFile(entrypoint, "import { featureProbe } from '@neutral/esm-probe';\n" + fixture.replace("body: 'recorded',", 'body: featureProbe(),'));
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'agentActorProof');
    if (!discovered.ok) throw new Error(discovered.error.message);
    const graph = discovered.value.graph; const catalog = compileApplicationOperationCatalog(graph);
    const [artifact] = await emitGeneratedApplicationAgents({ graph, operationCatalog: catalog,
      workloadAuthority: compileApplicationWorkloadAuthority(graph, catalog), outDir: join(root, 'isolated-output'), entrypoint });
    if (!artifact) throw new Error('Missing genuine emitted neutral agent');
    // Ensure the actual emitter included the failure-shaped dependency.
    const metadata = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
    expect(Object.keys(metadata.inputs).some(path => path.includes('@neutral/esm-probe/probe.mjs'))).toBe(true);
    const preload = join(root, 'bounded-error-stack.mjs');
    await writeFile(preload, 'Error.stackTraceLimit = 0;');
    for (const executable of [process.execPath, ...[process.env.ARCHIMANCY_TEST_BUN, process.env.ARCHIMANCY_TEST_BUN_COMPAT].filter((value): value is string => Boolean(value))]) {
      let failure: unknown;
      try { await exec(executable, ['--import', preload, artifact.sourcePath], { cwd: root, env: { ARCHIMANCY_HTTP_PORT: '0' }, timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }); }
      catch (error) { failure = error; }
      const raw = String(Reflect.get(Object(failure), 'stderr'));
      console.log(JSON.stringify({ runner: executable === process.execPath ? 'node' : 'bun', code: Reflect.get(Object(failure), 'code'), signal: Reflect.get(Object(failure), 'signal'), killed: Reflect.get(Object(failure), 'killed'), bytes: raw.length, configurationRefusal: raw.includes('Missing required environment variable ARCHIMANCY_DATABASE_APPLICATION_URL'), cjsFormat: raw.includes('CommonJS-only features') }));
      const stderr = raw.slice(-16_384);
      expect(stderr).toContain('Missing required environment variable ARCHIMANCY_DATABASE_APPLICATION_URL');
      expect(stderr).not.toContain('Cannot use import statement with CommonJS-only features');
    }
    await assertLocalRuntimeEntrypoint({ workload: artifact.agentId, source: artifact.sourcePath, digest: artifact.digest });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
