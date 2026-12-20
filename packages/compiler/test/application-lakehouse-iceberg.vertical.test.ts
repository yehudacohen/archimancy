// typecast-file-boundary: Neutral compiler and EKS projection tests inspect generated publisher manifests and IAM policies.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import {
  applicationEksProductLakehouseAccessAnnotation,
  readApplicationEksProductBindings,
  validateApplicationAwsPlatformOutputs,
  type ApplicationAwsPlatformOutputs,
} from '@archimancy/deployment-contract';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { generatedApplicationLakehouseRuntimeSource } from '../src/application-lakehouse-runtime-source.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';

const lakehouseEntrypoint = new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function platformOutputsWithTableBucket(): ApplicationAwsPlatformOutputs {
  return {
    apiVersion: 'archimancy.awsPlatformOutputs/v1alpha1',
    platform: { name: 'shared', accountId: '123456789012', region: 'us-east-1', parentDomain: 'example.com' },
    cluster: {
      name: 'shared-eks',
      arn: 'arn:aws:eks:us-east-1:123456789012:cluster/shared-eks',
      endpoint: 'https://eks.us-east-1.example.com',
      certificateAuthorityData: 'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t',
      version: '1.37',
      authentication: 'eks-token',
    },
    capacity: {
      stableTaint: { key: 'workload', value: 'stable' },
      karpenter: { nodeRoleName: 'shared-karpenter', interruptionQueueName: 'shared-int', discoveryTag: 'shared', zones: ['us-east-1a'] },
    },
    zones: [{ environment: 'staging', name: 'staging.example.com', visibility: 'private', purpose: 'records', hostedZoneId: 'Z12345' }],
    gateways: [{ name: 'internal', namespace: 'gateway-system', environments: ['staging'] }],
    services: {
      postgres: { namespace: 'postgres-system', service: 'shared-pg', port: 5432 },
      eventLog: { namespace: 'nats-system', service: 'shared-nats', port: 4222 },
      workflowEngine: { namespace: 'workflow-system', service: 'shared-wf', port: 7070, api: { namespace: 'workflow-system', service: 'shared-wf-api', port: 8080 } },
      identity: {
        mode: 'per-project',
        namespaceTemplate: '{project}-{environment}',
        kratosAdmin: { namespace: '{project}-{environment}', service: 'kratos-admin', port: 4434 },
        hydraAdmin: { namespace: '{project}-{environment}', service: 'hydra-admin', port: 4445 },
        publicHostTemplate: '{project}.{environment}.example.com',
      },
    },
    secrets: { store: 'external-secrets', controllerRoleArn: 'arn:aws:iam::123456789012:role/shared-eso', tenantRolePrefix: 'shared-tenant-' },
    certificates: [{ environment: 'staging', issuer: 'letsencrypt', wildcardSecret: 'wildcard-staging' }],
    retained: {
      encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555',
      buckets: [{ id: 'objects', purpose: 'objects', name: 'shared-objects', arn: 'arn:aws:s3:::shared-objects' }],
      tableBuckets: [{ id: 'history', name: 'shared-history', arn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history' }],
      repositories: [],
      secrets: [],
    },
  };
}

describe('Iceberg lakehouse publisher, EventLog.rivet, fetch gateway, and EKS S3 Tables Pod Identity projection', () => {
  it('emits an Iceberg S3 Tables publisher consuming EventLog.rivet with zero NATS CRs and zero static AWS credentials', async () => {
    const discovered = await discoverApplicationGraphWithExports(lakehouseEntrypoint, 'lakehouseProof');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const tableBucketArn = 'arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history';
    const graph: ApplicationGraph = {
      ...discovered.value.graph,
      nodes: [
        ...discovered.value.graph.nodes.map((node) => {
          if (node.kind === 'provider' && node.id === 'provider.lakehouse-dataset.v1alpha1.historical-usage') {
            return {
              ...node,
              config: {
                ...node.config,
                targetSelection: {
                  targets: {
                    local: {
                      implementation: 'iceberg-dataset',
                      configuration: {
                        kind: 'iceberg-dataset',
                        catalog: { kind: 'local-directory', root: '.archimancy/iceberg', namespace: 'local' },
                        engine: { kind: 'duckdb' },
                        schemaRevision: 'v1',
                      },
                    },
                    kubernetes: {
                      implementation: 'iceberg-dataset',
                      configuration: {
                        kind: 'iceberg-dataset',
                        catalog: {
                          kind: 's3-tables',
                          tableBucketArn,
                          region: 'us-east-1',
                          namespace: 'analytics_staging',
                          table: 'historical_usage',
                        },
                        engine: { kind: 'duckdb' },
                        schemaRevision: 'v1',
                      },
                    },
                  },
                },
              },
            };
          }
          if (node.kind === 'provider' && node.interface === 'EventLog') {
            return {
              ...node,
              implementation: 'rivet-event-log',
              config: {
                stream: 'APP_EVENTS',
                pool: 'events',
                retentionSeconds: 86_400,
              },
            };
          }
          return node;
        }),
        {
          id: 'provider.actor-runtime',
          kind: 'provider',
          name: 'ActorRuntime',
          stability: 'stable',
          interface: 'ActorRuntime',
          implementation: 'rivet-actors',
          config: {
            actorRuntime: {
              kind: 'rivet-actors',
              endpoint: 'http://rivet-engine.rivet-system.svc:6420',
            },
          },
        },
      ],
    };

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-iceberg-rivet-publisher-'));
    cleanups.push(() => rm(outDir, { recursive: true, force: true }));
    const [artifact] = await emitGeneratedApplicationLakehousePublishers({
      entrypoint: lakehouseEntrypoint,
      graph,
      outDir,
      executionTarget: 'kubernetes',
    });
    expect(artifact).toBeDefined();
    if (!artifact) return;

    const cloudSource = await readFile(join(artifact.sourcePath, '..', 'publisher.cloud.generated.ts'), 'utf8');
    const localSource = await readFile(join(artifact.sourcePath, '..', 'publisher.local.generated.ts'), 'utf8');
    for (const source of [cloudSource, localSource]) {
      expect(source).toContain("import { startRivetEventConsumer } from '@archimancy/runtime-rivet/event-consumer';");
      expect(source).not.toContain('startJetStreamEventConsumer');
      expect(source).toContain('createIcebergApplicationLakehouseRuntime');
      expect(source).toContain('createS3TablesIcebergRestCatalogClient');
      expect(source).toContain('createDuckDbIcebergLakehouseEngine');
    }

    // Kubernetes resources: Rivet env, Iceberg S3 Tables env, NO NATS Stream/Consumer CRs, NO static AWS creds
    expect(artifact.resources.some((resource) => resource.kind === 'Stream' || resource.kind === 'Consumer')).toBe(false);
    const deployment = artifact.resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toBeDefined();
    const containerEnv = ((deployment?.spec as { template?: { spec?: { containers?: { env?: { name: string; value?: string }[] }[] } } })?.template?.spec?.containers?.[0]?.env ?? []);
    expect(containerEnv).toEqual(expect.arrayContaining([
      { name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' },
      { name: 'ARCHIMANCY_RIVET_STREAM', value: 'APP_EVENTS' },
      { name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: 'events' },
      { name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: tableBucketArn },
      { name: 'ARCHIMANCY_ICEBERG_CATALOG_REGION', value: 'us-east-1' },
      { name: 'ARCHIMANCY_ICEBERG_CATALOG_URI', value: 'https://s3tables.us-east-1.amazonaws.com/iceberg' },
      { name: 'ARCHIMANCY_ICEBERG_NAMESPACE', value: 'analytics_staging' },
      { name: 'ARCHIMANCY_ICEBERG_TABLE', value: 'historical_usage' },
    ]));
    expect(containerEnv.some((entry) => entry.name.startsWith('AWS_ACCESS_KEY') || entry.name.startsWith('AWS_SECRET_ACCESS'))).toBe(false);

    const netpol = artifact.resources.find((resource) => resource.kind === 'NetworkPolicy');
    expect(JSON.stringify(netpol)).toContain('"port":6420');
    expect(JSON.stringify(netpol)).not.toContain('"port":4222');

    // Fetch gateway materializes Iceberg dataset & query runtimes when the graph has an HTTP surface
    const graphWithQuery: ApplicationGraph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          id: 'query.history.summary',
          kind: 'query',
          name: 'history.summary',
          stability: 'stable',
          queryKind: 'callable',
          contract: {
            input: { jsonSchema: { type: 'object', properties: {} }, hash: 'sha256:in' },
            output: { jsonSchema: { type: 'object', properties: {} }, hash: 'sha256:out' },
          },
          handler: { source: '() => ({})' },
        } as unknown as ApplicationGraph['nodes'][number],
      ],
    };
    const gatewayModules = generatedApplicationFetchGatewayModules(graphWithQuery);
    const entrySource = gatewayModules ? gatewayModules.files[gatewayModules.entrypoint] : undefined;
    expect(entrySource).toContain('createIcebergApplicationLakehouseRuntime');
    expect(entrySource).toContain('icebergLakehouseQueryRuntime');
  }, 60_000);

  it('plans AWS EKS S3 Tables Pod Identity roles with least privilege and binds lakehouse workloads cleanly', () => {
    const outputs = platformOutputsWithTableBucket();
    expect(validateApplicationAwsPlatformOutputs(outputs)).toEqual([]);

    const productPlan = compileApplicationEksProductPlan(outputs, {
      product: 'ledger',
      environment: 'staging',
      lakehouse: {
        tableBucket: 'history',
        namespace: 'ledger_staging',
        workloads: [
          { serviceAccount: 'ledger-publisher', provisionServiceAccount: true, operations: ['read', 'write'] },
          { serviceAccount: 'ledger-reader', provisionServiceAccount: true, operations: ['read'] },
        ],
      },
    });

    expect(productPlan.bindings.lakehouse).toEqual({
      tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history',
      region: 'us-east-1',
      endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
      namespace: 'ledger_staging',
      serviceAccount: 'ledger-lakehouse',
    });
    expect(readApplicationEksProductBindings(JSON.stringify(productPlan.bindings))?.lakehouse).toEqual(productPlan.bindings.lakehouse);

    const publisherRole = productPlan.plan.resources.find((resource) => resource.id === 'product.lakehouse-role.ledger-publisher');
    const readerRole = productPlan.plan.resources.find((resource) => resource.id === 'product.lakehouse-role.ledger-reader');
    expect(publisherRole?.configuration.assumeService).toBe('pods.eks.amazonaws.com');
    expect(JSON.stringify(publisherRole?.configuration.statements)).toContain('s3tables:UpdateTableMetadataLocation');
    expect(JSON.stringify(publisherRole?.configuration.statements)).toContain('s3tables:PutTableData');
    expect(JSON.stringify(readerRole?.configuration.statements)).toContain('s3tables:GetTableData');
    expect(JSON.stringify(readerRole?.configuration.statements)).not.toContain('s3tables:PutTableData');
    expect(productPlan.plan.resources.some((resource) => resource.id === 'product.lakehouse-pod-identity.ledger-publisher')).toBe(true);

    // bindEksProductWorkloads assigns dedicated ServiceAccount and rejects static AWS keys
    const fakeGraph = {
      apiVersion: 'archimancy.appGraph/v1alpha1' as const,
      kind: 'ApplicationGraph' as const,
      metadata: { name: 'ledger', namespace: 'ledger-staging' },
      nodes: [{ id: 'lakehouse-publication.one', kind: 'lakehousePublication', name: 'one', stability: 'experimental' }],
      edges: [],
      providerBindings: [],
    };
    const fakePlan = {
      schemaVersion: 'archimancy.implementationPlan/v1alpha1' as const,
      application: 'ledger',
      profile: 'staging',
      implementations: [],
      bindings: [],
      dependencies: [],
    };
    const publisherDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'lakehouse-pub-1', namespace: 'ledger-staging', labels: { 'app.kubernetes.io/component': 'lakehouse-publisher' } },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'publisher',
              env: [
                { name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: productPlan.bindings.lakehouse!.tableBucketArn },
              ],
            }],
          },
        },
      },
    };
    const [bound] = bindEksProductWorkloads(
      [publisherDeployment],
      productPlan.bindings,
      fakeGraph as unknown as ApplicationGraph,
      fakePlan as never,
      [{
        name: 'lakehouse-pub-1',
        nodeId: 'lakehouse-publication.one',
        role: 'lakehouse',
        source: '/tmp/pub.mjs',
        digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        executionNodeIds: ['lakehouse-publication.one'],
        databaseConsumerNodeIds: [],
      }],
    );
    const boundMeta = bound?.metadata as { annotations?: Record<string, string> };
    const boundSpec = bound?.spec as { template?: { spec?: { serviceAccountName?: string } } };
    expect(boundSpec?.template?.spec?.serviceAccountName).toMatch(/^ledger-lakehouse-[a-f0-9]{12}$/u);
    expect(JSON.parse(boundMeta?.annotations?.[applicationEksProductLakehouseAccessAnnotation] ?? '{}')).toEqual({
      serviceAccount: boundSpec?.template?.spec?.serviceAccountName,
      provisionServiceAccount: true,
      operations: ['read', 'write'],
    });

    // Satellite-hub workload declaring lakehouse write access binds to its external ServiceAccount with read+write operations
    const satelliteGraph = {
      ...fakeGraph,
      nodes: [
        {
          id: 'satellite.archiver',
          kind: 'satellite',
          name: 'archiver',
          stability: 'experimental',
          httpPort: 8091,
          lakehouse: {
            serviceAccount: 'ledger-lakehouse-writer',
            operations: ['read', 'write'],
          },
        },
      ],
    };
    const satelliteDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'ledger-archiver-hub',
        namespace: 'ledger-staging',
        labels: {
          'app.kubernetes.io/component': 'satellite-hub',
          'archimancy.com/satellite': 'archiver',
        },
      },
      spec: {
        template: {
          spec: {
            serviceAccountName: 'ledger-lakehouse-writer',
            containers: [{
              name: 'satellite-hub',
              env: [
                { name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: productPlan.bindings.lakehouse!.tableBucketArn },
              ],
            }],
          },
        },
      },
    };
    const [boundSatellite] = bindEksProductWorkloads(
      [satelliteDeployment],
      productPlan.bindings,
      satelliteGraph as unknown as ApplicationGraph,
      fakePlan as never,
      [],
    );
    const satMeta = boundSatellite?.metadata as { annotations?: Record<string, string> };
    const satSpec = boundSatellite?.spec as { template?: { spec?: { serviceAccountName?: string } } };
    expect(satSpec?.template?.spec?.serviceAccountName).toBe('ledger-lakehouse-writer');
    expect(JSON.parse(satMeta?.annotations?.[applicationEksProductLakehouseAccessAnnotation] ?? '{}')).toEqual({
      serviceAccount: 'ledger-lakehouse-writer',
      provisionServiceAccount: true,
      operations: ['read', 'write'],
    });

    // Static AWS credentials on a Pod Identity Iceberg workload are strictly refused
    const badDeployment = {
      ...publisherDeployment,
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'publisher',
              env: [
                { name: 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN', value: productPlan.bindings.lakehouse!.tableBucketArn },
                { name: 'AWS_ACCESS_KEY_ID', value: 'AKIAEXAMPLE000000001' },
              ],
            }],
          },
        },
      },
    };
    expect(() => bindEksProductWorkloads(
      [badDeployment],
      productPlan.bindings,
      fakeGraph as unknown as ApplicationGraph,
      fakePlan as never,
      [],
    )).toThrow('PRODUCT_LAKEHOUSE_CREDENTIALS_CONFLICT');
  });

  it('wires S3 remote object storage and isolates per-dataset table names in multi-table Iceberg apps', () => {
    const tableBucketArn = 'arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history';
    const multiTableGraph: ApplicationGraph = {
      apiVersion: 'archimancy.appGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'multi-table-analytics', namespace: 'analytics-staging' },
      nodes: [
        {
          id: 'provider.lakehouse-dataset.events-history',
          kind: 'provider',
          name: 'LakehouseDataset',
          stability: 'experimental',
          interface: 'LakehouseDataset',
          implementation: 'iceberg-dataset',
          config: {
            qualification: { name: 'events-history' },
            rowSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
            lakehouseDataset: {
              kind: 'iceberg-dataset',
              catalog: {
                kind: 's3-tables',
                tableBucketArn,
                region: 'us-east-1',
                namespace: 'analytics_staging',
                table: 'events_history',
              },
              engine: { kind: 'duckdb' },
              schemaRevision: 'v1',
            },
          },
        },
        {
          id: 'provider.lakehouse-dataset.audit-log',
          kind: 'provider',
          name: 'LakehouseDataset',
          stability: 'experimental',
          interface: 'LakehouseDataset',
          implementation: 'iceberg-dataset',
          config: {
            qualification: { name: 'audit-log' },
            rowSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
            lakehouseDataset: {
              kind: 'iceberg-dataset',
              catalog: {
                kind: 's3-tables',
                tableBucketArn,
                region: 'us-east-1',
                namespace: 'analytics_staging',
                table: 'audit_log',
              },
              engine: { kind: 'duckdb' },
              schemaRevision: 'v1',
            },
          },
        },
      ],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
      compatibility: {
        stablePublicApis: [],
        documentedInternalContracts: [],
        experimentalSurfaces: [],
        postV3Surfaces: [],
        labels: [],
      },
    };

    const generated = generatedApplicationLakehouseRuntimeSource({
      graph: multiTableGraph,
      executionTarget: 'kubernetes',
    });
    expect(generated.hasLakehouse).toBe(true);
    expect(generated.datasets).toHaveLength(2);
    expect(generated.imports.join('\n')).toContain('createIcebergS3ObjectStorage');
    expect(generated.source).toContain('remoteStorage = createIcebergS3ObjectStorage(');
    expect(generated.source).toContain('...(remoteStorage ? { remoteStorage } : {})');
    expect(generated.source).toContain("const scopedEnv = 'ARCHIMANCY_ICEBERG_TABLE_' + String(qualification).toUpperCase()");
    // Multi-table runtime must NOT let a single global ARCHIMANCY_ICEBERG_TABLE override all tables
    expect(generated.source).toContain('if (false && process.env.ARCHIMANCY_ICEBERG_TABLE)');
  });
});
