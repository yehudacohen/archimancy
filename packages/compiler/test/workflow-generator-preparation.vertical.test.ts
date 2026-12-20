// Real authored contract and maintained generator preparation; SDK compilation
// is replaced only at its final boundary. Generated modules remain DATA.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { app, applicationGraphFor, WorkflowEngine } from '@archimancy/archimancy';
import { type } from 'arktype';
import { afterEach, expect, it, vi } from 'vitest';
import type { BuildOptions, Metafile, OutputFile, PluginBuild } from 'esbuild';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import type { PreparedWorkflowBuildTarget } from '../src/application-workflows/prepared-build.js';
import { workflowHeartbeatInputIntent } from '../src/application-workflows/source.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitWorkflowWorkers, prepareWorkflowWorkerBatch, compilePreparedWorkflowWorkers } from '../src/application-workflows/emitter.js';
import { kubernetesName } from '../src/application-workflows/utilities.js';

const sdk = vi.hoisted(() => ({ build: vi.fn<(options: BuildOptions) => Promise<{ metafile: Metafile; outputFiles?: OutputFile[] }>>(), verifiedGeneratedCount: 0 }));
vi.mock('../src/bundling/observed-esbuild.js', () => ({ build: sdk.build }));
vi.mock('../src/application-workflows/prepared-build.js', async original => {
  const actual = await original<typeof import('../src/application-workflows/prepared-build.js')>();
  return { ...actual, async buildPreparedWorkflowBatch<T extends PreparedWorkflowBuildTarget>(
    prepared: readonly T[], outDir: string,
    options: Omit<BuildOptions, 'entryPoints' | 'outdir' | 'outExtension' | 'splitting'>,
  ) {
    for (const worker of prepared) {
      expect(worker.generatedInputs?.length).toBeGreaterThan(1);
      expect(worker.pluginInputs).toEqual([workflowHeartbeatInputIntent()]);
      expect(Object.isFrozen(worker.pluginInputs)).toBe(true);
      for (const row of worker.generatedInputs ?? []) {
        const bytes = await readFile(row.path);
        expect(row.bytes).toBe(bytes.byteLength);
        expect(row.digest).toBe(createHash('sha256').update(bytes).digest('hex'));
        expect(Object.isFrozen(row)).toBe(true); sdk.verifiedGeneratedCount++;
      }
    }
    return actual.buildPreparedWorkflowBatch(prepared, outDir, options);
  } };
});
afterEach(() => { sdk.build.mockReset(); sdk.verifiedGeneratedCount = 0; });

function authored() {
  const application = app('neutral-preparation', { namespace: 'neutral-system' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({
    provision: false, namespace: 'neutral-system',
    hostPort: 'neutral-engine:7070', apiUrl: 'http://neutral-engine:8080',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-reference-only', namespace: 'neutral-system' },
  }));
  application.workflow('neutral.prepare.v1', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, { retries: 1, worker: { group: 'neutral', replicas: 1, taskSlots: 1 } }, async input => input);
  const graph = applicationGraphFor(application.composition);
  const worker = graph?.nodes.find(node => node.kind === 'workflowWorker');
  if (!graph || worker?.kind !== 'workflowWorker') throw Error('NEUTRAL_WORKFLOW_MISSING');
  return workflowContract(graph, worker);
}

it('finishes real generated modules before handing every prepared entry to one SDK build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-preparation-'));
  const contract = authored(), stop = Object.freeze({ neutral: 'sdk-boundary' });
  let observed = false;
  sdk.build.mockImplementation(async options => {
    // Every worker of the generation is one splitting build over its prepared entries.
    observed = true; expect(options.write).toBeUndefined(); expect(options.splitting).toBe(true);
    expect(options.chunkNames).toMatch(/^shared\/[a-f0-9]{12}\/chunk-\[hash\]$/u); expect(options.outdir).toBe(root);
    expect(options.nodePaths?.[0]).toBe(join(root, 'node_modules'));
    expect(options.entryPoints).toEqual([{ in: join(root, kubernetesName(contract.worker.name), 'workflow-worker.generated.ts'), out: kubernetesName(contract.worker.name) + '/workflow-worker' }]);
    const directory = join(root, kubernetesName(contract.worker.name));
    const paths = (await readdir(directory)).filter(path => path.endsWith('.ts'));
    expect(paths.length).toBeGreaterThan(1);
    for (const path of paths) expect((await readFile(join(directory, path))).byteLength).toBeGreaterThan(0);
    await expect(readFile(join(directory, 'workflow-worker.mjs'))).rejects.toMatchObject({ code: 'ENOENT' });
    throw stop;
  });
  try {
    await expect(emitWorkflowWorkers([{ contract, ownsProvider: false }], {
      outDir: root, applicationEntrypoint: join(root, 'neutral-authoring.ts'), executionTarget: 'kubernetes',
    })).rejects.toBe(stop);
    expect(observed).toBe(true); expect(sdk.build).toHaveBeenCalledTimes(1);

  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses real worker identity drift during generation before starting SDK compilation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-preparation-'));
  const contract = authored(), originalName = contract.worker.name;
  try {
    const pending = emitWorkflowWorkers([{ contract, ownsProvider: false }], {
      outDir: root, applicationEntrypoint: join(root, 'neutral-authoring.ts'), executionTarget: 'kubernetes',
    });
    // The owning emitter has captured its identities and is awaiting mkdir.
    Reflect.set(contract.worker, 'name', originalName + '-changed');
    await expect(pending).rejects.toThrow('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    expect(sdk.build).not.toHaveBeenCalled();
  } finally { Reflect.set(contract.worker, 'name', originalName); await rm(root, { recursive: true, force: true }); }
});


it('returns the genuine prepared generation before target compilation and uses the same build operation afterwards', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-preparation-')), contract = authored();
  const stop = Object.freeze({ neutral: 'prepared-build-boundary' });
  sdk.build.mockRejectedValue(stop);
  try {
    const prepared = await prepareWorkflowWorkerBatch([{ contract, ownsProvider: false,
      workerId: contract.worker.id, name: kubernetesName(contract.worker.name), graph: contract.graph,
    }], root, 'kubernetes', false);
    expect(sdk.build).not.toHaveBeenCalled();
    expect(prepared).toHaveLength(1); expect(Object.isFrozen(prepared)).toBe(true);
    const worker = prepared[0]; if (!worker) throw Error('NEUTRAL_PREPARATION');
    expect(worker.contract).toBe(contract);
    for (const row of worker.generatedInputs) {
      const bytes = await readFile(row.path);
      expect(row.bytes).toBe(bytes.byteLength);
      expect(row.digest).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
    await expect(compilePreparedWorkflowWorkers(prepared, root, join(root, 'neutral-authoring.ts'))).rejects.toBe(stop);
    expect(sdk.build).toHaveBeenCalledTimes(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses later prepared-generation identity drift before the same SDK build operation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-preparation-')), contract = authored(), originalName = contract.worker.name;
  try {
    const prepared = await prepareWorkflowWorkerBatch([{ contract, ownsProvider: false,
      workerId: contract.worker.id, name: kubernetesName(contract.worker.name), graph: contract.graph,
    }], root, 'kubernetes', false);
    Reflect.set(contract.worker, 'name', originalName + '-changed');
    await expect(compilePreparedWorkflowWorkers(prepared, root, join(root, 'neutral-authoring.ts')))
      .rejects.toThrow('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    expect(sdk.build).not.toHaveBeenCalled();
  } finally { Reflect.set(contract.worker, 'name', originalName); await rm(root, { recursive: true, force: true }); }
});

it('prepares before compilation and uses the SAME normal policy to return actual bytes in memory without writing files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-preparation-')), contract = authored();
  try {
    const prepared = await prepareWorkflowWorkerBatch([{ contract, ownsProvider: false,
      workerId: contract.worker.id, name: kubernetesName(contract.worker.name), graph: contract.graph,
    }], root, 'kubernetes', false);
    expect(sdk.build).not.toHaveBeenCalled();
    const worker = prepared[0]; if (!worker) throw Error('NEUTRAL_PREPARATION');
    sdk.build.mockImplementation(async options => {
      expect(options).toMatchObject({ write: false, bundle: true, format: 'esm', platform: 'node', target: 'node22',
        minify: true, keepNames: true, sourcemap: 'external', sourcesContent: false, splitting: false });
      expect(options.plugins?.slice(0, -1).map(plugin => plugin.name)).toEqual([
        'archimancy-handler-source-metadata', 'archimancy-native-runtime-packages', 'archimancy-hatchet-single-file-heartbeat', 'archimancy-workspace-source',
      ]);
      const loader = options.plugins?.at(-1); if (loader?.name !== 'archimancy-outer-build-input-bytes') throw Error('NEUTRAL_INPUT_LOADER');
      const starts: Parameters<PluginBuild['onStart']>[0][] = [], ends: Parameters<PluginBuild['onEnd']>[0][] = [];
      let load: Parameters<PluginBuild['onLoad']>[1] = () => { throw Error('NEUTRAL_LOAD_CALLBACK'); };
      Reflect.apply(loader.setup, undefined, [{ initialOptions: options,
        onStart(callback: Parameters<PluginBuild['onStart']>[0]) { starts.push(callback); },
        onEnd(callback: Parameters<PluginBuild['onEnd']>[0]) { ends.push(callback); },
        onLoad(_filter: unknown, callback: Parameters<PluginBuild['onLoad']>[1]) { load = callback; } }]);
      for (const start of starts) await start();
      const actual = await load({ path: worker.generatedEntrypoint, namespace: 'file', suffix: '', pluginData: undefined, with: {} });
      const contents = actual?.contents; if (typeof contents !== 'string' && !(contents instanceof Uint8Array)) throw Error('NEUTRAL_ACTUAL_INPUT');
      const outputFiles: OutputFile[] = [worker.sourcePath, worker.sourceMapPath].map(path => ({
        path, contents: Buffer.from(path.endsWith('.map') ? '{}' : 'export const neutral=1;'), hash: 'inert-sdk',
        get text(): string { throw Error('NEUTRAL_TEXT_GETTER'); },
      }));
      // SDK metadata/output bytes are inert; no emitted application is parsed
      // or evaluated and no transitive membership/complete closure is claimed.
      const metafile: Metafile = { inputs: { [worker.generatedEntrypoint]: { bytes: Buffer.byteLength(contents), imports: [] } }, outputs: {} };
      for (const file of outputFiles) metafile.outputs[file.path] = { bytes: file.contents.byteLength, exports: [], imports: [], inputs: {},
        ...(file.path === worker.sourcePath ? { entryPoint: worker.generatedEntrypoint } : {}) };
      for (const end of ends) await end({ metafile, outputFiles, warnings: [], errors: [], mangleCache: undefined });
      return { metafile, outputFiles };
    });
    const rows = await new ArtifactWitnessSession().run(() => compilePreparedWorkflowWorkers(prepared, root, join(root, 'neutral-authoring.ts'), 'bytes'));
    expect(rows[0]?.witness?.ineligible).toEqual([]); expect(rows[0]?.outputs).toHaveLength(2);
    await expect(readFile(worker.sourcePath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('refuses unsupported output delivery before the shared builder starts', async () => {
  await expect(Reflect.apply(compilePreparedWorkflowWorkers, undefined, [[], '/neutral/output', '/neutral/app.ts', 'unsupported']))
    .rejects.toThrow('WORKFLOW_RUNTIME_BATCH_OUTPUT_MODE_INVALID');
  expect(sdk.build).not.toHaveBeenCalled();
});
