import type { ApplicationApprovalDecisions, ApplicationApprovalReviewView } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { createOryApprovalRoutes } from '../src/approval-routes.js';

const origin = 'http://127.0.0.1:41000';
const id = 'A'.repeat(32);

/** An in-memory stand-in with the gate's same-requester rule. */
function decisions(requester = 'owner') {
  let review: ApplicationApprovalReviewView = {
    id, operationId: 'archimancy://models/List/operations/archive', operationName: 'archive',
    message: 'Archive <this> list?', status: 'pending', expiresAt: '2026-11-18T12:10:00.000Z', consumed: false,
  };
  const calls: unknown[] = [];
  const approvals: ApplicationApprovalDecisions = {
    review: async (reviewId, subject) => reviewId !== id ? 'not-found' : subject !== requester ? 'other-user' : review,
    decide: async (input) => {
      calls.push(input);
      if (input.id !== id) return { outcome: 'not-found' };
      if (input.subject !== requester) return { outcome: 'other-user' };
      if (review.status !== 'pending') return { outcome: 'already-decided' };
      review = { ...review, status: input.decision };
      return { outcome: 'decided', review };
    },
  };
  return { approvals, calls };
}

function routes() {
  return createOryApprovalRoutes({
    session: async (request) => request.headers.get('cookie')?.replace('session=', '') || undefined,
    signIn: (returnTo) => `https://login.example.test/?return_to=${encodeURIComponent(returnTo)}`,
    bindingSecret: 'b'.repeat(32),
  });
}

const get = (subject?: string, accept = 'application/json') => new Request(`${origin}/approvals/${id}`, {
  headers: { accept, ...(subject ? { cookie: `session=${subject}` } : {}) },
});
const post = (subject: string, form: Record<string, string>, from = origin) => new Request(`${origin}/approvals/${id}`, {
  method: 'POST', body: new URLSearchParams(form),
  headers: { cookie: `session=${subject}`, origin: from, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
});

/** The JSON body of a route's answer; a route that declines the request fails the test. */
async function body<T>(response: Response | undefined): Promise<T> {
  if (!response) throw new Error('ROUTE_DECLINED');
  return response.json();
}

describe('Ory approval routes', () => {
  it('shows the requester the review and records an approval once', async () => {
    const { approvals, calls } = decisions();
    const handle = routes();
    const page = await handle(get('owner'), approvals);
    expect(page?.status).toBe(200);
    const view: { review: ApplicationApprovalReviewView; csrfToken: string; action: string } = await page?.json();
    expect(view.review).toMatchObject({ operationName: 'archive', status: 'pending' });
    expect(view.action).toBe(`/approvals/${id}`);
    const approved = await handle(post('owner', { decision: 'approve', csrf_token: view.csrfToken }), approvals);
    expect(approved?.status).toBe(200);
    expect(await approved?.json()).toMatchObject({ review: { status: 'approved' } });
    expect(calls).toEqual([{ id, subject: 'owner', decision: 'approved' }]);
    expect((await handle(post('owner', { decision: 'deny', csrf_token: view.csrfToken }), approvals))?.status).toBe(409);
    // The HTML page escapes the operation's message and drops the form once decided.
    const html = await (await handle(get('owner', 'text/html'), approvals))?.text();
    expect(html).toContain('Archive &lt;this&gt; list?');
    expect(html).not.toContain('<form');
  });

  it('records a denial', async () => {
    const { approvals } = decisions();
    const handle = routes();
    const { csrfToken } = await body<{ csrfToken: string }>(await handle(get('owner'), approvals));
    const denied = await handle(post('owner', { decision: 'deny', csrf_token: csrfToken }), approvals);
    expect(await denied?.json()).toMatchObject({ review: { status: 'denied' } });
  });

  it('refuses another account, a forged or cross-origin form, and sends a browser without a session to sign in', async () => {
    const { approvals, calls } = decisions();
    const handle = routes();
    expect((await handle(get('someone-else'), approvals))?.status).toBe(403);
    const { csrfToken } = await body<{ csrfToken: string }>(await handle(get('owner'), approvals));
    // The owner's form token is bound to the owner; another account's post is refused before the gate.
    expect((await handle(post('someone-else', { decision: 'approve', csrf_token: csrfToken }), approvals))?.status).toBe(403);
    expect((await handle(post('owner', { decision: 'approve', csrf_token: 'forged' }), approvals))?.status).toBe(403);
    expect((await handle(post('owner', { decision: 'approve', csrf_token: csrfToken }, 'https://evil.example.test'), approvals))?.status).toBe(403);
    expect(calls).toEqual([]);
    const anonymous = await handle(get(undefined), approvals);
    expect(anonymous?.status).toBe(303);
    expect(anonymous?.headers.get('location')).toContain(encodeURIComponent(`${origin}/approvals/${id}`));
  });

  it('answers only its own paths, and only where the framework provides approvals', async () => {
    const { approvals } = decisions();
    const handle = routes();
    expect(await handle(new Request(`${origin}/__archimancy/v1/identity/oauth/login`), approvals)).toBeUndefined();
    expect((await handle(get('owner'), undefined))?.status).toBe(404);
    expect((await handle(new Request(`${origin}/approvals/${'B'.repeat(32)}`, { headers: { cookie: 'session=owner' } }), approvals))?.status).toBe(404);
  });
});
