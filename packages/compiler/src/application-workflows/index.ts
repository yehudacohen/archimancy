import { localRuntimeArtifactSelectionActive, shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pruneOtherSharedChunkPasses, runtimeSharedChunkPass } from '../bundling/runtime-entry-group.js';
import type { ApplicationGraph, ApplicationOperationCatalog, ApplicationWorkflowWorkerNode, ApplicationWorkloadAuthorityEnvelope, OperatorManifest } from '@archimancy/core';
import { applicationScheduleControlIdentity } from '@archimancy/core';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import {
  applicationGraphStringValue,
} from '../application-installation-values.js';
import {
  applicationStaticAuthorityManifest,
  compileApplicationOperationCatalog,
  compileApplicationWorkloadAuthority,
} from '../application-operations/index.js';
import { applicationQueryWorkflowObservationContracts } from '../application-query-workflow-observation-contracts.js';
import { applicationServerNamespace } from '../application-server-namespace.js';
import { requireApplicationWorkflowGatewayRuntimeBinding } from '../application-workflow-gateway-provider.js';
import { type WorkflowContract, workflowContract } from './contracts.js';
import { emitWorkflowWorkers } from './emitter.js';
import { emitSelectedLocalDevWorkflowEntries } from './local-dev-emission.js';
import { workflowEngineWorkerNamespace } from './gateway-callers.js';
import type { GeneratedApplicationWorkflowArtifact } from './types.js';
import { kubernetesName, objectConfig } from './utilities.js';

export type { GeneratedApplicationWorkflowArtifact, GeneratedApplicationWorkflowResource } from './types.js';
export {
  diagnoseApplicationWorkflowWorkerPoolCycles,
  findApplicationWorkflowWorkerPoolCycles,
  type WorkflowWorkerPoolCycle,
} from './worker-pool-topology.js';

interface ApplicationWorkflowEmissionOptions {
  readonly graph: ApplicationGraph;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly workloadAuthority?: readonly ApplicationWorkloadAuthorityEnvelope[];
  readonly operatorManifests?: readonly OperatorManifest[];
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly packRetainedRuntime?: boolean;
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
}

/** @internal The SAME selected-contract projection used by normal workflow
 * emission, before filesystem or target-build awaits. Genuine graph/profile/
 * private authority stays with the owning discovery; these contract objects
 * and shallow frozen membership are DATA, not a replacement grant or baseline.
 */
export function applicationWorkflowCompilationEntries(options: Pick<ApplicationWorkflowEmissionOptions,
  'graph' | 'operationCatalog' | 'workloadAuthority' | 'operatorManifests' | 'executionTarget'> & {
  readonly shouldIncludeWorker?: (worker: ApplicationWorkflowWorkerNode) => boolean;
},
): readonly { readonly contract: WorkflowContract; readonly ownsProvider: boolean }[] {
  const workers = options.graph.nodes.filter((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
  if (workers.length === 0) return Object.freeze([]);
  const includeWorker = options.shouldIncludeWorker;
  if (includeWorker && !workers.some(includeWorker)) return Object.freeze([]);
  const operationCatalog = options.operationCatalog ?? compileApplicationOperationCatalog(options.graph);
  const workloadAuthority = options.workloadAuthority
    ?? compileApplicationWorkloadAuthority(options.graph, operationCatalog);
  const authorityManifest = applicationStaticAuthorityManifest(options.graph);
  const entries: { readonly contract: WorkflowContract; readonly ownsProvider: boolean }[] = [];
  const provisionedProviders = new Set<string>();
  for (const worker of workers) {
    const providerId = worker.workflowEngine.nodeId;
    const ownsProvider = !provisionedProviders.has(providerId);
    provisionedProviders.add(providerId);
    if (includeWorker && !includeWorker(worker)) continue;
    const gatewayCallers = (options.operatorManifests ?? []).flatMap((manifest) =>
      Object.values(manifest.spec.capabilities ?? {}).flatMap((descriptor) => {
        const gateway = descriptor.workflowGateway;
        if (!gateway || gateway.worker !== worker.name) return [];
        return [{
          nodeId: `operator.${manifest.metadata.name}`,
          operator: gateway.caller.operator,
          namespace: gateway.caller.namespace,
          serviceAccount: gateway.caller.serviceAccount,
          contracts: gateway.contracts,
        }];
      }),
    );
    const httpGatewayCallers = applicationHttpWorkflowGatewayCallers(
      options.graph,
      worker,
    );
    const scheduleGatewayCallers = applicationScheduleWorkflowGatewayCallers(
      options.graph,
      worker,
    );
    const actorGatewayCallers = applicationActorWorkflowGatewayCallers(
      options.graph,
      worker,
    );
    // Local-only read grants use their own workload identity. The query emitter
    // still refuses until invocation wiring and its full authority gates qualify.
    const queryObserverCallers = options.executionTarget === 'local'
      ? applicationQueryWorkflowObservationCallers(options.graph, worker, operationCatalog) : [];
    const combinedGatewayCallers = [...gatewayCallers, ...httpGatewayCallers, ...scheduleGatewayCallers, ...actorGatewayCallers, ...queryObserverCallers];
    const contract = workflowContract(
      options.graph,
      worker,
      operationCatalog,
      workloadAuthority,
      combinedGatewayCallers,
      authorityManifest,
      options.executionTarget ?? 'kubernetes',
      combinedGatewayCallers.length > 0
        ? requireApplicationWorkflowGatewayRuntimeBinding(options.graph)
        : undefined,
    );
    entries.push(Object.freeze({ contract, ownsProvider }));
  }
  return Object.freeze(entries);
}

export async function emitGeneratedApplicationWorkflows(options: ApplicationWorkflowEmissionOptions): Promise<readonly GeneratedApplicationWorkflowArtifact[]> {
  // Bind the owning call before mkdir can suspend. A later options edit cannot
  // select a different graph/mode/path/configuration array for this emission.
  const outDir = options.outDir, entrypoint = options.entrypoint,
    executionTarget = options.executionTarget ?? 'kubernetes', packRetainedRuntime = options.packRetainedRuntime ?? false;
  const privateConfiguration = options.privateConfiguration && [...options.privateConfiguration];
  const entries = applicationWorkflowCompilationEntries({
    ...options,
    shouldIncludeWorker: worker => shouldEmitLocalRuntimeArtifact('workflow', worker.id),
  });
  if (!entries.length) return [];
  await mkdir(outDir, { recursive: true });
  const root = resolve(outDir);
  const pruneStalePasses = !(executionTarget === 'local' && localRuntimeArtifactSelectionActive());
  const keepPasses = new Set<string>();
  const artifacts = await emitSelectedLocalDevWorkflowEntries(entries, executionTarget, async selected => {
    const emitted = await emitWorkflowWorkers(selected, {
      outDir, applicationEntrypoint: entrypoint, executionTarget, packRetainedRuntime,
      ...(privateConfiguration ? { privateConfiguration } : {}),
    });
    if (pruneStalePasses && emitted.length > 0) {
      keepPasses.add(runtimeSharedChunkPass(root, emitted.map(artifact => artifact.sourcePath)));
    }
    return emitted;
  });
  if (pruneStalePasses && keepPasses.size > 0) {
    await pruneOtherSharedChunkPasses(root, keepPasses);
  }
  return artifacts;
}

export function applicationScheduleWorkflowGatewayCallers(
  graph: ApplicationGraph,
  worker: ApplicationWorkflowWorkerNode,
) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const workerTargets = new Map<string, string>();
  for (const reference of worker.handlers) {
    const handler = nodes.get(reference.nodeId);
    if (handler?.kind === 'workflowHandler') {
      const workflow = nodes.get(handler.workflow.nodeId);
      if (workflow?.kind === 'workflow') {
        workerTargets.set(
          workflow.id,
          `${workflow.contract.name}.${workflow.contract.version}`,
        );
      }
    } else if (handler?.kind === 'taskHandler') {
      const task = nodes.get(handler.task.nodeId);
      if (task?.kind === 'task') {
        workerTargets.set(
          task.id,
          `${task.contract.name}.${task.contract.version}`,
        );
      }
    }
  }
  const contracts = [...new Set(graph.nodes.flatMap((node) => {
    if (node.kind !== 'schedule') return [];
    const scheduler = nodes.get(node.scheduler.nodeId);
    if (scheduler?.kind !== 'provider' || scheduler.config?.qualification) return [];
    // A lowered durable target and every captured workflow or task handle start through this worker's gateway.
    const targets = [
      ...(node.target?.kind === 'durableStart' ? [node.target.durable.nodeId] : []),
      ...(node.workflowBindings ?? []).map((binding) => binding.target.nodeId),
    ];
    return targets.flatMap((target) => {
      const contract = workerTargets.get(target);
      return contract ? [contract] : [];
    });
  }))].sort();
  if (contracts.length === 0) return [];
  const name = kubernetesName(`${graph.metadata.name}-schedule-control`);
  const namespace = graph.metadata.namespace ?? 'default';
  const serviceAccount = name;
  return [{ nodeId: applicationScheduleControlIdentity(graph.metadata.name).nodeId, operator: name, namespace, serviceAccount, contracts }];
}

export function applicationActorWorkflowGatewayCallers(
  graph: ApplicationGraph,
  worker: ApplicationWorkflowWorkerNode,
) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const workerTargets = new Map<string, string>();
  for (const reference of worker.handlers) {
    const handler = nodes.get(reference.nodeId);
    if (handler?.kind === 'workflowHandler') {
      const workflow = nodes.get(handler.workflow.nodeId);
      if (workflow?.kind === 'workflow') {
        workerTargets.set(
          workflow.id,
          `${workflow.contract.name}.${workflow.contract.version}`,
        );
      }
    } else if (handler?.kind === 'taskHandler') {
      const task = nodes.get(handler.task.nodeId);
      if (task?.kind === 'task') {
        workerTargets.set(
          task.id,
          `${task.contract.name}.${task.contract.version}`,
        );
      }
    }
  }
  const contracts = [...new Set(graph.nodes.flatMap((node) => {
    if (node.kind !== 'actor') return [];
    return (node.workflowBindings ?? []).flatMap((binding) => {
      const contract = workerTargets.get(binding.target.nodeId);
      return contract ? [contract] : [];
    });
  }))].sort();
  if (contracts.length === 0) return [];
  const host = graph.nodes.find(
    (node) => node.kind === 'provider' && node.interface === 'ApplicationHost',
  );
  if (!host || host.kind !== 'provider') return [];
  const rawConfig = objectConfig(host.config);
  const hostConfig = rawConfig.host && typeof rawConfig.host === 'object' && !Array.isArray(rawConfig.host)
    ? objectConfig(rawConfig.host)
    : rawConfig;
  const name = kubernetesName(applicationGraphStringValue(hostConfig.name) ?? `${graph.metadata.name}-web`);
  const namespace = applicationGraphStringValue(hostConfig.namespace) ?? graph.metadata.namespace ?? 'default';
  const serviceAccount = applicationGraphStringValue(hostConfig.serviceAccountName) ?? name;
  return [{ nodeId: host.id, operator: name, namespace, serviceAccount, contracts }];
}

function applicationHttpWorkflowGatewayCallers(
  graph: ApplicationGraph,
  worker: ApplicationWorkflowWorkerNode,
) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const contractsByTarget = new Map<string, string>();
  for (const reference of worker.handlers) {
    const handler = nodes.get(reference.nodeId);
    if (handler?.kind === 'workflowHandler') {
      const target = nodes.get(handler.workflow.nodeId);
      if (target?.kind === 'workflow') {
        contractsByTarget.set(
          target.id,
          `${target.contract.name}.${target.contract.version}`,
        );
      }
    } else if (handler?.kind === 'taskHandler') {
      const target = nodes.get(handler.task.nodeId);
      if (target?.kind === 'task') {
        contractsByTarget.set(
          target.id,
          `${target.contract.name}.${target.contract.version}`,
        );
      }
    }
  }
  if (contractsByTarget.size === 0) return [];
  const defaultNamespace = workflowEngineWorkerNamespace(nodes.get(worker.workflowEngine.nodeId))
    ?? graph.metadata.namespace
    ?? 'default';
  return graph.nodes.flatMap((node) => {
    if (node.kind !== 'server') return [];
    const contracts = [...new Set(node.routes.flatMap((route) =>
      (route.functionNative?.workflowBindings ?? []).flatMap((binding) => {
        const contract = contractsByTarget.get(binding.target.nodeId);
        return contract ? [contract] : [];
      })))].sort();
    if (contracts.length === 0) return [];
    return [{
      nodeId: node.id,
      operator: node.name,
      namespace: applicationServerNamespace(graph, node, defaultNamespace),
      serviceAccount: kubernetesName(node.name),
      contracts,
    }];
  });
}

/** Exact selected query -> workflow edges create read-only workload callers, not runtime grant issuance. */
export function applicationQueryWorkflowObservationCallers(graph: ApplicationGraph, worker: ApplicationWorkflowWorkerNode, catalog: ApplicationOperationCatalog) {
  return graph.nodes.flatMap(gateway => {
    if (gateway.kind !== 'gateway') return [];
    const queryObservations = applicationQueryWorkflowObservationContracts(graph, gateway, catalog).flatMap(query =>
      query.bindings.filter(binding => binding.workerNodeId === worker.id).map(binding => ({
        contract: binding.contract, application: query.application, audience: query.audience,
        target: query.operation.authority.defaultScope, queryOperationId: query.operation.id,
        queryVersion: query.operation.version, catalogRevision: query.catalogRevision,
      })));
    if (!queryObservations.length) return [];
    const namespace = applicationGraphStringValue(gateway.deployment?.namespace) ?? graph.metadata.namespace ?? 'default';
    return [{ nodeId: gateway.id, operator: gateway.name, namespace,
      serviceAccount: kubernetesName(`${graph.metadata.name}-${gateway.name}`),
      contracts: [...new Set(queryObservations.map(value => value.contract))].sort(), queryObservations }];
  });
}
