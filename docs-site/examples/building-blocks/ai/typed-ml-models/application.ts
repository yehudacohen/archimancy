import { app, Database, JobRuntime, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ML } from '@archimancy/ml';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// The features the model reads from a ticket and its customer.
const TicketFeatures = type({
  customerPlan: "'free' | 'pro' | 'enterprise'",
  openTickets: 'number.integer >= 0',
  hoursWaiting: 'number >= 0',
  mentionsCancel: 'boolean',
});
const RiskOutput = type({ risk: '0 <= number <= 1', team: "'billing' | 'technical' | 'general'" });

// The logical model: a typed contract, the operations it supports, and what any provider must meet.
export const EscalationRisk = ML.model(
  'ticket-escalation-risk.v1',
  { input: TicketFeatures, output: RiskOutput },
  {
    capabilities: [ML.predict, ML.batchPrediction],
    requirements: { maximumBatchSize: 50, timeoutMs: 2_000 },
  },
);

// The trained model this binding stands for, named by the digest of its bytes.
export const escalationRiskArtifact = ML.artifact({
  digest: 'sha256:732f073236b223800af6cd05a20e1c1b7a5a648312456149775820f6984d73ba',
  format: 'onnx',
  mediaType: 'application/onnx',
  sizeBytes: 482_113,
  modelVersion: '2026-11-30',
});

// A deterministic provider: exact answers for known inputs and a default for the rest,
// so tests and Local runs repeat. It never loads the artifact's bytes.
export const escalationRiskFixture = ML.deterministic<typeof TicketFeatures.infer, typeof RiskOutput.infer>({
  artifact: escalationRiskArtifact,
  cases: [
    {
      input: { customerPlan: 'enterprise', openTickets: 3, hoursWaiting: 30, mentionsCancel: true },
      output: { risk: 0.91, team: 'billing' },
    },
  ],
  output: { risk: 0.12, team: 'general' },
});
application.provide(EscalationRisk, escalationRiskFixture);

// Online: a workflow step scores one ticket. A retry calls the model again.
export const scoreTicket = application.workflow(
  'tickets.score-escalation.v1',
  {
    input: type({ ticketId: 'string', features: TicketFeatures }),
    output: type({ ticketId: 'string', risk: 'number', team: 'string', artifactDigest: 'string' }),
  },
  { retries: 2, idempotencyKey: input => input.ticketId },
  async ({ ticketId, features }) => {
    const { output, receipt } = await EscalationRisk(features);
    return { ticketId, ...output, artifactDigest: receipt.artifactDigest };
  },
);

// Batch: a job rescores up to 50 tickets in one call and keeps every position.
const BacklogTicket = type({ ticketId: 'string', features: TicketFeatures });
export const RescoreBacklog = application.job(
  'tickets.rescore-backlog.v1',
  {
    input: type({ tickets: BacklogTicket.array().atMostLength(50) }),
    output: type({
      scored: type({ ticketId: 'string', risk: 'number', team: 'string' }).array(),
      failed: type({ ticketId: 'string', code: 'string' }).array(),
    }),
  },
  { retries: 1, timeout: '10m' },
  async ({ tickets: backlog }) => {
    const result = await EscalationRisk.batch(backlog.map(ticket => ticket.features), { partialFailure: 'collect' });
    const scored: { ticketId: string; risk: number; team: string }[] = [];
    const failed: { ticketId: string; code: string }[] = [];
    for (const item of result.items) {
      const ticketId = backlog[item.index]?.ticketId ?? `#${item.index}`;
      if (item.status === 'succeeded') scored.push({ ticketId, ...item.output });
      else failed.push({ ticketId, code: item.failure.code });
    }
    return { scored, failed };
  },
);
