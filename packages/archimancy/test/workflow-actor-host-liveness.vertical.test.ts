import { createServer } from 'node:http';
import { createServer as reservePort } from 'node:net';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { fetchApplicationWorkflowActorHost } from '../src/workflow-runtime.js';

it('waits for a late listener with aggregate readiness still failing and dispatches the unchanged POST exactly once', async () => {
  const reservation = reservePort(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing neutral port');
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const requests: { path: string; method: string; token?: string; body?: string }[] = [];
  const server = createServer(async (request, response) => {
    const row = { path: request.url ?? '', method: request.method ?? '', ...(request.headers.authorization ? { token: request.headers.authorization } : {}) };
    requests.push(row);
    if (request.url === '/__archimancy/v1/healthz') { response.writeHead(200); response.end('{"live":true}'); }
    else if (request.url === '/__archimancy/v1/readyz') { response.writeHead(503); response.end('{"ready":false}'); }
    else { let body = ''; for await (const chunk of request) body += chunk; requests[requests.length - 1] = { ...row, body }; response.writeHead(500); response.end('effect-failure'); }
  });
  const timer = setTimeout(() => server.listen(address.port, '127.0.0.1'), 120);
  try {
    const response = await fetchApplicationWorkflowActorHost(`http://127.0.0.1:${address.port}/__archimancy/v1/internal/actors/invoke`,
      { method: 'POST', headers: { authorization: 'Bearer neutral-token' }, body: 'exact-body' },
      { signal: new AbortController().signal, deadline: new Date(Date.now() + 2000).toISOString() });
    expect(response.status).toBe(500); await response.body?.cancel();
    expect(requests.some(request => request.path.endsWith('/readyz'))).toBe(false);
    expect(requests.filter(request => request.method === 'POST')).toEqual([{ path: '/__archimancy/v1/internal/actors/invoke', method: 'POST', token: 'Bearer neutral-token', body: 'exact-body' }]);
    expect(requests.some(request => request.path.endsWith('/healthz'))).toBe(true);
  } finally { clearTimeout(timer); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

it('cancels a pending liveness wait without dispatching an actor effect', async () => {
  const controller = new AbortController(), reason = new Error('NEUTRAL_CANCEL');
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  }));
  const timer = setTimeout(() => controller.abort(reason), 20);
  try {
    await expect(fetchApplicationWorkflowActorHost('http://127.0.0.1:12345/actors', { method: 'POST' },
      { signal: controller.signal, deadline: new Date(Date.now() + 1000).toISOString() })).rejects.toBe(reason);
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  } finally { clearTimeout(timer); fetcher.mockRestore(); }
});

it('refuses expired and late-success task deadlines before any POST', async () => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now), fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    now = 1100; return new Response(null, { status: 200 });
  });
  try {
    await expect(fetchApplicationWorkflowActorHost('http://127.0.0.1:12345/actors', { method: 'POST' },
      { signal: new AbortController().signal, deadline: new Date(1000).toISOString() })).rejects.toThrow('DEADLINE_EXCEEDED');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(fetchApplicationWorkflowActorHost('http://127.0.0.1:12345/actors', { method: 'POST' },
      { signal: new AbortController().signal, deadline: new Date(1100).toISOString() })).rejects.toThrow('DEADLINE_EXCEEDED');
    expect(fetcher.mock.calls).toHaveLength(1); expect(fetcher.mock.calls[0]?.[1]?.method).not.toBe('POST');
  } finally { clock.mockRestore(); fetcher.mockRestore(); }
});

it('preserves a POST transport failure without retrying the effect', async () => {
  const failure = Object.assign(new Error('NEUTRAL_POST_FAILURE'), { code: 'ECONNRESET' });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    if (init?.method === 'POST') throw failure; return new Response(null, { status: 200 });
  });
  try {
    await expect(fetchApplicationWorkflowActorHost('http://127.0.0.1:12345/actors', { method: 'POST', body: 'exact' },
      { signal: new AbortController().signal, deadline: new Date(Date.now() + 1000).toISOString() })).rejects.toBe(failure);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  } finally { fetcher.mockRestore(); }
});
