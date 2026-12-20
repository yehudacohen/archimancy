import { describe, expect, it } from 'vitest';
import { createOryHydraIdentityRoutes, OryHydraOAuthAdapter, oryKratosIdentityFromHydraSession } from '../src/index.js';

const app = 'http://127.0.0.1:4100';
const base = `${app}/__archimancy/v1/identity/oauth`;
const resource = 'http://127.0.0.1:4200/mcp';
const served = 'http://127.0.0.1:4300/__archimancy/mcp/catalog';

describe('Hydra login, consent and connected-client routes', () => {
  it('logs in the signed-in subject, grants only the scopes the user chose and served resources, and revokes a client', async () => {
    const { routes, calls } = fixture('user-1');

    const login = await routes(new Request(`${base}/login?login_challenge=login-1`));
    expect(login?.status).toBe(303);
    expect(calls.find((call) => call.path.endsWith('/login/accept'))?.body).toEqual({ subject: 'user-1', remember: false });

    const page = await routes(new Request(`${base}/consent?consent_challenge=consent-1`));
    const body = await page?.text() ?? '';
    expect(body).toContain('Agent One');
    expect(body).toContain('value="entries:read"');
    expect(body).toContain('value="entries:write"');
    const csrf = /name="csrf_token" value="([^"]+)"/u.exec(body)?.[1] ?? '';

    const submitted = await routes(new Request(`${base}/consent`, {
      method: 'POST',
      headers: { origin: app },
      body: new URLSearchParams([
        ['consent_challenge', 'consent-1'], ['csrf_token', csrf], ['decision', 'allow'], ['scope', 'entries:write'],
      ]),
    }));
    expect(submitted?.status).toBe(303);
    expect(calls.find((call) => call.path.endsWith('/consent/accept'))?.body).toEqual({
      grant_scope: ['entries:write'], grant_access_token_audience: [resource, served], remember: false,
    });

    const listed = await routes(new Request(`${base}/clients`, { headers: { accept: 'application/json' } }));
    const clients = await listed?.json();
    expect(clients.clients).toEqual([{ clientId: 'agent-1', clientName: 'Agent One', scopes: ['entries:write'] }]);

    const revoked = await routes(new Request(`${base}/clients/revoke`, {
      method: 'POST',
      headers: { origin: app },
      body: new URLSearchParams([['client_id', 'agent-1'], ['csrf_token', clients.csrfToken]]),
    }));
    expect(revoked?.status).toBe(303);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', search: '?subject=user-1&client=agent-1' });
  });

  it('binds consent and subsequent token admission to the verified browser issuer and subject', async () => {
    const issuer = 'http://127.0.0.1:4433';
    const owner = fixture('user-1', issuer);
    const consent = await owner.routes(new Request(`${base}/consent?consent_challenge=consent-1`));
    const csrf = /name="csrf_token" value="([^"]+)"/u.exec(await consent?.text() ?? '')?.[1] ?? '';
    const request = () => new Request(`${base}/consent`, {
      method: 'POST',
      headers: { origin: app },
      body: new URLSearchParams({
        consent_challenge: 'consent-1', csrf_token: csrf, decision: 'allow', scope: 'entries:write',
      }),
    });
    const other = fixture('user-2', issuer);
    expect((await other.routes(request()))?.status).toBe(403);
    expect(other.calls.some(call => call.path.endsWith('/consent/accept'))).toBe(false);
    expect((await owner.routes(request()))?.status).toBe(303);
    expect(owner.calls.find(call => call.path.endsWith('/consent/accept'))?.body).toMatchObject({
      session: { access_token: { archimancy_kratos_session_issuer: issuer + '/' } },
    });

    const linked = await owner.hydra.introspectToken('fixture-browser-token');
    expect(oryKratosIdentityFromHydraSession(linked, issuer)).toEqual({
      id: 'identity:ory:user-1', kind: 'human', issuer, subject: 'user-1',
    });
    expect(oryKratosIdentityFromHydraSession(linked, 'https://other-identity.example.test')).toBeUndefined();
    const unlinked = await owner.hydra.introspectToken('fixture-unlinked-token');
    expect(oryKratosIdentityFromHydraSession(unlinked, issuer)).toBeUndefined();
    expect(oryKratosIdentityFromHydraSession({ ...linked, subject: 'agent-1' }, issuer)).toBeUndefined();
  });

  it('refuses another account, a forged form and a cross-origin post, and sends a browser without a session to sign in', async () => {
    const other = fixture('user-2');
    expect((await other.routes(new Request(`${base}/consent?consent_challenge=consent-1`)))?.status).toBe(403);

    const owner = fixture('user-1');
    const forged = await owner.routes(new Request(`${base}/consent`, {
      method: 'POST', headers: { origin: app },
      body: new URLSearchParams([['consent_challenge', 'consent-1'], ['csrf_token', 'forged'], ['decision', 'allow'], ['scope', 'entries:read']]),
    }));
    expect(forged?.status).toBe(403);
    const crossOrigin = await owner.routes(new Request(`${base}/consent`, {
      method: 'POST', headers: { origin: 'https://attacker.example' }, body: new URLSearchParams(),
    }));
    expect(crossOrigin?.status).toBe(403);
    expect(owner.calls.some((call) => call.path.endsWith('/consent/accept'))).toBe(false);

    const anonymous = fixture(undefined);
    const login = await anonymous.routes(new Request(`${base}/login?login_challenge=login-1`));
    expect(login?.headers.get('location')).toBe(`http://127.0.0.1:4433/self-service/login/browser?return_to=${encodeURIComponent(`${base}/login?login_challenge=login-1`)}`);
    expect(await anonymous.routes(new Request(`${app}/elsewhere`))).toBeUndefined();
  });
});

function fixture(subject: string | undefined, kratosSessionIssuer?: string) {
  const calls: { method: string; path: string; search: string; body?: unknown }[] = [];
  const hydra = new OryHydraOAuthAdapter({
    adminUrl: 'http://127.0.0.1:4445/',
    publicUrl: 'http://127.0.0.1:4444/',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = request.method === 'PUT' ? await request.json() : undefined;
      calls.push({ method: request.method, path: url.pathname, search: url.search, ...(body ? { body } : {}) });
      if (url.pathname.endsWith('/introspect')) {
        const token = (await request.formData()).get('token');
        return Response.json({
          active: true, sub: 'user-1', client_id: 'agent-1', aud: [served], scope: 'entries:write',
          ...(token === 'fixture-browser-token' && kratosSessionIssuer
            ? { ext: { archimancy_kratos_session_issuer: kratosSessionIssuer + '/' } } : {}),
        });
      }
      if (url.pathname.endsWith('/requests/login')) {
        return Response.json({ skip: false, client: { client_id: 'agent-1' } });
      }
      if (url.pathname.endsWith('/requests/consent')) {
        return Response.json({
          subject: 'user-1',
          client: { client_id: 'agent-1', client_name: 'Agent One' },
          requested_scope: ['entries:read', 'entries:write'],
          requested_access_token_audience: [resource],
          // Hydra keeps RFC 8707 resources only in the original request URL.
          request_url: `http://127.0.0.1:4444/oauth2/auth?client_id=agent-1&resource=${encodeURIComponent(served)}&resource=${encodeURIComponent('http://127.0.0.1:9/elsewhere')}`,
        });
      }
      if (url.pathname.endsWith('/sessions/consent') && request.method === 'GET') {
        return Response.json([{ grant_scope: ['entries:write'], consent_request: { client: { client_id: 'agent-1', client_name: 'Agent One' } } }]);
      }
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({ redirect_to: 'http://127.0.0.1:4444/oauth2/auth?verifier=1' });
    },
  });
  const routes = createOryHydraIdentityRoutes({
    hydra,
    session: async () => subject,
    ...(kratosSessionIssuer ? { kratosSessionIssuer } : {}),
    signIn: (returnTo) => `http://127.0.0.1:4433/self-service/login/browser?return_to=${encodeURIComponent(returnTo)}`,
    bindingSecret: 'a-binding-secret-of-at-least-thirty-two-chars',
    resources: [served],
  });
  return { routes, calls, hydra };
}
