import {
  type ApplicationQueryBinding,
  type ApplicationRelationalContext,
  applicationAdmittedContextDigest,
  applicationRequestContextValues,
  createApplicationFetchGateway,
  IdentityProvider,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { describe, expect, it } from 'vitest';
import { testApplicationAdmission, testApplicationPrincipal } from '../../../test-support/application-principal.js';

describe('framework-neutral application gateway', () => {
  it('maps explicit no-admission to 401 while preserving thrown provider failures as 500', async () => {
    const identity = IdentityProvider.from(async (request) => {
      if (request.headers.get('x-mode') === 'missing') return undefined;
      throw Object.assign(new Error('provider unavailable'), { status: 401 });
    });
    const gateway = createApplicationFetchGateway({
      identity,
      cursorSecret: 'application-gateway-cursor-secret-32-characters',
      objects: [{
          name: 'files',
          mode: 'mutable',
          maxObjectBytes: 1024,
          contentTypes: ['text/plain'],
          browser: { upload: 'signed', download: 'signed', downloadAccess: 'owner', ttlSeconds: 60 },
          runtime: {
            async put() { throw new Error('unused'); },
            async get() { return undefined; },
            async head() { return undefined; },
            async delete() { return undefined; },
            async signUpload() { throw new Error('unused'); },
            async signDownload() { throw new Error('unused'); },
          },
      }],
    });
    const missing = await gateway.handle(new Request('https://app.test/__archimancy/v1/runtime/objectStore.files.createUpload', {
      method: 'POST',
      body: JSON.stringify({ input: { contentType: 'text/plain', size: 1, sha256: 'a'.repeat(64) } }),
      headers: { 'x-mode': 'missing' },
    }));
    expect(missing.status).toBe(401);
    const outage = await gateway.handle(new Request('https://app.test/__archimancy/v1/runtime/objectStore.files.createUpload', {
      method: 'POST',
      body: JSON.stringify({ input: { contentType: 'text/plain', size: 1, sha256: 'a'.repeat(64) } }),
    }));
    expect(outage.status).toBe(500);
  });

  it('mounts authenticated query dispatch below a versioned Fetch boundary', async () => {
    const query: ApplicationQueryBinding<{ readonly limit: number }, readonly string[]> = {
      kind: 'applicationQuery',
      id: 'entries.published.v1',
      name: 'entries.published',
      version: 'v1',
      input: type({ limit: 'number.integer >= 1' }),
      output: type('string[]'),
      trustedContext: [],
      reads: [{ $model: { name: 'GuestBookEntry' } }],
      budgets: { timeoutMs: 1_000, maxResultBytes: 10_000, maxRows: 100 },
      database: { kind: 'applicationDatabase', name: 'guestbook', provider: { kind: 'postgres' }, schema: {} },
      async authorize(principal) { return principal.id === 'author'; },
      async run() { return ['hello']; },
    };
    const identity = IdentityProvider.from(async () =>
      testApplicationAdmission('author', {
        authorityRevision: 'membership-1',
        trustedContext: { guestbook: 'main' },
      }));
    const gateway = createApplicationFetchGateway({
      identity,
      cursorSecret: 'framework-neutral-cursor-secret-with-32-characters',
      query: {
        // typecast: the gateway intentionally erases this fixture's concrete query payload while its ArkType schemas remain authoritative.
        queries: [query as ApplicationQueryBinding<unknown, unknown>],
        context: (requestIdentity) => {
          expect(applicationAdmittedContextDigest(requestIdentity.admittedContext)).toBe(applicationAdmittedContextDigest({
            values: applicationRequestContextValues(testApplicationPrincipal('author', {
              authorityRevision: 'membership-1',
              trustedContext: { guestbook: 'main' },
            }), 'membership-1', { guestbook: 'main' }),
            digestSecret: 'framework-neutral-cursor-secret-with-32-characters',
          }));
          return relationalContext();
        },
      },
    });
    const response = await gateway.handle(new Request(
      'https://guestbook.test/__archimancy/v1/queries/entries.published.v1/snapshot',
      { method: 'POST', body: JSON.stringify({ input: { limit: 20 } }) },
    ));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      kind: 'snapshot',
      query: 'entries.published.v1',
      value: ['hello'],
    });
    await expect(gateway.handle(new Request('https://guestbook.test/__archimancy/v1/healthz')).then((value) => value.json())).resolves.toEqual({ live: true });
    await expect(gateway.handle(new Request('https://guestbook.test/__archimancy/v1/readyz')).then((value) => value.json())).resolves.toEqual({ ready: true });
  });

  it('keeps framework routing outside the gateway', async () => {
    const gateway = createApplicationFetchGateway({
      identity: IdentityProvider.from(async () =>
        testApplicationAdmission('author', { authorityRevision: 'membership-1' })),
      cursorSecret: 'framework-neutral-cursor-secret-with-32-characters',
    });
    expect((await gateway.handle(new Request('https://guestbook.test/'))).status).toBe(404);
    expect((await gateway.handle(new Request('https://guestbook.test/__archimancy/v1/unknown'))).status).toBe(404);
  });
});

function relationalContext(): ApplicationRelationalContext {
  return {
    admittedContext: { values: {}, digestSecret: 'application-gateway-test-context-secret' },
    trustedContext: {},
    database() { throw new Error('not used'); },
    async run(_binding, handler) { return handler(); },
    async snapshot(_binding, handler) {
      const metadata = { sequence: 1, asOf: new Date(0).toISOString() };
      return { value: await handler(metadata), ...metadata };
    },
    async changes() { return { items: [], retentionFloor: 0, highWatermark: 1 }; },
    // typecast: the fixture never reads db; never marks the deliberately unavailable transactional client.
    async transaction(_binding, handler) { return handler({ db: undefined as never, changes: { invalidate() {}, reset() {} } }); },
    async get() { return undefined; },
    async update() { throw new Error('not used'); },
  };
}
