// typecast-file-boundary: Kubernetes identity resources are schema-validated before admission metadata is interpreted.
import { createHash } from 'node:crypto';
import {
  type ApplicationIdentityReference,
  type ApplicationPrincipal,
  type ApplicationRequestAdmission,
  type ApplicationRequestIdentityEvidence,
  canonicalHttpsUri,
  canonicalJsonV1String,
  type JsonObject,
} from '@archimancy/core';
import type {
  ApplicationOAuthProtocolProviderAdapter,
  ApplicationOAuthTokenIntrospection,
} from './oauth-contracts.js';

export interface ApplicationOAuthResourceAdmissionContext {
  readonly audience: string;
  readonly resource: string;
  /**
   * Scopes every request must carry. Omit it when the transport checks scopes
   * per operation from the admission's `scopes` (MCP tools do).
   */
  readonly requiredScopes?: readonly string[];
}

export interface ApplicationOAuthResourceAdmissionOptions {
  readonly provider: Pick<
    ApplicationOAuthProtocolProviderAdapter,
    'introspectToken'
  >;
  /** Resolve an exact identity through trusted provider evidence when it has a distinct issuer. */
  readonly identityFromProvider?: (introspection: ApplicationOAuthTokenIntrospection) => ApplicationIdentityReference | undefined;
  /**
   * Admits provider evidence through the canonical operation-authority
   * runtime. The adapter validates the returned principal; it never constructs
   * an alternate transport-specific principal.
   */
  readonly admitPrincipal: (input: {
    readonly identity?: ApplicationIdentityReference;
    readonly introspection: ApplicationOAuthTokenIntrospection;
    readonly context: ApplicationOAuthResourceAdmissionContext;
    readonly trustedContext: JsonObject;
    readonly trustedContextDigest: string;
    readonly now: Date;
  }) => ApplicationPrincipal | Promise<ApplicationPrincipal>;
  readonly maximumTokenBytes?: number;
  /** Maximum lifetime from the issuer's verified iat/exp claims, in seconds. */
  readonly maximumTokenLifetimeSeconds?: number;
  readonly clock?: () => Date;
}

/** Verified OAuth facts for IdentityProvider.fromEvidence and generated authority admission. */
export interface ApplicationOAuthResourceIdentityEvidenceOptions
  extends Pick<ApplicationOAuthResourceAdmissionOptions, 'provider' | 'maximumTokenBytes' | 'maximumTokenLifetimeSeconds' | 'clock'> {
  /** Exact issuer of the explicitly injected OAuth provider, never request input. */
  readonly issuer: string;
  /** Producer-declared roles keyed by the exact client subject of this issuer. */
  readonly workloadGrants?: readonly {
    readonly clientId: string;
    /** The named workload principal persists across credential revisions. */
    readonly principalSubject: string;
    readonly role: string;
    readonly scopes: readonly string[];
  }[];
}

export interface ApplicationOAuthIdentityReferenceOptions {
  /** Exact issuer value asserted by the trusted OAuth provider. */
  readonly issuer: string;
  /** Stable OAuth subject. Client-credential workloads use their client ID. */
  readonly subject: string;
  readonly kind: Extract<
    ApplicationIdentityReference['kind'],
    'human' | 'workload'
  >;
}

/**
 * Derives the canonical identity shared by OAuth admission and static
 * application authority declarations. Issuer participation prevents a client
 * ID issued by one provider from inheriting authority assigned to another.
 */
export function applicationOAuthIdentityReference(
  options: ApplicationOAuthIdentityReferenceOptions,
): ApplicationIdentityReference {
  const issuer = oauthIdentityIssuer(options.issuer);
  const subject = exactOAuthIdentityValue(options.subject, 'subject');
  const identityDigest = createHash('sha256')
    .update(issuer)
    .update('\0')
    .update(subject)
    .digest('hex');
  return Object.freeze({
    id: `identity:oauth:${identityDigest}`,
    kind: options.kind,
    issuer,
    subject,
  });
}

/**
 * Provider-neutral OAuth bearer admission for protected application resources.
 *
 * Only opaque tokens from the Authorization header are accepted. Provider
 * introspection remains authoritative for revocation, expiry, audience, and
 * scope; unverified JWT payloads and query-string credentials are never read.
 */
export function createApplicationOAuthResourceAdmission(
  options: ApplicationOAuthResourceAdmissionOptions,
): (
  request: Request,
  context: ApplicationOAuthResourceAdmissionContext,
) => Promise<ApplicationRequestAdmission> {
  const verify = createOAuthResourceVerification(options);
  return async (request: Request, rawContext: ApplicationOAuthResourceAdmissionContext) => {
    const { introspection, context, trustedContext, trustedContextDigest, now } = await verify(request, rawContext);
    const identity = options.identityFromProvider?.(introspection);
    if (options.identityFromProvider && (!identity || identity.subject !== introspection.subject)) {
      throw admissionError('OAUTH_PRINCIPAL_INVALID', 'The selected OAuth provider did not verify a linked identity.');
    }
    const principal = await options.admitPrincipal({
      introspection, context, trustedContext, trustedContextDigest, now, ...(identity ? { identity } : {}),
    });
    assertPrincipal(principal, introspection, context, trustedContextDigest, now, identity);
    return Object.freeze({
      principal: Object.freeze({
        ...principal,
        audience: Object.freeze([...principal.audience]),
      }),
      trustedContext: Object.freeze(trustedContext),
      scopes: Object.freeze([...new Set(introspection.scope)].sort()),
    });
  };
}

/**
 * Uses the same opaque-token validation as canonical resource admission, then
 * returns only provider facts. Generated application authority supplies current
 * catalog/grant revisions; scopes do not create roles or operation grants.
 */
export function createApplicationOAuthResourceIdentityEvidence(
  options: ApplicationOAuthResourceIdentityEvidenceOptions,
): (
  request: Request,
  context: ApplicationOAuthResourceAdmissionContext,
) => Promise<ApplicationRequestIdentityEvidence> {
  const issuer = oauthIdentityIssuer(options.issuer);
  canonicalUri(issuer, 'issuer');
  const workloadGrants = new Map((options.workloadGrants ?? []).map(({ clientId, principalSubject, role, scopes }) =>
    [exactOAuthIdentityValue(clientId, 'client ID'), {
      principalSubject: exactOAuthIdentityValue(principalSubject, 'principal subject'),
      role: exactOAuthIdentityValue(role, 'role'), scopes: scopes.map(scope => exactOAuthIdentityValue(scope, 'scope')),
    }] as const));
  const verify = createOAuthResourceVerification(options);
  return async (request: Request, rawContext: ApplicationOAuthResourceAdmissionContext) => {
    const { introspection, context, trustedContext } = await verify(request, rawContext);
    if (introspection.issuer !== undefined && introspection.issuer !== issuer) {
      throw admissionError('OAUTH_PRINCIPAL_INVALID', 'OAuth evidence does not match the injected provider issuer.');
    }
    const subject = introspection.subject ?? introspection.clientId;
    if (!subject) throw admissionError('OAUTH_TOKEN_IDENTITY_MISSING', 'The OAuth token has no stable subject or client identity.');
    const kind = introspection.clientId === subject ? 'workload' : 'human';
    const grant = kind === 'workload' && introspection.subject === subject ? workloadGrants.get(subject) : undefined;
    const granted = grant && grant.scopes.length > 0 && grant.scopes.every(scope => introspection.scope.includes(scope));
    const principalSubject = granted ? grant.principalSubject : subject;
    const identity = applicationOAuthIdentityReference({ issuer, subject: principalSubject, kind });
    if (identity.subject !== principalSubject) {
      throw admissionError('OAUTH_PRINCIPAL_INVALID', 'OAuth evidence has an invalid stable subject.');
    }
    return Object.freeze({
      kind: 'provider-identity-evidence',
      principal: Object.freeze({
        id: identity.id.replace(/^identity:/u, 'principal:'), identity, kind,
        authenticationMethod: 'oauth-token-introspection',
        audience: Object.freeze([context.audience]),
        ...(introspection.expiresAt !== undefined
          ? { expiresAt: new Date(introspection.expiresAt * 1000).toISOString() } : {}),
        ...(introspection.clientId ? { clientId: introspection.clientId } : {}),
        ...(granted ? { roles: Object.freeze([grant.role]) } : {}),
      }),
      trustedContext: Object.freeze(trustedContext),
    });
  };
}

function createOAuthResourceVerification(
  options: Pick<ApplicationOAuthResourceAdmissionOptions, 'provider' | 'maximumTokenBytes' | 'maximumTokenLifetimeSeconds' | 'clock'>,
) {
  const maximumTokenBytes = options.maximumTokenBytes ?? 8 * 1024;
  if (
    !Number.isSafeInteger(maximumTokenBytes)
    || maximumTokenBytes < 128
    || maximumTokenBytes > 64 * 1024
  ) {
    throw new Error(
      'OAuth resource maximumTokenBytes must be between 128 bytes and 64 KiB.',
    );
  }
  const lifetime = options.maximumTokenLifetimeSeconds;
  if (lifetime !== undefined && (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 86_400)) {
    throw new Error('OAuth resource maximumTokenLifetimeSeconds must be between 1 and 86400.');
  }
  const clock = options.clock ?? (() => new Date());
  return async (request: Request, rawContext: ApplicationOAuthResourceAdmissionContext) => {
    const context = normalizedContext(rawContext);
    const token = bearerToken(request, maximumTokenBytes);
    const introspection = await options.provider.introspectToken(token);
    const now = clock();
    assertIntrospection(introspection, context, now);
    if (lifetime !== undefined) {
      const { issuedAt, expiresAt } = introspection;
      if (issuedAt === undefined || expiresAt === undefined
        || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)
        || issuedAt < 0 || issuedAt > now.getTime() / 1_000
        || expiresAt <= issuedAt || expiresAt - issuedAt > lifetime) {
        throw admissionError('OAUTH_TOKEN_LIFETIME_DENIED', 'The token does not satisfy this resource’s lifetime policy.');
      }
    }
    const subject = introspection.subject ?? introspection.clientId;
    if (!subject) {
      throw admissionError(
        'OAUTH_TOKEN_IDENTITY_MISSING',
        'The OAuth token has no stable subject or client identity.',
      );
    }
    const trustedContext: JsonObject = {
      oauth: {
        subject,
        scopes: [...introspection.scope].sort(),
        audience: [...introspection.audience].sort(),
        ...(introspection.clientId
          ? { clientId: introspection.clientId }
          : {}),
        ...(introspection.issuer ? { issuer: introspection.issuer } : {}),
        ...(introspection.tokenType
          ? { tokenType: introspection.tokenType }
          : {}),
      },
    };
    const trustedContextDigest = digestJson(trustedContext);
    return { introspection, context, trustedContext, trustedContextDigest, now };
  };
}

function bearerToken(request: Request, maximumBytes: number): string {
  const url = new URL(request.url);
  if (url.searchParams.has('access_token')) {
    throw admissionError(
      'OAUTH_TOKEN_LOCATION_INVALID',
      'OAuth bearer tokens are accepted only in the Authorization header.',
    );
  }
  const authorization = request.headers.get('authorization');
  const match = /^Bearer ([^\s,]+)$/u.exec(authorization ?? '');
  if (!match?.[1]) {
    throw admissionError(
      'OAUTH_AUTHENTICATION_REQUIRED',
      'A single OAuth Bearer credential is required.',
    );
  }
  if (new TextEncoder().encode(match[1]).byteLength > maximumBytes) {
    throw admissionError(
      'OAUTH_TOKEN_TOO_LARGE',
      'The OAuth bearer credential exceeds the configured size bound.',
    );
  }
  return match[1];
}

function oauthIdentityIssuer(value: string): string {
  const issuer = exactOAuthIdentityValue(value, 'issuer');
  const parsedIssuer = new URL(issuer);
  if (
    (parsedIssuer.protocol !== 'https:' && parsedIssuer.protocol !== 'http:')
    || parsedIssuer.username
    || parsedIssuer.password
    || parsedIssuer.search
    || parsedIssuer.hash
  ) {
    throw new Error(
      'OAuth identity issuer must be an absolute HTTP(S) URI without credentials, query, or fragment.',
    );
  }
  return issuer;
}

function exactOAuthIdentityValue(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 2_048) {
    throw new Error(`OAuth identity ${label} must be a non-empty bounded string.`);
  }
  return normalized;
}

function normalizedContext(
  context: ApplicationOAuthResourceAdmissionContext,
): ApplicationOAuthResourceAdmissionContext {
  const resource = canonicalUri(context.resource, 'resource');
  const audience = canonicalUri(context.audience, 'audience');
  if (resource !== audience) {
    throw new Error(
      'OAuth protected-resource audience must equal its canonical resource URI.',
    );
  }
  const requiredScopes = [
    ...new Set((context.requiredScopes ?? []).map((scope) => required(scope, 'scope'))),
  ].sort();
  if (context.requiredScopes !== undefined && requiredScopes.length === 0) {
    throw new Error('OAuth protected resource requiredScopes, when given, must name at least one scope.');
  }
  return { resource, audience, requiredScopes };
}

function assertIntrospection(
  value: ApplicationOAuthTokenIntrospection,
  context: ApplicationOAuthResourceAdmissionContext,
  now: Date,
): void {
  if (!value.active) {
    throw admissionError(
      'OAUTH_TOKEN_INACTIVE',
      'The OAuth token is inactive or revoked.',
    );
  }
  if (
    value.expiresAt !== undefined
    && (!Number.isFinite(value.expiresAt)
      || value.expiresAt * 1_000 <= now.getTime())
  ) {
    throw admissionError('OAUTH_TOKEN_EXPIRED', 'The OAuth token has expired.');
  }
  const audience = new Set(value.audience.map(canonicalAudience));
  if (!audience.has(context.resource) || !audience.has(context.audience)) {
    throw admissionError(
      'OAUTH_AUDIENCE_DENIED',
      'The OAuth token is not bound to this protected resource.',
    );
  }
  const scopes = new Set(value.scope);
  const missing = (context.requiredScopes ?? []).filter((scope) => !scopes.has(scope));
  if (missing.length > 0) {
    throw admissionError(
      'OAUTH_SCOPE_DENIED',
      `The OAuth token is missing required scope ${missing[0]}.`,
    );
  }
}

function assertPrincipal(
  principal: ApplicationPrincipal,
  introspection: ApplicationOAuthTokenIntrospection,
  context: ApplicationOAuthResourceAdmissionContext,
  trustedContextDigest: string,
  now: Date,
  identity?: ApplicationIdentityReference,
): void {
  const subject = introspection.subject ?? introspection.clientId;
  if (
    !principal.id
    || !principal.identity.id
    || principal.identity.subject !== subject
    || (identity
      ? principal.identity.issuer !== identity.issuer || principal.identity.id !== identity.id
        || principal.identity.kind !== identity.kind || principal.kind !== identity.kind
      : introspection.issuer && principal.identity.issuer !== introspection.issuer)
    || !principal.catalogRevision
    || !principal.authorityRevision
    || principal.trustedContextDigest !== trustedContextDigest
    || !principal.audience.includes(context.audience)
    || (introspection.clientId
      && principal.clientId !== introspection.clientId)
    || (principal.expiresAt
      && Date.parse(principal.expiresAt) <= now.getTime())
  ) {
    throw admissionError(
      'OAUTH_PRINCIPAL_INVALID',
      'Canonical principal admission does not match OAuth evidence.',
    );
  }
}

function canonicalUri(value: string, label: string): string {
  return canonicalHttpsUri(value, `OAuth ${label}`);
}

function canonicalAudience(value: string): string {
  try {
    return canonicalUri(value, 'token audience');
  } catch {
    return value;
  }
}

function required(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 512 || /\s/u.test(normalized)) {
    throw new Error(`OAuth ${label} must be a stable non-empty identifier.`);
  }
  return normalized;
}

function digestJson(value: JsonObject): string {
  return createHash('sha256')
    .update(canonicalJsonV1String(value))
    .digest('hex');
}

export type ApplicationOAuthResourceAdmissionErrorCode =
  | 'OAUTH_AUTHENTICATION_REQUIRED'
  | 'OAUTH_TOKEN_LOCATION_INVALID'
  | 'OAUTH_TOKEN_TOO_LARGE'
  | 'OAUTH_TOKEN_INACTIVE'
  | 'OAUTH_TOKEN_EXPIRED'
  | 'OAUTH_TOKEN_IDENTITY_MISSING'
  | 'OAUTH_AUDIENCE_DENIED'
  | 'OAUTH_SCOPE_DENIED'
  | 'OAUTH_PRINCIPAL_INVALID'
  | 'OAUTH_TOKEN_LIFETIME_DENIED';

export class ApplicationOAuthResourceAdmissionError extends Error {
  constructor(
    readonly code: ApplicationOAuthResourceAdmissionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ApplicationOAuthResourceAdmissionError';
  }
}

function admissionError(
  code: ApplicationOAuthResourceAdmissionErrorCode,
  message: string,
): ApplicationOAuthResourceAdmissionError {
  return new ApplicationOAuthResourceAdmissionError(code, message);
}
