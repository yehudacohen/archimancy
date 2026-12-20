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
});
