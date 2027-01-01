// typecast-file-boundary: authority conformance fixtures intentionally construct erased grants and scopes to exercise validation and precedence.

import {
  type ApplicationGrantRecord,
  type ApplicationGrantRequestRecord,
  type ApplicationIdentityReference,
  type ApplicationOperationCatalog,
  type ApplicationOperationDescriptor,
  type ApplicationOutcomeDefinition,
  type ApplicationPermissionRecord,
  type ApplicationPrincipal,
  createApplicationExecutionPrincipalV1,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityRepository,
  ApplicationAuthorityError,
  ApplicationAuthorityService,
  InMemoryApplicationAuthorityRepository,
  compareApplicationOperationCatalogs,
} from '../src/index.js';

const identity: ApplicationIdentityReference = {
  id: 'identity:bot',
  kind: 'service',
  issuer: 'archimancy',
  subject: 'bot',
};
const administrator: ApplicationIdentityReference = {
  id: 'identity:administrator',
  kind: 'human',
  issuer: 'archimancy',
  subject: 'administrator',
};
const operation: ApplicationOperationDescriptor = {
  apiVersion: 'archimancy.operation/v1alpha1',
  id: 'archimancy://models/Post/operations/publish',
  version: '1',
  name: 'publish',
  kind: 'model.operation',
  input: { digest: 'sha256:input', schema: { type: 'object' } },
  output: { digest: 'sha256:output', schema: { type: 'object' } },
  errors: {},
  authority: {
    classification: 'runtime-grantable',
    grantable: true,
    delegable: true,
    checks: ['enqueue', 'execution', 'pre-commit'],
    defaultScope: { kind: 'all' },
    audiences: ['chirp-api'],
    transports: ['direct'],
  },
  transports: [],
  placement: { nodeId: 'command-handler.publish', runtime: 'command-processor' },
};
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1',
  application: 'chirp',
  revision: 'catalog-1',
  digest: 'sha256:catalog',
  state: 'active',
  operations: [operation],
};
const principal: ApplicationPrincipal = {
  id: 'principal:bot',
  identity,
  kind: 'service',
  authenticationMethod: 'workload-identity',
  audience: ['chirp-api'],
  trustedContextDigest: 'sha256:context',
  catalogRevision: catalog.revision,
  authorityRevision: 'authority-1',
  admittedAt: '2026-07-29T00:00:00.000Z',
};
const permission: ApplicationPermissionRecord = {
  apiVersion: 'archimancy.permission/v1alpha1',
  id: 'permission:publish',
  name: 'publish',
  origin: 'runtime',
  catalogRevision: catalog.revision,
  operationIds: [operation.id],
  scope: { kind: 'all' },
  grantable: true,
  createdAt: '2026-07-29T00:00:00.000Z',
};
const grant: ApplicationGrantRecord = {
  apiVersion: 'archimancy.grant/v1alpha1',
  id: 'grant:publish-once',
  origin: 'runtime',
  identity,
  permissionId: permission.id,
  operationIds: [operation.id],
  scope: {
    kind: 'compare',
    field: 'authorId',
    operator: 'eq',
    value: { kind: 'literal', value: 'bot' },
  },
  audiences: ['chirp-api'],
  transports: ['direct'],
  issuedBy: administrator,
  maximumUses: 1,
  catalogRevision: catalog.revision,
  authorityRevision: 'authority-1',
  createdAt: '2026-07-29T00:00:00.000Z',
};

async function seedAdministratorGrantAuthority(
  repository: InMemoryApplicationAuthorityRepository,
): Promise<void> {
  await repository.putGrant({
    apiVersion: 'archimancy.grant/v1alpha1',
    id: 'grant:administrator:publish',
    origin: 'application',
    identity: administrator,
    permissionId: permission.id,
    operationIds: [operation.id],
    scope: { kind: 'all' },
    audiences: ['chirp-api'],
    transports: ['direct'],
    issuedBy: {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    },
    canGrant: true,
    catalogRevision: catalog.revision,
    authorityRevision: 'authority-1',
    createdAt: '2026-07-29T00:00:00.000Z',
  });
}

describe('operation authority lifecycle', () => {
  it('rolls back only audit entries appended by a failed in-memory transaction', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const baseline = {
      apiVersion: 'archimancy.audit/v1alpha1' as const,
      id: 'audit-before',
      kind: 'authorization.allowed' as const,
      occurredAt: '2026-07-29T00:00:00.000Z',
      authorityRevision: 'authority-1',
      details: {},
    };
    await repository.appendAudit(baseline);
    expect((await repository.snapshot()).revision).toBe('0');

    await expect(repository.transaction(async () => {
      await repository.appendAudit({
        ...baseline,
        id: 'audit-rolled-back',
      });
      throw new Error('rollback');
    })).rejects.toThrow('rollback');

    expect(repository.audit()).toEqual([baseline]);
    expect((await repository.snapshot()).revision).toBe('0');
  });

  it('reconciles an application-authored authority manifest idempotently', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
    });
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    const manifest = {
      apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
      application: 'chirp',
      revision: 'sha256:static-authority',
      identities: [applicationIdentity, identity],
      permissions: [{
        id: 'permission:chirp:publish',
        name: 'publish',
        operationIds: [operation.id],
        scope: { kind: 'all' as const },
        transports: ['direct' as const],
        audiences: ['chirp-api'],
        grantable: false,
      }],
      roles: [],
      grants: [{
        id: 'grant:chirp:bot-publish',
        identity,
        permissionId: 'permission:chirp:publish',
        operationIds: [operation.id],
        scope: { kind: 'all' as const },
        transports: ['direct' as const],
        audiences: ['chirp-api'],
        issuedBy: applicationIdentity,
      }],
      outcomes: [],
    };

    const first = await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);
    const second = await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);

    expect(second.revision).toBe(first.revision);
    expect(second.permissions).toEqual([
      expect.objectContaining({
        id: 'permission:chirp:publish',
        origin: 'application',
        manifestRevision: manifest.revision,
      }),
    ]);
    expect(second.grants).toEqual([
      expect.objectContaining({
        id: 'grant:chirp:bot-publish',
        origin: 'application',
        identity,
      }),
    ]);
  });

  it('bootstraps an exact admitted identity once and does not reopen after revocation', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => 'operator-bootstrap-audit',
    });
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    const operatorIdentity: ApplicationIdentityReference = {
      id: 'identity:operator',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'operator-1',
    };
    const bootstrap = {
      id: 'bootstrap:chirp:role:application-operator',
      roleId: 'role:chirp:application-operator',
      identity: operatorIdentity,
      issuedBy: applicationIdentity,
      reason: 'Initial operator bootstrap.',
    };
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'chirp',
      revision: 'sha256:operator-bootstrap',
      identities: [applicationIdentity, operatorIdentity],
      permissions: [{
        id: 'permission:chirp:operations',
        name: 'operations',
        operationIds: [operation.id],
        scope: { kind: 'all' },
        grantable: false,
      }],
      roles: [{
        id: bootstrap.roleId,
        name: 'application-operator',
        permissionIds: ['permission:chirp:operations'],
      }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    }, catalog.revision, []);

    const first = await authority.bootstrapDeclaredRole(
      bootstrap,
      operatorIdentity,
    );
    const second = await authority.bootstrapDeclaredRole(
      bootstrap,
      operatorIdentity,
    );
    expect(second).toEqual(first);
    expect(await authority.grantedRolesForIdentity(operatorIdentity)).toEqual([
      'application-operator',
    ]);

    const successor: ApplicationOperationCatalog = {
      ...catalog,
      revision: 'catalog-2',
      digest: 'sha256:catalog-2',
      state: 'staged',
      predecessor: catalog.revision,
      operations: [{ ...operation, version: '2' }],
    };
    const migrated = await authority.migrateCatalogAuthority(
      catalog,
      successor,
      'authority-2', [],
    );
    expect(migrated.grants).toContainEqual(expect.objectContaining({
      id: first[0]!.id,
      origin: 'runtime',
      catalogRevision: successor.revision,
      lifecycleOwner: `application-role-bootstrap:${bootstrap.roleId}`,
    }));

    await authority.revokeGrant(first[0]!.id, 'operator removed');
    expect(await authority.bootstrapDeclaredRole(
      bootstrap,
      operatorIdentity,
    )).toEqual([]);
    expect(await authority.grantedRolesForIdentity(operatorIdentity)).toEqual([]);
  });

  it('converges an active framework role lease across equivalent permission renames and additions', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => 'authority-audit',
    });
    const operatorIdentity: ApplicationIdentityReference = {
      id: 'identity:operator',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'operator-1',
    };
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    const roleId = 'role:chirp:application-operator';
    const bootstrap = {
      id: 'bootstrap:chirp:role:application-operator',
      roleId,
      identity: operatorIdentity,
      issuedBy: applicationIdentity,
      reason: 'Initial operator bootstrap.',
    };
    const manifest = (revision: string, permissionIds: readonly string[]) => ({
      apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
      application: 'chirp',
      revision,
      identities: [applicationIdentity, operatorIdentity],
      permissions: permissionIds.map((id, index) => ({
        id,
        name: `operator-${index}`,
        operationIds: [operation.id],
        scope: { kind: 'all' as const },
        transports: ['direct' as const],
        audiences: ['chirp-api'],
        grantable: false,
      })),
      roles: [{ id: roleId, name: 'application-operator', permissionIds }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    });

    const oldPermissionId = 'permission:chirp:operator-4:semantic';
    await authority.reconcileStaticAuthorityManifest(
      manifest('authority-1', [oldPermissionId]),
      catalog.revision, [],
    );
    const initial = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);

    const additionalOperation: ApplicationOperationDescriptor = {
      ...operation,
      id: 'archimancy://models/Post/operations/archive',
      name: 'archive',
    };
    const successor: ApplicationOperationCatalog = {
      ...catalog,
      revision: 'catalog-2',
      digest: 'sha256:catalog-2',
      state: 'staged',
      predecessor: catalog.revision,
      operations: [additionalOperation, operation],
    };
    const newPermissionId = 'permission:chirp:operator-5:semantic';
    const otherRolePermissionId = 'permission:chirp:reviewer-1:semantic';
    const addedPermissionId = 'permission:chirp:operator-4:added';
    const successorManifest = manifest('authority-2', [newPermissionId]);
    successorManifest.permissions.push({
      id: otherRolePermissionId,
      name: 'reviewer-semantic',
      operationIds: [operation.id],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['chirp-api'],
      grantable: false,
    });
    successorManifest.roles.push({
      id: 'role:chirp:reviewer',
      name: 'reviewer',
      permissionIds: [otherRolePermissionId],
    });
    successorManifest.permissions.push({
      id: addedPermissionId,
      name: 'operator-added',
      operationIds: [additionalOperation.id],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['chirp-api'],
      grantable: false,
    });
    const successorRole = successorManifest.roles[0];
    expect(successorRole).toBeDefined();
    if (!successorRole) throw new Error('Expected the application operator role fixture.');
    successorRole.permissionIds = [addedPermissionId, newPermissionId];
    await authority.reconcileStaticAuthorityManifest(successorManifest, successor.revision, []);
    const migrated = await authority.migrateCatalogAuthority(
      catalog,
      successor,
      'authority-2', [],
    );
    expect(migrated.grants).toContainEqual(expect.objectContaining({
      id: initial[0]?.id,
      permissionId: newPermissionId,
      lifecycleOwner: `application-role-bootstrap:${roleId}`,
    }));

    const converged = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(converged.map((grant) => grant.permissionId).sort()).toEqual([
      addedPermissionId,
      newPermissionId,
    ].sort());
    expect(await authority.grantedRolesForIdentity(operatorIdentity)).toEqual([
      'application-operator',
    ]);
  });

  it('recovers an active framework lease after the successor manifest was persisted before grant migration', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => 'authority-audit-recovery',
    });
    const operatorIdentity: ApplicationIdentityReference = {
      id: 'identity:operator:recovery',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'operator-recovery',
    };
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    const roleId = 'role:chirp:application-operator';
    const bootstrap = {
      id: 'bootstrap:chirp:role:application-operator:recovery',
      roleId,
      identity: operatorIdentity,
      issuedBy: applicationIdentity,
      reason: 'Initial operator bootstrap.',
    };
    const oldPermissionId = 'permission:chirp:operator-4:semantic-recovery';
    const newPermissionId = 'permission:chirp:operator-5:semantic-recovery';
    const addedPermissionId = 'permission:chirp:operator-4:added-recovery';
    const stablePermissionId = 'permission:chirp:operator-6:stable-recovery';
    const addedOperation = {
      ...operation,
      id: 'archimancy://models/Post/operations/archive',
      name: 'archive',
    } satisfies ApplicationOperationDescriptor;
    const stableOperation = {
      ...operation,
      id: 'archimancy://models/Post/operations/restore',
      name: 'restore',
    } satisfies ApplicationOperationDescriptor;
    const authorityManifest = (
      revision: string,
      permissionIds: readonly string[],
      catalogRevision: string,
    ) => ({
      apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
      application: 'chirp',
      revision,
      identities: [applicationIdentity, operatorIdentity],
      permissions: permissionIds.map((id) => ({
        id,
        name: id === addedPermissionId
          ? 'operator-added'
          : id === stablePermissionId
            ? 'operator-stable'
            : 'operator-semantic',
        operationIds: [id === addedPermissionId
          ? addedOperation.id
          : id === stablePermissionId
            ? stableOperation.id
            : operation.id],
        scope: { kind: 'all' as const },
        transports: ['direct' as const],
        audiences: ['chirp-api'],
        grantable: false,
        catalogRevision,
      })),
      roles: [{ id: roleId, name: 'application-operator', permissionIds }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    });
    await authority.reconcileStaticAuthorityManifest(
      authorityManifest(
        'authority-1',
        [oldPermissionId, stablePermissionId],
        catalog.revision,
      ),
      catalog.revision, [],
    );
    const initial = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(initial).toHaveLength(2);
    const stableInitial = initial.find((grant) => grant.permissionId === stablePermissionId);
    expect(stableInitial).toBeDefined();

    const successorRevision = 'catalog-2-partially-persisted';
    await authority.reconcileStaticAuthorityManifest(
      authorityManifest(
        'authority-2',
        [addedPermissionId, newPermissionId, stablePermissionId],
        successorRevision,
      ),
      successorRevision, [],
    );
    const before = await repository.snapshot();
    expect(before.grants.find((grant) => grant.id === initial[0]?.id)).toMatchObject({
      permissionId: oldPermissionId,
      catalogRevision: catalog.revision,
    });

    const replacementIdentity: ApplicationIdentityReference = {
      ...operatorIdentity,
      id: 'identity:operator:replacement-recovery',
      subject: 'operator-replacement-recovery',
    };
    const auditBeforeReplacement = repository.audit();
    const referencesBeforeReplacement = repository.catalogReferences(
      catalog.revision,
      'grant',
    );
    expect(await authority.bootstrapDeclaredRole(
      { ...bootstrap, identity: replacementIdentity },
      replacementIdentity,
    )).toEqual([]);
    expect((await repository.snapshot()).grants).toEqual(before.grants);
    expect(repository.audit()).toEqual(auditBeforeReplacement);
    expect(repository.catalogReferences(catalog.revision, 'grant')).toEqual(
      referencesBeforeReplacement,
    );

    const recovered = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(recovered.map((grant) => grant.permissionId).sort()).toEqual([
      addedPermissionId,
      newPermissionId,
      stablePermissionId,
    ].sort());
    expect(recovered.find((grant) => grant.id === initial[0]?.id)).toMatchObject({
      permissionId: newPermissionId,
      catalogRevision: successorRevision,
    });
    expect(recovered.find((grant) => grant.id === stableInitial?.id)).toMatchObject({
      permissionId: stablePermissionId,
      catalogRevision: successorRevision,
    });
    expect(await authority.grantedRolesForIdentity(operatorIdentity)).toEqual([
      'application-operator',
    ]);
    expect(repository.audit()).toContainEqual(expect.objectContaining({
      kind: 'grant.migrated',
      details: expect.objectContaining({
        grantId: initial[0]?.id,
        fromPermissionId: oldPermissionId,
        toPermissionId: newPermissionId,
      }),
    }));
  });

  it('fails closed without persisting ambiguous, broadened, same-id-changed, or ordinary-grant successor migration', async () => {
    for (const scenario of [
      'ambiguous',
      'broadened',
      'same-id-changed',
      'ordinary',
    ] as const) {
      const repository = new InMemoryApplicationAuthorityRepository();
      const authority = new ApplicationAuthorityService(repository, {
        now: () => new Date('2026-07-29T00:00:00.000Z'),
        id: () => `authority-audit-${scenario}`,
      });
      const operatorIdentity: ApplicationIdentityReference = {
        id: `identity:operator:${scenario}`,
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: `operator-${scenario}`,
      };
      const applicationIdentity: ApplicationIdentityReference = {
        id: 'identity:chirp:application',
        kind: 'service',
        issuer: 'archimancy://chirp',
        subject: 'application-authority',
      };
      const roleId = 'role:chirp:application-operator';
      const bootstrap = {
        id: `bootstrap:chirp:${scenario}`,
        roleId,
        identity: operatorIdentity,
        issuedBy: applicationIdentity,
        reason: 'Initial operator bootstrap.',
      };
      const oldPermissionId = `permission:chirp:${scenario}:old`;
      const oldScope = scenario === 'broadened' || scenario === 'same-id-changed'
        ? {
            kind: 'compare' as const,
            field: 'workspaceId',
            operator: 'eq' as const,
            value: { kind: 'literal' as const, value: 'workspace-1' },
          }
        : { kind: 'all' as const };
      await authority.reconcileStaticAuthorityManifest({
        apiVersion: 'archimancy.authorityManifest/v1alpha1',
        application: 'chirp',
        revision: `authority-1-${scenario}`,
        identities: [applicationIdentity, operatorIdentity],
        permissions: [{
          id: oldPermissionId,
          name: 'operator-old',
          operationIds: [operation.id],
          scope: oldScope,
          transports: ['direct'],
          audiences: ['chirp-api'],
          grantable: false,
        }],
        roles: [{ id: roleId, name: 'application-operator', permissionIds: [oldPermissionId] }],
        grants: [],
        roleBootstraps: [bootstrap],
        outcomes: [],
      }, catalog.revision, []);
      const frameworkGrant = (await authority.bootstrapDeclaredRole(
        bootstrap,
        operatorIdentity,
      ))[0];
      expect(frameworkGrant).toBeDefined();
      if (!frameworkGrant) throw new Error('Expected a framework role lease fixture.');
      let testedGrant: ApplicationGrantRecord = frameworkGrant;
      if (scenario === 'ordinary') {
        const { lifecycleOwner, ...ordinaryGrant } = frameworkGrant;
        expect(lifecycleOwner).toBeDefined();
        testedGrant = { ...ordinaryGrant, id: 'grant:chirp:ordinary' };
        await repository.putGrant(testedGrant);
        await authority.revokeGrant(frameworkGrant.id, 'exclude framework lease from migration');
      }

      const successor: ApplicationOperationCatalog = {
        ...catalog,
        revision: `catalog-2-${scenario}`,
        digest: `sha256:catalog-2-${scenario}`,
        state: 'staged',
        predecessor: catalog.revision,
      };
      const successorPermissions = [{
        id: scenario === 'same-id-changed'
          ? oldPermissionId
          : `permission:chirp:${scenario}:successor`,
        name: 'operator-successor',
        operationIds: [operation.id],
        scope: { kind: 'all' as const },
        transports: ['direct' as const],
        audiences: ['chirp-api'],
        grantable: false,
      }];
      if (scenario === 'ambiguous') {
        const firstSuccessor = successorPermissions[0];
        if (!firstSuccessor) throw new Error('Expected a successor permission fixture.');
        successorPermissions.push({
          ...firstSuccessor,
          id: 'permission:chirp:ambiguous:second-successor',
        });
      }
      await authority.reconcileStaticAuthorityManifest({
        apiVersion: 'archimancy.authorityManifest/v1alpha1',
        application: 'chirp',
        revision: `authority-2-${scenario}`,
        identities: [applicationIdentity, operatorIdentity],
        permissions: successorPermissions,
        roles: [{
          id: roleId,
          name: 'application-operator',
          permissionIds: successorPermissions.map((permission) => permission.id),
        }],
        grants: [],
        roleBootstraps: [bootstrap],
        outcomes: [],
      }, successor.revision, []);

      if (scenario !== 'ordinary') {
        const beforeAdmission = await repository.snapshot();
        const auditBeforeAdmission = repository.audit();
        const oldReferences = repository.catalogReferences(catalog.revision, 'grant');
        const newReferences = repository.catalogReferences(successor.revision, 'grant');
        await expect(authority.bootstrapDeclaredRole(
          bootstrap,
          operatorIdentity,
        )).rejects.toMatchObject({ code: 'AUTHORITY_PERMISSION_UNAVAILABLE' });
        expect((await repository.snapshot()).grants).toEqual(beforeAdmission.grants);
        expect(repository.audit()).toEqual(auditBeforeAdmission);
        expect(repository.catalogReferences(catalog.revision, 'grant')).toEqual(oldReferences);
        expect(repository.catalogReferences(successor.revision, 'grant')).toEqual(newReferences);
      }

      if (scenario !== 'same-id-changed') {
        await expect(authority.migrateCatalogAuthority(
          catalog,
          successor,
          `authority-2-${scenario}`, [],
        )).rejects.toMatchObject({ code: 'AUTHORITY_PERMISSION_UNAVAILABLE' });
        const after = await repository.snapshot();
        expect(after.grants.find((grant) => grant.id === testedGrant.id)).toMatchObject({
          permissionId: oldPermissionId,
          catalogRevision: catalog.revision,
        });
      }
    }
  });

  it('does not equate omitted and empty audience or transport constraints in either direction', async () => {
    const cases = [
      {
        name: 'audiences-omitted-to-empty',
        old: { transports: ['direct'] },
        next: { transports: ['direct'], audiences: [] },
      },
      {
        name: 'audiences-empty-to-omitted',
        old: { transports: ['direct'], audiences: [] },
        next: { transports: ['direct'] },
      },
      {
        name: 'transports-omitted-to-empty',
        old: { audiences: ['chirp-api'] },
        next: { audiences: ['chirp-api'], transports: [] },
      },
      {
        name: 'transports-empty-to-omitted',
        old: { audiences: ['chirp-api'], transports: [] },
        next: { audiences: ['chirp-api'] },
      },
    ] as const;
    for (const testCase of cases) {
      const repository = new InMemoryApplicationAuthorityRepository();
      const authority = new ApplicationAuthorityService(repository, {
        now: () => new Date('2026-07-29T00:00:00.000Z'),
        id: () => `authority-audit-${testCase.name}`,
      });
      const operatorIdentity: ApplicationIdentityReference = {
        id: `identity:operator:${testCase.name}`,
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: `operator-${testCase.name}`,
      };
      const applicationIdentity: ApplicationIdentityReference = {
        id: 'identity:chirp:application',
        kind: 'service',
        issuer: 'archimancy://chirp',
        subject: 'application-authority',
      };
      const roleId = 'role:chirp:application-operator';
      const bootstrap = {
        id: `bootstrap:chirp:${testCase.name}`,
        roleId,
        identity: operatorIdentity,
        issuedBy: applicationIdentity,
        reason: 'Initial operator bootstrap.',
      };
      const oldPermissionId = `permission:chirp:${testCase.name}:old`;
      const successorPermissionId = `permission:chirp:${testCase.name}:successor`;
      const manifest = (
        revision: string,
        permissionId: string,
        constraints: typeof testCase.old | typeof testCase.next,
      ) => ({
        apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
        application: 'chirp',
        revision,
        identities: [applicationIdentity, operatorIdentity],
        permissions: [{
          id: permissionId,
          name: 'operator-permission',
          operationIds: [operation.id],
          scope: { kind: 'all' as const },
          ...constraints,
          grantable: false,
        }],
        roles: [{ id: roleId, name: 'application-operator', permissionIds: [permissionId] }],
        grants: [],
        roleBootstraps: [bootstrap],
        outcomes: [],
      });
      await authority.reconcileStaticAuthorityManifest(
        manifest('authority-1', oldPermissionId, testCase.old),
        catalog.revision, [],
      );
      const originalGrant = (await authority.bootstrapDeclaredRole(
        bootstrap,
        operatorIdentity,
      ))[0];
      expect(originalGrant).toBeDefined();
      if (!originalGrant) throw new Error('Expected a framework role lease fixture.');
      const successor: ApplicationOperationCatalog = {
        ...catalog,
        revision: `catalog-2-${testCase.name}`,
        digest: `sha256:catalog-2-${testCase.name}`,
        state: 'staged',
        predecessor: catalog.revision,
      };
      await authority.reconcileStaticAuthorityManifest(
        manifest('authority-2', successorPermissionId, testCase.next),
        successor.revision, [],
      );

      await expect(authority.migrateCatalogAuthority(
        catalog,
        successor,
        'authority-2', [],
      )).rejects.toMatchObject({ code: 'AUTHORITY_PERMISSION_UNAVAILABLE' });
      expect((await repository.snapshot()).grants.find((grant) =>
        grant.id === originalGrant.id)).toMatchObject({
        permissionId: oldPermissionId,
        catalogRevision: catalog.revision,
      });
    }
  });

  it.each(['revoked', 'expired'] as const)(
    'does not add a newly declared permission after the one-shot role lease is %s',
    async (closedLease) => {
      const repository = new InMemoryApplicationAuthorityRepository();
      const authority = new ApplicationAuthorityService(repository, {
        now: () => new Date('2026-07-29T00:00:00.000Z'),
        id: () => `authority-audit-${closedLease}-expansion`,
      });
      const operatorIdentity: ApplicationIdentityReference = {
        id: `identity:operator:${closedLease}-expansion`,
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: `operator-${closedLease}-expansion`,
      };
      const applicationIdentity: ApplicationIdentityReference = {
        id: 'identity:chirp:application',
        kind: 'service',
        issuer: 'archimancy://chirp',
        subject: 'application-authority',
      };
      const roleId = 'role:chirp:application-operator';
      const bootstrap = {
        id: `bootstrap:chirp:${closedLease}-expansion`,
        roleId,
        identity: operatorIdentity,
        issuedBy: applicationIdentity,
        reason: 'Initial operator bootstrap.',
      };
      const originalPermissionId = 'permission:chirp:operator:original';
      const addedPermissionId = 'permission:chirp:operator:added';
      const authorityManifest = (permissionIds: readonly string[]) => ({
        apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
        application: 'chirp',
        revision: `authority:${permissionIds.length}`,
        identities: [applicationIdentity, operatorIdentity],
        permissions: permissionIds.map((id) => ({
          id,
          name: id,
          operationIds: [operation.id],
          scope: { kind: 'all' as const },
          transports: ['direct' as const],
          audiences: ['chirp-api'],
          grantable: false,
        })),
        roles: [{ id: roleId, name: 'application-operator', permissionIds }],
        grants: [],
        roleBootstraps: [bootstrap],
        outcomes: [],
      });
      await authority.reconcileStaticAuthorityManifest(
        authorityManifest([originalPermissionId]),
        catalog.revision, [],
      );
      const initial = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
      expect(initial).toHaveLength(1);
      const originalGrant = initial[0];
      if (!originalGrant) throw new Error('Expected a framework role lease fixture.');
      if (closedLease === 'revoked') {
        await authority.revokeGrant(originalGrant.id, 'operator removed');
      } else {
        await repository.putGrant({
          ...originalGrant,
          expiresAt: '2026-07-28T23:59:59.000Z',
        });
      }
      await authority.reconcileStaticAuthorityManifest(
        authorityManifest([originalPermissionId, addedPermissionId]),
        catalog.revision, [],
      );

      const beforeAdmission = await repository.snapshot();
      const auditBeforeAdmission = repository.audit();
      const referencesBeforeAdmission = repository.catalogReferences(catalog.revision, 'grant');
      expect(await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity)).toEqual([]);
      const afterAdmission = await repository.snapshot();
      expect(afterAdmission.grants).toEqual(beforeAdmission.grants);
      expect(repository.audit()).toEqual(auditBeforeAdmission);
      expect(repository.catalogReferences(catalog.revision, 'grant')).toEqual(
        referencesBeforeAdmission,
      );
      expect(afterAdmission.grants.some((grant) =>
        grant.permissionId === addedPermissionId)).toBe(false);
    },
  );

  it('shares one role bootstrap lease across provider subjects and supports bounded break-glass recovery', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const now = new Date('2026-07-29T00:00:00.000Z');
    const authority = new ApplicationAuthorityService(repository, {
      now: () => now,
      id: () => 'authority-audit',
    });
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    const firstOperator: ApplicationIdentityReference = {
      id: 'identity:operator:first',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'operator-1',
    };
    const replacementOperator: ApplicationIdentityReference = {
      id: 'identity:operator:replacement',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'operator-2',
    };
    const roleId = 'role:chirp:application-operator';
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'chirp',
      revision: 'sha256:operator-cli',
      identities: [applicationIdentity],
      permissions: [{
        id: 'permission:chirp:operations',
        name: 'operations',
        operationIds: [operation.id],
        scope: { kind: 'all' },
        grantable: false,
      }],
      roles: [{
        id: roleId,
        name: 'application-operator',
        permissionIds: ['permission:chirp:operations'],
      }],
      grants: [],
      outcomes: [],
    }, catalog.revision, []);

    const initial = await authority.bootstrapRole({
      id: 'bootstrap:provider-subject',
      roleId,
      identity: firstOperator,
      issuedBy: applicationIdentity,
      reason: 'Initial provider-verified operator.',
    });
    expect(initial).toHaveLength(1);
    expect(await authority.bootstrapRole({
      id: 'bootstrap:different-command-id',
      roleId,
      identity: replacementOperator,
      issuedBy: applicationIdentity,
      reason: 'Must remain inert.',
    })).toEqual([]);

    await authority.revokeRoleForIdentity(
      roleId,
      firstOperator,
      'Operator rotated.',
    );
    expect(await authority.grantedRolesForIdentity(firstOperator)).toEqual([]);

    const recovery = await authority.assignBreakGlassRole({
      id: 'incident-42',
      roleId,
      identity: replacementOperator,
      issuedBy: applicationIdentity,
      reason: 'Restore operator access during incident 42.',
      acknowledgement: 'I understand this grants exceptional production authority.',
      expiresAt: '2026-07-29T04:00:00.000Z',
    });
    expect(recovery).toHaveLength(1);
    expect(recovery[0]).toMatchObject({
      identity: replacementOperator,
      expiresAt: '2026-07-29T04:00:00.000Z',
    });
    expect(await authority.grantedRolesForIdentity(replacementOperator)).toEqual([
      'application-operator',
    ]);
    await expect(authority.assignBreakGlassRole({
      id: 'incident-too-long',
      roleId,
      identity: replacementOperator,
      issuedBy: applicationIdentity,
      reason: 'Invalid duration.',
      acknowledgement: 'Acknowledged.',
      expiresAt: '2026-08-01T00:00:00.000Z',
    })).rejects.toMatchObject({
      code: 'AUTHORITY_BREAK_GLASS_ACKNOWLEDGEMENT_REQUIRED',
    });
    expect(repository.audit()).toContainEqual(expect.objectContaining({
      kind: 'break-glass',
      details: expect.objectContaining({ requestId: 'incident-42', roleId }),
    }));
  });

  it('authorizes only provider-admitted principal roles through static role permissions', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => 'role-authorization-receipt',
    });
    const applicationIdentity: ApplicationIdentityReference = {
      id: 'identity:chirp:application',
      kind: 'service',
      issuer: 'archimancy://chirp',
      subject: 'application-authority',
    };
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'chirp',
      revision: 'sha256:role-authority',
      identities: [applicationIdentity],
      permissions: [{
        id: 'permission:chirp:administrator:publish',
        name: 'administrator-publish',
        operationIds: [operation.id],
        scope: { kind: 'all' },
        transports: ['direct'],
        audiences: ['chirp-api'],
        grantable: false,
      }],
      roles: [{
        id: 'role:chirp:administrator',
        name: 'administrator',
        permissionIds: ['permission:chirp:administrator:publish'],
      }],
      grants: [],
      outcomes: [],
    }, catalog.revision, []);
    const rolePrincipal: ApplicationPrincipal = {
      ...principal,
      id: 'principal:administrator',
      identity: administrator,
      roles: ['administrator'],
    };
    const request = {
      application: 'chirp',
      catalog,
      operation,
      principal: rolePrincipal,
      target: { kind: 'all' as const },
      audience: 'chirp-api',
      transport: 'direct' as const,
      inputDigest: 'sha256:role-input',
      trustedContextDigest: rolePrincipal.trustedContextDigest,
    };

    await expect(authority.authorize(request)).resolves.toMatchObject({
      allowed: true,
      receipt: {
        matchedGrantIds: [],
        matchedPermissionIds: [
          'permission:chirp:administrator:publish',
        ],
      },
    });
    await expect(authority.authorize({
      ...request,
      principal: { ...rolePrincipal, roles: ['viewer'] },
    })).resolves.toMatchObject({
      allowed: false,
      code: 'AUTHORIZATION_NO_GRANT',
    });
    expect(repository.audit()).toContainEqual(
      expect.objectContaining({
        kind: 'authorization.denied',
        authorityRevision: rolePrincipal.authorityRevision,
        principal: administrator,
        operationId: operation.id,
        details: {
          code: 'AUTHORIZATION_NO_GRANT',
          audience: 'chirp-api',
          transport: 'direct',
        },
      }),
    );
  });

  it('reserves a one-use grant atomically and reuses only the exact idempotent retry', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    let id = 0;
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => `generated-${++id}`,
    });
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    await authority.assignGrant(grant);
    const request = {
      application: 'chirp',
      catalog,
      operation,
      principal,
      target: grant.scope,
      audience: 'chirp-api',
      transport: 'direct' as const,
      inputDigest: 'sha256:input-1',
      trustedContextDigest: principal.trustedContextDigest,
      idempotencyKey: 'retry-key',
      commandId: 'command-1',
      targetDigest: 'sha256:post-1',
    };
    const [first, racing] = await Promise.all([
      authority.authorize(request),
      authority.authorize({ ...request, idempotencyKey: 'other-key', commandId: 'command-2' }),
    ]);

    expect(first.allowed).toBe(true);
    expect(racing).toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_EXHAUSTED' });
    const retry = await authority.authorize(request);
    expect(retry.allowed).toBe(true);
    if (!first.allowed || !retry.allowed) throw new Error('fixture authorization unexpectedly failed');
    expect(retry.reservation?.id).toBe(first.reservation?.id);
    expect((await repository.snapshot()).reservations).toHaveLength(1);
  });

  it('rejects self-grants and delegation broadening', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository);
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    await expect(authority.assignGrant({ ...grant, issuedBy: identity })).rejects.toMatchObject({
      code: 'AUTHORITY_SELF_GRANT',
    } satisfies Partial<ApplicationAuthorityError>);

    await authority.assignGrant(grant);
    await expect(authority.delegate({
      apiVersion: 'archimancy.delegation/v1alpha1',
      id: 'delegation:broader',
      grantor: identity,
      operationIds: [operation.id, 'archimancy://models/Post/operations/delete'],
      scope: { kind: 'all' },
      createdAt: '2026-07-29T00:00:00.000Z',
    }, grant)).rejects.toMatchObject({
      code: 'AUTHORITY_DELEGATION_BROADENING',
    } satisfies Partial<ApplicationAuthorityError>);

    await expect(authority.delegate({
      apiVersion: 'archimancy.delegation/v1alpha1',
      id: 'delegation:narrower',
      grantor: identity,
      operationIds: [operation.id],
      scope: {
        kind: 'and',
        expressions: [
          grant.scope,
          { kind: 'compare', field: 'state', operator: 'eq', value: { kind: 'literal', value: 'draft' } },
        ],
      },
      createdAt: '2026-07-29T00:00:00.000Z',
    }, grant)).resolves.toMatchObject({
      id: 'delegation:narrower',
    });
  });

  it('rejects trusted-context drift before considering grants', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository);
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    await authority.assignGrant(grant);
    await expect(authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal,
      target: grant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: 'sha256:different-context',
    })).resolves.toMatchObject({
      allowed: false,
      code: 'AUTHORIZATION_CONTEXT_MISMATCH',
    });
  });

  it('requires independent approval and independent outcome verification', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
    });
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    const outcome: ApplicationOutcomeDefinition = {
      apiVersion: 'archimancy.outcome/v1alpha1',
      id: 'outcome:post-visible',
      name: 'post-visible',
      subjectModel: 'Post',
      verifier: administrator,
      observationOperationId: 'archimancy://queries/Post/operations/read',
      predicate: { kind: 'compare', field: 'state', operator: 'eq', value: { kind: 'literal', value: 'published' } },
      timeoutSeconds: 60,
      failure: 'revoke',
    };
    await authority.registerOutcome(outcome);
    const request: ApplicationGrantRequestRecord = {
      apiVersion: 'archimancy.grantRequest/v1alpha1',
      id: 'request:publish-once',
      requester: identity,
      operationIds: [operation.id],
      scope: grant.scope,
      reason: 'Publish one reviewed post',
      requestedMaximumUses: 1,
      requiredOutcomeId: outcome.id,
      approvalPolicyId: 'approval:administrator',
      state: 'pending',
      createdAt: '2026-07-29T00:00:00.000Z',
    };
    await authority.requestGrant(request);
    const approval = {
      apiVersion: 'archimancy.approval/v1alpha1' as const,
      id: 'approval:publish-once',
      requestId: request.id,
      approver: administrator,
      decision: 'approve' as const,
      decidedAt: '2026-07-29T00:00:00.000Z',
    };
    await expect(authority.decideGrantRequest(request.id, {
      approval: { ...approval, approver: identity },
      grant: { ...grant, outcomeId: outcome.id },
    })).rejects.toMatchObject({ code: 'AUTHORITY_SELF_APPROVAL' });

    const decided = await authority.decideGrantRequest(request.id, {
      approval,
      grant: { ...grant, outcomeId: outcome.id },
    });
    expect(decided.state).toBe('approved');
    expect((await repository.snapshot()).grants).toContainEqual(expect.objectContaining({
      id: grant.id,
      outcomeId: outcome.id,
    }));

    const selfVerifyingOutcome: ApplicationOutcomeDefinition = {
      ...outcome,
      id: 'outcome:self-verifying',
      verifier: identity,
    };
    await authority.registerOutcome(selfVerifyingOutcome);
    await expect(authority.assignGrant({
      ...grant,
      id: 'grant:self-verifying',
      outcomeId: selfVerifyingOutcome.id,
    })).rejects.toMatchObject({ code: 'AUTHORITY_OUTCOME_SELF_VERIFICATION' });
  });

  it('matches canonical identity tuples across local id formats for direct grants and separation of duties', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
    });
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);

    const aliasIdentity = {
      ...identity,
      id: `identity:ory:${identity.subject}`,
    };

    // Self-grant with a different local id still fails closed.
    await expect(authority.assignGrant({ ...grant, issuedBy: aliasIdentity })).rejects.toMatchObject({
      code: 'AUTHORITY_SELF_GRANT',
    } satisfies Partial<ApplicationAuthorityError>);

    // Self-approval and self-verification with a different local id still fail closed.
    const selfVerifyingOutcome: ApplicationOutcomeDefinition = {
      apiVersion: 'archimancy.outcome/v1alpha1',
      id: 'outcome:self-verifying-alias',
      name: 'self-verifying-alias',
      subjectModel: 'Post',
      verifier: aliasIdentity,
      observationOperationId: 'archimancy://queries/Post/operations/read',
      predicate: { kind: 'compare', field: 'state', operator: 'eq', value: { kind: 'literal', value: 'published' } },
      timeoutSeconds: 60,
      failure: 'revoke',
    };
    await authority.registerOutcome(selfVerifyingOutcome);
    await expect(authority.assignGrant({
      ...grant,
      id: 'grant:self-verifying-alias',
      outcomeId: selfVerifyingOutcome.id,
    })).rejects.toMatchObject({
      code: 'AUTHORITY_OUTCOME_SELF_VERIFICATION',
    } satisfies Partial<ApplicationAuthorityError>);

    const request: ApplicationGrantRequestRecord = {
      apiVersion: 'archimancy.grantRequest/v1alpha1',
      id: 'request:self-approve-alias',
      requester: identity,
      operationIds: [operation.id],
      scope: grant.scope,
      reason: 'Check canonical separation of duties',
      requestedMaximumUses: 1,
      approvalPolicyId: 'approval:administrator',
      state: 'pending',
      createdAt: '2026-07-29T00:00:00.000Z',
    };
    await authority.requestGrant(request);
    await expect(authority.decideGrantRequest(request.id, {
      approval: {
        apiVersion: 'archimancy.approval/v1alpha1',
        id: 'approval:self-approve-alias',
        requestId: request.id,
        approver: aliasIdentity,
        decision: 'approve',
        decidedAt: '2026-07-29T00:00:00.000Z',
      },
      grant,
    })).rejects.toMatchObject({
      code: 'AUTHORITY_SELF_APPROVAL',
    } satisfies Partial<ApplicationAuthorityError>);

    // Direct grant created with one local id authorizes a principal carrying another local id for the same tuple.
    await authority.assignGrant(grant);
    await expect(authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: { ...principal, identity: aliasIdentity },
      target: grant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: principal.trustedContextDigest,
      idempotencyKey: 'alias-direct-grant',
      commandId: 'command:alias-direct-grant',
      targetDigest: 'sha256:target',
    })).resolves.toMatchObject({
      allowed: true,
      receipt: expect.objectContaining({ matchedGrantIds: [grant.id] }),
    });

    // Blank issuer or subject never matches even when both sides share the blank fields.
    await authority.assignGrant({
      ...grant,
      id: 'grant:blank-issuer',
      identity: { id: 'identity:blank-a', kind: 'human', issuer: '   ', subject: '   ' },
    });
    await expect(authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: {
        ...principal,
        identity: { id: 'identity:blank-b', kind: 'human', issuer: '   ', subject: '   ' },
      },
      target: grant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: principal.trustedContextDigest,
      idempotencyKey: 'blank-identity-check',
      commandId: 'command:blank-identity-check',
      targetDigest: 'sha256:target',
    })).resolves.toMatchObject({
      allowed: false,
      code: 'AUTHORIZATION_NO_GRANT',
    });
  });

  it('revalidates durable receipts and retains revocation obligations until neutralized', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-07-29T00:00:00.000Z'),
      id: () => 'generated',
    });
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    const { maximumUses: _maximumUses, ...unboundedGrant } = grant;
    await authority.assignGrant(unboundedGrant);
    const admitted = await authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal,
      target: grant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: principal.trustedContextDigest,
    });
    if (!admitted.allowed) throw new Error('fixture authorization unexpectedly failed');
    await authority.revokeGrant(grant.id, 'security response');
    await expect(authority.revalidateReceipt(
      admitted.receipt,
      catalog,
      'pre-commit',
      principal.trustedContextDigest,
    )).resolves.toMatchObject({
      allowed: false,
      code: 'AUTHORIZATION_GRANT_REVOKED',
    });

    await authority.createRevocationTombstone({
      apiVersion: 'archimancy.revocationTombstone/v1alpha1',
      id: 'tombstone:chirp',
      application: 'chirp',
      authorityRevision: 'authority-2',
      identityIds: [identity.id],
      operationIds: [operation.id],
      scope: { kind: 'all' },
      obligations: [{
        projection: 'casbin',
        kind: 'revoke',
        state: 'pending',
      }],
      createdAt: '2026-07-29T00:00:00.000Z',
      auditProvenance: ['revocation:grant:publish-once'],
    });
    await expect(authority.assertAuthorityTeardownSafe('chirp')).rejects.toMatchObject({
      code: 'AUTHORITY_REVOCATION_PENDING',
    });
    const proven = await authority.observeRevocationObligation('tombstone:chirp', 'casbin', {
      state: 'neutralized',
      providerRevision: 'casbin-2',
      observedAt: '2026-07-29T00:00:00.000Z',
    });
    expect(proven.provenAt).toBe('2026-07-29T00:00:00.000Z');
    await expect(authority.assertAuthorityTeardownSafe('chirp')).resolves.toBeUndefined();
  });

  it('revalidates already-admitted durable effect receipts after short-lived task deadlines or 5m bearer tokens elapse while still failing closed on grant revocation, grant expiry, and expired result-reads', async () => {
    let clock = new Date('2026-07-29T00:00:00.000Z');
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, {
      now: () => clock,
      id: () => `receipt-${clock.getTime()}`,
    });
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    const { maximumUses: _maximumUses, ...permanentGrant } = grant;
    await authority.assignGrant(permanentGrant);

    // 1. Execution principal with a 60s task deadline + service principal with a 5m bearer JWT exp.
    const executionDeadline = '2026-07-29T00:01:00.000Z';
    const executionPrincipal = createApplicationExecutionPrincipalV1({
      application: 'chirp',
      executionKind: 'task',
      executionId: 'run-1',
      attempt: 1,
      workloadIdentity: {
        id: 'identity:chirp:workload:task-1',
        kind: 'workload',
        issuer: 'archimancy://chirp',
        subject: 'task-1',
      },
      serviceIdentity: identity,
      envelopes: [],
      trustedContextDigest: principal.trustedContextDigest,
      audience: ['chirp-api'],
      catalogRevision: catalog.revision,
      authorityRevision: 'authority-1',
      admittedAt: '2026-07-29T00:00:00.000Z',
      deadline: executionDeadline,
      cancellationRevision: 'active:run-1',
    });
    const fiveMinuteServicePrincipal: ApplicationPrincipal = {
      ...principal,
      id: 'principal:chirp:service:oauth-1',
      kind: 'service',
      expiresAt: '2026-07-29T00:05:00.000Z',
    };

    const execAdmitted = await authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: executionPrincipal,
      target: permanentGrant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: executionPrincipal.trustedContextDigest,
    });
    const serviceAdmitted = await authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: fiveMinuteServicePrincipal,
      target: permanentGrant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: fiveMinuteServicePrincipal.trustedContextDigest,
    });
    const readerAdmitted = await authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: fiveMinuteServicePrincipal,
      target: permanentGrant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: fiveMinuteServicePrincipal.trustedContextDigest,
      authorizationUse: 'result-read',
    });
    if (!execAdmitted.allowed || !serviceAdmitted.allowed || !readerAdmitted.allowed) {
      throw new Error('fixture authorization unexpectedly failed');
    }
    // Durable effect receipts backed by a permanent grant must not inherit short-lived task deadlines or bearer JWT exp.
    expect(execAdmitted.receipt.expiresAt).toBeUndefined();
    expect(serviceAdmitted.receipt.expiresAt).toBeUndefined();
    // Independent result-read receipts still bind to the live reader credential expiry.
    expect(readerAdmitted.receipt.expiresAt).toBe('2026-07-29T00:05:00.000Z');

    // Advance wall clock past BOTH the 60s task deadline AND the 5m OAuth2 bearer JWT exp (+10m).
    clock = new Date('2026-07-29T00:10:00.000Z');

    // Already-admitted durable effect receipts (and legacy in-flight receipts that copied principal.expiresAt)
    // still revalidate cleanly at execution, pre-commit, and command-processor replay boundaries while the grant is active.
    for (const boundary of ['execution', 'pre-commit', 'result-read'] as const) {
      await expect(authority.revalidateReceipt(
        execAdmitted.receipt,
        catalog,
        boundary,
        executionPrincipal.trustedContextDigest,
      )).resolves.toMatchObject({ allowed: true });
      await expect(authority.revalidateReceipt(
        { ...execAdmitted.receipt, expiresAt: executionDeadline },
        catalog,
        boundary,
        executionPrincipal.trustedContextDigest,
      )).resolves.toMatchObject({ allowed: true });
      await expect(authority.revalidateReceipt(
        serviceAdmitted.receipt,
        catalog,
        boundary,
        fiveMinuteServicePrincipal.trustedContextDigest,
      )).resolves.toMatchObject({ allowed: true });
    }

    // Independent result-read receipts MUST still fail closed once the reader token expires.
    await expect(authority.revalidateReceipt(
      readerAdmitted.receipt,
      catalog,
      'result-read',
      fiveMinuteServicePrincipal.trustedContextDigest,
    )).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_EXPIRED' });

    // Revoking the backing grant MUST still fail closed immediately on every boundary.
    await authority.revokeGrant(permanentGrant.id, 'policy revocation');
    await expect(authority.revalidateReceipt(
      execAdmitted.receipt,
      catalog,
      'execution',
      executionPrincipal.trustedContextDigest,
    )).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
    await expect(authority.revalidateReceipt(
      serviceAdmitted.receipt,
      catalog,
      'pre-commit',
      fiveMinuteServicePrincipal.trustedContextDigest,
    )).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });

    // A time-bounded grant MUST still stamp receipt.expiresAt and fail closed once grant.expiresAt passes.
    clock = new Date('2026-07-29T00:00:00.000Z');
    const boundedGrant: ApplicationGrantRecord = {
      ...permanentGrant,
      id: 'grant:publish-bounded',
      expiresAt: '2026-07-29T00:08:00.000Z',
    };
    await authority.assignGrant(boundedGrant);
    const boundedAdmitted = await authority.authorize({
      application: 'chirp',
      catalog,
      operation,
      principal: fiveMinuteServicePrincipal,
      target: boundedGrant.scope,
      audience: 'chirp-api',
      transport: 'direct',
      inputDigest: 'sha256:input',
      trustedContextDigest: fiveMinuteServicePrincipal.trustedContextDigest,
    });
    if (!boundedAdmitted.allowed) throw new Error('bounded grant authorization unexpectedly failed');
    expect(boundedAdmitted.receipt.expiresAt).toBe('2026-07-29T00:08:00.000Z');
    // At +6m (past 5m bearer token, before 8m grant expiry): ALLOWED.
    clock = new Date('2026-07-29T00:06:00.000Z');
    await expect(authority.revalidateReceipt(
      boundedAdmitted.receipt,
      catalog,
      'execution',
      fiveMinuteServicePrincipal.trustedContextDigest,
    )).resolves.toMatchObject({ allowed: true });
    // At +9m (past 8m grant expiry): DENIED with AUTHORIZATION_GRANT_EXPIRED.
    clock = new Date('2026-07-29T00:09:00.000Z');
    await expect(authority.revalidateReceipt(
      boundedAdmitted.receipt,
      catalog,
      'execution',
      fiveMinuteServicePrincipal.trustedContextDigest,
    )).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_EXPIRED' });
  });

  it('migrates pinned permission and grant meanings before a rolling catalog activates', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository);
    await authority.createRuntimePermission(permission);
    await seedAdministratorGrantAuthority(repository);
    const { maximumUses: _maximumUses, ...unboundedGrant } = grant;
    await authority.assignGrant(unboundedGrant);
    const secondGrant = {
      ...unboundedGrant,
      id: 'grant:publish-recurring',
      authorityRevision: 'authority-1',
    };
    await authority.assignGrant(secondGrant);
    const successor: ApplicationOperationCatalog = {
      ...catalog,
      revision: 'catalog-2',
      digest: 'sha256:catalog-2',
      state: 'staged',
      predecessor: catalog.revision,
      operations: [{ ...operation, version: '2' }],
    };
    const beforeMigration = await repository.snapshot();
    await expect(authority.migrateCatalogAuthority(
      catalog,
      { ...successor, operations: [] },
      'authority-invalid', [],
    )).rejects.toMatchObject({
      code: 'AUTHORITY_CATALOG_MIGRATION_INVALID',
    });
    expect(await repository.snapshot()).toEqual(beforeMigration);

    const migrated = await authority.migrateCatalogAuthority(
      catalog,
      successor,
      'authority-2', [],
    );

    expect(migrated.grants).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: grant.id,
        catalogRevision: successor.revision,
        authorityRevision: 'authority-2',
      }),
      expect.objectContaining({
        id: secondGrant.id,
        catalogRevision: successor.revision,
        authorityRevision: 'authority-2',
      }),
    ]));
    expect((await repository.snapshot()).permissions).toContainEqual(expect.objectContaining({
      id: permission.id,
      catalogRevision: successor.revision,
    }));
    expect(repository.catalogReferences(catalog.revision, 'grant')).toEqual([]);
    expect(repository.catalogReferences(successor.revision, 'grant')).toEqual([
      'grant:administrator:publish',
      grant.id,
      secondGrant.id,
    ]);
  });
});


describe('anonymous query authority', () => {
  it('authorizes only the exact opted-in query without grants, identity or tenant authority', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, { now: () => new Date('2026-09-09T00:00:00.000Z') });
    const revision = (await repository.snapshot()).revision;
    const publicQuery = { ...operation, kind: 'query' as const, authority: {
      ...operation.authority, classification: 'public' as const, anonymousAccess: true as const,
      grantable: false, delegable: false, transports: ['http' as const],
    } };
    const currentCatalog = { ...catalog, operations: [publicQuery] };
    const anonymous = {
      kind: 'anonymous' as const, id: 'anonymous:catalog', queryOperationId: publicQuery.id,
      inputDigest: 'sha256:input', audience: ['chirp-api'], trustedContextDigest: 'sha256:empty-context',
      catalogRevision: catalog.revision, authorityRevision: revision,
      admittedAt: '2026-09-09T00:00:00.000Z', expiresAt: '2026-09-09T00:01:00.000Z',
    };
    const request = { application: catalog.application, catalog: currentCatalog, operation: publicQuery,
      principal: anonymous, inputDigest: anonymous.inputDigest, trustedContextDigest: anonymous.trustedContextDigest,
      audience: 'chirp-api', transport: 'http' as const, target: { kind: 'all' as const } };
    expect((await authority.authorize(request as never)).allowed).toBe(false);
    const receipt = await authority.authorizeAnonymousQuery(request);
    expect(receipt).toMatchObject({ principal: anonymous, matchedGrantIds: [], matchedPermissionIds: [] });
    expect(receipt && 'identity' in receipt.principal).toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, inputDigest: 'different' })).resolves.toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, audience: 'other' })).resolves.toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, principal: { ...anonymous, roles: ['operator'] } as never })).resolves.toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, principal: { ...anonymous, principalScope: 'private-tenant' } as never })).resolves.toBe(false);
    const protectedQuery = { ...publicQuery, authority: { ...publicQuery.authority, anonymousAccess: undefined } };
    await expect(authority.authorizeAnonymousQuery({ ...request, catalog: { ...catalog, operations: [protectedQuery] } as never })).resolves.toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, catalog: { ...catalog, operations: [{ ...publicQuery, kind: 'workflow.start' }] } as never })).resolves.toBe(false);
    await expect(authority.authorizeAnonymousQuery({ ...request, principal: { ...anonymous, expiresAt: '2026-09-08T00:00:00.000Z' } })).resolves.toBe(false);
    // The operation's declared transports still bound anonymous reach.
    await expect(authority.authorizeAnonymousQuery({ ...request, transport: 'mcp' })).resolves.toBe(false);
    const mcpQuery = { ...publicQuery, authority: { ...publicQuery.authority, transports: ['http' as const, 'mcp' as const] } };
    await expect(authority.authorizeAnonymousQuery({
      ...request, transport: 'mcp', operation: mcpQuery, catalog: { ...currentCatalog, operations: [mcpQuery] },
    })).resolves.toMatchObject({ transport: 'mcp' });
    await expect(authority.authorizeAnonymousQuery({ ...request, transport: 'workflow' })).resolves.toBe(false);
  });

  it('authorizes concurrent anonymous queries via currentRevision without calling transaction(), snapshot(), or appendAudit()', async () => {
    let snapshotCalls = 0;
    let transactionCalls = 0;
    let auditCalls = 0;
    let currentRevisionCalls = 0;
    const base = new InMemoryApplicationAuthorityRepository();
    const repository: ApplicationAuthorityRepository = {
      snapshot: async () => { snapshotCalls += 1; return base.snapshot(); },
      currentRevision: async () => { currentRevisionCalls += 1; return (await base.snapshot()).revision; },
      putPermission: (record) => base.putPermission(record),
      putRole: (record) => base.putRole(record),
      putGrant: (record) => base.putGrant(record),
      putDelegation: (record) => base.putDelegation(record),
      putRequest: (record) => base.putRequest(record),
      putApproval: (record) => base.putApproval(record),
      putOutcome: (record) => base.putOutcome(record),
      putReservation: (record) => base.putReservation(record),
      putTombstone: (record) => base.putTombstone(record),
      appendAudit: async (event) => { auditCalls += 1; return base.appendAudit(event); },
      transaction: async (work) => { transactionCalls += 1; return base.transaction(work); },
    };
    const authority = new ApplicationAuthorityService(repository, { now: () => new Date('2026-09-09T00:00:00.000Z') });
    const publicQuery = { ...operation, kind: 'query' as const, authority: {
      ...operation.authority, classification: 'public' as const, anonymousAccess: true as const,
      grantable: false, delegable: false, transports: ['http' as const],
    } };
    const currentCatalog = { ...catalog, operations: [publicQuery] };
    const principals = await Promise.all(
      Array.from({ length: 8 }, () => authority.admitAnonymousQuery({
        catalog: currentCatalog,
        operationId: publicQuery.id,
        audience: 'chirp-api',
        inputDigest: 'sha256:input',
        trustedContextDigest: 'sha256:empty-context',
      })),
    );
    const receipts = await Promise.all(
      principals.map((principal) => authority.authorizeAnonymousQuery({
        application: catalog.application,
        catalog: currentCatalog,
        operation: publicQuery,
        principal,
        inputDigest: 'sha256:input',
        trustedContextDigest: 'sha256:empty-context',
        audience: 'chirp-api',
        transport: 'http',
        target: { kind: 'all' },
      })),
    );
    expect(receipts.every((receipt) => receipt !== false)).toBe(true);
    expect(currentRevisionCalls).toBe(16);
    expect(snapshotCalls).toBe(0);
    expect(transactionCalls).toBe(0);
    expect(auditCalls).toBe(0);
  });
});

describe('operator-bootstrap stale permission retirement and replacement migration', () => {
  const opA: ApplicationOperationDescriptor = {
    ...operation,
    id: 'archimancy://models/Widget/operations/keep-a',
    name: 'keep-a',
  };
  const opB: ApplicationOperationDescriptor = {
    ...operation,
    id: 'archimancy://models/Widget/operations/remove-b',
    name: 'remove-b',
  };
  const opC: ApplicationOperationDescriptor = {
    ...operation,
    id: 'archimancy://models/Widget/operations/add-c',
    name: 'add-c',
  };
  const applicationIdentity: ApplicationIdentityReference = {
    id: 'identity:neutral-app:application',
    kind: 'service',
    issuer: 'archimancy://neutral-app',
    subject: 'application-authority',
  };
  const operatorIdentity: ApplicationIdentityReference = {
    id: 'identity:neutral-app:operator',
    kind: 'human',
    issuer: 'https://identity.example.test',
    subject: 'operator-1',
  };
  const foreignIdentity: ApplicationIdentityReference = {
    id: 'identity:neutral-app:foreign',
    kind: 'human',
    issuer: 'https://identity.example.test',
    subject: 'foreign-1',
  };
  const roleId = 'role:neutral-app:application-operator';
  const bootstrap = {
    id: 'operator-bootstrap:https://identity.example.test:operator-1',
    roleId,
    identity: operatorIdentity,
    issuedBy: applicationIdentity,
    reason: 'Initial operator bootstrap.',
  };

  it('retires stale operator-bootstrap grants when an operation is removed without replaces, keeps A, grants C, and cleans up already-activated DBs', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    let auditCounter = 0;
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-12-06T22:50:00.000Z'),
      id: () => `neutral-audit-${++auditCounter}`,
    });
    const rev1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'neutral-app',
      revision: 'rev-1',
      digest: 'sha256:rev-1',
      state: 'active',
      operations: [opA, opB],
    };
    const permA1 = 'permission:neutral-app:role-application-operator-0:aaaa1111';
    const permB1 = 'permission:neutral-app:role-application-operator-1:bbbb2222';
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'neutral-app',
      revision: 'manifest-1',
      identities: [applicationIdentity, operatorIdentity],
      permissions: [
        { id: permA1, name: 'op-a', operationIds: [opA.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
        { id: permB1, name: 'op-b', operationIds: [opB.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
      ],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [permA1, permB1] }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    }, rev1.revision, []);

    const initialGrants = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(initialGrants.map((g) => g.permissionId).sort()).toEqual([permA1, permB1]);

    // Revision 2 removes opB (no `replaces`), keeps opA, and adds opC.
    const rev2: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'neutral-app',
      revision: 'rev-2',
      digest: 'sha256:rev-2',
      state: 'staged',
      predecessor: rev1.revision,
      operations: [opA, opC],
    };
    const permA2 = 'permission:neutral-app:role-application-operator-0:aaaa1111';
    const permC2 = 'permission:neutral-app:role-application-operator-1:cccc3333';
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'neutral-app',
      revision: 'manifest-2',
      identities: [applicationIdentity, operatorIdentity],
      permissions: [
        { id: permA2, name: 'op-a', operationIds: [opA.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
        { id: permC2, name: 'op-c', operationIds: [opC.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
      ],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [permA2, permC2] }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    }, rev2.revision, []);

    // Migrating rev1 -> rev2 must NOT throw ApplicationAuthorityError: grant for B is cleanly retired, A is kept, and C was expanded.
    const migrated = await authority.migrateCatalogAuthority(rev1, rev2, 'manifest-2', []);
    const grantA = migrated.grants.find((g) => g.permissionId === permA2);
    const grantB = migrated.grants.find((g) => g.permissionId === permB1);
    const grantC = migrated.grants.find((g) => g.permissionId === permC2);
    expect(grantA).toMatchObject({ catalogRevision: rev2.revision });
    expect(grantA?.revokedAt).toBeUndefined();
    expect(grantA?.retiredAt).toBeUndefined();
    expect(grantC).toMatchObject({ catalogRevision: rev2.revision });
    expect(grantC?.revokedAt).toBeUndefined();
    expect(grantB?.revokedAt).toBeDefined();
    expect(grantB?.retiredAt).toBeDefined();
    expect(repository.catalogReferences(rev1.revision, 'grant')).toEqual([]);
    expect([...repository.catalogReferences(rev2.revision, 'grant')].sort()).toEqual([grantA?.id, grantC?.id].sort());

    // Operator bootstrap still converges (keeps A and grants C), while foreign identities stay blocked.
    expect(await authority.bootstrapDeclaredRole({ ...bootstrap, identity: foreignIdentity }, foreignIdentity)).toEqual([]);
    const converged = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(converged.map((g) => g.permissionId).sort()).toEqual([permA2, permC2]);

    // Simulate an already-activated DB that still carries a stale operator-bootstrap grant for a removed permission.
    const staleGrant: ApplicationGrantRecord = {
      apiVersion: 'archimancy.grant/v1alpha1',
      id: `${bootstrap.id}:permission:neutral-app:role-application-operator-9:stale0000`,
      origin: 'runtime',
      identity: operatorIdentity,
      permissionId: 'permission:neutral-app:role-application-operator-9:stale0000',
      operationIds: [opB.id],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['neutral-api'],
      issuedBy: applicationIdentity,
      lifecycleOwner: `application-role-bootstrap:${roleId}`,
      reason: 'Stale pre-migration grant.',
      catalogRevision: 'rev-0',
      authorityRevision: 'manifest-0',
      createdAt: '2026-12-05T00:00:00.000Z',
    };
    await repository.putGrant(staleGrant);

    const activeRev2: ApplicationOperationCatalog = { ...rev2, state: 'active' };
    const cleaned = await authority.retireSupersededFrameworkRoleGrants(activeRev2);
    const retiredStale = cleaned.grants.find((g) => g.id === staleGrant.id);
    expect(retiredStale?.revokedAt).toBeDefined();
    expect(retiredStale?.retiredAt).toBeDefined();
    // Second call is a no-op fast path.
    const idempotent = await authority.retireSupersededFrameworkRoleGrants(activeRev2);
    expect(idempotent.grants.filter((g) => !g.revokedAt).map((g) => g.permissionId).sort()).toEqual([permA2, permC2]);
  });

  it('migrates operator-bootstrap grants across operation.replaces and keeps non-bootstrap ordinary grants fail-closed on removed operations', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    let auditCounter = 0;
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-12-06T22:50:00.000Z'),
      id: () => `neutral-replace-audit-${++auditCounter}`,
    });
    const opOld: ApplicationOperationDescriptor = {
      ...operation,
      id: 'archimancy://http/get-items-v1',
      name: 'get-items-v1',
    };
    const opNew: ApplicationOperationDescriptor = {
      ...operation,
      id: 'archimancy://http/get-items-v2',
      name: 'get-items-v2',
      replaces: {
        operationId: opOld.id,
        compatible: true,
        migration: 'explicit-replacement',
      },
    };
    const rev1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'neutral-app',
      revision: 'rev-1',
      digest: 'sha256:rev-1',
      state: 'active',
      operations: [opOld, opB],
    };
    const oldPermId = 'permission:neutral-app:role-application-operator-0:oldhash1111';
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'neutral-app',
      revision: 'manifest-1',
      identities: [applicationIdentity, operatorIdentity],
      permissions: [
        { id: oldPermId, name: 'op-old', operationIds: [opOld.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
      ],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [oldPermId] }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    }, rev1.revision, []);
    const [bootstrapGrant] = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(bootstrapGrant?.permissionId).toBe(oldPermId);

    // Revision 2 replaces opOld -> opNew (changing the compiler permission hash) and removes opB.
    const rev2: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'neutral-app',
      revision: 'rev-2',
      digest: 'sha256:rev-2',
      state: 'staged',
      predecessor: rev1.revision,
      operations: [opNew],
    };
    const newPermId = 'permission:neutral-app:role-application-operator-0:newhash2222';
    await authority.reconcileStaticAuthorityManifest({
      apiVersion: 'archimancy.authorityManifest/v1alpha1',
      application: 'neutral-app',
      revision: 'manifest-2',
      identities: [applicationIdentity, operatorIdentity],
      permissions: [
        { id: newPermId, name: 'op-new', operationIds: [opNew.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false },
      ],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [newPermId] }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    }, rev2.revision, []);

    const migrated = await authority.migrateCatalogAuthority(rev1, rev2, 'manifest-2', []);
    const migratedBootstrap = migrated.grants.find((g) => g.id === bootstrapGrant?.id);
    expect(migratedBootstrap).toMatchObject({
      permissionId: newPermId,
      operationIds: [opNew.id],
      catalogRevision: rev2.revision,
    });
    expect(migratedBootstrap?.revokedAt).toBeUndefined();

    // Non-bootstrap custom runtime grant referencing a removed operation MUST still fail closed.
    const customGrant: ApplicationGrantRecord = {
      apiVersion: 'archimancy.grant/v1alpha1',
      id: 'grant:neutral-app:custom-non-bootstrap',
      origin: 'runtime',
      identity: operatorIdentity,
      operationIds: [opB.id],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['neutral-api'],
      issuedBy: applicationIdentity,
      catalogRevision: rev1.revision,
      authorityRevision: 'manifest-1',
      createdAt: '2026-12-06T22:50:00.000Z',
    };
    await repository.putGrant(customGrant);
    await expect(authority.migrateCatalogAuthority(rev1, rev2, 'manifest-3', [])).rejects.toMatchObject({
      code: 'AUTHORITY_CATALOG_MIGRATION_INVALID',
    });
  });

  it('keeps a declared role lease on an operation whose schema changed when the reconciled role still grants it, and keeps ordinary grants strict', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    let auditCounter = 0;
    const authority = new ApplicationAuthorityService(repository, {
      now: () => new Date('2026-12-11T05:00:00.000Z'),
      id: () => `neutral-audit-${++auditCounter}`,
    });
    // The same operation id with a widened input (for example one more accepted value): an incompatible change.
    const widenedA: ApplicationOperationDescriptor = { ...opA, input: { digest: 'sha256:input-widened', schema: { type: 'object' } } };
    const rev1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-app', revision: 'rev-1', digest: 'sha256:rev-1',
      state: 'active', operations: [opA],
    };
    const rev2: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-app', revision: 'rev-2', digest: 'sha256:rev-2',
      state: 'staged', predecessor: rev1.revision, operations: [widenedA],
    };
    expect(compareApplicationOperationCatalogs(rev1, rev2).changes).toEqual([
      expect.objectContaining({ operationId: opA.id, kind: 'incompatible' })]);
    const manifest = (revision: string, permissionId: string) => ({
      apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
      application: 'neutral-app',
      revision,
      identities: [applicationIdentity, operatorIdentity],
      permissions: [{ id: permissionId, name: 'op-a', operationIds: [opA.id], scope: { kind: 'all' as const }, transports: ['direct' as const], audiences: ['neutral-api'], grantable: false }],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [permissionId] }],
      grants: [],
      roleBootstraps: [bootstrap],
      outcomes: [],
    });
    const permA1 = 'permission:neutral-app:role-application-operator-0:aaaa1111';
    const permA2 = 'permission:neutral-app:role-application-operator-0:aaaa2222';
    await authority.reconcileStaticAuthorityManifest(manifest('manifest-1', permA1), rev1.revision, []);
    const [lease] = await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    expect(lease).toMatchObject({ permissionId: permA1, operationIds: [opA.id] });

    // The redeclared role (reconciled to rev-2 before migration) still grants the operation, so its lease follows it.
    await authority.reconcileStaticAuthorityManifest(manifest('manifest-2', permA2), rev2.revision, []);
    const migrated = await authority.migrateCatalogAuthority(rev1, rev2, 'manifest-2', []);
    const followed = migrated.grants.find((grant) => grant.id === lease?.id);
    expect(followed).toMatchObject({ permissionId: permA2, operationIds: [opA.id], catalogRevision: rev2.revision });
    expect(followed?.revokedAt).toBeUndefined();

    // An ordinary runtime grant on the changed operation still needs an explicit compatible replacement.
    await repository.putGrant({
      apiVersion: 'archimancy.grant/v1alpha1',
      id: 'grant:neutral-app:custom-on-changed-operation',
      origin: 'runtime',
      identity: operatorIdentity,
      operationIds: [opA.id],
      scope: { kind: 'all' },
      transports: ['direct'],
      audiences: ['neutral-api'],
      issuedBy: applicationIdentity,
      catalogRevision: rev1.revision,
      authorityRevision: 'manifest-1',
      createdAt: '2026-12-11T05:00:00.000Z',
    });
    await expect(authority.migrateCatalogAuthority(rev1, rev2, 'manifest-3', [])).rejects.toMatchObject({
      code: 'AUTHORITY_CATALOG_MIGRATION_INVALID',
    });
  });

  it('keeps a declared role lease strict on a changed operation the reconciled role no longer grants', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, { now: () => new Date('2026-12-11T05:00:00.000Z') });
    const widenedA: ApplicationOperationDescriptor = { ...opA, input: { digest: 'sha256:input-widened', schema: { type: 'object' } } };
    const rev1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-app', revision: 'rev-1', digest: 'sha256:rev-1',
      state: 'active', operations: [opA, opC],
    };
    const rev2: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-app', revision: 'rev-2', digest: 'sha256:rev-2',
      state: 'staged', predecessor: rev1.revision, operations: [widenedA, opC],
    };
    const permAC = 'permission:neutral-app:role-application-operator-0:acac1111';
    const permC = 'permission:neutral-app:role-application-operator-0:cccc1111';
    const base = { apiVersion: 'archimancy.authorityManifest/v1alpha1' as const, application: 'neutral-app',
      identities: [applicationIdentity, operatorIdentity], grants: [], roleBootstraps: [bootstrap], outcomes: [] };
    await authority.reconcileStaticAuthorityManifest({ ...base, revision: 'manifest-1',
      permissions: [{ id: permAC, name: 'op-ac', operationIds: [opA.id, opC.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false }],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [permAC] }] }, rev1.revision, []);
    await authority.bootstrapDeclaredRole(bootstrap, operatorIdentity);
    await authority.reconcileStaticAuthorityManifest({ ...base, revision: 'manifest-2',
      permissions: [{ id: permC, name: 'op-c', operationIds: [opC.id], scope: { kind: 'all' }, transports: ['direct'], audiences: ['neutral-api'], grantable: false }],
      roles: [{ id: roleId, name: 'application-operator', permissionIds: [permC] }] }, rev2.revision, []);
    await expect(authority.migrateCatalogAuthority(rev1, rev2, 'manifest-2', [])).rejects.toMatchObject({
      code: 'AUTHORITY_CATALOG_MIGRATION_INVALID',
    });
  });

  it('serializes read-only authorize and grantedRolesForIdentity when a repository lacks readOnlyTransaction', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository, { now: () => new Date('2026-12-11T05:00:00.000Z') });
    const queryOp: ApplicationOperationDescriptor = {
      ...opA,
      id: 'archimancy://neutral-app/items/list',
      name: 'listItems',
      kind: 'query',
      transports: [{ transport: 'http', id: 'listItems' }],
      authority: { ...opA.authority, transports: ['http'] },
    };
    const rev1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'neutral-app',
      revision: 'rev-1',
      digest: 'sha256:rev-1',
      state: 'active',
      operations: [queryOp],
    };
    await repository.putPermission({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm:list',
      name: 'list',
      origin: 'application',
      operationIds: [queryOp.id],
      scope: { kind: 'all' },
      catalogRevision: rev1.revision,
      grantable: true,
      createdAt: '2026-12-11T05:00:00.000Z',
    });
    await repository.putRole({
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role:reader',
      name: 'reader',
      origin: 'application',
      permissionIds: ['perm:list'],
      createdAt: '2026-12-11T05:00:00.000Z',
    });

    // Hold an in-flight repository transaction that writes an uncommitted grant and then rolls back.
    let releaseTx!: () => void;
    let txEntered!: () => void;
    const entered = new Promise<void>((resolve) => { txEntered = resolve; });
    const inFlightTx = repository.transaction(async () => {
      await repository.putGrant({
        apiVersion: 'archimancy.grant/v1alpha1',
        id: 'grant:uncommitted',
        origin: 'runtime',
        identity: operatorIdentity,
        permissionId: 'perm:list',
        operationIds: [queryOp.id],
        scope: { kind: 'all' },
        audiences: ['neutral-api'],
        transports: ['http'],
        issuedBy: applicationIdentity,
        canGrant: false,
        catalogRevision: rev1.revision,
        authorityRevision: '1',
        createdAt: '2026-12-11T05:00:00.000Z',
      });
      txEntered();
      await new Promise<void>((resolve) => { releaseTx = resolve; });
      throw new Error('rollback uncommitted grant');
    });
    await entered;

    const rolesPromise = authority.grantedRolesForIdentity(operatorIdentity);
    const authorizePromise = authority.authorize({
      application: 'neutral-app',
      catalog: rev1,
      operation: queryOp,
      principal: {
        id: 'operator',
        identity: operatorIdentity,
        kind: 'human',
        authenticationMethod: 'bearer',
        audience: ['neutral-api'],
        trustedContextDigest: 'sha256:ctx',
        catalogRevision: rev1.revision,
        authorityRevision: '0',
        admittedAt: '2026-12-11T05:00:00.000Z',
      },
      target: { kind: 'all' },
      audience: 'neutral-api',
      transport: 'http',
      inputDigest: 'sha256:in',
      trustedContextDigest: 'sha256:ctx',
    });

    releaseTx();
    await expect(inFlightTx).rejects.toThrow('rollback uncommitted grant');
    await expect(rolesPromise).resolves.toEqual([]);
    await expect(authorizePromise).resolves.toMatchObject({ allowed: false });
  });
});
