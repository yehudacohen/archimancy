import { app, Database, schedule, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  team: text('team'),
  status: text('status').notNull().default('open'),
});
const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  inbox: text('inbox').notNull().default('closed'),
});
const database = application.database.bind('support', { provider, schema: { tickets, teams }, migrations: { path: './migrations' } });
const Ticket = application.model(tickets, { name: 'Ticket', database });
const Team = application.model(teams, { name: 'Team', database });

const SupportWorker = application.serviceIdentity('support-worker');
SupportWorker.can(Ticket.update, Team.update);

// A workflow step that changes a ticket's status. The schedule below starts it.
const setTicketStatus = workflow(
  'tickets.set-status.v1',
  { input: type({ ticketId: 'string', status: 'string' }), output: type({ updated: 'boolean' }) },
  { identity: SupportWorker, authority: [Ticket.update.all()], retries: 3 },
  async ({ ticketId, status }) => {
    await Ticket.update({ identity: ticketId, patch: { status } });
    return { updated: true };
  },
);

// A dynamic schedule: one instance per ticket, created and removed by your code.
// Each occurrence starts a run of the step; the schedule itself holds no logic.
export const FollowUp = schedule(
  {
    id: 'tickets.follow-up.v1',
    input: type({ ticketId: 'string' }),
    overlapBy: input => input.ticketId,
    overlap: 'skip',
    misfires: 'latest',
  },
  async input => setTicketStatus({ ticketId: input.ticketId, status: 'needs-follow-up' }),
);

// Every new ticket gets a daily follow-up flag until someone closes it.
async function scheduleFollowUp(created: { readonly value: { readonly id: string } }) {
  await FollowUp.schedule({
    id: created.value.id,
    revision: '1',
    input: { ticketId: created.value.id },
    every: '24h',
  });
}
Ticket.on.create(scheduleFollowUp);

// Remove the instance when the ticket is closed. Removing an instance that is already gone is safe.
export async function stopFollowUp(ticketId: string) {
  await FollowUp.unschedule(ticketId);
}

// A step that opens or closes a team's inbox.
const setInbox = workflow(
  'teams.set-inbox.v1',
  { input: type({ teamId: 'string', inbox: "'open' | 'closed'" }), output: type({ updated: 'boolean' }) },
  { identity: SupportWorker, authority: [Team.update.all()], retries: 3 },
  async ({ teamId, inbox }) => {
    await Team.update({ identity: teamId, patch: { inbox } });
    return { updated: true };
  },
);

// Fixed schedules: declared once in code, the same in every environment.
// The frontline team takes tickets from 07:00 to 19:00 London time on weekdays.
export const OpenFrontline = schedule(
  { id: 'teams.open-frontline.v1', cron: '0 7 * * 1-5', timezone: 'Europe/London' },
  async context => setInbox({ teamId: 'frontline', inbox: 'open' }, { idempotencyKey: context.occurrenceId }),
);
export const CloseFrontline = schedule(
  { id: 'teams.close-frontline.v1', cron: '0 19 * * 1-5', timezone: 'Europe/London' },
  async context => setInbox({ teamId: 'frontline', inbox: 'closed' }, { idempotencyKey: context.occurrenceId }),
);
