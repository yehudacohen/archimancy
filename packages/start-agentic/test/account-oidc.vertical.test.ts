import { afterEach, describe, expect, test, vi } from 'vitest';
import { safeContinuationUri } from '../src/account.js';
import { handleAgenticProfileIdentityRequest } from '../src/identity-runtime.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('start-agentic identity-runtime OIDC transitions', () => {
  test('projects externalProviders and oidc transition on beginFlow, returns 422 continuationUri, rejects invalid provider, and completes missing-trait step', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'neutral-oidc-app');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'https://kratos.internal.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'https://kratos-admin.internal.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://app.example.test');

    const fetchMock = vi.fn<typeof fetch>()
      // 1. beginBrowserFlow('login')
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-oidc-1',
        request_url: 'https://app.example.test/__archimancy/ory/kratos/self-service/login?flow=flow-oidc-1',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-1' } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
          ],
        },
      }))
      // 2. submitFlow('login', 'flow-oidc-1', { method: 'oidc', provider: 'google' }) -> get flow
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-oidc-1',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-1' } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
          ],
        },
      }))
      // 3. submitFlow POST -> 422 redirect_browser_to
      .mockResolvedValueOnce(jsonResponse({
        redirect_browser_to: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
      }, 422))
      // 4. post-callback registration trait completion -> get flow
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-reg-traits',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-reg' } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'traits.acceptedTerms', type: 'checkbox', required: true },
              meta: { label: { text: 'Accept terms' } },
            },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
          ],
        },
      }))
      // 5. submit missing trait -> 200 completed
      .mockResolvedValueOnce(jsonResponse({
        identity: { id: 'user-1' },
        session: { id: 'sess-1' },
      }, 200));
    vi.stubGlobal('fetch', fetchMock);

    const startRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ continuation: { returnTo: '/dashboard' } }),
      }),
      'starter',
    );
    expect(startRes.status).toBe(201);
    // typecast: test asserts fields of the JSON response returned by handleAgenticProfileIdentityRequest.
    const startBody = await startRes.json() as Record<string, unknown>;
    expect(startBody.externalProviders).toEqual([{ id: 'google', label: 'Google' }]);
    expect(startBody.allowedTransitions).toContain('oidc');

    const oidcRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/login~flow-oidc-1/transitions/oidc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google' }),
      }),
      'starter',
    );
    expect(oidcRes.status).toBe(200);
    // typecast: test asserts fields of the JSON response returned by handleAgenticProfileIdentityRequest.
    const oidcBody = await oidcRes.json() as Record<string, unknown>;
    expect(oidcBody.state).toBe('active');
    expect(oidcBody.continuationUri).toBe('https://accounts.google.com/o/oauth2/v2/auth?state=abc');

    const badProviderRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/login~flow-oidc-1/transitions/oidc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: '../evil' }),
      }),
      'starter',
    );
    expect(badProviderRes.status).toBe(400);

    const completeTraitsRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/register~flow-reg-traits/transitions/oidc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ traits: { acceptedTerms: true } }),
      }),
      'starter',
    );
    expect(completeTraitsRes.status).toBe(200);
    // typecast: test asserts fields of the JSON response returned by handleAgenticProfileIdentityRequest.
    const completeBody = await completeTraitsRes.json() as Record<string, unknown>;
    expect(completeBody.state).toBe('complete');

    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  test('GET /flows/:id resumes an active OIDC trait-completion flow and maps expired/continuity-lost states', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'neutral-oidc-app');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'https://kratos.internal.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'https://kratos-admin.internal.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://app.example.test');

    const fetchMock = vi.fn<typeof fetch>()
      // 1. Active registration trait-completion flow
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-reg-resume',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-resume' } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'traits.acceptedTerms', type: 'checkbox', required: true },
              meta: { label: { text: 'Accept terms' } },
            },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
          ],
        },
      }, 200))
      // 2. Expired flow (404 from Kratos)
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'not found' } }, 404))
      // 3. Continuity lost (403 from Kratos)
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'csrf mismatch' } }, 403));
    vi.stubGlobal('fetch', fetchMock);

    const activeRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/register~flow-reg-resume', {
        method: 'GET',
        headers: { cookie: 'ory_kratos_csrf=abc' },
      }),
      'starter',
    );
    expect(activeRes.status).toBe(200);
    // typecast: test asserts fields of the JSON response returned by handleAgenticProfileIdentityRequest.
    const activeBody = await activeRes.json() as Record<string, unknown>;
    expect(activeBody).toMatchObject({
      id: 'register~flow-reg-resume',
      flowKind: 'register',
      state: 'active',
      allowedTransitions: ['oidc'],
      externalProviders: [{ id: 'google', label: 'Google' }],
    });
    expect(activeBody.fields).toEqual([
      expect.objectContaining({ key: 'traits.acceptedTerms', kind: 'trait', type: 'boolean', required: true }),
    ]);

    const expiredRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/login~flow-missing', {
        method: 'GET',
      }),
      'starter',
    );
    expect(expiredRes.status).toBe(410);
    expect(await expiredRes.json()).toMatchObject({ code: 'flow_expired' });

    const lostRes = await handleAgenticProfileIdentityRequest(
      new Request('https://app.example.test/__archimancy/v1/identity/flows/register~flow-lost', {
        method: 'GET',
      }),
      'starter',
    );
    expect(lostRes.status).toBe(409);
    expect(await lostRes.json()).toMatchObject({ code: 'continuity_lost' });
  });

  test('safeContinuationUri allows only relative paths and http/https URLs', () => {
    expect(safeContinuationUri('https://accounts.google.com/o/oauth2/v2/auth?state=abc')).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
    );
    expect(safeContinuationUri('http://localhost:4433/auth/callback')).toBe(
      'http://localhost:4433/auth/callback',
    );
    expect(safeContinuationUri('/account/complete?step=1')).toBe('/account/complete?step=1');

    for (const unsafe of [
      undefined,
      '',
      '   ',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.test/file',
      '//evil.example.test/phish',
      '/\\evil.example.test/phish',
      'httpfoo:bar',
      'https://example.test/\nheader',
      '/relative\\backslash',
    ]) {
      expect(safeContinuationUri(unsafe)).toBeUndefined();
    }
  });
});
