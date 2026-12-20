// Real runtime boundaries with inert I/O. The invocation sentinel deliberately
// refuses any authority access after schema validation; no grant is fabricated.
import type { JsonObject } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createApplicationCommandGateway } from '../src/command-gateway.js';
import { createValkeyOnlineProjectionWriter } from '../src/projection-runtime-valkey.js';
import { validateRuntimeMessage } from '../src/runtime-schema-validation.js';
import { createApplicationTaskOperationRuntime } from '../src/task-operation-runtime.js';

const definitions: JsonObject = { value: { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
  { type: 'array', items: { $ref: '#/$defs/value' } }, { type: 'object', additionalProperties: { $ref: '#/$defs/value' } }] } };
const schema: JsonObject = { $defs: definitions, anyOf: [
  ...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'object' },
] };
const value = { records: Array.from({ length: 1000 }, () => 1) };
const observation = { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
  phase: 'validation', reason: 'evaluations', valueNodes: 1002, measurementComplete: true,
  maximumEvaluations: expect.any(Number), evaluations: expect.any(Number),
} } };
function runtime() { return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema }, 'NeutralFollowup'); }

it('keeps closed fields at the workflow runtime-message boundary', () => {
  let failure: unknown;
  try { validateRuntimeMessage(runtime(), value, 'neutral-message'); } catch (error) { failure = error; }
  expect(failure).toMatchObject({ ...observation, message: expect.stringContaining('archimancy-workflow-schema-invalid:') });
});

it('keeps closed fields for an internal command before reading its authority or touching I/O', async () => {
  const publish = vi.fn(async () => { throw new Error('MUST_NOT_PUBLISH'); }), key = vi.fn(() => 'neutral');
  const gateway = createApplicationCommandGateway({
    commands: [{ id: 'Record.create.v1', operationId: 'archimancy://models/Record/operations/create', bindingId: 'record', model: 'Record',
      inputSchema: schema, databaseUrl: 'postgres://unused', key }],
    authenticate: async () => undefined, authorize: async () => true,
    cursorSecret: 'neutral-command-key-with-at-least-32-characters', eventLogPublisher: { publish, async drain() {} },
  });
  let authorityReads = 0;
  // typecast: a throwing sentinel proves validation refuses before invocation use.
  const invocation = new Proxy({}, { get() { authorityReads++; throw new Error('MUST_NOT_READ_AUTHORITY'); } }) as never;
  try { await expect(gateway.invoke({ operationId: 'archimancy://models/Record/operations/create', input: value, invocation }))
    .rejects.toMatchObject(observation);
    expect(authorityReads).toBe(0); expect(publish).not.toHaveBeenCalled(); expect(key).not.toHaveBeenCalled();
  } finally { await gateway.close(); }
});

it('keeps closed fields for task operation input before key, authorization or publishing', async () => {
  const publish = vi.fn(async () => { throw new Error('MUST_NOT_PUBLISH'); }), key = vi.fn(() => 'neutral');
  const operations = createApplicationTaskOperationRuntime({
    commands: [{ id: 'Record.create.v1', bindingId: 'record', model: 'Record', inputSchema: schema, databaseUrl: 'postgres://unused', key }],
    cursorSecret: 'neutral-task-key-with-at-least-32-characters', eventLogPublisher: { publish, async drain() {} },
  });
  try {
    const bound = operations.bind({ create: 'Record.create.v1' }, testApplicationPrincipal('neutral-worker'),
      { invocationId: 'neutral-run', idempotencyKey: 'neutral-once', signal: new AbortController().signal });
    await expect(bound.create?.(value)).rejects.toMatchObject(observation);
    expect(publish).not.toHaveBeenCalled(); expect(key).not.toHaveBeenCalled();
  } finally { await operations.close(); }
});

it('keeps closed fields at online projection validation before row mapping or a Valkey write', async () => {
  const writes = vi.fn(), map = vi.fn(() => 'neutral');
  const writer = createValkeyOnlineProjectionWriter({
    command: async parts => {
      if (parts[0] === 'GET') return String(parts[1]).endsWith(':active-generation') ? 'live' : '0';
      writes(); throw new Error('MUST_NOT_WRITE_VALKEY');
    }, prefix: 'neutral', projection: 'records', stream: 'Record.v1', schema: runtime(), valueSchema: runtime(),
    partitionBy: map, key: map, score: () => 1, value: row => row, retention: { maxItemsPerPartition: 10 },
  });
  await expect(writer.write([{ envelope: { id: 'neutral-event', stream: { name: 'Record', version: 'v1' }, sequence: 1,
    partitionKey: 'neutral', recordedAt: '2026-01-01T00:00:00.000Z', payload: {} }, rows: [value] }])).rejects.toMatchObject(observation);
  expect(map).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled();
});
