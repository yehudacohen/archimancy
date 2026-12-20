// The messages feature: its table, its model, a workflow and two reactions.
import { module, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';

export const messages = model('messages', {
  id: field.text('id').primaryKey(),
  ticketId: field.text('ticket_id').notNull(),
  author: field.text('author').notNull(),
  body: field.text('body').notNull(),
}, { name: 'Message' });

export const messagesModule = module('messages', { schema: { messages } }, application => {
  const Message = messages;

  // The same worker group as the tickets workflow: both run in one worker process.
  const summarizeThread = application.workflow(
    'messages.summarize.v1',
    { input: type({ ticketId: 'string', body: 'string' }), output: type({ summary: 'string' }) },
    async ({ body }) => ({ summary: body.slice(0, 120) }),
  );

  Message.on.create(async function summarizeNewMessage(created) {
    await summarizeThread.start({ ticketId: created.value.ticketId, body: created.value.body }, { idempotencyKey: created.value.id });
  });

  Message.on.create(async function countCustomerReplies(created) {
    if (created.value.author === 'customer') console.log(`ticket ${created.value.ticketId} has a customer reply`);
  });

  return { Message };
});
