/**
 * A declared client error. Gateways answer it with its own 4xx status and
 * stable code as `{ "error": code }`, for example
 * `throw new ApplicationRequestError(410, 'cursor.restart_required')`. The message is never sent; an optional
 * `notice` is fixed, client-safe text that is (`{ "error": code, "notice": notice }`), so it never carries request
 * values. Any other thrown value stays an internal error (HTTP 500).
 *
 * The brand is a registered symbol so separately bundled copies of this
 * module recognize each other's errors.
 */
const brand = Symbol.for('archimancy.application-request-error/v1');
/** Set by a gateway on a declared-error response so an internal Archimancy
 * caller can carry the same status and code on to its own client. */
export const applicationRequestErrorHeaderName = 'x-archimancy-request-error';
const codePattern = /^[a-z][a-z0-9_.-]{0,127}$/u;

export interface ApplicationRequestErrorResponse {
  readonly status: number;
  readonly code: string;
  readonly notice?: string;
}

const maximumNoticeLength = 300;

function validStatus(status: unknown): status is number {
  // Authentication and authorization responses stay with the framework.
  return typeof status === 'number' && Number.isSafeInteger(status) && status >= 400 && status <= 499
    && status !== 401 && status !== 403 && status !== 407;
}

function validCode(code: unknown): code is string {
  return typeof code === 'string' && codePattern.test(code);
}

function validNotice(notice: unknown): notice is string {
  return typeof notice === 'string' && notice.trim().length > 0 && notice.length <= maximumNoticeLength;
}

export interface ApplicationRequestError {
  readonly [brand]: true;
}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: avoids TS `declare` fields that break Playwright Babel parsing.
export class ApplicationRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly notice?: string;

  constructor(status: number, code: string, message?: string, options?: ErrorOptions & { readonly notice?: string }) {
    if (!validStatus(status)) throw new TypeError('ApplicationRequestError status must be a 4xx other than 401, 403 or 407.');
    if (!validCode(code)) throw new TypeError('ApplicationRequestError code must match /^[a-z][a-z0-9_.-]{0,127}$/.');
    if (options?.notice !== undefined && !validNotice(options.notice)) throw new TypeError(`ApplicationRequestError notice must be 1-${maximumNoticeLength} characters.`);
    super(message ?? `Request failed with ${code}.`, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApplicationRequestError';
    this.status = status;
    this.code = code;
    if (options?.notice !== undefined) this.notice = options.notice;
    Object.defineProperty(this, brand, { value: true });
  }
}

/** A declared error's response body: its code, and its notice when it has one. */
export function applicationRequestErrorBody(declared: ApplicationRequestErrorResponse): { readonly error: string; readonly notice?: string } {
  return declared.notice === undefined ? { error: declared.code } : { error: declared.code, notice: declared.notice };
}

/** The public response for a declared error, or undefined for anything else. */
export function applicationRequestErrorResponse(error: unknown): ApplicationRequestErrorResponse | undefined {
  try {
    if (!error || typeof error !== 'object' || Object.getOwnPropertyDescriptor(error, brand)?.value !== true) return undefined;
    const status = Object.getOwnPropertyDescriptor(error, 'status')?.value;
    const code = Object.getOwnPropertyDescriptor(error, 'code')?.value;
    const notice = Object.getOwnPropertyDescriptor(error, 'notice')?.value;
    if (!validStatus(status) || !validCode(code)) return undefined;
    return Object.freeze(validNotice(notice) ? { status, code, notice } : { status, code });
  } catch {
    return undefined;
  }
}

/** Reads a gateway's declared-error response body. The caller checks the
 * header and bounds the body. Returns undefined for anything else. */
export function applicationRequestErrorFromResponse(status: number, body: unknown): ApplicationRequestError | undefined {
  if (!validStatus(status) || !body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const code = Object.getOwnPropertyDescriptor(body, 'error')?.value;
  const notice = Object.getOwnPropertyDescriptor(body, 'notice')?.value;
  if (!validCode(code)) return undefined;
  return new ApplicationRequestError(status, code, undefined, validNotice(notice) ? { notice } : undefined);
}
