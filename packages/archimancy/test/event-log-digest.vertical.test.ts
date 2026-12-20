import { describe, expect, it, vi } from 'vitest';
import { canonicalApplicationMessageDigest } from '../src/event-log-runtime.js';

const mixedKeys = { é: 1, Z: 2, a: 3, '10': 'ten', '2': 'two', nested: { ø: 4, A: 5 } };
// Fixed SHA-256 of the explicit UTF-8 canonical vector documented below.
// Expected bytes/digest are independent of the implementation under test.
const mixedDigest = 'sha256:d3471989b54d017afce2d73dd14460eeb992ae905ea0404a6449b825f95fa5e9';

describe('application message Canonical JSON v1 digest', () => {
  it('uses code-unit ordering for mixed case, Unicode and integer-looking keys', () => {
    // {"10":"ten","2":"two","Z":2,"a":3,"nested":{"A":5,"ø":4},"é":1}
    expect(canonicalApplicationMessageDigest(mixedKeys)).toBe(mixedDigest);
    expect(canonicalApplicationMessageDigest(Object.fromEntries(Object.entries(mixedKeys).reverse())))
      .toBe(mixedDigest);
  });

  it('never consults process-locale collation', () => {
    let digest: string | undefined;
    const compare = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(() => {
      throw new Error('Locale collation must not participate in message identity.');
    });
    try { digest = canonicalApplicationMessageDigest(mixedKeys); }
    finally { compare.mockRestore(); }
    expect(digest).toBe(mixedDigest);
  });

  it('preserves the ordinary retained ASCII vector', () => {
    expect(canonicalApplicationMessageDigest({ b: 2, a: { y: 1, x: 0 } }))
      .toBe('sha256:befc3498e8e8668d0fd6ae00b6a747da1fbcb14c78550b490625c8841dc8a459');
  });

  it('preserves JSON-compatible omitted properties and null array positions', () => {
    const sparse = new Array<unknown>(2);
    sparse[1] = 0;
    expect(canonicalApplicationMessageDigest({ omitted: undefined, array: [undefined, -0] }))
      .toBe(canonicalApplicationMessageDigest({ array: [null, 0] }));
    expect(canonicalApplicationMessageDigest(sparse)).toBe(canonicalApplicationMessageDigest([null, 0]));
  });

  it('does not collapse an own __proto__ payload into an empty object', () => {
    const value = JSON.parse('{"__proto__":{"id":"one"}}');
    expect(canonicalApplicationMessageDigest(value))
      .toBe('sha256:37bf6576a5b61651573b2de1274cc0476fc58042229f005be85fda5998e87e58');
    expect(canonicalApplicationMessageDigest(value)).not.toBe(canonicalApplicationMessageDigest({}));
  });

  it.each([
    { label: 'undefined root', value: undefined, message: 'requires a JSON value' },
    { label: 'non-finite', value: Number.NaN, message: 'non-finite' },
    { label: 'date', value: new Date(0), message: 'non-JSON' },
    { label: 'bigint', value: 1n, message: 'non-JSON' },
    { label: 'function', value: () => undefined, message: 'non-JSON' },
    { label: 'symbol', value: Symbol('neutral'), message: 'non-JSON' },
  ])('rejects $label without value-bearing codec diagnostics', ({ value, message }) => {
    expect(() => canonicalApplicationMessageDigest(value)).toThrow(message);
  });

  it('rejects cyclic input through the same JSON-only boundary', () => {
    const value: Record<string, unknown> = {};
    value.self = value;
    expect(() => canonicalApplicationMessageDigest(value)).toThrow('non-JSON');
  });
});
