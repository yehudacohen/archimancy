import {
  ActorRuntime,
  app,
  ApplicationHost,
  applicationGraphFor,
  Database,
  EventLog,
  Lakehouse,
  LakehouseDataset,
  LakehouseQuery,
  Observability,
  ObjectStorage,
  profileFragment,
  type,
  WorkflowEngine,
} from '@archimancy/archimancy';
import {
  applicationInProcessImplementationDependencies,
  pruneUnreachedApplicationImplementations,
} from '@archimancy/deployment-compiler/implementation-contributions';
import { AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';
import { describe, expect, it } from 'vitest';

describe('local-native admission for local-directory Iceberg lakehouse and Rivet workflow scheduler', () => {
  it('admits local-directory Lakehouse.icebergDataset/icebergQueries and Scheduler.local alongside WorkflowEngine.rivet with zero unreached infrastructure refusals', () => {
    const application = app('neutral-local-iceberg-rivet', {
      spec: type({
        name: 'string',
        profile: "'starter' | 'developer' | 'dedicated' | 'external'",
      }),
      status: type({ ready: 'boolean' }),
    });

    const localDatabase = Database.postgres.local();
    const localActors = ActorRuntime.rivet({ namespace: 'neutral-local', pool: 'actors' });
    const localEvents = EventLog.rivet({ actorRuntime: localActors });
    const localWorkflows = WorkflowEngine.rivet({ actorRuntime: localActors });
    const localObjects = ObjectStorage.s3({
      bucket: 'neutral-local-objects',
      region: 'us-east-1',
      endpoint: 'http://127.0.0.1:9000',
    });

    application.include(agenticProfilesWith({
      localProviders: {
        database: localDatabase,
        events: localEvents,
        objects: localObjects,
        workflows: localWorkflows,
        actorRuntime: localActors,
        observability: Observability.local(),
        identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: 'neutral-local', namespace: 'neutral-local' }),
        host: ApplicationHost.managed({ name: 'neutral-local-app', namespace: 'neutral-local' }),
      },
      assemblyProfileFragments: {
        local: [
          profileFragment('local-iceberg-lakehouse', (profile) => {
            profile.provide(
              LakehouseDataset.named('catalog-archive'),
              Lakehouse.icebergDataset({
                catalog: { kind: 'local-directory', root: '/tmp/neutral-iceberg', namespace: 'archive', table: 'events' },
                engine: { kind: 'duckdb' },
              }),
            );
            profile.provide(
              LakehouseQuery.named('catalog-archive'),
              Lakehouse.icebergQueries({
                catalog: { kind: 'local-directory', root: '/tmp/neutral-iceberg', namespace: 'archive', table: 'events' },
                engine: { kind: 'duckdb' },
              }),
            );
            profile.provide(
              LakehouseQuery.named('default-iceberg-queries'),
              Lakehouse.icebergQueries({ engine: { kind: 'duckdb' } }),
            );
          }),
        ],
      },
    }));

    const plan = application.implementationPlan('local');
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');

    // Scheduler must be Scheduler.local (not Scheduler.hatchet) when workflows use WorkflowEngine.rivet.
    const scheduler = plan.implementations.find((item) => item.identity.capability.interface === 'Scheduler@v1alpha1');
    expect(scheduler?.identity.provider.export).toBe('Scheduler.local');
    expect(plan.implementations.find((item) => item.identity.provider.export === 'Scheduler.hatchet')).toBeUndefined();

    // Local-directory Iceberg dataset and queries own no cluster deploymentContributor and are in-process admitted.
    const icebergDataset = plan.implementations.find((item) => item.identity.provider.export === 'Lakehouse.icebergDataset');
    const icebergQueries = plan.implementations.filter((item) => item.identity.provider.export === 'Lakehouse.icebergQueries');
    expect(icebergDataset).toBeDefined();
    expect(icebergDataset?.lifecycle).toBe('application');
    expect(icebergDataset?.deploymentContributor).toBeUndefined();
    expect(icebergQueries).toHaveLength(2);
    for (const q of icebergQueries) {
      expect(q.lifecycle).toBe('application');
      expect(q.deploymentContributor).toBeUndefined();
    }

    // Mirror local-native-compiler-issuer's classification pass and verify zero unsupported/unreached refusals.
    const nativeIds = new Set(
      plan.implementations
        .filter((item) => item.identity.provider.export === 'Database.postgres.local')
        .map((item) => item.id),
    );
    const managedIds = new Set(
      plan.implementations
        .filter((item) => item.lifecycle === 'application'
          && (item.identity.provider.export === 'ActorRuntime.rivet'
            || item.identity.provider.export === 'ObjectStorage.s3'
            || item.identity.provider.export === 'ApplicationHost.managed'))
        .map((item) => item.id),
    );
    const rivetEngineIds = new Set(
      plan.implementations
        .filter((item) => item.identity.provider.export === 'ActorRuntime.rivet')
        .map((item) => item.id),
    );
    const inProcessIds = new Set(
      plan.implementations
        .filter((item) =>
          applicationInProcessImplementationDependencies(item, plan.dependencies)
            ?.every((edge) => nativeIds.has(edge.dependency)
              || (edge.slot === 'actor-runtime' && rivetEngineIds.has(edge.dependency))) === true)
        .map((item) => item.id),
    );

    if (!scheduler) throw new Error('Expected Scheduler implementation in local plan.');
    if (!icebergDataset) throw new Error('Expected Lakehouse.icebergDataset implementation in local plan.');
    expect(inProcessIds.has(scheduler.id)).toBe(true);
    expect(inProcessIds.has(icebergDataset.id)).toBe(true);
    for (const q of icebergQueries) {
      expect(inProcessIds.has(q.id)).toBe(true);
    }

    const classified = new Set([...nativeIds, ...managedIds, ...inProcessIds]);
    const pruning = pruneUnreachedApplicationImplementations(graph, plan, classified);
    expect(pruning.refused).toEqual([]);
  });

  it('retains external lifecycle and deploymentContributor on cloud S3 Tables Iceberg providers', () => {
    const cloudDataset = Lakehouse.icebergDataset({
      catalog: {
        kind: 's3-tables',
        tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
        region: 'us-east-1',
        endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
        namespace: 'analytics',
        table: 'events',
      },
      engine: { kind: 'duckdb' },
    });
    const cloudQueries = Lakehouse.icebergQueries({
      catalog: {
        kind: 's3-tables',
        tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
        region: 'us-east-1',
        endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
        namespace: 'analytics',
        table: 'events',
      },
      engine: { kind: 'duckdb' },
    });

    const cloudApp = app('neutral-cloud-iceberg', {
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    cloudApp.profile('cloud', (profile) => {
      profile.provide(LakehouseDataset, cloudDataset);
      profile.provide(LakehouseQuery, cloudQueries);
    });
    const cloudPlan = cloudApp.implementationPlan('cloud');
    const dsNode = cloudPlan.implementations.find((item) => item.identity.provider.export === 'Lakehouse.icebergDataset');
    const qNode = cloudPlan.implementations.find((item) => item.identity.provider.export === 'Lakehouse.icebergQueries');
    expect(dsNode?.lifecycle).toBe('external');
    expect(dsNode?.deploymentContributor).toBe('@archimancy/deployment-compiler');
    expect(qNode?.deploymentContributor).toBe('@archimancy/deployment-compiler');
  });
});
