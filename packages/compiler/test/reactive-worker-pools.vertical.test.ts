import { describe, expect, it } from 'vitest';
import type { GeneratedApplicationReactiveArtifact, GeneratedApplicationReactiveResource } from '../src/application-reactive/index.js';
import { consolidateGeneratedApplicationReactiveResources } from '../src/application-reactive/index.js';

const image = 'node:22-alpine@sha256:' + '1'.repeat(64);
const digest = 'sha256:' + 'a'.repeat(64);

function worker(name: string, options: {
  namespace?: string; replicas?: number; grace?: number;
  nodeSelector?: Readonly<Record<string, string>>; volume?: string;
  rbac?: boolean; extraNetwork?: boolean; image?: string; cpu?: string;
  disruption?: number; volumeReordered?: boolean; sidecar?: boolean;
  podPolicy?: Readonly<Record<string, unknown>>;
  deploymentPolicy?: Readonly<Record<string, unknown>>;
  portPolicy?: Readonly<Record<string, unknown>>;
  probePolicy?: Readonly<Record<string, unknown>>;
} = {}): GeneratedApplicationReactiveArtifact {
  const labels = { 'app.kubernetes.io/name': name, 'archimancy.com/graph': 'neutral-workers' };
  const metadata = { name, namespace: options.namespace ?? 'workers', labels };
  const resources: GeneratedApplicationReactiveResource[] = [
    {
      apiVersion: 'apps/v1', kind: 'Deployment', metadata,
      spec: {
        replicas: options.replicas ?? 1, strategy: { type: 'Recreate' },
        ...options.deploymentPolicy,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/digest': digest } },
          spec: {
            terminationGracePeriodSeconds: options.grace ?? 30,
            ...options.podPolicy,
            ...(options.nodeSelector ? { nodeSelector: options.nodeSelector } : {}),
            ...(options.rbac ? { serviceAccountName: name } : {}),
            ...(options.volume ? { volumes: [options.volumeReordered
              ? { secret: { secretName: options.volume }, name: 'token' }
              : { name: 'token', secret: { secretName: options.volume } }] } : {}),
            containers: [{
              name: 'runtime', image: options.image ?? image,
              command: ['node', '/app/runtime.mjs'],
              env: [{ name: 'HANDLER_ID', value: name }],
              ports: [{ name: 'http', containerPort: 8080, ...options.portPolicy }],
              readinessProbe: { httpGet: { path: '/ready', port: 'http' } },
              livenessProbe: { httpGet: { path: '/live', port: 'http' } },
              ...options.probePolicy,
              resources: { requests: { cpu: options.cpu ?? '50m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
            }, ...(options.sidecar ? [{
              name: 'sidecar', image: 'neutral-sidecar',
              command: ['node', '/sidecar.mjs'],
              env: [{ name: 'SIDECAR_OWNER', value: name }],
              resources: { requests: { cpu: '5m', memory: '16Mi' } },
            }] : [])],
          },
        },
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: options.extraNetwork ? ['Ingress', 'Egress'] : ['Ingress'],
        ingress: [{ ports: [{ protocol: 'TCP', port: 8080 }] }],
        ...(options.extraNetwork ? { egress: [] } : {}),
      },
    },
  ];
  if (options.rbac) resources.push({ apiVersion: 'v1', kind: 'ServiceAccount', metadata });
  if (options.disruption !== undefined) resources.push({
    apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata,
    spec: { minAvailable: options.disruption, selector: { matchLabels: labels } },
  });
  return {
    name, nodeId: 'streamProcessor.' + name, kind: 'streamProcessorWorker',
    sourcePath: '/neutral/' + name + '/runtime.mjs',
    sourceMapPath: '/neutral/' + name + '/runtime.mjs.map',
    manifestPath: '/neutral/' + name + '/artifact.json',
    metafilePath: '/neutral/' + name + '/metafile.json',
    digest, sizeBytes: 1,
    container: {
      image: options.image ?? image, imageName: name, tag: 'neutral',
      baseImage: image, contextPath: '/neutral/' + name,
      dockerfilePath: '/neutral/' + name + '/Dockerfile',
      entrypoint: 'runtime.mjs', command: ['node', '/app/runtime.mjs'],
      sourceDigest: digest,
    },
    resources, frameworkCredentials: [], credentialProjections: [], kubernetesPermissions: [],
  };
}

function placement(artifacts: readonly GeneratedApplicationReactiveArtifact[]) {
  return consolidateGeneratedApplicationReactiveResources({ graphName: 'neutral-workers', artifacts });
}
function deployments(resources: readonly GeneratedApplicationReactiveResource[]) {
  return resources.filter(resource => resource.kind === 'Deployment');
}

describe('stream worker Kubernetes Pod pools', () => {
  it('shares one default Pod while keeping two executable containers and identities', () => {
    const first = worker('first'), second = worker('second');
    const output = deployments(placement([first, second]));
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({
      spec: { template: { metadata: { annotations: {
        'archimancy.com/workload-members': 'first,second',
        'archimancy.com/worker-pool-placement': 'pod',
        'archimancy.com/worker-pool-members': '2',
      } }, spec: { containers: [
        expect.objectContaining({ name: 'first', env: expect.arrayContaining([{ name: 'HANDLER_ID', value: 'first' }]) }),
        expect.objectContaining({ name: 'second', env: expect.arrayContaining([{ name: 'HANDLER_ID', value: 'second' }]) }),
      ] } } },
    });
    expect(first.nodeId).not.toBe(second.nodeId);
    expect(first.resources[0]?.metadata.name).toBe('first');
  });

  it('is independent of registration order and metadata property order', () => {
    const a = worker('a', { nodeSelector: { pool: 'shared', tier: 'workers' } });
    const b = worker('b', { nodeSelector: { tier: 'workers', pool: 'shared' } });
    expect(placement([a, b])).toEqual(placement([b, a]));
  });

  it.each([
    { namespace: 'foreign' }, { replicas: 2 }, { grace: 60 },
    { nodeSelector: { pool: 'isolated' } }, { volume: 'other-token' }, { disruption: 1 },
  ])('splits incompatible Pod policy %j into separate Pods', difference => {
    expect(deployments(placement([worker('a'), worker('b', difference)]))).toHaveLength(2);
  });

  it('makes automatic compatibility splits visible and preserves Pod settings', () => {
    const output = deployments(placement([
      worker('a', { nodeSelector: { pool: 'a' }, grace: 45 }),
      worker('b', { nodeSelector: { pool: 'b' }, grace: 50 }),
    ]));
    expect(output).toHaveLength(2);
    expect(output).toEqual(expect.arrayContaining([
      expect.objectContaining({ spec: expect.objectContaining({ template: expect.objectContaining({ spec: expect.objectContaining({ nodeSelector: { pool: 'a' }, terminationGracePeriodSeconds: 45 }) }) }) }),
      expect.objectContaining({ spec: expect.objectContaining({ template: expect.objectContaining({ spec: expect.objectContaining({ nodeSelector: { pool: 'b' }, terminationGracePeriodSeconds: 50 }) }) }) }),
    ]));
    expect(output.every(entry => {
      const annotations = entry.metadata.annotations;
      return annotations !== null && typeof annotations === 'object'
        && Reflect.get(annotations, 'archimancy.com/worker-pool-compatibility') !== undefined;
    })).toBe(true);
  });

  it('preserves distinct container images, resource limits and environment values', () => {
    const output = deployments(placement([worker('a', { cpu: '25m', image: 'image-a' }), worker('b', { cpu: '200m', image: 'image-b' })]));
    expect(output[0]?.spec).toMatchObject({ template: { spec: { containers: [
      expect.objectContaining({ name: 'a', image: 'image-a', resources: expect.objectContaining({ requests: expect.objectContaining({ cpu: '25m' }) }) }),
      expect.objectContaining({ name: 'b', image: 'image-b', resources: expect.objectContaining({ requests: expect.objectContaining({ cpu: '200m' }) }) }),
    ] } } });
  });

  it('retains shared Pod policy and the exact disruption policy', () => {
    const output = placement([worker('a', { grace: 45, nodeSelector: { pool: 'shared' }, disruption: 1 }), worker('b', { grace: 45, nodeSelector: { pool: 'shared' }, disruption: 1 })]);
    expect(deployments(output)[0]?.spec).toMatchObject({ template: { spec: { terminationGracePeriodSeconds: 45, nodeSelector: { pool: 'shared' } } } });
    expect(output.filter(resource => resource.kind === 'PodDisruptionBudget')).toEqual([
      expect.objectContaining({ spec: expect.objectContaining({ minAvailable: 1 }) }),
    ]);
  });

  it('preserves complete common Deployment rollout policy', () => {
    const deploymentPolicy = {
      minReadySeconds: 7, progressDeadlineSeconds: 90, revisionHistoryLimit: 2,
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 0, maxUnavailable: 1 } },
    };
    const output = deployments(placement([
      worker('a', { deploymentPolicy }),
      worker('b', { deploymentPolicy }),
    ]));
    expect(output[0]?.spec).toMatchObject(deploymentPolicy);
    expect(placement([
      worker('a', { deploymentPolicy }),
      worker('b', { deploymentPolicy: { ...deploymentPolicy, minReadySeconds: 8 } }),
    ]).filter(resource => resource.kind === 'Deployment')).toHaveLength(2);
  });

  it('uses canonical equality for reordered volumes and refuses changed secret bindings', () => {
    const output = deployments(placement([
      worker('a', { volume: 'shared-token' }),
      worker('b', { volume: 'shared-token', volumeReordered: true }),
    ]));
    expect(output).toHaveLength(1);
    expect(output[0]?.spec).toMatchObject({ template: { spec: { volumes: [
      { name: 'token', secret: { secretName: 'shared-token' } },
    ] } } });
    expect(deployments(placement([
      worker('a', { volume: 'shared-token' }),
      worker('b', { volume: 'different-token', volumeReordered: true }),
    ]))).toHaveLength(2);
  });

  it.each(['hostNetwork', 'hostPID', 'hostIPC', 'shareProcessNamespace'])(
    'keeps %s dedicated', key => {
      const podPolicy = { [key]: true };
      expect(deployments(placement([worker('a', { podPolicy }), worker('b', { podPolicy })]))).toHaveLength(2);
    },
  );

  it('does not discard auxiliary containers or host port policy to obtain pooling', () => {
    const podPolicy = { initContainers: [{ name: 'init', image: 'neutral' }] };
    const dedicated = deployments(placement([worker('a', { podPolicy }), worker('b')]));
    expect(dedicated).toHaveLength(2);
    expect(dedicated).toEqual(expect.arrayContaining([expect.objectContaining({
      spec: expect.objectContaining({ template: expect.objectContaining({
        spec: expect.objectContaining(podPolicy),
      }) }),
    })]));
    expect(deployments(placement([worker('a', { portPolicy: { hostPort: 8080 } }), worker('b')]))).toHaveLength(2);
    expect(deployments(placement([worker('a', { portPolicy: { protocol: 'UDP' } }), worker('b')]))).toHaveLength(2);
  });

  it('keeps RBAC and unsupported networking dedicated without dropping resources', () => {
    const output = placement([worker('a', { rbac: true }), worker('b', { rbac: true })]);
    expect(deployments(output)).toHaveLength(2);
    expect(output.filter(resource => resource.kind === 'ServiceAccount')).toHaveLength(2);
    const networking = placement([worker('a', { extraNetwork: true }), worker('b')]);
    expect(deployments(networking)).toHaveLength(2);
    expect(networking).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'NetworkPolicy', spec: expect.objectContaining({ policyTypes: ['Ingress', 'Egress'], egress: [] }) })]));
  });

  it('preserves a valid ordinary sidecar Pod as a dedicated automatic artifact', () => {
    const original = worker('with-sidecar', { sidecar: true });
    const output = placement([original, worker('plain')]);
    const expectedDeployment = original.resources.find(resource => resource.kind === 'Deployment');
    const actualDeployment = deployments(output).find(resource => resource.metadata.name === 'with-sidecar');
    expect(deployments(output)).toHaveLength(2);
    expect(actualDeployment).toHaveProperty(
      'spec.template.spec.containers',
      expect.arrayContaining([
        expect.objectContaining({ name: 'runtime' }),
        expect.objectContaining({ name: 'sidecar', command: ['node', '/sidecar.mjs'], env: [{ name: 'SIDECAR_OWNER', value: 'with-sidecar' }] }),
      ]),
    );
    const expectedSpec = expectedDeployment?.spec;
    const template = expectedSpec?.template;
    if (!template || typeof template !== 'object' || Array.isArray(template)) throw new Error('Expected original Pod template.');
    expect(actualDeployment).toHaveProperty('spec.template.spec', Reflect.get(template, 'spec'));
    expect(output).toContainEqual(original.resources.find(resource => resource.kind === 'NetworkPolicy'));
    expect(actualDeployment).toHaveProperty(['metadata', 'annotations', 'archimancy.com/worker-pool-dedicated'], 'resource-ownership');
  });

  it('still rejects an absent or empty runtime container list', () => {
    const original = worker('a');
    for (const containers of [undefined, []]) {
      const resources = original.resources.map(resource => {
        if (resource.kind !== 'Deployment') return resource;
        const spec = resource.spec;
        const template = spec?.template;
        if (!template || typeof template !== 'object' || Array.isArray(template)) throw new Error('Expected original Pod template.');
        const pod = Reflect.get(template, 'spec');
        if (!pod || typeof pod !== 'object' || Array.isArray(pod)) throw new Error('Expected original Pod spec.');
        return { ...resource, spec: { ...spec, template: { ...template, spec: { ...pod, containers } } } };
      });
      expect(() => placement([{ ...original, resources }])).toThrow(/at least one runtime container/);
    }
  });

  it.each([
    { startupProbe: { exec: { command: ['node', '/startup.mjs'] } } },
    { startupProbe: { httpGet: { path: '/startup', port: 9090 } } },
    { readinessProbe: { exec: { command: ['node', '/check.mjs'] } } },
    { livenessProbe: { tcpSocket: { port: 'http' } } },
    { readinessProbe: { grpc: { port: 8080 } } },
    { readinessProbe: undefined },
    { readinessProbe: { httpGet: { path: '/ready', port: 9090 } } },
    { livenessProbe: { httpGet: { path: '/live', port: 'http', scheme: 'HTTPS' } } },
    { readinessProbe: { httpGet: { path: '/ready', port: 'http', host: '127.0.0.1' } } },
  ])('preserves unsupported probe policy as dedicated: %j', probePolicy => {
    const original = worker('probe-worker', { probePolicy });
    const output = placement([original, worker('plain')]);
    expect(deployments(output)).toHaveLength(2);
    const expectedTemplate = original.resources.find(resource => resource.kind === 'Deployment')?.spec?.template;
    if (!expectedTemplate || typeof expectedTemplate !== 'object' || Array.isArray(expectedTemplate)) throw new Error('Expected Pod template.');
    expect(deployments(output).find(resource => resource.metadata.name === 'probe-worker'))
      .toHaveProperty('spec.template.spec', Reflect.get(expectedTemplate, 'spec'));
  });

  it('retargets supported HTTP probes without adding a second action or losing policy', () => {
    const probePolicy = {
      readinessProbe: { httpGet: { path: '/ready', port: 8080 }, initialDelaySeconds: 2 },
      livenessProbe: { httpGet: { path: '/live', port: 'http', scheme: 'HTTP' }, timeoutSeconds: 3 },
      startupProbe: { httpGet: { path: '/live', port: 'http' }, periodSeconds: 5, failureThreshold: 60 },
    };
    const output = deployments(placement([worker('a', { probePolicy }), worker('b', { probePolicy })]));
    expect(output).toHaveLength(1);
    expect(output[0]).toHaveProperty('spec.template.spec.containers', expect.arrayContaining([
      expect.objectContaining({
        name: 'a',
        readinessProbe: { httpGet: { path: '/ready', port: 'health-0' }, initialDelaySeconds: 2 },
        livenessProbe: { httpGet: { path: '/live', port: 'health-0', scheme: 'HTTP' }, timeoutSeconds: 3 },
        startupProbe: { httpGet: { path: '/live', port: 'health-0' }, periodSeconds: 5, failureThreshold: 60 },
      }),
      expect.objectContaining({
        name: 'b',
        readinessProbe: { httpGet: { path: '/ready', port: 'health-1' }, initialDelaySeconds: 2 },
        livenessProbe: { httpGet: { path: '/live', port: 'health-1', scheme: 'HTTP' }, timeoutSeconds: 3 },
        startupProbe: { httpGet: { path: '/live', port: 'health-1' }, periodSeconds: 5, failureThreshold: 60 },
      }),
    ]));
  });

  it('bounds automatic pools', () => {
    const automatic = Array.from({ length: 9 }, (_, index) => worker('worker-' + index));
    expect(deployments(placement(automatic))).toHaveLength(2);
  });

  it('rejects duplicate members', () => {
    expect(() => placement([worker('same'), worker('same')])).toThrow(/unique/);
  });
});
