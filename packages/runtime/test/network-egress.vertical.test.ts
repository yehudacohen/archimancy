import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  createNetworkEgressFetch,
  generateNetworkEgressFirewallRules,
  NetworkEgressDeniedError,
} from '../src/network-egress.js';

let approvedServer: Server;
let approvedPort = 0;
let unapprovedServer: Server;
let unapprovedPort = 0;

beforeAll(async () => {
  approvedServer = createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, host: req.headers.host }));
      return;
    }
    if (req.url === '/redirect-approved') {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (req.url === '/redirect-unapproved') {
      res.writeHead(302, { location: `http://unapproved.internal.test:${unapprovedPort}/secret` });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  unapprovedServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('should-never-be-reached');
  });
  await new Promise<void>(resolve => approvedServer.listen(0, '127.0.0.1', resolve));
  await new Promise<void>(resolve => unapprovedServer.listen(0, '127.0.0.1', resolve));
  const approvedAddress = approvedServer.address();
  const unapprovedAddress = unapprovedServer.address();
  approvedPort = typeof approvedAddress === 'object' && approvedAddress ? approvedAddress.port : 0;
  unapprovedPort = typeof unapprovedAddress === 'object' && unapprovedAddress ? unapprovedAddress.port : 0;
});

afterAll(async () => {
  await new Promise(resolve => approvedServer.close(resolve));
  await new Promise(resolve => unapprovedServer.close(resolve));
});

describe('Network egress firewall rules and DNS-pinned per-hop fetch (G16)', () => {
  test('allows approved host and port, refuses unapproved host/port at both firewall and fetch layers', async () => {
    const rules = [{
      host: 'approved.internal.test',
      port: approvedPort,
      protocols: ['http'] as const,
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 as const }],
    }];

    const firewall = generateNetworkEgressFirewallRules(rules);
    expect(firewall.defaultPolicy).toBe('deny');
    expect(firewall.allows({ host: 'approved.internal.test', port: approvedPort, protocol: 'http', address: '127.0.0.1' })).toBe(true);
    expect(firewall.allows({ host: 'unapproved.internal.test', port: unapprovedPort, protocol: 'http', address: '127.0.0.1' })).toBe(false);
    expect(firewall.allows({ host: 'approved.internal.test', port: unapprovedPort, protocol: 'http', address: '127.0.0.1' })).toBe(false);
    expect(firewall.nftables).toEqual([`ip daddr 127.0.0.1 tcp dport ${approvedPort} accept`]);

    const egressFetch = createNetworkEgressFetch({
      allowedHosts: rules,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });

    const ok = await egressFetch(`http://approved.internal.test:${approvedPort}/ok`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, host: `approved.internal.test:${approvedPort}` });

    // Unapproved host is refused before any socket opens.
    await expect(egressFetch(`http://unapproved.internal.test:${unapprovedPort}/secret`)).rejects.toMatchObject({
      name: NetworkEgressDeniedError.name,
      code: 'NETWORK_EGRESS_HOST_DENIED',
    });

    // Wrong port on an approved host is refused.
    await expect(egressFetch(`http://approved.internal.test:${unapprovedPort}/ok`)).rejects.toMatchObject({
      code: 'NETWORK_EGRESS_HOST_DENIED',
    });
  });

  test('follows redirect to an approved destination and refuses redirect to an unapproved host', async () => {
    const rules = [{
      host: 'approved.internal.test',
      port: approvedPort,
      protocols: ['http'] as const,
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 as const }],
    }];
    const egressFetch = createNetworkEgressFetch({
      allowedHosts: rules,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });

    const ok = await egressFetch(`http://approved.internal.test:${approvedPort}/redirect-approved`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });

    await expect(egressFetch(`http://approved.internal.test:${approvedPort}/redirect-unapproved`)).rejects.toMatchObject({
      code: 'NETWORK_EGRESS_HOST_DENIED',
    });
  });

  test('refuses DNS rebinding after approval and enforces public-address-only mode', async () => {
    const rules = [{
      host: 'approved.internal.test',
      port: approvedPort,
      protocols: ['http'] as const,
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 as const }],
    }];
    let resolvedAddress = '127.0.0.1';
    const egressFetch = createNetworkEgressFetch({
      allowedHosts: rules,
      lookup: async () => [{ address: resolvedAddress, family: 4 }],
    });

    const first = await egressFetch(`http://approved.internal.test:${approvedPort}/ok`);
    expect(first.status).toBe(200);

    // DNS changes to a different IP after approval: must be refused at both firewall plan and fetch.
    resolvedAddress = '10.0.0.99';
    const firewall = generateNetworkEgressFirewallRules(rules);
    expect(firewall.allows({ host: 'approved.internal.test', port: approvedPort, protocol: 'http', address: resolvedAddress })).toBe(false);
    await expect(egressFetch(`http://approved.internal.test:${approvedPort}/ok`)).rejects.toMatchObject({
      code: 'NETWORK_EGRESS_DNS_REBIND_DENIED',
    });

    // Public-address-only mode refuses loopback/private answers even without pinnedAddresses.
    const publicOnlyFetch = createNetworkEgressFetch({
      allowedHosts: [{ host: 'public.example.test', port: approvedPort, protocols: ['http'] }],
      requirePublicAddresses: true,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    await expect(publicOnlyFetch(`http://public.example.test:${approvedPort}/ok`)).rejects.toMatchObject({
      code: 'NETWORK_EGRESS_ADDRESS_DENIED',
    });
  });
});
