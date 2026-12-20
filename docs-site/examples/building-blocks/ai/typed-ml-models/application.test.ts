import {
  ApplicationMLBatchPartialFailureError,
  createDecisionJournal,
  createMemoryDecisionInvocationStore,
  ML,
} from '@archimancy/ml';
import { installApplicationMLRuntimeResolver } from '@archimancy/ml/runtime';
import { afterEach, expect, it } from 'vitest';
import { EscalationRisk, escalationRiskArtifact, escalationRiskFixture, RescoreBacklog } from './application.js';
import { triageFixture, triageTicket } from './triage.js';

const urgent = { customerPlan: 'enterprise', openTickets: 3, hoursWaiting: 30, mentionsCancel: true } as const;
const calm = { customerPlan: 'free', openTickets: 0, hoursWaiting: 1, mentionsCancel: false } as const;

// Outside a managed worker, a test chooses the provider each model call resolves to.
let restore = () => {};
afterEach(() => restore());

it('scores a ticket and names the artifact that answered', async () => {
  restore = installApplicationMLRuntimeResolver(() => escalationRiskFixture);
  const { output, receipt } = await EscalationRisk(urgent);
  expect(output).toEqual({ risk: 0.91, team: 'billing' });
  expect(receipt).toMatchObject({
    logicalModel: 'ticket-escalation-risk.v1',
    artifactDigest: escalationRiskArtifact.digest,
    provider: 'local-deterministic',
    redaction: 'features-and-output-omitted',
  });
});

it('keeps every batch position when one prediction fails', async () => {
  // Only the urgent ticket has a fixture, so the calm one fails.
  const strict = ML.deterministic({ artifact: escalationRiskArtifact, cases: [{ input: urgent, output: { risk: 0.91, team: 'billing' } }] });
  restore = installApplicationMLRuntimeResolver(() => strict);
  const run = await RescoreBacklog.start({
    tickets: [{ ticketId: 't-1', features: urgent }, { ticketId: 't-2', features: calm }],
  });
  await expect(run.result()).resolves.toEqual({
    scored: [{ ticketId: 't-1', risk: 0.91, team: 'billing' }],
    failed: [{ ticketId: 't-2', code: 'ML_PROVIDER_FAILED' }],
  });
  await expect(EscalationRisk.batch([urgent, calm], { partialFailure: 'fail' }))
    .rejects.toBeInstanceOf(ApplicationMLBatchPartialFailureError);
});

it('answers a triage decision once per ticket', async () => {
  restore = installApplicationMLRuntimeResolver(() => triageFixture);
  const journal = createDecisionJournal(createMemoryDecisionInvocationStore());
  const ticket = { id: 't-1', subject: 'Charged twice', body: 'Please refund the second charge.' };
  const first = await triageTicket(ticket, journal);
  const retry = await triageTicket(ticket, journal);
  expect(first).toMatchObject({ team: 'billing', wantsRefund: true });
  expect(retry.attemptId).toBe(first.attemptId);
});
