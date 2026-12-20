import type { SchemaValidationObservation } from '@archimancy/core';
import { applicationSchemaValidationFailureFacts } from './application-schema-validation-failure.js';

/** Source-owned deterministic refusals. Neither messages nor structural copies grant this classification. */
export type ApplicationExecutionContractErrorCode =
  | 'WORKFLOW_STEP_INPUT_INVALID'
  | 'WORKFLOW_STEP_INPUT_LIMIT_EXCEEDED'
  | 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED'
  | 'WORKFLOW_STEP_SCHEMA_UNSUPPORTED'
  | 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID'
  | 'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED'
  | 'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID'
  | 'COMMAND_PARTICIPANT_QUERY_VALUE_INVALID'
  | 'COMMAND_PARTICIPANT_PAGE_LIMIT_INVALID'
  | 'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID'
  | 'COMMAND_PARTICIPANT_PAGE_CURSOR_INVALID'
  | 'COMMAND_PARTICIPANT_PAGE_IDENTITY_INVALID'
  | 'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED';

const codes = new Set<string>([
  'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', 'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
  'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID', 'COMMAND_PARTICIPANT_QUERY_VALUE_INVALID',
  'COMMAND_PARTICIPANT_PAGE_LIMIT_INVALID', 'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID',
  'COMMAND_PARTICIPANT_PAGE_CURSOR_INVALID', 'COMMAND_PARTICIPANT_PAGE_IDENTITY_INVALID',
  'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED',
  'WORKFLOW_STEP_INPUT_INVALID', 'WORKFLOW_STEP_INPUT_LIMIT_EXCEEDED', 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED',
  'WORKFLOW_STEP_SCHEMA_UNSUPPORTED',
]);
const limitCodes = new Set<string>(['WORKFLOW_STEP_INPUT_LIMIT_EXCEEDED', 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED']);
type LimitReason = Exclude<SchemaValidationObservation['reason'], 'invalid-json'>;
const limitReasons = new Set<string>(['keyword-work', 'evaluations', 'evaluation-depth', 'measurement-work', 'data-depth', 'collection-length']);
const limitKeys = ['reason', 'maximum', 'valueBytes', 'valueNodes', 'complete'];
const prefix = 'archimancy-execution-contract-error/v1:';
const issued = new WeakMap<object, { readonly code: ApplicationExecutionContractErrorCode; readonly limit?: ApplicationExecutionContractLimit }>();

/** Value-free measurement of the bounded validation limit a refused value exceeded: the limit's kind and maximum,
 * and the value's JSON size. `complete` is false when sizing stopped early, so the size is a lower bound. */
export interface ApplicationExecutionContractLimit {
  readonly reason: LimitReason;
  readonly maximum: number;
  readonly valueBytes: number;
  readonly valueNodes: number;
  readonly complete: boolean;
}

export interface ApplicationExecutionContractErrorDescriptor {
  readonly apiVersion: 'archimancy.executionContractError/v1alpha1';
  readonly code: ApplicationExecutionContractErrorCode;
  readonly retryable: false;
  readonly limit?: ApplicationExecutionContractLimit;
}

export function isApplicationExecutionContractErrorCode(value: unknown): value is ApplicationExecutionContractErrorCode {
  return typeof value === 'string' && codes.has(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function isLimitReason(value: unknown): value is LimitReason {
  return typeof value === 'string' && limitReasons.has(value);
}
function validLimit(value: unknown): ApplicationExecutionContractLimit | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== limitKeys.length || !limitKeys.every((key) => keys.includes(key))) return undefined;
  const reason = own(value, 'reason'), maximum = own(value, 'maximum');
  const valueBytes = own(value, 'valueBytes'), valueNodes = own(value, 'valueNodes'), complete = own(value, 'complete');
  if (!isLimitReason(reason) || !isCount(maximum) || !isCount(valueBytes) || !isCount(valueNodes) || typeof complete !== 'boolean') return undefined;
  return Object.freeze({ reason, maximum, valueBytes, valueNodes, complete });
}

function describe(code: ApplicationExecutionContractErrorCode, limit: ApplicationExecutionContractLimit | undefined): string {
  if (code === 'WORKFLOW_STEP_INPUT_INVALID') {
    return `${code}: the workflow step input does not match its declared schema. A retry receives the same input, so the step failed without retrying.`;
  }
  if (code === 'WORKFLOW_STEP_SCHEMA_UNSUPPORTED') {
    return `${code}: the workflow step schema cannot be validated at runtime. A retry uses the same schema, so the step failed without retrying.`;
  }
  if (!limit) return code;
  const side = code === 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED' ? 'output' : 'input';
  const size = `${limit.complete ? '' : 'at least '}${limit.valueBytes} bytes and ${limit.valueNodes} JSON nodes`;
  return `${code}: the workflow step ${side} exceeds the bounded validation limit (${limit.reason} over its maximum of ${limit.maximum}; `
    + `the ${side} is ${size}). A retry sees the same ${side}, so the step failed without retrying. `
    + (side === 'output'
      ? 'Return a smaller output: page the work across several steps, or split it into child workflows that each return a bounded result.'
      : 'Pass a smaller input: page the work across several steps, or split it into child workflows that each take a bounded part.');
}

export class ApplicationExecutionContractError extends Error {
  readonly retryable = false;
  readonly limit?: ApplicationExecutionContractLimit;
  constructor(readonly code: ApplicationExecutionContractErrorCode, message?: string, limit?: ApplicationExecutionContractLimit) {
    if (!isApplicationExecutionContractErrorCode(code)) throw new TypeError('Invalid execution contract error code.');
    const measured = limitCodes.has(code) ? validLimit(limit) : undefined;
    super(message ?? describe(code, measured));
    this.name = 'ApplicationExecutionContractError';
    if (measured) this.limit = measured;
    issued.set(this, measured ? { code, limit: measured } : { code });
  }
}

/** @internal Called by an owning framework guard, never inferred from an arbitrary authoring Error. */
export function createApplicationExecutionContractError(code: ApplicationExecutionContractErrorCode,
  message?: string, limit?: ApplicationExecutionContractLimit): ApplicationExecutionContractError {
  return new ApplicationExecutionContractError(code, message, limit);
}

function limitFromObservation(observation: SchemaValidationObservation | undefined): ApplicationExecutionContractLimit | undefined {
  if (!observation || observation.reason === 'invalid-json') return undefined;
  if (observation.phase === 'validation') {
    // The work counters saturate at maximum + 1 on refusal, so only the maximum and the value's size are reported.
    const maximum = observation.reason === 'keyword-work' ? observation.maximumKeywordWork
      : observation.reason === 'evaluations' ? observation.maximumEvaluations : observation.maximumEvaluationDepth;
    return maximum === undefined ? undefined : validLimit({ reason: observation.reason, maximum,
      valueBytes: observation.valueBytes, valueNodes: observation.valueNodes, complete: true });
  }
  if (observation.phase !== 'value-sizing') return undefined;
  return validLimit({ reason: observation.reason,
    maximum: observation.reason === 'data-depth' ? observation.maximumDataDepth : observation.maximumMeasurementWork,
    valueBytes: observation.bytesObserved, valueNodes: observation.nodesObserved, complete: false });
}

/** @internal Classify a workflow step's own schema refusal. Only refusals a retry cannot change become terminal:
 * any input refusal (a retry receives the same input), an unsupported schema, and an output over the bounded
 * validation limit. An output that merely fails its schema stays retryable, since a retry may compute another one. */
export function applicationWorkflowStepValidationRefusal(direction: 'input' | 'output',
  error: unknown): ApplicationExecutionContractError | undefined {
  const facts = applicationSchemaValidationFailureFacts(error);
  if (!facts) return undefined;
  const observation = facts.observation;
  if (facts.code === 'SCHEMA_UNSUPPORTED' || observation?.phase === 'schema-sizing') {
    return createApplicationExecutionContractError('WORKFLOW_STEP_SCHEMA_UNSUPPORTED');
  }
  if (facts.code === 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED') {
    const limit = limitFromObservation(observation);
    if (limit) {
      return createApplicationExecutionContractError(
        direction === 'output' ? 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED' : 'WORKFLOW_STEP_INPUT_LIMIT_EXCEEDED', undefined, limit);
    }
  }
  return direction === 'input' ? createApplicationExecutionContractError('WORKFLOW_STEP_INPUT_INVALID') : undefined;
}

export function isApplicationExecutionContractError(value: unknown): value is ApplicationExecutionContractError {
  return value !== null && typeof value === 'object' && issued.has(value);
}

export function applicationExecutionContractErrorDescriptor(value: unknown): ApplicationExecutionContractErrorDescriptor | undefined {
  if (!isApplicationExecutionContractError(value)) return undefined;
  const facts = issued.get(value);
  if (facts === undefined) return undefined;
  return Object.freeze({ apiVersion: 'archimancy.executionContractError/v1alpha1', code: facts.code, retryable: false,
    ...(facts.limit ? { limit: facts.limit } : {}) });
}

/** Closed transport includes no local message, model, filter, cursor, payload or stack; only a measured limit's counts. */
export function applicationExecutionContractErrorMessage(value: unknown): string | undefined {
  const descriptor = applicationExecutionContractErrorDescriptor(value);
  return descriptor ? prefix + JSON.stringify(descriptor) : undefined;
}

const own = (value: unknown, key: string): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
};

/** Decode only our exact versioned frame, optionally inside the SDK's JSON message/stack envelope. */
export function applicationExecutionContractErrorFromMessage(value: unknown): ApplicationExecutionContractError | undefined {
  if (typeof value !== 'string' || value.length > 32768) return undefined;
  let message = value;
  if (!message.startsWith(prefix)) {
    let envelope: unknown;
    try { envelope = JSON.parse(message); } catch { return undefined; }
    const nested = own(envelope, 'message');
    if (typeof nested !== 'string' || !nested.startsWith(prefix)) return undefined;
    message = nested;
  }
  if (message.length > 1024) return undefined;
  let descriptor: unknown;
  try { descriptor = JSON.parse(message.slice(prefix.length)); } catch { return undefined; }
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)
    || own(descriptor, 'apiVersion') !== 'archimancy.executionContractError/v1alpha1'
    || own(descriptor, 'retryable') !== false) return undefined;
  const code = own(descriptor, 'code'), keys = Reflect.ownKeys(descriptor);
  if (!isApplicationExecutionContractErrorCode(code)) return undefined;
  if (keys.length === 3 && !limitCodes.has(code)) return createApplicationExecutionContractError(code);
  const limit = keys.length === 4 && keys.includes('limit') && limitCodes.has(code) ? validLimit(own(descriptor, 'limit')) : undefined;
  return limit ? createApplicationExecutionContractError(code, undefined, limit) : undefined;
}
