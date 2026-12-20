export interface ArchimancyStartNitroHandlerRoute {
  readonly route: string;
  readonly handler: string;
  readonly middleware?: boolean;
}

export function normalizeArchimancyStartPublicBasePath(publicBasePath: string | undefined): string | undefined {
  const normalized = publicBasePath?.trim().replace(/\/+$/u, '');
  return normalized ? normalized : undefined;
}

/**
 * Builds the Nitro handler mounts for a TanStack Start host.
 *
 * Always mounts `/__archimancy/v1/**` so internal health/readiness probes,
 * identity provider callbacks, and strict external 404 boundary enforcement
 * reach the generated gateway even when a custom `publicBasePath` (such as
 * `'/api'`) is configured.
 */
export function archimancyStartNitroHandlers(options: {
  readonly enableSsrMiddleware: boolean;
  readonly publicBasePath?: string;
}): ArchimancyStartNitroHandlerRoute[] {
  const normalizedBasePath = normalizeArchimancyStartPublicBasePath(options.publicBasePath);
  return [
    { route: '/**', middleware: true, handler: '.archimancy/generated/nitro-read-middleware.generated.ts' },
    ...(options.enableSsrMiddleware
      ? [{ route: '/**', middleware: true, handler: '.archimancy/generated/nitro-ssr-middleware.generated.ts' }]
      : []),
    { route: '/-/healthz', handler: '.archimancy/generated/nitro-health.generated.ts' },
    { route: '/__archimancy/v1/**', handler: '.archimancy/generated/nitro-handler.generated.ts' },
    ...(normalizedBasePath && normalizedBasePath !== '/__archimancy/v1'
      ? [{ route: `${normalizedBasePath}/**`, handler: '.archimancy/generated/nitro-handler.generated.ts' }]
      : []),
  ];
}
