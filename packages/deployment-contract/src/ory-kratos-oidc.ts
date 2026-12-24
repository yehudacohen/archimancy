export type OryKratosOidcProviderKind = 'google' | 'github' | 'apple' | 'generic';

export interface OryKratosOidcProviderEntryInput {
  readonly id: string;
  readonly provider: OryKratosOidcProviderKind;
  readonly label?: string;
  readonly issuerUrl?: string;
  readonly scopes?: readonly string[];
  readonly mapName?: boolean;
  readonly requireVerifiedEmail?: boolean;
}

export const defaultOidcCallbackBasePath = '/auth';

/** Reserved provider ID that would collide with the aggregate `identity-oidc-providers` secret. */
export const reservedOidcProviderIds: ReadonlySet<string> = new Set(['providers']);

const oidcProviderIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** Portable UTF-8 to base64 encoding without Node Buffer globals. */
export function portableBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Normalized Kubernetes env var key segment for an OIDC provider ID. */
export function oidcEnvKeyPrefix(providerId: string): string {
  return providerId.toUpperCase().replace(/[^A-Z0-9]+/gu, '_');
}

/** Normalized alphanumeric resource ID suffix for an OIDC provider ID. */
export function oidcSecretResourceSuffix(providerId: string): string {
  return providerId.replace(/[^a-zA-Z0-9]+/gu, '');
}

/** Default OAuth/OIDC scopes requested per provider kind. */
export function defaultOidcScopes(provider: OryKratosOidcProviderKind): readonly string[] {
  if (provider === 'github') return ['user:email'];
  if (provider === 'apple') return ['name', 'email'];
  return ['openid', 'email', 'profile'];
}

/** Default human-readable label derived from a DNS-label provider ID. */
export function defaultOidcLabel(providerId: string): string {
  return providerId
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

/**
 * Normalizes and validates the public OIDC callback base path.
 * Rejects root, relative paths, double slashes, whitespace, query/fragment markers,
 * dot-dot traversal segments (`..`), and encoded slashes (`%2f`, case-insensitive).
 */
export function normalizeOidcCallbackBasePath(
  value: string | undefined,
  errorPrefix?: string,
): string {
  const raw = value ?? defaultOidcCallbackBasePath;
  const normalized = raw.trim().replace(/\/+$/u, '');
  const prefix = errorPrefix ? `${errorPrefix}: ` : '';
  if (
    !normalized
    || normalized === '/'
    || !normalized.startsWith('/')
    || normalized.includes('//')
    || /[?#\s]/u.test(normalized)
    || /%2f/iu.test(normalized)
    || normalized.split('/').includes('..')
  ) {
    throw new Error(
      `${prefix}OIDC callback base path "${raw}" must be a non-root path starting with "/" and containing no whitespace, query, fragment, ".." segment, or encoded slash (%2f).`,
    );
  }
  return normalized;
}

/**
 * Validates OIDC provider IDs for uniqueness, DNS-label syntax, reserved names,
 * normalized secret/env-var collision safety, and generic HTTPS issuer URLs.
 */
export function assertValidOidcProviders(
  providers: readonly Pick<OryKratosOidcProviderEntryInput, 'id' | 'provider' | 'issuerUrl'>[],
  errorPrefix?: string,
): void {
  const prefix = errorPrefix ? `${errorPrefix}: ` : '';
  const seenIds = new Set<string>();
  const seenEnvKeys = new Map<string, string>();
  const seenResourceSuffixes = new Map<string, string>();
  for (const entry of providers) {
    if (!oidcProviderIdPattern.test(entry.id) || seenIds.has(entry.id)) {
      throw new Error(`${prefix}provider id "${entry.id}" must be a unique lowercase DNS label.`);
    }
    if (reservedOidcProviderIds.has(entry.id)) {
      throw new Error(`${prefix}provider id "${entry.id}" is reserved because it collides with the aggregate OIDC providers secret.`);
    }
    const envKey = oidcEnvKeyPrefix(entry.id);
    const existingEnvOwner = seenEnvKeys.get(envKey);
    if (existingEnvOwner !== undefined) {
      throw new Error(`${prefix}provider id "${entry.id}" collides with "${existingEnvOwner}" on normalized env var prefix "${envKey}".`);
    }
    const resourceSuffix = oidcSecretResourceSuffix(entry.id);
    const existingResourceOwner = seenResourceSuffixes.get(resourceSuffix);
    if (existingResourceOwner !== undefined) {
      throw new Error(`${prefix}provider id "${entry.id}" collides with "${existingResourceOwner}" on normalized secret resource id "${resourceSuffix}".`);
    }
    if (entry.provider === 'generic' && !entry.issuerUrl?.startsWith('https://')) {
      throw new Error(`${prefix}generic provider "${entry.id}" requires an https:// issuerUrl.`);
    }
    seenIds.add(entry.id);
    seenEnvKeys.set(envKey, entry.id);
    seenResourceSuffixes.set(resourceSuffix, entry.id);
  }
}

/**
 * Generates a strict Jsonnet claim mapper for Ory Kratos OIDC federation.
 * Gates `email` mapping on `claims.email_verified == true` by default so
 * unverified emails from external IdPs never bind or collide on account email.
 */
export function buildKratosOidcClaimMapperJsonnet(options: {
  readonly provider: OryKratosOidcProviderKind;
  readonly mapName?: boolean;
  readonly requireVerifiedEmail?: boolean;
}): string {
  const mapName = options.mapName !== false;
  const gateEmail = options.provider !== 'github' && options.requireVerifiedEmail !== false;
  const lines = [
    'local claims = std.extVar(\'claims\');',
    'local fullName =',
    '  if std.objectHas(claims, \'name\') && std.isString(claims.name) && std.length(claims.name) > 0 then claims.name',
    '  else std.join(\' \', std.filter(function(p) std.isString(p) && std.length(p) > 0, [',
    '    if std.objectHas(claims, \'given_name\') then claims.given_name else \'\',',
    '    if std.objectHas(claims, \'family_name\') then claims.family_name else \'\',',
    '  ]));',
    '{',
    '  identity: {',
    '    traits: {',
    gateEmail
      ? '      [if std.objectHas(claims, \'email\') && std.objectHas(claims, \'email_verified\') && claims.email_verified == true then \'email\' else null]: claims.email,'
      : '      [if std.objectHas(claims, \'email\') && std.isString(claims.email) && std.length(claims.email) > 0 then \'email\' else null]: claims.email,',
    ...(mapName ? ['      [if std.length(fullName) > 0 then \'name\' else null]: fullName,'] : []),
    '    },',
    '  },',
    '}',
  ];
  return lines.join('\n');
}

/** Builds a Kratos `selfservice.methods.oidc.config.providers[]` entry using template placeholders (never plaintext secrets). */
export function buildKratosOidcProviderEntry(
  provider: OryKratosOidcProviderEntryInput,
  placeholders: { readonly clientId: string; readonly clientSecret: string },
): Readonly<Record<string, unknown>> {
  if (provider.provider === 'generic' && !provider.issuerUrl?.startsWith('https://')) {
    throw new Error(`OIDC provider "${provider.id}" with kind "generic" requires an https:// issuerUrl.`);
  }
  const mapperJsonnet = buildKratosOidcClaimMapperJsonnet({
    provider: provider.provider,
    ...(provider.mapName !== undefined ? { mapName: provider.mapName } : {}),
    ...(provider.requireVerifiedEmail !== undefined ? { requireVerifiedEmail: provider.requireVerifiedEmail } : {}),
  });
  return {
    id: provider.id,
    provider: provider.provider,
    label: provider.label ?? defaultOidcLabel(provider.id),
    client_id: placeholders.clientId,
    client_secret: placeholders.clientSecret,
    scope: [...(provider.scopes ?? defaultOidcScopes(provider.provider))],
    ...(provider.issuerUrl ? { issuer_url: provider.issuerUrl } : {}),
    mapper_url: `base64://${portableBase64(mapperJsonnet)}`,
  };
}
