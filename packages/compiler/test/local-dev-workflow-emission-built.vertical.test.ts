// Opt-in static emission ONLY. Real selected graph + maintained emitter/build,
// no emitted-module import, SDK init, actual worker/fd, engine or native read.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { compileApplicationWorkloadAuthority, applicationStaticAuthorityManifest } from '../src/application-operations/index.js';
import { localDevWorkflowSelectedGraph } from './fixtures/local-dev-workflow-selected-graph.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitWorkflowWorkers } from '../src/application-workflows/emitter.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { withLocalDevWorkflowQualificationSelection, inspectLocalDevWorkflowEmission } from '../src/application-workflows/local-dev-emission.js';
const calls = vi.hoisted(() => ({ entryCounts:[] as number[] })); // typecast: bounded build-call observation, no build substitute.
vi.mock('../src/bundling/observed-esbuild.js',async original => {
  const actual = await original<typeof import('../src/bundling/observed-esbuild.js')>();
  return { ...actual,build:async (options: Parameters<typeof actual.build>[0]) => {
    calls.entryCounts.push(Array.isArray(options.entryPoints) ? options.entryPoints.length : 0); return actual.build(options);
  } };
});
const enabled = process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_EMISSION_BUILT_GATE === '1';
it.skipIf(!enabled)('records a genuine maintained qualification emission and keeps normal artifacts unissued', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-qualification-emission-'));
  // Retained regardless of outcome; outer owner may remove ONLY after exact
  // command PID/group join and a neutral-prefix + realpath check.
  const report = process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_EMISSION_REPORT;
  if (!report) throw new Error('NEUTRAL_REPORT_REQUIRED');
  await writeFile(report,JSON.stringify({ state:'running',root })+'\n');
  const { graph,catalog } = localDevWorkflowSelectedGraph();
  const workers = graph.nodes.filter(node => node.kind === 'workflowWorker');
  const contracts = workers.map(worker => workflowContract(graph,worker,catalog,compileApplicationWorkloadAuthority(graph,catalog),[],applicationStaticAuthorityManifest(graph),'local'));
  const contract = contracts[0]; if (!contract) throw new Error('NEUTRAL_WORKER');
  const options = { applicationEntrypoint:new URL('./fixtures/native-local-http-workflow.ts',import.meta.url).pathname,executionTarget:'local' as const,packRetainedRuntime:false }; // typecast: exact Local emission, no selection knob.
  calls.entryCounts = [];
  const family = await withLocalDevWorkflowQualificationSelection(contract.worker.id,() => emitGeneratedApplicationWorkflows({
    graph,entrypoint:options.applicationEntrypoint,executionTarget:'local',packRetainedRuntime:false,outDir:join(root,'qualification'),
    operationCatalog:catalog,workloadAuthority:compileApplicationWorkloadAuthority(graph,catalog),
  }));
  const artifact = family.value.find(value => value.workerId === contract.worker.id); if (!artifact) throw new Error('NEUTRAL_ARTIFACT');
  expect(family.value.map(value => value.workerId)).toEqual(workers.map(value => value.id));
  expect(family.value).toHaveLength(2); expect(inspectLocalDevWorkflowEmission(artifact)).toBe(family.candidate);
  for (const sibling of family.value.filter(value => value !== artifact)) {
    expect(() => inspectLocalDevWorkflowEmission(sibling)).toThrow('check=artifact');
    expect(await readFile(sibling.sourcePath,'utf8')).not.toContain('localDevRootTransferPort');
  }
  const candidate = inspectLocalDevWorkflowEmission(artifact), source = await readFile(artifact.sourcePath);
  expect(candidate.digest).toBe(`sha256:${createHash('sha256').update(source).digest('hex')}`); expect(candidate.sizeBytes).toBe(source.length);
  expect(source.toString()).toContain('localDevRootTransferPort'); expect(source.toString()).not.toContain('archimancy-internal:local-dev-workflow-qualification');
  const generated = await readFile(join(root,'qualification',artifact.name,'workflow-worker.generated.ts'));
  expect(candidate.generatedSourceDigest).toBe(`sha256:${createHash('sha256').update(generated).digest('hex')}`);
  expect(Object.isFrozen(artifact)).toBe(true);
  expect(() => inspectLocalDevWorkflowEmission({ ...artifact })).toThrow('check=artifact');
  const ordinary = await emitWorkflowWorkers(contracts.map(contract => ({ contract,ownsProvider:false })),{ ...options,outDir:join(root,'ordinary') });
  expect(ordinary).toHaveLength(workers.length); expect(calls.entryCounts).toEqual([1,1,2]);
  for (const normal of ordinary) { expect(() => inspectLocalDevWorkflowEmission(normal)).toThrow('check=artifact');
    expect(await readFile(normal.sourcePath,'utf8')).not.toContain('localDevRootTransferPort'); }
  await writeFile(report,JSON.stringify({ state:'passed',root,candidate,family:family.value.map(value => ({ workerId:value.workerId,digest:value.digest,sizeBytes:value.sizeBytes })),ordinary:ordinary.map(value => ({ workerId:value.workerId,digest:value.digest,sizeBytes:value.sizeBytes })),
    buildEntryCounts:calls.entryCounts,emittedModuleExecuted:false,nativeAuthorityIssued:false,fixtureRetained:true },null,2)+'\n');
},90_000);
