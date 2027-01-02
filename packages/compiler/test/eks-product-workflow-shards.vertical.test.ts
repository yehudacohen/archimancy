// typecast-file-boundary: vertical test constructs minimal product binding/workload envelopes to exercise workflowShards projection and fail-closed guards.
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import {
  type ApplicationEksProductBindings,
  readApplicationEksProductBindings,
} from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';
import type { TypeKroCompositionResource } from '../src/pipeline/index.js';

const workflowShardsEnv = 'ARCHIMANCY_RIVET_WORKFLOW_SHARDS';

function fixtureGraphAndPlan() {
  const application = app('workflow-shards-demo', { namespace: 'workflow-shards-demo-staging' });
  const dbProvider = Database.postgres.local({ context: 'inert-daemon' });
  application.provide(TransactionalDatabase, dbProvider);
  application.profile('aws-platform', (profile) => {
    profile.provide(TransactionalDatabase, dbProvider);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected fixture application graph.');
  return { graph, plan: application.implementationPlan('aws-platform') };
}

function platformOutputs() {
  const base = neutralPlatformOutputs();
  return {
    ...base,
    services: {
      ...base.services,
      postgres: {
        ...base.services.postgres,
        cluster: 'platform',
        clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      },
    },
  };
}

function workloadResources(namespace: string): readonly TypeKroCompositionResource[] {
  return [
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'workflow-worker-main',
        namespace,
        labels: { 'app.kubernetes.io/component': 'workflow-worker' },
      },
      spec: {
        template: {
          spec: {
            initContainers: [{ name: 'wait-for-engine', env: [] }],
            containers: [{ name: 'worker', env: [{ name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' }] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'workflow-worker-split-pool',
        namespace,
        labels: { 'app.kubernetes.io/component': 'workflow-worker' },
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'worker',
              env: [
                { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
                { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'workflows-heavy' },
                { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: '{"heavy.v1":"workflows-heavy"}' },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'managed-model-operator-main',
        namespace,
        labels: { 'app.kubernetes.io/component': 'managed-model-operator' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'operator', env: [{ name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' }] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'command-processor-stream',
        namespace,
        labels: { 'app.kubernetes.io/component': 'command-processor' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'processor', env: [{ name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' }] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'schedule-control-split',
        namespace,
        labels: { 'app.kubernetes.io/component': 'schedule-control' },
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'schedule-control',
              env: [
                { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'workflows-default' },
                { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: '{"heavy.v1":"workflows-heavy"}' },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'workflow-worker-explicit',
        namespace,
        labels: { 'app.kubernetes.io/component': 'workflow-worker' },
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'worker',
              env: [
                { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
                { name: workflowShardsEnv, value: '8' },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'workflow-worker-hatchet',
        namespace,
        labels: { 'app.kubernetes.io/component': 'workflow-worker' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'worker', env: [{ name: 'HATCHET_CLIENT_HOST_PORT', value: 'hatchet-engine:7070' }] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'schedule-control-hatchet',
        namespace,
        labels: { 'app.kubernetes.io/component': 'schedule-control' },
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'schedule-control',
              env: [
                { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'hatchet' },
                { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'ignored' },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'command-processor-plain',
        namespace,
        labels: { 'app.kubernetes.io/component': 'command-processor' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'processor', env: [] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'typed-http-public',
        namespace,
        labels: { 'app.kubernetes.io/component': 'typed-http' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'runtime', env: [] }],
          },
        },
      },
    },
  ];
}

function envFor(
  resources: readonly TypeKroCompositionResource[],
  deploymentName: string,
  containerField: 'containers' | 'initContainers' = 'containers',
): readonly { readonly name: string; readonly value?: string }[] {
  const deployment = resources.find((entry) => entry.kind === 'Deployment' && entry.metadata.name === deploymentName);
  const spec = deployment?.spec as {
    readonly template?: {
      readonly spec?: Record<string, readonly { readonly env?: readonly { readonly name: string; readonly value?: string }[] }[] | undefined>;
    };
  } | undefined;
  return spec?.template?.spec?.[containerField]?.[0]?.env ?? [];
}

describe('EKS product workflowShards projection', () => {
  test('projects ARCHIMANCY_RIVET_WORKFLOW_SHARDS uniformly onto Rivet workflow hosts and routing clients only', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const compiled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowShards: 16,
    });
    expect(compiled.bindings.workflowShards).toBe(16);
    const roundTripped = readApplicationEksProductBindings(JSON.stringify(compiled.bindings));
    if (!roundTripped) throw new Error('Expected validated product bindings.');
    expect(roundTripped.workflowShards).toBe(16);

    const bound = bindEksProductWorkloads(workloadResources(roundTripped.namespace), roundTripped, graph, plan, []);
    expect(envFor(bound, 'workflow-worker-main')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowShardsEnv, value: '16' },
    ]);
    expect(envFor(bound, 'workflow-worker-split-pool')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'workflows-heavy' },
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: '{"heavy.v1":"workflows-heavy"}' },
      { name: workflowShardsEnv, value: '16' },
    ]);
    expect(envFor(bound, 'managed-model-operator-main')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowShardsEnv, value: '16' },
    ]);
    expect(envFor(bound, 'command-processor-stream')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowShardsEnv, value: '16' },
    ]);
    expect(envFor(bound, 'schedule-control-split')).toEqual([
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'workflows-default' },
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: '{"heavy.v1":"workflows-heavy"}' },
      { name: workflowShardsEnv, value: '16' },
    ]);
    // Respects explicit per-container override without duplicating keys.
    expect(envFor(bound, 'workflow-worker-explicit')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowShardsEnv, value: '8' },
    ]);
    // Skips initContainers, Hatchet workloads, and non-Rivet-workflow workloads.
    expect(envFor(bound, 'workflow-worker-main', 'initContainers')).toEqual([]);
    expect(envFor(bound, 'workflow-worker-hatchet')).toEqual([
      { name: 'HATCHET_CLIENT_HOST_PORT', value: 'hatchet-engine:7070' },
    ]);
    expect(envFor(bound, 'schedule-control-hatchet')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'hatchet' },
      { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: 'ignored' },
    ]);
    expect(envFor(bound, 'command-processor-plain')).toEqual([]);
    expect(envFor(bound, 'typed-http-public')).toEqual([]);
  });

  test('omits ARCHIMANCY_RIVET_WORKFLOW_SHARDS and keeps manifests byte-identical when unset or 0', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const omitted = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    });
    expect('workflowShards' in omitted.bindings).toBe(false);
    const disabled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowShards: 0,
    });
    expect('workflowShards' in disabled.bindings).toBe(false);
    const baseline = workloadResources(omitted.bindings.namespace);
    expect(bindEksProductWorkloads(baseline, omitted.bindings, graph, plan, [])).toEqual(baseline);
    expect(bindEksProductWorkloads(baseline, disabled.bindings, graph, plan, [])).toEqual(baseline);
  });

  test('accepts boundary values 1 and 100 and fails closed on invalid values', () => {
    const outputs = platformOutputs();
    for (const valid of [1, 100]) {
      const compiled = compileApplicationEksProductPlan(outputs, {
        product: 'workflow-shards-demo',
        environment: 'staging',
        databases: [{ id: 'main' }],
        workflowShards: valid,
      });
      expect(compiled.bindings.workflowShards).toBe(valid);
      expect(readApplicationEksProductBindings(JSON.stringify(compiled.bindings))?.workflowShards).toBe(valid);
    }

    const invalidInputs: readonly unknown[] = [
      -1,
      101,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '16',
      null,
    ];
    for (const candidate of invalidInputs) {
      expect(() => compileApplicationEksProductPlan(outputs, {
        product: 'workflow-shards-demo',
        environment: 'staging',
        databases: [{ id: 'main' }],
        // typecast: negative validation test passes malformed workflowShards values to verify fail-closed checks.
        workflowShards: candidate as NonNullable<ApplicationEksProductBindings['workflowShards']>,
      })).toThrow(/PRODUCT_WORKFLOW_SHARDS_INVALID/u);
    }

    const validBindings = compileApplicationEksProductPlan(outputs, {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    }).bindings;
    for (const bad of [0, -1, 101, 1.5, '16', null]) {
      expect(() => readApplicationEksProductBindings(JSON.stringify({
        ...validBindings,
        workflowShards: bad,
      }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    }
  });

  test('projects scoped workflowShards and workflowRetention only onto Rivet members of grouped stream-processor Deployments', () => {
    const scopeRivet = 'ARCHIMANCY_SCOPE_SAAAAAAAAAAAA__';
    const scopeHatchet = 'ARCHIMANCY_SCOPE_SBBBBBBBBBBBB__';
    const scopePlain = 'ARCHIMANCY_SCOPE_SCCCCCCCCCCCC__';
    const scopePoolOnly = 'ARCHIMANCY_SCOPE_SDDDDDDDDDDDD__';
    const workflowRetentionEnv = 'ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS';
    const idempotencyRetentionEnv = 'ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS';
    const { graph, plan } = fixtureGraphAndPlan();
    const compiled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowShards: 16,
      workflowRetention: {
        workflowRetentionSeconds: 21_600,
        idempotencyRetentionSeconds: 86_400,
      },
    });
    const namespace = compiled.bindings.namespace;
    const groupedResources: readonly TypeKroCompositionResource[] = [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: 'stream-group-mixed',
          namespace,
          labels: { 'app.kubernetes.io/component': 'command-processor' },
        },
        spec: {
          template: {
            spec: {
              initContainers: [{
                name: 'wait',
                env: [{ name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' }],
              }],
              containers: [{
                name: 'group',
                env: [
                  { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
                  { name: `${scopeHatchet}HATCHET_CLIENT_HOST_PORT`, value: 'hatchet-engine:7070' },
                  { name: `${scopePlain}ARCHIMANCY_DATABASE_URL`, value: 'postgres://example' },
                  { name: `${scopePoolOnly}ARCHIMANCY_RIVET_WORKFLOW_POOL`, value: 'workflows-heavy' },
                ],
              }],
            },
          },
        },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: 'stream-group-scoped-override',
          namespace,
          labels: { 'app.kubernetes.io/component': 'command-processor' },
        },
        spec: {
          template: {
            spec: {
              containers: [{
                name: 'group',
                env: [
                  { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
                  { name: `${scopeRivet}${workflowShardsEnv}`, value: '4' },
                ],
              }],
            },
          },
        },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: 'stream-group-unscoped-override',
          namespace,
          labels: { 'app.kubernetes.io/component': 'command-processor' },
        },
        spec: {
          template: {
            spec: {
              containers: [{
                name: 'group',
                env: [
                  { name: workflowShardsEnv, value: '8' },
                  { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
                ],
              }],
            },
          },
        },
      },
    ];

    // Disabled/omitted stays byte-identical on grouped containers.
    const disabled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-shards-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowShards: 0,
    });
    expect(bindEksProductWorkloads(groupedResources, disabled.bindings, graph, plan, [])).toEqual(groupedResources);

    const bound = bindEksProductWorkloads(groupedResources, compiled.bindings, graph, plan, []);
    const mixedEnv = envFor(bound, 'stream-group-mixed');
    // Scoped Rivet engine member gets both workflowRetention and workflowShards.
    expect(mixedEnv).toContainEqual({ name: `${scopeRivet}${workflowRetentionEnv}`, value: '21600' });
    expect(mixedEnv).toContainEqual({ name: `${scopeRivet}${idempotencyRetentionEnv}`, value: '86400' });
    expect(mixedEnv).toContainEqual({ name: `${scopeRivet}${workflowShardsEnv}`, value: '16' });
    // Scoped pool-only member gets workflowShards (not workflowRetention).
    expect(mixedEnv).toContainEqual({ name: `${scopePoolOnly}${workflowShardsEnv}`, value: '16' });
    expect(mixedEnv.some((entry) => entry.name === `${scopePoolOnly}${workflowRetentionEnv}`)).toBe(false);
    expect(mixedEnv.some((entry) => entry.name === `${scopePoolOnly}${idempotencyRetentionEnv}`)).toBe(false);
    // Hatchet, plain, and unscoped env do not receive Rivet workflow env vars.
    expect(mixedEnv.some((entry) => entry.name.startsWith(scopeHatchet) && entry.name.includes('RIVET_'))).toBe(false);
    expect(mixedEnv.some((entry) => entry.name.startsWith(scopePlain) && entry.name.includes('RIVET_'))).toBe(false);
    expect(mixedEnv.some((entry) => entry.name === workflowShardsEnv)).toBe(false);
    expect(mixedEnv.some((entry) => entry.name === workflowRetentionEnv)).toBe(false);
    // initContainers stay untouched.
    expect(envFor(bound, 'stream-group-mixed', 'initContainers')).toEqual([
      { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
    ]);
    // Explicit scoped override preserved without duplicating.
    expect(envFor(bound, 'stream-group-scoped-override')).toEqual([
      { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
      { name: `${scopeRivet}${workflowShardsEnv}`, value: '4' },
      { name: `${scopeRivet}${workflowRetentionEnv}`, value: '21600' },
      { name: `${scopeRivet}${idempotencyRetentionEnv}`, value: '86400' },
    ]);
    // Explicit unscoped override preserved without emitting redundant scoped copy.
    expect(envFor(bound, 'stream-group-unscoped-override')).toEqual([
      { name: workflowShardsEnv, value: '8' },
      { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
      { name: `${scopeRivet}${workflowRetentionEnv}`, value: '21600' },
      { name: `${scopeRivet}${idempotencyRetentionEnv}`, value: '86400' },
    ]);
  });
});
