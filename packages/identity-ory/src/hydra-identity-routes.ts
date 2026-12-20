import { createHmac, timingSafeEqual } from 'node:crypto';
import { oryKratosSignInUrl } from './account-routes.js';
import type {
  OryHydraConnectedClient,
  OryHydraConsentRequest,
  OryHydraOAuthAdapter,
} from './hydra.js';

export const oryHydraIdentityRoutesBasePath = '/__archimancy/v1/identity/oauth' as const;

export interface OryHydraConsentView {
  readonly clientId: string;
  readonly clientName?: string;
  readonly scopes: readonly { readonly scope: string; readonly description?: string }[];
  readonly action: string;
  readonly challenge: string;
  readonly csrfToken: string;
}

export interface OryHydraConnectedClientsView {
  readonly clients: readonly OryHydraConnectedClient[];
  readonly revokeAction: string;
  readonly csrfToken: string;
}

export interface OryHydraIdentityRoutesOptions {
  readonly hydra: Pick<
    OryHydraOAuthAdapter,
    'loginRequest' | 'acceptLogin' | 'consentRequest' | 'acceptConsent'
    | 'rejectConsent' | 'connectedClients' | 'revokeConnectedClient'
  >;
  /**
   * The signed-in identity subject of this browser request, or undefined.
   * With Kratos this is the session's identity ID, which becomes the OAuth
   * subject.
   */
  readonly session: (request: Request) => Promise<string | undefined>;
  /** Issuer of the Kratos sessions the supplied session callback verifies. */
  readonly kratosSessionIssuer?: string;
  /**
   * Sign-in URL for a browser without a session; it returns to `returnTo`.
   * Defaults to the account sign-in page (`createOryKratosAccountRoutes`).
   */
  readonly signIn?: (returnTo: string) => string;
  /** At least 32 characters. Binds each form to its challenge and signed-in subject. */
  readonly bindingSecret: string;
  readonly basePath?: string;
  /**
   * RFC 8707 resource indicators this application serves (for example its
   * MCP endpoints). Consent grants a requested one as the token audience;
   * a requested resource outside this list is never granted.
   */
  readonly resources?: readonly string[];
  /** Plain-language descriptions shown next to each requested scope. */
  readonly scopeDescriptions?: Readonly<Record<string, string>>;
  /** Branded pages. Defaults are minimal, accessible HTML forms. */
  readonly render?: {
    readonly consent?: (view: OryHydraConsentView) => string;
    readonly clients?: (view: OryHydraConnectedClientsView) => string;
  };
}

/**
 * Hydra login and consent endpoints plus a connected-clients page, for an
 * IdentityProvider `handle`. Login accepts the browser's signed-in subject.
 * Consent lets that same subject grant any subset of the requested scopes.
 * Revoking a client removes its consent and every token issued under it, so
 * the client's next call is refused. Returns undefined for other paths.
 */
export function createOryHydraIdentityRoutes(
  options: OryHydraIdentityRoutesOptions,
): (request: Request) => Promise<Response | undefined> {
  if (options.bindingSecret.length < 32) {
    throw new Error('Hydra identity routes require a binding secret of at least 32 characters.');
  }
  const base = (options.basePath ?? oryHydraIdentityRoutesBasePath).replace(/\/$/u, '');
  const csrf = (purpose: string, subject: string, challenge = '') =>
    createHmac('sha256', options.bindingSecret)
      .update(`${purpose}\0${subject}\0${challenge}`)
      .digest('base64url');
  const verified = (expected: string, received: FormDataEntryValue | null) => {
    if (typeof received !== 'string') return false;
    const left = Buffer.from(expected);
    const right = Buffer.from(received);
    return left.length === right.length && timingSafeEqual(left, right);
  };
  const signIn = (request: Request) => redirect((options.signIn ?? oryKratosSignInUrl)(request.url));
  const servedResources = new Set((options.resources ?? []).map((value) => new URL(value).toString()));

  return async (request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${base}/`)) return undefined;
    const route = url.pathname.slice(base.length + 1);
    if (request.method === 'POST' && !sameOrigin(request, url)) {
      return text('The form was submitted from another origin.', 403);
    }
    if (route === 'login' && request.method === 'GET') {
      const challenge = url.searchParams.get('login_challenge');
      if (!challenge) return text('A login challenge is required.', 400);
      const login = await options.hydra.loginRequest(challenge);
      const subject = await options.session(request);
      if (!subject) return signIn(request);
      if (login.skip && login.subject !== subject) {
        return text('This browser is signed in as a different account.', 403);
      }
      return redirect(await options.hydra.acceptLogin(challenge, subject));
    }
    if (route === 'consent' && request.method === 'GET') {
      const challenge = url.searchParams.get('consent_challenge');
      if (!challenge) return text('A consent challenge is required.', 400);
      const consent = await options.hydra.consentRequest(challenge);
      const subject = await options.session(request);
      if (!subject) return signIn(request);
      if (subject !== consent.subject) return text('This consent belongs to a different account.', 403);
      return html((options.render?.consent ?? defaultConsentPage)(consentView(consent, `${base}/consent`, csrf('consent', subject, challenge), options.scopeDescriptions)));
    }
    if (route === 'consent' && request.method === 'POST') {
      const form = await request.formData();
      const challenge = form.get('consent_challenge');
      if (typeof challenge !== 'string' || !challenge) return text('A consent challenge is required.', 400);
      const consent = await options.hydra.consentRequest(challenge);
      const subject = await options.session(request);
      if (!subject || subject !== consent.subject) return text('Sign in as the account this consent belongs to.', 403);
      if (!verified(csrf('consent', subject, challenge), form.get('csrf_token'))) return text('The consent form expired.', 403);
      if (form.get('decision') !== 'allow') return redirect(await options.hydra.rejectConsent(challenge));
      const scopes = form.getAll('scope').filter((value): value is string => typeof value === 'string');
      if (scopes.length === 0) return redirect(await options.hydra.rejectConsent(challenge));
      return redirect(await options.hydra.acceptConsent(consent, {
        scopes: [...new Set(scopes)],
        ...(options.kratosSessionIssuer ? { kratosSessionIssuer: options.kratosSessionIssuer } : {}),
        audience: [...new Set([
          ...consent.requestedAudience,
          ...consent.requestedResources.filter((resource) => servedResources.has(resource)),
        ])],
      }));
    }
    if (route === 'clients' && request.method === 'GET') {
      const subject = await options.session(request);
      if (!subject) return signIn(request);
      const clients = await options.hydra.connectedClients(subject);
      if ((request.headers.get('accept') ?? '').includes('application/json')) {
        return json({ clients, csrfToken: csrf('clients', subject) });
      }
      return html((options.render?.clients ?? defaultClientsPage)({
        clients, revokeAction: `${base}/clients/revoke`, csrfToken: csrf('clients', subject),
      }));
    }
    if (route === 'clients/revoke' && request.method === 'POST') {
      const subject = await options.session(request);
      if (!subject) return text('Sign in to manage connected clients.', 401);
      const form = await request.formData();
      if (!verified(csrf('clients', subject), form.get('csrf_token'))) return text('The form expired.', 403);
      const clientId = form.get('client_id');
      if (typeof clientId !== 'string' || !clientId) return text('A client is required.', 400);
      await options.hydra.revokeConnectedClient(subject, clientId);
      return redirect(`${base}/clients`);
    }
    return text('The identity route does not exist.', 404);
  };
}

function consentView(
  consent: OryHydraConsentRequest,
  action: string,
  csrfToken: string,
  descriptions: Readonly<Record<string, string>> = {},
): OryHydraConsentView {
  return {
    clientId: consent.clientId,
    ...(consent.clientName ? { clientName: consent.clientName } : {}),
    scopes: consent.requestedScopes.map((scope) => ({
      scope,
      ...(descriptions[scope] ? { description: descriptions[scope] } : {}),
    })),
    action,
    challenge: consent.challenge,
    csrfToken,
  };
}

function defaultConsentPage(view: OryHydraConsentView): string {
  const name = escapeHtml(view.clientName ?? view.clientId);
  const scopes = view.scopes.map(({ scope, description }) =>
    `<li><label><input type="checkbox" name="scope" value="${escapeHtml(scope)}"> ${escapeHtml(description ?? scope)}</label></li>`).join('');
  return page(`Allow ${name}?`, `<h1>Allow ${name} to act for you?</h1>
<form method="post" action="${escapeHtml(view.action)}">
<input type="hidden" name="consent_challenge" value="${escapeHtml(view.challenge)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(view.csrfToken)}">
<p>Choose what ${name} may do. You can revoke it later.</p>
<ul>${scopes}</ul>
<button type="submit" name="decision" value="allow">Allow selected</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form>`);
}

function defaultClientsPage(view: OryHydraConnectedClientsView): string {
  const rows = view.clients.map((client) => `<li>${escapeHtml(client.clientName ?? client.clientId)}: ${escapeHtml(client.scopes.join(', '))}
<form method="post" action="${escapeHtml(view.revokeAction)}"><input type="hidden" name="csrf_token" value="${escapeHtml(view.csrfToken)}">
<input type="hidden" name="client_id" value="${escapeHtml(client.clientId)}"><button type="submit">Revoke</button></form></li>`).join('');
  return page('Connected clients', `<h1>Connected clients</h1>${rows ? `<ul>${rows}</ul>` : '<p>No client has access.</p>'}`);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  return origin === null || origin === 'null' ? origin === null : origin === url.origin;
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

function html(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
      'x-frame-options': 'DENY',
    },
  });
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function text(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
