import { createHash } from 'node:crypto';
import type { ApplicationAIAgentNode, ApplicationGraph, ApplicationImplementationPlan, ApplicationProviderNode } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { materializeInstallationValue } from '@archimancy/deployment-compiler/installation-materialization';
import { digestApplicationDeploymentValue, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import { validateApplicationProfileProviderAuthority } from '../application-profile-authority.js';

/** Compiler-owned authored graph/plan and declared non-secret inputs, not hostile-object admission. */
export interface SelectedAgentCompilationInput {
  readonly credentialProjection?: 'kubernetes';
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly configuration: Readonly<Record<string, string | undefined>>;
  /** Concrete installation input used by the selected execution graph. */
  readonly installationSpec?: Readonly<Record<string, unknown>>;
}

/** Validate execution configuration against compiler-owned selection inputs.
 * Authored graph/plan/configuration are trusted compiler data; this is not a general
 * hostile-object admission boundary. Execution provider configuration descriptors
 * are checked before its AI fields are read by the emitter.
 */
export function selectedAgentConfiguration(
  graph: ApplicationGraph,
  agent: ApplicationAIAgentNode,
  provider: ApplicationProviderNode,
  input: SelectedAgentCompilationInput,
) {
  if (graph.metadata.name !== input.graph.metadata.name) throw new Error('Selected agent application provenance mismatch.');
  const selection = applicationImplementationGraphSelection(input.graph, input.plan, { configuration: input.configuration });
  const original = input.graph.nodes.find(node => node.id === agent.id);
  if (original?.kind !== 'aiAgent' || canonicalJsonV1String(original.inference) !== canonicalJsonV1String(agent.inference)
    || canonicalJsonV1String(original.model) !== canonicalJsonV1String(agent.model)) {
    throw new Error('Selected agent inference provenance mismatch.');
  }
  for (const id of [provider.id, ...(agent.providerBindings ?? []).map(binding => binding.provider.nodeId)]) {
    const actualCandidate = graph.nodes.find(node => node.id === id);
    if (actualCandidate?.kind === 'provider') assertConcreteProviderConfiguration(actualCandidate.config);
    const correspondence = selection.bindings.find(binding => binding.providerNodeId === id);
    const selectedExpected = selection.graph.nodes.find(node => node.id === id);
    const actual = graph.nodes.find(node => node.id === id);
    const expected = selectedExpected?.kind === 'provider' && input.installationSpec
      ? {
          ...selectedExpected,
          config: selectedExpected.config
            ? materializeSelectedProviderConfiguration(
                selectedExpected.config,
                // typecast: the installation spec is the validated JSON installation object.
                input.installationSpec as DeploymentJsonObject,
                input.graph,
                selectedExpected.id,
                input.plan,
              )
            : selectedExpected.config,
        }
      : selectedExpected;
    if (!correspondence || expected?.kind !== 'provider' || actual?.kind !== 'provider'
      || expected.interface !== actual.interface || expected.implementation !== actual.implementation
      || canonicalJsonV1String(expected.config) !== canonicalJsonV1String(actual.config)) {
      throw new Error('Selected agent provider provenance mismatch.');
    }
    assertConcreteProviderConfiguration(actual.config);
    const runtime = actual.config?.callableRuntime;
    if (runtime && (!isRecord(runtime) || runtime.kind !== 'runtime')) {
      throw new Error('Selected agent requires a direct callable runtime binding.');
    }
  }
  const graphProvider = graph.nodes.find(node => node.id === provider.id);
  if (graphProvider !== provider) throw new Error('Selected agent provider must belong to the execution graph.');
  const configuration = provider.config?.ai;
  if (!isRecord(configuration)) throw new Error('Selected agent requires concrete AI configuration.');
  let credential = false;
  let federation: { readonly identityTokenSource: 'aws-sts' } | undefined;
  if (configuration.kind !== 'ai-deterministic' && configuration.kind !== 'ai-disabled') {
    if (configuration.kind !== 'envoy-ai-gateway') {
      throw new Error('Selected agent supports only deterministic or OpenAI-compatible Envoy inference.');
    }
    const models = configuration.models;
    const route = isRecord(models) ? models[agent.model.name] : undefined;
    const backends = isRecord(route) ? route.backends : undefined;
    const backend = Array.isArray(backends) && backends.length === 1 ? backends[0] : undefined;
    if (!isRecord(route) || route.fallback !== 'disabled' || !isRecord(backend)
      || backend.providerClass !== 'openai-compatible'
      || typeof backend.model !== 'string' || !backend.model.trim()
      || typeof backend.endpoint !== 'string') {
      throw new Error('Selected agent requires one OpenAI-compatible backend with fallback disabled and concrete endpoint/model.');
    }
    const endpoint = new URL(backend.endpoint);
    if (endpoint.username || endpoint.password || (endpoint.protocol !== 'https:'
      && !(endpoint.protocol === 'http:' && backend.allowInsecureHttp === true))) {
      throw new Error('Selected agent backend endpoint is unsupported.');
    }
    if (configuration.provision === false && isRecord(backend.credentials)
      && backend.credentials.kind === 'workloadIdentityFederation') {
      federation = selectedFederation(backend.credentials);
    } else if (configuration.provision === false && backend.credentials !== undefined) {
      const secret = backend.credentials;
      const namespace = graph.metadata.namespace
        ?? (typeof configuration.namespace === 'string' && configuration.namespace.trim() ? configuration.namespace : 'default');
      if (input.credentialProjection !== 'kubernetes') throw new Error('Selected agent credential host projection is unsupported.');
      if (!isRecord(secret) || secret.apiVersion !== 'v1' || secret.kind !== 'Secret'
        || typeof secret.name !== 'string' || !secret.name.trim()
        || typeof secret.key !== 'string' || !secret.key.trim()
        || (secret.namespace !== undefined && secret.namespace !== namespace)
        || Object.keys(secret).some(key => !['apiVersion', 'kind', 'name', 'key', 'namespace'].includes(key))) {
        throw new Error('Selected agent credential requires a supported same-namespace named Secret projection.');
      }
      credential = true;
    }
  }
  const binding = selection.bindings.find(entry => entry.providerNodeId === provider.id);
  if (!binding) throw new Error('Selected agent inference binding is missing.');
  return {
    planDigest: `sha256:${createHash('sha256').update(canonicalJsonV1String(input.plan)).digest('hex')}`,
    configurationDigest: `sha256:${createHash('sha256').update(canonicalJsonV1String(configuration)).digest('hex')}`,
    profile: input.plan.profile.id,
    ...binding,
    credential,
    ...(federation ? { federation } : {}),
  };
}

const federationIdentityFields = ['federationRuleId', 'organizationId', 'serviceAccountId', 'workspaceId', 'audience', 'tokenEndpoint'] as const;

/** A federated credential carries only non-secret identifiers; the workload's own identity does the minting. */
function selectedFederation(credential: Record<string, unknown>): { readonly identityTokenSource: 'aws-sts' } {
  const identityToken = credential.identityToken;
  if (!isRecord(identityToken) || identityToken.source !== 'aws-sts'
    || (identityToken.region !== undefined && typeof identityToken.region !== 'string')) {
    throw new Error('Selected agent federated credential supports only the aws-sts identity token source.');
  }
  for (const field of federationIdentityFields) {
    const value = credential[field];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Selected agent federated credential requires a concrete ${field}.`);
    }
  }
  const headers = credential.requestHeaders;
  if (headers !== undefined && (!isRecord(headers) || Object.values(headers).some(value => typeof value !== 'string'))) {
    throw new Error('Selected agent federated credential requestHeaders must be strings.');
  }
  const shadowing = credential.shadowingEnvironment;
  if (shadowing !== undefined && (!Array.isArray(shadowing) || shadowing.some(name => typeof name !== 'string'))) {
    throw new Error('Selected agent federated credential shadowingEnvironment must be names.');
  }
  return { identityTokenSource: 'aws-sts' };
}

function materializeSelectedProviderConfiguration(
  configuration: Readonly<Record<string, unknown>>,
  installationSpec: DeploymentJsonObject,
  authorityGraph: ApplicationGraph,
  providerNodeId: string,
  plan: ApplicationImplementationPlan,
): Readonly<Record<string, unknown>> {
  const profileDescriptor = Object.getOwnPropertyDescriptor(configuration, 'profile');
  const profile = profileDescriptor && 'value' in profileDescriptor
    ? profileDescriptor.value
    : undefined;
  const preserveProfile = validateApplicationProfileProviderAuthority(profile, authorityGraph, providerNodeId).length === 0;
  const activeConfiguration = preserveProfile
    ? Object.fromEntries(Object.entries(configuration).filter(([key]) => key !== 'profile'))
    : configuration;
  // typecast: the active configuration is the validated JSON installation object.
  const materialized = materializeInstallationValue(activeConfiguration as DeploymentJsonObject, installationSpec);
  if (!isRecord(materialized)) throw new Error('Selected agent provider materialization requires an object configuration.');
  const assemblyBinding = isRecord(materialized.assemblyBinding) ? materialized.assemblyBinding : undefined;
  const implId = typeof assemblyBinding?.implementationId === 'string' ? assemblyBinding.implementationId : undefined;
  const existingDigest = typeof assemblyBinding?.configurationDigest === 'string' ? assemblyBinding.configurationDigest : undefined;
  const implementation = implId ? plan.implementations.find(candidate => candidate.id === implId) : undefined;
  let nextAssemblyBinding: Record<string, unknown> | undefined;
  if (assemblyBinding && implementation && existingDigest === implementation.identity.configurationDigest) {
    // typecast: the implementation configuration is canonical JSON data.
    const nextImplConfig = materializeInstallationValue(implementation.configuration as DeploymentJsonObject, installationSpec);
    const nextDigest = digestApplicationDeploymentValue(nextImplConfig);
    if (nextDigest !== existingDigest) {
      nextAssemblyBinding = { ...assemblyBinding, configurationDigest: nextDigest };
    }
  }
  return {
    ...materialized,
    ...(nextAssemblyBinding ? { assemblyBinding: nextAssemblyBinding } : {}),
    ...(preserveProfile ? { profile } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertConcrete(value: unknown): void {
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && value.includes('${')) throw new Error('Selected agent contains unresolved installation configuration.');
    return;
  }
  const descriptors = Object.values(Object.getOwnPropertyDescriptors(value));
  if (descriptors.some(descriptor => !('value' in descriptor))) {
    throw new Error('Selected agent configuration must contain own data values.');
  }
  if (isRecord(value) && (value.kind === 'application-provider-selection'
    || value.kind === 'application-target-provider-selection'
    || value.kind === 'profileSelection' || value.kind === 'targetSelection'
    || value.kind === 'application-config-source' || value.kind === 'application-secret-source'
    || value.source === 'environment')) {
    throw new Error('Selected agent contains unresolved configuration or credential projection.');
  }
  for (const descriptor of descriptors) {
    if (!('value' in descriptor)) throw new Error('Selected agent configuration must contain own data values.');
    assertConcrete(descriptor.value);
  }
}

/**
 * A selected provider carries two different contracts in one portable node:
 * executable configuration and the retained canonical profile policy that
 * authenticated the selection. The latter deliberately keeps every inactive
 * branch and its unresolved config/Secret descriptors for provenance and
 * later physical planning. It is closed compiler data, but it is not active
 * runtime configuration and must not be admitted by the concrete-value walk.
 */
function assertConcreteProviderConfiguration(value: unknown): void {
  if (!isRecord(value)) {
    assertConcrete(value);
    return;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.values(descriptors).some(descriptor => !('value' in descriptor))) {
    throw new Error('Selected agent configuration must contain own data values.');
  }
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!('value' in descriptor)) throw new Error('Selected agent configuration must contain own data values.');
    if (key === 'profile' && isRetainedCanonicalProfilePolicy(descriptor.value)) assertOwnData(descriptor.value);
    else assertConcrete(descriptor.value);
  }
}

function isRetainedCanonicalProfilePolicy(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const apiVersion = Object.getOwnPropertyDescriptor(value, 'apiVersion');
  return Boolean(apiVersion && 'value' in apiVersion && apiVersion.value === 'archimancy.profileProvider/v1alpha1');
}

function assertOwnData(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const descriptors = Object.values(Object.getOwnPropertyDescriptors(value));
  if (descriptors.some(descriptor => !('value' in descriptor))) {
    throw new Error('Selected agent configuration must contain own data values.');
  }
  for (const descriptor of descriptors) {
    if (!('value' in descriptor)) throw new Error('Selected agent configuration must contain own data values.');
    assertOwnData(descriptor.value);
  }
}
