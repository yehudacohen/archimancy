import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import type { ApplicationLocalMcpBrowserRoute, ApplicationOperationPlacementReceiver } from './planner.js';

/** The Local host relays only the existing identity provider's approval page. */
export function generatedLocalMcpApprovalRelay(receiver: ApplicationOperationPlacementReceiver, approvalsPath: string): string {
  return `import { request as requestLocalReceiver } from 'node:http';
import { Readable } from 'node:stream';
import { isApplicationApprovalState } from '@archimancy/core';
import { readBoundedHttpRequestText } from '@archimancy/runtime/http-body';

function text(message, status, headers = {}) {
  return new Response(message, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

export async function handleLocalMcpApprovalPage(request) {
  if (process.env.ARCHIMANCY_DEPLOYMENT_TARGET !== 'local') return undefined;
  const incoming = new URL(request.url);
  const prefix = ${JSON.stringify(`${approvalsPath}/`)};
  if (!incoming.pathname.startsWith(prefix)) return undefined;
  const state = incoming.pathname.slice(prefix.length);
  const origin = 'http://127.0.0.1:' + process.env.PORT;
  if (incoming.origin !== origin || incoming.search || !isApplicationApprovalState(state)) {
    return text('The approval does not exist.', 404);
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    return text('Method not allowed.', 405, { allow: 'GET, POST' });
  }
  const endpoint = process.env[${JSON.stringify(receiver.environmentName)}];
  if (!endpoint) return text('Approval pages are unavailable.', 503);
  const target = new URL(prefix + state, endpoint);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password) {
    return text('Approval pages are unavailable.', 503);
  }
  // The selected receiver reconstructs its Request URL from the request Host.
  // Preserve the canonical browser origin for the form and sign-in continuation.
  const headers = new Headers({ host: incoming.host });
  for (const name of ['accept', 'cookie']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let body;
  if (request.method === 'POST') {
    if (request.headers.get('origin') !== origin) {
      return text('The form was submitted from another origin.', 403);
    }
    const mediaType = request.headers.get('content-type')?.split(';')[0];
    if (mediaType !== 'application/x-www-form-urlencoded') return text('An approval form is required.', 415);
    const form = await readBoundedHttpRequestText(request, 8 * 1024);
    if (!form.ok) return text('The approval form could not be read.', form.error === 'request_too_large' ? 413 : 400);
    body = form.bytes;
    headers.set('content-type', mediaType);
    headers.set('origin', origin);
  }
  try {
    return await new Promise((resolve, reject) => {
      // Node Fetch replaces the Host header with the receiver's listener.
      const outgoing = requestLocalReceiver(target, {
        method: request.method, headers: Object.fromEntries(headers),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
      }, (incoming) => {
        const responseHeaders = new Headers({ 'cache-control': 'no-store' });
        for (const name of ['content-type', 'content-security-policy', 'x-frame-options', 'location', 'allow']) {
          const value = incoming.headers[name];
          if (typeof value === 'string') responseHeaders.set(name, value);
        }
        const status = incoming.statusCode ?? 502;
        if (status === 204 || status === 205 || status === 304) incoming.resume();
        const responseBody = status === 204 || status === 205 || status === 304 ? null : Readable.toWeb(incoming);
        resolve(new Response(responseBody, { status, headers: responseHeaders }));
      });
      outgoing.once('error', reject);
      outgoing.end(body);
    });
  } catch {
    return text('Approval pages are unavailable.', 503);
  }
}
`;
}

/** Binds an explicitly selected external Hydra to the host's verified Kratos browser session. */
export function generatedLocalMcpOAuthRoutes(route: ApplicationLocalMcpBrowserRoute): string {
  if (!route.external) throw new Error('A generated Local OAuth browser route requires external Ory endpoints.');
  const kratosIssuer = new URL(route.external.kratosIssuer).href.replace(/\/$/u, '');
  const servers = route.servers.map(({ id, path }) => ({
    path, environment: applicationRuntimeEndpointEnvironmentName(id),
  }));
  return `import { randomBytes } from 'node:crypto';
import { createOryHydraIdentityRoutes, OryHydraOAuthAdapter, oryHydraIdentityRoutesBasePath } from '@archimancy/identity-ory';

export function createLocalMcpOAuthRoutes(authenticate) {
  const issuer = ${JSON.stringify(kratosIssuer)};
  let handle;
  return async (request) => {
    if (process.env.ARCHIMANCY_DEPLOYMENT_TARGET !== 'local') return undefined;
    const url = new URL(request.url);
    if (!url.pathname.startsWith(oryHydraIdentityRoutesBasePath + '/')) return undefined;
    if (url.origin !== 'http://127.0.0.1:' + process.env.PORT) return new Response('Identity route not found.', { status: 404 });
    if (!handle) {
      const resources = ${JSON.stringify(servers)}.map(({ environment, path }) => {
        const endpoint = process.env[environment];
        return endpoint ? new URL(path, endpoint).href : undefined;
      });
      if (resources.some(resource => !resource)) return new Response('OAuth resources unavailable.', { status: 503 });
      handle = createOryHydraIdentityRoutes({
        hydra: new OryHydraOAuthAdapter({
          adminUrl: ${JSON.stringify(route.external.hydraAdminUrl)}, publicUrl: ${JSON.stringify(route.external.hydraPublicUrl)},
        }),
        kratosSessionIssuer: issuer,
        resources,
        bindingSecret: randomBytes(32).toString('base64url'),
        signIn: (destination) => {
          const target = new URL(destination);
          return '/sign-in?' + new URLSearchParams({ returnTo: target.pathname + target.search });
        },
        session: async (browser) => {
          const cookie = browser.headers.get('cookie');
          if (!cookie) return undefined;
          const verified = await authenticate(new Request(browser.url, { headers: { cookie }, signal: browser.signal }));
          const identity = verified?.kind === 'provider-identity-evidence' ? verified.principal.identity : undefined;
          return identity?.kind === 'human' && identity.issuer === issuer && identity.id === 'identity:ory:' + identity.subject
            ? identity.subject : undefined;
        },
      });
    }
    return handle(request);
  };
}
`;
}
