import {
  createDeterministicApplicationAdmission,
} from '@archimancy/identity';
import {
  createApplicationIdentityClient,
} from '@archimancy/identity/client';
import {
  createApplicationIdentityHttpHandler,
  createApplicationIdentitySessionHandler,
} from '@archimancy/identity/server';
import { describe, expect, it } from 'vitest';

describe('application identity session boundary', () => {
  it('reconstructs the public session without provider claims or authority context', async () => {
    const admission = createDeterministicApplicationAdmission({
      mode: 'starter',
      application: 'research',
      subject: 'member-1',
      roles: ['workspace-owner'],
      audience: ['research'],
      trustedContext: { workspaceId: 'workspace-secret' },
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
      admittedAt: '2026-08-05T00:00:00.000Z',
      sessionId: 'session-1',
    });
    const providerAdmission = {
      ...admission,
      principal: {
        ...admission.principal,
        attributes: { providerGroup: 'private-group' },
        identity: {
          ...admission.principal.identity,
          rawClaims: { email: 'private@example.test' },
        },
      },
      providerEvidence: { accessToken: 'never-public' },
    };
    const handle = createApplicationIdentitySessionHandler({
      authenticate: async () => providerAdmission,
    });

    const response = await handle(
      new Request('https://research.example.test/__archimancy/v1/identity/session'),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      protocol: 'archimancy.identityHttp/v1alpha1',
      kind: 'session',
      authenticated: true,
      principal: {
        id: admission.principal.id,
        identity: {
          id: admission.principal.identity.id,
          kind: admission.principal.identity.kind,
          issuer: admission.principal.identity.issuer,
          subject: admission.principal.identity.subject,
        },
        kind: admission.principal.kind,
        authenticationMethod: admission.principal.authenticationMethod,
        audience: ['research'],
        admittedAt: '2026-08-05T00:00:00.000Z',
        sessionId: 'session-1',
      },
      assurance: [],
      capabilities: {
        workspaceAdministration: true,
        applicationOperations: false,
        workspaceSelection: 'admitted',
      },
    });
  });

  it('returns an enumeration-safe anonymous session when authentication fails', async () => {
    const handle = createApplicationIdentitySessionHandler({
      authenticate: async () => {
        throw new Error('provider-native credential detail');
      },
    });

    const response = await handle(
      new Request('https://research.example.test/__archimancy/v1/identity/session'),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      protocol: 'archimancy.identityHttp/v1alpha1',
      kind: 'session',
      authenticated: false,
      assurance: [],
    });
  });

  it('reports only that no workspace selector was admitted', async () => {
    const admission = createDeterministicApplicationAdmission({
      mode: 'starter',
      application: 'research',
      subject: 'member-1',
      roles: ['authenticated'],
      audience: ['research'],
      trustedContext: { issuer: 'https://identity.example.test' },
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    });
    const handle = createApplicationIdentitySessionHandler({
      authenticate: async () => admission,
    });

    const response = await handle(
      new Request('https://research.example.test/__archimancy/v1/identity/session'),
    );

    await expect(response.json()).resolves.toMatchObject({
      authenticated: true,
      capabilities: {
        workspaceSelection: 'none',
      },
    });
  });

  it('exposes explicit recovery and verification flow capabilities on anonymous and authenticated sessions', async () => {
    const admission = createDeterministicApplicationAdmission({
      mode: 'starter',
      application: 'research',
      subject: 'member-1',
      roles: ['authenticated'],
      audience: ['research'],
      trustedContext: { issuer: 'https://identity.example.test' },
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    });
    const anonHandle = createApplicationIdentitySessionHandler({
      authenticate: async () => undefined,
      flowCapabilities: { recovery: false, verification: false },
    });
    const anonResponse = await anonHandle(
      new Request('https://research.example.test/__archimancy/v1/identity/session'),
    );
    await expect(anonResponse.json()).resolves.toMatchObject({
      authenticated: false,
      capabilities: {
        workspaceAdministration: false,
        applicationOperations: false,
        workspaceSelection: 'none',
        recovery: false,
        verification: false,
      },
    });

    const authHandle = createApplicationIdentitySessionHandler({
      authenticate: async () => admission,
      flowCapabilities: { recovery: true, verification: false },
    });
    const authResponse = await authHandle(
      new Request('https://research.example.test/__archimancy/v1/identity/session'),
    );
    await expect(authResponse.json()).resolves.toMatchObject({
      authenticated: true,
      capabilities: {
        recovery: true,
        verification: false,
      },
    });
  });

  it('serves DELETE /account/sessions with same-origin enforcement and returns session-device-list with userAgent', async () => {
    const unavailable = createApplicationIdentityHttpHandler({
      operations: {
        session: async () => { throw new Error('unused'); },
        beginFlow: async () => { throw new Error('unused'); },
        transitionFlow: async () => { throw new Error('unused'); },
        cancelFlow: async () => { throw new Error('unused'); },
        logout: async () => { throw new Error('unused'); },
        account: async () => { throw new Error('unused'); },
        updateAccount: async () => { throw new Error('unused'); },
        beginMfa: async () => { throw new Error('unused'); },
        completeMfa: async () => { throw new Error('unused'); },
        removeMfa: async () => { throw new Error('unused'); },
        consent: async () => { throw new Error('unused'); },
        decideConsent: async () => { throw new Error('unused'); },
        clients: async () => { throw new Error('unused'); },
        createClient: async () => { throw new Error('unused'); },
        rotateClient: async () => { throw new Error('unused'); },
        revokeClient: async () => { throw new Error('unused'); },
      },
    });
    expect((await unavailable(new Request('https://research.example.test/__archimancy/v1/identity/account/sessions', {
      method: 'DELETE',
    }))).status).toBe(503);

    let revokedCalls = 0;
    const handle = createApplicationIdentityHttpHandler({
      operations: {
        session: async () => { throw new Error('unused'); },
        beginFlow: async () => { throw new Error('unused'); },
        transitionFlow: async () => { throw new Error('unused'); },
        cancelFlow: async () => { throw new Error('unused'); },
        logout: async () => { throw new Error('unused'); },
        account: async () => { throw new Error('unused'); },
        updateAccount: async () => { throw new Error('unused'); },
        beginMfa: async () => { throw new Error('unused'); },
        completeMfa: async () => { throw new Error('unused'); },
        removeMfa: async () => { throw new Error('unused'); },
        consent: async () => { throw new Error('unused'); },
        decideConsent: async () => { throw new Error('unused'); },
        clients: async () => { throw new Error('unused'); },
        createClient: async () => { throw new Error('unused'); },
        rotateClient: async () => { throw new Error('unused'); },
        revokeClient: async () => { throw new Error('unused'); },
        revokeOtherSessions: async () => {
          revokedCalls += 1;
          return [{
            id: 'session-current',
            current: true,
            active: true,
            authenticationMethods: ['password'],
            userAgent: 'TestBrowser/1.0',
          }];
        },
      },
    });

    // Rejects cross-origin and Origin: null requests before invoking handler.
    for (const origin of ['https://evil.example.test', 'null']) {
      const denied = await handle(new Request('https://research.example.test/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin },
      }));
      expect(denied.status).toBe(403);
    }
    expect(revokedCalls).toBe(0);

    // Same-origin client call succeeds and preserves userAgent.
    const client = createApplicationIdentityClient({
      baseUrl: 'https://research.example.test/__archimancy/v1/identity',
      fetch: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init)),
        { preconnect: () => {} },
      ),
    });
    const remaining = await client.revokeOtherSessions?.();
    expect(revokedCalls).toBe(1);
    expect(remaining).toEqual([{
      id: 'session-current',
      current: true,
      active: true,
      authenticationMethods: ['password'],
      userAgent: 'TestBrowser/1.0',
    }]);
  });

  it('validates configured publicOrigin on DELETE /account/sessions behind TLS-terminating proxies and blocks http downgrade', async () => {
    let revokedCalls = 0;
    const handle = createApplicationIdentityHttpHandler({
      publicOrigin: 'https://app.example.com',
      operations: {
        session: async () => { throw new Error('unused'); },
        beginFlow: async () => { throw new Error('unused'); },
        transitionFlow: async () => { throw new Error('unused'); },
        cancelFlow: async () => { throw new Error('unused'); },
        logout: async () => { throw new Error('unused'); },
        account: async () => { throw new Error('unused'); },
        updateAccount: async () => { throw new Error('unused'); },
        beginMfa: async () => { throw new Error('unused'); },
        completeMfa: async () => { throw new Error('unused'); },
        removeMfa: async () => { throw new Error('unused'); },
        consent: async () => { throw new Error('unused'); },
        decideConsent: async () => { throw new Error('unused'); },
        clients: async () => { throw new Error('unused'); },
        createClient: async () => { throw new Error('unused'); },
        rotateClient: async () => { throw new Error('unused'); },
        revokeClient: async () => { throw new Error('unused'); },
        revokeOtherSessions: async () => {
          revokedCalls += 1;
          return [{
            id: 'session-current',
            current: true,
            active: true,
            authenticationMethods: ['password'],
          }];
        },
      },
    });

    const deniedCross = await handle(new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
      method: 'DELETE',
      headers: { origin: 'https://evil.example.com' },
    }));
    expect(deniedCross.status).toBe(403);

    const deniedDowngrade = await handle(new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
      method: 'DELETE',
      headers: { origin: 'http://app.example.com' },
    }));
    expect(deniedDowngrade.status).toBe(403);

    const deniedNull = await handle(new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
      method: 'DELETE',
      headers: { origin: 'null' },
    }));
    expect(deniedNull.status).toBe(403);
    expect(revokedCalls).toBe(0);

    const allowed = await handle(new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
      method: 'DELETE',
      headers: { origin: 'https://app.example.com' },
    }));
    expect(allowed.status).toBe(200);
    expect(revokedCalls).toBe(1);

    expect(() => createApplicationIdentityHttpHandler({
      publicOrigin: 'ftp://app.example.com',
      operations: {
        session: async () => { throw new Error('unused'); },
        beginFlow: async () => { throw new Error('unused'); },
        transitionFlow: async () => { throw new Error('unused'); },
        cancelFlow: async () => { throw new Error('unused'); },
        logout: async () => { throw new Error('unused'); },
        account: async () => { throw new Error('unused'); },
        updateAccount: async () => { throw new Error('unused'); },
        beginMfa: async () => { throw new Error('unused'); },
        completeMfa: async () => { throw new Error('unused'); },
        removeMfa: async () => { throw new Error('unused'); },
        consent: async () => { throw new Error('unused'); },
        decideConsent: async () => { throw new Error('unused'); },
        clients: async () => { throw new Error('unused'); },
        createClient: async () => { throw new Error('unused'); },
        rotateClient: async () => { throw new Error('unused'); },
        revokeClient: async () => { throw new Error('unused'); },
      },
    })).toThrow(/http or https/u);
  });
});
