import { kubernetesSubdomainName } from '../kubernetes-naming.js';
import { generatedAwaitHttpServerListenSource, generatedCloseServerSource, generatedHealthProbeServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSource, generatedSignalHandlersSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { applicationNatsConnectionSecret, applicationNatsCredentialEnvironment, type ApplicationNatsConnectionSecret } from '../application-nats-credentials.js';
// typecast-file-boundary: Validated graph configuration becomes generated runtime and Kubernetes JSON at this compiler boundary.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApplicationGraph, ApplicationLakehousePublicationNode, ApplicationProviderNode } from '@archimancy/core';
import { type ApplicationEventConsumerDependency, type ApplicationFrameworkCredentialDependency, type ApplicationRuntimeArtifact, type ApplicationRuntimeEndpointDependency, applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { generatedCallbackFactoryModule } from '../application-callback-module.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { applicationEventLogTransportSelection, generatedApplicationEventLogServersSource, generatedRivetEventLogTopologyOptionsSource } from '../application-event-log-runtime-source.js';
import { applicationFrameworkCredentialDependencies } from '../application-framework-credentials.js';
import { applicationGraphBooleanCondition, applicationGraphInterpolate, applicationGraphJsonStringArray, applicationGraphStringValue } from '../application-installation-values.js';
import { jetStreamConsumerName } from '../application-nats-naming.js';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import { applicationGraphHasObservabilityRuntime, generatedApplicationTelemetryImports, generatedApplicationTelemetryRuntimeSource } from '../application-observability-runtime-source.js';
import { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';
import { collectGeneratedBuildInputs, writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { localGeneratedArtifactMemo } from '../bundling/local-artifact-build-memo.js';
import { build } from '../bundling/observed-esbuild.js';
import {
  buildGeneratedNodeBundle,
  buildGeneratedNodeBundleOptions,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { localLakehouseHostForwarderSource } from './local-host-forwarder.js';
import { withNodeHeapCeiling } from '../application-workload-resources.js';
import { generatedContainerEnvironment, type GeneratedEnvironmentContribution, secretKeyRefEnv } from '../generated-container-environment.js';

const runtimeImage = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationLakehousePublisherArtifact {
  /** Event-to-dataset publisher runtime has no transactional database consumer. */
  readonly databaseConsumerNodeIds: readonly string[];
  readonly name: string;
  readonly publicationId: string;
  readonly eventConsumer: ApplicationEventConsumerDependency;
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly localSourcePath: string;
  readonly localSourceMapPath: string;
  readonly localDigest: `sha256:${string}`;
  readonly localSizeBytes: number;
  readonly localReadiness: { readonly path: string; readonly port: number };
  readonly manifestPath: string;
  readonly digest: `sha256:${string}`;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationLakehousePublisherResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  readonly localFrameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  readonly localRuntimeEndpoints: readonly ApplicationRuntimeEndpointDependency[];
  readonly localRequiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
}

export interface GeneratedApplicationLakehousePublisherResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
}

interface DatasetConfiguration {
  readonly kind: 'duckdb-dataset' | 's3-dataset' | 'object-storage-dataset' | 'iceberg-dataset';
  readonly targets?: readonly ('local' | 'aws-local' | 'aws' | 'kubernetes')[];
  readonly root?: string;
  readonly bucket?: string;
  readonly prefix?: string;
  readonly region?: string;
  readonly catalog?: string;
  readonly icebergCatalog?: Readonly<Record<string, unknown>>;
  readonly icebergEngine?: Readonly<Record<string, unknown>>;
  readonly schemaRevision: string;
  readonly cursorSecretEnvironment: string;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  readonly forceDeleteUnretainedData?: boolean;
  readonly storage?: Readonly<Record<string, unknown>>;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
}

type PublisherEventTransport =
  | { readonly kind: 'broker' }
  | {
      readonly kind: 'rivet';
      readonly retentionSeconds: number;
      readonly stream: string;
      readonly pool: string;
      readonly shards?: number;
      readonly lanes?: readonly string[];
    };

interface PublisherContract {
  readonly graph: ApplicationGraph;
  readonly publication: ApplicationLakehousePublicationNode & { readonly eventLog: NonNullable<ApplicationLakehousePublicationNode['eventLog']> };
  readonly eventLog: ApplicationProviderNode;
  readonly eventTransport: PublisherEventTransport;
  readonly qualification: string;
  readonly datasets: readonly DatasetConfiguration[];
  readonly namespace?: string;
  readonly servers: readonly string[];
  readonly stream: string;
  readonly streamResourceName: string;
  readonly provisionStream: boolean;
  readonly streamIncludeWhen?: string;
  readonly streamReplicas: number;
  readonly subjectPrefix: string;
  readonly consumer: string;
  readonly observability: boolean;
  readonly connectionSecret?: ApplicationNatsConnectionSecret;
}

export async function emitGeneratedApplicationLakehousePublishers(options: {
  readonly graph: ApplicationGraph;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly packRetainedRuntime?: boolean;
}): Promise<readonly GeneratedApplicationLakehousePublisherArtifact[]> {
  const publications = options.graph.nodes.filter((node): node is ApplicationLakehousePublicationNode => node.kind === 'lakehousePublication');
  if (publications.length === 0) return [];
  await mkdir(options.outDir, { recursive: true });
  const streams = new Set(options.graph.nodes.flatMap((node) =>
    node.kind === 'processor' && node.eventLog?.nodeId ? [node.eventLog.nodeId] : []));
  const artifacts: GeneratedApplicationLakehousePublisherArtifact[] = [];
  for (const publication of publications) {
    const eventLog = publication.eventLog;
    if (!eventLog) throw new Error(`Lakehouse publication ${publication.id} has no executable EventLog binding.`);
    const boundPublication = { ...publication, eventLog };
    const contract = publisherContract(options.graph, boundPublication, !streams.has(eventLog.nodeId));
    const executionTarget = options.executionTarget ?? 'kubernetes';
    if (!contract.datasets.some(({ targets }) =>
      !targets || targets.includes(executionTarget)
        || (executionTarget === 'aws-local' && targets.includes('aws')))) {
      continue;
    }
    streams.add(eventLog.nodeId);
    if (!shouldEmitLocalRuntimeArtifact('lakehouse', publication.id)) continue;
    artifacts.push(await emitPublisher(
      contract,
      options.outDir,
      options.entrypoint,
      options.packRetainedRuntime,
      executionTarget,
    ));
  }
  return artifacts;
}

async function emitPublisher(
  contract: PublisherContract,
  outDir: string,
  applicationEntrypoint: string,
  packRetainedRuntime: boolean | undefined,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): Promise<GeneratedApplicationLakehousePublisherArtifact> {
  const directory = join(outDir, contract.consumer);
  await mkdir(directory, { recursive: true });
  const transformModule = 'transform.generated';
  const partitionModule = contract.publication.partition ? 'partition.generated' : undefined;
  const generated = join(directory, 'publisher.cloud.generated.ts');
  const sourcePath = join(directory, 'publisher.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const localGenerated = join(directory, 'publisher.local.generated.ts');
  const localSourcePath = join(directory, 'publisher.local.mjs');
  const localSourceMapPath = `${localSourcePath}.map`;
  const manifestPath = join(directory, 'publisher.manifest.json');

  const hostOwners = contract.graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost'
    && node.implementation === 'managed-application-host' && objectConfig(node.config?.host).kind === 'managed-application-host');
  if (hostOwners.length > 1) throw new Error('LOCAL_LAKEHOUSE_OWNER_AMBIGUOUS');
  const localDataset = contract.datasets.find(candidate => !candidate.targets || candidate.targets.includes('local'));
  const hostOwner = localDataset?.kind === 'duckdb-dataset' ? hostOwners[0] : undefined;
  const localReaders = createApplicationRequiredNativeEnvironment();
  const localRuntimeEndpoints = hostOwner ? [{ nodeId: hostOwner.id, environmentName: applicationRuntimeEndpointEnvironmentName(hostOwner.id) }] : [];
  const { inputs } = await collectGeneratedBuildInputs(async () => {
    await writeGeneratedBuildInput(join(directory, `${transformModule}.ts`), generatedCallbackFactoryModule({
      source: contract.publication.transform.source,
      ...(contract.publication.transform.dependencies ? { dependencies: contract.publication.transform.dependencies } : {}),
      injectedIdentifiers: [],
      exportName: 'createCallback',
    }));
    if (contract.publication.partition && partitionModule) {
      await writeGeneratedBuildInput(join(directory, `${partitionModule}.ts`), generatedCallbackFactoryModule({
        source: contract.publication.partition.source,
        ...(contract.publication.partition.dependencies ? { dependencies: contract.publication.partition.dependencies } : {}),
        injectedIdentifiers: [],
        exportName: 'createCallback',
      }));
    }
    await writeGeneratedBuildInput(localGenerated, hostOwner ? localLakehouseHostForwarderSource({ publication: contract.publication,
      consumer: contract.consumer, observability: contract.observability, application: contract.graph.metadata.name, endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(hostOwner.id), readers: localReaders,
      eventTransport: contract.eventTransport.kind === 'rivet' ? { kind: 'rivet', retentionSeconds: contract.eventTransport.retentionSeconds } : { kind: 'broker' } })
      : publisherSource(contract, transformModule, partitionModule, 'local'));
  });
  const cloudTarget = executionTarget === 'aws' || executionTarget === 'aws-local' ? 'aws' : 'kubernetes';
  await writeFile(generated, publisherSource(contract, transformModule, partitionModule, cloudTarget));
  const cloudBuild = await buildGeneratedNodeBundle({
    entryPoint: generated,
    outfile: sourcePath,
    applicationEntrypoint,
    includeEsmGlobals: false,
    lineLimit: 120,
    disableTemplateLiterals: true,
    plugins: [nativeRuntimePackagePlugin(executionTarget, applicationEntrypoint, true), handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: contract.graph }), archimancyWorkspaceSourcePlugin()],
  });
  const metadataPlugin = handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: contract.graph });
  const localOptions = buildGeneratedNodeBundleOptions({
    entryPoint: localGenerated,
    outfile: localSourcePath,
    applicationEntrypoint,
    lineLimit: 120,
    disableTemplateLiterals: true,
    plugins: [nativeRuntimePackagePlugin('local', applicationEntrypoint), metadataPlugin, archimancyWorkspaceSourcePlugin()],
  });
  const memo = localGeneratedArtifactMemo(applicationEntrypoint, executionTarget);
  const cached = await memo?.({ options: localOptions, target: contract.consumer, metadataPlugin, generatedInputs: inputs,
    layout: { family: 'lakehouse-publishers', generatedEntry: 'publisher.local.generated.ts' } });
  const localBuild = cached ?? await build(localOptions);
  if (executionTarget === 'local') await writeFile(join(directory, 'publisher.local.esbuild-meta.json'), JSON.stringify(localBuild.metafile));
  const localSource = await readFile(localSourcePath);
  const localDigest = `sha256:${createHash('sha256').update(localSource).digest('hex')}` as const;
  const localReadiness = { path: '/ready', port: 53000 + Number.parseInt(createHash('sha256').update(contract.consumer).digest('hex').slice(0, 4), 16) % 9000 };
  const cursorCredentialOverrides = Object.fromEntries(contract.datasets.map(({ cursorSecretEnvironment }) => [cursorSecretEnvironment, 'cursor' as const]));
  const localFrameworkCredentials = applicationFrameworkCredentialDependencies(localSource.toString('utf8'), cursorCredentialOverrides);
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: contract.graph.metadata.name,
    workloadName: contract.consumer,
    role: 'lakehouse-publisher',
    artifactDir: directory,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/publisher.mjs',
    baseImage: runtimeImage,
    metafile: cloudBuild.metafile,
    manifestPath,
    packRetainedRuntime,
    credentialKindOverrides: cursorCredentialOverrides,
    buildResources: ({ container, digest }) => publisherResources(contract, container.image, digest),
    buildManifest: ({ container, digest, sizeBytes }) => ({
      apiVersion: 'archimancy.lakehousePublisher/v1alpha1', kind: 'GeneratedLakehousePublisher',
      metadata: { name: contract.consumer },
      spec: {
        graph: contract.graph.metadata.name,
        publication: contract.publication.id,
        sourceEvent: contract.publication.sourceContract,
        dataset: contract.publication.dataset,
        runtime: { source: sourcePath, digest, sizeBytes, image: container.image },
        localRuntime: { source: localSourcePath, digest: localDigest, sizeBytes: localSource.byteLength, readiness: localReadiness,
          frameworkCredentials: localFrameworkCredentials, runtimeEndpoints: localRuntimeEndpoints,
          ...(hostOwner ? { requiredNativeEnvironment: localReaders.manifest(), publicationOwner: { kind: 'application-host', nodeId: hostOwner.id } } : { publicationOwner: { kind: 'standalone-publisher' } }) },
        guarantees: { delivery: 'atLeastOnce', checkpoint: 'afterManifestReceipt', logicalDeduplication: 'source-frontier' },
      },
    }),
  });
  return { localFrameworkCredentials, localRuntimeEndpoints, ...(hostOwner ? { localRequiredNativeEnvironment: localReaders.manifest() } : {}), databaseConsumerNodeIds: [], eventConsumer: publisherEventConsumer(contract), name: contract.consumer, publicationId: contract.publication.id, sourcePath, sourceMapPath, localSourcePath, localSourceMapPath, localDigest, localSizeBytes: localSource.byteLength, localReadiness, manifestPath, digest: finalized.digest, sizeBytes: finalized.sizeBytes, container: finalized.container, resources: finalized.resources, frameworkCredentials: finalized.frameworkCredentials };
}

function publisherSource(
  contract: PublisherContract,
  transformModule: string,
  partitionModule: string | undefined,
  runtimeTarget: 'local' | 'kubernetes' | 'aws',
): string {
  const publication = contract.publication;
  const rivet = contract.eventTransport.kind === 'rivet' ? contract.eventTransport : undefined;
  const hasIceberg = contract.datasets.some((candidate) => candidate.kind === 'iceberg-dataset');
  const hasDuckDbIceberg = contract.datasets.some((candidate) =>
    candidate.kind === 'iceberg-dataset' && (stringValue(candidate.icebergEngine?.kind) || 'duckdb') === 'duckdb');
  const eventConsumerImport = rivet
    ? "import { startRivetEventConsumer } from '@archimancy/runtime-rivet/event-consumer';"
    : runtimeTarget === 'aws'
      ? "import { startKinesisEventConsumer } from '@archimancy/runtime-aws/kinesis';"
      : "import { startJetStreamEventConsumer } from '@archimancy/runtime-nats/event-consumer';";
  const lakehouseImports = [
    "import { executeApplicationLakehousePublication, installApplicationLakehousePublicationRuntimeResolver"
      + (runtimeTarget === 'kubernetes' ? ", createObjectStorageApplicationLakehouseRuntime" : "")
      + " } from '@archimancy/archimancy/lakehouse-runtime';",
    ...(hasIceberg
      ? ["import { createIcebergApplicationLakehouseRuntime, createIcebergRestCatalogClient, createIcebergS3ObjectStorage, createLocalDirectoryIcebergCatalog, createPolarsIcebergLakehouseEngine, createS3TablesIcebergRestCatalogClient } from '@archimancy/archimancy/lakehouse-iceberg-runtime';"]
      : []),
    ...(runtimeTarget === 'local'
      ? [
          "import { createDuckDbApplicationLakehouseRuntime } from '@archimancy/runtime-duckdb';",
          ...(hasDuckDbIceberg ? ["import { createDuckDbIcebergLakehouseEngine } from '@archimancy/runtime-duckdb/iceberg';"] : []),
        ]
      : runtimeTarget === 'aws'
        ? [
            "import { createAwsApplicationLakehouseDatasetRuntime } from '@archimancy/runtime-aws/lakehouse';",
            ...(hasDuckDbIceberg ? ["import { createDuckDbIcebergLakehouseEngine } from '@archimancy/runtime-duckdb/iceberg';"] : []),
          ]
        : [
            "import { createAwsApplicationLakehouseDatasetRuntime } from '@archimancy/runtime-aws/lakehouse';",
            "import { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';",
            ...(hasDuckDbIceberg ? ["import { createDuckDbIcebergLakehouseEngine } from '@archimancy/runtime-duckdb/iceberg';"] : []),
          ]),
    eventConsumerImport,
  ].join('\n');
  const icebergRuntimeBranch = hasIceberg ? `
async function createIcebergDatasetRuntime(selected, qualification, rowSchema, target) {
  const resolveConfig = (value, envFallback) => {
    if (envFallback && process.env[envFallback]) return process.env[envFallback];
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && value.kind === 'config' && typeof value.reference === 'string') {
      return requiredEnv(value.reference);
    }
    return '';
  };
  const resolveTableName = (value, qual) => {
    const scopedEnv = 'ARCHIMANCY_ICEBERG_TABLE_' + String(qual).toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
    if (process.env[scopedEnv]) return process.env[scopedEnv];
    const configured = resolveConfig(value);
    if (configured) return configured;
    if (process.env.ARCHIMANCY_ICEBERG_TABLE) return process.env.ARCHIMANCY_ICEBERG_TABLE;
    return qual;
  };
  const cfg = selected.icebergCatalog ?? { kind: 'local-directory' };
  let catalog;
  let namespace;
  let table;
  let remoteRegion;
  let remoteStorage;
  if (cfg.kind === 's3-tables') {
    const tableBucketArn = resolveConfig(cfg.tableBucketArn, 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN');
    const region = resolveConfig(cfg.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || '';
    const endpoint = resolveConfig(cfg.endpoint, 'ARCHIMANCY_ICEBERG_CATALOG_URI') || undefined;
    namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
    table = resolveTableName(cfg.table, qualification);
    catalog = createS3TablesIcebergRestCatalogClient({ tableBucketArn, region, ...(endpoint ? { endpoint } : {}) });
    remoteRegion = region || undefined;
    remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
  } else if (cfg.kind === 'rest') {
    const uri = resolveConfig(cfg.uri, 'ARCHIMANCY_ICEBERG_CATALOG_URI');
    const warehouse = resolveConfig(cfg.warehouse, 'ARCHIMANCY_ICEBERG_WAREHOUSE');
    namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
    table = resolveTableName(cfg.table, qualification);
    const rawAuth = cfg.auth ?? { kind: 'none' };
    const auth = rawAuth.kind === 'sigv4'
      ? { kind: 'sigv4', region: resolveConfig(rawAuth.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || 'us-east-1', ...(rawAuth.signingName ? { signingName: rawAuth.signingName } : {}) }
      : rawAuth.kind === 'oauth2'
        ? { kind: 'oauth2', credentialSecretEnvironment: rawAuth.credentialSecretEnvironment, ...(rawAuth.scope ? { scope: rawAuth.scope } : {}), ...(rawAuth.tokenEndpoint ? { tokenEndpoint: resolveConfig(rawAuth.tokenEndpoint) } : {}) }
        : rawAuth;
    catalog = createIcebergRestCatalogClient({ uri, warehouse, ...(cfg.prefix ? { prefix: cfg.prefix } : {}), auth });
    remoteRegion = auth.kind === 'sigv4' ? auth.region : (process.env.ARCHIMANCY_ICEBERG_CATALOG_REGION || process.env.AWS_REGION || undefined);
    remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
  } else {
    namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
    table = resolveTableName(cfg.table, qualification);
    catalog = createLocalDirectoryIcebergCatalog({ root: resolveLocalLakehouseRoot(resolveConfig(cfg.root, 'ARCHIMANCY_ICEBERG_WAREHOUSE_ROOT') || selected.root, qualification) });
  }
  const engineCfg = selected.icebergEngine ?? { kind: 'duckdb' };
  const engine = engineCfg.kind === 'polars'
    ? createPolarsIcebergLakehouseEngine({ ...(engineCfg.pythonBin ? { pythonBin: engineCfg.pythonBin } : {}) })
    : ${hasDuckDbIceberg ? 'await createDuckDbIcebergLakehouseEngine({ ...(engineCfg.threads ? { threads: engineCfg.threads } : {}), ...(engineCfg.memoryLimit ? { memoryLimit: engineCfg.memoryLimit } : {}), ...(engineCfg.extensionDirectory ? { extensionDirectory: engineCfg.extensionDirectory } : {}), ...(remoteRegion ? { region: remoteRegion } : {}), ...(remoteStorage ? { remoteStorage } : {}) })' : "(() => { throw new Error('DuckDB Iceberg engine was not bundled for this workload.'); })()"};
  return createIcebergApplicationLakehouseRuntime({
    datasetId: qualification,
    namespace,
    table,
    schemaRevision: selected.schemaRevision,
    schema: rowSchema,
    cursorKey: requiredEnv(selected.cursorSecretEnvironment),
    catalog,
    engine,
    ...(remoteStorage ? { remoteStorage } : {}),
    target,
    ...(selected.maximumObjectsPerSnapshot ? { maximumObjectsPerSnapshot: selected.maximumObjectsPerSnapshot } : {}),
    ...(selected.retainedSnapshots ? { retainedSnapshots: selected.retainedSnapshots } : {}),
    ...(selected.maximumRows ? { maximumRows: selected.maximumRows } : {}),
    ...(selected.maximumScannedBytes ? { maximumScannedBytes: selected.maximumScannedBytes } : {}),
  });
}
` : '';
  return `
${generatedMainModuleEnteredSource}
${runtimeTarget === 'local' ? "import { createServer } from 'node:http';" : "import { rm, writeFile } from 'node:fs/promises';"}
${lakehouseImports}
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { normalizeSchema } from '@archimancy/sdk';
${contract.observability ? generatedApplicationTelemetryImports({ runtimeImplementation: true }).join('\n') : ''}
import { createCallback as createTransform } from './${transformModule}.js';
${partitionModule ? `import { createCallback as createPartition } from './${partitionModule}.js';` : ''}

${generatedRequiredEnvSource}
${runtimeTarget === 'local' ? `const nativeHealthPortText = requiredEnv('ARCHIMANCY_HEALTH_PORT');
const nativeHealthPort = Number(nativeHealthPortText);
if (!/^[0-9]+$/.test(nativeHealthPortText) || !Number.isSafeInteger(nativeHealthPort) || nativeHealthPort < 1 || nativeHealthPort > 65535) throw new Error('Invalid required ARCHIMANCY_HEALTH_PORT');` : ''}
${rivet || runtimeTarget === 'aws' ? '' : `const eventLogServers = ${generatedApplicationEventLogServersSource()};`}
function runtimeJsonSchema(schema, exportName) {
  return normalizeSchema(
    { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName }, schema },
    exportName,
  );
}
function resolveLocalLakehouseRoot(configuredRoot, qualification) {
  const stateRoot = process.env.ARCHIMANCY_LAKEHOUSE_STATE_ROOT?.trim();
  if (stateRoot && typeof configuredRoot === 'string' && !configuredRoot.startsWith('/') && !/^[A-Za-z]:[/\\\\]/u.test(configuredRoot)) {
    let base = stateRoot;
    while (base.length > 1 && base.endsWith('/')) base = base.slice(0, -1);
    const segment = String(qualification ?? 'dataset').replace(/[^a-z0-9._-]+/giu, '-');
    return base + '/' + segment;
  }
  return configuredRoot;
}
${icebergRuntimeBranch}const transformCallback = createTransform({});
${partitionModule ? 'const partition = createPartition({});' : ''}
const rowSchema = runtimeJsonSchema(${JSON.stringify(publication.row.jsonSchema)}, ${JSON.stringify(`${contract.qualification}.row`)});
function append(row) {
  const validated = rowSchema.validate(row);
  if (!validated.ok) throw createApplicationSchemaValidationFailure(${JSON.stringify(`Lakehouse publication ${publication.id} produced an invalid row: `)} + validated.error.message, validated.error);
  return validated.value;
}
const Publication = {
  kind: 'applicationLakehousePublication',
  event: { id: ${JSON.stringify(publication.sourceEventId)}, payload: runtimeJsonSchema(${JSON.stringify(publication.source.jsonSchema)}, ${JSON.stringify(`${publication.sourceEventId}.payload`)}) },
  dataset: { name: 'LakehouseDataset', qualification: { name: ${JSON.stringify(contract.qualification)} } },
  transform: (event) => transformCallback(event, { append }),
  ${partitionModule ? 'partition,' : ''}
};
const datasets = ${JSON.stringify(contract.datasets)};
const target = process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? 'local';
const overrides = process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS ? JSON.parse(process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS) : { datasets: {} };
const selected = datasets.find((candidate) => !candidate.targets || candidate.targets.includes(target) || (target === 'aws-local' && candidate.targets.includes('aws')));
if (!selected) throw new Error('No LakehouseDataset runtime branch supports target ' + target + '.');
const runtime = ${runtimeTarget === 'local' ? `selected.kind === 'duckdb-dataset'
  ? await createDuckDbApplicationLakehouseRuntime({
      datasetId: ${JSON.stringify(contract.qualification)}, schemaRevision: selected.schemaRevision,
      schema: rowSchema,
      cursorKey: requiredEnv(selected.cursorSecretEnvironment), root: resolveLocalLakehouseRoot(selected.root, ${JSON.stringify(contract.qualification)}),
      maximumObjectsPerSnapshot: selected.maximumObjectsPerSnapshot, retainedSnapshots: selected.retainedSnapshots,
    })
  ${hasIceberg ? `: selected.kind === 'iceberg-dataset'
    ? await createIcebergDatasetRuntime(selected, ${JSON.stringify(contract.qualification)}, rowSchema, 'local')` : ''}
  : (() => { throw new Error('Local lakehouse publishers require a DuckDB or Iceberg dataset branch.'); })()` : `selected.kind === 's3-dataset'
  ? (() => {
      const override = overrides.datasets?.[${JSON.stringify(contract.qualification)}] ?? {};
      return createAwsApplicationLakehouseDatasetRuntime({
        datasetId: ${JSON.stringify(contract.qualification)}, bucket: override.bucket ?? selected.bucket,
        prefix: override.prefix ?? selected.prefix, region: override.region ?? selected.region ?? process.env.AWS_REGION,
        catalogDatabase: override.catalogDatabase ?? selected.catalog, schemaRevision: selected.schemaRevision,
        forceDeleteUnretainedData: selected.forceDeleteUnretainedData === true,
        schema: rowSchema,
        cursorKey: requiredEnv(selected.cursorSecretEnvironment),
        maximumObjectsPerSnapshot: selected.maximumObjectsPerSnapshot, retainedSnapshots: selected.retainedSnapshots,
      });
    })()
  ${hasIceberg ? `: selected.kind === 'iceberg-dataset'
    ? await createIcebergDatasetRuntime(selected, ${JSON.stringify(contract.qualification)}, rowSchema, ${JSON.stringify(runtimeTarget)})` : ''}
  : selected.kind === 'object-storage-dataset'
    ? await createObjectStorageApplicationLakehouseRuntime({
        datasetId: ${JSON.stringify(contract.qualification)}, schemaRevision: selected.schemaRevision,
        schema: rowSchema, cursorKey: requiredEnv(selected.cursorSecretEnvironment),
        storage: createS3ApplicationObjectStorageRuntime({
          store: 'lakehouse-' + ${JSON.stringify(contract.qualification)},
          provider: {
            ...selected.storage,
            kind: 's3',
            bucket: process.env.ARCHIMANCY_OBJECT_STORAGE_BUCKET || selected.storage.bucket,
            region: process.env.ARCHIMANCY_OBJECT_STORAGE_REGION || selected.storage.region,
            endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT || selected.storage.endpoint,
            prefix: [process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX || selected.storage.prefix, selected.prefix].filter(Boolean).join('/'),
            forcePathStyle: process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE
              ? process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true'
              : selected.storage.forcePathStyle,
          },
        }),
        maximumObjectsPerSnapshot: selected.maximumObjectsPerSnapshot,
        retainedSnapshots: selected.retainedSnapshots,
        maximumRows: selected.maximumRows,
        maximumScannedBytes: selected.maximumScannedBytes,
        forceDeleteUnretainedData: selected.forceDeleteUnretainedData === true,
      })
    : (() => { throw new Error('Cloud lakehouse publishers require an S3, Iceberg, or ObjectStorage dataset branch.'); })()`};
const disposeRuntime = installApplicationLakehousePublicationRuntimeResolver((qualification) => qualification === ${JSON.stringify(contract.qualification)} ? runtime : undefined);
${contract.observability ? generatedApplicationTelemetryRuntimeSource({ application: contract.graph.metadata.name, service: `lakehouse-publisher:${contract.consumer}` }) : ''}
const binding = {
  bindingId: ${JSON.stringify(contract.consumer)},
  contract: ${JSON.stringify(publication.sourceContract)},
  execute: (envelope) => executeApplicationLakehousePublication(Publication, envelope),
};
const runner = ${runtimeTarget === 'local' ? 'await (async () => { try { return ' : ''}${rivet ? `await startRivetEventConsumer({
      endpoint: requiredEnv('ARCHIMANCY_RIVET_ENDPOINT'),
      namespace: requiredEnv('ARCHIMANCY_RIVET_NAMESPACE'),
      pool: requiredEnv('ARCHIMANCY_RIVET_EVENT_POOL'),
      stream: requiredEnv('ARCHIMANCY_RIVET_STREAM'),
      ...(process.env.ARCHIMANCY_RIVET_TOKEN ? { token: process.env.ARCHIMANCY_RIVET_TOKEN } : {}),
      consumer: ${JSON.stringify(contract.consumer)},
      bindings: [binding],
      retentionSeconds: ${JSON.stringify(rivet.retentionSeconds)},${generatedRivetEventLogTopologyOptionsSource(rivet, '      ')}
      logger: (record) => console.log(JSON.stringify(record)),
    })` : runtimeTarget === 'aws' ? `await startKinesisEventConsumer({
      streamName: requiredEnv('ARCHIMANCY_KINESIS_STREAM'), checkpointTable: requiredEnv('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE'),
      consumer: process.env.ARCHIMANCY_KINESIS_CONSUMER ?? ${JSON.stringify(contract.consumer)}, bindings: [binding],
      region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION,
      logger: (record) => console.log(JSON.stringify(record)),
    })` : `await startJetStreamEventConsumer({
      servers: eventLogServers, stream: requiredEnv('ARCHIMANCY_NATS_STREAM'), consumer: ${JSON.stringify(contract.consumer)},
      subjectPrefix: requiredEnv('ARCHIMANCY_NATS_SUBJECT_PREFIX'), bindings: [binding], connectionName: ${JSON.stringify(`archimancy-${contract.consumer}`)},
      credentials: process.env.ARCHIMANCY_NATS_CREDENTIALS, inboxPrefix: process.env.ARCHIMANCY_NATS_INBOX_PREFIX, token: process.env.ARCHIMANCY_NATS_TOKEN, user: process.env.ARCHIMANCY_NATS_USER, pass: process.env.ARCHIMANCY_NATS_PASSWORD,
      logger: (record) => console.log(JSON.stringify(record)),
    })`}${runtimeTarget === 'local' ? `; } catch (error) {
  const failures = [error];
  try { if (typeof runtime.close === 'function') await runtime.close(); } catch (cleanupError) { failures.push(cleanupError); }
  try { disposeRuntime(); } catch (cleanupError) { failures.push(cleanupError); }
  ${contract.observability ? 'try { await closeApplicationTelemetryRuntime(); } catch (cleanupError) { failures.push(cleanupError); }' : ''}
  if (failures.length > 1) throw new AggregateError(failures, 'Publisher consumer startup and cleanup failed');
  throw error;
} })()` : ''};
${runtimeTarget === 'local' ? `let nativeReady = false;
let nativeStopping = false;
let nativeListenPromise;
const markClosed = () => { nativeStopping = true; nativeReady = false; };
void runner.closed.then(markClosed, markClosed);
${generatedHealthProbeServerSource({
  serverVar: 'nativeHealth',
  mode: 'ready-only',
  readyExpression: 'nativeReady',
  bodyExpression: '{ ready: nativeReady }',
})}` : `const heartbeat = '/tmp/archimancy-lakehouse-publisher-heartbeat';
await writeFile('/tmp/archimancy-lakehouse-publisher-ready', 'ready\\n');
await writeFile(heartbeat, String(Date.now()));
const pulse = setInterval(() => { void writeFile(heartbeat, String(Date.now())).catch(() => undefined); }, 10_000);`}
let drainPromise;
function drain(signal) {
  if (drainPromise) return drainPromise;
  drainPromise = (async () => {
  let failure;
  let failed = false;
  const captureFailure = error => { if (!failed) { failed = true; failure = error; } };
  ${runtimeTarget === 'local' ? `nativeStopping = true;
  nativeReady = false;
  try {
    // Joining listener startup cannot replace its separately preserved primary error.
    try { await nativeListenPromise; } catch {}
    ${generatedCloseServerSource('nativeHealth', { rejectOnError: true, closeAllConnectionsImmediately: true })}
  } catch (error) { if (error?.code !== 'ERR_SERVER_NOT_RUNNING') captureFailure(error); }` : `clearInterval(pulse);
  await rm('/tmp/archimancy-lakehouse-publisher-ready', { force: true });`}
  try { await runner.drain(); } catch (error) { captureFailure(error); }
  try { if (typeof runtime.close === 'function') await runtime.close(); } catch (error) { captureFailure(error); }
  try { disposeRuntime(); } catch (error) { captureFailure(error); }
  ${contract.observability ? 'try { await closeApplicationTelemetryRuntime(); } catch (error) { captureFailure(error); }' : ''}
  console.log(JSON.stringify({ event: 'archimancy-lakehouse-publisher-drained', signal }));
  if (failed) throw failure;
  })();
  return drainPromise;
}
${generatedSignalHandlersSource('drain', { passSignal: true, wrapVoid: true })}
${runtimeTarget === 'local' ? `nativeListenPromise = ${generatedAwaitHttpServerListenSource({
  serverVar: 'nativeHealth',
  portExpression: 'nativeHealthPort',
  cleanupErrorListener: true,
})};
try {
  await nativeListenPromise;
  if (!nativeStopping) nativeReady = true;
} catch (error) {
  try { await drain('readiness-listener-failed'); } catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Publisher readiness startup and cleanup failed'); }
  throw error;
}` : ''}
try { await runner.closed; } finally { await drain('runner-closed'); }
`;
}

function publisherContract(
  graph: ApplicationGraph,
  publication: ApplicationLakehousePublicationNode & { readonly eventLog: NonNullable<ApplicationLakehousePublicationNode['eventLog']> },
  ownsStream: boolean,
): PublisherContract {
  const eventLog = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.id === publication.eventLog.nodeId);
  const dataset = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.id === publication.dataset.nodeId);
  if (!eventLog || eventLog.interface !== 'EventLog') throw new Error(`Lakehouse publication ${publication.id} references missing EventLog ${publication.eventLog.nodeId}.`);
  if (!dataset || dataset.interface !== 'LakehouseDataset') throw new Error(`Lakehouse publication ${publication.id} references missing LakehouseDataset ${publication.dataset.nodeId}.`);
  const eventConfig = targetConfiguration(eventLog, 'kubernetes') ?? objectConfig(eventLog.config);
  const qualification = stringValue(objectConfig(dataset.config?.qualification).name);
  if (!qualification) throw new Error(`Lakehouse publication ${publication.id} references an unqualified dataset provider.`);
  const datasets: DatasetConfiguration[] = targetConfigurations(dataset).flatMap(({ configuration, targets }) => {
    const kind = stringValue(configuration.kind);
    if (kind === 'qualified-lakehouse-provider-required') return [];
    if (kind !== 'duckdb-dataset' && kind !== 's3-dataset' && kind !== 'object-storage-dataset' && kind !== 'iceberg-dataset') throw new Error(`Lakehouse publisher ${publication.id} cannot run dataset implementation ${kind || '<unknown>'}.`);
    const cursorSecretEnvironment = stringValue(configuration.cursorSecretEnvironment) || 'ARCHIMANCY_CURSOR_SECRET';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(cursorSecretEnvironment)) throw new Error(`Lakehouse publisher ${publication.id} has invalid cursor Secret environment ${cursorSecretEnvironment}.`);
    const maximumObjectsPerSnapshot = positiveInteger(configuration.maximumObjectsPerSnapshot);
    const retainedSnapshots = positiveInteger(configuration.retainedSnapshots);
    const maximumRows = positiveInteger(configuration.maximumRowsPerQuery ?? configuration.maximumRows);
    const maximumScannedBytes = positiveInteger(configuration.maximumScannedBytes);
    return [{
      kind,
      ...(targets ? { targets } : {}),
      root: stringValue(configuration.root) || `.archimancy/state/lakehouse/${qualification}`,
      bucket: stringValue(configuration.bucket), prefix: stringValue(configuration.prefix) || `lakehouse/${qualification}`,
      region: stringValue(configuration.region), catalog: stringValue(configuration.catalog),
      ...(kind === 'iceberg-dataset' ? {
        icebergCatalog: objectConfig(configuration.catalog),
        icebergEngine: objectConfig(configuration.engine),
      } : {}),
      schemaRevision: stringValue(configuration.schemaRevision) || 'v1', cursorSecretEnvironment,
      ...(maximumObjectsPerSnapshot ? { maximumObjectsPerSnapshot } : {}),
      ...(retainedSnapshots ? { retainedSnapshots } : {}),
      ...(configuration.forceDeleteUnretainedData === true ? { forceDeleteUnretainedData: true } : {}),
      ...(kind === 'object-storage-dataset' ? { storage: objectConfig(configuration.storage) } : {}),
      ...(maximumRows ? { maximumRows } : {}),
      ...(maximumScannedBytes ? { maximumScannedBytes } : {}),
    } satisfies DatasetConfiguration];
  });
  const eventTransport = publisherEventTransport(eventLog);
  const namespace = applicationGraphStringValue(eventConfig.namespace) || applicationGraphStringValue(graph.metadata.namespace) || undefined;
  const serviceName = applicationGraphStringValue(eventConfig.name) || 'archimancy-events';
  const servers = Array.isArray(eventConfig.servers) ? eventConfig.servers.map(applicationGraphStringValue).filter((value): value is string => Boolean(value)) : [];
  const runtimeBinding = graph.providerBindings.find((binding) => binding.provider.nodeId === eventLog.id && binding.requirement === `requirement.${publication.id}.event-log`);
  const secret = runtimeBinding?.runtime.secretRefs?.[0];
  const connectionSecret = eventTransport.kind === 'broker' ? applicationNatsConnectionSecret(eventConfig, secret?.name) : undefined;
  const streamCondition = applicationGraphBooleanCondition(eventConfig.provision);
  return {
    graph, publication, eventLog, eventTransport, qualification, datasets,
    ...(namespace ? { namespace } : {}),
    servers: servers.length ? servers : [`nats://${serviceName}${namespace ? `.${namespace}` : ''}.svc:4222`],
    stream: applicationGraphStringValue(eventConfig.stream) || 'ARCHIMANCY_EVENTS',
    streamResourceName: kubernetesName(serviceName),
    provisionStream: eventTransport.kind === 'broker' && ownsStream && streamCondition !== 'false',
    ...(eventTransport.kind === 'broker' && ownsStream && streamCondition && streamCondition !== 'true' ? { streamIncludeWhen: streamCondition } : {}),
    streamReplicas: positiveInteger(eventConfig.replicas) ?? 1,
    subjectPrefix: applicationGraphStringValue(eventConfig.subjectPrefix) || 'archimancy',
    consumer: jetStreamConsumerName(
      `lakehouse-${publication.name}-${createHash('sha256').update(publication.id).digest('hex').slice(0, 8)}`,
      'lakehouse-publisher',
    ),
    observability: applicationGraphHasObservabilityRuntime(graph),
    ...(connectionSecret ? { connectionSecret } : {}),
  };
}

function publisherEventTransport(eventLog: ApplicationProviderNode): PublisherEventTransport {
  const selection = applicationEventLogTransportSelection(eventLog);
  if (selection.kind !== 'rivet') return { kind: 'broker' };
  const stream = eventLog.config?.stream;
  const pool = eventLog.config?.pool;
  if (typeof stream !== 'string' || !stream.trim()
    || typeof pool !== 'string' || !pool.trim()) {
    throw new Error(`EventLog provider ${eventLog.id} selects EventLog.rivet without a valid stream, pool, and retention.`);
  }
  return {
    kind: 'rivet',
    retentionSeconds: selection.retentionSeconds,
    stream,
    pool,
    ...(selection.shards !== undefined ? { shards: selection.shards } : {}),
    ...(selection.lanes !== undefined ? { lanes: selection.lanes } : {}),
  };
}

function rivetEnginePort(graph: ApplicationGraph): number {
  const runtime = graph.nodes.find((node) => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors');
  const config = runtime?.kind === 'provider' ? runtime.config?.actorRuntime : undefined;
  const endpoint = config && typeof config === 'object' && !Array.isArray(config) ? Reflect.get(config, 'endpoint') : undefined;
  if (typeof endpoint !== 'string') return 6420;
  try {
    const url = new URL(endpoint);
    return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  } catch {
    return 6420;
  }
}

function icebergPublisherEnv(datasets: readonly DatasetConfiguration[]): readonly { readonly name: string; readonly value: string }[] {
  const iceberg = datasets.find((candidate) => candidate.kind === 'iceberg-dataset' && (!candidate.targets || candidate.targets.includes('kubernetes')));
  if (!iceberg?.icebergCatalog) return [];
  const catalog = iceberg.icebergCatalog;
  const entries: Array<{ readonly name: string; readonly value: string }> = [];
  const literal = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;
  if (catalog.kind === 's3-tables') {
    const arn = literal(catalog.tableBucketArn);
    const region = literal(catalog.region);
    const endpoint = literal(catalog.endpoint) ?? (region ? `https://s3tables.${region}.amazonaws.com/iceberg` : undefined);
    const ns = literal(catalog.namespace);
    const table = literal(catalog.table);
    if (arn) entries.push({ name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: arn });
    if (region) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_REGION', value: region });
    if (endpoint) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: endpoint });
    if (ns) entries.push({ name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: ns });
    if (table) entries.push({ name: 'ARCHIMANCY_ICEBERG_TABLE', value: table });
  } else if (catalog.kind === 'rest') {
    const uri = literal(catalog.uri);
    const warehouse = literal(catalog.warehouse);
    const ns = literal(catalog.namespace);
    const table = literal(catalog.table);
    if (uri) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: uri });
    if (warehouse) entries.push({ name: 'ARCHIMANCY_ICEBERG_WAREHOUSE', value: warehouse });
    if (ns) entries.push({ name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: ns });
    if (table) entries.push({ name: 'ARCHIMANCY_ICEBERG_TABLE', value: table });
  }
  return entries;
}

function publisherResources(contract: PublisherContract, image: string, digest: string): readonly GeneratedApplicationLakehousePublisherResource[] {
  const labels = { 'app.kubernetes.io/name': contract.consumer, 'app.kubernetes.io/component': 'lakehouse-publisher', 'app.kubernetes.io/managed-by': 'archimancy' };
  const metadata = { name: contract.consumer, ...(contract.namespace ? { namespace: contract.namespace } : {}), labels };
  const cursorEnvironments = [...new Set(contract.datasets.map(({ cursorSecretEnvironment }) => cursorSecretEnvironment))];
  const publisherLimits = { requests: { cpu: '25m', memory: '128Mi' }, limits: { cpu: '500m', memory: '512Mi' } };
  const rivet = contract.eventTransport.kind === 'rivet' ? contract.eventTransport : undefined;
  const contributions: GeneratedEnvironmentContribution[] = [
    ['its runtime', [
      { name: 'ARCHIMANCY_DEPLOYMENT_TARGET', value: 'kubernetes' },
      ...(rivet
        ? [
            { name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' },
            { name: 'ARCHIMANCY_RIVET_STREAM', value: rivet.stream },
            { name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: rivet.pool },
          ]
        : [
            { name: 'ARCHIMANCY_NATS_SERVERS', value: applicationGraphJsonStringArray(contract.servers) },
            { name: 'ARCHIMANCY_NATS_STREAM', value: contract.stream },
            { name: 'ARCHIMANCY_NATS_SUBJECT_PREFIX', value: contract.subjectPrefix },
          ]),
      ...cursorEnvironments.map((name) => secretKeyRefEnv(name, `${kubernetesName(contract.graph.metadata.name)}-lakehouse-cursor`, 'key', false)),
      ...icebergPublisherEnv(contract.datasets),
    ]],
  ];
  if (contract.datasets.some(({ kind }) => kind === 'object-storage-dataset')) {
    contributions.push(['its object storage', applicationObjectStorageEnvironment(
      contract.graph,
      contract.namespace ?? 'default',
      `Lakehouse publisher ${contract.publication.id}`,
    )]);
  }
  if (!rivet) contributions.push(['its event log credentials', applicationNatsCredentialEnvironment(contract.connectionSecret, true)]);
  const env = generatedContainerEnvironment(`Generated lakehouse publisher ${contract.publication.id}`, contributions);
  const consumer = publisherEventConsumer(contract);
  const filter = applicationGraphInterpolate(contract.subjectPrefix, `.${consumer.filterSuffixes[0]}`);
  const eventPort = rivet ? rivetEnginePort(contract.graph) : 4222;
  return [
    ...(contract.provisionStream && !rivet ? [{
      apiVersion: 'jetstream.nats.io/v1beta2', kind: 'Stream',
      metadata: { ...metadata, name: contract.streamResourceName, ...(contract.streamIncludeWhen ? { annotations: { 'archimancy.com/include-when': contract.streamIncludeWhen } } : {}) },
      spec: { name: contract.stream, subjects: [applicationGraphInterpolate(contract.subjectPrefix, '.>')], retention: 'limits', storage: 'file', replicas: contract.streamReplicas, duplicateWindow: '2m', servers: contract.servers },
    }] : []),
    ...(!rivet ? [{ apiVersion: 'jetstream.nats.io/v1beta2', kind: 'Consumer', metadata, spec: { durableName: contract.consumer, streamName: contract.stream, ackPolicy: 'explicit', ackWait: `${consumer.ackWaitMs / 1000}s`, maxDeliver: consumer.maxDeliver, maxAckPending: consumer.maxAckPending, filterSubjects: [filter], servers: contract.servers } }] : []),
    { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata, spec: { podSelector: { matchLabels: labels }, policyTypes: ['Ingress', 'Egress'], egress: [
      { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }], ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }] },
      { ports: [{ protocol: 'TCP', port: eventPort }, { protocol: 'TCP', port: 443 }, { protocol: 'TCP', port: 80 }] },
    ] } },
    { apiVersion: 'apps/v1', kind: 'Deployment', metadata, spec: { replicas: 1, selector: { matchLabels: labels }, strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }, template: { metadata: { labels, annotations: { 'archimancy.com/runtime-digest': digest } }, spec: {
      automountServiceAccountToken: false, terminationGracePeriodSeconds: 60,
      securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{ name: 'publisher', image, imagePullPolicy: 'IfNotPresent', command: ['node', '/app/publisher.mjs'], env: withNodeHeapCeiling(env, publisherLimits),
        securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
        resources: publisherLimits,
        readinessProbe: { exec: { command: ['test', '-f', '/tmp/archimancy-lakehouse-publisher-ready'] }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
        ...generatedLivenessWithStartupProbe({ exec: { command: ['node', '-e', "const {mtimeMs}=require('node:fs').statSync('/tmp/archimancy-lakehouse-publisher-heartbeat');process.exit(Date.now()-mtimeMs<60000?0:1)"] }, periodSeconds: 20, timeoutSeconds: 5, failureThreshold: 6 }),
        volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
      }], volumes: [{ name: 'tmp', emptyDir: { sizeLimit: '16Mi' } }],
    } } } },
  ];
}

function targetConfigurations(provider: ApplicationProviderNode): readonly { readonly configuration: Readonly<Record<string, unknown>>; readonly targets?: readonly ('local' | 'aws-local' | 'aws' | 'kubernetes')[] }[] {
  const selection = objectConfig(provider.config?.targetSelection);
  const targets = objectConfig(selection.targets);
  if (Object.keys(targets).length === 0) return [{ configuration: objectConfig(provider.config?.lakehouseDataset) }];
  const grouped = new Map<string, { configuration: Readonly<Record<string, unknown>>; targets: Array<'local' | 'aws-local' | 'aws' | 'kubernetes'> }>();
  for (const [target, value] of Object.entries(targets)) {
    if (!isTarget(target)) continue;
    const configuration = objectConfig(objectConfig(value).configuration);
    const identity = JSON.stringify(configuration);
    const prior = grouped.get(identity);
    if (prior) prior.targets.push(target); else grouped.set(identity, { configuration, targets: [target] });
  }
  return [...grouped.values()];
}
function targetConfiguration(provider: ApplicationProviderNode, target: string): Readonly<Record<string, unknown>> | undefined {
  const value = objectConfig(objectConfig(objectConfig(provider.config?.targetSelection).targets)[target]);
  const selected = objectConfig(value.configuration);
  return Object.keys(selected).length > 0 ? selected : undefined;
}
function objectConfig(value: unknown): Readonly<Record<string, unknown>> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {}; }
function stringValue(value: unknown): string { return typeof value === 'string' ? value : ''; }
function positiveInteger(value: unknown): number | undefined { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined; }
function isTarget(value: string): value is 'local' | 'aws-local' | 'aws' | 'kubernetes' { return value === 'local' || value === 'aws-local' || value === 'aws' || value === 'kubernetes'; }
function kubernetesName(value: string): string { return kubernetesSubdomainName(value, { fallback: 'lakehouse-publisher', trimTrailingHyphens: true }); }
function subjectToken(value: string): string { return value.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'value'; }

function publisherEventConsumer(contract: PublisherContract): ApplicationEventConsumerDependency {
  return { providerNodeId: contract.eventLog.id, name: contract.consumer,
    filterSuffixes: [`events.${subjectToken(contract.publication.sourceContract.name)}.${subjectToken(contract.publication.sourceContract.version)}.>`],
    ackWaitMs: 60_000, maxDeliver: 5, maxAckPending: 16 };
}
