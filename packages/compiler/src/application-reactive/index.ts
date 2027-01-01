import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { applicationNatsConnectionSecret, applicationNatsCredentialEnvironment } from '../application-nats-credentials.js';
import { kubernetesName, queryGatewayArtifactDirectory } from './artifact-paths.js';
import { APPLICATION_FEED_WORKER_PORT, applicationFeedPrivateProviderEffects, applicationFeedWorkerName, applicationFeedWorkerServiceUrl, generatedApplicationFeedWorkerFiles } from './feed-worker.js';
import { planReactiveWorkerPools, type ReactiveWorkerPool } from './worker-pools.js';
import { includedModuleSchemaBindings, queryImportedModuleSyntax, objectLiteralStringProperty } from './query-imported-module-syntax.js';
// typecast-file-boundary: normalized reactive graph nodes are discriminator-checked before generated runtime contracts regain their specific shapes.
import { createGeneratedJsonConstantPool } from '../generated-json-constant-pool.js';
import { createHash } from 'node:crypto';
import { existsSync, statSync, type BigIntStats } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ApplicationAIAgentNode, ApplicationCallableProviderBinding, ApplicationFeedNode, ApplicationCallableProviderRuntimeOperation, ApplicationCommandHandlerNode, ApplicationCommandNode, ApplicationDatabaseRuntimeConnection, ApplicationGatewayNode, ApplicationGraph, ApplicationHandlerDependencies, ApplicationIdentityReference, ApplicationIndexNode, ApplicationModelNode, ApplicationObjectStoreNode, ApplicationOperationCatalog, ApplicationProcessorDeploymentContract, ApplicationProfiledCallbackContract, ApplicationProjectionNode, ApplicationProviderNode, ApplicationQueryNode, ApplicationReactiveDatabaseRuntimeContract, ApplicationScheduleNode, ApplicationSearchIndexPlan, ApplicationSerializedCallbackContract, ApplicationStreamNode, ApplicationStreamProcessorNode, ApplicationSubscriptionNode, ApplicationWorkloadAuthorityEnvelope, JsonObject } from '@archimancy/core';
import { applicationCommandEventLogProvider, applicationPublicPagePaths, applicationGatewayUsesIdentityProvider, applicationScheduleControlIdentity, applicationTransactionalDatabaseNodeId, canonicalJsonCompatibleV1Policy, canonicalJsonV1String, resolveApplicationPublicQuerySlug, sameApplicationTransactionalDatabase } from '@archimancy/core';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import type {
  ApplicationArtifactCredentialProjection,
  ApplicationArtifactKubernetesPermission,
  ApplicationFrameworkCredentialDependency,
  ApplicationRuntimeArtifact,
  ApplicationRuntimeEndpointDependency,
} from '@archimancy/deployment-contract';
import { applicationEnvironmentScope, applicationRuntimeEndpointEnvironmentName, applicationScopedEnvironmentName, applicationScopedEnvironmentPrefix } from '@archimancy/deployment-contract';
import type { BuildOptions, Metafile, Plugin } from 'esbuild';
import { type LocalGatewayBuildMemo, localGatewayBuildMemoOwner } from './gateway-build-memo.js';
import ts from 'typescript';
import {
  applicationActorInvocationBoundary,
  generatedApplicationActorInvocationClientSource,
} from '../application-actor-invocation.js';
import { applicationCallableProviderEnvironment } from '../application-callable-provider-runtime.js';
import { absoluteDependencyImports, generatedCallbackFactoryModule, generatedCallbackModuleSource } from '../application-callback-module.js';
import { generatedAbortableSleepSource, generatedCloseServerSource, generatedHealthProbeBranchSource, generatedHealthProbeServerSource, generatedHostnameTopologySpreadConstraints, generatedHttpPreStopLifecycle, generatedHttpTerminationGracePeriodSeconds, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedPreferredHostnamePodAntiAffinity, generatedRequiredEnvSource, generatedRequiredIntegerEnvSource, generatedShutdownSource, generatedWriteWebResponseSource, withDefaultPreferredHostnamePodAntiAffinity } from '../generated-worker-prelude.js';
import { assertLocalQueryMemberOutputs, localQueryCallbackArtifactId, localQueryCallbackMembers, localQueryCallbackModuleName, localQueryMemberEmissionSelected, localQueryMemberExportName, localQueryMemberLauncher, localQueryMemberOutput, localQueryMemberSource, localQueryMemberStartup, localQueryWorkerCompatibility } from './local-query-members.js';
import { declaredTopLevelLinkBindings, emitExternalLocalQueryMemberLinks, hasVerifiedExternalLocalQueryMemberLinks, linkLocalQueryMembers, type LocalQueryMemberLink, localQueryMemberLinksImport, localQueryMemberLinksOutput, prepareLocalQueryMemberLink, standardLocalQueryLinkGlobals } from './local-query-member-link.js';
import { localDevRuntimeFootprintScope } from '../pipeline/local-dev-runtime-footprint-scope.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { finalizeGeneratedExecutionArtifact } from '../application-containers/execution-file-finalization.js';
import { applicationKubernetesDatabaseEnvironment, assertKubernetesDatabaseConnection } from '../application-database-connection.js';
import { applicationEventLogTransportSelection, applicationRivetEventLogEnvironment, generatedApplicationEventLogPublisherSource } from '../application-event-log-runtime-source.js';
import { generatedApplicationLakehouseRuntimeSource } from '../application-lakehouse-runtime-source.js';
import { generatedApplicationFetchGatewayModules } from '../application-fetch-gateway/index.js';
import {
  applicationKubernetesFixedScheduleResources,
  applicationScheduleDatabaseEnvironment,
  applicationWorkflowScheduleEnvironment,
} from '../application-host/index.js';
import { applicationIdentityEnvironment } from '../application-identity-environment.js';
import { applicationFetchGatewayIdentityAuthorityDatabaseEnvironment, applicationGraphUsesIdentityEvidence } from '../application-identity-evidence.js';
import { applicationGraphAllConditions, applicationGraphBooleanCondition, applicationGraphJsonStringArray, applicationGraphNumberValue, applicationGraphServiceHost, applicationGraphStringValue, validateApplicationWorkflowTokenSecretReference } from '../application-installation-values.js';
import type { ApplicationOperationPlacementReceiver } from '../application-mcp/index.js';
import { compileApplicationMcpPlacementRoutes, compileApplicationOperationPlacementReceiver } from '../application-mcp/index.js';
import { functionNativeModelBindingNames, nativeEditLifecycleEvents, nativeWriteModels } from '../application-native-edit-lifecycle.js';
import { functionNativeDeleteDatabase, functionNativeDeleteOperationsSource, functionNativeDeleteRegistrations } from '../application-native-delete-operations.js';
import {
  applicationNativeOperationCallbackFiles,
  type ApplicationNativeOperationRegistration as StreamProcessorOperationContract,
  generatedApplicationNativeOperationsSource as streamProcessorNestedOperationsSource,
  applicationNativeOperationContracts as streamProcessorOperationContracts,
  writeApplicationNativeOperationCallbacks,
} from '../application-native-operation-registration.js';
import { applicationCommandHandlerDatabaseModelIds } from '../application-runtime-authority-dependencies.js';
import {
  lowerFunctionNativeTransactionBindings,
  nestedApplicationCallbackBindingRoot as functionNativeCallbackBindingRoot,
  nestedApplicationCallbackObjectSource as nestedCallbackObjectSource,
  requiredApplicationGraphNode as requiredNode,
} from '../application-nested-operation-source.js';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import { applicationGraphHasObservabilityRuntime, generatedApplicationTelemetryImports, generatedApplicationTelemetryRuntimeSource } from '../application-observability-runtime-source.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../application-operations/index.js';
import {
  assertExecutionWorkloadEnvelopeServiceIdentityConsistency,
  inferredStreamProcessorServiceIdentity,
  missingStreamProcessorOperationsForIdentity,
  streamProcessorRequiredOperationIds,
} from '../application-operations/service-identity-guardrail.js';
import { sourceSpanFromGraphLocation } from '../diagnostics/actionable-diagnostic.js';
import { type ApplicationPrivateIdentityRuntime, applicationPrivateIdentityRuntime } from '../application-private-identity.js';
import { selectedApplicationImplementationPlanAuthority, selectedApplicationProfileAuthority } from '../application-profile-authority.js';
import { applicationGraphSelectsRivetActorRuntime } from '../application-actor-runtime-selection.js';
import { assertGeneratedWorkerProviderOperation, generatedApplicationProviderOperationValue } from '../application-provider-telemetry-source.js';
import { generatedApplicationQueryWorkflowObservationSource } from '../application-query-workflow-observation-source.js';
import { applicationQueryHandleOperation } from '../application-query-gateways.js';
import { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';
import { type ApplicationHatchetScheduleBinding, applicationHatchetScheduleBindings } from '../application-schedule-hatchet.js';
import { applicationRivetScheduleBindings, applicationRivetScheduleEnvironment } from '../application-schedule-rivet.js';
import { managedPrivateProviderEffects, privateProviderDatabaseConsumerNodeIds, type WorkflowPrivateProviderEffectsContract, validateWorkflowEngineCredentialBinding } from '../application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderCallbackModuleFile, privateProviderConstructorModuleFile, privateProviderValidatorModuleFile } from '../application-workflows/provider-private-runtime.js';
import { generatedRivetWorkflowContractPoolsOption, generatedRivetWorkflowShardingOption, workflowPrivateProviderResources, workflowRivetEngineEnvironmentFromGraph, workflowRivetPoolRoutingFromGraph } from '../application-workflows/resources.js';
import { generatedContainerEnvironment } from '../generated-container-environment.js';
import { generatedWorkflowPrivateProviderSource, privateProviderEffectsUseOnlyCapturedCallbacks, hatchetSingleFileHeartbeatPlugin, privateProviderBindingSource, workflowPrivateProviderModules, writeWorkflowPrivateProviderModules } from '../application-workflows/source.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesImport, nativeQueryPrivateProviderFilesMember } from '../pipeline/generated-native-private-credential-reader.js';
import { nativePrivateCredentialCompilationActive } from '../pipeline/native-private-credential-references.js';
import { nativePrivateConfigurationCompilationActive } from '../pipeline/native-private-configuration-files.js';
import { closedQueryEventLogPlugin } from '../bundling/closed-query-event-log.js';
import { closedQueryPostgresPlugin } from '../bundling/closed-query-postgres.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildReactive, localDevReactiveBuildBatchSize, localDevReactiveBuildOwnerIdentity, writeLocalDevReactiveGeneratedInput } from '../bundling/local-dev-reactive-build-owner.js';
import { build } from '../bundling/observed-esbuild.js';
import { buildRuntimeEntryGroup } from '../bundling/runtime-entry-group.js';
import { standaloneEntryMetafile } from '../bundling/standalone-metafile.js';
import {
  buildGeneratedNodeBundleOptions,
  emittedJavaScriptOutputs,
  finalizeGeneratedWorkerArtifact,
  generatedNodeBundleOptions,
} from '../bundling/worker-artifact-finalizer.js';
import { localDevBodyFreeNames } from '../pipeline/local-dev-body-scope.js';
import { applicationLocalMemberUpdateRegistration } from '@archimancy/runtime/member-slot';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { withCompilerEmissionBoundary } from '../pipeline/compilation-failure-phase.js';
import { markLocalDevQueryEmission } from '../pipeline/local-dev-query-emission-progress.js';
import { captureLocalRuntimeValueComparison } from '../pipeline/local-runtime-value-digest.js';
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { collectGeneratedBuildInputs, currentGeneratedBuildInputs, type GeneratedBuildInput, writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import { localGeneratedArtifactMemo } from '../bundling/local-artifact-build-memo.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';
import { generatedEsmGlobalDefinitions, generatedNodeRuntimeMainFields, generatedReactiveDependencies } from '../node-module-resolution.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { assertLocalDevQueryBodyEmission, assertLocalDevQueryBodyWriter, localDevQueryBodyArtifactSelection, localDevQueryBodySource, recordLocalDevReactiveArtifacts } from '../pipeline/local-dev-query-body.js';
import { generatedHttpWorkerResources, generatedLightweightWorkerResources, generatedStreamProcessorGroupResources, withNodeHeapCeiling } from '../application-workload-resources.js';

const DEFAULT_NODE_IMAGE = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationReactiveResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly data?: Readonly<Record<string, string>>;
  readonly binaryData?: Readonly<Record<string, string>>;
  readonly spec?: Readonly<Record<string, unknown>>;
  readonly rules?: readonly Readonly<Record<string, unknown>>[];
  readonly subjects?: readonly Readonly<Record<string, unknown>>[];
  readonly roleRef?: Readonly<Record<string, unknown>>;
}

export interface GeneratedApplicationReactiveArtifact {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly nodeId: string;
  readonly kind:
    | 'queryGateway'
    | 'projectionWorker'
    | 'searchProjectionWorker'
    | 'streamProcessorWorker'
    | 'feedWorker'
    | 'scheduleControlWorker';
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly inputFingerprint?: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationReactiveResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  readonly credentialProjections: readonly ApplicationArtifactCredentialProjection[];
  readonly kubernetesPermissions: readonly ApplicationArtifactKubernetesPermission[];
  readonly runtimeEndpoints?: readonly ApplicationRuntimeEndpointDependency[];
  readonly requiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
  /** A stream processor group's handlers; absent for a one-handler artifact. */
  readonly executionNodeIds?: readonly string[];
  readonly processGroupMembers?: ApplicationRuntimeArtifact['processGroupMembers'];
}

const DEFAULT_REACTIVE_WORKER_CONTAINERS_PER_POD = 8;

/**
 * Co-locates compatible background runtimes without erasing their artifact,
 * process, checkpoint, retry, or health identities. HTTP gateways retain
 * dedicated Pods because they own Services and may own distinct RBAC.
 */
export function consolidateGeneratedApplicationReactiveResources(options: {
  readonly graphName: string;
  readonly artifacts: readonly GeneratedApplicationReactiveArtifact[];
  readonly maxContainersPerPod?: number;
}): readonly GeneratedApplicationReactiveResource[] {
  const maxContainersPerPod = options.maxContainersPerPod
    ?? DEFAULT_REACTIVE_WORKER_CONTAINERS_PER_POD;
  if (!Number.isInteger(maxContainersPerPod) || maxContainersPerPod < 1 || maxContainersPerPod > 16) {
    throw new Error('Reactive worker co-location requires maxContainersPerPod to be an integer between 1 and 16.');
  }
  const gateways = options.artifacts.filter((artifact) =>
    artifact.kind === 'queryGateway' || artifact.kind === 'scheduleControlWorker');
  const dedicated = gateways
    .filter(reactiveArtifactOwnsRbac)
    .flatMap((artifact) => artifact.resources);
  const gatewayGroups = reactiveArtifactGroups(
    gateways.filter((artifact) => !reactiveArtifactOwnsRbac(artifact)),
  );
  const consolidatedGateways = [...gatewayGroups.values()].flatMap((group) => {
    const sorted = [...group].sort((left, right) => left.name.localeCompare(right.name));
    const chunks: GeneratedApplicationReactiveArtifact[][] = [];
    for (let index = 0; index < sorted.length; index += maxContainersPerPod) {
      chunks.push(sorted.slice(index, index + maxContainersPerPod));
    }
    return chunks.flatMap((chunk) => chunk.length === 1
      ? chunk[0]!.resources
      : consolidatedReactiveGatewayResources(options.graphName, chunk));
  });
  const pools = planReactiveWorkerPools(options.artifacts.filter((entry) =>
    entry.kind !== 'queryGateway' && entry.kind !== 'scheduleControlWorker'), maxContainersPerPod);
  const consolidatedWorkers = pools.flatMap((pool) => pool.members.length === 1
    ? annotatedReactiveWorkerResources(pool.members[0]!, pool)
    : consolidatedReactiveWorkerResources(options.graphName, pool.members, pool));
  return [...dedicated, ...consolidatedGateways, ...consolidatedWorkers];
}

function reactiveArtifactGroups(
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
): ReadonlyMap<string, readonly GeneratedApplicationReactiveArtifact[]> {
  const groups = new Map<string, GeneratedApplicationReactiveArtifact[]>();
  for (const artifact of artifacts) {
    const deployment = reactiveArtifactDeployment(artifact);
    const metadata = recordValue(deployment.metadata);
    const spec = recordValue(deployment.spec);
    const annotations = recordValue(metadata.annotations);
    const key = JSON.stringify({
      namespace: metadata.namespace,
      replicas: spec.replicas,
      includeWhen: annotations['archimancy.com/include-when'],
    });
    const group = groups.get(key) ?? [];
    group.push(artifact);
    groups.set(key, group);
  }
  return groups;
}

interface GatewayCommandContract {
  readonly handler: ApplicationCommandHandlerNode;
  readonly command: ApplicationCommandNode;
  readonly model: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
}

interface GatewayStreamSubscriptionContract {
  readonly subscription: ApplicationSubscriptionNode;
  readonly stream: ApplicationStreamNode;
}

interface GatewayOnlineProjectionContract {
  readonly query: ApplicationQueryNode;
  readonly projection: ApplicationProjectionNode & { readonly online: NonNullable<ApplicationProjectionNode['online']> };
  readonly stream: ApplicationStreamNode;
  readonly provider: ApplicationProviderNode;
  readonly config: Readonly<Record<string, unknown>>;
}

interface GatewayAnalyticalProjectionContract {
  readonly query: ApplicationQueryNode;
  readonly projection: ApplicationProjectionNode;
  readonly stream: ApplicationStreamNode;
  readonly provider: ApplicationProviderNode;
  readonly config: Readonly<Record<string, unknown>>;
}

interface GatewaySearchContract {
  readonly query: ApplicationQueryNode;
  readonly index: ApplicationIndexNode & {
    readonly search: ApplicationSearchIndexPlan;
  };
  readonly provider: ApplicationProviderNode;
  readonly providerConfig: Readonly<Record<string, unknown>>;
  readonly models: readonly (ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
    readonly common: NonNullable<ApplicationModelNode['common']>;
  })[];
}

interface SearchProjectionWorkItem {
  readonly contract: GatewaySearchContract;
  readonly namespace: string;
  readonly cursorSecret: NonNullable<ApplicationGatewayNode['cursorSecret']>;
  readonly profileSelector?: string;
}

interface GatewayKubernetesPermission {
  readonly apiGroup: string;
  readonly resource: string;
  readonly scope: 'Namespaced' | 'Cluster';
  readonly namespace?: string;
  readonly verbs?: readonly string[];
}

interface ReactiveProjectedServiceAccountToken {
  readonly name: string;
  readonly mountPath: string;
  readonly path: string;
  readonly audience: string;
  readonly expirationSeconds?: number;
}

interface BundleReactiveOptions {
  readonly executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly privateProviderFileModule?: string;
  readonly memberModules?: readonly string[];
  readonly memberLinks?: readonly LocalQueryMemberLink[];
  readonly externalMemberLinks?: true;
  readonly closedIdentityPostgres?: Parameters<typeof closedQueryPostgresPlugin>[0];
  readonly graph: ApplicationGraph;
  readonly localDevBuild?: boolean;
  readonly privateProviderResources?: ReturnType<typeof workflowPrivateProviderResources>;
  readonly packRetainedRuntime?: boolean;
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly runtimeEndpoints?: readonly ApplicationRuntimeEndpointDependency[];
  readonly requiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
  readonly workingSetMiB?: number;
  readonly memoryRequestMiB?: number;
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
  readonly layoutStreamRequestOverride?: boolean;
  readonly applicationEntrypoint: string;
  readonly graphName: string;
  readonly name: string;
  readonly nodeId: string;
  readonly kind: GeneratedApplicationReactiveArtifact['kind'];
  readonly executionNodeIds?: readonly string[];
  readonly processGroupMembers?: ApplicationRuntimeArtifact['processGroupMembers'];
  readonly processorDeployment?: ApplicationProcessorDeploymentContract;
  readonly useDefaultGroupResources?: boolean;
  readonly namespace: string;
  readonly image: string;
  readonly replicas: number | string;
  readonly port: number;
  readonly entrypoint: string;
  readonly artifactDir: string;
  readonly env: readonly Record<string, unknown>[];
  readonly includeWhen?: string;
  readonly permissions?: readonly GatewayKubernetesPermission[];
  readonly workflowToken?: { readonly secretName: string; readonly key: string };
  readonly secretVolumes?: readonly {
    readonly name: string;
    readonly secretName: string;
    readonly key: string;
    readonly mountPath: string;
    readonly path: string;
  }[];
  readonly serviceAccountToken?: ReactiveProjectedServiceAccountToken;
  readonly caCertificates?: readonly ReactiveCaCertificate[];
  readonly extraResources?: (
    image: string,
    digest: string,
  ) => readonly GeneratedApplicationReactiveResource[];
}

interface ReactiveCaCertificate {
  readonly name: string;
  readonly key: string;
}

interface ApplicationInternalPlacementRoute {
  readonly operationId: ApplicationOperationCatalog['operations'][number]['id'];
  readonly audience: string;
  readonly receiver: ApplicationOperationPlacementReceiver;
}

/** Lowers deployable v0.6 query gateways and analytical/online projections into immutable Node workloads. */
const cachedReactiveCatalogDerived = new WeakMap<ApplicationOperationCatalog, {
  readonly graph: ApplicationGraph;
  readonly graphMatches: () => boolean;
  readonly workloadAuthority: ReturnType<typeof compileApplicationWorkloadAuthority>;
  readonly internalPlacementRoutes: readonly ApplicationInternalPlacementRoute[];
}>();

function reactiveCatalogDerived(graph: ApplicationGraph, operationCatalog: ApplicationOperationCatalog) {
  const cached = cachedReactiveCatalogDerived.get(operationCatalog);
  if (cached && cached.graph === graph && cached.graphMatches()) return cached;
  const workloadAuthority = compileApplicationWorkloadAuthority(graph, operationCatalog);
  const internalPlacementRoutes = Object.freeze([
    ...compileApplicationMcpPlacementRoutes(graph, operationCatalog),
    ...compileApplicationAgentPlacementRoutes(graph, operationCatalog, workloadAuthority),
  ]);
  const entry = { graph, graphMatches: captureLocalRuntimeValueComparison(graph), workloadAuthority, internalPlacementRoutes };
  cachedReactiveCatalogDerived.set(operationCatalog, entry);
  return entry;
}

export async function emitGeneratedApplicationReactive(options: {
  readonly packRetainedRuntime?: boolean;
  readonly graph: ApplicationGraph;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
}): Promise<readonly GeneratedApplicationReactiveArtifact[]> {
  return withCompilerEmissionBoundary('reactive-planning', async () => {
    await markLocalDevQueryEmission('emission-planning');
    assertLocalDevQueryBodyEmission(options.graph, options.executionTarget ?? 'kubernetes');
    const selectedArtifacts = localDevQueryBodyArtifactSelection(options.graph);
    const allGateways = options.graph.nodes.filter((node): node is ApplicationGatewayNode => node.kind === 'gateway' && node.materialization === 'generatedDeployment');
    if (selectedArtifacts) {
      const paths = allGateways.map(gateway => resolve(queryGatewayArtifactDirectory(options.outDir, options.graph.metadata.name, gateway.name), 'runtime.mjs'));
      if (new Set(paths).size !== paths.length) throw new Error('REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION');
    }
    const operationCatalog = options.operationCatalog ?? compileApplicationOperationCatalog(options.graph);
    const { workloadAuthority, internalPlacementRoutes } = reactiveCatalogDerived(options.graph, operationCatalog);
    const gateways = allGateways.filter(node => (!selectedArtifacts || selectedArtifacts.includes(node.id))
      && shouldEmitLocalRuntimeArtifact('reactive', node.id));
    const queryGatewaysOnly = selectedArtifacts !== undefined;
    const projections = queryGatewaysOnly ? [] : options.graph.nodes.filter((node): node is ApplicationProjectionNode =>
      node.kind === 'projection' && shouldEmitLocalRuntimeArtifact('reactive', node.id));
    const allStreamProcessors = queryGatewaysOnly ? [] : options.graph.nodes.filter((node): node is ApplicationStreamProcessorNode =>
      node.kind === 'streamProcessor');
    const streamProcessorGroups = resolveEffectiveStreamProcessorGroups(
      options.graph,
      allStreamProcessors,
      options.executionTarget ?? 'kubernetes',
    );
    const streamProcessors = allStreamProcessors.filter(node => {
      const effectiveGroup = streamProcessorGroups.get(node.id);
      return shouldEmitLocalRuntimeArtifact('reactive',
        effectiveGroup === undefined ? node.id : streamProcessorGroupNodeId(effectiveGroup));
    });
    const searchProjections = queryGatewaysOnly ? [] : searchProjectionWorkItems(options.graph, allGateways)
      .filter(work => shouldEmitLocalRuntimeArtifact('reactive', work.contract.index.id));
    const scheduleControl = !queryGatewaysOnly && applicationNeedsScheduleControl(options.graph)
      && shouldEmitLocalRuntimeArtifact('reactive', applicationScheduleControlIdentity(options.graph.metadata.name).nodeId);
    const feeds = queryGatewaysOnly ? [] : options.graph.nodes.filter((node): node is ApplicationFeedNode =>
      node.kind === 'feed' && shouldEmitLocalRuntimeArtifact('reactive', node.id));
    if (gateways.length === 0 && projections.length === 0 && streamProcessors.length === 0 && searchProjections.length === 0 && !scheduleControl && feeds.length === 0) return [];
    await mkdir(options.outDir, { recursive: true });
    const generatedInputs = <T>(emit: () => Promise<T>) => options.executionTarget === 'local'
      ? collectGeneratedBuildInputs(emit).then(result => result.value) : emit();
    const artifacts = [
      ...await withCompilerEmissionBoundary('reactive-gateway', () => emitGateways(options.graph, gateways, operationCatalog, internalPlacementRoutes,
        options.outDir, options.entrypoint, options.executionTarget ?? 'kubernetes',
        options.packRetainedRuntime ?? false, options.privateConfiguration)),
      ...await withCompilerEmissionBoundary('reactive-projection', () => settleCompilerEmissions(projections, projection => generatedInputs(() =>
        emitProjection(options.graph, projection, options.outDir, options.entrypoint, options.packRetainedRuntime, options.executionTarget ?? 'kubernetes')))),
      ...await withCompilerEmissionBoundary('reactive-search-projection', () => settleCompilerEmissions(searchProjections, projection => generatedInputs(() =>
        emitSearchProjection(options.graph, projection, options.outDir, options.entrypoint, options.packRetainedRuntime, options.executionTarget ?? 'kubernetes')))),
      ...await withCompilerEmissionBoundary('reactive-stream-processor', () => emitStreamProcessorBatch(options.graph, streamProcessors, operationCatalog, workloadAuthority,
        options.outDir, options.entrypoint, options.executionTarget ?? 'kubernetes', options.packRetainedRuntime ?? false, options.privateConfiguration, streamProcessorGroups)),
      ...await withCompilerEmissionBoundary('reactive-feed-worker', () => settleCompilerEmissions(feeds, feed => generatedInputs(() =>
        emitFeedWorker(options.graph, feed, options.outDir, options.entrypoint, options.executionTarget ?? 'kubernetes',
          options.packRetainedRuntime ?? false, options.privateConfiguration)))),
      ...(scheduleControl
        ? [await withCompilerEmissionBoundary('reactive-schedule-control', () => generatedInputs(() => emitScheduleControl(
            options.graph,
            options.outDir,
            options.entrypoint,
            options.executionTarget ?? 'kubernetes',
            options.packRetainedRuntime,
          )))]
        : []),
    ].sort((left, right) => left.name.localeCompare(right.name));
    if (options.executionTarget === 'local') recordLocalDevReactiveArtifacts(options.graph, artifacts);
    return artifacts;
  });
}

async function emitFeedWorker(
  graph: ApplicationGraph,
  feed: ApplicationFeedNode,
  outDir: string,
  applicationEntrypoint: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  packRetainedRuntime: boolean,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
): Promise<GeneratedApplicationReactiveArtifact> {
  const name = applicationFeedWorkerName(graph, feed);
  const namespace = applicationGraphStringValue(graph.metadata.namespace) ?? 'default';
  const artifactDir = join(outDir, name);
  await mkdir(artifactDir, { recursive: true });
  const privateProviderEffects = applicationFeedPrivateProviderEffects(graph, feed, namespace);
  await settleCompilerEmissions(Object.entries(generatedApplicationFeedWorkerFiles(graph, feed, privateProviderEffects)), ([path, source]) => writeGeneratedBuildInput(join(artifactDir, path), source));
  if (executionTarget === 'aws-local' || executionTarget === 'aws') {
    throw new Error(`Application feed ${feed.definition.id} requires a Local or Kubernetes PostgreSQL connection.`);
  }
  const owner = `Application feed ${feed.definition.id}`;
  const environmentName = 'ARCHIMANCY_FEED_DATABASE_URL';
  const provider = applicationTransactionalDatabaseNodeId(graph, feed.database.nodeId);
  const databaseEnvironment = executionTarget === 'kubernetes'
    ? [...applicationKubernetesDatabaseEnvironment(graph, namespace, provider, environmentName, owner)]
    : [];
  if (executionTarget === 'local') {
    // The API-owned Local lifecycle supplies the feed connection.
    assertReactiveDatabaseConnection(graph, { connectionKind: 'provider', providerNodeId: feed.database.nodeId, connectionEnvName: environmentName },
      namespace, owner, executionTarget, feed.id);
  } else {
    // Keep model and feed aliases on one database and one workload role.
    for (const model of feed.functionNativeTransaction?.models ?? []) {
      const node = graph.nodes.find(candidate => candidate.id === model.nodeId);
      if (node?.kind !== 'model' || !node.runtime) throw new Error(`${owner} is missing database authority for ${model.nodeId}.`);
      assertReactiveDatabaseConnection(graph, node.runtime, namespace, owner, executionTarget, node.id);
      databaseEnvironment.push(...reactiveDatabaseEnvironment(node.runtime));
    }
  }
  // Its private credential, configuration and PostgreSQL slots are projected as a route's are.
  const privateResources = workflowPrivateProviderResources({
    ...(privateProviderEffects ? { privateProviderEffects } : {}),
    worker: { id: feed.id }, namespace, executionTarget,
    ...(privateConfiguration ? { privateConfiguration } : {}),
  });
  return bundleReactive({
    graph,
    executionTarget,
    applicationEntrypoint,
    packRetainedRuntime,
    graphName: graph.metadata.name,
    name,
    nodeId: feed.id,
    databaseConsumerNodeIds: [...new Set([feed.id, ...(feed.functionNativeTransaction?.models ?? []).map(model => model.nodeId),
      ...privateProviderDatabaseConsumerNodeIds(privateProviderEffects)])].sort(),
    privateProviderResources: privateResources,
    kind: 'feedWorker',
    namespace,
    image: DEFAULT_NODE_IMAGE,
    replicas: 1,
    port: APPLICATION_FEED_WORKER_PORT,
    entrypoint: join(artifactDir, 'feed-worker.generated.ts'),
    artifactDir,
    env: generatedContainerEnvironment(`Generated feed worker ${feed.id}`, [
      ['the feed worker runtime', [
        {
          name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
          valueFrom: { secretKeyRef: { name: `${kubernetesName(graph.metadata.name)}-internal-operation`, key: 'key', optional: false } },
        },
        ...((feed.functionNativeTransaction?.models.length ?? 0) > 0 ? [{
          name: 'ARCHIMANCY_CONTEXT_SECRET',
          valueFrom: { secretKeyRef: { name: `${kubernetesName(graph.metadata.name)}-context`, key: 'key', optional: false } },
        }] : []),
      ]],
      ['its model databases', databaseEnvironment],
      ['its private providers', privateResources.environment],
    ]),
  });
}

function applicationNeedsScheduleControl(graph: ApplicationGraph): boolean {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return graph.nodes.some((node) => {
    if (node.kind !== 'schedule') return false;
    const provider = nodes.get(node.scheduler.nodeId);
    return provider?.kind === 'provider'
      && provider.interface === 'Scheduler'
      && (provider.implementation !== 'target-selected' || !provider.config?.qualification);
  });
}

async function emitScheduleControl(
  graph: ApplicationGraph,
  outDir: string,
  applicationEntrypoint: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  packRetainedRuntime = false,
): Promise<GeneratedApplicationReactiveArtifact> {
  const scheduleControl = applicationScheduleControlIdentity(graph.metadata.name);
  const name = scheduleControl.serviceName;
  const namespace = applicationGraphStringValue(graph.metadata.namespace) ?? 'default';
  const port = 8080;
  const artifactDir = join(outDir, name);
  await mkdir(artifactDir, { recursive: true });
  const scheduleViews = await writeScheduleControlViews(graph, artifactDir, namespace, executionTarget, scheduleControl.nodeId);
  const generated = generatedApplicationFetchGatewayModules(graph, {
    surface: 'schedules',
    executionTarget,
    scheduleHost: { name, namespace, port },
    ...(scheduleViews ? { scheduleViews: { module: scheduleViews.module } } : {}),
  });
  if (!generated) {
    throw new Error(
      `Application ${graph.metadata.name} requires schedule control, but no unqualified schedule surface was generated.`,
    );
  }
  await mkdir(artifactDir, { recursive: true });
  await settleCompilerEmissions(Object.entries(generated.files), async ([path, source]) => {
    const target = join(artifactDir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeGeneratedBuildInput(target, source);
  });
  const entrypoint = join(artifactDir, 'schedule-control.generated.ts');
  await writeGeneratedBuildInput(entrypoint, generatedScheduleControlSource());
  // Durable targets and captured workflow handles both call the private gateway with the worker's token.
  const durableWorkflowAccess = graph.nodes.some(
    (node) => node.kind === 'schedule' && (node.target?.kind === 'durableStart' || (node.workflowBindings?.length ?? 0) > 0),
  );
  const kubernetesScheduleAccess = graph.nodes.some((node) => {
    if (node.kind !== 'schedule') return false;
    const provider = graph.nodes.find((candidate) => candidate.id === node.scheduler.nodeId);
    return provider?.kind === 'provider'
      && !provider.config?.qualification
      && (provider.implementation === 'target-selected'
        || provider.implementation === 'kubernetes-cronjob-scheduler');
  });
  const permissions: readonly GatewayKubernetesPermission[] = executionTarget === 'kubernetes'
    && kubernetesScheduleAccess
    ? [
        {
          apiGroup: 'batch',
          resource: 'cronjobs',
          scope: 'Namespaced',
          namespace,
          verbs: ['create', 'delete', 'get', 'list', 'patch', 'update', 'watch'],
        },
        {
          apiGroup: 'batch',
          resource: 'jobs',
          scope: 'Namespaced',
          namespace,
          verbs: ['get'],
        },
      ]
    : [];
  const hatchetScheduleBindings = applicationHatchetScheduleBindings(graph, executionTarget);
  const rivetScheduleBindings = applicationRivetScheduleBindings(graph, executionTarget);
  const callableProviders = scheduleControlCallableProviders(graph);
  for (const binding of hatchetScheduleBindings) {
    if (binding.namespace !== namespace) {
      throw new Error(
        `Schedule-control Hatchet Scheduler ${binding.providerId} is in ${binding.namespace}, but the generated process runs in ${namespace}.`,
      );
    }
  }
  return bundleReactive({
    graph,
    executionTarget,
    applicationEntrypoint,
    packRetainedRuntime,
    graphName: graph.metadata.name,
    name,
    nodeId: scheduleControl.nodeId,
    databaseConsumerNodeIds: [...new Set([
      ...graph.nodes.filter(node => node.kind === 'schedule').map(node => node.id),
      ...(scheduleViews?.databaseConsumerNodeIds ?? []),
    ])].sort(),
    ...(generated.runtimeEndpoints ? { runtimeEndpoints: generated.runtimeEndpoints } : {}),
    kind: 'scheduleControlWorker',
    namespace,
    image: DEFAULT_NODE_IMAGE,
    replicas: 1,
    port,
    workingSetMiB: 384,
    entrypoint,
    artifactDir,
    env: uniqueEnvironment([
      { name: 'ARCHIMANCY_HTTP_PORT', value: String(port) },
      { name: 'ARCHIMANCY_APPLICATION_NAME', value: graph.metadata.name },
      { name: 'ARCHIMANCY_DEPLOYMENT_TARGET', value: executionTarget },
      { name: 'ARCHIMANCY_ENVIRONMENT_ID', value: namespace },
      { name: 'ARCHIMANCY_NAMESPACE', value: namespace },
      {
        name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
        valueFrom: {
          secretKeyRef: {
            name: `${kubernetesName(graph.metadata.name)}-internal-operation`,
            key: 'key',
            optional: false,
          },
        },
      },
      ...scheduleControlDatabaseEnvironment(graph, namespace, executionTarget),
      ...(scheduleViews?.environment ?? []),
      ...scheduleControlRuntimeEndpointEnvironment(
        graph,
        namespace,
        executionTarget,
        generated.runtimeEndpoints,
      ),
      ...applicationWorkflowScheduleEnvironment(graph),
      ...applicationCallableProviderEnvironment(callableProviders, {
        target: executionTarget,
        namespace,
      }),
      ...hatchetScheduleBindings.flatMap((binding) => [
        { name: binding.hostPortEnvironment, value: binding.hostPort },
        { name: binding.apiUrlEnvironment, value: binding.apiUrl },
        { name: binding.tlsEnvironment, value: binding.tlsStrategy },
      ]),
      ...scheduleControlHatchetWorkflowEnvironment(hatchetScheduleBindings, executionTarget),
      ...applicationRivetScheduleEnvironment(rivetScheduleBindings, executionTarget),
      ...scheduleControlRivetWorkflowRoutingEnvironment(graph, executionTarget),
    ]),
    permissions,
    secretVolumes: hatchetScheduleBindings.map((binding) => ({
      name: binding.tokenMountName,
      secretName: binding.workerTokenSecret,
      key: binding.tokenKey,
      mountPath: binding.tokenMountPath,
      path: 'token',
    })),
    ...(durableWorkflowAccess
      ? {
          serviceAccountToken: {
            name: 'workflow-gateway-token',
            mountPath: '/var/run/secrets/archimancy/workflow-gateway',
            path: 'token',
            audience: 'https://kubernetes.default.svc',
            expirationSeconds: 3_600,
          },
        }
      : {}),
    ...(executionTarget === 'kubernetes' && kubernetesScheduleAccess
      ? {
          extraResources: (image) => applicationKubernetesFixedScheduleResources({
            graph,
            namespace,
            hostName: name,
            image,
            imagePullPolicy: 'IfNotPresent',
            internalOperationSecretName: `${kubernetesName(graph.metadata.name)}-internal-operation`,
            port,
          }),
        }
      : {}),
  });
}

/**
 * The views schedule handlers capture run in the schedule-control worker, through the same query binding and query
 * gateway runtime a generated gateway uses: input and output schemas, the view's own authorization, its budgets and
 * the database's row access all apply. The caller is the occurrence's admitted principal, so no HTTP hop or cursor
 * leaves the process. Writes the view callbacks and the module that serves them, or nothing when no schedule binds a
 * view.
 */
async function writeScheduleControlViews(
  graph: ApplicationGraph,
  artifactDir: string,
  namespace: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  scheduleControlNodeId: string,
): Promise<{
  readonly module: string;
  readonly environment: readonly Readonly<Record<string, unknown>>[];
  readonly databaseConsumerNodeIds: readonly string[];
} | undefined> {
  const nodes = graphNodes(graph);
  const queries = [...new Map(graph.nodes.flatMap((node) => node.kind === 'schedule'
    ? (node.queryBindings ?? []).map((binding) => {
        const query = requiredNode(nodes, binding.query.nodeId, 'query', node.id);
        return [query.id, { query, schedule: node.definition.id }] as const;
      })
    : [])).values()].sort((left, right) => left.query.id.localeCompare(right.query.id));
  if (queries.length === 0) return undefined;
  for (const { query, schedule } of queries) {
    const owner = `Schedule ${schedule} view ${query.id}`;
    // Only a relational view runs in the schedule worker; the others need the runtime their gateway provides.
    if (!query.database || query.kubernetes || query.projection || query.search) {
      throw new Error(`${owner} must read one relational database to run in the schedule worker. Kubernetes, projection and search views run behind a generated gateway: read them from a workflow the schedule runs.`);
    }
    if (query.notificationStatusBindings?.length || query.workflowObservationBindings?.length || query.actorBindings?.length) {
      throw new Error(`${owner} observes notifications, workflows or actors, which only a generated gateway serves. Read it from a workflow the schedule runs.`);
    }
    assertResolved(query.id, 'authorization', query.authorizationUnresolved);
    assertResolved(query.id, 'handler', query.handlerUnresolved);
    assertReactiveDatabaseConnection(graph, query.database, namespace, owner, executionTarget, query.id);
  }
  await settleCompilerEmissions(queries, async ({ query }) => {
    await writeQueryCallbackModule(artifactDir, callbackName(query.id, 'authorize'), query.authorizationSource,
      query.authorizationDependencies, query, graph, { nodeId: scheduleControlNodeId, role: 'authorization' });
    await writeQueryCallbackModule(artifactDir, callbackName(query.id, 'run'), query.handlerSource,
      query.handlerDependencies, query, graph, { nodeId: scheduleControlNodeId, role: 'run' });
  });
  const databases = uniqueDatabaseRuntimes(queries.flatMap(({ query }) => query.database ? [query.database] : []), graph);
  const availableDatabaseNames = new Set(databases.map((database) => database.name));
  const readGroups = new Map(queries.map(({ query }) => [query.id, queryNativeReadModelGroups(query, graph, availableDatabaseNames)] as const));
  const nativeReads = [...readGroups.values()].some((groups) => groups.length > 0);
  const selections = queries.some(({ query }) => query.selection);
  const module = 'schedule-views.generated.ts';
  await writeGeneratedBuildInput(join(artifactDir, module), `import { randomBytes } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createApplicationQueryOperation } from '@archimancy/client';
import { applicationAdmittedContextDigest, applicationRequestContextValues, createApplicationQueryGateway, createApplicationQuerySelection, createApplicationRelationalContext, createApplicationRuntimeJsonSchemaValidator, withApplicationDatabaseRuntimeResolver${nativeReads ? ', applicationPostgresSqlModelReadClients, applicationRelationalChangeScopes, withApplicationNativeModelReadClients' : ''} } from '@archimancy/archimancy/query-runtime';
${selections ? "import { materializePostgresApplicationQuerySelection } from '@archimancy/runtime-postgres/query-selection';\n" : ''}${generatedSharedPostgresImport}
${queries.flatMap(({ query }) => [
    `import { callback as ${callbackVariable(query.id, 'authorize')} } from './${callbackName(query.id, 'authorize')}.generated.js';`,
    `import { callback as ${callbackVariable(query.id, 'run')} } from './${callbackName(query.id, 'run')}.generated.js';`,
  ]).join('\n')}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(name + ' is required.');
  return value;
}
function schema(json, name) { return createApplicationRuntimeJsonSchemaValidator(json, name); }
const contextSecret = requiredEnv('ARCHIMANCY_CONTEXT_SECRET');
${databases.map((database) => {
    const name = databaseVariable(database.name);
    return `const ${name}Binding = ${databaseBindingSource(database)};
const ${name}Sql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(database.connectionEnvName)})`, 'relational')};
const ${name}Db = drizzle(${name}Sql);`;
  }).join('\n')}
const scheduleViews = createApplicationQueryGateway({
  queries: [${queries.map(({ query }) => generatedQueryBinding(query, graphReadNames(graph, query), undefined, graph, false, JSON.stringify, readGroups.get(query.id) ?? [])).join(',\n')}],
  // Snapshots taken here never leave the process, so their cursors are signed with a key no other process holds.
  cursorSecret: randomBytes(32).toString('base64url'),
  authenticate: (occurrence) => {
    const principal = occurrence.admission.principal;
    const trustedContext = occurrence.admission.trustedContext?.values ?? {};
    return {
      principal,
      admittedContext: {
        values: applicationRequestContextValues(principal, principal.authorityRevision, trustedContext),
        digestSecret: contextSecret,
      },
    };
  },
  context: (identity) => createApplicationRelationalContext({ databases: [${databases.map((database) => `{ binding: ${databaseVariable(database.name)}Binding, db: ${databaseVariable(database.name)}Db }`).join(', ')}], admittedContext: identity.admittedContext }),
});
const scheduleViewContracts = new Map([${queries.map(({ query }) => {
    const { id, model, name, version } = applicationQueryHandleOperation(graph, query);
    return `[${JSON.stringify(query.id)}, Object.freeze({ id: ${JSON.stringify(id)}, contract: Object.freeze({ apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: ${JSON.stringify(id)}, model: ${JSON.stringify(model)}, name: ${JSON.stringify(name)}, operation: 'query', transport: 'query', version: ${JSON.stringify(version)} }) })]`;
  }).join(', ')}]);

/** A view a schedule handler captured: each read is a snapshot taken under the running occurrence's admission. */
export function scheduledViewHandle(queryNodeId, occurrence) {
  const view = scheduleViewContracts.get(queryNodeId);
  if (!view) throw new Error('Schedule view ' + queryNodeId + ' is not served by this worker.');
  return createApplicationQueryOperation(view.contract, {
    snapshot: (_operation, input) => scheduleViews.snapshot(occurrence(), view.id, input),
  });
}
`);
  return {
    module: `./${module.replace(/\.ts$/u, '.js')}`,
    environment: uniqueEnvironment([
      { name: 'ARCHIMANCY_CONTEXT_SECRET', valueFrom: { secretKeyRef: { name: `${kubernetesName(graph.metadata.name)}-context`, key: 'key' } } },
      ...databases.flatMap((database) => reactiveDatabaseEnvironment(database)),
    ]),
    // The views themselves are the consumers: the worker's login role is granted read on each view's declared
    // reads, as a query-batch job's is. Its read models are not listed as model consumers, which a schedule worker
    // would hold with write access.
    databaseConsumerNodeIds: queries.map(({ query }) => query.id),
  };
}

function scheduleControlRuntimeEndpointEnvironment(
  graph: ApplicationGraph,
  namespace: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  runtimeEndpoints: readonly ApplicationRuntimeEndpointDependency[] | undefined,
): readonly Readonly<Record<string, unknown>>[] {
  if (executionTarget === 'local' || !runtimeEndpoints?.length) return [];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return [...runtimeEndpoints]
    .sort((left, right) => left.environmentName.localeCompare(right.environmentName))
    .flatMap((endpoint) => {
      const node = nodes.get(endpoint.nodeId);
      if (node?.kind !== 'feed') return [];
      return [{
        name: endpoint.environmentName,
        value: applicationFeedWorkerServiceUrl(graph, node, namespace),
      }];
    });
}

function scheduleControlDatabaseEnvironment(
  graph: ApplicationGraph,
  namespace: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): readonly Readonly<Record<string, unknown>>[] {
  if (executionTarget !== 'local') return applicationScheduleDatabaseEnvironment(graph, namespace);
  // Local processes receive this existing slot from the selected Alchemy
  // database output, not a synthetic Kubernetes Secret or guessed URL. Prove
  // every schedule's exact binding using the same authority as other consumers.
  const schedules = graph.nodes.filter(node => node.kind === 'schedule');
  const states = new Set(schedules.map(schedule => applicationTransactionalDatabaseNodeId(graph, schedule.state.nodeId)));
  if (states.size > 1) {
    throw new Error(`ApplicationHost schedules require exactly one TransactionalDatabase state authority; they name ${[...states].sort().join(', ')}.`);
  }
  for (const schedule of schedules) {
    assertReactiveDatabaseConnection(graph, {
      connectionKind: 'provider', providerNodeId: schedule.state.nodeId,
      connectionEnvName: 'ARCHIMANCY_SCHEDULE_DATABASE_URL',
    }, namespace, 'ApplicationHost schedule state', executionTarget, schedule.id);
  }
  return [];
}

function scheduleControlCallableProviders(
  graph: ApplicationGraph,
): readonly ApplicationProviderNode[] {
  const providers = new Map<string, ApplicationProviderNode>();
  for (const schedule of graph.nodes) {
    if (schedule.kind !== 'schedule') continue;
    const scheduler = graph.nodes.find((candidate) => candidate.id === schedule.scheduler.nodeId);
    if (
      scheduler?.kind !== 'provider'
      || (scheduler.implementation === 'target-selected' && scheduler.config?.qualification)
    ) continue;
    for (const binding of schedule.providerBindings ?? []) {
      if (!binding.operation) continue;
      const provider = graph.nodes.find(
        (candidate): candidate is ApplicationProviderNode =>
          candidate.kind === 'provider'
            && candidate.id === binding.provider.nodeId,
      );
      if (!provider || provider.interface !== binding.provider.interface) {
        throw new Error(
          `Schedule ${schedule.id} provider binding ${binding.identifier} references missing provider ${binding.provider.nodeId}.`,
        );
      }
      providers.set(provider.id, provider);
    }
  }
  return [...providers.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function generatedScheduleControlSource(): string {
  return `${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import { closeArchimancyGateway, handleArchimancyRequest } from './gateway.generated.js';

const maximumBodyBytes = 1_048_576;
let stopping = false;

const server = createServer(async (incoming, outgoing) => {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('Schedule-control request disconnected.'));
  incoming.once('aborted', abort);
  outgoing.once('close', abort);
  try {
    if (stopping && incoming.url === '/ready') {
      await writeWebResponse(outgoing, new Response(JSON.stringify({ ready: false, stopping: true }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }));
      return;
    }
    if (stopping) outgoing.setHeader('connection', 'close');
    const request = await webRequest(incoming, controller.signal);
    const url = new URL(request.url);
    if (url.pathname === '/live') url.pathname = '/__archimancy/v1/healthz';
    if (url.pathname === '/ready') url.pathname = '/__archimancy/v1/readyz';
    await writeWebResponse(outgoing, await handleArchimancyRequest(new Request(url, request)));
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error('Archimancy schedule-control request failed', error);
      if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ error: 'schedule_control_failed' }));
    }
  } finally {
    incoming.removeListener('aborted', abort);
    outgoing.removeListener('close', abort);
  }
});

${generatedListenHttpServerSource({ portExpression: "Number(process.env.ARCHIMANCY_HTTP_PORT ?? '8080')" })}

async function webRequest(incoming, signal) {
  const chunks = [];
  let size = 0;
  if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > maximumBodyBytes) throw new Error('Schedule-control request body exceeds 1 MiB.');
      chunks.push(chunk);
    }
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
  return new Request('http://' + (incoming.headers.host ?? 'localhost') + (incoming.url ?? '/'), {
    method: incoming.method,
    headers: Object.entries(incoming.headers).flatMap(([key, value]) =>
      Array.isArray(value) ? value.map((item) => [key, item]) : value === undefined ? [] : [[key, value]]),
    signal,
    ...(body ? { body, duplex: 'half' } : {}),
  });
}

${generatedWriteWebResponseSource({ functionName: 'writeWebResponse' })}

${generatedShutdownSource(
  `${generatedCloseServerSource('server', { closeIdleConnections: true, forceTimeoutMs: 15_000 })} await closeArchimancyGateway();`,
  { setNotReady: false, onSignalError: 'logAndExitCode' },
)}
`;
}

function compileApplicationAgentPlacementRoutes(
  graph: ApplicationGraph,
  catalog: ApplicationOperationCatalog,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
): readonly ApplicationInternalPlacementRoute[] {
  const operations = new Map(
    catalog.operations.map((operation) => [operation.id, operation]),
  );
  return graph.nodes
    .filter((node): node is ApplicationAIAgentNode => node.kind === 'aiAgent')
    .flatMap((agent) =>
      [
        ...agent.tools.flatMap((tool) => tool.local ? [] : [{
          operationId: tool.operationId,
          dependency: 'tool',
        } as const]),
        ...(agent.operations ?? []).map((operation) => ({
          operationId: operation.operationId,
          dependency: 'function-native operation',
        } as const)),
      ].flatMap((reference) => {
        const operation = operations.get(reference.operationId);
        if (!operation) {
          throw new Error(
            `Application agent ${agent.name} exposes unavailable ${reference.dependency} ${reference.operationId}.`,
          );
        }
        const envelope = workloadAuthority.find(
          (candidate) =>
            candidate.workloadIdentity.subject === agent.id
            && candidate.serviceIdentity?.id === agent.serviceIdentity.id
            && candidate.operationId === reference.operationId,
        );
        if (!envelope || envelope.audiences.length === 0) {
          throw new Error(
            `Application agent ${agent.name} ${reference.dependency} ${reference.operationId} has no compiler-proven internal audience.`,
          );
        }
        const receiver = compileApplicationOperationPlacementReceiver(
          graph,
          operation,
          `Application agent ${agent.name} ${reference.dependency} ${operation.id}`,
        );
        return envelope.audiences.map((audience) => ({
          operationId: operation.id,
          audience,
          receiver,
        }));
      })
    )
    .sort((left, right) =>
      `${left.receiver.nodeId}:${left.operationId}:${left.audience}`.localeCompare(
        `${right.receiver.nodeId}:${right.operationId}:${right.audience}`,
      ),
    );
}

function searchProjectionWorkItems(
  graph: ApplicationGraph,
  gateways: readonly ApplicationGatewayNode[],
): readonly SearchProjectionWorkItem[] {
  const nodes = graphNodes(graph);
  const work = new Map<string, SearchProjectionWorkItem>();
  for (const gateway of gateways) {
    if (!gateway.deployment || !gateway.cursorSecret) continue;
    const namespace = applicationGraphStringValue(gateway.deployment.namespace) ?? 'default';
    const profileSelector = applicationGatewayProfileSelector(gateway, graph);
    for (const reference of gateway.queries) {
      const query = requiredNode(nodes, reference.nodeId, 'query', gateway.id);
      if (!query.search) continue;
      const contract = gatewaySearchContract(graph, query);
      const key = contract.index.id;
      const existing = work.get(key);
      if (existing) {
        if (
          existing.namespace !== namespace
          || existing.cursorSecret.name !== gateway.cursorSecret.name
          || existing.cursorSecret.key !== gateway.cursorSecret.key
          || existing.profileSelector !== profileSelector
        ) {
          throw new Error(
            `Search projection ${contract.index.id} is exposed by gateways with incompatible namespace, cursor, or profile authority.`,
          );
        }
        continue;
      }
      work.set(key, {
        contract,
        namespace,
        cursorSecret: gateway.cursorSecret,
        ...(profileSelector ? { profileSelector } : {}),
      });
    }
  }
  return [...work.values()].sort((left, right) =>
    left.contract.index.id.localeCompare(right.contract.index.id));
}

function anonymousQueryContracts(queries: readonly ApplicationQueryNode[], catalog: ApplicationOperationCatalog): Record<string, string> {
  return Object.fromEntries(queries.flatMap(query => {
    const id = query.publicId ?? `${query.name}.${query.version}`;
    const operation = catalog.operations.find(value => value.transports.some(transport => transport.id === (query.publicId ?? query.name)));
    if (!operation?.authority.anonymousAccess) return [];
    if (operation.kind !== 'query' || operation.authority.classification !== 'public' || query.kubernetes || query.actorBindings?.length) {
      throw new Error(`Anonymous snapshots require an explicitly public relational query: ${id}.`);
    }
    return [[id, operation.id]];
  }));
}

/** Must equal `applicationClientAddressHeaderName` in the archimancy runtime. */
const applicationClientAddressHeader = 'x-archimancy-client-address';

/** Transport ids of the gateway's anonymous intake commands (append-only model creates declared `.public({ anonymous: true })`). */
function anonymousCommandContracts(commands: readonly GatewayCommandContract[], catalog: ApplicationOperationCatalog | undefined): readonly string[] {
  if (!catalog) return [];
  return commands.flatMap(({ command }) => {
    const transportId = `${command.contract.name}.${command.contract.version}`;
    const operation = catalog.operations.find(candidate => candidate.transports.some(transport => transport.id === transportId));
    return operation?.authority.anonymousAccess === true && operation.kind === 'model.create' ? [transportId] : [];
  });
}

function optionalQueryAuthentication(graph: ApplicationGraph): { source?: string; dependencies?: ApplicationHandlerDependencies; profile?: ApplicationProfiledCallbackContract } {
  const candidates = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
    && !objectConfig(node.config).qualification);
  if (candidates.length !== 1) throw new Error('Anonymous queries require one unqualified IdentityProvider optional authentication capability.');
  const identity = objectConfig(candidates[0]?.kind === 'provider' ? candidates[0].config?.identity : undefined);
  if (identity.optionalAuthenticationProfile && typeof identity.optionalAuthenticationProfile === 'object') {
    // typecast-boundary: profile callback metadata is emitted by the Identity capability registrar.
    const profile = identity.optionalAuthenticationProfile as unknown as ApplicationProfiledCallbackContract;
    assertGatewayCallbackResolved('IdentityProvider', 'optional authentication', profile, undefined);
    return { profile };
  }
  if (typeof identity.optionalAuthenticationSource !== 'string') throw new Error('Anonymous queries require IdentityProvider.authenticateOptional; authentication errors cannot become visitors.');
  assertResolved('IdentityProvider', 'optional authentication', Array.isArray(identity.optionalAuthenticationUnresolved) ? identity.optionalAuthenticationUnresolved.filter((value): value is string => typeof value === 'string') : undefined);
  // typecast-boundary: provider callback dependencies are compiler-authored serialized metadata.
  return { source: identity.optionalAuthenticationSource, ...(identity.optionalAuthenticationDependencies ? { dependencies: identity.optionalAuthenticationDependencies as ApplicationHandlerDependencies } : {}) };
}

/** Whether this gateway receives an operation that runs only behind the approval gate. */
function gatewayReceivesApprovalGatedOperations(
  internalPlacementRoutes: readonly ApplicationInternalPlacementRoute[], operationCatalog: ApplicationOperationCatalog | undefined,
): boolean {
  return internalPlacementRoutes.some((route) =>
    operationCatalog?.operations.find((operation) => operation.id === route.operationId)?.authority.approval !== undefined);
}

/**
 * The selected IdentityProvider's captured HTTP protocol (`handle`): the one the
 * application host serves. A gateway that authenticates through those captured
 * callbacks serves its approval pages through this protocol, as one with a
 * provider-private identity runtime serves them through that runtime.
 */
function gatewayCapturedIdentityHttp(graph: ApplicationGraph, gateway: ApplicationGatewayNode):
  { readonly source?: string; readonly dependencies?: ApplicationHandlerDependencies; readonly profile?: ApplicationProfiledCallbackContract } | undefined {
  if (gateway.authenticationOrigin !== 'identity-provider') return undefined;
  const candidates = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
    && !objectConfig(node.config).qualification);
  if (candidates.length !== 1) return undefined;
  const identity = objectConfig(candidates[0]?.kind === 'provider' ? candidates[0].config?.identity : undefined);
  if (identity.identityHttpProfile && typeof identity.identityHttpProfile === 'object') {
    // typecast-boundary: profile callback metadata is emitted by the Identity capability registrar.
    const profile = identity.identityHttpProfile as unknown as ApplicationProfiledCallbackContract;
    assertGatewayCallbackResolved('IdentityProvider', 'identity HTTP protocol', profile, undefined);
    return { profile };
  }
  if (typeof identity.identityHttpSource !== 'string') return undefined;
  assertResolved('IdentityProvider', 'identity HTTP protocol', Array.isArray(identity.identityHttpUnresolved)
    ? identity.identityHttpUnresolved.filter((value): value is string => typeof value === 'string') : undefined);
  // typecast-boundary: provider callback dependencies are compiler-authored serialized metadata.
  return { source: identity.identityHttpSource, ...(identity.identityHttpDependencies ? { dependencies: identity.identityHttpDependencies as ApplicationHandlerDependencies } : {}) };
}

async function emitGateways(
  graph: ApplicationGraph, gateways: readonly ApplicationGatewayNode[], operationCatalog: ApplicationOperationCatalog,
  internalPlacementRoutes: readonly ApplicationInternalPlacementRoute[], outDir: string, applicationEntrypoint: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws', packRetainedRuntime: boolean,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
): Promise<readonly GeneratedApplicationReactiveArtifact[]> {
  await markLocalDevQueryEmission('emission-preparation');
  let privateProviderFileModule: Promise<string> | undefined;
  const prepareFileModule = executionTarget === 'local' && !packRetainedRuntime ? () => {
    privateProviderFileModule ??= (async () => {
      const path = join(outDir, nativeQueryPrivateProviderFilesMember);
      await mkdir(dirname(path), { recursive: true });
      await writeLocalDevReactiveGeneratedInput(path, generatedNativeQueryPrivateProviderFiles(), true);
      return path;
    })();
    return privateProviderFileModule;
  } : undefined;
  const prepare = (gateway: ApplicationGatewayNode, linkMembers = false, externalMemberLinks = false) => prepareGateway(graph, gateway, operationCatalog,
    internalPlacementRoutes.filter(route => route.receiver.nodeId === gateway.id), outDir, applicationEntrypoint,
    executionTarget, packRetainedRuntime, privateConfiguration, prepareFileModule, linkMembers, externalMemberLinks);
  // Local retains its supported standalone format before any SDK request.
  // Wide lazy graphs can exceed the bounded shared-output contract. This is
  // not a retry after a capacity refusal or permission to enlarge that table.
  const sharedOci = executionTarget === 'kubernetes' || executionTarget === 'aws';
  if (!(sharedOci && gateways.length > 1)) {
    const splitMemberLinks = executionTarget === 'local' && !packRetainedRuntime
      && localDevRuntimeFootprintScope()?.compilerUnit !== undefined;
    const memo = executionTarget === 'local' && !privateConfiguration?.length
      ? localGatewayBuildMemoOwner(graph, applicationEntrypoint) : undefined;
    if (!memo) return settleCompilerEmissions(gateways, async gateway => bundleReactive(await prepare(gateway, splitMemberLinks, splitMemberLinks)));
    // Complete sibling directory writes before any build takes its
    // configuration fence over the common generation ancestors.
    const prepared = await settleCompilerEmissions(gateways, gateway => memo.prepare(() => prepare(gateway, true, splitMemberLinks)));
    return memo.run(() => settleCompilerEmissions(prepared, ({ value, memo }) => bundleReactive(value, memo)));
  }
  const paths = gateways.map(gateway => resolve(queryGatewayArtifactDirectory(outDir, graph.metadata.name, gateway.name), 'runtime.mjs'));
  if (new Set(paths).size !== paths.length) throw new Error('REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION');
  // Reuse the maintained stream batching policy: prepare independently, then
  // share parsing and dependency modules in bounded builds. Retained payloads
  // keep their existing standalone format; Local carries the exact ESM table.
  const prepared = await settleCompilerEmissions(gateways, gateway => prepare(gateway));
  return bundleReactiveBatch(prepared, outDir);
}

async function prepareGateway(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  operationCatalog: ApplicationOperationCatalog,
  internalPlacementRoutes: readonly ApplicationInternalPlacementRoute[],
  outDir: string,
  applicationEntrypoint: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  packRetainedRuntime = false,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
  prepareFileModule?: () => Promise<string>,
  linkMembers = false,
  externalMemberLinks = false,
): Promise<BundleReactiveOptions> {
  if (
    !gateway.deployment
    || !gateway.cursorSecret
    || (!gateway.authenticationSource && !gateway.authenticationProfile)
  ) {
    throw new Error(
      `Generated application gateway ${gateway.id} is missing deployment, cursor Secret, or authentication source.`,
    );
  }
  const gatewayNamespace = applicationGraphStringValue(gateway.deployment.namespace) ?? 'default';
  if (gateway.queries.some(ref => graph.nodes.some(node => node.id === ref.nodeId && node.kind === 'query' && node.workflowObservationBindings?.length))) {
    throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_AUTHORITY_NOT_QUALIFIED');
  }
  await markLocalDevQueryEmission('emission-preparation-identity');
  const identityCandidates = graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'IdentityProvider'
    && !objectConfig(node.config).qualification);
  const identityPrivateRuntime = applicationGatewayUsesIdentityProvider(gateway)
    && identityCandidates.length === 1 && identityCandidates[0]
    ? applicationPrivateIdentityRuntime(graph, identityCandidates[0], gatewayNamespace, gateway.id)
    : undefined;
  assertGatewayCallbackResolved(
    gateway.id,
    'authentication',
    gateway.authenticationProfile,
    gateway.authenticationUnresolved,
  );
  assertGatewayCallbackResolved(
    gateway.id,
    'identity readiness',
    gateway.identityReadinessProfile,
    gateway.identityReadinessUnresolved,
  );
  assertResolved(gateway.id, 'authorization readiness', gateway.authorizationReadinessUnresolved);
  const nodes = graphNodes(graph);
  let connectionPlan: ReturnType<typeof selectedApplicationImplementationPlanAuthority>;
  let connectionRows: ReturnType<typeof applicationImplementationRuntimeConnections> | undefined;
  // One synchronous gateway preparation owns this read-only projection. The
  // first Local provider consumer proves the graph and selects the table.
  // Each consumer still checks its exact row before any files are written.
  const checkDatabase = (database: ApplicationDatabaseRuntimeConnection & { readonly connectionEnvName: string },
    owner: string, consumerNodeId: string) => {
    assertReactiveDatabaseConnection(graph, database, gatewayNamespace, owner, executionTarget, consumerNodeId, () => {
      if (!connectionRows) {
        connectionPlan = requireSelectedReactiveDatabasePlan(graph, owner);
        connectionRows = applicationImplementationRuntimeConnections(graph, connectionPlan);
      }
      return connectionRows;
    });
  };
  const queries = gateway.queries.map((reference) => requiredNode(nodes, reference.nodeId, 'query', gateway.id));
  if (serializedInstallationExpression(gatewayNamespace)
    && queries.some((query) => query.kubernetes?.resource.scope === 'Cluster')) {
    throw new Error(`Generated application gateway ${gateway.id} is installation-scoped and cannot own fixed-name cluster RBAC for a cluster-scoped Kubernetes query. Use a separately owned shared gateway or a namespaced resource authority.`);
  }
  const subscriptions = gateway.subscriptions.map((reference): GatewayStreamSubscriptionContract => {
    const subscription = requiredNode(nodes, reference.nodeId, 'subscription', gateway.id);
    const source = nodes.get(subscription.source.nodeId);
    if (source?.kind !== 'stream') throw new Error(`Generated application gateway ${gateway.id} subscription ${subscription.id} must consume a public stream; query subscriptions use the query's existing snapshot/SSE route directly.`);
    assertResolved(subscription.id, 'authorization', subscription.authorizationUnresolved);
    assertResolved(source.id, 'authorization', source.authorizationUnresolved);
    checkDatabase(source.database, `gateway ${gateway.id} stream subscription`, source.id);
    return { subscription, stream: source };
  });
  const catalogSourceAuthorizers = uniqueCatalogSourceStreams(nodes, subscriptions);
  for (const source of catalogSourceAuthorizers) {
    assertResolved(source.id, 'catalog source authorization', source.authorizationUnresolved);
  }
  const commands = gateway.commands.map((reference): GatewayCommandContract => {
    const handler = requiredNode(nodes, reference.handler.nodeId, 'commandHandler', gateway.id);
    const command = requiredNode(nodes, reference.command.nodeId, 'command', gateway.id);
    const model = requiredNode(nodes, handler.model.nodeId, 'model', handler.id);
    if (!model.runtime) throw new Error(`Generated application gateway ${gateway.id} command ${command.id} has no model runtime.`);
    checkDatabase(model.runtime, `Gateway ${gateway.id} command`, model.id);
    // typecast: the runtime guard above establishes the model runtime required by generated command observation.
    return { handler, command, model: model as ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> } };
  });
  const hasActorQueries = queries.some(
    (query) => (query.actorBindings?.length ?? 0) > 0,
  );
  const commandAuthorityDatabases = new Set(commands.map(({ model }) => model.runtime.connectionEnvName));
  if (commandAuthorityDatabases.size > 1) {
    throw new Error(`Generated application gateway ${gateway.id} commands span multiple transactional authority databases. Bind one explicit AuthorizationAuthority database before exposing a cross-database command gateway.`);
  }
  const eventLog = commands.length > 0 || hasActorQueries
    ? gatewayEventLog(nodes, gateway.id, commands)
    : undefined;
  if ((commands.length > 0 || hasActorQueries) && !operationCatalog) {
    throw new Error(`Generated application gateway ${gateway.id} requires its compiled operation catalog.`);
  }
  if (hasActorQueries && !gatewayAuthorityDatabaseEnvironment(queries, commands, subscriptions)) {
    throw new Error(`Generated application gateway ${gateway.id} actor-backed queries require one transactional operation-authority database.`);
  }
  if (
    internalPlacementRoutes.length > 0
    && !gatewayAuthorityDatabaseEnvironment(queries, commands, subscriptions)
  ) {
    throw new Error(
      `Generated application gateway ${gateway.id} requires one transactional operation-authority database before it can receive internal placement invocations.`,
    );
  }
  if (eventLog) {
    const connectionSecret = objectConfig(eventLog.config?.connectionSecret);
    assertResourceNamespace(connectionSecret.namespace, gatewayNamespace, `Gateway ${gateway.id} EventLog Secret`);
  }
  for (const query of queries) {
    assertResolved(query.id, 'authorization', query.authorizationUnresolved);
    if (query.kubernetes) {
      for (const [property, callback] of kubernetesQueryCallbacks(query)) assertResolved(query.id, `Kubernetes ${property}`, callback.unresolved);
    } else if (query.search) {
      if (query.search.mode === 'source') {
        assertResolved(query.id, 'handler', query.handlerUnresolved);
      }
      if (!query.database) {
        throw new Error(
          `Generated application gateway ${gateway.id} search ${query.id} has no committed-change database.`,
        );
      }
      gatewaySearchContract(graph, query);
      checkDatabase(query.database, `gateway ${gateway.id}`, query.id);
    } else if (query.selection) {
      if (!query.database) throw new Error(`Generated application gateway ${gateway.id} selection query ${query.id} has no PostgreSQL snapshot authority.`);
      checkDatabase(query.database, `gateway ${gateway.id}`, query.id);
    } else {
      assertResolved(query.id, 'handler', query.handlerUnresolved);
      if (!query.database) throw new Error(`Generated application gateway ${gateway.id} query ${query.id} has no PostgreSQL or Kubernetes snapshot authority.`);
      checkDatabase(query.database, `gateway ${gateway.id}`, query.id);
    }
    if (query.projection) {
      if (query.projection.storage === 'online') {
        const online = gatewayOnlineProjectionContract(graph, query);
        const authentication = objectConfig(online.config.authentication);
        const passwordSecret = objectConfig(authentication.secret);
        assertResourceNamespace(passwordSecret.namespace, gatewayNamespace, `Gateway ${gateway.id} query ${query.id} Valkey password Secret`);
      } else {
        const analytical = gatewayAnalyticalProjectionContract(graph, query);
        const credentials = objectConfig(analytical.config.credentialsSecret);
        assertResourceNamespace(credentials.namespace, gatewayNamespace, `Gateway ${gateway.id} query ${query.id} ClickHouse credentials Secret`);
      }
    }
  }
  assertResourceNamespace(gateway.cursorSecret.namespace, gatewayNamespace, `Gateway ${gateway.id} cursor Secret`);
  const name = kubernetesName(`${graph.metadata.name}-${gateway.name}`);
  const artifactDir = queryGatewayArtifactDirectory(outDir, graph.metadata.name, gateway.name);
  if (connectionPlan && selectedApplicationImplementationPlanAuthority(graph) !== connectionPlan) {
    throw new Error(`Generated application gateway ${gateway.id} lost its selected Local database plan during preparation.`);
  }
  await mkdir(artifactDir, { recursive: true });
  const preserveGeneratedInputs = localDevQueryBodyArtifactSelection(graph) !== undefined;
  const writeGatewayCallback = (name: string, source: string, dependencies?: ApplicationHandlerDependencies) =>
    writeCallbackModule(artifactDir, name, source, dependencies, preserveGeneratedInputs);
  await markLocalDevQueryEmission('emission-preparation-callbacks');
  const closeIdentityPostgres = executionTarget === 'local' && commands.length > 0 && queries.some(query => query.database !== undefined);
  const managedCallbacks: { path: string; digest: string }[] = [];
  if (identityPrivateRuntime) {
    const modules = workflowPrivateProviderModules({ privateProviderEffects: identityPrivateRuntime.effects });
    await settleCompilerEmissions(Object.entries(modules),
      ([file, source]) => writeLocalDevReactiveGeneratedInput(join(artifactDir, file), source, preserveGeneratedInputs));
    if (closeIdentityPostgres) for (const provider of identityPrivateRuntime.effects.providers) {
      if (provider.provider.interface !== 'IdentityProvider') continue;
      for (const branch of provider.branches) for (const callback of branch.callbackRuntime?.callbacks ?? []) {
        const file = privateProviderCallbackModuleFile(provider.provider.id, branch.variant, callback.operation);
        const source = modules[file];
        if (source === undefined) throw new Error('GENERATED_IDENTITY_CALLBACK_MODULE_MISSING');
        managedCallbacks.push({ path: resolve(artifactDir, file), digest: createHash('sha256').update(source).digest('hex') });
      }
    }
  }
  const usesPrivateAuthentication = identityPrivateRuntime && gateway.authenticationOrigin === 'identity-provider';
  if (!usesPrivateAuthentication) {
    if (gateway.authenticationProfile) {
      await writeProfiledCallbackModule(artifactDir, 'authentication', gateway.authenticationProfile, preserveGeneratedInputs);
    } else if (gateway.authenticationSource) {
      await writeGatewayCallback('authentication', gateway.authenticationSource, gateway.authenticationDependencies);
    }
  }
  if (Object.keys(anonymousQueryContracts(graph.nodes.filter((node): node is ApplicationQueryNode => node.kind === 'query' && gateway.queries.some(ref => ref.nodeId === node.id)), operationCatalog)).length > 0
    || gateway.commands.some(reference => {
      const command = graph.nodes.find(node => node.id === reference.command.nodeId);
      return command?.kind === 'command' && operationCatalog?.operations.some(operation => operation.authority.anonymousAccess === true
        && operation.kind === 'model.create' && operation.transports.some(transport => transport.id === `${command.contract.name}.${command.contract.version}`));
    })) {
    // Workload bindings follow applicationGatewayUsesIdentityProvider; emitted
    // identity use outside it would start without the provider's runtime.
    if (!applicationGatewayUsesIdentityProvider(gateway)) {
      throw new Error(`Generated gateway ${gateway.id} admits anonymous operations through the IdentityProvider but neither authenticates nor checks readiness through it.`);
    }
    const optional = usesPrivateAuthentication ? {} : optionalQueryAuthentication(graph);
    if (optional.profile) await writeProfiledCallbackModule(artifactDir, 'optional-authentication', optional.profile, preserveGeneratedInputs);
    else if (optional.source) await writeGatewayCallback('optional-authentication', optional.source, optional.dependencies);
  }
  const approvalPagesHttp = !usesPrivateAuthentication && gatewayReceivesApprovalGatedOperations(internalPlacementRoutes, operationCatalog)
    ? gatewayCapturedIdentityHttp(graph, gateway) : undefined;
  if (approvalPagesHttp?.profile) await writeProfiledCallbackModule(artifactDir, 'identity-http', approvalPagesHttp.profile, preserveGeneratedInputs);
  else if (approvalPagesHttp?.source) await writeGatewayCallback('identity-http', approvalPagesHttp.source, approvalPagesHttp.dependencies);
  if (!identityPrivateRuntime && gateway.identityReadinessProfile) {
    await writeProfiledCallbackModule(
      artifactDir,
      'identity-readiness',
      gateway.identityReadinessProfile, preserveGeneratedInputs,
    );
  } else if (!identityPrivateRuntime && gateway.identityReadinessSource) {
    await writeGatewayCallback(
      'identity-readiness',
      gateway.identityReadinessSource,
      gateway.identityReadinessDependencies,
    );
  }
  if (gateway.authorizationReadinessSource) await writeGatewayCallback('authorization-readiness', gateway.authorizationReadinessSource, gateway.authorizationReadinessDependencies);
  if (commands.length > 0 && gateway.commandAuthorizationSource) await writeGatewayCommandAuthorizationModule(artifactDir, gateway.commandAuthorizationSource, gateway.commandAuthorizationDependencies, graph, preserveGeneratedInputs);
  for (const { subscription, stream } of subscriptions) {
    await writeGatewayCallback(callbackName(subscription.id, 'authorize'), subscription.authorizationSource, subscription.authorizationDependencies);
    if (!stream.signal) {
      await writeGatewayCallback(callbackName(stream.id, 'authorize-stream'), stream.authorizationSource, stream.authorizationDependencies);
    }
    if (stream.catalog?.predicateSource) {
      assertResolved(stream.id, 'catalog predicate', stream.catalog.predicateUnresolved);
      await writeGatewayCallback(callbackName(stream.id, 'catalog-predicate'), stream.catalog.predicateSource, stream.catalog.predicateDependencies);
    }
  }
  for (const source of catalogSourceAuthorizers) {
    await writeGatewayCallback(
      callbackName(source.id, 'catalog-source-authorize'),
      source.authorizationSource,
      source.authorizationDependencies,
    );
  }
  await markLocalDevQueryEmission('emission-preparation-queries');
  const members = executionTarget === 'local' && !packRetainedRuntime
    && (localQueryMemberEmissionSelected() || localDevReactiveBuildOwnerIdentity() !== undefined)
    ? localQueryCallbackMembers(queries)
    : [];
  const memberModules = members.map(query => localQueryCallbackModuleName(query.id));
  const memberSet = new Set(memberModules);
  const memberLinks: LocalQueryMemberLink[] | undefined = linkMembers
    && (externalMemberLinks || (!identityPrivateRuntime && !closeIdentityPostgres)) ? [] : undefined;
  await settleCompilerEmissions(queries, async query => {
    const directSearchQuery = Boolean(query.search && query.search.mode !== 'source');
    if (!directSearchQuery) {
      await writeQueryCallbackModule(artifactDir, callbackName(query.id, 'authorize'), query.authorizationSource, query.authorizationDependencies, query, graph, { nodeId: gateway.id, role: 'authorization' });
    }
    if (query.kubernetes) {
      for (const [property, callback] of kubernetesQueryCallbacks(query)) {
        await writeQueryCallbackModule(artifactDir, callbackName(query.id, kubernetesCallbackRole(property)), callback.source, callback.dependencies, query, graph, { nodeId: gateway.id, role: 'other' });
      }
    } else if (!directSearchQuery && !query.selection) {
      const module = callbackName(query.id, 'run');
      await writeQueryCallbackModule(artifactDir, module, query.handlerSource, query.handlerDependencies, query, graph,
        { nodeId: gateway.id, role: 'run', member: memberSet.has(module), ...(memberLinks ? { memberLinks, ...(externalMemberLinks ? { externalMemberLinks: true as const } : {}) } : {}) });
    }
  });
  if (memberLinks && memberLinks.length > 1) {
    memberLinks.sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  }
  if (members.length) {
    await writeLocalDevReactiveGeneratedInput(join(artifactDir, 'members.generated.ts'), localQueryMemberSource(members), preserveGeneratedInputs);
  }
  const entrypoint = join(artifactDir, 'gateway.generated.ts');
  const usesPrivateFiles = identityPrivateRuntime?.effects.providers.some(provider => provider.branches.some(({ runtime }) => runtime &&
    (runtime.credentials.length > 0 && nativePrivateCredentialCompilationActive()
      || runtime.configuration?.length && nativePrivateConfigurationCompilationActive()
        && privateConfiguration?.some(proof => proof.implementationId === provider.implementationId))));
  const privateProviderFileModule = usesPrivateFiles ? await prepareFileModule?.() : undefined;
  const requiredNativeEnvironment = createApplicationRequiredNativeEnvironment();
  await markLocalDevQueryEmission('emission-preparation-entry');
  await writeLocalDevReactiveGeneratedInput(entrypoint, generatedGatewaySource(
    graph,
    gateway,
    queries,
    commands,
    subscriptions,
    operationCatalog,
    eventLog,
    internalPlacementRoutes,
    executionTarget,
    requiredNativeEnvironment,
    identityPrivateRuntime,
    privateProviderFileModule !== undefined,
    memberSet,
  ), preserveGeneratedInputs);
  await markLocalDevQueryEmission('emission-preparation-resources');
  const privateResources = workflowPrivateProviderResources({
    ...(identityPrivateRuntime ? { privateProviderEffects: identityPrivateRuntime.effects } : {}),
    worker: { id: gateway.id }, namespace: gatewayNamespace,
    executionTarget,
    ...(privateConfiguration ? { privateConfiguration } : {}),
  });
  return {
    graph,
    executionTarget,
    localDevBuild: executionTarget === 'local',
    applicationEntrypoint,
    packRetainedRuntime,
    graphName: graph.metadata.name, name, nodeId: gateway.id, kind: 'queryGateway', namespace: gatewayNamespace,
    ...(executionTarget === 'local' ? { requiredNativeEnvironment: requiredNativeEnvironment.manifest() } : {}),
    databaseConsumerNodeIds: [...new Set([
      ...privateProviderDatabaseConsumerNodeIds(identityPrivateRuntime?.effects),
      ...queries.filter(query => query.database).map(query => query.id),
      ...queries.flatMap(query => query.reads.map(reference => nodes.get(reference.model.nodeId))).filter((node): node is ApplicationModelNode => node?.kind === 'model' && node.runtime !== undefined).map(model => model.id),
      ...commands.map(({ model }) => model.id),
      ...subscriptions.map(({ stream }) => stream.id),
    ])].sort(),
    ...(closeIdentityPostgres ? { closedIdentityPostgres: { profileDirectory: resolve(artifactDir), managedCallbacks } } : {}),
    image: gateway.deployment.image || DEFAULT_NODE_IMAGE,
    replicas: applicationGraphNumberValue(gateway.deployment.replicas) ?? 1,
    port: gateway.deployment.port, entrypoint, artifactDir,
    ...((gateway.deployment.workingSetMiB ?? (queries.length + commands.length + subscriptions.length >= 24 ? 512 : undefined)) !== undefined
      ? { workingSetMiB: gateway.deployment.workingSetMiB ?? 512 }
      : {}),
    ...(gateway.deployment.memoryRequestMiB !== undefined
      ? { memoryRequestMiB: gateway.deployment.memoryRequestMiB }
      : {}),
    ...(gateway.deployment.resources !== undefined
      ? { resources: gateway.deployment.resources }
      : {}),
    ...(memberModules.length ? { memberModules } : {}),
    ...(memberLinks?.length ? { memberLinks, ...(externalMemberLinks ? { externalMemberLinks: true as const } : {}) } : {}),
    ...(privateProviderFileModule ? { privateProviderFileModule } : {}),
    privateProviderResources: privateResources,
    env: generatedContainerEnvironment(`Generated query gateway ${gateway.id}`, [
      ['the gateway runtime', gatewayEnvironment(
        graph,
        gateway,
        queries,
        commands,
        subscriptions,
        eventLog,
        internalPlacementRoutes.length > 0,
        // A private identity provider bound to the deployment profile resolves to the
        // selected assembly variant, so the gateway names the same variant.
        identityPrivateRuntime?.effects.providers.some(provider => provider.selectedBy === 'deployment.profile')
          ? selectedApplicationProfileAuthority(graph)
          : undefined,
      )],
      ['its private providers', privateResources.environment],
      ...(uniqueGatewayObjectStores(graph, gateway, queries).length > 0
        ? [['its read-only object storage', applicationObjectStorageEnvironment(
            graph,
            gatewayNamespace,
            `Generated query gateway ${gateway.id}`,
          )] as const]
        : []),
      // The selected Ory connection, as an HTTP server receives it: the gateway's identity readiness reads it at startup.
      ['its identity connection', executionTarget === 'kubernetes' && applicationGatewayUsesIdentityProvider(gateway) ? applicationIdentityEnvironment(graph) : []],
    ]),
    caCertificates: gatewaySearchCaCertificates(
      graph,
      queries,
      gatewayNamespace,
    ),
    permissions: gatewayKubernetesPermissions(queries, gatewayNamespace),
  };
}

async function emitProjection(graph: ApplicationGraph, projection: ApplicationProjectionNode, outDir: string, applicationEntrypoint: string, packRetainedRuntime = false, executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes'): Promise<GeneratedApplicationReactiveArtifact> {
  assertResolved(projection.id, 'handler', projection.handlerUnresolved);
  const nodes = graphNodes(graph);
  const stream = requiredNode(nodes, projection.source.nodeId, 'stream', projection.id);
  assertResolved(stream.id, 'partition', stream.partitionUnresolved);
  assertResolved(stream.id, 'authorization', stream.authorizationUnresolved);
  if (stream.catalog?.predicateSource) {
    assertResolved(stream.id, 'catalog predicate', stream.catalog.predicateUnresolved);
  }
  const provider = requiredProvider(nodes, projection.provider.nodeId, projection.id);
  if (projection.storage === 'online' || projection.online) return emitOnlineProjection(graph, projection, stream, provider, outDir, applicationEntrypoint, packRetainedRuntime, executionTarget);
  const config = clickHouseAnalyticalProviderConfig(
    provider,
    applicationGraphStringValue(stream.database.secretNamespace)
      || applicationGraphStringValue(graph.metadata.namespace)
      || 'default',
    `Generated analytical projection ${projection.id}`,
  );
  const namespace = applicationGraphStringValue(config.namespace) || applicationGraphStringValue(stream.database.secretNamespace) || applicationGraphStringValue(graph.metadata.namespace) || 'default';
  assertReactiveDatabaseConnection(graph, stream.database, namespace, `projection ${projection.id}`, executionTarget, stream.id);
  const credentials = objectConfig(config.credentialsSecret);
  assertResourceNamespace(credentials.namespace, namespace, `Projection ${projection.id} ClickHouse credentials Secret`);
  const name = kubernetesName(`${graph.metadata.name}-${projection.name}`);
  const artifactDir = join(outDir, name);
  await mkdir(artifactDir, { recursive: true });
  await writeCallbackModule(artifactDir, 'project', projection.handlerSource, projection.handlerDependencies);
  if (stream.catalog?.predicateSource) await writeCallbackModule(artifactDir, 'catalog-predicate', stream.catalog.predicateSource, stream.catalog.predicateDependencies);
  const entrypoint = join(artifactDir, 'projection.generated.ts');
  await writeGeneratedBuildInput(entrypoint, generatedProjectionSource(projection, stream, provider));
  const env = projectionEnvironment(stream, config);
  const includeWhen = applicationGraphBooleanCondition(config.enabled);
  return bundleReactive({
    graph,
    executionTarget,
    applicationEntrypoint,
    packRetainedRuntime,
    graphName: graph.metadata.name,
    name,
    nodeId: projection.id,
    databaseConsumerNodeIds: [stream.id],
    kind: 'projectionWorker',
    namespace,
    image: DEFAULT_NODE_IMAGE,
    replicas: 1,
    port: 8080,
    entrypoint,
    artifactDir,
    env,
    ...(includeWhen !== undefined ? { includeWhen } : {}),
  });
}

async function emitOnlineProjection(
  graph: ApplicationGraph,
  projection: ApplicationProjectionNode,
  stream: ApplicationStreamNode,
  provider: ApplicationProviderNode,
  outDir: string,
  applicationEntrypoint: string,
  packRetainedRuntime = false,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
): Promise<GeneratedApplicationReactiveArtifact> {
  if (!projection.online) throw new Error(`Generated online projection ${projection.id} is missing its online semantics.`);
  if (provider.interface !== 'IndexStore' || provider.implementation !== 'valkey') throw new Error(`Generated online projection ${projection.id} requires one Valkey-compatible IndexStore provider.`);
  for (const [label, unresolved] of [
    ['partition', projection.online.partitionUnresolved], ['key', projection.online.keyUnresolved],
    ['score', projection.online.scoreUnresolved], ['value', projection.online.valueUnresolved],
    ['remove', projection.online.removeUnresolved],
  ] as const) assertResolved(projection.id, label, unresolved);
  const config = objectConfig(provider.config?.indexStore);
  const namespace = applicationGraphStringValue(config.namespace) || applicationGraphStringValue(stream.database.secretNamespace) || applicationGraphStringValue(graph.metadata.namespace) || 'default';
  assertReactiveDatabaseConnection(graph, stream.database, namespace, `online projection ${projection.id}`, executionTarget, stream.id);
  const authentication = objectConfig(config.authentication);
  const passwordSecret = objectConfig(authentication.secret);
  assertResourceNamespace(passwordSecret.namespace, namespace, `Online projection ${projection.id} Valkey password Secret`);
  const name = kubernetesName(`${graph.metadata.name}-${projection.name}`);
  const artifactDir = join(outDir, name);
  await mkdir(artifactDir, { recursive: true });
  await writeCallbackModule(artifactDir, 'project', projection.handlerSource, projection.handlerDependencies);
  if (stream.catalog?.predicateSource) await writeCallbackModule(artifactDir, 'catalog-predicate', stream.catalog.predicateSource, stream.catalog.predicateDependencies);
  await writeCallbackModule(artifactDir, 'partition', projection.online.partitionSource, projection.online.partitionDependencies);
  await writeCallbackModule(artifactDir, 'key', projection.online.keySource, projection.online.keyDependencies);
  await writeCallbackModule(artifactDir, 'score', projection.online.scoreSource, projection.online.scoreDependencies);
  await writeCallbackModule(artifactDir, 'value', projection.online.valueSource, projection.online.valueDependencies);
  if (projection.online.removeSource) await writeCallbackModule(artifactDir, 'remove', projection.online.removeSource, projection.online.removeDependencies);
  const entrypoint = join(artifactDir, 'projection.generated.ts');
  await writeGeneratedBuildInput(entrypoint, generatedValkeyProjectionSource(graph.metadata.name, projection, stream, config));
  const environment = onlineProjectionEnvironment(stream, authentication, config, graph.metadata.name);
  return bundleReactive({ graph, executionTarget, applicationEntrypoint, packRetainedRuntime, graphName: graph.metadata.name, name, nodeId: projection.id, databaseConsumerNodeIds: [stream.id], kind: 'projectionWorker', namespace, image: DEFAULT_NODE_IMAGE, replicas: 1, port: 8080, entrypoint, artifactDir, env: environment });
}

async function emitSearchProjection(
  graph: ApplicationGraph,
  work: SearchProjectionWorkItem,
  outDir: string,
  applicationEntrypoint: string,
  packRetainedRuntime = false,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
): Promise<GeneratedApplicationReactiveArtifact> {
  const database = work.contract.query.database;
  if (!database) {
    throw new Error(
      `Generated search projection ${work.contract.index.id} has no committed-change database.`,
    );
  }
  assertReactiveDatabaseConnection(
    graph, database,
    work.namespace,
    `search projection ${work.contract.index.id}`,
    executionTarget, work.contract.query.id,
  );
  const name = kubernetesName(
    `${graph.metadata.name}-${work.contract.index.name}-search`,
  );
  const artifactDir = join(outDir, name);
  await mkdir(artifactDir, { recursive: true });
  const entrypoint = join(artifactDir, 'search-projection.generated.ts');
  const requiredNativeEnvironment = createApplicationRequiredNativeEnvironment();
  await writeGeneratedBuildInput(entrypoint, generatedSearchProjectionSource(work.contract, executionTarget, requiredNativeEnvironment));
  return bundleReactive({
    graph,
    executionTarget,
    applicationEntrypoint,
    packRetainedRuntime,
    graphName: graph.metadata.name,
    name,
    nodeId: work.contract.index.id,
    ...(executionTarget === 'local' && requiredNativeEnvironment.manifest().environmentNames.length > 0 ? { requiredNativeEnvironment: requiredNativeEnvironment.manifest() } : {}),
    databaseConsumerNodeIds: [work.contract.query.id],
    kind: 'searchProjectionWorker',
    namespace: work.namespace,
    image: DEFAULT_NODE_IMAGE,
    replicas: 1,
    port: 8080,
    entrypoint,
    artifactDir,
    env: searchProjectionEnvironment(work),
    caCertificates: searchCaCertificates(
      work.contract,
      work.namespace,
    ),
  });
}

const defaultStreamProcessorGroupName = 'reactions';

/**
 * Resolve each stream processor's effective process group on Local & Kubernetes.
 * Raw graph nodes keep `processorGroup === undefined` for explicit layouts; during
 * emission, compatible ungrouped handlers share one default processor group
 * (`reactions`), matching model command processors and workflow worker groups.
 * Handlers with custom overrides or incompatible workflow credentials stay
 * isolated (or share a separate compatible bucket) instead of conflicting.
 */
export function resolveEffectiveStreamProcessorGroups(
  graph: ApplicationGraph,
  processors: readonly ApplicationStreamProcessorNode[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): ReadonlyMap<string, string> {
  const assigned = new Map<string, string>();
  const explicitGroups = new Set<string>();
  const ungrouped: ApplicationStreamProcessorNode[] = [];
  for (const processor of processors) {
    if (processor.processorGroup !== undefined) {
      assigned.set(processor.id, processor.processorGroup);
      explicitGroups.add(processor.processorGroup);
    } else {
      ungrouped.push(processor);
    }
  }
  if ((executionTarget !== 'kubernetes' && executionTarget !== 'local') || ungrouped.length < 2) {
    return assigned;
  }
  const nodes = graphNodes(graph);
  const baseKeyFor = (processor: ApplicationStreamProcessorNode): string => {
    const namespace = applicationGraphStringValue(processor.database?.secretNamespace)
      || applicationGraphStringValue(graph.metadata.namespace)
      || 'default';
    const workflowProviderId = processor.workflowEngine?.nodeId;
    const workflowProvider = workflowProviderId ? nodes.get(workflowProviderId) : undefined;
    const workflowEnabled = workflowProvider?.kind === 'provider'
      ? workflowProvider.config?.enabled
      : undefined;
    const includeWhen = applicationGraphAllConditions(processor.enabled, workflowEnabled) ?? null;
    const deployment = Object.fromEntries(
      Object.entries(processor.deployment ?? {}).filter(
        ([key]) => key !== 'concurrency' && key !== 'maxAckPending',
      ),
    );
    return canonicalJsonV1String({
      namespace,
      image: processor.runtimeImage ?? DEFAULT_NODE_IMAGE,
      replicas: processor.deployment?.replicas,
      includeWhen,
      deployment,
    }, canonicalJsonCompatibleV1Policy);
  };
  const tokenKeyFor = (processor: ApplicationStreamProcessorNode): string | undefined => {
    const workflowProviderId = processor.workflowEngine?.nodeId;
    const workflowProvider = workflowProviderId ? nodes.get(workflowProviderId) : undefined;
    if (!workflowProvider || workflowProvider.kind !== 'provider') return undefined;
    if (workflowProvider.implementation === 'rivet-workflows') return undefined;
    const config = workflowProvider.config ?? {};
    const engineName = kubernetesName(stringConfig(config.name) || 'archimancy-hatchet');
    const worker = objectConfig(config.workerTokenSecret);
    return JSON.stringify({
      secretName: applicationGraphStringValue(worker.name)
        || (config.provision === false ? `${engineName}-worker` : 'hatchet-client-config'),
      key: stringConfig(config.tokenKey)
        || (applicationGraphStringValue(worker.name) || config.provision !== false ? 'HATCHET_CLIENT_TOKEN' : 'token'),
    });
  };

  // Group by shared process properties first, then split only when two non-empty
  // workflow tokens disagree (tokenless handlers share the primary token bucket).
  const byBaseKey = new Map<string, ApplicationStreamProcessorNode[]>();
  for (const processor of [...ungrouped].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)) {
    const key = baseKeyFor(processor);
    byBaseKey.set(key, [...(byBaseKey.get(key) ?? []), processor]);
  }
  const buckets: { readonly key: string; readonly members: readonly ApplicationStreamProcessorNode[] }[] = [];
  for (const [baseKey, members] of byBaseKey) {
    const byToken = new Map<string, ApplicationStreamProcessorNode[]>();
    const tokenless: ApplicationStreamProcessorNode[] = [];
    for (const member of members) {
      const token = tokenKeyFor(member);
      if (token === undefined) tokenless.push(member);
      else byToken.set(token, [...(byToken.get(token) ?? []), member]);
    }
    if (byToken.size <= 1) {
      const groupMembers = [...members];
      if (groupMembers.length >= 2) buckets.push({ key: baseKey, members: groupMembers });
      continue;
    }
    const tokenBuckets = [...byToken.entries()].sort((left, right) => {
      if (right[1].length !== left[1].length) return right[1].length - left[1].length;
      return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0;
    });
    const [primaryToken, primaryMembers] = tokenBuckets[0]!;
    const mergedPrimary = [...primaryMembers, ...tokenless].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    if (mergedPrimary.length >= 2) buckets.push({ key: `${baseKey}|token=${primaryToken}`, members: mergedPrimary });
    for (const [token, tokenMembers] of tokenBuckets.slice(1)) {
      if (tokenMembers.length >= 2) buckets.push({ key: `${baseKey}|token=${token}`, members: tokenMembers });
    }
  }
  buckets.sort((left, right) => {
    if (right.members.length !== left.members.length) return right.members.length - left.members.length;
    const leftId = left.members[0]?.id ?? '';
    const rightId = right.members[0]?.id ?? '';
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  const usedNames = new Set(explicitGroups);
  for (const [index, bucket] of buckets.entries()) {
    let groupName: string;
    if (index === 0) {
      groupName = !usedNames.has(defaultStreamProcessorGroupName)
        ? defaultStreamProcessorGroupName
        : `${defaultStreamProcessorGroupName}-default`;
    } else {
      const suffix = createHash('sha256').update(bucket.key).digest('hex').slice(0, 8);
      groupName = `${defaultStreamProcessorGroupName}-${suffix}`;
    }
    while (usedNames.has(groupName)) {
      groupName = `${groupName}-${createHash('sha256').update(`${bucket.key}:${groupName}`).digest('hex').slice(0, 4)}`;
    }
    usedNames.add(groupName);
    for (const member of bucket.members) assigned.set(member.id, groupName);
  }
  return assigned;
}

async function emitStreamProcessorBatch(graph: ApplicationGraph, processors: readonly ApplicationStreamProcessorNode[],
  operationCatalog: ApplicationOperationCatalog, workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
  outDir: string, applicationEntrypoint: string, executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  packRetainedRuntime: boolean, privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
  effectiveGroupsOverride?: ReadonlyMap<string, string>): Promise<readonly GeneratedApplicationReactiveArtifact[]> {
  const effectiveGroups = effectiveGroupsOverride ?? resolveEffectiveStreamProcessorGroups(graph, processors, executionTarget);
  // A processor group is one artifact: its directory holds each member's runtime.
  const groupOf = (processor: ApplicationStreamProcessorNode) => effectiveGroups.get(processor.id);
  const groupDirectory = (processor: ApplicationStreamProcessorNode) => {
    const group = groupOf(processor);
    return group === undefined ? undefined : streamProcessorGroupName(graph, group);
  };
  await withCompilerEmissionBoundary('reactive-stream-layout', async () => {
    const paths = [...processors.map(processor => resolve(outDir, groupDirectory(processor) ?? kubernetesName(`${graph.metadata.name}-${processor.name}`),
      groupDirectory(processor) ? join('members', kubernetesName(processor.name)) : '', 'runtime.mjs')),
    ...new Set(processors.flatMap(processor => { const group = groupDirectory(processor); return group ? [resolve(outDir, group, 'runtime.mjs')] : []; }))];
    if (new Set(paths).size !== paths.length) throw new Error('REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION');
  });
  // Join every source preparation before failure or build; never queue a
  // bundle promise that waits for a flush after its own settlement barrier.
  const memo = localGeneratedArtifactMemo(applicationEntrypoint, executionTarget);
  const prepared = await settleCompilerEmissions(processors, async processor => {
    const effectiveGroup = groupOf(processor);
    const prepare = () => prepareStreamProcessor(graph, processor, operationCatalog, workloadAuthority, outDir,
      applicationEntrypoint, executionTarget, packRetainedRuntime, groupDirectory(processor), privateConfiguration, effectiveGroup);
    if (memo && (effectiveGroup !== undefined || !packRetainedRuntime)) return collectGeneratedBuildInputs(prepare);
    return { value: await prepare(), inputs: [] as readonly GeneratedBuildInput[] };
  });
  const groups = new Map<string, { readonly processor: ApplicationStreamProcessorNode; readonly options: BundleReactiveOptions;
    readonly inputs: readonly GeneratedBuildInput[] }[]>();
  processors.forEach((processor, index) => {
    const entry = prepared[index];
    const effectiveGroup = groupOf(processor);
    if (effectiveGroup === undefined || !entry) return;
    groups.set(effectiveGroup, [...(groups.get(effectiveGroup) ?? []),
      { processor, options: entry.value, inputs: entry.inputs }]);
  });
  const single = prepared.filter((_, index) => {
    const processor = processors[index];
    return processor !== undefined && groupOf(processor) === undefined;
  });
  return [
    // A warm body owner keeps the per-target byte memo; any other emission
    // bundles every single processor in one pass.
    ...single.length ? await withCompilerEmissionBoundary('reactive-stream-batch', () => memo && !packRetainedRuntime && localDevReactiveBuildOwnerIdentity()
      ? settleCompilerEmissions(single, ({ value, inputs }) => bundleReactive(value, (target, options, metadataPlugin) => memo({
        target, options, metadataPlugin, generatedInputs: inputs, layout: { family: 'reactive', generatedEntry: 'stream-processor.generated.ts' },
      })))
      : bundleReactiveBatch(single.map(entry => entry.value), outDir)) : [],
    ...await withCompilerEmissionBoundary('reactive-stream-batch', () => settleCompilerEmissions([...groups].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
      ([group, members]) => bundleStreamProcessorGroup(graph, group, members, outDir, memo))),
  ];
}

function streamProcessorGroupName(graph: ApplicationGraph, group: string): string {
  return kubernetesName(`${graph.metadata.name}-${group}`);
}

function streamProcessorGroupNodeId(group: string): string {
  return `streamProcessorGroup.${group}`;
}

/** The members share one Deployment/Pod and process, so they must agree on everything outside the handler. */
function assertStreamProcessorGroupCompatible(group: string, members: readonly BundleReactiveOptions[]): void {
  // Concurrency and the delivery window stay per handler; everything else is the shared process's.
  const shared = (options: BundleReactiveOptions) => canonicalJsonV1String({ namespace: options.namespace, image: options.image,
    replicas: options.replicas, includeWhen: options.includeWhen ?? null,
    deployment: Object.fromEntries(Object.entries(options.processorDeployment ?? {}).filter(([key]) => key !== 'concurrency' && key !== 'maxAckPending')) },
  canonicalJsonCompatibleV1Policy);
  const first = members[0];
  if (!first || members.some(member => shared(member) !== shared(first))) {
    throw new Error(`Stream processor group ${group} members must share namespace, image, replicas, enablement, resources, node selector and disruption policy; they run as one process.`);
  }
  const tokens = new Set(members.flatMap(member => member.workflowToken ? [JSON.stringify(member.workflowToken)] : []));
  if (tokens.size > 1) throw new Error(`Stream processor group ${group} members use different workflow credentials; split the group.`);
}

function defaultSingleHandlerProcessorResources(
  resources: BundleReactiveOptions['processorDeployment'] extends infer T
    ? T extends { readonly resources?: infer R } ? R : never
    : never,
): boolean {
  if (!resources) return false;
  return resources.requests?.cpu === '15m'
    && resources.requests?.memory === '512Mi'
    && resources.limits?.cpu === '1'
    && resources.limits?.memory === '1024Mi'
    && Object.keys(resources.requests).length === 2
    && Object.keys(resources.limits).length === 2;
}

/** Whether an implicitly grouped stream processor should drop the single-handler
 * framework default resources so `generatedStreamProcessorGroupResources` sizes
 * the consolidated process from its isolate count instead of capping it at 1024Mi. */
export function shouldUseDefaultGroupResources(
  processorDeployment: BundleReactiveOptions['processorDeployment'],
  implicitlyGrouped: boolean,
): boolean {
  return Boolean(
    processorDeployment
    && implicitlyGrouped
    && defaultSingleHandlerProcessorResources(processorDeployment.resources),
  );
}

/**
 * One process for a named group: a host entry and each member's own generated
 * runtime, bundled together as one artifact whose module closure holds them all.
 * Each member's variables are scoped (`applicationScopedEnvironmentName`), so
 * members keep their own database connections, roles and controls.
 */
async function bundleStreamProcessorGroup(graph: ApplicationGraph, group: string,
  members: readonly { readonly processor: ApplicationStreamProcessorNode; readonly options: BundleReactiveOptions;
    readonly inputs: readonly GeneratedBuildInput[] }[],
  outDir: string, memo: ReturnType<typeof localGeneratedArtifactMemo>): Promise<GeneratedApplicationReactiveArtifact> {
  const memberOptions = members.map(member => member.options);
  assertStreamProcessorGroupCompatible(group, memberOptions);
  const first = memberOptions[0];
  if (!first) throw new Error('REACTIVE_RUNTIME_BATCH_EMPTY');
  const name = streamProcessorGroupName(graph, group);
  const artifactDir = join(outDir, name);
  const scoped = members.map(({ processor, options }) => ({ processor, options, scope: applicationEnvironmentScope(processor.id),
    directory: kubernetesName(processor.name) })).sort((left, right) => left.processor.id < right.processor.id ? -1 : left.processor.id > right.processor.id ? 1 : 0);
  const entrypoint = join(artifactDir, 'group.generated.ts');
  const launcher = await writeGeneratedBuildInput(entrypoint, `import { runApplicationStreamProcessorGroup } from '@archimancy/archimancy/stream-worker-runtime';
await runApplicationStreamProcessorGroup({ group: ${JSON.stringify(group)}, members: [
${scoped.map(member => `  { name: ${JSON.stringify(member.processor.name)}, module: new URL(${JSON.stringify(`./members/${member.directory}/runtime.mjs`)}, import.meta.url), environmentPrefix: ${JSON.stringify(applicationScopedEnvironmentPrefix(member.scope))} },`).join('\n')}
] });
`);
  const entries = [{ in: entrypoint, out: 'runtime' },
    ...scoped.map(member => ({ in: member.options.entrypoint, out: `members/${member.directory}/runtime` }))];
  await markLocalDevQueryEmission('emission-bundling');
  const dependencies = await generatedReactiveDependencies(first.applicationEntrypoint, entries.map(entry => entry.in));
  const metadata = handlerSourceMetadataPlugin(first.applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: graph });
  const options = {
    ...generatedNodeBundleOptions({ lineLimit: 160, nodePaths: dependencies.nodePaths }),
    entryPoints: entries, outdir: artifactDir, outExtension: { '.js': '.mjs' }, splitting: false,
    format: 'esm', metafile: true,
    plugins: [closedQueryPostgresPlugin(), metadata, nativeRuntimePackagePlugin(first.executionTarget, first.applicationEntrypoint, true),
      hatchetSingleFileHeartbeatPlugin(), archimancyWorkspaceSourcePlugin(), dependencies.plugin],
  } satisfies BuildOptions & { readonly metafile: true };
  const cached = await memo?.({ options, target: name, metadataPlugin: metadata, generatedInputs: [launcher, ...members.flatMap(member => member.inputs)],
    layout: { family: 'reactive', generatedEntry: 'group.generated.ts' } });
  const result = cached ?? await buildReactive(options, graph, first.applicationEntrypoint, memberOptions.every(member => member.localDevBuild === true));
  const endpoints = new Map(memberOptions.flatMap(member => member.runtimeEndpoints ?? []).map(endpoint => [endpoint.environmentName, endpoint]));
  const processGroupMembers = scoped.map(member => ({ nodeId: member.processor.id, scope: member.scope,
    databaseConsumerNodeIds: [...(member.options.databaseConsumerNodeIds ?? [])],
    ...(member.options.requiredNativeEnvironment ? { requiredNativeEnvironment: member.options.requiredNativeEnvironment } : {}) }));
  const workflowToken = memberOptions.find(member => member.workflowToken)?.workflowToken;
  const privateResources = memberOptions.flatMap(member => member.privateProviderResources ? [member.privateProviderResources] : []);
  const implicitlyGrouped = members.every(({ processor }) => processor.processorGroup === undefined);
  const layoutStreamRequestOverride = members.some(({ processor }) => processor.layout?.kind === 'streams');
  const useDefaultGroupResources = shouldUseDefaultGroupResources(
    first.processorDeployment,
    implicitlyGrouped,
  );
  return withCompilerEmissionBoundary('reactive-stream-artifact', () => finishReactive({
    graph, executionTarget: first.executionTarget, ...(first.localDevBuild ? { localDevBuild: true } : {}), applicationEntrypoint: first.applicationEntrypoint,
    // The group's closure container already carries every member module.
    packRetainedRuntime: false,
    graphName: graph.metadata.name, name, nodeId: streamProcessorGroupNodeId(group), kind: 'streamProcessorWorker',
    namespace: first.namespace, image: first.image, replicas: first.replicas, port: first.port,
    ...(first.processorDeployment ? { processorDeployment: first.processorDeployment } : {}),
    ...(useDefaultGroupResources ? { useDefaultGroupResources: true } : {}),
    ...(layoutStreamRequestOverride ? { layoutStreamRequestOverride: true } : {}),
    ...(first.includeWhen !== undefined ? { includeWhen: first.includeWhen } : {}),
    ...(workflowToken ? { workflowToken } : {}),
    ...(privateResources.length ? { privateProviderResources: {
      // Each member's private environment is included in the scoped env below.
      environment: [],
      mounts: uniqueEnvironment(privateResources.flatMap(resources => resources.mounts)),
      volumes: uniqueEnvironment(privateResources.flatMap(resources => resources.volumes)),
    } } : {}),
    entrypoint, artifactDir,
    env: scoped.flatMap(member => member.options.env.map(entry => ({ ...entry, name: applicationScopedEnvironmentName(member.scope, String(entry.name)) }))),
    databaseConsumerNodeIds: [...new Set(processGroupMembers.flatMap(member => member.databaseConsumerNodeIds))].sort(),
    ...(endpoints.size ? { runtimeEndpoints: [...endpoints.values()].sort((left, right) => left.environmentName < right.environmentName ? -1 : 1) } : {}),
    executionNodeIds: processGroupMembers.map(member => member.nodeId),
    processGroupMembers,
  }, result.metafile, artifactDir, cached?.inputFingerprint));
}

async function bundleReactiveBatch(prepared: readonly BundleReactiveOptions[], outDir: string): Promise<readonly GeneratedApplicationReactiveArtifact[]> {
  const first = prepared[0];
  if (!first) return [];
  if (prepared.some(entry => entry.graph !== first.graph || entry.executionTarget !== first.executionTarget || entry.applicationEntrypoint !== first.applicationEntrypoint)) {
    throw new Error('REACTIVE_RUNTIME_BATCH_GENERATION_MISMATCH');
  }
  const local = prepared.every(entry => entry.localDevBuild === true);
  const plugins = async (entries: readonly BundleReactiveOptions[]) => {
    const dependencies = await generatedReactiveDependencies(first.applicationEntrypoint, entries.map(entry => entry.entrypoint));
    return { nodePaths: dependencies.nodePaths, plugins: [closedQueryPostgresPlugin(),
      nativeRuntimePackagePlugin(first.executionTarget, first.applicationEntrypoint, true),
      handlerSourceMetadataPlugin(first.applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: first.graph }),
      hatchetSingleFileHeartbeatPlugin(), archimancyWorkspaceSourcePlugin(), dependencies.plugin] };
  };
  const options = generatedNodeBundleOptions({ lineLimit: 160 });
  const finish = (entry: BundleReactiveOptions, metafile: Metafile) => entry.kind === 'streamProcessorWorker'
    ? withCompilerEmissionBoundary('reactive-stream-artifact', () => finishReactive(entry, metafile, outDir))
    : finishReactive(entry, metafile, outDir);
  if (localDevReactiveBuildBatchSize(local) !== 1) {
    // Every worker of the batch in one bundling pass. Code they share, and
    // each lazily imported module, is emitted once under the shared chunk
    // directory; a workload carries its entry and the chunks it can load.
    await markLocalDevQueryEmission('emission-bundling');
    const { members } = await buildRuntimeEntryGroup({ ...options, ...await plugins(prepared) }, resolve(outDir),
      prepared.map(entry => ({ input: resolve(entry.entrypoint), output: resolve(entry.artifactDir, 'runtime.mjs') })),
      group => buildReactive(group, first.graph, first.applicationEntrypoint, false));
    return settleCompilerEmissions(prepared, entry => {
      const member = members[prepared.indexOf(entry)];
      if (!member) throw new Error('REACTIVE_RUNTIME_BATCH_OUTPUT_UNEXPECTED');
      return finish({ ...entry, packRetainedRuntime: false }, member.metafile);
    });
  }
  // A warm body owner keeps one context per artifact so an affected-only
  // rebuild selects the same standalone build as its initial emission.
  const artifacts: GeneratedApplicationReactiveArtifact[] = [];
  for (const entry of prepared) {
    await markLocalDevQueryEmission('emission-bundling');
    const sourcePath = join(entry.artifactDir, 'runtime.mjs');
    const result = await buildReactive({ ...options, ...await plugins([entry]), format: 'esm', metafile: true,
      entryPoints: [{ in: entry.entrypoint, out: `${entry.name}/runtime` }], outdir: outDir, outExtension: { '.js': '.mjs' } },
    entry.graph, entry.applicationEntrypoint, entry.localDevBuild === true);
    artifacts.push(await finish(entry, standaloneEntryMetafile(result.metafile, entry.entrypoint, sourcePath, `${sourcePath}.map`,
      await realpath(entry.entrypoint))));
  }
  return artifacts;
}

async function streamProcessorPreparationContracts(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operationCatalog: ApplicationOperationCatalog,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
) {
  assertResolved(processor.id, 'handler', processor.handlerUnresolved);
  if (processor.processorGroup !== undefined && executionTarget !== 'kubernetes' && executionTarget !== 'local') {
    throw new Error('Stream processor groups run on Local and Kubernetes; the selected AWS profile runs each stream processor as its own workload.');
  }
  if (processor.processorGroup !== undefined
    && !/^[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?$/.test(processor.processorGroup)) {
    throw new Error('Stream processor group must be a valid lowercase Kubernetes name.');
  }
  if (executionTarget === 'local') {
    const concurrency = processor.deployment.concurrency;
    const maxAckPending = processor.deployment.maxAckPending;
    if (typeof concurrency !== 'number' || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64
      || typeof maxAckPending !== 'number' || !Number.isSafeInteger(maxAckPending)
      || maxAckPending < concurrency || maxAckPending > 65536) {
      const id = typeof processor.id === 'string' ? processor.id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?') : '<invalid>';
      const display = (value: unknown) => typeof value === 'number' ? String(value) : typeof value;
      throw new Error(`Local stream processor concurrency and maxAckPending must be concretely selected within runtime bounds: processor=${id}; concurrency=${display(concurrency)}; maxAckPending=${display(maxAckPending)}; concurrencyRange=1..64; maxAckPendingRange=concurrency..65536.`);
    }
  }
  const nodes = graphNodes(graph);
  const stream = requiredNode(nodes, processor.source.nodeId, 'stream', processor.id);
  assertResolved(stream.id, 'partition', stream.partitionUnresolved);
  assertResolved(stream.id, 'authorization', stream.authorizationUnresolved);
  const namespace = applicationGraphStringValue(processor.database.secretNamespace) || applicationGraphStringValue(graph.metadata.namespace) || 'default';
  assertReactiveDatabaseConnection(graph, processor.database, namespace, `stream processor ${processor.id}`, executionTarget, processor.id);
  const workflow = streamProcessorWorkflowContract(graph, processor, namespace, executionTarget);
  const operations = streamProcessorOperationContracts(
    graph,
    processor,
    operationCatalog,
  );
  const queries = streamProcessorQueryContracts(graph, processor);
  const actorInvocationBoundary = (processor.actorBindings?.length ?? 0) > 0
    ? applicationActorInvocationBoundary(
        graph,
        namespace,
        `Generated stream processor ${processor.id}`,
      )
    : undefined;
  const actorApplicationEndpoint = actorInvocationBoundary?.endpoint;
  const actorEndpointEnvironmentName = executionTarget === 'local' && actorInvocationBoundary
    ? applicationRuntimeEndpointEnvironmentName(actorInvocationBoundary.host.id)
    : 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT';
  const managesApplicationSchedules = (processor.applicationScheduleBindings?.length ?? 0) > 0;
  const scheduleControl = applicationScheduleControlIdentity(graph.metadata.name);
  const requiredNativeEnvironment = createApplicationRequiredNativeEnvironment();
  const scheduleManagementEndpoint = managesApplicationSchedules
    ? `http://${scheduleControl.serviceName}.${namespace}.svc:${scheduleControl.port}/__archimancy/v1/internal/schedules/manage`
    : undefined;
  const serviceIdentity = inferredStreamProcessorServiceIdentity(
    graph,
    processor,
    operationCatalog,
    applicationStaticAuthorityManifest(graph),
  );
  const usesDestinationScopeAdmission =
    processor.destinationScopeAdmission === true
    || await serializedStreamProcessorClosureUsesMethod(
      processor,
      'admitDestinationScope',
    );
  if (usesDestinationScopeAdmission && !workflow) {
    throw new Error(
      `Generated stream processor ${processor.id} admits a destination scope without a declared durable workflow target.`,
    );
  }
  if (usesDestinationScopeAdmission && queries.length === 0) {
    throw new Error(
      `Generated stream processor ${processor.id} admits a destination scope without a captured bounded query that can revalidate the retained relationship.`,
    );
  }
  if (usesDestinationScopeAdmission && !serviceIdentity) {
    throw new Error(
      `Generated stream processor ${processor.id} admits a destination scope without one service identity granted every inferred operation.`,
    );
  }
  if (processor.invocation === 'batch' && operations.length > 0) {
    throw new Error(
      `Generated batch processor ${processor.id} reaches durable model operations. Batch command authority requires an explicit per-item identity and is not inferred from one frozen batch.`,
    );
  }
  return { stream, namespace, workflow, operations, queries, actorInvocationBoundary, actorApplicationEndpoint, actorEndpointEnvironmentName, managesApplicationSchedules, scheduleControl, requiredNativeEnvironment, scheduleManagementEndpoint, serviceIdentity, usesDestinationScopeAdmission };
}

async function prepareStreamProcessor(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operationCatalog: ApplicationOperationCatalog,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
  outDir: string,
  applicationEntrypoint: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  packRetainedRuntime = false,
  groupDirectory?: string,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
  effectiveGroup = processor.processorGroup,
): Promise<BundleReactiveOptions> {
  const { stream, namespace, workflow, operations, queries, actorInvocationBoundary, actorApplicationEndpoint, actorEndpointEnvironmentName, managesApplicationSchedules, scheduleControl, requiredNativeEnvironment, scheduleManagementEndpoint, serviceIdentity, usesDestinationScopeAdmission } = await withCompilerEmissionBoundary(
    'reactive-stream-contracts', () => streamProcessorPreparationContracts(graph, processor, operationCatalog, executionTarget),
  );
  const name = kubernetesName(`${graph.metadata.name}-${processor.name}`);
  const artifactDir = groupDirectory ? join(outDir, groupDirectory, 'members', kubernetesName(processor.name)) : join(outDir, name);
  const privateBindings = (processor.providerBindings ?? []).filter(binding => binding.privateRuntime && binding.operation);
  const privateProviderEffects = privateBindings.length
    ? managedPrivateProviderEffects(graph, graphNodes(graph), [{ handler: { id: processor.id, providerBindings: privateBindings } }], namespace, processor)
    : undefined;
  await withCompilerEmissionBoundary('reactive-stream-callbacks', async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeStreamHandlerModule(graph, artifactDir, processor, operations, queries);
    if (privateProviderEffects) await writeWorkflowPrivateProviderModules(artifactDir, { privateProviderEffects });
    if (stream.catalog?.predicateSource) {
      await writeCallbackModule(
        artifactDir,
        'catalog-predicate',
        stream.catalog.predicateSource,
        stream.catalog.predicateDependencies,
      );
    }
    for (const binding of queries) {
      await writeQueryCallbackModule(
        artifactDir,
        callbackName(binding.query.id, 'authorize'),
        binding.query.authorizationSource,
        binding.query.authorizationDependencies,
        binding.query,
        graph,
        { nodeId: processor.id, role: 'authorization' },
      );
      await writeQueryCallbackModule(
        artifactDir,
        callbackName(binding.query.id, 'run'),
        binding.query.handlerSource,
        binding.query.handlerDependencies,
        binding.query,
        graph,
        { nodeId: processor.id, role: 'run' },
      );
    }
  });
  const entrypoint = join(artifactDir, 'stream-processor.generated.ts');
  await withCompilerEmissionBoundary('reactive-stream-source', async () => {
    await writeGeneratedBuildInput(
      entrypoint,
      generatedStreamProcessorSource(
        graph,
        processor,
        stream,
        workflow,
        operationCatalog,
        operations,
        queries,
        serviceIdentity,
        usesDestinationScopeAdmission,
        workloadAuthority,
        executionTarget,
        requiredNativeEnvironment,
        privateProviderEffects,
        actorEndpointEnvironmentName,
        effectiveGroup,
      ),
    );
  });
  return withCompilerEmissionBoundary<BundleReactiveOptions>('reactive-stream-runtime-contract', async () => {
    const includeWhen = applicationGraphAllConditions(processor.enabled, workflow?.provider.config?.enabled);
    const usesObjectStorage = streamProcessorUsesObjectStorage(processor);
    const callableProviders = streamProcessorCallableProviders(graph, processor);
    const privateProviderResources = privateProviderEffects ? workflowPrivateProviderResources({
      privateProviderEffects, worker: processor, namespace, executionTarget,
      ...(privateConfiguration ? { privateConfiguration } : {}),
    }) : undefined;
    const localRuntimeEndpoints = executionTarget === 'local'
      ? [
          ...(managesApplicationSchedules ? [{
            nodeId: scheduleControl.nodeId, environmentName: applicationRuntimeEndpointEnvironmentName(scheduleControl.nodeId),
          }] : []),
          ...(actorInvocationBoundary && (!managesApplicationSchedules || actorInvocationBoundary.host.id !== scheduleControl.nodeId) ? [{
            nodeId: actorInvocationBoundary.host.id, environmentName: actorEndpointEnvironmentName, requiredAt: 'invocation' as const,
          }] : []),
        ]
      : [];
    return {
      graph,
      executionTarget,
      localDevBuild: executionTarget === 'local',
      applicationEntrypoint,
      packRetainedRuntime,
      graphName: graph.metadata.name,
      name,
      nodeId: processor.id,
      ...(executionTarget === 'local' && requiredNativeEnvironment.manifest().environmentNames.length > 0 ? { requiredNativeEnvironment: requiredNativeEnvironment.manifest() } : {}),
      ...(localRuntimeEndpoints.length > 0 ? { runtimeEndpoints: localRuntimeEndpoints } : {}),
      ...(privateProviderResources ? { privateProviderResources } : {}),
      // The models its own transaction reads and writes are its consumers too (their tables reach its role).
      databaseConsumerNodeIds: [...new Set([processor.id, stream.id, ...(processor.functionNativeTransaction?.models ?? []).map(model => model.nodeId),
        ...operations.flatMap(({ handler }) => applicationCommandHandlerDatabaseModelIds(handler)),
        ...privateProviderDatabaseConsumerNodeIds(privateProviderEffects)])].sort(),
      kind: 'streamProcessorWorker',
      namespace,
      image: processor.runtimeImage ?? DEFAULT_NODE_IMAGE,
      processorDeployment: processor.deployment,
      replicas: processor.deployment?.replicas,
      port: 8080,
      entrypoint,
      artifactDir,
      env: uniqueEnvironment([
        ...reactiveDatabaseEnvironment(processor.database),
        { name: 'ARCHIMANCY_PROCESSOR_CONCURRENCY', value: reactiveEnvironmentInteger(processor.deployment.concurrency) },
        { name: 'ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING', value: reactiveEnvironmentInteger(processor.deployment.maxAckPending) },
        ...(usesObjectStorage
          ? applicationObjectStorageEnvironment(
              graph,
              namespace,
              `Generated stream processor ${processor.id}`,
            )
          : []),
        ...streamProcessorScheduleEnvironment(graph, workflow),
        ...applicationCallableProviderEnvironment(callableProviders, {
          target: executionTarget,
          namespace,
        }),
        ...(privateProviderResources?.environment ?? []),
        ...(scheduleManagementEndpoint
          ? [{
              name: executionTarget === 'local' ? applicationRuntimeEndpointEnvironmentName(scheduleControl.nodeId) : 'ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT',
              value: executionTarget === 'local' ? new URL(scheduleManagementEndpoint).origin : scheduleManagementEndpoint,
            }]
          : []),
        ...(queries.length > 0 || workflow ? [{
          name: 'ARCHIMANCY_CONTEXT_SECRET',
          valueFrom: {
            secretKeyRef: {
              name: `${kubernetesName(graph.metadata.name)}-context`,
              key: 'key',
            },
          },
        }] : []),
        ...(actorApplicationEndpoint || scheduleManagementEndpoint || workflow
          ? [
              ...(actorApplicationEndpoint ? [{
                name: actorEndpointEnvironmentName,
                value: actorApplicationEndpoint,
              }] : []),
              {
                name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
                valueFrom: {
                  secretKeyRef: {
                    name: `${kubernetesName(graph.metadata.name)}-internal-operation`,
                    key: 'key',
                    optional: false,
                  },
                },
              },
            ]
          : []),
      ]),
      ...(workflow && workflow.provider.implementation !== 'rivet-workflows' ? { workflowToken: streamProcessorWorkflowCredential(workflow) } : {}),
      ...(includeWhen !== undefined ? { includeWhen } : {}),
    };
  });
}

async function serializedStreamProcessorClosureUsesMethod(
  processor: ApplicationStreamProcessorNode,
  methodName: string,
): Promise<boolean> {
  if (serializedSourceUsesMethod(processor.handlerSource, methodName)) return true;
  const dependencies = processor.handlerDependencies;
  if (!dependencies?.source.trim()) return false;
  const dependencySource = absoluteDependencyImports(
    dependencies.source,
    dependencies.resolveDir,
  );
  const result = await build({
    stdin: {
      contents: `${dependencySource}\nexport const __archimancyCallback = (${processor.handlerSource});`,
      loader: 'ts',
      resolveDir: dependencies.resolveDir,
      sourcefile: `${processor.name}.destination-capability.ts`,
    },
    bundle: true,
    format: 'esm',
    platform: 'node', mainFields: generatedNodeRuntimeMainFields(), define: generatedEsmGlobalDefinitions(),
    packages: 'external',
    treeShaking: true,
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles.some((output) =>
    serializedSourceUsesMethod(output.text, methodName));
}

function serializedSourceUsesMethod(
  source: string,
  methodName: string,
): boolean {
  const file = ts.createSourceFile(
    'application-callback-capability.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let found = false;
  const staticPropertyName = (node: ts.Node | undefined): string | undefined => {
    if (node && ts.isIdentifier(node)) return node.text;
    if (node && (ts.isStringLiteral(node)
      || ts.isNumericLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node))) return node.text;
    if (node && ts.isComputedPropertyName(node)) return staticPropertyName(node.expression);
    return undefined;
  };
  const visit = (node: ts.Node): void => {
    if (found) return;
    const propertyAccess = ts.isPropertyAccessExpression(node)
      && node.name.text === methodName;
    const elementAccess = ts.isElementAccessExpression(node)
      && ts.isStringLiteral(node.argumentExpression)
      && node.argumentExpression.text === methodName;
    const bindingAccess = ts.isBindingElement(node)
      && staticPropertyName(node.propertyName ?? node.name) === methodName;
    const assignmentPattern = (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
      && staticPropertyName(node.name) === methodName
      && ts.isObjectLiteralExpression(node.parent)
      && ts.isBinaryExpression(node.parent.parent)
      && node.parent.parent.left === node.parent
      && node.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    if (propertyAccess || elementAccess || bindingAccess || assignmentPattern) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function streamProcessorCallableProviders(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
): readonly ApplicationProviderNode[] {
  const providers = new Map<string, ApplicationProviderNode>();
  for (const binding of processor.providerBindings ?? []) {
    if (binding.privateRuntime || (!binding.operation && binding.placement !== 'providerDependency')) continue;
    const provider = graph.nodes.find(
      (candidate): candidate is ApplicationProviderNode =>
        candidate.kind === 'provider'
        && candidate.id === binding.provider.nodeId,
    );
    if (!provider || provider.interface !== binding.provider.interface) {
      throw new Error(
        `Stream processor ${processor.id} provider binding ${binding.identifier} references missing provider ${binding.provider.nodeId}.`,
      );
    }
    providers.set(provider.id, provider);
  }
  return [...providers.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function streamProcessorUsesObjectStorage(
  processor: ApplicationStreamProcessorNode,
): boolean {
  return (processor.providerBindings ?? []).some(
    (binding) => binding.provider.interface === 'ObjectStorage',
  );
}

interface StreamProcessorProviderRuntimeOperation {
  readonly binding: ApplicationCallableProviderBinding;
  readonly runtime: ApplicationCallableProviderRuntimeOperation;
  readonly variable: string;
}

function streamProcessorProviderRuntimeOperations(
  processor: ApplicationStreamProcessorNode,
): readonly StreamProcessorProviderRuntimeOperation[] {
  return (processor.providerBindings ?? []).flatMap((binding) => {
    if (!binding.operation || binding.privateRuntime) return [];
    const runtime = binding.operation.runtime;
    if (!runtime) {
      throw new Error(
        `Stream processor ${processor.id} provider operation ${binding.provider.interface}.${binding.operation.member} has no portable generated-worker runtime. Declare it on defineApplicationProvider({ runtime: { operations: ... } }).`,
      );
    }
    assertGeneratedWorkerProviderOperation(binding, `Stream processor ${processor.id}`);
    if (
      !/^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*|[a-z0-9][a-z0-9._/-]*)$/u.test(
        runtime.module,
      )
      || runtime.module.includes('..')
      || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(runtime.export)
    ) {
      throw new Error(
        `Stream processor ${processor.id} provider operation ${binding.identifier} has an invalid public runtime export ${runtime.module}#${runtime.export}.`,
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

function streamProcessorProviderRuntimeImports(
  processor: ApplicationStreamProcessorNode,
): readonly string[] {
  return streamProcessorProviderRuntimeOperations(processor)
    .filter(
      (operation, index, operations) =>
        operations.findIndex(
          (candidate) => candidate.variable === operation.variable,
        ) === index,
    )
    .map(
      ({ runtime, variable }) =>
        `import { ${runtime.export} as ${variable} } from ${JSON.stringify(runtime.module)};`,
    );
}

interface StreamProcessorQueryContract {
  readonly identifier: string;
  readonly query: ApplicationQueryNode & {
    readonly database: NonNullable<ApplicationQueryNode['database']>;
  };
}

function streamProcessorQueryContracts(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
): readonly StreamProcessorQueryContract[] {
  const nodes = graphNodes(graph);
  return (processor.queryBindings ?? []).map((binding) => {
    const query = requiredNode(nodes, binding.query.nodeId, 'query', processor.id);
    if (!query.database || query.kubernetes || query.projection || query.search) {
      throw new Error(
        `Generated stream processor ${processor.id} view ${query.id} must use one local relational authority. Projection, search, and Kubernetes views require a generated gateway boundary.`,
      );
    }
    if (query.database.connectionEnvName !== processor.database.connectionEnvName) {
      throw new Error(
        `Generated stream processor ${processor.id} cannot call ${query.id}: the source uses ${processor.database.connectionEnvName}, while the view uses ${query.database.connectionEnvName}. Use a workflow or generated gateway across database authorities.`,
      );
    }
    assertResolved(query.id, 'authorization', query.authorizationUnresolved);
    assertResolved(query.id, 'handler', query.handlerUnresolved);
    return {
      identifier: binding.identifier,
      query: query as ApplicationQueryNode & {
        readonly database: NonNullable<ApplicationQueryNode['database']>;
      },
    };
  });
}


interface StreamProcessorWorkflowContract {
  readonly provider: ApplicationProviderNode;
  readonly schedules: NonNullable<ApplicationStreamProcessorNode['schedules']>;
  readonly tasks: NonNullable<ApplicationStreamProcessorNode['tasks']>;
}

export function streamProcessorWorkflowContract(graph: ApplicationGraph, processor: ApplicationStreamProcessorNode, namespace: string, executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes'): StreamProcessorWorkflowContract | undefined {
  const schedules = processor.schedules ?? [];
  const tasks = processor.tasks ?? [];
  if (schedules.length + tasks.length === 0) return undefined;
  const nodes = graphNodes(graph);
  const provider = requiredProvider(nodes, processor.workflowEngine?.nodeId ?? '', processor.id);
  if (provider.interface !== 'WorkflowEngine' || (provider.implementation !== 'hatchet' && provider.implementation !== 'rivet-workflows')) {
    throw new Error(`Generated stream processor ${processor.id} durable tasks and recurring schedules require a supported WorkflowEngine adapter ('hatchet' or 'rivet-workflows').`);
  }
  const isRivetWorkflowEngine = provider.implementation === 'rivet-workflows';
  const config = provider.config ?? {};
  if (!isRivetWorkflowEngine) {
    validateApplicationWorkflowTokenSecretReference(config.workerTokenSecret, `Generated stream processor ${processor.id} WorkflowEngine workerTokenSecret`);
    const workflowProfile = validateWorkflowEngineCredentialBinding(
      graph,
      provider,
      namespace,
      `Stream processor ${processor.id}`,
      executionTarget,
    );
    const workerToken = objectConfig(config.workerTokenSecret);
    const workerNamespace = applicationGraphStringValue(workerToken.namespace)
      ?? applicationGraphStringValue(config.namespace)
      ?? namespace;
    const profileSelectedNamespace = Boolean(workflowProfile) && workerNamespace.startsWith('${');
    if ((!profileSelectedNamespace && workerNamespace.startsWith('${'))
      || (!workerNamespace.startsWith('${') && workerNamespace !== namespace)) {
      throw new Error(`Stream processor ${processor.id} WorkflowEngine worker Secret is in namespace ${workerNamespace}, but its generated workload is in ${namespace}. Kubernetes cannot mount cross-namespace Secrets.`);
    }
  }
  for (const binding of schedules) {
    const target = nodes.get(binding.target.nodeId);
    if (target?.kind !== 'task' && target?.kind !== 'workflow') throw new Error(`Generated stream processor ${processor.id} schedule ${binding.alias} references missing task/workflow ${binding.target.nodeId}.`);
    if (target.contract.name !== binding.contract.name || target.contract.version !== binding.contract.version) throw new Error(`Generated stream processor ${processor.id} schedule ${binding.alias} contract drifted from ${binding.target.nodeId}.`);
  }
	for (const binding of tasks) {
		const target = nodes.get(binding.target.nodeId);
		if (target?.kind !== 'task' && target?.kind !== 'workflow') throw new Error(`Generated stream processor ${processor.id} workflow ${binding.alias} references missing task/workflow ${binding.target.nodeId}.`);
		if (target.contract.name !== binding.contract.name || target.contract.version !== binding.contract.version || JSON.stringify(target.contract.input) !== JSON.stringify(binding.contract.input) || JSON.stringify(target.contract.output) !== JSON.stringify(binding.contract.output)) throw new Error(`Generated stream processor ${processor.id} workflow ${binding.alias} contract drifted from ${binding.target.nodeId}.`);
	}
  return { provider, schedules, tasks };
}

/** @internal Only the exact generated gateway entry owns this dependency edge. */
export function nativeQueryPrivateProviderFilesPlugin(entrypoint: string): Plugin {
  return {
    name: 'native-query-private-provider-files',
    setup(build) {
      // esbuild hands plugin filters to Go's regexp engine. This ASCII
      // specifier does not need JavaScript's unicode flag.
      build.onResolve({ filter: /^[.][.]\/shared\/chunk-PRIVATEPROVIDERFILES[.]mjs$/, namespace: 'file' }, args => {
        if (args.importer !== entrypoint || args.kind !== 'import-statement') return undefined;
        return { path: nativeQueryPrivateProviderFilesImport, external: true };
      });
    },
  };
}

const cachedMemberProgramDigests = new Map<string, { readonly stat: BigIntStats; readonly digest: string }>();
const sameBigIntFileStat = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile()
  && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

function localQueryMemberLinksPlugin(): Plugin {
  return {
    name: 'local-query-member-links',
    setup(build) {
      build.onResolve({ filter: /^[.]\/member-links[.]mjs$/, namespace: 'file' }, args => {
        if (args.kind !== 'import-statement') return undefined;
        return { path: localQueryMemberLinksImport, external: true };
      });
    },
  };
}

async function bundleReactive(options: BundleReactiveOptions, memo?: LocalGatewayBuildMemo): Promise<GeneratedApplicationReactiveArtifact> {
  await markLocalDevQueryEmission('emission-bundling');
  const sourcePath = join(options.artifactDir, 'runtime.mjs');
  const members = options.memberModules ?? [];
  const program = members.length ? join(options.artifactDir, localQueryMemberOutput) : sourcePath;
  const root = dirname(options.artifactDir);
  const dependencies = await generatedReactiveDependencies(options.applicationEntrypoint, [options.entrypoint]);
  const metadata = handlerSourceMetadataPlugin(options.applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: options.graph });
  const buildOptions = buildGeneratedNodeBundleOptions({
    // Owner presentation policy: approximate physical lines, preserving literals and minification; not a resource or security cap.
    entryPoint: options.entrypoint,
    outfile: program,
    lineLimit: 160,
    nodePaths: dependencies.nodePaths,
    plugins: [
      ...(options.privateProviderFileModule ? [nativeQueryPrivateProviderFilesPlugin(options.entrypoint)] : []),
      ...(options.externalMemberLinks ? [localQueryMemberLinksPlugin()] : []),
      ...(options.kind === 'queryGateway' && options.localDevBuild ? [closedQueryEventLogPlugin(options.entrypoint)] : []),
      closedQueryPostgresPlugin(options.closedIdentityPostgres),
      metadata,
      nativeRuntimePackagePlugin(options.executionTarget, options.applicationEntrypoint, true),
      hatchetSingleFileHeartbeatPlugin(), archimancyWorkspaceSourcePlugin(),
      dependencies.plugin,
    ],
  });
  // Private provider inputs and stateful driver namespaces need their own
  // consumed-input replay. Keep the maintained build when those are selected.
  const cached = options.privateProviderFileModule || options.closedIdentityPostgres || options.packRetainedRuntime
    ? undefined : await memo?.(options.name, buildOptions, metadata, {
      nodeId: options.nodeId, namespace: options.namespace,
      profile: selectedApplicationImplementationPlanAuthority(options.graph)?.profile ?? null,
      image: options.image, port: options.port, env: options.env,
      databaseConsumerNodeIds: options.databaseConsumerNodeIds ?? [],
      requiredNativeEnvironment: options.requiredNativeEnvironment ?? null,
      runtimeEndpoints: options.runtimeEndpoints ?? [],
    });
  const generatedInputs = currentGeneratedBuildInputs();
  const generatedEntry = {
    feedWorker: 'feed-worker.generated.ts', projectionWorker: 'projection.generated.ts', searchProjectionWorker: 'search-projection.generated.ts',
    scheduleControlWorker: 'schedule-control.generated.ts', streamProcessorWorker: 'stream-processor.generated.ts', queryGateway: 'gateway.generated.ts',
  } as const;
  const localMemo = !memo && generatedInputs.length && !options.packRetainedRuntime && !options.privateProviderFileModule
    ? localGeneratedArtifactMemo(options.applicationEntrypoint, 'local') : undefined;
  const memoized = cached ?? await localMemo?.({ options: buildOptions, target: options.name, metadataPlugin: metadata, generatedInputs,
    layout: { family: 'reactive', generatedEntry: generatedEntry[options.kind] } });
  const result = memoized ?? await buildReactive(buildOptions, options.graph, options.applicationEntrypoint, options.localDevBuild === true);
  if (options.privateProviderFileModule) {
    const entry = Object.entries(result.metafile.outputs).find(([path]) => resolve(path) === program)?.[1];
    if (options.privateProviderFileModule !== join(root, nativeQueryPrivateProviderFilesMember)
      || entry?.imports.filter(row => row.path === nativeQueryPrivateProviderFilesImport && row.external && row.kind === 'import-statement').length !== 1
      || await readFile(options.privateProviderFileModule, 'utf8') !== generatedNativeQueryPrivateProviderFiles()) {
      throw new Error('LOCAL_RUNTIME_PRIVATE_PROVIDER_FILE_MODULE_MISMATCH');
    }
  }
  let metafile = result.metafile;
  let inputFingerprint = memoized?.inputFingerprint;
  if (members.length) {
    assertLocalQueryMemberOutputs(options.artifactDir, members, result.metafile);
    const links = options.memberLinks ?? [];
    if (options.externalMemberLinks && links.length) {
      const programStat = await lstat(program, { bigint: true }).catch(() => undefined);
      const priorDigest = cachedMemberProgramDigests.get(program);
      let programDigest: string;
      let linksSource: string;
      if (programStat && priorDigest && sameBigIntFileStat(priorDigest.stat, programStat)
        && hasVerifiedExternalLocalQueryMemberLinks(priorDigest.digest, links)) {
        programDigest = priorDigest.digest;
        linksSource = emitExternalLocalQueryMemberLinks('', links, programDigest);
      } else {
        const base = await readFile(program, 'utf8');
        programDigest = localQueryCallbackArtifactId(base);
        linksSource = emitExternalLocalQueryMemberLinks(base, links, programDigest);
        const afterStat = await lstat(program, { bigint: true }).catch(() => undefined);
        if (afterStat?.isFile()) {
          cachedMemberProgramDigests.delete(program);
          cachedMemberProgramDigests.set(program, { stat: afterStat, digest: programDigest });
          while (cachedMemberProgramDigests.size > 16) {
            const oldest = cachedMemberProgramDigests.keys().next().value;
            if (oldest === undefined) break;
            cachedMemberProgramDigests.delete(oldest);
          }
        }
      }
      const linksPath = join(options.artifactDir, localQueryMemberLinksOutput);
      await writeLocalDevReactiveGeneratedInput(linksPath, linksSource, true);
      if (inputFingerprint) inputFingerprint = localQueryCallbackArtifactId(JSON.stringify([inputFingerprint, links]));
      await writeLocalDevReactiveGeneratedInput(sourcePath, localQueryMemberLauncher(`${programDigest}\n${linksSource}`), true);
    } else {
      const base = await readFile(program, 'utf8');
      const linked = linkLocalQueryMembers(base, links);
      if (links.length) {
        await writeLocalDevReactiveGeneratedInput(program, linked, true);
        metafile = { ...metafile, outputs: Object.fromEntries(Object.entries(metafile.outputs).map(([path, value]) =>
          [path, resolve(path) === program ? { ...value, bytes: Buffer.byteLength(linked) } : value])) };
        if (inputFingerprint) inputFingerprint = localQueryCallbackArtifactId(JSON.stringify([inputFingerprint, links]));
      }
      await writeLocalDevReactiveGeneratedInput(sourcePath, localQueryMemberLauncher(linked), true);
    }
  }
  return finishReactive(options, metafile, members.length || options.privateProviderFileModule ? root : options.artifactDir, inputFingerprint);
}

async function finishReactive(options: BundleReactiveOptions, metafile: Metafile, outputRoot=options.artifactDir,
  inputFingerprint?: string): Promise<GeneratedApplicationReactiveArtifact> {
  await markLocalDevQueryEmission('emission-artifacts');
  const sourcePath = join(options.artifactDir, 'runtime.mjs');
  const memberProgram = options.memberModules?.length ? join(options.artifactDir, localQueryMemberOutput) : undefined;
  const sourceMapPath = `${memberProgram ?? sourcePath}.map`;
  const metafilePath = join(options.artifactDir, 'runtime.esbuild-meta.json');
  const manifestPath = join(options.artifactDir, 'runtime.manifest.json');
  const modules = [...emittedJavaScriptOutputs(metafile)];
  if (memberProgram) modules.push(sourcePath);
  if (options.externalMemberLinks && options.memberLinks?.length) modules.push(join(options.artifactDir, localQueryMemberLinksOutput));
  if (options.privateProviderFileModule) modules.push(resolve(options.privateProviderFileModule));
  const manifestKind = options.kind === 'queryGateway'
    ? 'GeneratedQueryGateway'
    : options.kind === 'projectionWorker'
      ? 'GeneratedProjectionWorker'
      : options.kind === 'searchProjectionWorker'
        ? 'GeneratedSearchProjectionWorker'
        : options.kind === 'scheduleControlWorker'
          ? 'GeneratedScheduleControlWorker'
          : options.kind === 'feedWorker'
            ? 'GeneratedFeedWorker'
            : 'GeneratedStreamProcessorWorker';
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: options.graphName,
    workloadName: options.name,
    role: options.kind,
    artifactDir: options.artifactDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/runtime.mjs',
    baseImage: options.image,
    metafile,
    manifestPath,
    metafilePath,
    moduleClosure: { root: outputRoot, modules },
    recordExecutionFiles: options.kind === 'queryGateway',
    packRetainedRuntime: Boolean(options.packRetainedRuntime),
    buildResources: ({ container, digest }) => [
      ...reactiveResources(options, container.image, digest),
      ...(options.extraResources?.(container.image, digest) ?? []),
    ],
    buildManifest: ({ container, digest, sizeBytes, resources }) => ({
      apiVersion: 'archimancy.reactive/v1alpha1',
      kind: manifestKind,
      metadata: { name: options.name },
      spec: {
        graph: options.graphName,
        digest,
        sizeBytes,
        distribution: 'ociImage',
        image: container.image,
        baseImage: container.baseImage,
        container,
        namespace: options.namespace,
        resources: resources.map((resource) => ({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: resource.metadata })),
      },
    }),
  });
  const credentialProjections = reactiveCredentialProjections(options);
  const kubernetesPermissions = (options.permissions ?? []).map((permission) => ({
    apiGroup: permission.apiGroup,
    resource: permission.resource,
    scope: permission.scope,
    ...(permission.namespace ? { namespace: permission.namespace } : {}),
    verbs: permission.verbs ?? ['get', 'list', 'watch'],
  }));
  return finalizeGeneratedExecutionArtifact({
    name: options.name,
    nodeId: options.nodeId,
    ...(options.databaseConsumerNodeIds !== undefined ? { databaseConsumerNodeIds: [...options.databaseConsumerNodeIds] } : {}),
    kind: options.kind,
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    ...(inputFingerprint ? { inputFingerprint } : {}),
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    frameworkCredentials: finalized.frameworkCredentials,
    ...(options.requiredNativeEnvironment ? { requiredNativeEnvironment: options.requiredNativeEnvironment } : {}),
    credentialProjections,
    kubernetesPermissions,
    ...(options.runtimeEndpoints ? { runtimeEndpoints: options.runtimeEndpoints } : {}),
    ...(options.executionNodeIds ? { executionNodeIds: options.executionNodeIds } : {}),
    ...(options.processGroupMembers ? { processGroupMembers: options.processGroupMembers } : {}),
  });
}

function reactiveCredentialProjections(
  options: BundleReactiveOptions,
): readonly ApplicationArtifactCredentialProjection[] {
  const projections = new Map<string, Set<string>>();
  const add = (name: string, key: string) => {
    const keys = projections.get(name) ?? new Set<string>();
    keys.add(key);
    projections.set(name, keys);
  };
  for (const entry of options.env) {
    const secret = objectConfig(objectConfig(entry.valueFrom).secretKeyRef);
    const name = stringConfig(secret.name);
    const key = stringConfig(secret.key);
    if (name && key) add(name, key);
  }
  if (options.workflowToken) add(options.workflowToken.secretName, options.workflowToken.key);
  for (const volume of options.secretVolumes ?? []) add(volume.secretName, volume.key);
  for (const volume of options.privateProviderResources?.volumes ?? []) {
    const secret = objectConfig(volume.secret);
    const name = stringConfig(secret.secretName);
    for (const item of Array.isArray(secret.items) ? secret.items : []) {
      const key = stringConfig(objectConfig(item).key);
      if (name && key) add(name, key);
    }
  }
  for (const certificate of options.caCertificates ?? []) add(certificate.name, certificate.key);
  return [...projections.entries()]
    .map(([name, keys]) => ({
      target: 'kubernetes' as const,
      namespace: options.namespace,
      name,
      keys: [...keys].sort(),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** @internal Generated-entry contract gate; does not emit or issue an artifact. */
export function generatedGatewaySource(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  queries: readonly ApplicationQueryNode[],
  commands: readonly GatewayCommandContract[],
  subscriptions: readonly GatewayStreamSubscriptionContract[],
  operationCatalog: ApplicationOperationCatalog,
  eventLog: ApplicationProviderNode | undefined,
  internalPlacementRoutes: readonly ApplicationInternalPlacementRoute[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
  identityPrivateRuntime?: ApplicationPrivateIdentityRuntime,
  privateProviderFileModule = false,
  memberModules: ReadonlySet<string> = new Set(),
): string {
  const readSelectedEnvironment = (name: string) => executionTarget === 'local'
    ? requiredNativeEnvironment.read(name) : `requiredEnv(${JSON.stringify(name)})`;
  const anonymousQueries = anonymousQueryContracts(queries, operationCatalog);
  const hasAnonymousQueries = Object.keys(anonymousQueries).length > 0;
  const anonymousCommands = anonymousCommandContracts(commands, operationCatalog);
  // Anonymous queries and anonymous intake commands both tell an absent credential from a rejected one.
  const needsOptionalAuthentication = hasAnonymousQueries || anonymousCommands.length > 0;
  const authenticationRuntime = gateway.authenticationOrigin === 'identity-provider' ? identityPrivateRuntime : undefined;
  if (needsOptionalAuthentication && !authenticationRuntime) optionalQueryAuthentication(graph);
  const privateContract = identityPrivateRuntime ? { privateProviderEffects: identityPrivateRuntime.effects } : {};
  const privateAuthentication = authenticationRuntime ? privateProviderBindingSource(privateContract,
    { ...authenticationRuntime.binding, operation: { member: 'authenticate' } }) : undefined;
  const privateOptionalAuthentication = authenticationRuntime && needsOptionalAuthentication ? privateProviderBindingSource(privateContract,
    { ...authenticationRuntime.binding, operation: { member: 'authenticateOptional' } }) : undefined;
  const privateImplementation = identityPrivateRuntime ? privateProviderBindingSource(privateContract, identityPrivateRuntime.binding) : undefined;
  const observability = applicationGraphHasObservabilityRuntime(graph);
  const gatewayNamespace = applicationGraphStringValue(gateway.deployment?.namespace) ?? 'default';
  const httpQueryOperations = Object.fromEntries(queries.map(query => [
    query.publicId ?? `${query.name}.${query.version}`,
    [
      ...graph.nodes.flatMap(node => node.kind === 'server' ? node.routes.flatMap(route =>
        route.functionNative?.queryBindings?.some(binding => binding.query.nodeId === query.id)
          ? [`archimancy://http/${encodeURIComponent(node.name)}/operations/${encodeURIComponent(route.id)}`] : []) : []),
      // The object gateway resolves a publication through this query under its own signed admission.
      ...objectPublicationOperations(graph, query.id),
    ],
  ]));
  const acceptsHttpQueryAdmission = Object.values(httpQueryOperations).some(operations => operations.length > 0);
  const acceptsTaskQueryAdmission = gatewayAcceptsTaskQueryAdmission(graph, gateway);
  for (const query of queries) {
    for (const read of query.httpReads ?? []) {
      if (read.method !== undefined && read.method !== 'GET' && read.method !== 'POST') throw new Error(`HTTP query ${query.id} has an unsupported method.`);
      if (query.kubernetes || !query.database || (read.method !== 'POST' && !query.selection)) {
        throw new Error(`HTTP ${read.method ?? 'GET'} query ${query.id} must retain its native query contract.`);
      }
    }
  }
  const relationalQueries = queries.filter((query) => !query.kubernetes);
  const memberCompatibility = memberModules.size ? localQueryWorkerCompatibility(graph, gateway.id) : undefined;
  const privateProviderSource = identityPrivateRuntime
    ? generatedWorkflowPrivateProviderSource({ ...privateContract, worker: { deployment: { taskSlots: 2 } } },
      { role: 'reactive', nodeId: gateway.id }, privateProviderFileModule)
    : undefined;
  const getRoutes = relationalQueries.flatMap(query => (query.httpReads ?? []).filter(route => route.method !== 'POST').map(route => ({
    path: route.path, query: query.publicId ?? `${query.name}.${query.version}`,
  })));
  const postRoutes = relationalQueries.flatMap(query => (query.httpReads ?? []).filter(route => route.method === 'POST').map(route => ({
    path: route.path, query: query.publicId ?? `${query.name}.${query.version}`,
  })));
  const authoredReadRoutes = [...getRoutes.map(route => ({ ...route, method: 'GET' })), ...postRoutes.map(route => ({ ...route, method: 'POST' }))];
  const reservedReadPrefixes = Object.values(gateway.routes).map(path => path.split('/:')[0]);
  if (authoredReadRoutes.some(route => route.path === '/live' || route.path === '/ready'
    || reservedReadPrefixes.some(prefix => route.path === prefix || route.path.startsWith(`${prefix}/`)))) {
    throw new Error(`Query gateway ${gateway.id} has an HTTP GET path that conflicts with a reserved runtime route.`);
  }
  if (new Set(authoredReadRoutes.map(route => `${route.method}:${route.path}`)).size !== authoredReadRoutes.length) {
    throw new Error(`Query gateway ${gateway.id} has conflicting HTTP GET paths.`);
  }
  const kubernetesQueries = queries.filter((query) => Boolean(query.kubernetes));
  const actorQueries = relationalQueries.filter(
    (query) => (query.actorBindings?.length ?? 0) > 0,
  );
  const hasActorQueries = actorQueries.length > 0;
  const workflowObservation = executionTarget === 'local' ? generatedApplicationQueryWorkflowObservationSource({
    graph, gateway, catalog: operationCatalog, environment: requiredNativeEnvironment,
    callback: id => ({ moduleName: callbackName(id, 'run'), variableName: callbackVariable(id, 'run') }),
  }) : undefined;
  const searchContracts = relationalQueries
    .filter((query) => Boolean(query.search))
    .map((query) => gatewaySearchContract(graph, query));
  const onlineSources = relationalQueries.flatMap((query) => query.projection?.storage === 'online' ? [gatewayOnlineProjectionContract(graph, query)] : []);
  const analyticalSources = relationalQueries.flatMap((query) => query.projection?.storage === 'analytical' ? [gatewayAnalyticalProjectionContract(graph, query)] : []);
  const capabilityProjectionStreams = [...onlineSources, ...analyticalSources]
    .filter(({ projection }) => (projection.capabilityFields?.length ?? 0) > 0)
    .map(({ stream }) => ({ stream }));
  const signalStreams = uniqueSignalStreams([
    ...subscriptions,
    ...capabilityProjectionStreams,
  ]);
  const catalogSourceAuthorizers = uniqueCatalogSourceStreams(
    graphNodes(graph),
    subscriptions,
  );
  const eventLogPublisher = commands.length === 0 && !hasActorQueries
    ? undefined
    : generatedApplicationEventLogPublisherSource({
        executionTarget,
        variableName: 'applicationEventLogPublisher',
        connectionName: 'archimancy-query-command-gateway',
        transport: applicationEventLogTransportSelection(eventLog),
      });
  // Publish the closed SQL driver only for Local relational gateways.
  // Other SQL consumers retain their existing connections.
  const closedQuerySql = executionTarget === 'local' && relationalQueries.length > 0
    && kubernetesQueries.length === 0 && subscriptions.length === 0
    && !hasActorQueries && (searchContracts.length === 0 || commands.length > 0) && onlineSources.length === 0
    && analyticalSources.length === 0
    && (!identityPrivateRuntime || privateProviderEffectsUseOnlyCapturedCallbacks(identityPrivateRuntime.effects)
      || privateProviderFileModule && identityPrivateRuntime.effects.providers.every(provider => provider.branches.every(branch => branch.postgres.length === 0)));
  const mixedGatewaySql = closedQuerySql && commands.length > 0;
  // An approval-gated operation received here runs only behind the approval gate.
  const approvalGatedInternalRoutes = gatewayReceivesApprovalGatedOperations(internalPlacementRoutes, operationCatalog);
  const capturedIdentityHttp = approvalGatedInternalRoutes && !authenticationRuntime
    ? gatewayCapturedIdentityHttp(graph, gateway) : undefined;
  const querySqlFactory = mixedGatewaySql ? 'createApplicationPostgresMixedGatewayQueryRuntime' : 'createApplicationPostgresQueryRuntime';
  const notificationStatusQueries = relationalQueries.filter(query => query.notificationStatusBindings?.length);
  const notificationStatusDatabases = new Set(notificationStatusQueries.map(query => query.database?.name));
  const databases = uniqueDatabaseRuntimes([
    ...queries.map((query) => query.database).filter((database): database is ApplicationReactiveDatabaseRuntimeContract => Boolean(database)),
    ...subscriptions.map(({ stream }) => stream.database),
  ], graph);
  const availableDatabaseNames = new Set(databases.map((database) => database.name));
  const nativeReadModelGroupsByQuery = new Map(
    relationalQueries.map((query) => [
      query.id,
      queryNativeReadModelGroups(query, graph, availableDatabaseNames),
    ] as const),
  );
  const hasNativeModelReads = [...nativeReadModelGroupsByQuery.values()].some(
    (groups) => groups.length > 0,
  );
  const imports = [
    ...(workflowObservation?.imports ?? []),
    ...(notificationStatusQueries.length > 0 ? [
      "import { createApplicationNotificationStatusCallable } from '@archimancy/notifications/status-runtime';",
      "import { readApplicationQueryNotificationStatus } from '@archimancy/archimancy/query-runtime';",
      "import { readPostgresApplicationNotificationStatusRows } from '@archimancy/archimancy/managed-model-postgres-runtime';",
      ...(!closedQuerySql ? ["import { createApplicationPostgresDrizzle } from '@archimancy/runtime-postgres/sql';"] : []),
    ] : []),
    "import { createServer } from 'node:http';",
    ...(closedQuerySql
      ? [`import { ${querySqlFactory}${mixedGatewaySql ? ', createApplicationPostgresMixedGatewayCommandSql' : ''} } from '@archimancy/runtime-postgres/query-runtime';`]
      : ["import postgres from 'postgres';", generatedSharedPostgresImport, "import { drizzle } from 'drizzle-orm/postgres-js';"]),
    "import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';",
    "import { normalizeSchema } from '@archimancy/sdk/schema-runtime';",
    `import { applicationAdmittedContextDigest, applicationRequestContextValues, createApplicationQueryGateway, createApplicationQueryGatewayHttpHandler, createApplicationRuntimeJsonSchemaValidator, createApplicationQuerySelection, createApplicationRelationalContext, createApplicationSubscriptionLimiter, formatApplicationQueryErrorForLog, withApplicationDatabaseRuntimeResolver${hasNativeModelReads ? ', applicationPostgresSqlModelReadClients, applicationRelationalChangeScopes, withApplicationNativeModelReadClients' : ''}${relationalQueries.length > 0 && kubernetesQueries.length > 0 ? ', proxyApplicationQueryMultiplex' : ''} } from '@archimancy/archimancy/query-runtime';`,
    ...(acceptsHttpQueryAdmission
      ? ["import { verifyApplicationHttpQueryAdmission } from '@archimancy/archimancy/query-runtime';"]
      : []),
    ...(acceptsTaskQueryAdmission
      ? ["import { verifyApplicationTaskQueryAdmission } from '@archimancy/archimancy/task-query-runtime';"]
      : []),
    ...(onlineSources.length > 0 ? ["import { createValkeyOnlineProjectionReader } from '@archimancy/archimancy/projection-worker-runtime';"] : []),
    ...(analyticalSources.length > 0 ? ["import { createClickHouseAnalyticalProjectionReader } from '@archimancy/archimancy/projection-worker-runtime';"] : []),
    ...(searchContracts.length > 0
      ? [
          `import { ${mixedGatewaySql ? 'createPostgresApplicationSearchRuntimeFromSql' : 'createPostgresApplicationSearchRuntime'} } from '@archimancy/archimancy/search-runtime';`,
          "import { createApplicationRelationalSearchSources } from '@archimancy/search';",
          "import { createOpenSearchApplicationSearchRuntime } from '@archimancy/runtime-opensearch';",
        ]
      : []),
    ...(relationalQueries.some((query) => Boolean(query.selection))
      ? ["import { materializePostgresApplicationQuerySelection } from '@archimancy/runtime-postgres/query-selection';"]
      : []),
    ...(commands.length > 0 ? [`import { ${mixedGatewaySql ? 'createApplicationCommandGatewayWithSql' : 'createApplicationCommandGateway'} } from '@archimancy/archimancy/command-gateway-runtime';`] : []),
    ...(eventLogPublisher ? [eventLogPublisher.importSource] : []),
    ...(hasActorQueries ? [
      "import { AsyncLocalStorage } from 'node:async_hooks';",
      "import { applicationCausalPrincipalContext } from '@archimancy/core';",
      "import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';",
      "import { createApplicationActorTurnAuthority, installApplicationActorInvocationAuthorityResolver, installApplicationActorRuntimeResolver, withApplicationActorTurnAuthority } from '@archimancy/archimancy/actor-runtime';",
      "import { createPersistentLocalApplicationActorRuntime } from '@archimancy/archimancy/actor-runtime-local';",
      "import { createCelldApplicationActorRuntime } from '@archimancy/runtime-celld';",
    ] : []),
    ...(gatewayAuthorityDatabaseEnvironment(queries, commands, subscriptions)
      ? [
          generatedCompressedJsonImports,
          "import { createApplicationOperationAuthorityRuntime, admitApplicationProviderIdentityEvidence } from '@archimancy/operations';",
        ]
      : []),
    ...(internalPlacementRoutes.length > 0
      ? ["import { createApplicationInternalOperationHandler } from '@archimancy/operations';"]
      : []),
    ...(approvalGatedInternalRoutes
      ? ["import { createPostgresApplicationApprovalGate } from '@archimancy/approvals/gate';",
          "import { createHmac as createApprovalFormKey } from 'node:crypto';"]
      : []),
    ...(subscriptions.length > 0 ? [`import { createApplicationStreamSubscriptionGateway, ${[...new Set(subscriptions.map(({ stream }) => stream.catalog ? 'createPostgresApplicationCatalogStream' : 'createPostgresApplicationStream'))].join(', ')} } from '@archimancy/archimancy/subscription-runtime';`] : []),
    ...[...new Map(subscriptions.filter(({ stream }) => Boolean(stream.catalog?.predicateSource)).map(({ stream }) => [stream.id, stream])).values()].map((stream) => `import { callback as ${callbackVariable(stream.id, 'catalogPredicate')} } from './${callbackName(stream.id, 'catalog-predicate')}.generated.js';`),
    ...(signalStreams.length > 0 || hasActorQueries || hasAnonymousQueries
      ? [
          ...(signalStreams.length > 0 ? [
            "import { createApplicationSignalGateway, verifyApplicationHttpSignalAdmission } from '@archimancy/archimancy/signal-gateway';",
            "import { applicationSignalAccessAllows, applicationSignalIsActionable, createPostgresApplicationSignalStore } from '@archimancy/archimancy/signal-runtime';",
          ] : []),
          "import { applicationOperationInputDigest } from '@archimancy/archimancy/operation-runtime';",
          ...(signalStreams.length > 0 ? ["import { createApplicationAuthorizedReplayableStream } from '@archimancy/archimancy/subscription-runtime';"] : []),
        ]
      : []),
    ...(kubernetesQueries.length > 0 ? [
      "import { createArchimancyKubernetesGateway } from '@archimancy/server/kubernetes-gateway';",
      "import { createArchimancyLocalResourceClients } from '@archimancy/server/local-resource';",
    ] : []),
    ...(uniqueGatewayObjectStores(graph, gateway, queries).length > 0 ? [
      "import { createApplicationObjectStoreRuntimeHandle, installApplicationObjectStorageRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';",
      "import { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';",
    ] : []),
    ...(observability ? generatedApplicationTelemetryImports({
      boundaryRunner: true,
      carrierTransport: true,
      runtimeIntegrityObserver: kubernetesQueries.length > 0,
    }) : []),
    ...(identityPrivateRuntime ? [
      ...(privateProviderFileModule || privateProviderEffectsUseOnlyCapturedCallbacks(identityPrivateRuntime.effects)?[]:["import { readFile } from 'node:fs/promises';"]),
      ...identityPrivateRuntime.effects.providers.flatMap(provider => provider.branches.flatMap(branch => branch.runtime || branch.callbackRuntime ? [
        `import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
        `import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
      ] : [])),
    ] : []),
    ...(!authenticationRuntime ? ["import { callback as authenticateRequest } from './authentication.generated.js';"] : []),
    ...(capturedIdentityHttp ? ["import { callback as identityHttp } from './identity-http.generated.js';"] : []),
    ...(needsOptionalAuthentication && !authenticationRuntime ? ["import { callback as authenticateOptionalRequest } from './optional-authentication.generated.js';"] : []),
    ...(!identityPrivateRuntime && (gateway.identityReadinessSource || gateway.identityReadinessProfile)
      ? ["import { callback as verifyIdentityReadiness } from './identity-readiness.generated.js';"]
      : []),
    ...(gateway.authorizationReadinessSource ? ["import { callback as verifyAuthorizationReadiness } from './authorization-readiness.generated.js';"] : []),
    ...(memberModules.size ? ["import { createApplicationMemberSlot, invokeApplicationMember } from '@archimancy/runtime/member-slot';"] : []),
    ...queries.flatMap((query) => {
      const directSearchQuery = Boolean(query.search && query.search.mode !== 'source');
      return [
        ...(!directSearchQuery ? [`import { callback as ${callbackVariable(query.id, 'authorize')} } from './${callbackName(query.id, 'authorize')}.generated.js';`] : []),
        ...(!query.kubernetes && !directSearchQuery && !query.selection && !workflowObservation?.queryNodeIds.includes(query.id) ? [
          memberModules.has(callbackName(query.id, 'run'))
            ? `import { ${localQueryMemberExportName(callbackName(query.id, 'run'))} as ${callbackVariable(query.id, 'run')}, ${localQueryMemberExportName(callbackName(query.id, 'run'))}ArtifactId as ${callbackVariable(query.id, 'memberArtifactId')}, ${localQueryMemberExportName(callbackName(query.id, 'run'))}Bindings as ${callbackVariable(query.id, 'memberBindings')} } from './members.generated.js';`
            : `import { ${query.notificationStatusBindings?.length ? 'createCallback' : 'callback'} as ${callbackVariable(query.id, 'run')} } from './${callbackName(query.id, 'run')}.generated.js';`,
        ] : []),
        ...kubernetesQueryCallbacks(query).map(([property]) => {
          const role = kubernetesCallbackRole(property);
          return `import { callback as ${callbackVariable(query.id, role)} } from './${callbackName(query.id, role)}.generated.js';`;
        }),
      ];
    }),
    ...(commands.length > 0 ? ["import { callback as authorizeCommand } from './command-authorization.generated.js';"] : []),
    ...subscriptions.flatMap(({ subscription, stream }) => [
      `import { callback as ${callbackVariable(subscription.id, 'authorize')} } from './${callbackName(subscription.id, 'authorize')}.generated.js';`,
      ...(!stream.signal
        ? [`import { callback as ${callbackVariable(stream.id, 'streamAuthorize')} } from './${callbackName(stream.id, 'authorize-stream')}.generated.js';`]
        : []),
    ]),
    ...catalogSourceAuthorizers.map((source) =>
      `import { callback as ${callbackVariable(source.id, 'catalogSourceAuthorize')} } from './${callbackName(source.id, 'catalog-source-authorize')}.generated.js';`),
  ].join('\n');
  const databaseDeclarations = databases.map((database) => {
    const name = databaseVariable(database.name), connection = readSelectedEnvironment(database.connectionEnvName);
    if (!closedQuerySql && notificationStatusDatabases.has(database.name)) {
      return `const ${name}Binding = ${databaseBindingSource(database)};
const ${name}Runtime = createApplicationPostgresDrizzle(${connection});
const ${name}Sql = ${name}Runtime.database.$client;
const ${name}Db = ${name}Runtime.database;`;
    }
    return `const ${name}Binding = ${databaseBindingSource(database)};\n${closedQuerySql
      ? `const ${name}Runtime = ${querySqlFactory}(${connection});\nconst ${name}Sql = ${name}Runtime.client;\nconst ${name}Db = ${name}Runtime.database;`
      : `const ${name}Sql = ${generatedSharedPostgresClient(connection, 'relational')};\nconst ${name}Db = drizzle(${name}Sql);`}`;
  }).join('\n');
  const notificationStatusDeclarations = notificationStatusQueries.length
    ? generatedNotificationStatusSnapshots(notificationStatusQueries, graph, workflowObservation?.queryNodeIds)
    : '';
  const onlineSourceDeclarations = onlineSources.map((contract) => generatedGatewayOnlineProjectionSource(graph.metadata.name, contract)).join('\n');
  const gatewayObjectStores = uniqueGatewayObjectStores(graph, gateway, queries);
  const objectStorageDeclarations = generatedGatewayObjectStorageRuntime(gatewayObjectStores);
  const analyticalSourceDeclarations = analyticalSources.map(generatedGatewayAnalyticalProjectionSource).join('\n');
  const queryOnlySearchGateway = commands.length === 0 && subscriptions.length === 0 && !hasActorQueries;
  const searchSourceDeclarations = searchContracts
    .map(contract => generatedGatewaySearchSource(contract, mixedGatewaySql, queryOnlySearchGateway))
    .join('\n');
  const projectionSourceByQuery = new Map([
    ...onlineSources.map((contract) => [contract.query.id, projectionQuerySourceVariable(contract.query.id)] as const),
    ...analyticalSources.map((contract) => [contract.query.id, projectionQuerySourceVariable(contract.query.id)] as const),
    ...searchContracts.map((contract) => [
      contract.query.id,
      searchQuerySourceVariable(contract.query.id),
    ] as const),
  ]);
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = jsonPool.emit;
  const lakehouseRuntime = generatedApplicationLakehouseRuntimeSource({
    graph,
    executionTarget,
    members: queries,
    emitJson,
    readEnvironment: readSelectedEnvironment,
    includeSchemaImport: false,
  });
  const queryDeclarations = relationalQueries.map((query) =>
    query.search && query.search.mode !== 'source'
      ? generatedSearchQueryBinding(
          query,
          graphReadNames(graph, query),
          projectionSourceByQuery.get(query.id),
          gatewaySearchContract(graph, query),
        )
      : generatedQueryBinding(
          query,
          graphReadNames(graph, query),
          projectionSourceByQuery.get(query.id),
          graph,
          memberModules.has(callbackName(query.id, 'run')),
          emitJson,
          nativeReadModelGroupsByQuery.get(query.id) ?? [],
          query.search ? gatewaySearchContract(graph, query) : undefined,
          gateway.objectStores,
        )).join(',\n');
  const kubernetesQueryDeclarations = kubernetesQueries.map((query) => generatedKubernetesQueryBinding(query, graph, gatewayNamespace)).join(',\n');
  const authorityDatabaseEnvironment = gatewayAuthorityDatabaseEnvironment(queries, commands, subscriptions);
  if (hasAnonymousQueries && !authorityDatabaseEnvironment) throw new Error('Anonymous queries require canonical operation authority storage.');
  if (applicationGraphUsesIdentityEvidence(graph)
    && (!authorityDatabaseEnvironment || authorityDatabaseEnvironment !== applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph))) {
    throw new Error('IdentityProvider.fromEvidence requires the same canonical application authority in the query gateway and host.');
  }
  const operationAuthority = authorityDatabaseEnvironment
    ? generatedGatewayOperationAuthority(graph, authorityDatabaseEnvironment, operationCatalog, mixedGatewaySql ? 'mixed' : closedQuerySql ? 'query' : 'ordinary')
    : '';
  const actorRuntime = hasActorQueries
    ? generatedGatewayActorRuntime(graph, actorQueries, operationCatalog)
    : '';
  const commandGateway = commands.length > 0 && eventLog && operationCatalog
    ? generatedCommandGateway(graph, gateway, commands, operationCatalog, eventLog, mixedGatewaySql, anonymousCommands)
    : 'const commandGateway = undefined;';
  const streamGateway = generatedStreamSubscriptionGateway(
    graph,
    gateway,
    subscriptions,
    operationCatalog,
    Boolean(authorityDatabaseEnvironment),
  );
  const signalGateway = generatedSignalGateway(
    graph,
    gateway,
    signalStreams,
    operationCatalog,
    Boolean(authorityDatabaseEnvironment),
    () => readSelectedEnvironment('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  );
  const internalOperationHandler = generatedGatewayInternalOperationHandler(
    graph,
    gateway,
    queries,
    commands,
    operationCatalog,
    internalPlacementRoutes,
    Boolean(authorityDatabaseEnvironment),
    internalPlacementRoutes.length > 0 ? readSelectedEnvironment('ARCHIMANCY_INTERNAL_OPERATION_SECRET') : "requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')",
  );
  // The gateway that runs the approval gate serves its pages through the
  // identity provider's HTTP surface, which reads the browser's session: its
  // provider-private runtime, or else its captured HTTP protocol.
  if (approvalGatedInternalRoutes && !authenticationRuntime && !capturedIdentityHttp) {
    const profile = selectedApplicationProfileAuthority(graph);
    throw new Error(`Generated gateway ${gateway.id} receives approval-gated operations, but ${profile ? `the IdentityProvider selected by profile ${profile}` : 'its IdentityProvider'} has no HTTP surface to serve approval pages. `
      + (gateway.authenticationOrigin === 'identity-provider'
        ? `Select ${profile ? `for profile ${profile} ` : ''}an IdentityProvider that serves HTTP (a provider-private runtime, or IdentityProvider.from(..., { handle })), or remove .requireApproval(...) from the operations this gateway receives.`
        : 'Authenticate this gateway through the IdentityProvider (omit deployment.authenticate), or remove .requireApproval(...) from the operations this gateway receives.'));
  }
  const approvalIdentity = authenticationRuntime ? privateImplementation : capturedIdentityHttp ? 'Object.freeze({ handle: identityHttp })' : undefined;
  const approvalPages = approvalGatedInternalRoutes && approvalIdentity
    ? `const approvalDecisions = Object.freeze({ review: approvalGate.review, decide: approvalGate.decide });
const approvalBindingSecret = createApprovalFormKey('sha256', ${readSelectedEnvironment('ARCHIMANCY_INTERNAL_OPERATION_SECRET')})
  .update('archimancy/approval-form/v1').digest('base64url');
async function handleApprovalPage(request) {
  if (!new URL(request.url).pathname.startsWith(${JSON.stringify(`${applicationPublicPagePaths(graph.metadata.publicRoutes).approvals}/`)})) return undefined;
  const identity = ${approvalIdentity};
  if (typeof identity?.handle !== 'function') return new Response('Approval pages are unavailable.', { status: 404 });
  return await identity.handle(request, Object.freeze({ approvals: approvalDecisions, approvalBindingSecret, approvalsPath: ${JSON.stringify(applicationPublicPagePaths(graph.metadata.publicRoutes).approvals)} }));
}`
    : '';
  const providerReadinessChecks = [
    ...(authorityDatabaseEnvironment
      ? ["readinessCheck('operation-authority', () => prepareOperationAuthority())"]
      : []),
    ...(approvalGatedInternalRoutes ? ["readinessCheck('approvals', () => approvalGate.prepare())"] : []),
    ...databases.map(
      (database) =>
        `readinessCheck(${JSON.stringify(`database:${database.name}`)}, () => ${databaseVariable(database.name)}Sql.unsafe('SELECT 1 AS archimancy_ready'))`,
    ),
    ...(signalStreams.length > 0
      ? ["readinessCheck('signal-store', () => signalStore.read('__archimancy_readiness__'))"]
      : []),
    ...(commands.length > 0 && eventLog && operationCatalog
      ? ["readinessCheck('command-gateway', () => commandGateway?.ready({ includeEventLog: false }))"]
      : ["readinessCheck('command-gateway', () => commandGateway?.ready())"]),
    "readinessCheck('kubernetes-gateway', () => kubernetesGateway?.ready())",
    identityPrivateRuntime
      ? `readinessCheck('identity', () => ${privateImplementation}?.ready?.())`
      : gateway.identityReadinessSource || gateway.identityReadinessProfile
      ? "readinessCheck('identity', () => verifyIdentityReadiness())"
      : "readinessCheck('identity', () => undefined)",
    gateway.authorizationReadinessSource
      ? "readinessCheck('authorization', () => verifyAuthorizationReadiness())"
      : "readinessCheck('authorization', () => undefined)",
  ];
  const requiredSearchReadinessChecks = searchContracts
    .filter(contract => contract.index.search.readiness.failurePolicy === 'block')
    .map(contract =>
      `readinessCheck(${JSON.stringify(`search:${contract.query.id}`)}, () => ${searchRuntimeVariable(contract.query.id)}.refresh())`,
    );
  const degradedSearchReadinessChecks = searchContracts
    .filter(contract => contract.index.search.readiness.failurePolicy === 'degrade')
    .map(contract =>
      `readinessCheck(${JSON.stringify(`search:${contract.query.id}`)}, () => ${searchRuntimeVariable(contract.query.id)}.refresh())`,
    );
  const mixedQueryMultiplex = relationalQueries.length > 0 && kubernetesQueries.length > 0
    ? `const relationalQueryIds = new Set(${JSON.stringify(relationalQueries.map((query) => query.publicId ?? `${query.name}.${query.version}`))});
const kubernetesQueryIds = new Set(${JSON.stringify(kubernetesQueries.map((query) => query.publicId ?? `${query.name}.${query.version}`))});
async function handleMixedQueryMultiplex(request) {
  return proxyApplicationQueryMultiplex(request, {
    resolve: (query) => relationalQueryIds.has(query)
      ? { id: 'relational', handle }
      : kubernetesQueryIds.has(query)
        ? { id: 'kubernetes', handle: (targetRequest) => kubernetesGateway.handle(prefixKubernetesRequest(targetRequest)) }
        : undefined,
    onUpstreamError: (error, targets) => console.error('Mixed query multiplex upstream failed for ' + targets.join(', ') + ':', error),
  });
}`
    : 'async function handleMixedQueryMultiplex() { return undefined; }';
  const publicRoutesConfig = graph.metadata.publicRoutes;
  const publicQueryRouteAliases = gateway.visibility === 'internal'
    ? {}
    : Object.fromEntries(
        relationalQueries.flatMap((query) => {
          const internalId = query.publicId ?? `${query.name}.${query.version}`;
          const slug = resolveApplicationPublicQuerySlug(
            internalId,
            query.publicRoute ?? query.authority?.publicRoute,
            publicRoutesConfig?.opaqueQuerySlugs ?? Boolean(publicRoutesConfig?.basePath),
          );
          return slug && slug !== internalId ? [[slug, internalId] as const] : [];
        }),
      );
  const hideInternalQueryIds = gateway.visibility !== 'internal'
    && Boolean(publicRoutesConfig?.hideFrameworkRoutes ?? publicRoutesConfig?.basePath);
  const neutralQueryWireProtocol = gateway.visibility !== 'internal' && Boolean(publicRoutesConfig?.basePath);
  return jsonPool.finalize(`${imports}
${lakehouseRuntime.imports.join('\n')}
${privateProviderSource?.imports ?? ''}
${jsonPool.declarationsPlaceholder}
${memberModules.size ? `export * from './members.generated.js';\nexport async function ${localQueryMemberStartup}() {` : ''}
${generatedMainModuleEnteredSource}

${generatedRequiredEnvSource}
${generatedRequiredIntegerEnvSource('range')}
${privateProviderSource?.initialization ?? ''}
${privateAuthentication ? `const authenticateRequest = ${privateAuthentication};` : ''}
${privateOptionalAuthentication ? `const authenticateOptionalRequest = ${privateOptionalAuthentication};` : ''}
function schema(json, name) { return createApplicationRuntimeJsonSchemaValidator(json, name); }
function strictSchema(json, name) { const normalized = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema: json }, name); return (value) => { const result = normalized.validate(value); if (!result.ok) throw createApplicationSchemaValidationFailure(name + ' validation failed.', result.error); return result.value; }; }
const cursorSecret = ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_CURSOR_SECRET') : "requiredEnv('ARCHIMANCY_CURSOR_SECRET')"};
const contextSecret = ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_CONTEXT_SECRET') : "requiredEnv('ARCHIMANCY_CONTEXT_SECRET')"};
${eventLogPublisher?.declarationSource ?? ''}
${databaseDeclarations}
${objectStorageDeclarations}
${notificationStatusDeclarations}
${onlineSourceDeclarations}
${analyticalSourceDeclarations}
${searchSourceDeclarations}
${operationAuthority}${workflowObservation ? '\n' + workflowObservation.declarations : ''}
${actorRuntime}
${lakehouseRuntime.source}
${authorityDatabaseEnvironment ? `async function admitGatewayPrincipal(admission, trustedContextDigest) {
  if (admission?.kind === 'provider-identity-evidence') {
    return (await admitApplicationProviderIdentityEvidence(admission, operationAuthority, trustedContextDigest, { audience: [${JSON.stringify(gateway.id)}] })).principal;
  }
  return operationAuthority.admitPrincipal({
    id: admission.principal.id,
    identity: admission.principal.identity,
    kind: admission.principal.kind,
    authenticationMethod: admission.principal.authenticationMethod,
    audience: [${JSON.stringify(gateway.id)}],
    ...(admission.principal.expiresAt ? { expiresAt: admission.principal.expiresAt } : {}),
    ...(admission.principal.sessionId ? { sessionId: admission.principal.sessionId } : {}),
    ...(admission.principal.clientId ? { clientId: admission.principal.clientId } : {}),
    ...(admission.principal.flowId ? { flowId: admission.principal.flowId } : {}),
    ...(admission.principal.roles ? { roles: admission.principal.roles } : {}),
    ...(admission.principal.attributes ? { attributes: admission.principal.attributes } : {}),
  }, trustedContextDigest);
}` : ''}
${memberModules.size ? `// A selected Local worker host constructs the slots with its provider.
// The program holds only member definitions; no provider or receiver code.
const localMemberDefinitions = new Map([${relationalQueries.filter(query => memberModules.has(callbackName(query.id, 'run'))).map(query =>
    `[${JSON.stringify(query.id)}, Object.freeze({ compatibilityId: ${JSON.stringify(memberCompatibility)}, initial: { artifactId: ${callbackVariable(query.id, 'memberArtifactId')}, generation: 1, handler: ${callbackVariable(query.id, 'run')} }, bindings: ${callbackVariable(query.id, 'memberBindings')}.values, bindingNames: ${callbackVariable(query.id, 'memberBindings')}.names })]`).join(', ')}]);
const registerLocalMemberSlots = globalThis[Symbol.for(${JSON.stringify(applicationLocalMemberUpdateRegistration)})];
const localMemberSlots = typeof registerLocalMemberSlots === 'function' ? registerLocalMemberSlots(localMemberDefinitions) : undefined;
${relationalQueries.filter(query => memberModules.has(callbackName(query.id, 'run'))).map(query =>
    `const ${callbackVariable(query.id, 'memberSlot')} = localMemberSlots?.get(${JSON.stringify(query.id)}) ?? createApplicationMemberSlot(localMemberDefinitions.get(${JSON.stringify(query.id)}));`).join('\n')}` : ''}
const queries = [${queryDeclarations}];
const subscriptionLimiter = createApplicationSubscriptionLimiter(${JSON.stringify(gateway.subscriptionLimits)});
async function admitRequest(request, required = false) { const admitted = await authenticateRequest(request); if (admitted === undefined) { if (required) throw new Error('Gateway authentication failed.'); return undefined; } if (!admitted || typeof admitted !== 'object') throw new Error('Gateway authentication returned an invalid admission.'); return admitted; }
async function admitExternalQuery(request, query, input) {
  ${hasAnonymousQueries ? `const anonymousOperation = (${JSON.stringify(anonymousQueries)})[query.id];
  if (anonymousOperation) {
    if (request.headers.has('x-archimancy-http-query') || request.headers.has('x-archimancy-task-query')) return undefined;
    const optional = await authenticateOptionalRequest(request);
    if (optional?.state === 'authenticated' && optional.admission && typeof optional.admission === 'object') return optional.admission;
    if ((optional?.state === 'absent' || optional?.state === 'rejected')
      && Object.keys(optional).every(key => key === 'state')) {
      return optional.state === 'absent'
        ? { kind: 'anonymous-query', operationId: anonymousOperation, inputDigest: applicationOperationInputDigest(input) }
        : undefined;
    }
    throw new Error('Optional authentication callback returned an invalid result.');
  }` : ''}

  return admitRequest(request);
}
${hasAnonymousQueries ? `// A signed workload read on behalf of an unauthenticated requester is admitted only for a query declared public to anonymous readers.
function admitAnonymousHttpQuery(query, input) {
  const operationId = (${JSON.stringify(anonymousQueries)})[query.id];
  if (!operationId) throw new Error('archimancy-http-query-admission-invalid');
  return { kind: 'anonymous-query', operationId, inputDigest: applicationOperationInputDigest(input) };
}
` : ''}async function admitQuery(request, query, input) {
  ${authoredReadRoutes.length > 0 ? `// Only authored read aliases admit users directly; canonical internal routes
  // still require signed workload admission below. The HTTP adapter preserves
  // the original request and resolves its query from this same route table.
  if ((${JSON.stringify(authoredReadRoutes)}).some(route => route.method === request.method &&
    route.path === new URL(request.url).pathname && route.query === query.id)) return admitExternalQuery(request, query, input);` : ''}
  ${acceptsHttpQueryAdmission ? `const http = await verifyApplicationHttpQueryAdmission({
    request, admissionSecret: ${readSelectedEnvironment('ARCHIMANCY_INTERNAL_OPERATION_SECRET')}, audience: ${JSON.stringify(gateway.id)}, query: query.id, input,
    allowedOperations: (${JSON.stringify(httpQueryOperations)})[query.id] ?? [],
  }); if (http) return http.kind === 'anonymous-http-query' ? ${hasAnonymousQueries ? `admitAnonymousHttpQuery(query, input)` : `undefined`} : http;` : ''}
  ${acceptsTaskQueryAdmission
  ? `const internal = await verifyApplicationTaskQueryAdmission({ request, cursorSecret: ${readSelectedEnvironment('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET')}, audience: ${JSON.stringify(gateway.id)}, query: query.id, input }); if (internal) return internal;`
  : ''}
  ${gateway.visibility === 'internal'
    ? "throw new Error('Internal query gateway requires signed workload admission.');"
    : 'return admitExternalQuery(request, query, input);'} }
const gateway = queries.length > 0 ? createApplicationQueryGateway({
  queries,
  cursorSecret,
  // Browser disconnect propagation is runtime-adapter dependent. Keep every
  // upstream SSE lease independently bounded so an abandoned proxied request
  // cannot occupy gateway or HTTP client capacity for the five-minute generic
  // default. Query clients reconnect from their signed cursor.
  heartbeatMs: 15_000,
  maxSessionMs: 20_000,
  subscriptionLimits: ${JSON.stringify(gateway.subscriptionLimits)},
  subscriptionLimiter,
  ${workflowObservation ? workflowObservation.execute(hasActorQueries ? 'actor' : 'ordinary') : hasActorQueries ? `execute: (execution, run) => executeGatewayQuery(execution, run),` : ''}
  ${hasAnonymousQueries ? `admitAnonymous: async ({ query, input }) => {
    const anonymousOperation = (${JSON.stringify(anonymousQueries)})[query.id];
    if (!anonymousOperation) throw new Error('ANONYMOUS_QUERY_NOT_ENABLED');
    const values = {};
    const principal = await operationAuthority.admitAnonymousQuery({
      operationId: anonymousOperation, audience: ${JSON.stringify(gateway.id)}, inputDigest: applicationOperationInputDigest(input),
      trustedContextDigest: applicationAdmittedContextDigest({ values, digestSecret: contextSecret }),
    });
    return { principal, admittedContext: { values, digestSecret: contextSecret } };
  },` : ''}
  authenticate: async (request, query, input) => {
    const admitted = await admitQuery(request, query, input);
    if (admitted === undefined) return undefined;
    ${hasAnonymousQueries ? `if (admitted.kind === 'anonymous-query') {
      const values = {};
      const digest = applicationAdmittedContextDigest({ values, digestSecret: contextSecret });
      const principal = await operationAuthority.admitAnonymousQuery({
        operationId: admitted.operationId, audience: ${JSON.stringify(gateway.id)}, inputDigest: admitted.inputDigest, trustedContextDigest: digest,
      });
      return { principal, admittedContext: { values, digestSecret: contextSecret } };
    }` : ''}
    const trustedContext = admitted.trustedContext ?? {};
    const trustedContextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
    const principal = ${authorityDatabaseEnvironment ? 'await admitGatewayPrincipal(admitted, trustedContextDigest)' : 'admitted.principal'};
    return {
      principal,
      admittedContext: {
        values: applicationRequestContextValues(principal, principal.authorityRevision, trustedContext),
        digestSecret: contextSecret,
      },
    };
  },
  ${authorityDatabaseEnvironment ? generatedQueryAuthority(graph, gateway, relationalQueries, operationCatalog) : ''}
  ${signalStreams.length > 0 ? `authorizeOutputCapability: async ({ identity, capability }) => {
    const signal = await signalStore.read(capability.issuance.id);
    if (
      !signal
      || signal.contract.id !== capability.contract.id
      || signal.contract.name !== capability.contract.name
      || signal.contract.version !== capability.contract.version
    ) return false;
    return Boolean(await authorizeSignalOperation({
      principal: identity.principal,
      contextDigest: applicationAdmittedContextDigest(identity.admittedContext),
    }, signal, undefined, { signalId: signal.id }));
  },` : ''}
  context: (identity${notificationStatusQueries.length ? ', query' : ''}) => createApplicationRelationalContext({ databases: [${databases.map((database) => `{ binding: ${databaseVariable(database.name)}Binding, db: ${databaseVariable(database.name)}Db }`).join(', ')}], admittedContext: identity.admittedContext${notificationStatusQueries.length ? ', notificationStatus: notificationStatusSnapshots.get(query.id)' : ''} }),
}) : undefined;
${kubernetesQueries.length > 0 ? `const localResourceClients = process.env.ARCHIMANCY_LOCAL_RESOURCE_URL && process.env.ARCHIMANCY_LOCAL_RESOURCE_TOKEN
  ? createArchimancyLocalResourceClients({
      baseUrl: process.env.ARCHIMANCY_LOCAL_RESOURCE_URL,
      token: process.env.ARCHIMANCY_LOCAL_RESOURCE_TOKEN,
    })
  : undefined;` : `const localResourceClients = undefined;`}
const kubernetesGateway = ${kubernetesQueries.length > 0 ? `createArchimancyKubernetesGateway({
  ...(localResourceClients ?? {}),
  ...(localResourceClients ? {} : { inCluster: true }),
  authenticate: async (request, operation) => operation?.kind === 'query' ? admitQuery(request, operation, operation.input).then(admitted => { if (admitted === undefined) throw new Error('Gateway authentication failed.'); return admitted; }) : admitRequest(request, true),
  cursorSecret,
  queries: [${kubernetesQueryDeclarations}],
  subscriptionLimits: ${JSON.stringify(gateway.subscriptionLimits)},
  ${observability ? 'observeRuntimeIntegrity: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  ${observability ? `queryTelemetry: {
    run: (query, operation, execute) => runApplicationTelemetryBoundary({ kind: 'query', identity: query, definition: operation, relationship: 'synchronous' }, execute),
  },` : ''}
  onError: (error, operation) => console.error('Archimancy Kubernetes query request failed', {
    ...operation,
    ...formatApplicationQueryErrorForLog(error),
  }),
})` : 'undefined'};
${commandGateway}
${signalGateway}
${streamGateway}
${internalOperationHandler}
${approvalPages}
const getReadPaths = new Set(${JSON.stringify(authoredReadRoutes.map(route => route.path))});
${postRoutes.length > 0 ? `const postReadPaths = new Set(${JSON.stringify(postRoutes.map(route => route.path))});
const maxAuthoredQueryPostRequestBytes = 1_048_576; // Same existing query HTTP default; bounded before Node concatenation.
class QueryPostRequestTooLarge extends Error {}
function readAuthoredQueryPostBody(request, signal) {
  return new Promise((resolve, reject) => {
    let chunks = [], bytes = 0, settled = false;
    const cleanup = () => { request.removeListener('data', data); request.removeListener('end', end); request.removeListener('error', fail); request.removeListener('aborted', aborted); signal.removeEventListener('abort', aborted); };
    const fail = error => { if (settled) return; settled = true; chunks = []; cleanup(); request.once('error', () => {}); request.resume(); reject(error); };
    const aborted = () => fail(new Error('Query request aborted.'));
    const data = chunk => { bytes += chunk.length; if (bytes > maxAuthoredQueryPostRequestBytes) fail(new QueryPostRequestTooLarge()); else chunks.push(chunk); };
    const end = () => { if (settled) return; settled = true; cleanup(); resolve(Buffer.concat(chunks, bytes)); };
    request.on('data', data); request.once('end', end); request.once('error', fail); request.once('aborted', aborted); signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    else if (Number(request.headers['content-length']) > maxAuthoredQueryPostRequestBytes) fail(new QueryPostRequestTooLarge());
  });
}` : ''}
const handle = gateway ? createApplicationQueryGatewayHttpHandler(gateway, {
  getRoutes: ${JSON.stringify(getRoutes)},
  postRoutes: ${JSON.stringify(postRoutes)},
  basePath: ${JSON.stringify(gateway.routes.snapshots.split('/:query/')[0]?.replace(/^\//, '') || 'queries')},
  ${Object.keys(publicQueryRouteAliases).length > 0 ? `routeAliases: ${JSON.stringify(publicQueryRouteAliases)},` : ''}
  ${hideInternalQueryIds ? 'hideInternalIds: true,' : ''}
  ${hideInternalQueryIds && (acceptsHttpQueryAdmission || acceptsTaskQueryAdmission) ? `allowInternalIdRequest: async (request, requestedQuery, input) => {
    ${acceptsHttpQueryAdmission ? `if (request.headers.has('x-archimancy-http-query')) {
      try {
        const http = await verifyApplicationHttpQueryAdmission({
          request, admissionSecret: ${readSelectedEnvironment('ARCHIMANCY_INTERNAL_OPERATION_SECRET')}, audience: ${JSON.stringify(gateway.id)}, query: requestedQuery, input,
          allowedOperations: (${JSON.stringify(httpQueryOperations)})[requestedQuery] ?? [],
        });
        if (http) return true;
      } catch {}
    }` : ''}
    ${acceptsTaskQueryAdmission ? `if (request.headers.has('x-archimancy-task-query')) {
      try {
        const internal = await verifyApplicationTaskQueryAdmission({
          request, cursorSecret: ${readSelectedEnvironment('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET')}, audience: ${JSON.stringify(gateway.id)}, query: requestedQuery, input,
        });
        if (internal) return true;
      } catch {}
    }` : ''}
    return false;
  },` : ''}
  ${neutralQueryWireProtocol ? "wireProtocol: 'neutral'," : ''}
  onError: (error, context) => console.error('Archimancy query request failed', {
    ...context,
    ...formatApplicationQueryErrorForLog(error),
  }),
}) : undefined;
${mixedQueryMultiplex}
${observability ? generatedApplicationTelemetryRuntimeSource({ application: graph.metadata.name, service: `query-gateway:${gateway.name}` }) : ''}
let ready = false; let initialized = false; let stopping = false; let lastDependencyError; let degradedDependencyError;
const pendingReadinessDependencies = new Map();
const dependencyMonitor = new AbortController();
async function handleGatewayRequest(request) { if (handle && getReadPaths.has(new URL(request.url).pathname)) return handle(request); ${approvalPages ? 'const approvalPage = await handleApprovalPage(request); if (approvalPage) return approvalPage; ' : ''}const internalResponse = internalOperationHandler ? await internalOperationHandler(request.clone()) : undefined; const multiplexResponse = internalResponse || await handleMixedQueryMultiplex(request.clone()); const commandResponse = multiplexResponse || !commandGateway ? undefined : await commandGateway.handle(request.clone()); const signalResponse = multiplexResponse || commandResponse || !signalGateway ? undefined : await signalGateway.handle(request.clone()); const streamResponse = multiplexResponse || commandResponse || signalResponse || !streamGateway ? undefined : await streamGateway.handle(request.clone()); const kubernetesResponse = multiplexResponse || commandResponse || signalResponse || streamResponse || !kubernetesGateway ? undefined : await kubernetesGateway.handle(prefixKubernetesRequest(request.clone())); const relationalResponse = multiplexResponse || commandResponse || signalResponse || streamResponse || (kubernetesResponse && kubernetesResponse.status !== 404) || !handle ? undefined : await handle(request); return internalResponse ?? multiplexResponse ?? commandResponse ?? signalResponse ?? streamResponse ?? (kubernetesResponse?.status !== 404 ? kubernetesResponse : undefined) ?? relationalResponse ?? new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } }); }
const server = createServer(async (incoming, outgoing) => { const requestController = new AbortController(); const abortRequest = () => requestController.abort(); incoming.once('aborted', abortRequest); outgoing.once('close', abortRequest); try { ${generatedHealthProbeBranchSource({
  livePath: '/live',
  readyPath: '/ready',
  readyExpression: 'ready && !stopping',
  bodyExpression: `{ ready, degraded: Boolean(degradedDependencyError), stopping, lastDependencyError, degradedDependencyError, pendingDependencies: [...pendingReadinessDependencies.keys()], operationAuthorityPhase: ${authorityDatabaseEnvironment ? 'operationAuthority.preparationPhase' : 'undefined'}, operationAuthorityWaitPoint: ${authorityDatabaseEnvironment ? 'operationAuthority.preparationWaitPoint?.point' : 'undefined'}, operationAuthorityWaitSinceUnixMs: ${authorityDatabaseEnvironment ? 'operationAuthority.preparationWaitPoint?.sinceUnixMs' : 'undefined'} }`,
})} if (!initialized) { outgoing.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' }); outgoing.end(JSON.stringify({ error: 'not_ready' })); return; } if (stopping) outgoing.setHeader('connection', 'close'); const request = await webRequest(incoming, requestController.signal); const response = ${observability ? `await runApplicationTelemetryBoundary({ kind: 'http', identity: 'query-gateway.request', relationship: 'synchronous', parent: decodeApplicationTelemetryCarrier(request.headers.get(applicationTelemetryCarrierHeaderName)), attributes: { 'http.request.method': request.method, 'url.path': new URL(request.url).pathname.slice(0, 512) } }, () => handleGatewayRequest(request))` : 'await handleGatewayRequest(request)'}; await writeResponse(outgoing, response); } catch (error) { if (!requestController.signal.aborted) { ${postRoutes.length > 0 ? "if (error instanceof QueryPostRequestTooLarge) { outgoing.writeHead(413, { 'content-type': 'application/json' }); outgoing.end(JSON.stringify({ error: 'request_too_large' })); } else " : ''}{ console.error(error); if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' }); outgoing.end(JSON.stringify({ error: 'internal_error' })); } } } finally { incoming.removeListener('aborted', abortRequest); outgoing.removeListener('close', abortRequest); } });
${generatedListenHttpServerSource({
  portExpression: `Number(process.env.ARCHIMANCY_HTTP_PORT ?? '${gateway.deployment?.port ?? 8080}')`,
  hostExpression: executionTarget === 'local' ? "process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK ? '127.0.0.1' : '0.0.0.0'" : "'0.0.0.0'",
  ...(executionTarget === 'local'
    ? {
        beforeListen: `server.prependListener('request', (incoming, outgoing) => {
  const check = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
  if (incoming.url === '/ready' && check && incoming.headers['x-archimancy-local-listener-check'] === check) {
    outgoing.setHeader('x-archimancy-local-listener-check', check);
  }
});`,
      }
    : {}),
})}
async function monitorDependencies() { let lastLoggedDegradedDependencyError; while (!stopping) { try { await Promise.all([${[...providerReadinessChecks, ...requiredSearchReadinessChecks].join(', ')}]); const degraded = (await Promise.all([${[
    ...(commands.length > 0 && eventLog && operationCatalog
      ? ["recoverableCommandEventLogReadiness(() => readinessCheck('command-gateway:event-log', () => applicationEventLogPublisher?.verify?.()))"]
      : []),
    ...[...onlineSources, ...analyticalSources].map(contract =>
      `recoverableProjectionReadiness(() => ${projectionQuerySourceVariable(contract.query.id)}.revision())`,
    ),
    ...degradedSearchReadinessChecks.map(check =>
      `recoverableSearchReadiness(() => ${check})`,
    ),
  ].join(', ')}])).filter(Boolean); initialized = true; ready = true; lastDependencyError = undefined; degradedDependencyError = degraded[0]; if (degradedDependencyError !== lastLoggedDegradedDependencyError) { if (degradedDependencyError) { if (!stopping) console.warn(JSON.stringify({ event: 'archimancy-gateway-dependency-degraded', error: degradedDependencyError })); } else if (lastLoggedDegradedDependencyError) { if (!stopping) console.info(JSON.stringify({ event: 'archimancy-gateway-dependency-recovered' })); } lastLoggedDegradedDependencyError = degradedDependencyError; } } catch (error) { ready = false; lastDependencyError = providerReadinessError(error); degradedDependencyError = undefined; if (!stopping) console.error(lastDependencyError); } await abortableSleep(5000, dependencyMonitor.signal); } }
const dependencyMonitorTask = monitorDependencies();
async function readinessCheck(boundary, check) { pendingReadinessDependencies.set(boundary, (pendingReadinessDependencies.get(boundary) ?? 0) + 1); const isTransient = (error) => { const readProp = (obj, key) => { const desc = Object.getOwnPropertyDescriptor(obj, key); if (desc) return Object.hasOwn(desc, 'value') ? desc.value : undefined; try { return Reflect.get(obj, key); } catch { return undefined; } }; const transient08P01 = /server_login_retry|server login has been failing|server conn crashed|pgbouncer cannot connect to server|connect failed|connect timeout|server_connect_timeout|client_login_timeout|query_wait_timeout|server closed the connection unexpectedly|cannot connect now|too many clients|no more connections allowed|database system is starting up|database system is in recovery|database system is shutting down/iu; const seen = new Set(); let current = error; for (let depth = 0; depth <= 6 && current && typeof current === 'object'; depth += 1) { if (seen.has(current)) return false; seen.add(current); const message = readProp(current, 'message'); const messageText = typeof message === 'string' ? message : ''; for (const key of ['code', 'sqlState']) { const code = readProp(current, key); if (typeof code === 'string' && (code === '08000' || code === '08001' || code === '08003' || code === '08004' || code === '08006' || code === '08007' || code === '57P01' || code === '57P02' || code === '57P03' || code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE' || code === 'CONNECTION_CLOSED' || code === 'CONNECTION_ENDED' || code === 'CONNECT_TIMEOUT' || (code === '08P01' && transient08P01.test(messageText)))) return true; } if (messageText && /server_login_retry|server login has been failing/iu.test(messageText)) return true; current = readProp(current, 'cause'); } return false; }; try { try { return await check(); } catch (error) { if (!stopping && boundary.startsWith('database:') && isTransient(error)) return await check(); throw error; } } catch (error) { throw new Error('Provider ' + boundary + ' not ready.', { cause: error }); } finally { const remaining = pendingReadinessDependencies.get(boundary) - 1; if (remaining > 0) pendingReadinessDependencies.set(boundary, remaining); else pendingReadinessDependencies.delete(boundary); } }
function providerReadinessError(error) { if (!(error instanceof Error)) return 'Provider readiness failed.'; const cause = error.cause; return cause === undefined || cause === error ? error.message : error.message + ' ' + providerReadinessError(cause); }
async function recoverableCommandEventLogReadiness(check) { try { await check(); } catch (error) { return providerReadinessError(error); } }
async function recoverableSearchReadiness(check) { try { await check(); } catch (error) { return providerReadinessError(error); } }
async function recoverableProjectionReadiness(check) { try { await check(); } catch (error) { if (!isRecoverableProjectionReadinessError(error)) throw error; return error instanceof Error ? error.message : String(error); } }
function isRecoverableProjectionReadinessError(error) { if (!error || typeof error !== 'object') return false; const code = Reflect.get(error, 'code'); return code === 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE' || code === 'ARCHIMANCY_ANALYTICAL_PROJECTION_NOT_CONFIGURED'; }
${generatedAbortableSleepSource}
// Authored query POST has the bound above; other body paths need a transport cap. Signals do not preempt schema CPU.
// See docs/json-schema-validation-budget.md.
async function webRequest(request, signal) { const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : ${postRoutes.length > 0 ? "request.method === 'POST' && postReadPaths.has(new URL(request.url, 'http://query.local').pathname) ? await readAuthoredQueryPostBody(request, signal) : " : ''}await new Promise((resolve, reject) => { const chunks = []; request.on('data', (chunk) => chunks.push(chunk)); request.on('end', () => resolve(Buffer.concat(chunks))); request.on('error', reject); }); return new Request('http://' + (request.headers.host ?? 'localhost') + (request.url ?? '/'), { method: request.method, headers: ${anonymousCommands.length > 0
  // The HTTP edge owns the client address header: an inbound copy is dropped and the socket peer is set.
  ? `[...Object.entries(request.headers).filter(([key]) => key !== ${JSON.stringify(applicationClientAddressHeader)}).flatMap(([key, value]) => Array.isArray(value) ? value.map((item) => [key, item]) : value === undefined ? [] : [[key, value]]), ...(request.socket.remoteAddress ? [[${JSON.stringify(applicationClientAddressHeader)}, request.socket.remoteAddress]] : [])]`
  : 'Object.entries(request.headers).flatMap(([key, value]) => Array.isArray(value) ? value.map((item) => [key, item]) : value === undefined ? [] : [[key, value]])'}, signal, ...(body ? { body, duplex: 'half' } : {}) }); }
function prefixKubernetesRequest(request) { const url = new URL(request.url); url.pathname = '/__archimancy/v1' + (url.pathname.startsWith('/') ? url.pathname : '/' + url.pathname); return new Request(url, request); }
${generatedWriteWebResponseSource({ functionName: 'writeResponse' })}
${generatedShutdownSource(`dependencyMonitor.abort(); ${generatedCloseServerSource('server', { closeIdleConnections: true, forceTimeoutMs: 20_000 })} await dependencyMonitorTask; ${signalStreams.length > 0 ? 'await signalStore.close();' : ''} ${identityPrivateRuntime ? 'for (const watch of privateProviderFileWatches.values()) clearInterval(watch);' : ''} await Promise.all([${searchContracts.flatMap((contract) => [`${searchRuntimeVariable(contract.query.id)}.close()`, `${searchSourcesVariable(contract.query.id)}.close()`]).join(', ')}${searchContracts.length > 0 && databases.length > 0 ? ', ' : ''}${databases.map((database) => `${databaseVariable(database.name)}Sql.end({ timeout: 5 })`).join(', ')}${operationAuthority ? ', operationAuthoritySql.end({ timeout: 5 })' : ''}, ...(commandGateway ? [commandGateway.close()] : []), ...(kubernetesGateway ? [kubernetesGateway.close()] : [])${identityPrivateRuntime ? ', ...providerPrivateSqlClients.map(sql => sql.end({ timeout: 5 }))' : ''}${observability ? ', closeApplicationTelemetryRuntime()' : ''}${lakehouseRuntime.closeExpression ? `, ${lakehouseRuntime.closeExpression}` : ''}]);`)}
${memberModules.size ? '}' : ''}
`);
}

function generatedSearchProjectionSource(
  contract: GatewaySearchContract,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
): string {
  const database = contract.query.database;
  if (!database) {
    throw new Error(
      `Generated search projection ${contract.index.id} has no committed-change database.`,
    );
  }
  return `${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import postgres from 'postgres';
${generatedSharedPostgresImport}
import { ARCHIMANCY_PG_NOTIFY_MODEL_CHANGES_CHANNEL, ApplicationSearchHistoryLossError, createAdaptiveIdlePoller, createPostgresApplicationSearchRuntime, subscribePostgresNotifyWakeup } from '@archimancy/archimancy/search-runtime';
import { createApplicationRelationalSearchSources } from '@archimancy/search';
import { createOpenSearchApplicationSearchRuntime } from '@archimancy/runtime-opensearch';

${generatedRequiredEnvSource}
const cursorSecret = ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_CURSOR_SECRET') : "requiredEnv('ARCHIMANCY_CURSOR_SECRET')"};
const ${databaseVariable(database.name)}Url = ${executionTarget === 'local' ? requiredNativeEnvironment.read(database.connectionEnvName) : `requiredEnv(${JSON.stringify(database.connectionEnvName)})`};
const ${databaseVariable(database.name)}Sql = ${generatedSharedPostgresClient(`${databaseVariable(database.name)}Url`)};
${generatedGatewaySearchSource(contract)}
// Readiness is the worker's own health: a lagging, catching-up or rebuilding
// index still serves its active generation and reports 200 with its phase.
// Only a missing active generation or an unreachable PostgreSQL store gates
// readiness with 503. The probe answers from these values alone and never
// waits on synchronize or rebuild work.
const initialSearchState = ${searchRuntimeVariable(contract.query.id)}.state();
let generation = initialSearchState.activeGeneration;
let checkpoint = initialSearchState.checkpoint;
let hasServingGeneration = Boolean(
  generation
  && (checkpoint > 0 || generation !== 'initial' || initialSearchState.state === 'current'),
);
let ready = hasServingGeneration;
let stopping = false;
let phase = hasServingGeneration && initialSearchState.state === 'rebuildRequired' ? 'rebuilding' : 'starting';
let lastError;
let processed = 0;
const loopController = new AbortController();
const searchPoller = createAdaptiveIdlePoller({ minMs: 1_000, maxMs: 10_000 });
const searchNotify = await subscribePostgresNotifyWakeup(${databaseVariable(database.name)}Sql, ARCHIMANCY_PG_NOTIFY_MODEL_CHANGES_CHANNEL, () => searchPoller.wake(), { key: ${databaseVariable(database.name)}Url });
${generatedHealthProbeServerSource({
  mode: 'live-and-ready',
  readyExpression: 'ready && !stopping',
  bodyExpression: '{ ready, stopping, phase, degraded: ready && phase !== \'current\', checkpoint, processed, generation, lastError }',
})}
${generatedListenHttpServerSource({ portExpression: "Number(process.env.ARCHIMANCY_HEALTH_PORT ?? '8080')" })}
async function retirePreviousGenerations(state) {
  const candidates = Array.isArray(state?.previousGenerations) ? state.previousGenerations : [];
  for (const oldGeneration of candidates) {
    if (stopping) return;
    if (!oldGeneration || oldGeneration === state.activeGeneration || oldGeneration === state.rebuildingGeneration) continue;
    try {
      await ${searchRuntimeVariable(contract.query.id)}.retire(oldGeneration);
    } catch (retireError) {
      if (!stopping) console.error('Failed to retire previous search generation ' + oldGeneration + ':', retireError);
    }
  }
}
async function synchronize() {
  let consecutiveRebuilds = 0;
  let consecutiveRebuildFailures = 0;
  while (!stopping) {
    let failedRebuild = false;
    try {
      const result = await ${searchRuntimeVariable(contract.query.id)}.synchronize({ batchSize: 250, maximumBatches: 100 });
      const state = await ${searchRuntimeVariable(contract.query.id)}.refresh();
      checkpoint = state.checkpoint;
      generation = state.activeGeneration;
      hasServingGeneration = Boolean(generation);
      processed += result.applied;
      phase = state.state === 'current' && result.exhausted ? 'current' : 'catching-up';
      ready = true;
      lastError = undefined;
      consecutiveRebuilds = 0;
      consecutiveRebuildFailures = 0;
      if ((state.previousGenerations?.length ?? 0) > 0) {
        await retirePreviousGenerations(state);
      }
      if (result.exhausted && result.applied === 0) {
        await searchPoller.wait(searchPoller.recordIdle(), loopController.signal);
      } else {
        searchPoller.recordActive();
        await searchPoller.wait(10, loopController.signal);
      }
    } catch (error) {
      if (error instanceof ApplicationSearchHistoryLossError) {
        if (consecutiveRebuilds > 0) {
          const cooldownMs = Math.min(60_000, 5_000 * (2 ** Math.min(consecutiveRebuilds - 1, 4)));
          await abortableSleep(cooldownMs, loopController.signal);
          if (stopping) break;
        }
        try {
          phase = 'rebuilding';
          ready = hasServingGeneration || lastError === undefined;
          const replacement = 'rebuild-' + Date.now().toString(36);
          const rebuilt = await ${searchRuntimeVariable(contract.query.id)}.rebuild({ generation: replacement, batchSize: 250, chunkDelayMs: 50, maximumSnapshotPages: 10000, maximumCatchupBatches: 10000, signal: loopController.signal });
          checkpoint = rebuilt.publishedCheckpoint;
          generation = rebuilt.generation;
          hasServingGeneration = true;
          lastError = undefined;
          consecutiveRebuilds += 1;
          consecutiveRebuildFailures = 0;
          phase = 'current';
          ready = true;
          const afterRebuild = await ${searchRuntimeVariable(contract.query.id)}.refresh();
          await retirePreviousGenerations({
            ...afterRebuild,
            previousGenerations: [
              ...(afterRebuild.previousGenerations ?? []),
              ...(rebuilt.previousGeneration ? [rebuilt.previousGeneration] : []),
            ],
          });
          searchPoller.recordActive();
          continue;
        } catch (rebuildError) {
          failedRebuild = true;
          consecutiveRebuildFailures += 1;
          error = rebuildError;
        }
      }
      lastError = error instanceof Error ? error.message : String(error);
      let databaseReachable = false;
      if (hasServingGeneration) {
        try {
          const refreshed = await ${searchRuntimeVariable(contract.query.id)}.refresh();
          generation = refreshed.activeGeneration;
          checkpoint = refreshed.checkpoint;
          hasServingGeneration = Boolean(generation);
          databaseReachable = hasServingGeneration;
        } catch {
          databaseReachable = false;
        }
      }
      phase = databaseReachable ? 'degraded' : 'failed';
      ready = databaseReachable;
      if (!stopping) console.error(error);
      const rebuildBackoffSchedule = [10_000, 30_000, 120_000, 300_000];
      const scheduledBackoffMs = rebuildBackoffSchedule[Math.min(Math.max(consecutiveRebuildFailures - 1, 0), rebuildBackoffSchedule.length - 1)] ?? 300_000;
      const runtimeRetryAfterMs = error && typeof error === 'object' && 'retryAfterMs' in error && typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) ? Math.min(300_000, Math.max(0, error.retryAfterMs)) : 0;
      const retryDelayMs = failedRebuild
        ? Math.max(scheduledBackoffMs, runtimeRetryAfterMs)
        : 5000;
      await abortableSleep(retryDelayMs, loopController.signal);
    }
  }
}
${generatedAbortableSleepSource}
const loopTask = synchronize();
${generatedShutdownSource(`loopController.abort(); await searchNotify.close(); ${generatedCloseServerSource('server')} await loopTask; await Promise.all([${searchRuntimeVariable(contract.query.id)}.close(), ${searchSourcesVariable(contract.query.id)}.close(), ${databaseVariable(database.name)}Sql.end({ timeout: 5 })]);`)}
await loopTask;
`;
}

function generatedNotificationStatusSnapshots(
  queries: readonly ApplicationQueryNode[],
  graph: ApplicationGraph,
  workflowQueries: readonly string[] | undefined,
): string {
  const nodes = graphNodes(graph);
  const entries = queries.map(query => {
    const database = query.database;
    const bindings = query.notificationStatusBindings ?? [];
    const modelId = bindings[0]?.model.nodeId;
    const model = modelId ? requiredNode(nodes, modelId, 'model', query.id) : undefined;
    const runtime = model?.runtime;
    const access = runtime?.nativeRelational?.access;
    if (!database?.access || !model || !runtime || !access || query.projection || query.selection || query.search
      || workflowQueries?.includes(query.id)
      || bindings.some(binding => binding.model.nodeId !== model.id || !/^[A-Za-z_$][\w$]*\.status$/u.test(binding.identifier))
      || model.name !== 'NotificationRequest' || runtime.tableName !== 'archimancy_notification_requests'
      || model.native?.kind !== 'drizzle-table' || runtime.authorityName !== database.name
      || (model.native.artifact.database !== database.name && model.native.artifact.database !== runtime.database)
      || runtime.connectionEnvName !== database.connectionEnvName
      || !sameApplicationTransactionalDatabase(graph, model.database.nodeId, database.providerNodeId)
      || runtime.connectionKind !== database.connectionKind
      || !sameApplicationTransactionalDatabase(graph, runtime.providerNodeId, database.providerNodeId)
      || runtime.secretName !== database.secretName || runtime.secretKey !== database.secretKey || runtime.secretNamespace !== database.secretNamespace
      || access.context !== database.access.context || access.setting !== database.access.setting
      || access.property !== database.access.column
      || canonicalJsonV1String(access.contextSchema ?? null) !== canonicalJsonV1String(database.access.contextSchema)) {
      throw new Error(`Generated query ${query.id} notification status does not match its scoped PostgreSQL authority.`);
    }
    const name = databaseVariable(database.name);
    return `[${JSON.stringify(query.publicId ?? `${query.name}.${query.version}`)}, {
      binding: ${name}Binding,
      transaction: (run) => ${name}Runtime.client.begin(async (transaction) => {
        const status = createApplicationNotificationStatusCallable({
          NotificationRequest: { find: ({ where }) => readPostgresApplicationNotificationStatusRows(transaction, ${JSON.stringify(runtime)}, where.id) },
        });
        return run(transaction.database, status);
      }),
    }]`;
  });
  return `const notificationStatusSnapshots = new Map([${entries.join(',\n')}]);`;
}

interface QueryNativeReadModelGroup {
  readonly databaseName: string;
  readonly models: readonly NonNullable<ApplicationModelNode['runtime']>[];
}

function queryNativeReadModelGroups(
  query: ApplicationQueryNode,
  graph: ApplicationGraph,
  availableDatabases: ReadonlySet<string>,
): readonly QueryNativeReadModelGroup[] {
  if (query.selection || (query.search && query.search.mode !== 'source') || query.kubernetes || !query.database) {
    return [];
  }
  const nodes = graphNodes(graph);
  const seen = new Set<string>();
  const byDatabase = new Map<string, NonNullable<ApplicationModelNode['runtime']>[]>();
  for (const reference of query.reads) {
    const node = nodes.get(reference.model.nodeId);
    if (
      node?.kind !== 'model'
      || node.runtime?.provider !== 'postgres'
      || node.runtime.storageShape !== 'native-relational'
      || !node.runtime.nativeRelational
      || !availableDatabases.has(node.runtime.database)
      || seen.has(node.id)
    ) {
      continue;
    }
    seen.add(node.id);
    const list = byDatabase.get(node.runtime.database) ?? [];
    list.push(node.runtime);
    byDatabase.set(node.runtime.database, list);
  }
  return [...byDatabase.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([databaseName, models]) => ({ databaseName, models }));
}

function generatedQueryBinding(
  query: ApplicationQueryNode,
  modelNames: readonly string[],
  projectionSource: string | undefined,
  graph: ApplicationGraph,
  memberSlot = false,
  emitJson: (value: unknown) => string = JSON.stringify,
  nativeReadModelGroups: readonly QueryNativeReadModelGroup[] = [],
  searchContract?: GatewaySearchContract,
  gatewayObjectStores?: readonly NonNullable<ApplicationGatewayNode['objectStores']>[number][],
): string {
  const id = query.publicId ?? `${query.name}.${query.version}`;
  const database = query.database;
  if (!database) throw new Error(`Generated query ${query.id} has no database runtime.`);
  const contexts = query.trustedContext.map((name) => {
    const contextSchema = query.trustedContextSchemas?.[name]
      ?? (database.access?.context === name ? database.access.contextSchema : undefined)
      ?? database.modelAccess?.find((entry) => entry.context === name)?.contextSchema;
    if (!contextSchema) throw new Error(`Generated query ${query.id} trusted context ${name} has no serializable admission schema.`);
    return `{ kind: 'applicationTrustedContext', name: ${JSON.stringify(name)}, schema: undefined, contract: { source: 'identity-provider', trust: 'server-admitted', jsonSchema: ${emitJson(contextSchema)} } }`;
  });
  const selection = query.selection
    ? generatedQuerySelectionContract(query, graph)
    : undefined;
  const searchSourceExpression = searchContract
    ? `{ search: (searchInput = {}) => source.execute(searchInput, { principalId: principal.id, contextDigest: applicationAdmittedContextDigest(context.admittedContext), authorizationVersion: principal.authorityRevision, where: ${searchAuthorizationWhere(searchContract, database)}${searchContract.index.search.authorization.sharedWhen ? `, sharedWhen: ${JSON.stringify(searchContract.index.search.authorization.sharedWhen)}` : ''} }) }`
    : undefined;
  const callback = memberSlot ? 'member' : callbackVariable(query.id, 'run');
  const run = query.notificationStatusBindings?.length
    ? `${callback}({${query.notificationStatusBindings.map(({ identifier }) =>
        `${JSON.stringify(notificationStatusCallbackIdentifier(identifier))}: (id) => readApplicationQueryNotificationStatus(context, id)`,
      ).join(', ')}})`
    : callback;
  const sourceProperty = projectionSource
    ? searchSourceExpression
      ? `, source: ${searchSourceExpression}`
      : ', source'
    : '';
  const mergedObjectStores = mergeReadOnlyObjectStoreBindings(
    gatewayObjectStores,
    query.objectStores,
  );
  const objectsProperty = mergedObjectStores.length > 0
    ? `, objects: Object.freeze({ ${mergedObjectStores.map(({ name: alias, store, operations }) =>
        `${JSON.stringify(alias)}: projectReadOnlyObjectStore(${gatewayObjectStoreHandleVariable(store.nodeId)}, ${emitJson(operations)})`,
      ).join(', ')} })`
    : '';
  const callbackInvocation = selection
    ? `context.run(${databaseVariable(database.name)}Binding, () => materializePostgresApplicationQuerySelection({ selection: ${emitJson(selection)}, input, database: context.database(${databaseVariable(database.name)}Binding), maximumRows: ${query.budgets.maxRows} }))`
    : query.handlerInvocation === 'input-context'
    ? `${run}(input, Object.assign(context, { principal, select: createApplicationQuerySelection${sourceProperty}${objectsProperty} }))`
    : `${run}({ context, principal, input, database: ${databaseVariable(database.name)}Binding${sourceProperty}${objectsProperty} })`;
  const databaseInvocation = selection
    ? callbackInvocation
    : `withApplicationDatabaseRuntimeResolver((binding) => context.database(binding), () => ${callbackInvocation})`;
  const readContextExpr = '{ values: context.admittedContext.values, digest: applicationAdmittedContextDigest(context.admittedContext), changeScopes: applicationRelationalChangeScopes(context.admittedContext) }';
  const readClientsExpr = nativeReadModelGroups.length === 0
    ? undefined
    : nativeReadModelGroups.length === 1
      ? `applicationPostgresSqlModelReadClients(${databaseVariable(nativeReadModelGroups[0]!.databaseName)}Sql, ${emitJson(nativeReadModelGroups[0]!.models)}, ${readContextExpr})`
      : `Object.assign({}, ${nativeReadModelGroups.map((group) => `applicationPostgresSqlModelReadClients(${databaseVariable(group.databaseName)}Sql, ${emitJson(group.models)}, ${readContextExpr})`).join(', ')})`;
  const invocation = selection || !readClientsExpr
    ? databaseInvocation
    : `withApplicationNativeModelReadClients(${readClientsExpr}, () => ${databaseInvocation})`;
  const runInvocation = memberSlot
    ? `invokeApplicationMember(${callbackVariable(query.id, 'memberSlot')}, (${callback}) => ${invocation})`
    : invocation;
  return `{ kind: 'applicationQuery',${query.workflowObservationBindings?.length ? " subscriptionBehavior: 'unsupported'," : ''} id: ${JSON.stringify(id)}, name: ${JSON.stringify(query.name)}, version: ${JSON.stringify(query.version)}, input: schema(${emitJson(query.input.jsonSchema)}, ${JSON.stringify(`${id}.input`)}), output: schema(${emitJson(query.output.jsonSchema)}, ${JSON.stringify(`${id}.output`)}), database: ${databaseVariable(database.name)}Binding, ${projectionSource ? `sourceRuntime: ${projectionSource},` : ''}${selection ? ` selection: ${emitJson(selection)},` : ''} trustedContext: [${contexts.join(', ')}], reads: ${emitJson(modelNames.map((name) => ({ $model: { name } })))}, budgets: ${emitJson(query.budgets)}, authorize: async (principal, input, context = {}) => ${callbackVariable(query.id, 'authorize')}({ principal, context, input }), run: async (context, principal, input, source) => ${runInvocation} }`;
}

interface GatewayObjectStoreEntry {
  readonly store: ApplicationObjectStoreNode;
  readonly operations: readonly ('get' | 'head')[];
}

function mergeReadOnlyObjectStoreBindings(
  gatewayStores: readonly NonNullable<ApplicationGatewayNode['objectStores']>[number][] | undefined,
  queryStores: readonly NonNullable<ApplicationQueryNode['objectStores']>[number][] | undefined,
): readonly NonNullable<ApplicationQueryNode['objectStores']>[number][] {
  const merged = new Map<string, { readonly store: { readonly nodeId: string }; readonly ops: Set<'get' | 'head'> }>();
  for (const entry of [...(gatewayStores ?? []), ...(queryStores ?? [])]) {
    for (const op of entry.operations) {
      if (op !== 'get' && op !== 'head') {
        throw new Error(`QUERY_OBJECT_STORE_WRITE_FORBIDDEN: object store ${JSON.stringify(entry.name)} requests forbidden operation ${JSON.stringify(op)}.`);
      }
    }
    const existing = merged.get(entry.name);
    if (!existing) {
      merged.set(entry.name, { store: entry.store, ops: new Set(entry.operations) });
    } else if (existing.store.nodeId !== entry.store.nodeId) {
      throw new Error(`QUERY_OBJECT_STORE_BINDING_CONFLICT: object store alias ${JSON.stringify(entry.name)} refers to conflicting stores.`);
    } else {
      for (const op of entry.operations) existing.ops.add(op);
    }
  }
  return [...merged.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => ({ name, store: value.store, operations: [...value.ops].sort() }));
}

function uniqueGatewayObjectStores(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  queries: readonly ApplicationQueryNode[],
): readonly GatewayObjectStoreEntry[] {
  const nodes = graphNodes(graph);
  const byStoreId = new Map<string, { readonly store: ApplicationObjectStoreNode; readonly ops: Set<'get' | 'head'> }>();
  for (const entry of [
    ...(gateway.objectStores ?? []),
    ...queries.flatMap((query) => query.objectStores ?? []),
  ]) {
    for (const op of entry.operations) {
      if (op !== 'get' && op !== 'head') {
        throw new Error(`QUERY_OBJECT_STORE_WRITE_FORBIDDEN: gateway ${gateway.id} object store ${JSON.stringify(entry.name)} requests forbidden operation ${JSON.stringify(op)}.`);
      }
    }
    const node = nodes.get(entry.store.nodeId);
    if (node?.kind !== 'objectStore') {
      throw new Error(`QUERY_OBJECT_STORE_BINDING_INVALID: gateway ${gateway.id} object store ${JSON.stringify(entry.name)} references missing store ${entry.store.nodeId}.`);
    }
    const existing = byStoreId.get(node.id);
    if (!existing) {
      byStoreId.set(node.id, { store: node, ops: new Set(entry.operations) });
    } else {
      for (const op of entry.operations) existing.ops.add(op);
    }
  }
  return [...byStoreId.values()]
    .sort((left, right) => left.store.id.localeCompare(right.store.id))
    .map(({ store, ops }) => ({ store, operations: [...ops].sort() }));
}

function gatewayObjectStoreHandleVariable(storeNodeId: string): string {
  return `readOnlyObjectStore_${storeNodeId.replace(/[^A-Za-z0-9]/gu, '_')}`;
}

function generatedGatewayObjectStorageRuntime(
  bindings: readonly GatewayObjectStoreEntry[],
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
});
function projectReadOnlyObjectStore(handle, operations) {
  const projected = {};
  for (const op of operations) {
    if (op !== 'get' && op !== 'head') {
      throw new Error('QUERY_OBJECT_STORE_WRITE_FORBIDDEN: ' + String(op));
    }
    projected[op] = handle[op].bind(handle);
  }
  return Object.freeze(projected);
}
${bindings.map(({ store }) => `const ${gatewayObjectStoreHandleVariable(store.id)} = createApplicationObjectStoreRuntimeHandle(${JSON.stringify({
  name: store.name,
  objectMode: store.objectMode,
  maxObjectBytes: store.maxObjectBytes,
  contentTypes: store.contentTypes,
  browserAccess: store.browserAccess,
  deletion: store.deletion,
  ...(store.compression ? { compression: store.compression } : {}),
  ...(store.retention ? { retention: store.retention } : {}),
  ...(store.publicationPath ? { publicationPath: store.publicationPath } : {}),
})});`).join('\n')}`;
}

function generatedQuerySelectionContract(
  query: ApplicationQueryNode,
  graph: ApplicationGraph,
): Readonly<Record<string, unknown>> {
  if (!query.selection) throw new Error(`Generated query ${query.id} has no portable selection.`);
  const nodes = graphNodes(graph);
  const source = requiredNode(nodes, query.selection.sourceModel.nodeId, 'model', query.id);
  return {
    ...query.selection,
    sourceModel: source.name,
    relationshipReads: query.selection.relationshipReads.map((reference) =>
      requiredNode(nodes, reference.nodeId, 'model', query.id).name),
  };
}

function gatewaySearchContract(
  graph: ApplicationGraph,
  query: ApplicationQueryNode,
): GatewaySearchContract {
  if (!query.search) {
    throw new Error(`Generated query ${query.id} has no Search authority.`);
  }
  const nodes = graphNodes(graph);
  const index = requiredNode(
    nodes,
    query.search.index.nodeId,
    'index',
    query.id,
  );
  if (index.purpose !== 'searchProjection' || !index.search) {
    throw new Error(
      `Generated query ${query.id} references index ${index.id} without a search projection plan.`,
    );
  }
  const provider = requiredProvider(
    nodes,
    query.search.provider.nodeId,
    query.id,
  );
  if (provider.interface !== 'Search') {
    throw new Error(
      `Generated query ${query.id} references non-Search provider ${provider.id}.`,
    );
  }
  const providerConfig = objectConfig(provider.config?.search);
  if (Object.keys(providerConfig).length === 0) {
    throw new Error(
      `Generated query ${query.id} Search provider ${provider.id} has no portable runtime configuration.`,
    );
  }
  const sourceNames = new Set(index.search.sourceFrontiers.map(({ model }) => model));
  const models = [...nodes.values()].filter(
    (node): node is ApplicationModelNode & {
      readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
      readonly common: NonNullable<ApplicationModelNode['common']>;
    } =>
      node.kind === 'model'
      && sourceNames.has(node.name)
      && Boolean(node.runtime)
      && Boolean(node.common),
  );
  if (models.length !== sourceNames.size) {
    const present = new Set(models.map(({ name }) => name));
    const missing = [...sourceNames].filter((name) => !present.has(name));
    throw new Error(
      `Generated query ${query.id} is missing relational search source model(s): ${missing.join(', ')}.`,
    );
  }
  for (const model of models) {
    if (
      model.runtime.provider !== 'postgres'
      || model.runtime.storageShape !== 'native-relational'
      || !model.runtime.nativeRelational
    ) {
      throw new Error(
        `Generated query ${query.id} search source ${model.name} must use native relational PostgreSQL storage.`,
      );
    }
    if (
      query.database
      && model.runtime.connectionEnvName !== query.database.connectionEnvName
    ) {
      throw new Error(
        `Generated query ${query.id} search sources must share its committed-change PostgreSQL authority.`,
      );
    }
  }
  return {
    query,
    index: {
      ...index,
      search: index.search,
    },
    provider,
    providerConfig,
    models: models.sort((left, right) => left.name.localeCompare(right.name)),
  };
}

function generatedGatewaySearchSource(
  contract: GatewaySearchContract,
  selectedGatewaySql = false,
  readOnly = false,
): string {
  const database = contract.query.database;
  if (!database) {
    throw new Error(
      `Generated search query ${contract.query.id} has no committed-change database.`,
    );
  }
  const plan = contract.index.search;
  const fields = Object.fromEntries(
    plan.fields.map((field) => [
      field.alias,
      {
        kind: field.kind,
        valueType: field.valueType,
        nullable: field.nullable,
        ...(field.boost === undefined ? {} : { boost: field.boost }),
      },
    ]),
  );
  const models = contract.models.map((model) => ({
    nodeId: model.id,
    name: model.name,
    tableName: model.runtime.tableName,
    ...(model.runtime.nativeRelational?.schema
      ? { schema: model.runtime.nativeRelational.schema }
      : {}),
    identity: model.runtime.nativeRelational!.identity,
    columns: model.runtime.nativeRelational!.columns,
    relationships: model.common.relationships,
  }));
  const digest = createHash('sha256')
    .update(contract.query.id)
    .digest('hex')
    .slice(0, 12);
  const providerVariable = `search_provider_${digest}`;
  const configurationVariable = `search_provider_configuration_${digest}`;
  const credentialsUser = `ARCHIMANCY_SEARCH_USERNAME_${digest.toUpperCase()}`;
  const credentialsPassword = `ARCHIMANCY_SEARCH_PASSWORD_${digest.toUpperCase()}`;
  return `
const ${configurationVariable} = ${JSON.stringify(contract.providerConfig)};
const ${providerVariable} = (() => {
  const configured = ${configurationVariable};
  if (configured.kind !== 'application-provider-selection') return configured;
  const variant = requiredEnv('ARCHIMANCY_PROFILE_VARIANT');
  return configured.cases?.[variant] ?? configured.default;
})();
const ${searchSourcesVariable(contract.query.id)} = createApplicationRelationalSearchSources({
  sql: ${databaseVariable(database.name)}Sql,
  plan: ${JSON.stringify(plan)},
  models: ${JSON.stringify(models)},
});
try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('search-runtime-pending'); } catch {}
const ${searchRuntimeVariable(contract.query.id)} = ${providerVariable}.kind === 'postgres-search'
  ? await ${selectedGatewaySql ? 'createPostgresApplicationSearchRuntimeFromSql' : 'createPostgresApplicationSearchRuntime'}({
      logicalIndex: ${JSON.stringify(plan.logicalIdentity.name)},
      indexRevision: ${JSON.stringify(plan.revision.digest)},
      sql: ${databaseVariable(database.name)}Sql,
      schema: ${providerVariable}.schema,
      cursorSecret,
      fields: ${JSON.stringify(fields)},
      hydration: ${searchSourcesVariable(contract.query.id)}.hydration,
      changes: ${searchSourcesVariable(contract.query.id)}.changes,
      snapshot: ${searchSourcesVariable(contract.query.id)}.snapshot,
      fanOutCeiling: ${Math.max(...plan.inverseInvalidation.map(({ fanOutCeiling }) => fanOutCeiling), 1)},
      maximumCandidateRows: ${providerVariable}.maximumCandidateRows,
      ${readOnly ? 'readOnly: true,' : ''}
    })
  : ${providerVariable}.kind === 'opensearch'
    ? await createOpenSearchApplicationSearchRuntime({
        logicalIndex: ${JSON.stringify(plan.logicalIdentity.name)},
        indexRevision: ${JSON.stringify(plan.revision.digest)},
        endpoint: ${providerVariable}.endpoint ?? ('https://' + (${providerVariable}.name ?? ${JSON.stringify(`${plan.logicalIdentity.name}-search`)}) + '.' + (${providerVariable}.namespace ?? ${JSON.stringify(applicationGraphStringValue(database.secretNamespace) ?? 'default')}) + '.svc:9200'),
        ...(process.env[${JSON.stringify(credentialsPassword)}]
          ? { authentication: { username: process.env[${JSON.stringify(credentialsUser)}] ?? 'admin', password: process.env[${JSON.stringify(credentialsPassword)}] } }
          : {}),
        cursorSecret,
        fields: ${JSON.stringify(fields)},
        hydration: ${searchSourcesVariable(contract.query.id)}.hydration,
        changes: ${searchSourcesVariable(contract.query.id)}.changes,
        snapshot: ${searchSourcesVariable(contract.query.id)}.snapshot,
        fanOutCeiling: ${Math.max(...plan.inverseInvalidation.map(({ fanOutCeiling }) => fanOutCeiling), 1)},
      })
    : Promise.reject(new Error('Unsupported Search provider ' + String(${providerVariable}.kind)));
try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('search-runtime-completed'); } catch {}
const ${searchQuerySourceVariable(contract.query.id)} = {
  async revision() {
    const state = await ${searchRuntimeVariable(contract.query.id)}.refresh();
    return state.indexRevision + ':' + state.activeGeneration + ':' + state.checkpoint;
  },
  async snapshot(operation) {
    const state = await ${searchRuntimeVariable(contract.query.id)}.refresh();
    const revision = state.indexRevision + ':' + state.activeGeneration + ':' + state.checkpoint;
    return {
      value: await operation({
        execute: (input, admission) => ${searchRuntimeVariable(contract.query.id)}.search(input, admission),
      }),
      revision,
    };
  },
};`;
}

function generatedSearchQueryBinding(
  query: ApplicationQueryNode,
  modelNames: readonly string[],
  sourceRuntime: string | undefined,
  contract: GatewaySearchContract,
): string {
  const database = query.database;
  if (!database || !sourceRuntime) {
    throw new Error(
      `Generated search query ${query.id} is missing its database or Search runtime.`,
    );
  }
  const id = query.publicId ?? `${query.name}.${query.version}`;
  const contexts = query.trustedContext.map((name) => {
    const contextSchema = query.trustedContextSchemas?.[name]
      ?? (database.access?.context === name ? database.access.contextSchema : undefined)
      ?? database.modelAccess?.find((entry) => entry.context === name)?.contextSchema;
    if (!contextSchema) throw new Error(`Generated search query ${query.id} trusted context ${name} has no serializable admission schema.`);
    return `{ kind: 'applicationTrustedContext', name: ${JSON.stringify(name)}, schema: undefined, contract: { source: 'identity-provider', trust: 'server-admitted', jsonSchema: ${JSON.stringify(contextSchema)} } }`;
  });
  const authorizationWhere = searchAuthorizationWhere(contract, database);
  const sharedWhen = contract.index.search.authorization.sharedWhen;
  const sharedWhenClause = sharedWhen ? `, sharedWhen: ${JSON.stringify(sharedWhen)}` : '';
  return `{ kind: 'applicationQuery', id: ${JSON.stringify(id)}, name: ${JSON.stringify(query.name)}, version: ${JSON.stringify(query.version)}, input: schema(${JSON.stringify(query.input.jsonSchema)}, ${JSON.stringify(`${id}.input`)}), output: schema(${JSON.stringify(query.output.jsonSchema)}, ${JSON.stringify(`${id}.output`)}), database: ${databaseVariable(database.name)}Binding, sourceRuntime: ${sourceRuntime}, trustedContext: [${contexts.join(', ')}], reads: ${JSON.stringify(modelNames.map((name) => ({ $model: { name } })))}, budgets: ${JSON.stringify(query.budgets)}, authorize: async () => true, run: async (context, principal, input, source) => source.execute(input, { principalId: principal.id, contextDigest: applicationAdmittedContextDigest(context.admittedContext), authorizationVersion: principal.authorityRevision, where: ${authorizationWhere}${sharedWhenClause} }) }`;
}

function searchAuthorizationWhere(
  contract: GatewaySearchContract,
  database: ApplicationReactiveDatabaseRuntimeContract,
): string {
  const fields = contract.index.search.fields.filter(
    ({ authorizationRelevant }) => authorizationRelevant,
  );
  if (fields.length === 0) return '{}';
  const root = contract.models.find(
    ({ id }) => id === contract.index.search.root.model.nodeId,
  );
  if (!root) {
    throw new Error(
      `Generated search query ${contract.query.id} references a missing root model ${contract.index.search.root.model.nodeId}.`,
    );
  }
  const access = root.common.access ?? (root.runtime?.nativeRelational?.access
    ? {
        context: root.runtime.nativeRelational.access.context,
        providerField: root.runtime.nativeRelational.access.property,
      }
    : database.access
      ? {
          context: database.access.context,
          providerField: database.access.column,
        }
      : undefined);
  if (!access) {
    throw new Error(
      `Generated search query ${contract.query.id} marks authorization fields but its root model has no trusted access context.`,
    );
  }
  const field = fields.find(({ path }) => {
    const terminal = path.at(-1);
    return terminal?.model === root.name && terminal.field === access.providerField;
  });
  if (!field) {
    throw new Error(
      `Generated search query ${contract.query.id} must index root access field ${access.providerField} as an authorization-relevant filter.`,
    );
  }
  return `{ ${JSON.stringify(field.alias)}: context.admittedContext.values[${JSON.stringify(access.context)}] }`;
}

function generatedKubernetesQueryBinding(query: ApplicationQueryNode, graph: ApplicationGraph, gatewayNamespace: string): string {
  const authority = query.kubernetes;
  if (!authority) throw new Error(`Generated query ${query.id} lost its Kubernetes authority.`);
  const model = requiredNode(graphNodes(graph), authority.model.nodeId, 'crd', query.id);
  const id = query.publicId ?? `${query.name}.${query.version}`;
  const callback = (property: string) => callbackVariable(query.id, kubernetesCallbackRole(property));
  const modelNative = authority.invocation === 'model-native';
  const requestCallback = (property: string) => `${callback(property)}(request)`;
  const inputCallback = (property: string) => modelNative
    ? `${callback(property)}(request.input, { input: request.input, context: request.context })`
    : requestCallback(property);
  const valueCallback = (property: string) => modelNative
    ? `${callback(property)}(request.value, { input: request.input, context: request.context })`
    : requestCallback(property);
  const compareCallback = modelNative
    ? `${callback('compare')}(request.left, request.right, { input: request.input, context: request.context })`
    : requestCallback('compare');
  const fixedNamespace = authority.namespace
    ? serializedInstallationExpression(authority.namespace)
      ? `requiredEnv(${JSON.stringify(kubernetesQueryNamespaceEnvironmentName(query.id))})`
      : JSON.stringify(authority.namespace)
    : undefined;
  const allowedNamespace = authority.resource.scope === 'Namespaced'
    ? fixedNamespace ?? (authority.namespaceResolver ? "requiredEnv('ARCHIMANCY_NAMESPACE')" : undefined)
    : undefined;
  if (authority.resource.scope === 'Namespaced' && !allowedNamespace) {
    throw new Error(`Generated query ${query.id} must declare a fixed namespace or a namespace resolver bounded to gateway namespace ${gatewayNamespace}.`);
  }
  return `{
    id: ${JSON.stringify(id)},
    model: ${JSON.stringify(model.name)},
    resource: ${JSON.stringify(authority.resource)},
    inputSchema: ${JSON.stringify(query.input.jsonSchema)},
    outputSchema: ${JSON.stringify(query.output.jsonSchema)},
    budgets: ${JSON.stringify(query.budgets)},
    bounds: ${JSON.stringify({ pageSize: authority.pageSize, maxPages: authority.maxPages, maxItems: authority.maxItems })},
    ${allowedNamespace ? `allowedNamespaces: [${allowedNamespace}],` : ''}
    authorize: (request) => ${callbackVariable(query.id, 'authorize')}(request),
    ${fixedNamespace ? `fixedNamespace: ${fixedNamespace},` : ''}
    ${authority.namespaceResolver ? `namespace: (request) => ${inputCallback('namespaceResolver')},` : ''}
    ${authority.labelSelector ? `labelSelector: (request) => ${inputCallback('labelSelector')},` : ''}
    ${authority.fieldSelector ? `fieldSelector: (request) => ${inputCallback('fieldSelector')},` : ''}
    ${authority.filter ? `filter: (request) => ${valueCallback('filter')},` : ''}
    ${authority.compare ? `compare: (request) => ${compareCallback},` : ''}
    project: (request) => ${valueCallback('project')},
    ${authority.limit ? `limit: (request) => ${inputCallback('limit')},` : ''}
  }`;
}

function kubernetesQueryCallbacks(query: ApplicationQueryNode): readonly (readonly [string, ApplicationSerializedCallbackContract])[] {
  const authority = query.kubernetes;
  if (!authority) return [];
  const candidates: readonly (readonly [string, ApplicationSerializedCallbackContract | undefined])[] = [
    ['namespaceResolver', authority.namespaceResolver],
    ['labelSelector', authority.labelSelector],
    ['fieldSelector', authority.fieldSelector],
    ['filter', authority.filter],
    ['compare', authority.compare],
    ['project', authority.project],
    ['limit', authority.limit],
  ];
  const callbacks: (readonly [string, ApplicationSerializedCallbackContract])[] = [];
  for (const [property, callback] of candidates) if (callback) callbacks.push([property, callback]);
  return callbacks;
}

function kubernetesCallbackRole(property: string): string {
  return `kubernetes${property.slice(0, 1).toUpperCase()}${property.slice(1)}`;
}

function gatewayKubernetesPermissions(queries: readonly ApplicationQueryNode[], gatewayNamespace: string): readonly GatewayKubernetesPermission[] {
  const permissions = new Map<string, GatewayKubernetesPermission>();
  for (const query of queries) {
    const authority = query.kubernetes;
    if (!authority) continue;
    const [apiGroup = ''] = authority.resource.apiVersion.includes('/') ? authority.resource.apiVersion.split('/') : [''];
    const namespace = authority.resource.scope === 'Namespaced'
      ? authority.namespace ?? (authority.namespaceResolver ? gatewayNamespace : undefined)
      : undefined;
    if (authority.resource.scope === 'Namespaced' && !namespace) {
      throw new Error(`Generated query ${query.id} must declare a fixed namespace or a namespace resolver bounded to gateway namespace ${gatewayNamespace}.`);
    }
    const permission: GatewayKubernetesPermission = {
      apiGroup,
      resource: authority.resource.plural,
      scope: authority.resource.scope,
      ...(namespace ? { namespace } : {}),
    };
    permissions.set(`${permission.scope}:${permission.namespace ?? '*'}:${permission.apiGroup}:${permission.resource}`, permission);
  }
  return [...permissions.values()].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function gatewayOnlineProjectionContract(graph: ApplicationGraph, query: ApplicationQueryNode): GatewayOnlineProjectionContract {
  if (query.projection?.storage !== 'online') throw new Error(`Generated query ${query.id} declares an unsupported non-online projection authority.`);
  const nodes = graphNodes(graph);
  const projection = requiredNode(nodes, query.projection.nodeId, 'projection', query.id);
  if (projection.storage !== 'online' || !projection.online) throw new Error(`Generated query ${query.id} projection authority ${projection.id} is not an online projection.`);
  const stream = requiredNode(nodes, projection.source.nodeId, 'stream', projection.id);
  const provider = requiredProvider(nodes, projection.provider.nodeId, projection.id);
  const config = objectConfig(provider.config?.indexStore);
  if (
    provider.interface !== 'IndexStore'
    || stringConfig(config.kind) !== 'valkey'
  ) {
    throw new Error(
      `Generated query ${query.id} online authority requires a Valkey-compatible IndexStore provider; observed ${provider.interface}/${provider.implementation}.`,
    );
  }
  return {
    query,
    // typecast: the explicit online guard establishes the required online contract.
    projection: projection as ApplicationProjectionNode & { readonly online: NonNullable<ApplicationProjectionNode['online']> },
    stream,
    provider,
    config,
  };
}

function generatedGatewayOnlineProjectionSource(graphName: string, contract: GatewayOnlineProjectionContract): string {
  const authentication = objectConfig(contract.config.authentication);
  const dynamicAuthentication = applicationGraphBooleanCondition(authentication.mode);
  const password = stringConfig(authentication.mode) === 'password'
    ? `, password: requiredEnv(${JSON.stringify(valkeyPasswordEnvironmentName(contract.provider.id))})`
    : dynamicAuthentication
      ? `, ...(process.env[${JSON.stringify(valkeyPasswordEnvironmentName(contract.provider.id))}] ? { password: process.env[${JSON.stringify(valkeyPasswordEnvironmentName(contract.provider.id))}] } : {})`
    : '';
  return `const ${projectionQuerySourceVariable(contract.query.id)} = createValkeyOnlineProjectionReader({ host: requiredEnv(${JSON.stringify(valkeyHostEnvironmentName(contract.provider.id))}), port: Number(requiredEnv(${JSON.stringify(valkeyPortEnvironmentName(contract.provider.id))}))${password}, prefix: ${JSON.stringify(kubernetesName(graphName))}, projection: ${JSON.stringify(contract.projection.name)}, stream: ${JSON.stringify(`${contract.stream.name}.${contract.stream.version}`)}, valueSchema: schema(${JSON.stringify(contract.projection.output.jsonSchema)}, ${JSON.stringify(`${contract.projection.name}.value`)}) });`;
}

function gatewayAnalyticalProjectionContract(graph: ApplicationGraph, query: ApplicationQueryNode): GatewayAnalyticalProjectionContract {
  if (query.projection?.storage !== 'analytical') throw new Error(`Generated query ${query.id} does not declare an analytical projection authority.`);
  const nodes = graphNodes(graph);
  const projection = requiredNode(nodes, query.projection.nodeId, 'projection', query.id);
  if (projection.storage !== 'analytical') throw new Error(`Generated query ${query.id} projection authority ${projection.id} is not analytical.`);
  const stream = requiredNode(nodes, projection.source.nodeId, 'stream', projection.id);
  const provider = requiredProvider(nodes, projection.provider.nodeId, projection.id);
  return {
    query,
    projection,
    stream,
    provider,
    config: clickHouseAnalyticalProviderConfig(
      provider,
      applicationGraphStringValue(stream.database.secretNamespace)
        || applicationGraphStringValue(graph.metadata.namespace)
        || 'default',
      `Generated query ${query.id}`,
    ),
  };
}

function clickHouseAnalyticalProviderConfig(
  provider: ApplicationProviderNode,
  defaultNamespace: string,
  subject: string,
): Readonly<Record<string, unknown>> {
  if (provider.interface !== 'AnalyticalDatabase') {
    throw new Error(
      `${subject} analytical authority requires an AnalyticalDatabase provider.`,
    );
  }
  const configured = objectConfig(
    provider.config?.analyticalDatabase ?? provider.config,
  );
  if (configured.kind !== 'application-provider-selection') {
    if (
      provider.implementation !== 'clickhouse'
      && configured.kind !== 'clickhouse'
    ) {
      throw new Error(
        `${subject} analytical authority requires a ClickHouse-compatible AnalyticalDatabase provider.`,
      );
    }
    return configured;
  }
  const selector = stringConfig(configured.selector);
  const cases = objectConfig(configured.cases);
  const fallback = objectConfig(configured.default);
  if (
    !/^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u.test(selector)
    || Object.keys(fallback).length === 0
  ) {
    throw new Error(
      `${subject} AnalyticalDatabase selection must use one direct schema.spec discriminator and declare a default provider.`,
    );
  }
  const branches = Object.fromEntries(
    Object.entries(cases).map(([name, candidate]) => [
      name,
      normalizeSelectedClickHouseCandidate(
        objectConfig(candidate),
        defaultNamespace,
        `${subject} AnalyticalDatabase branch ${name}`,
      ),
    ]),
  );
  const normalizedFallback = normalizeSelectedClickHouseCandidate(
    fallback,
    defaultNamespace,
    `${subject} AnalyticalDatabase default`,
  );
  const selection = { selector, cases: branches, default: normalizedFallback };
  const credentials = [
    ...Object.values(branches),
    normalizedFallback,
  ].map((candidate) => objectConfig(candidate.credentialsSecret));
  const hasCredentials = credentials.some(
    (reference) => typeof reference.name === 'string' && reference.name.length > 0,
  );
  return {
    kind: 'clickhouse',
    enabled: selectedAnalyticalScalar(selection, (candidate) => candidate.enabled, true),
    name: selectedAnalyticalScalar(selection, (candidate) => candidate.name, 'archimancy-analytics'),
    namespace: selectedAnalyticalScalar(selection, (candidate) => candidate.namespace, defaultNamespace),
    provision: selectedAnalyticalScalar(selection, (candidate) => candidate.provision, true),
    endpoint: selectedAnalyticalScalar(selection, (candidate) => candidate.endpoint, ''),
    database: selectedAnalyticalScalar(selection, (candidate) => candidate.database, 'default'),
    ...(hasCredentials
      ? {
          credentialsSecret: {
            apiVersion: 'v1',
            kind: 'Secret',
            name: selectedAnalyticalScalar(
              selection,
              (candidate) => objectConfig(candidate.credentialsSecret).name,
              'archimancy-analytical-credentials-unused',
            ),
            namespace: selectedAnalyticalScalar(
              selection,
              (candidate) =>
                objectConfig(candidate.credentialsSecret).namespace
                ?? candidate.namespace,
              defaultNamespace,
            ),
            optional: credentials.some(
              (reference) =>
                typeof reference.name !== 'string' || reference.name.length === 0,
            ),
          },
          usernameKey: selectedAnalyticalScalar(
            selection,
            (candidate) => candidate.usernameKey,
            'username',
          ),
          passwordKey: selectedAnalyticalScalar(
            selection,
            (candidate) => candidate.passwordKey,
            'password',
          ),
        }
      : {}),
  };
}

function normalizeSelectedClickHouseCandidate(
  candidate: Readonly<Record<string, unknown>>,
  defaultNamespace: string,
  subject: string,
): Readonly<Record<string, unknown>> {
  const targetCandidate = candidate.kind === 'application-target-provider-selection'
    ? objectConfig(objectConfig(candidate.targets).kubernetes)
    : candidate;
  if (targetCandidate.kind !== 'clickhouse') {
    throw new Error(`${subject} must be a ClickHouse provider.`);
  }
  const name = targetCandidate.name ?? 'archimancy-analytics';
  const namespace = targetCandidate.namespace ?? defaultNamespace;
  return {
    ...targetCandidate,
    enabled: targetCandidate.enabled ?? true,
    name,
    namespace,
    provision: targetCandidate.provision ?? true,
    endpoint:
      targetCandidate.endpoint
      ?? `http://clickhouse-${String(name)}.${String(namespace)}.svc.cluster.local:8123`,
    database: targetCandidate.database ?? 'default',
  };
}

function selectedAnalyticalScalar(
  selection: {
    readonly selector: string;
    readonly cases: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    readonly default: Readonly<Record<string, unknown>>;
  },
  select: (candidate: Readonly<Record<string, unknown>>) => unknown,
  fallback: string | number | boolean,
): string | number | boolean {
  const branches = Object.entries(selection.cases).map(
    ([name, candidate]) => [name, select(candidate) ?? fallback] as const,
  );
  const otherwise = select(selection.default) ?? fallback;
  const serialized = [...branches.map(([, value]) => value), otherwise].map(
    analyticalScalarExpression,
  );
  if (serialized.every((value) => value === serialized[0])) {
    return otherwise as string | number | boolean;
  }
  const expression = branches.reduceRight(
    (current, [name, value]) =>
      `${selection.selector} == ${JSON.stringify(name)} ? ${analyticalScalarExpression(value)} : (${current})`,
    analyticalScalarExpression(otherwise),
  );
  return `\${${expression}}`;
}

function analyticalScalarExpression(value: unknown): string {
  if (typeof value === 'string') {
    return /^\$\{(.+)\}$/u.exec(value)?.[1] ?? JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  throw new Error(
    'Profile-selected AnalyticalDatabase runtime fields must be scalar installation values.',
  );
}

function generatedGatewayAnalyticalProjectionSource(contract: GatewayAnalyticalProjectionContract): string {
  const table = kubernetesName(contract.projection.name).replace(/-/g, '_');
  const endpointEnvironment = clickHouseGatewayEnvironmentName(contract.provider.id, 'ENDPOINT');
  const databaseEnvironment = clickHouseGatewayEnvironmentName(contract.provider.id, 'DATABASE');
  const usernameEnvironment = clickHouseGatewayEnvironmentName(contract.provider.id, 'USERNAME');
  const passwordEnvironment = clickHouseGatewayEnvironmentName(contract.provider.id, 'PASSWORD');
  const enabledEnvironment = clickHouseGatewayEnvironmentName(contract.provider.id, 'ENABLED');
  return `const ${projectionQuerySourceVariable(contract.query.id)} = createClickHouseAnalyticalProjectionReader({ endpoint: requiredEnv(${JSON.stringify(endpointEnvironment)}), database: requiredEnv(${JSON.stringify(databaseEnvironment)}), table: ${JSON.stringify(table)}, projection: ${JSON.stringify(contract.projection.name)}, schema: schema(${JSON.stringify(contract.projection.output.jsonSchema)}, ${JSON.stringify(`${contract.projection.name}.value`)}), enabled: process.env[${JSON.stringify(enabledEnvironment)}] !== 'false', ...(process.env[${JSON.stringify(usernameEnvironment)}] ? { username: process.env[${JSON.stringify(usernameEnvironment)}], password: process.env[${JSON.stringify(passwordEnvironment)}] ?? '' } : {}) });`;
}

function generatedCommandGateway(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  commands: readonly GatewayCommandContract[],
  operationCatalog: ApplicationOperationCatalog,
  eventLog: ApplicationProviderNode,
  mixedGatewaySql: boolean,
  anonymousCommands: readonly string[] = [],
): string {
  const commandContracts = commands.map(({ handler, command, model }) => {
    const transportId = `${command.contract.name}.${command.contract.version}`;
    const operation = operationCatalog.operations.find((candidate) =>
      candidate.transports.some((transport) => transport.id === transportId));
    if (!operation) {
      throw new Error(`Generated command ${transportId} has no canonical operation-catalog entry.`);
    }
    return `{ id: ${JSON.stringify(transportId)}, application: ${JSON.stringify(graph.metadata.name)}, bindingId: ${JSON.stringify(handler.name)}, model: ${JSON.stringify(model.name)}, operationId: ${JSON.stringify(operation.id)}, operationVersion: ${JSON.stringify(operation.version)}, inputSchema: ${JSON.stringify(command.contract.input.jsonSchema)}, outputSchema: ${JSON.stringify(command.contract.output.jsonSchema)}, databaseUrl: requiredEnv(${JSON.stringify(model.runtime.connectionEnvName)}), key: (${handler.key.source})${handler.idempotencyKey ? `, idempotencyKey: (${handler.idempotencyKey.source})` : ''}${anonymousCommands.includes(transportId) ? ', anonymous: true' : ''} }`;
  }).join(',\n');
  const approvalGated = commands.flatMap(({ command }) => {
    const transportId = `${command.contract.name}.${command.contract.version}`;
    const operation = operationCatalog.operations.find((candidate) =>
      candidate.transports.some((transport) => transport.id === transportId));
    return operation?.authority.approval ? [operation.id] : [];
  }).sort();
  return `${mixedGatewaySql ? `// Each URL's lease shares the process's pool, including the authority's.
const commandGatewaySqlConnect = (url) => createApplicationPostgresMixedGatewayCommandSql(url);
` : ''}const commandGateway = ${mixedGatewaySql ? 'createApplicationCommandGatewayWithSql' : 'createApplicationCommandGateway'}({
  commands: [${commandContracts}],
  authenticate: admitRequest,
  admitPrincipal: ({ admission, trustedContextDigest }) =>
    admitGatewayPrincipal(admission, trustedContextDigest),
  authorizeOperation: async ({ principal, authorizationVersion, trustedContext, command, input, commandId, idempotencyKey, targetKey, targetDigest, trustedContextDigest, inputDigest }) => {
    ${anonymousCommands.length > 0 ? `// Anonymous intake: canonical authority issues the receipt; no grant, role or application policy applies.
    if (principal.kind === 'anonymous') return operationAuthority.authorizeAnonymousIntake({
      principal,
      operationId: command.operationId,
      target: { kind: 'target', model: command.model, identity: { key: targetKey } },
      audience: ${JSON.stringify(gateway.id)},
      transport: 'http',
      inputDigest,
      trustedContextDigest,
      idempotencyKey,
      commandId,
      targetDigest,
    });
    ` : ''}${approvalGated.length > 0 ? `// An approval-gated operation runs only where its approval gate is enforced (the internal operation route).
    if (${JSON.stringify(approvalGated)}.includes(command.operationId)) {
      return { allowed: false, code: 'AUTHORIZATION_TRANSPORT_DENIED', message: 'This operation requires approval; call it through a transport that carries approval.' };
    }
    ` : ''}const applicationPolicyAllowed = await authorizeCommand({
      principal,
      authorizationVersion,
      trustedContext,
      command: command.id,
      input,
    });
    return operationAuthority.authorize({
      principal,
      operationId: command.operationId,
      target: { kind: 'target', model: command.model, identity: { key: targetKey } },
      audience: ${JSON.stringify(gateway.id)},
      transport: 'http',
      inputDigest,
      trustedContextDigest,
      idempotencyKey,
      commandId,
      targetDigest,
      applicationPolicyAllowed,
    });
  },
  revalidateOperation: ({ receipt, boundary, trustedContextDigest }) =>
    operationAuthority.revalidate(receipt, boundary, trustedContextDigest),
  releaseOperation: ({ receipt, commandId }) =>
    operationAuthority.releaseEnvelope(receipt, commandId),
  cursorSecret,
  contextSecret,
  eventLogPublisher: applicationEventLogPublisher,${anonymousCommands.length > 0 ? `
  anonymous: {
    // Only a request with no credential at all; a rejected credential stays 401.
    credentialAbsent: async (request) => {
      const optional = await authenticateOptionalRequest(request);
      return optional?.state === 'absent' && Object.keys(optional).every(key => key === 'state');
    },
    admit: ({ command, trustedContextDigest }) => operationAuthority.admitAnonymousIntake({
      operationId: command.operationId, audience: ${JSON.stringify(gateway.id)}, trustedContextDigest,
    }),
  },` : ''}
}${mixedGatewaySql ? ', commandGatewaySqlConnect' : ''});`;
}

function generatedGatewayInternalOperationHandler(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  queries: readonly ApplicationQueryNode[],
  commands: readonly GatewayCommandContract[],
  operationCatalog: ApplicationOperationCatalog,
  routes: readonly ApplicationInternalPlacementRoute[],
  hasOperationAuthority: boolean,
  internalAdmissionSecret: string,
): string {
  if (routes.length === 0) {
    return 'const internalOperationHandler = undefined;';
  }
  if (!hasOperationAuthority) {
    throw new Error(
      `Generated gateway ${gateway.id} cannot receive internal operations without canonical operation authority.`,
    );
  }
  const byOperation = new Map<
    string,
    {
      readonly operation: ApplicationOperationCatalog['operations'][number];
      readonly audiences: Set<string>;
      readonly invoke: string;
      readonly invokeAnonymous?: string;
    }
  >();
  for (const route of routes) {
    const operation = operationCatalog.operations.find(
      (candidate) => candidate.id === route.operationId,
    );
    if (!operation) {
      throw new Error(
        `Generated gateway ${gateway.id} internal route references unavailable operation ${route.operationId}.`,
      );
    }
    const existing = byOperation.get(operation.id);
    if (existing) {
      existing.audiences.add(route.audience);
      continue;
    }
    const command = commands.find(
      (candidate) =>
        candidate.handler.id === operation.placement.nodeId,
    );
    const query = queries.find((candidate) =>
      candidate.id === operation.placement.nodeId
      || (
        operation.target?.model
        && candidate.modelOperation?.model.nodeId
          === operation.placement.nodeId
        && candidate.modelOperation.name === operation.name
      ),
    );
    if (!command && !query) {
      throw new Error(
        `Generated gateway ${gateway.id} has no existing runtime binding for internal operation ${operation.id}.`,
      );
    }
    const queryId = query ? JSON.stringify(query.publicId ?? `${query.name}.${query.version}`) : undefined;
    const invoke = command
      ? `commandGateway.invoke({ operationId: ${JSON.stringify(operation.id)}, input, invocation, ...(signal ? { signal } : {}) })`
      : `gateway.invoke({ query: ${queryId}, input, invocation })`;
    // Only an operation that opted into anonymous access gets an anonymous
    // entry; the gateway still performs canonical anonymous admission itself.
    const invokeAnonymous = !command
      && operation.kind === 'query'
      && operation.authority.classification === 'public'
      && operation.authority.anonymousAccess === true
      ? `gateway.invokeAnonymous({ query: ${queryId}, input, transport: invocation.source.transport })`
      : undefined;
    byOperation.set(operation.id, {
      operation,
      audiences: new Set([route.audience]),
      invoke,
      ...(invokeAnonymous ? { invokeAnonymous } : {}),
    });
  }
  const bindings = [...byOperation.values()]
    .sort((left, right) => left.operation.id.localeCompare(right.operation.id))
    .map(({ operation, audiences, invoke, invokeAnonymous }) => `{
      operation: ${JSON.stringify(operation)},
      audiences: ${JSON.stringify([...audiences].sort())},
      validateInput: strictSchema(${JSON.stringify(operation.input.schema)}, ${JSON.stringify(`${operation.id}.input`)}),
      validateOutput: strictSchema(${JSON.stringify(operation.output.schema)}, ${JSON.stringify(`${operation.id}.output`)}),
      invoke: (input, { invocation, signal }) => ${invoke},${invokeAnonymous ? `
      invokeAnonymous: (input, { invocation }) => ${invokeAnonymous},` : ''}
    }`)
    .join(',\n');
  // The approval reviews live with the canonical operation authority. This
  // gateway serves their pages (through the identity provider's handle), so a
  // review's page is on the origin the invocation reached.
  const approvalGate = [...byOperation.values()].some(({ operation }) => operation.authority.approval)
    ? `const approvalGate = createPostgresApplicationApprovalGate({
  sql: operationAuthoritySql,
  approvalsBaseUrl: ${JSON.stringify(applicationPublicPagePaths(graph.metadata.publicRoutes).approvals)},
  authorityRevision: ${JSON.stringify(`${graph.metadata.name}/call-approval/v1`)},
  ${[...byOperation.values()].some(({ operation }) => operation.authority.approval?.standing) ? 'standing: true,' : ''}
});
`
    : '';
  return `${approvalGate}const internalOperationHandler = createApplicationInternalOperationHandler({
  secret: ${internalAdmissionSecret},
  bindings: [${bindings}],${approvalGate ? '\n  approval: approvalGate,' : ''}
  revalidate: async ({ invocation, receipt }) => {
    const result = await operationAuthority.revalidate(
      receipt,
      'execution',
      invocation.admission.principal.trustedContextDigest,
    );
    return result.allowed;
  },
});`;
}

function generatedGatewayOperationAuthority(
  graph: ApplicationGraph,
  databaseEnvironment: string,
  operationCatalog: ApplicationOperationCatalog,
  databaseRuntime: 'mixed' | 'query' | 'ordinary',
): string {
  const authorityManifest = applicationStaticAuthorityManifest(graph);
  const authoritySql = databaseRuntime === 'mixed' ? 'createApplicationPostgresMixedGatewayCommandSql(operationAuthorityDatabaseUrl)'
    : databaseRuntime === 'query' ? 'createApplicationPostgresQueryRuntime(operationAuthorityDatabaseUrl).client'
      : generatedSharedPostgresClient('operationAuthorityDatabaseUrl');
  return `const operationAuthorityDatabaseUrl = requiredEnv(${JSON.stringify(databaseEnvironment)});
const operationAuthoritySql = ${authoritySql};
const operationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  ...(process.env.ARCHIMANCY_POSTGRES_READ_ONLY === 'true' ? { catalogActivation: 'verify', readOnly: true } : {}),
  sql: operationAuthoritySql,
  application: ${JSON.stringify(graph.metadata.name)},
  catalog: ${compressedGeneratedJson(operationCatalog)},
  ${authorityManifest ? `authorityManifest: ${compressedGeneratedJson(authorityManifest)},` : ''}
});
let operationAuthorityPrepared = false;
async function prepareOperationAuthority() {
  if (operationAuthorityPrepared) return;
  await operationAuthority.prepare();
  operationAuthorityPrepared = true;
}`;
}

/**
 * Canonical catalogs are application-wide and can be substantially larger
 * than a focused gateway's executable code. Keep the exact declarative
 * document in every independently deployable authority runtime without
 * replaying its verbose JSON in the generated bundle.
 */
function gatewayAuthorityDatabaseEnvironment(
  queries: readonly ApplicationQueryNode[],
  commands: readonly GatewayCommandContract[],
  subscriptions: readonly GatewayStreamSubscriptionContract[],
): string | undefined {
  const candidates = new Set([
    ...commands.map(({ model }) => model.runtime.connectionEnvName),
    ...queries.flatMap((query) => query.database ? [query.database.connectionEnvName] : []),
    ...subscriptions.map(({ stream }) => stream.database.connectionEnvName),
  ]);
  if (candidates.size > 1) {
    throw new Error(`Generated gateway spans multiple transactional authority databases (${[...candidates].sort().join(', ')}). Bind an explicit AuthorizationAuthority provider before distributing operation receipts across stores.`);
  }
  return [...candidates][0];
}

function generatedQueryAuthority(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  queries: readonly ApplicationQueryNode[],
  operationCatalog: ApplicationOperationCatalog,
): string {
  const contracts = queries.map((query) => {
    const transportId = query.publicId ?? query.name;
    const operation = operationCatalog.operations.find((candidate) =>
      candidate.transports.some((transport) => transport.id === transportId));
    if (!operation) {
      throw new Error(`Generated query ${transportId} has no canonical operation-catalog entry.`);
    }
    return `${JSON.stringify(query.publicId ?? `${query.name}.${query.version}`)}: { operationId: ${JSON.stringify(operation.id)}, target: ${JSON.stringify(operation.authority.defaultScope)} }`;
  }).join(', ');
  return `authorizeOperation: async ({ query, identity, inputDigest, trustedContextDigest, transport }) => {
    const contract = ({ ${contracts} })[query.id];
    if (!contract) return false;
    if (identity.principal.kind === 'anonymous') return operationAuthority.authorizeAnonymousQuery({
      principal: identity.principal, operationId: contract.operationId, target: contract.target,
      audience: ${JSON.stringify(gateway.id)}, transport: transport ?? 'http', inputDigest, trustedContextDigest,
    });
    const result = await operationAuthority.authorize({
      principal: identity.principal,
      operationId: contract.operationId,
      target: contract.target,
      audience: ${JSON.stringify(gateway.id)},
      transport: 'http',
      inputDigest,
      trustedContextDigest,
      applicationPolicyAllowed: true,
    });
    return result.allowed ? result.receipt : false;
  },`;
}

function generatedStreamSubscriptionGateway(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  subscriptions: readonly GatewayStreamSubscriptionContract[],
  operationCatalog: ApplicationOperationCatalog | undefined,
  hasOperationAuthority: boolean,
): string {
  if (subscriptions.length === 0) return 'const streamGateway = undefined;';
  const bindings = subscriptions.map(({ subscription, stream }) => {
    const streamId = `${stream.name}.${stream.version}`;
    const streamAuthorize = stream.signal
      ? 'async () => true'
      : `async (principal, action) => ${callbackVariable(stream.id, 'streamAuthorize')}({ principal, action })`;
    const source = `${stream.catalog ? 'createPostgresApplicationCatalogStream' : 'createPostgresApplicationStream'}({ stream: streamSubscriptions[${JSON.stringify(subscription.name)}].stream, databaseUrl: requiredEnv(${JSON.stringify(stream.database.connectionEnvName)}), principal: identity.principal${stream.signal ? '' : ', contextDigest: identity.contextDigest'} })`;
    const open = stream.signal
      ? `createApplicationAuthorizedReplayableStream({ source: ${source}, authorize: (event) => authorizeSignalIssuance(identity, event) })`
      : source;
    return `{ name: ${JSON.stringify(subscription.name)}, stream: { kind: 'applicationStream', definition: { kind: 'stream', id: ${JSON.stringify(streamId)}, name: ${JSON.stringify(stream.name)}, version: ${JSON.stringify(stream.version)}, payload: schema(${JSON.stringify(stream.payload.jsonSchema)}, ${JSON.stringify(`${streamId}.payload`)}) }, retention: ${JSON.stringify(stream.retention)}, authority: 'postgres-outbox', replay: 'supported', database: ${databaseBindingSource(stream.database)}, partition: () => { throw new Error('Subscription replay never repartitions persisted events.'); }, authorize: ${streamAuthorize}${generatedCatalogBinding(
      stream,
      stream.catalog?.predicateSource ? callbackVariable(stream.id, 'catalogPredicate') : undefined,
      (source) => callbackVariable(source.stream.nodeId, 'catalogSourceAuthorize'),
    )} }, authorize: async (principal) => ${callbackVariable(subscription.id, 'authorize')}({ principal }), open: (identity) => ${open} }`;
  }).join(',\n');
  const index = subscriptions.map(({ subscription }, position) => `${JSON.stringify(subscription.name)}: streamSubscriptionBindings[${position}]`).join(', ');
  const operationContracts = operationCatalog && hasOperationAuthority
    ? subscriptions.map(({ subscription }) => {
      const operation = operationCatalog.operations.find((candidate) =>
        candidate.transports.some((transport) => transport.id === subscription.id));
      if (!operation) {
        throw new Error(`Generated stream subscription ${subscription.id} has no canonical operation-catalog entry.`);
      }
      return `${JSON.stringify(subscription.name)}: { operationId: ${JSON.stringify(operation.id)}, target: ${JSON.stringify(operation.authority.defaultScope)} }`;
    }).join(', ')
    : '';
  return `const streamSubscriptionBindings = [${bindings}];
const streamSubscriptions = { ${index} };
const streamGateway = createApplicationStreamSubscriptionGateway({
  subscriptions: streamSubscriptionBindings,
  cursorSecret,
  // Public stream clients resume from their signed cursor. A short bounded
  // upstream lease also makes cleanup deterministic when a hosting adapter
  // cannot observe the original browser socket closing.
  heartbeatMs: 15_000,
  maxSessionMs: 20_000,
  subscriptionLimiter,
  authenticate: async (request) => {
    const admitted = await admitRequest(request);
    if (admitted === undefined) return undefined;
    const trustedContext = admitted.trustedContext ?? {};
    const contextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
    const principal = ${operationCatalog && hasOperationAuthority ? 'await admitGatewayPrincipal(admitted, contextDigest)' : 'admitted.principal'};
    return { principal, trustedContext, contextDigest };
  },
  ${operationCatalog && hasOperationAuthority ? `authorizeOperation: async ({ subscription, identity, inputDigest, trustedContextDigest }) => {
    const contract = ({ ${operationContracts} })[subscription.name];
    if (!contract) return false;
    const result = await operationAuthority.authorize({
      principal: identity.principal,
      operationId: contract.operationId,
      target: contract.target,
      audience: ${JSON.stringify(gateway.id)},
      transport: 'http',
      inputDigest,
      trustedContextDigest,
      applicationPolicyAllowed: true,
    });
    return result.allowed ? result.receipt : false;
  },` : ''}
});`;
}

function uniqueSignalStreams(
  sources: readonly {
    readonly stream: ApplicationStreamNode;
  }[],
): readonly (ApplicationStreamNode & {
  readonly signal: NonNullable<ApplicationStreamNode['signal']>;
})[] {
  const streams = new Map<
    string,
    ApplicationStreamNode & {
      readonly signal: NonNullable<ApplicationStreamNode['signal']>;
    }
  >();
  for (const { stream } of sources) {
    if (!stream.signal) continue;
    const previous = streams.get(stream.signal.id);
    if (
      previous
      && JSON.stringify(previous.signal) !== JSON.stringify(stream.signal)
    ) {
      throw new Error(
        `Generated gateway receives incompatible signal contracts for ${stream.signal.id}.`,
      );
    }
    streams.set(
      stream.signal.id,
      stream as ApplicationStreamNode & {
        readonly signal: NonNullable<ApplicationStreamNode['signal']>;
      },
    );
  }
  return [...streams.values()].sort((left, right) =>
    left.signal.id.localeCompare(right.signal.id));
}

function generatedSignalGateway(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  streams: readonly (ApplicationStreamNode & {
    readonly signal: NonNullable<ApplicationStreamNode['signal']>;
  })[],
  operationCatalog: ApplicationOperationCatalog,
  hasOperationAuthority: boolean,
  // Read only when signals are emitted: on Local, reading registers a secret the workload must be issued.
  internalSecret: () => string,
): string {
  if (streams.length === 0) {
    return `const signalStore = undefined;
const signalGateway = undefined;
async function authorizeSignalIssuance() { return false; }`;
  }
  if (!hasOperationAuthority) {
    throw new Error(
      `Generated gateway ${gateway.id} exposes signals without a transactional operation-authority database.`,
    );
  }
  // Route operations compiled to decide each signal through this gateway.
  const httpSignalOperations = Object.fromEntries(streams.map((stream) => [stream.signal.id,
    graph.nodes.flatMap((node) => node.kind === 'server' ? node.routes.flatMap((route) =>
      route.functionNative?.signalBindings?.some((binding) => binding.signal.nodeId === stream.id)
        ? [`archimancy://http/${encodeURIComponent(node.name)}/operations/${encodeURIComponent(route.id)}`] : []) : [])]));
  const decidingRoutes = Object.values(httpSignalOperations).some((operations) => operations.length > 0);
  const databaseNames = new Set(streams.map((stream) => stream.database.name));
  if (databaseNames.size !== 1) {
    throw new Error(
      `Generated gateway ${gateway.id} exposes signals from multiple canonical stores.`,
    );
  }
  const databaseName = [...databaseNames][0]!;
  const definitions = streams.map(({ signal }) => {
    const actions = Object.fromEntries(
      signal.actions.map((action) => [
        action.name,
        {
          kind: 'jsonSchema',
          ref: {
            kind: 'jsonSchema',
            exportName: `${signal.id}.actions.${action.name}`,
          },
          schema: action.schema.jsonSchema,
        },
      ]),
    );
    return `${JSON.stringify(signal.id)}: Object.freeze({
  kind: 'applicationSignalDefinition',
  id: ${JSON.stringify(signal.id)},
  name: ${JSON.stringify(signal.name)},
  version: ${JSON.stringify(signal.version)},
  actionBindings: ${JSON.stringify(signal.actionBindings ?? {})},
  input: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: ${JSON.stringify(`${signal.id}.input`)} }, schema: ${JSON.stringify(signalInputSchema(streams.find((stream) => stream.signal.id === signal.id)!))} },
  actions: Object.freeze(${JSON.stringify(actions)}),
})`;
  }).join(',\n');
  const operationIds = Object.fromEntries(
    streams.map(({ signal }) => [
      signal.id,
      {
        read: operationCatalog.operations.find((operation) =>
          operation.id === `archimancy://signals/${signal.id}/operations/issuance.read`)?.id,
        actions: Object.fromEntries(signal.actions.map((action) => [
          action.name,
          operationCatalog.operations.find((operation) =>
            operation.id === `archimancy://signals/${signal.id}/operations/${action.name}`)?.id,
        ])),
      },
    ]),
  );
  for (const [signalId, contract] of Object.entries(operationIds)) {
    if (!contract.read || Object.values(contract.actions).some((id) => !id)) {
      throw new Error(
        `Generated gateway ${gateway.id} signal ${signalId} has an incomplete operation catalog.`,
      );
    }
  }
  return `const signalStore = createPostgresApplicationSignalStore({
  sql: ${databaseVariable(databaseName)}Sql,
});
const signalDefinitions = Object.freeze({
${definitions}
});
const signalOperations = Object.freeze(${JSON.stringify(operationIds)});
function signalOperationTarget(signal) {
  return {
    kind: 'target',
    model: signal.contract.id,
    identity: { ...signal.target, signalId: signal.id },
  };
}
async function authorizeSignalOperation(identity, signal, action, input, transaction) {
  const contract = signalOperations[signal.contract.id];
  const operationId = action ? contract?.actions?.[action] : contract?.read;
  if (!operationId) return false;
  const actor = {
    id: identity.principal.identity.id,
    ...(identity.principal.roles ? { roles: identity.principal.roles } : {}),
    ...(identity.principal.attributes ? { attributes: identity.principal.attributes } : {}),
  };
  if (!applicationSignalAccessAllows(signal, actor)) return false;
  const authorize = () => operationAuthority.authorize({
      principal: identity.principal,
      operationId,
      target: signalOperationTarget(signal),
      audience: ${JSON.stringify(gateway.id)},
      transport: 'http',
      inputDigest: applicationOperationInputDigest(input),
      trustedContextDigest: identity.contextDigest,
      applicationPolicyAllowed: true,
    });
  const result = transaction
    ? await operationAuthority.withinTransaction(transaction, authorize)
    : await authorize();
  return result.allowed ? { id: result.receipt.id } : false;
}
function signalGrantIds(signal) {
  if (signal.access.mode !== 'grant') return [];
  const subjects = Array.isArray(signal.access.subject)
    ? signal.access.subject
    : [signal.access.subject];
  return subjects.map((subject) =>
    'grant:signal:' + signal.id + ':' + subject.id);
}
async function revokeSignalGrants(signal, transaction) {
  for (const grantId of signalGrantIds(signal)) {
    await operationAuthority.revokeGrant(
      grantId,
      'Signal ' + signal.id + ' reached terminal state.',
      transaction,
    );
  }
}
const signalGateway = createApplicationSignalGateway({
  basePath: '/signals',
  store: signalStore,
  definitions: Object.values(signalDefinitions),
  authenticate: async (request) => {
    ${decidingRoutes ? `// A route's signal.decide(...) arrives signed with the route's admitted principal.
    const decided = await verifyApplicationHttpSignalAdmission({ request: request.clone(), admissionSecret: ${internalSecret()},
      audience: ${JSON.stringify(gateway.id)}, basePath: '/signals', allowedOperations: ${JSON.stringify(httpSignalOperations)} });
    const admitted = decided ?? await admitRequest(request);` : 'const admitted = await admitRequest(request);'}
    if (admitted === undefined) return undefined;
    const trustedContext = admitted.trustedContext ?? {};
    const contextDigest = applicationAdmittedContextDigest({
      values: trustedContext,
      digestSecret: contextSecret,
    });
    const principal = await admitGatewayPrincipal(admitted, contextDigest);
    return {
      actor: {
        id: principal.identity.id,
        ...(principal.roles ? { roles: principal.roles } : {}),
        ...(principal.attributes ? { attributes: principal.attributes } : {}),
      },
      principal: { principal, contextDigest },
    };
  },
  authorizeRead: ({ identity, signal, transaction }) =>
    authorizeSignalOperation(identity.principal, signal, undefined, {
      signalId: signal.id,
    }, transaction),
  authorizeAction: ({ identity, signal, action, input, transaction }) =>
    authorizeSignalOperation(identity.principal, signal, action, input, transaction),
  finalizeAction: ({ signal }, { transaction }) =>
    revokeSignalGrants(signal, transaction),
});
async function authorizeSignalIssuance(identity, event) {
  const reference = event?.payload?.signal;
  const signalId = reference?.issuance?.id;
  const contractId = reference?.contract?.id;
  if (typeof signalId !== 'string' || typeof contractId !== 'string') return false;
  const signal = await signalStore.read(signalId);
  if (
    !signal
    || signal.contract.id !== contractId
    || !applicationSignalIsActionable(signal)
  ) return false;
  return Boolean(await authorizeSignalOperation(identity, signal, undefined, {
    signalId,
  }));
}`;
}

function signalInputSchema(
  stream: ApplicationStreamNode & {
    readonly signal: NonNullable<ApplicationStreamNode['signal']>;
  },
): JsonObject {
  const payload = stream.payload.jsonSchema;
  const properties = payload.properties;
  const input = properties && typeof properties === 'object'
    ? (properties as JsonObject).input
    : undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(
      `Signal stream ${stream.id} does not expose its authored input schema at payload.input.`,
    );
  }
  return input as JsonObject;
}

function generatedProjectionWorkerSource(options: {
  readonly projection: ApplicationProjectionNode;
  readonly stream: ApplicationStreamNode;
  readonly writerImport: string;
  readonly extraImports?: string;
  readonly schemaUri: string;
  readonly storeDeclaration: string;
  readonly trackGeneration?: boolean;
}): string {
  const { projection, stream, writerImport, extraImports = '', schemaUri, storeDeclaration, trackGeneration = false } = options;
  const catalogImport = stream.catalog?.predicateSource ? "import { callback as catalogPredicate } from './catalog-predicate.generated.js';" : '';
  const streamId = `${stream.name}.${stream.version}`;
  return `${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import { createApplicationPostgresSql } from '@archimancy/runtime-postgres/sql';
import { ${writerImport}, createAdaptiveIdlePoller, ${stream.catalog ? 'createPostgresApplicationCatalogStream as createPostgresApplicationStream' : 'createPostgresApplicationStream'}, enforcePostgresApplicationStreamRetention, runApplicationProjection } from '@archimancy/archimancy/projection-worker-runtime';
import { callback as project } from './project.generated.js';
${extraImports}${catalogImport}
${generatedRequiredEnvSource}
function schema(json) { return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: ${JSON.stringify(schemaUri)} }, schema: json }; }
const database = ${databaseBindingSource(stream.database)};
const stream = { kind: 'applicationStream', definition: { kind: 'stream', id: ${JSON.stringify(streamId)}, name: ${JSON.stringify(stream.name)}, version: ${JSON.stringify(stream.version)}, payload: schema(${JSON.stringify(stream.payload.jsonSchema)}) }, retention: ${JSON.stringify(stream.retention)}, authority: 'postgres-outbox', replay: 'supported', database, partition: () => { throw new Error('Projection replay never repartitions persisted events.'); }, authorize: async () => false${generatedCatalogBinding(stream, stream.catalog?.predicateSource ? 'catalogPredicate' : undefined)} };
const databaseUrl = requiredEnv(${JSON.stringify(stream.database.connectionEnvName)});
const projectionStreamSql = createApplicationPostgresSql(databaseUrl);
const createSource = () => createPostgresApplicationStream({ stream, sql: projectionStreamSql, principal: { id: ${JSON.stringify(`archimancy:projection:${projection.name}`)} }, internalConsumer: { kind: 'projection', name: ${JSON.stringify(projection.name)} } });
let source = createSource();
${storeDeclaration}
let ready = false; let stopping = false; let lastError; let checkpoint = 0; let processed = 0; ${trackGeneration ? "let generation = 'unknown'; " : ''}let lastSuccessfulCycleAt = 0;
const loopController = new AbortController();
const projectionPoller = createAdaptiveIdlePoller({ minMs: 1_000, maxMs: 10_000 });
let lastRetentionAt = 0;
${generatedHealthProbeServerSource({
  mode: 'live-and-ready',
  preamble: 'const fresh = lastSuccessfulCycleAt > 0 && Date.now() - lastSuccessfulCycleAt < 60_000;',
  readyExpression: 'ready && fresh && !stopping',
  bodyExpression: `{ ready: ready && fresh, stopping, checkpoint, processed, ${trackGeneration ? 'generation, ' : ''}lastError, lastSuccessfulCycleAt }`,
})}
${generatedListenHttpServerSource({ portExpression: "Number(process.env.ARCHIMANCY_HEALTH_PORT ?? '8080')" })}
async function loop() { let prepared = false; while (!stopping) { try { if (!prepared) { await store.prepare(); prepared = true; } const result = await runApplicationProjection({ projection: ${JSON.stringify(projection.name)}, streamName: ${JSON.stringify(streamId)}, source, store, project, batchSize: 250, maxBatches: 20 }); checkpoint = result.checkpoint; processed += result.processed; ${trackGeneration ? 'generation = await store.activeGeneration(); ' : ''}const now = Date.now(); if (now - lastRetentionAt >= 60_000) { await enforcePostgresApplicationStreamRetention({ stream, sql: projectionStreamSql, batchSize: 1000 }); lastRetentionAt = now; } lastError = undefined; ready = true; lastSuccessfulCycleAt = now; if (result.exhausted && result.processed === 0) { await projectionPoller.wait(projectionPoller.recordIdle(), loopController.signal); } else { projectionPoller.recordActive(); await projectionPoller.wait(10, loopController.signal); } } catch (error) { lastError = error instanceof Error ? error.message : String(error); ready = false; await source.close().catch(() => undefined); if (!stopping) { source = createSource(); console.error(error); } await abortableSleep(5000, loopController.signal); } } }
${generatedAbortableSleepSource}
const loopTask = loop();
${generatedShutdownSource(`loopController.abort(); ${generatedCloseServerSource('server')} await loopTask; await source.close(); await projectionStreamSql.end({ timeout: 5 });`)}
await loopTask;
`;
}

function generatedProjectionSource(projection: ApplicationProjectionNode, stream: ApplicationStreamNode, _provider: ApplicationProviderNode): string {
  const table = kubernetesName(projection.name).replace(/-/g, '_');
  return generatedProjectionWorkerSource({
    projection,
    stream,
    writerImport: 'createClickHouseAnalyticalProjectionWriter',
    schemaUri: 'generated:projection',
    storeDeclaration: `const store = createClickHouseAnalyticalProjectionWriter({ endpoint: requiredEnv('ARCHIMANCY_CLICKHOUSE_ENDPOINT'), database: requiredEnv('ARCHIMANCY_CLICKHOUSE_DATABASE'), table: ${JSON.stringify(table)}, projection: ${JSON.stringify(projection.name)}, stream: ${JSON.stringify(`${stream.name}.${stream.version}`)}, schema: schema(${JSON.stringify(projection.output.jsonSchema)}), ...(process.env.ARCHIMANCY_CLICKHOUSE_USERNAME ? { username: process.env.ARCHIMANCY_CLICKHOUSE_USERNAME, password: process.env.ARCHIMANCY_CLICKHOUSE_PASSWORD ?? '' } : {}) });`,
  });
}

function generatedValkeyProjectionSource(graphName: string, projection: ApplicationProjectionNode, stream: ApplicationStreamNode, _config: Readonly<Record<string, unknown>>): string {
  if (!projection.online) throw new Error(`Generated online projection ${projection.id} is missing its online contract.`);
  return generatedProjectionWorkerSource({
    projection,
    stream,
    writerImport: 'createValkeyOnlineProjectionWriter',
    extraImports: `import { callback as partitionBy } from './partition.generated.js';\nimport { callback as key } from './key.generated.js';\nimport { callback as score } from './score.generated.js';\nimport { callback as value } from './value.generated.js';\n${projection.online.removeSource ? "import { callback as removeWhen } from './remove.generated.js';" : 'const removeWhen = undefined;'}\n`,
    schemaUri: 'generated:online-projection',
    storeDeclaration: `const store = createValkeyOnlineProjectionWriter({ host: requiredEnv('ARCHIMANCY_VALKEY_HOST'), port: Number(requiredEnv('ARCHIMANCY_VALKEY_PORT')), ...(process.env.ARCHIMANCY_VALKEY_PASSWORD ? { password: process.env.ARCHIMANCY_VALKEY_PASSWORD } : {}), prefix: ${JSON.stringify(kubernetesName(graphName))}, projection: ${JSON.stringify(projection.name)}, stream: ${JSON.stringify(`${stream.name}.${stream.version}`)}, valueSchema: schema(${JSON.stringify(projection.output.jsonSchema)}), partitionBy, key, score, scoreUnit: ${JSON.stringify(projection.online.scoreUnit)}, value, ...(removeWhen ? { removeWhen } : {}), retention: ${JSON.stringify(projection.online.retention)}, initialGeneration: 'live' });`,
    trackGeneration: true,
  });
}

function generatedGatewayActorRuntime(
  graph: ApplicationGraph,
  queries: readonly ApplicationQueryNode[],
  operationCatalog: ApplicationOperationCatalog,
): string {
  const queryIds = queries
    .map((query) => query.publicId ?? `${query.name}.${query.version}`)
    .sort();
  const actorAuthority = compileApplicationWorkloadAuthority(
    graph,
    operationCatalog,
  ).filter(({ workloadIdentity }) =>
    workloadIdentity.subject.startsWith('actor.'));
  return `const gatewayQueryInvocationScope = new AsyncLocalStorage();
const disposeGatewayQueryAdmission = installApplicationInvocationAdmissionResolver(() => gatewayQueryInvocationScope.getStore());
const gatewayActorQueryIds = new Set(${JSON.stringify(queryIds)});
const gatewayActorWorkloadAuthority = ${JSON.stringify(actorAuthority)};
${applicationGraphSelectsRivetActorRuntime(graph) ? `// A selected ActorRuntime.rivet issues ARCHIMANCY_RIVET_*. This gateway only
// calls actors, so it joins as a client: actors and their alarms stay with
// the HTTP gateway that hosts them, and nothing falls back to local state.
const gatewayRivetActorRuntime = process.env.ARCHIMANCY_RIVET_ENDPOINT
  ? await (await import('@archimancy/runtime-rivet/actor-runtime')).createRivetApplicationActorRuntime({
      endpoint: process.env.ARCHIMANCY_RIVET_ENDPOINT,
      namespace: requiredEnv('ARCHIMANCY_RIVET_NAMESPACE'),
      pool: requiredEnv('ARCHIMANCY_RIVET_POOL'),
      ...(process.env.ARCHIMANCY_RIVET_TOKEN ? { token: process.env.ARCHIMANCY_RIVET_TOKEN } : {}),
      deliverEvent: deliverGatewayActorEvent,
    })
  : undefined;
` : 'const gatewayRivetActorRuntime = undefined;'}
const gatewayLocalActorRuntime = !gatewayRivetActorRuntime && ['local', 'aws-local'].includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? '')
  ? await createPersistentLocalApplicationActorRuntime({
      path: process.env.ARCHIMANCY_ACTOR_STATE_PATH ?? '.archimancy/state/actors.json',
      deliverEvent: deliverGatewayActorEvent,
    })
  : undefined;
const gatewayCelldActorRuntime = process.env.ARCHIMANCY_ACTOR_ENDPOINT && !gatewayRivetActorRuntime
  ? createCelldApplicationActorRuntime({
      endpoint: process.env.ARCHIMANCY_ACTOR_ENDPOINT,
      authorization: requiredEnv('ARCHIMANCY_ACTOR_AUTHORIZATION'),
      deliverEvent: deliverGatewayActorEvent,
    })
  : undefined;
if (!gatewayRivetActorRuntime && !gatewayLocalActorRuntime && !gatewayCelldActorRuntime) {
  throw new Error('Actor-backed application queries require ARCHIMANCY_RIVET_ENDPOINT, local actor state or ARCHIMANCY_ACTOR_ENDPOINT.');
}
const disposeGatewayActorRuntime = installApplicationActorRuntimeResolver(() => gatewayRivetActorRuntime ?? gatewayLocalActorRuntime ?? gatewayCelldActorRuntime);
async function deliverGatewayActorEvent(effect) {
  await applicationEventLogPublisher.publish({
    id: effect.effectId,
    contract: { name: effect.contract.name, version: effect.contract.version },
    payload: effect.payload,
    recordedAt: effect.recordedAt,
    partitionKey: effect.partitionKey,
    causationId: effect.operationId,
  }, 'events');
}
function gatewayActorEnvelopes(actor, member) {
  const subject = 'actor.' + actor + ':' + member;
  return gatewayActorWorkloadAuthority.filter((envelope) => envelope.workloadIdentity.subject === subject);
}
function gatewayActorEnvelope(principal, operationId, transport) {
  return gatewayActorWorkloadAuthority.find((envelope) =>
    envelope.workloadIdentity.id === principal.workloadIdentity?.id
    && envelope.operationId === operationId
    && envelope.transports.includes(transport));
}
function gatewayActorDeadline(sourcePrincipal) {
  const sourceDeadline = sourcePrincipal.kind === 'execution'
    ? sourcePrincipal.deadline
    : sourcePrincipal.expiresAt;
  const maximum = Date.now() + 5 * 60_000;
  const parsed = sourceDeadline ? Date.parse(sourceDeadline) : maximum;
  const deadline = Math.min(maximum, parsed);
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error('Actor query authority expired before turn admission.');
  return new Date(deadline).toISOString();
}
const disposeGatewayActorAuthority = installApplicationActorInvocationAuthorityResolver(async (request) => {
  const sourceAdmission = request.current.admission;
  if (!sourceAdmission) throw new Error('Actor-backed query requires canonical source admission.');
  const operationId = 'archimancy://actors/' + request.actor + '/operations/' + request.member;
  const target = { kind: 'target', model: request.actor, identity: { key: request.key } };
  const inputDigest = applicationOperationInputDigest(request.input);
  const sourcePrincipal = sourceAdmission.principal;
  const sourceAuthorization = sourcePrincipal.kind === 'execution'
    ? await (async () => {
        const envelope = gatewayActorEnvelope(sourcePrincipal, operationId, request.transport);
        if (!envelope) throw new Error('Actor query execution has no exact compiled authority for ' + operationId + '.');
        return operationAuthority.authorizeExecution({
          principal: sourcePrincipal,
          envelope,
          target,
          audience: ${JSON.stringify(graph.metadata.name)},
          transport: request.transport,
          inputDigest,
          trustedContextDigest: request.current.trustedContextDigest,
          currentCancellationRevision: sourcePrincipal.cancellationRevision,
          ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
          targetDigest: applicationOperationInputDigest(target),
        });
      })()
    : await operationAuthority.authorize({
        principal: sourcePrincipal,
        operationId,
        target,
        audience: ${JSON.stringify(graph.metadata.name)},
        transport: request.transport,
        inputDigest,
        trustedContextDigest: request.current.trustedContextDigest,
        ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
        targetDigest: applicationOperationInputDigest(target),
        applicationPolicyAllowed: true,
      });
  if (!sourceAuthorization.allowed) throw new Error(sourceAuthorization.code + ': ' + sourceAuthorization.message);
  const envelopes = gatewayActorEnvelopes(request.actor, request.member);
  const selfEnvelope = envelopes.find((envelope) =>
    envelope.operationId === operationId && envelope.transports.includes('direct'));
  if (!selfEnvelope) throw new Error('Actor ' + request.actor + '.' + request.member + ' has no compiled execution authority.');
  const causal = applicationCausalPrincipalContext(sourcePrincipal);
  const keyDigest = applicationOperationInputDigest({ key: request.key });
  const turnId = 'actor_' + applicationOperationInputDigest({
    actor: request.actor,
    member: request.member,
    keyDigest,
    inputDigest,
    idempotencyKey: request.idempotencyKey ?? sourceAuthorization.receipt.id,
  });
  const deadline = gatewayActorDeadline(sourcePrincipal);
  const cancellationRevision = sourceAdmission.cancellation?.revision
    ?? (sourcePrincipal.kind === 'execution'
      ? sourcePrincipal.cancellationRevision
      : 'active:actor:' + turnId);
  const executionPrincipal = await operationAuthority.admitExecutionPrincipal({
    executionKind: 'actor',
    executionId: turnId,
    attempt: 1,
    workloadIdentity: selfEnvelope.workloadIdentity,
    ...(selfEnvelope.serviceIdentity ? { serviceIdentity: selfEnvelope.serviceIdentity } : {}),
    executionContext: { kind: 'actor', actor: request.actor, member: request.member, keyDigest, turnId },
    causalPrincipalId: causal.id,
    causalPrincipal: causal.identity,
    causalGrantIds: causal.grantIds,
    envelopes,
    trustedContextDigest: request.current.trustedContextDigest,
    audience: [${JSON.stringify(graph.metadata.name)}],
    deadline,
    cancellationRevision,
  });
  const actorAuthorization = await operationAuthority.authorizeExecution({
    principal: executionPrincipal,
    envelope: selfEnvelope,
    target,
    audience: ${JSON.stringify(graph.metadata.name)},
    transport: 'direct',
    inputDigest,
    trustedContextDigest: request.current.trustedContextDigest,
    currentCancellationRevision: cancellationRevision,
    ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
    targetDigest: applicationOperationInputDigest(target),
    applicationPolicyAllowed: true,
  });
  if (!actorAuthorization.allowed) throw new Error(actorAuthorization.code + ': ' + actorAuthorization.message);
  return createApplicationActorTurnAuthority({
    admission: { principal: actorAuthorization.principal, trustedContext: sourceAdmission.trustedContext.values },
    operationId,
    correlationId: turnId,
    causationId: sourceAdmission.correlationId,
    deadline,
    cancellation: { revision: cancellationRevision },
    causalPrincipal: { id: causal.id },
    authorizationReceipt: actorAuthorization.receipt,
  });
});
async function executeGatewayQuery(execution, run) {
  if (!gatewayActorQueryIds.has(execution.query.id)) return run();
  const admission = execution.identity.admission;
  if (!admission) throw new Error('Application query execution requires canonical admission.');
  return gatewayQueryInvocationScope.run(admission, () => {
    const receipt = execution.authorizationReceipt;
    if (!receipt) throw new Error('Actor-backed application query requires canonical operation authorization.');
    const causal = applicationCausalPrincipalContext(admission.principal);
    return withApplicationActorTurnAuthority(createApplicationActorTurnAuthority({
      admission: { principal: admission.principal, trustedContext: admission.trustedContext.values },
      operationId: receipt.operationId,
      correlationId: admission.correlationId,
      causalPrincipal: { id: causal.id },
      authorizationReceipt: receipt,
    }), run);
  });
}
void disposeGatewayQueryAdmission;
void disposeGatewayActorRuntime;
void disposeGatewayActorAuthority;`;
}

function generatedStreamProcessorSource(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  stream: ApplicationStreamNode,
  workflow: StreamProcessorWorkflowContract | undefined,
  operationCatalog: ApplicationOperationCatalog,
  operations: readonly StreamProcessorOperationContract[],
  queries: readonly StreamProcessorQueryContract[],
  serviceIdentity: ApplicationIdentityReference | undefined,
  usesDestinationScopeAdmission: boolean,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
  privateProviderEffects: WorkflowPrivateProviderEffectsContract | undefined,
  actorEndpointEnvironmentName = 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT',
  effectiveGroup = processor.processorGroup,
): string {
	const observability = applicationGraphHasObservabilityRuntime(graph);
  const usesObjectStorage = streamProcessorUsesObjectStorage(processor);
  const objectStorageImports = usesObjectStorage
    ? "import { createApplicationObjectStoreRuntimeHandle, installApplicationObjectStorageRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';\nimport { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';"
    : '';
  const objectStorageDeclarations = usesObjectStorage
    ? `
const objectStorageProvider = Object.freeze({
  kind: 's3',
  bucket: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET'),
  region: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_REGION'),
  ...(process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX ? { prefix: process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX } : {}),
  ...(process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT ? { endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT } : {}),
  forcePathStyle: process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
});
const objectStorageRuntimes = new Map();
installApplicationObjectStorageRuntimeResolver((binding) => {
  if (process.env.ARCHIMANCY_OBJECT_STORAGE_ENABLED === 'false') return undefined;
  const existing = objectStorageRuntimes.get(binding.name);
  if (existing) return existing;
  const runtime = createS3ApplicationObjectStorageRuntime({
    store: binding.name,
    provider: objectStorageProvider,
    ...(binding.compression ? { compression: binding.compression } : {}),
  });
  objectStorageRuntimes.set(binding.name, runtime);
  return runtime;
});
`
    : '';
  const isRivetWorkflowEngine = workflow?.provider.implementation === 'rivet-workflows';
  const workflowImport = workflow
    ? `import { createApplicationDestinationScopeAdmissionRuntime } from '@archimancy/archimancy/processor-runtime';\nimport { applicationAdmittedContextDigest } from '@archimancy/archimancy/stream-worker-runtime';\nimport { authenticateApplicationWorkflowInvocation, applicationWorkflowCausalPrincipalMetadata, createPostgresWorkflowScheduleStore, withDurableWorkflowScheduleRegistry } from '@archimancy/archimancy/workflow-runtime';\nimport { installApplicationWorkflowRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';\n${isRivetWorkflowEngine ? "import { createRivetWorkflowRuntime, parseRivetWorkflowContractPools, resolveRivetWorkflowSharding } from '@archimancy/runtime-rivet/workflow-runtime';" : "import { createHatchetWorkflowRuntime } from '@archimancy/runtime-hatchet';"}\nimport { normalizeSchema } from '@archimancy/sdk/schema-runtime';`
    : '';
  const hasActorBindings = (processor.actorBindings?.length ?? 0) > 0;
  const admissionImport = `import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';\nimport { AsyncLocalStorage } from 'node:async_hooks';\nimport { applicationAdmissionInvocationView, applicationCausalPrincipalContext, ${hasActorBindings ? 'canonicalJsonV1Value, ' : ''}createApplicationAdmissionContextV1, validateApplicationAdmissionContextV1WithoutReceipt, withApplicationAdmissionExecutionV1 } from '@archimancy/core';\nimport { applicationAdmissionRejectionCodeV1, createApplicationAdmissionObservationV1 } from '@archimancy/core/admission';\nimport { installApplicationInvocationAdmissionResolver } from '@archimancy/client';${hasActorBindings ? "\nimport { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';" : ''}`;
  const postgresImport = `import postgres from 'postgres';\n${generatedSharedPostgresImport}`;
  const authorityImport = "import { createApplicationOperationAuthorityRuntime, admitApplicationProviderIdentityEvidence } from '@archimancy/operations';";
  const hasTransactionalFunctionNativeRuntime = Boolean(
    processor.functionNativeTransaction || operations.length > 0,
  );
  const hasFunctionNativeBindings = Boolean(
    hasTransactionalFunctionNativeRuntime
    || (processor.callableBindings?.length ?? 0) > 0
    || (processor.applicationScheduleBindings?.length ?? 0) > 0
    || (processor.providerBindings ?? []).some(
      (binding) => binding.placement === 'objectStore' || binding.operation?.runtime || (binding.privateRuntime && binding.operation),
    ),
  );
  const queryImports = queries.length > 0
    ? `import { drizzle } from 'drizzle-orm/postgres-js';
import { normalizeSchema as normalizeQuerySchema } from '@archimancy/sdk/schema-runtime';
${hasTransactionalFunctionNativeRuntime ? '' : "import { applicationCommandPrincipalValues } from '@archimancy/archimancy/stream-worker-runtime';"}
import { createApplicationRelationalContext, withApplicationDatabaseRuntimeResolver } from '@archimancy/archimancy/query-runtime';`
    : '';
  const queryCallbackImports = [...new Map(
    queries.map(({ query }) => [query.id, query] as const),
  ).values()].flatMap((query) => [
    `import { callback as ${callbackVariable(query.id, 'authorize')} } from './${callbackName(query.id, 'authorize')}.generated.js';`,
    `import { callback as ${callbackVariable(query.id, 'run')} } from './${callbackName(query.id, 'run')}.generated.js';`,
  ]).join('\n');
  const functionNativeImport = hasTransactionalFunctionNativeRuntime
    ? "import { applicationCommandPrincipalValues, applicationPostgresModelReadClients, applicationStreamSubmittedInput, createApplicationFunctionNativeEventHandle, createApplicationFunctionNativeOperationHandle, currentFunctionNativePostgresDatabase, currentFunctionNativePostgresTransaction, editApplicationNativeModelObject, createApplicationNativeModelHandle, functionNativePostgresModelTransactionRuntime, executeFunctionNativePostgresTransaction, findApplicationNativeModelObjects, findPageApplicationNativeModelObjects, getApplicationNativeModelObject, requireApplicationNativeModelObject, withApplicationNativeModelReadClients, withApplicationNativeModelTransactionRuntime } from '@archimancy/archimancy/stream-worker-runtime';\nimport { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';"
    : '';
  const callableImports = [
    ...((processor.applicationScheduleBindings?.length ?? 0) > 0
      ? ["import { createRemoteApplicationScheduleHandle } from '@archimancy/archimancy/schedule-runtime-remote';"]
      : []),
    ...(processor.callableBindings?.some(binding => binding.runtime === 'notifications.request.v1')
      ? ["import { createApplicationNotificationRequestCallable } from '@archimancy/notifications/request-runtime';"]
      : []),
    ...(processor.callableBindings?.some(binding => binding.runtime === 'notifications.status.v1')
      ? ["import { createApplicationNotificationStatusCallable } from '@archimancy/notifications/status-runtime';"]
      : []),
    ...streamProcessorProviderRuntimeImports(processor),
  ].join('\n');
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = jsonPool.emit;
  const workflowDeclarations = workflow ? `
const workflowRuntime = withDurableWorkflowScheduleRegistry(${isRivetWorkflowEngine
  ? `createRivetWorkflowRuntime({
  endpoint: requiredEnv('ARCHIMANCY_RIVET_ENDPOINT'),
  namespace: process.env.ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE?.trim() || process.env.ARCHIMANCY_RIVET_NAMESPACE?.trim() || 'default',
  pool: process.env.ARCHIMANCY_RIVET_WORKFLOW_POOL?.trim() || ${JSON.stringify(stringConfig(workflow.provider.config?.pool) || 'workflows')},
  ...(process.env.ARCHIMANCY_RIVET_TOKEN?.trim() ? { token: process.env.ARCHIMANCY_RIVET_TOKEN.trim() } : {}),
  ${generatedRivetWorkflowContractPoolsOption(graph, workflow.provider.config ?? {})}
  ${generatedRivetWorkflowShardingOption()}
})`
  : "createHatchetWorkflowRuntime({ kind: 'hatchet', tls: process.env.HATCHET_CLIENT_TLS_STRATEGY === 'tls' })"}, {
  applicationId: ${JSON.stringify(graph.metadata.name)},
  store: createPostgresWorkflowScheduleStore({
    sql: processorAuthoritySql,
    applicationId: ${JSON.stringify(graph.metadata.name)},
    onSchemaMissing: (table) => console.warn('[archimancy-workflow-schedules] table not yet migrated; skipping durable workflow schedule persistence:', table),
  }),
});
const directWorkflowScope = new AsyncLocalStorage();
installApplicationWorkflowRuntimeResolver(() => directWorkflowScope.getStore());
function validateWorkflowValue(schema, value, name, role) { const normalized = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name + ':' + role }, schema }, name + '.' + role); const result = normalized.validate(value); if (!result.ok) throw createApplicationSchemaValidationFailure('archimancy-workflow-' + role + '-invalid: ' + name + ': ' + result.error.message, result.error); return result.value; }
function processorSchedules(context) { return Object.freeze({
${workflow.schedules.map((binding) => `  ${JSON.stringify(binding.alias)}: Object.freeze({ reconcile: (schedule, metadata) => { const name = ${JSON.stringify(`${binding.contract.name}.${binding.contract.version}`)}; const validated = validateWorkflowValue(${emitJson(binding.contract.input.jsonSchema)}, schedule?.input, name, 'input'); return workflowRuntime.reconcileSchedule(name, { ...schedule, input: validated }, directWorkflowMetadata(context, name, validated, metadata)); } }),`).join('\n')}
}); }
function processorWorkflowRun(providerRun, workflow, workflowRevision) {
  const reference = Object.freeze({ provider: 'workflow', workflow, run: providerRun.id });
  return Object.freeze({
    id: providerRun.id,
    reference,
    workflowRevision,
    ...(providerRun.__idempotencyKey ? { __idempotencyKey: providerRun.__idempotencyKey } : {}),
    result: (options) => providerRun.result(options),
    cancel: (options) => providerRun.cancel(options),
    ...(providerRun.__cancelReference ? { __cancelReference: (runId, options) => providerRun.__cancelReference(runId, options) } : {}),
    async observe(options) {
      if (!providerRun.observe) {
        throw new Error('Workflow provider cannot observe ' + workflow + ' run ' + providerRun.id + ' without waiting for its terminal result.');
      }
      const observation = await providerRun.observe(options);
      return Object.freeze({ ...observation, reference, workflowRevision });
    },
  });
}
function normalizeProcessorWorkflowAttachTarget(contractName, reference, admittedAt) {
  if (typeof reference === 'string') {
    const runId = reference.trim();
    if (!runId || runId !== reference) throw new Error('Workflow attachment requires a retained provider run ID.');
    const resolvedAdmittedAt = admittedAt === undefined
      ? new Date(0).toISOString()
      : (() => {
          const parsed = new Date(admittedAt);
          if (typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(parsed.getTime())) {
            throw new Error('Workflow attachment requires a valid retained admittedAt timestamp.');
          }
          return parsed.toISOString();
        })();
    return { runId, admittedAt: resolvedAdmittedAt };
  }
  if (!reference || typeof reference !== 'object' || reference.provider !== 'workflow' || reference.workflow !== contractName || typeof reference.run !== 'string' || !reference.run.trim()) {
    throw new Error('Workflow ' + contractName + ' cannot attach reference ' + JSON.stringify(reference) + '.');
  }
  const parsed = new Date(admittedAt);
  if (typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(parsed.getTime())) {
    throw new Error('Workflow attachment requires a valid retained admittedAt timestamp.');
  }
  return { runId: reference.run, admittedAt: parsed.toISOString() };
}
function processorWorkflows(context) { return Object.freeze({
${workflow.tasks.map((binding) => {
  const contractName = `${binding.contract.name}.${binding.contract.version}`;
  return `  ${JSON.stringify(binding.alias)}: (() => {
    const name = ${JSON.stringify(contractName)};
    const version = ${JSON.stringify(binding.contract.version)};
    const run = async (input, metadata) => { const validated = validateWorkflowValue(${emitJson(binding.contract.input.jsonSchema)}, input, name, 'input'); const output = await workflowRuntime.run(name, validated, directWorkflowMetadata(context, name, validated, metadata), { signal: context.signal, timeoutMs: ${processor.budgets.timeoutMs} }); return validateWorkflowValue(${emitJson(binding.contract.output.jsonSchema)}, output, name, 'output'); };
    return Object.assign(run, {
      kind: 'applicationWorkflow',
      definition: Object.freeze({ id: name, name, version }),
      run,
      start: async (input, metadata) => processorWorkflowRun(await directWorkflowRuntime(context).start(name, input, metadata), name, version),
      attach: async (reference, admittedAt) => { const target = normalizeProcessorWorkflowAttachTarget(name, reference, admittedAt); return processorWorkflowRun(await directWorkflowRuntime(context).attach(name, target.runId, target.admittedAt), name, version); },
      schedule: (input, at, metadata) => directWorkflowRuntime(context).schedule(name, input, at, metadata),
      reconcile: (schedule, metadata) => { const validated = validateWorkflowValue(${emitJson(binding.contract.input.jsonSchema)}, schedule?.input, name, 'input'); return workflowRuntime.reconcileSchedule(name, { ...schedule, input: validated }, directWorkflowMetadata(context, name, validated, metadata)); },
    });
  })(),`;
}).join('\n')}
}); }
const directWorkflowContracts = new Set(${JSON.stringify(workflow.tasks.map((binding) => `${binding.contract.name}.${binding.contract.version}`))});
const directWorkflowScheduleContracts = new Set(${JSON.stringify([...new Set([...workflow.tasks, ...workflow.schedules].map((binding) => `${binding.contract.name}.${binding.contract.version}`))])});
const processorDestinationScopes = createApplicationDestinationScopeAdmissionRuntime({ contextSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET') });
async function admitProcessorDestinationScope(context, request, verify) {
  const principal = processorExecutionPrincipal(context);
  return processorDestinationScopes.admit({
    principal,
    event: { id: context.event.id, stream: context.event.stream, sequence: context.event.sequence, ...(context.event.contextDigest ? { contextDigest: context.event.contextDigest } : {}) },
    idempotencyKey: context.idempotencyKey,
    signal: context.signal,
    assertCurrent: async () => processorExecutionPrincipal(context).id === principal.id
      && await processorOperationAuthority.authorityRevision() === principal.authorityRevision,
  }, request, verify);
}
function directWorkflowMetadata(context, contract, input, metadata) {
  const { destinationScope, trustedContext: authoredTrustedContext, ...authored } = metadata ?? {};
  const callerKey = authored.idempotencyKey;
  const event = context.event;
  const causalPrincipal = context.principal ? applicationCausalPrincipalContext(context.principal) : undefined;
  const destination = destinationScope === undefined ? undefined : processorDestinationScopes.resolve(destinationScope);
  if (destinationScope !== undefined && !destination) throw Object.assign(new Error('Workflow destination scope was not minted by this admitted delivery.'), { code: 'ARCHIMANCY_DESTINATION_ADMISSION_FORGED' });
  if (authoredTrustedContext !== undefined) throw Object.assign(new Error('Workflow trusted context is framework-owned.'), { code: 'ARCHIMANCY_WORKFLOW_AUTHORITY_OVERRIDE' });
  const sourceDigest = typeof event?.contextDigest === 'string' && event.contextDigest.length > 0
    ? event.contextDigest
    : (typeof context.admission?.trustedContext?.digest === 'string' && context.admission.trustedContext.digest.length > 0
      ? context.admission.trustedContext.digest
      : undefined);
  const inheritedDigest = sourceDigest
    ? (/^[a-f0-9]{64}$/i.test(sourceDigest)
      ? sourceDigest
      : applicationAdmittedContextDigest({ values: context.trustedContext ?? {}, digestSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET') }))
    : undefined;
  const inherited = !inheritedDigest ? undefined : { values: context.trustedContext ?? {}, digest: inheritedDigest, ...(event?.changeScopes ? { changeScopes: event.changeScopes } : {}) };
  const resolved = {
    ...authored,
    // When a reaction provides an explicit caller idempotencyKey (for example
    // entity-scoped coalescing across multiple events), honor it without
    // prefixing the per-delivery context.idempotencyKey; causationId still
    // preserves the triggering event lineage.
    idempotencyKey: typeof callerKey === 'string' && callerKey.length > 0
      ? contract + (destination ? ':' + destination.dispatchKey : '') + ':' + callerKey
      : context.idempotencyKey + ':' + contract + (destination ? ':' + destination.dispatchKey : ''),
    causationId: event?.id ?? context.batch?.id,
    ...((destination?.trustedContext ?? inherited) ? { trustedContext: destination?.trustedContext ?? inherited } : {}),
    ...(causalPrincipal ? { [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal } : {}),
  };
  return authenticateApplicationWorkflowInvocation({ application: ${JSON.stringify(graph.metadata.name)}, contract, input, metadata: resolved, secret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET') });
}
function directWorkflowRuntime(context) { const requireContract = (contract) => { if (!directWorkflowContracts.has(contract)) throw new Error('Stream processor attempted to call undeclared workflow ' + JSON.stringify(contract)); return contract; }; const requireScheduleContract = (contract) => { if (!directWorkflowScheduleContracts.has(contract)) throw new Error('Stream processor attempted to reconcile undeclared workflow ' + JSON.stringify(contract)); return contract; }; return {
  run: (contract, input, metadata, result) => workflowRuntime.run(requireContract(contract), input, directWorkflowMetadata(context, contract, input, metadata), { signal: context.signal, timeoutMs: ${processor.budgets.timeoutMs}, ...result }),
  start: (contract, input, metadata) => workflowRuntime.start(requireContract(contract), input, directWorkflowMetadata(context, contract, input, metadata)),
  attach: (contract, runId, admittedAt) => workflowRuntime.attach(requireContract(contract), runId, admittedAt),
  schedule: (contract, input, at, metadata) => workflowRuntime.schedule(requireContract(contract), input, at, directWorkflowMetadata(context, contract, input, metadata)),
  reconcileSchedule: (contract, schedule, metadata) => workflowRuntime.reconcileSchedule(requireScheduleContract(contract), schedule, directWorkflowMetadata(context, contract, schedule.input, metadata)),
  signal: (contract, runId, name, payload, metadata) => { if (metadata?.destinationScope !== undefined || metadata?.trustedContext !== undefined) throw Object.assign(new Error('Workflow signal cannot establish destination authority.'), { code: 'ARCHIMANCY_WORKFLOW_AUTHORITY_OVERRIDE' }); return workflowRuntime.signal(requireContract(contract), runId, name, payload, metadata); },
}; }
` : '';
  const functionNativeDeclarations = generatedFunctionNativeStreamTransaction(
    graph,
    processor,
    operations,
    serviceIdentity,
    executionTarget,
    requiredNativeEnvironment,
    privateProviderEffects,
    emitJson,
  );
  const queryDeclarations = generatedStreamProcessorQueries(
    graph,
    processor,
    queries,
    hasTransactionalFunctionNativeRuntime,
  );
  const executionPrincipal = generatedStreamProcessorExecutionPrincipal(
    graph,
    processor,
    operationCatalog,
    serviceIdentity,
    workloadAuthority.filter((candidate) =>
      candidate.workloadIdentity.subject === processor.id),
    usesDestinationScopeAdmission,
  );
  const actorDeclarations = generatedStreamProcessorActors(
    processor,
    queries.length > 0,
    workloadAuthority,
    observability,
    actorEndpointEnvironmentName,
  );
  const bindingMergeDeclarations = workflow
    && queries.length === 0
    && (processor.actorBindings?.length ?? 0) === 0
    ? processorBindingMergeSource()
    : '';
  const providerOperationInstrumentation = (processor.providerBindings ?? []).some(binding => binding.operation);
  const authoredHandlerInvocation =
    generatedStreamProcessorAuthoredHandlerInvocation(
      Boolean(workflow),
      hasFunctionNativeBindings,
      hasTransactionalFunctionNativeRuntime,
      queries.length > 0,
      (processor.actorBindings?.length ?? 0) > 0,
      providerOperationInstrumentation,
    );
  const runtimeFunction = processor.invocation === 'batch'
    ? 'runApplicationStreamBatchProcessor'
    : 'runApplicationStreamProcessor';
  const runtimeOptions = processor.invocation === 'batch'
    ? `concurrency: processorConcurrency, maxItems: ${processor.batch?.maxItems}, maxBytes: ${processor.batch?.maxBytes}, maxBatches: 20`
    : 'concurrency: processorConcurrency, batchSize: Math.min(1000, processorMaxAckPending), maxBatches: 20';
  const exhaustedWaitMs = processor.invocation === 'batch'
    ? processor.batch?.maxWaitMs ?? 1_000
    : 1_000;
  const signalImports = stream.signal
    ? `import { applicationOperationInputDigest } from '@archimancy/archimancy/operation-runtime';
import { applicationSignalAccessAllows, createApplicationSignalIssuanceDecoder, createPostgresApplicationSignalStore } from '@archimancy/archimancy/signal-runtime';`
    : '';
  const signalRuntime = generatedStreamProcessorSignalRuntime(
    graph,
    processor,
    stream,
    operationCatalog,
  );
  const catalogPredicateImport = stream.catalog?.predicateSource
    ? "import { callback as catalogPredicate } from './catalog-predicate.generated.js';"
    : '';
  const catalogBinding = generatedCatalogBinding(
    stream,
    stream.catalog?.predicateSource ? 'catalogPredicate' : undefined,
  );
  const artifactNodeId = effectiveGroup === undefined ? processor.id : streamProcessorGroupNodeId(effectiveGroup);
  const privateProvider = privateProviderEffects
    ? generatedWorkflowPrivateProviderSource({ privateProviderEffects, worker: { deployment: { taskSlots: 2 } } },
        { role: 'reactive', nodeId: artifactNodeId })
    : undefined;
  const privateProviderImports = (privateProviderEffects?.providers ?? []).flatMap(provider =>
    provider.branches.flatMap(branch => branch.runtime || branch.callbackRuntime ? [
      `import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
      `import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
    ] : []));
  return jsonPool.finalize(`${generatedMainModuleEnteredSource}
import { randomUUID } from 'node:crypto';
import { ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL, createAdaptiveIdlePoller, ${stream.catalog ? 'createPostgresApplicationCatalogStream as createPostgresApplicationStream' : 'createPostgresApplicationStream'}, createPostgresApplicationStreamProcessorStore, enforcePostgresApplicationStreamRetention, ${runtimeFunction}, serveApplicationStreamProcessorHealth, subscribePostgresNotifyWakeup } from '@archimancy/archimancy/stream-worker-runtime';
${generatedCompressedJsonImports}
${observability || providerOperationInstrumentation ? generatedApplicationTelemetryImports({ carrierCapture: observability && (processor.actorBindings?.length ?? 0) > 0, providerOperationInstrumentation, runtimeImplementation: observability }).join('\n') : ''}
${postgresImport}
${admissionImport}
${authorityImport}
${workflowImport}
${queryImports}
${functionNativeImport}
${callableImports}
${signalImports}
${objectStorageImports}
${catalogPredicateImport}
${privateProviderEffects && !privateProviderEffectsUseOnlyCapturedCallbacks(privateProviderEffects) ? "import { readFile } from 'node:fs/promises';" : ''}
${privateProviderImports.join('\n')}
${privateProvider?.imports ?? ''}
import { createCallback as createHandleEvent } from './handle.generated.js';
${queryCallbackImports}
${jsonPool.declarationsPlaceholder}
${generatedRequiredEnvSource}
${generatedRequiredIntegerEnvSource('range')}
function schema(json) { return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:stream-processor' }, schema: json }; }
const database = ${databaseBindingSource(stream.database)};
const stream = { kind: 'applicationStream', definition: { kind: 'stream', id: ${JSON.stringify(`${stream.name}.${stream.version}`)}, name: ${JSON.stringify(stream.name)}, version: ${JSON.stringify(stream.version)}, payload: schema(${emitJson(stream.payload.jsonSchema)}) }, retention: ${emitJson(stream.retention)}, authority: 'postgres-outbox', replay: 'supported', database, partition: () => { throw new Error('Processor replay never repartitions persisted events.'); }, authorize: async () => false${catalogBinding} };
const databaseUrl = ${executionTarget === 'local' ? requiredNativeEnvironment.read(stream.database.connectionEnvName) : `requiredEnv(${JSON.stringify(stream.database.connectionEnvName)})`};
const processorAuthoritySql = ${generatedSharedPostgresClient('databaseUrl')};
const processorOperationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql: processorAuthoritySql,
  application: ${JSON.stringify(graph.metadata.name)},
  catalog: ${compressedGeneratedJson(operationCatalog)},
  ${applicationStaticAuthorityManifest(graph) ? `authorityManifest: ${compressedGeneratedJson(applicationStaticAuthorityManifest(graph))},` : ''}
});
const processorInvocationScope = new AsyncLocalStorage();
installApplicationInvocationAdmissionResolver(() => processorInvocationScope.getStore());
${observability ? generatedApplicationTelemetryRuntimeSource({ application: graph.metadata.name, service: `stream-processor:${processor.name}` }) : ''}
const createSource = () => createPostgresApplicationStream({ stream, sql: processorAuthoritySql, principal: { id: ${JSON.stringify(`archimancy:processor:${processor.name}`)} }, includeTrustedContext: true, internalConsumer: { kind: 'processor', name: ${JSON.stringify(processor.name)} } });
let source = createSource();
const store = createPostgresApplicationStreamProcessorStore({ sql: processorAuthoritySql });
${objectStorageDeclarations}
${signalRuntime.declarations}
const processorConcurrency = ${executionTarget === 'local' ? JSON.stringify(processor.deployment.concurrency) : "requiredIntegerEnv('ARCHIMANCY_PROCESSOR_CONCURRENCY', 1, 64)"};
const processorMaxAckPending = ${executionTarget === 'local' ? JSON.stringify(processor.deployment.maxAckPending) : "requiredIntegerEnv('ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING', processorConcurrency, 65536)"};
${workflowDeclarations}
${executionPrincipal}
${queryDeclarations}
${actorDeclarations}
${bindingMergeDeclarations}
${privateProvider?.initialization ?? ''}
${functionNativeDeclarations}
${authoredHandlerInvocation}
const invokeAdmittedHandler = (input, context) => processorInvocationScope.run(
  context.admission,
  () => invokeHandler(input, context),
);
const processorName = ${JSON.stringify(processor.name)};
const processorStreamName = ${JSON.stringify(`${stream.name}.${stream.version}`)};
const processorLeaseTtlMs = 30_000;
const processorLockContentionReadyCeilingMs = 300_000;
const processorRetryReadyCeilingMs = (() => { const retry = ${JSON.stringify(processor.retry)}; const timeoutMs = ${processor.budgets.timeoutMs}; let budgetMs = retry.maxAttempts * timeoutMs; for (let attempt = 1; attempt < retry.maxAttempts; attempt += 1) { budgetMs += Math.min(retry.maxDelayMs, retry.initialDelayMs * (retry.factor ** (attempt - 1))); } return Math.min(3_600_000, Math.max(300_000, budgetMs + 60_000)); })();
const processorLeaseOwner = (process.env.HOSTNAME?.trim() || 'local') + ':' + process.pid + ':' + processorName + ':' + randomUUID().slice(0, 8);
let ready = false; let stopping = false; let lastError; let checkpoint = 0; let processed = 0; let deadLettered = 0; let lastSuccessfulCycleAt = 0;
let lastLockTimeoutAt = 0; let lockTimeoutSince = 0; let lastLockTimeoutLoggedAt = 0;
let retryingSince = 0; let lastRetryAt = 0; let leaseHealthy = true; let lastLeaseHeartbeatAt = 0;
let role = 'starting'; let phase = 'starting'; let phaseSince = Date.now(); let waitingOn = { reason: 'starting', processor: processorName, stream: processorStreamName, since: phaseSince }; let activeLease; let observedHolder;
function setPhase(nextPhase, nextWaitingOn) { const now = Date.now(); if (phase !== nextPhase) { phase = nextPhase; phaseSince = now; } if (nextPhase === 'retrying') { if (retryingSince === 0) retryingSince = now; lastRetryAt = now; } else if (nextPhase === 'idle' || nextPhase === 'standby' || nextPhase === 'advancing' || nextPhase === 'backoff') { retryingSince = 0; lastRetryAt = 0; } if (nextWaitingOn === undefined) { waitingOn = undefined; } else if (nextWaitingOn) { const same = waitingOn && waitingOn.reason === nextWaitingOn.reason && waitingOn.holder === nextWaitingOn.holder; waitingOn = { ...nextWaitingOn, since: same ? waitingOn.since : now }; } }
function isPostgresLockTimeoutError(error, message) { const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined; return code === '55P03' || /lock timeout/iu.test(message); }
function classifyCycleErrorWaitingOn(error, message) { const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined; if (isPostgresLockTimeoutError(error, message)) return { reason: 'postgres-lock-timeout', processor: processorName, stream: processorStreamName, detail: message }; if (code === 'ARCHIMANCY_STREAM_PROCESSOR_PAUSED') return { reason: 'processor-paused', processor: processorName, stream: processorStreamName, detail: message }; if (code === 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST') return { reason: 'processor-lease-lost', processor: processorName, stream: processorStreamName, detail: message }; return { reason: 'cycle-error', processor: processorName, stream: processorStreamName, detail: message }; }
const loopController = new AbortController();
const streamPoller = createAdaptiveIdlePoller({ minMs: ${exhaustedWaitMs}, maxMs: Math.max(10_000, ${exhaustedWaitMs}) });
let streamNotify;
let loopTask;
const health = serveApplicationStreamProcessorHealth({ stop: shutdown, status: () => { const now = Date.now(); const fresh = lastSuccessfulCycleAt > 0 && now - lastSuccessfulCycleAt < 60_000; const lockContentionActive = lockTimeoutSince > 0 && now - lastLockTimeoutAt < 60_000 && now - lockTimeoutSince < processorLockContentionReadyCeilingMs; const leaseHeartbeatOk = !activeLease || (leaseHealthy && (lastLeaseHeartbeatAt === 0 || now - lastLeaseHeartbeatAt < Math.max(60_000, processorLeaseTtlMs * 2))); const handlerRetryActive = phase === 'retrying' && retryingSince > 0 && leaseHeartbeatOk && now - retryingSince < processorRetryReadyCeilingMs; const processingSlowActive = ready && phase === 'processing' && leaseHeartbeatOk && lastSuccessfulCycleAt > 0 && now - lastSuccessfulCycleAt < processorRetryReadyCeilingMs; const isReady = !stopping && ((ready && fresh) || lockContentionActive || handlerRetryActive || processingSlowActive); const degraded = isReady && (lockContentionActive || handlerRetryActive || (processingSlowActive && !fresh)); const currentWaitingOn = (!isReady || degraded) ? (waitingOn ? { ...waitingOn, waitingMs: Math.max(0, now - waitingOn.since) } : { reason: lastSuccessfulCycleAt > 0 && !fresh ? 'cycle-stale' : phase, processor: processorName, stream: processorStreamName, waitingMs: Math.max(0, now - phaseSince) }) : undefined; return { ready: isReady, body: { ready: isReady, ...(degraded ? { degraded: true } : {}), stopping, role, phase, phaseElapsedMs: Math.max(0, now - phaseSince), ...(currentWaitingOn ? { waitingOn: currentWaitingOn } : {}), ...(activeLease ? { lease: activeLease } : {}), ...(role === 'standby' && observedHolder ? { standbyFor: { holder: observedHolder.holder, fence: observedHolder.fence, expiresAt: observedHolder.lastExpiresAt } } : {}), checkpoint, processed, deadLettered, lastError, lastSuccessfulCycleAt } }; } });
setPhase('subscribing-wakeup', { reason: 'notify-wakeup-subscribe', processor: processorName, stream: processorStreamName });
streamNotify = await subscribePostgresNotifyWakeup(processorAuthoritySql, ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL, () => streamPoller.wake(), { key: databaseUrl });
let lastRetentionAt = 0;
async function loop() { while (!stopping) { try { const result = await ${runtimeFunction}({ processor: processorName, streamName: processorStreamName, source, store, handle: invokeAdmittedHandler, admit: processorAdmission, lease: { owner: processorLeaseOwner, ttlMs: processorLeaseTtlMs, ...(activeLease ? { fence: activeLease.fence } : {}) }, onPhase: (update) => setPhase(update.phase, update.waitingOn), onLeaseHeartbeat: (heartbeat) => { leaseHealthy = heartbeat.ok; if (heartbeat.ok) { lastLeaseHeartbeatAt = Date.now(); activeLease = { owner: heartbeat.owner, fence: heartbeat.fence, expiresAt: heartbeat.expiresAt }; } }, ${signalRuntime.runtimeOption}${runtimeOptions}, retry: ${JSON.stringify(processor.retry)}, failure: ${JSON.stringify(processor.failure)}, timeoutMs: ${processor.budgets.timeoutMs}, maxInputBytes: ${processor.budgets.maxInputBytes} }); checkpoint = result.checkpoint; processed += result.processed; deadLettered += result.deadLettered; const now = Date.now(); if (result.deadLettered > 0) { void processorOperationAuthority.observe({ id: 'eventConsumer:' + processorName, domain: 'eventConsumer', subject: processorName, authority: 'delivery', state: 'degraded', reason: 'stream-processor-dead-lettered', source: 'stream-processor-runtime', evidence: { processor: processorName, stream: processorStreamName, checkpoint, processed, deadLettered }, observedAt: new Date(now).toISOString() }).catch(() => undefined); } if (result.leaseAcquired === false) { activeLease = undefined; leaseHealthy = true; lastLeaseHeartbeatAt = 0; const holder = result.leaseHolder ?? 'unknown'; const fence = result.leaseFence ?? 0; const expiresAt = result.leaseExpiresAt ?? new Date(0).toISOString(); if (!observedHolder || observedHolder.holder !== holder || observedHolder.fence !== fence) { observedHolder = { holder, fence, firstExpiresAt: expiresAt, lastExpiresAt: expiresAt, observedSince: now }; } else { observedHolder = { ...observedHolder, lastExpiresAt: expiresAt }; } const holderRenewing = Date.parse(observedHolder.lastExpiresAt) > Date.parse(observedHolder.firstExpiresAt); if (holderRenewing) { role = 'standby'; lastError = undefined; lastLockTimeoutAt = 0; lockTimeoutSince = 0; lastLockTimeoutLoggedAt = 0; retryingSince = 0; lastRetryAt = 0; ready = true; lastSuccessfulCycleAt = now; setPhase('standby', undefined); await abortableSleep(Math.min(2_000, Math.max(250, Math.floor(processorLeaseTtlMs / 6))), loopController.signal); } else { role = 'acquiring'; ready = false; setPhase('waiting-for-lease', { reason: 'processor-lease', processor: processorName, stream: processorStreamName, holder, fence, expiresAt }); await abortableSleep(Math.min(1_000, Math.max(150, Math.floor(processorLeaseTtlMs / 10))), loopController.signal); } continue; } observedHolder = undefined; if (result.leaseAcquired === true && result.leaseOwner !== undefined && result.leaseFence !== undefined) { activeLease = { owner: result.leaseOwner, fence: result.leaseFence, expiresAt: result.leaseExpiresAt ?? new Date(now + processorLeaseTtlMs).toISOString() }; leaseHealthy = true; lastLeaseHeartbeatAt = now; } role = 'leader'; if (now - lastRetentionAt >= 60_000) { setPhase('retention', undefined); await enforcePostgresApplicationStreamRetention({ stream, sql: processorAuthoritySql, batchSize: 1000 }); lastRetentionAt = now; } lastError = undefined; lastLockTimeoutAt = 0; lockTimeoutSince = 0; lastLockTimeoutLoggedAt = 0; retryingSince = 0; lastRetryAt = 0; ready = true; lastSuccessfulCycleAt = now; setPhase('idle', undefined); if (result.exhausted && result.processed === 0) { const idleDelay = Math.min(streamPoller.recordIdle(), Math.max(200, Math.floor(processorLeaseTtlMs / 3))); await streamPoller.wait(idleDelay, loopController.signal); } else { streamPoller.recordActive(); await streamPoller.wait(10, loopController.signal); } } catch (error) { const message = error instanceof Error ? error.message : String(error); const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined; const now = Date.now(); if (code === 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST') activeLease = undefined; lastError = message; retryingSince = 0; lastRetryAt = 0; if (isPostgresLockTimeoutError(error, message)) { if (lockTimeoutSince === 0) lockTimeoutSince = now; lastLockTimeoutAt = now; setPhase('backoff', classifyCycleErrorWaitingOn(error, message)); if (!stopping && (lastLockTimeoutLoggedAt === 0 || now - lastLockTimeoutLoggedAt >= 30_000)) { lastLockTimeoutLoggedAt = now; console.warn(JSON.stringify({ event: 'archimancy-stream-processor-lock-contention', processor: processorName, stream: processorStreamName, waitingMs: Math.max(0, now - lockTimeoutSince), detail: message })); } await abortableSleep(1000, loopController.signal); } else { lastLockTimeoutAt = 0; lockTimeoutSince = 0; lastLockTimeoutLoggedAt = 0; ready = false; setPhase('backoff', classifyCycleErrorWaitingOn(error, message)); await source.close().catch(() => undefined); if (!stopping) { source = createSource(); console.error(error); } await abortableSleep(code === 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST' ? 250 : 5000, loopController.signal); } } } }
${generatedAbortableSleepSource}
loopTask = loop();
${generatedShutdownSource(`loopController.abort(); await streamNotify?.close(); await health.close(); await loopTask; if (activeLease) await store.releaseLease?.(processorName, processorStreamName, activeLease.owner, activeLease.fence).catch(() => undefined); ${privateProvider ? 'for (const watch of privateProviderFileWatches.values()) clearInterval(watch); ' : ''}await Promise.all([source.close(), store.close(), processorAuthoritySql.end({ timeout: 5 })${queries.length > 0 ? ', processorQuerySql.end({ timeout: 5 })' : ''}${signalRuntime.shutdown}${privateProvider ? ', ...providerPrivateSqlClients.map(client => client.end({ timeout: 5 }))' : ''}${observability ? ', closeApplicationTelemetryRuntime()' : ''}]);`, { registerSignals: false })}
await loopTask;
`);
}

function generatedCatalogBinding(
  stream: ApplicationStreamNode,
  predicateVariable?: string,
  authorizationVariable?: (
    source: NonNullable<ApplicationStreamNode['catalog']>['sources'][number],
  ) => string,
): string {
  if (!stream.catalog) return '';
  const sources = stream.catalog.sources.map((source) => {
    const authorize = authorizationVariable?.(source);
    return `{ id: ${JSON.stringify(source.contract.id)}, name: ${JSON.stringify(source.contract.name)}, version: ${JSON.stringify(source.contract.version)}, producer: ${JSON.stringify(source.producer)}, payload: schema(${JSON.stringify(stream.payload.jsonSchema)})${authorize ? `, authorize: async (principal, action) => ${authorize}({ principal, action })` : ''} }`;
  })
    .join(', ');
  return `, catalog: Object.freeze({ revision: ${JSON.stringify(stream.catalog.revision)}, sources: Object.freeze([${sources}])${predicateVariable ? `, predicate: ${predicateVariable}` : ''} })`;
}

function uniqueCatalogSourceStreams(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  subscriptions: readonly GatewayStreamSubscriptionContract[],
): readonly ApplicationStreamNode[] {
  const sources = new Map<string, ApplicationStreamNode>();
  for (const { stream } of subscriptions) {
    for (const source of stream.catalog?.sources ?? []) {
      const physical = requiredNode(
        nodes,
        source.stream.nodeId,
        'stream',
        stream.id,
      );
      sources.set(physical.id, physical);
    }
  }
  return [...sources.values()].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The delete commands a processor's model handles run (a model reached through a captured record), with those
 * its operation bindings do not already emit: the extra ones go in their own nested operation list.
 */
function streamProcessorDeletes(graph: ApplicationGraph, processor: ApplicationStreamProcessorNode, operations: readonly StreamProcessorOperationContract[]) {
  const all = functionNativeDeleteRegistrations(graph, () => compileApplicationOperationCatalog(graph), `Stream processor ${processor.id}`, processor.functionNativeTransaction);
  return { all, extra: all.filter(registration => !operations.some(operation => operation.handler.id === registration.handler.id)) };
}

function generatedFunctionNativeStreamTransaction(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operations: readonly StreamProcessorOperationContract[],
  serviceIdentity: ApplicationIdentityReference | undefined,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
  privateProviderEffects: WorkflowPrivateProviderEffectsContract | undefined,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const transaction = processor.functionNativeTransaction;
  if (!transaction && operations.length === 0) {
    const hasPortableBindings =
      (processor.callableBindings?.length ?? 0) > 0
      || (processor.applicationScheduleBindings?.length ?? 0) > 0
      || (processor.providerBindings ?? []).some(
        (binding) => binding.placement === 'objectStore',
      )
      || privateProviderEffects !== undefined
      || streamProcessorProviderRuntimeOperations(processor).length > 0;
    if (!hasPortableBindings) {
      return 'const functionNativeBindings = Object.freeze({});';
    }
    return `const functionNativeLeafBindings = Object.freeze(${streamProcessorCallbackBindingsSource(graph, processor, operations, executionTarget, requiredNativeEnvironment, privateProviderEffects)});
${streamProcessorCallableBindingsSource(processor)}`;
  }
  const nodes = graphNodes(graph);
  const executableOperations = uniqueStreamProcessorRuntimeOperations(
    processor,
    operations,
  );
  const deletes = streamProcessorDeletes(graph, processor, executableOperations);
  const primary = transaction
    ? requiredNode(
        nodes,
        transaction.primaryModel.nodeId,
        'model',
        processor.id,
      )
    : operations[0]?.model;
  if (!primary) {
    throw new Error(
      `Function-native stream processor ${processor.id} has no transaction authority model.`,
    );
  }
  if (!primary.runtime) {
    throw new Error(
      `Function-native stream processor ${processor.id} primary model ${primary.id} has no PostgreSQL runtime contract.`,
    );
  }
  const models = [...new Map([
    ...(transaction?.models ?? []).map((reference) => {
      const model = requiredNode(nodes, reference.nodeId, 'model', processor.id);
      if (!model.runtime) {
        throw new Error(
          `Function-native stream processor ${processor.id} participant ${model.id} has no PostgreSQL runtime contract.`,
        );
      }
      return [model.runtime.name, model.runtime] as const;
    }),
    ...operations.map(({ model }) => [model.runtime.name, model.runtime] as const),
  ]).values()];
  const outbox = (transaction?.outbox ?? []).map((reference) => {
    const event = requiredNode(nodes, reference.nodeId, 'event', processor.id);
    return {
      kind: 'archimancyEvent',
      id: event.name,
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
  return `
const functionNativePrimaryModel = Object.freeze(${emitJson(primary.runtime)});
const functionNativeModels = Object.freeze(${emitJson(models)});
const functionNativeOutbox = Object.freeze(${emitJson(outbox)});
${streamProcessorNestedOperationsSource(graph, processor, executableOperations, 'functionNativeOperations', emitJson)}
${deletes.extra.length > 0 ? streamProcessorNestedOperationsSource(graph, { database: functionNativeDeleteDatabase(deletes.extra) }, deletes.extra, 'streamNativeDeleteOperations', emitJson) : ''}
const functionNativeCommands = Object.freeze(${emitJson(executableOperations.map(({ command }) => ({
    kind: 'archimancyCommand',
    id: `${command.contract.name}.${command.contract.version}`,
    name: command.contract.name,
    version: command.contract.version,
    input: {
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', uri: `generated:${command.id}.input` },
      schema: command.contract.input.jsonSchema,
    },
    output: {
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', uri: `generated:${command.id}.output` },
      schema: command.contract.output.jsonSchema,
    },
    errors: Object.fromEntries(command.contract.errors.map((error) => [
      error.name,
      {
        kind: 'jsonSchema',
        ref: { kind: 'jsonSchema', uri: `generated:${command.id}.errors.${error.name}` },
        schema: error.schema.jsonSchema,
      },
    ])),
  })))});

function functionNativeModelHandle(name) { return createApplicationNativeModelHandle(name); }
const functionNativeLeafBindings = Object.freeze(${streamProcessorCallbackBindingsSource(graph, processor, operations, executionTarget, requiredNativeEnvironment, privateProviderEffects)});
${streamProcessorCallableBindingsSource(processor)}
function functionNativeDelivery(input, context) {
  const sourceId = context.event?.id ?? context.batch?.id;
  if (!sourceId) throw new Error('Function-native transaction requires a durable source event or frozen batch identity.');
  const principal = processorExecutionPrincipal(context);
  return {
    id: sourceId,
    idempotencyKey: context.idempotencyKey,
    input: applicationStreamSubmittedInput(context),
    correlationId: sourceId,
    causationId: sourceId,
    recordedAt: context.event?.recordedAt ?? context.batch?.recordedAt,
    ...(context.event?.contextDigest ? {
      context: {
        values: { ...context.trustedContext, ...(principal ? applicationCommandPrincipalValues(principal) : {}) },
        digest: context.event.contextDigest,
        ...(context.event.changeScopes ? { changeScopes: context.event.changeScopes } : {}),
      },
    } : {}),
  };
}

function functionNativeRuntime(input, context) {
  const delivery = functionNativeDelivery(input, context);
  const activeTransaction = currentFunctionNativePostgresTransaction();
  return functionNativePostgresModelTransactionRuntime(() => ({
    bindingId: ${JSON.stringify(processor.id)},
    model: functionNativePrimaryModel,
    models: functionNativeModels,
    outbox: functionNativeOutbox,
    lifecycleEvents: ${JSON.stringify(nativeEditLifecycleEvents(nodes, primary, graph.edges))},
    writeModels: ${JSON.stringify(transaction ? nativeWriteModels(nodes, transaction, graph.edges) : {})},
    commands: functionNativeCommands,
    atomicOperations: functionNativeOperations,
    ${deletes.all.length > 0 ? `deleteOperations: ${functionNativeDeleteOperationsSource(deletes.all, [{ variable: 'functionNativeOperations', list: executableOperations }, { variable: 'streamNativeDeleteOperations', list: deletes.extra }])},` : ''}
    databaseUrl,
    ...(activeTransaction ? { transaction: activeTransaction } : {}),
    delivery,
  }));
}
const invokeWithModelReads = async (input, context) => {
  const delivery = functionNativeDelivery(input, context);
  const activeTransaction = currentFunctionNativePostgresTransaction();
  const clients = await applicationPostgresModelReadClients(
    activeTransaction ?? databaseUrl,
    functionNativeModels,
    delivery.context,
  );
  return withApplicationNativeModelReadClients(
    clients,
    () => invokeAuthoredHandler(input, context),
  );
};
const invokeHandler = (input, context) =>
  ${operations.length > 0
    ? `executeFunctionNativePostgresTransaction({ bindingId: ${JSON.stringify(processor.id)}, databaseUrl, connectionModel: functionNativePrimaryModel, operations: functionNativeOperations, outbox: functionNativeOutbox, delivery: functionNativeDelivery(input, context), retry: ${JSON.stringify(processor.retry)} }, () => ${transaction?.mode === 'write'
      ? `withApplicationNativeModelTransactionRuntime(functionNativeRuntime(input, context), () => invokeWithModelReads(input, context))`
      : 'invokeWithModelReads(input, context)'})`
    : transaction?.mode === 'read' ? 'invokeWithModelReads(input, context)' : `withApplicationNativeModelTransactionRuntime(
    functionNativeRuntime(input, context),
    () => invokeWithModelReads(input, context),
  )`};`;
}

function streamProcessorCallableBindingsSource(
  processor: ApplicationStreamProcessorNode,
): string {
  const callables = processor.callableBindings ?? [];
  if (callables.length === 0) {
    return 'const functionNativeBindings = functionNativeLeafBindings;';
  }
  const declarations = callables.map((binding) => {
    const segments = binding.identifier.split('.');
    if (
      segments.length === 0
      || segments.some(
        (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment),
      )
    ) {
      throw new Error(
        `Stream processor ${processor.id} callable binding ${binding.identifier} must be a serializable property path.`,
      );
    }
    const factory = binding.runtime === 'notifications.request.v1'
      ? 'createApplicationNotificationRequestCallable'
      : binding.runtime === 'notifications.status.v1'
        ? 'createApplicationNotificationStatusCallable'
        : undefined;
    if (!factory) {
      throw new Error(
        `Stream processor ${processor.id} callable binding ${binding.identifier} uses unsupported runtime ${String(binding.runtime)}.`,
      );
    }
    return `hydrateApplicationCallable(functionNativeBindingsMutable, ${JSON.stringify(segments)}, ${factory}(functionNativeLeafBindings));`;
  }).join('\n');
  return `const functionNativeBindingsMutable = { ...functionNativeLeafBindings };
function hydrateApplicationCallable(root, path, callable) {
  if (typeof callable !== 'function') throw new Error('Portable callable factory did not return a function.');
  let target = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index];
    const existing = target[segment];
    if (existing !== undefined && (typeof existing !== 'object' || existing === null || Array.isArray(existing))) {
      throw new Error('Portable callable binding collides with runtime handle ' + path.slice(0, index + 1).join('.'));
    }
    target[segment] = { ...(existing ?? {}) };
    target = target[segment];
  }
  const leaf = path[path.length - 1];
  if (Object.hasOwn(target, leaf)) throw new Error('Portable callable binding collides with runtime handle ' + path.join('.'));
  target[leaf] = callable;
}
${declarations}
const functionNativeBindings = Object.freeze(functionNativeBindingsMutable);`;
}

function uniqueStreamProcessorRuntimeOperations(
  processor: ApplicationStreamProcessorNode,
  operations: readonly StreamProcessorOperationContract[],
): readonly StreamProcessorOperationContract[] {
  const unique = new Map<string, StreamProcessorOperationContract>();
  for (const operation of operations) {
    const runtimeId = operation.runtimeOperationId ?? operation.operationId;
    const existing = unique.get(runtimeId);
    if (!existing) {
      unique.set(runtimeId, operation);
      continue;
    }
    if (
      existing.handler.id !== operation.handler.id
      || existing.command.id !== operation.command.id
      || existing.model.id !== operation.model.id
    ) {
      throw new Error(
        `Stream processor ${processor.id} resolves runtime operation ${runtimeId} to both ${existing.handler.id} and ${operation.handler.id}.`,
      );
    }
  }
  return [...unique.values()];
}


function streamProcessorCallbackBindingsSource(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operations: readonly StreamProcessorOperationContract[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
  privateProviderEffects: WorkflowPrivateProviderEffectsContract | undefined,
): string {
  interface StreamCallbackRootBinding {
      readonly models: Map<
        string,
        { readonly id: string; readonly name: string; readonly value: string }
      >;
      readonly events: Map<
        string,
        { readonly id: string; readonly value: string }
      >;
      readonly operations: Map<string, StreamProcessorOperationContract>;
      readonly providerRootOperation?: string;
      readonly providerOperations: Map<string, string>;
      readonly objectStoreRoot?: string;
      readonly objectStores: Map<string, string>;
      readonly scheduleRoot?: string;
      readonly schedules: Map<string, string>;
  }
  const emptyRootBinding = (): StreamCallbackRootBinding => ({
    models: new Map(),
    events: new Map(),
    operations: new Map<string, StreamProcessorOperationContract>(),
    providerOperations: new Map<string, string>(),
    objectStores: new Map<string, string>(),
    schedules: new Map<string, string>(),
  });
  const roots = new Map<string, StreamCallbackRootBinding>();
  if (processor.functionNativeTransaction) {
    const nodes = graphNodes(graph);
    const transaction = processor.functionNativeTransaction;
    const lowered = lowerFunctionNativeTransactionBindings({
      owner: `Function-native stream processor ${processor.id}`,
      modelBindings: transaction.modelBindings.map((binding) => ({
        identifier: binding.identifier,
        model: requiredNode(nodes, binding.model.nodeId, 'model', processor.id),
      })),
      eventBindings: (transaction.eventBindings ?? []).map((binding) => ({
        identifier: binding.identifier,
        event: requiredNode(nodes, binding.event.nodeId, 'event', processor.id),
      })),
      operationAliases: new Set(operations.map((operation) => operation.identifier)),
      modelExpression: (model, method) =>
        `functionNativeModelHandle(${JSON.stringify(model.name)})[${JSON.stringify(method)}]`,
      eventExpression: (event) =>
        `createApplicationFunctionNativeEventHandle(${JSON.stringify(`${event.contract.name}.${event.contract.version}`)}, { payload: schema(${JSON.stringify(event.contract.payload.jsonSchema)}) }).emit`,
    });
    for (const entry of lowered) {
      const segments = entry.identifier.split('.');
      const root = segments[0]!;
      const path = segments.slice(1).join('.');
      const existing = roots.get(root) ?? emptyRootBinding();
      if (entry.kind === 'model') {
        existing.models.set(path, {
          id: entry.targetId,
          name: entry.modelName ?? '',
          value: entry.expression,
        });
      } else {
        existing.events.set(path, {
          id: entry.targetId,
          value: entry.expression,
        });
      }
      roots.set(root, existing);
    }
  }
  for (const operation of operations) {
    const segments = operation.identifier.split('.');
    const root = functionNativeCallbackBindingRoot(
      operation.identifier,
      processor.id,
    );
    if (
      segments.length < 2
      || segments.some(
        (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment),
      )
    ) {
      throw new Error(
        `Stream processor ${processor.id} operation binding ${operation.identifier} must identify a promoted-model method through a serializable property path.`,
      );
    }
    const existing = roots.get(root) ?? emptyRootBinding();
    const operationPath = segments.slice(1).join('.');
    if (
      existing.models.has(operationPath)
      || existing.events.has(operationPath)
    ) {
      throw new Error(
        `Stream processor ${processor.id} callback path ${operation.identifier} cannot hydrate as both a model/event method and an operation.`,
      );
    }
    const previous = existing.operations.get(operationPath);
    if (previous && previous.operationId !== operation.operationId) {
      throw new Error(
        `Stream processor ${processor.id} operation binding ${operation.identifier} is ambiguous.`,
      );
    }
    existing.operations.set(operationPath, operation);
    roots.set(root, existing);
  }
  const providerOperations = streamProcessorProviderRuntimeOperations(processor)
    .map(({ binding, variable }) => ({ binding, callable: variable }));
  for (const binding of processor.providerBindings ?? []) {
    if (!binding.privateRuntime || !binding.operation) continue;
    const callable = privateProviderBindingSource({ ...(privateProviderEffects ? { privateProviderEffects } : {}) }, binding);
    if (!callable) throw new Error(`Stream processor ${processor.id} has no selected private callable for ${binding.identifier}.`);
    providerOperations.push({ binding, callable });
  }
  for (const { binding: providerBinding, callable } of providerOperations) {
    const operationValue = generatedApplicationProviderOperationValue(providerBinding, callable);
    const segments = providerBinding.identifier.split('.');
    if (segments.some(
      (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment),
    )) {
      throw new Error(
        `Stream processor ${processor.id} provider binding ${providerBinding.identifier} must identify a callable operation through a serializable property path.`,
      );
    }
    const provider = graph.nodes.find(
      (node): node is ApplicationProviderNode =>
        node.kind === 'provider' && node.id === providerBinding.provider.nodeId,
    );
    if (!provider || provider.interface !== providerBinding.provider.interface) {
      throw new Error(
        `Stream processor ${processor.id} provider binding ${providerBinding.identifier} references missing provider ${providerBinding.provider.nodeId}.`,
      );
    }
    if (providerBinding.operation?.member.length === 0) {
      throw new Error(
        `Stream processor ${processor.id} provider binding ${providerBinding.identifier} has no stable provider member.`,
      );
    }
    const root = functionNativeCallbackBindingRoot(
      providerBinding.identifier,
      processor.id,
    );
    const existing = roots.get(root) ?? emptyRootBinding();
    const operationPath = segments.slice(1).join('.');
    if (segments.length === 1) {
      if (
        existing.models.size > 0
        || existing.events.size > 0
        || existing.operations.size > 0
        || existing.providerOperations.size > 0
        || (existing.providerRootOperation
          && existing.providerRootOperation !== operationValue)
      ) {
        throw new Error(
          `Stream processor ${processor.id} callback root ${root} is ambiguous between an extracted provider operation and another runtime binding.`,
        );
      }
      roots.set(root, {
        ...existing,
        providerRootOperation: operationValue,
      });
      continue;
    }
    if (
      existing.providerRootOperation
      || existing.models.has(operationPath)
      || existing.events.has(operationPath)
      || existing.operations.has(operationPath)
    ) {
      throw new Error(
        `Stream processor ${processor.id} callback root ${root}.${operationPath} is ambiguous between provider and application runtime bindings.`,
      );
    }
    const previous = existing.providerOperations.get(operationPath);
    if (previous && previous !== operationValue) {
      throw new Error(
        `Stream processor ${processor.id} provider binding ${providerBinding.identifier} is ambiguous.`,
      );
    }
    existing.providerOperations.set(operationPath, operationValue);
    roots.set(root, existing);
  }
  for (const providerBinding of processor.providerBindings ?? []) {
    if (providerBinding.placement !== 'objectStore') continue;
    const segments = providerBinding.identifier.split('.');
    if (segments.length === 0 || segments.some(
      (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment),
    )) {
      throw new Error(
        `Stream processor ${processor.id} object-store binding ${providerBinding.identifier} must use a serializable property path.`,
      );
    }
    if (!providerBinding.objectStore) {
      throw new Error(
        `Stream processor ${processor.id} object-store binding ${providerBinding.identifier} does not identify its logical object store. Recompile the authored application graph.`,
      );
    }
    const objectStore = graph.nodes.find(
      (node): node is ApplicationObjectStoreNode =>
        node.kind === 'objectStore' && node.id === providerBinding.objectStore?.nodeId,
    );
    if (!objectStore || objectStore.provider.nodeId !== providerBinding.provider.nodeId) {
      throw new Error(
        `Stream processor ${processor.id} object-store binding ${providerBinding.identifier} references missing or mismatched store ${providerBinding.objectStore.nodeId}.`,
      );
    }
    const value = `createApplicationObjectStoreRuntimeHandle(${JSON.stringify({
      name: objectStore.name,
      objectMode: objectStore.objectMode,
      maxObjectBytes: objectStore.maxObjectBytes,
      contentTypes: objectStore.contentTypes,
      browserAccess: objectStore.browserAccess,
      deletion: objectStore.deletion,
      ...(objectStore.compression ? { compression: objectStore.compression } : {}),
      ...(objectStore.retention ? { retention: objectStore.retention } : {}),
    })})`;
    const root = functionNativeCallbackBindingRoot(
      providerBinding.identifier,
      processor.id,
    );
    const existing = roots.get(root) ?? emptyRootBinding();
    const path = segments.slice(1).join('.');
    if (segments.length === 1) {
      if (
        existing.models.size > 0
        || existing.events.size > 0
        || existing.operations.size > 0
        || existing.providerOperations.size > 0
        || existing.objectStores.size > 0
        || existing.providerRootOperation
        || existing.scheduleRoot
        || (existing.objectStoreRoot && existing.objectStoreRoot !== value)
      ) {
        throw new Error(
          `Stream processor ${processor.id} callback root ${root} is ambiguous between an object-store handle and another runtime binding.`,
        );
      }
      roots.set(root, { ...existing, objectStoreRoot: value });
      continue;
    }
    if (
      existing.objectStoreRoot
      || existing.providerRootOperation
      || existing.scheduleRoot
      || existing.models.has(path)
      || existing.events.has(path)
      || existing.operations.has(path)
      || existing.providerOperations.has(path)
      || existing.schedules.has(path)
    ) {
      throw new Error(
        `Stream processor ${processor.id} callback path ${providerBinding.identifier} is ambiguous between an object-store handle and another runtime binding.`,
      );
    }
    const previous = existing.objectStores.get(path);
    if (previous && previous !== value) {
      throw new Error(
        `Stream processor ${processor.id} object-store binding ${providerBinding.identifier} is ambiguous.`,
      );
    }
    existing.objectStores.set(path, value);
    roots.set(root, existing);
  }
  for (const binding of processor.applicationScheduleBindings ?? []) {
    const segments = binding.identifier.split('.');
    if (segments.length === 0 || segments.some((segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment))) {
      throw new Error(`Stream processor ${processor.id} schedule binding ${binding.identifier} must use a serializable property path.`);
    }
    const schedule = graph.nodes.find(
      (node) => node.kind === 'schedule' && node.id === binding.schedule.nodeId,
    );
    if (schedule?.kind !== 'schedule' || schedule.scheduler.nodeId !== binding.scheduler.nodeId) {
      throw new Error(`Stream processor ${processor.id} schedule binding ${binding.identifier} references a missing or mismatched schedule definition.`);
    }
    const endpoint = executionTarget === 'local'
      ? `new URL('/__archimancy/v1/internal/schedules/manage', ${requiredNativeEnvironment.read(applicationRuntimeEndpointEnvironmentName(applicationScheduleControlIdentity(graph.metadata.name).nodeId))}).toString()`
      : "requiredEnv('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT')";
    const value = `createRemoteApplicationScheduleHandle({ definition: ${JSON.stringify(applicationScheduleRuntimeDefinition(schedule))}, graphNode: ${JSON.stringify(applicationScheduleRuntimeGraphNode(schedule))}, schedulerNodeId: ${JSON.stringify(binding.scheduler.nodeId)}, endpoint: ${endpoint}, authorization: ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_INTERNAL_OPERATION_SECRET') : "requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')"} })`;
    const root = functionNativeCallbackBindingRoot(binding.identifier, processor.id);
    const existing = roots.get(root) ?? emptyRootBinding();
    const path = segments.slice(1).join('.');
    if (segments.length === 1) {
      if (existing.models.size > 0 || existing.events.size > 0 || existing.operations.size > 0 || existing.providerOperations.size > 0 || existing.objectStores.size > 0 || existing.providerRootOperation || existing.objectStoreRoot || existing.schedules.size > 0 || (existing.scheduleRoot && existing.scheduleRoot !== value)) {
        throw new Error(`Stream processor ${processor.id} callback root ${root} is ambiguous between a schedule handle and another runtime binding.`);
      }
      roots.set(root, { ...existing, scheduleRoot: value });
      continue;
    }
    if (existing.scheduleRoot || existing.providerRootOperation || existing.objectStoreRoot || existing.models.has(path) || existing.events.has(path) || existing.operations.has(path) || existing.providerOperations.has(path) || existing.objectStores.has(path)) {
      throw new Error(`Stream processor ${processor.id} callback path ${binding.identifier} is ambiguous between a schedule handle and another runtime binding.`);
    }
    const previous = existing.schedules.get(path);
    if (previous && previous !== value) {
      throw new Error(`Stream processor ${processor.id} schedule binding ${binding.identifier} is ambiguous.`);
    }
    existing.schedules.set(path, value);
    roots.set(root, existing);
  }
  return `{ ${[...roots.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([root, binding]) => {
      if (binding.providerRootOperation) {
        return `${JSON.stringify(root)}: ${binding.providerRootOperation}`;
      }
      if (binding.scheduleRoot) {
        return `${JSON.stringify(root)}: ${binding.scheduleRoot}`;
      }
      if (binding.objectStoreRoot) {
        return `${JSON.stringify(root)}: ${binding.objectStoreRoot}`;
      }
      const modelEntries = [...binding.models.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, model]) => ({ path, value: model.value }));
      const eventEntries = [...binding.events.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, event]) => ({ path, value: event.value }));
      const operationEntries = [...binding.operations.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, operation]) => ({
          path,
          value: `createApplicationFunctionNativeOperationHandle({ operation: ${JSON.stringify(operation.operation)}, command: { id: ${JSON.stringify(`${operation.command.contract.name}.${operation.command.contract.version}`)} }, key: (${operation.handler.key.source})${operation.handler.idempotencyKey ? `, idempotencyKey: (${operation.handler.idempotencyKey.source})` : ''} })`,
        }));
      const providerOperationEntries = [...binding.providerOperations.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, value]) => ({ path, value }));
      const scheduleEntries = [...binding.schedules.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, value]) => ({ path, value }));
      const objectStoreEntries = [...binding.objectStores.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, value]) => ({ path, value }));
      const nestedObject = nestedCallbackObjectSource([
        ...modelEntries,
        ...eventEntries,
        ...operationEntries,
        ...providerOperationEntries,
        ...objectStoreEntries,
        ...scheduleEntries,
      ]);
      const properties = [
        ...(modelEntries.length > 0
            || eventEntries.length > 0
            || operationEntries.length > 0
            || providerOperationEntries.length > 0
            || objectStoreEntries.length > 0
            || scheduleEntries.length > 0
          ? [`...(${nestedObject})`]
          : []),
      ];
      return `${JSON.stringify(root)}: Object.freeze({ ${properties.join(', ')} })`;
    })
    .join(', ')} }`;
}

function applicationScheduleRuntimeGraphNode(
  schedule: ApplicationScheduleNode,
): ApplicationScheduleNode {
  const {
    handler: _handler,
    providerBindings: _providerBindings,
    sourceLocation: _sourceLocation,
    ...runtimeIdentity
  } = schedule;
  return runtimeIdentity;
}

/**
 * Converts the compiler's normalized graph schema into the standalone runtime
 * schema source expected by a rehydrated handle. The schedule-control process
 * owns overlap-key execution, so the effect caller deliberately carries no
 * authoring callback or serialized callback descriptor.
 */
function applicationScheduleRuntimeDefinition(
  schedule: ApplicationScheduleNode,
): Readonly<Record<string, unknown>> {
  const { input, overlapBy: _overlapBy, authority, ...definition } = schedule.definition;
  return {
    ...definition,
    // The caller records principal authority in its management receipt; only
    // schedule-control runs the revalidator, so its callback stays there.
    ...(authority ? { authority: { runAs: authority.runAs } } : {}),
    ...(input
      ? {
          input: {
            kind: 'jsonSchema',
            ref: {
              kind: 'jsonSchema',
              uri: `generated:${definition.id}.input`,
            },
            schema: input.jsonSchema,
          },
        }
      : {}),
  };
}

function generatedStreamProcessorExecutionPrincipal(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operationCatalog: ApplicationOperationCatalog,
  serviceIdentity: ApplicationIdentityReference | undefined,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
  destinationScopeAdmission: boolean,
): string {
  const service = serviceIdentity
    ? `serviceIdentity: ${JSON.stringify(serviceIdentity)},`
    : '';
  const actorAudiences = [...new Set(workloadAuthority.flatMap((envelope) => envelope.audiences))];
  const actorWorkloadIdentity = workloadAuthority[0]?.workloadIdentity;
  if (workloadAuthority.some((envelope) => envelope.workloadIdentity.id !== actorWorkloadIdentity?.id)) {
    throw new Error(`Generated stream processor ${processor.id} resolves multiple workload identities.`);
  }
  if (workloadAuthority.length > 0) {
    const manifest = applicationStaticAuthorityManifest(graph);
    const firstEnvelopeServiceIdentity = workloadAuthority.find(
      (envelope) => envelope.serviceIdentity !== undefined,
    )?.serviceIdentity;
    const missingOperationIds = firstEnvelopeServiceIdentity && !serviceIdentity
      ? missingStreamProcessorOperationsForIdentity(
          streamProcessorRequiredOperationIds(graph, processor, operationCatalog),
          manifest,
          firstEnvelopeServiceIdentity.id,
        )
      : undefined;
    assertExecutionWorkloadEnvelopeServiceIdentityConsistency({
      executionKind: 'processor',
      ownerId: processor.id,
      serviceIdentity,
      envelopes: workloadAuthority,
      location: sourceSpanFromGraphLocation(processor.handlerLocation),
      missingOperationIds,
    });
  }
  const workloadIdentity = actorWorkloadIdentity ?? {
    id: `identity:${graph.metadata.name}:workload:${processor.id}`,
    kind: 'workload',
    issuer: `archimancy://${graph.metadata.name}`,
    subject: processor.id,
  };
  const authoredContext = processor.invocation === 'batch'
    ? 'return Object.freeze({ ...context });'
    : `return Object.freeze({ ...context, principal: processorExecutionPrincipal(context)${destinationScopeAdmission ? ', admitDestinationScope: (request, verify) => admitProcessorDestinationScope(context, request, verify)' : ''} });`;
  return `
const processorAdmissionOperationId = ${JSON.stringify(`archimancy://processors/${encodeURIComponent(processor.id)}/operations/deliver`)};
let processorAdmissionObservationState;
let processorAdmissionObservationAt = 0;
async function observeProcessorAdmission(state, admission, error) {
  const observationTime = Date.now();
  if (state === processorAdmissionObservationState && observationTime - processorAdmissionObservationAt < 30_000) return;
  processorAdmissionObservationState = state;
  processorAdmissionObservationAt = observationTime;
  const evidence = createApplicationAdmissionObservationV1({
    state,
    boundary: 'delivery',
    ...(admission ? { admission } : { transport: 'broker' }),
    ...(error ? { rejectionCode: applicationAdmissionRejectionCodeV1(error) } : {}),
  });
  console.info(JSON.stringify({ event: 'archimancy-processor-admission', ...evidence }));
  const observedAt = new Date();
  try {
    await processorOperationAuthority.observe({
      id: ${JSON.stringify(`processor-admission:${processor.id}`)},
      domain: 'eventConsumer',
      subject: processorAdmissionOperationId,
      authority: 'canonical',
      state: state === 'admitted' ? 'ready' : 'failed',
      ...(evidence.rejectionCode ? { reason: evidence.rejectionCode } : {}),
      source: 'archimancy-processor-admission',
      evidence,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observedAt.getTime() + 90_000).toISOString(),
    });
  } catch (observationError) {
    console.error(JSON.stringify({
      event: 'archimancy-processor-admission-observation-failed',
      error: applicationAdmissionRejectionCodeV1(observationError),
    }));
  }
}
async function processorAdmission(request) {
  try {
    const admission = await processorAdmissionUnchecked(request);
    await observeProcessorAdmission('admitted', admission);
    return admission;
  } catch (error) {
    await observeProcessorAdmission('rejected', undefined, error);
    throw error;
  }
}
async function processorAdmissionUnchecked({ envelope, attempt, signal }) {
  if (signal.aborted) throw Object.assign(new Error('Processor delivery was cancelled.'), { code: 'ARCHIMANCY_PROCESSOR_DELIVERY_CANCELLED' });
  const trustedContextDigest = envelope.contextDigest ?? envelope.principal?.trustedContextDigest;
  if (!trustedContextDigest) throw Object.assign(new Error('Processor delivery requires trusted context.'), { code: 'ARCHIMANCY_PROCESSOR_TRUSTED_CONTEXT_REQUIRED' });
  const workloadIdentity = Object.freeze(${JSON.stringify(workloadIdentity)});
  const causal = envelope.principal
    ? applicationCausalPrincipalContext(envelope.principal)
    : Object.freeze({ id: workloadIdentity.id, identity: workloadIdentity, grantIds: Object.freeze([]) });
  const executionId = ${JSON.stringify(processor.id)} + ':' + envelope.id;
  const deadline = new Date(Date.now() + ${processor.budgets.timeoutMs}).toISOString();
  const cancellationRevision = 'active:' + executionId;
  const principal = await processorOperationAuthority.admitExecutionPrincipal({
    executionKind: 'processor',
    executionId,
    attempt,
    workloadIdentity,
    ${service}
    causalPrincipalId: causal.id,
    causalPrincipal: causal.identity,
    causalGrantIds: causal.grantIds,
    envelopes: ${JSON.stringify(workloadAuthority)},
    trustedContextDigest,
    audience: ${JSON.stringify([...new Set([processor.id, ...actorAudiences])])},
    deadline,
    cancellationRevision,
    authenticationMethod: 'archimancy-postgres-stream-delivery/v1',
  });
  if (signal.aborted) throw Object.assign(new Error('Processor delivery was cancelled.'), { code: 'ARCHIMANCY_PROCESSOR_DELIVERY_CANCELLED' });
  const context = validateApplicationAdmissionContextV1WithoutReceipt(
    withApplicationAdmissionExecutionV1(
      createApplicationAdmissionContextV1({
        admission: { principal, trustedContext: envelope.trustedContext ?? {} },
        operation: {
          id: processorAdmissionOperationId,
          transport: 'broker',
        },
        correlationId: envelope.id,
      }),
      {
        causationId: envelope.id,
        deadline,
        cancellation: { revision: cancellationRevision },
        delivery: {
          id: envelope.id,
          source: ${JSON.stringify(`stream:${processor.source.nodeId}`)},
        },
      },
    ),
  );
  return applicationAdmissionInvocationView(context);
}
function processorExecutionPrincipal(context) {
  const principal = context.admission?.principal;
  const sourceId = context.event?.id;
  const executionId = sourceId ? ${JSON.stringify(processor.id)} + ':' + sourceId : undefined;
  if (!principal || principal.kind !== 'execution'
    || principal.executionKind !== 'processor'
    || principal.executionId !== executionId
    || principal.attempt !== context.attempt) {
    throw new Error('archimancy-processor-execution-admission-required');
  }
  return principal;
}
function processorAuthoredContext(context) {
  ${authoredContext}
}`;
}

function generatedStreamProcessorQueries(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  bindings: readonly StreamProcessorQueryContract[],
  functionNative: boolean,
): string {
  if (bindings.length === 0) {
    return 'const processorQueries = () => Object.freeze({});';
  }
  if (processor.invocation === 'batch') {
    throw new Error(
      `Generated batch processor ${processor.id} calls application views, but one frozen batch has no single principal for query authorization. Move the read into a per-event handler or a durable workflow.`,
    );
  }
  const uniqueQueries = [...new Map(
    bindings.map((binding) => [binding.query.id, binding.query] as const),
  ).values()];
  const database = uniqueQueries[0]?.database;
  if (!database) {
    throw new Error(`Generated stream processor ${processor.id} has no relational query database.`);
  }
  const queryContracts = uniqueQueries.map((query) => {
    const id = query.publicId ?? `${query.name}.${query.version}`;
    const invocation = query.handlerInvocation === 'input-context'
      ? `${callbackVariable(query.id, 'run')}(input, Object.assign(relational, { principal }))`
      : `${callbackVariable(query.id, 'run')}({ context: relational, principal, input, database: processorQueryDatabaseBinding })`;
    return `${JSON.stringify(query.id)}: Object.freeze({
      id: ${JSON.stringify(id)},
      input: processorQuerySchema(${JSON.stringify(query.input.jsonSchema)}, ${JSON.stringify(`${id}.input`)}),
      output: processorQuerySchema(${JSON.stringify(query.output.jsonSchema)}, ${JSON.stringify(`${id}.output`)}),
      budgets: ${JSON.stringify(query.budgets)},
      authorize: ${callbackVariable(query.id, 'authorize')},
      run: (input, relational, principal) => withApplicationDatabaseRuntimeResolver((binding) => relational.database(binding), () => ${invocation}),
    })`;
  }).join(',\n');
  const callbackEntries = bindings.map((binding) => ({
    path: binding.identifier,
    value: `(input) => runProcessorQuery(${JSON.stringify(binding.query.id)}, input, context)`,
  }));
  return `
const processorQueryDatabaseBinding = ${databaseBindingSource(database)};
const processorQuerySql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(database.connectionEnvName)})`, 'relational')};
const processorQueryDb = drizzle(processorQuerySql);
const processorQueryContextSecret = requiredEnv('ARCHIMANCY_CONTEXT_SECRET');
function processorQuerySchema(json, name) {
  const normalized = normalizeQuerySchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema: json }, name);
  return value => {
    const result = normalized.validate(value);
    if (!result.ok) throw createApplicationSchemaValidationFailure('archimancy-processor-query-schema-invalid: ' + name + ': ' + result.error.message, result.error);
    return result.value;
  };
}
const processorQueryContracts = Object.freeze({ ${queryContracts} });
async function runProcessorQuery(id, rawInput, context) {
  const contract = processorQueryContracts[id];
  if (!contract) throw new Error('archimancy-processor-query-undeclared: ' + id);
  const input = contract.input(rawInput);
  const principal = processorExecutionPrincipal(context);
  const allowed = await contract.authorize({ principal, context: context.trustedContext, input });
  if (!allowed) throw new Error('archimancy-processor-query-denied: ' + contract.id);
  const activeDatabase = ${functionNative ? 'currentFunctionNativePostgresDatabase()' : 'undefined'};
  const runtimeDatabase = activeDatabase ?? processorQueryDb;
  const relational = createApplicationRelationalContext({
    databases: [{ binding: processorQueryDatabaseBinding, db: runtimeDatabase }],
    admittedContext: {
      values: { ...context.trustedContext, ...applicationCommandPrincipalValues(principal) },
      digestSecret: processorQueryContextSecret,
    },
  });
  let timeout;
  const queryPromise = relational.run(
    processorQueryDatabaseBinding,
    () => contract.run(input, relational, principal),
    { timeoutMs: contract.budgets.timeoutMs },
  );
  void queryPromise.catch(() => undefined);
  try {
    const result = await Promise.race([
      queryPromise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('archimancy-processor-query-timeout: ' + contract.id)), contract.budgets.timeoutMs); }),
    ]);
    const output = contract.output(result);
    if (Array.isArray(output) && output.length > contract.budgets.maxRows) throw new Error('archimancy-processor-query-row-limit: ' + contract.id);
    const bytes = Buffer.byteLength(JSON.stringify(output));
    if (bytes > contract.budgets.maxResultBytes) throw new Error('archimancy-processor-query-result-too-large: ' + contract.id);
    return output;
  } catch (error) {
    const pgCode = error && typeof error === 'object' ? (error.code ?? error.cause?.code) : undefined;
    if (pgCode === '57014') throw new Error('archimancy-processor-query-timeout: ' + contract.id);
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
function mergeProcessorBindings(...sources) {
  const output = {};
  const merge = (target, source, path = []) => {
    for (const [key, value] of Object.entries(source)) {
      const previous = target[key];
      if (previous === undefined) { target[key] = value; continue; }
      if (previous && value && typeof previous === 'object' && typeof value === 'object' && !Array.isArray(previous) && !Array.isArray(value)) {
        merge(previous, value, [...path, key]);
        continue;
      }
      if (previous !== value) throw new Error('Processor runtime binding collision at ' + [...path, key].join('.'));
    }
    return target;
  };
  for (const source of sources) merge(output, source);
  return Object.freeze(output);
}
function processorQueries(context) { return ${nestedCallbackObjectSource(callbackEntries)}; }
`;
}

function generatedStreamProcessorAuthoredHandlerInvocation(
  workflow: boolean,
  functionNativeBindings: boolean,
  transactionalFunctionNative: boolean,
  queries: boolean,
  actors: boolean,
  providerOperations: boolean,
): string {
  const bindings = functionNativeBindings
    ? 'functionNativeBindings'
    : 'Object.freeze({})';
  const wrapProvider = (expression: string) =>
    providerOperations
      ? `withApplicationProviderBindings(${bindings}, () => ${expression})`
      : expression;
  if (!workflow && !queries && !actors) {
    return `const handleAuthoredEvent = createHandleEvent(${bindings});
const invokeAuthoredHandler = (input, context) => ${wrapProvider('handleAuthoredEvent(input, processorAuthoredContext(context))')};
${transactionalFunctionNative ? '' : 'const invokeHandler = invokeAuthoredHandler;'}`;
  }
  if (!workflow) {
    return `const invokeAuthoredHandler = (input, context) => { const authoredContext = processorAuthoredContext(context); return ${wrapProvider(`createHandleEvent(mergeProcessorBindings(${bindings}${queries ? ', processorQueries(authoredContext)' : ''}${actors ? ', processorActors(authoredContext)' : ''}))(input, authoredContext)`)}; };
${transactionalFunctionNative ? '' : 'const invokeHandler = invokeAuthoredHandler;'}`;
  }
  return `const invokeAuthoredHandler = (input, context) => {
  const authoredContext = processorAuthoredContext(context);
  const workflows = processorWorkflows(authoredContext);
  const handleEvent = createHandleEvent(mergeProcessorBindings(${bindings}${queries ? ', processorQueries(authoredContext)' : ''}${actors ? ', processorActors(authoredContext)' : ''}, workflows));
  return directWorkflowScope.run(
    directWorkflowRuntime(authoredContext),
    () => ${wrapProvider('handleEvent(input, { ...authoredContext, schedules: processorSchedules(authoredContext), workflows, tasks: workflows })')},
  );
};
${transactionalFunctionNative ? '' : 'const invokeHandler = invokeAuthoredHandler;'}`;
}

function generatedStreamProcessorActors(
  processor: ApplicationStreamProcessorNode,
  mergeAlreadyDeclared: boolean,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
  observability: boolean,
  endpointEnvironmentName = 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT',
): string {
  const bindings = processor.actorBindings ?? [];
  if (bindings.length === 0) return 'const processorActors = () => Object.freeze({});';
  const entries = bindings.map((binding) => {
    const actorId = binding.actor.nodeId.replace(/^actor\./u, '');
    const operationId = `archimancy://actors/${actorId}/operations/${binding.member}`;
    const authority = workloadAuthority.find((candidate) =>
      candidate.workloadIdentity.subject === processor.id
      && candidate.operationId === operationId);
    if (!authority) throw new Error(`Generated stream processor ${processor.id} actor ${binding.identifier} has no workload-authority envelope for ${operationId}.`);
    const audience = authority.audiences[0];
    if (!audience) throw new Error(`Generated stream processor ${processor.id} actor ${binding.identifier} has no workload-authority audience.`);
    return {
    path: binding.identifier,
    value: `(key, ...args) => {
      const alarm = ${JSON.stringify(binding.memberKind)} === 'alarm';
      const at = alarm ? args[0] : undefined;
      const input = alarm ? args[1] : args[0];
      const options = alarm ? args[2] : args[1];
      const ordinal = actorOrdinal++;
      const principal = processorExecutionPrincipal(context);
      return invokeApplicationActorBinding(
        ${JSON.stringify({
          actor: actorId,
          member: binding.member,
          memberKind: binding.memberKind,
        })},
        key,
        input,
        alarm ? { ...options, scheduledAt: at instanceof Date ? at.toISOString() : at } : options,
        {
          idempotencyKey: context.idempotencyKey + ':actor:' + ordinal + ':' + ${JSON.stringify(binding.member)},
          trustedContext: context.admission?.trustedContext?.values ?? context.trustedContext ?? {},
          correlationId: context.admission?.correlationId ?? context.event?.id ?? context.idempotencyKey,
          ...(context.admission?.causationId ?? context.event?.id ? { causationId: context.admission?.causationId ?? context.event?.id } : {}),
          envelope: {
            principal,
            causalPrincipal: { id: principal.causalPrincipalId ?? principal.id },
            trustedContextDigest: principal.trustedContextDigest,
            transport: 'event',
            audience: ${JSON.stringify(audience)},
            workloadAuthorityId: ${JSON.stringify(authority.id)},
          },
        },
        context.signal,
        ${observability ? 'captureApplicationTelemetryContext()' : 'undefined'},
      );
    }`,
  };
  });
  return `${mergeAlreadyDeclared ? '' : processorBindingMergeSource()}
${generatedApplicationActorInvocationClientSource(endpointEnvironmentName)}
function processorActors(context) {
  let actorOrdinal = 0;
  return ${nestedCallbackObjectSource(entries)};
}`;
}

function processorBindingMergeSource(): string {
  return `function mergeProcessorBindings(...sources) {
  const output = {};
  const merge = (target, source, path = []) => {
    for (const [key, value] of Object.entries(source)) {
      const previous = target[key];
      if (previous === undefined) { target[key] = value; continue; }
      if (previous && value && typeof previous === 'object' && typeof value === 'object' && !Array.isArray(previous) && !Array.isArray(value)) {
        merge(previous, value, [...path, key]);
        continue;
      }
      if (previous !== value) throw new Error('Processor runtime binding collision at ' + [...path, key].join('.'));
    }
    return target;
  };
  for (const source of sources) merge(output, source);
  return Object.freeze(output);
}`;
}

function generatedStreamProcessorSignalRuntime(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  stream: ApplicationStreamNode,
  operationCatalog: ApplicationOperationCatalog,
): {
  readonly declarations: string;
  readonly runtimeOption: string;
  readonly shutdown: string;
} {
  if (!stream.signal) {
    return { declarations: '', runtimeOption: '', shutdown: '' };
  }
  const input = signalInputSchema(
    stream as ApplicationStreamNode & {
      readonly signal: NonNullable<ApplicationStreamNode['signal']>;
    },
  );
  const actionOperations = Object.fromEntries(
    stream.signal.actions.map((action) => {
      const id = `archimancy://signals/${stream.signal?.id}/operations/${action.name}`;
      if (!operationCatalog.operations.some((operation) => operation.id === id)) {
        throw new Error(
          `Signal processor ${processor.id} action ${action.name} has no canonical operation.`,
        );
      }
      return [action.name, id];
    }),
  );
  return {
    declarations: `const signalSql = ${generatedSharedPostgresClient('databaseUrl')};
const signalStore = createPostgresApplicationSignalStore({ sql: signalSql });
const signalDefinition = Object.freeze({
  kind: 'applicationSignalDefinition',
  id: ${JSON.stringify(stream.signal.id)},
  name: ${JSON.stringify(stream.signal.name)},
  version: ${JSON.stringify(stream.signal.version)},
  actionBindings: ${JSON.stringify(stream.signal.actionBindings ?? {})},
  input: schema(${JSON.stringify(input)}),
  actions: Object.freeze(${JSON.stringify(Object.fromEntries(
    stream.signal.actions.map((action) => [
      action.name,
      {
        kind: 'jsonSchema',
        ref: {
          kind: 'jsonSchema',
          uri: `generated:${stream.signal?.id}.actions.${action.name}`,
        },
        schema: action.schema.jsonSchema,
      },
    ]),
  ))}),
});
const signalActionOperations = Object.freeze(${JSON.stringify(actionOperations)});
function signalGrantIds(signal) {
  if (signal.access.mode !== 'grant') return [];
  const subjects = Array.isArray(signal.access.subject)
    ? signal.access.subject
    : [signal.access.subject];
  return subjects.map((subject) =>
    'grant:signal:' + signal.id + ':' + subject.id);
}
async function revokeSignalGrants(signal, transaction) {
  for (const grantId of signalGrantIds(signal)) {
    await processorOperationAuthority.revokeGrant(
      grantId,
      'Signal ' + signal.id + ' reached terminal state.',
      transaction,
    );
  }
}
const decodeSignalIssuance = createApplicationSignalIssuanceDecoder({
  store: signalStore,
  definition: signalDefinition,
  admit: async (issuance, context) => {
    const executionPrincipal = context.admission.principal;
    const durablePrincipal = context.principal;
    if (executionPrincipal.kind !== 'execution'
      || executionPrincipal.executionKind !== 'processor'
      || !durablePrincipal
      || executionPrincipal.causalPrincipalId !== durablePrincipal.id
      || executionPrincipal.causalPrincipal?.id !== durablePrincipal.identity.id) {
      throw new Error('ARCHIMANCY_SIGNAL_EXECUTION_IDENTITY_REQUIRED');
    }
    const actor = {
      id: durablePrincipal.identity.id,
      ...(durablePrincipal.roles ? { roles: durablePrincipal.roles } : {}),
      ...(durablePrincipal.attributes ? { attributes: durablePrincipal.attributes } : {}),
    };
    return {
      actor,
      authorizeAction: async ({ signal, action, input, transaction }) => {
        if (!applicationSignalAccessAllows(signal, actor)) {
          throw new Error('ARCHIMANCY_SIGNAL_SUBJECT_DENIED');
        }
        const operationId = signalActionOperations[action];
        if (!operationId) throw new Error('ARCHIMANCY_SIGNAL_ACTION_UNDECLARED');
        const authorize = () => processorOperationAuthority.authorize({
            principal: durablePrincipal,
            operationId,
            target: {
              kind: 'target',
              model: signal.contract.id,
              identity: { ...signal.target, signalId: signal.id },
            },
            audience: ${JSON.stringify(processor.id)},
            transport: 'event',
            inputDigest: applicationOperationInputDigest(input),
            trustedContextDigest: context.admission.trustedContext.digest,
          });
        const result = transaction
          ? await processorOperationAuthority.withinTransaction(transaction, authorize)
          : await authorize();
        if (!result.allowed) throw new Error(result.code + ': ' + result.message);
        return { id: result.receipt.id };
      },
      finalizeAction: async ({ signal, terminal }, { transaction }) => {
        await revokeSignalGrants(signal, transaction);
        await processorOperationAuthority.observe({
          id: 'signal:' + signal.id,
          domain: 'workflow',
          subject: signal.contract.id,
          authority: 'canonical',
          state: terminal.status === 'resolved' ? 'succeeded' : 'cancelled',
          reason: terminal.status === 'resolved' ? terminal.action : 'expired',
          source: 'application-signal-runtime',
          causalId: signal.id,
          evidence: {
            signalId: signal.id,
            contractId: signal.contract.id,
            terminalStatus: terminal.status,
            ...(terminal.status === 'resolved' ? { action: terminal.action } : {}),
          },
          observedAt: terminal.status === 'resolved' ? terminal.decidedAt : terminal.expiredAt,
        }, transaction);
      },
    };
  },
});`,
    runtimeOption: 'decodePayload: decodeSignalIssuance, ',
    shutdown: ', signalStore.close(), signalSql.end({ timeout: 5 })',
  };
}

async function writeStreamHandlerModule(
  graph: ApplicationGraph,
  directory: string,
  processor: ApplicationStreamProcessorNode,
  operations: readonly StreamProcessorOperationContract[],
  queries: readonly StreamProcessorQueryContract[],
): Promise<void> {
  const identifiers = [
    ...(processor.tasks ?? []).map((binding) => binding.alias),
    ...(processor.functionNativeTransaction?.modelBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...(processor.functionNativeTransaction?.eventBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...(processor.operationBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...(processor.actorBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...queries.map((binding) => binding.identifier),
    ...(processor.callableBindings ?? []).map(
      (binding) => binding.identifier,
    ),
    ...(processor.providerBindings ?? [])
      .filter((binding) => Boolean(binding.operation) || Boolean(binding.privateRuntime) || binding.placement === 'objectStore')
      .map(
        (binding) => binding.identifier,
      ),
    ...(processor.applicationScheduleBindings ?? []).map(
      (binding) => binding.identifier,
    ),
  ]
    .map((identifier) => identifier.split('.')[0] ?? identifier)
    .filter(
      (identifier, index, values) =>
        /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)
        && values.indexOf(identifier) === index,
    );
  const modelBindingNames = functionNativeModelBindingNames(
    new Map(graph.nodes.map((node) => [node.id, node])),
    processor.functionNativeTransaction,
  );
  const eventBindingPaths = (processor.functionNativeTransaction?.eventBindings ?? []).map(
    (binding) => binding.identifier,
  );
  const callbackWrites = [
    async () => { await writeGeneratedBuildInput(
      join(directory, 'handle.generated.ts'),
      generatedCallbackFactoryModule({
        source: processor.handlerSource,
        ...(processor.handlerDependencies
          ? { dependencies: processor.handlerDependencies }
          : {}),
        injectedIdentifiers: identifiers,
        ...(modelBindingNames ? { modelBindingNames } : {}),
        ...(eventBindingPaths.length > 0 ? { eventBindingPaths } : {}),
        replacedCapturedIdentifiers: [...new Set((processor.providerBindings ?? [])
          .filter(binding => binding.privateRuntime && binding.operation)
          .map(binding => binding.identifier.split('.')[0] ?? binding.identifier))],
        exportName: 'createCallback',
      }),
    ); },
    () => writeApplicationNativeOperationCallbacks(directory, operations),
    // The extra delete commands' beforeCommit modules (a processor deleting through a captured model record).
    ...Object.entries(applicationNativeOperationCallbackFiles(streamProcessorDeletes(graph, processor, operations).extra))
      .map(([file, source]) => async () => { await writeGeneratedBuildInput(join(directory, file), source); }),
  ];
  await settleCompilerEmissions(callbackWrites, write => write());
}

async function writeCallbackModule(directory: string, name: string, source: string, dependencies?: ApplicationHandlerDependencies,
  preserveGeneratedInputs = false): Promise<void> {
  await writeLocalDevReactiveGeneratedInput(join(directory, `${name}.generated.ts`),
    generatedCallbackModuleSource(source, dependencies), preserveGeneratedInputs);
}

async function writeProfiledCallbackModule(
  directory: string,
  name: string,
  profile: ApplicationProfiledCallbackContract,
  preserveGeneratedInputs: boolean,
): Promise<void> {
  const entries = Object.entries(profile.cases);
  const modules = entries.map(([variant, callback]) => {
    const suffix = createHash('sha256').update(variant).digest('hex').slice(0, 12);
    return {
      variant,
      callback,
      moduleName: `${name}-profile-${suffix}`,
      variable: `profile_${suffix}`,
    };
  });
  const callbackWrites = [
    ...modules.map((entry) => () =>
      writeCallbackModule(
        directory,
        entry.moduleName,
        entry.callback.source,
        entry.callback.dependencies, preserveGeneratedInputs,
      ),
    ),
    () => writeCallbackModule(
      directory,
      `${name}-profile-default`,
      profile.default.source,
      profile.default.dependencies, preserveGeneratedInputs,
    ),
  ];
  await settleCompilerEmissions(callbackWrites, write => write());
  const imports = [
    ...modules.map(
      (entry) =>
        `import { callback as ${entry.variable} } from './${entry.moduleName}.generated.js';`,
    ),
    `import { callback as profile_default } from './${name}-profile-default.generated.js';`,
  ].join('\n');
  const cases = modules
    .map(
      (entry) => `${JSON.stringify(entry.variant)}: ${entry.variable}`,
    )
    .join(',\n');
  await writeLocalDevReactiveGeneratedInput(
    join(directory, `${name}.generated.ts`),
    `${imports}

const callbacks = {
${cases}
};

export const callback = (...args) => {
  const variant = process.env.ARCHIMANCY_PROFILE_VARIANT;
  if (!variant) {
    throw new Error('Missing required environment variable ARCHIMANCY_PROFILE_VARIANT.');
  }
  return (callbacks[variant] ?? profile_default)(...args);
};
`, preserveGeneratedInputs,
  );
}

function assertGatewayCallbackResolved(
  gatewayId: string,
  label: string,
  profile: ApplicationProfiledCallbackContract | undefined,
  unresolved: readonly string[] | undefined,
): void {
  assertResolved(gatewayId, label, unresolved);
  if (!profile) return;
  for (const [variant, callback] of [
    ...Object.entries(profile.cases),
    ['default', profile.default] as const,
  ]) {
    assertResolved(
      gatewayId,
      `${label} profile ${variant}`,
      callback.unresolved,
    );
  }
}

function notificationStatusCallbackIdentifier(path: string): string {
  return `__archimancyNotificationStatus_${path.split('.')[0]}`;
}

/** Replace only the proven status member. Keep the original object if the
 * callback uses it for anything else, including passing it to another helper. */
function projectQueryNotificationStatusCalls(
  source: string,
  dependencies: string,
  bindings: NonNullable<ApplicationQueryNode['notificationStatusBindings']>,
) {
  const callbackFile = ts.createSourceFile('query-status-callback.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const dependencyFile = ts.createSourceFile('query-status-dependencies.ts', dependencies, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const aliases = new Map(bindings.map(({ identifier }) => [
    identifier.split('.')[0], notificationStatusCallbackIdentifier(identifier),
  ]));
  const generatedIdentifiers = new Set(aliases.values());
  const ineligible = new Set<string>();
  const visitBindings = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (generatedIdentifiers.has(node.text)) ineligible.add(node.text);
      const parent = node.parent;
      if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)
        || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)
        || ts.isClassDeclaration(parent) || ts.isClassExpression(parent) || ts.isImportEqualsDeclaration(parent))
        && parent.name === node) {
        const alias = aliases.get(node.text);
        if (alias) ineligible.add(alias);
      }
    }
    ts.forEachChild(node, visitBindings);
  };
  visitBindings(callbackFile);
  visitBindings(dependencyFile);
  const injected = new Set<string>();
  const transform = (file: ts.SourceFile): string => {
    const replacements: { start: number; end: number; alias: string }[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && !node.questionDotToken
        && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
        && ts.isIdentifier(node.expression.expression) && node.expression.name.text === 'status') {
        const alias = aliases.get(node.expression.expression.text);
        if (alias && !ineligible.has(alias)) {
          replacements.push({ start: node.expression.getStart(file), end: node.expression.end, alias });
          injected.add(alias);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    let text = file.text;
    for (const { start, end, alias } of replacements.reverse()) text = text.slice(0, start) + alias + text.slice(end);
    return text;
  };
  const callback = transform(callbackFile);
  const dependencySource = transform(dependencyFile);
  return { callback, dependencySource, injectedIdentifiers: [...injected] };
}

const warmCallbackModules = new WeakMap<ApplicationQueryNode, Map<string, { readonly content: string; readonly link?: LocalQueryMemberLink }>>();

export async function writeQueryCallbackModule(directory: string, name: string, source: string, dependencies: ApplicationHandlerDependencies | undefined, query: ApplicationQueryNode, graph: ApplicationGraph, writer?: Readonly<{ nodeId: string; role: 'run' | 'authorization' | 'other'; member?: boolean; memberLinks?: LocalQueryMemberLink[]; externalMemberLinks?: true }>): Promise<void> {
  assertLocalDevQueryBodyWriter(graph, query, writer?.role);
  const preserveGeneratedInputs = localDevQueryBodyArtifactSelection(graph) !== undefined;
  if (writer?.role === 'run') ({ source, dependencies } = localDevQueryBodySource(graph, query, source, dependencies, writer.nodeId));
  // Local development warm path: the same query node with the same body,
  // dependencies and writer generates the same module text, so an unchanged
  // callback is written again without regenerating it.
  const outputPath = join(directory, `${name}.generated.ts`);
  const warmKey = preserveGeneratedInputs ? createHash('sha256').update(JSON.stringify([name, source, dependencies ?? null, writer?.nodeId ?? null, writer?.role ?? null,
    writer?.member ?? false, writer?.memberLinks !== undefined, writer?.externalMemberLinks ?? false])).digest('hex') : undefined;
  const warm = warmKey === undefined ? undefined : warmCallbackModules.get(query)?.get(warmKey);
  if (warm) {
    if (warm.link && writer?.memberLinks) writer.memberLinks.push(warm.link);
    await writeLocalDevReactiveGeneratedInput(outputPath, warm.content, preserveGeneratedInputs);
    return;
  }
  const remember = (content: string, link?: LocalQueryMemberLink) => {
    if (warmKey === undefined) return;
    const entries = warmCallbackModules.get(query) ?? new Map<string, { readonly content: string; readonly link?: LocalQueryMemberLink }>();
    // Bound the warm memo: one baseline and a few recent edits per callback.
    const oldest = entries.size >= 8 ? entries.keys().next() : undefined;
    if (oldest && !oldest.done) entries.delete(oldest.value);
    entries.set(warmKey, link ? { content, link } : { content });
    warmCallbackModules.set(query, entries);
  };
  const capturedModule = dependencies?.source ? projectSelectedQueryDatabaseImport(dependencies.source, query, dependencies.queryDatabaseModuleCapture) : '';
  const rewritten = capturedModule && dependencies ? rewriteQueryRuntimeDependencies(capturedModule, query, graph, dependencies.resolveDir, source) : '';
  let focused = removeUnusedBoundImports(rewritten, source);
  const authoredBody = source;
  const capture = dependencies?.queryDatabaseCapture;
  if (capture) {
    if (!query.database || capture.name !== query.database.name
      || !/^__archimancyQueryDatabase_*$/u.test(capture.identifier)
      || !Array.isArray(capture.bindings) || !capture.bindings.length || capture.bindings.length > 32
      || new Set(capture.bindings).size !== capture.bindings.length
      || capture.bindings.some(binding => !/^[A-Za-z_$][\w$]*$/u.test(binding))
      || new RegExp(`\\b${capture.identifier}(?:Factory)?\\b`, 'u').test(focused)) {
      throw new Error('APPLICATION_QUERY_DATABASE_CAPTURE_INVALID');
    }
    source = `((${capture.bindings.join(', ')}) => (${source}))(${capture.bindings.map(() => capture.identifier).join(', ')})`;
    focused = `import { applicationDatabaseHandle as ${capture.identifier}Factory } from '@archimancy/archimancy/query-runtime';\nconst ${capture.identifier} = ${queryDatabaseCaptureSource(query.database).replace('applicationDatabaseHandle', capture.identifier + 'Factory')};\n${focused}`;
  }
  const dependencySource = focused ? absoluteDependencyImports(focused, dependencies?.resolveDir ?? process.cwd()) : '';
  assertSupportedQueryRuntimeFacetCapture(dependencySource, query.id);
  const isRun = name === callbackName(query.id, 'run');
  const workflows = isRun ? query.workflowObservationBindings ?? [] : [];
  const statuses = isRun ? query.notificationStatusBindings ?? [] : [];
  // Names and values the worker resolves for an in-place callback: the database
  // bindings, then every other free name of the authored body in module scope,
  // including helpers the body imports (they keep their lexical names here).
  const detachable = !statuses.length && !workflows.length;
  const databaseNames = detachable && capture ? capture.bindings : [];
  const helperNames = detachable ? (localDevBodyFreeNames(authoredBody) ?? []).filter(name => !databaseNames.includes(name)) : [];
  // A name the module does not declare (an unknown global) is left out rather
  // than failing the member module's load; an edit needing it restarts.
  const memberBindingEntries = [...databaseNames.map(name => [name, capture?.identifier ?? 'undefined'] as const), ...helperNames.map(name => [name, name] as const)];
  const memberBindings = `export const memberBindings = (() => { const names = [], values = [];\n${memberBindingEntries.map(([name, value]) =>
    `try { values.push(${value}); names.push(${JSON.stringify(name)}); } catch {}\n`).join('')}return Object.freeze({ names: Object.freeze(names), values: Object.freeze(values) }); })();\n`;
  const write = (module: string) => {
    const content = writer?.member ? `${module}\nexport const memberArtifactId = ${JSON.stringify(localQueryCallbackArtifactId(module))};\n${memberBindings}` : module;
    remember(content);
    return writeLocalDevReactiveGeneratedInput(outputPath, content, preserveGeneratedInputs);
  };
  if (statuses.length > 0) {
    const scoped = projectQueryNotificationStatusCalls(source, dependencySource, statuses);
    const factory = generatedCallbackFactoryModule({
      source: scoped.callback,
      ...(dependencies ? { dependencies: { ...dependencies, source: scoped.dependencySource } } : {}),
      injectedIdentifiers: scoped.injectedIdentifiers,
      exportName: 'createCallback',
    });
    await write(factory);
  } else if (workflows.length) {
    const identifiers = workflows.map(binding => binding.identifier);
    if (identifiers.some(identifier => !/^[A-Za-z_$][\w$]*$/u.test(identifier))) throw new Error('APPLICATION_QUERY_WORKFLOW_CAPTURE_UNSUPPORTED_IDENTIFIER');
    const factory = generatedCallbackFactoryModule({ source,
      ...(dependencies ? { dependencies: { ...dependencies, source: dependencySource } } : {}),
      injectedIdentifiers: identifiers, replacedCapturedIdentifiers: identifiers,
      exportName: 'createCallback' });
    await write(factory);
  } else {
    const prefix = dependencySource ? dependencySource + '\n\n' : '';
    const original = `${prefix}export const callback = (${source});\n`;
    const links = writer?.member && writer.memberLinks;
    let linked: ReturnType<typeof prepareLocalQueryMemberLink>;
    if (links && writer.externalMemberLinks) {
      const declaredInPrefix = declaredTopLevelLinkBindings(dependencySource);
      const standardGlobals = standardLocalQueryLinkGlobals();
      const capturedHelpers = helperNames.filter(helper => declaredInPrefix.has(helper));
      const remainingHelpers = helperNames.filter(helper => !declaredInPrefix.has(helper));
      if (remainingHelpers.every(helper => standardGlobals.has(helper))
        && (!databaseNames.length || capture?.identifier)
        && databaseNames.length + capturedHelpers.length <= 64) {
        const linkBindings = [...databaseNames, ...capturedHelpers];
        const captureExpressions = [...databaseNames.map(() => capture?.identifier ?? ''), ...capturedHelpers];
        linked = prepareLocalQueryMemberLink(query, name, authoredBody, linkBindings, capture?.identifier, original,
          { external: true, captureExpressions, allowedGlobals: standardGlobals });
      }
    } else if (links && !capturedModule) {
      linked = prepareLocalQueryMemberLink(query, name, authoredBody, capture?.bindings ?? [], capture?.identifier, original);
    }
    if (links && linked) {
      links.push(linked.link);
      remember(prefix + linked.source + memberBindings, linked.link);
      await writeLocalDevReactiveGeneratedInput(outputPath, prefix + linked.source + memberBindings, preserveGeneratedInputs);
    } else await write(original);
  }
}

/** Project only the authoring import already matched to the selected database
 * by object identity. Helpers keep their original lexical name and each other
 * import stays in the emitted dependency closure. */
function projectSelectedQueryDatabaseImport(source: string, query: ApplicationQueryNode,
  capture: ApplicationHandlerDependencies['queryDatabaseModuleCapture']): string {
  if (!capture) return source;
  const database = query.database;
  if (!database || database.name !== capture.name || !/^[A-Za-z_$][\w$]*$/u.test(capture.local)
    || !/^[A-Za-z_$][\w$]*$/u.test(capture.imported) || !/^\.\.?\//u.test(capture.specifier)) {
    throw new Error('APPLICATION_QUERY_DATABASE_CAPTURE_INVALID');
  }
  const file = ts.createSourceFile('selected-query-database.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== capture.specifier || statement.importClause?.isTypeOnly) continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (!clause || !bindings || !ts.isNamedImports(bindings)) continue;
    const selected = bindings.elements.find(binding => !binding.isTypeOnly && binding.name.text === capture.local
      && (binding.propertyName ?? binding.name).text === capture.imported);
    if (!selected) continue;
    const retained = bindings.elements.filter(binding => binding !== selected);
    const imported = [clause.name?.getText(file), retained.length ? `{ ${retained.map(binding => binding.getText(file)).join(', ')} }` : undefined]
      .filter(Boolean).join(', ');
    const tail = source.slice(bindings.getEnd(), statement.getEnd());
    const replacement = `${imported ? `import ${imported}${tail}\n` : ''}const ${capture.local} = ${queryDatabaseCaptureSource(database)};`;
    return `${source.slice(0, statement.getStart(file))}${replacement}${source.slice(statement.getEnd())}`;
  }
  return source;
}

/**
 * Command admission is allowed to compare the requested command with a model's
 * public operation descriptor. Importing that model's authoring module into a
 * generated gateway would replay all app registrations and provider setup at
 * runtime, so lower those imports to the smallest immutable descriptor needed
 * by the callback.
 */
async function writeGatewayCommandAuthorizationModule(
  directory: string,
  source: string,
  dependencies: ApplicationHandlerDependencies | undefined,
  graph: ApplicationGraph,
  preserveGeneratedInputs: boolean,
): Promise<void> {
  const rewritten = dependencies?.source ? rewriteGatewayCommandRuntimeDependencies(dependencies.source, graph) : '';
  const focused = removeUnusedBoundImports(rewritten, source);
  const dependencySource = focused ? absoluteDependencyImports(focused, dependencies?.resolveDir ?? process.cwd()) : '';
  await writeLocalDevReactiveGeneratedInput(join(directory, 'command-authorization.generated.ts'),
    `${dependencySource}${dependencySource ? '\n\n' : ''}export const callback = (${source});\n`, preserveGeneratedInputs);
}

function rewriteGatewayCommandRuntimeDependencies(source: string, graph: ApplicationGraph): string {
  const operationsByModel = new Map<string, Record<string, { readonly operation: { readonly id: string } }>>();
  for (const model of graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model')) {
    const operations = Object.fromEntries((model.common?.operations ?? []).filter((operation) => operation.transport === 'command').map((operation) => [operation.name, { operation: { id: operation.publicId } }]));
    if (Object.keys(operations).length > 0) operationsByModel.set(model.name, operations);
  }
  const file = ts.createSourceFile('command-authorization-dependencies.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings || !ts.isNamedImports(statement.importClause.namedBindings)) continue;
    if (ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === '@archimancy/archimancy') {
      const runtimeSafe = new Set(['verifyApplicationObjectCompletionReceipt']);
      const elements = statement.importClause.namedBindings.elements;
      if (elements.length > 0 && elements.every((element) => !element.isTypeOnly && runtimeSafe.has(element.propertyName?.text ?? element.name.text))) {
        edits.push({ start: statement.moduleSpecifier.getStart(file), end: statement.moduleSpecifier.getEnd(), replacement: JSON.stringify('@archimancy/archimancy/reactive-runtime') });
        continue;
      }
    }
    const retained: string[] = [];
    const descriptors: string[] = [];
    for (const element of statement.importClause.namedBindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      const operations = operationsByModel.get(imported);
      if (!element.isTypeOnly && operations) descriptors.push(`const ${element.name.text} = Object.freeze(${JSON.stringify(operations)});`);
      else retained.push(element.getText(file));
    }
    if (descriptors.length === 0) continue;
    const moduleSpecifier = statement.moduleSpecifier.getText(file);
    const importPrefix = statement.importClause.isTypeOnly ? 'import type' : 'import';
    const replacement = [
      ...(retained.length > 0 ? [`${importPrefix} { ${retained.join(', ')} } from ${moduleSpecifier};`] : []),
      ...descriptors,
    ].join('\n');
    edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement });
  }
  let rewritten = source;
  for (const edit of edits.sort((left, right) => right.start - left.start)) rewritten = `${rewritten.slice(0, edit.start)}${edit.replacement}${rewritten.slice(edit.end)}`;
  return rewritten.trim();
}

/**
 * Closure discovery intentionally captures enough top-level context to be
 * correct before compiler lowering. Once app/database/model declarations are
 * replaced, some imports become dead. Keeping even one of those imports can
 * execute the complete authoring graph inside a focused runtime, so remove
 * wholly unused bound imports before bundling.
 */
function removeUnusedBoundImports(source: string, callbackSource: string): string {
  if (!source.trim()) return '';
  const file = ts.createSourceFile('focused-runtime-dependencies.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imports = file.statements.filter(ts.isImportDeclaration);
  if (imports.length === 0) return source.trim();
  let executable = source;
  for (const statement of [...imports].sort((left, right) => right.getFullStart() - left.getFullStart())) {
    executable = `${executable.slice(0, statement.getFullStart())}${executable.slice(statement.getEnd())}`;
  }
  const referencedSource = `${executable}\n${callbackSource}`;
  const edits: { readonly start: number; readonly end: number }[] = [];
  for (const statement of imports) {
    const clause = statement.importClause;
    if (!clause) continue;
    const bindings = [
      ...(clause.name ? [clause.name.text] : []),
      ...(clause.namedBindings && ts.isNamespaceImport(clause.namedBindings) ? [clause.namedBindings.name.text] : []),
      ...(clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text) : []),
    ];
    if (bindings.length > 0 && bindings.every((name) => !new RegExp(`\\b${escapeRegExp(name)}\\b`).test(referencedSource))) {
      edits.push({ start: statement.getFullStart(), end: statement.getEnd() });
    }
  }
  let focused = source;
  for (const edit of edits.sort((left, right) => right.start - left.start)) focused = `${focused.slice(0, edit.start)}${focused.slice(edit.end)}`;
  return focused.trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces authoring-only app/database/model declarations with focused runtime equivalents. */
function rewriteQueryRuntimeDependencies(source: string, query: ApplicationQueryNode, graph: ApplicationGraph, resolveDir: string,
  callbackSource: string): string {
  if (!query.database) return source;
  const importedDatabasesRewritten = rewriteImportedQueryDatabaseBindings(source, query.database, resolveDir);
  const importedModelsRewritten = rewriteImportedQueryModelBindings(importedDatabasesRewritten, graph, resolveDir, query.database.name);
  const file = ts.createSourceFile('query-dependencies.ts', importedModelsRewritten, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];
  const models = graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model' && node.runtime?.storageShape === 'native-relational');
  const includedLowering = lowerSameFileIncludedModuleBindings(file, models, query.database.name, resolveDir, callbackSource);
  // Authoring names the focused runtime no longer binds: dropped authoring
  // imports and the removed app/trustedContext declarations.
  const unbound = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && (statement.moduleSpecifier.text === '@archimancy/archimancy' || statement.moduleSpecifier.text.startsWith('@archimancy/archimancy/'))) {
      const replacement = focusedQueryRuntimeImport(statement);
      const rebound = new Set(importValueNames(ts.createSourceFile('focused-import.ts', replacement, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)));
      for (const name of importValueNames(statement)) if (!rebound.has(name)) unbound.add(name);
      edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement });
      continue;
    }
    const includedEdit = includedLowering.get(statement);
    if (includedEdit !== undefined) {
      edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement: includedEdit });
      continue;
    }
    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) continue;
    const declaration = statement.declarationList.declarations[0];
    if (!declaration?.initializer || !ts.isIdentifier(declaration.name)) continue;
    const declarationName = declaration.name.text;
    const initializer = declaration.initializer;
    if (!ts.isCallExpression(initializer)) continue;
    const callee = initializer.expression.getText(file);
    if (callee === 'app' || callee === 'trustedContext') {
      unbound.add(declarationName);
      edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement: '' });
      continue;
    }
    if (/\.serviceIdentity$/.test(callee)) {
      const argument = initializer.arguments[0];
      const subject = argument && ts.isStringLiteral(argument) ? argument.text.trim() : undefined;
      const identities = applicationStaticAuthorityManifest(graph)?.identities.filter(
        identity => identity.kind === 'service' && identity.subject === subject,
      ) ?? [];
      if (!subject || identities.length !== 1) {
        throw new Error(`Generated query ${query.id} cannot resolve captured service identity ${declarationName} to one registered authority identity.`);
      }
      // Identity comparison needs immutable public identity data, not an
      // authoring facade that can register grants or rebuild the application.
      edits.push({ start: initializer.getStart(file), end: initializer.getEnd(),
        replacement: `Object.freeze({ identity: Object.freeze(${JSON.stringify(identities[0])}) })` });
      continue;
    }
    if (/\.database\.(?:postgres|bind)$/.test(callee)) {
      edits.push({ start: initializer.getStart(file), end: initializer.getEnd(), replacement: queryDatabaseCaptureSource(query.database) });
      continue;
    }
    if (/\.model$/.test(callee)) {
      const table = initializer.arguments[0]?.getText(file);
      if (!table) throw new Error(`Generated query ${query.id} contains an application model capture without a native table argument.`);
      const declaredName = objectLiteralStringProperty(initializer.arguments[1], 'name');
      const model = models.find((candidate) => candidate.name === declaredName) ?? models.find((candidate) => candidate.runtime?.tableName === table);
      if (!model) throw new Error(`Generated query ${query.id} cannot map captured model ${declarationName} to a native model graph node.`);
      const facet = queryRuntimeModelFacet(model);
      edits.push({ start: initializer.getStart(file), end: initializer.getEnd(), replacement: queryRuntimeModelBindingSource(table, facet) });
      continue;
    }
    if (/\.managed$/.test(callee) && ts.isPropertyAccessExpression(initializer.expression)) {
      const table = initializer.expression.expression.getText(file);
      const model = models.find((candidate) => candidate.name === declarationName)
        ?? models.find((candidate) => candidate.runtime?.tableName === table);
      if (!model) {
        throw new Error(
          `Generated query ${query.id} cannot map captured managed model ${declarationName} to a native model graph node.`,
        );
      }
      const facet = queryRuntimeModelFacet(model);
      edits.push({
        start: initializer.getStart(file),
        end: initializer.getEnd(),
        replacement: queryRuntimeModelBindingSource(table, facet),
      });
    }
  }
  let rewritten = importedModelsRewritten;
  for (const edit of edits.sort((left, right) => right.start - left.start)) rewritten = `${rewritten.slice(0, edit.start)}${edit.replacement}${rewritten.slice(edit.end)}`;
  const focused = removeUnboundAuthoringStatements(rewritten, callbackSource, unbound).trim();
  if (unbound.has('module') && hasFreeIdentifierReference(focused, 'module')) {
    throw new Error(
      `Generated query ${query.id} retained an unbound authoring call to module() after dependency lowering. Move shared models into a dedicated module export or query the table/model directly so the standalone query bundle does not replay application setup or collapse module() to undefined.`,
    );
  }
  const queryRuntimeImports = [
    ...(focused.includes('applicationDatabaseHandle(') ? ['applicationDatabaseHandle'] : []),
    ...(focused.includes('createApplicationQueryModelHandle(') ? ['createApplicationQueryModelHandle'] : []),
  ];
  return queryRuntimeImports.length > 0
    ? `import { ${queryRuntimeImports.join(', ')} } from '@archimancy/archimancy/query-runtime';\n${focused}`
    : focused;
}

/**
 * Lowers same-file `const { A, B } = application.include(module(...))` (and
 * `const mod = module(...); const { ... } = application.include(mod)`) model
 * bindings referenced by a query callback to focused runtime model handles so
 * `focusedQueryRuntimeImport` dropping `module()` never leaves a free
 * `module(...)` identifier for esbuild's `define: { module: 'undefined' }` to
 * silently rewrite into `(void 0)(...)`.
 */
function lowerSameFileIncludedModuleBindings(
  file: ts.SourceFile,
  models: readonly ApplicationModelNode[],
  database: string,
  resolveDir: string,
  callbackSource: string,
): ReadonlyMap<ts.Statement, string> {
  const replacements = new Map<ts.Statement, string>();
  const appFactories = new Set<string>();
  const moduleFactories = new Set<string>();
  const tableFactories = new Set<string>();
  const relativeImports = new Map<string, { readonly specifier: string; readonly imported: string }>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const specifier = statement.moduleSpecifier.text;
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      const imported = (element.propertyName ?? element.name).text;
      if (specifier === '@archimancy/archimancy' && imported === 'app') appFactories.add(element.name.text);
      if (specifier === '@archimancy/archimancy' && imported === 'module') moduleFactories.add(element.name.text);
      if ((specifier === '@archimancy/archimancy/drizzle' && imported === 'model')
        || (specifier === 'drizzle-orm/pg-core' && imported === 'pgTable')) tableFactories.add(element.name.text);
      if (specifier.startsWith('.')) relativeImports.set(element.name.text, { specifier, imported });
    }
  }
  if (moduleFactories.size === 0) return replacements;
  const applicationBindings = new Set<string>();
  const sameFileTables = new Map<string, string>();
  const moduleDefs = new Map<string, ReadonlyMap<string, string>>();
  const inclusionDefs = new Map<string, ReadonlyMap<string, string>>();
  const resolveInclude = (expression: ts.Expression): ReadonlyMap<string, string> | undefined => {
    while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
    if (ts.isIdentifier(expression)) return inclusionDefs.get(expression.text);
    if (!ts.isCallExpression(expression) || expression.arguments.length !== 1
      || !ts.isPropertyAccessExpression(expression.expression) || expression.expression.name.text !== 'include'
      || !ts.isIdentifier(expression.expression.expression)
      || !applicationBindings.has(expression.expression.expression.text)) return undefined;
    const moduleArg = expression.arguments[0];
    if (!moduleArg) return undefined;
    if (ts.isIdentifier(moduleArg)) return moduleDefs.get(moduleArg.text);
    if (ts.isCallExpression(moduleArg) && ts.isIdentifier(moduleArg.expression) && moduleFactories.has(moduleArg.expression.text)) {
      return includedModuleSchemaBindings(moduleArg);
    }
    return undefined;
  };
  const importedTableCache = new Map<string, string | undefined>();
  const resolveSqlTableName = (tableBinding: string): string | undefined => {
    const local = sameFileTables.get(tableBinding);
    if (local !== undefined) return local;
    if (importedTableCache.has(tableBinding)) return importedTableCache.get(tableBinding);
    const entry = relativeImports.get(tableBinding);
    let found: string | undefined;
    if (entry) {
      const modulePath = resolveTypeScriptImport(resolveDir, entry.specifier);
      if (modulePath) {
        found = queryImportedModuleSyntax(modulePath).tables.find(table => table.exported === entry.imported)?.name;
      }
    }
    importedTableCache.set(tableBinding, found);
    return found;
  };
  const resolveModelForBinding = (member: string, tableBinding: string): ApplicationModelNode | undefined => {
    const sqlTableName = resolveSqlTableName(tableBinding);
    if (sqlTableName !== undefined) {
      const matched = models.filter(candidate =>
        candidate.runtime?.tableName === sqlTableName
        && (candidate.runtime?.nativeRelational?.schema ?? 'public') === 'public'
        && (candidate.runtime?.authorityName ?? candidate.runtime?.database) === database);
      return matched.length === 1 ? matched[0] : undefined;
    }
    const byName = models.filter(candidate =>
      candidate.name === member
      && (candidate.runtime?.nativeRelational?.schema ?? 'public') === 'public'
      && (candidate.runtime?.authorityName ?? candidate.runtime?.database) === database);
    return byName.length === 1 ? byName[0] : undefined;
  };
  const callbackNode = ts.createSourceFile('query-included-callback.ts', `(${callbackSource})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const candidateStatements: { readonly statement: ts.VariableStatement; readonly bindings: readonly { readonly local: string; readonly member: string; readonly tableBinding: string }[] }[] = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!initializer) continue;
      if (ts.isIdentifier(name) && ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)) {
        if (appFactories.has(initializer.expression.text)) applicationBindings.add(name.text);
        if (moduleFactories.has(initializer.expression.text)) moduleDefs.set(name.text, includedModuleSchemaBindings(initializer));
        const tableName = initializer.arguments[0];
        if (tableFactories.has(initializer.expression.text) && tableName && ts.isStringLiteral(tableName)) {
          sameFileTables.set(name.text, tableName.text);
        }
      }
      if (ts.isIdentifier(name)) {
        const inclusion = resolveInclude(initializer);
        if (inclusion) inclusionDefs.set(name.text, inclusion);
      }
    }
    if (statement.declarationList.declarations.length !== 1) continue;
    const declaration = statement.declarationList.declarations[0];
    if (!declaration?.initializer || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const extracted: { readonly local: string; readonly member: string; readonly tableBinding: string }[] = [];
    if (ts.isObjectBindingPattern(declaration.name)) {
      const inclusion = resolveInclude(declaration.initializer);
      if (!inclusion) continue;
      let canLower = true;
      for (const element of declaration.name.elements) {
        if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) {
          canLower = false;
          break;
        }
        const memberNode = element.propertyName ?? element.name;
        if (!ts.isIdentifier(memberNode) && !ts.isStringLiteral(memberNode)) {
          canLower = false;
          break;
        }
        const tableBinding = inclusion.get(memberNode.text);
        if (tableBinding && tableBinding !== element.name.text) {
          extracted.push({ local: element.name.text, member: memberNode.text, tableBinding });
        } else {
          extracted.push({ local: element.name.text, member: memberNode.text, tableBinding: '' });
        }
      }
      if (canLower && extracted.length > 0) candidateStatements.push({ statement, bindings: extracted });
    } else if (ts.isIdentifier(declaration.name) && ts.isPropertyAccessExpression(declaration.initializer)) {
      const inclusion = resolveInclude(declaration.initializer.expression);
      const member = declaration.initializer.name.text;
      const tableBinding = inclusion?.get(member);
      if (inclusion && tableBinding && tableBinding !== declaration.name.text) {
        candidateStatements.push({ statement, bindings: [{ local: declaration.name.text, member, tableBinding }] });
      }
    }
  }
  if (candidateStatements.length === 0) return replacements;
  const candidateSet = new Set<ts.Statement>(candidateStatements.map(entry => entry.statement));
  const isReferenced = (local: string): boolean => {
    const target = new Set([local]);
    if (readsName(callbackNode, target)) return true;
    return file.statements.some(other => other !== undefined && !candidateSet.has(other) && readsName(other, target));
  };
  for (const { statement, bindings } of candidateStatements) {
    const used = bindings.filter(binding => isReferenced(binding.local));
    if (used.length === 0) {
      replacements.set(statement, '');
      continue;
    }
    const loweredLines: string[] = [];
    let allResolved = true;
    for (const binding of used) {
      if (!binding.tableBinding) {
        allResolved = false;
        break;
      }
      const model = resolveModelForBinding(binding.member, binding.tableBinding);
      if (!model) {
        allResolved = false;
        break;
      }
      loweredLines.push(`const ${binding.local} = ${queryRuntimeModelBindingSource(binding.tableBinding, queryRuntimeModelFacet(model))};`);
    }
    if (allResolved) {
      replacements.set(statement, loweredLines.join('\n'));
    }
  }
  return replacements;
}

function hasFreeIdentifierReference(source: string, identifier: string): boolean {
  if (!source.trim()) return false;
  const file = ts.createSourceFile('query-free-ident-check.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const blockDeclares = (statements: readonly ts.Statement[]): boolean => {
    for (const statement of statements) {
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === identifier) return true;
      if (ts.isVariableStatement(statement)) {
        const names = new Set<string>();
        for (const declaration of statement.declarationList.declarations) collectBindingNames(declaration.name, names);
        if (names.has(identifier)) return true;
      }
      if (ts.isImportDeclaration(statement) && statement.importClause) {
        if (statement.importClause.name?.text === identifier) return true;
        const bindings = statement.importClause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === identifier) return true;
        if (bindings && ts.isNamedImports(bindings) && bindings.elements.some(element => !element.isTypeOnly && element.name.text === identifier)) return true;
      }
    }
    return false;
  };
  const isExecutableFunction = (node: ts.Node): node is ts.FunctionLikeDeclarationBase =>
    ts.isFunctionDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node)
    || ts.isGetAccessorDeclaration(node)
    || ts.isSetAccessorDeclaration(node)
    || ts.isConstructorDeclaration(node);
  const functionDeclares = (node: ts.FunctionLikeDeclarationBase): boolean => {
    if (node.name && ts.isIdentifier(node.name) && node.name.text === identifier) return true;
    const paramNames = new Set<string>();
    for (const parameter of node.parameters) collectBindingNames(parameter.name, paramNames);
    if (paramNames.has(identifier)) return true;
    let foundVar = false;
    const visitVars = (child: ts.Node): void => {
      if (foundVar) return;
      if (isExecutableFunction(child) && child !== node) return;
      if (ts.isVariableDeclarationList(child) && (child.flags & ts.NodeFlags.BlockScoped) === 0) {
        const names = new Set<string>();
        for (const declaration of child.declarations) collectBindingNames(declaration.name, names);
        if (names.has(identifier)) { foundVar = true; return; }
      }
      if (ts.isFunctionDeclaration(child) && child.name?.text === identifier) { foundVar = true; return; }
      ts.forEachChild(child, visitVars);
    };
    if (node.body) visitVars(node.body);
    return foundVar;
  };
  const isValueReference = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (!parent) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isPropertyDeclaration(parent) && parent.name === node) return false;
    if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
    if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return false;
    if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return false;
    if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false;
    if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
    if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
    if (ts.isFunctionExpression(parent) && parent.name === node) return false;
    if (ts.isClassDeclaration(parent) && parent.name === node) return false;
    if (ts.isClassExpression(parent) && parent.name === node) return false;
    if (ts.isParameter(parent) && parent.name === node) return false;
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
    if (ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return false;
    if (ts.isLabeledStatement(parent) && parent.label === node) return false;
    if (ts.isBreakOrContinueStatement(parent) && parent.label === node) return false;
    if (ts.isMetaProperty(parent)) return false;
    return true;
  };
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isTypeNode(node)
      || ts.isTypeAliasDeclaration(node)
      || ts.isInterfaceDeclaration(node)
      || ts.isTypeParameterDeclaration(node)
      || ts.isImportDeclaration(node)
      || ts.isExportDeclaration(node)
      || ts.isImportTypeNode(node)
    ) return;
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      if (blockDeclares(node.statements)) return;
      ts.forEachChild(node, visit);
      return;
    }
    if (isExecutableFunction(node)) {
      if (functionDeclares(node)) return;
      ts.forEachChild(node, visit);
      return;
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const catchNames = new Set<string>();
      collectBindingNames(node.variableDeclaration.name, catchNames);
      if (catchNames.has(identifier)) return;
      ts.forEachChild(node, visit);
      return;
    }
    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      const init = node.initializer;
      if (init && ts.isVariableDeclarationList(init)) {
        const names = new Set<string>();
        for (const declaration of init.declarations) collectBindingNames(declaration.name, names);
        if (names.has(identifier)) return;
      }
      ts.forEachChild(node, visit);
      return;
    }
    if (ts.isIdentifier(node) && node.text === identifier && isValueReference(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function collectBindingNames(name: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(name)) {
    names.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) collectBindingNames(element.name, names);
  }
}

function importValueNames(node: ts.ImportDeclaration | ts.SourceFile): string[] {
  const imports = ts.isSourceFile(node) ? node.statements.filter(ts.isImportDeclaration) : [node];
  return imports.flatMap((statement) => {
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) return [];
    const bindings = clause.namedBindings;
    return [
      ...(clause.name ? [clause.name.text] : []),
      ...(bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text] : []),
      ...(bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text) : []),
    ];
  });
}

/**
 * Once the selected database binding is lowered, the authoring declarations it
 * referenced (a provider such as `Database.postgres.local(...)`, an
 * `application.provide(...)` or `application.inject(...)` value, a named
 * provider token) are dead, yet they still name authoring imports the focused
 * runtime dropped. Evaluating them would throw a ReferenceError before the
 * worker is Ready, so remove each top-level statement that reads an unbound
 * authoring name and declares nothing the rest of the module or the callback
 * uses, until none is left. A used one stays, so its failure keeps its name.
 */
function removeUnboundAuthoringStatements(source: string, callbackSource: string, unbound: ReadonlySet<string>): string {
  if (unbound.size === 0) return source;
  const names = new Set(unbound);
  const callback = ts.createSourceFile('query-unbound-callback.ts', `(${callbackSource})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const callbackReads = (declared: ReadonlySet<string>) => readsName(callback, declared);
  let current = source;
  for (;;) {
    const file = ts.createSourceFile('query-unbound-authoring.ts', current, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const removable = file.statements.find((statement) => {
      if (ts.isImportDeclaration(statement)) return false;
      if (!ts.isVariableStatement(statement) && !ts.isExpressionStatement(statement)) return false;
      const declarations = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
      if (ts.isVariableStatement(statement) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return false;
      if (!readsName(statement, names)) return false;
      const declared = new Set<string>();
      for (const declaration of declarations) collectBindingNames(declaration.name, declared);
      return !callbackReads(declared) && !file.statements.some((other) => other !== statement && readsName(other, declared));
    });
    if (!removable) return current;
    if (ts.isVariableStatement(removable)) {
      for (const declaration of removable.declarationList.declarations) collectBindingNames(declaration.name, names);
    }
    current = `${current.slice(0, removable.getFullStart())}${current.slice(removable.getEnd())}`;
  }
}

function readsName(node: ts.Node, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(child) && names.has(child.text)) {
      const parent = child.parent;
      const isPropertyName = ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)
        || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isPropertySignature(parent)) && parent.name === child)
        || (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) && parent.propertyName === child;
      if (!isPropertyName) found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * Author callbacks may import the cohesive public surface while generated
 * query workers must avoid evaluating its application-authoring exports. Keep
 * type-only imports (which erase during bundling) and lower the small set of
 * admitted runtime helpers to their focused implementation package. The
 * Drizzle table surface has no authoring exports: a captured table declaration
 * evaluates its values (column defaults such as `authenticatedPrincipalId`),
 * so it stays as authored.
 */
function focusedQueryRuntimeImport(
  statement: ts.ImportDeclaration,
): string {
  if (
    !ts.isStringLiteral(statement.moduleSpecifier)
    || !statement.moduleSpecifier.text.startsWith('@archimancy/archimancy')
  ) return '';
  if (statement.moduleSpecifier.text === '@archimancy/archimancy/drizzle') {
    return statement.getText(statement.getSourceFile());
  }
  const clause = statement.importClause;
  if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
    return '';
  }
  if (statement.moduleSpecifier.text === '@archimancy/archimancy/dsl') {
    const arktype = clause.namedBindings.elements.flatMap((element) => {
      if (element.isTypeOnly) return [];
      const imported = element.propertyName?.text ?? element.name.text;
      if (imported !== 'type') return [];
      return [element.propertyName
        ? `${imported} as ${element.name.text}`
        : imported];
    });
    return arktype.length > 0
      ? `import { ${arktype.join(', ')} } from 'arktype';`
      : '';
  }
  if (statement.moduleSpecifier.text !== '@archimancy/archimancy') return '';
  const typeImports: string[] = [];
  const focusedImports = new Map<string, string[]>();
  const runtimeModules = new Map<string, string>([
    ['applicationCausalPrincipalContext', '@archimancy/core'],
  ]);
  for (const element of clause.namedBindings.elements) {
    const imported = element.propertyName?.text ?? element.name.text;
    const binding = element.propertyName
      ? `${element.propertyName.text} as ${element.name.text}`
      : element.name.text;
    if (clause.isTypeOnly || element.isTypeOnly) {
      typeImports.push(binding);
      continue;
    }
    const runtimeModule = runtimeModules.get(imported);
    if (!runtimeModule) continue;
    const bindings = focusedImports.get(runtimeModule) ?? [];
    bindings.push(binding);
    focusedImports.set(runtimeModule, bindings);
  }
  return [
    ...(typeImports.length > 0
      ? [`import type { ${typeImports.join(', ')} } from ${JSON.stringify(statement.moduleSpecifier.text)};`]
      : []),
    ...[...focusedImports.entries()].map(
      ([specifier, bindings]) =>
        `import { ${bindings.join(', ')} } from ${JSON.stringify(specifier)};`,
    ),
  ].join('\n');
}

interface ImportedQueryModelExport {
  readonly modelName?: string;
  readonly tableExport: string;
  readonly tableModulePath: string;
  readonly includedTableName?: string;
}

/**
 * A domain module may export one promoted model and query modules may import it
 * directly. Follow that local export to its raw Drizzle table and synthesize a
 * runtime-safe facet instead of bundling the authoring module and replaying the
 * application graph in every gateway process.
 */
function rewriteImportedQueryModelBindings(source: string, graph: ApplicationGraph, resolveDir: string, database: string): string {
  const file = ts.createSourceFile('query-model-imports.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const models = graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model' && node.runtime?.storageShape === 'native-relational');
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith('.')) continue;
    const clause = statement.importClause;
    if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    const modulePath = resolveTypeScriptImport(resolveDir, statement.moduleSpecifier.text);
    if (!modulePath) continue;
    const exportedModels = queryModelExports(modulePath);
    if (exportedModels.size === 0) continue;
    const retained: string[] = [];
    const lowered: string[] = [];
    for (const element of clause.namedBindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      const exported = !element.isTypeOnly ? exportedModels.get(imported) : undefined;
      if (!exported) {
        retained.push(element.getText(file));
        continue;
      }
      const included = exported.includedTableName === undefined ? undefined : models.filter(candidate =>
        candidate.runtime?.tableName === exported.includedTableName
        && (candidate.runtime?.nativeRelational?.schema ?? 'public') === 'public'
        && (candidate.runtime?.authorityName ?? candidate.runtime?.database) === database);
      if (included && included.length !== 1) {
        retained.push(element.getText(file));
        continue;
      }
      const model = included ? included[0] : (exported.modelName ? models.find(candidate => candidate.name === exported.modelName) : undefined)
        ?? models.find(candidate => candidate.runtime?.tableName === exported.tableExport);
      if (!model) throw new Error(`Generated query cannot map imported promoted model ${imported} from ${modulePath} to its application graph node.`);
      const tableAlias = `__archimancy_${element.name.text}_table`;
      lowered.push(`import { ${exported.tableExport} as ${tableAlias} } from ${JSON.stringify(exported.tableModulePath)};`);
      lowered.push(`const ${element.name.text} = ${queryRuntimeModelBindingSource(tableAlias, queryRuntimeModelFacet(model))};`);
    }
    if (lowered.length === 0) continue;
    const replacement = [
      ...(retained.length > 0 ? [`import { ${retained.join(', ')} } from ${statement.moduleSpecifier.getText(file)};`] : []),
      ...lowered,
    ].join('\n');
    edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement });
  }
  let rewritten = source;
  for (const edit of edits.sort((left, right) => right.start - left.start)) rewritten = `${rewritten.slice(0, edit.start)}${edit.replacement}${rewritten.slice(edit.end)}`;
  return rewritten;
}

function queryModelExports(modulePath: string): ReadonlyMap<string, ImportedQueryModelExport> {
  const { models, imports, includedModels } = queryImportedModuleSyntax(modulePath);
  const directory = dirname(modulePath);
  const applicationImports = new Set<string>();
  // Only the supported application factory may own an inclusion. Its local
  // import and the schema table import resolve at the real registration site.
  const receivers = new Set(includedModels.map(model => model.receiver));
  for (const { specifier, bindings } of imports) {
    const selected = bindings.filter(binding => receivers.has(binding.local));
    if (!selected.length) continue;
    const ownerPath = resolveTypeScriptImport(directory, specifier);
    if (!ownerPath) continue;
    const { applications } = queryImportedModuleSyntax(ownerPath);
    for (const binding of selected) if (applications.includes(binding.imported)) applicationImports.add(binding.local);
  }
  const focusedIncludedModels = includedModels.filter(model => applicationImports.has(model.receiver));
  const tableBindings = new Set([...models, ...focusedIncludedModels].map(model => model.tableBinding));
  const tableImports = new Map<string, { readonly imported: string; readonly modulePath: string }>();
  for (const { specifier, bindings } of imports) {
    const used = bindings.filter(binding => tableBindings.has(binding.local));
    if (used.length === 0) continue;
    const importedModule = resolveTypeScriptImport(dirname(modulePath), specifier);
    if (!importedModule) continue;
    for (const binding of used) tableImports.set(binding.local, { imported: binding.imported, modulePath: importedModule });
  }
  const exports = new Map<string, ImportedQueryModelExport>();
  for (const { exported, modelName, tableBinding } of models) {
    const tableImport = tableImports.get(tableBinding);
    if (tableImport) exports.set(exported, { ...(modelName ? { modelName } : {}),
      tableExport: tableImport.imported, tableModulePath: tableImport.modulePath });
  }
  for (const { exported, tableBinding } of focusedIncludedModels) {
    const tableImport = tableImports.get(tableBinding);
    if (!tableImport) continue;
    const { tables } = queryImportedModuleSyntax(tableImport.modulePath);
    const table = tables.find(candidate => candidate.exported === tableImport.imported);
    if (table) exports.set(exported, { tableExport: tableImport.imported, tableModulePath: tableImport.modulePath,
      includedTableName: table.name });
  }
  return exports;
}

/** Attach the compiled runtime-only `$model` facet and read-only native model
 * methods (`get`, `find`, `findPage`, `require`) without mutating the source
 * table, so tables that already carry a non-writable `$model` property (for
 * example pre-promoted tables from shared modules) load cleanly. */
function queryRuntimeModelBindingSource(table: string, facet: Readonly<Record<string, unknown>>): string {
  return `createApplicationQueryModelHandle(${table}, ${JSON.stringify(facet)})`;
}

function queryRuntimeModelFacet(model: ApplicationModelNode): Readonly<Record<string, unknown>> {
  return {
    kind: 'applicationModelFacet',
    name: model.name,
    provider: model.runtime?.provider,
    native: 'drizzle-table',
    database: model.runtime?.database,
    table: {
      name: model.runtime?.tableName,
      ...(model.runtime?.nativeRelational?.schema
        ? { schema: model.runtime.nativeRelational.schema }
        : {}),
      columns: model.runtime?.nativeRelational?.columns ?? [],
    },
    identity: model.common?.identity,
    revision: model.common?.revision,
    relationships: model.common?.relationships ?? [],
  };
}

/**
 * A thin domain module commonly imports its one app.database(...) binding from
 * a shared database module. Generated query callbacks need only the focused
 * runtime descriptor, not that module's application/provider side effects.
 */
function rewriteImportedQueryDatabaseBindings(source: string, database: ApplicationReactiveDatabaseRuntimeContract, resolveDir: string): string {
  const file = ts.createSourceFile('query-imports.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith('.')) continue;
    const clause = statement.importClause;
    if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    const modulePath = resolveTypeScriptImport(resolveDir, statement.moduleSpecifier.text);
    if (!modulePath) continue;
    const exports = new Set(queryImportedModuleSyntax(modulePath).databases
      .filter(entry => entry.name === database.name).map(entry => entry.exported));
    if (exports.size === 0) continue;
    const databaseImports: { readonly local: string }[] = [];
    const retained: string[] = [];
    for (const element of clause.namedBindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      if (!element.isTypeOnly && exports.has(imported)) databaseImports.push({ local: element.name.text });
      else retained.push(element.getText(file));
    }
    if (databaseImports.length === 0) continue;
    const replacement = [
      ...(retained.length > 0 ? [`import { ${retained.join(', ')} } from ${JSON.stringify(statement.moduleSpecifier.text)};`] : []),
      ...databaseImports.map(({ local }) => `const ${local} = ${queryDatabaseCaptureSource(database)};`),
    ].join('\n');
    edits.push({ start: statement.getFullStart(), end: statement.getEnd(), replacement });
  }
  let rewritten = source;
  for (const edit of edits.sort((left, right) => right.start - left.start)) rewritten = `${rewritten.slice(0, edit.start)}${edit.replacement}${rewritten.slice(edit.end)}`;
  return rewritten;
}

function resolveTypeScriptImport(resolveDir: string, specifier: string): string | undefined {
  const base = resolve(resolveDir, specifier);
  const candidates = [
    base,
    `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.cts`,
    base.replace(/\.m?js$/, '.ts'), base.replace(/\.cjs$/, '.cts'),
    join(base, 'index.ts'), join(base, 'index.tsx'),
  ];
  return candidates.find((candidate) => {
    if (!existsSync(candidate)) return false;
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

function assertSupportedQueryRuntimeFacetCapture(source: string, queryId: string): void {
  const unsupported = [...source.matchAll(/\.\$model\.(schema|relations|on|ref)\b/g)].map((match) => match[1]);
  if (unsupported.length === 0) return;
  throw new Error(`Generated query ${queryId} captures authoring-only model facet member(s): ${[...new Set(unsupported)].sort().join(', ')}. Query handlers may use the native Drizzle table and the runtime-safe $model metadata (name, database, identity, revision, relationships), but schema validators, relation registries, command registration, and reference factories must remain outside the generated handler closure.`);
}

function queryDatabaseCaptureSource(database: ApplicationReactiveDatabaseRuntimeContract): string {
  return `applicationDatabaseHandle({ kind: 'applicationDatabase', name: ${JSON.stringify(database.name)}, provider: { kind: 'postgres' }, schema: {} })`;
}

const queryGatewayRollout = { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } };

function consolidatedReactiveGatewayResources(
  graphName: string,
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
): readonly GeneratedApplicationReactiveResource[] {
  const firstDeployment = reactiveArtifactDeployment(artifacts[0]!);
  const firstMetadata = recordValue(firstDeployment.metadata);
  const firstSpec = recordValue(firstDeployment.spec);
  const firstTemplate = recordValue(firstSpec.template);
  const firstPodSpec = recordValue(firstTemplate.spec);
  const namespace = String(firstMetadata.namespace ?? 'default');
  const includeWhen = recordValue(firstMetadata.annotations)['archimancy.com/include-when'];
  const memberNames = artifacts.map((artifact) => artifact.name).sort();
  const envelopeIdentity = reactiveEnvelopeIdentity({
    graphName,
    namespace,
    replicas: firstSpec.replicas,
    role: 'query-gateway',
    members: memberNames,
  });
  const rolloutDigest = reactiveEnvelopeRolloutDigest(artifacts);
  const name = kubernetesName(`${graphName}-gateways-${envelopeIdentity}`);
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'query-gateway',
    'archimancy.com/graph': graphName,
    'archimancy.com/workload-envelope': envelopeIdentity,
  };
  const annotations = reactiveEnvelopeAnnotations(rolloutDigest, memberNames);
  const metadata = reactiveEnvelopeMetadata(name, namespace, labels, includeWhen);
  const ports = artifacts.map((_artifact, index) => 8080 + index);
  const volumes = consolidatedReactivePodVolumes(artifacts);
  const containers = artifacts.map((artifact, index) => {
    const original = reactiveArtifactContainer(artifact);
    const portName = `http-${index}`;
    return {
      ...original,
      name: kubernetesContainerName(artifact.name),
      env: [
        ...arrayValue(original.env),
        { name: 'ARCHIMANCY_HTTP_PORT', value: String(ports[index]) },
      ],
      ports: [{ name: portName, containerPort: ports[index] }],
      readinessProbe: reactiveProbeWithPort(original.readinessProbe, portName),
      livenessProbe: reactiveProbeWithPort(original.livenessProbe, portName),
      ...reactiveStartupProbeWithPort(original.startupProbe, portName),
    };
  });
  const resources: GeneratedApplicationReactiveResource[] = [
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        replicas: firstSpec.replicas,
        selector: { matchLabels: labels },
        strategy: queryGatewayRollout,
        template: {
          metadata: { labels, annotations },
          spec: {
            terminationGracePeriodSeconds: Math.max(
              generatedHttpTerminationGracePeriodSeconds,
              Number(firstPodSpec.terminationGracePeriodSeconds ?? generatedHttpTerminationGracePeriodSeconds),
            ),
            topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels),
            affinity: withDefaultPreferredHostnamePodAntiAffinity(labels, firstPodSpec.affinity, { rewriteSelectors: true }),
            containers,
            ...(volumes.length > 0 ? { volumes } : {}),
          },
        },
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress'],
        ingress: [{ ports: ports.map((port) => ({ protocol: 'TCP', port })) }],
      },
    },
  ];
  for (const [index, artifact] of artifacts.entries()) {
    const service = artifact.resources.find((resource) => resource.apiVersion === 'v1'
      && resource.kind === 'Service');
    if (!service) throw new Error(`Generated query gateway ${artifact.name} has no Service to co-locate.`);
    const serviceSpec = recordValue(service.spec);
    const servicePort = recordValue(arrayValue(serviceSpec.ports)[0]);
    resources.push({
      ...service,
      spec: {
        ...serviceSpec,
        selector: labels,
        ports: [{
          ...servicePort,
          targetPort: `http-${index}`,
        }],
      },
    });
  }
  resources.push(...reactiveEnvelopeDisruptionBudget(firstSpec.replicas, metadata, labels));
  return resources;
}

function consolidatedReactiveWorkerResources(
  graphName: string,
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
  pool: ReactiveWorkerPool,
): readonly GeneratedApplicationReactiveResource[] {
  const firstDeployment = reactiveArtifactDeployment(artifacts[0]!);
  const firstMetadata = recordValue(firstDeployment.metadata);
  const firstSpec = recordValue(firstDeployment.spec);
  const firstTemplate = recordValue(firstSpec.template);
  const firstPodSpec = recordValue(firstTemplate.spec);
  const namespace = String(firstMetadata.namespace ?? 'default');
  const includeWhen = recordValue(firstMetadata.annotations)['archimancy.com/include-when'];
  const memberNames = artifacts.map((artifact) => artifact.name).sort();
  const envelopeIdentity = reactiveEnvelopeIdentity({
    graphName,
    namespace,
    replicas: firstSpec.replicas,
    role: 'background-worker',
    members: memberNames,
  });
  const rolloutDigest = reactiveEnvelopeRolloutDigest(artifacts);
  const name = kubernetesName(`${graphName}-reactive-${envelopeIdentity}`);
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'reactive-worker',
    'archimancy.com/graph': graphName,
    'archimancy.com/workload-envelope': envelopeIdentity,
  };
  const annotations = { ...recordValue(recordValue(firstTemplate.metadata).annotations), ...reactiveEnvelopeAnnotations(rolloutDigest, memberNames), ...reactiveWorkerPoolAnnotations(pool) };
  const metadata = {
    ...firstMetadata,
    ...reactiveEnvelopeMetadata(name, namespace, labels, includeWhen),
    labels: { ...recordValue(firstMetadata.labels), ...labels },
    annotations: { ...recordValue(firstMetadata.annotations), ...reactiveWorkerPoolAnnotations(pool) },
  };
  const healthPorts = artifacts.map((_artifact, index) => 8080 + index);
  const volumes = consolidatedReactivePodVolumes(artifacts);
  const containers = artifacts.map((artifact, index) => {
    const original = reactiveArtifactContainer(artifact);
    const healthPortName = `health-${index}`;
    return {
      ...original,
      name: kubernetesContainerName(artifact.name),
      env: [
        ...arrayValue(original.env),
        { name: 'ARCHIMANCY_HEALTH_PORT', value: String(healthPorts[index]) },
      ],
      ports: [{ name: healthPortName, containerPort: healthPorts[index] }],
      readinessProbe: reactiveProbeWithPort(original.readinessProbe, healthPortName),
      livenessProbe: reactiveProbeWithPort(original.livenessProbe, healthPortName),
      ...reactiveStartupProbeWithPort(original.startupProbe, healthPortName),
    };
  });
  const resources: GeneratedApplicationReactiveResource[] = [
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        ...firstSpec,
        selector: { matchLabels: labels },
        strategy: firstSpec.strategy ?? { type: 'Recreate' },
        template: {
          metadata: { ...recordValue(firstTemplate.metadata), labels: { ...recordValue(recordValue(firstTemplate.metadata).labels), ...labels }, annotations },
          spec: {
            ...firstPodSpec,
            terminationGracePeriodSeconds: firstPodSpec.terminationGracePeriodSeconds ?? 30,
            topologySpreadConstraints: Array.isArray(firstPodSpec.topologySpreadConstraints) && firstPodSpec.topologySpreadConstraints.length > 0
              ? firstPodSpec.topologySpreadConstraints.map((constraint) => ({
                  ...recordValue(constraint),
                  labelSelector: { matchLabels: { ...labels } },
                }))
              : generatedHostnameTopologySpreadConstraints(labels),
            affinity: withDefaultPreferredHostnamePodAntiAffinity(labels, firstPodSpec.affinity, { rewriteSelectors: true }),
            containers,
            ...(volumes.length > 0 ? { volumes } : {}),
          },
        },
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress'],
        ingress: [{ ports: healthPorts.map((port) => ({ protocol: 'TCP', port })) }],
      },
    },
  ];
  for (const policy of artifacts[0]!.resources.filter((resource) => resource.kind === 'PodDisruptionBudget')) {
    resources.push({ ...policy, metadata, spec: { ...recordValue(policy.spec), selector: { matchLabels: labels } } });
  }
  return resources;
}

function reactiveWorkerPoolAnnotations(pool: ReactiveWorkerPool): Readonly<Record<string, string>> {
  return {
    'archimancy.com/worker-pool-placement': 'pod',
    'archimancy.com/worker-pool-compatibility': createHash('sha256').update(pool.compatibility).digest('hex').slice(0, 16),
    'archimancy.com/worker-pool-part': String(pool.part),
    'archimancy.com/worker-pool-members': String(pool.members.length),
    ...(pool.dedicatedReason ? { 'archimancy.com/worker-pool-dedicated': pool.dedicatedReason } : {}),
  };
}

function annotatedReactiveWorkerResources(
  artifact: GeneratedApplicationReactiveArtifact,
  pool: ReactiveWorkerPool,
): readonly GeneratedApplicationReactiveResource[] {
  const annotations = reactiveWorkerPoolAnnotations(pool);
  return artifact.resources.map((resource) => {
    if (resource.kind !== 'Deployment' || resource.apiVersion !== 'apps/v1') return resource;
    const spec = recordValue(resource.spec);
    const template = recordValue(spec.template);
    const metadata = recordValue(template.metadata);
    return {
      ...resource,
      metadata: { ...resource.metadata, annotations: { ...recordValue(resource.metadata.annotations), ...annotations } },
      spec: { ...spec, template: { ...template, metadata: { ...metadata, annotations: { ...recordValue(metadata.annotations), ...annotations } } } },
    };
  });
}

function consolidatedReactivePodVolumes(
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
): readonly Record<string, unknown>[] {
  const volumes = new Map<string, Record<string, unknown>>();
  for (const artifact of artifacts) {
    const deployment = reactiveArtifactDeployment(artifact);
    const podSpec = recordValue(recordValue(recordValue(deployment.spec).template).spec);
    for (const rawVolume of arrayValue(podSpec.volumes)) {
      const volume = recordValue(rawVolume);
      const name = String(volume.name ?? '');
      if (!name) throw new Error(`Generated reactive artifact ${artifact.name} has an unnamed Pod volume.`);
      const previous = volumes.get(name);
      if (previous && canonicalJsonV1String(previous, canonicalJsonCompatibleV1Policy) !== canonicalJsonV1String(volume, canonicalJsonCompatibleV1Policy)) {
        throw new Error(`Generated reactive artifacts contain conflicting Pod volume ${name}.`);
      }
      volumes.set(name, volume);
    }
  }
  return [...volumes.values()].sort((left, right) => String(left.name).localeCompare(String(right.name)));
}

function reactiveArtifactOwnsRbac(artifact: GeneratedApplicationReactiveArtifact): boolean {
  return artifact.resources.some((resource) => resource.kind === 'ServiceAccount'
    || resource.apiVersion === 'rbac.authorization.k8s.io/v1');
}

function reactiveArtifactContainer(
  artifact: GeneratedApplicationReactiveArtifact,
): Record<string, unknown> {
  const deployment = reactiveArtifactDeployment(artifact);
  const spec = recordValue(deployment.spec);
  const template = recordValue(spec.template);
  const podSpec = recordValue(template.spec);
  const container = recordValue(arrayValue(podSpec.containers)[0]);
  if (Object.keys(container).length === 0) {
    throw new Error(`Generated reactive artifact ${artifact.name} has no runtime container to co-locate.`);
  }
  return container;
}

function reactiveEnvelopeIdentity(value: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
}

function reactiveEnvelopeRolloutDigest(
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
): string {
  return `sha256:${createHash('sha256')
    .update(artifacts.map((artifact) => `${artifact.name}:${artifact.digest}`).sort().join('\n'))
    .digest('hex')}`;
}

function reactiveEnvelopeAnnotations(
  digest: string,
  members: readonly string[],
): Readonly<Record<string, string>> {
  return {
    'archimancy.com/digest': digest,
    'archimancy.com/workload-members': members.join(','),
  };
}

function reactiveEnvelopeMetadata(
  name: string,
  namespace: string,
  labels: Readonly<Record<string, string>>,
  includeWhen: unknown,
): Readonly<Record<string, unknown>> {
  return {
    name,
    namespace,
    labels,
    ...(typeof includeWhen === 'string'
      ? { annotations: { 'archimancy.com/include-when': includeWhen } }
      : {}),
  };
}

function reactiveStartupProbeWithPort(probe: unknown, port: string): Readonly<Record<string, unknown>> {
  return probe === undefined ? {} : { startupProbe: reactiveProbeWithPort(probe, port) };
}

function reactiveProbeWithPort(probe: unknown, port: string): Readonly<Record<string, unknown>> {
  const value = recordValue(probe);
  return {
    ...value,
    httpGet: {
      ...recordValue(value.httpGet),
      port,
    },
  };
}

function reactiveEnvelopeDisruptionBudget(
  replicas: unknown,
  metadata: Readonly<Record<string, unknown>>,
  labels: Readonly<Record<string, string>>,
): readonly GeneratedApplicationReactiveResource[] {
  if (typeof replicas === 'number' && replicas > 1) {
    return [{
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata,
      spec: { maxUnavailable: 1, selector: { matchLabels: labels } },
    }];
  }
  if (typeof replicas === 'string') {
    return [{
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata,
      spec: { maxUnavailable: reactiveMaxUnavailable(replicas), selector: { matchLabels: labels } },
    }];
  }
  return [];
}

function reactiveArtifactDeployment(
  artifact: GeneratedApplicationReactiveArtifact,
): GeneratedApplicationReactiveResource {
  const deployment = artifact.resources.find((resource) => resource.apiVersion === 'apps/v1'
    && resource.kind === 'Deployment');
  if (!deployment) throw new Error(`Generated reactive artifact ${artifact.name} has no Deployment to co-locate.`);
  return deployment;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function reactiveResources(options: BundleReactiveOptions, image: string, digest: string): GeneratedApplicationReactiveResource[] {
  const component = options.kind === 'queryGateway'
    ? 'query-gateway'
    : options.kind === 'scheduleControlWorker'
      ? 'schedule-control'
    : options.kind === 'projectionWorker'
      ? 'projection-worker'
      : options.kind === 'searchProjectionWorker'
        ? 'search-projection-worker'
        : options.kind === 'feedWorker'
          ? 'feed-worker'
          : 'stream-processor';
  const labels = { 'app.kubernetes.io/name': options.name, 'app.kubernetes.io/component': component, 'archimancy.com/graph': options.graphName };
  const metadata = (name: string) => ({
    name,
    namespace: options.namespace,
    labels,
    ...(options.includeWhen ? { annotations: { 'archimancy.com/include-when': options.includeWhen } } : {}),
  });
  // Keep a serving gateway or schedule control worker running until its
  // replacement passes readiness. Single-checkpoint workers still avoid overlap.
  const strategy = options.kind === 'queryGateway' || options.kind === 'scheduleControlWorker'
    ? queryGatewayRollout
    : { type: 'Recreate' };
  const permissions = options.permissions ?? [];
  const certificates = uniqueCaCertificates(options.caCertificates ?? []);
  if (certificates.length > 1) {
    throw new Error(
      `Generated reactive artifact ${options.name} currently supports one trust bundle; project multiple authorities into one Secret before compilation.`,
    );
  }
  const certificate = certificates[0];
  const caVolumeName = certificate
    ? `search-ca-${createHash('sha256').update(`${certificate.name}/${certificate.key}`).digest('hex').slice(0, 8)}`
    : undefined;
  const volumeMounts = [
    ...(options.privateProviderResources?.mounts ?? []),
    ...(options.workflowToken
      ? [{ name: 'workflow-token', mountPath: '/var/run/secrets/archimancy/workflow-token', readOnly: true }]
      : []),
    ...(options.serviceAccountToken
      ? [{
          name: options.serviceAccountToken.name,
          mountPath: options.serviceAccountToken.mountPath,
          readOnly: true,
        }]
      : []),
    ...(options.secretVolumes ?? []).map((volume) => ({
      name: volume.name,
      mountPath: volume.mountPath,
      readOnly: true,
    })),
    ...(certificate && caVolumeName
      ? [{ name: caVolumeName, mountPath: '/var/run/secrets/archimancy/search-ca', readOnly: true }]
      : []),
  ];
  const volumes = [
    ...(options.privateProviderResources?.volumes ?? []),
    ...(options.workflowToken
      ? [{ name: 'workflow-token', secret: { secretName: options.workflowToken.secretName, items: [{ key: options.workflowToken.key, path: 'token' }] } }]
      : []),
    ...(options.serviceAccountToken
      ? [{
          name: options.serviceAccountToken.name,
          projected: {
            defaultMode: 0o444,
            sources: [{
              serviceAccountToken: {
                path: options.serviceAccountToken.path,
                audience: options.serviceAccountToken.audience,
                expirationSeconds: options.serviceAccountToken.expirationSeconds ?? 3_600,
              },
            }],
          },
        }]
      : []),
    ...(options.secretVolumes ?? []).map((volume) => ({
      name: volume.name,
      secret: {
        secretName: volume.secretName,
        items: [{ key: volume.key, path: volume.path }],
      },
    })),
    ...(certificate && caVolumeName
      ? [{
          name: caVolumeName,
          secret: {
            secretName: certificate.name,
            optional: true,
            items: [{ key: certificate.key, path: 'ca.crt' }],
          },
        }]
      : []),
  ];
  const environment = [
    ...options.env,
    ...(certificate
      ? [{
          name: 'NODE_EXTRA_CA_CERTS',
          value: '/var/run/secrets/archimancy/search-ca/ca.crt',
        }]
      : []),
  ];
  const ownsServiceAccount = permissions.length > 0 || Boolean(options.serviceAccountToken);
  const groupMemberCount = options.processGroupMembers?.length ?? 1;
  const isLightweightReactiveWorker =
    options.kind === 'searchProjectionWorker' || options.kind === 'projectionWorker';
  const isDefaultSingleLimit = options.processorDeployment?.resources?.limits?.cpu === '1'
    && options.processorDeployment?.resources?.limits?.memory === '1024Mi';
  const groupOverrideResources = options.processorDeployment?.resources
    && !options.useDefaultGroupResources
    ? (isDefaultSingleLimit && options.layoutStreamRequestOverride
        ? { requests: options.processorDeployment.resources.requests }
        : options.processorDeployment.resources)
    : undefined;
  const processorResources = groupMemberCount > 1
    ? generatedStreamProcessorGroupResources(
        groupMemberCount,
        {
          ...(options.workingSetMiB !== undefined ? { workingSetMiB: options.workingSetMiB } : {}),
          ...(options.memoryRequestMiB !== undefined ? { memoryRequestMiB: options.memoryRequestMiB } : {}),
          ...(groupOverrideResources ? { resources: groupOverrideResources } : {}),
          ...(groupOverrideResources?.requests?.memory !== undefined ? { allowRequestBelowFloor: true } : {}),
        },
        options.name,
      )
    : options.processorDeployment?.resources
      ?? (isLightweightReactiveWorker ? generatedLightweightWorkerResources : generatedHttpWorkerResources)(
        options.workingSetMiB !== undefined || options.memoryRequestMiB !== undefined || options.resources !== undefined
          ? {
              ...(options.workingSetMiB !== undefined ? { workingSetMiB: options.workingSetMiB } : {}),
              ...(options.memoryRequestMiB !== undefined ? { memoryRequestMiB: options.memoryRequestMiB } : {}),
              ...(options.resources !== undefined ? { resources: options.resources } : {}),
            }
          : undefined,
      );
  const servesHttpTraffic = options.kind === 'queryGateway' || options.kind === 'scheduleControlWorker' || options.kind === 'feedWorker';
  const resources: GeneratedApplicationReactiveResource[] = [
    ...(ownsServiceAccount ? [{ apiVersion: 'v1', kind: 'ServiceAccount', metadata: metadata(options.name) }] : []),
    { apiVersion: 'apps/v1', kind: 'Deployment', metadata: metadata(options.name), spec: { replicas: options.replicas, selector: { matchLabels: labels }, strategy, template: { metadata: { labels, annotations: { 'archimancy.com/digest': digest } }, spec: { ...(ownsServiceAccount ? { serviceAccountName: options.name } : {}), ...(options.processorDeployment?.nodeSelector ? { nodeSelector: options.processorDeployment.nodeSelector } : {}), topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels), affinity: generatedPreferredHostnamePodAntiAffinity(labels), terminationGracePeriodSeconds: servesHttpTraffic ? generatedHttpTerminationGracePeriodSeconds : 30, containers: [{ name: 'runtime', image, imagePullPolicy: 'IfNotPresent', command: ['node', '/app/runtime.mjs'], env: withNodeHeapCeiling(environment, processorResources), ...(volumeMounts.length > 0 ? { volumeMounts } : {}), ports: [{ name: 'http', containerPort: options.port }], ...(servesHttpTraffic ? { lifecycle: generatedHttpPreStopLifecycle } : {}), readinessProbe: { httpGet: { path: '/ready', port: 'http' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 }, ...generatedLivenessWithStartupProbe({ httpGet: { path: '/live', port: 'http' }, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 6 }), resources: processorResources }], ...(volumes.length > 0 ? { volumes } : {}) } } } },
    { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: metadata(options.name), spec: { podSelector: { matchLabels: labels }, policyTypes: ['Ingress'], ingress: [{ ports: [{ protocol: 'TCP', port: options.port }] }] } },
  ];
  resources.push(...gatewayKubernetesRbacResources(options, permissions, labels));
  if (options.kind === 'queryGateway' || options.kind === 'scheduleControlWorker' || options.kind === 'feedWorker') resources.push({ apiVersion: 'v1', kind: 'Service', metadata: metadata(options.name), spec: { selector: labels, trafficDistribution: 'PreferClose', ports: [{ name: 'http', port: options.port, targetPort: 'http' }] } });
  if (options.processorDeployment) {
    const disruption = options.processorDeployment.disruption;
    const singleReplica = typeof options.replicas === 'number' && options.replicas < 2;
    if (!singleReplica && !('disabled' in disruption)) resources.push({
      apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: metadata(options.name),
      spec: { ...disruption, selector: { matchLabels: labels } },
    });
  } else {
  if (typeof options.replicas === 'number' && options.replicas > 1) resources.push({ apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: metadata(options.name), spec: { maxUnavailable: 1, selector: { matchLabels: labels } } });
  if (typeof options.replicas === 'string') resources.push({ apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: metadata(options.name), spec: { maxUnavailable: reactiveMaxUnavailable(options.replicas), selector: { matchLabels: labels } } });
  }
  return resources;
}

function uniqueCaCertificates(
  certificates: readonly ReactiveCaCertificate[],
): readonly ReactiveCaCertificate[] {
  const values = new Map<string, ReactiveCaCertificate>();
  for (const certificate of certificates) {
    values.set(`${certificate.name}/${certificate.key}`, certificate);
  }
  return [...values.values()].sort((left, right) =>
    `${left.name}/${left.key}`.localeCompare(`${right.name}/${right.key}`));
}

function gatewayKubernetesRbacResources(
  options: { readonly name: string; readonly namespace: string; readonly includeWhen?: string },
  permissions: readonly GatewayKubernetesPermission[],
  labels: Readonly<Record<string, string>>,
): readonly GeneratedApplicationReactiveResource[] {
  if (permissions.length === 0) return [];
  const annotations = options.includeWhen ? { 'archimancy.com/include-when': options.includeWhen } : undefined;
  const resources: GeneratedApplicationReactiveResource[] = [];
  const fixedNamespaces = new Map<string, GatewayKubernetesPermission[]>();
  const clusterPermissions: GatewayKubernetesPermission[] = [];
  for (const permission of permissions) {
    if (permission.scope === 'Namespaced' && permission.namespace) {
      const values = fixedNamespaces.get(permission.namespace) ?? [];
      values.push(permission);
      fixedNamespaces.set(permission.namespace, values);
    } else clusterPermissions.push(permission);
  }
  for (const [namespace, scoped] of fixedNamespaces) {
    const suffix = namespace === options.namespace ? '' : `-${createHash('sha256').update(namespace).digest('hex').slice(0, 8)}`;
    const name = `${options.name}${suffix}`.slice(0, 63).replace(/-+$/g, '');
    resources.push({
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role',
      metadata: { name, namespace, labels, ...(annotations ? { annotations } : {}) },
      rules: kubernetesPermissionRules(scoped),
    });
    resources.push({
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding',
      metadata: { name, namespace, labels, ...(annotations ? { annotations } : {}) },
      subjects: [{ kind: 'ServiceAccount', name: options.name, namespace: options.namespace }],
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
    });
  }
  if (clusterPermissions.length > 0) {
    resources.push({
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole',
      metadata: { name: options.name, labels, ...(annotations ? { annotations } : {}) },
      rules: kubernetesPermissionRules(clusterPermissions),
    });
    resources.push({
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding',
      metadata: { name: options.name, labels, ...(annotations ? { annotations } : {}) },
      subjects: [{ kind: 'ServiceAccount', name: options.name, namespace: options.namespace }],
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: options.name },
    });
  }
  return resources;
}

function kubernetesPermissionRules(permissions: readonly GatewayKubernetesPermission[]) {
  const grouped = new Map<string, { apiGroups: string[]; resources: string[]; verbs: string[] }>();
  for (const permission of permissions) {
    const verbs = [...new Set(permission.verbs ?? ['get', 'list', 'watch'])].sort();
    // RBAC grants every listed verb over every listed resource. Grouping only
    // by API group would accidentally widen a narrow `jobs/get` requirement to
    // the full CronJob mutation verb set.
    const key = `${permission.apiGroup}\0${verbs.join(',')}`;
    const rule = grouped.get(key) ?? { apiGroups: [permission.apiGroup], resources: [], verbs };
    if (!rule.resources.includes(permission.resource)) rule.resources.push(permission.resource);
    grouped.set(key, rule);
  }
  return [...grouped.values()].map((rule) => ({
    ...rule,
    resources: rule.resources.sort(),
    verbs: rule.verbs.sort(),
  }));
}

function reactiveMaxUnavailable(replicas: string): number {
  const match = /^\$\{(.+)\}$/.exec(replicas);
  if (!match?.[1]) throw new Error(`Reactive workload replicas must be a serialized installation expression, received ${JSON.stringify(replicas)}.`);
  // Never emit maxUnavailable: 0 — a zero disruption budget permanently blocks
  // node drains and cluster consolidation when dynamic replicas evaluates to 1.
  return 1;
}

function reactiveEnvironmentInteger(value: number | string): string {
  if (typeof value === 'number') return String(value);
  const expression = /^\$\{(.+)\}$/.exec(value)?.[1];
  if (!expression) throw new Error(`Reactive processor capacity must be an integer or serialized installation expression, received ${JSON.stringify(value)}.`);
  return `\${string(${expression})}`;
}

/** Operation ids under which an object store's gateway may call the query that resolves its publications. */
function objectPublicationOperations(graph: ApplicationGraph, queryNodeId: string): readonly string[] {
  return graph.nodes.flatMap(node => node.kind === 'objectStore' && node.publicationQuery?.nodeId === queryNodeId
    ? [`archimancy://objects/${node.name}/publication`] : []);
}

function gatewayAcceptsTaskQueryAdmission(graph: ApplicationGraph, gateway: ApplicationGatewayNode): boolean {
  return graph.nodes.some(node => (node.kind === 'taskHandler' || node.kind === 'aiAgent')
    && (node.queries ?? []).some(binding =>
      gateway.queries.some(query => query.nodeId === binding.query.nodeId)));
}

function gatewayEnvironment(
  graph: ApplicationGraph,
  gateway: ApplicationGatewayNode,
  queries: readonly ApplicationQueryNode[],
  commands: readonly GatewayCommandContract[],
  subscriptions: readonly GatewayStreamSubscriptionContract[],
  eventLog: ApplicationProviderNode | undefined,
  receivesInternalOperations: boolean,
  selectedAssemblyProfile?: string,
): readonly Record<string, unknown>[] {
  if (!gateway.cursorSecret) return [];
  const selector = applicationGatewayProfileSelector(gateway, graph);
  const profileSelector = selector && selectedAssemblyProfile ? selectedAssemblyProfile : selector;
  const onlineProviders = queries.flatMap((query) => query.projection?.storage === 'online' ? [gatewayOnlineProjectionContract(graph, query)] : []);
  const analyticalProviders = queries.flatMap((query) => query.projection?.storage === 'analytical' ? [gatewayAnalyticalProjectionContract(graph, query)] : []);
  const searchProviders = queries.flatMap((query) =>
    query.search ? [gatewaySearchContract(graph, query)] : []);
  return uniqueEnvironment([
    { name: 'ARCHIMANCY_CURSOR_SECRET', valueFrom: { secretKeyRef: { name: gateway.cursorSecret.name, key: gateway.cursorSecret.key } } },
    ...(gatewayAcceptsTaskQueryAdmission(graph, gateway) ? [{
      name: 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET',
      // Preserve the Kubernetes projection shared with the worker. Portable
      // deployment uses the dedicated task-query credential dependency.
      valueFrom: { secretKeyRef: { name: gateway.cursorSecret.name, key: gateway.cursorSecret.key } },
    }] : []),
    {
      name: 'ARCHIMANCY_CONTEXT_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: `${kubernetesName(graph.metadata.name)}-context`,
          key: 'key',
        },
      },
    },
    ...(profileSelector
      ? [{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: profileSelector }]
      : []),
    ...(receivesInternalOperations || gateway.queries.some(query => objectPublicationOperations(graph, query.nodeId).length > 0)
      || graph.nodes.some(node => node.kind === 'server'
      && node.routes.some(route => route.functionNative?.queryBindings?.some(binding =>
        gateway.queries.some(query => query.nodeId === binding.query.nodeId))))
      ? [{
          name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
          valueFrom: {
            secretKeyRef: {
              name: `${kubernetesName(graph.metadata.name)}-internal-operation`,
              key: 'key',
            },
          },
        }]
      : []),
    { name: 'ARCHIMANCY_APPLICATION_NAME', value: graph.metadata.name },
    { name: 'ARCHIMANCY_NAMESPACE', value: applicationGraphStringValue(gateway.deployment?.namespace) ?? 'default' },
    ...(queries.some((query) => (query.actorBindings?.length ?? 0) > 0)
      ? [{ name: 'ARCHIMANCY_ACTOR_RUNTIME_REQUIRED', value: 'true' }]
      : []),
    ...queries.flatMap((query) => query.kubernetes?.namespace && serializedInstallationExpression(query.kubernetes.namespace)
      ? [{ name: kubernetesQueryNamespaceEnvironmentName(query.id), value: query.kubernetes.namespace }]
      : []),
    ...uniqueDatabaseRuntimes(queries.map((query) => query.database).filter((database): database is ApplicationReactiveDatabaseRuntimeContract => Boolean(database))).flatMap(reactiveDatabaseEnvironment),
    ...uniqueCommandDatabases(commands).flatMap(reactiveDatabaseEnvironment),
    ...uniqueDatabaseRuntimes(subscriptions.map(({ stream }) => stream.database)).flatMap(reactiveDatabaseEnvironment),
    ...onlineProviders.flatMap((contract) => gatewayOnlineProjectionEnvironment(contract)),
    ...analyticalProviders.flatMap((contract) => gatewayAnalyticalProjectionEnvironment(contract)),
    ...searchProviders.flatMap((contract) =>
      searchProviderCredentialEnvironment(contract, gateway.deployment?.namespace ?? 'default')),
    ...eventLogEnvironment(eventLog),
  ]);
}

function applicationGatewayProfileSelector(
  gateway: ApplicationGatewayNode,
  graph?: ApplicationGraph,
): string | undefined {
  const selectors = [
    gateway.authenticationProfile?.selector,
    gateway.identityReadinessProfile?.selector,
    ...(graph
      ? gateway.queries.flatMap((reference) => {
          const query = graphNodes(graph).get(reference.nodeId);
          if (query?.kind !== 'query' || !query.search) return [];
          const selection = objectConfig(
            gatewaySearchContract(graph, query).providerConfig,
          );
          return selection.kind === 'application-provider-selection'
            && typeof selection.selector === 'string'
            ? [selection.selector]
            : [];
        })
      : []),
  ].filter((selector): selector is string => Boolean(selector));
  if (selectors.length === 0) return undefined;
  if (!selectors.every((selector) => selector === selectors[0])) {
    throw new Error(
      `Generated application gateway ${gateway.id} has incompatible profiled identity selectors.`,
    );
  }
  const selector = selectors[0]!;
  const match = /^schema\.spec\.([A-Za-z_][A-Za-z0-9_.]*)$/u.exec(selector);
  if (!match?.[1]) {
    throw new Error(
      `Generated application gateway ${gateway.id} identity selector ${JSON.stringify(selector)} cannot be lowered to a workload profile binding.`,
    );
  }
  return `\${schema.spec.${match[1]}}`;
}

function searchProjectionEnvironment(
  work: SearchProjectionWorkItem,
): readonly Record<string, unknown>[] {
  const database = work.contract.query.database;
  if (!database) return [];
  return uniqueEnvironment([
    {
      name: 'ARCHIMANCY_CURSOR_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: work.cursorSecret.name,
          key: work.cursorSecret.key,
        },
      },
    },
    ...reactiveDatabaseEnvironment(database),
    ...(work.profileSelector
      ? [{ name: 'ARCHIMANCY_PROFILE_VARIANT', value: work.profileSelector }]
      : []),
    ...searchProviderCredentialEnvironment(
      work.contract,
      work.namespace,
    ),
  ]);
}

function gatewaySearchCaCertificates(
  graph: ApplicationGraph,
  queries: readonly ApplicationQueryNode[],
  workloadNamespace: string,
): readonly ReactiveCaCertificate[] {
  return uniqueCaCertificates(
    queries.flatMap((query) =>
      query.search
        ? searchCaCertificates(
            gatewaySearchContract(graph, query),
            workloadNamespace,
          )
        : []),
  );
}

function searchCaCertificates(
  contract: GatewaySearchContract,
  workloadNamespace: string,
): readonly ReactiveCaCertificate[] {
  const reference = selectedSearchCaReference(
    contract.providerConfig,
    contract.index.search.logicalIdentity.name,
  );
  if (!reference) return [];
  if (
    reference.namespace
    && applicationGraphStringValue(reference.namespace)
      !== applicationGraphStringValue(workloadNamespace)
  ) {
    throw new Error(
      `Generated search ${contract.query.id} cannot mount OpenSearch CA Secret ${reference.name} from namespace ${reference.namespace}; project trust into the workload namespace.`,
    );
  }
  return [{ name: reference.name, key: reference.key }];
}

function searchProviderCredentialEnvironment(
  contract: GatewaySearchContract,
  workloadNamespace: string,
): readonly Record<string, unknown>[] {
  const digest = createHash('sha256')
    .update(contract.query.id)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  const reference = selectedSearchCredentialReference(
    contract.providerConfig,
    contract.index.search.logicalIdentity.name,
  );
  if (!reference) return [];
  if (
    reference.namespace
    && applicationGraphStringValue(reference.namespace) !== applicationGraphStringValue(workloadNamespace)
  ) {
    throw new Error(
      `Generated search ${contract.query.id} cannot mount OpenSearch credential Secret ${reference.name} from namespace ${reference.namespace}; deploy the gateway/worker there or project an application-owned Secret.`,
    );
  }
  return [
    {
      name: `ARCHIMANCY_SEARCH_USERNAME_${digest}`,
      valueFrom: {
        secretKeyRef: {
          name: reference.name,
          key: 'username',
          optional: true,
        },
      },
    },
    {
      name: `ARCHIMANCY_SEARCH_PASSWORD_${digest}`,
      valueFrom: {
        secretKeyRef: {
          name: reference.name,
          key: 'password',
          optional: true,
        },
      },
    },
  ];
}

function selectedSearchCaReference(
  configuration: Readonly<Record<string, unknown>>,
  fallbackName: string,
): { readonly name: string; readonly key: string; readonly namespace?: string } | undefined {
  if (configuration.kind !== 'application-provider-selection') {
    return searchCaReference(configuration, fallbackName);
  }
  const selector = typeof configuration.selector === 'string'
    ? configuration.selector
    : undefined;
  const cases = objectConfig(configuration.cases);
  const fallback = objectConfig(configuration.default);
  if (!selector) {
    throw new Error('Profiled Search provider is missing its selector.');
  }
  const branches = Object.entries(cases).map(([variant, value]) => [
    variant,
    searchCaReference(objectConfig(value), fallbackName),
  ] as const);
  const fallbackReference = searchCaReference(fallback, fallbackName);
  const references = [
    ...branches.map(([, reference]) => reference),
    fallbackReference,
  ].filter((reference): reference is { readonly name: string; readonly key: string; readonly namespace?: string } => Boolean(reference));
  if (references.length === 0) return undefined;
  const fallbackSecret = fallbackReference?.name ?? 'archimancy-search-ca-unused';
  const nameExpression = branches.reduceRight(
    (otherwise, [variant, reference]) =>
      `${selector} == ${JSON.stringify(variant)} ? ${installationCelStringOperand(reference?.name ?? 'archimancy-search-ca-unused')} : (${otherwise})`,
    installationCelStringOperand(fallbackSecret),
  );
  const keys = new Set(references.map((reference) => reference.key));
  const namespaces = new Set(
    references.map((reference) => reference.namespace).filter(Boolean),
  );
  if (keys.size > 1 || namespaces.size > 1) {
    throw new Error(
      'Profiled Search CA Secrets must use one key and be projected into one workload namespace.',
    );
  }
  return {
    name: `\${${nameExpression}}`,
    key: [...keys][0] ?? 'ca.crt',
    ...([...namespaces][0] ? { namespace: [...namespaces][0] } : {}),
  };
}

function searchCaReference(
  configuration: Readonly<Record<string, unknown>>,
  fallbackName: string,
): { readonly name: string; readonly key: string; readonly namespace?: string } | undefined {
  if (configuration.kind !== 'opensearch') return undefined;
  const tls = objectConfig(configuration.tls);
  const source = stringConfig(tls.source)
    || (configuration.provision === false ? undefined : 'generated');
  if (!source) return undefined;
  const name = source === 'generated'
    ? `${stringConfig(configuration.name) || fallbackName}-http-cert`
    : stringConfig(tls.secretName);
  if (!name) {
    throw new Error(
      `OpenSearch ${source} TLS requires a concrete CA-bearing Secret.`,
    );
  }
  const namespace = stringConfig(configuration.namespace);
  return {
    name,
    key: 'ca.crt',
    ...(namespace ? { namespace } : {}),
  };
}

function selectedSearchCredentialReference(
  configuration: Readonly<Record<string, unknown>>,
  fallbackName: string,
): { readonly name: string; readonly namespace?: string } | undefined {
  if (configuration.kind !== 'application-provider-selection') {
    return searchCredentialReference(configuration, fallbackName);
  }
  const selector = typeof configuration.selector === 'string'
    ? configuration.selector
    : undefined;
  const cases = objectConfig(configuration.cases);
  const fallback = objectConfig(configuration.default);
  if (!selector) {
    throw new Error('Profiled Search provider is missing its selector.');
  }
  const branches = Object.entries(cases).map(([variant, value]) => [
    variant,
    searchCredentialReference(objectConfig(value), fallbackName),
  ] as const);
  const fallbackReference = searchCredentialReference(fallback, fallbackName);
  const references = [
    ...branches.map(([, reference]) => reference),
    fallbackReference,
  ].filter((reference): reference is { readonly name: string; readonly namespace?: string } => Boolean(reference));
  if (references.length === 0) return undefined;
  const fallbackSecret = fallbackReference?.name ?? 'archimancy-search-credentials-unused';
  const nameExpression = branches.reduceRight(
    (otherwise, [variant, reference]) =>
      `${selector} == ${JSON.stringify(variant)} ? ${installationCelStringOperand(reference?.name ?? 'archimancy-search-credentials-unused')} : (${otherwise})`,
    installationCelStringOperand(fallbackSecret),
  );
  const namespaces = new Set(
    references.map((reference) => reference.namespace).filter(Boolean),
  );
  if (namespaces.size > 1) {
    throw new Error(
      'Profiled Search credential Secrets must be projected into one workload namespace.',
    );
  }
  return {
    name: `\${${nameExpression}}`,
    ...([...namespaces][0] ? { namespace: [...namespaces][0] } : {}),
  };
}

function searchCredentialReference(
  configuration: Readonly<Record<string, unknown>>,
  fallbackName: string,
): { readonly name: string; readonly namespace?: string } | undefined {
  if (configuration.kind !== 'opensearch') return undefined;
  const explicit = objectConfig(configuration.adminCredentialsSecret);
  const name = stringConfig(explicit.name)
    || (configuration.provision === false
      ? undefined
      : `${stringConfig(configuration.name) || fallbackName}-admin-password`);
  if (!name) return undefined;
  const namespace = stringConfig(explicit.namespace)
    || stringConfig(configuration.namespace);
  return { name, ...(namespace ? { namespace } : {}) };
}

function kubernetesQueryNamespaceEnvironmentName(queryId: string): string {
  return `ARCHIMANCY_KUBERNETES_QUERY_${createHash('sha256').update(queryId).digest('hex').slice(0, 12).toUpperCase()}_NAMESPACE`;
}

function serializedInstallationExpression(value: string): boolean {
  return value.startsWith('${') && value.endsWith('}');
}

function installationCelStringOperand(value: string): string {
  return serializedInstallationExpression(value)
    ? `(${value.slice(2, -1)})`
    : JSON.stringify(value);
}

function projectionEnvironment(stream: ApplicationStreamNode, config: Readonly<Record<string, unknown>>): readonly Record<string, unknown>[] {
  const credentials = objectConfig(config.credentialsSecret);
  const credentialName = stringConfig(credentials.name);
  const optionalCredentials = credentials.optional === true;
  return [
    ...reactiveDatabaseEnvironment(stream.database),
    { name: 'ARCHIMANCY_CLICKHOUSE_ENDPOINT', value: clickHouseEndpoint(config) },
    { name: 'ARCHIMANCY_CLICKHOUSE_DATABASE', value: applicationGraphStringValue(config.database) || 'default' },
    ...(credentialName ? [
      { name: 'ARCHIMANCY_CLICKHOUSE_USERNAME', valueFrom: { secretKeyRef: { name: credentialName, key: stringConfig(config.usernameKey) || 'username', ...(optionalCredentials ? { optional: true } : {}) } } },
      { name: 'ARCHIMANCY_CLICKHOUSE_PASSWORD', valueFrom: { secretKeyRef: { name: credentialName, key: stringConfig(config.passwordKey) || 'password', ...(optionalCredentials ? { optional: true } : {}) } } },
    ] : []),
  ];
}

function onlineProjectionEnvironment(stream: ApplicationStreamNode, authentication: Readonly<Record<string, unknown>>, config: Readonly<Record<string, unknown>>, graphName: string): readonly Record<string, unknown>[] {
  const secret = objectConfig(authentication.secret);
  const name = stringConfig(secret.name);
  const dynamicAuthentication = applicationGraphBooleanCondition(authentication.mode);
  return [
    ...reactiveDatabaseEnvironment(stream.database),
    { name: 'ARCHIMANCY_VALKEY_HOST', value: valkeyHost(config, graphName, stream) },
    { name: 'ARCHIMANCY_VALKEY_PORT', value: reactiveEnvironmentInteger(applicationGraphNumberValue(config.port) ?? 6379) },
    ...((stringConfig(authentication.mode) === 'password' || dynamicAuthentication) && name
      ? [{ name: 'ARCHIMANCY_VALKEY_PASSWORD', valueFrom: { secretKeyRef: { name, key: stringConfig(authentication.key) || 'password', ...(dynamicAuthentication ? { optional: true } : {}) } } }]
      : []),
  ];
}

function gatewayOnlineProjectionEnvironment(contract: GatewayOnlineProjectionContract): readonly Record<string, unknown>[] {
  const authentication = objectConfig(contract.config.authentication);
  const secret = objectConfig(authentication.secret);
  const name = stringConfig(secret.name);
  const dynamicAuthentication = applicationGraphBooleanCondition(authentication.mode);
  return [
    { name: valkeyHostEnvironmentName(contract.provider.id), value: valkeyHost(contract.config, contract.provider.name, contract.stream) },
    { name: valkeyPortEnvironmentName(contract.provider.id), value: reactiveEnvironmentInteger(applicationGraphNumberValue(contract.config.port) ?? 6379) },
    ...((stringConfig(authentication.mode) === 'password' || dynamicAuthentication) && name ? [{
      name: valkeyPasswordEnvironmentName(contract.provider.id),
      valueFrom: { secretKeyRef: { name, key: stringConfig(authentication.key) || 'password', ...(dynamicAuthentication ? { optional: true } : {}) } },
    }] : []),
  ];
}

function gatewayAnalyticalProjectionEnvironment(contract: GatewayAnalyticalProjectionContract): readonly Record<string, unknown>[] {
  const credentials = objectConfig(contract.config.credentialsSecret);
  const name = stringConfig(credentials.name);
  const optionalCredentials = credentials.optional === true;
  const enabled = applicationGraphBooleanCondition(contract.config.enabled);
  const enabledValue = enabled?.startsWith('${') && enabled.endsWith('}')
    ? `\${string(${enabled.slice(2, -1)})}`
    : enabled ?? 'true';
  return [
    { name: clickHouseGatewayEnvironmentName(contract.provider.id, 'ENDPOINT'), value: clickHouseEndpoint(contract.config) },
    { name: clickHouseGatewayEnvironmentName(contract.provider.id, 'DATABASE'), value: applicationGraphStringValue(contract.config.database) || 'default' },
    { name: clickHouseGatewayEnvironmentName(contract.provider.id, 'ENABLED'), value: enabledValue },
    ...(name ? [
      { name: clickHouseGatewayEnvironmentName(contract.provider.id, 'USERNAME'), valueFrom: { secretKeyRef: { name, key: stringConfig(contract.config.usernameKey) || 'username', ...(optionalCredentials ? { optional: true } : {}) } } },
      { name: clickHouseGatewayEnvironmentName(contract.provider.id, 'PASSWORD'), valueFrom: { secretKeyRef: { name, key: stringConfig(contract.config.passwordKey) || 'password', ...(optionalCredentials ? { optional: true } : {}) } } },
    ] : []),
  ];
}

function databaseBindingSource(database: ApplicationReactiveDatabaseRuntimeContract): string {
  const access = database.access ? `{ kind: 'postgresRls', context: { kind: 'applicationTrustedContext', name: ${JSON.stringify(database.access.context)}, schema: undefined, contract: { source: 'identity-provider', trust: 'server-admitted', jsonSchema: ${JSON.stringify(database.access.contextSchema)} } }, column: ${JSON.stringify(database.access.column)}, default: ${JSON.stringify(database.access.default ?? 'required')}, setting: ${JSON.stringify(database.access.setting)} }` : 'undefined';
  const modelAccess = database.modelAccess?.length
    ? `[${database.modelAccess.map((entry) => `{ kind: 'postgresRls', context: { kind: 'applicationTrustedContext', name: ${JSON.stringify(entry.context)}, schema: undefined, contract: { source: 'identity-provider', trust: 'server-admitted', jsonSchema: ${JSON.stringify(entry.contextSchema)} } }, column: ${JSON.stringify(entry.column)}, default: 'required', setting: ${JSON.stringify(entry.setting)} }`).join(', ')}]`
    : 'undefined';
  return `{ kind: 'applicationDatabase', name: ${JSON.stringify(database.name)}, provider: { kind: 'postgres' }, schema: {}, ...((${access}) ? { access: ${access} } : {}), ...((${modelAccess}) ? { modelAccess: ${modelAccess} } : {}) }`;
}

function graphReadNames(graph: ApplicationGraph, query: ApplicationQueryNode): readonly string[] {
  const nodes = graphNodes(graph);
  const names = new Set<string>();
  for (const read of query.reads) {
    const node = nodes.get(read.model.nodeId);
    if (node?.kind !== 'model' && node?.kind !== 'crd') throw new Error(`Generated query ${query.id} references missing readable model ${read.model.nodeId}.`);
    names.add(node.name);
    if (!read.relationship) continue;
    const relationships = node.common?.relationships ?? [];
    const relationship = relationships.find((candidate) => candidate.name === read.relationship);
    if (!relationship) throw new Error(`Generated query ${query.id} references missing relationship ${node.name}.${read.relationship}.`);
    names.add(canonicalGraphModelName(graph, relationship.target));
  }
  return [...names].sort();
}

function canonicalGraphModelName(graph: ApplicationGraph, value: string): string {
  const direct = graph.nodes.find((node) => (node.kind === 'model' || node.kind === 'crd') && node.name === value);
  if (direct) return direct.name;
  const native = graph.nodes.find((node) => {
    if (node.kind === 'model') return node.native?.artifact.name === value;
    if (node.kind === 'crd') return node.resource.plural === value || node.resource.kind === value;
    return false;
  });
  return native?.name ?? value;
}

function graphNodes(graph: ApplicationGraph): ReadonlyMap<string, ApplicationGraph['nodes'][number]> { return new Map(graph.nodes.map((node) => [node.id, node])); }
function requiredProvider(nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>, id: string, owner: string): ApplicationProviderNode { const node = nodes.get(id); if (node?.kind !== 'provider') throw new Error(`${owner} references missing provider ${id}.`); return node; }
function assertResolved(owner: string, callback: string, unresolved?: readonly string[]): void { if (unresolved?.length) throw new Error(`${owner} ${callback} callback cannot be emitted because it captures unresolved local identifier(s): ${unresolved.map((identifier) => JSON.stringify(identifier)).join(', ')}. Move them to module scope or keep this declaration runtime-only.`); }
function reactiveDatabaseEnvironment(database: ApplicationDatabaseRuntimeConnection & { readonly connectionEnvName: string }): readonly Record<string, unknown>[] {
  return database.connectionKind === 'provider' ? []
    : [{ name: database.connectionEnvName, valueFrom: { secretKeyRef: { name: database.secretName, key: database.secretKey } } }];
}

function assertReactiveDatabaseConnection(
  graph: ApplicationGraph,
  database: ApplicationDatabaseRuntimeConnection & { readonly connectionEnvName: string },
  namespace: string,
  owner: string,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  consumerNodeId: string,
  readLocalConnections?: () => ReturnType<typeof applicationImplementationRuntimeConnections>,
): void {
  if (database.connectionKind !== 'provider' || executionTarget !== 'local') {
    assertKubernetesDatabaseConnection(database, owner);
    assertResourceNamespace(database.secretNamespace, namespace, `${owner} PostgreSQL Secret ${database.secretName}`);
    return;
  }
  const rows = readLocalConnections?.() ?? applicationImplementationRuntimeConnections(graph, requireSelectedReactiveDatabasePlan(graph, owner));
  const matches = rows.filter(connection =>
    connection.consumerNodeId === consumerNodeId
    && sameApplicationTransactionalDatabase(graph, connection.providerNodeId, database.providerNodeId)
    && connection.connectionEnvName === database.connectionEnvName);
  if (matches.length !== 1 || !matches[0]?.runtimeAdapter.startsWith('@archimancy/runtime-postgres')) {
    throw new Error(`${owner} has no exact selected PostgreSQL runtime connection for ${consumerNodeId}.`);
  }
  // The API-owned lifecycle supplies this existing typed runtime slot. A local
  // declaration must not invent a Kubernetes Secret or a database URL here.
}
function requireSelectedReactiveDatabasePlan(graph: ApplicationGraph, owner: string) {
  const plan = selectedApplicationImplementationPlanAuthority(graph);
  if (!plan) throw new Error(`${owner} requires trusted selected provider authority for its local database connection.`);
  return plan;
}
function assertResourceNamespace(resourceNamespace: unknown, workloadNamespace: unknown, owner: string): void {
  const resource = applicationGraphStringValue(resourceNamespace);
  const workload = applicationGraphStringValue(workloadNamespace);
  if (!resource || !workload || resource === workload) return;
  const possible = serializedInstallationLiteralResults(resource);
  if (possible && possible.every((candidate) => candidate === null || candidate === workload)) return;
  throw new Error(`${owner} is in namespace ${resource}, but its generated workload is in ${workload}. Kubernetes cannot mount cross-namespace Secrets.`);
}

/**
 * Proves the result set of the narrow conditional form emitted by profiled
 * provider selection. Conditions are deliberately ignored; only terminal
 * JSON-string/null branches are admitted. Any reference, function, malformed
 * expression, or other value fails closed at the mount boundary.
 */
function serializedInstallationLiteralResults(value: string): readonly (string | null)[] | undefined {
  if (!serializedInstallationExpression(value)) return undefined;
  return conditionalLiteralResults(value.slice(2, -1).trim());
}

function conditionalLiteralResults(source: string): readonly (string | null)[] | undefined {
  const expression = stripBalancedParentheses(source);
  const conditional = topLevelConditional(expression);
  if (conditional) {
    const consequent = conditionalLiteralResults(conditional.consequent);
    const alternate = conditionalLiteralResults(conditional.alternate);
    return consequent && alternate ? [...consequent, ...alternate] : undefined;
  }
  if (expression === 'null') return [null];
  if (expression.startsWith('"') && expression.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(expression);
      return typeof parsed === 'string' ? [parsed] : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function stripBalancedParentheses(source: string): string {
  let result = source.trim();
  while (result.startsWith('(') && result.endsWith(')') && matchingClosingParenthesis(result, 0) === result.length - 1) {
    result = result.slice(1, -1).trim();
  }
  return result;
}

function topLevelConditional(source: string): { readonly consequent: string; readonly alternate: string } | undefined {
  let depth = 0;
  let quote: '"' | "'" | undefined;
  let escaped = false;
  let question = -1;
  let nestedQuestions = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(' || character === '[' || character === '{') {
      depth += 1;
      continue;
    }
    if (character === ')' || character === ']' || character === '}') {
      depth -= 1;
      if (depth < 0) return undefined;
      continue;
    }
    if (depth !== 0) continue;
    if (character === '?') {
      if (question < 0) question = index;
      else nestedQuestions += 1;
      continue;
    }
    if (character === ':' && question >= 0) {
      if (nestedQuestions > 0) {
        nestedQuestions -= 1;
        continue;
      }
      return {
        consequent: source.slice(question + 1, index).trim(),
        alternate: source.slice(index + 1).trim(),
      };
    }
  }
  return undefined;
}

function matchingClosingParenthesis(source: string, start: number): number {
  let depth = 0;
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}
function uniqueDatabaseRuntimes(
  databases: readonly ApplicationReactiveDatabaseRuntimeContract[],
  graph?: ApplicationGraph,
): readonly ApplicationReactiveDatabaseRuntimeContract[] {
  const result = new Map<string, ApplicationReactiveDatabaseRuntimeContract>();
  for (const database of databases) {
    const previous = result.get(database.name);
    if (previous && serializedDatabaseRuntime(previous) !== serializedDatabaseRuntime(database)) {
      throw new Error(`Generated reactive runtimes contain conflicting database contracts named ${database.name}.`);
    }
    const mergedModelAccess = mergeReactiveDatabaseModelAccess(
      database.name,
      database.access,
      [...(previous?.modelAccess ?? []), ...(database.modelAccess ?? []), ...graphDatabaseModelAccess(graph, database.name)],
    );
    const { modelAccess: _ignored, ...base } = database;
    result.set(database.name, mergedModelAccess.length > 0 ? { ...base, modelAccess: mergedModelAccess } : base);
  }
  return [...result.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function graphDatabaseModelAccess(
  graph: ApplicationGraph | undefined,
  databaseName: string,
): readonly NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number][] {
  if (!graph) return [];
  const entries: NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number][] = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'model') continue;
    const runtime = node.runtime;
    const access = runtime?.nativeRelational?.access;
    if (!runtime || !access || !access.contextSchema) continue;
    if ((runtime.authorityName ?? runtime.database) !== databaseName) continue;
    entries.push({
      context: access.context,
      contextSchema: access.contextSchema,
      setting: access.setting,
      column: access.property,
    });
  }
  return entries;
}

function mergeReactiveDatabaseModelAccess(
  databaseName: string,
  databaseAccess: ApplicationReactiveDatabaseRuntimeContract['access'],
  candidates: readonly NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number][],
): readonly NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number][] {
  const bySetting = new Map<string, NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number]>();
  if (databaseAccess) {
    bySetting.set(databaseAccess.setting.toLowerCase(), {
      context: databaseAccess.context,
      contextSchema: databaseAccess.contextSchema,
      setting: databaseAccess.setting,
      column: databaseAccess.column,
    });
  }
  const unique: NonNullable<ApplicationReactiveDatabaseRuntimeContract['modelAccess']>[number][] = [];
  const seen = new Set<string>();
  for (const entry of candidates) {
    const settingLower = entry.setting.toLowerCase();
    const existing = bySetting.get(settingLower);
    if (existing) {
      if (
        existing.context !== entry.context
        || canonicalJsonV1String(existing.contextSchema) !== canonicalJsonV1String(entry.contextSchema)
      ) {
        throw new Error(
          `Generated reactive database ${databaseName} binds PostgreSQL RLS setting ${entry.setting} to incompatible trusted contexts ${existing.context} and ${entry.context}.`,
        );
      }
    } else {
      bySetting.set(settingLower, entry);
    }
    if (
      databaseAccess
      && (databaseAccess.default ?? 'required') === 'required'
      && databaseAccess.setting === entry.setting
      && databaseAccess.context === entry.context
      && databaseAccess.column === entry.column
      && canonicalJsonV1String(databaseAccess.contextSchema) === canonicalJsonV1String(entry.contextSchema)
    ) {
      continue;
    }
    const key = canonicalJsonV1String(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique.sort((left, right) =>
    left.setting.localeCompare(right.setting)
    || left.context.localeCompare(right.context)
    || left.column.localeCompare(right.column));
}

function serializedDatabaseRuntime(database: ApplicationReactiveDatabaseRuntimeContract): string {
  const { modelAccess: _modelAccess, ...base } = database;
  return JSON.stringify({
    ...base,
    ...(base.access
      ? { access: { ...base.access, default: base.access.default ?? 'required' } }
      : {}),
  });
}
function uniqueCommandDatabases(commands: readonly GatewayCommandContract[]): readonly NonNullable<ApplicationModelNode['runtime']>[] { const result = new Map<string, NonNullable<ApplicationModelNode['runtime']>>(); for (const command of commands) result.set(command.model.runtime.connectionEnvName, command.model.runtime); return [...result.values()]; }
// typecast: the exact-one guard and provider type predicate establish a present EventLog provider.
function gatewayEventLog(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  owner: string,
  commands: readonly GatewayCommandContract[],
): ApplicationProviderNode {
  return applicationCommandEventLogProvider(
    [...nodes.values()], new Set(commands.map(({ handler }) => handler.id)), owner,
  );
}
function eventLogEnvironment(provider?: ApplicationProviderNode): readonly Record<string, unknown>[] {
  if (!provider) return [];
  if (applicationEventLogTransportSelection(provider).kind === 'rivet') return applicationRivetEventLogEnvironment(provider);
  const config = provider.config ?? {};
  const connection = [
    {
      name: 'ARCHIMANCY_NATS_SERVERS',
      value: applicationGraphJsonStringArray(eventLogServers(config)),
    },
    {
      name: 'ARCHIMANCY_NATS_STREAM',
      value: applicationGraphStringValue(config.stream) || 'ARCHIMANCY_EVENTS',
    },
    {
      name: 'ARCHIMANCY_NATS_SUBJECT_PREFIX',
      value: applicationGraphStringValue(config.subjectPrefix) || 'archimancy',
    },
  ];
  return [...connection, ...applicationNatsCredentialEnvironment(applicationNatsConnectionSecret(config))];
}
function scheduleControlHatchetWorkflowEnvironment(
  bindings: readonly ApplicationHatchetScheduleBinding[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): readonly Record<string, unknown>[] {
  if (executionTarget !== 'kubernetes' || bindings.length === 0) return [];
  const first = bindings[0];
  if (!first) return [];
  const sameEngine = bindings.every(
    (binding) =>
      binding.hostPort === first.hostPort
      && binding.apiUrl === first.apiUrl
      && binding.tlsStrategy === first.tlsStrategy
      && binding.workerTokenSecret === first.workerTokenSecret
      && binding.tokenKey === first.tokenKey,
  );
  if (!sameEngine) return [];
  return [
    {
      name: 'HATCHET_CLIENT_TOKEN',
      valueFrom: {
        secretKeyRef: {
          name: first.workerTokenSecret,
          key: first.tokenKey,
        },
      },
    },
    { name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: first.tokenFile },
    { name: 'HATCHET_CLIENT_HOST_PORT', value: first.hostPort },
    { name: 'HATCHET_CLIENT_API_URL', value: first.apiUrl },
    { name: 'HATCHET_CLIENT_TLS_STRATEGY', value: first.tlsStrategy },
  ];
}

function scheduleControlRivetWorkflowRoutingEnvironment(
  graph: ApplicationGraph,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): readonly Record<string, unknown>[] {
  if (executionTarget === 'local') return [];
  const workflowEngine = graph.nodes.find(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'WorkflowEngine'
      && node.implementation === 'rivet-workflows',
  );
  if (!workflowEngine) return [];
  const routing = workflowRivetPoolRoutingFromGraph(graph, workflowEngine.config ?? {});
  if (!routing.isSplit || Object.keys(routing.contractPools).length === 0) return [];
  return [
    { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: routing.defaultPool },
    { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: JSON.stringify(routing.contractPools) },
  ];
}

function streamProcessorScheduleEnvironment(graph: ApplicationGraph, contract: StreamProcessorWorkflowContract | undefined): readonly Record<string, unknown>[] {
  if (!contract) return [];
  if (contract.provider.implementation === 'rivet-workflows') {
    return workflowRivetEngineEnvironmentFromGraph(graph, contract.provider.config ?? {});
  }
  const config = contract.provider.config ?? {};
  const namespace = applicationGraphStringValue(config.namespace) || 'default';
  const { secretName, key: tokenKey } = streamProcessorWorkflowCredential(contract);
  return [
    { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: secretName, key: tokenKey } } },
    { name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: '/var/run/secrets/archimancy/workflow-token/token' },
    // The provider name is a logical application identity. The TypeKro Hatchet
    // composition intentionally gives its chart services stable names, so
    // deriving a DNS name from config.name points consumers at a Service that
    // does not exist. External providers supply both endpoints explicitly.
    { name: 'HATCHET_CLIENT_HOST_PORT', value: applicationGraphStringValue(config.hostPort) || `hatchet-engine.${namespace}.svc:7070` },
    { name: 'HATCHET_CLIENT_API_URL', value: applicationGraphStringValue(config.apiUrl) || `http://hatchet-api.${namespace}.svc:8080` },
    { name: 'HATCHET_CLIENT_TLS_STRATEGY', value: reactiveWorkflowTlsStrategy(config.tls) },
  ];
}
function streamProcessorWorkflowCredential(contract: StreamProcessorWorkflowContract): { readonly secretName: string; readonly key: string } {
  const config = contract.provider.config ?? {};
  const engineName = kubernetesName(stringConfig(config.name) || 'archimancy-hatchet');
  const worker = objectConfig(config.workerTokenSecret);
  return {
    secretName: applicationGraphStringValue(worker.name) || (config.provision === false ? `${engineName}-worker` : 'hatchet-client-config'),
    key: stringConfig(config.tokenKey) || (applicationGraphStringValue(worker.name) || config.provision !== false ? 'HATCHET_CLIENT_TOKEN' : 'token'),
  };
}
function reactiveWorkflowTlsStrategy(value: unknown): string {
  if (value === true) return 'tls';
  if (value === false || value === undefined) return 'none';
  const condition = applicationGraphBooleanCondition(value);
  if (!condition) throw new Error('Generated stream processor WorkflowEngine tls must be boolean or an installation expression.');
  const expression = /^\$\{(.+)\}$/.exec(condition)?.[1];
  return expression ? `\${(${expression}) ? "tls" : "none"}` : condition === 'true' ? 'tls' : 'none';
}
function uniqueEnvironment(entries: readonly Record<string, unknown>[]): readonly Record<string, unknown>[] { return generatedContainerEnvironment('Generated reactive workload', [['its runtime', entries]]); }
function callbackName(id: string, role: string): string {
  return role === 'run' ? localQueryCallbackModuleName(id) : `${role}-${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
}
function callbackVariable(id: string, role: string): string { return `callback_${role}_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }
function databaseVariable(name: string): string { return `database_${createHash('sha256').update(name).digest('hex').slice(0, 12)}`; }
function projectionQuerySourceVariable(id: string): string { return `projection_source_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }
function searchRuntimeVariable(id: string): string { return `search_runtime_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }
function searchSourcesVariable(id: string): string { return `search_sources_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }
function searchQuerySourceVariable(id: string): string { return `search_query_source_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }
function valkeyHostEnvironmentName(providerId: string): string { return `ARCHIMANCY_VALKEY_HOST_${createHash('sha256').update(providerId).digest('hex').slice(0, 12).toUpperCase()}`; }
function valkeyPortEnvironmentName(providerId: string): string { return `ARCHIMANCY_VALKEY_PORT_${createHash('sha256').update(providerId).digest('hex').slice(0, 12).toUpperCase()}`; }
function valkeyPasswordEnvironmentName(providerId: string): string { return `ARCHIMANCY_VALKEY_PASSWORD_${createHash('sha256').update(providerId).digest('hex').slice(0, 12).toUpperCase()}`; }
function clickHouseGatewayEnvironmentName(providerId: string, suffix: 'ENDPOINT' | 'DATABASE' | 'USERNAME' | 'PASSWORD' | 'ENABLED'): string { return `ARCHIMANCY_CLICKHOUSE_${suffix}_${createHash('sha256').update(providerId).digest('hex').slice(0, 12).toUpperCase()}`; }
function clickHouseEndpoint(config: Readonly<Record<string, unknown>>): string { const explicit = applicationGraphStringValue(config.endpoint); if (explicit) return explicit; const name = stringConfig(config.name) || 'archimancy-analytics'; return `http://${applicationGraphServiceHost(`clickhouse-${name}`, config.namespace)}:8123`; }
function valkeyHost(config: Readonly<Record<string, unknown>>, graphName: string, stream: ApplicationStreamNode): string { const explicit = applicationGraphStringValue(config.host); if (explicit) return explicit; const name = stringConfig(config.name) || `${kubernetesName(graphName)}-index`; return applicationGraphServiceHost(name, applicationGraphStringValue(config.namespace) || applicationGraphStringValue(stream.database.secretNamespace) || 'default'); }
function eventLogServers(config: Readonly<Record<string, unknown>>): readonly string[] { const configured = Array.isArray(config.servers) ? config.servers.map(applicationGraphStringValue).filter((value): value is string => Boolean(value)) : []; if (configured.length > 0) return configured; const name = applicationGraphStringValue(config.name) || 'archimancy-events'; const namespace = applicationGraphStringValue(config.namespace); return [`nats://${name}${namespace ? `.${namespace}` : ''}.svc:4222`]; }
// typecast: the object and non-array guards establish the read-only configuration record boundary.
function objectConfig(value: unknown): Readonly<Record<string, unknown>> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {}; }
function stringConfig(value: unknown): string { return typeof value === 'string' ? value : ''; }

export function kubernetesContainerName(value: string): string {
  const normalized = kubernetesName(value);
  return normalized;
}
