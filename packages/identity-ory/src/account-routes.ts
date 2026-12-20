import {
  type ApplicationIdentityFlowField,
  type ApplicationIdentityFlowMessage,
  applicationIdentityTransitionInput,
} from '@archimancy/identity/client';
import type { OryKratosFlowResult, OryKratosIdentityAdapter } from './kratos.js';

/**
 * The default public base of the sign-in and registration pages a person
 * opens (`publicRoutes.accountPath` changes it for the application).
 */
export const oryKratosAccountPagesPath = '/account' as const;

/**
 * The internal entry Kratos' `ui_url`s point at. It redirects to the public
 * page, so Kratos' configuration need not know the application's page base.
 */
export const oryKratosAccountFlowEntryPath = '/__archimancy/v1/identity/account' as const;

/** The sign-in page for a browser without a session, returning to `returnTo` once signed in. */
export function oryKratosSignInUrl(returnTo: string, basePath: string = oryKratosAccountPagesPath): string {
  return `${basePath.replace(/\/$/u, '')}/login?${new URLSearchParams({ return_to: returnTo })}`;
}

export interface OryKratosAccountView {
  readonly kind: 'login' | 'register';
  /** Where the form posts: this page, bound to its Kratos flow. */
  readonly action: string;
  readonly fields: readonly ApplicationIdentityFlowField[];
  readonly messages: readonly ApplicationIdentityFlowMessage[];
  /** Values the person already entered, except passwords. */
  readonly values: Readonly<Record<string, string | boolean>>;
  /** The other page: registration from sign-in, sign-in from registration. */
  readonly alternate: string;
}

export interface OryKratosAccountRoutesOptions {
  readonly kratos: Pick<OryKratosIdentityAdapter, 'beginBrowserFlow' | 'flow' | 'submitFlow'>;
  /**
   * The public base of these pages. Defaults to the application's
   * `publicRoutes.accountPath` the framework passes with each request, else
   * `/account`.
   */
  readonly basePath?: string;
  /** A branded page. The default is a minimal, accessible HTML form. */
  readonly render?: (view: OryKratosAccountView) => string;
}

const routes = { login: 'login', registration: 'register' } as const;

/**
 * Sign-in and registration pages for an IdentityProvider `handle`, on top of
 * Kratos' browser self-service flows. `GET <base>/login` and
 * `GET <base>/registration` start a flow (keeping `return_to`) and show its
 * form; the form posts back to the same page, which submits it to Kratos with
 * the browser's cookies and passes Kratos' cookies back, so the person leaves
 * signed in. `GET <base>/error` explains a flow Kratos could not continue.
 * Returns undefined for other paths.
 */
export function createOryKratosAccountRoutes(
  options: OryKratosAccountRoutesOptions,
): (request: Request, context?: { readonly accountPath?: string }) => Promise<Response | undefined> {
  const render = options.render ?? defaultAccountPage;
  return async (request, context) => {
    const base = (options.basePath ?? context?.accountPath ?? oryKratosAccountPagesPath).replace(/\/$/u, '');
    const url = new URL(request.url);
    if (url.pathname.startsWith(`${oryKratosAccountFlowEntryPath}/`) && request.method === 'GET') {
      // Kratos sends the browser here; the person sees the public page.
      const page = url.pathname.slice(oryKratosAccountFlowEntryPath.length + 1);
      if (page !== 'login' && page !== 'registration' && page !== 'error') return text('The account page does not exist.', 404);
      return redirect(`${base}/${page}${url.search}`, []);
    }
    if (!url.pathname.startsWith(`${base}/`)) return undefined;
    const route = url.pathname.slice(base.length + 1);
    if (route === 'error' && request.method === 'GET') {
      return html(page('Sign-in could not continue', `<h1>Sign-in could not continue</h1>
<p>The sign-in or registration expired or was already used.</p>
<p><a href="${escapeHtml(`${base}/login`)}">Sign in again</a></p>`), 200);
    }
    if (route !== 'login' && route !== 'registration') return text('The account page does not exist.', 404);
    const kind = routes[route];
    const cookie = request.headers.get('cookie') ?? undefined;
    const flowId = url.searchParams.get('flow');
    const restart = (returnTo?: string) => `${base}/${route}${returnTo ? `?${new URLSearchParams({ return_to: returnTo })}` : ''}`;
    const viewOf = (flow: Pick<OryKratosFlowResult, 'fields' | 'messages' | 'returnTo'>, values: OryKratosAccountView['values']) => ({
      kind,
      action: `${base}/${route}?${new URLSearchParams({ flow: flowId ?? '' })}`,
      fields: flow.fields,
      messages: flow.messages,
      values,
      alternate: `${base}/${route === 'login' ? 'registration' : 'login'}${flow.returnTo ? `?${new URLSearchParams({ return_to: flow.returnTo })}` : ''}`,
    });
    try {
      if (request.method === 'GET' && !flowId) {
        const returnTo = url.searchParams.get('return_to');
        const started = await options.kratos.beginBrowserFlow(kind, {
          ...(returnTo ? { returnTo: new URL(returnTo, url).toString() } : {}),
          ...(cookie ? { cookie } : {}),
        });
        return redirect(`${base}/${route}?${new URLSearchParams({ flow: started.providerFlowId })}`, started.setCookie);
      }
      if (!flowId) return text('A flow is required.', 400);
      if (request.method === 'GET') {
        const current = await options.kratos.flow(kind, flowId, cookie ? { cookie } : {});
        if (current.state !== 'active') return redirect(restart(current.returnTo), current.setCookie);
        return html(render(viewOf(current, {})), 200, current.setCookie);
      }
      if (request.method !== 'POST') return text('Method not allowed.', 405);
      if (!sameOrigin(request, url)) return text('The form was submitted from another origin.', 403);
      const form = await request.formData();
      const current = await options.kratos.flow(kind, flowId, cookie ? { cookie } : {});
      if (current.state !== 'active') return redirect(restart(current.returnTo), current.setCookie);
      const values: Record<string, string | boolean> = {};
      for (const field of current.fields) {
        const value = form.get(field.key);
        if (field.type === 'boolean') values[field.key] = value === 'true';
        else if (typeof value === 'string') values[field.key] = value;
      }
      const result = await options.kratos.submitFlow(kind, flowId, {
        method: 'password',
        ...applicationIdentityTransitionInput(current.fields, values),
      }, cookie ? { cookie } : {});
      const setCookie = [...current.setCookie, ...result.setCookie];
      if (result.state === 'complete') return redirect(result.redirectUri ?? current.returnTo ?? '/', setCookie);
      if (result.state === 'expired' || result.state === 'continuity-lost') return redirect(restart(current.returnTo), setCookie);
      if (result.redirectUri) return redirect(result.redirectUri, setCookie);
      const kept = Object.fromEntries(Object.entries(values).filter(([key]) =>
        current.fields.find(field => field.key === key)?.kind !== 'password'));
      return html(render(viewOf({
        fields: result.fields.length > 0 ? result.fields : current.fields,
        messages: result.messages,
        ...(current.returnTo ? { returnTo: current.returnTo } : {}),
      }, kept)), result.state === 'rejected' ? 400 : 200, setCookie);
    } catch {
      return html(page('Sign-in is unavailable', `<h1>Sign-in is unavailable</h1>
<p>The identity provider could not continue. Try again in a moment.</p>
<p><a href="${escapeHtml(restart())}">Start again</a></p>`), 502);
    }
  };
}

const inputTypes: Readonly<Record<ApplicationIdentityFlowField['type'], string>> = {
  text: 'text', email: 'email', password: 'password', boolean: 'checkbox', number: 'number',
  tel: 'tel', url: 'url', date: 'date', datetime: 'datetime-local',
};

function defaultAccountPage(view: OryKratosAccountView): string {
  const title = view.kind === 'login' ? 'Sign in' : 'Create an account';
  const messageList = (messages: readonly ApplicationIdentityFlowMessage[]) => messages.length === 0 ? ''
    : `<ul>${messages.map(message => `<li${message.severity === 'error' ? ' role="alert"' : ''}>${escapeHtml(message.text)}</li>`).join('')}</ul>`;
  const fields = view.fields.map((field) => {
    const id = `field-${field.key.replace(/[^A-Za-z0-9_-]/gu, '-')}`;
    const label = escapeHtml(field.label ?? field.key);
    const value = view.values[field.key];
    const attributes = [
      `id="${id}"`, `name="${escapeHtml(field.key)}"`, `type="${inputTypes[field.type]}"`,
      field.required ? 'required' : '',
      field.autocomplete ? `autocomplete="${escapeHtml(field.autocomplete)}"` : '',
      field.pattern ? `pattern="${escapeHtml(field.pattern)}"` : '',
      field.maxLength !== undefined ? `maxlength="${field.maxLength}"` : '',
      field.type === 'boolean' ? `value="true"${value === true ? ' checked' : ''}`
        : typeof value === 'string' && field.kind !== 'password' ? `value="${escapeHtml(value)}"` : '',
    ].filter(Boolean).join(' ');
    const input = `<input ${attributes}>`;
    const row = field.type === 'boolean' ? `<label>${input} ${label}</label>` : `<label for="${id}">${label}</label><br>${input}`;
    return `<p>${row}</p>${messageList(view.messages.filter(message => message.field === field.key))}`;
  }).join('\n');
  const alternate = view.kind === 'login'
    ? `<p>No account yet? <a href="${escapeHtml(view.alternate)}">Create one</a></p>`
    : `<p>Already have an account? <a href="${escapeHtml(view.alternate)}">Sign in</a></p>`;
  return page(title, `<h1>${title}</h1>
${messageList(view.messages.filter(message => !message.field))}
<form method="post" action="${escapeHtml(view.action)}">
${fields}
<button type="submit">${title}</button>
</form>
${alternate}`);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  return origin === null || origin === url.origin;
}

function withCookies(headers: Record<string, string>, setCookie: readonly string[]): Headers {
  const result = new Headers(headers);
  for (const cookie of setCookie) result.append('set-cookie', cookie);
  return result;
}

function redirect(location: string, setCookie: readonly string[] = []): Response {
  return new Response(null, { status: 303, headers: withCookies({ location, 'cache-control': 'no-store' }, setCookie) });
}

function html(body: string, status: number, setCookie: readonly string[] = []): Response {
  return new Response(body, {
    status,
    headers: withCookies({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
      'x-frame-options': 'DENY',
    }, setCookie),
  });
}

function text(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
