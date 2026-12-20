import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationAnalyticsPath } from '@archimancy/client/analytics';
import { expect, it } from 'vitest';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it.each([
  { label: 'without RUM', withRum: false },
  { label: 'with a selected RUM provider', withRum: true },
])('discovers the hosted analytics intake and compiles Local retention $label', async ({ withRum }) => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-analytics-discovery-'));
  const entrypoint = join(directory, 'application.ts');
  try {
    await writeFile(entrypoint, `
import { app, Database, EventLog, module, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { defineAnalytics } from '@archimancy/client/analytics';
import { analytics, applicationAnalyticsSchema } from '@archimancy/usage/analytics';
import { type } from 'arktype';
${withRum ? "import { AnalyticsRum, analyticsRum } from '@archimancy/runtime-otel/analytics-rum';" : ''}

const namespace = 'custom-workload-namespace';
export const application = app('analytics-discovery', { namespace });
const Data = TransactionalDatabase.named('data');
application.profile('local', profile => {
  profile.provide(Data, Database.postgres.local({ context: 'analytics-discovery' }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'analytics-discovery-events' }));
  profile.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace }));
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  ${withRum ? "profile.provide(AnalyticsRum, analyticsRum({ kind: 'disabled' }));" : ''}
});
const Activity = model('activity', { id: field.text('id').primaryKey() }, { name: 'Activity', revision: false });
const database = application.database.bind('data', {
  provider: application.inject(Data),
  schema: { ...applicationAnalyticsSchema, Activity },
});
const feature = application.include(analytics(defineAnalytics({
  name: 'analytics-discovery',
  consentVersion: 'policy-v1',
  events: {},
}), { database${withRum ? ', rum: application.inject(AnalyticsRum)' : ''} }));
export const AnalyticsIntake = feature.intake;

const activity = application.include(module('activity-queries', { schema: { Activity } }, () => ({
  status: Activity.view({
    database,
    input: type({}),
    output: type({ available: 'boolean' }),
    authorize: () => true,
  }, function activityStatus() {
    return { available: true };
  }),
})));
application.gateway('public', { queries: [activity.status] });
`);

    const result = await discoverApplicationGraphWithExports(entrypoint, 'application', {
      hosted: true,
      isolation: 'worker',
      profile: 'local',
    });
    if (!result.ok) throw new Error(result.error.message);
    const { nodes } = result.value.graph;
    expect(nodes).toContainEqual(expect.objectContaining({
      id: 'gateway.public',
      visibility: 'public',
      queries: [{ nodeId: 'query.Activity.activityStatus' }],
    }));
    expect(nodes).toContainEqual(expect.objectContaining({
      id: 'gateway.analytics-retention',
      deployment: expect.objectContaining({ namespace: 'custom-workload-namespace' }),
    }));
    const server = nodes.find(node => node.kind === 'server' && node.name === 'analytics');
    if (server?.kind !== 'server') throw new Error('Missing analytics server.');
    const intake = server.routes.find(route => route.method === 'POST' && route.path === applicationAnalyticsPath);
    if (!intake?.functionNative) throw new Error('Missing compiled analytics intake.');
    expect(intake.functionNative.publication?.boundary).toBe('entrypoint-export');
    expect(intake.functionNative.handler.unresolved ?? []).toEqual([]);
    const provider = nodes.find(node => node.kind === 'provider' && node.interface === 'AnalyticsRum');
    if (withRum) {
      expect(provider).toMatchObject({ kind: 'provider', implementation: 'disabled' });
      expect(intake.functionNative.providerBindings).toEqual([
        expect.objectContaining({ identifier: 'forwardRum', privateRuntime: true, operation: { member: 'send' } }),
      ]);
    } else {
      expect(provider).toBeUndefined();
      expect(intake.functionNative.providerBindings ?? []).toEqual([]);
    }

    const workflows = applicationWorkflowCompilationEntries({ graph: result.value.graph, executionTarget: 'local' });
    const retentionReads = workflows.flatMap(({ contract }) => contract.queryEffects?.queries ?? [])
      .filter(query => query.taskHandlerId === 'task-handler.analytics.prune-batch.v1.step');
    expect(retentionReads).toEqual([expect.objectContaining({
      alias: 'expired',
      query: expect.objectContaining({ publicId: 'AnalyticsEvent.expiredAnalytics' }),
      gateway: expect.objectContaining({ id: 'gateway.analytics-retention', visibility: 'internal' }),
    })]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
