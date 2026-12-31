// Per-workload PostgreSQL access (docs/per-workload-postgres-roles.md).
//
// From a workload connection's declared database consumers, infer the tables
// its own login role may use: a model it writes (commands, transactions,
// processors), the models a query reads, the framework tables of the
// database (a query-only gateway only the authority, catalog and observation
// tables and the change index columns it reads), for runtime secrets the vault tables and request functions, and
// for schedules, stream processors and feeds their stores' tables, and for a search
// query its index's source models and the search tables in each PostgreSQL
// search schema its provider may select. A consumer whose store still creates its schema at startup is
// named in `deferredStores`; the workload then keeps the shared runtime role
// for that database until the store moves its DDL into migrations.
import type { ApplicationGraph, ApplicationGraphNode, ApplicationImplementationPlan } from '@archimancy/core';
import type { ApplicationLayoutDatabaseEndpoint, ApplicationLayoutReadEndpointMode } from '@archimancy/core/layout';
import { type ApplicationLocalWorkloadTableAccess, type ApplicationRuntimeArtifact, applicationPostgresFrameworkFunctions, applicationPostgresFrameworkTables, applicationPostgresModelChangeInvalidationColumns, applicationPostgresModelChangePositionFunction,
  applicationPostgresQueryGatewayFrameworkTables, applicationPostgresRuntimeSecretTables,
  applicationPostgresApprovalTables, applicationPostgresFeedTables, applicationPostgresJobTables, applicationPostgresQueryBatchTables, applicationPostgresSagaTables, applicationPostgresScheduleTables, applicationPostgresSearchTables, applicationPostgresStandingApprovalTables, applicationPostgresStreamProcessorTables,
  applicationPrivatePostgresConnectionIdentity, applicationRuntimeArtifactId, applicationRuntimeSecretConnectionAlias } from '@archimancy/deployment-contract';
import { applicationAnonymousIntakeAppendOnly } from './anonymous-intake-access.js';
import type { ApplicationImplementationRuntimeConnection } from './implementation-runtime-connections.js';
import { type ApplicationImplementationWorkloadConnection, applicationImplementationWorkloadConnections } from './implementation-workload-connections.js';

type ApplicationLocalWorkloadDatabaseAccess = {
  readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
  readonly functions: readonly string[];
  readonly deferredStores: readonly string[];
  readonly databaseEndpoint?: ApplicationLayoutDatabaseEndpoint;
  readonly readEndpointMode?: ApplicationLayoutReadEndpointMode;
};
const queryGatewayFrameworkTableSet = new Set(applicationPostgresQueryGatewayFrameworkTables);

/**
 * Every database connection slot of the Local workloads (one per runtime artifact) with its login role's access.
 * Pure: graph, plan and the compiled runtime artifacts only. The Local lowering uses exactly this, and
 * `scripts/list-deferred-stores.mjs` uses it to list an application's deferred stores from a compile output.
 */
export function applicationLocalWorkloadDatabaseConnections(input: {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
}): readonly (ApplicationImplementationWorkloadConnection & ApplicationLocalWorkloadDatabaseAccess)[] {
  const { graph, plan } = input;
  // A process group hosts several stream handlers in one process. Each member
  // keeps its own consumers, so its own connection and login role, under its
  // environment scope: the members are placed as scoped artifacts of one workload.
  // Operators are deployment infrastructure. The artifact inventory verifies
  // their executable, while only application workloads receive database roles.
  const placed = input.artifacts.filter(artifact => artifact.role !== 'operator').map(artifact => {
    const workloadIdentity = `runtime:${applicationRuntimeArtifactId(artifact)}`;
    if (!artifact.processGroupMembers) {
      return { members: [artifact], placement: { workloadIdentity, artifactIds: [applicationRuntimeArtifactId(artifact)],
        executionNodeIds: artifact.executionNodeIds ?? [], environmentScopes: [{ identity: 'process', artifactIds: [applicationRuntimeArtifactId(artifact)] }] } };
    }
    const { processGroupMembers, ...host } = artifact;
    const scoped = processGroupMembers.map(member => ({ scope: member.scope, artifact: { ...host, nodeId: member.nodeId,
      executionNodeIds: [member.nodeId], databaseConsumerNodeIds: [...member.databaseConsumerNodeIds] } }));
    const members = scoped.map(member => member.artifact);
    return { members, placement: { workloadIdentity, artifactIds: members.map(applicationRuntimeArtifactId),
      executionNodeIds: members.map(member => member.nodeId),
      environmentScopes: scoped.map(member => ({ identity: member.scope, artifactIds: [applicationRuntimeArtifactId(member.artifact)] })) } };
  });
  const artifacts = placed.flatMap(entry => entry.members);
  const placements = placed.map(entry => entry.placement);
  const selectedConnections = applicationImplementationWorkloadConnections({ graph, plan, artifacts, placements });
  const unscopedConnections = [...selectedConnections];
  // The emitter names the exact declared signal database only when the worker
  // consumes signals. No host alias, role-based default or stream-kind guess.
  for (const artifact of artifacts) {
    const signalSlot = artifact.signalDatabaseConnectionEnvName;
    if (signalSlot === undefined) continue;
    const workloadIdentity = `runtime:${applicationRuntimeArtifactId(artifact)}`;
    const scoped = selectedConnections.filter(connection => connection.workloadIdentity === workloadIdentity
      && connection.environmentScopeIdentity === 'process');
    const candidates = scoped.filter(connection => connection.connectionEnvName === signalSlot);
    if (candidates.length === 0) throw new Error('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_MISSING');
    if (candidates.length !== 1) throw new Error('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_AMBIGUOUS');
    const selected = candidates[0];
    if (!selected) throw new Error('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_MISSING');
    const authorityKey = (connection: typeof scoped[number]) => JSON.stringify([
      connection.implementationId, connection.configurationDigest, connection.runtimeAdapter,
    ]);
    const existing = scoped.find(connection => connection.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL');
    if (existing && authorityKey(existing) !== authorityKey(selected)) throw new Error('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_AMBIGUOUS');
    if (!existing) unscopedConnections.push({ ...selected, connectionEnvName: 'ARCHIMANCY_SIGNAL_DATABASE_URL' });
  }
  // One login role per workload (or group member) and database: every slot of the pair shares its access.
  const accessKey = (connection: ApplicationImplementationWorkloadConnection) => JSON.stringify([connection.workloadIdentity,
    connection.environmentScopeIdentity, connection.implementationId]);
  const nodesById = new Map<string, ApplicationGraphNode>(graph.nodes.map(node => [node.id, node]));
  const artifactsById = new Map(artifacts.map(artifact => [applicationRuntimeArtifactId(artifact), artifact]));
  const databaseAccess = new Map([...new Set(unscopedConnections.map(accessKey))].map(key => {
    const groupConnections = unscopedConnections.filter(connection => accessKey(connection) === key);
    const consumers = groupConnections.flatMap(connection => connection.consumers);
    const access = applicationLocalWorkloadDatabaseAccess({ graph, plan, artifacts, consumers });
    const groupArtifacts = consumers.map(({ artifactId }) => artifactsById.get(artifactId));
    const endpoints = new Set<ApplicationLayoutDatabaseEndpoint>();
    const readEndpointModes = new Set<ApplicationLayoutReadEndpointMode>();
    for (const artifact of groupArtifacts) {
      const node = artifact ? nodesById.get(artifact.nodeId) : undefined;
      if (node && 'layout' in node && node.layout?.databaseEndpoint) endpoints.add(node.layout.databaseEndpoint);
      if (node && 'layout' in node && node.layout?.readEndpointMode) readEndpointModes.add(node.layout.readEndpointMode);
    }
    if (endpoints.size > 1) {
      throw new Error(`LOCAL_WORKLOAD_DATABASE_ENDPOINT_AMBIGUOUS: connection group declares conflicting databaseEndpoint values (${[...endpoints].sort().join(', ')}).`);
    }
    if (readEndpointModes.size > 1) {
      throw new Error(`LOCAL_WORKLOAD_DATABASE_READ_ENDPOINT_MODE_AMBIGUOUS: connection group declares conflicting readEndpointMode values (${[...readEndpointModes].sort().join(', ')}).`);
    }
    const [databaseEndpoint] = endpoints;
    const [readEndpointMode] = readEndpointModes;
    if (readEndpointMode !== undefined && databaseEndpoint !== 'read-service') {
      throw new Error(`LOCAL_WORKLOAD_DATABASE_READ_ENDPOINT_MODE_INVALID: workload cannot specify readEndpointMode "${readEndpointMode}" unless databaseEndpoint is "read-service".`);
    }
    if (databaseEndpoint !== undefined) {
      const gateway = queryOnlyGateway(nodesById, groupArtifacts);
      const writesDisallowedTable = access.tables.some(table =>
        table.access !== 'read' && !(table.schema === 'public' && queryGatewayFrameworkTableSet.has(table.table)));
      if (!gateway || writesDisallowedTable) {
        throw new Error(`LOCAL_WORKLOAD_DATABASE_ENDPOINT_WRITE_UNSUPPORTED: workload cannot opt into databaseEndpoint "${databaseEndpoint}" because it is not a read-only query gateway.`);
      }
      // Read-endpoint roles must hold strictly SELECT-only grants across every table (including gateway
      // authority/catalog/observation tables) and no EXECUTE grant on the mutating change positioner.
      const readOnlyTables = Object.freeze(access.tables.map(table =>
        table.schema === 'public' && queryGatewayFrameworkTableSet.has(table.table)
          ? Object.freeze({ ...table, access: 'read' as const })
          : table));
      const readOnlyFunctions = Object.freeze(access.functions.filter(fn => fn !== applicationPostgresModelChangePositionFunction));
      return [key, Object.freeze({
        ...access,
        tables: readOnlyTables,
        functions: readOnlyFunctions,
        databaseEndpoint,
        ...(readEndpointMode === undefined ? {} : { readEndpointMode }),
      })] as const;
    }
    return [key, access] as const;
  }));
  const connections = unscopedConnections.map(connection => {
    const access = databaseAccess.get(accessKey(connection));
    if (!access) throw new Error('LOCAL_RUNTIME_WORKLOAD_DATABASE_ACCESS_UNRESOLVED');
    return Object.freeze({
      ...connection,
      tables: access.tables,
      functions: access.functions,
      deferredStores: access.deferredStores,
      ...(access.databaseEndpoint === undefined ? {} : { databaseEndpoint: access.databaseEndpoint }),
      ...(access.readEndpointMode === undefined ? {} : { readEndpointMode: access.readEndpointMode }),
    });
  });
  return Object.freeze(connections.sort((left, right) => left.workloadIdentity.localeCompare(right.workloadIdentity)
    || left.environmentScopeIdentity.localeCompare(right.environmentScopeIdentity)
    || left.connectionEnvName.localeCompare(right.connectionEnvName)));
}

/**
 * Artifact roles whose generated runtime creates its own tables at startup. MCP is not one: it keeps no
 * state and only verifies the authority and operation catalog tables, which the framework migration creates.
 */
const deferredRoles: Readonly<Partial<Record<ApplicationRuntimeArtifact['role'], string>>> = Object.freeze({
  agent: 'agent-runtime', lakehouse: 'lakehouse',
});

/**
 * Companion tables of the conversation store (`@archimancy/conversations`). The
 * application graph declares `archimancy_conversations` as the model carrying the
 * `archimancy.conversation-state/v1` runtime role, while the conversation store
 * writes its messages, runs and run events alongside it in the same schema.
 */
const applicationPostgresConversationCompanionTables: readonly string[] = Object.freeze([
  'archimancy_conversation_messages',
  'archimancy_conversation_runs',
  'archimancy_conversation_run_events',
]);

export function applicationLocalWorkloadDatabaseAccess(input: {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly consumers: readonly { readonly artifactId: string; readonly connection: ApplicationImplementationRuntimeConnection }[];
}): ApplicationLocalWorkloadDatabaseAccess {
  const nodes = new Map<string, ApplicationGraphNode>(input.graph.nodes.map(node => [node.id, node]));
  const artifacts = new Map(input.artifacts.map(artifact => [applicationRuntimeArtifactId(artifact), artifact]));
  const tables = new Map<string, ApplicationLocalWorkloadTableAccess>();
  const deferred = new Set<string>();
  const functions = new Set<string>();
  // Writers request revocation and rotation, the custodian completes requests; both read the
  // request table, through the SECURITY DEFINER functions of the privileged setup.
  const runtimeSecret = (role: 'writer' | 'reader' | 'custodian') => {
    for (const table of applicationPostgresRuntimeSecretTables) add('public', table, 'write');
    add('public', 'archimancy_runtime_secret_requests', 'read');
    if (role === 'writer') functions.add('archimancy_runtime_secret_request');
    if (role === 'custodian') functions.add('archimancy_runtime_secret_complete');
  };
  const rank = { read: 0, append: 1, write: 2 } as const;
  const add = (schema: string, table: string, access: ApplicationLocalWorkloadTableAccess['access']) => {
    const key = `${schema}.${table}`;
    const held = tables.get(key)?.access;
    if (held === undefined || rank[held] < rank[access]) tables.set(key, { schema, table, access });
  };
  const model = (nodeId: string, access: ApplicationLocalWorkloadTableAccess['access']) => {
    const node = nodes.get(nodeId);
    if (node?.kind !== 'model' || !node.runtime) throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_MODEL_UNRESOLVED');
    // Managed (non-relational) models keep a namespace their runtime creates at startup.
    if (!node.runtime.nativeRelational) deferred.add('managed-model');
    else add(node.runtime.nativeRelational.schema ?? 'public', node.runtime.tableName, access);
  };
  for (const { artifactId, connection } of input.consumers) {
    const artifact = artifacts.get(artifactId);
    if (!artifact) throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_ARTIFACT_UNRESOLVED');
    const roleStore = deferredRoles[artifact.role];
    if (roleStore) deferred.add(roleStore);
    // The signal store still creates its tables on first use (workflows, signal processors and gateways).
    if (artifact.signalDatabaseConnectionEnvName !== undefined) deferred.add('signal-store');
    // Command processors run non-blocking bookkeeping partition detach/finalization,
    // bounded `archimancy_model_changes` compaction, retired stream-processor checkpoint
    // pruning, and retired PostgreSQL search-index garbage collection for this database.
    if (artifact.role === 'processor' && nodes.get(artifact.nodeId)?.kind === 'processor') {
      add('public', 'archimancy_stream_processor_checkpoints', 'write');
      functions.add('archimancy_finalize_detached_bookkeeping_partition');
      const processorModels = writtenModels(nodes, [artifact.nodeId, ...artifact.executionNodeIds ?? []]);
      if (processorModels && processorModels.size > 0) {
        const searchSchemas = new Set<string>();
        for (const candidate of input.graph.nodes) {
          if (candidate.kind !== 'query' || !candidate.search) continue;
          const access = applicationPostgresSearchQueryAccess(input.graph, candidate);
          if (access.sourceModelNodeIds.some(id => processorModels.has(id))) {
            for (const schema of access.schemas) searchSchemas.add(schema);
          }
        }
        for (const schema of searchSchemas) {
          for (const table of applicationPostgresSearchTables) add(schema, table, 'write');
        }
      }
    }
    const node = nodes.get(connection.consumerNodeId);
    switch (connection.consumerKind) {
      // A model consumer the workload does not write (a gateway query's read model, an authority anchor) is read-only.
      case 'model': {
        // A workload that runs only anonymous intake commands appends to its journals and reads only anonymously readable models.
        const anonymous = anonymousIntakeModelAccess(input.graph, nodes, [artifact.nodeId, ...artifact.executionNodeIds ?? []]);
        const written = writtenModels(nodes, [artifact.nodeId, ...artifact.executionNodeIds ?? []]);
        const modelAccess = anonymous?.get(connection.consumerNodeId)
          ?? (!written || written.has(connection.consumerNodeId) ? 'write' : 'read');
        model(connection.consumerNodeId, modelAccess);
        const consumed = nodes.get(connection.consumerNodeId);
        // A workload writing the conversation-state model runs `@archimancy/conversations`
        // against the root table and its migrated companion tables in the same schema.
        if (modelAccess === 'write' && consumed?.kind === 'model' && consumed.runtime?.nativeRelational
          && consumed.common?.runtimeRoles?.includes('archimancy.conversation-state/v1')) {
          const schema = consumed.runtime.nativeRelational.schema ?? 'public';
          for (const table of applicationPostgresConversationCompanionTables) add(schema, table, 'write');
        }
        // A gateway that runs an approval-gated operation of this model keeps its call approvals.
        if (nodes.get(artifact.nodeId)?.kind === 'gateway' && (!written || written.has(connection.consumerNodeId))
          && consumed?.kind === 'model' && consumed.common?.operations?.some(operation => operation.authority?.approval)) {
          for (const table of applicationPostgresApprovalTables) add('public', table, 'write');
          if (consumed.common.operations.some(operation => operation.authority?.approval?.standing)) {
            for (const table of applicationPostgresStandingApprovalTables) add('public', table, 'write');
          }
        }
        break;
      }
      case 'query': {
        if (node?.kind !== 'query') throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_QUERY_UNRESOLVED');
        for (const read of node.reads) model(read.model.nodeId, 'read');
        for (const binding of node.notificationStatusBindings ?? []) model(binding.model.nodeId, 'read');
        if (node.modelOperation) model(node.modelOperation.model.nodeId, 'read');
        // The search runtime reads its index's source models and search tables. Query-only gateways only
        // refresh/search with readOnly: true (SELECT-only, standby-safe), while search projection workers
        // and non-query-only consumers retain write access.
        if (node.search) {
          const search = applicationPostgresSearchQueryAccess(input.graph, node);
          for (const source of search.sourceModelNodeIds) model(source, 'read');
          const searchAccess = queryOnlyGateway(nodes, [artifact])?.search ? 'read' : 'write';
          for (const schema of search.schemas) for (const table of applicationPostgresSearchTables) add(schema, table, searchAccess);
        }
        break;
      }
      // Stream events live in the framework outbox tables; a signal stream's store creates its own.
      case 'stream': if (node?.kind === 'stream' && node.signal) deferred.add('signal-store'); break;
      case 'runtimeSecret': runtimeSecret('writer'); break;
      // Schedule state and occurrences, and stream processor checkpoints, are migrated framework tables.
      case 'schedule': for (const table of applicationPostgresScheduleTables) add('public', table, 'write'); break;
      case 'streamProcessor': for (const table of applicationPostgresStreamProcessorTables) add('public', table, 'write'); break;
      // A feed's store tables; its handler's model writes reach the workload through its model consumers.
      case 'feed': for (const table of applicationPostgresFeedTables) add('public', table, 'write'); break;
      // The job store and query-batch scan tables are migrated framework tables.
      case 'job':
        for (const table of applicationPostgresJobTables) add('public', table, 'write');
        if (node?.kind === 'job' && node.queryBatch) {
          for (const table of applicationPostgresQueryBatchTables) add('public', table, 'write');
        }
        break;
      // A Saga's records are a migrated framework table in the database the Saga names.
      case 'saga': for (const table of applicationPostgresSagaTables) add('public', table, 'write'); break;
      case 'provider': {
        const slot = privateSlot(input.graph, input.plan, connection.consumerNodeId);
        if (!slot) throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_PROVIDER_UNRESOLVED');
        if (slot.kind === 'runtime-secret-reader') runtimeSecret(slot.custodian ? 'custodian' : 'reader');
        else deferred.add(slot.store);
        break;
      }
    }
  }
  // Framework tables follow placement too. A workload that only serves queries never commits a model change, so it
  // holds no model history, transitions, command inbox, results or admissions, and no outbox: only the authority,
  // catalog and observation tables its preparation and admission write, and the change index columns its snapshot
  // cursor and subscriptions read (a search query's sources replay changes by identity, so they read the index).
  // Every other workload can commit model changes and keeps the full set.
  const consumerArtifacts = input.consumers.map(({ artifactId }) => artifacts.get(artifactId));
  const gateway = queryOnlyGateway(nodes, consumerArtifacts);
  const jobOnly = consumerArtifacts.length > 0
    && consumerArtifacts.every(artifact => artifact?.role === 'job')
    && input.consumers.every(({ connection }) => {
      const kind = nodes.get(connection.consumerNodeId)?.kind;
      return kind === 'job' || kind === 'query';
    });
  if (jobOnly && !gateway) {
    // Pure finite Job workloads only persist job runs and lifecycle facts (plus
    // query-batch scan state when declared). They never hold command inbox,
    // model history, authority, outbox, or undeclared business-model grants.
    add('public', 'archimancy_public_stream_events', 'write');
  } else if (!gateway) {
    for (const table of applicationPostgresFrameworkTables) add('public', table, 'write');
    for (const name of applicationPostgresFrameworkFunctions) functions.add(name);
  } else {
    for (const table of applicationPostgresQueryGatewayFrameworkTables) add('public', table, 'write');
    // Its snapshot cursor reads the change frontier and its change reads position committed changes first.
    add('public', 'archimancy_model_change_commit_frontier', 'read');
    functions.add(applicationPostgresModelChangePositionFunction);
    if (gateway.search) add('public', 'archimancy_model_changes', 'read');
    else tables.set('public.archimancy_model_changes', { schema: 'public', table: 'archimancy_model_changes', access: 'read',
      columns: applicationPostgresModelChangeInvalidationColumns });
  }
  return Object.freeze({
    tables: Object.freeze([...tables.values()].sort((left, right) => `${left.schema}.${left.table}`.localeCompare(`${right.schema}.${right.table}`))
      .map(value => Object.freeze(value))),
    functions: Object.freeze([...functions].sort()),
    deferredStores: Object.freeze([...deferred].sort()),
  });
}

/**
 * Whether every artifact behind one workload connection is a gateway that only serves queries: no commands, no
 * stream subscriptions and no actor-bound queries, nothing else executing in it. Undefined otherwise. A layout's
 * gateway partition is always one. `search` says whether one of its queries is a search.
 */
function queryOnlyGateway(nodes: ReadonlyMap<string, ApplicationGraphNode>, artifacts: readonly (ApplicationRuntimeArtifact | undefined)[]):
  { readonly search: boolean } | undefined {
  if (artifacts.length === 0) return undefined;
  let search = false;
  for (const artifact of artifacts) {
    const gateway = artifact ? nodes.get(artifact.nodeId) : undefined;
    if (!artifact || artifact.role !== 'reactive' || gateway?.kind !== 'gateway' || gateway.commands.length > 0 || gateway.subscriptions.length > 0) return undefined;
    const queries = new Set(gateway.queries.map(query => query.nodeId));
    if ((artifact.executionNodeIds ?? []).some(nodeId => nodeId !== gateway.id && !queries.has(nodeId))) return undefined;
    for (const reference of gateway.queries) {
      const query = nodes.get(reference.nodeId);
      if (query?.kind !== 'query' || (query.actorBindings?.length ?? 0) > 0) return undefined;
      if (query.search) search = true;
    }
  }
  return { search };
}

/**
 * The models an artifact's nodes write, for the node kinds whose writes the graph states: a gateway its
 * command handlers' models, a server its routes' operation bindings and transaction models, a processor
 * or command handler its handlers' models, a query, an object store, the application host and an identity provider none. Undefined means
 * unknown: every model consumer of that artifact keeps write access.
 */
function writtenModels(nodes: ReadonlyMap<string, ApplicationGraphNode>, members: readonly string[]): ReadonlySet<string> | undefined {
  const written = new Set<string>();
  for (const member of new Set(members)) {
    const models = nodeWrittenModels(nodes, member);
    if (!models) return undefined;
    for (const model of models) written.add(model);
  }
  return written;
}

/**
 * Model access of a workload whose every member is an anonymous intake command handler (or a processor of only
 * those): append on the participants no anonymous query reads, read on the others, and write on each command's own
 * model (the kernel inserts the created row, then writes its final state in the same transaction; it never touches
 * another row of it). Undefined for any other workload, which keeps the ordinary derivation.
 */
function anonymousIntakeModelAccess(graph: ApplicationGraph, nodes: ReadonlyMap<string, ApplicationGraphNode>, members: readonly string[]):
  ReadonlyMap<string, 'read' | 'append' | 'write'> | undefined {
  const handlers: Extract<ApplicationGraphNode, { kind: 'commandHandler' }>[] = [];
  for (const member of new Set(members)) {
    const node = nodes.get(member);
    const references = node?.kind === 'processor' ? node.handlers : node?.kind === 'commandHandler' ? [{ nodeId: node.id }] : undefined;
    if (!references || references.length === 0) return undefined;
    for (const reference of references) {
      const handler = nodes.get(reference.nodeId);
      if (handler?.kind !== 'commandHandler') return undefined;
      handlers.push(handler);
    }
  }
  if (handlers.length === 0) return undefined;
  const access = new Map<string, 'read' | 'append' | 'write'>();
  for (const handler of handlers) {
    const appendOnly = applicationAnonymousIntakeAppendOnly(graph, handler);
    if (!appendOnly) return undefined;
    access.set(handler.model.nodeId, 'write');
    for (const participant of handler.transaction.models) {
      const participantModel = nodes.get(participant.nodeId);
      if (participant.nodeId === handler.model.nodeId || participantModel?.kind !== 'model') continue;
      const wanted = appendOnly.readable.includes(participantModel.name) ? 'read' : 'append';
      const held = access.get(participant.nodeId);
      if (held === undefined || (held === 'read' && wanted === 'append')) access.set(participant.nodeId, wanted);
    }
  }
  return access;
}

function commandHandlerTransactionWrittenModels(
  handler: Extract<ApplicationGraphNode, { kind: 'commandHandler' }>,
): readonly string[] {
  const models = new Set<string>([handler.model.nodeId]);
  const transaction = handler.transaction;
  if (!transaction) return [...models];
  const explicitWriteModels = new Set<string>([
    ...(transaction.editModels ?? []).map(model => model.nodeId),
    ...(transaction.createOnlyModels ?? []).map(model => model.nodeId),
  ]);
  const readOnlyBoundModels = new Set<string>();
  const writeBoundModels = new Set<string>();
  for (const binding of transaction.modelBindings ?? []) {
    if (binding.access === 'read') readOnlyBoundModels.add(binding.model.nodeId);
    else writeBoundModels.add(binding.model.nodeId);
  }
  for (const participant of transaction.models ?? []) {
    const id = participant.nodeId;
    if (id === handler.model.nodeId) continue;
    // Preserve least-privilege when modelBindings explicitly marks a participant
    // read-only and no write binding, editModels, or createOnlyModels entry overrides it.
    if (readOnlyBoundModels.has(id) && !writeBoundModels.has(id) && !explicitWriteModels.has(id)) {
      continue;
    }
    models.add(id);
  }
  return [...models];
}

function nodeWrittenModels(nodes: ReadonlyMap<string, ApplicationGraphNode>, nodeId: string): readonly string[] | undefined {
  const node = nodes.get(nodeId);
  const handlerModels = (handlers: readonly { readonly nodeId: string }[]) => handlers.flatMap(handler => {
    const value = nodes.get(handler.nodeId);
    if (value?.kind !== 'commandHandler') throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_HANDLER_UNRESOLVED');
    return commandHandlerTransactionWrittenModels(value);
  });
  switch (node?.kind) {
    case 'gateway': return handlerModels(node.commands.map(command => command.handler));
    case 'processor': return handlerModels(node.handlers);
    case 'commandHandler': return commandHandlerTransactionWrittenModels(node);
    case 'query': return [];
    case 'server': return node.routes.flatMap(({ functionNative }) => [
      ...(functionNative?.operationBindings ?? []).flatMap(({ handler }) => nodes.get(handler.nodeId)?.kind === 'commandHandler' ? handlerModels([handler]) : []),
      ...(functionNative?.transaction?.models ?? []).map(model => model.nodeId),
    ]);
    // A feed worker writes the models its handler edits, inside each page's transaction.
    case 'feed': return (node.functionNativeTransaction?.modelBindings ?? []).filter(binding => binding.access === 'write').map(binding => binding.model.nodeId);
    // The host and an identity provider it runs write framework tables (and their private slots), not model tables.
    case 'provider': return node.interface === 'ApplicationHost' || node.interface === 'IdentityProvider' ? [] : undefined;
    // An object store placed in a workload serves and stores objects; it writes no model rows.
    case 'objectStore': return [];
    default: return undefined;
  }
}

/** What one private connection slot serves: a provider's own store, or a runtime secret reader (perhaps its custodian). */
function privateSlot(graph: ApplicationGraph, plan: ApplicationImplementationPlan, consumerNodeId: string):
  { readonly kind: 'provider'; readonly store: string } | { readonly kind: 'runtime-secret-reader'; readonly custodian: boolean } | undefined {
  for (const implementation of plan.implementations) {
    for (const dependency of implementation.privateRuntime?.postgres ?? []) {
      if (applicationPrivatePostgresConnectionIdentity(implementation.id, dependency.alias).consumerNodeId === consumerNodeId) {
        return { kind: 'provider', store: `provider:${implementation.identity.provider.export}.${dependency.alias}` };
      }
    }
  }
  // Runtime secret readers open sealed generations through a slot named by the secret.
  for (const node of graph.nodes) {
    if (node.kind !== 'runtimeSecret') continue;
    for (const reader of node.readers) {
      for (const owner of plan.implementations.filter(candidate => candidate.privateRuntime?.implementation === reader.implementation)) {
        if (applicationPrivatePostgresConnectionIdentity(owner.id, applicationRuntimeSecretConnectionAlias(node.name)).consumerNodeId === consumerNodeId) {
          // A selected custodian is the one installed reader; a named one is that implementation.
          return { kind: 'runtime-secret-reader', custodian: 'implementation' in node.custodian ? node.custodian.implementation === reader.implementation : true };
        }
      }
    }
  }
  return undefined;
}

/**
 * What a search query's runtime uses in PostgreSQL: the source models its index hydrates and the
 * schemas of every PostgreSQL search configuration its provider may select (each case of a
 * profile-variant selection). An OpenSearch configuration uses no PostgreSQL search schema.
 */
export function applicationPostgresSearchQueryAccess(graph: ApplicationGraph, query: Extract<ApplicationGraphNode, { kind: 'query' }>):
  { readonly sourceModelNodeIds: readonly string[]; readonly schemas: readonly string[] } {
  if (!query.search) return { sourceModelNodeIds: [], schemas: [] };
  const nodes = new Map<string, ApplicationGraphNode>(graph.nodes.map(node => [node.id, node]));
  const index = nodes.get(query.search.index.nodeId), provider = nodes.get(query.search.provider.nodeId);
  if (index?.kind !== 'index' || !index.search || provider?.kind !== 'provider' || provider.interface !== 'Search') {
    throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_SEARCH_UNRESOLVED');
  }
  const sources = new Set(index.search.sourceFrontiers.map(({ model }) => model));
  const sourceModelNodeIds = graph.nodes.flatMap(node => node.kind === 'model' && sources.has(node.name) ? [node.id] : []);
  if (sourceModelNodeIds.length !== sources.size) throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_SEARCH_UNRESOLVED');
  const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined;
  const configured = record(provider.config?.search);
  const candidates = configured?.kind === 'application-provider-selection'
    ? [...Object.values(record(configured.cases) ?? {}), configured.default] : [configured];
  const schemas = new Set<string>();
  for (const candidate of candidates.map(record)) {
    if (candidate?.kind !== 'postgres-search') continue;
    const schema = candidate.schema ?? 'public';
    if (typeof schema !== 'string') throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_SEARCH_UNRESOLVED');
    schemas.add(schema);
  }
  return { sourceModelNodeIds: sourceModelNodeIds.sort(), schemas: [...schemas].sort() };
}
