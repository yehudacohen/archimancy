// typecast-file-boundary: neutral authority fixtures construct records the repositories store as given.
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationGrantRecord, ApplicationOperationCatalog, ApplicationOperationDescriptor, ApplicationPermissionRecord } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityRepository,
  ApplicationAuthorityService,
  InMemoryApplicationAuthorityRepository,
  PostgresApplicationAuthorityRepository,
  prepareApplicationAuthorityPostgres,
} from '../src/index.js';
import type { ApplicationAuthorityPostgresSql } from '../src/postgres.js';

const operation = (name: string): ApplicationOperationDescriptor => ({
  apiVersion: 'archimancy.operation/v1alpha1',
  id: `archimancy://models/Entry/operations/${name}`,
  version: '1',
  name,
  kind: 'model.operation',
  input: { digest: 'sha256:input', schema: { type: 'object' } },
  output: { digest: 'sha256:output', schema: { type: 'object' } },
  errors: {},
  authority: { classification: 'runtime-grantable', grantable: true, delegable: true, checks: ['enqueue', 'execution', 'pre-commit'],
    defaultScope: { kind: 'all' }, audiences: ['neutral-api'], transports: ['direct'] },
  transports: [],
  placement: { nodeId: `command-handler.${name}`, runtime: 'command-processor' },
});
const first: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral', revision: 'catalog-1', digest: 'sha256:catalog-1',
  state: 'active', operations: [operation('publish')],
};
// The next deploy adds an operation; the one the records name is unchanged.
const second: ApplicationOperationCatalog = {
  ...first, revision: 'catalog-2', digest: 'sha256:catalog-2', state: 'staged', predecessor: first.revision,
  operations: [operation('publish'), operation('archive')],
};
const permission: ApplicationPermissionRecord = {
  apiVersion: 'archimancy.permission/v1alpha1', id: 'permission:publish', name: 'publish', origin: 'runtime',
  catalogRevision: first.revision, operationIds: [operation('publish').id], scope: { kind: 'all' }, grantable: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const grant = (id: string): ApplicationGrantRecord => ({
  apiVersion: 'archimancy.grant/v1alpha1', id, origin: 'application',
  identity: { id: `identity:${id}`, kind: 'service', issuer: 'neutral', subject: id },
  permissionId: permission.id, operationIds: [operation('publish').id], scope: { kind: 'all' },
  audiences: ['neutral-api'], transports: ['direct'],
  issuedBy: { id: 'identity:neutral:application', kind: 'service', issuer: 'archimancy://neutral', subject: 'application-authority' },
  catalogRevision: first.revision, authorityRevision: '1', createdAt: '2026-12-01T00:00:00.000Z',
});

async function postgresRepositories() {
  const database = new PGlite();
  const sql: ApplicationAuthorityPostgresSql = {
    unsafe: async (query, parameters) => (await database.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows,
    begin: work => database.transaction(connection => work({
      unsafe: async (query, parameters) => (await connection.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows,
    })),
  };
  await prepareApplicationAuthorityPostgres(sql);
  return { repository: new PostgresApplicationAuthorityRepository(sql, 'neutral'), reader: new PostgresApplicationAuthorityRepository(sql, 'neutral'),
    close: () => database.close() };
}

describe.each([
  ['in memory', async () => { const repository = new InMemoryApplicationAuthorityRepository(); return { repository, reader: repository, close: async () => {} }; }],
  ['PostgreSQL', postgresRepositories],
] as const)('authority revision (%s)', (_name, open: () => Promise<{ repository: ApplicationAuthorityRepository; reader: ApplicationAuthorityRepository; close: () => Promise<void> }>) => {
  it('stays put when a catalog migration only restamps records, and advances once for a transaction that changes several', async () => {
    const { repository, reader, close } = await open();
    try {
      await repository.transaction(async () => {
        await repository.putPermission(permission);
        await repository.putGrant(grant('grant:a'));
        await repository.putGrant(grant('grant:b'));
      });
      const before = (await reader.snapshot()).revision;
      // One transaction that wrote three records advanced the revision once.
      expect(before).toBe('1');

      // A deploy that adds an operation migrates the permission and grants to the new catalog. Their authority is
      // unchanged, so the revision stays; reads still see them under the new catalog.
      const migrated = await new ApplicationAuthorityService(repository).migrateCatalogAuthority(first, second, before, []);
      expect(migrated.permissions.map(record => record.catalogRevision)).toEqual([second.revision]);
      expect((await reader.snapshot()).revision).toBe(before);
      expect((await reader.snapshot()).grants.map(record => record.catalogRevision)).toEqual([second.revision, second.revision]);
      // Writing the same records again changes nothing either.
      const current = await reader.snapshot();
      await repository.transaction(async () => { for (const record of current.grants) await repository.putGrant(record); });
      expect((await reader.snapshot()).revision).toBe(before);

      // Changing two grants in one transaction advances it exactly once.
      await repository.transaction(async () => {
        for (const record of current.grants) await repository.putGrant({ ...record, revokedAt: '2026-12-02T00:00:00.000Z' });
      });
      expect((await reader.snapshot()).revision).toBe(String(Number(before) + 1));
      expect((await reader.snapshot()).grants.every(record => record.revokedAt !== undefined)).toBe(true);
    } finally {
      await close();
    }
  });
});
