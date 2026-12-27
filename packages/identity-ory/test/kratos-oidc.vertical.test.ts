import { describe, expect, test, vi } from 'vitest';
import { OryKratosIdentityAdapter } from '../src/kratos.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('OryKratosIdentityAdapter OIDC federation', () => {
  test('projects externalProviders from login and registration oidc submit nodes', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-login-1',
        request_url: 'https://auth.example.test/self-service/login?flow=flow-login-1',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-1' } },
            { type: 'input', group: 'password', attributes: { name: 'identifier', type: 'text', required: true } },
            { type: 'input', group: 'password', attributes: { name: 'password', type: 'password', required: true } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'company-sso' },
            },
            // Duplicate provider id and non-submit node must be ignored.
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
            },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'hidden', value: 'ignored' },
            },
          ],
        },
      }, 200, { 'set-cookie': 'ory_csrf=abc; Path=/; HttpOnly' }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    const started = await adapter.beginBrowserFlow('login', { returnTo: 'https://app.example.test/dashboard' });
    expect(started.providerFlowId).toBe('flow-login-1');
    expect(started.externalProviders).toEqual([
      { id: 'google', label: 'Google' },
      { id: 'company-sso', label: 'Company Sso' },
    ]);
    expect(started.oidcOnlyCompletion).toBeUndefined();
    expect(started.setCookie).toEqual(['ory_csrf=abc; Path=/; HttpOnly']);
  });

  test('submits method=oidc with provider and csrf_token and returns redirectUri on 422', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-login-2',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-2' } },
            {
              type: 'input',
              group: 'oidc',
              attributes: { name: 'provider', type: 'submit', value: 'google' },
              meta: { label: { text: 'Google' } },
            },
          ],
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        redirect_browser_to: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=xyz',
      }, 422, { 'set-cookie': 'ory_oidc=state1; Path=/; HttpOnly' }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    const result = await adapter.submitFlow(
      'login',
      'flow-login-2',
      { method: 'oidc', provider: 'google', identifier: 'should-not-be-sent', password: 'secret' },
      { cookie: 'ory_csrf=abc' },
    );

    expect(result.state).toBe('active');
    expect(result.redirectUri).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=xyz');
    expect(result.setCookie).toEqual(['ory_oidc=state1; Path=/; HttpOnly']);

    const submitCall = fetchMock.mock.calls[1];
    expect(submitCall?.[0].toString()).toBe('https://kratos.internal.example.test/self-service/login?flow=flow-login-2');
    const submittedBody = JSON.parse(String(submitCall?.[1]?.body));
    expect(submittedBody).toEqual({
      method: 'oidc',
      provider: 'google',
      csrf_token: 'csrf-2',
    });
  });

  test('handles 303 redirect completion cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-login-3',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-3' } },
          ],
        },
      }))
      .mockResolvedValueOnce(new Response(null, {
        status: 303,
        headers: { location: 'https://app.example.test/dashboard', 'set-cookie': 'ory_kratos_session=s1; Path=/; HttpOnly' },
      }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    const result = await adapter.submitFlow('login', 'flow-login-3', { method: 'oidc', provider: 'github' });
    expect(result.state).toBe('complete');
    expect(result.redirectUri).toBe('https://app.example.test/dashboard');
    expect(result.setCookie).toEqual(['ory_kratos_session=s1; Path=/; HttpOnly']);
  });

  test('supports post-callback registration missing-required-trait completion without synthesizing password field', async () => {
    const postCallbackFlow = {
      id: 'flow-reg-oidc',
      ui: {
        nodes: [
          { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-reg' } },
          {
            type: 'input',
            group: 'oidc',
            attributes: { name: 'traits.acceptedTerms', type: 'checkbox', required: true },
            meta: { label: { text: 'Accept terms of service' } },
          },
        ],
      },
    };
    const oidcOnlyInitialSignupFlow = {
      id: 'flow-reg-oidc-only',
      ui: {
        nodes: [
          { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-init' } },
          {
            type: 'input',
            group: 'oidc',
            attributes: { name: 'traits.acceptedTerms', type: 'checkbox', required: true },
            meta: { label: { text: 'Accept terms of service' } },
          },
          {
            type: 'input',
            group: 'oidc',
            attributes: { name: 'provider', type: 'submit', value: 'google' },
            meta: { label: { text: 'Google' } },
          },
        ],
      },
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(oidcOnlyInitialSignupFlow))
      .mockResolvedValueOnce(jsonResponse(postCallbackFlow))
      .mockResolvedValueOnce(jsonResponse(postCallbackFlow))
      .mockResolvedValueOnce(jsonResponse({
        identity: { id: 'id-1' },
        session: { id: 'sess-1' },
      }, 200, { 'set-cookie': 'ory_kratos_session=s2; Path=/; HttpOnly' }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    // An OIDC-only registration flow that still presents provider buttons is NOT trait completion.
    const initial = await adapter.flow('register', 'flow-reg-oidc-only');
    expect(initial.oidcOnlyCompletion).toBeUndefined();
    expect(initial.externalProviders).toEqual([{ id: 'google', label: 'Google' }]);

    const loaded = await adapter.flow('register', 'flow-reg-oidc');
    expect(loaded.oidcOnlyCompletion).toBe(true);
    expect(loaded.fields).toEqual([
      {
        key: 'traits.acceptedTerms',
        kind: 'trait',
        type: 'boolean',
        required: true,
        label: 'Accept terms of service',
      },
    ]);
    expect(loaded.externalProviders).toBeUndefined();

    const completed = await adapter.submitFlow('register', 'flow-reg-oidc', {
      method: 'oidc',
      traits: { acceptedTerms: true },
    });
    expect(completed.state).toBe('complete');
    expect(completed.session).toBe(true);
    const submitCall = fetchMock.mock.calls[3];
    expect(JSON.parse(String(submitCall?.[1]?.body))).toEqual({
      method: 'oidc',
      traits: { acceptedTerms: true },
      csrf_token: 'csrf-reg',
    });
  });

  test('rejects method=oidc submissions with neither provider nor traits', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: 'flow-empty',
        ui: {
          nodes: [
            { type: 'input', group: 'default', attributes: { name: 'csrf_token', type: 'hidden', value: 'csrf-e' } },
          ],
        },
      }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    await expect(adapter.submitFlow('login', 'flow-empty', { method: 'oidc' }))
      .rejects.toThrow(/provider identifier or trait completion/u);
  });

  test('detects Ory Kratos v26.2.0 post-OIDC callback trait completion, hides continuation button, projects non-password initialValue, and auto-fills provider on submit', async () => {
    const freshSignupFlow = {
      id: 'flow-signup-fresh',
      state: 'choose_method',
      ui: {
        nodes: [
          {
            group: 'oidc',
            type: 'input',
            attributes: { name: 'provider', type: 'submit', value: 'google' },
            meta: { label: { id: 1040002, text: 'Sign up with Google', type: 'info' } },
          },
          { group: 'default', type: 'input', attributes: { name: 'csrf_token', type: 'hidden', required: true, value: 'csrf-fresh' } },
          { group: 'default', type: 'input', attributes: { name: 'traits.email', type: 'email', required: true }, meta: { label: { text: 'Email address' } } },
          { group: 'password', type: 'input', attributes: { name: 'password', type: 'password', required: true, value: 'never-expose' }, meta: { label: { text: 'Password' } } },
        ],
      },
    };
    const v26PostCallbackFlow = {
      id: 'flow-v26-callback',
      state: 'choose_method',
      active: 'oidc',
      ui: {
        nodes: [
          {
            group: 'oidc',
            type: 'input',
            attributes: { name: 'provider', type: 'submit', value: 'google' },
            meta: { label: { id: 1040003, text: 'Continue', type: 'info' } },
          },
          { group: 'default', type: 'input', attributes: { name: 'csrf_token', type: 'hidden', required: true, value: 'csrf-v26' } },
          { group: 'default', type: 'input', attributes: { name: 'traits.email', type: 'email', required: true, value: 'user@example.test' }, meta: { label: { text: 'Email address' } } },
          { group: 'default', type: 'input', attributes: { name: 'traits.displayName', type: 'text' }, meta: { label: { text: 'Display name' } } },
          {
            group: 'default',
            type: 'input',
            attributes: { name: 'traits.acceptedTerms', type: 'checkbox', required: true },
            meta: { label: { text: 'Accept terms' } },
            messages: [{ id: 4000002, text: 'Property acceptedTerms is missing.', type: 'error' }],
          },
        ],
      },
    };

    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(freshSignupFlow))
      .mockResolvedValueOnce(jsonResponse(v26PostCallbackFlow))
      .mockResolvedValueOnce(jsonResponse(v26PostCallbackFlow))
      .mockResolvedValueOnce(jsonResponse({
        identity: { id: 'id-v26' },
        session: { id: 'sess-v26' },
      }, 200, { 'set-cookie': 'ory_kratos_session=s-v26; Path=/; HttpOnly' }));

    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'https://kratos.internal.example.test',
      adminUrl: 'https://kratos-admin.internal.example.test',
      issuer: 'https://app.example.test',
      fetch: fetchMock,
    });

    const fresh = await adapter.flow('register', 'flow-signup-fresh');
    expect(fresh.oidcOnlyCompletion).toBeUndefined();
    expect(fresh.oidcCompletionProvider).toBeUndefined();
    expect(fresh.externalProviders).toEqual([{ id: 'google', label: 'Sign up with Google' }]);
    const passwordField = fresh.fields.find((field) => field.key === 'password');
    expect(passwordField).toBeDefined();
    expect(passwordField?.initialValue).toBeUndefined();

    const callback = await adapter.flow('register', 'flow-v26-callback');
    expect(callback.oidcOnlyCompletion).toBe(true);
    expect(callback.oidcCompletionProvider).toBe('google');
    expect(callback.externalProviders).toBeUndefined();
    expect(callback.fields.some((field) => field.kind === 'password')).toBe(false);
    expect(callback.fields).toEqual([
      {
        key: 'traits.email',
        kind: 'trait',
        type: 'email',
        required: true,
        label: 'Email address',
        initialValue: 'user@example.test',
      },
      {
        key: 'traits.displayName',
        kind: 'trait',
        type: 'text',
        required: false,
        label: 'Display name',
      },
      {
        key: 'traits.acceptedTerms',
        kind: 'trait',
        type: 'boolean',
        required: true,
        label: 'Accept terms',
      },
    ]);
    expect(callback.messages).toEqual([
      {
        severity: 'error',
        text: 'Property acceptedTerms is missing.',
        code: '4000002',
        field: 'traits.acceptedTerms',
      },
    ]);

    const completed = await adapter.submitFlow('register', 'flow-v26-callback', {
      method: 'oidc',
      traits: { email: 'user@example.test', acceptedTerms: true },
    });
    expect(completed.state).toBe('complete');
    expect(completed.session).toBe(true);
    const submitCall = fetchMock.mock.calls[3];
    expect(JSON.parse(String(submitCall?.[1]?.body))).toEqual({
      method: 'oidc',
      provider: 'google',
      traits: { email: 'user@example.test', acceptedTerms: true },
      csrf_token: 'csrf-v26',
    });
  });
});
