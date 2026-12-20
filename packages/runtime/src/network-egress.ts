// typecast-file-boundary: Node http/https request/response callbacks are bridged to standard Web Request/Response contracts.
import { lookup as dnsLookup } from 'node:dns/promises';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  isPublicAddress,
  PublicAddressError,
  type PublicAddressLookup,
  pinnedAddressLookup,
  type ResolvedPublicAddress,
  resolvePublicAddresses,
} from './network-address.js';

export type NetworkEgressProtocol = 'http' | 'https';

/** One approved outbound destination in a `Network` egress policy (design 2.3, G16). */
export interface NetworkEgressHostRule {
  readonly host: string;
  readonly port: number;
  readonly protocols?: readonly NetworkEgressProtocol[];
  /**
   * IP addresses pinned when the host was approved. When present, every DNS
   * answer at request time must stay within this set so DNS changes after
   * approval cannot widen access to another address.
   */
  readonly pinnedAddresses?: readonly ResolvedPublicAddress[];
}

export type NetworkEgressDeniedCode =
  | 'NETWORK_EGRESS_URL_INVALID'
  | 'NETWORK_EGRESS_HOST_DENIED'
  | 'NETWORK_EGRESS_ADDRESS_DENIED'
  | 'NETWORK_EGRESS_DNS_REBIND_DENIED'
  | 'NETWORK_EGRESS_REDIRECT_INVALID'
  | 'NETWORK_EGRESS_REDIRECT_LIMIT';

export class NetworkEgressDeniedError extends Error {
  constructor(readonly code: NetworkEgressDeniedCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'NetworkEgressDeniedError';
  }
}

export interface NetworkEgressFirewallRule {
  readonly host: string;
  readonly port: number;
  readonly protocols: readonly NetworkEgressProtocol[];
  readonly transport: 'tcp';
  readonly addresses: readonly string[];
}

export interface NetworkEgressFirewallPlan {
  readonly defaultPolicy: 'deny';
  readonly rules: readonly NetworkEgressFirewallRule[];
  /** Portable nftables allow statements for a default-deny egress chain. */
  readonly nftables: readonly string[];
  /** Kubernetes NetworkPolicy egress peer/port descriptors. */
  readonly kubernetesEgress: readonly {
    readonly host: string;
    readonly ports: readonly { readonly protocol: 'TCP'; readonly port: number }[];
    readonly cidrs: readonly string[];
  }[];
  /** True only when a destination (and optional resolved IP) is permitted by this firewall plan. */
  allows(destination: { readonly host: string; readonly port: number; readonly protocol?: NetworkEgressProtocol; readonly address?: string }): boolean;
}

export interface NetworkEgressFetchOptions {
  readonly allowedHosts: readonly NetworkEgressHostRule[] | (() => readonly NetworkEgressHostRule[] | Promise<readonly NetworkEgressHostRule[]>);
  readonly lookup?: PublicAddressLookup;
  /** When true, rejects any private, loopback, link-local or reserved IP address via `resolvePublicAddresses`. */
  readonly requirePublicAddresses?: boolean;
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  readonly userAgent?: string;
}

export type NetworkEgressFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const defaultProtocols: readonly NetworkEgressProtocol[] = Object.freeze(['https']);

function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase().replace(/\.$/u, '');
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
}

function normalizePort(port: number): number {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new NetworkEgressDeniedError('NETWORK_EGRESS_URL_INVALID', `Port ${String(port)} must be an integer between 1 and 65535.`);
  }
  return port;
}

function normalizeProtocols(protocols?: readonly NetworkEgressProtocol[]): readonly NetworkEgressProtocol[] {
  if (!protocols || protocols.length === 0) return defaultProtocols;
  const normalized: NetworkEgressProtocol[] = [];
  for (const protocol of protocols) {
    const clean = protocol.toLowerCase();
    if (clean !== 'http' && clean !== 'https') {
      throw new NetworkEgressDeniedError('NETWORK_EGRESS_URL_INVALID', `Unsupported egress protocol ${JSON.stringify(protocol)}.`);
    }
    if (!normalized.includes(clean)) normalized.push(clean);
  }
  return Object.freeze(normalized.sort());
}

/**
 * Generates default-deny egress firewall rules from declared approved hosts
 * (design 2.3, G16). Both the OS/container firewall and the in-process
 * `Network.fetch` enforce the exact same host, port, protocol and pinned-IP set.
 */
export function generateNetworkEgressFirewallRules(entries: readonly NetworkEgressHostRule[]): NetworkEgressFirewallPlan {
  const deduped = new Map<string, NetworkEgressFirewallRule>();
  for (const entry of entries) {
    const host = normalizeHost(entry.host);
    if (!host) throw new NetworkEgressDeniedError('NETWORK_EGRESS_URL_INVALID', 'Egress host must not be empty.');
    const port = normalizePort(entry.port);
    const protocols = normalizeProtocols(entry.protocols);
    const addresses = Object.freeze([...new Set((entry.pinnedAddresses ?? []).map(item => item.address.toLowerCase()))].sort());
    const key = `${host}:${port}`;
    const existing = deduped.get(key);
    if (existing) {
      deduped.set(key, Object.freeze({
        host,
        port,
        protocols: Object.freeze([...new Set([...existing.protocols, ...protocols])].sort()) as readonly NetworkEgressProtocol[],
        transport: 'tcp' as const,
        addresses: Object.freeze([...new Set([...existing.addresses, ...addresses])].sort()),
      }));
    } else {
      deduped.set(key, Object.freeze({ host, port, protocols, transport: 'tcp' as const, addresses }));
    }
  }
  const rules = Object.freeze([...deduped.values()].sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port));
  const nftables: string[] = [];
  const kubernetesEgress: { readonly host: string; readonly ports: readonly { readonly protocol: 'TCP'; readonly port: number }[]; readonly cidrs: readonly string[] }[] = [];
  for (const rule of rules) {
    const cidrs: string[] = [];
    if (rule.addresses.length > 0) {
      for (const address of rule.addresses) {
        const family = isIP(address);
        if (family === 4) {
          nftables.push(`ip daddr ${address} tcp dport ${rule.port} accept`);
          cidrs.push(`${address}/32`);
        } else if (family === 6) {
          nftables.push(`ip6 daddr ${address} tcp dport ${rule.port} accept`);
          cidrs.push(`${address}/128`);
        }
      }
    } else if (isIP(rule.host) === 4) {
      nftables.push(`ip daddr ${rule.host} tcp dport ${rule.port} accept`);
      cidrs.push(`${rule.host}/32`);
    } else if (isIP(rule.host) === 6) {
      nftables.push(`ip6 daddr ${rule.host} tcp dport ${rule.port} accept`);
      cidrs.push(`${rule.host}/128`);
    } else {
      nftables.push(`# host ${rule.host} tcp dport ${rule.port} (resolve and pin IP before loading)`);
    }
    kubernetesEgress.push(Object.freeze({
      host: rule.host,
      ports: Object.freeze([Object.freeze({ protocol: 'TCP' as const, port: rule.port })]),
      cidrs: Object.freeze(cidrs),
    }));
  }

  return Object.freeze({
    defaultPolicy: 'deny' as const,
    rules,
    nftables: Object.freeze(nftables),
    kubernetesEgress: Object.freeze(kubernetesEgress),
    allows(destination: { readonly host: string; readonly port: number; readonly protocol?: NetworkEgressProtocol; readonly address?: string }): boolean {
      const host = normalizeHost(destination.host);
      const match = rules.find(rule => rule.host === host && rule.port === destination.port);
      if (!match) return false;
      if (destination.protocol && !match.protocols.includes(destination.protocol)) return false;
      if (destination.address && match.addresses.length > 0) {
        return match.addresses.includes(destination.address.toLowerCase());
      }
      return true;
    },
  });
}

const defaultLookup: PublicAddressLookup = async hostname =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));

async function resolveAndCheckAddress(
  hostname: string,
  rule: NetworkEgressHostRule,
  lookup: PublicAddressLookup,
  requirePublicAddresses: boolean,
): Promise<ResolvedPublicAddress> {
  let candidates: readonly ResolvedPublicAddress[];
  if (requirePublicAddresses) {
    try {
      candidates = await resolvePublicAddresses(hostname, lookup);
    } catch (error) {
      if (error instanceof PublicAddressError) {
        throw new NetworkEgressDeniedError(
          'NETWORK_EGRESS_ADDRESS_DENIED',
          error.code === 'unresolved'
            ? `Egress could not resolve ${error.subject}.`
            : `Egress rejects non-public address ${error.subject}.`,
        );
      }
      throw error;
    }
  } else {
    const literal = isIP(hostname);
    candidates = literal ? [{ address: hostname, family: literal === 6 ? 6 : 4 }] : await lookup(hostname);
    if (candidates.length === 0) {
      throw new NetworkEgressDeniedError('NETWORK_EGRESS_ADDRESS_DENIED', `Egress could not resolve ${hostname}.`);
    }
  }
  if (rule.pinnedAddresses && rule.pinnedAddresses.length > 0) {
    const pinned = new Set(rule.pinnedAddresses.map(item => item.address.toLowerCase()));
    for (const candidate of candidates) {
      if (!pinned.has(candidate.address.toLowerCase())) {
        throw new NetworkEgressDeniedError(
          'NETWORK_EGRESS_DNS_REBIND_DENIED',
          `Host ${hostname} resolved to unpinned address ${candidate.address}; DNS change cannot widen egress.`,
        );
      }
    }
  }
  const first = candidates[0];
  if (!first) {
    throw new NetworkEgressDeniedError('NETWORK_EGRESS_ADDRESS_DENIED', `Egress could not resolve ${hostname}.`);
  }
  return first;
}

function sendPinnedRequest(
  url: URL,
  endpoint: ResolvedPublicAddress,
  method: string,
  headers: Record<string, string>,
  body: Uint8Array | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const options: RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      ...(url.port ? { port: url.port } : {}),
      path: `${url.pathname}${url.search}`,
      method,
      headers,
      lookup: pinnedAddressLookup(endpoint),
      signal,
    };
    const outgoing = requestFn(options, resolve);
    outgoing.once('error', reject);
    if (body && body.byteLength > 0) outgoing.write(body);
    outgoing.end();
  });
}

async function readIncomingBody(response: IncomingMessage, signal: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response) {
    if (signal.aborted) throw signal.reason;
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk as Buffer);
    total += bytes.byteLength;
    chunks.push(bytes);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Creates a DNS-pinned, redirect-rechecking `fetch` governed by an explicit
 * host-and-port egress allowlist (design 2.3, G16).
 */
export function createNetworkEgressFetch(options: NetworkEgressFetchOptions): NetworkEgressFetch {
  const lookup = options.lookup ?? defaultLookup;
  const requirePublicAddresses = options.requirePublicAddresses ?? false;
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 30_000;

  return async (input, init) => {
    const baseRequest = input instanceof Request ? input : undefined;
    const initialUrl = new URL(input instanceof Request ? input.url : input instanceof URL ? input.toString() : input);
    const initialMethod = (init?.method ?? baseRequest?.method ?? 'GET').toUpperCase();
    const initialHeaders = new Headers(baseRequest ? baseRequest.headers : undefined);
    if (init?.headers) {
      for (const [k, v] of new Headers(init.headers).entries()) initialHeaders.set(k, v);
    }
    if (options.userAgent && !initialHeaders.has('user-agent')) {
      initialHeaders.set('user-agent', options.userAgent);
    }
    let bodyBytes: Uint8Array | undefined;
    if (init?.body !== undefined && init?.body !== null) {
      bodyBytes = new Uint8Array(await new Response(init.body).arrayBuffer());
    } else if (baseRequest?.body) {
      bodyBytes = new Uint8Array(await baseRequest.clone().arrayBuffer());
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(init?.signal?.reason ?? baseRequest?.signal?.reason);
    const externalSignal = init?.signal ?? baseRequest?.signal;
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort(externalSignal.reason);
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error('Network egress fetch deadline exceeded.')), timeoutMs);

    try {
      const rules = typeof options.allowedHosts === 'function' ? await options.allowedHosts() : options.allowedHosts;
      let currentUrl = initialUrl;
      let currentMethod = initialMethod;
      let currentBody = bodyBytes;
      const currentHeaders = new Headers(initialHeaders);

      for (let hop = 0; ; hop += 1) {
        if (currentUrl.username || currentUrl.password) {
          throw new NetworkEgressDeniedError('NETWORK_EGRESS_URL_INVALID', 'Egress URL must not contain credentials.');
        }
        if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
          throw new NetworkEgressDeniedError('NETWORK_EGRESS_HOST_DENIED', `Protocol ${currentUrl.protocol} is not allowed.`);
        }
        const protocol: NetworkEgressProtocol = currentUrl.protocol === 'https:' ? 'https' : 'http';
        const hostname = normalizeHost(currentUrl.hostname);
        const port = Number(currentUrl.port || (protocol === 'https' ? 443 : 80));

        const matched = rules.find((rule) => {
          if (normalizeHost(rule.host) !== hostname || rule.port !== port) return false;
          const allowedProtocols = normalizeProtocols(rule.protocols);
          return allowedProtocols.includes(protocol);
        });
        if (!matched) {
          throw new NetworkEgressDeniedError(
            'NETWORK_EGRESS_HOST_DENIED',
            `Destination ${protocol}://${hostname}:${port} is not in the declared egress allowlist.`,
          );
        }

        const endpoint = await resolveAndCheckAddress(hostname, matched, lookup, requirePublicAddresses);
        const rawHeaders: Record<string, string> = {};
        for (const [key, value] of currentHeaders.entries()) rawHeaders[key] = value;

        const incoming = await sendPinnedRequest(currentUrl, endpoint, currentMethod, rawHeaders, currentBody, controller.signal);
        const status = incoming.statusCode ?? 0;
        const location = incoming.headers.location;
        if (status >= 300 && status < 400 && location !== undefined) {
          incoming.resume();
          if (hop >= maxRedirects) {
            throw new NetworkEgressDeniedError('NETWORK_EGRESS_REDIRECT_LIMIT', `Egress exceeded redirect limit (${maxRedirects}).`);
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            throw new NetworkEgressDeniedError('NETWORK_EGRESS_REDIRECT_INVALID', `Invalid redirect location ${JSON.stringify(location)}.`);
          }
          if (nextUrl.origin !== currentUrl.origin) {
            currentHeaders.delete('authorization');
            currentHeaders.delete('cookie');
          }
          if (status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
            currentMethod = 'GET';
            currentBody = undefined;
          }
          currentUrl = nextUrl;
          continue;
        }

        const responseBytes = await readIncomingBody(incoming, controller.signal);
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (typeof value === 'string') responseHeaders.set(key, value);
          else if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
        }
        return new Response(status === 204 || status === 304 ? null : Buffer.from(responseBytes), {
          status: status || 502,
          headers: responseHeaders,
        });
      }
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export { isPublicAddress, resolvePublicAddresses };
