import { archimancyVite, type ArchimancyViteOptions, localWebBuildPublicationDirectory } from '@archimancy/vite';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { nitro } from 'nitro/vite';
import type { PluginOption } from 'vite';
import { archimancyDevelopmentApplicationOrigin } from './development-origin.js';
import { nitroServerExternalPatterns } from './nitro-externals.js';
import { archimancyStartNitroHandlers, normalizeArchimancyStartPublicBasePath } from './nitro-handlers.js';
import { createNitroNodeHttpKeepAliveIntegration } from './nitro-keepalive.js';

export interface ArchimancyStartViteOptions extends Omit<
  ArchimancyViteOptions,
  'browserAdapterModule' | 'serverArtifact'
> {
  /** Compress dynamic `text/html` SSR responses (>= 1 KiB) with `br`/`gzip`. Defaults to `true`. */
  readonly ssrCompression?: boolean;
  /** Emit `Server-Timing: ssr;dur=<ms>` on dynamic `text/html` SSR responses. Defaults to `true`. */
  readonly ssrServerTiming?: boolean;
  /** Optional public base path for client routes (e.g. `'/api'`). Also auto-read from generated public routes. */
  readonly publicBasePath?: string;
}

/**
 * Thin TanStack Start adapter over the framework-neutral Archimancy Vite plugin.
 * Nitro owns Start hosting; graph discovery, facades, dependency zones, and
 * immutable artifact metadata remain in @archimancy/vite.
 */
export function archimancyStart(options: ArchimancyStartViteOptions = {}): PluginOption[] {
  const { developmentApplicationOrigin, ssrCompression = true, ssrServerTiming = true, publicBasePath: configuredPublicBasePath, ...viteOptions } = options;
  const normalizedConfiguredBasePath = normalizeArchimancyStartPublicBasePath(configuredPublicBasePath);
  const enableSsrMiddleware = ssrCompression !== false || ssrServerTiming !== false;
  const publication = localWebBuildPublicationDirectory();
  const output = publication ? resolve(publication, '.output') : '.output';
  let root = process.cwd();
  let developmentServer = false;
  // Only a development server forwards; builds always embed the application's gateway.
  const forwardedOrigin = () => {
    // @environment user ARCHIMANCY_DEV_APPLICATION_ORIGIN
    const value = developmentApplicationOrigin ?? process.env.ARCHIMANCY_DEV_APPLICATION_ORIGIN;
    return developmentServer && value?.trim() ? archimancyDevelopmentApplicationOrigin(value.trim()) : undefined;
  };
  const generatedHandler = () => resolve(root, '.archimancy/generated/nitro-handler.generated.ts');
  const generatedHealthHandler = () => resolve(root, '.archimancy/generated/nitro-health.generated.ts');
  const generatedSsrMiddleware = () => resolve(root, '.archimancy/generated/nitro-ssr-middleware.generated.ts');
  const generatedPlugin = () => resolve(root, '.archimancy/generated/nitro-plugin.generated.ts');
  const writeGeneratedAdapters = async () => {
    const handlerPath = generatedHandler();
    await mkdir(dirname(handlerPath), { recursive: true });
    const forwarding = forwardedOrigin();
    if (forwarding) {
      // The embedded gateway is generated but never imported: the running
      // application owns runtime, data and providers; this server owns the UI.
      const hasRoutes = await access(resolve(root, '.archimancy/generated/http-routing.generated.ts'))
        .then(() => true, () => false);
      await writeFile(resolve(root, '.archimancy/generated/forwarding-gateway.generated.ts'), [
        "import { createArchimancyForwardingGateway } from '@archimancy/tanstack-start/server';",
        hasRoutes
          ? "export { hasApplicationHttpRoute } from './http-routing.generated.js';"
          : 'export const hasApplicationHttpRoute = (_path: string) => false;',
        `export const gateway = createArchimancyForwardingGateway({ origin: ${JSON.stringify(forwarding)} });`,
        '',
      ].join('\n'));
    }
    const gatewayModule = forwarding ? './forwarding-gateway.generated.js' : './gateway.generated.js';
    const hasGateway = forwarding !== undefined || await access(resolve(root, '.archimancy/generated/gateway.generated.ts'))
      .then(() => true, () => false);
    const detectedBasePath = await readFile(resolve(root, '.archimancy/generated/public-routes.generated.json'), 'utf8')
      .then((raw) => {
        const parsed: unknown = JSON.parse(raw);
        const basePath = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'basePath') : undefined;
        return typeof basePath === 'string' && basePath.startsWith('/') ? basePath.replace(/\/+$/u, '') : undefined;
      }, () => undefined);
    const effectiveBasePath = normalizedConfiguredBasePath ?? detectedBasePath ?? '/__archimancy/v1';
    await writeFile(handlerPath, hasGateway
      ? [
          "import { defineEventHandler } from 'nitro/h3';",
          `import { gateway } from '${gatewayModule}';`,
          'export default defineEventHandler((event) => gateway.handle(event.req));',
          '',
        ].join('\n')
      : [
          "import { defineEventHandler } from 'nitro/h3';",
          "export default defineEventHandler(() => new Response('Not Found', { status: 404 }));",
          '',
        ].join('\n'));
    await writeFile(resolve(root, '.archimancy/generated/nitro-read-middleware.generated.ts'), hasGateway
      ? [
          "import { defineEventHandler } from 'nitro/h3';",
          `import { gateway, hasApplicationHttpRoute } from '${gatewayModule}';`,
          'export default defineEventHandler((event) => hasApplicationHttpRoute(new URL(event.req.url).pathname) ? gateway.handle(event.req) : undefined);',
          '',
        ].join('\n')
      : "import { defineEventHandler } from 'nitro/h3';\nexport default defineEventHandler(() => undefined);\n");
    await writeFile(generatedHealthHandler(), [
      "import { defineEventHandler } from 'nitro/h3';",
      ...(hasGateway
        ? [
            `import { gateway } from '${gatewayModule}';`,
            '// Importing the generated gateway makes readiness fail closed when a',
            '// runtime dependency cannot hydrate, without dispatching a domain request.',
            'void gateway;',
          ]
        : []),
      "export default defineEventHandler(() => ({ ok: true, component: 'web' }));",
      '',
    ].join('\n'));
    await writeFile(generatedSsrMiddleware(), enableSsrMiddleware
      ? [
          "import { defineMiddleware } from 'nitro/h3';",
          "import { handleArchimancySsrResponse } from '@archimancy/tanstack-start/server';",
          `export default defineMiddleware((event, next) => handleArchimancySsrResponse(event.req, next, { compress: ${JSON.stringify(ssrCompression !== false)}, serverTiming: ${JSON.stringify(ssrServerTiming !== false)} }));`,
          '',
        ].join('\n')
      : "import { defineMiddleware } from 'nitro/h3';\nexport default defineMiddleware((_event, next) => next());\n");
    await writeFile(generatedPlugin(), hasGateway
      ? [
          "import { installArchimancyNitroRequestRuntime } from '@archimancy/tanstack-start/server';",
          `import { gateway } from '${gatewayModule}';`,
          `export default () => installArchimancyNitroRequestRuntime({ gateway, basePath: ${JSON.stringify(effectiveBasePath)} });`,
          '',
        ].join('\n')
      : 'export default () => undefined;\n');
  };
  const applicationPlugin = archimancyVite({
      ...viteOptions,
      ...(developmentApplicationOrigin !== undefined ? { developmentApplicationOrigin } : {}),
      // TanStack Start is React-specific. Install the adapter through the
      // generated facade so application authors never need a magic side-effect
      // import while @archimancy/vite remains framework neutral.
      browserAdapterModule: '@archimancy/react',
      serverArtifact: { outputDirectory: output, entrypoint: 'server/index.mjs' },
    });
  const fetchAdapter = {
      name: '@archimancy/tanstack-start-fetch-adapter',
      enforce: 'pre',
      config(_config, environment) {
        developmentServer = environment.command === 'serve';
      },
      async configResolved(config) {
        root = config.root;
        await writeGeneratedAdapters();
      },
      async buildStart() {
        await writeGeneratedAdapters();
      },
    } satisfies Exclude<PluginOption, false | null | undefined | readonly PluginOption[]>;
  const keepAlive = createNitroNodeHttpKeepAliveIntegration();
  const nitroPlugins = nitro({
    ...(publication ? { output: { dir: output, serverDir: resolve(output, 'server'), publicDir: resolve(output, 'public') } } : {}),
    compressPublicAssets: { gzip: true, brotli: true },
    routeRules: {
      '/assets/**': {
        headers: {
          'cache-control': 'public, max-age=31536000, immutable',
        },
      },
    },
    // Native provider bindings must remain runtime dependencies. Nitro's
    // nested server build does not inherit the outer Vite SSR external list.
    rollupConfig: {
      external: [...nitroServerExternalPatterns],
      plugins: [keepAlive.plugin],
    },
    hooks: keepAlive.hooks,
    experimental: { asyncContext: true },
    plugins: ['.archimancy/generated/nitro-plugin.generated.ts'],
    handlers: archimancyStartNitroHandlers({
      enableSsrMiddleware,
      ...(normalizedConfiguredBasePath ? { publicBasePath: normalizedConfiguredBasePath } : {}),
    }),
  });
  return [
    // Both framework-owned generators must finish their buildStart hooks before
    // Nitro resolves the generated handler and plugin. Putting Nitro first can
    // expose the Start shell while gateway.generated.js is still absent, making
    // the first pod start return 500 for every Archimancy route.
    applicationPlugin,
    fetchAdapter,
    ...nitroPlugins,
  ];
}
