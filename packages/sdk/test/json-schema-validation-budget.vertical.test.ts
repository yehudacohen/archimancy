import { describe, expect, it } from 'vitest';
import { jsonSchemaValidationBudget, jsonSchemaValidationWorkPolicy, measureJsonValidationInput } from '../src/json-schema-validation-budget.js';

describe('bounded JSON validation measurement', () => {
  it('counts serialized UTF8 bytes without copying the serialized payload', () => {
    const shared = { text: 'é中😀\ud800\udc00\ud800X\udc00\n\u0001"\\' };
    const value = { nested: [shared, shared, null, true, false, -0, 1e-7], 'é"': 'text' };
    const measured = measureJsonValidationInput(value);
    expect(measured).toMatchObject({ ok: true, bytes: Buffer.byteLength(JSON.stringify(value)), nodes: 12 });
    expect(measureJsonValidationInput(Object.assign(Object.create(null), { value: 'one' })))
      .toMatchObject({ ok: true, nodes: 2, bytes: 15 });
  });
  it('does not invoke an ordinary accessor and refuses cycles, non-JSON values and sparse arrays', () => {
    let reads = 0;
    const value = Object.defineProperty({}, 'value', { enumerable: true, get() { reads++; return 'hidden'; } });
    expect(measureJsonValidationInput(value)).toMatchObject({ ok: false, budget: false, reason: 'must not contain JSON accessor properties.' });
    expect(reads).toBe(0);
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    expect(measureJsonValidationInput(cycle)).toMatchObject({ ok: false, budget: false, reason: 'must not contain a cyclic JSON value.' });
    for (const invalid of [undefined, Number.NaN, new Date(), () => {}, new Array(2)]) {
      expect(measureJsonValidationInput(invalid)).toMatchObject({ ok: false, budget: false });
    }
  });
  it('bounds iterative sizing depth and work with explicitly incomplete observations', () => {
    let deep: unknown = null;
    for (let index = 0; index <= jsonSchemaValidationWorkPolicy.maximumDataDepth; index++) deep = [deep];
    expect(measureJsonValidationInput(deep)).toMatchObject({ ok: false, budget: true, reason: 'data-depth' });
    expect(measureJsonValidationInput('x'.repeat(jsonSchemaValidationWorkPolicy.maximumMeasurementWork + 1)))
      .toMatchObject({ ok: false, budget: true, reason: 'measurement-work' });
  });
  it('bounds exponentially repeated shared-substructure locations without expanding them in memory', () => {
    let value: unknown = null;
    // Thirty objects describe over a billion serialized locations. The input
    // stays small; measurement must stop on work, not count unique objects.
    for (let index = 0; index < 30; index++) value = { left: value, right: value };
    expect(measureJsonValidationInput(value)).toMatchObject({ ok: false, budget: true, reason: 'measurement-work',
      work: jsonSchemaValidationWorkPolicy.maximumMeasurementWork + 1 });
  });
  it('keeps the relative factor and the independent absolute ceiling as supplier policy', () => {
    expect(jsonSchemaValidationBudget(100_000, 100)).toBe(16 * 100_100);
    expect(jsonSchemaValidationBudget(624_998, 1)).toBe(9_999_984);
    expect(jsonSchemaValidationBudget(624_999, 1)).toBe(10_000_000);
    expect(jsonSchemaValidationBudget(625_000, 1)).toBe(10_000_000);
    expect(jsonSchemaValidationBudget(1_000_000, 1_000_000)).toBe(10_000_000);
    expect(Object.isFrozen(jsonSchemaValidationWorkPolicy)).toBe(true);
  });
});
