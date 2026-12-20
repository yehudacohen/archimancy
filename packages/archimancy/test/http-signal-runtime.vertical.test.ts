import {
  type ApplicationSignalDefinition,
  createApplicationSignalGateway,
  createApplicationWorkflowSignalRuntime,
  createMemoryApplicationSignalStore,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import {
  ApplicationHttpSignalRejectedError,
  createApplicationHttpSignalRuntime,
  verifyApplicationHttpSignalAdmission,
} from '../src/signal-gateway.js';
import { createApplicationAdmissionContextV1 } from '@archimancy/core';
import { describe, expect, it } from 'vitest';

const ApproveTeam: ApplicationSignalDefinition<{ ticketId: string; team: string }, { approve: { note?: string }; reject: { reason: string } }> = {
  kind: 'applicationSignalDefinition',
  id: 'neutral.approve-team.v1',
  name: 'neutral.approve-team',
  version: 'v1',
  input: type({ ticketId: 'string', team: 'string' }),
  actions: {
    approve: type({ 'note?': 'string' }).onUndeclaredKey('reject'),
    reject: type({ reason: 'string' }),
  },
};
const secret = 'neutral-internal-secret-of-at-least-32-bytes';
const routeOperation = 'archimancy://http/api/operations/approve-team';
const gatewayId = 'gateway.neutral';

describe('deciding a signal from an admitted handler', () => {
  it('decides as the admitted principal through the gateway that keeps the signal', async () => {
    const { runtime, store, signalId } = await fixture();
    const result = await runtime.decide(ApproveTeam.id, signalId, 'approve', { note: 'billing it is' }, { idempotencyKey: 'approve-1' }, admission('lead-1', routeOperation));
    expect(result).toMatchObject({ status: 'resolved', outcome: { action: 'approve', actor: { id: 'lead-1' }, input: { note: 'billing it is' } } });
    expect((await store.read(signalId))?.terminal).toMatchObject({ action: 'approve', actor: { id: 'lead-1' } });
    // A second decision, from anyone, learns only that the request was decided.
    await expect(runtime.decide(ApproveTeam.id, signalId, 'reject', { reason: 'late' }, {}, admission('lead-2', routeOperation)))
      .resolves.toMatchObject({ status: 'alreadyResolved', outcome: { status: 'resolved' } });
  });

  it('refuses a decider without authority, an unknown request, input the action does not declare, and an uncompiled handler', async () => {
    const { runtime, signalId } = await fixture();
    const refusal = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error);
    const forbidden = await refusal(runtime.decide(ApproveTeam.id, signalId, 'approve', {}, {}, admission('agent-1', routeOperation)));
    expect(forbidden).toBeInstanceOf(ApplicationHttpSignalRejectedError);
    expect(forbidden).toMatchObject({ status: 403, code: 'authorization_denied' });
    await expect(runtime.decide(ApproveTeam.id, 'missing', 'approve', {}, {}, admission('lead-1', routeOperation)))
      .rejects.toMatchObject({ status: 404, code: 'signal_not_found' });
    // The decider cannot be smuggled in through the input.
    await expect(runtime.decide(ApproveTeam.id, signalId, 'approve', { decidedBy: 'lead-1' }, {}, admission('agent-1', routeOperation)))
      .rejects.toMatchObject({ status: 400, code: 'signal_input_invalid' });
    // Only handlers compiled to decide this signal may present a decision for it.
    await expect(runtime.decide(ApproveTeam.id, signalId, 'approve', {}, {}, admission('lead-1', 'archimancy://http/api/operations/other')))
      .rejects.toMatchObject({ status: 502 });
  });
});

async function fixture() {
  const store = createMemoryApplicationSignalStore();
  const issued = await createApplicationWorkflowSignalRuntime({
    store,
    invocation: { id: 'run-1', revision: 'revision-1' },
    occurrence: () => 'triage:1',
    now: () => new Date(),
    authorizeIssue: () => ({ id: 'issue-receipt' }),
    wait: async () => undefined,
  }).emit(ApproveTeam, { input: { ticketId: 't-1', team: 'billing' }, expiresIn: '1d', target: { ticketId: 't-1' }, authorize: [{ role: 'support-lead' }] });
  const gateway = createApplicationSignalGateway({
    basePath: '/signals',
    store,
    definitions: [ApproveTeam],
    async authenticate(request) {
      // The gateway's public authentication is never reached by a signed decision.
      const admitted = await verifyApplicationHttpSignalAdmission({
        request: request.clone(), admissionSecret: secret, audience: gatewayId, basePath: '/signals',
        allowedOperations: { [ApproveTeam.id]: [routeOperation] },
      }).catch(() => undefined);
      if (!admitted) return undefined;
      const principal = admitted.principal;
      return { actor: { id: principal.id, ...(principal.roles ? { roles: principal.roles } : {}) }, principal };
    },
    authorizeRead: () => ({ id: 'read' }),
    authorizeAction: ({ identity, action }) => identity.actor.roles?.includes('support-lead') ? { id: `${action}:${identity.actor.id}` } : false,
  });
  const runtime = createApplicationHttpSignalRuntime({
    admissionSecret: secret,
    signals: [{ id: ApproveTeam.id, audience: gatewayId, endpoint: 'http://gateway.test/signals' }],
    fetch: async (input, init) => (await gateway.handle(new Request(input, init))) ?? new Response(null, { status: 404 }),
  });
  return { runtime, store, signalId: issued.issuance.id };
}

function admission(principal: string, operation: string) {
  return createApplicationAdmissionContextV1({
    admission: {
      principal: {
        id: principal, kind: 'human', identity: { id: principal, kind: 'human', issuer: 'neutral', subject: principal },
        authenticationMethod: 'neutral', audience: ['neutral'], trustedContextDigest: 'sha256:neutral',
        catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1', admittedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        roles: principal.startsWith('lead') ? ['support-lead'] : ['support-agent'],
      },
      trustedContext: {},
    },
    operation: { id: operation, transport: 'http' },
    correlationId: 'neutral-decision',
  });
}
