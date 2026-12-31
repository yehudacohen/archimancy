// typecast-file-boundary: This resolver projects exact connection identities
// into a private partial graph for the existing binding-selection pass; source
// graph nodes can also contain unrelated nonportable authoring metadata.
import {
  type ApplicationGraph,
  type ApplicationImplementationPlan,
  type ApplicationDatabaseRuntimeConnection,
  applicationProviderGraphNodeId,
  applicationTransactionalDatabaseNodeId,
  canonicalJsonV1String,
  sameApplicationTransactionalDatabase,
} from '@archimancy/core';
import { applicationPrivatePostgresConnectionIdentity, applicationRuntimeSecretConnectionAlias, applicationRuntimeSecretDatabaseEnvironmentName } from '@archimancy/deployment-contract';
import { applicationImplementationGraphSelection } from './implementation-plan-graph.js';

/** Every consumer kind a runtime connection can have; admission checks issued connections against this list. */
export const applicationImplementationRuntimeConnectionConsumerKinds = Object.freeze(['model', 'query', 'stream', 'streamProcessor', 'schedule', 'feed', 'provider', 'runtimeSecret', 'job', 'saga'] as const);

/** @internal A connection target, not runtime or credential authority. */
export interface ApplicationImplementationRuntimeConnection {
  readonly consumerNodeId: string;
  readonly consumerKind: typeof applicationImplementationRuntimeConnectionConsumerKinds[number];
  readonly connectionEnvName: string;
  readonly providerNodeId: string;
  readonly aliasPath: readonly string[];
  readonly bindingId: string;
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly runtimeAdapter: string;
}

/**
 * @internal Map provider-referenced model/query/stream connections through the
 * existing selected graph. Private dependencies do not become public bindings.
 * No configuration source, endpoint, Secret, grant or readiness is resolved here.
 */
export function applicationImplementationRuntimeConnections(
  graphInput: ApplicationGraph,
  planInput: ApplicationImplementationPlan,
): readonly ApplicationImplementationRuntimeConnection[] {
  const graph = connectionGraphProjection(graphInput);
  const plan = snapshot(planInput);
  if (graph.apiVersion !== 'archimancy.appGraph/v1alpha1') throw new Error('CONNECTION_GRAPH_VERSION_UNSUPPORTED');
  if (plan.schemaVersion !== 'archimancy.implementationPlan/v1alpha1') throw new Error('CONNECTION_PLAN_VERSION_UNSUPPORTED');
  const originalNodes = new Map(graph.nodes.map(node => [node.id, node]));
  const implementations = new Map(plan.implementations.map(node => [node.id, node]));
  const bindings = new Map(plan.bindings.map(binding => [binding.id, binding]));
  if (originalNodes.size !== graph.nodes.length || implementations.size !== plan.implementations.length
    || bindings.size !== plan.bindings.length
    || plan.implementations.some(node => node.id !== node.identity.canonical.id)) {
    throw new Error('CONNECTION_PLAN_IDENTITY_AMBIGUOUS');
  }
  const selection = applicationImplementationGraphSelection(graph, plan);
  const nodes = new Map(selection.graph.nodes.map(node => [node.id, node]));
  const selectedBindings = new Map(selection.bindings.map(binding => [binding.providerNodeId, binding]));
  const result: ApplicationImplementationRuntimeConnection[] = [];
  // `consumer` names what needs the database, so an unbound one is refused at plan time naming its consumer.
  const resolve = (providerNodeId: string, consumer: string) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let current = providerNodeId;
    let selected: typeof selection.bindings[number] | undefined;
    while (true) {
      if (seen.has(current)) throw new Error('CONNECTION_PROVIDER_ALIAS_CYCLE');
      seen.add(current);
      path.push(current);
      const provider = nodes.get(current);
      if (provider?.kind !== 'provider' || provider.interface !== 'TransactionalDatabase') {
        throw new Error('CONNECTION_PROVIDER_REFERENCE_INVALID');
      }
      const binding = selectedBindings.get(current);
      if (binding) {
        if (selected && selected.implementationId !== binding.implementationId) throw new Error('CONNECTION_PROVIDER_ALIAS_MISMATCH');
        const declared = bindings.get(binding.bindingId);
        if (declared?.capability.interface !== 'TransactionalDatabase@v1alpha1') throw new Error('CONNECTION_PROVIDER_CONTRACT_UNSUPPORTED');
        selected ??= binding;
      }
      const alias = provider.config?.aliasOf;
      // Authored default provider nodes use JSON null to mean no alias. The
      // physical selector applies the same absent-alias semantics.
      if (alias === undefined || alias === null) break;
      if (typeof alias !== 'string' || !alias.trim()) throw new Error('CONNECTION_PROVIDER_ALIAS_INVALID');
      current = alias;
    }
    if (!selected || !selectedBindings.has(current)) {
      throw new Error(`CONNECTION_PROVIDER_BINDING_MISSING: ${consumer} uses TransactionalDatabase ${providerNodeId}, which profile ${plan.profile.id} does not bind.`);
    }
    const implementation = implementations.get(selected.implementationId);
    if (!implementation) throw new Error('CONNECTION_PROVIDER_IMPLEMENTATION_MISSING');
    return { selected, implementation, path };
  };
  // A Local or Kubernetes JobRuntime keeps each job's runs in its configured results database (or the default database).
  const localJobRuntime = selection.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'JobRuntime'
    && node.implementation === 'local-job-runtime');
  const kubernetesJobRuntime = selection.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'JobRuntime'
    && node.implementation === 'kubernetes-job-runtime');
  const defaultDatabase = applicationTransactionalDatabaseNodeId(originalNodes, applicationProviderGraphNodeId('TransactionalDatabase'));
  const kubernetesJobDatabase = (() => {
    if (!kubernetesJobRuntime || kubernetesJobRuntime.kind !== 'provider') return undefined;
    const rawConfig = kubernetesJobRuntime.config && typeof kubernetesJobRuntime.config === 'object'
      ? (Reflect.get(kubernetesJobRuntime.config, 'jobRuntime') ?? kubernetesJobRuntime.config)
      : undefined;
    const results = rawConfig && typeof rawConfig === 'object' ? Reflect.get(rawConfig, 'results') : undefined;
    const database = results && typeof results === 'object' ? Reflect.get(results, 'database') : undefined;
    const databaseNodeId = database && typeof database === 'object'
      ? (typeof Reflect.get(database, 'nodeId') === 'string' ? String(Reflect.get(database, 'nodeId')) : undefined)
      : undefined;
    return (databaseNodeId ? applicationTransactionalDatabaseNodeId(originalNodes, databaseNodeId) : undefined) ?? defaultDatabase;
  })();
  for (const node of graph.nodes) {
    let connection: (ApplicationDatabaseRuntimeConnection & { readonly connectionEnvName: string }) | undefined;
    if (node.kind === 'model') connection = node.runtime;
    else if (node.kind === 'schedule') connection = {
      connectionKind: 'provider', providerNodeId: node.state.nodeId,
      // The maintained schedule-control runtime consumes this exact state-store slot.
      connectionEnvName: 'ARCHIMANCY_SCHEDULE_DATABASE_URL',
    };
    // A feed's cursor, generations and handled identities live in its database's migrated feed tables.
    else if (node.kind === 'feed') connection = {
      connectionKind: 'provider', providerNodeId: node.database.nodeId, connectionEnvName: 'ARCHIMANCY_FEED_DATABASE_URL',
    };
    else if (node.kind === 'query' || node.kind === 'stream' || node.kind === 'streamProcessor') connection = node.database;
    else if (node.kind === 'job' && localJobRuntime) {
      if (!defaultDatabase) throw new Error('CONNECTION_JOB_DATABASE_UNRESOLVED: a Local JobRuntime keeps runs in the application database; bind TransactionalDatabase.');
      connection = { connectionKind: 'provider', providerNodeId: defaultDatabase, connectionEnvName: 'ARCHIMANCY_JOB_DATABASE_URL' };
    }
    else if (node.kind === 'job' && kubernetesJobRuntime) {
      if (!kubernetesJobDatabase) throw new Error('CONNECTION_JOB_DATABASE_UNRESOLVED: a Kubernetes JobRuntime keeps runs in a PostgreSQL database; bind TransactionalDatabase.');
      connection = { connectionKind: 'provider', providerNodeId: kubernetesJobDatabase, connectionEnvName: 'DATABASE_URL' };
    }
    // A Saga's records live in the database its node names (the application default unless it names one), on every
    // workflow engine and target. This is the only place a Saga's database is decided.
    else if (node.kind === 'saga') connection = {
      connectionKind: 'provider', connectionEnvName: 'ARCHIMANCY_SAGA_DATABASE_URL',
      providerNodeId: applicationTransactionalDatabaseNodeId(originalNodes, node.database.nodeId) ?? node.database.nodeId,
    };
    // Workflow workers that store, rotate or revoke the secret write sealed
    // generations through this connection; readers use their private slots.
    else if (node.kind === 'runtimeSecret') connection = {
      connectionKind: 'provider', providerNodeId: node.database.nodeId,
      connectionEnvName: applicationRuntimeSecretDatabaseEnvironmentName(node.name),
    };
    else continue;
    if (!connection) continue;
    if (connection.connectionKind !== undefined && connection.connectionKind !== 'kubernetes-secret'
      && connection.connectionKind !== 'provider') throw new Error('CONNECTION_KIND_UNSUPPORTED');
    const providerNodeId = connection.providerNodeId ?? (node.kind === 'model' && connection.connectionKind !== 'provider' ? node.database.nodeId : undefined);
    if (!providerNodeId) throw new Error('CONNECTION_PROVIDER_REFERENCE_MISSING');
    if (!originalNodes.has(providerNodeId)
      || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(connection.connectionEnvName)
      || (connection.connectionKind === 'provider' && (connection.clusterName !== undefined || connection.secretName !== undefined
        || connection.secretKey !== undefined || connection.secretNamespace !== undefined))
      || (node.kind === 'model' && (!sameApplicationTransactionalDatabase(originalNodes, node.database.nodeId, providerNodeId)
        || !sameApplicationTransactionalDatabase(originalNodes, node.materialization.provider.nodeId, providerNodeId)))) {
      throw new Error('CONNECTION_CONSUMER_REFERENCE_MISMATCH');
    }
    const { selected, implementation, path } = resolve(providerNodeId, `${node.kind} ${node.id}`);
    result.push({
      consumerNodeId: node.id, consumerKind: node.kind,
      connectionEnvName: connection.connectionEnvName, providerNodeId,
      aliasPath: path, bindingId: selected.bindingId, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest, runtimeAdapter: implementation.runtimeAdapter,
    });
  }
  // Each reader of a runtime secret opens its sealed generations from the
  // secret's database through its own private connection slot.
  for (const node of graph.nodes) {
    if (node.kind !== 'runtimeSecret') continue;
    const selectedReaders = plan.implementations.filter((candidate) =>
      node.readers.some((reader) => candidate.privateRuntime?.implementation === reader.implementation));
    // A selected custodian needs exactly one installed reader to hold the keys.
    if (!('implementation' in node.custodian) && selectedReaders.length > 1) {
      throw new Error('RUNTIME_SECRET_CUSTODIAN_AMBIGUOUS');
    }
    for (const reader of node.readers) {
      for (const owner of plan.implementations.filter((candidate) => candidate.privateRuntime?.implementation === reader.implementation)) {
        const { selected, implementation, path } = resolve(node.database.nodeId, `runtime secret ${node.name} reader ${owner.id}`);
        const identity = applicationPrivatePostgresConnectionIdentity(owner.id, applicationRuntimeSecretConnectionAlias(node.name));
        if (result.some(connection => connection.consumerNodeId === identity.consumerNodeId)) {
          throw new Error('CONNECTION_PRIVATE_SLOT_AMBIGUOUS');
        }
        result.push({ consumerNodeId: identity.consumerNodeId, consumerKind: 'provider',
          connectionEnvName: identity.environmentName, providerNodeId: node.database.nodeId,
          aliasPath: path, bindingId: selected.bindingId, implementationId: implementation.id,
          configurationDigest: implementation.identity.configurationDigest, runtimeAdapter: implementation.runtimeAdapter });
      }
    }
  }
  for (const owner of plan.implementations) {
    for (const dependency of owner.privateRuntime?.postgres ?? []) {
      const { selected, implementation, path } = resolve(dependency.databaseProviderNodeId, `provider ${owner.id} ${dependency.alias}`);
      const identity = applicationPrivatePostgresConnectionIdentity(owner.id, dependency.alias);
      if (result.some(connection => connection.consumerNodeId === identity.consumerNodeId)) {
        throw new Error('CONNECTION_PRIVATE_SLOT_AMBIGUOUS');
      }
      result.push({ consumerNodeId: identity.consumerNodeId, consumerKind: 'provider',
        connectionEnvName: identity.environmentName, providerNodeId: dependency.databaseProviderNodeId,
        aliasPath: path, bindingId: selected.bindingId, implementationId: implementation.id,
        configurationDigest: implementation.identity.configurationDigest, runtimeAdapter: implementation.runtimeAdapter });
    }
  }
  return freeze(result.sort((left, right) => left.consumerNodeId.localeCompare(right.consumerNodeId)));
}

function snapshot<T>(value: T): T {
  return JSON.parse(canonicalJsonV1String(value)) as T;
}

/** Keep only the fields this resolver and the existing binding selector read.
 * Unrelated callback/private provider configuration is not connection
 * authority and must not be serialized just to validate a named database.
 * The selected implementation plan itself is still snapshotted strictly. */
function connectionGraphProjection(graph: ApplicationGraph): ApplicationGraph {
  const projection = {
    apiVersion: graph.apiVersion,
    metadata: snapshotDefined({ name: graph.metadata.name, namespace: graph.metadata.namespace }),
    nodes: graph.nodes.map((node) => {
      if (node.kind === 'provider') {
        const profile = node.config?.profile;
        const profileQualification = profile && typeof profile === 'object' && !Array.isArray(profile)
          ? Reflect.get(profile, 'qualification') : undefined;
        return {
          id: node.id, kind: node.kind, name: node.name, stability: node.stability,
          interface: node.interface, implementation: node.implementation,
          config: snapshotDefined({
            aliasOf: node.config?.aliasOf,
            bindingKind: node.config?.bindingKind,
            qualification: node.config?.qualification,
            ...(profileQualification === undefined ? {} : { profile: { qualification: profileQualification } }),
          }),
        };
      }
      if (node.kind === 'model') return {
        id: node.id, kind: node.kind,
        ...(node.runtime ? { runtime: snapshotDefined({
          connectionKind: node.runtime.connectionKind,
          providerNodeId: node.runtime.providerNodeId,
          connectionEnvName: node.runtime.connectionEnvName,
          clusterName: node.runtime.clusterName,
          secretName: node.runtime.secretName,
          secretKey: node.runtime.secretKey,
          secretNamespace: node.runtime.secretNamespace,
        }) } : {}),
        database: { nodeId: node.database.nodeId },
        materialization: { provider: { nodeId: node.materialization.provider.nodeId } },
      };
      if (node.kind === 'schedule') return {
        id: node.id, kind: node.kind, state: { nodeId: node.state.nodeId },
      };
      if (node.kind === 'feed') return { id: node.id, kind: node.kind, database: { nodeId: node.database.nodeId } };
      if (node.kind === 'saga') return { id: node.id, kind: node.kind, database: { nodeId: node.database.nodeId } };
      if (node.kind === 'runtimeSecret') return {
        id: node.id, kind: node.kind, name: node.name,
        database: { nodeId: node.database.nodeId },
        readers: node.readers.map((reader) => ({ implementation: reader.implementation })),
        custodian: 'implementation' in node.custodian ? { implementation: node.custodian.implementation } : { selected: true },
      };
      if (node.kind === 'query' || node.kind === 'stream' || node.kind === 'streamProcessor') return {
        id: node.id, kind: node.kind,
        ...(node.database ? { database: snapshotDefined({
          connectionKind: node.database.connectionKind,
          providerNodeId: node.database.providerNodeId,
          connectionEnvName: node.database.connectionEnvName,
          clusterName: node.database.clusterName,
          secretName: node.database.secretName,
          secretKey: node.database.secretKey,
          secretNamespace: node.database.secretNamespace,
        }) } : {}),
      };
      return { id: node.id, kind: node.kind };
    }),
    edges: [],
  };
  // Only the deliberately projected, selected-connection-relevant fields cross
  // the canonical JSON boundary. The selector reads precisely this projection.
  return snapshot(projection) as unknown as ApplicationGraph;
}

function snapshotDefined<T extends Readonly<Record<string, unknown>>>(value: T): T {
  // Optional undefined on a selected connection is absence, not a replacement
  // for a required provider identity. The existing explicit guards reject the
  // latter; strict canonical JSON still checks every present projected value.
  return snapshot(Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined))) as T;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
