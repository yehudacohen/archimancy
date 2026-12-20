import { actor, app, Database, event, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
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
const Ticket = application.model(tickets, { name: 'Ticket', database });

// A fact the actor publishes when a customer waits too long. It commits together with the actor's state.
export const ReplyOverdue = event('tickets.reply-overdue.v1', {
  payload: type({ ticketId: 'string', waitingMessages: 'number.integer >= 1' }),
});

// One actor instance per ticket, addressed by the ticket ID. Each instance keeps its own state and runs one
// turn at a time, so two agents claiming the same ticket at once cannot both win.
export const TicketThread = application.actor('ticket-thread.v1', {
  key: type('string > 0'),
  state: type({ claimedBy: 'string | null', waitingMessages: 'number.integer >= 0' }),
  protocol: {
    claim: actor.command({ input: type({ agentId: 'string' }), output: type({ claimedBy: 'string' }) }),
    customerWrote: actor.message(type({ body: 'string' })),
    agentReplied: actor.command({ input: type({ agentId: 'string' }), output: type({ waitingMessages: 'number.integer >= 0' }) }),
    replyOverdue: actor.alarm(type({ waitingMessages: 'number.integer >= 1' })),
  },
});

// The state a ticket's actor starts with the first time its key is used.
TicketThread.on.initialize(() => ({ claimedBy: null, waitingMessages: 0 }));

// The first agent to claim the ticket keeps it; later claims get the existing owner back.
TicketThread.on.claim(async (thread, { agentId }) => {
  const state = await thread.state();
  if (state.claimedBy) return { claimedBy: state.claimedBy };
  await thread.setState({ ...state, claimedBy: agentId });
  return { claimedBy: agentId };
});

// A customer message starts (or restarts) a four-hour reply timer for this ticket.
TicketThread.on.customerWrote(async (thread) => {
  const state = await thread.state();
  const waitingMessages = state.waitingMessages + 1;
  await thread.setState({ ...state, waitingMessages });
  const dueAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
  await thread.alarms.replyOverdue.schedule(dueAt, { waitingMessages });
});

// An agent's reply clears the wait and cancels the timer.
TicketThread.on.agentReplied(async (thread, { agentId }) => {
  const state = await thread.state();
  await thread.setState({ claimedBy: state.claimedBy ?? agentId, waitingMessages: 0 });
  await thread.alarms.replyOverdue.cancel();
  return { waitingMessages: 0 };
});

// The timer fired. Publish a fact only if the customer is still waiting.
TicketThread.on.replyOverdue(async (thread, { waitingMessages }) => {
  const state = await thread.state();
  if (state.waitingMessages >= waitingMessages) {
    ReplyOverdue.emit({ ticketId: thread.key, waitingMessages: state.waitingMessages });
  }
});

// Support agents may claim tickets and record replies.
application.role('support-agent').can(TicketThread.claim.all(), TicketThread.agentReplied.all());

// Each new ticket counts as the customer's first message. The key makes a redelivered event one message.
async function startTicketThread(created: { readonly value: { readonly id: string; readonly body: string } }) {
  await TicketThread.customerWrote.send(created.value.id, { body: created.value.body }, { idempotencyKey: `${created.value.id}:opened` });
}
Ticket.on.create(startTicketThread);
