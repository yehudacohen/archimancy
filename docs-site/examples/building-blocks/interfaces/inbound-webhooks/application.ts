import { app, Database, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationWebhookRefusalError } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { hmacSignature, InboundSignature } from './signature.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
// The mail service signs each delivery with a secret you share with it. The provider holds that secret,
// and each profile selects it alongside the database.
const signature = hmacSignature({ header: 'x-mail-signature', secretName: 'inbound-email', key: 'signingSecret' });
application.profile('local', profile => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(InboundSignature.named('inbound-email'), signature);
});
application.profile('cluster', profile => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres());
  profile.provide(InboundSignature.named('inbound-email'), signature);
});
const provider = application.inject(TransactionalDatabase.named('support'));
const workflow = application.workflow;

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  customerEmail: text('customer_email').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: { path: './migrations' } });
const Ticket = application.model(tickets, { name: 'Ticket', database });

const verifyDelivery = privateProviderOperation(application.inject(InboundSignature.named('inbound-email')), 'verify');

// A step that turns one inbound email into a ticket, as a service identity that may create tickets.
const TicketIntake = application.serviceIdentity('ticket-intake');
TicketIntake.can(Ticket.create);
const openTicket = workflow(
  'tickets.open-from-email.v1',
  {
    input: type({ messageId: 'string', from: 'string', subject: 'string', text: 'string' }),
    output: type({ ticketId: 'string' }),
  },
  { identity: TicketIntake, authority: [Ticket.create.all()], idempotencyKey: input => input.messageId },
  async input => {
    await Ticket.create({ id: input.messageId, customerEmail: input.from, subject: input.subject, body: input.text });
    return { ticketId: input.messageId };
  },
);

// The webhook route. Export it from the application entrypoint so it is served.
export const receiveEmail = application.http('inbound', { maxRequestBodyBytes: 262_144 }).webhook(
  'receive-email',
  '/webhooks/inbound-email',
  {
    // The event the handler receives. `id` is the provider's event identity.
    event: type({ id: 'string > 0', from: 'string.email', subject: 'string', text: 'string' }),
    output: type({ received: 'true' }),
    // Runs on the raw request before any JSON parsing; a thrown refusal ends the request.
    authenticate: async request => {
      const body = await verifyDelivery(request);
      const parsed = type({ messageId: 'string > 0', from: 'string.email', subject: 'string', text: 'string' })(body);
      if (parsed instanceof type.errors) throw new ApplicationWebhookRefusalError('payload-invalid');
      return { id: parsed.messageId, from: parsed.from, subject: parsed.subject, text: parsed.text };
    },
    // The mail service confirms the endpoint once with GET ?challenge=...; echo it back.
    verification: {
      style: 'query',
      respond: request => (request.query.challenge ? { text: request.query.challenge } : undefined),
    },
  },
  async ({ input }) => {
    await openTicket({ messageId: input.id, from: input.from, subject: input.subject, text: input.text });
    return { received: true as const };
  },
);

export const composition = application.composition;
