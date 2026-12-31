import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isRivetWorkflowControlError, isRivetWorkflowHistoryDivergedError } from '../src/workflow-run-actor.js';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet workflow replay determinism (context.now and HistoryDivergedError)', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('excludes HistoryDivergedError from suspension control errors while preserving Rivet yield/retry signals', () => {
    const diverged = Object.assign(new Error('Expected sleep at /step-a, found step'), { name: 'HistoryDivergedError' });
    expect(isRivetWorkflowControlError(diverged)).toBe(false);
    expect(isRivetWorkflowHistoryDivergedError(diverged)).toBe(true);

    for (const controlName of ['SleepError', 'MessageWaitError', 'EvictedError', 'StepFailedError', 'EntryInProgressError', 'RollbackCheckpointError', 'RollbackStopError']) {
      const controlError = Object.assign(new Error(controlName), { name: controlName });
      expect(isRivetWorkflowControlError(controlError)).toBe(true);
      expect(isRivetWorkflowHistoryDivergedError(controlError)).toBe(false);
    }
  });

  it('records ctx.now() durably so replays see the exact same timestamp and spawn time-keyed children once', async () => {
    let parentInvocations = 0;
    let childInvocations = 0;
    const observedStartIso: string[] = [];

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-replay-now-determinism',
      sleepTimeoutMs: 1_000,
      workflows: {
        'neutral.nowChild': async (ctx) => {
          childInvocations += 1;
          return ctx.step('work', async () => {
            // Exceed sleepTimeoutMs so the waiting parent actor yields and replays on completion wake.
            await new Promise((resolve) => setTimeout(resolve, 1_500));
            return { echoedAt: String(Reflect.get(ctx.input, 'startedAt')) };
          }, { timeoutMs: 30_000 });
        },
        'neutral.nowParent': async (ctx) => {
          parentInvocations += 1;
          const startedAt = await ctx.now();
          const startedIso = startedAt.toISOString();
          observedStartIso.push(startedIso);
          const childResult = await ctx.child<{ readonly startedAt: string }, { readonly echoedAt: string }>(
            'neutral.nowChild',
            { startedAt: startedIso },
            { key: `now-key-${startedIso}` },
          );
          const finishedAt = await ctx.now();
          return {
            startedAt: startedIso,
            echoedAt: childResult.echoedAt,
            finishedAt: finishedAt.toISOString(),
          };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<
        Record<string, never>,
        { readonly startedAt: string; readonly echoedAt: string; readonly finishedAt: string }
      >('neutral.nowParent', {});
      const result = await handle.result({ timeoutMs: 60_000 });

      expect(result.echoedAt).toBe(result.startedAt);
      expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
      // Parent replayed at least twice (initial run + wake after child completed), yet saw the EXACT same timestamp!
      expect(parentInvocations).toBeGreaterThanOrEqual(2);
      expect(new Set(observedStartIso).size).toBe(1);
      // Child was spawned and executed strictly ONCE (never re-spawned with a new wall-clock key).
      expect(childInvocations).toBe(1);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 90_000);

  it('logs HistoryDivergedError loudly and terminates the workflow as Failed instead of silently looping', async () => {
    let executions = 0;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-replay-history-diverged',
      workflows: {
        'neutral.divergingWorkflow': async (ctx) => {
          executions += 1;
          if (executions === 1) {
            // First execution records a sleep entry named 'same-step' and yields.
            await ctx.sleep('same-step', 200);
            return { branch: 'a' };
          }
          // Replay intentionally diverges by issuing a 'step' entry with the exact same name 'same-step',
          // triggering @rivetkit/workflow-engine's genuine HistoryDivergedError.
          await ctx.step('same-step', async () => 'diverged');
          return { branch: 'b' };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly branch: string }>(
        'neutral.divergingWorkflow',
        {},
      );
      await expect(handle.result({ timeoutMs: 30_000 })).rejects.toThrow();

      const observed = await handle.observe?.();
      expect(observed?.phase).toBe('Failed');
      expect(observed?.error?.code).toBe('WORKFLOW_HISTORY_DIVERGED');
      // Terminated cleanly after initial run + diverging replay (+ RivetKit's single rollback traversal);
      // wait briefly to prove it never loops again.
      const executionsAtFailure = executions;
      expect(executionsAtFailure).toBeLessThanOrEqual(3);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(executions).toBe(executionsAtFailure);

      const loggedEvents = errorSpy.mock.calls
        .map((args) => {
          try {
            // typecast: structured JSON log line parsed for event field inspection.
            return JSON.parse(String(args[0])) as Record<string, unknown>;
          } catch {
            return undefined;
          }
        })
        .filter((entry): entry is Record<string, unknown> => entry !== undefined);

      expect(loggedEvents.some(
        (entry) =>
          entry.event === 'archimancy-rivet-workflow-history-diverged'
          && entry.contract === 'neutral.divergingWorkflow'
          && entry.errorName === 'HistoryDivergedError',
      )).toBe(true);
      expect(loggedEvents.some(
        (entry) =>
          entry.event === 'archimancy-rivet-workflow-attempt-failed'
          && entry.contract === 'neutral.divergingWorkflow'
          && entry.terminal === true
          && entry.errorName === 'HistoryDivergedError',
      )).toBe(true);
    } finally {
      errorSpy.mockRestore();
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('never re-enters user workflow execution on replay after the run is cancelled', async () => {
    let executeCalls = 0;
    let enteredWait!: () => void;
    const waitEntered = new Promise<void>((resolve) => {
      enteredWait = resolve;
    });

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-replay-cancel-guard',
      workflows: {
        'neutral.cancelGuardWorkflow': async (ctx) => {
          executeCalls += 1;
          enteredWait();
          await ctx.waitFor('never-arrives');
          return { completed: true };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly completed: boolean }>(
        'neutral.cancelGuardWorkflow',
        {},
      );
      await waitEntered;
      expect(executeCalls).toBe(1);

      // Cancel while suspended inside waitFor: archimancy:mark-running already recorded
      // `{ proceed: true }`, so the replay woken by __archimancy_cancel must check live
      // SQLite state and exit cleanly without re-entering callbacks.execute.
      await handle.cancel();
      // Deliver an extra signal wake to ensure subsequent wakes also never re-enter user code.
      await client.signal('neutral.cancelGuardWorkflow', handle.id, 'never-arrives', { extra: true }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 400));

      const observed = await handle.observe?.();
      expect(observed?.phase).toBe('Cancelled');
      expect(executeCalls).toBe(1);
      await expect(handle.result({ timeoutMs: 10_000 })).rejects.toThrow();
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('exposes hasLegacyChild per call site so new runs inline tasks via ctx.step once while legacy child runs replay cleanly', async () => {
    const legacySym = Symbol.for('archimancy.rivet.hasLegacyChild');
    let inlineTaskExecutions = 0;
    let legacyChildExecutions = 0;
    const observedNewFlags: boolean[] = [];
    const observedLegacyFlags: boolean[] = [];

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-inline-task-legacy-check',
      workflows: {
        'neutral.inlineEligible': async (ctx) => {
          inlineTaskExecutions += 1;
          return { doubled: Number(Reflect.get(ctx.input, 'value')) * 2 };
        },
        'neutral.newParent': async (ctx) => {
          const check = Reflect.get(ctx, legacySym);
          observedNewFlags.push(typeof check === 'function' ? Boolean(check('neutral.inlineEligible', 'task-key-1')) : false);
          const result = await ctx.step(
            'archimancy:task:neutral.inlineEligible#1:task-key-1',
            async () => {
              inlineTaskExecutions += 1;
              return { doubled: Number(Reflect.get(ctx.input, 'value')) * 2 };
            },
            { retries: 1, retryBackoffBaseMs: 50 },
          );
          await ctx.sleep('pause-after-task', 100);
          return result;
        },
        'neutral.legacyChild': async (ctx) => {
          legacyChildExecutions += 1;
          return { echoed: Number(Reflect.get(ctx.input, 'value')) };
        },
        'neutral.legacyParent': async (ctx) => {
          const check = Reflect.get(ctx, legacySym);
          const hasLegacy = typeof check === 'function' ? Boolean(check('neutral.legacyChild', 'legacy-key-1')) : false;
          observedLegacyFlags.push(hasLegacy);
          const result = await ctx.child<{ readonly value: number }, { readonly echoed: number }>(
            'neutral.legacyChild',
            { value: Number(Reflect.get(ctx.input, 'value')) },
            { key: 'legacy-key-1' },
          );
          await ctx.sleep('pause-after-child', 100);
          return result;
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const newHandle = await client.start<{ readonly value: number }, { readonly doubled: number }>('neutral.newParent', { value: 21 });
      expect(await newHandle.result({ timeoutMs: 30_000 })).toEqual({ doubled: 42 });
      expect(inlineTaskExecutions).toBe(1);
      expect(observedNewFlags.every((flag) => flag === false)).toBe(true);

      const legacyHandle = await client.start<{ readonly value: number }, { readonly echoed: number }>('neutral.legacyParent', { value: 7 });
      expect(await legacyHandle.result({ timeoutMs: 30_000 })).toEqual({ echoed: 7 });
      expect(legacyChildExecutions).toBe(1);
      // Initial run sees false (not yet persisted); replay after child/sleep sees true so N-1 runs stay on ctx.child.
      expect(observedLegacyFlags[0]).toBe(false);
      expect(observedLegacyFlags.some((flag) => flag === true)).toBe(true);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('isolates ctx.attempt and ctx.signal per step invocation across retries and subsequent inline steps', async () => {
    const observed: {
      a: Array<{ attempt: number; signal: AbortSignal }>;
      b: Array<{ attempt: number; signal: AbortSignal }>;
    } = { a: [], b: [] };

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-inline-step-scope-isolation',
      workflows: {
        'neutral.scopedInlineSteps': async (ctx) => {
          // Sequential inline steps on one actor ctx (rivetkit/workflow rejects concurrent unjoined entries with EntryInProgressError).
          const resA = await ctx.step('archimancy:task:a#1', async () => {
            observed.a.push({ attempt: ctx.attempt, signal: ctx.signal });
            if (ctx.attempt === 1) {
              throw new Error('transient-a-failure');
            }
            return { a: ctx.attempt };
          }, { retries: 1, retryBackoffBaseMs: 50 });
          const resB = await ctx.step('archimancy:task:b#1', async () => {
            observed.b.push({ attempt: ctx.attempt, signal: ctx.signal });
            return { b: ctx.attempt };
          }, { retries: 0 });
          return { a: resA.a, b: resB.b };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly a: number; readonly b: number }>(
        'neutral.scopedInlineSteps',
        {},
      );
      expect(await handle.result({ timeoutMs: 30_000 })).toEqual({ a: 2, b: 1 });
      expect(observed.a.map((entry) => entry.attempt)).toEqual([1, 2]);
      expect(observed.b.map((entry) => entry.attempt)).toEqual([1]);
      expect(observed.a[0]?.signal).not.toBe(observed.a[1]?.signal);
      expect(observed.b[0]?.signal).not.toBe(observed.a[0]?.signal);
      expect(observed.b[0]?.signal).not.toBe(observed.a[1]?.signal);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 60_000);
});
