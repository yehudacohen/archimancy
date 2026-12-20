import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { localRuntimeWorkloadFixture } from './local-runtime-workloads.js';

/** Compiler-only fixture, no listener/provider execution. */
export function nativeWorkflowGatewayFixture(hatchetArtifactDirectory?: string) {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { inProcessProvider: true, nativeWorkflow: true, ...(hatchetArtifactDirectory ? { hatchetArtifactDirectory } : {}) });
  const selectedCaller = input.graph.nodes.find(node => node.kind === 'server' && node.name === 'workflow-caller');
  if (selectedCaller?.kind !== 'server') throw new Error('Missing public HTTP workflow caller');
  const caller: ApplicationRuntimeArtifact = { nodeId: selectedCaller.id, name: selectedCaller.name, role: 'http',
    source: '/private/inert/workflow-caller.mjs', digest: `sha256:${'c'.repeat(64)}`,
    executionNodeIds: [selectedCaller.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 24340 },
    frameworkCredentials: [{ kind: 'http-context', environmentName: 'ARCHIMANCY_HTTP_CONTEXT_SECRET' },
      { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' }] };
  const selectedWorker = input.graph.nodes.find(node => node.kind === 'workflowWorker');
  if (selectedWorker?.kind !== 'workflowWorker') throw new Error('Missing public registered selected workflow worker');
  // Exact membership authored by compiler typeKroExecutionNodeReferences for a workflow worker.
  const executionNodeIds = [selectedWorker.id, ...selectedWorker.handlers.map(handler => handler.nodeId)].sort();
  const worker: ApplicationRuntimeArtifact = { nodeId: selectedWorker.id, name: selectedWorker.name, role: 'workflow',
    source: '/private/inert/workflow-worker.mjs', digest: `sha256:${'d'.repeat(64)}`,
    readiness: { port: 24341, path: '/ready' }, executionNodeIds, databaseConsumerNodeIds: [],
    frameworkCredentials: [{ kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
      { kind: 'local-resource', environmentName: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN' }],
    workflowGateway: { namespace: 'inert-system', endpoint: `http://${selectedWorker.name}:${selectedWorker.deployment.healthPort + 1}`,
      callers: [{ nodeId: caller.nodeId, identity: 'system:serviceaccount:inert-system:inert-caller' }] } };
  return { ...input, queryArtifact: input.artifact, artifact: caller, artifacts: [caller, worker],
    ports: [{ artifactId: applicationRuntimeArtifactId(caller), port: 24340 }, { artifactId: applicationRuntimeArtifactId(worker), port: 24341 }],
    workflowGateway: { authority: { source: '/private/inert/local-resource-authority-process.js',
      // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
      digest: `sha256:${'e'.repeat(64)}` as const, port: 24342, statePath: '/private/inert/retained/workflow-admission.json' },
      gateways: [{ artifactId: applicationRuntimeArtifactId(worker), port: 24343 }] } };
}
