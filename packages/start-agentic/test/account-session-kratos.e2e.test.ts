import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import {
  ApplicationIdentityClientError,
  applicationIdentityTransitionInput,
  createApplicationIdentityClient,
} from '@archimancy/identity/client';
import { createApplicationIdentitySessionHandler } from '@archimancy/identity/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authenticateAgenticProfileRequest,
  handleAgenticProfileIdentityRequest,
} from '../src/identity-runtime.js';

// The agentic account session against a real Kratos: the browser form, the
// runtime's identity routes and the provider's self-service flows. Opt in
// with ARCHIMANCY_KRATOS_E2E=1; it needs Docker and the pinned Kratos image.
const kratosImage = 'oryd/kratos:v26.2.0';
const enabled = process.env.ARCHIMANCY_KRATOS_E2E === '1';

const identitySchema = {
  $id: 'https://schemas.archimancy.test/account-session',
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    traits: {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email', title: 'Email address',
          'ory.sh/kratos': { credentials: { password: { identifier: true } } } },
        nickname: { type: 'string', title: 'Nickname', maxLength: 40 },
        termsAccepted: { type: 'boolean', const: true, title: 'I accept the terms' },
      },
      required: ['email', 'termsAccepted'],
      additionalProperties: false,
    },
  },
};

describe.skipIf(!enabled)('agentic account session on a real Kratos', () => {
  let root: string;
  let container: string | undefined;
  let server: Server;
  let origin: string;
  let script: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'archimancy-account-session-'));
    const [publicPort, adminPort, appPort] = await availablePorts(3);
    const publicUrl = `http://127.0.0.1:${publicPort}/`;
    const adminUrl = `http://127.0.0.1:${adminPort}/`;
    origin = `http://127.0.0.1:${appPort}`;
    await writeFile(join(root, 'identity.schema.json'), JSON.stringify(identitySchema));
    await writeFile(join(root, 'kratos.json'), JSON.stringify({
      dsn: 'memory',
      serve: { public: { base_url: publicUrl }, admin: { base_url: adminUrl } },
      selfservice: {
        default_browser_return_url: `${origin}/`,
        allowed_return_urls: [`${origin}/`],
        methods: { password: { enabled: true, config: { haveibeenpwned_enabled: false } } },
        flows: {
          login: { ui_url: `${origin}/` },
          registration: { ui_url: `${origin}/?mode=register`, after: { password: { hooks: [{ hook: 'session' }] } } },
          error: { ui_url: `${origin}/error` },
        },
      },
      identity: { default_schema_id: 'default', schemas: [{ id: 'default', url: 'file:///etc/config/identity.schema.json' }] },
      courier: { smtp: { connection_uri: 'smtp://unused:unused@127.0.0.1:1/?disable_starttls=true' } },
      secrets: { cookie: [randomBytes(32).toString('hex')], cipher: [randomBytes(16).toString('hex')] },
      log: { level: 'error', leak_sensitive_values: false },
    }));
    container = execFileSync('docker', ['run', '-d', '--rm', '--name', `archimancy-account-session-${randomUUID().slice(0, 8)}`,
      '-p', `127.0.0.1:${publicPort}:4433`, '-p', `127.0.0.1:${adminPort}:4434`, '-v', `${root}:/etc/config:ro`,
      kratosImage, 'serve', '-c', '/etc/config/kratos.json', '--dev', '--watch-courier=false'], { encoding: 'utf8' }).trim();
    await waitUntilReady(`${adminUrl}health/ready`);

    process.env.ARCHIMANCY_APPLICATION_NAME = 'account-session';
    process.env.ARCHIMANCY_ORY_KRATOS_PUBLIC_URL = publicUrl;
    process.env.ARCHIMANCY_ORY_KRATOS_ADMIN_URL = adminUrl;
    process.env.ARCHIMANCY_ORY_KRATOS_ISSUER = publicUrl.replace(/\/$/u, '');
    const session = createApplicationIdentitySessionHandler({
      authenticate: request => authenticateAgenticProfileRequest(request, 'starter'),
    });
    const bundle = await build({
      entryPoints: [resolve('packages/start-agentic/test/fixtures/account-session.tsx')],
      bundle: true, write: false, platform: 'browser', format: 'iife',
      alias: {
        '@archimancy/identity/client': resolve('packages/identity/src/client.ts'),
        '@archimancy/react/identity': resolve('packages/react/src/identity.ts'),
      },
      define: { 'process.env.NODE_ENV': '"development"' },
    });
    script = bundle.outputFiles[0]?.text ?? '';
    if (!script) throw new Error('Missing account session fixture bundle');
    server = createServer((request, response) => {
      void serve(request, response, async (fetchRequest) => {
        const url = new URL(fetchRequest.url);
        if (url.pathname === '/__archimancy/v1/identity/session' && fetchRequest.method === 'GET') return session(fetchRequest);
        if (url.pathname.startsWith('/__archimancy/v1/identity/')) return handleAgenticProfileIdentityRequest(fetchRequest, 'starter');
        return new Response(`<!doctype html><html><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`,
          { headers: { 'content-type': 'text/html; charset=utf-8' } });
      });
    });
    await new Promise<void>(done => server.listen(appPort, '127.0.0.1', done));
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>(done => (server ? server.close(() => done()) : done()));
    if (container) execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('reports a missing required trait on its field and a duplicate account on the step', async () => {
    const client = createApplicationIdentityClient({ baseUrl: `${origin}/__archimancy/v1/identity`, fetch: cookieJarFetch() });
    const flow = await client.beginFlow('register');
    expect(flow.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'traits.email', kind: 'trait', type: 'email', required: true, label: 'Email address' }),
      expect.objectContaining({ key: 'traits.termsAccepted', kind: 'trait', type: 'boolean', required: true, label: 'I accept the terms' }),
      expect.objectContaining({ key: 'traits.nickname', kind: 'trait', required: false }),
      expect.objectContaining({ key: 'password', kind: 'password', required: true }),
    ]));
    const email = `person-${randomUUID()}@example.test`;
    const password = strongPassword();
    const missing = await client.transitionFlow(flow.id, 'password',
      applicationIdentityTransitionInput(flow.fields ?? [], { 'traits.email': email, password })).catch(error => error);
    expect(missing).toBeInstanceOf(ApplicationIdentityClientError);
    expect(missing).toMatchObject({ code: 'invalid_request', status: 400 });
    expect(missing.messages).toEqual([expect.objectContaining({ severity: 'error', field: 'traits.termsAccepted' })]);

    await expect(client.transitionFlow(flow.id, 'password', applicationIdentityTransitionInput(flow.fields ?? [],
      { 'traits.email': email, 'traits.termsAccepted': true, password }))).resolves.toMatchObject({ kind: 'flow', state: 'complete' });

    const other = createApplicationIdentityClient({ baseUrl: `${origin}/__archimancy/v1/identity`, fetch: cookieJarFetch() });
    const again = await other.beginFlow('register');
    const duplicate = await other.transitionFlow(again.id, 'password', applicationIdentityTransitionInput(again.fields ?? [],
      { 'traits.email': email, 'traits.termsAccepted': true, password })).catch(error => error);
    expect(duplicate).toMatchObject({ code: 'invalid_request', status: 400 });
    expect(duplicate.message).toMatch(/exists already/u);
    expect(duplicate.messages.some((message: { field?: string }) => message.field === undefined)).toBe(true);
  });

  it('registers through the schema form, signs out, refuses a wrong password and signs back in', async () => {
    const browser = await chromium.launch({ ...(process.env.ARCHIMANCY_TEST_CHROMIUM_PATH ? { executablePath: process.env.ARCHIMANCY_TEST_CHROMIUM_PATH } : {}) });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const email = `person-${randomUUID()}@example.test`;
      const password = strongPassword();

      await page.goto(`${origin}/?mode=register`);
      const terms = page.getByLabel('I accept the terms');
      await expect.poll(() => terms.count(), { timeout: 15_000 }).toBe(1);
      expect(await page.getByLabel('Nickname').count()).toBe(0);
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password').fill('short');
      await terms.check();
      await page.getByRole('button', { name: 'Sign up' }).click();
      await expect.poll(() => page.getByLabel('Password').getAttribute('aria-invalid')).toBe('true');
      expect(page.url()).toBe(`${origin}/?mode=register`);

      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign up' }).click();
      await page.waitForURL(`${origin}/signed-in`);
      await expect.poll(() => page.getByText('Signed in', { exact: true }).count()).toBe(1);

      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL(`${origin}/sign-in`);
      // Signed out for real: the provider no longer knows the session.
      await expect.poll(() => page.getByRole('button', { name: 'Sign in' }).count(), { timeout: 15_000 }).toBe(1);
      await page.getByLabel('Email').click();
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(`${password}-wrong`);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect.poll(() => page.getByRole('alert').innerText()).toMatch(/credentials are invalid/u);
      expect(page.url()).toBe(`${origin}/sign-in`);

      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL(`${origin}/signed-in`);
      await expect.poll(() => page.getByText('Signed in', { exact: true }).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90_000);
});

function strongPassword(): string {
  return `A8!${randomBytes(18).toString('base64url')}`;
}

function cookieJarFetch(): typeof globalThis.fetch {
  const jar = new Map<string, string>();
  return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await fetch(input, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const separator = pair.indexOf('=');
      if (separator > 0) jar.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
    }
    return response;
  }, { preconnect() {} });
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  handle: (request: Request) => Promise<Response>,
): Promise<void> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    }
    const body = chunks.length > 0 && request.method !== 'GET' && request.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
    const result = await handle(new Request(new URL(request.url ?? '/', `http://${request.headers.host}`), {
      method: request.method ?? 'GET', headers, ...(body ? { body } : {}),
    }));
    const outgoing: Record<string, string | string[]> = {};
    result.headers.forEach((value, name) => { if (name !== 'set-cookie') outgoing[name] = value; });
    const cookies = result.headers.getSetCookie();
    if (cookies.length > 0) outgoing['set-cookie'] = cookies;
    response.writeHead(result.status, outgoing);
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain' });
    response.end(error instanceof Error ? error.message : 'fixture failure');
  }
}

async function availablePorts(count: number): Promise<number[]> {
  const ports = new Set<number>();
  while (ports.size < count) {
    ports.add(await new Promise<number>((done, fail) => {
      const probe = createNetServer();
      probe.once('error', fail);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => (address && typeof address === 'object' ? done(address.port) : fail(new Error('No port'))));
      });
    }));
  }
  return [...ports];
}

async function waitUntilReady(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return; } catch { /* starting */ }
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error(`Kratos did not become ready at ${url}.`);
}
