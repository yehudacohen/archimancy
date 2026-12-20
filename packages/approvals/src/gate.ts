// typecast-file-boundary: rows come back from SQL as unknown records and are read field by field.
import { createHash, randomBytes } from 'node:crypto';
import {
  type ApplicationApprovalDecisions,
  type ApplicationApprovalEvidence,
  type ApplicationApprovalPreviewField,
  type ApplicationApprovalReviewView,
  ApplicationApprovalRefusedError,
  ApplicationApprovalRequiredError,
  type ApplicationOperationApprovalGate,
  type ApplicationOperationApprovalPolicy,
  applicationApprovalExpiryMs,
  canonicalJsonV1String,
  isApplicationApprovalState,
  type JsonObject,
  type JsonValue,
} from '@archimancy/core';

/** The one SQL call the gate needs; postgres.js `sql.unsafe` satisfies it. */
export interface ApplicationApprovalSql {
  unsafe(query: string, parameters?: readonly unknown[]): PromiseLike<readonly Record<string, unknown>[]>;
}

export interface ApplicationApprovalGateOptions {
  readonly sql: ApplicationApprovalSql;
  /**
   * Base of the approval pages; a review opens at `<base>/<review id>`. An
   * absolute http(s) URL, or a path resolved against the origin of the
   * request that reached the placement.
   */
  readonly approvalsBaseUrl: string;
  /** Only placements with standing-eligible operations need the standing policy and usage tables. */
  readonly standing?: true;
  /** Recorded on each review row. */
  readonly authorityRevision?: string;
  readonly clock?: () => Date;
}

export interface ApplicationApprovalCreateReviewRequest {
  readonly operation: {
    readonly id: string;
    readonly name: string;
    readonly approval: ApplicationOperationApprovalPolicy;
  };
  readonly requester: {
    readonly principalId: string;
    readonly identityId: string;
    readonly subject: string;
    readonly clientId?: string;
  };
  readonly inputDigest: string;
  readonly preview?: readonly ApplicationApprovalPreviewField[];
  readonly origin?: string;
  readonly responseSchema?: JsonObject;
  readonly suspendedAttemptId?: string;
}

export interface ApplicationApprovalCreatedReview {
  readonly id: string;
  readonly url: string;
  readonly review: ApplicationApprovalReviewView;
}

export interface ApplicationApprovalGate extends ApplicationOperationApprovalGate, ApplicationApprovalDecisions {
  /** Fails when the review table lacks the call-approval columns. */
  prepare(): Promise<void>;
  /** Opens a pending review directly (with optional structured `responseSchema` and `suspendedAttemptId`) without throwing. */
  createReview(request: ApplicationApprovalCreateReviewRequest): Promise<ApplicationApprovalCreatedReview>;
}

export type ApplicationApprovalResponseValidationResult =
  | { readonly ok: true; readonly value: JsonValue; readonly digest: `sha256:${string}` }
  | { readonly ok: false; readonly reason: string };

export class ApplicationApprovalResponseInvalidError extends Error {
  readonly code = 'APPROVAL_RESPONSE_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'ApplicationApprovalResponseInvalidError';
  }
}

export class ApplicationApprovalReplayConflictError extends Error {
  readonly code = 'APPROVAL_RESPONSE_REPLAY_CONFLICT';
  readonly expectedDigest: `sha256:${string}`;
  readonly actualDigest?: `sha256:${string}`;

  constructor(
    message: string,
    digests: { readonly expectedDigest: `sha256:${string}`; readonly actualDigest?: `sha256:${string}` },
  ) {
    super(message);
    this.name = 'ApplicationApprovalReplayConflictError';
    this.expectedDigest = digests.expectedDigest;
    if (digests.actualDigest !== undefined) {
      this.actualDigest = digests.actualDigest;
    }
  }
}

const MAX_RESPONSE_SCHEMA_BYTES = 32_768;
const MAX_RESPONSE_PAYLOAD_BYTES = 65_536;
const MAX_SCHEMA_DEPTH = 12;
const MAX_PAYLOAD_DEPTH = 16;
const MAX_PATTERN_LENGTH = 256;
const ALLOWED_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const ALLOWED_SCHEMA_KEYWORDS = new Set([
  '$schema',
  'title',
  'description',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'enum',
  'const',
  'anyOf',
  'oneOf',
  'pattern',
  'format',
  'default',
]);
const sha256DigestPattern = /^sha256:[a-f0-9]{64}$/u;

/** Computes the deterministic canonical-JSON SHA-256 digest (`sha256:<hex>`) of a structured response payload. */
export function computeApplicationApprovalResponseDigest(payload: JsonValue): `sha256:${string}` {
  const canonical = canonicalJsonV1String(payload);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_RESPONSE_PAYLOAD_BYTES) {
    throw new ApplicationApprovalResponseInvalidError(
      `Approval response payload exceeds the ${MAX_RESPONSE_PAYLOAD_BYTES}-byte limit.`,
    );
  }
  const hex = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

/** Validates and canonicalizes a caller-declared structured approval response JSON Schema fail-closed. */
export function validateApplicationApprovalResponseSchema(schema: unknown): JsonObject {
  const parsed = cloneJsonValue(schema, 'Approval responseSchema');
  if (!isPlainJsonObject(parsed)) {
    throw new ApplicationApprovalResponseInvalidError('Approval responseSchema must be a plain JSON Schema object.');
  }
  const canonical = canonicalJsonV1String(parsed);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_RESPONSE_SCHEMA_BYTES) {
    throw new ApplicationApprovalResponseInvalidError(
      `Approval responseSchema exceeds the ${MAX_RESPONSE_SCHEMA_BYTES}-byte limit.`,
    );
  }
  assertValidSchemaNode(parsed, '$', 0);
  return parsed;
}

/** Validates a human response payload against a declared JSON Schema and computes its content-addressed digest. */
export function validateApplicationApprovalResponsePayload(
  schema: JsonObject,
  payload: unknown,
): ApplicationApprovalResponseValidationResult {
  let normalizedSchema: JsonObject;
  try {
    normalizedSchema = validateApplicationApprovalResponseSchema(schema);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  let normalizedPayload: JsonValue;
  try {
    normalizedPayload = cloneJsonValue(payload, 'Approval responsePayload');
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const canonical = canonicalJsonV1String(normalizedPayload);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_RESPONSE_PAYLOAD_BYTES) {
    return {
      ok: false,
      reason: `Approval responsePayload exceeds the ${MAX_RESPONSE_PAYLOAD_BYTES}-byte limit.`,
    };
  }
  const error = validateValueAgainstSchema(normalizedSchema, normalizedPayload, '$', 0);
  if (error !== undefined) {
    return { ok: false, reason: error };
  }
  return {
    ok: true,
    value: normalizedPayload,
    digest: computeApplicationApprovalResponseDigest(normalizedPayload),
  };
}

const table = 'archimancy_approval_reviews';
const standingPolicies = 'archimancy_standing_approval_policies';
const standingUses = 'archimancy_standing_approval_uses';

/**
 * A Postgres approval gate over `archimancy_approval_reviews`. The first call
 * stores a pending review (requester, operation, input digest, expiry, and
 * optional structured `responseSchema` / `suspendedAttemptId`) and throws
 * `ApplicationApprovalRequiredError` naming `<base>/<review id>`. The retry
 * consumes an approved, unexpired, unused review of the same requester,
 * operation and input in one statement, so it runs at most once.
 */
export function createPostgresApplicationApprovalGate(options: ApplicationApprovalGateOptions): ApplicationApprovalGate {
  const pathOnly = options.approvalsBaseUrl.startsWith('/') && !options.approvalsBaseUrl.startsWith('//');
  const base = new URL(options.approvalsBaseUrl, pathOnly ? 'http://origin.invalid' : undefined);
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password || base.search || base.hash) {
    throw new TypeError('approvalsBaseUrl must be an http(s) URL or an absolute path, without credentials, query or fragment.');
  }
  const basePath = base.pathname.replace(/\/+$/u, '');
  const pageUrl = (id: string, origin: string | undefined) => {
    if (!pathOnly) return `${base.origin}${basePath}/${id}`;
    const resolved = origin === undefined ? undefined : new URL(origin);
    if (!resolved || (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') || resolved.origin !== origin) {
      throw new TypeError('A path-only approvals base needs the http(s) origin of the request that reached the placement.');
    }
    return `${resolved.origin}${basePath}/${id}`;
  };
  const now = () => options.clock?.() ?? new Date();
  const sql = options.sql;

  async function row(id: string): Promise<Record<string, unknown> | undefined> {
    const rows = await sql.unsafe(
      `SELECT id, operation_id, status, expires_at, decided_at, consumed_at, requested_by_identity_id, input_digest, evidence
         FROM ${table} WHERE id = $1 AND grant_request_id IS NULL`,
      [id],
    );
    return rows[0];
  }

  function view(record: Record<string, unknown>, at: Date): ApplicationApprovalReviewView {
    const evidence = jsonObject(record.evidence);
    const expiresAt = timestamp(record.expires_at);
    const status = String(record.status) as ApplicationApprovalReviewView['status'];
    const responseSchema = isPlainJsonObject(evidence.responseSchema) ? evidence.responseSchema : undefined;
    const responseDigest = validSha256Digest(evidence.responseDigest);
    const suspendedAttemptId = optionalNonEmptyBoundedString(evidence.suspendedAttemptId);
    const responderPrincipalId = optionalNonEmptyBoundedString(evidence.responderPrincipalId);
    const hasResponsePayload = Object.hasOwn(evidence, 'responsePayload') && evidence.responsePayload !== undefined;
    const responsePayload = hasResponsePayload ? safeJsonValue(evidence.responsePayload) : undefined;
    return {
      id: String(record.id),
      operationId: String(record.operation_id),
      operationName: typeof evidence.operationName === 'string' ? evidence.operationName : String(record.operation_id),
      message: typeof evidence.message === 'string' ? evidence.message : '',
      status: (status === 'pending' || (status === 'approved' && !record.consumed_at)) && Date.parse(expiresAt) <= at.getTime()
        ? 'expired' : status,
      expiresAt,
      consumed: record.consumed_at !== null && record.consumed_at !== undefined,
      ...(Array.isArray(evidence.preview) && evidence.preview.every(isPreviewField) ? { preview: evidence.preview } : {}),
      ...(responseSchema !== undefined ? { responseSchema } : {}),
      ...(responsePayload !== undefined ? { responsePayload } : {}),
      ...(responseDigest !== undefined ? { responseDigest } : {}),
      ...(suspendedAttemptId !== undefined ? { suspendedAttemptId } : {}),
      ...(responderPrincipalId !== undefined ? { responderPrincipalId } : {}),
    };
  }

  async function insertPendingReview(
    request: ApplicationApprovalCreateReviewRequest,
    at: Date,
  ): Promise<ApplicationApprovalCreatedReview> {
    const expiryMs = applicationApprovalExpiryMs(request.operation.approval.expiresIn);
    if (expiryMs === undefined) throw new TypeError(`Operation ${request.operation.id} has an invalid approval expiry.`);
    const validatedSchema = request.responseSchema !== undefined
      ? validateApplicationApprovalResponseSchema(request.responseSchema)
      : undefined;
    const suspendedAttemptId = request.suspendedAttemptId !== undefined
      ? requireNonEmptyBoundedString(request.suspendedAttemptId, 'suspendedAttemptId')
      : undefined;
    const id = randomBytes(24).toString('base64url');
    const url = pageUrl(id, request.origin);
    const expiresAt = new Date(at.getTime() + expiryMs).toISOString();
    const evidencePayload = {
      requesterSubject: request.requester.subject,
      ...(request.requester.clientId ? { requesterClientId: request.requester.clientId } : {}),
      operationName: request.operation.name,
      message: request.operation.approval.message,
      ...(request.preview ? { preview: request.preview } : {}),
      ...(validatedSchema !== undefined ? { responseSchema: validatedSchema } : {}),
      ...(suspendedAttemptId !== undefined ? { suspendedAttemptId } : {}),
    };
    const inserted = await sql.unsafe(
      `INSERT INTO ${table} (id, grant_request_id, principal_scope, requested_by_identity_id, operation_id, target,
         requested_scope, evidence, status, authority_revision, created_at, expires_at, input_digest)
       VALUES ($1, NULL, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb, 'pending', $8, $9, $10, $11)
       RETURNING id, operation_id, status, expires_at, decided_at, consumed_at, requested_by_identity_id, input_digest, evidence`,
      [
        id,
        request.requester.principalId,
        request.requester.identityId,
        request.operation.id,
        JSON.stringify({ kind: 'call' }),
        JSON.stringify({ kind: 'call' }),
        JSON.stringify(evidencePayload),
        options.authorityRevision ?? 'call-approval/v1',
        at.toISOString(),
        expiresAt,
        request.inputDigest,
      ],
    );
    const createdRow = inserted[0] ?? {
      id,
      operation_id: request.operation.id,
      status: 'pending',
      expires_at: expiresAt,
      decided_at: null,
      consumed_at: null,
      requested_by_identity_id: request.requester.identityId,
      input_digest: request.inputDigest,
      evidence: evidencePayload,
    };
    return {
      id,
      url,
      review: view(createdRow, at),
    };
  }

  async function consumeStanding(
    request: Parameters<ApplicationOperationApprovalGate['require']>[0],
    at: Date,
  ): Promise<ApplicationApprovalEvidence | undefined> {
    const { standingScope, requester, correlationId } = request;
    if (!options.standing || !standingScope || !request.operation.approval.standing
      || !Object.hasOwn(request.operation.approval.standing, standingScope) || !requester.clientId || !correlationId) return;
    const timestampNow = at.toISOString();
    const rows = await sql.unsafe(
      `WITH reserved AS (
         UPDATE ${standingPolicies}
            SET usage_day = $6, used_today = CASE WHEN usage_day = $6 THEN used_today + 1 ELSE 1 END
          WHERE principal_id = $1 AND identity_id = $2 AND client_id = $3 AND operation_id = $4 AND scope = $5
            AND revoked_at IS NULL AND granted_at <= $7 AND review_at > $7
            AND (usage_day IS DISTINCT FROM $6 OR used_today < daily_cap)
            AND NOT EXISTS (SELECT 1 FROM ${standingUses} WHERE invocation_id = $8)
          RETURNING id, granted_at
       ), recorded AS (
         INSERT INTO ${standingUses} (invocation_id, policy_id, correlation_id, input_digest, consumed_at)
         SELECT $8, id, $9, $10, $7 FROM reserved RETURNING policy_id, consumed_at
       )
       SELECT policy_id, consumed_at, granted_at FROM recorded JOIN reserved ON policy_id = id`,
      [requester.principalId, requester.identityId, requester.clientId, request.operation.id, standingScope,
        timestampNow.slice(0, 10), timestampNow, request.invocationId, correlationId, request.inputDigest],
    );
    const used = rows[0];
    if (!used) return;
    return { path: 'standing-policy', policyId: String(used.policy_id), decidedAt: timestamp(used.granted_at), consumedAt: timestamp(used.consumed_at) };
  }

  return {
    async prepare() {
      await sql.unsafe(`SELECT id, input_digest, consumed_at, consumed_by_invocation_id FROM ${table} LIMIT 0`);
      if (options.standing) {
        await sql.unsafe(`SELECT id, usage_day, used_today, review_at, revoked_at FROM ${standingPolicies} LIMIT 0`);
        await sql.unsafe(`SELECT invocation_id, policy_id, consumed_at FROM ${standingUses} LIMIT 0`);
      }
    },

    async createReview(request) {
      return insertPendingReview(request, now());
    },

    async require(request) {
      const at = now();
      if (request.approvalState === undefined) {
        const standing = await consumeStanding(request, at);
        if (standing) return standing;
        const created = await insertPendingReview(request, at);
        throw new ApplicationApprovalRequiredError({
          url: created.url,
          message: request.operation.approval.message,
          requestState: created.id,
        });
      }
      if (!isApplicationApprovalState(request.approvalState)) throw new ApplicationApprovalRefusedError('not-found');
      const consumed = await sql.unsafe(
        `UPDATE ${table} SET consumed_at = $6, consumed_by_invocation_id = $7
          WHERE id = $1 AND grant_request_id IS NULL AND requested_by_identity_id = $2 AND operation_id = $3
            AND input_digest = $4 AND evidence->>'requesterSubject' = $5
            AND (evidence->>'requesterClientId') IS NOT DISTINCT FROM $8::text
            AND status = 'approved' AND consumed_at IS NULL AND expires_at > $6
          RETURNING decided_at, consumed_at, evidence`,
        [
          request.approvalState,
          request.requester.identityId,
          request.operation.id,
          request.inputDigest,
          request.requester.subject,
          at.toISOString(),
          request.invocationId,
          request.requester.clientId ?? null,
        ],
      );
      const used = consumed[0];
      if (used) {
        const evidence = jsonObject(used.evidence);
        const responseDigest = validSha256Digest(evidence.responseDigest);
        const suspendedAttemptId = optionalNonEmptyBoundedString(evidence.suspendedAttemptId);
        const responderPrincipalId = optionalNonEmptyBoundedString(evidence.responderPrincipalId);
        const responsePayload = Object.hasOwn(evidence, 'responsePayload') && evidence.responsePayload !== undefined
          ? safeJsonValue(evidence.responsePayload)
          : undefined;
        return {
          path: 'user-confirmed',
          reviewId: request.approvalState,
          decidedAt: timestamp(used.decided_at),
          consumedAt: timestamp(used.consumed_at),
          ...(responsePayload !== undefined ? { responsePayload } : {}),
          ...(responseDigest !== undefined ? { responseDigest } : {}),
          ...(suspendedAttemptId !== undefined ? { suspendedAttemptId } : {}),
          ...(responderPrincipalId !== undefined ? { responderPrincipalId } : {}),
        } satisfies ApplicationApprovalEvidence;
      }
      // Explain refusals without disclosing a review owned by a different call or client.
      const existing = await row(request.approvalState);
      if (!existing
        || existing.requested_by_identity_id !== request.requester.identityId
        || jsonObject(existing.evidence).requesterSubject !== request.requester.subject
        || (jsonObject(existing.evidence).requesterClientId ?? null) !== (request.requester.clientId ?? null)
        || existing.operation_id !== request.operation.id
        || existing.input_digest !== request.inputDigest) {
        throw new ApplicationApprovalRefusedError('not-found');
      }
      if (existing.consumed_at !== null && existing.consumed_at !== undefined) throw new ApplicationApprovalRefusedError('used');
      if (Date.parse(timestamp(existing.expires_at)) <= at.getTime()) {
        await sql.unsafe(`UPDATE ${table} SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [request.approvalState]);
        throw new ApplicationApprovalRefusedError('expired');
      }
      if (existing.status === 'denied' || existing.status === 'cancelled') throw new ApplicationApprovalRefusedError('denied');
      if (existing.status === 'expired') throw new ApplicationApprovalRefusedError('expired');
      // Still pending: the same approval page, the same retry state.
      const evidence = jsonObject(existing.evidence);
      throw new ApplicationApprovalRequiredError({
        url: pageUrl(request.approvalState, request.origin),
        message: typeof evidence.message === 'string' ? evidence.message : request.operation.approval.message,
        requestState: request.approvalState,
      });
    },

    async review(id, subject) {
      if (!isApplicationApprovalState(id)) return 'not-found';
      const existing = await row(id);
      if (!existing) return 'not-found';
      if (jsonObject(existing.evidence).requesterSubject !== subject) return 'other-user';
      return view(existing, now());
    },

    async decide(input) {
      if (!isApplicationApprovalState(input.id)) return { outcome: 'not-found' };
      const at = now();
      const responderPrincipalId = input.responderPrincipalId !== undefined
        ? requireNonEmptyBoundedString(input.responderPrincipalId, 'responderPrincipalId')
        : undefined;
      const current = await row(input.id);
      if (!current) return { outcome: 'not-found' };
      const currentEvidence = jsonObject(current.evidence);
      if (currentEvidence.requesterSubject !== input.subject) return { outcome: 'other-user' };

      const declaredSchema = isPlainJsonObject(currentEvidence.responseSchema)
        ? currentEvidence.responseSchema
        : undefined;

      let validatedResponse: { readonly value: JsonValue; readonly digest: `sha256:${string}` } | undefined;
      if (declaredSchema !== undefined) {
        if (input.decision === 'approved' && input.responsePayload === undefined) {
          return {
            outcome: 'invalid-response',
            reason: 'A structured response payload is required to approve this review.',
          };
        }
        if (input.responsePayload !== undefined) {
          const checked = validateApplicationApprovalResponsePayload(declaredSchema, input.responsePayload);
          if (!checked.ok) {
            return { outcome: 'invalid-response', reason: checked.reason };
          }
          validatedResponse = { value: checked.value, digest: checked.digest };
        }
      } else if (input.responsePayload !== undefined) {
        return {
          outcome: 'invalid-response',
          reason: 'This review does not declare a structured responseSchema.',
        };
      }

      const evidencePatch: Record<string, unknown> = {
        ...(validatedResponse !== undefined
          ? {
              responsePayload: validatedResponse.value,
              responseDigest: validatedResponse.digest,
            }
          : {}),
        ...(responderPrincipalId !== undefined ? { responderPrincipalId } : {}),
      };
      const hasEvidencePatch = Object.keys(evidencePatch).length > 0;
      const decided = hasEvidencePatch
        ? await sql.unsafe(
            `UPDATE ${table}
                SET status = $2,
                    reviewer_identity_id = $3,
                    decision_reason = $4,
                    decided_at = $5,
                    evidence = evidence || $6::text::jsonb
              WHERE id = $1 AND grant_request_id IS NULL AND status = 'pending' AND expires_at > $5
                AND evidence->>'requesterSubject' = $3
              RETURNING id, operation_id, status, expires_at, decided_at, consumed_at, requested_by_identity_id, input_digest, evidence`,
            [
              input.id,
              input.decision,
              input.subject,
              input.reason?.slice(0, 500) ?? null,
              at.toISOString(),
              JSON.stringify(evidencePatch),
            ],
          )
        : await sql.unsafe(
            `UPDATE ${table} SET status = $2, reviewer_identity_id = $3, decision_reason = $4, decided_at = $5
              WHERE id = $1 AND grant_request_id IS NULL AND status = 'pending' AND expires_at > $5
                AND evidence->>'requesterSubject' = $3
              RETURNING id, operation_id, status, expires_at, decided_at, consumed_at, requested_by_identity_id, input_digest, evidence`,
            [input.id, input.decision, input.subject, input.reason?.slice(0, 500) ?? null, at.toISOString()],
          );
      if (decided[0]) return { outcome: 'decided', review: view(decided[0], at) };

      const existing = await row(input.id);
      if (!existing) return { outcome: 'not-found' };
      const existingEvidence = jsonObject(existing.evidence);
      if (existingEvidence.requesterSubject !== input.subject) return { outcome: 'other-user' };
      if (existing.status !== 'pending') {
        if (existing.status === 'expired') return { outcome: 'expired' };
        const existingDigest = validSha256Digest(existingEvidence.responseDigest);
        const existingResponder = optionalNonEmptyBoundedString(existingEvidence.responderPrincipalId);
        if (existingDigest !== undefined) {
          const sameDecision = existing.status === input.decision;
          const sameDigest = validatedResponse !== undefined && validatedResponse.digest === existingDigest;
          const sameResponder = responderPrincipalId === undefined || existingResponder === responderPrincipalId;
          if (sameDecision && sameDigest && sameResponder) {
            return { outcome: 'replayed', review: view(existing, at) };
          }
          return {
            outcome: 'replay-conflict',
            expectedDigest: existingDigest,
            ...(validatedResponse !== undefined ? { actualDigest: validatedResponse.digest } : {}),
            reason: !sameDecision
              ? `Approval review ${input.id} was already decided as ${String(existing.status)} with a committed structured response.`
              : !sameResponder
                ? `Approval review ${input.id} was already answered by a different responder principal.`
                : `Approval review ${input.id} was already answered with a different structured response payload.`,
          };
        }
        return { outcome: 'already-decided' };
      }
      return { outcome: 'expired' };
    },
  };
}

function isPreviewField(value: unknown): value is { readonly field: string; readonly value: string } {
  return Boolean(value && typeof value === 'object'
    && typeof Reflect.get(value, 'field') === 'string' && typeof Reflect.get(value, 'value') === 'string');
}

function jsonObject(value: unknown): Readonly<Record<string, unknown>> {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function timestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new TypeError('Approval review row has an invalid timestamp.');
  return date.toISOString();
}

function optionalNonEmptyBoundedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 256 ? trimmed : undefined;
}

function requireNonEmptyBoundedString(value: string, label: string): string {
  const normalized = optionalNonEmptyBoundedString(value);
  if (normalized === undefined) {
    throw new TypeError(`${label} must be a non-empty string of at most 256 characters.`);
  }
  return normalized;
}

function validSha256Digest(value: unknown): `sha256:${string}` | undefined {
  if (typeof value === 'string' && sha256DigestPattern.test(value)) {
    return `sha256:${value.slice('sha256:'.length)}`;
  }
  return undefined;
}

function isPlainJsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function safeJsonValue(value: unknown): JsonValue | undefined {
  try {
    return cloneJsonValue(value, 'stored JSON value');
  } catch {
    return undefined;
  }
}

function cloneJsonValue(value: unknown, label: string, depth = 0): JsonValue {
  if (depth > MAX_PAYLOAD_DEPTH) {
    throw new ApplicationApprovalResponseInvalidError(`${label} exceeds maximum nesting depth of ${MAX_PAYLOAD_DEPTH}.`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ApplicationApprovalResponseInvalidError(`${label} cannot contain non-finite numbers.`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => cloneJsonValue(entry, label, depth + 1));
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new ApplicationApprovalResponseInvalidError(`${label} must contain plain JSON values only.`);
    }
    const copy: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      copy[key] = cloneJsonValue(entry, label, depth + 1);
    }
    return copy;
  }
  throw new ApplicationApprovalResponseInvalidError(`${label} must be a valid JSON value.`);
}

function assertValidSchemaNode(node: JsonObject, path: string, depth: number): void {
  if (depth > MAX_SCHEMA_DEPTH) {
    throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path} exceeds maximum depth of ${MAX_SCHEMA_DEPTH}.`);
  }
  for (const key of Object.keys(node)) {
    if (!ALLOWED_SCHEMA_KEYWORDS.has(key)) {
      throw new ApplicationApprovalResponseInvalidError(
        `Approval responseSchema at ${path} contains unsupported keyword ${JSON.stringify(key)}.`,
      );
    }
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.length === 0 || types.some((entry) => typeof entry !== 'string' || !ALLOWED_SCHEMA_TYPES.has(entry))) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path} declares an invalid type.`);
    }
  }
  if (node.properties !== undefined) {
    if (!isPlainJsonObject(node.properties)) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.properties must be an object.`);
    }
    for (const [prop, child] of Object.entries(node.properties)) {
      if (!isPlainJsonObject(child)) {
        throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.properties.${prop} must be a schema object.`);
      }
      assertValidSchemaNode(child, `${path}.properties.${prop}`, depth + 1);
    }
  }
  if (node.required !== undefined) {
    if (!Array.isArray(node.required) || node.required.some((entry) => typeof entry !== 'string' || !entry)) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.required must be an array of non-empty strings.`);
    }
  }
  if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean') {
    if (!isPlainJsonObject(node.additionalProperties)) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.additionalProperties must be a boolean or schema object.`);
    }
    assertValidSchemaNode(node.additionalProperties, `${path}.additionalProperties`, depth + 1);
  }
  if (node.items !== undefined) {
    if (!isPlainJsonObject(node.items)) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.items must be a schema object.`);
    }
    assertValidSchemaNode(node.items, `${path}.items`, depth + 1);
  }
  for (const bound of ['minItems', 'maxItems', 'minLength', 'maxLength'] as const) {
    const value = node[bound];
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.${bound} must be a non-negative integer.`);
    }
  }
  for (const bound of ['minimum', 'maximum'] as const) {
    const value = node[bound];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.${bound} must be a finite number.`);
    }
  }
  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.enum must be a non-empty array.`);
  }
  if (node.pattern !== undefined) {
    if (typeof node.pattern !== 'string' || node.pattern.length > MAX_PATTERN_LENGTH) {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.pattern must be a string of at most ${MAX_PATTERN_LENGTH} characters.`);
    }
    try {
      new RegExp(node.pattern, 'u');
    } catch {
      throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.pattern is not a valid regular expression.`);
    }
  }
  for (const combinator of ['anyOf', 'oneOf'] as const) {
    const branches = node[combinator];
    if (branches !== undefined) {
      if (!Array.isArray(branches) || branches.length === 0) {
        throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.${combinator} must be a non-empty array.`);
      }
      branches.forEach((branch, index) => {
        if (!isPlainJsonObject(branch)) {
          throw new ApplicationApprovalResponseInvalidError(`Approval responseSchema at ${path}.${combinator}[${index}] must be a schema object.`);
        }
        assertValidSchemaNode(branch, `${path}.${combinator}[${index}]`, depth + 1);
      });
    }
  }
}

function matchesSchemaType(expected: string, value: JsonValue): boolean {
  switch (expected) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    default: return false;
  }
}

function validateValueAgainstSchema(
  schema: JsonObject,
  value: JsonValue,
  path: string,
  depth: number,
): string | undefined {
  if (depth > MAX_PAYLOAD_DEPTH) {
    return `${path}: exceeds maximum nesting depth of ${MAX_PAYLOAD_DEPTH}.`;
  }
  if (schema.const !== undefined && canonicalJsonV1String(value) !== canonicalJsonV1String(schema.const)) {
    return `${path}: expected constant ${canonicalJsonV1String(schema.const)}.`;
  }
  if (Array.isArray(schema.enum)) {
    const encoded = canonicalJsonV1String(value);
    if (!schema.enum.some((candidate) => canonicalJsonV1String(candidate) === encoded)) {
      return `${path}: value is not one of the allowed enum options.`;
    }
  }
  if (schema.type !== undefined) {
    const expectedTypes = Array.isArray(schema.type)
      ? schema.type.filter((entry): entry is string => typeof entry === 'string')
      : typeof schema.type === 'string'
        ? [schema.type]
        : [];
    if (expectedTypes.length > 0 && !expectedTypes.some((expected) => matchesSchemaType(expected, value))) {
      return `${path}: expected ${expectedTypes.join(' | ')}, received ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}.`;
    }
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      return `${path}: string length ${value.length} is shorter than minLength ${schema.minLength}.`;
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      return `${path}: string length ${value.length} exceeds maxLength ${schema.maxLength}.`;
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
      return `${path}: string does not match required pattern.`;
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      return `${path}: value ${value} is less than minimum ${schema.minimum}.`;
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      return `${path}: value ${value} exceeds maximum ${schema.maximum}.`;
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return `${path}: array length ${value.length} is smaller than minItems ${schema.minItems}.`;
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      return `${path}: array length ${value.length} exceeds maxItems ${schema.maxItems}.`;
    }
    if (isPlainJsonObject(schema.items)) {
      for (let index = 0; index < value.length; index += 1) {
        const item = value[index];
        if (item === undefined) continue;
        const issue = validateValueAgainstSchema(schema.items, item, `${path}[${index}]`, depth + 1);
        if (issue !== undefined) return issue;
      }
    }
  }
  if (isPlainJsonObject(value)) {
    const properties = isPlainJsonObject(schema.properties) ? schema.properties : undefined;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (typeof req === 'string' && !Object.hasOwn(value, req)) {
          return `${path}.${req}: required property is missing.`;
        }
      }
    }
    for (const [key, childValue] of Object.entries(value)) {
      if (childValue === undefined) continue;
      const propertySchema = properties ? properties[key] : undefined;
      if (isPlainJsonObject(propertySchema)) {
        const issue = validateValueAgainstSchema(propertySchema, childValue, `${path}.${key}`, depth + 1);
        if (issue !== undefined) return issue;
      } else if (schema.additionalProperties === false) {
        return `${path}.${key}: additional property is not allowed.`;
      } else if (isPlainJsonObject(schema.additionalProperties)) {
        const issue = validateValueAgainstSchema(schema.additionalProperties, childValue, `${path}.${key}`, depth + 1);
        if (issue !== undefined) return issue;
      }
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some((branch) =>
      isPlainJsonObject(branch) && validateValueAgainstSchema(branch, value, path, depth + 1) === undefined);
    if (!matched) return `${path}: value does not match any allowed schema branch.`;
  }
  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const branch of schema.oneOf) {
      if (isPlainJsonObject(branch) && validateValueAgainstSchema(branch, value, path, depth + 1) === undefined) {
        matches += 1;
      }
    }
    if (matches !== 1) return `${path}: value must match exactly one schema branch (matched ${matches}).`;
  }
  return undefined;
}
