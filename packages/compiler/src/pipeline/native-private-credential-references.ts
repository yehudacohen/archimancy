import { isIssuedLocalRuntimeWorkloadContributions, applicationLocalRuntimePrivateCredentialProofs } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
// Internal native compilation context. Metadata only; source reads remain Root-fenced.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isProxy } from 'node:util/types';
import { canonicalJsonV1String, type ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { isIssuedApplicationLocalPrivateCredentials,
  type ApplicationLocalPrivateCredentials, type ApplicationLocalProtectedCredentialReference,
  snapshotApplicationLocalProtectedCredentialReference,
} from '@archimancy/deployment-compiler/implementation-contributions';

export type NativePrivateCredentialProof = ApplicationLocalPrivateCredentials;
export type NativePrivateCredentialReference = ApplicationLocalProtectedCredentialReference;
export interface NativePrivateCredentialRegistration {
  readonly artifactId: string; readonly implementationId: string; readonly alias: string; readonly reference: NativePrivateCredentialReference;
}
/** Private worker emission data only: no selected proof, source reader or effect authority. */
export interface NativePrivateCredentialEmissionMetadata {
  readonly implementationId: string;
  readonly runtimeDigest: string;
  readonly slots: readonly { readonly alias: string; readonly reference: NativePrivateCredentialReference }[];
}
interface Scope {
  readonly proofs: ReadonlyMap<string, NativePrivateCredentialEmissionMetadata>;
  readonly registrations: Map<string, NativePrivateCredentialRegistration>;
}
const active = new AsyncLocalStorage<Scope>();
const generations = new WeakMap<object, readonly NativePrivateCredentialRegistration[]>();
function fail(code: string): never { throw new Error('NATIVE_PRIVATE_CREDENTIAL_' + code); }
export function nativePrivateCredentialCompilationActive(): boolean { return (active.getStore()?.proofs.size ?? 0) > 0; }
function checkCoverage(selected: NativePrivateCredentialEmissionMetadata,
  runtime: ApplicationProviderPrivateRuntimeContract): void {
  if (runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1'
    || selected.runtimeDigest !== digestApplicationDeploymentValue(runtime)
    || selected.slots.length !== runtime.credentials.length) fail('RUNTIME_MISMATCH');
  const aliases = new Set<string>();
  for (const credential of runtime.credentials) {
    if (aliases.has(credential.alias)) fail('RUNTIME_MISMATCH');
    aliases.add(credential.alias);
    const slot = selected.slots.find(candidate => candidate.alias === credential.alias);
    // An application-owned Secret without a namespace is in the workload's
    // namespace; the issued proof carries it and the emitted contract rechecks it.
    if (!slot || slot.reference.apiVersion !== credential.secret.apiVersion
      || slot.reference.kind !== credential.secret.kind
      || (credential.secret.namespace !== undefined && slot.reference.namespace !== credential.secret.namespace)
      || slot.reference.name !== credential.secret.name || slot.reference.key !== credential.key) fail('REFERENCE_MISMATCH');
  }
}
function data(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail('EMISSION_METADATA_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.keys(descriptors).sort().join(',') !== [...keys].sort().join(',')
    || Object.values(descriptors).some(field => !field.enumerable || !Object.hasOwn(field, 'value'))) fail('EMISSION_METADATA_INVALID');
  return Object.fromEntries(Object.entries(descriptors).map(([key, field]) => [key, field.value]));
}
function items<T>(value: unknown, copy: (entry: unknown) => T): readonly T[] {
  if (!value || typeof value !== 'object' || isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype) fail('EMISSION_METADATA_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value), lengthField = Object.getOwnPropertyDescriptor(value, 'length'), length: unknown = lengthField?.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0
    || Reflect.ownKeys(value).length !== length + 1 || lengthField?.enumerable !== false) fail('EMISSION_METADATA_INVALID');
  const copied: T[] = [];
  for (let index = 0; index < length; index++) {
    const field = descriptors[String(index)];
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) fail('EMISSION_METADATA_INVALID');
    copied.push(copy(field.value));
  }
  return Object.freeze(copied);
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) fail('EMISSION_METADATA_INVALID');
  return value;
}
function credentialReference(value: unknown): NativePrivateCredentialReference {
  try { return snapshotApplicationLocalProtectedCredentialReference(value); }
  catch { fail('EMISSION_METADATA_INVALID'); }
}
function emissionMetadata(value: unknown): NativePrivateCredentialEmissionMetadata {
  const entry = data(value, ['implementationId', 'runtimeDigest', 'slots']);
  const implementationId = text(entry.implementationId), runtimeDigest = text(entry.runtimeDigest);
  if (!/^sha256:[0-9a-f]{64}$/u.test(runtimeDigest)) fail('EMISSION_METADATA_INVALID');
  const aliases = new Set<string>();
  const slots = items(entry.slots, value => {
    const slot = data(value, ['alias', 'reference']), alias = text(slot.alias);
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(alias) || ['__proto__', 'prototype', 'constructor'].includes(alias)
      || aliases.has(alias)) fail('EMISSION_METADATA_INVALID');
    aliases.add(alias);
    return Object.freeze({ alias, reference: credentialReference(slot.reference) });
  });
  return Object.freeze({ implementationId, runtimeDigest, slots });
}

/** Parent-only projection: an unissued proof or clone can never populate this DTO. */
export function snapshotNativePrivateCredentialEmissionMetadata(proofs: readonly NativePrivateCredentialProof[]): readonly NativePrivateCredentialEmissionMetadata[] {
  const seen = new Set<string>();
  return items(proofs, input => {
    if (!isIssuedApplicationLocalPrivateCredentials(input)) fail('PROOF_UNISSUED');
    if (seen.has(input.implementationId)) fail('PROOF_INVALID');
    seen.add(input.implementationId);
    const slots = input.slots.map(({ alias, reference }) => ({ alias, reference }));
    return emissionMetadata({ implementationId: input.implementationId, runtimeDigest: input.runtimeDigest, slots });
  });
}

/** Private supplier worker seam. Metadata is never promoted to a nominal private credential proof. */
export async function withNativePrivateCredentialEmissionMetadata<T>(metadata: readonly NativePrivateCredentialEmissionMetadata[],
  run: () => Promise<T>): Promise<T> {
  const map = new Map<string, NativePrivateCredentialEmissionMetadata>();
  for (const entry of items(metadata, emissionMetadata)) {
    if (map.has(entry.implementationId)) fail('PROOF_INVALID');
    map.set(entry.implementationId, entry);
  }
  const scope: Scope = { proofs: map, registrations: new Map() };
  return active.run(scope, async () => {
    const result = await run();
    if (result !== null && typeof result === 'object') generations.set(result,
      Object.freeze([...scope.registrations.values()].sort((left, right) =>
        left.artifactId.localeCompare(right.artifactId) || left.implementationId.localeCompare(right.implementationId) || left.alias.localeCompare(right.alias))));
    return result;
  });
}

/** Called only around genuine API local compilation, after selected-plan/source validation. */
export async function withNativePrivateCredentialReferences<T>(proofs: readonly NativePrivateCredentialProof[],
  run: () => Promise<T>): Promise<T> {
  return withNativePrivateCredentialEmissionMetadata(snapshotNativePrivateCredentialEmissionMetadata(proofs), run);
}

/** Exact lookup for resource validation; never counts as emitted runtime reads. */
export function nativePrivateCredentialSource(implementationId: string | undefined,
  runtime: ApplicationProviderPrivateRuntimeContract, alias: string): NativePrivateCredentialReference | undefined {
  const scope = active.getStore();
  if (!scope) return undefined;
  if (!implementationId) fail('MEMBER_MISSING');
  const selected = scope.proofs.get(implementationId);
  if (!selected) fail('PROOF_MISSING');
  checkCoverage(selected, runtime);
  const slot = selected.slots.find(candidate => candidate.alias === alias);
  if (!slot) fail('SLOT_MISSING');
  return slot.reference;
}

/** Actual emitted source only. Null means a discarded metadata-only generation. */
export function nativePrivateCredentialReference(implementationId: string | undefined,
  runtime: ApplicationProviderPrivateRuntimeContract, alias: string,
  artifact: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'> | null | undefined): NativePrivateCredentialReference | undefined {
  const reference = nativePrivateCredentialSource(implementationId, runtime, alias);
  const scope = active.getStore();
  if (!scope || !reference || artifact === null) return reference;
  if (!artifact || !artifact.nodeId || !implementationId) fail('ARTIFACT_MISSING');
  const artifactId = applicationRuntimeArtifactId(artifact);
  const key = artifactId + '\0' + implementationId + '\0' + alias;
  const previous = scope.registrations.get(key);
  const registration = Object.freeze({ artifactId, implementationId, alias, reference });
  if (previous && canonicalJsonV1String(previous) !== canonicalJsonV1String(registration)) fail('GENERATION_CONFLICT');
  scope.registrations.set(key, registration);
  return reference;
}

/** Metadata custody only; never an effect grant or byte-reading capability. */
export function inheritNativePrivateCredentialReferences(from: object, to: object): void {
  const entries = generations.get(from);
  if (!entries) fail('GENERATION_UNISSUED');
  generations.set(to, entries);
}
export function nativePrivateCredentialGenerationReferences(generation: object): readonly NativePrivateCredentialRegistration[] {
  const entries = generations.get(generation);
  if (!entries) fail('GENERATION_UNISSUED');
  return entries;
}

/** Authenticated worker records still need exact genuine WLC membership. This never issues a workload or capability. */
export function adoptNativePrivateCredentialGenerationReferences(workloads: unknown,
  records: readonly NativePrivateCredentialRegistration[]): void {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) fail('WORKLOAD_UNISSUED');
  const copied = Object.freeze([...items(records, value => {
    const entry = data(value, ['artifactId', 'implementationId', 'alias', 'reference']);
    return Object.freeze({ artifactId: text(entry.artifactId), implementationId: text(entry.implementationId),
      alias: text(entry.alias), reference: credentialReference(entry.reference) });
  })].sort((left, right) => left.artifactId.localeCompare(right.artifactId)
    || left.implementationId.localeCompare(right.implementationId) || left.alias.localeCompare(right.alias)));
  assertNativePrivateCredentialEmissionMembership(workloads, copied);
  const prior = generations.get(workloads);
  if (prior && canonicalJsonV1String(prior) !== canonicalJsonV1String(copied)) fail('GENERATION_CONFLICT');
  generations.set(workloads, copied);
}

/** Pure per-artifact closure proof, before any Root source read or process effect. */
export function assertNativePrivateCredentialEmissionMembership(workloads: unknown,
  emittedCredentials: readonly NativePrivateCredentialRegistration[]): void {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) fail('WORKLOAD_UNISSUED');
  const artifactIds = new Set(workloads.processes.map(process => applicationRuntimeArtifactId(process.artifact)));
  if (emittedCredentials.some(entry => !artifactIds.has(entry.artifactId))) fail('EMITTED_ARTIFACT_UNKNOWN');
  for (const process of workloads.processes) {
    const artifactId = applicationRuntimeArtifactId(process.artifact);
    const emitted = emittedCredentials.filter(entry => entry.artifactId === artifactId)
      .map(entry => ({ artifactId: entry.artifactId, implementationId: entry.implementationId, alias: entry.alias, reference: entry.reference }))
      .sort((left, right) => left.implementationId.localeCompare(right.implementationId) || left.alias.localeCompare(right.alias));
    const expected = applicationLocalRuntimePrivateCredentialProofs(workloads, process.nodeId)
      .flatMap(proof => proof.slots.map(slot => ({ artifactId, implementationId: proof.implementationId, alias: slot.alias, reference: slot.reference })))
      .sort((left, right) => left.implementationId.localeCompare(right.implementationId) || left.alias.localeCompare(right.alias));
    if (digestApplicationDeploymentValue(emitted) !== digestApplicationDeploymentValue(expected)) fail('EMISSION_MEMBERSHIP_MISMATCH');
  }
}

/** @internal Closed worker emission DTOs; never nominal private credentials. */
export function snapshotNativePrivateCredentialEmissionMetadataInput(value: unknown): readonly NativePrivateCredentialEmissionMetadata[] {
  return items(value, emissionMetadata);
}
