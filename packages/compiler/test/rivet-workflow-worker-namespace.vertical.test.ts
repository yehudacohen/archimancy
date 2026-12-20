// A Rivet WorkflowEngine's namespace names a namespace inside the Rivet engine. The worker workload runs in the
// application's namespace beside its callers, and receives the engine namespace only as its Rivet namespace.
import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import { workflowResources } from '../src/application-workflows/resources.js';

describe('a Rivet workflow worker on a cluster profile', () => {
  it('runs in the application namespace and uses the distinct Rivet namespace as its engine namespace', () => {
    const actors = ActorRuntime.rivet({
      endpoint: 'http://rivet.neutral-platform.svc:6420',
      namespace: 'neutral-engine',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-rivet-token' }, key: 'token' },
    });
    const application = app('neutral-rivet-placement', { namespace: 'neutral-system' });
    application.provide(ActorRuntime, actors);
    application.provide(WorkflowEngine, WorkflowEngine.rivet({ pool: 'workflows', namespace: 'neutral-engine', actorRuntime: actors }));
    application.workflow('neutral.placement.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }));
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph.');

    const [entry, ...others] = applicationWorkflowCompilationEntries({ graph, executionTarget: 'kubernetes' });
    expect(others).toEqual([]);
    if (!entry) throw new Error('Expected one workflow worker.');
    expect(entry.contract.namespace).toBe('neutral-system');

    const resources = workflowResources(entry.contract, 'neutral-workflows', 'neutral-image:1', 'sha256:neutral', true);
    const deployment = resources.find(resource => resource.kind === 'Deployment');
    expect(deployment?.metadata).toMatchObject({ namespace: 'neutral-system' });
    const container = JSON.parse(JSON.stringify(deployment)).spec.template.spec.containers[0];
    const environment = new Map(container.env.map((entry: { name: string; value?: string }) => [entry.name, entry.value]));
    expect(environment.get('ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE')).toBe('neutral-engine');
    expect(environment.get('ARCHIMANCY_RIVET_NAMESPACE')).toBe('neutral-engine');
  });
});
