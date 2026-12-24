import { describe, expect, it } from 'vitest';
import {
  applicationAwsPlatformInstallationDatabaseScript,
  applicationAwsPostgresTenantDatabaseScript,
  applicationAwsPostgresTenantDatabasesComposition,
} from '../src/aws-postgres-tenant-setup.js';

describe('applicationAwsPlatformInstallationDatabaseScript', () => {
  it('creates the installation role and database with connection limit and foreign-owner guard', () => {
    const script = applicationAwsPlatformInstallationDatabaseScript({
      role: 'archimancy_i_ba12365b4e01604d51214071',
      database: 'demo_staging_kratos',
      passwordFile: '/work/password',
      connectionLimit: 12,
    });
    expect(script).toContain("CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS");
    expect(script).toContain("ALTER ROLE %I CONNECTION LIMIT %s");
    expect(script).toContain("CREATE DATABASE %I OWNER %I");
    expect(script).toContain("POSTGRES_INSTALLATION_DATABASE_FOREIGN_OWNER");
    expect(script).toContain("REVOKE ALL ON DATABASE %I FROM PUBLIC");
    expect(script).not.toContain('REASSIGN OWNED BY');
  });

  it('rejects invalid identifiers and password paths', () => {
    expect(() => applicationAwsPlatformInstallationDatabaseScript({
      role: 'workflow_engine',
      database: 'postgres',
      passwordFile: '/work/password',
    })).toThrow('POSTGRES_INSTALLATION_DATABASE_INVALID');
    expect(() => applicationAwsPlatformInstallationDatabaseScript({
      role: 'workflow_engine',
      database: 'workflow_engine',
      passwordFile: 'relative/password',
    })).toThrow('POSTGRES_INSTALLATION_DATABASE_INVALID');
  });

  it('appends ALTER DATABASE CONNECTION LIMIT for pooled product databases when configured', async () => {
    const unlimited = applicationAwsPostgresTenantDatabaseScript({
      application: 'alpha',
      environment: 'staging',
      database: 'alpha_staging_main',
    });
    expect(unlimited).not.toContain('ALTER DATABASE %I CONNECTION LIMIT');

    const limited = applicationAwsPostgresTenantDatabaseScript({
      application: 'alpha',
      environment: 'staging',
      database: 'alpha_staging_rights',
      connectionLimit: 15,
    });
    expect(limited).toContain("SELECT format('ALTER DATABASE %I CONNECTION LIMIT %s', 'alpha_staging_rights', 15) \\gexec");

    expect(() => applicationAwsPostgresTenantDatabaseScript({
      application: 'alpha',
      environment: 'staging',
      database: 'alpha_staging_rights',
      connectionLimit: 0,
    })).toThrow('POSTGRES_TENANT_DATABASE_INVALID');
    expect(() => applicationAwsPostgresTenantDatabaseScript({
      application: 'alpha',
      environment: 'staging',
      database: 'postgres',
      connectionLimit: 15,
    })).toThrow('POSTGRES_TENANT_DATABASE_INVALID');

    const rendered = await applicationAwsPostgresTenantDatabasesComposition.render({
      resourceId: 'incluster.postgres-tenants',
      spec: {
        namespace: 'platform-postgres',
        serviceAccount: 'tenant-setup',
        superuserSecret: 'platform-superuser',
        host: 'platform-rw.platform-postgres.svc.cluster.local',
        port: 5432,
        region: 'us-east-1',
        images: { postgres: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCli: 'public.ecr.aws/aws-cli/aws-cli:2.41.1' },
        tolerations: [],
        nodeSelector: {},
        databases: [
          {
            product: 'alpha',
            environment: 'staging',
            id: 'rights',
            application: 'alpha',
            database: 'alpha_staging_rights',
            connectionLimit: 15,
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const configMap = rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'ConfigMap');
    expect(configMap).toBeDefined();
    if (!configMap || typeof configMap !== 'object') throw new Error('Expected ConfigMap.');
    const configMapData = configMap && typeof configMap === 'object' ? Reflect.get(configMap, 'data') : undefined;
    expect(configMapData && typeof configMapData === 'object').toBe(true);
    if (!configMapData || typeof configMapData !== 'object') throw new Error('Expected ConfigMap data.');
    const sql = String(Reflect.get(configMapData, 'setup.sql'));
    expect(sql).toContain("SELECT format('ALTER DATABASE %I CONNECTION LIMIT %s', 'alpha_staging_rights', 15) \\gexec");
  });
});
