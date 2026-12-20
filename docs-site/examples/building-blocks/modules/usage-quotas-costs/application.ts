import { app, Database, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { applicationProviderCallPlanHashV1, checkActiveEntitlementQuota, usage } from '@archimancy/usage';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
const workflow = application.workflow;
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});
export const Team = application.model(teams, { name: 'Team', database });

// Usage facts, entitlements, provider calls, provider costs and budget reservations.
export const Usage = application.include(usage);

function scopeOf(context: { readonly trustedContext: Readonly<Record<string, unknown>> }): string {
  const scope = context.trustedContext.principalScope;
  if (typeof scope !== 'string') throw new Error('The request carries no principal scope.');
  return scope;
}

// Each workspace may have as many teams as its active `teams` entitlement allows.
// The check reads the entitlement inside the same transaction as the insert.
Team.create.beforeCommit({ transaction: { models: [Usage.Entitlement] } }, async function enforceTeamQuota(_team, _input, context) {
  const existing = await context.models.Team?.count?.({});
  if (existing === undefined) throw new Error('Team count is unavailable in this transaction.');
  const refusal = await checkActiveEntitlementQuota(context, { principalScope: scopeOf(context), capability: 'teams' }, existing + 1);
  if (refusal) throw new Error(`Your plan allows ${refusal.maximum} teams.`);
});

// The triage step records what one model call used, so the workspace can see and be billed for it.
const TriageWorker = application.serviceIdentity('triage-worker');
TriageWorker.can(Usage.UsageFact.create);

export const recordTriageUsage = workflow(
  'tickets.record-triage-usage.v1',
  {
    input: type({ ticketId: 'string', principalScope: 'string', inputTokens: 'number', outputTokens: 'number' }),
    output: type({ recorded: 'boolean' }),
  },
  { identity: TriageWorker, authority: [Usage.UsageFact.create.all()], retries: 3, idempotencyKey: input => input.ticketId },
  async ({ ticketId, principalScope, inputTokens, outputTokens }, context) => {
    // One fact per ticket: a retried attempt finds the fact it already wrote.
    const id = `triage:${ticketId}`;
    if ((await Usage.UsageFact.find({ where: { id }, limit: 1 })).length > 0) return { recorded: true };
    await Usage.UsageFact.create({
      id,
      principalScope,
      operationId: 'tickets.triage',
      attemptId: context.idempotencyKey,
      logicalModel: 'triage',
      inputTokens,
      outputTokens,
      confidence: 'measured',
      dimensions: { ticketId },
      occurredAt: new Date().toISOString(),
    });
    return { recorded: true };
  },
);

// A step that calls a paid model provider opens an accounting record before the call.
// The runtime stamps the principal scope and the time; the hash proves the plan was not altered.
const InferenceWorker = application.serviceIdentity('inference-worker');

export const callTriageModel = workflow(
  'tickets.call-triage-model.v1',
  { input: type({ ticketId: 'string' }), output: type({ providerCall: 'string' }) },
  { identity: InferenceWorker, providerAccounting: { inference: Usage.providerAccounting }, retries: 3 },
  async ({ ticketId }, context) => {
    const plan = {
      providerCallId: `triage:${ticketId}`,
      operationRef: 'tickets.call-triage-model.v1',
      provider: 'inference',
      capability: 'triage',
      reservationRef: `triage:${ticketId}`,
    };
    // Repeating begin with the same plan returns the same record, so a retried attempt is safe.
    const call = await context.providerAccounting.inference.begin({ ...plan, canonicalRequestHash: applicationProviderCallPlanHashV1(plan) });
    // ...call the model here, then finalize the call with its usage and cost.
    return { providerCall: call.ref };
  },
);
