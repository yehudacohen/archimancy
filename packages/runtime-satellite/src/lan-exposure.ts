import { X509Certificate } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { ApplicationLanHttpExposureProvider } from '@archimancy/archimancy';
import { getRequestListener } from '@hono/node-server';

/**
 * A satellite's HTTP servers (design 3.5, 3.7 T15/T16, G7).
 *
 * - Always on loopback (plain HTTP: browsers treat `localhost` as a secure
 *   context). With no exposure that is all there is.
 * - `HttpExposure.lan()` adds an HTTPS listener on the LAN, and only when the
 *   workspace admin's opt-in is recorded for this install and the install
 *   holds a LAN certificate (the C2 contract) covering its names. Otherwise
 *   the LAN port stays closed and the server reports why.
 * - Every listener answers only its own names in `Host` (DNS rebinding,
 *   T16): the install's names on the LAN, those plus `localhost` on loopback.
 *   Anything else gets 421. A state-changing request whose `Origin` is not
 *   the listener's own origin (scheme, host and port, as the request's
 *   `Host` names it) is refused with 403; sessions and local principals
 *   (3.2) do the rest.
 */
export interface SatelliteHttpServerOptions {
  readonly fetch: (request: Request) => Response | Promise<Response>;
  /** The module's exposure. None: loopback only. */
  readonly exposure?: ApplicationLanHttpExposureProvider;
  /** Loopback port; 0 (the default) picks a free one. */
  readonly loopbackPort?: number;
  /** The install's public names (`<install-hash>.<domain>`), from its LAN certificate. */
  readonly names?: readonly string[];
  /** Whether the workspace admin opted this install into LAN exposure. */
  readonly lanOptIn?: boolean;
  /** The install's LAN certificate: its PEM private key and chain (leaf first). */
  readonly certificate?: { readonly key: string; readonly chain: string };
  /** The address the LAN listener binds; every interface by default. */
  readonly lanHost?: string;
}

export type SatelliteLanState =
  | { readonly state: 'serving'; readonly host: string; readonly port: number }
  /** No `HttpExposure.lan()`: loopback only. */
  | { readonly state: 'not-exposed' }
  /** Exposed, but the workspace admin hasn't opted this install in. */
  | { readonly state: 'awaiting-opt-in' }
  /** Opted in, but no LAN certificate yet. */
  | { readonly state: 'awaiting-certificate' };

export interface SatelliteHttpServer {
  readonly loopback: { readonly host: '127.0.0.1'; readonly port: number; readonly url: string };
  readonly lan: SatelliteLanState;
  close(): Promise<void>;
}

export class SatelliteLanExposureError extends Error {
  constructor(readonly code: 'SATELLITE_LAN_CERTIFICATE_NAME_MISMATCH' | 'SATELLITE_LAN_NAMES_REQUIRED', message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteLanExposureError';
  }
}

const loopbackNames = ['localhost', '127.0.0.1', '[::1]'];
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The host part of a `Host` header (or URL host), lowercased, without its port. */
export function satelliteRequestHostName(host: string | null | undefined): string | undefined {
  if (!host) return undefined;
  const value = host.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(0, end + 1) : undefined;
  }
  const [name] = value.split(':');
  return name?.replace(/\.$/u, '') || undefined;
}

/** The origin a request to this listener has: its scheme and the `Host` it was sent to, default port dropped. */
function listenerOrigin(scheme: 'http' | 'https', host: string): string | undefined {
  try {
    return new URL(`${scheme}://${host.trim()}`).origin;
  } catch {
    return undefined;
  }
}

/**
 * Wraps a handler so it answers only `allowed` names in `Host`, and refuses a
 * state-changing request from any origin but the listener's own: the same
 * scheme, name and port.
 */
export function satelliteHostGuard(allowed: readonly string[], fetch: SatelliteHttpServerOptions['fetch'], listener: { readonly scheme: 'http' | 'https' }): (request: Request) => Promise<Response> {
  const names = new Set(allowed.map(name => name.toLowerCase()));
  return async request => {
    const hostHeader = request.headers.get('host');
    const host = satelliteRequestHostName(hostHeader);
    if (!hostHeader || !host || !names.has(host)) return new Response('Misdirected request: this server answers only its own names.', { status: 421 });
    const origin = request.headers.get('origin');
    if (origin && !safeMethods.has(request.method.toUpperCase())) {
      let sent: string | undefined;
      try {
        sent = new URL(origin).origin;
      } catch {
        sent = undefined;
      }
      if (!sent || sent !== listenerOrigin(listener.scheme, hostHeader)) return new Response('Cross-site request refused.', { status: 403 });
    }
    return fetch(request);
  };
}

export async function serveSatelliteHttp(options: SatelliteHttpServerOptions): Promise<SatelliteHttpServer> {
  const names = (options.names ?? []).map(name => name.toLowerCase());
  const servers: Server[] = [];
  const listen = (server: Server, port: number, host: string) => new Promise<AddressInfo>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') reject(new Error('The server has no TCP address.'));
      else resolve(address);
    });
  });

  let lan: SatelliteLanState = { state: 'not-exposed' };
  try {
    const loopbackServer = createHttpServer(getRequestListener(satelliteHostGuard([...loopbackNames, ...names], options.fetch, { scheme: 'http' })));
    servers.push(loopbackServer);
    const loopback = await listen(loopbackServer, options.loopbackPort ?? 0, '127.0.0.1');

    if (options.exposure) {
      if (!options.lanOptIn) lan = { state: 'awaiting-opt-in' };
      else if (!options.certificate) lan = { state: 'awaiting-certificate' };
      else {
        if (names.length === 0) throw new SatelliteLanExposureError('SATELLITE_LAN_NAMES_REQUIRED', 'A LAN listener needs the install\'s names.');
        const leaf = new X509Certificate(firstPem(options.certificate.chain));
        const uncovered = names.filter(name => leaf.checkHost(name) === undefined);
        if (uncovered.length > 0) throw new SatelliteLanExposureError('SATELLITE_LAN_CERTIFICATE_NAME_MISMATCH', `The LAN certificate doesn't cover ${uncovered.join(', ')}.`);
        const lanServer = createHttpsServer({ key: options.certificate.key, cert: options.certificate.chain, minVersion: 'TLSv1.2' }, getRequestListener(satelliteHostGuard(names, options.fetch, { scheme: 'https' })));
        servers.push(lanServer);
        const host = options.lanHost ?? '0.0.0.0';
        const address = await listen(lanServer, options.exposure.port, host);
        lan = { state: 'serving', host, port: address.port };
      }
    }
    return Object.freeze({
      loopback: Object.freeze({ host: '127.0.0.1' as const, port: loopback.port, url: `http://127.0.0.1:${loopback.port}` }),
      lan: Object.freeze(lan),
      async close() {
        await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        })));
      },
    });
  } catch (error) {
    await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    throw error;
  }
}

function firstPem(chain: string): string {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/u.exec(chain);
  if (!match) throw new SatelliteLanExposureError('SATELLITE_LAN_CERTIFICATE_NAME_MISMATCH', 'The LAN certificate chain has no certificate.');
  return match[0];
}
