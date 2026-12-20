import type { JsonObject } from './common.js';

/**
 * The answer to a webhook ownership-verification request, computed by the
 * route's verification scheme. The framework always sends it with status 200,
 * `cache-control: no-store` and `x-content-type-options: nosniff`, and never
 * logs it.
 *
 * - `json`: a JSON object body (for example a computed challenge response).
 * - `text`: a plain-text body (for example an echoed challenge token).
 * - `acknowledged`: an empty body (for example a subscription the scheme confirmed).
 */
export type ApplicationWebhookVerificationAnswer =
  | { readonly json: JsonObject }
  | { readonly text: string }
  | { readonly acknowledged: true };

/** Bytes a verification answer body may carry. */
export const maximumApplicationWebhookVerificationAnswerBytes = 4096;
/** Query parameters a verification request may carry. */
export const maximumApplicationWebhookVerificationQueryParameters = 32;

/**
 * Why a webhook request was refused. Schemes and authenticators throw
 * {@link ApplicationWebhookRefusalError}; the framework owns the status, the
 * public code and the redaction (only the code is ever logged).
 */
export type ApplicationWebhookRefusalReason =
  | 'authentication-failed'
  | 'event-unsupported'
  | 'payload-invalid'
  | 'verification-invalid'
  | 'not-configured'
  | 'upstream-unavailable';

const refusals = Object.freeze({
  'authentication-failed': { code: 'ARCHIMANCY_WEBHOOK_AUTHENTICATION_FAILED', status: 401, error: 'webhook_authentication_failed' },
  // A valid provider event outside the route's bounded contract is terminally
  // acknowledged so the provider does not retry forever.
  'event-unsupported': { code: 'ARCHIMANCY_WEBHOOK_EVENT_UNSUPPORTED', status: 202, error: 'webhook_event_unsupported' },
  'payload-invalid': { code: 'ARCHIMANCY_WEBHOOK_PAYLOAD_INVALID', status: 400, error: 'webhook_payload_invalid' },
  'verification-invalid': { code: 'ARCHIMANCY_WEBHOOK_VERIFICATION_INVALID', status: 400, error: 'webhook_verification_invalid' },
  // The selected profile binds no secret for this webhook's scheme.
  'not-configured': { code: 'ARCHIMANCY_WEBHOOK_NOT_CONFIGURED', status: 503, error: 'webhook_not_configured' },
  // A dependency of the scheme (for example a signing-key endpoint) did not answer; the provider retries.
  'upstream-unavailable': { code: 'ARCHIMANCY_WEBHOOK_UPSTREAM_UNAVAILABLE', status: 503, error: 'webhook_upstream_unavailable' },
} as const satisfies Record<ApplicationWebhookRefusalReason, { readonly code: string; readonly status: number; readonly error: string }>);

export type ApplicationWebhookRefusalCode = (typeof refusals)[ApplicationWebhookRefusalReason]['code'];

/** A refused webhook or verification request. The message is never sent or logged. */
export class ApplicationWebhookRefusalError extends Error {
  readonly reason: ApplicationWebhookRefusalReason;
  readonly code: ApplicationWebhookRefusalCode;

  constructor(reason: ApplicationWebhookRefusalReason, message?: string) {
    const refusal = refusals[reason];
    if (!refusal) throw new TypeError('Unknown webhook refusal reason.');
    super(message ?? `Webhook request refused: ${reason}.`);
    this.name = 'ApplicationWebhookRefusalError';
    this.reason = reason;
    this.code = refusal.code;
  }
}

/** The public status and error for a coded webhook refusal, or undefined for anything else. */
export function applicationWebhookRefusal(error: unknown): { readonly status: number; readonly error: string } | undefined {
  if (!error || typeof error !== 'object') return undefined;
  let code: unknown;
  try {
    code = Reflect.get(error, 'code');
  } catch {
    return undefined;
  }
  const refusal = Object.values(refusals).find(candidate => candidate.code === code);
  return refusal ? Object.freeze({ status: refusal.status, error: refusal.error }) : undefined;
}

/** First value of each query parameter of a verification request, bounded. */
export function applicationWebhookVerificationQuery(search: URLSearchParams): Readonly<Record<string, string>> {
  const query: Record<string, string> = Object.create(null);
  let count = 0;
  for (const [name, value] of search) {
    if (Object.hasOwn(query, name)) continue;
    count += 1;
    if (count > maximumApplicationWebhookVerificationQueryParameters) {
      throw new ApplicationWebhookRefusalError('verification-invalid', 'Too many query parameters.');
    }
    query[name] = value;
  }
  return Object.freeze(query);
}

/**
 * The exact response for a scheme's answer. An answer that is not one of the
 * declared shapes, or is too large, is a scheme defect and refuses.
 */
export function applicationWebhookVerificationResponse(answer: unknown): {
  readonly status: 200;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
} {
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const record = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : undefined;
  const keys = record ? Object.keys(record) : [];
  const field = keys.length === 1 ? keys[0] : undefined;
  const value = record && field ? Reflect.get(record, field) : undefined;
  let body: string | undefined;
  let contentType: string | undefined;
  if (field === 'json' && value && typeof value === 'object' && !Array.isArray(value)) {
    body = JSON.stringify(value);
    contentType = 'application/json';
  } else if (field === 'text' && typeof value === 'string') {
    body = value;
    contentType = 'text/plain; charset=utf-8';
  } else if (field === 'acknowledged' && value === true) {
    body = '';
  }
  if (body === undefined || new TextEncoder().encode(body).byteLength > maximumApplicationWebhookVerificationAnswerBytes) {
    throw new Error('A webhook verification scheme returned an invalid answer.');
  }
  return Object.freeze({
    status: 200,
    headers: Object.freeze(contentType ? { ...headers, 'content-type': contentType } : headers),
    body,
  });
}
