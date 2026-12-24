import type { ApplicationTypeKroDeclaration } from '@archimancy/deployment-typekro';
import { createResource } from 'typekro';
import { describe, expect, it } from 'vitest';
import {
  BACKEND_ROLLOUT_READINESS_TIMEOUT_MS,
  orderBackendBeforeWebWorkloads,
} from '../src/eks-product-rollout-order.js';
import { typeKroMaterializationComponents } from '../src/typekro-components.js';

const namespace = 'example-staging';

function deployment(
  id: string,
  component: string,
  extra?: {
    readonly dependsOn?: readonly string[];
    readonly schedulingDependsOn?: readonly string[];
    readonly orderingOnlyDependsOn?: readonly string[];
    readonly annotations?: Readonly<Record<string, string>>;
    readonly timeout?: number;
  },
): ApplicationTypeKroDeclaration {
  return {
    id,
    dependsOn: extra?.dependsOn ?? [],
    ...(extra?.schedulingDependsOn ? { schedulingDependsOn: extra.schedulingDependsOn } : {}),
    ...(extra?.orderingOnlyDependsOn ? { orderingOnlyDependsOn: extra.orderingOnlyDependsOn } : {}),
    props: {
      namespace,
      deploymentStrategy: 'direct',
      ...(extra?.timeout !== undefined ? { options: { timeout: extra.timeout } } : {}),
      resource: createResource({
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: id,
          namespace,
          labels: { 'app.kubernetes.io/component': component },
          ...(extra?.annotations ? { annotations: extra.annotations } : {}),
        },
      }),
    },
  };
}

describe('orderBackendBeforeWebWorkloads (rolling-deploy skew guard)', () => {
  it('orders query-gateway, typed-http, and command-processor Deployments strictly before application-host even when declared after it', () => {
    const webHost = deployment('web-app', 'application-host', {
      annotations: { 'archimancy.com/web-artifact-digest': 'sha256:web' },
    });
    const queryReads = deployment('query-reads', 'query-gateway');
    const apiService = deployment('api-service', 'typed-http', { timeout: 20 * 60_000 });
    const commandService = deployment('command-service', 'command-processor');
    const asyncWorker = deployment('async-worker', 'workflow-worker');

    // Declare web host FIRST to prove ordering does not rely on input array order.
    const ordered = orderBackendBeforeWebWorkloads([
      webHost,
      asyncWorker,
      commandService,
      queryReads,
      apiService,
    ]);

    const byId = new Map(ordered.map((declaration) => [declaration.id, declaration]));

    // Every synchronous serving backend must gate readiness before web rolls.
    expect(byId.get('query-reads')?.props.options).toEqual({
      waitForReady: true,
      timeout: BACKEND_ROLLOUT_READINESS_TIMEOUT_MS,
    });
    expect(byId.get('command-service')?.props.options).toEqual({
      waitForReady: true,
      timeout: BACKEND_ROLLOUT_READINESS_TIMEOUT_MS,
    });
    // Preserves longer caller-specified timeouts.
    expect(byId.get('api-service')?.props.options).toEqual({
      waitForReady: true,
      timeout: 20 * 60_000,
    });
    // Async background workers do not block web/SSR rollout availability.
    expect(byId.get('async-worker')?.props.options).toBeUndefined();

    // Web host waits on all three serving backends via additive ordering-only deps.
    expect(byId.get('web-app')?.dependsOn).toEqual([]);
    expect(byId.get('web-app')?.orderingOnlyDependsOn).toEqual([
      'api-service',
      'command-service',
      'query-reads',
    ]);

    // When fed into typeKroMaterializationComponents, the web component is guaranteed
    // to be scheduled strictly AFTER all serving backend components and carry their ids.
    const components = typeKroMaterializationComponents(ordered);
    const webComponentIndex = components.findIndex((component) =>
      component.declarations.some(({ id }) => id === 'web-app'),
    );
    expect(webComponentIndex).toBeGreaterThan(0);
    for (const backendId of ['api-service', 'command-service', 'query-reads']) {
      const backendIndex = components.findIndex((component) =>
        component.declarations.some(({ id }) => id === backendId),
      );
      expect(backendIndex).toBeGreaterThanOrEqual(0);
      expect(backendIndex).toBeLessThan(webComponentIndex);
    }
    expect(components[webComponentIndex]?.orderingOnlyDeclarationIds).toEqual([
      'api-service',
      'command-service',
      'query-reads',
    ]);
  });

  it('recognizes web hosts via archimancy.com/web-artifact-digest even without the component label', () => {
    const webByAnnotation = deployment('ssr-host', 'custom-web', {
      annotations: { 'archimancy.com/web-artifact-digest': 'sha256:abc' },
    });
    const queryReads = deployment('query-reads', 'query-gateway');

    const ordered = orderBackendBeforeWebWorkloads([webByAnnotation, queryReads]);
    const web = ordered.find(({ id }) => id === 'ssr-host');
    const backend = ordered.find(({ id }) => id === 'query-reads');

    expect(backend?.props.options?.waitForReady).toBe(true);
    expect(web?.orderingOnlyDependsOn).toEqual(['query-reads']);
  });

  it('leaves declarations unchanged when no web host or no serving backend exists', () => {
    const onlyBackends = [
      deployment('query-reads', 'query-gateway'),
      deployment('api-service', 'typed-http'),
    ];
    expect(orderBackendBeforeWebWorkloads(onlyBackends)).toBe(onlyBackends);

    const onlyWeb = [deployment('web-app', 'application-host')];
    expect(orderBackendBeforeWebWorkloads(onlyWeb)).toBe(onlyWeb);
  });

  it('skips edges that would create a cycle or stay within the same canonical component', () => {
    const webHost = deployment('web-app', 'application-host');
    const reverseBackend = deployment('callback-api', 'typed-http', {
      orderingOnlyDependsOn: ['web-app'],
    });
    const sharedBackend = deployment('shared-query', 'query-gateway', {
      dependsOn: ['web-app'],
    });
    const normalBackend = deployment('query-reads', 'query-gateway');

    const ordered = orderBackendBeforeWebWorkloads([
      webHost,
      reverseBackend,
      sharedBackend,
      normalBackend,
    ]);
    const byId = new Map(ordered.map((declaration) => [declaration.id, declaration]));

    // Only normalBackend gates web-app; reverse and shared-component backends are skipped.
    expect(byId.get('web-app')?.orderingOnlyDependsOn).toEqual(['query-reads']);
    expect(byId.get('query-reads')?.props.options?.waitForReady).toBe(true);
    expect(byId.get('callback-api')?.props.options).toBeUndefined();
    expect(byId.get('shared-query')?.props.options).toBeUndefined();

    // Resulting component graph remains strictly acyclic.
    expect(() => typeKroMaterializationComponents(ordered)).not.toThrow();
  });

  it('preserves existing orderingOnlyDependsOn entries and deduplicates', () => {
    const webHost = deployment('web-app', 'application-host', {
      orderingOnlyDependsOn: ['existing-prereq', 'query-reads'],
    });
    const existingPrereq = deployment('existing-prereq', 'workflow-worker');
    const queryReads = deployment('query-reads', 'query-gateway');

    const ordered = orderBackendBeforeWebWorkloads([existingPrereq, webHost, queryReads]);
    const web = ordered.find(({ id }) => id === 'web-app');
    expect(web?.orderingOnlyDependsOn).toEqual(['existing-prereq', 'query-reads']);
  });

  it('prevents cross-component cycles when two canonical components each contain a web host and a backend', () => {
    // C1 = {web-1, backend-1}, C2 = {web-2, backend-2}.
    // Declaration-level reachability would add both web-1 -> backend-2 and web-2 -> backend-1,
    // creating a C1 <-> C2 component cycle in typeKroMaterializationComponents.
    const web1 = deployment('web-1', 'application-host');
    const backend1 = deployment('backend-1', 'query-gateway', { dependsOn: ['web-1'] });
    const web2 = deployment('web-2', 'application-host');
    const backend2 = deployment('backend-2', 'typed-http', { schedulingDependsOn: ['web-2'] });

    const ordered = orderBackendBeforeWebWorkloads([web1, backend1, web2, backend2]);
    const components = typeKroMaterializationComponents(ordered);
    expect(components).toHaveLength(2);

    const byId = new Map(ordered.map((declaration) => [declaration.id, declaration]));
    expect(byId.get('web-1')?.orderingOnlyDependsOn).toEqual(['backend-2']);
    expect(byId.get('web-2')?.orderingOnlyDependsOn).toBeUndefined();
    expect(byId.get('backend-2')?.props.options?.waitForReady).toBe(true);
    expect(byId.get('backend-1')?.props.options).toBeUndefined();
  });

  it('respects a pre-existing cross-component orderingOnlyDependsOn edge when checking reachability', () => {
    // C1 = {web-1, backend-1}, C2 = {web-2, backend-2}, with pre-existing backend-2 -> backend-1 (C2 -> C1).
    // Adding web-1 -> backend-2 would create C1 -> C2 -> C1, so it must be skipped.
    const web1 = deployment('web-1', 'application-host');
    const backend1 = deployment('backend-1', 'query-gateway', { dependsOn: ['web-1'] });
    const web2 = deployment('web-2', 'application-host');
    const backend2 = deployment('backend-2', 'typed-http', {
      dependsOn: ['web-2'],
      orderingOnlyDependsOn: ['backend-1'],
    });

    const ordered = orderBackendBeforeWebWorkloads([web1, backend1, web2, backend2]);
    expect(() => typeKroMaterializationComponents(ordered)).not.toThrow();

    const byId = new Map(ordered.map((declaration) => [declaration.id, declaration]));
    expect(byId.get('web-1')?.orderingOnlyDependsOn).toBeUndefined();
    expect(byId.get('web-2')?.orderingOnlyDependsOn).toEqual(['backend-1']);
    expect(byId.get('backend-1')?.props.options?.waitForReady).toBe(true);
    expect(byId.get('backend-2')?.props.options).toBeUndefined();
  });

  it('excludes all asynchronous background worker kinds from gating web host rollouts', () => {
    const webHost = deployment('web-app', 'application-host');
    const reactiveWorker = deployment('reactive', 'reactive-worker');
    const workflowWorker = deployment('workflow', 'workflow-worker');
    const lakehousePublisher = deployment('lakehouse', 'lakehouse-publisher');

    const input = [
      webHost,
      reactiveWorker,
      workflowWorker,
      lakehousePublisher,
    ];
    const ordered = orderBackendBeforeWebWorkloads(input);
    expect(ordered).toBe(input);
    for (const declaration of ordered) {
      expect(declaration.orderingOnlyDependsOn).toBeUndefined();
      expect(declaration.props.options).toBeUndefined();
    }
  });
});
