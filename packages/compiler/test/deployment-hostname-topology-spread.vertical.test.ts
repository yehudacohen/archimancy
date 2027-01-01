import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, ApplicationHost, IdentityProvider, type } from '@archimancy/archimancy';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHost } from '../src/application-host/index.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import {
  consolidateGeneratedApplicationReactiveResources,
  type GeneratedApplicationReactiveArtifact,
} from '../src/application-reactive/index.js';
import {
  generatedHostnameTopologySpreadConstraints,
  generatedPreferredHostnamePodAntiAffinity,
  withDefaultPreferredHostnamePodAntiAffinity,
} from '../src/generated-worker-prelude.js';

function httpAppGraph(replicas: number) {
  const sample = app('neutral-spread-http', { namespace: 'neutral-ns' });
  sample.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'neutral-spread-http',
    subject: 'reader',
    audience: ['neutral-spread-http'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  const rows = pgTable('neutral_spread_rows', { id: text('id').primaryKey() });
  const database = sample.database.postgres('main', { schema: { rows } });
  sample.model(rows, { name: 'NeutralSpreadRow', database });
  sample.http('api', { replicas }).post('ping', '/ping', {
    input: type({ value: 'string' }),
    output: type({ value: 'string' }),
  }, async ({ input }) => input).public();
  const graph = applicationGraphFor(sample.composition);
  if (!graph) throw new Error('Expected HTTP application graph.');
  return graph;
}

describe('default kubernetes.io/hostname topology spread constraints', () => {
  it('clones labels and builds a soft non-blocking hostname constraint', () => {
    const labels: Record<string, string> = { 'app.kubernetes.io/name': 'neutral-api' };
    const constraints = generatedHostnameTopologySpreadConstraints(labels);
    labels['app.kubernetes.io/name'] = 'mutated';
    expect(constraints).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'kubernetes.io/hostname',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'neutral-api' } },
      },
    ]);
  });

  it('builds preferred hostname podAntiAffinity, merges with nodeAffinity, and preserves explicit podAntiAffinity', () => {
    const labels: Record<string, string> = { 'app.kubernetes.io/name': 'neutral-api' };
    const preferred = generatedPreferredHostnamePodAntiAffinity(labels);
    labels['app.kubernetes.io/name'] = 'mutated';
    expect(preferred).toEqual({
      podAntiAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            podAffinityTerm: {
              labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'neutral-api' } },
              topologyKey: 'kubernetes.io/hostname',
            },
          },
        ],
      },
    });

    const nodeAffinity = {
      preferredDuringSchedulingIgnoredDuringExecution: [
        {
          weight: 50,
          preference: {
            matchExpressions: [{ key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] }],
          },
        },
      ],
    };
    const merged = withDefaultPreferredHostnamePodAntiAffinity({ 'app.kubernetes.io/name': 'neutral-api' }, { nodeAffinity });
    expect(merged).toEqual({
      nodeAffinity,
      ...preferred,
    });

    const explicitPodAntiAffinity = {
      requiredDuringSchedulingIgnoredDuringExecution: [
        {
          labelSelector: { matchLabels: { 'custom.io/tier': 'web' } },
          topologyKey: 'topology.kubernetes.io/zone',
        },
      ],
    };
    const preserved = withDefaultPreferredHostnamePodAntiAffinity(
      { 'app.kubernetes.io/name': 'neutral-api' },
      { nodeAffinity, podAntiAffinity: explicitPodAntiAffinity },
    );
    expect(preserved).toEqual({
      nodeAffinity,
      podAntiAffinity: explicitPodAntiAffinity,
    });
  });

  it('emits soft hostname spread on both single- and multi-replica HTTP Deployments matching selector labels', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-http-spread-'));
    try {
      for (const replicas of [1, 3]) {
        const [artifact] = await emitGeneratedApplicationHttpServers({
          graph: httpAppGraph(replicas),
          outDir: join(outDir, `r-${replicas}`),
          entrypoint: import.meta.filename,
          executionTarget: 'kubernetes',
        });
        const deployment = artifact?.resources.find((resource) => resource.kind === 'Deployment');
        const spec = deployment ? Reflect.get(deployment, 'spec') : undefined;
        const selector = spec && typeof spec === 'object' ? Reflect.get(spec, 'selector') : undefined;
        const matchLabels = selector && typeof selector === 'object' ? Reflect.get(selector, 'matchLabels') : undefined;
        const template = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
        const podSpec = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
        expect(podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'topologySpreadConstraints') : undefined).toEqual([
          {
            maxSkew: 1,
            topologyKey: 'kubernetes.io/hostname',
            whenUnsatisfiable: 'ScheduleAnyway',
            labelSelector: { matchLabels },
          },
        ]);
        expect(podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'affinity') : undefined).toEqual({
          podAntiAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              {
                weight: 100,
                podAffinityTerm: {
                  labelSelector: { matchLabels },
                  topologyKey: 'kubernetes.io/hostname',
                },
              },
            ],
          },
        });
      }
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('emits default hostname spread on ApplicationHost and preserves explicit caller constraints', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-host-spread-'));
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

      const renderHost = async (scheduling?: { readonly topologySpreadConstraints?: readonly { readonly topologyKey: string; readonly maxSkew: number; readonly whenUnsatisfiable: 'DoNotSchedule' | 'ScheduleAnyway' }[] }) => {
        const sample = app('neutral-host-spread', { namespace: 'neutral-ns' });
        sample.provide(ApplicationHost, ApplicationHost.kubernetes({
          name: 'neutral-web',
          namespace: 'neutral-ns',
          image: 'registry.example.test/neutral-web@sha256:' + 'b'.repeat(64),
          replicas: 2,
          ...(scheduling ? { scheduling } : {}),
        }));
        const graph = applicationGraphFor(sample.composition);
        if (!graph) throw new Error('Expected ApplicationHost graph.');
        const resources = await emitGeneratedApplicationHost({ graph, entrypoint, outDir: join(outDir, scheduling ? 'explicit' : 'default') });
        const deployment = resources.find((resource) => resource.kind === 'Deployment');
        const spec = deployment ? Reflect.get(deployment, 'spec') : undefined;
        const selector = spec && typeof spec === 'object' ? Reflect.get(spec, 'selector') : undefined;
        const matchLabels = selector && typeof selector === 'object' ? Reflect.get(selector, 'matchLabels') : undefined;
        const template = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
        const podSpec = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
        return {
          matchLabels,
          spread: podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'topologySpreadConstraints') : undefined,
          affinity: podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'affinity') : undefined,
        };
      };

      const defaultHost = await renderHost();
      expect(defaultHost.spread).toEqual([
        {
          maxSkew: 1,
          topologyKey: 'kubernetes.io/hostname',
          whenUnsatisfiable: 'ScheduleAnyway',
          labelSelector: { matchLabels: defaultHost.matchLabels },
        },
      ]);
      expect(defaultHost.affinity).toEqual({
        podAntiAffinity: {
          preferredDuringSchedulingIgnoredDuringExecution: [
            {
              weight: 100,
              podAffinityTerm: {
                labelSelector: { matchLabels: defaultHost.matchLabels },
                topologyKey: 'kubernetes.io/hostname',
              },
            },
          ],
        },
      });

      const explicitHost = await renderHost({
        topologySpreadConstraints: [
          { topologyKey: 'topology.kubernetes.io/zone', maxSkew: 2, whenUnsatisfiable: 'DoNotSchedule' },
        ],
      });
      expect(explicitHost.spread).toEqual([
        {
          topologyKey: 'topology.kubernetes.io/zone',
          maxSkew: 2,
          whenUnsatisfiable: 'DoNotSchedule',
          labelSelector: { matchLabels: explicitHost.matchLabels },
        },
      ]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('rewrites consolidated reactive worker topologySpreadConstraints labelSelector to consolidated selector labels', () => {
    const makeWorkerArtifact = (
      name: string,
      port: number,
      customSpread?: readonly Record<string, unknown>[],
      customAffinity?: Readonly<Record<string, unknown>>,
    ): GeneratedApplicationReactiveArtifact => {
      const memberLabels = {
        'app.kubernetes.io/name': name,
        'app.kubernetes.io/component': 'stream-processor',
        'archimancy.com/graph': 'neutral-app',
      };
      // typecast: minimal fake reactive worker artifact exercises Deployment consolidation without emitting source bundles.
      return {
        name,
        kind: 'streamProcessor',
        role: 'worker',
        sourcePath: `${name}.ts`,
        sourceMapPath: `${name}.ts.map`,
        digest: `sha256:${'a'.repeat(64)}`,
        resources: [
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            metadata: { name, namespace: 'neutral-ns', labels: memberLabels },
            spec: {
              replicas: 2,
              selector: { matchLabels: memberLabels },
              strategy: { type: 'RollingUpdate' },
              template: {
                metadata: { labels: memberLabels, annotations: {} },
                spec: {
                  ...(customSpread ? { topologySpreadConstraints: customSpread } : {}),
                  ...(customAffinity ? { affinity: customAffinity } : {}),
                  containers: [
                    {
                      name: 'runtime',
                      image: 'registry.example.test/worker@sha256:' + 'b'.repeat(64),
                      ports: [{ name: 'http', containerPort: port }],
                      env: [],
                      readinessProbe: { httpGet: { path: '/ready', port: 'http' } },
                      livenessProbe: { httpGet: { path: '/live', port: 'http' } },
                    },
                  ],
                },
              },
            },
          },
          {
            apiVersion: 'networking.k8s.io/v1',
            kind: 'NetworkPolicy',
            metadata: { name, namespace: 'neutral-ns', labels: memberLabels },
            spec: { podSelector: { matchLabels: memberLabels }, policyTypes: ['Ingress'], ingress: [{ ports: [{ protocol: 'TCP', port }] }] },
          },
        ],
      } as unknown as GeneratedApplicationReactiveArtifact;
    };

    const consolidated = consolidateGeneratedApplicationReactiveResources({
      graphName: 'neutral-app',
      artifacts: [
        makeWorkerArtifact(
          'member-one',
          8080,
          [
            {
              maxSkew: 1,
              topologyKey: 'kubernetes.io/hostname',
              whenUnsatisfiable: 'ScheduleAnyway',
              labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'member-one' } },
            },
          ],
          generatedPreferredHostnamePodAntiAffinity({ 'app.kubernetes.io/name': 'member-one' }),
        ),
        makeWorkerArtifact(
          'member-two',
          8081,
          [
            {
              maxSkew: 1,
              topologyKey: 'kubernetes.io/hostname',
              whenUnsatisfiable: 'ScheduleAnyway',
              labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'member-two' } },
            },
          ],
          generatedPreferredHostnamePodAntiAffinity({ 'app.kubernetes.io/name': 'member-two' }),
        ),
      ],
    });
    const deployment = consolidated.find((resource) => resource.kind === 'Deployment');
    const spec = deployment ? Reflect.get(deployment, 'spec') : undefined;
    const selector = spec && typeof spec === 'object' ? Reflect.get(spec, 'selector') : undefined;
    const matchLabels = selector && typeof selector === 'object' ? Reflect.get(selector, 'matchLabels') : undefined;
    const template = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const spread = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'topologySpreadConstraints') : undefined;
    const affinity = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'affinity') : undefined;

    expect(matchLabels).toMatchObject({ 'archimancy.com/workload-envelope': expect.any(String) });
    expect(Reflect.get(matchLabels, 'app.kubernetes.io/name')).not.toBe('member-one');
    expect(spread).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'kubernetes.io/hostname',
        whenUnsatisfiable: 'ScheduleAnyway',
        labelSelector: { matchLabels },
      },
    ]);
    expect(affinity).toEqual({
      podAntiAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            podAffinityTerm: {
              labelSelector: { matchLabels },
              topologyKey: 'kubernetes.io/hostname',
            },
          },
        ],
      },
    });
  });
});
