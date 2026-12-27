// typecast-file-boundary: the compiler validates graph discriminators and generated artifact shapes before projecting erased node unions into emitters.
import { localRuntimeArtifactSelectionActive, shouldEmitLocalRuntimeArtifact } from './local-runtime-artifact-selection.js';
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApplicationGraph, ApplicationImplementationPlanSet, ApplicationInstallationArtifactContract, Result } from '@archimancy/core';
import {
  applicationGraphArtifactFileName,
  applicationImplementationPlansArtifactFileName,
  applicationOperationAuthorityManifestArtifactFileName,
  applicationOperationCatalogArtifactFileName,
  applicationWorkloadAuthorityArtifactFileName,
  serializeApplicationGraph,
  serializeApplicationImplementationPlanSet,
} from '@archimancy/core';
import { emitGeneratedApplicationSatelliteHubs } from '../application-satellites/hub-workload.js';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { type ApplicationFrameworkCredentialDependency, readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { stringify } from 'yaml';
import { emitGeneratedApplicationAgents } from '../application-agents/index.js';
import type { SelectedAgentCompilationInput } from '../application-agents/selected-configuration.js';
import { applicationHostDatabaseConsumerNodeIds, applicationHostFrameworkCredentialDependencies } from '../application-host/index.js';
import { emitGeneratedLocalApplicationHost } from '../application-host/local.js';
import { emitGeneratedApplicationHttpServers } from '../application-http/index.js';
import { emitGeneratedApplicationJobs } from '../application-jobs/index.js';
import { emitGeneratedApplicationLakehousePublishers } from '../application-lakehouse-publishers/index.js';
import { emitGeneratedApplicationManagedModels } from '../application-managed-models/index.js';
import { emitGeneratedApplicationMcpServers } from '../application-mcp/index.js';
import { emitGeneratedApplicationMigrations } from '../application-migrations/index.js';
import { compileApplicationPublicInvocationPolicies } from '../application-public-invocation-policies.js';
import { applicationOperationCatalogForLocalRuntime, applicationStaticAuthorityManifest, compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../application-processors/index.js';
import { consolidateGeneratedApplicationReactiveResources, emitGeneratedApplicationReactive } from '../application-reactive/index.js';
import { applyApplicationPostureToResources, applyApplicationWorkloadSizing, DEFAULT_APPLICATION_WORKLOAD_SIZING_FILE, parseApplicationWorkloadSizingFile, validateApplicationPodDisruptionBudgetSelectors } from '../application-workload-sizing.js';
import { emitGeneratedApplicationWorkflows } from '../application-workflows/index.js';
import { localDevWorkflowQualificationSelectionActive } from '../application-workflows/local-dev-emission.js';
import { pruneOtherSharedChunkPasses, runtimeSharedChunkPass } from '../bundling/runtime-entry-group.js';
import { applyGeneratedApplicationSourceMapPolicy, emitGeneratedApplicationFamilyWithSourceMapPolicy } from '../generated-application-source-map-policy.js';
import { assertFinalizedGeneratedExecutionArtifact, withGeneratedExecutionFileFinalization } from '../application-containers/execution-file-finalization.js';
import { createRetainedDebugCapsuleWriter, packRetainedDebugCapsule } from '../artifacts/retained-debug-capsule.js';
import { serializeLocalOutputManifest } from '../artifacts/local-output-paths.js';
import { writeArtifactInventory } from '../artifacts/storage.js';
import type { CompileOptions, CompileResult } from '../interfaces.js';
import {
  applicationMigrationPrerequisites,
  filterReplacedFunctionNativeServerResources,
  injectGeneratedResourcesIntoApplicationRgd,
  type TypeKroFactoryArtifactsProjection,
  typeKroContainerArtifactReference,
} from './application-artifacts.js';
import { generatedApplicationHostResources } from './application-support.js';
import { emitTypeKroApplyScript } from './artifact-scripts.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { withCompilerArtifactEmissionResult } from './compiler-emission-failure.js';
import { applicationSourceWorkspaceRoot } from './entrypoint-handler-instrumentation.js';
import { compositionResources } from './pipeline-shapes.js';
import { typeKroRuntimeEndpointReferences } from './runtime-endpoint-references.js';
import { typeKroRuntimeReadinessReference } from './runtime-readiness.js';
import { selectedProfilePostgresResources } from './selected-postgres-resources.js';
import type { TypeKroCompositionArtifacts, TypeKroCompositionBundleManifest, TypeKroCompositionFrameworkCredentialReference, TypeKroCompositionResource } from './typekro-artifact-contracts.js';
import { planTypeKroEmission } from './typekro-emission-plan.js';
import { isTypeKroTemplateResource, typeKroConditionalPrerequisiteInstance, typeKroInstanceResources, typeKroTemplateResourceFingerprints } from './typekro-resource-graph.js';
import { compositionResourceFileName, isTypeKroExternalReferenceResource, parseTypeKroYamlResources, serializeCompositionResource, uniqueTypeKroResources } from './typekro-resource-serialization.js';
import { typeKroSingletonOwnerInstances } from './typekro-singleton-instances.js';
import { bindEksProductWorkloads } from './eks-product-workloads.js';
import { readLocalRuntimeArtifacts } from './runtime-artifact-inventory.js';
import { digestFile } from './utilities.js';
import { type CompiledTypeKroComposition } from './index.js';



interface EmitTypeKroCompositionArtifactsRequest {
  readonly selectedAgentImplementation?: SelectedAgentCompilationInput;
  readonly entrypoint: string;
  readonly outputRoot: string;
  readonly outDir: string;
  readonly exportName?: string;
  readonly composition: CompiledTypeKroComposition;
  readonly operatorCompiles: readonly CompileResult[];
  readonly applicationGraph?: ApplicationGraph;
  /** Reusable authored graph retained separately from selected runtime artifacts. */
  readonly authoredApplicationGraph?: ApplicationGraph;
  /** Authored model publication, retained for captured web endpoint projection. */
  readonly modelExports?: readonly { readonly name: string; readonly modelName: string }[];
  readonly selectedProfile?: string;
  /** Profile-selected graph used for physical artifact generation. */
  readonly executionGraph?: ApplicationGraph;
  readonly implementationPlans?: ApplicationImplementationPlanSet;
  readonly applicationInstallation?: ApplicationInstallationArtifactContract;
  readonly operationCatalogPolicy?: 'development' | 'production';
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  /** Exact selected local private configuration proof; never graph/browser values. */
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly artifactStorage?: CompileOptions['artifactStorage'];
  readonly sourceMaps: CompileOptions['portability']['sourceMaps'];
}

export async function celldOperatorCompilerEntrypoint(): Promise<string> {
  // Source workspaces do not have to prebuild the package before compiling an
  // application. Published installations resolve the package's compiled
  // entrypoint instead. In both cases static closure discovery starts at the
  // module that actually declares the reconcile/finalize handlers.
  const sourceCandidate = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../celld-operator/src/operator.ts',
  );
  if (await access(sourceCandidate).then(() => true).catch(() => false)) {
    return sourceCandidate;
  }
  return fileURLToPath(import.meta.resolve('@archimancy/celld-operator'));
}

export function applicationGraphWithCompiledOperatorPermissions(
  graph: ApplicationGraph,
  compiles: readonly CompileResult[],
): ApplicationGraph {
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  for (const compiled of compiles) {
    const operator = graph.nodes.find((node) =>
      node.kind === 'operator'
      && (node.name === compiled.manifest.metadata.name || node.id.endsWith(`.${compiled.manifest.metadata.name}`)));
    if (!operator) continue;
    const existingRules = graph.nodes.flatMap((node) =>
      node.kind === 'permission' && node.owner.nodeId === operator.id
        ? node.rules
        : []);
    const inferredRules = compiled.manifest.spec.permissions.flatMap((rule) => {
      const coveredVerbs = new Set(existingRules
        .filter((candidate) => permissionRuleIdentity(candidate) === permissionRuleIdentity(rule))
        .flatMap(({ verbs }) => verbs));
      const verbs = rule.verbs.filter((verb) => !coveredVerbs.has(verb)).sort();
      return verbs.length > 0 ? [{
        apiGroups: [...rule.apiGroups].sort(),
        resources: [...rule.resources].sort(),
        verbs,
        ...(rule.resourceNames ? { resourceNames: [...rule.resourceNames].sort() } : {}),
        ...(rule.scope ? { scope: rule.scope } : {}),
        ...(rule.namespaces ? { namespaces: rule.namespaces === 'all' ? 'all' as const : [...rule.namespaces].sort() } : {}),
      }] : [];
    });
    if (inferredRules.length === 0) continue;
    const permissionId = `permission.${compiled.manifest.metadata.name}-compiler-inferred`;
    nodes.push({
      id: permissionId,
      kind: 'permission',
      name: `${compiled.manifest.metadata.name}-compiler-inferred`,
      stability: 'experimental',
      owner: { nodeId: operator.id },
      mode: 'inferred',
      rules: inferredRules,
    });
    edges.push({ from: { nodeId: permissionId }, to: { nodeId: operator.id }, relationship: 'writes' });
  }
  return { ...graph, nodes, edges };
}

function permissionRuleIdentity(rule: {
  readonly apiGroups: readonly string[];
  readonly resources: readonly string[];
  readonly resourceNames?: readonly string[];
  readonly scope?: string;
  readonly namespaces?: readonly string[] | 'all';
}): string {
  return JSON.stringify({
    apiGroups: [...rule.apiGroups].sort(),
    resources: [...rule.resources].sort(),
    ...(rule.resourceNames ? { resourceNames: [...rule.resourceNames].sort() } : {}),
    ...(rule.scope ? { scope: rule.scope } : {}),
    ...(rule.namespaces ? { namespaces: rule.namespaces === 'all' ? 'all' : [...rule.namespaces].sort() } : {}),
  });
}

export async function emitTypeKroCompositionArtifacts(request: EmitTypeKroCompositionArtifactsRequest): Promise<Result<TypeKroCompositionArtifacts>> {
  return withCompilerArtifactEmissionResult<TypeKroCompositionArtifacts>(async () => {
    const selective = request.executionTarget === 'local' && localRuntimeArtifactSelectionActive();
    // The CLI names retained lifecycle explicitly. Direct emitter diagnostics
    // keep their original readable output unless this owned output boundary
    // opts into the versioned lossless runtime representation.
    const packRetainedRuntime = request.artifactStorage?.retention === 'retained' && request.sourceMaps.emit;
    const retainedDebug = request.executionTarget === 'local' && request.artifactStorage?.retention === 'retained'
      ? createRetainedDebugCapsuleWriter(request.outDir, { localSourceMaps: request.sourceMaps.emit }) : undefined;
    const executionGraph = request.executionGraph ?? request.applicationGraph;
    // @environment runtime ARCHIMANCY_PLATFORM_BINDINGS: set by `archimancy deploy` while it compiles the profile.
    const productBindings = request.executionTarget === 'kubernetes'
      ? readApplicationEksProductBindings(process.env.ARCHIMANCY_PLATFORM_BINDINGS)
      : undefined;
    const workloadSizing = await (async () => {
      // @environment user ARCHIMANCY_SIZING_FILE: Path of a workload sizing file for the compiler, as written by
      //   `archimancy size`. Without it, the compiler reads `archimancy.sizing.json` at the workspace root when that file
      //   exists.
      const explicitSizingPath = process.env.ARCHIMANCY_SIZING_FILE?.trim();
      if (explicitSizingPath) {
        return parseApplicationWorkloadSizingFile(await readFile(resolve(explicitSizingPath), 'utf8'));
      }
      let workspaceRoot: string | undefined;
      try {
        workspaceRoot = applicationSourceWorkspaceRoot(request.entrypoint);
      } catch {
        workspaceRoot = undefined;
      }
      if (!workspaceRoot) return undefined;
      const defaultPath = join(workspaceRoot, DEFAULT_APPLICATION_WORKLOAD_SIZING_FILE);
      if (await access(defaultPath).then(() => true, () => false)) {
        return parseApplicationWorkloadSizingFile(await readFile(defaultPath, 'utf8'));
      }
      return undefined;
    })();
    const finalizeGeneratedResources = (
      resources: readonly TypeKroCompositionResource[],
    ): readonly TypeKroCompositionResource[] => {
      let current: readonly TypeKroCompositionResource[] = resources;
      if (workloadSizing) {
        current = applyApplicationWorkloadSizing(current, workloadSizing);
      }
      if (productBindings) {
        current = applyApplicationPostureToResources(current, {
          ...(productBindings.posture ? { posture: productBindings.posture } : {}),
          statelessPlacement: productBindings.placement.stateless,
          ...(productBindings.resilience ? { resilience: productBindings.resilience } : {}),
        });
      }
      return current;
    };
    const operationCatalog = executionGraph
      ? compileApplicationOperationCatalog(executionGraph, {
          requireClassified: request.operationCatalogPolicy === 'production',
        })
      : undefined;
    const runtimeOperationCatalog = operationCatalog && request.executionTarget === 'local'
      ? applicationOperationCatalogForLocalRuntime(operationCatalog) : operationCatalog;
    const publicInvocationPolicies = !selective && executionGraph && operationCatalog
      ? compileApplicationPublicInvocationPolicies(executionGraph, operationCatalog) : undefined;
    const workloadAuthority = executionGraph && operationCatalog
      ? compileApplicationWorkloadAuthority(executionGraph, operationCatalog)
      : [];
    const agentArtifacts = executionGraph
      ? await observeCompilationPhase('emit-agents', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'agents', request.sourceMaps, () => emitGeneratedApplicationAgents({
          packRetainedRuntime,
          graph: executionGraph,
          ...(request.selectedAgentImplementation ? { selectedImplementation: request.selectedAgentImplementation } : {}),
          ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}),
          workloadAuthority,
          outDir: join(request.outDir, 'agents'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
        }), retainedDebug))
      : [];
    const httpArtifacts = executionGraph
      ? await observeCompilationPhase('emit-http', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'http', request.sourceMaps, () => emitGeneratedApplicationHttpServers({
          packRetainedRuntime,
          graph: executionGraph,
          ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}),
          outDir: join(request.outDir, 'http'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
          ...(request.privateConfiguration ? { privateConfiguration: request.privateConfiguration } : {}),
        }), retainedDebug))
      : [];
    if (executionGraph && !selective) {
      const httpRoot = resolve(request.outDir, 'http');
      const keepHttpPasses = httpArtifacts.length > 0
        ? new Set([runtimeSharedChunkPass(httpRoot, httpArtifacts.map(artifact => artifact.sourcePath))])
        : new Set<string>();
      await pruneOtherSharedChunkPasses(httpRoot, keepHttpPasses);
    }
    const migrationImplementationPlan = request.implementationPlans?.plans.find(plan => plan.profile.id === request.selectedProfile);
    if (productBindings && (!executionGraph || !migrationImplementationPlan)) {
      throw new Error('PRODUCT_APPLICATION_COMPILE_FAILED: the platform profile emitted no implementation plan.');
    }
    const migrationArtifacts = executionGraph && !selective
      ? await observeCompilationPhase('emit-migrations', () => emitGeneratedApplicationMigrations({ graph: executionGraph, ...(migrationImplementationPlan ? { implementationPlan: migrationImplementationPlan } : {}), outDir: join(request.outDir, 'migrations'), entrypoint: request.entrypoint, executionTarget: request.executionTarget ?? 'kubernetes' }))
      : [];
    // The older OCI migration participants authenticate their absolute
    // container coordinates. Local runtime supports the retained Drizzle
    // formats. Preserve the existing standalone OCI projection.
    const portableManifests = retainedDebug !== undefined && !migrationArtifacts.some(artifact =>
      artifact.postgresMigration?.nativeSnapshot || artifact.postgresMigration?.nativeParticipant);
    const mcpArtifacts = executionGraph
      ? await observeCompilationPhase('emit-mcp', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'mcp', request.sourceMaps, () => emitGeneratedApplicationMcpServers({
          packRetainedRuntime,
          graph: executionGraph,
          ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}),
          outDir: join(request.outDir, 'mcp'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
        }), retainedDebug))
      : [];
    const processorArtifacts = executionGraph
      ? await observeCompilationPhase('emit-processors', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'processors', request.sourceMaps, () => emitGeneratedApplicationProcessors({ graph: executionGraph, ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}), ...(migrationImplementationPlan ? { implementationPlan: migrationImplementationPlan } : {}), outDir: join(request.outDir, 'processors'), entrypoint: request.entrypoint, executionTarget: request.executionTarget ?? 'kubernetes', packRetainedRuntime }), retainedDebug))
      : [];
    const jobArtifacts = executionGraph
      ? await observeCompilationPhase('emit-jobs', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'jobs', request.sourceMaps, () => emitGeneratedApplicationJobs({
          packRetainedRuntime,
          graph: executionGraph,
          outDir: join(request.outDir, 'jobs'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
        }), retainedDebug))
      : [];
    const managedModelArtifacts = executionGraph && !selective
      ? await observeCompilationPhase('emit-managed-models', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'managed-models', request.sourceMaps, () => emitGeneratedApplicationManagedModels({
          packRetainedRuntime,
          graph: executionGraph,
          outDir: join(request.outDir, 'managed-models'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
        }), retainedDebug))
      : [];
    const lakehousePublisherArtifacts = executionGraph
      ? await observeCompilationPhase('emit-lakehouse', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'lakehouse-publishers', request.sourceMaps, () => emitGeneratedApplicationLakehousePublishers({ graph: executionGraph, outDir: join(request.outDir, 'lakehouse-publishers'), entrypoint: request.entrypoint, executionTarget: request.executionTarget ?? 'kubernetes', packRetainedRuntime }), retainedDebug))
      : [];
    const workflowArtifacts = executionGraph
      ? await observeCompilationPhase('emit-workflows', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'workflows', request.sourceMaps, () => emitGeneratedApplicationWorkflows({
          packRetainedRuntime,
          graph: executionGraph,
          ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}),
          workloadAuthority,
          operatorManifests: request.operatorCompiles.map((compiled) => compiled.manifest),
          outDir: join(request.outDir, 'workflows'),
          entrypoint: request.entrypoint,
          executionTarget: request.executionTarget ?? 'kubernetes',
          ...(request.privateConfiguration ? { privateConfiguration: request.privateConfiguration } : {}),
        }), retainedDebug))
      : [];
    if (executionGraph && !selective && !localDevWorkflowQualificationSelectionActive()) {
      const workflowsRoot = resolve(request.outDir, 'workflows');
      const keepWorkflowPasses = workflowArtifacts.length > 0
        ? new Set([runtimeSharedChunkPass(workflowsRoot, workflowArtifacts.map(artifact => artifact.sourcePath))])
        : new Set<string>();
      await pruneOtherSharedChunkPasses(workflowsRoot, keepWorkflowPasses);
    }
    const reactiveArtifacts = executionGraph
      ? await observeCompilationPhase('emit-reactive', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'reactive', request.sourceMaps, () => withGeneratedExecutionFileFinalization(request.outDir, request.sourceMaps, () => emitGeneratedApplicationReactive({ graph: executionGraph, ...(runtimeOperationCatalog ? { operationCatalog: runtimeOperationCatalog } : {}), outDir: join(request.outDir, 'reactive'), entrypoint: request.entrypoint, executionTarget: request.executionTarget ?? 'kubernetes', packRetainedRuntime, ...(request.privateConfiguration ? { privateConfiguration: request.privateConfiguration } : {}) })), retainedDebug))
      : [];
    const satelliteHubArtifacts = executionGraph && !selective && (request.executionTarget === undefined || request.executionTarget === 'kubernetes')
      ? await observeCompilationPhase('emit-satellites', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'satellite-hubs', request.sourceMaps, () => emitGeneratedApplicationSatelliteHubs({
          graph: executionGraph,
          entrypoint: request.entrypoint,
          outDir: join(request.outDir, 'satellite-hubs'),
          ...(productBindings ? { namespace: productBindings.namespace, productBindings } : {}),
          executionTarget: request.executionTarget ?? 'kubernetes',
          packRetainedRuntime,
        }), retainedDebug))
      : [];
    const hostResources = executionGraph && (request.executionTarget === undefined || request.executionTarget === 'kubernetes')
      ? await observeCompilationPhase('emit-host', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'application-host', request.sourceMaps, () => generatedApplicationHostResources({ graph: executionGraph, entrypoint: request.entrypoint, outDir: join(request.outDir, 'application-host') })))
      : [];
    const applicationHost = executionGraph?.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'ApplicationHost',
    );
    const applicationHostFrameworkCredentials = executionGraph && applicationHost
      ? applicationHostFrameworkCredentialDependencies(executionGraph)
      : [];
    const applicationHostLocalRuntime = executionGraph && request.executionTarget === 'local'
      && (!selective || (applicationHost && shouldEmitLocalRuntimeArtifact('http', applicationHost.id)))
      ? await observeCompilationPhase('emit-host', () => emitGeneratedApplicationFamilyWithSourceMapPolicy(request.outDir, 'application-host', request.sourceMaps, () => emitGeneratedLocalApplicationHost({ graph: executionGraph, entrypoint: request.entrypoint, outDir: join(request.outDir, 'application-host'),
        ...(request.selectedAgentImplementation ? { profile: request.selectedAgentImplementation.plan.profile } : {}),
        ...(request.modelExports ? { modelExports: request.modelExports } : {}) })))
      : undefined;
    // typecast: generated processor resources are concrete Kubernetes JSON objects and are validated by the same serialization path as composition resources.
    const processorResources = finalizeGeneratedResources(processorArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[]);
    const jobResources = finalizeGeneratedResources(jobArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[]);
    const managedModelResources = finalizeGeneratedResources(managedModelArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[]);
    const lakehousePublisherResources = finalizeGeneratedResources(lakehousePublisherArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[]);
    // typecast: generated migration resources are concrete Kubernetes JSON objects and use the shared TypeKro serialization path.
    const migrationResources = migrationArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[];
    // typecast: generated workflow resources are concrete Kubernetes JSON objects and pass through the shared TypeKro serialization path.
    const workflowResources = finalizeGeneratedResources(workflowArtifacts.flatMap((artifact) => artifact.resources) as unknown as readonly TypeKroCompositionResource[]);
    // typecast: generated reactive resources are concrete Kubernetes JSON objects and use the shared TypeKro serialization path.
    const reactiveResources = finalizeGeneratedResources(executionGraph
      ? consolidateGeneratedApplicationReactiveResources({
          graphName: executionGraph.metadata.name,
          artifacts: reactiveArtifacts,
          // A product workload has its own database credential and Pod Identity boundary.
          // Authored layout still groups compatible handlers within each artifact.
          ...(productBindings ? { maxContainersPerPod: 1 } : {}),
        }) as unknown as readonly TypeKroCompositionResource[]
      : []);
    // typecast: generated agent resources are concrete Kubernetes JSON objects
    // and pass through the shared TypeKro serialization path.
    const agentResources = finalizeGeneratedResources(agentArtifacts.flatMap(
      (artifact) => artifact.resources,
    ) as unknown as readonly TypeKroCompositionResource[]);
    const httpResources = finalizeGeneratedResources(httpArtifacts.flatMap(
      (artifact) => artifact.resources,
    ) as unknown as readonly TypeKroCompositionResource[]);
    // typecast: generated MCP resources are concrete Kubernetes JSON objects
    // and pass through the shared TypeKro serialization path.
    const mcpResources = finalizeGeneratedResources(mcpArtifacts.flatMap(
      (artifact) => artifact.resources,
    ) as unknown as readonly TypeKroCompositionResource[]);
    // typecast: generated host resources are concrete Kubernetes JSON objects and share the TypeKro emission contract.
    const selectedPostgresResources = executionGraph && (request.executionTarget === undefined || request.executionTarget === 'kubernetes')
      ? selectedProfilePostgresResources(executionGraph)
      : [];
    // typecast: generated satellite hub resources are concrete Kubernetes JSON objects and share the TypeKro emission contract.
    const satelliteHubResources = finalizeGeneratedResources(satelliteHubArtifacts.flatMap(
      (artifact) => artifact.resources,
    ) as unknown as readonly TypeKroCompositionResource[]);
    const hostMigrationResources = finalizeGeneratedResources(hostResources as unknown as readonly TypeKroCompositionResource[]);
    const generatedResources = [...selectedPostgresResources, ...migrationResources, ...processorResources, ...jobResources, ...managedModelResources, ...lakehousePublisherResources, ...workflowResources, ...reactiveResources, ...mcpResources, ...agentResources, ...httpResources, ...satelliteHubResources, ...hostMigrationResources];
    // A selected Local worker keeps the serving migrations. Adoption checks
    // its database consumers against the original artifact contract.
    let migrationPrerequisites: ReadonlyMap<string, readonly string[]> | undefined;
    if (executionGraph && !selective) {
      const migrationWorkloads = [
        ...processorArtifacts, ...jobArtifacts, ...workflowArtifacts, ...reactiveArtifacts,
        ...mcpArtifacts, ...agentArtifacts, ...httpArtifacts, ...satelliteHubArtifacts,
        ...managedModelArtifacts.map(artifact => ({ ...artifact, databaseConsumerNodeIds: artifact.modelIds })),
        ...lakehousePublisherArtifacts,
        ...hostMigrationResources.filter(resource => resource.kind === 'Deployment').map(resource => ({
          name: resource.metadata.name, databaseConsumerNodeIds: applicationHostDatabaseConsumerNodeIds(executionGraph), resources: hostMigrationResources,
        })),
      ].map(artifact => ({ name: artifact.name, databaseConsumerNodeIds: artifact.databaseConsumerNodeIds ?? [],
        // typecast: owning emitter records cross the same validated Kubernetes JSON boundary as generatedResources.
        resources: artifact.resources as unknown as readonly TypeKroCompositionResource[] }));
      migrationPrerequisites = applicationMigrationPrerequisites({
        graph: executionGraph, ...(migrationImplementationPlan ? { plan: migrationImplementationPlan } : {}),
        migrations: migrationArtifacts.map(artifact => ({ name: artifact.name, databaseConsumerNodeIds: artifact.databaseConsumerNodeIds,
          resources: artifact.resources })), workloads: migrationWorkloads, resources: generatedResources,
      });
    }
    const baseFactoryArtifacts = selective
      ? undefined
      : typeKroFactoryArtifacts(request.composition, executionGraph?.metadata, request.applicationInstallation);
    const factoryArtifacts = baseFactoryArtifacts
      ? (executionGraph
        ? injectGeneratedResourcesIntoApplicationRgd(baseFactoryArtifacts, generatedResources, executionGraph.metadata.name, request.applicationInstallation, executionGraph, migrationPrerequisites)
        : baseFactoryArtifacts)
      : undefined;
    const compositionEmissionResources = selective
      ? []
      : compositionResources(
          request.composition,
          serializeCompositionResource,
        );
    const filteredCompositionResources = executionGraph
      ? filterReplacedFunctionNativeServerResources(
          compositionEmissionResources,
          executionGraph,
        )
      : compositionEmissionResources;
    if (productBindings?.resilience && !selective) {
      validateApplicationPodDisruptionBudgetSelectors(
        [...generatedResources, ...filteredCompositionResources],
        productBindings.resilience,
      );
    }
    const emptyEmissionResources: readonly TypeKroCompositionResource[] = [];
    const emissionPlan = selective
      ? { resources: emptyEmissionResources }
      : planTypeKroEmission({
          factory: factoryArtifacts?.resources ?? [],
          composition: filteredCompositionResources,
          migrations: migrationResources,
          processors: processorResources,
          jobs: jobResources,
          managedModels: managedModelResources,
          workflows: workflowResources,
          reactive: reactiveResources,
          mcp: mcpResources,
          agents: agentResources,
          http: httpResources,
          ...(satelliteHubResources.length > 0 ? { satellites: satelliteHubResources } : {}),
        });
    const resourcesDir = join(request.outDir, 'resources');
    const instancesDir = join(request.outDir, 'instances');
    if (!selective) {
      await rm(resourcesDir, { recursive: true, force: true });
      await rm(instancesDir, { recursive: true, force: true });
      await mkdir(resourcesDir, { recursive: true });
      await mkdir(instancesDir, { recursive: true });
    }

    const manifestJsonPath = join(request.outDir, 'typekro-composition.json');
    const resourcesJsonPath = join(request.outDir, 'resources.json');
    const combinedYamlPath = join(request.outDir, 'resources.yaml');
    const applyScriptPath = join(request.outDir, 'apply.sh');
    const templateManifestListPath = join(request.outDir, 'template-manifests.txt');
    const applicationGraphJsonPath = !selective && request.applicationGraph ? join(request.outDir, applicationGraphArtifactFileName) : undefined;
    const authoredGraphPath = !selective && request.authoredApplicationGraph
      ? join(request.outDir, 'application-authored-graph.json') : undefined;
    const implementationPlansJsonPath = !selective && request.implementationPlans
      ? join(request.outDir, applicationImplementationPlansArtifactFileName)
      : undefined;
    const operationCatalogJsonPath = !selective && request.applicationGraph ? join(request.outDir, applicationOperationCatalogArtifactFileName) : undefined;
    const workloadAuthorityJsonPath = !selective && request.applicationGraph ? join(request.outDir, applicationWorkloadAuthorityArtifactFileName) : undefined;
    const resourceYamlPaths: string[] = [];
    const instanceYamlPaths: string[] = [];
    const templateManifestFileNames: string[] = [];
    if (request.applicationGraph && applicationGraphJsonPath) {
      await writeFile(applicationGraphJsonPath, serializeApplicationGraph(request.applicationGraph));
    }
    if (request.authoredApplicationGraph && authoredGraphPath) {
      await writeFile(authoredGraphPath, serializeApplicationGraph(request.authoredApplicationGraph));
    }
    const authoredGraphDigest = authoredGraphPath ? await digestFile(authoredGraphPath) : undefined;
    const applicationGraphDigest = applicationGraphJsonPath ? await digestFile(applicationGraphJsonPath) : undefined;
    if (request.implementationPlans && implementationPlansJsonPath) {
      await writeFile(
        implementationPlansJsonPath,
        serializeApplicationImplementationPlanSet(request.implementationPlans),
      );
    }
    const implementationPlansDigest = implementationPlansJsonPath
      ? await digestFile(implementationPlansJsonPath)
      : undefined;
    if (operationCatalog && operationCatalogJsonPath) {
      await writeFile(operationCatalogJsonPath, `${JSON.stringify(operationCatalog)}\n`);
    }
    const operationCatalogDigest = operationCatalogJsonPath ? await digestFile(operationCatalogJsonPath) : undefined;
    // The static authority every deployed workload embeds beside the catalog, for the deploy step that activates both.
    const operationAuthorityManifest = operationCatalog && operationCatalogJsonPath && executionGraph
      ? applicationStaticAuthorityManifest(executionGraph) : undefined;
    const operationAuthorityManifestJsonPath = operationAuthorityManifest
      ? join(request.outDir, applicationOperationAuthorityManifestArtifactFileName) : undefined;
    if (operationAuthorityManifest && operationAuthorityManifestJsonPath) {
      await writeFile(operationAuthorityManifestJsonPath, `${JSON.stringify(operationAuthorityManifest)}\n`);
    }
    const operationAuthorityManifestDigest = operationAuthorityManifestJsonPath ? await digestFile(operationAuthorityManifestJsonPath) : undefined;
    const publicInvocationPoliciesJsonPath = publicInvocationPolicies ? join(request.outDir, 'application-public-invocation-policies.json') : undefined;
    if (publicInvocationPolicies && publicInvocationPoliciesJsonPath) {
      await writeFile(publicInvocationPoliciesJsonPath, `${JSON.stringify(publicInvocationPolicies, null, 2)}\n`);
    }
    const publicInvocationPoliciesDigest = publicInvocationPoliciesJsonPath ? await digestFile(publicInvocationPoliciesJsonPath) : undefined;
    if (workloadAuthorityJsonPath) {
      await writeFile(workloadAuthorityJsonPath, `${JSON.stringify({
        apiVersion: 'archimancy.workloadAuthoritySet/v1alpha1',
        application: request.applicationGraph?.metadata.name,
        catalogRevision: operationCatalog?.revision,
        envelopes: workloadAuthority,
      }, null, 2)}\n`);
    }
    const workloadAuthorityDigest = workloadAuthorityJsonPath ? await digestFile(workloadAuthorityJsonPath) : undefined;

    const manifest: TypeKroCompositionBundleManifest = {
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle',
      metadata: {
        name: request.exportName ?? 'typekro-composition',
      },
      spec: {
        runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol,
        entrypoint: request.entrypoint,
        ...(request.selectedProfile ? { selectedProfile: request.selectedProfile } : {}),
        ...(request.exportName ? { exportName: request.exportName } : {}),
        resourceCount: emissionPlan.resources.length,
        ...(request.applicationGraph && applicationGraphJsonPath && applicationGraphDigest ? {
          applicationGraph: {
            apiVersion: request.applicationGraph.apiVersion,
            path: applicationGraphJsonPath,
            digest: applicationGraphDigest,
          },
        } : {}),
        ...(request.authoredApplicationGraph && authoredGraphPath && authoredGraphDigest ? {
          authoredApplicationGraph: {
            apiVersion: request.authoredApplicationGraph.apiVersion,
            path: authoredGraphPath, digest: authoredGraphDigest,
          },
        } : {}),
        ...(request.implementationPlans && implementationPlansJsonPath && implementationPlansDigest ? {
          implementationPlans: {
            apiVersion: request.implementationPlans.apiVersion,
            path: implementationPlansJsonPath,
            digest: implementationPlansDigest,
            count: request.implementationPlans.plans.length,
          },
        } : {}),
        ...(operationCatalog && operationCatalogJsonPath && operationCatalogDigest ? {
          operationCatalog: {
            apiVersion: operationCatalog.apiVersion,
            revision: operationCatalog.revision,
            path: operationCatalogJsonPath,
            digest: operationCatalogDigest,
          },
        } : {}),
        ...(operationAuthorityManifest && operationAuthorityManifestJsonPath && operationAuthorityManifestDigest ? {
          operationAuthorityManifest: {
            revision: operationAuthorityManifest.revision,
            path: operationAuthorityManifestJsonPath,
            digest: operationAuthorityManifestDigest,
          },
        } : {}),
        ...(publicInvocationPolicies && publicInvocationPoliciesJsonPath && publicInvocationPoliciesDigest ? {
          publicInvocationPolicies: { apiVersion: publicInvocationPolicies.apiVersion,
            path: publicInvocationPoliciesJsonPath, digest: publicInvocationPoliciesDigest,
            selectedProfile: publicInvocationPolicies.selectedProfile,
            configurationDigest: publicInvocationPolicies.configurationDigest,
            policySetDigest: publicInvocationPolicies.policySet.policySetDigest },
        } : {}),
        ...(workloadAuthorityJsonPath && workloadAuthorityDigest ? {
          workloadAuthority: {
            apiVersion: 'archimancy.workloadAuthoritySet/v1alpha1',
            path: workloadAuthorityJsonPath,
            digest: workloadAuthorityDigest,
            count: workloadAuthority.length,
          },
        } : {}),
        ...(migrationArtifacts.length > 0 ? { migrations: migrationArtifacts.map((artifact) => ({
          name: artifact.name, databaseProviderId: artifact.databaseProviderId, sqlDigest: artifact.sqlDigest,
          manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest,
          ...(artifact.container ? { container: typeKroContainerArtifactReference(artifact.container) } : {}),
          ...(artifact.postgresMigration ? { postgresMigration: artifact.postgresMigration, postgresMigrationDigest: artifact.postgresMigrationDigest } : {}),
          ...(artifact.drizzleMigrationsPath ? { drizzleMigrationsPath: artifact.drizzleMigrationsPath } : {}),
          ...(artifact.retainedAdoptionPath && artifact.retainedAdoptionSqlDigest ? {
            retainedAdoption: { source: artifact.retainedAdoptionPath, sqlDigest: artifact.retainedAdoptionSqlDigest },
          } : {}),
          ...(artifact.retainedAfterFrameworkPath && artifact.retainedAfterFrameworkSqlDigest ? {
            retainedAfterFramework: { source: artifact.retainedAfterFrameworkPath, sqlDigest: artifact.retainedAfterFrameworkSqlDigest },
          } : {}),
          ...(artifact.retainedSupplemental ? { retainedSupplemental: artifact.retainedSupplemental.map(source => ({
            key: source.key, source: source.sourcePath, sqlDigest: source.sqlDigest,
          })) } : {}),
        })) } : {}),
        operators: request.operatorCompiles.map((compiled) => ({
          name: compiled.manifest.metadata.name,
          manifest: compiled.artifacts.manifestJsonPath,
          outDir: dirname(compiled.artifacts.manifestJsonPath),
        })),
        ...(processorArtifacts.length > 0 ? { processors: processorArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.processorId, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), eventConsumer: { ...artifact.eventConsumer }, ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.processorId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...(artifact.localReadiness ? { readiness: { ...artifact.localReadiness } } : typeKroRuntimeReadinessReference(artifact.resources)), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(jobArtifacts.length > 0 ? { jobs: jobArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.providerId, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.providerId), jobIds: [...artifact.jobIds], ...(artifact.requiredNativeEnvironment ? { requiredNativeEnvironment: { ...artifact.requiredNativeEnvironment, environmentNames: [...artifact.requiredNativeEnvironment.environmentNames] } } : {}), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...(artifact.localReadiness ? { readiness: { ...artifact.localReadiness } } : typeKroRuntimeReadinessReference(artifact.resources)), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(managedModelArtifacts.length > 0 ? { managedModels: managedModelArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.providerId, executionNodeIds: [...artifact.modelIds], modelIds: [...artifact.modelIds], manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(lakehousePublisherArtifacts.length > 0 ? { lakehousePublishers: lakehousePublisherArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.publicationId, databaseConsumerNodeIds: [...artifact.databaseConsumerNodeIds], eventConsumer: { ...artifact.eventConsumer }, ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.publicationId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, localSource: artifact.localSourcePath, localDigest: artifact.localDigest, localSizeBytes: artifact.localSizeBytes, localReadiness: { ...artifact.localReadiness }, localFrameworkCredentials: artifact.localFrameworkCredentials.map(value => ({ ...value })),
          localRuntimeEndpoints: typeKroRuntimeEndpointReferences(artifact.localRuntimeEndpoints),
          ...(artifact.localRequiredNativeEnvironment ? { localRequiredNativeEnvironment: { ...artifact.localRequiredNativeEnvironment, environmentNames: [...artifact.localRequiredNativeEnvironment.environmentNames] } } : {}), container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(workflowArtifacts.length > 0 ? { workflows: workflowArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.workerId, ...(artifact.requiredNativeEnvironment ? { requiredNativeEnvironment: { ...artifact.requiredNativeEnvironment, environmentNames: [...artifact.requiredNativeEnvironment.environmentNames] } } : {}), ...(artifact.signalDatabaseConnectionEnvName ? { signalDatabaseConnectionEnvName: artifact.signalDatabaseConnectionEnvName } : {}), ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), ...(artifact.workflowGateway ? { workflowGateway: { endpoint: artifact.workflowGateway.endpoint, namespace: artifact.workflowGateway.namespace, callers: artifact.workflowGateway.callers.map(({ nodeId, identity }) => ({ nodeId, identity })) } } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.workerId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources), ...(artifact.runtimeEndpoints.length ? { runtimeEndpoints: typeKroRuntimeEndpointReferences(artifact.runtimeEndpoints) } : {}), credentialProjections: artifact.credentialProjections, kubernetesPermissions: artifact.kubernetesPermissions, ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(reactiveArtifacts.length > 0 ? { reactive: reactiveArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.nodeId, ...(artifact.requiredNativeEnvironment ? { requiredNativeEnvironment: { ...artifact.requiredNativeEnvironment, environmentNames: [...artifact.requiredNativeEnvironment.environmentNames] } } : {}), ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), kind: artifact.kind, ...(artifact.executionNodeIds ? { executionNodeIds: [...artifact.executionNodeIds] } : typeKroExecutionNodeReferences(request.applicationGraph, artifact.nodeId, artifact.kind)), ...(artifact.processGroupMembers ? { processGroupMembers: artifact.processGroupMembers.map(member => ({ nodeId: member.nodeId, scope: member.scope, databaseConsumerNodeIds: [...member.databaseConsumerNodeIds], ...(member.requiredNativeEnvironment ? { requiredNativeEnvironment: { apiVersion: member.requiredNativeEnvironment.apiVersion, coverage: member.requiredNativeEnvironment.coverage, environmentNames: [...member.requiredNativeEnvironment.environmentNames] } } : {}) })) } : {}), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources), ...(artifact.runtimeEndpoints?.length ? { runtimeEndpoints: typeKroRuntimeEndpointReferences(artifact.runtimeEndpoints) } : {}), credentialProjections: artifact.credentialProjections, kubernetesPermissions: artifact.kubernetesPermissions, ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(mcpArtifacts.length > 0 ? { mcp: mcpArtifacts.map((artifact) => ({ name: artifact.name, serverId: artifact.serverId, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.serverId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...(artifact.localReadiness ? { readiness: { ...artifact.localReadiness } } : typeKroRuntimeReadinessReference(artifact.resources)), ...(artifact.runtimeEndpoints.length ? { runtimeEndpoints: typeKroRuntimeEndpointReferences(artifact.runtimeEndpoints) } : {}), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(agentArtifacts.length > 0 ? { agents: agentArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.agentId, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.agentId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources), ...(artifact.runtimeEndpoints.length ? { runtimeEndpoints: typeKroRuntimeEndpointReferences(artifact.runtimeEndpoints) } : {}), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(httpArtifacts.length > 0 ? { http: httpArtifacts.map((artifact) => ({ name: artifact.name, serverId: artifact.serverId, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.serverId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources), ...(artifact.runtimeEndpoints.length ? { runtimeEndpoints: typeKroRuntimeEndpointReferences(artifact.runtimeEndpoints) } : {}), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        // typecast: satellite hub resources are concrete Kubernetes JSON objects with kind/spec matching runtime readiness inspection.
        ...(satelliteHubArtifacts.length > 0 ? { satellites: satelliteHubArtifacts.map((artifact) => ({ name: artifact.name, nodeId: artifact.nodeId, satelliteName: artifact.satelliteName, ...(artifact.databaseConsumerNodeIds.length > 0 ? { databaseConsumerNodeIds: [...artifact.databaseConsumerNodeIds] } : {}), ...typeKroExecutionNodeReferences(request.applicationGraph, artifact.nodeId), manifest: artifact.manifestPath, source: artifact.sourcePath, digest: artifact.digest, sizeBytes: artifact.sizeBytes, container: typeKroContainerArtifactReference(artifact.container), ...typeKroRuntimeReadinessReference(artifact.resources as unknown as readonly { readonly kind: string; readonly spec?: unknown }[]), ...typeKroFrameworkCredentialReferences(artifact.frameworkCredentials) })) } : {}),
        ...(applicationHost ? {
          applicationHost: {
            nodeId: applicationHost.id,
            databaseConsumerNodeIds: executionGraph ? applicationHostDatabaseConsumerNodeIds(executionGraph) : [],
            ...(applicationHostLocalRuntime ? { localRuntime: {
              source: applicationHostLocalRuntime.source, digest: applicationHostLocalRuntime.digest,
              ...(applicationHostLocalRuntime.listenerHandoff ? { listenerHandoff: applicationHostLocalRuntime.listenerHandoff } : {}),
              ...(applicationHostLocalRuntime.privateConfigurationDelivery ? { privateConfigurationDelivery: applicationHostLocalRuntime.privateConfigurationDelivery } : {}),
              executionNodeIds: [applicationHost.id, ...applicationHostLocalRuntime.executionNodeIds],
              readiness: { ...applicationHostLocalRuntime.readiness },
              runtimeEndpoints: typeKroRuntimeEndpointReferences(applicationHostLocalRuntime.runtimeEndpoints),
            } } : {}),
            frameworkCredentials: applicationHostFrameworkCredentials.map(({ kind, environmentName }) => ({ kind, environmentName })),
          },
        } : {}),
      },
    };

    await writeFile(manifestJsonPath, portableManifests
      ? serializeLocalOutputManifest(request.outDir, manifestJsonPath, manifest)
      : `${JSON.stringify(manifest, null, 2)}\n`);
    const resources = !selective && productBindings && executionGraph && migrationImplementationPlan
      ? bindEksProductWorkloads(emissionPlan.resources, productBindings, executionGraph, migrationImplementationPlan,
        await readLocalRuntimeArtifacts(manifestJsonPath, request.outputRoot, 'kubernetes'))
      : emissionPlan.resources;
    if (!selective && factoryArtifacts) {
      const templateFingerprints = typeKroTemplateResourceFingerprints(resources);
      await writeFile(resourcesJsonPath, `${JSON.stringify(resources, null, 2)}\n`);
      await writeFile(combinedYamlPath, resources.map((resource) => stringify(resource)).join('---\n'));
      await writeFile(applyScriptPath, emitTypeKroApplyScript(resources));
      await chmod(applyScriptPath, 0o755);

      for (const [index, resource] of resources.entries()) {
        const fileName = `${compositionResourceFileName(resource, index)}.yaml`;
        const path = join(resourcesDir, fileName);
        await writeFile(path, stringify(resource));
        resourceYamlPaths.push(path);
        if (isTypeKroTemplateResource(resource, templateFingerprints) || isTypeKroExternalReferenceResource(resource)) {
          templateManifestFileNames.push(fileName);
        }
      }

      const instanceResources = factoryArtifacts.instancesAreAuthoritative
        ? factoryArtifacts.instances
        : factoryArtifacts.instances.length > 0
          ? factoryArtifacts.instances
          : typeKroInstanceResources(resources);
      const conditionalInstanceResources = instanceResources.map((instance) =>
        typeKroConditionalPrerequisiteInstance(instance, resources));
      for (const [index, instance] of conditionalInstanceResources.entries()) {
        const path = join(instancesDir, `${compositionResourceFileName(instance, index)}.yaml`);
        await writeFile(path, stringify(instance));
        instanceYamlPaths.push(path);
      }
      await writeFile(templateManifestListPath, templateManifestFileNames.map((fileName) => `${fileName}\n`).join(''));
    }
    await applyGeneratedApplicationSourceMapPolicy(request.outDir, request.sourceMaps);
    if (request.artifactStorage?.retention === 'retained') {
      if (retainedDebug) await observeCompilationPhase('retained-packing', async () => {
        const artifacts = [...agentArtifacts, ...httpArtifacts, ...satelliteHubArtifacts, ...migrationArtifacts, ...mcpArtifacts, ...processorArtifacts,
          ...jobArtifacts, ...managedModelArtifacts, ...lakehousePublisherArtifacts, ...workflowArtifacts, ...reactiveArtifacts];
        for (const { manifestPath } of portableManifests ? artifacts : []) {
          const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
          await writeFile(manifestPath, serializeLocalOutputManifest(request.outDir, manifestPath, manifest));
        }
        await retainedDebug.finish();
      });
      else await observeCompilationPhase('retained-packing', () => packRetainedDebugCapsule(request.outDir));
    }
    // Packing is a later mutation boundary; verify again before storage/parent handoff.
    for (const [index, artifact] of reactiveArtifacts.entries()) {
      await assertFinalizedGeneratedExecutionArtifact(artifact, request.outDir, index, 'post-packing');
    }
    const artifactInventory = await observeCompilationPhase('artifact-storage', () =>
      writeArtifactInventory(request.outDir, request.artifactStorage, retainedDebug ? { portable: true } : undefined));

    return {
      ok: true,
      value: {
        manifest,
        resources,
        manifestJsonPath,
        resourcesJsonPath,
        combinedYamlPath,
        applyScriptPath,
        resourceYamlPaths,
        instanceYamlPaths,
        ...(applicationGraphJsonPath ? { applicationGraphJsonPath } : {}),
        ...(implementationPlansJsonPath ? { implementationPlansJsonPath } : {}),
        ...(operationCatalogJsonPath ? { operationCatalogJsonPath } : {}),
        ...(publicInvocationPoliciesJsonPath ? { publicInvocationPoliciesJsonPath } : {}),
        ...(workloadAuthorityJsonPath ? { workloadAuthorityJsonPath } : {}),
        workloadAuthority,
        agentArtifacts,
        httpArtifacts,
        mcpArtifacts,
        migrationArtifacts,
        processorArtifacts,
        jobArtifacts,
        managedModelArtifacts,
        lakehousePublisherArtifacts,
        workflowArtifacts,
        reactiveArtifacts,
        satelliteHubArtifacts,
        operatorArtifacts: request.operatorCompiles.map((compiled) => ({
          operatorName: compiled.manifest.metadata.name,
          outDir: dirname(compiled.artifacts.manifestJsonPath),
          manifestJsonPath: compiled.artifacts.manifestJsonPath,
        })),
        artifactInventory,
      },
    };
  });
}

function typeKroFactoryArtifacts(
  composition: object | ((...args: never[]) => unknown),
  applicationMetadata?: { readonly name: string; readonly namespace?: string },
  installation?: ApplicationInstallationArtifactContract,
): TypeKroFactoryArtifactsProjection {
  const factory = Reflect.get(composition, 'factory');
  if (typeof factory !== 'function') {
    return { resources: [], instances: [], instancesAreAuthoritative: false };
  }

  const factoryNamespace = installation?.controlPlaneNamespace ?? applicationMetadata?.namespace;
  const kroFactory = factory.call(composition, 'kro', factoryNamespace ? { namespace: factoryNamespace } : undefined);
  if (!kroFactory || (typeof kroFactory !== 'object' && typeof kroFactory !== 'function')) {
    return { resources: [], instances: [], instancesAreAuthoritative: false };
  }
  const toYaml = Reflect.get(kroFactory, 'toYaml');
  if (typeof toYaml !== 'function') {
    return { resources: [], instances: [], instancesAreAuthoritative: false };
  }

  const resources = parseTypeKroYamlResources(toYaml.call(kroFactory));
  // @environment user ARCHIMANCY_DEBUG_TYPEKRO_FACTORY: Set to `1` to print TypeKro factory diagnostics while
  //   compiling.
  if (process.env.ARCHIMANCY_DEBUG_TYPEKRO_FACTORY === '1') {
    console.error(JSON.stringify({
      component: 'typekro-factory-artifacts',
      compositionType: typeof composition,
      factoryType: typeof kroFactory,
      resourceCount: resources.length,
      resourceIdentities: resources.map((resource) => ({
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        name: resource.metadata.name,
      })),
    }));
  }
  const singletonInstances = typeKroSingletonOwnerInstances(kroFactory, serializeCompositionResource);
  try {
    const generatedInstances = parseTypeKroYamlResources(toYaml.call(kroFactory, {}));
    const requestedInstances = installation?.emitDefaultInstance === false
      ? generatedInstances.filter((instance) => instance.apiVersion !== installation.apiVersion || instance.kind !== installation.kind)
      : generatedInstances;
    const instances = uniqueTypeKroResources([...singletonInstances, ...requestedInstances]);
    if (!applicationMetadata || instances.length === 0) return { resources, instances, instancesAreAuthoritative: true };
    return {
      resources,
      instances: instances.map((instance) => installation && instance.apiVersion === installation.apiVersion && instance.kind === installation.kind ? {
        ...instance,
        metadata: {
          ...instance.metadata,
          name: applicationMetadata.name,
          ...(applicationMetadata.namespace ? { namespace: applicationMetadata.namespace } : {}),
        },
      } : instance),
      instancesAreAuthoritative: true,
    };
  } catch {
    // An installable Application usually has required spec fields, so asking
    // TypeKro to serialize a fabricated `{}` root instance correctly fails.
    // Singleton definitions are already concrete and remain valid deployment
    // prerequisites; preserve them without inventing root desired state.
    return { resources, instances: singletonInstances, instancesAreAuthoritative: true };
  }
}
function typeKroFrameworkCredentialReferences(
  credentials: readonly ApplicationFrameworkCredentialDependency[],
): { readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[] } {
  return credentials.length > 0
    ? { frameworkCredentials: credentials.map(({ kind, environmentName }) => ({ kind, environmentName })) }
    : {};
}
function typeKroExecutionNodeReferences(
  graph: ApplicationGraph | undefined,
  nodeId: string,
  artifactKind?: string,
): { readonly executionNodeIds?: readonly string[] } {
  if (!graph) return {};
  if (artifactKind === 'scheduleControlWorker') {
    const executionNodeIds = graph.nodes.filter(({ kind }) => kind === 'schedule').map(({ id }) => id).sort();
    return executionNodeIds.length > 0 ? { executionNodeIds } : {};
  }
  const node = graph.nodes.find(({ id }) => id === nodeId);
  if (!node) return {};
  const applicationHostedGateway = node.kind === 'gateway'
    && node.visibility !== 'internal'
    && graph.nodes.some((candidate) =>
      candidate.kind === 'provider' && candidate.interface === 'ApplicationHost');
  // The ApplicationHost owns a public gateway's browser-facing façade while
  // this artifact owns its executable query/subscription children. Internal
  // gateways have no host façade and retain their parent execution identity.
  const executionNodeIds = new Set<string>(applicationHostedGateway ? [] : [nodeId]);
  if (node.kind === 'processor' || node.kind === 'workflowWorker') {
    for (const handler of node.handlers) executionNodeIds.add(handler.nodeId);
  } else if (node.kind === 'gateway') {
    for (const query of node.queries) executionNodeIds.add(query.nodeId);
    for (const subscription of node.subscriptions) executionNodeIds.add(subscription.nodeId);
  }
  return { executionNodeIds: [...executionNodeIds].sort() };
}
