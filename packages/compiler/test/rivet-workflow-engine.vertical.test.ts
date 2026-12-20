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
  });
});
