import { app, Database, ApplicationSagaOutcomeUnknownError, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
const Ticket = application.model(tickets, { name: 'Ticket', database });

// Credit a customer through an external payments service, then tell them.
// Each call carries an idempotency key the payments service honors.
export const issueCredit = application.transaction.saga(
  'tickets.issue-credit.v1',
  {
    input: type({ ticketId: 'string', customerId: 'string', amountCents: 'number.integer > 0' }),
    output: type({ creditId: 'string' }),
  },
  { deadline: '5m', recoveryDeadline: '24h', idempotencyKey: input => input.ticketId },
  async (input, saga) => {
    const payments = async (method: 'GET' | 'POST', path: string, key: string, body?: object) => {
      const response = await fetch(`https://payments.example.test${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: saga.signal,
      }).catch((error: unknown) => {
        // The request may have reached the service before the connection failed.
        throw new ApplicationSagaOutcomeUnknownError(`payments ${path} did not answer`, undefined, { cause: error });
      });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`payments ${path} answered HTTP ${response.status}`);
      return (await response.json()) as { readonly id: string };
    };

    // 1. Hold the credit. If anything fails before the capture, the hold is voided.
    const hold = await saga.step(
      'hold-credit',
      async () => {
        const held = await payments('POST', '/holds', `${input.ticketId}:hold`, {
          customerId: input.customerId,
          amountCents: input.amountCents,
        });
        if (!held) throw new Error('payments refused the hold');
        return held;
      },
      { compensate: async held => { await payments('POST', `/holds/${held.id}/void`, `${input.ticketId}:void`); } },
    );

    // 2. Capture the hold. After this commit, the hold is never voided.
    const credit = await saga.commit(
      'capture-credit',
      async () => {
        const captured = await payments('POST', `/holds/${hold.id}/capture`, `${input.ticketId}:capture`);
        if (!captured) throw new Error('payments has no such hold');
        return captured;
      },
      {
        // Ask the payments service what happened when the capture's answer was lost.
        observe: async captured => {
          if (captured) return { status: 'committed', result: captured };
          const found = await payments('GET', `/holds/${hold.id}/capture`, `${input.ticketId}:observe`);
          return found ? { status: 'committed', result: found } : 'absent';
        },
      },
    );

    // 3. Email the customer. An email cannot be recalled, so it is not compensated.
    await saga.irreversible(
      'notify-customer',
      async () => {
        const response = await fetch('https://mail.example.test/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': `${input.ticketId}:notify` },
          body: JSON.stringify({ customerId: input.customerId, template: 'credit-issued', creditId: credit.id }),
          signal: saga.signal,
        });
        if (!response.ok) throw new Error(`mail answered HTTP ${response.status}`);
        return { sent: true };
      },
      { reason: 'A sent email cannot be recalled.' },
    );
    return { creditId: credit.id };
  },
);

// Issue the credit once a support lead approves it on the ticket.
async function creditApprovedTicket(updated: {
  readonly previous: { readonly status: string };
  readonly current: { readonly id: string; readonly customerId: string; readonly status: string };
}) {
  if (updated.previous.status === 'credit-approved' || updated.current.status !== 'credit-approved') return;
  await issueCredit(
    { ticketId: updated.current.id, customerId: updated.current.customerId, amountCents: 2_500 },
    { idempotencyKey: updated.current.id },
  );
}
Ticket.on.update(creditApprovedTicket);
