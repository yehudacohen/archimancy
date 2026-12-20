import { app, Database, applicationCausalPrincipalContext, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { applicationDataLifecycleRequests, dataLifecycle } from '@archimancy/data-lifecycle';
import { desc, eq } from 'drizzle-orm';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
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
export const Customer = application.model(customers, { name: 'Customer', database });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });
export const { DataLifecycleRequest } = application.include(dataLifecycle);

const Progress = type({ messages: 'number', tickets: 'number' });

// Only a support admin may ask to erase a customer. The server stamps who asked and the starting progress.
DataLifecycleRequest.create.beforeCommit({ history: true }, async function admitErasure(request, input, context) {
  if (!context.principal?.roles?.includes('support-admin')) throw new Error('Erasing a customer requires a support admin.');
  if (['principalScope', 'state', 'progress', 'consequence'].some((field) => field in input)) {
    throw new Error('Scope, state and progress are server-owned.');
  }
  if (request.value.scope !== 'customer') throw new Error('This application erases customers only.');
  const scope = context.trustedContext[PrincipalScope.name];
  request.patch({
    spec: {
      requestedByPrincipalId: applicationCausalPrincipalContext(context.principal).id,
      // The request row belongs to the admitted scope that authorized it.
      principalScope: typeof scope === 'string' ? scope : 'global',
      progress: { completed: 0, unit: 'records', details: { messages: 0, tickets: 0 } },
    },
  });
});

// Work through the customer's data in bounded batches, recording progress after each one.
export const EraseCustomer = DataLifecycleRequest.on.create({
  processor: { replicas: 1, concurrency: 2 },
  retry: { maxAttempts: 8, initialDelayMs: 500, maxDelayMs: 30_000, deadLetter: true },
  budgets: { timeoutMs: 120_000, maxInputBytes: 64_000 },
}, async function eraseCustomer(created) {
  const request = await DataLifecycleRequest.require(created.identity);
  if (request.value.state === 'completed') return;
  await DataLifecycleRequest.update({ identity: created.identity, patch: { state: 'running', startedAt: new Date().toISOString() } });
  const done = Progress.assert(request.value.progress.details);
  const customerId = request.value.targetId;

  for (let batch = 0; batch < 200; batch += 1) {
    const [ticket] = await Ticket.find({ where: { customerId }, limit: 1 });
    if (!ticket) {
      await Customer.delete({ identity: customerId });
      await DataLifecycleRequest.update({
        identity: created.identity,
        patch: {
          state: 'completed',
          completedAt: new Date().toISOString(),
          progress: { completed: done.messages + done.tickets, unit: 'records', details: done },
          consequence: 'The customer, their tickets and their messages were deleted. Stored attachments follow their own retention.',
        },
      });
      return;
    }
    const thread = await Message.find({ where: { ticketId: ticket.identity }, limit: 100 });
    if (thread.length > 0) {
      await Message.deleteMany({ identities: thread.map((message) => message.identity) });
      done.messages += thread.length;
    } else {
      await Ticket.delete({ identity: ticket.identity });
      done.tickets += 1;
    }
    await DataLifecycleRequest.update({
      identity: created.identity,
      patch: { progress: { completed: done.messages + done.tickets, unit: 'records', details: done } },
    });
  }
  // Out of batches for this delivery: fail visibly rather than claim a partial erasure.
  await DataLifecycleRequest.update({
    identity: created.identity,
    patch: { state: 'failed', consequence: 'Erasure stopped after its batch budget. Nothing beyond the recorded progress was deleted.' },
  });
});

// The requests an admin can watch, newest first.
export const ErasureRequests = DataLifecycleRequest.view({
  input: type({}),
  output: type({ id: 'string', targetId: 'string', state: 'string', completed: 'number', 'consequence?': 'string' }).array(),
  database,
  authorize: ({ principal }) => principal.roles?.includes('support-admin') ?? false,
  budgets: { maxRows: 25, timeoutMs: 2_000 },
}, async function erasureRequests(_input, context) {
  const rows = await context.database(database)
    .select()
    .from(applicationDataLifecycleRequests)
    .where(eq(applicationDataLifecycleRequests.scope, 'customer'))
    .orderBy(desc(applicationDataLifecycleRequests.requestedAt))
    .limit(25);
  return rows.map((row) => ({
    id: row.id,
    targetId: row.targetId,
    state: row.state,
    completed: row.progress.completed,
    ...(row.consequence ? { consequence: row.consequence } : {}),
  }));
});

application.role('support-admin').can(DataLifecycleRequest.create, ErasureRequests);

// An admin screen asks for an erasure; the processor picks it up after the commit.
export async function requestErasure(customerId: string) {
  return DataLifecycleRequest.create({ scope: 'customer', targetId: customerId });
}
