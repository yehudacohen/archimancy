import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('a parent waiting on a child', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('replays neither child nor parent while the parent waits, including on a child queued behind a task slot', async () => {
    const parentRuns: Record<string, number> = {};
    const childRuns: Record<string, number> = {};
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-child-await-replays',
      taskSlots: 1,
      workflows: {
        'neutral.slowChild': async (ctx) => {
          const label = String(Reflect.get(ctx.input, 'label'));
          childRuns[label] = (childRuns[label] ?? 0) + 1;
          return ctx.step('slow', async () => {
            await new Promise((resolve) => setTimeout(resolve, 12_000));
            return { label };
          }, { timeoutMs: 60_000 });
        },
        'neutral.waitingParent': async (ctx) => {
          const label = String(Reflect.get(ctx.input, 'label'));
          parentRuns[label] = (parentRuns[label] ?? 0) + 1;
          return ctx.child<{ readonly label: string }, { readonly label: string }>(
            'neutral.slowChild',
            { label },
            { key: `child-${label}` },
          );
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handles = await Promise.all(
        ['a', 'b', 'c'].map((label) =>
          client.start<{ readonly label: string }, { readonly label: string }>('neutral.waitingParent', { label }),
        ),
      );
      const results = await Promise.all(handles.map((handle) => handle.result({ timeoutMs: 90_000 })));
      expect(results.map((result) => result.label).sort()).toEqual(['a', 'b', 'c']);
      // Each child ran 12 s, the last one after waiting about 24 s for the slot,
      // while its parent waited about 36 s.
      expect(childRuns).toEqual({ a: 1, b: 1, c: 1 });
      // A parent runs once to start and wait, and once more when its child
      // pushes completion; it does not replay on a polling timer meanwhile.
      for (const runs of Object.values(parentRuns)) expect(runs).toBeLessThanOrEqual(2);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 120_000);

  it('runs a step longer than the actor sleep timeout once, and its waiting parent does not replay on a timer', async () => {
    let childRuns = 0;
    let stepAttempts = 0;
    let parentRuns = 0;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-long-step-replays',
      sleepTimeoutMs: 5_000,
      workflows: {
        'neutral.longChild': async (ctx) => {
          childRuns += 1;
          return ctx.step('long', async () => {
            stepAttempts += 1;
            await new Promise((resolve) => setTimeout(resolve, 20_000));
            return { done: true };
          }, { timeoutMs: 60_000 });
        },
        'neutral.longParent': async (ctx) => {
          parentRuns += 1;
          return ctx.child<Record<string, never>, { readonly done: boolean }>('neutral.longChild', {}, { key: 'long-child' });
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly done: boolean }>('neutral.longParent', {});
      expect(await handle.result({ timeoutMs: 90_000 })).toEqual({ done: true });
      expect({ childRuns, stepAttempts }).toEqual({ childRuns: 1, stepAttempts: 1 });
      expect(parentRuns).toBeLessThanOrEqual(2);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 120_000);

  it('picks up a child whose completion push never reaches the parent on the fallback poll, so the parent never hangs', async () => {
    // Two parents attach to one child run by its run id. The child records one
    // parent and pushes completion only to it; the other parent's push is lost.
    let childRuns = 0;
    const parentRuns: Record<string, number> = {};
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-lost-push',
      childAwaitFallbackMs: 2_000,
      workflows: {
        'neutral.sharedChild': async (ctx) => {
          childRuns += 1;
          return ctx.step('shared', async () => {
            await new Promise((resolve) => setTimeout(resolve, 4_000));
            return { shared: true };
          });
        },
        'neutral.attachingParent': async (ctx) => {
          const label = String(Reflect.get(ctx.input, 'label'));
          parentRuns[label] = (parentRuns[label] ?? 0) + 1;
          return ctx.child<Record<string, never>, { readonly shared: boolean }>(
            'neutral.sharedChild',
            {},
            { runId: 'shared-child-run' },
          );
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const first = await client.start<{ readonly label: string }, { readonly shared: boolean }>('neutral.attachingParent', { label: 'first' });
      const second = await client.start<{ readonly label: string }, { readonly shared: boolean }>('neutral.attachingParent', { label: 'second' });
      const results = await Promise.all([first.result({ timeoutMs: 30_000 }), second.result({ timeoutMs: 30_000 })]);
      expect(results).toEqual([{ shared: true }, { shared: true }]);
      expect(childRuns).toBe(1);
      // The parent without the push re-checked on the 2 s fallback, not more often.
      for (const runs of Object.values(parentRuns)) expect(runs).toBeLessThanOrEqual(5);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('resumes a sleeping parent on its next wake when the completion push was lost and its fallback alarm never fires', async () => {
    // The second parent's push is lost (the child pushes only to the parent it recorded), and the fallback alarm is
    // ten minutes away, as an alarm lost with an engine replica would be. The parent sleeps; the next caller wakes it.
    // childRuns counts executions of the child's step, not replays of its workflow function after it sleeps.
    let childRuns = 0;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-lost-push-lost-alarm',
      sleepTimeoutMs: 2_000,
      childAwaitFallbackMs: 600_000,
      workflows: {
        'neutral.wakeChild': async (ctx) => {
          return ctx.step('shared', async () => {
            childRuns += 1;
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            return { shared: true };
          });
        },
        'neutral.wakeParent': async (ctx) => ctx.child<Record<string, never>, { readonly shared: boolean }>(
          'neutral.wakeChild',
          {},
          { runId: 'wake-shared-child-run' },
        ),
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const first = await client.start<{ readonly label: string }, { readonly shared: boolean }>('neutral.wakeParent', { label: 'first' });
      const second = await client.start<{ readonly label: string }, { readonly shared: boolean }>('neutral.wakeParent', { label: 'second' });
      expect(await first.result({ timeoutMs: 30_000 })).toEqual({ shared: true });
      // Leave the second parent idle past its sleep timeout, so the next call is a fresh wake.
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      expect(await second.result({ timeoutMs: 20_000 })).toEqual({ shared: true });
      expect(childRuns).toBe(1);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 90_000);
});
