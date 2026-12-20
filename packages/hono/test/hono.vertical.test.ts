import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  admitFetchRequest,
  currentArchimancyServerRequest,
} from '@archimancy/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  type ArchimancyHonoEnv,
  getArchimancyContext,
  honoArchimancyMiddleware,
} from '../src/index.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('@archimancy/server admitFetchRequest + @archimancy/hono thin adapter', () => {
  it('declares hono as an optional peerDependency and stays razor-thin', async () => {
    const manifest = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'));
    expect(manifest.sideEffects).toBe(false);
    expect(manifest.dependencies?.hono).toBeUndefined();
    expect(manifest.peerDependencies?.hono).toBeDefined();
    expect(manifest.peerDependenciesMeta?.hono?.optional).toBe(true);

    const source = await readFile(join(pkgRoot, 'src/index.ts'), 'utf8');
    expect(source.split('\n').length).toBeLessThanOrEqual(120);
  });

  it('admits Web Fetch requests via shared admitFetchRequest, forwards identity headers, and strips hop-by-hop headers', async () => {
    const capturedRequests: Request[] = [];
    const gateway = {
      async handle(request: Request): Promise<Response> {
        capturedRequests.push(request);
        return Response.json({
          ok: true,
          path: new URL(request.url).pathname,
          cookie: request.headers.get('cookie'),
          auth: request.headers.get('authorization'),
          connection: request.headers.get('connection'),
        });
      },
    };

    const incoming = new Request('https://app.example.test/dashboard', {
      headers: {
        cookie: 'session=abc123',
        authorization: 'Bearer token-1',
        connection: 'keep-alive',
      },
    });
    const admitted = admitFetchRequest(gateway, incoming);

    const response = await admitted.fetch('https://app.example.test/__archimancy/v1/queries/ListTasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: 5 }),
    });
    const payload = await response.json();
    expect(payload).toEqual({
      ok: true,
      path: '/__archimancy/v1/queries/ListTasks',
      cookie: 'session=abc123',
      auth: 'Bearer token-1',
      connection: null,
    });
    expect(capturedRequests).toHaveLength(1);

    const scopedUrl = admitted.run(() => currentArchimancyServerRequest().request.url);
    expect(scopedUrl).toBe('https://app.example.test/dashboard');

    // typecast: negative test verifying fail-closed refusal when application target is missing
    expect(() => admitFetchRequest(null as unknown as typeof gateway, incoming))
      .toThrow(/ARCHIMANCY_FETCH_ADMISSION_TARGET_REQUIRED/u);
  });

  it('mounts honoArchimancyMiddleware on Hono, exposes typed c.var.archimancy, runs AsyncLocalStorage scope, and forwards /__archimancy/v1 routes', async () => {
    const gateway = {
      async handle(request: Request): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname === '/__archimancy/v1/ping') {
          return Response.json({
            pong: true,
            principalCookie: request.headers.get('cookie'),
          });
        }
        return Response.json({ handledPath: url.pathname }, { status: 200 });
      },
    };

    const honoApp = new Hono<ArchimancyHonoEnv>();
    honoApp.use('*', honoArchimancyMiddleware(gateway));

    honoApp.get('/tasks', async (c) => {
      const admitted = c.var.archimancy;
      expect(getArchimancyContext(c)).toBe(admitted);
      // Framework-neutral AsyncLocalStorage runtime is active inside Hono routes.
      const activeRuntime = currentArchimancyServerRequest();
      expect(activeRuntime).toBe(admitted.runtime);

      const res = await admitted.fetch(new URL('/__archimancy/v1/ping', c.req.url));
      const data = await res.json();
      return c.json({ route: 'tasks', gateway: data });
    });

    const routeRes = await honoApp.request('http://127.0.0.1:3000/tasks', {
      headers: { cookie: 'archimancy_session=sess-42' },
    });
    expect(routeRes.status).toBe(200);
    expect(await routeRes.json()).toEqual({
      route: 'tasks',
      gateway: {
        pong: true,
        principalCookie: 'archimancy_session=sess-42',
      },
    });

    // Direct /__archimancy/v1/* routes forward cleanly to the admitted gateway.
    const directRes = await honoApp.request('http://127.0.0.1:3000/__archimancy/v1/ping', {
      headers: { cookie: 'archimancy_session=sess-99' },
    });
    expect(directRes.status).toBe(200);
    expect(await directRes.json()).toEqual({
      pong: true,
      principalCookie: 'archimancy_session=sess-99',
    });
  });
});
