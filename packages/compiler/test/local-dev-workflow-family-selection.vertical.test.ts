// typecast-file-boundary: Real selected graph and maintained family contracts;
// only the filesystem/esbuild emitter is inert. No child or provider executes.
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { GeneratedApplicationWorkflowArtifact } from '../src/application-workflows/types.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { withLocalDevWorkflowQualificationSelection, captureLocalDevWorkflowEmission, bindLocalDevWorkflowEmissionSource,
  recordLocalDevWorkflowEmission, inspectLocalDevWorkflowEmission } from '../src/application-workflows/local-dev-emission.js';
import { localDevWorkflowSelectedGraph } from './fixtures/local-dev-workflow-selected-graph.js';
const observed = vi.hoisted(() => ({ batches:[] as { workerIds: string[]; callers: number[]; gateways: unknown[] }[] }));
vi.mock('node:fs/promises',async original => ({ ...await original<typeof import('node:fs/promises')>(),mkdir:async () => undefined }));
vi.mock('../src/application-workflows/emitter.js',() => ({
  emitWorkflowWorkers:async (entries: Parameters<typeof import('../src/application-workflows/emitter.js')['emitWorkflowWorkers']>[0]) => {
    observed.batches.push({ workerIds:entries.map(entry => entry.contract.worker.id),callers:entries.map(entry => entry.contract.gatewayCallers.length),
      gateways:entries.map(entry => entry.contract.workflowGateway) });
    const token = captureLocalDevWorkflowEmission(entries,'local'), output='export const neutral=1;', source='export const generated=1;';
    return entries.map(({ contract }) => {
      const artifact = { workerId:contract.worker.id,sourcePath:`/private/tmp/neutral/${contract.worker.id}/worker.mjs`,
        digest:`sha256:${createHash('sha256').update(output).digest('hex')}`,sizeBytes:Buffer.byteLength(output) } as GeneratedApplicationWorkflowArtifact;
      if (!token) return artifact;
      bindLocalDevWorkflowEmissionSource(token,contract,source);
      return recordLocalDevWorkflowEmission(token,contract,artifact,source,output);
    });
  },
}));
afterEach(() => { observed.batches=[]; });
const options = () => ({ ...localDevWorkflowSelectedGraph(),entrypoint:'/private/inert/source.ts',outDir:'/private/inert/output',executionTarget:'local' as const }); // typecast: fixed neutral Local contract.
it('creates real full-family caller/gateway contracts before private single-worker selection', async () => {
  const selected=options(), workers=selected.graph.nodes.filter(node => node.kind==='workflowWorker'), worker=workers[0];
  if (!worker) throw new Error('NEUTRAL_WORKER');
  const emitted=await withLocalDevWorkflowQualificationSelection(worker.id,() => emitGeneratedApplicationWorkflows({ ...selected,operationCatalog:selected.catalog }));
  expect(emitted.value.map(value => value.workerId)).toEqual(workers.map(value => value.id)); expect(observed.batches.map(value => value.workerIds.length)).toEqual([1,1]);
  const first=emitted.value[0]; if (!first) throw new Error('NEUTRAL_ARTIFACT');
  expect(inspectLocalDevWorkflowEmission(first)).toBe(emitted.candidate);
  expect(observed.batches.flatMap(value => value.callers).some(count => count>0)).toBe(true);
  expect(observed.batches.flatMap(value => value.gateways)).toContainEqual({ kind:'local',implementation:'local-workflow-gateway' });
});
it('keeps ordinary family emission at one call with no qualification correspondence', async () => {
  const selected=options(), emitted=await emitGeneratedApplicationWorkflows({ ...selected,operationCatalog:selected.catalog });
  expect(observed.batches.map(value => value.workerIds.length)).toEqual([2]);
  for (const artifact of emitted) expect(() => inspectLocalDevWorkflowEmission(artifact)).toThrow('check=artifact');
});
it('still refuses a missing declared gateway before calling the emitter', async () => {
  const selected=localDevWorkflowSelectedGraph(false);
  await expect(emitGeneratedApplicationWorkflows({ ...selected,operationCatalog:selected.catalog,entrypoint:'/private/inert/source.ts',outDir:'/private/inert/output',executionTarget:'local' }))
    .rejects.toThrow('without a concrete WorkflowGateway provider binding');
  expect(observed.batches).toEqual([]);
});
