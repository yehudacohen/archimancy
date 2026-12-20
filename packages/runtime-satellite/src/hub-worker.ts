// typecast-file-boundary: Node HTTP request headers are adapted into standard Request headers for SatelliteHubServer.fetch.
import type { KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type ApplicationOAuthClient, applicationOAuthDeviceCodeGrantType, createApplicationOAuthDeviceAuthorizationRuntime } from '@archimancy/identity';
import { createPostgresOAuthDeviceAuthorizationStore } from './hub-device-store.js';
import {
  createSatelliteHubInstallRegistry,
  satelliteHubGrantFor,
  satelliteHubScopeKeys,
} from './hub-installs.js';
import {
  createSatelliteHubServer,
  type SatelliteHubServer,
  type SatelliteHubServerOptions,
} from './hub-server.js';
import {
  createPostgresSatelliteNonceStore,
  createSatelliteInstallVerifier,
} from './install-admission.js';
import type { SatelliteCertificateAuthority } from './install-certificate.js';
import {
  createSatelliteEnrollments,
  type SatelliteEnrollments,
  type SatelliteInstallRegistry,
  type SatelliteOperatorRoles,
  satelliteEnrollmentScope,
} from './install-enrollment.js';

const defaultInstallerClient: ApplicationOAuthClient = Object.freeze({
  apiVersion: 'archimancy.oauth/v1alpha1',
  id: 'satellite-installer',
  type: 'public',
  redirectUris: [],
  allowedScopes: [satelliteEnrollmentScope],
  allowedResources: [],
  allowedAudience: [],
  grantTypes: [applicationOAuthDeviceCodeGrantType],
  requirePkce: false,
  state: 'active',
  revision: '1',
});

export interface SatelliteHubWorkerOptions extends Omit<SatelliteHubServerOptions, 'verifyInstallRequest' | 'enrollments'> {
  /** The CA signing newly enrolled and renewed install certificates. */
  readonly authority: SatelliteCertificateAuthority;
  /** Public keys accepted for install certificates (key id -> public key), supporting CA rotation. */
  readonly authorities: ReadonlyMap<string, KeyObject>;
  /** Role check for enrollment approval and certificate renewal. */
  readonly roles: SatelliteOperatorRoles;
  /** Optional custom OAuth client descriptor for the installer device flow. */
  readonly installerClient?: ApplicationOAuthClient;
  /** Optional readiness probe hook; defaults to running `SELECT 1` on `sql`. */
  readonly readinessCheck?: () => Promise<boolean>;
}

export interface SatelliteHubWorker {
  readonly server: SatelliteHubServer;
  readonly enrollments: SatelliteEnrollments;
  readonly installs: SatelliteInstallRegistry;
  /** Handles one web Request (`/healthz`, `/readyz`, and satellite hub routes). */
  fetch(request: Request): Promise<Response>;
  /** Starts a Node HTTP listener on `host:port` and returns its bound URL. */
  listen(options?: { readonly host?: string; readonly port?: number }): Promise<{ readonly url: string; readonly port: number; readonly host: string }>;
  /** Stops the HTTP listener (if started) and unbinds hub enrollments. */
  close(): Promise<void>;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function requestHeaders(incoming: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (typeof value === 'string') headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(', ');
  }
  return headers;
}

/**
 * Wires `SatelliteHubServer`, Postgres device-grant storage, Postgres nonces,
 * install registry, enrollments and `/healthz` + `/readyz` probes into a
 * deployable hub HTTP worker (design 3.6.1, G13).
 */
export function createSatelliteHubWorker(options: SatelliteHubWorkerOptions): SatelliteHubWorker {
  const now = options.now ?? (() => new Date());
  const installs = createSatelliteHubInstallRegistry({
    sql: options.sql,
    application: options.application,
    hub: options.hub,
    admitPrincipal: options.admitPrincipal,
    digestSecret: options.digestSecret,
  });
  const nonces = createPostgresSatelliteNonceStore({ sql: options.sql });
  const deviceStore = createPostgresOAuthDeviceAuthorizationStore({ sql: options.sql, now });
  const devices = createApplicationOAuthDeviceAuthorizationRuntime({ store: deviceStore, clock: now });
  const enrollments = createSatelliteEnrollments({
    devices,
    client: options.installerClient ?? defaultInstallerClient,
    authority: options.authority,
    installs,
    nonces,
    roles: options.roles,
    scopeKeys: satelliteHubScopeKeys(options.releases),
    grantFor: satelliteHubGrantFor(options.releases),
    now,
  });
  const verifyInstallRequest = createSatelliteInstallVerifier({
    authorities: options.authorities,
    installs,
    nonces,
    now,
  });
  const server = createSatelliteHubServer({
    ...options,
    verifyInstallRequest,
    enrollments,
    now,
  });

  let stopping = false;
  let listener: Server | undefined;

  const checkReady = async (): Promise<boolean> => {
    if (stopping) return false;
    if (options.readinessCheck) return options.readinessCheck();
    try {
      await options.sql.unsafe('SELECT 1', []);
      return true;
    } catch {
      return false;
    }
  };

  const handleFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/healthz') {
      return jsonResponse(stopping ? 503 : 200, { live: !stopping, stopping });
    }
    if (request.method === 'GET' && url.pathname === '/readyz') {
      const ready = await checkReady();
      return jsonResponse(ready ? 200 : 503, { live: !stopping, ready, stopping });
    }
    if (stopping) {
      return jsonResponse(503, { error: 'satellite_hub_stopping' });
    }
    const answered = await server.fetch(request);
    return answered ?? jsonResponse(404, { error: 'not_found' });
  };

  const handleNodeRequest = async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
    try {
      const origin = `http://${incoming.headers.host ?? '127.0.0.1'}`;
      const method = incoming.method ?? 'GET';
      const chunks: Buffer[] = [];
      if (method !== 'GET' && method !== 'HEAD') {
        for await (const chunk of incoming) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer);
        }
      }
      const webRequest = new Request(new URL(incoming.url ?? '/', origin), {
        method,
        headers: requestHeaders(incoming),
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = await handleFetch(webRequest);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { 'content-type': 'application/json' });
      }
      if (!outgoing.writableEnded) {
        outgoing.end(JSON.stringify({
          error: 'satellite_hub_internal_error',
          message: error instanceof Error ? error.message : 'Internal error.',
        }));
      }
    }
  };

  return Object.freeze({
    server,
    enrollments,
    installs,
    fetch: handleFetch,
    async listen(listenOptions: { readonly host?: string; readonly port?: number } = {}) {
      if (listener) throw new Error('Satellite hub worker is already listening.');
      const host = listenOptions.host ?? '127.0.0.1';
      const port = listenOptions.port ?? 0;
      const httpServer = createServer((req, res) => {
        void handleNodeRequest(req, res);
      });
      listener = httpServer;
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          resolve();
        });
      });
      const address = httpServer.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      return Object.freeze({ host, port: boundPort, url: `http://${host}:${boundPort}` });
    },
    async close() {
      stopping = true;
      server.close();
      if (listener) {
        const active = listener;
        listener = undefined;
        await new Promise<void>((resolve) => active.close(() => resolve()));
      }
    },
  });
}
