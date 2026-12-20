// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Real Saga input/output boundaries and deterministic runtime; no provider,
// database, compiler or child process. Neutral schemas exercise budget refusal.
import { app, createDeterministicApplicationSagaRuntime, installApplicationSagaRuntimeResolver } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { JsonObject } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { createApplicationSchemaValidationTypeFailure } from '../src/application-schema-validation-type-failure.js';

const definitions: JsonObject = { value: { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
  { type: 'array', items: { $ref: '#/$defs/value' } }, { type: 'object', additionalProperties: { $ref: '#/$defs/value' } }] } };
const schema: JsonObject = { $defs: definitions, anyOf: [
  ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'object' },
] };
const value = { records: Array.from({ length: 1000 }, () => 1) };
const disposers: (() => void)[] = [];
afterEach(() => { for (const dispose of disposers.splice(0).reverse()) dispose(); });
function budget() { return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema }, 'NeutralSagaBudget'); }
const measured = { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
  phase: 'validation', reason: 'evaluations', valueNodes: 1002, measurementComplete: true,
  maximumEvaluations: expect.any(Number), evaluations: expect.any(Number),
} } };

it('refuses Saga input with the original TypeError/prefix and closed budget fields before reading the runtime', async () => {
  const runtime = createDeterministicApplicationSagaRuntime(), resolve = vi.fn(() => runtime);
  disposers.push(installApplicationSagaRuntimeResolver(resolve));
  const application = app('neutral-saga-input');
  const run = application.transaction.saga('neutral.input.v1', { input: budget(), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }));
  let failure: unknown;
  try { await run(value, { idempotencyKey: 'neutral-input' }); } catch (cause) { failure = cause; }
  expect(failure).toBeInstanceOf(TypeError);
  expect(Object.getPrototypeOf(failure)).toBe(TypeError.prototype);
  expect(failure).toMatchObject({ ...measured, message: expect.stringContaining('neutral.input.v1.input failed validation:') });
  expect(resolve).not.toHaveBeenCalled(); expect(runtime.inspect('neutral.input.v1:neutral-input')).toBeUndefined();
});

it('preserves closed output failure after the actual Saga runtime without replay or compensation changes', async () => {
  const runtime = createDeterministicApplicationSagaRuntime();
  disposers.push(installApplicationSagaRuntimeResolver(() => runtime));
  const application = app('neutral-saga-output');
  let effects = 0;
  const run = application.transaction.saga('neutral.output.v1', { input: type({ records: 'number[]' }), output: budget() },
    async (input, tx) => {
      await tx.commit('accept', async () => { effects++; return { accepted: true }; });
      return input;
    });
  let failure: unknown;
  try { await run(value, { idempotencyKey: 'neutral-output' }); } catch (cause) { failure = cause; }
  expect(failure).toBeInstanceOf(TypeError);
  expect(failure).toMatchObject({ ...measured, message: expect.stringContaining('neutral.output.v1.output failed validation:') });
  expect(effects).toBe(1);
  // Output validation already followed the committed runtime in the old path.
  // A diagnostic forwarding fix must not relabel that durable outcome.
  expect(runtime.inspect('neutral.output.v1:neutral-output')).toMatchObject({ outcome: 'committed' });
});

it('keeps ordinary Saga schema mismatches as TypeError with no fabricated budget observation', async () => {
  const application = app('neutral-saga-invalid');
  const run = application.transaction.saga('neutral.invalid.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
  // typecast: deliberately malformed neutral input crosses the runtime boundary.
  let failure: unknown;
  try { await run({ id: 42 } as never); } catch (error) { failure = error; }
  expect(failure).toMatchObject({ name: 'TypeError', code: 'SCHEMA_INVALID' });
  expect(Object.getOwnPropertyDescriptor(Object(failure), 'context')?.value).toEqual({});
});

it('reuses descriptor-only copying, frozen counts and immutable code/context without retaining arbitrary context', () => {
  const result = budget().validate(value); if (result.ok) throw new Error('Expected neutral refusal');
  const failure = createApplicationSchemaValidationTypeFailure('neutral saga failure', result.error);
  expect(Object.getPrototypeOf(failure)).toBe(TypeError.prototype);
  expect(failure).toMatchObject(measured);
  expect(Object.isFrozen(failure.context)).toBe(true);
  expect(Object.isFrozen(failure.context.schemaValidation)).toBe(true);
  expect(Reflect.set(failure, 'code', 'FOREIGN')).toBe(false);
  expect(Reflect.set(failure, 'context', { private: 'DO_NOT_FORWARD' })).toBe(false);
  expect(JSON.stringify(failure)).not.toContain('DO_NOT_FORWARD');
  let reads = 0;
  const context = Object.defineProperty({}, 'schemaValidation', { get() { reads++; throw new Error('PRIVATE'); } });
  expect(createApplicationSchemaValidationTypeFailure('neutral accessor refusal', { ...result.error, context }).context).toEqual({});
  expect(reads).toBe(0);
});
