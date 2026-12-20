import { agents, applicationAgentProfileResultSchema, loadApplicationAgentProfileVersion } from '@archimancy/agents';
import {
  app, Database,
  type ApplicationModelViewContext,
  type ApplicationStreamProcessContext,
  postgres,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import {
  applicationEvaluationCasesForRunSchema,
  evaluations,
  executeApplicationDeterministicAgentCase,
  loadApplicationEvaluationCases,
} from '@archimancy/evals';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const tickets = pgTable('tickets', { id: text('id').primaryKey(), subject: text('subject').notNull(), team: text('team') });
const database = application.database.bind('support', {
  provider,
  schema: { tickets },
  migrations: { path: './migrations' },
  access: postgres.rls({
    context: trustedContext('principalScope', { schema: type('string') }),
    column: 'principalScope',
    default: 'global',
  }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// 1. Agent profiles to qualify, and the evaluation models: Dataset, Case, Scorer, EvaluationRun, EvaluationResult.
export const { AgentProfile } = application.include(agents);
export const Evals = application.include(evaluations);
const scoped = { database, scope: (context: ApplicationModelViewContext) => context.principal.id };

const ProfileVersion = AgentProfile.view({
  input: type({ id: 'string', version: 'number' }),
  output: applicationAgentProfileResultSchema.or('null'),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 1, timeoutMs: 2_000 },
}, function profileVersion(input, context) {
  return loadApplicationAgentProfileVersion(input, context, scoped);
});
const CasesForRun = Evals.Case.view({
  input: type({ datasetId: 'string' }),
  output: applicationEvaluationCasesForRunSchema,
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 250, timeoutMs: 2_000 },
}, function casesForRun(input, context) {
  return loadApplicationEvaluationCases(input, context, scoped);
});

// 2. Each case asks the triage agent to route a ticket; it passes if the agent calls Ticket.update once.
const TicketUpdateInput = type({ identity: 'string', patch: { team: "'billing' | 'technical' | 'general'" } });
const TicketUpdateOutput = type({ identity: 'string', value: 'object', revision: 'string' });

async function scoreCase(
  profile: { readonly instructions: string; readonly maximumTurns: number; readonly maximumToolCalls: number },
  request: string,
  team: 'billing' | 'technical' | 'general',
  context: ApplicationStreamProcessContext,
) {
  if (context.principal?.kind !== 'execution') return { score: 0, checks: ['an execution principal is required'] };
  const execution = await executeApplicationDeterministicAgentCase({
    instructions: profile.instructions,
    request,
    operation: { id: 'Ticket.update', schemas: { input: TicketUpdateInput, output: TicketUpdateOutput } },
    operationInput: { identity: 'eval-ticket', patch: { team } },
    operationOutput: { identity: 'eval-ticket', value: {}, revision: 'eval-1' },
    principal: context.principal,
    maximumTurns: profile.maximumTurns,
    maximumToolCalls: profile.maximumToolCalls,
  });
  const checks = [execution.invocationCount === 1, execution.response.trim().length > 0];
  return { score: checks.filter(Boolean).length / checks.length, checks, execution };
}

// 3. A new run with logicalModel `agent:<profile id>:<version>` scores every case and qualifies that version.
async function evaluateTriageProfile(
  created: { readonly value: { readonly id: string; readonly logicalModel: string; readonly datasetId: string } },
  context: ApplicationStreamProcessContext,
) {
  const [kind, profileId, versionText] = created.value.logicalModel.split(':');
  if (kind !== 'agent' || !profileId) return;
  const run = created.value.id;
  await Evals.EvaluationRun.update({ identity: run, patch: { status: 'running', startedAt: new Date().toISOString() } });
  const profile = await ProfileVersion({ id: profileId, version: Number(versionText) });
  const cases = await CasesForRun({ datasetId: created.value.datasetId });
  if (!profile || cases.length === 0) {
    await Evals.EvaluationRun.update({ identity: run, patch: { status: 'failed', completedAt: new Date().toISOString() } });
    return;
  }
  const scores: number[] = [];
  for (const testCase of cases) {
    const input = testCase.input as { readonly request: string };
    const expected = testCase.expected as { readonly team: 'billing' | 'technical' | 'general' };
    const result = await scoreCase(profile, input.request, expected.team, context);
    scores.push(result.score);
    await Evals.EvaluationResult.create({
      id: `${run}:${testCase.id}`,
      runId: run,
      caseId: testCase.id,
      score: result.score,
      evidence: { version: profile.version, checks: result.checks },
    });
  }
  const completedAt = new Date().toISOString();
  // The lowest case score is the version's score. Publishing checks it (see agent profiles).
  await AgentProfile.update({
    identity: profile.id,
    patch: { qualifiedVersion: profile.version, qualificationScore: Math.min(...scores), qualifiedAt: completedAt },
  });
  await Evals.EvaluationRun.update({ identity: run, patch: { status: 'completed', completedAt } });
}
export const EvaluateTriageProfile = Evals.EvaluationRun.on.create(
  { retry: { maxAttempts: 5, initialDelayMs: 250, maxDelayMs: 5_000, deadLetter: true }, budgets: { timeoutMs: 15_000 } },
  evaluateTriageProfile,
);

// 4. Who may do what.
const EvaluationWorker = application.serviceIdentity('agent-evaluation-worker');
EvaluationWorker.can(Evals.EvaluationRun.update, Evals.EvaluationResult.create, AgentProfile.update.all(), ProfileVersion, CasesForRun);
application.role('support-lead').can(Evals.Dataset.create, Evals.Case.create, Evals.Scorer.create, Evals.EvaluationRun.create);

export const composition = application.composition;
