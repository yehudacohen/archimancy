// Type-level: a task workflow (task-only keys such as identity and queries, plus the shared `worker`
// key) with an annotated context still infers the handler's `input` from the contract; so does a
// plain workflow whose context is annotated.
import { type ApplicationQueryOperation, type ApplicationTaskContext, type ApplicationWorkflowContext, app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, expectTypeOf, it } from 'vitest';

const TicketInput = type({ ticketId: 'string', priority: 'number' });
const TicketOutput = type({ summary: 'string' });
type TicketInputValue = typeof TicketInput.infer;

function supportInbox() {
  const inbox = app('support-inbox', { namespace: 'support-inbox' });
  const tickets = pgTable('support_tickets', { id: text('id').primaryKey(), body: text('body').notNull() });
  const database = inbox.database.postgres('tickets', { schema: { tickets } });
  const Ticket = inbox.model(tickets, { name: 'Ticket', database }).view('history', {
    input: type({ ticketId: 'string', priority: 'number' }),
    output: type({ summary: 'string' }),
    database,
    authorize: () => true,
    run: async () => ({ summary: '' }),
  });
  const triager = inbox.serviceIdentity('triager');
  return { inbox, history: Ticket.history, triager };
}

type HistoryQueries = { readonly history: ApplicationQueryOperation<TicketInputValue, { summary: string }> };
type HistoryContext = ApplicationTaskContext<Readonly<Record<never, never>>, Readonly<Record<never, never>>, HistoryQueries>;

describe('task workflow input inference with an annotated context', () => {
  it('infers input when the context is annotated with a query context', () => {
    const { inbox, history, triager } = supportInbox();
    inbox.workflow('support.triage.v1', { input: TicketInput, output: TicketOutput },
      { identity: triager, queries: { history }, worker: { group: 'triage', replicas: 1, taskSlots: 8 } },
      async function triage(input, context: HistoryContext) {
        expectTypeOf(input).toEqualTypeOf<TicketInputValue>();
        return context.queries.history(input);
      });
    const handler = applicationGraphFor(inbox.composition)?.nodes.find((node) => node.kind === 'taskHandler');
    expect(handler).toMatchObject({ queries: [{ alias: 'history' }] });
  });

  it('infers input when the context is annotated as the default task context', () => {
    const { inbox, history, triager } = supportInbox();
    inbox.workflow('support.acknowledge.v1', { input: TicketInput, output: TicketOutput },
      { identity: triager, queries: { history }, worker: { group: 'triage', replicas: 1, taskSlots: 8 } },
      async function acknowledge(input, context: ApplicationTaskContext) {
        expectTypeOf(input).toEqualTypeOf<TicketInputValue>();
        return { summary: `${input.ticketId}:${context.attempt}` };
      });
    const handler = applicationGraphFor(inbox.composition)?.nodes.find((node) => node.kind === 'taskHandler');
    expect(handler).toBeDefined();
  });

  it('infers input for a plain workflow whose context is annotated', () => {
    const { inbox } = supportInbox();
    inbox.workflow('support.route.v1', { input: TicketInput, output: TicketOutput },
      { worker: { group: 'routing', replicas: 1, taskSlots: 4 } },
      async function route(input, context: ApplicationWorkflowContext) {
        // Workflow bodies run in the generated runtime, so the type assertion stays type-only.
        const ticket = input satisfies TicketInputValue;
        return { summary: `${ticket.ticketId}:${context.invocationId}` };
      });
    const node = applicationGraphFor(inbox.composition)?.nodes.find((candidate) => candidate.kind === 'taskHandler');
    expect(node).toBeUndefined();
  });
});
