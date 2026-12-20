// The tickets feature: its table, its model, a workflow and the reaction that starts it. A module groups code by
// feature. It is not a deployment unit: the compiler places each piece with the same kind of work from the whole
// application.
import { module, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';

export const tickets = model('tickets', {
  id: field.text('id').primaryKey(),
  subject: field.text('subject').notNull(),
  team: field.text('team'),
}, { name: 'Ticket' });

export const ticketsModule = module('tickets', { schema: { tickets } }, application => {
  const Ticket = tickets;

  // No worker option: the workflow joins the application's default worker group.
  const triageTicket = application.workflow(
    'tickets.triage.v1',
    { input: type({ ticketId: 'string', subject: 'string' }), output: type({ team: "'billing' | 'general'" }) },
    async ({ subject }) => ({ team: subject.toLowerCase().includes('invoice') ? 'billing' as const : 'general' as const }),
  );

  // A reaction to each committed ticket. Without a group it runs as its own stream processor.
  Ticket.on.create(async function triageNewTicket(created) {
    await triageTicket.start({ ticketId: created.value.id, subject: created.value.subject }, { idempotencyKey: created.value.id });
  });

  return { Ticket };
});
