import { type ApplicationIdentityClientOptions, applicationIdentityHttpProtocol, createApplicationIdentityClient } from '@archimancy/identity/client';
import { describe, expect, it } from 'vitest';

type ClientFetch = NonNullable<ApplicationIdentityClientOptions['fetch']>;

const asFetch = (run: (url: Parameters<ClientFetch>[0]) => Promise<Response>): ClientFetch =>
  Object.assign(run, { preconnect: () => undefined });

/** Fake provider: each flow start mints a continuity cookie; the last response wins. */
function fakeProvider(delays: Record<string, number>) {
  const events: string[] = [];
  let cookie: string | undefined;
  let active = 0;
  let overlapped = false;
  const fetch = asFetch(async (url) => {
    const kind = String(url).split('/flows/')[1] ?? '';
    events.push(`start:${kind}`);
    active += 1;
    if (active > 1) overlapped = true;
    await new Promise(resolve => setTimeout(resolve, delays[kind] ?? 0));
    cookie = kind;
    active -= 1;
    events.push(`end:${kind}`);
    return new Response(JSON.stringify({ protocol: applicationIdentityHttpProtocol, id: kind, flowKind: kind }), { status: 200 });
  });
  return { fetch, events, cookie: () => cookie, overlapped: () => overlapped };
}

describe('application identity client flow starts', () => {
  it('runs a slow focus-triggered start before the register start so the final cookie matches the final flow', async () => {
    const provider = fakeProvider({ login: 30, register: 1 });
    const client = createApplicationIdentityClient({ baseUrl: '/id', fetch: provider.fetch });
    const login = client.beginFlow('login');
    const register = client.beginFlow('register');
    await Promise.all([login, register]);
    expect(provider.overlapped()).toBe(false);
    expect(provider.events).toEqual(['start:login', 'end:login', 'start:register', 'end:register']);
    expect(provider.cookie()).toBe('register');
  });

  it('keeps later starts running after an earlier one fails', async () => {
    let calls = 0;
    const client = createApplicationIdentityClient({
      baseUrl: '/id',
      fetch: asFetch(async () => {
        calls += 1;
        if (calls === 1) throw new Error('network');
        return new Response(JSON.stringify({ protocol: applicationIdentityHttpProtocol, id: 'f' }), { status: 200 });
      }),
    });
    const first = client.beginFlow('login');
    const second = client.beginFlow('register');
    await expect(first).rejects.toThrow('network');
    await expect(second).resolves.toMatchObject({ id: 'f' });
  });
});
