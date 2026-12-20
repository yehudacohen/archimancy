// typecast-file-boundary: Controlled Fetch fixtures implement the invoked standard Fetch surface without Bun's preconnect extension.
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createSearxngApplicationWebSearch } from '../src/runtime.js';

const request = { admissionId: 'admission', idempotencyKey: 'logical-call', query: 'bounded search' };

describe('SearXNG dispatch observations', () => {
  it('preserves unknown after a real HTTP response is lost and does not retry', async () => {
    let calls = 0;
    const server = createServer((_request, response) => {
      calls++;
      response.destroy();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing owned server address.');
      const search = createSearxngApplicationWebSearch({ endpoint: `http://127.0.0.1:${address.port}` });
      await expect(search(request)).rejects.toMatchObject({
        code: 'ARCHIMANCY_WEB_SEARCH_FAILURE', reason: 'transport',
        dispatch: { state: 'unknown', usage: 'unknown', cost: 'unknown' },
      });
      expect(calls).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('reports validation rejection without dispatching', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    const search = createSearxngApplicationWebSearch({
      endpoint: 'https://search.example.test', fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(search({ ...request, query: '' })).rejects.toMatchObject({
      code: 'ARCHIMANCY_WEB_SEARCH_FAILURE', reason: 'invalid-request',
      dispatch: { state: 'not-dispatched', usage: 'unknown', cost: 'unknown', deduplication: 'unsupported' },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['transport', 'http', 'malformed'] as const)('retains unknown dispatch after %s failure without raw details', async kind => {
    const fetch = vi.fn(async () => {
      if (kind === 'transport') throw new Error('private-transport-detail');
      return kind === 'http'
        ? new Response('private-transport-detail', { status: 503 })
        : new Response('private-transport-detail');
    });
    const search = createSearxngApplicationWebSearch({
      endpoint: 'https://search.example.test', fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const failure = await search(request).catch(error => error);
    expect(failure).toMatchObject({
      code: 'ARCHIMANCY_WEB_SEARCH_FAILURE',
      dispatch: { state: 'unknown', usage: 'unknown', cost: 'unknown', deduplication: 'unsupported' },
    });
    expect(String(failure)).not.toContain('private-transport-detail');
    expect(failure.cause).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports response receipt separately from accounting and does not deduplicate echoed IDs', async () => {
    const fetch = vi.fn(async () => new Response('{"results":[]}'));
    const search = createSearxngApplicationWebSearch({
      endpoint: 'https://search.example.test', fetch: fetch as unknown as typeof globalThis.fetch,
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await search(request);
      expect(response.receipt).toMatchObject({
        admissionId: request.admissionId, idempotencyKey: request.idempotencyKey,
        dispatch: { state: 'response-received', usage: 'unknown', cost: 'unknown', deduplication: 'unsupported' },
      });
      expect(Object.isFrozen(response.receipt.dispatch)).toBe(true);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
