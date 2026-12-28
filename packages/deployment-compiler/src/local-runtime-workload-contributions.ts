import { type ApplicationGraph, type ApplicationImplementationPlan, applicationScheduleControlIdentity, sameApplicationTransactionalDatabase } from '@archimancy/core';
import { type ApplicationDeploymentEdge, type ApplicationExternalProviderDeploymentNode,type ApplicationLocalFixedCapacityBacking,type ApplicationLocalRuntimeMigration,type ApplicationLocalRuntimeWorkloadContract,
  type ApplicationRuntimeArtifact, applicationLocalConnectionEnvironmentName, applicationPrivatePostgresConnectionIdentity, applicationScopedEnvironmentName, applicationRuntimeArtifactId, applicationRuntimeSecretConnectionAlias,
  localPrivateCredentialBindingsEnvironment, snapshotApplicationLocalFixedCapacityBacking, validateApplicationEventConsumer,
  validateApplicationPostgresMigrationArtifact, validateApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { workflowObjectEnabledEnvironment } from './application-object-storage-environment.js';
import { type ApplicationImplementationExecutionRequirements, applicationCallableRuntimeEnvironment, applicationExternalIdentityCallbackRuntime,applicationExternalRuntimeEnvironment,
  applicationInProcessImplementationDependencies, isIssuedApplicationImplementationExecutionRequirements } from './implementation-contributions.js';
import type { ApplicationImplementationWorkloadConnection } from './implementation-workload-connections.js';
import { applicationLocalWorkloadDatabaseConnections } from './local-workload-database-access.js';
import { applicationLocalHatchetAllocationFromContribution } from './local-hatchet-contribution.js';
import { applicationLocalHatchetSchedulerDependency } from './local-hatchet-scheduler.js';
import { applicationLocalJetStreamContributor } from './local-jetstream-contribution.js';
import { applicationLocalObjectStorageContributor } from './local-object-storage-contribution.js';
import { applicationLocalOryAllocationFromContribution, applicationLocalOryEndpoints, applicationLocalOryProvisioned } from './local-ory-contribution.js';
import { applicationLocalRivetEngineContributor } from './local-rivet-engine-contribution.js';
import { type ApplicationLocalPrivateConfiguration, validateApplicationLocalPrivateConfiguration } from './local-private-configuration.js';
import { type ApplicationLocalPrivateCredentials, validateApplicationLocalPrivateCredentials } from './local-private-credentials.js';
import { assertLocalRuntimeProcessReadinessAcyclic } from './local-runtime-process-readiness.js';
import { type NativeLocalWorkflowGatewayInput, nativeLocalWorkflowGatewayClosure } from './local-workflow-gateway-plan.js';
import { type ApplicationSelectedImplementationExecution, isIssuedSelectedApplicationImplementationExecution } from './selected-implementation-execution.js';
import type { ApplicationArtifactRequirement, ApplicationDeploymentContribution } from './types.js';
import { applicationWorkloadDependencyNodeIds, applicationWorkloadProviderNodeIds } from './workload-provider-references.js';

export interface ApplicationCompiledLocalRuntimeWorkloads extends ApplicationLocalRuntimeWorkloadContract {
  readonly connections: readonly (ApplicationImplementationWorkloadConnection
    & Pick<ApplicationLocalRuntimeWorkloadContract['connections'][number], 'tables' | 'functions' | 'deferredStores'>)[];
  readonly contribution: ApplicationDeploymentContribution;
}

const localAwsStsEnvironmentNames = Object.freeze([
  'ARCHIMANCY_AWS_STS_PROFILE',
  'AWS_CONFIG_FILE',
  'AWS_SHARED_CREDENTIALS_FILE',
  'HOME',
  'PATH',
] as const);

function isExternalRuntimeOnlyAIProvider(
  node: ApplicationGraph['nodes'][number] | undefined,
  implementation: ApplicationImplementationPlan['implementations'][number] | undefined,
  dependencies: ApplicationImplementationPlan['dependencies'],
): boolean {
  if (!node || node.kind !== 'provider' || node.interface !== 'AI' || node.implementation !== 'envoy-ai-gateway') return false;
  if (!implementation || implementation.lifecycle !== 'external' || implementation.deploymentContributor || implementation.deploymentFamily) return false;
  if (dependencies.some(edge => edge.consumer === implementation.id)) return false;
  const ai = object(node.config?.ai) ? node.config.ai : undefined;
  return ai?.kind === 'envoy-ai-gateway' && ai.provision === false;
}

function externalAIProviderUsesAwsSts(node: ApplicationGraph['nodes'][number] | undefined): boolean {
  if (!node || node.kind !== 'provider') return false;
  const ai = object(node.config?.ai) ? node.config.ai : undefined;
  const models = object(ai?.models) ? ai.models : undefined;
  if (!models) return false;
  for (const route of Object.values(models)) {
    if (!object(route) || !Array.isArray(route.backends)) continue;
    for (const backend of route.backends) {
      if (!object(backend)) continue;
      const credentials = object(backend.credentials) ? backend.credentials : undefined;
      const identityToken = object(credentials?.identityToken) ? credentials.identityToken : undefined;
      if (credentials?.kind === 'workloadIdentityFederation' && identityToken?.source === 'aws-sts') return true;
    }
  }
  return false;
}

const issued = new WeakMap<object, string>();
// Producer-private input correspondence. This never issues a workload or a
// credential; both roots must still pass their complete current nominal digest.
const loweringOrigins = new WeakMap<object, {
  readonly scopeDigest: string; readonly artifactsDigest: string; readonly directoriesDigest: string;
  readonly privateConfiguration: readonly ApplicationLocalPrivateConfiguration[];
  readonly privateCredentials: readonly ApplicationLocalPrivateCredentials[];
  readonly privateCredentialSelection?: ApplicationSelectedImplementationExecution;
}>();
const privateCredentialGenerations = new WeakMap<object, ReadonlyMap<string, readonly ApplicationLocalPrivateCredentials[]>>();
const retainedRuntimeProcesses = new WeakMap<object, ReadonlyMap<string, Process['props']>>();
export interface LocalRuntimeMemberUpdate {
  readonly nodeId: string;
  readonly memberId: string;
  readonly compatibilityId: string;
  readonly entry?: Readonly<{ readonly path: string; readonly digest: string; readonly exportName: string }>;
  readonly callback?: Readonly<{ readonly digest: string; readonly module: string; readonly bindingNames: readonly string[] }>;
}
const runtimeMemberUpdates = new WeakMap<object, readonly LocalRuntimeMemberUpdate[]>();
export interface LocalDevelopmentMemberProcess {
  readonly kind: 'local-development-member-process';
  /** The profile's member slot provider, imported only by the worker host. */
  readonly slotProvider: Readonly<{ specifier: string; export: string }>;
  /** `default`: Local development's own choice, which falls back to process
   * replacement on an ineligible worker. `profile`: the author's explicit choice. */
  readonly origin: 'default' | 'profile';
}
const localDevelopmentMemberProcesses = new WeakMap<object, ReadonlyMap<string, Readonly<{
  configurationDigest: string; selection: LocalDevelopmentMemberProcess;
}>>>();
/** Selected stack-side member update resource: a package specifier and named export. */
export interface LocalDevelopmentMemberUpdateResource {
  readonly specifier: string;
  readonly export: string;
}
const localDevelopmentMemberUpdateResources = new WeakMap<object, LocalDevelopmentMemberUpdateResource>();
type Process = ApplicationLocalRuntimeWorkloadContract['processes'][number];
const processConfigurations = new WeakMap<Process, {
  readonly digest: (artifact: ApplicationRuntimeArtifact) => string;
  readonly fixedWorkingDirectory: boolean;
}>();

function processConfigurationArtifact(artifact: ApplicationRuntimeArtifact) {
  const { source: _source, manifest: _manifest, container, ...runtime } = artifact;
  if (!container) return runtime;
  const { contextPath: _context, dockerfilePath: _dockerfile, ...configuration } = container;
  return { ...runtime, container: configuration };
}

function artifactContract(artifact: ApplicationRuntimeArtifact) {
  const { digest: _digest, container: _container, source: _source, manifest: _manifest, ...contract } = artifact;
  return digestApplicationDeploymentValue(contract);
}

// Pure local-contract check; filesystem resolution belongs to the API compiler
// adapter, not deployment lowering. The current Node workload target is POSIX.
const isAbsolute = (path: string): boolean => path.startsWith('/');

/** Compiler-owned generated Node workloads, never a supervisor resource graph. */
export function compileLocalRuntimeWorkloadContributions(input: {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly migrations?: readonly ApplicationArtifactRequirement[];
  readonly executable: string;
  readonly cwd: string;
  /** Compiler-owned per-artifact working directory; omitted entries preserve legacy layout. */
  readonly artifactWorkingDirectories?: readonly { readonly artifactId: string; readonly cwd: string }[];
  /** API-owned concrete host allocation; not authored application configuration. */
  readonly ports: readonly { readonly artifactId: string; readonly port: number }[];
  /** API-resolved module and allocations for the already-selected local gateway. */
  readonly workflowGateway?: NativeLocalWorkflowGatewayInput;
  /**
   * Issuer-resolved values for the declared non-secret runtime environment of
   * external runtime-only members (see `applicationExternalRuntimeEnvironment`).
   * Exactly the declared names; never ambient environment or Secret values.
   */
  readonly externalConfiguration?: readonly {
    readonly implementationId: string;
    readonly environment: readonly { readonly name: string; readonly value: string }[];
  }[];
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly privateCredentials?: readonly ApplicationLocalPrivateCredentials[];
  /** Nominal exact runtime graph under the same selected profile; no separate policy selector. */
  readonly privateCredentialSelection?: ApplicationSelectedImplementationExecution;
}): ApplicationCompiledLocalRuntimeWorkloads {
  const { graph, plan, requirements, requirementsDigest, executable, cwd } = input;
  if (!isIssuedApplicationImplementationExecutionRequirements(requirements, requirementsDigest)
    || requirements.application !== graph.metadata.name || plan.application !== graph.metadata.name
    || requirements.implementationPlanDigest !== digestApplicationDeploymentValue(plan)
    || !plan.profile.id.trim() || /[\0\r\n]/u.test(plan.profile.id)
    || !isAbsolute(executable) || !isAbsolute(cwd) || /[\0\r\n]/u.test(executable + cwd)) {
    throw new Error('LOCAL_RUNTIME_WORKLOAD_ISSUANCE_INVALID');
  }
  const ports = new Map<string, number>();
  for (const allocation of input.ports) {
    if (ports.has(allocation.artifactId) || [...ports.values()].includes(allocation.port)
      || !Number.isSafeInteger(allocation.port) || allocation.port < 1 || allocation.port > 65535) {
      throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID');
    }
    ports.set(allocation.artifactId, allocation.port);
  }
  const workingDirectories = new Map<string, string>();
  for (const value of input.artifactWorkingDirectories ?? []) {
    if (workingDirectories.has(value.artifactId) || !ports.has(value.artifactId) || !isAbsolute(value.cwd) || /[\0\r\n]/u.test(value.cwd)) throw new Error('LOCAL_RUNTIME_WORKLOAD_CWD_INVALID');
    workingDirectories.set(value.artifactId, value.cwd);
  }
  const externalConfiguration = new Map<string, readonly { readonly name: string; readonly value: string }[]>();
  for (const entry of input.externalConfiguration ?? []) {
    const implementation = plan.implementations.find(value => value.id === entry.implementationId);
    const declared = implementation && applicationExternalRuntimeEnvironment(implementation);
    if (!declared || externalConfiguration.has(entry.implementationId)
      || JSON.stringify(entry.environment.map(value => value.name)) !== JSON.stringify(declared.map(value => value.name))
      || entry.environment.some(value => typeof value.value !== 'string' || !value.value || /[\0\r\n]/u.test(value.value))
      || declared.some((slot, index) => slot.source.kind === 'literal' && slot.source.value !== entry.environment[index]?.value)) {
      throw new Error(`LOCAL_RUNTIME_WORKLOAD_CONFIGURATION_INVALID: ${entry.implementationId}`);
    }
    externalConfiguration.set(entry.implementationId, entry.environment.map(value => ({ name: value.name, value: value.value })));
  }
  const privateConfiguration = new Map<string, ApplicationLocalPrivateConfiguration>();
  for (const proof of input.privateConfiguration ?? []) {
    const implementation = plan.implementations.find(value => value.id === proof.implementationId);
    if (!implementation?.privateRuntime || privateConfiguration.has(proof.implementationId)) throw new Error('LOCAL_PRIVATE_CONFIGURATION_PROOF_INVALID');
    privateConfiguration.set(proof.implementationId, validateApplicationLocalPrivateConfiguration(proof, implementation.id, implementation.privateRuntime));
  }
  const privateCredentials = new Map<string, ApplicationLocalPrivateCredentials>();
  const credentialSelection = input.privateCredentialSelection;
  if (input.privateCredentials?.length && (!credentialSelection
    || !isIssuedSelectedApplicationImplementationExecution(credentialSelection, plan, requirements, requirementsDigest)
    || credentialSelection.graphDigest !== digestApplicationDeploymentValue(graph))) {
    throw new Error('LOCAL_PRIVATE_CREDENTIAL_SELECTION_UNISSUED');
  }
  for (const proof of input.privateCredentials ?? []) {
    const implementation = plan.implementations.find(value => value.id === proof.implementationId);
    if (!implementation || !credentialSelection || privateCredentials.has(proof.implementationId)) {
      throw new Error('LOCAL_PRIVATE_CREDENTIAL_PROOF_INVALID');
    }
    privateCredentials.set(proof.implementationId, validateApplicationLocalPrivateCredentials(proof, {
      implementation, implementationPlanDigest: digestApplicationDeploymentValue(plan),
      graphDigest: credentialSelection.graphDigest, requirementsDigest, namespace: graph.metadata.namespace ?? 'default',
    }));
  }
  const processCredentialProofs = new Map<string, readonly ApplicationLocalPrivateCredentials[]>();
  const artifacts = input.artifacts.map(artifact => structuredClone(artifact));
  if (ports.size !== artifacts.length || artifacts.some(artifact => !ports.has(applicationRuntimeArtifactId(artifact)))) {
    throw new Error('LOCAL_RUNTIME_WORKLOAD_ALLOCATION_INCOMPLETE');
  }
  // Reuse exact consumer/facet/alias membership, conflicting-slot checks and per-workload access.
  const connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts });
  const runtimeSecretReaderConsumers = new Set(graph.nodes.flatMap(node => node.kind !== 'runtimeSecret' ? [] :
    node.readers.flatMap(reader => plan.implementations
      .filter(implementation => implementation.privateRuntime?.implementation === reader.implementation)
      .map(implementation => applicationPrivatePostgresConnectionIdentity(implementation.id, applicationRuntimeSecretConnectionAlias(node.name)).consumerNodeId))));
  const nodes: ApplicationExternalProviderDeploymentNode[] = [];
  const edges: ApplicationDeploymentEdge[] = [];
  const processes: ApplicationCompiledLocalRuntimeWorkloads['processes'][number][] = [];
  const eventLogs: NonNullable<ApplicationLocalRuntimeWorkloadContract['eventLogs']>[number][] = [];
  const objectStores: NonNullable<ApplicationLocalRuntimeWorkloadContract['objectStores']>[number][] = [];
  const workflows: NonNullable<ApplicationLocalRuntimeWorkloadContract['workflows']>[number][] = [];
  // Owned Local Ory stacks, and the MCP resources this application serves on
  // Local (an MCP listener's OAuth resource is its own loopback address).
  const identityStacks = requirements.contributions.filter(value => applicationLocalOryProvisioned(value.implementation))
    .map(value => ({ implementationId: value.implementation.id,
      endpoints: applicationLocalOryEndpoints(applicationLocalOryAllocationFromContribution(value.implementation, value.contribution)) }));
  const mcpResources = artifacts.filter(artifact => artifact.role === 'mcp').map(artifact => {
    const server = graph.nodes.find(node => node.id === artifact.nodeId);
    const port = ports.get(applicationRuntimeArtifactId(artifact));
    if (server?.kind !== 'mcpServer' || port === undefined) throw new Error(`LOCAL_RUNTIME_WORKLOAD_EXECUTABLE_UNRESOLVED: ${applicationRuntimeArtifactId(artifact)}`);
    return `http://127.0.0.1:${port}${server.path}`;
  }).sort();
  const rivetEngines: NonNullable<ApplicationLocalRuntimeWorkloadContract['rivetEngines']>[number][] = [];
  // An application-owned Rivet engine replaces local actor state for every
  // workload that hosts or calls actors; there is no fallback between them.
  const rivetSelections = requirements.contributions.filter(value => value.implementation.identity.provider.package === '@archimancy/archimancy'
    && value.implementation.identity.provider.export === 'ActorRuntime.rivet' && value.implementation.lifecycle === 'application');
  if (rivetSelections.length > 1) throw new Error('LOCAL_RUNTIME_RIVET_ENGINE_SLOT_CONFLICT');
  const rivetEngine = rivetSelections.map(selected => {
    const [volume, server, ready] = selected.contribution.nodes;
    const data = volume?.spec.configuration, container = server?.spec.configuration, readiness = ready?.spec.configuration;
    if (selected.contribution.nodes.length !== 3 || !ready || !object(data) || !object(container) || !object(readiness)
      || typeof data.name !== 'string' || typeof container.context !== 'string' || typeof container.name !== 'string'
      || typeof container.image !== 'string' || typeof container.port !== 'number' || typeof container.artifactDirectory !== 'string'
      || typeof readiness.namespace !== 'string' || typeof readiness.pool !== 'string') throw new Error('LOCAL_RUNTIME_RIVET_ENGINE_CONTRIBUTION_INVALID');
    const configuredPools = readiness.pools === undefined ? undefined
      : Array.isArray(readiness.pools) && readiness.pools.every((pool): pool is string => typeof pool === 'string') ? readiness.pools : null;
    if (configuredPools === null) throw new Error('LOCAL_RUNTIME_RIVET_ENGINE_CONTRIBUTION_INVALID');
    const additionalPools = configuredPools?.filter(pool => pool !== readiness.pool);
    const regenerated = applicationLocalRivetEngineContributor([{ implementationId: selected.implementation.id,
      configurationDigest: selected.implementation.identity.configurationDigest, context: container.context, image: container.image,
      containerName: container.name, volumeName: data.name, port: container.port, artifactDirectory: container.artifactDirectory,
      ...(additionalPools?.length ? { additionalPools } : {}) }])
      .contribute(selected.implementation, []);
    if (digestApplicationDeploymentValue(regenerated) !== digestApplicationDeploymentValue(selected.contribution)) throw new Error('LOCAL_RUNTIME_RIVET_ENGINE_CONTRIBUTION_INVALID');
    return { implementationId: selected.implementation.id, readinessNodeId: ready.id, artifactDirectory: container.artifactDirectory,
      endpoint: `http://127.0.0.1:${container.port}`, namespace: readiness.namespace, pool: readiness.pool,
      pools: configuredPools ?? [readiness.pool] };
  })[0];
  const consumers: NonNullable<ApplicationLocalRuntimeWorkloadContract['consumers']>[number][] = [];
  const graphDigest = digestApplicationDeploymentValue(graph);
  const scope = { connectionDigest: digestApplicationDeploymentValue({ provider: 'alchemy/Local', executable, cwd }) };
  const migrations: ApplicationLocalRuntimeMigration[] = [];
  for (const entry of input.migrations ?? []) {
    const migration = entry.postgresMigration;
    const implementation = plan.implementations.find(value => value.id === migration?.databaseAuthority.implementationId);
    const ids = [...(entry.databaseConsumerNodeIds ?? [])].sort();
    const models = graph.nodes.filter(node => node.kind === 'model' && node.runtime?.nativeRelational
      && migration !== undefined && sameApplicationTransactionalDatabase(graph, node.database.nodeId, migration.databaseAuthority.providerNodeId)
      && (node.runtime.authorityName ?? node.runtime.database) === migration.databaseAuthority.authorityName);
    if (!migration || (migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha5'
      && migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha6')
      || entry.artifactType !== 'migration' || entry.sourceDescriptor.format !== 'drizzlePostgresV7'
      || migration.application !== graph.metadata.name || !implementation
      || implementation.identity.provider.export !== 'Database.postgres.local'
      || implementation.identity.configurationDigest !== migration.databaseAuthority.configurationDigest
      || implementation.runtimeAdapter !== migration.databaseAuthority.runtimeAdapter
      || entry.postgresMigrationDigest !== digestApplicationDeploymentValue(migration)
      || entry.sourceDigest !== entry.postgresMigrationDigest
      || validateApplicationPostgresMigrationArtifact(migration).length
      || JSON.stringify(ids) !== JSON.stringify(models.map(model => model.id).sort())
      || ids.length === 0 || (entry.credentialProjections?.length ?? 0) !== 0
      || migrations.some(value => value.implementationId === implementation.id)) {
      throw new Error('LOCAL_RUNTIME_MIGRATION_AUTHORITY_INVALID');
    }
    const selected = requirements.contributions.find(value => value.implementation.id === implementation.id);
    if (!selected) throw new Error('LOCAL_RUNTIME_MIGRATION_PROVIDER_UNRESOLVED');
    const dependencyNodeIds = selected.contribution.nodes.filter(node => node.lifecycle.ownership !== 'external').map(node => node.id).sort();
    const nodeId = `migration:${entry.id}`;
    const artifact: ApplicationLocalRuntimeMigration['artifact'] = { id: entry.id, spec: { artifactType: entry.artifactType, sourceDescriptor: structuredClone(entry.sourceDescriptor),
      postgresMigration: structuredClone(migration), postgresMigrationDigest: entry.postgresMigrationDigest,
      databaseConsumerNodeIds: ids, executionNodeIds: [] } };
    const value = { nodeId, implementationId: implementation.id, artifact, dependencyNodeIds };
    migrations.push(value);
    nodes.push({ id: nodeId, kind: 'externalProvider', contractVersion: 1,
      source: { artifactPath: String(entry.sourceDescriptor.frameworkSqlPath) },
      provider: { interface: 'Migration', implementation: 'alchemy-local-postgres-migration', version: '1' },
      scope, capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue(value), inputs: {},
      outputs: [{ name: 'receiptId', type: 'string', sensitivity: 'public', persistence: 'state' }],
      lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' },
      spec: { resourceType: 'alchemy/Local/PostgresMigration', controller: 'alchemy/Local', configuration: value },
    });
    for (const from of dependencyNodeIds) edges.push({ from, to: nodeId, relationship: 'requiresReady' });
  }
  for (const artifact of artifacts) {
    const id = applicationRuntimeArtifactId(artifact), nodeId = `runtime:${id}`, port = ports.get(id);
    const host = graph.nodes.find(candidate => candidate.id === artifact.nodeId
      && candidate.kind === 'provider' && candidate.interface === 'ApplicationHost');
    if (artifact.role === 'operator' || !artifact.readiness || !isAbsolute(artifact.source) || port === undefined) {
      throw new Error(`LOCAL_RUNTIME_WORKLOAD_EXECUTABLE_UNRESOLVED: ${id}`);
    }
    if (artifact.privateConfigurationDelivery !== undefined && (!host || artifact.role !== 'http'
      || artifact.privateConfigurationDelivery !== 'environment')) throw new Error('LOCAL_APPLICATION_HOST_PRIVATE_CONFIGURATION_DELIVERY_INVALID');
    const databaseConnections = connections.filter(connection => connection.workloadIdentity === nodeId);
    const databaseProviders = new Set(databaseConnections.flatMap(connection => connection.consumers
      .flatMap(consumer => consumer.connection.aliasPath)));
    const executionNodes = [artifact.nodeId, ...(artifact.executionNodeIds ?? [])];
    const semanticIds = new Set(executionNodes);
    for (const semanticId of semanticIds) {
      for (const dependency of applicationWorkloadDependencyNodeIds(graph.nodes.find(value => value.id === semanticId))) semanticIds.add(dependency);
    }

    const providerReferences = [...semanticIds].flatMap(id =>
      applicationWorkloadProviderNodeIds(graph.nodes.find(node => node.id === id), graph));
    const schedulers = new Map<string, { readonly engineProviderId: string; readonly engineImplementationId: string }>();
    for (const providerId of new Set(providerReferences)) {
      const provider = graph.nodes.find(value => value.id === providerId);
      if (provider?.kind !== 'provider' || provider.interface !== 'Scheduler') continue;
      const binding = provider.config?.assemblyBinding;
      const implementationId = binding && typeof binding === 'object' && !Array.isArray(binding) ? Reflect.get(binding, 'implementationId') : undefined;
      const implementation = plan.implementations.find(value => value.id === implementationId);
      const dependency = implementation && applicationLocalHatchetSchedulerDependency(implementation, plan);
      if (!dependency) continue;
      const engines = graph.nodes.filter(value => value.kind === 'provider' && value.interface === 'WorkflowEngine'
        && !value.config?.qualification && value.config?.assemblyBinding && typeof value.config.assemblyBinding === 'object'
        && Reflect.get(value.config.assemblyBinding, 'implementationId') === dependency.dependency);
      const engine = engines[0];
      if (engines.length !== 1 || !engine) throw new Error('LOCAL_HATCHET_SCHEDULER_ENGINE_UNRESOLVED');
      schedulers.set(providerId, { engineProviderId: engine.id, engineImplementationId: dependency.dependency });
      providerReferences.push(engine.id);
    }
    const eventProviders = new Set<string>();
    for (const providerId of new Set(providerReferences)) {
      const provider = graph.nodes.find(value => value.id === providerId);
      if (provider?.kind !== 'provider' || provider.interface !== 'EventLog') continue;
      const binding = provider.config?.assemblyBinding;
      const implementationId = binding && typeof binding === 'object' && !Array.isArray(binding)
        ? Reflect.get(binding, 'implementationId') : undefined;
      const selected = requirements.contributions.find(value => value.implementation.id === implementationId);
      if (!selected || selected.implementation.identity.provider.package !== '@archimancy/archimancy'
        || selected.implementation.identity.provider.export !== 'EventLog.jetStream'
        || selected.implementation.identity.provider.version !== '0.1.0') continue;
      const backing = selectedFixedCapacityBacking(selected.contribution, selected.implementation.id);
      const [volume, server, stream] = selected.contribution.nodes.slice(backing ? 2 : 0);
      const data = volume?.spec.configuration, container = server?.spec.configuration;
      if (selected.contribution.nodes.length !== (backing ? 5 : 3) || !object(data) || !object(container)
        || typeof data.name !== 'string' || typeof container.context !== 'string'
        || typeof container.image !== 'string' || typeof container.name !== 'string' || typeof container.port !== 'number') {
        throw new Error('LOCAL_RUNTIME_EVENT_LOG_CONTRIBUTION_INVALID');
      }
      const regenerated = applicationLocalJetStreamContributor([{
        implementationId: selected.implementation.id, configurationDigest: selected.implementation.identity.configurationDigest,
        context: container.context, image: container.image, port: container.port,
        containerName: container.name, volumeName: data.name,
        ...(backing ? { fixedCapacityBacking: backing } : {}),
      }]).contribute(selected.implementation, []);
      if (digestApplicationDeploymentValue(regenerated) !== digestApplicationDeploymentValue(selected.contribution)) {
        throw new Error('LOCAL_RUNTIME_EVENT_LOG_CONTRIBUTION_INVALID');
      }
      const config = stream?.spec.configuration;
      if (!stream || !object(config) || !Array.isArray(config.servers)
        || !config.servers.every(value => typeof value === 'string')
        || typeof config.stream !== 'string' || typeof config.subjectPrefix !== 'string') {
        throw new Error('LOCAL_RUNTIME_EVENT_LOG_CONTRIBUTION_INVALID');
      }
      eventProviders.add(providerId);
      eventLogs.push({ workloadIdentity: nodeId, implementationId: selected.implementation.id,
        readinessNodeId: stream.id, servers: config.servers, stream: config.stream, subjectPrefix: config.subjectPrefix });
    }
    if (eventProviders.size > 1) throw new Error('LOCAL_RUNTIME_EVENT_LOG_SLOT_CONFLICT');
    const workflowProviders = new Set<string>();
    for (const providerId of new Set(providerReferences)) {
      const provider = graph.nodes.find(value => value.id === providerId);
      if (provider?.kind !== 'provider' || provider.interface !== 'WorkflowEngine') continue;
      const binding = provider.config?.assemblyBinding;
      const implementationId = binding && typeof binding === 'object' && !Array.isArray(binding) ? Reflect.get(binding, 'implementationId') : undefined;
      const selected = requirements.contributions.find(value => value.implementation.id === implementationId);
      if (!selected || selected.implementation.identity.provider.export !== 'WorkflowEngine.hatchet' || selected.implementation.lifecycle !== 'application') continue;
      const allocation = applicationLocalHatchetAllocationFromContribution(selected.implementation, selected.contribution);
      const ready = selected.contribution.nodes.at(-1);
      if (!ready) throw new Error('LOCAL_RUNTIME_WORKFLOW_CONTRIBUTION_INVALID');
      workflowProviders.add(providerId);
      // Local caller metadata proves this process delegates to the generated
      // gateway; it must not receive the engine's bearer credential.
      const callerOnly = schedulers.size === 0 && artifact.role !== 'workflow' && artifacts.some(worker => worker.workflowGateway?.callers.some(caller => executionNodes.includes(caller.nodeId)));
      if (!callerOnly && !workflows.some(value => value.workloadIdentity === nodeId && value.implementationId === selected.implementation.id)) {
        workflows.push({ workloadIdentity: nodeId, implementationId: selected.implementation.id,
          readinessNodeId: ready.id, artifactDirectory: allocation.artifactDirectory });
      }
    }
    if (new Set(workflows.filter(value => value.workloadIdentity === nodeId).map(value => value.implementationId)).size > 1) throw new Error('LOCAL_RUNTIME_WORKFLOW_SLOT_CONFLICT');
    const configuration: { implementationId: string; environmentName: string; value: string; delivery?: 'privateFile'; valueType?: 'string' | 'url' | 'integer' | 'boolean' }[] = [];
    const reachedPrivateConfiguration = new Set<string>();
    const reachedPrivateCredentials = new Set<string>();
    const supportedPrivate = (implementationId: string, visiting = new Set<string>()): boolean => {
      if (visiting.has(implementationId)) return false;
      const implementation = plan.implementations.find(candidate => candidate.id === implementationId);
      const runtime = implementation?.privateRuntime;
      const callbackRuntime = implementation && applicationExternalIdentityCallbackRuntime(implementation, plan);
      if (implementation && callbackRuntime) {
        const edges = plan.dependencies.filter(edge => edge.consumer === implementation.id);
        if (!edges.every(edge => databaseConnections.some(connection => connection.implementationId === edge.dependency))) return false;
        const declared = applicationExternalRuntimeEnvironment(implementation);
        const values = externalConfiguration.get(implementation.id);
        if (declared?.length && !values) return false;
        for (const value of values ?? []) if (!configuration.some(entry => entry.implementationId === implementation.id
          && entry.environmentName === value.name)) {
          configuration.push({ implementationId: implementation.id, environmentName: value.name, value: value.value });
        }
        return true;
      }
      if (!implementation || implementation.lifecycle !== 'external' || implementation.deploymentContributor
        || implementation.callableRuntime !== undefined || !runtime
        || (runtime.credentials.length > 0 && !privateCredentials.has(implementationId))
        || ((runtime.configuration?.length ?? 0) > 0 && !privateConfiguration.has(implementationId))) return false;
      const next = new Set([...visiting, implementationId]);
      const supported = runtime.postgres.every(dependency => databaseConnections.some(connection => connection.consumers.some(consumer =>
        consumer.connection.consumerNodeId === applicationPrivatePostgresConnectionIdentity(implementationId, dependency.alias).consumerNodeId)))
        && (runtime.providers ?? []).every(dependency => {
          const edge = plan.dependencies.find(edge => edge.consumer === implementationId && edge.visibility === 'private' && edge.slot === dependency.slot);
          return Boolean(edge && supportedPrivate(edge.dependency, next));
        });
      const edgesProved = plan.dependencies.filter(edge => edge.consumer === implementationId).every(edge => {
        if (edge.visibility === 'private' && (runtime.providers ?? []).some(provider => provider.slot === edge.slot)) return true;
        const dependency = plan.implementations.find(candidate => candidate.id === edge.dependency);
        return edge.visibility === 'explicitly-provided' && edge.requirement.interface === 'TransactionalDatabase@v1alpha1'
          && dependency?.identity.capability.interface === 'TransactionalDatabase@v1alpha1'
          && edge.operations.every(operation => operation === 'database.read' || operation === 'database.write')
          && databaseConnections.some(connection => connection.implementationId === edge.dependency);
      });
      if (supported && edgesProved && (runtime.configuration?.length ?? 0) > 0) reachedPrivateConfiguration.add(implementationId);
      if (supported && edgesProved && runtime.credentials.length > 0) reachedPrivateCredentials.add(implementationId);
      return supported && edgesProved;
    };
    const objectProviders = new Set<string>();
    for (const providerId of new Set(providerReferences)) {
      const provider = graph.nodes.find(value => value.id === providerId);
      if (provider?.kind !== 'provider' || provider.interface !== 'ObjectStorage') continue;
      const binding = provider.config?.assemblyBinding;
      const implementationId = object(binding) ? binding.implementationId : undefined;
      const selected = requirements.contributions.find(value => value.implementation.id === implementationId);
      if (!selected || selected.implementation.identity.provider.package !== '@archimancy/archimancy'
        || selected.implementation.identity.provider.export !== 'ObjectStorage.s3' || selected.implementation.lifecycle !== 'application') continue;
      const backing = selectedFixedCapacityBacking(selected.contribution, selected.implementation.id);
      const [volume, server, ready] = selected.contribution.nodes.slice(backing ? 2 : 0);
      const data = volume?.spec.configuration, container = server?.spec.configuration;
      if (selected.contribution.nodes.length !== (backing ? 5 : 3) || !ready || !object(data) || !object(container)
        || typeof data.name !== 'string' || typeof container.context !== 'string' || typeof container.name !== 'string'
        || typeof container.image !== 'string' || typeof container.port !== 'number' || typeof container.artifactDirectory !== 'string'
        || typeof container.bucket !== 'string' || typeof container.region !== 'string') throw new Error('LOCAL_RUNTIME_OBJECT_STORAGE_CONTRIBUTION_INVALID');
      const regenerated = applicationLocalObjectStorageContributor([{ implementationId: selected.implementation.id,
        configurationDigest: selected.implementation.identity.configurationDigest, context: container.context, image: container.image,
        containerName: container.name, volumeName: data.name, port: container.port, artifactDirectory: container.artifactDirectory,
        ...(backing ? { fixedCapacityBacking: backing } : {}) }]).contribute(selected.implementation, []);
      if (digestApplicationDeploymentValue(regenerated) !== digestApplicationDeploymentValue(selected.contribution)) throw new Error('LOCAL_RUNTIME_OBJECT_STORAGE_CONTRIBUTION_INVALID');
      objectProviders.add(providerId);
      if (!objectStores.some(value => value.workloadIdentity === nodeId && value.implementationId === selected.implementation.id)) {
        objectStores.push({ workloadIdentity: nodeId, implementationId: selected.implementation.id, readinessNodeId: ready.id, artifactDirectory: container.artifactDirectory });
        const settings: Readonly<Record<string, string>> = { BUCKET: container.bucket, REGION: container.region,
          ENDPOINT: `http://127.0.0.1:${container.port}`, FORCE_PATH_STYLE: 'true',
          ...(typeof container.prefix === 'string' ? { PREFIX: container.prefix } : {}) };
        for (const prefix of ['ARCHIMANCY_OBJECT_STORAGE', 'ARCHIMANCY_TASK_OBJECT', 'ARCHIMANCY_REBUILD_OBJECT']) {
          for (const [field, value] of Object.entries(settings)) {
            configuration.push({ implementationId: selected.implementation.id, environmentName: `${prefix}_${field}`, value });
          }
        }
        configuration.push({ implementationId: selected.implementation.id, environmentName: 'ARCHIMANCY_OBJECT_STORAGE_ENABLED', value: 'true' });
        // Rebuild storage follows the active provider, not an unrelated task store's switch.
        configuration.push({ implementationId: selected.implementation.id, environmentName: 'ARCHIMANCY_REBUILD_OBJECT_ENABLED', value: 'true' });
      }
      // A transport may be shared by provider aliases; each reached logical store
      // still owns its independent task switch, including an explicit false.
      const stores = graph.nodes.filter(value => semanticIds.has(value.id) && value.kind === 'objectStore' && value.provider.nodeId === providerId);
      for (const store of stores) {
        if (store.kind !== 'objectStore' || (store.enabled !== undefined && typeof store.enabled !== 'boolean')) throw new Error('LOCAL_RUNTIME_OBJECT_STORAGE_ENABLED_UNRESOLVED');
        const environmentName = workflowObjectEnabledEnvironment(store.id);
        if (!configuration.some(value => value.environmentName === environmentName)) configuration.push({ implementationId: selected.implementation.id,
          environmentName, value: store.enabled === false ? 'false' : 'true' });
      }
    }
    for (const workflow of workflows.filter(value => value.workloadIdentity === nodeId)) {
      const selected = requirements.contributions.find(value => value.implementation.id === workflow.implementationId);
      if (!selected) throw new Error('LOCAL_RUNTIME_WORKFLOW_CONTRIBUTION_INVALID');
      const allocation = applicationLocalHatchetAllocationFromContribution(selected.implementation, selected.contribution);
      for (const [environmentName, value] of [
        ['HATCHET_CLIENT_HOST_PORT', `127.0.0.1:${allocation.grpcPort}`],
        ['HATCHET_CLIENT_API_URL', `http://127.0.0.1:${allocation.apiPort}`],
        ['HATCHET_CLIENT_TLS_STRATEGY', 'none'], ['ARCHIMANCY_WORKFLOW_TOKEN_FILE', `${allocation.artifactDirectory}/worker-token`],
      // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
      ]) configuration.push({ implementationId: workflow.implementationId, environmentName: environmentName!, value: value! });
    }
    if (new Set(objectStores.filter(value => value.workloadIdentity === nodeId).map(value => value.implementationId)).size > 1) throw new Error('LOCAL_RUNTIME_OBJECT_STORAGE_SLOT_CONFLICT');
    // A workload that reaches an owned identity provider gets its Kratos (and
    // Hydra) endpoints and the MCP resources consent may grant; an MCP server
    // reaches Hydra to introspect its bearer tokens.
    const identityProviders = new Set<string>();
    const identityReadiness: string[] = [];
    for (const providerId of new Set(providerReferences)) {
      const provider = graph.nodes.find(value => value.id === providerId);
      const binding = provider?.kind === 'provider' && provider.interface === 'IdentityProvider' ? provider.config?.assemblyBinding : undefined;
      const implementationId = object(binding) ? binding.implementationId : undefined;
      const stack = identityStacks.find(value => value.implementationId === implementationId);
      if (!stack) continue;
      identityProviders.add(providerId);
      for (const [environmentName, value] of [
        ['ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', stack.endpoints.kratosPublicUrl], ['ARCHIMANCY_ORY_KRATOS_ADMIN_URL', stack.endpoints.kratosAdminUrl],
        ['ARCHIMANCY_ORY_KRATOS_ISSUER', stack.endpoints.kratosPublicUrl],
        ['ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', stack.endpoints.hydraPublicUrl], ['ARCHIMANCY_ORY_HYDRA_ADMIN_URL', stack.endpoints.hydraAdminUrl],
        ['ARCHIMANCY_ORY_HYDRA_RESOURCES', stack.endpoints.hydraPublicUrl && mcpResources.length ? mcpResources.join(',') : undefined],
      ] as const) if (value !== undefined) configuration.push({ implementationId: stack.implementationId, environmentName, value });
      identityReadiness.push(`${stack.implementationId}.ready`);
    }
    if (artifact.role === 'mcp') {
      const server = graph.nodes.find(node => node.id === artifact.nodeId);
      const browser = server?.kind === 'mcpServer' ? server.access?.localBrowser : undefined;
      const selected = browser && !browser.external ? graph.nodes.find(node => node.kind === 'provider'
        && node.interface === 'IdentityProvider' && !node.config?.qualification) : undefined;
      const binding = selected?.kind === 'provider' ? selected.config?.assemblyBinding : undefined;
      const candidates = browser
        ? identityStacks.filter(stack => object(binding) && binding.implementationId === stack.implementationId)
        : identityStacks;
      if (browser && !browser.external && (candidates.length !== 1 || !candidates[0]?.endpoints.hydraPublicUrl
        || !candidates[0].endpoints.hydraAdminUrl)) {
        throw new Error('LOCAL_MCP_BROWSER_IDENTITY_ENDPOINTS_UNRESOLVED');
      }
      for (const stack of candidates) {
        if (!stack.endpoints.hydraPublicUrl || !stack.endpoints.hydraAdminUrl || identityReadiness.includes(`${stack.implementationId}.ready`)) continue;
        configuration.push({ implementationId: stack.implementationId, environmentName: 'ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', value: stack.endpoints.hydraPublicUrl },
          { implementationId: stack.implementationId, environmentName: 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL', value: stack.endpoints.hydraAdminUrl });
        if (browser) configuration.push({ implementationId: stack.implementationId,
          environmentName: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: stack.endpoints.kratosPublicUrl });
        identityReadiness.push(`${stack.implementationId}.ready`);
      }
    }

    const actorWorkload = graph.nodes.some(node => node.kind === 'actor') && (artifact.role === 'http' || artifact.role === 'reactive'
      && graph.nodes.some(node => node.id === artifact.nodeId && node.kind === 'gateway'));
    const rivetProviders = new Set<string>();
    const rivetEventProviders = new Set<string>();
    const rivetWorkflowProviders = new Set<string>();
    if (rivetEngine) {
      for (const providerId of new Set(providerReferences)) {
        const provider = graph.nodes.find(value => value.id === providerId);
        if (provider?.kind !== 'provider') continue;
        const binding = provider.config?.assemblyBinding;
        if (provider.interface === 'ActorRuntime' && object(binding) && binding.implementationId === rivetEngine.implementationId) rivetProviders.add(providerId);
        // EventLog.rivet runs its streams on the owned engine, in their own node pool.
        const events = provider.interface === 'EventLog' && object(binding)
          ? plan.implementations.find(value => value.id === binding.implementationId) : undefined;
        if (events && events.identity.provider.package === '@archimancy/archimancy' && events.identity.provider.export === 'EventLog.rivet') {
          const edges = plan.dependencies.filter(edge => edge.consumer === events.id);
          const settings = events.configuration;
          if (edges.length !== 1 || edges[0]?.slot !== 'actor-runtime' || edges[0].dependency !== rivetEngine.implementationId
            || events.lifecycle !== 'application' || events.runtimeAdapter !== '@archimancy/runtime-rivet/event-log'
            || !object(settings) || settings.kind !== 'rivet-event-log' || typeof settings.stream !== 'string'
            || typeof settings.pool !== 'string' || settings.pool === rivetEngine.pool
            || !rivetEngine.pools.includes(settings.pool)) {
            throw new Error('LOCAL_RUNTIME_RIVET_EVENT_LOG_ENGINE_UNRESOLVED');
          }
          rivetEventProviders.add(providerId);
          for (const [environmentName, value] of [['ARCHIMANCY_EVENT_TRANSPORT', 'rivet'], ['ARCHIMANCY_RIVET_STREAM', settings.stream],
            ['ARCHIMANCY_RIVET_EVENT_POOL', settings.pool]] as const) configuration.push({ implementationId: events.id, environmentName, value });
        }
        // WorkflowEngine.rivet runs durable workflow actors on the owned engine, in their own node pool.
        const workflowsImpl = provider.interface === 'WorkflowEngine' && object(binding)
          ? plan.implementations.find(value => value.id === binding.implementationId) : undefined;
        if (workflowsImpl && workflowsImpl.identity.provider.package === '@archimancy/archimancy' && workflowsImpl.identity.provider.export === 'WorkflowEngine.rivet') {
          const edges = plan.dependencies.filter(edge => edge.consumer === workflowsImpl.id);
          const settings = workflowsImpl.configuration;
          if (edges.length !== 1 || edges[0]?.slot !== 'actor-runtime' || edges[0].dependency !== rivetEngine.implementationId
            || workflowsImpl.lifecycle !== 'application' || workflowsImpl.runtimeAdapter !== '@archimancy/runtime-rivet/workflow-runtime'
            || !object(settings) || settings.kind !== 'rivet-workflows'
            || typeof settings.pool !== 'string' || settings.pool === rivetEngine.pool
            || !rivetEngine.pools.includes(settings.pool)) {
            throw new Error('LOCAL_RUNTIME_RIVET_WORKFLOW_ENGINE_UNRESOLVED');
          }
          rivetWorkflowProviders.add(providerId);
          configuration.push(
            { implementationId: workflowsImpl.id, environmentName: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
            { implementationId: workflowsImpl.id, environmentName: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: settings.pool },
          );
          if (typeof settings.namespace === 'string' && settings.namespace.length > 0) {
            configuration.push({ implementationId: workflowsImpl.id, environmentName: 'ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE', value: settings.namespace });
          }
          if (settings.completedRunRetentionMs !== undefined) {
            if (
              settings.completedRunRetentionMs !== false
              && (typeof settings.completedRunRetentionMs !== 'number'
                || !Number.isSafeInteger(settings.completedRunRetentionMs)
                || settings.completedRunRetentionMs < 1)
            ) {
              throw new Error('LOCAL_RUNTIME_RIVET_WORKFLOW_ENGINE_INVALID_RETENTION');
            }
            configuration.push({
              implementationId: workflowsImpl.id,
              environmentName: 'ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS',
              value: String(settings.completedRunRetentionMs),
            });
          }
          if (settings.destroyExpiredIdempotencyActors !== undefined) {
            if (typeof settings.destroyExpiredIdempotencyActors !== 'boolean') {
              throw new Error('LOCAL_RUNTIME_RIVET_WORKFLOW_ENGINE_INVALID_IDEMPOTENCY_DESTROY');
            }
            configuration.push({
              implementationId: workflowsImpl.id,
              environmentName: 'ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS',
              value: String(settings.destroyExpiredIdempotencyActors),
            });
          }
        }
      }
      if (rivetEventProviders.size > 1) throw new Error('LOCAL_RUNTIME_EVENT_LOG_SLOT_CONFLICT');
      if (rivetEventProviders.size && eventProviders.size) throw new Error('LOCAL_RUNTIME_EVENT_LOG_SLOT_CONFLICT');
      if (rivetWorkflowProviders.size > 1) throw new Error('LOCAL_RUNTIME_WORKFLOW_SLOT_CONFLICT');
      if (rivetWorkflowProviders.size && workflowProviders.size) throw new Error('LOCAL_RUNTIME_WORKFLOW_SLOT_CONFLICT');
      if (actorWorkload || rivetProviders.size || rivetEventProviders.size || rivetWorkflowProviders.size) {
        rivetEngines.push({ workloadIdentity: nodeId, implementationId: rivetEngine.implementationId,
          readinessNodeId: rivetEngine.readinessNodeId, artifactDirectory: rivetEngine.artifactDirectory });
        for (const [environmentName, value] of [['ARCHIMANCY_RIVET_ENDPOINT', rivetEngine.endpoint],
          ['ARCHIMANCY_RIVET_NAMESPACE', rivetEngine.namespace], ['ARCHIMANCY_RIVET_POOL', rivetEngine.pool]] as const) {
          configuration.push({ implementationId: rivetEngine.implementationId, environmentName, value });
        }
      }
    }
    const rivetWorkload = rivetEngines.some(value => value.workloadIdentity === nodeId);
    let awsStsIdentity = false;

    const unloweredProviderDiagnostics = new Map<string, { readonly reason: string; readonly fix: string }>();
    const recordUnloweredProvider = (providerId: string, reason: string, fix: string): true => {
      unloweredProviderDiagnostics.set(providerId, { reason, fix });
      return true;
    };
    const unloweredProviders = [...new Set(providerReferences)].filter(id => {
      if (databaseProviders.has(id) || eventProviders.has(id) || objectProviders.has(id) || workflowProviders.has(id) || rivetProviders.has(id)
        || rivetEventProviders.has(id) || rivetWorkflowProviders.has(id)) return false;
      // An owned identity stack is lowered above; its callbacks still need their database connections.
      if (identityProviders.has(id) && supportedPrivate(identityStacks.find(stack => {
        const node = graph.nodes.find(value => value.id === id);
        const binding = node?.kind === 'provider' ? node.config?.assemblyBinding : undefined;
        return object(binding) && binding.implementationId === stack.implementationId;
      })?.implementationId ?? '')) return false;
      const scheduler = schedulers.get(id);
      if (scheduler && workflowProviders.has(scheduler.engineProviderId)
        && workflows.some(value => value.workloadIdentity === nodeId && value.implementationId === scheduler.engineImplementationId)) return false;
      const node = graph.nodes.find(node => node.id === id);
      const providerInterface = node?.kind === 'provider' ? node.interface : 'Provider';
      const binding = node?.kind === 'provider' && node.config?.assemblyBinding;
      const implementationId = binding && typeof binding === 'object' && !Array.isArray(binding)
        ? Reflect.get(binding, 'implementationId') : undefined;
      if (typeof implementationId !== 'string') {
        return recordUnloweredProvider(
          id,
          `${id} (${providerInterface}) has no selected implementation binding`,
          `Bind ${providerInterface} in this profile with profile.provide(${providerInterface}, <localProvider>).`,
        );
      }
      const implementation = plan.implementations.find(candidate => candidate.id === implementationId);
      // An external (provision: false) Envoy AI Gateway provider needs no local container
      // or runtimeEnvironment; its resolved routes and optional AWS STS federation settings
      // are compiled directly into the consuming workload's nativeAI providerConfig.
      if (isExternalRuntimeOnlyAIProvider(node, implementation, plan.dependencies)) {
        if (externalAIProviderUsesAwsSts(node)) awsStsIdentity = true;
        return false;
      }
      // An existing external service reached through its declared, issuer-resolved
      // non-secret environment. Any implementation dependency (for example the
      // provider's database) must already be a selected connection of this workload.
      const external = implementation && externalConfiguration.get(implementation.id);
      if (implementation && external) {
        // Projecting public settings does not satisfy an independently declared
        // private runtime. Preserve its credential/configuration refusal and
        // exact private database/provider connection proof before accepting it.
        if (implementation.privateRuntime && !supportedPrivate(implementation.id)) {
          return recordUnloweredProvider(
            id,
            `${id} (${providerInterface}, implementation=${implementation.id}) declares a private runtime whose credentials, configuration, or dependencies are not satisfied`,
            `Supply the declared private credentials, configuration, and required dependency bindings for ${implementation.id} in the local profile.`,
          );
        }
        const missingExternalDeps = !implementation.privateRuntime
          ? plan.dependencies
              .filter(edge => edge.consumer === implementation.id)
              .filter(edge => !databaseConnections.some(connection => connection.implementationId === edge.dependency))
              .map(edge => edge.dependency)
          : [];
        if (missingExternalDeps.length > 0) {
          return recordUnloweredProvider(
            id,
            `${id} (${providerInterface}, implementation=${implementation.id}) depends on database implementation(s) [${missingExternalDeps.join(', ')}] not connected to workload ${artifact.nodeId}`,
            `Bind and connect the missing database dependency (${missingExternalDeps.join(', ')}) for ${implementation.id} in the local profile.`,
          );
        }
        for (const value of external) if (!configuration.some(entry => entry.implementationId === implementation.id
          && entry.environmentName === value.name)) {
          configuration.push({ implementationId: implementation.id, environmentName: value.name, value: value.value });
        }
        return false;
      }
      // Constructed in this workload from the authored module under the issued
      // profile; it needs no resource. A database-dependent member
      // is constructed over this workload's existing selected connection to the
      // exact dependency implementation; no extra slot, Secret or URL is
      // synthesized for it. The literal environment its callable runtime binding
      // declares is projected here, exactly, under the same conflict checks.
      const privatePostgresConnections = databaseConnections.flatMap(connection => connection.consumers
        .filter(consumer => consumer.connection.implementationId === connection.implementationId)
        .map(consumer => consumer.connection));
      const edges = implementation && applicationInProcessImplementationDependencies(implementation, plan.dependencies, privatePostgresConnections);
      if (implementation && edges?.every(edge => databaseConnections.some(connection => connection.implementationId === edge.dependency))) {
        const callable = applicationCallableRuntimeEnvironment(implementation);
        if (callable && !callable.supported) {
          return recordUnloweredProvider(
            id,
            `${id} (${providerInterface}, implementation=${implementation.id}) declares a callable runtime environment that is not supported for local in-process lowering`,
            `Declare only supported literal environment bindings on ${implementation.id}'s callable runtime definition.`,
          );
        }
        // Declared credentials reach only a workload that constructs the member, through its issued proof.
        if (implementation.privateRuntime?.credentials.length) {
          if (!privateCredentials.has(implementationId)) {
            const credentialNames = implementation.privateRuntime.credentials
              .map(credential => credential.source?.name ?? `${credential.alias} (${credential.secret.name}/${credential.key})`)
              .join(', ');
            return recordUnloweredProvider(
              id,
              `${id} (${providerInterface}, implementation=${implementation.id}) requires private credential(s) [${credentialNames}] not issued to this workload`,
              `Issue the required private credential(s) (${credentialNames}) for ${implementation.id} in the local credential profile.`,
            );
          }
          reachedPrivateCredentials.add(implementationId);
        }
        // Declared typed configuration reaches only a workload that constructs the member, through its issued proof.
        if (implementation.privateRuntime?.configuration?.length) {
          if (!privateConfiguration.has(implementationId)) {
            const configNames = implementation.privateRuntime.configuration
              .map(entry => entry.reference || entry.alias)
              .join(', ');
            return recordUnloweredProvider(
              id,
              `${id} (${providerInterface}, implementation=${implementation.id}) requires private configuration [${configNames}] not issued to this workload`,
              `Supply the required private configuration (${configNames}) for ${implementation.id} in the local profile.`,
            );
          }
          reachedPrivateConfiguration.add(implementationId);
        }
        for (const value of callable?.environment ?? []) if (!configuration.some(entry => entry.implementationId === implementation.id
          && entry.environmentName === value.name)) {
          configuration.push({ implementationId: implementation.id, environmentName: value.name, value: value.value });
        }
        return false;
      }
      if (!supportedPrivate(implementationId)) {
        return recordUnloweredProvider(
          id,
          `${id} (${providerInterface}, implementation=${implementationId}) has no local runtime projection contributor`,
          `Bind a local-capable ${providerInterface} implementation in your profile (for example profile.provide(${providerInterface}, <localProvider>)).`,
        );
      }
      return false;
    });
    if (unloweredProviders.length) {
      // Until the owning provider contributes its actual runtime projection,
      // do not silently claim a complete environment for AI/event/workflow/etc.
      const detail = unloweredProviders
        .map(providerId => unloweredProviderDiagnostics.get(providerId)?.reason ?? `${providerId} cannot be lowered`)
        .join('; ');
      const fixes = [...new Set(unloweredProviders
        .map(providerId => unloweredProviderDiagnostics.get(providerId)?.fix)
        .filter((fix): fix is string => Boolean(fix)))].join(' ');
      throw new Error(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${id}; providers=${unloweredProviders.join(',')}. Workload "${id}" (role=${artifact.role}, node=${artifact.nodeId}) cannot lower required provider(s): ${detail}. Invariant: every provider consumed by a local workload must have a complete local runtime projection, credentials, and configuration. Fix: ${fixes}`);
    }
    const dependencyNodeIds = [...new Set(databaseConnections.flatMap(connection => {
      const contribution = requirements.contributions.find(entry => entry.implementation.id === connection.implementationId);
      if (!contribution) throw new Error('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNRESOLVED');
      return contribution.contribution.nodes.filter(node => node.lifecycle.ownership !== 'external').map(node => node.id);
    }))].sort();
    for (const connection of eventLogs.filter(value => value.workloadIdentity === nodeId)) dependencyNodeIds.push(connection.readinessNodeId);
    for (const connection of objectStores.filter(value => value.workloadIdentity === nodeId)) dependencyNodeIds.push(connection.readinessNodeId);
    for (const connection of rivetEngines.filter(value => value.workloadIdentity === nodeId)) dependencyNodeIds.push(connection.readinessNodeId);
    for (const connection of workflows.filter(value => value.workloadIdentity === nodeId)) dependencyNodeIds.push(connection.readinessNodeId);
    dependencyNodeIds.push(...identityReadiness);
    if (artifact.eventConsumer && rivetEventProviders.has(artifact.eventConsumer.providerNodeId)) {
      // A Rivet stream keeps each durable cursor itself; the processor creates it on its first pull.
      if (validateApplicationEventConsumer(artifact.eventConsumer).length) throw new Error('LOCAL_RUNTIME_EVENT_CONSUMER_UNRESOLVED');
    } else if (artifact.eventConsumer) {
      const policy = artifact.eventConsumer;
      const selected = eventLogs.filter(value => value.workloadIdentity === nodeId);
      const processor = graph.nodes.find(value => value.id === artifact.nodeId && value.kind === 'processor');
      const maxAckPending = policy.maxAckPending === 'processorCapacity'
        ? processor?.kind === 'processor' ? processor.deployment.maxAckPending : undefined
        : policy.maxAckPending;
      if (validateApplicationEventConsumer(policy).length || selected.length !== 1 || !selected[0] || !eventProviders.has(policy.providerNodeId)
        || typeof maxAckPending !== 'number' || !Number.isSafeInteger(maxAckPending) || maxAckPending < 1 || maxAckPending > 65536) {
        throw new Error('LOCAL_RUNTIME_EVENT_CONSUMER_UNRESOLVED');
      }
      const connection = selected[0];
      const consumerNodeId = `consumer:${id}`;
      const consumer = { nodeId: consumerNodeId, workloadIdentity: nodeId,
        implementationId: connection.implementationId, streamNodeId: connection.readinessNodeId,
        servers: connection.servers, stream: connection.stream, name: policy.name,
        filterSubjects: policy.filterSuffixes.map(suffix => `${connection.subjectPrefix}.${suffix}`).sort(),
        ackWaitMs: policy.ackWaitMs, maxDeliver: policy.maxDeliver, maxAckPending,
        ownershipId: digestApplicationDeploymentValue({ implementationId: connection.implementationId,
          stream: connection.stream, name: policy.name, workloadIdentity: nodeId }) };
      if (consumers.some(value => value.implementationId === consumer.implementationId && value.name === consumer.name)) {
        throw new Error('LOCAL_RUNTIME_EVENT_CONSUMER_IDENTITY_COLLISION');
      }
      consumers.push(consumer);
      const streamNode = requirements.contributions.find(entry => entry.implementation.id === connection.implementationId)
        ?.contribution.nodes.find(node => node.id === connection.readinessNodeId);
      nodes.push({ id: consumerNodeId, kind: 'externalProvider', contractVersion: 1,
        source: { semanticNodeId: artifact.nodeId }, provider: { interface: 'EventLog', implementation: 'alchemy-jetstream-consumer', version: '1' },
        scope, capabilities: { strategies: ['direct'], alchemy: true },
        configurationDigest: digestApplicationDeploymentValue(consumer), inputs: {},
        outputs: [{ name: 'name', type: 'string', sensitivity: 'public', persistence: 'state' }],
        lifecycle: { ownership: 'application', deletion: streamNode?.lifecycle.deletion ?? 'delete', adoption: 'createOnly' },
        spec: { resourceType: 'alchemy/JetStream/Consumer', controller: 'alchemy', configuration: consumer } });
      edges.push({ from: connection.readinessNodeId, to: consumerNodeId, relationship: 'requiresReady' });
      dependencyNodeIds.push(consumerNodeId);
    }
    for (const migration of migrations) if (databaseConnections.some(connection => connection.implementationId === migration.implementationId)) {
      dependencyNodeIds.push(migration.nodeId);
    }
    for (const endpoint of artifact.runtimeEndpoints ?? []) {
      const receiver = artifacts.filter(candidate => candidate.nodeId === endpoint.nodeId);
      if (receiver.length !== 1 || !receiver[0]) throw new Error('LOCAL_RUNTIME_WORKLOAD_ENDPOINT_UNRESOLVED');
      const dependency = `runtime:${applicationRuntimeArtifactId(receiver[0])}`;
      // Invocation-only locations are still exact projected receivers, but do
      // not gate registration. The final Root readiness still awaits every process.
      if (dependency !== nodeId && endpoint.requiredAt !== 'invocation') dependencyNodeIds.push(dependency);
    }
    // Existing local actor/scheduler runtimes must not fall back to mutable
    // state relative to an immutable compiler generation. The enclosing API
    // supplies these exact slots from its original application/profile scope.
    const scheduleControl = artifact.role === 'reactive'
      && artifact.nodeId === applicationScheduleControlIdentity(graph.metadata.name).nodeId;
    const statefulGateway = artifact.role === 'http' || artifact.role === 'reactive'
      && graph.nodes.some(node => node.id === artifact.nodeId && node.kind === 'gateway');
    const lakehouseState = (artifact.role === 'lakehouse' || artifact.role === 'reactive' || artifact.role === 'processor' || artifact.role === 'http')
      && graph.nodes.some(node => node.kind === 'lakehousePublication'
        || (node.kind === 'provider' && (node.interface === 'LakehouseDataset' || node.interface === 'LakehouseQuery')));
    const credentialProofs = [...reachedPrivateCredentials].sort().map(implementationId => {
      const proof = privateCredentials.get(implementationId);
      if (!proof) throw new Error('LOCAL_PRIVATE_CREDENTIAL_PROOF_MISSING');
      return proof;
    });
    const environmentNames = [...new Set(['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT', 'ARCHIMANCY_PROFILE_VARIANT', 'ARCHIMANCY_DEPLOYMENT_TARGET',
      ...(statefulGateway && !rivetWorkload && graph.nodes.some(node => node.kind === 'actor') ? ['ARCHIMANCY_ACTOR_STATE_PATH'] : []),
      ...(rivetWorkload ? ['ARCHIMANCY_RIVET_TOKEN'] : []),
      ...((statefulGateway || scheduleControl) && graph.nodes.some(node => node.kind === 'schedule') ? ['ARCHIMANCY_SCHEDULE_STATE_PATH'] : []),
      ...(lakehouseState ? ['ARCHIMANCY_LAKEHOUSE_STATE_ROOT'] : []),
      // Only workloads that run a runtime secret reader get the key file
      // slot; writers seal with public keys and never see private material.
      ...(databaseConnections.some(connection => connection.consumers.some(consumer => runtimeSecretReaderConsumers.has(consumer.connection.consumerNodeId)))
        ? ['ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH'] : []),
      ...(credentialProofs.length ? [localPrivateCredentialBindingsEnvironment] : []),
      ...(host ? ['HOST'] : []),
      ...(eventProviders.size ? ['ARCHIMANCY_NATS_SERVERS', 'ARCHIMANCY_NATS_STREAM', 'ARCHIMANCY_NATS_SUBJECT_PREFIX'] : []),
      ...(objectProviders.size ? ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] : []),
      ...(awsStsIdentity ? localAwsStsEnvironmentNames : []),
      ...(workflows.some(value => value.workloadIdentity === nodeId) ? ['HATCHET_CLIENT_TOKEN'] : []),
      ...databaseConnections.map(applicationLocalConnectionEnvironmentName),
      ...(artifact.frameworkCredentials ?? []).map(credential => credential.environmentName),
      ...(artifact.runtimeEndpoints ?? []).map(endpoint => endpoint.environmentName),
    ])].sort();
    const privateReferenceTypes = new Map<string, string>();
    for (const implementationId of [...reachedPrivateConfiguration].sort()) {
      const proof = privateConfiguration.get(implementationId);
      if (!proof) throw new Error('LOCAL_PRIVATE_CONFIGURATION_PROOF_MISSING');
      for (const slot of proof.slots) {
        const priorType = privateReferenceTypes.get(slot.reference);
        if (priorType !== undefined && priorType !== slot.valueType) throw new Error('LOCAL_PRIVATE_CONFIGURATION_SLOT_CONFLICT');
        privateReferenceTypes.set(slot.reference, slot.valueType);
        if (!configuration.some(value => value.implementationId === implementationId && value.environmentName === slot.reference)) {
          // Only selected non-secret scalar proofs use this reader protocol.
          // SecretRefs retain their separate credential proof/membership route.
          const delivery: 'privateFile' | undefined = host && artifact.privateConfigurationDelivery === 'environment' ? undefined : 'privateFile';
          if (delivery === undefined && configuration.some(entry => entry.environmentName === slot.reference && entry.value !== slot.value)) {
            throw new Error('LOCAL_PRIVATE_CONFIGURATION_SLOT_CONFLICT: reference=' + slot.reference);
          }
          configuration.push({ implementationId, environmentName: slot.reference, value: slot.value,
            ...(delivery ? { delivery } : {}), valueType: slot.valueType });
        }
      }
    }
    // A projected name may repeat only with an identical value; it can never
    // take over a framework, database, event or endpoint slot.
    configuration.sort((left, right) => left.environmentName.localeCompare(right.environmentName)
      || left.implementationId.localeCompare(right.implementationId));
    for (const entry of configuration) {
      if (environmentNames.includes(entry.environmentName) || configuration.some(other =>
        other.environmentName === entry.environmentName && other.value !== entry.value)) {
        throw new Error(`LOCAL_RUNTIME_WORKLOAD_ENVIRONMENT_CONFLICT: ${id} ${entry.environmentName}`);
      }
    }
    environmentNames.push(...new Set(configuration.filter(entry => entry.delivery !== 'privateFile').map(entry => entry.environmentName)));
    environmentNames.sort();
    // A group member's reader is issued under its own scope, or as a variable the whole process shares.
    const requiredNames = [...(artifact.requiredNativeEnvironment?.environmentNames ?? []),
      ...(artifact.processGroupMembers ?? []).flatMap(member => (member.requiredNativeEnvironment?.environmentNames ?? [])
        .map(name => environmentNames.includes(name) ? name : applicationScopedEnvironmentName(member.scope, name)))];
    for (const required of requiredNames) {
      if (!environmentNames.includes(required)) {
        const workload = id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
        throw new Error(`LOCAL_RUNTIME_WORKLOAD_REQUIRED_ENVIRONMENT_UNISSUED: workload=${workload}; variable=${required}`);
      }
    }
    // Secrecy is declared per slot: connections, credentials and tokens. Every
    // configuration entry is a declared non-secret setting (endpoints, names,
    // pools, switches), so its value never enters the log redaction set.
    const sensitiveEnvironmentNames = [...new Set([
      ...(credentialProofs.length ? [localPrivateCredentialBindingsEnvironment] : []),
      ...databaseConnections.map(applicationLocalConnectionEnvironmentName),
      ...(objectProviders.size ? ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] : []),
      ...(workflows.some(value => value.workloadIdentity === nodeId) ? ['HATCHET_CLIENT_TOKEN'] : []),
      ...(rivetWorkload ? ['ARCHIMANCY_RIVET_TOKEN'] : []),
      ...(artifact.frameworkCredentials ?? []).map(credential => credential.environmentName),
    ])].sort();
    const selectedWorker = graph.nodes.find(value => value.id === artifact.nodeId && value.kind === 'workflowWorker');
    const shutdownTimeoutMs = selectedWorker?.kind === 'workflowWorker' ? selectedWorker.deployment.gracefulShutdownSeconds * 1000 + 3000 : undefined;
    if (shutdownTimeoutMs !== undefined && (!Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs > 120000)) throw new Error('LOCAL_RUNTIME_WORKFLOW_DRAIN_UNSUPPORTED');
    const credentialMembership = credentialProofs.map(proof => ({ implementationId: proof.implementationId,
      runtimeDigest: proof.runtimeDigest, proofDigest: digestApplicationDeploymentValue(proof),
      aliases: proof.slots.map(slot => slot.alias) }));
    processCredentialProofs.set(nodeId, Object.freeze(credentialProofs));
    // Admission still binds the complete graph. Process replacement follows
    // this workload's executable, configuration and credential declarations.
    const operationalCredentials = credentialProofs.map(proof => ({ implementationId: proof.implementationId,
      runtimeDigest: proof.runtimeDigest, slots: proof.slots }));
    const fixedWorkingDirectory = configuration.some(entry => entry.delivery === 'privateFile') || credentialProofs.length > 0;
    const generatedIngress = graph.nodes.some(node => node.id === artifact.nodeId && (
      artifact.role === 'reactive' && artifact.readiness?.path === '/ready' && node.kind === 'gateway'
        && node.transport === 'http-sse' && node.materialization === 'generatedDeployment'
      || artifact.role === 'http' && artifact.readiness?.path === '/readyz' && node.kind === 'server'
    ));
    const listenerHandoff = (generatedIngress || (host && artifact.listenerHandoff === 'loopback-http'))
      && !environmentNames.includes('ARCHIMANCY_ACTOR_STATE_PATH') && !environmentNames.includes('ARCHIMANCY_SCHEDULE_STATE_PATH')
      && !databaseConnections.some(connection => connection.deferredStores.length > 0) ? 'loopback-http' as const : undefined;
    const digest = (runtimeArtifact: ApplicationRuntimeArtifact) => digestApplicationDeploymentValue({
      requirementsDigest, artifact: processConfigurationArtifact(runtimeArtifact), port,
        environmentNames, dependencyNodeIds, ...(listenerHandoff ? { listenerHandoff } : {}), ...(configuration.length ? { configuration } : {}),
        ...(operationalCredentials.length ? { privateCredentials: operationalCredentials } : {}) });
    const props = { executable, args: [artifact.source], cwd: fixedWorkingDirectory ? cwd : workingDirectories.get(id) ?? cwd,
      ...(shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs }), configurationDigest: digest(artifact),
      environmentNames, sensitiveEnvironmentNames,
      ...(listenerHandoff ? { listenerHandoff } : {}),
      healthUrl: `http://127.0.0.1:${port}${artifact.readiness.path}`, startupTimeoutMs: 30_000,
      sourceArtifact: { path: artifact.source, digest: artifact.digest } };
    nodes.push({ id: nodeId, kind: 'externalProvider', contractVersion: 1,
      source: { semanticNodeId: artifact.nodeId, artifactPath: artifact.source }, provider: { interface: 'ApplicationHost', implementation: 'alchemy-local-process', version: '1' },
      scope, capabilities: { strategies: ['direct'], alchemy: true }, configurationDigest: props.configurationDigest,
      inputs: {}, outputs: [{ name: 'pid', type: 'number', sensitivity: 'public', persistence: 'state' }],
      lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly' },
      spec: { resourceType: 'alchemy/Local/ApplicationProcess', controller: 'alchemy/Local', configuration: props },
    });
    for (const dependency of new Set(dependencyNodeIds)) edges.push({ from: dependency, to: nodeId, relationship: 'requiresReady' });
    const process = { nodeId, artifact, dependencyNodeIds: [...new Set(dependencyNodeIds)].sort(), props,
      ...(configuration.length ? { configuration } : {}),
      ...(credentialMembership.length ? { privateCredentials: credentialMembership } : {}) };
    processConfigurations.set(process, { digest, fixedWorkingDirectory });
    processes.push(process);
  }
  const workflowClosure = nativeLocalWorkflowGatewayClosure({ graph, plan, processes,
    executable, cwd, ports: [...ports.values()], ...(input.workflowGateway ? { input: input.workflowGateway } : {}) });
  if (workflowClosure) {
    // Replace original process nodes/edges after adding the exact gateway closure.
    const processIds = new Set(processes.map(process => process.nodeId));
    // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
    for (let index = nodes.length - 1; index >= 0; index--) if (processIds.has(nodes[index]!.id)) nodes.splice(index, 1);
    // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
    for (let index = edges.length - 1; index >= 0; index--) if (processIds.has(edges[index]!.to)) edges.splice(index, 1);
    const originalProcesses = new Map(processes.map(process => [process.nodeId, process]));
    processes.splice(0, processes.length, ...workflowClosure.processes);
    for (const process of processes) {
      const original = originalProcesses.get(process.nodeId);
      const configuration = original && processConfigurations.get(original);
      if (original && configuration && original !== process) {
        processConfigurations.set(process, { fixedWorkingDirectory: configuration.fixedWorkingDirectory,
          digest: artifact => digestApplicationDeploymentValue({
            original: configuration.digest({ ...original.artifact, digest: artifact.digest,
              ...(artifact.container ? { container: artifact.container } : {}) }),
            artifact, workflowGateways: workflowClosure.workflowGateways, localResourceAuthority: workflowClosure.localResourceAuthority,
            dependencyNodeIds: process.dependencyNodeIds,
          }) });
      }
      nodes.push({ id: process.nodeId, kind: 'externalProvider', contractVersion: 1,
        source: { semanticNodeId: process.artifact.nodeId, artifactPath: process.artifact.source },
        provider: { interface: 'ApplicationHost', implementation: 'alchemy-local-process', version: '1' },
        scope, capabilities: { strategies: ['direct'], alchemy: true }, configurationDigest: process.props.configurationDigest,
        inputs: {}, outputs: [{ name: 'pid', type: 'number', sensitivity: 'public', persistence: 'state' }],
        lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly' },
        spec: { resourceType: 'alchemy/Local/ApplicationProcess', controller: 'alchemy/Local', configuration: process.props } });
      for (const from of process.dependencyNodeIds) edges.push({ from, to: process.nodeId, relationship: 'requiresReady' });
    }
  }
  assertLocalRuntimeProcessReadinessAcyclic(processes);
  const value: ApplicationCompiledLocalRuntimeWorkloads = freeze({
    profile: plan.profile.id, graphDigest, requirementsDigest, processes, connections, migrations, eventLogs, consumers, objectStores, workflows, rivetEngines,
    ...(workflowClosure ? { workflowGateways: workflowClosure.workflowGateways,
      localResourceAuthority: workflowClosure.localResourceAuthority } : {}),
    contribution: { nodes, edges, compositionFragments: [], physicalClaims: nodes.map(node => ({
      nodeId: node.id, connectionDigest: scope.connectionDigest, resourceType: String(node.spec.resourceType), identity: node.id,
    })) },
  });
  const { artifacts: inputArtifacts, artifactWorkingDirectories: inputDirectories, ...inputScope } = input;
  loweringOrigins.set(value, Object.freeze({
    scopeDigest: digestApplicationDeploymentValue(inputScope),
    artifactsDigest: digestApplicationDeploymentValue(inputArtifacts),
    directoriesDigest: digestApplicationDeploymentValue(inputDirectories ?? []),
    privateConfiguration: Object.freeze([...(input.privateConfiguration ?? [])]),
    privateCredentials: Object.freeze([...(input.privateCredentials ?? [])]),
    ...(input.privateCredentialSelection ? { privateCredentialSelection: input.privateCredentialSelection } : {}),
  }));
  issued.set(value, digestApplicationDeploymentValue(value));
  privateCredentialGenerations.set(value, processCredentialProofs);
  return value;
}

/** Rebind generated executable outputs of an exact compiler-issued root.
 * The artifact contract preserves reachability, credentials and topology. */
export function rebindLocalRuntimeWorkloadArtifacts(
  previous: ApplicationCompiledLocalRuntimeWorkloads,
  changes: ReadonlyMap<string, ApplicationRuntimeArtifact>,
  memberUpdates: readonly LocalRuntimeMemberUpdate[],
  launched?: ApplicationCompiledLocalRuntimeWorkloads,
): ApplicationCompiledLocalRuntimeWorkloads {
  const invalid = () => new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  const credentials = privateCredentialGenerations.get(previous);
  if (!isIssuedLocalRuntimeWorkloadContributions(previous) || !credentials || !changes.size
    || launched && (!isIssuedLocalRuntimeWorkloadContributions(launched) || launched.requirementsDigest !== previous.requirementsDigest)) throw invalid();
  const changedNodes = new Map<string, Process>();
  const processes = previous.processes.map(process => {
    const artifact = changes.get(applicationRuntimeArtifactId(process.artifact));
    if (!artifact) return process;
    const configuration = processConfigurations.get(process);
    if (!configuration || (!artifact.container && process.artifact.container)
      || artifactContract(artifact) !== artifactContract(process.artifact)
      || !isAbsolute(artifact.source) || validateApplicationRuntimeArtifact(artifact).length) throw invalid();
    const active = launched?.processes.find(entry => entry.nodeId === process.nodeId && entry.artifact === artifact);
    if (launched && !active) throw invalid();
    const next = { ...process, artifact, props: { ...process.props,
      args: [artifact.source],
      cwd: active?.props.cwd ?? (configuration.fixedWorkingDirectory ? process.props.cwd : artifact.source.slice(0, Math.max(1, artifact.source.lastIndexOf('/')))),
      configurationDigest: configuration.digest(artifact),
      sourceArtifact: { path: artifact.source, digest: artifact.digest },
    } };
    if (active && digestApplicationDeploymentValue(active) !== digestApplicationDeploymentValue(next)) throw invalid();
    changedNodes.set(process.nodeId, next);
    processConfigurations.set(next, configuration);
    return next;
  });
  if (changedNodes.size !== changes.size || memberUpdates.some(update => !changedNodes.has(update.nodeId))) throw invalid();
  const connections = previous.connections.map(connection => {
    if (!connection.consumers.some(consumer => changes.has(consumer.artifactId))) return connection;
    return { ...connection, consumers: connection.consumers.map(consumer => {
      const artifact = changes.get(consumer.artifactId);
      return artifact ? { ...consumer, artifactDigest: artifact.digest } : consumer;
    }) };
  });
  const nodes = previous.contribution.nodes.map(node => {
    const process = changedNodes.get(node.id);
    if (!process) return node;
    if (node.kind !== 'externalProvider' || node.spec.resourceType !== 'alchemy/Local/ApplicationProcess') throw invalid();
    return { ...node, source: { ...node.source, artifactPath: process.artifact.source }, configurationDigest: process.props.configurationDigest,
      spec: { ...node.spec, configuration: process.props } };
  });
  const value = freeze({ ...previous, processes, connections, contribution: { ...previous.contribution, nodes } });
  issued.set(value, digestApplicationDeploymentValue(value));
  privateCredentialGenerations.set(value, credentials);
  retainUnchangedLocalRuntimeProcesses(launched ?? previous, value);
  if (memberUpdates.length) registerLocalRuntimeMemberUpdates(value, memberUpdates);
  return value;
}

/** Register offers only against executable members of an exact candidate. */
export function registerLocalRuntimeMemberUpdates(value: ApplicationCompiledLocalRuntimeWorkloads,
  updates: readonly LocalRuntimeMemberUpdate[]): void {
  const invalid = () => new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  if (!isIssuedLocalRuntimeWorkloadContributions(value) || runtimeMemberUpdates.has(value)) throw invalid();
  const memberIds = new Set<string>();
  for (const update of updates) {
    const key = JSON.stringify([update.nodeId, update.memberId]);
    const process = value.processes.find(entry => entry.nodeId === update.nodeId);
    if (!process || !update.memberId || memberIds.has(key) || !/^sha256:[a-f0-9]{64}$/u.test(update.compatibilityId)
      || update.entry && (!/^member_[a-f0-9]{12}$/u.test(update.entry.exportName)
        || !process.artifact.container?.executionFiles?.files.some(file =>
          (file.kind === 'module' || file.kind === 'entrypoint') && file.path === update.entry?.path && file.digest === update.entry.digest))
      || update.callback && (!update.entry || Buffer.byteLength(update.callback.module) > 32 * 1024
        || !/^sha256:[a-f0-9]{64}$/u.test(update.callback.digest) || !Array.isArray(update.callback.bindingNames)
        || update.callback.bindingNames.length > 64 || update.callback.bindingNames.some(name => !/^[A-Za-z_$][\w$]*$/u.test(name)))) throw invalid();
    memberIds.add(key);
  }
  runtimeMemberUpdates.set(value, freeze(updates.map(({ entry, callback, ...update }) => ({ ...update,
    ...(entry ? { entry: { ...entry } } : {}), ...(callback ? { callback: { ...callback, bindingNames: Object.freeze([...callback.bindingNames]) } } : {}) }))));
}

/** Carry exact declarations and selected member channels across an issued edit.
 * A digest alone cannot mark an altered process as an existing launch. */
export function retainUnchangedLocalRuntimeProcesses(previous: ApplicationCompiledLocalRuntimeWorkloads,
  value: ApplicationCompiledLocalRuntimeWorkloads): void {
  if (!isIssuedLocalRuntimeWorkloadContributions(previous) || !isIssuedLocalRuntimeWorkloadContributions(value))
    throw new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  const byNode = new Map(previous.processes.map(process => [process.nodeId, process]));
  retainedRuntimeProcesses.set(value, new Map(value.processes.flatMap(process => {
    const before = byNode.get(process.nodeId);
    return before && (before === process || digestApplicationDeploymentValue(before) === digestApplicationDeploymentValue(process))
      ? [[process.props.configurationDigest, process.props]] : [];
  })));
  const previousResource = localDevelopmentMemberUpdateResources.get(previous);
  if (previousResource) localDevelopmentMemberUpdateResources.set(value, previousResource);
  const previousChannels = localDevelopmentMemberProcesses.get(previous);
  if (previousChannels) localDevelopmentMemberProcesses.set(value, new Map(value.processes.flatMap(process => {
    const before = previousChannels.get(process.nodeId);
    return before ? [[process.nodeId, { configurationDigest: process.props.configurationDigest, selection: before.selection }]] : [];
  })));
}

/** Source-owned compiler bootstrap only. Serialized contributions and
 * revisions never select an inherited worker descriptor. */
export function selectLocalDevelopmentMemberProcesses(workloads: ApplicationCompiledLocalRuntimeWorkloads, nodeIds: readonly string[],
  memberUpdate: LocalDevelopmentMemberUpdateResource, slotProvider: Readonly<{ specifier: string; export: string }>,
  origin: LocalDevelopmentMemberProcess['origin'] = 'profile'): void {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads) || localDevelopmentMemberProcesses.has(workloads)
    || new Set(nodeIds).size !== nodeIds.length) throw new Error('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
  const selected = new Map<string, { configurationDigest: string; selection: LocalDevelopmentMemberProcess }>();
  for (const nodeId of nodeIds) {
    const process = workloads.processes.find(row => row.nodeId === nodeId
      && (row.artifact.role === 'reactive' || row.artifact.role === 'processor' || row.artifact.role === 'workflow' || row.artifact.role === 'http'));
    if (!process) throw new Error('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
    selected.set(nodeId, { configurationDigest: process.props.configurationDigest,
      selection: Object.freeze({ kind: 'local-development-member-process' as const,
        slotProvider: Object.freeze({ specifier: slotProvider.specifier, export: slotProvider.export }), origin }) });
  }
  localDevelopmentMemberProcesses.set(workloads, selected);
  localDevelopmentMemberUpdateResources.set(workloads, Object.freeze({ specifier: memberUpdate.specifier, export: memberUpdate.export }));
}

/** The selected stack-side member update resource, only for an issued Local development root. */
export function localDevelopmentMemberUpdateResource(workloads: object | undefined): LocalDevelopmentMemberUpdateResource | undefined {
  return workloads ? localDevelopmentMemberUpdateResources.get(workloads) : undefined;
}

export function localDevelopmentMemberProcess(workloads: object | undefined, nodeId: string, configurationDigest: string): LocalDevelopmentMemberProcess | undefined {
  if (!workloads) return;
  const process = localDevelopmentMemberProcesses.get(workloads)?.get(nodeId);
  return process?.configurationDigest === configurationDigest ? process.selection : undefined;
}

/** The compiler-issued member offers for this artifact refresh. */
export function localRuntimeMemberUpdates(workloads: object) {
  return runtimeMemberUpdates.get(workloads) ?? [];
}

/** Running launches a candidate root can keep exactly. A candidate process
 * qualifies only when its declaration differs from the running launch by the
 * generation location of a byte-identical artifact: the same artifact identity,
 * the same location-free configuration digest (entry, build, execution files,
 * environment slots, dependencies, port and requirements), and an identical
 * declaration once the running artifact is substituted. Keeping such a launch
 * relocates nothing; the process keeps its original path, working directory and
 * bytes. Processes with generation-specific private files or credentials keep
 * their full comparison. */
export function localRuntimeRelocatedLaunchIds(launched: ApplicationLocalRuntimeWorkloadContract,
  candidate: ApplicationLocalRuntimeWorkloadContract): readonly string[] {
  if (!isIssuedLocalRuntimeWorkloadContributions(launched) || !isIssuedLocalRuntimeWorkloadContributions(candidate)
    || launched.requirementsDigest !== candidate.requirementsDigest) return [];
  const running = new Map(launched.processes.map(process => [process.nodeId, process]));
  const generationPrivate = (process: Process) => Boolean(process.configuration?.some(entry => entry.delivery === 'privateFile')
    || process.privateCredentials?.length);
  return candidate.processes.flatMap(process => {
    const active = running.get(process.nodeId), configuration = processConfigurations.get(process);
    if (!active || !configuration || active === process || generationPrivate(active) || generationPrivate(process)
      || applicationRuntimeArtifactId(active.artifact) !== applicationRuntimeArtifactId(process.artifact)
      || active.props.configurationDigest !== process.props.configurationDigest
      || configuration.digest(active.artifact) !== process.props.configurationDigest
      || active.props.sourceArtifact?.path !== active.artifact.source || active.props.args[0] !== active.artifact.source
      || digestApplicationDeploymentValue(active) === digestApplicationDeploymentValue(process)) return [];
    const kept = { ...process, artifact: active.artifact, props: { ...process.props, args: [active.artifact.source],
      cwd: active.props.cwd, sourceArtifact: { path: active.artifact.source, digest: active.artifact.digest } } };
    return digestApplicationDeploymentValue(kept) === digestApplicationDeploymentValue(active) ? [process.nodeId] : [];
  });
}

/** True only for declarations carried forward from the preceding exact Ready root. */
export function isRetainedLocalRuntimeProcess(workloads: unknown, props: { readonly configurationDigest: string }): boolean {
  if (!workloads || typeof workloads !== 'object') return false;
  const previous = retainedRuntimeProcesses.get(workloads)?.get(props.configurationDigest);
  return previous !== undefined && (previous === props
    || digestApplicationDeploymentValue(previous) === digestApplicationDeploymentValue(props));
}

/** @internal Nominal workload membership only; Root must independently fence actual source reads. */
export function applicationLocalRuntimePrivateCredentialProofs(value: unknown, workloadIdentity?: string): readonly ApplicationLocalPrivateCredentials[] {
  if (!isIssuedLocalRuntimeWorkloadContributions(value)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_WORKLOAD_UNISSUED');
  const registry = privateCredentialGenerations.get(value);
  if (!registry) throw new Error('LOCAL_PRIVATE_CREDENTIAL_WORKLOAD_MISMATCH');
  if (workloadIdentity === undefined) return Object.freeze([...new Set([...registry.values()].flat())]);
  const selected = value.processes.find(process => process.nodeId === workloadIdentity);
  const proofs = registry?.get(workloadIdentity) ?? Object.freeze([]);
  if (!selected || canonicalCredentialMembership(proofs) !== canonicalCredentialMembership(selected.privateCredentials ?? [])) {
    throw new Error('LOCAL_PRIVATE_CREDENTIAL_WORKLOAD_MISMATCH');
  }
  return proofs;
}
function canonicalCredentialMembership(entries: readonly ApplicationLocalPrivateCredentials[] | NonNullable<ApplicationLocalRuntimeWorkloadContract['processes'][number]['privateCredentials']>): string {
  return digestApplicationDeploymentValue(entries.map(entry => 'slots' in entry
    ? { implementationId: entry.implementationId, runtimeDigest: entry.runtimeDigest,
      proofDigest: digestApplicationDeploymentValue(entry), aliases: entry.slots.map(slot => slot.alias) }
    : entry));
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isIssuedLocalRuntimeWorkloadContributions(value: unknown): value is ApplicationCompiledLocalRuntimeWorkloads {
  if (value === null || typeof value !== 'object') return false;
  const expected = issued.get(value);
  return expected !== undefined && expected === digestApplicationDeploymentValue(value);
}

/**
 * Negative correspondence check for two genuine lowerings. The complete
 * unchanged input scope includes selected graph/plan/requirements, private
 * memberships, allocations, authority, configuration and executable/cwd.
 * Only the exact artifact and directory vectors supplied by the existing
 * byte-placement owner may differ. Lowerer-authored process/credential closure
 * remains producer-owned, rather than being confused with emitted membership.
 * This assertion confers no execution, retention, credential or Ready grant.
 */
export function isIssuedLocalRuntimeWorkloadRebinding(input: {
  readonly source: unknown; readonly rebound: unknown;
  readonly sourceArtifacts: readonly ApplicationRuntimeArtifact[];
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly artifactWorkingDirectories: readonly { readonly artifactId: string; readonly cwd: string }[];
}): boolean {
  if (!isIssuedLocalRuntimeWorkloadContributions(input.source)
    || !isIssuedLocalRuntimeWorkloadContributions(input.rebound)) return false;
  const source = loweringOrigins.get(input.source), rebound = loweringOrigins.get(input.rebound);
  if (!source || !rebound || source.scopeDigest !== rebound.scopeDigest
    || source.privateCredentialSelection !== rebound.privateCredentialSelection
    || source.privateConfiguration.length !== rebound.privateConfiguration.length
    || source.privateConfiguration.some((proof, index) => proof !== rebound.privateConfiguration[index])
    || source.privateCredentials.length !== rebound.privateCredentials.length
    || source.privateCredentials.some((proof, index) => proof !== rebound.privateCredentials[index])
    || source.artifactsDigest !== digestApplicationDeploymentValue(input.sourceArtifacts)
    || rebound.artifactsDigest !== digestApplicationDeploymentValue(input.artifacts)
    || rebound.directoriesDigest !== digestApplicationDeploymentValue(input.artifactWorkingDirectories)) return false;
  const originalIds = input.sourceArtifacts.map(applicationRuntimeArtifactId);
  const replacementIds = input.artifacts.map(applicationRuntimeArtifactId);
  return originalIds.length === replacementIds.length
    && new Set(originalIds).size === originalIds.length
    && new Set(replacementIds).size === replacementIds.length
    && originalIds.every((id, index) => id === replacementIds[index]);
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}


/** Reconstruct the closed desired backing; complete contributor regeneration below proves its nodes/edges. */
function selectedFixedCapacityBacking(contribution: ApplicationDeploymentContribution, implementationId: string): ApplicationLocalFixedCapacityBacking | undefined {
  if (contribution.nodes.length !== 5) return undefined;
  const image = contribution.nodes[0];
  const configuration = image?.spec.configuration;
  if (image?.spec.resourceType !== 'alchemy/Local/FixedCapacityImage' || !object(configuration)) {
    throw new Error('LOCAL_RUNTIME_FIXED_CAPACITY_CONTRIBUTION_INVALID');
  }
  const { context: _context, ...backing } = configuration;
  return snapshotApplicationLocalFixedCapacityBacking(backing, implementationId);
}
