import type { ApplicationIdentityReference, ApplicationPrincipal } from '@archimancy/core';
import type { ApplicationPreAuthenticationFlowKind } from './contracts.js';

export type { ApplicationPreAuthenticationFlowKind } from './contracts.js';

// typecast: the literal protocol identity must remain narrow in every public response discriminator.
export const applicationIdentityHttpProtocol = 'archimancy.identityHttp/v1alpha1' as const;

export type ApplicationIdentityPublicErrorCode =
  | 'invalid_request'
  | 'flow_disabled'
  | 'flow_expired'
  | 'flow_consumed'
  | 'continuity_lost'
  | 'rate_limited'
  | 'authentication_required'
  | 'authorization_required'
  | 'provider_unavailable'
  | 'conflict'
  | 'internal_error';

/**
 * A product-local destination carried through a pre-authentication flow.
 * Providers receive the validated same-origin serialization; they never own
 * product routing or an external redirect authority.
 */
export interface ApplicationIdentityContinuation {
  readonly returnTo: string;
}

export type ApplicationIdentityFlowInput = Readonly<Record<string, unknown>> & {
  readonly continuation?: ApplicationIdentityContinuation;
};

export interface ApplicationIdentityPublicError {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'error';
  readonly code: ApplicationIdentityPublicErrorCode;
  /** Enumeration-safe message suitable for an end-user surface. */
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  /** The provider's end-user validation messages for a rejected flow step. */
  readonly messages?: readonly ApplicationIdentityFlowMessage[];
}

/**
 * One end-user message from the identity provider about a flow step.
 * `field` names the {@link ApplicationIdentityFlowField.key} it concerns;
 * a message without one concerns the whole step.
 */
export interface ApplicationIdentityFlowMessage {
  readonly severity: 'error' | 'info' | 'success';
  readonly text: string;
  readonly code?: string;
  readonly field?: string;
}

/**
 * One input a flow step asks for, projected from the selected identity
 * schema by the provider. Account traits (`kind: 'trait'`) are the schema's
 * properties: their key is `traits.<property path>`, their type follows the
 * schema type (a boolean is a confirmation box) and their label is the
 * schema title.
 */
export interface ApplicationIdentityFlowField {
  readonly key: string;
  readonly kind: 'identifier' | 'password' | 'email' | 'code' | 'trait';
  readonly type:
    | 'text'
    | 'email'
    | 'password'
    | 'boolean'
    | 'number'
    | 'tel'
    | 'url'
    | 'date'
    | 'datetime';
  readonly required: boolean;
  readonly label?: string;
  readonly autocomplete?: string;
  readonly pattern?: string;
  readonly maxLength?: number;
  /** Pre-populated non-secret value supplied by the provider (never set for passwords). */
  readonly initialValue?: string | boolean;
}

/**
 * One external federated identity provider button offered by a flow step
 * (for example, an OIDC provider configured on the identity provider).
 */
export interface ApplicationIdentityExternalProviderView {
  readonly id: string;
  readonly label: string;
}

/**
 * Provider-neutral input for a flow transition. Providers map it onto their
 * own payloads; applications never send provider-native fields.
 */
export type ApplicationIdentityTransitionInput = {
  readonly identifier?: string;
  readonly password?: string;
  readonly email?: string;
  readonly code?: string;
  readonly provider?: string;
  readonly traits?: Readonly<Record<string, unknown>>;
};

/**
 * Builds a transition input from form values keyed by field key. Trait keys
 * become nested trait properties; number fields are parsed; boolean fields
 * are sent only when set, so a required confirmation the person left
 * unticked is reported missing by the provider.
 */
export function applicationIdentityTransitionInput(
  fields: readonly ApplicationIdentityFlowField[],
  values: Readonly<Record<string, string | boolean | undefined>>,
): ApplicationIdentityTransitionInput {
  let identifier: string | undefined;
  let password: string | undefined;
  let email: string | undefined;
  let code: string | undefined;
  const traits: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.key];
    if (value === undefined || value === '' || value === false) continue;
    if (field.kind !== 'trait') {
      if (typeof value !== 'string') continue;
      if (field.kind === 'identifier') identifier = value;
      else if (field.kind === 'email') email = value;
      else if (field.kind === 'code') code = value;
      else password = value;
      continue;
    }
    const path = field.key.split('.').slice(1);
    const leaf = path.at(-1);
    if (!leaf || path.some(part => !part)) continue;
    const typed = field.type === 'boolean'
      ? value === true || value === 'true'
      : field.type === 'number' && typeof value === 'string' ? Number(value) : value;
    let target = traits;
    for (const part of path.slice(0, -1)) {
      const next = target[part];
      if (next && typeof next === 'object' && !Array.isArray(next)) {
        // typecast: this builder only ever stores plain records at intermediate trait paths.
        target = next as Record<string, unknown>;
      } else {
        const created: Record<string, unknown> = {};
        target[part] = created;
        target = created;
      }
    }
    target[leaf] = typed;
  }
  return {
    ...(identifier !== undefined ? { identifier } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(Object.keys(traits).length > 0 ? { traits } : {}),
  };
}

export interface ApplicationIdentitySessionView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'session';
  readonly authenticated: boolean;
  readonly principal?: Pick<
    ApplicationPrincipal,
    | 'id'
    | 'identity'
    | 'kind'
    | 'authenticationMethod'
    | 'audience'
    | 'admittedAt'
    | 'expiresAt'
    | 'sessionId'
  >;
  readonly assurance: readonly string[];
  /**
   * Deliberately coarse UI-shaping decisions. Raw roles, grants, permissions,
   * provider claims, and trusted-context attributes never enter this view.
   */
  readonly capabilities?: {
    readonly workspaceAdministration: boolean;
    readonly applicationOperations: boolean;
    /**
     * Coarse selector state used to recover from a deleted or revoked
     * workspace without exposing its identifier, role, or trusted context.
     */
    readonly workspaceSelection: 'none' | 'admitted';
    /** Whether self-service account recovery is enabled for this deployment. */
    readonly recovery?: boolean;
    /** Whether self-service email verification is enabled for this deployment. */
    readonly verification?: boolean;
  };
}

export interface ApplicationIdentityFlowView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'flow';
  readonly id: string;
  readonly flowKind: ApplicationPreAuthenticationFlowKind;
  readonly state: 'active' | 'complete' | 'cancelled';
  readonly allowedTransitions: readonly string[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly continuationUri?: string;
  /** The inputs the next step asks for, when the provider describes them. */
  readonly fields?: readonly ApplicationIdentityFlowField[];
  /** External federated identity providers offered on this flow step. */
  readonly externalProviders?: readonly ApplicationIdentityExternalProviderView[];
  /** External provider ID for a post-callback OIDC trait-completion step (`allowedTransitions: ['oidc']`). */
  readonly oidcCompletionProvider?: string;
  /** Provider messages about the last step, for a flow that is still active. */
  readonly messages?: readonly ApplicationIdentityFlowMessage[];
}

export interface ApplicationIdentityAccountView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'account';
  readonly identity: ApplicationIdentityReference;
  /** The person's own address as the provider holds it, when it has one; the account screen shows it instead of the opaque subject. */
  readonly contact?: string;
  readonly authenticationMethods: readonly string[];
  readonly assurance: readonly string[];
  readonly mfa: readonly ApplicationIdentityMfaMethodView[];
  /** Provider-neutral actions that this selected identity profile can execute. */
  readonly capabilities: {
    readonly verification: boolean;
    readonly recovery: boolean;
    readonly mfaEnrollment: boolean;
    readonly sessionRevocation: boolean;
  };
}

export interface ApplicationIdentityMfaMethodView {
  readonly id: string;
  readonly kind: 'totp' | 'webauthn' | 'recovery-code' | 'provider';
  readonly label?: string;
  readonly createdAt?: string;
}

export interface ApplicationIdentityMfaEnrollmentView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'mfa-enrollment';
  readonly id: string;
  readonly method: ApplicationIdentityMfaMethodView['kind'];
  readonly expiresAt: string;
  /** Display-only setup material; provider payloads and credentials remain server-side. */
  readonly setup?: {
    readonly uri?: string;
    readonly recoveryCodes?: readonly string[];
    readonly challenge?: string;
  };
}

export interface ApplicationIdentitySessionDeviceView {
  readonly id: string;
  readonly current: boolean;
  readonly active: boolean;
  readonly authenticationMethods: readonly string[];
  readonly authenticatedAt?: string;
  readonly issuedAt?: string;
  readonly expiresAt?: string;
  /** Raw `User-Agent` associated with the session device, when available. */
  readonly userAgent?: string;
}

export interface ApplicationOAuthConsentView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'consent';
  readonly id: string;
  readonly client: {
    readonly id: string;
    readonly name: string;
    readonly revision: string;
  };
  readonly scopes: readonly { readonly name: string; readonly description?: string }[];
  readonly resources: readonly string[];
  readonly audience: readonly string[];
  readonly expiresAt: string;
}

export interface ApplicationOAuthClientView {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'oauth-client';
  readonly id: string;
  readonly name: string;
  readonly type: 'public' | 'confidential' | 'service';
  readonly redirectUris: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly revision: string;
  readonly state: 'active' | 'revoked';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApplicationOAuthClientCredential {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'oauth-client-credential';
  readonly client: ApplicationOAuthClientView;
  /** Returned exactly once by create/rotate. */
  readonly secret?: string;
}

export interface ApplicationIdentityClientOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly credentials?: RequestCredentials;
  readonly maxResponseBytes?: number;
  /** Per-request timeout in milliseconds (defaults to `10_000`). */
  readonly requestTimeoutMs?: number;
  /** Retry backoff delays in milliseconds for idempotent session/flow reads and starts (defaults to `[250, 750]`). */
  readonly retryBackoffMs?: readonly number[];
}

export interface ApplicationIdentityClient {
  session(options?: { readonly signal?: AbortSignal }): Promise<ApplicationIdentitySessionView>;
  beginFlow(
    kind: ApplicationPreAuthenticationFlowKind,
    input?: ApplicationIdentityFlowInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationIdentityFlowView>;
  flow?(flowId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationIdentityFlowView>;
  transitionFlow(
    flowId: string,
    transition: string,
    input?: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationIdentityFlowView | ApplicationIdentitySessionView>;
  cancelFlow(flowId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationIdentityFlowView>;
  logout(options?: {
    readonly signal?: AbortSignal;
    readonly continuation?: ApplicationIdentityContinuation;
  }): Promise<ApplicationIdentitySessionView>;
  account(options?: { readonly signal?: AbortSignal }): Promise<ApplicationIdentityAccountView>;
  updateAccount(
    input: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationIdentityAccountView>;
  beginMfa(
    method: ApplicationIdentityMfaMethodView['kind'],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationIdentityMfaEnrollmentView>;
  completeMfa(
    enrollmentId: string,
    input: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationIdentityAccountView>;
  removeMfa(methodId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationIdentityAccountView>;
  sessions(options?: { readonly signal?: AbortSignal }): Promise<readonly ApplicationIdentitySessionDeviceView[]>;
  revokeSession(
    sessionId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly ApplicationIdentitySessionDeviceView[]>;
  revokeOtherSessions?(
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly ApplicationIdentitySessionDeviceView[]>;
  consent(consentId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationOAuthConsentView>;
  decideConsent(
    consentId: string,
    decision: 'approve' | 'deny',
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly continuationUri: string }>;
  clients(options?: { readonly signal?: AbortSignal }): Promise<readonly ApplicationOAuthClientView[]>;
  createClient(
    input: {
      readonly name: string;
      readonly type: ApplicationOAuthClientView['type'];
      readonly redirectUris: readonly string[];
      readonly allowedScopes: readonly string[];
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<ApplicationOAuthClientCredential>;
  rotateClient(clientId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationOAuthClientCredential>;
  revokeClient(clientId: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationOAuthClientView>;
}

export class ApplicationIdentityClientError extends Error {
  readonly code: ApplicationIdentityPublicErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  readonly messages: readonly ApplicationIdentityFlowMessage[];

  constructor(error: ApplicationIdentityPublicError, status: number) {
    super(error.message);
    this.name = 'ApplicationIdentityClientError';
    this.code = error.code;
    this.status = status;
    this.retryable = error.retryable;
    this.retryAfterSeconds = error.retryAfterSeconds;
    this.messages = Array.isArray(error.messages)
      ? error.messages.filter(isFlowMessage)
      : [];
  }
}

const applicationOperationAdaptersKey = Symbol.for('@archimancy/client/operation-adapters');

function defaultIdentityBrowserBaseUrl(): string {
  // typecast: globalThis symbol slot holds the shared browser runtime adapter registry across chunks.
  const registry = (globalThis as Record<symbol, { readonly defaultBrowserBaseUrl?: unknown } | undefined>)[applicationOperationAdaptersKey];
  if (typeof registry?.defaultBrowserBaseUrl === 'string' && registry.defaultBrowserBaseUrl.trim()) {
    return `${registry.defaultBrowserBaseUrl.trim().replace(/\/+$/u, '')}/identity`;
  }
  return '/__archimancy/v1/identity';
}

const maxIdentityTimerDelayMs = 2_147_483_647;
const defaultIdentityRequestTimeoutMs = 10_000;
const defaultIdentityRetryBackoffMs: readonly number[] = [250, 750];

function isTransientIdentityStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

class IdentityRequestTimeoutError extends Error {
  constructor(timeoutMs: number, cause?: unknown) {
    super(`Application identity request timed out after ${timeoutMs}ms.`, cause !== undefined ? { cause } : undefined);
    this.name = 'TimeoutError';
  }
}

class TransientIdentityHttpError extends Error {
  readonly status: number;
  constructor(status: number, cause?: unknown) {
    super(`Application identity request failed with HTTP ${status}.`, cause !== undefined ? { cause } : undefined);
    this.name = 'TransientIdentityHttpError';
    this.status = status;
  }
}

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal ? abortError(signal) : new Error('The operation was aborted.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableIdentityError(cause: unknown): boolean {
  if (cause instanceof IdentityRequestTimeoutError) return true;
  if (cause instanceof TransientIdentityHttpError) return true;
  if (cause instanceof TypeError) return true;
  return cause instanceof ApplicationIdentityClientError && isTransientIdentityStatus(cause.status);
}

/** Browser-safe identity client. Provider sessions and provider-native payloads never cross this seam. */
export function createApplicationIdentityClient(
  options: ApplicationIdentityClientOptions = {},
): ApplicationIdentityClient {
  const baseUrl = (options.baseUrl ?? defaultIdentityBrowserBaseUrl()).replace(/\/+$/u, '');
  const requestFetch = options.fetch ?? globalThis.fetch;
  const credentials = options.credentials ?? 'same-origin';
  const maximumBytes = options.maxResponseBytes ?? 256 * 1024;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1_024 || maximumBytes > 4 * 1024 * 1024) {
    throw new Error('Application identity client maxResponseBytes must be between 1 KiB and 4 MiB.');
  }
  const requestTimeoutMs = options.requestTimeoutMs ?? defaultIdentityRequestTimeoutMs;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > maxIdentityTimerDelayMs) {
    throw new RangeError(
      `Application identity client requestTimeoutMs must be an integer between 1 and ${maxIdentityTimerDelayMs}.`,
    );
  }
  const retryBackoffMs = [...(options.retryBackoffMs ?? defaultIdentityRetryBackoffMs)];
  if (retryBackoffMs.some((delay) => !Number.isSafeInteger(delay) || delay < 0 || delay > maxIdentityTimerDelayMs)) {
    throw new RangeError(
      `Application identity client retryBackoffMs entries must be integers between 0 and ${maxIdentityTimerDelayMs}.`,
    );
  }
  const requestOnce = async <T>(
    path: string,
    init: RequestInit,
    callerSignal?: AbortSignal,
    retryable = false,
  ): Promise<T> => {
    if (callerSignal?.aborted) throw abortError(callerSignal);
    const controller = new AbortController();
    let timedOut = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let onCallerAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onCallerAbort = () => {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        const reason = callerSignal ? abortError(callerSignal) : new Error('The operation was aborted.');
        controller.abort(reason);
        reject(reason);
      };
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        const timeoutError = new IdentityRequestTimeoutError(requestTimeoutMs);
        controller.abort(timeoutError);
        reject(timeoutError);
      }, requestTimeoutMs);
    });
    try {
      const fetchPromise = requestFetch(`${baseUrl}${path}`, {
        ...init,
        credentials,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...init.headers,
        },
      });
      fetchPromise.catch(() => undefined);
      const response = await Promise.race([fetchPromise, abortPromise]);
      const textPromise = boundedResponseText(response, maximumBytes);
      textPromise.catch(() => undefined);
      const text = await Promise.race([textPromise, abortPromise]);
      let value: unknown;
      try {
        value = text ? JSON.parse(text) : undefined;
      } catch (cause) {
        if (!response.ok && retryable && isTransientIdentityStatus(response.status)) {
          throw new TransientIdentityHttpError(response.status, cause);
        }
        throw new Error('Application identity server returned invalid JSON.', { cause });
      }
      if (!response.ok) {
        if (isPublicError(value)) throw new ApplicationIdentityClientError(value, response.status);
        if (retryable && isTransientIdentityStatus(response.status)) {
          throw new TransientIdentityHttpError(response.status);
        }
        throw new Error(`Application identity request failed with HTTP ${response.status}.`);
      }
      if (!value || typeof value !== 'object' || Reflect.get(value, 'protocol') !== applicationIdentityHttpProtocol) {
        throw new Error('Application identity server returned an incompatible response.');
      }
      // typecast: each typed route validates the protocol discriminator; the concrete operation owns its response schema.
      return value as T;
    } catch (cause) {
      if (callerSignal?.aborted) throw cause;
      if (timedOut && !(cause instanceof IdentityRequestTimeoutError)) {
        throw new IdentityRequestTimeoutError(requestTimeoutMs, cause);
      }
      throw cause;
    } finally {
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (onCallerAbort) callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };
  const request = async <T>(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
    retryable = false,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await requestOnce<T>(path, init, signal, retryable);
      } catch (cause) {
        if (!retryable || signal?.aborted || attempt >= retryBackoffMs.length || !isRetryableIdentityError(cause)) {
          throw cause;
        }
        await sleepWithAbort(retryBackoffMs[attempt] ?? 0, signal);
      }
    }
  };
  const body = (value: unknown): string => JSON.stringify(value ?? {});
  let flowStarts: Promise<void> = Promise.resolve();
  const client: ApplicationIdentityClient = {
    session: (invoke) => request<ApplicationIdentitySessionView>('/session', {}, invoke?.signal, true),
    // Each flow start mints a flow-continuity cookie and the last response
    // wins in the browser, so starts run one at a time, in call order: a start
    // never overlaps an in-flight one, and the final cookie always belongs to
    // the final flow the caller asked for.
    beginFlow: (kind, input = {}, invoke) => {
      const started = flowStarts.then(() =>
        request<ApplicationIdentityFlowView>(`/flows/${encodeURIComponent(kind)}`, { method: 'POST', body: body(input) }, invoke?.signal, true));
      flowStarts = started.then(() => undefined, () => undefined);
      return started;
    },
    flow: (flowId, invoke) =>
      request<ApplicationIdentityFlowView>(`/flows/${pathSegment(flowId)}`, {}, invoke?.signal, true),
    transitionFlow: (flowId, transition, input = {}, invoke) =>
      request<ApplicationIdentityFlowView | ApplicationIdentitySessionView>(
        `/flows/${pathSegment(flowId)}/transitions/${pathSegment(transition)}`,
        { method: 'POST', body: body(input) },
        invoke?.signal,
      ),
    cancelFlow: (flowId, invoke) =>
      request<ApplicationIdentityFlowView>(`/flows/${pathSegment(flowId)}`, { method: 'DELETE' }, invoke?.signal),
    logout: (invoke) => request<ApplicationIdentitySessionView>(
      invoke?.continuation
        ? `/session?returnTo=${encodeURIComponent(invoke.continuation.returnTo)}`
        : '/session',
      { method: 'DELETE' },
      invoke?.signal,
    ),
    account: (invoke) => request<ApplicationIdentityAccountView>('/account', {}, invoke?.signal),
    updateAccount: (input, invoke) =>
      request<ApplicationIdentityAccountView>('/account', { method: 'PATCH', body: body(input) }, invoke?.signal),
    beginMfa: (method, invoke) =>
      request<ApplicationIdentityMfaEnrollmentView>('/account/mfa', { method: 'POST', body: body({ method }) }, invoke?.signal),
    completeMfa: (enrollmentId, input, invoke) =>
      request<ApplicationIdentityAccountView>(
        `/account/mfa/${pathSegment(enrollmentId)}`,
        { method: 'POST', body: body(input) },
        invoke?.signal,
      ),
    removeMfa: (methodId, invoke) =>
      request<ApplicationIdentityAccountView>(`/account/mfa/${pathSegment(methodId)}`, { method: 'DELETE' }, invoke?.signal),
    sessions: async (invoke) => {
      const result = await request<{
        readonly protocol: typeof applicationIdentityHttpProtocol;
        readonly kind: 'session-device-list';
        readonly items: readonly ApplicationIdentitySessionDeviceView[];
      }>('/account/sessions', {}, invoke?.signal);
      return result.items;
    },
    revokeSession: async (sessionId, invoke) => {
      const result = await request<{
        readonly protocol: typeof applicationIdentityHttpProtocol;
        readonly kind: 'session-device-list';
        readonly items: readonly ApplicationIdentitySessionDeviceView[];
      }>(
        `/account/sessions/${pathSegment(sessionId)}`,
        { method: 'DELETE' },
        invoke?.signal,
      );
      return result.items;
    },
    revokeOtherSessions: async (invoke) => {
      const result = await request<{
        readonly protocol: typeof applicationIdentityHttpProtocol;
        readonly kind: 'session-device-list';
        readonly items: readonly ApplicationIdentitySessionDeviceView[];
      }>(
        '/account/sessions',
        { method: 'DELETE' },
        invoke?.signal,
      );
      return result.items;
    },
    consent: (consentId, invoke) =>
      request<ApplicationOAuthConsentView>(`/consents/${pathSegment(consentId)}`, {}, invoke?.signal),
    decideConsent: (consentId, decision, invoke) =>
      request<{ readonly continuationUri: string }>(
        `/consents/${pathSegment(consentId)}`,
        { method: 'POST', body: body({ decision }) },
        invoke?.signal,
      ),
    clients: async (invoke) => {
      const result = await request<{
        readonly protocol: typeof applicationIdentityHttpProtocol;
        readonly kind: 'oauth-client-list';
        readonly items: readonly ApplicationOAuthClientView[];
      }>('/clients', {}, invoke?.signal);
      return result.items;
    },
    createClient: (input, invoke) =>
      request<ApplicationOAuthClientCredential>('/clients', { method: 'POST', body: body(input) }, invoke?.signal),
    rotateClient: (clientId, invoke) =>
      request<ApplicationOAuthClientCredential>(`/clients/${pathSegment(clientId)}/rotate`, { method: 'POST', body: '{}' }, invoke?.signal),
    revokeClient: (clientId, invoke) =>
      request<ApplicationOAuthClientView>(`/clients/${pathSegment(clientId)}`, { method: 'DELETE' }, invoke?.signal),
  };
  return Object.freeze(client);
}

function pathSegment(value: string): string {
  if (!value.trim() || value.length > 512) throw new Error('Application identity path identifier is invalid.');
  return encodeURIComponent(value);
}

function isPublicError(value: unknown): value is ApplicationIdentityPublicError {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'protocol') === applicationIdentityHttpProtocol
    && Reflect.get(value, 'kind') === 'error'
    && typeof Reflect.get(value, 'code') === 'string'
    && typeof Reflect.get(value, 'message') === 'string',
  );
}

function isFlowMessage(value: unknown): value is ApplicationIdentityFlowMessage {
  if (!value || typeof value !== 'object') return false;
  const severity = Reflect.get(value, 'severity');
  const field = Reflect.get(value, 'field');
  return (severity === 'error' || severity === 'info' || severity === 'success')
    && typeof Reflect.get(value, 'text') === 'string'
    && (field === undefined || typeof field === 'string');
}

async function boundedResponseText(response: Response, maximumBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maximumBytes) throw new Error('Application identity response exceeds its declared size bound.');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maximumBytes) {
        await reader.cancel('application-identity-response-too-large');
        throw new Error('Application identity response exceeds its size bound.');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
