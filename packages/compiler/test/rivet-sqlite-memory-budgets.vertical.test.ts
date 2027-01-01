import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import {
  isRivetEnvoyHostEnvironment,
  rivetSqliteMemoryBudgetsForLimit,
  rivetSqliteOptIdleReleaseMsEnv,
  rivetSqliteOptPagerCacheSizeKiBEnv,
  rivetSqliteOptPagerProcessCacheKiBEnv,
  rivetSqliteOptVfsPageCacheCapacityPagesEnv,
  withNodeHeapCeiling,
  withRivetSqliteMemoryBudgets,
} from '../src/application-workload-resources.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function envMap(entries: readonly Readonly<Record<string, unknown>>[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of entries) {
    if (typeof entry.name === 'string' && typeof entry.value === 'string') {
      out[entry.name] = entry.value;
    }
  }
  return out;
}

describe('Rivet SQLite memory budgets and heap ceilings', () => {
  it('emits exact bounded SQLite cache values and 65% heap ceiling for 2Gi Rivet envoy hosts', () => {
    const budgets = rivetSqliteMemoryBudgetsForLimit('2Gi');
    expect(budgets).toEqual({
      limitMiB: 2048,
      vfsCacheMiB: 64,
      vfsPageCacheCapacityPages: 16384,
      pagerProcessCacheMiB: 64,
      pagerProcessCacheKiB: 65536,
      pagerCacheSizeKiB: 1024,
      idleReleaseMs: 5000,
      reservedHeadroomMiB: 256,
      maxOldSpaceMiB: 1331,
    });
    expect(budgets.maxOldSpaceMiB + budgets.vfsCacheMiB + budgets.pagerProcessCacheMiB + 256).toBeLessThanOrEqual(budgets.limitMiB);

    const env = withRivetSqliteMemoryBudgets(
      [{ name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' }],
      { limits: { memory: '2Gi' } },
    );
    expect(envMap(env)).toEqual({
      ARCHIMANCY_WORKFLOW_ENGINE: 'rivet',
      [rivetSqliteOptVfsPageCacheCapacityPagesEnv]: '16384',
      [rivetSqliteOptPagerProcessCacheKiBEnv]: '65536',
      [rivetSqliteOptPagerCacheSizeKiBEnv]: '1024',
      [rivetSqliteOptIdleReleaseMsEnv]: '5000',
      NODE_OPTIONS: '--max-old-space-size=1331',
    });
  });

  it('scales proportionally across 512Mi, 768Mi, 1Gi, 4Gi, and 8Gi while guaranteeing >= 256MiB native headroom for >= 768Mi', () => {
    for (const quantity of ['512Mi', '768Mi', '1Gi', '2Gi', '4Gi', '8Gi']) {
      const budgets = rivetSqliteMemoryBudgetsForLimit(quantity);
      expect(budgets.vfsCacheMiB).toBeGreaterThanOrEqual(16);
      expect(budgets.vfsCacheMiB).toBeLessThanOrEqual(256);
      expect(budgets.pagerProcessCacheMiB).toBeGreaterThanOrEqual(16);
      expect(budgets.pagerProcessCacheMiB).toBeLessThanOrEqual(256);
      expect(budgets.pagerCacheSizeKiB).toBeGreaterThanOrEqual(512);
      expect(budgets.pagerCacheSizeKiB).toBeLessThanOrEqual(2048);
      if (budgets.limitMiB >= 768) {
        expect(budgets.maxOldSpaceMiB + budgets.vfsCacheMiB + budgets.pagerProcessCacheMiB + 256).toBeLessThanOrEqual(budgets.limitMiB);
      } else {
        expect(budgets.maxOldSpaceMiB + budgets.vfsCacheMiB + budgets.pagerProcessCacheMiB).toBeLessThan(budgets.limitMiB);
      }
    }
  });

  it('preserves explicit author overrides for NODE_OPTIONS and RIVETKIT_SQLITE_OPT_*', () => {
    const env = withRivetSqliteMemoryBudgets(
      [
        { name: 'ARCHIMANCY_RIVET_ACTOR_POOL', value: 'actors' },
        { name: 'NODE_OPTIONS', value: '--enable-source-maps --max-old-space-size=900' },
        { name: rivetSqliteOptVfsPageCacheCapacityPagesEnv, value: '4096' },
        { name: rivetSqliteOptIdleReleaseMsEnv, value: '1500' },
      ],
      { limits: { memory: '2Gi' } },
    );
    expect(envMap(env)).toEqual({
      ARCHIMANCY_RIVET_ACTOR_POOL: 'actors',
      NODE_OPTIONS: '--enable-source-maps --max-old-space-size=900',
      [rivetSqliteOptVfsPageCacheCapacityPagesEnv]: '4096',
      [rivetSqliteOptIdleReleaseMsEnv]: '1500',
      [rivetSqliteOptPagerProcessCacheKiBEnv]: '65536',
      [rivetSqliteOptPagerCacheSizeKiBEnv]: '1024',
    });
  });

  it('leaves non-Rivet and client-only Rivet event-log workloads untouched', () => {
    const nonRivetEnv = [{ name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'hatchet' }];
    expect(isRivetEnvoyHostEnvironment(nonRivetEnv)).toBe(false);
    expect(withRivetSqliteMemoryBudgets(nonRivetEnv, { limits: { memory: '2Gi' } }))
      .toEqual(withNodeHeapCeiling(nonRivetEnv, { limits: { memory: '2Gi' } }));

    const clientOnlyEnv = [
      { name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' },
      { name: 'ARCHIMANCY_RIVET_EVENT_MODE', value: 'client' },
    ];
    expect(isRivetEnvoyHostEnvironment(clientOnlyEnv)).toBe(false);
    expect(withRivetSqliteMemoryBudgets(clientOnlyEnv, { limits: { memory: '2Gi' } }))
      .toEqual(withNodeHeapCeiling(clientOnlyEnv, { limits: { memory: '2Gi' } }));

    const routingOnlyEnv = [
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'workflows' },
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: '{"demo.a":"pool-a"}' },
    ];
    expect(isRivetEnvoyHostEnvironment(routingOnlyEnv)).toBe(false);
    expect(withRivetSqliteMemoryBudgets(routingOnlyEnv, { limits: { memory: '2Gi' } }))
      .toEqual(withNodeHeapCeiling(routingOnlyEnv, { limits: { memory: '2Gi' } }));

    const eventHostEnv = [{ name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' }];
    expect(isRivetEnvoyHostEnvironment(eventHostEnv)).toBe(true);
    expect(envMap(withRivetSqliteMemoryBudgets(eventHostEnv, { limits: { memory: '2Gi' } })))
      .toHaveProperty(rivetSqliteOptVfsPageCacheCapacityPagesEnv, '16384');
  });

  it('forwards durableSlots in generated Rivet worker source and projects SQLite memory budgets onto the Deployment', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-prod',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
    const sample = app('sample-rivet-budgets');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-prod',
      actorRuntime,
    }));
    sample.workflow(
      'sample.ping.v1',
      { input: type({ message: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    const graph = applicationGraphFor(sample);
    if (!graph) throw new Error('Expected application graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const contract = workflowContract(graph, worker);
    const source = generatedWorkerSource(contract);
    expect(source).toContain(`taskSlots: ${contract.worker.deployment.taskSlots},`);
    expect(source).toContain(`durableSlots: ${contract.worker.deployment.durableSlots},`);

    const resources = workflowResources(contract, 'sample-workflows', 'sample:test', 'sha256:test', false);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
    const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
    const rawEnv: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : [];
    const mapped = envMap(Array.isArray(rawEnv) ? rawEnv : []);
    expect(mapped[rivetSqliteOptVfsPageCacheCapacityPagesEnv]).toBe('4096');
    expect(mapped[rivetSqliteOptPagerProcessCacheKiBEnv]).toBe('16384');
    expect(mapped[rivetSqliteOptPagerCacheSizeKiBEnv]).toBe('512');
    expect(mapped[rivetSqliteOptIdleReleaseMsEnv]).toBe('5000');
    expect(mapped.NODE_OPTIONS).toBe('--max-old-space-size=332');
  });
});
