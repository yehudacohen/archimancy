// typecast-file-boundary: the test reads plan configuration JSON as the shapes the compiler writes.
// Application traffic reaches the shared Postgres server through one pooler sized for the whole server, and a product
// chooses explicitly, per database, whether its workload roles use it or connect directly.
import { readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../src/aws-platform-plan.js';
import { applicationPostgresPoolerSizing } from '../src/aws-platform-postgres-pooler.js';
import { type ApplicationEksProductWorkloadDatabaseAccess, compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralInClusterPlatformSpec, neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralProductSpec } from './fixtures/eks-product-spec.js';

const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };
const databases = [{ product: 'alpha', environment: 'staging', id: 'main' }, { product: 'alpha', environment: 'staging', id: 'rights' },
  { product: 'beta-app', environment: 'prod', id: 'events', application: 'beta' }];

function platform(override: Record<string, unknown> = {}) {
  const base = neutralInClusterPlatformSpec();
  const inCluster = base.inCluster;
  if (!inCluster) throw new Error('fixture in-cluster block missing');
  return compileApplicationAwsPlatformPlan({ ...base, inCluster: { ...inCluster, externalSecrets: { chartVersion: '2.15.0' }, postgres: { ...postgres, databases, ...override } } });
}

describe('platform Postgres pooler', () => {
  test('is sized from the server\'s max_connections for the whole cluster, never per caller', () => {
    for (const maxConnections of [100, 300, 1000]) {
      for (const instances of [1, 2, 3]) {
        const sizing = applicationPostgresPoolerSizing({ maxConnections, databases: 3, environments: 2, installations: 1, instances });
        // Everything the pooler can hold, plus what direct connections can hold, fits in the server.
        const direct = 3 + 4 * 2 + 16 * 1 + 5 * 3;
        expect(sizing.maxDbConnections * instances * 3 + direct).toBeLessThanOrEqual(maxConnections);
        expect(sizing.connectionsPerDatabase).toBe(sizing.maxDbConnections * instances);
        expect(sizing.defaultPoolSize).toBeLessThanOrEqual(sizing.maxDbConnections);
      }
    }
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1 }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 43, connectionsPerDatabase: 86 });
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, memoryLimit: '2Gi' }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 12, maxDbConnections: 43, connectionsPerDatabase: 86 });
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 2, environments: 2, installations: 4, memoryLimit: '2Gi' }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 12, maxDbConnections: 44, connectionsPerDatabase: 88 });
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 2, environments: 2, installations: 4, memoryLimit: '4Gi' }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 53, connectionsPerDatabase: 106 });
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, memoryLimit: '4Gi' }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 43, connectionsPerDatabase: 86 });
    expect(applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, memoryLimit: '2Gi', defaultPoolSize: 15, maxDbConnections: 36 }))
      .toEqual({ instances: 2, maxClientConnections: 1000, defaultPoolSize: 15, maxDbConnections: 36, connectionsPerDatabase: 72 });
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 44, databases: 3, environments: 2, installations: 1 })).toThrow(/leaves 2 for pooled traffic/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, memoryLimit: '2Gi', maxDbConnections: 44 })).toThrow(/exceeds available server budget/u);

    // Optional PgBouncer timeout and reserve pool tuning passes through without raising connectionsPerDatabase.
    expect(applicationPostgresPoolerSizing({
      maxConnections: 300, databases: 3, environments: 2, installations: 1, memoryLimit: '2Gi',
      serverIdleTimeout: 300, reservePoolSize: 5, reservePoolTimeout: 3,
    })).toEqual({
      instances: 2, maxClientConnections: 1000, defaultPoolSize: 12, maxDbConnections: 43, connectionsPerDatabase: 86,
      serverIdleTimeout: 300, reservePoolSize: 5, reservePoolTimeout: 3,
    });
    expect(applicationPostgresPoolerSizing({
      maxConnections: 300, databases: 3, environments: 2, installations: 1,
      serverIdleTimeout: 0, reservePoolSize: 0,
    })).toEqual({
      instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 43, connectionsPerDatabase: 86,
      serverIdleTimeout: 0, reservePoolSize: 0,
    });
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, serverIdleTimeout: -1 })).toThrow(/serverIdleTimeout must be a non-negative integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, serverIdleTimeout: 1.5 })).toThrow(/serverIdleTimeout must be a non-negative integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, reservePoolSize: -1 })).toThrow(/reservePoolSize must be a non-negative integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, reservePoolSize: 2.5 })).toThrow(/reservePoolSize must be a non-negative integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, reservePoolTimeout: 0 })).toThrow(/reservePoolTimeout must be a positive integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, reservePoolTimeout: -2 })).toThrow(/reservePoolTimeout must be a positive integer/u);
    expect(() => applicationPostgresPoolerSizing({ maxConnections: 300, databases: 3, environments: 2, installations: 1, reservePoolTimeout: 0.5 })).toThrow(/reservePoolTimeout must be a positive integer/u);
  });

  test('supports per-database pooler cap overrides inside the server max_connections budget and fails closed when over budget', () => {
    // direct = 3 + 4*2 + 16*1 + 5*3 = 42, budget = 150 - 42 = 108.
    // Uniform maxDbConnections = 30 across 2 * 3 = 6 slots would require 180 (> 108).
    expect(() => applicationPostgresPoolerSizing({
      maxConnections: 150, databases: 3, environments: 2, installations: 1, maxDbConnections: 30,
    })).toThrow(/exceeds available server budget 18/u);

    // Per-database overrides fit inside 108: 2 * (6 + 6 + 42) = 108.
    const allOverridden = applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      databaseOverrides: {
        alpha_staging_rights: { maxDbConnections: 6 },
        beta_app_prod_events: { maxDbConnections: 6 },
        alpha_staging_main: { maxDbConnections: 42 },
      },
    });
    expect(allOverridden).toEqual({
      instances: 2,
      maxClientConnections: 1000,
      defaultPoolSize: 6,
      maxDbConnections: 42,
      connectionsPerDatabase: 84,
      databaseLimits: {
        alpha_staging_rights: { maxDbConnections: 6, connectionsPerDatabase: 12, databaseConnectionLimit: 17 },
        beta_app_prod_events: { maxDbConnections: 6, connectionsPerDatabase: 12, databaseConnectionLimit: 17 },
        alpha_staging_main: { maxDbConnections: 42, connectionsPerDatabase: 84, databaseConnectionLimit: 89 },
      },
    });

    // Mixed overrides leave remaining budget to unoverridden databases: (108 - 2*(6+6)) / 2 = 42.
    const mixed = applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      databaseOverrides: {
        alpha_staging_rights: { maxDbConnections: 6 },
        beta_app_prod_events: { maxDbConnections: 6 },
      },
    });
    expect(mixed.connectionsPerDatabase).toBe(84);
    expect(mixed.databaseLimits).toEqual({
      alpha_staging_rights: { maxDbConnections: 6, connectionsPerDatabase: 12, databaseConnectionLimit: 17 },
      beta_app_prod_events: { maxDbConnections: 6, connectionsPerDatabase: 12, databaseConnectionLimit: 17 },
    });

    // Over-budget sum fails closed: 2 * (6 + 6 + 43) = 110 > 108.
    expect(() => applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      databaseOverrides: {
        alpha_staging_rights: { maxDbConnections: 6 },
        beta_app_prod_events: { maxDbConnections: 6 },
        alpha_staging_main: { maxDbConnections: 43 },
      },
    })).toThrow(/exceeding available server budget 108/u);

    // Unknown database name and unsupported per-database defaultPoolSize fail closed.
    expect(() => applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      databaseOverrides: { missing_db: { maxDbConnections: 6 } },
    })).toThrow(/unknown pooled database "missing_db"/u);
    expect(() => applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      databaseOverrides: { alpha_staging_rights: { maxDbConnections: 6, defaultPoolSize: 4 } } as Record<string, { maxDbConnections?: number }>,
    })).toThrow(/defaultPoolSize is not supported/u);

    // Platform plan publishes per-database caps in outputs and enforces aggregate ALTER DATABASE CONNECTION LIMIT
    // in tenant setup so multiple workload roles sharing a smaller database cannot exceed the server budget.
    const tunedPlan = platform({
      maxConnections: 150,
      pooler: {
        databaseOverrides: {
          alpha_staging_rights: { maxDbConnections: 6 },
          beta_app_prod_events: { maxDbConnections: 6 },
          alpha_staging_main: { maxDbConnections: 42 },
        },
      },
    });
    const outputsDoc = tunedPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { postgres: { pooler: Record<string, unknown> } };
    };
    expect(outputsDoc.services.postgres.pooler).toEqual({
      service: 'platform-pooler-rw',
      port: 5432,
      connectionsPerDatabase: 84,
      databaseConnectionsPerDatabase: {
        alpha_staging_rights: 12,
        beta_app_prod_events: 12,
        alpha_staging_main: 84,
      },
    });
    const tenantSetupSpec = tunedPlan.resources.find(({ id }) => id === 'incluster.postgres-tenants')?.configuration.spec as {
      databases: Array<{ database: string; connectionLimit?: number }>;
    };
    expect(tenantSetupSpec.databases.find((db) => db.database === 'alpha_staging_rights')?.connectionLimit).toBe(17);
    expect(tenantSetupSpec.databases.find((db) => db.database === 'beta_app_prod_events')?.connectionLimit).toBe(17);
    expect(tenantSetupSpec.databases.find((db) => db.database === 'alpha_staging_main')?.connectionLimit).toBe(89);

    // Exact multi-role server-budget scenario: maxConnections = 57, direct = 17 (3 + 4*1 + 16*0 + 5*2),
    // pooled budget = 40, DB A = 30, DB B = 10, instances = 1. Even though PgBouncer's global max_db_connections
    // is raised to 30, PostgreSQL enforces DB B CONNECTION LIMIT 15 (10 pooled + 5 direct) and DB A 35 (30 + 5),
    // keeping total server connections <= 3 + 4 + 35 + 15 = 57.
    const asymmetric = applicationPostgresPoolerSizing({
      maxConnections: 57,
      databases: 2,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights'],
      environments: 1,
      installations: 0,
      instances: 1,
      databaseOverrides: {
        alpha_staging_main: { maxDbConnections: 30 },
        alpha_staging_rights: { maxDbConnections: 10 },
      },
    });
    expect(asymmetric.maxDbConnections).toBe(30);
    // When all databases are overridden and defaultPoolSize is omitted, clamp defaultPoolSize to the smallest DB cap (10).
    expect(asymmetric.defaultPoolSize).toBe(10);
    expect(asymmetric.databaseLimits).toEqual({
      alpha_staging_main: { maxDbConnections: 30, connectionsPerDatabase: 30, databaseConnectionLimit: 35 },
      alpha_staging_rights: { maxDbConnections: 10, connectionsPerDatabase: 10, databaseConnectionLimit: 15 },
    });
    const mainLimit = asymmetric.databaseLimits?.alpha_staging_main;
    const rightsLimit = asymmetric.databaseLimits?.alpha_staging_rights;
    expect(mainLimit).toBeDefined();
    expect(rightsLimit).toBeDefined();
    if (!mainLimit || !rightsLimit) throw new Error('Expected asymmetric database limits.');
    const superuserAndProvisioner = 3 + 4;
    expect(
      superuserAndProvisioner
      + mainLimit.databaseConnectionLimit
      + rightsLimit.databaseConnectionLimit,
    ).toBe(57);
    const asymmetricOutputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: {
        ...neutralPlatformOutputs().services,
        postgres: {
          ...neutralPlatformOutputs().services.postgres,
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          pooler: {
            service: 'platform-pooler-rw',
            port: 5432,
            connectionsPerDatabase: asymmetric.connectionsPerDatabase,
            databaseConnectionsPerDatabase: {
              alpha_staging_main: mainLimit.connectionsPerDatabase,
              alpha_staging_rights: rightsLimit.connectionsPerDatabase,
            },
          },
        },
      },
    }));
    const multiRoleProduct = compileApplicationEksProductPlan(
      asymmetricOutputs,
      neutralProductSpec({
        product: 'alpha',
        environment: 'staging',
        databases: [
          { id: 'main', workloads: [access('api', 15), access('worker', 15)] },
          { id: 'rights', workloads: [access('reader', 8), access('writer', 8), access('auditor', 8)] },
        ],
        secrets: [],
        quota: { databaseConnections: 40 },
      }),
    );
    const roleLimits = (multiRoleProduct.plan.resources.find(({ id }) => id === 'product.database-roles')?.configuration.spec as {
      databases: Array<{ database: string; roles: Array<{ connectionLimit?: number }> }>;
    }).databases;
    expect(roleLimits.find((db) => db.database === 'alpha_staging_rights')?.roles.map((r) => r.connectionLimit)).toEqual([10, 10, 10]);
    expect(roleLimits.find((db) => db.database === 'alpha_staging_main')?.roles.map((r) => r.connectionLimit)).toEqual([30, 30]);

    // Apply -> change -> remove -> reapply: removing the final override explicitly emits connectionLimit: -1
    // so PostgreSQL resets any previously retained ALTER DATABASE ... CONNECTION LIMIT back to unlimited.
    const tenantLimits = (plan: ReturnType<typeof platform>) => Object.fromEntries(
      ((plan.resources.find(({ id }) => id === 'incluster.postgres-tenants')?.configuration.spec as {
        databases: Array<{ database: string; connectionLimit?: number }>;
      }).databases).map((db) => [db.database, db.connectionLimit]),
    );
    const applied = platform({
      maxConnections: 150,
      pooler: { databaseOverrides: { alpha_staging_rights: { maxDbConnections: 6 } } },
    });
    expect(tenantLimits(applied)).toEqual({
      alpha_staging_rights: 17,
      alpha_staging_main: 61,
      beta_app_prod_events: 61,
    });
    const changed = platform({
      maxConnections: 150,
      pooler: { databaseOverrides: { alpha_staging_rights: { maxDbConnections: 10 } } },
    });
    expect(tenantLimits(changed)).toEqual({
      alpha_staging_rights: 25,
      alpha_staging_main: 57,
      beta_app_prod_events: 57,
    });
    const removed = platform({ maxConnections: 150 });
    expect(tenantLimits(removed)).toEqual({
      alpha_staging_rights: -1,
      alpha_staging_main: -1,
      beta_app_prod_events: -1,
    });
    const reapplied = platform({
      maxConnections: 150,
      pooler: { databaseOverrides: { alpha_staging_rights: { maxDbConnections: 6 } } },
    });
    expect(tenantLimits(reapplied)).toEqual({
      alpha_staging_rights: 17,
      alpha_staging_main: 61,
      beta_app_prod_events: 61,
    });
  });

  test('the plan declares the pooler on the cluster and publishes it to products', () => {
    // Default 2Gi Postgres container caps pooler backends to 12/44 per instance (88 per database across 2 instances).
    const smallPlan = platform({ maxConnections: 300 });
    const smallCnpg = smallPlan.resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as { maxConnections: number; pooler: Record<string, unknown> };
    expect(smallCnpg.maxConnections).toBe(300);
    expect(smallCnpg.pooler).toEqual({ name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 12, maxDbConnections: 44 });
    const smallOutputs = smallPlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as { services: { postgres: Record<string, unknown> } };
    expect(smallOutputs.services.postgres.pooler).toEqual({ service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 88 });
    expect(smallOutputs.services.postgres.service).toBe('platform-rw');

    // Explicit pooler overrides on a 2Gi container are respected within maxConnections.
    expect(platform({ maxConnections: 300, pooler: { defaultPoolSize: 14, maxDbConnections: 28 } }).resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec)
      .toMatchObject({ pooler: { instances: 2, defaultPoolSize: 14, maxDbConnections: 28 } });
    // Explicit PgBouncer tuning overrides are forwarded verbatim while omitted fields stay unset.
    const tunedCnpg = platform({ maxConnections: 300, pooler: { serverIdleTimeout: 300, reservePoolSize: 4, reservePoolTimeout: 5 } }).resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as { pooler: Record<string, unknown> };
    expect(tunedCnpg.pooler).toEqual({
      name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 12, maxDbConnections: 44,
      serverIdleTimeout: 300, reservePoolSize: 4, reservePoolTimeout: 5,
    });
    expect(smallCnpg.pooler).not.toHaveProperty('serverIdleTimeout');
    expect(smallCnpg.pooler).not.toHaveProperty('reservePoolSize');
    expect(smallCnpg.pooler).not.toHaveProperty('reservePoolTimeout');

    // >= 4Gi Postgres container retains the full server-budget pooler sizing: (300 - 3 - 8 - 15) / (2 * 3) = 45.
    const largeResources = { requests: { cpu: '500m', memory: '2Gi' }, limits: { memory: '4Gi' } };
    const largePlan = platform({ maxConnections: 300, resources: largeResources });
    const largeCnpg = largePlan.resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as { maxConnections: number; pooler: Record<string, unknown> };
    expect(largeCnpg.pooler).toEqual({ name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 45 });
    const largeOutputs = largePlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as { services: { postgres: Record<string, unknown> } };
    expect(largeOutputs.services.postgres.pooler).toEqual({ service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 90 });
    expect(platform({ maxConnections: 300, resources: largeResources, pooler: { instances: 1 } }).resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec)
      .toMatchObject({ pooler: { instances: 1, maxDbConnections: 91 } });
    // No product database, no pooler.
    expect((platform({ databases: [] }).resources.find(({ id }) => id === 'incluster.postgres')?.configuration.spec as object)).not.toHaveProperty('pooler');
  });
});

const access = (workload: string, connections: number): ApplicationEksProductWorkloadDatabaseAccess => ({
  workloadIdentity: `runtime:reactive:${workload}`, implementationId: 'db', functions: [], deferredStores: [],
  tables: [{ schema: 'public', table: `${workload}_rows`, access: 'write' }], connections,
});

describe('product database pooling', () => {
  const pooledOutputs = () => {
    const outputs = neutralPlatformOutputs();
    return readApplicationAwsPlatformOutputs(JSON.stringify({ ...outputs, services: { ...outputs.services, postgres: { ...outputs.services.postgres,
      clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', pooler: { service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 74 } } } }));
  };
  const planFor = (pooling: 'transaction' | 'session' | undefined, quota?: number) => compileApplicationEksProductPlan(pooledOutputs(),
    neutralProductSpec({ databases: [{ id: 'main', workloads: [access('gateway', 30), access('worker', 54)], ...(pooling ? { pooling } : {}) }], secrets: [],
      ...(quota === undefined ? {} : { quota: { databaseConnections: quota } }) }));
  const secrets = (plan: ReturnType<typeof planFor>['plan']) => (plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
    secrets: { name: string; connection?: { host: string; port: number } }[] }).secrets.filter(({ connection }) => connection);
  const limits = (plan: ReturnType<typeof planFor>['plan']) => (plan.resources.find(({ id }) => id === 'product.database-roles')?.configuration.spec as {
    databases: { host: string; roles: { connectionLimit?: number }[] }[] }).databases[0];

  test('workload roles connect through the pooler by default; the runtime role and setup connect directly', () => {
    const { plan, bindings } = planFor(undefined);
    const connections = secrets(plan);
    expect(connections.filter(({ connection }) => connection?.host === 'platform-pooler-rw.platform-postgres.svc.cluster.local')).toHaveLength(2);
    expect(connections.filter(({ connection }) => connection?.host === 'platform-rw.platform-postgres.svc.cluster.local')).toHaveLength(1);
    // Every workload role holds the pooler's cap for the database, not its pods' pool sizes.
    expect(limits(plan)?.roles.map(({ connectionLimit }) => connectionLimit)).toEqual([74, 74]);
    expect(limits(plan)?.host).toBe('platform-rw.platform-postgres.svc.cluster.local');
    expect(bindings.databases[0]).toMatchObject({ pooling: 'transaction', host: 'platform-rw.platform-postgres.svc.cluster.local' });
  });

  test('a database that needs session features connects directly and keeps its pod ceilings', () => {
    const { plan, bindings } = planFor('session');
    expect(secrets(plan).every(({ connection }) => connection?.host === 'platform-rw.platform-postgres.svc.cluster.local')).toBe(true);
    expect(limits(plan)?.roles.map(({ connectionLimit }) => connectionLimit).sort()).toEqual([30, 54]);
    expect(bindings.databases[0]?.pooling).toBe('session');
  });

  test('a pooled database counts once against the product budget: the pooler\'s cap', () => {
    expect(() => planFor(undefined, 74)).not.toThrow();
    expect(() => planFor(undefined, 73)).toThrow(/can hold 74 database connections, over quota\.databaseConnections 73\. Largest: the pooler \(database main\) 74/u);
  });

  test('applies databaseConnectionsPerDatabase override to role connectionLimit and product budget', () => {
    const outputs = neutralPlatformOutputs();
    const overriddenOutputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...outputs,
      services: {
        ...outputs.services,
        postgres: {
          ...outputs.services.postgres,
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          pooler: {
            service: 'platform-pooler-rw',
            port: 5432,
            connectionsPerDatabase: 74,
            databaseConnectionsPerDatabase: { guestbook_staging_main: 12 },
          },
        },
      },
    }));
    const spec = neutralProductSpec({
      databases: [{ id: 'main', workloads: [access('gateway', 30), access('worker', 54)] }],
      secrets: [],
      quota: { databaseConnections: 12 },
    });
    const { plan } = compileApplicationEksProductPlan(overriddenOutputs, spec);
    expect(limits(plan)?.roles.map(({ connectionLimit }) => connectionLimit)).toEqual([12, 12]);
    expect(() => compileApplicationEksProductPlan(overriddenOutputs, { ...spec, quota: { databaseConnections: 11 } }))
      .toThrow(/can hold 12 database connections, over quota\.databaseConnections 11/u);
  });

  test('publishes readService on 2-node clusters, rejects readPooler when instances < 3, and budgets rw + ro + direct-r jointly', () => {
    const twoNodePlan = platform({ maxConnections: 150, instances: 2 });
    const twoNodeOutputs = twoNodePlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { postgres: Record<string, unknown> };
    };
    expect(twoNodeOutputs.services.postgres.readService).toBe('platform-r');
    expect(twoNodeOutputs.services.postgres).not.toHaveProperty('readPooler');
    expect(() => platform({ maxConnections: 150, instances: 2, readPooler: { instances: 2, maxDbConnections: 10 } }))
      .toThrow(/PLATFORM_POSTGRES_READ_POOLER_REQUIRES_THREE_INSTANCES/u);

    // Three-node cluster allows readPooler and budgets rw + ro + direct-r without multiplying direct-r by pooler instances.
    // direct = 3 + 4*2 + 16*1 + 5*3 = 42. directRead = 10. ro = 2 * 3 * 5 = 30.
    // remainingBudget for rw = 150 - 42 - 10 - 30 = 68 -> floor(68 / (2 * 3)) = 11 per rw pooler instance.
    const joint = applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      directReadConnectionsByDatabase: { alpha_staging_main: 10 },
      readPooler: { instances: 2, maxDbConnections: 5 },
    });
    expect(joint.maxDbConnections).toBe(11);
    expect(joint.connectionsPerDatabase).toBe(22);
    expect(joint.readPooler).toMatchObject({ instances: 2, maxDbConnections: 5, connectionsPerDatabase: 10 });
    // alpha_staging_main ALTER DATABASE LIMIT = 22 (rw) + 10 (ro) + 10 (direct-r) + 5 (direct) = 47.
    expect(joint.databaseLimits?.alpha_staging_main?.databaseConnectionLimit).toBe(47);
    // alpha_staging_rights ALTER DATABASE LIMIT = 22 (rw) + 10 (ro) + 0 (direct-r) + 5 (direct) = 37.
    expect(joint.databaseLimits?.alpha_staging_rights?.databaseConnectionLimit).toBe(37);
    expect(42 + 47 - 5 + 37 - 5 + 37 - 5).toBeLessThanOrEqual(150);

    // Over-budget direct-r + ro + rw fails closed.
    expect(() => applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      directReadConnectionsByDatabase: { alpha_staging_main: 80 },
      readPooler: { instances: 2, maxDbConnections: 5 },
    })).toThrow(/after 42 direct, 80 direct read, 30 read-pooler/u);

    // readPooler.databaseLimits exposes only read-pooler sizing (authoritative ALTER DATABASE limit lives on databaseLimits).
    const jointWithRoOverride = applicationPostgresPoolerSizing({
      maxConnections: 150,
      databases: 3,
      databaseNames: ['alpha_staging_main', 'alpha_staging_rights', 'beta_app_prod_events'],
      environments: 2,
      installations: 1,
      directReadConnectionsByDatabase: { alpha_staging_main: 10 },
      readPooler: { instances: 2, databaseOverrides: { alpha_staging_main: { maxDbConnections: 6 }, alpha_staging_rights: { maxDbConnections: 4 }, beta_app_prod_events: { maxDbConnections: 4 } } },
    });
    expect(jointWithRoOverride.readPooler?.databaseLimits?.alpha_staging_main).toEqual({
      maxDbConnections: 6,
      connectionsPerDatabase: 12,
    });
    expect(jointWithRoOverride.readPooler?.databaseLimits?.alpha_staging_main).not.toHaveProperty('databaseConnectionLimit');
    expect(jointWithRoOverride.databaseLimits?.alpha_staging_main?.databaseConnectionLimit).toBeDefined();

    const threeNodePlan = platform({
      maxConnections: 150,
      instances: 3,
      directReadConnectionsByDatabase: { alpha_staging_main: 10 },
      readPooler: { instances: 2, maxDbConnections: 5 },
    });
    const threeNodeOutputs = threeNodePlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { postgres: Record<string, unknown> };
    };
    expect(threeNodeOutputs.services.postgres.readService).toBe('platform-r');
    expect(threeNodeOutputs.services.postgres.readPooler).toEqual({
      service: 'platform-pooler-ro',
      port: 5432,
      connectionsPerDatabase: 10,
    });
  });

  test('routes read-only workload ExternalSecrets to readService/readPooler, rejects writes, and enforces joint product budget', () => {
    const readOnlyAccess = (workload: string, connections: number, databaseEndpoint: 'read-service' | 'read-pooler'): ApplicationEksProductWorkloadDatabaseAccess => ({
      workloadIdentity: `runtime:reactive:${workload}`,
      implementationId: 'db',
      functions: [],
      deferredStores: [],
      tables: [
        { schema: 'public', table: 'items', access: 'read' },
        { schema: 'public', table: 'archimancy_authority_records', access: 'read' },
      ],
      connections,
      databaseEndpoint,
    });
    const twoNodeOutputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: {
        ...neutralPlatformOutputs().services,
        postgres: {
          ...neutralPlatformOutputs().services.postgres,
          readService: 'platform-r',
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          pooler: { service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 74 },
        },
      },
    }));
    const readServiceSpec = neutralProductSpec({
      databases: [{ id: 'main', workloads: [access('writer', 30), readOnlyAccess('public-reads', 16, 'read-service')] }],
      secrets: [],
      quota: { databaseConnections: 90 },
    });
    const { plan, bindings } = compileApplicationEksProductPlan(twoNodeOutputs, readServiceSpec);
    const projected = (plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      secrets: { name: string; connection?: { host: string; port: number } }[];
    }).secrets.filter(({ connection }) => connection);
    const readsBinding = bindings.databases[0]?.workloads.find(({ workload }) => workload === 'runtime:reactive:public-reads');
    const writerBinding = bindings.databases[0]?.workloads.find(({ workload }) => workload === 'runtime:reactive:writer');
    expect(readsBinding?.databaseEndpoint).toBe('read-service');
    expect(projected.find(({ name }) => name === readsBinding?.connectionSecret.name)?.connection?.host)
      .toBe('platform-r.platform-postgres.svc.cluster.local');
    expect(projected.find(({ name }) => name === writerBinding?.connectionSecret.name)?.connection?.host)
      .toBe('platform-pooler-rw.platform-postgres.svc.cluster.local');
    expect(projected.find(({ name }) => name === 'guestbook-db-main')?.connection?.host)
      .toBe('platform-rw.platform-postgres.svc.cluster.local');

    // Direct-read role keeps its own ceiling (16), while rw role keeps poolerCap (74).
    const roles = (plan.resources.find(({ id }) => id === 'product.database-roles')?.configuration.spec as {
      databases: { roles: { role: string; connectionLimit?: number }[] }[];
    }).databases[0]?.roles ?? [];
    expect(roles.find(({ role }) => role === readsBinding?.role)?.connectionLimit).toBe(16);
    expect(roles.find(({ role }) => role === writerBinding?.role)?.connectionLimit).toBe(74);

    // Joint budget: 74 (rw pooler) + 16 (direct-r) = 90 passes, 89 fails closed!
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, { ...readServiceSpec, quota: { databaseConnections: 89 } }))
      .toThrow(/can hold 90 database connections, over quota\.databaseConnections 89/u);

    // Requesting read-pooler when platform publishes none (e.g. < 3 instances) fails closed.
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 16, 'read-pooler')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_POOLER_UNAVAILABLE/u);

    // Write-capable workload (including framework table write or positioner execute grant) cannot opt into read endpoints.
    const writeOnRead: ApplicationEksProductWorkloadDatabaseAccess = {
      ...access('writer', 10),
      databaseEndpoint: 'read-service',
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [writeOnRead] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_WRITE_FORBIDDEN/u);
    const frameworkWriteOnRead: ApplicationEksProductWorkloadDatabaseAccess = {
      ...readOnlyAccess('public-reads', 10, 'read-service'),
      tables: [{ schema: 'public', table: 'archimancy_authority_records', access: 'write' }],
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [frameworkWriteOnRead] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_WRITE_FORBIDDEN/u);
    const positionerOnRead: ApplicationEksProductWorkloadDatabaseAccess = {
      ...readOnlyAccess('public-reads', 10, 'read-service'),
      functions: ['archimancy_position_model_changes'],
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [positionerOnRead] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_WRITE_FORBIDDEN/u);

    // Search query gateway with SELECT-only archimancy_search_* grants compiles cleanly on read-service;
    // search writer holding write grants on archimancy_search_* is rejected.
    const readOnlySearchGateway: ApplicationEksProductWorkloadDatabaseAccess = {
      ...readOnlyAccess('search-reads', 10, 'read-service'),
      tables: [
        { schema: 'public', table: 'items', access: 'read' },
        { schema: 'public', table: 'archimancy_search_indexes', access: 'read' },
        { schema: 'public', table: 'archimancy_search_generations', access: 'read' },
        { schema: 'public', table: 'archimancy_search_documents', access: 'read' },
        { schema: 'public', table: 'archimancy_search_applied_changes', access: 'read' },
      ],
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlySearchGateway] }],
      secrets: [],
    }))).not.toThrow();

    const searchWriterOnRead: ApplicationEksProductWorkloadDatabaseAccess = {
      ...readOnlySearchGateway,
      tables: readOnlySearchGateway.tables.map((table) =>
        table.table.startsWith('archimancy_search_') ? { ...table, access: 'write' as const } : table),
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [searchWriterOnRead] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_WRITE_FORBIDDEN/u);

    // Three-node outputs with readPooler route read-pooler workloads to platform-pooler-ro.
    const threeNodeOutputs = readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: {
        ...neutralPlatformOutputs().services,
        postgres: {
          ...neutralPlatformOutputs().services.postgres,
          readService: 'platform-r',
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          pooler: { service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 50 },
          readPooler: { service: 'platform-pooler-ro', port: 5432, connectionsPerDatabase: 20 },
        },
      },
    }));
    const roResult = compileApplicationEksProductPlan(threeNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [access('writer', 30), readOnlyAccess('public-reads', 16, 'read-pooler')] }],
      secrets: [],
      quota: { databaseConnections: 70 },
    }));
    const roSecrets = (roResult.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      secrets: { name: string; connection?: { host: string; port: number } }[];
    }).secrets.filter(({ connection }) => connection);
    const roReadsBinding = roResult.bindings.databases[0]?.workloads.find(({ workload }) => workload === 'runtime:reactive:public-reads');
    expect(roSecrets.find(({ name }) => name === roReadsBinding?.connectionSecret.name)?.connection?.host)
      .toBe('platform-pooler-ro.platform-postgres.svc.cluster.local');
  });

  test('routes readEndpointMode for direct read-service connections with safe fallback and strict guards', () => {
    const readOnlyAccess = (
      workload: string,
      connections: number,
      readEndpointMode?: 'r' | 'ro' | 'prefer-ro',
      databaseEndpoint: 'read-service' | 'read-pooler' = 'read-service',
    ): ApplicationEksProductWorkloadDatabaseAccess => ({
      workloadIdentity: `runtime:reactive:${workload}`,
      implementationId: 'db',
      functions: [],
      deferredStores: [],
      tables: [
        { schema: 'public', table: 'items', access: 'read' },
        { schema: 'public', table: 'archimancy_authority_records', access: 'read' },
      ],
      connections,
      databaseEndpoint,
      ...(readEndpointMode === undefined ? {} : { readEndpointMode }),
    });

    // Platform outputs publish readOnlyService and instances alongside readService.
    const twoNodePlan = platform({ instances: 2 });
    const twoNodeOutputsDoc = twoNodePlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { postgres: { readOnlyService?: string; instances?: number } };
    };
    expect(twoNodeOutputsDoc.services.postgres.readOnlyService).toBe('platform-ro');
    expect(twoNodeOutputsDoc.services.postgres.instances).toBe(2);

    const threeNodePlan = platform({ instances: 3 });
    const threeNodeOutputsDoc = threeNodePlan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document as {
      services: { postgres: { readOnlyService?: string; instances?: number } };
    };
    expect(threeNodeOutputsDoc.services.postgres.readOnlyService).toBe('platform-ro');
    expect(threeNodeOutputsDoc.services.postgres.instances).toBe(3);

    // Contract rejects invalid readOnlyService and non-positive instances.
    const basePostgres = neutralPlatformOutputs().services.postgres;
    expect(() => readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: { ...neutralPlatformOutputs().services, postgres: { ...basePostgres, readOnlyService: 'Bad_Name' } },
    }))).toThrow(/services\.postgres\.readOnlyService must be a DNS label/u);
    expect(() => readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: { ...neutralPlatformOutputs().services, postgres: { ...basePostgres, instances: 0 } },
    }))).toThrow(/services\.postgres\.instances must be a positive integer/u);

    const makeOutputs = (extra: Record<string, unknown>) => readApplicationAwsPlatformOutputs(JSON.stringify({
      ...neutralPlatformOutputs(),
      services: {
        ...neutralPlatformOutputs().services,
        postgres: {
          ...basePostgres,
          readService: 'platform-r',
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          pooler: { service: 'platform-pooler-rw', port: 5432, connectionsPerDatabase: 50 },
          ...extra,
        },
      },
    }));

    const projectedConnection = (result: ReturnType<typeof compileApplicationEksProductPlan>, workloadId: string) => {
      const binding = result.bindings.databases[0]?.workloads.find(({ workload }) => workload === workloadId);
      const secrets = (result.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
        secrets: { name: string; connection?: { host: string; fallbackHost?: string; port: number } }[];
      }).secrets;
      return { binding, connection: secrets.find(({ name }) => name === binding?.connectionSecret.name)?.connection };
    };

    const twoNodeOutputs = makeOutputs({ readOnlyService: 'platform-ro', instances: 2 });
    const legacyOutputs = makeOutputs({});
    const threeNodeOutputs = makeOutputs({
      readOnlyService: 'platform-ro',
      instances: 3,
      readPooler: { service: 'platform-pooler-ro', port: 5432, connectionsPerDatabase: 20 },
    });

    // Omitted and 'r' remain strictly single-host platform-r (no fallbackHost).
    const defaultResult = compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('default-reads', 8), readOnlyAccess('explicit-r', 8, 'r')] }],
      secrets: [],
      quota: { databaseConnections: 50 },
    }));
    expect(projectedConnection(defaultResult, 'runtime:reactive:default-reads').connection).toMatchObject({
      host: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
    });
    expect(projectedConnection(defaultResult, 'runtime:reactive:default-reads').connection?.fallbackHost).toBeUndefined();
    expect(projectedConnection(defaultResult, 'runtime:reactive:default-reads').binding?.readEndpointMode).toBeUndefined();
    expect(projectedConnection(defaultResult, 'runtime:reactive:explicit-r').connection).toMatchObject({
      host: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
    });
    expect(projectedConnection(defaultResult, 'runtime:reactive:explicit-r').connection?.fallbackHost).toBeUndefined();
    expect(projectedConnection(defaultResult, 'runtime:reactive:explicit-r').binding?.readEndpointMode).toBe('r');

    // 'prefer-ro' emits -ro primary with -r fallback on 2-instance clusters and preserves readEndpointMode in bindings.
    const preferRoResult = compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 12, 'prefer-ro')] }],
      secrets: [],
      quota: { databaseConnections: 50 },
    }));
    const preferRo = projectedConnection(preferRoResult, 'runtime:reactive:public-reads');
    expect(preferRo.binding?.readEndpointMode).toBe('prefer-ro');
    expect(preferRo.connection).toMatchObject({
      host: 'platform-ro.platform-postgres.svc.cluster.local',
      fallbackHost: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
    });

    // 'prefer-ro' gracefully falls back to platform-r when older platform outputs omit readOnlyService.
    const legacyPreferRo = compileApplicationEksProductPlan(legacyOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 12, 'prefer-ro')] }],
      secrets: [],
      quota: { databaseConnections: 50 },
    }));
    const legacyConn = projectedConnection(legacyPreferRo, 'runtime:reactive:public-reads');
    expect(legacyConn.connection).toMatchObject({
      host: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
    });
    expect(legacyConn.connection?.fallbackHost).toBeUndefined();

    // Strict 'ro' fails closed when readOnlyService is absent, instances is unpublished, or instances < 3, and succeeds on instances >= 3.
    expect(() => compileApplicationEksProductPlan(legacyOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'ro')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ONLY_SERVICE_UNAVAILABLE/u);
    const missingInstancesOutputs = makeOutputs({ readOnlyService: 'platform-ro' });
    expect(() => compileApplicationEksProductPlan(missingInstancesOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'ro')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ONLY_REQUIRES_THREE_INSTANCES/u);
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'ro')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ONLY_REQUIRES_THREE_INSTANCES/u);

    const strictRoResult = compileApplicationEksProductPlan(threeNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'ro')] }],
      secrets: [],
      quota: { databaseConnections: 50 },
    }));
    const strictRo = projectedConnection(strictRoResult, 'runtime:reactive:public-reads');
    expect(strictRo.binding?.readEndpointMode).toBe('ro');
    expect(strictRo.connection).toMatchObject({
      host: 'platform-ro.platform-postgres.svc.cluster.local',
      port: 5432,
    });
    expect(strictRo.connection?.fallbackHost).toBeUndefined();

    // Invalid value, wrong databaseEndpoint, and conflicting readEndpointMode values fail closed.
    const invalidMode = {
      ...readOnlyAccess('public-reads', 8),
      readEndpointMode: 'standby-only',
    } as unknown as ApplicationEksProductWorkloadDatabaseAccess;
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [invalidMode] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_MODE_INVALID/u);
    expect(() => compileApplicationEksProductPlan(threeNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'prefer-ro', 'read-pooler')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_MODE_INVALID/u);
    const rwWithMode: ApplicationEksProductWorkloadDatabaseAccess = {
      ...access('writer', 8),
      readEndpointMode: 'prefer-ro',
    };
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [rwWithMode] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_READ_ENDPOINT_MODE_INVALID/u);
    expect(() => compileApplicationEksProductPlan(twoNodeOutputs, neutralProductSpec({
      databases: [{ id: 'main', workloads: [readOnlyAccess('public-reads', 8, 'r'), readOnlyAccess('public-reads', 8, 'prefer-ro')] }],
      secrets: [],
    }))).toThrow(/PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS/u);
  });
});
