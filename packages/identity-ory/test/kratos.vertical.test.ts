import { describe, expect, it } from 'vitest';
import {
  OryAdapterError,
  OryKratosIdentityAdapter,
} from '../src/index.js';

describe('Ory Kratos identity adapter', () => {
  it('returns genuinely verified pre-canonical evidence without reconstructing an admitted principal', async () => {
    let requests = 0;
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer: 'https://identity.example.test',
      fetch: async () => { requests++; return Response.json(sessionFixture()); },
    });
    const result = await adapter.authenticateEvidence(new Request('https://application.example.test/', {
      headers: { cookie: 'ory_kratos_session=verified' },
    }), { application: 'neutral', audience: ['neutral'], trustedContext: { issuer: 'https://identity.example.test' },
      now: new Date('2026-07-29T00:00:00.000Z') });
    expect(requests).toBe(1);
    expect(result).toMatchObject({
      kind: 'provider-identity-evidence',
      principal: { id: 'principal:neutral:ory:human-1', kind: 'human',
        identity: { id: 'identity:ory:human-1', issuer: 'https://identity.example.test', subject: 'human-1' },
        sessionId: 'session-1', roles: ['administrator', 'moderator'], audience: ['neutral'] },
      trustedContext: { issuer: 'https://identity.example.test' },
    });
    for (const key of ['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest']) {
      expect(Object.hasOwn(result?.principal ?? {}, key)).toBe(false);
    }
  });

  it.each(['unauthorized', 'inactive', 'expired'])(
    'keeps %s session evidence unavailable before any projection', async mode => {
      const fixture = sessionFixture();
      const adapter = new OryKratosIdentityAdapter({
        publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer: 'https://identity.example.test',
        fetch: async () => mode === 'unauthorized' ? Response.json({}, { status: 401 })
          : Response.json({ ...fixture, ...(mode === 'inactive' ? { active: false }
            : { expires_at: '2026-07-28T00:00:00.000Z' }) }),
      });
      await expect(adapter.authenticateEvidence(new Request('https://application.example.test/', {
        headers: { cookie: 'ory_kratos_session=verified' },
      }), { application: 'neutral', audience: ['neutral'], trustedContext: {},
        now: new Date('2026-07-29T00:00:00.000Z') })).resolves.toBeUndefined();
    });

  it('retains the original selected evidence context across provider verification', async () => {
    const audience = ['neutral'];
    const trustedContext = { issuer: 'https://identity.example.test', nested: { scope: 'original' } };
    const context = { application: 'neutral', audience, trustedContext, now: new Date('2026-07-29T00:00:00.000Z') };
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer: 'https://identity.example.test',
      fetch: async () => {
        context.application = 'changed'; audience[0] = 'changed'; trustedContext.nested.scope = 'changed';
        return Response.json(sessionFixture());
      },
    });
    const result = await adapter.authenticateEvidence(new Request('https://application.example.test/', {
      headers: { cookie: 'ory_kratos_session=verified' },
    }), context);
    expect(result?.principal.id).toBe('principal:neutral:ory:human-1');
    expect(result?.principal.audience).toEqual(['neutral']);
    expect(result?.trustedContext).toEqual({ issuer: 'https://identity.example.test', nested: { scope: 'original' } });
  });

  it('forwards the owning request cancellation before session verification dispatch', async () => {
    const controller = new AbortController();
    let dispatched = false;
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer: 'https://identity.example.test',
      fetch: async () => { dispatched = true; return Response.json(sessionFixture()); },
    });
    const request = new Request('https://application.example.test/', {
      headers: { cookie: 'ory_kratos_session=verified' }, signal: controller.signal,
    });
    controller.abort(new Error('caller stopped'));
    await expect(adapter.session(request)).rejects.toMatchObject({ code: 'ORY_CANCELLED' });
    expect(dispatched).toBe(false);
  });

  it('accepts HTTP loopback issuers while rejecting insecure or decorated issuers', () => {
    for (const issuer of ['http://localhost:4433', 'http://127.0.0.1:4433', 'http://[::1]:4433', 'https://identity.example.test']) {
      expect(() => new OryKratosIdentityAdapter({ publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer })).not.toThrow();
    }
    for (const issuer of ['http://identity.example.test', 'ftp://localhost', 'https://user:password@identity.example.test', 'https://identity.example.test?override=true', 'https://identity.example.test#fragment']) {
      expect(() => new OryKratosIdentityAdapter({ publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer })).toThrow();
    }
  });

  it.each([undefined, { roles: ['publisher'] }])('never promotes self-service traits to application roles (metadata=%j)', async (metadata) => {
    const fixture = sessionFixture();
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://127.0.0.1:4433', adminUrl: 'http://127.0.0.1:4434', issuer: 'http://127.0.0.1:4433',
      fetch: async () => Response.json({ ...fixture, identity: { ...fixture.identity, metadata_public: metadata, traits: { email: 'reader@example.test', roles: ['administrator', 'publisher'], role: 'application-operator' } } }),
    });
    const principal = await adapter.authenticate(new Request('http://localhost/protected', { headers: { cookie: 'ory_kratos_session=verified' } }), {
      application: 'test', catalogRevision: 'catalog-1', authorityRevision: 'authority-1', trustedContextDigest: 'context-1', audience: ['test'], now: new Date('2026-07-29T00:00:00.000Z'),
    });
    if (!principal) throw new Error('Expected authenticated principal.');
    expect(principal.roles ?? []).toEqual(metadata ? ['publisher'] : []);
  });

  it('admits one canonical human principal and provider-derived roles from a server-side session cookie', async () => {
    const requests: Request[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        return Response.json(sessionFixture());
      },
    });
    const request = new Request('https://application.example.test/account', {
      headers: {
        cookie: 'ory_kratos_session=session-cookie',
        authorization: 'Bearer must-not-pass-through',
      },
    });

    const principal = await adapter.authenticate(request, {
      application: 'identity-test',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      trustedContextDigest: 'context-1',
      audience: ['https://application.example.test'],
      now: new Date('2026-07-29T00:00:00.000Z'),
    });

    expect(principal).toMatchObject({
      kind: 'human',
      identity: {
        id: 'identity:ory:human-1',
        issuer: 'https://identity.example.test',
        subject: 'human-1',
      },
      sessionId: 'session-1',
      authenticationMethod: 'ory:password+totp',
      authorityRevision: 'authority-1',
      roles: ['administrator', 'moderator'],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      'http://kratos-public.identity.svc/sessions/whoami',
    );
    expect(requests[0]?.headers.get('cookie')).toBe(
      'ory_kratos_session=session-cookie',
    );
    expect(requests[0]?.headers.has('authorization')).toBe(false);
  });

  it('reports the provider-held address of the signed-in identity, never a trait by name', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json({
        ...sessionFixture(),
        identity: { ...sessionFixture().identity, verifiable_addresses: [{ value: ' person@example.test ', verified: false }] },
      }),
    });
    const request = new Request('https://application.example.test', { headers: { cookie: 'ory_kratos_session=c' } });
    await expect(adapter.session(request)).resolves.toMatchObject({ contact: 'person@example.test' });
    const bare = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/', adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test', fetch: async () => Response.json(sessionFixture()),
    });
    expect((await bare.session(request)).contact).toBeUndefined();
  });

  it('rejects native session tokens unless the boundary opts in', async () => {
    let called = false;
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => {
        called = true;
        return Response.json(sessionFixture());
      },
    });

    await expect(
      adapter.session(
        new Request('https://application.example.test', {
          headers: { 'x-session-token': 'native-secret' },
        }),
      ),
    ).rejects.toMatchObject({
      code: 'ORY_UNAUTHORIZED',
      status: 401,
    });
    expect(called).toBe(false);
  });

  it('revokes through the admin endpoint and classifies missing sessions as expired', async () => {
    const requests: Request[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        if (request.method === 'DELETE') return new Response(null, { status: 204 });
        return Response.json(
          { error: { message: 'not found' } },
          { status: 404 },
        );
      },
    });

    await expect(adapter.revokeSession('session-1', 'local admission failed'))
      .resolves.toMatchObject({ revoked: true, sessionId: 'session-1' });
    await expect(adapter.sessionState('session-missing')).resolves.toBe(
      'expired',
    );
    expect(requests.map((request) => `${request.method} ${request.url}`))
      .toEqual([
        'DELETE http://kratos-admin.identity.svc/admin/sessions/session-1',
        'GET http://kratos-admin.identity.svc/admin/sessions/session-missing',
      ]);
  });

  it('lists one identity session set through the admin boundary without exposing provider payloads', async () => {
    const requests: Request[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        return Response.json({
          sessions: [{
            ...sessionFixture(),
            tokenized: 'must-not-cross',
          }],
        });
      },
    });

    const sessions = await adapter.identitySessions('human-1');

    expect(requests[0]?.url).toBe(
      'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?page_size=250',
    );
    expect(sessions).toEqual([{
      id: 'session-1',
      active: true,
      authenticationMethods: ['password', 'totp'],
      authenticatedAt: '2026-07-29T00:00:00.000Z',
      issuedAt: '2026-07-29T00:00:00.000Z',
      expiresAt: '2026-07-29T01:00:00.000Z',
    }]);
    expect(JSON.stringify(sessions)).not.toContain('must-not-cross');
  });

  it('lists the identity sessions when the provider answers with a bare JSON array', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json([sessionFixture()]),
    });
    await expect(adapter.identitySessions('human-1')).resolves.toMatchObject([{ id: 'session-1', active: true }]);
  });

  it('preserves trimmed device userAgent without fabricating GeoIP and omits blank values', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json([
        {
          ...sessionFixture(),
          id: 'session-with-ua',
          devices: [
            { id: 'd-empty', user_agent: '   ' },
            { id: 'd-browser', user_agent: '  Mozilla/5.0 (Macintosh) ExampleBrowser/1.0  ' },
          ],
        },
        {
          ...sessionFixture(),
          id: 'session-blank-ua',
          devices: [{ id: 'd-blank', user_agent: '' }],
        },
        {
          ...sessionFixture(),
          id: 'session-no-devices',
        },
      ]),
    });

    const sessions = await adapter.identitySessions('human-1');
    expect(sessions[0]).toMatchObject({
      id: 'session-with-ua',
      userAgent: 'Mozilla/5.0 (Macintosh) ExampleBrowser/1.0',
    });
    expect(Object.hasOwn(sessions[1] ?? {}, 'userAgent')).toBe(false);
    expect(Object.hasOwn(sessions[2] ?? {}, 'userAgent')).toBe(false);
    expect(JSON.stringify(sessions)).not.toMatch(/city|country|geoip|location/iu);
  });

  it('identitySessions paginates through all pages, deduplicates IDs, neutralizes untrusted hosts, and fails closed on cycles', async () => {
    const calls: string[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push(request.url);
        const url = new URL(request.url);
        expect(url.searchParams.has('active')).toBe(false);
        expect(url.searchParams.get('page_size')).toBe('250');
        const token = url.searchParams.get('page_token');
        if (!token) {
          return Response.json(
            [
              { ...sessionFixture(), id: 'session-1', active: true },
              { ...sessionFixture(), id: 'session-2', active: false },
            ],
            {
              headers: {
                link: '<https://untrusted.example.test/ignored?page_size=250&page_token=p2>; rel="next"',
              },
            },
          );
        }
        if (token === 'p2') {
          return Response.json([
            { ...sessionFixture(), id: 'session-2', active: false },
            { ...sessionFixture(), id: 'session-3', active: true },
          ]);
        }
        return Response.json({}, { status: 500 });
      },
    });

    const sessions = await adapter.identitySessions('human-1');
    expect(sessions.map((session) => ({ id: session.id, active: session.active }))).toEqual([
      { id: 'session-1', active: true },
      { id: 'session-2', active: false },
      { id: 'session-3', active: true },
    ]);
    expect(calls).toEqual([
      'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?page_size=250',
      'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?page_size=250&page_token=p2',
    ]);

    const cyclicAdapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json(
        [{ ...sessionFixture(), id: 'session-loop' }],
        {
          headers: {
            link: '</admin/identities/human-1/sessions?page_size=250&page_token=loop>; rel="next"',
          },
        },
      ),
    });
    await expect(cyclicAdapter.identitySessions('human-1')).rejects.toThrow(/repeating page token/u);
  });

  it('revokeOtherSessions revokes only other active sessions, never deletes the current session, and never calls bulk identity delete', async () => {
    const calls: { method: string; url: string }[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push({ method: request.method, url: request.url });
        if (request.method === 'GET') {
          return Response.json([
            { ...sessionFixture(), id: 'session-current', active: true, devices: [{ user_agent: 'CurrentDevice/1.0' }] },
            { ...sessionFixture(), id: 'session-other-1', active: true },
            { ...sessionFixture(), id: 'session-inactive', active: false },
            { ...sessionFixture(), id: 'session-other-2', active: true },
          ]);
        }
        if (request.method === 'DELETE' && request.url.includes('/admin/sessions/')) {
          return new Response(null, { status: 204 });
        }
        return Response.json({ unexpected: true }, { status: 500 });
      },
    });

    const result = await adapter.revokeOtherSessions('human-1', 'session-current', 'user-requested');
    expect(result.revokedCount).toBe(2);
    expect(result.revokedSessionIds).toEqual(['session-other-1', 'session-other-2']);
    expect(result.remainingSessions.map((session) => session.id)).toEqual(['session-current', 'session-inactive']);
    expect(result.remainingSessions[0]).toMatchObject({ id: 'session-current', userAgent: 'CurrentDevice/1.0' });
    expect(calls).toEqual([
      { method: 'GET', url: 'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?active=true&page_size=250' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-other-1' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-other-2' },
    ]);

    // Fails closed on empty or malformed current session ID before making any HTTP calls.
    calls.length = 0;
    await expect(adapter.revokeOtherSessions('human-1', '', 'user-requested')).rejects.toThrow(
      /URL-safe path segment/u,
    );
    await expect(adapter.revokeOtherSessions('human-1', 'a/b', 'user-requested')).rejects.toThrow(
      /URL-safe path segment/u,
    );
    expect(calls).toEqual([]);
  });

  it('revokeOtherSessions treats concurrent 404 on a non-current session as already gone and revokes remaining sessions', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === 'GET') {
          return Response.json([
            { ...sessionFixture(), id: 'session-current', active: true },
            { ...sessionFixture(), id: 'session-gone', active: true },
            { ...sessionFixture(), id: 'session-other', active: true },
          ]);
        }
        if (request.method === 'DELETE' && request.url.endsWith('/session-gone')) {
          return Response.json({ error: { message: 'not found' } }, { status: 404 });
        }
        if (request.method === 'DELETE' && request.url.endsWith('/session-other')) {
          return new Response(null, { status: 204 });
        }
        return Response.json({ unexpected: true }, { status: 500 });
      },
    });

    const result = await adapter.revokeOtherSessions('human-1', 'session-current', 'user-requested');
    expect(result.revokedCount).toBe(1);
    expect(result.revokedSessionIds).toEqual(['session-other']);
    expect(result.remainingSessions.map((session) => session.id)).toEqual(['session-current']);
  });

  it('revokeOtherSessions paginates through all active=true session pages, deduplicates IDs, and preserves current session on page 2', async () => {
    const calls: { method: string; url: string }[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push({ method: request.method, url: request.url });
        if (request.method === 'GET') {
          const url = new URL(request.url);
          expect(url.searchParams.get('active')).toBe('true');
          expect(url.searchParams.get('page_size')).toBe('250');
          const token = url.searchParams.get('page_token');
          if (!token) {
            return Response.json(
              [
                { ...sessionFixture(), id: 'session-p1-a', active: true },
                { ...sessionFixture(), id: 'session-p1-b', active: true },
              ],
              {
                headers: {
                  link: '</admin/identities/human-1/sessions?active=true&page_size=250&page_token=tok2>; rel="next"',
                },
              },
            );
          }
          if (token === 'tok2') {
            return Response.json(
              [
                { ...sessionFixture(), id: 'session-p1-b', active: true },
                { ...sessionFixture(), id: 'session-current', active: true, devices: [{ user_agent: 'CurrentDevice/2.0' }] },
                { ...sessionFixture(), id: 'session-p2-a', active: true },
              ],
              {
                headers: {
                  link: [
                    '</admin/identities/human-1/sessions?active=true&page_size=250&page_token=tok1>; rel="prev"',
                    '<https://untrusted.example.test/ignored?active=true&page_size=250&page_token=tok3>; rel="next"',
                  ].join(', '),
                },
              },
            );
          }
          if (token === 'tok3') {
            return Response.json([
              { ...sessionFixture(), id: 'session-p3-a', active: true },
            ]);
          }
          return Response.json({ unexpectedToken: token }, { status: 500 });
        }
        if (request.method === 'DELETE' && request.url.includes('/admin/sessions/')) {
          return new Response(null, { status: 204 });
        }
        return Response.json({ unexpected: true }, { status: 500 });
      },
    });

    const result = await adapter.revokeOtherSessions('human-1', 'session-current', 'user-requested');
    expect(result.revokedCount).toBe(4);
    expect(result.revokedSessionIds).toEqual([
      'session-p1-a',
      'session-p1-b',
      'session-p2-a',
      'session-p3-a',
    ]);
    expect(result.remainingSessions).toMatchObject([
      { id: 'session-current', userAgent: 'CurrentDevice/2.0' },
    ]);
    expect(calls).toEqual([
      { method: 'GET', url: 'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?active=true&page_size=250' },
      { method: 'GET', url: 'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?active=true&page_size=250&page_token=tok2' },
      { method: 'GET', url: 'http://kratos-admin.identity.svc/admin/identities/human-1/sessions?active=true&page_size=250&page_token=tok3' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-p1-a' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-p1-b' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-p2-a' },
      { method: 'DELETE', url: 'http://kratos-admin.identity.svc/admin/sessions/session-p3-a' },
    ]);
  });

  it('revokeOtherSessions fails closed on a repeating page_token cycle without deleting sessions', async () => {
    const deleteCalls: string[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === 'DELETE') {
          deleteCalls.push(request.url);
          return new Response(null, { status: 204 });
        }
        const token = new URL(request.url).searchParams.get('page_token');
        return Response.json(
          [{ ...sessionFixture(), id: token ? 'session-2' : 'session-1', active: true }],
          {
            headers: {
              link: '</admin/identities/human-1/sessions?active=true&page_size=250&page_token=tok2>; rel="next"',
            },
          },
        );
      },
    });

    await expect(
      adapter.revokeOtherSessions('human-1', 'session-current', 'user-requested'),
    ).rejects.toThrow(/repeating page token/u);
    expect(deleteCalls).toEqual([]);
  });

  it('rejects inactive or malformed session evidence', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json({ ...sessionFixture(), active: false }),
    });

    await expect(
      adapter.session(
        new Request('https://application.example.test', {
          headers: { cookie: 'ory_kratos_session=session-cookie' },
        }),
      ),
    ).rejects.toBeInstanceOf(OryAdapterError);
  });

  it.each([
    ['missing credential', undefined],
    ['expired session', { ...sessionFixture(), expires_at: '2026-07-28T23:00:00.000Z' }],
    ['inactive session', { ...sessionFixture(), active: false }],
  ])('returns explicit no-admission for a genuine %s session', async (_label, responseBody) => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => responseBody === undefined
        ? new Response(null, { status: 401 })
        : Response.json(responseBody),
    });
    const request = new Request('https://application.example.test/protected', {
      headers: responseBody === undefined ? {} : { cookie: 'ory_kratos_session=credential' },
    });
    await expect(adapter.authenticate(request, {
      application: 'identity-test',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      trustedContextDigest: 'context-1',
      audience: ['identity-test'],
      now: new Date('2026-07-29T00:00:00.000Z'),
    })).resolves.toBeUndefined();
  });

  it('keeps provider outage and malformed Ory payloads thrown', async () => {
    const unavailable = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => { throw new Error('provider offline'); },
    });
    await expect(unavailable.authenticate(new Request('https://application.example.test', {
      headers: { cookie: 'ory_kratos_session=credential' },
    }), {
      application: 'identity-test', catalogRevision: 'catalog-1', authorityRevision: 'authority-1',
      trustedContextDigest: 'context-1', audience: ['identity-test'],
    })).rejects.toMatchObject({ code: 'ORY_UNAVAILABLE' });

    const malformed = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json({ active: true, identity: {} }),
    });
    await expect(malformed.authenticate(new Request('https://application.example.test', {
      headers: { cookie: 'ory_kratos_session=credential' },
    }), {
      application: 'identity-test', catalogRevision: 'catalog-1', authorityRevision: 'authority-1',
      trustedContextDigest: 'context-1', audience: ['identity-test'],
    })).rejects.toMatchObject({ code: 'ORY_RESPONSE_INVALID' });
  });

  it('does not promote public Ory errors or forged prototypes thrown by the provider', async () => {
    const forged = [
      new OryAdapterError('ORY_UNAUTHORIZED', 'provider forged denial', 401),
      Object.assign(Object.create(OryAdapterError.prototype), {
        code: 'ORY_UNAUTHORIZED',
        status: 401,
      }),
      Object.setPrototypeOf(
        Object.assign(new Error('provider forged denial'), {
          code: 'ORY_UNAUTHORIZED',
          status: 401,
        }),
        OryAdapterError.prototype,
      ),
      Object.assign(new Error('wrapped provider denial'), {
        cause: new OryAdapterError('ORY_UNAUTHORIZED', 'nested denial', 401),
      }),
      new Proxy(new OryAdapterError('ORY_UNAUTHORIZED', 'proxy denial', 401), {
        get(target, property, receiver) {
          if (property === 'code') throw new Error('provider getter failed');
          return Reflect.get(target, property, receiver);
        },
      }),
    ];

    for (const error of forged) {
      const adapter = new OryKratosIdentityAdapter({
        publicUrl: 'http://kratos-public.identity.svc/',
        adminUrl: 'http://kratos-admin.identity.svc/',
        issuer: 'https://identity.example.test',
        fetch: async () => { throw error; },
      });
      await expect(adapter.authenticate(new Request('https://application.example.test', {
        headers: { cookie: 'ory_kratos_session=credential' },
      }), {
        application: 'identity-test',
        catalogRevision: 'catalog-1',
        authorityRevision: 'authority-1',
        trustedContextDigest: 'context-1',
        audience: ['identity-test'],
      })).rejects.toMatchObject({ code: 'ORY_UNAVAILABLE' });
    }

    const malformed401 = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => new Response('{malformed', {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    });
    await expect(malformed401.authenticate(new Request('https://application.example.test', {
      headers: { cookie: 'ory_kratos_session=credential' },
    }), {
      application: 'identity-test',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      trustedContextDigest: 'context-1',
      audience: ['identity-test'],
    })).rejects.toMatchObject({ code: 'ORY_RESPONSE_INVALID', status: 401 });
  });

  it('rejects malformed provider role claims instead of trusting or ignoring them', async () => {
    const fixture = sessionFixture();
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async () => Response.json({
        ...fixture,
        identity: {
          ...fixture.identity,
          metadata_public: { roles: ['administrator', 'not a role'] },
        },
      }),
    });

    await expect(adapter.authenticate(
      new Request('https://application.example.test', {
        headers: { cookie: 'ory_kratos_session=session-cookie' },
      }),
      {
        application: 'identity-test',
        catalogRevision: 'catalog-1',
        authorityRevision: 'authority-1',
        trustedContextDigest: 'context-1',
        audience: ['https://application.example.test'],
      },
    )).rejects.toMatchObject({ code: 'ORY_RESPONSE_INVALID' });
  });

  it('maps a neutral login onto the Kratos password payload with the flow CSRF token', async () => {
    const requests: { method: string; url: string; body?: unknown; cookie: string | null }[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push({
          method: request.method, url: request.url, cookie: request.headers.get('cookie'),
          ...(request.method === 'POST' ? { body: await request.json() } : {}),
        });
        if (request.url.includes('/browser') || request.method === 'GET') {
          return Response.json(kratosFlowFixture('flow-1', loginNodes()), {
            headers: { 'set-cookie': 'csrf_token_a=private; HttpOnly; SameSite=Lax' },
          });
        }
        return Response.json({ session: { id: 'session-1' }, continue_with: [] }, {
          headers: { 'set-cookie': 'ory_kratos_session=issued; HttpOnly; SameSite=Lax' },
        });
      },
    });

    const started = await adapter.beginBrowserFlow('login', {
      returnTo: 'https://application.example.test/account',
    });
    expect(started).toMatchObject({
      kind: 'login',
      providerFlowId: 'flow-1',
      setCookie: [expect.stringContaining('csrf_token_a=private')],
      fields: [
        { key: 'identifier', kind: 'identifier', type: 'text', required: true, label: 'Email address' },
        { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password', autocomplete: 'current-password' },
      ],
    });
    await expect(adapter.submitFlow('login', 'flow-1', {
      method: 'password',
      identifier: 'person@example.test',
      password: 'secret-value',
    }, { cookie: 'csrf_token_a=private' })).resolves.toMatchObject({
      state: 'complete',
      session: true,
      setCookie: expect.arrayContaining([expect.stringContaining('ory_kratos_session=issued')]),
    });
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET http://kratos-public.identity.svc/self-service/login/browser?return_to=https%3A%2F%2Fapplication.example.test%2Faccount',
      'GET http://kratos-public.identity.svc/self-service/login/flows?id=flow-1',
      'POST http://kratos-public.identity.svc/self-service/login?flow=flow-1',
    ]);
    expect(requests[2]).toMatchObject({
      cookie: 'csrf_token_a=private',
      body: { method: 'password', identifier: 'person@example.test', password: 'secret-value', csrf_token: 'csrf-private' },
    });
  });

  it('projects registration traits from the identity schema and reports field-level rejections', async () => {
    const posted: unknown[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === 'GET') return Response.json(kratosFlowFixture('flow-2', registrationNodes()));
        posted.push(await request.json());
        const nodes = registrationNodes().map(node => node.attributes.name === 'traits.consent'
          ? { ...node, messages: [{ id: 4000002, text: 'Property consent is missing.', type: 'error' }] }
          : node);
        return Response.json(kratosFlowFixture('flow-2', nodes), { status: 400 });
      },
    });

    const started = await adapter.beginBrowserFlow('register');
    expect(started.fields).toEqual([
      { key: 'traits.email', kind: 'trait', type: 'email', required: true, label: 'Email address', autocomplete: 'email' },
      { key: 'traits.nickname', kind: 'trait', type: 'text', required: false, label: 'Nickname', maxLength: 40 },
      { key: 'traits.consent', kind: 'trait', type: 'boolean', required: true, label: 'I agree' },
      { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password', autocomplete: 'new-password' },
    ]);
    const result = await adapter.submitFlow('register', 'flow-2', {
      method: 'password',
      identifier: 'ignored-for-registration',
      password: 'secret-value',
      traits: { email: 'person@example.test' },
    });
    expect(posted).toEqual([{
      method: 'password', password: 'secret-value', traits: { email: 'person@example.test' }, csrf_token: 'csrf-private',
    }]);
    expect(result).toMatchObject({
      state: 'rejected',
      messages: [{ severity: 'error', text: 'Property consent is missing.', code: '4000002', field: 'traits.consent' }],
    });
  });

  it.each([
    [403, 'continuity-lost'],
    [410, 'expired'],
  ] as const)('classifies a Kratos %i on submission as %s', async (status, state) => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => new Request(input, init).method === 'GET'
        ? Response.json(kratosFlowFixture('flow-3', loginNodes()))
        : Response.json({ error: { id: 'neutral', code: status } }, { status }),
    });
    await expect(adapter.submitFlow('login', 'flow-3', { method: 'password', identifier: 'a', password: 'b' }))
      .resolves.toMatchObject({ state });
  });

  it('ends the browser session by submitting the CSRF-bound logout token', async () => {
    const requests: string[] = [];
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc/',
      adminUrl: 'http://kratos-admin.identity.svc/',
      issuer: 'https://identity.example.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        expect(request.headers.get('cookie')).toBe('ory_session=private');
        requests.push(request.url);
        if (request.url.includes('/logout/browser')) {
          return Response.json({
            logout_url: 'https://identity.example.test/self-service/logout?token=opaque',
            logout_token: 'opaque',
          });
        }
        return new Response(null, { status: 204, headers: { 'set-cookie': 'ory_session=; Max-Age=0; Path=/' } });
      },
    });

    await expect(adapter.browserLogout(new Request('https://application.example.test', {
      headers: { cookie: 'ory_session=private' },
    }))).resolves.toEqual({ setCookie: ['ory_session=; Max-Age=0; Path=/'] });
    expect(requests).toEqual([
      'http://kratos-public.identity.svc/self-service/logout/browser',
      'http://kratos-public.identity.svc/self-service/logout?token=opaque',
    ]);
  });

  it('supports recover and verify code flows end-to-end and rewrites internal Kratos URLs to public origin', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc',
      adminUrl: 'http://kratos-admin.identity.svc',
      issuer: 'https://app.example.test',
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/self-service/recovery/browser') {
          return Response.json(kratosFlowFixture('rec-1', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-rec', required: true }),
            kratosNode('code', { name: 'email', type: 'email', required: true }, 'Email address'),
            kratosNode('code', { name: 'method', type: 'submit', value: 'code' }, 'Submit'),
          ]));
        }
        if (url.pathname === '/self-service/recovery/flows') {
          return Response.json(kratosFlowFixture('rec-1', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-rec', required: true }),
            kratosNode('code', { name: 'code', type: 'text', required: true }, 'Recovery code'),
          ]));
        }
        if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
          const payload: unknown = JSON.parse(String(init.body));
          if (payload && typeof payload === 'object' && Reflect.get(payload, 'email')) {
            return Response.json({
              ...kratosFlowFixture('rec-1', [
                kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-rec', required: true }),
                kratosNode('code', { name: 'code', type: 'text', required: true }, 'Recovery code'),
              ]),
              state: 'sent_email',
            });
          }
          expect(payload).toEqual({ method: 'code', code: '123456', csrf_token: 'csrf-rec' });
          return Response.json({
            ...kratosFlowFixture('rec-1', []),
            state: 'passed_challenge',
            continue_with: [
              {
                action: 'show_settings_ui',
                flow: { id: 'set-9', url: 'http://kratos-public.identity.svc/self-service/settings?flow=set-9' },
              },
            ],
          }, { headers: { 'set-cookie': 'ory_session=recovered; Path=/; HttpOnly' } });
        }
        if (url.pathname === '/self-service/verification/browser') {
          return Response.json(kratosFlowFixture('ver-1', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-ver', required: true }),
            kratosNode('code', { name: 'email', type: 'email', required: true }, 'Email address'),
          ]));
        }
        if (url.pathname === '/self-service/verification/flows') {
          return Response.json(kratosFlowFixture('ver-1', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-ver', required: true }),
            kratosNode('code', { name: 'code', type: 'text', required: true }, 'Verification code'),
          ]));
        }
        if (url.pathname === '/self-service/verification' && init?.method === 'POST') {
          const payload: unknown = JSON.parse(String(init.body));
          if (payload && typeof payload === 'object' && Reflect.get(payload, 'email')) {
            return Response.json({
              ...kratosFlowFixture('ver-1', [
                kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-ver', required: true }),
                kratosNode('code', { name: 'code', type: 'text', required: true }, 'Verification code'),
              ]),
              state: 'sent_email',
            });
          }
          return Response.json({ ...kratosFlowFixture('ver-1', []), state: 'passed_challenge' });
        }
        throw new Error(`Unexpected URL: ${url.toString()}`);
      },
    });

    const recStart = await adapter.beginBrowserFlow('recover');
    expect(recStart.redirectUri).toBe('https://app.example.test/recover?flow=rec-1');
    expect(recStart.fields.map(f => [f.key, f.kind])).toEqual([['email', 'email']]);

    const recSent = await adapter.submitFlow('recover', 'rec-1', { method: 'code', email: 'user@example.test' });
    expect(recSent.state).toBe('active');
    expect(recSent.fields.map(f => [f.key, f.kind])).toEqual([['code', 'code']]);

    const recDone = await adapter.submitFlow('recover', 'rec-1', { method: 'code', code: '123456' });
    expect(recDone.state).toBe('complete');
    expect(recDone.redirectUri).toBe('https://app.example.test/account?flow=set-9');
    expect(recDone.setCookie).toEqual(['ory_session=recovered; Path=/; HttpOnly']);

    const verStart = await adapter.beginBrowserFlow('verify');
    expect(verStart.redirectUri).toBe('https://app.example.test/verify?flow=ver-1');
    const verDone = await adapter.submitFlow('verify', 'ver-1', { method: 'code', code: '654321' });
    expect(verDone.state).toBe('complete');
  });

  it('strips untrusted external and protocol-relative continuation URIs on recover/verify continue_with and 422', async () => {
    let mode: 'evil-https' | 'evil-proto-relative' = 'evil-https';
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://kratos-public.identity.svc',
      adminUrl: 'http://kratos-admin.identity.svc',
      issuer: 'https://app.example.test',
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/self-service/recovery/flows') {
          return Response.json(kratosFlowFixture('rec-evil', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-evil', required: true }),
            kratosNode('code', { name: 'code', type: 'text', required: true }, 'Recovery code'),
          ]));
        }
        if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
          return Response.json({
            ...kratosFlowFixture('rec-evil', []),
            state: 'passed_challenge',
            continue_with: [
              {
                action: 'show_settings_ui',
                flow: {
                  url: mode === 'evil-https'
                    ? 'https://evil.example.test/phish'
                    : '//evil.example.test/phish',
                },
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url.toString()}`);
      },
    });

    const first = await adapter.submitFlow('recover', 'rec-evil', { method: 'code', code: '123456' });
    expect(first.state).toBe('complete');
    expect(first.redirectUri).toBeUndefined();

    mode = 'evil-proto-relative';
    const second = await adapter.submitFlow('recover', 'rec-evil', { method: 'code', code: '123456' });
    expect(second.state).toBe('complete');
    expect(second.redirectUri).toBeUndefined();
  });

  it('completes Kratos v26.2.0 422 browser_location_change_required recovery onto custom selfServiceUiPaths.settings and rejects external redirects', async () => {
    let settingsMode: 'valid' | 'evil' | 'missing-flow' = 'valid';
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://app.example.test',
      adminUrl: 'http://kratos-admin.identity.svc',
      issuer: 'https://app.example.test',
      selfServiceUiPaths: {
        login: '/auth/login',
        register: '/auth/join',
        recover: '/auth/reset',
        verify: '/auth/confirm',
        settings: '/auth/account',
      },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/self-service/recovery/flows') {
          return Response.json(kratosFlowFixture('rec-422', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-422', required: true }),
            kratosNode('code', { name: 'code', type: 'text', required: true }, 'Recovery code'),
          ]));
        }
        if (url.pathname === '/self-service/recovery' && init?.method === 'POST') {
          return Response.json(
            {
              error: { id: 'browser_location_change_required' },
              redirect_browser_to: settingsMode === 'valid'
                ? 'https://app.example.test/settings?flow=set-422'
                : settingsMode === 'missing-flow'
                  ? 'https://app.example.test/settings'
                  : 'https://evil.example.test/settings?flow=set-evil',
              ui: { nodes: [] },
            },
            { status: 422, headers: { 'set-cookie': 'ory_session=recovery-priv; Path=/; HttpOnly' } },
          );
        }
        if (url.pathname === '/self-service/settings/flows') {
          return Response.json(kratosFlowFixture('set-422', [
            kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-set', required: true }),
            kratosNode('password', { name: 'password', type: 'password', required: true }, 'New password'),
          ]));
        }
        if (url.pathname === '/self-service/settings' && init?.method === 'POST') {
          const payload: unknown = JSON.parse(String(init.body));
          expect(payload).toEqual({ method: 'password', password: 'new-strong-password', csrf_token: 'csrf-set' });
          return Response.json({
            ...kratosFlowFixture('set-422', []),
            state: 'success',
            identity: { id: 'human-1' },
            ui: { nodes: [], messages: [{ id: 1050001, text: 'Your changes have been saved!', type: 'success' }] },
          });
        }
        throw new Error(`Unexpected URL: ${url.toString()}`);
      },
    });

    const completed = await adapter.submitFlow('recover', 'rec-422', { method: 'code', code: '123456' });
    expect(completed.state).toBe('complete');
    expect(completed.redirectUri).toBe('https://app.example.test/auth/account?flow=set-422');
    expect(completed.setCookie).toEqual(['ory_session=recovery-priv; Path=/; HttpOnly']);

    const saved = await adapter.submitFlow(
      'settings',
      'set-422',
      { method: 'password', password: 'new-strong-password' },
      { cookie: 'ory_session=recovery-priv' },
    );
    expect(saved.state).toBe('complete');
    expect(saved.messages[0]?.text).toBe('Your changes have been saved!');

    settingsMode = 'evil';
    const rejected = await adapter.submitFlow('recover', 'rec-422', { method: 'code', code: '123456' });
    expect(rejected.state).toBe('active');
    expect(rejected.redirectUri).toBeUndefined();

    settingsMode = 'missing-flow';
    const missingFlow = await adapter.submitFlow('recover', 'rec-422', { method: 'code', code: '123456' });
    expect(missingFlow.state).toBe('active');
    expect(missingFlow.redirectUri).toBeUndefined();
  });

  it('does not treat a browser-reachable publicUrl matching issuer as an internal host', async () => {
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://app.example.test',
      adminUrl: 'http://kratos-admin.identity.svc',
      issuer: 'https://app.example.test',
      selfServiceUiPaths: {
        recover: '/auth/reset',
      },
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/self-service/login/browser') {
          return Response.json(
            { id: 'login-pub', ui: { nodes: [] } },
            { status: 303, headers: { location: 'https://app.example.test/auth/custom-entry?flow=login-pub' } },
          );
        }
        if (url.pathname === '/self-service/recovery/browser') {
          return Response.json(
            { id: 'rec-pub', ui: { nodes: [] } },
            { status: 303, headers: { location: 'https://app.example.test/self-service/recovery/browser?flow=rec-pub' } },
          );
        }
        throw new Error(`Unexpected URL: ${url.toString()}`);
      },
    });

    const login = await adapter.beginBrowserFlow('login');
    expect(login.redirectUri).toBe('https://app.example.test/auth/custom-entry?flow=login-pub');

    const recovery = await adapter.beginBrowserFlow('recover');
    expect(recovery.redirectUri).toBe('https://app.example.test/auth/reset?flow=rec-pub');
  });
});

function kratosFlowFixture(id: string, nodes: readonly KratosNodeFixture[]) {
  return {
    id, type: 'browser', expires_at: '2026-07-29T00:10:00.000Z', state: 'choose_method',
    request_url: 'http://kratos-public.identity.svc/self-service/flow/browser',
    ui: { action: `http://kratos-public.identity.svc/self-service/flow?flow=${id}`, method: 'POST', nodes },
  };
}

interface KratosNodeFixture {
  readonly type: string;
  readonly group: string;
  readonly attributes: Readonly<Record<string, unknown>> & { readonly name: string };
  readonly messages: readonly unknown[];
  readonly meta: Readonly<Record<string, unknown>>;
}

function kratosNode(group: string, attributes: KratosNodeFixture['attributes'], label?: string): KratosNodeFixture {
  return { type: 'input', group, attributes: { node_type: 'input', ...attributes }, messages: [],
    meta: label ? { label: { id: 1070002, text: label, type: 'info' } } : {} };
}

function loginNodes(): readonly KratosNodeFixture[] {
  return [
    kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-private', required: true }),
    kratosNode('default', { name: 'identifier', type: 'text', value: '', required: true }, 'Email address'),
    kratosNode('password', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' }, 'Password'),
    kratosNode('password', { name: 'method', type: 'submit', value: 'password' }, 'Sign in with password'),
    kratosNode('oidc', { name: 'provider', type: 'submit', value: 'external' }, 'Sign in with an external provider'),
  ];
}

function registrationNodes(): readonly KratosNodeFixture[] {
  return [
    kratosNode('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-private', required: true }),
    kratosNode('default', { name: 'traits.email', type: 'email', required: true, autocomplete: 'email' }, 'Email address'),
    kratosNode('default', { name: 'traits.nickname', type: 'text', maxlength: 40 }, 'Nickname'),
    kratosNode('default', { name: 'traits.consent', type: 'checkbox', required: true }, 'I agree'),
    kratosNode('profile', { name: 'method', type: 'submit', value: 'profile' }, 'Sign up'),
  ];
}

function sessionFixture() {
  return {
    id: 'session-1',
    active: true,
    authenticated_at: '2026-07-29T00:00:00.000Z',
    issued_at: '2026-07-29T00:00:00.000Z',
    expires_at: '2026-07-29T01:00:00.000Z',
    authenticator_assurance_level: 'aal2',
    authentication_methods: [
      { method: 'password', completed_at: '2026-07-29T00:00:00.000Z' },
      { method: 'totp', completed_at: '2026-07-29T00:00:00.000Z' },
    ],
    identity: {
      id: 'human-1',
      schema_id: 'human',
      schema_url: 'https://identity.example.test/schemas/human',
      traits: { email: 'hidden@example.test' },
      metadata_public: { roles: ['moderator', 'administrator'] },
    },
  };
}
