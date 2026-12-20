import { canonicalJsonV1String } from '@archimancy/core';
import { applicationPublicInvocationOriginalKeyV2 } from '@archimancy/core/admission';
import type { PublicInvocationPolicyContract } from './public-invocation-policy-contract.js';
import { chargePublicInvocationCapacity, decodePublicInvocationCapacityState, initialPublicInvocationCapacityState,
  publicInvocationCapacityKey, type PublicInvocationCapacityState } from './public-invocation-capacity-state.js';

interface Sql { unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>; }
const kind = 'public-invocation-capacity-v2';
const originalKind = 'public-invocation-original-v2';
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_CAPACITY_UNAVAILABLE'); };
async function stored(sql: Sql, application: string, operationId: string | null): Promise<{ readonly encoded: string; readonly state: PublicInvocationCapacityState } | undefined> {
  const key = publicInvocationCapacityKey(application, operationId);
  const rows = await sql.unsafe('SELECT document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3', [application, kind, key]);
  if (rows.length === 0) return undefined;
  const field = rows.length === 1 && rows[0] ? Object.getOwnPropertyDescriptor(rows[0], 'document') : undefined;
  const encoded: unknown = field && 'value' in field ? field.value : undefined;
  if (typeof encoded !== 'string') return unavailable();
  return Object.freeze({ encoded, state: decodePublicInvocationCapacityState(encoded, application, operationId) });
}

/** Private deployment participant, NO begin/commit/lock/fallback of its own.
 * Owning existing publisher MUST hold catalog THEN application authority lock.
 * Initialize only proved fresh namespaces; missing retained state never means
 * zero. An old public policy/original requires explicit retained migration.
 * This writes counter DATA in the existing authority table, never a permission
 * or public policy. Retained rows are not reset on re-publication/revision. */
export async function preparePublicInvocationCapacity(
  sql: Sql, application: string, operationIds: readonly string[], existingPolicyIds: readonly string[],
): Promise<void> {
  if (operationIds.length < 1 || operationIds.length > 256 || existingPolicyIds.length > 256
    || new Set(operationIds).size !== operationIds.length || new Set(existingPolicyIds).size !== existingPolicyIds.length) return unavailable();
  for (const id of [...operationIds, ...existingPolicyIds]) applicationPublicInvocationOriginalKeyV2(application, id, 'capacity-validation');
  const plans: { readonly operationId: string | null; readonly encoded: string }[] = [];
  const applicationState = await stored(sql, application, null);
  if (!applicationState) {
    if (existingPolicyIds.length > 0) return unavailable();
    const retained = await sql.unsafe('SELECT id FROM archimancy_authority_records WHERE application = $1 AND kind IN ($2, $3) LIMIT 1', [application, kind, originalKind]);
    if (retained.length !== 0) return unavailable();
    plans.push({ operationId: null, encoded: canonicalJsonV1String(initialPublicInvocationCapacityState(application, null)) });
  }
  for (const operationId of operationIds) {
    if (await stored(sql, application, operationId)) continue;
    if (existingPolicyIds.includes(operationId)) return unavailable();
    const originals = await sql.unsafe("SELECT id FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND document->>'operationId' = $3 LIMIT 1", [application, originalKind, operationId]);
    if (originals.length !== 0) return unavailable();
    plans.push({ operationId, encoded: canonicalJsonV1String(initialPublicInvocationCapacityState(application, operationId)) });
  }
  // Every read/validation precedes the first write. Any later error must fail
  // the REAL outer transaction; a caller cannot catch it and commit a prefix.
  for (const plan of plans) {
    const key = publicInvocationCapacityKey(application, plan.operationId);
    const rows = await sql.unsafe(`INSERT INTO archimancy_authority_records (application, kind, id, document, updated_at)
      VALUES ($1, $2, $3, $4::text::jsonb, now()) ON CONFLICT (application, kind, id) DO NOTHING RETURNING id`,
      [application, kind, key, plan.encoded]);
    if (rows.length !== 1 || rows[0]?.id !== key) return unavailable();
  }
}

/** Private SAME-transaction activity participant. Both existing rows must
 * exist and validate; compute BOTH transitions before writing either. Whole
 * document CAS + owning application lock prevents version/window reset and
 * lost updates. Any error must taint/rollback the original outer owner.
 *
 * The caller MUST obtain SQL time itself, prove current policy + absent stable
 * original and commit the original/business/terminal in this same transaction.
 * This function accepts DATA, not proof. It cannot independently bound queued
 * ingress, failed attempts, cancellation, a hung driver or unknown custody. */
export async function chargePublicInvocationCapacityInTransaction(
  sql: Sql, application: string, operationId: string, budgets: PublicInvocationPolicyContract['budgets'], nowUnixMs: number,
): Promise<void> {
  const applicationState = await stored(sql, application, null), operationState = await stored(sql, application, operationId);
  if (!applicationState || !operationState) return unavailable();
  const appNext = chargePublicInvocationCapacity(applicationState.state, budgets.application, nowUnixMs);
  const opNext = chargePublicInvocationCapacity(operationState.state, budgets.operation, nowUnixMs);
  for (const [before, after] of [[applicationState, appNext], [operationState, opNext]] as const) {
    const key = publicInvocationCapacityKey(application, before.state.operationId);
    const rows = await sql.unsafe(`UPDATE archimancy_authority_records SET document = $4::text::jsonb, updated_at = now()
      WHERE application = $1 AND kind = $2 AND id = $3 AND document = $5::text::jsonb RETURNING id`,
      [application, kind, key, after.encoded, before.encoded]);
    if (rows.length !== 1 || rows[0]?.id !== key) return unavailable();
  }
}
