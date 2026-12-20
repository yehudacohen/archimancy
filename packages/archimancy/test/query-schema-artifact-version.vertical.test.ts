// Neutral mixed-cohort callable adapters. No database, server or child runs.
import { app } from '@archimancy/archimancy';
import { createApplicationQueryGateway } from '@archimancy/archimancy/query-runtime';
import { jsonSchemaCallableValidationProtocol, normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { type Type, type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationQueryBindingForOperation } from '../src/application-queries.js';
import { validateQueryInput, validateQueryOutput } from '../src/application-query-runtime.js';
import { createApplicationRuntimeJsonSchemaValidator } from '../src/application-schema-validation.js';

const marker = Symbol.for('archimancy.jsonSchemaCallable.validationProtocol');
const code = 'APPLICATION_QUERY_SCHEMA_ARTIFACT_VERSION_UNSUPPORTED';
function binding() {
  const application = app('neutral-schema-version');
  const records = pgTable('neutral_schema_version_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Read = Record.query({ input: type({}), output: type({ summary: 'string' }), database, authorize: () => true },
    async function readSummary() { return { summary: 'valid' }; });
  const result = applicationQueryBindingForOperation(Read); if (!result) throw new Error('MISSING_NEUTRAL_QUERY'); return result;
}
function oldAdapter(called: () => void): Type<{ summary: string }> {
  // Labelled pre-fix generated shape: an invalid value returns an in-band error
  // object, which itself resembles valid summary-bearing domain data.
  const validate = () => { called(); return { summary: 'old validation failure' }; };
  Reflect.set(validate, 'assert', validate); Reflect.set(validate, 'toJsonSchema', () => ({ type: 'object' }));
  // typecast: Deliberately stale generated adapter, not an authored ArkType handle.
  return validate as unknown as Type<{ summary: string }>;
}

it('stamps current generated validators immutably and accepts ordinary summary data', () => {
  const output = createApplicationRuntimeJsonSchemaValidator<{ summary: string }>({ type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] }, 'neutral.output');
  expect(Object.getOwnPropertyDescriptor(output, marker)).toEqual({ value: jsonSchemaCallableValidationProtocol, writable: false, configurable: false, enumerable: false });
  expect(Reflect.set(output, marker, 'old')).toBe(false);
  expect(validateQueryOutput({ ...binding(), output }, { summary: 'ordinary domain data' })).toEqual({ summary: 'ordinary domain data' });
  expect(() => validateQueryOutput({ ...binding(), output }, { summary: 1 })).toThrow(/validation failed/u);
});

it('refuses a stale callable before invoking it for valid or invalid inputs or outputs', () => {
  let calls = 0; const stale = oldAdapter(() => { calls++; }), query = binding();
  for (const value of [{ summary: 'valid' }, { summary: 7 }, {}]) {
    expect(() => validateQueryInput({ ...query, input: stale }, value)).toThrow(code);
    expect(() => validateQueryOutput({ ...query, output: stale }, value)).toThrow(code);
  }
  expect(calls).toBe(0);
});

it('refuses stale schemas at gateway registration before authentication, context creation or requests', () => {
  let effects = 0; const query = { ...binding(), output: oldAdapter(() => { effects++; }) };
  expect(() => createApplicationQueryGateway({ queries: [query], cursorSecret: 'neutral-cursor-key-with-at-least-32-characters',
    authenticate: () => { effects++; return undefined; }, context: () => { effects++; throw new Error('MUST_NOT_RUN'); } })).toThrow(code);
  expect(effects).toBe(0);
});

it('refuses wrong or getter-based stamps without reading a getter or invoking the callable', () => {
  for (const accessor of [false, true]) {
    let effects = 0; const stale = oldAdapter(() => { effects++; });
    Object.defineProperty(stale, marker, accessor ? { get() { effects++; throw new Error('PRIVATE_MARKER_ERROR'); } } : { value: 'archimancy.jsonSchemaCallable/v1' });
    expect(() => validateQueryOutput({ ...binding(), output: stale }, {})).toThrow(code);
    expect(effects).toBe(0);
  }
});

it('preserves real ArkType parsing and normalized non-callable runtime schemas', () => {
  const query = binding();
  expect(validateQueryOutput(query, { summary: 'authored' })).toEqual({ summary: 'authored' });
  expect(() => validateQueryOutput(query, { summary: 3 })).toThrow(/summary/u);
  const output = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'neutral.output' },
    schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } }, 'neutral.output');
  expect(validateQueryOutput({ ...query, output }, { summary: 'runtime' })).toEqual({ summary: 'runtime' });
  expect(() => validateQueryOutput({ ...query, output }, { summary: 3 })).toThrow(/validation failed/u);
});


it('does not accept a stale adapter merely because it borrows an ArkType prototype', () => {
  let calls = 0; const stale = oldAdapter(() => { calls++; });
  Object.setPrototypeOf(stale, Object.getPrototypeOf(type('unknown')));
  expect(() => validateQueryOutput({ ...binding(), output: stale }, {})).toThrow(code);
  expect(calls).toBe(0);
});

it('refuses a mutable current-looking stamp rather than caching a changeable protocol', () => {
  for (const descriptor of [{ value: jsonSchemaCallableValidationProtocol, writable: true },
    { value: jsonSchemaCallableValidationProtocol, configurable: true }]) {
    let calls = 0; const stale = oldAdapter(() => { calls++; });
    Object.defineProperty(stale, marker, descriptor);
    expect(() => validateQueryOutput({ ...binding(), output: stale }, {})).toThrow(code);
    expect(calls).toBe(0);
  }
});


it('does not require a shared ArkType constructor identity for a genuine parser', () => {
  const actual = type({ summary: 'string' }); let constructorReads = 0;
  const independent = new Proxy(actual, {
    getPrototypeOf: () => Function.prototype,
    get(target, key, receiver) {
      if (key === 'constructor') { constructorReads++; throw new Error('NO_SHARED_CONSTRUCTOR'); }
      return Reflect.get(target, key, receiver);
    },
  });
  expect(independent({ summary: 'genuine parser' })).toEqual({ summary: 'genuine parser' });
  expect(validateQueryOutput({ ...binding(), output: independent }, { summary: 'separate bundle' })).toEqual({ summary: 'separate bundle' });
  expect(() => validateQueryOutput({ ...binding(), output: independent }, { summary: 2 })).toThrow(/summary/u);
  expect(constructorReads).toBe(0);
});

it.each(['archimancy.jsonSchemaCallable/v2', 'archimancy.jsonSchemaCallable/v3'])('refuses an immutable old callable before its validator can run (%s)', protocol => {
  let calls = 0; const stale = oldAdapter(() => { calls++; });
  Object.defineProperty(stale, marker, { value: protocol });
  expect(() => validateQueryOutput({ ...binding(), output: stale }, { summary: 'valid' })).toThrow(code);
  expect(calls).toBe(0);
});
