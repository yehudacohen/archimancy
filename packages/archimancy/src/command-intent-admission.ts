import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationAuthorizationReceipt } from '@archimancy/core';
import { applicationCommandScope } from './command-runtime-contract.js';
import type { ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';

export interface ApplicationCommandIntent {
  readonly model: string;
  readonly targetKey: string;
  readonly idempotencyKey: string;
}

export class ApplicationCommandIntentScopeConflictError extends Error {
  override readonly name = 'ApplicationCommandIntentScopeConflictError';
  constructor() {
    super('Application command intent conflicts with retained admission evidence.');
  }
}

export function commandIntentKey(
  bindingId: string,
  receipt: {
    readonly application: string;
    readonly principal: { readonly id: string; readonly kind: string; readonly identity: unknown };
  },
  intent: ApplicationCommandIntent,
): string {
  const principal = receipt.principal;
  return createHash('sha256').update(canonicalJsonV1String({
    version: 1, application: receipt.application, bindingId,
    model: intent.model, targetKey: intent.targetKey, idempotencyKey: intent.idempotencyKey,
    principal: { id: principal.id, kind: principal.kind, identity: principal.identity },
  })).digest('hex');
}

/** Must run in the same transaction as the admission INSERT carrying its returned key. */
export async function validateCommandIntentScope(
  transaction: ApplicationPostgresTransactionSql,
  bindingId: string,
  scope: string,
  receipt: ApplicationAuthorizationReceipt,
  intent: ApplicationCommandIntent,
): Promise<string> {
  const principal = receipt.principal;
  const key = commandIntentKey(bindingId, receipt, intent);
  // The stable lock serializes competing context scopes before either can publish.
  await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`command-intent:${key}`]);
  const conflicts = await transaction.unsafe(`
SELECT 1 AS conflict FROM archimancy_command_admissions
WHERE intent_key = $1 AND scope <> $2
UNION ALL
SELECT 1 AS conflict FROM archimancy_command_inbox
WHERE binding_id = $3 AND model = $4 AND target_key = $5 AND idempotency_key = $6
  AND scope <> $2
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'application' = $7
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'id' = $8
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'kind' = $9
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->'identity' = $10::jsonb
LIMIT 1`, [key, scope, bindingId, intent.model, intent.targetKey, intent.idempotencyKey,
    receipt.application, principal.id, principal.kind, transaction.json(principal.identity)]);
  if (conflicts.length > 0) throw new ApplicationCommandIntentScopeConflictError();
  // Before an old admitted message reaches the inbox, its scope and receipt are
  // the only retained intent evidence. Reconstruct the candidate's historical
  // scope instead of treating all pending commands by this principal as conflicts.
  // The partial index archimancy_command_admissions_legacy_intent_null keeps this
  // O(legacy-null rows) and rows already in archimancy_command_inbox were checked above.
  const pending = await transaction.unsafe(`
SELECT scope, (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'trustedContextDigest' AS context_digest
FROM archimancy_command_admissions
WHERE intent_key IS NULL AND binding_id = $1 AND scope <> $2
  AND (idempotency_key IS NULL OR idempotency_key = $7)
  AND NOT EXISTS (SELECT 1 FROM archimancy_command_inbox inbox WHERE inbox.scope = archimancy_command_admissions.scope)
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'application' = $3
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'id' = $4
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'kind' = $5
  AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->'identity' = $6::jsonb`,
  [bindingId, scope, receipt.application, principal.id, principal.kind, transaction.json(principal.identity), intent.idempotencyKey]);
  for (const prior of pending) {
    if (typeof prior.context_digest !== 'string' || !prior.context_digest.trim()) {
      throw new ApplicationCommandIntentScopeConflictError();
    }
    if (prior.scope === applicationCommandScope(bindingId, intent.model, intent.targetKey, intent.idempotencyKey, prior.context_digest)) {
      throw new ApplicationCommandIntentScopeConflictError();
    }
  }
  return key;
}
