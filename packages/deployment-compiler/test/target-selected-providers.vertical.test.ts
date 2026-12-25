// typecast-file-boundary: Test fixtures inspect provider resources emitted through a generic graph contract.
import type { ApplicationGraph, ApplicationImplementationPlan, ApplicationProviderNode } from '@archimancy/core';
import { applicationDeploymentOutputReference, deriveApplicationClusterInfrastructureClaim } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import {
  applicationCelldRuntimeManifest,
  builtinApplicationDeploymentContributors,
  resolveApplicationProviderForTarget,
} from '../src/index.js';

describe('v0.8 target-selected provider lowering', () => {
  it('plans only a WorkflowGateway implementation supported by the selected execution target', () => {
    for (const [implementation, validTarget, invalidTarget] of [
      ['local-workflow-gateway', 'local', 'kubernetes'],
      ['kubernetes-workflow-gateway', 'kubernetes', 'local'],
    ] as const) {
      const contributor = builtinApplicationDeploymentContributors().find(candidate =>
        candidate.interface === 'WorkflowGateway' && candidate.implementation === implementation);
      if (!contributor) throw new Error(`Missing ${implementation} contributor`);
      const provider: ApplicationProviderNode = {
        id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'stable',
        interface: 'WorkflowGateway', implementation,
        config: { kind: implementation },
      };
      expect(contributor.contribute(provider, context(validTarget)).nodes).toEqual([]);
      expect(() => contributor.contribute(provider, context(invalidTarget)))
        .toThrow(/cannot run on/);
    }
  });

  it('retains declared PostgreSQL capacity in direct CNPG provisioning', () => {
    const contributor = builtinApplicationDeploymentContributors().find(candidate => candidate.interface === 'TransactionalDatabase' && candidate.implementation === 'postgres');
    if (!contributor) throw new Error('Missing PostgreSQL contributor');
    const provider: ApplicationProviderNode = {
      id: 'provider.database', kind: 'provider', name: 'database', stability: 'stable',
      interface: 'TransactionalDatabase', implementation: 'postgres',
      config: { transactionalDatabase: { kind: 'postgres', ownership: 'direct-provisioned', lifecycle: { deletionPolicy: 'retain' }, maxConnections: 256 } },
    };
    expect(contributor.contribute(provider, context('kubernetes')).nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'kubernetesDirect', spec: expect.objectContaining({
        compositionId: 'archimancy-postgres-cluster-provider',
        configuration: expect.objectContaining({ spec: expect.objectContaining({ postgresql: { parameters: { max_connections: '256' } } }) }),
      }) }),
    ]));
  });
  it('materializes installation references after an implementation plan selects a concrete provider', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.generation',
      kind: 'provider',
      name: 'generation',
      stability: 'stable',
      interface: 'StructuredGeneration',
      implementation: 'structured-generation-http',
      config: {
        endpoint: '${schema.spec.generation.endpoint}',
        defaultProfile: '${schema.spec.generation.defaultProfile}',
      },
    };

    expect(resolveApplicationProviderForTarget(provider, {
      ...context('aws'),
      installationSpec: {
        generation: {
          endpoint: 'https://generation.example.com/v1',
          defaultProfile: 'safe-v1',
        },
      },
    })).toMatchObject({
      implementation: 'structured-generation-http',
      config: {
        endpoint: 'https://generation.example.com/v1',
        defaultProfile: 'safe-v1',
      },
    });
  });

  it('ignores the callable facade marker beside authoritative profile branches', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.source-retriever.v1alpha1.research',
      kind: 'provider',
      name: 'SourceRetriever',
      stability: 'stable',
      interface: 'SourceRetriever',
      implementation: 'application-provider-selection',
      config: {
        sourceRetriever: { kind: 'application-provider-selection' },
        profile: {
          branches: [{
            variant: 'starter',
            implementation: 'source-retriever-deterministic',
            config: {
              provider: 'fixture',
              kind: 'source-retriever-deterministic',
              mode: 'deterministic',
            },
          }],
        },
      },
    };
    expect(resolveApplicationProviderForTarget(provider, context('local'))).toMatchObject({
      implementation: 'source-retriever-deterministic',
      config: {
        provider: 'fixture',
        kind: 'source-retriever-deterministic',
        mode: 'deterministic',
      },
    });
  });

  it('resolves a target selection carried by a newly defined provider profile branch', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.research-evidence.v1alpha1.research',
      kind: 'provider',
      name: 'ResearchEvidence',
      stability: 'stable',
      interface: 'ResearchEvidence',
      implementation: 'application-provider-selection',
      config: {
        researchEvidence: { kind: 'application-provider-selection' },
        profile: {
          branches: [{
            variant: 'developer',
            implementation: 'application-target-provider-selection',
            config: {
              kind: 'application-target-provider-selection',
              targets: {
                local: { provider: 'memory', kind: 'research-evidence-memory' },
                aws: { provider: 'memory', kind: 'research-evidence-memory' },
              },
            },
          }],
        },
      },
    };
    expect(resolveApplicationProviderForTarget(provider, {
      ...context('aws'),
      profile: 'developer',
    })).toMatchObject({
      implementation: 'research-evidence-memory',
      config: expect.objectContaining({ kind: 'research-evidence-memory' }),
    });
  });

  it('lowers managed and external WebSearch providers without leaking provider policy', () => {
    const contributor = builtinApplicationDeploymentContributors().find(
      (candidate) => candidate.interface === 'WebSearch' && candidate.implementation === 'searxng',
    );
    expect(contributor).toBeDefined();
    const managed: ApplicationProviderNode = {
      id: 'provider.web-search.v1alpha1.research', kind: 'provider', name: 'WebSearch', stability: 'stable',
      interface: 'WebSearch', implementation: 'searxng',
      config: { webSearch: {
        kind: 'searxng', provider: 'searxng', mode: 'live',
        deployment: {
          management: 'typekro', name: 'research-search', namespace: 'research-search-system',
          secretKeyRef: { name: 'research-search-secret', key: 'secret_key' }, replicas: 2,
        },
      } },
    };
    const contribution = contributor!.contribute(managed, context('kubernetes'));
    expect(contribution.nodes).toEqual([
      expect.objectContaining({
        kind: 'kubernetesDirect',
        spec: expect.objectContaining({
          compositionId: 'searxng-bootstrap',
          configuration: expect.objectContaining({
            name: 'research-search',
            namespace: 'research-search-system',
            replicas: 2,
            secretKeyRef: { name: 'research-search-secret', key: 'secret_key' },
          }),
        }),
      }),
    ]);
    expect(contribution.nodes[0]).toMatchObject({
      spec: { configuration: expect.not.objectContaining({ settingsYaml: expect.anything() }) },
    });
    expect(contribution.runtimeAccessTargets).toEqual([
      expect.objectContaining({
        capabilityId: managed.id,
        target: 'kubernetes',
        serviceName: 'research-search',
        port: 8080,
      }),
    ]);

    const external: ApplicationProviderNode = {
      ...managed,
      config: { webSearch: {
        kind: 'searxng', provider: 'searxng', mode: 'live',
        deployment: { management: 'external', endpoint: 'https://search.example.test' },
      } },
    };
    const externalContribution = contributor!.contribute(external, context('kubernetes'));
    expect(externalContribution.nodes).toEqual([]);
    expect(externalContribution.runtimeAccessTargets).toEqual([
      expect.objectContaining({ target: 'external', port: 443 }),
    ]);
  });

  it('projects a managed engine allowlist into the same bootstrap configuration', () => {
    const contributor = builtinApplicationDeploymentContributors().find(
      (candidate) => candidate.interface === 'WebSearch' && candidate.implementation === 'searxng',
    );
    if (!contributor) throw new Error('Missing managed WebSearch contributor');
    const deployment = {
      management: 'typekro', name: 'research-search', namespace: 'research-search-system',
      secretKeyRef: { name: 'research-search-secret' }, redisUrl: 'redis://cache:6379/0',
    };
    const select = (engineNames: readonly string[], redisUrl = deployment.redisUrl) => contributor.contribute({
      id: 'provider.web-search.v1alpha1.research', kind: 'provider', name: 'WebSearch', stability: 'stable',
      interface: 'WebSearch', implementation: 'searxng',
      config: { webSearch: { deployment: { ...deployment, engineNames, redisUrl } } },
    }, context('kubernetes'));
    const contribution = select(['duckduckgo', 'brave']);
    expect(contribution.nodes).toEqual([
      expect.objectContaining({
        spec: expect.objectContaining({
          compositionId: 'searxng-bootstrap',
          configuration: expect.objectContaining({
            secretKeyRef: { name: 'research-search-secret', key: 'secret_key' },
            settingsYaml: JSON.stringify({
              use_default_settings: { engines: { keep_only: ['duckduckgo', 'brave'] } },
              engines: [{ name: 'duckduckgo', disabled: false }, { name: 'brave', disabled: false }],
              server: { limiter: true },
              search: { formats: ['html', 'json'] },
              redis: { url: 'redis://cache:6379/0' },
            }),
          }),
        }),
      }),
    ]);
    expect(() => select([])).toThrow(/engineNames/u);
    expect(() => select(['brave\nserver: {}'])).toThrow(/engineNames/u);
    expect(() => select(['brave'], applicationDeploymentOutputReference('direct.cache', 'endpoint')))
      .toThrow(/redisUrl to resolve/u);
  });

  it('records bounded dynamic source retrieval as an explicit external contract', () => {
    const contributor = builtinApplicationDeploymentContributors().find(
      (candidate) => candidate.interface === 'SourceRetriever'
        && candidate.implementation === 'bounded-http-source-retriever',
    );
    const provider: ApplicationProviderNode = {
      id: 'provider.source-retriever.v1alpha1.research',
      kind: 'provider',
      name: 'SourceRetriever',
      stability: 'stable',
      interface: 'SourceRetriever',
      implementation: 'bounded-http-source-retriever',
      config: {
        provider: 'bounded-http',
        kind: 'bounded-http-source-retriever',
        mode: 'live',
      },
    };

    expect(contributor?.contribute(provider, context('kubernetes')).runtimeAccessTargets)
      .toEqual([expect.objectContaining({
        capabilityId: provider.id,
        target: 'external',
        protocol: 'TCP',
        destination: {
          kind: 'externalContract',
          responsibility: 'bounded source retrieval destinations admitted by the provider URL policy',
        },
        fidelity: 'not-introspectable',
      })]);
  });

  it.each([
    ['local', 'local-scheduler'],
    ['aws-local', 'eventbridge-scheduler'],
    ['aws', 'eventbridge-scheduler'],
    ['kubernetes', 'kubernetes-cronjob-scheduler'],
  ] as const)('selects the maintained Scheduler implementation for %s', (target, implementation) => {
    const provider = providerNode('Scheduler');
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'Scheduler' && candidate.implementation === 'target-selected');
    expect(contributor).toBeDefined();
    const contribution = contributor!.contribute(provider, context(target));
    expect(contribution.compositionFragments).toEqual([
      expect.objectContaining({ providerInterface: 'Scheduler', providerImplementation: implementation }),
    ]);
  });

  it.each([
    ['local', 'nats-jetstream'],
    ['aws-local', 'kinesis'],
    ['aws', 'kinesis'],
    ['kubernetes', 'nats-jetstream'],
  ] as const)('selects the maintained EventLog implementation for %s', (target, implementation) => {
    const provider = resolveApplicationProviderForTarget(providerNode('EventLog'), context(target));
    expect(provider).toMatchObject({
      interface: 'EventLog',
      implementation,
      config: expect.objectContaining({ kind: implementation }),
    });
  });

  it('resolves fluent target branches and lets aws-local inherit the AWS API-fidelity provider', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.lakehouse-dataset.v1alpha1.history', kind: 'provider', name: 'LakehouseDataset', stability: 'stable',
      interface: 'LakehouseDataset', implementation: 'application-target-provider-selection',
      config: {
        qualification: { name: 'history', compatibilityRevision: 'v1alpha1' },
        targetSelection: { targets: {
          local: { implementation: 'duckdb-dataset', configuration: { kind: 'duckdb-dataset', root: '.archimancy/history' } },
          aws: { implementation: 's3-dataset', configuration: { kind: 's3-dataset', bucket: 'history', catalog: 'history', region: 'us-east-1' } },
        } },
      },
    };
    expect(resolveApplicationProviderForTarget(provider, context('local'))).toMatchObject({ implementation: 'duckdb-dataset', config: { lakehouseDataset: { kind: 'duckdb-dataset' } } });
    expect(resolveApplicationProviderForTarget(provider, context('aws-local'))).toMatchObject({ implementation: 's3-dataset', config: { lakehouseDataset: { kind: 's3-dataset' } } });
    expect(() => resolveApplicationProviderForTarget(provider, context('kubernetes'))).toThrow(/\.kubernetes/u);
  });

  it.each([
    ['local', 'deterministic-local-actors'],
    ['aws-local', 'deterministic-local-actors'],
    ['aws', 'celld-actors'],
  ] as const)('selects the maintained ActorRuntime implementation for %s', (target, implementation) => {
    const provider = providerNode('ActorRuntime');
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    const contribution = contributor!.contribute(provider, context(target));
    expect(contribution.compositionFragments).toEqual([
      expect.objectContaining({ providerInterface: 'ActorRuntime', providerImplementation: implementation }),
    ]);
  });

  it('fails closed when implicit Kubernetes Celld selection has no durable state authority', () => {
    const provider = providerNode('ActorRuntime');
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    expect(() => contributor!.contribute(provider, context('kubernetes'))).toThrow(/ObjectStorage/u);
  });

  it('derives Kubernetes Celld state from the selected application ObjectStorage provider', () => {
    const provider = providerNode('ActorRuntime');
    const graph: ApplicationGraph = { ...emptyGraph(), nodes: [{
      id: 'provider.ObjectStorage', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 's3',
      config: { objectStorage: {
        kind: 's3', bucket: 'actor-state', region: 'us-east-1',
        endpoint: 'http://object-store.storage.svc:9000', forcePathStyle: true,
        credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'object-credentials', namespace: 'proof-system' },
      } },
    }] };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    const contribution = contributor!.contribute(provider, { ...context('kubernetes'), graph });
    expect(contribution.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'direct.provider.ActorRuntime.celld',
        spec: expect.objectContaining({
          configuration: expect.objectContaining({
            fleet: expect.objectContaining({
              objectStore: expect.objectContaining({
                bucket: 'actor-state',
                endpoint: 'http://object-store.storage.svc:9000',
                credentials: {
                  type: 'secret',
                  secretRef: {
                    name: 'object-credentials',
                    contract: 'archimancy.object-store.s3-credentials/v1',
                  },
                },
              }),
            }),
          }),
        }),
      }),
    ]));
  });

  it('derives Celld state from the concrete profile authority rather than the alias-wide CEL projection', () => {
    const actor = providerNode('ActorRuntime');
    const canonical: ApplicationProviderNode = {
      id: 'provider.object-storage.v1alpha1.primary', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 'application-provider-selection',
      config: {
        qualification: { name: 'primary', compatibilityRevision: 'v1alpha1' },
        profile: { branches: [{
          variant: 'dedicated',
          implementation: 's3/objects',
          config: {
            kind: 's3', bucket: 'actor-state', region: 'us-east-1', forcePathStyle: true,
            credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'actor-state', namespace: 'proof-system' },
            ownership: 'direct-provisioned',
            provisioning: { kind: 'object-bucket-claim', enabled: true, claimName: 'actor-state' },
          },
        }] },
      },
    };
    const alias: ApplicationProviderNode = {
      id: 'provider.object-storage', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 's3',
      config: {
        bindingKind: 'default', aliasOf: canonical.id,
        objectStorage: {
          kind: 's3', bucket: 'actor-state', region: 'us-east-1', forcePathStyle: true,
          endpoint: '${schema.spec.profile == "starter" ? "http://local-s3:8333" : omit()}',
          credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'actor-state', namespace: 'proof-system' },
        },
      },
    };
    const graph: ApplicationGraph = { ...emptyGraph(), nodes: [canonical, alias, actor] };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) =>
      candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    const contribution = contributor!.contribute(actor, {
      ...context('kubernetes'), graph, profile: 'dedicated', installationSpec: { profile: 'dedicated' },
    });
    const fleet = contribution.nodes.find((node) => node.id === 'direct.provider.ActorRuntime.celld');
    expect(JSON.stringify(fleet)).not.toContain('schema.spec.profile');
    expect(fleet).toMatchObject({
      spec: { configuration: { fleet: { objectStore: {
        bucket: 'actor-state',
        credentials: { type: 'secret', secretRef: { name: 'actor-state' } },
      } } } },
    });
    const objectStore = jsonObject(jsonObject(jsonObject(jsonObject(fleet?.spec).configuration).fleet).objectStore);
    expect(objectStore).not.toHaveProperty('endpoint');
  });

  it('orders the Celld fleet after its application-owned local S3 authority', () => {
    const storage: ApplicationProviderNode = {
      id: 'provider.ObjectStorage', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 's3',
      config: { objectStorage: {
        kind: 's3', bucket: 'actor-state', region: 'us-east-1',
        endpoint: 'http://proof-objects.proof-system.svc:8333', forcePathStyle: true,
        ownership: 'direct-provisioned',
        credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'proof-object-credentials', namespace: 'proof-system' },
        provisioning: { kind: 'local-s3', enabled: true, name: 'proof-objects', storageSize: '1Gi' },
      } },
    };
    const actor = providerNode('ActorRuntime');
    const graph: ApplicationGraph = { ...emptyGraph(), nodes: [storage, actor] };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    const contribution = contributor!.contribute(actor, { ...context('kubernetes'), graph });

    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.ObjectStorage.local-s3',
      to: 'direct.provider.ActorRuntime.celld',
      relationship: 'requiresReady',
    });
  });

  it('deduplicates a default provider alias to its canonical storage lifecycle owner', () => {
    const storageConfig = {
      objectStorage: {
        kind: 's3', bucket: 'actor-state', region: 'us-east-1',
        endpoint: 'http://proof-objects.proof-system.svc:8333', forcePathStyle: true,
        ownership: 'direct-provisioned',
        credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'proof-object-credentials', namespace: 'proof-system' },
        provisioning: { kind: 'local-s3', enabled: true, name: 'proof-objects', storageSize: '1Gi' },
      },
    } as const;
    const canonical: ApplicationProviderNode = {
      id: 'provider.object-storage.v1alpha1.primary', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 's3', config: storageConfig,
    };
    const alias: ApplicationProviderNode = {
      ...canonical,
      id: 'provider.object-storage',
      config: { ...storageConfig, aliasOf: canonical.id, bindingKind: 'default' },
    };
    const actor = providerNode('ActorRuntime');
    const graph: ApplicationGraph = { ...emptyGraph(), nodes: [canonical, alias, actor] };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'target-selected');
    const contribution = contributor!.contribute(actor, { ...context('kubernetes'), graph });
    expect(contribution.edges.filter((edge) => edge.to === 'direct.provider.ActorRuntime.celld' && edge.from.includes('object-storage'))).toEqual([
      {
        from: 'direct.provider.object-storage.v1alpha1.primary.local-s3',
        to: 'direct.provider.ActorRuntime.celld',
        relationship: 'requiresReady',
      },
    ]);
  });

  it('lowers ClickStack into explicit operator, ClickHouse, and OTLP gateway lifecycle nodes', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.Observability', kind: 'provider', name: 'Observability', stability: 'stable',
      interface: 'Observability', implementation: 'clickstack',
      config: {
        observability: {
          kind: 'clickstack',
          namespace: 'telemetry',
          storageSize: '20Gi',
          clickhouseResources: {
            requests: { memory: '768Mi' },
            limits: { cpu: '3' },
          },
          policy: {},
          retention: {},
        },
      },
    };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'Observability' && candidate.implementation === 'clickstack');
    const contribution = contributor!.contribute(provider, context('kubernetes'));
    expect(contribution.nodes.map(({ id }) => id)).toEqual([
      'direct.provider.Observability.namespace',
      'direct.shared.clickhouse-operator',
      'external.provider.Observability.clickstack-credentials',
      'direct.provider.Observability.clickhouse',
      'direct.provider.Observability.clickstack',
    ]);
    const serialized = JSON.stringify(contribution);
    expect(serialized).toContain('clickhouse-password');
    expect(serialized).toContain('hyperdx-api-key');
    expect(serialized).toContain('values.yaml');
    expect(serialized).toContain('passwordSecretRef');
    expect(serialized).toContain('"requests":{"cpu":"250m","memory":"768Mi"}');
    expect(serialized).toContain('"limits":{"cpu":"3","memory":"2Gi"}');
    expect(serialized).not.toContain('CLICKHOUSE_PASSWORD":"');
    expect(serialized).not.toContain('HYPERDX_API_KEY":"');
    expect(serialized).toContain('"consumers":["provider.Observability"');
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.Observability.namespace',
      to: 'external.provider.Observability.clickstack-credentials',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.Observability.namespace',
      to: 'direct.provider.Observability.clickhouse',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.Observability.namespace',
      to: 'direct.provider.Observability.clickstack',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'external.provider.Observability.clickstack-credentials',
      to: 'direct.provider.Observability.clickhouse',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'external.provider.Observability.clickstack-credentials',
      to: 'direct.provider.Observability.clickstack',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.Observability.clickhouse',
      to: 'direct.provider.Observability.clickstack',
      relationship: 'requiresReady',
    });
  });

  it('shares the exact direct.shared.clickhouse-operator node across Observability/clickstack and AnalyticalDatabase/clickhouse', () => {
    const observability: ApplicationProviderNode = {
      id: 'provider.Observability',
      kind: 'provider',
      name: 'Observability',
      stability: 'stable',
      interface: 'Observability',
      implementation: 'clickstack',
      config: {
        observability: { kind: 'clickstack', namespace: 'telemetry', policy: {}, retention: {} },
      },
    };
    const analytics: ApplicationProviderNode = {
      id: 'provider.Analytics',
      kind: 'provider',
      name: 'Analytics',
      stability: 'stable',
      interface: 'AnalyticalDatabase',
      implementation: 'clickhouse',
      config: { name: 'app-analytics' },
    };
    const unprovisionedAnalytics: ApplicationProviderNode = {
      ...analytics,
      id: 'provider.ExternalAnalytics',
      config: { name: 'external-analytics', provision: false },
    };
    const contributors = builtinApplicationDeploymentContributors();
    const obsContribution = contributors
      .find((candidate) => candidate.interface === 'Observability' && candidate.implementation === 'clickstack')!
      .contribute(observability, context('kubernetes'));
    const analyticsContribution = contributors
      .find((candidate) => candidate.interface === 'AnalyticalDatabase' && candidate.implementation === 'clickhouse')!
      .contribute(analytics, context('kubernetes'));
    const unprovisionedContribution = contributors
      .find((candidate) => candidate.interface === 'AnalyticalDatabase' && candidate.implementation === 'clickhouse')!
      .contribute(unprovisionedAnalytics, context('kubernetes'));

    const obsOperator = obsContribution.nodes.find((node) => node.id === 'direct.shared.clickhouse-operator');
    const analyticsOperator = analyticsContribution.nodes.find((node) => node.id === 'direct.shared.clickhouse-operator');

    expect(obsOperator).toBeDefined();
    expect(analyticsOperator).toBeDefined();
    expect(obsOperator?.lifecycle).toEqual({
      ownership: 'shared',
      deletion: 'retain',
      adoption: 'createOrAdoptExact',
    });
    expect(analyticsOperator?.lifecycle).toEqual(obsOperator?.lifecycle);
    expect(analyticsOperator?.configurationDigest).toBe(obsOperator?.configurationDigest);
    expect(obsContribution.edges).toContainEqual({
      from: 'direct.shared.clickhouse-operator',
      to: 'direct.provider.Observability.clickhouse',
      relationship: 'requiresReady',
    });
    expect(unprovisionedContribution.nodes).toEqual([]);
  });

  it('bounds ClickStack identities before Altinity derives its host resources', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.Observability', kind: 'provider', name: 'Observability', stability: 'stable',
      interface: 'Observability', implementation: 'clickstack',
      config: { observability: { kind: 'clickstack', namespace: 'telemetry', policy: {}, retention: {} } },
    };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) =>
      candidate.interface === 'Observability' && candidate.implementation === 'clickstack');
    const longContext = {
      ...context('kubernetes'),
      graph: {
        ...context('kubernetes').graph,
        metadata: { name: 'a-very-long-application-name-that-would-overflow-altinity-derived-resources' },
      },
    };
    const contribution = contributor!.contribute(provider, longContext);
    const cluster = contribution.nodes.find(({ id }) => id.endsWith('.clickhouse'));
    const stack = contribution.nodes.find(({ id }) => id.endsWith('.clickstack'));
    if (!cluster || !stack) throw new Error('ClickStack contribution omitted its cluster or stack node.');
    const clusterName = String(jsonObject(jsonObject(cluster.spec).configuration).name);
    const stackName = String(jsonObject(jsonObject(jsonObject(stack.spec).configuration).instance).name);

    expect(clusterName.length).toBeLessThanOrEqual(34);
    expect(`chi-${clusterName}-cluster-0-0`.length).toBeLessThanOrEqual(63);
    expect(`chi-${clusterName}-cluster-0-0-0`.length).toBeLessThanOrEqual(63);
    expect(`chi-${clusterName}-common-configd`.length).toBeLessThanOrEqual(63);
    expect(`chi-${clusterName}-common-usersd`.length).toBeLessThanOrEqual(63);
    expect(`chi-${clusterName}-deploy-confd-cluster-0-0`.length).toBeLessThanOrEqual(63);
    expect(stackName.length).toBeLessThanOrEqual(23);
    expect(clusterName).toMatch(/-[a-f0-9]{8}-clickhouse$/u);
  });

  it('lowers an explicit Celld provider to a generated OCI Worker and reference-only credentials', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.ActorRuntime', kind: 'provider', name: 'ActorRuntime', stability: 'stable',
      interface: 'ActorRuntime', implementation: 'celld-actors',
      config: { actorRuntime: {
        kind: 'celld-actors', replicas: 2,
        stateStore: {
          kind: 's3', bucket: 'actor-state', region: 'us-east-1', endpoint: 'http://s3.storage.svc:9000', forcePathStyle: true,
          credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'actor-state-credentials', namespace: 'default' },
        },
      } },
    };
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    const contribution = contributor!.contribute(provider, context('kubernetes'));
    expect(contribution.nodes.map(({ id }) => id)).toEqual([
      'direct.provider.ActorRuntime.celld-operator',
      'external.provider.ActorRuntime.celld-authorization',
      'direct.provider.ActorRuntime.celld',
    ]);
    expect(contribution.edges).toContainEqual({
      from: 'artifact.operator.archimancy-celld-operator',
      to: 'direct.provider.ActorRuntime.celld-operator',
      relationship: 'requiresOutput',
      output: 'immutableReference',
    });
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.ActorRuntime.celld-operator',
      to: 'direct.provider.ActorRuntime.celld',
      relationship: 'requiresReady',
    });
    expect(contribution.edges).toContainEqual({
      from: 'artifact.celld-runtime',
      to: 'direct.provider.ActorRuntime.celld',
      relationship: 'requiresOutput',
      output: 'immutableReference',
    });
    expect(JSON.stringify(contribution.nodes)).toContain(
      'http://proof-api.proof-system.svc.cluster.local:8080',
    );
    expect(JSON.stringify(contribution.nodes)).not.toContain('authorization":"');
    const operator = contribution.nodes.find(node => node.id === 'direct.provider.ActorRuntime.celld-operator');
    expect(operator?.kind).toBe('kubernetesDirect');
    if (operator?.kind === 'kubernetesDirect') {
      expect(operator.spec.configuration).not.toHaveProperty('namespace');
      expect(operator.scope.namespace).toBe('archimancy-celld-system');
    }
  });

  it('keeps Celld retained compatibility stable across rollout while fencing state-store changes', () => {
    const provider = (replicas: number, bucket: string): ApplicationProviderNode => ({
      id: 'provider.ActorRuntime', kind: 'provider', name: 'ActorRuntime', stability: 'stable',
      interface: 'ActorRuntime', implementation: 'celld-actors',
      config: { actorRuntime: {
        kind: 'celld-actors', replicas,
        stateStore: {
          kind: 's3', bucket, region: 'us-east-1', endpoint: 'http://s3.storage.svc:9000',
          credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'actor-state-credentials', namespace: 'default' },
        },
      } },
    });
    const contributor = builtinApplicationDeploymentContributors().find(candidate =>
      candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    if (!contributor) throw new Error('Missing Celld contributor');
    const fleet = (replicas: number, bucket: string, runtimeSource: string) => {
      const base = context('kubernetes');
      const runtimeManifest = applicationCelldRuntimeManifest(`sha256:${runtimeSource.repeat(64)}`);
      const contribution = contributor.contribute(provider(replicas, bucket), {
        ...base,
        artifacts: [{ ...base.artifacts[0]!, sourceDigest: runtimeManifest.manifestDigest,
          sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })) }],
      });
      const node = contribution.nodes.find(candidate => candidate.id === 'direct.provider.ActorRuntime.celld');
      if (!node) throw new Error('Missing Celld fleet');
      return node;
    };
    const initial = fleet(2, 'actor-state', '1');
    const rolled = fleet(1, 'actor-state', '2');
    const relocated = fleet(1, 'other-state', '2');

    expect(initial.configurationDigest).not.toBe(rolled.configurationDigest);
    expect(deriveApplicationClusterInfrastructureClaim(initial).compatibilityDigest)
      .toBe(deriveApplicationClusterInfrastructureClaim(rolled).compatibilityDigest);
    expect(deriveApplicationClusterInfrastructureClaim(initial).compatibilityDigest)
      .not.toBe(deriveApplicationClusterInfrastructureClaim(relocated).compatibilityDigest);
  });

  it('lowers a cluster-bound Celld provider through the selected S3 capability when stateStore is omitted', () => {
    const storageConfiguration = {
      kind: 's3', bucket: 'selected-actor-state', region: 'us-east-1',
      endpoint: 'http://s3.storage.svc:9000',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'selected-state-credentials', namespace: 'proof-system' },
    };
    const storage: ApplicationProviderNode = {
      id: 'provider.ObjectStorage', kind: 'provider', name: 'ObjectStorage', stability: 'stable',
      interface: 'ObjectStorage', implementation: 's3',
      config: { assemblyBinding: { implementationId: 'selected-state-store' }, objectStorage: storageConfiguration },
    };
    const provider: ApplicationProviderNode = {
      id: 'provider.ActorRuntime', kind: 'provider', name: 'ActorRuntime', stability: 'stable',
      interface: 'ActorRuntime', implementation: 'celld-actors',
      config: {
        assemblyBinding: { implementationId: 'selected-actor' },
        actorRuntime: { kind: 'celld-actors', cluster: { kind: 'current-kubernetes-cluster', namespace: 'proof-system' },
          registry: { kind: 'orbstack-container-registry' } },
        assemblyDependencies: [
          { slot: 'cluster', implementationId: 'selected-cluster' },
          { slot: 'registry', implementationId: 'selected-registry' },
          { slot: 'state-store', implementationId: 'selected-state-store' },
        ],
      },
    };
    const registry: ApplicationProviderNode = {
      id: 'provider.ContainerRegistry', kind: 'provider', name: 'ContainerRegistry', stability: 'stable',
      interface: 'ContainerRegistry', implementation: 'orbstack-container-registry',
      config: { containerRegistry: { kind: 'orbstack-container-registry' },
        assemblyBinding: { implementationId: 'selected-registry' } },
    };
    const base = context('kubernetes');
    const implementationPlan = {
      application: base.graph.metadata.name,
      profile: { id: 'starter' },
      implementations: [
        { id: 'selected-cluster', identity: { capability: { interface: 'KubernetesCluster@v1alpha1' } },
          configuration: { kind: 'current-kubernetes-cluster', namespace: 'proof-system' } },
        { id: 'selected-registry', identity: { capability: { interface: 'ContainerRegistry@v1alpha1' } },
          configuration: { kind: 'orbstack-container-registry' } },
        { id: 'selected-state-store', identity: { capability: { interface: 'ObjectStorage@v1alpha1' } },
          configuration: storageConfiguration },
      ],
      dependencies: [
        { consumer: 'selected-actor', dependency: 'selected-cluster', slot: 'cluster' },
        { consumer: 'selected-actor', dependency: 'selected-registry', slot: 'registry' },
        { consumer: 'selected-actor', dependency: 'selected-state-store', slot: 'state-store' },
      ],
    } as unknown as ApplicationImplementationPlan;
    const contributor = builtinApplicationDeploymentContributors().find(candidate =>
      candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    const contribution = contributor!.contribute(provider, {
      ...base, implementationPlan, graph: { ...base.graph, nodes: [storage, registry, provider] },
    });
    const fleet = contribution.nodes.find(node => node.id === 'direct.provider.ActorRuntime.celld');
    expect(fleet).toMatchObject({
      kind: 'kubernetesDirect',
      scope: { namespace: 'proof-system' },
      spec: { configuration: { fleet: { objectStore: {
        bucket: 'selected-actor-state', credentials: { secretRef: { name: 'selected-state-credentials' } },
      } } } },
    });
    expect(contribution.edges).toContainEqual({
      from: 'direct.provider.ActorRuntime.celld-operator',
      to: 'direct.provider.ActorRuntime.celld', relationship: 'requiresReady',
    });
    expect(() => contributor!.contribute(provider, {
      ...base, graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/no exact selected KubernetesCluster implementation-plan edge/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: { ...implementationPlan, implementations: [{
        ...implementationPlan.implementations[0]!, configuration: { kind: 'current-kubernetes-cluster', namespace: 'other' },
      }] }, graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/cluster differs from its exact selected dependency/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan, graph: { ...base.graph, nodes: [storage, { ...registry,
        config: { ...registry.config, containerRegistry: { kind: 'oci-container-registry' } } }, provider] },
    })).toThrow(/registry differs from its exact selected dependency/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: { ...implementationPlan, dependencies: implementationPlan.dependencies.filter(edge => edge.slot !== 'registry') },
      graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/no exact selected ContainerRegistry@v1alpha1 implementation-plan edge for registry/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: { ...implementationPlan, dependencies: [
        ...implementationPlan.dependencies,
        { ...implementationPlan.dependencies.find(edge => edge.slot === 'registry')!, id: 'duplicate-registry-edge' },
      ] },
      graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/no exact selected ContainerRegistry@v1alpha1 implementation-plan edge for registry/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: { ...implementationPlan, implementations: implementationPlan.implementations.map(node =>
        node.id.endsWith('selected-registry') ? { ...node, configuration: { kind: 'oci-container-registry' } } : node) },
      graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/registry differs from its exact selected implementation plan/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: { ...implementationPlan, implementations: implementationPlan.implementations.map(node =>
        node.id.endsWith('selected-state-store') ? { ...node, configuration: { ...storageConfiguration, bucket: 'different' } } : node) },
      graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/stateStore differs from its exact selected implementation plan/u);
    expect(() => contributor!.contribute({ ...provider, config: { ...provider.config,
      actorRuntime: { kind: 'celld-actors', cluster: { kind: 'current-kubernetes-cluster', namespace: 'proof-system' },
        registry: { kind: 'orbstack-container-registry' }, stateStore: { ...storageConfiguration, bucket: 'different' } },
    } }, {
      ...base, implementationPlan, graph: { ...base.graph, nodes: [storage, registry, provider] },
    })).toThrow(/stateStore differs from its exact selected dependency/u);
    const configurationDigest = `sha256:${'1'.repeat(64)}`;
    const deferredStorage = { ...storage, config: { ...storage.config,
      assemblyBinding: { implementationId: 'selected-state-store', configurationDigest } } };
    const deferredPlan = { ...implementationPlan, implementations: implementationPlan.implementations.map(node =>
      node.id.endsWith('selected-state-store') ? { ...node,
        identity: { ...node.identity, configurationDigest },
        configuration: { ...storageConfiguration, endpoint: {
          apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'config', source: 'environment',
          reference: 'ACTOR_STORAGE_ENDPOINT', valueType: 'url', required: true,
        } },
      } : node) } as unknown as ApplicationImplementationPlan;
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: deferredPlan, graph: { ...base.graph, nodes: [deferredStorage, registry, provider] },
    })).not.toThrow();
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: deferredPlan, graph: { ...base.graph, nodes: [{ ...deferredStorage,
        config: { ...deferredStorage.config, objectStorage: { ...storageConfiguration, bucket: 'different' } },
      }, registry, provider] },
    })).toThrow(/stateStore differs from its exact selected implementation plan/u);
    expect(() => contributor!.contribute(provider, {
      ...base, implementationPlan: deferredPlan, graph: { ...base.graph, nodes: [{ ...deferredStorage,
        config: { ...deferredStorage.config, assemblyBinding: {
          implementationId: 'selected-state-store', configurationDigest: `sha256:${'2'.repeat(64)}`,
        } },
      }, registry, provider] },
    })).toThrow(/configuration provenance differs from its implementation plan/u);
    // One selected implementation may serve both the default and a named
    // capability. Exercise the actual authored alias, in either graph order,
    // with both literal and deferred configuration provenance.
    for (const [source, plan] of [[storage, implementationPlan], [deferredStorage, deferredPlan]] as const) {
      const authority: ApplicationProviderNode = { ...source, id: 'provider.ObjectStorage.primary',
        config: { ...source.config,
          qualification: { name: 'primary', compatibilityRevision: 'v1alpha1' },
          profile: { branches: [{ variant: 'starter', implementation: 's3/objects', config: storageConfiguration }] },
          assemblyBinding: { ...jsonObject(source.config?.assemblyBinding),
            apiVersion: 'archimancy.assemblyBinding/v1alpha1', bindingId: 'binding:ObjectStorage:primary', profile: 'starter' },
        } };
      const alias: ApplicationProviderNode = { ...source, config: { ...source.config,
        aliasOf: authority.id, bindingKind: 'default',
        assemblyBinding: { ...jsonObject(authority.config?.assemblyBinding), bindingId: 'binding:ObjectStorage:default' },
      } };
      const contribute = (nodes: readonly ApplicationProviderNode[]) => contributor!.contribute(provider, {
        ...base, implementationPlan: plan, graph: { ...base.graph, nodes: [...nodes, registry, provider] },
      });
      for (const nodes of [[alias, authority], [authority, alias]]) {
        expect(contribute(nodes).nodes.find(node => node.id === 'direct.provider.ActorRuntime.celld'))
          .toMatchObject({ spec: { configuration: { fleet: { objectStore: { bucket: 'selected-actor-state' } } } } });
      }
      const { aliasOf: _aliasOf, ...independentConfiguration } = alias.config ?? {};
      expect(() => contribute([{ ...alias, config: independentConfiguration }, authority]))
        .toThrow(/requires one selected ObjectStorage|configuration provenance/u);
      expect(() => contribute([{ ...alias, config: { ...alias.config,
        objectStorage: { ...storageConfiguration, bucket: 'forged-alias' } } }, authority]))
        .toThrow(/physical provider plans differ/u);
      expect(() => contribute([{ ...alias, config: { ...alias.config, aliasOf: 'missing-store' } }, authority]))
        .toThrow(/aliases missing provider/u);
      expect(() => contribute([alias, { ...authority, config: { ...authority.config, aliasOf: alias.id } }]))
        .toThrow(/alias cycle/u);
      expect(() => contribute([alias, { ...authority, interface: 'ContainerRegistry' }]))
        .toThrow(/provider interfaces differ/u);
      expect(() => contribute([alias, { ...authority, config: { ...authority.config,
        assemblyBinding: { ...jsonObject(authority.config?.assemblyBinding), implementationId: 'different-store' } } }]))
        .toThrow(/physical provider plans differ|outside selected implementation/u);
      expect(() => contribute([{ ...alias, config: { ...alias.config, assemblyBinding: {
        ...jsonObject(alias.config?.assemblyBinding), configurationDigest: `sha256:${'9'.repeat(64)}`,
      } } }, authority])).toThrow(/physical provider plans differ/u);
      expect(() => contribute([{ ...alias, config: { ...alias.config, assemblyBinding: {
        ...jsonObject(alias.config?.assemblyBinding), profile: 'different-profile',
      } } }, authority])).toThrow(/physical provider plans differ/u);
    }
    const externalCluster = { kind: 'external-kubernetes-cluster', endpoint: 'https://cluster.example.test',
      credentials: { kind: 'secret', name: 'ACTOR_CLUSTER_CREDENTIALS' } };
    const externalActor = { ...provider, config: { ...provider.config,
      actorRuntime: { kind: 'celld-actors', cluster: externalCluster,
        registry: { kind: 'orbstack-container-registry' } },
    } };
    const externalPlan = { ...implementationPlan, implementations: implementationPlan.implementations.map(node =>
      node.id.endsWith('selected-cluster') ? { ...node, configuration: externalCluster } : node) };
    expect(() => contributor!.contribute(externalActor, {
      ...base, implementationPlan: externalPlan,
      graph: { ...base.graph, nodes: [storage, registry, externalActor] },
    })).toThrow(/external cluster routing is not yet available/u);
  });

  it('selects the canonical ApplicationHost callback service in a multi-HTTP application', () => {
    const provider: ApplicationProviderNode = {
      id: 'provider.ActorRuntime', kind: 'provider', name: 'ActorRuntime', stability: 'stable',
      interface: 'ActorRuntime', implementation: 'celld-actors',
      config: { actorRuntime: {
        kind: 'celld-actors',
        stateStore: {
          kind: 's3', bucket: 'actor-state', region: 'us-east-1', endpoint: 'http://s3.storage.svc:9000', forcePathStyle: true,
          credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'actor-state-credentials', namespace: 'default' },
        },
      } },
    };
    const base = context('kubernetes');
    const service = (name: string, component: string, port: number) => ({
      id: `${name}Service`,
      template: {
        apiVersion: 'v1', kind: 'Service',
        metadata: { name, namespace: 'proof-system', labels: { 'app.kubernetes.io/component': component } },
        spec: { selector: { 'app.kubernetes.io/name': name }, ports: [{ name: 'http', port, targetPort: 'http' }] },
      },
    });
    const contributor = builtinApplicationDeploymentContributors().find((candidate) => candidate.interface === 'ActorRuntime' && candidate.implementation === 'celld-actors');
    const contribution = contributor!.contribute(provider, {
      ...base,
      materializedComposition: {
        resources: [
          service('proof-app', 'application-host', 3000),
          service('billing', 'typed-http', 80),
          service('administration', 'typed-http', 80),
        ],
        status: {},
      },
    });
    expect(JSON.stringify(contribution.nodes)).toContain(
      'http://proof-app.proof-system.svc.cluster.local:3000',
    );
    expect(JSON.stringify(contribution.runtimeAccessTargets)).toContain('"serviceName":"proof-app"');
  });
});

function providerNode(providerInterface: 'Scheduler' | 'ActorRuntime' | 'EventLog'): ApplicationProviderNode {
  return {
    id: `provider.${providerInterface}`,
    kind: 'provider',
    name: providerInterface,
    stability: 'stable',
    interface: providerInterface,
    implementation: 'target-selected',
  };
}

function context(target: 'local' | 'aws-local' | 'aws' | 'kubernetes') {
  const runtimeManifest = applicationCelldRuntimeManifest(`sha256:${'1'.repeat(64)}`);
  return {
    graph: emptyGraph(),
    target,
    connection: { provider: target, cluster: target, digest: `sha256:${'0'.repeat(64)}` },
    instance: 'proof',
    profile: 'starter',
    strategy: 'direct' as const,
    installationSpec: {},
    artifacts: [{
      id: 'artifact.celld-runtime',
      artifactType: 'containerImage' as const,
      name: 'celld-actor-runtime',
      sourceDigest: runtimeManifest.manifestDigest,
      sourceDescriptor: JSON.parse(JSON.stringify({ runtimeManifest })),
      logicalReference: 'archimancy/celld-actor-runtime:source',
    }],
    materializedComposition: {
      resources: [{
        id: 'proofHttpService',
        template: {
          apiVersion: 'v1', kind: 'Service',
          metadata: {
            name: 'proof-api', namespace: 'proof-system',
            labels: { 'app.kubernetes.io/component': 'typed-http' },
          },
          spec: {
            selector: { 'app.kubernetes.io/component': 'typed-http' },
            ports: [{ name: 'http', port: 8080, targetPort: 'http' }],
          },
        },
      }],
      status: {},
    },
  };
}

function emptyGraph(): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'proof' }, nodes: [], edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
}

function jsonObject(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected deployment JSON object.');
  }
  return value as Readonly<Record<string, unknown>>;
}
