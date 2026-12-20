import type { ApplicationGrantRecord, ApplicationOperationCatalog, ApplicationOperationDescriptor,
  ApplicationPermissionRecord, ApplicationPrincipal } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '../src/index.js';

const operation: ApplicationOperationDescriptor = {
  apiVersion: 'archimancy.operation/v1alpha1', id: 'archimancy://receipt-role/Entry/edit', version: 'v1', name: 'edit', kind: 'model.operation',
  input: { digest: 'sha256:input', schema: {} }, output: { digest: 'sha256:output', schema: {} }, errors: {}, transports: [],
  authority: { classification: 'assigned', grantable: false, delegable: false, checks: ['pre-commit', 'result-read'],
    defaultScope: { kind: 'all' }, audiences: ['test'], transports: ['http'] },
  placement: { nodeId: 'Entry.edit', runtime: 'command-processor' },
};
const otherOperation = { ...operation, id: 'archimancy://receipt-role/Entry/other' as const, name: 'other' };
const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'test',
  revision: 'catalog-v1', digest: 'sha256:catalog', state: 'active', operations: [operation, otherOperation] };
const identity = { id: 'identity:owner', kind: 'human' as const, issuer: 'test', subject: 'owner' };
const issuer = { id: 'identity:authority', kind: 'service' as const, issuer: 'test', subject: 'authority' };
const principal: ApplicationPrincipal = { id: 'owner', kind: 'human', identity, roles: ['member'], authenticationMethod: 'test',
  audience: ['test'], catalogRevision: catalog.revision, authorityRevision: '0', trustedContextDigest: 'sha256:context',
  admittedAt: '2026-10-08T00:00:00Z' };
const target = (id: string) => ({ kind: 'target' as const, model: 'Entry', identity: { id } });
const request = { application: 'test', catalog, operation, principal, target: target('one'), audience: 'test',
  transport: 'http' as const, inputDigest: 'sha256:input', trustedContextDigest: principal.trustedContextDigest };
async function fixture(use?: 'invoke' | 'result-read') {
  const repository = new InMemoryApplicationAuthorityRepository();
  const permission: ApplicationPermissionRecord = { apiVersion: 'archimancy.permission/v1alpha1', id: 'permission:member', name: 'member',
    origin: 'application', catalogRevision: catalog.revision, operationIds: [operation.id, otherOperation.id],
    scope: { kind: 'all' }, grantable: false, createdAt: '2026-10-08T00:00:00Z', ...(use ? { authorizationUse: use } : {}) };
  await repository.putPermission(permission);
  await repository.putRole({ apiVersion: 'archimancy.role/v1alpha1', id: 'role:member', name: 'member', origin: 'application',
    permissionIds: [permission.id], createdAt: '2026-10-08T00:00:00Z' });
  return { repository, permission, authority: new ApplicationAuthorityService(repository) };
}
function readerGrant(permissionId: string): ApplicationGrantRecord {
  return { apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:reader', origin: 'application', identity, issuedBy: issuer,
    permissionId, authorizationUse: 'result-read', operationIds: [operation.id], scope: target('one'),
    catalogRevision: catalog.revision, authorityRevision: '0', createdAt: '2026-10-08T00:00:00Z' };
}

describe('role permission lookup compatibility and exact reader scope', () => {
  it('preserves trusted invocation-role new-write eligibility without requiring an extra reader grant', async () => {
    for (const purpose of [undefined, 'invoke'] as const) {
      const f = await fixture(purpose);
      expect((await f.repository.snapshot()).grants).toEqual([]);
      await expect(f.authority.authorize(request)).resolves.toMatchObject({ allowed: true });
      await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
      // A genuine current invocation grant is stronger than a reader grant;
      // its exact backing is retained, rather than trusting the role string.
      await f.authority.assignGrant({ ...readerGrant(f.permission.id), authorizationUse: 'invoke' });
      const lookup = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
      expect(lookup).toMatchObject({ allowed: true, receipt: { authorizationUse: 'result-read',
        matchedPermissionIds: ['permission:member'], matchedGrantIds: ['grant:reader'] } });
      if (!lookup.allowed) throw new Error('Missing lookup receipt');
      await expect(f.authority.revalidateReceipt(lookup.receipt, catalog, 'pre-commit', principal.trustedContextDigest))
        .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_OPERATION_MISMATCH' });
    }
  });

  it('cannot widen a scoped reader grant through a broad reader role permission', async () => {
    const f = await fixture('result-read');
    await f.authority.assignGrant(readerGrant(f.permission.id));
    const own = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
    expect(own).toMatchObject({ allowed: true, receipt: { matchedGrantIds: ['grant:reader'] } });
    await expect(f.authority.authorize({ ...request, target: target('two'), authorizationUse: 'result-read' }))
      .resolves.toMatchObject({ allowed: false });
    await expect(f.authority.authorize(request)).resolves.toMatchObject({ allowed: false });
  });

  it('requires the backing reader grant to match operation, audience and transport', async () => {
    for (const change of [{ operationIds: [otherOperation.id] }, { audiences: ['other'] }, { transports: ['direct' as const] }]) {
      const f = await fixture('result-read');
      await f.authority.assignGrant({ ...readerGrant(f.permission.id), ...change });
      await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
    }
  });

  it('does not reuse a historical catalog reader grant through a current role', async () => {
    const f = await fixture('result-read');
    // Deliberate retained authority-state fixture: an old grant can coexist
    // with the current permission/catalog while its rollout is being reconciled.
    await f.repository.putGrant({ ...readerGrant(f.permission.id), catalogRevision: 'catalog-old' });
    await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
  });

  it('pins the actual reader backing grant in the lookup receipt for revocation checks', async () => {
    const f = await fixture('result-read');
    const grant = readerGrant(f.permission.id);
    await f.authority.assignGrant(grant);
    const lookup = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
    if (!lookup.allowed) throw new Error('Missing lookup receipt');
    expect(lookup.receipt.matchedGrantIds).toContain(grant.id);
    await f.repository.putGrant({ ...grant, revokedAt: '2026-10-08T00:00:01Z' });
    await expect(f.authority.revalidateReceipt(lookup.receipt, catalog, 'result-read', principal.trustedContextDigest))
      .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
  });
});

// Append to packages/operations/test/receipt-read-role-scope.vertical.test.ts.
// Uses its existing fixture/request/principal/target/readerGrant helpers.
it.each(['invoke', 'result-read'] as const)('proves exact target for a %s grant used as reader eligibility', async use => {
  const f = await fixture(use);
  await f.authority.assignGrant({ ...readerGrant(f.permission.id), authorizationUse: use });
  const caller = { ...principal, roles: [] };
  const own = await f.authority.authorize({ ...request, principal: caller, authorizationUse: 'result-read' });
  expect(own.allowed).toBe(true);
  await expect(f.authority.authorize({ ...request, principal: caller, target: target('two'), authorizationUse: 'result-read' }))
    .resolves.toMatchObject({ allowed: false });
  // A supplied evidence conjunction cannot launder another concrete target.
  await expect(f.authority.authorize({ ...request, principal: caller, target: target('two'), scopeEvidence: [target('one')], authorizationUse: 'result-read' }))
    .resolves.toMatchObject({ allowed: false });
  if (!own.allowed) throw new Error('Missing own reader receipt');
  await expect(f.authority.revalidateReceipt({ ...own.receipt, target: target('two') }, catalog, 'result-read', caller.trustedContextDigest))
    .resolves.toMatchObject({ allowed: false });
  if (use === 'invoke') await expect(f.authority.authorize({ ...request, principal: caller })).resolves.toMatchObject({ allowed: true });
});

it('requires current backing for a scoped invocation role used as independent lookup', async () => {
  const f = await fixture('invoke');
  await f.repository.putPermission({ ...f.permission, scope: target('one') });
  await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
  await f.authority.assignGrant({ ...readerGrant(f.permission.id), authorizationUse: 'invoke' });
  await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: true });
  await expect(f.authority.authorize({ ...request, target: target('two'), authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
  await expect(f.authority.authorize(request)).resolves.toMatchObject({ allowed: true });
});

it('checks tightened current permission scope as well as a retained reader grant scope', async () => {
  const f = await fixture('result-read');
  await f.authority.assignGrant(readerGrant(f.permission.id));
  const own = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
  expect(own.allowed).toBe(true);
  await f.repository.putPermission({ ...f.permission, scope: target('two') });
  await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
  if (!own.allowed) throw new Error('Missing original reader receipt');
  await expect(f.authority.revalidateReceipt(own.receipt, catalog, 'result-read', principal.trustedContextDigest)).resolves.toMatchObject({ allowed: false });
});


it('does not reuse a stale invocation-role claim after its backing grant is revoked during a wait', async () => {
  const f = await fixture('invoke');
  const backing = { ...readerGrant(f.permission.id), authorizationUse: 'invoke' as const };
  await f.authority.assignGrant(backing);
  const own = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
  if (!own.allowed) throw new Error('Missing current-backed reader receipt');
  await f.repository.putGrant({ ...backing, revokedAt: '2026-10-08T00:00:01Z' });
  await expect(f.authority.revalidateReceipt(own.receipt, catalog, 'result-read', principal.trustedContextDigest))
    .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
  await expect(f.authority.authorize({ ...request, authorizationUse: 'result-read' })).resolves.toMatchObject({ allowed: false });
});
