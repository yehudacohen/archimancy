import { defineAnalytics } from '@archimancy/client/analytics';

export const analyticsDefinition = defineAnalytics({
  name: 'identity-start',
  consentVersion: 'identity-start-v1',
  events: {
    request_opened: { source: 'browser', properties: {} },
    request_submitted: { source: 'server', properties: {} },
    mcp_tool_call: { source: 'server', properties: { tool: 'label' } },
  },
  mcp: { event: 'mcp_tool_call' },
  funnel: ['page_view', 'request_opened', 'request_submitted'],
});
