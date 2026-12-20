import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority, applicationStaticAuthorityManifest } from '../src/application-operations/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitWorkflowWorkers } from '../src/application-workflows/emitter.js';
const calls = vi.hoisted(() => ({ entryCounts: [] as number[] })); // typecast: typed neutral build-call observation list.
vi.mock('../src/bundling/compiler-esbuild-api.js', async original => {
  const actual = await original<typeof import('../src/bundling/compiler-esbuild-api.js')>();
  return { ...actual, build: async (options: import('esbuild').BuildOptions) => {
    calls.entryCounts.push(Array.isArray(options.entryPoints) ? options.entryPoints.length : 0);
    return actual.build(options);
  } };
});

it('bundles two genuine selected workflow contracts together while retaining independent digests and scoped metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-batch-'));
  try {
    const input = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, nativeSignals: true });
    captureDiscoveredApplicationProfileAuthority(input.authoredGraph);
    const selected = applicationImplementationGraphSelection(input.authoredGraph, input.plan, { materializeRuntimeConnections: true });
    const bindings = selected.bindings.map(binding => {
      const implementation = input.plan.implementations.find(value => value.id === binding.implementationId);
      if (!implementation) throw new Error('Missing genuine fixture implementation');
      return { ...binding, profileDigest: input.plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
    });
    expect(inheritSelectedApplicationAssemblyProfileAuthority(input.authoredGraph, selected.graph, 'local', ['local'], bindings, input.plan)).toBe(true);
    const graph = selected.graph, catalog = compileApplicationOperationCatalog(graph);
    const workers = graph.nodes.filter(node => node.kind === 'workflowWorker');
    expect(workers).toHaveLength(2);
    const contracts = workers.map(worker => workflowContract(graph, worker, catalog, compileApplicationWorkloadAuthority(graph, catalog), [], applicationStaticAuthorityManifest(graph), 'local'));
    const entries = contracts.map(contract => ({ contract, ownsProvider: false }));
    const options = { outDir: root, applicationEntrypoint: new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname,
      executionTarget: 'local' as const, packRetainedRuntime: false }; // typecast: closed Local source-emission target.
    calls.entryCounts = [];
    const artifacts = await emitWorkflowWorkers(entries, options);
    expect(calls.entryCounts).toEqual([2]);
    expect(artifacts.map(artifact => artifact.workerId)).toEqual(workers.map(worker => worker.id));
    const bytes = await Promise.all(artifacts.map(async artifact => {
      const source = await readFile(artifact.sourcePath);
      expect(artifact.digest).toBe(`sha256:${createHash('sha256').update(source).digest('hex')}`);
      const meta = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
      // The workload's own entry and map, plus the shared chunks it loads.
      const own = artifact.sourcePath.split('/').slice(-2).join('/');
      expect(Object.keys(meta.outputs).filter(path => !path.includes('/shared/')).map(path => path.split('/').slice(-2).join('/')).sort())
        .toEqual([own, `${own}.map`]);
      const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
      const contract = contracts.find(value => value.worker.id === artifact.workerId);
      if (!contract) throw new Error('Missing own contract');
      expect(manifest.spec.workflows).toEqual(contract.workflows.map(value => value.workflow.id));
      expect(artifact.signalDatabaseConnectionEnvName).toBe(contract.signalEffects?.database.connectionEnvName);
      return { digest: artifact.digest, source: source.toString(), map: await readFile(artifact.sourceMapPath, 'utf8') };
    }));
    const repeated = await emitWorkflowWorkers(entries, options);
    expect(await Promise.all(repeated.map(async artifact => ({ digest: artifact.digest, source: await readFile(artifact.sourcePath, 'utf8'), map: await readFile(artifact.sourceMapPath, 'utf8') })))).toEqual(bytes);
    const mutableOptions = { ...options }, mutableEntries = [...entries];
    const capturedRun = emitWorkflowWorkers(mutableEntries, mutableOptions);
    mutableEntries.pop(); mutableOptions.outDir = join(root, 'mutated');
    mutableOptions.applicationEntrypoint = join(root, 'absent-entrypoint.ts');
    expect((await capturedRun).map(value => value.sourcePath)).toEqual(artifacts.map(value => value.sourcePath));
    await expect(readdir(mutableOptions.outDir)).rejects.toMatchObject({ code: 'ENOENT' });
    const collisionDir = join(root, 'collision');
    const first = entries[0], second = entries[1];
    if (!first || !second) throw new Error('Missing two selected workers');
    await expect(emitWorkflowWorkers([first, first], { ...options, outDir: collisionDir }))
      .rejects.toThrow('WORKFLOW_RUNTIME_BATCH_OUTPUT_COLLISION');
    await expect(readdir(collisionDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(emitWorkflowWorkers([first, { ...second, contract: { ...second.contract, graph: { ...graph } } }], { ...options, outDir: join(root, 'foreign') }))
      .rejects.toThrow('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
