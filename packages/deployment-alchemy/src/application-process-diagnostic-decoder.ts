/** @internal Private diagnostic transport; decoded records grant no authority. */
import * as Stream from 'effect/Stream';
import { applicationProcessRuntimeCode } from './application-failure-diagnostics.js';

export const applicationProcessDiagnosticFramePrefix = 'ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:';
export const maximumApplicationProcessDiagnosticMessageBytes = 512;
// JSON may escape one raw message byte as six ASCII bytes. Metadata uses only
// fixed kinds/codes and bounded numeric locations; reserve 256 bytes for it.
export const maximumApplicationProcessDiagnosticEncodedBytes = 4 * Math.ceil(
  (6 * maximumApplicationProcessDiagnosticMessageBytes + 256) / 3,
);
export const applicationProcessDiagnosticFrameInvalid = 'APPLICATION_PROCESS_DIAGNOSTIC_FRAME_INVALID\n';
const kinds = new Set(['Unknown', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'URIError', 'EvalError', 'AggregateError', 'PostgresError']);
const sqlStateClasses = new Set(['00', '01', '02', '03', '08', '09', '0A', '0B', '0F', '0L', '0P', '0Z',
  '20', '21', '22', '23', '24', '25', '26', '27', '28', '2B', '2D', '2F', '34', '38', '39', '3B', '3D', '3F',
  '40', '42', '44', '53', '54', '55', '57', '58', 'F0', 'HV', 'P0', 'XX']);
const parse = JSON.parse;
const startupPhases = new Set(['main-module-entered', 'credential-read-pending', 'credential-read-completed',
  'configuration-read-pending', 'configuration-read-completed', 'private-constructor-pending', 'private-constructor-completed',
  'private-validation-pending', 'private-validation-completed', 'runtime-secret-key-pending', 'runtime-secret-key-completed',
  'listener-bound', 'search-runtime-pending', 'search-runtime-completed', 'postgres-binding-pending', 'postgres-binding-completed']);

export interface ApplicationProcessDiagnosticDecoderState {
  readonly mode: 'plain' | 'frame' | 'discard';
  readonly pending: string;
  readonly prefix: string;
  readonly redactMessage: (message: string) => string;
  readonly onValidatedFrame?: (message: string, startupPhase?: string) => void;
  readonly onValidatedPhase?: (phase: string) => void;
}
export function initialApplicationProcessDiagnosticDecoderState(launchToken: string, redactMessage: (message: string) => string = message => message, onValidatedFrame?: (message: string, startupPhase?: string) => void, onValidatedPhase?: (phase: string) => void): ApplicationProcessDiagnosticDecoderState {
  if (!/^[a-f0-9]{32}$/.test(launchToken)) throw new Error('APPLICATION_PROCESS_DIAGNOSTIC_TOKEN_INVALID');
  return { mode: 'plain', pending: '', prefix: applicationProcessDiagnosticFramePrefix + launchToken + ':', redactMessage, ...(onValidatedFrame ? { onValidatedFrame } : {}), ...(onValidatedPhase ? { onValidatedPhase } : {}) };
}

function decode(encoded: string, redactMessage: (message: string) => string, onValidatedFrame?: (message: string, startupPhase?: string) => void, onValidatedPhase?: (phase: string) => void): string {
  try {
    if (encoded.length === 0 || encoded.length > maximumApplicationProcessDiagnosticEncodedBytes
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return applicationProcessDiagnosticFrameInvalid;
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) return applicationProcessDiagnosticFrameInvalid;
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) return applicationProcessDiagnosticFrameInvalid;
    const value: unknown = parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)
      && Object.getOwnPropertyDescriptor(value, 'kind')?.value === 'StartupPhase') {
      const phase: unknown = Object.getOwnPropertyDescriptor(value, 'phase')?.value;
      if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'phase') || typeof phase !== 'string'
        || !startupPhases.has(phase)) return applicationProcessDiagnosticFrameInvalid;
      try { onValidatedPhase?.(phase); } catch {}
      return '';
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['kind', 'sqlState', 'runtimeCode', 'startupPhase', 'sourceLocation', 'message', 'status'].includes(key))) return applicationProcessDiagnosticFrameInvalid;
    if (!Object.hasOwn(value, 'kind')) return applicationProcessDiagnosticFrameInvalid;
    // JSON.parse creates own data fields. Optional inherited values/getters
    // must never influence interpretation, even in a polluted parent realm.
    const own = (key: string): unknown => Object.hasOwn(value, key)
      ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    const kind = own('kind'), sqlState = own('sqlState'), message = own('message'), runtimeCode = own('runtimeCode');
    const status = own('status'), location = own('sourceLocation'), startupPhase = own('startupPhase');
    if (typeof kind !== 'string' || !kinds.has(kind)
      || (runtimeCode !== undefined && !applicationProcessRuntimeCode(runtimeCode))
      || (sqlState !== undefined && (typeof sqlState !== 'string' || !/^[0-9A-Z]{5}$/.test(sqlState)
        || !sqlStateClasses.has(sqlState.slice(0, 2))))) return applicationProcessDiagnosticFrameInvalid;
    if (Object.hasOwn(value, 'startupPhase') && (typeof startupPhase !== 'string' || !startupPhases.has(startupPhase))) return applicationProcessDiagnosticFrameInvalid;
    if (Object.hasOwn(value, 'message') === Object.hasOwn(value, 'status')) return applicationProcessDiagnosticFrameInvalid;
    if (Object.hasOwn(value, 'message') && (typeof message !== 'string'
      || Buffer.byteLength(message) > maximumApplicationProcessDiagnosticMessageBytes)) return applicationProcessDiagnosticFrameInvalid;
    if (Object.hasOwn(value, 'status') && status !== 'message-oversize' && status !== 'message-unavailable') return applicationProcessDiagnosticFrameInvalid;
    let coordinates = '';
    if (location !== undefined) {
      if (!location || typeof location !== 'object' || Array.isArray(location)
        || Object.keys(location).length !== 2 || !Object.hasOwn(location, 'line') || !Object.hasOwn(location, 'column')) return applicationProcessDiagnosticFrameInvalid;
      const line: unknown = Object.getOwnPropertyDescriptor(location, 'line')?.value;
      const column: unknown = Object.getOwnPropertyDescriptor(location, 'column')?.value;
      if (typeof line !== 'number' || typeof column !== 'number' || !Number.isSafeInteger(line) || !Number.isSafeInteger(column)
        || line < 1 || column < 1 || line > 9_999_999_999 || column > 9_999_999_999) return applicationProcessDiagnosticFrameInvalid;
      coordinates = ` line=${line} column=${column}`;
    }
    const header = `[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=${kind}${sqlState ? ` sqlState=${sqlState}` : ''}${runtimeCode ? ` runtimeCode=${runtimeCode}` : ''}${coordinates}]\n`;
    const output = header + (typeof message === 'string' ? safeMessage(redactMessage(message)) : status === 'message-oversize'
      ? 'APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE' : 'APPLICATION_PROCESS_EXCEPTION_MESSAGE_UNAVAILABLE') + '\n';
    // Observation only: an observer failure cannot alter decoding or delivery.
    try { onValidatedFrame?.(output, typeof startupPhase === 'string' ? startupPhase : undefined); } catch {}
    return output;
  } catch { return applicationProcessDiagnosticFrameInvalid; }
}

// Scrub common credential syntax in addition to declared full-value Secrets.
// This is defense in depth, not a claim to recognize every opaque secret.
// The key-name regex relies on the validated 512-byte message cap above.
// Re-examine its cost before increasing that cap; it is not an unbounded scrubber.
function safeMessage(message: string): string {
  return message
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, '$1[REDACTED]@')
    .replace(/\bBearer[ \t]+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:access_token|refresh_token|token|api_key|key|password|secret|credential)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/(["']?)(authorization|proxy-authorization)\1\s*[:=]\s*(?:\[REDACTED\]|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[\s\S]*)/gi, '$1$2$1=[REDACTED]')
    .replace(/(?<![\w$-])(["']?)([a-z_][a-z0-9_-]*(?:password|passwd|secret|token|credential|api[_-]?key|private[_-]?key|access[_-]?key(?:[_-]?id)?|session[_-]?id)[a-z0-9_-]*|password|passwd|secret|token|credential|key|api[_-]?key|private[_-]?key|access[_-]?key(?:[_-]?id)?|session[_-]?id)\1\s*[:=]\s*(?:\[REDACTED\]|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^,;}\]]*)/gi, '$1$2$1=[REDACTED]')
    .split('').map(character => {
      const code = character.charCodeAt(0);
      if (!(code <= 0x1f || (code >= 0x7f && code <= 0x9f)
        || code === 0x061c || code === 0x200e || code === 0x200f
        || (code >= 0x2028 && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069))) return character;
      if (character === '\n') return '\\n';
      if (character === '\r') return '\\r';
      if (character === '\t') return '\\t';
      return '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0');
    }).join('')
    .replaceAll('[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION', '[application-process-message')
    .replaceAll(applicationProcessDiagnosticFramePrefix, '[diagnostic-frame-prefix]');
}

/** @internal Bounded private text observation, never automatic arbitrary-secret safety. */
export function applicationProcessPrivateDiagnosticMessage(message: string, redactMessage: (message: string) => string): string {
  if (Buffer.byteLength(message) > maximumApplicationProcessDiagnosticMessageBytes) return 'APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE';
  const redacted = redactMessage(message);
  if (Buffer.byteLength(redacted) > 8192) return 'APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE';
  const scrubbed = redactMessage(safeMessage(redacted));
  return Buffer.byteLength(scrubbed) <= 8192 ? scrubbed : 'APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE';
}

/** @internal Owner-local decoded stderr only, AFTER streaming Secret redaction.
 * A bounded suffix, not a complete stack, public DTO or arbitrary-secret safety
 * claim. Never reads an Error or invokes an application formatter/accessor. */
export function applicationProcessPrivateDiagnosticTail(prior: string | undefined, message: string): string {
  const bytes = Buffer.from((prior ?? '') + message, 'utf8');
  let start = Math.max(0, bytes.length - 8192);
  // Do not invent a replacement character by cutting a UTF-8 codepoint.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  return bytes.toString('utf8', start);
}

function prefixSuffixLength(value: string, prefix: string): number {
  for (let size = Math.min(prefix.length - 1, value.length); size > 0; size -= 1) {
    if (prefix.startsWith(value.slice(-size))) return size;
  }
  return 0;
}

export function applicationProcessDiagnosticChunk(
  prior: ApplicationProcessDiagnosticDecoderState,
  chunk: string,
): { readonly state: ApplicationProcessDiagnosticDecoderState; readonly messages: readonly string[] } {
  let mode = prior.mode, pending = prior.pending, rest = chunk;
  const messages: string[] = [];
  const state = (mode: ApplicationProcessDiagnosticDecoderState['mode'], pending: string): ApplicationProcessDiagnosticDecoderState => ({ ...prior, mode, pending });
  while (true) {
    if (mode === 'discard') {
      const end = rest.indexOf('\n');
      if (end < 0) return { state: state(mode, ''), messages };
      rest = rest.slice(end + 1); mode = 'plain'; pending = '';
      continue;
    }
    if (mode === 'frame') {
      const end = rest.indexOf('\n');
      const fragment = end < 0 ? rest : rest.slice(0, end);
      if (/[^A-Za-z0-9+/=]/.test(fragment) || pending.length + fragment.length > maximumApplicationProcessDiagnosticEncodedBytes) {
        messages.push(applicationProcessDiagnosticFrameInvalid); pending = '';
        if (end < 0) return { state: state('discard', ''), messages };
      } else if (end < 0) {
        return { state: state(mode, pending + fragment), messages };
      } else {
        const decoded = decode(pending + fragment, prior.redactMessage, prior.onValidatedFrame, prior.onValidatedPhase);
        if (decoded) messages.push(decoded);
        pending = '';
      }
      rest = rest.slice(end + 1); mode = 'plain';
      continue;
    }
    const text = pending + rest;
    const start = text.indexOf(prior.prefix);
    if (start < 0) {
      const held = prefixSuffixLength(text, prior.prefix), ordinary = text.slice(0, text.length - held);
      if (ordinary) messages.push(ordinary);
      return { state: state('plain', held ? text.slice(-held) : ''), messages };
    }
    if (start > 0) messages.push(text.slice(0, start));
    rest = text.slice(start + prior.prefix.length); mode = 'frame'; pending = '';
  }
}

export function applicationProcessDiagnosticEnd(state: ApplicationProcessDiagnosticDecoderState): readonly string[] {
  // A plain prefix fragment has no encoded payload and may be ordinary text.
  // Every recognized incomplete frame is withheld, never logged as base64.
  return state.mode === 'frame' ? [applicationProcessDiagnosticFrameInvalid]
    : state.mode === 'plain' && state.pending ? [state.pending] : [];
}

export function applicationProcessDiagnosticFrames<E, R>(stream: Stream.Stream<string, E, R>, launchToken: string, redactMessage: (message: string) => string, onValidatedFrame?: (message: string, startupPhase?: string) => void, onValidatedPhase?: (phase: string) => void): Stream.Stream<string, E, R> {
  return stream.pipe(Stream.mapAccum(() => initialApplicationProcessDiagnosticDecoderState(launchToken, redactMessage, onValidatedFrame, onValidatedPhase),
    (state, chunk) => {
      const next = applicationProcessDiagnosticChunk(state, chunk);
      // typecast: Preserve the public Stream.mapAccum state/output tuple.
      return [next.state, next.messages] as const;
    }, { onHalt: applicationProcessDiagnosticEnd }));
}
