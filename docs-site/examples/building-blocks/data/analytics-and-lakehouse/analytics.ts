// Product analytics: cookieless traffic and typed product events, read on an operator dashboard.
import { defineAnalytics } from '@archimancy/client/analytics';

export const supportAnalytics = defineAnalytics({
  name: 'support-inbox',
  consentVersion: 'analytics-v1',
  retentionDays: 30,
  events: {
    ticket_form_opened: { source: 'browser', properties: {} },
    ticket_opened: { source: 'server', properties: {} },
  },
  funnel: ['page_view', 'ticket_form_opened', 'ticket_opened'],
});
