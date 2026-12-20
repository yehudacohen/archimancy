// typecast-file-boundary: The trusted discovery boundary captures authored profile contracts before exposing graph projections.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type ApplicationGraph,
  type ApplicationImplementationPlan,
  type ApplicationImplementationPlanSet,
  type ApplicationProviderCallbackRuntimeContract,
  type ApplicationProfileProviderSelectionContract,
  canonicalJsonV1String,
} from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { resolveApplicationPublicInvocationConfiguration, type SelectedApplicationPublicInvocationConfiguration } from './application-public-invocation-declarations.js';
import { materializeApplicationInstallationValue } from './application-deployment-graph.js';
import { captureUnchangedOwnData } from './own-data-comparison.js';
import { applicationProfileRoleBootstrapDeclarations, resolveApplicationProfileRoleBootstrapConfiguration,
  projectApplicationProfileRoleBootstrapManifest,
  type SelectedApplicationProfileRoleBootstrapConfiguration } from './application-profile-role-bootstrap.js';

interface DiscoveredProfileAuthorityState {
  generation: number;
  providers: ReadonlyMap<string, ApplicationProfileProviderSelectionContract>;
  assemblyProviders: ReadonlyMap<string, AssemblyProviderProfile>;
  authoredImplementationPlans?: ApplicationImplementationPlanSet | undefined;
  provenance: string;
}

interface AssemblyProviderProfile {
  readonly apiVersion: 'archimancy.assemblyProviderSelection/v1alpha1';
  readonly profiles: readonly { readonly name: string; readonly digest: string }[];
  readonly branches: readonly { readonly variant: string; readonly privateRuntime?: unknown }[];
}

interface DiscoveredProfileAuthorityGrant {
  readonly state: DiscoveredProfileAuthorityState;
  readonly generation: number;
  /** Compare against the exact graph bytes authorized by this grant. */
  readonly graphIsCurrent: () => boolean;
  readonly selectedProfile?: string;
  /** Whether the selected name belongs to the installation discriminator or assembly catalog. */
  readonly selectedProfileKind?: 'installation' | 'assembly';
  readonly executionProviders?: ReadonlyMap<string, ApplicationProfileProviderSelectionContract>;
  readonly assemblyProviders?: ReadonlyMap<string, ApplicationAssemblyProviderAuthority>;
  readonly selectedImplementationPlan?: ApplicationImplementationPlan;
  readonly publicInvocationConfiguration?: SelectedApplicationPublicInvocationConfiguration;
  readonly roleBootstrapConfiguration?: SelectedApplicationProfileRoleBootstrapConfiguration;
}

/** Exact selected implementation-plan binding carried only in the private grant. */
export interface ApplicationAssemblyProviderAuthority {
  readonly providerNodeId: string;
  readonly bindingId: string;
  readonly implementationId: string;
  readonly profileDigest: string;
  readonly configurationDigest: string;
}

const authorityStateBySourceGraph = new WeakMap<object, DiscoveredProfileAuthorityState>();
const authorityGrantByGraph = new WeakMap<object, DiscoveredProfileAuthorityGrant>();
const deferredProfileAuthorityGraphs = new AsyncLocalStorage<Set<object>>();

function captureImmediateApplicationProfileGraphComparison(graph: object): () => boolean {
  let unchanged = captureUnchangedOwnData(graph);
  const provenance = canonicalJsonV1String(graph);
  return () => {
    if (unchanged?.() === true) return true;
    if (canonicalJsonV1String(graph) !== provenance) return false;
    // Equal canonical bytes were just verified. Re-anchor the own-data check
    // to this exact state, so an equal-valued rewrite does not force a full
    // re-encoding on every later read. A real change still misses both.
    unchanged = captureUnchangedOwnData(graph);
    return true;
  };
}

function captureApplicationProfileGraphComparison(graph: object): () => boolean {
  const deferred = deferredProfileAuthorityGraphs.getStore();
  if (deferred) {
    deferred.add(graph);
    return () => deferred.has(graph);
  }
  return captureImmediateApplicationProfileGraphComparison(graph);
}

/**
 * @internal Runs a trusted compiler materialization pipeline without eagerly
 * canonicalizing transient intermediate graphs. Every escaping graph MUST be
 * sealed via `sealApplicationProfileAuthorityGraph` before the scope exits;
 * any unsealed intermediate graph has its grant revoked on scope exit.
 */
export async function withTrustedDiscoveryMaterializationScope<T>(run: () => Promise<T>): Promise<T> {
  if (deferredProfileAuthorityGraphs.getStore()) return run();
  const deferred = new Set<object>();
  try {
    return await deferredProfileAuthorityGraphs.run(deferred, run);
  } finally {
    for (const unsealed of deferred) {
      authorityGrantByGraph.delete(unsealed);
    }
    deferred.clear();
  }
}

/**
 * @internal Seals an escaping graph inside `withTrustedDiscoveryMaterializationScope`
 * with a full fail-closed `captureImmediateApplicationProfileGraphComparison`.
 */
export function sealApplicationProfileAuthorityGraph(graph: object | undefined): void {
  if (!graph) return;
  const deferred = deferredProfileAuthorityGraphs.getStore();
  if (!deferred || !deferred.has(graph)) return;
  const grant = authorityGrantByGraph.get(graph);
  deferred.delete(graph);
  if (!grant) return;
  authorityGrantByGraph.set(graph, {
    ...grant,
    graphIsCurrent: captureImmediateApplicationProfileGraphComparison(graph),
  });
}

function immutableProfileAuthority<T extends object>(profile: T): T {
  const clone = structuredClone(profile) as T;
  const freeze = (value: unknown): unknown => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  };
  return freeze(clone) as T;
}

/**
 * Called only on a graph returned directly by trusted application discovery.
 * Arbitrary graph/compiler entrypoints cannot establish this root.
 */
export function captureDiscoveredApplicationProfileAuthority(
  graph: ApplicationGraph,
  authoredImplementationPlans?: ApplicationImplementationPlanSet,
): void {
  const providers = new Map<string, ApplicationProfileProviderSelectionContract>();
  const assemblyProviders = new Map<string, AssemblyProviderProfile>();
  for (const node of graph.nodes) {
    if (node.kind !== 'provider') continue;
    if (node.config?.profile) {
      const profile = node.config.profile as unknown as ApplicationProfileProviderSelectionContract;
      if (profile.apiVersion === 'archimancy.profileProvider/v1alpha1') {
        providers.set(node.id, immutableProfileAuthority(profile));
      }
    }
    if (node.config?.assemblyProfile) {
      const profile = node.config.assemblyProfile as unknown as AssemblyProviderProfile;
      if (profile.apiVersion === 'archimancy.assemblyProviderSelection/v1alpha1') {
        assemblyProviders.set(node.id, immutableProfileAuthority(profile));
      }
    }
  }
  const frozenAuthoredImplementationPlans = authoredImplementationPlans
    ? immutableProfileAuthority(authoredImplementationPlans)
    : undefined;
  const provenance = canonicalJsonV1String(
    {
      providers: [...providers.entries()].sort(([left], [right]) => left.localeCompare(right)),
      assemblyProviders: [...assemblyProviders.entries()].sort(([left], [right]) => left.localeCompare(right)),
      ...(frozenAuthoredImplementationPlans ? { authoredImplementationPlans: frozenAuthoredImplementationPlans } : {}),
      // Bootstrap intent/policy reconfiguration revokes earlier projections of
      // this discovered owner, just as provider-branch changes already do.
      ...(graph.nodes.some(node => node.kind === 'authorityManifest' && node.profileRoleBootstrapDeclarations !== undefined)
        ? { profileRoleBootstrapAuthority: graph.nodes.filter(node => node.kind === 'authorityManifest') } : {}),
    },
  );
  const existing = authorityStateBySourceGraph.get(graph);
  if (existing) {
    if (existing.provenance !== provenance) {
      existing.generation += 1;
      existing.providers = providers;
      existing.assemblyProviders = assemblyProviders;
      existing.authoredImplementationPlans = frozenAuthoredImplementationPlans;
      existing.provenance = provenance;
    }
    authorityGrantByGraph.set(graph, {
      state: existing,
      generation: existing.generation,
      graphIsCurrent: captureApplicationProfileGraphComparison(graph),
    });
    return;
  }
  // A genuine discovered composition can have a sole authored assembly profile
  // with no serialized provider branches. Retain its source-owner provenance;
  // selected authority is still established only by the real catalog/bindings.
  // This hook remains private to trusted discovery; JSON copies inherit none.
  const state: DiscoveredProfileAuthorityState = {
    generation: 1,
    providers,
    assemblyProviders,
    ...(frozenAuthoredImplementationPlans ? { authoredImplementationPlans: frozenAuthoredImplementationPlans } : {}),
    provenance,
  };
  authorityStateBySourceGraph.set(graph, state);
  authorityGrantByGraph.set(graph, {
    state,
    generation: state.generation,
    graphIsCurrent: captureApplicationProfileGraphComparison(graph),
  });
}

/** Maintained compiler projection; an existing different owner is never overwritten. */
export function inheritApplicationProfileAuthority(source: object, target: object): boolean {
  const authority = currentGrant(source);
  if (!authority) return false;
  const existing = authorityGrantByGraph.get(target);
  if (existing && existing.state !== authority.state) {
    throw new Error('Application profile authority cannot transfer across application owners.');
  }
  authorityGrantByGraph.set(target, {
    state: authority.state,
    generation: authority.generation,
    graphIsCurrent: captureApplicationProfileGraphComparison(target),
    ...(authority.selectedProfile === undefined ? {} : { selectedProfile: authority.selectedProfile }),
    ...(authority.selectedProfileKind === undefined ? {} : { selectedProfileKind: authority.selectedProfileKind }),
    ...(authority.executionProviders === undefined ? {} : { executionProviders: authority.executionProviders }),
    ...(authority.assemblyProviders === undefined ? {} : { assemblyProviders: authority.assemblyProviders }),
    ...(authority.selectedImplementationPlan === undefined ? {} : { selectedImplementationPlan: authority.selectedImplementationPlan }),
    ...(authority.publicInvocationConfiguration === undefined ? {} : { publicInvocationConfiguration: authority.publicInvocationConfiguration }),
    ...(authority.roleBootstrapConfiguration === undefined ? {} : { roleBootstrapConfiguration: authority.roleBootstrapConfiguration }),
  });
  return true;
}

/** Maintained physical projection; binds one real plan selection to its exact derived graph. */
export function inheritSelectedApplicationProfileAuthority(
  source: object,
  target: object,
  selectedProfile: string,
): boolean {
  const authority = currentGrant(source);
  if (!authority) return false;
  const existing = authorityGrantByGraph.get(target);
  if (existing && existing.state !== authority.state) {
    throw new Error('Application profile authority cannot transfer across application owners.');
  }
  const canonicalProfiles = [...authority.state.providers.values()].filter(
    (profile) => profile.apiVersion === 'archimancy.profileProvider/v1alpha1'
      && profile.descriptor?.apiVersion === 'archimancy.profile/v1alpha1',
  );
  const selectedByEveryProvider = canonicalProfiles.length > 0
    && canonicalProfiles.every((profile) => {
      const descriptor = profile.descriptor;
      return Array.isArray(descriptor.variants)
        && descriptor.variants.includes(selectedProfile);
    });
  if (!selectedByEveryProvider) {
    throw new Error(`Application profile authority does not declare selection ${selectedProfile}.`);
  }
  authorityGrantByGraph.set(target, {
    state: authority.state,
    generation: authority.generation,
    graphIsCurrent: captureApplicationProfileGraphComparison(target),
    selectedProfile,
    selectedProfileKind: 'installation',
  });
  return true;
}

/**
 * Records a selection owned by the target-free assembly catalog. Unlike the
 * compatibility helper above, this validates against the authored assembly
 * plan names and never consults the installation-spec variant discriminator.
 */
export function inheritSelectedApplicationAssemblyProfileAuthority(
  source: object,
  target: object,
  selectedProfile: string,
  assemblyProfileNames: readonly string[],
  selectedBindings: readonly ApplicationAssemblyProviderAuthority[],
  selectedImplementationPlan?: ApplicationImplementationPlan,
  configuration?: Readonly<Record<string, string | undefined>>,
): boolean {
  const authority = currentGrant(source);
  if (!authority) return false;
  if (!assemblyProfileNames.includes(selectedProfile)) {
    throw new Error(`Assembly profile authority does not declare selection ${selectedProfile}.`);
  }
  if (selectedBindings.length === 0) {
    throw new Error(`Assembly profile authority requires exact selected implementation bindings for ${selectedProfile}.`);
  }
  const assemblyProviders = new Map<string, ApplicationAssemblyProviderAuthority>();
  for (const binding of selectedBindings) {
    if (!binding.providerNodeId || !binding.bindingId || !binding.implementationId
      || !/^sha256:[a-f0-9]{64}$/u.test(binding.profileDigest)
      || !/^sha256:[a-f0-9]{64}$/u.test(binding.configurationDigest)
      || assemblyProviders.has(binding.providerNodeId)) {
      throw new Error(`Assembly profile authority has an invalid or duplicate selected implementation binding for ${selectedProfile}.`);
    }
    assemblyProviders.set(binding.providerNodeId, Object.freeze({ ...binding }));
  }
  if (selectedImplementationPlan) {
    if (selectedImplementationPlan.schemaVersion !== 'archimancy.implementationPlan/v1alpha1'
      || selectedImplementationPlan.profile.id !== selectedProfile
      || selectedBindings.some((binding) => !selectedImplementationPlan.bindings.some((entry) =>
        entry.id === binding.bindingId
        && entry.implementation === binding.implementationId
        && selectedImplementationPlan.profile.digest === binding.profileDigest))) {
      throw new Error(`Assembly profile authority has no exact selected implementation plan for ${selectedProfile}.`);
    }
    if (selectedImplementationPlan.application !== (target as Partial<ApplicationGraph>).metadata?.name) {
      throw new Error(`Assembly profile authority implementation plan belongs to a different application.`);
    }
    for (const binding of selectedBindings) {
      assertSelectedAssemblyImplementationBinding(
        target,
        selectedProfile,
        binding,
        selectedImplementationPlan,
        false,
      );
    }
  }
  const existing = authorityGrantByGraph.get(target);
  if (existing && existing.state !== authority.state) {
    throw new Error('Application profile authority cannot transfer across application owners.');
  }
  // Existing non-graph authority projections do not acquire HTTP intent.
  const publicInvocationConfiguration = Array.isArray((target as Partial<ApplicationGraph>).nodes)
    ? resolveApplicationPublicInvocationConfiguration(
        target as ApplicationGraph, selectedProfile, selectedImplementationPlan?.profile.digest ?? '', configuration,
      ) : undefined;
  if (publicInvocationConfiguration && !selectedImplementationPlan) {
    throw new Error('PUBLIC_INVOCATION_SELECTED_CONFIGURATION_REQUIRED');
  }
  const roleBootstrapConfiguration = Array.isArray((target as Partial<ApplicationGraph>).nodes)
    ? resolveApplicationProfileRoleBootstrapConfiguration(target as ApplicationGraph,
        selectedProfile, selectedImplementationPlan?.profile.digest ?? '', assemblyProfileNames,
        selectedBindings.map(binding => binding.providerNodeId), configuration) : undefined;
  if (roleBootstrapConfiguration && !selectedImplementationPlan) {
    throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
  }
  // Read only declared data descriptors before the final source-owner proof.
  if (currentGrant(source) !== authority) throw new Error(roleBootstrapConfiguration
    ? 'PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED' : 'PUBLIC_INVOCATION_SELECTED_CONFIGURATION_REQUIRED');
  authorityGrantByGraph.set(target, {
    state: authority.state,
    generation: authority.generation,
    graphIsCurrent: captureApplicationProfileGraphComparison(target),
    ...(publicInvocationConfiguration ? { publicInvocationConfiguration } : {}),
    ...(roleBootstrapConfiguration ? { roleBootstrapConfiguration } : {}),
    selectedProfile,
    selectedProfileKind: 'assembly',
    assemblyProviders,
    ...(selectedImplementationPlan
      ? { selectedImplementationPlan: immutableProfileAuthority(selectedImplementationPlan) }
      : {}),
  });
  return true;
}

/** Trusted selected projection only. This adds an eligibility declaration to
 * the existing canonical manifest, never an admitted identity or active grant. */
export function projectSelectedApplicationProfileRoleBootstraps(graph: ApplicationGraph): ApplicationGraph {
  const authority = currentGrant(graph);
  if (!authority) throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
  if (applicationProfileRoleBootstrapDeclarations(graph).length === 0) return graph;
  const snapshot = authority.roleBootstrapConfiguration;
  if (authority.selectedProfileKind !== 'assembly' || !authority.selectedImplementationPlan || !snapshot
    || snapshot.profile !== authority.selectedProfile
    || snapshot.profileDigest !== authority.selectedImplementationPlan.profile.digest) {
    throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
  }
  for (const binding of authority.assemblyProviders?.values() ?? []) {
    assertSelectedAssemblyImplementationBinding(graph, snapshot.profile, binding, authority.selectedImplementationPlan, false);
  }
  if (currentGrant(graph) !== authority) throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
  const projected = projectApplicationProfileRoleBootstrapManifest(graph, snapshot);
  if (!inheritApplicationProfileAuthority(graph, projected)) throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
  return projected;
}

/** @internal Exact selected variant carried only by the compiler-private graph grant. */
export function selectedApplicationProfileAuthority(graph: object): string | undefined {
  return currentGrant(graph)?.selectedProfile;
}

/** Private selected-origin snapshot. A graph copy or changed graph has none;
 * projections inherit only through the existing discovered owner grant. */
export function selectedApplicationPublicInvocationConfiguration(graph: object): SelectedApplicationPublicInvocationConfiguration | undefined {
  const grant = currentGrant(graph);
  const configuration = grant?.publicInvocationConfiguration;
  if (grant?.selectedProfileKind !== 'assembly' || !grant.selectedImplementationPlan || !configuration
    || !grant.selectedProfile || configuration.profile !== grant.selectedProfile
    || configuration.profileDigest !== grant.selectedImplementationPlan.profile.digest
    || !grant.assemblyProviders?.size) return undefined;
  for (const binding of grant.assemblyProviders.values()) {
    assertSelectedAssemblyImplementationBinding(graph, grant.selectedProfile,
      binding, grant.selectedImplementationPlan, false);
  }
  return currentGrant(graph) === grant ? configuration : undefined;
}

/** @internal Distinguishes installation variants from target-free assembly names. */
export function selectedApplicationProfileAuthorityKind(graph: object): 'installation' | 'assembly' | undefined {
  return currentGrant(graph)?.selectedProfileKind;
}

/** @internal Installation-materialized selected branches kept beside canonical visible provenance. */
export function selectedApplicationProfileProviderExecutionAuthority(
  graph: object,
  providerNodeId: string,
): ApplicationProfileProviderSelectionContract | undefined {
  const grant = currentGrant(graph);
  return grant?.executionProviders?.get(providerNodeId)
    ?? (grant?.selectedProfileKind === 'installation'
      ? grant.state.providers.get(providerNodeId) : undefined);
}

/** @internal Exact selected assembly binding, never reconstructed from graph JSON. */
export function selectedApplicationAssemblyProviderAuthority(
  graph: object,
  providerNodeId: string,
): ApplicationAssemblyProviderAuthority | undefined {
  return currentGrant(graph)?.assemblyProviders?.get(providerNodeId);
}

/** @internal One exact current graph proof for a synchronous binding batch.
 * Snapshot caller-controlled iteration BEFORE checking the graph. The returned
 * array and the grant-owned binding records are immutable; this is a point-in-
 * time read, not a cached grant or permission to skip later currentness checks.
 * In particular, a mutated graph cannot borrow an earlier batch's proof. */
export function selectedApplicationAssemblyProviderAuthorities(
  graph: object,
  providerNodeIds: readonly string[],
): readonly ApplicationAssemblyProviderAuthority[] {
  const identifiers = [...providerNodeIds];
  const grant = currentGrant(graph);
  const bindings: ApplicationAssemblyProviderAuthority[] = [];
  for (const identifier of identifiers) {
    const binding = grant?.assemblyProviders?.get(identifier);
    if (binding) bindings.push(binding);
  }
  return Object.freeze(bindings);
}

/** Exact trusted profile plan, never reconstructed from selected graph JSON. */
export function selectedApplicationImplementationPlanAuthority(
  graph: object,
): ApplicationImplementationPlan | undefined {
  const grant = currentGrant(graph);
  return grant?.selectedProfileKind === 'assembly'
    ? grant.selectedImplementationPlan
    : undefined;
}

/** Authored assembly implementation-plan catalog captured at trusted discovery. */
export function authoredApplicationImplementationPlansAuthority(
  graph: object,
): ApplicationImplementationPlanSet | undefined {
  return currentGrant(graph)?.state.authoredImplementationPlans;
}

/** Exact private branch from the trusted authored graph, never from selected graph JSON. */
export function selectedApplicationAssemblyProviderProfileAuthority(
  graph: object,
  providerNodeId: string,
): { readonly variant: string; readonly privateRuntime?: unknown; readonly callbackRuntime?: ApplicationProviderCallbackRuntimeContract } | undefined {
  return selectedAssemblyProviderProfileFromGrant(graph, providerNodeId, currentGrant(graph));
}

type SelectedAssemblyProviderProfile = NonNullable<ReturnType<typeof selectedApplicationAssemblyProviderProfileAuthority>>;

/** @internal Resolve the branch and compare its declared binding under the same
 * graph grant. Reprove the grant after branch and binding reads before returning. */
export function selectedApplicationAssemblyProviderRuntimeSelection(
  graph: object, providerNodeId: string, declaredBinding: Readonly<Record<string, unknown>>,
) {
  const grant = currentGrant(graph);
  const binding = grant?.assemblyProviders?.get(providerNodeId);
  if (!grant || !binding) return undefined;
  const profile = selectedAssemblyProviderProfileFromGrant(graph, providerNodeId, grant);
  if (!profile) return undefined;
  const matchesBinding = declaredBinding.profile === grant.selectedProfile
    && declaredBinding.profileDigest === binding.profileDigest
    && declaredBinding.bindingId === binding.bindingId
    && declaredBinding.implementationId === binding.implementationId
    && declaredBinding.configurationDigest === binding.configurationDigest;
  if (currentGrant(graph) !== grant) return undefined;
  return Object.freeze({ profile, binding, plan: grant.selectedImplementationPlan, matchesBinding });
}

function selectedAssemblyProviderProfileFromGrant(
  graph: object,
  providerNodeId: string,
  grant: DiscoveredProfileAuthorityGrant | undefined,
): SelectedAssemblyProviderProfile | undefined {
  if (grant?.selectedProfileKind !== 'assembly' || !grant.selectedProfile
    || !grant.assemblyProviders?.has(providerNodeId)) return undefined;
  const profile = grant.state.assemblyProviders.get(providerNodeId);
  const binding = grant.assemblyProviders.get(providerNodeId);
  if (!profile && binding && grant.selectedImplementationPlan) {
    const implementation = assertSelectedAssemblyImplementationBinding(
      graph,
      grant.selectedProfile,
      binding,
      grant.selectedImplementationPlan,
    );
    return Object.freeze({
      variant: grant.selectedProfile,
      ...(implementation.privateRuntime
        ? { privateRuntime: implementation.privateRuntime }
        : {}),
      ...(implementation.callbackRuntime ? { callbackRuntime: implementation.callbackRuntime } : {}),
    });
  }
  if (profile?.apiVersion !== 'archimancy.assemblyProviderSelection/v1alpha1') return undefined;
  const provenance = profile.profiles.filter(entry => entry.name === grant.selectedProfile);
  const branches = profile.branches.filter(entry => entry.variant === grant.selectedProfile);
  if (provenance.length !== 1 || branches.length !== 1
    || provenance[0]?.digest !== binding?.profileDigest) {
    throw new Error(`Selected assembly provider ${providerNodeId} has no exact trusted profile branch.`);
  }
  const implementation = binding && grant.selectedImplementationPlan
    ? assertSelectedAssemblyImplementationBinding(graph, grant.selectedProfile, binding, grant.selectedImplementationPlan)
    : undefined;
  const branch = branches[0];
  if (!branch) return undefined;
  return Object.freeze({ ...branch,
    ...(implementation?.callbackRuntime ? { callbackRuntime: implementation.callbackRuntime } : {}),
  });
}

function currentGrant(graph: object): DiscoveredProfileAuthorityGrant | undefined {
  const grant = authorityGrantByGraph.get(graph);
  if (!grant || grant.generation !== grant.state.generation) return undefined;
  try {
    return grant.graphIsCurrent() ? grant : undefined;
  } catch {
    return undefined;
  }
}

function assertSelectedAssemblyImplementationBinding(
  graph: object,
  selectedProfile: string,
  binding: ApplicationAssemblyProviderAuthority,
  plan: ApplicationImplementationPlan,
  requirePrivateRuntimeMatch = true,
): ApplicationImplementationPlan['implementations'][number] {
  const graphCandidate = graph as Partial<ApplicationGraph>;
  const providerNodes = Array.isArray(graphCandidate.nodes)
    ? graphCandidate.nodes.filter(node => node.kind === 'provider' && node.id === binding.providerNodeId)
    : [];
  const provider = providerNodes.length === 1 ? providerNodes[0] : undefined;
  const planBindings = plan.bindings.filter(candidate => candidate.id === binding.bindingId);
  const implementations = plan.implementations.filter(candidate => candidate.id === binding.implementationId);
  const planBinding = planBindings.length === 1 ? planBindings[0] : undefined;
  const implementation = implementations.length === 1 ? implementations[0] : undefined;
  const selectedBinding = provider?.kind === 'provider'
    && provider.config?.assemblyBinding
    && typeof provider.config.assemblyBinding === 'object'
    && !Array.isArray(provider.config.assemblyBinding)
      ? provider.config.assemblyBinding
      : undefined;
  const capabilityInterface = implementation?.identity.capability.interface.split('@')[0];
  const selectedPrivateRuntime = provider?.kind === 'provider'
    ? provider.config?.selectedPrivateRuntime
    : undefined;
  let privateRuntimeMatches = false;
  try {
    privateRuntimeMatches = implementation !== undefined
      && canonicalJsonV1String(selectedPrivateRuntime ?? null)
        === canonicalJsonV1String(implementation.privateRuntime ?? null);
  } catch {
    privateRuntimeMatches = false;
  }
  const mismatches = [
    plan.schemaVersion !== 'archimancy.implementationPlan/v1alpha1' && 'plan schema',
    plan.profile.id !== selectedProfile && 'profile identity',
    plan.profile.digest !== binding.profileDigest && 'profile digest',
    !planBinding && 'plan binding',
    !implementation && 'implementation',
    planBinding?.implementation !== binding.implementationId && 'binding implementation',
    planBinding?.capability.interface !== implementation?.identity.capability.interface && 'capability interface',
    implementation?.identity.configurationDigest !== binding.configurationDigest && 'configuration digest',
    provider?.kind !== 'provider' && 'provider node',
    provider?.kind === 'provider' && provider.interface !== capabilityInterface && 'provider interface',
    selectedBinding?.apiVersion !== 'archimancy.assemblyBinding/v1alpha1' && 'graph binding schema',
    selectedBinding?.profile !== selectedProfile && 'graph profile',
    selectedBinding?.profileDigest !== binding.profileDigest && 'graph profile digest',
    selectedBinding?.bindingId !== binding.bindingId && 'graph binding identity',
    selectedBinding?.implementationId !== binding.implementationId && 'graph implementation identity',
    selectedBinding?.configurationDigest !== binding.configurationDigest && 'graph configuration digest',
    provider?.kind === 'provider'
      && (provider.config?.selectedCallbackRuntimeDigest ?? undefined) !== implementation?.callbackRuntime?.digest
      && 'callback runtime digest',
    requirePrivateRuntimeMatch && !privateRuntimeMatches
      && `private runtime (${selectedPrivateRuntime === undefined ? 'missing' : 'present'}/${implementation?.privateRuntime === undefined ? 'missing' : 'present'})`,
  ].filter((value): value is string => typeof value === 'string');
  if (mismatches.length > 0 || !implementation) {
    throw new Error(
      `Selected assembly provider ${binding.providerNodeId} has no exact implementation-plan branch (${mismatches.join(', ')}).`,
    );
  }
  return implementation;
}

export function validateApplicationProfileProviderAuthority(
  selection: unknown,
  graph: object,
  providerNodeId: string,
): readonly string[] {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    return ['Application profile provider selection is missing.'];
  }
  const authority = currentGrant(graph)?.state.providers.get(providerNodeId);
  if (!authority) {
    return ['Application profile provider has no application-owned canonical authority.'];
  }
  try {
    if (canonicalJsonV1String(selection) !== canonicalJsonV1String(authority)) {
      return ['Application profile provider selection does not match its application-owned canonical authority.'];
    }
  } catch {
    return ['Application profile provider canonical authority is not a supported closed contract.'];
  }
  return [];
}

/**
 * Materialize executable provider configuration for one installation while
 * retaining the exact application-owned profile contracts that authenticated
 * the selected physical graph. Profile contracts contain every inactive
 * branch by design, so installation lowering must never reinterpret them as
 * active `${schema.spec...}` values.
 */
export async function materializeSelectedApplicationInstallationGraph(
  graph: ApplicationGraph,
  installationSpec: Readonly<Record<string, unknown>>,
): Promise<ApplicationGraph> {
  const retainedProfiles = new Map<string, ApplicationProfileProviderSelectionContract>();
  for (const node of graph.nodes) {
    if (node.kind !== 'provider' || node.config?.profile === undefined) continue;
    const uniqueProviderIdentity = graph.nodes.filter((candidate) => candidate.id === node.id).length === 1;
    if (uniqueProviderIdentity
      && validateApplicationProfileProviderAuthority(node.config.profile, graph, node.id).length === 0) {
      retainedProfiles.set(
        node.id,
        node.config.profile as unknown as ApplicationProfileProviderSelectionContract,
      );
    }
  }
  const grant = currentGrant(graph);
  const executionProviders = new Map<string, ApplicationProfileProviderSelectionContract>();
  for (const [providerNodeId, profile] of retainedProfiles) {
    const selectedProfile = grant?.selectedProfile;
    const branches = await Promise.all(profile.branches.map(async (branch) => {
      if (branch.variant !== selectedProfile || branch.config === undefined) return branch;
      return {
        ...branch,
        config: await materializeApplicationInstallationValue(branch.config, installationSpec),
      };
    }));
    executionProviders.set(providerNodeId, { ...profile, branches });
  }
  // These declarations are source policy DATA, never installation-expression
  // strings. Keep even inactive reasons/references opaque until selection.
  const roleDeclarations = new Map(graph.nodes.flatMap(node => node.kind === 'authorityManifest'
    && node.profileRoleBootstrapDeclarations !== undefined ? [[node.id, node.profileRoleBootstrapDeclarations] as const] : []));
  const materializationGraph: ApplicationGraph = roleDeclarations.size ? { ...graph,
    nodes: graph.nodes.map(node => {
      if (node.kind !== 'authorityManifest' || node.profileRoleBootstrapDeclarations === undefined) return node;
      const { profileRoleBootstrapDeclarations: _declarations, ...base } = node;
      return base;
    }) } : graph;
  const materialized = await materializeApplicationInstallationValue(materializationGraph, installationSpec);
  // Materializing installation expressions (`${schema.spec.*}`) resolves
  // provider configurations into their concrete instance values. Re-digest the
  // trusted selected implementation plan with the same installation spec so
  // assembly binding digests stay cryptographically bound to the exact
  // materialized implementation configuration without weakening tamper checks.
  const materializedImplementationDigests = new Map<string, { readonly original: string; readonly materialized: string }>();
  let materializedPlan = grant?.selectedImplementationPlan;
  if (materializedPlan) {
    const updatedImplementations = await Promise.all(
      materializedPlan.implementations.map(async (implementation) => {
        const nextConfiguration = await materializeApplicationInstallationValue(
          implementation.configuration,
          installationSpec,
        );
        const nextDigest = digestApplicationDeploymentValue(nextConfiguration);
        if (nextDigest === implementation.identity.configurationDigest) {
          return implementation;
        }
        materializedImplementationDigests.set(implementation.id, {
          original: implementation.identity.configurationDigest,
          materialized: nextDigest,
        });
        return {
          ...implementation,
          configuration: nextConfiguration,
          identity: {
            ...implementation.identity,
            configurationDigest: nextDigest,
          },
        };
      }),
    );
    if (materializedImplementationDigests.size > 0) {
      materializedPlan = {
        ...materializedPlan,
        implementations: updatedImplementations,
      };
    }
  }
  const materializedAssemblyProviders = grant?.assemblyProviders
    ? (materializedImplementationDigests.size === 0
        ? grant.assemblyProviders
        : new Map(
            [...grant.assemblyProviders.entries()].map(([providerNodeId, authority]) => {
              const updated = materializedImplementationDigests.get(authority.implementationId);
              if (!updated || updated.original !== authority.configurationDigest) {
                return [providerNodeId, authority] as const;
              }
              return [
                providerNodeId,
                { ...authority, configurationDigest: updated.materialized },
              ] as const;
            }),
          ))
    : undefined;
  const result: ApplicationGraph = {
    ...materialized,
    nodes: materialized.nodes.map((node) => {
      const declarations = roleDeclarations.get(node.id);
      if (node.kind === 'authorityManifest' && declarations !== undefined) {
        return { ...node, profileRoleBootstrapDeclarations: declarations };
      }
      if (node.kind !== 'provider') return node;
      const profile = retainedProfiles.get(node.id);
      const rawAssemblyBinding = node.config?.assemblyBinding;
      const assemblyBindingRecord = rawAssemblyBinding
        && typeof rawAssemblyBinding === 'object'
        && !Array.isArray(rawAssemblyBinding)
        ? rawAssemblyBinding as Readonly<Record<string, unknown>>
        : undefined;
      const implId = typeof assemblyBindingRecord?.implementationId === 'string'
        ? assemblyBindingRecord.implementationId
        : undefined;
      const existingDigest = typeof assemblyBindingRecord?.configurationDigest === 'string'
        ? assemblyBindingRecord.configurationDigest
        : undefined;
      const updatedDigest = implId ? materializedImplementationDigests.get(implId) : undefined;
      const nextAssemblyBinding = updatedDigest && existingDigest === updatedDigest.original
        ? { ...assemblyBindingRecord, configurationDigest: updatedDigest.materialized }
        : undefined;
      if (profile === undefined && nextAssemblyBinding === undefined) return node;
      return {
        ...node,
        config: {
          ...node.config,
          ...(profile !== undefined ? { profile: profile as never } : {}),
          ...(nextAssemblyBinding !== undefined ? { assemblyBinding: nextAssemblyBinding as never } : {}),
        },
      };
    }),
  };
  if (grant) {
    if (grant.roleBootstrapConfiguration && currentGrant(graph) !== grant) {
      throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
    }
    authorityGrantByGraph.set(result, {
      state: grant.state,
      generation: grant.generation,
      graphIsCurrent: captureApplicationProfileGraphComparison(result),
      ...(grant.selectedProfile === undefined ? {} : { selectedProfile: grant.selectedProfile }),
      ...(grant.selectedProfileKind === undefined ? {} : { selectedProfileKind: grant.selectedProfileKind }),
      executionProviders,
      ...(materializedAssemblyProviders === undefined ? {} : { assemblyProviders: materializedAssemblyProviders }),
      ...(materializedPlan === undefined ? {} : { selectedImplementationPlan: materializedPlan }),
      ...(grant.publicInvocationConfiguration === undefined ? {} : { publicInvocationConfiguration: grant.publicInvocationConfiguration }),
      ...(grant.roleBootstrapConfiguration === undefined ? {} : { roleBootstrapConfiguration: grant.roleBootstrapConfiguration }),
    });
  }
  return result;
}
