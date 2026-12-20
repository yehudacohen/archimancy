// Real framework boundary functions. HTTP ports are inert, SQL/transport access
// refuses, and managed-model storage is the deterministic maintained provider.
// No application child, compiler, PostgreSQL, broker or network effect runs.
import { app, stream } from '@archimancy/archimancy';
import type { JsonObject } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { readApplicationInstallationSpec } from '../src/application-installation-runtime.js';
import { createDeterministicApplicationManagedModelStore, runApplicationManagedModelOnce } from '../src/application-managed-model-runtime.js';
import { applicationQueryBindingForOperation } from '../src/application-queries.js';
import { validateQueryInput, validateQueryOutput } from '../src/application-query-runtime.js';
import { createApplicationRuntimeJsonSchemaValidator } from '../src/application-schema-validation.js';
import { createClickHouseAnalyticalProjectionWriter } from '../src/projection-runtime-clickhouse.js';
import { createDeterministicStructuredGenerationCapability, createHttpStructuredGenerationCapability } from '../src/structured-generation-runtime.js';
import { createApplicationTaskQueryRuntime } from '../src/task-query-runtime.js';
import { validatePortableTrustedContextValue } from '../src/trusted-context-runtime.js';

const definitions: JsonObject = { value: { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
  { type: 'array', items: { $ref: '#/$defs/value' } }, { type: 'object', additionalProperties: { $ref: '#/$defs/value' } }] } };
const schema: JsonObject = { $defs: definitions, anyOf: [
  ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'object' },
] };
const value = { records: Array.from({ length: 1000 }, () => 1) };
const observation = { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
  phase: 'validation', reason: 'evaluations', valueNodes: expect.any(Number), measurementComplete: true,
  maximumEvaluations: expect.any(Number), evaluations: expect.any(Number),
} } };
function caught(run: () => unknown): unknown { try { run(); } catch (failure) { return failure; } throw new Error('EXPECTED_SCHEMA_REFUSAL'); }
function runtime() { return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralWrappedBudget' }, schema }, 'NeutralWrappedBudget'); }
function query() {
  const application = app('neutral-wrapped-query');
  const records = pgTable('neutral_wrapped_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Read = Record.query({ input: type({}), output: type({ summary: 'string' }), database, authorize: () => true },
    async function readNeutral() { return { summary: 'ordinary' }; });
  const binding = applicationQueryBindingForOperation(Read); if (!binding) throw new Error('MISSING_NEUTRAL_BINDING'); return binding;
}

it.each(['input', 'output'])('keeps structured SDK budget fields through the real query %s boundary', direction => {
  const binding = { ...query(), input: runtime(), output: runtime() };
  expect(caught(() => direction === 'input' ? validateQueryInput(binding, value) : validateQueryOutput(binding, value)))
    .toMatchObject({ ...observation, message: expect.stringContaining(direction + ' validation failed:') });
});

it('keeps fields across both generated-callable and nominal query-prefix wrapping, without classifying foreign exceptions', () => {
  const output = createApplicationRuntimeJsonSchemaValidator(schema, 'neutral.output');
  expect(caught(() => output(value))).toMatchObject(observation);
  expect(caught(() => validateQueryOutput({ ...query(), output }, value))).toMatchObject({
    ...observation, message: expect.stringMatching(/^Application query .* output validation failed:/u),
  });
  const foreign = new Error('neutral unknown callable exception');
  const original = type('unknown');
  const throwing = new Proxy(original, { apply() { throw foreign; } });
  expect(caught(() => validateQueryOutput({ ...query(), output: throwing }, value))).toBe(foreign);
});

it('preserves installation and portable trusted-context budget observations without ambient inputs', () => {
  expect(caught(() => readApplicationInstallationSpec(runtime(), { ARCHIMANCY_INSTALLATION_SPEC: JSON.stringify(value) })))
    .toMatchObject({ ...observation, message: expect.stringMatching(/^ARCHIMANCY_INSTALLATION_SPEC does not satisfy/u) });
  // Serialized portable contract only: this pure validator grants no principal or nominal trusted-context authority.
  expect(caught(() => validatePortableTrustedContextValue({ name: 'neutral', contract: {
    source: 'application-provider', trust: 'server-admitted', jsonSchema: schema,
  } }, value))).toMatchObject({ ...observation, message: expect.stringMatching(/^Trusted context neutral failed/u) });
});

it('refuses an invalid stream payload before computing its partition', () => {
  const application = app('neutral-wrapped-stream');
  const database = application.database.postgres('records', { schema: {} });
  const Events = stream('neutral.wrapped.v1', { payload: runtime() });
  const bound = application.stream(Events, { database, retention: { maxAgeSeconds: 60 },
    partitionBy() { throw new Error('MUST_NOT_COMPUTE_PARTITION'); }, authorize: () => true });
  expect(caught(() => bound.partition(value))).toMatchObject({ ...observation, message: expect.stringMatching(/^archimancy-reactive-schema-invalid:/u) });
});

it('keeps deterministic and HTTP structured-generation output failures structured after response decoding', async () => {
  const request = { profile: 'neutral', input: {}, output: runtime(), idempotencyKey: 'neutral-1' };
  const deterministic = createDeterministicStructuredGenerationCapability({ output: value });
  await expect(deterministic.generate(request)).rejects.toMatchObject({ ...observation, message: expect.stringMatching(/^archimancy-structured-generation-output-invalid:/u) });
  const port = vi.fn(async () => new Response(JSON.stringify({ output: value, usage: { inputUnits: 1, outputUnits: 1 } })));
  const http = createHttpStructuredGenerationCapability({ endpoint: 'https://neutral.example.test/generate', fetch: port });
  await expect(http.generate(request)).rejects.toMatchObject(observation);
  expect(port).toHaveBeenCalledTimes(1);
});

it.each(['input', 'output'])('preserves task-query %s observations across the existing bounded signed transport', async direction => {
  let calls = 0;
  const runtime = createApplicationTaskQueryRuntime({ cursorSecret: 'neutral-task-query-key-with-at-least-32-bytes',
    fetch: Object.assign(async () => { calls++; return new Response(JSON.stringify({ protocol: 'archimancy.query/v1alpha1',
      kind: 'snapshot', query: 'neutral.query', value })); }, { preconnect() { throw new Error('MUST_NOT_PRECONNECT'); } }),
    queries: [{ id: 'neutral.query', model: 'Neutral', name: 'read', version: 'v1', audience: 'neutral.gateway', endpoint: 'https://neutral.example.test/snapshot',
      inputSchema: direction === 'input' ? schema : { type: 'object' },
      outputSchema: direction === 'output' ? schema : { type: 'object' }, timeoutMs: 2000, maxResultBytes: 100000 }] });
  const queries = runtime.bind({ read: 'neutral.query' }, { id: 'neutral-worker', authorizationVersion: 'neutral-v1' });
  const read = queries.read; if (!read) throw new Error('MISSING_BOUND_QUERY');
  await expect(read(direction === 'input' ? value : {})).rejects.toMatchObject(observation);
  expect(calls).toBe(direction === 'input' ? 0 : 1);
});

it('refuses a ClickHouse output row before any INSERT or provider call', async () => {
  let calls = 0;
  const rowSchema = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralRow' },
    schema: { ...schema, type: 'object', properties: { label: { type: 'string' } }, additionalProperties: true } }, 'NeutralRow');
  const writer = createClickHouseAnalyticalProjectionWriter({ endpoint: 'https://neutral.example.test', table: 'neutral_rows',
    projection: 'neutral', stream: 'neutral.v1', schema: rowSchema, fetch: async () => { calls++; throw new Error('MUST_NOT_INSERT'); } });
  await expect(writer.write([{ envelope: { id: 'neutral-1', stream: { name: 'neutral', version: 'v1' }, sequence: 1,
    partitionKey: 'neutral', recordedAt: '2026-10-16T00:00:00Z', payload: {} }, rows: [{ ...value, label: 'neutral' }] }]))
    .rejects.toMatchObject(observation);
  expect(calls).toBe(0);
});

it('retains managed status-update failure fields before store.writeStatus without changing orchestration outcomes', async () => {
  const store = createDeterministicApplicationManagedModelStore<string, { version: string }, object>();
  store.putDesired('Neutral', 'neutral-1', { version: 'one' }, {}, '2026-10-16T00:00:00Z');
  const write = vi.spyOn(store, 'writeStatus'); let observed: unknown;
  await runApplicationManagedModelOnce({ store, now: () => new Date('2026-10-16T00:00:01Z'), binding: {
    model: 'Neutral', status: runtime(), leaseDurationSeconds: 60, conditionTypes: [], finalizers: [],
    async reconcile(object) { try { await object.status.update(value); } catch (failure) { observed = failure; } },
  } });
  expect(observed).toMatchObject(observation); expect(write).not.toHaveBeenCalled();
});

it('preserves the closed mismatch code for genuine ArkType installation input before touching transport', async () => {
  let effects = 0;
  const application = app('neutral-wrapped-installation', { controlPlaneNamespace: 'neutral',
    apiVersion: 'neutral.example.test/v1alpha1', kind: 'NeutralInstallation', spec: type({ records: 'string[]' }), status: type({ ready: 'boolean' }) });
  // typecast: An intentionally unusable transport proves spec refusal precedes every transport effect.
  const transport = new Proxy({}, { get() { effects++; throw new Error('MUST_NOT_USE_TRANSPORT'); } }) as never;
  const client = await application.installation.connect({ transport });
  // typecast: Runtime-invalid input deliberately crosses the genuine typed declaration for this negative validation control.
  await expect(client.create({ name: 'neutral', spec: value as never })).rejects.toMatchObject({ code: 'SCHEMA_INVALID', context: {} });
  expect(effects).toBe(0);
});
