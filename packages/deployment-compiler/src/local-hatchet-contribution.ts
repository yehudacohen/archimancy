import { canonicalJsonV1String, type ApplicationImplementationPlanNode, type JsonObject, type JsonValue } from '@archimancy/core';
import { snapshotApplicationLocalHatchetPorts, localHatchetChartVersion, localHatchetServerVersion, localHatchetLiteImage,
  type ApplicationLocalHatchetAllocation, type ApplicationLocalHatchetImages } from '@archimancy/deployment-contract';
import type { ApplicationImplementationPhysicalContributor } from './implementation-contributions.js';
import {
  createLocalExternalProviderNodeFactory,
  isLocalArtifactDirectory,
  isLocalContextName,
  isLocalJsonObject,
  isLocalPhysicalName,
  isLocalPort,
  isLocalPositiveInteger,
  isLocalSha256Digest,
  localDockerScope,
  localOutputReference,
  readLocalJsonNumber,
  readLocalJsonString,
} from './local-contribution-guards.js';
import type { ApplicationDeploymentContribution } from './types.js';

const contributorId = '@archimancy/deployment-compiler/providers/hatchet';
const image = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64}$/u.test(value);

/**
 * Pure selected-stack contribution, with no Docker/config/token effects.
 * The source-owned issuer must supply image refs it has actually qualified;
 * a digest-shaped input alone is never binary or lifecycle proof.
 */
export function applicationLocalHatchetContributor(
  allocations: readonly ApplicationLocalHatchetAllocation[],
  images: ApplicationLocalHatchetImages,
): ApplicationImplementationPhysicalContributor {
  if (!image(images.postgresImage) || images.liteImage !== localHatchetLiteImage || images.postgresImage === images.liteImage) {
    throw new Error('LOCAL_HATCHET_IMAGE_IDENTITIES_INVALID');
  }
  const qualified = Object.freeze({ ...images });
  const captured = new Map<string, ApplicationLocalHatchetAllocation>();
  const physical = new Set<string>();
  for (const candidate of allocations) {
    assertAllocation(candidate, qualified);
    if (captured.has(candidate.implementationId)) throw new Error('LOCAL_HATCHET_ALLOCATION_DUPLICATE');
    for (const claim of [
      `network:${candidate.context}:${candidate.networkName}`,
      `volume:${candidate.context}:${candidate.databaseVolumeName}`,
      `container:${candidate.context}:${candidate.databaseContainerName}`,
      `container:${candidate.context}:${candidate.liteContainerName}`,
      `artifact:${candidate.artifactDirectory}`,
      `port:${candidate.databasePort}`, `port:${candidate.apiPort}`, `port:${candidate.grpcPort}`,
    ]) {
      if (physical.has(claim)) throw new Error('LOCAL_HATCHET_PHYSICAL_ALLOCATION_COLLISION');
      physical.add(claim);
    }
    captured.set(candidate.implementationId, Object.freeze({ ...candidate,
      operationalDatabase: Object.freeze({ ...candidate.operationalDatabase }) }));
  }
  return {
    id: contributorId,
    providers: [{ package: '@archimancy/archimancy', export: 'WorkflowEngine.hatchet', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const allocation = captured.get(implementation.id);
      if (!allocation || allocation.configurationDigest !== implementation.identity.configurationDigest
        || implementation.identity.provider.package !== '@archimancy/archimancy'
        || implementation.identity.provider.export !== 'WorkflowEngine.hatchet'
        || implementation.identity.provider.version !== '0.1.0'
        || implementation.lifecycle !== 'application' || dependencies.length
        || implementation.privateRuntime !== undefined || implementation.callableRuntime !== undefined
        || implementation.deploymentContributor !== contributorId
        || implementation.runtimeAdapter !== '@archimancy/runtime-hatchet'
        || implementation.readiness !== 'archimancy.workflow.hatchet.readiness/v1alpha1'
        || implementation.migration !== 'archimancy.workflow.hatchet.migration/v1alpha1') {
        throw new Error('LOCAL_HATCHET_SELECTED_BINDING_INVALID');
      }
      const settings = selectedSettings(implementation.configuration, allocation);
      return resourceContribution(implementation.id, settings, allocation);
    },
  };
}

/**
 * Rechecks an issued selected contribution against the same allocation/selection.
 * Regeneration refuses any altered node, reference, output, scope, edge or claim.
 * This shape check does not mint the existing selected-execution authority.
 */
export function assertApplicationLocalHatchetContribution(
  contribution: ApplicationDeploymentContribution,
  implementation: ApplicationImplementationPlanNode,
  allocation: ApplicationLocalHatchetAllocation,
  images: ApplicationLocalHatchetImages,
): void {
  const expected = applicationLocalHatchetContributor([allocation], images).contribute(implementation, []);
  if (canonicalJsonV1String(contribution) !== canonicalJsonV1String(expected)) {
    throw new Error('LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  }
}

/** Reconstruct public coordinates from an exact contribution, then regenerate it. */
export function applicationLocalHatchetAllocationFromContribution(implementation: ApplicationImplementationPlanNode,
  contribution: ApplicationDeploymentContribution): ApplicationLocalHatchetAllocation {
  const [network, volume, database, _databaseReady, engine, ready] = contribution.nodes;
  const n = network?.spec.configuration, v = volume?.spec.configuration, d = database?.spec.configuration;
  const e = engine?.spec.configuration, r = ready?.spec.configuration;
  if (!isLocalJsonObject(n) || !isLocalJsonObject(v) || !isLocalJsonObject(d) || !isLocalJsonObject(e) || !isLocalJsonObject(r) || !isLocalJsonObject(d.operationalDatabase)) throw new Error('LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  const text = (value: JsonValue | undefined) => readLocalJsonString(value, 'LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  const number = (value: JsonValue | undefined) => readLocalJsonNumber(value, 'LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  const allocation: ApplicationLocalHatchetAllocation = {
    implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    context: text(n.context), networkName: text(n.name), databaseVolumeName: text(v.name),
    postgresImage: text(d.image), databaseContainerName: text(d.name), databaseAlias: text(d.networkAlias), databasePort: number(d.port),
    liteImage: text(e.image), liteContainerName: text(e.name), apiPort: number(e.apiPort), grpcPort: number(e.grpcPort),
    artifactDirectory: text(e.artifactDirectory), artifactUid: number(e.artifactUid), artifactGid: number(e.artifactGid), tokenLifetimeSeconds: number(r.tokenLifetimeSeconds),
    operationalDatabase: { maxConnections: number(d.operationalDatabase.maxConnections), poolMaxConnections: number(d.operationalDatabase.poolMaxConnections),
      queueMaxConnections: number(d.operationalDatabase.queueMaxConnections), ddlMaxConnections: number(d.operationalDatabase.ddlMaxConnections) },
  };
  assertApplicationLocalHatchetContribution(contribution, implementation, allocation, { postgresImage: allocation.postgresImage, liteImage: allocation.liteImage });
  return allocation;
}

function selectedSettings(value: JsonValue, allocation: ApplicationLocalHatchetAllocation): JsonObject {
  if (!isLocalJsonObject(value) || value.kind !== 'hatchet' || value.enabled === false || value.provision === false) {
    throw new Error('LOCAL_HATCHET_SELECTED_CONFIGURATION_INVALID');
  }
  if ((value.mode !== undefined && value.mode !== 'stack')
    || (value.chartVersion !== undefined && value.chartVersion !== localHatchetChartVersion)
    || (value.serverVersion !== undefined && value.serverVersion !== localHatchetServerVersion)
    || (value.tls !== undefined && value.tls !== false)
    || (value.dashboard !== undefined && value.dashboard !== 'internal')
    || value.adminCredentialsSecret !== undefined || value.workerTokenSecret !== undefined
    || value.hostPort !== undefined || value.apiUrl !== undefined) {
    throw new Error('LOCAL_HATCHET_CONFIGURATION_UNSUPPORTED');
  }
  const allowed = ['kind', 'enabled', 'name', 'namespace', 'provision', 'chartVersion', 'serverVersion', 'mode',
    'database', 'tokenKey', 'tls', 'dashboard', 'admission', 'worker', 'physical'];
  if (Object.keys(value).some(key => !allowed.includes(key))
    || (value.enabled !== undefined && typeof value.enabled !== 'boolean')
    || (value.provision !== undefined && typeof value.provision !== 'boolean')
    || (value.name !== undefined && (typeof value.name !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/u.test(value.name)))
    || (value.namespace !== undefined && (typeof value.namespace !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(value.namespace)))
    || (value.tokenKey !== undefined && (typeof value.tokenKey !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value.tokenKey)))) {
    throw new Error('LOCAL_HATCHET_CONFIGURATION_UNSUPPORTED');
  }
  if (Object.hasOwn(value, 'physical')) {
    const physical = snapshotApplicationLocalHatchetPorts(value.physical);
    if (physical.databasePort !== allocation.databasePort || physical.apiPort !== allocation.apiPort
      || physical.grpcPort !== allocation.grpcPort) throw new Error('LOCAL_HATCHET_SELECTED_PHYSICAL_PORTS_CHANGED');
  }
  if (value.database !== undefined) {
    if (!isLocalJsonObject(value.database)) throw new Error('LOCAL_HATCHET_DATABASE_CONFIGURATION_UNSUPPORTED');
    const database = value.database;
    if (database.storageSize !== undefined || database.storageClass !== undefined || database.storageClassName !== undefined) {
      throw new Error('LOCAL_HATCHET_DATABASE_CONFIGURATION_UNSUPPORTED: requires=capacity-backed-durable-volume');
    }
    if (Object.keys(database).some(key => !['provision', 'database', 'instances'].includes(key))
      || (database.provision !== undefined && database.provision !== true) || (database.instances !== undefined && database.instances !== 1)
      || (database.database !== undefined && (typeof database.database !== 'string' || !/^[a-z][a-z0-9_]*$/u.test(database.database)))) {
      throw new Error('LOCAL_HATCHET_DATABASE_CONFIGURATION_UNSUPPORTED');
    }
  }
  if (!isLocalJsonObject(value.admission) || Object.keys(value.admission).sort().join(',') !== 'cleanupBatchSize,cleanupIntervalSeconds,replayWindowSeconds'
    || !isLocalPositiveInteger(value.admission.replayWindowSeconds) || !isLocalPositiveInteger(value.admission.cleanupIntervalSeconds)
    || !isLocalPositiveInteger(value.admission.cleanupBatchSize)) throw new Error('LOCAL_HATCHET_ADMISSION_CONFIGURATION_INVALID');
  if (value.worker !== undefined) {
    if (!isLocalJsonObject(value.worker)) throw new Error('LOCAL_HATCHET_WORKER_CONFIGURATION_UNSUPPORTED');
    const worker = value.worker;
    if (Object.keys(worker).some(key => !['replicas', 'taskSlots', 'durableSlots', 'gracefulShutdownSeconds', 'healthPort', 'scaling', 'egress'].includes(key))
      || (worker.replicas !== undefined && worker.replicas !== 1)
      || (worker.taskSlots !== undefined && !isLocalPositiveInteger(worker.taskSlots))
      || (worker.durableSlots !== undefined && !isLocalPositiveInteger(worker.durableSlots))
      || (worker.gracefulShutdownSeconds !== undefined && !isLocalPositiveInteger(worker.gracefulShutdownSeconds))
      || (worker.healthPort !== undefined && !isLocalPort(worker.healthPort))
      || (worker.egress !== undefined && worker.egress !== 'allowAll')
      || (worker.scaling !== undefined && (!isLocalJsonObject(worker.scaling) || worker.scaling.mode !== 'fixed' || Object.keys(worker.scaling).length !== 1))) {
      throw new Error('LOCAL_HATCHET_WORKER_CONFIGURATION_UNSUPPORTED');
    }
  }
  // Preserve the actual selected raw settings and their digest, including slots
  // and admission policy. Do not normalize in a different executor's defaults.
  // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
  return JSON.parse(canonicalJsonV1String(value)) as JsonObject;
}

function resourceContribution(id: string, settings: JsonObject,
  allocation: ApplicationLocalHatchetAllocation): ApplicationDeploymentContribution {
  const scope = localDockerScope(allocation.context);
  const node = createLocalExternalProviderNodeFactory({
    implementationId: id,
    provider: { interface: 'WorkflowEngine', implementation: 'alchemy-docker-local-hatchet', version: '1' },
    scope,
  });
  const common = { context: allocation.context, artifactDirectory: allocation.artifactDirectory };
  const database = isLocalJsonObject(settings.database) && typeof settings.database.database === 'string' ? settings.database.database : 'hatchet';
  const network = node('network', 'alchemy/Docker/Network', { context: allocation.context, name: allocation.networkName, driver: 'bridge', internal: false }, 'name');
  const volume = node('database-data', 'alchemy/Docker/Volume', { context: allocation.context, name: allocation.databaseVolumeName, driver: 'local' }, 'name', 'retain');
  const db = node('database-container', 'alchemy/Docker/Container', { ...common, name: allocation.databaseContainerName,
    image: allocation.postgresImage, port: allocation.databasePort, database, username: 'hatchet', networkAlias: allocation.databaseAlias,
    operationalDatabase: { ...allocation.operationalDatabase } }, 'id');
  const dbReady = node('database-ready', 'alchemy/Local/HatchetDatabaseReadiness', { ...common,
    hostname: '127.0.0.1', port: allocation.databasePort, database, username: 'hatchet' }, 'ready');
  const lite = node('container', 'alchemy/Docker/Container', { ...common, name: allocation.liteContainerName, image: allocation.liteImage,
    apiPort: allocation.apiPort, grpcPort: allocation.grpcPort, serverVersion: localHatchetServerVersion,
    database, username: 'hatchet', databaseAlias: allocation.databaseAlias, messageQueue: 'postgres',
    artifactUid: allocation.artifactUid, artifactGid: allocation.artifactGid,
    operationalDatabase: { ...allocation.operationalDatabase } }, 'id');
  const ready = node('ready', 'alchemy/Local/HatchetReadiness', { ...common, apiUrl: `http://127.0.0.1:${allocation.apiPort}`,
    hostPort: `127.0.0.1:${allocation.grpcPort}`, tls: false, serverVersion: localHatchetServerVersion,
    configurationDigest: allocation.configurationDigest, tokenLifetimeSeconds: allocation.tokenLifetimeSeconds,
    selectedSettings: settings }, 'ready');
  const nodes = [network, volume, { ...db, inputs: { network: localOutputReference(network, 'name'), dataVolume: localOutputReference(volume, 'name') } },
    { ...dbReady, inputs: { containerId: localOutputReference(db, 'id') } },
    { ...lite, inputs: { network: localOutputReference(network, 'name'), databaseReady: localOutputReference(dbReady, 'ready') } },
    { ...ready, inputs: { containerId: localOutputReference(lite, 'id'), databaseReady: localOutputReference(dbReady, 'ready') } }];
  const edges = [
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: network.id, to: db.id, relationship: 'requiresOutput' as const, output: 'name' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: volume.id, to: db.id, relationship: 'requiresOutput' as const, output: 'name' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: db.id, to: dbReady.id, relationship: 'requiresOutput' as const, output: 'id' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: network.id, to: lite.id, relationship: 'requiresOutput' as const, output: 'name' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: dbReady.id, to: lite.id, relationship: 'requiresOutput' as const, output: 'ready' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: lite.id, to: ready.id, relationship: 'requiresOutput' as const, output: 'id' },
    // typecast: Regenerated selected contribution fields are checked before narrowing erased deployment JSON.
    { from: dbReady.id, to: ready.id, relationship: 'requiresOutput' as const, output: 'ready' },
  ];
  // typecast: Fixed descriptor discriminants preserve the portable contract after selected contribution validation.
  const claims = [
    [network, allocation.networkName], [volume, allocation.databaseVolumeName], [db, allocation.databaseContainerName],
    [dbReady, `${allocation.databaseContainerName}/${database}`], [lite, allocation.liteContainerName], [ready, `${allocation.liteContainerName}/${localHatchetServerVersion}`],
  ] as const;
  const contribution = { nodes, edges, physicalClaims: claims.map(([resource, identity]) => ({ nodeId: resource.id,
    connectionDigest: scope.connectionDigest, resourceType: resource.spec.resourceType, identity })), compositionFragments: [] };
  canonicalJsonV1String(contribution);
  return contribution;
}

function assertAllocation(value: ApplicationLocalHatchetAllocation, images: ApplicationLocalHatchetImages): void {
  const names = [value.networkName, value.databaseVolumeName, value.databaseContainerName, value.liteContainerName];
  if (!value.implementationId || !isLocalSha256Digest(value.configurationDigest)
    || !isLocalContextName(value.context)
    || value.postgresImage !== images.postgresImage || value.liteImage !== images.liteImage
    || names.some(name => !isLocalPhysicalName(name)) || new Set(names).size !== names.length || !isLocalPhysicalName(value.databaseAlias)
    || ![value.databasePort, value.apiPort, value.grpcPort].every(isLocalPort)
    || new Set([value.databasePort, value.apiPort, value.grpcPort]).size !== 3
    || !isLocalArtifactDirectory(value.artifactDirectory, { requireNormalizedSegments: true })
    || !Number.isSafeInteger(value.artifactUid) || value.artifactUid < 0 || !Number.isSafeInteger(value.artifactGid) || value.artifactGid < 0
    || !value.operationalDatabase || Object.keys(value.operationalDatabase).sort().join(',') !== 'ddlMaxConnections,maxConnections,poolMaxConnections,queueMaxConnections'
    || !Object.values(value.operationalDatabase).every(isLocalPositiveInteger)
    || value.operationalDatabase.maxConnections < value.operationalDatabase.poolMaxConnections + value.operationalDatabase.queueMaxConnections + value.operationalDatabase.ddlMaxConnections
    || !isLocalPositiveInteger(value.tokenLifetimeSeconds)) throw new Error('LOCAL_HATCHET_PHYSICAL_ALLOCATION_INVALID');
}
