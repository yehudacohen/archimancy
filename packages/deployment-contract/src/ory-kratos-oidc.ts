export type OryKratosOidcProviderKind = 'google' | 'github' | 'apple' | 'generic';

export interface OryKratosOidcProviderEntryInput {
  readonly id: string;
  readonly provider: OryKratosOidcProviderKind;
  readonly label?: string;
  readonly issuerUrl?: string;
  readonly scopes?: readonly string[];
  readonly mapName?: boolean;
  /** Target trait property key for full-name mapping when `mapName !== false` (defaults to `'name'`). */
  readonly nameTraitKey?: string;
  readonly requireVerifiedEmail?: boolean;
}

export const defaultOidcCallbackBasePath = '/auth';

export interface OryKratosSelfServiceUiPaths {
  readonly login?: string;
  readonly registration?: string;
  readonly recovery?: string;
  readonly verification?: string;
  readonly settings?: string;
  readonly error?: string;
}

/**
 * Canonical Archimancy self-service auth UI paths matching `@archimancy/start-agentic`
 * (`/sign-in`, `/sign-up`, `/recover`, `/verify`) and `@archimancy/identity-ory` (`/account`).
 */
export const defaultKratosSelfServiceUiPaths: Required<OryKratosSelfServiceUiPaths> = Object.freeze({
  login: '/sign-in',
  registration: '/sign-up',
  recovery: '/recover',
  verification: '/verify',
  settings: '/account',
  error: '/sign-in',
});

const kratosSelfServiceFlowKeys = [
  'login',
  'registration',
  'recovery',
  'verification',
  'settings',
  'error',
] as const;

const kratosSelfServiceFlowKeySet: ReadonlySet<string> = new Set(kratosSelfServiceFlowKeys);

/**
 * Validates and normalizes Ory Kratos self-service UI paths against Archimancy's
 * canonical defaults. Every path must be a relative path starting with `/` with
 * no scheme, protocol-relative `//`, whitespace, query/fragment marker, `..`
 * segment, or encoded slash (`%2f`).
 */
export function resolveKratosSelfServiceUiPaths(
  overrides: OryKratosSelfServiceUiPaths | undefined,
  errorPrefix?: string,
): Required<OryKratosSelfServiceUiPaths> {
  const prefix = errorPrefix ? `${errorPrefix}: ` : '';
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new Error(`${prefix}selfServiceUiPaths must be an object mapping flow names to relative paths starting with "/".`);
  }
  if (overrides) {
    for (const key of Object.keys(overrides)) {
      if (!kratosSelfServiceFlowKeySet.has(key)) {
        throw new Error(`${prefix}unknown selfServiceUiPaths flow "${key}".`);
      }
    }
  }
  const resolved: Record<(typeof kratosSelfServiceFlowKeys)[number], string> = {
    ...defaultKratosSelfServiceUiPaths,
  };
  for (const flow of kratosSelfServiceFlowKeys) {
    const raw = overrides?.[flow];
    if (raw === undefined) continue;
    if (typeof raw !== 'string') {
      throw new Error(`${prefix}selfServiceUiPaths.${flow} must be a string path starting with "/".`);
    }
    const trimmed = raw.trim();
    const normalized = trimmed === '/' ? '/' : trimmed.replace(/\/+$/u, '');
    if (
      !normalized
      || !normalized.startsWith('/')
      || normalized.includes('//')
      || /[?#\s]/u.test(normalized)
      || /%2f/iu.test(normalized)
      || normalized.split('/').includes('..')
    ) {
      throw new Error(
        `${prefix}selfServiceUiPaths.${flow} "${raw}" must be a relative path starting with "/" and containing no whitespace, query, fragment, double slash, ".." segment, or encoded slash (%2f).`,
      );
    }
    resolved[flow] = normalized;
  }
  return resolved;
}

/** Reserved provider ID that would collide with the aggregate `identity-oidc-providers` secret. */
export const reservedOidcProviderIds: ReadonlySet<string> = new Set(['providers']);

const oidcProviderIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const oidcNameTraitKeyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** Validates an OIDC `nameTraitKey` as a safe identifier so Jsonnet emission is injection-safe. */
function assertValidOidcNameTraitKey(
  nameTraitKey: string | undefined,
  providerId: string,
  errorPrefix?: string,
): string {
  if (nameTraitKey === undefined) return 'name';
  const prefix = errorPrefix ? `${errorPrefix}: ` : '';
  if (typeof nameTraitKey !== 'string' || !oidcNameTraitKeyPattern.test(nameTraitKey)) {
    throw new Error(
      `${prefix}provider "${providerId}" nameTraitKey "${String(nameTraitKey)}" must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
    );
  }
  if (nameTraitKey === 'email') {
    throw new Error(
      `${prefix}provider "${providerId}" nameTraitKey cannot be "email" because email is already mapped to traits.email.`,
    );
  }
  return nameTraitKey;
}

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
  providers: readonly Pick<OryKratosOidcProviderEntryInput, 'id' | 'provider' | 'issuerUrl' | 'nameTraitKey'>[],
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
    if (entry.nameTraitKey !== undefined) {
      assertValidOidcNameTraitKey(entry.nameTraitKey, entry.id, errorPrefix);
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
  readonly nameTraitKey?: string;
  readonly requireVerifiedEmail?: boolean;
}): string {
  const mapName = options.mapName !== false;
  const nameTraitKey = assertValidOidcNameTraitKey(options.nameTraitKey, 'oidc');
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
    ...(mapName ? [`      [if std.length(fullName) > 0 then '${nameTraitKey}' else null]: fullName,`] : []),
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
    ...(provider.nameTraitKey !== undefined ? { nameTraitKey: provider.nameTraitKey } : {}),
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

export const defaultKratosCourierSecretName = 'identity-courier-smtp';
export const defaultKratosCourierConnectionUriKey = 'CONNECTION_URI';

export interface OryKratosCourierSmtpSpec {
  /** Optional Secrets Manager / SSM secret path override (defaults to `/{product}/{environment}/identity/courier`). */
  readonly secretPath?: string;
  /** Optional secret store override (`'secrets-manager' | 'ssm-parameter-store'`; defaults to `workloadSecretStore`). */
  readonly store?: 'secrets-manager' | 'ssm-parameter-store';
  /** Secret property key holding the Kratos SMTP connection URI (defaults to `'CONNECTION_URI'`). */
  readonly connectionUriKey?: string;
  /** Sender email address emitted into `courier.smtp.from_address`. */
  readonly fromAddress: string;
  /** Optional sender display name emitted into `courier.smtp.from_name`. */
  readonly fromName?: string;
}

export interface OryKratosCourierSpec {
  /** Outbound SMTP configuration enabling Kratos courier delivery. */
  readonly smtp?: OryKratosCourierSmtpSpec;
  /** Whether to enable Kratos self-service recovery flow (defaults to `true` when `smtp` is configured, `false` otherwise). */
  readonly recovery?: boolean;
  /** Whether to enable Kratos self-service verification flow (defaults to `true` when `smtp` is configured, `false` otherwise). */
  readonly verification?: boolean;
}

export interface OryKratosResolvedCourierSmtp {
  readonly secretName: string;
  readonly connectionUriKey: string;
  readonly fromAddress: string;
  readonly fromName?: string;
}

export interface OryKratosResolvedCourierConfig {
  readonly smtp?: OryKratosResolvedCourierSmtp;
  readonly recoveryEnabled: boolean;
  readonly verificationEnabled: boolean;
}

const kratosCourierTopLevelKeys = new Set(['smtp', 'recovery', 'verification']);
const kratosCourierSmtpKeys = new Set(['secretPath', 'store', 'connectionUriKey', 'fromAddress', 'fromName']);
const kratosCourierEmailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;
const kratosCourierKeyPattern = /^[A-Za-z0-9._-]+$/u;

/**
 * Validates and resolves declarative Ory Kratos courier & recovery/verification
 * flow settings. Never accepts a plaintext SMTP URI: credentials are sourced
 * strictly from a Kubernetes Secret via `COURIER_SMTP_CONNECTION_URI`.
 */
export function resolveKratosCourierConfig(
  courier: OryKratosCourierSpec | undefined,
  errorPrefix?: string,
): OryKratosResolvedCourierConfig | undefined {
  const prefix = errorPrefix ? `${errorPrefix}: ` : '';
  if (courier === undefined) return undefined;
  if (!courier || typeof courier !== 'object' || Array.isArray(courier)) {
    throw new Error(`${prefix}identity.courier must be an object.`);
  }
  for (const key of Object.keys(courier)) {
    if (!kratosCourierTopLevelKeys.has(key)) {
      throw new Error(`${prefix}unknown identity.courier field "${key}".`);
    }
  }
  if (courier.recovery !== undefined && typeof courier.recovery !== 'boolean') {
    throw new Error(`${prefix}identity.courier.recovery must be a boolean.`);
  }
  if (courier.verification !== undefined && typeof courier.verification !== 'boolean') {
    throw new Error(`${prefix}identity.courier.verification must be a boolean.`);
  }
  if (courier.smtp === undefined) {
    if (courier.recovery === true) {
      throw new Error(`${prefix}identity.courier.recovery cannot be enabled without identity.courier.smtp.`);
    }
    if (courier.verification === true) {
      throw new Error(`${prefix}identity.courier.verification cannot be enabled without identity.courier.smtp.`);
    }
    return {
      recoveryEnabled: false,
      verificationEnabled: false,
    };
  }
  const smtp = courier.smtp;
  if (!smtp || typeof smtp !== 'object' || Array.isArray(smtp)) {
    throw new Error(`${prefix}identity.courier.smtp must be an object.`);
  }
  for (const key of Object.keys(smtp)) {
    if (!kratosCourierSmtpKeys.has(key)) {
      throw new Error(`${prefix}unknown identity.courier.smtp field "${key}".`);
    }
  }
  if (
    typeof smtp.fromAddress !== 'string'
    || smtp.fromAddress.trim() !== smtp.fromAddress
    || !kratosCourierEmailPattern.test(smtp.fromAddress)
    || /[\r\n]/u.test(smtp.fromAddress)
  ) {
    throw new Error(`${prefix}identity.courier.smtp.fromAddress "${String(smtp.fromAddress)}" must be a valid email address.`);
  }
  if (smtp.fromName !== undefined) {
    if (
      typeof smtp.fromName !== 'string'
      || smtp.fromName.trim().length === 0
      || /[\r\n]/u.test(smtp.fromName)
    ) {
      throw new Error(`${prefix}identity.courier.smtp.fromName must be a non-empty single-line string.`);
    }
  }
  const connectionUriKey = smtp.connectionUriKey ?? defaultKratosCourierConnectionUriKey;
  if (typeof connectionUriKey !== 'string' || !kratosCourierKeyPattern.test(connectionUriKey)) {
    throw new Error(
      `${prefix}identity.courier.smtp.connectionUriKey "${String(connectionUriKey)}" must match /^[A-Za-z0-9._-]+$/.`,
    );
  }
  if (
    smtp.store !== undefined
    && smtp.store !== 'secrets-manager'
    && smtp.store !== 'ssm-parameter-store'
  ) {
    throw new Error(
      `${prefix}identity.courier.smtp.store "${String(smtp.store)}" must be "secrets-manager" or "ssm-parameter-store".`,
    );
  }
  if (smtp.secretPath !== undefined) {
    if (
      typeof smtp.secretPath !== 'string'
      || smtp.secretPath.length === 0
      || /\s/u.test(smtp.secretPath)
      || smtp.secretPath.includes('*')
      || smtp.secretPath.includes('?')
      || smtp.secretPath.includes('..')
      || smtp.secretPath === '/'
      || smtp.secretPath.endsWith('/')
      || !/^[A-Za-z0-9/_+=.@-]+$/u.test(smtp.secretPath)
    ) {
      throw new Error(
        `${prefix}identity.courier.smtp.secretPath "${String(smtp.secretPath)}" must be a valid secret/parameter path without whitespace, wildcards, or traversal.`,
      );
    }
  }
  return {
    smtp: {
      secretName: defaultKratosCourierSecretName,
      connectionUriKey,
      fromAddress: smtp.fromAddress,
      ...(smtp.fromName !== undefined ? { fromName: smtp.fromName.trim() } : {}),
    },
    recoveryEnabled: courier.recovery ?? true,
    verificationEnabled: courier.verification ?? true,
  };
}
