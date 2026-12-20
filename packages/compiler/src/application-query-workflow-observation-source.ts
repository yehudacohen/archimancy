import type { ApplicationGatewayNode, ApplicationGraph, ApplicationOperationCatalog } from '@archimancy/core';
import { applicationQueryWorkflowObservationContracts } from './application-query-workflow-observation-contracts.js';
import type { createApplicationRequiredNativeEnvironment } from './application-required-native-environment.js';
import { applicationWorkflowGatewayEndpoint } from './application-workflows/gateway-callers.js';

/** @internal Generated Node Local composition only. The normal query emitter
 * retains its early refusal until the emitted/native acceptance gates pass. */
export function generatedApplicationQueryWorkflowObservationSource(input: {
  readonly graph: ApplicationGraph;
  readonly gateway: ApplicationGatewayNode;
  readonly catalog: ApplicationOperationCatalog;
  readonly environment: ReturnType<typeof createApplicationRequiredNativeEnvironment>;
  readonly callback: (queryNodeId: string) => { readonly moduleName: string; readonly variableName: string };
}) {
  const contracts = applicationQueryWorkflowObservationContracts(input.graph, input.gateway, input.catalog);
  if (!contracts.length) return undefined;
  const callbacks = contracts.map(contract => ({ contract, ...input.callback(contract.queryNodeId) }));
  if (callbacks.some(callback => !/^run-[a-f0-9]{12}$/u.test(callback.moduleName)
    || !/^callback_run_[a-f0-9]{12}$/u.test(callback.variableName))) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_CALLBACK_INVALID');
  const read = input.environment.read;
  const endpointMap = read('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS');
  const token = read('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');
  const secret = read('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
  const queries = contracts.map(contract => {
    const bindings = contract.bindings.map(binding => {
      const worker = input.graph.nodes.find(node => node.id === binding.workerNodeId);
      if (worker?.kind !== 'workflowWorker' || !Number.isSafeInteger(worker.deployment.healthPort)
        || worker.deployment.healthPort < 1 || worker.deployment.healthPort > 65534) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_WORKER_INVALID');
      // Same declared endpoint used by the workflow artifact's caller authority.
      // It is only a lookup key: every destination must be issued loopback data.
      const declared = applicationWorkflowGatewayEndpoint(worker);
      return `{ identifier: ${JSON.stringify(binding.identifier)}, contract: ${JSON.stringify(binding.contract)}, version: ${JSON.stringify(binding.version)}, endpoint: resolveArchimancyLocalWorkflowGatewayEndpoint(${JSON.stringify(declared)}, ${endpointMap}) }`;
    });
    return `{ id: ${JSON.stringify(contract.queryId)}, application: ${JSON.stringify(contract.application)}, operationId: ${JSON.stringify(contract.operation.id)}, version: ${JSON.stringify(contract.operation.version)}, catalogRevision: ${JSON.stringify(contract.catalogRevision)}, audience: ${JSON.stringify(contract.audience)}, timeoutMs: ${contract.timeoutMs}, bindings: [${bindings.join(', ')}] }`;
  });
  const imports = [
    "import { createApplicationLocalQueryWorkflowObservationExecution } from '@archimancy/archimancy/query-runtime';",
    "import { validateApplicationAdmissionContextV1 } from '@archimancy/core';",
    "import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';",
    "import { resolveArchimancyLocalWorkflowGatewayEndpoint } from '@archimancy/server/local-resource';",
    ...callbacks.map(callback => `import { createCallback as create_${callback.variableName} } from './${callback.moduleName}.generated.js';`),
  ];
  const declarations = `const gatewayWorkflowObservationAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.workflow-gateway-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({ current: { id: 'application-internal-operation', key: signedEnvelopeUtf8Key(${secret}) } }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  maximumEncodedBytes: 32768,
  maximumLifetimeMs: 60000,
});
const gatewayWorkflowObservation = createApplicationLocalQueryWorkflowObservationExecution({
  queries: [${queries.join(',\n')}], token: ${token}, maximumResponseBytes: 8 * 1024 * 1024,
  sealAdmission: admission => gatewayWorkflowObservationAdmission.sign(admission, { expiresAt: Math.min(Date.now() + 60000, Date.parse(admission.deadline)) }),
});
${callbacks.map(callback => `const ${callback.variableName} = gatewayWorkflowObservation.callback(${JSON.stringify(callback.contract.queryId)}, create_${callback.variableName});`).join('\n')}`;
  return Object.freeze({ imports: Object.freeze(imports), declarations,
    queryNodeIds: Object.freeze(contracts.map(contract => contract.queryNodeId)),
    execute: (continuation: 'ordinary' | 'actor') => `execute: (execution, run) => gatewayWorkflowObservation.run({ queryId: execution.query.id, admission: execution.identity.admission, receipt: execution.authorizationReceipt }, () => ${continuation === 'actor' ? 'executeGatewayQuery(execution, run)' : 'run()'}),` });
}
