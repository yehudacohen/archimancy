// typecast-file-boundary: provider callback metadata is decoded from the
// validated ApplicationGraph before constructing one compiler-owned gateway.
import { createHash } from 'node:crypto';
import {
  type ApplicationGatewayNode,
  type ApplicationGraph,
  type ApplicationGraphEdge,
  type ApplicationFeedNode,
  type ApplicationLakehousePublicationNode,
  type ApplicationProfiledCallbackContract,
  type ApplicationProviderNode,
  type ApplicationScheduleNode,
  type ApplicationSerializedCallbackContract,
  applicationOperationId,
  applicationTransactionalDatabaseNodeId,
  canonicalJsonV1String,
  normalizeApplicationGraph,
} from '@archimancy/core';

import { applicationServerNamespace } from '../application-server-namespace.js';
import { applicationGraphStringValue } from '../application-installation-values.js';
import { applicationPrivateIdentityRuntime } from '../application-private-identity.js';

const generatedGatewayImage =
  'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface ApplicationEntrypointPublicSurface {
  readonly operationIds: readonly string[];
  readonly modelNames: readonly string[];
  readonly signalIds?: readonly string[];
  /** Durable handles explicitly exported from the application entrypoint. */
  readonly durables?: readonly {
    readonly kind: 'workflow' | 'task' | 'job';
    readonly id: string;
  }[];
  /** The selected artifact contains the generated application control boundary. */
  readonly hosted?: boolean;
  readonly schedules?: readonly ApplicationScheduleNode[];
  /** Feeds exported from the entrypoint (`feed(...)`); a polled feed also gets its framework poll schedule. */
  readonly feeds?: readonly ApplicationFeedNode[];
  readonly lakehousePublications?: readonly ApplicationLakehousePublicationNode[];
  /** Exported actor definitions are the only actor protocols publishable to browsers. */
  readonly actorIds?: readonly string[];
}

/**
 * Makes the application entrypoint's named exports the browser/server
 * publication boundary.
 *
 * A model export publishes its authorized operation family. A direct
 * operation export publishes only that operation. A public authored gateway
 * remains authoritative; compiler-owned internal receivers do not suppress
 * the registry-free browser gateway.
 */
export function applicationGraphWithEntrypointPublicSurface(
  graph: ApplicationGraph,
  surface: ApplicationEntrypointPublicSurface,
): ApplicationGraph {
  const graphWithExecutionSchedules = applicationGraphWithExecutionSchedules(
    resolveInferredHttpReceiverIdentity(graph),
    surface.durables ?? [],
  );
  const graphWithFeeds = applicationGraphWithEntrypointFeeds(graphWithExecutionSchedules.graph, surface.feeds ?? []);
  const graphWithSchedules = applicationGraphWithEntrypointSchedules(
    graphWithFeeds.graph,
    [
      ...graphWithExecutionSchedules.schedules,
      ...graphWithFeeds.schedules,
      ...(surface.schedules ?? []),
    ],
  );
  const graphWithPublications = applicationGraphWithEntrypointLakehousePublications(
    graphWithSchedules,
    surface.lakehousePublications ?? [],
  );
  const exportedOperations = new Set(surface.operationIds);
  // Keep direct operation exports distinct from model exports. Model exports
  // publish a model's read family and facade metadata, but they do not by
  // themselves authorize adding every command in the full application graph
  // to an authored public gateway. A gateway that was deliberately authored
  // query-only must retain that stable authority identity.
  const explicitlyExportedOperations = new Set(surface.operationIds);
  const exportedActorIds = new Set(surface.actorIds ?? []);
  const graphWithPublishedHttp = publishExportedHttpRoutes(
    graphWithPublications,
    exportedOperations,
  );
  const graphWithPublishedActors = publishExportedActors(
    graphWithPublishedHttp,
    exportedActorIds,
  );
  const exportedModels = new Set(surface.modelNames);
  const gateways = graphWithPublishedActors.nodes.filter(
    (node): node is ApplicationGatewayNode => node.kind === 'gateway',
  );
  const exportedSignals = new Set(surface.signalIds ?? []);
  const exportedSignalStreams = new Set(
    graphWithPublishedActors.nodes.flatMap((node) =>
      node.kind === 'stream'
      && node.signal
      && exportedSignals.has(node.signal.id)
        ? [node.id]
        : []),
  );
  const assignedSubscriptions = new Set(
    gateways.flatMap((gateway) =>
      gateway.subscriptions.map((reference) => reference.nodeId)),
  );
  const subscriptions = graphWithPublishedActors.nodes.flatMap((node) =>
    node.kind === 'subscription'
    && exportedSignalStreams.has(node.source.nodeId)
    && !assignedSubscriptions.has(node.id)
      ? [{ nodeId: node.id }]
      : []);
  // A public authored gateway is an explicit transport and authority
  // boundary. Its routing remains authoritative even when the same module
  // exports model handles for server-side use. Internal compiler receivers
  // still coexist with the registry-free browser path. Exported signal
  // capabilities are different: the entrypoint export is the explicit
  // publication decision, so subscriptions declared after the authored
  // gateway are attached to that same boundary.
  // The publication boundary is each authored public gateway. A profile
  // layout partition (`layout.http`) is a separate workload placed from one
  // authored gateway, serving a subset of its queries with narrower grants;
  // it is the same boundary, so it never makes publication ambiguous and
  // never receives attached operations. Its queries remain publicly served.
  const publicGateways = gateways.filter(
    (gateway) => gateway.visibility === 'public' && gateway.layout?.kind !== 'http',
  );
  const publicServingGateways = gateways.filter(
    (gateway) => gateway.visibility === 'public',
  );
  const nodes = new Map(graphWithPublishedActors.nodes.map((node) => [node.id, node]));

  for (const node of graphWithPublishedActors.nodes) {
    if (
      node.kind !== 'model'
      || !exportedModels.has(node.name)
    ) {
      continue;
    }
    for (const operation of node.common?.operations ?? []) {
      if (
        operation.authorization !== 'undeclared'
        && operation.authority?.classification !== 'unclassified'
        && operation.authority !== undefined
        && operation.transport === 'command'
      ) {
        exportedOperations.add(operation.publicId);
      }
    }
  }

  const selectedQueries = graphWithPublishedActors.nodes.filter(
    (node) =>
      node.kind === 'query'
      && (
        exportedOperations.has(node.publicId ?? `${node.name}.${node.version}`)
        || (
          node.modelOperation !== undefined
          && exportedModels.has(modelName(nodes, node.modelOperation.model.nodeId))
        )
      ),
  );
  const functionNativeCallbackQueryIds = new Set(
    graphWithPublishedActors.nodes.flatMap((node) => node.kind === 'server'
      ? node.routes.flatMap((route) =>
        route.functionNative?.queryBindings?.map((binding) => binding.query.nodeId) ?? [])
      : []),
  );
  // A query captured by an HTTP callback already has a compiler-owned
  // generated-deployment receiver. Re-exporting its operation name does not
  // turn that callback handle into a browser capability: keeping it on the
  // inferred receiver preserves the callback's placement and identity.
  const callbackOwnedQueryIds = new Set(
    graphWithPublishedActors.nodes.flatMap((node) => {
      if (node.kind !== 'gateway' || node.inference !== 'http-query-dependencies') return [];
      return node.queries.flatMap((reference) => {
        const query = graphWithPublishedActors.nodes.find(
          (candidate) => candidate.kind === 'query' && candidate.id === reference.nodeId,
        );
        return query?.kind === 'query'
          && ((query.httpReads?.length ?? 0) > 0 || functionNativeCallbackQueryIds.has(query.id))
          ? [query.id]
          : [];
      });
    }),
  );
  const explicitlyExportedCallbackQueryIds = new Set(
    selectedQueries
      .filter((query) =>
        query.kind === 'query'
        && callbackOwnedQueryIds.has(query.id)
        && explicitlyExportedOperations.has(
          query.publicId ?? `${query.name}.${query.version}`,
        ))
      .map((query) => query.id),
  );
  // An inferred HTTP receiver retains callback placement. A direct entrypoint
  // export is nevertheless an explicit browser publication decision, so that
  // exact query may also enter the public gateway without moving private
  // siblings or weakening its application-defined authorization.
  const publicSelectedQueries = selectedQueries.filter(
    (query) =>
      !callbackOwnedQueryIds.has(query.id)
      || explicitlyExportedCallbackQueryIds.has(query.id),
  );
  const selectedCommands = graphWithPublishedActors.nodes.flatMap((node) => {
    if (
      node.kind !== 'command'
      || !exportedOperations.has(node.name)
    ) {
      return [];
    }
    const handler = graphWithPublishedActors.nodes.find(
      (candidate) =>
        candidate.kind === 'commandHandler'
        && candidate.command.nodeId === node.id,
    );
    if (handler?.kind !== 'commandHandler') {
      throw new Error(
        `Exported application command ${node.name} has no canonical command handler.`,
      );
    }
    return [{ command: { nodeId: node.id }, handler: { nodeId: handler.id } }];
  });

  // Inferred HTTP receivers are placement fallbacks, not authored publication
  // decisions. Move explicitly exported reads to the public boundary, retaining
  // private siblings and leaving authored internal gateways untouched.
  const exportedQueryIds = new Set(selectedQueries.map(query => query.id));
  const entrypointOwnsHostedGateway =
    surface.hosted === true
    && publicGateways.length === 1
    && publicGateways[0]?.materialization === 'runtimeOnly';
  const relocatedQueryIds = new Map<string, ReadonlySet<string>>();
  const removedReceivers = new Set<string>();
  const placedNodes = graphWithPublishedActors.nodes.flatMap(node => {
    if ((!entrypointOwnsHostedGateway && publicGateways.length > 0)
      || node.kind !== 'gateway' || node.visibility !== 'internal'
      || node.inference !== 'http-query-dependencies') return [node];
    const moved = new Set(node.queries
      .filter(query => exportedQueryIds.has(query.nodeId) && !callbackOwnedQueryIds.has(query.nodeId))
      .map(query => query.nodeId));
    if (moved.size === 0) return [node];
    relocatedQueryIds.set(node.id, moved);
    const queries = node.queries.filter(query => !moved.has(query.nodeId));
    if (queries.length + node.commands.length + node.subscriptions.length === 0) {
      removedReceivers.add(node.id);
      return [];
    }
    return [{ ...node, queries }];
  });
  const graphWithQueryPlacement: ApplicationGraph = relocatedQueryIds.size === 0 ? graphWithPublishedActors : {
    ...graphWithPublishedActors,
    nodes: placedNodes,
    edges: graphWithPublishedActors.edges.filter(edge =>
      !removedReceivers.has(edge.from.nodeId) && !removedReceivers.has(edge.to.nodeId)
      && !(edge.relationship === 'exposes' && relocatedQueryIds.get(edge.from.nodeId)?.has(edge.to.nodeId))),
  };
  const assignedQueries = new Set(
    placedNodes.flatMap(node => node.kind === 'gateway' ? node.queries.map(query => query.nodeId) : []),
  );
  const publiclyAssignedQueries = new Set(
    publicServingGateways.flatMap((gateway) =>
      gateway.queries.map((query) => query.nodeId)),
  );
  const assignedCommands = new Set(
    gateways.flatMap((gateway) =>
      gateway.commands.map((reference) => reference.command.nodeId)),
  );
  const queries = publicSelectedQueries
    .filter((query) =>
      !assignedQueries.has(query.id)
      || (
        explicitlyExportedCallbackQueryIds.has(query.id)
        && !publiclyAssignedQueries.has(query.id)
      ))
    .map((query) => ({ nodeId: query.id }));
  const commands = selectedCommands.filter(
    (command) => !assignedCommands.has(command.command.nodeId),
  );
  if (publicGateways.length > 0) {
    const attachQueries = entrypointOwnsHostedGateway
      ? queries
      : queries.filter((query) =>
        explicitlyExportedCallbackQueryIds.has(query.nodeId));
    const attachCommands = entrypointOwnsHostedGateway
      ? commands.filter(({ command }) => {
        const node = nodes.get(command.nodeId);
        return node?.kind === 'command' && explicitlyExportedOperations.has(node.name);
      })
      : [];
    if (
      subscriptions.length === 0
      && attachQueries.length === 0
      && attachCommands.length === 0
    ) {
      return applicationGraphWithNativeModelGatewayPermissions(
        graphWithQueryPlacement,
        publicGateways,
        exportedModels,
      );
    }
    if (publicGateways.length !== 1) {
      throw new Error(
        `Application ${graph.metadata.name} exports browser operations but has ${publicGateways.length} public gateways; the publication boundary is ambiguous.`,
      );
    }
    const publicGateway = publicGateways[0];
    if (!publicGateway) {
      throw new Error(
        `Application ${graph.metadata.name} lost its public gateway during browser publication.`,
      );
    }
    const publishedGateway = {
      ...publicGateway,
      queries: [...publicGateway.queries, ...attachQueries],
      commands: [...publicGateway.commands, ...attachCommands],
      subscriptions: [...publicGateway.subscriptions, ...subscriptions],
    };
    return applicationGraphWithNativeModelGatewayPermissions(normalizeApplicationGraph({
      ...graphWithQueryPlacement,
      nodes: graphWithQueryPlacement.nodes.map((node) =>
        node.id === publicGateway.id ? publishedGateway : node),
      edges: [
        ...graphWithQueryPlacement.edges,
        ...gatewayEdges(
          publicGateway.id,
          attachQueries,
          attachCommands,
          subscriptions,
        ),
      ],
    }), [publishedGateway], exportedModels);
  }
  if (queries.length + commands.length + subscriptions.length === 0) {
    return graphWithQueryPlacement;
  }

  const gateway = generatedEntrypointGateway(
    graphWithQueryPlacement,
    queries,
    commands,
    subscriptions,
  );
  const gatewayNamespace = applicationGraphStringValue(gateway.deployment?.namespace);
  const gatewayCursorSecret = gateway.cursorSecret;
  const gatewayCursorSecretName = gatewayCursorSecret?.name;
  const alignedNodes = gatewayCursorSecret && gatewayCursorSecretName
    ? graphWithQueryPlacement.nodes.map((node) => {
        if (
          node.kind !== 'gateway'
          || (node.inference !== 'http-query-dependencies' && node.cursorSecretOrigin !== 'default')
          || !node.deployment
          || !node.cursorSecret
        ) {
          return node;
        }
        const receiverNamespace = applicationGraphStringValue(
          node.cursorSecret.namespace ?? node.deployment.namespace,
        );
        if (gatewayNamespace && receiverNamespace && receiverNamespace !== gatewayNamespace) {
          return node;
        }
        return {
          ...node,
          cursorSecret: {
            ...node.cursorSecret,
            name: gatewayCursorSecretName,
            key: gatewayCursorSecret.key,
          },
        };
      })
    : graphWithQueryPlacement.nodes;
  return applicationGraphWithNativeModelGatewayPermissions(normalizeApplicationGraph({
    ...graphWithQueryPlacement,
    nodes: [...alignedNodes, gateway],
    edges: [
      ...graphWithQueryPlacement.edges,
      ...gatewayEdges(gateway.id, queries, commands, subscriptions),
    ],
  }), [gateway], exportedModels);
}

/**
 * Native CRD create routes execute in the public application host rather than
 * through a separately generated command handler. Preserve that source-level
 * fact in the canonical graph as an exact permission owned by the one public
 * gateway, so target access planning never needs to reverse-engineer emitted
 * RBAC. Multiple public gateways are deliberately rejected because assigning
 * the native route to all of them would silently widen authority.
 */
function applicationGraphWithNativeModelGatewayPermissions(
  graph: ApplicationGraph,
  publicGateways: readonly ApplicationGatewayNode[],
  exportedModels: ReadonlySet<string>,
): ApplicationGraph {
  const resources = graph.nodes.flatMap((node) => {
    if (
      node.kind !== 'crd'
      || !node.create
      || !exportedModels.has(node.name)
      || !(node.common?.operations ?? []).some((operation) =>
        operation.operation === 'create'
        && operation.transport === 'command'
        && operation.authorization !== 'undeclared')
    ) return [];
    const apiGroup = node.resource.apiVersion.includes('/')
      ? node.resource.apiVersion.split('/')[0] ?? ''
      : '';
    return [{ apiGroup, plural: node.resource.plural, scope: node.resource.scope }];
  });
  if (resources.length === 0) return graph;
  if (publicGateways.length !== 1) {
    throw new Error(
      `Application ${graph.metadata.name} exports native Kubernetes create operations but has ${publicGateways.length} public gateways; the write authority boundary is ambiguous.`,
    );
  }
  const gateway = publicGateways[0];
  if (!gateway) return graph;
  const permissionId = `permission.${gateway.id}.native-model-operations`;
  if (graph.nodes.some(({ id }) => id === permissionId)) return graph;
  const rules = [...new Map(resources.map((resource) => [
    `${resource.apiGroup}/${resource.plural}/${resource.scope}`,
    {
      apiGroups: [resource.apiGroup],
      resources: [resource.plural],
      verbs: ['create'],
      scope: resource.scope,
    },
  ])).values()];
  return normalizeApplicationGraph({
    ...graph,
    nodes: [
      ...graph.nodes,
      {
        id: permissionId,
        kind: 'permission',
        name: `${gateway.name}-native-model-operations`,
        stability: 'internal',
        owner: { nodeId: gateway.id },
        mode: 'inferred',
        rules,
      },
    ],
    edges: [
      ...graph.edges,
      {
        from: { nodeId: permissionId },
        to: { nodeId: gateway.id },
        relationship: 'writes',
      },
    ],
  });
}

/**
 * Compatibility lowering for the pre-v0.8 `workflow(..., { crons })` surface.
 * The resulting occurrence is scheduler-owned, but the target run remains
 * workflow-owned and is admitted through the same private workflow gateway as
 * an ordinary typed invocation. The authored trigger is cleared from the
 * compiled workflow node so a provider cannot register a second native cron.
 */
function applicationGraphWithExecutionSchedules(
  graph: ApplicationGraph,
  exported: readonly { readonly kind: 'workflow' | 'task' | 'job'; readonly id: string }[],
): {
  readonly graph: ApplicationGraph;
  readonly schedules: readonly ApplicationScheduleNode[];
} {
  const durableNodeIds = reachableDurableScheduleTargets(graph, exported);
  const schedules: ApplicationScheduleNode[] = [];
  const nodes = graph.nodes.map((node) => {
    if (node.kind !== 'workflow' && node.kind !== 'task' && node.kind !== 'job') return node;
    if (durableNodeIds.has(node.id)) {
      const durableStartIdentity = durableStartScheduleIdentity(node.kind, node.id);
      schedules.push({
        id: `schedule.${durableStartIdentity}`,
        kind: 'schedule',
        name: durableStartIdentity,
        stability: 'stable',
        definition: {
          id: durableStartIdentity,
          configuration: 'dynamic',
          input: node.contract.input,
          timezone: 'UTC',
          overlap: 'allow',
          misfires: 'latest',
          maximumLatenessSeconds: 300,
          retry: { maxAttempts: 4, maximumAgeSeconds: 21_600 },
          requirements: {
            configuration: 'dynamic',
            cardinality: 'high',
            precision: 'second',
          },
        },
        scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
        state: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
        target: {
          kind: 'durableStart',
          durable: { kind: node.kind, nodeId: node.id },
          contract: {
            name: node.contract.name,
            version: node.contract.version,
            input: node.contract.input,
          },
          input: { kind: 'scheduleInput' },
        },
        functionNative: true,
      });
    }
    if (node.kind === 'task' || node.kind === 'job') return node;
    const identities = new Set<string>();
    for (const cron of node.triggers.crons) {
      const identity = workflowCronScheduleIdentity(node.id, cron.name);
      if (identities.has(identity)) {
        throw new Error(
          `Workflow ${node.contract.name}.${node.contract.version} declares duplicate cron identity ${cron.name}.`,
        );
      }
      identities.add(identity);
      schedules.push({
        id: `schedule.${identity}`,
        kind: 'schedule',
        name: identity,
        stability: 'stable',
        definition: {
          id: identity,
          configuration: 'fixed',
          cron: cron.expression,
          timezone: 'UTC',
          overlap: 'skip',
          misfires: 'latest',
          maximumLatenessSeconds: 300,
          retry: { maxAttempts: 4, maximumAgeSeconds: 21_600 },
          requirements: {
            configuration: 'fixed',
            cardinality: 'bounded',
            precision: 'minute',
          },
        },
        scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
        state: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
        target: {
          kind: 'durableStart',
          durable: { kind: 'workflow', nodeId: node.id },
          contract: {
            name: node.contract.name,
            version: node.contract.version,
            input: node.contract.input,
          },
          input: { kind: 'literal', value: cron.input },
        },
        functionNative: true,
      });
    }
    return node.triggers.crons.length > 0
      ? { ...node, triggers: { crons: [] } }
      : node;
  });
  return {
    graph: schedules.length > 0 ? normalizeApplicationGraph({ ...graph, nodes }) : graph,
    schedules,
  };
}

function reachableDurableScheduleTargets(
  graph: ApplicationGraph,
  exported: readonly { readonly kind: 'workflow' | 'task' | 'job'; readonly id: string }[],
): ReadonlySet<string> {
  const targets = new Set(
    exported.map(({ kind, id }) => `${kind}.${id}`),
  );
  for (const node of graph.nodes) {
    if (node.kind === 'streamProcessor') {
      for (const binding of node.schedules ?? []) {
        targets.add(binding.target.nodeId);
      }
    }
  }
  return targets;
}

function durableStartScheduleIdentity(kind: 'workflow' | 'task' | 'job', nodeId: string): string {
  const prefix = `${kind}.`;
  const durableId = nodeId.startsWith(prefix)
    ? nodeId.slice(prefix.length)
    : nodeId;
  return `${kind}-start.${durableId}`;
}

function workflowCronScheduleIdentity(workflowNodeId: string, cronName: string): string {
  const readable = `${workflowNodeId}.${cronName}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^[^a-z]+/u, '')
    .replace(/[-._]+$/u, '')
    .slice(0, 72);
  const digest = createHash('sha256')
    .update(`${workflowNodeId}\0${cronName}`)
    .digest('hex')
    .slice(0, 12);
  return `workflow-cron.${readable || 'workflow'}.${digest}`;
}

function publishExportedActors(
  graph: ApplicationGraph,
  actorIds: ReadonlySet<string>,
): ApplicationGraph {
  if (actorIds.size === 0) return graph;
  const available = new Set(
    graph.nodes.flatMap((node) => node.kind === 'actor' ? [node.definition.id] : []),
  );
  for (const actorId of actorIds) {
    if (!available.has(actorId)) {
      throw new Error(`Entrypoint exports actor ${actorId}, but the selected application graph does not contain it.`);
    }
  }
  const nodes = graph.nodes.map((node) => node.kind === 'actor' && actorIds.has(node.definition.id)
    ? { ...node, publication: { boundary: 'entrypoint-export' as const } }
    : node);
  return normalizeApplicationGraph({ ...graph, nodes });
}

function applicationGraphWithEntrypointLakehousePublications(
  graph: ApplicationGraph,
  publications: readonly ApplicationLakehousePublicationNode[],
): ApplicationGraph {
  if (publications.length === 0) return graph;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const requirementIds = new Set(graph.providerRequirements.map(({ id }) => id));
  const providerRequirements = [...graph.providerRequirements];
  const providerBindings = [...graph.providerBindings];
  const edges = [...graph.edges];
  const eventLogs = [...nodes.values()].filter(
    (node): node is Extract<ApplicationGraph['nodes'][number], { kind: 'provider' }> =>
      node.kind === 'provider'
      && node.interface === 'EventLog'
      && !node.config?.qualification,
  );
  if (eventLogs.length > 1) {
    throw new Error(`Lakehouse publications require exactly one application EventLog provider; found ${eventLogs.length}.`);
  }
  const eventLog = eventLogs[0] ?? defaultTargetSelectedEventLog();
  nodes.set(eventLog.id, eventLog);
  for (const publication of [...publications].sort((left, right) => left.id.localeCompare(right.id))) {
    const existing = nodes.get(publication.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(publication)) {
      throw new Error(`Entrypoint lakehouse publication ${publication.name} conflicts with application graph node ${publication.id}.`);
    }
    const provider = nodes.get(publication.dataset.nodeId);
    if (provider?.kind !== 'provider' || provider.interface !== 'LakehouseDataset') {
      throw new Error(`Lakehouse publication ${publication.name} requires provided qualified dataset ${publication.dataset.nodeId}.`);
    }
    const boundPublication = {
      ...publication,
      eventLog: { interface: 'EventLog' as const, nodeId: eventLog.id },
    };
    nodes.set(publication.id, boundPublication);
    const requirementId = `requirement.${publication.id}.dataset`;
    if (requirementIds.has(requirementId)) continue;
    requirementIds.add(requirementId);
    providerRequirements.push({
      id: requirementId,
      interface: 'LakehouseDataset',
      consumer: { nodeId: publication.id },
      provider: publication.dataset,
      required: true,
      purpose: 'lakehouseDataset',
      diagnostics: {
        missing: `Lakehouse publication ${publication.name} requires its qualified LakehouseDataset provider.`,
        ambiguous: `Lakehouse publication ${publication.name} must bind exactly one qualified LakehouseDataset provider.`,
      },
    });
    providerBindings.push({ requirement: requirementId, provider: publication.dataset, generatedResources: [], runtime: {} });
    edges.push({ from: { nodeId: publication.id }, to: { nodeId: publication.dataset.nodeId }, relationship: 'dependsOn' });
    const eventLogRequirementId = `requirement.${publication.id}.event-log`;
    if (!requirementIds.has(eventLogRequirementId)) {
      requirementIds.add(eventLogRequirementId);
      providerRequirements.push({
        id: eventLogRequirementId,
        interface: 'EventLog',
        consumer: { nodeId: publication.id },
        provider: boundPublication.eventLog,
        required: true,
        purpose: 'eventSubscription',
        diagnostics: {
          missing: `Lakehouse publication ${publication.name} requires the application EventLog provider.`,
          ambiguous: `Lakehouse publication ${publication.name} must bind exactly one EventLog provider.`,
        },
      });
      providerBindings.push({ requirement: eventLogRequirementId, provider: boundPublication.eventLog, generatedResources: [], runtime: {} });
      edges.push({ from: { nodeId: publication.id }, to: { nodeId: eventLog.id }, relationship: 'dependsOn' });
    }
  }
  return normalizeApplicationGraph({ ...graph, nodes: [...nodes.values()], edges, providerRequirements, providerBindings });
}

function defaultTargetSelectedEventLog(): ApplicationProviderNode<'EventLog'> {
  return {
    id: 'provider.event-log',
    kind: 'provider',
    name: 'EventLog',
    stability: 'stable',
    interface: 'EventLog',
    implementation: 'target-selected',
    contract: {
      apiVersion: 'archimancy.provider/v1alpha1',
      interface: 'EventLog',
      version: 'v1alpha1',
      requirements: [],
      guarantees: ['atLeastOnce', 'stableMessageIds', 'replay'],
      implementation: { name: 'target-selected' },
      surface: 'stablePublicApi',
      support: 'externalAuthority',
      diagnostics: [],
    },
    config: { selection: 'deployment-target' },
  };
}

function applicationGraphWithEntrypointSchedules(
  graph: ApplicationGraph,
  schedules: readonly ApplicationScheduleNode[],
): ApplicationGraph {
  if (schedules.length === 0) return graph;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const requirementIds = new Set(graph.providerRequirements.map((requirement) => requirement.id));
  const providerRequirements = [...graph.providerRequirements];
  const providerBindings = [...graph.providerBindings];
  const edges = [...graph.edges];
  for (const authoredSchedule of [...schedules].sort((left, right) => left.id.localeCompare(right.id))) {
    const state = resolveApplicationDatabase(graph, nodes, authoredSchedule.state.nodeId, `Schedule ${authoredSchedule.definition.id}`);
    const schedule: ApplicationScheduleNode = state === authoredSchedule.state.nodeId
      ? authoredSchedule
      : { ...authoredSchedule, state: { interface: 'TransactionalDatabase', nodeId: state } };
    const recorded = nodes.get(schedule.id);
    // A schedule the graph already records is the same schedule when it names the same database by another id.
    const existing = recorded?.kind === 'schedule' && applicationTransactionalDatabaseNodeId(nodes, recorded.state.nodeId) === state
      ? { ...recorded, state: schedule.state }
      : recorded;
    if (existing && JSON.stringify(existing) !== JSON.stringify(schedule)) {
      throw new Error(`Entrypoint schedule ${schedule.definition.id} conflicts with application graph node ${schedule.id}.`);
    }
    nodes.set(schedule.id, schedule);
    const provider = nodes.get(schedule.scheduler.nodeId);
    if (!provider) {
      if (schedule.scheduler.nodeId !== 'provider.scheduler') {
        throw new Error(
          `Entrypoint schedule ${schedule.definition.id} uses qualified Scheduler ${schedule.scheduler.nodeId}, but the application did not provide that qualification.`,
        );
      }
      nodes.set(schedule.scheduler.nodeId, {
        id: schedule.scheduler.nodeId,
        kind: 'provider',
        name: 'Scheduler',
        stability: 'stable',
        interface: 'Scheduler',
        implementation: 'target-selected',
        contract: {
          apiVersion: 'archimancy.provider/v1alpha1',
          interface: 'Scheduler',
          version: 'v1alpha1',
          requirements: ['idempotentOccurrenceAdmission', 'revisionedDesiredState', 'boundedMisfires'],
          guarantees: ['stableDefinitionIdentity', 'stableOccurrenceIdentity', 'overlapPolicy', 'causalPropagation'],
          implementation: { name: 'target-selected' },
          surface: 'stablePublicApi',
          support: 'externalAuthority',
          diagnostics: [],
        },
        config: { selection: 'deployment-target' },
      });
    } else if (provider.kind !== 'provider' || provider.interface !== 'Scheduler') {
      throw new Error(`Entrypoint schedule ${schedule.definition.id} requires Scheduler provider ${schedule.scheduler.nodeId}.`);
    }
    const stateProvider = nodes.get(schedule.state.nodeId);
    if (!stateProvider) {
      throw new Error(
        `Entrypoint schedule ${schedule.definition.id} uses missing state authority ${schedule.state.nodeId}.`,
      );
    }
    if (stateProvider.kind !== 'provider' || stateProvider.interface !== 'TransactionalDatabase') {
      throw new Error(`Entrypoint schedule ${schedule.definition.id} requires TransactionalDatabase state authority ${schedule.state.nodeId}.`);
    }
    for (const binding of schedule.providerBindings ?? []) {
      const callableProvider = nodes.get(binding.provider.nodeId);
      if (
        callableProvider?.kind !== 'provider'
        || callableProvider.interface !== binding.provider.interface
      ) {
        throw new Error(
          `Entrypoint schedule ${schedule.definition.id} references missing callable provider ${binding.provider.nodeId}.`,
        );
      }
      if (!edges.some(
        (edge) =>
          edge.from.nodeId === callableProvider.id
          && edge.to.nodeId === schedule.id
          && edge.relationship === 'provides',
      )) {
        edges.push({
          from: { nodeId: callableProvider.id },
          to: { nodeId: schedule.id },
          relationship: 'provides',
        });
      }
    }
    for (const binding of schedule.feedBindings ?? []) {
      // A captured feed is reached through its worker: the feed must be exported, like a route's captured feed.
      if (nodes.get(binding.feed.nodeId)?.kind !== 'feed') {
        throw new Error(`Schedule ${schedule.definition.id} captures feed ${binding.identifier}, but ${binding.feed.nodeId} is not exported from the entrypoint.`);
      }
      if (!edges.some((edge) => edge.from.nodeId === schedule.id && edge.to.nodeId === binding.feed.nodeId && edge.relationship === 'dependsOn')) {
        edges.push({ from: { nodeId: schedule.id }, to: { nodeId: binding.feed.nodeId }, relationship: 'dependsOn' });
      }
    }
    for (const binding of schedule.workflowBindings ?? []) {
      // A captured workflow or task handle is started through the private workflow gateway, against the registered
      // node's contract, like a route's captured handle.
      const durable = nodes.get(binding.target.nodeId);
      if (durable?.kind !== binding.kind) {
        throw new Error(`Schedule ${schedule.definition.id} captures ${binding.identifier}, but ${binding.kind} ${binding.target.nodeId} is not registered by the application.`);
      }
      if (
        durable.contract.name !== binding.contract.name
        || durable.contract.version !== binding.contract.version
        || canonicalJsonV1String(durable.contract.input) !== canonicalJsonV1String(binding.contract.input)
        || canonicalJsonV1String(durable.contract.output) !== canonicalJsonV1String(binding.contract.output)
      ) {
        throw new Error(`Schedule ${schedule.definition.id} captures ${binding.identifier}, whose contract does not match ${durable.id}.`);
      }
      if (!edges.some((edge) => edge.from.nodeId === schedule.id && edge.to.nodeId === durable.id && edge.relationship === 'dependsOn')) {
        edges.push({ from: { nodeId: schedule.id }, to: { nodeId: durable.id }, relationship: 'dependsOn' });
      }
    }
    for (const binding of schedule.queryBindings ?? []) {
      // A captured view runs in the schedule worker against its database, with its own authorization and budgets.
      if (nodes.get(binding.query.nodeId)?.kind !== 'query') {
        throw new Error(`Schedule ${schedule.definition.id} captures ${binding.identifier}, but view ${binding.query.nodeId} is not registered by the application.`);
      }
      if (!edges.some((edge) => edge.from.nodeId === schedule.id && edge.to.nodeId === binding.query.nodeId && edge.relationship === 'dependsOn')) {
        edges.push({ from: { nodeId: schedule.id }, to: { nodeId: binding.query.nodeId }, relationship: 'dependsOn' });
      }
    }
    if (schedule.target?.kind === 'feedPoll') {
      const feedId = schedule.target.feed.nodeId;
      if (nodes.get(feedId)?.kind !== 'feed') throw new Error(`Schedule ${schedule.definition.id} polls missing feed ${feedId}.`);
      if (!edges.some((edge) => edge.from.nodeId === schedule.id && edge.to.nodeId === feedId && edge.relationship === 'dependsOn')) {
        edges.push({ from: { nodeId: schedule.id }, to: { nodeId: feedId }, relationship: 'dependsOn' });
      }
    }
    if (schedule.target?.kind === 'durableStart') {
      const durable = nodes.get(schedule.target.durable.nodeId);
      if (durable?.kind !== schedule.target.durable.kind) {
        throw new Error(
          `Schedule ${schedule.definition.id} references missing ${schedule.target.durable.kind} target ${schedule.target.durable.nodeId}.`,
        );
      }
      if (
        durable.contract.name !== schedule.target.contract.name
        || durable.contract.version !== schedule.target.contract.version
        || canonicalJsonV1String(durable.contract.input)
          !== canonicalJsonV1String(schedule.target.contract.input)
      ) {
        throw new Error(
          `Schedule ${schedule.definition.id} durable target contract does not match ${durable.id}.`,
        );
      }
      if (!edges.some(
        (edge) => edge.from.nodeId === schedule.id
          && edge.to.nodeId === durable.id
          && edge.relationship === 'dependsOn',
      )) {
        edges.push({
          from: { nodeId: schedule.id },
          to: { nodeId: durable.id },
          relationship: 'dependsOn',
        });
      }
    }
    const requirementId = `requirement.${schedule.id}.scheduler`;
    if (!requirementIds.has(requirementId)) {
      requirementIds.add(requirementId);
      providerRequirements.push({
        id: requirementId,
        interface: 'Scheduler',
        consumer: { nodeId: schedule.id },
        provider: schedule.scheduler,
        required: true,
        purpose: 'scheduler',
        diagnostics: {
          missing: `Schedule ${schedule.definition.id} requires a Scheduler provider.`,
          ambiguous: `Schedule ${schedule.definition.id} has multiple Scheduler providers; bind exactly one.`,
        },
      });
      providerBindings.push({
        requirement: requirementId,
        provider: schedule.scheduler,
        generatedResources: [],
        runtime: {},
      });
      edges.push({
        from: { nodeId: schedule.id },
        to: { nodeId: schedule.scheduler.nodeId },
        relationship: 'dependsOn',
      });
    }
    const stateRequirementId = `requirement.${schedule.id}.state`;
    if (!requirementIds.has(stateRequirementId)) {
      requirementIds.add(stateRequirementId);
      providerRequirements.push({
        id: stateRequirementId,
        interface: 'TransactionalDatabase',
        consumer: { nodeId: schedule.id },
        provider: schedule.state,
        required: true,
        purpose: 'transactionalDatabase',
        diagnostics: {
          missing: `Schedule ${schedule.definition.id} requires one canonical TransactionalDatabase state authority.`,
          ambiguous: `Schedule ${schedule.definition.id} has multiple TransactionalDatabase state authorities; bind exactly one.`,
        },
      });
      providerBindings.push({
        requirement: stateRequirementId,
        provider: schedule.state,
        generatedResources: [],
        runtime: {},
      });
      edges.push({
        from: { nodeId: schedule.state.nodeId },
        to: { nodeId: schedule.id },
        relationship: 'provides',
      });
    }
  }
  return normalizeApplicationGraph({
    ...graph,
    nodes: [...nodes.values()],
    edges,
    providerRequirements,
    providerBindings,
  });
}

/**
 * Attaches exported feeds. A feed's TransactionalDatabase resolves as a model's does: its `database` option, then
 * the application default (`app.defaults({ database })`, followed through its alias), then the provider default.
 * The feed depends on the models its handler reaches, which must live in that database, and a polled feed gets an
 * ordinary framework schedule (overlap and misfires `skip`) whose occurrence polls the feed.
 */
function applicationGraphWithEntrypointFeeds(
  graph: ApplicationGraph,
  feeds: readonly ApplicationFeedNode[],
): { readonly graph: ApplicationGraph; readonly schedules: readonly ApplicationScheduleNode[] } {
  if (feeds.length === 0) return { graph, schedules: [] };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = [...graph.edges];
  const schedules: ApplicationScheduleNode[] = [];
  for (const authored of [...feeds].sort((left, right) => left.id.localeCompare(right.id))) {
    const database = resolveApplicationDatabase(graph, nodes, authored.database.nodeId, `Feed ${authored.definition.id}`);
    const feed: ApplicationFeedNode = { ...authored, database: { interface: 'TransactionalDatabase', nodeId: database } };
    const existing = nodes.get(feed.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(feed)) {
      throw new Error(`Entrypoint feed ${feed.definition.id} conflicts with application graph node ${feed.id}.`);
    }
    nodes.set(feed.id, feed);
    for (const model of feed.functionNativeTransaction?.models ?? []) {
      const node = nodes.get(model.nodeId);
      if (node?.kind !== 'model') {
        throw new Error(`Feed ${feed.definition.id} reaches model ${model.nodeId}, but that model is absent from the application graph. Register it with app.model(...).`);
      }
      const modelDatabase = node.database ? applicationTransactionalDatabaseNodeId(nodes, node.database.nodeId) : undefined;
      if (modelDatabase !== undefined && modelDatabase !== database) {
        throw new Error(`FEED_DATABASE_MISMATCH: Feed ${feed.definition.id} writes model ${node.name} in ${modelDatabase}, but its feed tables are in ${database}. A feed handler commits with its cursor in one database: give the feed that database with feed({ database }), or keep the model in the feed's database.`);
      }
      if (!edges.some((edge) => edge.from.nodeId === feed.id && edge.to.nodeId === model.nodeId && edge.relationship === 'dependsOn')) {
        edges.push({ from: { nodeId: feed.id }, to: { nodeId: model.nodeId }, relationship: 'dependsOn' });
      }
    }
    for (const binding of feed.providerBindings ?? []) {
      const provider = nodes.get(binding.provider.nodeId);
      if (provider?.kind !== 'provider' || provider.interface !== binding.provider.interface) {
        throw new Error(`Feed ${feed.definition.id} source adapter reaches provider ${binding.provider.nodeId}, which is absent from the application graph.`);
      }
      if (!edges.some((edge) => edge.from.nodeId === provider.id && edge.to.nodeId === feed.id && edge.relationship === 'provides')) {
        edges.push({ from: { nodeId: provider.id }, to: { nodeId: feed.id }, relationship: 'provides' });
      }
    }
    const { every, cron } = feed.definition.poll;
    if (every === undefined && cron === undefined) continue;
    schedules.push({
      id: applicationFeedPollScheduleNodeId(feed.definition.id),
      kind: 'schedule',
      name: `feed.${feed.definition.id}`,
      stability: 'stable',
      definition: {
        id: `feed.${feed.definition.id}`,
        configuration: 'fixed',
        ...(cron === undefined ? {} : { cron }),
        ...(every === undefined ? {} : { every }),
        timezone: 'UTC',
        overlap: 'skip',
        misfires: 'skip',
        maximumLatenessSeconds: 300,
        retry: { maxAttempts: 1, maximumAgeSeconds: 3_600 },
        requirements: { configuration: 'fixed', cardinality: 'bounded', precision: (parseDurationSecondsOrUndefined(every ?? '') ?? 60) < 60 ? 'second' : 'minute' },
      },
      scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
      state: { interface: 'TransactionalDatabase', nodeId: database },
      target: { kind: 'feedPoll', feed: { kind: 'feed', nodeId: feed.id } },
      functionNative: true,
    });
  }
  return { graph: { ...graph, nodes: [...nodes.values()], edges }, schedules };
}

/** The framework poll schedule of one feed. */
export function applicationFeedPollScheduleNodeId(feedId: string): string {
  return `schedule.feed.${feedId}`;
}

function parseDurationSecondsOrUndefined(value: string): number | undefined {
  const match = /^(\d+)(ms|s|m|h|d)$/u.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  return unit === 'ms' ? amount / 1_000 : unit === 's' ? amount : unit === 'm' ? amount * 60 : unit === 'h' ? amount * 3_600 : amount * 86_400;
}

/**
 * The canonical TransactionalDatabase of a framework store, schedule or feed (see
 * `applicationTransactionalDatabaseNodeId`). When the application binds none, the provider default is provisioned
 * under the unqualified default id.
 */
function resolveApplicationDatabase(
  graph: ApplicationGraph,
  nodes: Map<string, ApplicationGraph['nodes'][number]>,
  requested: string,
  label: string,
): string {
  const resolved = applicationTransactionalDatabaseNodeId(nodes, requested);
  if (resolved !== undefined) {
    if (!nodes.has(resolved)) {
      throw new Error(`${label} names TransactionalDatabase ${requested}, which the application does not bind.`);
    }
    return resolved;
  }
  const databases = [...nodes.values()].filter((node) => node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (databases.length > 1) {
    throw new Error(
      `${label} has ${databases.length} TransactionalDatabase candidates and no unqualified application default. Bind the intended authority with app.defaults({ database }).`,
    );
  }

  const namespace = graph.metadata.namespace ?? 'default';
  const clusterName = `${graph.metadata.name}-schedule-state`;
  const provisioned = 'provider.TransactionalDatabase';
  nodes.set(provisioned, {
    id: provisioned,
    kind: 'provider',
    name: 'TransactionalDatabase',
    stability: 'stable',
    interface: 'TransactionalDatabase',
    implementation: 'postgres',
    contract: {
      apiVersion: 'archimancy.provider/v1alpha1',
      interface: 'TransactionalDatabase',
      version: 'v1alpha1',
      requirements: ['applicationRuntimeBinding'],
      guarantees: ['sameDomainTransactions', 'durableResults', 'transactionalOutbox'],
      implementation: { name: 'postgres' },
      surface: 'stablePublicApi',
      support: 'implemented',
      diagnostics: [],
    },
    config: {
      transactionalDatabase: {
        kind: 'postgres',
        name: clusterName,
        clusterName,
        namespace,
        database: graph.metadata.name,
        ownership: 'direct-provisioned',
        lifecycle: { deletionPolicy: 'delete' },
      },
    },
  });
  return provisioned;
}

function publishExportedHttpRoutes(
  graph: ApplicationGraph,
  exportedOperations: ReadonlySet<string>,
): ApplicationGraph {
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.kind !== 'server') return node;
    let serverChanged = false;
    const routes = node.routes.map((route) => {
      if (!route.functionNative) return route;
      const operationId = applicationOperationId({
        domain: 'http',
        owner: node.name,
        operation: route.id,
      });
      if (!exportedOperations.has(operationId)) return route;
      serverChanged = true;
      return {
        ...route,
        functionNative: {
          ...route.functionNative,
          publication: {
            boundary: 'entrypoint-export' as const,
          },
        },
      };
    });
    if (!serverChanged) return node;
    changed = true;
    return { ...node, routes };
  });
  // A typed route is published only through its exported handle; a
  // server-only route says so with `internal: true`, and webhooks are served
  // by their own receiver. Anything else would be silently unreachable.
  const unexported: string[] = [], contradictory: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'server') continue;
    for (const route of node.routes) {
      if (!route.functionNative || route.functionNative.webhookAuthentication) continue;
      const operationId = applicationOperationId({ domain: 'http', owner: node.name, operation: route.id });
      const label = `${operationId} (${route.method ?? 'POST'} ${route.path})`;
      if (exportedOperations.has(operationId) && route.functionNative.internal) contradictory.push(label);
      else if (!exportedOperations.has(operationId) && !route.functionNative.internal) unexported.push(label);
    }
  }
  if (contradictory.length > 0) {
    throw new Error(`APPLICATION_HTTP_ROUTE_INTERNAL_EXPORTED: ${contradictory.sort().join(', ')}. An internal route is server-only; remove its entrypoint export or drop \`internal: true\`.`);
  }
  if (unexported.length > 0) {
    throw new Error(`APPLICATION_HTTP_ROUTE_NOT_EXPORTED: ${unexported.sort().join(', ')}. Export the route's operation from the application entrypoint, or declare it server-only with \`internal: true\`.`);
  }
  return changed ? normalizeApplicationGraph({ ...graph, nodes }) : graph;
}

/**
 * A generated gateway registered before the selected profile supplied an IdentityProvider carries no
 * authentication. Resolve it against the selected graph; the compiler-owned HTTP receiver also follows its callers'
 * namespace.
 */
function resolveInferredHttpReceiverIdentity(graph: ApplicationGraph): ApplicationGraph {
  let changed = false;
  const nodes = graph.nodes.map(node => {
    if (node.kind !== 'gateway') return node;
    const inferred = node.inference === 'http-query-dependencies';
    if (inferred && (node.visibility !== 'internal' || node.materialization !== 'generatedDeployment')) {
      throw new Error(`Inferred HTTP receiver ${node.id} has an invalid identity resolution boundary.`);
    }
    const deferred = node.materialization === 'generatedDeployment' && node.deployment !== undefined
      && !node.authenticationSource && !node.authenticationProfile;
    if (!inferred && !deferred) return node;
    const namespace = inferred ? httpQueryNamespace(graph, node.queries) : undefined;
    const authentication = node.authenticationSource || node.authenticationProfile
      ? {} : generatedGatewayAuthentication(graph, node.id, namespace ?? applicationGraphStringValue(node.deployment?.namespace) ?? 'default');
    if (!namespace && Object.keys(authentication).length === 0 && node.authenticationOrigin === 'identity-provider') return node;
    changed = true;
    return { ...node, ...authentication, authenticationOrigin: 'identity-provider' as const,
      ...(namespace && node.deployment ? { deployment: { ...node.deployment, namespace } } : {}),
    };
  });
  return changed ? normalizeApplicationGraph({ ...graph, nodes }) : graph;
}

/** Compiler-owned receivers follow the same namespace resolver as their HTTP callers. */
function httpQueryNamespace(graph: ApplicationGraph, queries: ApplicationGatewayNode['queries']): string | undefined {
  const queryIds = new Set(queries.map(query => query.nodeId));
  const namespaces = new Set(graph.nodes.flatMap(node => node.kind === 'server'
    && node.routes.some(route => route.functionNative?.queryBindings?.some(binding => queryIds.has(binding.query.nodeId)))
      ? [applicationServerNamespace(graph, node)] : []));
  if (namespaces.size > 1) {
    throw new Error('Compiler-owned query gateway has HTTP callers in multiple namespaces; declare compatible explicit placement.');
  }
  return namespaces.values().next().value;
}

function generatedGatewayAuthentication(graph: ApplicationGraph, workloadId: string, namespace: string): Pick<ApplicationGatewayNode,
  'authenticationSource' | 'authenticationDependencies' | 'authenticationLocation' | 'authenticationUnresolved' | 'authenticationProfile'> {
  const identity = graph.nodes.filter(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !record(node.config).qualification,
  );
  if (identity.length !== 1) {
    throw new Error(
      `APPLICATION_GATEWAY_IDENTITY_REQUIRED: gateway ${workloadId} in application ${graph.metadata.name} requires exactly one unqualified IdentityProvider from the application or its selected profile; found ${identity.length}.`,
    );
  }
  const identityConfig = record(record(identity[0]?.config).identity);
  const authenticationProfile = profiledCallback(
    identityConfig.authenticationProfile,
    'authentication',
  );
  const authentication = serializedCallback(
    identityConfig,
    'authentication',
  );
  if (!authenticationProfile && !authentication) {
    const provider = identity[0];
    if (provider && applicationPrivateIdentityRuntime(graph, provider, namespace, workloadId)) {
      // Match the authoring boundary's fail-closed marker. The reactive emitter
      // must hydrate this exact selected constructor before serving requests.
      return { authenticationSource: `async () => { throw new Error('Selected private IdentityProvider was not hydrated in this managed admission workload.'); }` };
    }
    throw new Error(
      `Application ${graph.metadata.name} exports browser operations, but its IdentityProvider has no portable authentication callback.`,
    );
  }
  return authenticationProfile ? { authenticationProfile }
    : authentication ? callbackFields(authentication, 'authentication') : {};
}

function generatedEntrypointGateway(
  graph: ApplicationGraph,
  queries: ApplicationGatewayNode['queries'],
  commands: ApplicationGatewayNode['commands'],
  subscriptions: ApplicationGatewayNode['subscriptions'],
): ApplicationGatewayNode {
  // Inferred publication cannot invent the application's transport policy.
  // A transactional beforeCommit callback is optional and owns a different
  // boundary; it cannot substitute for an authored gateway authorizeCommand.
  const selectedNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const reference of commands) {
    const command = selectedNodes.get(reference.command.nodeId);
    const handler = selectedNodes.get(reference.handler.nodeId);
    const model = handler?.kind === 'commandHandler' ? selectedNodes.get(handler.model.nodeId) : undefined;
    if (command?.kind !== 'command' || handler?.kind !== 'commandHandler'
      || handler.command.nodeId !== command.id || model?.kind !== 'model') {
      throw new Error('Automatic browser publication requires an exact model command binding.');
    }
    const operations = (model.common?.operations ?? []).filter((operation) =>
      operation.transport === 'command' && operation.publicId === command.name);
    const owners = graph.nodes.flatMap((node) =>
      node.kind === 'model' || node.kind === 'crd'
        ? (node.common?.operations ?? [])
          .filter((operation) => operation.transport === 'command' && operation.publicId === command.name)
          .map(() => node.id)
        : []);
    if (operations.length > 1 || owners.some((owner) => owner !== model.id)) {
      throw new Error('Automatic browser publication has ambiguous model command authority.');
    }
    if (operations[0]?.authority?.classification === 'application-policy') {
      throw new Error(
        'Automatic browser publication cannot supply application policy for command '
        + command.name + '; declare an explicit public gateway with authorizeCommand.',
      );
    }
    // Missing/unclassified metadata still follows the existing canonical
    // catalog/static-manifest validator. This check supplies no authority.
  }
  const name = graph.nodes.some(
    (node) => node.kind === 'gateway' && node.name === 'web',
  )
    ? 'browser-exports'
    : 'web';
  const authentication = generatedGatewayAuthentication(graph, `gateway.${name}`,
    applicationGraphStringValue(graph.metadata.namespace) ?? httpQueryNamespace(graph, queries) ?? `${graph.metadata.name}-system`);
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const applicationHostOwnsSurface =
    graph.nodes.some(
      (node) =>
        node.kind === 'provider'
        && node.interface === 'ApplicationHost',
    )
    && commands.length === 0
    && subscriptions.length === 0
    && queries.every((reference) => {
      const node = nodes.get(reference.nodeId);
      return node?.kind === 'query' && node.kubernetes !== undefined;
    });
  const gatewayNamespace = graph.metadata.namespace ?? httpQueryNamespace(graph, queries) ?? `${graph.metadata.name}-system`;
  const gatewayNamespaceText = applicationGraphStringValue(gatewayNamespace);
  const explicitHostCursor = (() => {
    const host = graph.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'ApplicationHost',
    );
    if (host?.kind !== 'provider') return undefined;
    const hostConfig = host.config?.host;
    if (!hostConfig || typeof hostConfig !== 'object' || Array.isArray(hostConfig)) return undefined;
    const hostNamespace = applicationGraphStringValue(Reflect.get(hostConfig, 'namespace'))
      ?? applicationGraphStringValue(graph.metadata.namespace);
    if (gatewayNamespaceText && hostNamespace && hostNamespace !== gatewayNamespaceText) return undefined;
    const cursor = Reflect.get(hostConfig, 'cursorSecret');
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
    const cursorName = applicationGraphStringValue(Reflect.get(cursor, 'name'));
    if (!cursorName) return undefined;
    const cursorKey = applicationGraphStringValue(Reflect.get(cursor, 'key')) ?? 'key';
    return { name: cursorName, key: cursorKey };
  })();
  return {
    id: `gateway.${name}`,
    kind: 'gateway',
    name,
    stability: 'stable',
    visibility: 'public',
    queries,
    commands,
    subscriptions,
    transport: 'http-sse',
    authentication: 'external-provider',
    authenticationOrigin: 'identity-provider',
    trustedContextAdmission: 'server-validated',
    browserCredentials: 'forbidden',
    subscriptionLimits: { perPrincipal: 20, total: 1_000 },
    routes: {
      snapshots: '/queries/:query/snapshot',
      subscriptions: '/queries/:query/subscribe',
      streamReplay: '/streams/:subscription/replay',
      streamSubscriptions: '/streams/:subscription/subscribe',
      commandSubmission: '/commands/:command/submit',
      commandProgress: '/commands/:command/progress',
    },
    resume: 'resumableInvalidation',
    // The Start server already materializes Kubernetes-native model reads and
    // creates through its generated Fetch gateway. Keep the compiler-owned
    // publication node as routing/authority metadata, but do not emit a
    // second Deployment with the ApplicationHost's Kubernetes identity.
    // Relational queries, durable commands, and subscriptions still require
    // their independently scaled generated gateway.
    materialization: applicationHostOwnsSurface
      ? 'runtimeOnly'
      : 'generatedDeployment',
    ...authentication,
    commandAuthorizationSource: 'async () => true',
    cursorSecret: {
      apiVersion: 'v1',
      kind: 'Secret',
      name: explicitHostCursor?.name ?? `${graph.metadata.name}-web-cursor`,
      key: explicitHostCursor?.key ?? 'key',
    },
    deployment: {
      namespace: gatewayNamespace,
      image: generatedGatewayImage,
      replicas: 1,
      port: 8080,
    },
  };
}

function gatewayEdges(
  gateway: string,
  queries: ApplicationGatewayNode['queries'],
  commands: ApplicationGatewayNode['commands'],
  subscriptions: ApplicationGatewayNode['subscriptions'],
): readonly ApplicationGraphEdge[] {
  return [
    ...queries.map((query) => ({
      from: { nodeId: gateway },
      to: query,
      relationship: 'exposes' as const,
    })),
    ...commands.map((command) => ({
      from: { nodeId: gateway },
      to: command.command,
      relationship: 'exposes' as const,
    })),
    ...subscriptions.map((subscription) => ({
      from: { nodeId: gateway },
      to: subscription,
      relationship: 'exposes' as const,
    })),
  ];
}

function modelName(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  nodeId: string,
): string {
  const node = nodes.get(nodeId);
  return node?.kind === 'model' || node?.kind === 'crd' ? node.name : '';
}

function profiledCallback(
  value: unknown,
  prefix: string,
): ApplicationProfiledCallbackContract | undefined {
  const source = record(value);
  const selector = source.selector;
  const cases = record(source.cases);
  const fallback = serializedCallback(record(source.default), prefix);
  if (
    typeof selector !== 'string'
    || !fallback
    || Object.keys(cases).length === 0
  ) {
    return undefined;
  }
  const decoded = Object.fromEntries(
    Object.entries(cases).map(([variant, candidate]) => {
      const callback = serializedCallback(record(candidate), prefix);
      if (!callback) {
        throw new Error(
          `Identity profile ${variant} has no portable ${prefix} callback.`,
        );
      }
      return [variant, callback];
    }),
  );
  return { selector, cases: decoded, default: fallback };
}

function serializedCallback(
  value: Readonly<Record<string, unknown>>,
  prefix: string,
): ApplicationSerializedCallbackContract | undefined {
  const source = value[`${prefix}Source`];
  if (typeof source !== 'string' || !source.trim()) return undefined;
  const dependencies = value[`${prefix}Dependencies`];
  const location = value[`${prefix}Location`];
  const unresolved = value[`${prefix}Unresolved`];
  return {
    source,
    ...(dependencies && typeof dependencies === 'object'
      ? {
          dependencies:
            dependencies as NonNullable<
              ApplicationSerializedCallbackContract['dependencies']
            >,
        }
      : {}),
    ...(location && typeof location === 'object'
      ? {
          location:
            location as NonNullable<
              ApplicationSerializedCallbackContract['location']
            >,
        }
      : {}),
    ...(Array.isArray(unresolved)
      ? {
          unresolved: unresolved.filter(
            (entry): entry is string => typeof entry === 'string',
          ),
        }
      : {}),
  };
}

function callbackFields(
  callback: ApplicationSerializedCallbackContract,
  prefix: 'authentication',
): Pick<
  ApplicationGatewayNode,
  | 'authenticationSource'
  | 'authenticationDependencies'
  | 'authenticationLocation'
  | 'authenticationUnresolved'
> {
  return {
    authenticationSource: callback.source,
    ...(callback.dependencies
      ? { authenticationDependencies: callback.dependencies }
      : {}),
    ...(callback.location
      ? { authenticationLocation: callback.location }
      : {}),
    ...(callback.unresolved
      ? { authenticationUnresolved: callback.unresolved }
      : {}),
  };
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}
