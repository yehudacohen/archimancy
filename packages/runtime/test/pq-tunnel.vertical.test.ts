import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { describe, expect, it } from 'vitest';
import { PublicAddressError } from '../src/network-address.js';
import {
  assertHybridPqTlsRuntime,
  classifyTunnelDisconnect,
  computeFullJitterBackoffMs,
  connectHybridPqTls,
  createHybridPqTlsServer,
  createTunnelFrameDecoder,
  dialPinnedPublicSocket,
  encodeTunnelFrame,
  HYBRID_PQ_TLS_CURVE,
  PqTlsRuntimeUnavailableError,
  startTunnelKeepalive,
  TUNNEL_FRAME_TYPE,
} from '../src/pq-tunnel.js';

async function generateRsaCert(dnsName: string) {
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-pq-tunnel-cert-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-nodes',
      '-subj',
      `/CN=${dnsName}`,
      '-addext',
      `subjectAltName=DNS:${dnsName}`,
    ],
    { stdio: 'ignore' },
  );
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  return {
    key,
    cert,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

describe('@archimancy/runtime/pq-tunnel', () => {
  it('enforces Bun >= 1.4.5 and Node >= 22.20 / OpenSSL >= 3.5 for hybrid PQ TLS', () => {
    expect(() => assertHybridPqTlsRuntime({ bun: '1.4.5' })).not.toThrow();
    expect(() => assertHybridPqTlsRuntime({ bun: '1.3.10' })).toThrow(
      PqTlsRuntimeUnavailableError,
    );
    expect(() =>
      assertHybridPqTlsRuntime({ node: '22.22.1', openssl: '3.5.0' }),
    ).not.toThrow();
    expect(() =>
      assertHybridPqTlsRuntime({ node: '20.19.0', openssl: '3.0.15' }),
    ).toThrow(PqTlsRuntimeUnavailableError);
  });

  it('negotiates X25519MLKEM768 between hybrid PQ TLS server and client and refuses classical X25519-only clients', async () => {
    const cert = await generateRsaCert('tunnel.archimancy.test');
    const server = createHybridPqTlsServer(
      { key: cert.key, cert: cert.cert },
      (socket) => {
        socket.end('pq-ok');
      },
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind PQ TLS test server');
    }

    try {
      // Hybrid client succeeds cleanly over TLSv1.3 / X25519MLKEM768.
      const received = await new Promise<string>((resolve, reject) => {
        const client = connectHybridPqTls({
          host: '127.0.0.1',
          port: addr.port,
          servername: 'tunnel.archimancy.test',
          ca: cert.cert,
        });
        let data = '';
        client.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        client.once('end', () => resolve(data));
        client.once('error', reject);
      });
      expect(received).toBe('pq-ok');

      // Classical X25519-only client MUST be refused at TLS handshake!
      await expect(
        new Promise<void>((resolve, reject) => {
          const classical = tlsConnect({
            host: '127.0.0.1',
            port: addr.port,
            servername: 'tunnel.archimancy.test',
            ca: cert.cert,
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
            ecdhCurve: 'X25519',
          });
          classical.once('secureConnect', () => {
            classical.destroy();
            resolve();
          });
          classical.once('error', reject);
        }),
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await cert.cleanup();
    }
  });

  it('frames binary tunnel chunks, detects dead-peer keepalive timeouts, and computes bounded full-jitter backoff', async () => {
    const frames: { type: number; text: string }[] = [];
    const decode = createTunnelFrameDecoder((frame) => {
      frames.push({ type: frame.type, text: frame.payload.toString('utf8') });
    });
    const combined = Buffer.concat([
      encodeTunnelFrame(TUNNEL_FRAME_TYPE.CONTROL, Buffer.from('hello')),
      encodeTunnelFrame(TUNNEL_FRAME_TYPE.DATA, Buffer.from('opaque-bytes')),
      encodeTunnelFrame(TUNNEL_FRAME_TYPE.PING, Buffer.from('1')),
    ]);
    // Feed in fragmented 3-byte slices to verify reassembly.
    for (let i = 0; i < combined.length; i += 3) {
      decode(combined.subarray(i, i + 3));
    }
    expect(frames).toEqual([
      { type: TUNNEL_FRAME_TYPE.CONTROL, text: 'hello' },
      { type: TUNNEL_FRAME_TYPE.DATA, text: 'opaque-bytes' },
      { type: TUNNEL_FRAME_TYPE.PING, text: '1' },
    ]);

    let nowMs = 1_000;
    let timedOut = false;
    const keepalive = startTunnelKeepalive({
      heartbeatIntervalMs: 15,
      heartbeatTimeoutMs: 40,
      nowMs: () => nowMs,
      sendPing: () => {
        nowMs += 20;
      },
      onTimeout: () => {
        timedOut = true;
      },
    });
    await new Promise((r) => setTimeout(r, 90));
    keepalive.stop();
    expect(timedOut).toBe(true);
    expect(keepalive.pingsSent()).toBeGreaterThanOrEqual(1);

    const delay = computeFullJitterBackoffMs(
      3,
      { baseDelayMs: 1_000, maxDelayMs: 60_000, healthyResetWindowMs: 30_000 },
      () => 0.5,
    );
    expect(delay).toBe(4_000);
    expect(classifyTunnelDisconnect({ outcome: 'revoked' }).kind).toBe(
      'terminal',
    );
    expect(
      classifyTunnelDisconnect({
        outcome: 'broker_error',
        errorCode: 'ECONNRESET',
      }).kind,
    ).toBe('transient');
    expect(HYBRID_PQ_TLS_CURVE).toBe('X25519MLKEM768');
  });

  it('refuses private/loopback and DNS-rebinding addresses in dialPinnedPublicSocket', async () => {
    await expect(
      dialPinnedPublicSocket({
        host: 'internal.test',
        port: 443,
        requirePublicAddresses: true,
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toThrow(PublicAddressError);

    // Anti-DNS-rebinding: first lookup returns public IP, connect-time lookup rebinds to private IP!
    await expect(
      dialPinnedPublicSocket({
        host: 'rebind.test',
        port: 443,
        requirePublicAddresses: true,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        connectLookup: async () => [{ address: '10.0.0.5', family: 4 }],
      }),
    ).rejects.toThrow(PublicAddressError);

    // Explicitly opting out of public-only mode allows local loopback tests cleanly.
    const echo = createNetServer((sock) => sock.end());
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    const addr = echo.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    try {
      const dialed = await dialPinnedPublicSocket({
        host: '127.0.0.1',
        port: addr.port,
        requirePublicAddresses: false,
      });
      expect(dialed.pinnedAddress).toBe('127.0.0.1');
      dialed.socket.destroy();
    } finally {
      await new Promise<void>((resolve) => echo.close(() => resolve()));
    }
  });
});
