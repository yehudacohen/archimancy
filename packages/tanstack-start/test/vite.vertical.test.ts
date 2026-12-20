import { ApplicationCommandClient, ApplicationQueryClient } from '@archimancy/client';
import { runWithArchimancyServerRequest } from '@archimancy/server';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  installArchimancyNitroRequestRuntime,
  loadApplicationIdentitySession,
} from '../src/server.js';
import { nitroServerExternalPatterns } from '../src/nitro-externals.js';
import { archimancyStart } from '../src/vite.js';

describe('TanStack Start Vite adapter', () => {
  it('is a thin Nitro host around the framework-neutral Vite plugin', () => {
    const plugins = archimancyStart({ application: 'src/application.ts' }).flat().filter(Boolean);
    expect(plugins.some((plugin) => pluginName(plugin) === '@archimancy/vite')).toBe(true);
    expect(plugins.some((plugin) => pluginName(plugin).includes('nitro'))).toBe(true);
    expect(plugins.findIndex((plugin) => pluginName(plugin) === '@archimancy/vite')).toBeLessThan(
      plugins.findIndex((plugin) => pluginName(plugin).includes('nitro')),
    );
    expect(plugins.findIndex((plugin) => pluginName(plugin) === '@archimancy/tanstack-start-fetch-adapter')).toBeLessThan(
      plugins.findIndex((plugin) => pluginName(plugin).includes('nitro')),
    );
  });

  it('generates a fail-closed health handler alongside the gateway adapter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-start-health-'));
    try {
      await mkdir(join(root, '.archimancy/generated'), { recursive: true });
      await writeFile(join(root, '.archimancy/generated/gateway.generated.ts'), 'export const gateway = {};\n');
      const plugins = archimancyStart({ application: 'src/application.ts' }).flat().filter(Boolean);
      const adapter = plugins.find((plugin) => pluginName(plugin) === '@archimancy/tanstack-start-fetch-adapter');
      expect(adapter).toBeDefined();
      const hook = adapter && typeof adapter === 'object' ? Reflect.get(adapter, 'configResolved') : undefined;
      expect(hook).toBeTypeOf('function');
      await hook.call(adapter, { root });
      const health = await readFile(join(root, '.archimancy/generated/nitro-health.generated.ts'), 'utf8');
      expect(health).toContain("import { gateway } from './gateway.generated.js';");
      expect(health).toContain("component: 'web'");
      const reads = await readFile(join(root, '.archimancy/generated/nitro-read-middleware.generated.ts'), 'utf8');
      expect(reads).toContain('gateway, hasApplicationHttpRoute');
      expect(reads).toContain('hasApplicationHttpRoute(new URL(event.req.url).pathname)');
      expect(reads).toContain('gateway.handle(event.req) : undefined');
      const ssr = await readFile(join(root, '.archimancy/generated/nitro-ssr-middleware.generated.ts'), 'utf8');
      expect(ssr).toContain('defineMiddleware');
      expect(ssr).toContain('handleArchimancySsrResponse(event.req, next, { compress: true, serverTiming: true })');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('allows opting out of dynamic SSR compression and Server-Timing middleware', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-start-ssr-optout-'));
    try {
      const plugins = archimancyStart({
        application: 'src/application.ts',
        ssrCompression: false,
        ssrServerTiming: false,
      }).flat().filter(Boolean);
      const adapter = plugins.find((plugin) => pluginName(plugin) === '@archimancy/tanstack-start-fetch-adapter');
      const hook = adapter && typeof adapter === 'object' ? Reflect.get(adapter, 'configResolved') : undefined;
      expect(hook).toBeTypeOf('function');
      await hook.call(adapter, { root });
      const ssr = await readFile(join(root, '.archimancy/generated/nitro-ssr-middleware.generated.ts'), 'utf8');
      expect(ssr).not.toContain('handleArchimancySsrResponse');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps hosted applications without an HTTP gateway healthy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-start-health-'));
    try {
      const plugins = archimancyStart({ application: 'src/application.ts' }).flat().filter(Boolean);
      const adapter = plugins.find((plugin) => pluginName(plugin) === '@archimancy/tanstack-start-fetch-adapter');
      const hook = adapter && typeof adapter === 'object' ? Reflect.get(adapter, 'configResolved') : undefined;
      expect(hook).toBeTypeOf('function');
      await hook.call(adapter, { root });
      const health = await readFile(join(root, '.archimancy/generated/nitro-health.generated.ts'), 'utf8');
      const handler = await readFile(join(root, '.archimancy/generated/nitro-handler.generated.ts'), 'utf8');
      const plugin = await readFile(join(root, '.archimancy/generated/nitro-plugin.generated.ts'), 'utf8');
      expect(health).not.toContain('gateway.generated.js');
      expect(health).toContain("component: 'web'");
      expect(handler).toContain("new Response('Not Found', { status: 404 })");
      expect(plugin).toBe('export default () => undefined;\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not require the optional fetch.preconnect optimization', () => {
    expect(typeof Reflect.get(globalThis.fetch, 'preconnect')).not.toBe('function');
    expect(ApplicationQueryClient).toBeTypeOf('function');
    expect(ApplicationCommandClient).toBeTypeOf('function');
    expect(installArchimancyNitroRequestRuntime).toBeTypeOf('function');
    expect(vi.isMockFunction(globalThis.fetch)).toBe(false);
  });

  it('loads the SSR identity snapshot through the request-scoped gateway transport', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://application.test/__archimancy/v1/identity/session');
      return Response.json({
        protocol: 'archimancy.identityHttp/v1alpha1',
        kind: 'session',
        authenticated: false,
        assurance: [],
      });
    });
    const fetch = Object.assign(request, { preconnect: vi.fn() });
    const inbound = new Request('https://application.test/workspaces', {
      headers: { cookie: 'application_session=opaque' },
    });

    const session = await runWithArchimancyServerRequest({
      request: inbound,
      fetch,
      // The transport clients are inert in this identity-only adapter test.
      // typecast: no query call is admitted by the identity snapshot operation.
      queryClient: {} as ApplicationQueryClient,
      // typecast: no command is admitted by the identity snapshot operation.
      commandClient: {} as ApplicationCommandClient,
    }, () => loadApplicationIdentitySession());

    expect(session.authenticated).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps native rivetkit runtime facades external in Nitro server builds', () => {
    const isExternal = (specifier: string) =>
      nitroServerExternalPatterns.some((pattern) => pattern.test(specifier));
    expect(isExternal('rivetkit')).toBe(true);
    expect(isExternal('rivetkit/client')).toBe(true);
    expect(isExternal('rivetkit/db')).toBe(true);
    expect(isExternal('rivetkit/workflow')).toBe(true);
    expect(isExternal('@rivetkit/rivetkit-napi')).toBe(true);
    expect(isExternal('@rivetkit/rivetkit-wasm')).toBe(true);
    expect(isExternal('rivetkit-unrelated')).toBe(false);
    expect(isExternal('@archimancy/runtime-rivet')).toBe(false);
  });
});

function pluginName(value: unknown): string {
  return value && typeof value === 'object' ? String(Reflect.get(value, 'name') ?? '') : '';
}
