import {
  type ApplicationCommandHandlerNode,
  type ApplicationGraph,
  type ApplicationModelNode,
  type ApplicationServerNode,
  applicationTransactionalDatabaseNodeId,
  normalizeApplicationGraph,
  sameApplicationTransactionalDatabase,
} from '@archimancy/core';
import { applicationFetchGatewayIdentityAuthorityDatabaseEnvironment } from './application-identity-evidence.js';

type RuntimeModel = ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };

/** Private compiler selection for an early lock scope, NOT runtime authority.
 * Require the same selected graph provider plus its complete connection identity;
 * equal environment spellings alone do not establish a shared authority store. */
export function applicationModelsShareAuthorityTransaction(graph: ApplicationGraph, left: ApplicationModelNode, right: ApplicationModelNode): boolean {
  const a = left.runtime, b = right.runtime;
  return Boolean(a && b && sameApplicationTransactionalDatabase(graph, left.database.nodeId, right.database.nodeId)
    && a.provider === b.provider && sameApplicationTransactionalDatabase(graph, a.providerNodeId, b.providerNodeId)
    && a.clusterName === b.clusterName && a.database === b.database
    && a.authorityName === b.authorityName && a.connectionEnvName === b.connectionEnvName
    && a.secretName === b.secretName && a.secretKey === b.secretKey && a.secretNamespace === b.secretNamespace);
}

function runtimeModels(graph: ApplicationGraph): readonly RuntimeModel[] {
  return graph.nodes.filter((node): node is RuntimeModel => node.kind === 'model' && node.runtime !== undefined);
}

function distinctRuntimeModels(graph: ApplicationGraph, models: readonly RuntimeModel[]): readonly RuntimeModel[] {
  const selected = new Map<string, RuntimeModel>();
  for (const model of models) {
    const previous = selected.get(model.runtime.connectionEnvName);
    // One environment value cannot denote conflicting physical databases.
    // Logical authority namespaces remain separate from connection deduplication.
    if (previous && (!sameApplicationTransactionalDatabase(graph, previous.database.nodeId, model.database.nodeId)
      || previous.runtime.clusterName !== model.runtime.clusterName
      || previous.runtime.database !== model.runtime.database
      || previous.runtime.secretName !== model.runtime.secretName
      || previous.runtime.secretNamespace !== model.runtime.secretNamespace
      || previous.runtime.secretKey !== model.runtime.secretKey)) {
      throw new Error(`Authority database ${model.runtime.connectionEnvName} resolves to conflicting connection identities.`);
    }
    selected.set(model.runtime.connectionEnvName, model);
  }
  return [...selected.values()];
}

/** Shared by HTTP emission and lifecycle planning: admission itself requires storage. */
export function applicationHttpDatabaseModels(
  graph: ApplicationGraph,
  server: ApplicationServerNode,
): readonly RuntimeModel[] {
  return distinctRuntimeModels(graph, applicationHttpDatabaseConsumerModels(graph, server));
}

/** The admission receipt store is selected by identity binding or canonical authority, not graph order. */
export function applicationTransactionalAuthorityModel(graph: ApplicationGraph, consumer = 'Generated typed HTTP'): RuntimeModel | undefined {
  const models = runtimeModels(graph);
  const identityBindings = new Set(graph.nodes.flatMap(node => {
    if (node.kind !== 'provider' || node.interface !== 'IdentityProvider' || node.config?.qualification) return [];
    const runtime = node.config?.identityRuntime;
    if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return [];
    const binding = Reflect.get(runtime, 'databaseProvider');
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return [];
    const id = Reflect.get(binding, 'nodeId');
    return typeof id === 'string' && id ? [applicationTransactionalDatabaseNodeId(graph, id) ?? id] : [];
  }));
  if (identityBindings.size > 1) {
    throw new Error(`${consumer} identity resolves ${identityBindings.size} transactional authority bindings; exactly one is required.`);
  }
  if (identityBindings.size === 1) {
    const providerId = [...identityBindings][0];
    const selected = distinctRuntimeModels(graph, models.filter(model => sameApplicationTransactionalDatabase(graph, model.database.nodeId, providerId)));
    // An identity database no model uses yet holds no admission authority.
    if (selected.length === 0) return undefined;
    if (selected.length !== 1) {
      throw new Error(`${consumer} identity authority binding ${providerId} resolves ${selected.length} runtime database environments; exactly one is required.`);
    }
    return selected[0];
  }
  const canonical = distinctRuntimeModels(graph, models.filter(model => model.runtime.authorityName === 'application'));
  if (canonical.length > 1) {
    throw new Error(`${consumer} resolves ${canonical.length} canonical application authority databases; exactly one is required.`);
  }
  if (canonical.length === 1) return canonical[0];
  const fallback = distinctRuntimeModels(graph, models);
  if (fallback.length > 1) {
    throw new Error(`${consumer} requires one transactional authority database; resolved ${fallback.length} without an explicit identity binding or unique canonical application authority.`);
  }
  return fallback[0];
}

/** Preserve every semantic model consumer before deduplicating physical connections. */
/**
 * The models a workload uses when it runs a command handler itself: the handler's model and the models its
 * transaction declares (a beforeCommit policy's `transaction.models`), which the policy reads and may write.
 */
export function applicationCommandHandlerDatabaseModelIds(handler: Pick<ApplicationCommandHandlerNode, 'model' | 'transaction'>): readonly string[] {
  return [handler.model.nodeId, ...handler.transaction.models.map(({ nodeId }) => nodeId)];
}

export function applicationHttpDatabaseConsumerModels(
  graph: ApplicationGraph,
  server: ApplicationServerNode,
): readonly RuntimeModel[] {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const modelIds = new Set(server.routes.flatMap(({ functionNative }) => [
    ...(functionNative?.operationBindings ?? []).flatMap(({ handler }) => {
      const node = nodes.get(handler.nodeId);
      return node?.kind === 'commandHandler' ? applicationCommandHandlerDatabaseModelIds(node) : [];
    }),
    ...(functionNative?.transaction?.models ?? []).map(({ nodeId }) => nodeId),
  ]));
  const models = runtimeModels(graph);
  const declared = models.filter(model => modelIds.has(model.id));
  distinctRuntimeModels(graph, declared);
  const authority = applicationTransactionalAuthorityModel(graph);
  if (declared.length > 0) return authority && !declared.some(model => model.id === authority.id)
    ? [...declared, authority] : declared;
  // Capability-free and workflow-only routes still retain authorization receipts.
  // Identity/canonical authority is an actual consumer even with no route model effects.
  return authority ? [authority] : [];
}

/** Persist compiler-selected authority dependencies before any target lowers the graph. */
export function applicationGraphWithRuntimeAuthorityDependencies(graph: ApplicationGraph): ApplicationGraph {
  const edges = [...graph.edges];
  const add = (workload: string, model: RuntimeModel) => {
    if (!edges.some(edge => edge.from.nodeId === workload && edge.to.nodeId === model.database.nodeId)) {
      edges.push({ from: { nodeId: workload }, relationship: 'dependsOn', to: { nodeId: model.database.nodeId } });
    }
  };
  for (const node of graph.nodes) {
    if (node.kind === 'server' && node.routes.some(route => route.functionNative)) {
      for (const model of applicationHttpDatabaseModels(graph, node)) add(node.id, model);
    }
  }
  const databases = distinctRuntimeModels(graph, runtimeModels(graph));
  const singleDatabase = databases.length === 1 ? databases[0] : undefined;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  for (const worker of graph.nodes.filter(node => node.kind === 'workflowWorker')) {
    const handlers = worker.handlers.map(reference => nodes.get(reference.nodeId));
    const classified = handlers.some(handler => {
      const target = handler?.kind === 'workflowHandler' ? nodes.get(handler.workflow.nodeId)
        : handler?.kind === 'taskHandler' ? nodes.get(handler.task.nodeId) : undefined;
      return (target?.kind === 'workflow' || target?.kind === 'task')
        && target.authority !== undefined && target.authority.classification !== 'application-policy';
    });
    if (!classified) continue;
    const hasDeclaredEffects = handlers.some(handler =>
      ((handler?.kind === 'taskHandler' || handler?.kind === 'workflowHandler') && Boolean(handler.signalBindings?.length))
      || (handler?.kind === 'taskHandler' && Boolean(handler.operations?.length)));
    // Declared effects carry their own dependencies. A classified worker with
    // no model operation or signal still needs the canonical receipt store.
    const model = hasDeclaredEffects
      ? singleDatabase
      : applicationTransactionalAuthorityModel(graph, `Workflow worker ${worker.id}`);
    if (model) add(worker.id, model);
  }
  const hosts = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
  if (hosts.length > 0) {
    const environment = applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph);
    if (environment) {
      const models = distinctRuntimeModels(graph, runtimeModels(graph).filter(model => model.runtime.connectionEnvName === environment));
      for (const host of hosts) for (const model of models) add(host.id, model);
    }
  }
  return normalizeApplicationGraph({ ...graph, edges });
}
