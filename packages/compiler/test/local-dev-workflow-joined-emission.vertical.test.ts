// Inert parent component: ONLY the existing joined-writer registry is a test
// seam. Real completion origin refusal is exercised separately; no child runs.
import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { workflowWorkerExecutionUnit } from '../src/application-workflows/execution-unit.js';
import { inspectJoinedLocalDevWorkflowEmission as inspect } from '../src/pipeline/local-dev-workflow-joined-emission.js';
import type { LocalRuntimeCompilerEmissionDescriptor, LocalRuntimeCompilerEmissionResult } from '../src/pipeline/local-runtime-compiler-process.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const origin = vi.hoisted(() => new WeakMap<object,LocalRuntimeCompilerEmissionDescriptor>());
vi.mock('../src/pipeline/local-runtime-compiler-process.js',async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual,isIssuedLocalRuntimeCompilerEmissionResult:(value: unknown) => !!value && typeof value === 'object' && origin.has(value),
    localRuntimeCompilerEmissionInput:(value: unknown) => {
      const input = value && typeof value === 'object' ? origin.get(value) : undefined;
      if (!input) throw new Error('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED'); return input;
    } };
});
function fixture() {
  const contract = localDevWorkflowContract(1,false), hash = `sha256:${'a'.repeat(64)}`;
  const input: LocalRuntimeCompilerEmissionDescriptor = Object.freeze({ entrypoint:'/neutral/app.ts',compositionName:'composition',profile:'local',outDir:'/neutral/output',
    sourceBundleDigest:hash,graphDigest:digestApplicationDeploymentValue(contract.graph),sourcePlanDigest:hash,requirementsDigest:hash,
    expectedRuntimeSourceIdentity:hash,retainedOutputBudgetBytes:4096,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[],
    workflowQualificationWorkerId:contract.worker.id });
  const result: LocalRuntimeCompilerEmissionResult = Object.freeze({ manifestJsonPath:'/neutral/output/typekro/typekro-composition.json',manifestDigest:hash,
    consumedWeb:false,privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[],workflowQualification:Object.freeze({
      kind:'qualification-emission-candidate',workerId:contract.worker.id,sourcePath:'/neutral/output/worker/workflow-worker.mjs',digest:hash,sizeBytes:100,
      generatedSourceDigest:hash,membershipDigest:`sha256:${createHash('sha256').update(canonicalJsonV1String(workflowWorkerExecutionUnit(contract))).digest('hex')}`,
    }) });
  origin.set(result,input); return { contract,input,result };
}
it('describes the original graph and entire roster only after the parent-origin boundary', () => {
  const f = fixture(), description = inspect(f.result,f.contract);
  expect(description).toEqual({ input:f.input,candidate:f.result.workflowQualification }); expect(Object.isFrozen(description)).toBe(true);
  expect(Object.keys(description).sort()).toEqual(['candidate','input']);
});
it('does not adopt equal copied results or inspect a contract when writer origin is absent', () => {
  const f = fixture(); let reads = 0;
  const trap = new Proxy(f.contract,{ get() { reads++; throw new Error('PRIVATE'); } });
  for (const result of [{ ...f.result },JSON.parse(JSON.stringify(f.result)),new Proxy(f.result,{ get() { reads++; throw new Error('PRIVATE'); } })])
    expect(() => inspect(result,trap)).toThrow('COMPLETION_UNISSUED');
  expect(reads).toBe(0);
});
it('refuses an unselected/ordinary writer, different worker and non-Local contract', () => {
  const f = fixture();
  const { workflowQualificationWorkerId:_selection,...ordinaryInput } = f.input;
  const noSelection = Object.freeze({ ...f.result }); origin.set(noSelection,ordinaryInput);
  const ordinary = Object.freeze({ ...f.result,workflowQualification:undefined }); origin.set(ordinary,f.input);
  expect(() => inspect(noSelection,f.contract)).toThrow('check=selection'); expect(() => inspect(ordinary,f.contract)).toThrow('check=selection');
  expect(() => inspect(f.result,{ ...f.contract,executionTarget:'kubernetes' })).toThrow('check=selection');
  expect(() => inspect(f.result,{ ...f.contract,worker:{ ...f.contract.worker,id:'other' } })).toThrow('check=selection');
  const candidate = f.result.workflowQualification; if (!candidate) throw new Error('NEUTRAL_CANDIDATE');
  const foreign = Object.freeze({ ...f.result,workflowQualification:{ ...candidate,workerId:'other' } }); origin.set(foreign,f.input);
  expect(() => inspect(foreign,f.contract)).toThrow('check=selection');
});
it('refuses graph changes and an equal worker detached from its graph', () => {
  const f = fixture();
  expect(() => inspect(f.result,{ ...f.contract,graph:{ ...f.contract.graph,metadata:{ ...f.contract.graph.metadata,name:'changed' } } })).toThrow('check=graph');
  expect(() => inspect(f.result,{ ...f.contract,worker:{ ...f.contract.worker } })).toThrow('check=graph');
});
it('refuses missing/changed registration membership even with the same input graph', () => {
  const f = fixture();
  expect(() => inspect(f.result,{ ...f.contract,tasks:[] })).toThrow('check=membership');
  const first = f.contract.tasks[0]; if (!first) throw new Error('NEUTRAL_TASK');
  expect(() => inspect(f.result,{ ...f.contract,tasks:[{ ...first,task:{ ...first.task,name:'changed' } }] })).toThrow('check=membership');
});
