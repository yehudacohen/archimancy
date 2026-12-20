// typecast-file-boundary: Kubernetes client constructors have equivalent runtime call shapes that their generated overloads cannot express generically.
import * as http from 'node:http';
import * as https from 'node:https';

import type { KubeConfig } from '@kubernetes/client-node';
import type { ApiConstructor, ApiType } from '@kubernetes/client-node/dist/config.js';
import type { SecurityAuthentication } from '@kubernetes/client-node/dist/gen/auth/auth.js';
import { createConfiguration } from '@kubernetes/client-node/dist/gen/configuration.js';
import {
  type RequestBody,
  type RequestContext,
  ResponseContext,
  SelfDecodingBody,
  wrapHttpLibrary,
} from '@kubernetes/client-node/dist/gen/http/http.js';
import { ServerConfiguration } from '@kubernetes/client-node/dist/gen/servers.js';

/**
 * Construct a generated Kubernetes client without losing kubeconfig TLS material under Bun.
 *
 * @kubernetes/client-node 2 sends through an undici dispatcher, which Bun's fetch ignores.
 * Node uses the upstream client unchanged; Bun, or an explicitly bounded/cancelable caller,
 * receives a Node HTTP transport. Its authentication reads the kubeconfig once per request
 * (`applyToHTTPSOptions`: headers, CA, client certificate and key, and the proxy agent), and
 * the transport sends with exactly those options.
 */
export interface KubernetesApiClientOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export function makeKubernetesApiClient<T extends ApiType>(
  kubeConfig: KubeConfig,
  ApiClient: ApiConstructor<T>,
  options: KubernetesApiClientOptions = {},
): T {
  options.signal?.throwIfAborted();
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new Error('Kubernetes API request timeout must be positive and finite.');
  }
  const cluster = kubeConfig.getCurrentCluster();
  if ((options.signal || options.timeoutMs !== undefined) && cluster?.proxyUrl) {
    throw new Error('Bounded Kubernetes observations do not support kubeconfig proxyUrl: the installed proxy agents cannot cancel a pending handshake.');
  }
  if (typeof Bun === 'undefined' && !options.signal && options.timeoutMs === undefined) {
    return kubeConfig.makeApiClient(ApiClient);
  }
  if (!cluster) throw new Error('Selected Kubernetes context has no active cluster.');
  const requestOptions = new WeakMap<RequestContext, https.RequestOptions>();
  const authentication: SecurityAuthentication = {
    getName: () => 'kubeconfig authentication (Node HTTP transport)',
    async applySecurityAuthentication(context) {
      const applied: https.RequestOptions = {};
      await kubeConfig.applyToHTTPSOptions(applied);
      for (const [name, value] of Object.entries(applied.headers ?? {})) {
        if (value !== undefined) context.setHeaderParam(name, String(value));
      }
      requestOptions.set(context, applied);
    },
  };
  const httpApi = wrapHttpLibrary({ send: request => sendKubernetesRequest(request, requestOptions.get(request) ?? {}, options) });
  const configuration = createConfiguration({
    baseServer: new ServerConfiguration(cluster.server, {}),
    authMethods: { default: authentication },
    httpApi,
  });
  return new ApiClient(configuration);
}

async function sendKubernetesRequest(
  request: RequestContext,
  applied: https.RequestOptions,
  options: KubernetesApiClientOptions,
): Promise<ResponseContext> {
  options.signal?.throwIfAborted();
  const url = new URL(request.getUrl());
  const tls = url.protocol === 'https:';
  const agent = applied.agent;
  const body = requestBodyBytes(request.getBody());
  const response = await new Promise<ResponseContext>((resolve, reject) => {
    // One wall-clock budget also bounds DNS, connect and slow trickled responses.
    const outgoing = (tls ? https : http).request({
      hostname: url.hostname,
      port: url.port || (tls ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: request.getHttpMethod(),
      // Preserve kubeconfig proxy routing as well as TLS authentication.
      agent: agent ?? false,
      ...(applied.auth !== undefined ? { auth: applied.auth } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      headers: { connection: 'close', ...request.getHeaders() },
      ...(tls ? tlsRequestOptions(applied) : {}),
    }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      incoming.on('error', reject);
      incoming.on('end', () => {
        const headers = Object.fromEntries(Object.entries(incoming.headers).flatMap(([name, value]) =>
          value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]]));
        resolve(new ResponseContext(
          incoming.statusCode ?? 0,
          headers,
          new SelfDecodingBody(Promise.resolve(Buffer.concat(chunks))),
        ));
      });
    });
    const timer = setTimeout(() => outgoing.destroy(new Error('Kubernetes API request deadline exceeded.')), options.timeoutMs ?? 120_000);
    outgoing.on('close', () => clearTimeout(timer));
    outgoing.on('error', reject);
    outgoing.setTimeout(options.timeoutMs ?? 120_000, () => outgoing.destroy(new Error(`Kubernetes API request timed out: ${request.getHttpMethod()} ${url.pathname}`)));
    outgoing.on('socket', (socket) => socket.unref());
    if (body) outgoing.write(body);
    outgoing.end();
  });
  return response;
}

function requestBodyBytes(body: RequestBody): Buffer | undefined {
  if (body === undefined) return undefined;
  if (typeof body === 'string') return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  throw new Error('Bun Kubernetes transport received an unsupported streaming request body.');
}

function tlsRequestOptions(options: https.RequestOptions): https.RequestOptions {
  return {
    rejectUnauthorized: options.rejectUnauthorized ?? true,
    ...(options.ca !== undefined ? { ca: options.ca } : {}),
    ...(options.cert !== undefined ? { cert: options.cert } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.pfx !== undefined ? { pfx: options.pfx } : {}),
    ...(options.passphrase !== undefined ? { passphrase: options.passphrase } : {}),
    ...(options.servername !== undefined ? { servername: options.servername } : {}),
  };
}
