// typecast-file-boundary: Fetch doubles bridge DOM stream types while runtime protocol checks remain under test.
import {
  createHttpApplicationQueryTransport,
  createHttpApplicationRuntimeTransport,
  queryInputKey,
} from '@archimancy/client';
import { describe, expect, it, vi } from 'vitest';

describe('browser-safe HTTP/SSE query transport', () => {
  it.each([undefined, null, false, 0, '', Symbol('query-reader-failure'), { kind: 'reader-failure' }, new Error('reader-failure')])('normalizes arbitrary SSE reader failures and invokes onError once (%#)', async thrown => {
    const fetch = vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.error(thrown); } }), { status: 200 }));
    const errors: Error[] = [];
    const signal = new AbortController();
    createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch }).subscribe(
      'cards.v1', {}, 'cursor-1', { signal: signal.signal, onEvent: () => undefined, onError: error => errors.push(error) },
    );
    await waitFor(() => errors.length === 1);
    expect(errors).toHaveLength(1);
    if (thrown instanceof Error) expect(errors[0]).toBe(thrown);
    else expect(errors[0]).toMatchObject({ cause: thrown });
    signal.abort();
  });

  it('normalizes a hostile SSE reader failure without an unhandled rejection', async () => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile prototype trap'); } });
    const fetch = vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.error(hostile); } }), { status: 200 }));
    const errors: Error[] = [];
    const signal = new AbortController();
    createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch }).subscribe(
      'cards.v1', {}, 'cursor-1', { signal: signal.signal, onEvent: () => undefined, onError: error => errors.push(error) },
    );
    await waitFor(() => errors.length === 1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect((errors[0] as Error & { readonly cause?: unknown }).cause).toBe(hostile);
    signal.abort();
  });

  it('preserves the Window receiver when the default fetch implementation is captured', async () => {
    const originalFetch = globalThis.fetch;
    const snapshot = { kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'cards.v1', inputKey: queryInputKey({}), value: [], cursor: 'cursor-1', capability: 'resumableInvalidation', generatedAt: '2026-07-15T00:00:00.000Z' } as const;
    globalThis.fetch = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response(JSON.stringify(snapshot), { status: 200 }));
    }) as unknown as typeof globalThis.fetch;
    try {
      await expect(createHttpApplicationQueryTransport().snapshot('cards.v1', {})).resolves.toEqual(snapshot);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('validates snapshots and transparently resumes bounded CRLF SSE streams from the last cursor', async () => {
    const input = { setId: 'set-1' };
    const snapshot = { kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'cards.v1', inputKey: queryInputKey(input), value: [{ id: 'card-1' }], cursor: 'cursor-1', capability: 'resumableInvalidation', generatedAt: '2026-07-15T00:00:00.000Z' } as const;
    let multiplexRequest = 0;
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/queries/multiplex')) {
        multiplexRequest += 1;
        const body = JSON.parse(String(init?.body)) as { readonly subscriptions: readonly { readonly id: string }[] };
        const subscriptionId = body.subscriptions[0]?.id;
        if (multiplexRequest === 1) {
          return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(`event: message\r\ndata: {"protocol":"archimancy.query-multiplex/v1alpha1","kind":"event","subscriptionId":${JSON.stringify(subscriptionId)},"event":{"kind":"invalidate","protocol":"archimancy.query/v1alpha1","id":"cards.v1:2","sequence":2,"query":"cards.v1","cursor":"cursor-2","models":["Card"]}}\r\n\r\n`)); controller.close(); } }), { status: 200 });
        }
        return new Response(new ReadableStream(), { status: 200 });
      }
      return new Response(JSON.stringify(snapshot), { status: 200 });
    });
    const transport = createHttpApplicationQueryTransport({ baseUrl: 'https://catalog.test', fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(transport.snapshot('cards.v1', input)).resolves.toEqual(snapshot);
    const events: unknown[] = [];
    const errors: Error[] = [];
    const subscription = new AbortController();
    transport.subscribe('cards.v1', input, snapshot.cursor, { signal: subscription.signal, onEvent: (event) => events.push(event), onError: (error) => errors.push(error) });
    await waitFor(() => fetch.mock.calls.filter(([url]) => String(url).endsWith('/queries/multiplex')).length === 2);
    expect(events).toEqual([expect.objectContaining({ kind: 'invalidate', cursor: 'cursor-2' })]);
    expect(errors).toEqual([]);
    const multiplexCalls = fetch.mock.calls.filter(([url]) => String(url).endsWith('/queries/multiplex'));
    expect(multiplexCalls).toHaveLength(2);
    const resumed = JSON.parse(String(multiplexCalls[1]?.[1]?.body)) as { readonly subscriptions: readonly { readonly cursor: string }[] };
    expect(resumed.subscriptions[0]?.cursor).toBe('cursor-2');
    subscription.abort();
  });

  it('fails closed for oversized or malformed protocol messages', async () => {
    const oversized = createHttpApplicationQueryTransport({ maxSnapshotBytes: 4, fetch: (async () => new Response('12345')) as unknown as typeof globalThis.fetch });
    await expect(oversized.snapshot('cards.v1', {})).rejects.toThrow('exceeded');
    const malformed = createHttpApplicationQueryTransport({ fetch: (async () => new Response(JSON.stringify({ kind: 'snapshot', query: 'cards.v1' }))) as unknown as typeof globalThis.fetch });
    await expect(malformed.snapshot('cards.v1', {})).rejects.toThrow('violates');
  });

  it('coalesces concurrent logical query subscriptions onto one browser connection', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { readonly subscriptions: readonly { readonly id: string; readonly query: string }[] };
      const payload = body.subscriptions.map((subscription, index) => `data: ${JSON.stringify({
        protocol: 'archimancy.query-multiplex/v1alpha1',
        kind: 'event',
        subscriptionId: subscription.id,
        event: { kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: `${subscription.query}:${index + 1}`, sequence: index + 1, query: subscription.query, cursor: `cursor-${index + 1}`, models: ['Card'] },
      })}\n\n`).join('');
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(payload)); } }), { status: 200 });
    });
    const transport = createHttpApplicationQueryTransport({ baseUrl: 'https://catalog.test', fetch: fetch as unknown as typeof globalThis.fetch });
    const first: unknown[] = [];
    const second: unknown[] = [];
    const firstController = new AbortController();
    const secondController = new AbortController();
    transport.subscribe('cards.first.v1', {}, 'first-cursor', { signal: firstController.signal, onEvent: (event) => first.push(event), onError: () => undefined });
    transport.subscribe('cards.second.v1', {}, 'second-cursor', { signal: secondController.signal, onEvent: (event) => second.push(event), onError: () => undefined });
    await waitFor(() => first.length === 1 && second.length === 1);

    expect(fetch).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { readonly subscriptions: readonly unknown[] };
    expect(request.subscriptions).toHaveLength(2);
    expect(first).toEqual([expect.objectContaining({ query: 'cards.first.v1' })]);
    expect(second).toEqual([expect.objectContaining({ query: 'cards.second.v1' })]);
    firstController.abort();
    secondController.abort();
  });

  it('fails closed instead of reconnecting after a malformed multiplex frame', async () => {
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"kind":"not-the-protocol"}\n\n'));
        controller.close();
      },
    }), { status: 200 }));
    const errors: Error[] = [];
    createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch }).subscribe(
      'cards.v1',
      {},
      'cursor-1',
      { signal: new AbortController().signal, onEvent: () => undefined, onError: (error) => errors.push(error) },
    );
    await waitFor(() => errors.length === 1);
    expect(errors[0]?.message).toContain('violates');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves structured server retry hints on multiplex subscription failures', async () => {
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
          protocol: 'archimancy.query-multiplex/v1alpha1',
          kind: 'error',
          subscriptionId: 'subscription-1',
          error: 'subscription_limit',
          retryAfterSeconds: 5,
        })}\n\n`));
        controller.close();
      },
    }), { status: 200 }));
    const errors: Error[] = [];
    const subscription = new AbortController();
    createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch }).subscribe(
      'cards.v1', {}, 'cursor-1', {
        signal: subscription.signal,
        onEvent: () => undefined,
        onError: (error) => errors.push(error),
      },
    );
    await waitFor(() => errors.length === 1);
    expect(errors[0]).toMatchObject({
      name: 'ApplicationQuerySubscriptionError',
      retryAfterSeconds: 5,
    });
    expect(errors[0]?.message).toContain('retry after 5s');
    subscription.abort();
  });

  it('waits for physical SSE cancellation before opening a replacement connection', async () => {
    const cancellationGates: Array<{
      readonly started: Promise<void>;
      start(): void;
      release(): void;
      readonly completed: Promise<void>;
    }> = [];
    let activeConnections = 0;
    let maximumConnections = 0;
    const fetch = vi.fn(async () => {
      activeConnections += 1;
      maximumConnections = Math.max(maximumConnections, activeConnections);
      let startCancellation: (() => void) | undefined;
      let releaseCancellation: (() => void) | undefined;
      const started = new Promise<void>((resolve) => { startCancellation = resolve; });
      const completed = new Promise<void>((resolve) => { releaseCancellation = resolve; }).then(() => {
        activeConnections -= 1;
      });
      cancellationGates.push({
        started,
        start: () => startCancellation?.(),
        release: () => releaseCancellation?.(),
        completed,
      });
      const gate = cancellationGates.at(-1);
      return new Response(new ReadableStream<Uint8Array>({
        cancel() {
          gate?.start();
          return gate?.completed;
        },
      }), { status: 200 });
    });
    const transport = createHttpApplicationQueryTransport({
      baseUrl: 'https://catalog.test',
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const first = new AbortController();
    const second = new AbortController();
    transport.subscribe('cards.first.v1', {}, 'first-cursor', {
      signal: first.signal,
      onEvent: () => undefined,
      onError: () => undefined,
    });
    await waitFor(() => fetch.mock.calls.length === 1);

    transport.subscribe('cards.second.v1', {}, 'second-cursor', {
      signal: second.signal,
      onEvent: () => undefined,
      onError: () => undefined,
    });
    await cancellationGates[0]?.started;
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);

    cancellationGates[0]?.release();
    await waitFor(() => fetch.mock.calls.length === 2);
    expect(maximumConnections).toBe(1);

    first.abort();
    second.abort();
    await cancellationGates[1]?.started;
    cancellationGates[1]?.release();
    await cancellationGates[1]?.completed;
  });

  it('coalesces rapid subscribe and unsubscribe bursts across async ticks into one multiplex restart', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(new ReadableStream<Uint8Array>(), { status: 200 }));
      const transport = createHttpApplicationQueryTransport({
        baseUrl: 'https://catalog.test',
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      const first = new AbortController();
      transport.subscribe('cards.first.v1', {}, 'cursor-1', {
        signal: first.signal,
        onEvent: () => undefined,
        onError: () => undefined,
      });
      // Cold connect runs immediately on microtask without waiting for the debounce window.
      await Promise.resolve();
      await Promise.resolve();
      expect(fetch).toHaveBeenCalledTimes(1);

      const second = new AbortController();
      const third = new AbortController();
      const fourth = new AbortController();
      transport.subscribe('cards.second.v1', {}, 'cursor-2', {
        signal: second.signal,
        onEvent: () => undefined,
        onError: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(15);
      transport.subscribe('cards.third.v1', {}, 'cursor-3', {
        signal: third.signal,
        onEvent: () => undefined,
        onError: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(15);
      second.abort();
      transport.subscribe('cards.fourth.v1', {}, 'cursor-4', {
        signal: fourth.signal,
        onEvent: () => undefined,
        onError: () => undefined,
      });
      expect(fetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(49);
      expect(fetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
      expect(fetch).toHaveBeenCalledTimes(2);
      const restarted = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as {
        readonly subscriptions: readonly { readonly query: string }[];
      };
      expect(restarted.subscriptions.map((entry) => entry.query)).toEqual([
        'cards.first.v1',
        'cards.third.v1',
        'cards.fourth.v1',
      ]);

      first.abort();
      third.abort();
      fourth.abort();
      await vi.advanceTimersByTimeAsync(50);
      await Promise.resolve();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('HTTP application runtime transport', () => {
  it('preserves explicit identities across retries and isolates concurrent calls', async () => {
    const seen: { id: string; key: string | null }[] = [];
    const transport = createHttpApplicationRuntimeTransport({
      baseUrl: 'https://application.test', headers: { 'idempotency-key': 'configured-default' },
      fetch: (async (url, init) => {
        const request = new Request(url, init);
        const body = await request.json();
        seen.push({ id: body.input.id, key: request.headers.get('idempotency-key') });
        return new Response(JSON.stringify({ protocol: 'archimancy.runtime/v1alpha1', operation: 'test.create', result: { id: body.input.id } }));
      }) as typeof globalThis.fetch,
    });
    const operation = { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'test.create', model: 'test', name: 'create', operation: 'custom', transport: 'runtime' } as const;
    await Promise.all(['first', 'second', 'first'].map(id => transport.execute(operation, { id }, { idempotencyKey: id })));
    expect(seen).toEqual([{ id: 'first', key: 'first' }, { id: 'second', key: 'second' }, { id: 'first', key: 'first' }]);
    for (const key of ['', ' trimmed ', 'invalid\r\nheader']) {
      await expect(transport.execute(operation, { id: 'invalid' }, { idempotencyKey: key })).rejects.toThrow('exact idempotency key');
    }
    expect(seen).toHaveLength(3);
  });

  it('uses the canonical runtime envelope and supplies a per-invocation idempotency key', async () => {
    let request: Request | undefined;
    const transport = createHttpApplicationRuntimeTransport({
      baseUrl: 'https://application.test/__archimancy/v1',
      fetch: (async (input, init) => {
        request = new Request(input, init);
        return new Response(JSON.stringify({
          protocol: 'archimancy.runtime/v1alpha1',
          operation: 'archimancy://http/public-assistant/operations/ask',
          result: { answer: 'Hello' },
        }));
      }) as typeof globalThis.fetch,
    });
    await expect(transport.execute({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: 'archimancy://http/public-assistant/operations/ask',
      model: 'public-assistant',
      name: 'ask',
      operation: 'custom',
      transport: 'runtime',
    }, { question: 'Hello?' })).resolves.toEqual({ answer: 'Hello' });
    expect(request?.url).toBe(
      'https://application.test/__archimancy/v1/runtime?operation=archimancy%3A%2F%2Fhttp%2Fpublic-assistant%2Foperations%2Fask',
    );
    const requestUrl = new URL(request?.url ?? '');
    expect(requestUrl.pathname).toBe('/__archimancy/v1/runtime');
    expect(requestUrl.pathname).not.toContain('%2F');
    expect(requestUrl.pathname).not.toContain('//');
    expect(requestUrl.searchParams.get('operation')).toBe(
      'archimancy://http/public-assistant/operations/ask',
    );
    expect(request?.headers.get('idempotency-key')).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    await expect(request?.json()).resolves.toEqual({
      input: { question: 'Hello?' },
    });
  });

  it('keeps URI operation identifiers out of the request pathname for every runtime operation scheme', async () => {
    const seenUrls: string[] = [];
    const transport = createHttpApplicationRuntimeTransport({
      baseUrl: 'https://application.test/__archimancy/v1',
      fetch: (async (input, init) => {
        const request = new Request(input, init);
        seenUrls.push(request.url);
        const operation = new URL(request.url).searchParams.get('operation') ?? '';
        return new Response(JSON.stringify({
          protocol: 'archimancy.runtime/v1alpha1',
          operation,
          result: { ok: true },
        }));
      }) as typeof globalThis.fetch,
    });
    for (const id of [
      'archimancy://http/public-api/operations/submit',
      'archimancy://commands/orders/create',
      'archimancy://queries/catalog/summary',
      'objectStore.documents.createUpload',
    ]) {
      await expect(transport.execute({
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id,
        model: 'catalog',
        name: 'submit',
        operation: 'custom',
        transport: 'runtime',
      }, {})).resolves.toEqual({ ok: true });
    }
    expect(seenUrls).toHaveLength(4);
    for (const rawUrl of seenUrls) {
      const parsed = new URL(rawUrl);
      expect(parsed.pathname).toBe('/__archimancy/v1/runtime');
      expect(parsed.pathname).not.toMatch(/%2f|\/\//i);
    }
  });
});

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for HTTP transport state.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
