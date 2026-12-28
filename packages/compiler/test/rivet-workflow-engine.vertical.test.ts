import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';

describe('WorkflowEngine.rivet compiler lowering', () => {
  it('validates pool separation and lowers Rivet workflow worker resources without Hatchet', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });

    expect(() => WorkflowEngine.rivet({ pool: 'actors', actorRuntime })).toThrow('must differ from the actor runtime');

    const workflowEngine = WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-staging',
      actorRuntime,
    });

    const sample = app('sample-rivet-workflows');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, workflowEngine);
    sample.workflow(
      'sample.ping.v1',
      { input: type({ message: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(sample);
    expect(graph).toBeDefined();
    if (!graph) throw new Error('Expected application graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    expect(worker?.kind).toBe('workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const contract = workflowContract(graph, worker);
    const resources = workflowResources(contract, 'sample-workflows', 'sample:test', 'sha256:test', false);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toBeDefined();

    const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
    const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const initContainers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'initContainers') : undefined;
    const volumes: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'volumes') : undefined;
    const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
    const env: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : [];

    expect(initContainers).toBeUndefined();
    expect(volumes).toBeUndefined();
    const envList = Array.isArray(env) ? env : [];
    const envNames = envList.map((entry: unknown) => (entry && typeof entry === 'object' ? Reflect.get(entry, 'name') : undefined));
    expect(envNames).toContain('ARCHIMANCY_WORKFLOW_ENGINE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_WORKFLOW_POOL');
    expect(envNames).toContain('ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_ENDPOINT');
    expect(envNames).toContain('ARCHIMANCY_RIVET_NAMESPACE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_TOKEN');
    expect(envNames).not.toContain('HATCHET_CLIENT_TOKEN');
    expect(envNames).not.toContain('HATCHET_CLIENT_HOST_PORT');
    expect(envNames).not.toContain('HATCHET_CLIENT_API_URL');
    expect(envNames).not.toContain('ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS');
    expect(envNames).not.toContain('ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS');
  });

  it('validates and projects completedRunRetentionMs and destroyExpiredIdempotencyActors onto compiled Rivet workflow workloads', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-prod',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });

    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: 0 }))
      .toThrow(/completedRunRetentionMs/u);
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: -1 }))
      .toThrow(/completedRunRetentionMs/u);
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: 1.5 }))
      .toThrow(/completedRunRetentionMs/u);
    // typecast: negative runtime check for invalid value passed from untyped caller.
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, destroyExpiredIdempotencyActors: 'false' as unknown as boolean }))
      .toThrow(/destroyExpiredIdempotencyActors/u);

    const sample = app('sample-rivet-workflows-retention');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-prod',
      actorRuntime,
      completedRunRetentionMs: false,
      destroyExpiredIdempotencyActors: false,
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
    const resources = workflowResources(contract, 'sample-workflows', 'sample:test', 'sha256:test', false);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
    const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
    const env: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : [];
    const envMap = new Map(
      (Array.isArray(env) ? env : [])
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => [entry.name, entry.value]),
    );
    expect(envMap.get('ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS')).toBe('false');
    expect(envMap.get('ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS')).toBe('false');
  });
});
