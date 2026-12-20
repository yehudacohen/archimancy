import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { readApplicationAwsPlatformOutputs, readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { applicationProviderGuaranteesForGraph } from '../src/provider-guarantees.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralProductSpec } from './fixtures/eks-product-spec.js';

describe('WorkflowEngine.rivet deployment guarantees and EKS platform DI', () => {
  it('qualifies WorkflowEngine.rivet on both kubernetes and local targets', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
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
    const k8s = applicationProviderGuaranteesForGraph({ graph, target: 'kubernetes' });
    const k8sWorkflow = k8s.find((entry) => entry.capability.interface === 'WorkflowEngine');
    expect(k8sWorkflow?.capability.implementation).toBe('rivet-workflows');
    expect(k8sWorkflow?.limitations.some((line) => line.includes('has no qualified'))).toBe(false);

    const local = applicationProviderGuaranteesForGraph({ graph, target: 'local' });
    const localWorkflow = local.find((entry) => entry.capability.interface === 'WorkflowEngine');
    expect(localWorkflow?.capability.implementation).toBe('rivet-workflows');
    expect(localWorkflow?.limitations.some((line) => line.includes('has no qualified'))).toBe(false);
  });

  it('projects uses.workflowEngine: "rivet" through EKS product bindings without Hatchet secrets or egress', () => {
    const original = neutralPlatformOutputs();
    const outputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...original,
      services: {
        ...original.services,
        rivet: {
          namespace: 'platform-rivet',
          service: 'rivet',
          port: 6420,
          pools: ['actors', 'events', 'workflows'],
          credentialsPath: '/example-platform/retained/rivet/admin',
          tenants: [
            {
              product: 'guestbook',
              environment: 'staging',
              namespace: 'guestbook-staging',
              pools: ['actors', 'events', 'workflows'],
              credentialsPath: '/example-platform/retained/rivet/admin',
            },
            {
              product: 'invoices',
              environment: 'staging',
              namespace: 'invoices-staging',
              pools: ['actors', 'events'],
              credentialsPath: '/example-platform/retained/rivet/admin',
            },
          ],
        },
      },
    }));

    // Rivet workflowEngine requires actorRuntime: 'rivet'.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ uses: { workflowEngine: 'rivet' } }),
    )).toThrow('PRODUCT_PLATFORM_SERVICE_INVALID');

    // Missing 'workflows' pool on tenant fails closed.
    expect(() => compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ product: 'invoices', uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' } }),
    )).toThrow("PRODUCT_PLATFORM_RIVET_POOL_NOT_PUBLISHED: platform Rivet tenant invoices/staging does not publish pool 'workflows'");

    const product = compileApplicationEksProductPlan(
      outputs,
      neutralProductSpec({ uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' } }),
    );

    expect(product.bindings.workflows).toEqual({
      kind: 'rivet',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'guestbook-staging',
      pool: 'workflows',
      tokenSecret: { name: 'guestbook-platform-rivet', key: 'token' },
    });

    const roundTripped = readApplicationEksProductBindings(JSON.stringify(product.bindings));
    expect(roundTripped?.workflows).toEqual(product.bindings.workflows);

    // Zero Hatchet secret or Hatchet platform egress when workflowEngine is Rivet.
    const serializedPlan = JSON.stringify(product.plan);
    expect(serializedPlan).not.toContain('guestbook-platform-hatchet');
  });
});
