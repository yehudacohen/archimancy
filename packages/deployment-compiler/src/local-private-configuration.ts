// Internal compiler configuration proof; never a credential or effect grant.
import type { ApplicationImplementationPlanNode, ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { assertApplicationConfigurationSetting, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';

type ValueType = 'string' | 'url' | 'integer' | 'boolean';
interface Slot { readonly alias: string; readonly reference: string; readonly valueType: ValueType; }
export interface ApplicationLocalPrivateConfiguration {
  readonly implementationId: string;
  readonly runtimeDigest: string;
  /** Declared slots in order. An optional source with no supplied value and no default has no slot. */
  readonly slots: readonly (Slot & { readonly value: string })[];
}
const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/u;
// Provider settings cannot steer the child interpreter, loader or executable lookup.
const processControlEnvironmentName = /^(?:PATH|NODE_.*|BUN_.*|LD_.*|DYLD_.*)$/u;
const aliasName = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
function fail(code: string): never { throw new Error('LOCAL_PRIVATE_CONFIGURATION_' + code); }

/** Declared non-secret scalar sources; an optional source without a default resolves to an absent value. */
export function applicationLocalPrivateConfigurationSlots(runtime: ApplicationProviderPrivateRuntimeContract): readonly Slot[] {
  if (runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1') fail('CONTRACT_INVALID');
  const entries = runtime.configuration ?? [];
  if (!Array.isArray(entries)) fail('CONTRACT_INVALID');
  const aliases = new Set<string>(), references = new Map<string, ValueType>();
  return Object.freeze(entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('SLOT_INVALID');
    const descriptors = Object.getOwnPropertyDescriptors(entry);
    if (!['alias', 'reference', 'valueType', 'required'].every(key => Object.hasOwn(descriptors, key))
      || Reflect.ownKeys(entry).some(key => typeof key !== 'string')
      || Object.keys(descriptors).some(key => !['alias', 'reference', 'valueType', 'required', 'default', 'kubernetes'].includes(key))
      || Object.values(descriptors).some(value => !Object.hasOwn(value, 'value') || value.get || value.set)) fail('SLOT_INVALID');
    const { alias, reference, valueType } = entry;
    if (typeof alias !== 'string' || !aliasName.test(alias) || reserved.has(alias)
      || typeof reference !== 'string' || !environmentName.test(reference) || processControlEnvironmentName.test(reference)
      || !['string', 'url', 'integer', 'boolean'].includes(valueType)) fail('SLOT_INVALID');
    if (typeof entry.required !== 'boolean') fail('SLOT_INVALID');
    // Configuration is printed and never redacted: a secret, by name or by default value, is refused here.
    const hasDefault = Object.hasOwn(entry, 'default');
    assertApplicationConfigurationSetting(runtime.implementation, reference, hasDefault ? scalarDefault(entry.default, valueType) : undefined, valueType);
    if (aliases.has(alias) || (references.has(reference) && references.get(reference) !== valueType)) fail('SLOT_CONFLICT');
    aliases.add(alias); references.set(reference, valueType);
    return Object.freeze({ alias, reference, valueType });
  }));
}

/** Mirrors established generated hydration; missing values are rejected before coercion. */
function validateValue(value: unknown, type: ValueType): string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) fail('SOURCE_UNRESOLVED');
  if (type === 'url') {
    try { new URL(value); } catch { fail('SOURCE_TYPE_INVALID'); }
  } else if (type === 'integer') {
    if (!Number.isInteger(Number(value))) fail('SOURCE_TYPE_INVALID');
  } else if (type === 'boolean' && value !== 'true' && value !== 'false') fail('SOURCE_TYPE_INVALID');
  // Keep the actual supplied environment string. The established constructor
  // hydrator normalizes URL/number/boolean itself; no second conversion policy.
  return value;
}

/** A default is the selected constructor's scalar policy, never a Secret or ambient source. */
function scalarDefault(value: unknown, type: ValueType): string {
  if ((type === 'string' || type === 'url') ? typeof value !== 'string'
    : type === 'integer' ? typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)
    : typeof value !== 'boolean') fail('DEFAULT_INVALID');
  try { return validateValue(String(value), type); }
  catch { fail('DEFAULT_INVALID'); }
}

/** API issuer resolves own explicit sources or the exact declared scalar default; no ambient/Secret read. */
export function resolveApplicationLocalPrivateConfiguration(
  implementation: ApplicationImplementationPlanNode,
  environment: Readonly<Record<string, string | undefined>>,
): ApplicationLocalPrivateConfiguration | undefined {
  const runtime = implementation.privateRuntime;
  if (!runtime || !(runtime.configuration?.length)) return undefined;
  const declared = applicationLocalPrivateConfigurationSlots(runtime);
  const slots = declared.flatMap((slot, index) => {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(environment, slot.reference);
      if (descriptor && (!Object.hasOwn(descriptor, 'value') || descriptor.get || descriptor.set)) fail('SOURCE_UNRESOLVED');
      const entry = runtime.configuration?.[index];
      const supplied = descriptor?.value;
      const unset = supplied === undefined || supplied === '';
      // An unset optional source without a default is absent: no slot, so the constructor receives undefined.
      if (unset && entry && !entry.required && !Object.hasOwn(entry, 'default')) return [];
      const value = unset && entry && Object.hasOwn(entry, 'default')
        ? scalarDefault(entry.default, slot.valueType) : validateValue(supplied, slot.valueType);
      return [Object.freeze({ ...slot, value })];
    }
    catch {
      // Names are validated before formatting. Never expose supplied contents.
      throw new Error(`LOCAL_PRIVATE_CONFIGURATION_SOURCE_UNRESOLVED: ${implementation.id} ${slot.reference}`);
    }
  });
  // A supplied value that is a secret is refused by name, never echoed.
  for (const slot of slots) assertApplicationConfigurationSetting(implementation.id, slot.reference, slot.value, slot.valueType);
  return Object.freeze({ implementationId: implementation.id,
    runtimeDigest: digestApplicationDeploymentValue(runtime), slots: Object.freeze(slots) });
}

/** Revalidate the separate proof against the actual selected constructor contract. */
export function validateApplicationLocalPrivateConfiguration(
  proof: ApplicationLocalPrivateConfiguration,
  implementationId: string,
  runtime: ApplicationProviderPrivateRuntimeContract,
): ApplicationLocalPrivateConfiguration {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) fail('PROOF_INVALID');
  const fields = Object.getOwnPropertyDescriptors(proof);
  if (Object.keys(fields).sort().join(',') !== 'implementationId,runtimeDigest,slots'
    || Reflect.ownKeys(proof).some(key => typeof key !== 'string')
    || Object.values(fields).some(value => !Object.hasOwn(value, 'value') || value.get || value.set)
    || !Array.isArray(proof.slots)) fail('PROOF_INVALID');
  if (proof.implementationId !== implementationId) fail('PROOF_MEMBER_MISMATCH');
  const runtimeDigest = digestApplicationDeploymentValue(runtime);
  if (proof.runtimeDigest !== runtimeDigest) {
    throw new Error(`LOCAL_PRIVATE_CONFIGURATION_RUNTIME_MISMATCH: ${implementationId} expected=${runtimeDigest} proof=${proof.runtimeDigest}`);
  }
  const declared = applicationLocalPrivateConfigurationSlots(runtime);
  // The proof lists every declared slot in order, except optional sources with no default that resolved to absent.
  let cursor = 0;
  const slots = declared.flatMap((entry, index) => {
    const slot = proof.slots[cursor];
    const source = runtime.configuration?.[index];
    const optionalAbsent = Boolean(source && !source.required && !Object.hasOwn(source, 'default'));
    if (optionalAbsent && (!slot || typeof slot !== 'object' || Array.isArray(slot) || slot.alias !== entry.alias)) return [];
    cursor++;
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) fail('PROOF_INVALID');
    const descriptors = Object.getOwnPropertyDescriptors(slot);
    if (Object.keys(descriptors).sort().join(',') !== 'alias,reference,value,valueType'
      || Reflect.ownKeys(slot).some(key => typeof key !== 'string')
      || Object.values(descriptors).some(value => !Object.hasOwn(value, 'value') || value.get || value.set)
      || slot.alias !== entry.alias || slot.reference !== entry.reference || slot.valueType !== entry.valueType) fail('PROOF_INVALID');
    return [Object.freeze({ ...entry, value: validateValue(slot.value, slot.valueType) })];
  });
  if (cursor !== proof.slots.length) fail('PROOF_INVALID');
  return Object.freeze({ implementationId, runtimeDigest: proof.runtimeDigest, slots: Object.freeze(slots) });
}

/** Resource projection may omit ConfigMap only for the exact selected local proof. */
export function assertApplicationLocalPrivateConfigurationCoverage(
  proofs: readonly ApplicationLocalPrivateConfiguration[] | undefined,
  implementationId: string | undefined,
  runtime: ApplicationProviderPrivateRuntimeContract,
): void {
  if (!(runtime.configuration?.length)) return;
  const matches = proofs?.filter(proof => proof.implementationId === implementationId) ?? [];
  if (!implementationId || matches.length !== 1 || !matches[0]) fail('PROOF_MISSING');
  validateApplicationLocalPrivateConfiguration(matches[0], implementationId, runtime);
}
