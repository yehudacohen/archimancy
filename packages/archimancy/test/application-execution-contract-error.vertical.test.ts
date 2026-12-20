import type { JsonObject, JsonValue } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk';
import { describe, expect, it } from 'vitest';
import { applicationExecutionContractErrorFromMessage, applicationExecutionContractErrorMessage, applicationWorkflowStepValidationRefusal,
  createApplicationExecutionContractError, isApplicationExecutionContractError } from '../src/application-execution-contract-error.js';
import { createApplicationSchemaValidationFailure } from '../src/application-schema-validation-failure.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { applicationPostgresModelReadClients } from '../src/model-command-postgres-runtime.js';

it('keeps the real participant query 101 sentinel and refuses 102 nominally before SQL', async () => {
  const queries: string[] = [];
  const database = { async unsafe(query: string) { queries.push(query); return []; },
    json(value: unknown) { return value; }, async end() {} };
  const model: ApplicationRuntimeModelContract = {
    name: 'NeutralSelection', tableName: 'neutral_selection', provider: 'postgres', database: 'application',
    clusterName: 'neutral-db', secretName: 'neutral-db', secretKey: 'uri', connectionEnvName: 'UNUSED_NEUTRAL_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
    nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }] },
  };
  const clients = await applicationPostgresModelReadClients(database, [model]);
  let failure: unknown;
  // A computed limit above the cap reaches the runtime refusal; a literal one is refused at type-check.
  const overCap: number = 102;
  try { await clients.NeutralSelection?.query({ limit: overCap }); } catch (cause) { failure = cause; }
  expect(isApplicationExecutionContractError(failure)).toBe(true);
  expect(failure).toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false });
  expect(queries).toEqual([]);
  await expect(clients.NeutralSelection?.query({ limit: 101 })).resolves.toMatchObject({ items: [] });
  expect(queries).toHaveLength(1);
  expect(queries[0]).toContain('LIMIT 101');
});

it('transports only closed metadata, including through the SDK JSON message envelope', () => {
  const failure = createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', 'private-model secret-value');
  const message = applicationExecutionContractErrorMessage(failure);
  expect(message).toBe('archimancy-execution-contract-error/v1:{"apiVersion":"archimancy.executionContractError/v1alpha1","code":"COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID","retryable":false}');
  expect(applicationExecutionContractErrorFromMessage(message)).toMatchObject({ code: failure.code, retryable: false });
  expect(applicationExecutionContractErrorFromMessage(JSON.stringify({ message, stack: 'private-path' })))
    .toMatchObject({ code: failure.code, message: failure.code, retryable: false });
  expect(message).not.toContain('secret-value');
  expect(message).not.toContain('private-model');
});

it('leaves ordinary errors and structural/prefix/version/code lookalikes unclassified', () => {
  const genuine = applicationExecutionContractErrorMessage(createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID'));
  const ordinary = new Error('archimancy-command-participant-query-limit-invalid');
  expect(applicationExecutionContractErrorMessage(ordinary)).toBeUndefined();
  expect(applicationExecutionContractErrorMessage({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false })).toBeUndefined();
  for (const value of [ordinary.message, 'arbitrary text ' + genuine,
    genuine?.replace('v1alpha1', 'v1alpha2'), genuine?.replace('QUERY_LIMIT_INVALID', 'SECRET_VALUE'),
    genuine?.replace('"retryable":false', '"retryable":true'), genuine?.replace('"retryable":false', '"retryable":false,"payload":"private"'),
    JSON.stringify({ message: 'arbitrary text ' + genuine }), 'x'.repeat(32769)]) {
    expect(applicationExecutionContractErrorFromMessage(value)).toBeUndefined();
  }
});

it('does not let mutation of public fields retarget an issued failure code', () => {
  const failure = createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID');
  Reflect.set(failure, 'code', 'foreign-code');
  expect(applicationExecutionContractErrorFromMessage(applicationExecutionContractErrorMessage(failure)))
    .toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID' });
});

describe('workflow step validation refusals', () => {
  const pagedSchema: JsonObject = { type: 'object', properties: { items: { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' } } } };
  const refusal = (schema: JsonObject, value: JsonValue) => {
    const result = normalizeSchema<JsonObject>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema }, 'neutral').validate(value);
    if (result.ok) throw new Error('expected a schema refusal');
    return createApplicationSchemaValidationFailure('archimancy-workflow-schema-invalid: neutral', result.error);
  };

  it('makes an output over the bounded validation limit terminal, with the limit and the size', () => {
    const failure = refusal(pagedSchema, { items: Array.from({ length: 600 }, () => 'a'.repeat(1000)) });
    expect(failure.code).toBe('SCHEMA_VALIDATION_BUDGET_EXHAUSTED');
    const terminal = applicationWorkflowStepValidationRefusal('output', failure);
    expect(terminal).toMatchObject({ code: 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED', retryable: false,
      limit: { reason: 'keyword-work', maximum: 4_000_000, complete: true } });
    expect(terminal?.limit?.valueBytes).toBeGreaterThan(600_000);
    expect(terminal?.message).toContain('maximum of 4000000');
    expect(terminal?.message).toContain('child workflows');
    const frame = applicationExecutionContractErrorMessage(terminal);
    expect(frame).not.toContain('aaaa');
    const decoded = applicationExecutionContractErrorFromMessage(JSON.stringify({ message: frame, stack: 'private' }));
    expect(decoded).toMatchObject({ code: terminal?.code, limit: terminal?.limit, message: terminal?.message });
  });

  it('keeps a schema-invalid output retryable, but no input refusal', () => {
    const invalid = refusal(pagedSchema, { items: ['A'] });
    expect(applicationWorkflowStepValidationRefusal('output', invalid)).toBeUndefined();
    expect(applicationWorkflowStepValidationRefusal('input', invalid)).toMatchObject({ code: 'WORKFLOW_STEP_INPUT_INVALID' });
    const deep = refusal({ type: 'object' }, JSON.parse(`${'{"a":'.repeat(200)}1${'}'.repeat(200)}`));
    expect(applicationWorkflowStepValidationRefusal('input', deep))
      .toMatchObject({ code: 'WORKFLOW_STEP_INPUT_LIMIT_EXCEEDED', limit: { reason: 'data-depth', maximum: 128, complete: false } });
    expect(applicationWorkflowStepValidationRefusal('output', new Error('archimancy-workflow-schema-invalid: lookalike'))).toBeUndefined();
    expect(applicationWorkflowStepValidationRefusal('input', { code: 'SCHEMA_INVALID' })).toBeUndefined();
  });

  it('refuses a limit code without a well-formed limit and a limit on any other code', () => {
    const limited = applicationExecutionContractErrorMessage(applicationWorkflowStepValidationRefusal('output',
      refusal(pagedSchema, { items: Array.from({ length: 600 }, () => 'a'.repeat(1000)) })));
    for (const value of [limited?.replace(/,"limit":\{[^}]*\}/, ''), limited?.replace('"complete":true', '"complete":true,"payload":"x"'),
      limited?.replace('WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED', 'WORKFLOW_STEP_INPUT_INVALID'),
      limited?.replace('"keyword-work"', '"invalid-json"')]) {
      expect(applicationExecutionContractErrorFromMessage(value)).toBeUndefined();
    }
  });
});
