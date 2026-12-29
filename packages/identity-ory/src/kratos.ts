import type {
  ApplicationIdentityReference,
  ApplicationPrincipal,
  ApplicationRequestIdentityEvidence,
  JsonValue,
} from '@archimancy/core';
import type {
  ApplicationIdentityProviderAdapter,
  ApplicationProviderAuthenticationCompletion,
} from '@archimancy/identity';
import type {
  ApplicationIdentityExternalProviderView,
  ApplicationIdentityFlowField,
  ApplicationIdentityFlowMessage,
  ApplicationIdentityTransitionInput,
} from '@archimancy/identity/client';
import {
  normalizedOryBaseUrl,
  OryAdapterError,
  OryHttpTransport,
  type OryHttpTransportOptions,
  optionalOryString,
  requiredOryString,
} from './transport.js';
import { isTrustedOryAdapterError, trustOryAdapterError } from './provenance.js';

export interface OryKratosAdapterOptions extends OryHttpTransportOptions {
  readonly publicUrl: string;
  readonly adminUrl: string;
  readonly issuer: string;
  readonly allowNativeSessionToken?: boolean;
  /** Optional public UI paths matching Kratos `selfservice.flows.*.ui_url` configuration. */
  readonly selfServiceUiPaths?: Partial<Readonly<Record<OryKratosFlowKind, string>>>;
}

export interface OryKratosAdmissionContext {
  readonly application: string;
  readonly catalogRevision: string;
  readonly authorityRevision: string;
  readonly trustedContextDigest: string;
  readonly audience: readonly string[];
  readonly now?: Date;
}

/** Server-selected context for genuine provider facts before canonical
 * application admission. No catalog, authority revision or admitted timestamp
 * is supplied by this adapter route. */
export interface OryKratosIdentityEvidenceContext {
  readonly application: string;
  readonly audience: readonly string[];
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly now?: Date;
}

export interface OryKratosSessionEvidence {
  readonly sessionId: string;
  readonly identity: ApplicationIdentityReference;
  readonly active: true;
  readonly authenticationMethod: string;
  readonly assurance: readonly string[];
  /** Roles derived only from the provider-verified Kratos identity. */
  readonly roles: readonly string[];
  /** The person's own address as the provider holds it (first verifiable, else recovery address), for showing who is signed in. */
  readonly contact?: string;
  readonly authenticatedAt?: string;
  readonly issuedAt?: string;
  readonly expiresAt?: string;
}

export interface OryKratosSessionDevice {
  readonly id: string;
  readonly active: boolean;
  readonly authenticationMethods: readonly string[];
  readonly authenticatedAt?: string;
  readonly issuedAt?: string;
  readonly expiresAt?: string;
  /** Raw `User-Agent` reported by Kratos for the session device, when present. */
  readonly userAgent?: string;
}

export type OryKratosFlowKind =
  | 'register'
  | 'login'
  | 'verify'
  | 'recover'
  | 'settings';

export interface OryKratosBrowserFlowStart {
  readonly kind: OryKratosFlowKind;
  readonly providerFlowId: string;
  readonly redirectUri: string;
  /** The inputs the flow asks for, projected from the identity schema. */
  readonly fields: readonly ApplicationIdentityFlowField[];
  /** External OIDC providers offered by Kratos (`group === 'oidc'` submit buttons). */
  readonly externalProviders?: readonly ApplicationIdentityExternalProviderView[];
  /** True when the flow is a post-callback OIDC step asking only for missing traits. */
  readonly oidcOnlyCompletion?: boolean;
  /** External provider identifier for a post-callback OIDC trait-completion step. */
  readonly oidcCompletionProvider?: string;
  readonly setCookie: readonly string[];
}

export interface OryKratosFlowResult {
  readonly kind: OryKratosFlowKind;
  readonly providerFlowId: string;
  /**
   * `rejected`: Kratos refused the submitted values (its messages say why);
   * `continuity-lost`: the browser lost the flow's CSRF binding;
   * `expired`: the flow is gone and must be restarted.
   */
  readonly state: 'active' | 'complete' | 'expired' | 'rejected' | 'continuity-lost';
  /** Whether Kratos issued a session with a completed login or registration. */
  readonly session?: boolean;
  readonly fields: readonly ApplicationIdentityFlowField[];
  /** External OIDC providers offered by Kratos (`group === 'oidc'` submit buttons). */
  readonly externalProviders?: readonly ApplicationIdentityExternalProviderView[];
  /** True when the flow is a post-callback OIDC step asking only for missing traits. */
  readonly oidcOnlyCompletion?: boolean;
  /** External provider identifier for a post-callback OIDC trait-completion step. */
  readonly oidcCompletionProvider?: string;
  readonly messages: readonly ApplicationIdentityFlowMessage[];
  readonly redirectUri?: string;
  /** Where the browser returns once the flow completes, as Kratos admitted it when the flow began. */
  readonly returnTo?: string;
  readonly setCookie: readonly string[];
}

/** One provider-neutral transition, mapped here onto the Kratos payload. */
export interface OryKratosFlowSubmission extends ApplicationIdentityTransitionInput {
  readonly method: string;
}

export class OryKratosIdentityAdapter
  implements ApplicationIdentityProviderAdapter
{
  readonly name = 'ory-kratos';
  readonly #publicUrl: URL;
  readonly #adminUrl: URL;
  readonly #issuer: string;
  readonly #allowNativeSessionToken: boolean;
  readonly #selfServiceUiPaths: Readonly<Record<OryKratosFlowKind, string>>;
  readonly #transport: OryHttpTransport;

  constructor(options: OryKratosAdapterOptions) {
    this.#publicUrl = normalizedOryBaseUrl(
      options.publicUrl,
      'Ory Kratos publicUrl',
    );
    this.#adminUrl = normalizedOryBaseUrl(
      options.adminUrl,
      'Ory Kratos adminUrl',
    );
    this.#issuer = normalizedIssuer(options.issuer);
    this.#allowNativeSessionToken = options.allowNativeSessionToken ?? false;
    this.#selfServiceUiPaths = normalizedSelfServiceUiPaths(options.selfServiceUiPaths);
    this.#transport = new OryHttpTransport(options);
  }

  /**
   * Returns undefined for an absent, expired, or inactive Kratos session so
   * the trusted application identity boundary can emit 401 without exposing
   * provider error objects to generic HTTP classifiers.
   */
  async authenticate(
    request: Request,
    context: OryKratosAdmissionContext,
  ): Promise<ApplicationPrincipal | undefined> {
    const now = context.now ?? new Date();
    const evidence = await this.authenticateEvidence(request, {
      application: context.application, audience: context.audience,
      trustedContext: {}, now,
    });
    if (!evidence) return undefined;
    return {
      ...evidence.principal,
      audience: [...evidence.principal.audience],
      ...(evidence.principal.roles ? { roles: [...evidence.principal.roles] } : {}),
      trustedContextDigest: context.trustedContextDigest,
      catalogRevision: context.catalogRevision,
      authorityRevision: context.authorityRevision,
      admittedAt: now.toISOString(),
    };
  }

  /** Uses the SAME session verification and negative classifications as
   * authenticate, but returns provider facts before canonical admission.
   * The caller still owns selected trusted context and fromEvidence admission;
   * matching/copied DATA is not verification or application authority. */
  async authenticateEvidence(
    request: Request,
    context: OryKratosIdentityEvidenceContext,
  ): Promise<ApplicationRequestIdentityEvidence | undefined> {
    let evidence: OryKratosSessionEvidence;
    const application = context.application;
    const audience = Object.freeze([...context.audience]);
    const trustedContext = Object.freeze(structuredClone(context.trustedContext));
    const now = context.now ? new Date(context.now.getTime()) : new Date();
    try {
      evidence = await this.session(request);
      if (evidence.expiresAt && Date.parse(evidence.expiresAt) <= now.getTime()) {
        throw trustOryAdapterError(new OryAdapterError(
          'ORY_UNAUTHORIZED',
          'Ory session has expired.',
          401,
        ));
      }
    } catch (error) {
      // The identity-provider boundary has an explicit no-admission result.
      // Keep transport, malformed-payload, and provider failures thrown so
      // callers cannot turn arbitrary errors into authentication responses.
      if (isTrustedOryAdapterError(error)
        && error instanceof OryAdapterError
        && error.code === 'ORY_UNAUTHORIZED'
        && error.status === 401) return undefined;
      throw error;
    }
    const kind = evidence.identity.kind;
    if (
      kind === 'execution'
      || kind === 'pre-authentication-flow'
      || kind === 'oauth-authorization-flow'
      || kind === 'anonymous'
    ) {
      throw trustOryAdapterError(new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory session evidence cannot admit framework-managed principal kinds.',
        500,
      ));
    }
    return Object.freeze({
      kind: 'provider-identity-evidence',
      principal: Object.freeze({
        id: `principal:${application}:ory:${evidence.identity.subject}`,
        identity: evidence.identity,
        kind,
        authenticationMethod: evidence.authenticationMethod,
        audience,
        ...(evidence.roles.length > 0 ? { roles: Object.freeze([...evidence.roles]) } : {}),
        ...(evidence.expiresAt ? { expiresAt: evidence.expiresAt } : {}),
        sessionId: evidence.sessionId,
      }),
      trustedContext,
    });
  }

  async session(request: Request): Promise<OryKratosSessionEvidence> {
    const headers = new Headers({ accept: 'application/json' });
    const cookie = request.headers.get('cookie');
    if (cookie) headers.set('cookie', cookie);
    const sessionToken = request.headers.get('x-session-token');
    if (sessionToken) {
      if (!this.#allowNativeSessionToken) {
        throw trustOryAdapterError(new OryAdapterError(
          'ORY_UNAUTHORIZED',
          'Native Ory session tokens are disabled on this admission boundary.',
          401,
        ));
      }
      headers.set('x-session-token', sessionToken);
    }
    if (!sessionToken && (!cookie || !hasOrySessionCookie(cookie))) {
      throw trustOryAdapterError(new OryAdapterError(
        'ORY_UNAUTHORIZED',
        'Ory session credential is missing.',
        401,
      ));
    }
    const { json } = await this.#transport.request(
      new URL('sessions/whoami', this.#publicUrl),
      { headers, signal: request.signal },
    );
    if (!json) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory session response is empty.',
      );
    }
    return normalizedKratosSession(json, this.#issuer);
  }

  /**
   * Starts a browser flow while keeping provider cookies and native flow
   * payloads inside the adapter boundary.
   */
  async beginBrowserFlow(
    kind: OryKratosFlowKind,
    options: {
      readonly returnTo?: string;
      readonly cookie?: string;
      readonly refresh?: boolean;
      readonly aal?: 'aal1' | 'aal2';
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<OryKratosBrowserFlowStart> {
    const url = new URL(`self-service/${kratosFlowPath(kind)}/browser`, this.#publicUrl);
    if (options.returnTo) url.searchParams.set('return_to', safeReturnTo(options.returnTo));
    if (options.refresh) url.searchParams.set('refresh', 'true');
    if (options.aal) url.searchParams.set('aal', options.aal);
    const { response, json } = await this.#transport.request(
      url,
      {
        headers: {
          accept: 'application/json',
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
        ...(options.signal ? { signal: options.signal } : {}),
      },
      [200, 303],
    );
    const location = response.headers.get('location');
    const rawRedirectUri = location ?? optionalOryString(json?.request_url, 'flow.request_url');
    const providerFlowId = optionalOryString(json?.id, 'flow.id')
      ?? flowIdFromRedirect(rawRedirectUri);
    if (!rawRedirectUri) {
      throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory browser flow has no redirect URI.');
    }
    const redirectUri = rewriteInternalKratosContinuationUri(
      kind,
      providerFlowId,
      rawRedirectUri,
      this.#publicUrl,
      this.#issuer,
      false,
      this.#selfServiceUiPaths,
    ) ?? `${this.#issuer}${publicUiPathForFlow(kind, this.#selfServiceUiPaths)}?flow=${encodeURIComponent(providerFlowId)}`;
    const oidcMeta = kratosOidcFlowMetadata(kind, json);
    return {
      kind,
      providerFlowId,
      redirectUri,
      fields: kratosFlowFields(kind, json),
      ...oidcMeta,
      setCookie: responseCookies(response.headers),
    };
  }

  async flow(
    kind: OryKratosFlowKind,
    providerFlowId: string,
    options: { readonly cookie?: string; readonly signal?: AbortSignal } = {},
  ): Promise<OryKratosFlowResult & { readonly csrfToken?: string }> {
    const flowId = requiredPathSegment(providerFlowId, 'flow ID');
    const url = new URL(`self-service/${kratosFlowPath(kind)}/flows`, this.#publicUrl);
    url.searchParams.set('id', flowId);
    let response: Response;
    let json: Readonly<Record<string, unknown>> | undefined;
    try {
      ({ response, json } = await this.#transport.request(url, {
        headers: {
          accept: 'application/json',
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
        ...(options.signal ? { signal: options.signal } : {}),
      }, [200, 410]));
    } catch (error) {
      // Kratos answers 403 when the browser's CSRF cookie no longer matches the
      // flow, and 404 for a flow it no longer knows.
      const status = isTrustedOryAdapterError(error) && error instanceof OryAdapterError
        ? error.status
        : undefined;
      if (status === 403 || status === 404) {
        return {
          kind, providerFlowId: flowId,
          state: status === 403 ? 'continuity-lost' : 'expired',
          fields: [], messages: [], setCookie: [],
        };
      }
      throw error;
    }
    const csrfToken = kratosCsrfToken(json);
    const returnTo = typeof json?.return_to === 'string' && json.return_to ? json.return_to : undefined;
    const oidcMeta = kratosOidcFlowMetadata(kind, json);
    return {
      kind,
      providerFlowId: flowId,
      state: response.status === 410 ? 'expired' : 'active',
      fields: kratosFlowFields(kind, json),
      ...oidcMeta,
      messages: kratosFlowMessages(kind, json),
      ...(csrfToken ? { csrfToken } : {}),
      ...(returnTo ? { returnTo } : {}),
      setCookie: responseCookies(response.headers),
    };
  }

  /**
   * Submits one step of a browser flow. The provider-neutral submission is
   * mapped onto the Kratos payload here (`identifier` for login, `traits`
   * for registration and settings) with the flow's CSRF token, which the
   * adapter reads from the flow server-side so it never reaches the browser.
   */
  async submitFlow(
    kind: OryKratosFlowKind,
    providerFlowId: string,
    submission: OryKratosFlowSubmission,
    options: { readonly cookie?: string; readonly signal?: AbortSignal } = {},
  ): Promise<OryKratosFlowResult> {
    const current = await this.flow(kind, providerFlowId, options);
    if (current.state !== 'active') return current;
    const flowId = current.providerFlowId;
    const url = new URL(`self-service/${kratosFlowPath(kind)}`, this.#publicUrl);
    url.searchParams.set('flow', flowId);
    const effectiveSubmission: OryKratosFlowSubmission = submission.method === 'oidc'
      && !submission.provider?.trim()
      && current.oidcCompletionProvider
      ? { ...submission, provider: current.oidcCompletionProvider }
      : submission;
    const { response, json } = await this.#transport.request(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(options.cookie ? { cookie: options.cookie } : {}),
      },
      body: JSON.stringify(kratosSubmissionPayload(kind, effectiveSubmission, current.csrfToken)),
      ...(options.signal ? { signal: options.signal } : {}),
    }, [200, 303, 400, 403, 410, 422]);
    const setCookie = [...current.setCookie, ...responseCookies(response.headers)];
    const base = { kind, providerFlowId: flowId, setCookie };
    const fields = kratosFlowFields(kind, json);
    const oidcMeta = kratosOidcFlowMetadata(kind, json);
    const messages = kratosFlowMessages(kind, json);
    switch (response.status) {
      case 303: {
        const redirectUri = rewriteInternalKratosContinuationUri(
          kind,
          flowId,
          response.headers.get('location') ?? undefined,
          this.#publicUrl,
          this.#issuer,
          false,
          this.#selfServiceUiPaths,
        );
        return { ...base, state: 'complete', fields: [], messages: [], ...(redirectUri ? { redirectUri } : {}) };
      }
      case 200: {
        const completed = kind === 'login'
          ? isRecord(json?.session)
          : kind === 'verify' || kind === 'recover'
            ? json?.state === 'passed_challenge'
            : kind === 'settings'
              ? isRecord(json?.identity) || json?.state === 'success'
              : kind === 'register' && isRecord(json?.identity);
        const continueWithRedirect = kratosContinueWithRedirectUri(
          flowId,
          json,
          this.#publicUrl,
          this.#issuer,
          this.#selfServiceUiPaths,
        );
        if (completed) {
          return {
            ...base, state: 'complete', fields: [], messages,
            ...(kind === 'login' || kind === 'register' ? { session: isRecord(json?.session) } : {}),
            ...(continueWithRedirect ? { redirectUri: continueWithRedirect } : {}),
          };
        }
        return {
          ...base,
          state: 'active',
          fields,
          ...oidcMeta,
          messages,
          ...(continueWithRedirect ? { redirectUri: continueWithRedirect } : {}),
        };
      }
      case 400:
        return {
          ...base,
          state: 'rejected',
          fields,
          ...oidcMeta,
          messages: messages.some(message => message.severity === 'error')
            ? messages
            : [...messages, { severity: 'error', text: 'The identity provider rejected these details.' }],
        };
      case 403: return { ...base, state: 'continuity-lost', fields: [], messages: [] };
      case 410: return { ...base, state: 'expired', fields: [], messages: [] };
      default: {
        // 422: Kratos needs the browser to continue elsewhere (an external OIDC
        // provider, another factor, or a refreshed flow); for recovery completion,
        // Kratos v26.2.0 answers 422 `browser_location_change_required` pointing
        // to the privileged settings flow so the user can choose a new password.
        const rawRedirect = optionalOryString(json?.redirect_browser_to, 'flow.redirect_browser_to');
        const errorId = isRecord(json?.error) && typeof json.error.id === 'string' ? json.error.id : undefined;
        const recoveryToSettings = kind === 'recover' && errorId === 'browser_location_change_required' && Boolean(rawRedirect);
        const redirectUri = recoveryToSettings
          ? rewriteRecoverySettingsRedirectUri(rawRedirect, this.#publicUrl, this.#issuer, this.#selfServiceUiPaths)
          : rewriteInternalKratosContinuationUri(
              kind,
              flowId,
              rawRedirect,
              this.#publicUrl,
              this.#issuer,
              kind === 'login' || kind === 'register',
              this.#selfServiceUiPaths,
            );
        return {
          ...base,
          state: recoveryToSettings && redirectUri ? 'complete' : 'active',
          fields: recoveryToSettings && redirectUri ? [] : fields,
          ...oidcMeta,
          messages,
          ...(redirectUri ? { redirectUri } : {}),
        };
      }
    }
  }

  /**
   * Ends the browser's Kratos session: Kratos issues a CSRF-bound logout
   * token for the presented session, and submitting that token revokes the
   * session and clears its cookie, which the caller forwards to the browser.
   */
  async browserLogout(
    request: Request,
    options: { readonly returnTo?: string; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly setCookie: readonly string[] }> {
    const cookie = request.headers.get('cookie');
    if (!cookie) throw new OryAdapterError('ORY_UNAUTHORIZED', 'Ory session credential is missing.', 401);
    const url = new URL('self-service/logout/browser', this.#publicUrl);
    if (options.returnTo) url.searchParams.set('return_to', safeReturnTo(options.returnTo));
    const signal = options.signal ? { signal: options.signal } : {};
    const { response, json } = await this.#transport.request(url, {
      headers: { accept: 'application/json', cookie },
      ...signal,
    }, [200]);
    const logoutUrl = optionalOryString(json?.logout_url, 'logout.logout_url');
    const token = optionalOryString(json?.logout_token, 'logout.logout_token')
      ?? (logoutUrl ? new URL(logoutUrl).searchParams.get('token') ?? undefined : undefined);
    if (!token) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory logout response has no logout token.');
    const submit = new URL('self-service/logout', this.#publicUrl);
    submit.searchParams.set('token', token);
    if (options.returnTo) submit.searchParams.set('return_to', safeReturnTo(options.returnTo));
    const ended = await this.#transport.request(submit, {
      headers: { accept: 'application/json', cookie },
      ...signal,
    }, [204, 303]);
    return { setCookie: [...responseCookies(response.headers), ...responseCookies(ended.response.headers)] };
  }

  providerCompletion(
    providerFlowId: string,
    session: OryKratosSessionEvidence,
  ): ApplicationProviderAuthenticationCompletion {
    return {
      provider: this.name,
      providerFlowId,
      providerSessionId: session.sessionId,
      providerIdentity: session.identity,
      authenticationMethod: session.authenticationMethod,
      assurance: [...session.assurance],
      completedAt:
        session.authenticatedAt ?? session.issuedAt ?? new Date().toISOString(),
      ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
      evidence: {
        active: true,
        ...(session.issuedAt ? { issuedAt: session.issuedAt } : {}),
      },
    };
  }

  async revokeSession(
    providerSessionId: string,
    reason: string,
  ): Promise<Readonly<Record<string, JsonValue>>> {
    const sessionId = requiredPathSegment(providerSessionId, 'session ID');
    await this.#transport.request(
      new URL(`admin/sessions/${sessionId}`, this.#adminUrl),
      {
        method: 'DELETE',
        headers: {
          accept: 'application/json',
          'x-archimancy-revocation-reason': encodeURIComponent(reason).slice(0, 512),
        },
      },
      [204],
    );
    return { revoked: true, sessionId };
  }

  /**
   * Revokes every active session belonging to `providerIdentityId` except
   * `currentProviderSessionId`. Never calls Kratos
   * `DELETE /admin/identities/{id}/sessions` (which deletes the current session too).
   */
  async revokeOtherSessions(
    providerIdentityId: string,
    currentProviderSessionId: string,
    reason: string,
  ): Promise<{
    readonly revokedCount: number;
    readonly revokedSessionIds: readonly string[];
    readonly remainingSessions: readonly OryKratosSessionDevice[];
  }> {
    const identityId = requiredPathSegment(providerIdentityId, 'identity ID');
    const currentSessionId = requiredPathSegment(currentProviderSessionId, 'current session ID');
    const sessions = await this.#listActiveIdentitySessions(identityId);
    const removedSet = new Set<string>();
    const revokedSessionIds: string[] = [];
    for (const session of sessions) {
      if (session.id === currentSessionId || !session.active) continue;
      try {
        await this.revokeSession(session.id, reason);
        removedSet.add(session.id);
        revokedSessionIds.push(session.id);
      } catch (error) {
        if (
          isTrustedOryAdapterError(error)
          && error instanceof OryAdapterError
          && (error.status === 404 || error.status === 410)
        ) {
          removedSet.add(session.id);
          continue;
        }
        throw error;
      }
    }
    return {
      revokedCount: revokedSessionIds.length,
      revokedSessionIds,
      remainingSessions: sessions.filter((session) => !removedSet.has(session.id)),
    };
  }

  async sessionState(
    providerSessionId: string,
  ): Promise<'active' | 'revoked' | 'expired' | 'unknown'> {
    const sessionId = requiredPathSegment(providerSessionId, 'session ID');
    try {
      const { json } = await this.#transport.request(
        new URL(`admin/sessions/${sessionId}`, this.#adminUrl),
        { headers: { accept: 'application/json' } },
      );
      if (!json) return 'unknown';
      if (json.active === true) {
        const expiresAt = optionalOryString(json.expires_at, 'session.expires_at');
        return expiresAt && Date.parse(expiresAt) <= Date.now()
          ? 'expired'
          : 'active';
      }
      return 'revoked';
    } catch (error) {
      if (
        isTrustedOryAdapterError(error)
        && error instanceof OryAdapterError
        && (error.status === 404 || error.status === 410)
      ) {
        return 'expired';
      }
      throw error;
    }
  }

  async identitySessions(
    providerIdentityId: string,
  ): Promise<readonly OryKratosSessionDevice[]> {
    const identityId = requiredPathSegment(providerIdentityId, 'identity ID');
    const { json, list } = await this.#transport.request(
      new URL(`admin/identities/${identityId}/sessions`, this.#adminUrl),
      { headers: { accept: 'application/json' } },
    );
    // Kratos answers this list as a JSON array, which the transport returns as `list` (never as `json`).
    const values = list ?? (json && Array.isArray(json.sessions) ? json.sessions : []);
    return values.map(normalizedKratosSessionDevice);
  }

  async #listActiveIdentitySessions(
    identityId: string,
  ): Promise<readonly OryKratosSessionDevice[]> {
    const pageSize = 250;
    const maxPages = 100;
    const seenTokens = new Set<string>();
    const sessionsById = new Map<string, OryKratosSessionDevice>();
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const url = new URL(`admin/identities/${identityId}/sessions`, this.#adminUrl);
      url.searchParams.set('active', 'true');
      url.searchParams.set('page_size', String(pageSize));
      if (pageToken !== undefined) {
        url.searchParams.set('page_token', pageToken);
      }
      const { response, json, list } = await this.#transport.request(url, {
        headers: { accept: 'application/json' },
      });
      // Kratos answers this list as a JSON array, which the transport returns as `list` (never as `json`).
      const values = list ?? (json && Array.isArray(json.sessions) ? json.sessions : []);
      for (const value of values) {
        const session = normalizedKratosSessionDevice(value);
        if (!sessionsById.has(session.id)) {
          sessionsById.set(session.id, session);
        }
      }
      const nextToken = parseNextKratosPageToken(response.headers.get('link'), url);
      if (nextToken === undefined) {
        return [...sessionsById.values()];
      }
      if (seenTokens.has(nextToken)) {
        throw new OryAdapterError(
          'ORY_RESPONSE_INVALID',
          'Ory identity sessions pagination returned a repeating page token.',
        );
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }
    throw new OryAdapterError(
      'ORY_RESPONSE_INVALID',
      `Ory identity sessions pagination exceeded ${maxPages} pages.`,
    );
  }

  async ready(): Promise<void> {
    await Promise.all([
      this.#transport.request(
        new URL('health/ready', this.#publicUrl),
        { headers: { accept: 'application/json' } },
        [200],
      ),
      this.#transport.request(
        new URL('health/ready', this.#adminUrl),
        { headers: { accept: 'application/json' } },
        [200],
      ),
    ]);
  }
}

function parseNextKratosPageToken(
  linkHeader: string | null,
  baseUrl: URL,
): string | undefined {
  if (!linkHeader) return undefined;
  const linkPattern = /<([^>]+)>((?:\s*;\s*[^,]+)*)/gu;
  for (const match of linkHeader.matchAll(linkPattern)) {
    const target = match[1]?.trim();
    const params = match[2] ?? '';
    const relMatch = /;\s*rel\s*=\s*(?:"([^"]*)"|([^;\s,]+))/iu.exec(params);
    const relValue = relMatch?.[1] ?? relMatch?.[2] ?? '';
    const rels = relValue.toLowerCase().split(/\s+/u).filter(Boolean);
    if (!rels.includes('next')) continue;
    if (!target) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory pagination Link rel="next" header is missing a target URI.',
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(target, baseUrl);
    } catch {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory pagination Link rel="next" header contains an invalid URI.',
      );
    }
    const token = parsed.searchParams.get('page_token');
    if (!token) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory pagination Link rel="next" header is missing page_token.',
      );
    }
    return token;
  }
  return undefined;
}

function normalizedKratosSessionDevice(
  value: unknown,
): OryKratosSessionDevice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OryAdapterError(
      'ORY_RESPONSE_INVALID',
      'Ory identity session must be an object.',
    );
  }
  const methodsValue = Reflect.get(value, 'authentication_methods');
  const methods = Array.isArray(methodsValue)
    ? methodsValue.flatMap((entry) => {
        const method = entry && typeof entry === 'object'
          ? Reflect.get(entry, 'method')
          : undefined;
        return typeof method === 'string' && method.trim() ? [method] : [];
      })
    : [];
  const authenticatedAt = optionalOryString(
    Reflect.get(value, 'authenticated_at'),
    'identity session.authenticated_at',
  );
  const issuedAt = optionalOryString(
    Reflect.get(value, 'issued_at'),
    'identity session.issued_at',
  );
  const expiresAt = optionalOryString(
    Reflect.get(value, 'expires_at'),
    'identity session.expires_at',
  );
  const devicesValue = Reflect.get(value, 'devices');
  let userAgent: string | undefined;
  if (Array.isArray(devicesValue)) {
    for (const device of devicesValue) {
      if (!device || typeof device !== 'object' || Array.isArray(device)) continue;
      const candidate = Reflect.get(device, 'user_agent');
      if (typeof candidate === 'string' && candidate.trim()) {
        userAgent = candidate.trim();
        break;
      }
    }
  }
  return {
    id: requiredOryString(Reflect.get(value, 'id'), 'identity session.id'),
    active: Reflect.get(value, 'active') === true,
    authenticationMethods: methods,
    ...(authenticatedAt ? { authenticatedAt } : {}),
    ...(issuedAt ? { issuedAt } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

function normalizedKratosSession(
  value: Readonly<Record<string, unknown>>,
  issuer: string,
): OryKratosSessionEvidence {
  if (value.active !== true) {
    throw trustOryAdapterError(new OryAdapterError(
      'ORY_UNAUTHORIZED',
      'Ory session is inactive.',
      401,
    ));
  }
  const identityValue = value.identity;
  if (
    !identityValue
    || typeof identityValue !== 'object'
    || Array.isArray(identityValue)
  ) {
    throw new OryAdapterError(
      'ORY_RESPONSE_INVALID',
      'Ory session has no identity.',
    );
  }
  // typecast: the provider payload boundary above proves identity is a non-array record.
  const identity = identityValue as Readonly<Record<string, unknown>>;
  const subject = requiredOryString(identity.id, 'session.identity.id');
  const methodsValue = value.authentication_methods;
  const methods = Array.isArray(methodsValue)
    ? methodsValue.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const method = Reflect.get(entry, 'method');
        return typeof method === 'string' && method.trim() ? [method] : [];
      })
    : [];
  const aal =
    optionalOryString(
      value.authenticator_assurance_level,
      'session.authenticator_assurance_level',
    ) ?? 'aal1';
  const authenticatedAt = optionalOryString(
    value.authenticated_at,
    'session.authenticated_at',
  );
  const issuedAt = optionalOryString(value.issued_at, 'session.issued_at');
  const expiresAt = optionalOryString(value.expires_at, 'session.expires_at');
  const roles = normalizedKratosRoles(identity);
  const contact = normalizedKratosContact(identity);
  return {
    sessionId: requiredOryString(value.id, 'session.id'),
    identity: {
      id: `identity:ory:${subject}`,
      kind: 'human',
      issuer,
      subject,
    },
    active: true,
    authenticationMethod:
      methods.length > 0 ? `ory:${methods.join('+')}` : 'ory:session',
    assurance: [aal, ...methods.map((method) => `amr:${method}`)],
    roles,
    ...(contact ? { contact } : {}),
    ...(authenticatedAt ? { authenticatedAt } : {}),
    ...(issuedAt ? { issuedAt } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

/** The identity's first verifiable address, else its first recovery address: provider-defined, not read from any schema trait. */
function normalizedKratosContact(identity: Readonly<Record<string, unknown>>): string | undefined {
  for (const key of ['verifiable_addresses', 'recovery_addresses']) {
    const list = identity[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const value = entry && typeof entry === 'object' ? Reflect.get(entry, 'value') : undefined;
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return undefined;
}

function normalizedKratosRoles(
  identity: Readonly<Record<string, unknown>>,
): readonly string[] {
  // Kratos traits can be edited through self-service flows. Only metadata set
  // through the provider administrative API may contribute application roles.
  const sources = [identity.metadata_public];
  const roles: string[] = [];
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const value = Reflect.get(source, 'roles') ?? Reflect.get(source, 'role');
    if (value === undefined) continue;
    const candidates = typeof value === 'string' ? [value] : value;
    if (!Array.isArray(candidates)) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory identity roles must be a string or string array.',
      );
    }
    for (const candidate of candidates) {
      if (
        typeof candidate !== 'string'
        || !candidate.trim()
        || candidate.length > 128
        || /[\s?#]/u.test(candidate)
      ) {
        throw new OryAdapterError(
          'ORY_RESPONSE_INVALID',
          'Ory identity contains an invalid application role.',
        );
      }
      roles.push(candidate.trim());
    }
  }
  return [...new Set(roles)].sort();
}

function normalizedIssuer(value: string): string {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Ory identity issuer must use HTTPS outside loopback.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Ory identity issuer must not contain credentials, query, or fragment.');
  }
  return url.toString().replace(/\/$/u, '');
}

function requiredPathSegment(value: string, field: string): string {
  if (!value.trim() || encodeURIComponent(value) !== value) {
    throw new Error(`Ory ${field} must be one URL-safe path segment.`);
  }
  return value;
}

function kratosFlowPath(kind: OryKratosFlowKind): string {
  switch (kind) {
    case 'register': return 'registration';
    case 'verify': return 'verification';
    case 'recover': return 'recovery';
    case 'login':
    case 'settings': return kind;
  }
}

function safeReturnTo(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))) {
    throw new Error('Ory returnTo must use HTTPS outside loopback.');
  }
  if (url.username || url.password) throw new Error('Ory returnTo must not contain credentials.');
  return url.toString();
}

function flowIdFromRedirect(value: string | undefined): string {
  if (!value) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory browser flow has no identity.');
  const flowId = new URL(value).searchParams.get('flow');
  if (!flowId) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory browser flow redirect has no flow identity.');
  return requiredPathSegment(flowId, 'flow ID');
}

const defaultSelfServiceUiPaths: Readonly<Record<OryKratosFlowKind, string>> = {
  login: '/sign-in',
  register: '/sign-up',
  recover: '/recover',
  verify: '/verify',
  settings: '/account',
};

const selfServiceFlowKinds: readonly OryKratosFlowKind[] = ['login', 'register', 'recover', 'verify', 'settings'];

function normalizedSelfServiceUiPaths(
  overrides: Partial<Readonly<Record<OryKratosFlowKind, string>>> | undefined,
): Readonly<Record<OryKratosFlowKind, string>> {
  const result = { ...defaultSelfServiceUiPaths };
  if (!overrides) return result;
  for (const kind of selfServiceFlowKinds) {
    const raw = overrides[kind];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (
      !trimmed.startsWith('/')
      || trimmed.startsWith('//')
      || trimmed.startsWith('/\\')
      || /[\s?#]/u.test(trimmed)
      || trimmed.split('/').includes('..')
      || /%2f/iu.test(trimmed)
    ) {
      throw new Error(`Ory selfServiceUiPaths.${kind} must be a safe relative path starting with "/".`);
    }
    result[kind] = trimmed;
  }
  return result;
}

function publicUiPathForFlow(
  kind: OryKratosFlowKind,
  paths: Readonly<Record<OryKratosFlowKind, string>> = defaultSelfServiceUiPaths,
): string {
  return paths[kind];
}

function rewriteRecoverySettingsRedirectUri(
  rawUri: string | undefined,
  publicUrl: URL,
  issuer: string,
  paths: Readonly<Record<OryKratosFlowKind, string>>,
): string | undefined {
  if (!rawUri) return undefined;
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return undefined;
  let parsed: URL;
  let issuerOrigin: string | undefined;
  try {
    parsed = new URL(trimmed, issuer);
    issuerOrigin = new URL(issuer).origin;
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  if (parsed.origin !== issuerOrigin && !isInternalKratosUrl(parsed, publicUrl, issuerOrigin)) {
    return undefined;
  }
  const queryFlow = parsed.searchParams.get('flow') ?? parsed.searchParams.get('id');
  const settingsFlowId = queryFlow?.trim();
  // Never fall back to the recovery flow ID when redirecting to the settings UI.
  if (!settingsFlowId) return undefined;
  const target = new URL(publicUiPathForFlow('settings', paths), `${issuer.replace(/\/+$/u, '')}/`);
  target.searchParams.set('flow', settingsFlowId);
  return target.toString();
}

function isInternalKratosHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host.endsWith('.svc')
    || host.endsWith('.svc.cluster.local')
    || host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '[::1]';
}

function isInternalKratosUrl(url: URL, publicUrl: URL, issuerOrigin: string | undefined): boolean {
  // Only treat `publicUrl` as an internal host when it is distinct from the
  // browser-reachable issuer origin (for example an in-cluster Service URL).
  if (url.origin === publicUrl.origin && url.origin !== issuerOrigin) return true;
  if (issuerOrigin && url.origin === issuerOrigin) return false;
  return isInternalKratosHost(url.hostname);
}

function rewriteInternalKratosContinuationUri(
  kind: OryKratosFlowKind,
  fallbackFlowId: string,
  rawUri: string | undefined,
  publicUrl: URL,
  issuer: string,
  allowExternalRedirect = false,
  paths: Readonly<Record<OryKratosFlowKind, string>> = defaultSelfServiceUiPaths,
): string | undefined {
  if (!rawUri) return undefined;
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return undefined;
  let parsed: URL;
  let issuerOrigin: string | undefined;
  try {
    parsed = new URL(trimmed, issuer);
    issuerOrigin = new URL(issuer).origin;
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  const isSelfServicePath = parsed.pathname.startsWith('/self-service/')
    && (trimmed.startsWith('/self-service/') || parsed.origin === issuerOrigin || isInternalKratosUrl(parsed, publicUrl, issuerOrigin));
  if (!isSelfServicePath && !isInternalKratosUrl(parsed, publicUrl, issuerOrigin)) {
    if (allowExternalRedirect && parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return issuerOrigin && parsed.origin === issuerOrigin ? parsed.toString() : undefined;
  }
  const queryFlow = parsed.searchParams.get('flow') ?? parsed.searchParams.get('id');
  const flowId = queryFlow?.trim() ? queryFlow.trim() : fallbackFlowId;
  const target = new URL(publicUiPathForFlow(kind, paths), `${issuer.replace(/\/+$/u, '')}/`);
  if (flowId) target.searchParams.set('flow', flowId);
  return target.toString();
}

function kratosContinueWithRedirectUri(
  fallbackFlowId: string,
  json: Readonly<Record<string, unknown>> | undefined,
  publicUrl: URL,
  issuer: string,
  paths: Readonly<Record<OryKratosFlowKind, string>> = defaultSelfServiceUiPaths,
): string | undefined {
  const entries = json?.continue_with;
  if (!Array.isArray(entries)) return undefined;
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.action !== 'string') continue;
    const targetKind: OryKratosFlowKind | undefined = entry.action === 'show_settings_ui'
      ? 'settings'
      : entry.action === 'show_recovery_ui'
        ? 'recover'
        : entry.action === 'show_verification_ui'
          ? 'verify'
          : undefined;
    if (!targetKind) continue;
    const flow = isRecord(entry.flow) ? entry.flow : undefined;
    const flowId = typeof flow?.id === 'string' && flow.id.trim() ? flow.id.trim() : undefined;
    const flowUrl = typeof flow?.url === 'string' && flow.url.trim() ? flow.url.trim() : undefined;
    if (flowUrl) {
      const rewritten = rewriteInternalKratosContinuationUri(
        targetKind,
        flowId ?? fallbackFlowId,
        flowUrl,
        publicUrl,
        issuer,
        false,
        paths,
      );
      if (rewritten) return rewritten;
      continue;
    }
    if (flowId) {
      const target = new URL(publicUiPathForFlow(targetKind, paths), `${issuer.replace(/\/+$/u, '')}/`);
      target.searchParams.set('flow', flowId);
      return target.toString();
    }
    return new URL(publicUiPathForFlow(targetKind, paths), `${issuer.replace(/\/+$/u, '')}/`).toString();
  }
  return undefined;
}

function kratosSubmissionPayload(
  kind: OryKratosFlowKind,
  submission: OryKratosFlowSubmission,
  csrfToken: string | undefined,
): Readonly<Record<string, unknown>> {
  if (submission.method === 'code' || submission.method === 'link') {
    return {
      method: submission.method,
      ...(submission.email !== undefined ? { email: submission.email } : {}),
      ...(submission.code !== undefined ? { code: submission.code } : {}),
      ...(csrfToken ? { csrf_token: csrfToken } : {}),
    };
  }
  if (submission.method === 'oidc') {
    const provider = submission.provider?.trim();
    if (!provider && !submission.traits) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'OIDC flow submission requires a provider identifier or trait completion payload.',
        400,
      );
    }
    return {
      method: 'oidc',
      ...(provider ? { provider } : {}),
      ...(submission.traits ? { traits: submission.traits } : {}),
      ...(csrfToken ? { csrf_token: csrfToken } : {}),
    };
  }
  return {
    method: submission.method,
    ...(kind === 'login' && submission.identifier !== undefined ? { identifier: submission.identifier } : {}),
    ...(submission.password !== undefined ? { password: submission.password } : {}),
    ...((kind === 'register' || kind === 'settings') && submission.traits ? { traits: submission.traits } : {}),
    ...(csrfToken ? { csrf_token: csrfToken } : {}),
  };
}

function kratosNodes(flow: Readonly<Record<string, unknown>> | undefined): readonly Readonly<Record<string, unknown>>[] {
  const ui = flow?.ui;
  const nodes = isRecord(ui) ? ui.nodes : undefined;
  return Array.isArray(nodes) ? nodes.filter(isRecord) : [];
}

function kratosCsrfToken(flow: Readonly<Record<string, unknown>> | undefined): string | undefined {
  for (const node of kratosNodes(flow)) {
    const attributes = node.attributes;
    if (isRecord(attributes) && attributes.name === 'csrf_token' && typeof attributes.value === 'string' && attributes.value) {
      return attributes.value;
    }
  }
  return undefined;
}

const kratosFieldGroups = new Set(['default', 'password', 'profile', 'oidc', 'code', 'link']);
const kratosFieldTypes: Readonly<Record<string, ApplicationIdentityFlowField['type']>> = {
  text: 'text', email: 'email', password: 'password', checkbox: 'boolean', number: 'number',
  tel: 'tel', url: 'url', date: 'date', 'datetime-local': 'datetime',
};

function kratosFieldKey(name: unknown): Pick<ApplicationIdentityFlowField, 'key' | 'kind'> | undefined {
  if (name === 'identifier' || name === 'password' || name === 'email' || name === 'code') {
    return { key: name, kind: name };
  }
  return typeof name === 'string' && /^traits\.[^.]+(?:\.[^.]+)*$/u.test(name)
    ? { key: name, kind: 'trait' }
    : undefined;
}

function kratosIsOidcTraitCompletion(
  kind: OryKratosFlowKind,
  flow: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (kind !== 'register') return false;
  const nodes = kratosNodes(flow);
  if (nodes.some(node => node.group === 'password' || node.group === 'profile')) return false;
  const hasTraitInput = (groups: ReadonlySet<string>) => nodes.some(
    node => typeof node.group === 'string'
      && groups.has(node.group)
      && node.type === 'input'
      && isRecord(node.attributes)
      && kratosFieldKey(node.attributes.name)?.kind === 'trait',
  );
  // Ory Kratos v26+ post-OIDC callback flows set `active: 'oidc'` and emit a
  // single continuation `provider` submit node (label "Continue") alongside
  // `default` / `oidc` trait inputs.
  if (flow?.active === 'oidc' && hasTraitInput(new Set(['default', 'oidc']))) {
    return true;
  }
  return kratosExternalProviders(flow).length === 0 && hasTraitInput(new Set(['oidc']));
}

function kratosOidcFlowMetadata(
  kind: OryKratosFlowKind,
  flow: Readonly<Record<string, unknown>> | undefined,
): {
  readonly externalProviders?: readonly ApplicationIdentityExternalProviderView[];
  readonly oidcOnlyCompletion?: boolean;
  readonly oidcCompletionProvider?: string;
} {
  const providers = kratosExternalProviders(flow);
  const oidcOnlyCompletion = kratosIsOidcTraitCompletion(kind, flow);
  if (oidcOnlyCompletion) {
    const oidcCompletionProvider = providers.length === 1 ? providers[0]?.id : undefined;
    return {
      oidcOnlyCompletion: true,
      ...(oidcCompletionProvider ? { oidcCompletionProvider } : {}),
    };
  }
  return providers.length > 0 ? { externalProviders: providers } : {};
}

function defaultExternalProviderLabel(providerId: string): string {
  return providerId
    .split(/[-_]+/u)
    .filter(Boolean)
    .map(part => part[0] ? part[0].toUpperCase() + part.slice(1) : part)
    .join(' ');
}

function kratosExternalProviders(
  flow: Readonly<Record<string, unknown>> | undefined,
): readonly ApplicationIdentityExternalProviderView[] {
  const providers = new Map<string, ApplicationIdentityExternalProviderView>();
  for (const node of kratosNodes(flow)) {
    const attributes = node.attributes;
    if (node.group !== 'oidc' || node.type !== 'input' || !isRecord(attributes)) continue;
    if (attributes.name !== 'provider' || attributes.type !== 'submit') continue;
    if (typeof attributes.value !== 'string') continue;
    const id = attributes.value.trim();
    if (!id || providers.has(id)) continue;
    const meta = node.meta;
    const labelText = isRecord(meta) && isRecord(meta.label) && typeof meta.label.text === 'string'
      ? meta.label.text.trim()
      : '';
    providers.set(id, {
      id,
      label: labelText || defaultExternalProviderLabel(id),
    });
  }
  return [...providers.values()];
}

/**
 * Projects the flow's identity-schema inputs. Kratos's profile-first
 * registration lists credentials only after the profile step, but its
 * password method accepts the traits and the password in one submission, so
 * a registration step always asks for the password too.
 */
function kratosFlowFields(
  kind: OryKratosFlowKind,
  flow: Readonly<Record<string, unknown>> | undefined,
): readonly ApplicationIdentityFlowField[] {
  const fields = new Map<string, ApplicationIdentityFlowField>();
  for (const node of kratosNodes(flow)) {
    const attributes = node.attributes;
    if (node.type !== 'input' || !isRecord(attributes)) continue;
    if (typeof node.group === 'string' && !kratosFieldGroups.has(node.group)) continue;
    const identity = kratosFieldKey(attributes.name);
    const type = typeof attributes.type === 'string' ? kratosFieldTypes[attributes.type] : undefined;
    if (!identity || !type || fields.has(identity.key)) continue;
    const meta = node.meta;
    const label = isRecord(meta) && isRecord(meta.label) && typeof meta.label.text === 'string'
      ? meta.label.text
      : undefined;
    let initialValue: string | boolean | undefined;
    if (identity.kind !== 'password' && type !== 'password') {
      if (type === 'boolean' && typeof attributes.value === 'boolean') {
        initialValue = attributes.value;
      } else if (type !== 'boolean' && typeof attributes.value === 'string' && attributes.value !== '') {
        initialValue = attributes.value;
      } else if (type !== 'boolean' && typeof attributes.value === 'number' && Number.isFinite(attributes.value)) {
        initialValue = String(attributes.value);
      }
    }
    fields.set(identity.key, {
      ...identity,
      type,
      required: attributes.required === true,
      ...(label ? { label } : {}),
      ...(typeof attributes.autocomplete === 'string' ? { autocomplete: attributes.autocomplete } : {}),
      ...(typeof attributes.pattern === 'string' ? { pattern: attributes.pattern } : {}),
      ...(typeof attributes.maxlength === 'number' ? { maxLength: attributes.maxlength } : {}),
      ...(initialValue !== undefined ? { initialValue } : {}),
    });
  }
  if (kind === 'register' && fields.size > 0 && !fields.has('password') && !kratosIsOidcTraitCompletion(kind, flow)) {
    fields.set('password', {
      key: 'password', kind: 'password', type: 'password', required: true,
      label: 'Password', autocomplete: 'new-password',
    });
  }
  return [...fields.values()];
}

function kratosFlowMessages(
  kind: OryKratosFlowKind,
  flow: Readonly<Record<string, unknown>> | undefined,
): readonly ApplicationIdentityFlowMessage[] {
  const ui = flow?.ui;
  const messages: ApplicationIdentityFlowMessage[] = [];
  const add = (value: unknown, field?: string) => {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (!isRecord(entry) || typeof entry.text !== 'string' || !entry.text.trim()) continue;
      const severity = entry.type === 'error' || entry.type === 'success' ? entry.type : 'info';
      messages.push({
        severity,
        text: entry.text,
        ...(typeof entry.id === 'number' || typeof entry.id === 'string' ? { code: String(entry.id) } : {}),
        ...(field ? { field } : {}),
      });
    }
  };
  if (isRecord(ui)) add(ui.messages);
  const fields = new Set(kratosFlowFields(kind, flow).map(field => field.key));
  for (const node of kratosNodes(flow)) {
    const name = isRecord(node.attributes) ? node.attributes.name : undefined;
    add(node.messages, typeof name === 'string' && fields.has(name) ? name : undefined);
  }
  return messages;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Fast-path guard so unrelated browser cookies never trigger a wasted Kratos sessions/whoami RPC. */
function hasOrySessionCookie(cookieHeader: string): boolean {
  return /(?:^|;\s*)(?:__Host-|__Secure-)?ory_(?:kratos_)?session[^=]*=/i.test(cookieHeader);
}

function responseCookies(headers: Headers): readonly string[] {
  // typecast: Bun/Undici expose getSetCookie beyond the standard Headers surface; the fallback preserves portability.
  const bunHeaders = headers as Headers & { readonly getSetCookie?: () => string[] };
  const cookies = bunHeaders.getSetCookie?.();
  if (cookies && cookies.length > 0) return cookies;
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}
