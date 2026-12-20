import { type ApplicationGraph, type ApplicationGraphNode, type ApplicationReactiveDatabaseRuntimeContract, applicationCommandEventLogProvider, applicationGatewayUsesIdentityProvider } from '@archimancy/core';

/**
 * Returns only provider references that are part of a graph node's declared
 * contract. This deliberately avoids walking arbitrary nested `nodeId`
 * properties: doing so could turn unrelated metadata into runtime authority.
 */
export function applicationWorkloadProviderNodeIds(node: ApplicationGraphNode | undefined, graph: ApplicationGraph): readonly string[] {
  if (!node) return [];
  switch (node.kind) {
    // Fetch/ApplicationHost records the identity it actually hydrates as an
    // explicit execution receiver. Scheduler receivers likewise name the provider
    // they execute; this grants no unrelated provider membership.
    case 'provider': return node.interface === 'IdentityProvider' || node.interface === 'Scheduler' ? [node.id] : [];
    case 'model': return [node.database.nodeId];
    // Command callers (tasks, agents, streams and gateways) publish through the
    // processor that owns this exact handler. The model store is not sufficient.
    case 'commandHandler': return [applicationCommandEventLogProvider(graph.nodes, new Set([node.id]), node.id).id];
    case 'server': {
      const handlers = new Set(node.routes.flatMap((route) =>
        (route.functionNative?.operationBindings ?? []).map(({ handler }) => handler.nodeId)));
      return [
        // Only generated typed HTTP hydrates the selected identity.
        ...(node.routes.some(route => route.functionNative) ? applicationWorkloadIdentityProviderNodeIds(graph) : []),
        ...(node.exposure ? [node.exposure.nodeId] : []),
        ...(handlers.size ? [applicationCommandEventLogProvider(graph.nodes, handlers, node.id).id] : []),
        ...node.routes.flatMap(({ functionNative }) => [
          ...(functionNative?.providerBindings ?? []).map(({ provider }) => provider.nodeId),
          ...(functionNative?.workflowEngine ? [functionNative.workflowEngine.nodeId] : []),
          ...(functionNative?.jobRuntime ? [functionNative.jobRuntime.nodeId] : []),
        ]),
      ];
    }
    case 'gateway': {
      const handlers = new Set(node.commands.map(({ handler }) => handler.nodeId));
      const actorQueries = node.queries.some(({ nodeId }) => {
        const query = graph.nodes.find(({ id }) => id === nodeId);
        return query?.kind === 'query' && (query.actorBindings?.length ?? 0) > 0;
      });
      return [
        ...(applicationGatewayUsesIdentityProvider(node) ? applicationWorkloadIdentityProviderNodeIds(graph) : []),
        ...(handlers.size || actorQueries ? [applicationCommandEventLogProvider(graph.nodes, handlers, node.id).id] : []),
      ];
    }
    case 'index': return [node.provider.nodeId];
    case 'counter': return node.provider ? [node.provider.nodeId] : [];
    case 'processor': return node.eventLog ? [node.eventLog.nodeId] : [];
    case 'taskHandler': return [
      node.workflowEngine.nodeId,
      ...(node.capabilities ?? []).map(({ nodeId }) => nodeId),
      ...(node.providerBindings ?? []).map(({ provider }) => provider.nodeId),
    ];
    case 'workflowHandler':
    case 'workflowWorker': return [node.workflowEngine.nodeId];
    case 'schedule': return [
      node.scheduler.nodeId,
      ...(node.providerBindings ?? []).map(({ provider }) => provider.nodeId),
    ];
    case 'lakehousePublication': return [node.dataset.nodeId, ...(node.eventLog ? [node.eventLog.nodeId] : [])];
    case 'actor': return [
      node.runtime.nodeId,
      ...(node.providerBindings ?? []).map(({ provider }) => provider.nodeId),
    ];
    case 'aiAgent': return [
      node.inference.nodeId,
      node.state.nodeId,
      ...(node.providerBindings ?? []).map(({ provider }) => provider.nodeId),
    ];
    case 'codeAgent': return [
      node.harness.nodeId,
      node.workspace.nodeId,
      node.source.nodeId,
      node.process.nodeId,
    ];
    case 'query': return [...(node.search ? [node.search.provider.nodeId] : []), ...(node.workflowObservationBindings ?? []).map(binding => binding.workflowEngine.nodeId)];
    case 'stream': return reactiveDatabaseProviderNodeIds(node.database, graph);
    // A feed worker constructs the private providers its source adapter reaches.
    case 'feed': return (node.providerBindings ?? []).map(({ provider }) => provider.nodeId);
    case 'streamProcessor': return [
      ...reactiveDatabaseProviderNodeIds(node.database, graph),
      ...(node.providerBindings ?? []).map(({ provider }) => provider.nodeId),
      ...(node.workflowEngine ? [node.workflowEngine.nodeId] : []),
    ];
    case 'projection': return [node.provider.nodeId];
    case 'objectStore': return [node.provider.nodeId];
    case 'exposure': return [
      node.provider.nodeId,
      ...(node.certificate ? [node.certificate.nodeId] : []),
      ...(node.dnsPublication ? [node.dnsPublication.nodeId] : []),
    ];
    default: return [];
  }
}

/** Exact semantic dependencies whose provider requirements belong to a workload. */
export function applicationWorkloadDependencyNodeIds(node: ApplicationGraphNode | undefined): readonly string[] {
  if (!node) return [];
  switch (node.kind) {
    case 'server': return [
      ...node.indexes.map(({ nodeId }) => nodeId),
      ...node.routes.flatMap(({ functionNative }) => [
        ...(functionNative?.operationBindings ?? []).flatMap(({ command, handler }) => [command.nodeId, handler.nodeId]),
        ...(functionNative?.transaction?.models ?? []).map(({ nodeId }) => nodeId),
        ...(functionNative?.objectBindings ?? []).map(({ store }) => store.nodeId),
        ...(functionNative?.workflowBindings ?? []).map(({ target }) => target.nodeId),
        ...(functionNative?.jobBindings ?? []).map(({ target }) => target.nodeId),
      ]),
    ];
    case 'processor': return node.handlers.map(({ nodeId }) => nodeId);
    case 'commandHandler': return [node.model.nodeId, node.command.nodeId, ...node.transaction.models.map(({ nodeId }) => nodeId), ...node.transaction.history.map(({ nodeId }) => nodeId), ...node.transaction.outbox.map(({ nodeId }) => nodeId)];
    case 'query': return [...node.reads.map(({ model }) => model.nodeId), ...(node.workflowObservationBindings ?? []).map(binding => binding.workflow.nodeId)];
    case 'gateway': return [...node.queries.map(({ nodeId }) => nodeId), ...node.commands.flatMap(({ command, handler }) => [command.nodeId, handler.nodeId]), ...node.subscriptions.map(({ nodeId }) => nodeId)];
    case 'workflowWorker': return node.handlers.map(({ nodeId }) => nodeId);
    case 'workflowHandler': return [node.workflow.nodeId, ...node.tasks.map(({ nodeId }) => nodeId), ...node.childWorkflows.map(({ nodeId }) => nodeId)];
    case 'taskHandler': return [node.task.nodeId, ...(node.operations ?? []).flatMap(({ command, handler }) => [command.nodeId, handler.nodeId]), ...(node.queries ?? []).map(({ query }) => query.nodeId), ...(node.projections ?? []).flatMap(({ projection, artifacts }) => [projection.nodeId, artifacts.nodeId]), ...(node.objects ?? []).map(({ store }) => store.nodeId), ...(node.actors ?? []).map(({ actor }) => actor.nodeId)];
    case 'aiAgent': return [...node.tools.flatMap(({ graphNode }) => graphNode ? [graphNode.nodeId] : []), ...(node.operations ?? []).flatMap(({ command, handler }) => [command.nodeId, handler.nodeId]), ...(node.queries ?? []).map(({ query }) => query.nodeId), ...(node.actors ?? []).map(({ actor }) => actor.nodeId)];
    case 'streamProcessor': return [node.source.nodeId, ...(node.functionNativeTransaction?.models ?? []).map(({ nodeId }) => nodeId), ...(node.operationBindings ?? []).flatMap(({ command, handler }) => [command.nodeId, handler.nodeId]), ...(node.queryBindings ?? []).map(({ query }) => query.nodeId), ...(node.actorBindings ?? []).map(({ actor }) => actor.nodeId), ...(node.applicationScheduleBindings ?? []).flatMap(({ schedule, scheduler }) => [schedule.nodeId, scheduler.nodeId]), ...(node.schedules ?? []).map(({ target }) => target.nodeId), ...(node.tasks ?? []).map(({ target }) => target.nodeId)];
    case 'projection': return [node.source.nodeId, ...(node.online?.rebuild.source ? [node.online.rebuild.source.nodeId] : [])];
    case 'subscription': return [node.source.nodeId];
    default: return [];
  }
}

/** The declared connection identity links stream/checkpoint storage to its model database authority. */
function reactiveDatabaseProviderNodeIds(
  database: ApplicationReactiveDatabaseRuntimeContract | undefined,
  graph: ApplicationGraph,
): readonly string[] {
  if (!database) return [];
  const providers = new Set(graph.nodes.flatMap((node) =>
    node.kind === 'model' && node.runtime
      && node.runtime.connectionEnvName === database.connectionEnvName
      && node.runtime.secretName === database.secretName
      && node.runtime.secretNamespace === database.secretNamespace
      && node.runtime.secretKey === database.secretKey
      ? [node.database.nodeId] : []));
  if (providers.size > 1) {
    throw new Error(`Reactive database ${database.connectionEnvName} resolves to multiple provider authorities.`);
  }
  return [...providers];
}


/** Bind the one selected unqualified identity for each workload that uses it. */
function applicationWorkloadIdentityProviderNodeIds(graph: ApplicationGraph): readonly string[] {
  const providers = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
    && !(node.config?.qualification && typeof node.config.qualification === 'object'
      && Reflect.get(node.config.qualification, 'name')));
  if (providers.length !== 1) throw new Error('WORKLOAD_IDENTITY_PROVIDER_SELECTION_INVALID');
  return providers.map(provider => provider.id);
}
