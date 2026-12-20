// HttpExposure.lan() on a satellite (3.5, 3.7 T15/T16): loopback by default, a LAN listener only when
// declared, opted in and certified through the C2 contract, and every listener answers only its own names.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect, createServer } from 'node:net';
import { HttpExposure } from '@archimancy/archimancy';
import { afterEach, describe, expect, test } from 'vitest';
import type { SatelliteInstallAdmission } from '../src/install-request.js';
import { createSatelliteLanCertificateRequest, obtainSatelliteLanCertificate, SatelliteLanCertificateRefused } from '../src/lan-certificate.js';
import { type SatelliteHttpServer, serveSatelliteHttp } from '../src/lan-exposure.js';
import { createTestSatelliteLanIssuer } from '../src/testing.js';

const servers: SatelliteHttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()));
});

const app = async (request: Request) => Response.json({ method: request.method, path: new URL(request.url).pathname });

const admission = (install: string, lane: 'active' | 'quarantine' = 'active'): SatelliteInstallAdmission => ({
  ok: true,
  install,
  satellite: 'counter',
  lane,
  trustedContext: { satellite: 'counter', install },
  claims: { release: 'r1', labels: {}, timeZone: 'UTC', operator: { id: 'o-1', kind: 'user', role: 'admin' }, grant: { emit: [], pull: [], call: [] } },
  principal: { id: `satellite-install:${install}`, kind: 'service', roles: ['satellite:counter@r1'], authenticationMethod: 'archimancy-satellite-install/v1' },
});

async function serve(options: Parameters<typeof serveSatelliteHttp>[0]) {
  const server = await serveSatelliteHttp(options);
  servers.push(server);
  return server;
}

async function certified(install = 'install-1') {
  const issuer = await createTestSatelliteLanIssuer();
  const name = issuer.nameFor(admission(install));
  const request = await createSatelliteLanCertificateRequest(name);
  const certificate = await obtainSatelliteLanCertificate({ request, ask: csr => issuer.request(admission(install), { csr }) });
  if (!certificate) throw new Error('The test issuer answers at once.');
  return { issuer, name, certificate };
}

/** An HTTPS request to the LAN listener as a browser on the LAN would make it: SNI and Host are the install's name. */
function lanFetch(input: { port: number; ca: string; servername: string; host?: string; method?: string; origin?: string }) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpsRequest({
      host: '127.0.0.1', port: input.port, method: input.method ?? 'GET', path: '/items', ca: input.ca, servername: input.servername,
      headers: { host: input.host ?? input.servername, ...(input.origin ? { origin: input.origin } : {}) },
    }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

/** A plain HTTP request to loopback with the headers a browser page would send (fetch can't set `Host`). */
function loopbackFetch(input: { port: number; host: string; method?: string; origin?: string }) {
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1', port: input.port, method: input.method ?? 'GET', path: '/items',
      headers: { host: input.host, ...(input.origin ? { origin: input.origin } : {}) },
    }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    request.on('error', reject);
    request.end();
  });
}

const refusesConnections = (port: number) => new Promise<boolean>(resolve => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(false); });
  socket.once('error', () => resolve(true));
});

describe('HttpExposure.lan() on a satellite', () => {
  test('without an exposure the satellite serves loopback only, and only to loopback names', async () => {
    const server = await serve({ fetch: app });
    expect(server.lan).toEqual({ state: 'not-exposed' });
    expect(await (await fetch(`${server.loopback.url}/items`)).json()).toEqual({ method: 'GET', path: '/items' });
    // DNS rebinding: a page on another name that resolves to 127.0.0.1 still sends its own Host.
    const port = server.loopback.port;
    expect(await loopbackFetch({ port, host: `attacker.example:${port}` })).toBe(421);
    expect(await loopbackFetch({ port, host: `localhost:${port}` })).toBe(200);
    expect(await loopbackFetch({ port, host: `[::1]:${port}` })).toBe(200);
    // A page on another site can't make the satellite change state.
    expect(await loopbackFetch({ port, host: `localhost:${port}`, method: 'POST', origin: 'https://attacker.example' })).toBe(403);
    expect(await loopbackFetch({ port, host: `localhost:${port}`, method: 'POST', origin: `http://localhost:${port}` })).toBe(200);
    // Another local page (another port, or another loopback name) is another origin.
    expect(await loopbackFetch({ port, host: `localhost:${port}`, method: 'POST', origin: `http://localhost:${port + 1}` })).toBe(403);
    expect(await loopbackFetch({ port, host: `localhost:${port}`, method: 'POST', origin: `http://127.0.0.1:${port}` })).toBe(403);
  });

  test('a declared LAN exposure opens nothing until the install is opted in and certified', async () => {
    const port = await freePort();
    const exposure = HttpExposure.lan({ port });
    const declared = await serve({ fetch: app, exposure });
    expect(declared.lan).toEqual({ state: 'awaiting-opt-in' });
    expect(await refusesConnections(port)).toBe(true);
    await declared.close();
    const optedIn = await serve({ fetch: app, exposure, lanOptIn: true });
    expect(optedIn.lan).toEqual({ state: 'awaiting-certificate' });
    expect(await refusesConnections(port)).toBe(true);
    expect((await fetch(`${optedIn.loopback.url}/items`)).status).toBe(200);
  });

  test('an opted-in install serves HTTPS on the LAN with its certificate, to its own name only', async () => {
    const { issuer, name, certificate } = await certified();
    expect(name).toMatch(/^[0-9a-f]{16}\.satellites\.test$/u);
    const server = await serve({ fetch: app, exposure: HttpExposure.lan({ port: await freePort() }), lanOptIn: true, names: [name], certificate, lanHost: '127.0.0.1' });
    if (server.lan.state !== 'serving') throw new Error(`LAN listener ${server.lan.state}`);
    const port = server.lan.port;
    expect(await lanFetch({ port, ca: issuer.caPem, servername: name })).toEqual({ status: 200, body: '{"method":"GET","path":"/items"}' });
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, host: 'attacker.example' })).status).toBe(421);
    // The LAN listener isn't a loopback name server: `localhost` is refused there too.
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, host: 'localhost' })).status).toBe(421);
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, method: 'POST', origin: 'https://attacker.example' })).status).toBe(403);
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, host: `${name}:${port}`, method: 'POST', origin: `https://${name}:${port}` })).status).toBe(200);
    // The same name on another scheme or port is another origin.
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, host: `${name}:${port}`, method: 'POST', origin: `http://${name}:${port}` })).status).toBe(403);
    expect((await lanFetch({ port, ca: issuer.caPem, servername: name, host: `${name}:${port}`, method: 'POST', origin: `https://${name}:${port + 1}` })).status).toBe(403);
    // Loopback still answers the install's name as well as localhost.
    expect(await loopbackFetch({ port: server.loopback.port, host: name })).toBe(200);
  });

  test('a certificate that does not cover the install\'s names is refused at start', async () => {
    const { certificate } = await certified();
    await expect(serve({ fetch: app, exposure: HttpExposure.lan({ port: await freePort() }), lanOptIn: true, names: ['other.satellites.test'], certificate, lanHost: '127.0.0.1' }))
      .rejects.toMatchObject({ code: 'SATELLITE_LAN_CERTIFICATE_NAME_MISMATCH' });
    await expect(serve({ fetch: app, exposure: HttpExposure.lan({ port: await freePort() }), lanOptIn: true, certificate, lanHost: '127.0.0.1' }))
      .rejects.toMatchObject({ code: 'SATELLITE_LAN_NAMES_REQUIRED' });
  });

  test('the issuer certifies only the install\'s own name, and only for an active install', async () => {
    const issuer = await createTestSatelliteLanIssuer();
    const mine = issuer.nameFor(admission('install-1'));
    expect(issuer.nameFor(admission('install-2'))).not.toBe(mine);
    const another = await createSatelliteLanCertificateRequest(issuer.nameFor(admission('install-2')));
    expect(await issuer.request(admission('install-1'), { csr: another.csr })).toEqual({ status: 'refused', reason: 'name_not_allowed' });
    const own = await createSatelliteLanCertificateRequest(mine);
    expect(await issuer.request(admission('install-1', 'quarantine'), { csr: own.csr })).toEqual({ status: 'refused', reason: 'install_not_active' });
    expect(await issuer.request(admission('install-1'), { csr: 'not a csr' })).toEqual({ status: 'refused', reason: 'csr_invalid' });
    await expect(obtainSatelliteLanCertificate({ request: another, ask: csr => issuer.request(admission('install-1'), { csr }) }))
      .rejects.toBeInstanceOf(SatelliteLanCertificateRefused);
  });

  test('a pending DNS-01 answer is asked again with the same CSR', async () => {
    const { issuer } = await certified();
    const name = issuer.nameFor(admission('install-1'));
    const request = await createSatelliteLanCertificateRequest(name);
    const asked: string[] = [];
    const waits: number[] = [];
    const certificate = await obtainSatelliteLanCertificate({
      request,
      sleep: async seconds => { waits.push(seconds); },
      ask: async csr => {
        asked.push(csr);
        return asked.length < 3 ? { status: 'pending', retryAfterSeconds: 5 } : issuer.request(admission('install-1'), { csr });
      },
    });
    expect(certificate?.key).toBe(request.key);
    expect(new Set(asked)).toEqual(new Set([request.csr]));
    expect(waits).toEqual([5, 5]);
    expect(await obtainSatelliteLanCertificate({ request, maxAttempts: 2, sleep: async () => {}, ask: async () => ({ status: 'pending', retryAfterSeconds: 1 }) })).toBeUndefined();
  });

  test('the test CA is name-constrained: a leaf it signs outside its domain fails TLS verification', async () => {
    const issuer = await createTestSatelliteLanIssuer();
    const outside = 'bank.example';
    const certificate = await issuer.signUnchecked(outside);
    const server = await serve({ fetch: app, exposure: HttpExposure.lan({ port: await freePort() }), lanOptIn: true, names: [outside], certificate, lanHost: '127.0.0.1' });
    if (server.lan.state !== 'serving') throw new Error(`LAN listener ${server.lan.state}`);
    await expect(lanFetch({ port: server.lan.port, ca: issuer.caPem, servername: outside })).rejects.toThrow(/name constraint|permitted subtree/iu);
    // Control: the same CA's in-domain leaf verifies.
    const inside = await issuer.signUnchecked('host.satellites.test');
    const control = await serve({ fetch: app, exposure: HttpExposure.lan({ port: await freePort() }), lanOptIn: true, names: ['host.satellites.test'], certificate: inside, lanHost: '127.0.0.1' });
    if (control.lan.state !== 'serving') throw new Error(`LAN listener ${control.lan.state}`);
    expect((await lanFetch({ port: control.lan.port, ca: issuer.caPem, servername: 'host.satellites.test' })).status).toBe(200);
  });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('No TCP address.');
  return address.port;
}
