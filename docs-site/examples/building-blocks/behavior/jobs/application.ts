import { app, Database, JobRuntime, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  // Jobs keep their runs, results and progress in the application database.
  profile.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  summary: text('summary'),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// A finite job: it summarizes one ticket thread for the agent who picks it up.
// If an attempt fails, the whole handler runs again from the top.
export const SummarizeThread = application.job(
  'tickets.summarize-thread.v1',
  {
    input: type({ ticketId: 'string', messages: 'string[]' }),
    output: type({ ticketId: 'string', summary: 'string', messageCount: 'number.integer >= 0' }),
    progress: type({ summarized: 'number.integer >= 0' }),
    error: type({ code: "'empty-thread'" }),
  },
  {
    retries: 2,
    timeout: '5m',
    // A thread only grows, so the ticket and its message count name one version of it.
    idempotencyKey: input => `${input.ticketId}:${input.messages.length}`,
    retention: { result: '7d', progress: '1h' },
  },
  async (input, execution) => {
    if (input.messages.length === 0) execution.fail({ code: 'empty-thread' });
    const lines: string[] = [];
    for (const message of input.messages) {
      execution.throwIfCancelled();
      const sentence = message.split(/(?<=[.!?])\s/u)[0] ?? message;
      lines.push(sentence.slice(0, 200));
      await execution.progress({ summarized: lines.length });
    }
    return { ticketId: input.ticketId, summary: lines.join(' '), messageCount: lines.length };
  },
);

// Start a run and hand its reference back; the caller does not wait for the summary.
export async function requestSummary(ticketId: string, messages: readonly string[]) {
  const run = await SummarizeThread.start({ ticketId, messages: [...messages] });
  return run.reference;
}

