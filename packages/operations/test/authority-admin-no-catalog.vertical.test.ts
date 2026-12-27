// typecast-file-boundary: PGlite returns untyped rows matching the fixed authority bookkeeping queries.
import type {
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  createApplicationOperationAuthorityRuntime,
  createApplicationOperatorAuthorityAdmin,
  listAuthorityApplications,
} from '../src/index.js';

function createSpySql(engine: PGlite): {
  readonly sql: ApplicationAuthorityPostgresSql;
  readonly statements: string[];
} {
  const statements: string[] = [];
  const wrap = (runner: Pick<PGlite, 'query'>) => async (query: string, parameters: readonly unknown[] = []) => {
    statements.push(query);
    return (await runner.query<Record<string, unknown>>(query, [...parameters])).rows;
  };
  const sql: ApplicationAuthorityPostgresSql = {
    unsafe: wrap(engine),
    begin: async (callback) =>
      engine.transaction(async (tx) =>
        callback({
          unsafe: wrap(tx),
        })),
  };
  return { sql, statements };
}

function catalogMutations(statements: readonly string[]): readonly string[] {
  return statements.filter(
    (statement) =>
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+archimancy_operation_catalogs\b/iu.test(statement),
  );
}

const application = 'guestbook';
const issuer: ApplicationIdentityReference = {
  id: `identity:${application}:application`,
  kind: 'service',
  issuer: `archimancy://${application}`,
  subject: 'application-authority',
};
const operatorDigestIdentity: ApplicationIdentityReference = {
  id: 'identity:cli-digest-placeholder',
  kind: 'human',
  issuer: 'https://identity.example.test',
  subject: '2600b694-0000-4000-8000-000000000001',
};
const operatorOryIdentity: ApplicationIdentityReference = {
  id: 'identity:ory:2600b694-0000-4000-8000-000000000001',
  kind: 'human',
  issuer: 'https://identity.example.test',
  subject: '2600b694-0000-4000-8000-000000000001',
};
const roleId = 'role:guestbook:application-operator';
const permissionId = 'permission:guestbook:ops-read';
const operationId = 'archimancy://operations/status';

const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1',
  application,
  revision: 'rev-live-1',
  digest: 'sha256:live-catalog-digest',
  state: 'proposed',
  operations: [
    {
      apiVersion: 'archimancy.operation/v1alpha1',
      id: operationId,
      version: '1',
      name: 'status',
      kind: 'query',
      input: { digest: 'sha256:in', schema: { type: 'object' } },
      output: { digest: 'sha256:out', schema: { type: 'object' } },
      errors: {},
      authority: {
        classification: 'runtime-grantable',
        grantable: true,
        delegable: false,
        checks: ['execution'],
        defaultScope: { kind: 'all' },
        audiences: ['guestbook-api'],
        transports: ['direct'],
      },
      transports: [],
      placement: { nodeId: 'query.status', runtime: 'server' },
    },
  ],
};

const manifest: ApplicationStaticAuthorityManifest = {
  apiVersion: 'archimancy.authorityManifest/v1alpha1',
  application,
  revision: 'auth-rev-1',
  identities: [issuer],
  permissions: [
    {
      id: permissionId,
      name: 'ops:read',
      operationIds: [operationId],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['guestbook-api'],
      grantable: false,
    },
  ],
  roles: [
    {
      id: roleId,
      name: 'application-operator',
      permissionIds: [permissionId],
    },
  ],
  roleBootstraps: [],
  grants: [],
  outcomes: [],
};

describe('catalog-non-mutating operator authority admin', () => {
  let engine: PGlite;

  beforeEach(async () => {
    engine = new PGlite();
    const { sql } = createSpySql(engine);
    const runtime = createApplicationOperationAuthorityRuntime({
      sql,
      application,
      catalog,
      authorityManifest: manifest,
      catalogActivation: 'activate',
    });
    await runtime.prepare();
  });

  afterEach(async () => {
    await engine.close();
  });

  it('never writes to archimancy_operation_catalogs across bootstrap, revoke, and break-glass and matches Ory ids canonically', async () => {
    const { sql, statements } = createSpySql(engine);
    expect(await listAuthorityApplications(sql)).toEqual([application]);

    const admin = createApplicationOperatorAuthorityAdmin({
      sql,
      application,
      schemaMode: 'verify',
    });
    const context = await admin.loadOperatorContext();
    expect(context).toEqual({ roleId, issuer });

    const beforeCatalogs = (
      await engine.query<{ revision: string; state: string }>(
        "SELECT revision, document->>'state' AS state FROM archimancy_operation_catalogs ORDER BY revision",
      )
    ).rows;
    expect(beforeCatalogs).toEqual([{ revision: 'rev-live-1', state: 'active' }]);

    // Bootstrap with CLI-derived digest id.
    const granted = await admin.bootstrapRole({
      id: `operator-bootstrap:${operatorDigestIdentity.issuer}:${operatorDigestIdentity.subject}`,
      roleId,
      identity: operatorDigestIdentity,
      issuedBy: issuer,
      reason: 'initial bootstrap',
    });
    expect(granted.length).toBe(1);

    // Revoking with Ory adapter id format (`identity:ory:<subject>`) matches the same (kind, issuer, subject).
    const revoked = await admin.revokeRoleForIdentity(roleId, operatorOryIdentity, 'rotate operator');
    expect(revoked.length).toBe(1);
    expect(revoked[0]?.revokedAt).toBeTruthy();

    // Break-glass with Ory id succeeds without touching archimancy_operation_catalogs.
    const emergency = await admin.assignBreakGlassRole({
      id: 'incident-123',
      roleId,
      identity: operatorOryIdentity,
      issuedBy: issuer,
      reason: 'emergency mitigation',
      acknowledgement: 'ack-incident-123',
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    expect(emergency.length).toBe(1);

    expect(catalogMutations(statements)).toEqual([]);
    const afterCatalogs = (
      await engine.query<{ revision: string; state: string }>(
        "SELECT revision, document->>'state' AS state FROM archimancy_operation_catalogs ORDER BY revision",
      )
    ).rows;
    expect(afterCatalogs).toEqual(beforeCatalogs);
  });
});
