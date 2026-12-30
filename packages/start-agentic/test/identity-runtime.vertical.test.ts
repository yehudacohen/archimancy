import {
  type AgenticWorkspaceAdmissionError,
  authenticateAgenticPlatformOryRequest,
  authenticateAgenticProfileRequest,
  authenticateAgenticStarterRequest,
  authenticateOptionalAgenticProfileRequest,
  authenticateOptionalAgenticPlatformOryRequest,
  handleAgenticProfileIdentityRequest,
  handleAgenticStarterIdentityRequest,
  readyAgenticProfileIdentity,
} from '@archimancy/start-agentic/identity-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Agentic Start identity runtime', () => {
  it('uses only the producer Hydra to verify the exact machine, issuer, audience and scope before projecting authority', async () => {
    const issuer = 'https://guestbook.staging.example.test';
    const host = 'http://identity-hydra-admin.guestbook-staging.svc.cluster.local:4445';
    const clientId = `machine-${'a'.repeat(32)}`;
    vi.stubEnv('ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', issuer);
    vi.stubEnv('ARCHIMANCY_ORY_HYDRA_ADMIN_URL', host);
    vi.stubEnv('ARCHIMANCY_ORY_MACHINE_GRANTS', JSON.stringify([{
      clientId, principalSubject: 'reports/entry-reader', role: 'entry-reader', scopes: ['entries:read'],
    }]));
    const introspect = vi.fn(async (_input: URL, init?: RequestInit) => {
      const token = new URLSearchParams(String(init?.body)).get('token');
      return Response.json({
        active: true, iss: issuer, exp: Math.floor(Date.now() / 1000) + 60,
        sub: token === 'another' ? 'another-client' : clientId,
        client_id: token === 'another' ? 'another-client' : clientId,
        scope: token === 'wrong-scope' ? 'openid' : 'entries:read',
        aud: [token === 'wrong-audience' ? 'https://another.example.test' : issuer],
        token_type: 'Bearer',
      });
    });
    vi.stubGlobal('fetch', introspect);
    const request = (token: string) => new Request(`${issuer}/v1/entries`, { headers: { authorization: `Bearer ${token}` } });
    const admitted = await authenticateAgenticPlatformOryRequest(request('valid'));
    expect(admitted).toMatchObject({
      kind: 'provider-identity-evidence', principal: {
        kind: 'workload', clientId, roles: ['entry-reader'], identity: { subject: 'reports/entry-reader' },
      },
      trustedContext: { issuer, principalScope: admitted?.principal.id },
    });
    for (const token of ['another', 'wrong-audience', 'wrong-scope']) {
      await expect(authenticateOptionalAgenticPlatformOryRequest(request(token))).resolves.toEqual({ state: 'rejected' });
    }
    await expect(authenticateOptionalAgenticPlatformOryRequest(new Request(`${issuer}/v1/entries`))).resolves.toEqual({ state: 'absent' });
    expect(introspect.mock.calls.map(([url]) => String(url))).toEqual(Array(4).fill(`${host}/admin/oauth2/introspect`));
  });

  it.each(['Bearer invalid', 'Basic invalid', ''])(
    'rejects unsupported authorization %j before required admission or workspace effects', async authorization => {
      vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
      const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';
      const lookup = vi.fn(async () => ({ workspaceId, role: 'workspace-administrator' as const }));
      const bootstrap = vi.fn(async () => ({ workspaceId, role: 'workspace-owner' as const }));
      for (const path of [
        '/v1/events/poll',
        '/__archimancy/v1/identity/session',
        '/__archimancy/v1/commands/operation/progress',
      ]) {
        await expect(authenticateAgenticStarterRequest(new Request(`http://research.example.test${path}`, {
          method: 'POST', headers: { authorization, cookie: `archimancy_workspace=${workspaceId}` },
        }), { lookup, bootstrap })).rejects.toMatchObject({
          code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED', status: 401,
        });
      }
      await expect(authenticateAgenticStarterRequest(new Request('http://research.example.test/v1/events/poll', {
        method: 'POST', headers: { authorization },
      }), { lookup, bootstrap })).rejects.toMatchObject({
        code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED', status: 401,
      });
      expect(lookup).not.toHaveBeenCalled();
      expect(bootstrap).not.toHaveBeenCalled();
    },
  );

  it('keeps credential-free Starter identity while admitting workspace authority only from server state', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';
    const request = new Request('http://research.example.test/', {
      headers: { cookie: `archimancy_workspace=${workspaceId}` },
    });
    const lookups: unknown[] = [];

    const admission = await authenticateAgenticStarterRequest(
      request,
      {
        lookup: async (input) => {
          lookups.push(input);
          return {
            workspaceId,
            role: 'workspace-administrator',
          };
        },
      },
    );

    expect(lookups).toEqual([{
      workspaceId,
      principalId: 'principal:research:deterministic:local-developer',
    }]);
    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://research/identity/deterministic',
      principalScope: workspaceId,
      workspaceId,
      workspaceRole: 'workspace-administrator',
    });
    expect(admission.principal.roles).toEqual([
      'authenticated',
      'workspace-administrator',
    ]);
    expect(admission.principal.trustedContextDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects forged workspace selectors without accepting browser-supplied authority', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';

    await expect(authenticateAgenticStarterRequest(
      new Request('http://research.example.test/', {
        headers: { cookie: `archimancy_workspace=${workspaceId}` },
      }),
      { lookup: async () => undefined },
    )).rejects.toMatchObject({
      name: 'AgenticWorkspaceAdmissionError',
      code: 'ARCHIMANCY_WORKSPACE_ACCESS_DENIED',
      workspaceId,
    } satisfies Partial<AgenticWorkspaceAdmissionError>);
  });

  it('preserves authenticated identity when a stale selected workspace is loaded by the session endpoint', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';

    const admission = await authenticateAgenticStarterRequest(
      new Request(
        'http://research.example.test/__archimancy/v1/identity/session',
        { headers: { cookie: `archimancy_workspace=${workspaceId}` } },
      ),
      { lookup: async () => undefined },
    );

    expect(admission.principal.roles).toEqual(['authenticated']);
    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://research/identity/deterministic',
      principalScope: 'principal:research:deterministic:local-developer',
    });
  });

  it('preserves authentication but no workspace authority when the session membership store is unavailable', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';

    const admission = await authenticateAgenticStarterRequest(
      new Request(
        'http://research.example.test/__archimancy/v1/identity/session',
        { headers: { cookie: `archimancy_workspace=${workspaceId}` } },
      ),
      { lookup: async () => { throw new Error('database unavailable'); } },
    );

    expect(admission.principal.roles).toEqual(['authenticated']);
    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://research/identity/deterministic',
      principalScope: 'principal:research:deterministic:local-developer',
    });
    expect(admission.trustedContext).not.toHaveProperty('workspaceId');
  });

  it('fails closed when a non-session request cannot verify workspace membership', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995F-C663946CEF3E';

    await expect(authenticateAgenticStarterRequest(
      new Request('http://research.example.test/app', {
        headers: { cookie: `archimancy_workspace=${workspaceId}` },
      }),
      { lookup: async () => { throw new Error('database unavailable'); } },
    )).rejects.toThrow('database unavailable');
  });

  it('preserves authenticated identity when the session endpoint receives a malformed workspace selector', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');

    const admission = await authenticateAgenticStarterRequest(
      new Request(
        'http://research.example.test/__archimancy/v1/identity/session',
        { headers: { cookie: 'archimancy_workspace=deleted-workspace' } },
      ),
    );

    expect(admission.principal.roles).toEqual(['authenticated']);
    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://research/identity/deterministic',
      principalScope: 'principal:research:deterministic:local-developer',
    });
  });

  it('authenticates receipt-backed command progress without re-admitting a consumed workspace selector', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';
    const lookup = vi.fn(async () => undefined);

    const admission = await authenticateAgenticStarterRequest(
      new Request(
        'http://research.example.test/__archimancy/v1/commands/models.Workspace.delete.v1/progress',
        {
          method: 'POST',
          headers: { cookie: `archimancy_workspace=${workspaceId}` },
        },
      ),
      { lookup },
    );

    expect(lookup).not.toHaveBeenCalled();
    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://research/identity/deterministic',
      principalScope: 'principal:research:deterministic:local-developer',
    });
    expect(admission.principal.roles).toEqual(['authenticated']);
  });

  it('rejects malformed selectors before consulting the membership authority', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const lookup = vi.fn();

    await expect(authenticateAgenticStarterRequest(
      new Request('http://research.example.test/', {
        headers: { cookie: 'archimancy_workspace=administrator' },
      }),
      { lookup },
    )).rejects.toThrow('workspace selector must be a UUID');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('admits a personal data scope without inventing product tenancy when Starter has no workspace selector', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');

    const admission = await authenticateAgenticStarterRequest(
      new Request('http://notes.example.test/'),
    );

    expect(admission.trustedContext).toEqual({
      issuer: 'archimancy://notes/identity/deterministic',
      principalScope: 'principal:notes:deterministic:local-developer',
    });
    expect(admission.principal.roles).toEqual(['authenticated']);
  });

  it('serves one provider-neutral Starter account and flow protocol', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');

    const account = await handleAgenticStarterIdentityRequest(
      new Request(
        'http://notes.example.test/__archimancy/v1/identity/account',
      ),
    );
    await expect(account.json()).resolves.toMatchObject({
      protocol: 'archimancy.identityHttp/v1alpha1',
      kind: 'account',
      identity: {
        subject: 'local-developer',
      },
      capabilities: {
        verification: true,
        recovery: true,
        mfaEnrollment: false,
        sessionRevocation: false,
      },
    });

    const flow = await handleAgenticStarterIdentityRequest(
      new Request(
        'http://notes.example.test/__archimancy/v1/identity/flows/login',
        { method: 'POST' },
      ),
    );
    await expect(flow.json()).resolves.toMatchObject({
      kind: 'flow',
      flowKind: 'login',
      allowedTransitions: ['password'],
    });

    const sessions = await handleAgenticStarterIdentityRequest(
      new Request(
        'http://notes.example.test/__archimancy/v1/identity/account/sessions',
      ),
    );
    await expect(sessions.json()).resolves.toMatchObject({
      protocol: 'archimancy.identityHttp/v1alpha1',
      kind: 'session-device-list',
      items: [{
        id: 'starter-local-session',
        current: true,
        active: true,
      }],
    });
  });

  it('makes Starter logout authoritative until an explicit login transition', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');
    const logout = await handleAgenticStarterIdentityRequest(new Request(
      'http://notes.example.test/__archimancy/v1/identity/session',
      { method: 'DELETE' },
    ));
    const signedOutCookie = logout.headers.get('set-cookie');
    expect(signedOutCookie).toContain('archimancy_starter_signed_out=1');
    expect(signedOutCookie).toContain('HttpOnly');
    await expect(authenticateAgenticStarterRequest(new Request(
      'http://notes.example.test/__archimancy/v1/queries/DocumentList/snapshot',
      { headers: { cookie: 'archimancy_starter_signed_out=1' } },
    ))).rejects.toMatchObject({
      code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED',
      status: 401,
    });

    const login = await handleAgenticStarterIdentityRequest(new Request(
      'http://notes.example.test/__archimancy/v1/identity/flows/login/transitions/password',
      {
        method: 'POST',
        headers: { cookie: 'archimancy_starter_signed_out=1' },
      },
    ));
    expect(login.headers.get('set-cookie')).toContain(
      'archimancy_starter_signed_out=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    );
    await expect(login.json()).resolves.toMatchObject({ authenticated: true });
  });

  it('keeps Starter identity recovery independent from stale workspace selectors', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');

    const flow = await handleAgenticStarterIdentityRequest(
      new Request(
        'http://notes.example.test/__archimancy/v1/identity/flows/login',
        {
          method: 'POST',
          headers: { cookie: 'archimancy_workspace=deleted-workspace' },
        },
      ),
    );

    expect(flow.status).toBe(201);
    await expect(flow.json()).resolves.toMatchObject({
      kind: 'flow',
      flowKind: 'login',
      state: 'active',
    });
  });

  it('supports an explicit product-owned Starter workspace bootstrap', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const bootstrap = vi.fn(async () => ({
      workspaceId: '9d389c54-4e6e-4e69-995f-c663946cef3e',
      // Preserve the literal role while leaving workspace configurable.
      // typecast: this is the exact role returned by the bootstrap contract.
      role: 'workspace-owner' as const,
    }));

    const admission = await authenticateAgenticStarterRequest(
      new Request('http://research.example.test/'),
      { bootstrap },
    );

    expect(bootstrap).toHaveBeenCalledWith({
      application: 'research',
      principalId: 'principal:research:deterministic:local-developer',
    });
    expect(admission.trustedContext).toMatchObject({
      principalScope: '9d389c54-4e6e-4e69-995f-c663946cef3e',
      workspaceId: '9d389c54-4e6e-4e69-995f-c663946cef3e',
      workspaceRole: 'workspace-owner',
    });
    expect(admission.principal.roles).toEqual([
      'authenticated',
      'workspace-owner',
    ]);
  });

  it('derives the dedicated Ory boundary from trusted installation state', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research-dedicated',
      profile: 'dedicated',
      providers: {
        inference: {},
        identity: { issuer: 'https://identity.research.example.test' },
        objects: { deviceStorageClassName: 'dedicated-block' },
      },
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return Response.json(sessionFixture());
    });

    const admission = await authenticateAgenticProfileRequest(
      new Request('https://research.example.test/', {
        headers: { cookie: 'ory_kratos_session=session-cookie' },
      }),
      'dedicated',
    );

    expect(requests[0]?.url).toBe(
      'http://research-identity-kratos-public.research-system.svc.cluster.local/sessions/whoami',
    );
    expect(admission).toMatchObject({
      trustedContext: {
        issuer: 'https://identity.research.example.test',
        principalScope: 'principal:research:ory:human-1',
      },
      principal: {
        kind: 'human',
        audience: ['research'],
        catalogRevision: 'research-catalog-v1',
        authorityRevision: 'research-authority-v1',
        identity: { subject: 'human-1' },
      },
    });
  });

  it('uses complete supervisor endpoint bindings for an owned Starter identity', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return Response.json({});
    });

    await readyAgenticProfileIdentity('starter');

    expect(requests.map(request => request.url).sort()).toEqual([
      'http://127.0.0.1:44330/health/ready',
      'http://127.0.0.1:44340/health/ready',
    ]);
  });

  it('serves the approval form only to the verified browser requester', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'https://identity.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'https://identity-admin.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://identity.example.test');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const subject = request.headers.get('cookie') === 'ory_kratos_session=owner' ? 'owner' : 'other';
      return Response.json({ id: 'session-fixture', active: true, expires_at: '2099-12-31T00:00:00Z',
        identity: { id: subject, traits: {} } });
    });
    const origin = 'https://research.example.test';
    const id = 'opaque-approval-identifier';
    const pathname = `/approvals/${id}`;
    const review = { id, operationId: 'archimancy://models/List/operations/archive', operationName: 'Archive list',
      message: 'Archive the list?', status: 'pending' as const, expiresAt: '2099-12-31T00:00:00Z', consumed: false,
      preview: [{ field: 'list', value: 'Backlog' }] };
    const decide = vi.fn(async () => ({ outcome: 'decided' as const, review: { ...review, status: 'approved' as const } }));
    const context = {
      approvalBindingSecret: 'neutral-local-form-binding-secret-only',
      approvals: { review: async (_id: string, subject: string) => subject === 'owner' ? review : 'other-user' as const, decide },
    };
    const call = (init?: RequestInit) => handleAgenticProfileIdentityRequest(new Request(origin + pathname, init), 'starter', context);
    const guest = await call();
    expect(guest.status).toBe(303);
    expect(new URL(guest.headers.get('location') ?? '', origin).searchParams.get('returnTo')).toBe(pathname);
    expect((await call({ headers: { cookie: 'ory_kratos_session=other' } })).status).toBe(403);
    const headers = { cookie: 'ory_kratos_session=owner', accept: 'application/json' };
    const page = await call({ headers });
    expect(page.status).toBe(200);
    const form: unknown = await page.json();
    if (typeof form !== 'object' || form === null || !('review' in form)
      || !('csrfToken' in form) || typeof form.csrfToken !== 'string') {
      throw new Error('The approval page did not return the review form.');
    }
    expect(form.review).toEqual(review);
    const approved = await call({ method: 'POST', headers: { ...headers, origin },
      body: new URLSearchParams({ csrf_token: form.csrfToken, decision: 'approve' }) });
    expect(approved.status).toBe(200);
    expect(decide).toHaveBeenCalledWith({ id, subject: 'owner', decision: 'approved' });
  });

  it('admits anonymous Starter Ory queries only when credentials are absent and rejects invalid sessions', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    const fetchSession = vi.fn(async () => Response.json({ error: 'unauthorized' }, { status: 401 }));
    vi.stubGlobal('fetch', fetchSession);
    const request = (headers?: HeadersInit) => new Request('http://research.example.test/queries/public/snapshot', {
      method: 'POST', ...(headers ? { headers } : {}),
    });

    await expect(authenticateOptionalAgenticProfileRequest(request(), 'starter')).resolves.toEqual({ state: 'absent' });
    await expect(authenticateOptionalAgenticProfileRequest(request({ authorization: 'Bearer invalid' }), 'starter'))
      .resolves.toEqual({ state: 'rejected' });
    expect(fetchSession).not.toHaveBeenCalled();
    await expect(authenticateOptionalAgenticProfileRequest(request({ cookie: 'ory_kratos_session=invalid' }), 'starter'))
      .resolves.toEqual({ state: 'rejected' });
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });

  it('rejects partial supervisor identity endpoint bindings', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');

    await expect(readyAgenticProfileIdentity('starter')).rejects.toThrow(
      'requires complete supervisor-provided public, admin, and issuer runtime bindings',
    );
  });

  it('ignores historical installation discriminators for the selected Starter binding', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'historical-deployment',
      profile: 'external',
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    vi.stubGlobal('fetch', async () => Response.json({}));

    await expect(readyAgenticProfileIdentity('starter')).resolves.toBeUndefined();
  });

  it.each(['dedicated', 'external'] as const)(
    'does not let projected Starter endpoints replace %s identity authority',
    async (profile) => {
      const external = profile === 'external';
      vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
        name: `research-${profile}`,
        profile,
        providers: {
          identity: external
            ? {
                kind: 'ory',
                issuer: 'https://identity.example.test',
                publicUrl: 'https://identity-public.example.test',
                adminUrl: 'https://identity-admin.example.test',
              }
            : { issuer: 'https://identity.research.example.test' },
        },
      }));
      vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
      vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        requests.push(new Request(input).url);
        return Response.json({});
      });

      await readyAgenticProfileIdentity(profile);

      expect(requests).not.toEqual(expect.arrayContaining([
        expect.stringContaining('127.0.0.1'),
      ]));
    },
  );

  it.each(['dedicated', 'external'] as const)(
    'ignores partial unselected Starter endpoint projection for %s identity',
    async (profile) => {
      const external = profile === 'external';
      vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
        name: `research-${profile}`,
        profile,
        providers: {
          identity: external
            ? {
                kind: 'ory',
                issuer: 'https://identity.example.test',
                publicUrl: 'https://identity-public.example.test',
                adminUrl: 'https://identity-admin.example.test',
              }
            : { issuer: 'https://identity.research.example.test' },
        },
      }));
      vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
      vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
      vi.stubGlobal('fetch', async () => Response.json({}));

      await expect(readyAgenticProfileIdentity(profile)).resolves.toBeUndefined();
    },
  );

  it('translates Ory browser flows without returning provider-native payloads', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research-dedicated',
      profile: 'dedicated',
      providers: {
        identity: { issuer: 'https://identity.research.example.test' },
      },
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      id: 'flow-1',
      request_url:
        'https://identity.research.example.test/self-service/login?flow=flow-1',
      ui: {
        nodes: [{ attributes: { name: 'csrf_token', value: 'private' } }],
      },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'set-cookie': 'ory_flow=private; HttpOnly; SameSite=Lax',
      },
    }));

    const response = await handleAgenticProfileIdentityRequest(
      new Request(
        'https://research.example.test/__archimancy/v1/identity/flows/login',
        { method: 'POST' },
      ),
      'dedicated',
    );
    const body = await response.text();
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    expect(body).toContain('"flowKind":"login"');
    expect(body).not.toContain('csrf_token');
    expect(body).not.toContain('private');
  });

  it('maps a neutral transition onto Kratos and returns its field-level rejection', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    const posted: unknown[] = [];
    const flow = (messages: unknown[] = []) => ({
      id: 'flow-1', request_url: 'http://127.0.0.1:44330/self-service/registration/browser',
      ui: { messages, nodes: [
        { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'private' }, messages: [], meta: {} },
        { type: 'input', group: 'default', attributes: { name: 'traits.email', type: 'email', required: true }, messages: [], meta: { label: { text: 'Email address' } } },
      ] },
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === 'GET') return Response.json(flow());
      posted.push(await request.json());
      return Response.json(flow([{ id: 4000007, text: 'An account with the same identifier exists already.', type: 'error' }]), { status: 400 });
    });
    const call = (body: unknown) => handleAgenticProfileIdentityRequest(new Request(
      'https://research.example.test/__archimancy/v1/identity/flows/register~flow-1/transitions/password',
      { method: 'POST', body: JSON.stringify(body), headers: { cookie: 'csrf_token_a=private' } },
    ), 'starter');

    const response = await call({ password: 'secret', traits: { email: 'person@example.test' } });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      protocol: 'archimancy.identityHttp/v1alpha1',
      kind: 'error',
      code: 'invalid_request',
      message: 'An account with the same identifier exists already.',
      retryable: false,
      messages: [{ severity: 'error', text: 'An account with the same identifier exists already.', code: '4000007' }],
    });
    expect(posted).toEqual([{ method: 'password', password: 'secret', traits: { email: 'person@example.test' }, csrf_token: 'private' }]);

    const unsupported = await call({ email: 'person@example.test', password: 'secret' });
    expect(unsupported.status).toBe(400);
    await expect(unsupported.json()).resolves.toMatchObject({ code: 'invalid_request', message: expect.stringContaining('"email"') });
    expect(posted).toHaveLength(1);
  });

  it('reports a provider refusal of a flow start as a refusal, not an invalid continuation', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    vi.stubGlobal('fetch', async () => Response.json({ error: { id: 'self_service_flow_return_to_forbidden', code: 400 } }, { status: 400 }));
    const response = await handleAgenticProfileIdentityRequest(new Request(
      'https://research.example.test/__archimancy/v1/identity/flows/login', { method: 'POST' },
    ), 'starter');
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: 'invalid_request', message: 'The identity provider refused this request.',
    });
  });

  it('upgrades forwarded HTTPS origin matching the configured HTTPS Kratos issuer for browser continuations', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://s1.staging.example.test');
    const seenUrls: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      seenUrls.push(String(input));
      return new Response(JSON.stringify({
        id: 'flow-cdn-https',
        request_url: 'https://s1.staging.example.test/__archimancy/ory/kratos/self-service/registration?flow=flow-cdn-https',
        ui: { nodes: [] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const response = await handleAgenticProfileIdentityRequest(
      new Request('http://s1.staging.example.test/__archimancy/v1/identity/flows/register', {
        method: 'POST',
        headers: { 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ continuation: { returnTo: '/account' } }),
      }),
      'starter',
    );
    expect(response.status).toBe(201);
    expect(seenUrls[0]).toContain(
      `return_to=${encodeURIComponent('https://s1.staging.example.test/account')}`,
    );
  });

  it('preserves only validated local identity continuations across profile flows', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research-dedicated',
      profile: 'dedicated',
      providers: { identity: { issuer: 'https://identity.research.example.test' } },
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return new Response(JSON.stringify({
        id: 'flow-continuation',
        request_url: 'https://identity.research.example.test/self-service/login?flow=flow-continuation',
        ui: { nodes: [] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const valid = '/app/library?variant=alpha&filter=recent#results';
    const response = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/login', {
        method: 'POST',
        body: JSON.stringify({ continuation: { returnTo: valid } }),
      }),
      'dedicated',
    );
    expect(response.status).toBe(201);
    expect(requests[0]?.url).toContain(
      `return_to=${encodeURIComponent(`https://research.example.test${valid}`)}`,
    );

    for (const kind of ['register', 'verify'] as const) {
      const sibling = await handleAgenticProfileIdentityRequest(
        new Request(`https://research.example.test/__archimancy/v1/identity/flows/${kind}`, {
          method: 'POST',
          body: JSON.stringify({ continuation: { returnTo: valid } }),
        }),
        'dedicated',
      );
      expect(sibling.status).toBe(201);
    }

    const absent = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
      'dedicated',
    );
    expect(absent.status).toBe(201);
    expect(requests[1]?.url).toContain(
      `return_to=${encodeURIComponent('https://research.example.test')}`,
    );

    const safeEncoded = '/app/library?label=%E2%9C%93#section-%F0%9F%94%92';
    const safeEncodedResponse = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/login', {
        method: 'POST',
        body: JSON.stringify({ continuation: { returnTo: safeEncoded } }),
      }),
      'dedicated',
    );
    expect(safeEncodedResponse.status).toBe(201);
    expect(requests[4]?.url).toContain(
      `return_to=${encodeURIComponent(`https://research.example.test${safeEncoded}`)}`,
    );

    for (const returnTo of [
      'https://evil.example.test/account',
      '//evil.example.test/account',
      '/%2F%2Fevil.example.test/account',
      '/\\evil.example.test/account',
      '/app/library%ZZ',
      '/%5cevil.example.test',
      '/%5C%5Cevil.example.test',
      '/%09evil.example.test',
      '/%0Devil.example.test',
      '/%1Fevil.example.test',
      '/app?next=%5cevil.example.test',
      '/app?x=%09',
      '/app?x=%0D',
      '/app?x=%1F',
      '/app#%5cevil.example.test',
      '/app#x%09',
      '/app#x%0D',
      '/app#x%1F',
      '/app?x=%ZZ',
      '/app#%ZZ',
    ]) {
      const invalid = await handleAgenticProfileIdentityRequest(
        new Request('https://research.example.test/__archimancy/v1/identity/flows/login', {
          method: 'POST',
          body: JSON.stringify({ continuation: { returnTo } }),
        }),
        'dedicated',
      );
      expect(invalid.status).toBe(400);
    }
    const unsupported = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/login', {
        method: 'POST',
        body: JSON.stringify({ continuation: { returnTo: valid, provider: 'ory' } }),
      }),
      'dedicated',
    );
    expect(unsupported.status).toBe(400);
    expect(requests).toHaveLength(5);
  });

  it('probes the chart service ports for the dedicated Ory boundary', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research-dedicated',
      profile: 'dedicated',
      providers: {
        identity: { issuer: 'https://identity.research.example.test' },
      },
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return Response.json({});
    });

    await readyAgenticProfileIdentity('dedicated');

    expect(requests.map((request) => request.url).sort()).toEqual([
      'http://research-identity-kratos-admin.research-system.svc.cluster.local/health/ready',
      'http://research-identity-kratos-public.research-system.svc.cluster.local/health/ready',
    ]);
  });

  it('uses only explicit externally owned Ory endpoints and probes both surfaces', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research',
      profile: 'external',
      providers: {
        identity: {
          kind: 'ory',
          issuer: 'https://identity.example.test',
          publicUrl: 'https://identity-public.example.test',
          adminUrl: 'https://identity-admin.example.test',
        },
      },
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return Response.json({});
    });

    await readyAgenticProfileIdentity('external');

    expect(requests.map((request) => request.url).sort()).toEqual([
      'https://identity-admin.example.test/health/ready',
      'https://identity-public.example.test/health/ready',
    ]);
  });

  it('fails closed when the runtime profile and requested adapter disagree', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research',
      profile: 'starter',
    }));
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');

    await expect(readyAgenticProfileIdentity('dedicated')).rejects.toThrow(
      'Agentic dedicated identity received installation profile "starter".',
    );
  });

  it('fails closed when a dedicated runtime has no compiler-provided logical application name', async () => {
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research-dedicated',
      profile: 'dedicated',
      providers: {
        identity: { issuer: 'https://identity.research.example.test' },
      },
    }));
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research-system');

    await expect(readyAgenticProfileIdentity('dedicated')).rejects.toThrow(
      'Agentic Ory identity requires ARCHIMANCY_APPLICATION_NAME.',
    );
  });

  it('fails closed on disabled recovery and verification flows and reflects env flags in account capabilities', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'false');
    vi.stubEnv('ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', 'false');
    const fetchSpy = vi.fn(async () => Response.json(sessionFixture()));
    vi.stubGlobal('fetch', fetchSpy);

    const recoverResponse = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover', { method: 'POST' }),
      'starter',
    );
    expect(recoverResponse.status).toBe(404);
    await expect(recoverResponse.json()).resolves.toMatchObject({
      code: 'flow_disabled',
    });

    const verifyResponse = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/verify', { method: 'POST' }),
      'starter',
    );
    expect(verifyResponse.status).toBe(404);
    await expect(verifyResponse.json()).resolves.toMatchObject({
      code: 'flow_disabled',
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    const accountResponse = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/account', {
        headers: { cookie: 'ory_kratos_session=token-1' },
      }),
      'starter',
    );
    expect(accountResponse.status).toBe(200);
    await expect(accountResponse.json()).resolves.toMatchObject({
      capabilities: {
        recovery: false,
        verification: false,
      },
    });
  });

  it('maps Kratos self_service_flow_disabled errors to HTTP 404 flow_disabled', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'true');
    vi.stubGlobal('fetch', async () => Response.json(
      { error: { id: 'self_service_flow_disabled', code: 404 } },
      { status: 404 },
    ));

    const response = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover', { method: 'POST' }),
      'starter',
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'flow_disabled',
    });
  });

  it('completes recover and verify code transitions on the public origin without leaking internal Kratos hosts', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://identity-kratos-public.research.svc.cluster.local:4433');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://identity-kratos-admin.research.svc.cluster.local:4434');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://research.example.test');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'true');
    vi.stubEnv('ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', 'true');
    const kratosOrigin = 'http://identity-kratos-public.research.svc.cluster.local:4433';
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/self-service/recovery/browser') {
        return Response.json({
          id: 'rec-42',
          state: 'choose_method',
          request_url: `${kratosOrigin}/self-service/recovery/browser`,
          ui: {
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-42' } },
              { type: 'input', group: 'code', attributes: { name: 'email', type: 'email', required: true } },
            ],
          },
        });
      }
      if (url.pathname === '/self-service/recovery/flows') {
        return Response.json({
          id: 'rec-42',
          state: 'choose_method',
          ui: {
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-42' } },
              { type: 'input', group: 'code', attributes: { name: 'code', type: 'text', required: true } },
            ],
          },
        });
      }
      if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
        const body: unknown = JSON.parse(String(init.body));
        if (body && typeof body === 'object' && Reflect.get(body, 'email')) {
          return Response.json({
            id: 'rec-42',
            state: 'sent_email',
            ui: {
              nodes: [
                { type: 'input', group: 'code', attributes: { name: 'code', type: 'text', required: true } },
              ],
            },
          });
        }
        return Response.json({
          id: 'rec-42',
          state: 'passed_challenge',
          continue_with: [
            { action: 'show_settings_ui', flow: { id: 'set-77', url: `${kratosOrigin}/self-service/settings?flow=set-77` } },
          ],
          ui: { nodes: [] },
        });
      }
      if (url.pathname === '/self-service/verification/browser') {
        return Response.json({
          id: 'ver-88',
          state: 'choose_method',
          request_url: `${kratosOrigin}/self-service/verification/browser`,
          ui: {
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-88' } },
              { type: 'input', group: 'code', attributes: { name: 'email', type: 'email', required: true } },
            ],
          },
        });
      }
      if (url.pathname === '/self-service/verification/flows') {
        return Response.json({
          id: 'ver-88',
          state: 'choose_method',
          ui: {
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-88' } },
              { type: 'input', group: 'code', attributes: { name: 'email', type: 'email', required: true } },
            ],
          },
        });
      }
      if (url.pathname === '/self-service/verification' && init?.method === 'POST') {
        const body: unknown = JSON.parse(String(init.body));
        if (body && typeof body === 'object' && Reflect.get(body, 'email')) {
          return Response.json({
            id: 'ver-88',
            state: 'sent_email',
            ui: {
              nodes: [
                { type: 'input', group: 'code', attributes: { name: 'code', type: 'text', required: true } },
              ],
            },
          });
        }
        return Response.json({ id: 'ver-88', state: 'passed_challenge', ui: { nodes: [] } });
      }
      throw new Error(`Unexpected fetch: ${url.toString()}`);
    });

    const startRes = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
      'starter',
    );
    expect(startRes.status).toBe(201);
    const startJson: unknown = await startRes.json();
    expect(startJson).toMatchObject({
      id: 'recover~rec-42',
      continuationUri: 'https://research.example.test/recover?flow=rec-42',
    });
    expect(String(Reflect.get(Object(startJson), 'continuationUri'))).not.toContain('identity-kratos-public');

    const sendRes = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~rec-42/transitions/code', {
        method: 'POST',
        body: JSON.stringify({ email: 'person@example.test' }),
      }),
      'starter',
    );
    expect(sendRes.status).toBe(200);
    await expect(sendRes.json()).resolves.toMatchObject({
      state: 'active',
      fields: [{ key: 'code', kind: 'code' }],
    });

    const finishRes = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~rec-42/transitions/code', {
        method: 'POST',
        body: JSON.stringify({ code: '987654' }),
      }),
      'starter',
    );
    expect(finishRes.status).toBe(200);
    const finishJson: unknown = await finishRes.json();
    expect(finishJson).toMatchObject({
      state: 'complete',
      continuationUri: 'https://research.example.test/account?flow=set-77',
    });
    expect(String(Reflect.get(Object(finishJson), 'continuationUri'))).not.toContain('identity-kratos-public');

    // One-shot POST /flows/verify with { email } advances straight to the code step.
    const oneShotVerify = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/verify', {
        method: 'POST',
        body: JSON.stringify({ email: 'person@example.test' }),
      }),
      'starter',
    );
    expect(oneShotVerify.status).toBe(201);
    await expect(oneShotVerify.json()).resolves.toMatchObject({
      id: 'verify~ver-88',
      state: 'active',
      fields: [{ key: 'code', kind: 'code' }],
    });
  });

  it('fails closed on recover and verify transitions when flows are disabled', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://127.0.0.1:44340');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'http://127.0.0.1:44330');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'false');
    vi.stubEnv('ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', 'false');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const recTransition = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~r1/transitions/code', {
        method: 'POST',
        body: JSON.stringify({ code: '123456' }),
      }),
      'starter',
    );
    expect(recTransition.status).toBe(404);
    await expect(recTransition.json()).resolves.toMatchObject({ code: 'flow_disabled' });

    const verTransition = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/verify~v1/transitions/code', {
        method: 'POST',
        body: JSON.stringify({ code: '123456' }),
      }),
      'starter',
    );
    expect(verTransition.status).toBe(404);
    await expect(verTransition.json()).resolves.toMatchObject({ code: 'flow_disabled' });

    const recGet = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~r1', { method: 'GET' }),
      'starter',
    );
    expect(recGet.status).toBe(404);
    await expect(recGet.json()).resolves.toMatchObject({ code: 'flow_disabled' });

    const verGet = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/verify~v1', { method: 'GET' }),
      'starter',
    );
    expect(verGet.status).toBe(404);
    await expect(verGet.json()).resolves.toMatchObject({ code: 'flow_disabled' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects unsupported transitions and strips external continuationUri on recover/verify', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://identity-kratos-public.research.svc.cluster.local:4433');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://identity-kratos-admin.research.svc.cluster.local:4434');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://research.example.test');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'true');
    vi.stubEnv('ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', 'true');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/self-service/recovery/flows') {
        return Response.json({
          id: 'rec-ext',
          state: 'choose_method',
          ui: { nodes: [{ type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf' } }] },
        });
      }
      if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
        return Response.json(
          { redirect_browser_to: 'https://evil.example.test/redirect', ui: { nodes: [] } },
          { status: 422 },
        );
      }
      if (url.pathname === '/self-service/verification/browser') {
        return Response.json(
          { id: 'ver-ext', ui: { nodes: [] } },
          { status: 303, headers: { location: '//evil.example.test/redirect' } },
        );
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    const badTransition = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~rec-ext/transitions/password', {
        method: 'POST',
        body: JSON.stringify({ email: 'person@example.test' }),
      }),
      'starter',
    );
    expect(badTransition.status).toBe(400);
    await expect(badTransition.json()).resolves.toMatchObject({ code: 'invalid_request' });

    const external422 = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~rec-ext/transitions/code', {
        method: 'POST',
        body: JSON.stringify({ email: 'person@example.test' }),
      }),
      'starter',
    );
    expect(external422.status).toBe(200);
    expect(Reflect.get(Object(await external422.json()), 'continuationUri')).toBeUndefined();

    const protoRelative = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/verify', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
      'starter',
    );
    expect(protoRelative.status).toBe(201);
    const protoJson = Object(await protoRelative.json());
    expect(Reflect.get(protoJson, 'continuationUri')).toBe('https://research.example.test/verify?flow=ver-ext');
  });

  it('completes recovery 422 -> settings flow password update with custom selfServiceUiPaths', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'research');
    vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'true');
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'research',
      profile: 'external',
      providers: {
        identity: {
          kind: 'ory',
          issuer: 'https://research.example.test',
          publicUrl: 'https://research.example.test',
          adminUrl: 'http://identity-kratos-admin.research.svc.cluster.local:4434',
          selfServiceUiPaths: {
            recovery: '/auth/reset',
            settings: '/auth/account',
          },
        },
      },
    }));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/self-service/recovery/flows') {
        return Response.json({
          id: 'rec-422-http',
          state: 'choose_method',
          ui: { nodes: [{ type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-r' } }] },
        });
      }
      if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
        return Response.json(
          {
            error: { id: 'browser_location_change_required' },
            redirect_browser_to: 'https://research.example.test/settings?flow=set-422-http',
            ui: { nodes: [] },
          },
          { status: 422, headers: { 'set-cookie': 'ory_session=priv-session; Path=/; HttpOnly' } },
        );
      }
      if (url.pathname === '/self-service/settings/flows') {
        return Response.json({
          id: 'set-422-http',
          state: 'show_form',
          ui: {
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-s' } },
              { type: 'input', group: 'password', attributes: { name: 'password', type: 'password', required: true } },
            ],
          },
        });
      }
      if (url.pathname === '/self-service/settings' && init?.method === 'POST') {
        return Response.json({
          id: 'set-422-http',
          state: 'success',
          identity: { id: 'human-1' },
          ui: { nodes: [], messages: [{ id: 1050001, text: 'Your changes have been saved!', type: 'success' }] },
        });
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    const recoverRes = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/recover~rec-422-http/transitions/code', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: JSON.stringify({ code: '123456' }),
      }),
      'external',
    );
    expect(recoverRes.status).toBe(200);
    expect(recoverRes.headers.get('set-cookie')).toContain('ory_session=priv-session');
    const recoverJson = Object(await recoverRes.json());
    expect(Reflect.get(recoverJson, 'state')).toBe('complete');
    expect(Reflect.get(recoverJson, 'continuationUri')).toBe('https://research.example.test/auth/account?flow=set-422-http');

    const getSettings = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/settings~set-422-http', {
        method: 'GET',
        headers: { cookie: 'ory_session=priv-session' },
      }),
      'external',
    );
    expect(getSettings.status).toBe(200);
    const getSettingsJson = Object(await getSettings.json());
    expect(Reflect.get(getSettingsJson, 'allowedTransitions')).toEqual(['password', 'profile']);

    const updatePassword = await handleAgenticProfileIdentityRequest(
      new Request('https://research.example.test/__archimancy/v1/identity/flows/settings~set-422-http/transitions/password', {
        method: 'POST',
        headers: { cookie: 'ory_session=priv-session' },
        body: JSON.stringify({ password: 'new-strong-password' }),
      }),
      'external',
    );
    expect(updatePassword.status).toBe(200);
    const updateJson = Object(await updatePassword.json());
    expect(Reflect.get(updateJson, 'state')).toBe('complete');
  });

  it('rate limits anonymous email-sending POST /flows/verify and /flows/recover requests and resets after the window', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-27T12:00:00.000Z'));
      vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'research');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'http://identity-kratos-public.research.svc.cluster.local:4433');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'http://identity-kratos-admin.research.svc.cluster.local:4434');
      vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://research.example.test');
      vi.stubEnv('ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'true');
      vi.stubEnv('ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', 'true');
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/browser')) {
          return Response.json(
            { id: 'rl-flow', ui: { nodes: [] } },
            { status: 303, headers: { location: 'https://research.example.test/verify?flow=rl-flow' } },
          );
        }
        if (url.pathname.endsWith('/flows')) {
          return Response.json({
            id: 'rl-flow',
            state: 'choose_method',
            ui: { nodes: [{ type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf' } }] },
          });
        }
        if (init?.method === 'POST') {
          return Response.json({ id: 'rl-flow', state: 'sent_email', ui: { nodes: [] } });
        }
        throw new Error(`Unexpected URL: ${url.toString()}`);
      });

      const makeVerifyRequest = (ip: string, email: string) =>
        handleAgenticProfileIdentityRequest(
          new Request('https://research.example.test/__archimancy/v1/identity/flows/verify', {
            method: 'POST',
            headers: { 'x-forwarded-for': ip },
            body: JSON.stringify({ email }),
          }),
          'starter',
        );

      for (let i = 0; i < 10; i += 1) {
        // Rotate a spoofed leftmost X-Forwarded-For hop; the rightmost real client IP still shares one bucket.
        const res = await makeVerifyRequest(`192.0.2.${i}, 203.0.113.50`, `user-${i}@example.test`);
        expect(res.status).toBe(201);
      }
      const blockedByIp = await makeVerifyRequest('192.0.2.250, 203.0.113.50', 'user-extra@example.test');
      expect(blockedByIp.status).toBe(429);
      expect(Number(blockedByIp.headers.get('retry-after'))).toBeGreaterThan(0);
      await expect(blockedByIp.json()).resolves.toMatchObject({ code: 'rate_limited', retryable: true });

      // Cross-IP spray targeting the same email address is also limited.
      for (let i = 0; i < 5; i += 1) {
        const res = await makeVerifyRequest(`203.0.113.${60 + i}`, 'target@example.test');
        expect(res.status).toBe(201);
      }
      const blockedByEmail = await makeVerifyRequest('203.0.113.99', 'TARGET@example.test');
      expect(blockedByEmail.status).toBe(429);
      await expect(blockedByEmail.json()).resolves.toMatchObject({ code: 'rate_limited', retryable: true });

      // After the 60s window expires, requests are allowed again.
      vi.advanceTimersByTime(61_000);
      const afterWindow = await makeVerifyRequest('203.0.113.50', 'target@example.test');
      expect(afterWindow.status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes other active sessions while preserving the current session, surfacing userAgent, and blocking cross-origin DELETE', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'notes-ns');
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'notes',
      profile: 'dedicated',
      providers: {
        identity: {
          kind: 'ory',
          issuer: 'https://auth.example.test',
          publicUrl: 'http://kratos-public.internal',
          adminUrl: 'http://kratos-admin.internal',
        },
      },
    }));
    const deleted: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.endsWith('/sessions/whoami')) {
        return Response.json({ ...sessionFixture(), id: 'session-current', devices: [{ user_agent: 'CurrentAgent/1.0' }] });
      }
      const parsed = new URL(url);
      if (method === 'GET' && parsed.pathname === '/admin/identities/human-1/sessions' && parsed.searchParams.get('active') === 'true') {
        return Response.json([
          { ...sessionFixture(), id: 'session-current', active: true, devices: [{ user_agent: 'CurrentAgent/1.0' }] },
          { ...sessionFixture(), id: 'session-other', active: true, devices: [{ user_agent: 'OtherAgent/2.0' }] },
        ]);
      }
      if (method === 'DELETE' && url.includes('/admin/sessions/')) {
        deleted.push(url.split('/').at(-1) ?? '');
        return new Response(null, { status: 204 });
      }
      return Response.json({}, { status: 404 });
    }));

    // Cross-origin DELETE is rejected before calling Kratos.
    const crossOrigin = await handleAgenticProfileIdentityRequest(
      new Request('https://auth.example.test/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'https://evil.example.test', cookie: 'ory_kratos_session=tok' },
      }),
      'dedicated',
    );
    expect(crossOrigin.status).toBe(403);
    expect(deleted).toEqual([]);

    // Same-origin DELETE revokes only non-current sessions and preserves current + userAgent.
    const response = await handleAgenticProfileIdentityRequest(
      new Request('https://auth.example.test/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'https://auth.example.test', cookie: 'ory_kratos_session=tok' },
      }),
      'dedicated',
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      kind: 'session-device-list',
      items: [{ id: 'session-current', current: true, active: true, userAgent: 'CurrentAgent/1.0' }],
    });
    expect(deleted).toEqual(['session-other']);
  });

  it('allows https Origin matching external publicUrl on http pod requests when publicUrl differs from issuer', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'notes-ns');
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'notes',
      profile: 'external',
      providers: {
        identity: {
          kind: 'ory',
          issuer: 'https://auth.example.com',
          publicUrl: 'https://app.example.com',
          adminUrl: 'http://kratos-admin.notes-ns.svc.cluster.local',
        },
      },
    }));
    const deleted: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.endsWith('/sessions/whoami')) {
        return Response.json({ ...sessionFixture(), id: 'session-current' });
      }
      const parsed = new URL(url);
      if (method === 'GET' && parsed.pathname === '/admin/identities/human-1/sessions' && parsed.searchParams.get('active') === 'true') {
        return Response.json([
          { ...sessionFixture(), id: 'session-current', active: true },
          { ...sessionFixture(), id: 'session-other', active: true },
        ]);
      }
      if (method === 'DELETE' && url.includes('/admin/sessions/')) {
        deleted.push(url.split('/').at(-1) ?? '');
        return new Response(null, { status: 204 });
      }
      return Response.json({}, { status: 404 });
    }));

    const deniedCross = await handleAgenticProfileIdentityRequest(
      new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'https://evil.example.com', cookie: 'ory_kratos_session=tok' },
      }),
      'external',
    );
    expect(deniedCross.status).toBe(403);

    const deniedDowngrade = await handleAgenticProfileIdentityRequest(
      new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'http://app.example.com', cookie: 'ory_kratos_session=tok' },
      }),
      'external',
    );
    expect(deniedDowngrade.status).toBe(403);
    expect(deleted).toEqual([]);

    const allowed = await handleAgenticProfileIdentityRequest(
      new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'https://app.example.com', cookie: 'ory_kratos_session=tok' },
      }),
      'external',
    );
    expect(allowed.status).toBe(200);
    expect(deleted).toEqual(['session-other']);
  });

  it('rejects cross-origin and opaque Origin on all mutating profile identity routes while allowing same-origin and absent Origin', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');
    vi.stubEnv('ARCHIMANCY_NAMESPACE', 'notes-ns');
    vi.stubEnv('ARCHIMANCY_INSTALLATION_SPEC', JSON.stringify({
      name: 'notes',
      profile: 'external',
      providers: {
        identity: {
          kind: 'ory',
          issuer: 'https://auth.example.com',
          publicUrl: 'https://app.example.com',
          adminUrl: 'http://kratos-admin.notes-ns.svc.cluster.local',
        },
      },
    }));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.endsWith('/sessions/whoami')) {
        return Response.json({ ...sessionFixture(), id: 'session-current' });
      }
      if (url.includes('/self-service/logout/browser')) {
        return Response.json({ logout_url: 'https://app.example.com/logout', logout_token: 'logout-1' });
      }
      if (url.includes('/self-service/logout?token=')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/self-service/login/browser')) {
        return Response.json({
          id: 'flow-login-1',
          type: 'browser',
          request_url: 'https://app.example.com/self-service/login/browser',
          ui: {
            action: 'https://app.example.com/self-service/login?flow=flow-login-1',
            method: 'POST',
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-1' } },
              { type: 'input', group: 'password', attributes: { name: 'identifier', type: 'text' } },
              { type: 'input', group: 'password', attributes: { name: 'password', type: 'password' } },
            ],
          },
        });
      }
      if (url.includes('/self-service/login/flows')) {
        return Response.json({
          id: 'flow-login-1',
          type: 'browser',
          request_url: 'https://app.example.com/self-service/login/browser',
          ui: {
            action: 'https://app.example.com/self-service/login?flow=flow-login-1',
            method: 'POST',
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-1' } },
              { type: 'input', group: 'password', attributes: { name: 'identifier', type: 'text' } },
              { type: 'input', group: 'password', attributes: { name: 'password', type: 'password' } },
            ],
          },
        });
      }
      if (method === 'POST' && url.includes('/self-service/login?flow=flow-login-1')) {
        return Response.json({ session: { ...sessionFixture(), id: 'session-current' } });
      }
      if (url.includes('/self-service/settings/browser')) {
        return Response.json({
          id: 'flow-settings-1',
          type: 'browser',
          request_url: 'https://app.example.com/self-service/settings/browser',
          ui: {
            action: 'https://app.example.com/self-service/settings?flow=flow-settings-1',
            method: 'POST',
            nodes: [
              { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-s1' } },
            ],
          },
        });
      }
      const parsed = new URL(url);
      if (method === 'GET' && parsed.pathname === '/admin/identities/human-1/sessions') {
        return Response.json([
          { ...sessionFixture(), id: 'session-current', active: true },
          { ...sessionFixture(), id: 'session-other', active: true },
        ]);
      }
      if (method === 'DELETE' && url.includes('/admin/sessions/')) {
        return new Response(null, { status: 204 });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const routes: Array<{ method: string; path: string; body?: Record<string, unknown>; expectedStatus: number }> = [
      { method: 'POST', path: '/__archimancy/v1/identity/flows/login', body: {}, expectedStatus: 201 },
      {
        method: 'POST',
        path: '/__archimancy/v1/identity/flows/login~flow-login-1/transitions/password',
        body: { identifier: 'human@example.test', password: 'correct-horse-battery' },
        expectedStatus: 200,
      },
      { method: 'DELETE', path: '/__archimancy/v1/identity/session', expectedStatus: 200 },
      { method: 'DELETE', path: '/__archimancy/v1/identity/account/sessions', expectedStatus: 200 },
      { method: 'DELETE', path: '/__archimancy/v1/identity/account/sessions/session-other', expectedStatus: 200 },
      { method: 'POST', path: '/__archimancy/v1/identity/account/mfa', body: { method: 'totp' }, expectedStatus: 201 },
    ];

    for (const route of routes) {
      for (const badOrigin of ['https://evil.example', 'null']) {
        fetchSpy.mockClear();
        const rejected = await handleAgenticProfileIdentityRequest(
          new Request(`http://app.example.com${route.path}`, {
            method: route.method,
            headers: {
              origin: badOrigin,
              cookie: 'ory_kratos_session=tok',
              ...(route.body ? { 'content-type': 'application/json' } : {}),
            },
            ...(route.body ? { body: JSON.stringify(route.body) } : {}),
          }),
          'external',
        );
        expect(rejected.status, `${route.method} ${route.path} with Origin ${badOrigin}`).toBe(403);
        await expect(rejected.json()).resolves.toMatchObject({
          kind: 'error',
          code: 'authorization_required',
          message: 'Cross-origin identity requests are not allowed.',
        });
        expect(fetchSpy, `${route.method} ${route.path} must reject before calling Kratos`).not.toHaveBeenCalled();
      }
    }

    for (const route of routes) {
      fetchSpy.mockClear();
      const downgrade = await handleAgenticProfileIdentityRequest(
        new Request(`http://app.example.com${route.path}`, {
          method: route.method,
          headers: {
            origin: 'http://app.example.com',
            cookie: 'ory_kratos_session=tok',
            ...(route.body ? { 'content-type': 'application/json' } : {}),
          },
          ...(route.body ? { body: JSON.stringify(route.body) } : {}),
        }),
        'external',
      );
      expect(downgrade.status, `${route.method} ${route.path} with downgraded Origin`).toBe(403);
      await expect(downgrade.json()).resolves.toMatchObject({
        kind: 'error',
        code: 'authorization_required',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    }

    for (const method of ['PUT', 'PATCH']) {
      fetchSpy.mockClear();
      const rejected = await handleAgenticProfileIdentityRequest(
        new Request('https://app.example.com/__archimancy/v1/identity/account', {
          method,
          headers: { origin: 'https://evil.example' },
        }),
        'external',
      );
      expect(rejected.status).toBe(403);
      await expect(rejected.json()).resolves.toMatchObject({ code: 'authorization_required' });
      expect(fetchSpy).not.toHaveBeenCalled();
    }

    // Same-origin and absent Origin (non-browser callers) both succeed on all mutating routes.
    for (const route of routes) {
      for (const origin of ['https://app.example.com', undefined]) {
        const response = await handleAgenticProfileIdentityRequest(
          new Request(`https://app.example.com${route.path}`, {
            method: route.method,
            headers: {
              ...(origin ? { origin } : {}),
              cookie: 'ory_kratos_session=tok',
              ...(route.body ? { 'content-type': 'application/json' } : {}),
            },
            ...(route.body ? { body: JSON.stringify(route.body) } : {}),
          }),
          'external',
        );
        expect(response.status, `${route.method} ${route.path} with Origin ${String(origin)}`).toBe(route.expectedStatus);
      }
    }

    // TLS-terminating proxy: http request with matching https publicUrl allows https Origin and passes the origin check.
    const proxied = await handleAgenticProfileIdentityRequest(
      new Request('http://app.example.com/__archimancy/v1/identity/account/sessions', {
        method: 'DELETE',
        headers: { origin: 'https://app.example.com', cookie: 'ory_kratos_session=tok' },
      }),
      'external',
    );
    expect(proxied.status).toBe(200);
  });

  it('rejects cross-origin and opaque Origin on mutating starter identity routes while allowing same-origin and absent Origin', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'notes');
    const routes: Array<{ method: string; path: string; body?: Record<string, unknown>; expectedStatus: number }> = [
      { method: 'POST', path: '/__archimancy/v1/identity/flows/login', body: {}, expectedStatus: 201 },
      {
        method: 'POST',
        path: '/__archimancy/v1/identity/flows/login~starter-login/transitions/password',
        body: { identifier: 'operator@example.test' },
        expectedStatus: 200,
      },
      { method: 'DELETE', path: '/__archimancy/v1/identity/session', expectedStatus: 200 },
    ];

    for (const route of routes) {
      for (const badOrigin of ['https://evil.example', 'null']) {
        const rejected = await handleAgenticStarterIdentityRequest(
          new Request(`http://127.0.0.1:4173${route.path}`, {
            method: route.method,
            headers: {
              origin: badOrigin,
              ...(route.body ? { 'content-type': 'application/json' } : {}),
            },
            ...(route.body ? { body: JSON.stringify(route.body) } : {}),
          }),
        );
        expect(rejected.status, `${route.method} ${route.path} with Origin ${badOrigin}`).toBe(403);
        await expect(rejected.json()).resolves.toMatchObject({
          kind: 'error',
          code: 'authorization_required',
          message: 'Cross-origin identity requests are not allowed.',
        });
      }
      for (const origin of ['http://127.0.0.1:4173', undefined]) {
        const response = await handleAgenticStarterIdentityRequest(
          new Request(`http://127.0.0.1:4173${route.path}`, {
            method: route.method,
            headers: {
              ...(origin ? { origin } : {}),
              ...(route.body ? { 'content-type': 'application/json' } : {}),
            },
            ...(route.body ? { body: JSON.stringify(route.body) } : {}),
          }),
        );
        expect(response.status, `${route.method} ${route.path} with Origin ${String(origin)}`).toBe(route.expectedStatus);
      }
    }
  });
});

function sessionFixture() {
  return {
    id: 'session-1',
    active: true,
    authentication_methods: [
      { method: 'password' },
      { method: 'totp' },
    ],
    identity: {
      id: 'human-1',
      schema_id: 'human',
      traits: { email: 'human@example.test' },
    },
  };
}
