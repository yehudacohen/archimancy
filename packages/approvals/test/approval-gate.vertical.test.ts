import { PGlite } from '@electric-sql/pglite';
import {
  ApplicationApprovalRefusedError,
  ApplicationApprovalRequiredError,
  applicationApprovalRefusal,
  applicationApprovalRequirement,
} from '@archimancy/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ApplicationApprovalGate,
  computeApplicationApprovalResponseDigest,
  createPostgresApplicationApprovalGate,
  validateApplicationApprovalResponsePayload,
  validateApplicationApprovalResponseSchema,
} from '../src/gate.js';

// Mirrors the archimancy_approval_reviews model (src/schema.ts).
const reviewTable = `
CREATE TYPE archimancy_approval_state AS ENUM ('pending', 'approved', 'denied', 'cancelled', 'expired');
CREATE TABLE archimancy_approval_reviews (
  id text PRIMARY KEY,
  grant_request_id text,
  principal_scope text NOT NULL,
  requested_by_identity_id text NOT NULL,
  operation_id text NOT NULL,
  target jsonb NOT NULL,
  requested_scope jsonb NOT NULL,
  evidence jsonb NOT NULL,
  intended_outcome_id text,
  status archimancy_approval_state NOT NULL DEFAULT 'pending',
  reviewer_identity_id text,
  decision_reason text,
  authority_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  expires_at timestamptz NOT NULL,
  input_digest text,
  consumed_at timestamptz,
  consumed_by_invocation_id text
);
CREATE UNIQUE INDEX archimancy_approval_reviews_request_uidx ON archimancy_approval_reviews (grant_request_id);`;

const operation = {
  id: 'archimancy://models/List/operations/archive',
  name: 'archive',
  approval: { expiresIn: '10m', message: 'Archive this list?' },
};
const owner = { principalId: 'principal:owner', identityId: 'identity:owner', subject: 'owner-subject' };
const other = { principalId: 'principal:other', identityId: 'identity:other', subject: 'other-subject' };

describe('Postgres approval gate', () => {
  let engine: PGlite;
  let gate: ApplicationApprovalGate;
  let clock: Date;

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(reviewTable);
    clock = new Date('2026-11-18T12:00:00.000Z');
    gate = createPostgresApplicationApprovalGate({
      sql: { unsafe: async (query, parameters) => (await engine.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows },
      approvalsBaseUrl: 'https://app.example.test/approvals/',
      clock: () => clock,
    });
    await gate.prepare();
  });
  afterEach(async () => { await engine.close(); });

  async function pending(requester = owner, inputDigest = 'sha256:input') {
    const error = await gate.require({ operation, requester, inputDigest, invocationId: 'invocation-1' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApplicationApprovalRequiredError);
    const requirement = applicationApprovalRequirement(error);
    if (!requirement) throw new Error('Expected an approval requirement.');
    return requirement;
  }

  /** The approval requirement a gate call refuses with; a call that resolves fails the test. */
  async function requirementOf(promise: Promise<unknown>) {
    const requirement = applicationApprovalRequirement(await promise.then(() => undefined, (caught: unknown) => caught));
    if (!requirement) throw new Error('Expected an approval requirement.');
    return requirement;
  }

  async function refusal(promise: Promise<unknown>) {
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApplicationApprovalRefusedError);
    return applicationApprovalRefusal(error);
  }

  it('stores a pending review and names its page; the URL carries only the review id', async () => {
    const requirement = await pending();
    expect(requirement.url).toBe(`https://app.example.test/approvals/${requirement.requestState}`);
    expect(requirement.message).toBe('Archive this list?');
    const view = await gate.review(requirement.requestState, owner.subject);
    expect(view).toMatchObject({ operationName: 'archive', message: 'Archive this list?', status: 'pending', consumed: false });
    // An undecided retry asks again with the same page and state.
    const again = await gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requirement.requestState, invocationId: 'invocation-2' })
      .catch((caught: unknown) => applicationApprovalRequirement(caught));
    expect(again).toEqual(requirement);
  });

  it('approve then retry consumes the approval exactly once, as user-confirmed', async () => {
    const { requestState } = await pending();
    expect(await gate.decide({ id: requestState, subject: owner.subject, decision: 'approved' })).toMatchObject({ outcome: 'decided', review: { status: 'approved' } });
    const evidence = await gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'invocation-2' });
    expect(evidence).toMatchObject({ path: 'user-confirmed', reviewId: requestState, decidedAt: clock.toISOString(), consumedAt: clock.toISOString() });
    expect(await refusal(gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'invocation-3' }))).toBe('used');
  });

  it('consumes an OAuth review only for the client that requested it', async () => {
    const requester = { ...owner, clientId: 'first-client' };
    const { requestState } = await requirementOf(gate.require({
      operation, requester, inputDigest: 'sha256:input', invocationId: 'request',
    }));
    expect(await gate.decide({ id: requestState, subject: owner.subject, decision: 'approved' }))
      .toMatchObject({ outcome: 'decided' });
    const retry = { operation, requester, approvalState: requestState, inputDigest: 'sha256:input', invocationId: 'retry' };
    expect(await refusal(gate.require({ ...retry, requester: { ...owner, clientId: 'other-client' } }))).toBe('not-found');
    expect(await refusal(gate.require({ ...retry, requester: owner }))).toBe('not-found');
    await expect(gate.require(retry)).resolves.toMatchObject({ path: 'user-confirmed' });
  });

  it('shows the retained effect preview to the requester', async () => {
    const preview = [{ field: 'list', value: '"Backlog"' }];
    const { requestState } = await requirementOf(gate.require({
      operation, requester: owner, inputDigest: 'sha256:input', invocationId: 'invocation-1', preview,
    }));
    await expect(gate.review(requestState, owner.subject)).resolves.toMatchObject({ preview });
    await expect(gate.review(requestState, other.subject)).resolves.toBe('other-user');
  });

  it('atomically meters standing use by UTC day and records its invocation, then stops on revocation', async () => {
    await engine.exec(`
      CREATE TABLE archimancy_standing_approval_policies (
        id text PRIMARY KEY, principal_id text NOT NULL, identity_id text NOT NULL, client_id text NOT NULL,
        operation_id text NOT NULL, scope text NOT NULL, daily_cap integer NOT NULL, usage_day text, used_today integer NOT NULL,
        granted_at timestamptz NOT NULL, review_at timestamptz NOT NULL, revoked_at timestamptz
      );
      CREATE TABLE archimancy_standing_approval_uses (
        invocation_id text PRIMARY KEY, policy_id text NOT NULL, correlation_id text NOT NULL,
        input_digest text NOT NULL, consumed_at timestamptz NOT NULL
      );
    `);
    await engine.query(`INSERT INTO archimancy_standing_approval_policies VALUES (
      'policy-1', $1, $2, 'client-1', $3, 'sandbox', 1, NULL, 0, $4, '2026-11-21T00:00:00Z', NULL)`,
    [owner.principalId, owner.identityId, operation.id, clock.toISOString()]);
    const standingGate = createPostgresApplicationApprovalGate({
      sql: { unsafe: async (query, parameters) => (await engine.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows },
      approvalsBaseUrl: 'https://app.example.test/approvals/',
      standing: true,
      clock: () => clock,
    });
    await standingGate.prepare();
    const request = {
      operation: { ...operation, approval: { ...operation.approval, standing: { sandbox: { space: 'sandbox' } } } },
      requester: { ...owner, clientId: 'client-1' }, inputDigest: 'sha256:input',
      standingScope: 'sandbox', correlationId: 'correlation-1', invocationId: 'first',
    };
    await requirementOf(standingGate.require({ ...request, requester: { ...owner, clientId: 'other-client' } }));
    await requirementOf(standingGate.require({ ...request, standingScope: 'production' }));
    const next = await Promise.allSettled([
      standingGate.require(request),
      standingGate.require({ ...request, invocationId: 'parallel' }),
    ]);
    expect(next.filter(result => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: { path: 'standing-policy', policyId: 'policy-1', decidedAt: clock.toISOString(), consumedAt: clock.toISOString() } },
    ]);
    expect((await engine.query('SELECT policy_id, correlation_id, input_digest FROM archimancy_standing_approval_uses')).rows)
      .toEqual([{ policy_id: 'policy-1', correlation_id: 'correlation-1', input_digest: 'sha256:input' }]);
    clock = new Date('2026-11-19T00:00:00.000Z');
    await expect(standingGate.require({ ...request, invocationId: 'new-day' })).resolves.toMatchObject({ path: 'standing-policy' });
    await engine.query('UPDATE archimancy_standing_approval_policies SET revoked_at = $1', [clock.toISOString()]);
    clock = new Date('2026-11-20T00:00:00.000Z');
    await requirementOf(standingGate.require({ ...request, invocationId: 'revoked' }));
    expect((await engine.query('SELECT invocation_id FROM archimancy_standing_approval_uses')).rows).toHaveLength(2);
  });

  it('refuses a denied approval', async () => {
    const { requestState } = await pending();
    expect(await gate.decide({ id: requestState, subject: owner.subject, decision: 'denied', reason: 'not now' })).toMatchObject({ outcome: 'decided', review: { status: 'denied' } });
    expect(await refusal(gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'invocation-2' }))).toBe('denied');
    expect(await gate.decide({ id: requestState, subject: owner.subject, decision: 'approved' })).toEqual({ outcome: 'already-decided' });
  });

  it('lets only the requester open or decide the review', async () => {
    const { requestState } = await pending();
    expect(await gate.review(requestState, other.subject)).toBe('other-user');
    expect(await gate.decide({ id: requestState, subject: other.subject, decision: 'approved' })).toEqual({ outcome: 'other-user' });
    expect(await gate.review(requestState, owner.subject)).toMatchObject({ status: 'pending' });
  });

  it('refuses an approval used by another requester, for another input, or another operation', async () => {
    const { requestState } = await pending();
    await gate.decide({ id: requestState, subject: owner.subject, decision: 'approved' });
    expect(await refusal(gate.require({ operation, requester: other, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'i' }))).toBe('not-found');
    expect(await refusal(gate.require({ operation, requester: owner, inputDigest: 'sha256:changed', approvalState: requestState, invocationId: 'i' }))).toBe('not-found');
    expect(await refusal(gate.require({ operation: { ...operation, id: 'archimancy://models/List/operations/delete' }, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'i' }))).toBe('not-found');
    // Still usable by the right call.
    await expect(gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: 'i' })).resolves.toMatchObject({ path: 'user-confirmed' });
  });

  it('refuses an expired approval, decided or not', async () => {
    const approved = await pending();
    await gate.decide({ id: approved.requestState, subject: owner.subject, decision: 'approved' });
    const undecided = await pending();
    clock = new Date(clock.getTime() + 10 * 60_000);
    expect(await refusal(gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: approved.requestState, invocationId: 'i' }))).toBe('expired');
    expect(await gate.decide({ id: undecided.requestState, subject: owner.subject, decision: 'approved' })).toEqual({ outcome: 'expired' });
    expect(await refusal(gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: undecided.requestState, invocationId: 'i' }))).toBe('expired');
    expect(await gate.review(undecided.requestState, owner.subject)).toMatchObject({ status: 'expired' });
  });

  it('resolves a path-only approvals base against the origin of the request that reached the placement', async () => {
    const pathGate = createPostgresApplicationApprovalGate({
      sql: { unsafe: async (query, parameters) => (await engine.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows },
      approvalsBaseUrl: '/approvals',
      clock: () => clock,
    });
    const first = await requirementOf(pathGate.require({ operation, requester: owner, inputDigest: 'sha256:input', invocationId: 'i', origin: 'http://127.0.0.1:41000' }));
    expect(first.url).toBe(`http://127.0.0.1:41000/approvals/${first.requestState}`);
    // Without an origin, or with something other than a bare http(s) origin, no page URL is made up.
    await expect(pathGate.require({ operation, requester: owner, inputDigest: 'sha256:input', invocationId: 'i' })).rejects.toThrow(/origin/u);
    await expect(pathGate.require({ operation, requester: owner, inputDigest: 'sha256:input', invocationId: 'i', origin: 'http://127.0.0.1:41000/x' })).rejects.toThrow(/origin/u);
    expect(() => createPostgresApplicationApprovalGate({ sql: { unsafe: async () => [] }, approvalsBaseUrl: '//elsewhere.test/a' })).toThrow();
    expect(() => createPostgresApplicationApprovalGate({ sql: { unsafe: async () => [] }, approvalsBaseUrl: '/a?b=c' })).toThrow(/query/u);
  });

  it('stores its JSON as objects even when the driver serializes jsonb parameters itself (postgres.js)', async () => {
    // postgres.js describes the statement and JSON-encodes a value bound to a jsonb parameter again.
    const typedDriver = createPostgresApplicationApprovalGate({
      sql: { unsafe: async (query, parameters) => {
        const values = [...(parameters ?? [])].map((value, index) =>
          query.includes(`$${index + 1}::jsonb`) ? JSON.stringify(value) : value);
        return (await engine.query<Record<string, unknown>>(query, values)).rows;
      } },
      approvalsBaseUrl: 'https://app.example.test/approvals',
      clock: () => clock,
    });
    const requirement = await requirementOf(typedDriver.require({ operation, requester: owner, inputDigest: 'sha256:input', invocationId: 'i' }));
    const stored = (await engine.query<{ kind: string }>('SELECT jsonb_typeof(evidence) AS kind FROM archimancy_approval_reviews WHERE id = $1',
      [requirement.requestState])).rows[0];
    expect(stored?.kind).toBe('object');
    expect(await typedDriver.decide({ id: requirement.requestState, subject: owner.subject, decision: 'approved' })).toMatchObject({ outcome: 'decided' });
  });

  it('serializes concurrent retries so one approval runs one call', async () => {
    const { requestState } = await pending();
    await gate.decide({ id: requestState, subject: owner.subject, decision: 'approved' });
    const attempts = await Promise.allSettled([1, 2, 3].map((n) =>
      gate.require({ operation, requester: owner, inputDigest: 'sha256:input', approvalState: requestState, invocationId: `invocation-${n}` })));
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
  });

  it('persists responseSchema, validates structured responses fail-closed, computes canonical responseDigest, detects replay conflicts, and binds suspendedAttemptId/responderPrincipalId', async () => {
    const clarificationSchema = {
      type: 'object',
      required: ['selectedOption', 'confidence'],
      additionalProperties: false,
      properties: {
        selectedOption: { type: 'string', enum: ['primary', 'fallback'] },
        confidence: { type: 'integer', minimum: 1, maximum: 5 },
        notes: { type: 'string', maxLength: 200 },
      },
    } as const;

    // 1. Persists responseSchema + suspendedAttemptId on pending review via createReview (and require).
    const created = await gate.createReview({
      operation,
      requester: owner,
      inputDigest: 'sha256:clarification-input',
      responseSchema: clarificationSchema,
      suspendedAttemptId: 'attempt-suspended-42',
    });
    expect(created.review).toMatchObject({
      id: created.id,
      status: 'pending',
      responseSchema: clarificationSchema,
      suspendedAttemptId: 'attempt-suspended-42',
    });

    // 2. Approving without payload or with schema mismatch fails closed and leaves review pending.
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'invalid-response',
      reason: expect.stringContaining('required'),
    });
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: { selectedOption: 'invalid-choice', confidence: 3 },
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'invalid-response',
      reason: expect.stringContaining('enum'),
    });
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: { selectedOption: 'primary', confidence: 4, unexpected: true },
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'invalid-response',
      reason: expect.stringContaining('additional property'),
    });
    await expect(gate.review(created.id, owner.subject)).resolves.toMatchObject({
      status: 'pending',
    });

    // 3. Valid structured payload commits responsePayload, canonical SHA-256 responseDigest, and responderPrincipalId.
    const payload = { confidence: 4, selectedOption: 'primary', notes: 'Confirmed with operator' };
    const expectedDigest = computeApplicationApprovalResponseDigest({
      selectedOption: 'primary',
      notes: 'Confirmed with operator',
      confidence: 4,
    });
    expect(expectedDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);

    const decided = await gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: payload,
      responderPrincipalId: 'principal:human-reviewer-1',
    });
    expect(decided).toMatchObject({
      outcome: 'decided',
      review: {
        id: created.id,
        status: 'approved',
        responsePayload: payload,
        responseDigest: expectedDigest,
        suspendedAttemptId: 'attempt-suspended-42',
        responderPrincipalId: 'principal:human-reviewer-1',
      },
    });

    // 4. Idempotent replay with semantically identical JSON (different key order) succeeds as 'replayed'.
    const replayed = await gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: { selectedOption: 'primary', notes: 'Confirmed with operator', confidence: 4 },
      responderPrincipalId: 'principal:human-reviewer-1',
    });
    expect(replayed).toMatchObject({
      outcome: 'replayed',
      review: {
        id: created.id,
        status: 'approved',
        responseDigest: expectedDigest,
        responderPrincipalId: 'principal:human-reviewer-1',
      },
    });

    // 5. Retry with differing payload, differing decision, or differing responder fails closed as 'replay-conflict'.
    const differingPayload = { selectedOption: 'fallback', confidence: 2 };
    const differingDigest = computeApplicationApprovalResponseDigest(differingPayload);
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: differingPayload,
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'replay-conflict',
      expectedDigest,
      actualDigest: differingDigest,
    });
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'denied',
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'replay-conflict',
      expectedDigest,
    });
    await expect(gate.decide({
      id: created.id,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: payload,
      responderPrincipalId: 'principal:human-reviewer-2',
    })).resolves.toMatchObject({
      outcome: 'replay-conflict',
      expectedDigest,
    });

    // 6. Consuming the approved structured review returns responsePayload, responseDigest, suspendedAttemptId, and responderPrincipalId.
    const evidence = await gate.require({
      operation,
      requester: owner,
      inputDigest: 'sha256:clarification-input',
      approvalState: created.id,
      invocationId: 'resume-invocation-1',
    });
    expect(evidence).toMatchObject({
      path: 'user-confirmed',
      reviewId: created.id,
      responsePayload: payload,
      responseDigest: expectedDigest,
      suspendedAttemptId: 'attempt-suspended-42',
      responderPrincipalId: 'principal:human-reviewer-1',
    });
  });

  it('allows denying a structured-response review without a payload and rejects payloads on plain categorical reviews', async () => {
    const structured = await gate.createReview({
      operation,
      requester: owner,
      inputDigest: 'sha256:deny-structured',
      responseSchema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } },
    });
    await expect(gate.decide({
      id: structured.id,
      subject: owner.subject,
      decision: 'denied',
      reason: 'Insufficient information',
      responderPrincipalId: 'principal:human-reviewer-1',
    })).resolves.toMatchObject({
      outcome: 'decided',
      review: { status: 'denied', responderPrincipalId: 'principal:human-reviewer-1' },
    });

    const plain = await pending(owner, 'sha256:plain-categorical');
    await expect(gate.decide({
      id: plain.requestState,
      subject: owner.subject,
      decision: 'approved',
      responsePayload: { unexpected: 'blob' },
    })).resolves.toMatchObject({
      outcome: 'invalid-response',
      reason: expect.stringContaining('does not declare a structured responseSchema'),
    });

    // Rejects unsupported JSON Schema keywords fail-closed.
    expect(() => validateApplicationApprovalResponseSchema({ $ref: '#/definitions/unsafe' })).toThrow(/unsupported keyword/u);
    expect(validateApplicationApprovalResponsePayload({ type: 'string', minLength: 3 }, 'ab')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('minLength'),
    });
  });
});
