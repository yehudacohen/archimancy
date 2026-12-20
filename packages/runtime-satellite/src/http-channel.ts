import type { SatelliteEnrollmentChannel, SatelliteRequestSigner } from './install-client.js';
import { SatelliteNoncePoolEmpty } from './install-client.js';
import type { SatelliteHubCall, SatelliteHubCallChannel } from './hub.js';
import type { SatelliteHubChannel, SatelliteRelayBatch, SatelliteRelayResponse } from './tether.js';
import { SatelliteHubUnreachable } from './tether.js';

/**
 * What the channel needs of the install's signer (`createSatelliteRequestSigner`):
 * signing, the nonce pool and, when present, certificate renewal.
 */
export type SatelliteChannelSigner = Pick<SatelliteRequestSigner, 'sign' | 'accept' | 'addNonces'>
  & Partial<Pick<SatelliteRequestSigner, 'renewalDue' | 'replaceCertificate' | 'certificateRelease'>>;

/** One leased delivery as the hub's pull route returns it (design 3.6.3). */
export interface SatellitePulledDelivery {
  readonly deliveryId: string;
  readonly epoch: number;
  readonly expiresAt: string;
  readonly attempt: number;
  readonly event: {
    readonly id: string;
    readonly sequence: number;
    readonly contract: { readonly name: string; readonly version: string };
    readonly payload: object;
    readonly partitionKey: string;
    readonly recordedAt: string;
    readonly source: { readonly kind: string; readonly id: string };
  };
}

export type SatelliteSettleOutcome = 'acknowledged' | 'failed' | 'heartbeat';

/** The pull half of the channel. */
export interface SatelliteHubPullChannel {
  pull(request: { readonly subscription: string; readonly max?: number }): Promise<{ readonly deliveries: readonly SatellitePulledDelivery[]; readonly gap?: { readonly from: number; readonly to: number } }>;
  acknowledge(request: {
    readonly subscription: string;
    readonly results: readonly { readonly deliveryId: string; readonly epoch: number; readonly outcome: SatelliteSettleOutcome; readonly error?: string }[];
  }): Promise<{ readonly results: readonly { readonly deliveryId: string; readonly result: 'ok' | 'dead-lettered' | 'SATELLITE_LEASE_LOST' }[] }>;
}

/** The mirror half of the channel (design 3.4, 3.6.3, G14). */
export interface SatelliteHubMirrorChannel {
  mirror(request: { readonly mirror: string; readonly max?: number }): Promise<{
    readonly events: readonly SatellitePulledDelivery['event'][];
    readonly cursor: number;
    readonly gap?: { readonly from: number; readonly to: number };
  }>;
}

/** A refusal from the hub that resending won't fix (a 4xx other than 408 and 429). */
export class SatelliteHubRefused extends Error {
  constructor(readonly status: number, readonly code: string, message?: string, readonly headers: Readonly<Record<string, string>> = {}) {
    super(`${code}: ${message ?? `the hub refused the request (${status}).`}`);
    this.name = 'SatelliteHubRefused';
  }
}

interface SatelliteHubAddress {
  /** The hub's origin, for example `https://hub.example.test`. */
  readonly url: string;
  readonly satellite: string;
  /** Default `/satellites`, as the hub server serves it. */
  readonly basePath?: string;
  /** Only the call shape is used, so a test can pass a plain function. */
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}

export interface SatelliteHttpChannelOptions extends SatelliteHubAddress {
  readonly signer: SatelliteChannelSigner;
  /**
   * The release this process runs. When the certificate claims another (the
   * install was updated), the channel renews under this release before its
   * next request, so relay batches and the certificate agree.
   */
  readonly release?: string;
}

type Post = <T>(route: string, value: unknown, headers?: (body: Uint8Array, path: string) => Promise<Readonly<Record<string, string>>>) => Promise<{ readonly body: T; readonly headers: Readonly<Record<string, string>> }>;

function hubPost(address: SatelliteHubAddress): Post {
  const send = address.fetch ?? globalThis.fetch.bind(globalThis);
  const base = `${address.url.replace(/\/+$/u, '')}${(address.basePath ?? '/satellites').replace(/\/+$/u, '')}/${encodeURIComponent(address.satellite)}`;
  return async <T>(route: string, value: unknown, headers?: (body: Uint8Array, path: string) => Promise<Readonly<Record<string, string>>>) => {
    const url = new URL(`${base}/${route}`);
    const body = new TextEncoder().encode(JSON.stringify(value));
    const since = new Date().toISOString();
    // Signing errors (an empty nonce pool, a missing credential) are the caller's, not the network's.
    const signed = headers ? await headers(body, `${url.pathname}${url.search}`) : {};
    let response: Response;
    try {
      response = await send(url, {
        method: 'POST', body,
        headers: { 'content-type': 'application/json', ...signed },
        signal: AbortSignal.timeout(address.timeoutMs ?? 35_000),
      });
    } catch (cause) {
      throw new SatelliteHubUnreachable(route, since, { cause });
    }
    const answered = Object.fromEntries(response.headers);
    // typecast: the hub's answers are its own route contracts.
    if (response.ok) return { body: await response.json() as T, headers: answered };
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      throw new SatelliteHubUnreachable(route, since);
    }
    // typecast: a refusal body is the hub's error shape, or empty.
    const refusal = await response.json().catch(() => ({})) as { readonly error?: string; readonly message?: string };
    throw new SatelliteHubRefused(response.status, refusal.error ?? `http_${response.status}`, refusal.message, answered);
  };
}

/**
 * The satellite's channel to the hub over HTTPS: relay, hub calls, pull, acknowledge
 * and certificate renewal, each signed by the install (RFC 9421) with a
 * hub-issued nonce. The hub returns the next nonce on every admitted answer;
 * an empty pool is refilled from the nonce route, and a certificate due for
 * renewal, or one that claims another release than the running one, is
 * renewed before the next request. A transport failure, a
 * timeout, `408`, `429` or a `5xx` means "unreachable": the relay keeps every
 * event queued and resends the batch, and a pull simply finds nothing this
 * time. Other refusals throw `SatelliteHubRefused`.
 */
export function createSatelliteHttpChannel(options: SatelliteHttpChannelOptions): SatelliteHubChannel & SatelliteHubPullChannel & SatelliteHubMirrorChannel & SatelliteHubCallChannel & {
  renew(): Promise<void>;
} {
  const post = hubPost(options);
  const { signer } = options;
  const refill = async () => {
    const answer = await post<{ readonly nonces: readonly { readonly nonce: string; readonly expiresAt: string }[] }>('nonces', {},
      (body, path) => signer.sign({ method: 'POST', path, body }, { nonce: 'absent' }));
    signer.addNonces(answer.body.nonces);
  };
  const signed = async <T>(route: string, value: unknown): Promise<T> => {
    const headers = async (body: Uint8Array, path: string) => {
      try {
        return await signer.sign({ method: 'POST', path, body });
      } catch (error) {
        if (!(error instanceof SatelliteNoncePoolEmpty)) throw error;
        await refill();
        return signer.sign({ method: 'POST', path, body });
      }
    };
    try {
      const answer = await post<T>(route, value, headers);
      signer.accept(answer.headers);
      return answer.body;
    } catch (error) {
      // A refused but admitted request still carries the next nonce.
      if (error instanceof SatelliteHubRefused) signer.accept(error.headers);
      throw error;
    }
  };
  const renew = async () => {
    if (!signer.replaceCertificate) throw new Error('This signer cannot store a renewed certificate.');
    const renewed = await signed<{ readonly certificate: string }>('renew', options.release ? { release: options.release } : {});
    await signer.replaceCertificate(renewed.certificate);
  };
  const due = async <T>(route: string, value: unknown): Promise<T> => {
    const updated = options.release !== undefined && signer.certificateRelease !== undefined && signer.certificateRelease() !== options.release;
    if (updated || await signer.renewalDue?.()) await renew();
    return signed<T>(route, value);
  };
  return Object.freeze({
    relay: (batch: SatelliteRelayBatch) => due<SatelliteRelayResponse>('relay', batch),
    call: async (request: SatelliteHubCall) => (await due<{ readonly result: unknown }>('call', request)).result,
    pull: (pull: { readonly subscription: string; readonly max?: number }) => due<{ readonly deliveries: readonly SatellitePulledDelivery[]; readonly gap?: { readonly from: number; readonly to: number } }>('pull', pull),
    acknowledge: (settle: Parameters<SatelliteHubPullChannel['acknowledge']>[0]) => due<Awaited<ReturnType<SatelliteHubPullChannel['acknowledge']>>>('acknowledge', settle),
    mirror: (request: { readonly mirror: string; readonly max?: number }) => due<Awaited<ReturnType<SatelliteHubMirrorChannel['mirror']>>>('mirror', request),
    renew,
  });
}

/** The installer's channel to the hub's device-flow routes (G10); they take no install signature. */
export function createSatelliteHttpEnrollmentChannel(options: SatelliteHubAddress): SatelliteEnrollmentChannel {
  const post = hubPost(options);
  return Object.freeze({
    requestDevice: async (input: Parameters<SatelliteEnrollmentChannel['requestDevice']>[0]) =>
      (await post<Awaited<ReturnType<SatelliteEnrollmentChannel['requestDevice']>>>('enrollments/device', { key: input.key })).body,
    poll: async (input: Parameters<SatelliteEnrollmentChannel['poll']>[0]) =>
      (await post<Awaited<ReturnType<SatelliteEnrollmentChannel['poll']>>>('enrollments/token', input)).body,
  });
}
