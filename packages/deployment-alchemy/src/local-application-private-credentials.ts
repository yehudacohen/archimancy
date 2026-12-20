import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { applicationLocalRuntimePrivateCredentialProofs } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import {
  assertLocalProtectedCredentialSource,
  localProtectedCredentialFileEntry,
  localProtectedCredentialSourceMetadata,
  readLocalProtectedCredentialSource,
  type LocalProtectedCredentialFile,
  type LocalProtectedCredentialSource,
} from './local-protected-credential-source.js';

const bindings = new WeakMap<object, ReadonlyMap<string, LocalProtectedCredentialSource>>();

/** Exact host-owned metadata for the compiler's declared Secret references. */
export async function bindApplicationLocalPrivateCredentials(
  workloads: ApplicationLocalRuntimeWorkloadContract,
  sources: readonly LocalProtectedCredentialSource[],
  file?: LocalProtectedCredentialFile,
): Promise<void> {
  const declared = applicationLocalRuntimePrivateCredentialProofs(workloads).flatMap(proof =>
    proof.slots.map(slot => ({ slot, key: canonicalJsonV1String(slot.reference) })));
  const selected = new Map<string, LocalProtectedCredentialSource>();
  const explicit = new Map<string, LocalProtectedCredentialSource>();
  for (const candidate of sources) {
    const source = localProtectedCredentialSourceMetadata(candidate);
    if (!source) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_UNISSUED');
    const key = canonicalJsonV1String(source.reference);
    if (explicit.has(key)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_COLLISION');
    if (!declared.some(slot => slot.key === key)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_UNDECLARED');
    explicit.set(key, source);
  }
  for (const { slot, key } of declared) {
    const source = explicit.get(key) ?? (file && slot.entry
      ? localProtectedCredentialFileEntry(file, { reference: slot.reference, entry: slot.entry }) : undefined);
    if (!source) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING');
    if (source.entry !== undefined && source.entry !== slot.entry) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_ENTRY_MISMATCH');
    const prior = selected.get(key);
    if (prior && prior !== source) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_COLLISION');
    selected.set(key, source);
  }
  const paths = new Map<string, { readonly observed: LocalProtectedCredentialSource; readonly entries: Set<string> }>();
  for (const source of selected.values()) {
    const path = source.identity.path;
    const prior = paths.get(path);
    if (prior) {
      if (source.entry === undefined || prior.observed.entry === undefined || prior.entries.has(source.entry)
        || JSON.stringify(prior.observed.identity) !== JSON.stringify(source.identity)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_COLLISION');
      prior.entries.add(source.entry);
    } else {
      paths.set(path, { observed: source, entries: new Set(source.entry === undefined ? [] : [source.entry]) });
    }
  }
  await Promise.all([...selected.values()].map(async source => {
    try { await assertLocalProtectedCredentialSource(source); }
    catch { throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_CHANGED'); }
  }));
  bindings.set(workloads, selected);
}

/** Only the active application Root supplies the fence and obtains bytes. */
export async function readApplicationLocalPrivateCredentials(
  workloads: ApplicationLocalRuntimeWorkloadContract,
  workloadIdentity: string,
  assertCurrent: () => Promise<void>,
): Promise<{ readonly values: Readonly<Record<string, string>>; readonly sources: readonly LocalProtectedCredentialSource[] }> {
  await assertCurrent();
  const selected = bindings.get(workloads);
  const sources = new Map<LocalProtectedCredentialSource, string>();
  const values: Record<string, string> = {};
  for (const proof of applicationLocalRuntimePrivateCredentialProofs(workloads, workloadIdentity)) {
    for (const slot of proof.slots) {
      const source = selected?.get(canonicalJsonV1String(slot.reference));
      if (!source) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING');
      const value = sources.get(source) ?? await readLocalProtectedCredentialSource(source, assertCurrent);
      if (!value) throw new Error('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_EMPTY');
      sources.set(source, value);
      values[`${proof.implementationId}:${slot.alias}`] = value;
    }
  }
  await assertCurrent();
  return { values, sources: [...sources.keys()] };
}
