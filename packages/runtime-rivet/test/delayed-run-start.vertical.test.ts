// A run started after a delay waits on the engine's durable timer: it does not start early, holds no worker while it
// waits, and still starts when the worker that scheduled it stopped mid-delay.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import type { RivetWorkflowHandler } from '../src/workflow-run-actor.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function eventually(check: () => boolean, timeoutMs: number): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; !check(); await pause(100)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the delayed run.');
  }
}

describe('a run started after a delay', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('starts a detached run no earlier than its delay, after the scheduling worker stopped mid-delay', async () => {
    const delayMs = 6_000;
    const spawned: Record<number, number> = {};
    const started: Record<number, number> = {};
    const workflows: Record<string, RivetWorkflowHandler> = {
      'neutral.paced': async (ctx) => {
        const step = Number(Reflect.get(ctx.input, 'step'));
        started[step] ??= Date.now();
        if (step < 2) {
          spawned[step] ??= Date.now();
          await ctx.spawnDetachedChild('neutral.paced', { step: step + 1 }, { key: `paced-${step + 1}`, startAfterMs: delayMs });
        }
        return { step };
      },
    };
    let worker = await startRivetWorkflowWorker({ ...engine.connection, hostId: 'wf-delayed-start-a', workflows });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const first = await client.start<{ readonly step: number }, { readonly step: number }>('neutral.paced', { step: 1 });
      expect(await first.result({ timeoutMs: 30_000 })).toEqual({ step: 1 });
      // The worker that scheduled the next run stops during the delay; a new one comes up before it ends.
      await worker.stop();
      await pause(2_000);
      expect(started[2]).toBeUndefined();
      worker = await startRivetWorkflowWorker({ ...engine.connection, hostId: 'wf-delayed-start-b', workflows });
      await eventually(() => started[2] !== undefined, 30_000);
      const spawnedAt = spawned[1];
      const startedAt = started[2];
      if (spawnedAt === undefined || startedAt === undefined) throw new Error('Expected both runs.');
      expect(startedAt - spawnedAt).toBeGreaterThanOrEqual(delayMs);
      expect(startedAt - spawnedAt).toBeLessThan(delayMs + 15_000);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 120_000);

  it('continues as new after a delay, not at once', async () => {
    const delayMs = 4_000;
    const finished: Record<number, number> = {};
    const started: Record<number, number> = {};
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-delayed-continue',
      workflows: {
        'neutral.pacedContinue': async (ctx) => {
          const step = Number(Reflect.get(ctx.input, 'step'));
          started[step] ??= Date.now();
          if (step < 2) {
            finished[step] ??= Date.now();
            await ctx.continueAsNew({ step: step + 1 }, { afterMs: delayMs });
          }
          return { step };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      await client.start<{ readonly step: number }, { readonly step: number }>('neutral.pacedContinue', { step: 1 });
      await eventually(() => started[2] !== undefined, 30_000);
      const finishedAt = finished[1];
      const startedAt = started[2];
      if (finishedAt === undefined || startedAt === undefined) throw new Error('Expected both runs.');
      expect(startedAt - finishedAt).toBeGreaterThanOrEqual(delayMs);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 120_000);
});
