import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type ApplicationApprovalDecisions,
  type ApplicationApprovalReviewView,
  applicationApprovalsPath,
  canonicalJsonV1Value,
  type JsonValue,
} from '@archimancy/core';

export interface ApplicationApprovalPageView {
  readonly review: ApplicationApprovalReviewView;
  /** Present while the review can still be decided. */
  readonly action?: string;
  readonly csrfToken?: string;
}

export interface ApplicationApprovalRoutesOptions {
  /** The identity subject signed in on this browser request, or undefined. */
  readonly session: (request: Request) => Promise<string | undefined>;
  /**
   * Sign-in URL for a browser without a session; it returns to `returnTo`.
   * Without one, such a browser is told to sign in (401).
   */
  readonly signIn?: (returnTo: string) => string;
  /** At least 32 characters. Binds each form to its review and signed-in subject. */
  readonly bindingSecret: string;
  /** The public base of these pages. Defaults to the application's approvals path, else `/approvals`. */
  readonly basePath?: string;
  /** A branded page. The default is a minimal, accessible HTML form. */
  readonly render?: (view: ApplicationApprovalPageView) => string;
}

/**
 * Call-approval pages for an IdentityProvider `handle`, over any session. `GET <base>/<id>`
 * shows the review to the signed-in person who started the call, and
 * `POST <base>/<id>` approves or denies it. The framework passes `approvals`
 * on the placement that runs the approval gate; the gate refuses anyone but
 * the requester. Returns undefined for other paths.
 */
export function createApplicationApprovalRoutes(
  options: ApplicationApprovalRoutesOptions,
): (
  request: Request,
  approvals: ApplicationApprovalDecisions | undefined,
  context?: { readonly approvalsPath?: string },
) => Promise<Response | undefined> {
  if (options.bindingSecret.length < 32) {
    throw new Error('Approval routes require a binding secret of at least 32 characters.');
  }
  const csrf = (subject: string, id: string) =>
    createHmac('sha256', options.bindingSecret).update(`approval\0${subject}\0${id}`).digest('base64url');
  const verified = (expected: string, received: FormDataEntryValue | null) => {
    if (typeof received !== 'string') return false;
    const left = Buffer.from(expected);
    const right = Buffer.from(received);
    return left.length === right.length && timingSafeEqual(left, right);
  };

  return async (request, approvals, context) => {
    // The framework passes the application's `publicRoutes.approvalsPath` with each request.
    const base = (options.basePath ?? context?.approvalsPath ?? applicationApprovalsPath).replace(/\/$/u, '');
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${base}/`)) return undefined;
    const id = url.pathname.slice(base.length + 1);
    if (!id || id.includes('/')) return text('The approval does not exist.', 404);
    if (!approvals) return text('Approvals are not served here.', 404);
    const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
    if (request.method === 'GET') {
      const subject = await options.session(request);
      if (!subject) {
        return options.signIn ? redirect(options.signIn(request.url)) : text('Sign in to review this request.', 401);
      }
      const review = await approvals.review(id, subject);
      if (review === 'not-found') return text('The approval does not exist.', 404);
      if (review === 'other-user') return text('This approval belongs to a different account.', 403);
      const view: ApplicationApprovalPageView = review.status === 'pending'
        ? { review, action: `${base}/${id}`, csrfToken: csrf(subject, id) }
        : { review };
      return wantsJson ? json(view, 200) : html((options.render ?? defaultApprovalPage)(view));
    }
    if (request.method === 'POST') {
      if (!sameOrigin(request, url)) return text('The form was submitted from another origin.', 403);
      const subject = await options.session(request);
      if (!subject) return text('Sign in as the account that started this request.', 401);
      const form = await request.formData();
      if (!verified(csrf(subject, id), form.get('csrf_token'))) return text('The approval form expired.', 403);
      const choice = form.get('decision');
      if (choice !== 'approve' && choice !== 'deny') return text('Choose approve or deny.', 400);
      const reason = form.get('reason');
      const rawResponsePayload = form.get('response_payload');
      let parsedResponsePayload: JsonValue | undefined;
      if (typeof rawResponsePayload === 'string' && rawResponsePayload.trim()) {
        try {
          parsedResponsePayload = canonicalJsonV1Value(JSON.parse(rawResponsePayload));
        } catch {
          return text('Structured response payload must be valid JSON.', 400);
        }
      }
      const result = await approvals.decide({
        id, subject, decision: choice === 'approve' ? 'approved' : 'denied',
        ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim() } : {}),
        ...(parsedResponsePayload !== undefined ? { responsePayload: parsedResponsePayload } : {}),
      });
      switch (result.outcome) {
        case 'decided': return wantsJson ? json({ review: result.review }, 200) : redirect(`${base}/${id}`);
        case 'replayed': return wantsJson ? json({ review: result.review, replayed: true }, 200) : redirect(`${base}/${id}`);
        case 'invalid-response': return text(result.reason, 400);
        case 'replay-conflict': return text(result.reason, 409);
        case 'not-found': return text('The approval does not exist.', 404);
        case 'other-user': return text('This approval belongs to a different account.', 403);
        case 'expired': return text('This approval expired.', 410);
        case 'already-decided': return text('This approval was already decided.', 409);
      }
    }
    return new Response('Method not allowed.', { status: 405, headers: { allow: 'GET, POST', 'cache-control': 'no-store' } });
  };
}

function defaultApprovalPage(view: ApplicationApprovalPageView): string {
  const { review } = view;
  const title = escapeHtml(review.operationName);
  const preview = review.preview?.length
    ? `<dl>${review.preview.map(({ field, value }) => `<dt>${escapeHtml(field)}</dt><dd><pre>${escapeHtml(value)}</pre></dd>`).join('')}</dl>`
    : '';
  const state = review.status === 'pending'
    ? `<p>This request expires at ${escapeHtml(review.expiresAt)}.</p>`
    : `<p>This request is ${escapeHtml(review.status)}${review.consumed ? ' and was carried out' : ''}.</p>`;
  const form = view.action && view.csrfToken
    ? `<form method="post" action="${escapeHtml(view.action)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(view.csrfToken)}">
<button type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Approve ${title}?</title></head><body>
<h1>Approve ${title}?</h1>
<p>${escapeHtml(review.message)}</p>
${preview}
${state}
${form}
</body></html>`;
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

function json(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function text(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
