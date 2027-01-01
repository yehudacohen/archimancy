import type {
  ApplicationGrantRecord,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationPermissionRecord,
  ApplicationPrincipal,
  ApplicationRoleRecord,
} from '@archimancy/core';
import { describe, expect, test } from 'vitest';
import { ApplicationAuthorityService } from '../src/authority.js';
import { type ApplicationAuthorityPostgresSql, PostgresApplicationAuthorityRepository } from '../src/postgres.js';
import { ApplicationOperationAuthorityRuntime } from '../src/runtime.js';

/** Read-only-enforcing PostgreSQL executor modeled after a hot standby: throws SQLSTATE 25006 on any write or lock. */
function createReadOnlyPostgresExecutor(options: {
  readonly includeRevisionRow: boolean;
  readonly records: readonly {
    readonly kind: string;
    readonly id: string;
    readonly document: Readonly<Record<string, unknown>>;
    readonly change_position: string;
  }[];
  readonly catalog: ApplicationOperationCatalog;
}) {
  const executed: string[] = [];
  const checkReadOnly = (query: string) => {
    executed.push(query);
    if (/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|FOR UPDATE|pg_advisory_xact_lock)\b/iu.test(query)) {
      throw Object.assign(new Error(`cannot execute write/lock in a read-only transaction: ${query.slice(0, 80)}`), { code: '25006' });
    }
  };
  const run = async (query: string): Promise<readonly Record<string, unknown>[]> => {
    checkReadOnly(query);
    if (query.includes('SET TRANSACTION READ ONLY')) return [];
    if (query.includes('archimancy_authority_revisions') && query.includes('archimancy_authority_records')) {
      const revision = options.includeRevisionRow ? { revision: '7', position: '10', unwritten: true } : { revision: null, position: null, unwritten: null };
      return options.records.length > 0
        ? options.records.map((record) => ({ ...revision, ...record }))
        : [revision];
    }
    if (query.includes('archimancy_authority_revisions')) {
      return options.includeRevisionRow ? [{ revision: '7', position: '10', unwritten: true }] : [];
    }
    if (query.includes('archimancy_authority_records')) {
      return options.records;
    }
    if (query.includes('archimancy_operation_catalogs')) {
      return [{ revision: options.catalog.revision, state: 'active', document: options.catalog }];
    }
    return [];
  };
  const sql: ApplicationAuthorityPostgresSql = {
    unsafe: (query) => run(query),
    begin: async (callback) => callback({
      unsafe: (query) => run(query),
      json: (value) => value,
    }),
    json: (value) => value,
  };
  return { sql, executed };
}

function makeOperation(
  id: `archimancy://${string}`,
  name: string,
  classification: 'public' | 'application-policy' | 'assigned',
): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id,
    version: 'v1',
    name,
    kind: 'query',
    input: { digest: 'sha256:input', schema: {} },
    output: { digest: 'sha256:output', schema: {} },
    errors: {},
    transports: [{ transport: 'http', id: name }],
    authority: {
      classification,
      grantable: classification === 'assigned',
      delegable: false,
      checks: ['admission'],
      defaultScope: { kind: 'all' },
      audiences: ['gateway.public-reads'],
      transports: ['http'],
    },
    placement: { nodeId: `query.${name}`, runtime: 'server' },
  };
}

const publicOperation = makeOperation('archimancy://ro-standby-app/catalog/public-read', 'public-read', 'public');
const policyOperation = makeOperation('archimancy://ro-standby-app/catalog/policy-read', 'policy-read', 'application-policy');
const roleOperation = makeOperation('archimancy://ro-standby-app/catalog/role-read', 'role-read', 'assigned');

const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1',
  application: 'ro-standby-app',
  revision: 'rev-1',
  digest: 'sha256:catalog',
  state: 'active',
  operations: [publicOperation, policyOperation, roleOperation],
};

const identity = { id: 'identity:user-1', kind: 'human' as const, issuer: 'https://issuer.test', subject: 'user-1' };
const issuer = { id: 'identity:authority', kind: 'service' as const, issuer: 'https://issuer.test', subject: 'authority' };

const basePrincipal: ApplicationPrincipal = {
  id: 'user-1',
  kind: 'human',
  identity,
  authenticationMethod: 'oidc',
  audience: ['gateway.public-reads'],
  catalogRevision: catalog.revision,
  authorityRevision: '7',
  trustedContextDigest: 'sha256:ctx',
  admittedAt: '2026-07-01T00:00:00.000Z',
  expiresAt: '2099-07-01T00:00:00.000Z',
};

describe('read-only authority runtime on PostgreSQL standbys', () => {
  test('authorizes public, application-policy, and role-permission queries with normal semantics and zero writes', async () => {
    const permission: ApplicationPermissionRecord = {
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm-role-read',
      name: 'perm-role-read',
      origin: 'application',
      operationIds: [roleOperation.id],
      scope: { kind: 'all' },
      grantable: true,
      catalogRevision: catalog.revision,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const role: ApplicationRoleRecord = {
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role-reader',
      name: 'reader',
      origin: 'application',
      permissionIds: [permission.id],
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const grant: ApplicationGrantRecord = {
      apiVersion: 'archimancy.grant/v1alpha1',
      id: 'grant-reader',
      origin: 'application',
      identity,
      permissionId: permission.id,
      operationIds: [roleOperation.id],
      scope: { kind: 'all' },
      catalogRevision: catalog.revision,
      authorityRevision: '7',
      issuedBy: issuer,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const { sql, executed } = createReadOnlyPostgresExecutor({
      includeRevisionRow: true,
      catalog,
      records: [
        { kind: 'permission', id: permission.id, document: { ...permission }, change_position: '1' },
        { kind: 'role', id: role.id, document: { ...role }, change_position: '2' },
        { kind: 'grant', id: grant.id, document: { ...grant }, change_position: '3' },
      ],
    });
    const runtime = new ApplicationOperationAuthorityRuntime({
      sql,
      application: 'ro-standby-app',
      catalog,
      schemaMode: 'verify',
      readOnly: true,
    });
    const baseRequest = {
      principal: basePrincipal,
      target: { kind: 'all' as const },
      audience: 'gateway.public-reads',
      transport: 'http' as const,
      inputDigest: 'sha256:input',
      trustedContextDigest: basePrincipal.trustedContextDigest,
      applicationPolicyAllowed: true,
    };

    const publicResult = await runtime.authorize({ ...baseRequest, operationId: publicOperation.id });
    expect(publicResult.allowed).toBe(true);
    if (publicResult.allowed) expect(publicResult.receipt.authorizationUse).toBeUndefined();

    const policyResult = await runtime.authorize({ ...baseRequest, operationId: policyOperation.id });
    expect(policyResult.allowed).toBe(true);
    if (policyResult.allowed) expect(policyResult.receipt.authorizationUse).toBeUndefined();

    const roleResult = await runtime.authorize({ ...baseRequest, operationId: roleOperation.id });
    expect(roleResult.allowed).toBe(true);
    if (roleResult.allowed) {
      expect(roleResult.receipt.authorizationUse).toBeUndefined();
      expect(roleResult.receipt.matchedPermissionIds).toContain(permission.id);
    }

    // Unauthorized caller is denied cleanly with AUTHORIZATION_NO_GRANT and zero audit writes.
    const otherIdentity = { id: 'identity:user-2', kind: 'human' as const, issuer: 'https://issuer.test', subject: 'user-2' };
    const denied = await runtime.authorize({
      ...baseRequest,
      principal: { ...basePrincipal, id: 'user-2', identity: otherIdentity },
      operationId: roleOperation.id,
    });
    expect(denied).toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
    expect(executed.some((query) => query.includes('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'))).toBe(true);
    expect(executed.some((query) => /\b(?:INSERT|UPDATE|DELETE|FOR UPDATE|pg_advisory_xact_lock)\b/iu.test(query))).toBe(false);
  });

  test('handles missing archimancy_authority_revisions row without inserting and fails closed on mutations', async () => {
    const { sql, executed } = createReadOnlyPostgresExecutor({
      includeRevisionRow: false,
      catalog,
      records: [],
    });
    const repo = new PostgresApplicationAuthorityRepository(sql, 'ro-standby-app', undefined, undefined, { readOnly: true });
    const service = new ApplicationAuthorityService(repo, { readOnly: true });
    const result = await service.authorize({
      application: 'ro-standby-app',
      catalog,
      operation: publicOperation,
      principal: { ...basePrincipal, authorityRevision: '0' },
      target: { kind: 'all' },
      audience: 'gateway.public-reads',
      transport: 'http',
      inputDigest: 'sha256:input',
      trustedContextDigest: basePrincipal.trustedContextDigest,
    });
    expect(result.allowed).toBe(true);
    expect(executed.some((query) => /\bINSERT\b/iu.test(query))).toBe(false);

    // Explicit catalogActivation: 'activate' with readOnly: true fails closed immediately.
    expect(() => new ApplicationOperationAuthorityRuntime({
      sql,
      application: 'ro-standby-app',
      catalog,
      schemaMode: 'verify',
      catalogActivation: 'activate',
      readOnly: true,
    })).toThrow(/AUTHORITY_READ_ONLY_CATALOG_ACTIVATION_FORBIDDEN/u);

    // Mutating repository operations fail closed on readOnly: true.
    await expect(repo.transaction(async () => undefined)).rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
    await expect(repo.appendAudit({
      apiVersion: 'archimancy.audit/v1alpha1',
      id: 'audit-1',
      kind: 'authorization.allowed',
      authorityRevision: '0',
      occurredAt: '2026-07-01T00:00:00.000Z',
      details: {},
    })).rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
  });

  test('admits signed-in principals, reads granted roles, revalidates receipts, and skips observations with zero writes on readOnly: true', async () => {
    const permission: ApplicationPermissionRecord = {
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm-role-read',
      name: 'perm-role-read',
      origin: 'application',
      operationIds: [roleOperation.id],
      scope: { kind: 'all' },
      grantable: true,
      catalogRevision: catalog.revision,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const role: ApplicationRoleRecord = {
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role-reader',
      name: 'reader',
      origin: 'application',
      permissionIds: [permission.id],
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const bootstrapPermission: ApplicationPermissionRecord = {
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm-operator',
      name: 'perm-operator',
      origin: 'application',
      operationIds: [roleOperation.id],
      scope: { kind: 'all' },
      grantable: true,
      catalogRevision: catalog.revision,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const bootstrapRole: ApplicationRoleRecord = {
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role-operator',
      name: 'operator',
      origin: 'application',
      permissionIds: [bootstrapPermission.id],
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const grant: ApplicationGrantRecord = {
      apiVersion: 'archimancy.grant/v1alpha1',
      id: 'grant-reader',
      origin: 'application',
      identity,
      permissionId: permission.id,
      operationIds: [roleOperation.id],
      scope: { kind: 'all' },
      catalogRevision: catalog.revision,
      authorityRevision: '7',
      issuedBy: issuer,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    const roleBootstrap = {
      id: 'bootstrap-operator',
      roleId: bootstrapRole.id,
      identity,
      issuedBy: issuer,
      reason: 'initial operator bootstrap',
    };
    const { sql, executed } = createReadOnlyPostgresExecutor({
      includeRevisionRow: true,
      catalog,
      records: [
        { kind: 'permission', id: permission.id, document: { ...permission }, change_position: '1' },
        { kind: 'permission', id: bootstrapPermission.id, document: { ...bootstrapPermission }, change_position: '2' },
        { kind: 'role', id: role.id, document: { ...role }, change_position: '3' },
        { kind: 'role', id: bootstrapRole.id, document: { ...bootstrapRole }, change_position: '4' },
        { kind: 'grant', id: grant.id, document: { ...grant }, change_position: '5' },
      ],
    });
    const runtime = new ApplicationOperationAuthorityRuntime({
      sql,
      application: 'ro-standby-app',
      catalog,
      authorityManifest: {
        apiVersion: 'archimancy.authorityManifest/v1alpha1',
        application: 'ro-standby-app',
        revision: 'manifest-1',
        identities: [],
        permissions: [permission, bootstrapPermission],
        roles: [role, bootstrapRole],
        grants: [],
        outcomes: [],
        roleBootstraps: [roleBootstrap],
      },
      schemaMode: 'verify',
      readOnly: true,
    });
    const repo = new PostgresApplicationAuthorityRepository(sql, 'ro-standby-app', undefined, undefined, { readOnly: true });
    const service = new ApplicationAuthorityService(repo, { readOnly: true });

    // Direct grantedRolesForIdentity reads inside SET TRANSACTION READ ONLY with zero writes.
    expect(await service.grantedRolesForIdentity(identity)).toEqual(['reader']);

    // Signed-in principal admission skips bootstrapDeclaredRole write, retains canonical grants,
    // and never lets caller-claimed bootstrap-only role names bypass authority.
    const admitted = await runtime.admitPrincipal(
      {
        id: 'user-1',
        identity,
        kind: 'human',
        authenticationMethod: 'oidc',
        audience: ['gateway.public-reads'],
        roles: ['operator'],
        expiresAt: '2099-07-01T00:00:00.000Z',
      },
      'sha256:ctx',
    );
    expect(admitted.roles).toEqual(['reader']);
    expect(admitted.authorityRevision).toBe('7');

    // Authorization and receipt revalidation succeed without any write transaction.
    const authResult = await runtime.authorize({
      operationId: roleOperation.id,
      principal: admitted,
      target: { kind: 'all' },
      audience: 'gateway.public-reads',
      transport: 'http',
      inputDigest: 'sha256:input',
      trustedContextDigest: 'sha256:ctx',
      applicationPolicyAllowed: true,
    });
    expect(authResult.allowed).toBe(true);
    if (authResult.allowed) {
      const revalidated = await runtime.revalidate(authResult.receipt, 'result-read', 'sha256:ctx');
      expect(revalidated.allowed).toBe(true);
    }

    // observe() is a clean no-op on a read-only authority runtime.
    await runtime.observe({
      id: 'obs-1',
      domain: 'installation',
      subject: roleOperation.id,
      authority: 'provider',
      state: 'ready',
      source: 'test',
      causalId: 'causal-1',
      evidence: {},
      observedAt: '2026-07-01T00:00:00.000Z',
    });

    // Zero writes, zero advisory locks, and zero observation table DDL/DML occurred.
    expect(executed.some((query) => query.includes('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'))).toBe(true);
    expect(executed.some((query) => /\b(?:INSERT|UPDATE|DELETE|CREATE|FOR UPDATE|pg_advisory_xact_lock)\b/iu.test(query))).toBe(false);
    expect(executed.some((query) => query.includes('archimancy_operational_observations'))).toBe(false);

    // Explicit administrative write mutations still fail closed with AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN.
    await expect(service.bootstrapDeclaredRole(roleBootstrap, identity))
      .rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
    await expect(runtime.assignGrant(grant))
      .rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
    await expect(runtime.revokeGrant(grant.id, 'test revoke'))
      .rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
    await expect(runtime.revokeRoleForIdentity(role.id, identity, 'test revoke'))
      .rejects.toThrow(/AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN/u);
  });
});
