// typecast-file-boundary: Negative graph fixtures deliberately alter compiler-owned portable input.
import { app, applicationGraphFor, WorkflowGateway } from '@archimancy/archimancy';
import type { ApplicationGraph } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { describe, expect, it } from 'vitest';
import {
  applicationWorkflowGatewayRuntimeBinding,
  requireApplicationWorkflowGatewayRuntimeBinding,
} from '../src/application-workflow-gateway-provider.js';

function profileSelectedGatewayGraph(names: readonly string[]): ApplicationGraph {
  const application = app('profile-selected-workflow-gateway');
  if (names.length === 0) {
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing WorkflowGateway-free graph.');
    return graph;
  }
  application.profile('local', profile => {
    for (const name of names) {
      profile.provide(WorkflowGateway.named(name), WorkflowGateway.local());
    }
  });
  const source = applicationGraphFor(application.composition);
  if (!source) throw new Error('Missing profile-selected WorkflowGateway graph.');
  return applicationDeploymentGraphForImplementationPlan(source, application.implementationPlan('local'));
}

describe('application WorkflowGateway provider resolution', () => {
  it('routes private workflow calls through one exact qualified profile-selected concrete binding', () => {
    expect(requireApplicationWorkflowGatewayRuntimeBinding(profileSelectedGatewayGraph(['private']))).toEqual({
      kind: 'local',
      implementation: 'local-workflow-gateway',
    });
  });

  it('fails closed for ambiguous qualified selected concrete bindings', () => {
    expect(() => applicationWorkflowGatewayRuntimeBinding(profileSelectedGatewayGraph(['primary', 'secondary'])))
      .toThrow('resolves 2 concrete WorkflowGateway providers');
  });

  it('ignores an inactive unresolved selection proxy beside the exact selected concrete binding', () => {
    const graph = profileSelectedGatewayGraph(['private']);
    const retained = {
      ...graph,
      nodes: [...graph.nodes, {
        id: 'provider.workflow-gateway.v1alpha1.retained',
        kind: 'provider',
        name: 'WorkflowGateway.retained',
        stability: 'experimental',
        interface: 'WorkflowGateway',
        implementation: 'application-provider-selection',
        config: { kind: 'application-provider-selection' },
      }],
    } as ApplicationGraph;
    expect(requireApplicationWorkflowGatewayRuntimeBinding(retained)).toEqual({
      kind: 'local',
      implementation: 'local-workflow-gateway',
    });
  });

  it('rejects a concrete gateway whose configuration does not match its selected implementation identity', () => {
    const graph = profileSelectedGatewayGraph(['private']);
    const mismatched = {
      ...graph,
      nodes: graph.nodes.map(node => node.kind === 'provider' && node.interface === 'WorkflowGateway'
        ? { ...node, config: { ...node.config, kind: 'kubernetes-workflow-gateway' } }
        : node),
    } as ApplicationGraph;
    expect(() => applicationWorkflowGatewayRuntimeBinding(mismatched)).toThrow('mismatched implementation configuration');
  });

  it('fails closed when the selected graph has no WorkflowGateway binding', () => {
    const graph = profileSelectedGatewayGraph([]);
    expect(applicationWorkflowGatewayRuntimeBinding(graph)).toBeUndefined();
    expect(() => requireApplicationWorkflowGatewayRuntimeBinding(graph)).toThrow('without a concrete WorkflowGateway provider binding');
  });

  it('does not accept a WorkflowGateway implementation under the wrong interface', () => {
    const graph = profileSelectedGatewayGraph([]);
    const wrongInterface = {
      ...graph,
      nodes: [...graph.nodes, {
        id: 'provider.scheduler.v1alpha1.gateway',
        kind: 'provider',
        name: 'Scheduler.gateway',
        stability: 'experimental',
        interface: 'Scheduler',
        implementation: 'local-workflow-gateway',
        config: { kind: 'local-workflow-gateway' },
      }],
    } as ApplicationGraph;
    expect(applicationWorkflowGatewayRuntimeBinding(wrongInterface)).toBeUndefined();
  });

  it('preserves direct unprofiled WorkflowGateway behavior', () => {
    const graph = {
      ...profileSelectedGatewayGraph([]),
      metadata: { name: 'direct-workflow-gateway' },
      nodes: [{
        id: 'provider.workflow-gateway',
        kind: 'provider',
        name: 'WorkflowGateway',
        stability: 'experimental',
        interface: 'WorkflowGateway',
        implementation: 'kubernetes-workflow-gateway',
        config: { kind: 'kubernetes-workflow-gateway' },
      }],
    } as ApplicationGraph;
    expect(requireApplicationWorkflowGatewayRuntimeBinding(graph)).toEqual({
      kind: 'kubernetes',
      implementation: 'kubernetes-workflow-gateway',
    });
  });
});
