import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationRequestAdmission, type ApplicationRequestIdentityEvidence } from '@archimancy/core';
import type { ApplicationOperationAuthorityRuntime } from './runtime.js';

/** Admit verified provider facts through the current canonical application authority. */
export async function admitApplicationProviderIdentityEvidence(
  evidence: ApplicationRequestIdentityEvidence,
  authority: Pick<ApplicationOperationAuthorityRuntime, 'admitPrincipal'>,
  trustedContextDigest?: string,
  options: { readonly audience?: readonly string[]; readonly now?: Date } = {},
): Promise<ApplicationRequestAdmission> {
  const invalid = () => new Error('Application identity provider returned invalid evidence.');
  if (evidence?.kind !== 'provider-identity-evidence'
    || !evidence.trustedContext || typeof evidence.trustedContext !== 'object' || Array.isArray(evidence.trustedContext)
    || !evidence.principal || typeof evidence.principal !== 'object'
    || !authority || typeof authority.admitPrincipal !== 'function') throw invalid();
  const contextDigest = trustedContextDigest
    ?? `sha256:${createHash('sha256').update(canonicalJsonV1String(evidence.trustedContext)).digest('hex')}`;
  if (typeof contextDigest !== 'string' || !contextDigest.trim()) throw invalid();
  const principal = evidence.principal;
  if (!principal.identity || typeof principal.identity !== 'object'
    || !['human', 'service', 'workload', 'oauth-client', 'mcp-client', 'external'].includes(principal.kind)
    || principal.identity.kind !== principal.kind) throw invalid();
  for (const value of [principal.id, principal.identity.id, principal.identity.issuer,
    principal.identity.subject, principal.authenticationMethod]) {
    if (typeof value !== 'string' || !value.trim()) throw invalid();
  }
  for (const forbidden of ['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest',
    'executionId', 'executionContext', 'authorizationReceipt']) {
    if (Object.hasOwn(principal, forbidden)) throw invalid();
  }
  for (const values of [principal.audience, ...(principal.roles ? [principal.roles] : [])]) {
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())) throw invalid();
  }
  if (principal.expiresAt !== undefined
    && (!Number.isFinite(Date.parse(principal.expiresAt))
      || Date.parse(principal.expiresAt) <= (options.now ?? new Date()).getTime())) throw invalid();
  // Copy only the provider evidence contract. Framework-managed fields never
  // cross this boundary, even when JavaScript callers bypass static typing.
  const admitted = await authority.admitPrincipal({
    id: principal.id,
    identity: principal.identity,
    kind: principal.kind,
    authenticationMethod: principal.authenticationMethod,
    audience: options.audience ?? principal.audience,
    ...(principal.roles ? { roles: principal.roles } : {}),
    ...(principal.attributes ? { attributes: principal.attributes } : {}),
    ...(principal.expiresAt ? { expiresAt: principal.expiresAt } : {}),
    ...(principal.sessionId ? { sessionId: principal.sessionId } : {}),
    ...(principal.clientId ? { clientId: principal.clientId } : {}),
    ...(principal.flowId ? { flowId: principal.flowId } : {}),
  }, contextDigest);
  return { principal: admitted, trustedContext: evidence.trustedContext };
}
