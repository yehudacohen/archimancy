import { decodePublicInvocationNativeChildren, type PublicInvocationNativeChildPolicy } from './public-invocation-native-child.js';
import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationOperationCatalog } from '@archimancy/core';
import { decodeApplicationPublicInvocationDeclarationV2, type ApplicationPublicInvocationDeclarationV2 } from '@archimancy/core/admission';
import { assertPublicInvocationPolicyCatalogProjection, decodePublicInvocationPolicyRecord } from './public-invocation-policy-record.js';
import { decodePublicInvocationPolicySet, type PublicInvocationPolicySet } from './public-invocation-policy-set.js';

export type { PublicInvocationPolicySet } from './public-invocation-policy-set.js';
export interface ApplicationPublicInvocationPolicyInput {
  readonly declaration: ApplicationPublicInvocationDeclarationV2;
  readonly origin: string;
  readonly policyRevision: string;
  readonly nativeChildren?: readonly PublicInvocationNativeChildPolicy[];
}
const digest = (value: unknown): string => `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;

/** Canonical policy DATA only. No profile selection, configuration lookup,
 * principal, active catalog, SQL permission or compiler provenance is minted.
 * The compiler supplies its genuine selected binding separately; publication
 * must still use the owning repository and its active-catalog transaction. */
export function createApplicationPublicInvocationPolicySet(
  catalog: ApplicationOperationCatalog,
  inputs: readonly ApplicationPublicInvocationPolicyInput[],
): PublicInvocationPolicySet {
  if (inputs.length < 1 || inputs.length > 256) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
  const policies = inputs.map(input => {
    const declaration = decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(input.declaration));
    const operation = catalog.operations.find(candidate => candidate.id === declaration.operationId);
    if (!operation) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
    const { nativePermissionIds, ...rootDeclaration } = declaration;
    const nativeChildren = input.nativeChildren === undefined ? undefined : decodePublicInvocationNativeChildren(JSON.stringify(input.nativeChildren));
    const selectedIds = nativeChildren?.map(child => child.permission.id).sort() ?? [];
    if (canonicalJsonV1String(nativePermissionIds ?? []) !== canonicalJsonV1String(selectedIds)) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
    const content = { ...rootDeclaration, ...(nativeChildren ? { nativeChildren } : {}), apiVersion: 'archimancy.public-invocation-policy/v2',
      application: catalog.application, catalogRevision: catalog.revision, catalogDigest: catalog.digest,
      operationVersion: operation.version, policyRevision: input.policyRevision, origin: input.origin };
    const policy = decodePublicInvocationPolicyRecord(JSON.stringify({ ...content, policyDigest: digest(content) }));
    assertPublicInvocationPolicyCatalogProjection(policy, catalog);
    return policy;
  }).sort((left, right) => left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0);
  const content = { apiVersion: 'archimancy.public-invocation-policy-set/v2', application: catalog.application,
    catalogRevision: catalog.revision, catalogDigest: catalog.digest, policies };
  return decodePublicInvocationPolicySet(JSON.stringify({ ...content, policySetDigest: digest(content) }));
}
