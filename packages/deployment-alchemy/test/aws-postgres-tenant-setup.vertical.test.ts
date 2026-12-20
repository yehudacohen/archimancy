import { describe, expect, it } from 'vitest';
import { applicationAwsPlatformInstallationDatabaseScript } from '../src/aws-postgres-tenant-setup.js';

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
});
