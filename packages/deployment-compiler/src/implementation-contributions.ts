// typecast-file-boundary: Canonical JSON snapshots preserve the typed resolved
// plan and contribution records before passing them across provider callbacks.
import { type ApplicationLocalPrivateCredentials, isIssuedApplicationLocalPrivateCredentials } from './local-private-credentials.js';

export { applicationLocalHatchetSchedulerDependency } from './local-hatchet-scheduler.js';
export {
  type ApplicationLocalPrivateCredentials, type ApplicationLocalProtectedCredentialReference, snapshotApplicationLocalProtectedCredentialReference,
  isIssuedApplicationLocalPrivateCredentials, issueApplicationLocalPrivateCredentials, validateApplicationLocalPrivateCredentials,
} from './local-private-credentials.js';

import { applicationLocalPrivateConfigurationSlots } from './local-private-configuration.js';

export { type ApplicationLocalPrivateConfiguration, applicationLocalPrivateConfigurationSlots, assertApplicationLocalPrivateConfigurationCoverage, resolveApplicationLocalPrivateConfiguration, validateApplicationLocalPrivateConfiguration } from './local-private-configuration.js';

import { applicationExternalIdentityCallbackRuntime } from './external-identity-callback-runtime.js';

export type { ApplicationLocalHatchetAllocation, ApplicationLocalHatchetImages } from '@archimancy/deployment-contract';
export { applicationExternalIdentityCallbackRuntime } from './external-identity-callback-runtime.js';
export { applicationLocalHatchetAllocationFromContribution, applicationLocalHatchetContributor, assertApplicationLocalHatchetContribution } from './local-hatchet-contribution.js';

import type {
  ApplicationGraph,
  ApplicationImplementationDependencyPlan,
  ApplicationImplementationPlan,
  ApplicationImplementationPlanNode,
  ApplicationProviderConstructorReference,
} from '@archimancy/core';
import { canonicalJsonV1String, isApplicationConfigurationBinding } from '@archimancy/core';
import { applicationPrivatePostgresConnectionIdentity, assertApplicationConfigurationSetting, isApplicationConfigurationSecretRefusal } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import type { ApplicationImplementationRuntimeConnection } from './implementation-runtime-connections.js';
import type { ApplicationDeploymentContribution } from './types.js';
import { applicationWorkloadProviderNodeIds } from './workload-provider-references.js';

export { type ApplicationLocalObjectStorageAllocation } from '@archimancy/deployment-contract';
export {
  type ApplicationLocalJetStreamAllocation, applicationLocalJetStreamContributor, applicationLocalJetStreamResourcePlan, applicationLocalManagedHostContributor} from './local-jetstream-contribution.js';
export { applicationLocalObjectStorageContributor } from './local-object-storage-contribution.js';
export { type ApplicationLocalOryAllocation, type ApplicationLocalOryService, applicationLocalOryContributor,
  applicationLocalOryAllocationFromContribution, applicationLocalOryEndpoints, applicationLocalOryProvisioned,
  applicationLocalOryResourceIds, applicationLocalOryPhysicalClaims, snapshotApplicationLocalOryAllocation,
  localOryContributorId, localOryHydraImage, localOryKratosImage } from './local-ory-contribution.js';
export { applicationLocalRivetEngineContributor, applicationLocalRivetEngineResourcePlan } from './local-rivet-engine-contribution.js';
export {
  type ApplicationKubernetesJobRuntimeAllocation,
  type KubernetesJobRuntimeRbacRule,
  applicationKubernetesJobRuntimeContributor,
  applicationKubernetesJobRuntimeEnvironment,
  applicationKubernetesJobRuntimeRbacRules,
  applicationKubernetesJobRuntimeResourcePlan,
  kubernetesJobRuntimeContributorId,
  kubernetesJobRuntimeRbacVerbs,
} from './kubernetes-job-runtime-contribution.js';

/** @internal A supplied, reviewed contributor; never loaded from a plan string. */
export interface ApplicationImplementationPhysicalContributor {
  readonly id: string;
  readonly providers: readonly ApplicationProviderConstructorReference[];
  contribute(
    implementation: ApplicationImplementationPlanNode,
    dependencies: readonly {
      readonly edge: ApplicationImplementationDependencyPlan;
      readonly implementation: ApplicationImplementationPlanNode;
      readonly contribution: ApplicationDeploymentContribution;
    }[],
  ): ApplicationDeploymentContribution;
}

/** @internal Physical planning result, retaining every private dependency edge. */
export interface ApplicationImplementationPhysicalContribution {
  readonly implementation: ApplicationImplementationPlanNode;
  readonly contribution: ApplicationDeploymentContribution;
}

/** @internal Required coordinator work, not a callable provider method or grant. */
export interface ApplicationImplementationExecutionRequirement {
  /** Stable slot only; fulfillment must also match the transition and artifact digest. */
  readonly id: string;
  readonly implementationId: string;
  readonly phase: 'apply' | 'readiness';
  readonly contract: string;
  readonly contributionDigest: string;
  readonly coveredNodes: readonly string[];
  readonly prerequisites: readonly string[];
}

/** @internal Versioned completeness artifact for canonical coordinator admission. */
export interface ApplicationImplementationExecutionRequirements {
  readonly schemaVersion: 'archimancy.implementationExecutionRequirements/v1alpha1';
  readonly application: string;
  readonly implementationPlanDigest: string;
  readonly contributions: readonly ApplicationImplementationPhysicalContribution[];
  readonly dependencies: readonly ApplicationImplementationDependencyPlan[];
  readonly requirements: readonly ApplicationImplementationExecutionRequirement[];
}

export {
  type ApplicationSelectedImplementationExecution,
  applicationImplementationPlanHasCompleteBindingClosure,
  isIssuedSelectedApplicationImplementationExecution,
  issueSelectedApplicationImplementationExecution,
} from './selected-implementation-execution.js';

// A digest is a content identity, not proof that this process compiled the
// requirements. Keep issuance private: an exported effect boundary must not
// accept caller-forged JSON with a caller-recomputed digest as an authority.
const issuedRequirements = new WeakMap<ApplicationImplementationExecutionRequirements, string>();

/** @internal Accept only the exact immutable artifact issued by this compiler instance. */
export function isIssuedApplicationImplementationExecutionRequirements(
  artifact: ApplicationImplementationExecutionRequirements, digest: string,
): boolean {
  return issuedRequirements.get(artifact) === digest;
}

/**
 * @internal Bind complete apply/readiness coverage to one resolved plan and its
 * physical contributions. Method resolution must fulfill these requirements;
 * successful apply receipts alone never establish readiness or commit authority.
 * External and runtime-only implementations still require readiness evidence.
 */
export function compileApplicationImplementationExecutionRequirements(
  resolved: ApplicationImplementationPlan,
  supplied: readonly ApplicationImplementationPhysicalContributor[],
): { readonly artifact: ApplicationImplementationExecutionRequirements; readonly digest: string } {
  // Provider planning callbacks must not replace the source plan used to derive
  // completeness, dependency operations or the artifact identity.
  const plan = snapshot(resolved);
  for (const implementation of plan.implementations) {
    if (typeof implementation.readiness !== 'string' || !implementation.readiness.trim()) {
      throw new Error(`IMPLEMENTATION_READINESS_CONTRACT_MISSING: ${implementation.id}`);
    }
  }
  const contributions = compileApplicationImplementationContributions(plan, supplied);
  const requirementId = (implementationId: string, phase: 'apply' | 'readiness') =>
    `execution:${digestApplicationDeploymentValue({ implementationId, phase })}`;
  const requirements: ApplicationImplementationExecutionRequirement[] = [];
  for (const { implementation, contribution } of contributions) {
    const dependencies = [...new Set(plan.dependencies.filter(edge => edge.consumer === implementation.id)
      .map(edge => requirementId(edge.dependency, 'readiness')))].sort();
    const coveredNodes = contribution.nodes.filter(node => node.lifecycle.ownership !== 'external')
      .map(node => node.id).sort();
    const contributionDigest = digestApplicationDeploymentValue(contribution);
    const needsApply = coveredNodes.length > 0 || contribution.compositionFragments.length > 0;
    if (needsApply) {
      if (!implementation.deploymentContributor) throw new Error(`IMPLEMENTATION_APPLY_CONTRACT_MISSING: ${implementation.id}`);
      requirements.push({
        id: requirementId(implementation.id, 'apply'), implementationId: implementation.id,
        phase: 'apply', contract: implementation.deploymentContributor, contributionDigest,
        coveredNodes, prerequisites: dependencies,
      });
    }
    requirements.push({
      id: requirementId(implementation.id, 'readiness'), implementationId: implementation.id,
      phase: 'readiness', contract: implementation.readiness, contributionDigest,
      coveredNodes: [], prerequisites: [...dependencies,
        ...(needsApply ? [requirementId(implementation.id, 'apply')] : [])].sort(),
    });
  }
  const artifact = snapshot<ApplicationImplementationExecutionRequirements>({
    schemaVersion: 'archimancy.implementationExecutionRequirements/v1alpha1',
    application: plan.application,
    implementationPlanDigest: digestApplicationDeploymentValue(plan),
    contributions,
    // Preserve private dependency operations for admission; topology is not an
    // authorization grant or proof of cross-provider network access.
    dependencies: plan.dependencies,
    requirements,
  });
  const digest = digestApplicationDeploymentValue(artifact);
  issuedRequirements.set(artifact, digest);
  return Object.freeze({ artifact, digest });
}

/**
 * @internal Structural in-process (runtime-only) implementation: the selected
 * workload constructs it from the authored module under the issued profile and
 * no infrastructure, inline typed configuration source, callable runtime
 * binding other than literal local environment (Secret, volume, permission or
 * unresolved projection) or private provider is involved. Provider-private
 * typed configuration and credentials are allowed but granted nothing here:
 * each caller must hold the issued Local configuration/credential proof. The boolean predicate
 * requires no dependency; the dependency-returning helper additionally accepts
 * private databases only with exact caller-selected slots. Literal callable
 * environment is projected into the consuming workload by its lowering.
 * Declared private credentials need the caller's issued Local credential proof.
 * It contributes no physical resource; its readiness requirement is gated by the
 * consuming workload's construction/readiness. Anything else needs its owning
 * contributor or a typed external connection and stays refused by callers.
 */
export function isApplicationInProcessImplementation(
  implementation: ApplicationImplementationPlanNode,
  dependencies: readonly ApplicationImplementationDependencyPlan[],
): boolean {
  return applicationInProcessImplementationDependencies(implementation, dependencies)?.length === 0;
}

/**
 * @internal The same structural in-process class, but returning the member's
 * own implementation dependency edges instead of requiring none. `undefined`
 * means the member is not in-process at all. A non-empty result grants nothing:
 * each caller must prove every edge and private database slot against its own
 * selected authority (for example an admitted native database implementation
 * and a selected runtime
 * connection to that exact implementation in the consuming workload).
 */
export function applicationInProcessImplementationDependencies(
  implementation: ApplicationImplementationPlanNode,
  dependencies: readonly ApplicationImplementationDependencyPlan[],
  privatePostgresConnections: readonly ApplicationImplementationRuntimeConnection[] = [],
): readonly ApplicationImplementationDependencyPlan[] | undefined {
  const runtime = implementation.privateRuntime;
  // These records grant no connection authority. Each caller supplies only its
  // own selected/admitted connection set; every alias must resolve consistently
  // with the exact private consumer, provider and environment identity.
  const postgres = runtime?.postgres ?? [];
  const privatePostgresResolved = new Set(postgres.map(slot => slot.alias)).size === postgres.length
    && postgres.every(slot => {
      if (!slot.alias || !slot.databaseProviderNodeId) return false;
      const identity = applicationPrivatePostgresConnectionIdentity(implementation.id, slot.alias);
      const matches = privatePostgresConnections.filter(connection => connection.consumerNodeId === identity.consumerNodeId);
      return matches.length > 0 && matches[0]?.consumerKind === 'provider'
        && matches.every(connection => canonicalJsonV1String(connection) === canonicalJsonV1String(matches[0]))
        && matches[0].providerNodeId === slot.databaseProviderNodeId
        && matches[0].connectionEnvName === identity.environmentName;
    });
  const inProcess = implementation.lifecycle === 'application'
    && !implementation.deploymentContributor
    && !implementation.deploymentFamily
    && typeof implementation.readiness === 'string' && Boolean(implementation.readiness.trim())
    // Configuration sources are in-process only when each one is a slot the member's own private runtime
    // declares; any other (inline) typed source needs its owning contributor.
    && (implementation.configurationSources ?? []).every(source => source.kind === 'config'
      && runtime?.configuration?.some(slot => slot.reference === source.reference) === true)
    && !containsConfigurationBinding(implementation.configuration)
    // A callable runtime binding declares the environment, Secret references,
    // volumes or permissions its managed-worker operations read. Only a binding
    // whose selected local branch is literal non-secret environment can be
    // projected into the consuming workload (see
    // `applicationCallableRuntimeEnvironment`); anything else is refused here
    // rather than started without its declared runtime projection.
    && (implementation.callableRuntime === undefined
      || applicationCallableRuntimeEnvironment(implementation)?.supported === true)
    // Declared credentials are allowed: each caller must hold an issued Local
    // credential proof for the member (applicationLocalPrivateRuntimeRefusals).
    // Declared typed configuration is likewise allowed: it is non-secret scalar
    // configuration, validated and resolved by the caller's issued Local
    // configuration proof (applicationLocalPrivateRuntimeRefusals, workload lowering).
    && (!runtime || (privatePostgresResolved && (runtime.providers?.length ?? 0) === 0));
  return inProcess ? dependencies.filter(edge => edge.consumer === implementation.id) : undefined;
}

/** @internal One declared workload environment slot of an external runtime-only member. */
export interface ApplicationExternalRuntimeEnvironmentSlot {
  readonly name: string;
  /** A literal non-secret value, or a typed environment configuration reference resolved by the issuing host. */
  readonly source: { readonly kind: 'literal'; readonly value: string }
    | { readonly kind: 'config'; readonly reference: string; readonly valueType: 'string' | 'url'; readonly default?: string };
}

/**
 * @internal The non-secret workload environment an external runtime-only
 * implementation (`lifecycle: 'external'`, no contributor or deployment
 * family) declares under `configuration.runtimeEnvironment`, for example the
 * issuer/public/admin endpoints of an existing identity service. `undefined`
 * means the member is not external runtime-only or declares no environment.
 * Only literals and typed `config` environment references are accepted:
 * a Secret reference is refused here rather than resolved, because no local
 * Secret projection exists for this class yet. Nothing is resolved here.
 */
export function applicationExternalRuntimeEnvironment(
  implementation: ApplicationImplementationPlanNode,
): readonly ApplicationExternalRuntimeEnvironmentSlot[] | undefined {
  const configuration = implementation.configuration;
  const declared: unknown = configuration && typeof configuration === 'object' && !Array.isArray(configuration)
    ? Reflect.get(configuration, 'runtimeEnvironment') : undefined;
  if (declared === undefined || implementation.lifecycle !== 'external' || implementation.deploymentContributor
    || implementation.deploymentFamily) return undefined;
  const invalid = (detail: string): never => {
    throw new Error(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${implementation.id} ${detail}`);
  };
  if (!declared || typeof declared !== 'object' || Array.isArray(declared) || !Object.keys(declared).length) return invalid('declaration');
  // Only this declaration is projected; a callable runtime binding's own
  // environment/Secret/volume/permission projection would be silently dropped
  // unless its local branch declares only env entries identically covered here.
  if (
    implementation.callableRuntime !== undefined
    && !callableRuntimeCoveredByExternalEnvironment(implementation.callableRuntime, declared)
  ) {
    invalid('callableRuntime');
  }
  return Object.entries(declared ?? {}).sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]): ApplicationExternalRuntimeEnvironmentSlot => {
      if (!/^[A-Z_][A-Z0-9_]*$/u.test(name) || processControlEnvironmentName.test(name)) invalid(name);
      if (typeof value === 'string') {
        if (!value || /[\0\r\n]/u.test(value)) invalid(name);
        // Configuration is printed and never redacted: a secret, by name or by value, is refused.
        assertApplicationConfigurationSetting(implementation.id, name, value);
        return { name, source: { kind: 'literal', value } };
      }
      if (!isApplicationConfigurationBinding(value) || value.kind !== 'config' || value.source !== 'environment'
        || (value.valueType !== 'string' && value.valueType !== 'url')
        || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value.reference)
        || (value.default !== undefined && typeof value.default !== 'string')) return invalid(name);
      // The source's own name and its default are checked here; the issuer checks the resolved value.
      assertApplicationConfigurationSetting(implementation.id, name, typeof value.default === 'string' ? value.default : undefined, value.valueType);
      assertApplicationConfigurationSetting(implementation.id, value.reference);
      return { name, source: { kind: 'config', reference: value.reference, valueType: value.valueType,
        ...(typeof value.default === 'string' ? { default: value.default } : {}) } };
    });
}

/** @internal The projectable local environment of a callable runtime binding, or why it is refused. */
export type ApplicationCallableRuntimeEnvironment =
  | { readonly supported: true; readonly environment: readonly { readonly name: string; readonly value: string }[] }
  | { readonly supported: false; readonly detail: string };

/**
 * @internal The non-secret environment a selected implementation's callable
 * runtime binding declares for its local consuming workload. `undefined` means
 * no binding. The `local` branch of a target selection is followed; a profile
 * selection (an installation-spec selector the local host does not have) is
 * refused. The selected runtime contract may contain only `env`, and every
 * value must be a literal: `secretEnv`, `secretRefs`, `volumeMounts`,
 * `permissions`, `readiness` and any other field are refused, as is a
 * `${...}` installation reference, which no local source resolves. Names follow
 * the external runtime environment rules (no PATH/NODE_/BUN_/LD_/DYLD_).
 * Nothing is resolved from the ambient environment; the workload lowering
 * projects exactly these values and refuses a slot conflict.
 */
export function applicationCallableRuntimeEnvironment(
  implementation: ApplicationImplementationPlanNode,
): ApplicationCallableRuntimeEnvironment | undefined {
  if (implementation.callableRuntime === undefined) return undefined;
  const refuse = (detail: string): ApplicationCallableRuntimeEnvironment => ({ supported: false, detail });
  let selected: unknown = implementation.callableRuntime;
  while (isRecord(selected) && selected.kind === 'targetSelection') {
    const targets = selected.targets;
    if (!isRecord(targets) || !isRecord(targets.local)) return refuse('targetSelection.local');
    selected = targets.local;
  }
  if (!isRecord(selected)) return refuse('kind');
  if (selected.kind === 'profileSelection') return refuse('profileSelection');
  const runtime = selected.runtime;
  if (selected.kind !== 'runtime' || !isRecord(runtime)) return refuse('kind');
  const unsupported = Object.keys(runtime).filter(key => key !== 'env').sort();
  if (unsupported.length) return refuse(unsupported.join(','));
  const env = runtime.env ?? {};
  if (!isRecord(env)) return refuse('env');
  const environment: { name: string; value: string }[] = [];
  for (const [name, value] of Object.entries(env).sort(([left], [right]) => left.localeCompare(right))) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(name) || processControlEnvironmentName.test(name)
      || typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) return refuse(`env.${name}`);
    if (/^\$\{[\s\S]+\}$/u.test(value)) return refuse(`env.${name}:unresolved`);
    // Configuration is printed and never redacted: a secret, by name or by value, belongs in secretEnv. The
    // provider's binding generated this value, so only a credential shape refuses it, never a generated look.
    assertApplicationConfigurationSetting(implementation.id, name, value, undefined, 'provider-bound');
    environment.push({ name, value });
  }
  return { supported: true, environment };
}

function callableRuntimeCoveredByExternalEnvironment(
  callableRuntime: unknown,
  declared: object,
): boolean {
  let selected: unknown = callableRuntime;
  while (isRecord(selected) && selected.kind === 'targetSelection') {
    const targets = selected.targets;
    if (!isRecord(targets) || !isRecord(targets.local)) return false;
    selected = targets.local;
  }
  if (!isRecord(selected) || selected.kind !== 'runtime' || !isRecord(selected.runtime)) {
    return false;
  }
  if (Object.keys(selected.runtime).some((key) => key !== 'env')) return false;
  const env = selected.runtime.env ?? {};
  if (!isRecord(env)) return false;
  for (const [name, value] of Object.entries(env)) {
    if (!Object.hasOwn(declared, name)) return false;
    const declaredValue = Reflect.get(declared, name);
    try {
      if (canonicalJsonV1String(declaredValue) !== canonicalJsonV1String(value)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Names that steer the launched process's interpreter, loader or executable
// lookup rather than configuring the provider; never projectable from a member.
const processControlEnvironmentName = /^(?:PATH|NODE_.*|BUN_.*|LD_.*|DYLD_.*)$/u;

function containsConfigurationBinding(value: unknown): boolean {
  if (isApplicationConfigurationBinding(value)) return true;
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).some(containsConfigurationBinding);
}

/** @internal One selected implementation outside the reached set of a graph. */
export interface ApplicationUnreachedImplementation {
  readonly id: string;
  /** `package#export@version`, never configuration. */
  readonly provider: string;
  readonly lifecycle: ApplicationImplementationPlanNode['lifecycle'];
}

/** @internal Result of conditional (reachability-based) implementation selection. */
export interface ApplicationImplementationPruning {
  /** The plan without the pruned members; unreached members that are refused stay in it. */
  readonly plan: ApplicationImplementationPlan;
  /** Unreached members dropped from `plan`. Always reported by the caller, never silent. */
  readonly pruned: readonly ApplicationUnreachedImplementation[];
  /** Unreached members that own infrastructure or retained/shared state; they are not dropped and the caller must refuse. */
  readonly refused: readonly ApplicationUnreachedImplementation[];
}

/**
 * @internal Conditional selection. A profile may bind a whole provider set while
 * an application injects only some of it. A selected member is reached when a
 * non-provider graph node declares it (the same declared references workload
 * lowering uses), a graph edge or provider requirement touches it, it is a host
 * or identity provider (every generated entrypoint authenticates), or it is an
 * implementation dependency of a reached or `admitted` member. Members already
 * `admitted` by the caller are kept. Every other member is unreached: it is
 * dropped from the returned plan, along with its bindings and dependency edges,
 * and listed in `pruned`. This is an over-approximation of what a workload
 * injects, so a member that lowering would reference is never dropped; one
 * that lowering still references but cannot lower is refused there by name.
 * An unreached member that would own infrastructure (application lifecycle
 * with a deployment contributor or family) or declares retained or shared
 * lifecycle is never dropped: it stays in the plan and is returned in
 * `refused`, because removing it from a later apply could orphan its resources
 * or state. If reachability
 * cannot be derived from the graph, nothing is pruned.
 */
export function pruneUnreachedApplicationImplementations(
  graph: ApplicationGraph,
  plan: ApplicationImplementationPlan,
  admitted: ReadonlySet<string>,
): ApplicationImplementationPruning {
  const none = (): ApplicationImplementationPruning => ({ plan, pruned: [], refused: [] });
  const providerNodes = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'provider') continue;
    const binding = isRecord(node.config) ? node.config.assemblyBinding : undefined;
    const implementationId = isRecord(binding) ? binding.implementationId : undefined;
    const bindingId = isRecord(binding) ? binding.bindingId : undefined;
    const resolved = typeof implementationId === 'string' ? implementationId
      : plan.bindings.find(candidate => candidate.id === bindingId)?.implementation;
    if (resolved) providerNodes.set(node.id, resolved);
  }
  if (providerNodes.size === 0) return none();
  const graphDependencies = new Map<string, Set<string>>();
  const reachedNodes = new Set<string>();
  const reach = (nodeId: string | undefined): void => { if (nodeId && providerNodes.has(nodeId)) reachedNodes.add(nodeId); };
  try {
    for (const node of graph.nodes) {
      if (node.kind === 'provider') {
        if (node.interface === 'ApplicationHost' || node.interface === 'IdentityProvider') reach(node.id);
        continue;
      }
      for (const providerId of applicationWorkloadProviderNodeIds(node, graph)) reach(providerId);
    }
  } catch {
    return none();
  }
  const isProvider = (nodeId: string) => providerNodes.has(nodeId);
  for (const edge of graph.edges) {
    if (isProvider(edge.from.nodeId) && isProvider(edge.to.nodeId)) {
      // Known dependency directions preserve their supplier/consumer meaning.
      // Other selected relationships conservatively retain connected members
      // only when their component is reached from an existing seed.
      const consumer = providerNodes.get(edge.relationship === 'provides' ? edge.to.nodeId : edge.from.nodeId);
      const dependency = providerNodes.get(edge.relationship === 'provides' ? edge.from.nodeId : edge.to.nodeId);
      if (consumer && dependency) {
        const dependencies = graphDependencies.get(consumer) ?? new Set<string>();
        dependencies.add(dependency); graphDependencies.set(consumer, dependencies);
        if (edge.relationship !== 'provides' && edge.relationship !== 'dependsOn') {
          const reverse = graphDependencies.get(dependency) ?? new Set<string>();
          reverse.add(consumer); graphDependencies.set(dependency, reverse);
        }
      }
      continue;
    }
    reach(edge.from.nodeId); reach(edge.to.nodeId);
  }
  for (const requirement of graph.providerRequirements) reach(requirement.provider?.nodeId);

  const reached = new Set<string>([...admitted, ...[...reachedNodes].flatMap(id => providerNodes.get(id) ?? [])]);
  const queue = [...reached];
  while (queue.length) {
    const consumer = queue.shift();
    for (const dependency of consumer ? graphDependencies.get(consumer) ?? [] : []) {
      if (reached.has(dependency)) continue;
      reached.add(dependency); queue.push(dependency);
    }
    for (const edge of plan.dependencies) {
      if (edge.consumer !== consumer || reached.has(edge.dependency)) continue;
      reached.add(edge.dependency);
      queue.push(edge.dependency);
    }
  }
  const unreached = plan.implementations.filter(implementation => !reached.has(implementation.id));
  if (!unreached.length) return none();
  const describe = (implementation: ApplicationImplementationPlanNode): ApplicationUnreachedImplementation => {
    const { provider } = implementation.identity;
    return { id: implementation.id, provider: `${provider.package}#${provider.export}@${provider.version}`,
      lifecycle: implementation.lifecycle };
  };
  const ownsState = (implementation: ApplicationImplementationPlanNode): boolean =>
    implementation.lifecycle === 'retained' || implementation.lifecycle === 'shared'
    || (implementation.lifecycle === 'application'
      && Boolean(implementation.deploymentContributor || implementation.deploymentFamily));
  const refused = unreached.filter(ownsState);
  const droppable = unreached.filter(implementation => !refused.includes(implementation));
  if (!droppable.length) return { plan, pruned: [], refused: refused.map(describe) };
  const dropped = new Set(droppable.map(implementation => implementation.id));
  return {
    plan: {
      ...plan,
      bindings: plan.bindings.filter(binding => !dropped.has(binding.implementation)),
      implementations: plan.implementations.filter(implementation => !dropped.has(implementation.id)),
      dependencies: plan.dependencies.filter(edge => !dropped.has(edge.consumer) && !dropped.has(edge.dependency)),
    },
    pruned: droppable.map(describe),
    refused: refused.map(describe),
  };
}

/**
 * @internal Lower an already resolved implementation DAG. This does not resolve
 * profiles again, load installed providers, evaluate Secrets or perform effects.
 * All contributor identities and dependency topology are checked before invoking
 * any supplied contributor. Runtime-only/external implementations remain explicit
 * records and do not acquire an implicit infrastructure contributor.
 */
export function compileApplicationImplementationContributions(
  resolved: ApplicationImplementationPlan,
  supplied: readonly ApplicationImplementationPhysicalContributor[],
): readonly ApplicationImplementationPhysicalContribution[] {
  const plan = snapshot(resolved);
  if (plan.schemaVersion !== 'archimancy.implementationPlan/v1alpha1') {
    throw new Error('IMPLEMENTATION_CONTRIBUTION_PLAN_UNSUPPORTED');
  }
  const implementations = new Map<string, ApplicationImplementationPlanNode>();
  for (const implementation of plan.implementations) {
    if (implementations.has(implementation.id)
      || implementation.id !== implementation.identity.canonical.id) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTION_IDENTITY_INVALID: ${implementation.id}`);
    }
    implementations.set(implementation.id, implementation);
  }
  for (const binding of plan.bindings) {
    if (!implementations.has(binding.implementation)) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTION_BINDING_MISSING: ${binding.id}`);
    }
  }
  const registry = new Map<string, ApplicationImplementationPhysicalContributor>();
  for (const contributor of supplied) {
    if (!contributor.id.trim() || registry.has(contributor.id)) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTOR_DUPLICATE: ${contributor.id}`);
    }
    registry.set(contributor.id, Object.freeze({
      id: contributor.id, providers: snapshot(contributor.providers), contribute: contributor.contribute,
    }));
  }
  for (const implementation of implementations.values()) {
    if (!implementation.deploymentContributor) continue;
    const contributor = registry.get(implementation.deploymentContributor);
    const provider = implementation.identity.provider;
    if (!contributor || !contributor.providers.some(candidate =>
      candidate.package === provider.package
      && candidate.export === provider.export
      && candidate.version === provider.version)) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTOR_UNQUALIFIED: ${implementation.id}`);
    }
  }
  const dependencies = new Map<string, ApplicationImplementationDependencyPlan[]>();
  const edgeIds = new Set<string>();
  for (const edge of plan.dependencies) {
    if (edgeIds.has(edge.id) || !implementations.has(edge.consumer) || !implementations.has(edge.dependency)) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTION_DEPENDENCY_INVALID: ${edge.id}`);
    }
    edgeIds.add(edge.id);
    const entries = dependencies.get(edge.consumer) ?? [];
    entries.push(edge);
    dependencies.set(edge.consumer, entries);
  }
  // Kahn traversal avoids recursion limits on generated private dependency DAGs.
  const remaining = new Set(implementations.keys());
  const ordered: ApplicationImplementationPlanNode[] = [];
  while (remaining.size) {
    const ready = [...remaining].filter(id =>
      (dependencies.get(id) ?? []).every(edge => !remaining.has(edge.dependency))).sort();
    if (!ready.length) throw new Error(`IMPLEMENTATION_CONTRIBUTION_CYCLE: ${[...remaining].sort().join(', ')}`);
    for (const id of ready) {
      const implementation = implementations.get(id);
      if (!implementation) throw new Error('IMPLEMENTATION_CONTRIBUTION_IDENTITY_INVALID');
      ordered.push(implementation);
      remaining.delete(id);
    }
  }
  const completed = new Map<string, ApplicationImplementationPhysicalContribution>();
  const declarationOwners = new Map<string, string>();
  const declaredNodes = new Map<string, ApplicationDeploymentContribution['nodes'][number]>();
  const physicalOwners = new Map<string, string>();
  for (const implementation of ordered) {
    const contributor = implementation.deploymentContributor
      ? registry.get(implementation.deploymentContributor)
      : undefined;
    const inputs = (dependencies.get(implementation.id) ?? [])
      .sort((left, right) => left.slot.localeCompare(right.slot) || left.id.localeCompare(right.id))
      .map(edge => {
        const dependency = completed.get(edge.dependency);
        if (!dependency) throw new Error('IMPLEMENTATION_CONTRIBUTION_DEPENDENCY_INVALID');
        return Object.freeze({ edge, ...dependency });
      });
    const contribution = snapshot(contributor
      ? contributor.contribute(implementation, Object.freeze(inputs))
      : { nodes: [], edges: [], compositionFragments: [] });
    if (implementation.lifecycle === 'external'
      && (contribution.compositionFragments.length
        || contribution.nodes.some(node => node.lifecycle.ownership !== 'external'))) {
      throw new Error(`IMPLEMENTATION_CONTRIBUTION_EXTERNAL_OWNERSHIP: ${implementation.id}`);
    }
    for (const node of contribution.nodes) {
      const owner = declarationOwners.get(node.id);
      if (owner) throw new Error(`IMPLEMENTATION_CONTRIBUTION_RESOURCE_COLLISION: ${node.id}`);
      declarationOwners.set(node.id, implementation.id);
      declaredNodes.set(node.id, node);
    }
    for (const node of contribution.nodes) {
      for (const input of Object.values(node.inputs)) {
        if (input.kind !== 'output') continue;
        const source = declaredNodes.get(input.nodeId);
        const output = source?.outputs.find(candidate => candidate.name === input.output);
        if (!output || output.sensitivity !== input.sensitivity || output.persistence !== input.persistence
          || !contribution.edges.some(edge => edge.from === input.nodeId && edge.to === node.id
            && edge.relationship === 'requiresOutput' && edge.output === input.output)) {
          throw new Error(`IMPLEMENTATION_CONTRIBUTION_OUTPUT_BINDING_INVALID: ${node.id}`);
        }
      }
    }
    for (const edge of contribution.edges) {
      const source = declaredNodes.get(edge.from);
      const target = declaredNodes.get(edge.to);
      if (!source || !target || (edge.relationship === 'requiresOutput'
        && (!edge.output || !source.outputs.some(output => output.name === edge.output)
          || !Object.values(target.inputs).some(input => input.kind === 'output'
            && input.nodeId === edge.from && input.output === edge.output)))) {
        throw new Error(`IMPLEMENTATION_CONTRIBUTION_EDGE_INVALID: ${edge.from} -> ${edge.to}`);
      }
    }
    const claimed = new Set<string>();
    for (const claim of contribution.physicalClaims ?? []) {
      const node = contribution.nodes.find(candidate => candidate.id === claim.nodeId);
      if (!node || node.lifecycle.ownership === 'external'
        || node.scope.connectionDigest !== claim.connectionDigest
        || !claim.resourceType.trim() || !claim.identity.trim()) {
        throw new Error(`IMPLEMENTATION_CONTRIBUTION_CLAIM_INVALID: ${claim.nodeId}`);
      }
      const key = canonicalJsonV1String([claim.connectionDigest, claim.resourceType, claim.identity]);
      if (physicalOwners.has(key)) {
        throw new Error(`IMPLEMENTATION_CONTRIBUTION_PHYSICAL_COLLISION: ${claim.nodeId}`);
      }
      physicalOwners.set(key, implementation.id);
      claimed.add(claim.nodeId);
    }
    for (const node of contribution.nodes) {
      if (node.lifecycle.ownership !== 'external' && !claimed.has(node.id)) {
        throw new Error(`IMPLEMENTATION_CONTRIBUTION_CLAIM_MISSING: ${node.id}`);
      }
    }
    completed.set(implementation.id, Object.freeze({ implementation, contribution }));
  }
  return Object.freeze([...completed.values()]);
}

function snapshot<T>(value: T): T {
  const copy = JSON.parse(canonicalJsonV1String(value)) as T;
  return freeze(copy);
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) freeze(entry);
    Object.freeze(value);
  }
  return value;
}


/** @internal Declared private projections that the native workload path cannot execute yet. */
export function applicationLocalPrivateRuntimeRefusals(plan: ApplicationImplementationPlan, privateCredentials: readonly ApplicationLocalPrivateCredentials[] = []): ReadonlyMap<string, readonly string[]> {
  const refused = new Map<string, string[]>();
  const add = (id: string, detail: string) => {
    const details = refused.get(id) ?? [];
    if (!details.includes(detail)) details.push(detail);
    refused.set(id, details);
  };
  for (const implementation of plan.implementations) {
    const runtime = implementation.privateRuntime;
    if (runtime?.credentials.length && implementation.lifecycle === 'application' && !implementation.deploymentContributor
      && !privateCredentials.some(proof => isIssuedApplicationLocalPrivateCredentials(proof)
        && proof.implementationId === implementation.id
        && proof.implementationPlanDigest === digestApplicationDeploymentValue(plan)
        && proof.runtimeDigest === digestApplicationDeploymentValue(runtime))) {
      add(implementation.id, 'privateRuntime=credential-source-missing');
    }
    if (!runtime || implementation.deploymentContributor) continue;
    // Typed non-secret configuration is validated by name for every member the
    // native workload constructs: external runtime-only and in-process application members.
    if (runtime.configuration?.length) {
      try { applicationLocalPrivateConfigurationSlots(runtime); }
      catch (cause) {
        // A secret declared as configuration is the author's error, not an unsupported projection.
        if (isApplicationConfigurationSecretRefusal(cause)) throw cause;
        add(implementation.id, 'privateRuntime=configuration-projection-unsupported ' + (cause instanceof Error ? cause.message : 'invalid-contract')); }
    }
    if (implementation.lifecycle !== 'external') continue;
    if (runtime.credentials.length && !privateCredentials.some(proof => isIssuedApplicationLocalPrivateCredentials(proof)
      && proof.implementationId === implementation.id
      && proof.implementationPlanDigest === digestApplicationDeploymentValue(plan)
      && proof.runtimeDigest === digestApplicationDeploymentValue(runtime))) {
      add(implementation.id, 'privateRuntime=credential-projection-unsupported');
    }
    if (implementation.callableRuntime !== undefined) add(implementation.id, 'privateRuntime=callable-runtime-projection-unsupported');
    for (const provider of runtime.providers ?? []) {
      const edge = plan.dependencies.find(edge => edge.consumer === implementation.id
        && edge.visibility === 'private' && edge.slot === provider.slot);
      const dependency = plan.implementations.find(candidate => candidate.id === edge?.dependency);
      if (!dependency) add(implementation.id, `privateRuntime=dependency-missing slot=${provider.slot}`);
      else if (!dependency.privateRuntime && !applicationExternalIdentityCallbackRuntime(dependency, plan)) {
        add(dependency.id, `privateRuntime=constructor-missing slot=${provider.slot}`);
      }
    }
  }
  return new Map([...refused].sort(([left], [right]) => left.localeCompare(right))
    .map(([id, details]) => [id, Object.freeze(details.sort())]));
}
