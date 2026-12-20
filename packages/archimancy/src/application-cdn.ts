/**
 * Declarative CDN capability and runtime contract for Archimancy applications.
 *
 * Applications depend on the provider-neutral `ApplicationCdnContext` surface
 * (`invalidatePaths`, `publicOrigin`, `assetUrl`). Local development and tests
 * default to a transparent no-op provider so same-origin paths behave identically
 * across local, staging, and production without conditional app code.
 */

export interface ApplicationCdnInvalidationResult {
  /** True when an external CDN accepted the invalidation; false for local no-op or non-blocking fallback. */
  readonly invalidated: boolean;
  readonly paths: readonly string[];
  readonly invalidationId?: string;
  readonly provider: 'local' | 'aws-cloudfront' | (string & {});
}

export interface ApplicationCdnRuntime {
  readonly provider: 'local' | 'aws-cloudfront' | (string & {});
  readonly publicOrigin?: string | undefined;
  invalidatePaths(paths: readonly string[]): Promise<ApplicationCdnInvalidationResult>;
  assetUrl(path: string): string;
}

export interface ApplicationCdnContext {
  readonly publicOrigin?: string | undefined;
  invalidatePaths(paths: readonly string[]): Promise<ApplicationCdnInvalidationResult>;
  assetUrl(path: string): string;
}

export type ApplicationCdnViewerAccessPolicy =
  | { readonly mode: 'public' }
  | {
      readonly mode: 'ip-allowlist';
      /** IPv4 or IPv6 CIDR ranges permitted to view the distribution. */
      readonly cidrs: readonly string[];
      /** Enforcement layer: AWS WAFv2 IP Set (default) or lightweight CloudFront Function. */
      readonly enforcement?: 'waf' | 'function';
    }
  | {
      readonly mode: 'access-token';
      /** Secret name holding the shared staging access token (projected/fetched out-of-band; never embedded in code). */
      readonly tokenSecretName: string;
      /** Optional HTTP header checked by the viewer-request CloudFront Function (default: `x-archimancy-access-token`). */
      readonly headerName?: string;
      /** Optional cookie checked by the viewer-request CloudFront Function (default: `archimancy_preview_access`). */
      readonly cookieName?: string;
      /** When true, also accepts HTTP Basic Auth password matching the token for browser convenience. */
      readonly allowBasicAuth?: boolean;
    };

export interface ApplicationLocalCdnOptions {
  readonly publicOrigin?: string;
  /** Optional deterministic observer invoked with normalized paths on each `invalidatePaths` call. */
  readonly onInvalidate?: (paths: readonly string[]) => void;
}

export interface ApplicationObjectPublicationInvalidationOptions {
  readonly store: string;
  readonly publicationId: string;
  readonly basePath?: string;
  readonly cdn?: ApplicationCdnRuntime;
  /** Non-blocking error observer so transient CDN failures never fail closed-DB revocation. */
  readonly onError?: (error: unknown, path: string) => void;
}

export type ApplicationCdnRuntimeResolver = () => ApplicationCdnRuntime | undefined;

const MAX_INVALIDATION_PATHS = 3_000;
const STORE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/u;
const PUBLICATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,160}$/u;

const defaultLocalCdnRuntime: ApplicationCdnRuntime = createLocalNoopCdnRuntime();
const cdnRuntimeResolvers: ApplicationCdnRuntimeResolver[] = [];
let cdnRuntimeFactory: ApplicationCdnRuntimeResolver | undefined;

/** Validates and normalizes an optional HTTP(S) public origin (stripping trailing slashes). */
export function normalizeApplicationCdnOrigin(origin: string | undefined): string | undefined {
  if (origin === undefined) return undefined;
  const trimmed = origin.trim();
  if (!trimmed) throw new Error('Application CDN publicOrigin must not be empty when provided.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause) {
    throw new Error(`Application CDN publicOrigin ${JSON.stringify(origin)} must be a valid http(s) URL.`, { cause });
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('Application CDN publicOrigin must be an http(s) URL without embedded credentials.');
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error('Application CDN publicOrigin must be an origin without path, query, or fragment.');
  }
  return parsed.origin;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Validates and deduplicates CDN invalidation paths (leading `/`, no traversal or control bytes). */
export function normalizeApplicationCdnPaths(paths: readonly string[]): readonly string[] {
  if (!Array.isArray(paths)) {
    throw new Error('Application CDN invalidatePaths requires an array of paths.');
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== 'string') {
      throw new Error('Application CDN invalidation path must be a string.');
    }
    const path = raw.trim();
    if (!path.startsWith('/') || path.length > 1_024) {
      throw new Error(`Application CDN invalidation path ${JSON.stringify(raw)} must start with "/" and be at most 1024 characters.`);
    }
    if (/\s/u.test(path) || hasControlCharacter(path) || path.includes('..') || path.includes('\\')) {
      throw new Error(`Application CDN invalidation path ${JSON.stringify(raw)} contains unsafe characters.`);
    }
    if (!seen.has(path)) {
      seen.add(path);
      normalized.push(path);
    }
  }
  if (normalized.length > MAX_INVALIDATION_PATHS) {
    throw new Error(`Application CDN invalidatePaths supports at most ${MAX_INVALIDATION_PATHS} unique paths per call.`);
  }
  return Object.freeze(normalized);
}

/** Resolves a same-origin or CDN-prefixed asset URL from a validated root-relative path. */
export function resolveApplicationCdnAssetUrl(path: string, publicOrigin?: string): string {
  const normalized = path.trim();
  if (!normalized.startsWith('/') || hasControlCharacter(normalized) || normalized.includes('..') || normalized.includes('\\')) {
    throw new Error(`Application CDN assetUrl path ${JSON.stringify(path)} must be a safe root-relative path starting with "/".`);
  }
  const origin = normalizeApplicationCdnOrigin(publicOrigin);
  return origin ? `${origin}${normalized}` : normalized;
}

/** Deterministic same-origin publication path served by the ObjectStorage gateway. */
export function applicationObjectPublicationCdnPath(
  storeName: string,
  publicationId: string,
  basePath = '/__archimancy/v1',
  publicationPath?: string,
): string {
  if (!STORE_NAME_PATTERN.test(storeName)) {
    throw new Error(`Application object store name ${JSON.stringify(storeName)} must be a lowercase DNS-style identifier.`);
  }
  if (!PUBLICATION_ID_PATTERN.test(publicationId)) {
    throw new Error(`Application object publication id ${JSON.stringify(publicationId)} is invalid.`);
  }
  if (publicationPath !== undefined) {
    const trimmedPublicationPath = publicationPath.trim().replace(/\/+$/u, '');
    if (!trimmedPublicationPath.startsWith('/') || trimmedPublicationPath === '/' || trimmedPublicationPath.includes('..') || /\s/u.test(trimmedPublicationPath) || hasControlCharacter(trimmedPublicationPath)) {
      throw new Error(`Application object publicationPath ${JSON.stringify(publicationPath)} is invalid.`);
    }
    return `${trimmedPublicationPath}/${publicationId}`;
  }
  const trimmedBase = basePath.trim().replace(/\/+$/u, '');
  if (!trimmedBase.startsWith('/') || trimmedBase.includes('..') || /\s/u.test(trimmedBase) || hasControlCharacter(trimmedBase)) {
    throw new Error(`Application object gateway basePath ${JSON.stringify(basePath)} is invalid.`);
  }
  return `${trimmedBase}/objects/${storeName}/publications/${publicationId}`;
}

/** Transparent no-op CDN runtime used in local development and tests. */
export function createLocalNoopCdnRuntime(options: ApplicationLocalCdnOptions = {}): ApplicationCdnRuntime {
  const publicOrigin = normalizeApplicationCdnOrigin(options.publicOrigin);
  return Object.freeze({
    provider: 'local',
    ...(publicOrigin ? { publicOrigin } : {}),
    async invalidatePaths(paths: readonly string[]): Promise<ApplicationCdnInvalidationResult> {
      const normalized = normalizeApplicationCdnPaths(paths);
      if (normalized.length > 0) {
        options.onInvalidate?.(normalized);
      }
      return Object.freeze({
        invalidated: false,
        paths: normalized,
        provider: 'local',
      });
    },
    assetUrl(path: string): string {
      return resolveApplicationCdnAssetUrl(path, publicOrigin);
    },
  });
}

/** Installs a scoped CDN runtime resolver; returns a disposer to restore previous resolution. */
export function installApplicationCdnRuntimeResolver(resolver: ApplicationCdnRuntimeResolver): () => void {
  cdnRuntimeResolvers.push(resolver);
  return () => {
    const index = cdnRuntimeResolvers.lastIndexOf(resolver);
    if (index >= 0) cdnRuntimeResolvers.splice(index, 1);
  };
}

/** Sets the process-wide fallback CDN runtime factory (typically called during cloud bootstrap). */
export function setApplicationCdnRuntimeFactory(factory: ApplicationCdnRuntimeResolver | undefined): void {
  cdnRuntimeFactory = factory;
}

/** Resolves the active CDN runtime, defaulting transparently to the local no-op provider. */
export function applicationCdnRuntime(): ApplicationCdnRuntime {
  for (let index = cdnRuntimeResolvers.length - 1; index >= 0; index -= 1) {
    const runtime = cdnRuntimeResolvers[index]?.();
    if (runtime) return runtime;
  }
  const runtime = cdnRuntimeFactory?.();
  if (runtime) return runtime;
  return defaultLocalCdnRuntime;
}

/** Creates the declarative `cdn` context capability handle for handlers and workers. */
export function createApplicationCdnContext(runtime?: ApplicationCdnRuntime): ApplicationCdnContext {
  const resolve = () => runtime ?? applicationCdnRuntime();
  return Object.freeze({
    get publicOrigin(): string | undefined {
      return resolve().publicOrigin;
    },
    invalidatePaths(paths: readonly string[]): Promise<ApplicationCdnInvalidationResult> {
      return resolve().invalidatePaths(paths);
    },
    assetUrl(path: string): string {
      return resolve().assetUrl(path);
    },
  });
}

/**
 * Automatic non-blocking CDN invalidation hook invoked when an ObjectStorage public
 * publication is revoked. Transient CDN errors are observed via `onError` and swallowed
 * so database revocation always completes fail-closed.
 */
export async function invalidateApplicationObjectPublication(
  options: ApplicationObjectPublicationInvalidationOptions & { readonly publicationPath?: string },
): Promise<ApplicationCdnInvalidationResult> {
  const path = applicationObjectPublicationCdnPath(options.store, options.publicationId, options.basePath, options.publicationPath);
  const cdn = options.cdn ?? applicationCdnRuntime();
  try {
    return await cdn.invalidatePaths([path]);
  } catch (error) {
    options.onError?.(error, path);
    return Object.freeze({
      invalidated: false,
      paths: Object.freeze([path]),
      provider: cdn.provider,
    });
  }
}
