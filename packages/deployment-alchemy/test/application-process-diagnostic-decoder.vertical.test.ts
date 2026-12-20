import { makeCommandRedactor } from 'alchemy/Command/Redaction';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import * as Stream from 'effect/Stream';
import { expect, it } from 'vitest';
import { applicationProcessDiagnosticChunk, applicationProcessDiagnosticEnd,
  applicationProcessDiagnosticFrameInvalid, applicationProcessDiagnosticFramePrefix, applicationProcessDiagnosticFrames, applicationProcessPrivateDiagnosticMessage, applicationProcessPrivateDiagnosticTail,
  initialApplicationProcessDiagnosticDecoderState, maximumApplicationProcessDiagnosticEncodedBytes } from '../src/application-process-diagnostic-decoder.js';

const launchToken = '0123456789abcdef0123456789abcdef';
const launchPrefix = applicationProcessDiagnosticFramePrefix + launchToken + ':';
const secret = 'neutral-"quoted\nnewline-secret';
function frame(value: unknown) {
  return launchPrefix + Buffer.from(JSON.stringify(value)).toString('base64') + '\n';
}
function consume(chunks: readonly string[]) {
  let state = initialApplicationProcessDiagnosticDecoderState(launchToken);
  const messages: string[] = [];
  for (const chunk of chunks) {
    const next = applicationProcessDiagnosticChunk(state, chunk); state = next.state;
    expect(Buffer.byteLength(state.pending)).toBeLessThanOrEqual(maximumApplicationProcessDiagnosticEncodedBytes);
    messages.push(...next.messages);
  }
  messages.push(...applicationProcessDiagnosticEnd(state));
  return messages.join('');
}
it.each(['private-validation-pending', 'private-validation-completed'])('preserves only a validated %s phase', phase => {
  const observed: string[] = [];
  const result = applicationProcessDiagnosticChunk(initialApplicationProcessDiagnosticDecoderState(launchToken, value => value, undefined, value => observed.push(value)), frame({ kind: 'StartupPhase', phase }));
  expect(result.messages).toEqual([]); expect(observed).toEqual([phase]);
  expect(consume([frame({ kind: 'StartupPhase', phase: phase + '-PRIVATE' })])).toBe(applicationProcessDiagnosticFrameInvalid);
});
const valid = { kind: 'Error', sqlState: '23505', message: 'NEUTRAL_FAILURE:' + secret, sourceLocation: { line: 2, column: 7 } };
const human = '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error sqlState=23505 line=2 column=7]\nNEUTRAL_FAILURE:' + secret.replaceAll('\n', '\\n') + '\n';

it('retains only a UTF-8 bounded suffix of already decoded private stderr', () => {
  const message = '🧭'.repeat(8192) + '\nError: NEUTRAL_PRIVATE_FAILURE\n    at neutral (file:///neutral.mjs:1:2)\n';
  const tail = applicationProcessPrivateDiagnosticTail(undefined, message);
  expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(8192);
  expect(tail).not.toContain('\ufffd');
  expect(tail.endsWith('at neutral (file:///neutral.mjs:1:2)\n')).toBe(true);
  expect(applicationProcessPrivateDiagnosticTail(tail, 'next\n')).toBe(applicationProcessPrivateDiagnosticTail(undefined, message + 'next\n'));
});

it('retains the private stderr tail after existing split-Secret streaming redaction', async () => {
  const redactor = makeCommandRedactor({ SECRET: Redacted.make(secret) });
  let tail: string | undefined;
  await Effect.runPromise(Stream.fromIterable(['x'.repeat(32768), secret.slice(0, 9), secret.slice(9), '\n    at neutral\n'])
    .pipe(redactor.stream, Stream.runForEach(message => Effect.sync(() => { tail = applicationProcessPrivateDiagnosticTail(tail, message); }))));
  expect(Buffer.byteLength(tail ?? '')).toBeLessThanOrEqual(8192);
  expect(tail).toContain('[REDACTED]\n    at neutral\n');
  expect(tail).not.toContain(secret);
});

it('delivers the same-frame exception frontier independently of delayed stdout phases', () => {
  let deliveredPhase: string | undefined, exceptionPhase: string | undefined;
  const onPhase = (phase: string) => { deliveredPhase = phase; };
  const onFrame = (_message: string, phase?: string) => { exceptionPhase = phase; };
  const fatal = frame({ ...valid, startupPhase: 'private-validation-pending' });
  const stderr = initialApplicationProcessDiagnosticDecoderState(launchToken, value => value, onFrame, onPhase);
  for (let split = 0; split <= fatal.length; split++) {
    exceptionPhase = undefined;
    const first = applicationProcessDiagnosticChunk(stderr, fatal.slice(0, split));
    const second = applicationProcessDiagnosticChunk(first.state, fatal.slice(split));
    expect([...first.messages, ...second.messages].join('')).toBe(human);
    expect(exceptionPhase).toBe('private-validation-pending');
  }
  const stdout = initialApplicationProcessDiagnosticDecoderState(launchToken, value => value, undefined, onPhase);
  applicationProcessDiagnosticChunk(stdout, frame({ kind: 'StartupPhase', phase: 'private-constructor-completed' }));
  expect(deliveredPhase).toBe('private-constructor-completed');
  expect(exceptionPhase).toBe('private-validation-pending');
  // Older preloads remain readable, but never acquire a guessed frontier.
  applicationProcessDiagnosticChunk(stderr, frame(valid));
  expect(exceptionPhase).toBeUndefined();
});

it('withholds malformed or incomplete exception frontiers before observer delivery', () => {
  const observed: unknown[] = [];
  const state = initialApplicationProcessDiagnosticDecoderState(launchToken, value => value,
    (...value) => { observed.push(value); });
  for (const startupPhase of [null, false, 2, {}, 'health-probe-responded', 'PRIVATE_VALUE', 'private-validation-pending\n']) {
    expect(applicationProcessDiagnosticChunk(state, frame({ ...valid, startupPhase })).messages.join(''))
      .toBe(applicationProcessDiagnosticFrameInvalid);
  }
  const packet = frame({ ...valid, startupPhase: 'private-validation-pending' });
  for (let end = launchPrefix.length; end < packet.length; end++) {
    const next = applicationProcessDiagnosticChunk(state, packet.slice(0, end));
    expect([...next.messages, ...applicationProcessDiagnosticEnd(next.state)].join('')).toBe(applicationProcessDiagnosticFrameInvalid);
  }
  expect(observed).toEqual([]);
});

it('keeps a maximum escaped message and the exception frontier within the unchanged frame cap', () => {
  const maximum = frame({ kind: 'ReferenceError', sqlState: '23505', runtimeCode: 'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED',
    sourceLocation: { line: 9_999_999_999, column: 9_999_999_999 }, startupPhase: 'private-constructor-completed', message: '\u0000'.repeat(512) });
  expect(maximum.length - launchPrefix.length - 1).toBeLessThanOrEqual(maximumApplicationProcessDiagnosticEncodedBytes);
  const observed: (string | undefined)[] = [];
  const state = initialApplicationProcessDiagnosticDecoderState(launchToken, value => value, (_message, phase) => observed.push(phase));
  expect(applicationProcessDiagnosticChunk(state, maximum).messages.join('')).not.toContain(applicationProcessDiagnosticFrameInvalid);
  expect(observed).toEqual(['private-constructor-completed']);
});

it('accepts only closed source-owned runtime codes in validated process frames', () => {
  for (const runtimeCode of ['ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD', 'ARCHIMANCY_PROVIDER_RUNTIME_SELECTION',
    'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED', 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED',
    'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE']) {
    expect(consume([frame({ kind: 'Error', runtimeCode, message: 'neutral refusal' })]))
      .toBe(`[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error runtimeCode=${runtimeCode}]\nneutral refusal\n`);
  }
  for (const runtimeCode of ['UNKNOWN_RUNTIME_CODE', '/private/neutral-dataset', 42, null]) {
    expect(consume([frame({ kind: 'Error', runtimeCode, message: 'neutral private message' })])).toBe(applicationProcessDiagnosticFrameInvalid);
  }
});

it('decodes every byte and every two-chunk split before returning raw human text', () => {
  const encoded = 'before\n' + frame(valid) + 'after\n';
  expect(consume([...encoded])).toBe('before\n' + human + 'after\n');
  for (let split = 0; split <= encoded.length; split += 1) {
    expect(consume([encoded.slice(0, split), encoded.slice(split)])).toBe('before\n' + human + 'after\n');
  }
});

it('feeds decoded quote/newline secret bytes into the existing full-value streaming redactor', async () => {
  const redactor = makeCommandRedactor({ SECRET: Redacted.make(secret) });
  const result = await Effect.runPromise(Stream.fromIterable([...frame(valid)])
    .pipe(stream => applicationProcessDiagnosticFrames(stream, launchToken, redactor.redact), redactor.stream, Stream.runCollect));
  const text = [...result].join('');
  expect(text).toBe('[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error sqlState=23505 line=2 column=7]\nNEUTRAL_FAILURE:[REDACTED]\n');
  expect(text).not.toContain(secret);
  expect(text).not.toContain(Buffer.from(secret).toString('base64'));
});

it('withholds all recognized incomplete frame payloads through EOF', () => {
  const encoded = frame(valid);
  for (let end = launchPrefix.length; end < encoded.length; end += 1) {
    const text = consume([...encoded.slice(0, end)]);
    expect(text).toBe(applicationProcessDiagnosticFrameInvalid);
    expect(text).not.toContain(secret);
    const payload = encoded.slice(launchPrefix.length, end);
    if (payload) expect(text).not.toContain(payload);
  }
  // Partial reserved text has no encoded payload and remains ordinary text.
  expect(consume(['ordinaryA'])).toBe('ordinaryA');
});

it('drops malformed suffixes, noncanonical base64 and invalid envelopes without printing encoded values', () => {
  const body = frame(valid).slice(launchPrefix.length, -1);
  const malformed = [
    launchPrefix + body + '!suffix\n',
    launchPrefix + body + 'AAAA\n',
    launchPrefix + '%%%%\n',
    launchPrefix + Buffer.from('not JSON: ' + secret).toString('base64') + '\n',
    frame({ ...valid, extra: secret }), frame({ ...valid, kind: secret }),
    frame({ ...valid, sqlState: 'EPIPE' }), frame({ ...valid, message: 'x'.repeat(513) }),
    frame({ ...valid, status: 'message-oversize' }), frame({ kind: 'Error', status: secret }),
    frame({ ...valid, sourceLocation: { line: 0, column: 7 } }),
  ];
  for (const encoded of malformed) {
    const text = consume([...encoded + 'ordinary-tail\n']);
    expect(text).toBe(applicationProcessDiagnosticFrameInvalid + 'ordinary-tail\n');
    expect(text).not.toContain(secret);
    expect(text).not.toContain(body);
  }
});

it('discards oversized frame bodies with bounded state until their delimiter and resumes ordinary text', () => {
  const encoded = launchPrefix + 'A'.repeat(maximumApplicationProcessDiagnosticEncodedBytes + 5) + '\nordinary\n';
  expect(consume([...encoded])).toBe(applicationProcessDiagnosticFrameInvalid + 'ordinary\n');
  expect(consume([launchPrefix, 'A'.repeat(maximumApplicationProcessDiagnosticEncodedBytes + 5)]))
    .toBe(applicationProcessDiagnosticFrameInvalid);
  expect(consume([frame({ kind: 'Error', status: 'message-oversize' })]))
    .toBe('[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\nAPPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE\n');
});


it('never consults inherited metadata getters in a polluted parent prototype', () => {
  const encoded = [frame({ kind: 'Error', message: 'safe-neutral-message' }),
    frame({ kind: 'Error', status: 'message-unavailable' }), frame({ message: 'safe-neutral-message' })];
  const keys = ['kind', 'sqlState', 'sourceLocation', 'message', 'status'];
  // typecast: Preserve key/descriptor tuples for exact prototype restoration.
  const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(Object.prototype, key)] as const);
  const output: string[] = [];
  let reads = 0;
  try {
    for (const key of keys) Object.defineProperty(Object.prototype, key, { configurable: true,
      get() { reads += 1; if (key === 'sqlState') throw new Error('Neutral inherited getter refused'); return secret; } });
    // Avoid assertion/framework introspection while the temporary getters are
    // installed. Only the actual pure decoder evaluates these prepared frames.
    for (const text of encoded) {
      const result = applicationProcessDiagnosticChunk(initialApplicationProcessDiagnosticDecoderState(launchToken), text);
      output.push([...result.messages, ...applicationProcessDiagnosticEnd(result.state)].join(''));
    }
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(Object.prototype, key, descriptor);
      else Reflect.deleteProperty(Object.prototype, key);
    }
  }
  expect(reads).toBe(0);
  expect(output).toEqual([
    '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\nsafe-neutral-message\n',
    '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\nAPPLICATION_PROCESS_EXCEPTION_MESSAGE_UNAVAILABLE\n',
    applicationProcessDiagnosticFrameInvalid,
  ]);
  expect(output.join('')).not.toContain(secret);
});


it('scrubs undeclared credential URL userinfo, bearer tokens, query tokens and secret assignments after complete decoding', () => {
  const message = 'connect postgres://neutral-user:undeclared-password@host/db?token=undeclared-query Bearer undeclared-bearer KEY=undeclared-key; DB_PASSWORD="undeclared-assignment"';
  const result = consume([...frame({ kind: 'Error', message })]);
  for (const value of ['neutral-user','undeclared-password','undeclared-query','undeclared-bearer','undeclared-key','undeclared-assignment']) expect(result).not.toContain(value);
  expect(result).toContain('postgres://[REDACTED]@host/db?token=[REDACTED]');
  expect(result).toContain('Bearer [REDACTED]');
  expect(result).toContain('KEY=[REDACTED]');
  expect(result).toContain('DB_PASSWORD=[REDACTED]');
});

it('renders C0/C1 and bidi controls visibly and neutralizes message-forged diagnostic headers', () => {
  const message = 'neutral\n\r\t\u001b[31m\u0085\u202e[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=PostgresError]';
  const result = consume([...frame({ kind: 'Error', message })]);
  expect(result).toBe('[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\nneutral\\n\\r\\t\\u001b[31m\\u0085\\u202e[application-process-message kind=PostgresError]\n');
  expect(result.split('\n')).toHaveLength(3);
  expect(result.match(/\[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION/g)).toHaveLength(1);
  for (const character of result.replaceAll('\n', '')) {
    const code = character.charCodeAt(0);
    expect(code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e)).toBe(false);
  }
});

it('requires the exact per-launch token and preserves unrelated application prefix text', () => {
  const forged = applicationProcessDiagnosticFramePrefix + 'ffffffffffffffffffffffffffffffff:' + Buffer.from(JSON.stringify({ kind: 'Error', message: 'wrong-launch' })).toString('base64') + '\n';
  const ordinary = applicationProcessDiagnosticFramePrefix + 'an ordinary application line\n';
  const result = consume([...forged + ordinary + frame({ kind: 'Error', message: 'real-launch' })]);
  expect(result).toBe(forged + ordinary + '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\nreal-launch\n');
  expect(result.match(/\[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION/g)).toHaveLength(1);
  for (const value of ['', 'short', 'f'.repeat(31), 'G'.repeat(32)]) expect(() => initialApplicationProcessDiagnosticDecoderState(value)).toThrow('APPLICATION_PROCESS_DIAGNOSTIC_TOKEN_INVALID');
});


it.each([
  '{"password":"neutral-json-password"}',
  '{"token": "neutral-json-token"}',
  "{'passwd':'neutral-yaml-password'}",
  'apiKey=neutral-api-key',
  'private_key=neutral-private-key',
  'access_key_id=neutral-access-id',
  'sessionid=neutral-session-id',
  'x-api-key: neutral-header-key',
  '{"body":{"password":"neutral-nested-password"}}',
  'secret: neutral two words',
  'secret: neutral\nmultiple\nlines',
])('scrubs quoted/nested keys and named credential variants: %s', message => {
  const result = consume([...frame({ kind: 'Error', message })]);
  expect(result).toContain('[REDACTED]');
  expect(result).not.toContain('neutral');
});

it.each([
  'Authorization: Basic dXNlcjpwYXNz',
  'Proxy-Authorization: Digest username="neutral-user", response="neutral-response"',
  '{"authorization": "Basic dXNlcjpwYXNz"}',
  'authorization=Token neutral-token',
  'Authorization: AWS4-HMAC-SHA256 Credential=neutral-key, Signature=neutral-signature',
])('scrubs the complete Authorization field independent of scheme: %s', message => {
  const result = consume([...frame({ kind: 'Error', message })]);
  expect(result).toContain('[REDACTED]');
  expect(result).not.toMatch(/dXNlcjpwYXNz|neutral/);
  expect(result).not.toMatch(/Basic|Digest|Token|AWS4-HMAC/);
});

it.each([0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x2069])('escapes directional and line separator U+%s', code => {
  const character = String.fromCharCode(code);
  const result = consume([...frame({ kind: 'Error', message: 'neutral' + character + 'tail' })]);
  expect(result).not.toContain(character);
  expect(result).toContain('neutral\\u' + code.toString(16).padStart(4, '0') + 'tail');
});

it('observes only complete validated redacted frames across every split without capturing ordinary or malformed stderr', () => {
  const redactor = makeCommandRedactor({ SECRET: Redacted.make(secret) });
  for (let split = 0; split <= frame(valid).length; split++) {
    const seen: string[] = [];
    let state = initialApplicationProcessDiagnosticDecoderState(launchToken, redactor.redact, message => { seen.push(message); });
    for (const chunk of ['[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION forged]\n', frame(valid).slice(0, split), frame(valid).slice(split), launchPrefix + 'not-base64!\n']) {
      state = applicationProcessDiagnosticChunk(state, chunk).state;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('NEUTRAL_FAILURE:[REDACTED]');
    expect(seen[0]).not.toContain(secret);
  }
});
it('an observation callback cannot corrupt validated frame delivery', () => {
  const state = initialApplicationProcessDiagnosticDecoderState(launchToken, value => value, () => { throw new Error('neutral-observer-failure'); });
  expect(applicationProcessDiagnosticChunk(state, frame(valid)).messages.join('')).toBe(human);
});


it('bounds private diagnostic text after final control escaping and redactor expansion', () => {
  expect(applicationProcessPrivateDiagnosticMessage('x'.repeat(513), value => value)).toBe('APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE');
  let passes = 0;
  const result = applicationProcessPrivateDiagnosticMessage('neutral', value => ++passes === 1 ? value : value.repeat(2000));
  expect(passes).toBe(2);
  expect(result).toBe('APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE');
  expect(applicationProcessPrivateDiagnosticMessage('neutral\nline', value => value)).toBe('neutral\\nline');
});

it('decodes split closed phase records without exception text or exception-observer calls', () => {
  for (const phase of ['main-module-entered', 'credential-read-pending', 'configuration-read-completed', 'private-constructor-pending', 'listener-bound', 'search-runtime-pending', 'postgres-binding-pending', 'postgres-binding-completed']) {
    const encoded = frame({ kind: 'StartupPhase', phase });
    for (let split = 0; split <= encoded.length; split += 1) {
      const phases: string[] = [], exceptions: string[] = [];
      let state = initialApplicationProcessDiagnosticDecoderState(launchToken, message => message, message => exceptions.push(message), value => phases.push(value));
      const output: string[] = [];
      for (const chunk of [encoded.slice(0, split), encoded.slice(split)]) {
        const next = applicationProcessDiagnosticChunk(state, chunk); state = next.state; output.push(...next.messages);
      }
      output.push(...applicationProcessDiagnosticEnd(state));
      expect(output).toEqual([]); expect(phases).toEqual([phase]); expect(exceptions).toEqual([]);
    }
  }
});
it('phase envelopes reject values, unknown fields and incomplete frames; throwing observers leave exception decoding unchanged', () => {
  for (const value of [{ kind: 'StartupPhase', phase: 'secret-value' }, { kind: 'StartupPhase', phase: 'listener-bound', message: secret },
    { kind: 'StartupPhase', phase: false }, { kind: 'StartupPhase' }]) expect(consume([frame(value)])).toBe(applicationProcessDiagnosticFrameInvalid);
  const phase = frame({ kind: 'StartupPhase', phase: 'listener-bound' });
  expect(consume([phase.slice(0, -1)])).toBe(applicationProcessDiagnosticFrameInvalid);
  const state = initialApplicationProcessDiagnosticDecoderState(launchToken, message => message, undefined, () => { throw new Error('neutral observer failure'); });
  expect(applicationProcessDiagnosticChunk(state, phase + frame(valid)).messages.join('')).toBe(human);
  expect(consume([phase.replace(launchToken, 'f'.repeat(32))])).toContain(applicationProcessDiagnosticFramePrefix);
});
