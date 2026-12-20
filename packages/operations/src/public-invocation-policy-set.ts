import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { decodePublicInvocationPolicyRecord, publicInvocationPolicyDigest,
  type PublicInvocationPolicyRecord } from './public-invocation-policy-record.js';

/** Bounded complete publication DATA, not genuine compiled provenance or a grant. */
export interface PublicInvocationPolicySet {
  readonly apiVersion: 'archimancy.public-invocation-policy-set/v2';
  readonly application: string;
  readonly catalogRevision: string;
  readonly catalogDigest: string;
  readonly policySetDigest: string;
  readonly policies: readonly PublicInvocationPolicyRecord[];
}
export const publicInvocationPolicySetLimits = Object.freeze({ maximumPolicies: 256, maximumBytes: 2_097_152 });
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
const contentDigest = (value: unknown): string => `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;
const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;

export function decodePublicInvocationPolicySet(encoded: string): PublicInvocationPolicySet {
  if (typeof encoded !== 'string' || encoded.length > publicInvocationPolicySetLimits.maximumBytes
    || new TextEncoder().encode(encoded).byteLength > publicInvocationPolicySetLimits.maximumBytes) return unavailable();
  let parsed: unknown;
  try { parsed = JSON.parse(encoded); } catch { return unavailable(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable();
  const row = Object.fromEntries(Object.entries(parsed));
  const names = ['apiVersion', 'application', 'catalogRevision', 'catalogDigest', 'policySetDigest', 'policies'];
  if (Object.keys(row).length !== names.length || Object.keys(row).some(key => !names.includes(key))
    || row.apiVersion !== 'archimancy.public-invocation-policy-set/v2' || !Array.isArray(row.policies)
    || row.policies.length < 1 || row.policies.length > publicInvocationPolicySetLimits.maximumPolicies) return unavailable();
  const policies = row.policies.map(policy => {
    let encodedPolicy: string;
    try { encodedPolicy = JSON.stringify(policy); } catch { return unavailable(); }
    return decodePublicInvocationPolicyRecord(encodedPolicy);
  }).sort((left, right) => compare(left.operationId, right.operationId));
  const first = policies[0];
  if (!first || first.application !== row.application || first.catalogRevision !== row.catalogRevision
    || first.catalogDigest !== row.catalogDigest || new Set(policies.map(policy => policy.operationId)).size !== policies.length
    || policies.some(policy => policy.application !== first.application || policy.catalogRevision !== first.catalogRevision
      || policy.catalogDigest !== first.catalogDigest)) return unavailable();
  if (new Set(policies.filter(policy => policy.enabled)
    .map(policy => canonicalJsonV1String(policy.budgets.application))).size > 1) return unavailable();
  const content = { apiVersion: 'archimancy.public-invocation-policy-set/v2', application: first.application,
    catalogRevision: first.catalogRevision, catalogDigest: first.catalogDigest, policies };
  const policySetDigest = publicInvocationPolicyDigest(row.policySetDigest);
  if (contentDigest(content) !== policySetDigest) return unavailable();
  return Object.freeze({ ...content, apiVersion: 'archimancy.public-invocation-policy-set/v2',
    policySetDigest, policies: Object.freeze(policies) });
}

/** Capture bounded CAS DATA before any driver await. Extra/duplicate operation
 * coordinates cannot widen a set's membership or manufacture publication rights. */
export function decodePublicInvocationPreviousDigests(encoded: string | undefined,
  policies: readonly PublicInvocationPolicyRecord[]): ReadonlyMap<string, string> {
  if (encoded === undefined) return new Map();
  if (typeof encoded !== 'string' || encoded.length > 131_072
    || new TextEncoder().encode(encoded).byteLength > 131_072) return unavailable();
  let parsed: unknown;
  try { parsed = JSON.parse(encoded); } catch { return unavailable(); }
  if (!Array.isArray(parsed) || parsed.length > policies.length) return unavailable();
  const ids = new Set(policies.map(policy => policy.operationId)), previous = new Map<string, string>();
  for (const value of parsed) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
    const row = Object.fromEntries(Object.entries(value));
    if (Object.keys(row).sort().join(',') !== 'operationId,policyDigest' || typeof row.operationId !== 'string'
      || !ids.has(row.operationId) || previous.has(row.operationId)) return unavailable();
    previous.set(row.operationId, publicInvocationPolicyDigest(row.policyDigest));
  }
  return previous;
}
