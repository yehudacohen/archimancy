import { applicationProviderCallbackRuntimeDigest } from './external-identity-callback-runtime.js';
import { type ApplicationGraph, type ApplicationImplementationPlan, type ApplicationProviderNode, canonicalJsonV1String } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { type ApplicationImplementationExecutionRequirements, isIssuedApplicationImplementationExecutionRequirements } from './implementation-contributions.js';
import { applicationProviderGraphConfigurationKey, resolveApplicationImplementationConfigurationBindings } from './implementation-plan-graph.js';

/** @internal A graph/profile-selected compiler result, not physical authority. */
export interface ApplicationSelectedImplementationExecution {
  readonly selectedPlan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly selectedBindingIds: readonly string[];
  readonly graphDigest: string;
}

const issued = new WeakMap<ApplicationSelectedImplementationExecution, string>();

/** @internal Every member is selected by a binding or its exact dependency closure. */
export function applicationImplementationPlanHasCompleteBindingClosure(plan: ApplicationImplementationPlan): boolean {
  const ids = new Set(plan.implementations.map(implementation => implementation.id));
  if (!plan.bindings.length || ids.size !== plan.implementations.length
    || new Set(plan.bindings.map(binding => binding.id)).size !== plan.bindings.length
    || new Set(plan.dependencies.map(edge => edge.id)).size !== plan.dependencies.length
    || plan.bindings.some(binding => !ids.has(binding.implementation))
    || plan.dependencies.some(edge => !ids.has(edge.consumer) || !ids.has(edge.dependency))) return false;
  for (const implementation of plan.implementations) {
    const edges = plan.dependencies.filter(edge => edge.consumer === implementation.id);
    if (new Set(edges.map(edge => edge.slot)).size !== edges.length) return false;
    const providers = implementation.privateRuntime?.providers ?? [];
    if (new Set(providers.map(provider => provider.slot)).size !== providers.length
      || providers.some(provider => {
        const edge = edges.find(edge => edge.slot === provider.slot);
        return edge?.visibility !== 'private'
          || canonicalJsonV1String([...edge.operations].sort()) !== canonicalJsonV1String([...provider.operations].sort());
      }) || (implementation.privateRuntime && edges.some(edge => edge.visibility === 'private'
        && edge.operations.length > 0 && !providers.some(provider => provider.slot === edge.slot)))) return false;
  }
  const reached = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (reached.has(id)) return true;
    visiting.add(id);
    for (const edge of plan.dependencies.filter(edge => edge.consumer === id)) {
      if (!visit(edge.dependency)) return false;
    }
    visiting.delete(id);
    reached.add(id);
    return true;
  };
  return plan.bindings.every(binding => visit(binding.implementation)) && reached.size === ids.size;
}

/**
 * @internal Complete graph-to-binding admission. The caller must supply the
 * application-owned selected graph and exact profile plan; the compiler-issued
 * requirements alone cannot prove a binding selected each implementation.
 * This issuer is not a public provider grant or a portable signature.
 */
export function issueSelectedApplicationImplementationExecution(input: {
  readonly graph: ApplicationGraph;
  readonly profile: string;
  readonly selectedPlan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  /** Explicit scalar sources for materialized graph validation; absent preserves source-plan equality. */
  readonly configuration?: Readonly<Record<string, string | undefined>>;
  readonly selected: readonly { readonly graphNodeId: string; readonly bindingId: string;
    readonly implementationId: string; readonly configurationDigest: string }[];
}): ApplicationSelectedImplementationExecution {
  const { graph, profile, selectedPlan: plan, requirements, requirementsDigest, selected } = input;
  const fail = (): never => { throw new Error('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID'); };
  if (!isIssuedApplicationImplementationExecutionRequirements(requirements, requirementsDigest)
    || graph.metadata.name !== plan.application || plan.profile.id !== profile
    || requirements.implementationPlanDigest !== digestApplicationDeploymentValue(plan)
    || !plan.bindings.length || !selected.length || selected.length !== plan.bindings.length
    || new Set(plan.bindings.map(binding => binding.id)).size !== plan.bindings.length
    || new Set(selected.map(entry => entry.bindingId)).size !== selected.length
    || new Set(selected.map(entry => entry.graphNodeId)).size !== selected.length
    || new Set(plan.implementations.map(entry => entry.id)).size !== plan.implementations.length
    || !applicationImplementationPlanHasCompleteBindingClosure(plan)) fail();
  const selectedNodeIds = new Set(selected.map(entry => entry.graphNodeId));
  const localPostgresOnly = plan.implementations.every(implementation =>
    implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'Database.postgres.local');
  const nodes = graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider'
    && (localPostgresOnly
      ? node.interface === 'TransactionalDatabase' && node.implementation === 'local-postgres'
      : selectedNodeIds.has(node.id)));
  if (nodes.length !== selected.length) fail();
  for (const entry of selected) {
    const binding = plan.bindings.find(candidate => candidate.id === entry.bindingId);
    const implementation = plan.implementations.find(candidate => candidate.id === entry.implementationId);
    const node = nodes.find(candidate => candidate.id === entry.graphNodeId);
    const configuration = node?.config;
    const authority = configuration && typeof configuration === 'object' && !Array.isArray(configuration)
      ? configuration.assemblyBinding : undefined;
    const providerInterface = binding?.capability.interface.split('@')[0];
    const key = providerInterface
      ? applicationProviderGraphConfigurationKey(providerInterface)
      : undefined;
    const materialized = object(configuration) && key ? configuration[key] : configuration;
    const localPostgres = implementation?.identity.provider.package === '@archimancy/archimancy'
      && implementation.identity.provider.export === 'Database.postgres.local';
    const expectedDependencies = plan.dependencies.filter(edge => edge.consumer === implementation?.id)
      .map(edge => ({ slot: edge.slot, edgeId: edge.id, implementationId: edge.dependency,
        interface: plan.implementations.find(candidate => candidate.id === edge.dependency)?.identity.capability.interface,
        configurationDigest: plan.implementations.find(candidate => candidate.id === edge.dependency)?.identity.configurationDigest,
        callbackRuntimeDigest: (() => { const child = plan.implementations.find(candidate => candidate.id === edge.dependency); return child?.callbackRuntime ? applicationProviderCallbackRuntimeDigest(child.callbackRuntime, child.id) : null; })() }))
      .sort((left, right) => left.slot.localeCompare(right.slot) || left.edgeId.localeCompare(right.edgeId));
    const dependencySelectionMatches = object(configuration)
      && canonicalJsonV1String(configuration.assemblyDependencies ?? []) === canonicalJsonV1String(expectedDependencies)
      && canonicalJsonV1String(configuration.selectedPrivateRuntime ?? null)
        === canonicalJsonV1String(implementation?.privateRuntime ?? null)
      && canonicalJsonV1String(configuration.selectedCallbackRuntimeDigest ?? null)
        === canonicalJsonV1String(implementation?.callbackRuntime ? applicationProviderCallbackRuntimeDigest(implementation.callbackRuntime, implementation.id) : null);
    const expectedConfiguration = input.configuration && implementation
      ? resolveApplicationImplementationConfigurationBindings(implementation.configuration, input.configuration)
      : implementation?.configuration;
    const configurationMatches = localPostgres
      ? object(materialized)
        && materialized.kind === 'local-postgres'
        && materialized.retention === 'retain'
        && object(expectedConfiguration)
        && materialized.context !== undefined
        && expectedConfiguration.context !== undefined
        && canonicalJsonV1String(materialized.context)
          === canonicalJsonV1String(expectedConfiguration.context)
        && sameSelectedConfigurationField(materialized, expectedConfiguration, 'administratorCredential')
        && sameSelectedConfigurationField(materialized, expectedConfiguration, 'runtimeCredential')
        && sameSelectedConfigurationField(materialized, expectedConfiguration, 'access')
      : object(materialized)
        && object(expectedConfiguration)
        && Object.entries(expectedConfiguration).every(([field, value]) =>
          Object.hasOwn(materialized, field)
          && canonicalJsonV1String(materialized[field]) === canonicalJsonV1String(value));
    if (!binding || !implementation || !node || binding.implementation !== implementation.id
      || node.interface !== providerInterface
      || implementation.identity.configurationDigest !== entry.configurationDigest
      || !object(authority) || authority.apiVersion !== 'archimancy.assemblyBinding/v1alpha1'
      || authority.profile !== profile || authority.profileDigest !== plan.profile.digest
      || authority.bindingId !== binding.id || authority.implementationId !== implementation.id
      || authority.configurationDigest !== entry.configurationDigest
      || !configurationMatches || !dependencySelectionMatches) fail();
  }
  if (plan.bindings.some(binding => !selected.some(entry => entry.bindingId === binding.id))
    || nodes.some(node => !selected.some(entry => entry.graphNodeId === node.id))) fail();
  const result = Object.freeze({ selectedPlan: plan, requirements, requirementsDigest,
    selectedBindingIds: Object.freeze(selected.map(entry => entry.bindingId).sort()),
    graphDigest: digestApplicationDeploymentValue(graph) });
  issued.set(result, digestApplicationDeploymentValue({ selectedPlan: plan, requirementsDigest,
    selectedBindingIds: result.selectedBindingIds, graphDigest: result.graphDigest }));
  return result;
}

function sameSelectedConfigurationField(graph: Record<string, unknown>, plan: Record<string, unknown>, key: string): boolean {
  const graphValue = graph[key], planValue = plan[key];
  return graphValue === undefined && planValue === undefined
    ? Object.hasOwn(graph, key) === Object.hasOwn(plan, key)
    : graphValue !== undefined && planValue !== undefined
      && canonicalJsonV1String(graphValue) === canonicalJsonV1String(planValue);
}

/** @internal Exact in-process selection handoff identity and unchanged bytes. */
export function isIssuedSelectedApplicationImplementationExecution(
  selection: ApplicationSelectedImplementationExecution,
  plan: ApplicationImplementationPlan,
  requirements: ApplicationImplementationExecutionRequirements,
  requirementsDigest: string,
): boolean {
  return selection.selectedPlan === plan && selection.requirements === requirements
    && selection.requirementsDigest === requirementsDigest
    && issued.get(selection) === digestApplicationDeploymentValue({ selectedPlan: plan, requirementsDigest,
      selectedBindingIds: selection.selectedBindingIds, graphDigest: selection.graphDigest });
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
