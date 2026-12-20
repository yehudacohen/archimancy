// Compiler-owned admission of declared Secret references.
import type { ApplicationImplementationPlanNode, ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { type ApplicationSelectedImplementationExecution, isIssuedSelectedApplicationImplementationExecution } from './selected-implementation-execution.js';

export interface ApplicationLocalProtectedCredentialReference {
  readonly apiVersion: 'v1';
  readonly kind: 'Secret';
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
}
export interface ApplicationLocalPrivateCredentialSlot {
  readonly alias: string;
  readonly reference: ApplicationLocalProtectedCredentialReference;
  readonly entry?: string;
}
export interface ApplicationLocalPrivateCredentials {
  readonly implementationId: string;
  readonly runtimeDigest: string;
  readonly implementationPlanDigest: string;
  readonly graphDigest: string;
  readonly requirementsDigest: string;
  readonly slots: readonly ApplicationLocalPrivateCredentialSlot[];
}
const issued = new WeakMap<object, string>();
const aliases = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const entryNames = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
function fail(code: string): never { throw new Error('LOCAL_PRIVATE_CREDENTIAL_' + code); }
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID');
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail('INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.keys(descriptors).sort().join(',') !== [...keys].sort().join(',')
    || Object.values(descriptors).some(entry => !Object.hasOwn(entry, 'value') || entry.get || entry.set || !entry.enumerable)) fail('INVALID');
  return Object.fromEntries(Object.entries(descriptors).map(([key, entry]) => [key, entry.value]));
}
export function snapshotApplicationLocalProtectedCredentialReference(value: unknown): ApplicationLocalProtectedCredentialReference {
  const data = fields(value, ['apiVersion', 'kind', 'namespace', 'name', 'key']);
  if (data.apiVersion !== 'v1' || data.kind !== 'Secret'
    || typeof data.namespace !== 'string' || data.namespace.length > 63
    || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(data.namespace)
    || typeof data.name !== 'string' || data.name.length > 253
    || data.name.split('.').some(label => label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))
    || typeof data.key !== 'string' || !/^[A-Za-z0-9._-]{1,253}$/u.test(data.key)) fail('REFERENCE_INVALID');
  return Object.freeze({ apiVersion: 'v1', kind: 'Secret', namespace: data.namespace, name: data.name, key: data.key });
}
/** An application-owned credential without a namespace lives in the application namespace. */
function declarations(runtime: ApplicationProviderPrivateRuntimeContract, defaultNamespace?: string) {
  if (runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1' || !Array.isArray(runtime.credentials)) fail('CONTRACT_INVALID');
  const used = new Set<string>();
  return runtime.credentials.map((credential): ApplicationLocalPrivateCredentialSlot => {
    const data = fields(credential, credential && typeof credential === 'object' && Object.hasOwn(credential, 'source')
      ? ['alias','secret','key','source'] : ['alias','secret','key']);
    const declaredNamespace = data.secret && typeof data.secret === 'object' && Object.hasOwn(data.secret, 'namespace');
    if (!data.secret || typeof data.secret !== 'object' || (!declaredNamespace && defaultNamespace === undefined)) fail('NAMESPACE_REQUIRED');
    const secret = fields(data.secret, declaredNamespace ? ['apiVersion','kind','namespace','name'] : ['apiVersion','kind','name']);
    if (typeof data.alias !== 'string' || !aliases.test(data.alias) || reserved.has(data.alias) || used.has(data.alias)) fail('ALIAS_INVALID');
    used.add(data.alias);
    let entry: string | undefined;
    if (data.source !== undefined) {
      const source = fields(data.source, ['kind','name']);
      if (source.kind !== 'hostEnvironment' || typeof source.name !== 'string' || !entryNames.test(source.name)) fail('CONTRACT_INVALID');
      entry = source.name;
    }
    return Object.freeze({ alias: data.alias, ...(entry === undefined ? {} : { entry }),
      reference: snapshotApplicationLocalProtectedCredentialReference({ apiVersion: secret.apiVersion, kind: secret.kind,
      namespace: declaredNamespace ? secret.namespace : defaultNamespace, name: secret.name, key: data.key }) });
  });
}
function applicationNamespace(implementation: ApplicationImplementationPlanNode, namespace: unknown): string | undefined {
  if (implementation.lifecycle !== 'application' || namespace === undefined) return undefined;
  if (typeof namespace !== 'string') fail('INVALID');
  return namespace;
}

/** Pure API adapter handoff from the selected declaration. */
export function issueApplicationLocalPrivateCredentials(input: {
  readonly selection: ApplicationSelectedImplementationExecution;
  readonly implementationId: string;
  /** The application namespace, for application-owned credentials that declare none. */
  readonly namespace?: string;
}): ApplicationLocalPrivateCredentials | undefined {
  fields(input, input && typeof input === 'object' && Object.hasOwn(input, 'namespace')
    ? ['selection','implementationId','namespace'] : ['selection','implementationId']);
  const { selection, implementationId } = input;
  fields(selection, ['selectedPlan','requirements','requirementsDigest','selectedBindingIds','graphDigest']);
  if (!isIssuedSelectedApplicationImplementationExecution(selection, selection.selectedPlan, selection.requirements,
    selection.requirementsDigest)) fail('SELECTION_UNISSUED');
  if (typeof implementationId !== 'string') fail('INVALID');
  const implementation = selection.selectedPlan.implementations.find(entry => entry.id === implementationId);
  const runtime = implementation?.privateRuntime;
  // External members and application members constructed inside a workload;
  // a member with its own deployment contributor projects its own credentials.
  if (!implementation || !runtime || (implementation.lifecycle !== 'external' && implementation.lifecycle !== 'application')
    || implementation.deploymentContributor || implementation.callableRuntime !== undefined) fail('MEMBER_UNSUPPORTED');
  const declared = declarations(runtime, applicationNamespace(implementation, input.namespace));
  if (!declared.length) return undefined;
  const proof = Object.freeze({ implementationId, runtimeDigest: digestApplicationDeploymentValue(runtime),
    implementationPlanDigest: digestApplicationDeploymentValue(selection.selectedPlan), graphDigest: selection.graphDigest,
    requirementsDigest: selection.requirementsDigest, slots: Object.freeze(declared) });
  issued.set(proof, digestApplicationDeploymentValue(proof));
  return proof;
}

/** Nominal proof/current selected bytes, not a structural JSON grant. */
export function validateApplicationLocalPrivateCredentials(proof: ApplicationLocalPrivateCredentials,
  context: { readonly implementation: ApplicationImplementationPlanNode; readonly implementationPlanDigest: string;
    readonly graphDigest: string; readonly requirementsDigest: string; readonly namespace?: string }): ApplicationLocalPrivateCredentials {
  const captured = proof && typeof proof === 'object' ? issued.get(proof) : undefined;
  if (!captured) fail('PROOF_UNISSUED');
  if (captured !== digestApplicationDeploymentValue(proof)) fail('PROOF_CHANGED');
  const { implementation } = context, runtime = implementation.privateRuntime;
  if (!runtime || proof.implementationId !== implementation.id
    || proof.runtimeDigest !== digestApplicationDeploymentValue(runtime)
    || proof.implementationPlanDigest !== context.implementationPlanDigest || proof.graphDigest !== context.graphDigest
    || proof.requirementsDigest !== context.requirementsDigest) fail('PROOF_MISMATCH');
  const declared = declarations(runtime, applicationNamespace(implementation, context.namespace));
  if (digestApplicationDeploymentValue(declared) !== digestApplicationDeploymentValue(proof.slots)) fail('PROOF_MISMATCH');
  return proof;
}

/** @internal Nominal compiler proof, never reconstructed from JSON. */
export function isIssuedApplicationLocalPrivateCredentials(value: unknown): value is ApplicationLocalPrivateCredentials {
  if (!value || typeof value !== 'object') return false;
  const captured = issued.get(value);
  return Boolean(captured && captured === digestApplicationDeploymentValue(value));
}
