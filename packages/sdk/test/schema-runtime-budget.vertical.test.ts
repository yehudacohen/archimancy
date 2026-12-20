import type { JsonObject, JsonValue } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { measureJsonValidationInput } from '../src/json-schema-validation-budget.js';
import { normalizeSchema } from '../src/schema-runtime.js';

const definitions: JsonObject = {
  value: { anyOf: [
      { type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
      { type: 'array', items: { $ref: '#/$defs/value' } },
      { type: 'object', additionalProperties: { $ref: '#/$defs/value' } },
  ] },
};
const jsonSchema: JsonObject = { $ref: '#/$defs/value', $defs: definitions };
function runtime(schema: JsonObject = jsonSchema) {
  return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'RecursiveResult' }, schema }, 'RecursiveResult');
}
function result(count: number): JsonValue {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [
    `field${index}`, { label: `entry${index}`, values: Array.from({ length: 24 }, (_, item) => `value${item}${'x'.repeat(24)}`) },
  ]));
}

describe('bounded recursive JSON Schema validation', () => {
  it('accepts a large valid recursive union without evaluating every incompatible branch', () => {
    for (const count of [25, 50, 100, 250]) {
      const value = result(count);
      expect(JSON.stringify(value).length).toBeGreaterThan(20_000);
      // Golden agreement vectors from the independent AJV 8.20.0 probe;
      // generated neutral JSON, never a captured application payload.
      expect(measureJsonValidationInput(value)).toMatchObject({ ok: true, nodes: 27 * count + 1 });
      expect(runtime().validate(value).ok).toBe(true);
    }
  });

  it('accepts root and nested null through refs with definition-only siblings', () => {
    expect(runtime().validate(null)).toEqual({ ok: true, value: null });
    expect(runtime().validate({ nested: [null, { value: null }] }).ok).toBe(true);
    expect(runtime({ $ref: '#/$defs/object', $defs: { object: { type: 'object' } } }).validate(null).ok).toBe(false);
    expect(runtime({ enum: ['present'] }).validate(null).ok).toBe(false);
  });

  it('keeps pathological repeated union work bounded through anyOf, oneOf, allOf and not', () => {
    const repeated: JsonObject = { anyOf: [
      ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'array' },
    ] };
    const value = Array.from({ length: 1000 }, () => 1);
    for (const keyword of ['anyOf', 'oneOf', 'allOf', 'not']) {
      const schema: JsonObject = { $defs: definitions, [keyword]: keyword === 'not' ? repeated : [repeated] };
      const actual = runtime(schema).validate(value);
      expect(actual.ok).toBe(false);
      if (!actual.ok) {
        expect(actual.error.code).toBe('SCHEMA_VALIDATION_BUDGET_EXHAUSTED');
        expect(actual.error.context.schemaValidation).toMatchObject({ phase: 'validation', reason: 'evaluations', valueNodes: 1001,
          valueBytes: JSON.stringify(value).length, measurementComplete: true });
        const observation = actual.error.context.schemaValidation;
        if (observation?.phase !== 'validation') throw new Error('MISSING_VALIDATION_OBSERVATION');
        expect(observation.evaluations).toBe(observation.maximumEvaluations + 1);
        expect(actual.error.message).toMatch(/^\$.*bounded JSON Schema validation budget/u);
      }
    }
  });

  it('stops anyOf at the first success but still evaluates exact-one and sibling constraints', () => {
    const expensive: JsonObject = { anyOf: [
      ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'array' },
    ] };
    const value = Array.from({ length: 1000 }, () => 1);
    expect(runtime({ $defs: definitions, anyOf: [{ type: 'array' }, expensive] }).validate(value).ok).toBe(true);
    expect(runtime({ $defs: definitions, oneOf: [{ type: 'array' }, expensive] }).validate(value))
      .toMatchObject({ ok: false, error: { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED' } });
    expect(runtime({ anyOf: [{ type: 'integer' }, { type: 'number' }], type: 'string' }).validate(3).ok).toBe(false);
  });

  it('scales the work allowance for ordinary 3333 and 100000-element recursive JSON inputs', () => {
    for (const count of [3332, 3333, 100_000]) {
      expect(runtime().validate(Array.from({ length: count }, () => 1)).ok).toBe(true);
    }
  });

  it('prunes wide incompatible-type unions without spending per-branch recursive work', () => {
    const wide: JsonObject = { $ref: '#/$defs/wide', $defs: { wide: { anyOf: [
      ...Array.from({ length: 64 }, () => ({ type: 'boolean' })), { type: 'number' },
      { type: 'array', items: { $ref: '#/$defs/wide' } },
    ] } } };
    expect(runtime(wide).validate(Array.from({ length: 1000 }, () => 1)).ok).toBe(true);
  });

  it('refuses excessive schema-evaluation nesting before a JavaScript stack overflow', () => {
    const aliases: Record<string, JsonValue> = { base: { type: 'array', nullable: true, items: { $ref: '#/$defs/alias0' } } };
    for (let index = 0; index < 6; index++) aliases['alias' + index] = { $ref: index === 5 ? '#/$defs/base' : '#/$defs/alias' + (index + 1) };
    let value: JsonValue = null;
    for (let index = 0; index < 80; index++) value = [value];
    expect(runtime({ $ref: '#/$defs/alias0', $defs: aliases }).validate(value)).toMatchObject({ ok: false,
      error: { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
        phase: 'validation', reason: 'evaluation-depth', measurementComplete: true,
      } } } });
  });

  it('applies type-specific keywords only to their JSON kinds, including unconstrained null', () => {
    const untyped: readonly JsonObject[] = [{}, { properties: { id: { type: 'string' } }, required: ['id'] }, { minimum: 1 }];
    for (const schema of untyped) {
      expect(runtime(schema).validate(null)).toEqual({ ok: true, value: null });
    }
    expect(runtime({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }).validate(null).ok).toBe(false);
    expect(runtime({ type: 'number', minimum: 1 }).validate(null).ok).toBe(false);
    expect(runtime({ anyOf: [{ type: 'null' }, { type: 'string' }], enum: ['allowed'] }).validate(null).ok).toBe(false);
    expect(runtime({ anyOf: [{ type: 'null' }, { type: 'string', enum: ['allowed'] }] }).validate(null).ok).toBe(true);
    // Existing explicit OpenAPI nullable semantics remain unchanged.
    expect(runtime({ type: 'string', enum: ['allowed'], nullable: true }).validate(null).ok).toBe(true);
  });

  it('accepts immediately below and refuses immediately above the relative evaluation boundary', () => {
    // Seventeen overlapping allOf branches deliberately repeat the same array
    // walk. Adjacent lengths straddle the policy without changing the schema.
    const schema: JsonObject = { allOf: Array.from({ length: 17 }, () => ({ $ref: '#/$defs/numbers' })),
      $defs: { numbers: { type: 'array', items: { type: 'number' } } } };
    expect(measureJsonValidationInput(schema)).toMatchObject({ ok: true, nodes: 41 });
    expect(runtime(schema).validate(Array.from({ length: 637 }, () => 1)).ok).toBe(true);
    const refused = runtime(schema).validate(Array.from({ length: 638 }, () => 1));
    expect(refused).toMatchObject({ ok: false, error: { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED' } });
    if (refused.ok || refused.error.context.schemaValidation?.phase !== 'validation') throw new Error('MISSING_BUDGET_OBSERVATION');
    const observation = refused.error.context.schemaValidation;
    expect(observation.evaluations).toBe(observation.maximumEvaluations + 1);
  });

  it('bounds exponential union fan-out across descending data locations', () => {
    const schema: JsonObject = { $ref: '#/$defs/branch', $defs: { branch: { anyOf: [
      { type: 'array', items: { $ref: '#/$defs/branch' } },
      { type: 'array', items: { $ref: '#/$defs/branch' } }, { type: 'number' },
    ] } } };
    let value: JsonValue = 'invalid-leaf';
    for (let depth = 0; depth < 20; depth++) value = [value];
    expect(runtime(schema).validate(value)).toMatchObject({ ok: false,
      error: { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
        phase: 'validation', reason: 'evaluations', valueNodes: 21, measurementComplete: true,
      } } } });
  });

  it('reports a large invalid payload as a schema mismatch with the failing path', () => {
    const value: JsonValue = [...Array.from({ length: 100_000 }, () => 1), 'wrong'];
    expect(runtime({ type: 'array', items: { type: 'integer' } }).validate(value))
      .toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID', message: '$[100000] must be integer.' } });
  });

  it('keeps invalid nested data and exact oneOf semantics fail-closed', () => {
    expect(runtime({ type: 'object', properties: { value: { anyOf: [{ type: 'number' }, { type: 'boolean' }] } } })
      .validate({ value: 'wrong' })).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(runtime({ oneOf: [{ type: 'integer' }, { type: 'number' }] }).validate(3).ok).toBe(false);
    expect(runtime({ anyOf: [{ type: 'integer' }, { type: 'number' }], minimum: 4 }).validate(3).ok).toBe(false);
  });
});
