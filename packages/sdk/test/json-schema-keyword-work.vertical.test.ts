import type { JsonObject, JsonValue } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { JsonSchemaKeywordWork } from '../src/json-schema-keyword-work.js';
import { jsonSchemaKeywordBudget, jsonSchemaValidationWorkPolicy } from '../src/json-schema-validation-budget.js';
import { normalizeSchema } from '../src/schema-runtime.js';

const validate = (schema: JsonObject, value: JsonValue) => normalizeSchema({ kind: 'jsonSchema',
  ref: { kind: 'jsonSchema', exportName: 'NeutralKeywordWork' }, schema }, 'NeutralKeywordWork').validate(value);
function budget(schema: JsonObject, value: JsonValue) {
  const result = validate(schema, value);
  expect(result).toMatchObject({ ok: false, error: { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: {
    schemaValidation: { phase: 'validation', reason: 'keyword-work', measurementComplete: true },
  } } });
  if (result.ok) throw new Error('EXPECTED_KEYWORD_BUDGET_REFUSAL');
  const observation = result.error.context.schemaValidation;
  if (!observation || observation.phase !== 'validation') throw new Error('EXPECTED_COMPLETE_OBSERVATION');
  expect(observation.keywordWork).toBe((observation.maximumKeywordWork ?? 0) + 1);
  return result;
}

describe('private per-validation keyword accounting', () => {
  it('allows exactly the budget, saturates the first refusal, and never becomes healthy again', () => {
    const work = new JsonSchemaKeywordWork(8);
    expect(work.charge(8)).toBe(true); expect(work.charge(1)).toBe(false);
    expect(work.units).toBe(9); expect(work.charge(0)).toBe(false);
    expect(work.key('after-refusal')).toBeUndefined(); expect(work.units).toBe(9);
  });
  it('uses relative measured nodes and bytes with an independent absolute ceiling', () => {
    expect(jsonSchemaKeywordBudget(1, 2, 3, 4)).toBe(160);
    expect(jsonSchemaKeywordBudget(1, 1, 249_997, 1)).toBe(4_000_000);
    expect(jsonSchemaKeywordBudget(1, 1, 250_000, 1)).toBe(jsonSchemaValidationWorkPolicy.maximumKeywordWork);
  });
  it('charges repeated comparison even when an object key is cached', () => {
    const work = new JsonSchemaKeywordWork(1000), value = { key: 'neutral' };
    expect(work.equal(value, value)).toBe(true); const first = work.units;
    expect(work.equal(value, value)).toBe(true); expect(work.units).toBeGreaterThan(first);
    expect(new JsonSchemaKeywordWork(4).equal(value, value)).toBeUndefined();
  });
  it('does not retain canonical keys or mutated data across validation calls', () => {
    const value = { key: 'before' };
    expect(validate({ enum: [{ key: 'before' }] }, value).ok).toBe(true);
    value.key = 'after'; expect(validate({ enum: [{ key: 'before' }] }, value)).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
  });
  it('uses JSON structural equality independent of object insertion order, agreeing with AJV', () => {
    const cases: readonly [JsonObject, JsonValue][] = [
      [{ enum: [{ left: 1, right: [true, null] }] }, { right: [true, null], left: 1 }],
      [{ type: 'array', uniqueItems: true }, [{ left: 1, right: 2 }, { right: 2, left: 1 }]],
      [{ type: 'array', uniqueItems: true }, ['a1:[b1]', ['b1'], { a: 'b1' }, null, 'null', 0, false]],
      [{ type: 'array', uniqueItems: true }, [0, -0]],
    ];
    // Golden vectors independently executed against cached AJV 8.20.0.
    const expected = [true, false, true, false];
    for (const [index, [schema, value]] of cases.entries()) expect(validate(schema, value).ok).toBe(expected[index]);
  });
  it('keeps a normal 100,000-item uniqueness check within the absolute policy', () => {
    expect(validate({ type: 'array', uniqueItems: true }, Array.from({ length: 100_000 }, (_, i) => i)).ok).toBe(true);
  });
  it('charges repeated enum subtree comparison before the recursive evaluation allowance is exhausted', () => {
    const choices = Array.from({ length: 80 }, (_, i) => ({ text: String(i).padStart(3, '0') + 'x'.repeat(500) }));
    budget({ $defs: { choice: { enum: choices } }, allOf: Array.from({ length: 100 }, () => ({ $ref: '#/$defs/choice' })) }, choices[79] ?? null);
  });
  it('charges repeated uniqueness hashing/copying and preserves sticky exhaustion through not/anyOf', () => {
    const definitions = { list: { type: 'array', uniqueItems: true } };
    const branches = Array.from({ length: 100 }, () => ({ $ref: '#/$defs/list' }));
    const schema: JsonObject = { $defs: definitions, allOf: branches };
    const value = Array.from({ length: 2000 }, (_, i) => ({ index: i }));
    budget(schema, value);
    budget({ $defs: definitions, not: { allOf: branches } }, value);
    budget({ $defs: definitions, anyOf: [{ allOf: branches }, {}] }, value);
  });
  it('keeps condition evaluation exhaustion from selecting a successful else branch', () => {
    const condition = { type: 'string', pattern: 'a'.repeat(300) };
    // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
    budget({ if: condition, then: {}, else: {} }, 'a'.repeat(30_000));
  });
  it('charges regex operand-product work before executing the expression', () => {
    budget({ type: 'string', pattern: 'a'.repeat(300) }, 'a'.repeat(30_000));
    budget({ type: 'array', items: { type: 'string', pattern: `a|${'b'.repeat(298)}` } }, ['a', 'a'.repeat(30_000)]);
    const work = new JsonSchemaKeywordWork(2);
    expect(work.pattern('(', 'invalid-regex')).toBeUndefined(); // refuses before compilation
    expect(work.exhausted).toBe(true);
  });
  it('validates large arrays of short regex-matched and enumerated strings well within the bounded keyword budget', () => {
    const isoTimestampPattern = '^([+-]?\\d{4}(?!\\d{2}\\b))((-?)((0[1-9]|1[0-2])(\\3([12]\\d|0[1-9]|3[01]))?|W([0-4]\\d|5[0-3])(-?[1-7])?|(00[1-9]|0[1-9]\\d|[12]\\d{2}|3([0-5]\\d|6[1-6])))(T((([01]\\d|2[0-3])((:?)[0-5]\\d)?|24:?00)([,.]\\d+(?!:))?)?(\\17[0-5]\\d([,.]\\d+)?)?([Zz]|([+-])([01]\\d|2[0-3]):?([0-5]\\d)?)?)?)?$';
    const instantPattern = '^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,9})?Z$';
    const pointerPattern = '^(?:/(?:[^~/]|~0|~1)*)*$';
    const statusChoices = ['created', 'updated', 'deleted', 'observed', 'linked', 'unlinked', 'merged', 'split', 'corrected', 'archived'];
    const schema: JsonObject = {
      type: 'object',
      required: ['items'],
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'kind', 'occurredAt', 'observedAt', 'recordedAt', 'paths'],
            additionalProperties: false,
            properties: {
              id: { type: 'string', minLength: 1 },
              kind: { type: 'string', enum: statusChoices },
              occurredAt: { type: 'string', pattern: isoTimestampPattern },
              observedAt: { type: 'string', pattern: instantPattern },
              recordedAt: { type: 'string', pattern: instantPattern },
              paths: { type: 'array', items: { type: 'string', pattern: pointerPattern } },
            },
          },
        },
      },
    };
    const items = Array.from({ length: 500 }, (_, index) => ({
      id: `item-${index}`,
      kind: statusChoices[index % statusChoices.length] ?? 'created',
      occurredAt: '2026-12-07T18:00:00.123Z',
      observedAt: '2026-12-07T18:00:00.123Z',
      recordedAt: '2026-12-07T18:00:00.456Z',
      paths: Array.from({ length: 12 }, (_, pathIndex) => `/attributes/field_${pathIndex}/value`),
    }));
    expect(validate(schema, { items }).ok).toBe(true);
    expect(validate({ type: 'string', enum: statusChoices }, 'unknown')).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(validate({ enum: [0, 'alpha', null, false] }, -0).ok).toBe(true);
    expect(validate({ enum: [0, 'alpha', null, false] }, { nested: true })).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });

    // Confirm repeated short pattern matches charge compile cost once plus linear match cost.
    const work = new JsonSchemaKeywordWork(10_000);
    expect(work.pattern(isoTimestampPattern, '2026-12-07T18:00:00.123Z')).toBe(true);
    const afterFirst = work.units;
    expect(work.pattern(isoTimestampPattern, '2026-12-07T18:00:00.456Z')).toBe(true);
    expect(work.units - afterFirst).toBe(25);
  });
  it('counts Unicode code points without spread copies and preserves normal pattern/format semantics', () => {
    expect(validate({ type: 'string', minLength: 2, maxLength: 2 }, '😀é').ok).toBe(true);
    expect(validate({ type: 'string', minLength: 3 }, '😀é')).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(validate({ type: 'string', pattern: '^n[0-9]+$' }, 'n123').ok).toBe(true);
    expect(validate({ type: 'string', pattern: '[' }, 'x')).toMatchObject({ ok: false, error: { code: 'SCHEMA_UNSUPPORTED' } });
    expect(validate({ type: 'string', format: 'uuid' }, '3e7b6d10-55b6-4c84-9bc9-38ef1843256f').ok).toBe(true);
  });
});
