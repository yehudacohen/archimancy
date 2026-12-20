// typecast-file-boundary: the fixture implements the public callable query
// contract narrowly enough to render the maintained React surface.
import { ApplicationQueryClient, createApplicationQueryOperation, queryInputKey } from '@archimancy/client';
import type { AnalyticsSnapshot } from '@archimancy/client/analytics';
import { ApplicationQueryClientProvider } from '@archimancy/react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  applicationOperationsOverviewSnapshot,
  type ApplicationOperationsSnapshotOperation,
} from '../src/index.js';
import { ApplicationAnalyticsDashboard, ApplicationOperationsControlCenter } from '../src/react.js';

describe('maintained operations React surface', () => {
  it('renders the first-party analytics snapshot through the host query provider', () => {
    const snapshot = createApplicationQueryOperation<{ readonly days?: number }, AnalyticsSnapshot>({
      apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'analytics-fixture.snapshot.v1',
      model: 'Example', name: 'analyticsSnapshot', version: 'v1', operation: 'query', transport: 'query',
    });
    const client = new ApplicationQueryClient({
      async snapshot() { throw new Error('The rendered dashboard already has its snapshot.'); },
      subscribe() {},
    });
    const data: AnalyticsSnapshot = {
      from: '2026-01-01T00:00:00.000Z',
      until: '2026-01-08T00:00:00.000Z',
      visits: 5,
      pageViews: 8,
      pages: [{ value: '/records/$record', count: 8 }],
      referrers: [{ value: 'https://referrer.example.test', count: 3 }],
      utm: [{ value: 'source: newsletter', count: 2 }],
      devices: [{ value: 'desktop', count: 3 }],
      countries: [{ value: 'CA', count: 2 }],
      funnel: [{ event: 'record_opened', reached: 3 }],
      conversions: [{ name: 'checkout', count: 1 }],
      events: [{ value: 'record_opened', count: 3 }],
      tools: [{ value: 'list_records', count: 2 }],
    };
    client.hydrate([{
      kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: snapshot.operation.id,
      inputKey: queryInputKey({ days: 7 }), value: data, cursor: 'cursor-1',
      capability: 'resumableInvalidation', generatedAt: data.until,
    }]);
    const html = renderToStaticMarkup(createElement(ApplicationQueryClientProvider, { client },
      createElement(ApplicationAnalyticsDashboard, { snapshot }),
    ));
    for (const title of ['Traffic', 'Pages', 'Referrers', 'Campaigns', 'Devices', 'Countries', 'Funnel', 'Conversions', 'Product events', 'MCP tool calls']) {
      expect(html).toContain(`<caption>${title}</caption>`);
    }
    expect(html).toContain('>Visits</th><td>5</td>');
    expect(html).toContain('>checkout</th><td>1</td>');
    expect(html).toContain('>list_records</th><td>2</td>');
  });

  it('inherits host theme tokens without introducing a nested main landmark', () => {
    const snapshot = (() => ({
      useQuery: () => ({
        phase: 'success',
        data: applicationOperationsOverviewSnapshot([], [], []),
      }),
    })) as unknown as ApplicationOperationsSnapshotOperation;

    const html = renderToStaticMarkup(createElement(
      ApplicationOperationsControlCenter,
      { snapshot, title: 'Example operations' },
    ));

    expect(html).toContain('<section');
    expect(html).not.toContain('<main');
    expect(html).toContain('--archimancy-operations-text');
    expect(html).toContain('var(--surface');
    expect(html).toContain('aria-label="Example operations"');
    expect(html).toContain('Example operations');
  });

  it('keeps declared topology out of incident attention until evidence exists', () => {
    const snapshot = (() => ({
      useQuery: () => ({
        phase: 'success',
        data: applicationOperationsOverviewSnapshot([], [], [{
          category: 'workflow',
          id: 'graph:workflow.example',
          label: 'ExampleWorkflow',
          state: 'unknown',
          authority: 'inferred',
        }]),
      }),
    })) as unknown as ApplicationOperationsSnapshotOperation;

    const html = renderToStaticMarkup(createElement(
      ApplicationOperationsControlCenter,
      { snapshot, title: 'Example operations' },
    ));

    expect(html).toContain('Compiled topology');
    expect(html).toContain('Topology declarations');
    expect(html).toContain('ExampleWorkflow');
    expect(html).toContain('No observed failures, blocked work, degraded providers, or unresolved runtime waits.');
  });

  it('renders application-owned objectives with missing evidence as Unknown and retains their runbook', () => {
    const snapshot = (() => ({
      useQuery: () => ({
        phase: 'success',
        data: applicationOperationsOverviewSnapshot([], [], []),
      }),
    })) as unknown as ApplicationOperationsSnapshotOperation;

    const html = renderToStaticMarkup(createElement(
      ApplicationOperationsControlCenter,
      {
        snapshot,
        objectives: () => [{
          id: 'durable-work',
          title: 'Durable work completes',
          description: 'Accepted work reaches a terminal state.',
          state: 'missing' as const,
          evidence: 'No workflow observation is available.',
          authority: 'workflow runtime observations',
          window: '15 minutes',
          owner: 'application operator',
          runbook: {
            title: 'Recover durable work',
            steps: ['Inspect the workflow provider.', 'Retry only from the retained receipt.'],
          },
        }],
      },
    ));

    expect(html).toContain('Application objectives');
    expect(html).toContain('Durable work completes');
    expect(html).toContain('Unknown');
    expect(html).not.toContain('>Verified<');
    expect(html).toContain('Recover durable work');
    expect(html).toContain('Retry only from the retained receipt.');
  });

  it('renders observed objective failure as Degraded with accountable evidence', () => {
    const snapshot = (() => ({
      useQuery: () => ({
        phase: 'success',
        data: applicationOperationsOverviewSnapshot([], [], []),
      }),
    })) as unknown as ApplicationOperationsSnapshotOperation;

    const html = renderToStaticMarkup(createElement(
      ApplicationOperationsControlCenter,
      {
        snapshot,
        objectives: () => [{
          id: 'provider-health',
          title: 'Provider calls remain available',
          description: 'The configured inference provider accepts admitted work.',
          state: 'degraded' as const,
          evidence: 'Two current-generation provider failures were observed.',
          authority: 'provider accounting observations',
          window: '10 minutes',
          owner: 'application operator',
          runbook: {
            title: 'Restore provider service',
            steps: ['Inspect the named provider receipt.', 'Repair credentials before retrying.'],
          },
        }],
      },
    ));

    expect(html).toContain('Provider calls remain available');
    expect(html).toContain('Degraded');
    expect(html).toContain('Two current-generation provider failures were observed.');
    expect(html).toContain('provider accounting observations');
    expect(html).toContain('Repair credentials before retrying.');
  });
});
