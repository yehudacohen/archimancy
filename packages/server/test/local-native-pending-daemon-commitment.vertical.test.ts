// Proposed destination: packages/server/test/local-native-pending-daemon-commitment.vertical.test.ts
// Genuine maintained authority activation over existing source-only public compiler fixture. No Docker/SQL/filesystem effects.
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { applicationLocalRuntimeListenerPorts, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import type { ApplicationAlchemyBorrowedOperationalLease } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationLocalPostgresResourceInputFromPlan } from '../../deployment-alchemy/src/local-postgres-resources.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { createLocalNativeOperationAuthority, proposeLocalNativeV071Mapping, verifyLocalNativePendingDaemonCommitment,
  type LocalNativeCredentialSource, type LocalNativeCompilerExecutionAuthority, type LocalNativeFreshExecutionMaterialization, type LocalNativeFreshObservation,
  type LocalNativeOperationClaim, type LocalNativeOperationState, type LocalNativeOperationStore,
  type LocalNativeSelectionIdentity } from '../src/local-native-operation-authority.js';

const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const generated: LocalNativeCredentialSource = { source: 'generated' };

async function interruptedStartingFixture() {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { nativePostgresImage: `registry.invalid/postgres@sha256:${'a'.repeat(64)}` });
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  const selected = input.plan.bindings.map(binding => {
    const node = input.graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = input.plan.implementations.find(entry => entry.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing real selected compiler binding');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph: input.graph, profile: input.plan.profile.id,
    selectedPlan: input.plan, requirements: input.requirements, requirementsDigest: input.requirementsDigest, selected });
  const native = input.requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'Database.postgres.local');
  const resources = native.map(entry => applicationLocalPostgresResourceInputFromPlan(entry.contribution));
  const runtimeConnections = applicationImplementationRuntimeConnections(input.graph,input.plan)
    .filter(connection => native.some(entry => entry.implementation.id === connection.implementationId));
  const members: LocalNativeSelectionIdentity['members'] = selected.filter(binding => native.some(entry => entry.implementation.id === binding.implementationId))
    .map(binding => {
      const entry = native.find(entry => entry.implementation.id === binding.implementationId);
      const resource = resources.find(resource => resource.implementationId === binding.implementationId);
      if (!entry || !resource) throw new Error('Missing actual native physical contribution');
      return { graphNodeId: binding.graphNodeId, bindingId: binding.bindingId, implementationId: binding.implementationId,
        configurationDigest: entry.implementation.identity.configurationDigest,
        physicalDeclarationDigest: digestApplicationDeploymentValue(entry.contribution),
        physical: { image: resource.image, dockerContext: resource.context, containerName: resource.containerName,
          volumeName: resource.volumeName, loopbackPort: resource.port, artifactRoot: dirname(resource.credentialFile) },
        administratorCredentialSource: generated, runtimeCredentialSource: generated };
    });
  const selectedPlanDigest = digestApplicationDeploymentValue(input.plan);
  const materialization: LocalNativeFreshExecutionMaterialization = {
    apiVersion:'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1', selectedPlanDigest,
    requirementsDigest:input.requirementsDigest, workloadDigest:digestApplicationDeploymentValue(workloads), runtimeConnections,
    localPostgres: resources.map(resource => {
      const implementation = native.find(entry => entry.implementation.id === resource.implementationId)?.implementation;
      if (!implementation) throw new Error('Missing native source authority');
      return { implementationId:resource.implementationId, configurationDigest:implementation.identity.configurationDigest,
        resources:resource, administratorCredential:generated, runtimeCredential:generated };
    }),
  };
  const selection: LocalNativeSelectionIdentity = {
    application: input.graph.metadata.name, profile: input.plan.profile.id, selectedPlanDigest,
    applicationPlanDigest: digestApplicationDeploymentValue({selectedPlan:input.plan,workloads}),
    requirementsDigest: input.requirementsDigest, cohortDigest:digestApplicationDeploymentValue(members),
    executionMaterializationDigest:digestApplicationDeploymentValue(materialization),
    physicalResourceIds:[...native.flatMap(entry => entry.contribution.nodes.map(node => node.id)), ...workloads.contribution.nodes.map(node => node.id)],
    members, freshObservation:{genericSupervisorRecordPaths:['/private/inert/historical-supervisor.json']},
    workloads:{digest:digestApplicationDeploymentValue(workloads), physicalResourceIds:workloads.contribution.nodes.map(node => node.id),
      processResourceIds:workloads.processes.map(process => process.nodeId), listenerPorts:applicationLocalRuntimeListenerPorts(workloads)},
  };
  const compilerExecution: LocalNativeCompilerExecutionAuthority = { privateArtifactRoot:'/private/inert', workloads,
    selectedPlan:input.plan, selectionAuthority, requirements:input.requirements, requirementsDigest:input.requirementsDigest,
    contributions:native.map(entry => ({implementationId:entry.implementation.id,contribution:entry.contribution})), runtimeConnections,
    artifactDirectories:resources.map(resource => ({implementationId:resource.implementationId,directory:dirname(resource.credentialFile)})) };
  const values = new Map<string,LocalNativeOperationState>();
  let issuerCalls=0, observationCalls=0, dispatchCalls=0, writes=0;
  const epoch=7, operationId='operation-1';
  const store: LocalNativeOperationStore = {
    async read(id) { return values.get(id); },
    async compareAndSet(expected,next) {
      if(values.get(next.operationId)?.revision!==expected) return false;
      values.set(next.operationId,next); writes++; return true;
    },
    async withClaim(id,run) {
      let current=true;
      const assertCurrent=async()=>{if(!current)throw new Error('neutral-claim-retired');};
      const lease: ApplicationAlchemyBorrowedOperationalLease={identity:applicationAlchemyOperationalIdentity({application:selection.application,name:id}),
        owner:'neutral-test-owner', token:'neutral-metadata-only-test-lease', acquiredAt:'2026-10-02T12:00:00.000Z', epoch,
        assertCurrent, heartbeat:assertCurrent,
        async readRecord(key){ const state=values.get(id); return key==='local-native-operation/v1alpha1' && state ? {revision:state.revision,value:state}:undefined; },
        async listRecordKeys(){return values.has(id)?['local-native-operation/v1alpha1']:[];},
        async commitRecord(){throw new Error('No provider record effect is part of this authority test');} };
      const claim: LocalNativeOperationClaim={epoch,lease,assertCurrent,async assertNoOtherRecords(){},async read(){return values.get(id);},
        async compareAndSet(expected,next){return store.compareAndSet(expected,next);} };
      try{return await run(claim);}finally{current=false;}
    },
  };
  const candidates: LocalNativeFreshObservation['daemonContexts']=[...new Set(members.map(member=>member.physical.dockerContext))]
    .sort().map(context=>({context,daemonId:'neutral-daemon-original'}));
  const observedAt='2026-10-02T12:00:00.000Z';
  const authority=createLocalNativeOperationAuthority(store,{async issue(id){issuerCalls++;return id===operationId?
    {operationId:id,selection,migration:proposeLocalNativeV071Mapping({environment:'fresh'}),executionMaterialization:materialization,compilerExecution}:undefined;}},
    {async observe(){observationCalls++;return {apiVersion:'archimancy.localNativeFreshObservation/v1alpha1',observedAt,
      checks:['artifact-roots','containers','generic-supervisor-records','host-ports','retained-volumes'],
      implementations:[...new Set(members.map(member=>member.implementationId))].sort(),
      genericSupervisorRecordPaths:selection.freshObservation.genericSupervisorRecordPaths,daemonContexts:candidates,collisions:[]};}});
  const interrupted=new Error('neutral-dispatch-interruption');
  await expect(authority.runApplication(operationId,true,async(capability)=>{dispatchCalls++;
    expect(capability.authority).toBe(values.get(operationId));throw interrupted;})).rejects.toBe(interrupted);
  const state=values.get(operationId);
  if(!state||state.migration.state!=='fresh-activated'||state.applicationExecution?.state!=='starting'||!state.pending)throw new Error('Missing genuine pending application record');
  expect(state).toMatchObject({revision:2,epoch,pending:{epoch},applicationExecution:{state:'starting',epoch,processes:[]}});
  expect(dispatchCalls).toBe(1);expect(observationCalls).toBe(1);expect(writes).toBe(2);
  // Rebuild the original plain-JSON witness only for test correspondence, never repair the record.
  const observation:LocalNativeFreshObservation={apiVersion:'archimancy.localNativeFreshObservation/v1alpha1',observedAt,
    checks:['alchemy-records','artifact-roots','containers','generic-supervisor-records','host-ports','retained-volumes'],
    implementations:[...new Set(members.map(member=>member.implementationId))].sort(),
    genericSupervisorRecordPaths:[...selection.freshObservation.genericSupervisorRecordPaths].sort(),daemonContexts:candidates,collisions:[]};
  expect(state.migration.observationDigest).toBe(hash(JSON.stringify({operationId,selectionDigest:state.selectionDigest,epoch,observation})));
  return {state,candidates,values,operationId,authority,baseline:()=>({issuerCalls,observationCalls,dispatchCalls,writes})};
}

it('verifies the historical original daemon commitment without reobserving, refreshing selection or writing the pending record',async()=>{
  const f=await interruptedStartingFixture(), before=JSON.stringify(f.state), baseline=f.baseline();
  expect(verifyLocalNativePendingDaemonCommitment(f.state,f.candidates)).toEqual(f.candidates);
  expect(f.values.get(f.operationId)).toBe(f.state);expect(JSON.stringify(f.state)).toBe(before);expect(f.baseline()).toEqual(baseline);
});

it('refuses changed daemon/context, missing/duplicate vector, paths, old epoch and coherent selection refresh without changing original records',async()=>{
  const f=await interruptedStartingFixture(), before=JSON.stringify(f.state), baseline=f.baseline(), first=f.candidates[0];
  if(!first||f.state.migration.state!=='fresh-activated'||!f.state.pending||!f.state.applicationExecution)throw new Error('Missing fixture frontier');
  const refreshedSelection={...f.state.selection,profile:'refreshed-profile'};
  const changedPaths={...f.state.selection,freshObservation:{genericSupervisorRecordPaths:['/private/inert/changed-supervisor.json']}};
  const oldEpoch=(f.state.epoch??0)-1;
  const cases:readonly {name:string;state:LocalNativeOperationState;vector:LocalNativeFreshObservation['daemonContexts']}[]=[
    {name:'changed-daemon',state:f.state,vector:[{...first,daemonId:'neutral-daemon-changed'}]},
    {name:'changed-context',state:f.state,vector:[{...first,context:'foreign-context'}]},
    {name:'missing-context',state:f.state,vector:[]},
    {name:'duplicate-context',state:f.state,vector:[first,first]},
    {name:'changed-paths-with-coherent-selection-digest',state:{...f.state,selection:changedPaths,selectionDigest:hash(JSON.stringify(changedPaths))},vector:f.candidates},
    {name:'old-epoch-coherent-frontier',state:{...f.state,epoch:oldEpoch,pending:{...f.state.pending,epoch:oldEpoch},
      applicationExecution:{...f.state.applicationExecution,epoch:oldEpoch}},vector:f.candidates},
    {name:'selection-refresh-coherent-digest',state:{...f.state,selection:refreshedSelection,selectionDigest:hash(JSON.stringify(refreshedSelection))},vector:f.candidates},
    {name:'refreshed-clock',state:{...f.state,migration:{...f.state.migration,observedAt:'2026-10-03T12:00:00.000Z'}},vector:f.candidates},
  ];
  for(const candidate of cases){expect(()=>verifyLocalNativePendingDaemonCommitment(candidate.state,candidate.vector),candidate.name)
    .toThrow('LOCAL_NATIVE_PARTIAL_RETIREMENT_DAEMON_COMMITMENT_INVALID');
    expect(f.values.get(f.operationId)).toBe(f.state);expect(JSON.stringify(f.state)).toBe(before);expect(f.baseline()).toEqual(baseline);}
});
