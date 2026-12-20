// typecast-file-boundary: esbuild's generated neutral relay test module has one known export.
import * as crypto from 'node:crypto';
import { once } from 'node:events';
import * as http from 'node:http';
import * as stream from 'node:stream';
import * as core from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import * as ory from '@archimancy/identity-ory';
import * as httpBody from '@archimancy/runtime/http-body';
import { transformSync } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { generatedLocalMcpApprovalRelay, generatedLocalMcpOAuthRoutes } from '../src/application-mcp/browser.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('relays exact approval pages and preserves the signed-in requester and origin', async () => {
  const host = 'http://127.0.0.1:4100';
  const state = 'review-0123456789abcdef';
  const path = `${core.applicationApprovalsPath}/${state}`;
  const env = 'ARCHIMANCY_RUNTIME_ENDPOINT_APPROVAL_TEST';
  vi.stubEnv('ARCHIMANCY_DEPLOYMENT_TARGET', 'local');
  vi.stubEnv('PORT', '4100');

  const { code } = transformSync(generatedLocalMcpApprovalRelay({
    nodeId: 'gateway.approval', kind: 'generatedGateway', serviceName: 'approvals', namespace: 'fixture',
    port: 4600, baseUrl: 'http://127.0.0.1:4600', path: '/__archimancy/internal/v1/operations', url: 'http://127.0.0.1:4600/__archimancy/internal/v1/operations',
    environmentName: env,
  }, core.applicationApprovalsPath), { format: 'cjs' });
  const generated = { exports: {} };
  const require = (id: string) => {
    if (id === 'node:http') return http;
    if (id === 'node:stream') return stream;
    if (id === '@archimancy/core') return core;
    if (id === '@archimancy/runtime/http-body') return httpBody;
    throw new Error('Unexpected generated module dependency.');
  };
  new Function('module', 'require', code)(generated, require);
  const { handleLocalMcpApprovalPage: handle } = generated.exports as {
    handleLocalMcpApprovalPage: (request: Request) => Promise<Response | undefined>;
  };
  const pages = ory.createOryApprovalRoutes({
    bindingSecret: 'neutral-approval-binding-fixture-secret',
    session: async request => request.headers.get('cookie')?.split('=')[1],
    signIn: returnTo => `/sign-in?${new URLSearchParams({ returnTo })}`,
  });
  let status: 'pending' | 'approved' = 'pending';
  const review = () => ({
    id: state, operationId: 'archimancy://models/List/operations/update' as const, operationName: 'Archive list',
    message: 'Archive?', expiresAt: '2026-11-23T20:00:00Z', status, consumed: false,
    preview: [{ field: 'id', value: 'fixture-list' }],
  });
  const decide = vi.fn(async () => {
    if (status !== 'pending') return { outcome: 'already-decided' } as const;
    status = 'approved';
    return { outcome: 'decided', review: review() } as const;
  });
  const upstream = vi.fn(async (request: http.IncomingMessage, outgoing: http.ServerResponse) => {
    expect(request.url).toBe(path);
    expect(request.headers.host).toBe(new URL(host).host);
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers['x-session-token']).toBeUndefined();
    if (request.method === 'POST') expect(request.headers.origin).toBe(host);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const response = await pages(new Request(`http://${headers.get('host')}${request.url}`, {
      headers, ...(request.method === 'POST' ? { method: 'POST', body: new Uint8Array(Buffer.concat(chunks)) } : {}),
    }), {
      review: async (_id, subject) => subject === 'requester' ? review() : 'other-user',
      decide,
    });
    if (!response) throw new Error('Missing fixture approval response.');
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  });
  const server = http.createServer((request, outgoing) => {
    void upstream(request, outgoing).catch(() => {
      outgoing.writeHead(500);
      outgoing.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('Missing fixture receiver port.');
  vi.stubEnv(env, `http://127.0.0.1:${address.port}`);
  try {
    const get = (cookie: string) => handle(new Request(host + path, {
      headers: { accept: 'application/json', cookie, authorization: 'Bearer fixture', 'x-session-token': 'fixture' },
    }));
    const post = (cookie: string, origin: string, csrf: string) => handle(new Request(host + path, {
      method: 'POST', headers: { accept: 'application/json', cookie, origin },
      body: new URLSearchParams({ csrf_token: csrf, decision: 'approve' }),
    }));
    expect(await handle(new Request(`${host}/custom`))).toBeUndefined();
    expect((await handle(new Request(`${host}${path}/child`)))?.status).toBe(404);
    expect((await handle(new Request(`${host}${path}?unexpected=true`)))?.status).toBe(404);
    expect((await handle(new Request(`http://wrong.example.test${path}`)))?.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    const guest = await get('');
    expect(guest?.status).toBe(303);
    expect(new URL(guest?.headers.get('location') ?? '', host).searchParams.get('returnTo')).toBe(host + path);
    const account = await get('session=requester');
    expect(account?.status).toBe(200);
    const view = await account?.json();
    expect(view.review.preview).toEqual([{ field: 'id', value: 'fixture-list' }]);
    expect((await get('session=other'))?.status).toBe(403);
    expect((await post('session=other', host, view.csrfToken))?.status).toBe(403);
    expect((await post('session=requester', 'http://wrong.example.test', view.csrfToken))?.status).toBe(403);
    expect(decide).not.toHaveBeenCalled();
    expect((await post('session=requester', host, view.csrfToken))?.status).toBe(200);
    expect((await post('session=requester', host, view.csrfToken))?.status).toBe(409);
    expect(decide).toHaveBeenCalledWith({ id: state, subject: 'requester', decision: 'approved' });
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});

it('starts OAuth only for a verified cookie on the selected browser issuer', async () => {
  const host = 'http://127.0.0.1:4100';
  const admin = 'http://127.0.0.1:4401';
  const kratosIssuer = 'http://127.0.0.1:4300';
  const server = { id: 'mcpServer.operator', path: '/__archimancy/mcp/operator' };
  const environment = applicationRuntimeEndpointEnvironmentName(server.id);
  vi.stubEnv('ARCHIMANCY_DEPLOYMENT_TARGET', 'local');
  vi.stubEnv('PORT', '4100');
  const { code } = transformSync(generatedLocalMcpOAuthRoutes({
    hostNodeId: 'provider.host', servers: [server],
    external: { kratosIssuer, hydraPublicUrl: 'http://127.0.0.1:4400', hydraAdminUrl: admin },
    receiver: {
      nodeId: 'gateway.approval', kind: 'generatedGateway', serviceName: 'approvals', namespace: 'fixture', port: 4600,
      baseUrl: 'http://127.0.0.1:4600', path: '/__archimancy/internal/v1/operations', url: 'http://127.0.0.1:4600/__archimancy/internal/v1/operations',
      environmentName: applicationRuntimeEndpointEnvironmentName('gateway.approval'),
    },
  }), { format: 'cjs' });
  const generated = { exports: {} };
  const require = (id: string) => {
    if (id === 'node:crypto') return crypto;
    if (id === '@archimancy/identity-ory') return ory;
    throw new Error('Unexpected generated module dependency.');
  };
  new Function('module', 'require', code)(generated, require);
  const { createLocalMcpOAuthRoutes } = generated.exports as {
    createLocalMcpOAuthRoutes: (authenticate: (request: Request) => Promise<object | undefined>) =>
      (request: Request) => Promise<Response | undefined>;
  };
  const accepted = vi.fn();
  vi.stubGlobal('fetch', async (target: URL, init: RequestInit) => {
    expect(target.origin).toBe(admin);
    if (target.pathname.endsWith('/login/accept')) {
      accepted(JSON.parse(String(init.body)));
      return Response.json({ redirect_to: 'http://127.0.0.1:4400/next' });
    }
    expect(target.pathname).toMatch(/\/login$/u);
    return Response.json({ skip: false, client: { client_id: 'operator-test' } });
  });
  const authenticate = vi.fn(async (request: Request) => {
    const cookie = request.headers.get('cookie');
    expect(request.headers.has('authorization')).toBe(false);
    expect(request.headers.has('x-session-token')).toBe(false);
    return {
      kind: 'provider-identity-evidence',
      principal: { identity: {
        id: 'identity:ory:requester', kind: 'human', subject: 'requester',
        issuer: cookie === 'session=selected' ? kratosIssuer : 'https://other.example.test',
      } },
    };
  });
  const handle = createLocalMcpOAuthRoutes(authenticate);
  const path = '/__archimancy/v1/identity/oauth/login?login_challenge=fixture';
  const login = (cookie?: string) => new Request(host + path, {
    headers: { authorization: 'Bearer fixture', 'x-session-token': 'fixture', ...(cookie ? { cookie } : {}) },
  });
  expect((await handle(login()))?.status).toBe(503);
  vi.stubEnv(environment, 'http://127.0.0.1:4200');
  expect((await handle(login()))?.headers.get('location')).toContain('/sign-in?');
  expect(authenticate).not.toHaveBeenCalled();
  const unrelated = await handle(login('session=other'));
  expect(new URL(unrelated?.headers.get('location') ?? '', host).searchParams.get('returnTo')).toBe(path);
  expect(accepted).not.toHaveBeenCalled();
  const verified = await handle(login('session=selected'));
  expect(verified?.headers.get('location')).toBe('http://127.0.0.1:4400/next');
  expect(accepted).toHaveBeenCalledWith({ subject: 'requester', remember: false });
});
