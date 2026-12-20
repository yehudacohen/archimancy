import {
  ApplicationIdentityClientError,
  type ApplicationIdentityFlowField,
  applicationIdentityTransitionInput,
  applicationIdentityHttpProtocol,
  createApplicationIdentityClient,
} from '@archimancy/identity/client';
import { describe, expect, it } from 'vitest';

const fields: readonly ApplicationIdentityFlowField[] = [
  { key: 'identifier', kind: 'identifier', type: 'text', required: true },
  { key: 'password', kind: 'password', type: 'password', required: true },
  { key: 'traits.email', kind: 'trait', type: 'email', required: true },
  { key: 'traits.name.first', kind: 'trait', type: 'text', required: false },
  { key: 'traits.age', kind: 'trait', type: 'number', required: false },
  { key: 'traits.consent', kind: 'trait', type: 'boolean', required: true },
  { key: 'traits.newsletter', kind: 'trait', type: 'boolean', required: false },
];

describe('application identity transition input', () => {
  it('builds nested, typed traits from form values keyed by field', () => {
    expect(applicationIdentityTransitionInput(fields, {
      identifier: 'person@example.test',
      password: 'secret',
      'traits.email': 'person@example.test',
      'traits.name.first': 'Ada',
      'traits.age': '42',
      'traits.consent': true,
      'traits.newsletter': false,
      'traits.unknown': 'ignored',
    })).toEqual({
      identifier: 'person@example.test',
      password: 'secret',
      traits: { email: 'person@example.test', name: { first: 'Ada' }, age: 42, consent: true },
    });
  });

  it('omits an unticked confirmation and empty values so the provider reports them', () => {
    expect(applicationIdentityTransitionInput(fields, { password: '', 'traits.consent': false })).toEqual({});
  });

  it('carries the provider messages of a rejected step on the client error', async () => {
    const client = createApplicationIdentityClient({
      fetch: Object.assign(async () => Response.json({
        protocol: applicationIdentityHttpProtocol,
        kind: 'error',
        code: 'invalid_request',
        message: 'Check the highlighted details and try again.',
        retryable: false,
        messages: [
          { severity: 'error', text: 'Property consent is missing.', code: '4000002', field: 'traits.consent' },
          { severity: 'loud', text: 'not a message' },
        ],
      }, { status: 400 }), { preconnect() {} }),
    });
    const error = await client.transitionFlow('register~flow', 'password', {}).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApplicationIdentityClientError);
    expect(error).toMatchObject({
      code: 'invalid_request',
      status: 400,
      messages: [{ severity: 'error', text: 'Property consent is missing.', code: '4000002', field: 'traits.consent' }],
    });
  });

  it('resolves default identity baseUrl from the configured browser runtime base path', async () => {
    const adapterKey = Symbol.for('@archimancy/client/operation-adapters');
    // typecast: test mutates the realm-local browser adapter symbol slot on globalThis.
    const globalState = globalThis as Record<symbol, { defaultBrowserBaseUrl?: string } | undefined>;
    const previous = globalState[adapterKey];
    const requested: string[] = [];
    const mockFetch = Object.assign(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return Response.json({
        protocol: applicationIdentityHttpProtocol,
        kind: 'account',
        subject: 'sub-1',
        verified: true,
        methods: [],
        mfaMethods: [],
      });
    }, { preconnect() {} });
    try {
      globalState[adapterKey] = { ...(previous ?? {}), defaultBrowserBaseUrl: '/api' };
      const configuredClient = createApplicationIdentityClient({ fetch: mockFetch });
      await configuredClient.account();
      expect(requested).toEqual(['/api/identity/account']);

      delete globalState[adapterKey];
      const fallbackClient = createApplicationIdentityClient({ fetch: mockFetch });
      await fallbackClient.account();
      expect(requested).toEqual(['/api/identity/account', '/__archimancy/v1/identity/account']);
    } finally {
      if (previous === undefined) delete globalState[adapterKey];
      else globalState[adapterKey] = previous;
    }
  });
});
