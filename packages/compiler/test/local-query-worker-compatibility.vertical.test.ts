import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority,
  selectedApplicationImplementationPlanAuthority } from '../src/application-profile-authority.js';
import { localQueryWorkerCompatibility } from '../src/application-reactive/local-query-members.js';

function selectedFixture() {
  const selected = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, workflowHttpCaller: false });
  captureDiscoveredApplicationProfileAuthority(selected.authoredGraph);
  const selection = applicationImplementationGraphSelection(selected.authoredGraph, selected.plan, { materializeRuntimeConnections: true });
  const bindings = selection.bindings.map(binding => {
    const implementation = selected.plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION');
    return { ...binding, profileDigest: selected.plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  // The Local profile selects an in-process member provider.
  const plan = { ...selected.plan, profile: { ...selected.plan.profile, memberReplacement: { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' } } };
  expect(inheritSelectedApplicationAssemblyProfileAuthority(selected.authoredGraph, selected.graph, 'local', ['local'], bindings, plan)).toBe(true);
  const gateway = selected.graph.nodes.find(node => node.kind === 'gateway' && node.queries.length > 0);
  if (gateway?.kind !== 'gateway') throw new Error('NEUTRAL_GATEWAY');
  return { selected, gateway };
}

// A cold compile seeds the worker's member slots while emitting from the
// execution graph (selected, with materialized runtime connections, derived
// nodes and the profile authority side table); a warm edit emits and offers
// from the discovered graph. Both must name the same compatibility, or the
// first edit after a fresh launch is refused and restarts the worker.
it('gives the launch seed and a warm offer one compatibility identity across execution and discovered graphs', () => {
  const { selected, gateway } = selectedFixture();
  const execution = selected.graph, discovered = structuredClone(selected.authoredGraph);
  expect(selectedApplicationImplementationPlanAuthority(execution)?.profile.memberReplacement).toBeDefined();
  expect(selectedApplicationImplementationPlanAuthority(discovered)).toBeUndefined();
  expect(JSON.stringify(execution)).not.toBe(JSON.stringify(discovered));
  expect(discovered.nodes.some(node => node.id === gateway.id)).toBe(true);
  expect(localQueryWorkerCompatibility(discovered, gateway.id)).toBe(localQueryWorkerCompatibility(execution, gateway.id));
  // Derived nodes elsewhere in the graph do not change it either.
  const derived = { ...execution, nodes: [...execution.nodes, { ...gateway, id: 'gateway.neutral-derived', name: 'neutral-derived' }] };
  expect(localQueryWorkerCompatibility(derived, gateway.id)).toBe(localQueryWorkerCompatibility(execution, gateway.id));
});

it('names a different envelope when a member contract changes', () => {
  const { selected, gateway } = selectedFixture();
  const first = gateway.queries[0]?.nodeId;
  const changed = { ...selected.graph, nodes: selected.graph.nodes.map(node => node.id === first && node.kind === 'query'
    ? { ...node, version: `${node.version}-changed` } : node) };
  expect(localQueryWorkerCompatibility(changed, gateway.id)).not.toBe(localQueryWorkerCompatibility(selected.graph, gateway.id));
});
