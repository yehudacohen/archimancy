import type { ApplicationGrantRecord, ApplicationOperationCatalog, ApplicationOperationDescriptor,
  ApplicationPermissionRecord, ApplicationPrincipal, ApplicationStaticAuthorityManifest } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '../src/index.js';

const operation: ApplicationOperationDescriptor = {
  apiVersion: 'archimancy.operation/v1alpha1', id: 'archimancy://test/entry/edit', version: 'v1', name: 'edit', kind: 'model.operation',
  input: { digest: 'sha256:input', schema: {} }, output: { digest: 'sha256:output', schema: {} }, errors: {}, transports: [],
  authority: { classification: 'assigned', grantable: false, delegable: false,
    checks: ['admission', 'pre-commit'], defaultScope: { kind: 'all' }, audiences: ['test'], transports: ['http'] },
  placement: { nodeId: 'entry.edit', runtime: 'command-processor' },
};
const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1',
  application: 'test', revision: 'catalog-v1', digest: 'sha256:catalog', state: 'active', operations: [operation] };
const identity = { id: 'identity:owner', kind: 'human' as const, issuer: 'test', subject: 'owner' };
const issuer = { id: 'identity:authority', kind: 'service' as const, issuer: 'test', subject: 'authority' };
const principal: ApplicationPrincipal = { id: 'owner', kind: 'human', identity, authenticationMethod: 'test',
  audience: ['test'], catalogRevision: catalog.revision, authorityRevision: '0', trustedContextDigest: 'sha256:context',
  admittedAt: '2026-10-08T00:00:00Z' };
const target = { kind: 'target' as const, model: 'Entry', identity: { id: 'one' } };
const request = { application: 'test', catalog, operation, principal, target, audience: 'test', transport: 'http' as const,
  inputDigest: 'sha256:original', trustedContextDigest: principal.trustedContextDigest };
function permission(id: string, authorizationUse: 'invoke' | 'result-read' = 'invoke'): ApplicationPermissionRecord {
  return { apiVersion: 'archimancy.permission/v1alpha1', id, name: id, origin: 'application', catalogRevision: catalog.revision,
    operationIds: [operation.id], scope: { kind: 'all' }, grantable: false, createdAt: '2026-10-08T00:00:00Z', authorizationUse };
}
function grant(id: string, permissionId: string, authorizationUse: 'invoke' | 'result-read' = 'invoke'): ApplicationGrantRecord {
  return { apiVersion: 'archimancy.grant/v1alpha1', id, origin: 'application', identity, permissionId, authorizationUse,
    operationIds: [operation.id], scope: { kind: 'all' }, catalogRevision: catalog.revision, authorityRevision: '0',
    issuedBy: issuer, createdAt: '2026-10-08T00:00:00Z' };
}
async function fixture() {
  const repository = new InMemoryApplicationAuthorityRepository();
  await repository.putPermission(permission('writer'));
  await repository.putPermission(permission('reader', 'result-read'));
  await repository.putGrant({ ...grant('writer', 'writer'), revokedAt: '2026-10-08T00:00:01Z' });
  await repository.putGrant(grant('reader', 'reader', 'result-read'));
  return { repository, authority: new ApplicationAuthorityService(repository) };
}

describe('independent canonical result-read purpose', () => {
  it('admits a scoped reader after writer revocation without reservations or an invocation receipt', async () => {
    const f = await fixture();
    const before = await f.repository.snapshot();
    const read = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
    expect(read).toMatchObject({ allowed: true, receipt: { authorizationUse: 'result-read', matchedGrantIds: ['reader'] } });
    expect((await f.repository.snapshot()).reservations).toEqual(before.reservations);
    await expect(f.authority.authorize(request)).resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED' });
    if (!read.allowed) throw new Error('Reader denied');
    // The catalog intentionally omits result-read checks: purpose still governs.
    await expect(f.authority.revalidateReceipt(read.receipt, catalog, 'pre-commit', principal.trustedContextDigest))
      .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_OPERATION_MISMATCH' });
    await expect(f.authority.revalidateReceipt(read.receipt, catalog, 'result-read', principal.trustedContextDigest))
      .resolves.toMatchObject({ allowed: true });
  });

  it('refuses revoked, expired, foreign and out-of-scope reader terms', async () => {
    for (const change of [{ revokedAt: '2026-10-08T00:00:01Z' }, { expiresAt: '2000-01-01T00:00:00Z' },
      { identity: { ...identity, subject: 'foreign' } }, { scope: { kind: 'none' as const, reason: 'foreign' } }]) {
      const f = await fixture();
      await f.repository.putGrant({ ...grant('reader', 'reader', 'result-read'), ...change });
      const result = await f.authority.authorize({ ...request, authorizationUse: 'result-read' });
      expect(result.allowed).toBe(false);
    }
  });

  it('refuses bounded reader terms instead of silently bypassing their use limit', async () => {
    const f = await fixture();
    await expect(f.authority.assignGrant({ ...grant('bounded-reader', 'reader', 'result-read'), maximumUses: 1 }))
      .rejects.toThrow('Bounded result-read grants require separately qualified read reservation semantics');
    expect((await f.repository.snapshot()).reservations).toEqual([]);
  });

  it('does not promote a reader-only lease into an invocation-bearing canonical role', async () => {
    const f = await fixture();
    await f.repository.putRole({ apiVersion: 'archimancy.role/v1alpha1', id: 'writer-role', name: 'writer-role',
      origin: 'application', permissionIds: ['writer'], createdAt: '2026-10-08T00:00:00Z' });
    await f.repository.putGrant(grant('narrow-reader', 'writer', 'result-read'));
    expect(await f.authority.grantedRolesForIdentity(identity)).not.toContain('writer-role');
  });

  it('preserves static reader purpose and refuses omitted-purpose promotion through its permission', async () => {
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository);
    const manifest: ApplicationStaticAuthorityManifest = {
      apiVersion: 'archimancy.authorityManifest/v1alpha1', application: 'test', revision: 'static-v1',
      identities: [identity, issuer], roles: [], outcomes: [],
      permissions: [{ id: 'reader', name: 'reader', authorizationUse: 'result-read', operationIds: [operation.id],
        scope: { kind: 'all' }, grantable: false }],
      grants: [{ id: 'reader', identity, issuedBy: issuer, permissionId: 'reader', authorizationUse: 'result-read',
        operationIds: [operation.id], scope: { kind: 'all' } }],
    };
    await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);
    expect((await repository.snapshot()).grants[0]?.authorizationUse).toBe('result-read');
    const promoted = { ...grant('promoted', 'reader') };
    delete promoted.authorizationUse;
    await expect(authority.assignGrant(promoted)).rejects.toThrow('cannot promote result-read to invocation');
    await expect(authority.delegate({ apiVersion: 'archimancy.delegation/v1alpha1', id: 'reader-delegation',
      grantor: identity, operationIds: [operation.id], scope: { kind: 'all' }, createdAt: '2026-10-08T00:00:00Z' },
      grant('reader-parent', 'reader', 'result-read'))).rejects.toThrow('cannot promote result-read to invocation');
  });
});


it.each(['public', 'application-policy'] as const)('does not infer independent reader authority from %s classification', async classification => {
  const repository = new InMemoryApplicationAuthorityRepository();
  const authority = new ApplicationAuthorityService(repository);
  const publicOperation = { ...operation, authority: { ...operation.authority, classification } };
  const publicCatalog = { ...catalog, operations: [publicOperation] };
  const current = { ...request, operation: publicOperation, catalog: publicCatalog, applicationPolicyAllowed: true };
  const before = await repository.snapshot();
  await expect(authority.authorize({ ...current, authorizationUse: 'result-read' }))
    .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
  expect(await repository.snapshot()).toEqual(before);
  await expect(authority.authorize(current)).resolves.toMatchObject({ allowed: true });
  await repository.putPermission(permission('explicit-reader', 'result-read'));
  await repository.putGrant(grant('explicit-reader', 'explicit-reader', 'result-read'));
  await expect(authority.authorize({ ...current, authorizationUse: 'result-read' }))
    .resolves.toMatchObject({ allowed: true, receipt: { authorizationUse: 'result-read', matchedGrantIds: ['explicit-reader'] } });
});
