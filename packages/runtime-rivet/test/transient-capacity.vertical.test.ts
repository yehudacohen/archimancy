import { describe, expect, test } from 'vitest';
import { awaitRivetWorkflowExecutor, type RivetWorkflowExecutor } from '../src/host.js';
import {
  isTransientRivetCapacityError,
  RivetEventLogDescribeTimeoutError,
  rivetRetryAfterHintMs,
} from '../src/transient-capacity.js';
import { rivetWorkflowStepTransientRetries, rivetWorkflowTransientRetryDelayMs } from '../src/workflow-run-actor.js';

describe('Rivet transient capacity classification', () => {
  test('recognizes engine overload, missing nodes, try-again closes and describe timeouts', () => {
    const storageOverload = new Error('overloaded: The storage host refused the command (command_capacity); retry after 100 ms.');
    const structured = Object.assign(new Error('Actor call failed'), { group: 'guard', code: 'service_unavailable' });
    const noResponders = Object.assign(new Error('request failed'), { group: 'ups', code: 'no_responders' });
    const envoySelection = new Error('core.internal_error', { cause: new Error('envoy selection failed\n\nCaused by:\n    deadline elapsed') });
    const tryAgainLater = Object.assign(new Error('socket closed'), { code: 1013 });
    const metadataHint = Object.assign(new Error('refused'), { group: 'actor', code: 'busy', metadata: { retry_after_ms: 250 } });
    const describeTimeout = new RivetEventLogDescribeTimeoutError('events', 5_000);
    // A describe timeout that crossed a process boundary keeps only its text.
    const describeTimeoutText = new Error(describeTimeout.message);
    // The Rivet client could not reach the engine at all (it is restarting), seen
    // directly or wrapped by a failure that kept it as the cause.
    const engineUnreachable = new Error('HTTP request error: Request failed: TypeError: fetch failed', { cause: new TypeError('fetch failed') });
    const engineUnreachableWrapped = new Error('step failed', { cause: engineUnreachable });

    for (const failure of [storageOverload, structured, noResponders, envoySelection, tryAgainLater, metadataHint, describeTimeout, describeTimeoutText, engineUnreachable, engineUnreachableWrapped]) {
      expect(isTransientRivetCapacityError(failure)).toBe(true);
    }
  });

  test('leaves application failures with generic words to the author retry policy', () => {
    for (const failure of [
      new Error('upstream request timeout'),
      new Error('inventory service unavailable'),
      new Error('payment provider is overloaded today'),
      // An application's own outbound fetch failure is not an engine refusal.
      new TypeError('fetch failed'),
      new Error('Request failed: TypeError: fetch failed'),
      Object.assign(new Error('rate limited'), { retryAfterMs: 2_000 }),
      Object.assign(new Error('not found'), { group: 'actor', code: 'not_found' }),
      new TypeError('Cannot read properties of undefined'),
      'plain failure',
      undefined,
    ]) {
      expect(isTransientRivetCapacityError(failure)).toBe(false);
    }
    // The hint parser still reads a plain retryAfterMs for delivery backoff.
    expect(rivetRetryAfterHintMs(Object.assign(new Error('rate limited'), { retryAfterMs: 2_000 }))).toBe(2_000);
  });

  test('backs off from about one second to one minute with reproducible per-run jitter and the engine hint as floor', () => {
    const seeds = Array.from({ length: 40 }, (_, index) => JSON.stringify(['neutral.flow', `run-${index}`, 'step', 1]));
    const first = seeds.map((seed) => rivetWorkflowTransientRetryDelayMs(1, { seed }));
    expect(Math.min(...first)).toBeGreaterThanOrEqual(500);
    expect(Math.max(...first)).toBeLessThanOrEqual(1_000);
    // Concurrent runs spread out instead of retrying together.
    expect(new Set(first).size).toBeGreaterThan(30);
    // One run's schedule is a pure function of its seed, so replay sees the same wait.
    expect(seeds.map((seed) => rivetWorkflowTransientRetryDelayMs(1, { seed }))).toEqual(first);

    const late = rivetWorkflowTransientRetryDelayMs(12, { seed: seeds[0] ?? '' });
    expect(late).toBeGreaterThanOrEqual(30_000);
    expect(late).toBeLessThanOrEqual(60_000);
    expect(rivetWorkflowTransientRetryDelayMs(1, { seed: seeds[0] ?? '', retryAfterMs: 5_000 })).toBe(5_000);
    expect(rivetWorkflowTransientRetryDelayMs(1, { seed: seeds[0] ?? '', retryAfterMs: 600_000 })).toBe(60_000);

    const total = Array.from({ length: rivetWorkflowStepTransientRetries }, (_, index) =>
      rivetWorkflowTransientRetryDelayMs(index + 1, { seed: JSON.stringify(['neutral.flow', 'run', 'step', index + 1]) }))
      .reduce((sum, delay) => sum + delay, 0);
    // Long enough to ride out an engine restart, bounded well under an hour.
    expect(total).toBeGreaterThanOrEqual(5 * 60_000);
    expect(total).toBeLessThanOrEqual(12 * 60_000);
  });
});

describe('Rivet workflow executor attachment', () => {
  const executor: RivetWorkflowExecutor = async () => ({ ok: true });

  test('an execution that arrives before the executor attaches waits for it', async () => {
    const slot: { workflowExecutor: RivetWorkflowExecutor | undefined; readonly workflowExecutorWaiters: Set<() => void> } = {
      workflowExecutor: undefined,
      workflowExecutorWaiters: new Set(),
    };
    const waiting = awaitRivetWorkflowExecutor(slot, 'neutral.flow', new AbortController().signal, 5_000);
    slot.workflowExecutor = executor;
    for (const wake of [...slot.workflowExecutorWaiters]) wake();
    await expect(waiting).resolves.toBe(executor);
    expect(slot.workflowExecutorWaiters.size).toBe(0);
  });

  test('a stopped actor stops waiting with the stop reason, and a host that never attaches fails after the deadline', async () => {
    const slot = { workflowExecutor: undefined, workflowExecutorWaiters: new Set<() => void>() };
    const stop = new AbortController();
    const evicted = Object.assign(new Error('evicted'), { name: 'EvictedError' });
    const waiting = awaitRivetWorkflowExecutor(slot, 'neutral.flow', stop.signal, 5_000);
    stop.abort(evicted);
    await expect(waiting).rejects.toBe(evicted);
    expect(slot.workflowExecutorWaiters.size).toBe(0);

    await expect(awaitRivetWorkflowExecutor(slot, 'neutral.flow', new AbortController().signal, 10))
      .rejects.toThrow('Rivet workflow host has no registered workflow executor for contract neutral.flow.');
  });
});
