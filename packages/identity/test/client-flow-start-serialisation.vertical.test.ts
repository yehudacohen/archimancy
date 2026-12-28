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

  it('retries beginFlow on timeout, network TypeError, and 503 with bounded backoff and validates options', async () => {
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', requestTimeoutMs: 0 })).toThrow(RangeError);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', requestTimeoutMs: 0 })).toThrow(/requestTimeoutMs/u);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', requestTimeoutMs: 2_147_483_648 })).toThrow(RangeError);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', requestTimeoutMs: 2_147_483_648 })).toThrow(/requestTimeoutMs/u);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', requestTimeoutMs: 2_147_483_647 })).not.toThrow();
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', retryBackoffMs: [-1] })).toThrow(RangeError);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', retryBackoffMs: [-1] })).toThrow(/retryBackoffMs/u);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', retryBackoffMs: [2_147_483_648] })).toThrow(RangeError);
    expect(() => createApplicationIdentityClient({ baseUrl: '/id', retryBackoffMs: [2_147_483_648] })).toThrow(/retryBackoffMs/u);

    // Timeout on attempt 1 -> succeeds on attempt 2.
    let timeoutCalls = 0;
    const timeoutClient = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 20,
      retryBackoffMs: [0, 0],
      fetch: asFetch(async () => {
        timeoutCalls += 1;
        if (timeoutCalls === 1) {
          return await new Promise<Response>(() => {});
        }
        return new Response(JSON.stringify({ protocol: applicationIdentityHttpProtocol, id: 'ok-after-timeout', flowKind: 'login' }), { status: 200 });
      }),
    });
    await expect(timeoutClient.beginFlow('login')).resolves.toMatchObject({ id: 'ok-after-timeout' });
    expect(timeoutCalls).toBe(2);

    // Network TypeError on attempt 1, non-JSON 503 gateway error on attempt 2 -> succeeds on attempt 3.
    let transientCalls = 0;
    const transientClient = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 500,
      retryBackoffMs: [0, 0],
      fetch: asFetch(async () => {
        transientCalls += 1;
        if (transientCalls === 1) throw new TypeError('Failed to fetch');
        if (transientCalls === 2) return new Response('<html>503 Service Unavailable</html>', { status: 503 });
        return new Response(JSON.stringify({ protocol: applicationIdentityHttpProtocol, id: 'ok-after-503', flowKind: 'login' }), { status: 200 });
      }),
    });
    await expect(transientClient.beginFlow('login')).resolves.toMatchObject({ id: 'ok-after-503' });
    expect(transientCalls).toBe(3);

    // Exhausting retries surfaces a clear timeout error.
    let exhaustedCalls = 0;
    const exhaustedClient = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 15,
      retryBackoffMs: [0, 0],
      fetch: asFetch(async () => {
        exhaustedCalls += 1;
        return await new Promise<Response>(() => {});
      }),
    });
    await expect(exhaustedClient.beginFlow('login')).rejects.toThrow(/timed out after 15ms/u);
    expect(exhaustedCalls).toBe(3);
  });

  it('aborts immediately on caller AbortSignal without retrying and never retries transitionFlow', async () => {
    const controller = new AbortController();
    let abortCalls = 0;
    const abortClient = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 5_000,
      retryBackoffMs: [0, 0],
      fetch: asFetch(async () => {
        abortCalls += 1;
        controller.abort(new Error('caller-cancelled'));
        return await new Promise<Response>(() => {});
      }),
    });
    await expect(abortClient.beginFlow('login', {}, { signal: controller.signal })).rejects.toThrow('caller-cancelled');
    expect(abortCalls).toBe(1);

    let submitCalls = 0;
    const submitClient = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 500,
      retryBackoffMs: [0, 0],
      fetch: asFetch(async () => {
        submitCalls += 1;
        return new Response('unavailable', { status: 503 });
      }),
    });
    await expect(submitClient.transitionFlow('login~1', 'password', { identifier: 'a@example.test', password: 'x' })).rejects.toThrow(/invalid JSON|503/u);
    expect(submitCalls).toBe(1);
  });

  it('snapshots retryBackoffMs so caller mutation after construction cannot alter retries', async () => {
    const backoff = [0];
    let calls = 0;
    const client = createApplicationIdentityClient({
      baseUrl: '/id',
      requestTimeoutMs: 500,
      retryBackoffMs: backoff,
      fetch: asFetch(async () => {
        calls += 1;
        if (calls === 1) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify({ protocol: applicationIdentityHttpProtocol, id: 'ok-after-mutate', flowKind: 'login' }), { status: 200 });
      }),
    });
    // Mutating the caller-owned array after construction must not delay or extend retries.
    backoff[0] = 60_000;
    backoff.push(2_147_483_648);
    await expect(client.beginFlow('login')).resolves.toMatchObject({ id: 'ok-after-mutate' });
    expect(calls).toBe(2);
  });
});
