import { journey } from '@archimancy/testing';

// A customer opens a ticket from the support inbox's web page and sees it in the list.
export const OpenTicketJourney = journey(
  'support-inbox.open-ticket.v1',
  async context => {
    const browser = context.browser();
    // fixtureSeed is new for every run, so each run writes its own ticket.
    const subject = `Charged twice (${context.fixtureSeed})`;

    await browser.goto('/tickets/new');
    await browser.fill({ by: 'label', value: 'Subject' }, subject);
    await browser.fill({ by: 'label', value: 'Message' }, 'My card was charged twice for one order.');
    await browser.select({ by: 'label', value: 'Team' }, { by: 'text', value: 'Billing' });
    await browser.click({ by: 'role', role: 'button', name: 'Open ticket' });

    await browser.expectText({ by: 'text', value: subject }, subject, 'the new ticket appears in the inbox');
    await browser.expectAccessible({ maximumImpact: 'moderate' });
  },
  {
    modes: ['browser'],
    requirements: ['browser', 'browser-native-select'],
    dependencies: [
      { kind: 'model', id: 'Ticket', reason: 'creates the ticket and reads it back' },
      { kind: 'page', id: '/tickets/new', reason: 'the form a customer uses' },
    ],
    timeoutMs: 60_000,
  },
);

export const applicationJourneys = [OpenTicketJourney];
