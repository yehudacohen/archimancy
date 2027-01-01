import { kubernetesDnsLabelName } from '../kubernetes-naming.js';
import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { generatedHealthProbeBranchSource, generatedHostnameTopologySpreadConstraints, generatedHttpPreStopLifecycle, generatedHttpTerminationGracePeriodSeconds, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedPreferredHostnamePodAntiAffinity, generatedRequiredEnvSource, generatedSignalHandlersSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { applicationNatsConnectionSecret, applicationNatsCredentialEnvironment } from '../application-nats-credentials.js';
// typecast-file-boundary: graph discriminants and generated JSON schemas are
// validated before compiler-owned HTTP contracts cross into emitted source.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  ApplicationCallableProviderBinding,
  ApplicationCallableProviderRuntimeOperation,
  ApplicationGatewayNode,
  ApplicationFeedNode,
  ApplicationGraph,
  ApplicationHandlerDependencies,
  ApplicationJobNode,
  ApplicationMessageContractSchema,
  ApplicationModelNode,
  ApplicationObjectStoreNode,
  ApplicationOperationCatalog,
  ApplicationProviderNode,
  ApplicationQueryNode,
  ApplicationRouteContract,
  ApplicationServerNode,
  HorizontalPodAutoscalerBehavior,
  JsonObject,
} from '@archimancy/core';
import { applicationCommandEventLogProvider, isApplicationNativeModelMethod } from '@archimancy/core';
import { normalizeHorizontalPodAutoscalerBehavior } from '@archimancy/core/kubernetes-schema';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import {
  type ApplicationFrameworkCredentialDependency,
  type ApplicationRuntimeEndpointDependency,
  applicationRuntimeEndpointEnvironmentName,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import { applicationHttpBodyReaderSource } from './body-source.js';
import { applicationHttpOriginMetadataSource } from './browser-transport-source.js';
import { applicationCallableProviderEnvironment } from '../application-callable-provider-runtime.js';
import { generatedCallbackFactoryMember, generatedCallbackFactoryModule, generatedCallbackModuleSource, type GeneratedCallbackFactoryModuleOptions } from '../application-callback-module.js';
import { applicationFeedWorkerServiceUrl } from '../application-reactive/feed-worker.js';
import { localQueryMemberEmissionSelected } from '../application-reactive/local-query-members.js';
import { generatedWorkerMemberSlots, hasLocalWorkerMemberExports, localHttpRouteMemberId } from '../local-worker-members.js';
import { digestLocalRuntimeValue } from '../pipeline/local-runtime-value-digest.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import {
  type ApplicationRuntimeExecutionTarget,
  applicationEventLogTransportSelection,
  applicationRivetEventLogEnvironment,
  generatedApplicationEventLogPublisherSource,
} from '../application-event-log-runtime-source.js';
import { applicationIdentityEnvironment } from '../application-identity-environment.js';
import { applicationFetchGatewayIdentityAuthorityDatabaseEnvironment, applicationGraphUsesIdentityEvidence } from '../application-identity-evidence.js';
import {
  applicationGraphInterpolate,
  applicationGraphJsonStringArray,
  applicationGraphStringValue,
} from '../application-installation-values.js';
import { localJobDatabaseProvider } from '../application-jobs/index.js';
import { functionNativeDeleteDatabase, functionNativeDeleteOperationList, functionNativeDeleteOperationsSource, functionNativeDeleteRegistrations } from '../application-native-delete-operations.js';
import { functionNativeModelBindingNames, nativeEditLifecycleEvents, nativeWriteModels } from '../application-native-edit-lifecycle.js';
import { applicationNativeOperationCallbackFiles, generatedApplicationNativeOperationsSource } from '../application-native-operation-registration.js';
import { applicationSatelliteHubDiscoveryEnvironment } from '@archimancy/deployment-compiler';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import {
  applicationGraphHasObservabilityRuntime,
  generatedApplicationTelemetryImports,
  generatedApplicationTelemetryRuntimeSource,
} from '../application-observability-runtime-source.js';
import {
  applicationStaticAuthorityManifest,
  compileApplicationOperationCatalog,
} from '../application-operations/index.js';
import { applicationPrivateIdentityRuntime } from '../application-private-identity.js';
import { selectedApplicationProfileAuthority } from '../application-profile-authority.js';
import { generatedContainerEnvironment, type GeneratedEnvironmentEntry, secretKeyRefEnv } from '../generated-container-environment.js';
import {
  assertHttpPrivateProviderBindings,
  httpPrivateProviderNeedsReadFileImport,
} from '../application-provider-private-runtime.js';
import { assertGeneratedWorkerProviderOperation, generatedApplicationProviderOperationValue } from '../application-provider-telemetry-source.js';
import { applicationQueryExecutionGateways } from '../application-query-gateways.js';
import { applicationModelsShareAuthorityTransaction, applicationHttpDatabaseConsumerModels, applicationHttpDatabaseModels, applicationTransactionalAuthorityModel } from '../application-runtime-authority-dependencies.js';
import { applicationServerNamespace } from '../application-server-namespace.js';
import { type ApplicationWorkflowGatewayRuntimeBinding, requireApplicationWorkflowGatewayRuntimeBinding } from '../application-workflow-gateway-provider.js';
import type { WorkflowPrivateProviderEffectsContract } from '../application-workflows/contracts.js';
import { managedPrivateProviderEffects, privateProviderDatabaseConsumerNodeIds } from '../application-workflows/contracts.js';
import {
  privateProviderBranchVariable,
  privateProviderConstructorModuleFile,
  privateProviderValidatorModuleFile,
} from '../application-workflows/provider-private-runtime.js';
import { applicationWorkflowGatewayEndpoint, workflowEngineWorkerNamespace } from '../application-workflows/gateway-callers.js';
import { workflowPrivateProviderResources } from '../application-workflows/resources.js';
import {
  generatedWorkflowPrivateProviderRuntime,
  privateProviderBindingSource,
  writeWorkflowPrivateProviderModules,
} from '../application-workflows/source.js';
import { generatedHttpWorkerResources, withNodeHeapCeiling } from '../application-workload-resources.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import type { Metafile } from 'esbuild';
import { buildRuntimeEntryGroup } from '../bundling/runtime-entry-group.js';
import {
  finalizeGeneratedWorkerArtifact,
  generatedNodeBundleOptions,
} from '../bundling/worker-artifact-finalizer.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';
import { createGeneratedJsonConstantPool } from '../generated-json-constant-pool.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';

const DEFAULT_GENERATED_HTTP_RUNTIME_IMAGE =
  'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationHttpArtifact {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly serverId: string;
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationHttpResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  readonly runtimeEndpoints: readonly ApplicationRuntimeEndpointDependency[];
}

export interface GeneratedApplicationHttpResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
}

interface HttpOperationBinding {
  readonly identifier: string;
  readonly operationId: string;
  readonly runtimeOperationId?: string;
  readonly command: Extract<
    ApplicationGraph['nodes'][number],
    { readonly kind: 'command' }
  >;
  readonly handler: Extract<
    ApplicationGraph['nodes'][number],
    { readonly kind: 'commandHandler' }
  >;
  readonly model: ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
  };
}

interface HttpWorkflowBinding {
  readonly identifier: string;
  readonly target: Extract<
    ApplicationGraph['nodes'][number],
    { readonly kind: 'task' | 'workflow' }
  >;
  readonly contract: {
    readonly name: string;
    readonly version: string;
    readonly input: ApplicationMessageContractSchema;
    readonly output: ApplicationMessageContractSchema;
    readonly signals: readonly {
      readonly name: string;
      readonly schema: ApplicationMessageContractSchema;
    }[];
  };
}

interface HttpJobBinding {
  readonly identifier: string;
  readonly target: ApplicationJobNode;
  readonly contract: {
    readonly name: string;
    readonly version: string;
    readonly input: ApplicationMessageContractSchema;
    readonly output: ApplicationMessageContractSchema;
    readonly progress?: ApplicationMessageContractSchema;
    readonly error?: ApplicationMessageContractSchema;
  };
}

interface HttpQueryBinding {
  readonly identifier: string;
  readonly query: ApplicationQueryNode;
  readonly gateway: ApplicationGatewayNode & { readonly deployment: NonNullable<ApplicationGatewayNode['deployment']>; readonly cursorSecret: NonNullable<ApplicationGatewayNode['cursorSecret']> };
  readonly endpoint: string;
  readonly path: string;
  readonly environmentName: string;
}

interface HttpRouteCompilerContract {
  readonly route: ApplicationRouteContract & {
    readonly functionNative: NonNullable<
      ApplicationRouteContract['functionNative']
    >;
  };
  readonly operation: ApplicationOperationCatalog['operations'][number];
  readonly operationBindings: readonly HttpOperationBinding[];
  readonly queryBindings: readonly HttpQueryBinding[];
  readonly workflowBindings: readonly HttpWorkflowBinding[];
  readonly jobBindings: readonly HttpJobBinding[];
  /** Captured feed handles, each served by its feed worker over the private feed boundary. */
  readonly feedBindings: readonly { readonly identifier: string; readonly feed: ApplicationFeedNode; readonly environmentName: string }[];
  /** Signals the route decides, each kept by the one gateway that serves its requests. */
  readonly signalBindings: readonly HttpSignalBinding[];
}

interface HttpSignalBinding {
  readonly identifier: string;
  readonly signal: { readonly id: string };
  readonly gateway: ApplicationGatewayNode;
  /** The gateway's in-cluster service URL; Local overrides it through `environmentName`. */
  readonly endpoint: string;
  readonly environmentName: string;
}

interface HttpObjectStoreBinding {
  readonly binding: ApplicationCallableProviderBinding;
  readonly store: ApplicationObjectStoreNode;
}

interface HttpServerCompilerContract {
  readonly graph: ApplicationGraph;
  readonly server: ApplicationServerNode;
  readonly routes: readonly HttpRouteCompilerContract[];
  readonly identity: ApplicationProviderNode;
  readonly identityConfig: Readonly<Record<string, unknown>>;
  readonly identityPrivateBinding?: ApplicationCallableProviderBinding;
  readonly providerProfileSelector?: string;
  readonly callableProviders: readonly ApplicationProviderNode[];
  /** Exact selected provider-private closure shared with workflow workers. */
  readonly privateProviderEffects?: WorkflowPrivateProviderEffectsContract;
  readonly eventLog?: ApplicationProviderNode;
  readonly workflowEngine?: ApplicationProviderNode;
  readonly jobRuntime?: ApplicationProviderNode;
  readonly jobController?: {
    readonly endpoint?: string;
    readonly endpointEnvironmentName?: string;
    readonly databaseEnvName: string;
    readonly databaseSecretName: string;
    readonly databaseSecretKey: string;
  };
  readonly operationCatalog: ApplicationOperationCatalog;
  readonly executionTarget: ApplicationRuntimeExecutionTarget;
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly workflowGateway?: ApplicationWorkflowGatewayRuntimeBinding;
  readonly namespace: string;
  readonly replicas: number;
  readonly hpaBehavior?: HorizontalPodAutoscalerBehavior;
  readonly servicePort: number;
  readonly containerPort: number;
  readonly maximumBodyBytes: number;
  readonly mutationRateLimit: {
    readonly maxRequests: number;
    readonly windowSeconds: number;
  };
}

export async function emitGeneratedApplicationHttpServers(options: {
  readonly graph: ApplicationGraph;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: ApplicationRuntimeExecutionTarget;
  readonly packRetainedRuntime?: boolean;
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
}): Promise<readonly GeneratedApplicationHttpArtifact[]> {
  const servers = options.graph.nodes.filter(
    (node): node is ApplicationServerNode =>
      node.kind === 'server'
      && shouldEmitLocalRuntimeArtifact('http', node.id)
      && node.routes.some((route) => Boolean(route.functionNative)),
  );
  if (servers.length === 0) return [];
  // Declaration/projection is Source-supported. Until the genuine v2 owner,
  // atomic budgets/replay/business transaction and result-read path are joined,
  // NEVER lower this declaration through the existing identity-required worker.
  if (servers.some(server => server.routes.some(route => route.functionNative?.publicInvocation !== undefined))) {
    throw Error('HTTP_PUBLIC_INVOCATION_EXECUTION_UNSUPPORTED');
  }
  const operationCatalog =
    options.operationCatalog ?? compileApplicationOperationCatalog(options.graph);
  await mkdir(options.outDir, { recursive: true });
  const contractOf = (server: ApplicationServerNode): HttpServerCompilerContract => ({
    ...applicationHttpCompilerContract(options.graph, server, operationCatalog, options.executionTarget ?? 'kubernetes'),
    ...(options.privateConfiguration ? { privateConfiguration: options.privateConfiguration } : {}) });
  // Every server in one bundling pass, with the code they share emitted once.
  // Each server writes to its own subdirectory. Join every started writer
  // before the build, and every finisher before exposing a failure.
  const prepared = await settleCompilerEmissions(servers, async server => prepareHttpServer(contractOf(server), options.outDir));
  const first = prepared[0];
  if (!first) return [];
  const { members } = await buildRuntimeEntryGroup({
    ...generatedNodeBundleOptions({ applicationEntrypoint: options.entrypoint, resolveEntrypoint: true, lineLimit: 120 }),
    plugins: [handlerSourceMetadataPlugin(options.entrypoint, { includeMaintainedPackages: false, runtimeGraph: options.graph }),
      nativeRuntimePackagePlugin(first.contract.executionTarget, options.entrypoint, true), archimancyWorkspaceSourcePlugin()],
  }, resolve(options.outDir), prepared.map(server => ({ input: resolve(server.entrypoint), output: resolve(server.sourcePath) })));
  const packRetainedRuntime = Boolean(options.packRetainedRuntime);
  return settleCompilerEmissions(prepared, async server => {
    const member = members[prepared.indexOf(server)];
    if (!member) throw new Error('HTTP_RUNTIME_GROUP_OUTPUT_UNEXPECTED');
    return finishHttpServer(server, member.metafile, { root: resolve(options.outDir), modules: member.modules }, packRetainedRuntime);
  });
}

/**
 * Resolve the execution gateway for one function-native HTTP query binding.
 *
 * A query may be published through the browser gateway as well as captured by
 * a compiler-owned HTTP callback receiver. Those are separate authorities;
 * callback routes must use their one inferred receiver when present. Duplicate
 * inferred receivers and otherwise ambiguous generated gateways remain
 * fail-closed at the caller.
 */
export const applicationHttpQueryGateways = applicationQueryExecutionGateways;

/**
 * The gateways that keep a signal's requests: those serving a subscription
 * to its stream. A route decides the signal through exactly one of them.
 */
export function applicationHttpSignalGateways(graph: ApplicationGraph, streamId: string): readonly ApplicationGatewayNode[] {
  const subscriptions = new Set(graph.nodes.flatMap((node) =>
    node.kind === 'subscription' && node.source.nodeId === streamId ? [node.id] : []));
  return graph.nodes.filter((node): node is ApplicationGatewayNode =>
    node.kind === 'gateway' && node.materialization === 'generatedDeployment' && node.layout?.kind !== 'http'
    && node.subscriptions.some((reference) => subscriptions.has(reference.nodeId)));
}

/** The first gateway without a workload that carries a subscription to the signal stream, if any. */
function applicationHttpSignalUndeployedGateway(graph: ApplicationGraph, streamId: string): { readonly subscription: string; readonly gateway: string } | undefined {
  for (const subscription of graph.nodes) {
    if (subscription.kind !== 'subscription' || subscription.source.nodeId !== streamId) continue;
    const gateway = graph.nodes.find((node): node is ApplicationGatewayNode =>
      node.kind === 'gateway' && node.materialization === 'runtimeOnly'
      && node.subscriptions.some((reference) => reference.nodeId === subscription.id));
    if (gateway) return { subscription: subscription.name, gateway: gateway.name };
  }
  return undefined;
}

function applicationHttpCompilerContract(
  graph: ApplicationGraph,
  server: ApplicationServerNode,
  operationCatalog: ApplicationOperationCatalog,
  executionTarget: ApplicationRuntimeExecutionTarget,
): HttpServerCompilerContract {
  if (server.routes.some((route) => !route.functionNative)) {
    throw new Error(
      `Application server ${server.id} mixes typed app.http routes with raw app.server routes. Split them into distinct workloads.`,
    );
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const identityCandidates = graph.nodes.filter(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !isJsonObject(node.config?.qualification),
  );
  if (identityCandidates.length !== 1) {
    throw new Error(
      `Generated typed HTTP server ${server.id} requires exactly one unqualified IdentityProvider; resolved ${identityCandidates.length}.`,
    );
  }
  const identity = identityCandidates[0]!;
  const identityConfig = objectValue(identity.config?.identity);
  const identityPrivateRuntime = applicationPrivateIdentityRuntime(
    graph,
    identity,
    applicationServerNamespace(graph, server),
    `http.${server.id}.identity`,
  );
  const identityPrivateBinding = identityPrivateRuntime?.binding;
  if (
    !stringValue(identityConfig.authenticationSource)
    && !isJsonObject(identityConfig.authenticationProfile)
    && !identityPrivateBinding
  ) {
    throw new Error(
      `Generated typed HTTP server ${server.id} IdentityProvider has no serializable authentication callback.`,
    );
  }
  const routes = server.routes.map((route): HttpRouteCompilerContract => {
    if (!route.functionNative) {
      throw new Error(`Application server ${server.id} contains an untyped route.`);
    }
    const operation = operationCatalog.operations.find(
      (candidate) =>
        candidate.kind === 'http.route'
        && candidate.placement.nodeId === server.id
        && candidate.name === route.id,
    );
    if (!operation) {
      throw new Error(
        `Generated typed HTTP route ${server.id}.${route.id} has no canonical operation-catalog entry.`,
      );
    }
    const operationBindings = (route.functionNative.operationBindings ?? [])
      .map((binding): HttpOperationBinding => {
        const command = nodes.get(binding.command.nodeId);
        const handler = nodes.get(binding.handler.nodeId);
        if (command?.kind !== 'command' || handler?.kind !== 'commandHandler') {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} operation ${binding.operationId} references a missing command or handler (${binding.command.nodeId}, ${binding.handler.nodeId}); available handlers: ${graph.nodes.filter((node) => node.kind === 'commandHandler').map((node) => node.id).join(', ')}.`,
          );
        }
        const model = nodes.get(handler.model.nodeId);
        if (model?.kind !== 'model' || !model.runtime) {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} operation ${binding.operationId} has no PostgreSQL model runtime.`,
          );
        }
        return {
          identifier: binding.identifier,
          operationId: binding.operationId,
          ...(binding.runtimeOperationId
            ? { runtimeOperationId: binding.runtimeOperationId }
            : {}),
          command,
          handler,
          model: model as ApplicationModelNode & {
            readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
          },
        };
      });
    const queryBindings = (route.functionNative.queryBindings ?? []).map((binding): HttpQueryBinding => {
      const query = nodes.get(binding.query.nodeId);
      if (query?.kind !== 'query') throw new Error(`HTTP route ${server.id}.${route.id} references missing query ${binding.query.nodeId}.`);
      const gateways = applicationHttpQueryGateways(graph, query.id);
      const gateway = gateways[0];
      if (gateways.length !== 1 || !gateway?.deployment || !gateway.cursorSecret) {
        throw new Error(`HTTP route ${server.id}.${route.id} query ${query.id} requires exactly one generated gateway with a cursor Secret.`);
      }
      const namespace = applicationServerNamespace(graph, server);
      if ((applicationGraphStringValue(gateway.deployment.namespace) ?? namespace) !== namespace
        || (gateway.cursorSecret.namespace && applicationGraphStringValue(gateway.cursorSecret.namespace) !== namespace)
        || !applicationGraphStringValue(gateway.cursorSecret.name) || !gateway.cursorSecret.key) {
        throw new Error(`HTTP route ${server.id}.${route.id} query ${query.id} requires a same-namespace concrete cursor Secret.`);
      }
      const id = query.publicId ?? `${query.name}.${query.version}`;
      return {
        identifier: binding.identifier, query,
        gateway: { ...gateway, deployment: gateway.deployment, cursorSecret: gateway.cursorSecret },
        endpoint: `http://${kubernetesName(`${graph.metadata.name}-${gateway.name}`)}:${gateway.deployment.port}`,
        path: gateway.routes.snapshots.replace(':query', encodeURIComponent(id)),
        environmentName: applicationRuntimeEndpointEnvironmentName(gateway.id),
      };
    });
    const workflowBindings = (route.functionNative.workflowBindings ?? [])
      .map((binding): HttpWorkflowBinding => {
        const target = nodes.get(binding.target.nodeId);
        if (target?.kind !== 'task' && target?.kind !== 'workflow') {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} workflow ${binding.identifier} references missing task/workflow ${binding.target.nodeId}.`,
          );
        }
        if (
          target.contract.name !== binding.contract.name
          || target.contract.version !== binding.contract.version
          || JSON.stringify(target.contract.input) !== JSON.stringify(binding.contract.input)
          || JSON.stringify(target.contract.output) !== JSON.stringify(binding.contract.output)
          || JSON.stringify(
            target.kind === 'workflow' ? target.contract.signals : [],
          ) !== JSON.stringify(binding.contract.signals)
        ) {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} workflow ${binding.identifier} contract drifted from ${binding.target.nodeId}.`,
          );
        }
        return {
          identifier: binding.identifier,
          target,
          contract: binding.contract,
        };
      });
    const jobBindings = (route.functionNative.jobBindings ?? [])
      .map((binding): HttpJobBinding => {
        const target = nodes.get(binding.target.nodeId);
        if (target?.kind !== 'job') {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} Job ${binding.identifier} references missing Job ${binding.target.nodeId}.`,
          );
        }
        if (
          target.contract.name !== binding.contract.name
          || target.contract.version !== binding.contract.version
          || JSON.stringify(target.contract.input) !== JSON.stringify(binding.contract.input)
          || JSON.stringify(target.contract.output) !== JSON.stringify(binding.contract.output)
          || JSON.stringify(target.contract.progress) !== JSON.stringify(binding.contract.progress)
          || JSON.stringify(target.contract.error) !== JSON.stringify(binding.contract.error)
        ) {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.id} Job ${binding.identifier} contract drifted from ${binding.target.nodeId}.`,
          );
        }
        return { identifier: binding.identifier, target, contract: binding.contract };
      });
    const feedBindings = (route.functionNative.feedBindings ?? []).map((binding) => {
      const feed = nodes.get(binding.feed.nodeId);
      if (feed?.kind !== 'feed') {
        throw new Error(`Generated typed HTTP route ${server.id}.${route.id} captures feed ${binding.identifier}, but ${binding.feed.nodeId} is not exported from the entrypoint.`);
      }
      return { identifier: binding.identifier, feed, environmentName: applicationRuntimeEndpointEnvironmentName(feed.id) };
    });
    const signalBindings = (route.functionNative.signalBindings ?? []).map((binding): HttpSignalBinding => {
      const stream = nodes.get(binding.signal.nodeId);
      if (stream?.kind !== 'stream' || !stream.signal) {
        throw new Error(`HTTP route ${server.id}.${route.id} decides ${binding.identifier}, but ${binding.signal.nodeId} is not a signal exported from the entrypoint.`);
      }
      const gateways = applicationHttpSignalGateways(graph, stream.id);
      const gateway = gateways[0];
      const undeployed = gateways.length === 0 ? applicationHttpSignalUndeployedGateway(graph, stream.id) : undefined;
      if (undeployed) {
        throw new Error(`HTTP route ${server.id}.${route.id} decides signal ${stream.signal.id}, but its subscription ${undeployed.subscription} is on gateway ${undeployed.gateway}, which has no deployment. `
          + `Give gateway ${undeployed.gateway} a deployment, or put the subscription on an application gateway that has one, so a workload keeps the signal's requests.`);
      }
      if (gateways.length !== 1 || !gateway?.deployment) {
        throw new Error(`HTTP route ${server.id}.${route.id} decides signal ${stream.signal.id}, which needs exactly one application gateway that keeps its requests (found ${gateways.length}). `
          + `Export the signal and declare one subscription to it, such as ${binding.identifier}.subscribe('pending', { delivery: 'sse', authorize }), so a gateway serves its decisions.`);
      }
      const namespace = applicationServerNamespace(graph, server);
      if ((applicationGraphStringValue(gateway.deployment.namespace) ?? namespace) !== namespace) {
        throw new Error(`HTTP route ${server.id}.${route.id} decides signal ${stream.signal.id} through gateway ${gateway.id} in another namespace.`);
      }
      return {
        identifier: binding.identifier,
        signal: { id: stream.signal.id },
        gateway,
        endpoint: `http://${kubernetesName(`${graph.metadata.name}-${gateway.name}`)}:${gateway.deployment.port}`,
        environmentName: applicationRuntimeEndpointEnvironmentName(gateway.id),
      };
    });
    return {
      route: { ...route, functionNative: route.functionNative },
      operation,
      operationBindings,
      queryBindings,
      signalBindings,
      workflowBindings,
      jobBindings,
      feedBindings,
    };
  });
  for (const route of routes) {
    for (const [alias, originId] of Object.entries(route.route.functionNative.workflowOrigins ?? {})) {
      const origin = routes.find(candidate => candidate.route.id === originId);
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(alias) || !origin || origin.route.functionNative.webhookAuthentication) {
        throw new Error('Invalid workflow lookup origin for HTTP route ' + route.route.id + '.');
      }
    }
  }
  const operationHandlers = new Set(
    routes.flatMap((route) =>
      route.operationBindings.map((binding) => binding.handler.id)),
  );
  const eventLog = operationHandlers.size > 0
    ? applicationHttpEventLog(graph, operationHandlers, server.id)
    : undefined;
  const workflowEngineIds = new Set(
    routes.flatMap((route) =>
      route.workflowBindings.length > 0
        ? [route.route.functionNative.workflowEngine?.nodeId ?? '']
        : []),
  );
  let workflowEngine: ApplicationProviderNode | undefined;
  if (workflowEngineIds.size > 0) {
    if (workflowEngineIds.size !== 1 || workflowEngineIds.has('')) {
      throw new Error(
        `Generated typed HTTP server ${server.id} workflow routes require one WorkflowEngine provider.`,
      );
    }
    const [workflowEngineId] = workflowEngineIds;
    const provider = workflowEngineId
      ? nodes.get(workflowEngineId)
      : undefined;
    if (
      provider?.kind !== 'provider'
      || provider.interface !== 'WorkflowEngine'
      || (provider.implementation !== 'hatchet' && provider.implementation !== 'rivet-workflows')
    ) {
      throw new Error(
        `Generated typed HTTP server ${server.id} durable workflows require a supported WorkflowEngine adapter ('hatchet' or 'rivet-workflows').`,
      );
    }
    workflowEngine = provider;
  }
  const namespace = applicationServerNamespace(graph, server);
  const jobRuntimeIds = new Set(
    routes.flatMap((route) =>
      route.jobBindings.length > 0
        ? [route.route.functionNative.jobRuntime?.nodeId ?? '']
        : []),
  );
  let jobRuntime: ApplicationProviderNode | undefined;
  let jobController: HttpServerCompilerContract['jobController'];
  if (jobRuntimeIds.size > 0) {
    if (jobRuntimeIds.size !== 1 || jobRuntimeIds.has('')) {
      throw new Error(
        `Generated typed HTTP server ${server.id} Job routes require one JobRuntime provider.`,
      );
    }
    const [jobRuntimeId] = jobRuntimeIds;
    const provider = jobRuntimeId ? nodes.get(jobRuntimeId) : undefined;
    if (
      provider?.kind !== 'provider'
      || provider.interface !== 'JobRuntime'
      || !['kubernetes-job-runtime', 'aws-job-runtime', 'local-job-runtime'].includes(provider.implementation)
    ) {
      throw new Error(
        `Generated typed HTTP server ${server.id} finite Jobs require a maintained JobRuntime adapter.`,
      );
    }
    const kubernetesRuntime = provider.implementation === 'kubernetes-job-runtime';
    const providerNamespace = applicationGraphStringValue(provider.config?.namespace) ?? graph.metadata.namespace ?? namespace;
    if (kubernetesRuntime && providerNamespace !== namespace) {
      throw new Error(
        `Generated typed HTTP server ${server.id} is in namespace ${namespace}, but JobRuntime ${provider.id} is in ${providerNamespace}; private Job handles require a shared namespace.`,
      );
    }
    const databaseProvider = provider.implementation === 'local-job-runtime'
      ? localJobDatabaseProvider(graph, provider)
      : unwrapApplicationProviderConfig(objectValue(objectValue(provider.config?.results).database));
    const databaseName = applicationGraphStringValue(databaseProvider.clusterName)
      ?? applicationGraphStringValue(databaseProvider.name);
    // Local supplies the database connection to the process; only a cluster reads it from a named Secret.
    if (!databaseName && provider.implementation !== 'local-job-runtime') {
      throw new Error(`Generated typed HTTP server ${server.id} JobRuntime has no concrete PostgreSQL result-store identity.`);
    }
    const connectionSecret = objectValue(databaseProvider.connectionSecret);
    jobRuntime = provider;
    jobController = {
      ...(kubernetesRuntime
        ? { endpoint: `http://${kubernetesName(`${graph.metadata.name}-jobs`)}.${namespace}.svc:8091/v1/jobs` }
        : { endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(provider.id) }),
      databaseEnvName: 'ARCHIMANCY_JOB_DATABASE_URL',
      databaseSecretName:
        applicationGraphStringValue(connectionSecret.name) ?? `${databaseName ?? kubernetesName(`${graph.metadata.name}-jobs`)}-app`,
      databaseSecretKey:
        applicationGraphStringValue(databaseProvider.connectionSecretKey) ?? 'uri',
    };
  }
  const providerProfileSelectors = new Set(
    routes.flatMap((route) =>
      (route.route.functionNative.providerBindings ?? []).flatMap((binding) => {
        const provider = nodes.get(binding.provider.nodeId);
        if (
          provider?.kind !== 'provider'
          || provider.interface !== binding.provider.interface
        ) {
          throw new Error(
            `Generated typed HTTP route ${server.id}.${route.route.id} references missing provider ${binding.provider.nodeId}.`,
          );
        }
        const profile = objectValue(provider.config?.profile);
        const selector = stringValue(profile.selectedBy);
        return selector ? [applicationHttpProfileSelectorValue(selector)] : [];
      }),
    ),
  );
  if (providerProfileSelectors.size > 1) {
    throw new Error(
      `Generated typed HTTP server ${server.id} reaches providers selected by incompatible profiles: ${[...providerProfileSelectors].sort().join(', ')}.`,
    );
  }
  const [providerProfileSelector] = providerProfileSelectors;
  const callableProviders = new Map<string, ApplicationProviderNode>();
  for (const route of routes) {
    assertHttpPrivateProviderBindings(
      route.route.id,
      route.route.functionNative.providerBindings ?? [],
    );
    for (const binding of route.route.functionNative.providerBindings ?? []) {
      const provider = nodes.get(binding.provider.nodeId);
      if (
        provider?.kind !== 'provider'
        || provider.interface !== binding.provider.interface
      ) {
        throw new Error(
          `Generated typed HTTP route ${server.id}.${route.route.id} references missing provider ${binding.provider.nodeId}.`,
        );
      }
      callableProviders.set(provider.id, provider);
    }
  }
  const routePrivateBindings = routes.flatMap((route) =>
    (route.route.functionNative.providerBindings ?? [])
      .filter((binding) => binding.privateRuntime)
      .map((binding) => ({
        handler: { id: `http.${server.id}`, providerBindings: [binding] },
      })),
  );
  const privateProviderEffects = routePrivateBindings.length === 0
    ? identityPrivateRuntime?.effects
    : managedPrivateProviderEffects(
        graph,
        nodes,
        [
          ...(identityPrivateBinding
            ? [{ handler: { id: `http.${server.id}.identity`, providerBindings: [identityPrivateBinding] } }]
            : []),
          ...routePrivateBindings,
        ],
        namespace,
        { id: server.id },
      );
  return {
    graph,
    server,
    routes,
    identity,
    identityConfig,
    ...(identityPrivateBinding ? { identityPrivateBinding } : {}),
    ...(providerProfileSelector ? { providerProfileSelector } : {}),
    callableProviders: [...callableProviders.values()].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
    ...(privateProviderEffects ? { privateProviderEffects } : {}),
    executionTarget,
    ...(workflowEngine ? { workflowGateway: requireApplicationWorkflowGatewayRuntimeBinding(graph) } : {}),
    ...(eventLog ? { eventLog } : {}),
    ...(workflowEngine ? { workflowEngine } : {}),
    ...(jobRuntime ? { jobRuntime } : {}),
    ...(jobController ? { jobController } : {}),
    operationCatalog,
    namespace,
    replicas: server.deployment?.replicas ?? 1,
    ...(() => {
      const hpaBehavior = normalizeHorizontalPodAutoscalerBehavior(
        server.deployment?.autoscaling?.behavior,
        `HTTP server ${server.name}`,
      );
      return hpaBehavior ? { hpaBehavior } : {};
    })(),
    servicePort: server.deployment?.port ?? 80,
    containerPort: 8080,
    maximumBodyBytes: server.deployment?.maxRequestBodyBytes ?? 1_048_576,
    mutationRateLimit: server.deployment?.mutationRateLimit ?? {
      maxRequests: 120,
      windowSeconds: 60,
    },
  };
}

/** The graph has already admitted the route's exact provider-operation leaves
 * and their public static runtime exports. Replaying their authoring-time
 * facades would re-run provide/profile/include setup in the HTTP image, so the
 * generated runtime binding is the sole authority. The webhook authenticator
 * shares the route's selected bindings. */
function httpRouteCallbackOptions(
  contract: HttpServerCompilerContract,
  route: HttpRouteCompilerContract,
  callback: { readonly source: string; readonly dependencies?: ApplicationHandlerDependencies },
  exportName: string,
): GeneratedCallbackFactoryModuleOptions {
  const providerBindingRoots = httpProviderRuntimeOperations(route)
    .map(({ binding }) => bindingRoot(binding.identifier))
    .concat((route.route.functionNative.providerBindings ?? [])
      .filter((binding) => binding.privateRuntime)
      .map((binding) => bindingRoot(binding.identifier)))
    .concat(
      httpObjectStoreBindings(contract.graph, route).map(({ binding }) =>
        bindingRoot(binding.identifier)),
    )
    .concat(route.jobBindings.map((binding) => bindingRoot(binding.identifier)))
    .concat(route.feedBindings.map((binding) => bindingRoot(binding.identifier)))
    .concat(route.signalBindings.map((binding) => bindingRoot(binding.identifier)))
    .concat(route.queryBindings.map(binding => bindingRoot(binding.identifier)))
    .filter((identifier, rootIndex, identifiers) =>
      identifiers.indexOf(identifier) === rootIndex
    );
  const modelBindingNames = functionNativeModelBindingNames(
    new Map(contract.graph.nodes.map((node) => [node.id, node])),
    route.route.functionNative.transaction,
  );
  const eventBindingPaths = (route.route.functionNative.transaction?.eventBindings ?? []).map(
    (binding) => binding.identifier,
  );
  return {
    source: callback.source,
    ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
    injectedIdentifiers: applicationHttpRouteBindingRoots(route),
    injectedBindingPaths: applicationHttpRouteBindingPaths(route),
    ...(modelBindingNames ? { modelBindingNames } : {}),
    ...(eventBindingPaths.length > 0 ? { eventBindingPaths } : {}),
    replacedCapturedIdentifiers: providerBindingRoots,
    exportName,
  };
}

/** Local development members: each route handler factory the worker can
 * replace in place. Selected only while Local member emission is on. */
function localHttpRouteMembers(contract: HttpServerCompilerContract) {
  if (contract.executionTarget !== 'local' || !localQueryMemberEmissionSelected()) return new Map<string, LocalHttpRouteMember>();
  return new Map(contract.routes.flatMap(route => {
    const member = localHttpRouteMember(contract, route);
    return member ? [[route.route.id, member] as const] : [];
  }));
}

type LocalHttpRouteMember = NonNullable<ReturnType<typeof localHttpRouteMember>>;
function localHttpRouteMember(contract: HttpServerCompilerContract, route: HttpRouteCompilerContract) {
  const id = localHttpRouteMemberId(contract.server.id, route.route.id);
  if (!/^[\w.:-]{1,1024}$/u.test(id)) return undefined;
  let callback: ReturnType<typeof generatedCallbackFactoryMember>;
  // A route this graph cannot generate has no member; its emission reports why.
  try { callback = generatedCallbackFactoryMember(httpRouteCallbackOptions(contract, route, route.route.functionNative.handler, 'createHandler')); }
  catch { return undefined; }
  if (!callback) return undefined;
  const suffix = createHash('sha256').update(id).digest('hex').slice(0, 12);
  return Object.freeze({ id, variable: `slot_${suffix}`, exportName: `member_${suffix}`,
    // The factory's imports are fixed for the life of the worker; any other change to them replaces the process.
    compatibilityId: digestLocalRuntimeValue(['Local callback factory', contract.server.id, id, 'http-route', callback.imports]),
    callback: Object.freeze({ module: callback.module, digest: callback.digest, bindingNames: callback.bindingNames }) });
}

/** The replaceable route handlers of one generated Local HTTP worker, by member id. */
export function localHttpServerMembers(graph: ApplicationGraph, server: ApplicationServerNode) {
  if (!server.routes.length || server.routes.some(route => !route.functionNative)) return [];
  let contract: HttpServerCompilerContract;
  // A server this graph cannot lower has no members; its emission reports why.
  try { contract = applicationHttpCompilerContract(graph, server, compileApplicationOperationCatalog(graph), 'local'); }
  catch { return []; }
  return contract.routes.flatMap(route => {
    const member = localHttpRouteMember(contract, route);
    return member ? [member] : [];
  });
}

function httpServerLayout(contract: HttpServerCompilerContract, outDir: string) {
  const name = kubernetesName(contract.server.name);
  const artifactDir = join(outDir, name);
  const sourcePath = join(artifactDir, 'http.mjs');
  return { contract, name, artifactDir, entrypoint: join(artifactDir, 'http.generated.ts'), sourcePath, sourceMapPath: `${sourcePath}.map`,
    manifestPath: join(artifactDir, 'http.manifest.json'), metafilePath: join(artifactDir, 'http.esbuild-meta.json') };
}
type PreparedHttpServer = ReturnType<typeof httpServerLayout>;

/** Write one server's generated program and callback modules. */
async function prepareHttpServer(contract: HttpServerCompilerContract, outDir: string): Promise<PreparedHttpServer> {
  const layout = httpServerLayout(contract, outDir), { artifactDir } = layout;
  const writeGeneratedModule: WriteHttpGeneratedModule = async (member, source) => { await writeFile(join(artifactDir, `${member}.generated.ts`), source); };
  await mkdir(artifactDir, { recursive: true });
  if (!contract.identityPrivateBinding) {
    await writeIdentityModule(writeGeneratedModule, contract.identityConfig);
  }
  // The delete commands' beforeCommit modules (a route deleting through a captured model record).
  for (const [file, source] of Object.entries(applicationNativeOperationCallbackFiles(httpServerDeletes(contract)))) {
    await writeGeneratedModule(file.replace(/\.generated\.ts$/u, ''), source);
  }
  if (contract.privateProviderEffects) {
    await writeWorkflowPrivateProviderModules(artifactDir, {
      privateProviderEffects: contract.privateProviderEffects,
    });
  }
  const members = localHttpRouteMembers(contract);
  for (const [index, route] of contract.routes.entries()) {
    const routeCallbackModule = (
      callback: { readonly source: string; readonly dependencies?: ApplicationHandlerDependencies },
      exportName: string,
    ) => generatedCallbackFactoryModule({ ...httpRouteCallbackOptions(contract, route, callback, exportName),
      ...(exportName === 'createHandler' && members.has(route.route.id) ? { memberImports: true } : {}) });
    await writeGeneratedModule(`route-${index}`, routeCallbackModule(route.route.functionNative.handler, 'createHandler'));
    if (route.route.functionNative.authorize) {
      await writeCallbackModule(
        writeGeneratedModule,
        `authorize-${index}`,
        route.route.functionNative.authorize.source,
        route.route.functionNative.authorize.dependencies,
      );
    }
    if (route.route.functionNative.webhookAuthentication) {
      await writeGeneratedModule(
        `webhook-authenticate-${index}`,
        routeCallbackModule(route.route.functionNative.webhookAuthentication, 'createAuthenticator'),
      );
    }
    if (route.route.functionNative.webhookVerification) {
      await writeGeneratedModule(
        `webhook-verify-${index}`,
        routeCallbackModule(route.route.functionNative.webhookVerification, 'createVerifier'),
      );
    }
  }
  await writeGeneratedModule('http', generatedHttpSource(contract, members));
  return layout;
}

/** Package one server's program as its workload: entry plus, for a grouped
 * build, the shared chunks it can load. */
async function finishHttpServer(
  prepared: PreparedHttpServer,
  metafile: Metafile,
  shared: { readonly root: string; readonly modules: readonly string[] },
  packRetainedRuntime: boolean,
): Promise<GeneratedApplicationHttpArtifact> {
  const { contract, name, artifactDir, sourcePath, sourceMapPath, manifestPath, metafilePath } = prepared;
  const resolvedSourcePath = resolve(sourcePath);
  const hasSharedClosure = shared.modules.some(modulePath => resolve(modulePath) !== resolvedSourcePath);
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: contract.graph.metadata.name,
    workloadName: name,
    role: 'typed-http',
    artifactDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/http.mjs',
    baseImage: DEFAULT_GENERATED_HTTP_RUNTIME_IMAGE,
    metafile,
    manifestPath,
    metafilePath,
    moduleClosure: shared,
    verifyBindingsClosed: contract.executionTarget === 'local',
    recordExecutionFiles: contract.executionTarget === 'local' && hasLocalWorkerMemberExports(metafile, sourcePath),
    packRetainedRuntime: packRetainedRuntime && !hasSharedClosure,
    buildResources: ({ container, digest }) => generatedHttpResources(contract, container.image, digest),
    buildManifest: ({ container, digest, sizeBytes }) => ({
      apiVersion: 'archimancy.httpArtifact/v1alpha1',
      kind: 'GeneratedApplicationHttpServer',
      metadata: { name },
      spec: {
        application: contract.graph.metadata.name,
        server: contract.server.id,
        operationCatalogRevision: contract.operationCatalog.revision,
        routes: contract.routes.map((route) => ({
          id: route.route.id,
          operationId: route.operation.id,
          method: route.route.method,
          path: route.route.path,
          operations: route.operationBindings.map((binding) => binding.operationId),
          workflows: route.workflowBindings.map((binding) =>
            `${binding.contract.name}.${binding.contract.version}`),
          jobs: route.jobBindings.map((binding) =>
            `${binding.contract.name}.${binding.contract.version}`),
        })),
        runtime: {
          entrypoint: sourcePath,
          sourceMap: sourceMapPath,
          digest,
          sizeBytes,
          distribution: 'ociImage',
          packageManagerAtStartup: false,
          image: container.image,
          baseImage: container.baseImage,
        },
        container,
      },
    }),
  });
  return {
    name,
    serverId: contract.server.id,
    databaseConsumerNodeIds: [...new Set([...applicationHttpDatabaseConsumerModels(contract.graph, contract.server).map(model => model.id),
      ...privateProviderDatabaseConsumerNodeIds(contract.privateProviderEffects)])].sort(),
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    frameworkCredentials: finalized.frameworkCredentials,
    runtimeEndpoints: [...new Map([
      ...contract.routes.flatMap(route => route.queryBindings.map(binding => [binding.gateway.id, {
        nodeId: binding.gateway.id, environmentName: binding.environmentName,
      }] as const)),
      ...contract.routes.flatMap(route => route.feedBindings.map(binding => [binding.feed.id, {
        nodeId: binding.feed.id, environmentName: binding.environmentName,
      }] as const)),
      ...contract.routes.flatMap(route => route.signalBindings.map(binding => [binding.gateway.id, {
        nodeId: binding.gateway.id, environmentName: binding.environmentName,
      }] as const)),
      ...(contract.jobRuntime && contract.jobController?.endpointEnvironmentName
        ? [[contract.jobRuntime.id, { nodeId: contract.jobRuntime.id, environmentName: contract.jobController.endpointEnvironmentName }] as const]
        : []),
    ]).values()],
  };
}

/** The delete commands a route's model handles run (a model reached through a captured record). */
function httpRouteDeletes(contract: HttpServerCompilerContract, route: HttpRouteCompilerContract) {
  return functionNativeDeleteRegistrations(contract.graph, contract.operationCatalog, `HTTP route ${route.route.id}`, route.route.functionNative.transaction);
}

/** Every route's delete commands, once each, as the server's one nested operation list. */
function httpServerDeletes(contract: HttpServerCompilerContract) {
  return functionNativeDeleteOperationList(contract.routes.map(route => httpRouteDeletes(contract, route)));
}

function generatedHttpSource(contract: HttpServerCompilerContract, members: ReadonlyMap<string, LocalHttpRouteMember> = new Map()): string {
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = (value: unknown) => jsonPool.emit(value);
  const deletes = httpServerDeletes(contract);
  const localWorkflowGateway = contract.workflowGateway?.kind === 'local';
  const observability = applicationGraphHasObservabilityRuntime(contract.graph);
  const providerRuntimeImports = uniqueHttpProviderRuntimeOperations(
    contract.routes,
  ).map(
    ({ runtime, variable }) =>
      `import { ${runtime.export} as ${variable} } from ${JSON.stringify(runtime.module)};`,
  ).join('\n');
  const privateProviderImports = (contract.privateProviderEffects?.providers ?? [])
    .flatMap((provider) => provider.branches.flatMap((branch) => branch.runtime || branch.callbackRuntime ? [
      `import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
      `import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
    ] : [])).join('\n');
  const privateProviderInitializer = contract.privateProviderEffects
    ? generatedWorkflowPrivateProviderRuntime({
      privateProviderEffects: contract.privateProviderEffects,
      worker: { deployment: { taskSlots: 2 } },
    }, { role: 'http', nodeId: contract.server.id })
    : '';
  const privateIdentityAuthentication = contract.identityPrivateBinding
    ? privateProviderBindingSource(
        contract.privateProviderEffects
          ? { privateProviderEffects: contract.privateProviderEffects }
          : {},
        {
          ...contract.identityPrivateBinding,
          operation: { member: 'authenticate' },
        },
      )
    : undefined;
  if (contract.identityPrivateBinding && !privateIdentityAuthentication) {
    throw new Error(
      `Generated typed HTTP server ${contract.server.id} has no selected private IdentityProvider authentication operation.`,
    );
  }
  const privateProviderReadFileImport = httpPrivateProviderNeedsReadFileImport(
    Boolean(contract.privateProviderEffects),
    Boolean(contract.workflowGateway && !localWorkflowGateway),
  );
  const routeImports = contract.routes.map((route, index) =>
    `import { createHandler as createHandler${index}${members.has(route.route.id) ? `, createHandlerMemberImports as createHandler${index}MemberImports` : ''} } from './route-${index}.generated.js';
${route.route.functionNative.authorize
    ? `import { callback as authorize${index} } from './authorize-${index}.generated.js';`
    : ''}
${route.route.functionNative.webhookAuthentication
    ? `import { createAuthenticator as createAuthenticator${index} } from './webhook-authenticate-${index}.generated.js';`
    : ''}
${route.route.functionNative.webhookVerification
    ? `import { createVerifier as createVerifier${index} } from './webhook-verify-${index}.generated.js';`
    : ''}`).join('\n');
  const hasTransactions = contract.routes.some(
    (route) => Boolean(route.route.functionNative.transaction),
  );
  const hasOperations = contract.routes.some(
    (route) => route.operationBindings.length > 0,
  );
  const hasWorkflows = contract.routes.some(
    (route) => route.workflowBindings.length > 0,
  );
  const hasQueries = contract.routes.some(route => route.queryBindings.length > 0);
  const hasJobs = contract.routes.some((route) => route.jobBindings.length > 0);
  const hasFeeds = contract.routes.some((route) => route.feedBindings.length > 0);
  const hasPrivateProviderOperations = contract.routes.some((route) =>
    (route.route.functionNative.providerBindings ?? []).some(
      (binding) => Boolean(binding.privateRuntime && binding.operation),
    ),
  );
  const hasProviderOperations = uniqueHttpProviderRuntimeOperations(contract.routes).length > 0
    || hasPrivateProviderOperations;
  const signalGateways = [...new Map(contract.routes.flatMap((route) => route.signalBindings)
    .map((binding) => [binding.signal.id, binding] as const)).values()];
  const hasSignals = signalGateways.length > 0;
  const objectStores = uniqueHttpObjectStoreBindings(contract);
  const hasObjectStores = objectStores.length > 0;
  const workflowGateways = [...new Set(contract.routes.flatMap((route) =>
    route.workflowBindings.map((binding) =>
      applicationHttpWorkflowGateway(
        contract.graph,
        binding,
        contract.namespace,
      ).endpoint)))].sort();
  const eventLogPublisher = hasOperations
    ? generatedApplicationEventLogPublisherSource({
        executionTarget: contract.executionTarget,
        variableName: 'applicationEventLogPublisher',
        connectionName: `archimancy-http-${contract.server.name}`,
        transport: applicationEventLogTransportSelection(contract.eventLog),
      })
    : undefined;
  const commandContracts = uniqueOperationBindings(contract.routes).map(
    (binding) => `{
      id: ${JSON.stringify(`${binding.command.contract.name}.${binding.command.contract.version}`)},
      bindingId: ${JSON.stringify(binding.handler.name)},
      model: ${JSON.stringify(binding.model.name)},
      inputSchema: ${emitJson(binding.command.contract.input.jsonSchema)},
      databaseUrl: requiredEnv(${JSON.stringify(binding.model.runtime.connectionEnvName)}),
      key: (${binding.handler.key.source}),
      ${binding.handler.idempotencyKey
        ? `idempotencyKey: (${binding.handler.idempotencyKey.source}),`
        : ''}
    }`,
  ).join(',\n');
  const routeDefinitions = contract.routes.map((route, index) => {
    const bindings = applicationHttpRouteBindingsSource(contract, route, emitJson);
    const aliases = Object.fromEntries(route.operationBindings.flatMap((binding) => {
      const target = {
        commandId: `${binding.command.contract.name}.${binding.command.contract.version}`,
        operationId: binding.operationId,
        boundKeys: [],
      };
      return [
        [binding.operationId, target],
        ...(binding.runtimeOperationId
          ? [[binding.runtimeOperationId, target] as const]
          : []),
      ] as const;
    }));
    return `{
      id: ${JSON.stringify(route.route.id)},
      method: ${JSON.stringify(route.route.method)},
      path: ${JSON.stringify(route.route.path)},
      idempotency: ${JSON.stringify(route.route.functionNative.idempotency.mode ?? 'required')},
      operation: ${emitJson(route.operation)},
      workflowOrigins: ${emitJson(Object.fromEntries(Object.entries(route.route.functionNative.workflowOrigins ?? {}).map(([alias, originId]) => {
        const origin = contract.routes.find(candidate => candidate.route.id === originId)!;
        return [alias, { routeId: originId, workflows: origin.workflowBindings.map(binding => `${binding.contract.name}.${binding.contract.version}`) }];
      })))},
      inputSchema: ${emitJson(route.route.functionNative.input.jsonSchema)},
      outputSchema: ${emitJson(route.route.functionNative.output.jsonSchema)},
      createHandler: createHandler${index},${members.has(route.route.id) ? `
      memberSlot: ${members.get(route.route.id)!.variable},` : ''}
      authorize: ${route.route.functionNative.authorize ? `authorize${index}` : 'undefined'},
      createAuthenticator: ${route.route.functionNative.webhookAuthentication ? `createAuthenticator${index}` : 'undefined'},
      createVerifier: ${route.route.functionNative.webhookVerification ? `createVerifier${index}` : 'undefined'},
      verificationStyle: ${JSON.stringify(route.route.functionNative.webhookVerification ? route.route.functionNative.webhookVerificationStyle : null)},
      trustPrincipalScope: ${route.route.functionNative.trustPrincipalScope === true},
      responseHeaders: ${JSON.stringify(route.route.functionNative.responseHeaders ?? [])},
      bindings: ${bindings},
      operationAliases: ${emitJson(aliases)},
      queryRuntime: ${route.queryBindings.length > 0 ? `createApplicationHttpQueryRuntime({
        admissionSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
        queries: [${[...new Map(route.queryBindings.map(binding => [binding.query.id, binding])).values()].map(binding => `{
          id: ${JSON.stringify(binding.query.publicId ?? `${binding.query.name}.${binding.query.version}`)},
          audience: ${JSON.stringify(binding.gateway.id)},
          endpoint: new URL(${JSON.stringify(binding.path)}, process.env[${JSON.stringify(binding.environmentName)}] ?? ${JSON.stringify(binding.endpoint)}).toString(),
          inputSchema: ${emitJson(binding.query.input.jsonSchema)}, outputSchema: ${emitJson(binding.query.output.jsonSchema)},
          timeoutMs: ${binding.query.budgets.timeoutMs}, maxResultBytes: ${binding.query.budgets.maxResultBytes},
        }`).join(',')}],
      })` : 'undefined'},
      transaction: ${generatedHttpTransactionContract(contract, route, emitJson)},
    }`;
  }).join(',\n');
  return jsonPool.finalize(`
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
${generatedCompressedJsonImports}
import { createServer } from 'node:http';
${privateProviderReadFileImport ? "import { readFile } from 'node:fs/promises';" : ''}
import postgres from 'postgres';
${generatedSharedPostgresImport}
import { installApplicationInvocationAdmissionResolver, installApplicationOperationRuntimeResolver } from '@archimancy/client';
import { applicationAdmissionInvocationView, applicationRequestErrorResponse, applicationWebhookRefusal, applicationWebhookVerificationQuery, applicationWebhookVerificationResponse, canonicalJsonV1String, isApplicationWebhookResponseHeaderValue, canonicalJsonV1Value, createApplicationAdmissionContextV1, validateApplicationAdmissionContextV1, validateApplicationAdmissionContextV1WithoutReceipt, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { applicationAdmissionRejectionCodeV1, createApplicationAdmissionObservationV1 } from '@archimancy/core/admission';
import { createApplicationOperationAuthorityRuntime, admitApplicationProviderIdentityEvidence } from '@archimancy/operations';
import { applicationAdmittedContextDigest } from '@archimancy/archimancy/stream-worker-runtime';
import { runWithPostgresQueryCancelSignal } from '@archimancy/archimancy/postgres-runtime-contract';
${hasFeeds ? "import { applicationFeedShapeRefusal, createApplicationFeedRuntimeClient } from '@archimancy/archimancy/feed-runtime';" : ''}
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
${hasQueries ? "import { ApplicationHttpQueryRejectedError, createApplicationHttpQueryRuntime } from '@archimancy/archimancy/query-runtime';\nimport { createApplicationQueryOperation } from '@archimancy/client';" : ''}
${hasSignals ? "import { ApplicationHttpSignalRejectedError, createApplicationHttpSignalRuntime } from '@archimancy/archimancy/signal-gateway';\nimport { currentApplicationInvocationAdmission } from '@archimancy/client';" : ''}
${generatedApplicationTelemetryImports({ boundaryRunner: true, carrierCapture: true, providerOperationInstrumentation: hasProviderOperations, runtimeIntegrityObserver: hasWorkflows, runtimeImplementation: observability }).join('\n')}
${hasOperations
    ? `${eventLogPublisher!.importSource}\nimport { ApplicationCommandAdmissionConflictError, ApplicationIdempotencyKeyReuseError, ApplicationTaskOperationRejectedError, createApplicationTaskOperationRuntime, isApplicationTaskOperationAuthorityError, isApplicationTaskOperationFailedError } from '@archimancy/archimancy/task-operation-runtime';`
    : ''}
${hasTransactions
    ? "import { applicationPostgresModelReadClients, applicationRelationalChangeScopes, applicationRequestContextValues, createApplicationFunctionNativeEventHandle, editApplicationNativeModelObject, createApplicationNativeModelHandle, functionNativePostgresModelTransactionRuntime, findApplicationNativeModelObjects, findPageApplicationNativeModelObjects, getApplicationNativeModelObject, requireApplicationNativeModelObject, withApplicationNativeModelReadClients, withApplicationNativeModelReadOnlyPolicy, withApplicationNativeModelTransactionRuntime, withApplicationNativeResultLookup, assertCommandEffectAllowed } from '@archimancy/archimancy/stream-worker-runtime';"
    : ''}
${deletes.length > 0 ? `${deletes.some(({ handler }) => handler.beforeCommit) ? "import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n" : ''}${generatedApplicationNativeOperationsSource(contract.graph, { database: functionNativeDeleteDatabase(deletes) }, deletes, 'httpNativeDeleteOperations')}` : ''}
${hasWorkflows ? "import { ApplicationDurableError, isApplicationExecutionContractErrorCode } from '@archimancy/archimancy/workflow-runtime';" : ''}
${hasWorkflows || hasJobs
    ? `${hasWorkflows && localWorkflowGateway ? "import { resolveArchimancyLocalWorkflowGatewayEndpoint } from '@archimancy/server/local-resource';\n" : ''}${hasWorkflows && !localWorkflowGateway ? "import { readFile } from 'node:fs/promises';\n" : ''}import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';`
    : ''}
${hasJobs
    ? "import { createApplicationJobBinding } from '@archimancy/archimancy/job';\nimport { ApplicationJobControllerRequestError, createRemoteApplicationJobRuntime } from '@archimancy/archimancy/job-runtime-remote';"
    : ''}
${hasObjectStores
    ? "import { createApplicationObjectStoreRuntimeHandle, installApplicationObjectStorageRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';\nimport { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';"
    : ''}
${contract.identityPrivateBinding ? '' : "import { callback as authenticate } from './identity.generated.js';"}
${routeImports}
${generatedWorkerMemberSlots(contract.routes.flatMap((route, index) => { const member = members.get(route.route.id);
  return member ? [{ member, factory: `createHandler${index}`, bindings: `createHandler${index}MemberImports` }] : []; }))}
${providerRuntimeImports}
${privateProviderImports}
${jsonPool.declarationsPlaceholder}

${generatedMainModuleEnteredSource}
const contract = { ...${JSON.stringify({
    application: contract.graph.metadata.name,
    serverId: contract.server.id,
    serverName: contract.server.name,
    maximumBodyBytes: contract.maximumBodyBytes,
    containerPort: contract.containerPort,
    mutationRateLimit: contract.mutationRateLimit,
  })}, operationCatalog: ${compressedGeneratedJson(contract.operationCatalog)} };
${observability ? generatedApplicationTelemetryRuntimeSource({ application: contract.graph.metadata.name, service: `http-server:${contract.server.name}` }) : ''}
const workflowGateways = Object.freeze(${JSON.stringify(workflowGateways)});
const jobControllerEndpoint = ${contract.jobController?.endpoint
    ? JSON.stringify(contract.jobController.endpoint)
    : contract.jobController?.endpointEnvironmentName
      ? `new URL('/v1/jobs', requiredEnv(${JSON.stringify(contract.jobController.endpointEnvironmentName)})).toString()`
      : 'undefined'};
const contextSecret = requiredEnv('ARCHIMANCY_HTTP_CONTEXT_SECRET');
const authorityDatabaseUrl = requiredEnv(${JSON.stringify(
    applicationHttpCheckedAuthorityDatabase(contract),
  )});
const sql = ${generatedSharedPostgresClient('authorityDatabaseUrl')};
const rawOperationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql,
  application: contract.application,
  catalog: contract.operationCatalog,
  ${applicationStaticAuthorityManifest(contract.graph)
    ? `authorityManifest: ${compressedGeneratedJson(applicationStaticAuthorityManifest(contract.graph))},`
    : ''}
});
const httpAuthPhaseScope = new AsyncLocalStorage();
const httpReadOnlyAuthorizationKinds = new Set([
  'query', 'search', 'subscription', 'model.read', 'model.query',
  'resource.read', 'resource.status', 'workflow.result', 'signal.issuance.read', 'job.result', 'job.progress',
]);
const httpOperationKinds = new Map(contract.operationCatalog.operations.map(op => [op.id, op.kind]));
async function runHttpAuthPhase(phase, run, cancelPostgres) {
  const scope = httpAuthPhaseScope.getStore();
  const routeId = scope?.routeId;
  const signal = scope?.signal;
  const startedAt = performance.now();
  let logged = false;
  const log = event => {
    logged = true;
    console.warn(JSON.stringify({ event, ...(routeId ? { route: routeId } : {}), phase, elapsedMs: Math.round(performance.now() - startedAt) }));
  };
  const onAbort = () => { if (!logged) log('archimancy-query-phase-aborted'); };
  if (cancelPostgres && signal?.aborted) {
    onAbort();
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('The operation was aborted.', 'AbortError');
  }
  if (cancelPostgres) signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await (cancelPostgres && signal ? runWithPostgresQueryCancelSignal(signal, run) : run());
  } catch (error) {
    if (cancelPostgres && signal?.aborted) onAbort();
    throw error;
  } finally {
    if (cancelPostgres) signal?.removeEventListener('abort', onAbort);
    if (!logged && Math.round(performance.now() - startedAt) >= 1_000) log('archimancy-query-phase-slow');
  }
}
let authorityPrepared;
function ensureAuthorityPrepared(target) {
  if (!authorityPrepared) {
    const attempt = runWithPostgresQueryCancelSignal(undefined, () => target.prepare()).catch(error => {
      if (authorityPrepared === attempt) authorityPrepared = undefined;
      throw error;
    });
    authorityPrepared = attempt;
  }
  return authorityPrepared;
}
const operationAuthority = new Proxy(rawOperationAuthority, {
  get(target, prop) {
    if (prop === 'prepare') {
      return () => ensureAuthorityPrepared(target);
    }
    if (prop === 'admitPrincipal') {
      return async (admission, digest) => {
        // Warm shared memoized prepare() outside any per-request cancel signal so one
        // client disconnecting during startup cannot poison concurrent callers.
        await ensureAuthorityPrepared(target);
        return runHttpAuthPhase('admitPrincipal', () => target.admitPrincipal(admission, digest), true);
      };
    }
    if (prop === 'authorize') {
      return (request, transaction) => runHttpAuthPhase(
        'authorize',
        () => target.authorize(request, transaction),
        transaction === undefined
          && !request?.commandId
          && httpReadOnlyAuthorizationKinds.has(httpOperationKinds.get(request?.operationId)),
      );
    }
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
const directOperationScope = new AsyncLocalStorage();
installApplicationOperationRuntimeResolver(() => directOperationScope.getStore());
installApplicationInvocationAdmissionResolver(() => directOperationScope.getStore()?.admission);
${privateProviderInitializer}
${privateIdentityAuthentication
    ? `const authenticate = ${privateIdentityAuthentication};`
    : ''}
${hasSignals ? `// Signal decisions go to the gateway that keeps each signal, as the principal admitted for this handler.
const signalRuntime = createApplicationHttpSignalRuntime({
  admissionSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  signals: [${signalGateways.map((binding) => `{ id: ${JSON.stringify(binding.signal.id)}, audience: ${JSON.stringify(binding.gateway.id)}, endpoint: new URL('/signals', process.env[${JSON.stringify(binding.environmentName)}] ?? ${JSON.stringify(binding.endpoint)}).toString() }`).join(', ')}],
});
function signalHandle(id) {
  return Object.freeze({
    decide(signalId, action, input, options = {}) {
      const admission = currentApplicationInvocationAdmission();
      if (!admission) throw new Error(id + '.decide(...) escaped its admitted request scope.');
      return signalRuntime.decide(id, signalId, action, input, options, admission);
    },
  });
}` : ''}
${hasFeeds ? `function feedHandle(id, environmentName) {
  const runtime = createApplicationFeedRuntimeClient({ feed: id, endpoint: () => requiredEnv(environmentName), internalSecret: () => requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET') });
  return Object.freeze({ kind: 'applicationFeed', poll: () => runtime.poll(), resync: (options) => runtime.resync(options), cancelResync: () => runtime.cancelResync(), state: () => runtime.state(), deliver: (items) => runtime.deliver(items) });
}` : ''}
${hasJobs ? `const remoteJobRuntime = createRemoteApplicationJobRuntime({
  endpoint: jobControllerEndpoint,
  authorization: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  providerNodeId: ${JSON.stringify(contract.jobRuntime?.id)},
  admission: () => {
    const admission = directOperationScope.getStore()?.admission;
    if (!admission) throw new Error('Typed HTTP Job escaped its authenticated request scope.');
    return admission;
  },
  encodeAdmission: admission => jobControllerAdmission.sign(
    admission,
    { expiresInMs: 60_000 },
  ),
});
const scopedJobRuntime = Object.freeze({
  ...remoteJobRuntime,
  async start(definition, input, invocation = {}) {
    const context = directOperationScope.getStore();
    if (!context) {
      throw new Error('Typed HTTP Job escaped its authenticated request scope.');
    }
    return remoteJobRuntime.start(definition, input, {
      ...invocation,
      admission: invocation.admission ?? context.admission,
    });
  },
});
function jobHandle(id, contract, options) {
  return createApplicationJobBinding({
    id,
    contract: {
      input: schema(contract.input, id + '.input'),
      output: schema(contract.output, id + '.output'),
      ...(contract.progress
        ? { progress: schema(contract.progress, id + '.progress') }
        : {}),
      ...(contract.error
        ? { error: schema(contract.error, id + '.error') }
        : {}),
    },
    options,
    async handler() {
      throw new Error('HTTP Job handles execute only through the private Job controller.');
    },
  }, scopedJobRuntime);
}
const jobControllerAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.job-controller-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(
        requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
      ),
    },
  }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  ${observability ? 'observe: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  maximumEncodedBytes: 32_768,
  maximumLifetimeMs: 60_000,
});` : ''}
${generatedHttpObjectStorageRuntime(objectStores)}
function httpInvocationIdentity(routeId, principal, idempotencyKey) {
  return 'http_' + createHash('sha256')
    .update(canonicalJsonV1String({
      application: contract.application,
      server: contract.serverId,
      route: routeId,
      principal: principal.id,
      trustedContextDigest: principal.trustedContextDigest,
      idempotencyKey,
    }))
    .digest('hex');
}
${hasWorkflows ? `const directWorkflowScope = new AsyncLocalStorage();
const workflowLookupBindings = new WeakMap();
const workflowGatewayAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.workflow-gateway-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(
        requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
      ),
    },
  }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  ${observability ? 'observe: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  maximumEncodedBytes: 32_768,
  maximumLifetimeMs: 60_000,
});
function workflowDispatchIdentity(invocationId, contractName, input, callerKey, occurrence) {
  const inputKey = createHash('sha256')
    .update(canonicalJsonV1String(input))
    .digest('hex');
  return invocationId + ':' + contractName + ':' + (callerKey || inputKey + ':' + occurrence);
}
function workflowMetadata(context, contractName, input, metadata) {
  const telemetry = captureApplicationTelemetryContext();
  const callerKey = metadata?.idempotencyKey;
  const occurrence = (context.occurrences.get(contractName) ?? 0) + 1;
  context.occurrences.set(contractName, occurrence);
  return {
    ...metadata,
    idempotencyKey: workflowDispatchIdentity(context.invocationId, contractName, input, callerKey, occurrence),
    correlationId:
      metadata?.correlationId ?? context.admission.correlationId,
    causationId: metadata?.causationId ?? context.invocationId,
    ...(metadata?.traceparent || context.admission.trace?.traceparent
      ? {
          traceparent:
            metadata?.traceparent ?? context.admission.trace.traceparent,
        }
      : {}),
    trustedContext: {
      values: context.admission.trustedContext.values,
      digest: context.admission.trustedContext.digest,
    },
    ...(telemetry
      ? { telemetry }
      : {}),
  };
}
function workflowLookupBinding(workflow) {
  const direct = workflow && (typeof workflow === 'object' || typeof workflow === 'function')
    ? workflowLookupBindings.get(workflow)
    : undefined;
  if (direct) return direct;
  const run = workflow && (typeof workflow === 'object' || typeof workflow === 'function')
    ? workflow.run
    : undefined;
  return typeof run === 'function' ? workflowLookupBindings.get(run) : undefined;
}
async function lookupOriginalHttpWorkflow(context, origins, workflow, input, origin, readResult = false) {
  const incomplete = lookup => readResult ? { state: 'not-ready', lookup } : lookup;
  const binding = workflowLookupBinding(workflow);
  const authored = origin && typeof origin.alias === 'string' && Object.hasOwn(origins, origin.alias)
    ? origins[origin.alias] : undefined;
  if (!binding || !authored || !authored.workflows.includes(binding.contractName)) {
    throw new HttpFailure(400, 'workflow_lookup_origin_invalid');
  }
  const requestKey = origin.requestIdempotencyKey;
  const workflowKey = origin.workflowIdempotencyKey;
  const occurrence = origin.occurrence;
  if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 256
    || (workflowKey !== undefined
      ? typeof workflowKey !== 'string' || !workflowKey.trim() || workflowKey.length > 256 || occurrence !== undefined
      : !Number.isSafeInteger(occurrence) || occurrence < 1)) {
    throw new HttpFailure(400, 'workflow_lookup_identity_invalid');
  }
  const value = validate(binding.inputSchema, input, binding.contractName + '.input');
  const invocationId = httpInvocationIdentity(authored.routeId, context.admission.principal, requestKey.trim());
  const key = workflowDispatchIdentity(invocationId, binding.contractName, value, workflowKey, occurrence);
  const result = await workflowGatewayRequest(binding.endpoint,
    '/v1/workflows/' + encodeURIComponent(binding.contractName) + (readResult ? '/runs/result-lookup' : '/runs/lookup'), {
      method: 'POST', idempotencyKey: key, signal: context.signal,
      body: { input: value, admission: await workflowGatewayAdmission.sign(context.admission, { expiresInMs: 60_000 }) },
    });
  // Select only the read contract. Never turn this into result/reference hydration.
  if (result?.state === 'unobserved' || result?.state === 'unresolved') return incomplete({ state: result.state });
  if (result?.state !== 'admitted' || typeof result.admittedAt !== 'string' || typeof result.observedAt !== 'string'
    || Number.isNaN(Date.parse(result.admittedAt)) || Number.isNaN(Date.parse(result.observedAt))) {
    throw new Error('Workflow admission lookup returned an invalid observation.');
  }
  const base = { state: 'admitted', admittedAt: result.admittedAt, observedAt: result.observedAt };
  if (result.observation?.state === 'unavailable' && result.observation.reason === 'providerUnavailable') {
    return incomplete({ ...base, observation: { state: 'unavailable', reason: 'providerUnavailable' } });
  }
  if (result.observation?.state !== 'available'
    || !['Admitted', 'Running', 'Succeeded', 'Failed', 'Cancelled', 'TimedOut'].includes(result.status?.phase)) {
    throw new Error('Workflow admission lookup returned an invalid phase.');
  }
  const status = { phase: result.status.phase };
  for (const field of ['startedAt', 'finishedAt']) {
    const timestamp = result.status[field];
    if (timestamp !== undefined) {
      if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) throw new Error('Workflow admission lookup returned an invalid time.');
      status[field] = timestamp;
    }
  }
  const lookup = { ...base, observation: { state: 'available' }, status };
  if (readResult && status.phase === 'Succeeded') {
    if (!Object.hasOwn(result, 'result')) throw new Error('Completed workflow result is missing.');
    return { state: 'ready', lookup, result: validate(binding.outputSchema, result.result, binding.contractName + '.output') };
  }
  return incomplete(lookup);
}
async function recoverOriginalHttpWorkflow(context, origins, workflow, input, origin, recovery) {
  const binding = workflowLookupBinding(workflow);
  const authored = origin && typeof origin.alias === 'string' && Object.hasOwn(origins, origin.alias)
    ? origins[origin.alias] : undefined;
  if (!binding || !authored || !authored.workflows.includes(binding.contractName)) {
    throw new HttpFailure(400, 'workflow_recovery_origin_invalid');
  }
  if (!recovery || recovery.expectedAttempt !== 1
    || typeof recovery.recoveryRequestId !== 'string' || !recovery.recoveryRequestId.trim()
    || recovery.recoveryRequestId.length > 256) {
    throw new HttpFailure(400, 'workflow_recovery_request_invalid');
  }
  const requestKey = origin.requestIdempotencyKey;
  const workflowKey = origin.workflowIdempotencyKey;
  const occurrence = origin.occurrence;
  if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 256
    || (workflowKey !== undefined
      ? typeof workflowKey !== 'string' || !workflowKey.trim() || workflowKey.length > 256 || occurrence !== undefined
      : !Number.isSafeInteger(occurrence) || occurrence < 1)) {
    throw new HttpFailure(400, 'workflow_recovery_identity_invalid');
  }
  const value = validate(binding.inputSchema, input, binding.contractName + '.input');
  const invocationId = httpInvocationIdentity(authored.routeId, context.admission.principal, requestKey.trim());
  const key = workflowDispatchIdentity(invocationId, binding.contractName, value, workflowKey, occurrence);
  const admission = await workflowGatewayAdmission.sign(context.admission, { expiresInMs: 60_000 });
  const candidate = await workflowGatewayRequest(binding.endpoint,
    '/v1/workflows/' + encodeURIComponent(binding.contractName) + '/runs/recovery-candidate', {
      method: 'POST', idempotencyKey: key, signal: context.signal,
      body: { input: value, admission, recovery: {
        expectedAttempt: recovery.expectedAttempt,
        recoveryRequestId: recovery.recoveryRequestId.trim(),
      } },
    });
  if (candidate?.state === 'recovered' && typeof candidate.id === 'string' && typeof candidate.admittedAt === 'string') {
    const retained = attachWorkflowGatewayRun(binding.endpoint, binding.contractName, candidate.id, context, key);
    return validate(binding.outputSchema, await retained.result({ signal: context.signal, timeoutMs: 30_000 }), binding.contractName + '.output');
  }
  if (!candidate || typeof candidate.expectedRun !== 'string' || candidate.expectedAttempt !== recovery.expectedAttempt
    || !['eligible', 'reserved'].includes(candidate.state)
    || (candidate.state === 'eligible' && !['Failed', 'TimedOut'].includes(candidate.phase))) {
    throw new Error('Workflow recovery candidate is invalid or ineligible.');
  }
  const admitted = await workflowGatewayRequest(binding.endpoint,
    '/v1/workflows/' + encodeURIComponent(binding.contractName) + '/runs/recover', {
      method: 'POST', idempotencyKey: key, signal: context.signal,
      body: {
        input: value,
        admission,
        recovery: {
          expectedRun: candidate.expectedRun,
          expectedAttempt: recovery.expectedAttempt,
          recoveryRequestId: recovery.recoveryRequestId.trim(),
        },
      },
    });
  if (!admitted || typeof admitted.id !== 'string' || typeof admitted.admittedAt !== 'string') {
    throw new Error('Workflow recovery returned an invalid run reference.');
  }
  const providerRun = attachWorkflowGatewayRun(binding.endpoint, binding.contractName, admitted.id, context, key);
  return validate(binding.outputSchema, await providerRun.result({ signal: context.signal, timeoutMs: 30_000 }), binding.contractName + '.output');
}
async function workflowGatewayToken() {
  ${localWorkflowGateway ? "return requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');" : ''}
  ${localWorkflowGateway ? '' : `
  const value = (await readFile(
    requiredEnv('ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE'),
    'utf8',
  )).trim();
  if (!value) throw new Error('Workflow gateway service-account token is empty.');
  return value;`}
}
async function workflowGatewayRequest(endpoint, path, options = {}) {
  ${localWorkflowGateway ? "endpoint = resolveArchimancyLocalWorkflowGatewayEndpoint(endpoint, requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'));" : ''}
  const maximumAttempts = options.idempotencyKey ? 3 : 1;
  let lastFailure;
  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 15_000)])
      : AbortSignal.timeout(options.timeoutMs ?? 15_000);
    try {
      const response = await fetch(endpoint + path, {
        method: options.method ?? 'GET',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + await workflowGatewayToken(),
          ...(options.admission ? { 'x-archimancy-workflow-admission': await workflowGatewayAdmission.sign(options.admission, { expiresInMs: 60_000 }) } : {}),
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(options.idempotencyKey
            ? { 'idempotency-key': options.idempotencyKey }
            : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        signal,
      });
      const value = await response.json().catch(() => ({}));
      if (response.ok) return value;
      const retryable = [502, 503, 504].includes(response.status);
      if (!retryable || attempt === maximumAttempts) {
        const failure = response.status === 401 || response.status === 403
          ? new HttpFailure(response.status, 'workflow_authorization_denied')
          : new Error(
              'Workflow gateway request failed with HTTP ' + response.status
                + ': ' + String(value?.error ?? 'request-failed'),
            );
        failure.retryable = false;
        throw failure;
      }
      lastFailure = new Error('Workflow gateway temporarily unavailable.');
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (error?.retryable === false) throw error;
      lastFailure = error;
      if (attempt === maximumAttempts) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1_000, attempt * 100)));
  }
  throw lastFailure ?? new Error('Workflow gateway request failed.');
}
function workflowGatewayObservation(value, reference) {
  if (!value || typeof value !== 'object' || typeof value.phase !== 'string') {
    throw new Error('Workflow gateway returned an invalid observation.');
  }
  return Object.freeze({ ...value, reference });
}
function workflowResultObservationTimeout(options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('Workflow observation timeout must be an integer from 1 to 120000 milliseconds.');
  }
  return timeoutMs;
}
async function waitForWorkflowGatewayResult(providerRun, options = {}) {
  const startedAt = Date.now();
  const timeoutMs = workflowResultObservationTimeout(options);
  while (true) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error('Workflow result observation was cancelled.');
    }
    const observation = await providerRun.observe({
      ...options,
      timeoutMs: Math.min(timeoutMs, 15_000),
    });
    if (observation.phase === 'Succeeded') return observation.result;
    if (['Failed', 'TimedOut'].includes(observation.phase) && observation.error?.retryable === false && isApplicationExecutionContractErrorCode(observation.error.code)) {
      throw new HttpFailure(500, observation.error.code);
    }
    if (typeof ApplicationDurableError === 'function' && observation.phase === 'Failed' && observation.error?.durable && typeof observation.error.durable.name === 'string' && observation.error.durable.payload && typeof observation.error.durable.payload === 'object' && !Array.isArray(observation.error.durable.payload)) {
      throw new ApplicationDurableError(
        observation.error.durable.name,
        observation.error.durable.payload,
        typeof observation.error.message === 'string' ? observation.error.message : undefined,
      );
    }
    if (['Failed', 'Cancelled', 'TimedOut'].includes(observation.phase)) {
      throw new Error(
        observation.error?.message
          ?? 'Workflow completed in terminal phase ' + observation.phase + '.',
      );
    }
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error('Workflow result observation timed out.');
    }
    await new Promise(resolve =>
      setTimeout(resolve, Math.min(options.pollIntervalMs ?? 250, 2_000)));
  }
}
async function startWorkflowGatewayRun(
  endpoint,
  contractName,
  input,
  metadata,
  context,
) {
  const value = await workflowGatewayRequest(
    endpoint,
    '/v1/workflows/' + encodeURIComponent(contractName) + '/runs',
    {
      method: 'POST',
      body: {
        input,
        metadata,
        admission: await workflowGatewayAdmission.sign(
          context.admission,
          { expiresInMs: 60_000 },
        ),
      },
      idempotencyKey: metadata.idempotencyKey,
      signal: context.signal,
    },
  );
  if (
    !value
    || typeof value !== 'object'
    || typeof value.id !== 'string'
    || typeof value.admittedAt !== 'string'
  ) {
    throw new Error('Workflow gateway returned an invalid run reference.');
  }
  return attachWorkflowGatewayRun(endpoint, contractName, value.id, context, metadata.idempotencyKey);
}
function attachWorkflowGatewayRun(endpoint, contractName, runId, context, idempotencyKey) {
  const reference = Object.freeze({
    provider: 'workflow',
    workflow: contractName,
    run: runId,
  });
  const providerRun = {
    id: runId,
    ...(idempotencyKey ? { __idempotencyKey: idempotencyKey } : {}),
    result: options => waitForWorkflowGatewayResult(providerRun, options),
    observe: options => workflowGatewayRequest(
      endpoint,
      '/v1/workflows/' + encodeURIComponent(contractName)
        + '/runs/' + encodeURIComponent(runId),
      { ...options, admission: context.admission, signal: options?.signal ?? context.signal },
    ).then(observation => workflowGatewayObservation(observation, reference)),
    cancel: options => workflowGatewayRequest(
      endpoint,
      '/v1/workflows/' + encodeURIComponent(contractName)
        + '/runs/' + encodeURIComponent(runId),
      {
        method: 'DELETE',
        idempotencyKey: 'cancel:' + runId,
        ...options,
        admission: context.admission,
        signal: options?.signal ?? context.signal,
      },
    ).then(() => undefined),
  };
  return Object.freeze(providerRun);
}
function workflowRun(providerRun, contractName, revision, outputSchema) {
  const reference = Object.freeze({
    provider: 'workflow',
    workflow: contractName,
    run: providerRun.id,
  });
  return Object.freeze({
    id: providerRun.id,
    reference,
    workflowRevision: revision,
    ...(providerRun.__idempotencyKey
      ? { __idempotencyKey: providerRun.__idempotencyKey }
      : {}),
    result: async options => validate(
      outputSchema,
      await providerRun.result(options),
      contractName + '.output',
    ),
    cancel: options => providerRun.cancel(options),
    ...(providerRun.__cancelReference
      ? {
          __cancelReference: (runId, options) =>
            providerRun.__cancelReference(runId, options),
        }
      : {}),
    async observe(options) {
      if (!providerRun.observe) {
        throw new Error(
          'Workflow provider cannot observe ' + contractName + ' run ' + providerRun.id + '.',
        );
      }
      return Object.freeze({
        ...(await providerRun.observe(options)),
        reference,
        workflowRevision: revision,
      });
    },
  });
}
function workflowHandle(kind, contractName, revision, inputSchema, outputSchema, signals, endpoint) {
  const requireContext = () => {
    const context = directWorkflowScope.getStore();
    if (!context) {
      throw new Error(
        'Typed HTTP workflow escaped its authenticated request scope.',
      );
    }
    return context;
  };
  const validatedInput = input =>
    validate(inputSchema, input, contractName + '.input');
  const run = async (input, metadata, resultOptions) => {
    const context = requireContext();
    const observationTimeoutMs = workflowResultObservationTimeout(resultOptions);
    const value = validatedInput(input);
    const providerRun = await startWorkflowGatewayRun(
      endpoint,
      contractName,
      value,
      workflowMetadata(context, contractName, value, metadata),
      context,
    );
    return validate(
      outputSchema,
      await providerRun.result({
        ...resultOptions,
        signal: context.signal,
        timeoutMs: observationTimeoutMs,
      }),
      contractName + '.output',
    );
  };
  const handle = Object.assign(run, {
    kind: kind === 'task' ? 'applicationTask' : 'applicationWorkflow',
    definition: Object.freeze({
      id: contractName,
      name: contractName,
      version: revision,
    }),
    run,
    async start(input, metadata) {
      const context = requireContext();
      const value = validatedInput(input);
      const providerRun = await startWorkflowGatewayRun(
        endpoint,
        contractName,
        value,
        workflowMetadata(context, contractName, value, metadata),
        context,
      );
      return workflowRun(providerRun, contractName, revision, outputSchema);
    },
    async attach(reference, admittedAt) {
      const context = requireContext();
      if (
        !reference || reference.provider !== 'workflow' || reference.workflow !== contractName
        || typeof reference.run !== 'string' || !reference.run.trim()
        || typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(Date.parse(admittedAt))
      ) throw new Error('Workflow attachment requires its retained reference and admission time.');
      const providerRun = attachWorkflowGatewayRun(endpoint, contractName, reference.run, context);
      // Verify owner/current authority before returning a hydrated handle. The
      // server's retained admission time is authoritative, not the client value.
      const observation = await providerRun.observe();
      if (new Date(observation.admittedAt).toISOString() !== new Date(admittedAt).toISOString()) {
        throw new Error('Workflow attachment admission time does not match the retained run.');
      }
      return workflowRun(providerRun, contractName, revision, outputSchema);
    },
    schedule(_input, _at, _metadata) {
      throw new Error(
        'Workflow ' + contractName + '.schedule(...) is not available from an HTTP handler; declare the schedule in the application graph.',
      );
    },
    reconcile(_schedule, _metadata) {
      throw new Error(
        'Workflow ' + contractName + '.reconcile(...) is not available from an HTTP handler; declare the schedule in the application graph.',
      );
    },
    signal(runId, name, payload, metadata) {
      const context = requireContext();
      const signalSchema = signals[name];
      if (!signalSchema) {
        throw new Error(
          'Workflow ' + contractName + ' does not declare signal ' + JSON.stringify(name) + '.',
        );
      }
      validate(
        signalSchema,
        payload,
        contractName + '.signals.' + name,
      );
      throw new Error(
        'Legacy workflow-run signal ' + name + ' for ' + contractName
          + ' is not exposed through the HTTP workflow gateway; publish a typed signal event.',
      );
    },
  });
  workflowLookupBindings.set(handle, Object.freeze({ contractName, inputSchema, outputSchema, endpoint }));
  return handle;
}` : ''}
${hasOperations
    ? `${eventLogPublisher!.declarationSource}
const commandRuntime = createApplicationTaskOperationRuntime({
  commands: [${commandContracts}],
  cursorSecret: contextSecret,
  eventLogPublisher: applicationEventLogPublisher,
  authorizeOperation: ({ principal, operationId, target, inputDigest, trustedContextDigest, idempotencyKey, commandId, targetDigest }) =>
    operationAuthority.authorize({
      principal,
      operationId,
      target,
      audience: contract.application,
      transport: 'http',
      inputDigest,
      trustedContextDigest,
      idempotencyKey,
      commandId,
      targetDigest,
      applicationPolicyAllowed: true,
    }),
  releaseEnvelope: (receipt, envelopeId) => operationAuthority.releaseEnvelope(receipt, envelopeId),
});`
    : 'const commandRuntime = undefined;'}

${generatedRequiredEnvSource}
const compiledHttpSchemas = new WeakMap();
function schema(json, name) {
  return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema: json };
}
function validate(json, value, name) {
  let compiled = compiledHttpSchemas.get(json);
  if (!compiled) {
    compiled = normalizeSchema(schema(json, name), name);
    compiledHttpSchemas.set(json, compiled);
  }
  const result = compiled.validate(value);
  if (!result.ok) throw new HttpFailure(400, 'invalid_' + name.replace(/[^a-z0-9]+/gi, '_').toLowerCase());
  return result.value;
}

function modelHandle(name) { return createApplicationNativeModelHandle(name); }

function operationHandle(operationId) {
  return input => {
    const runtime = directOperationScope.getStore();
    if (!runtime) throw new Error('Typed HTTP operation escaped its authenticated request scope.');
    return runtime.execute({ id: operationId }, input);
  };
}
class HttpFailure extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
function rejectHttpRouteAuthorization(route, denialCode, applicationPolicyAllowed) {
  // Closed authorization enum only. Messages and principal/input/grant material
  // remain private to authority storage; logging cannot change the 403 result.
  const codes = new Set([
    'AUTHORIZATION_CATALOG_INACTIVE', 'AUTHORIZATION_OPERATION_UNCLASSIFIED',
    'AUTHORIZATION_OPERATION_MISMATCH', 'AUTHORIZATION_CONTEXT_MISMATCH',
    'AUTHORIZATION_AUDIENCE_DENIED', 'AUTHORIZATION_TRANSPORT_DENIED',
    'AUTHORIZATION_POLICY_DENIED', 'AUTHORIZATION_NO_GRANT',
    'AUTHORIZATION_SCOPE_EMPTY', 'AUTHORIZATION_GRANT_EXHAUSTED',
    'AUTHORIZATION_GRANT_REVOKED', 'AUTHORIZATION_GRANT_EXPIRED',
  ]);
  try {
    const safeIdentity = value => typeof value === 'string'
      ? value.slice(0, 256).replace(/[^A-Za-z0-9._:/%-]/g, '?') : 'unavailable';
    console.info(JSON.stringify({ event: 'archimancy-http-authorization-denied',
      phase: 'http-route-admission', server: safeIdentity(contract.serverId),
      route: safeIdentity(route.id), operation: safeIdentity(route.operation.id),
      code: typeof denialCode === 'string' && codes.has(denialCode) ? denialCode : 'AUTHORIZATION_DENIAL_UNCLASSIFIED',
      applicationPolicyAllowed: applicationPolicyAllowed === true }));
  } catch { /* Diagnostics do not authorize, retry or replace a denial. */ }
  throw new HttpFailure(403, 'authorization_denied');
}
function applicationCapabilityUnavailable(error) {
  const brand = Symbol.for('archimancy.capability-unavailable/v1');
  const seen = new Set();
  let current = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) return undefined;
    seen.add(current);
    try {
      if (Reflect.get(current, brand) === true) {
        const retryAfterSeconds = Reflect.get(current, 'retryAfterSeconds');
        return { capability: String(Reflect.get(current, 'capability')), retryAfterSeconds: Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds : 1 };
      }
      current = Reflect.get(current, 'cause');
    } catch {
      return undefined;
    }
  }
  return undefined;
}
function applicationAdmissionHttpRejection(error) {
  const seen = new Set();
  let current = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || (typeof current !== 'object' && typeof current !== 'function')) return undefined;
    if (seen.has(current)) return undefined;
    seen.add(current);
    try {
      if (Reflect.get(current, 'code') === 'archimancy-command-result-read-denied') return { error: 'forbidden', status: 403 };
      ${hasOperations ? "if ((isApplicationTaskOperationAuthorityError(current) && current.code.startsWith('AUTHORIZATION_')) || (isApplicationTaskOperationFailedError(current) && current.failure === 'authorization_denied')) return { error: 'forbidden', status: 403 };" : ''}
    } catch {
      return undefined;
    }
    let cause;
    try {
      cause = Reflect.get(current, 'cause');
    } catch {
      return undefined;
    }
    current = cause;
  }
  return undefined;
}
async function observeHttpAdmission(route, state, admission, error) {
  const evidence = createApplicationAdmissionObservationV1({
    state,
    boundary: 'request',
    ...(admission ? { admission } : { transport: 'webhook' }),
    ...(error ? { rejectionCode: applicationAdmissionRejectionCodeV1(error) } : {}),
  });
  console.info(JSON.stringify({ event: 'archimancy-http-admission', ...evidence }));
  const observedAt = new Date();
  try {
    await operationAuthority.observe({
      id: 'http-admission:' + route.id,
      domain: 'gateway',
      subject: route.operation.id,
      authority: 'canonical',
      state: state === 'admitted' ? 'ready' : 'failed',
      ...(evidence.rejectionCode ? { reason: evidence.rejectionCode } : {}),
      source: 'archimancy-http-admission',
      evidence,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observedAt.getTime() + 90_000).toISOString(),
    });
  } catch (observationError) {
    console.error(JSON.stringify({
      event: 'archimancy-http-admission-observation-failed',
      error: applicationAdmissionRejectionCodeV1(observationError),
    }));
  }
}
async function observeWebhookFailure(route, status) {
  if (!route.createAuthenticator || status < 400) return;
  const at = new Date();
  const hoursInWeek = 7 * 24;
  const hourSlot = Math.floor(at.getTime() / 3_600_000) % hoursInWeek;
  const reason = status === 401 ? 'authentication'
    : status === 429 ? 'capacity' : status >= 500 ? 'processing' : 'rejected';
  try {
    // An hourly slot per route and class retains the latest bounded evidence
    // over seven days without storing unverified payloads, addresses or headers.
    await operationAuthority.observe({
      id: 'webhook-failure:' + route.id + ':' + reason + ':' + hourSlot,
      domain: 'gateway',
      subject: route.operation.id,
      authority: 'delivery',
      state: 'failed',
      reason,
      source: 'archimancy-webhook-failure',
      evidence: { status },
      observedAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + hoursInWeek * 3_600_000).toISOString(),
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'archimancy-http-webhook-observation-failed',
      error: applicationAdmissionRejectionCodeV1(error),
    }));
  }
}
const mutationWindows = new Map();
const maximumMutationWindows = 10_000;
function enforceMutationRateLimit(route, principal) {
  const now = Date.now();
  const windowMilliseconds = contract.mutationRateLimit.windowSeconds * 1_000;
  const bucket = Math.floor(now / windowMilliseconds);
  const key = route.id + '\\0' + principal.id;
  const current = mutationWindows.get(key);
  const count = current?.bucket === bucket ? current.count + 1 : 1;
  mutationWindows.set(key, { bucket, count });
  if (mutationWindows.size > maximumMutationWindows) {
    for (const [candidate, value] of mutationWindows) {
      if (value.bucket < bucket) mutationWindows.delete(candidate);
      if (mutationWindows.size <= maximumMutationWindows) break;
    }
  }
  if (count > contract.mutationRateLimit.maxRequests) {
    throw new HttpFailure(429, 'mutation_rate_limit_exceeded');
  }
}
function matchRoute(method, pathname, searchParams) {
  if (method === 'POST') {
    const runtimeMatch = /^\\/(?:__archimancy\\/v1\\/)?runtime(?:\\/([^/]+))?$/.exec(pathname);
    if (runtimeMatch) {
      let operationId;
      if (runtimeMatch[1]) {
        try {
          operationId = decodeURIComponent(runtimeMatch[1]);
        } catch {
          throw new HttpFailure(400, 'invalid_runtime_operation');
        }
      } else {
        operationId = searchParams?.get('operation') || undefined;
      }
      if (operationId) {
        const route = routes.find(candidate => candidate.operation.id === operationId);
        if (route) return { route, params: Object.freeze({}), runtimeProtocol: true };
      }
    }
  }
  const segments = pathname.split('/').filter(Boolean);
  for (const candidate of routeMatchers) {
    // A webhook with query-style ownership verification also answers GET on its path.
    const methodMatches = candidate.route.method === method
      || (method === 'GET' && candidate.route.verificationStyle === 'query');
    if (!methodMatches || candidate.segments.length !== segments.length) continue;
    const params = {};
    let matched = true;
    for (let index = 0; index < candidate.segments.length; index += 1) {
      const expected = candidate.segments[index];
      const actual = segments[index];
      if (expected.startsWith(':')) {
        try {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } catch {
          throw new HttpFailure(400, 'invalid_path_parameter');
        }
      } else if (expected !== actual) {
        matched = false;
        break;
      }
    }
    if (matched) return {
      route: candidate.route,
      params: Object.freeze(params),
      runtimeProtocol: false,
    };
  }
  return undefined;
}
function requestIdempotencyKey(request, mode) {
  const value = request.headers.get('idempotency-key')?.trim();
  if (value && value.length > 256) throw new HttpFailure(400, 'idempotency_key_required');
  if (!value) {
    if (mode === 'optional') return 'request:' + randomUUID();
    throw new HttpFailure(400, 'idempotency_key_required');
  }
  return value;
}
${applicationHttpBodyReaderSource()}

async function admitApplicationIdentity(request) {
  let admission;
  try {
    admission = await authenticate(request);
  } catch (error) {
    const rejection = applicationAdmissionHttpRejection(error);
    if (rejection) throw new HttpFailure(rejection.status, rejection.error);
    throw error;
  }
  if (admission?.kind === 'provider-identity-evidence') {
    const admittedContextDigest = applicationAdmittedContextDigest({
      values: admission.trustedContext,
      digestSecret: contextSecret,
    });
    return admitApplicationProviderIdentityEvidence(
      admission,
      operationAuthority,
      admittedContextDigest,
      // The selected provider verified its transport resource. This owning
      // runtime binds those facts to the exact compiled application audience,
      // as query gateways bind them to their compiled gateway identity.
      { audience: [contract.application] },
    );
  }
  if (!admission?.principal || !admission?.trustedContext) return admission;
  const principal = admission.principal;
  return Object.freeze({
    ...admission,
    principal: await operationAuthority.admitPrincipal({
      id: principal.id,
      identity: principal.identity,
      kind: principal.kind,
      authenticationMethod: principal.authenticationMethod,
      audience: principal.audience,
      ...(principal.expiresAt ? { expiresAt: principal.expiresAt } : {}),
      ...(principal.sessionId ? { sessionId: principal.sessionId } : {}),
      ...(principal.clientId ? { clientId: principal.clientId } : {}),
      ...(principal.flowId ? { flowId: principal.flowId } : {}),
      ...(principal.roles ? { roles: principal.roles } : {}),
      ...(principal.attributes ? { attributes: principal.attributes } : {}),
    }, principal.trustedContextDigest),
  });
}
/** A verification answer, written exactly as the framework normalized it. */
class WebhookVerificationResponse {
  constructor(response) { this.response = response; }
}
function parseJson(body) {
  try {
    return body.byteLength === 0
      ? {}
      : JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new HttpFailure(400, 'invalid_json');
  }
}
async function invokeRoute(route, params, request, url, runtimeProtocol, responseHeaders) {${members.size ? `
  // A Local member route holds its handler factory's generation until the request settles.
  if (route.memberSlot) return invokeApplicationMember(route.memberSlot, createHandler =>
    invokeRouteHandler(route, createHandler, params, request, url, runtimeProtocol, responseHeaders));
  return invokeRouteHandler(route, route.createHandler, params, request, url, runtimeProtocol, responseHeaders);
}
async function invokeRouteHandler(route, createHandler, params, request, url, runtimeProtocol, responseHeaders) {` : ''}
  const body = await readBody(request);
  if (route.createVerifier && (request.method === 'GET' || route.verificationStyle === 'body')) {
    // Ownership verification: not admitted work. The scheme computes the
    // answer; the framework sends it and never logs it.
    let answer;
    try {
      answer = await ${hasProviderOperations ? 'withApplicationProviderBindings(route.bindings, () => ' : ''}route.createVerifier(route.bindings)(Object.freeze({
        method: request.method,
        query: applicationWebhookVerificationQuery(url.searchParams),
        headers: Object.freeze(Object.fromEntries(request.headers)),
        body,
        signal: request.signal,
      }))${hasProviderOperations ? ')' : ''};
    } catch (error) {
      await observeHttpAdmission(route, 'rejected', undefined, error);
      const refusal = applicationWebhookRefusal(error);
      if (refusal) throw new HttpFailure(refusal.status, refusal.error);
      throw error;
    }
    if (answer !== undefined) return new WebhookVerificationResponse(applicationWebhookVerificationResponse(answer));
    if (request.method === 'GET') throw new HttpFailure(400, 'webhook_verification_invalid');
  }
  let webhookEvent;
  if (route.createAuthenticator) {
    try {
      const verified = await ${hasProviderOperations ? 'withApplicationProviderBindings(route.bindings, () => ' : ''}route.createAuthenticator(route.bindings)(Object.freeze({
        body,
        headers: Object.freeze(Object.fromEntries(request.headers)),
        signal: request.signal,
      }))${hasProviderOperations ? ')' : ''};
      webhookEvent = validate(route.inputSchema, verified, route.id + '.input');
      if (route.trustPrincipalScope && (typeof webhookEvent.principalScope !== 'string'
        || !webhookEvent.principalScope.trim() || webhookEvent.principalScope.length > 256)) {
        throw new HttpFailure(400, 'invalid_webhook_principal_scope');
      }
    } catch (error) {
      await observeHttpAdmission(route, 'rejected', undefined, error);
      // Coded refusals (authentication, unsupported event, invalid payload,
      // not configured, upstream unavailable) have framework-owned statuses.
      const refusal = applicationWebhookRefusal(error);
      if (refusal) throw new HttpFailure(refusal.status, refusal.error);
      throw error;
    }
  }
  const webhookContext = webhookEvent
    ? Object.freeze({
        providerEventId: String(webhookEvent.id),
        ...(route.trustPrincipalScope ? { principalScope: webhookEvent.principalScope } : {}),
      })
    : undefined;
  const trustedContextDigest = webhookContext
    ? createHash('sha256')
        .update(canonicalJsonV1String({
          application: contract.application,
          route: route.id,
          ...webhookContext,
        }))
        .digest('hex')
    : undefined;
  const admission = webhookContext
    ? {
        principal: await operationAuthority.admitPrincipal({
          id: 'provider-webhook:' + contract.serverId + ':' + route.id,
          kind: 'service',
          roles: ['archimancy-provider-webhook'],
          authenticationMethod: 'provider-signed-webhook',
          audience: [contract.application],
          attributes: webhookContext,
        }, trustedContextDigest),
        trustedContext: webhookContext,
      }
    : await admitApplicationIdentity(request);
  if (admission === undefined) {
    throw new HttpFailure(401, 'authentication_failed');
  }
  if (!admission?.principal || !admission?.trustedContext) {
    throw new Error('Identity provider returned an invalid admission.');
  }
  const principal = Object.freeze({
    ...admission.principal,
    // Identity providers authenticate the subject and trusted context. The
    // framework, not application input or provider configuration, binds that
    // admitted principal to the exact compiled operation catalog.
    catalogRevision: contract.operationCatalog.revision,
  });
  enforceMutationRateLimit(route, principal);
  const requestBody = webhookEvent ?? parseJson(body);
  if (
    runtimeProtocol
    && (
      !requestBody
      || typeof requestBody !== 'object'
      || Array.isArray(requestBody)
      || !Object.hasOwn(requestBody, 'input')
    )
  ) {
    throw new HttpFailure(400, 'invalid_runtime_envelope');
  }
  const input = validate(
    route.inputSchema,
    runtimeProtocol ? requestBody.input : requestBody,
    route.id + '.input',
  );
  const requestValue = Object.freeze({
    input,
    params,
    query: Object.freeze(Object.fromEntries(url.searchParams)),
  });
  const nativeSubmittedInput = route.transaction && route.transaction.mode !== 'read'
    ? canonicalJsonV1Value(requestValue)
    : undefined;
  const idempotencyKey = webhookEvent
    ? 'provider-event:' + String(webhookEvent.id)
    : requestIdempotencyKey(request, route.idempotency);
  const invocationId = httpInvocationIdentity(route.id, principal, idempotencyKey);
  const baseAdmission = validateApplicationAdmissionContextV1WithoutReceipt(
    withApplicationAdmissionExecutionV1(
      createApplicationAdmissionContextV1({
        admission: {
          principal,
          trustedContext: admission.trustedContext,
        },
        operation: {
          id: route.operation.id,
          transport: webhookEvent ? 'webhook' : 'http',
        },
        correlationId: invocationId,
      }),
      webhookEvent
        ? {
            causationId: String(webhookEvent.id),
            delivery: {
              id: String(webhookEvent.id),
              source: 'webhook:' + contract.serverId + ':' + route.id,
            },
          }
        : {},
    ),
  );
  if (webhookEvent) {
    await observeHttpAdmission(route, 'admitted', baseAdmission);
  }
  const requestOrigin = normalizedRequestOrigin(request);
  const authorizationContext = Object.freeze({
    admission: applicationAdmissionInvocationView(baseAdmission),
    principal,
    trustedContext: Object.freeze({ ...admission.trustedContext }),
    idempotencyKey,
    ...(requestOrigin ? { requestOrigin } : {}),
    signal: request.signal,
  });
  // Independent receipt lookup is the canonical-assigned native mutation
  // path. Public/application-policy routes retain their original current-write
  // admission; classification alone cannot manufacture reader authority.
  let nativeLookup = route.transaction && route.transaction.mode !== 'read'
    && !['public', 'application-policy'].includes(route.operation.authority.classification);
  let nativeWriteAuthorized = false;
  let applicationPolicyAllowed = nativeLookup ? undefined : route.authorize
    ? await route.authorize(requestValue, authorizationContext)
    : true;
  const inputDigest = 'sha256:' + createHash('sha256')
    .update(canonicalJsonV1String(input))
    .digest('hex');
  const authorizeRoute = authorizationUse => operationAuthority.authorize({
    ...(authorizationUse ? { authorizationUse } : {}),
    principal,
    operationId: route.operation.id,
    target: {
      kind: 'target',
      model: contract.serverName,
      identity: { key: route.id },
    },
    audience: contract.application,
    transport: 'http',
    inputDigest,
    trustedContextDigest: principal.trustedContextDigest,
    idempotencyKey,
    applicationPolicyAllowed: applicationPolicyAllowed === true,
  });
  let routeReceipt = await authorizeRoute(nativeLookup ? 'result-read' : undefined);
  if (nativeLookup && !routeReceipt.allowed) {
    // Reader eligibility is optional. Preserve the existing ordinary writer
    // route without consulting whether a retained operation exists.
    nativeLookup = false;
    applicationPolicyAllowed = route.authorize
      ? await route.authorize(requestValue, authorizationContext) : true;
    routeReceipt = await authorizeRoute(undefined);
  }
  if (!routeReceipt.allowed) rejectHttpRouteAuthorization(route, routeReceipt.code, applicationPolicyAllowed === true);
  const authorizeNativeWrite = async ({ transaction }) => {
    const applicationPolicyAllowed = route.authorize ? await withApplicationNativeModelReadOnlyPolicy(async () =>
      withApplicationNativeModelReadClients(await applicationPostgresModelReadClients(transaction, route.transaction.models, {
        values: applicationRequestContextValues(principal, principal.authorityRevision, admission.trustedContext),
        digest: principal.trustedContextDigest,
      }), () => route.authorize(requestValue, authorizationContext))) : true;
    const writer = await operationAuthority.authorize({ principal, operationId: route.operation.id,
      target: { kind: 'target', model: contract.serverName, identity: { key: route.id } },
      audience: contract.application, transport: 'http', inputDigest,
      trustedContextDigest: principal.trustedContextDigest, idempotencyKey,
      applicationPolicyAllowed: applicationPolicyAllowed === true,
    }, transaction);
    if (!writer.allowed) rejectHttpRouteAuthorization(route, writer.code, applicationPolicyAllowed === true);
    routeReceipt = writer;
    nativeWriteAuthorized = true;
    return writer.receipt;
  };
  const assertLookupEffectAllowed = effect => {
    if (nativeLookup && !nativeWriteAuthorized) assertCommandEffectAllowed(effect);
  };
${hasWorkflows ? `  // The request's own workflow scope. Its admission is a fresh view on every
  // read (it carries the current route receipt), so identity is this token.
  const workflowRequestScope = Object.freeze({});
` : ''}  const context = Object.freeze({
    ...authorizationContext,
    ...(route.responseHeaders.length > 0 ? { response: Object.freeze({
      setHeader(name, value) {
        // Only the route's declared names; the success response sends them.
        if (!route.responseHeaders.includes(name)) throw new Error('HTTP route ' + route.id + ' set an undeclared response header.');
        if (!isApplicationWebhookResponseHeaderValue(value)) throw new Error('HTTP route ' + route.id + ' set an invalid response header value.');
        responseHeaders.set(name, value);
      },
    }) } : {}),
    readOriginalWorkflowResult(workflow, input, origin) {
      assertLookupEffectAllowed('workflow.result');
      ${hasWorkflows ? `const current = directWorkflowScope.getStore();
      if (current?.request !== workflowRequestScope) throw new Error('Workflow result read escaped its authenticated HTTP scope.');
      return lookupOriginalHttpWorkflow(current, route.workflowOrigins, workflow, input, origin, true);` : `throw new HttpFailure(400, 'workflow_lookup_not_declared');`}
    },
    lookupWorkflowStart(workflow, input, origin) {
      assertLookupEffectAllowed('workflow.lookup');
      ${hasWorkflows ? `const current = directWorkflowScope.getStore();
      if (current?.request !== workflowRequestScope) throw new Error('Workflow lookup escaped its authenticated HTTP scope.');
      return lookupOriginalHttpWorkflow(current, route.workflowOrigins, workflow, input, origin);` : `throw new HttpFailure(400, 'workflow_lookup_not_declared');`}
    },
    recoverOriginalWorkflow(workflow, input, origin, recovery) {
      assertLookupEffectAllowed('workflow.recovery');
      ${hasWorkflows ? `const current = directWorkflowScope.getStore();
      if (current?.request !== workflowRequestScope) throw new Error('Workflow recovery escaped its authenticated HTTP scope.');
      return recoverOriginalHttpWorkflow(current, route.workflowOrigins, workflow, input, origin, recovery);` : `throw new HttpFailure(400, 'workflow_recovery_not_declared');`}
    },
    get admission() { return applicationAdmissionInvocationView(
      validateApplicationAdmissionContextV1({
        ...baseAdmission,
        authorizationReceipt: routeReceipt.receipt,
      }),
    ); },
  });
  const operationBindings = commandRuntime
    ? commandRuntime.bind(
        route.operationAliases,
        { ...principal, trustedContext: admission.trustedContext },
        {
          invocationId,
          idempotencyKey,
          // A caller's key names one request; a provider event id names its event, whatever the delivery carries.
          ...(webhookEvent ? {} : { requestDigest: 'sha256:' + createHash('sha256')
            .update(canonicalJsonV1String({ method: route.method, route: route.id, request: requestValue }))
            .digest('hex') }),
          correlationId: invocationId,
          signal: request.signal,
          trustedContext: {
            values: admission.trustedContext,
            digest: principal.trustedContextDigest,
          },
        },
      )
    : {};
  const handler = ${members.size ? 'createHandler' : 'route.createHandler'}(route.bindings);
  const operationOccurrences = new Map();
  const nextOperationIdempotencyKey = (operationId) => {
    const occurrence = (operationOccurrences.get(operationId) ?? 0) + 1;
    operationOccurrences.set(operationId, occurrence);
    return occurrence === 1
      ? idempotencyKey + ':' + operationId
      : idempotencyKey + ':' + operationId + ':' + occurrence;
  };
  const execute = {
    get admission() { return context.admission; },
    snapshotQuery(operation, queryInput) {
      assertLookupEffectAllowed('query.snapshot');
      if (!route.queryRuntime) {
        throw new Error(
          'HTTP route attempted undeclared query ' + operation.id + ' (route=' + route.method + ' ' + route.path + ', id=' + route.id + '). Invariant: HTTP route callbacks may only snapshot queries statically proved in the route closure. Fix: reference the query handle directly inside the route callback or a statically imported local helper so the compiler binds "' + operation.id + '" for route "' + route.id + '".',
        );
      }
      return route.queryRuntime.snapshot(operation.id, queryInput, {
        ...baseAdmission, authorizationReceipt: routeReceipt.receipt,
      }, request.signal);
    },
    executeWithOptions(operation, operationInput, options) {
      const invoke = operationBindings[operation.id];
      if (!invoke) {
        const declared = Object.keys(operationBindings).join(', ') || '<none>';
        throw new Error(
          'HTTP route attempted undeclared operation ' + operation.id + ' (route=' + route.method + ' ' + route.path + ', id=' + route.id + ', declared=[' + declared + ']). Invariant: HTTP route callbacks may only invoke operations statically proved in the route closure. Fix: call the model/command handle directly inside the route callback (or a statically imported local helper) so the compiler binds "' + operation.id + '" for route "' + route.id + '".',
        );
      }
      // This route retains its admitted request idempotency identity. Metadata
      // cannot replace it; the model precondition uses the existing envelope.
      if (options.idempotencyKey !== undefined) throw new Error('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
      const operationIdempotencyKey = nextOperationIdempotencyKey(operation.id);
      return ${observability
        ? `runApplicationTelemetryBoundary({
        kind: 'operation',
        identity: operation.id,
        definition: operation.id,
        relationship: 'synchronous',
      }, () => invoke(operationInput, { ...options, idempotencyKey: operationIdempotencyKey }))`
        : `invoke(operationInput, { ...options, idempotencyKey: operationIdempotencyKey })`};
    },
    execute(operation, operationInput) {
      assertLookupEffectAllowed('operation.invoke');
      const invoke = operationBindings[operation.id];
      if (!invoke) {
        const declared = Object.keys(operationBindings).join(', ') || '<none>';
        throw new Error(
          'HTTP route attempted undeclared operation ' + operation.id + ' (route=' + route.method + ' ' + route.path + ', id=' + route.id + ', declared=[' + declared + ']). Invariant: HTTP route callbacks may only invoke operations statically proved in the route closure. Fix: call the model/command handle directly inside the route callback (or a statically imported local helper) so the compiler binds "' + operation.id + '" for route "' + route.id + '".',
        );
      }
      const operationIdempotencyKey = nextOperationIdempotencyKey(operation.id);
      return ${observability
        ? `runApplicationTelemetryBoundary({
        kind: 'operation',
        identity: operation.id,
        definition: operation.id,
        relationship: 'synchronous',
      }, () => invoke(operationInput, { idempotencyKey: operationIdempotencyKey }))`
        : `invoke(operationInput, { idempotencyKey: operationIdempotencyKey })`};
    },
  };
  const invoke = () => directOperationScope.run(
    execute,
    () => ${hasProviderOperations ? 'withApplicationProviderBindings(route.bindings, () => ' : ''}${hasWorkflows ? `directWorkflowScope.run({
      request: workflowRequestScope,
      invocationId,
      admission: context.admission,
      signal: request.signal,
      occurrences: new Map(),
    }, () => handler(requestValue, context))` : 'handler(requestValue, context)'}${hasProviderOperations ? ')' : ''},
  );
  const invokeWithModelReads = route.transaction
    ? async () => withApplicationNativeModelReadClients(
        await applicationPostgresModelReadClients(
          sql,
          route.transaction.models,
          {
            values: applicationRequestContextValues(
              principal,
              principal.authorityRevision,
              admission.trustedContext,
            ),
            digest: principal.trustedContextDigest,
            changeScopes: applicationRelationalChangeScopes({
              values: applicationRequestContextValues(
                principal,
                principal.authorityRevision,
                admission.trustedContext,
              ),
              digestSecret: contextSecret,
            }),
          },
        ),
        invoke,
      )
    : invoke;
  const result = await runApplicationTelemetryBoundary({
    kind: webhookEvent ? 'event' : 'http',
    identity: route.id,
    execution: (webhookEvent ? 'event:' : 'http:') + invocationId,
    definition: route.operation.id,
    instance: invocationId,
    attempt: 1,
    invocation: 'live',
    relationship: 'synchronous',
  }, async () => route.transaction && route.transaction.mode !== 'read'
    ? withApplicationNativeModelTransactionRuntime(
        functionNativePostgresModelTransactionRuntime(() => ({
            ...route.transaction,
            databaseUrl: requiredEnv(route.transaction.model.connectionEnvName),
            delivery: {
              id: invocationId,
              idempotencyKey,
              input: nativeSubmittedInput,
              ...(nativeLookup ? {} : { authorizationReceipt: routeReceipt.receipt }),
              correlationId: invocationId,
              recordedAt: new Date().toISOString(),
              context: {
                values: applicationRequestContextValues(
                  principal,
                  principal.authorityRevision,
                  admission.trustedContext,
                ),
                digest: principal.trustedContextDigest,
                changeScopes: applicationRelationalChangeScopes({
                  values: applicationRequestContextValues(
                    principal,
                    principal.authorityRevision,
                    admission.trustedContext,
                  ),
                  digestSecret: contextSecret,
                }),
              },
            },
            ...(nativeLookup ? {
              resultReadAuthorizationReceipt: routeReceipt.receipt,
              authorizeNewWrite: authorizeNativeWrite,
            } : {}),
            ...(route.transaction.authorityTransactionScope ? {
              withinAuthorityTransaction: (transaction, work) => operationAuthority.withinTransaction(transaction, work),
            } : {}),
            revalidateAuthorization: (receipt, boundary, authorization) =>
              operationAuthority.revalidate(
                receipt,
                boundary,
                authorization.trustedContextDigest,
                authorization.transaction,
              ),
          })),
        () => nativeLookup
          ? withApplicationNativeResultLookup(() => nativeWriteAuthorized, invokeWithModelReads)
          : invokeWithModelReads(),
      )
    : invokeWithModelReads());
  return validate(route.outputSchema, result, route.id + '.output');
}

${applicationHttpOriginMetadataSource()}

// Route bindings can construct Job handles. Initialize their runtimes first;
// request admission remains resolved lazily inside the request scope.
const routes = [${routeDefinitions}];
const routeMatchers = routes.map(route => ({
  route,
  segments: route.path.split('/').filter(Boolean),
}));
let ready = false;
let initialized = false;
let stopping = false;
let initializationError;
let degradedWorkflowGateways = [];
let degradedDependencyError;
let startupDependency = 'operation-authority';
let startupTarget;
let workflowGatewayRecoveryTimer;
function boundedStartupCause(error) {
  const cause = error && typeof error === 'object' ? error.cause : undefined;
  if (cause === undefined || cause === null) return undefined;
  const text = value => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 200) : undefined;
  const record = typeof cause === 'object' ? cause : { message: String(cause) };
  const summary = {};
  for (const key of ['name', 'code', 'errno', 'syscall', 'hostname', 'address', 'port', 'message']) {
    const value = text(record[key]);
    if (value !== undefined) summary[key] = value;
  }
  return summary;
}
const httpShutdownController = new AbortController();
const httpSockets = new Set();
let shutdownPromise;
const server = createServer(async (nodeRequest, nodeResponse) => {
  const url = new URL(nodeRequest.url ?? '/', 'http://' + (nodeRequest.headers.host ?? 'localhost'));
  ${generatedHealthProbeBranchSource({
    requestVar: 'nodeRequest',
    responseVar: 'nodeResponse',
    pathExpression: 'url.pathname',
    livePath: '/healthz',
    readyPath: '/readyz',
    methodFilter: 'GET',
    liveExpression: contract.executionTarget === 'local' ? '!stopping' : 'true',
    readyExpression: '!stopping && ready',
    bodyExpression: '{ live: true, ready, degraded: degradedWorkflowGateways.length > 0, stopping, startupDependency, operationAuthorityPhase: operationAuthority.preparationPhase, operationAuthorityWaitPoint: operationAuthority.preparationWaitPoint?.point, operationAuthorityWaitSinceUnixMs: operationAuthority.preparationWaitPoint?.sinceUnixMs, ...(degradedWorkflowGateways.length > 0 ? { degradedWorkflowGateways, degradedDependencyError } : {}), ...(initializationError ? { initializationError } : {}) }',
    ...(contract.executionTarget === 'local'
      ? {
          preamble: `const listenerCheck = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
  if (url.pathname === '/readyz' && listenerCheck && nodeRequest.headers['x-archimancy-local-listener-check'] === listenerCheck) {
    nodeResponse.setHeader('x-archimancy-local-listener-check', listenerCheck);
  }`,
        }
      : {}),
  })}
  if (!initialized) {
    nodeResponse.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' });
    nodeResponse.end(JSON.stringify({ error: 'typed_http_dependencies_unavailable' }));
    return;
  }
  if (stopping) {
    nodeResponse.setHeader('connection', 'close');
  }
  const match = matchRoute(nodeRequest.method ?? '', url.pathname, url.searchParams);
  if (!match) {
    nodeResponse.writeHead(404, { 'content-type': 'application/json' });
    nodeResponse.end(JSON.stringify({ error: 'not_found' }));
    return;
  }
  const requestController = new AbortController();
  const abortDisconnectedRequest = () => requestController.abort(new Error('HTTP request disconnected.'));
  nodeRequest.once('aborted', abortDisconnectedRequest);
  nodeResponse.once('close', abortDisconnectedRequest);
  try {
    const body = nodeRequest.method === 'GET' || nodeRequest.method === 'HEAD' ? undefined : nodeRequest;
    const request = new Request(url, {
      signal: AbortSignal.any([requestController.signal, httpShutdownController.signal]),
      method: nodeRequest.method,
      headers: nodeRequest.headers,
      ...(body ? { body, duplex: 'half' } : {}),
    });
    const responseHeaders = new Map();
    // Carry routeId and request.signal for read-only admission/authorize cancellation
    // without wrapping invokeRoute itself, so client disconnects never cancel mutation
    // writes, outbox inserts, reservation releases, or outcome recording.
    const result = await httpAuthPhaseScope.run(
      { routeId: match.route.id, signal: request.signal },
      () => invokeRoute(
        match.route,
        match.params,
        request,
        url,
        match.runtimeProtocol,
        responseHeaders,
      ),
    );
    if (result instanceof WebhookVerificationResponse) {
      nodeResponse.writeHead(result.response.status, result.response.headers);
      nodeResponse.end(result.response.body);
      return;
    }
    nodeResponse.writeHead(200, { ...Object.fromEntries(responseHeaders), 'content-type': 'application/json' });
    nodeResponse.end(JSON.stringify(match.runtimeProtocol
      ? {
          protocol: 'archimancy.runtime/v1alpha1',
          operation: match.route.operation.id,
          result,
        }
      : result));
  } catch (error) {
    const admissionConflict = ${hasOperations ? 'error instanceof ApplicationCommandAdmissionConflictError' : 'false'};
    const targetConflict = ${hasOperations ? "error instanceof ApplicationTaskOperationRejectedError && error.rejection.name === 'targetExists'" : 'false'};
    const queryRejected = ${hasQueries ? 'error instanceof ApplicationHttpQueryRejectedError' : 'false'};
    const jobRejected = ${hasJobs ? 'error instanceof ApplicationJobControllerRequestError' : 'false'};
    const signalRejected = ${hasSignals ? 'error instanceof ApplicationHttpSignalRejectedError' : 'false'};
    const admissionRejection = applicationAdmissionHttpRejection(error);
    const authenticationRejected = admissionRejection?.error === 'authentication_failed';
    const commandFailure = ${hasOperations ? 'isApplicationTaskOperationFailedError(error) ? error.failure : undefined' : 'undefined'};
    const operationAuthorizationRejected = admissionRejection?.error === 'forbidden' || commandFailure === 'authorization_denied' || ${hasOperations ? "(isApplicationTaskOperationAuthorityError(error) && error.code.startsWith('AUTHORIZATION_'))" : 'false'};
    const declared = applicationRequestErrorResponse(error);
    const databaseRefusal = ${hasOperations ? "isApplicationTaskOperationFailedError(error) && error.failure === 'database_refused' ? error.refusal : undefined" : 'undefined'};
    // A feed source adapter broke a shape rule: the refusal names the feed, the action and the rule, no data.
    const feedRefusal = ${hasFeeds ? 'applicationFeedShapeRefusal(error)' : 'undefined'};
    // An engine-backed capability (actors, workflows, schedules, events) this route needs is not attached or not
    // answering: a typed retryable 503, never a 500 and never a process exit.
    const capabilityUnavailable = applicationCapabilityUnavailable(error);
    const status = capabilityUnavailable ? 503 : authenticationRejected ? 401 : operationAuthorizationRejected ? 403 : declared ? declared.status : jobRejected ? error.httpStatus : signalRejected ? error.status : queryRejected ? error.status : error instanceof HttpFailure ? error.status : admissionConflict || targetConflict ? 409 : databaseRefusal ? (databaseRefusal.reason === 'permission_denied' ? 500 : 409) : feedRefusal ? 502 : 500;
    const code = capabilityUnavailable ? 'capability_unavailable' : authenticationRejected ? 'authentication_failed' : operationAuthorizationRejected ? 'authorization_denied' : declared ? declared.code : jobRejected ? error.code : signalRejected ? error.code : queryRejected ? 'query_rejected' : error instanceof HttpFailure ? error.code : admissionConflict ? 'idempotency_conflict' : targetConflict ? 'target_conflict' : commandFailure === 'processing_failed' ? 'processing_failed' : commandFailure === 'event_log_refused' ? 'event_log_refused' : databaseRefusal ? 'database_refused' : feedRefusal ? 'feed_refused' : 'request_failed';
    if (status >= 500) console.error(JSON.stringify({
      event: 'archimancy-http-route-failure', server: contract.serverId, route: match.route.id,
      error: match.route.createAuthenticator ? code : error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.name ? { errorName: error.name } : {}),
    }));
    await observeWebhookFailure(match.route, status);
    // A reused key is named back to its caller, who sent it.
    const reusedIdempotencyKey = ${hasOperations ? 'error instanceof ApplicationIdempotencyKeyReuseError ? error.idempotencyKey : undefined' : 'undefined'};
    if (!nodeResponse.destroyed) {
      nodeResponse.writeHead(status, capabilityUnavailable
        ? { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': String(capabilityUnavailable.retryAfterSeconds) }
        : { 'content-type': 'application/json' });
      nodeResponse.end(JSON.stringify(capabilityUnavailable ? { error: code, capability: capabilityUnavailable.capability, retryable: true }
        : databaseRefusal ? { error: code, refusal: databaseRefusal } : feedRefusal ? { error: code, refusal: feedRefusal }
        : reusedIdempotencyKey !== undefined ? { error: code, idempotencyKey: reusedIdempotencyKey, message: 'This idempotency key was already used for a different request.' }
        : { error: code }));
    }
  } finally {
    nodeRequest.off('aborted', abortDisconnectedRequest);
    nodeResponse.off('close', abortDisconnectedRequest);
  }
});
server.on('connection', socket => {
  httpSockets.add(socket);
  socket.once('close', () => httpSockets.delete(socket));
});
async function initialize() {
  let delayMs = 1_000;
  ${hasWorkflows
    ? `const probeWorkflowGateways = async () => {
    const outcomes = await Promise.allSettled(workflowGateways.map(endpoint =>
      workflowGatewayRequest(endpoint, '/readyz', { timeoutMs: 2_000 }).catch(failure => {
        const target = String(endpoint).replace(/^[a-z]+:\\/\\//u, '').replace(/[?#].*$/u, '').slice(0, 200) + '/readyz';
        const cause = typeof boundedStartupCause === 'function' ? boundedStartupCause(failure) : undefined;
        const message = failure && typeof failure === 'object' && typeof failure.message === 'string' ? failure.message : String(failure);
        throw { target, error: message.slice(0, 500), ...(cause ? { cause } : {}) };
      })
    ));
    const failures = [];
    for (const outcome of outcomes) {
      if (outcome.status !== 'rejected') continue;
      const reason = outcome.reason;
      if (reason && typeof reason === 'object' && typeof reason.target === 'string') {
        failures.push({ target: reason.target, error: reason.error, ...(reason.cause ? { cause: reason.cause } : {}) });
      } else {
        const message = reason instanceof Error ? reason.message : String(reason);
        failures.push({ target: 'workflow-gateway/readyz', error: message.slice(0, 500) });
      }
    }
    return { failures };
  };`
    : ''}
  while (!stopping && !ready) {
    try {
      startupDependency = 'operation-authority';
      await operationAuthority.prepare();
      ${hasWorkflows
        ? `startupDependency = 'workflow-gateways';
      const workflowProbe = await probeWorkflowGateways();
      degradedWorkflowGateways = workflowProbe.failures;
      if (degradedWorkflowGateways.length > 0) {
        degradedDependencyError = 'workflow-gateways degraded: ' + degradedWorkflowGateways.map(entry => entry.target).join(', ');
        console.warn(JSON.stringify({ event: 'archimancy-http-workflow-gateways-degraded', ...(typeof contract !== 'undefined' ? { server: contract.serverId } : {}), degradedWorkflowGateways }));
      } else {
        degradedDependencyError = undefined;
      }`
        : ''}
      ${hasJobs
        ? "{ startupDependency = 'job-controller'; startupTarget = String(jobControllerEndpoint).replace(/^[a-z]+:\\/\\//u, '').replace(/[?#].*$/u, '').slice(0, 200) + '/readyz'; const response = await fetch(new URL('/readyz', jobControllerEndpoint), { signal: AbortSignal.timeout(5_000) }); if (!response.ok) throw new Error('Job controller readiness failed with HTTP ' + response.status + '.'); }"
        : ''}
      initializationError = undefined;
      startupDependency = 'ready';
      initialized = true;
      ready = true;
      ${hasWorkflows
        ? `if (degradedWorkflowGateways.length > 0 && !stopping && typeof setInterval === 'function') {
        workflowGatewayRecoveryTimer = setInterval(() => {
          if (stopping) return;
          void probeWorkflowGateways().then(recovery => {
            degradedWorkflowGateways = recovery.failures;
            if (degradedWorkflowGateways.length === 0) {
              degradedDependencyError = undefined;
              if (workflowGatewayRecoveryTimer) { clearInterval(workflowGatewayRecoveryTimer); workflowGatewayRecoveryTimer = undefined; }
            } else {
              degradedDependencyError = 'workflow-gateways degraded: ' + degradedWorkflowGateways.map(entry => entry.target).join(', ');
            }
          }).catch(() => undefined);
        }, 15_000);
        if (typeof workflowGatewayRecoveryTimer?.unref === 'function') workflowGatewayRecoveryTimer.unref();
      }`
        : ''}
    } catch (error) {
      initializationError = error instanceof Error ? error.message : String(error);
      const startupCause = typeof boundedStartupCause === 'function' ? boundedStartupCause(error) : undefined;
      console.error(JSON.stringify({ event: 'archimancy-http-startup-failure', dependency: startupDependency, ...(startupTarget ? { target: startupTarget } : {}), error: initializationError.slice(0, 500), ...(startupCause ? { cause: startupCause } : {}), retryDelayMs: delayMs }));
      await new Promise(resolveRetry => setTimeout(resolveRetry, delayMs));
      delayMs = Math.min(60_000, delayMs * 2);
    }
  }
}
${generatedListenHttpServerSource({
  portExpression: 'Number(process.env.ARCHIMANCY_HTTP_PORT ?? contract.containerPort)',
  hostExpression: contract.executionTarget === 'local' ? "process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK ? '127.0.0.1' : '0.0.0.0'" : "'0.0.0.0'",
  validatedPort: {
    variableName: 'listenPort',
    errorMessage: 'ARCHIMANCY_HTTP_PORT must be an integer from 1 through 65535.',
  },
})}
void initialize();
function closeHttpIngress() {
  return new Promise((resolveClose, reject) => {
    const drainTimer = setTimeout(() => {
      httpShutdownController.abort(new Error('HTTP graceful request drain expired.'));
      for (const socket of httpSockets) socket.destroy();
      server.closeAllConnections();
    }, ${contract.executionTarget === 'local' ? '1_500' : '15_000'});
    server.close(cause => {
      clearTimeout(drainTimer);
      if (cause) reject(cause); else resolveClose();
    });
    server.closeIdleConnections();
  });
}
function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  stopping = true;
  ready = false;
  if (workflowGatewayRecoveryTimer) {
    clearInterval(workflowGatewayRecoveryTimer);
    workflowGatewayRecoveryTimer = undefined;
  }
  shutdownPromise = (async () => {
    // Remain inside the local process-group fence locally, or inside terminationGracePeriodSeconds on Kubernetes.
    const exitTimer = setTimeout(() => {
      httpShutdownController.abort(new Error('HTTP transport shutdown expired.'));
      for (const socket of httpSockets) socket.destroy();
      console.error(JSON.stringify({ event: 'archimancy-http-shutdown-timeout', server: contract.serverId }));
      process.exit(1);
    }, ${contract.executionTarget === 'local' ? '4_000' : '22_000'});
    try {
      const ingress = await Promise.allSettled([closeHttpIngress()]);
      httpShutdownController.abort(new Error('HTTP server stopped.'));
      ${contract.privateProviderEffects ? 'if (typeof privateProviderFileWatches !== "undefined") for (const watch of privateProviderFileWatches.values()) clearInterval(watch);' : ''}
      const outcomes = await Promise.allSettled([
        Promise.resolve().then(() => commandRuntime?.close()),
        Promise.resolve().then(() => sql.end({ timeout: 2 })),
        ${contract.privateProviderEffects ? '...providerPrivateSqlClients.map(client => Promise.resolve().then(() => client.end({ timeout: 2 }))),' : ''}
        ${observability ? 'Promise.resolve().then(() => closeApplicationTelemetryRuntime()),' : ''}
      ]);
      const failed = ingress.some(outcome => outcome.status === 'rejected') || outcomes.some(outcome => outcome.status === 'rejected');
      if (failed) console.error(JSON.stringify({ event: 'archimancy-http-shutdown-failed', server: contract.serverId }));
      // The generated child owns all remaining process-scoped transports. The
      // API still proves and joins retirement of its entire process group.
      process.exit(failed ? 1 : 0);
    } catch {
      console.error(JSON.stringify({ event: 'archimancy-http-shutdown-failed', server: contract.serverId }));
      process.exit(1);
    } finally {
      clearTimeout(exitTimer);
    }
  })();
  return shutdownPromise;
}
${generatedSignalHandlersSource('shutdown')}
`);
}

function applicationHttpRouteBindingsSource(
  contract: Pick<HttpServerCompilerContract, 'graph' | 'privateProviderEffects'>,
  route: HttpRouteCompilerContract,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const { graph } = contract;
  const entries: { readonly path: string; readonly value: string; readonly target: string }[] = [];
  for (const binding of route.operationBindings) {
    entries.push({
      path: binding.identifier,
      value: `operationHandle(${JSON.stringify(binding.operationId)})`,
      target: binding.operationId,
    });
  }
  for (const binding of route.queryBindings) {
    const id = binding.query.publicId ?? `${binding.query.name}.${binding.query.version}`;
    entries.push({
      path: binding.identifier,
      value: `createApplicationQueryOperation(${JSON.stringify({
        apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation',
        id, model: 'Application', name: binding.query.name, operation: 'query', transport: 'query',
      })})`,
      target: binding.query.id,
    });
  }
  for (const binding of route.workflowBindings) {
    const gateway = applicationHttpWorkflowGateway(
      graph,
      binding,
      applicationHttpServerNamespace(graph, route),
    );
    entries.push({
      path: binding.identifier,
      value: `workflowHandle(${JSON.stringify(binding.target.kind)}, ${JSON.stringify(`${binding.contract.name}.${binding.contract.version}`)}, ${JSON.stringify(binding.contract.version)}, ${emitJson(binding.contract.input.jsonSchema)}, ${emitJson(binding.contract.output.jsonSchema)}, ${emitJson(Object.fromEntries(binding.contract.signals.map((signal) => [signal.name, signal.schema.jsonSchema])))}, ${JSON.stringify(gateway.endpoint)})`,
      target: binding.target.id,
    });
  }
  for (const binding of route.feedBindings) {
    entries.push({
      path: binding.identifier,
      value: `feedHandle(${JSON.stringify(binding.feed.definition.id)}, ${JSON.stringify(binding.environmentName)})`,
      target: binding.feed.id,
    });
  }
  for (const binding of route.signalBindings) {
    entries.push({
      path: binding.identifier,
      value: `signalHandle(${JSON.stringify(binding.signal.id)})`,
      target: binding.gateway.id,
    });
  }
  for (const binding of route.jobBindings) {
    entries.push({
      path: binding.identifier,
      value: `jobHandle(${JSON.stringify(binding.target.name)}, ${emitJson({
        input: binding.contract.input.jsonSchema,
        output: binding.contract.output.jsonSchema,
        ...(binding.contract.progress
          ? { progress: binding.contract.progress.jsonSchema }
          : {}),
        ...(binding.contract.error
          ? { error: binding.contract.error.jsonSchema }
          : {}),
      })}, {})`,
      target: binding.target.id,
    });
  }
  for (const operation of httpProviderRuntimeOperations(route)) {
    entries.push({
      path: operation.binding.identifier,
      value: generatedApplicationProviderOperationValue(
        operation.binding,
        operation.variable,
      ),
      target: operation.binding.provider.nodeId,
    });
  }
  for (const binding of route.route.functionNative.providerBindings ?? []) {
    if (!binding.privateRuntime) continue;
    const value = privateProviderBindingSource(
      contract.privateProviderEffects
        ? { privateProviderEffects: contract.privateProviderEffects }
        : {},
      binding,
    );
    if (!value) {
      throw new Error(
        `Typed HTTP route ${route.route.id} private provider ${binding.identifier} has no selected runtime projection.`,
      );
    }
    entries.push({
      path: binding.identifier,
      value: binding.operation
        ? generatedApplicationProviderOperationValue(binding, value)
        : value,
      target: binding.provider.nodeId,
    });
  }
  for (const object of httpObjectStoreBindings(graph, route)) {
    entries.push({
      path: object.binding.identifier,
      value: `createApplicationObjectStoreRuntimeHandle(${JSON.stringify({
        name: object.store.name,
        objectMode: object.store.objectMode,
        maxObjectBytes: object.store.maxObjectBytes,
        contentTypes: object.store.contentTypes,
        browserAccess: object.store.browserAccess,
        deletion: object.store.deletion,
        ...(object.store.compression ? { compression: object.store.compression } : {}),
        ...(object.store.retention ? { retention: object.store.retention } : {}),
      })})`,
      target: object.store.id,
    });
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const binding of route.route.functionNative.transaction?.modelBindings ?? []) {
    const model = nodes.get(binding.model.nodeId);
    if (model?.kind !== 'model') {
      throw new Error(
        `HTTP route ${route.route.id} model binding ${binding.identifier} references missing ${binding.model.nodeId}.`,
      );
    }
    const segments = binding.identifier.split('.');
    const method = segments.at(-1);
    const isRuntimeMethod = isApplicationNativeModelMethod(method);
    entries.push({
      path: binding.identifier,
      value: isRuntimeMethod
        ? `modelHandle(${JSON.stringify(model.name)})[${JSON.stringify(method)}]`
        : `modelHandle(${JSON.stringify(model.name)})`,
      target: model.id,
    });
  }
  for (const binding of route.route.functionNative.transaction?.eventBindings ?? []) {
    const event = nodes.get(binding.event.nodeId);
    if (event?.kind !== 'event') {
      throw new Error(
        `HTTP route ${route.route.id} event binding ${binding.identifier} references missing ${binding.event.nodeId}.`,
      );
    }
    entries.push({
      path: binding.identifier,
      value: `createApplicationFunctionNativeEventHandle(${JSON.stringify(`${event.contract.name}.${event.contract.version}`)}, { payload: schema(${emitJson(event.contract.payload.jsonSchema)}, ${JSON.stringify(`${event.name}.payload`)}) })`,
      target: event.id,
    });
  }
  return nestedBindingsSource(entries, `HTTP route ${route.route.id}`);
}

function applicationHttpServerNamespace(
  graph: ApplicationGraph,
  route: HttpRouteCompilerContract,
): string {
  const server = graph.nodes.find(
    (node) => node.kind === 'server'
      && node.id === route.operation.placement.nodeId,
  );
  return server?.kind === 'server'
    ? applicationServerNamespace(graph, server)
    : graph.metadata.namespace ?? 'default';
}

function applicationHttpWorkflowGateway(
  graph: ApplicationGraph,
  binding: HttpWorkflowBinding,
  callerNamespace: string,
): { readonly endpoint: string } {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const handlers = graph.nodes.filter((node) =>
    (binding.target.kind === 'workflow'
      ? node.kind === 'workflowHandler'
        && node.workflow.nodeId === binding.target.id
      : node.kind === 'taskHandler'
        && node.task.nodeId === binding.target.id));
  const handlerIds = new Set(handlers.map((handler) => handler.id));
  const workers = graph.nodes.filter((node) =>
    node.kind === 'workflowWorker'
      && node.handlers.some((handler) => handlerIds.has(handler.nodeId)));
  if (workers.length !== 1) {
    throw new Error(
      `Generated typed HTTP workflow ${binding.target.id} must resolve to exactly one workflow worker; found ${workers.length}.`,
    );
  }
  const worker = workers[0];
  if (!worker || worker.kind !== 'workflowWorker') {
    throw new Error(
      `Generated typed HTTP workflow ${binding.target.id} has no workflow worker.`,
    );
  }
  const workerNamespace = workflowEngineWorkerNamespace(nodes.get(worker.workflowEngine.nodeId))
    ?? graph.metadata.namespace
    ?? callerNamespace;
  if (workerNamespace !== callerNamespace) {
    throw new Error(
      `Generated typed HTTP workflow ${binding.target.id} is in namespace ${workerNamespace}, but its HTTP caller is in ${callerNamespace}; private workflow gateways require a shared namespace.`,
    );
  }
  return {
    endpoint: applicationWorkflowGatewayEndpoint(worker),
  };
}

function applicationHttpRouteBindingRoots(
  route: HttpRouteCompilerContract,
): readonly string[] {
  return applicationHttpRouteBindingPaths(route).map(bindingRoot).filter(
    (identifier, index, identifiers) => identifiers.indexOf(identifier) === index,
  );
}

function applicationHttpRouteBindingPaths(
  route: HttpRouteCompilerContract,
): readonly string[] {
  return [
    ...route.queryBindings.map(binding => binding.identifier),
    ...route.operationBindings.map((binding) => binding.identifier),
    ...route.workflowBindings.map((binding) => binding.identifier),
    ...route.jobBindings.map((binding) => binding.identifier),
    ...route.feedBindings.map((binding) => binding.identifier),
    ...route.signalBindings.map((binding) => binding.identifier),
    ...(route.route.functionNative.providerBindings ?? [])
      .filter((binding) => Boolean(binding.operation) || Boolean(binding.privateRuntime) || binding.placement === 'objectStore')
      .map((binding) => binding.identifier),
    ...(route.route.functionNative.transaction?.modelBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...(route.route.functionNative.transaction?.eventBindings ?? []).map(
      (binding) => binding.identifier,
    ),
  ];
}

interface HttpProviderRuntimeOperation {
  readonly binding: ApplicationCallableProviderBinding;
  readonly runtime: ApplicationCallableProviderRuntimeOperation;
  readonly variable: string;
}

function httpObjectStoreBindings(
  graph: ApplicationGraph,
  route: HttpRouteCompilerContract,
): readonly HttpObjectStoreBinding[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return (route.route.functionNative.providerBindings ?? []).flatMap((binding) => {
    if (binding.placement !== 'objectStore') return [];
    if (binding.provider.interface !== 'ObjectStorage' || !binding.objectStore) {
      throw new Error(
        `Typed HTTP route ${route.route.id} object-store binding ${binding.identifier} has incomplete ObjectStorage provenance. Recompile the authored application graph.`,
      );
    }
    const store = nodes.get(binding.objectStore.nodeId);
    if (
      store?.kind !== 'objectStore'
      || store.provider.nodeId !== binding.provider.nodeId
    ) {
      throw new Error(
        `Typed HTTP route ${route.route.id} object-store binding ${binding.identifier} references missing or mismatched store ${binding.objectStore.nodeId}.`,
      );
    }
    return [{ binding, store }];
  });
}

function uniqueHttpObjectStoreBindings(
  contract: HttpServerCompilerContract,
): readonly HttpObjectStoreBinding[] {
  const bindings = new Map<string, HttpObjectStoreBinding>();
  for (const route of contract.routes) {
    for (const binding of httpObjectStoreBindings(contract.graph, route)) {
      const previous = bindings.get(binding.store.id);
      if (
        previous
        && previous.binding.provider.nodeId !== binding.binding.provider.nodeId
      ) {
        throw new Error(
          `Generated typed HTTP server ${contract.server.id} resolves conflicting providers for object store ${binding.store.id}.`,
        );
      }
      bindings.set(binding.store.id, previous ?? binding);
    }
  }
  return [...bindings.values()].sort((left, right) =>
    left.store.id.localeCompare(right.store.id));
}

function generatedHttpObjectStorageRuntime(
  bindings: readonly HttpObjectStoreBinding[],
): string {
  if (bindings.length === 0) return '';
  return `const applicationObjectStorageRuntimes = new Map([
${bindings.map(({ store }) => `  [${JSON.stringify(store.name)}, createS3ApplicationObjectStorageRuntime({
    store: ${JSON.stringify(store.name)},
    provider: {
      kind: 's3',
      bucket: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET'),
      region: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_REGION'),
      ...(process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX
        ? { prefix: process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX }
        : {}),
      ...(process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT
        ? { endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT }
        : {}),
      forcePathStyle:
        process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
    },${store.compression ? `\n    compression: ${JSON.stringify(store.compression)},` : ''}
  })]`).join(',\n')}
]);
installApplicationObjectStorageRuntimeResolver((identity) => {
  if (process.env.ARCHIMANCY_OBJECT_STORAGE_ENABLED === 'false') {
    throw new Error('Application object storage is disabled for this installation.');
  }
  return applicationObjectStorageRuntimes.get(identity.name);
});`;
}

function httpProviderRuntimeOperations(
  route: HttpRouteCompilerContract,
): readonly HttpProviderRuntimeOperation[] {
  return (route.route.functionNative.providerBindings ?? []).flatMap((binding) => {
    // A declared private operation is lowered to the selected constructor
    // closure below. It has no public static module export to hydrate.
    if (binding.privateRuntime) return [];
    if (!binding.operation) {
      if (
        (binding.placement === 'objectStore'
          && binding.provider.interface === 'ObjectStorage')
        || binding.placement === 'providerDependency'
      ) return [];
      throw new Error(
        `Typed HTTP route ${route.route.id} provider binding ${binding.identifier} has no callable operation metadata. Provider placement without an exact operation cannot hydrate a generated HTTP worker.`,
      );
    }
    const runtime = binding.operation.runtime;
    if (!runtime) {
      throw new Error(
        `Typed HTTP route ${route.route.id} provider binding ${binding.identifier} has no public static runtime operation. Define the operation in the provider runtime contract; generated HTTP workers never replay authoring-time provider selection.`,
      );
    }
    assertGeneratedWorkerProviderOperation(binding, `Typed HTTP route ${route.route.id}`);
    if (
      !/^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*|[a-z0-9][a-z0-9._/-]*)$/u.test(
        runtime.module,
      )
      || runtime.module.includes('..')
      || !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(runtime.export)
    ) {
      throw new Error(
        `Typed HTTP route ${route.route.id} provider binding ${binding.identifier} has an invalid public runtime export ${runtime.module}#${runtime.export}.`,
      );
    }
    const segments = binding.identifier.split('.');
    if (
      segments.length === 0
      || segments.some(
        (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment),
      )
    ) {
      throw new Error(
        `Typed HTTP route ${route.route.id} provider binding ${binding.identifier} is not a static JavaScript binding path.`,
      );
    }
    return [{
      binding,
      runtime,
      variable: `providerOperation_${createHash('sha256')
        .update(`${runtime.module}\0${runtime.export}`)
        .digest('hex')
        .slice(0, 12)}`,
    }];
  });
}

function uniqueHttpProviderRuntimeOperations(
  routes: readonly HttpRouteCompilerContract[],
): readonly HttpProviderRuntimeOperation[] {
  return routes.flatMap(httpProviderRuntimeOperations).filter(
    (operation, index, operations) =>
      operations.findIndex(
        (candidate) => candidate.variable === operation.variable,
      ) === index,
  );
}

function uniqueHttpEnvironment(
  entries: readonly Readonly<Record<string, unknown>>[],
): readonly Readonly<Record<string, unknown>>[] {
  return generatedContainerEnvironment('Generated typed HTTP workload', [['its runtime', entries]]);
}

function generatedHttpTransactionContract(
  contract: HttpServerCompilerContract,
  route: HttpRouteCompilerContract,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const graph = contract.graph;
  const transaction = route.route.functionNative.transaction;
  if (!transaction) return 'undefined';
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const primary = nodes.get(transaction.primaryModel.nodeId);
  if (primary?.kind !== 'model' || !primary.runtime) {
    throw new Error(
      `HTTP route ${route.route.id} primary transaction model has no PostgreSQL runtime.`,
    );
  }
  const models = transaction.models.map((reference) => {
    const model = nodes.get(reference.nodeId);
    if (model?.kind !== 'model' || !model.runtime) {
      throw new Error(
        `HTTP route ${route.route.id} transaction participant ${reference.nodeId} has no PostgreSQL runtime.`,
      );
    }
    return model.runtime;
  });
  const outbox = transaction.outbox.map((reference) => {
    const event = nodes.get(reference.nodeId);
    if (event?.kind !== 'event') {
      throw new Error(
        `HTTP route ${route.route.id} transaction outbox ${reference.nodeId} is not an event.`,
      );
    }
    return {
      kind: 'archimancyEvent',
      id: `${event.contract.name}.${event.contract.version}`,
      name: event.contract.name,
      version: event.contract.version,
      payload: {
        kind: 'jsonSchema',
        ref: {
          kind: 'jsonSchema',
          uri: `generated:${event.name}.payload`,
        },
        schema: event.contract.payload.jsonSchema,
      },
    };
  });
  const json = emitJson({
    mode: transaction.mode ?? 'write',
    authorityTransactionScope: (() => {
      const authority = applicationTransactionalAuthorityModel(graph);
      return authority !== undefined && applicationModelsShareAuthorityTransaction(graph, primary, authority);
    })(),
    bindingId: `${route.operation.placement.nodeId}:${route.route.id}`,
    model: primary.runtime,
    models,
    outbox,
    lifecycleEvents: nativeEditLifecycleEvents(nodes, primary, graph.edges),
    writeModels: nativeWriteModels(nodes, transaction, graph.edges),
  });
  const deletes = httpRouteDeletes(contract, route);
  return deletes.length > 0
    ? `Object.freeze({ ...${json}, deleteOperations: ${functionNativeDeleteOperationsSource(deletes, [{ variable: 'httpNativeDeleteOperations', list: httpServerDeletes(contract) }])} })`
    : json;
}

function generatedHttpResources(
  contract: HttpServerCompilerContract,
  image: string,
  digest: string,
): readonly GeneratedApplicationHttpResource[] {
  const name = kubernetesName(contract.server.name);
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'typed-http',
    'app.kubernetes.io/managed-by': 'archimancy',
  };
  const metadata = { name, namespace: contract.namespace, labels };
  const workflowVolumeMounts = contract.workflowEngine
    ? [{
        name: 'workflow-gateway-token',
        mountPath: '/var/run/secrets/archimancy/workflow-gateway',
        readOnly: true,
      }]
    : [];
  const workflowVolumes = contract.workflowEngine
    ? [{
        name: 'workflow-gateway-token',
        projected: {
          defaultMode: 0o444,
          sources: [{
            serviceAccountToken: {
              path: 'token',
              expirationSeconds: 3_600,
              audience: 'https://kubernetes.default.svc',
            },
          }],
        },
      }]
    : [];
  const privateProviderResources = workflowPrivateProviderResources({
    ...(contract.privateProviderEffects
      ? { privateProviderEffects: contract.privateProviderEffects }
      : {}),
    worker: { id: contract.server.id },
    namespace: contract.namespace,
    executionTarget: contract.executionTarget,
    ...(contract.privateConfiguration ? { privateConfiguration: contract.privateConfiguration } : {}),
  });
  const httpResources = generatedHttpWorkerResources(contract.server.deployment);
  const environment = uniqueHttpEnvironment([
    { name: 'NODE_ENV', value: 'production' },
    { name: 'ARCHIMANCY_APPLICATION_NAME', value: contract.graph.metadata.name },
    { name: 'ARCHIMANCY_NAMESPACE', value: contract.namespace },
    secretKeyRefEnv('ARCHIMANCY_HTTP_CONTEXT_SECRET', `${kubernetesName(contract.graph.metadata.name)}-context`, 'key', false),
    ...(contract.routes.some(route => route.queryBindings.length > 0 || route.feedBindings.length > 0 || route.signalBindings.length > 0)
      ? [secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${kubernetesName(contract.graph.metadata.name)}-internal-operation`, 'key', false)]
      : []),
    ...applicationHttpFeedEnvironment(contract),
    ...applicationHttpProfileEnvironment(
      contract.identityConfig,
      contract.providerProfileSelector,
      contract.privateProviderEffects?.providers.some(provider => provider.selectedBy === 'deployment.profile')
        ? selectedApplicationProfileAuthority(contract.graph)
        : undefined,
    ),
    ...privateProviderResources.environment,
    ...(contract.executionTarget === 'kubernetes' ? applicationIdentityEnvironment(contract.graph) : []),
    ...applicationHttpDatabaseEnvironment(contract),
    ...applicationHttpEventLogEnvironment(contract.eventLog),
    ...applicationHttpWorkflowEnvironment(contract),
    ...applicationHttpJobEnvironment(contract),
    ...applicationCallableProviderEnvironment(
      contract.callableProviders,
      { target: contract.executionTarget, namespace: contract.namespace },
    ),
    ...(uniqueHttpObjectStoreBindings(contract).length > 0
      || applicationHttpUsesObjectStorageLakehouse(contract.graph)
      ? applicationObjectStorageEnvironment(
          contract.graph,
          contract.namespace,
          `Generated typed HTTP server ${contract.server.id}`,
        )
      : []),
    ...applicationHttpIcebergEnvironment(contract.graph),
    ...applicationSatelliteHubDiscoveryEnvironment(contract.graph, contract.namespace),
  ]);
  return [
    { apiVersion: 'v1', kind: 'ServiceAccount', metadata },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata,
      spec: {
        selector: labels,
        trafficDistribution: 'PreferClose',
        ports: [{
          name: 'http',
          port: contract.servicePort,
          targetPort: 'http',
        }],
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        ...metadata,
        annotations: { 'archimancy.com/source-digest': digest },
      },
      spec: {
        replicas: contract.replicas,
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
        },
        selector: { matchLabels: labels },
        template: {
          metadata: {
            labels,
            annotations: { 'archimancy.com/source-digest': digest },
          },
          spec: {
            serviceAccountName: name,
            automountServiceAccountToken: false,
            terminationGracePeriodSeconds: generatedHttpTerminationGracePeriodSeconds,
            topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels),
            affinity: generatedPreferredHostnamePodAntiAffinity(labels),
            containers: [{
              name: 'http',
              image,
              imagePullPolicy: 'IfNotPresent',
              ports: [{ name: 'http', containerPort: contract.containerPort }],
              env: withNodeHeapCeiling(environment, httpResources),
              ...([...workflowVolumeMounts, ...privateProviderResources.mounts].length > 0
                ? { volumeMounts: [...workflowVolumeMounts, ...privateProviderResources.mounts] }
                : {}),
              lifecycle: generatedHttpPreStopLifecycle,
              readinessProbe: {
                httpGet: { path: '/readyz', port: 'http' },
                initialDelaySeconds: 1,
                periodSeconds: 3,
                timeoutSeconds: 2,
                failureThreshold: 10,
              },
              ...generatedLivenessWithStartupProbe({
                httpGet: { path: '/healthz', port: 'http' },
                initialDelaySeconds: 5,
                periodSeconds: 10,
                timeoutSeconds: 2,
                failureThreshold: 3,
              }),
              resources: httpResources,
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                runAsNonRoot: true,
                capabilities: { drop: ['ALL'] },
              },
            }],
            ...([...workflowVolumes, ...privateProviderResources.volumes].length > 0 ? { volumes: [...workflowVolumes, ...privateProviderResources.volumes] } : {}),
            securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
          },
        },
      },
    },
    ...(contract.replicas > 1 ? [
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata,
        spec: {
          maxUnavailable: 1,
          selector: { matchLabels: labels },
        },
      },
      {
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        metadata,
        spec: {
          scaleTargetRef: {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name,
          },
          minReplicas: contract.replicas,
          maxReplicas: Math.max(contract.replicas * 2, contract.replicas + 2),
          ...(contract.hpaBehavior ? { behavior: contract.hpaBehavior } : {}),
          metrics: [{
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: {
                type: 'Utilization',
                averageUtilization: 70,
              },
            },
          }],
        },
      },
    ] : []),
  ];
}

function applicationHttpWorkflowEnvironment(
  contract: HttpServerCompilerContract,
): readonly Record<string, unknown>[] {
  if (!contract.workflowEngine) return [];
  return [
    {
      name: 'ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE',
      value: '/var/run/secrets/archimancy/workflow-gateway/token',
    },
    secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${kubernetesName(contract.graph.metadata.name)}-internal-operation`, 'key', false),
  ];
}

function applicationHttpFeedEnvironment(
  contract: HttpServerCompilerContract,
): readonly GeneratedEnvironmentEntry[] {
  if (contract.executionTarget === 'local') return [];
  const entries = new Map<string, GeneratedEnvironmentEntry>();
  for (const route of contract.routes) {
    for (const binding of route.feedBindings) {
      if (entries.has(binding.environmentName)) continue;
      entries.set(binding.environmentName, {
        name: binding.environmentName,
        value: applicationFeedWorkerServiceUrl(contract.graph, binding.feed),
      });
    }
  }
  return [...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, entry]) => entry);
}

function applicationHttpJobEnvironment(
  contract: HttpServerCompilerContract,
): readonly GeneratedEnvironmentEntry[] {
  if (!contract.jobController) return [];
  return [
    secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${kubernetesName(contract.graph.metadata.name)}-internal-operation`, 'key', false),
  ];
}

function applicationHttpDatabaseEnvironment(
  contract: HttpServerCompilerContract,
): readonly GeneratedEnvironmentEntry[] {
  const runtimes = applicationHttpDatabaseModels(contract.graph, contract.server).map(model => model.runtime);
  const environment: GeneratedEnvironmentEntry[] = [...runtimes].sort((left, right) =>
    left.connectionEnvName.localeCompare(right.connectionEnvName))
    .map((runtime) => secretKeyRefEnv(runtime.connectionEnvName, runtime.secretName, runtime.secretKey, false));
  if (contract.jobController) {
    environment.push(secretKeyRefEnv(
      contract.jobController.databaseEnvName,
      contract.jobController.databaseSecretName,
      contract.jobController.databaseSecretKey,
      false,
    ));
  }
  return environment;
}

function applicationHttpCheckedAuthorityDatabase(contract: HttpServerCompilerContract): string {
  const environment = applicationHttpAuthorityDatabase(contract);
  if (applicationGraphUsesIdentityEvidence(contract.graph)
    && environment !== applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(contract.graph)) {
    throw new Error('IdentityProvider.fromEvidence requires the same canonical application authority in typed HTTP and the host.');
  }
  return environment;
}

function applicationHttpAuthorityDatabase(
  contract: HttpServerCompilerContract,
): string {
  const authority = applicationTransactionalAuthorityModel(contract.graph);
  if (authority) return authority.runtime.connectionEnvName;
  if (contract.jobController) {
    return contract.jobController.databaseEnvName;
  }
  throw new Error(`Generated typed HTTP server ${contract.server.id} requires one transactional authority database; resolved 0.`);
}

function applicationHttpEventLog(
  graph: ApplicationGraph,
  handlerIds: ReadonlySet<string>,
  owner: string,
): ApplicationProviderNode {
  const provider = applicationCommandEventLogProvider(graph.nodes, handlerIds, owner);
  if (provider.implementation !== 'nats-jetstream' && provider.implementation !== 'rivet-event-log') {
    throw new Error(`Generated typed HTTP server ${owner} direct model operations require exactly one JetStream or Rivet EventLog.`);
  }
  return provider;
}

function applicationHttpEventLogEnvironment(
  provider: ApplicationProviderNode | undefined,
): readonly Record<string, unknown>[] {
  if (!provider) return [];
  if (applicationEventLogTransportSelection(provider).kind === 'rivet') return applicationRivetEventLogEnvironment(provider);
  const config = provider.config ?? {};
  const servers = Array.isArray(config.servers)
    ? config.servers.filter(
        (value) => applicationGraphStringValue(value) !== undefined,
      )
    : [];
  const name = applicationGraphStringValue(config.name) ?? 'archimancy-events';
  const namespace = applicationGraphStringValue(config.namespace);
  const environment: Record<string, unknown>[] = [
    {
      name: 'ARCHIMANCY_NATS_SERVERS',
      value: applicationGraphJsonStringArray(
        servers.length > 0
          ? servers
          : [applicationGraphInterpolate(
              'nats://',
              name,
              namespace ? '.' : '',
              namespace,
              '.svc:4222',
            )],
      ),
    },
    {
      name: 'ARCHIMANCY_NATS_STREAM',
      value: applicationGraphStringValue(config.stream) ?? 'ARCHIMANCY_EVENTS',
    },
    {
      name: 'ARCHIMANCY_NATS_SUBJECT_PREFIX',
      value: applicationGraphStringValue(config.subjectPrefix) ?? 'archimancy',
    },
  ];
  return [...environment, ...applicationNatsCredentialEnvironment(applicationNatsConnectionSecret(config))];
}

export function applicationHttpProfileEnvironment(
  identity: Readonly<Record<string, unknown>>,
  providerSelector?: string,
  selectedAssemblyProfile?: string,
): readonly Record<string, unknown>[] {
  const profile = objectValue(identity.authenticationProfile);
  const rawIdentitySelector = stringValue(profile.selector);
  const identitySelector = rawIdentitySelector
    ? applicationHttpProfileSelectorValue(rawIdentitySelector)
    : undefined;
  if (
    identitySelector
    && providerSelector
    && identitySelector !== providerSelector
  ) {
    throw new Error(
      `Generated typed HTTP identity and provider profiles use incompatible selectors ${JSON.stringify(identitySelector)} and ${JSON.stringify(providerSelector)}.`,
    );
  }
  if (selectedAssemblyProfile) {
    return [{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: selectedAssemblyProfile }];
  }
  const selector = identitySelector ?? providerSelector;
  if (!selector) return [];
  if (/^\$\{.+\}$/u.test(selector)) {
    return [{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: selector }];
  }
  const schemaPath = /^schema\.spec\.[A-Za-z_][A-Za-z0-9_.]*$/u.exec(
    selector,
  );
  if (!schemaPath) {
    throw new Error(
      `Generated typed HTTP profile selector ${JSON.stringify(selector)} cannot be lowered to a workload environment binding.`,
    );
  }
  return [{
    name: 'ARCHIMANCY_PROFILE_VARIANT',
    value: applicationHttpProfileSelectorValue(selector),
  }];
}

function applicationHttpProfileSelectorValue(selector: string): string {
  const normalized = selector.trim();
  if (/^\$\{.+\}$/u.test(normalized)) return normalized;
  const schemaPath = /^schema\.spec\.[A-Za-z_][A-Za-z0-9_.]*$/u.exec(
    normalized,
  );
  if (!schemaPath) return normalized;
  return `\${${normalized}}`;
}

type WriteHttpGeneratedModule = (member: string, source: string) => Promise<void>;

async function writeIdentityModule(
  writeGeneratedModule: WriteHttpGeneratedModule,
  identity: Readonly<Record<string, unknown>>,
): Promise<void> {
  const profile = objectValue(identity.authenticationProfile);
  if (Object.keys(profile).length === 0) {
    const source = stringValue(identity.authenticationSource);
    if (!source) throw new Error('IdentityProvider authentication source is missing.');
    await writeCallbackModule(
      writeGeneratedModule,
      'identity',
      source,
      handlerDependencies(identity.authenticationDependencies),
    );
    return;
  }
  const cases = objectValue(profile.cases);
  const imports: string[] = [];
  const entries: string[] = [];
  for (const [variant, raw] of Object.entries(cases)) {
    const callback = objectValue(raw);
    const suffix = createHash('sha256').update(variant).digest('hex').slice(0, 12);
    const module = `identity-profile-${suffix}`;
    await writeCallbackModule(
      writeGeneratedModule,
      module,
      requiredString(callback.authenticationSource, `Identity profile ${variant}`),
      handlerDependencies(callback.authenticationDependencies),
    );
    imports.push(
      `import { callback as identity_${suffix} } from './${module}.generated.js';`,
    );
    entries.push(`${JSON.stringify(variant)}: identity_${suffix}`);
  }
  const fallback = objectValue(profile.default);
  await writeCallbackModule(
    writeGeneratedModule,
    'identity-profile-default',
    requiredString(fallback.authenticationSource, 'Identity profile default'),
    handlerDependencies(fallback.authenticationDependencies),
  );
  await writeGeneratedModule(
    'identity',
    `${imports.join('\n')}
import { callback as identity_default } from './identity-profile-default.generated.js';
const callbacks = { ${entries.join(', ')} };
export const callback = (...args) => {
  const variant = process.env.ARCHIMANCY_PROFILE_VARIANT;
  if (!variant) throw new Error('Missing required environment variable ARCHIMANCY_PROFILE_VARIANT.');
  return (callbacks[variant] ?? identity_default)(...args);
};
`,
  );
}

async function writeCallbackModule(
  writeGeneratedModule: WriteHttpGeneratedModule,
  name: string,
  source: string,
  dependencies?: ApplicationHandlerDependencies,
): Promise<void> {
  await writeGeneratedModule(name, generatedCallbackModuleSource(source, dependencies));
}

function nestedBindingsSource(
  entries: readonly {
    readonly path: string;
    readonly value: string;
    readonly target: string;
  }[],
  owner: string,
): string {
  interface BindingNode {
    direct?: { readonly value: string; readonly target: string };
    readonly children: Map<string, BindingNode>;
  }
  const roots = new Map<string, BindingNode>();
  for (const entry of entries) {
    const segments = entry.path.split('.');
    if (
      segments.length === 0
      || segments.some(
        (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment),
      )
    ) {
      throw new Error(`${owner} binding ${entry.path} has no serializable root.`);
    }
    const [root, ...rest] = segments as [string, ...string[]];
    const rootNode: BindingNode = roots.get(root) ?? {
      children: new Map<string, BindingNode>(),
    };
    roots.set(root, rootNode);
    let current = rootNode;
    for (const segment of rest) {
      const child: BindingNode = current.children.get(segment) ?? {
        children: new Map<string, BindingNode>(),
      };
      current.children.set(segment, child);
      current = child;
    }
    if (current.direct && current.direct.target !== entry.target) {
      throw new Error(`${owner} binding ${entry.path} is ambiguous.`);
    }
    current.direct = { value: entry.value, target: entry.target };
  }

  const sourceFor = (node: BindingNode): string => {
    if (node.direct && node.children.size === 0) return node.direct.value;
    const properties = [...node.children.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([property, child]) =>
        `${JSON.stringify(property)}: ${sourceFor(child)}`)
      .join(', ');
    return `{ ${node.direct ? `...${node.direct.value}, ` : ''}${properties} }`;
  };

  return `{ ${[...roots.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([root, node]) => `${JSON.stringify(root)}: ${sourceFor(node)}`)
    .join(', ')} }`;
}

function uniqueOperationBindings(
  routes: readonly HttpRouteCompilerContract[],
): readonly HttpOperationBinding[] {
  const bindings = new Map<string, HttpOperationBinding>();
  for (const binding of routes.flatMap((route) => route.operationBindings)) {
    const key = `${binding.command.id}\0${binding.handler.id}`;
    const previous = bindings.get(key);
    if (previous && JSON.stringify(previous.model.runtime) !== JSON.stringify(binding.model.runtime)) {
      throw new Error(`Typed HTTP operation ${binding.operationId} resolves inconsistent model runtimes.`);
    }
    bindings.set(key, previous ?? binding);
  }
  return [...bindings.values()].sort((left, right) =>
    left.operationId.localeCompare(right.operationId));
}

function bindingRoot(identifier: string): string {
  const root = identifier.split('.')[0]?.trim();
  if (!root || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(root)) {
    throw new Error(`Typed HTTP callback binding ${identifier} has no serializable root.`);
  }
  return root;
}

function handlerDependencies(value: unknown): ApplicationHandlerDependencies | undefined {
  if (!isJsonObject(value)) return undefined;
  const source = stringValue(value.source);
  const resolveDir = stringValue(value.resolveDir);
  return source && resolveDir ? { source, resolveDir } : undefined;
}

function requiredString(value: unknown, owner: string): string {
  const result = stringValue(value);
  if (!result) throw new Error(`${owner} has no serializable callback source.`);
  return result;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function applicationHttpUsesObjectStorageLakehouse(graph: ApplicationGraph): boolean {
  const containsObjectStorageDataset = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(containsObjectStorageDataset);
    if (!value || typeof value !== 'object') return false;
    if (Reflect.get(value, 'kind') === 'object-storage-dataset') return true;
    return Object.values(value).some(containsObjectStorageDataset);
  };
  return graph.nodes.some((node) =>
    node.kind === 'provider'
    && node.interface === 'LakehouseDataset'
    && containsObjectStorageDataset(node.config));
}

function applicationHttpIcebergEnvironment(
  graph: ApplicationGraph,
): readonly { readonly name: string; readonly value: string }[] {
  const findIcebergCatalog = (value: unknown): Readonly<Record<string, unknown>> | undefined => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        const found = findIcebergCatalog(entry);
        if (found) return found;
      }
      return undefined;
    }
    if (!value || typeof value !== 'object') return undefined;
    if (Reflect.get(value, 'kind') === 'iceberg-dataset') {
      const catalog = Reflect.get(value, 'catalog');
      return catalog && typeof catalog === 'object' && !Array.isArray(catalog)
        ? catalog as Readonly<Record<string, unknown>>
        : undefined;
    }
    for (const child of Object.values(value)) {
      const found = findIcebergCatalog(child);
      if (found) return found;
    }
    return undefined;
  };
  const discovered: Array<{ readonly qualification?: string; readonly catalog: Readonly<Record<string, unknown>> }> = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'provider' || node.interface !== 'LakehouseDataset') continue;
    const catalog = findIcebergCatalog(node.config);
    if (!catalog) continue;
    const qualification = typeof objectValue(node.config?.qualification).name === 'string'
      ? String(objectValue(node.config?.qualification).name).trim() || undefined
      : undefined;
    discovered.push({ ...(qualification ? { qualification } : {}), catalog });
  }
  if (discovered.length === 0) return [];
  const entries: Array<{ readonly name: string; readonly value: string }> = [];
  const literal = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;
  const primary = discovered[0]!.catalog;
  if (primary.kind === 's3-tables') {
    const arn = literal(primary.tableBucketArn);
    const region = literal(primary.region);
    const endpoint = literal(primary.endpoint) ?? (region ? `https://s3tables.${region}.amazonaws.com/iceberg` : undefined);
    const ns = literal(primary.namespace);
    if (arn) entries.push({ name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: arn });
    if (region) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_REGION', value: region });
    if (endpoint) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: endpoint });
    if (ns) entries.push({ name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: ns });
  } else if (primary.kind === 'rest') {
    const uri = literal(primary.uri);
    const warehouse = literal(primary.warehouse);
    const ns = literal(primary.namespace);
    if (uri) entries.push({ name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: uri });
    if (warehouse) entries.push({ name: 'ARCHIMANCY_ICEBERG_WAREHOUSE', value: warehouse });
    if (ns) entries.push({ name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: ns });
  }
  if (discovered.length === 1) {
    const table = literal(primary.table);
    if (table) entries.push({ name: 'ARCHIMANCY_ICEBERG_TABLE', value: table });
  } else {
    for (const item of discovered) {
      const table = literal(item.catalog.table);
      if (!table || !item.qualification) continue;
      const scoped = `ARCHIMANCY_ICEBERG_TABLE_${item.qualification.toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '')}`;
      entries.push({ name: scoped, value: table });
    }
  }
  return entries;
}

function kubernetesName(value: string): string {
  return kubernetesDnsLabelName(value, { emptyMessage: raw => `Typed HTTP workload name ${JSON.stringify(raw)} is empty.` });
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return isJsonObject(value) ? value : {};
}

function unwrapApplicationProviderConfig(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return value.kind === 'applicationProvider'
    ? objectValue(value.implementation)
    : value;
}

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
