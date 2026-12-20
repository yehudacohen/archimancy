import type {
  ApplicationPrincipal,
} from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ApplicationOAuthResourceAdmissionError,
  applicationOAuthIdentityReference,
  createApplicationOAuthResourceAdmission,
  createApplicationOAuthResourceIdentityEvidence,
} from '../src/resource-admission.js';

const resource = 'https://research.example.test/mcp';
const now = new Date('2026-07-29T12:00:00.000Z');

describe('OAuth protected-resource admission', () => {
  it('projects the declared role only for the exact verified machine client', async () => {
    const clientIds = new Map([['other', 'other-client'], ['rotated', 'publisher-new']]);
    const introspectToken = vi.fn(async (token: string) => {
      const clientId = clientIds.get(token) ?? 'publisher';
      return {
        active: true, issuer: 'https://identity.example.test', clientId,
        subject: token === 'browser' ? 'member' : clientId,
        scope: token === 'unscoped' ? ['operations:invoke'] : ['operations:invoke', 'entries-reader'],
        audience: [resource], expiresAt: now.getTime() / 1_000 + 300,
      };
    });
    const verify = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken }, issuer: 'https://identity.example.test', clock: () => now,
      workloadGrants: ['publisher', 'publisher-new'].map(clientId => ({
        clientId, principalSubject: 'catalog/entry-reader', role: 'entries-reader', scopes: ['entries-reader'],
      })),
    });
    const authentication = (token: string) => verify(request(`Bearer ${token}`), context());
    const original = await authentication('machine');
    expect(original.principal).toMatchObject({ kind: 'workload', roles: ['entries-reader'], identity: { subject: 'catalog/entry-reader' } });
    await expect(authentication('rotated')).resolves.toMatchObject({ principal: { id: original.principal.id, clientId: 'publisher-new' } });
    expect((await authentication('browser')).principal.roles).toBeUndefined();
    expect((await authentication('other')).principal.roles).toBeUndefined();
    expect((await authentication('unscoped')).principal.roles).toBeUndefined();
  });

  it('derives an issuer-bound canonical workload identity', () => {
    expect(applicationOAuthIdentityReference({
      issuer: 'https://identity.example.test',
      subject: 'release-automation',
      kind: 'workload',
    })).toEqual({
      id: 'identity:oauth:fa5c66f5a6d11204c5f704dac23b9063fdc666be06b603bddc55a526b7a4cad1',
      kind: 'workload',
      issuer: 'https://identity.example.test',
      subject: 'release-automation',
    });
    expect(() => applicationOAuthIdentityReference({
      issuer: 'https://identity.example.test?tenant=other',
      subject: 'release-automation',
      kind: 'workload',
    })).toThrow(/without credentials, query, or fragment/);
  });

  it('introspects a header credential and delegates canonical principal admission', async () => {
    const introspectToken = vi.fn(async () => ({
      active: true,
      clientId: 'client-1',
      subject: 'user-1',
      scope: ['operations:invoke', 'profile'],
      audience: [resource],
      issuer: 'https://identity.example.test',
      tokenType: 'Bearer',
      expiresAt: now.getTime() / 1_000 + 300,
    }));
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken },
      clock: () => now,
      admitPrincipal: (input) => principal(input.trustedContextDigest),
    });

    const admission = await admit(
      request('Bearer opaque-token'),
      context(),
    );

    expect(introspectToken).toHaveBeenCalledWith('opaque-token');
    expect(admission.scopes).toEqual(['operations:invoke', 'profile']);
    expect(admission).toMatchObject({
      principal: {
        id: 'principal-1',
        clientId: 'client-1',
        audience: [resource],
      },
      trustedContext: {
        oauth: {
          subject: 'user-1',
          clientId: 'client-1',
          scopes: ['operations:invoke', 'profile'],
          audience: [resource],
        },
      },
    });
  });

  it('uses a provider-linked browser identity only when its subject and canonical admission agree', async () => {
    const introspectToken = vi.fn(async () => ({
      active: true, clientId: 'client-1', subject: 'user-1', scope: ['operations:invoke'], audience: [resource],
      issuer: 'https://identity.example.test', expiresAt: now.getTime() / 1_000 + 300,
    }));
    const owner = { id: 'identity:browser:user-1', subject: 'user-1', kind: 'human', issuer: 'https://browser.example.test' } as const;
    const identityFromProvider = vi.fn(() => owner);
    const admitPrincipal = vi.fn((input: { trustedContextDigest: string }): ApplicationPrincipal => ({
      ...principal(input.trustedContextDigest), identity: owner,
    }));
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken }, clock: () => now, identityFromProvider, admitPrincipal,
    });
    await expect(admit(request('Bearer opaque-token'), context())).resolves.toMatchObject({ principal: { identity: owner } });
    expect(admitPrincipal).toHaveBeenCalledOnce();

    introspectToken.mockImplementationOnce(async () => ({
      active: true, clientId: 'client-1', subject: 'user-2', scope: ['operations:invoke'], audience: [resource],
      issuer: 'https://identity.example.test', expiresAt: now.getTime() / 1_000 + 300,
    }));
    await expect(admit(request('Bearer foreign-token'), context())).rejects.toMatchObject({ code: 'OAUTH_PRINCIPAL_INVALID' });
    expect(admitPrincipal).toHaveBeenCalledOnce();

    admitPrincipal.mockImplementationOnce(input => ({
      ...principal(input.trustedContextDigest), identity: { ...owner, id: 'identity:browser:other' },
    }));
    await expect(admit(request('Bearer opaque-token'), context())).rejects.toMatchObject({ code: 'OAUTH_PRINCIPAL_INVALID' });
  });

  it('leaves scope checks to the transport when no request-level scope is required', async () => {
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken: async () => ({
        active: true, subject: 'user-1', scope: ['entries:read'], audience: [resource],
        issuer: 'https://identity.example.test', expiresAt: now.getTime() / 1_000 + 300,
      }) },
      clock: () => now,
      admitPrincipal: (input) => principal(input.trustedContextDigest, { withClient: false }),
    });
    const admission = await admit(request('Bearer opaque-token'), { audience: resource, resource });
    expect(admission.scopes).toEqual(['entries:read']);
  });

  it('limits the issued lifetime rather than the time still left on a token', async () => {
    const current = now.getTime() / 1_000;
    const introspectToken = vi.fn(async () => ({
      active: true, subject: 'user-1', scope: ['entries:read'], audience: [resource],
      issuer: 'https://identity.example.test', expiresAt: current + 30, issuedAt: current - 3_000,
    }));
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken }, clock: () => now, maximumTokenLifetimeSeconds: 120,
      admitPrincipal: ({ trustedContextDigest }) => principal(trustedContextDigest, { withClient: false }),
    });
    await expect(admit(request('Bearer opaque-token'), { audience: resource, resource }))
      .rejects.toMatchObject({ code: 'OAUTH_TOKEN_LIFETIME_DENIED' });
    introspectToken.mockImplementationOnce(async () => ({
      active: true, subject: 'user-1', scope: ['entries:read'], audience: [resource],
      issuer: 'https://identity.example.test', expiresAt: current + 30, issuedAt: current - 90,
    }));
    await expect(admit(request('Bearer opaque-token'), { audience: resource, resource })).resolves.toMatchObject({
      scopes: ['entries:read'],
    });
  });

  it.each([
    {
      name: 'revoked token',
      introspection: {
        active: false,
        scope: ['operations:invoke'],
        audience: [resource],
      },
      code: 'OAUTH_TOKEN_INACTIVE',
    },
    {
      name: 'wrong audience',
      introspection: {
        active: true,
        subject: 'user-1',
        scope: ['operations:invoke'],
        audience: ['https://other.example.test/mcp'],
      },
      code: 'OAUTH_AUDIENCE_DENIED',
    },
    {
      name: 'missing scope',
      introspection: {
        active: true,
        subject: 'user-1',
        scope: ['profile'],
        audience: [resource],
      },
      code: 'OAUTH_SCOPE_DENIED',
    },
    {
      name: 'expired token',
      introspection: {
        active: true,
        subject: 'user-1',
        scope: ['operations:invoke'],
        audience: [resource],
        expiresAt: now.getTime() / 1_000,
      },
      code: 'OAUTH_TOKEN_EXPIRED',
    },
  ])('rejects a $name', async ({ introspection, code }) => {
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken: async () => introspection },
      clock: () => now,
      admitPrincipal: (input) => principal(input.trustedContextDigest),
    });

    await expect(admit(request('Bearer token'), context())).rejects.toMatchObject({
      code,
    });
  });

  it('rejects query-string and malformed bearer credentials before introspection', async () => {
    const introspectToken = vi.fn(async () => ({
      active: true,
      subject: 'user-1',
      scope: ['operations:invoke'],
      audience: [resource],
    }));
    const admit = createApplicationOAuthResourceAdmission({
      provider: { introspectToken },
      clock: () => now,
      admitPrincipal: (input) => principal(input.trustedContextDigest),
    });

    await expect(
      admit(
        new Request(`${resource}?access_token=secret`, {
          headers: { authorization: 'Bearer secret' },
        }),
        context(),
      ),
    ).rejects.toBeInstanceOf(ApplicationOAuthResourceAdmissionError);
    await expect(
      admit(request('Bearer one, Bearer two'), context()),
    ).rejects.toMatchObject({ code: 'OAUTH_AUTHENTICATION_REQUIRED' });
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('rejects a canonical principal that diverges from provider evidence', async () => {
    const admit = createApplicationOAuthResourceAdmission({
      provider: {
        introspectToken: async () => ({
          active: true,
          clientId: 'client-1',
          subject: 'user-1',
          scope: ['operations:invoke'],
          audience: [resource],
          issuer: 'https://identity.example.test',
        }),
      },
      clock: () => now,
      admitPrincipal: (input) => ({
        ...principal(input.trustedContextDigest),
        identity: {
          ...principal(input.trustedContextDigest).identity,
          subject: 'attacker',
        },
      }),
    });

    await expect(admit(request('Bearer token'), context())).rejects.toMatchObject({
      code: 'OAUTH_PRINCIPAL_INVALID',
    });
  });
});

function context() {
  return {
    audience: resource,
    resource,
    requiredScopes: ['operations:invoke'],
  };
}

function request(authorization: string): Request {
  return new Request(resource, { headers: { authorization } });
}

function principal(trustedContextDigest: string, { withClient = true } = {}): ApplicationPrincipal {
  return {
    id: 'principal-1',
    identity: {
      id: 'identity-1',
      kind: 'human',
      issuer: 'https://identity.example.test',
      subject: 'user-1',
    },
    kind: 'human',
    authenticationMethod: 'oauth-bearer',
    audience: [resource],
    trustedContextDigest,
    catalogRevision: 'catalog-1',
    authorityRevision: 'authority-1',
    admittedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 300_000).toISOString(),
    ...(withClient ? { clientId: 'client-1' } : {}),
  };
}


describe('OAuth protected-resource provider evidence', () => {
  const issuer = 'https://identity.example.test';
  const token = {
    active: true, clientId: 'release-automation', subject: 'release-automation',
    issuer, scope: ['operations:invoke'], audience: [resource],
    expiresAt: now.getTime() / 1_000 + 300,
  };

  it('returns issuer-bound workload facts without framework authority or scope-derived roles', async () => {
    const introspectToken = vi.fn(async () => token);
    const authenticate = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken }, issuer, clock: () => now,
    });
    const evidence = await authenticate(request('Bearer opaque-token'), context());
    expect(introspectToken).toHaveBeenCalledWith('opaque-token');
    const identity = applicationOAuthIdentityReference({ issuer, subject: token.subject, kind: 'workload' });
    expect(evidence).toMatchObject({
      kind: 'provider-identity-evidence',
      principal: {
        id: identity.id.replace(/^identity:/u, 'principal:'), identity, kind: 'workload',
        authenticationMethod: 'oauth-token-introspection', clientId: token.clientId,
        audience: [resource], expiresAt: new Date(now.getTime() + 300_000).toISOString(),
      },
      trustedContext: { oauth: { subject: token.subject, issuer, scopes: token.scope, audience: token.audience } },
    });
    for (const field of ['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest', 'roles']) {
      expect(evidence.principal).not.toHaveProperty(field);
    }
    expect(Object.isFrozen(evidence)).toBe(true);
    expect(Object.isFrozen(evidence.principal)).toBe(true);
  });

  it('retains a human subject and the explicitly injected issuer when the provider omits its issuer', async () => {
    const authenticate = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken: async () => ({
        active: token.active, subject: 'user-1', clientId: token.clientId,
        audience: token.audience, scope: token.scope, expiresAt: token.expiresAt,
      }) },
      issuer, clock: () => now,
    });
    const evidence = await authenticate(request('Bearer opaque-token'), context());
    expect(evidence.principal).toMatchObject({
      kind: 'human', identity: { kind: 'human', issuer, subject: 'user-1' }, clientId: token.clientId,
    });
  });

  it.each([
    { name: 'revoked', introspection: { ...token, active: false }, code: 'OAUTH_TOKEN_INACTIVE' },
    { name: 'expired', introspection: { ...token, expiresAt: now.getTime() / 1_000 }, code: 'OAUTH_TOKEN_EXPIRED' },
    { name: 'wrong audience', introspection: { ...token, audience: ['https://other.example.test/mcp'] }, code: 'OAUTH_AUDIENCE_DENIED' },
    { name: 'missing scope', introspection: { ...token, scope: ['profile'] }, code: 'OAUTH_SCOPE_DENIED' },
    { name: 'missing identity', introspection: { active: true, scope: token.scope, audience: token.audience }, code: 'OAUTH_TOKEN_IDENTITY_MISSING' },
    { name: 'wrong issuer', introspection: { ...token, issuer: 'https://other-identity.example.test' }, code: 'OAUTH_PRINCIPAL_INVALID' },
  ])('rejects $name facts before returning evidence', async ({ introspection, code }) => {
    const authenticate = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken: async () => introspection }, issuer, clock: () => now,
    });
    await expect(authenticate(request('Bearer token'), context())).rejects.toMatchObject({ code });
  });

  it('uses the same bounded header-only credential recognition before provider effects', async () => {
    const introspectToken = vi.fn(async () => token);
    const authenticate = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken }, issuer, clock: () => now, maximumTokenBytes: 128,
    });
    await expect(authenticate(new Request(`${resource}?access_token=secret`, {
      headers: { authorization: 'Bearer secret' },
    }), context())).rejects.toMatchObject({ code: 'OAUTH_TOKEN_LOCATION_INVALID' });
    await expect(authenticate(request('Bearer one, Bearer two'), context()))
      .rejects.toMatchObject({ code: 'OAUTH_AUTHENTICATION_REQUIRED' });
    await expect(authenticate(new Request(resource), context()))
      .rejects.toMatchObject({ code: 'OAUTH_AUTHENTICATION_REQUIRED' });
    await expect(authenticate(request(`Bearer ${'x'.repeat(129)}`), context()))
      .rejects.toMatchObject({ code: 'OAUTH_TOKEN_TOO_LARGE' });
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('rejects an insecure injected issuer outside loopback before provider effects', () => {
    const provider = { introspectToken: async () => token };
    expect(() => createApplicationOAuthResourceIdentityEvidence({
      provider, issuer: 'http://identity.example.test',
    })).toThrow(/HTTPS/);
    expect(() => createApplicationOAuthResourceIdentityEvidence({
      provider, issuer: 'http://127.0.0.1:4444',
    })).not.toThrow();
  });

  it('propagates introspection outage instead of returning evidence or anonymous admission', async () => {
    const unavailable = new Error('provider unavailable');
    const authenticate = createApplicationOAuthResourceIdentityEvidence({
      provider: { introspectToken: async () => { throw unavailable; } }, issuer, clock: () => now,
    });
    await expect(authenticate(request('Bearer token'), context())).rejects.toBe(unavailable);
  });
});
