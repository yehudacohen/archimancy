// typecast-file-boundary: Signed-envelope fixtures intentionally construct legacy, tampered, and cross-purpose records that cannot be represented by the safe public types.
import { createHmac } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import {
  createPurposeHmac,
  createRollingSignedEnvelopeCodec,
  createSignedEnvelopeCodec,
  SignedEnvelopeRuntimeError,
  signDomainMac,
  signedEnvelopeUtf8Key,
  signLegacyCompactHmacJsonForRollingMigration,
  staticSignedEnvelopeKeyProvider,
  verifyDomainMac,
  verifyLegacyCompactHmacJson,
} from '@archimancy/runtime';
import { describe, expect, it } from 'vitest';

const purpose = 'archimancy.test.cursor/v1';
const issuedAt = 1_800_000_000_000;
const expiresAt = issuedAt + 60_000;
const current = {
  id: 'test-key-2',
  key: signedEnvelopeUtf8Key('test-key-material-current-00000000000000000000000000000000'),
};
const previous = {
  id: 'test-key-1',
  key: signedEnvelopeUtf8Key('test-key-material-previous-000000000000000000000000000000'),
};

function codec(options: {
  readonly now?: number;
  readonly maximumEncodedBytes?: number;
  readonly key?: typeof current;
  readonly previous?: readonly (typeof current)[];
  readonly purpose?: string;
  readonly observe?: Parameters<typeof createSignedEnvelopeCodec>[0]['observe'];
} = {}) {
  return createSignedEnvelopeCodec({
    purpose: options.purpose ?? purpose,
    keys: staticSignedEnvelopeKeyProvider({
      current: options.key ?? current,
      ...(options.previous ? { previous: options.previous } : {}),
    }),
    now: () => options.now ?? issuedAt,
    maximumLifetimeMs: 60_000,
    ...(options.observe ? { observe: options.observe } : {}),
    ...(options.maximumEncodedBytes === undefined
      ? {}
      : { maximumEncodedBytes: options.maximumEncodedBytes }),
    validatePayload(value) {
      if (
        !value
        || typeof value !== 'object'
        || Array.isArray(value)
        || typeof Reflect.get(value, 'cursor') !== 'string'
      ) {
        throw new TypeError('cursor must be a string');
      }
      return value as { readonly cursor: string };
    },
  });
}

describe('portable Signed Envelope v1 runtime', () => {
  it('emits deterministic canonical bytes and verifies its typed payload', async () => {
    const token = await codec().sign(
      { cursor: 'next' },
      { issuedAt, expiresAt },
    );

    expect(token).toBe('eyJhbGdvcml0aG0iOiJITUFDLVNIQS0yNTYiLCJleHBpcmVzQXQiOjE4MDAwMDAwNjAwMDAsImlzc3VlZEF0IjoxODAwMDAwMDAwMDAwLCJrZXlJZCI6InRlc3Qta2V5LTIiLCJwYXlsb2FkIjp7ImN1cnNvciI6Im5leHQifSwicHVycG9zZSI6ImFyY2hpbWFuY3kudGVzdC5jdXJzb3IvdjEiLCJ2ZXJzaW9uIjoiYXJjaGltYW5jeS5zaWduZWQtZW52ZWxvcGUvdjEifQ.wsig2TIdOfHOR0s6cP_U534YN4C_HPlghgsyCw6kbXM');
    await expect(codec().verify(token)).resolves.toMatchObject({
      purpose,
      keyId: current.id,
      issuedAt,
      expiresAt,
      payload: { cursor: 'next' },
    });
  });

  it('retains prototype-named payload data and authenticates its changed value', async () => {
    const payload = JSON.parse('{"__proto__":{"record":"one"},"cursor":"next"}');
    const token = await codec().sign(payload, { issuedAt, expiresAt });
    const verified = await codec().verify(token);
    expect(Object.prototype.hasOwnProperty.call(verified.payload, '__proto__')).toBe(true);
    expect(Reflect.get(verified.payload, '__proto__')).toEqual({ record: 'one' });
    const [body, signature] = token.split('.');
    const changed = JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8'));
    Object.defineProperty(changed.payload, '__proto__', {
      value: { record: 'two' }, enumerable: true, configurable: true, writable: true,
    });
    const substituted = Buffer.from(canonicalJsonV1String(changed)).toString('base64url');
    await expect(codec().verify(`${substituted}.${signature}`))
      .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_SIGNATURE_INVALID' });
  });

  it('supports bounded key rotation without changing the purpose', async () => {
    const legacy = await codec({ key: previous }).sign(
      { cursor: 'legacy' },
      { issuedAt, expiresAt },
    );
    await expect(codec({ previous: [previous] }).verify(legacy))
      .resolves.toMatchObject({ keyId: previous.id, payload: { cursor: 'legacy' } });
  });

  it('fails closed for cross-purpose substitution, tampering, truncation, and unknown keys', async () => {
    const token = await codec().sign({ cursor: 'next' }, { issuedAt, expiresAt });
    await expect(codec({ purpose: 'archimancy.other.cursor/v1' }).verify(token))
      .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_PURPOSE_INVALID' });
    const [body, signature = ''] = token.split('.');
    const tamperedSignature = `${signature.slice(0, -2)}${signature.at(-2) === 'A' ? 'B' : 'A'}${signature.slice(-1)}`;
    await expect(codec().verify(`${body}.${tamperedSignature}`))
      .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_SIGNATURE_INVALID' });
    await expect(codec().verify(token.slice(0, -8)))
      .rejects.toBeInstanceOf(Error);
    await expect(codec({
      key: { ...current, id: 'unknown-key' },
    }).verify(token)).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_KEY_UNKNOWN' });
  });

  it('rejects expiry, malformed canonical input, invalid payloads, weak keys, and oversize values', async () => {
    const token = await codec().sign({ cursor: 'next' }, { issuedAt, expiresAt });
    await expect(codec({ now: expiresAt + 1 }).verify(token))
      .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_EXPIRED' });
    await expect(codec({ maximumEncodedBytes: 512 }).sign(
      { cursor: 'x'.repeat(1_000) },
      { issuedAt, expiresAt },
    ))
      .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_OVERSIZED' });
    expect(() => signedEnvelopeUtf8Key('weak')).toThrow(SignedEnvelopeRuntimeError);
  });

  it('reads the bounded legacy compact format without exposing a legacy writer', async () => {
    const payload = Buffer.from(JSON.stringify({ cursor: 'legacy' })).toString('base64url');
    const token = `${payload}.${createHmac('sha256', previous.key).update(payload).digest('base64url')}`;
    await expect(verifyLegacyCompactHmacJson(token, {
      key: previous.key,
      maximumEncodedBytes: 512,
      validatePayload(value) {
        if (!value || typeof value !== 'object' || Reflect.get(value, 'cursor') !== 'legacy') {
          throw new TypeError('cursor is invalid');
        }
        return value as { readonly cursor: string };
      },
    })).resolves.toEqual({ cursor: 'legacy' });
    await expect(verifyLegacyCompactHmacJson(`${payload}.invalic`, {
      key: previous.key,
      validatePayload: (value) => value,
    })).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_SIGNATURE_INVALID' });
  });

  it('rejects non-canonical base64url trailing padding bits for mod-4 === 3 and mod-4 === 2 segments', async () => {
    const token = await codec().sign({ cursor: 'next' }, { issuedAt, expiresAt });
    const [body, signature] = token.split('.');
    expect(body).toBeDefined();
    expect(signature).toBeDefined();
    if (!body || !signature) return;

    // 43-char 32-byte HMAC signature (length % 4 === 3): trailing 2 bits must be zero.
    // The canonical signature ends in 'M' (001100); 'N', 'O', and 'P' decode to identical bytes via atob().
    expect(signature.length % 4).toBe(3);
    expect(signature.endsWith('M')).toBe(true);
    for (const alt of ['N', 'O', 'P']) {
      const malleableSignature = `${signature.slice(0, -1)}${alt}`;
      await expect(codec().verify(`${body}.${malleableSignature}`))
        .rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_MALFORMED' });
    }

    // 2-char segment (length % 4 === 2): trailing 4 bits must be zero ('AQ' is canonical for [0x01]; 'AR' is non-canonical).
    const emptyPayload = Buffer.from('{}').toString('base64url');
    await expect(verifyLegacyCompactHmacJson(`${emptyPayload}.AQ`, {
      key: previous.key,
      validatePayload: (value) => value,
    })).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_SIGNATURE_INVALID' });
    await expect(verifyLegacyCompactHmacJson(`${emptyPayload}.AR`, {
      key: previous.key,
      validatePayload: (value) => value,
    })).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_MALFORMED' });
    // Non-canonical mod-4 === 3 signature segment in legacy format also fails closed as malformed.
    await expect(verifyLegacyCompactHmacJson(`${emptyPayload}.invalid`, {
      key: previous.key,
      validatePayload: (value) => value,
    })).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_MALFORMED' });
    // Non-canonical mod-4 === 2 payload segment with a valid signature also fails closed as malformed.
    const arSig = createHmac('sha256', previous.key).update('AR').digest('base64url');
    await expect(verifyLegacyCompactHmacJson(`AR.${arSig}`, {
      key: previous.key,
      validatePayload: (value) => value,
    })).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_MALFORMED' });
  });

  it('centralizes the temporary Release-A legacy writer over canonical v1 bytes', async () => {
    const token = await signLegacyCompactHmacJsonForRollingMigration(
      { z: 2, cursor: 'legacy', a: 1 },
      { key: previous.key, maximumEncodedBytes: 512 },
    );
    const [payload] = token.split('.');
    expect(Buffer.from(payload ?? '', 'base64url').toString('utf8')).toBe(
      '{"a":1,"cursor":"legacy","z":2}',
    );
    await expect(verifyLegacyCompactHmacJson(token, {
      key: previous.key,
      maximumEncodedBytes: 512,
      validatePayload(value) { return value; },
    })).resolves.toEqual({ a: 1, cursor: 'legacy', z: 2 });
  });

  it('coordinates Release-A legacy writes with legacy and v1 reads', async () => {
    interface CursorPayload { readonly cursor: string }
    const rolling = createRollingSignedEnvelopeCodec<CursorPayload, CursorPayload>({
      purpose,
      keys: staticSignedEnvelopeKeyProvider({ current }),
      now: () => issuedAt,
      maximumLifetimeMs: 60_000,
      writer: 'legacy',
      validatePayload(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new TypeError('cursor is invalid');
        }
        const record = value as Record<string, unknown>;
        if (typeof record.cursor !== 'string') {
          throw new TypeError('cursor is invalid');
        }
        return { cursor: record.cursor };
      },
      legacy: {
        key: current.key,
        validatePayload(value) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError('legacy cursor is invalid');
          }
          const record = value as Record<string, unknown>;
          if (typeof record.cursor !== 'string') {
            throw new TypeError('legacy cursor is invalid');
          }
          return { cursor: record.cursor };
        },
        toCurrent: (value) => value,
        fromCurrent: (value) => ({ cursor: value.cursor }),
      },
    });
    const legacy = await rolling.sign({ cursor: 'legacy-write' }, { issuedAt, expiresAt });
    await expect(rolling.verify(legacy)).resolves.toEqual({ cursor: 'legacy-write' });

    const v1 = await codec().sign({ cursor: 'v1-read' }, { issuedAt, expiresAt });
    await expect(rolling.verify(v1)).resolves.toEqual({ cursor: 'v1-read' });

    await expect(rolling.sign(
      { cursor: 'overlong' },
      { issuedAt, expiresAt: issuedAt + 60_001 },
    )).rejects.toMatchObject({ code: 'SIGNED_ENVELOPE_LIFETIME_INVALID' });
  });

  it('reports one payload-free result per rolling operation and isolates observers', async () => {
    interface CursorPayload { readonly cursor: string }
    const observations: Array<{
      readonly purpose: string;
      readonly format: string;
      readonly operation: string;
      readonly result: string;
      readonly errorCode?: string;
    }> = [];
    const rolling = createRollingSignedEnvelopeCodec<CursorPayload, CursorPayload>({
      purpose,
      keys: staticSignedEnvelopeKeyProvider({ current }),
      now: () => issuedAt,
      maximumLifetimeMs: 60_000,
      writer: 'legacy',
      observe(observation) {
        observations.push(observation);
        if (observation.operation === 'sign') throw new Error('telemetry unavailable');
      },
      validatePayload(value) {
        if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'cursor') !== 'string') {
          throw new TypeError('cursor is invalid');
        }
        return { cursor: Reflect.get(value, 'cursor') as string };
      },
      legacy: {
        key: current.key,
        validatePayload(value) {
          if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'cursor') !== 'string') {
            throw new TypeError('legacy cursor is invalid');
          }
          return { cursor: Reflect.get(value, 'cursor') as string };
        },
        toCurrent: (value) => value,
        fromCurrent: (value) => ({ cursor: value.cursor }),
      },
    });

    const legacy = await rolling.sign({ cursor: 'secret-payload-canary' }, { issuedAt, expiresAt });
    await expect(rolling.verify(legacy)).resolves.toEqual({ cursor: 'secret-payload-canary' });
    const v1 = await codec().sign({ cursor: 'secret-v1-canary' }, { issuedAt, expiresAt });
    await expect(rolling.verify(v1)).resolves.toEqual({ cursor: 'secret-v1-canary' });
    const tamperedLegacy = `${legacy.slice(0, -2)}${legacy.at(-2) === 'A' ? 'B' : 'A'}${legacy.slice(-1)}`;
    await expect(rolling.verify(tamperedLegacy)).rejects.toBeInstanceOf(Error);

    expect(observations).toEqual([
      { purpose, format: 'legacy', operation: 'sign', result: 'accepted' },
      { purpose, format: 'legacy', operation: 'verify', result: 'accepted' },
      { purpose, format: 'v1', operation: 'verify', result: 'accepted' },
      expect.objectContaining({
        purpose,
        format: 'legacy',
        operation: 'verify',
        result: 'rejected',
        errorCode: 'SIGNED_ENVELOPE_SIGNATURE_INVALID',
      }),
    ]);
    expect(JSON.stringify(observations)).not.toContain('secret-payload-canary');
    expect(JSON.stringify(observations)).not.toContain('secret-v1-canary');
  });

  it('revalidates legacy adapters against the current payload contract', async () => {
    interface CursorPayload { readonly cursor: string }
    const rolling = createRollingSignedEnvelopeCodec<CursorPayload, { readonly legacy: string }>({
      purpose,
      keys: staticSignedEnvelopeKeyProvider({ current }),
      now: () => issuedAt,
      writer: 'legacy',
      validatePayload(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new TypeError('current cursor is invalid');
        }
        const record = value as Record<string, unknown>;
        if (typeof record.cursor !== 'string') {
          throw new TypeError('current cursor is invalid');
        }
        return { cursor: record.cursor };
      },
      legacy: {
        key: current.key,
        validatePayload(value) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError('legacy cursor is invalid');
          }
          const record = value as Record<string, unknown>;
          if (typeof record.legacy !== 'string') {
            throw new TypeError('legacy cursor is invalid');
          }
          return { legacy: record.legacy };
        },
        toCurrent: () => ({ cursor: 42 } as unknown as CursorPayload),
        fromCurrent: (value) => ({ legacy: value.cursor }),
      },
    });
    const legacy = await signLegacyCompactHmacJsonForRollingMigration(
      { legacy: 'cursor' },
      { key: current.key },
    );
    await expect(rolling.verify(legacy)).rejects.toThrow('current cursor is invalid');
  });
});

describe('Synchronous domain-separated keyed MAC helpers', () => {
  it('computes and verifies domain-separated base64url and hex MACs synchronously with exact wire parity', () => {
    const value = 'principal:user-1|scope:org-a';
    const b64 = signDomainMac({
      key: current,
      purpose: 'archimancy.test.binding/v1',
      value,
    });
    const expectedB64 = createHmac('sha256', current.key)
      .update('archimancy.test.binding/v1\0')
      .update(value)
      .digest('base64url');
    expect(b64).toBe(expectedB64);
    expect(verifyDomainMac({
      key: current,
      purpose: 'archimancy.test.binding/v1',
      value,
      mac: b64,
    })).toBe(true);

    const hex = signDomainMac({
      key: current.key,
      purpose: 'archimancy.test.binding/v1',
      value: new TextEncoder().encode(value),
      encoding: 'hex',
    });
    const expectedHex = createHmac('sha256', current.key)
      .update('archimancy.test.binding/v1\0')
      .update(value)
      .digest('hex');
    expect(hex).toBe(expectedHex);
    expect(verifyDomainMac({
      key: current.key,
      purpose: 'archimancy.test.binding/v1',
      value,
      mac: hex,
      encoding: 'hex',
    })).toBe(true);
    // Rejects cross-purpose, tampered value, wrong key, wrong encoding, and malformed MACs.
    expect(verifyDomainMac({
      key: current,
      purpose: 'archimancy.test.other/v1',
      value,
      mac: b64,
    })).toBe(false);
    expect(verifyDomainMac({
      key: current,
      purpose: 'archimancy.test.binding/v1',
      value: `${value}!`,
      mac: b64,
    })).toBe(false);
    expect(verifyDomainMac({
      key: previous,
      purpose: 'archimancy.test.binding/v1',
      value,
      mac: b64,
    })).toBe(false);
    expect(verifyDomainMac({
      key: current,
      purpose: 'archimancy.test.binding/v1',
      value,
      mac: `${b64}=`,
    })).toBe(false);
    expect(verifyDomainMac({
      key: current,
      purpose: 'archimancy.test.binding/v1',
      value,
      mac: 'not-a-valid-mac',
    })).toBe(false);
  });

  it('supports key rotation and scoped child helpers through createPurposeHmac', () => {
    const oldMac = createPurposeHmac({
      purpose: 'archimancy.test.cursor/v1',
      key: previous,
    });
    const rotated = createPurposeHmac({
      purpose: 'archimancy.test.cursor/v1',
      keys: { current, previous: [previous] },
    });

    const principalScope = rotated.scope('principal');
    const authorityScope = rotated.scope('authority');
    expect(principalScope.purpose).toBe('archimancy.test.cursor/v1:principal');

    const oldTag = oldMac.sign('subject-42', 'principal');
    const newTag = principalScope.sign('subject-42');
    expect(newTag).not.toBe(oldTag);
    expect(principalScope.verify('subject-42', oldTag)).toBe(true);
    expect(principalScope.verify('subject-42', newTag)).toBe(true);
    expect(rotated.verify('subject-42', newTag, 'principal')).toBe(true);
    // Cross-scope replay must fail closed.
    expect(authorityScope.verify('subject-42', newTag)).toBe(false);
    expect(rotated.verify('subject-42', newTag)).toBe(false);
  });

  it('rejects weak keys, null-byte or empty purposes, and ambiguous key configurations', () => {
    expect(() => signDomainMac({
      key: 'too-short',
      purpose: 'archimancy.test/v1',
      value: 'hello',
    })).toThrow(SignedEnvelopeRuntimeError);
    expect(() => signDomainMac({
      key: current,
      purpose: '   ',
      value: 'hello',
    })).toThrow(TypeError);
    expect(() => signDomainMac({
      key: current,
      purpose: 'bad\0purpose',
      value: 'hello',
    })).toThrow(TypeError);
    expect(() => createPurposeHmac({
      purpose: 'archimancy.test/v1',
      key: current,
      keys: { current },
    })).toThrow(TypeError);
    expect(() => createPurposeHmac({
      purpose: 'archimancy.test/v1',
      keys: [],
    })).toThrow(SignedEnvelopeRuntimeError);
  });
});
// typecast-file-boundary: Signed-envelope fixtures intentionally construct legacy, tampered, and cross-purpose records that cannot be represented by the safe public types.
