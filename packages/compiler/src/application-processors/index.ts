import { kubernetesSubdomainName } from '../kubernetes-naming.js';
import { applicationPostgresPoolMaxEnvironment, applicationPostgresWorkloadPoolCeiling } from '@archimancy/archimancy/postgres-runtime-contract';
import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { generatedAwaitHttpServerListenSource, generatedCloseServerSource, generatedHealthProbeServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSource, generatedRequiredIntegerEnvSource, generatedSignalHandlersSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { applicationNatsConnectionSecret, applicationNatsCredentialEnvironment, type ApplicationNatsConnectionSecret } from '../application-nats-credentials.js';
import { applicationAnonymousIntakeAppendOnly } from '@archimancy/deployment-compiler';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultApplicationCommandBookkeepingRetention } from '@archimancy/operations';
import type { ApplicationCommandHandlerNode, ApplicationCommandNode, ApplicationEventNode, ApplicationGraph, ApplicationHandlerDependencies, ApplicationImplementationPlan, ApplicationModelNode, ApplicationOperationCatalog, ApplicationProcessorNode, ApplicationProviderNode, ApplicationQueryNode, ApplicationStaticAuthorityManifest, ApplicationStreamNode } from '@archimancy/core';
import { applicationImplementationGraphSelection, applicationImplementationRuntimeConnections, applicationPostgresSearchQueryAccess } from '@archimancy/deployment-compiler';
import type { ApplicationEventConsumerDependency, ApplicationFrameworkCredentialDependency } from '@archimancy/deployment-contract';
import { generatedCallbackFactoryModule, type GeneratedCallbackFactoryModuleOptions } from '../application-callback-module.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { assertKubernetesDatabaseConnection } from '../application-database-connection.js';
import { applicationEventLogTransportSelection, applicationRivetEventLogEnvironment, generatedApplicationEventLogServersSource, generatedRivetEventLogConnectionSource, generatedRivetEventLogTopologyOptionsSource } from '../application-event-log-runtime-source.js';
import { generatedApplicationLakehouseRuntimeSource } from '../application-lakehouse-runtime-source.js';
import { applicationGraphBooleanCondition, applicationGraphInterpolate, applicationGraphJsonStringArray, applicationGraphStringValue } from '../application-installation-values.js';
import {
  nestedApplicationCallbackBindingRoots,
  nestedApplicationCallbackObjectSource,
  nestedApplicationCallbackVariable,
  commandHandlerEditModelsSource,
  commandHandlerWrittenModels,
  nestedApplicationReadModelFacadeSource,
} from '../application-nested-operation-source.js';
import { jetStreamConsumerName } from '../application-nats-naming.js';
import { applicationGraphHasObservabilityRuntime, generatedApplicationTelemetryImports, generatedApplicationTelemetryRuntimeSource } from '../application-observability-runtime-source.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog } from '../application-operations/index.js';
import { applicationModelsShareAuthorityTransaction } from '../application-runtime-authority-dependencies.js';
import { nativeModelChangeLogGranularity, suppressedUnconsumedModelLifecycleEvents } from '../application-native-edit-lifecycle.js';
import { writeQueryCallbackModule } from '../application-reactive/index.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildGeneratedApplicationArtifact } from '../bundling/local-artifact-build-memo.js';
import {
  buildGeneratedNodeBundleOptions,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { generatedWorkerMemberSlots, hasLocalWorkerMemberExports, localWorkerMember, type LocalWorkerMember } from '../local-worker-members.js';
import { localQueryMemberEmissionSelected } from '../application-reactive/local-query-members.js';
import { writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';
import { createGeneratedJsonConstantPool } from '../generated-json-constant-pool.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { applicationSatelliteHubDiscoveryEnvironment } from '@archimancy/deployment-compiler';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import { generatedProcessorCapacity, generatedProcessorDisruptionResource, generatedProcessorPodScheduling } from './capacity.js';
import { withNodeHeapCeiling, withRivetSqliteMemoryBudgets } from '../application-workload-resources.js';
import { generatedContainerEnvironment, type GeneratedEnvironmentContribution, secretKeyRefEnv } from '../generated-container-environment.js';

const DEFAULT_GENERATED_PROCESSOR_RUNTIME_IMAGE = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationProcessorArtifact {
  readonly localReadiness?: { readonly path: string; readonly port: number };
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly processorId: string;
  readonly eventConsumer: ApplicationEventConsumerDependency;
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationProcessorResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
}

export interface GeneratedApplicationProcessorResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly data?: Readonly<Record<string, string>>;
  readonly spec?: Readonly<Record<string, unknown>>;
}

export async function emitGeneratedApplicationProcessors(options: {
  readonly packRetainedRuntime?: boolean;
  readonly graph: ApplicationGraph;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly implementationPlan?: ApplicationImplementationPlan;
}): Promise<readonly GeneratedApplicationProcessorArtifact[]> {
  const operationCatalog = options.operationCatalog ?? compileApplicationOperationCatalog(options.graph);
  const processors = options.graph.nodes.filter((node): node is ApplicationProcessorNode => node.kind === 'processor');
  if (processors.length === 0) return [];
  await mkdir(options.outDir, { recursive: true });
  const artifacts: GeneratedApplicationProcessorArtifact[] = [];
  const emittedEventLogStreams = new Set<string>();
  for (const processor of processors) {
    const eventLogId = processor.eventLog?.nodeId ?? '';
    const ownsStream = !emittedEventLogStreams.has(eventLogId);
    if (eventLogId) emittedEventLogStreams.add(eventLogId);
    if (!shouldEmitLocalRuntimeArtifact('processor', processor.id)) continue;
    artifacts.push(await emitProcessor(options.graph, processor, operationCatalog, options.outDir, ownsStream, options.entrypoint, options.executionTarget ?? 'kubernetes', options.implementationPlan, options.packRetainedRuntime));
  }
  return artifacts;
}

async function emitProcessor(graph: ApplicationGraph, processor: ApplicationProcessorNode, operationCatalog: ApplicationOperationCatalog, outDir: string, ownsStream: boolean, applicationEntrypoint: string, executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws', implementationPlan?: ApplicationImplementationPlan, packRetainedRuntime = false): Promise<GeneratedApplicationProcessorArtifact> {
  const name = kubernetesName(processor.name);
  const processorDir = join(outDir, name);
  const generatedEntrypoint = join(processorDir, 'processor.generated.ts');
  const sourcePath = join(processorDir, 'processor.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const manifestPath = join(processorDir, 'processor.manifest.json');
  const metafilePath = join(processorDir, 'processor.esbuild-meta.json');
  await mkdir(processorDir, { recursive: true });
  const contract = processorContract(graph, processor, operationCatalog, ownsStream);
  if (executionTarget === 'local' && (typeof contract.processor.deployment.concurrency !== 'number'
    || !Number.isInteger(contract.processor.deployment.concurrency) || contract.processor.deployment.concurrency < 1
    || contract.processor.deployment.concurrency > 64)) throw new Error('Local processor concurrency must be concretely selected.');
  const memberHandlers = localProcessorMembers(graph, contract, executionTarget);
  const callbackWrites = [
    ...contract.handlers.flatMap((handler) => {
      const writes: (() => Promise<void>)[] = [];
      if (handler.node.beforeCommit) {
        writes.push(() => writeCommandCallbackModule(
          processorDir,
          commandBeforeCommitModule(handler.node.id),
          handler.node,
          memberHandlers.has(handler.node.id),
        ));
      }
      if (handler.node.handlerCallback) {
        writes.push(() => writeCommandHandlerCallbackModule(
          processorDir,
          commandHandlerModule(handler.node.id),
          handler.node,
          memberHandlers.has(handler.node.id),
        ));
      }
      if (handler.node.initializeCallback) {
        writes.push(() => writeCommandInitializeCallbackModule(
          processorDir,
          commandInitializeModule(handler.node.id),
          handler.node,
        ));
      }
      return writes;
    }),
    ...uniqueEventPartitions(contract).map((partition) => () =>
      writeEventPartitionModule(processorDir, partition)),
    ...uniqueProcessorQueries(contract).flatMap((query) => [
      () => writeQueryCallbackModule(
        processorDir,
        commandQueryCallbackModule(query.id, 'authorize'),
        query.authorizationSource,
        query.authorizationDependencies,
        query,
        graph,
        { nodeId: processor.id, role: 'authorization' },
      ),
      () => writeQueryCallbackModule(
        processorDir,
        commandQueryCallbackModule(query.id, 'run'),
        query.handlerSource,
        query.handlerDependencies,
        query,
        graph,
        { nodeId: processor.id, role: 'run' },
      ),
    ]),
  ];
  const metadataPlugin = handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: graph });
  const result = await buildGeneratedApplicationArtifact({
    entrypoint: applicationEntrypoint, executionTarget, target: name, metadataPlugin,
    layout: { family: 'processors', generatedEntry: 'processor.generated.ts' },
    async prepare() {
      await settleCompilerEmissions(callbackWrites, write => write());
      await writeGeneratedBuildInput(generatedEntrypoint, generatedProcessorSource(graph, contract, executionTarget));
    },
    options: buildGeneratedNodeBundleOptions({
      entryPoint: generatedEntrypoint,
      outfile: sourcePath,
      applicationEntrypoint,
      lineLimit: 120,
      disableTemplateLiterals: true,
      plugins: [metadataPlugin, nativeRuntimePackagePlugin(executionTarget, applicationEntrypoint, true), archimancyWorkspaceSourcePlugin()],
    }),
  });
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: graph.metadata.name,
    workloadName: name,
    role: 'command-processor',
    artifactDir: processorDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/processor.mjs',
    baseImage: processor.runtimeImage ?? DEFAULT_GENERATED_PROCESSOR_RUNTIME_IMAGE,
    metafile: result.metafile,
    manifestPath,
    metafilePath,
    recordExecutionFiles: executionTarget === 'local' && hasLocalWorkerMemberExports(result.metafile, sourcePath),
    packRetainedRuntime,
    buildResources: ({ container, digest }) =>
      processorResources(graph, contract, container.image, digest, implementationPlan),
    buildManifest: ({ container, digest, sizeBytes, resources }) => ({
      apiVersion: 'archimancy.processor/v1alpha1',
      kind: 'GeneratedCommandProcessor',
      metadata: { name },
      spec: {
        graph: graph.metadata.name,
        processor: processor.id,
        handlers: contract.handlers.map((handler) => handler.node.id),
        runtime: { entrypoint: sourcePath, sourceMap: sourceMapPath, digest, sizeBytes, distribution: 'ociImage', packageManagerAtStartup: false, image: container.image, baseImage: container.baseImage },
        container,
        resources: resources.map((resource) => ({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: resource.metadata })),
        guarantees: { delivery: 'atLeastOnce', authority: 'catalogReceiptAndPostgresPreCommit', acknowledgement: 'afterTransactionCommit', externalEffectsWhileLocked: 'forbidden' },
        capacity: generatedProcessorCapacity(processor),
      },
    }),
  });
  return { name, processorId: processor.id, databaseConsumerNodeIds: [...new Set(contract.handlers.flatMap(handler => handler.models.map(model => model.id)))].sort(), eventConsumer: processorEventConsumer(contract), sourcePath, sourceMapPath, manifestPath, metafilePath, digest: finalized.digest, sizeBytes: finalized.sizeBytes, container: finalized.container, resources: finalized.resources, frameworkCredentials: finalized.frameworkCredentials,
    ...(executionTarget === 'local' ? { localReadiness: { path: '/ready', port: 53000 + Number.parseInt(createHash('sha256').update(processor.id).digest('hex').slice(0, 4), 16) % 9000 } } : {}) };
}

interface ProcessorContract {
  readonly graphName: string;
  readonly observability: boolean;
  readonly operationCatalog: ApplicationOperationCatalog;
  readonly authorityManifest?: ApplicationStaticAuthorityManifest;
  readonly processor: ApplicationProcessorNode;
  readonly provider: ApplicationProviderNode;
  readonly namespace?: string;
  readonly controlDirectory: string;
  readonly servers: readonly string[];
  readonly stream: string;
  readonly streamResourceName: string;
  readonly provisionStream: boolean;
  readonly streamIncludeWhen?: string;
  readonly streamReplicas: number;
  readonly subjectPrefix: string;
  readonly consumer: string;
  readonly connectionSecret?: ApplicationNatsConnectionSecret;
  readonly retention: {
    readonly bindingIds: readonly string[];
    readonly replayWindowSeconds: number;
    readonly auditWindowSeconds: number;
    readonly publishedOutboxWindowSeconds: number;
    readonly publicStreamWindowSeconds: number;
    readonly cleanupIntervalSeconds: number;
    readonly cleanupBatchSize: number;
  };
  readonly handlers: readonly {
    readonly node: ApplicationCommandHandlerNode;
    readonly model: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
    readonly models: readonly (ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> })[];
    readonly command: ApplicationCommandNode['contract'];
    readonly operation: ApplicationOperationCatalog['operations'][number];
    /** Anonymous intake: participants it may read; every other participant is create-only. */
    readonly appendOnly?: { readonly readable: readonly string[] };
    readonly events: readonly {
      readonly identifier: string;
      readonly definition: {
        readonly kind: 'archimancyEvent';
        readonly id: string;
        readonly name: string;
        readonly version: string;
      };
      readonly schema: ApplicationEventNode['contract']['payload']['jsonSchema'];
      readonly partition?: EventPartitionContract;
    }[];
    readonly commands: readonly {
      readonly identifier: string;
      readonly definition: {
        readonly kind: 'archimancyCommand';
        readonly id: string;
        readonly name: string;
        readonly version: string;
        readonly input: object;
        readonly output: object;
        readonly errors: object;
      };
      readonly schema: ApplicationCommandNode['contract']['input']['jsonSchema'];
      readonly keySource: string;
      readonly idempotencySource?: string;
    }[];
    readonly queries: readonly {
      readonly identifier: string;
      readonly query: ApplicationQueryNode & {
        readonly database: NonNullable<ApplicationQueryNode['database']>;
      };
    }[];
  }[];
}

interface EventPartitionContract {
  readonly streamId: string;
  readonly source: string;
  readonly dependencies?: ApplicationHandlerDependencies;
  readonly moduleName: string;
  readonly variableName: string;
}

function uniqueProcessorQueries(
  contract: ProcessorContract,
): readonly (ApplicationQueryNode & {
  readonly database: NonNullable<ApplicationQueryNode['database']>;
})[] {
  const queries = new Map<string, ApplicationQueryNode & {
    readonly database: NonNullable<ApplicationQueryNode['database']>;
  }>();
  for (const handler of contract.handlers) {
    for (const binding of handler.queries) {
      queries.set(binding.query.id, binding.query);
    }
  }
  return [...queries.values()];
}

function commandQueryCallbackModule(
  queryId: string,
  role: 'authorize' | 'run',
): string {
  return `command-query-${role}-${createHash('sha256').update(queryId).digest('hex').slice(0, 12)}`;
}

function commandQueryCallbackVariable(
  queryId: string,
  role: 'authorize' | 'run',
): string {
  return `commandQuery_${role}_${createHash('sha256').update(queryId).digest('hex').slice(0, 12)}`;
}

function processorContract(graph: ApplicationGraph, processor: ApplicationProcessorNode, operationCatalog: ApplicationOperationCatalog, ownsStream: boolean): ProcessorContract {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const provider = nodes.get(processor.eventLog?.nodeId ?? '');
  if (provider?.kind !== 'provider' || provider.interface !== 'EventLog') throw new Error(`Generated processor ${processor.id} requires one resolved EventLog provider node.`);
  const handlers = processor.handlers.map((reference) => {
    const node = nodes.get(reference.nodeId);
    if (node?.kind !== 'commandHandler') throw new Error(`Generated processor ${processor.id} references missing command handler ${reference.nodeId}.`);
    const model = nodes.get(node.model.nodeId);
    if (model?.kind !== 'model' || !model.runtime) throw new Error(`Generated processor ${processor.id} handler ${node.id} requires a model runtime contract.`);
    const commandNode = nodes.get(node.command.nodeId);
    if (commandNode?.kind !== 'command') throw new Error(`Generated processor ${processor.id} handler ${node.id} requires a command contract.`);
    const transportId = `${commandNode.contract.name}.${commandNode.contract.version}`;
    const operation = operationCatalog.operations.find((candidate) =>
      candidate.transports.some((transport) => transport.id === transportId));
    if (!operation) throw new Error(`Generated processor ${processor.id} command ${transportId} has no canonical operation-catalog entry.`);
    const events = (node.eventBindings ?? []).map((binding) => {
      const event = nodes.get(binding.event.nodeId);
      if (event?.kind !== 'event') throw new Error(`Generated processor ${processor.id} handler ${node.id} has an invalid event binding ${binding.identifier}.`);
      const streams = graph.nodes.filter(
        (candidate): candidate is ApplicationStreamNode =>
          candidate.kind === 'stream'
          && candidate.name === event.contract.name
          && candidate.version === event.contract.version,
      );
      if (streams.length > 1) {
        throw new Error(
          `Generated processor ${processor.id} event ${event.id} is promoted to multiple streams. One event contract must have one authoritative partition declaration.`,
        );
      }
      const stream = streams[0];
      if (stream?.partitionUnresolved?.length) {
        throw new Error(
          `Generated processor ${processor.id} event ${event.id} has an unresolved stream partition callback: ${stream.partitionUnresolved.join(', ')}.`,
        );
      }
      return {
        identifier: binding.identifier,
        definition: eventDefinition(event),
        schema: event.contract.payload.jsonSchema,
        ...(stream
          ? { partition: eventPartitionContract(stream) }
          : {}),
      };
    });
    const commands = (node.commandBindings ?? []).map((binding) => {
      const emitted = nodes.get(binding.command.nodeId);
      if (emitted?.kind !== 'command') throw new Error(`Generated processor ${processor.id} handler ${node.id} has an invalid command binding ${binding.identifier}.`);
      const owner = graph.nodes.find(
        (candidate): candidate is ApplicationCommandHandlerNode =>
          candidate.kind === 'commandHandler'
          && candidate.command.nodeId === emitted.id,
      );
      return {
        identifier: binding.identifier,
        definition: commandDefinition(emitted),
        schema: emitted.contract.input.jsonSchema,
        // Legacy context.send(...) may provide the complete delivery envelope
        // for a command handled outside this graph. Preserve that valid path
        // while making a direct function-native call fail at the exact call
        // site unless an owning handler supplies a route.
        keySource: owner?.key.source
          ?? `() => { throw new Error(${JSON.stringify(`Outbound command ${emitted.id} has no local owning handler; provide targetKey through context.send(...) or register its handler.`)}); }`,
        ...(owner?.idempotencyKey?.source
          ? { idempotencySource: owner.idempotencyKey.source }
          : {}),
      };
    });
    // The graph guard above proves this handler's owning model is runtime-backed.
    // typecast: retain that narrowed database contract while validating captured queries.
    const commandModel = model as ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
    const queries = (node.queryBindings ?? []).map((binding) => {
      const query = nodes.get(binding.query.nodeId);
      if (query?.kind !== 'query' || !query.database) {
        throw new Error(`Generated processor ${processor.id} handler ${node.id} has an invalid relational query binding ${binding.identifier}.`);
      }
      if (query.kubernetes || query.projection || query.search) {
        throw new Error(`Generated processor ${processor.id} handler ${node.id} query ${query.id} must use one local relational authority. Projection, search, and Kubernetes views require a generated gateway boundary.`);
      }
      const commandAuthority = JSON.stringify([
        commandModel.runtime.provider,
        commandModel.runtime.providerNodeId ?? commandModel.runtime.clusterName,
        commandModel.runtime.authorityName ?? commandModel.runtime.database,
      ]);
      const queryAuthority = JSON.stringify([
        'postgres',
        query.database.providerNodeId ?? query.database.clusterName,
        query.database.name,
      ]);
      if (
        queryAuthority !== commandAuthority
        || query.database.connectionEnvName !== commandModel.runtime.connectionEnvName
      ) {
        throw new Error(`Generated processor ${processor.id} handler ${node.id} cannot call ${query.id}: the command uses ${commandModel.runtime.connectionEnvName}, while the view uses ${query.database.connectionEnvName}. Use a workflow or post-commit event handler across database authorities.`);
      }
      if (query.authorizationUnresolved?.length || query.handlerUnresolved?.length) {
        throw new Error(`Generated processor ${processor.id} handler ${node.id} query ${query.id} has unresolved callback identifiers: ${[
          ...(query.authorizationUnresolved ?? []),
          ...(query.handlerUnresolved ?? []),
        ].join(', ')}.`);
      }
      return {
        identifier: binding.identifier,
        // typecast: the preceding guard proves this query has one relational database binding.
        query: query as ApplicationQueryNode & {
          readonly database: NonNullable<ApplicationQueryNode['database']>;
        },
      };
    });
    const models = node.transaction.models.map((reference) => {
      const participant = nodes.get(reference.nodeId);
      if (participant?.kind !== 'model' || !participant.runtime) throw new Error(`Generated processor ${processor.id} handler ${node.id} has an invalid transaction model ${reference.nodeId}.`);
      // typecast: the preceding graph guard proves this participant has the runtime contract required by generated execution.
      return participant as ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
    });
    const appendOnly = applicationAnonymousIntakeAppendOnly(graph, node);
    return { node, model: commandModel, models, command: commandNode.contract, operation, events, commands, queries,
      ...(appendOnly ? { appendOnly } : {}) };
  });
  const authorityDatabases = new Set(handlers.map(({ model }) => model.runtime.connectionEnvName));
  if (authorityDatabases.size > 1) {
    throw new Error(`Generated processor ${processor.id} spans multiple transactional authority databases. Bind one explicit AuthorizationAuthority database before combining these handlers.`);
  }
  const config = provider.config ?? {};
  const namespace = applicationGraphStringValue(handlers[0]?.model.runtime.secretNamespace) || applicationGraphStringValue(config.namespace) || undefined;
  const serviceName =
    applicationGraphStringValue(config.name) || 'archimancy-events';
  const configuredServers = Array.isArray(config.servers)
    ? config.servers
        .map(applicationGraphStringValue)
        .filter((value): value is string => value !== undefined)
    : [];
  const runtimeBinding = graph.providerBindings.find((binding) => graph.providerRequirements.some((requirement) => requirement.id === binding.requirement && requirement.consumer.nodeId === processor.id));
  const secretRef = runtimeBinding?.runtime.secretRefs?.[0];
  const secretNamespace = applicationGraphStringValue(secretRef?.namespace);
  const processorNamespace = namespace ?? 'default';
  if (secretNamespace && secretNamespace !== processorNamespace) {
    throw new Error(`Generated processor ${processor.id} cannot read EventLog Secret ${secretNamespace}/${secretRef?.name} from namespace ${processorNamespace}. Kubernetes Secret env references must be in the processor namespace.`);
  }
  const connectionSecret = applicationNatsConnectionSecret(config, secretRef?.name);
  const authorityManifest = applicationStaticAuthorityManifest(graph);
  const streamProvision = applicationGraphBooleanCondition(config.provision);
  return {
    graphName: graph.metadata.name,
    observability: applicationGraphHasObservabilityRuntime(graph),
    operationCatalog,
    ...(authorityManifest ? { authorityManifest } : {}),
    processor,
    provider,
    ...(namespace ? { namespace } : {}),
    controlDirectory: processor.deployment.controlDirectory ?? defaultProcessorControlDirectory(graph.metadata.name, processor.id),
    servers: configuredServers.length > 0 ? configuredServers : [`nats://${serviceName}${applicationGraphStringValue(config.namespace) ? `.${applicationGraphStringValue(config.namespace)}` : ''}.svc:4222`],
    stream: applicationGraphStringValue(config.stream) || 'ARCHIMANCY_EVENTS',
    streamResourceName: serviceName.startsWith('${')
      ? serviceName
      : kubernetesName(serviceName),
    provisionStream: ownsStream && streamProvision !== 'false',
    ...(ownsStream && streamProvision && streamProvision !== 'true'
      ? { streamIncludeWhen: streamProvision }
      : {}),
    streamReplicas: numberConfig(config.replicas, 1),
    subjectPrefix:
      applicationGraphStringValue(config.subjectPrefix) || 'archimancy',
    consumer: jetStreamConsumerName(processor.name, 'processor'),
    ...(connectionSecret ? { connectionSecret } : {}),
    retention: applicationProcessorBookkeepingRetention(graph, handlers.map((handler) => handler.node)),
    handlers,
  };
}

/**
 * Bookkeeping partitions are shared by every command handler and stream in
 * the database, so their retention windows are the longest the whole graph
 * declares: one processor never drops rows another handler may still replay
 * or a stream may still serve.
 */
function applicationProcessorBookkeepingRetention(graph: ApplicationGraph, processorHandlers: readonly ApplicationCommandHandlerNode[]): ProcessorContract['retention'] {
  const allHandlers = graph.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler');
  const windows = (field: 'replayWindowSeconds' | 'auditWindowSeconds' | 'publishedOutboxWindowSeconds') =>
    Math.max(...allHandlers.map((handler) => handler.retention[field]));
  // Cap hot PostgreSQL public_stream_events retention at 48h (24h when cold S3
  // bookkeeping archival is configured) so long-lived signal streams (e.g. 30d)
  // archive cleanly to S3/DuckDB instead of pinning gigabytes of legacy/closed
  // partitions in OLTP Postgres for weeks.
  const hasColdArchive = hasS3ObjectStorageProvider(graph);
  const hotStreamCeilingSeconds = hasColdArchive ? 24 * 60 * 60 : 48 * 60 * 60;
  const streamAges = graph.nodes
    .filter((node): node is ApplicationStreamNode => node.kind === 'stream')
    .map((node) => Math.min(node.retention.maxAgeSeconds, hotStreamCeilingSeconds));
  return {
    bindingIds: processorHandlers.map((handler) => handler.name),
    replayWindowSeconds: windows('replayWindowSeconds'),
    auditWindowSeconds: windows('auditWindowSeconds'),
    publishedOutboxWindowSeconds: windows('publishedOutboxWindowSeconds'),
    publicStreamWindowSeconds: Math.min(
      hotStreamCeilingSeconds,
      Math.max(defaultApplicationCommandBookkeepingRetention.publicStreamWindowSeconds, ...streamAges),
    ),
    cleanupIntervalSeconds: Math.min(...processorHandlers.map((handler) => handler.retention.cleanupIntervalSeconds)),
    cleanupBatchSize: Math.max(...processorHandlers.map((handler) => handler.retention.cleanupBatchSize)),
  };
}

function generatedProcessorSource(graph: ApplicationGraph, contract: ProcessorContract, executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws'): string {
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = (value: unknown) => jsonPool.emit(value);
  const lakehouseRuntime = generatedApplicationLakehouseRuntimeSource({
    graph,
    executionTarget,
    emitJson,
    includeSchemaImport: false,
  });
  const memberHandlers = localProcessorMembers(graph, contract, executionTarget);
  const authorityModel = contract.handlers[0]?.model;
  const authorityConnection = authorityModel?.runtime.connectionEnvName;
  if (!authorityModel || !authorityConnection || contract.handlers.some(handler => !applicationModelsShareAuthorityTransaction(graph, handler.model, authorityModel))) {
    throw new Error('Generated processor requires one exact transactional authority connection.');
  }
  const rivet = applicationEventLogTransportSelection(contract.provider);
  const aws = rivet.kind === 'broker' && (executionTarget === 'aws' || executionTarget === 'aws-local');
  const transport = rivet.kind === 'rivet' ? 'rivet' : aws ? 'kinesis' : 'nats';
  const queries = uniqueProcessorQueries(contract);
  const partitionImports = uniqueEventPartitions(contract)
    .map(
      (partition) =>
        `import { createCallback as ${partition.variableName}Factory } from './${partition.moduleName}.generated.js';\nconst ${partition.variableName} = ${partition.variableName}Factory({});`,
    )
    .join('\n');
  const callbackImports = contract.handlers
    .flatMap((handler) => {
      const imports: string[] = [];
      if (handler.node.beforeCommit) {
        imports.push(
          `import { createCallback as ${commandBeforeCommitVariable(handler.node.id)}${memberHandlers.has(handler.node.id)
            ? `, createCallbackMemberImports as ${commandBeforeCommitVariable(handler.node.id)}MemberImports` : ''} } from './${commandBeforeCommitModule(handler.node.id)}.generated.js';`,
        );
      }
      if (handler.node.handlerCallback) {
        imports.push(
          `import { createCallback as ${commandHandlerVariable(handler.node.id)}${memberHandlers.has(handler.node.id) && !handler.node.beforeCommit
            ? `, createCallbackMemberImports as ${commandHandlerVariable(handler.node.id)}MemberImports` : ''} } from './${commandHandlerModule(handler.node.id)}.generated.js';`,
        );
      }
      if (handler.node.initializeCallback) {
        imports.push(
          `import { createCallback as ${commandInitializeVariable(handler.node.id)} } from './${commandInitializeModule(handler.node.id)}.generated.js';`,
        );
      }
      return imports;
    })
    .join('\n');
  const queryImports = queries.flatMap((query) => [
    `import { callback as ${commandQueryCallbackVariable(query.id, 'authorize')} } from './${commandQueryCallbackModule(query.id, 'authorize')}.generated.js';`,
    `import { callback as ${commandQueryCallbackVariable(query.id, 'run')} } from './${commandQueryCallbackModule(query.id, 'run')}.generated.js';`,
  ]).join('\n');
  const members = contract.handlers.flatMap(({ node }) => {
    const member = memberHandlers.get(node.id);
    if (!member) return [];
    const factory = node.beforeCommit
      ? commandBeforeCommitVariable(node.id)
      : node.handlerCallback
        ? commandHandlerVariable(node.id)
        : commandBeforeCommitVariable(node.id);
    return [{ member, factory, ...(node.beforeCommit || node.handlerCallback ? { bindings: `${factory}MemberImports` }
      : { defineFactory: `const ${factory} = () => (${node.handlerSource});` }) }];
  });
  const slots = new Map(members.map(({ member }) => [member.id, member.variable]));
  const graphNodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const processorModelIds = new Set(contract.handlers.map(({ node }) => node.model.nodeId));
  const declaredSearchSchemas = new Map<string, Map<string, { readonly logicalIndex: string; readonly indexRevision: string }>>();
  for (const node of graph.nodes) {
    if (node.kind !== 'query' || !node.search) continue;
    const access = applicationPostgresSearchQueryAccess(graph, node);
    if (!access.sourceModelNodeIds.some((id) => processorModelIds.has(id))) continue;
    const indexNode = graphNodesById.get(node.search.index.nodeId);
    if (indexNode?.kind !== 'index' || !indexNode.search) continue;
    const logicalIndex = indexNode.search.logicalIdentity.name;
    const indexRevision = indexNode.search.revision.digest;
    for (const schema of access.schemas) {
      let entries = declaredSearchSchemas.get(schema);
      if (!entries) {
        entries = new Map();
        declaredSearchSchemas.set(schema, entries);
      }
      entries.set(`${logicalIndex}\0${indexRevision}`, { logicalIndex, indexRevision });
    }
  }
  const declaredSearchIndexesBySchema = [...declaredSearchSchemas.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([schema, entries]) => ({
      schema,
      declaredIndexes: [...entries.values()].sort((left, right) =>
        left.logicalIndex.localeCompare(right.logicalIndex) || left.indexRevision.localeCompare(right.indexRevision)),
    }));
  const bindingSources = contract.handlers.map(handler => generatedBindingSource(handler, graphNodesById, graph.edges, slots.get(handler.node.id), emitJson)).join(',\n');
  return jsonPool.finalize(`
${generatedMainModuleEnteredSource}
import { mkdir, rm, writeFile } from 'node:fs/promises';
${executionTarget === 'local' ? "import { createServer } from 'node:http';" : ''}
import postgres from 'postgres';
${generatedSharedPostgresImport}
${generatedCompressedJsonImports}
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { applicationPostgresProcessPoolMax } from '@archimancy/archimancy/postgres-runtime-contract';
import { ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, archivePostgresCommandBookkeepingPartitions, canonicalApplicationCommandKey, compactPostgresModelChangesToFrontier, createAdaptiveIdlePoller, executePostgresModelCommand, maintainPostgresCommandBookkeeping, observePostgresOutboxLag, positionApplicationModelChanges, pruneRetiredPostgresSearchIndexes, recordPostgresModelCommandTerminalFailure, relayPostgresCommandOutbox, relayPostgresEventOutbox, resolveApplicationCommandBookkeepingRetentionFromEnv, resolveBookkeepingArchiveFromEnvironment, runApplicationModelBeforeCommit, subscribePostgresNotifyWakeup } from '@archimancy/archimancy/processor-runtime';
${queries.length > 0 ? "import { applicationCommandPrincipalValues, currentFunctionNativePostgresDatabase } from '@archimancy/archimancy/stream-worker-runtime';\nimport { createApplicationRelationalContext, withApplicationDatabaseRuntimeResolver } from '@archimancy/archimancy/query-runtime';\nimport { normalizeSchema } from '@archimancy/sdk/schema-runtime';" : ''}
import { createApplicationOperationAuthorityRuntime } from '@archimancy/operations';
${lakehouseRuntime.imports.join('\n')}
${contract.observability ? generatedApplicationTelemetryImports().join('\n') : ''}
${transport === 'rivet'
  ? "import { createRivetEventLog } from '@archimancy/runtime-rivet/event-log';\nimport { startRivetCommandProcessor } from '@archimancy/runtime-rivet/command-processor';"
  : aws
  ? "import { createKinesisEventLog, startKinesisCommandProcessor } from '@archimancy/runtime-aws/kinesis';"
  : "import { createJetStreamEventLog } from '@archimancy/runtime-nats/event-log';\nimport { startJetStreamCommandProcessor } from '@archimancy/runtime-nats/command-processor';"}
${callbackImports}
${generatedWorkerMemberSlots(members)}
${queryImports}
${partitionImports}
${jsonPool.declarationsPlaceholder}

${generatedRequiredEnvSource}
function controlDirectory(value) { const normalized = typeof value === 'string' ? value.trim().replace(/\\/+$/, '') : ''; if (!normalized.startsWith('/tmp/') || normalized.length > 200 || normalized.split('/').some((segment) => segment === '.' || segment === '..') || Array.from(normalized).some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127)) throw new Error('ARCHIMANCY_PROCESSOR_CONTROL_DIR must be a bounded absolute path under /tmp without traversal or control characters.'); return normalized; }
${generatedRequiredIntegerEnvSource('sentence')}
const eventTransport = ${JSON.stringify(transport)};
${transport === 'rivet'
  ? `const eventLogConsumer = ${JSON.stringify(contract.consumer)};`
  : aws
  ? "const eventLogStream = requiredEnv('ARCHIMANCY_KINESIS_STREAM');\nconst eventLogConsumer = requiredEnv('ARCHIMANCY_KINESIS_CONSUMER');"
  : `const eventLogServers = ${generatedApplicationEventLogServersSource()};
const eventLogStream = requiredEnv('ARCHIMANCY_NATS_STREAM');
const eventLogSubjectPrefix = requiredEnv('ARCHIMANCY_NATS_SUBJECT_PREFIX');
const eventLogConsumer = ${JSON.stringify(contract.consumer)};`}
const processorConcurrency = ${executionTarget === 'local' ? JSON.stringify(contract.processor.deployment.concurrency) : "requiredIntegerEnv('ARCHIMANCY_PROCESSOR_CONCURRENCY', 1, 64)"};
const processorDatabaseUrl = requiredEnv(${JSON.stringify(authorityConnection)});
const operationAuthoritySql = ${generatedSharedPostgresClient('processorDatabaseUrl')};
const operationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql: operationAuthoritySql,
  application: ${JSON.stringify(contract.graphName)},
  catalog: ${compressedGeneratedJson(contract.operationCatalog)},
  ${contract.authorityManifest ? `authorityManifest: ${compressedGeneratedJson(contract.authorityManifest)},` : ''}
});
${contract.observability ? generatedApplicationTelemetryRuntimeSource({ application: contract.graphName, service: `command-processor:${contract.processor.name}` }) : ''}
${generatedProcessorQueryRuntime(contract, emitJson)}
${lakehouseRuntime.source}
async function observeCommandProcessor(state, reason, outboxRefusals) {
  const observedAt = new Date();
  await operationAuthority.observe({
    id: ${JSON.stringify(`event-consumer:${contract.consumer}`)},
    domain: 'eventConsumer',
    subject: ${JSON.stringify(contract.consumer)},
    authority: 'provider',
    state,
    ...(reason ? { reason } : {}),
    source: eventTransport + '-command-processor',
    evidence: {
      consumer: ${JSON.stringify(contract.consumer)},
      concurrency: processorConcurrency,
      ...(outboxRefusals ? { refusedEvents: outboxRefusals.refusedEvents, heldEvents: outboxRefusals.heldEvents } : {}),
    },
    observedAt: observedAt.toISOString(),
    ...(state === 'running' || state === 'degraded'
      ? { expiresAt: new Date(observedAt.getTime() + ${Math.max(
        30_000,
        contract.retention.cleanupIntervalSeconds * 2_000,
      )}).toISOString() }
      : {}),
  });
}

const bindings = [
${bindingSources}
];

const controlDir = controlDirectory(process.env.ARCHIMANCY_PROCESSOR_CONTROL_DIR || ${JSON.stringify(contract.controlDirectory)});
const heartbeatPath = controlDir + '/heartbeat';
const readyPath = controlDir + '/ready';
let processorStartupDependency = 'initializing'; let processorStartupAttempt = 0; let processorStartupError;
${executionTarget === 'local' ? `let nativeReady = false;
const nativeHealthPort = requiredIntegerEnv('ARCHIMANCY_HEALTH_PORT', 1, 65535);
${generatedHealthProbeServerSource({
  serverVar: 'nativeHealth',
  mode: 'ready-only',
  readyExpression: 'nativeReady',
  bodyExpression: '{ ready: nativeReady, startupDependency: processorStartupDependency, startupAttempt: processorStartupAttempt, lastError: processorStartupError, operationAuthorityPhase: operationAuthority.preparationPhase, operationAuthorityWaitPoint: operationAuthority.preparationWaitPoint?.point, operationAuthorityWaitSinceUnixMs: operationAuthority.preparationWaitPoint?.sinceUnixMs }',
})}
await ${generatedAwaitHttpServerListenSource({
  serverVar: 'nativeHealth',
  portExpression: 'nativeHealthPort',
})};` : ''}
await mkdir(controlDir, { recursive: true });
await writeFile(heartbeatPath, String(Date.now()));
let heartbeatStopped = false;
let pendingHeartbeat;
const touchHeartbeat = () => {
  if (heartbeatStopped || pendingHeartbeat) return pendingHeartbeat ?? Promise.resolve();
  pendingHeartbeat = writeFile(heartbeatPath, String(Date.now()))
    .catch(() => undefined)
    .finally(() => { pendingHeartbeat = undefined; });
  return pendingHeartbeat;
};
const heartbeatInterval = setInterval(() => { void touchHeartbeat(); }, 10_000);
heartbeatInterval.unref?.();
const stopHeartbeat = async () => {
  heartbeatStopped = true;
  clearInterval(heartbeatInterval);
  await pendingHeartbeat;
};
// A startup dependency (PostgreSQL, the event log, the engine) is waited for,
// never a reason to exit: the processor stays live and not ready, keeps its
// heartbeat, and retries with backoff.
async function retryStartup(dependency, operation) {
  let delayMs = 1_000;
  let attempt = 0;
  while (true) {
    attempt += 1;
    processorStartupDependency = dependency;
    processorStartupAttempt = attempt;
    try {
      const value = await operation();
      processorStartupError = undefined;
      return value;
    } catch (error) {
      processorStartupError = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'archimancy-command-processor-startup-wait', dependency, attempt, retryDelayMs: delayMs, error: error instanceof Error ? error.message : String(error) }));
      await writeFile(heartbeatPath, String(Date.now()));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(60_000, delayMs * 2);
    }
  }
}

await retryStartup('PostgreSQL operation authority', () => operationAuthority.prepare());
await retryStartup('PostgreSQL', () => observePostgresOutboxLag({ sql: operationAuthoritySql }));
const eventLog = await retryStartup(eventTransport + ' event log', async () => {
  const candidate = ${rivet.kind === 'rivet'
    ? `createRivetEventLog({
        ${generatedRivetEventLogConnectionSource()},
        retentionSeconds: ${JSON.stringify(rivet.retentionSeconds)},${generatedRivetEventLogTopologyOptionsSource(rivet, '        ')}
      })`
    : aws
    ? `createKinesisEventLog({
        streamName: eventLogStream,
        checkpointTable: requiredEnv('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE'),
        region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION,
      })`
    : `createJetStreamEventLog({
        servers: eventLogServers,
        stream: eventLogStream,
        subjectPrefix: eventLogSubjectPrefix,
        connectionName: ${JSON.stringify(`archimancy-${contract.consumer}-outbox`)},
        credentials: process.env.ARCHIMANCY_NATS_CREDENTIALS, inboxPrefix: process.env.ARCHIMANCY_NATS_INBOX_PREFIX, token: process.env.ARCHIMANCY_NATS_TOKEN,
        user: process.env.ARCHIMANCY_NATS_USER,
        pass: process.env.ARCHIMANCY_NATS_PASSWORD,
        ...(process.env.ARCHIMANCY_NATS_STREAM_ENSURE ? { ensureStream: { replicas: Number(process.env.ARCHIMANCY_NATS_STREAM_REPLICAS ?? 1) } } : {}),
      })`};
  try {
    await candidate.verify();
    return candidate;
  } catch (error) {
    await candidate.drain().catch(() => undefined);
    throw error;
  }
});
const processor = await retryStartup(eventTransport + ' command consumer', () => ${rivet.kind === 'rivet'
  ? `startRivetCommandProcessor({
      ${generatedRivetEventLogConnectionSource()},
      consumer: eventLogConsumer,
      bindings,
      concurrency: processorConcurrency,
      databaseUrl: processorDatabaseUrl,
      retentionSeconds: ${JSON.stringify(rivet.retentionSeconds)},${generatedRivetEventLogTopologyOptionsSource(rivet, '      ')}
      logger: (record) => console.log(JSON.stringify(record)),
    })`
  : aws
  ? `startKinesisCommandProcessor({
      streamName: eventLogStream,
      checkpointTable: requiredEnv('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE'),
      consumer: eventLogConsumer,
      bindings,
      databaseUrl: processorDatabaseUrl,
      region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION,
      logger: (record) => console.log(JSON.stringify(record)),
    })`
  : `startJetStreamCommandProcessor({
      servers: eventLogServers,
      stream: eventLogStream,
      consumer: eventLogConsumer,
      subjectPrefix: eventLogSubjectPrefix,
      bindings,
      concurrency: processorConcurrency,
      databaseUrl: processorDatabaseUrl,
      ...(process.env.ARCHIMANCY_NATS_CONSUMER_FILTER_SUBJECTS ? { ensureConsumer: {
        filterSubjects: JSON.parse(process.env.ARCHIMANCY_NATS_CONSUMER_FILTER_SUBJECTS),
        ackWaitMs: Number(process.env.ARCHIMANCY_NATS_CONSUMER_ACK_WAIT_MS),
        maxDeliver: Number(process.env.ARCHIMANCY_NATS_CONSUMER_MAX_DELIVER),
        maxAckPending: Number(process.env.ARCHIMANCY_NATS_CONSUMER_MAX_ACK_PENDING),
      } } : {}),
      credentials: process.env.ARCHIMANCY_NATS_CREDENTIALS, inboxPrefix: process.env.ARCHIMANCY_NATS_INBOX_PREFIX, token: process.env.ARCHIMANCY_NATS_TOKEN,
      user: process.env.ARCHIMANCY_NATS_USER,
      pass: process.env.ARCHIMANCY_NATS_PASSWORD,
      logger: (record) => console.log(JSON.stringify(record)),
    })`});
await retryStartup('PostgreSQL processor observation', () => observeCommandProcessor('running'));
let relayStopping = false;
let lastCleanupAt = 0;
let archiveInFlight;
let maintenanceInFlight;
let modelChangesCompactionInFlight;
const processorPoolMax = applicationPostgresProcessPoolMax();
// Reserve pool headroom for live command processing and the hot outbox relay loop.
// Default poolMax (8) allows all 3 decoupled lanes; small pools rotate fairly across ticks.
const maxConcurrentMaintenanceLanes = processorPoolMax <= 3 ? 1 : processorPoolMax <= 5 ? 2 : 3;
const bookkeepingArchive = resolveBookkeepingArchiveFromEnvironment(${JSON.stringify(contract.graphName)});
const bookkeepingRetention = resolveApplicationCommandBookkeepingRetentionFromEnv(${JSON.stringify({ replayWindowSeconds: contract.retention.replayWindowSeconds, auditWindowSeconds: contract.retention.auditWindowSeconds, publishedOutboxWindowSeconds: contract.retention.publishedOutboxWindowSeconds, publicStreamWindowSeconds: contract.retention.publicStreamWindowSeconds })});
const relayController = new AbortController();
const relayPoller = createAdaptiveIdlePoller({ minMs: 250, maxMs: 5_000 });
const relayNotify = await subscribePostgresNotifyWakeup(operationAuthoritySql, ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL, () => relayPoller.wake(), { key: processorDatabaseUrl });
const relayClosed = (async () => {
  const yieldRelayLoop = () => new Promise((resolve) => setImmediate(resolve));
  const recordRelayProgress = () => { if (!heartbeatStopped) return touchHeartbeat(); };
  const maintenanceLanes = ['maintenance', 'modelChangesCompaction', 'archive'];
  let nextMaintenanceLane = 0;
  const activeMaintenanceLanes = () => (archiveInFlight ? 1 : 0) + (modelChangesCompactionInFlight ? 1 : 0) + (maintenanceInFlight ? 1 : 0);
  const relayFailures = {
    eventOutbox: undefined,
    commandOutbox: undefined,
    modelChangePosition: undefined,
  };
  while (!relayStopping) {
    let publishedAny = false;
    let nextCommandDueInMs;
    try {
      const result = await relayPostgresEventOutbox({ sql: operationAuthoritySql, eventLog, limit: 100, signal: relayController.signal, onProgress: recordRelayProgress });
      relayFailures.eventOutbox = undefined;
      if (result.published > 0) {
        publishedAny = true;
        console.log(JSON.stringify({ event: 'archimancy-event-outbox-relayed', ...result }));
      }
      if (result.refused) {
        // The event log refused these events permanently. Each row keeps its refusal and waits for an operator
        // to replay or dismiss it, holding the later events of its partition; other partitions keep flowing.
        publishedAny = true;
        console.error(JSON.stringify({ event: 'archimancy-event-outbox-refused', refused: result.refused }));
        await observeCommandProcessor('degraded', 'event-outbox-refused', await observePostgresOutboxLag({ sql: operationAuthoritySql }));
      }
    } catch (error) {
      relayFailures.eventOutbox = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'archimancy-event-outbox-relay-failure', error: relayFailures.eventOutbox }));
    }
    if (relayStopping) break;
    await yieldRelayLoop();
    try {
      const commandResult = await relayPostgresCommandOutbox({ sql: operationAuthoritySql, eventLog, limit: 100, signal: relayController.signal, onProgress: recordRelayProgress });
      relayFailures.commandOutbox = undefined;
      nextCommandDueInMs = commandResult.nextDueInMs;
      if (commandResult.published > 0) {
        publishedAny = true;
        console.log(JSON.stringify({ event: 'archimancy-command-outbox-relayed', ...commandResult }));
      }
      if (commandResult.refused) {
        // The event log refused these commands permanently; each row records its refusal for the waiting caller.
        publishedAny = true;
        console.error(JSON.stringify({ event: 'archimancy-command-outbox-refused', refused: commandResult.refused }));
      }
    } catch (error) {
      relayFailures.commandOutbox = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'archimancy-command-outbox-relay-failure', error: relayFailures.commandOutbox }));
    }
    if (relayStopping) break;
    // Readers position committed model changes before they read; this keeps the unread backlog bounded when none do.
    let changeFrontier;
    try {
      changeFrontier = await positionApplicationModelChanges((text, parameters) => operationAuthoritySql.unsafe(text, [...parameters]));
      relayFailures.modelChangePosition = undefined;
    } catch (error) {
      relayFailures.modelChangePosition = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'archimancy-model-change-position-failure', error: relayFailures.modelChangePosition }));
    }
    const now = Date.now();
    if (!relayStopping && now - lastCleanupAt >= ${contract.retention.cleanupIntervalSeconds * 1_000}) {
      lastCleanupAt = now;
      const frontierForCompaction = changeFrontier;
      const declaredSearchSchemasForMaintenance = ${JSON.stringify(declaredSearchIndexesBySchema)};
      const laneStarters = {
        archive: () => {
          if (!bookkeepingArchive || archiveInFlight) return false;
          archiveInFlight = (async () => {
          try {
            const archive = await archivePostgresCommandBookkeepingPartitions({
              sql: operationAuthoritySql,
              application: ${JSON.stringify(contract.graphName)},
              sink: bookkeepingArchive.sink,
              baseUri: bookkeepingArchive.baseUri,
              retention: bookkeepingRetention,
              signal: relayController.signal,
              onProgress: recordRelayProgress,
              onPartitionArchived: async () => {
                if (relayStopping || maintenanceInFlight) return;
                const task = (async () => {
                  try {
                    await maintainPostgresCommandBookkeeping({
                      sql: operationAuthoritySql,
                      batchSize: ${contract.retention.cleanupBatchSize},
                      retention: bookkeepingRetention,
                      requireArchive: true,
                      daysAhead: 0,
                      signal: relayController.signal,
                      onProgress: recordRelayProgress,
                    });
                  } catch (error) {
                    console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'bookkeeping', error: error instanceof Error ? error.message : String(error) }));
                  } finally {
                    if (maintenanceInFlight === task) maintenanceInFlight = undefined;
                  }
                })();
                maintenanceInFlight = task;
                await task;
              },
            });
            console.log(JSON.stringify({ event: 'archimancy-command-processor-archive', archive }));
          } catch (error) {
            console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'archive', error: error instanceof Error ? error.message : String(error) }));
          } finally {
            archiveInFlight = undefined;
          }
          })();
          return true;
        },
        modelChangesCompaction: () => {
          if (modelChangesCompactionInFlight || frontierForCompaction === undefined) return false;
          modelChangesCompactionInFlight = (async () => {
          try {
            const modelChangesCompacted = await compactPostgresModelChangesToFrontier({
              sql: operationAuthoritySql,
              safeBeforeCommitPosition: frontierForCompaction,
              retentionSeconds: Math.min(bookkeepingRetention.replayWindowSeconds, 2 * 60 * 60),
              declaredProcessors: ${JSON.stringify(graph.nodes.filter((node) => node.kind === 'streamProcessor').map((node) => node.name).sort())},
              batchSize: 10_000,
              maxBatches: 100,
              signal: relayController.signal,
              onProgress: recordRelayProgress,
            });
            if (modelChangesCompacted) {
              console.log(JSON.stringify({ event: 'archimancy-model-changes-compacted', modelChangesCompacted }));
            }
          } catch (error) {
            console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'modelChangesCompaction', error: error instanceof Error ? error.message : String(error) }));
          } finally {
            modelChangesCompactionInFlight = undefined;
          }
          })();
          return true;
        },
        maintenance: () => {
          if (maintenanceInFlight) return false;
          maintenanceInFlight = (async () => {
          try {
            let cleanup;
            try {
              cleanup = await maintainPostgresCommandBookkeeping({
                sql: operationAuthoritySql,
                bindingIds: ${JSON.stringify(contract.retention.bindingIds)},
                batchSize: ${contract.retention.cleanupBatchSize},
                retention: bookkeepingRetention,
                requireArchive: Boolean(bookkeepingArchive),
                signal: relayController.signal,
                onProgress: recordRelayProgress,
              });
            } catch (error) {
              console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'bookkeeping', error: error instanceof Error ? error.message : String(error) }));
            }
            if (relayStopping) return;
            const retiredSearchIndexes = [];
            for (const entry of declaredSearchSchemasForMaintenance) {
              if (relayStopping) break;
              try {
                const pruned = await pruneRetiredPostgresSearchIndexes({
                  sql: operationAuthoritySql,
                  schema: entry.schema,
                  declaredIndexes: entry.declaredIndexes,
                  graceSeconds: 3_600,
                  batchSize: 2_000,
                  maxBatches: 20,
                  signal: relayController.signal,
                  onProgress: recordRelayProgress,
                });
                if (pruned.deletedDocuments > 0 || pruned.deletedAppliedChanges > 0 || pruned.deletedGenerations > 0 || pruned.deletedIndexRows > 0) {
                  retiredSearchIndexes.push({ schema: entry.schema, ...pruned });
                }
              } catch (error) {
                console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'searchIndexPrune', schema: entry.schema, error: error instanceof Error ? error.message : String(error) }));
              }
            }
            if (relayStopping) return;
            let databaseLag;
            try {
              databaseLag = await observePostgresOutboxLag({ sql: operationAuthoritySql });
            } catch (error) {
              console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'databaseLag', error: error instanceof Error ? error.message : String(error) }));
            }
            let consumerLag;
            try {
              consumerLag = await eventLog.consumerLag(${JSON.stringify(contract.consumer)});
            } catch (error) {
              console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'consumerLag', error: error instanceof Error ? error.message : String(error) }));
            }
            const activeRelayFailures = Object.fromEntries(Object.entries(relayFailures).filter(([, message]) => message !== undefined));
            const hasRelayFailure = Object.keys(activeRelayFailures).length > 0;
            console.log(JSON.stringify({ event: 'archimancy-command-processor-observation', ...(cleanup ? { cleanup } : {}), ...(retiredSearchIndexes.length > 0 ? { retiredSearchIndexes } : {}), ...(databaseLag ? { databaseLag } : {}), ...(consumerLag !== undefined ? { consumerLag } : {}), ...(hasRelayFailure ? { relayFailures: activeRelayFailures } : {}) }));
            // Refused events, and active relay/positioning failures, keep the processor marked degraded until resolved.
            if (databaseLag) {
              if (databaseLag.refusedEvents > 0) {
                await observeCommandProcessor('degraded', 'event-outbox-refused', hasRelayFailure ? { ...databaseLag, relayFailures: activeRelayFailures } : databaseLag);
              } else if (hasRelayFailure) {
                await observeCommandProcessor('degraded', 'outbox-relay-failure', { ...databaseLag, relayFailures: activeRelayFailures });
              } else {
                await observeCommandProcessor('running');
              }
            } else if (hasRelayFailure) {
              await observeCommandProcessor('degraded', 'outbox-relay-failure', { relayFailures: activeRelayFailures });
            }
          } catch (error) {
            console.error(JSON.stringify({ event: 'archimancy-bookkeeping-maintenance-failure', error: error instanceof Error ? error.message : String(error) }));
          } finally {
            maintenanceInFlight = undefined;
          }
          })();
          return true;
        },
      };
      const startLane = nextMaintenanceLane;
      for (let offset = 0; offset < maintenanceLanes.length; offset += 1) {
        if (activeMaintenanceLanes() >= maxConcurrentMaintenanceLanes) break;
        const laneIndex = (startLane + offset) % maintenanceLanes.length;
        const lane = maintenanceLanes[laneIndex];
        if (laneStarters[lane]()) {
          nextMaintenanceLane = (laneIndex + 1) % maintenanceLanes.length;
        }
      }
    }
    if (!heartbeatStopped) await touchHeartbeat();
    if (relayStopping) break;
    if (publishedAny) {
      relayPoller.recordActive();
      await relayPoller.wait(10, relayController.signal);
    } else {
      const idleDelayMs = relayPoller.recordIdle();
      const waitMs = typeof nextCommandDueInMs === 'number' && Number.isFinite(nextCommandDueInMs)
        ? Math.min(idleDelayMs, Math.max(25, nextCommandDueInMs))
        : idleDelayMs;
      await relayPoller.wait(waitMs, relayController.signal);
    }
  }
})();
await writeFile(readyPath, 'ready\\n');
processorStartupDependency = 'ready';
${executionTarget === 'local' ? 'nativeReady = true;' : ''}
if (!heartbeatStopped) await touchHeartbeat();
let draining;
const drain = (signal) => {
  // Both termination signals must join the same outcome. Returning early from
  // an async function would report success while the first drain is in flight.
  draining ??= (async () => {
    console.log(JSON.stringify({ event: 'archimancy-command-processor-draining', signal }));
    relayStopping = true;
    if (typeof stopHeartbeat === 'function') await stopHeartbeat();
    if (typeof relayController !== 'undefined') relayController.abort();
    if (typeof relayNotify !== 'undefined') await relayNotify.close();
    ${executionTarget === 'local' ? `nativeReady = false; ${generatedCloseServerSource('nativeHealth', { rejectOnError: true })}` : ''}
    await rm(readyPath, { force: true });
    await rm(heartbeatPath, { force: true });
    await processor.drain();
    await relayClosed;
    await Promise.all([
      typeof archiveInFlight !== 'undefined' ? archiveInFlight.catch(() => undefined) : undefined,
      typeof maintenanceInFlight !== 'undefined' ? maintenanceInFlight.catch(() => undefined) : undefined,
      typeof modelChangesCompactionInFlight !== 'undefined' ? modelChangesCompactionInFlight.catch(() => undefined) : undefined,
    ]);
    // A relay iteration already admitted before shutdown may write one final
    // heartbeat. Remove it after joining, before reporting the stopped outcome.
    await rm(heartbeatPath, { force: true });
    await eventLog.drain();
    await observeCommandProcessor('cancelled', signal);
    await Promise.all([operationAuthoritySql.end({ timeout: 5 })${contract.observability ? ', closeApplicationTelemetryRuntime()' : ''}${lakehouseRuntime.closeExpression ? `, ${lakehouseRuntime.closeExpression}` : ''}]);
  })();
  return draining;
};
const terminate = (signal) => {
  void drain(signal).then(
    () => process.exit(0),
    (error) => {
      console.error(JSON.stringify({ event: 'archimancy-command-processor-drain-failure', signal, error: error instanceof Error ? error.message : String(error) }));
      process.exit(1);
    },
  );
};
${generatedSignalHandlersSource('terminate', { passSignal: true })}
await processor.closed;
`).trimStart();
}

function generatedProcessorQueryRuntime(contract: ProcessorContract, emitJson: (value: unknown) => string = JSON.stringify): string {
  const queries = uniqueProcessorQueries(contract);
  if (queries.length === 0) return '';
  const definitions = queries.map((query) => {
    const operationId = query.publicId ?? `${query.name}.${query.version}`;
    const invocation = query.handlerInvocation === 'input-context'
      ? `${commandQueryCallbackVariable(query.id, 'run')}(input, Object.assign(relational, { principal }))`
      : `${commandQueryCallbackVariable(query.id, 'run')}({ context: relational, principal, input, database: definition.database })`;
    return `${JSON.stringify(query.id)}: Object.freeze({
      id: ${JSON.stringify(operationId)},
      input: commandQuerySchema(${emitJson(query.input.jsonSchema)}, ${JSON.stringify(`${operationId}.input`)}),
      output: commandQuerySchema(${emitJson(query.output.jsonSchema)}, ${JSON.stringify(`${operationId}.output`)}),
      budgets: ${emitJson(query.budgets)},
      database: Object.freeze(${emitJson(query.database)}),
      authorize: ${commandQueryCallbackVariable(query.id, 'authorize')},
      run: (input, relational, principal, definition) => withApplicationDatabaseRuntimeResolver(
        (binding) => relational.database(binding),
        () => ${invocation},
      ),
    })`;
  }).join(',\n');
  return `
function commandQuerySchema(json, name) {
  const schema = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema: json }, name);
  return value => {
    const result = schema.validate(value);
    if (!result.ok) throw createApplicationSchemaValidationFailure('archimancy-command-query-schema-invalid: ' + name + ': ' + result.error.message, result.error);
    return result.value;
  };
}
const commandQueryContracts = Object.freeze({ ${definitions} });
async function runCommandQuery(id, rawInput, context) {
  const definition = commandQueryContracts[id];
  if (!definition) throw new Error('archimancy-command-query-undeclared: ' + id);
  const input = definition.input(rawInput);
  const principal = context.principal;
  if (!principal) throw new Error('archimancy-command-query-principal-required: ' + definition.id);
  const allowed = await definition.authorize({ principal, context: context.trustedContext, input });
  if (!allowed) throw new Error('archimancy-command-query-denied: ' + definition.id);
  const database = currentFunctionNativePostgresDatabase();
  if (!database) throw new Error('archimancy-command-query-transaction-required: ' + definition.id);
  const relational = createApplicationRelationalContext({
    databases: [{ binding: definition.database, db: database }],
    admittedContext: {
      values: { ...context.trustedContext, ...applicationCommandPrincipalValues(principal) },
      digestSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET'),
    },
  });
  let timeout;
  try {
    const result = await Promise.race([
      relational.run(definition.database, () => definition.run(input, relational, principal, definition)),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('archimancy-command-query-timeout: ' + definition.id)), definition.budgets.timeoutMs); }),
    ]);
    const output = definition.output(result);
    if (Array.isArray(output) && output.length > definition.budgets.maxRows) throw new Error('archimancy-command-query-row-limit: ' + definition.id);
    if (Buffer.byteLength(JSON.stringify(output)) > definition.budgets.maxResultBytes) throw new Error('archimancy-command-query-result-too-large: ' + definition.id);
    return output;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
`;
}

function generatedBindingSource(
  handler: ProcessorContract['handlers'][number],
  graphNodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  graphEdges: readonly ApplicationGraph['edges'][number][],
  slot?: string,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const eventDeclarations = handler.events.map((event) =>
    `const ${event.identifier}Contract = Object.freeze({ ...${emitJson(event.definition)}${event.partition ? `, partition: ${event.partition.variableName}` : ''} });`,
  ).join('\n      ');
  const commandDeclarations = handler.commands.map((command) =>
    `const ${commandCallbackBindingVariable(command.identifier)}Contract = ${emitJson(command.definition)};`,
  ).join('\n      ');
  const outbox = handler.events.map((event) => `${event.identifier}Contract`).join(', ');
  const commands = handler.commands.map((command) =>
    `${commandCallbackBindingVariable(command.identifier)}Contract`,
  ).join(', ');
  const completionEventIdentifier = handler.node.completionEvent
    ? handler.node.eventBindings?.find(
        (binding) =>
          binding.event.nodeId === handler.node.completionEvent?.nodeId,
      )?.identifier
    : undefined;
  if (handler.node.completionEvent && !completionEventIdentifier) {
    throw new Error(
      `Generated processor ${handler.node.id} has no callback binding for completion event ${handler.node.completionEvent.nodeId}.`,
    );
  }
  const keySource = handler.node.key.source;
  const idempotencySource = handler.node.idempotencyKey?.source;
  const writtenModels = commandHandlerWrittenModels(handler.node.transaction.modelBindings);
  const modelBindingDeclarations = (handler.node.transaction.modelBindings ?? [])
    .map((binding) => {
      const model = handler.models.find((candidate) => candidate.id === binding.model.nodeId);
      if (!model) throw new Error(`Generated processor model binding ${binding.identifier} references missing model ${binding.model.nodeId}.`);
      return `const ${commandCallbackBindingVariable(binding.identifier)} = ${nestedApplicationReadModelFacadeSource(model.name,
        { includeWrites: true, readsForEdit: writtenModels.has(binding.model.nodeId) })};`;
    })
    .join('\n        ');
  const eventBindingDeclarations = handler.events
    .map((event) => `const ${commandCallbackBindingVariable(event.identifier)} = Object.freeze({
          ...${event.identifier}Contract,
          emit(payload) {
            context.emit(${event.identifier}Contract, payload);
            return Object.freeze({
              kind: "applicationStagedEffect",
              effect: "event",
              contract: ${event.identifier}Contract.id,
            });
          },
        });`)
    .join('\n        ');
  const commandBindingDeclarations = handler.commands
    .map((command) => `const ${commandCallbackBindingVariable(command.identifier)} = Object.assign(
          (payload) => {
            const idempotencyKey = ${command.idempotencySource
              ? `(${command.idempotencySource})(payload)`
              : `context.id(${JSON.stringify(`staged-command:${command.definition.id}`)})`};
            const targetKey = canonicalApplicationCommandKey((${command.keySource})(payload, undefined, idempotencyKey));
            context.send(${commandCallbackBindingVariable(command.identifier)}Contract, payload, { targetKey, idempotencyKey });
            return Object.freeze({
              kind: "applicationStagedEffect",
              effect: "command",
              contract: ${commandCallbackBindingVariable(command.identifier)}Contract.id,
              then() {
                throw new Error("Transaction-staged commands cannot be awaited before commit.");
              },
            });
          },
          {
            operation: Object.freeze({
              id: ${commandCallbackBindingVariable(command.identifier)}Contract.id,
              model: ${JSON.stringify(command.definition.name.split('.')[0] ?? command.definition.name)},
              name: ${JSON.stringify(command.definition.name)},
              operation: "custom",
            }),
          },
        );`)
    .join('\n        ');
  const queryBindingDeclarations = handler.queries
    .map(({ identifier, query }) =>
      `const ${commandCallbackBindingVariable(identifier)} = (input) => runCommandQuery(${JSON.stringify(query.id)}, input, context);`)
    .join('\n        ');
  const directBindingDeclarations = [
    modelBindingDeclarations,
    eventBindingDeclarations,
    commandBindingDeclarations,
    queryBindingDeclarations,
    handler.node.beforeCommit
      ? `const __archimancyRunBeforeCommit = runApplicationModelBeforeCommit;
        const __archimancyBeforeCommit = ${slot ? 'member' : commandBeforeCommitVariable(handler.node.id)}(${nestedCommandCallbackBindingsSource(commandCallbackBindingEntries(handler.node))});`
      : '',
    handler.node.handlerCallback
      ? `const __archimancyCommandHandler = ${slot && !handler.node.beforeCommit ? 'member' : commandHandlerVariable(handler.node.id)}(${nestedCommandCallbackBindingsSource(commandCallbackBindingEntries(handler.node))});`
      : '',
  ].filter(Boolean).join('\n        ');
  const source = handler.node.handlerCallback
    ? '__archimancyCommandHandler'
    : slot && !handler.node.beforeCommit
      ? 'member()'
      : `(${handler.node.handlerSource})`;
  const handlerSource = directBindingDeclarations
    ? `async (...args) => {
        const context = args[2];
        ${directBindingDeclarations}
        return (${source})(...args);
      }`
    : source;
  return `  {
    bindingId: ${JSON.stringify(handler.node.name)},
    contract: ${emitJson(handler.command)},
    async revalidateAuthorization(receipt, boundary, delivery) {
      return operationAuthority.revalidate(
        receipt,
        boundary,
        delivery.context?.digest ?? receipt.trustedContextDigest,
      );
    },
    async releaseAuthorization(receipt, envelopeId) {
      await operationAuthority.releaseEnvelope(receipt, envelopeId);
    },
    async execute(input, delivery) {
      ${slot ? `return invokeApplicationMember(${slot}, async member => {` : ''}
      ${eventDeclarations}
      ${commandDeclarations}
      const targetKey = delivery.targetKey ?? canonicalApplicationCommandKey((${keySource})(input, delivery.context, delivery.id));
      const idempotencyKey = delivery.idempotencyKey ?? ${idempotencySource ? `(${idempotencySource})(input)` : 'delivery.id'};
      return executePostgresModelCommand({
        bindingId: ${JSON.stringify(handler.node.name)},
        operation: ${JSON.stringify(modelCommandOperation(handler.operation.kind))},
        command: ${emitJson(handler.command)},
        errors: ${emitJson(handler.command.errors.map((error) => error.name))},
        schemas: ${emitJson({ input: handler.command.input.jsonSchema, output: handler.command.output.jsonSchema, errors: Object.fromEntries(handler.command.errors.map((error) => [error.name, error.schema.jsonSchema])), events: Object.fromEntries(handler.events.map((event) => [event.definition.id, event.schema])), commands: Object.fromEntries(handler.commands.map((command) => [command.definition.id, command.schema])) })},
        model: ${emitJson(handler.model.runtime)},
        models: ${emitJson(handler.models.map((model) => model.runtime))},
        selfRead: ${String(handler.node.transaction.selfRead === true)},
        ${commandHandlerEditModelsSource(handler.node.transaction.editModels, handler.models, handler.node.transaction.createOnlyModels)}
        ${handler.appendOnly ? `appendOnly: ${emitJson(handler.appendOnly)},` : ''}
        historyModels: ${emitJson(handler.node.transaction.history.map((reference) => handler.models.find((model) => model.id === reference.nodeId)?.name).filter(Boolean))},
        retry: ${emitJson(handler.node.retry)},
        message: { ...delivery, input, targetKey, idempotencyKey },
        history: ${String(handler.node.transaction.history.some((reference) => reference.nodeId === handler.model.id))},
        outbox: [${outbox}],
        ${(() => {
          const granularity = nativeModelChangeLogGranularity(graphNodes, graphEdges, handler.model.runtime.name);
          return granularity !== 'row' ? `changeLogGranularity: ${JSON.stringify(granularity)},` : '';
        })()}
        ${(() => {
          const suppressed = suppressedUnconsumedModelLifecycleEvents(
            graphNodes,
            graphEdges,
            handler.events.map((event) => event.definition.id),
          );
          return suppressed.length > 0 ? `suppressedEvents: ${emitJson(suppressed)},` : '';
        })()}
        ${completionEventIdentifier
          ? `completionEvent: ${commandCallbackBindingVariable(completionEventIdentifier)}Contract,`
          : ''}
        commands: [${commands}],
        ordering: ${emitJson(handler.node.ordering)},
        ${handler.node.recordSnapshot === false ? 'recordSnapshot: false,' : ''}
        ${handler.node.missing === 'allow' ? "missing: 'allow'," : ''}
        ${handler.node.missingRoute ? `missingRoute: ${emitJson(handler.node.missingRoute)},` : ''}
        ${handler.node.initializeCallback
          ? `initialize: ${commandInitializeVariable(handler.node.id)}({}),`
          : handler.node.initializeSource
            ? `initialize: (${handler.node.initializeSource}),`
            : ''}
        handler: ${handlerSource},
        withinAuthorityTransaction: (transaction, work) => operationAuthority.withinTransaction(transaction, work),
        revalidateAuthorization: (receipt, boundary, context) =>
          operationAuthority.revalidate(receipt, boundary, context.trustedContextDigest, context.transaction),
        databaseUrl: delivery.databaseUrl,
      });
      ${slot ? '});' : ''}
    },
    async recordTerminalFailure(input, delivery, failure) {
      const targetKey = delivery.targetKey ?? canonicalApplicationCommandKey((${keySource})(input, delivery.context, delivery.id));
      const idempotencyKey = delivery.idempotencyKey ?? ${idempotencySource ? `(${idempotencySource})(input)` : 'delivery.id'};
      return recordPostgresModelCommandTerminalFailure({
        withinAuthorityTransaction: (transaction, work) => operationAuthority.withinTransaction(transaction, work),
        bindingId: ${JSON.stringify(handler.node.name)},
        command: ${JSON.stringify(handler.command)},
        model: ${JSON.stringify(handler.model.runtime)},
        message: { ...delivery, input, targetKey, idempotencyKey },
        databaseUrl: delivery.databaseUrl,
      }, failure);
    },
  }`;
}

function modelCommandOperation(
  kind: ApplicationOperationCatalog['operations'][number]['kind'],
): 'create' | 'update' | 'delete' | 'custom' {
  if (kind === 'model.create') return 'create';
  if (kind === 'model.update') return 'update';
  if (kind === 'model.delete') return 'delete';
  return 'custom';
}

function commandBeforeCommitModule(handlerId: string): string {
  return `before-commit-${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

function commandBeforeCommitVariable(handlerId: string): string {
  return `beforeCommit_${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

function commandHandlerModule(handlerId: string): string {
  return `command-handler-${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

function commandHandlerVariable(handlerId: string): string {
  return `commandHandler_${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

function commandInitializeModule(handlerId: string): string {
  return `command-init-${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

function commandInitializeVariable(handlerId: string): string {
  return `commandInit_${createHash('sha256').update(handlerId).digest('hex').slice(0, 12)}`;
}

async function writeCommandCallbackModule(
  directory: string,
  name: string,
  handler: ApplicationCommandHandlerNode,
  memberImports: boolean,
): Promise<void> {
  const options = commandBeforeCommitModuleOptions(handler);
  if (!options) throw new Error(`Command handler ${handler.id} has no before-commit callback.`);
  await writeGeneratedBuildInput(
    join(directory, `${name}.generated.ts`),
    generatedCallbackFactoryModule({ ...options, ...(memberImports ? { memberImports } : {}) }),
  );
}

async function writeCommandHandlerCallbackModule(
  directory: string,
  name: string,
  handler: ApplicationCommandHandlerNode,
  memberImports: boolean,
): Promise<void> {
  const callback = handler.handlerCallback;
  if (!callback) throw new Error(`Command handler ${handler.id} has no serialized handler callback.`);
  await writeGeneratedBuildInput(
    join(directory, `${name}.generated.ts`),
    generatedCallbackFactoryModule({
      source: callback.source,
      ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
      injectedIdentifiers: commandCallbackBindingIdentifiers(handler),
      exportName: 'createCallback',
      ...(memberImports ? { memberImports } : {}),
    }),
  );
}

async function writeCommandInitializeCallbackModule(
  directory: string,
  name: string,
  handler: ApplicationCommandHandlerNode,
): Promise<void> {
  const callback = handler.initializeCallback;
  if (!callback) throw new Error(`Command handler ${handler.id} has no serialized initialize callback.`);
  await writeGeneratedBuildInput(
    join(directory, `${name}.generated.ts`),
    generatedCallbackFactoryModule({
      source: callback.source,
      ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
      injectedIdentifiers: [],
      exportName: 'createCallback',
    }),
  );
}

/** The before-commit (or serialized handler) callback's factory options, shared with in-place Local replacement. */
export function commandBeforeCommitModuleOptions(handler: ApplicationCommandHandlerNode): GeneratedCallbackFactoryModuleOptions | undefined {
  const callback = handler.beforeCommit ?? handler.handlerCallback;
  return callback ? {
    source: callback.source,
    ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
    injectedIdentifiers: commandCallbackBindingIdentifiers(handler),
    exportName: 'createCallback',
  } : undefined;
}

/** Local development members: the processor's command callbacks it can
 * replace in place, by handler id. Selected only while Local member emission is on. */
function localProcessorMembers(graph: ApplicationGraph, contract: ProcessorContract, executionTarget: string) {
  if (executionTarget !== 'local' || !localQueryMemberEmissionSelected()) return new Map<string, LocalWorkerMember>();
  return new Map(contract.handlers.flatMap(({ node }) => {
    const member = localWorkerMember(contract.processor.id, node, graph);
    return member ? [[node.id, member] as const] : [];
  }));
}

async function writeEventPartitionModule(
  directory: string,
  partition: EventPartitionContract,
): Promise<void> {
  await writeGeneratedBuildInput(
    join(directory, `${partition.moduleName}.generated.ts`),
    generatedCallbackFactoryModule({
      source: partition.source,
      ...(partition.dependencies
        ? { dependencies: partition.dependencies }
        : {}),
      injectedIdentifiers: [],
      exportName: 'createCallback',
    }),
  );
}

function eventPartitionContract(
  stream: ApplicationStreamNode,
): EventPartitionContract {
  const suffix = createHash('sha256').update(stream.id).digest('hex').slice(0, 12);
  return {
    streamId: stream.id,
    source: stream.partitionSource,
    ...(stream.partitionDependencies
      ? { dependencies: stream.partitionDependencies }
      : {}),
    moduleName: `event-partition-${suffix}`,
    variableName: `eventPartition_${suffix}`,
  };
}

function uniqueEventPartitions(
  contract: ProcessorContract,
): readonly EventPartitionContract[] {
  const partitions = new Map<string, EventPartitionContract>();
  for (const handler of contract.handlers) {
    for (const event of handler.events) {
      if (event.partition) partitions.set(event.partition.streamId, event.partition);
    }
  }
  return [...partitions.values()];
}

function commandCallbackBindingIdentifiers(
  handler: ApplicationCommandHandlerNode,
): readonly string[] {
  return nestedApplicationCallbackBindingRoots(
    commandCallbackBindingEntries(handler).map(({ path }) => path),
  );
}

function commandCallbackBindingEntries(
  handler: ApplicationCommandHandlerNode,
): readonly { readonly path: string; readonly value: string }[] {
  return [
    ...(handler.transaction.modelBindings ?? []).map(
      (binding) => ({
        path: binding.identifier,
        value: commandCallbackBindingVariable(binding.identifier),
      }),
    ),
    ...(handler.eventBindings ?? []).map((binding) => ({
      path: binding.identifier,
      value: commandCallbackBindingVariable(binding.identifier),
    })),
    ...(handler.commandBindings ?? []).map((binding) => ({
      path: binding.identifier,
      value: commandCallbackBindingVariable(binding.identifier),
    })),
    ...(handler.queryBindings ?? []).map((binding) => ({
      path: binding.identifier,
      value: commandCallbackBindingVariable(binding.identifier),
    })),
  ];
}

function commandCallbackBindingVariable(identifier: string): string {
  return nestedApplicationCallbackVariable(identifier, 'callbackBinding');
}

function nestedCommandCallbackBindingsSource(
  entries: readonly { readonly path: string; readonly value: string }[],
): string {
  return nestedApplicationCallbackObjectSource(entries, { freezeNested: true });
}

function processorResources(graph: ApplicationGraph, contract: ProcessorContract, image: string, digest: string, implementationPlan?: ApplicationImplementationPlan): readonly GeneratedApplicationProcessorResource[] {
  const labels = { 'app.kubernetes.io/name': contract.consumer, 'app.kubernetes.io/component': 'command-processor', 'app.kubernetes.io/managed-by': 'archimancy' };
  const metadata = { name: contract.consumer, ...(contract.namespace ? { namespace: contract.namespace } : {}), labels };
  const model = contract.handlers[0]?.model.runtime;
  if (!model) throw new Error(`Generated processor ${contract.processor.id} has no model runtime.`);
  // The resolved graph is the authority for physical delivery. Only an
  // explicitly provider-backed connection with a concrete provider identity is
  // local-supervisor material; malformed or mixed connections remain
  // fail-closed through the Kubernetes projection assertion below.
  if (model.connectionKind === 'provider') {
    assertSelectedLocalProviderSet(graph, contract.handlers[0]?.model.id ?? '', model, contract.provider.id, implementationPlan, contract.processor.id);
    return [];
  }
  assertKubernetesDatabaseConnection(model, 'Kubernetes command processor');
  // Rivet streams need no broker resources; the deployment graph adds the
  // selected ActorRuntime.rivet's engine connection to this workload.
  const rivet = applicationEventLogTransportSelection(contract.provider).kind === 'rivet';
  const contributions: GeneratedEnvironmentContribution[] = [
    ['its runtime', [
      ...(rivet ? applicationRivetEventLogEnvironment(contract.provider) : [
        { name: 'ARCHIMANCY_NATS_SERVERS', value: applicationGraphJsonStringArray(contract.servers) },
        { name: 'ARCHIMANCY_NATS_STREAM', value: contract.stream },
        { name: 'ARCHIMANCY_NATS_SUBJECT_PREFIX', value: contract.subjectPrefix },
      ]),
      { name: 'ARCHIMANCY_PROCESSOR_CONCURRENCY', value: processorEnvironmentInteger(contract.processor.deployment.concurrency) },
      // A connection per concurrently processed message, plus a reserve; a templated concurrency keeps the default.
      ...(typeof contract.processor.deployment.concurrency === 'number' ? [{ name: applicationPostgresPoolMaxEnvironment,
        value: String(applicationPostgresWorkloadPoolCeiling({ concurrency: contract.processor.deployment.concurrency })) }] : []),
      secretKeyRefEnv(model.connectionEnvName, model.secretName, model.secretKey),
      ...(model.connectionEnvName !== 'DATABASE_URL' ? [secretKeyRefEnv('DATABASE_URL', model.secretName, model.secretKey)] : []),
      { name: 'ARCHIMANCY_PROCESSOR_CONTROL_DIR', value: contract.controlDirectory },
    ]],
  ];
  if (!rivet) contributions.push(['its event log credentials', applicationNatsCredentialEnvironment(contract.connectionSecret, true)]);
  const consumer = processorEventConsumer(contract);
  const filterSubjects = consumer.filterSuffixes.map(suffix => applicationGraphInterpolate(contract.subjectPrefix, `.${suffix}`));
  // A stream behind account credentials is reachable only with them. The JetStream controller holds none, so its
  // Consumer resource is refused (Authorization Violation); the processor ensures its own durable consumer with
  // the credentials it already holds.
  const processorEnsuresConsumer = rivet || contract.connectionSecret?.authMode === 'credentials';
  if (!rivet && processorEnsuresConsumer) {
    // Nothing else creates a credentialed stream: the account user holds the stream-create permission for exactly
    // this stream, so the processor creates it when absent (never altering an existing one).
    contributions.push(['its credentialed stream', [
      ...processorCredentialedStreamEnvironment(contract),
      { name: 'ARCHIMANCY_NATS_CONSUMER_FILTER_SUBJECTS', value: applicationGraphJsonStringArray(filterSubjects) },
      { name: 'ARCHIMANCY_NATS_CONSUMER_ACK_WAIT_MS', value: String(consumer.ackWaitMs) },
      { name: 'ARCHIMANCY_NATS_CONSUMER_MAX_DELIVER', value: String(consumer.maxDeliver) },
      { name: 'ARCHIMANCY_NATS_CONSUMER_MAX_ACK_PENDING', value: processorEnvironmentInteger(contract.processor.deployment.maxAckPending) },
    ]]);
  }
  const satelliteDiscoveryEnv = applicationSatelliteHubDiscoveryEnvironment(graph, contract.namespace ?? graph.metadata.namespace ?? 'default');
  if (satelliteDiscoveryEnv.length > 0) {
    contributions.push(['its declared satellite hubs', satelliteDiscoveryEnv]);
  }
  const hasBookkeepingArchiveStorage = hasS3ObjectStorageProvider(graph);
  if (hasBookkeepingArchiveStorage) {
    contributions.push(['its bookkeeping archive object storage', applicationObjectStorageEnvironment(
      graph,
      contract.namespace ?? graph.metadata.namespace ?? 'default',
      `Generated command processor ${contract.processor.id}`,
    )]);
  }
  const env = generatedContainerEnvironment(`Generated command processor ${contract.processor.id}`, contributions);
  const disruptionResource = generatedProcessorDisruptionResource(contract.processor, metadata, labels);
  return [
    ...(contract.provisionStream && !rivet ? [{
      apiVersion: 'jetstream.nats.io/v1beta2',
      kind: 'Stream',
      metadata: {
        ...metadata,
        name: contract.streamResourceName,
        labels: { ...labels, 'app.kubernetes.io/component': 'event-log' },
        ...(contract.streamIncludeWhen
          ? {
              annotations: {
                'archimancy.com/include-when': contract.streamIncludeWhen,
              },
            }
          : {}),
      },
      spec: {
        name: contract.stream,
        subjects: [applicationGraphInterpolate(contract.subjectPrefix, '.>')],
        retention: 'limits',
        storage: 'file',
        replicas: contract.streamReplicas,
        duplicateWindow: '2m',
        servers: contract.servers,
      },
    }] : []),
    ...(processorEnsuresConsumer ? [] : [{
      apiVersion: 'jetstream.nats.io/v1beta2',
      kind: 'Consumer',
      // The EventLog provider's provision flag controls the broker and the
      // application stream. A processor Consumer is always application-owned:
      // External profiles consume a provider-owned stream but still require
      // their own durable consumer and acknowledgement policy.
      metadata,
      spec: {
        durableName: contract.consumer,
        streamName: contract.stream,
        ackPolicy: 'explicit',
        ackWait: `${consumer.ackWaitMs / 1000}s`,
        maxDeliver: consumer.maxDeliver,
        maxAckPending: contract.processor.deployment.maxAckPending,
        filterSubjects,
        servers: contract.servers,
      },
    }]),
    ...(disruptionResource ? [disruptionResource] : []),
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress', 'Egress'],
        egress: [
          {
            to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }],
            ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }],
          },
          { ports: [
            { protocol: 'TCP', port: rivet ? rivetEnginePort(graph) : 4222 },
            { protocol: 'TCP', port: 5432 },
            ...(hasBookkeepingArchiveStorage ? [{ protocol: 'TCP', port: 443 }, { protocol: 'TCP', port: 80 }] : []),
          ] },
        ],
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        replicas: contract.processor.deployment.replicas,
        progressDeadlineSeconds: 600,
        revisionHistoryLimit: 3,
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/runtime-digest': digest } },
          spec: {
            automountServiceAccountToken: false,
            terminationGracePeriodSeconds: 60,
            ...generatedProcessorPodScheduling(contract.processor, labels),
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              runAsGroup: 1000,
              fsGroup: 1000,
              fsGroupChangePolicy: 'OnRootMismatch',
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [{
              name: 'processor',
              image,
              imagePullPolicy: 'IfNotPresent',
              command: ['node', '/app/processor.mjs'],
              env: (rivet ? withRivetSqliteMemoryBudgets : withNodeHeapCeiling)(env, contract.processor.deployment.resources),
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
              resources: contract.processor.deployment.resources,
              readinessProbe: { exec: { command: ['test', '-f', `${contract.controlDirectory}/ready`] }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
              ...generatedLivenessWithStartupProbe({ exec: { command: ['node', '-e', `const { mtimeMs } = require('node:fs').statSync(${JSON.stringify(`${contract.controlDirectory}/heartbeat`)}); process.exit(Date.now() - mtimeMs < 60000 ? 0 : 1)`] }, periodSeconds: 20, timeoutSeconds: 5, failureThreshold: 6 }),
              volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
            }],
            volumes: [{ name: 'tmp', emptyDir: { sizeLimit: '16Mi' } }],
          },
        },
      },
    },
  ];
}

export function assertSelectedLocalProviderSet(
  graph: ApplicationGraph,
  modelNodeId: string,
  model: Pick<NonNullable<ApplicationModelNode['runtime']>, 'provider' | 'providerNodeId'>,
  eventProviderNodeId: string,
  implementationPlan: ApplicationImplementationPlan | undefined,
  processorId = 'processor',
): void {
  if (!implementationPlan) throw new Error(`Local provider-backed processor ${processorId} requires a selected implementation plan.`);
  const connections = applicationImplementationRuntimeConnections(graph, implementationPlan);
  const connection = connections.find(candidate => candidate.consumerNodeId === modelNodeId);
  const database = implementationPlan.implementations.find(candidate => candidate.id === connection?.implementationId);
  const selection = applicationImplementationGraphSelection(graph, implementationPlan);
  const eventSelection = selection.bindings.find(binding => binding.providerNodeId === eventProviderNodeId);
  const eventBinding = implementationPlan.bindings.find(binding => binding.id === eventSelection?.bindingId);
  const eventLog = implementationPlan.implementations.find(candidate => candidate.id === eventSelection?.implementationId);
  const hostNodes = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
  const hostSelection = hostNodes.length === 1 ? selection.bindings.find(binding => binding.providerNodeId === hostNodes[0]?.id) : undefined;
  const host = implementationPlan.implementations.find(candidate => candidate.id === hostSelection?.implementationId);
  if (model.provider !== 'postgres' || !model.providerNodeId?.trim()
    || database?.identity.provider.export !== 'Database.postgres.local'
    || database.deploymentContributor !== '@archimancy/deployment-alchemy/providers/local-postgres'
    || database.lifecycle !== 'retained'
    || eventBinding?.capability.interface !== 'EventLog@v1alpha1'
    || !eventLog || !localProcessorEventLogSelected(eventLog, implementationPlan)
    || host?.identity.provider.export !== 'ApplicationHost.managed'
    || host.lifecycle !== 'application'
    || host.runtimeAdapter !== '@archimancy/compiler') {
    throw new Error(`Local provider-backed processor ${processorId} has no admitted Database.postgres.local, EventLog.jetStream or EventLog.rivet on an owned ActorRuntime.rivet, and ApplicationHost.managed implementation set.`);
  }
}

/**
 * A Local processor's event log is an owned JetStream server, or Rivet
 * streams on the engine of an owned ActorRuntime.rivet.
 */
function localProcessorEventLogSelected(eventLog: ApplicationImplementationPlan['implementations'][number], plan: ApplicationImplementationPlan): boolean {
  if (eventLog.identity.provider.export === 'EventLog.jetStream') {
    return eventLog.deploymentContributor === '@archimancy/deployment-compiler/providers/nats-jetstream' && eventLog.lifecycle !== 'external';
  }
  if (eventLog.identity.provider.export !== 'EventLog.rivet' || eventLog.lifecycle !== 'application'
    || eventLog.runtimeAdapter !== '@archimancy/runtime-rivet/event-log') return false;
  const edges = plan.dependencies.filter(edge => edge.consumer === eventLog.id);
  const engine = plan.implementations.find(candidate => candidate.id === edges[0]?.dependency);
  return edges.length === 1 && edges[0]?.slot === 'actor-runtime'
    && engine?.identity.provider.export === 'ActorRuntime.rivet' && engine.lifecycle === 'application';
}

/** The engine port a Rivet event-log processor reaches: the selected ActorRuntime.rivet's endpoint, or default owned port 6420. */
function rivetEnginePort(graph: ApplicationGraph): number {
  const runtime = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors');
  const config = runtime?.kind === 'provider' ? runtime.config?.actorRuntime : undefined;
  const endpoint = config && typeof config === 'object' && !Array.isArray(config) ? Reflect.get(config, 'endpoint') : undefined;
  if (typeof endpoint !== 'string') return 6420;
  const url = new URL(endpoint);
  return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
}

/** The replica count a workload creates a credentialed stream with when it is absent. */
export function processorCredentialedStreamEnvironment(contract: { readonly streamReplicas: number }): readonly { readonly name: string; readonly value: string }[] {
  return [{ name: 'ARCHIMANCY_NATS_STREAM_REPLICAS', value: String(contract.streamReplicas) }];
}

export function defaultProcessorControlDirectory(applicationName: string, processorId: string): string {
  const identity = `${applicationName}\0${processorId}`;
  return `/tmp/archimancy-processor-${createHash('sha256').update(identity).digest('hex').slice(0, 20)}`;
}

function eventDefinition(event: ApplicationEventNode): { readonly kind: 'archimancyEvent'; readonly id: string; readonly name: string; readonly version: string } {
  return { kind: 'archimancyEvent', id: event.name, name: event.contract.name, version: event.contract.version };
}

function commandDefinition(command: ApplicationCommandNode): { readonly kind: 'archimancyCommand'; readonly id: string; readonly name: string; readonly version: string; readonly input: object; readonly output: object; readonly errors: object } {
  return {
    kind: 'archimancyCommand',
    id: command.name,
    name: command.contract.name,
    version: command.contract.version,
    input: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: `${command.name}.input` }, schema: command.contract.input.jsonSchema },
    output: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: `${command.name}.output` }, schema: command.contract.output.jsonSchema },
    errors: Object.fromEntries(command.contract.errors.map((error) => [error.name, { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: `${command.name}.${error.name}` }, schema: error.schema.jsonSchema }])),
  };
}

function hasS3ObjectStorageProvider(graph: ApplicationGraph): boolean {
  const provider = graph.nodes.find(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider' && node.interface === 'ObjectStorage',
  );
  const raw = provider?.config?.objectStorage;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const kind = Reflect.get(raw, 'kind');
  const bucket = Reflect.get(raw, 'bucket');
  const region = Reflect.get(raw, 'region');
  const enabled = Reflect.get(raw, 'enabled');
  return kind === 's3'
    && enabled !== false
    && typeof bucket === 'string' && bucket.length > 0
    && typeof region === 'string' && region.length > 0;
}

function stringConfig(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberConfig(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function processorEnvironmentInteger(value: number | string): string {
  if (typeof value === 'number') return String(value);
  const expression = /^\$\{(.+)\}$/.exec(value)?.[1];
  if (!expression) throw new Error(`Processor capacity must be an integer or serialized installation expression, received ${JSON.stringify(value)}.`);
  return `\${string(${expression})}`;
}

function kubernetesName(value: string): string {
  return kubernetesSubdomainName(value, { fallback: 'processor' });
}

function subjectToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'value';
}

function processorEventConsumer(contract: ProcessorContract): ApplicationEventConsumerDependency {
  return { providerNodeId: contract.provider.id, name: contract.consumer,
    filterSuffixes: [...new Set(contract.handlers.map(handler => `commands.${subjectToken(handler.command.name)}.${subjectToken(handler.command.version)}.>`))],
    ackWaitMs: 30_000, maxDeliver: 5, maxAckPending: 'processorCapacity' };
}
