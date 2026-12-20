import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import { connect as connectTcp, isIP, type Socket } from 'node:net';
import type { BrowserEgressProvider } from '@archimancy/browser';
import { type PublicAddressLookup, resolvePublicAddresses } from '@archimancy/runtime/network-address';
import { trackGatewayServer } from './server-lifetime.js';

const maximumFixtureRequestBytes = 65_536;
const forwardedHeaders = ['cookie', 'content-type', 'if-modified-since', 'if-none-match', 'user-agent'] as const;

export interface LocalBrowserFixtureOrigin {
  /** The public URL spelling used in fixture documents. */
  readonly origin: string;
  /** A port owned by the current development fixture. */
  readonly loopbackPort: number;
}

/** Request-aware HTTP proxy for explicitly mapped loopback fixtures. */
export function createLocalBrowserFixtureEgress(origins: readonly LocalBrowserFixtureOrigin[]): BrowserEgressProvider {
  const endpoints = new Map<string, number>();
  for (const { origin, loopbackPort } of origins) {
    const url = new URL(origin);
    if (url.protocol !== 'http:' || url.origin !== origin || !url.hostname.endsWith('.test')) {
      throw new TypeError('Local browser egress accepts only explicit HTTP .test fixture origins.');
    }
    if (!Number.isSafeInteger(loopbackPort) || loopbackPort < 1 || loopbackPort > 65_535 || endpoints.has(origin)) {
      throw new TypeError('Local browser egress needs one loopback port per fixture origin.');
    }
    endpoints.set(origin, loopbackPort);
  }
  if (!endpoints.size) throw new TypeError('Local browser egress needs a fixture origin.');
  return {
    scope: 'development',
    checksEachRequest: true,
    async open({ grant }) {
      const destinations = new Set(grant.destinations.map(({ hostname, port }) => `${hostname}:${port}`));
      let active = true;
      const deny = (response: ServerResponse) => response.writeHead(403, { connection: 'close' }).end();
      const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (incoming, response) => {
        void (async () => {
          const { method, url: target } = incoming;
          if (!active || Date.now() >= grant.expiresAt || (method !== 'GET' && method !== 'HEAD' && method !== 'POST') || !target) return deny(response);
          const url = new URL(target);
          const port = endpoints.get(url.origin);
          if (!port || url.username || url.password || !destinations.has(`${url.hostname}:${url.port || '80'}`)) return deny(response);
          const body = method === 'POST' ? await readFixtureBody(incoming) : undefined;
          if (!await grant.authorize({ url: url.href, method })) return deny(response);
          if (!active || Date.now() >= grant.expiresAt || response.destroyed) return deny(response);
          return relayRequest(port, url, incoming, response, body);
        })().catch(() => { if (!response.headersSent) deny(response); else response.destroy(); });
      });
      const lifetime = trackGatewayServer(server);
      const refuseTunnel = (_request: IncomingMessage, socket: NodeJS.WritableStream) => {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      };
      server.on('connect', refuseTunnel);
      server.on('upgrade', refuseTunnel);
      server.maxConnections = 32;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Local browser proxy did not bind a TCP port.');
      server.unref();
      return {
        proxy: `http://127.0.0.1:${address.port}`,
        processPolicy: { kind: 'unenforced', reason: 'development' },
        close: async () => {
          if (!active) return;
          active = false;
          await lifetime.close();
        },
      };
    },
  };
}

async function readFixtureBody(incoming: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of incoming) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maximumFixtureRequestBytes) throw new Error('Fixture request exceeded its byte limit.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, bytes);
}

function relayRequest(port: number, url: URL, incoming: IncomingMessage, response: ServerResponse, body: Buffer | undefined): void {
  const headers: Record<string, string> = { host: url.host };
  for (const name of forwardedHeaders) {
    const header = incoming.headers[name];
    if (typeof header === 'string') headers[name] = header;
  }
  if (body) headers['content-length'] = String(body.length);
  const upstream = request({
    host: '127.0.0.1', port, method: incoming.method, path: `${url.pathname}${url.search}`,
    headers, timeout: 10_000, agent: false,
  });
  upstream.on('response', reply => {
    const headers = { ...reply.headers };
    for (const name of ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'transfer-encoding', 'upgrade']) delete headers[name];
    response.writeHead(reply.statusCode ?? 502, headers);
    let bytes = 0;
    reply.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 4_194_304) reply.destroy(new Error('Fixture response exceeded its byte limit.'));
    });
    reply.on('error', () => response.destroy());
    reply.pipe(response);
  });
  upstream.on('error', () => { if (!response.headersSent) response.writeHead(502).end(); else response.destroy(); });
  upstream.on('timeout', () => upstream.destroy());
  response.once('close', () => upstream.destroy());
  upstream.end(body);
}

export interface LocalBrowserPublicEgressOptions {
  /** Ports a grant may name. Default: HTTPS only. */
  readonly ports?: readonly number[];
  /** Resolves a granted hostname; every answer must be public. Default: the system resolver. */
  readonly resolve?: PublicAddressLookup;
  /** Opens the upstream TCP connection to the checked address. */
  readonly connect?: (address: string, port: number) => Socket;
  readonly idleTimeoutMs?: number;
}

const grantHostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/u;

/**
 * Development egress for public HTTPS: a loopback CONNECT gateway that tunnels only to
 * the grant's exact hostname and port, after the complete DNS answer is checked to be
 * public, and pins the tunnel to a checked address. TLS hides paths, so per-request
 * decisions stay with the caller's protocol interception; this gateway does not claim
 * `checksEachRequest`. Plain HTTP, upgrades, literal addresses and undeclared ports are refused.
 */
export function createLocalBrowserPublicEgress(options: LocalBrowserPublicEgressOptions = {}): BrowserEgressProvider {
  const ports = new Set(options.ports ?? [443]);
  for (const port of ports) {
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new TypeError('Local public browser egress needs valid ports.');
  }
  const open = options.connect ?? ((address: string, port: number) => connectTcp({ host: address, port }));
  const idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
  return {
    scope: 'development',
    async open({ grant }) {
      const destinations = new Set(grant.destinations.map(({ hostname, port }) => `${hostname}:${port}`));
      const tunnels = new Set<Socket>();
      let active = true;
      const refuse = (socket: Socket, status = '403 Forbidden') => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
      const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (_incoming, response) => {
        response.writeHead(403, { connection: 'close' }).end();
      });
      const lifetime = trackGatewayServer(server);
      server.on('upgrade', (_request: IncomingMessage, socket: Socket) => refuse(socket));
      server.on('connect', (request: IncomingMessage, client: Socket, head: Buffer) => {
        void (async () => {
          const target = connectAuthority(request.url);
          if (!active || Date.now() >= grant.expiresAt || !target || !ports.has(target.port)
            || !destinations.has(`${target.hostname}:${target.port}`)) return refuse(client);
          const [address] = await resolvePublicAddresses(target.hostname, options.resolve);
          if (!active || Date.now() >= grant.expiresAt || client.destroyed || !address) return refuse(client);
          const upstream = open(address.address, target.port);
          tunnels.add(upstream);
          tunnels.add(client);
          const finish = () => {
            tunnels.delete(upstream);
            tunnels.delete(client);
            upstream.destroy();
            client.destroy();
          };
          for (const socket of [upstream, client]) {
            socket.setTimeout(idleTimeoutMs, finish);
            socket.once('error', finish);
            socket.once('close', finish);
          }
          upstream.once('connect', () => {
            if (!active) return finish();
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) upstream.write(head);
            upstream.pipe(client);
            client.pipe(upstream);
          });
        })().catch(() => { if (!client.destroyed) refuse(client, '502 Bad Gateway'); });
      });
      server.maxConnections = 32;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Local browser proxy did not bind a TCP port.');
      server.unref();
      return {
        proxy: `http://127.0.0.1:${address.port}`,
        processPolicy: { kind: 'unenforced', reason: 'development' },
        close: async () => {
          if (!active) return;
          active = false;
          for (const socket of tunnels) socket.destroy();
          tunnels.clear();
          await lifetime.close();
        },
      };
    },
  };
}

function connectAuthority(value: string | undefined): { readonly hostname: string; readonly port: number } | undefined {
  const match = value === undefined ? null : /^([^:\s/@[\]]+):([0-9]{1,5})$/u.exec(value);
  if (!match?.[1] || !match[2]) return undefined;
  const hostname = match[1].toLowerCase();
  const port = Number(match[2]);
  if (isIP(hostname) !== 0 || !grantHostname.test(hostname) || port < 1 || port > 65_535) return undefined;
  return { hostname, port };
}
