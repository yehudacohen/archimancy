// typecast-file-boundary: vertical test constructs minimal product binding/workload envelopes to exercise bookkeeping retention projection and fail-closed guards.
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import {
  type ApplicationEksProductBindings,
  readApplicationEksProductBindings,
} from '@archimancy/deployment-contract';
import {
  applicationCommandBookkeepingPublicStreamWindowEnv,
  applicationCommandBookkeepingReplayWindowEnv,
  maxApplicationCommandBookkeepingRetentionSeconds,
} from '@archimancy/operations';
import { describe, expect, test } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';
import type { TypeKroCompositionResource } from '../src/pipeline/index.js';

function fixtureGraphAndPlan() {
  const application = app('retention-demo', { namespace: 'retention-demo-staging' });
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
        name: 'command-processor-main',
        namespace,
        labels: { 'app.kubernetes.io/component': 'command-processor' },
      },
      spec: {
        template: {
          spec: {
            initContainers: [{ name: 'wait-for-db', env: [] }],
            containers: [{ name: 'processor', env: [] }],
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

describe('EKS product bookkeepingRetention projection', () => {
  test('projects replayWindowSeconds and publicStreamWindowSeconds onto command-processor runtime containers only', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const compiled = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      bookkeepingRetention: {
        replayWindowSeconds: 43_200,
        publicStreamWindowSeconds: maxApplicationCommandBookkeepingRetentionSeconds,
      },
    });
    expect(compiled.bindings.bookkeepingRetention).toEqual({
      replayWindowSeconds: 43_200,
      publicStreamWindowSeconds: maxApplicationCommandBookkeepingRetentionSeconds,
    });
    const roundTripped = readApplicationEksProductBindings(JSON.stringify(compiled.bindings));
    if (!roundTripped) throw new Error('Expected validated product bindings.');
    expect(roundTripped.bookkeepingRetention).toEqual(compiled.bindings.bookkeepingRetention);

    const bound = bindEksProductWorkloads(workloadResources(roundTripped.namespace), roundTripped, graph, plan, []);
    expect(envFor(bound, 'command-processor-main', 'containers')).toEqual([
      { name: applicationCommandBookkeepingReplayWindowEnv, value: '43200' },
      { name: applicationCommandBookkeepingPublicStreamWindowEnv, value: String(maxApplicationCommandBookkeepingRetentionSeconds) },
    ]);
    expect(envFor(bound, 'command-processor-main', 'initContainers')).toEqual([]);
    expect(envFor(bound, 'gateway-public', 'containers')).toEqual([]);
  });

  test('supports single-field override and emits zero extra env vars when omitted or empty', () => {
    const { graph, plan } = fixtureGraphAndPlan();
    const omitted = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    });
    expect('bookkeepingRetention' in omitted.bindings).toBe(false);
    const empty = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      bookkeepingRetention: {},
    });
    expect('bookkeepingRetention' in empty.bindings).toBe(false);
    expect(bindEksProductWorkloads(workloadResources(omitted.bindings.namespace), omitted.bindings, graph, plan, []))
      .toEqual(workloadResources(omitted.bindings.namespace));

    const partial = compileApplicationEksProductPlan(platformOutputs(), {
      product: 'retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
      bookkeepingRetention: { replayWindowSeconds: 3_600 },
    });
    const bound = bindEksProductWorkloads(workloadResources(partial.bindings.namespace), partial.bindings, graph, plan, []);
    expect(envFor(bound, 'command-processor-main', 'containers')).toEqual([
      { name: applicationCommandBookkeepingReplayWindowEnv, value: '3600' },
    ]);
  });

  test('fails closed on out-of-bounds, non-integer, negative, NaN, and unknown bookkeepingRetention fields', () => {
    const outputs = platformOutputs();
    const invalidInputs: readonly unknown[] = [
      'invalid',
      [],
      { unknownWindow: 3_600 },
      { replayWindowSeconds: 3_599 },
      { replayWindowSeconds: 31_536_001 },
      { replayWindowSeconds: 3_600.5 },
      { replayWindowSeconds: -3_600 },
      { replayWindowSeconds: Number.NaN },
      { publicStreamWindowSeconds: 3_599 },
      { publicStreamWindowSeconds: 31_536_001 },
      { publicStreamWindowSeconds: 43_200.25 },
      { publicStreamWindowSeconds: -1 },
      { publicStreamWindowSeconds: Number.NaN },
    ];
    for (const candidate of invalidInputs) {
      expect(() => compileApplicationEksProductPlan(outputs, {
        product: 'retention-demo',
        environment: 'staging',
        databases: [{ id: 'main' }],
        // typecast: negative validation test passes malformed bookkeepingRetention values to verify fail-closed checks.
        bookkeepingRetention: candidate as NonNullable<ApplicationEksProductBindings['bookkeepingRetention']>,
      })).toThrow(/PRODUCT_BOOKKEEPING_RETENTION_INVALID/u);
    }

    const baseBindings = compileApplicationEksProductPlan(outputs, {
      product: 'retention-demo',
      environment: 'staging',
      databases: [{ id: 'main' }],
    }).bindings;
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...baseBindings,
      bookkeepingRetention: { replayWindowSeconds: 3_599 },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...baseBindings,
      bookkeepingRetention: { unknown: 3_600 },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
  });
});
