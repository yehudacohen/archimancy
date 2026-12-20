import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { archimancyStartNitroHandlers, type ArchimancyStartNitroHandlerRoute } from '../src/nitro-handlers.js';
import { archimancyStart } from '../src/vite.js';

const capturedNitroConfigs: Array<{ readonly handlers?: readonly ArchimancyStartNitroHandlerRoute[] }> = [];

vi.mock('nitro/vite', () => ({
  nitro: (config: { readonly handlers?: readonly ArchimancyStartNitroHandlerRoute[] }) => {
    capturedNitroConfigs.push(config);
    return [{ name: 'nitro-mock' }];
  },
}));

describe('TanStack Start publicBasePath Nitro handler mounts', () => {
  beforeEach(() => {
    capturedNitroConfigs.length = 0;
  });

  it('mounts both /__archimancy/v1/** and the custom publicBasePath/** when publicBasePath is configured', async () => {
    const plugins = archimancyStart({
      application: 'src/application.ts',
      publicBasePath: '/api/',
    }).flat().filter(Boolean);

    expect(capturedNitroConfigs).toHaveLength(1);
    const handlers = capturedNitroConfigs[0]?.handlers ?? [];
    expect(handlers).toEqual(expect.arrayContaining([
      { route: '/__archimancy/v1/**', handler: '.archimancy/generated/nitro-handler.generated.ts' },
      { route: '/api/**', handler: '.archimancy/generated/nitro-handler.generated.ts' },
    ]));

    // Verify generated nitro-handler dispatches /__archimancy/v1/healthz and /api/* to gateway.handle.
    const root = await mkdtemp(join(tmpdir(), 'archimancy-start-public-base-'));
    try {
      await mkdir(join(root, '.archimancy/generated'), { recursive: true });
      await writeFile(
        join(root, '.archimancy/generated/gateway.generated.ts'),
        [
          'export const gateway = {',
          '  async handle(request) {',
          '    const { pathname } = new URL(request.url);',
          "    if (pathname === '/__archimancy/v1/healthz') return Response.json({ live: true });",
          "    if (pathname === '/api/queries/sample') return Response.json({ ok: true });",
          "    return Response.json({ error: 'not_found' }, { status: 404 });",
          '  },',
          '};',
          '',
        ].join('\n'),
      );
      await writeFile(
        join(root, '.archimancy/generated/gateway.generated.js'),
        await readFile(join(root, '.archimancy/generated/gateway.generated.ts'), 'utf8'),
      );
      const adapter = plugins.find((plugin) => plugin && typeof plugin === 'object' && Reflect.get(plugin, 'name') === '@archimancy/tanstack-start-fetch-adapter');
      const hook = adapter && typeof adapter === 'object' ? Reflect.get(adapter, 'configResolved') : undefined;
      expect(hook).toBeTypeOf('function');
      await hook.call(adapter, { root });

      const handlerSource = await readFile(join(root, '.archimancy/generated/nitro-handler.generated.ts'), 'utf8');
      expect(handlerSource).toContain("import { gateway } from './gateway.generated.js';");
      expect(handlerSource).toContain('gateway.handle(event.req)');

      const pluginSource = await readFile(join(root, '.archimancy/generated/nitro-plugin.generated.ts'), 'utf8');
      expect(pluginSource).toContain('basePath: "/api"');

      // static-import-exception: loads the temporary fixture module emitted during the test.
      const gatewayModule: unknown = await import(pathToFileURL(join(root, '.archimancy/generated/gateway.generated.js')).href);
      const gateway = gatewayModule && typeof gatewayModule === 'object' ? Reflect.get(gatewayModule, 'gateway') : undefined;
      const handle = gateway && typeof gateway === 'object' ? Reflect.get(gateway, 'handle') : undefined;
      expect(handle).toBeTypeOf('function');

      const healthResponse: Response = await handle.call(gateway, new Request('http://127.0.0.1:3000/__archimancy/v1/healthz'));
      expect(healthResponse.status).toBe(200);
      expect(await healthResponse.json()).toEqual({ live: true });

      const apiResponse: Response = await handle.call(gateway, new Request('http://127.0.0.1:3000/api/queries/sample'));
      expect(apiResponse.status).toBe(200);
      expect(await apiResponse.json()).toEqual({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('mounts /__archimancy/v1/** once without duplicates when publicBasePath is omitted or default', () => {
    const defaultRoutes = archimancyStartNitroHandlers({ enableSsrMiddleware: true })
      .filter((entry) => entry.handler === '.archimancy/generated/nitro-handler.generated.ts')
      .map((entry) => entry.route);
    expect(defaultRoutes).toEqual(['/__archimancy/v1/**']);

    const explicitDefaultRoutes = archimancyStartNitroHandlers({ enableSsrMiddleware: true, publicBasePath: '/__archimancy/v1/' })
      .filter((entry) => entry.handler === '.archimancy/generated/nitro-handler.generated.ts')
      .map((entry) => entry.route);
    expect(explicitDefaultRoutes).toEqual(['/__archimancy/v1/**']);

    const rootSlashRoutes = archimancyStartNitroHandlers({ enableSsrMiddleware: true, publicBasePath: '/' })
      .filter((entry) => entry.handler === '.archimancy/generated/nitro-handler.generated.ts')
      .map((entry) => entry.route);
    expect(rootSlashRoutes).toEqual(['/__archimancy/v1/**']);
  });

  it('stores Nitro request base paths on a shared globalThis symbol slot so chunk splits resolve loadApplicationIdentitySession against custom basePath', async () => {
    const request = new Request('https://example.test/account');
    const seenUrls: string[] = [];
    vi.doMock('nitro/context', () => ({ useRequest: () => request }));
    try {
      // static-import-exception: loads server module after mocking nitro/context for this isolated test.
      const { installArchimancyNitroRequestRuntime, loadApplicationIdentitySession } = await import('../src/server.js');
      const dispose = installArchimancyNitroRequestRuntime({
        basePath: '/api',
        gateway: {
          handle(req: Request) {
            seenUrls.push(new URL(req.url).pathname);
            if (new URL(req.url).pathname === '/api/identity/session') {
              return Response.json({
                protocol: 'archimancy.identityHttp/v1alpha1',
                authenticated: false,
                provider: 'ory',
                subject: null,
              });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
          },
        },
      });
      try {
        const session = await loadApplicationIdentitySession();
        expect(session.authenticated).toBe(false);
        expect(seenUrls).toEqual(['/api/identity/session']);
        const sharedBasePaths = Reflect.get(
          globalThis,
          Symbol.for('@archimancy/tanstack-start/nitro-request-base-paths'),
        );
        expect(sharedBasePaths).toBeInstanceOf(WeakMap);
        if (sharedBasePaths instanceof WeakMap) {
          expect(sharedBasePaths.get(request)).toBe('/api');
        }
      } finally {
        dispose();
      }
    } finally {
      vi.doUnmock('nitro/context');
    }
  });
});
