import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';

export type ApplicationWorkflowGatewayRuntimeBinding =
  | { readonly kind: 'local'; readonly implementation: 'local-workflow-gateway' }
  | { readonly kind: 'kubernetes'; readonly implementation: 'kubernetes-workflow-gateway' };

/**
 * Resolve the concrete workflow-gateway provider already selected into the
 * execution graph. Callers decide whether the capability is required for the
 * artifact they are compiling; execution-target metadata never selects it.
 */
export function applicationWorkflowGatewayRuntimeBinding(
  graph: ApplicationGraph,
): ApplicationWorkflowGatewayRuntimeBinding | undefined {
  const candidates = graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider'
    && node.interface === 'WorkflowGateway'
    && !['application-provider-selection', 'unresolved-profile-implementation', 'target-selected'].includes(node.implementation));
  if (candidates.length > 1) {
    throw new Error(`Application ${graph.metadata.name} resolves ${candidates.length} concrete WorkflowGateway providers; expected exactly one.`);
  }
  const selected = candidates[0];
  if (!selected) return undefined;
  const configurationKind = selected.config?.kind ?? selected.config?.provider;
  if (configurationKind !== selected.implementation) {
    throw new Error(`Application ${graph.metadata.name} selected WorkflowGateway ${selected.id} with mismatched implementation configuration.`);
  }
  if (selected.implementation === 'local-workflow-gateway') {
    return { kind: 'local', implementation: selected.implementation };
  }
  if (selected.implementation === 'kubernetes-workflow-gateway') {
    return { kind: 'kubernetes', implementation: selected.implementation };
  }
  throw new Error(`Application ${graph.metadata.name} selected unsupported WorkflowGateway implementation ${selected.implementation}.`);
}

export function requireApplicationWorkflowGatewayRuntimeBinding(
  graph: ApplicationGraph,
): ApplicationWorkflowGatewayRuntimeBinding {
  const binding = applicationWorkflowGatewayRuntimeBinding(graph);
  if (!binding) {
    throw new Error(`Application ${graph.metadata.name} uses private workflow calls without a concrete WorkflowGateway provider binding.`);
  }
  return binding;
}
