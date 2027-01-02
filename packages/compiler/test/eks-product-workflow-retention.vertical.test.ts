// typecast-file-boundary: vertical test constructs minimal product binding/workload envelopes to exercise workflow retention projection and fail-closed guards.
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

const workflowRetentionEnv = 'ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS';
const idempotencyRetentionEnv = 'ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS';

function fixtureGraphAndPlan() {
  const application = app('workflow-retention-demo', { namespace: 'workflow-retention-demo-staging' });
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
                { name: workflowRetentionEnv, value: '3600' },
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
        name: 'gateway-public',
        namespace,
        labels: { 'app.kubernetes.io/component': 'http' },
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

describe('EKS product workflowRetention projection', () => {
  test('projects workflowRetentionSeconds and idempotencyRetentionSeconds onto Rivet workflow containers only', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const compiled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowRetention: {
        workflowRetentionSeconds: 21_600,
        idempotencyRetentionSeconds: 86_400,
      },
    });
    expect(compiled.bindings.workflowRetention).toEqual({
      workflowRetentionSeconds: 21_600,
      idempotencyRetentionSeconds: 86_400,
    });
    const roundTripped = readApplicationEksProductBindings(JSON.stringify(compiled.bindings));
    if (!roundTripped) throw new Error('Expected validated product bindings.');
    expect(roundTripped.workflowRetention).toEqual(compiled.bindings.workflowRetention);

    const bound = bindEksProductWorkloads(workloadResources(roundTripped.namespace), roundTripped, graph, plan, []);
    expect(envFor(bound, 'workflow-worker-main', 'containers')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowRetentionEnv, value: '21600' },
      { name: idempotencyRetentionEnv, value: '86400' },
    ]);
    expect(envFor(bound, 'managed-model-operator-main', 'containers')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowRetentionEnv, value: '21600' },
      { name: idempotencyRetentionEnv, value: '86400' },
    ]);
    expect(envFor(bound, 'command-processor-stream', 'containers')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowRetentionEnv, value: '21600' },
      { name: idempotencyRetentionEnv, value: '86400' },
    ]);
    // Respects existing explicit env overrides without duplicating keys.
    expect(envFor(bound, 'workflow-worker-explicit', 'containers')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowRetentionEnv, value: '3600' },
      { name: idempotencyRetentionEnv, value: '86400' },
    ]);
    // Skips initContainers, Hatchet workers, and non-workflow HTTP workloads.
    expect(envFor(bound, 'workflow-worker-main', 'initContainers')).toEqual([]);
    expect(envFor(bound, 'workflow-worker-hatchet', 'containers')).toEqual([
      { name: 'HATCHET_CLIENT_HOST_PORT', value: 'hatchet-engine:7070' },
    ]);
    expect(envFor(bound, 'gateway-public', 'containers')).toEqual([]);
  });

  test('supports single-field override and emits zero extra env vars when omitted or empty', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const omitted = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    });
    expect('workflowRetention' in omitted.bindings).toBe(false);
    const empty = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowRetention: {},
    });
    expect('workflowRetention' in empty.bindings).toBe(false);
    expect(bindEksProductWorkloads(workloadResources(omitted.bindings.namespace), omitted.bindings, graph, plan, []))
      .toEqual(workloadResources(omitted.bindings.namespace));

    const partial = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowRetention: { workflowRetentionSeconds: 60 },
    });
    const bound = bindEksProductWorkloads(workloadResources(partial.bindings.namespace), partial.bindings, graph, plan, []);
    expect(envFor(bound, 'workflow-worker-main', 'containers')).toEqual([
      { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
      { name: workflowRetentionEnv, value: '60' },
    ]);
    expect(envFor(bound, 'gateway-public', 'containers')).toEqual([]);
  });

  test('fails closed on out-of-bounds, non-integer, zero, negative, NaN, and unknown workflowRetention fields', () => {
    const outputs = platformOutputs();
    const invalidInputs: readonly unknown[] = [
      'invalid',
      [],
      { unknownWindow: 60 },
      { workflowRetentionSeconds: 59 },
      { workflowRetentionSeconds: 0 },
      { workflowRetentionSeconds: -60 },
      { workflowRetentionSeconds: 60.5 },
      { workflowRetentionSeconds: Number.NaN },
      { workflowRetentionSeconds: 31_536_001 },
      { idempotencyRetentionSeconds: 59 },
      { idempotencyRetentionSeconds: 0 },
      { idempotencyRetentionSeconds: -1 },
      { idempotencyRetentionSeconds: 1.5 },
      { idempotencyRetentionSeconds: Number.NaN },
      { idempotencyRetentionSeconds: 31_536_001 },
    ];
    for (const candidate of invalidInputs) {
      expect(() => compileApplicationEksProductPlan(outputs, {
        product: 'workflow-retention-demo',
        environment: 'staging',
        databases: [{ id: 'main' }],
        // typecast: negative validation test passes malformed workflowRetention values to verify fail-closed checks.
        workflowRetention: candidate as NonNullable<ApplicationEksProductBindings['workflowRetention']>,
      })).toThrow(/PRODUCT_WORKFLOW_RETENTION_INVALID/u);
    }

    const baseBindings = compileApplicationEksProductPlan(outputs, {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    }).bindings;
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...baseBindings,
      workflowRetention: { workflowRetentionSeconds: 59 },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...baseBindings,
      workflowRetention: { idempotencyRetentionSeconds: 31_536_001 },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...baseBindings,
      workflowRetention: { unknown: 60 },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
  });

  test('projects scoped workflowRetention only onto Rivet members of grouped stream-processor Deployments', () => {
    const scopeRivet = 'ARCHIMANCY_SCOPE_SAAAAAAAAAAAA__';
    const scopeHatchet = 'ARCHIMANCY_SCOPE_SBBBBBBBBBBBB__';
    const { graph, plan } = fixtureGraphAndPlan();
    const compiled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'workflow-retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      workflowRetention: {
        workflowRetentionSeconds: 21_600,
        idempotencyRetentionSeconds: 86_400,
      },
    });
    const namespace = compiled.bindings.namespace;
    const grouped: readonly TypeKroCompositionResource[] = [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: 'stream-group-retention',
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
                  { name: `${scopeRivet}${workflowRetentionEnv}`, value: '3600' },
                  { name: idempotencyRetentionEnv, value: '7200' },
                  { name: `${scopeHatchet}HATCHET_CLIENT_HOST_PORT`, value: 'hatchet-engine:7070' },
                ],
              }],
            },
          },
        },
      },
    ];
    const bound = bindEksProductWorkloads(grouped, compiled.bindings, graph, plan, []);
    expect(envFor(bound, 'stream-group-retention')).toEqual([
      { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
      { name: `${scopeRivet}${workflowRetentionEnv}`, value: '3600' },
      { name: idempotencyRetentionEnv, value: '7200' },
      { name: `${scopeHatchet}HATCHET_CLIENT_HOST_PORT`, value: 'hatchet-engine:7070' },
    ]);
    // Without overrides, scoped Rivet member receives both scoped retention vars and Hatchet member receives none.
    const groupedDefault: readonly TypeKroCompositionResource[] = [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: 'stream-group-retention-default',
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
                  { name: `${scopeHatchet}HATCHET_CLIENT_API_URL`, value: 'http://hatchet-api:8080' },
                ],
              }],
            },
          },
        },
      },
    ];
    const boundDefault = bindEksProductWorkloads(groupedDefault, compiled.bindings, graph, plan, []);
    expect(envFor(boundDefault, 'stream-group-retention-default')).toEqual([
      { name: `${scopeRivet}ARCHIMANCY_WORKFLOW_ENGINE`, value: 'rivet' },
      { name: `${scopeHatchet}HATCHET_CLIENT_API_URL`, value: 'http://hatchet-api:8080' },
      { name: `${scopeRivet}${workflowRetentionEnv}`, value: '21600' },
      { name: `${scopeRivet}${idempotencyRetentionEnv}`, value: '86400' },
    ]);
  });
});
