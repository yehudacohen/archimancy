import { recordCompilerDiscoveryResultFailure } from './compiler-discovery-failure.js';
import { resolve } from 'node:path';
import type { ApplicationGraph, ApplicationImplementationPlan, ApplicationImplementationPlanSet, Result } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import { applicationGraphWithLayout } from '@archimancy/core/layout';
import type { ApplicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import {
  applicationImplementationConfigurationValues,
  applicationImplementationShapeConfigurationValues,
  applicationImplementationGraphSelection,
  applicationImplementationRuntimeConnections,
  completeApplicationLocalHostConfiguration,
} from '@archimancy/deployment-compiler';
import {
  type ApplicationImplementationExecutionRequirements,
  type ApplicationImplementationPhysicalContributor,
  type ApplicationSelectedImplementationExecution,
  compileApplicationImplementationExecutionRequirements,
  isIssuedSelectedApplicationImplementationExecution,
  issueSelectedApplicationImplementationExecution,
} from '@archimancy/deployment-compiler/implementation-contributions';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { applicationGraphWithEntrypointPublicSurface } from '../application-facade/public-surface.js';
import { applicationGraphWithInferredApplicationHost, type DeclaredLocalWebArtifactRoot, withLocalWebArtifacts } from '../application-host/index.js';
import type { ApplicationAssemblyProviderAuthority } from '../application-profile-authority.js';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority,
  projectSelectedApplicationProfileRoleBootstraps,
  materializeSelectedApplicationInstallationGraph,
  sealApplicationProfileAuthorityGraph,
  selectedApplicationImplementationPlanAuthority,
  withTrustedDiscoveryMaterializationScope,
} from '../application-profile-authority.js';
import { applicationProfileRoleBootstrapPreviewValues } from '../application-profile-role-bootstrap.js';
import { applicationGraphForComposition, applicationImplementationPlansForComposition } from './application-artifacts.js';
import { discoverEntrypointExports, rememberOwnedDiscoveryMaterialization, type TypeKroCompositionExport } from './entrypoint-discovery.js';
import { applicationEntrypointSideEffectImportMessage, applicationEntrypointSideEffectImports } from './entrypoint-side-effect-imports.js';
import { discoverApplicationGraphInWorker } from './isolated-application-discovery.js';
import type { ApplicationDiscoveryInput } from './application-discovery-inputs.js';
import { type ApplicationDiscoveryReuse, applicationDiscoveryReuseKey, rememberApplicationDiscovery, reuseApplicationDiscovery } from './application-discovery-reuse.js';
import { snapshotApplicationDiscoveryConfiguration } from './application-discovery-configuration.js';
import { captureLocalRuntimeValueDigestAndComparison } from './local-runtime-value-digest.js';
import { currentLocalRuntimePreparedDiscovery } from './local-runtime-prepared-discovery.js';
import { selectTypeKroComposition } from './pipeline-selection.js';
import { error } from './pipeline-diagnostic.js';


export async function discoverApplicationGraph(entrypoint: string, compositionName?: string): Promise<Result<ApplicationGraph>> {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, compositionName);
  return discovered.ok ? { ok: true, value: discovered.value.graph } : discovered;
}

export interface DiscoveredApplicationGraph {
  readonly graph: ApplicationGraph;
  /** Digest of the exact compiler-generated discovery bundle, including imported source. */
  readonly sourceBundleDigest?: string;
  /** Exact plan selected by direct trusted discovery, never loaded from emitted JSON. */
  readonly selectedImplementationPlan?: ApplicationImplementationPlan;
  /** Authored assembly implementation-plan catalog discovered on the composition. */
  readonly implementationPlans?: ApplicationImplementationPlanSet;
  /** Pre-configuration selected graph retaining authored binding references. */
  readonly selectedSourceGraph?: ApplicationGraph;
  readonly operationExports: readonly { readonly name: string; readonly operationId: string }[];
  readonly modelExports: readonly { readonly name: string; readonly modelName: string }[];
  readonly signalExports: readonly { readonly name: string; readonly signalId: string }[];
  readonly agentExports: readonly { readonly name: string; readonly agentName: string }[];
  readonly objectStoreExports: readonly { readonly name: string; readonly objectStoreName: string }[];
  readonly durableExports: readonly { readonly name: string; readonly kind: 'workflow' | 'task' | 'job'; readonly id: string }[];
  readonly scheduleExports: readonly { readonly name: string; readonly id: string }[];
  readonly lakehousePublicationExports: readonly { readonly name: string; readonly id: string }[];
  readonly actorExports: readonly { readonly name: string; readonly actorId: string }[];
}

export interface ApplicationDiscoveredImplementationExecution {
  readonly plan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly selectionAuthority: ApplicationSelectedImplementationExecution;
  readonly sourceBundleDigest: string;
  readonly discoveryGeneration: number;
}

interface TrustedDiscoveryGeneration {
  readonly sourceOwner: string;
  readonly generation: number;
  readonly graph: ApplicationGraph;
  readonly graphDigest: string;
  readonly graphMatches: () => boolean;
  readonly selectedImplementationPlan?: ApplicationImplementationPlan;
  readonly selectedImplementationPlanDigest?: string;
  readonly sourceBundleDigest?: string;
}

const trustedDiscoveredApplications = new WeakMap<
  DiscoveredApplicationGraph,
  TrustedDiscoveryGeneration
>();
const currentDiscoveryGenerations = new Map<string, number>();
const issuedDiscoveredExecutions = new WeakMap<
  ApplicationDiscoveredImplementationExecution,
  { readonly discovered: DiscoveredApplicationGraph; readonly authority: TrustedDiscoveryGeneration }
>();
let nextDiscoveryGeneration = 1;

function trustDiscoveredApplication(
  discovered: DiscoveredApplicationGraph,
  sourceOwner: string,
): void {
  const graphIdentity = captureLocalRuntimeValueDigestAndComparison(discovered.graph);
  const authority = Object.freeze({
    sourceOwner,
    generation: nextDiscoveryGeneration++,
    graph: discovered.graph,
    graphDigest: graphIdentity.digest,
    graphMatches: graphIdentity.matches,
    ...(discovered.selectedImplementationPlan
      ? {
          selectedImplementationPlan: discovered.selectedImplementationPlan,
          selectedImplementationPlanDigest: digestApplicationDeploymentValue(
            discovered.selectedImplementationPlan,
          ),
        }
      : {}),
    ...(discovered.sourceBundleDigest
      ? { sourceBundleDigest: discovered.sourceBundleDigest }
      : {}),
  });
  currentDiscoveryGenerations.set(sourceOwner, authority.generation);
  trustedDiscoveredApplications.set(discovered, authority);
}

function isCurrentTrustedDiscovery(
  discovered: DiscoveredApplicationGraph,
  authority: TrustedDiscoveryGeneration,
): boolean {
  try {
    return trustedDiscoveredApplications.get(discovered) === authority
      && currentDiscoveryGenerations.get(authority.sourceOwner) === authority.generation
      && discovered.graph === authority.graph
      && authority.graphMatches()
      && discovered.selectedImplementationPlan === authority.selectedImplementationPlan
      && (discovered.selectedImplementationPlan === undefined
        ? authority.selectedImplementationPlanDigest === undefined
        : digestApplicationDeploymentValue(discovered.selectedImplementationPlan)
          === authority.selectedImplementationPlanDigest)
      && discovered.sourceBundleDigest === authority.sourceBundleDigest;
  } catch {
    return false;
  }
}

/**
 * Issues physical execution from one exact compiler discovery result. The
 * result object, source bundle and generation are process-private provenance;
 * serialized graph/plan bytes cannot recreate this authority.
 */
export function issueApplicationImplementationExecutionFromDiscoveredApplication(
  discovered: DiscoveredApplicationGraph,
  contributors: readonly ApplicationImplementationPhysicalContributor[],
): ApplicationDiscoveredImplementationExecution {
  const authority = trustedDiscoveredApplications.get(discovered);
  const plan = discovered.selectedImplementationPlan;
  if (!authority
    || !isCurrentTrustedDiscovery(discovered, authority)
    || !plan || plan.profile.id.length === 0
    || typeof discovered.sourceBundleDigest !== 'string'
    || !/^sha256:[a-f0-9]{64}$/u.test(discovered.sourceBundleDigest)) {
    throw new Error('Application implementation execution requires a current compiler discovery result.');
  }
  const selected = discoveredAssemblyProviderAuthorities(discovered).map(binding => ({
    graphNodeId: binding.providerNodeId, bindingId: binding.bindingId,
    implementationId: binding.implementationId, configurationDigest: binding.configurationDigest,
  }));
  const compiled = compileApplicationImplementationExecutionRequirements(plan, contributors);
  const selectionAuthority = issueSelectedApplicationImplementationExecution({
    graph: discovered.graph,
    profile: plan.profile.id,
    selectedPlan: plan,
    requirements: compiled.artifact,
    requirementsDigest: compiled.digest,
    selected,
  });
  if (!isIssuedSelectedApplicationImplementationExecution(
    selectionAuthority,
    plan,
    compiled.artifact,
    compiled.digest,
  )) {
    throw new Error('Application implementation execution authority was not issued.');
  }
  const result = Object.freeze({
    plan,
    requirements: compiled.artifact,
    requirementsDigest: compiled.digest,
    selectionAuthority,
    sourceBundleDigest: discovered.sourceBundleDigest,
    discoveryGeneration: authority.generation,
  });
  issuedDiscoveredExecutions.set(result, { discovered, authority });
  return result;
}

/** @internal Exact in-process discovery receipt validation for physical executors. */
export function isIssuedApplicationImplementationExecutionFromDiscovery(
  receipt: ApplicationDiscoveredImplementationExecution,
): boolean {
  const issued = issuedDiscoveredExecutions.get(receipt);
  return issued !== undefined
    && isCurrentTrustedDiscovery(issued.discovered, issued.authority)
    && receipt.discoveryGeneration === issued.authority.generation
    && receipt.plan === issued.discovered.selectedImplementationPlan
    && receipt.sourceBundleDigest === issued.discovered.sourceBundleDigest;
}

function profileObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Only a current, source-owner discovery result can supply exact plan/binding correspondence. */
function discoveredAssemblyProviderAuthorities(discovered: DiscoveredApplicationGraph): readonly ApplicationAssemblyProviderAuthority[] {
  const authority = trustedDiscoveredApplications.get(discovered), plan = discovered.selectedImplementationPlan;
  if (!authority || !isCurrentTrustedDiscovery(discovered, authority) || !plan
    || !/^sha256:[a-f0-9]{64}$/u.test(discovered.sourceBundleDigest ?? '')) {
    throw new Error('Assembly profile authority requires a current source-owner discovery result.');
  }
  return plan.bindings.map(binding => {
    const implementation = plan.implementations.find(candidate => candidate.id === binding.implementation);
    const nodes = discovered.graph.nodes.filter(node => {
      if (node.kind !== 'provider' || !profileObject(node.config)) return false;
      const authority = node.config.assemblyBinding;
      if (!profileObject(authority)) return false;
      return authority.apiVersion === 'archimancy.assemblyBinding/v1alpha1'
        && authority.profile === plan.profile.id
        && authority.profileDigest === plan.profile.digest
        && authority.bindingId === binding.id
        && authority.implementationId === binding.implementation
        && authority.configurationDigest === implementation?.identity.configurationDigest;
    });
    if (!implementation || nodes.length !== 1) {
      throw new Error(`Application implementation execution has no exact discovered binding for ${binding.id}.`);
    }
    return {
      providerNodeId: nodes[0]?.id ?? '',
      profileDigest: plan.profile.digest,
      bindingId: binding.id,
      implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest,
    };
  });
}

function applicationDiscoverySourceOwner(
  entrypoint: string,
  compositionName: string | undefined,
): string {
  return canonicalJsonV1String({
    entrypoint: resolve(entrypoint),
    compositionName: compositionName ?? null,
  });
}

export function assemblyProviderAuthorities(
  selection: ApplicationImplementationGraphSelection,
  plan: ApplicationImplementationPlanSet['plans'][number],
): readonly ApplicationAssemblyProviderAuthority[] {
  return selection.bindings.map((binding) => {
    const implementation = plan.implementations.find((candidate) => candidate.id === binding.implementationId);
    if (!implementation) {
      throw new Error(`Assembly profile ${plan.profile.id} lost implementation ${binding.implementationId}.`);
    }
    return {
      providerNodeId: binding.providerNodeId,
      bindingId: binding.bindingId,
      implementationId: binding.implementationId,
      profileDigest: plan.profile.digest,
      configurationDigest: implementation.identity.configurationDigest,
    };
  });
}

/** @internal Reconstruct the same selected preview bindings in the issuer
 * and each discovery host. The Local preview has no runtime start authority. */
export function applicationCompilePreviewConfigurationValues(
  graph: ApplicationGraph, plan: ApplicationImplementationPlan, lookup: (reference: string) => string | undefined,
): Readonly<Record<string, string | undefined>> {
  const values = applicationImplementationShapeConfigurationValues(plan, lookup);
  const authority = applicationProfileRoleBootstrapPreviewValues(graph, plan.profile.id, reference =>
    (Object.hasOwn(values, reference) ? values[reference] : undefined) ?? lookup(reference));
  return Object.freeze({ ...values, ...authority });
}

/** @internal Restore the existing assembly authority for a reply from an
 * owned discovery process. The protocol owner must already bind the reply. */
function restoreOwnedApplicationDiscovery(result: Result<DiscoveredApplicationGraph>, entrypoint: string,
  compositionName: string | undefined, profile: string | undefined, configurationResolution: 'values' | 'shape' | 'role-bootstrap-shape' | undefined,
  configuration: Readonly<Record<string, string | undefined>> | undefined): Result<DiscoveredApplicationGraph> {
  if (!result.ok) return result;
  let value = result.value;
  captureDiscoveredApplicationProfileAuthority(value.graph, value.implementationPlans);
  const sourceOwner = applicationDiscoverySourceOwner(entrypoint, compositionName);
  if (profile !== undefined) {
    trustDiscoveredApplication(value, sourceOwner);
    const plan = value.selectedImplementationPlan;
    if (!plan || plan.profile.id !== profile) {
      return error('BUNDLE_INVALID', 'Isolated discovery did not retain the requested assembly profile.');
    }
    try {
      if (!inheritSelectedApplicationAssemblyProfileAuthority(value.graph, value.graph, profile, [plan.profile.id],
        discoveredAssemblyProviderAuthorities(value), plan, configurationResolution === 'shape'
          ? applicationCompilePreviewConfigurationValues(value.selectedSourceGraph ?? value.graph, plan, reference => configuration?.[reference])
          : configurationResolution === 'role-bootstrap-shape'
            ? { ...configuration, ...applicationProfileRoleBootstrapPreviewValues(value.selectedSourceGraph ?? value.graph, plan.profile.id, () => undefined) }
            : configuration)) throw new Error('Isolated selected assembly authority was not restored.');
      const graph = projectSelectedApplicationProfileRoleBootstraps(value.graph);
      if (graph !== value.graph) value = { ...value, graph };
    } catch (cause) {
      return error('BUNDLE_INVALID', cause instanceof Error
        ? `Isolated assembly profile authority could not be restored: ${cause.message}`
        : 'Isolated assembly profile authority could not be restored.');
    }
  }
  trustDiscoveredApplication(value, sourceOwner);
  return { ok: true, value };
}

interface OwnedMaterializedProfile {
  readonly kind: 'owned-materialized-profile';
  readonly composition: TypeKroCompositionExport;
  readonly authoredApplicationGraph: ApplicationGraph;
  readonly implementationPlans: ApplicationImplementationPlanSet;
  readonly implementationPlan: ApplicationImplementationPlan;
  readonly configuration: Readonly<Record<string, string | undefined>>;
  readonly executionGraph: ApplicationGraph;
}

export function ownedMaterializedProfileKey(
  compositionName: string | undefined,
  profile: string,
  configuration: Readonly<Record<string, string | undefined>> | undefined,
): string {
  const entries = configuration
    ? Object.entries(configuration)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
    : [];
  return JSON.stringify([compositionName ?? null, profile, entries]);
}

export function isOwnedMaterializedProfile(
  value: unknown,
  composition: TypeKroCompositionExport,
): value is OwnedMaterializedProfile {
  return !!value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'owned-materialized-profile'
    && Reflect.get(value, 'composition') === composition;
}

export async function discoverApplicationGraphWithExports(
  entrypoint: string,
  compositionName?: string,
  options: {
    readonly hosted?: boolean;
    readonly isolation?: 'worker';
    readonly timeoutMs?: number;
    /** Authored assembly profile used by runtime-facing adapters. */
    readonly profile?: string;
    /** Installation values used to materialize the selected provider graph. */
    readonly installationSpec?: Readonly<Record<string, unknown>>;
    /** API-owned non-secret configuration used during trusted selected recapture. */
    readonly configuration?: Readonly<Record<string, string | undefined>>;
    /**
     * `shape` materializes the selected profile with type-valid placeholders for configuration values not supplied:
     * for tools that need the selected graph's shape and never run it (a UI server in front of a running application).
     */
    readonly configurationResolution?: 'values' | 'shape' | 'role-bootstrap-shape';
    /** Host-only admission preview. Ignore conventional checkout web manifests. */
    readonly ignorePrebuiltWebArtifacts?: true;
    readonly declaredWebArtifactRoot?: DeclaredLocalWebArtifactRoot;
    /** Isolated only: reuse the owner's last reply for a byte-identical request. */
    readonly reuse?: ApplicationDiscoveryReuse;
    /**
     * Off by default. Refuse an entrypoint that adds modules only through bare local imports
     * (APPLICATION_ENTRYPOINT_SIDE_EFFECT_IMPORT), so every module reaches the graph through a declared form.
     */
    readonly requireDeclaredEntrypointModules?: true;
  } = {},
): Promise<Result<DiscoveredApplicationGraph>> {
  if (options.requireDeclaredEntrypointModules) {
    const sideEffectImports = applicationEntrypointSideEffectImports(entrypoint);
    if (sideEffectImports.length > 0) return error('BUNDLE_INVALID', applicationEntrypointSideEffectImportMessage(entrypoint, sideEffectImports));
  }
  if (options.isolation === 'worker') {
    let configuration: Readonly<Record<string, string | undefined>> | undefined;
    try { configuration = snapshotApplicationDiscoveryConfiguration(options.configuration); }
    catch { return error('BUNDLE_INVALID', 'APPLICATION_DISCOVERY_CONFIGURATION_INVALID'); }
    const prepared = currentLocalRuntimePreparedDiscovery();
    if (prepared && options.hosted === undefined && !options.installationSpec && !options.ignorePrebuiltWebArtifacts
      && (options.configurationResolution === undefined || options.configurationResolution === 'values')
      && prepared.matches(entrypoint, compositionName, options.profile, configuration)) {
      const result = await prepared.discover(options.declaredWebArtifactRoot);
      return restoreOwnedApplicationDiscovery(result, entrypoint, compositionName,
        options.profile, options.configurationResolution, configuration);
    }
    const { reuse, ...request } = options;
    // The remembered reply is the Worker's raw DATA. Trust and profile
    // authority are restored below exactly as for a fresh reply.
    // The resolver treats undefined as absent. Keep it out of the strictly
    // canonical key even when the host explicitly includes an empty slot.
    const keyConfiguration = configuration && Object.fromEntries(Object.entries(configuration)
      .filter((entry): entry is [string, string] => entry[1] !== undefined));
    const reuseKey = reuse ? applicationDiscoveryReuseKey({ entrypoint: resolve(entrypoint), compositionName: compositionName ?? null,
      hosted: options.hosted ?? null, profile: options.profile ?? null, installationSpec: options.installationSpec ?? null,
      configuration: keyConfiguration ?? null, configurationResolution: options.configurationResolution ?? 'values',
      ignorePrebuiltWebArtifacts: options.ignorePrebuiltWebArtifacts === true,
      declaredWebArtifactIdentity: options.declaredWebArtifactRoot?.identity ?? null }) : undefined;
    const reused = reuse && reuseKey ? await reuseApplicationDiscovery<DiscoveredApplicationGraph>(reuse, reuseKey, entrypoint) : undefined;
    let inputs: readonly ApplicationDiscoveryInput[] | undefined;
    const isolated: Result<DiscoveredApplicationGraph> = reused ? { ok: true, value: reused }
      : await discoverApplicationGraphInWorker(entrypoint, compositionName, {
        ...request, ...(configuration === undefined ? {} : { configuration }), onInputs: value => { inputs = value; },
      });
    if (!isolated.ok) return isolated;
    if (reuse && reuseKey && !reused && inputs) rememberApplicationDiscovery(reuse, reuseKey, entrypoint, isolated.value, inputs);
    return restoreOwnedApplicationDiscovery(isolated, entrypoint, compositionName,
      options.profile, options.configurationResolution, configuration);
  }
  if (options.ignorePrebuiltWebArtifacts || options.declaredWebArtifactRoot) {
    const { ignorePrebuiltWebArtifacts, declaredWebArtifactRoot, ...discovery } = options;
    return withLocalWebArtifacts(ignorePrebuiltWebArtifacts ?? declaredWebArtifactRoot,
      () => discoverApplicationGraphWithExports(entrypoint, compositionName, discovery));
  }
  const discovered = await discoverEntrypointExports(entrypoint);
  if (!discovered.ok) return discovered;
  const selected = selectTypeKroComposition(discovered.value.typeKroCompositions, compositionName);
  if (!selected.ok) return recordCompilerDiscoveryResultFailure(selected, 'composition-selection');
  const graph = applicationGraphForComposition(selected.value);
  if (graph) {
    return withTrustedDiscoveryMaterializationScope(async () => {
    const discoveredImplementationPlans = applicationImplementationPlansForComposition(selected.value);
    captureDiscoveredApplicationProfileAuthority(graph, discoveredImplementationPlans);
    let executionGraph = graph;
    let materializedExecutionGraph: ApplicationGraph | undefined;
    let selectedImplementationPlan: ApplicationImplementationPlan | undefined;
    let selectedSourceGraph: ApplicationGraph | undefined;
    if (options.profile) {
      const implementationPlans = discoveredImplementationPlans;
      const authoredPlan = implementationPlans?.plans.find(
        (candidate) => candidate.profile.id === options.profile,
      );
      if (!implementationPlans || !authoredPlan) {
        return recordCompilerDiscoveryResultFailure(error(
          'BUNDLE_INVALID',
          `Application ${graph.metadata.name} has no assembly profile ${options.profile}. Available profiles: ${implementationPlans?.plans.map((candidate) => candidate.profile.id).sort().join(', ') || '<none>'}.`,
        ), 'profile-plan');
      }
      // The selected plan names what the Local host supplies, before anything is derived from it.
      const implementationPlan = completeApplicationLocalHostConfiguration(authoredPlan, options.configuration);
      selectedImplementationPlan = implementationPlan;
      try {
        selectedSourceGraph = applicationImplementationGraphSelection(executionGraph, implementationPlan).graph;
        const lookup = (reference: string) => options.configuration?.[reference];
        const configuration = options.configurationResolution === 'shape'
          ? applicationCompilePreviewConfigurationValues(executionGraph, implementationPlan, lookup)
          : applicationImplementationConfigurationValues(implementationPlan, lookup);
        const selectedGraphSelection = applicationImplementationGraphSelection(
          executionGraph,
          implementationPlan,
          { configuration, materializeRuntimeConnections: true },
        );
        // Profile selection must validate every authored runtime consumer, even
        // when no processor or migration emitter happens to need its connection.
        applicationImplementationRuntimeConnections(executionGraph, implementationPlan);
        const selectedExecutionGraph = selectedGraphSelection.graph;
        const authoredAssemblyProfileNames = implementationPlans?.plans.map((plan) => plan.profile.id);
        if (!authoredAssemblyProfileNames) {
          throw new Error('Assembly profile authority requires an authored implementation-plan catalog.');
        }
        inheritSelectedApplicationAssemblyProfileAuthority(
          executionGraph,
          selectedExecutionGraph,
          implementationPlan.profile.id,
          authoredAssemblyProfileNames,
          assemblyProviderAuthorities(selectedGraphSelection, implementationPlan),
          implementationPlan, options.configurationResolution === 'shape' ? configuration
            : options.configurationResolution === 'role-bootstrap-shape'
              ? { ...options.configuration, ...applicationProfileRoleBootstrapPreviewValues(executionGraph, implementationPlan.profile.id, () => undefined) }
              : options.configuration,
        );
        if (options.installationSpec) {
          executionGraph = await materializeSelectedApplicationInstallationGraph(
            selectedExecutionGraph,
            options.installationSpec,
          );
          selectedImplementationPlan = selectedApplicationImplementationPlanAuthority(executionGraph) ?? selectedImplementationPlan;
        } else {
          executionGraph = selectedExecutionGraph;
        }
        executionGraph = projectSelectedApplicationProfileRoleBootstraps(executionGraph);
        executionGraph = selectedApplicationLayoutGraph(executionGraph, implementationPlan);
        if (!options.installationSpec && (options.configurationResolution === undefined || options.configurationResolution === 'values')) {
          materializedExecutionGraph = executionGraph;
          const materialized: OwnedMaterializedProfile = Object.freeze({
            kind: 'owned-materialized-profile',
            composition: selected.value,
            authoredApplicationGraph: graph,
            implementationPlans: implementationPlanSetSelecting(implementationPlans, implementationPlan),
            implementationPlan,
            configuration,
            executionGraph,
          });
          rememberOwnedDiscoveryMaterialization(
            entrypoint,
            ownedMaterializedProfileKey(compositionName, options.profile, options.configuration),
            materialized,
          );
        }
        // Match composition compilation: resolve the authored profile first.
        // An inferred placeholder must not rename its selected host identity.
        const inferredHostGraph = await applicationGraphWithInferredApplicationHost(executionGraph, entrypoint);
        if (inferredHostGraph !== executionGraph) {
          inheritApplicationProfileAuthority(executionGraph, inferredHostGraph);
          executionGraph = inferredHostGraph;
        }
      } catch (cause) {
        return recordCompilerDiscoveryResultFailure(error(
          'BUNDLE_INVALID',
          cause instanceof Error
            ? `Assembly profile ${options.profile} could not be materialized: ${cause.message}`
            : `Assembly profile ${options.profile} could not be materialized.`,
        ), 'profile-materialization', cause);
      }
    }
    const publicGraph = applicationGraphWithEntrypointPublicSurface(executionGraph, {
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
      ...(options.hosted === undefined ? {} : { hosted: options.hosted }),
      schedules: discovered.value.applicationSchedules.map((schedule) => schedule.graphNode),
      feeds: discovered.value.applicationFeeds.map((feed) => feed.graphNode),
      lakehousePublications: discovered.value.applicationLakehousePublications.map((publication) => publication.graphNode),
      actorIds: discovered.value.applicationActors.map((actor) => actor.actorId),
    });
    inheritApplicationProfileAuthority(executionGraph, publicGraph);
    // Seal every escaping graph with full fail-closed provenance before scope exit.
    sealApplicationProfileAuthorityGraph(materializedExecutionGraph);
    sealApplicationProfileAuthorityGraph(publicGraph);
    const value: DiscoveredApplicationGraph = {
      graph: publicGraph,
      ...(discovered.value.sourceBundleDigest ? { sourceBundleDigest: discovered.value.sourceBundleDigest } : {}),
      ...(selectedImplementationPlan ? { selectedImplementationPlan } : {}),
      ...(discoveredImplementationPlans ? { implementationPlans: discoveredImplementationPlans } : {}),
      ...(selectedSourceGraph ? { selectedSourceGraph } : {}),
      operationExports: discovered.value.applicationOperations,
      modelExports: discovered.value.applicationModels,
      signalExports: discovered.value.applicationSignals,
      agentExports: discovered.value.applicationAgents,
      objectStoreExports: discovered.value.applicationObjectStores,
      durableExports: discovered.value.applicationDurables,
      scheduleExports: discovered.value.applicationSchedules.map(({ name, id }) => ({ name, id })),
      lakehousePublicationExports: discovered.value.applicationLakehousePublications.map(({ name, graphNode }) => ({ name, id: graphNode.id })),
      actorExports: discovered.value.applicationActors,
    };
    trustDiscoveredApplication(
      value,
      applicationDiscoverySourceOwner(entrypoint, compositionName),
    );
    return { ok: true, value };
    });
  }
  return recordCompilerDiscoveryResultFailure(error('BUNDLE_INVALID', `TypeKro composition ${compositionName ?? selected.value.name ?? '<selected>'} does not expose an Archimancy ApplicationGraph.`), 'application-graph');
}

/**
 * The selected profile's layout (`profile.defaults({ layout })`) placed onto its graph,
 * keeping the selected profile authority. Without a layout the graph is returned as is.
 */
export function selectedApplicationLayoutGraph(graph: ApplicationGraph, plan: ApplicationImplementationPlan): ApplicationGraph {
  if (plan.profile.layout === undefined) return graph;
  const projected = applicationGraphWithLayout(graph, plan.profile.layout);
  inheritApplicationProfileAuthority(graph, projected);
  return projected;
}

/** The plan set with its selected profile's plan as selected (completed with the Local host's configuration). */
export function implementationPlanSetSelecting(set: ApplicationImplementationPlanSet, selected: ApplicationImplementationPlan): ApplicationImplementationPlanSet {
  return set.plans.includes(selected) ? set
    : { ...set, plans: set.plans.map(plan => plan.profile.id === selected.profile.id ? selected : plan) };
}
