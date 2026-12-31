import { applicationProviderCallbackRuntimeDigest } from './external-identity-callback-runtime.js';
// typecast-file-boundary: This lowering validates portable plan JSON and graph
// node kinds before rebuilding the selected physical application graph.
import type {
  ApplicationDatabaseRuntimeConnection,
  ApplicationGraph,
  ApplicationImplementationPlan,
  ApplicationModelNode,
  ApplicationPortableQuerySelectionContract,
  ApplicationProviderNode,
  ApplicationProviderRuntimeContract,
  ApplicationResourceRef,
  JsonObject,
  JsonValue,
} from '@archimancy/core';
import { applicationProviderGraphNodeId, canonicalJsonV1String, isApplicationProviderInterfaceKind } from '@archimancy/core';
import { sha256Hex } from '@archimancy/deployment-contract';

/** @internal Exact correspondence produced by the existing graph selection pass. */
export interface ApplicationImplementationGraphSelection {
  readonly graph: ApplicationGraph;
  readonly bindings: readonly {
    readonly providerNodeId: string;
    readonly bindingId: string;
    readonly implementationId: ApplicationImplementationPlan['implementations'][number]['id'];
  }[];
}

/**
 * Derive the provider view consumed by physical planning from one resolved
 * assembly profile. The authored semantic graph remains immutable and is
 * still the authority for application behavior.
 */
export function applicationDeploymentGraphForImplementationPlan(
  graph: ApplicationGraph,
  plan: ApplicationImplementationPlan,
  options: { readonly configuration?: Readonly<Record<string, string | undefined>> } = {},
): ApplicationGraph {
  return applicationImplementationGraphSelection(graph, plan, {
    ...options,
    materializeRuntimeConnections: true,
  }).graph;
}

/** @internal Select once and retain the exact semantic binding correspondence. */
export function applicationImplementationGraphSelection(
  graph: ApplicationGraph,
  plan: ApplicationImplementationPlan,
  options: {
    readonly configuration?: Readonly<Record<string, string | undefined>>;
    /** Emit selected Database.postgres Secret projections for workload generation. */
    readonly materializeRuntimeConnections?: boolean;
  } = {},
): ApplicationImplementationGraphSelection {
  if (plan.application !== graph.metadata.name) {
    throw new Error(
      `Implementation plan ${plan.profile.id} belongs to ${plan.application}, expected ${graph.metadata.name}.`,
    );
  }
  const implementations = new Map(plan.implementations.map((entry) => [entry.id, entry]));
  const replacements = new Map<string, ApplicationProviderNode>();
  const additions: ApplicationProviderNode[] = [];
  const bindingSources = plan.bindings.map((binding) => {
    const providerInterface = semanticProviderInterface(binding.capability.interface);
    const candidates = graph.nodes.filter((node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === providerInterface
      && providerQualification(node) === binding.capability.qualifier,
    );
    if (candidates.length > 1) {
      const suffix = binding.capability.qualifier ? `#${binding.capability.qualifier}` : '';
      throw new Error(
        `Profile ${plan.profile.id} binding ${providerInterface}${suffix} matches ${candidates.length} semantic provider nodes; expected exactly one.`,
      );
    }
    if (!isApplicationProviderInterfaceKind(providerInterface)) {
      throw new Error(`Profile ${plan.profile.id} binds unsupported provider interface ${providerInterface}.`);
    }
    const compatibilityRevision = binding.capability.interface.slice(providerInterface.length + 1);
    if (!candidates[0] && binding.capability.qualifier && !/^v[0-9][A-Za-z0-9.-]*$/u.test(compatibilityRevision)) {
      throw new Error(`Profile ${plan.profile.id} qualified capability ${binding.capability.interface} requires a versioned interface.`);
    }
    const source = candidates[0] ?? {
      id: applicationProviderGraphNodeId(providerInterface, binding.capability.qualifier
        ? { name: binding.capability.qualifier, compatibilityRevision }
        : undefined),
      kind: 'provider' as const,
      name: binding.capability.qualifier
        ? `${providerInterface}.${binding.capability.qualifier}`
        : providerInterface,
      stability: 'experimental' as const,
      interface: providerInterface,
      implementation: 'unresolved-profile-implementation',
      ...(binding.capability.qualifier
        ? { config: { qualification: { apiVersion: 'archimancy.qualification/v1alpha1', name: binding.capability.qualifier } } }
        : {}),
    } satisfies ApplicationProviderNode;
    if (!candidates[0] && graph.nodes.some(node => node.id === source.id)) {
      throw new Error(`Profile ${plan.profile.id} capability ${binding.capability.interface} collides with semantic node ${source.id}.`);
    }
    return { binding, providerInterface, candidates, source };
  });
  // Native model commands publish through EventLog. An assembly profile must
  // select that dependency unless the application provided it unconditionally;
  // the historical NATS default is not a selected implementation.
  if (graph.providerRequirements?.some((requirement) => requirement.purpose === 'eventLog')
    && !bindingSources.some(({ providerInterface }) => providerInterface === 'EventLog')
    && !graph.nodes.some((node) => node.kind === 'provider'
      && node.interface === 'EventLog' && node.config?.bindingKind === 'provided')) {
    throw new Error(
      `CONNECTION_PROVIDER_BINDING_MISSING: profile ${plan.profile.id} requires an explicit EventLog binding for native model commands.`,
    );
  }
  const sharedAuthorities = new Map<string, string>();
  for (const entry of [...bindingSources].sort((left, right) => {
    // An authored semantic node is the stable physical authority when the
    // same implementation is exposed through multiple logical capability
    // bindings. This commonly makes an unqualified application default an
    // alias of a named provider rather than a second installation.
    const leftAliases = Boolean(existingProviderAlias(left.source));
    const rightAliases = Boolean(existingProviderAlias(right.source));
    const independent = Number(leftAliases) - Number(rightAliases);
    const authored = Number(right.candidates.length > 0) - Number(left.candidates.length > 0);
    return independent || authored || left.source.id.localeCompare(right.source.id);
  })) {
    const key = `${entry.providerInterface}\u0000${entry.binding.implementation}`;
    if (!sharedAuthorities.has(key)) sharedAuthorities.set(key, entry.source.id);
  }

  for (const { binding, providerInterface, candidates, source } of bindingSources) {
    if (replacements.has(source.id)) {
      throw new Error(`Profile ${plan.profile.id} binds semantic provider ${source.id} more than once.`);
    }
    const implementation = implementations.get(binding.implementation);
    if (!implementation) {
      throw new Error(
        `Profile ${plan.profile.id} binding ${binding.id} references missing implementation ${binding.implementation}.`,
      );
    }
    const configuration = jsonObject(
      options.configuration
        ? resolveApplicationImplementationConfigurationBindings(implementation.configuration, options.configuration)
        : implementation.configuration,
      `Implementation ${implementation.id} configuration`,
    );
    const kind = requiredString(
      configuration.kind,
      `Implementation ${implementation.id} configuration.kind`,
    );
    const key = applicationProviderGraphConfigurationKey(providerInterface);
    const qualification = providerQualificationRecord(source);
    const semanticConfig = applicationProviderSemanticMetadata(
      source,
      plan.profile.id,
      implementation.callableRuntime,
    );
    const selectedPrivateRuntime = selectedAssemblyPrivateRuntime(
      source,
      plan.profile.id,
      plan.profile.digest,
      kind,
      binding.id,
      binding.implementation,
      implementation.identity.configurationDigest,
      implementation.privateRuntime,
    );
    // Provider-internal runtime access must be declared by the same private
    // constructor selected by the exact implementation plan. A plan edge alone
    // cannot grant an operation to a generated workload.
    const privateOperationDependencies = selectedPrivateRuntime
      ? plan.dependencies.filter((edge) => edge.consumer === implementation.id
        && edge.visibility === 'private'
        && edge.operations.length > 0)
      : [];
    const privateProviderSlots = selectedPrivateRuntime?.providers;
    if (privateOperationDependencies.length > 0
      && (!implementation.privateRuntime
        || canonicalJsonV1String(selectedPrivateRuntime) !== canonicalJsonV1String(implementation.privateRuntime)
        || !Array.isArray(privateProviderSlots)
        || privateOperationDependencies.some((edge) => {
          const slot = privateProviderSlots.find((candidate) =>
            jsonObjectOrUndefined(candidate)?.slot === edge.slot);
          const operations = jsonObjectOrUndefined(slot)?.operations;
          return !Array.isArray(operations)
            || canonicalJsonV1String([...operations].sort()) !== canonicalJsonV1String([...edge.operations].sort());
        }))) {
      throw new Error(
        `PROVIDER_PRIVATE_RUNTIME_DEPENDENCY_INVALID: selected provider ${source.id} requires exact private operations ${privateOperationDependencies.map((edge) => edge.slot).join(', ')}.`,
      );
    }
    const aliasCandidate = existingProviderAlias(source);
    const bindingKindCandidate = source.config
      ? Reflect.get(source.config, 'bindingKind')
      : undefined;
    const aliasOf = aliasCandidate;
    const bindingKind = typeof bindingKindCandidate === 'string'
      && bindingKindCandidate.trim()
      ? bindingKindCandidate
      : undefined;
    const sharedAuthorityId = sharedAuthorities.get(
      `${providerInterface}\u0000${binding.implementation}`,
    );
    const physicalAliasOf = sharedAuthorityId && sharedAuthorityId !== source.id
      ? sharedAuthorityId
      : aliasOf;
    // A selected physical provider may retain its authored profile descriptor
    // as semantic provenance (notably for WorkflowEngine credentials). Record
    // the exact assembly binding for every selected capability so downstream
    // physical planning never re-selects a coincident legacy profile branch.
    const assemblyBinding = {
      apiVersion: 'archimancy.assemblyBinding/v1alpha1',
      profile: plan.profile.id,
      profileDigest: plan.profile.digest,
      bindingId: binding.id,
      implementationId: binding.implementation,
      configurationDigest: implementation.identity.configurationDigest,
    };
    const assemblyDependencies = plan.dependencies
      .filter(edge => edge.consumer === implementation.id)
      .map(edge => {
        const dependency = implementations.get(edge.dependency);
        if (!dependency) {
          throw new Error(`Selected implementation ${implementation.id} has an unresolved private dependency.`);
        }
        return {
          slot: edge.slot,
          edgeId: edge.id,
          implementationId: edge.dependency,
          interface: dependency.identity.capability.interface,
          configurationDigest: dependency.identity.configurationDigest,
          callbackRuntimeDigest: dependency.callbackRuntime ? applicationProviderCallbackRuntimeDigest(dependency.callbackRuntime, dependency.id) : null,
        };
      })
      .sort((left, right) => left.slot.localeCompare(right.slot) || left.edgeId.localeCompare(right.edgeId));
    replacements.set(source.id, {
      ...source,
      implementation: kind,
      config: {
        // Profile selection chooses physical configuration; it must not erase
        // semantic runtime metadata (for example IdentityProvider callback
        // sources) carried by the authored provider node.
        ...semanticConfig,
        provider: kind,
        ...(bindingKind ? { bindingKind } : {}),
        ...(physicalAliasOf ? { aliasOf: physicalAliasOf } : {}),
        ...(qualification ? { qualification } : {}),
        assemblyBinding,
        ...(assemblyDependencies.length ? { assemblyDependencies } : {}),
        ...(selectedPrivateRuntime ? { selectedPrivateRuntime } : {}),
        ...(implementation.callbackRuntime ? { selectedCallbackRuntimeDigest: applicationProviderCallbackRuntimeDigest(implementation.callbackRuntime, implementation.id) } : {}),
        ...(key ? { [key]: configuration } : configuration),
        // Infrastructure is selected physical configuration. Keep callbacks
        // from semantic metadata, but project this exact materialized binding.
        ...(providerInterface === 'IdentityProvider' && configuration.infrastructure !== undefined
          ? { identityInfrastructure: configuration.infrastructure }
          : {}),
      },
    });
    if (candidates.length === 0) additions.push(source);
  }

  // An injected qualified provider may be available in only some assembly
  // profiles. Never retain its authoring fallback when the selected profile
  // has no binding: the deployment plan must reject that profile explicitly.
  for (const node of graph.nodes) {
    if (node.kind !== 'provider' || replacements.has(node.id)) continue;
    const assemblyProfile = node.config?.assemblyProfile;
    if (assemblyProfile && typeof assemblyProfile === 'object'
      && !Array.isArray(assemblyProfile)
      && Reflect.get(assemblyProfile, 'apiVersion') === 'archimancy.assemblyProviderSelection/v1alpha1') {
      throw new Error(
        `CONNECTION_PROVIDER_BINDING_MISSING: profile ${plan.profile.id} does not bind injected provider ${node.id}.`,
      );
    }
  }

  const selectedNodes = [
    ...graph.nodes.map((node) => replacements.get(node.id) ?? node),
    ...additions.map((node) => replacements.get(node.id) as ApplicationProviderNode),
  ];
  const physicalNodes = options.materializeRuntimeConnections
    ? materializeSelectedPostgresRuntimeConnections(selectedNodes)
    : selectedNodes;
  return {
    graph: {
      ...graph,
      nodes: physicalNodes,
      providerBindings: options.materializeRuntimeConnections
        ? selectedProviderRuntimeBindings(graph, physicalNodes)
        : graph.providerBindings,
    },
    bindings: bindingSources.map(({ binding, source }) => ({
      providerNodeId: source.id, bindingId: binding.id, implementationId: binding.implementation,
    })),
  };
}

function selectedAssemblyPrivateRuntime(
  provider: ApplicationProviderNode,
  profile: string,
  profileDigest: string,
  implementation: string,
  bindingId: string,
  implementationId: string,
  configurationDigest: string,
  implementationPrivateRuntime: ApplicationImplementationPlan['implementations'][number]['privateRuntime'],
): JsonObject | undefined {
  const assembly = jsonObjectOrUndefined(provider.config?.assemblyProfile);
  if (assembly?.apiVersion !== 'archimancy.assemblyProviderSelection/v1alpha1') {
    const priorRuntime = jsonObjectOrUndefined(provider.config?.selectedPrivateRuntime);
    if (!priorRuntime) {
      const selectedRuntime = jsonObjectOrUndefined(implementationPrivateRuntime);
      if (!selectedRuntime) return undefined;
      if (selectedRuntime.apiVersion !== 'archimancy.providerRuntime/v1alpha1'
        || selectedRuntime.implementation !== implementation) {
        throw new Error(`Selected private provider ${provider.id} constructor differs from ${implementation}.`);
      }
      return selectedRuntime;
    }
    const priorBinding = jsonObjectOrUndefined(provider.config?.assemblyBinding);
    if (priorBinding?.apiVersion !== 'archimancy.assemblyBinding/v1alpha1'
      || priorBinding.profile !== profile
      || priorBinding.profileDigest !== profileDigest
      || priorBinding.bindingId !== bindingId
      || priorBinding.implementationId !== implementationId
      || priorBinding.configurationDigest !== configurationDigest
      || priorRuntime.apiVersion !== 'archimancy.providerRuntime/v1alpha1'
      || priorRuntime.implementation !== implementation) {
      throw new Error(`Selected private provider ${provider.id} lost its exact assembly binding during graph projection.`);
    }
    return priorRuntime;
  }
  const profiles = Array.isArray(assembly.profiles) ? assembly.profiles : [];
  const matchingProfiles = profiles.map(jsonObjectOrUndefined).filter(entry => entry?.name === profile);
  const branches = Array.isArray(assembly.branches) ? assembly.branches : [];
  const matchingBranches = branches.map(jsonObjectOrUndefined).filter(entry => entry?.variant === profile);
  if (matchingProfiles.length !== 1 || matchingProfiles[0]?.digest !== profileDigest
    || matchingBranches.length !== 1) {
    throw new Error(`Selected private provider ${provider.id} has no exact authored assembly profile ${profile}.`);
  }
  const runtime = jsonObjectOrUndefined(matchingBranches[0]?.privateRuntime);
  if (!runtime) return undefined;
  if (runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1'
    || runtime.implementation !== implementation) {
    throw new Error(`Selected private provider ${provider.id} constructor differs from ${implementation}.`);
  }
  return runtime;
}

function selectedProviderRuntimeBindings(
  graph: ApplicationGraph,
  nodes: readonly ApplicationGraph['nodes'][number][],
): ApplicationGraph['providerBindings'] {
  const models = new Map(nodes.flatMap(node => node.kind === 'model' ? [[node.id, node] as const] : []));
  const providers = new Map(nodes.flatMap(node => node.kind === 'provider' ? [[node.id, node] as const] : []));
  const requirements = new Map(graph.providerRequirements.map(requirement => [requirement.id, requirement]));
  return graph.providerBindings.map(binding => {
    const requirement = requirements.get(binding.requirement);
    if (requirement?.purpose === 'eventLog') {
      const provider = providers.get(binding.provider.nodeId);
      if (provider?.interface !== 'EventLog' || !provider.config?.assemblyBinding) return binding;
      if (provider.implementation === 'rivet-event-log') {
        // The selected Rivet streams replace the authored broker binding; the
        // engine connection is the selected ActorRuntime.rivet's.
        const stream = provider.config.stream, pool = provider.config.pool;
        if (typeof stream !== 'string' || typeof pool !== 'string') throw new Error(`Selected EventLog provider ${provider.id} has no Rivet stream and pool.`);
        const shards = provider.config.shards;
        const lanes = provider.config.lanes;
        const drainLegacyStream = provider.config.drainLegacyStream;
        const retentionSeconds = provider.config.retentionSeconds;
        return { ...binding, generatedResources: [], runtime: { ...binding.runtime, secretRefs: [], env: {
          ARCHIMANCY_EVENT_TRANSPORT: 'rivet',
          ARCHIMANCY_RIVET_STREAM: stream,
          ARCHIMANCY_RIVET_EVENT_POOL: pool,
          ...(typeof shards === 'number' ? { ARCHIMANCY_RIVET_EVENT_SHARDS: String(shards) } : {}),
          ...(Array.isArray(lanes) && lanes.length > 0 ? { ARCHIMANCY_RIVET_EVENT_LANES: JSON.stringify(lanes) } : {}),
          ...(drainLegacyStream === true ? { ARCHIMANCY_RIVET_EVENT_DRAIN_LEGACY: 'true' } : {}),
          ...(typeof retentionSeconds === 'number' && Number.isSafeInteger(retentionSeconds) && retentionSeconds >= 60 && retentionSeconds !== 604_800
            ? { ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS: String(retentionSeconds) }
            : {}),
        } } };
      }
      if (provider.implementation !== 'nats-jetstream') return binding;
      const servers = selectedEventLogServers(provider);
      return {
        ...binding,
        runtime: {
          ...binding.runtime,
          env: {
            ...binding.runtime.env,
            ARCHIMANCY_NATS_SERVERS: JSON.stringify(servers),
          },
        },
      };
    }
    if (requirement?.purpose === 'workflowEngine') {
      const provider = providers.get(binding.provider.nodeId);
      if (provider?.interface !== 'WorkflowEngine' || !provider.config?.assemblyBinding) return binding;
      if (provider.implementation === 'rivet-workflows') {
        const pool = provider.config.pool;
        if (typeof pool !== 'string') throw new Error(`Selected WorkflowEngine provider ${provider.id} has no Rivet pool.`);
        const namespace = typeof provider.config.namespace === 'string' ? provider.config.namespace : undefined;
        const completedRunRetentionMs = provider.config.completedRunRetentionMs;
        if (
          completedRunRetentionMs !== undefined
          && completedRunRetentionMs !== false
          && (typeof completedRunRetentionMs !== 'number'
            || !Number.isSafeInteger(completedRunRetentionMs)
            || completedRunRetentionMs < 1)
        ) {
          throw new Error(`Selected WorkflowEngine provider ${provider.id} has invalid completedRunRetentionMs.`);
        }
        const destroyExpiredIdempotencyActors = provider.config.destroyExpiredIdempotencyActors;
        if (destroyExpiredIdempotencyActors !== undefined && typeof destroyExpiredIdempotencyActors !== 'boolean') {
          throw new Error(`Selected WorkflowEngine provider ${provider.id} has invalid destroyExpiredIdempotencyActors.`);
        }
        return {
          ...binding,
          generatedResources: [],
          runtime: {
            ...binding.runtime,
            secretRefs: [],
            env: {
              ARCHIMANCY_WORKFLOW_ENGINE: 'rivet',
              ARCHIMANCY_RIVET_WORKFLOW_POOL: pool,
              ...(namespace ? { ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE: namespace } : {}),
              ...(completedRunRetentionMs !== undefined
                ? { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: String(completedRunRetentionMs) }
                : {}),
              ...(destroyExpiredIdempotencyActors !== undefined
                ? { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: String(destroyExpiredIdempotencyActors) }
                : {}),
            },
          },
        };
      }
    }
    const model = requirement?.purpose === 'transactionalDatabase'
      ? models.get(requirement.consumer.nodeId) : undefined;
    if (!model || binding.provider.nodeId !== model.database.nodeId) return binding;
    const authoredModel = graph.nodes.find(node => node.id === model.id);
    if (authoredModel?.kind !== 'model'
      || model.materialization === authoredModel.materialization) return binding;
    return {
      ...binding,
      generatedResources: model.materialization.backingResources,
      runtime: model.materialization.connection,
    };
  });
}

function selectedEventLogServers(
  provider: ApplicationProviderNode,
): readonly string[] {
  const configured = provider.config?.servers;
  if (configured === undefined) {
    const name = provider.config?.name === undefined
      ? 'archimancy-events'
      : requiredStaticName(provider.config.name, `Selected EventLog provider ${provider.id} name`);
    const namespace = provider.config?.namespace === undefined
      ? undefined
      : requiredStaticName(provider.config.namespace, `Selected EventLog provider ${provider.id} namespace`);
    return [`nats://${name}${namespace ? `.${namespace}` : ''}.svc:4222`];
  }
  if (!Array.isArray(configured) || configured.length === 0) {
    throw new Error(`Selected EventLog provider ${provider.id} servers must be a non-empty materialized string array.`);
  }
  return configured.map((server, index) => {
    if (typeof server !== 'string' || !server.trim()) {
      throw new Error(`Selected EventLog provider ${provider.id} server ${index} must be a non-empty string or portable installation reference.`);
    }
    return server;
  });
}

/**
 * A model, query, stream, or processor can retain a provider-owned connection
 * until profile selection. Once an assembly profile selects Database.postgres,
 * turn that typed selected-provider identity into the exact Kubernetes Secret
 * projection consumed by generated workloads. This is metadata only: it never
 * reads a Secret value, resolves an endpoint, or performs provider lifecycle
 * work.
 */
function materializeSelectedPostgresRuntimeConnections(
  nodes: readonly ApplicationGraph['nodes'][number][],
): readonly ApplicationGraph['nodes'][number][] {
  const providers = new Map(nodes.flatMap((node) =>
    node.kind === 'provider' ? [[node.id, node] as const] : [],
  ));
  const projection = (
    connection: ApplicationDatabaseRuntimeConnection,
    providerNodeId: string,
    owner: string,
  ): ApplicationDatabaseRuntimeConnection => {
    const provider = selectedTransactionalDatabaseProvider(providers, providerNodeId, owner);
    // A selected profile owns the connection even when the authored graph
    // still carries coordinates from a transitional concrete binding.
    if (provider.implementation === 'local-postgres') {
      return { connectionKind: 'provider', providerNodeId };
    }
    if (provider.implementation !== 'postgres') return connection;
    const configuration = jsonObjectOrUndefined(provider.config?.transactionalDatabase);
    if (configuration?.kind !== 'postgres') {
      throw new Error(`Selected PostgreSQL provider ${provider.id} has invalid transactionalDatabase configuration.`);
    }
    const clusterName = requiredStaticName(
      configuration.clusterName ?? configuration.name,
      `Selected PostgreSQL provider ${provider.id} clusterName or name`,
    );
    // The managed `${clusterName}-app` convention is available only when the
    // provider did not author a Secret reference.  An explicit reference is
    // authority: it must be a complete, supported Kubernetes v1 Secret and
    // must never be silently reinterpreted as the convention.
    const secret = configuration.connectionSecret === undefined
      ? undefined
      : jsonObjectOrUndefined(configuration.connectionSecret);
    if (configuration.connectionSecret !== undefined && !secret) {
      throw new Error(`Selected PostgreSQL provider ${provider.id} connectionSecret must be a Secret reference.`);
    }
    if (secret && secret.apiVersion !== 'v1') {
      throw new Error(`Selected PostgreSQL provider ${provider.id} connectionSecret must have apiVersion v1.`);
    }
    if (secret && secret.kind !== 'Secret') {
      throw new Error(`Selected PostgreSQL provider ${provider.id} connectionSecret must have kind Secret.`);
    }
    const secretName = secret === undefined
      ? `${clusterName}-app`
      : requiredStaticName(secret.name, `Selected PostgreSQL provider ${provider.id} connectionSecret name`);
    const secretKey = configuration.connectionSecretKey === undefined
      ? 'uri'
      : requiredStaticName(configuration.connectionSecretKey, `Selected PostgreSQL provider ${provider.id} connectionSecretKey`);
    const secretNamespace = secret?.namespace ?? configuration.namespace;
    return {
      clusterName,
      secretName,
      secretKey,
      ...(secretNamespace === undefined
        ? {}
        : { secretNamespace: requiredStaticName(secretNamespace, `Selected PostgreSQL provider ${provider.id} connection Secret namespace`) }),
      providerNodeId,
    };
  };
  const materialized = nodes.map((node) => {
    if (node.kind === 'model' && node.runtime?.providerNodeId) {
      if (node.runtime.providerNodeId !== node.database.nodeId
        || node.materialization.provider.nodeId !== node.database.nodeId) {
        throw new Error(`Selected PostgreSQL model ${node.id} has conflicting provider binding authority.`);
      }
      const provider = selectedTransactionalDatabaseProvider(providers, node.database.nodeId, `model ${node.id}`);
      if (!provider.config?.assemblyBinding) return node;
      const selected = projection(node.runtime, node.database.nodeId, `model ${node.id}`);
      // Model runtime names the physical PostgreSQL database separately from
      // its Secret. Both must follow the selected implementation.
      const configuration = jsonObjectOrUndefined(provider.config.transactionalDatabase);
      const selectedDatabase = provider.implementation === 'local-postgres'
        ? 'archimancy'
        : provider.implementation === 'postgres'
          ? requiredStaticName(
              configuration?.database ?? node.runtime.authorityName ?? node.runtime.database,
              `Selected PostgreSQL model ${node.id} database`,
            )
          : node.runtime.database;
      const {
        connectionKind: _connectionKind,
        providerNodeId: _providerNodeId,
        clusterName: _clusterName,
        secretName: _secretName,
        secretKey: _secretKey,
        secretNamespace: _secretNamespace,
        ...runtime
      } = node.runtime;
      return selectedPostgresModelMaterialization({
        ...node,
        runtime: { ...runtime, database: selectedDatabase, ...selected },
      }, provider);
    }
    if ((node.kind === 'query' || node.kind === 'stream' || node.kind === 'streamProcessor')
      && node.database?.providerNodeId) {
      const provider = selectedTransactionalDatabaseProvider(providers, node.database.providerNodeId, `${node.kind} ${node.id}`);
      if (!provider.config?.assemblyBinding) return node;
      const selected = projection(node.database, node.database.providerNodeId, `${node.kind} ${node.id}`);
      if (selected === node.database) return node;
      const {
        connectionKind: _connectionKind,
        providerNodeId: _providerNodeId,
        clusterName: _clusterName,
        secretName: _secretName,
        secretKey: _secretKey,
        secretNamespace: _secretNamespace,
        ...database
      } = node.database;
      return { ...node, database: { ...database, ...selected } };
    }
    return node;
  });
  const models = new Map(materialized.flatMap(node => node.kind === 'model' ? [[node.id, node] as const] : []));
  const selections = new Map<string, { readonly before: string; readonly after: ApplicationPortableQuerySelectionContract }>();
  for (const node of nodes) {
    if (node.kind !== 'query' || !node.selection) continue;
    const selection = node.selection;
    const authored = nodes.find(candidate => candidate.id === selection.sourceModel.nodeId);
    const selected = models.get(selection.sourceModel.nodeId);
    if (authored?.kind !== 'model' || authored.runtime?.provider !== 'postgres'
      || !selected?.runtime || authored.runtime.database !== selection.source.database
      || authored.runtime.tableName !== selection.source.table
      || selection.sourceAuthority !== `postgres:${selection.source.database}:${selection.source.schema ?? 'public'}.${selection.source.table}`) {
      throw new Error(`Selected PostgreSQL query ${node.id} selection has conflicting source authority.`);
    }
    if (!node.database?.providerNodeId || !authored.runtime.providerNodeId
      || selectedTransactionalDatabaseProvider(providers, node.database.providerNodeId, node.id).id
        !== selectedTransactionalDatabaseProvider(providers, authored.runtime.providerNodeId, node.id).id) {
      throw new Error(`Selected PostgreSQL query ${node.id} selection has conflicting source authority.`);
    }
    // Use the authoring contract's canonical model names, not graph references,
    // exactly as generated query and query-batch runtimes reconstruct them.
    const semantic = (value: ApplicationPortableQuerySelectionContract) => {
      const { digest: _digest, ...contract } = value;
      return {
        ...contract,
        sourceModel: authored.name,
        relationshipReads: value.relationshipReads.map(reference => {
          const model = models.get(reference.nodeId);
          if (!model) throw new Error(`Selected PostgreSQL query ${node.id} selection has missing related source authority.`);
          return model.name;
        }),
      };
    };
    if (sha256Hex(canonicalJsonV1String(semantic(selection))) !== selection.digest) {
      throw new Error(`Selected PostgreSQL query ${node.id} selection has conflicting digest.`);
    }
    if (selected.runtime.database === selection.source.database) {
      selections.set(node.id, { before: selection.digest, after: selection });
      continue;
    }
    const source = { ...selection.source, database: selected.runtime.database };
    const changed = {
      ...selection, source,
      sourceAuthority: `postgres:${source.database}:${source.schema ?? 'public'}.${source.table}`,
    };
    selections.set(node.id, {
      before: selection.digest,
      after: { ...changed, digest: sha256Hex(canonicalJsonV1String(semantic(changed))) },
    });
  }
  return materialized.map(node => {
    if (node.kind === 'query') {
      const selected = selections.get(node.id);
      return selected && selected.after !== node.selection ? { ...node, selection: selected.after } : node;
    }
    if (node.kind === 'job' && node.queryBatch) {
      const selected = selections.get(node.queryBatch.query.nodeId);
      if (!selected) return node;
      if (node.queryBatch.selectionDigest !== selected.before) {
        throw new Error(`Selected PostgreSQL query batch ${node.id} has conflicting selection digest.`);
      }
      return { ...node, queryBatch: { ...node.queryBatch, selectionDigest: selected.after.digest } };
    }
    return node;
  });
}

function selectedTransactionalDatabaseProvider(
  providers: ReadonlyMap<string, ApplicationProviderNode>,
  providerNodeId: string,
  owner: string,
): ApplicationProviderNode {
  const seen = new Set<string>();
  let current = providerNodeId;
  while (true) {
    if (seen.has(current)) throw new Error(`Selected PostgreSQL ${owner} has a provider alias cycle.`);
    seen.add(current);
    const provider = providers.get(current);
    if (provider?.interface !== 'TransactionalDatabase') {
      throw new Error(`Selected PostgreSQL ${owner} references missing TransactionalDatabase provider ${current}.`);
    }
    const alias = provider.config?.aliasOf;
    if (alias === undefined || alias === null) return provider;
    if (typeof alias !== 'string' || !alias.trim()) {
      throw new Error(`Selected PostgreSQL provider ${provider.id} has invalid alias authority.`);
    }
    current = alias;
  }
}

/** Exact model materialization follows the selected provider, never the authoring placeholder. */
function selectedPostgresModelMaterialization(
  model: ApplicationModelNode,
  provider: ApplicationProviderNode,
): ApplicationModelNode {
  if (!provider.config?.assemblyBinding || !model.runtime) return model;
  if (provider.implementation !== 'postgres' && provider.implementation !== 'local-postgres') return model;
  const local = provider.implementation === 'local-postgres';
  const configuration = jsonObjectOrUndefined(provider.config.transactionalDatabase);
  if (!configuration || configuration.kind !== provider.implementation) {
    throw new Error(`Selected PostgreSQL model ${model.id} has invalid ${provider.implementation} configuration.`);
  }
  const ownership = local
    ? 'application'
    : configuration.provision === false || configuration.cluster !== undefined || configuration.ownership === 'external'
      ? 'external'
      : 'application';
  const deletionPolicy = ownership === 'external' || local
    || (configuration.ownership === 'direct-provisioned'
      && jsonObjectOrUndefined(configuration.lifecycle)?.deletionPolicy === 'retain')
    ? 'retain'
    : 'deleteWithApplication';
  const explicitCluster = jsonObjectOrUndefined(configuration.cluster);
  const cluster: ApplicationResourceRef | undefined = local || configuration.externalConnection !== undefined
    ? undefined
    : explicitCluster
      ? {
          apiVersion: requiredStaticName(explicitCluster.apiVersion, `Selected PostgreSQL model ${model.id} cluster apiVersion`),
          kind: requiredStaticName(explicitCluster.kind, `Selected PostgreSQL model ${model.id} cluster kind`),
          name: requiredStaticName(explicitCluster.name, `Selected PostgreSQL model ${model.id} cluster name`),
          ...(explicitCluster.namespace === undefined ? {} : {
            namespace: requiredStaticName(explicitCluster.namespace, `Selected PostgreSQL model ${model.id} cluster namespace`),
          }),
        }
      : {
          apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster',
          name: requiredStaticName(model.runtime.clusterName, `Selected PostgreSQL model ${model.id} cluster name`),
          ...(configuration.namespace === undefined ? {} : {
            namespace: requiredStaticName(configuration.namespace, `Selected PostgreSQL model ${model.id} namespace`),
          }),
        };
  const backingResources = cluster ? [cluster] : [];
  const ownedResources = cluster && ownership === 'application' && configuration.ownership !== 'direct-provisioned'
    ? [cluster] : [];
  const runtimeConfiguration = jsonObjectOrUndefined(configuration.runtime);
  // typecast: plan validation retains the selected provider's portable runtime
  // metadata; this projection adds only Secret identity, never Secret values.
  const declaredRuntime = (runtimeConfiguration ?? {}) as ApplicationProviderRuntimeContract;
  const connection: ApplicationProviderRuntimeContract = local ? {} : (() => {
    const secretName = requiredStaticName(model.runtime?.secretName, `Selected PostgreSQL model ${model.id} Secret name`);
    const secret: ApplicationResourceRef = {
      apiVersion: 'v1', kind: 'Secret', name: secretName,
      ...(model.runtime?.secretNamespace ? { namespace: model.runtime.secretNamespace } : {}),
    };
    return {
      ...declaredRuntime,
      env: { DATABASE_URL_SECRET: secretName, ...(declaredRuntime.env ?? {}) },
      secretRefs: [secret, ...(declaredRuntime.secretRefs ?? []).filter(ref =>
        ref.name !== secret.name || ref.namespace !== secret.namespace)],
      ...(declaredRuntime.readiness ? {} : backingResources.length > 0 ? {
        readiness: { dependencies: backingResources, condition: 'Ready', timeoutSeconds: 300 },
      } : {}),
    };
  })();
  return {
    ...model,
    materialization: {
      ...model.materialization,
      backingResources,
      connection,
      reconciliation: { ownership, deletionPolicy, schemaDrift: model.materialization.reconciliation.schemaDrift },
    },
    ...(model.native?.kind === 'drizzle-table' ? {
      native: { ...model.native, artifact: { ...model.native.artifact, database: model.runtime.database } },
    } : {}),
    generatedResources: ownedResources.map(resource => ({
      role: 'providerDependency', graphNode: { nodeId: model.id }, resource,
      artifact: { kind: 'providerContract', name: `${model.name}-native-relational-transactional-database` },
      dependsOn: [{ nodeId: model.database.nodeId }],
    })),
  };
}

function requiredStaticName(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty static string.`);
  return value;
}

/**
 * Metadata authored on a semantic provider can survive physical selection,
 * but its physical configuration cannot. In particular, installation-profile
 * branches and their flattened values are an older selection authority. A
 * blanket object spread here allowed those values to override the provider
 * chosen by an assembly profile (for example a new JetStream installation
 * retaining the legacy server endpoint).
 *
 * Keep this deliberately explicit. New semantic metadata must earn a place in
 * the portable contract instead of accidentally becoming deployment input.
 */
function applicationProviderSemanticMetadata(
  provider: ApplicationProviderNode,
  profile: string,
  implementationCallableRuntime: JsonValue | undefined,
): Record<string, JsonValue> {
  const config = provider.config;
  if (!config && implementationCallableRuntime === undefined) return {};
  return Object.fromEntries(
    [
      'runtimeContract',
      'callableRuntime',
      'identity',
      'identityRuntime',
      // MCP OAuth admission is a semantic property of the authored identity
      // surface. Compatibility profile selections use this contract to omit
      // OAuth-only servers from deterministic profiles while retaining Ory
      // coordinates for Dedicated/External instances.
      'identityInfrastructure',
      // Qualified application-provider-selection nodes carry the canonical
      // authoring profile used by compiler credential validators. Physical
      // lowering selects their implementation values, but must retain that
      // provenance contract so the compiler can compare it with its private
      // authority for the derived graph. Other providers' legacy profile
      // switches remain excluded from physical configuration.
      ...(provider.implementation === 'application-provider-selection'
        ? ['profile']
        : []),
    ]
      .flatMap((key) => {
        // Identity installation coordinates belong to the selected physical
        // implementation. An external connection must not retain an authored
        // default/profile Ory installation that it did not select.
        if (key === 'identityInfrastructure' && provider.interface === 'IdentityProvider') return [];
        const value = key === 'callableRuntime'
          ? implementationCallableRuntime ?? (config ? Reflect.get(config, key) : undefined)
          : config
            ? Reflect.get(config, key)
            : undefined;
        if (value === undefined) return [];
        return [[
          key,
          key === 'callableRuntime'
            ? selectCallableRuntimeProfile(value as JsonValue, profile)
            : value as JsonValue,
        ]];
      }),
  );
}

/**
 * Physical planning has already selected one assembly profile. Retaining the
 * authoring-time callable-runtime switch at this point makes Kubernetes and
 * AWS workload emitters merge inactive branches back into the deployment
 * (including credentials and required environment from other profiles).
 * Reduce only profile selection here; target selection remains available to
 * the target adapter that owns it.
 */
function selectCallableRuntimeProfile(
  value: JsonValue,
  profile: string,
): JsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as JsonObject;
  if (record.kind === 'profileSelection') {
    if (record.cases === undefined) {
      throw new Error('Callable runtime profile selection requires cases.');
    }
    const cases = jsonObject(record.cases, 'Callable runtime profile cases');
    const fallback = record.default;
    const selected = cases[profile] ?? fallback;
    if (selected === undefined) {
      throw new Error(
        `Callable runtime profile selection has no ${profile} branch or default.`,
      );
    }
    return selectCallableRuntimeProfile(selected, profile);
  }
  if (record.kind !== 'targetSelection') return value;
  if (record.targets === undefined) {
    throw new Error('Callable runtime target selection requires targets.');
  }
  const targets = jsonObject(record.targets, 'Callable runtime target cases');
  return {
    ...record,
    targets: Object.fromEntries(
      Object.entries(targets).map(([target, branch]) => [
        target,
        selectCallableRuntimeProfile(branch, profile),
      ]),
    ),
  };
}

function existingProviderAlias(provider: ApplicationProviderNode): string | undefined {
  const candidate = provider.config
    ? Reflect.get(provider.config, 'aliasOf')
    : undefined;
  return typeof candidate === 'string' && candidate.trim()
    ? candidate
    : undefined;
}

export function applicationProviderGraphConfigurationKey(
  providerInterface: string,
): string | undefined {
  switch (providerInterface) {
    case 'AI': return 'ai';
    case 'AnalyticalDatabase': return 'analyticalDatabase';
    case 'ApplicationHost': return 'host';
    case 'ContainerRegistry': return 'containerRegistry';
    case 'HarborInstallation': return 'harborInstallation';
    case 'CelldOperator': return 'celldOperator';
    case 'IndexStore': return 'indexStore';
    case 'JobRuntime': return 'jobRuntime';
    case 'ObjectStorage': return 'objectStorage';
    case 'Scheduler': return 'scheduler';
    case 'ActorRuntime': return 'actorRuntime';
    case 'Observability': return 'observability';
    case 'LakehouseDataset': return 'lakehouseDataset';
    case 'LakehouseQuery': return 'lakehouseQuery';
    case 'Search': return 'search';
    case 'WebSearch': return 'webSearch';
    case 'TransactionalDatabase': return 'transactionalDatabase';
    default: return undefined;
  }
}

/**
 * Select only declared non-secret configuration values at the operation-host
 * boundary. Secret bindings are deliberately excluded from the returned map.
 */
export function applicationImplementationConfigurationValues(
  plan: ApplicationImplementationPlan,
  lookup: (reference: string) => string | undefined,
): Readonly<Record<string, string | undefined>> {
  const references = new Set(
    plan.implementations.flatMap((implementation) =>
      implementation.configurationSources
        .filter((source) => source.kind === 'config')
        .map((source) => source.reference)),
  );
  return Object.freeze(Object.fromEntries(
    [...references].sort().map((reference) => [reference, lookup(reference)]),
  ));
}

/**
 * Shape-only configuration values for discovery that needs the selected graph's shape but never runs a handler (a
 * development server in front of a running application). A supplied value is used as is; a missing one becomes a
 * fixed placeholder that satisfies its binding's declared value type. Local admission previews can verify the
 * shape through compilation and cannot start an application with these values.
 */
export function applicationImplementationShapeConfigurationValues(
  plan: ApplicationImplementationPlan,
  lookup: (reference: string) => string | undefined,
): Readonly<Record<string, string | undefined>> {
  const placeholders = new Map<string, string>();
  const placeholder = (valueType: unknown, protocols: readonly unknown[] = []) => valueType === 'boolean' ? 'false'
    : valueType === 'integer' ? '0'
    : valueType === 'url' ? `${protocols.includes('http:') || protocols.length === 0 ? 'http:' : 'https:'}//configuration.invalid/`
    : 'unresolved-configuration';
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const entry of value) visit(entry); return; }
    if (!value || typeof value !== 'object') return;
    const object = value as Record<string, unknown>;
    if (object.apiVersion === 'archimancy.configurationBinding/v1alpha1' && object.kind === 'config'
      && typeof object.reference === 'string' && !placeholders.has(object.reference)) {
      const protocols = Array.isArray(object.urlProtocols) ? object.urlProtocols : [];
      placeholders.set(object.reference, placeholder(object.valueType, protocols));
      return;
    }
    for (const entry of Object.values(object)) visit(entry);
  };
  for (const implementation of plan.implementations) visit(implementation.configuration);
  const privateReferences = new Set<string>();
  for (const implementation of plan.implementations) {
    for (const slot of implementation.privateRuntime?.configuration ?? []) {
      privateReferences.add(slot.reference);
      if (!placeholders.has(slot.reference)) placeholders.set(slot.reference,
        slot.default === undefined ? placeholder(slot.valueType) : String(slot.default));
    }
  }
  const resolve = (reference: string) => {
    const supplied = lookup(reference);
    return supplied === undefined || supplied === '' ? placeholders.get(reference) ?? 'unresolved-configuration' : supplied;
  };
  return Object.freeze({
    ...applicationImplementationConfigurationValues(plan, resolve),
    ...Object.fromEntries([...privateReferences].sort().map(reference => [reference, resolve(reference)])),
  });
}

function semanticProviderInterface(value: string): string {
  return value.replace(/@v[0-9][A-Za-z0-9.-]*$/u, '');
}

function providerQualification(provider: ApplicationProviderNode): string | undefined {
  return providerQualificationRecord(provider)?.name;
}

function providerQualificationRecord(
  provider: ApplicationProviderNode,
): { readonly apiVersion: string; readonly name: string } | undefined {
  const direct = jsonObjectOrUndefined(provider.config?.qualification);
  const profile = jsonObjectOrUndefined(provider.config?.profile);
  const nested = jsonObjectOrUndefined(profile?.qualification);
  const qualification = direct ?? nested;
  const name = typeof qualification?.name === 'string' && qualification.name.trim()
    ? qualification.name
    : undefined;
  if (!name) return undefined;
  return {
    apiVersion: typeof qualification?.apiVersion === 'string'
      ? qualification.apiVersion
      : 'archimancy.qualification/v1alpha1',
    name,
  };
}

function jsonObject(value: JsonValue, label: string): JsonObject {
  const result = jsonObjectOrUndefined(value);
  if (!result) throw new Error(`${label} must be an object.`);
  return result;
}

function jsonObjectOrUndefined(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : undefined;
}

function requiredString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value;
}

/** @internal Exact maintained typed scalar projection; Secret references remain metadata. */
export function resolveApplicationImplementationConfigurationBindings(
  value: JsonValue,
  sources: Readonly<Record<string, string | undefined>>,
): JsonValue {
  if (Array.isArray(value)) {
    return value.map((entry) => resolveApplicationImplementationConfigurationBindings(entry, sources));
  }
  if (value === null || typeof value !== 'object') return value;
  const object = value as JsonObject;
  if (
    object.apiVersion === 'archimancy.configurationBinding/v1alpha1'
    && object.kind === 'config'
    && object.source === 'environment'
  ) {
    const reference = requiredString(object.reference, 'Configuration binding reference');
    const raw = sources[reference];
    if (raw === undefined || raw === '') {
      if (object.default !== undefined) return object.default;
      if (object.required === false) return null;
      throw new Error(`Required application configuration ${reference} is not set.`);
    }
    switch (object.valueType) {
      case 'integer': {
        const integer = Number(raw);
        if (!Number.isSafeInteger(integer)) throw new Error(`Application configuration ${reference} must be a safe integer.`);
        return integer;
      }
      case 'boolean':
        if (raw === 'true' || raw === '1') return true;
        if (raw === 'false' || raw === '0') return false;
        throw new Error(`Application configuration ${reference} must be true, false, 1, or 0.`);
      case 'url': {
        let url: URL;
        try { url = new URL(raw); }
        catch { throw new Error(`Application configuration ${reference} must be an absolute URL.`); }
        if (object.urlProtocols !== undefined) {
          const protocols = object.urlProtocols;
          if (!Array.isArray(protocols) || protocols.length === 0
            || protocols.some(protocol => protocol !== 'http:' && protocol !== 'https:')) {
            throw new Error(`Application configuration ${reference} has invalid URL protocol constraints.`);
          }
          if (!protocols.includes(url.protocol)) {
            throw new Error(`Application configuration ${reference} uses a URL protocol forbidden by its provider.`);
          }
        }
        return url.toString();
      }
      case 'string':
        return raw;
      default:
        throw new Error(`Application configuration ${reference} has unsupported valueType ${String(object.valueType)}.`);
    }
  }
  if (
    object.apiVersion === 'archimancy.configurationBinding/v1alpha1'
    && object.kind === 'secret'
  ) {
    return object;
  }
  return Object.fromEntries(
    Object.entries(object).map(([key, entry]) => [key, resolveApplicationImplementationConfigurationBindings(entry, sources)]),
  );
}
