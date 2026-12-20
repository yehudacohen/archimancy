import {
  app,
  applicationGraphFor,
  event,
  LakehouseDataset,
} from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../../compiler/src/application-facade/public-surface.js';
import { generatedApplicationFetchGatewayModules } from '../../compiler/src/application-fetch-gateway/index.js';

// typecast: retain literal profile identities for exhaustive selected-plan assertions.
const profiles = ['starter', 'developer', 'dedicated', 'external'] as const;

function authored() {
  const application = app('starter-lakehouse-profile', {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  // typecast: the minimal fixture intentionally omits unrelated full Agentic installation fields.
  application.include(agenticProfilesWith({}) as never);
  const UsageRecorded = event('usage.recorded.v1', {
    payload: type({ organizationId: 'string', quantity: 'number' }),
  });
  const publication = UsageRecorded.publish(
    LakehouseDataset.named('historical-usage'),
    type({ organizationId: 'string', quantity: 'number' }),
    (usage, output) => output.append(usage),
  );
  const base = applicationGraphFor(application.composition);
  if (!base) throw new Error('Missing authored application graph.');
  const graph = applicationGraphWithEntrypointPublicSurface(base, {
    operationIds: [],
    modelNames: [],
    lakehousePublications: [publication.graphNode],
  });
  return { application, graph };
}

function lakehouseImplementations(application: ReturnType<typeof authored>['application'], profile: typeof profiles[number]) {
  return application.implementationPlan(profile).implementations.filter(
    implementation => implementation.identity.capability.interface === 'LakehouseDataset@v1alpha1'
      || implementation.identity.capability.interface === 'LakehouseQuery@v1alpha1',
  );
}

function configurationKind(value: unknown): unknown {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Reflect.get(value, 'kind')
    : undefined;
}

function withoutUnrelatedIdentityAuthority(graph: ReturnType<typeof authored>['graph']) {
  return {
    ...graph,
    nodes: graph.nodes.filter(node => node.kind !== 'provider' || node.interface !== 'IdentityProvider'),
  };
}

describe('Agentic Starter lakehouse profile', () => {
  it('selects the typed object-storage dataset and query runtimes only for Starter', () => {
    const { application } = authored();
    const starter = lakehouseImplementations(application, 'starter');
    expect(starter.map(implementation => ({
      capability: implementation.identity.capability.interface,
      provider: implementation.identity.provider.export,
      runtimeAdapter: implementation.runtimeAdapter,
      configuration: implementation.configuration,
    }))).toEqual([
      {
        capability: 'LakehouseQuery@v1alpha1',
        provider: 'Lakehouse.objectStorageQueries',
        runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
        configuration: {
          kind: 'object-storage-queries',
          maximumRows: 1_000,
          maximumScannedBytes: 64 * 1024 * 1024,
        },
      },
      {
        capability: 'LakehouseDataset@v1alpha1',
        provider: 'Lakehouse.objectStorageDataset',
        runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
        configuration: expect.objectContaining({
          kind: 'object-storage-dataset',
          prefix: 'lakehouse/historical-usage',
          schemaRevision: 'v1',
          maximumRowsPerQuery: 1_000,
          maximumScannedBytes: 64 * 1024 * 1024,
          storage: expect.objectContaining({
            kind: 's3',
            name: 'objects',
            bucket: 'starter-lakehouse-profile-objects',
          }),
        }),
      },
    ]);

    for (const profile of profiles.slice(1)) {
      const implementations = lakehouseImplementations(application, profile);
      expect(implementations.map(implementation => implementation.identity.provider.export)).toEqual([
        'Lakehouse.queryProviderRequired',
        'Lakehouse.datasetProviderRequired',
      ]);
      expect(implementations.every(
        implementation => configurationKind(implementation.configuration) === 'qualified-lakehouse-provider-required',
      )).toBe(true);
    }
    expect(() => application.implementationPlan('unknown')).toThrow();
  });

  it('lowers one selected Starter object-storage publication/query runtime without a target selector or duplicate hooks', () => {
    const { application, graph } = authored();
    const selected = applicationDeploymentGraphForImplementationPlan(
      graph,
      application.implementationPlan('starter'),
      { configuration: {} },
    );
    const source = generatedApplicationFetchGatewayModules(
      withoutUnrelatedIdentityAuthority(selected),
    )?.files['gateway.generated.ts'] ?? '';
    expect(source).toContain('createObjectStorageApplicationLakehouseRuntime');
    expect(source).toContain('createS3ApplicationObjectStorageRuntime');
    expect(source).toContain('"kind":"object-storage-dataset"');
    expect(source).toContain('"qualification":"historical-usage"');
    expect(source).toContain('"maximumRows":1000');
    expect(source).toContain('"maximumScannedBytes":67108864');
    expect(source).not.toContain('ARCHIMANCY_DEPLOYMENT_TARGET');
    expect(source).toContain('const localLakehouseRuntimeEntries = false');
    expect(source).toContain('const objectStorageLakehouseRuntimeEntries = true');
    // A selection with no AWS dataset emits no AWS lakehouse runtime and does not import its package.
    expect(source).not.toContain('awsLakehouseRuntimeEntries');
    expect(source).not.toContain('awsLakehouseQueryRuntimes');
    expect(source).not.toContain('@archimancy/runtime-aws');
  });

  it.each(profiles.slice(1))('keeps the %s publication fail-closed without a qualified external runtime', profile => {
    const { application, graph } = authored();
    const selected = applicationDeploymentGraphForImplementationPlan(
      graph,
      application.implementationPlan(profile),
      { configuration: {} },
    );
    expect(() => generatedApplicationFetchGatewayModules(
      withoutUnrelatedIdentityAuthority(selected),
    )).toThrow(
      'has no local dataset runtime contract',
    );
  });
});
