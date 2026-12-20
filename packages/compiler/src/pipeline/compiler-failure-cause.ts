import { isNativeError, isProxy } from 'node:util/types';

const errorClasses = Object.freeze(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'AggregateError', 'other'] as const);
/**
 * The underlying error of a compiler refusal, so it names its cause: its
 * class, its leading error code, a bounded first line of its message with
 * absolute paths, NAME=value assignments, secret-named key=value and JSON
 * fields, Bearer/Basic credentials and URL credentials redacted, and the
 * framework source file and line it was thrown from (file name only). Private
 * diagnostic text: callers keep it in private receipts.
 */
export type CompilerFailureCause = Readonly<{
  errorClass: typeof errorClasses[number];
  code?: string;
  message?: string;
  at?: string;
}>;
const errorCode = /^[A-Z][A-Z0-9_]{2,95}$/u;
const causeMessageLimit = 800;
const frameLocation = /^[A-Za-z0-9_.-]{1,96}\.(?:m?[jt]s|cjs):\d{1,7}$/u;

// A key names a secret when its last word is one of these (`db_password`, `access_token`, `client_secret`, `x-api-key`);
// `tokenKey`, `secretName` or `tokens` name something else and stay readable.
const secretKey = String.raw`[A-Za-z0-9_.-]{0,64}?(?:password|passwd|passphrase|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|credentials?|authorization|cookie)`;
const secretAssignment = new RegExp(String.raw`(?<![A-Za-z0-9_.-])(${secretKey})(\s*=\s*)(?:"(?:[^"\\]|\\.)*"?|'[^']*'?|[^\s'"\u0060&,;]+)`, 'giu');
const secretJsonField = new RegExp(String.raw`("${secretKey}"\s*:\s*)"(?:[^"\\]|\\.)*("?)`, 'giu');
// An HTTP credential: Bearer/Basic and a token-shaped value (a digit, capital or base64 symbol), not a following word.
const authorizationCredential = /\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/-]{8,}=*)/giu;
const credentialShaped = /[0-9A-Z+/=]/u;
// Redaction scans a bounded prefix of the first line; only the first 800 characters are kept.
const redactionScanLimit = 4096;

/** Redacts paths, NAME=value assignments, secret-named key=value and JSON fields, Bearer/Basic credentials and URL
 * credentials; first line only. Idempotent, so the strict decoder can require an already redacted message. */
export function redactedCompilerFailureMessage(text: string): string {
  const line = (text.split(/\r?\n/u, 1)[0] ?? '').slice(0, redactionScanLimit);
  return line
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/giu, match => `${match.slice(0, match.indexOf('://') + 3)}<redacted>@`)
    .replace(authorizationCredential, (match, scheme: string, space: string, value: string) =>
      credentialShaped.test(value.slice(1)) ? `${scheme}${space}<redacted>` : match)
    .replace(secretJsonField, (_match, field: string, close: string) => `${field}"<redacted>${close}`)
    .replace(secretAssignment, '$1$2<redacted>')
    .replace(/\b([A-Z][A-Z0-9_]{1,63})=[^\s'"`]+/gu, '$1=<redacted>')
    // Paths last, so a credential containing `/` is redacted whole rather than split.
    .replace(/(?:file:\/\/)?(?:[A-Za-z]:)?(?:\/[^\s'"`()<>,;]+){2,}/gu, path => `<path>/${path.split('/').at(-1) ?? ''}`)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are removed from diagnostic text.
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .slice(0, causeMessageLimit);
}

function dataField(value: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(value, key);
  return field && Object.hasOwn(field, 'value') ? field.value : undefined;
}

/** The engine's own stack text: a data field, or V8's built-in accessor; never an authored getter. */
function nativeStack(cause: Error): unknown {
  // Formatting the stack can read message and name; skip it when either is an authored accessor.
  for (const key of ['message', 'name']) {
    const own = Object.getOwnPropertyDescriptor(cause, key);
    if (own && !Object.hasOwn(own, 'value')) return;
  }
  const field = Object.getOwnPropertyDescriptor(cause, 'stack');
  if (!field) return;
  if (Object.hasOwn(field, 'value')) return field.value;
  const get = field.get;
  if (typeof get !== 'function' || isProxy(get) || !/\{\s*\[native code\]\s*\}$/u.test(Function.prototype.toString.call(get))) return;
  try { return Reflect.apply(get, cause, []); } catch { return; }
}

const bundlerMessageLimit = 5;

/** A bundler failure as one line. esbuild's message lists each error on its own
 * line (`file:line:column: ERROR: text`); keep each one's file name, line and
 * text, so a refusal names the build errors instead of only their count. */
function bundlerFailureText(message: string): string | undefined {
  const [head, ...rest] = message.split(/\r?\n/u);
  if (!head || !/^Build failed with \d+ errors?:?$/u.test(head)) return;
  const errors = rest.flatMap(line => {
    const match = /^(?:.*[\\/])?([^\\/:]+):(\d+):\d+: ERROR: (.+)$/u.exec(line.trim());
    return match ? [`${match[1]}:${match[2]}: ${match[3]}`] : [];
  });
  if (!errors.length) return;
  const more = errors.length > bundlerMessageLimit ? `; +${errors.length - bundlerMessageLimit} more` : '';
  return `${head} ${errors.slice(0, bundlerMessageLimit).join('; ')}${more}`;
}

/** Describes exactly this native error. Reads only own and prototype data
 * fields; never an authored getter or proxy trap. */
export function compilerFailureCause(cause: unknown): CompilerFailureCause | undefined {
  if (!isNativeError(cause) || isProxy(cause)) return;
  let name: unknown;
  for (let target: object | null = cause, depth = 0; target && depth < 8 && name === undefined; depth += 1) {
    if (isProxy(target)) return;
    name = dataField(target, 'name');
    target = Object.getPrototypeOf(target);
  }
  const errorClass = errorClasses.find(value => value === name) ?? 'other';
  const message = dataField(cause, 'message');
  const ownCode = dataField(cause, 'code');
  const leading = typeof message === 'string' ? /^([A-Z][A-Z0-9_]{2,95})(?::|\s|$)/u.exec(message)?.[1] : undefined;
  const code = typeof ownCode === 'string' && errorCode.test(ownCode) ? ownCode : leading;
  const stack = nativeStack(cause);
  // The first stack frame in a source file, by file name and line only.
  const at = typeof stack === 'string'
    ? [...stack.matchAll(/\n\s+at (?:.*?\()?(?:file:\/\/)?[^\s()]*\/([^\s/()]+?):(\d+):\d+\)?/gu)]
      .map(frame => `${frame[1]}:${frame[2]}`).find(location => frameLocation.test(location))
    : undefined;
  const bundler = typeof message === 'string' ? bundlerFailureText(message) : undefined;
  const text = bundler !== undefined ? redactedCompilerFailureMessage(bundler)
    : typeof message === 'string' ? redactedCompilerFailureMessage(message) : '';
  return Object.freeze({ errorClass, ...(code ? { code } : {}), ...(text ? { message: text } : {}),
    ...(at ? { at } : {}) });
}

/** Describes the innermost native error of a refusal: it follows `cause` data
 * fields and an AggregateError's first error, at most eight levels deep. A
 * wrapping refusal names where it failed; the innermost error names why. */
export function compilerFailureRootCause(cause: unknown): CompilerFailureCause | undefined {
  let current = cause;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!isNativeError(current) || isProxy(current)) break;
    const inner = dataField(current, 'cause');
    const errors = dataField(current, 'errors');
    const next = isNativeError(inner) && !isProxy(inner) ? inner
      : Array.isArray(errors) && !isProxy(errors) && isNativeError(errors[0]) && !isProxy(errors[0]) ? errors[0] : undefined;
    if (!next) break;
    current = next;
  }
  return compilerFailureCause(current);
}

/** Strict decoder: accepts only an already redacted, bounded cause. */
export function readCompilerFailureCause(value: unknown): CompilerFailureCause | undefined {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return;
  const keys = Reflect.ownKeys(value);
  if (!keys.includes('errorClass') || keys.some(key => key !== 'errorClass' && key !== 'code' && key !== 'message' && key !== 'at')) return;
  const own = (key: string): unknown => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined;
  };
  const errorClass = errorClasses.find(name => name === own('errorClass'));
  const code = own('code'), message = own('message'), at = own('at');
  if (!errorClass) return;
  if (keys.includes('code') && (typeof code !== 'string' || !errorCode.test(code))) return;
  if (keys.includes('message') && (typeof message !== 'string' || message.length > causeMessageLimit
    || redactedCompilerFailureMessage(message) !== message)) return;
  if (keys.includes('at') && (typeof at !== 'string' || !frameLocation.test(at))) return;
  return Object.freeze({ errorClass, ...(typeof code === 'string' ? { code } : {}),
    ...(typeof message === 'string' ? { message } : {}), ...(typeof at === 'string' ? { at } : {}) });
}

/** One line for primitive-only receipts, e.g. `Error: CODE check=x (file.js:12)`. */
export function formatCompilerFailureCause(cause: CompilerFailureCause): string {
  const text = cause.message ?? cause.code ?? '';
  return `${cause.errorClass}${text ? `: ${text}` : ''}${cause.at ? ` (${cause.at})` : ''}`;
}
