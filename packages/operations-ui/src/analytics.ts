import type { AnalyticsDimension, AnalyticsSnapshot } from '@archimancy/client/analytics';
import type { ApplicationQueryOperation } from '@archimancy/client';
import { createElement as h, type ReactNode } from 'react';

export interface ApplicationAnalyticsDashboardProps {
  readonly snapshot: ApplicationQueryOperation<{ readonly days?: number }, AnalyticsSnapshot>;
  readonly days?: number;
}

/** Router-neutral dashboard using the surrounding application's query provider. */
export function ApplicationAnalyticsDashboard({ snapshot, days = 7 }: ApplicationAnalyticsDashboardProps): ReactNode {
  const { data, error } = snapshot({ days }).useQuery();
  return h('section', null, h('h1', null, 'Analytics'),
    error && h('p', { role: 'alert' }, 'Analytics unavailable.'),
    !data && !error && h('p', { role: 'status' }, 'Loading analytics…'),
    data && Object.entries({
      Traffic: [{ value: 'Visits', count: data.visits }, { value: 'Page views', count: data.pageViews }],
      Pages: data.pages,
      Referrers: data.referrers,
      Campaigns: data.utm,
      Devices: data.devices,
      Countries: data.countries,
      Funnel: data.funnel.map(({ event, reached }) => ({ value: event, count: reached })),
      Conversions: data.conversions.map(({ name, count }) => ({ value: name, count })),
      'Product events': data.events,
      'MCP tool calls': data.tools,
    }).map(([title, rows]) => dimensionTable(title, rows)),
  );
}

function dimensionTable(title: string, rows: readonly AnalyticsDimension[]): ReactNode {
  return rows.length > 0 && h('table', { key: title },
    h('caption', null, title),
    h('tbody', null, rows.map(({ value, count }) =>
      h('tr', { key: value }, h('th', { scope: 'row' }, value), h('td', null, count)))),
  );
}
