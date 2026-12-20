// Pure public declarations + selected graph validation only; no discovery build,
// workflow/identity invocation, compiler child, database or provider effect.
import { expect,it,vi } from 'vitest';
import { emitGeneratedApplicationWorkflows,applicationScheduleWorkflowGatewayCallers } from '../src/application-workflows/index.js';
import { captureDiscoveredApplicationProfileAuthority,inheritSelectedApplicationAssemblyProfileAuthority,inheritApplicationProfileAuthority } from '../src/application-profile-authority.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';
import { validateApplicationGraph } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { composition } from './fixtures/local-dev-qualified-workflow.js';
import { applicationGraphForComposition,applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { applicationGraphWithIdentityEvidenceAuthority } from '../src/application-identity-evidence.js';
const observed=vi.hoisted(() => ({ calls:0 }));
vi.mock('node:fs/promises',async original => ({ ...await original<typeof import('node:fs/promises')>(),mkdir:async () => undefined }));
vi.mock('../src/application-workflows/emitter.js',() => ({ emitWorkflowWorkers:async () => { observed.calls++; return []; } }));
it('validates the declared neutral identity and state without invoking providers',() => {
  const graph=applicationGraphForComposition(composition),plan=applicationImplementationPlansForComposition(composition)?.plans.find(plan => plan.profile.id==='local');
  if (!graph || !plan) throw new Error('NEUTRAL_GRAPH_REQUIRED');
  const selected=applicationImplementationGraphSelection(graph,plan,{ materializeRuntimeConnections:true }).graph;
  expect(validateApplicationGraph(selected)).toEqual([]);
  expect(() => applicationGraphWithIdentityEvidenceAuthority(selected)).not.toThrow();
  expect(applicationGraphWithIdentityEvidenceAuthority(selected)).toBe(selected);
  expect(selected.nodes.filter(node => node.kind==='workflowWorker')).toHaveLength(1);
  expect(selected.nodes.filter(node => node.kind==='model')).toHaveLength(1);
});

it('validates the actual family schedule/gateway caller contracts before any bundling',async () => {
  const graph=applicationGraphForComposition(composition),plan=applicationImplementationPlansForComposition(composition)?.plans.find(plan => plan.profile.id==='local');
  if (!graph || !plan) throw new Error('NEUTRAL_GRAPH_REQUIRED');
  captureDiscoveredApplicationProfileAuthority(graph);
  const selected=applicationImplementationGraphSelection(graph,plan,{ materializeRuntimeConnections:true });
  const bindings=selected.bindings.map(binding => { const implementation=plan.implementations.find(value => value.id===binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION');
    return { ...binding,profileDigest:plan.profile.digest,configurationDigest:implementation.identity.configurationDigest }; });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(graph,selected.graph,'local',['local'],bindings,plan)).toBe(true);
  const projected=applicationGraphWithEntrypointPublicSurface(selected.graph,{ operationIds:[],modelNames:[],durables:selected.graph.nodes.flatMap(node => node.kind==='workflow' ? [{ kind:'workflow' as const,id:node.id.slice('workflow.'.length) }] : []) });
  inheritApplicationProfileAuthority(selected.graph,projected);
  const worker=projected.nodes.find(node => node.kind==='workflowWorker'); if (!worker || worker.kind!=='workflowWorker') throw new Error('NEUTRAL_WORKER');
  expect(applicationScheduleWorkflowGatewayCallers(projected,worker)).toHaveLength(1);
  expect(() => {
    const generated=generatedApplicationFetchGatewayModules(projected,{ surface:'schedules',executionTarget:'local',scheduleHost:{ name:'neutral-qualified-workflow-schedule-control',namespace:'neutral',port:8080 } });
    expect(generated?.files).toBeDefined();
  }).not.toThrow();
  observed.calls=0;
  await expect(emitGeneratedApplicationWorkflows({ graph:projected,entrypoint:'/private/inert/fixture.ts',outDir:'/private/inert/output',executionTarget:'local' })).resolves.toEqual([]);
  expect(observed.calls).toBe(1);
});
