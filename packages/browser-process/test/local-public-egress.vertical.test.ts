import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalBrowserPublicEgress } from '../src/local-egress.js';

// typecast: the egress grant reads only the actor's id, key and epoch.
const actor = { id: 'render.v1', key: 'one', epoch: 1 } as never;
const grant = (destinations: { hostname: string; port: number }[], expiresAt = Date.now() + 60_000) => ({
  policy: 'test-policy', expiresAt, destinations, authorize: () => true,
});

let upstream: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (upstream ? upstream.close(() => resolve()) : resolve()));
  upstream = undefined;
});

/** A loopback echo server standing in for the admitted public address. */
async function echoServer(): Promise<number> {
  upstream = createServer((socket) => socket.pipe(socket));
  await new Promise<void>((resolve) => upstream?.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  return typeof address === 'object' && address ? address.port : 0;
}

/** Sends one proxy request and returns the status line plus the first tunnelled echo, if any. */
async function viaProxy(proxy: string, head: string, payload?: string): Promise<{ status: string; echoed?: string }> {
  const { port } = new URL(proxy);
  const socket: Socket = connect({ host: '127.0.0.1', port: Number(port) });
  return new Promise((resolve, reject) => {
    let buffer = '';
    let status: string | undefined;
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (status === undefined && buffer.includes('\r\n\r\n')) {
        status = buffer.slice(0, buffer.indexOf('\r\n'));
        buffer = buffer.slice(buffer.indexOf('\r\n\r\n') + 4);
        if (!status.includes(' 200 ') || payload === undefined) {
          socket.destroy();
          return resolve({ status });
        }
        socket.write(payload);
      }
      if (status !== undefined && payload !== undefined && buffer.length >= payload.length) {
        socket.destroy();
        resolve({ status, echoed: buffer });
      }
    });
    socket.on('close', () => resolve({ status: status ?? 'closed' }));
    socket.write(head);
  });
}

describe('local public browser egress (exact host and port grants)', () => {
  it('tunnels only to the granted host and port after a public DNS answer', async () => {
    const echo = await echoServer();
    const opened: string[] = [];
    const provider = createLocalBrowserPublicEgress({
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      connect: (address, port) => {
        opened.push(`${address}:${port}`);
        return connect({ host: '127.0.0.1', port: echo });
      },
    });
    expect(provider.scope).toBe('development');
    const lease = await provider.open({ actor, grant: grant([{ hostname: 'pages.example.com', port: 443 }]) });
    try {
      expect(lease.processPolicy).toEqual({ kind: 'unenforced', reason: 'development' });
      const allowed = await viaProxy(proxyOf(lease), 'CONNECT pages.example.com:443 HTTP/1.1\r\nHost: pages.example.com:443\r\n\r\n', 'ping');
      expect(allowed).toEqual({ status: 'HTTP/1.1 200 Connection Established', echoed: 'ping' });
      expect(opened).toEqual(['93.184.216.34:443']);

      for (const head of [
        'CONNECT other.example.com:443 HTTP/1.1\r\n\r\n',
        'CONNECT pages.example.com:8443 HTTP/1.1\r\n\r\n',
        'CONNECT 93.184.216.34:443 HTTP/1.1\r\n\r\n',
        'GET http://pages.example.com/ HTTP/1.1\r\nHost: pages.example.com\r\n\r\n',
      ]) {
        expect((await viaProxy(proxyOf(lease), head)).status).toMatch(/^HTTP\/1\.1 403 /u);
      }
      expect(opened).toHaveLength(1);
    } finally {
      await lease.close();
    }
  });

  it('refuses a destination whose DNS answer includes a non-public address', async () => {
    let connected = false;
    const provider = createLocalBrowserPublicEgress({
      resolve: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }],
      connect: () => { connected = true; throw new Error('must not connect'); },
    });
    const lease = await provider.open({ actor, grant: grant([{ hostname: 'pages.example.com', port: 443 }]) });
    try {
      const refused = await viaProxy(proxyOf(lease), 'CONNECT pages.example.com:443 HTTP/1.1\r\n\r\n');
      expect(refused.status).toMatch(/^HTTP\/1\.1 502 /u);
      expect(connected).toBe(false);
    } finally {
      await lease.close();
    }
  });

  it('refuses after the grant expires and stops listening when closed', async () => {
    const provider = createLocalBrowserPublicEgress({ resolve: async () => [{ address: '93.184.216.34', family: 4 }] });
    const lease = await provider.open({ actor, grant: grant([{ hostname: 'pages.example.com', port: 443 }], Date.now() - 1) });
    expect((await viaProxy(proxyOf(lease), 'CONNECT pages.example.com:443 HTTP/1.1\r\n\r\n')).status).toMatch(/^HTTP\/1\.1 403 /u);
    await lease.close();
    await expect(viaProxy(proxyOf(lease), 'CONNECT pages.example.com:443 HTTP/1.1\r\n\r\n')).rejects.toThrow();
  });
});

function proxyOf(lease: { readonly proxy?: string }): string {
  if (!lease.proxy) throw new Error('Local lease has no proxy');
  return lease.proxy;
}
