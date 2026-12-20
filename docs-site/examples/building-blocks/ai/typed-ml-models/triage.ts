import { type } from '@archimancy/archimancy/dsl';
import { type DecisionJournal, ML } from '@archimancy/ml';
import { application } from './application.js';

// A typed decision: a bounded state and fixed questions. Every answer is a full distribution.
export const TriageTicket = ML.decision('ticket-triage.v1', {
  state: type({ subject: 'string', body: 'string' }),
  questions: {
    team: ML.question.choice({ instructions: 'Select the team that should own this ticket.', none: 'No listed team fits.' }),
    wantsRefund: ML.question.boolean({ proposition: 'The customer asks for money back.' }),
  },
  // Below 60% or a 20-point lead, the team answer abstains instead of guessing.
  calibration: { version: 'triage-calibration.v1', questions: { team: { minimumProbability: 0.6, minimumMargin: 0.2 } } },
});

const teams = [
  { id: 'billing', description: 'Invoices, charges, refunds and plan changes.' },
  { id: 'technical', description: 'Errors, outages and integration problems.' },
  { id: 'general', description: 'Questions about how the product works.' },
];

// A decision is an ML.model underneath: bind its model like any other.
export const triageFixture = ML.deterministic({
  artifact: ML.artifact({
    digest: 'sha256:4f8b3f020b7c7d05828f52724aaabdb6ac87955dd072644fd034a9f32d0d29b7',
    format: 'fixture',
    mediaType: 'application/json',
    sizeBytes: 1,
    modelVersion: 'triage-fixture-1',
  }),
  output: {
    model: 'triage-fixture',
    answers: {
      team: { billing: 0.8, technical: 0.1, general: 0.05, none: 0.05 },
      wantsRefund: { true: 0.7, false: 0.2, unknown: 0.1 },
    },
  },
});
application.provide(TriageTicket.model, triageFixture);

// One logical invocation per ticket: a retry returns the recorded answer instead of asking again.
export async function triageTicket(
  ticket: { readonly id: string; readonly subject: string; readonly body: string },
  journal: DecisionJournal,
) {
  const result = await TriageTicket.decide({
    state: { subject: ticket.subject, body: ticket.body },
    candidates: { team: teams },
    invocation: { id: `triage:${ticket.id}`, journal },
  });
  const { team, wantsRefund } = result.answers;
  return {
    // An abstention or "none" goes to a person; the decision does not pick a fallback for you.
    team: team.abstained || team.selected === 'none' ? 'needs-review' : team.selected,
    wantsRefund: wantsRefund.selected === 'true',
    attemptId: result.invocation?.attemptId,
  };
}
