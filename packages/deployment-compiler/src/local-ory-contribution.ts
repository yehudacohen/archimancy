import { canonicalJsonV1String, type ApplicationImplementationPlanNode, type JsonValue } from '@archimancy/core';
import type { ApplicationExternalProviderDeploymentNode } from '@archimancy/deployment-contract';
import type { ApplicationImplementationPhysicalContributor } from './implementation-contributions.js';
import {
  createLocalExternalProviderNodeFactory,
  isLocalArtifactDirectory,
  isLocalContextName,
  isLocalJsonObject,
  isLocalPhysicalName,
  isLocalPort,
  isLocalSha256Digest,
  localDockerScope,
  localOutputReference,
  readLocalJsonNumber,
  readLocalJsonString,
} from './local-contribution-guards.js';
import type { ApplicationDeploymentContribution } from './types.js';

/** Official Ory Kratos image, pinned by its multi-platform index digest. */
export const localOryKratosImage = 'oryd/kratos:v26.2.0@sha256:2a13bb8d362c7a7ae33bd7c0f5168aee46921f15c916a06346db91c06dc76643';
/** Official Ory Hydra image, the same release as Kratos, pinned by its multi-platform index digest. */
export const localOryHydraImage = 'oryd/hydra:v26.2.0@sha256:ff67c7fb5f95074fa53374d41151713554960504b340cd3f95b09e65deaea2a9';
export const localOryContributorId = '@archimancy/deployment-compiler/providers/ory-identity';

/** One owned Ory service: its pinned image, Docker names and loopback ports. */
export interface ApplicationLocalOryService {
  readonly image: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly publicPort: number;
  readonly adminPort: number;
}

/** API-owned physical allocation for an owned Local identity stack; never secret values. */
export interface ApplicationLocalOryAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly context: string;
  /** Private 0700 directory for the rendered configuration and generated secrets. */
  readonly artifactDirectory: string;
  readonly kratos: ApplicationLocalOryService;
  /** Present when the stack declares `hydra: {}`; Hydra is then the OAuth authorization server. */
  readonly hydra?: ApplicationLocalOryService;
}

/** Where each service keeps its SQLite data inside the image (a directory its user owns). */
export const localOryDataPaths = { kratos: '/var/lib/sqlite', hydra: '/home/nonroot' } as const;
const containerPorts = { kratos: { public: 4433, admin: 4434 }, hydra: { public: 4444, admin: 4445 } } as const;

/** The selected binding's settings this Local profile supports. */
export interface ApplicationLocalOrySettings {
  readonly identitySchema: string;
  readonly deletion: 'retain' | 'delete';
}

/** True for an IdentityProvider whose selected configuration asks the framework to own a Local Ory identity stack. */
export function applicationLocalOryProvisioned(implementation: ApplicationImplementationPlanNode): boolean {
  return implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'IdentityProvider.from'
    && implementation.identity.provider.version === '0.1.0'
    && implementation.deploymentContributor === localOryContributorId
    && implementation.lifecycle === 'application';
}

/**
 * Pure native Alchemy contribution for an owned Local Ory identity stack:
 * Kratos, plus Hydra when declared. Each service runs its SQL migrations into
 * its own retained volume, then serves; readiness is `/health/ready` on each
 * admin port. The API must claim these physical identities before the common
 * root executes them; configuration and secrets are written by that root.
 */
export function applicationLocalOryContributor(
  allocations: readonly ApplicationLocalOryAllocation[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationLocalOryAllocation>();
  const physical = new Set<string>();
  for (const candidate of allocations) {
    const allocation = snapshotApplicationLocalOryAllocation(candidate);
    if (captured.has(allocation.implementationId)) throw new Error('LOCAL_ORY_ALLOCATION_DUPLICATE');
    for (const claim of applicationLocalOryPhysicalClaims(allocation)) {
      if (physical.has(claim)) throw new Error('LOCAL_ORY_PHYSICAL_ALLOCATION_COLLISION');
      physical.add(claim);
    }
    captured.set(allocation.implementationId, allocation);
  }
  return {
    id: localOryContributorId,
    providers: [{ package: '@archimancy/archimancy', export: 'IdentityProvider.from', version: '0.1.0' }],
    contribute(implementation, dependencies) {
      const allocation = captured.get(implementation.id);
      if (!allocation || allocation.configurationDigest !== implementation.identity.configurationDigest
        || !applicationLocalOryProvisioned(implementation)
        // Identity callbacks may read the application's database in their workloads; the stack itself depends on nothing.
        || dependencies.some(entry => entry.edge.requirement.interface !== 'TransactionalDatabase@v1alpha1')
        || implementation.privateRuntime !== undefined || implementation.callableRuntime !== undefined) {
        throw new Error('LOCAL_ORY_SELECTED_BINDING_INVALID');
      }
      const settings = applicationLocalOrySettings(implementation.configuration, allocation);
      return resourceContribution(allocation, settings.deletion);
    },
  };
}

/** Selected settings, refusing every Ory setting this Local profile would otherwise silently ignore. */
export function applicationLocalOrySettings(value: JsonValue, allocation: Pick<ApplicationLocalOryAllocation, 'hydra'>): ApplicationLocalOrySettings {
  const infrastructure = isLocalJsonObject(value) && isLocalJsonObject(value.infrastructure) ? value.infrastructure : undefined;
  if (!infrastructure || infrastructure.kind !== 'ory' || infrastructure.stack !== 'identity' || infrastructure.provision === false) {
    throw new Error('LOCAL_ORY_SELECTED_CONFIGURATION_INVALID');
  }
  const spec = isLocalJsonObject(infrastructure.spec) ? infrastructure.spec : undefined;
  const kratos = spec && isLocalJsonObject(spec.kratos) ? spec.kratos : undefined;
  const hydra = spec?.hydra;
  if (!spec || !kratos || Object.keys(infrastructure).some(key => !['kind', 'stack', 'provision', 'spec', 'deletionPolicy', 'timeoutMs'].includes(key))
    || Object.keys(spec).some(key => !['name', 'namespace', 'kratos', 'hydra'].includes(key))
    || Object.keys(kratos).some(key => key !== 'identitySchema')
    || (hydra !== undefined && (!isLocalJsonObject(hydra) || Object.keys(hydra).length > 0))
    || (infrastructure.deletionPolicy !== 'retain' && infrastructure.deletionPolicy !== 'delete')) {
    throw new Error('LOCAL_ORY_CONFIGURATION_UNSUPPORTED: Local Ory runs an identity stack with a literal kratos.identitySchema and an optional empty hydra: {}; other services and settings need another target.');
  }
  const schema = kratos.identitySchema;
  let parsed: unknown;
  try { parsed = typeof schema === 'string' ? JSON.parse(schema) : undefined; } catch { parsed = undefined; }
  if (typeof schema !== 'string' || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LOCAL_ORY_IDENTITY_SCHEMA_INVALID');
  }
  if ((hydra !== undefined) !== (allocation.hydra !== undefined)) throw new Error('LOCAL_ORY_SELECTED_BINDING_INVALID');
  return { identitySchema: schema, deletion: infrastructure.deletionPolicy };
}

/** Public loopback endpoints of an allocated stack, without trailing slashes. */
export function applicationLocalOryEndpoints(allocation: ApplicationLocalOryAllocation): {
  readonly kratosPublicUrl: string; readonly kratosAdminUrl: string;
  readonly hydraPublicUrl?: string; readonly hydraAdminUrl?: string;
} {
  return {
    kratosPublicUrl: `http://127.0.0.1:${allocation.kratos.publicPort}`,
    kratosAdminUrl: `http://127.0.0.1:${allocation.kratos.adminPort}`,
    ...(allocation.hydra ? {
      hydraPublicUrl: `http://127.0.0.1:${allocation.hydra.publicPort}`,
      hydraAdminUrl: `http://127.0.0.1:${allocation.hydra.adminPort}`,
    } : {}),
  };
}

/** Physical names and ports one allocation claims; used to refuse collisions. */
export function applicationLocalOryPhysicalClaims(allocation: ApplicationLocalOryAllocation): readonly string[] {
  return [allocation.kratos, ...(allocation.hydra ? [allocation.hydra] : [])].flatMap(service => [
    `container:${allocation.context}:${service.containerName}`, `container:${allocation.context}:${service.containerName}-migrate`,
    `volume:${allocation.context}:${service.volumeName}`, `port:${service.publicPort}`, `port:${service.adminPort}`,
  ]).concat(`artifact:${allocation.artifactDirectory}`);
}

/** Every resource id the contribution declares, in order. */
export function applicationLocalOryResourceIds(allocation: Pick<ApplicationLocalOryAllocation, 'implementationId' | 'hydra'>): readonly string[] {
  const services = ['kratos', ...(allocation.hydra ? ['hydra'] : [])];
  return [...services.flatMap(service => [`${service}-data`, `${service}-migration`, service]), 'ready']
    .map(suffix => `${allocation.implementationId}.${suffix}`);
}

/** Reconstruct the allocation from an exact contribution, then regenerate it. */
export function applicationLocalOryAllocationFromContribution(implementation: ApplicationImplementationPlanNode,
  contribution: ApplicationDeploymentContribution): ApplicationLocalOryAllocation {
  const configuration = (suffix: string) => {
    const value = contribution.nodes.find(node => node.id === `${implementation.id}.${suffix}`)?.spec.configuration;
    return isLocalJsonObject(value) ? value : undefined;
  };
  const text = (value: JsonValue | undefined) => readLocalJsonString(value, 'LOCAL_ORY_NATIVE_CONTRIBUTION_INVALID');
  const number = (value: JsonValue | undefined) => readLocalJsonNumber(value, 'LOCAL_ORY_NATIVE_CONTRIBUTION_INVALID');
  const service = (name: 'kratos' | 'hydra'): ApplicationLocalOryService | undefined => {
    const container = configuration(name);
    const volume = configuration(`${name}-data`);
    if (!container || !volume) return undefined;
    return { image: text(container.image), containerName: text(container.name), volumeName: text(volume.name),
      publicPort: number(container.publicPort), adminPort: number(container.adminPort) };
  };
  const kratos = service('kratos'), hydra = service('hydra'), ready = configuration('ready');
  if (!kratos || !ready) throw new Error('LOCAL_ORY_NATIVE_CONTRIBUTION_INVALID');
  const allocation: ApplicationLocalOryAllocation = { implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, context: text(ready.context),
    artifactDirectory: text(ready.artifactDirectory), kratos, ...(hydra ? { hydra } : {}) };
  const expected = applicationLocalOryContributor([allocation]).contribute(implementation, []);
  if (canonicalJsonV1String(expected) !== canonicalJsonV1String(contribution)) throw new Error('LOCAL_ORY_NATIVE_CONTRIBUTION_INVALID');
  return snapshotApplicationLocalOryAllocation(allocation);
}

/** Exact, frozen copy of an allocation; refuses unpinned images, unsafe names, ports or directories. */
export function snapshotApplicationLocalOryAllocation(value: ApplicationLocalOryAllocation): ApplicationLocalOryAllocation {
  const keys = (candidate: object, required: readonly string[], optional: readonly string[] = []) =>
    Object.keys(candidate).every(key => required.includes(key) || optional.includes(key)) && required.every(key => Object.hasOwn(candidate, key));
  const service = (candidate: ApplicationLocalOryService | undefined, image: string): ApplicationLocalOryService => {
    if (!candidate || typeof candidate !== 'object' || !keys(candidate, ['image', 'containerName', 'volumeName', 'publicPort', 'adminPort'])
      || candidate.image !== image || !isLocalPhysicalName(candidate.containerName) || !isLocalPhysicalName(candidate.volumeName)
      || !isLocalPort(candidate.publicPort) || !isLocalPort(candidate.adminPort) || candidate.publicPort === candidate.adminPort) {
      throw new Error('LOCAL_ORY_PHYSICAL_ALLOCATION_INVALID');
    }
    return Object.freeze({ image: candidate.image, containerName: candidate.containerName, volumeName: candidate.volumeName,
      publicPort: candidate.publicPort, adminPort: candidate.adminPort });
  };
  if (!value || typeof value !== 'object' || !keys(value, ['implementationId', 'configurationDigest', 'context', 'artifactDirectory', 'kratos'], ['hydra'])
    || typeof value.implementationId !== 'string' || !value.implementationId
    || !isLocalSha256Digest(value.configurationDigest)
    || !isLocalContextName(value.context)
    || !isLocalArtifactDirectory(value.artifactDirectory, { requireNormalizedSegments: true, disallowComma: true })) throw new Error('LOCAL_ORY_PHYSICAL_ALLOCATION_INVALID');
  const kratos = service(value.kratos, localOryKratosImage);
  const hydra = value.hydra === undefined ? undefined : service(value.hydra, localOryHydraImage);
  const names = [kratos, ...(hydra ? [hydra] : [])].flatMap(entry => [entry.containerName, `${entry.containerName}-migrate`, entry.volumeName]);
  const ports = [kratos, ...(hydra ? [hydra] : [])].flatMap(entry => [entry.publicPort, entry.adminPort]);
  if (new Set(names).size !== names.length || new Set(ports).size !== ports.length) throw new Error('LOCAL_ORY_PHYSICAL_ALLOCATION_INVALID');
  return Object.freeze({ implementationId: value.implementationId, configurationDigest: value.configurationDigest,
    context: value.context, artifactDirectory: value.artifactDirectory, kratos, ...(hydra ? { hydra } : {}) });
}

function resourceContribution(allocation: ApplicationLocalOryAllocation, deletion: 'retain' | 'delete'): ApplicationDeploymentContribution {
  const scope = localDockerScope(allocation.context);
  const node = createLocalExternalProviderNodeFactory({
    implementationId: allocation.implementationId,
    provider: { interface: 'IdentityProvider', implementation: 'alchemy-docker-local-ory', version: '1' },
    scope,
  });
  const nodes: ApplicationExternalProviderDeploymentNode[] = [];
  const edges: ApplicationDeploymentContribution['edges'][number][] = [];
  const claims: [ApplicationExternalProviderDeploymentNode, string][] = [];
  const containers: ApplicationExternalProviderDeploymentNode[] = [];
  for (const [name, service] of [['kratos', allocation.kratos], ['hydra', allocation.hydra]] as const) {
    if (!service) continue;
    const common = { context: allocation.context, service: name, image: service.image, artifactDirectory: allocation.artifactDirectory,
      dataPath: localOryDataPaths[name] };
    const volume = node(`${name}-data`, 'alchemy/Docker/Volume', { context: allocation.context, name: service.volumeName, driver: 'local' }, 'name', deletion);
    const migration = node(`${name}-migration`, 'alchemy/Local/OryMigration', { ...common, containerName: `${service.containerName}-migrate`,
      volumeName: service.volumeName }, 'ready');
    const container = node(name, 'alchemy/Docker/Container', { ...common, name: service.containerName,
      publicPort: service.publicPort, adminPort: service.adminPort,
      containerPublicPort: containerPorts[name].public, containerAdminPort: containerPorts[name].admin }, 'id');
    nodes.push(volume, { ...migration, inputs: { dataVolume: localOutputReference(volume, 'name') } },
      { ...container, inputs: { dataVolume: localOutputReference(volume, 'name'), migrated: localOutputReference(migration, 'ready') } });
    edges.push({ from: volume.id, to: migration.id, relationship: 'requiresOutput', output: 'name' },
      { from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' },
      { from: migration.id, to: container.id, relationship: 'requiresOutput', output: 'ready' });
    claims.push([volume, service.volumeName], [migration, `${service.containerName}-migrate`], [container, service.containerName]);
    containers.push(container);
  }
  const endpoints = applicationLocalOryEndpoints(allocation);
  const ready = node('ready', 'alchemy/Local/OryReadiness', { context: allocation.context, artifactDirectory: allocation.artifactDirectory,
    readinessUrls: [endpoints.kratosAdminUrl, ...(endpoints.hydraAdminUrl ? [endpoints.hydraAdminUrl] : [])].map(url => `${url}/health/ready`) }, 'ready');
  nodes.push({ ...ready, inputs: Object.fromEntries(containers.map(container => [container.id.slice(allocation.implementationId.length + 1), localOutputReference(container, 'id')])) });
  for (const container of containers) edges.push({ from: container.id, to: ready.id, relationship: 'requiresOutput', output: 'id' });
  claims.push([ready, `${allocation.kratos.containerName}/ready`]);
  const contribution: ApplicationDeploymentContribution = { nodes, edges,
    physicalClaims: claims.map(([resource, identity]) => ({ nodeId: resource.id, connectionDigest: scope.connectionDigest,
      resourceType: resource.spec.resourceType, identity })), compositionFragments: [] };
  canonicalJsonV1String(contribution);
  return contribution;
}
