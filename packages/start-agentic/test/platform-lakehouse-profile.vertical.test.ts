import {
  app,
  type,
} from '@archimancy/archimancy';
import type { ApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { AgenticPlatform, agenticProfilesWith } from '@archimancy/start-agentic';
import { describe, expect, it } from 'vitest';

describe('AgenticPlatform Iceberg lakehouse bindings', () => {
  it('binds AgenticPlatform.lakehouse and aws-platform Iceberg providers from product bindings and fails closed when absent', () => {
    const baseBindings: ApplicationEksProductBindings = {
      apiVersion: 'archimancy.eksProductBindings/v1alpha1',
      application: 'neutral-product',
      environment: 'staging',
      namespace: 'neutral-staging',
      hostname: 'neutral.example.test',
      gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
      databases: [{
        id: 'primary',
        host: 'pg.platform-data.svc.cluster.local',
        port: 5432,
        database: 'neutral_staging',
        cluster: 'shared-pg',
        connectionSecret: { name: 'neutral-db-app', key: 'uri' },
        workloads: [],
      }],
      secrets: [],
      placement: {
        stateless: { topologySpreadConstraints: [] },
        stateful: { tolerations: [], nodeSelector: {} },
      },
    };
    const lakehouseBindings: ApplicationEksProductBindings = {
      ...baseBindings,
      lakehouse: {
        tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
        region: 'us-east-1',
        endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
        namespace: 'neutral_analytics',
        serviceAccount: 'neutral-lakehouse-sa',
      },
    };

    expect(() => AgenticPlatform.lakehouse(baseBindings)).toThrow('PRODUCT_LAKEHOUSE_BINDING_UNRESOLVED');
    expect(() => AgenticPlatform.lakehouseDataset(baseBindings)).toThrow('PRODUCT_LAKEHOUSE_BINDING_UNRESOLVED');
    expect(() => AgenticPlatform.lakehouseQueries(baseBindings)).toThrow('PRODUCT_LAKEHOUSE_BINDING_UNRESOLVED');

    const pair = AgenticPlatform.lakehouse(lakehouseBindings, { table: 'catalog_events', maximumRows: 500 });
    expect(pair.dataset.catalog).toEqual({
      kind: 's3-tables',
      tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
      region: 'us-east-1',
      endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
      namespace: 'neutral_analytics',
      table: 'catalog_events',
    });
    expect(pair.queries.maximumRows).toBe(500);

    const ctx = AgenticPlatform.context(lakehouseBindings, { application: 'neutral-product', namespace: 'neutral-staging' });
    expect(ctx.lakehouseDataset({ table: 'ctx_table' }).catalog.kind).toBe('s3-tables');
    expect(ctx.lakehouseQueries({ table: 'ctx_table' }).catalog?.kind).toBe('s3-tables');

    const platformApp = app('neutral-product', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    // typecast: minimal test fixture omits unrelated full Agentic installation fields.
    platformApp.include(agenticProfilesWith({
      platform: { bindings: lakehouseBindings },
    }) as never);
    const platformImplementations = platformApp.implementationPlan('aws-platform').implementations.filter(
      (implementation) => implementation.identity.capability.interface === 'LakehouseDataset@v1alpha1'
        || implementation.identity.capability.interface === 'LakehouseQuery@v1alpha1',
    );
    expect(platformImplementations.map((implementation) => implementation.identity.provider.export).sort()).toEqual([
      'Lakehouse.icebergDataset',
      'Lakehouse.icebergQueries',
    ]);
  });
});
