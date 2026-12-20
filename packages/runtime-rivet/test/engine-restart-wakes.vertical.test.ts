// A parent waiting on a child, or sleeping, resumes after the engine process it was placed on dies and comes back
// on the same storage, as an engine replica does when its node is interrupted. Each case records how the parent woke.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition timed out');
    await wait(50);
  }
}

describe('workflow wakes across an engine restart', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('a sleeping parent waiting on a running child resumes when the child completes after the restart', async () => {
    let childRuns = 0;
    let parentRuns = 0;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-restart-child',
      sleepTimeoutMs: 2_000,
      workflows: {
        'neutral.restartChild': async (ctx) => {
          childRuns += 1;
          return ctx.step('slow', async () => {
            await wait(15_000);
            return { done: true };
          }, { timeoutMs: 60_000 });
        },
        'neutral.restartParent': async (ctx) => {
          parentRuns += 1;
          return ctx.child<Record<string, never>, { readonly done: boolean }>('neutral.restartChild', {}, { key: 'restart-child' });
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly done: boolean }>('neutral.restartParent', {});
      await until(() => childRuns > 0, 30_000);
      await wait(4_000); // the parent's actor is asleep now, waiting on the push or its fallback alarm
      await engine.restart();
      expect(await handle.result({ timeoutMs: 120_000 })).toEqual({ done: true });
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 240_000);

  it('a child started just before the restart runs, and its parent resumes', async () => {
    let childRuns = 0;
    let parentRuns = 0;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-restart-early-child',
      sleepTimeoutMs: 2_000,
      workflows: {
        'neutral.earlyChild': async (ctx) => {
          childRuns += 1;
          return ctx.step('quick', async () => ({ done: true }));
        },
        'neutral.earlyParent': async (ctx) => {
          parentRuns += 1;
          return ctx.child<Record<string, never>, { readonly done: boolean }>('neutral.earlyChild', {}, { key: 'early-child' });
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly done: boolean }>('neutral.earlyParent', {});
      await until(() => parentRuns > 0, 30_000);
      await engine.restart();
      expect(await handle.result({ timeoutMs: 120_000 })).toEqual({ done: true });
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 240_000);

  it('a sleeping parent wakes at its alarm after the restart', async () => {
    let woke = false;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-restart-sleep',
      sleepTimeoutMs: 2_000,
      workflows: {
        'neutral.sleeper': async (ctx) => {
          await ctx.sleep('nap', 15_000);
          return ctx.step('after', async () => { woke = true; return { woke: true }; });
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const handle = await client.start<Record<string, never>, { readonly woke: boolean }>('neutral.sleeper', {});
      await wait(5_000);
      await engine.restart();
      expect(await handle.result({ timeoutMs: 120_000 })).toEqual({ woke: true });
      expect(woke).toBe(true);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 240_000);
});
