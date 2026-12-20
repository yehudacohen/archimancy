import { describe, expect, it } from 'vitest';
import { createOryHydraIdentityRoutes, createOryKratosAccountRoutes, OryKratosIdentityAdapter, oryKratosSignInUrl } from '../src/index.js';

const app = 'http://127.0.0.1:4100';
const base = `${app}/account`;
const kratosPublic = 'http://127.0.0.1:4433';
const returnTo = `${app}/__archimancy/v1/identity/oauth/login?login_challenge=login-1`;

describe('Kratos sign-in and registration pages', () => {
  it('starts a flow, shows its form, signs the person in with Kratos cookies and returns them', async () => {
    const { routes, requests } = fixture();

    const started = await routes(new Request(`${base}/login?${new URLSearchParams({ return_to: returnTo })}`));
    expect(started?.status).toBe(303);
    expect(started?.headers.get('location')).toBe('/account/login?flow=flow-1');
    expect(started?.headers.getSetCookie()).toEqual(['csrf_token_x=bound; Path=/; HttpOnly; SameSite=Lax']);

    const shown = await routes(new Request(`${base}/login?flow=flow-1`, { headers: { cookie: 'csrf_token_x=bound' } }));
    const page = await shown?.text() ?? '';
    expect(shown?.status).toBe(200);
    expect(page).toContain('<h1>Sign in</h1>');
    expect(page).toContain('name="identifier"');
    expect(page).toContain('name="password" type="password" required autocomplete="current-password"');
    expect(page).toContain(`action="/account/login?flow=flow-1"`);
    expect(page).toContain(`href="/account/registration?${new URLSearchParams({ return_to: returnTo })}"`);
    expect(page).not.toContain('csrf-private');

    const rejected = await routes(new Request(`${base}/login?flow=flow-1`, {
      method: 'POST',
      headers: { origin: app, cookie: 'csrf_token_x=bound' },
      body: new URLSearchParams([['identifier', 'person@example.test'], ['password', 'wrong']]),
    }));
    const again = await rejected?.text() ?? '';
    expect(rejected?.status).toBe(400);
    expect(again).toContain('The provided credentials are invalid.');
    expect(again).toContain('value="person@example.test"');
    expect(again).not.toContain('value="wrong"');

    const signedIn = await routes(new Request(`${base}/login?flow=flow-1`, {
      method: 'POST',
      headers: { origin: app, cookie: 'csrf_token_x=bound' },
      body: new URLSearchParams([['identifier', 'person@example.test'], ['password', 'right']]),
    }));
    expect(signedIn?.status).toBe(303);
    expect(signedIn?.headers.get('location')).toBe(returnTo);
    expect(signedIn?.headers.getSetCookie()).toContain('ory_kratos_session=issued; Path=/; HttpOnly; SameSite=Lax');
    const submitted = requests.filter(request => request.method === 'POST');
    expect(submitted.at(-1)).toEqual({
      method: 'POST', url: `${kratosPublic}/self-service/login?flow=flow-1`, cookie: 'csrf_token_x=bound',
      body: { method: 'password', identifier: 'person@example.test', password: 'right', csrf_token: 'csrf-private' },
    });
  });

  it('registers an account from the identity schema traits and restarts an expired flow', async () => {
    const { routes, requests } = fixture();
    const registered = await routes(new Request(`${base}/registration?flow=flow-2`, {
      method: 'POST',
      headers: { origin: app, cookie: 'csrf_token_x=bound' },
      body: new URLSearchParams([['traits.email', 'person@example.test'], ['password', 'long-enough-secret']]),
    }));
    expect(registered?.status).toBe(303);
    expect(registered?.headers.get('location')).toBe('/');
    expect(requests.at(-1)?.body).toEqual({
      method: 'password', password: 'long-enough-secret', traits: { email: 'person@example.test' }, csrf_token: 'csrf-private',
    });

    const expired = await routes(new Request(`${base}/login?flow=gone`));
    expect(expired?.status).toBe(303);
    expect(expired?.headers.get('location')).toBe('/account/login');
  });

  it('refuses a cross-origin form and leaves other paths to the next route', async () => {
    const { routes } = fixture();
    const forged = await routes(new Request(`${base}/login?flow=flow-1`, {
      method: 'POST', headers: { origin: 'http://127.0.0.1:9999' }, body: new URLSearchParams([['identifier', 'x']]),
    }));
    expect(forged?.status).toBe(403);
    expect(await routes(new Request(`${app}/__archimancy/v1/identity/oauth/login`))).toBeUndefined();
    expect((await routes(new Request(`${base}/error?id=error-1`)))?.status).toBe(200);
  });

  it('sends a browser without a session to the account sign-in page by default', async () => {
    const oauth = createOryHydraIdentityRoutes({
      hydra: {
        loginRequest: async () => ({ challenge: 'login-1', skip: false, clientId: 'agent-1' }),
        consentRequest: unused, acceptLogin: unused, acceptConsent: unused, rejectConsent: unused,
        connectedClients: unused, revokeConnectedClient: unused,
      },
      session: async () => undefined,
      bindingSecret: 'x'.repeat(32),
    });
    const response = await oauth(new Request(returnTo));
    expect(response?.status).toBe(303);
    expect(response?.headers.get('location')).toBe(`/account/login?${new URLSearchParams({ return_to: returnTo })}`);
  });

  it('puts every page a person opens at a public path, never a framework path', async () => {
    const { routes } = fixture();
    const opened: string[] = [];
    const follow = async (request: Request) => {
      const response = await routes(request, { accountPath: '/me' });
      const location = response?.headers.get('location');
      if (location) opened.push(location);
      const page = response && response.status === 200 ? await response.text() : '';
      for (const [, link] of page.matchAll(/(?:action|href)="([^"]+)"/gu)) if (link) opened.push(link);
    };
    // Kratos sends the browser to the internal entry; it lands on the application's public page.
    await follow(new Request(`${app}/__archimancy/v1/identity/account/login?flow=flow-1`));
    expect(opened).toEqual(['/me/login?flow=flow-1']);
    await follow(new Request(`${app}/me/login?${new URLSearchParams({ return_to: `${app}/notes` })}`));
    await follow(new Request(`${app}/me/login?flow=flow-1`, { headers: { cookie: 'csrf_token_x=bound' } }));
    await follow(new Request(`${app}/me/registration?flow=flow-2`, { headers: { cookie: 'csrf_token_x=bound' } }));
    await follow(new Request(`${app}/me/error?id=error-1`));
    expect(opened.length).toBeGreaterThan(4);
    // A return_to may name an internal endpoint (the OAuth login continuation); the page itself never does.
    for (const url of opened) expect(new URL(url, app).pathname).not.toContain('__archimancy');
    expect(oryKratosSignInUrl(`${app}/approvals/review-1`)).toBe(`/account/login?${new URLSearchParams({ return_to: `${app}/approvals/review-1` })}`);
  });
});

async function unused(): Promise<never> { throw new Error('not reached'); }

function fixture() {
  const requests: { method: string; url: string; cookie: string | null; body?: unknown }[] = [];
  const kratos = new OryKratosIdentityAdapter({
    publicUrl: kratosPublic,
    adminUrl: 'http://127.0.0.1:4434',
    issuer: 'http://127.0.0.1:4433',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = request.method === 'POST' ? await request.json() : undefined;
      requests.push({ method: request.method, url: request.url, cookie: request.headers.get('cookie'), ...(body ? { body } : {}) });
      const kind = url.pathname.includes('registration') ? 'registration' : 'login';
      const id = kind === 'login' ? 'flow-1' : 'flow-2';
      if (url.searchParams.get('id') === 'gone') return Response.json({ error: { code: 410 } }, { status: 410 });
      if (url.pathname.endsWith('/browser')) {
        return Response.json(flow(id, kind, url.searchParams.get('return_to') ?? undefined), {
          headers: { 'set-cookie': 'csrf_token_x=bound; Path=/; HttpOnly; SameSite=Lax' },
        });
      }
      if (request.method === 'GET') return Response.json(flow(id, kind, kind === 'login' ? returnTo : undefined));
      const submitted = body && typeof body === 'object' ? body : {};
      if (Reflect.get(submitted, 'password') === 'wrong') {
        return Response.json({ ...flow(id, kind), ui: { ...flow(id, kind).ui, messages: [{ id: 4000006, text: 'The provided credentials are invalid.', type: 'error' }] } }, { status: 400 });
      }
      return Response.json(kind === 'login' ? { session: { id: 'session-1' } } : { identity: { id: 'identity-1' }, session: { id: 'session-1' } }, {
        headers: { 'set-cookie': 'ory_kratos_session=issued; Path=/; HttpOnly; SameSite=Lax' },
      });
    },
  });
  return { routes: createOryKratosAccountRoutes({ kratos }), requests };
}

function flow(id: string, kind: 'login' | 'registration', returnTo?: string) {
  const input = (group: string, attributes: Record<string, unknown>, label?: string) => ({
    type: 'input', group, attributes: { node_type: 'input', ...attributes }, messages: [],
    meta: label ? { label: { id: 1, text: label, type: 'info' } } : {},
  });
  const nodes = kind === 'login'
    ? [
      input('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-private', required: true }),
      input('default', { name: 'identifier', type: 'text', value: '', required: true }, 'Email address'),
      input('password', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' }, 'Password'),
      input('password', { name: 'method', type: 'submit', value: 'password' }, 'Sign in'),
    ]
    : [
      input('default', { name: 'csrf_token', type: 'hidden', value: 'csrf-private', required: true }),
      input('password', { name: 'traits.email', type: 'email', required: true, autocomplete: 'email' }, 'Email address'),
      input('password', { name: 'password', type: 'password', required: true, autocomplete: 'new-password' }, 'Password'),
      input('password', { name: 'method', type: 'submit', value: 'password' }, 'Sign up'),
    ];
  return {
    id, type: 'browser', state: 'choose_method', ...(returnTo ? { return_to: returnTo } : {}),
    request_url: `${kratosPublic}/self-service/${kind}/browser`,
    ui: { action: `${kratosPublic}/self-service/${kind}?flow=${id}`, method: 'POST', nodes },
  };
}
