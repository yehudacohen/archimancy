import { digestApplicationDeploymentValue } from './serialization.js';
import type { ApplicationDeploymentNode, ApplicationExternalProviderDeploymentNode } from './types.js';

/**
 * A deploy-owned, monotonically increasing number that orders operation
 * catalog activations by deploy. Every process a deploy starts carries the
 * intent the deploy issued for its catalog revision, so a restarted process of
 * an earlier deploy cannot make its older revision active again, while a
 * deliberate rollback (a newer deploy of an earlier revision) can.
 */
export const applicationOperationCatalogActivationIntentEnvironment =
  'ARCHIMANCY_OPERATION_CATALOG_ACTIVATION_INTENT';
/**
 * How a deployed process treats its operation catalog. `verify` means its
 * deploy activates the catalog in a step before the rollout: the process
 * serves the revision once it is active and never stages or activates it.
 * Without the variable a process activates its own catalog (Local).
 */
export const applicationOperationCatalogActivationEnvironment = 'ARCHIMANCY_OPERATION_CATALOG_ACTIVATION';
export type ApplicationOperationCatalogActivationMode = 'activate' | 'verify';
export const applicationOperationCatalogActivationIntentNodeId = 'operations.catalog-activation-intent';
export const applicationOperationCatalogActivationIntentImplementation = 'alchemy-operation-catalog-activation-intent';
export const applicationOperationCatalogActivationIntentResourceType = 'operationCatalogActivationIntent';
export const applicationOperationCatalogActivationIntentOutput = 'sequence';

export interface ApplicationOperationCatalogActivationIntent {
  readonly revision: string;
  /** Decimal integer, so the value binds directly into a container environment. */
  readonly sequence: string;
}

/**
 * The intent for `revision`: unchanged while the deploy keeps shipping the same
 * revision (no workload restarts), otherwise newer than every intent issued
 * before it.
 */
export function nextApplicationOperationCatalogActivationIntent(
  previous: ApplicationOperationCatalogActivationIntent | undefined,
  revision: string,
  nowMs: number,
): ApplicationOperationCatalogActivationIntent {
  if (!revision.trim()) throw new Error('An operation catalog activation intent requires a catalog revision.');
  if (previous && previous.revision === revision && isIntentSequence(previous.sequence)) return previous;
  const floor = previous && isIntentSequence(previous.sequence) ? Number(previous.sequence) + 1 : 0;
  return { revision, sequence: String(Math.max(Math.trunc(nowMs), floor)) };
}

export function applicationOperationCatalogActivationIntentNode(input: {
  readonly revision: string;
  readonly connectionDigest: string;
  readonly namespace?: string;
}): ApplicationExternalProviderDeploymentNode {
  const configuration = { revision: input.revision };
  return {
    id: applicationOperationCatalogActivationIntentNodeId,
    kind: 'externalProvider',
    contractVersion: 1,
    source: {},
    provider: {
      interface: 'OperationCatalogActivationIntent',
      implementation: applicationOperationCatalogActivationIntentImplementation,
      version: '1',
    },
    scope: {
      connectionDigest: input.connectionDigest,
      ...(input.namespace ? { namespace: input.namespace } : {}),
    },
    capabilities: { strategies: ['direct', 'kro'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration),
    inputs: {},
    outputs: [{
      name: applicationOperationCatalogActivationIntentOutput,
      type: 'string',
      sensitivity: 'public',
      persistence: 'state',
    }],
    lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly' },
    spec: {
      resourceType: applicationOperationCatalogActivationIntentResourceType,
      controller: 'archimancy-alchemy-operation-catalog-activation-intent/v1',
      configuration,
    },
  };
}

export function isApplicationOperationCatalogActivationIntentNode(
  node: ApplicationDeploymentNode,
): node is ApplicationExternalProviderDeploymentNode {
  return node.kind === 'externalProvider'
    && node.provider.implementation === applicationOperationCatalogActivationIntentImplementation
    && node.spec.resourceType === applicationOperationCatalogActivationIntentResourceType;
}

export function applicationOperationCatalogActivationIntentRevision(
  node: ApplicationExternalProviderDeploymentNode,
): string {
  const configuration = node.spec.configuration;
  const revision = configuration !== null && typeof configuration === 'object' && !Array.isArray(configuration)
    ? Reflect.get(configuration, 'revision')
    : undefined;
  if (typeof revision !== 'string' || !revision.trim()) {
    throw new Error(`Deployment node ${node.id} does not name an operation catalog revision.`);
  }
  return revision;
}

export const applicationOperationCatalogActivationNodeId = 'operations.catalog-activation';
export const applicationOperationCatalogActivationImplementation = 'alchemy-operation-catalog-activation';
export const applicationOperationCatalogActivationResourceType = 'operationCatalogActivation';

/** A compiled document the deploy reads, by its path in the compile output and its file digest. */
export interface ApplicationOperationCatalogActivationDocument {
  readonly path: string;
  readonly digest: string;
}

export interface ApplicationOperationCatalogActivationConfiguration {
  readonly revision: string;
  readonly catalog: ApplicationOperationCatalogActivationDocument;
  readonly authorityManifest?: ApplicationOperationCatalogActivationDocument;
  /** The retained migration artifacts whose databases hold the operation authority. */
  readonly databases: readonly string[];
}

/**
 * The deploy step that activates the operation catalog in each application
 * database after its migration and before the rollout. Its output is the
 * activation intent it activated with, which every workload of the deploy
 * carries, so no workload starts before the step succeeded and a refusal
 * stops the deploy while the earlier workloads keep serving.
 */
export function applicationOperationCatalogActivationNode(input: ApplicationOperationCatalogActivationConfiguration & {
  readonly connectionDigest: string;
  readonly namespace?: string;
}): ApplicationExternalProviderDeploymentNode {
  const configuration = activationConfiguration(input);
  return {
    id: applicationOperationCatalogActivationNodeId,
    kind: 'externalProvider',
    contractVersion: 1,
    source: {},
    provider: {
      interface: 'OperationCatalogActivation',
      implementation: applicationOperationCatalogActivationImplementation,
      version: '1',
    },
    scope: {
      connectionDigest: input.connectionDigest,
      ...(input.namespace ? { namespace: input.namespace } : {}),
    },
    capabilities: { strategies: ['direct', 'kro'], alchemy: true },
    // Compile output paths differ between hosts; the deployed content is the digests.
    configurationDigest: digestApplicationDeploymentValue({
      revision: configuration.revision,
      catalog: configuration.catalog.digest,
      ...(configuration.authorityManifest ? { authorityManifest: configuration.authorityManifest.digest } : {}),
      databases: configuration.databases,
    }),
    inputs: {},
    outputs: [{
      name: applicationOperationCatalogActivationIntentOutput,
      type: 'string',
      sensitivity: 'public',
      persistence: 'state',
    }],
    lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' },
    spec: {
      resourceType: applicationOperationCatalogActivationResourceType,
      controller: 'archimancy-alchemy-operation-catalog-activation/v1',
      configuration: {
        revision: configuration.revision,
        catalog: { ...configuration.catalog },
        ...(configuration.authorityManifest ? { authorityManifest: { ...configuration.authorityManifest } } : {}),
        databases: [...configuration.databases],
      },
    },
  };
}

export function isApplicationOperationCatalogActivationNode(
  node: ApplicationDeploymentNode,
): node is ApplicationExternalProviderDeploymentNode {
  return node.kind === 'externalProvider'
    && node.provider.implementation === applicationOperationCatalogActivationImplementation
    && node.spec.resourceType === applicationOperationCatalogActivationResourceType;
}

/** A deploy-state node of the operation catalog: its activation intent or its activation step. */
export function isApplicationOperationCatalogStateNode(
  node: ApplicationDeploymentNode,
): node is ApplicationExternalProviderDeploymentNode {
  return isApplicationOperationCatalogActivationIntentNode(node) || isApplicationOperationCatalogActivationNode(node);
}

export function applicationOperationCatalogActivationConfiguration(
  node: ApplicationExternalProviderDeploymentNode,
): ApplicationOperationCatalogActivationConfiguration {
  const value = node.spec.configuration;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Deployment node ${node.id} has no operation catalog activation configuration.`);
  }
  const document = (field: string) => {
    const entry = Reflect.get(value, field);
    if (entry === undefined) return undefined;
    const path = entry !== null && typeof entry === 'object' ? Reflect.get(entry, 'path') : undefined;
    const digest = entry !== null && typeof entry === 'object' ? Reflect.get(entry, 'digest') : undefined;
    if (typeof path !== 'string' || typeof digest !== 'string') {
      throw new Error(`Deployment node ${node.id} names an invalid ${field} document.`);
    }
    return { path, digest };
  };
  const databases = Reflect.get(value, 'databases');
  const catalog = document('catalog');
  const authorityManifest = document('authorityManifest');
  const revision = Reflect.get(value, 'revision');
  return activationConfiguration({
    revision: typeof revision === 'string' ? revision : '',
    catalog: catalog ?? { path: '', digest: '' },
    ...(authorityManifest ? { authorityManifest } : {}),
    databases: Array.isArray(databases) ? databases.map(database => typeof database === 'string' ? database : '') : [],
  });
}

function activationConfiguration(
  input: ApplicationOperationCatalogActivationConfiguration,
): ApplicationOperationCatalogActivationConfiguration {
  const digest = /^sha256:[0-9a-f]{64}$/u;
  const documentValid = (document: ApplicationOperationCatalogActivationDocument) =>
    document.path.trim().length > 0 && digest.test(document.digest);
  if (!input.revision.trim() || !documentValid(input.catalog)
    || (input.authorityManifest !== undefined && !documentValid(input.authorityManifest))
    || input.databases.length === 0 || input.databases.some(database => !database.trim())
    || new Set(input.databases).size !== input.databases.length) {
    throw new Error('An operation catalog activation requires a revision, its catalog and authority documents by path and sha256 digest, and the distinct databases it activates in.');
  }
  return {
    revision: input.revision,
    catalog: { path: input.catalog.path, digest: input.catalog.digest },
    ...(input.authorityManifest ? { authorityManifest: { path: input.authorityManifest.path, digest: input.authorityManifest.digest } } : {}),
    databases: [...input.databases].sort(),
  };
}

function isIntentSequence(value: string): boolean {
  return /^(0|[1-9][0-9]{0,15})$/u.test(value) && Number.isSafeInteger(Number(value));
}
