import { app, applicationGraphFor } from '@archimancy/archimancy';
import { analyticsRumEvents, applicationAnalyticsPath, defineAnalytics } from '@archimancy/client/analytics';
import { AnalyticsRum, analyticsRum } from '@archimancy/runtime-otel/analytics-rum';
import { type } from 'arktype';
import { expect, it } from 'vitest';
import { analytics, applicationAnalyticsSchema } from '../src/analytics.js';

it('adds a bounded intake, protected snapshot and profile-selected forwarding', () => {
  const application = app('analytics-fixture');
  const database = application.database.postgres('data', { schema: {} });
  const base = applicationGraphFor(application.composition);
  expect(base?.nodes.find(node => node.name === 'AnalyticsEvent')).toBeUndefined();
  application.profile('local', profile => profile.provide(AnalyticsRum, analyticsRum({ kind: 'disabled' })));
  application.profile('hosted', profile => profile.provide(AnalyticsRum, analyticsRum({
    kind: 'cloudwatch', region: 'us-east-1', monitorId: '00000000-0000-4000-a000-000000000000',
    applicationVersion: '1.0.0',
  })));
  const feature = application.include(analytics(defineAnalytics({
    name: 'analytics-fixture',
    consentVersion: 'policy-v1',
    events: { ...analyticsRumEvents, selected: { source: 'browser', properties: { depth: 'integer' } } },
    funnel: ['page_view', 'selected'],
  }), { database, rum: application.inject(AnalyticsRum) }));
  const graph = applicationGraphFor(application.composition);
  const server = graph?.nodes.find(node => node.kind === 'server' && node.name === 'analytics');
  expect(server).toMatchObject({
    kind: 'server',
    deployment: { maxRequestBodyBytes: 4096 },
    routes: [expect.objectContaining({
      method: 'POST', path: applicationAnalyticsPath,
      functionNative: expect.objectContaining({
        providerBindings: [expect.objectContaining({ identifier: 'forwardRum', privateRuntime: true })],
      }),
    })],
  });
  const snapshot = graph?.nodes.find(node => node.kind === 'query' && node.publicId === feature.snapshot.operation.id);
  expect(snapshot).toMatchObject({
    kind: 'query',
    authority: { classification: 'assigned' },
    budgets: { timeoutMs: 3000, maxRows: 180 },
  });
  expect(graph?.nodes.find(node => node.kind === 'query' && node.publicId === 'AnalyticsEvent.expiredAnalytics'))
    .toMatchObject({ authority: { classification: 'assigned' } });
  expect(graph?.nodes.find(node => node.kind === 'workflow' && node.name === 'analytics.retention.v1'))
    .toMatchObject({ triggers: { crons: [{ name: 'analytics-expiry', expression: '0 * * * *', input: {} }] } });
});

it('includes analytics cleanly into separate applications in the same process and preserves applicationAnalyticsSchema.analyticsEvents.view', () => {
  const buildWithImplicitSchema = (name: string) => {
    const application = app(name);
    const database = application.database.postgres('data', { schema: {} });
    const feature = application.include(analytics(defineAnalytics({
      name,
      consentVersion: 'policy-v1',
      events: {
        selected: { source: 'browser', properties: { depth: 'integer' } },
        mcp_tool: { source: 'server', properties: { tool: 'label' } },
      },
      mcp: { event: 'mcp_tool' },
    }), { database }));
    const customView = applicationAnalyticsSchema.analyticsEvents.view({
      input: type({ days: 'number.integer >= 1' }),
      output: type({ total: 'number.integer >= 0' }),
      database,
      reads: [applicationAnalyticsSchema.analyticsEvents],
      authorize: () => true,
    }, async function operatorSummary() {
      return { total: 0 };
    });
    const graph = applicationGraphFor(application.composition);
    return { database, feature, customView, graph };
  };

  const first = buildWithImplicitSchema('neutral-analytics-a');
  const second = buildWithImplicitSchema('neutral-analytics-b');
  expect(Reflect.get(first.database.schema, 'analyticsEvents')).toBe(applicationAnalyticsSchema.analyticsEvents);
  expect(Reflect.get(second.database.schema, 'analyticsEvents')).toBe(applicationAnalyticsSchema.analyticsEvents);
  expect(first.graph?.nodes.find(node => node.kind === 'query' && node.publicId === first.feature.snapshot.operation.id)).toBeDefined();
  expect(second.graph?.nodes.find(node => node.kind === 'query' && node.publicId === second.feature.snapshot.operation.id)).toBeDefined();
  expect(first.graph?.nodes.find(node => node.kind === 'query' && node.publicId === first.customView.operation.id)).toBeDefined();
  expect(second.graph?.nodes.find(node => node.kind === 'query' && node.publicId === second.customView.operation.id)).toBeDefined();
  expect(second.graph?.nodes.find(node => node.kind === 'query' && node.publicId === 'AnalyticsEvent.expiredAnalytics')).toBeDefined();

  // Duplicate view name on the same application still throws.
  const duplicateApp = app('neutral-analytics-duplicate');
  const duplicateDatabase = duplicateApp.database.postgres('data', { schema: {} });
  duplicateApp.include(analytics(defineAnalytics({
    name: 'neutral-analytics-duplicate',
    consentVersion: 'policy-v1',
    events: {},
  }), { database: duplicateDatabase }));
  expect(() => applicationAnalyticsSchema.analyticsEvents.view({
    input: type({ days: 'number.integer >= 1' }),
    output: type({ total: 'number.integer >= 0' }),
    database: duplicateDatabase,
    reads: [applicationAnalyticsSchema.analyticsEvents],
    authorize: () => true,
  }, async function analyticsSnapshot() {
    return { total: 0 };
  })).toThrow(/cannot replace an existing model member/);

  // Also verify applications that explicitly spread applicationAnalyticsSchema into their database schema.
  const buildWithSharedSchema = (name: string) => {
    const application = app(name);
    const database = application.database.postgres('data', { schema: { ...applicationAnalyticsSchema } });
    const feature = application.include(analytics(defineAnalytics({
      name,
      consentVersion: 'policy-v1',
      events: {},
    }), { database }));
    return { feature, graph: applicationGraphFor(application.composition) };
  };

  const sharedFirst = buildWithSharedSchema('neutral-shared-analytics-a');
  const sharedSecond = buildWithSharedSchema('neutral-shared-analytics-b');
  expect(sharedFirst.graph?.nodes.find(node => node.kind === 'query' && node.publicId === sharedFirst.feature.snapshot.operation.id)).toBeDefined();
  expect(sharedSecond.graph?.nodes.find(node => node.kind === 'query' && node.publicId === sharedSecond.feature.snapshot.operation.id)).toBeDefined();
});

it('forwards memoryRequestMiB and request-only resources to both analytics HTTP server and retention gateway', () => {
  const application = app('neutral-analytics-sizing');
  const database = application.database.postgres('data', { schema: {} });
  application.include(analytics(defineAnalytics({
    name: 'neutral-analytics-sizing',
    consentVersion: 'policy-v1',
    events: {},
  }), {
    database,
    memoryRequestMiB: 128,
    resources: { requests: { cpu: '10m', memory: '96Mi' } },
  }));
  const graph = applicationGraphFor(application.composition);
  const server = graph?.nodes.find(node => node.kind === 'server' && node.name === 'analytics');
  const gateway = graph?.nodes.find(node => node.kind === 'gateway' && node.name === 'analytics-retention');
  expect(server?.kind === 'server' ? server.deployment : undefined).toMatchObject({
    memoryRequestMiB: 128,
    resources: { requests: { cpu: '10m', memory: '96Mi' } },
  });
  expect(gateway?.kind === 'gateway' ? gateway.deployment : undefined).toMatchObject({
    memoryRequestMiB: 128,
    resources: { requests: { cpu: '10m', memory: '96Mi' } },
  });
});
