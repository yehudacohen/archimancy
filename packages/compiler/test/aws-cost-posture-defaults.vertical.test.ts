import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, ApplicationHost, IdentityProvider, type, WorkflowEngine } from '@archimancy/archimancy';
import { normalizeHorizontalPodAutoscalerBehavior } from '@archimancy/core/kubernetes-schema';
import {
  defaultApplicationDeploymentPosture,
  defaultApplicationPlatformPosture,
} from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHost } from '../src/application-host/index.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import {
  applyApplicationPostureToResources,
  applyApplicationWorkloadSizing,
  assertRecommendationOnlyVpa,
  computeWorkloadSizingFromMetrics,
  parseApplicationWorkloadSizingFile,
  recommendationOnlyVerticalPodAutoscaler,
  validateApplicationPodDisruptionBudgetSelectors,
} from '../src/application-workload-sizing.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';

function singleOrMultiHttpGraph(replicas: number) {
  const sample = app('neutral-cost-app', { namespace: 'neutral-ns' });
  sample.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'neutral-cost-app',
    subject: 'reader',
    audience: ['neutral-cost-app'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  const rows = pgTable('neutral_cost_rows', { id: text('id').primaryKey() });
  const database = sample.database.postgres('main', { schema: { rows } });
  sample.model(rows, { name: 'NeutralRow', database });
  sample.http('api', { replicas }).post('ping', '/ping', {
    input: type({ value: 'string' }),
    output: type({ value: 'string' }),
  }, async ({ input }) => input).public();
  const graph = applicationGraphFor(sample.composition);
  if (!graph) throw new Error('Expected neutral HTTP graph.');
  return graph;
}

describe('AWS-on-Kubernetes cost and posture compiler defaults', () => {
  it('derives cost posture for dev/staging and availability posture for production', () => {
    expect(defaultApplicationDeploymentPosture('dev')).toBe('cost');
    expect(defaultApplicationDeploymentPosture('staging')).toBe('cost');
    expect(defaultApplicationDeploymentPosture('preview-pr-12')).toBe('cost');
    expect(defaultApplicationDeploymentPosture('production')).toBe('availability');
    expect(defaultApplicationDeploymentPosture('prod')).toBe('availability');

    expect(defaultApplicationPlatformPosture([{ name: 'dev' }, { name: 'staging' }])).toBe('cost');
    expect(defaultApplicationPlatformPosture([{ name: 'staging' }, { name: 'production' }])).toBe('availability');
  });

  it('emits PDB (maxUnavailable: 1) and HPA ONLY for HTTP services with > 1 replica, and realistic 25m CPU requests', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-http-scaling-'));
    try {
      const [singleArtifact] = await emitGeneratedApplicationHttpServers({
        graph: singleOrMultiHttpGraph(1),
        outDir: join(outDir, 'single'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(singleArtifact).toBeDefined();
      expect(singleArtifact?.resources.filter((resource) => resource.kind === 'PodDisruptionBudget')).toEqual([]);
      expect(singleArtifact?.resources.filter((resource) => resource.kind === 'HorizontalPodAutoscaler')).toEqual([]);
      const singleDeploy = singleArtifact?.resources.find((resource) => resource.kind === 'Deployment');
      expect(singleDeploy).toMatchObject({
        spec: {
          replicas: 1,
          template: {
            spec: {
              containers: [
                expect.objectContaining({
                  resources: {
                    requests: { cpu: '25m', memory: '256Mi' },
                    limits: { cpu: '1', memory: '512Mi' },
                  },
                }),
              ],
            },
          },
        },
      });

      const [multiArtifact] = await emitGeneratedApplicationHttpServers({
        graph: singleOrMultiHttpGraph(3),
        outDir: join(outDir, 'multi'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(multiArtifact?.resources.filter((resource) => resource.kind === 'PodDisruptionBudget')).toEqual([
        expect.objectContaining({
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          spec: expect.objectContaining({ maxUnavailable: 1 }),
        }),
      ]);
      expect(multiArtifact?.resources.filter((resource) => resource.kind === 'HorizontalPodAutoscaler')).toEqual([
        expect.objectContaining({
          apiVersion: 'autoscaling/v2',
          kind: 'HorizontalPodAutoscaler',
          spec: expect.objectContaining({
            minReplicas: 3,
            maxReplicas: 6,
          }),
        }),
      ]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('emits maxUnavailable: 1 PDB and HPA for multi-replica ApplicationHost and omits both for single-replica', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-host-scaling-'));
    try {
      const entrypoint = join(outDir, 'application.ts');
      await writeFile(entrypoint, 'export {};\n', 'utf8');
      const webRoot = join(outDir, 'dist', 'web');
      const manifestRoot = join(outDir, '.archimancy', 'web-artifacts');
      await mkdir(join(webRoot, 'server'), { recursive: true });
      await mkdir(manifestRoot, { recursive: true });
      const serverBytes = Buffer.from('export default function handler() {}\n');
      await writeFile(join(webRoot, 'server', 'index.mjs'), serverBytes);
      const artifacts = [{ path: 'server/index.mjs', bytes: serverBytes.length, digest: createHash('sha256').update(serverBytes).digest('hex') }];
      await writeFile(join(manifestRoot, 'server.json'), JSON.stringify({
        apiVersion: 'archimancy.webArtifact/v1alpha1',
        kind: 'ApplicationWebArtifact',
        application: 'application.ts',
        output: 'dist/web',
        target: 'server',
        queryValidationProtocol: jsonSchemaCallableValidationProtocol,
        digest: 'sha256:' + createHash('sha256').update(JSON.stringify(artifacts)).digest('hex'),
        entrypoint: 'server/index.mjs',
        artifacts,
      }), 'utf8');

      const buildHost = async (replicas: number) => {
        const sample = app('neutral-host', { namespace: 'neutral-ns' });
        sample.provide(ApplicationHost, ApplicationHost.kubernetes({
          name: 'neutral-host-web',
          namespace: 'neutral-ns',
          image: 'registry.example.test/neutral-host@sha256:' + 'a'.repeat(64),
          replicas,
        }));
        const graph = applicationGraphFor(sample.composition);
        if (!graph) throw new Error('Expected ApplicationHost graph.');
        return emitGeneratedApplicationHost({ graph, entrypoint, outDir: join(outDir, `r-${replicas}`) });
      };

      const single = await buildHost(1);
      expect(single.filter((resource) => resource.kind === 'PodDisruptionBudget')).toEqual([]);
      expect(single.filter((resource) => resource.kind === 'HorizontalPodAutoscaler')).toEqual([]);
      expect(single.find((resource) => resource.kind === 'Deployment')).toMatchObject({
        spec: {
          template: {
            spec: {
              containers: [expect.objectContaining({ resources: { requests: { cpu: '25m', memory: '128Mi' }, limits: { memory: '256Mi' } } })],
            },
          },
        },
      });

      const multi = await buildHost(2);
      expect(multi.filter((resource) => resource.kind === 'PodDisruptionBudget')).toEqual([
        expect.objectContaining({ spec: expect.objectContaining({ maxUnavailable: 1 }) }),
      ]);
      expect(multi.filter((resource) => resource.kind === 'HorizontalPodAutoscaler')).toEqual([
        expect.objectContaining({
          apiVersion: 'autoscaling/v2',
          kind: 'HorizontalPodAutoscaler',
          spec: expect.objectContaining({ minReplicas: 2, maxReplicas: 4 }),
        }),
      ]);
      const defaultHostHpa = multi.find((resource) => resource.kind === 'HorizontalPodAutoscaler');
      expect(defaultHostHpa ? Reflect.get(defaultHostHpa, 'spec') : undefined).not.toHaveProperty('behavior');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('supports optional autoscaling/v2 HPA behavior on HTTP servers and ApplicationHost and rejects invalid windows', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-hpa-behavior-'));
    try {
      const behavior = {
        scaleDown: { stabilizationWindowSeconds: 300, selectPolicy: 'Min' as const },
        scaleUp: { stabilizationWindowSeconds: 0, selectPolicy: 'Max' as const },
      };

      // Default HTTP server HPA omits spec.behavior completely.
      const [defaultHttp] = await emitGeneratedApplicationHttpServers({
        graph: singleOrMultiHttpGraph(2),
        outDir: join(outDir, 'http-default'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const defaultHttpHpa = defaultHttp?.resources.find((resource) => resource.kind === 'HorizontalPodAutoscaler');
      expect(defaultHttpHpa ? Reflect.get(defaultHttpHpa, 'spec') : undefined).not.toHaveProperty('behavior');

      // Configured HTTP server HPA emits exact spec.behavior.
      const httpSample = app('neutral-hpa-http', { namespace: 'neutral-ns' });
      httpSample.provide(IdentityProvider, IdentityProvider.deterministic({
        mode: 'starter',
        application: 'neutral-hpa-http',
        subject: 'reader',
        audience: ['neutral-hpa-http'],
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
      }));
      const rows = pgTable('neutral_hpa_rows', { id: text('id').primaryKey() });
      const database = httpSample.database.postgres('main', { schema: { rows } });
      httpSample.model(rows, { name: 'NeutralHpaRow', database });
      httpSample.http('api', { replicas: 2, autoscaling: { behavior } }).post('ping', '/ping', {
        input: type({ value: 'string' }),
        output: type({ value: 'string' }),
      }, async ({ input }) => input).public();
      const httpGraph = applicationGraphFor(httpSample.composition);
      if (!httpGraph) throw new Error('Expected neutral HPA HTTP graph.');
      const [configuredHttp] = await emitGeneratedApplicationHttpServers({
        graph: httpGraph,
        outDir: join(outDir, 'http-behavior'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(configuredHttp?.resources.find((resource) => resource.kind === 'HorizontalPodAutoscaler')).toMatchObject({
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        spec: {
          minReplicas: 2,
          maxReplicas: 4,
          behavior,
        },
      });

      // Configured ApplicationHost HPA emits exact spec.behavior.
      const entrypoint = join(outDir, 'application.ts');
      await writeFile(entrypoint, 'export {};\n', 'utf8');
      const webRoot = join(outDir, 'dist', 'web');
      const manifestRoot = join(outDir, '.archimancy', 'web-artifacts');
      await mkdir(join(webRoot, 'server'), { recursive: true });
      await mkdir(manifestRoot, { recursive: true });
      const serverBytes = Buffer.from('export default function handler() {}\n');
      await writeFile(join(webRoot, 'server', 'index.mjs'), serverBytes);
      const artifacts = [{ path: 'server/index.mjs', bytes: serverBytes.length, digest: createHash('sha256').update(serverBytes).digest('hex') }];
      await writeFile(join(manifestRoot, 'server.json'), JSON.stringify({
        apiVersion: 'archimancy.webArtifact/v1alpha1',
        kind: 'ApplicationWebArtifact',
        application: 'application.ts',
        output: 'dist/web',
        target: 'server',
        queryValidationProtocol: jsonSchemaCallableValidationProtocol,
        digest: 'sha256:' + createHash('sha256').update(JSON.stringify(artifacts)).digest('hex'),
        entrypoint: 'server/index.mjs',
        artifacts,
      }), 'utf8');

      const hostSample = app('neutral-hpa-host', { namespace: 'neutral-ns' });
      hostSample.provide(ApplicationHost, ApplicationHost.kubernetes({
        name: 'neutral-hpa-host-web',
        namespace: 'neutral-ns',
        image: 'registry.example.test/neutral-hpa-host@sha256:' + 'a'.repeat(64),
        replicas: 2,
        autoscaling: { behavior },
      }));
      const hostGraph = applicationGraphFor(hostSample.composition);
      if (!hostGraph) throw new Error('Expected neutral HPA ApplicationHost graph.');
      const hostResources = await emitGeneratedApplicationHost({
        graph: hostGraph,
        entrypoint,
        outDir: join(outDir, 'host-behavior'),
      });
      expect(hostResources.find((resource) => resource.kind === 'HorizontalPodAutoscaler')).toMatchObject({
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        spec: {
          minReplicas: 2,
          maxReplicas: 4,
          behavior,
        },
      });

      // Empty behavior objects normalize to undefined so spec.behavior stays omitted.
      expect(normalizeHorizontalPodAutoscalerBehavior(undefined, 'test')).toBeUndefined();
      expect(normalizeHorizontalPodAutoscalerBehavior({}, 'test')).toBeUndefined();
      expect(normalizeHorizontalPodAutoscalerBehavior({ scaleDown: {} }, 'test')).toBeUndefined();

      // Out-of-range, non-integer, and malformed windows/policies fail closed.
      for (const badWindow of [-1, 3_601, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '300']) {
        expect(() => normalizeHorizontalPodAutoscalerBehavior(
          { scaleDown: { stabilizationWindowSeconds: badWindow } },
          'test',
        )).toThrow(/HPA_BEHAVIOR_INVALID/u);
      }
      expect(() => normalizeHorizontalPodAutoscalerBehavior(
        { scaleUp: { selectPolicy: 'Average' } },
        'test',
      )).toThrow(/HPA_BEHAVIOR_INVALID/u);

      // Unknown keys fail closed at both autoscaling.behavior and scaleDown/scaleUp levels.
      expect(() => normalizeHorizontalPodAutoscalerBehavior(
        { extraKey: true },
        'test',
      )).toThrow(/HPA_BEHAVIOR_INVALID:.*extraKey.*allowed keys are scaleDown, scaleUp/u);
      expect(() => normalizeHorizontalPodAutoscalerBehavior(
        { policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] },
        'test',
      )).toThrow(/HPA_BEHAVIOR_INVALID:.*policies.*allowed keys are scaleDown, scaleUp/u);
      for (const direction of ['scaleDown', 'scaleUp'] as const) {
        expect(() => normalizeHorizontalPodAutoscalerBehavior(
          { [direction]: { policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] } },
          'test',
        )).toThrow(/HPA_BEHAVIOR_INVALID:.*policies.*allowed keys are stabilizationWindowSeconds, selectPolicy/u);
        expect(() => normalizeHorizontalPodAutoscalerBehavior(
          { [direction]: { stabilizationWindowSeconds: 60, policies: undefined } },
          'test',
        )).toThrow(/HPA_BEHAVIOR_INVALID:.*policies.*allowed keys are stabilizationWindowSeconds, selectPolicy/u);
      }
      expect(() => ApplicationHost.kubernetes({
        replicas: 2,
        // typecast: intentionally pass unsupported HPA behavior key to verify fail-closed runtime validation.
        autoscaling: { behavior: { extraKey: true } as unknown as typeof behavior },
      })).toThrow(/HPA_BEHAVIOR_INVALID:.*extraKey/u);
      expect(() => ApplicationHost.kubernetes({
        replicas: 2,
        // typecast: intentionally pass unsupported HPA scaleDown.policies key to verify fail-closed runtime validation.
        autoscaling: { behavior: { scaleDown: { policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] } } as unknown as typeof behavior },
      })).toThrow(/HPA_BEHAVIOR_INVALID:.*policies/u);
      for (const [label, invalidBehavior, expectedKey] of [
        ['extra-key', { extraKey: true }, 'extraKey'],
        ['scale-down-policies', { scaleDown: { policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] } }, 'policies'],
        ['scale-up-policies', { scaleUp: { policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] } }, 'policies'],
      ] as const) {
        const invalidSample = app(`neutral-hpa-invalid-${label}`, { namespace: 'neutral-ns' });
        invalidSample.http('api', {
          replicas: 2,
          // typecast: intentionally pass unsupported HPA behavior key to verify fail-closed graph compilation.
          autoscaling: { behavior: invalidBehavior as unknown as typeof behavior },
        }).post('ping', '/ping', {
          input: type({ value: 'string' }),
          output: type({ value: 'string' }),
        }, async ({ input }) => input).public();
        expect(() => applicationGraphFor(invalidSample.composition)).toThrow(
          new RegExp(`HPA_BEHAVIOR_INVALID:.*${expectedKey}`, 'u'),
        );
      }

      // Authoring layer fails closed even when replicas === 1.
      expect(() => ApplicationHost.kubernetes({
        replicas: 1,
        autoscaling: { behavior: { scaleDown: { stabilizationWindowSeconds: 3_601 } } },
      })).toThrow(/HPA_BEHAVIOR_INVALID/u);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('allows KEDA scale-to-zero in cost posture and enforces >= 1 minReplicaCount in availability posture, plus primary-AZ placement', () => {
    const sample = app('neutral-queue-app', { namespace: 'neutral-ns' });
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'neutral-hatchet',
      namespace: 'neutral-ns',
      tenantId: '11111111-1111-1111-1111-111111111111',
      worker: {
        scaling: { mode: 'kedaHatchetSlots', maxReplicas: 6 },
      },
    }));
    sample.workflow(
      'neutral.work.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected workflow graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker.');

    const baseResources = workflowResources(
      workflowContract(graph, worker),
      'neutral-worker',
      'registry.example.test/neutral-worker:v1',
      'sha256:test',
      false,
    );

    const costResources = applyApplicationPostureToResources(baseResources, {
      posture: 'cost',
      statelessPlacement: { preferredAvailabilityZone: 'us-east-1a' },
    });
    expect(costResources.find((resource) => resource.kind === 'ScaledObject')).toMatchObject({
      apiVersion: 'keda.sh/v1alpha1',
      kind: 'ScaledObject',
      spec: { minReplicaCount: 0, maxReplicaCount: 6 },
    });
    // typecast: Deployment manifest shape from compiler output for scheduling assertion.
    const costDeployment = costResources.find((resource) => resource.kind === 'Deployment') as {
      spec?: { template?: { spec?: { nodeSelector?: Record<string, unknown>; affinity?: Record<string, unknown> } } };
    } | undefined;
    expect(costDeployment?.spec?.template?.spec?.nodeSelector?.['topology.kubernetes.io/zone']).toBeUndefined();
    expect(costDeployment?.spec?.template?.spec?.nodeSelector?.['archimancy.com/capacity-class']).toBeUndefined();
    expect(JSON.stringify(costDeployment?.spec?.template?.spec?.affinity)).not.toContain('requiredDuringSchedulingIgnoredDuringExecution');
    expect(costDeployment?.spec?.template?.spec?.affinity).toMatchObject({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [
                { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] },
              ],
            },
          },
        ],
      },
    });

    const availabilityResources = applyApplicationPostureToResources(baseResources, {
      posture: 'availability',
    });
    expect(availabilityResources.find((resource) => resource.kind === 'ScaledObject')).toMatchObject({
      apiVersion: 'keda.sh/v1alpha1',
      kind: 'ScaledObject',
      spec: { minReplicaCount: 1, maxReplicaCount: 6 },
    });
  });

  it('computes reviewed sizing from metrics-server + recommendation-only VPA (updateMode: Off), refuses auto VPA, and applies sizing + heap ceiling', () => {
    const vpaManifest = recommendationOnlyVerticalPodAutoscaler({
      name: 'neutral-api-vpa',
      namespace: 'neutral-ns',
      targetDeployment: 'neutral-api',
    });
    expect(vpaManifest).toMatchObject({
      apiVersion: 'autoscaling.k8s.io/v1',
      kind: 'VerticalPodAutoscaler',
      spec: {
        targetRef: { kind: 'Deployment', name: 'neutral-api' },
        updatePolicy: { updateMode: 'Off' },
      },
    });

    expect(() => assertRecommendationOnlyVpa({
      metadata: { name: 'unsafe-vpa' },
      spec: { targetRef: { kind: 'Deployment', name: 'neutral-api' }, updatePolicy: { updateMode: 'Auto' } },
    })).toThrow(/VPA_UPDATE_MODE_FORBIDDEN/u);

    const sizing = computeWorkloadSizingFromMetrics({
      namespace: 'neutral-ns',
      generatedAt: '2026-12-08T00:00:00.000Z',
      podMetrics: {
        items: [
          {
            metadata: { name: 'neutral-api-7f8b9c6d5-abcde', labels: { 'app.kubernetes.io/name': 'neutral-api' } },
            timestamp: '2026-12-08T00:00:00Z',
            containers: [{ name: 'http', usage: { cpu: '12m', memory: '140Mi' } }],
          },
        ],
      },
      vpaList: {
        items: [
          {
            metadata: { name: 'neutral-api-vpa' },
            spec: { targetRef: { kind: 'Deployment', name: 'neutral-api' }, updatePolicy: { updateMode: 'Off' } },
            status: {
              recommendation: {
                containerRecommendations: [
                  {
                    containerName: 'http',
                    target: { cpu: '25m', memory: '180Mi' },
                    upperBound: { cpu: '300m', memory: '384Mi' },
                  },
                ],
              },
            },
          },
        ],
      },
    });

    const parsed = parseApplicationWorkloadSizingFile(JSON.stringify(sizing));
    expect(parsed.source).toBe('combined');
    expect(parsed.workloads['neutral-api']).toMatchObject({
      requests: { cpu: '25m', memory: '192Mi' },
      limits: { cpu: '300m', memory: '384Mi' },
    });

    const deployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'neutral-api', namespace: 'neutral-ns' },
      spec: {
        replicas: 1,
        template: {
          spec: {
            containers: [{
              name: 'http',
              env: [{ name: 'NODE_OPTIONS', value: '--max-old-space-size=384' }],
              resources: { requests: { cpu: '25m', memory: '256Mi' }, limits: { cpu: '1', memory: '512Mi' } },
            }],
          },
        },
      },
    };
    const [sized] = applyApplicationWorkloadSizing([deployment], parsed);
    expect(sized).toMatchObject({
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'http',
              // 75% of 384Mi = 288Mi
              env: [{ name: 'NODE_OPTIONS', value: '--max-old-space-size=288' }],
              resources: {
                requests: { cpu: '25m', memory: '192Mi' },
                limits: { cpu: '300m', memory: '384Mi' },
              },
            }],
          },
        },
      },
    });
  });

  it('applies resilience.preferStable.workloads (toleration, preferred nodeAffinity, hostname spread with labelSelector) only to matching Deployments', () => {
    const deployments = [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'sample-web', namespace: 'sample-prod', labels: { 'app.kubernetes.io/name': 'web' } },
        spec: {
          replicas: 2,
          selector: { matchLabels: { 'app.kubernetes.io/name': 'web' } },
          template: {
            metadata: { labels: { 'app.kubernetes.io/name': 'web' } },
            spec: { containers: [{ name: 'web', image: 'example.invalid/web:1' }] },
          },
        },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'sample-batch', namespace: 'sample-prod', labels: { 'app.kubernetes.io/name': 'batch' } },
        spec: {
          replicas: 1,
          selector: { matchLabels: { 'app.kubernetes.io/name': 'batch' } },
          template: {
            metadata: { labels: { 'app.kubernetes.io/name': 'batch' } },
            spec: { containers: [{ name: 'batch', image: 'example.invalid/batch:1' }] },
          },
        },
      },
    ];

    const updated = applyApplicationPostureToResources(deployments, {
      resilience: {
        preferStable: {
          workloads: ['web'],
          toleration: { key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' },
          nodeAffinity: { key: 'archimancy.com/capacity-class', value: 'stable', weight: 100 },
          topologySpreadConstraints: [{ topologyKey: 'kubernetes.io/hostname', maxSkew: 1, whenUnsatisfiable: 'ScheduleAnyway' }],
        },
      },
    });

    // typecast: Deployment manifest spec is structurally checked in the assertions below.
    const webPodSpec = (updated[0]?.spec as { template?: { spec?: Record<string, unknown> } })?.template?.spec;
    expect(webPodSpec?.tolerations).toEqual([
      { key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' },
    ]);
    expect(webPodSpec?.affinity).toEqual({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
            },
          },
        ],
      },
    });
    expect(webPodSpec?.topologySpreadConstraints).toEqual([
      {
        topologyKey: 'kubernetes.io/hostname',
        maxSkew: 1,
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      },
    ]);

    // typecast: Deployment manifest spec is structurally checked in the assertions below.
    const batchPodSpec = (updated[1]?.spec as { template?: { spec?: Record<string, unknown> } })?.template?.spec;
    expect(batchPodSpec?.tolerations).toBeUndefined();
    expect(batchPodSpec?.affinity).toBeUndefined();
    expect(batchPodSpec?.topologySpreadConstraints).toBeUndefined();
  });

  it('omits karpenter.sh/capacity-type topology spread from preferStable workloads while preserving zone/hostname spread and keeping it on non-preferStable siblings', () => {
    const readPodSpec = (resource: { readonly spec?: unknown } | undefined) => {
      const spec = resource?.spec && typeof resource.spec === 'object' ? Reflect.get(resource.spec, 'template') : undefined;
      const podSpec = spec && typeof spec === 'object' ? Reflect.get(spec, 'spec') : undefined;
      return podSpec && typeof podSpec === 'object' ? podSpec : undefined;
    };
    const makeDeployment = (name: string, workload: string, spreadKeys: readonly string[]) => ({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name, namespace: 'sample-prod', labels: { 'app.kubernetes.io/name': workload } },
      spec: {
        replicas: 2,
        selector: { matchLabels: { 'app.kubernetes.io/name': workload } },
        template: {
          metadata: { labels: { 'app.kubernetes.io/name': workload } },
          spec: {
            containers: [{ name: workload, image: `example.invalid/${workload}:1` }],
            topologySpreadConstraints: spreadKeys.map((topologyKey) => ({
              maxSkew: 1,
              topologyKey,
              whenUnsatisfiable: 'ScheduleAnyway',
              labelSelector: { matchLabels: { 'app.kubernetes.io/name': workload } },
            })),
          },
        },
      },
    });
    const baseResilience = {
      preferStable: {
        workloads: ['web'],
        toleration: { key: 'archimancy.com/capacity-class', operator: 'Equal' as const, value: 'stable', effect: 'NoSchedule' as const },
        nodeAffinity: { key: 'archimancy.com/capacity-class', value: 'stable', weight: 100 as const },
        topologySpreadConstraints: [] as const,
      },
    };

    // Cost posture: inherited spread only contains karpenter.sh/capacity-type; omit topologySpreadConstraints completely on preferStable.
    const costUpdated = applyApplicationPostureToResources(
      [
        makeDeployment('sample-web', 'web', ['karpenter.sh/capacity-type']),
        makeDeployment('sample-batch', 'batch', ['karpenter.sh/capacity-type']),
      ],
      { posture: 'cost', resilience: baseResilience },
    );
    const costWebPod = readPodSpec(costUpdated[0]);
    expect(costWebPod).not.toHaveProperty('topologySpreadConstraints');
    expect(costWebPod ? Reflect.get(costWebPod, 'affinity') : undefined).toEqual({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
            },
          },
        ],
      },
    });
    const costBatchPod = readPodSpec(costUpdated[1]);
    expect(costBatchPod ? Reflect.get(costBatchPod, 'topologySpreadConstraints') : undefined).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'karpenter.sh/capacity-type',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'batch' } },
      },
    ]);

    // Multi-AZ availability posture: strip karpenter.sh/capacity-type, preserve topology.kubernetes.io/zone, and append kubernetes.io/hostname.
    const availabilityUpdated = applyApplicationPostureToResources(
      [
        makeDeployment('sample-web', 'web', ['topology.kubernetes.io/zone', 'karpenter.sh/capacity-type']),
        makeDeployment('sample-batch', 'batch', ['topology.kubernetes.io/zone', 'karpenter.sh/capacity-type']),
      ],
      {
        posture: 'availability',
        resilience: {
          preferStable: {
            ...baseResilience.preferStable,
            topologySpreadConstraints: [{ topologyKey: 'kubernetes.io/hostname', maxSkew: 1, whenUnsatisfiable: 'ScheduleAnyway' }],
          },
        },
      },
    );
    const availabilityWebPod = readPodSpec(availabilityUpdated[0]);
    expect(availabilityWebPod ? Reflect.get(availabilityWebPod, 'topologySpreadConstraints') : undefined).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'topology.kubernetes.io/zone',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      },
      {
        maxSkew: 1,
        topologyKey: 'kubernetes.io/hostname',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      },
    ]);
    expect(availabilityWebPod ? Reflect.get(availabilityWebPod, 'affinity') : undefined).toEqual({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
            },
          },
        ],
      },
    });
    const availabilityBatchPod = readPodSpec(availabilityUpdated[1]);
    expect(availabilityBatchPod ? Reflect.get(availabilityBatchPod, 'topologySpreadConstraints') : undefined).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'topology.kubernetes.io/zone',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'batch' } },
      },
      {
        maxSkew: 1,
        topologyKey: 'karpenter.sh/capacity-type',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'batch' } },
      },
    ]);
  });

  it('validates PodDisruptionBudget selectors across combined multi-group artifacts instead of per batch', () => {
    const resilience = {
      podDisruptionBudgets: [{ workload: 'web', minAvailable: 1 }],
    };
    const webGroup = [{
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-web', namespace: 'sample-prod', labels: { 'app.kubernetes.io/name': 'web' } },
      spec: {
        replicas: 2,
        selector: { matchLabels: { 'app.kubernetes.io/name': 'web' } },
        template: {
          metadata: { labels: { 'app.kubernetes.io/name': 'web' } },
          spec: { containers: [{ name: 'web', image: 'example.invalid/web:1' }] },
        },
      },
    }];
    const workerGroup = [{
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-worker', namespace: 'sample-prod', labels: { 'app.kubernetes.io/name': 'worker' } },
      spec: {
        replicas: 1,
        selector: { matchLabels: { 'app.kubernetes.io/name': 'worker' } },
        template: {
          metadata: { labels: { 'app.kubernetes.io/name': 'worker' } },
          spec: { containers: [{ name: 'worker', image: 'example.invalid/worker:1' }] },
        },
      },
    }];
    const jobGroup = [{
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: { name: 'sample-job', namespace: 'sample-prod' },
      spec: { template: { spec: { containers: [{ name: 'job', image: 'example.invalid/job:1' }] } } },
    }];
    const emptyGroup: typeof webGroup = [];

    // Per-batch posture application succeeds for every group (including worker, Job, and empty groups).
    const finalizedAll = [
      ...applyApplicationPostureToResources(webGroup, { resilience }),
      ...applyApplicationPostureToResources(workerGroup, { resilience }),
      ...applyApplicationPostureToResources(jobGroup, { resilience }),
      ...applyApplicationPostureToResources(emptyGroup, { resilience }),
    ];

    // Whole-application PDB selector check passes when `web` exists in any emitted group.
    expect(() => validateApplicationPodDisruptionBudgetSelectors(finalizedAll, resilience)).not.toThrow();

    // Fails closed when a declared PDB selector matches zero emitted Deployments across all groups.
    expect(() => validateApplicationPodDisruptionBudgetSelectors(finalizedAll, {
      podDisruptionBudgets: [
        { workload: 'web', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'typo-web' } },
      ],
    })).toThrow(/PRODUCT_RESILIENCE_INVALID: PodDisruptionBudget for workload "web".*matches no emitted Deployment/u);

    // Fails closed when a declared PDB overlaps a compiler-emitted PDB for the same workload.
    const withCompilerPdb = [
      ...finalizedAll,
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name: 'sample-web', namespace: 'sample-prod' },
        spec: { maxUnavailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'web' } } },
      },
    ];
    expect(() => validateApplicationPodDisruptionBudgetSelectors(withCompilerPdb, resilience))
      .toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*sample-web/u);

    // Fails closed when two declared PDBs overlap on the same Deployment.
    expect(() => validateApplicationPodDisruptionBudgetSelectors(finalizedAll, {
      podDisruptionBudgets: [
        { workload: 'web', minAvailable: 1 },
        { workload: 'web-copy', maxUnavailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'web' } },
      ],
    })).toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB/u);

    // Fails closed when a compiler-emitted PDB uses matchExpressions that overlap the declared PDB.
    const withExprOverlapPdb = [
      ...finalizedAll,
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name: 'sample-shared', namespace: 'sample-prod' },
        spec: {
          maxUnavailable: 1,
          selector: { matchExpressions: [{ key: 'app.kubernetes.io/name', operator: 'In', values: ['web', 'api'] }] },
        },
      },
    ];
    expect(() => validateApplicationPodDisruptionBudgetSelectors(withExprOverlapPdb, resilience))
      .toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*sample-shared/u);

    // Admits a compiler-emitted PDB whose matchExpressions exclude the declared workload.
    const withExprDisjointPdb = [
      ...finalizedAll,
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name: 'sample-others', namespace: 'sample-prod' },
        spec: {
          maxUnavailable: 1,
          selector: { matchExpressions: [{ key: 'app.kubernetes.io/name', operator: 'NotIn', values: ['web'] }] },
        },
      },
    ];
    expect(() => validateApplicationPodDisruptionBudgetSelectors(withExprDisjointPdb, resilience)).not.toThrow();

    // Fails closed when a compiler-emitted PDB has an empty selector {} (matches all pods).
    const withEmptySelectorPdb = [
      ...finalizedAll,
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name: 'sample-all', namespace: 'sample-prod' },
        spec: { maxUnavailable: 1, selector: {} },
      },
    ];
    expect(() => validateApplicationPodDisruptionBudgetSelectors(withEmptySelectorPdb, resilience))
      .toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*sample-all/u);
  });
});
