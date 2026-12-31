import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  type ApplicationGraph,
  type ApplicationModelNode,
  type ApplicationProviderNode,
  type ApplicationSatelliteNode,
  type ApplicationSecretNode,
  applicationTransactionalDatabaseNodeId,
} from '@archimancy/core';
import {
  applicationSatelliteHubWorkloadName,
  compileApplicationSatelliteHubResources,
} from '@archimancy/deployment-compiler';
import type {
  ApplicationEksProductBindings,
  ApplicationFrameworkCredentialDependency,
  DeploymentJsonObject,
} from '@archimancy/deployment-contract';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { applicationKubernetesDatabaseEnvironment } from '../application-database-connection.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import {
  buildGeneratedNodeBundle,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import {
  generatedContainerEnvironment,
  type GeneratedEnvironmentContribution,
  type GeneratedEnvironmentEntry,
  secretKeyRefEnv,
} from '../generated-container-environment.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';

const DEFAULT_SATELLITE_HUB_RUNTIME_IMAGE =
  'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationSatelliteHubArtifact {
  readonly name: string;
  readonly nodeId: string;
  readonly satelliteName: string;
  readonly databaseConsumerNodeIds: readonly string[];
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: `sha256:${string}`;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly DeploymentJsonObject[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
}

export interface EmitGeneratedApplicationSatelliteHubsOptions {
  readonly graph: ApplicationGraph;
  readonly entrypoint: string;
  readonly outDir: string;
  readonly namespace?: string;
  readonly productBindings?: ApplicationEksProductBindings;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly packRetainedRuntime?: boolean;
}

function normalizeDnsLabelSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '') || 'secret';
}

function nearestPackageRoot(startDirectory: string): string | undefined {
  let current = resolve(startDirectory);
  for (;;) {
    if (existsSync(join(current, 'package.json'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function resolveSatelliteHubEntrypoint(applicationEntrypoint: string, satellite: ApplicationSatelliteNode): string {
  const configured = satellite.entrypoint;
  if (!configured) {
    throw new Error(`Satellite hub ${JSON.stringify(satellite.name)} requires an entrypoint to emit a container workload.`);
  }
  if (isAbsolute(configured)) {
    if (existsSync(configured)) return configured;
    throw new Error(`Satellite hub ${JSON.stringify(satellite.name)} entrypoint does not exist: ${configured}`);
  }
  const appDir = dirname(resolve(applicationEntrypoint));
  const candidates: string[] = [resolve(appDir, configured)];
  const pkgRoot = nearestPackageRoot(appDir);
  if (pkgRoot) candidates.push(resolve(pkgRoot, configured));
  candidates.push(resolve(process.cwd(), configured));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Satellite hub ${JSON.stringify(satellite.name)} entrypoint ${JSON.stringify(configured)} could not be resolved (checked ${candidates.join(', ')}).`,
  );
}

function resolveSatelliteDatabaseProviderId(
  graph: ApplicationGraph,
  databaseId: string,
): string | undefined {
  const providers = graph.nodes.filter(
    (node): node is ApplicationProviderNode<'TransactionalDatabase'> =>
      node.kind === 'provider' && node.interface === 'TransactionalDatabase' && !node.config?.qualification,
  );
  const directProvider = providers.find(
    (provider) =>
      provider.id === databaseId
      || provider.name === databaseId
      || provider.id.endsWith(`.${databaseId}`),
  );
  if (directProvider) return applicationTransactionalDatabaseNodeId(graph, directProvider.id) ?? directProvider.id;

  for (const node of graph.nodes) {
    if (node.kind === 'model' && node.database && node.native?.artifact.database === databaseId) {
      const resolved = applicationTransactionalDatabaseNodeId(graph, node.database.nodeId);
      if (resolved) return resolved;
    }
  }

  if ((databaseId === 'primary' || databaseId === 'default') && providers.length === 1) {
    const sole = providers[0]?.id;
    return sole ? (applicationTransactionalDatabaseNodeId(graph, sole) ?? sole) : undefined;
  }
  return undefined;
}

function satelliteDatabaseEnvironmentAndConsumers(
  graph: ApplicationGraph,
  satellite: ApplicationSatelliteNode,
  namespace: string,
  productBindings?: ApplicationEksProductBindings,
): {
  readonly env: readonly GeneratedEnvironmentEntry[];
  readonly databaseConsumerNodeIds: readonly string[];
} {
  const databaseId = satellite.databaseNodeId;
  if (!databaseId) return { env: [], databaseConsumerNodeIds: [] };

  const envName = satellite.databaseEnvName ?? 'DATABASE_URL';
  const providerId = resolveSatelliteDatabaseProviderId(graph, databaseId);

  const productDatabase = productBindings?.databases.find(
    (database) => database.id === databaseId || (providerId !== undefined && providerId.endsWith(`.${database.id}`)),
  );
  let env: readonly GeneratedEnvironmentEntry[];
  if (productDatabase) {
    env = [secretKeyRefEnv(envName, productDatabase.connectionSecret.name, productDatabase.connectionSecret.key, false)];
  } else if (providerId) {
    env = applicationKubernetesDatabaseEnvironment(
      graph,
      namespace,
      providerId,
      envName,
      `Satellite hub ${satellite.name}`,
    );
  } else {
    throw new Error(
      `Satellite hub ${JSON.stringify(satellite.name)} declares database ${JSON.stringify(databaseId)}, but no matching TransactionalDatabase provider was found in graph ${JSON.stringify(graph.metadata.name)}.`,
    );
  }

  const databaseConsumerNodeIds = [
    ...new Set(
      graph.nodes
        .filter((node): node is ApplicationModelNode =>
          node.kind === 'model'
          && node.native?.kind === 'drizzle-table'
          && Boolean(node.runtime?.nativeRelational)
          && Boolean(node.database)
          && (
            node.native?.artifact.database === databaseId
            || (providerId !== undefined && applicationTransactionalDatabaseNodeId(graph, node.database?.nodeId ?? '') === providerId)
          ),
        )
        .map((node) => node.id),
    ),
  ].sort();

  return { env, databaseConsumerNodeIds };
}

function satelliteGraphSecretEnvironment(
  graph: ApplicationGraph,
  namespace: string,
  productBindings?: ApplicationEksProductBindings,
): readonly GeneratedEnvironmentEntry[] {
  const secrets = graph.nodes
    .filter((node): node is ApplicationSecretNode => node.kind === 'secret' && typeof node.env === 'string' && node.env.length > 0)
    .sort((left, right) => (left.env ?? '').localeCompare(right.env ?? '') || left.name.localeCompare(right.name));

  const entries: GeneratedEnvironmentEntry[] = [];
  for (const secret of secrets) {
    if (!secret.env) continue;
    if (secret.namespace && secret.namespace !== namespace) continue;
    const productSecret = productBindings?.secrets?.find(
      (candidate) => candidate.id === secret.name || candidate.name === secret.name || candidate.name === secret.secretName,
    );
    const generatedSecretName = secret.generatedResources[0]?.resource?.name;
    const secretName = secret.secretName
      ?? productSecret?.name
      ?? generatedSecretName
      ?? `${normalizeDnsLabelSegment(secret.name)}-secret`;
    entries.push(secretKeyRefEnv(secret.env, secretName, secret.key, false));
  }
  return entries;
}

/**
 * Bundles declared `application.satellite(..., { entrypoint })` hubs into
 * immutable OCI image artifacts with compiled Kubernetes Deployment/Service/
 * ServiceAccount/HTTPRoute resources, database secret env, and declared Secret
 * env projections.
 */
export async function emitGeneratedApplicationSatelliteHubs(
  options: EmitGeneratedApplicationSatelliteHubsOptions,
): Promise<readonly GeneratedApplicationSatelliteHubArtifact[]> {
  const executionTarget = options.executionTarget ?? 'kubernetes';
  if (executionTarget !== 'kubernetes') return [];

  const satellites = options.graph.nodes
    .filter((node): node is ApplicationSatelliteNode => node.kind === 'satellite' && Boolean(node.entrypoint))
    .sort((left, right) => left.name.localeCompare(right.name));
  if (satellites.length === 0) return [];

  const namespace = options.namespace ?? options.productBindings?.namespace ?? options.graph.metadata.namespace ?? 'default';
  const graphSecretEnv = satelliteGraphSecretEnvironment(options.graph, namespace, options.productBindings);
  const results: GeneratedApplicationSatelliteHubArtifact[] = [];

  for (const satellite of satellites) {
    const workloadName = applicationSatelliteHubWorkloadName(options.graph.metadata.name, satellite.name);
    const artifactDir = join(options.outDir, workloadName);
    await mkdir(artifactDir, { recursive: true });

    const resolvedEntrypoint = resolveSatelliteHubEntrypoint(options.entrypoint, satellite);
    const sourcePath = join(artifactDir, 'satellite-hub.mjs');
    const sourceMapPath = `${sourcePath}.map`;
    const manifestPath = join(artifactDir, 'satellite-hub.manifest.json');
    const metafilePath = join(artifactDir, 'satellite-hub.esbuild-meta.json');

    const metadataPlugin = handlerSourceMetadataPlugin(options.entrypoint, {
      includeMaintainedPackages: false,
      runtimeGraph: options.graph,
    });
    const bundleResult = await buildGeneratedNodeBundle({
      entryPoint: resolvedEntrypoint,
      outfile: sourcePath,
      applicationEntrypoint: options.entrypoint,
      resolveEntrypoint: true,
      lineLimit: 160,
      plugins: [
        metadataPlugin,
        nativeRuntimePackagePlugin(executionTarget, options.entrypoint, true),
        archimancyWorkspaceSourcePlugin(),
      ],
    });
    if (!bundleResult.metafile) {
      throw new Error(`Satellite hub ${JSON.stringify(satellite.name)} bundle produced no esbuild metafile.`);
    }

    const databaseWiring = satelliteDatabaseEnvironmentAndConsumers(
      options.graph,
      satellite,
      namespace,
      options.productBindings,
    );
    const explicitSecretEnv: GeneratedEnvironmentEntry[] = Object.entries(satellite.secretEnv ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([envName, binding]) => secretKeyRefEnv(envName, binding.secretName, binding.key, binding.optional));

    const lakehouseEnv: GeneratedEnvironmentEntry[] = satellite.lakehouse && options.productBindings?.lakehouse
      ? [
          { name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: options.productBindings.lakehouse.tableBucketArn },
          { name: 'ARCHIMANCY_ICEBERG_CATALOG_REGION', value: options.productBindings.lakehouse.region },
          { name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: options.productBindings.lakehouse.namespace },
          { name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: options.productBindings.lakehouse.endpoint },
        ]
      : [];

    const envContributions: GeneratedEnvironmentContribution[] = [
      ['declared database binding', databaseWiring.env],
      ['declared application secrets', graphSecretEnv],
      ['declared satellite secretEnv', explicitSecretEnv],
      ['declared lakehouse binding', lakehouseEnv],
    ];
    // typecast: generatedContainerEnvironment entries are Kubernetes env JSON objects matching DeploymentJsonObject.
    const extraEnv = generatedContainerEnvironment(`satellite hub ${workloadName}`, envContributions) as readonly DeploymentJsonObject[];

    const finalized = await finalizeGeneratedWorkerArtifact({
      graphName: options.graph.metadata.name,
      workloadName,
      role: 'satellite-hub',
      artifactDir,
      sourcePath,
      sourceMapPath,
      entrypoint: '/app/satellite-hub.mjs',
      baseImage: DEFAULT_SATELLITE_HUB_RUNTIME_IMAGE,
      metafile: bundleResult.metafile,
      manifestPath,
      metafilePath,
      packRetainedRuntime: Boolean(options.packRetainedRuntime),
      buildResources: ({ container }) => {
        const isPublic = satellite.exposure?.visibility === 'public';
        const publicGateway = options.productBindings?.publicGateway;
        return compileApplicationSatelliteHubResources({
          graph: options.graph,
          namespace,
          satelliteNames: [satellite.name],
          image: container.image,
          command: container.command,
          ...(options.productBindings ? {
            hostname: options.productBindings.hostname,
            gatewayName: isPublic ? 'public' : options.productBindings.gateway.name,
            gatewayNamespace: isPublic && publicGateway ? publicGateway.namespace : options.productBindings.gateway.namespace,
            ...(isPublic
              ? {
                  ...(publicGateway?.listener ? { gatewaySectionName: publicGateway.listener } : {}),
                  allowedPublicHostnames: publicGateway ? publicGateway.allowedPublicHostnames : null,
                  ...(publicGateway?.protectedDomain ? { protectedDomain: publicGateway.protectedDomain } : {}),
                }
              : {
                  gatewaySectionName: options.productBindings.gateway.listener,
                }),
          } : {}),
          extraEnv,
        }).flatMap((compiled) => compiled.resources);
      },
      buildManifest: ({ container, digest, sizeBytes, resources }) => ({
        apiVersion: 'archimancy.satelliteHub/v1alpha1',
        kind: 'GeneratedApplicationSatelliteHub',
        metadata: { name: workloadName },
        spec: {
          graph: options.graph.metadata.name,
          satellite: satellite.name,
          nodeId: satellite.id,
          httpPort: satellite.httpPort,
          ...(satellite.brokerPort !== undefined ? { brokerPort: satellite.brokerPort } : {}),
          databaseConsumerNodeIds: databaseWiring.databaseConsumerNodeIds,
          runtime: {
            entrypoint: sourcePath,
            sourceMap: sourceMapPath,
            digest,
            sizeBytes,
            distribution: 'ociImage',
            packageManagerAtStartup: false,
            image: container.image,
            baseImage: container.baseImage,
            command: container.command,
          },
          container,
          resources: resources.map(({ apiVersion, kind, metadata }) => ({ apiVersion, kind, metadata })),
        },
      }),
    });

    results.push({
      name: workloadName,
      nodeId: satellite.id,
      satelliteName: satellite.name,
      databaseConsumerNodeIds: databaseWiring.databaseConsumerNodeIds,
      sourcePath,
      sourceMapPath,
      manifestPath,
      metafilePath,
      digest: finalized.digest,
      sizeBytes: finalized.sizeBytes,
      container: finalized.container,
      resources: finalized.resources,
      frameworkCredentials: finalized.frameworkCredentials,
    });
  }

  return results;
}
