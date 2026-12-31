import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { sameFunctionNativeSubmittedInput } from '../src/model-command-postgres-runtime.js';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('sameFunctionNativeSubmittedInput', () => {
  it('accepts identical inputDigest across inline and compact envelopes in both directions', () => {
    const canonicalInput = canonicalJsonV1String({ action: 'update', count: 3, label: 'neutral' });
    const inputDigest = sha256(canonicalInput);
    const inputBytes = Buffer.byteLength(canonicalInput, 'utf8');
    const inline = { canonicalInput, inputDigest };
    const compact = { inputDigest, inputBytes };

    expect(sameFunctionNativeSubmittedInput(inline, compact)).toBe(true);
    expect(sameFunctionNativeSubmittedInput(compact, inline)).toBe(true);
    expect(sameFunctionNativeSubmittedInput(inline, inline)).toBe(true);
    expect(sameFunctionNativeSubmittedInput(compact, compact)).toBe(true);
  });

  it('rejects differing inputDigest across inline and compact envelopes', () => {
    const firstCanonical = canonicalJsonV1String({ action: 'update', count: 1 });
    const secondCanonical = canonicalJsonV1String({ action: 'update', count: 2 });
    const inlineFirst = { canonicalInput: firstCanonical, inputDigest: sha256(firstCanonical) };
    const compactSecond = { inputDigest: sha256(secondCanonical), inputBytes: Buffer.byteLength(secondCanonical, 'utf8') };

    expect(sameFunctionNativeSubmittedInput(inlineFirst, compactSecond)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(compactSecond, inlineFirst)).toBe(false);
  });

  it('rejects identical inputDigest when inputBytes does not match across compact or inline envelopes', () => {
    // Include multi-byte UTF-8 text so Buffer.byteLength differs from string.length.
    const canonicalInput = canonicalJsonV1String({ action: 'update', label: 'café' });
    const inputDigest = sha256(canonicalInput);
    const exactBytes = Buffer.byteLength(canonicalInput, 'utf8');
    expect(exactBytes).toBeGreaterThan(canonicalInput.length);

    const inline = { canonicalInput, inputDigest };
    const compactExact = { inputDigest, inputBytes: exactBytes };
    const compactCharLength = { inputDigest, inputBytes: canonicalInput.length };
    const compactOtherBytes = { inputDigest, inputBytes: exactBytes + 1 };

    // Exact UTF-8 byte length matches in all directions.
    expect(sameFunctionNativeSubmittedInput(compactExact, compactExact)).toBe(true);
    expect(sameFunctionNativeSubmittedInput(compactExact, inline)).toBe(true);
    expect(sameFunctionNativeSubmittedInput(inline, compactExact)).toBe(true);

    // Compact vs compact with matching digest but different inputBytes fails closed.
    expect(sameFunctionNativeSubmittedInput(compactExact, compactOtherBytes)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(compactOtherBytes, compactExact)).toBe(false);

    // Compact vs inline with matching digest but mismatched inputBytes (including JS .length) fails closed.
    expect(sameFunctionNativeSubmittedInput(compactCharLength, inline)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(inline, compactCharLength)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(compactOtherBytes, inline)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(inline, compactOtherBytes)).toBe(false);
  });

  it('falls back to exact canonical JSON equality for spoofed, malformed, or legacy rows', () => {
    const canonicalInput = canonicalJsonV1String({ action: 'update', count: 1 });
    const validDigest = sha256(canonicalInput);
    const inputBytes = Buffer.byteLength(canonicalInput, 'utf8');
    const validCompact = { inputDigest: validDigest, inputBytes };

    // Tampered inline envelope whose inputDigest does not match sha256(canonicalInput).
    const otherCanonical = canonicalJsonV1String({ action: 'delete', count: 9 });
    const tamperedInline = { canonicalInput: otherCanonical, inputDigest: validDigest };
    expect(sameFunctionNativeSubmittedInput(tamperedInline, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(validCompact, tamperedInline)).toBe(false);

    // Extra field alongside inputDigest/inputBytes must not spoof an envelope match.
    const extraField = { inputDigest: validDigest, inputBytes, extra: 'forged' };
    expect(sameFunctionNativeSubmittedInput(extraField, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput(validCompact, extraField)).toBe(false);

    // Malformed digest (prefixed or uppercase) must not match via digest path.
    expect(sameFunctionNativeSubmittedInput({ inputDigest: `sha256:${validDigest}`, inputBytes }, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest.toUpperCase(), inputBytes }, validCompact)).toBe(false);

    // Invalid inputBytes (negative, float, NaN, missing, string) must not match via digest path.
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest, inputBytes: -1 }, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest, inputBytes: 1.5 }, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest, inputBytes: Number.NaN }, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest }, validCompact)).toBe(false);
    expect(sameFunctionNativeSubmittedInput({ inputDigest: validDigest, inputBytes: String(inputBytes) }, validCompact)).toBe(false);

    // Raw JSON string must not be conflated with an envelope object.
    expect(sameFunctionNativeSubmittedInput(JSON.stringify(validCompact), validCompact)).toBe(false);

    // Ordinary legacy command inputs still compare canonically ignoring key order.
    expect(sameFunctionNativeSubmittedInput({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameFunctionNativeSubmittedInput({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);

    // Undefined input still throws archimancy-command-input-unavailable.
    expect(() => sameFunctionNativeSubmittedInput(undefined, validCompact)).toThrow('archimancy-command-input-unavailable');
  });
});
