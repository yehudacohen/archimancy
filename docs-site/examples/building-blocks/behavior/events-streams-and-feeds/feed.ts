import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { Message } from './application.js';

const mailbox = 'https://mail.example.com/v1/mailboxes/support';

const InboundEmail = type({ id: 'string', ticketId: 'string', body: 'string', receivedAt: 'string' });
type InboundEmail = typeof InboundEmail.infer;

// Customer email from an external mail service, stored as Messages. Archimancy keeps the cursor and remembers
// which email IDs it handled, so an email the service sends twice is stored once.
export const InboundEmails = feed('support.inbound-email.v1', {
  item: InboundEmail,
  key: email => email.id,
  poll: {
    every: '1m',
    async fetch({ cursor, signal }) {
      const response = await fetch(`${mailbox}/changes?after=${cursor ?? ''}`, { signal });
      if (response.status === 410) return { reset: { reason: 'cursor_expired' } };
      const page = await response.json() as { emails: InboundEmail[]; next: string; more: boolean };
      return { items: page.emails, cursor: page.next, more: page.more };
    },
  },
  resync: {
    async page({ cursor, signal }) {
      const response = await fetch(`${mailbox}/emails?page=${cursor ?? ''}`, { signal });
      const page = await response.json() as { emails: InboundEmail[]; next: string; last: boolean; changesCursor: string };
      return { items: page.emails, cursor: page.last ? page.changesCursor : page.next, done: page.last };
    },
  },
  // Runs inside the page's transaction: the insert, the handled ID and the cursor move commit together.
  async handle(email) {
    await Message.insert({ id: email.id, ticketId: email.ticketId, author: 'customer', body: email.body, sentAt: email.receivedAt });
  },
});
