import { describe, expect, test } from 'vitest';
import { createGeneratedJsonConstantPool } from '../src/generated-json-constant-pool.js';

describe('createGeneratedJsonConstantPool', () => {
  test('hoists repeated JSON objects and shared nested subtrees in topological order', () => {
    const sharedAddress = {
      type: 'object',
      properties: {
        street: { type: 'string', minLength: 1 },
        city: { type: 'string', minLength: 1 },
        postalCode: { type: 'string', pattern: '^[0-9A-Z -]+$' },
      },
      required: ['street', 'city', 'postalCode'],
      additionalProperties: false,
    };
    const taskASchema = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        billingAddress: sharedAddress,
        shippingAddress: sharedAddress,
      },
      required: ['id', 'billingAddress', 'shippingAddress'],
    };
    const taskBSchema = {
      type: 'object',
      properties: {
        orderId: { type: 'string' },
        destination: sharedAddress,
      },
      required: ['orderId', 'destination'],
    };

    const pool = createGeneratedJsonConstantPool();
    const template = [
      pool.declarationsPlaceholder,
      `const a1 = ${pool.emit(taskASchema)};`,
      `const a2 = ${pool.emit(taskASchema)};`,
      `const b1 = ${pool.emit(taskBSchema)};`,
      'return { a1, a2, b1 };',
    ].join('\n');

    const finalized = pool.finalize(template);
    const baseline = [
      `const a1 = ${JSON.stringify(taskASchema)};`,
      `const a2 = ${JSON.stringify(taskASchema)};`,
      `const b1 = ${JSON.stringify(taskBSchema)};`,
      'return { a1, a2, b1 };',
    ].join('\n');

    expect(finalized.length).toBeLessThan(baseline.length);
    // Shared address and repeated taskA schema are both hoisted.
    expect(finalized).toContain('const __archimancyJson0 = ');
    expect(finalized).toContain('const __archimancyJson1 = ');

    // Evaluates to structurally identical runtime values.
    const result: unknown = new Function(finalized)();
    expect(result).toEqual({ a1: taskASchema, a2: taskASchema, b1: taskBSchema });
    if (!result || typeof result !== 'object') throw new Error('Expected object result');
    expect(Reflect.get(result, 'a1')).toBe(Reflect.get(result, 'a2'));
  });

  test('does not hoist non-shared subtrees or small literals and stays deterministic', () => {
    const uniqueA = { type: 'object', properties: { alpha: { type: 'string', description: 'A unique long schema description for alpha field' } } };
    const uniqueB = { type: 'object', properties: { beta: { type: 'string', description: 'A unique long schema description for beta field' } } };

    const build = () => {
      const pool = createGeneratedJsonConstantPool();
      const raw = `${pool.declarationsPlaceholder}\nconst small = ${pool.emit({ ok: true })};\nconst a = ${pool.emit(uniqueA)};\nconst b = ${pool.emit(uniqueB)};\nreturn { small, a, b };`;
      return pool.finalize(raw);
    };

    const first = build();
    const second = build();
    expect(first).toBe(second);
    expect(first).not.toContain('const __archimancyJson');
    const evaluated: unknown = new Function(first)();
    expect(evaluated).toEqual({ small: { ok: true }, a: uniqueA, b: uniqueB });
  });

  test('preserves JSON.stringify semantics for undefined fields, array holes, non-finite numbers, and toJSON', () => {
    const shared = {
      label: 'shared-constant-payload-with-enough-length-to-exceed-default-hoist-threshold-bytes-1234567890',
      omitted: undefined,
      arr: [1, undefined, Number.NaN, Number.POSITIVE_INFINITY, { toJSON: () => 'custom-json' }],
    };
    const pool = createGeneratedJsonConstantPool();
    const code = `${pool.declarationsPlaceholder}\nreturn [${pool.emit(shared)}, ${pool.emit(shared)}];`;
    const finalized = pool.finalize(code);
    expect(finalized).toContain('const __archimancyJson0 = ');
    const evaluated: unknown = new Function(finalized)();
    if (!Array.isArray(evaluated)) throw new Error('Expected array result');
    const [left, right] = evaluated;
    const expected = JSON.parse(JSON.stringify(shared));
    expect(left).toEqual(expected);
    expect(right).toEqual(expected);
    expect(left).toBe(right);
  });

  test('never collides with marker-like string payloads and throws if declarationsPlaceholder is omitted when hoisting', () => {
    const pool = createGeneratedJsonConstantPool();
    const payload = {
      text: `${pool.declarationsPlaceholder} and repeated constant payload string exceeding ninety six bytes threshold`,
    };
    const safeCode = `${pool.declarationsPlaceholder}\nreturn [${pool.emit(payload)}, ${pool.emit(payload)}];`;
    const finalized = pool.finalize(safeCode);
    const evaluated: unknown = new Function(finalized)();
    expect(evaluated).toEqual([payload, payload]);

    const missingPlaceholderPool = createGeneratedJsonConstantPool();
    const unsafeCode = `return [${missingPlaceholderPool.emit(payload)}, ${missingPlaceholderPool.emit(payload)}];`;
    expect(() => missingPlaceholderPool.finalize(unsafeCode)).toThrow(/declarationsPlaceholder/);
  });

  test('skips hoisting tiny wrappers around already-hoisted children when inlining is smaller', () => {
    const inner = {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: ['pending', 'active', 'archived'] },
      },
      required: ['id', 'status'],
      additionalProperties: false,
    };
    const tinyWrapper = { s: inner };
    const pool = createGeneratedJsonConstantPool();
    const code = `${pool.declarationsPlaceholder}\nreturn [${pool.emit(tinyWrapper)}, ${pool.emit(tinyWrapper)}, ${pool.emit({ other: inner })}];`;
    const finalized = pool.finalize(code);
    // inner is hoisted as __archimancyJson0, while tinyWrapper ({"s":__archimancyJson0}) is inlined because hoisting it would add bytes.
    expect(finalized).toContain('const __archimancyJson0 = ');
    expect(finalized).not.toContain('const __archimancyJson1 = ');
    const evaluated: unknown = new Function(finalized)();
    expect(evaluated).toEqual([tinyWrapper, tinyWrapper, { other: inner }]);
  });
});
