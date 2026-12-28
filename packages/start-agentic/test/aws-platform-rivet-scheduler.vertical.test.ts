import { app, applicationGraphFor, schedule, type } from '@archimancy/archimancy';
import {
  applicationDeploymentGraphForImplementationPlan,
  applicationScheduleProviderCompatibilityFindings,
  compileApplicationEksProductPlan,
} from '@archimancy/deployment-compiler';
import { describe, expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../../compiler/src/application-facade/public-surface.js';
import { generatedApplicationFetchGatewayModules } from '../../compiler/src/application-fetch-gateway/index.js';
import { applicationHatchetScheduleBindings } from '../../compiler/src/application-schedule-hatchet.js';
import {
  applicationRivetScheduleBindings,
  applicationRivetScheduleEnvironment,
} from '../../compiler/src/application-schedule-rivet.js';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { AgenticExternal, AgenticPlatform, agenticProfilesWith } from '../src/profiles.js';

describe('aws-platform automatic Scheduler.rivet() selection and lowering', () => {
  it('selects rivet-scheduler with zero compatibility findings and zero Hatchet bindings for dynamic high-cardinality second-precision schedules', () => {
    const fixture = neutralPlatformOutputs();
    const tenant = { product: 'entries', environment: 'staging' };
    const outputs = {
      ...fixture,
      services: {
        ...fixture.services,
        rivet: {
          namespace: 'platform-rivet',
          service: 'rivet',
          port: 6420,
          pools: ['actors', 'events', 'workflows', 'schedules'],
          credentialsPath: '/example-platform/retained/rivet/admin',
          tenants: [{
            ...tenant,
            namespace: 'entries-staging',
            pools: ['actors', 'events', 'workflows', 'schedules'],
            credentialsPath: '/example-platform/retained/rivet/admin',
          }],
        },
      },
    };

    const { bindings } = compileApplicationEksProductPlan(outputs, {
      ...tenant,
      databases: [{ id: 'primary' }],
      uses: { eventLog: 'rivet', actorRuntime: 'rivet', workflowEngine: 'rivet' },
    });

    const application = app('entries', { namespace: bindings.namespace });
    application.include(agenticProfilesWith({ platform: { bindings } }));

    const dynamicEvery = schedule(
      {
        id: 'binding.sync',
        input: type({ bindingId: 'string' }),
        requirements: { cardinality: 'high', precision: 'second' },
        misfires: 'latest',
      },
      async ({ bindingId }) => ({ synced: bindingId }),
    );
    const dynamicOneShot = schedule(
      {
        id: 'item.deadline',
        input: type({ itemId: 'string' }),
        requirements: { cardinality: 'high', precision: 'second' },
        misfires: 'all-bounded',
        maximumCatchUp: 8,
      },
      async ({ itemId }) => ({ expired: itemId }),
    );
    const fixedTimezoneCron = schedule(
      {
        id: 'digest.morning',
        cron: '0 9 * * 1-5',
        timezone: 'America/New_York',
      },
      async () => ({ sent: true }),
    );
    const fixedSecondInterval = schedule(
      {
        id: 'metrics.rollup',
        every: '30s',
        requirements: { precision: 'second' },
      },
      async () => ({ rolledUp: true }),
    );

    const plan = application.implementationPlan('aws-platform');
    const provider = (capability: string) =>
      plan.implementations.find((row) => row.identity.capability.interface === `${capability}@v1alpha1`);

    expect(provider('WorkflowEngine')).toMatchObject({
      configuration: { kind: 'rivet-workflows', pool: 'workflows', namespace: 'entries-staging' },
    });
    expect(provider('Scheduler')).toMatchObject({
      runtimeAdapter: '@archimancy/runtime-rivet/scheduler',
      configuration: { kind: 'rivet-scheduler', pool: 'schedules', namespace: 'entries-staging' },
    });
    expect(JSON.stringify(plan)).not.toContain('hatchet');

    const baseGraph = applicationGraphFor(application.composition);
    expect(baseGraph).toBeDefined();
    if (!baseGraph) throw new Error('Expected authored application graph.');
    const authored = applicationGraphWithEntrypointPublicSurface(baseGraph, {
      operationIds: [],
      modelNames: [],
      schedules: [
        dynamicEvery.graphNode,
        dynamicOneShot.graphNode,
        fixedTimezoneCron.graphNode,
        fixedSecondInterval.graphNode,
      ],
    });
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);

    // Zero scheduler compatibility findings across all four schedules (high-cardinality, second-precision, non-UTC cron, all-bounded).
    const findings = applicationScheduleProviderCompatibilityFindings({ graph: selected, target: 'kubernetes' });
    expect(findings).toEqual([]);

    // Zero Hatchet schedule bindings; exact Rivet schedule binding + ARCHIMANCY_RIVET_* env projection.
    expect(applicationHatchetScheduleBindings(selected, 'kubernetes')).toEqual([]);
    const rivetBindings = applicationRivetScheduleBindings(selected, 'kubernetes');
    expect(rivetBindings).toHaveLength(1);
    expect(rivetBindings[0]).toMatchObject({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'entries-staging',
      pool: 'schedules',
      tokenSecretName: 'entries-platform-rivet',
      tokenSecretKey: 'token',
      endpointEnvironment: 'ARCHIMANCY_RIVET_ENDPOINT',
      namespaceEnvironment: 'ARCHIMANCY_RIVET_NAMESPACE',
      poolEnvironment: 'ARCHIMANCY_RIVET_SCHEDULER_POOL',
      tokenEnvironment: 'ARCHIMANCY_RIVET_TOKEN',
    });
    expect(rivetBindings[0]?.scheduleIds).toEqual([
      'binding.sync',
      'digest.morning',
      'item.deadline',
      'metrics.rollup',
    ]);

    const env = applicationRivetScheduleEnvironment(rivetBindings, 'kubernetes');
    expect(env).toEqual([
      { name: 'ARCHIMANCY_RIVET_ENDPOINT', value: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
      { name: 'ARCHIMANCY_RIVET_NAMESPACE', value: 'entries-staging' },
      { name: 'ARCHIMANCY_RIVET_SCHEDULER_POOL', value: 'schedules' },
      {
        name: 'ARCHIMANCY_RIVET_TOKEN',
        valueFrom: { secretKeyRef: { name: 'entries-platform-rivet', key: 'token' } },
      },
    ]);

    // Generated schedule-control gateway wires @archimancy/runtime-rivet/scheduler + Postgres state/occurrence authorities, zero Hatchet imports.
    const generated = generatedApplicationFetchGatewayModules(selected, {
      surface: 'schedules',
      executionTarget: 'kubernetes',
      scheduleHost: { name: 'entries-schedule-control', namespace: bindings.namespace, port: 8080 },
    });
    expect(generated).toBeDefined();
    const gatewaySource = generated?.files['gateway.generated.ts'] ?? '';
    expect(gatewaySource).toContain("from '@archimancy/runtime-rivet/scheduler'");
    expect(gatewaySource).toContain("from '@archimancy/runtime-postgres/schedule-state'");
    expect(gatewaySource).toContain("from '@archimancy/runtime-postgres/schedule-occurrence'");
    expect(gatewaySource).toContain('createRivetApplicationScheduleRuntime');
    expect(gatewaySource).toContain('rivetScheduleRuntimes.get(schedulerNodeId)');
    expect(gatewaySource).not.toContain('@archimancy/runtime-hatchet');
    expect(gatewaySource).not.toContain('HATCHET_CLIENT');
  });

  it('forwards completedRunRetentionMs and destroyExpiredIdempotencyActors through AgenticPlatform and AgenticExternal Rivet workflow helpers', () => {
    const fixture = neutralPlatformOutputs();
    const tenant = { product: 'entries', environment: 'staging' };
    const outputs = {
      ...fixture,
      services: {
        ...fixture.services,
        rivet: {
          namespace: 'platform-rivet',
          service: 'rivet',
          port: 6420,
          pools: ['actors', 'events', 'workflows'],
          credentialsPath: '/example-platform/retained/rivet/admin',
          tenants: [{
            ...tenant,
            namespace: 'entries-staging',
            pools: ['actors', 'events', 'workflows'],
            credentialsPath: '/example-platform/retained/rivet/admin',
          }],
        },
      },
    };
    const { bindings } = compileApplicationEksProductPlan(outputs, {
      ...tenant,
      databases: [{ id: 'primary' }],
      uses: { eventLog: 'rivet', actorRuntime: 'rivet', workflowEngine: 'rivet' },
    });
    const platform = AgenticPlatform.context(bindings, { application: 'entries', namespace: bindings.namespace });
    const configured = platform.rivetWorkflows({
      completedRunRetentionMs: false,
      destroyExpiredIdempotencyActors: false,
    });
    expect(configured.completedRunRetentionMs).toBe(false);
    expect(configured.destroyExpiredIdempotencyActors).toBe(false);

    const external = AgenticExternal.workflows({
      kind: 'rivet',
      pool: 'workflows',
      completedRunRetentionMs: 3_600_000,
      destroyExpiredIdempotencyActors: true,
    }, { application: 'entries', namespace: 'entries-staging' });
    expect(external.kind).toBe('rivet-workflows');
    if (external.kind !== 'rivet-workflows') throw new Error('Expected rivet-workflows implementation.');
    expect(external.completedRunRetentionMs).toBe(3_600_000);
    expect(external.destroyExpiredIdempotencyActors).toBe(true);
  });
});
