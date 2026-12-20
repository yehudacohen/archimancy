import type { ApplicationRequestIdentityEvidence } from '@archimancy/core';
import { createApplicationOAuthResourceIdentityEvidence } from '@archimancy/identity/server';
import { expect, it, vi } from 'vitest';
import { admitApplicationProviderIdentityEvidence } from '../src/identity-evidence.js';

const evidence: ApplicationRequestIdentityEvidence = {
  kind: 'provider-identity-evidence',
  principal: {
    id: 'person', kind: 'human', authenticationMethod: 'provider-session',
    identity: { id: 'identity', issuer: 'provider', subject: 'subject', kind: 'human' },
    audience: ['application'], roles: ['publisher'], sessionId: 'session',
  },
  trustedContext: { ownerId: 'owner' },
};

it('delegates each admission to current authority and uses its result unchanged', async () => {
  let revision = 0;
  const admitPrincipal = vi.fn(async (_input, digest) => ({
    ...evidence.principal,
    roles: revision === 0 ? ['publisher'] : [],
    catalogRevision: 'catalog', authorityRevision: `authority-${revision++}`,
    trustedContextDigest: digest, admittedAt: new Date().toISOString(),
  }));
  const first = await admitApplicationProviderIdentityEvidence(evidence, { admitPrincipal });
  const second = await admitApplicationProviderIdentityEvidence(evidence, { admitPrincipal });
  expect(first.principal.authorityRevision).toBe('authority-0');
  expect(second.principal.authorityRevision).toBe('authority-1');
  expect(second.principal.roles).toEqual([]);
  expect(second.trustedContext).toEqual({ ownerId: 'owner' });
  expect(admitPrincipal.mock.calls[0]?.[0]).not.toHaveProperty('authorityRevision');
  expect(first.principal.trustedContextDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
});

it.each(['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest', 'executionId'])(
  'rejects provider-supplied framework field %s before authority admission', async field => {
    const admitPrincipal = vi.fn();
    await expect(admitApplicationProviderIdentityEvidence({
      ...evidence, principal: { ...evidence.principal, [field]: 'forged' },
    }, { admitPrincipal })).rejects.toThrow('invalid evidence');
    expect(admitPrincipal).not.toHaveBeenCalled();
  },
);

it('rejects expired evidence and preserves an explicitly runtime-derived context digest', async () => {
  const admitPrincipal = vi.fn();
  await expect(admitApplicationProviderIdentityEvidence({
    ...evidence, principal: { ...evidence.principal, expiresAt: '2020-01-01T00:00:00Z' },
  }, { admitPrincipal })).rejects.toThrow('invalid evidence');
  expect(admitPrincipal).not.toHaveBeenCalled();
  await admitApplicationProviderIdentityEvidence(evidence, { admitPrincipal }, 'runtime-keyed-digest', { audience: ['query-gateway'] });
  expect(admitPrincipal).toHaveBeenCalledWith(expect.objectContaining({ audience: ['query-gateway'] }), 'runtime-keyed-digest');
});


it('admits verified OAuth facts through current authority without token-derived grants', async () => {
  const resource = 'https://application.example.test';
  const authenticate = createApplicationOAuthResourceIdentityEvidence({
    issuer: 'https://identity.example.test',
    provider: { introspectToken: async () => ({
      active: true, clientId: 'automation', subject: 'automation',
      issuer: 'https://identity.example.test', scope: ['operations:invoke'], audience: [resource],
    }) },
  });
  const verified = await authenticate(new Request(resource, { headers: { authorization: 'Bearer opaque' } }), {
    resource, audience: resource, requiredScopes: ['operations:invoke'],
  });
  let revision = 0;
  const admitPrincipal = vi.fn(async (input, digest) => ({
    ...input, catalogRevision: 'current-catalog', authorityRevision: `current-authority-${revision++}`,
    trustedContextDigest: digest, admittedAt: new Date().toISOString(),
  }));
  const first = await admitApplicationProviderIdentityEvidence(verified, { admitPrincipal });
  const second = await admitApplicationProviderIdentityEvidence(verified, { admitPrincipal });
  expect(first.principal.authorityRevision).toBe('current-authority-0');
  expect(second.principal.authorityRevision).toBe('current-authority-1');
  expect(second.principal.identity).toEqual(first.principal.identity);
  expect(admitPrincipal.mock.calls[0]?.[0]).not.toHaveProperty('roles');
  expect(admitPrincipal.mock.calls[0]?.[0]).not.toHaveProperty('authorityRevision');
  expect(first.principal.trustedContextDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
});
