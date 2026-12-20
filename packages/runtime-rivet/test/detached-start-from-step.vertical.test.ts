// A detached run asked for inside a step starts after that step closes: the request is recorded with the step's
// outcome, so the start neither opens an entry inside the step nor is lost when the run replays. A single-step
// workflow that continues as new this way N times completes N + 1 runs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import type { RivetWorkflowHandler } from '../src/workflow-run-actor.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('a detached run asked for inside a step', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('continues a single-step workflow N times into N + 1 runs', async () => {
    const continues = 3;
    const completed: number[] = [];
    const workflows: Record<string, RivetWorkflowHandler> = {
      // The whole run is one step, as a single-step workflow is lowered; it continues from inside that step.
      'neutral.countdown': async (ctx) => ctx.step('execute', async () => {
        const remaining = Number(Reflect.get(ctx.input, 'remaining'));
        if (remaining > 0) {
          const { runId } = await ctx.spawnDetachedChild('neutral.countdown', { remaining: remaining - 1 }, { key: `countdown-${remaining - 1}` });
          expect(runId).toEqual(expect.any(String));
        }
        completed.push(remaining);
        return { remaining };
      }, { wholeRun: true }),
    };
    const worker = await startRivetWorkflowWorker({ ...engine.connection, hostId: 'wf-detached-from-step', workflows });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const first = await client.start<{ readonly remaining: number }, { readonly remaining: number }>('neutral.countdown', { remaining: continues });
      // This run still returns its own output.
      expect(await first.result({ timeoutMs: 30_000 })).toEqual({ remaining: continues });
      for (const deadline = Date.now() + 30_000; !completed.includes(0); await pause(100)) {
        if (Date.now() > deadline) throw new Error(`Timed out: completed runs ${JSON.stringify(completed)}.`);
      }
      expect([...new Set(completed)].sort()).toEqual([0, 1, 2, 3]);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 90_000);
});
