import type { JsonObject, JsonValue } from './types.js';

/**
 * An operation whose declared approval policy is not yet satisfied for this
 * exact call. The invoking person approves at `url`, signed in as themselves;
 * the caller then retries the same call carrying `requestState`. A transport
 * lowers it to its own shape (MCP: a URL-mode elicitation in an
 * `input_required` result). The URL carries no personal data and grants no
 * access by itself.
 *
 * The brand is a registered symbol so separately bundled copies of this
 * module recognize each other's errors.
 */
const brand = Symbol.for('archimancy.application-approval-required/v1');
/** Set by a gateway on an approval-required response so an internal Archimancy
 * caller can carry it on to its own client. */
export const applicationApprovalRequiredHeaderName = 'x-archimancy-approval-required';

/**
 * The default public path of the approval pages a person opens:
 * `<path>/<review id>`. An application changes it with
 * `publicRoutes.approvalsPath`.
 */
export const applicationApprovalsPath = '/approvals';
const statePattern = /^[A-Za-z0-9_-]{16,256}$/u;

export interface ApplicationApprovalRequirement {
  /** Absolute http(s) URL of the approval page for this request. */
  readonly url: string;
  /** Plain words shown to the person before they open the URL. */
  readonly message: string;
  /** Opaque retry state that names this pending approval. */
  readonly requestState: string;
}

function validRequirement(value: { readonly url?: unknown; readonly message?: unknown; readonly requestState?: unknown }): value is ApplicationApprovalRequirement {
  if (typeof value.message !== 'string' || !value.message.trim() || value.message.length > 500) return false;
  if (typeof value.requestState !== 'string' || !statePattern.test(value.requestState)) return false;
  if (typeof value.url !== 'string' || value.url.length > 2048) return false;
  try {
    const url = new URL(value.url);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

export interface ApplicationApprovalRequiredError {
  readonly [brand]: true;
}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: avoids TS `declare` fields that break Playwright Babel parsing.
export class ApplicationApprovalRequiredError extends Error implements ApplicationApprovalRequirement {
  readonly url: string;
  readonly requestState: string;

  constructor(requirement: ApplicationApprovalRequirement, options?: ErrorOptions) {
    if (!validRequirement(requirement)) {
      throw new TypeError('ApplicationApprovalRequiredError needs an http(s) url without credentials, a message of at most 500 characters and a 16-256 character url-safe requestState.');
    }
    super(requirement.message, options);
    this.name = 'ApplicationApprovalRequiredError';
    this.url = requirement.url;
    this.requestState = requirement.requestState;
    Object.defineProperty(this, brand, { value: true });
  }
}

/** The approval requirement a thrown value carries, or undefined for anything else. */
export function applicationApprovalRequirement(error: unknown): ApplicationApprovalRequirement | undefined {
  try {
    if (!error || typeof error !== 'object' || Object.getOwnPropertyDescriptor(error, brand)?.value !== true) return undefined;
    const read = (key: string) => Object.getOwnPropertyDescriptor(error, key)?.value;
    const value = { url: read('url'), message: read('message'), requestState: read('requestState') };
    return validRequirement(value) ? Object.freeze(value) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a gateway's approval-required response body (`{ approval: { url, message, requestState } }`). */
export function applicationApprovalRequiredFromResponse(body: unknown): ApplicationApprovalRequiredError | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const approval = Object.getOwnPropertyDescriptor(body, 'approval')?.value;
  if (!approval || typeof approval !== 'object' || Array.isArray(approval)) return undefined;
  const read = (key: string) => Object.getOwnPropertyDescriptor(approval, key)?.value;
  const value = { url: read('url'), message: read('message'), requestState: read('requestState') };
  return validRequirement(value) ? new ApplicationApprovalRequiredError(value) : undefined;
}

/**
 * An operation's declared approval policy: each call waits for the invoking
 * person to approve that exact call (same principal, operation and input) on
 * the application's approval page. `expiresIn` bounds how long an undecided or
 * approved-but-unused approval stays valid (`30s` to `7d`, for example `15m`).
 */
export interface ApplicationOperationApprovalPolicy {
  readonly expiresIn: string;
  /** Plain words shown to the person before they open the approval page. */
  readonly message: string;
  /** Exact validated input fields to show on the approval page. Opt in only to safe fields. */
  readonly preview?: readonly string[];
  /** Named, exact input scopes eligible for a standing policy, with no effect on other inputs. */
  readonly standing?: Readonly<Record<string, Readonly<Record<string, string | number | boolean>>>>;
}

export interface ApplicationApprovalPreviewField {
  readonly field: string;
  readonly value: string;
}

const approvalExpiryPattern = /^([1-9][0-9]{0,6})(s|m|h|d)$/u;
const approvalExpiryUnits: ReadonlyMap<string, number> = new Map([['s', 1_000], ['m', 60_000], ['h', 3_600_000], ['d', 86_400_000]]);

/** Milliseconds an approval stays valid, or undefined for an invalid `expiresIn`. */
export function applicationApprovalExpiryMs(expiresIn: unknown): number | undefined {
  if (typeof expiresIn !== 'string') return undefined;
  const match = approvalExpiryPattern.exec(expiresIn);
  const unit = match ? approvalExpiryUnits.get(match[2] ?? '') : undefined;
  if (!match || unit === undefined) return undefined;
  const milliseconds = Number(match[1]) * unit;
  return milliseconds >= 30_000 && milliseconds <= 7 * 86_400_000 ? milliseconds : undefined;
}

/** Why an approval policy is invalid, or undefined when it is valid. */
export function applicationApprovalPolicyProblem(policy: unknown): string | undefined {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return 'Approval policy must be an object with expiresIn and message.';
  const keys = Object.keys(policy);
  if (keys.some((key) => key !== 'expiresIn' && key !== 'message' && key !== 'preview' && key !== 'standing')) return 'Approval policy accepts only expiresIn, message, preview and standing.';
  const expiresIn = 'expiresIn' in policy ? policy.expiresIn : undefined;
  const message = 'message' in policy ? policy.message : undefined;
  if (applicationApprovalExpiryMs(expiresIn) === undefined) return 'Approval expiresIn must be a duration from 30s to 7d, such as 15m.';
  if (typeof message !== 'string' || !message.trim() || message.length > 500) return 'Approval message must be 1 to 500 characters.';
  if ('preview' in policy && policy.preview !== undefined && (
    !Array.isArray(policy.preview) || policy.preview.length < 1 || policy.preview.length > 12
    || new Set(policy.preview).size !== policy.preview.length
    || policy.preview.some((field: unknown) => typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(field))
  )) return 'Approval preview must name one to 12 distinct input fields.';
  if ('standing' in policy && policy.standing !== undefined && !validStandingScopes(policy.standing)) {
    return 'Standing approval must declare one to 12 named scopes, each matching one to 12 exact scalar input fields.';
  }
  return undefined;
}

function validStandingScopes(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const scopes = Object.entries(value);
  return scopes.length >= 1 && scopes.length <= 12 && scopes.every(([scope, match]) => {
    if (!/^[a-z][a-z0-9-]{0,63}$/u.test(scope) || !match || typeof match !== 'object' || Array.isArray(match)) return false;
    const fields = Object.entries(match);
    return fields.length >= 1 && fields.length <= 12 && fields.every(([field, literal]) =>
      /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(field) && (
        (typeof literal === 'string' && literal.length <= 256)
        || typeof literal === 'boolean' || (typeof literal === 'number' && Number.isFinite(literal))
      ));
  });
}

/** Which path satisfied an approval gate. Never collapsed to `approved: true`. */
export type ApplicationApprovalPath = ApplicationApprovalEvidence['path'];

/** Receipt evidence for one consumed approval. */
export type ApplicationApprovalEvidence = (
  | {
      readonly path: 'user-confirmed';
      readonly reviewId: string;
      /** Validated structured JSON response submitted by the human responder when `responseSchema` was declared. */
      readonly responsePayload?: JsonValue;
      /** Canonical SHA-256 digest (`sha256:<hex>`) of `responsePayload`. */
      readonly responseDigest?: `sha256:${string}`;
      /** Optional suspended workflow/agent attempt identifier associated with this review. */
      readonly suspendedAttemptId?: string;
      /** Optional causal human responder principal identifier bound when deciding the review. */
      readonly responderPrincipalId?: string;
    }
  | { readonly path: 'standing-policy'; readonly policyId: string }
) & {
  readonly decidedAt: string;
  readonly consumedAt: string;
};

export type ApplicationApprovalRefusal = 'denied' | 'expired' | 'used' | 'not-found';

const refusedBrand = Symbol.for('archimancy.application-approval-refused/v1');

/** A retry whose approval was denied, expired, already used, or never belonged to this call. The operation does not run. */
export interface ApplicationApprovalRefusedError {
  readonly [refusedBrand]: true;
}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: avoids TS `declare` fields that break Playwright Babel parsing.
export class ApplicationApprovalRefusedError extends Error {
  readonly reason: ApplicationApprovalRefusal;

  constructor(reason: ApplicationApprovalRefusal) {
    super(reason === 'denied'
      ? 'The approval was denied; the call was not made.'
      : reason === 'expired'
        ? 'The approval expired; the call was not made. Start the call again to request a new approval.'
        : reason === 'used'
          ? 'The approval was already used; the call was not made again.'
          : 'No matching approval exists for this call; the call was not made.');
    this.name = 'ApplicationApprovalRefusedError';
    this.reason = reason;
    Object.defineProperty(this, refusedBrand, { value: true });
  }
}

/** The refusal a thrown value carries, or undefined for anything else. */
export function applicationApprovalRefusal(error: unknown): ApplicationApprovalRefusal | undefined {
  if (!error || typeof error !== 'object' || Object.getOwnPropertyDescriptor(error, refusedBrand)?.value !== true) return undefined;
  const reason = Object.getOwnPropertyDescriptor(error, 'reason')?.value;
  return reason === 'denied' || reason === 'expired' || reason === 'used' || reason === 'not-found' ? reason : undefined;
}

/**
 * Enforces an operation's approval policy at the placement that runs it.
 * `require` returns evidence for a consumed approval of this exact call, or
 * throws `ApplicationApprovalRequiredError` (approval pending) or
 * `ApplicationApprovalRefusedError`.
 */
export interface ApplicationOperationApprovalGate {
  require(request: {
    readonly operation: { readonly id: string; readonly name: string; readonly approval: ApplicationOperationApprovalPolicy };
    readonly requester: { readonly principalId: string; readonly identityId: string; readonly subject: string; readonly clientId?: string };
    readonly inputDigest: string;
    /** Data classified for human review by the operation's declared preview. */
    readonly preview?: readonly ApplicationApprovalPreviewField[];
    /** Matched against the operation's declared scopes using its validated input. */
    readonly standingScope?: string;
    readonly approvalState?: string;
    readonly invocationId: string;
    readonly correlationId?: string;
    /** Origin of the request that reached the placement; a path-only approvals base resolves against it. */
    readonly origin?: string;
    /** Optional JSON Schema contract that a structured human response must satisfy upon approval. */
    readonly responseSchema?: JsonObject;
    /** Optional suspended workflow/agent attempt identifier bound to this pending review for durable resume. */
    readonly suspendedAttemptId?: string;
  }): Promise<ApplicationApprovalEvidence>;
}

/** What an approval page shows. The requester's subject never leaves the server. */
export interface ApplicationApprovalReviewView {
  readonly id: string;
  readonly operationId: string;
  readonly operationName: string;
  readonly message: string;
  readonly status: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired';
  readonly expiresAt: string;
  readonly consumed: boolean;
  readonly preview?: readonly ApplicationApprovalPreviewField[];
  readonly responseSchema?: JsonObject;
  readonly responsePayload?: JsonValue;
  readonly responseDigest?: `sha256:${string}`;
  readonly suspendedAttemptId?: string;
  readonly responderPrincipalId?: string;
}

export type ApplicationApprovalDecisionResult =
  | { readonly outcome: 'decided'; readonly review: ApplicationApprovalReviewView }
  | { readonly outcome: 'replayed'; readonly review: ApplicationApprovalReviewView }
  | { readonly outcome: 'invalid-response'; readonly reason: string }
  | {
      readonly outcome: 'replay-conflict';
      readonly expectedDigest: `sha256:${string}`;
      readonly actualDigest?: `sha256:${string}`;
      readonly reason: string;
    }
  | { readonly outcome: 'not-found' | 'other-user' | 'expired' | 'already-decided' };

/**
 * Reading and deciding call approvals for approval pages. Only the person who
 * started a call (by identity subject) may see or decide its review.
 */
export interface ApplicationApprovalDecisions {
  /** The review `subject` started, or `other-user` / `not-found`. */
  review(id: string, subject: string): Promise<ApplicationApprovalReviewView | 'other-user' | 'not-found'>;
  /** Approve or deny; only the person who started the call may decide. */
  decide(input: {
    readonly id: string;
    readonly subject: string;
    readonly decision: 'approved' | 'denied';
    readonly reason?: string;
    /** Structured JSON form response validated server-side against the review's declared `responseSchema`. */
    readonly responsePayload?: JsonValue;
    /** Optional causal human responder principal identifier recorded alongside the decision. */
    readonly responderPrincipalId?: string;
  }): Promise<ApplicationApprovalDecisionResult>;
}

/** Whether `value` is a well-formed approval retry state. */
export function isApplicationApprovalState(value: unknown): value is string {
  return typeof value === 'string' && statePattern.test(value);
}
