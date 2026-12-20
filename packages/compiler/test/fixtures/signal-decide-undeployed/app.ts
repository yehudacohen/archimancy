// Neutral fixture: the signal-decide program, with its subscription on an authored gateway that has no deployment.
import { app, Database, EventLog, IdentityProvider, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-signal-decide', { namespace: 'neutral-decide-system' });
const database = Database.postgres.local({ context: 'neutral-fixture-daemon' });
const engine = WorkflowEngine.hatchet({ name: 'neutral-decide-engine', namespace: 'neutral-decide-system', provision: true, mode: 'stack' });
const binding = application.provide(TransactionalDatabase, database);
const records = pgTable('neutral_decide_records', { id: text('id').primaryKey() });
const signals = application.database.bind('signals', { provider: binding, schema: { records } });
application.model(records, { name: 'Record', database: signals });
application.provide(WorkflowEngine, engine);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowEngine, engine);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-decide-events', namespace: 'neutral-decide-system', storageSize: '1Gi' }));
});
const workflow = application.workflow;

export const ApproveTeam = workflow.signal('neutral.approve-team.v1', {
  input: type({ ticketId: 'string', team: 'string' }),
  actions: { approve: type({ 'note?': 'string' }), reject: type({ reason: 'string' }) },
});
export const PendingTeams = ApproveTeam.subscribe('neutral-pending-teams', { delivery: 'sse', authorize: ({ principal }) => principal.roles?.includes('lead') === true });
application.role('lead').can(ApproveTeam.read, ApproveTeam.approve, ApproveTeam.reject);

workflow('neutral.route-ticket.v1', { input: type({ ticketId: 'string' }), output: type({ ticketId: 'string' }) },
  { worker: { group: 'neutral-decide-worker' } }, async input => {
    await workflow.emitSignal(ApproveTeam, { input: { ticketId: input.ticketId, team: 'billing' }, expiresIn: '1d', target: input, authorize: [{ role: 'lead' }] });
    return input;
  });

const api = application.http('api');
export const Approve = api.post('approve', '/requests/:id/approve', {
  input: type({ 'note?': 'string' }), output: type({ status: 'string' }), authorize: () => true,
}, async (request) => {
  const { note } = request.input;
  const result = await ApproveTeam.decide(request.params.id ?? '', 'approve', note === undefined ? {} : { note });
  return { status: result.status };
});
application.gateway('neutral-public', { subscriptions: [PendingTeams], authorizeCommand: () => true });
export const composition = application.composition;
