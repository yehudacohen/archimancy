import { canonicalJsonV1String } from './canonical-json.js';

/** Versioned DATA only. Decoding never issues identity, operation or read authority. */
export interface ApplicationPublicInvocationRequestV2 {
  readonly operationId: string;
  readonly origin: string;
  readonly inputDigest: string;
  readonly idempotencyKey: string;
  readonly deadlineUnixMs: number;
}

export interface ApplicationPublicInvocationDataV2 extends ApplicationPublicInvocationRequestV2 {
  readonly apiVersion: 'archimancy.public-invocation/v2';
  readonly subject: 'public-invocation';
  readonly purpose: 'invoke';
  readonly receiptId: string;
  readonly application: string;
  readonly operationVersion: string;
  readonly catalogRevision: string;
  readonly authorityRevision: string;
  readonly policyRevision: string;
  readonly issuedAtUnixMs: number;
  readonly expiresAtUnixMs: number;
}

export interface ApplicationPublicCommandCarrierDataV2 {
  readonly apiVersion: 'archimancy.public-command-carrier/v2';
  readonly invocation: ApplicationPublicInvocationDataV2;
  readonly commandOperationId: string;
  readonly commandInputDigest: string;
}

const maximumBytes = 8_192;
const maximumLifetimeMs = 60_000;
const invalid = (): never => { throw new Error('PUBLIC_INVOCATION_DATA_INVALID'); };
function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) return invalid();
  const own = Object.keys(value);
  if (own.length !== names.length || own.some(key => !names.includes(key))) return invalid();
  return Object.fromEntries(Object.entries(value));
}
function parse(text: string): unknown {
  // String-only intake avoids invoking arbitrary object getters/toJSON/proxies.
  if (typeof text !== 'string' || text.length > maximumBytes
    || new TextEncoder().encode(text).byteLength > maximumBytes) return invalid();
  try { return JSON.parse(text); } catch { return invalid(); }
}
function literal(value: unknown, maximum = 256): string {
  if (typeof value !== 'string' || !value.length || value.length > maximum
    || value.trim() !== value || /[\p{Cc}\p{Cs}]/u.test(value)) return invalid();
  return value;
}
function operation(value: unknown): string {
  const result = literal(value, 1_024);
  if (!/^archimancy:\/\/[^\s?#]+$/u.test(result)) return invalid();
  return result;
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) return invalid();
  return value;
}
function origin(value: unknown): string {
  const result = literal(value, 2_048);
  try {
    const url = new URL(result);
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== result
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return invalid();
  } catch { return invalid(); }
  // This is canonical DATA, not selection of an insecure-origin exception.
  return result;
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}
const requestFields = ['operationId', 'origin', 'inputDigest', 'idempotencyKey', 'deadlineUnixMs'];
function request(value: unknown): ApplicationPublicInvocationRequestV2 {
  const row = fields(value, requestFields);
  return Object.freeze({ operationId: operation(row.operationId), origin: origin(row.origin),
    inputDigest: digest(row.inputDigest), idempotencyKey: literal(row.idempotencyKey),
    deadlineUnixMs: time(row.deadlineUnixMs) });
}

/** Copies closed bounded request DATA; no route/admission is selected. */
export function decodeApplicationPublicInvocationRequestV2(text: string): ApplicationPublicInvocationRequestV2 {
  return request(parse(text));
}

function invocation(value: unknown): ApplicationPublicInvocationDataV2 {
  const row = fields(value, [...requestFields, 'apiVersion', 'subject', 'purpose', 'receiptId', 'application',
    'operationVersion', 'catalogRevision', 'authorityRevision', 'policyRevision', 'issuedAtUnixMs', 'expiresAtUnixMs']);
  if (row.apiVersion !== 'archimancy.public-invocation/v2' || row.subject !== 'public-invocation'
    || row.purpose !== 'invoke' || typeof row.receiptId !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(row.receiptId)) return invalid();
  const issuedAtUnixMs = time(row.issuedAtUnixMs), expiresAtUnixMs = time(row.expiresAtUnixMs);
  const deadlineUnixMs = time(row.deadlineUnixMs);
  if (expiresAtUnixMs <= issuedAtUnixMs || expiresAtUnixMs > deadlineUnixMs
    || expiresAtUnixMs - issuedAtUnixMs > maximumLifetimeMs) return invalid();
  return Object.freeze({
    apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
    receiptId: row.receiptId, application: literal(row.application), operationId: operation(row.operationId),
    operationVersion: literal(row.operationVersion), catalogRevision: literal(row.catalogRevision),
    authorityRevision: literal(row.authorityRevision), policyRevision: literal(row.policyRevision),
    origin: origin(row.origin), inputDigest: digest(row.inputDigest), idempotencyKey: literal(row.idempotencyKey),
    deadlineUnixMs, issuedAtUnixMs, expiresAtUnixMs,
  });
}

/** Valid shape/bytes never establish that a canonical owner issued this record. */
export function decodeApplicationPublicInvocationDataV2(text: string): ApplicationPublicInvocationDataV2 {
  return invocation(parse(text));
}

/** Stable original coordinates: revisions, credential/session/receipt identity,
 * time windows and deadlines are deliberately absent. No digest is authority. */
export function applicationPublicInvocationOriginalKeyV2(application: string, operationId: string, idempotencyKey: string): string {
  return canonicalJsonV1String({ apiVersion: 'archimancy.public-invocation-original/v2',
    application: literal(application), operationId: operation(operationId), idempotencyKey: literal(idempotencyKey) });
}

/** Native propagation DATA only. The native owner must restore/revalidate the
 * original canonical receipt and separately admit the exact child operation. */
export function decodeApplicationPublicCommandCarrierDataV2(text: string): ApplicationPublicCommandCarrierDataV2 {
  const row = fields(parse(text), ['apiVersion', 'invocation', 'commandOperationId', 'commandInputDigest']);
  if (row.apiVersion !== 'archimancy.public-command-carrier/v2') return invalid();
  return Object.freeze({ apiVersion: 'archimancy.public-command-carrier/v2', invocation: invocation(row.invocation),
    commandOperationId: operation(row.commandOperationId), commandInputDigest: digest(row.commandInputDigest) });
}
