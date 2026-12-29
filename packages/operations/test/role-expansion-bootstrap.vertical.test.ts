import type {
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  PostgresApplicationAuthorityRepository,
  applicationAuthorityPostgresSchemaStatements,
  applicationOperationalObservationPostgresSchemaStatements,
  createApplicationOperationAuthorityRuntime,
} from '../src/index.js';

const application = 'console';
const roleId = `role:${application}:application-operator`;
const roleName = 'application-operator';
const appIdentity: ApplicationIdentityReference = {
  id: `identity:${application}:application`,
  kind: 'service',
  issuer: `archimancy://${application}`,
  subject: 'application-authority',
};
const operatorA: ApplicationIdentityReference = {
  id: 'identity:operator:alice',
  kind: 'human',
  issuer: 'https://issuer.example',
  subject: 'alice',
};
const operatorB: ApplicationIdentityReference = {
  id: 'identity:operator:bob',
  kind: 'human',
  issuer: 'https://issuer.example',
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

function buildRelease(revision: string, opNames: readonly string[], predecessor?: string): {
  readonly catalog: ApplicationOperationCatalog;
  readonly manifest: ApplicationStaticAuthorityManifest;
} {
  const operations = opNames.map(adminOp);
  const permissions = operations.map((operation) => ({
    id: `permission:${application}:admin-${operation.name}`,
    name: `admin-${operation.name}`,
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

function makeRuntime(sql: ApplicationAuthorityPostgresSql, release: ReturnType<typeof buildRelease>) {
  return createApplicationOperationAuthorityRuntime({
    sql,
    application,
    catalog: release.catalog,
    authorityManifest: release.manifest,
    catalogHeaderCacheTtlMs: 0,
  });
}

describe('bootstrapped role grant expansion during authority reconciliation', () => {
  it('expands active bootstrap operator grants when a deploy adds new permissions to the role', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildRelease('rev-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();

      const initial = await runtimeV1.bootstrapRole({
        id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });
      expect(initial).toHaveLength(2);
      expect(await runtimeV1.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx'))
        .toMatchObject({ roles: [roleName] });

      // Deploy v2 adding 2 new admin operations to the operator role.
      const v2 = buildRelease('rev-2', ['inspect', 'audit', 'export', 'reconcile'], 'rev-1');
      const runtimeV2 = makeRuntime(sql, v2);
      await runtimeV2.prepare();

      const principal = await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx');
      expect(principal.roles).toEqual([roleName]);
      for (const added of ['export', 'reconcile']) {
        await expect(runtimeV2.authorize({
          principal,
          operationId: `archimancy://admin/operations/${added}`,
          target: { kind: 'all' },
          audience: 'admin-gateway',
          transport: 'http',
          inputDigest: 'sha256:in',
          trustedContextDigest: 'sha256:ctx',
        })).resolves.toMatchObject({ allowed: true });
      }
    } finally {
      await engine.close();
    }
  });

  it('revokes removed permissions and grants added permissions when a deploy replaces role membership', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildRelease('rev-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();
      await runtimeV1.bootstrapRole({
        id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });

      const v2 = buildRelease('rev-2', ['audit', 'export'], 'rev-1');
      const runtimeV2 = makeRuntime(sql, v2);
      await runtimeV2.prepare();

      const snapshot = await new PostgresApplicationAuthorityRepository(sql, application).snapshot();
      const activeForA = snapshot.grants.filter(
        (grant) => grant.identity.subject === 'alice' && !grant.revokedAt,
      );
      expect(activeForA.map((grant) => grant.permissionId).sort()).toEqual([
        `permission:${application}:admin-audit`,
        `permission:${application}:admin-export`,
      ]);
      const removedGrant = snapshot.grants.find(
        (grant) => grant.permissionId === `permission:${application}:admin-inspect`,
      );
      expect(removedGrant?.revokedAt).toBeTruthy();
      expect(removedGrant?.retiredAt).toBeTruthy();

      const principal = await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx');
      expect(principal.roles).toEqual([roleName]);
    } finally {
      await engine.close();
    }
  });

  it('never resurrects revoked grants or expands partially/fully revoked bootstrap holders', async () => {
    for (const mode of ['full', 'partial'] as const) {
      const engine = await createDatabase();
      try {
        const sql = pgliteSql(engine);
        const v1 = buildRelease('rev-1', ['inspect', 'audit']);
        const runtimeV1 = makeRuntime(sql, v1);
        await runtimeV1.prepare();
        const assigned = await runtimeV1.bootstrapRole({
          id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
          roleId,
          identity: operatorA,
          issuedBy: appIdentity,
          reason: 'initial-operator',
        });

        if (mode === 'full') {
          await runtimeV1.revokeRoleForIdentity(roleId, operatorA, 'offboarded');
        } else {
          const single = assigned[0];
          if (!single) throw new Error('Expected initial grant.');
          await runtimeV1.revokeGrant(single.id, 'partial-revocation');
        }

        const v2 = buildRelease('rev-2', ['inspect', 'audit', 'export'], 'rev-1');
        const runtimeV2 = makeRuntime(sql, v2);
        await runtimeV2.prepare();

        const snapshot = await new PostgresApplicationAuthorityRepository(sql, application).snapshot();
        const exportGrant = snapshot.grants.find(
          (grant) => grant.permissionId === `permission:${application}:admin-export`,
        );
        expect(exportGrant, mode).toBeUndefined();
        const revoked = snapshot.grants.filter((grant) => Boolean(grant.revokedAt));
        expect(revoked.length, mode).toBeGreaterThanOrEqual(mode === 'full' ? 2 : 1);
        const principal = await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx');
        expect(principal.roles ?? [], mode).toEqual([]);
      } finally {
        await engine.close();
      }
    }
  });

  it('does not expand permissions to non-role individual grant holders or break-glass leases', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildRelease('rev-1', ['inspect', 'audit']);
      const bobGrant = {
        id: 'grant:bob:individual-inspect',
        identity: operatorB,
        permissionId: `permission:${application}:admin-inspect`,
        operationIds: ['archimancy://admin/operations/inspect' as const],
        scope: { kind: 'all' as const },
        audiences: ['admin-gateway'],
        transports: ['http' as const],
        issuedBy: appIdentity,
      };
      const v1WithBob = {
        ...v1,
        manifest: {
          ...v1.manifest,
          identities: [...v1.manifest.identities, operatorB],
          grants: [bobGrant],
        },
      };
      const runtimeV1 = makeRuntime(sql, v1WithBob);
      await runtimeV1.prepare();

      // Break-glass lease on the same role must not be auto-expanded either.
      await runtimeV1.assignBreakGlassRole({
        id: 'incident-1',
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'incident-response',
        acknowledgement: 'acknowledged',
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      });

      const v2 = buildRelease('rev-2', ['inspect', 'audit', 'export'], 'rev-1');
      const v2WithBob = {
        ...v2,
        manifest: {
          ...v2.manifest,
          identities: [...v2.manifest.identities, operatorB],
          grants: [bobGrant],
        },
      };
      const runtimeV2 = makeRuntime(sql, v2WithBob);
      await runtimeV2.prepare();

      const snapshot = await new PostgresApplicationAuthorityRepository(sql, application).snapshot();
      const exportGrants = snapshot.grants.filter(
        (grant) => grant.permissionId === `permission:${application}:admin-export`,
      );
      expect(exportGrants).toEqual([]);
    } finally {
      await engine.close();
    }
  });

  it('tops up missing permissions idempotently when re-running bootstrapRole for the same identity and rejects another identity', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildRelease('rev-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();
      await runtimeV1.bootstrapRole({
        id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });

      // Simulate an upgrade from an older runtime where a newly added permission grant was missed.
      const v2 = buildRelease('rev-2', ['inspect', 'audit', 'export'], 'rev-1');
      await makeRuntime(sql, v2).prepare();
      const expandedId = `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}:permission:${application}:admin-export`;
      const deleted = await sql.unsafe(
        'DELETE FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3 RETURNING id',
        [application, 'grant', expandedId],
      );
      expect(deleted).toHaveLength(1);
      const freshSql = pgliteSql(engine);
      const runtimeV2 = makeRuntime(freshSql, v2);
      await runtimeV2.prepare();
      expect((await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx')).roles ?? []).toEqual([]);

      // Another identity cannot hijack the one-time bootstrap lease.
      const hijacked = await runtimeV2.bootstrapRole({
        id: `operator-bootstrap:${operatorB.issuer}:${operatorB.subject}`,
        roleId,
        identity: operatorB,
        issuedBy: appIdentity,
        reason: 'attempted-hijack',
      });
      expect(hijacked).toEqual([]);

      // Re-running bootstrap for the same canonical identity tops up the missing permission cleanly.
      const toppedUp = await runtimeV2.bootstrapRole({
        id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'top-up',
      });
      expect(toppedUp.map((grant) => grant.permissionId).sort()).toEqual([
        `permission:${application}:admin-audit`,
        `permission:${application}:admin-export`,
        `permission:${application}:admin-inspect`,
      ]);
      expect((await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx')).roles)
        .toEqual([roleName]);
    } finally {
      await engine.close();
    }
  });

  it('fails closed when active bootstrap grants carry mixed expiresAt values or mixed id prefixes', async () => {
    for (const mode of ['mixed-expiry', 'mixed-prefix'] as const) {
      const engine = await createDatabase();
      try {
        const sql = pgliteSql(engine);
        const v1 = buildRelease('rev-1', ['inspect', 'audit']);
        const runtimeV1 = makeRuntime(sql, v1);
        await runtimeV1.prepare();
        const assigned = await runtimeV1.bootstrapRole({
          id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
          roleId,
          identity: operatorA,
          issuedBy: appIdentity,
          reason: 'initial-operator',
        });
        const target = assigned.find((grant) => grant.permissionId === `permission:${application}:admin-audit`);
        if (!target) throw new Error('Expected admin-audit grant.');

        const authorityRepo = new PostgresApplicationAuthorityRepository(sql, application);
        if (mode === 'mixed-expiry') {
          await authorityRepo.putGrant({
            ...target,
            expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          });
        } else {
          await sql.unsafe(
            'DELETE FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
            [application, 'grant', target.id],
          );
          const freshRepo = new PostgresApplicationAuthorityRepository(pgliteSql(engine), application);
          await freshRepo.putGrant({
            ...target,
            id: `other-prefix:${target.permissionId}`,
          });
        }

        const v2 = buildRelease('rev-2', ['inspect', 'audit', 'export'], 'rev-1');
        const freshSql = pgliteSql(engine);
        await makeRuntime(freshSql, v2).prepare();

        const snapshot = await new PostgresApplicationAuthorityRepository(freshSql, application).snapshot();
        const exportGrants = snapshot.grants.filter(
          (grant) => grant.permissionId === `permission:${application}:admin-export`,
        );
        expect(exportGrants, mode).toEqual([]);
      } finally {
        await engine.close();
      }
    }
  });

  it('cleanly re-grants a permission that was removed in v2 and re-added in v3', async () => {
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildRelease('rev-1', ['inspect', 'audit']);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();
      await runtimeV1.bootstrapRole({
        id: `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });

      const v2 = buildRelease('rev-2', ['inspect'], 'rev-1');
      await makeRuntime(sql, v2).prepare();

      const v3 = buildRelease('rev-3', ['inspect', 'audit'], 'rev-2');
      const runtimeV3 = makeRuntime(sql, v3);
      await runtimeV3.prepare();

      const snapshot = await new PostgresApplicationAuthorityRepository(sql, application).snapshot();
      const auditGrant = snapshot.grants.find(
        (grant) => grant.permissionId === `permission:${application}:admin-audit`,
      );
      expect(auditGrant?.revokedAt).toBeUndefined();
      expect(auditGrant?.retiredAt).toBeUndefined();
      expect((await runtimeV3.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx')).roles)
        .toEqual([roleName]);
    } finally {
      await engine.close();
    }
  });

  it('auto-expands operator bootstrap grants across repeated deploys with shifted positional permission IDs', async () => {
    const buildPositionalRelease = (
      revision: string,
      entries: readonly { readonly name: string; readonly hash: string }[],
      predecessor?: string,
    ): { readonly catalog: ApplicationOperationCatalog; readonly manifest: ApplicationStaticAuthorityManifest } => {
      const operations = entries.map((entry) => adminOp(entry.name));
      const permissions = operations.map((operation, index) => ({
        id: `permission:${application}:role-${roleName}-${index}:${entries[index]?.hash ?? ''}`,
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
    };

    const prefix = `operator-bootstrap:${operatorA.issuer}:${operatorA.subject}`;
    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildPositionalRelease('pos-1', [
        { name: 'opA', hash: 'hA' },
        { name: 'opB', hash: 'hB' },
        { name: 'opC', hash: 'hC' },
      ]);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();
      await runtimeV1.bootstrapRole({
        id: prefix,
        roleId,
        identity: operatorA,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });

      // Simulate a prior catalog migration that shifted opB and opC forward (1->2, 2->3)
      // while leaving grant.id at the original positional indices and opA unshifted at index 0.
      const repo = new PostgresApplicationAuthorityRepository(sql, application);
      const v2 = buildPositionalRelease('pos-2', [
        { name: 'opA', hash: 'hA' },
        { name: 'opMid', hash: 'hMid' },
        { name: 'opB', hash: 'hB' },
        { name: 'opC', hash: 'hC' },
      ], 'pos-1');
      // First register the v2 permissions and migrate opB/opC's existing grants (keeping original grant.id).
      const snapBefore = await repo.snapshot();
      for (const perm of v2.manifest.permissions) {
        if (perm.name === 'role-application-operator-2' || perm.name === 'role-application-operator-3') {
          await repo.putPermission({
            apiVersion: 'archimancy.permission/v1alpha1',
            id: perm.id,
            name: perm.name,
            origin: 'application',
            manifestRevision: v2.manifest.revision,
            catalogRevision: 'pos-1',
            operationIds: perm.operationIds,
            scope: perm.scope,
            ...(perm.audiences ? { audiences: perm.audiences } : {}),
            ...(perm.transports ? { transports: perm.transports } : {}),
            grantable: perm.grantable,
            createdAt: new Date().toISOString(),
          });
        }
      }
      const existingRole = snapBefore.roles.find((role) => role.id === roleId);
      if (!existingRole) throw new Error('Expected operator role in snapshot.');
      const migratedRole = {
        ...existingRole,
        permissionIds: [
          `permission:${application}:role-${roleName}-0:hA`,
          `permission:${application}:role-${roleName}-2:hB`,
          `permission:${application}:role-${roleName}-3:hC`,
        ],
      };
      await repo.putRole(migratedRole);
      for (const [oldIdx, newIdx, hash] of [[1, 2, 'hB'], [2, 3, 'hC']] as const) {
        const oldGrant = snapBefore.grants.find(
          (grant) => grant.id === `${prefix}:permission:${application}:role-${roleName}-${oldIdx}:${hash}`,
        );
        if (!oldGrant) throw new Error(`Expected grant for index ${oldIdx}.`);
        await repo.putGrant({
          ...oldGrant,
          permissionId: `permission:${application}:role-${roleName}-${newIdx}:${hash}`,
        });
      }

      // Now deploy v2 inserting opMid at index 1 across mixed unshifted (0) and shifted (1->2, 2->3) grants.
      const runtimeV2 = makeRuntime(sql, v2);
      await runtimeV2.prepare();

      const snapV2 = await repo.snapshot();
      const midGrant = snapV2.grants.find(
        (grant) => grant.permissionId === `permission:${application}:role-${roleName}-1:hMid` && !grant.revokedAt,
      );
      expect(midGrant?.id).toBe(`${prefix}:permission:${application}:role-${roleName}-1:hMid`);
      const principalV2 = await runtimeV2.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx');
      expect(principalV2.roles).toEqual([roleName]);
      await expect(runtimeV2.authorize({
        principal: principalV2,
        operationId: 'archimancy://admin/operations/opMid',
        target: { kind: 'all' },
        audience: 'admin-gateway',
        transport: 'http',
        inputDigest: 'sha256:in',
        trustedContextDigest: 'sha256:ctx',
      })).resolves.toMatchObject({ allowed: true });

      // Deploy v3 inserting opFirst at index 0 on top of already-migrated grants.
      const v3 = buildPositionalRelease('pos-3', [
        { name: 'opFirst', hash: 'hFirst' },
        { name: 'opA', hash: 'hA' },
        { name: 'opMid', hash: 'hMid' },
        { name: 'opB', hash: 'hB' },
        { name: 'opC', hash: 'hC' },
      ], 'pos-2');
      const runtimeV3 = makeRuntime(sql, v3);
      await runtimeV3.prepare();

      const snapV3 = await repo.snapshot();
      const firstGrant = snapV3.grants.find(
        (grant) => grant.permissionId === `permission:${application}:role-${roleName}-0:hFirst` && !grant.revokedAt,
      );
      expect(firstGrant?.id).toBe(`${prefix}:permission:${application}:role-${roleName}-0:hFirst`);
      expect(
        (await runtimeV3.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx')).roles,
      ).toEqual([roleName]);

      // Deploy v4 removing opB and inserting opSwap at index 0 simultaneously.
      const v4 = buildPositionalRelease('pos-4', [
        { name: 'opSwap', hash: 'hSwap' },
        { name: 'opFirst', hash: 'hFirst' },
        { name: 'opA', hash: 'hA' },
        { name: 'opMid', hash: 'hMid' },
        { name: 'opC', hash: 'hC' },
      ], 'pos-3');
      const runtimeV4 = makeRuntime(sql, v4);
      await runtimeV4.prepare();

      const snapV4 = await repo.snapshot();
      const swapGrant = snapV4.grants.find(
        (grant) => grant.permissionId === `permission:${application}:role-${roleName}-0:hSwap` && !grant.revokedAt,
      );
      expect(swapGrant?.id).toBe(`${prefix}:permission:${application}:role-${roleName}-0:hSwap`);
      const removedOpB = snapV4.grants.filter(
        (grant) => grant.operationIds.includes('archimancy://admin/operations/opB') && !grant.revokedAt,
      );
      expect(removedOpB).toEqual([]);
      expect(
        (await runtimeV4.admitPrincipal({ id: operatorA.id, identity: operatorA, audience: ['admin-gateway'] }, 'sha256:ctx')).roles,
      ).toEqual([roleName]);
    } finally {
      await engine.close();
    }
  });

  it('disambiguates colliding grant IDs without overwriting shifted grants and keeps subjects containing :permission:', async () => {
    const trickyOperator: ApplicationIdentityReference = {
      id: 'identity:operator:tricky',
      kind: 'human',
      issuer: 'https://issuer.example',
      subject: 'user:permission:carol',
    };
    const prefix = `operator-bootstrap:${trickyOperator.issuer}:${trickyOperator.subject}`;
    const buildSlotRelease = (
      revision: string,
      entries: readonly { readonly id: string; readonly op: string }[],
      predecessor?: string,
    ): { readonly catalog: ApplicationOperationCatalog; readonly manifest: ApplicationStaticAuthorityManifest } => {
      const operations = entries.map((entry) => adminOp(entry.op));
      const permissions = operations.map((operation, index) => ({
        id: entries[index]?.id ?? '',
        name: entries[index]?.id ?? '',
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
          roles: [{ id: roleId, name: roleName, permissionIds: permissions.map((p) => p.id) }],
          grants: [],
          roleBootstraps: [],
          outcomes: [],
        },
      };
    };

    const engine = await createDatabase();
    try {
      const sql = pgliteSql(engine);
      const v1 = buildSlotRelease('slot-1', [
        { id: `permission:${application}:slot-0`, op: 'opA' },
      ]);
      const runtimeV1 = makeRuntime(sql, v1);
      await runtimeV1.prepare();
      await runtimeV1.bootstrapRole({
        id: prefix,
        roleId,
        identity: trickyOperator,
        issuedBy: appIdentity,
        reason: 'initial-operator',
      });

      // Shift opA's permissionId to slot-1 while its grant.id stays at `${prefix}:permission:...:slot-0`.
      const repo = new PostgresApplicationAuthorityRepository(sql, application);
      const before = await repo.snapshot();
      await repo.putPermission({
        apiVersion: 'archimancy.permission/v1alpha1',
        id: `permission:${application}:slot-1`,
        name: `permission:${application}:slot-1`,
        origin: 'application',
        manifestRevision: 'manifest-slot-1',
        catalogRevision: 'slot-1',
        operationIds: ['archimancy://admin/operations/opA'],
        scope: { kind: 'all' },
        audiences: ['admin-gateway'],
        transports: ['http'],
        grantable: false,
        createdAt: new Date().toISOString(),
      });
      const existingRole = before.roles.find((role) => role.id === roleId);
      if (!existingRole) throw new Error('Expected operator role in snapshot.');
      await repo.putRole({
        ...existingRole,
        permissionIds: [`permission:${application}:slot-1`],
      });
      const existingGrant = before.grants.find((grant) => grant.id === `${prefix}:permission:${application}:slot-0`);
      if (!existingGrant) throw new Error('Expected existing grant at slot-0.');
      await repo.putGrant({
        ...existingGrant,
        permissionId: `permission:${application}:slot-1`,
      });

      // Now add opNew reusing slot-0: must NOT overwrite existingGrant and must mint slot-0:slot-1.
      const v2 = buildSlotRelease('slot-2', [
        { id: `permission:${application}:slot-0`, op: 'opNew' },
        { id: `permission:${application}:slot-1`, op: 'opA' },
      ], 'slot-1');
      const runtimeV2 = makeRuntime(sql, v2);
      await runtimeV2.prepare();

      const snapV2 = await repo.snapshot();
      expect(snapV2.grants.find((g) => g.id === `${prefix}:permission:${application}:slot-0`)?.permissionId)
        .toBe(`permission:${application}:slot-1`);
      expect(snapV2.grants.find((g) => g.id === `${prefix}:permission:${application}:slot-0:slot-1`)?.permissionId)
        .toBe(`permission:${application}:slot-0`);
      expect(
        (await runtimeV2.admitPrincipal({ id: trickyOperator.id, identity: trickyOperator, audience: ['admin-gateway'] }, 'sha256:ctx')).roles,
      ).toEqual([roleName]);

      // A third deploy adding slot-2 must still derive the exact same prefix across all grants.
      const v3 = buildSlotRelease('slot-3', [
        { id: `permission:${application}:slot-0`, op: 'opNew' },
        { id: `permission:${application}:slot-1`, op: 'opA' },
        { id: `permission:${application}:slot-2`, op: 'opThird' },
      ], 'slot-2');
      const runtimeV3 = makeRuntime(sql, v3);
      await runtimeV3.prepare();
      const snapV3 = await repo.snapshot();
      expect(snapV3.grants.find((g) => g.permissionId === `permission:${application}:slot-2`)?.id)
        .toBe(`${prefix}:permission:${application}:slot-2`);
      expect(
        (await runtimeV3.admitPrincipal({ id: trickyOperator.id, identity: trickyOperator, audience: ['admin-gateway'] }, 'sha256:ctx')).roles,
      ).toEqual([roleName]);
    } finally {
      await engine.close();
    }
  });
});
