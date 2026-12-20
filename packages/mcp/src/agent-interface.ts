/**
 * Agent-interface conventions for MCP tools whose answers an agent acts on.
 *
 * The transport (`ApplicationMcpServerRuntime`) owns admission, tool scopes,
 * per-principal and per-client rate limits, audit and the URL-elicitation
 * approval of a gated operation. These conventions cover what a tool answers:
 *
 * - one envelope, `status: ok | refused | unavailable | approval-required`, with
 *   `code`, `evidenceClass`, `asOf` and `notice`, so an agent can tell a typed
 *   refusal from missing data and observed facts from claims or fixtures;
 * - a catalog of typed refusal codes with fixed notices (a notice never echoes
 *   request values);
 * - a reviewed tool allowlist checked where the server is declared;
 * - an approval-required handoff that carries only where a person approves,
 *   never the power to approve;
 * - per-principal product limits answered as typed refusals.
 *
 * Nothing here grants authority: operation authority still decides every call.
 */

import { ApplicationRequestError } from '@archimancy/core';

export const agentAnswerStatuses = ['ok', 'refused', 'unavailable', 'approval-required'] as const;
export type AgentAnswerStatus = typeof agentAnswerStatuses[number];

/** What an answer's facts rest on. The evidence classes are the product's own vocabulary. */
export interface AgentAnswerDisclosure {
  readonly evidenceClass: string;
  /** The exact UTC instant the facts were read at. */
  readonly asOf: string;
  readonly notice?: string;
}

export type AgentOkAnswer<TFields extends object> = { readonly status: 'ok' } & AgentAnswerDisclosure & TFields;
export type AgentRefusedAnswer<TCode extends string = string> = {
  readonly status: 'refused';
  readonly code: TCode;
  readonly notice: string;
} & Partial<AgentAnswerDisclosure>;
export type AgentUnavailableAnswer<TCode extends string = string> = {
  readonly status: 'unavailable';
  readonly code: TCode;
  readonly notice: string;
  readonly retryAfterSeconds?: number;
} & Partial<AgentAnswerDisclosure>;
export type AgentApprovalRequiredAnswer<TCode extends string = string, TFields extends object = Record<never, never>> = {
  readonly status: 'approval-required';
  readonly code: TCode;
  /** Where the person reviews and decides: an https URL or an absolute path on the application origin. */
  readonly approvalUrl: string;
  readonly expiresAt?: string;
} & AgentAnswerDisclosure & TFields;

export type AgentAnswer<TFields extends object = Record<never, never>, TCode extends string = string> =
  | AgentOkAnswer<TFields>
  | AgentRefusedAnswer<TCode>
  | AgentUnavailableAnswer<TCode>
  | AgentApprovalRequiredAnswer<TCode, Partial<TFields>>;

/**
 * The envelope's fields as an ArkType definition (plain data), for a view's
 * output schema: `type({ ...agentAnswerDefinition, 'items?': Item.array() })`.
 * Tool-specific fields stay optional because a refusal carries none of them.
 */
export const agentAnswerDefinition = Object.freeze({
  status: "'ok' | 'refused' | 'unavailable' | 'approval-required'",
  'code?': 'string',
  'evidenceClass?': 'string',
  'asOf?': 'string',
  'notice?': 'string',
  'approvalUrl?': 'string',
  'expiresAt?': 'string',
  'retryAfterSeconds?': 'number',
} as const);

const refusalCodePattern = /^[a-z][a-z0-9_-]{0,63}(?:\.[a-z0-9][a-z0-9_-]{0,63}){1,3}$/u;
const maximumNoticeLength = 300;

function assertInstant(value: string, field: string): void {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new TypeError(`${field} must be an exact UTC instant (ISO 8601 with milliseconds and Z).`);
  }
}

function assertNotice(value: string, field: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > maximumNoticeLength) {
    throw new TypeError(`${field} must be 1-${maximumNoticeLength} characters.`);
  }
}

function disclosure(value: AgentAnswerDisclosure): AgentAnswerDisclosure {
  if (typeof value.evidenceClass !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/u.test(value.evidenceClass)) {
    throw new TypeError('evidenceClass must be a lowercase identifier.');
  }
  assertInstant(value.asOf, 'asOf');
  if (value.notice !== undefined) assertNotice(value.notice, 'notice');
  return { evidenceClass: value.evidenceClass, asOf: value.asOf, ...(value.notice === undefined ? {} : { notice: value.notice }) };
}

/** An `ok` answer: the disclosure first, then the tool's fields (which may not reuse envelope names). */
export function agentOk<TFields extends object>(answerDisclosure: AgentAnswerDisclosure, fields: TFields): AgentOkAnswer<TFields> {
  for (const key of Object.keys(fields)) {
    if (
      key === 'status'
      || key === 'code'
      || key === 'evidenceClass'
      || key === 'asOf'
      || key === 'notice'
      || key === 'approvalUrl'
      || key === 'expiresAt'
      || key === 'retryAfterSeconds'
    ) {
      throw new TypeError(`Answer field ${key} is reserved by the envelope.`);
    }
  }
  return { status: 'ok', ...disclosure(answerDisclosure), ...fields };
}

/** The HTTP status a typed refusal is declared with: the request was understood and refused. */
export const agentRefusalStatus = 422;

/**
 * A thrown typed refusal: a command's policy, a view or a helper ends with it and the tool answers it as `refused`
 * with its code and notice. It is a declared client error (`ApplicationRequestError`), so every gateway and the
 * MCP server carry its code and notice to the caller instead of answering an internal failure.
 */
export class AgentRefusalError<TCode extends string = string> extends ApplicationRequestError {
  declare readonly code: TCode;
  declare readonly notice: string;
  constructor(code: TCode, notice: string) {
    super(agentRefusalStatus, code, `${code}: ${notice}`, { notice });
    this.name = 'AgentRefusalError';
  }
}

export interface AgentRefusalCatalog<TCode extends string> {
  readonly codes: readonly TCode[];
  has(code: string): code is TCode;
  notice(code: TCode): string;
  refused(code: TCode, answerDisclosure?: AgentAnswerDisclosure): AgentRefusedAnswer<TCode>;
  unavailable(code: TCode, options?: { readonly retryAfterSeconds?: number; readonly disclosure?: AgentAnswerDisclosure }): AgentUnavailableAnswer<TCode>;
  /** The throwable form, for code that cannot return an answer (a command's policy, a nested helper). */
  error(code: TCode): AgentRefusalError<TCode>;
  /** The answer for a caught error of this catalog; any other error is rethrown unchanged. */
  answer(error: unknown, answerDisclosure?: AgentAnswerDisclosure): AgentRefusedAnswer<TCode>;
}

/**
 * Declares a tool family's typed refusal codes and their fixed notices. Codes
 * are dotted lowercase (`area.reason`), notices are static text: a notice is
 * shown to agents and recorded, so it never carries request values.
 */
export function defineAgentRefusals<const TNotices extends Readonly<Record<string, string>>>(notices: TNotices): AgentRefusalCatalog<keyof TNotices & string> {
  type Code = keyof TNotices & string;
  // typecast: Object.keys of the declared notices record lists exactly its codes.
  const codes = Object.keys(notices) as Code[];
  if (codes.length === 0) throw new TypeError('A refusal catalog declares at least one code.');
  for (const code of codes) {
    if (!refusalCodePattern.test(code)) throw new TypeError(`Refusal code ${code} must be dotted lowercase, such as area.reason.`);
    assertNotice(String(notices[code]), `Notice of ${code}`);
  }
  const known = new Set<string>(codes);
  const has = (code: string): code is Code => known.has(code);
  const noticeOf = (code: Code): string => {
    if (!has(code)) throw new TypeError(`Unknown refusal code ${code}.`);
    return String(notices[code]);
  };
  return Object.freeze({
    codes: Object.freeze([...codes]),
    has,
    notice: noticeOf,
    refused: (code: Code, answerDisclosure?: AgentAnswerDisclosure) => ({
      status: 'refused' as const, code, ...(answerDisclosure ? disclosure(answerDisclosure) : {}), notice: noticeOf(code),
    }),
    unavailable: (code: Code, options: { readonly retryAfterSeconds?: number; readonly disclosure?: AgentAnswerDisclosure } = {}) => {
      if (options.retryAfterSeconds !== undefined && (!Number.isSafeInteger(options.retryAfterSeconds) || options.retryAfterSeconds < 1)) {
        throw new TypeError('retryAfterSeconds must be a positive integer.');
      }
      return {
        status: 'unavailable' as const, code, ...(options.disclosure ? disclosure(options.disclosure) : {}), notice: noticeOf(code),
        ...(options.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: options.retryAfterSeconds }),
      };
    },
    error: (code: Code) => new AgentRefusalError(code, noticeOf(code)),
    answer: (error: unknown, answerDisclosure?: AgentAnswerDisclosure) => {
      if (error instanceof AgentRefusalError && has(error.code)) {
        return { status: 'refused' as const, code: error.code, ...(answerDisclosure ? disclosure(answerDisclosure) : {}), notice: noticeOf(error.code) };
      }
      throw error;
    },
  });
}

/**
 * Hands a decision to a person: the agent receives where the person reviews
 * it, never a link or token that completes it. The URL is an https URL or an
 * absolute path on the application origin, without credentials.
 */
export function agentApprovalRequired<TCode extends string, TFields extends object = Record<never, never>>(input: {
  readonly code: TCode;
  readonly approvalUrl: string;
  readonly expiresAt?: string;
  readonly disclosure: AgentAnswerDisclosure;
  readonly fields?: TFields;
}): AgentApprovalRequiredAnswer<TCode, TFields> {
  if (!refusalCodePattern.test(input.code)) throw new TypeError('An approval-required code must be dotted lowercase.');
  assertApprovalUrl(input.approvalUrl);
  if (input.expiresAt !== undefined) assertInstant(input.expiresAt, 'expiresAt');
  for (const key of Object.keys(input.fields ?? {})) {
    if (['status', 'code', 'approvalUrl', 'expiresAt', 'evidenceClass', 'asOf', 'notice'].includes(key)) {
      throw new TypeError(`Answer field ${key} is reserved by the envelope.`);
    }
  }
  return {
    status: 'approval-required', code: input.code, ...disclosure(input.disclosure), approvalUrl: input.approvalUrl,
    // typecast: absent fields are the empty record, which every optional field set accepts.
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }), ...(input.fields ?? ({} as TFields)),
  };
}

function assertApprovalUrl(value: string): void {
  if (typeof value !== 'string' || value.length > 2_048) throw new TypeError('approvalUrl must be at most 2048 characters.');
  if (value.startsWith('/') && !value.startsWith('//')) {
    if (/[\s\\]/u.test(value)) throw new TypeError('approvalUrl must be a plain absolute path.');
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('approvalUrl must be an https URL or an absolute path.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new TypeError('approvalUrl must be an https URL without credentials.');
  }
}

/** A reviewed agent tool: its operation is on the allowlist and its scopes are declared ones. */
export interface AgentToolSelection<TOperation> {
  readonly name: string;
  readonly operation: TOperation;
  readonly scopes?: readonly string[];
}

/**
 * Checks a server's tool selection against its reviewed allowlist before the
 * server is declared: every tool's operation was reviewed, every reviewed
 * operation is still selected (a stale entry is an unreviewed removal), tool
 * names are unique, and every tool scope is one the server declares.
 */
export function reviewedAgentTools<TOperation, const TTool extends AgentToolSelection<TOperation>>(
  tools: readonly TTool[],
  review: { readonly operations: Iterable<NoInfer<TOperation>>; readonly scopes?: readonly string[] },
): readonly TTool[] {
  const reviewed = new Set(review.operations);
  const declaredScopes = review.scopes ? new Set(review.scopes) : undefined;
  const names = new Set<string>();
  const selected = new Set<TOperation>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Agent tool ${tool.name} is selected twice.`);
    names.add(tool.name);
    if (!reviewed.has(tool.operation)) throw new Error(`Agent tool ${tool.name} exposes an unreviewed operation.`);
    selected.add(tool.operation);
    for (const scope of tool.scopes ?? []) {
      if (declaredScopes && !declaredScopes.has(scope)) throw new Error(`Agent tool ${tool.name} requires undeclared scope ${scope}.`);
    }
  }
  for (const operation of reviewed) {
    if (!selected.has(operation)) throw new Error('A reviewed agent operation is no longer selected; remove it from the allowlist.');
  }
  return tools;
}

/** A product limit per principal, such as open requests per agent. */
export interface AgentPrincipalLimit {
  /** A lowercase identifier; the refusal code is `limit.<name>`. */
  readonly name: string;
  readonly maximum: number;
}

/**
 * The refusal for a principal at or over one of its limits, or undefined when
 * one more is allowed. `used` counts what the principal already holds.
 */
export function principalLimitRefusal(limit: AgentPrincipalLimit, used: number): AgentRefusedAnswer<`limit.${string}`> | undefined {
  if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(limit.name)) throw new TypeError('A principal limit name must be a lowercase identifier.');
  if (!Number.isSafeInteger(limit.maximum) || limit.maximum < 0) throw new TypeError('A principal limit maximum must be a nonnegative integer.');
  if (!Number.isSafeInteger(used) || used < 0) throw new TypeError('Used must be a nonnegative integer.');
  if (used < limit.maximum) return undefined;
  return { status: 'refused', code: `limit.${limit.name}`, notice: 'This principal has reached its limit for this action.' };
}
