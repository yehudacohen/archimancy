// Real SDK and model entry points. The deliberate partial execution Proxy
// refuses any access beyond validation, so no SQL, broker or provider can run.

import { app, command } from '@archimancy/archimancy';
import type { ArchimancyError, JsonObject, JsonValue } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { applicationModelCommandRegistrar } from '../src/application-models.js';
import { createApplicationSchemaValidationFailure } from '../src/application-schema-validation-failure.js';
import { entity, type } from '../src/dsl.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';

const definitions: JsonObject = { value: { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
  { type: 'array', items: { $ref: '#/$defs/value' } }, { type: 'object', additionalProperties: { $ref: '#/$defs/value' } }] } };
const schema: JsonObject = { $defs: definitions, anyOf: [
  ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'object' },
] };
const value = { records: Array.from({ length: 1000 }, () => 1) };
function runtime() { return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralBudgetInput' }, schema }, 'NeutralBudgetInput'); }
function refusal(): ArchimancyError {
  const result = runtime().validate(value);
  if (result.ok) throw new Error('EXPECTED_NEUTRAL_BUDGET_REFUSAL');
  return result.error;
}

it('preserves a frozen enumerable closed code and scalar context without forwarding other SDK context', () => {
  const failure = refusal(), original = failure.context.schemaValidation;
  if (!original || original.phase !== 'validation') throw new Error('EXPECTED_VALIDATION_OBSERVATION');
  Object.defineProperty(original, 'unrelated', { value: 'DO_NOT_FORWARD', enumerable: true });
  const error = createApplicationSchemaValidationFailure('archimancy-message-schema-invalid: neutral.input: ' + failure.message, failure);
  expect(error).toMatchObject({ code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
    phase: 'validation', valueNodes: 1002, measurementComplete: true, evaluations: original.evaluations,
    maximumEvaluations: original.maximumEvaluations,
  } } });
  const context = Reflect.get(error, 'context'), copied = context.schemaValidation;
  if (!copied || copied.phase !== 'validation') throw new Error('EXPECTED_COMPLETE_OBSERVATION');
  expect(copied).not.toBe(original); expect(Object.hasOwn(copied, 'unrelated')).toBe(false);
  expect(Object.isFrozen(context)).toBe(true); expect(Object.isFrozen(copied)).toBe(true);
  expect(Reflect.set(error, 'code', 'FOREIGN')).toBe(false);
  Reflect.set(original, 'valueNodes', 99); expect(copied.valueNodes).toBe(1002);
  expect(JSON.stringify(error)).not.toContain('DO_NOT_FORWARD');
  expect(JSON.stringify(error).length).toBeLessThan(1024);
});

it('keeps incomplete sizing observations explicitly incomplete', () => {
  let deep: JsonValue = null; for (let depth = 0; depth < 130; depth++) deep = [deep];
  const failure = runtime().validate(deep); if (failure.ok) throw new Error('EXPECTED_DEPTH_REFUSAL');
  const error = createApplicationSchemaValidationFailure(failure.error.message, failure.error);
  expect(error).toMatchObject({ code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
    phase: 'value-sizing', reason: 'data-depth', measurementComplete: false, nodesObserved: expect.any(Number),
  } } });
  const incomplete = error.context.schemaValidation;
  if (!incomplete || incomplete.phase === 'validation') throw new Error('EXPECTED_INCOMPLETE_OBSERVATION');
  expect(Object.hasOwn(incomplete, 'valueNodes')).toBe(false);
  expect(Object.hasOwn(incomplete, 'valueBytes')).toBe(false);
});

it('does not invoke context accessors or forward malformed/extra observation values', () => {
  let reads = 0;
  const failure = refusal(), context = {};
  Object.defineProperty(context, 'schemaValidation', { get() { reads++; throw new Error('PRIVATE'); } });
  expect(createApplicationSchemaValidationFailure('neutral failure', { ...failure, context }))
    .toMatchObject({ code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: {} });
  expect(reads).toBe(0);
  const original = refusal();
  if (!original.context.schemaValidation) throw new Error('EXPECTED_OBSERVATION');
  Object.defineProperty(original.context.schemaValidation, 'valueBytes', { value: Infinity });
  expect(createApplicationSchemaValidationFailure('neutral failure', original)).toMatchObject({ context: {} });
});

it('retains the model prefix and machine budget fields before any database or execution access', async () => {
  let effects = 0;
  const execution: Record<string, unknown> = {
    command: { name: 'neutral.create', version: 'v1' },
    schemas: { input: schema },
    message: { input: value },
  };
  for (const field of ['model', 'models', 'transaction', 'databaseUrl', 'handler', 'operation']) {
    Object.defineProperty(execution, field, {
      enumerable: true,
      get() { effects++; throw new Error('MUST_NOT_ACCESS_EXECUTION_OR_DATABASE'); },
    });
  }
  // typecast: Deliberately incomplete execution proves validation precedes all other effects.
  await expect(executePostgresModelCommand(execution as never)).rejects.toMatchObject({
    code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', message: expect.stringMatching(/^archimancy-message-schema-invalid: neutral.create.v1.input:/u),
    context: { schemaValidation: { phase: 'validation', valueNodes: 1002, measurementComplete: true } },
  });
  expect(effects).toBe(0);
});

it('preserves budget fields at the real authoring send boundary before key/broker effects', async () => {
  const application = app('neutral-schema-context');
  const Record = application.model(entity('Record', { spec: type({ label: 'string' }) }), { schema: { transactions: 'required' } });
  const Write = command('neutral.write.v1', { input: runtime(), output: type({ ok: 'boolean' }) });
  let effects = 0;
  const register = applicationModelCommandRegistrar(Record); if (!register) throw new Error('MISSING_REGISTRAR');
  const binding = register(Write, { key() { effects++; throw new Error('MUST_NOT_COMPUTE_KEY'); } }, async () => ({ ok: true }));
  await expect(binding.send(value, { id: 'neutral-budget-input' })).rejects.toMatchObject({
    code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: { phase: 'validation', valueNodes: 1002 } },
  });
  expect(effects).toBe(0);
});

it('keeps ordinary mismatch and unsupported-schema codes distinct without inventing budget counts', () => {
  // typecast: Fixed neutral schema/code vectors retain their discriminants.
  for (const [schema, expected] of [[{ type: 'number' }, 'SCHEMA_INVALID'], [{ patternProperties: {} }, 'SCHEMA_UNSUPPORTED']] as const) {
    const result = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralFailure' }, schema }, 'NeutralFailure').validate('wrong');
    if (result.ok) throw new Error('EXPECTED_SCHEMA_REFUSAL');
    expect(createApplicationSchemaValidationFailure(result.error.message, result.error)).toMatchObject({ code: expected, context: {} });
  }
});


it('forwards the closed keyword-work refusal observation without payloads', () => {
  const result = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' },
    schema: { type: 'string', pattern: 'a'.repeat(300) } }, 'NeutralKeywordRefusal').validate('a'.repeat(30_000));
  if (result.ok) throw new Error('EXPECTED_KEYWORD_REFUSAL');
  expect(createApplicationSchemaValidationFailure(result.error.message, result.error)).toMatchObject({
    code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
      phase: 'validation', reason: 'keyword-work', keywordWork: expect.any(Number), maximumKeywordWork: expect.any(Number),
    } },
  });
});
