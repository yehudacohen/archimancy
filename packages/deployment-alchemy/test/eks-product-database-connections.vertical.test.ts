// typecast-file-boundary: the test reads the planned composition spec and the rendered setup script as untyped JSON.
// A product's database connections on the shared Postgres server. Each workload login role is limited to the
// connections its workload's pods can hold during a rollout, and a plan whose workloads can hold more than the
// product's declared budget is refused, naming the largest consumers, before anything is applied.
import { describe, expect, test } from 'vitest';
import { applicationEksProductDatabaseSetupComposition } from '../src/eks-product-database-setup.js';
import { compileApplicationEksProductPlan, type ApplicationEksProductWorkloadDatabaseAccess } from '../../deployment-compiler/src/eks-product-plan.js';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';

const access = (workload: string, connections: number | undefined, deferredStores: readonly string[] = []): ApplicationEksProductWorkloadDatabaseAccess => ({
  workloadIdentity: `runtime:reactive:${workload}`, implementationId: 'db', functions: [], deferredStores,
  tables: [{ schema: 'public', table: `${workload}_rows`, access: 'write' }],
  ...(connections === undefined ? {} : { connections }),
});
const platform = () => {
  const outputs = neutralPlatformOutputs();
  return { ...outputs, services: { ...outputs.services, postgres: { ...outputs.services.postgres, clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie' } } };
};
const plan = (workloads: readonly ApplicationEksProductWorkloadDatabaseAccess[], databaseConnections?: number) => compileApplicationEksProductPlan(platform(),
  neutralProductSpec({ databases: [{ id: 'main', workloads }], secrets: [], ...(databaseConnections === undefined ? {} : { quota: { databaseConnections } }) }));

describe('product database connections on the shared Postgres server', () => {
  test('each workload role is limited to its workload\'s connection ceiling', async () => {
    const { plan: planned } = plan([access('gateway', 30), access('worker', 54), access('reports', undefined)]);
    const roles = planned.resources.find(({ id }) => id === 'product.database-roles');
    const configuration = roles?.configuration as { spec: { databases: { roles: { role: string; connectionLimit?: number }[] }[] } };
    const limits = (configuration.spec.databases[0]?.roles ?? []).map(({ connectionLimit }) => connectionLimit ?? 'none');
    expect(limits).toHaveLength(3);
    expect([...limits].sort()).toEqual([30, 54, 'none']);
    const declarations = await applicationEksProductDatabaseSetupComposition.render({
      resourceId: 'product.database-roles', spec: configuration.spec, output: value => value, plan: { strict: false },
    });
    const script = JSON.stringify(declarations.map(({ props }) => props.resource));
    expect(script).toContain('CONNECTION LIMIT %s');
    expect(script).toMatch(/rolconnlimit = 30\b/u);
    expect(script).toMatch(/rolconnlimit = 54\b/u);
    expect(script).toMatch(/rolconnlimit = -1\b/u);
  });

  test('a plan over the product\'s database connection budget is refused, naming the largest consumers', () => {
    const workloads = [access('gateway', 30), access('worker', 54), access('reports', 12, ['legacy-store'])];
    expect(() => plan(workloads, 96)).not.toThrow();
    expect(() => plan(workloads, 95)).toThrow(/PRODUCT_DATABASE_CONNECTION_BUDGET_EXCEEDED: the product's workloads can hold 96 database connections, over quota\.databaseConnections 95\. Largest: archimancy_w_\S+ \(database main\) 54, archimancy_w_\S+ \(database main\) 30, runtime:reactive:reports on the runtime role \(database main\) 12\./u);
  });

  test('a budget cannot be kept for a workload without a connection ceiling', () => {
    expect(() => plan([access('gateway', 30), access('reports', undefined)], 500)).toThrow(/PRODUCT_DATABASE_CONNECTION_BUDGET_UNKNOWN/u);
  });
});
