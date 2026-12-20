import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isApplicationExecutionContractErrorCode } from '@archimancy/archimancy/workflow-runtime';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('honors bounded explicit HTTP workflow observations without changing default or cancellation', async () => {
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-observation-options-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph: discovered.value.graph, entrypoint, outDir: directory, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    // typecast: The emitted artifact count is asserted immediately above.
    const generatedEntrypoint = await readFile(join(directory, artifacts[0]!.name, 'http.generated.ts'), 'utf8');
    const observationFragment = (signature: string) => {
      const start = generatedEntrypoint.indexOf(signature);
      const end = generatedEntrypoint.indexOf('\n}\n', start) + 3;
      expect(start).toBeGreaterThanOrEqual(0); expect(end).toBeGreaterThan(start);
      return generatedEntrypoint.slice(start, end);
    };
    let observationClock = 0;
    let observationAttempts = 0;
    let gatewayStarts = 0;
    let gatewayCancels = 0;
    let succeedAtAttempt = 5;
    let forwardedResultTimeout: number | undefined;
    const perObservationTimeouts: number[] = [];
    const scopeAbort = new AbortController();
    const observationContext = { signal: scopeAbort.signal };
    let observerAbort: AbortController | undefined;
    let observationFunctions: { timeout(options?: object): number; wait(provider: object, options?: object): Promise<object>;
      handle(...args: unknown[]): (input: object, metadata?: object, result?: object) => Promise<object> };
    const observedRun = {
      id: 'same-retained-run',
      async observe(options: { timeoutMs: number; signal?: AbortSignal }) {
        perObservationTimeouts.push(options.timeoutMs);
        observationClock += Math.min(10000, options.timeoutMs);
        observationAttempts += 1;
        observerAbort?.abort(new Error('inert-observation-cancelled'));
        return observationAttempts >= succeedAtAttempt ? { phase: 'Succeeded', result: { accepted: true } } : { phase: 'Running' };
      },
      result(options: { timeoutMs: number; signal?: AbortSignal }) {
        forwardedResultTimeout = options.timeoutMs;
        expect(options.signal).toBe(scopeAbort.signal);
        return observationFunctions.wait(observedRun, options);
      },
      async cancel() { gatewayCancels += 1; },
    };
    const fragmentInputs = {
      isApplicationExecutionContractErrorCode,
      Date: { now: () => observationClock },
      setTimeout: (callback: () => void, milliseconds: number) => { observationClock += milliseconds; queueMicrotask(callback); return 0; },
      directWorkflowScope: { getStore: () => observationContext },
      validate: (_schema: object, value: object) => value,
      workflowLookupBindings: new WeakMap(),
      workflowMetadata: (_context: object, _contract: string, _input: object, metadata: object) => metadata,
      startWorkflowGatewayRun: async () => { gatewayStarts += 1; return observedRun; },
    };
    observationFunctions = new Function(...Object.keys(fragmentInputs),
      observationFragment('class HttpFailure extends Error {') + '\n'
      + observationFragment('function workflowResultObservationTimeout(') + '\n'
      + observationFragment('async function waitForWorkflowGatewayResult(') + '\n'
      + observationFragment('function workflowHandle(')
      + '\nreturn { timeout: workflowResultObservationTimeout, wait: waitForWorkflowGatewayResult, handle: workflowHandle };')(...Object.values(fragmentInputs));
    expect(observationFunctions.timeout()).toBe(30000);
    expect(observationFunctions.timeout({ timeoutMs: 90000 })).toBe(90000);
    expect(observationFunctions.timeout({ timeoutMs: 120000 })).toBe(120000);
    for (const timeoutMs of [0, -1, 1.5, 120001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => observationFunctions.timeout({ timeoutMs })).toThrow('integer from 1 to 120000');
    }
    const actualWorkflowHandle = observationFunctions.handle('workflow', 'inert.observe.v1', 'v1', {}, {}, {}, 'http://inert');
    await expect(actualWorkflowHandle({}, {}, { timeoutMs: 90000 })).resolves.toEqual({ accepted: true });
    expect(forwardedResultTimeout).toBe(90000);
    expect(observationClock).toBeGreaterThan(30000);
    expect(perObservationTimeouts.every(timeout => timeout <= 15000)).toBe(true);
    expect(gatewayStarts).toBe(1);
    expect(gatewayCancels).toBe(0);
    for (const timeoutMs of [0, 120001, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(actualWorkflowHandle({}, {}, { timeoutMs })).rejects.toThrow('integer from 1 to 120000');
    }
    expect(gatewayStarts).toBe(1); // Invalid options never dispatch another run.
    observationClock = 0; observationAttempts = 0; succeedAtAttempt = Number.POSITIVE_INFINITY;
    await expect(actualWorkflowHandle({}, {})).rejects.toThrow('Workflow result observation timed out');
    expect(forwardedResultTimeout).toBe(30000);
    expect(gatewayStarts).toBe(2); expect(gatewayCancels).toBe(0);
    observationClock = 0; observationAttempts = 0; observerAbort = new AbortController();
    await expect(observationFunctions.wait(observedRun, { timeoutMs: 90000, signal: observerAbort.signal }))
      .rejects.toThrow('inert-observation-cancelled');
    expect(gatewayStarts).toBe(2); expect(gatewayCancels).toBe(0);
    observerAbort = undefined;
    let deterministicObservations = 0;
    const contractCode = 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID';
    await expect(observationFunctions.wait({ observe: async () => {
      deterministicObservations += 1;
      return { phase: 'Failed', error: { code: contractCode, retryable: false, message: 'private provider text' } };
    } }, { timeoutMs: 90000 })).rejects.toMatchObject({ status: 500, code: contractCode, message: contractCode });
    expect(deterministicObservations).toBe(1);
    let handledChildObservations = 0;
    await expect(observationFunctions.wait({ observe: async () => {
      handledChildObservations += 1;
      return handledChildObservations === 1
        ? { phase: 'Running', error: { code: contractCode, retryable: false } }
        : { phase: 'Succeeded', result: { recovered: true } };
    } }, { timeoutMs: 90000 })).resolves.toEqual({ recovered: true });
    expect(handledChildObservations).toBe(2);
    for (const error of [{ code: contractCode, retryable: true }, { code: 'UNKNOWN_PRIVATE_CODE', retryable: false }]) {
      observationClock = 0;
      await expect(observationFunctions.wait({ observe: async () => {
        observationClock += 16000;
        return { phase: 'Running', error };
      } }, { timeoutMs: 30000 })).rejects.toThrow('Workflow result observation timed out');
    }
    scopeAbort.abort(new Error('inert-request-aborted'));
    await expect(actualWorkflowHandle({}, {}, { timeoutMs: 90000 })).rejects.toThrow('inert-request-aborted');
    expect(gatewayCancels).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
