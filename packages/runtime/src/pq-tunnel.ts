import { lookup as dnsLookup } from 'node:dns/promises';
import { createConnection as createTcpConnection, isIP, type Socket } from 'node:net';
import {
  connect as tlsConnect,
  createServer as createTlsServer,
  type ConnectionOptions,
  type Server as TlsServer,
  type TLSSocket,
  type TlsOptions,
} from 'node:tls';
import {
  isPublicAddress,
  PublicAddressError,
  type PublicAddressLookup,
  resolvePublicAddresses,
} from './network-address.js';

/**
 * Neutral Hybrid Post-Quantum TLS 1.3 (`X25519MLKEM768`, RFC 10024) tunnel,
 * binary framing, bidirectional keepalive, full-jitter reconnect backoff, and
 * connect-time pinned public-IP socket egress dialer.
 */

export const HYBRID_PQ_TLS_CURVE = 'X25519MLKEM768' as const;

export const HYBRID_PQ_TLS_FALLBACK_CURVES =
  'X25519MLKEM768:X25519:prime256v1' as const;

/** IANA TLS Supported Group code points (RFC 10024). */
export const HYBRID_PQ_TLS_NAMED_GROUP_IDS = Object.freeze({
  X25519MLKEM768: 0x11ec,
  SecP256r1MLKEM768: 0x11eb,
  SecP384r1MLKEM1024: 0x11ed,
});

export type HybridPqNamedGroupName = keyof typeof HYBRID_PQ_TLS_NAMED_GROUP_IDS;

const NAMED_GROUP_BY_ID: ReadonlyMap<number, HybridPqNamedGroupName> = new Map([
  [0x11ec, 'X25519MLKEM768'],
  [0x11eb, 'SecP256r1MLKEM768'],
  [0x11ed, 'SecP384r1MLKEM1024'],
]);

export interface PqTlsRuntimeVersionSnapshot {
  readonly node?: string;
  readonly bun?: string;
  readonly openssl?: string;
}

export class PqTlsRuntimeUnavailableError extends Error {
  readonly code = 'CRYPTO_TLS_PQ_UNAVAILABLE' as const;
  readonly details: Readonly<Record<string, string>>;

  constructor(message: string, details: Readonly<Record<string, string>>) {
    super(message);
    this.name = 'PqTlsRuntimeUnavailableError';
    this.details = Object.freeze({ ...details });
  }
}

function parseSemverTuple(
  version: string | undefined,
): readonly [number, number, number] {
  if (!version) return [0, 0, 0];
  const cleaned = version.replace(/^v/u, '');
  const match = /^([0-9]+)\.([0-9]+)(?:\.([0-9]+))?/u.exec(cleaned);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/**
 * Enforces hybrid post-quantum TLS 1.3 (`X25519MLKEM768`, RFC 10024) runtime
 * eligibility:
 * - On Bun: requires Bun >= 1.4.5.
 * - On Node: requires Node >= 22.20 with OpenSSL >= 3.5.
 */
export function assertHybridPqTlsRuntime(
  versions: PqTlsRuntimeVersionSnapshot = process.versions,
): void {
  if (typeof versions.bun === 'string' && versions.bun.length > 0) {
    const [major, minor, patch] = parseSemverTuple(versions.bun);
    const bunSupported =
      major > 1 ||
      (major === 1 && minor > 4) ||
      (major === 1 && minor === 4 && patch >= 5);
    if (!bunSupported) {
      throw new PqTlsRuntimeUnavailableError(
        `CRYPTO_TLS_PQ_UNAVAILABLE: Bun >= 1.4.5 is required for hybrid PQ TLS (${HYBRID_PQ_TLS_CURVE}); found Bun ${versions.bun}.`,
        { runtime: 'bun', bun: versions.bun },
      );
    }
    return;
  }
  const [nodeMajor, nodeMinor] = parseSemverTuple(versions.node);
  const nodeSupported =
    nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 20);
  if (!nodeSupported) {
    throw new PqTlsRuntimeUnavailableError(
      `CRYPTO_TLS_PQ_UNAVAILABLE: Node >= 22.20 (or Bun >= 1.4.5) is required for hybrid PQ TLS (${HYBRID_PQ_TLS_CURVE}); found Node ${versions.node ?? 'unknown'}.`,
      { runtime: 'node', node: versions.node ?? 'unknown' },
    );
  }
  const [sslMajor, sslMinor] = parseSemverTuple(versions.openssl);
  const sslSupported = sslMajor > 3 || (sslMajor === 3 && sslMinor >= 5);
  if (!sslSupported) {
    throw new PqTlsRuntimeUnavailableError(
      `CRYPTO_TLS_PQ_UNAVAILABLE: OpenSSL >= 3.5 is required for ML-KEM hybrid TLS; found ${versions.openssl ?? 'unknown'}.`,
      { runtime: 'node', openssl: versions.openssl ?? 'unknown' },
    );
  }
}

/**
 * Parses a TLS 1.3 ServerHello wire record and extracts the negotiated
 * `key_share` NamedGroup code point (extension `0x0033`).
 */
export function extractTls13ServerHelloKeyShareGroup(wireBytes: Uint8Array): {
  readonly groupId: number;
  readonly groupName: HybridPqNamedGroupName | null;
} | null {
  const view = new DataView(
    wireBytes.buffer,
    wireBytes.byteOffset,
    wireBytes.byteLength,
  );
  let offset = 0;
  while (offset + 5 <= wireBytes.length) {
    const contentType = view.getUint8(offset);
    const recordLength = view.getUint16(offset + 3, false);
    const recordStart = offset + 5;
    const recordEnd = recordStart + recordLength;
    if (recordEnd > wireBytes.length) {
      return null;
    }
    if (contentType === 0x16 && recordLength >= 4) {
      let hsOffset = recordStart;
      while (hsOffset + 4 <= recordEnd) {
        const hsType = view.getUint8(hsOffset);
        const hsLen =
          (view.getUint8(hsOffset + 1) << 16) |
          view.getUint16(hsOffset + 2, false);
        const bodyStart = hsOffset + 4;
        const bodyEnd = bodyStart + hsLen;
        if (bodyEnd > recordEnd) break;
        if (hsType === 0x02 && hsLen >= 38) {
          let p = bodyStart + 34;
          if (p >= bodyEnd) return null;
          const sessionIdLen = view.getUint8(p);
          p += 1 + sessionIdLen;
          p += 3;
          if (p + 2 > bodyEnd) return null;
          const extTotalLen = view.getUint16(p, false);
          p += 2;
          const extEnd = Math.min(bodyEnd, p + extTotalLen);
          while (p + 4 <= extEnd) {
            const extType = view.getUint16(p, false);
            const extLen = view.getUint16(p + 2, false);
            p += 4;
            if (p + extLen > extEnd) break;
            if (extType === 0x0033 && extLen >= 2) {
              const groupId = view.getUint16(p, false);
              return {
                groupId,
                groupName: NAMED_GROUP_BY_ID.get(groupId) ?? null,
              };
            }
            p += extLen;
          }
        }
        hsOffset = bodyEnd;
      }
    }
    offset = recordEnd;
  }
  return null;
}

/**
 * Creates a TLS 1.3 server pinned strictly to `X25519MLKEM768` (rejecting
 * classical-only handshakes at the TLS layer).
 */
export function createHybridPqTlsServer(
  options: Omit<TlsOptions, 'minVersion' | 'maxVersion' | 'ecdhCurve'>,
  secureConnectionListener?: (socket: TLSSocket) => void,
): TlsServer {
  assertHybridPqTlsRuntime();
  return createTlsServer(
    {
      ...options,
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      ecdhCurve: HYBRID_PQ_TLS_CURVE,
    },
    secureConnectionListener,
  );
}

/**
 * Opens an outbound TLS 1.3 client connection pinned strictly to
 * `X25519MLKEM768`.
 */
export function connectHybridPqTls(
  options: Omit<ConnectionOptions, 'minVersion' | 'maxVersion' | 'ecdhCurve'>,
): TLSSocket {
  assertHybridPqTlsRuntime();
  return tlsConnect({
    ...options,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    ecdhCurve: HYBRID_PQ_TLS_CURVE,
    rejectUnauthorized: options.rejectUnauthorized ?? true,
  });
}

// ---------------------------------------------------------------------------
// 5-Byte Binary Tunnel Framing & Bidirectional Keepalive
// ---------------------------------------------------------------------------

export const TUNNEL_FRAME_TYPE = Object.freeze({
  CONTROL: 0x01,
  DATA: 0x02,
  PING: 0x03,
  PONG: 0x04,
} as const);

export type TunnelFrameType =
  (typeof TUNNEL_FRAME_TYPE)[keyof typeof TUNNEL_FRAME_TYPE];

export interface TunnelFrame {
  readonly type: TunnelFrameType;
  readonly payload: Buffer;
}

const MAX_TUNNEL_FRAME_BYTES = 16 * 1024 * 1024;

export function encodeTunnelFrame(
  type: TunnelFrameType,
  payload: Uint8Array = new Uint8Array(0),
): Buffer {
  if (payload.byteLength > MAX_TUNNEL_FRAME_BYTES) {
    throw new Error(
      `Tunnel frame payload (${payload.byteLength}) exceeds limit (${MAX_TUNNEL_FRAME_BYTES}).`,
    );
  }
  const out = Buffer.allocUnsafe(5 + payload.byteLength);
  out[0] = type;
  out.writeUInt32BE(payload.byteLength, 1);
  if (payload.byteLength > 0) {
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(
      out,
      5,
    );
  }
  return out;
}

function decodeTunnelFrameType(byte: number | undefined): TunnelFrameType {
  switch (byte) {
    case TUNNEL_FRAME_TYPE.CONTROL:
    case TUNNEL_FRAME_TYPE.DATA:
    case TUNNEL_FRAME_TYPE.PING:
    case TUNNEL_FRAME_TYPE.PONG:
      return byte;
    default:
      throw new Error(`Incoming tunnel frame type (0x${(byte ?? 0).toString(16)}) is invalid.`);
  }
}

export function createTunnelFrameDecoder(
  onFrame: (frame: TunnelFrame) => void,
): (chunk: Buffer) => void {
  let buffered: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffered =
      buffered.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([buffered, chunk]);
    while (buffered.length >= 5) {
      const frameType = decodeTunnelFrameType(buffered[0]);
      const payloadLen = buffered.readUInt32BE(1);
      if (payloadLen > MAX_TUNNEL_FRAME_BYTES) {
        throw new Error(
          `Incoming tunnel frame length (${payloadLen}) exceeds maximum.`,
        );
      }
      if (buffered.length < 5 + payloadLen) {
        return;
      }
      const payload = buffered.subarray(5, 5 + payloadLen);
      buffered = buffered.subarray(5 + payloadLen);
      onFrame({ type: frameType, payload });
    }
  };
}

export interface TunnelKeepaliveHandle {
  recordPong(atMs?: number): void;
  stop(): void;
  readonly pingsSent: () => number;
  readonly pongsReceived: () => number;
}

/**
 * Starts a periodic tunnel `PING` keepalive timer with dead-peer detection.
 * Always cleans up its interval on timeout or `stop()` (zero leaked timers).
 */
export function startTunnelKeepalive(options: {
  readonly heartbeatIntervalMs: number;
  readonly heartbeatTimeoutMs: number;
  readonly sendPing: (seq: number) => void;
  readonly onTimeout: () => void;
  readonly nowMs?: () => number;
}): TunnelKeepaliveHandle {
  const nowMs = options.nowMs ?? (() => Date.now());
  let lastPongAtMs = nowMs();
  let pingsSent = 0;
  let pongsReceived = 0;
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    const elapsed = nowMs() - lastPongAtMs;
    if (elapsed >= options.heartbeatTimeoutMs) {
      stopped = true;
      clearInterval(timer);
      options.onTimeout();
      return;
    }
    pingsSent += 1;
    options.sendPing(pingsSent);
  }, options.heartbeatIntervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return Object.freeze({
    recordPong(atMs?: number) {
      lastPongAtMs = atMs ?? nowMs();
      pongsReceived += 1;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
    pingsSent: () => pingsSent,
    pongsReceived: () => pongsReceived,
  });
}

// ---------------------------------------------------------------------------
// Full-Jitter Exponential Backoff & Disconnect Classification
// ---------------------------------------------------------------------------

export interface TunnelReconnectBackoffPolicy {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly healthyResetWindowMs: number;
}

export const DEFAULT_TUNNEL_RECONNECT_POLICY: TunnelReconnectBackoffPolicy =
  Object.freeze({
    baseDelayMs: 1_000,
    maxDelayMs: 60_000,
    healthyResetWindowMs: 30_000,
  });

/**
 * Full-jitter exponential backoff (`random * min(maxDelayMs, baseDelayMs * 2^attempt)`),
 * preventing thundering herds after server restarts or network blips.
 */
export function computeFullJitterBackoffMs(
  attempt: number,
  policy: TunnelReconnectBackoffPolicy = DEFAULT_TUNNEL_RECONNECT_POLICY,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const expCap = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** Math.min(safeAttempt, 20),
  );
  const sample = Math.max(0, Math.min(1, randomFn()));
  return Math.max(1, Math.floor(sample * expCap));
}

export type TunnelDisconnectClass = 'transient' | 'terminal';

const TERMINAL_OUTCOMES = new Set([
  'revoked',
  'quarantined',
  'declined',
  'control_blocked',
  'egress_denied',
]);

const TERMINAL_ERROR_CODES = new Set([
  'peer.revoked',
  'install.revoked',
  'control.min_client_version_unmet',
  'control.kill_switch_active',
  'control.host_paused',
  'CRYPTO_TLS_PQ_UNAVAILABLE',
  'crypto.pq_tls_unavailable',
]);

export function classifyTunnelDisconnect(input: {
  readonly outcome?: string;
  readonly errorCode?: string | null;
  readonly localStopRequested?: boolean;
  readonly extraTerminalErrorCodes?: ReadonlySet<string>;
}): { readonly kind: TunnelDisconnectClass; readonly reason: string } {
  if (input.localStopRequested) {
    return { kind: 'terminal', reason: 'local_stop_requested' };
  }
  if (input.outcome && TERMINAL_OUTCOMES.has(input.outcome)) {
    return { kind: 'terminal', reason: input.outcome };
  }
  if (
    input.errorCode &&
    (TERMINAL_ERROR_CODES.has(input.errorCode) ||
      input.extraTerminalErrorCodes?.has(input.errorCode))
  ) {
    return { kind: 'terminal', reason: input.errorCode };
  }
  return {
    kind: 'transient',
    reason: input.errorCode ?? input.outcome ?? 'transient_network_blip',
  };
}

// ---------------------------------------------------------------------------
// Connect-Time Pinned Public-IP Socket Egress Dialer (Anti-DNS-Rebinding)
// ---------------------------------------------------------------------------

export interface DialPinnedPublicSocketOptions {
  readonly host: string;
  readonly port: number;
  readonly requirePublicAddresses?: boolean;
  readonly lookup?: PublicAddressLookup;
  /** Optional second lookup invoked immediately before TCP connect (anti-DNS-rebinding). */
  readonly connectLookup?: PublicAddressLookup;
  readonly connectTimeoutMs?: number;
  readonly keepAliveInitialDelayMs?: number;
}

export interface PinnedPublicSocketResult {
  readonly socket: Socket;
  readonly pinnedAddress: string;
  readonly family: 4 | 6;
}

/**
 * Resolves and pins a TCP egress socket strictly to a verified public unicast
 * IP address at connect time (re-checking DNS right before dialing to defeat
 * DNS-rebinding attacks). Reuses `@archimancy/runtime/network-address`.
 */
export async function dialPinnedPublicSocket(
  options: DialPinnedPublicSocketOptions,
): Promise<PinnedPublicSocketResult> {
  const requirePublic = options.requirePublicAddresses ?? true;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
  const keepAliveInitialDelayMs = options.keepAliveInitialDelayMs ?? 15_000;

  const resolveCandidates = async (
    resolver?: PublicAddressLookup,
  ): Promise<readonly { readonly address: string; readonly family: 4 | 6 }[]> => {
    if (requirePublic) {
      return resolvePublicAddresses(options.host, resolver);
    }
    const normalized =
      options.host.startsWith('[') && options.host.endsWith(']')
        ? options.host.slice(1, -1)
        : options.host;
    const literal = isIP(normalized);
    if (literal) {
      return [{ address: normalized, family: literal === 6 ? 6 : 4 }];
    }
    if (resolver) {
      const rows = await resolver(normalized);
      if (rows.length === 0) {
        throw new PublicAddressError('unresolved', normalized);
      }
      return rows;
    }
    const rows = await dnsLookup(normalized, { all: true, verbatim: true });
    if (rows.length === 0) {
      throw new PublicAddressError('unresolved', normalized);
    }
    return rows.map(({ address, family }) => ({
      address,
      family: family === 6 ? 6 : 4,
    }));
  };

  // Pre-connect resolution + connect-time re-resolution (defeats TOCTOU / DNS rebinding).
  await resolveCandidates(options.lookup);
  const finalCandidates = await resolveCandidates(
    options.connectLookup ?? options.lookup,
  );
  const chosen = finalCandidates[0];
  if (!chosen) {
    throw new PublicAddressError('unresolved', options.host);
  }
  if (requirePublic && !isPublicAddress(chosen.address)) {
    throw new PublicAddressError('non-public', chosen.address);
  }

  const socket = await new Promise<Socket>((resolve, reject) => {
    const conn = createTcpConnection({
      host: chosen.address,
      port: options.port,
      family: chosen.family,
    });
    const timer = setTimeout(() => {
      conn.destroy(new Error(`TCP connect timeout to ${chosen.address}:${options.port}`));
    }, connectTimeoutMs);
    conn.once('connect', () => {
      clearTimeout(timer);
      conn.setKeepAlive(true, keepAliveInitialDelayMs);
      resolve(conn);
    });
    conn.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return Object.freeze({
    socket,
    pinnedAddress: chosen.address,
    family: chosen.family,
  });
}
