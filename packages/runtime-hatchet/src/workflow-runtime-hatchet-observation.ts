import {
  ApplicationDurableError,
  type ApplicationExecutionContractError,
  ApplicationWorkflowObservationError,
  type ApplicationWorkflowProviderObservation,
  type ApplicationWorkflowResultOptions,
  applicationExecutionContractErrorFromMessage,
  isApplicationExecutionContractError,
} from '@archimancy/archimancy/workflow-runtime';
import type { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/index.js';
import {
  abortableHatchetDelay,
  hatchetProviderStatusCode,
  positiveHatchetDuration,
  sanitizedHatchetProviderError,
  throwIfHatchetAborted,
} from './workflow-runtime-hatchet-operation.js';

const DEFAULT_RESULT_TIMEOUT_MS = 300_000;
const DEFAULT_POLL_INTERVAL_MS = 500;
const MAX_CONSECUTIVE_PROVIDER_FAILURES = 5;
const DURABLE_ERROR_PREFIX = 'archimancy-durable-error:';
const MAX_ENVELOPE_UNWRAP_DEPTH = 8;
const MAX_DURABLE_ERROR_MESSAGE_LENGTH = 65_536;

function parseDurableErrorPayload(encoded: string): ApplicationDurableError | undefined {
  try {
    // typecast: parsed provider text is immediately narrowed before any field is trusted.
    const parsed = JSON.parse(encoded) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const name = Reflect.get(parsed, 'name');
    const payload = Reflect.get(parsed, 'payload');
    if (
      typeof name !== 'string'
      || name.length === 0
      || !payload
      || typeof payload !== 'object'
      || Array.isArray(payload)
    ) {
      return undefined;
    }
    return new ApplicationDurableError(name, payload);
  } catch {
    return undefined;
  }
}

function unwrapJsonEnvelopeText(text: string): string | undefined {
  const trimmed = text.trim();
  const jsonStart = trimmed.startsWith('{') ? 0 : trimmed.indexOf('{');
  if (jsonStart < 0) return undefined;
  try {
    // typecast: parsed provider envelope is immediately narrowed before any property read.
    const envelope = JSON.parse(trimmed.slice(jsonStart)) as unknown;
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return undefined;
    for (const key of ['message', 'errorMessage', 'error']) {
      const descriptor = Object.getOwnPropertyDescriptor(envelope, key);
      if (typeof descriptor?.value === 'string' && descriptor.value.length > 0) {
        return descriptor.value;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function durableErrorFromMessage(
  message: string,
): ApplicationDurableError | undefined {
  if (typeof message !== 'string' || message.length === 0 || message.length > MAX_DURABLE_ERROR_MESSAGE_LENGTH) {
    return undefined;
  }
  let current = message;
  for (let depth = 0; depth < MAX_ENVELOPE_UNWRAP_DEPTH; depth += 1) {
    const start = current.indexOf(DURABLE_ERROR_PREFIX);
    if (start >= 0) {
      const direct = parseDurableErrorPayload(current.slice(start + DURABLE_ERROR_PREFIX.length).trim());
      if (direct) return direct;
    }
    const unwrapped = unwrapJsonEnvelopeText(current);
    if (unwrapped === undefined || unwrapped === current) break;
    current = unwrapped;
  }
  return undefined;
}

export async function waitForHatchetResult<TOutput extends object>(
  client: HatchetClient,
  runId: string,
  options: ApplicationWorkflowResultOptions = {},
): Promise<TOutput> {
  const timeoutMs = positiveHatchetDuration(
    options.timeoutMs ?? DEFAULT_RESULT_TIMEOUT_MS,
    'workflow result timeoutMs',
  );
  const pollIntervalMs = positiveHatchetDuration(
    options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    'workflow result pollIntervalMs',
  );
  const deadline = Date.now() + timeoutMs;
  let consecutiveFailures = 0;
  while (Date.now() <= deadline) {
    throwIfHatchetAborted(options.signal, runId);
    try {
      const response = await client.runs.get(runId);
      consecutiveFailures = 0;
      const run = providerRun(response);
      const status = providerStatus(run);
      const contractFailure = observedExecutionContractFailure(response, run, status);
      if (contractFailure) throw contractFailure;
      if (status === 'COMPLETED') {
        return providerOutput<TOutput>(run);
      }
      if (status === 'CANCELLED') {
        throw new ApplicationWorkflowObservationError(
          'cancelled',
          runId,
          `Workflow ${runId} was cancelled.`,
        );
      }
      if (
        terminalFailureStatus(status)
        && !transientHatchetExecutionFailure(run)
      ) {
        throw providerFailure(run, runId, status, response);
      }
    } catch (cause) {
      if (isApplicationExecutionContractError(cause)) throw cause;
      if (cause instanceof ApplicationDurableError) throw cause;
      if (cause instanceof ApplicationWorkflowObservationError) throw cause;
      if (hatchetProviderStatusCode(cause) !== 404) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_PROVIDER_FAILURES) {
          throw new ApplicationWorkflowObservationError(
            'providerUnavailable',
            runId,
            `Hatchet could not observe workflow ${runId} after ${consecutiveFailures} consecutive provider failures.`,
            { cause: sanitizedHatchetProviderError(cause) },
          );
        }
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await abortableHatchetDelay(
      Math.min(pollIntervalMs, remaining),
      options.signal,
      runId,
    );
  }
  throw new ApplicationWorkflowObservationError(
    'timeout',
    runId,
    `Timed out after ${timeoutMs}ms waiting for workflow ${runId}.`,
  );
}

export async function observeHatchetWorkflowRun<TOutput extends object>(
  client: HatchetClient,
  runId: string,
  admittedAt: string,
  options: ApplicationWorkflowResultOptions & { readonly requireCompletedResult?: boolean } = {},
): Promise<ApplicationWorkflowProviderObservation<TOutput>> {
  throwIfHatchetAborted(options.signal, runId);
  let response: unknown;
  try {
    response = await client.runs.get(runId);
  } catch (cause) {
    // A missing provider record can mean delayed visibility, retention or an
    // unavailable observation. It cannot establish the current execution phase.
    throw new ApplicationWorkflowObservationError(
      'providerUnavailable',
      runId,
      `Hatchet could not observe workflow ${runId}.`,
      { cause: sanitizedHatchetProviderError(cause) },
    );
  }
  const run = providerRun(response);
  const status = providerStatus(run);
  const observedAdmittedAt = providerDate(run, 'createdAt') ?? isoDate(admittedAt);
  const startedAt = providerDate(run, 'startedAt');
  const finishedAt =
    providerDate(run, 'finishedAt')
    ?? providerDate(run, 'completedAt')
    ?? providerDate(run, 'cancelledAt');
  const common = {
    admittedAt: observedAdmittedAt,
    ...(startedAt ? { startedAt } : {}),
    ...(finishedAt ? { finishedAt } : {}),
  };
  const contractFailure = observedExecutionContractFailure(response, run, status);
  if (contractFailure) {
    return {
      phase: 'Failed',
      error: { code: contractFailure.code, message: contractFailure.message, retryable: false },
      ...common,
    };
  }
  if (terminalFailureStatus(status) && transientHatchetExecutionFailure(run)) {
    return {
      phase: 'Running',
      admittedAt: observedAdmittedAt,
      ...(startedAt ? { startedAt } : {}),
    };
  }
  if (status === 'COMPLETED') {
    const output = Reflect.get(run, 'output');
    if (options.requireCompletedResult && (!output || typeof output !== 'object' || Array.isArray(output))) {
      throw new ApplicationWorkflowObservationError(
        'providerUnavailable', runId, 'The completed workflow result is unavailable.',
      );
    }
    return { phase: 'Succeeded', result: providerOutput<TOutput>(run), ...common };
  }
  if (status === 'CANCELLED') return { phase: 'Cancelled', ...common };
  if (status === 'TIMED_OUT' || status === 'TIMEDOUT') {
    return {
      phase: 'TimedOut',
      error: providerExecutionFailure(run, 'WORKFLOW_TIMED_OUT', true, response),
      ...common,
    };
  }
  if (terminalFailureStatus(status)) {
    return {
      phase: 'Failed',
      error: providerExecutionFailure(run, 'WORKFLOW_FAILED', false, response),
      ...common,
    };
  }
  return {
    phase: status === 'RUNNING' || startedAt ? 'Running' : 'Admitted',
    ...common,
  };
}

function ownProviderValue(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
}

/** A failed child can be caught by its parent. Decode current summaries only
 * after an authoritative parent failure, never during pending execution. */
function observedExecutionContractFailure(response: unknown, run: object,
  status: string): ApplicationExecutionContractError | undefined {
  if (status !== 'FAILED' || transientHatchetExecutionFailure(run)) return undefined;
  const pending: unknown[] = [run];
  const tasks = ownProviderValue(response, 'tasks');
  if (Array.isArray(tasks)) for (let index = 0; index < Math.min(tasks.length, 127); index++) {
    pending.push(ownProviderValue(tasks, String(index)));
  }
  const seen = new Set<object>();
  for (const value of pending) {
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (value !== run && ownProviderValue(value, 'status') !== 'FAILED') continue;
    const failure = applicationExecutionContractErrorFromMessage(ownProviderValue(value, 'errorMessage'));
    if (failure) return failure;
  }
  return undefined;
}

function providerRun(response: unknown): object {
  if (response && typeof response === 'object') {
    const run = Reflect.get(response, 'run');
    if (run && typeof run === 'object') return run;
    return response;
  }
  return {};
}

function providerStatus(run: object): string {
  const status = Reflect.get(run, 'status');
  return typeof status === 'string' ? status.toUpperCase() : 'PENDING';
}

function terminalFailureStatus(status: string): boolean {
  return new Set(['FAILED', 'TIMED_OUT', 'TIMEDOUT']).has(status);
}

function providerOutput<TOutput extends object>(run: object): TOutput {
  const output = Reflect.get(run, 'output');
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    // typecast: workflow contracts constrain successful outputs to objects.
    return {} as TOutput;
  }
  // typecast: the object/array guards establish the provider output object boundary.
  return output as TOutput;
}

function observedDurableFailure(response: unknown, run: object): ApplicationDurableError | undefined {
  const direct = durableErrorFromMessage(providerFailureMessage(run));
  if (direct) return direct;
  const tasks = ownProviderValue(response, 'tasks');
  if (!Array.isArray(tasks)) return undefined;
  for (let index = 0; index < Math.min(tasks.length, 127); index += 1) {
    const task = ownProviderValue(tasks, String(index));
    if (!task || typeof task !== 'object' || ownProviderValue(task, 'status') !== 'FAILED') continue;
    const message = providerFailureMessage(task);
    const decoded = durableErrorFromMessage(message);
    if (decoded) return decoded;
  }
  return undefined;
}

function providerFailure(
  run: object,
  runId: string,
  status: string,
  response?: unknown,
): Error {
  const message = providerFailureMessage(run);
  const contractFailure = status === 'FAILED' ? applicationExecutionContractErrorFromMessage(message) : undefined;
  if (contractFailure) return contractFailure;
  const durable = observedDurableFailure(response, run);
  if (durable) return durable;
  return new ApplicationWorkflowObservationError(
    status === 'TIMED_OUT' || status === 'TIMEDOUT' ? 'timeout' : 'failed',
    runId,
    message || `Workflow ${runId} failed.`,
  );
}

function providerExecutionFailure(
  run: object,
  fallbackCode: string,
  retryable: boolean,
  response?: unknown,
): { readonly code: string; readonly message: string; readonly retryable: boolean; readonly durable?: ApplicationDurableError['durable'] } {
  const message = providerFailureMessage(run) || fallbackCode;
  const durable = observedDurableFailure(response, run);
  return {
    code: durable?.durable.name ?? fallbackCode,
    message: durable?.message ?? message,
    retryable,
    ...(durable ? { durable: durable.durable } : {}),
  };
}

function providerFailureMessage(run: object): string {
  for (const key of ['errorMessage', 'error', 'failureReason', 'message']) {
    const value = Reflect.get(run, key);
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
      const message = Reflect.get(value, 'message');
      if (typeof message === 'string') return message;
    }
  }
  return '';
}

/**
 * Hatchet can briefly expose an execution attempt as FAILED while its durable
 * listener is being reattached after a worker replacement. The provider then
 * retries the same logical run and eventually exposes its authoritative
 * terminal state. Treating this SDK transport message as application failure
 * breaks `run.result()` exactly at the process-recovery boundary durable
 * workflows promise to survive.
 *
 * Keep the classification deliberately narrow: authored failures, durable
 * application errors, and every other provider failure remain terminal.
 */
function transientHatchetExecutionFailure(run: object): boolean {
  return providerFailureMessage(run)
    .toLocaleLowerCase('en-US')
    .includes('durablelistener stopped');
}

function providerDate(run: object, key: string): string | undefined {
  const value = Reflect.get(run, key);
  return typeof value === 'string' && value.length > 0 ? isoDate(value) : undefined;
}

function isoDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}
