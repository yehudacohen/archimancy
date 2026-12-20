import { journey, journeyIdentityPublicHttpTransportRequirement, type JourneyIdentityPublicHttpClient } from '@archimancy/testing';

type Snapshot<T> = { readonly value: readonly T[] };

// Reads a view over its GET route. A query takes its input as JSON in ?input=.
async function read<T>(http: JourneyIdentityPublicHttpClient, path: string, input: object): Promise<readonly T[]> {
  const response = await http.request({ path: `${path}?input=${encodeURIComponent(JSON.stringify(input))}` });
  if (response.status !== 200) throw new Error(`GET ${path} answered ${response.status}.`);
  return (response.body as unknown as Snapshot<T>).value;
}

// Event handlers run after the command commits, so read until the change shows, for up to ten seconds.
async function eventually<T>(load: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await load();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// A customer opens a ticket, a support agent replies, and the inbox shows it answered.
export const ReplyJourney = journey(
  'my-app.reply-to-ticket.v1',
  async (context) => {
    const agent = await context.identity({ roles: ['support-agent'], label: 'support agent' });
    const http = await context.publicHttp(agent);
    // fixtureSeed is new for every run, so each run opens its own ticket.
    const key = `journey-${context.fixtureSeed}`;

    const ticketId = await context.step('open a ticket', async () => {
      const opened = await http.request({
        path: '/tickets',
        method: 'POST',
        headers: { 'idempotency-key': key },
        body: { customerEmail: 'sam@example.com', subject: `Charged twice (${context.fixtureSeed})`, body: 'My card was charged twice.' },
      });
      if (opened.status !== 200) throw new Error(`POST /tickets answered ${opened.status}.`);
      return String(opened.body?.id);
    });

    await context.step('reply as support', async () => {
      const replied = await http.request({
        path: `/tickets/${ticketId}/replies`,
        method: 'POST',
        headers: { 'idempotency-key': `${key}-reply` },
        body: { body: 'We have refunded the second charge.' },
      });
      if (replied.status !== 200) throw new Error(`POST /tickets/${ticketId}/replies answered ${replied.status}.`);
    });

    await context.expect(read<{ author: string }>(http, '/thread', { ticketId }))
      .toSatisfy((thread) => thread.length === 2 && thread[0]?.author === 'customer', 'the thread holds the message and the reply');

    const inbox = eventually(
      () => read<{ id: string; status: string }>(http, '/tickets', {}),
      (tickets) => tickets.some((ticket) => ticket.id === ticketId && ticket.status === 'answered'),
    );
    await context.expect(inbox)
      .toSatisfy((tickets) => tickets.some((ticket) => ticket.id === ticketId && ticket.status === 'answered'), 'the inbox shows the ticket answered');
  },
  {
    modes: ['local'],
    requirements: ['identity-fixtures', journeyIdentityPublicHttpTransportRequirement],
    dependencies: [
      { kind: 'operation', id: 'open-ticket', reason: 'opens the ticket a customer would' },
      { kind: 'operation', id: 'reply-to-ticket', reason: 'the support agent replies' },
      { kind: 'model', id: 'Ticket', reason: 'reads the status the event handler sets' },
    ],
    timeoutMs: 30_000,
  },
);

export const applicationJourneys = [ReplyJourney];
