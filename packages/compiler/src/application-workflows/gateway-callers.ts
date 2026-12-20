import type { ApplicationGraphNode } from '@archimancy/core';
import type { ApplicationWorkflowGatewayAuthority } from '@archimancy/deployment-contract';
import { applicationGraphStringValue } from '../application-installation-values.js';
import type { WorkflowContract } from './contracts.js';
import { kubernetesName } from './utilities.js';

/** @internal Scheduling metadata only. Read grants remain in the generated
 * receiver; neither a phase nor its projected credential authorizes mutation. */
export function workflowGatewayCallerOwners(callers: WorkflowContract['gatewayCallers']): ApplicationWorkflowGatewayAuthority['callers'] {
  const owners = new Map<string, ApplicationWorkflowGatewayAuthority['callers'][number]>();
  for (const caller of callers) {
    if (!caller.nodeId) throw new Error(`Workflow gateway caller ${caller.operator} lacks an explicit workload identity.`);
    const identity = `system:serviceaccount:${caller.namespace}:${caller.serviceAccount}`;
    const previous = owners.get(identity);
    if (previous && previous.nodeId !== caller.nodeId) throw new Error(`Workflow gateway caller ${identity} has conflicting workload owners.`);
    // A co-located writer keeps the stronger startup prerequisite in either
    // iteration order. A query-only observer does no remote I/O during Ready.
    const invocationOnly = Boolean(caller.queryObservations?.length) && (!previous || previous.requiredAt === 'invocation');
    owners.set(identity, { nodeId: caller.nodeId, identity, ...(invocationOnly ? { requiredAt: 'invocation' as const } : {}) }); // typecast: Fixed scheduling discriminant derived from compiled read grants.
  }
  return [...owners.values()];
}

/**
 * The one endpoint identity of a workflow worker's private gateway. The
 * worker's admitted caller authority and every caller (HTTP, schedules,
 * query observation) use this value, so a Local admission table keyed by it
 * resolves for every caller. Callers share the worker's namespace.
 */
export function applicationWorkflowGatewayEndpoint(worker: { readonly name: string; readonly deployment: { readonly healthPort: number } }): string {
  return `http://${kubernetesName(worker.name)}:${worker.deployment.healthPort + 1}`;
}

/**
 * The namespace a WorkflowEngine provider places its workers in, or undefined when it names none. A Hatchet
 * engine's `namespace` is where its workers run. A Rivet engine's `namespace` names a namespace inside the
 * Rivet engine, never a workload placement, so its workers run in the application's namespace beside the
 * callers of their private gateway.
 */
export function workflowEngineWorkerNamespace(provider: ApplicationGraphNode | undefined): string | undefined {
  if (provider?.kind !== 'provider' || provider.implementation === 'rivet-workflows') return undefined;
  return applicationGraphStringValue(provider.config?.namespace);
}
