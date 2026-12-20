import { beforeEach, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
// typecast: the hoisted failure seam starts empty and later receives an Error.
const state = vi.hoisted(() => ({ calls: 0, failure: undefined as Error | undefined }));
vi.mock('node:zlib', async original => {
  const module = await original<typeof import('node:zlib')>();
  return { ...module, gzipSync: (...args: Parameters<typeof module.gzipSync>) => {
    state.calls += 1; if (state.failure) { const cause = state.failure; state.failure = undefined; throw cause; }
    return module.gzipSync(...args);
  } };
});
beforeEach(() => { state.calls = 0; state.failure = undefined; vi.resetModules(); });
const hydrate = (expression: string) => runInNewContext(expression, { Buffer, generatedJsonHash: createHash, generatedJsonInflate: gunzipSync });
it('reuses the exact emitted bytes across equal complete documents while runtime hydration stays fresh', async () => {
  // static-import-exception: resetModules gives each gzip-observation test a fresh process-local memo.
  const { compressedGeneratedJson } = await import('../src/generated-compressed-json.js');
  const value = { version: 'neutral-schema/v1', fields: Array.from({ length: 2000 }, (_, index) => ({ name: `field${index}`, type: 'string' })) };
  const first = compressedGeneratedJson(value), second = compressedGeneratedJson(JSON.parse(JSON.stringify(value)));
  expect(second).toBe(first); expect(state.calls).toBe(1);
  const left = hydrate(first), right = hydrate(second);
  expect(left).toEqual(value); expect(right).toEqual(value); expect(left).not.toBe(right); expect(left.fields).not.toBe(right.fields);
  left.fields[0].type = 'number'; expect(right.fields[0].type).toBe('string');
});
it('reserializes every lookup, misses mutations/key-order changes, and preserves toJSON behavior', async () => {
  // static-import-exception: resetModules isolates the mocked gzip counters and memo between cases.
  const { createCompressedGeneratedJsonRenderer } = await import('../src/generated-compressed-json.js');
  const render = createCompressedGeneratedJsonRenderer({ maximumEntries: 4, maximumBytes: 65536 });
  const value = { nested: { limit: 1 } }; const first = render(value); value.nested.limit = 2;
  expect(render(value)).not.toBe(first); expect(hydrate(render(value))).toEqual(value); expect(state.calls).toBe(2);
  const left = render({ a: 1, b: 2 }), right = render({ b: 2, a: 1 }); expect(left).not.toBe(right); expect(hydrate(left)).toEqual(hydrate(right));
  let serialized = 0; const custom = { toJSON() { serialized += 1; return { constant: true }; } };
  render(custom); render(custom); expect(serialized).toBe(2);
});
it('bounds entry/byte retention and recomputes evicted or oversized values', async () => {
  // static-import-exception: resetModules isolates the mocked gzip counters and memo between cases.
  const { createCompressedGeneratedJsonRenderer } = await import('../src/generated-compressed-json.js');
  const render = createCompressedGeneratedJsonRenderer({ maximumEntries: 1, maximumBytes: 65536 });
  render({ a: 1 }); render({ b: 2 }); render({ a: 1 }); expect(state.calls).toBe(3);
  const tiny = createCompressedGeneratedJsonRenderer({ maximumEntries: 4, maximumBytes: 1 });
  tiny({ big: 'value' }); tiny({ big: 'value' }); expect(state.calls).toBe(5);
  const uncached = createCompressedGeneratedJsonRenderer({ maximumEntries: 0, maximumBytes: 65536 });
  uncached({ a: 1 }); uncached({ a: 1 }); expect(state.calls).toBe(7);
});
it('never retains failed serialization or compression and rejects invalid host limits', async () => {
  // static-import-exception: resetModules isolates the mocked gzip counters and memo between cases.
  const { createCompressedGeneratedJsonRenderer } = await import('../src/generated-compressed-json.js');
  const render = createCompressedGeneratedJsonRenderer({ maximumEntries: 2, maximumBytes: 65536 });
  const failure = new Error('NEUTRAL_COMPRESSION_FAILURE'); state.failure = failure;
  expect(() => render({ a: 1 })).toThrow(failure); const result = render({ a: 1 }); expect(hydrate(result)).toEqual({ a: 1 }); expect(state.calls).toBe(2);
  const circular: { self?: unknown } = {}; circular.self = circular; expect(() => render(circular)).toThrow(); expect(state.calls).toBe(2);
  expect(() => createCompressedGeneratedJsonRenderer({ maximumEntries: -1, maximumBytes: 1 })).toThrow(TypeError);
});


it('evicts by combined retained byte cost even when entry slots remain', async () => {
  // static-import-exception: resetModules isolates the mocked gzip counters and memo between cases.
  const { createCompressedGeneratedJsonRenderer } = await import('../src/generated-compressed-json.js');
  const a = { alpha: 'value' }, b = { bravo: 'value' };
  const uncached = createCompressedGeneratedJsonRenderer({ maximumEntries: 0, maximumBytes: 0 });
  const aBytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(uncached(a));
  const bBytes = Buffer.byteLength(JSON.stringify(b)) + Buffer.byteLength(uncached(b));
  state.calls = 0;
  const render = createCompressedGeneratedJsonRenderer({ maximumEntries: 4, maximumBytes: Math.max(aBytes, bBytes) });
  render(a); render(b); render(a); expect(state.calls).toBe(3);
});
