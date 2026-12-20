import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { localRuntimeWorkloadFixture } from '../../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../../src/application-profile-authority.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../../src/application-operations/index.js';
/** Genuine neutral selected declarations; no source evaluation, build or provider. */
export function localDevWorkflowSelectedGraph(withGateway = true) {
  const input = localRuntimeWorkloadFixture(undefined,undefined,{ nativeWorkflow:true,nativeSignals:true,inProcessProvider:withGateway });
  captureDiscoveredApplicationProfileAuthority(input.authoredGraph);
  const selected = applicationImplementationGraphSelection(input.authoredGraph,input.plan,{ materializeRuntimeConnections:true });
  const bindings = selected.bindings.map(binding => {
    const implementation = input.plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION');
    return { ...binding,profileDigest:input.plan.profile.digest,configurationDigest:implementation.identity.configurationDigest };
  });
  if (!inheritSelectedApplicationAssemblyProfileAuthority(input.authoredGraph,selected.graph,'local',['local'],bindings,input.plan)) throw new Error('NEUTRAL_SELECTION');
  const graph = selected.graph, catalog = compileApplicationOperationCatalog(graph);
  return { graph,catalog,workloadAuthority:compileApplicationWorkloadAuthority(graph,catalog) };
}
