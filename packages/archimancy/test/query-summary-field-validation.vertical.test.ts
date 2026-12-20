// Neutral public query declarations: summary is ordinary domain data, not a
// validation-error discriminator. No provider, database or HTTP effects run.
import { app, trustedContext, validateTrustedContextValue } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationQueryBindingForOperation } from '../src/application-queries.js';
import { validateQueryInput, validateQueryOutput } from '../src/application-query-runtime.js';
import { createApplicationRuntimeJsonSchemaValidator } from '@archimancy/archimancy/query-runtime';

function queryBinding() {
  const application = app('neutral-summary-query');
  const records = pgTable('neutral_summary_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Read = Record.query({ input: type({ summary: 'string' }), output: type({ summary: { count: 'number' } }),
    database, authorize: () => true }, async function readMetrics() { return { summary: { count: 1 } }; });
  const binding = applicationQueryBindingForOperation(Read);
  if (!binding) throw new Error('NEUTRAL_QUERY_BINDING_MISSING');
  return binding;
}

it('accepts valid summary fields in actual query input and output declarations', () => {
  const binding = queryBinding();
  expect(validateQueryInput(binding, { summary: 'ordinary input' })).toEqual({ summary: 'ordinary input' });
  expect(validateQueryOutput(binding, { summary: { count: 1 } })).toEqual({ summary: { count: 1 } });
});

it('still rejects genuine ArkType errors with the failing field', () => {
  const binding = queryBinding();
  expect(() => validateQueryInput(binding, { summary: 1 })).toThrow(/summary/u);
  expect(() => validateQueryOutput(binding, { summary: { count: 'invalid' } })).toThrow(/summary.count/u);
});

it('accepts a declared trusted context whose data has a summary field', () => {
  const context = trustedContext('neutralSummary', { schema: type({ summary: { count: 'number' } }) });
  expect(validateTrustedContextValue(context, { summary: { count: 1 } })).toEqual({ summary: { count: 1 } });
  expect(() => validateTrustedContextValue(context, { summary: { count: 'invalid' } })).toThrow(/validation/u);
});

it('keeps generated callable JSON-Schema adapters strict without reserving summary as data', () => {
  const binding = { ...queryBinding(),
    input: createApplicationRuntimeJsonSchemaValidator<{ summary: string }>({ type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false }, 'neutral.report.input'),
    output: createApplicationRuntimeJsonSchemaValidator<{ summary: { count: number } }>({ type: 'object', properties: { summary: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false } }, required: ['summary'], additionalProperties: false }, 'neutral.report.output'),
  };
  expect(validateQueryInput(binding, { summary: 'ordinary input' })).toEqual({ summary: 'ordinary input' });
  expect(validateQueryOutput(binding, { summary: { count: 1 } })).toEqual({ summary: { count: 1 } });
  expect(() => validateQueryInput(binding, { summary: 1 })).toThrow(/Application query .* input validation failed:.*summary/u);
  expect(() => validateQueryOutput(binding, { summary: { count: 'invalid' } })).toThrow(/Application query .* output validation failed:.*count/u);
  expect(() => validateQueryOutput(binding, {})).toThrow(/validation failed/u);
});

it('rejects invalid data even when the adapter error would itself match a summary-only output', () => {
  const output = createApplicationRuntimeJsonSchemaValidator<{ summary: string }>({ type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false }, 'neutral.summary-only');
  const binding = { ...queryBinding(), output };
  expect(validateQueryOutput(binding, { summary: 'ordinary output' })).toEqual({ summary: 'ordinary output' });
  expect(() => validateQueryOutput(binding, { summary: 1 })).toThrow(/output validation failed/u);
  expect(() => validateQueryOutput(binding, {})).toThrow(/output validation failed/u);
});

it('does not confuse a JSON object containing error-like fields with an ArkType error array', () => {
  const output = createApplicationRuntimeJsonSchemaValidator<{ summary: { count: number } }>({ type: 'object',
    properties: { summary: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] }, ' arkKind': { const: 'errors' } },
    required: ['summary', ' arkKind'], additionalProperties: false }, 'neutral.error-like-data');
  const value = { summary: { count: 1 }, ' arkKind': 'errors' };
  expect(validateQueryOutput({ ...queryBinding(), output }, value)).toEqual(value);
});
