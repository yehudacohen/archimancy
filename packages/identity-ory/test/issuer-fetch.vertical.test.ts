import { expect, it, vi } from 'vitest';
import { createOryIssuerFetch } from '../src/issuer-fetch.js';

const network = vi.hoisted(() => ({
  lookup: vi.fn(),
  fetch: vi.fn(),
  agent: vi.fn<(options: { connect: { lookup: (host: string, hints: object, callback: () => void) => void } }) => void>(),
}));
vi.mock('node:dns', () => ({ lookup: network.lookup }));
vi.mock('undici/index.js', () => ({ Agent: class {
  constructor(options: Parameters<typeof network.agent>[0]) { network.agent(options); }
}, fetch: network.fetch }));

it('resolves the Gateway privately while retaining the HTTPS issuer and refusing another origin', async () => {
  const issuer = 'https://entries.staging.example.test';
  const service = 'envoy-internal.platform-gateway.svc.cluster.local';
  const send = createOryIssuerFetch({ issuer, connectHost: service });
  const init = { method: 'POST', body: 'grant_type=client_credentials', headers: { host: 'other.staging.example.test' } };
  await expect(send('https://other.staging.example.test/oauth2/token', init)).rejects.toThrow('ORY_ISSUER_FETCH_ORIGIN_DENIED');
  expect(network.agent).not.toHaveBeenCalled();
  expect(network.fetch).not.toHaveBeenCalled();

  network.fetch.mockImplementation(async () => Response.json({ ok: true }));
  const endpoint = `${issuer}/oauth2/token`;
  const responses = await Promise.all([send(endpoint, init), send(endpoint, init)]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  expect(network.agent).toHaveBeenCalledTimes(1);

  const hints = {};
  const callback = vi.fn();
  network.agent.mock.lastCall?.[0].connect.lookup('entries.staging.example.test', hints, callback);
  expect(network.lookup).toHaveBeenCalledWith(service, hints, callback);
  expect(network.fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'POST', redirect: 'error' }));
  expect(network.fetch.mock.lastCall?.[1].headers).not.toContainEqual(['host', 'other.staging.example.test']);
  expect(network.fetch).toHaveBeenCalledTimes(2);
});
