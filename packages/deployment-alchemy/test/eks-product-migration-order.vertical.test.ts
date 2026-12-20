import type { ApplicationTypeKroDeclaration } from '@archimancy/deployment-typekro';
import { createResource } from 'typekro';
import { expect, it } from 'vitest';
import { splitEksProductMigrations } from '../src/eks-product-migration-order.js';

const namespace = 'example-staging';
const migration: ApplicationTypeKroDeclaration = {
  id: 'schema-migration', dependsOn: [],
  props: { namespace, deploymentStrategy: 'direct', resource: createResource({
    apiVersion: 'batch/v1', kind: 'Job', metadata: {
      name: 'schema-migration', namespace,
      labels: { 'app.kubernetes.io/component': 'migration' },
      annotations: { 'archimancy.com/migration-digest': 'sha256:abc' },
    },
  }) },
};
const service: ApplicationTypeKroDeclaration = {
  id: 'query-service', dependsOn: [], schedulingDependsOn: [migration.id],
  props: { namespace, deploymentStrategy: 'direct', resource: createResource({
    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'query-service', namespace },
  }) },
};

it('awaits the compiled migration before grants and hands workloads to the grant barrier', () => {
  const phases = splitEksProductMigrations([migration, service]);
  expect(phases.migrations).toMatchObject([{ id: migration.id, props: { options: { waitForReady: true } } }]);
  expect(phases.workloads).toMatchObject([{ id: service.id, schedulingDependsOn: [] }]);
});

it('refuses to discard a direct data reference across the grant barrier', () => {
  expect(() => splitEksProductMigrations([migration, { ...service, dependsOn: [migration.id] }]))
    .toThrow(/PRODUCT_MIGRATION_ORDER_UNSUPPORTED/u);
});
