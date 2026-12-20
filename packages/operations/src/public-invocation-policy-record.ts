import { assertPublicInvocationNativeChildrenCatalog } from './public-invocation-native-child.js';
import { createHash } from 'node:crypto';
import { decodePublicInvocationPolicyContract, type PublicInvocationPolicyContract } from './public-invocation-policy-contract.js';
import { canonicalJsonV1String, validateApplicationOperationCatalog, type ApplicationOperationCatalog } from '@archimancy/core';
import { decodeApplicationPublicInvocationDataV2 } from '@archimancy/core/admission';

/** Package-private compiled policy DATA. A parsed record/hash is not a grant,
 * a genuine compiler producer, or permission to call a publication factory. */
export interface PublicInvocationPolicyRecord extends PublicInvocationPolicyContract {
  readonly apiVersion: 'archimancy.public-invocation-policy/v2';
  readonly application: string;
  readonly catalogRevision: string;
  readonly catalogDigest: string;
  readonly policyDigest: string;
  readonly operationId: string;
  readonly operationVersion: string;
  readonly policyRevision: string;
  readonly origin: string;
  readonly allowLoopbackHttp: boolean;
  readonly enabled: boolean;
  readonly maximumLifetimeMs: number;
}
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
export function publicInvocationPolicyDigest(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) return unavailable();
  return value;
}

export function decodePublicInvocationPolicyRecord(encoded: string, expectedDigest?: string): PublicInvocationPolicyRecord {
  if (typeof encoded !== 'string' || encoded.length > 8_192
    || new TextEncoder().encode(encoded).byteLength > 8_192) return unavailable();
  let parsed: unknown;
  try { parsed = JSON.parse(encoded); } catch { return unavailable(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable();
  const fields = ['apiVersion', 'application', 'catalogRevision', 'catalogDigest', 'policyDigest',
    'operationId', 'operationVersion', 'policyRevision', 'origin', 'allowLoopbackHttp', 'enabled', 'maximumLifetimeMs',
    'transport', 'credentialHandling', 'budgets', 'replay', 'resultVisibility', 'effects'];
  const row: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
  if (fields.some(key => !Object.hasOwn(row, key)) || Object.keys(row).some(key => !fields.includes(key) && key !== 'nativeChildren')
    || row.apiVersion !== 'archimancy.public-invocation-policy/v2' || typeof row.enabled !== 'boolean'
    || typeof row.allowLoopbackHttp !== 'boolean' || typeof row.maximumLifetimeMs !== 'number'
    || !Number.isSafeInteger(row.maximumLifetimeMs) || row.maximumLifetimeMs < 1 || row.maximumLifetimeMs > 60_000) return unavailable();
  const contract = decodePublicInvocationPolicyContract(JSON.stringify({ transport: row.transport,
    credentialHandling: row.credentialHandling, budgets: row.budgets, replay: row.replay,
    resultVisibility: row.resultVisibility, effects: row.effects,
    ...(Object.hasOwn(row, 'nativeChildren') ? { nativeChildren: row.nativeChildren } : {}) }), row.maximumLifetimeMs);
  if (Object.hasOwn(row, 'nativeChildren')
    && canonicalJsonV1String(contract.nativeChildren) !== canonicalJsonV1String(row.nativeChildren)) return unavailable();
  const policyDigest = publicInvocationPolicyDigest(row.policyDigest);
  const catalogDigest = publicInvocationPolicyDigest(row.catalogDigest);
  const content = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'policyDigest'));
  if (`sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}` !== policyDigest
    || (expectedDigest !== undefined && publicInvocationPolicyDigest(expectedDigest) !== policyDigest)) return unavailable();
  // Closed existing receipt grammar checks textual coordinates. Neutral DATA
  // is not stored/issued as a receipt and contains no actual authority proof.
  const checked = decodeApplicationPublicInvocationDataV2(JSON.stringify({
    apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
    receiptId: '00000000-0000-0000-0000-000000000000', application: row.application,
    operationId: row.operationId, operationVersion: row.operationVersion, catalogRevision: row.catalogRevision,
    authorityRevision: 'validation', policyRevision: row.policyRevision, origin: row.origin,
    inputDigest: `sha256:${'0'.repeat(64)}`, idempotencyKey: 'validation',
    issuedAtUnixMs: 0, expiresAtUnixMs: row.maximumLifetimeMs, deadlineUnixMs: row.maximumLifetimeMs,
  }));
  const origin = new URL(checked.origin);
  if (origin.protocol !== 'https:' && !(row.allowLoopbackHttp && origin.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) return unavailable();
  return Object.freeze({ ...contract, apiVersion: 'archimancy.public-invocation-policy/v2',
    application: checked.application, operationId: checked.operationId, operationVersion: checked.operationVersion,
    catalogRevision: checked.catalogRevision, catalogDigest, policyDigest, policyRevision: checked.policyRevision,
    origin: checked.origin, allowLoopbackHttp: row.allowLoopbackHttp, enabled: row.enabled,
    maximumLifetimeMs: row.maximumLifetimeMs });
}

export function assertPublicInvocationPolicyCatalogProjection(policy: PublicInvocationPolicyRecord, catalog: ApplicationOperationCatalog): void {
  if (catalog.application !== policy.application
    || catalog.revision !== policy.catalogRevision || catalog.digest !== policy.catalogDigest
    || validateApplicationOperationCatalog(catalog).length !== 0) unavailable();
  assertPublicInvocationNativeChildrenCatalog(policy.nativeChildren, catalog);
  const operation = catalog.operations.find(candidate => candidate.id === policy.operationId);
  if (operation?.kind !== 'http.route' || operation.version !== policy.operationVersion
    || operation.authority.classification !== 'public' || operation.authority.anonymousAccess !== undefined
    || !['admission', 'execution', 'pre-commit'].every(point => operation.authority.checks.some(value => value === point))
    || !operation.transports.some(value => value.transport === 'http' && value.route?.method === 'POST')) unavailable();
}

/** Publication continues to require the actual active catalog under its locks.
 * A successful proposed-catalog DATA projection never activates it. */
export function assertPublicInvocationPolicyCatalog(policy: PublicInvocationPolicyRecord, catalog: ApplicationOperationCatalog): void {
  if (catalog.state !== 'active') unavailable();
  assertPublicInvocationPolicyCatalogProjection(policy, catalog);
}
