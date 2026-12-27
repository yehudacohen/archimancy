// typecast-file-boundary: the compiler validates graph discriminators and generated artifact shapes before projecting erased node unions into emitters.
import { requiresOwnedCelldOperator } from './celld-operator-requirement.js';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { celldOperator } from '@archimancy/celld-operator';
import type { ApplicationGraph, BundleArtifact, Diagnostic, OperatorDefinition, Result } from '@archimancy/core';
import { validateApplicationGraph } from '@archimancy/core';
import { diagnoseApplicationCommandHandlerClosures } from '../application-processors/command-handler-closure.js';
import { diagnoseApplicationWorkflowWorkerPoolCycles } from '../application-workflows/worker-pool-topology.js';
import {
  applicationImplementationConfigurationValues,
  applicationImplementationGraphSelection,
  applicationImplementationRuntimeConnections,
  applicationScheduleProviderCompatibilityFindings,
  completeApplicationLocalHostConfiguration,
} from '@archimancy/deployment-compiler';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { resolveApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import type { SelectedAgentCompilationInput } from '../application-agents/selected-configuration.js';
import { applicationGraphWithEntrypointPublicSurface } from '../application-facade/public-surface.js';
import { applicationGraphWithInferredApplicationHost, withLocalWebArtifacts } from '../application-host/index.js';
import { selectDeclaredLocalApplicationWebBuild } from '../application-host/local-web-build-inputs.js';
import { applicationGraphWithIdentityEvidenceAuthority } from '../application-identity-evidence.js';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority,
  projectSelectedApplicationProfileRoleBootstraps,
  materializeSelectedApplicationInstallationGraph,
  sealApplicationProfileAuthorityGraph,
  withTrustedDiscoveryMaterializationScope,
} from '../application-profile-authority.js';
import { applicationGraphWithRuntimeAuthorityDependencies } from '../application-runtime-authority-dependencies.js';
import { compilerArtifactLayout } from '../artifacts/index.js';
import { writeArtifactInventory } from '../artifacts/storage.js';
import { bundleHandlerEntrypoint } from '../bundling/index.js';
import type { ClosureGraph, CompileOptions, CompileResult, Compiler, CompilerFactory, HandlerAbiArtifact, OperatorArtifacts } from '../interfaces.js';
import { emitOperatorKubernetesYaml } from '../kubernetes-yaml/index.js';
import { buildOperatorManifest } from '../manifest/index.js';
import { withBoundedCompilerOutputRetention } from '../output-lifecycle.js';
import { emitHandlerWitArtifact, emitRuntimeContractArtifact } from '../runtime-contract/index.js';
import { emitWasmComponentArtifact } from '../wasm-component/index.js';
import { applicationGraphForComposition, applicationImplementationPlansForComposition, applicationInstallationForComposition } from './application-artifacts.js';
import { emitRuntimeImageDockerfile, emitStandaloneApplyScript } from './artifact-scripts.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { currentOwnedDiscoveryMaterialization, discoverEntrypointExports, discoverExportedOperators } from './entrypoint-discovery.js';
import { artifactsFromPaths, discoverAndSelectOperator, isOperatorDefinitionLike, outputDirectory, selectProvidedOperator, selectTypeKroComposition } from './pipeline-selection.js';
import { compiledTypeKroComposition, portableOperatorDefinition } from './pipeline-shapes.js';
import { generatedDispatcherEntrypoint } from './static-dispatcher.js';
import type { TypeKroCompositionArtifacts, TypeKroCompositionResource } from './typekro-artifact-contracts.js';
import { serializeCompositionResource } from './typekro-resource-serialization.js';
import { digestFile, safePathSegment, unique } from './utilities.js';
import { assemblyProviderAuthorities, ownedMaterializedProfileKey, isOwnedMaterializedProfile, selectedApplicationLayoutGraph, implementationPlanSetSelecting } from './application-graph-discovery.js';
import { celldOperatorCompilerEntrypoint, applicationGraphWithCompiledOperatorPermissions, emitTypeKroCompositionArtifacts } from './composition-emission.js';
import { error } from './pipeline-diagnostic.js';

export { applyGeneratedApplicationSourceMapPolicy } from '../generated-application-source-map-policy.js';
export { type ApplicationDiscoveryReuse, closeApplicationDiscoveryReuse, createApplicationDiscoveryReuse } from './application-discovery-reuse.js';

export {
  instrumentApplicationCallbackRegistrations,
  instrumentApplicationRuntimeModule,
} from './entrypoint-handler-instrumentation.js';
export { readLocalApplicationHostArtifact, readLocalApplicationHostCommand,
  readLocalApplicationHostFrameworkCredentials, readLocalRuntimeArtifacts } from './runtime-artifact-inventory.js';
export { type LocalWorkloadDatabaseAccess, readLocalWorkloadDatabaseAccess } from './local-workload-database-access.js';
export { bundleApplicationCompositionRuntimeEntrypoint } from './runtime-entrypoint.js';
export type {
  TypeKroCompositionAgentArtifactReference,
  TypeKroCompositionArtifacts,
  TypeKroCompositionBundleManifest,
  TypeKroCompositionContainerArtifactReference,
  TypeKroCompositionHttpArtifactReference,
  TypeKroCompositionLakehousePublisherArtifactReference,
  TypeKroCompositionManagedModelArtifactReference,
  TypeKroCompositionMcpArtifactReference,
  TypeKroCompositionMigrationArtifactReference,
  TypeKroCompositionOperatorArtifactReference,
  TypeKroCompositionOperatorArtifacts,
  TypeKroCompositionProcessorArtifactReference,
  TypeKroCompositionReactiveArtifactReference,
  TypeKroCompositionResource,
  TypeKroCompositionWorkflowArtifactReference,
} from './typekro-artifact-contracts.js';

export type CompilerPipelineStageName =
  | 'discoverOperators'
  | 'validateSchemas'
  | 'analyzeHandlers'
  | 'bundleJavaScript'
  | 'emitRuntimeContract'
  | 'emitWasmComponent'
  | 'buildManifest'
  | 'emitKubernetesArtifacts'
  | 'validateBundle';

export interface CompileOperatorRequest extends CompileOptions {
  readonly operatorName?: string;
  readonly dispatcherMode?: 'importEntrypoint' | 'staticSerializable';
}

interface CompileOperatorRequestWithDefinition extends CompileOperatorRequest {
  readonly operatorDefinition?: OperatorDefinition;
}

export interface CompileOperatorPlan {
  readonly entrypoint: string;
  readonly outDir: string;
  readonly stages: readonly CompilerPipelineStageName[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface CompilerPipelineStage<TInput, TOutput> {
  readonly name: CompilerPipelineStageName;
  run(input: TInput): Promise<Result<TOutput>> | Result<TOutput>;
}

export interface CompilerPipelineContext {
  readonly request: CompileOperatorRequest;
  readonly discoveredOperators?: readonly OperatorDefinition[];
  readonly selectedOperator?: OperatorDefinition;
  readonly closureGraph?: ClosureGraph;
  readonly handlerAbi?: HandlerAbiArtifact;
  readonly artifacts?: OperatorArtifacts;
  readonly diagnostics: readonly Diagnostic[];
}

export interface CompileOperatorPipeline {
  plan(request: CompileOperatorRequest): Result<CompileOperatorPlan>;
  run(request: CompileOperatorRequest): Promise<Result<CompileResult>>;
  stages(): readonly CompilerPipelineStageName[];
}

export interface CompileTypeKroCompositionRequest extends CompileOperatorRequest {
  readonly compositionName?: string;
  readonly operationCatalogPolicy?: 'development' | 'production';
  /** Assembly profile whose concrete provider graph must drive emitted runtime artifacts. */
  readonly profile?: string;
  /** Explicit environment-backed non-secret configuration values. Secret bindings remain references. */
  readonly configuration?: Readonly<Record<string, string | undefined>>;
  /** Concrete authored installation input for instance-aware profile compilation. */
  readonly installationSpec?: Readonly<Record<string, unknown>>;
  /** Local execution emits runnable boundaries without Kubernetes host artifacts. */
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  /** The Local issuer will own the selected web build after this preliminary compile. */
  readonly omitDeclaredLocalWebArtifacts?: boolean;
  /** Exact selected local private configuration proof; never graph/browser values. */
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly operatorKubernetesConnectionBindings?: Readonly<Record<string, NonNullable<CompileOptions['kubernetesConnectionBindings']>>>;
}

export interface CompileTypeKroCompositionResult {
  readonly composition: CompiledTypeKroComposition;
  readonly operatorCompiles: readonly CompileResult[];
  readonly artifacts: TypeKroCompositionArtifacts;
  readonly diagnostics: readonly Diagnostic[];
}
export interface CompiledTypeKroComposition {
  readonly resources: readonly TypeKroCompositionResource[];
}

const defaultStages: readonly CompilerPipelineStageName[] = [
  'discoverOperators',
  'validateSchemas',
  'analyzeHandlers',
  'bundleJavaScript',
  'emitRuntimeContract',
  'emitWasmComponent',
  'buildManifest',
  'emitKubernetesArtifacts',
  'validateBundle',
];

export function createCompilerPipeline(options: { readonly bundleHandler?: typeof bundleHandlerEntrypoint } = {}): CompileOperatorPipeline {
  return new MinimalCompileOperatorPipeline(options.bundleHandler ?? bundleHandlerEntrypoint);
}

/** Internal contract: normal source-map emission must have a physical artifact. */
export function requireSourceMapArtifact(sourceMapPath: string | undefined): string {
  if (!sourceMapPath) throw new Error('Source-map policy requires a physical handler source map.');
  return sourceMapPath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function createCompiler(): Compiler {
  const pipeline = createCompilerPipeline();
  return {
    async discover(entrypoint) {
      const result = await discoverExportedOperators(entrypoint);
      return result.ok ? { ok: true, value: result.value.operators } : result;
    },
    compile(options) {
      return pipeline.run(options);
    },
    validate(result) {
      return result.manifest ? { ok: true, value: result.diagnostics } : error('BUNDLE_INVALID', 'Compile result is missing an operator manifest.');
    },
  };
}

export function createCompilerFactory(): CompilerFactory {
  return {
    create: () => ({ ok: true, value: createCompiler() }),
    createPipeline: () => ({ ok: true, value: createCompilerPipeline() }),
  };
}

export async function compileTypeKroComposition(request: CompileTypeKroCompositionRequest): Promise<Result<CompileTypeKroCompositionResult>> {
  const compile = () => {
    if (request.artifactStorage?.retention === 'ephemeral') return compileTypeKroCompositionOwned(request);
    return withBoundedCompilerOutputRetention(resolve(request.outDir ?? '.archimancy'),
      () => compileTypeKroCompositionOwned(request), request.artifactStorage?.maxCompletedRuns);
  };
  if (request.omitDeclaredLocalWebArtifacts && request.executionTarget === 'local' && request.profile) {
    try {
      const declared = await selectDeclaredLocalApplicationWebBuild(resolve(request.entrypoint), request.profile);
      if (declared) return withLocalWebArtifacts(true, compile);
    } catch {
      return error('BUNDLE_INVALID', 'ARCHIMANCY_BUILD_INPUT_INVALID');
    }
  }
  return compile();
}

async function compileTypeKroCompositionOwned(request: CompileTypeKroCompositionRequest): Promise<Result<CompileTypeKroCompositionResult>> {
  const discovered = await observeCompilationPhase('discovery', () => discoverEntrypointExports(request.entrypoint));
  if (!discovered.ok) {
    return discovered;
  }
  const composition = selectTypeKroComposition(discovered.value.typeKroCompositions, request.compositionName);
  if (!composition.ok) {
    return composition;
  }
  const installNames = unique(composition.value.operatorInstalls.map((install) => install.operatorName));
  const capturedOperators = new Map<string, OperatorDefinition>();
  for (const install of composition.value.operatorInstalls) {
    if (isOperatorDefinitionLike(install.operator)) {
      capturedOperators.set(install.operatorName, install.operator);
    }
  }
  const exportedOperators = new Map(discovered.value.operators.map((operator) => [operator.name, operator]));
  const missingOperator = installNames.find((operatorName) => !capturedOperators.has(operatorName) && !exportedOperators.has(operatorName));
  if (missingOperator) {
    return error('BUNDLE_INVALID', `TypeKro composition captures operator ${missingOperator}, but the captured install does not include an archimancy operator definition and the entrypoint does not export one with that name.`);
  }

  const {
    compositionName: _compositionName,
    outDir: _outDir,
    operatorName: _operatorName,
    operatorKubernetesConnectionBindings,
    profile: _profile,
    configuration: _configuration,
    installationSpec: _installationSpec,
    omitDeclaredLocalWebArtifacts: _omitDeclaredLocalWebArtifacts,
    ...operatorRequest
  } = request;
  const outputRoot = outputDirectory(request);
  const operatorCompiles: CompileResult[] = [];
  for (const operatorName of installNames) {
    const operatorDefinition = capturedOperators.get(operatorName) ?? exportedOperators.get(operatorName);
    if (!operatorDefinition) {
      return error('BUNDLE_INVALID', `TypeKro composition captures operator ${operatorName}, but no operator definition is available for compilation.`);
    }
    const compileRequest: CompileOperatorRequestWithDefinition = {
      ...operatorRequest,
      operatorName,
      operatorDefinition: portableOperatorDefinition(operatorDefinition),
      ...(operatorKubernetesConnectionBindings?.[operatorName]
        ? { kubernetesConnectionBindings: operatorKubernetesConnectionBindings[operatorName] }
        : {}),
      dispatcherMode: 'staticSerializable',
      outDir: join(outputRoot, 'operators', safePathSegment(operatorName)),
    };
    const compiled = await createCompilerPipeline().run(compileRequest);
    if (!compiled.ok) {
      return compiled;
    }
    operatorCompiles.push(compiled.value);
  }

  const resolved = composition.value.resolveOperatorInstalls({ manifests: operatorCompiles });
  if (!resolved.ok) {
    return resolved;
  }
  const resolvedComposition = compiledTypeKroComposition(resolved.value, serializeCompositionResource);
  if (!resolvedComposition.ok) {
    return resolvedComposition;
  }
  const reusedProfileCandidate = request.profile && !request.installationSpec && operatorCompiles.length === 0
    ? currentOwnedDiscoveryMaterialization(
        request.entrypoint,
        ownedMaterializedProfileKey(request.compositionName, request.profile, request.configuration),
      )
    : undefined;
  const reusedProfile = isOwnedMaterializedProfile(reusedProfileCandidate, composition.value)
    ? reusedProfileCandidate
    : undefined;
  const materialized = await withTrustedDiscoveryMaterializationScope(async () => {
  const authoredApplicationGraph = reusedProfile?.authoredApplicationGraph
    ?? applicationGraphForComposition(composition.value);
  let implementationPlans = reusedProfile?.implementationPlans
    ?? applicationImplementationPlansForComposition(composition.value);
  if (authoredApplicationGraph && !reusedProfile) {
    captureDiscoveredApplicationProfileAuthority(authoredApplicationGraph, implementationPlans);
  }
  const withPublicSurface = async (graph: ApplicationGraph) => {
    const inferredHostGraph = await applicationGraphWithInferredApplicationHost(
      graph,
      request.entrypoint,
    );
    if (inferredHostGraph !== graph) {
      inheritApplicationProfileAuthority(graph, inferredHostGraph);
    }
    const projected = applicationGraphWithEntrypointPublicSurface(
        inferredHostGraph,
        {
          operationIds: discovered.value.applicationOperations.map(
            (operation) => operation.operationId,
          ),
          modelNames: discovered.value.applicationModels.map(
            (model) => model.modelName,
          ),
          signalIds: discovered.value.applicationSignals.map(
            (signal) => signal.signalId,
          ),
          durables: discovered.value.applicationDurables,
          hosted: true,
          schedules: discovered.value.applicationSchedules.map(
            (schedule) => schedule.graphNode,
          ),
          feeds: discovered.value.applicationFeeds.map((feed) => feed.graphNode),
          lakehousePublications: discovered.value.applicationLakehousePublications.map(
            (publication) => publication.graphNode,
          ),
          actorIds: discovered.value.applicationActors.map(
            (actor) => actor.actorId,
          ),
        },
      );
    if (projected !== inferredHostGraph) {
      inheritApplicationProfileAuthority(inferredHostGraph, projected);
    }
    return projected;
  };

  let applicationGraph = reusedProfile
    ? reusedProfile.authoredApplicationGraph
    : authoredApplicationGraph
      ? applicationGraphWithCompiledOperatorPermissions(authoredApplicationGraph, operatorCompiles)
      : undefined;
  if (applicationGraph && authoredApplicationGraph && !reusedProfile) {
    inheritApplicationProfileAuthority(authoredApplicationGraph, applicationGraph);
  }
  let executionGraph = applicationGraph;
  let selectedAgentImplementation: SelectedAgentCompilationInput | undefined;
  let privateConfiguration = request.privateConfiguration;
  if (request.profile) {
    if (!applicationGraph || !implementationPlans) {
      return { error: error('BUNDLE_INVALID', `Assembly profile ${request.profile} requires an Archimancy application graph and implementation plan set.`) };
    }
    const authoredPlan = reusedProfile?.implementationPlan ?? implementationPlans.plans.find(
      (candidate) => candidate.profile.id === request.profile,
    );
    if (!authoredPlan) {
      return {
        error: error(
          'BUNDLE_INVALID',
          `Application ${applicationGraph.metadata.name} has no assembly profile ${request.profile}. Available profiles: ${implementationPlans.plans.map((candidate) => candidate.profile.id).sort().join(', ') || '<none>'}.`,
        ),
      };
    }
    // The selected plan names what the Local host supplies, before anything is derived from it.
    const implementationPlan = completeApplicationLocalHostConfiguration(authoredPlan, request.configuration);
    // Emission, migrations and the plan artifact all read the selected profile's plan from the set.
    implementationPlans = implementationPlanSetSelecting(implementationPlans, implementationPlan);
    try {
      const localConfiguration = request.configuration;
      if (request.executionTarget === 'local' && localConfiguration && privateConfiguration === undefined) {
        const proofs = implementationPlan.implementations.flatMap(implementation => {
          const proof = resolveApplicationLocalPrivateConfiguration(implementation, localConfiguration);
          return proof ? [proof] : [];
        });
        if (proofs.length) privateConfiguration = proofs;
      }
      if (reusedProfile) {
        selectedAgentImplementation = { graph: applicationGraph, plan: implementationPlan, configuration: reusedProfile.configuration,
          ...(request.executionTarget === undefined || request.executionTarget === 'kubernetes'
            ? { credentialProjection: 'kubernetes' as const } : {}),
        };
        executionGraph = reusedProfile.executionGraph;
      } else {
        const configuration = applicationImplementationConfigurationValues(
          implementationPlan, (reference) => request.configuration?.[reference],
        );
        selectedAgentImplementation = { graph: applicationGraph, plan: implementationPlan, configuration,
          ...(request.installationSpec ? { installationSpec: request.installationSpec } : {}),
          ...(request.executionTarget === undefined || request.executionTarget === 'kubernetes'
            ? { credentialProjection: 'kubernetes' as const } : {}),
        };
        const selectedGraphSelection = applicationImplementationGraphSelection(
          applicationGraph, implementationPlan, { configuration, materializeRuntimeConnections: true },
        );
        // Validate the complete authored connection set before generated artifacts
        // can accept a selected profile with an unbound model/query/stream store.
        applicationImplementationRuntimeConnections(applicationGraph, implementationPlan);
        const selectedExecutionGraph = selectedGraphSelection.graph;
        inheritSelectedApplicationAssemblyProfileAuthority(
          applicationGraph,
          selectedExecutionGraph,
          implementationPlan.profile.id,
          implementationPlans.plans.map((plan) => plan.profile.id),
          assemblyProviderAuthorities(selectedGraphSelection, implementationPlan),
          implementationPlan, request.configuration,
        );
        if (request.installationSpec) {
          const installedExecutionGraph = await materializeSelectedApplicationInstallationGraph(
            selectedExecutionGraph,
            request.installationSpec,
          );
          executionGraph = installedExecutionGraph;
        } else {
          executionGraph = selectedExecutionGraph;
        }
        executionGraph = projectSelectedApplicationProfileRoleBootstraps(executionGraph);
        executionGraph = selectedApplicationLayoutGraph(executionGraph, implementationPlan);
      }
    } catch (cause) {
      return {
        error: error(
          'BUNDLE_INVALID',
          cause instanceof Error
            ? `Assembly profile ${request.profile} could not be materialized: ${cause.message}`
            : `Assembly profile ${request.profile} could not be materialized.`,
        ),
      };
    }
  }
  if (executionGraph && !request.profile && executionGraph.nodes.some(node =>
    node.kind === 'authorityManifest' && node.profileRoleBootstrapDeclarations?.length)) {
    return { error: error('BUNDLE_INVALID', 'PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED') };
  }
  // Public gateway validation and host inference must observe the selected
  // provider graph, including identity supplied only by an assembly profile.
  if (executionGraph) {
    const publicExecutionGraph = await withPublicSurface(executionGraph);
    const identityExecutionGraph = applicationGraphWithIdentityEvidenceAuthority(publicExecutionGraph);
    if (identityExecutionGraph !== publicExecutionGraph) {
      inheritApplicationProfileAuthority(publicExecutionGraph, identityExecutionGraph);
    }
    const runtimeExecutionGraph = applicationGraphWithRuntimeAuthorityDependencies(identityExecutionGraph);
    if (runtimeExecutionGraph !== identityExecutionGraph) {
      inheritApplicationProfileAuthority(identityExecutionGraph, runtimeExecutionGraph);
    }
    executionGraph = runtimeExecutionGraph;
    // A schedule the selected Scheduler cannot keep (for example a 30 s interval on a five-field cron provider) is
    // refused here, before any workload is emitted, rather than when schedule control first reconciles it.
    const scheduleFindings = applicationScheduleProviderCompatibilityFindings({
      graph: executionGraph, target: request.executionTarget ?? 'kubernetes', ...(request.profile ? { profile: request.profile } : {}),
    });
    if (scheduleFindings.length > 0) {
      return { error: error('COMPATIBILITY_FAILED', scheduleFindings.map(({ code, message }) => `${code}: ${message}`).join('\n')) };
    }
  }
  const reusableAuthoredGraph = request.profile ? applicationGraph : undefined;
  sealApplicationProfileAuthorityGraph(reusableAuthoredGraph);
  sealApplicationProfileAuthorityGraph(executionGraph);
  return {
    implementationPlans,
    reusableAuthoredGraph,
    executionGraph,
    selectedAgentImplementation,
    privateConfiguration,
  };
  });
  if ('error' in materialized) return materialized.error;
  const { implementationPlans, reusableAuthoredGraph, executionGraph, selectedAgentImplementation, privateConfiguration } = materialized;
  const applicationGraph = executionGraph;
  if (
    executionGraph
    && (request.executionTarget === undefined || request.executionTarget === 'kubernetes')
    && requiresOwnedCelldOperator(executionGraph)
    && !operatorCompiles.some((compiled) => compiled.manifest.metadata.name === celldOperator.definition.name)
  ) {
    const compileRequest: CompileOperatorRequestWithDefinition = {
      ...operatorRequest,
      entrypoint: await celldOperatorCompilerEntrypoint(),
      operatorName: celldOperator.definition.name,
      operatorDefinition: portableOperatorDefinition(celldOperator.definition),
      dispatcherMode: 'staticSerializable',
      outDir: join(outputRoot, 'operators', safePathSegment(celldOperator.definition.name)),
    };
    const compiled = await createCompilerPipeline().run(compileRequest);
    if (!compiled.ok) return compiled;
    operatorCompiles.push(compiled.value);
  }
  const applicationInstallation = applicationInstallationForComposition(composition.value);
  if (applicationGraph) {
    const graphDiagnostics = validateApplicationGraph(applicationGraph);
    if (graphDiagnostics.length > 0) {
      return error('COMPATIBILITY_FAILED', `Application graph is invalid: ${graphDiagnostics.map((diagnostic) => diagnostic.message).join('; ')}`);
    }
    const commandClosureDiagnostics = diagnoseApplicationCommandHandlerClosures(applicationGraph);
    if (commandClosureDiagnostics.length > 0) {
      return error(
        'COMPATIBILITY_FAILED',
        commandClosureDiagnostics.map((diagnostic) => diagnostic.message).join('; '),
      );
    }
  }
  const artifacts = await observeCompilationPhase('artifact-emission', () => emitTypeKroCompositionArtifacts({
    ...(selectedAgentImplementation ? { selectedAgentImplementation } : {}),
    entrypoint: request.entrypoint,
    outputRoot,
    outDir: join(outputRoot, 'typekro'),
    composition: resolvedComposition.value,
    operatorCompiles,
    ...(applicationGraph ? { applicationGraph } : {}),
    modelExports: discovered.value.applicationModels,
    ...(executionGraph ? { executionGraph } : {}),
    ...(reusableAuthoredGraph ? { authoredApplicationGraph: reusableAuthoredGraph, selectedProfile: request.profile } : {}),
    ...(implementationPlans ? { implementationPlans } : {}),
    ...(applicationInstallation ? { applicationInstallation } : {}),
    ...(request.operationCatalogPolicy ? { operationCatalogPolicy: request.operationCatalogPolicy } : {}),
    ...(request.executionTarget ? { executionTarget: request.executionTarget } : {}),
    ...(privateConfiguration ? { privateConfiguration } : {}),
    ...(request.artifactStorage ? { artifactStorage: request.artifactStorage } : {}),
    sourceMaps: request.portability.sourceMaps,
    ...(composition.value.name ? { exportName: composition.value.name } : {}),
  }));
  if (!artifacts.ok) {
    return artifacts;
  }
  const workflowTopologyDiagnostics = applicationGraph
    ? diagnoseApplicationWorkflowWorkerPoolCycles(applicationGraph)
    : [];
  return {
    ok: true,
    value: {
      composition: resolvedComposition.value,
      operatorCompiles,
      artifacts: artifacts.value,
      diagnostics: [
        ...operatorCompiles.flatMap((compiled) => compiled.diagnostics),
        ...workflowTopologyDiagnostics,
      ],
    },
  };
}

class MinimalCompileOperatorPipeline implements CompileOperatorPipeline {
  constructor(private readonly bundleHandler: typeof bundleHandlerEntrypoint = bundleHandlerEntrypoint) {}
  plan(request: CompileOperatorRequest): Result<CompileOperatorPlan> {
    if (request.packageName !== undefined) {
      return error('BUNDLE_INVALID', 'compile option packageName is not implemented yet; remove it so package naming is not silently ignored.');
    }
    if (request.adapter !== 'wasmComponent') {
      return error('BUNDLE_INVALID', 'archimancy currently supports only the wasmComponent runtime adapter.');
    }
    if (request.handlerAbiVersion !== 'archimancy.handler/v1alpha1') {
      return error('BUNDLE_INVALID', `archimancy currently supports only handlerAbiVersion archimancy.handler/v1alpha1, got ${request.handlerAbiVersion}.`);
    }
    if (request.adapterRequirements !== undefined) {
      return error('BUNDLE_INVALID', 'compile option adapterRequirements is not implemented as caller override yet; the compiler emits the canonical wasmComponent requirements and rejects overrides to avoid silently ignoring them.');
    }
    if (request.portability.allowedHostImports.length > 0) {
      return error('BUNDLE_INVALID', 'compile option portability.allowedHostImports is not implemented as caller override yet; host imports are derived from the canonical runtime contract and declared capabilities.');
    }
    return { ok: true, value: { entrypoint: request.entrypoint, outDir: outputDirectory(request), stages: defaultStages, diagnostics: [] } };
  }

  async run(request: CompileOperatorRequest): Promise<Result<CompileResult>> {
    if (request.artifactStorage?.retention === 'ephemeral') return this.runOwned(request);
    return withBoundedCompilerOutputRetention(outputDirectory(request), () => this.runOwned(request),
      request.artifactStorage?.maxCompletedRuns);
  }

  private async runOwned(request: CompileOperatorRequest): Promise<Result<CompileResult>> {
    const planned = this.plan(request);
    if (!planned.ok) {
      return planned;
    }

    // typecast: CompileOperatorRequest may carry an in-memory operator definition on the generated TypeKro path.
    const providedOperator = (request as CompileOperatorRequestWithDefinition).operatorDefinition;
    const selected = providedOperator
      ? selectProvidedOperator(providedOperator, request.operatorName)
      : await discoverAndSelectOperator(request.entrypoint, request.operatorName);
    if (!selected.ok) {
      return selected;
    }
    const layout = compilerArtifactLayout({ outDir: outputDirectory(request) });
    await mkdir(layout.bundleDir, { recursive: true });
    const hasCapabilities = Boolean(selected.value.capabilities && Object.keys(selected.value.capabilities).length > 0);
    // Runtime dispatch is metadata-first: authored ArkType graphs and the user
    // entrypoint must never be reconstructed inside each WASM invocation.
    const dispatcher = generatedDispatcherEntrypoint(request.entrypoint, selected.value, hasCapabilities, true, request.dispatcherMode ?? 'staticSerializable');
    if (!dispatcher.ok) {
      return dispatcher;
    }
    await writeFile(layout.generatedDispatcherEntrypointPath, dispatcher.value);
    const bundle = await this.bundleHandler({
      entrypoint: layout.generatedDispatcherEntrypointPath,
      outDir: layout.bundleDir,
      portabilitySourceRoot: dirname(request.entrypoint),
      portability: {
        allowDynamicImport: false,
        allowEnvironmentAccess: request.portability.allowEnvironmentAccess,
        allowFilesystemAccess: request.portability.allowFilesystemAccess,
        allowNetworkAccess: request.portability.allowNetworkAccess,
        sourceMaps: { emit: request.portability.sourceMaps.emit },
      },
    });
    if (!bundle.ok) {
      return bundle;
    }
    if (request.portability.sourceMaps.emit) {
      try { requireSourceMapArtifact(bundle.value.sourceMapPath); }
      catch (cause) { return error('BUNDLE_INVALID', cause instanceof Error ? cause.message : String(cause)); }
    }
    const runtimeContract = await emitRuntimeContractArtifact({ outDir: layout.contractDir });
    if (!runtimeContract.ok) {
      return runtimeContract;
    }
    const wit = await emitHandlerWitArtifact({ outDir: layout.contractDir });
    if (!wit.ok) {
      return wit;
    }
    const wasm = await emitWasmComponentArtifact({ javascriptBundlePath: bundle.value.javascriptBundlePath, witPath: wit.value.path, outDir: layout.wasmDir });
    if (!wasm.ok) {
      return wasm;
    }

    const additionalArtifacts: BundleArtifact[] = [
      { kind: 'handler-wit', path: wit.value.path, digest: wit.value.digest },
      { kind: 'javascript-bundle', path: bundle.value.javascriptBundlePath, digest: await digestFile(bundle.value.javascriptBundlePath) },
      ...(request.portability.sourceMaps.emit && bundle.value.sourceMapPath
        ? [{ kind: 'javascript-source-map' as const, path: bundle.value.sourceMapPath, digest: await digestFile(bundle.value.sourceMapPath) }]
        : []),
      { kind: 'esbuild-metafile', path: bundle.value.metafilePath, digest: await digestFile(bundle.value.metafilePath) },
    ];

    const manifest = buildOperatorManifest({
      operator: selected.value,
      handlerArtifactPath: wasm.value.path,
      handlerArtifactDigest: wasm.value.digest,
      runtimeContractPath: runtimeContract.value.path,
      runtimeContractDigest: runtimeContract.value.digest,
      additionalArtifacts,
      runtimeVersionRange: request.runtimeVersionRange,
      containerBuildContext: layout.rootDir,
      portability: request.portability,
      ...(request.kubernetesConnectionBindings ? { kubernetesConnectionBindings: request.kubernetesConnectionBindings } : {}),
    });
    if (!manifest.ok) {
      return manifest;
    }

    await mkdir(layout.rootDir, { recursive: true });
    const manifestJsonPath = `${layout.rootDir}/operator-manifest.json`;
    await writeFile(manifestJsonPath, `${JSON.stringify(manifest.value, null, 2)}\n`);
    await writeFile(layout.imageDockerfilePath, emitRuntimeImageDockerfile(manifest.value));
    await writeFile(layout.applyScriptPath, emitStandaloneApplyScript(manifest.value));
    await chmod(layout.applyScriptPath, 0o755);

    const yaml = await emitOperatorKubernetesYaml({ manifest: manifest.value, operator: selected.value, outDir: layout.kubernetesDir });
    if (!yaml.ok) {
      return yaml;
    }

    const artifactInventory = await observeCompilationPhase('artifact-storage', () => writeArtifactInventory(layout.rootDir, request.artifactStorage));
    const artifacts = artifactsFromPaths(manifestJsonPath, wasm.value.path, wit.value.path, yaml.value.paths, layout.imageDockerfilePath, layout.applyScriptPath, bundle.value.sourceMapPath, join(layout.rootDir, 'artifact-inventory.json'));
    // typecast: esbuild metafiles are JSON objects whose inputs map is the only field this minimal closure graph needs.
    const metafile = JSON.parse(await readFile(bundle.value.metafilePath, 'utf8')) as { readonly inputs?: Record<string, unknown> };
    const reachableModules = Object.keys(metafile.inputs ?? {});
    const closureGraph: ClosureGraph = {
      entrypoint: request.entrypoint,
      handlers: selected.value.handlers.map((handler) => ({
        handlerId: handler.id,
        exportName: 'handle',
        sourceFile: request.entrypoint,
        reachableModules,
        capturedConstants: {},
      })),
      modules: [],
      unsupportedDependencies: [],
      hostImports: manifest.value.spec.adapterRequirements?.hostImports ?? [],
    };

    return {
      ok: true,
      value: {
        manifest: manifest.value,
        artifacts,
        schemas: [],
        // typecast: the canonical runtime contract is the authoritative ABI source for this minimal pipeline; the richer HandlerAbiDefinition facade is not emitted yet.
        handlerAbi: { definition: runtimeContract.value.contract as unknown as HandlerAbiArtifact['definition'], witSource: wit.value.witSource, path: wit.value.path, digest: wit.value.digest },
        closureGraph,
        artifactInventory,
        diagnostics: bundle.value.diagnostics,
      },
    };
  }

  stages(): readonly CompilerPipelineStageName[] {
    return defaultStages;
  }
}
export {
  discoverApplicationGraph,
  type DiscoveredApplicationGraph,
  type ApplicationDiscoveredImplementationExecution,
  issueApplicationImplementationExecutionFromDiscoveredApplication,
  isIssuedApplicationImplementationExecutionFromDiscovery,
  applicationCompilePreviewConfigurationValues,
  discoverApplicationGraphWithExports,
} from './application-graph-discovery.js';
