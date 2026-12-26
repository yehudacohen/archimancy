/**
 * Application-owned public route configuration and neutral slug helpers.
 *
 * Public surfaces never default to framework-branded paths or leak internal
 * contract identifiers. All validation here is pure JS so browser, SSR, and
 * compiler packages share the exact same canonical normalization.
 */

export interface ApplicationPublicRoutesContract {
  /**
   * Public HTTP base path for client queries, commands, streams, actors,
   * identity, and runtime operations (for example `'/api'`).
   * Must start with `'/'`, must not be `'/'`, and must not contain framework branding.
   */
  readonly basePath?: string;
  /**
   * Default public prefix for MCP servers that do not specify an explicit `path`.
   * Defaults to `'/mcp'`, mounting server `<name>` at `'/mcp/<name>'`.
   */
  readonly mcpBasePath?: string;
  /**
   * When true (default when `basePath` is configured), public queries without
   * an explicit `publicRoute` use a deterministic opaque slug (`q_<hex>`)
   * instead of exposing internal `Contract.method` identifiers.
   */
  readonly opaqueQuerySlugs?: boolean;
  /**
   * When true (default when `basePath` is configured), external gateway
   * requests targeting legacy framework paths (`/__archimancy/*`), probes
   * (`healthz`, `readyz`), or internal endpoints (`internal/*`) return 404.
   */
  readonly hideFrameworkRoutes?: boolean;
  /**
   * Public base of the sign-in and registration pages a person opens
   * (`<path>/login`, `<path>/registration`). Defaults to `'/account'`.
   */
  readonly accountPath?: string;
  /**
   * Public base of the call-approval pages a person opens (`<path>/<id>`).
   * Defaults to `'/approvals'`.
   */
  readonly approvalsPath?: string;
}

/** The default public base of the account (sign-in and registration) pages. */
export const applicationAccountPagesPath = '/account';

/** The public bases of the pages a person opens, with their defaults. */
export function applicationPublicPagePaths(routes: ApplicationPublicRoutesContract | undefined): {
  readonly account: string;
  readonly approvals: string;
} {
  return {
    account: routes?.accountPath ?? applicationAccountPagesPath,
    approvals: routes?.approvalsPath ?? '/approvals',
  };
}

const RESERVED_FRAMEWORK_SEGMENT = /(?:^|\/)(?:__archimancy|archimancy)(?:\/|$)/iu;
const SAFE_PREFIX_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;
const SAFE_QUERY_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/u;

/** Normalizes a public base path or publication prefix (e.g. `'/api'`, `'/images'`). */
export function normalizeApplicationPublicPathPrefix(
  raw: string,
  label = 'public path prefix',
): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[?#\\\s]/u.test(trimmed)) {
    throw new Error(`Application ${label} ${JSON.stringify(raw)} must be a clean absolute URL path.`);
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`Application ${label} must not be the root path "/".`);
  }
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !SAFE_PREFIX_SEGMENT.test(segment)) {
      throw new Error(`Application ${label} ${JSON.stringify(raw)} contains an invalid path segment ${JSON.stringify(segment)}.`);
    }
  }
  const normalized = `/${segments.join('/')}`;
  if (RESERVED_FRAMEWORK_SEGMENT.test(normalized)) {
    throw new Error(`Application ${label} ${JSON.stringify(raw)} must not use a framework-branded path segment.`);
  }
  return normalized;
}

/** Validates and normalizes an explicit public query route slug (e.g. `'categories'`, `'catalog-items'`). */
export function normalizeApplicationPublicQuerySlug(
  raw: string,
  label = 'public query route',
): string {
  const normalized = raw.trim();
  if (!SAFE_QUERY_SLUG.test(normalized) || normalized === 'multiplex') {
    throw new Error(
      `Application ${label} ${JSON.stringify(raw)} must be a lowercase alphanumeric/hyphen/underscore slug (and not "multiplex").`,
    );
  }
  if (/archimancy/iu.test(normalized)) {
    throw new Error(`Application ${label} ${JSON.stringify(raw)} must not contain framework branding.`);
  }
  return normalized;
}

/** Validates and normalizes an object-store public publication mount path (e.g. `'/images'`). */
export function normalizeApplicationObjectPublicationPath(raw: string): string {
  return normalizeApplicationPublicPathPrefix(raw, 'object publicationPath');
}

/** Validates and freezes an application's `publicRoutes` configuration. */
export function normalizeApplicationPublicRoutes(
  routes: ApplicationPublicRoutesContract,
): ApplicationPublicRoutesContract {
  const basePath = routes.basePath !== undefined
    ? normalizeApplicationPublicPathPrefix(routes.basePath, 'publicRoutes.basePath')
    : undefined;
  const mcpBasePath = routes.mcpBasePath !== undefined
    ? normalizeApplicationPublicPathPrefix(routes.mcpBasePath, 'publicRoutes.mcpBasePath')
    : undefined;
  const accountPath = routes.accountPath !== undefined
    ? normalizeApplicationPublicPathPrefix(routes.accountPath, 'publicRoutes.accountPath')
    : undefined;
  const approvalsPath = routes.approvalsPath !== undefined
    ? normalizeApplicationPublicPathPrefix(routes.approvalsPath, 'publicRoutes.approvalsPath')
    : undefined;
  if (accountPath !== undefined && accountPath === approvalsPath) {
    throw new Error('Application publicRoutes.accountPath and publicRoutes.approvalsPath must differ.');
  }
  const opaqueQuerySlugs = routes.opaqueQuerySlugs ?? (basePath !== undefined ? true : undefined);
  const hideFrameworkRoutes = routes.hideFrameworkRoutes ?? (basePath !== undefined ? true : undefined);
  return Object.freeze({
    ...(basePath !== undefined ? { basePath } : {}),
    ...(mcpBasePath !== undefined ? { mcpBasePath } : {}),
    ...(opaqueQuerySlugs !== undefined ? { opaqueQuerySlugs } : {}),
    ...(hideFrameworkRoutes !== undefined ? { hideFrameworkRoutes } : {}),
    ...(accountPath !== undefined ? { accountPath } : {}),
    ...(approvalsPath !== undefined ? { approvalsPath } : {}),
  });
}

/** Deterministic browser-safe opaque slug derived from an internal query identifier. */
export function opaqueApplicationQuerySlug(queryId: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let index = 0; index < queryId.length; index += 1) {
    const code = queryId.charCodeAt(index);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + (index & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0xc2b2ae35) >>> 0;
  h2 ^= h2 >>> 16;
  return `q_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** Resolves the public route slug for a query given its internal ID, explicit slug, and app policy. */
export function resolveApplicationPublicQuerySlug(
  queryId: string,
  explicitRoute?: string,
  opaqueQuerySlugs?: boolean,
): string | undefined {
  if (explicitRoute !== undefined) return normalizeApplicationPublicQuerySlug(explicitRoute);
  if (opaqueQuerySlugs) return opaqueApplicationQuerySlug(queryId);
  return undefined;
}

/** Returns true for paths that belong strictly to internal cluster/probe boundaries and must never be publicly exposed. */
export function isApplicationInternalOnlyPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/u, '') || '/';
  if (
    normalized === '/healthz'
    || normalized === '/readyz'
    || normalized === '/live'
    || normalized === '/ready'
    || normalized === '/-/healthz'
    || normalized === '/-/readyz'
    || normalized === '/__archimancy/v1/healthz'
    || normalized === '/__archimancy/v1/readyz'
    || normalized === '/__archimancy/v1/readyz/local'
  ) {
    return true;
  }
  if (
    normalized.startsWith('/__archimancy/v1/internal/')
    || normalized === '/__archimancy/v1/internal'
    || normalized.startsWith('/__archimancy/internal/')
    || normalized === '/__archimancy/internal'
    || normalized.startsWith('/internal/')
    || normalized === '/internal'
  ) {
    return true;
  }
  return false;
}
