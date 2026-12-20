// Neutral regression: a deploy reconciles the application's declared authority to the new catalog revision while the
// previous revision is still serving and draining. Reconcile used to rewrite each declared grant in place with the new
// revision, so every request and receipt of the draining revision found no grant. Now a draining revision keeps its own
// authority, narrowed by every later declaration: a removal reaches every live revision at once, an addition only the
// new one, and the drain ends when that catalog retires.
import type {
  ApplicationAuthorizationReceipt,
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
  ApplicationPrincipal,
  ApplicationScopeExpression,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '../src/index.js';

const application = 'ledger';
const worker: ApplicationIdentityReference = { id: 'identity:ledger:service:worker', kind: 'service', issuer: 'archimancy://ledger', subject: 'worker' };
const administrator: ApplicationIdentityReference = { id: 'identity:ledger:administrator', kind: 'human', issuer: 'archimancy://ledger', subject: 'administrator' };
const applicationIdentity: ApplicationIdentityReference = { id: 'identity:ledger:application', kind: 'service', issuer: 'archimancy://ledger', subject: 'application-authority' };

function operation(name: string): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: `archimancy://models/Entry/operations/${name}`,
    version: '1',
    name,
    kind: 'model.operation',
    input: { digest: 'sha256:input', schema: { type: 'object' } },
    output: { digest: 'sha256:output', schema: { type: 'object' } },
    errors: {},
    authority: {
      classification: 'runtime-grantable', grantable: true, delegable: false,
      checks: ['enqueue', 'execution', 'pre-commit'], defaultScope: { kind: 'all' },
      audiences: ['ledger-api'], transports: ['direct'],
    },
    transports: [],
    placement: { nodeId: `command-handler.${name}`, runtime: 'command-processor' },
  };
}
const create = operation('create');
const archive = operation('archive');

function catalog(revision: string, state: ApplicationOperationCatalog['state']): ApplicationOperationCatalog {
  return { apiVersion: 'archimancy.operationCatalog/v1alpha1', application, revision, digest: `sha256:${revision}`, state, operations: [create, archive] };
}

const ownBook: ApplicationScopeExpression = { kind: 'compare', field: 'book', operator: 'eq', value: { kind: 'literal', value: 'own' } };
const grantId = 'grant:ledger:worker:entries';

function manifest(revision: string, grant?: { readonly operationIds: readonly ApplicationOperationId[]; readonly scope: ApplicationScopeExpression }): ApplicationStaticAuthorityManifest {
  return {
    apiVersion: 'archimancy.authorityManifest/v1alpha1',
    application,
    revision,
    identities: [applicationIdentity, worker],
    permissions: [],
    roles: [],
    grants: grant ? [{ id: grantId, identity: worker, operationIds: grant.operationIds, scope: grant.scope,
      audiences: ['ledger-api'], transports: ['direct'], issuedBy: applicationIdentity }] : [],
    outcomes: [],
  };
}

function principal(revision: string): ApplicationPrincipal {
  return {
    id: `principal:worker:${revision}`, identity: worker, kind: 'service', authenticationMethod: 'workload-identity',
    audience: ['ledger-api'], trustedContextDigest: 'sha256:context', catalogRevision: revision,
    authorityRevision: 'authority', admittedAt: '2026-12-12T00:00:00.000Z',
  };
}

async function setup() {
  const repository = new InMemoryApplicationAuthorityRepository();
  const service = new ApplicationAuthorityService(repository, {
    now: () => new Date('2026-12-12T00:00:00.000Z'),
  });
  // Revision A is declared and active: the worker may create and archive entries anywhere.
  await service.reconcileStaticAuthorityManifest(manifest('manifest-a', { operationIds: [create.id], scope: { kind: 'all' } }), 'catalog-a', ['catalog-a']);
  const authorize = (served: ApplicationOperationCatalog, operationDescriptor: ApplicationOperationDescriptor, book = 'other',
    authorizationUse: 'invoke' | 'result-read' = 'invoke') =>
    service.authorize({
      authorizationUse, application, catalog: served, operation: operationDescriptor, principal: principal(served.revision),
      target: { kind: 'compare', field: 'book', operator: 'eq', value: { kind: 'literal', value: book } },
      audience: 'ledger-api', transport: 'direct', inputDigest: `sha256:${book}`, trustedContextDigest: 'sha256:context',
    });
  const receipt = async (served: ApplicationOperationCatalog, book = 'other'): Promise<ApplicationAuthorizationReceipt> => {
    const result = await authorize(served, create, book);
    if (!result.allowed) throw new Error(`expected an allowed authorization, got ${result.code}`);
    return result.receipt;
  };
  const revalidate = (issued: ApplicationAuthorizationReceipt, served: ApplicationOperationCatalog) =>
    service.revalidateReceipt(issued, served, 'pre-commit', 'sha256:context');
  return { repository, service, authorize, receipt, revalidate };
}

describe('authority of a draining catalog revision', () => {
  it('keeps serving a draining revision after the next revision is reconciled, until its catalog retires', async () => {
    const { repository, service, authorize, receipt, revalidate } = await setup();
    const issuedOnA = await receipt(catalog('catalog-a', 'active'));
    // The deploy of B reconciles while A is still active, then activates B; A drains.
    await service.reconcileStaticAuthorityManifest(manifest('manifest-b', { operationIds: [create.id], scope: { kind: 'all' } }), 'catalog-b', ['catalog-a']);
    await expect(revalidate(issuedOnA, catalog('catalog-a', 'active'))).resolves.toMatchObject({ allowed: true });
    await expect(authorize(catalog('catalog-a', 'draining'), create)).resolves.toMatchObject({ allowed: true });
    await expect(revalidate(issuedOnA, catalog('catalog-a', 'draining'))).resolves.toMatchObject({ allowed: true });
    await expect(authorize(catalog('catalog-b', 'active'), create)).resolves.toMatchObject({ allowed: true });
    // When A retires its drain ends, and the next reconcile drops what the grant kept for it.
    await expect(authorize(catalog('catalog-a', 'retired'), create)).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_CATALOG_INACTIVE' });
    await expect(revalidate(issuedOnA, catalog('catalog-a', 'retired'))).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_CATALOG_INACTIVE' });
    await service.reconcileStaticAuthorityManifest(manifest('manifest-c', { operationIds: [create.id], scope: { kind: 'all' } }), 'catalog-c', ['catalog-b']);
    const stored = (await repository.snapshot()).grants.find((grant) => grant.id === grantId);
    expect(stored?.catalogRevision).toBe('catalog-c');
    expect(stored?.priorRevisions?.map((prior) => prior.catalogRevision)).toEqual(['catalog-b']);
  });

  it('ends a grant on the draining revision at once when a person revokes it', async () => {
    const { service, authorize, receipt, revalidate } = await setup();
    const issuedOnA = await receipt(catalog('catalog-a', 'active'));
    await service.reconcileStaticAuthorityManifest(manifest('manifest-b', { operationIds: [create.id], scope: { kind: 'all' } }), 'catalog-b', ['catalog-a']);
    await service.revokeGrant(grantId, 'Withdrawn while the previous revision drains.');
    await expect(authorize(catalog('catalog-a', 'draining'), create)).resolves.toMatchObject({ allowed: false });
    await expect(revalidate(issuedOnA, catalog('catalog-a', 'draining'))).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
    await expect(authorize(catalog('catalog-b', 'active'), create)).resolves.toMatchObject({ allowed: false });
  });

  it('ends a grant on the draining revision when the next declaration drops it', async () => {
    const { service, authorize, receipt, revalidate } = await setup();
    const issuedOnA = await receipt(catalog('catalog-a', 'active'));
    await service.reconcileStaticAuthorityManifest(manifest('manifest-b'), 'catalog-b', ['catalog-a']);
    await expect(authorize(catalog('catalog-a', 'draining'), create)).resolves.toMatchObject({ allowed: false });
    await expect(revalidate(issuedOnA, catalog('catalog-a', 'draining'))).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
  });

  it('narrows the draining revision with a narrowed scope, and adds new operations to the new revision only', async () => {
    // Scope is proved where the model decides it: a read of a result must be provably within the grant's scope.
    const { service, authorize } = await setup();
    const drainingA = catalog('catalog-a', 'draining');
    await expect(authorize(catalog('catalog-a', 'active'), create, 'other', 'result-read')).resolves.toMatchObject({ allowed: true });
    await service.reconcileStaticAuthorityManifest(manifest('manifest-b', { operationIds: [create.id, archive.id], scope: ownBook }), 'catalog-b', ['catalog-a']);
    await expect(authorize(drainingA, create, 'other', 'result-read')).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_SCOPE_EMPTY' });
    await expect(authorize(drainingA, create, 'own', 'result-read')).resolves.toMatchObject({ allowed: true });
    await expect(authorize(drainingA, create, 'own')).resolves.toMatchObject({ allowed: true });
    // archive was added by B's declaration; A never declared it.
    await expect(authorize(drainingA, archive, 'own')).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
    await expect(authorize(catalog('catalog-b', 'active'), archive, 'own')).resolves.toMatchObject({ allowed: true });
    // A later declaration that widens again does not widen the draining revision back.
    await service.reconcileStaticAuthorityManifest(manifest('manifest-c', { operationIds: [create.id], scope: { kind: 'all' } }), 'catalog-c', ['catalog-a', 'catalog-b']);
    await expect(authorize(drainingA, create, 'other', 'result-read')).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_SCOPE_EMPTY' });
    await expect(authorize(drainingA, create, 'own', 'result-read')).resolves.toMatchObject({ allowed: true });
    await expect(authorize(catalog('catalog-b', 'draining'), create, 'other', 'result-read')).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_SCOPE_EMPTY' });
  });

  it('withdraws an operation from the draining revision when an edit outside reconcile removes it', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const service = new ApplicationAuthorityService(repository, { now: () => new Date('2026-12-12T00:00:00.000Z') });
    const permissionId = 'permission:ledger:writer';
    const writerManifest = (revision: string): ApplicationStaticAuthorityManifest => ({
      ...manifest(revision),
      permissions: [{ id: permissionId, name: 'writer', operationIds: [create.id, archive.id], scope: { kind: 'all' },
        audiences: ['ledger-api'], transports: ['direct'], grantable: false }],
      roles: [{ id: 'role:ledger:writer', name: 'writer', permissionIds: [permissionId] }],
    });
    await service.reconcileStaticAuthorityManifest(writerManifest('manifest-a'), 'catalog-a', ['catalog-a']);
    await service.reconcileStaticAuthorityManifest(writerManifest('manifest-b'), 'catalog-b', ['catalog-a']);
    const drainingA = catalog('catalog-a', 'draining');
    const authorizeAsWriter = (operationDescriptor: ApplicationOperationDescriptor) => service.authorize({
      application, catalog: drainingA, operation: operationDescriptor, principal: { ...principal('catalog-a'), roles: ['writer'] },
      target: { kind: 'all' }, audience: 'ledger-api', transport: 'direct', inputDigest: 'sha256:writer', trustedContextDigest: 'sha256:context',
    });
    await expect(authorizeAsWriter(archive)).resolves.toMatchObject({ allowed: true });
    // An edit that keeps the record's draining authority but removes archive from it.
    const current = (await repository.snapshot()).permissions.find((permission) => permission.id === permissionId);
    if (!current) throw new Error('expected the declared permission');
    expect(current.priorRevisions?.map((prior) => prior.catalogRevision)).toEqual(['catalog-a']);
    await service.reconcileApplicationPermissions('manifest-b', [{ ...current, operationIds: [create.id] }]);
    await expect(authorizeAsWriter(archive)).resolves.toMatchObject({ allowed: false });
    await expect(authorizeAsWriter(create)).resolves.toMatchObject({ allowed: true });
  });

  it('keeps an operation a catalog migration replaced on the draining revision, under its old id', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const service = new ApplicationAuthorityService(repository, { now: () => new Date('2026-12-12T00:00:00.000Z') });
    const settle: ApplicationOperationDescriptor = { ...operation('settle'), replaces: { operationId: create.id, compatible: true, migration: 'explicit-replacement' } };
    const catalogA = catalog('catalog-a', 'active');
    const catalogB: ApplicationOperationCatalog = { ...catalog('catalog-b', 'staged'), operations: [settle, archive] };
    // A runtime grant a person assigned on A (seeded directly: how it was assigned is not under test).
    await repository.putPermission({ apiVersion: 'archimancy.permission/v1alpha1', id: 'permission:ledger:runtime-create', name: 'create',
      origin: 'runtime', catalogRevision: 'catalog-a', operationIds: [create.id], scope: { kind: 'all' }, grantable: true, createdAt: '2026-12-12T00:00:00.000Z' });
    await repository.putGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:ledger:issuer', origin: 'application', identity: administrator,
      permissionId: 'permission:ledger:runtime-create', operationIds: [create.id], scope: { kind: 'all' }, issuedBy: applicationIdentity, canGrant: true,
      catalogRevision: 'catalog-a', authorityRevision: 'authority', createdAt: '2026-12-12T00:00:00.000Z' });
    await repository.putGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:ledger:runtime-create', origin: 'runtime', identity: worker,
      permissionId: 'permission:ledger:runtime-create', operationIds: [create.id], scope: { kind: 'all' }, audiences: ['ledger-api'], transports: ['direct'],
      issuedBy: administrator, catalogRevision: 'catalog-a', authorityRevision: 'authority', createdAt: '2026-12-12T00:00:00.000Z' });
    await service.migrateCatalogAuthority(catalogA, catalogB, 'authority-b', ['catalog-a']);
    const stored = (await repository.snapshot()).grants.find((grant) => grant.id === 'grant:ledger:runtime-create');
    expect(stored).toMatchObject({ catalogRevision: 'catalog-b', operationIds: [settle.id],
      priorRevisions: [{ catalogRevision: 'catalog-a', operationIds: [create.id], operationSuccessors: { [create.id]: settle.id } }] });
    const authorizeOn = (served: ApplicationOperationCatalog, operationDescriptor: ApplicationOperationDescriptor) => service.authorize({
      application, catalog: served, operation: operationDescriptor, principal: principal(served.revision),
      target: { kind: 'all' }, audience: 'ledger-api', transport: 'direct', inputDigest: 'sha256:runtime', trustedContextDigest: 'sha256:context',
    });
    await expect(authorizeOn(catalog('catalog-a', 'draining'), create)).resolves.toMatchObject({ allowed: true });
    await expect(authorizeOn({ ...catalogB, state: 'active' }, settle)).resolves.toMatchObject({ allowed: true });
  });
});
