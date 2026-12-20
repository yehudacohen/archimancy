/** @internal Trusted Node preload; observes diagnostics without handling fatal exceptions. */
import { realpathSync, writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isNativeError, isProxy } from 'node:util/types';
import type { ApplicationProcessRuntimeCode } from './application-failure-diagnostics.js';

// Capture formatter intrinsics before the application's main module executes.
const describe = Object.getOwnPropertyDescriptor;
const hasOwn = Object.hasOwn;
const prototypeOf = Object.getPrototypeOf;
const apply = Reflect.apply;
const nativeError = isNativeError, proxy = isProxy;
const nativeStackDescriptor = describe(new Error(), 'stack');
const nativeStackGetter = nativeStackDescriptor && hasOwn(nativeStackDescriptor, 'get') ? nativeStackDescriptor.get : undefined;
const formattingChain: { readonly object: object; readonly prototype: object | null;
  readonly prepare: PropertyDescriptor | undefined; readonly limit: PropertyDescriptor | undefined }[] = [];
for (let cursor: object | null = Error; cursor && formattingChain.length < 4; cursor = prototypeOf(cursor)) {
  formattingChain.push({ object: cursor, prototype: prototypeOf(cursor), prepare: describe(cursor, 'prepareStackTrace'), limit: describe(cursor, 'stackTraceLimit') });
}
const runtimeCodes = {
  ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD: true, ARCHIMANCY_PROVIDER_RUNTIME_SELECTION: true,
  ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED: true, ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED: true,
  ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE: true,
} satisfies Readonly<Record<ApplicationProcessRuntimeCode, true>>;
const byteLength = Buffer.byteLength;
const stringify = JSON.stringify;
const launchToken = new URL(import.meta.url).searchParams.get('diagnosticToken');
const framePrefix = 'ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:' + launchToken + ':';
const maximumMessageBytes = 512;
const maximumEncodedBytes = 4 * Math.ceil((6 * maximumMessageBytes + 256) / 3);
const encode = Buffer.from;
const emit = writeSync;
const create = Object.create;
let startupPhase: string | undefined;

function unchangedData(before: PropertyDescriptor | undefined, after: PropertyDescriptor | undefined): boolean {
  return before === undefined ? after === undefined
    : after !== undefined && hasOwn(before, 'value') && hasOwn(after, 'value') && before.value === after.value;
}
function boundedDataString(object: object, name: string): boolean {
  let cursor: object | null = object;
  for (let depth = 0; cursor && depth < 8; depth++, cursor = prototypeOf(cursor)) {
    if (proxy(cursor)) return false;
    const descriptor = describe(cursor, name);
    if (descriptor) return hasOwn(descriptor, 'value') && typeof descriptor.value === 'string' && descriptor.value.length <= 512;
  }
  return false;
}
function observedStack(object: object): unknown {
  if (proxy(object)) return undefined;
  const descriptor = describe(object, 'stack');
  if (descriptor && hasOwn(descriptor, 'value')) return descriptor.value;
  if (!descriptor || !hasOwn(descriptor, 'get') || !nativeStackGetter || descriptor.get !== nativeStackGetter
    || proxy(object) || !nativeError(object) || !boundedDataString(object, 'name') || !boundedDataString(object, 'message')) return undefined;
  for (const baseline of formattingChain) {
    if (prototypeOf(baseline.object) !== baseline.prototype
      || !unchangedData(baseline.prepare, describe(baseline.object, 'prepareStackTrace'))
      || !unchangedData(baseline.limit, describe(baseline.object, 'stackTraceLimit'))) return undefined;
  }
  // Only the captured Node intrinsic under unchanged formatting, never an
  // application getter/prepareStackTrace. Native lazy materialization retains
  // the original stack/identity; only artifact-local coordinates are emitted.
  return apply(nativeStackGetter, object, []);
}
// typecast: Preserve intrinsic constructor/kind tuple discriminators for this observer.
const nativeKinds = [
  [TypeError, 'TypeError'], [RangeError, 'RangeError'], [SyntaxError, 'SyntaxError'],
  [ReferenceError, 'ReferenceError'], [URIError, 'URIError'], [EvalError, 'EvalError'],
  [AggregateError, 'AggregateError'], [Error, 'Error'],
] as const;
const namedKinds = new Set(['PostgresError']);
// PostgreSQL SQLSTATE class syntax, consistent with the owning readiness
// diagnostic boundary. This is metadata validation, not an error retry policy.
const sqlStateClasses = new Set(['00', '01', '02', '03', '08', '09', '0A', '0B', '0F', '0L', '0P', '0Z',
  '20', '21', '22', '23', '24', '25', '26', '27', '28', '2B', '2D', '2F', '34', '38', '39', '3B', '3D', '3F',
  '40', '42', '44', '53', '54', '55', '57', '58', 'F0', 'HV', 'P0', 'XX']);
const artifactArgument = process.argv[1] ?? '';
let artifactUrl = pathToFileURL(artifactArgument).href;
try { artifactUrl = pathToFileURL(realpathSync(artifactArgument)).href; } catch { /* Diagnostic coordinates remain optional. */ }
const escapedArtifactUrl = artifactUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const frame = new RegExp(`(?:^\\s*at\\s+|\\()${escapedArtifactUrl}:([1-9]\\d{0,9}):([1-9]\\d{0,9})(?:\\)|\\s|$)`);

// Remove only this preload's own CLI flag pair, leaving all other options and
// argv unchanged. The provider inserts this exact URL ahead of the main file.
if (process.execArgv[0] === '--import' && process.execArgv[1] === import.meta.url) {
  process.execArgv.splice(0, 2);
}

// Fixed child observations only. This hook/token is not a security boundary and
// never grants readiness. Stdout phase packets cannot contaminate fatal stderr.
try {
  Object.defineProperty(globalThis, Symbol.for('archimancy.internal.startup-phase/v1'), {
    enumerable: false, configurable: false, writable: false,
    value: (phase: unknown) => {
      try {
        switch (phase) {
          case 'main-module-entered': case 'credential-read-pending': case 'credential-read-completed':
          case 'configuration-read-pending': case 'configuration-read-completed':
          case 'postgres-binding-pending': case 'postgres-binding-completed':
          case 'search-runtime-pending': case 'search-runtime-completed':
          case 'private-constructor-pending': case 'private-constructor-completed':
          case 'private-validation-pending': case 'private-validation-completed':
          case 'runtime-secret-key-pending': case 'runtime-secret-key-completed': case 'listener-bound': break;
          default: return;
        }
        // Retain the child-local frontier even if its separate stdout write
        // fails or reaches the parent after a fatal stderr frame.
        startupPhase = phase;
        if (launchToken === null || !/^[a-f0-9]{32}$/.test(launchToken)) return;
        const envelope = create(null);
        envelope.kind = 'StartupPhase'; envelope.phase = phase;
        const encoded = encode(stringify(envelope), 'utf8').toString('base64');
        if (encoded.length <= maximumEncodedBytes) emit(1, framePrefix + encoded + '\n');
      } catch { /* A phase observation cannot change application execution. */ }
    },
  });
} catch { /* An earlier preload's property cannot disable fatal observation. */ }

process.once('uncaughtExceptionMonitor', (cause: unknown) => {
  try {
    let errorKind = 'Unknown';
    const object = cause && (typeof cause === 'object' || typeof cause === 'function') ? cause : undefined;
    const ownName = object ? describe(object, 'name')?.value : undefined;
    if (typeof ownName === 'string' && namedKinds.has(ownName)) errorKind = ownName;
    else {
      for (const [errorConstructor, kind] of nativeKinds) {
        if (cause instanceof errorConstructor) { errorKind = kind; break; }
      }
    }
    const ownCode = object ? describe(object, 'code')?.value : undefined;
    const runtimeCode = typeof ownCode === 'string' && hasOwn(runtimeCodes, ownCode) ? ownCode : undefined;
    const sqlState = typeof ownCode === 'string' && /^[0-9A-Z]{5}$/.test(ownCode)
      && sqlStateClasses.has(ownCode.slice(0, 2)) ? ownCode : undefined;
    let sourceLocation: { readonly line: number; readonly column: number } | undefined;
    // Native stacks are inspected privately, never emitted. Formatting or
    // accessor failures cannot escape this observer or change fatal handling.
    let stack: unknown;
    try { stack = object ? observedStack(object) : undefined; }
    catch { /* Optional coordinates cannot suppress the kind/code/message frame. */ }
    if (typeof stack === 'string' && stack.length <= 16 * 1024) {
      for (const line of stack.split('\n')) {
        if (!/^\s*at\s/.test(line)) continue;
        const match = frame.exec(line);
        if (!match) continue;
        const lineNumber = Number(match[1]), column = Number(match[2]);
        if (Number.isSafeInteger(lineNumber) && Number.isSafeInteger(column)) {
          sourceLocation = { line: lineNumber, column }; break;
        }
      }
    }
    const ownMessage = object ? describe(object, 'message')?.value : undefined;
    const message = typeof ownMessage === 'string' && byteLength(ownMessage) <= maximumMessageBytes ? ownMessage : undefined;
    const status = typeof ownMessage !== 'string' ? 'message-unavailable' : message === undefined ? 'message-oversize' : undefined;
    const envelope = { kind: errorKind, ...(sqlState ? { sqlState } : {}), ...(runtimeCode ? { runtimeCode } : {}),
      ...(startupPhase ? { startupPhase } : {}),
      ...(sourceLocation ? { sourceLocation } : {}),
      ...(message !== undefined ? { message } : { status }) };
    const encoded = encode(stringify(envelope), 'utf8').toString('base64');
    // Managed stdio can be socketpairs: one synchronous write is not an
    // atomicity guarantee. Parent framing withholds partial encoded data until
    // completion, then decodes before applying full-value Secret redaction.
    if (launchToken !== null && /^[a-f0-9]{32}$/.test(launchToken) && encoded.length <= maximumEncodedBytes) emit(2, framePrefix + encoded + '\n');
  } catch {
    // This observer cannot replace the original exception or fatal exit path.
  }
});
