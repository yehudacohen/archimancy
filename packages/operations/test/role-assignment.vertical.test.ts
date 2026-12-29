import type {
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationPrincipal,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  ApplicationAuthorityService,
  applicationAuthorityPostgresSchemaStatements,
  applicationOperationalObservationPostgresSchemaStatements,
  createApplicationOperationAuthorityRuntime,
  createApplicationOperatorAuthorityAdmin,
  PostgresApplicationAuthorityRepository,
} from '../src/index.js';

const application = 'notes-app';
const roleId = `role:${application}:application-operator`;
const roleName = 'application-operator';
const appIdentity: ApplicationIdentityReference = {
  id: `identity:${application}:application`,
  kind: 'service',
  issuer: `archimancy://${application}`,
  subject: 'application-authority',
};
const operatorAlice: ApplicationIdentityReference = {
  id: 'identity:ory:alice',
  kind: 'human',
  issuer: 'https://id.example.test',
  subject: 'alice',
};
const operatorBob: ApplicationIdentityReference = {
  id: 'identity:ory:bob',
  kind: 'human',
  issuer: 'https://id.example.test',
  subject: 'bob',
};

function pgliteSql(engine: PGlite): ApplicationAuthorityPostgresSql {
  const unsafe = async (query: string, parameters: readonly unknown[] = []) =>
    (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
  return {
    unsafe,
    async begin(work) {
      await engine.exec('BEGIN');
      try {
        const result = await work({ unsafe });
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function createDatabase() {
  const engine = new PGlite();
  for (const statement of [...applicationAuthorityPostgresSchemaStatements, ...applicationOperationalObservationPostgresSchemaStatements]) {
    await engine.exec(statement);
  }
  return engine;
}

function adminOp(name: string): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: `archimancy://admin/operations/${name}`,
    version: 'v1',
    name,
    kind: 'query',
    input: { digest: 'sha256:in', schema: { type: 'object' } },
    output: { digest: 'sha256:out', schema: { type: 'object' } },
    errors: {},
    authority: {
      classification: 'assigned',
      grantable: false,
      delegable: false,
      checks: ['admission', 'execution'],
      defaultScope: { kind: 'all' },
      audiences: ['admin-gateway'],
      transports: ['http'],
    },
    transports: [{ id: `Admin.${name}.v1`, transport: 'http' }],
    placement: { nodeId: `query.admin.${name}`, runtime: 'server' },
  };
}

function buildContentAddressedRelease(
  revision: string,
  opNames: readonly string[],
  predecessor?: string,
): {
  readonly catalog: ApplicationOperationCatalog;
  readonly manifest: ApplicationStaticAuthorityManifest;
} {
  const operations = opNames.map(adminOp);
  const permissions = operations.map((operation) => ({
    id: `permission:${application}:role-${roleName}:hash_${operation.name}`,
    name: `role-${roleName}`,
    operationIds: [operation.id],
    scope: { kind: 'all' as const },
    audiences: ['admin-gateway'],
    transports: ['http' as const],
    grantable: false,
  }));
  return {
    catalog: {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application,
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations,
      ...(predecessor ? { predecessor } : {}),
    },
    manifest: {
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application,
      revision: `manifest-${revision}`,
      identities: [appIdentity],
      permissions,
      roles: [{
        id: roleId,
        name: roleName,
        permissionIds: permissions.map((permission) => permission.id),
      }],
      grants: [],
      roleBootstraps: [],
      outcomes: [],
    },
  };
}

function buildLegacyIndexedRelease(
  revision: string,
  opNames: readonly string[],
): {
  readonly catalog: ApplicationOperationCatalog;
  readonly manifest: ApplicationStaticAuthorityManifest;
} {
  const operations = opNames.map(adminOp);
  const permissions = operations.map((operation, index) => ({
    id: `permission:${application}:role-${roleName}-${index}:hash_${operation.name}`,
    name: `role-${roleName}-${index}`,
    operationIds: [operation.id],
    scope: { kind: 'all' as const },
    audiences: ['admin-gateway'],
    transports: ['http' as const],
    grantable: false,
  }));
  return {
    catalog: {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application,
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations,
    },
    manifest: {
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application,
      revision: `manifest-${revision}`,
      identities: [appIdentity],
      permissions,
      roles: [{
        id: roleId,
        name: roleName,
        permissionIds: permissions.map((permission) => permission.id),
      }],
      grants: [],
      roleBootstraps: [],
      outcomes: [],
    },
  };
}

function makeRuntime(
  sql: ApplicationAuthorityPostgresSql,
  release: ReturnType<typeof buildContentAddressedRelease>,
  options?: { readonly readOnly?: boolean; readonly now?: () => Date },
) {
  return createApplicationOperationAuthorityRuntime({
    sql,
    application,
    catalog: release.catalog,
    authorityManifest: release.manifest,
    catalogHeaderCacheTtlMs: 0,
    ...(options?.readOnly ? { readOnly: true } : {}),
    ...(options?.now ? { now: options.now } : {}),
  });
}

function makeService(
  sql: ApplicationAuthorityPostgresSql,
  options?: { readonly readOnly?: boolean; readonly now?: () => Date },
) {
  const repository = new PostgresApplicationAuthorityRepository(sql, application);
  return {
    repository,
    service: new ApplicationAuthorityService(repository, {
      ...(options?.readOnly ? { readOnly: true } : {}),
      ...(options?.now ? { now: options.now } : {}),
    }),
  };
}

async function authorizeOp(
  service: ApplicationAuthorityService,
  principal: ApplicationPrincipal,
  release: ReturnType<typeof buildContentAddressedRelease>,
  opName: string,
  authorizationUse: 'invoke' | 'result-read' = 'invoke',
) {
  const operation = release.catalog.operations.find((candidate) => candidate.name === opName);
  if (!operation) throw new Error(`Missing operation ${opName}`);
  return service.authorize({
    application,
    catalog: { ...release.catalog, state: 'active' },
    operation,
    principal,
    target: { kind: 'all' },
    audience: 'admin-gateway',
    transport: 'http',
    inputDigest: 'sha256:in',
    trustedContextDigest: 'sha256:ctx',
    authorizationUse,
  });
}

describe('First-class RoleAssignment and content-addressed permission upgrades', () => {
  it('stores 1 RoleAssignment record, dynamically tracks role additions/removals, works on readOnly runtimes, and revokes cleanly', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildContentAddressedRelease('rev-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();

      const admin = createApplicationOperatorAuthorityAdmin({ sql, application, schemaMode: 'verify' });
      const created = await admin.bootstrapRoleAssignment?.({
        id: `operator-bootstrap:${operatorAlice.issuer}:${operatorAlice.subject}`,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'initial operator',
      });
      expect(created).toMatchObject({
        apiVersion: 'archimancy.roleAssignment/v1alpha1',
        roleId,
        origin: 'runtime',
      });

      // Exactly 1 roleAssignment row and 0 copied per-permission grant rows.
      const assignmentCount = await engine.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM archimancy_authority_records WHERE application = $1 AND kind = 'roleAssignment'",
        [application],
      );
      const grantCount = await engine.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM archimancy_authority_records WHERE application = $1 AND kind = 'grant'",
        [application],
      );
      expect(assignmentCount.rows[0]?.count).toBe('1');
      expect(grantCount.rows[0]?.count).toBe('0');

      // Re-running bootstrap for Alice is idempotent; Bob cannot steal the lease via either API.
      const idempotent = await admin.bootstrapRoleAssignment?.({
        id: `operator-bootstrap:${operatorAlice.issuer}:${operatorAlice.subject}`,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'retry',
      });
      expect(idempotent?.id).toBe(created?.id);
      const bobAttempt = await admin.bootstrapRoleAssignment?.({
        id: `operator-bootstrap:${operatorBob.issuer}:${operatorBob.subject}`,
        roleId,
        identity: operatorBob,
        issuedBy: appIdentity,
        reason: 'unauthorized',
      });
      expect(bobAttempt).toBeUndefined();
      const bobLegacyAttempt = await admin.bootstrapRole({
        id: `operator-bootstrap:${operatorBob.issuer}:${operatorBob.subject}`,
        roleId,
        identity: operatorBob,
        issuedBy: appIdentity,
        reason: 'unauthorized legacy',
      });
      expect(bobLegacyAttempt).toEqual([]);

      // Deploy v2 adding permissions at start, middle, and end — zero grant rows copied.
      const v2 = buildContentAddressedRelease('rev-2', ['first', 'inspect', 'middle', 'audit', 'last'], 'rev-1');
      const runtimeV2 = makeRuntime(sql, v2);
      await runtimeV2.prepare();

      const grantCountAfterV2 = await engine.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM archimancy_authority_records WHERE application = $1 AND kind = 'grant'",
        [application],
      );
      expect(grantCountAfterV2.rows[0]?.count).toBe('0');

      // Works on readOnly runtime for both invoke and result-read, even with empty principal.roles.
      const readOnlyV2 = makeService(sql, { readOnly: true });
      expect(await readOnlyV2.service.grantedRolesForIdentity(operatorAlice)).toEqual([roleName]);
      const principalNoRoles: ApplicationPrincipal = {
        id: operatorAlice.id,
        identity: operatorAlice,
        kind: 'human',
        authenticationMethod: 'session',
        audience: ['admin-gateway'],
        authorityRevision: (await readOnlyV2.repository.snapshot()).revision,
        catalogRevision: v2.catalog.revision,
        trustedContextDigest: 'sha256:ctx',
        admittedAt: new Date().toISOString(),
        roles: [],
      };
      for (const opName of ['first', 'inspect', 'middle', 'audit', 'last']) {
        const invokeAuth = await authorizeOp(readOnlyV2.service, principalNoRoles, v2, opName, 'invoke');
        expect(invokeAuth.allowed, `${opName} invoke`).toBe(true);
        const readAuth = await authorizeOp(readOnlyV2.service, principalNoRoles, v2, opName, 'result-read');
        expect(readAuth.allowed, `${opName} result-read`).toBe(true);
      }

      // Deploy v3 removing 'audit': immediately denies 'audit' without mutating RoleAssignment.
      const v3 = buildContentAddressedRelease('rev-3', ['first', 'inspect', 'middle', 'last'], 'rev-2');
      const runtimeV3 = makeRuntime(sql, v3);
      await runtimeV3.prepare();
      const writableV3 = makeService(sql);
      const principalV3: ApplicationPrincipal = {
        ...principalNoRoles,
        authorityRevision: (await writableV3.repository.snapshot()).revision,
        catalogRevision: v3.catalog.revision,
      };
      expect((await authorizeOp(writableV3.service, principalV3, v3, 'first')).allowed).toBe(true);
      const v3RemovedOp = {
        ...v3,
        catalog: { ...v3.catalog, operations: [...v3.catalog.operations, adminOp('audit')] },
      };
      expect((await authorizeOp(writableV3.service, principalV3, v3RemovedOp, 'audit')).allowed).toBe(false);

      // Revoking the RoleAssignment immediately removes the role and denies with AUTHORIZATION_GRANT_REVOKED.
      const revoked = await admin.revokeRoleAssignmentForIdentity?.(roleId, operatorAlice, 'offboarded');
      expect(revoked?.roleAssignments).toHaveLength(1);
      expect(revoked?.roleAssignments[0]?.revokedAt).toBeTruthy();
      expect(revoked?.grants).toEqual([]);

      const readOnlyAfterRevoke = makeService(sql, { readOnly: true });
      expect(await readOnlyAfterRevoke.service.grantedRolesForIdentity(operatorAlice)).toEqual([]);
      const denied = await authorizeOp(readOnlyAfterRevoke.service, principalV3, v3, 'first', 'result-read');
      expect(denied).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });

      // Revoked bootstrap lease stays permanently closed for both Alice and Bob.
      expect(await admin.bootstrapRoleAssignment?.({
        id: `operator-bootstrap:${operatorAlice.issuer}:${operatorAlice.subject}`,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'attempt reopen',
      })).toBeUndefined();
    } finally {
      await engine.close();
    }
  });

  it('upgrades legacy indexed bootstrap grants to content-addressed permission IDs with zero lockout', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const legacyV1 = buildLegacyIndexedRelease('rev-legacy-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, legacyV1);
      await runtimeV1.prepare();

      const legacyGrants = await runtimeV1.bootstrapRole({
        id: `operator-bootstrap:${operatorAlice.issuer}:${operatorAlice.subject}`,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'legacy bootstrap',
      });
      expect(legacyGrants).toHaveLength(2);
      expect(legacyGrants.map((grant) => grant.permissionId)).toEqual([
        `permission:${application}:role-${roleName}-0:hash_inspect`,
        `permission:${application}:role-${roleName}-1:hash_audit`,
      ]);

      // Upgrade to content-addressed permission IDs + insert a brand-new operation at index 0.
      const upgradedV2 = buildContentAddressedRelease('rev-ca-2', ['brandNew', 'inspect', 'audit'], 'rev-legacy-1');
      const runtimeV2 = makeRuntime(sql, upgradedV2);
      await runtimeV2.prepare();

      const readOnlyV2 = makeService(sql, { readOnly: true });
      expect(await readOnlyV2.service.grantedRolesForIdentity(operatorAlice)).toEqual([roleName]);
      const principal: ApplicationPrincipal = {
        id: operatorAlice.id,
        identity: operatorAlice,
        kind: 'human',
        authenticationMethod: 'session',
        audience: ['admin-gateway'],
        authorityRevision: (await readOnlyV2.repository.snapshot()).revision,
        catalogRevision: upgradedV2.catalog.revision,
        trustedContextDigest: 'sha256:ctx',
        admittedAt: new Date().toISOString(),
        roles: [roleName],
      };
      for (const opName of ['brandNew', 'inspect', 'audit']) {
        const auth = await authorizeOp(readOnlyV2.service, principal, upgradedV2, opName);
        expect(auth.allowed, `${opName}`).toBe(true);
      }
    } finally {
      await engine.close();
    }
  });

  it('revalidates RoleAssignment-backed receipts across boundaries on writable and readOnly runtimes', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const baseTime = Date.parse('2026-06-01T00:00:00.000Z');
      let currentMs = baseTime;
      const now = () => new Date(currentMs);

      const v1 = buildContentAddressedRelease('rev-reval-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1, { now });
      await runtimeV1.prepare();

      const admin = createApplicationOperatorAuthorityAdmin({ sql, application, schemaMode: 'verify' });
      const assignmentId = `operator-bootstrap:${operatorAlice.issuer}:${operatorAlice.subject}`;
      const assignment = await admin.bootstrapRoleAssignment?.({
        id: assignmentId,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'revalidation test',
      });
      expect(assignment?.id).toBe(assignmentId);

      const writable = makeService(sql, { now });
      const readOnly = makeService(sql, { readOnly: true, now });
      const principal: ApplicationPrincipal = {
        id: operatorAlice.id,
        identity: operatorAlice,
        kind: 'human',
        authenticationMethod: 'session',
        audience: ['admin-gateway'],
        authorityRevision: (await writable.repository.snapshot()).revision,
        catalogRevision: v1.catalog.revision,
        trustedContextDigest: 'sha256:ctx',
        admittedAt: now().toISOString(),
        roles: [],
      };
      const invokeAuth = await authorizeOp(writable.service, principal, v1, 'inspect', 'invoke');
      expect(invokeAuth.allowed).toBe(true);
      if (!invokeAuth.allowed) return;
      expect(invokeAuth.receipt.matchedGrantIds).toEqual([assignmentId]);

      const readAuth = await authorizeOp(readOnly.service, principal, v1, 'inspect', 'result-read');
      expect(readAuth.allowed).toBe(true);
      if (!readAuth.allowed) return;
      expect(readAuth.receipt.matchedGrantIds).toEqual([assignmentId]);

      const activeCatalog = { ...v1.catalog, state: 'active' as const };
      // 1. Valid active RoleAssignment receipt passes execution, pre-commit, and result-read on both runtimes.
      for (const svc of [writable.service, readOnly.service]) {
        expect((await svc.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'execution', 'sha256:ctx')).allowed).toBe(true);
        expect((await svc.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'pre-commit', 'sha256:ctx')).allowed).toBe(true);
        expect((await svc.revalidateReceipt(readAuth.receipt, activeCatalog, 'result-read', 'sha256:ctx')).allowed).toBe(true);
      }

      // 2. Removing the permission from the role via a subsequent manifest deploy makes revalidateReceipt deny.
      const v1Narrowed = buildContentAddressedRelease('rev-reval-1', ['audit']);
      const runtimeNarrowed = makeRuntime(sql, {
        catalog: v1.catalog,
        manifest: {
          ...v1.manifest,
          revision: 'manifest-rev-reval-1-narrowed',
          roles: v1Narrowed.manifest.roles,
        },
      }, { now });
      await runtimeNarrowed.prepare();
      for (const svc of [writable.service, readOnly.service]) {
        const narrowedInvoke = await svc.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'execution', 'sha256:ctx');
        expect(narrowedInvoke.allowed).toBe(false);
        const narrowedRead = await svc.revalidateReceipt(readAuth.receipt, activeCatalog, 'result-read', 'sha256:ctx');
        expect(narrowedRead.allowed).toBe(false);
      }

      // Restore role permission, then verify expiry denies with AUTHORIZATION_GRANT_EXPIRED.
      const runtimeRestored = makeRuntime(sql, {
        catalog: v1.catalog,
        manifest: {
          ...v1.manifest,
          revision: 'manifest-rev-reval-1-restored',
        },
      }, { now });
      await runtimeRestored.prepare();
      expect((await readOnly.service.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'execution', 'sha256:ctx')).allowed).toBe(true);

      const expiresAt = new Date(baseTime + 60_000).toISOString();
      const storedBeforeExpiry = (await writable.repository.snapshot()).roleAssignments?.find(
        (candidate) => candidate.id === assignmentId,
      );
      if (!storedBeforeExpiry) throw new Error('Expected stored role assignment before expiry.');
      await writable.repository.putRoleAssignment?.({
        ...storedBeforeExpiry,
        expiresAt,
      });
      currentMs = baseTime + 120_000;
      for (const svc of [writable.service, readOnly.service]) {
        const expiredInvoke = await svc.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'execution', 'sha256:ctx');
        expect(expiredInvoke).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_EXPIRED' });
        const expiredRead = await svc.revalidateReceipt(readAuth.receipt, activeCatalog, 'result-read', 'sha256:ctx');
        expect(expiredRead).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_EXPIRED' });
      }

      // Clear expiry and revoke the RoleAssignment: revalidateReceipt must deny with AUTHORIZATION_GRANT_REVOKED.
      currentMs = baseTime;
      const beforeRevoke = (await writable.repository.snapshot()).roleAssignments?.find(
        (candidate) => candidate.id === assignmentId,
      );
      if (!beforeRevoke) throw new Error('Expected stored role assignment before revoke.');
      const { expiresAt: _ignoredExpiry, ...unexpired } = beforeRevoke;
      await writable.repository.putRoleAssignment?.(unexpired);
      await admin.revokeRoleAssignmentForIdentity?.(roleId, operatorAlice, 'revoked during revalidation test');
      for (const svc of [writable.service, readOnly.service]) {
        const revokedInvoke = await svc.revalidateReceipt(invokeAuth.receipt, activeCatalog, 'execution', 'sha256:ctx');
        expect(revokedInvoke).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
        const revokedRead = await svc.revalidateReceipt(readAuth.receipt, activeCatalog, 'result-read', 'sha256:ctx');
        expect(revokedRead).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
      }
    } finally {
      await engine.close();
    }
  });

  it('rejects bootstrapRoleAssignment ID collisions targeting a different role without overwriting', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const otherRoleId = `role:${application}:auditor`;
      const otherRoleName = 'auditor';
      const base = buildContentAddressedRelease('rev-collision-1', ['inspect']);
      const permissionId = base.manifest.permissions[0]?.id;
      if (!permissionId) throw new Error('Expected permission ID in release fixture.');
      const release = {
        catalog: base.catalog,
        manifest: {
          ...base.manifest,
          roles: [
            ...base.manifest.roles,
            { id: otherRoleId, name: otherRoleName, permissionIds: [permissionId] },
          ],
        },
      };
      await makeRuntime(sql, release).prepare();

      const admin = createApplicationOperatorAuthorityAdmin({ sql, application, schemaMode: 'verify' });
      const sharedId = 'operator-bootstrap:shared-id';
      const first = await admin.bootstrapRoleAssignment?.({
        id: sharedId,
        roleId,
        identity: operatorAlice,
        issuedBy: appIdentity,
        reason: 'primary role',
      });
      expect(first?.roleId).toBe(roleId);

      await expect(
        admin.bootstrapRoleAssignment?.({
          id: sharedId,
          roleId: otherRoleId,
          identity: operatorAlice,
          issuedBy: appIdentity,
          reason: 'colliding role',
        }),
      ).rejects.toMatchObject({ code: 'AUTHORITY_GRANT_CONFLICT' });

      const stored = await makeService(sql, { readOnly: true }).service.roleAssignmentsForIdentity(operatorAlice);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.roleId).toBe(roleId);
    } finally {
      await engine.close();
    }
  });
});
