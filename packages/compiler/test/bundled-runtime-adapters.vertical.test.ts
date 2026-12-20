import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { handlerSourceMetadataPlugin } from '../src/pipeline/entrypoint-handler-instrumentation.js';

// A runtime outside the application's install still starts a workflow: its selected
// WorkflowEngine implementation declares a runtime adapter the framework loads on demand.
it('bundles the on-demand runtime adapter its selected implementation declares', async () => {
  const entrypoint = new URL('./fixtures/native-local-scheduled-step-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-bundled-adapters-'));
  try {
    const bundle = async (runtimeGraph?: typeof discovered.value.graph) => {
      const outfile = join(outDir, runtimeGraph ? 'admitted.mjs' : 'unadmitted.mjs');
      await build({
        stdin: { resolveDir: dirname(entrypoint), loader: 'ts', contents: `
import { applicationOnDemandRuntimeAdapterCapabilities } from '@archimancy/archimancy/provider-extension-runtime';
import { applicationWorkflowRuntime } from '@archimancy/archimancy/workflow-runtime';
const runtime = await applicationWorkflowRuntime({ kind: 'hatchet' });
console.log(applicationOnDemandRuntimeAdapterCapabilities.length > 0 ? typeof runtime.run : 'missing');
` },
        outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22', minify: true, keepNames: true, logLevel: 'silent',
        banner: { js: "import { createRequire as __archimancyCreateRequire } from 'node:module'; const require = __archimancyCreateRequire(import.meta.url);" },
        plugins: [handlerSourceMetadataPlugin(entrypoint, { includeMaintainedPackages: false, ...(runtimeGraph ? { runtimeGraph } : {}) })],
      });
      try {
        return execFileSync(process.execPath, [outfile], { cwd: outDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      } catch (error) {
        return String(Reflect.get(Object(error), 'stderr'));
      }
    };
    // The generated runtime carries the adapter, so nothing resolves from an install at runtime.
    expect(await bundle(discovered.value.graph)).toBe('function');
    // Without its admitted graph the bundle keeps the on-demand specifier, which no install provides here.
    expect(await bundle()).toContain('Cannot find package');
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
