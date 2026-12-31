// typecast-file-boundary: Canonical durable authorization evidence is normalized at the JSON boundary.
import { canonicalJsonV1String, type ApplicationAuthorizationReceipt } from '@archimancy/core';
import { type ApplicationCommandIntent, ApplicationCommandIntentScopeConflictError, validateCommandIntentScope } from './command-intent-admission.js';
import type { ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';

export class ApplicationCommandAdmissionConflictError extends Error {
  override readonly name = 'ApplicationCommandAdmissionConflictError';
}

/** A caller reused an idempotency key for a different request. */
export class ApplicationIdempotencyKeyReuseError extends ApplicationCommandAdmissionConflictError {
  constructor(readonly idempotencyKey: string) {
    super(`Idempotency key ${idempotencyKey} was already used for a different request.`);
  }
}

export async function persistCommandAuthorizationAdmission(
  transaction: ApplicationPostgresTransactionSql,
  bindingId: string,
  command: { readonly name: string; readonly version: string },
  message: { readonly id: string; readonly authorizationReceipt?: ApplicationAuthorizationReceipt },
  scope: string,
  intent?: ApplicationCommandIntent,
  /** Digest of the caller's request that owns the idempotency key, when a request admits this command. */
  requestDigest?: string,
): Promise<void> {
  if (!message.authorizationReceipt) return;
  if (message.authorizationReceipt.authorizationUse === 'result-read') {
    throw new Error('archimancy-command-writer-authorization-required');
  }
  let intentKey: string | undefined;
  try {
    if (intent) intentKey = await validateCommandIntentScope(transaction, bindingId, scope, message.authorizationReceipt, intent);
  } catch (error) {
    if (error instanceof ApplicationCommandIntentScopeConflictError) throw new ApplicationCommandAdmissionConflictError(error.message);
    throw error;
  }
  const commandName = `${command.name}.${command.version}`;
  const admitted = await admitDurableCommand(transaction, {
    scope,
    command: commandName,
    bindingId,
    commandId: message.id,
    receipt: JSON.parse(JSON.stringify(message.authorizationReceipt)),
    intentKey: intentKey ?? null,
    idempotencyKey: intent?.idempotencyKey ?? null,
    requestDigest: requestDigest ?? null,
  }, existing => existing.command === commandName
    && existing.binding_id === bindingId
    && existing.command_id === message.id
    && sameDurableCommandAuthorizationEvidence(existing.authorization_receipt, message.authorizationReceipt));
  if (!admitted) {
    throw new ApplicationCommandAdmissionConflictError(`archimancy-command-admission-conflict: Durable command ${scope} has different authorization evidence.`);
  }
}

export interface DurableCommandAdmissionRow {
  readonly scope: string;
  readonly command: string;
  readonly bindingId: string;
  readonly commandId: string;
  readonly receipt: unknown;
  readonly intentKey: string | null;
  readonly idempotencyKey: string | null;
  readonly requestDigest?: string | null;
}

/**
 * Records a durable command admission once per scope. The admissions table is
 * partitioned by admission time, so the scope is held unique by this
 * per-scope transaction lock rather than by an index: a second admission of
 * the same scope adopts the first when `matches` accepts its evidence.
 */
export async function admitDurableCommand(
  transaction: ApplicationPostgresTransactionSql,
  row: DurableCommandAdmissionRow,
  matches: (existing: Readonly<Record<string, unknown>>) => boolean,
): Promise<boolean> {
  await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`command-admission:${row.scope}`]);
  const existingRows = await transaction.unsafe(
    `SELECT command, binding_id, command_id, authorization_receipt, idempotency_key
FROM archimancy_command_admissions
WHERE scope = $1
LIMIT 1
FOR UPDATE`,
    [row.scope],
  );
  const receipt = transaction.json(row.receipt);
  const existing = existingRows[0];
  if (!existing) {
    await transaction.unsafe(
      `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, intent_key, idempotency_key, request_digest)
VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
      [row.scope, row.command, row.bindingId, row.commandId, receipt, row.intentKey, row.idempotencyKey, row.requestDigest ?? null],
    );
    return true;
  }
  if (!matches(existing)) return false;
  await transaction.unsafe(
    'UPDATE archimancy_command_admissions SET authorization_receipt = $2::jsonb, intent_key = COALESCE(intent_key, $3), idempotency_key = COALESCE(idempotency_key, $4), request_digest = COALESCE(request_digest, $5) WHERE scope = $1',
    [row.scope, receipt, row.intentKey, row.idempotencyKey, row.requestDigest ?? null],
  );
  return true;
}

export function sameDurableCommandAuthorizationEvidence(left: unknown, right: unknown): boolean {
  let normalizedLeft = left;
  if (typeof left === 'string') {
    try {
      normalizedLeft = JSON.parse(left);
    } catch {
      return false;
    }
  }
  // Compare the JSON value that is actually persisted, not an unversioned
  // object printer that treats an optional undefined field as stored data.
  // The original ownership/grant/context evidence remains significant.
  const leftEvidence = canonicalDurableAuthorizationEvidence(normalizedLeft);
  const rightEvidence = canonicalDurableAuthorizationEvidence(right);
  return leftEvidence !== undefined && leftEvidence === rightEvidence;
}

function durableCommandAuthorizationEvidence(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const {
    // Receipt IDs and admission timestamps identify individual authorization
    // evaluations, not their authority evidence. A retry-stable durable
    // command may legitimately be reauthorized after process or transport
    // recovery and must still adopt its prior result.
    id: _id,
    admittedAt: _admittedAt,
    principal,
    ...evidence
  } = value as Readonly<Record<string, unknown>>;
  if (!principal || typeof principal !== 'object' || Array.isArray(principal)) {
    return evidence;
  }
  const {
    admittedAt: _principalAdmittedAt,
    ...principalEvidence
  } = principal as Readonly<Record<string, unknown>>;
  if (principalEvidence.kind === 'execution') return executionAttemptEvidence(evidence, principalEvidence);
  if (principalEvidence.kind === 'anonymous') return anonymousIntakeEvidence(evidence, principalEvidence);
  return {
    ...evidence,
    principal: principalEvidence,
  };
}

/**
 * A managed execution (workflow step, actor turn, agent run) is re-admitted on
 * every attempt with a new attempt number, deadline and attempt-scoped
 * principal id, and a rolling deploy or unrelated grant change between retries
 * advances `authorityRevision` and `catalogRevision`. A retried attempt of the
 * same execution must adopt the durable command its earlier attempt admitted,
 * so those per-attempt and deployment-revision fields are not evidence.
 *
 * Security invariants preserved:
 * - Revocation and downgrade are enforced when the retry is freshly authorized
 *   or revalidated before admission adoption runs.
 * - Execution identity, workload/service identity, causal principal, bindings,
 *   cancellation revision, operation/version, matched permissions and grants,
 *   target, scope evidence, trusted context digest, and input digest all remain
 *   compared fail-closed.
 * - Human/machine principals remain strictly bound to their recorded
 *   `authorityRevision` and `catalogRevision`.
 */
function executionAttemptEvidence(
  receipt: Readonly<Record<string, unknown>>,
  principal: Readonly<Record<string, unknown>>,
): unknown {
  const {
    executionPrincipalId: _attemptPrincipal,
    expiresAt: _attemptExpiry,
    authorityRevision: _receiptAuthorityRevision,
    catalogRevision: _receiptCatalogRevision,
    ...evidence
  } = receipt;
  const {
    id: _attemptId,
    attempt: _attempt,
    deadline: _deadline,
    expiresAt: _expiresAt,
    effectiveAuthority: _effectiveAuthority,
    authorityRevision: _principalAuthorityRevision,
    catalogRevision: _principalCatalogRevision,
    ...execution
  } = principal;
  return { ...evidence, principal: execution };
}

/**
 * Every anonymous intake admission of one operation carries the same
 * principal; only its lifetime and authority revision differ between a
 * submission and its replay.
 * The operation, catalog, context, target and input digest stay evidence, so a
 * replay with different input still conflicts.
 */
function anonymousIntakeEvidence(
  receipt: Readonly<Record<string, unknown>>,
  principal: Readonly<Record<string, unknown>>,
): unknown {
  // No grant or role decides an anonymous intake, so the authority revision is not evidence either.
  const { expiresAt: _receiptExpiry, authorityRevision: _receiptRevision, ...evidence } = receipt;
  const { expiresAt: _principalExpiry, authorityRevision: _principalRevision, ...anonymous } = principal;
  return { ...evidence, principal: anonymous };
}

function canonicalDurableAuthorizationEvidence(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  try {
    const encoded = JSON.stringify(durableCommandAuthorizationEvidence(value));
    if (encoded === undefined) return undefined;
    return canonicalJsonV1String(JSON.parse(encoded));
  } catch {
    // Malformed/unserializable evidence cannot authorize adoption of a
    // retained admission. Do not guess at a partial representation.
    return undefined;
  }
}
