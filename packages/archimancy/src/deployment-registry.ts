import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import type {
  ApplicationContainerRegistryEndpoint,
  ApplicationContainerRegistryProvider,
  ApplicationContainerRegistrySecretRef,
} from './application-providers.js';
import {
  canonicalApplicationContainerRegistryOrigin,
  isApplicationContainerRegistryProvider,
} from './application-providers.js';

export type {
  ApplicationContainerRegistryCredentialSecret,
  ApplicationContainerRegistryEndpoint,
  ApplicationContainerRegistryProvider,
} from './application-providers.js';

/** Deployment-host coordinates for the one registry selected by an Application graph. */
export interface ResolvedApplicationContainerRegistry {
  readonly provider: ApplicationContainerRegistryProvider;
  readonly origin?: string;
  readonly pullOrigin?: string;
  readonly deploymentRepositoryPrefix?: string;
  readonly repositoryPrefix?: string;
  readonly remote: boolean;
  readonly pullSecretName?: string;
  readonly pullSecret?: ApplicationContainerRegistrySecretRef;
}

export function applicationContainerRegistryFromGraph(
  graph: ApplicationGraph,
): ApplicationContainerRegistryProvider {
  const declared = graph.nodes.filter(
    (node): node is ApplicationProviderNode<'ContainerRegistry'> =>
      node.kind === 'provider' && node.interface === 'ContainerRegistry',
  );
  const candidates = declared.filter(
    (node) =>
      !node.config?.qualification
      || typeof node.config.qualification !== 'object'
      || Array.isArray(node.config.qualification),
  );
  if (declared.length === 0) {
    throw new Error(
      'ApplicationGraph has no selected ContainerRegistry provider. Bind ContainerRegistry.local(), .oci(), or .harbor() in the selected Kubernetes profile; an implicit OrbStack registry is not deployment authority.',
    );
  }
  if (candidates.length === 0) {
    throw new Error(
      'ApplicationGraph declares named ContainerRegistry providers but no unqualified application default. Bind the selected registry with app.provide(ContainerRegistry, binding).',
    );
  }
  if (candidates.length > 1) {
    throw new Error('ApplicationGraph declares more than one unqualified ContainerRegistry provider.');
  }
  const provider = candidates[0]?.config?.containerRegistry;
  if (!isApplicationContainerRegistryProvider(provider)) {
    throw new Error('ApplicationGraph ContainerRegistry provider is missing its validated deployment contract.');
  }
  return provider;
}

export async function resolveApplicationContainerRegistry(
  provider: ApplicationContainerRegistryProvider,
  resolveNodePort: (
    endpoint: Extract<ApplicationContainerRegistryEndpoint, { readonly kind: 'kubernetes-node-port' }>,
  ) => Promise<string>,
): Promise<ResolvedApplicationContainerRegistry> {
  if (provider.kind === 'orbstack-container-registry') {
    return { provider, remote: false };
  }
  if (provider.kind === 'ecr') {
    throw new Error('ContainerRegistry.ecr(...) is resolved by the native AWS deployment backend, not by a Kubernetes/OCI registry endpoint resolver.');
  }
  if (!provider.endpoint) {
    throw new Error(`ContainerRegistry ${provider.kind} has no publication endpoint.`);
  }
  const endpoint = provider.endpoint;
  const pullHost = endpoint.pullHost;
  if ((pullHost !== undefined && typeof pullHost !== 'string')
    || (endpoint.kind === 'kubernetes-node-port' && endpoint.publishHost !== undefined
      && typeof endpoint.publishHost !== 'string')) {
    throw new Error('ContainerRegistry origin and host configuration must be materialized by the selected implementation plan before endpoint resolution.');
  }
  const resolvedOrigin = endpoint.kind === 'origin'
    ? endpoint.origin
    : await resolveNodePort(endpoint);
  if (typeof resolvedOrigin !== 'string') {
    throw new Error('ContainerRegistry origin configuration must be materialized by the selected implementation plan before endpoint resolution.');
  }
  const origin = canonicalApplicationContainerRegistryOrigin(resolvedOrigin);
  const pullOrigin = canonicalApplicationContainerRegistryOrigin(
    endpoint.kind === 'kubernetes-node-port' && pullHost
      ? `${endpoint.protocol}://${pullHost}:${endpoint.port}`
      : endpoint.kind === 'origin' && pullHost
        ? registryOriginWithPullHost(origin, pullHost)
      : origin,
  );
  const pullSecretName = provider.pullSecret?.name;
  return {
    provider,
    origin,
    pullOrigin,
    remote: true,
    ...(provider.kind === 'harbor-container-registry'
      ? { repositoryPrefix: provider.project }
      : provider.repositoryPrefix
        ? { repositoryPrefix: provider.repositoryPrefix }
        : {}),
    ...(pullSecretName ? { pullSecretName } : {}),
    ...(provider.pullSecret ? { pullSecret: provider.pullSecret } : {}),
  };
}

function registryOriginWithPullHost(origin: string, pullHost: string): string {
  const publication = new URL(origin);
  const candidate = new URL(`${publication.protocol}//${pullHost}${publication.port ? `:${publication.port}` : ''}`);
  if (candidate.port !== publication.port || candidate.username || candidate.password
    || candidate.pathname !== '/' || candidate.search || candidate.hash) {
    throw new Error('ContainerRegistry pullHost must select only a node-visible host for the same registry port.');
  }
  return candidate.origin;
}
