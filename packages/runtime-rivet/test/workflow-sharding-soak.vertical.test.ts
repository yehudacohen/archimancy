// typecast-file-boundary: Soak tests drive real Rivet workflow workers, shard actors, and engine HTTP actor listings on LocalRivetEngine.
import { setup } from 'rivetkit';
import { createClient } from 'rivetkit/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  formatWorkflowShardRunId,
  parseWorkflowShardRunId,
  workflowShardIndexForKey,
} from '../src/actor-key.js';
import type { RivetWorkflowActorCallbacks } from '../src/workflow-run-actor.js';
import { createApplicationWorkflowShardActor } from '../src/workflow-shard-actor.js';
import { startRivetWorkflowWorker } from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

interface EngineActorListing {
  readonly actor_id?: string;
  readonly name?: string;
  readonly key?: string;
  readonly destroy_ts?: number | null;
}

async function listActorsByName(
  engine: LocalRivetEngine,
  actorName: string,
): Promise<readonly EngineActorListing[]> {
  const baseEndpoint = engine.connection.endpoint.replace(/\/+$/u, '');
  const namespace = engine.connection.namespace ?? 'default';
  const actors: EngineActorListing[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < 20; page += 1) {
    const url = new URL(`${baseEndpoint}/actors`);
    url.searchParams.set('name', actorName);
    url.searchParams.set('namespace', namespace);
    if (cursor) url.searchParams.set('cursor', cursor);
    const headers: Record<string, string> = {};
    if (engine.connection.token) {
      headers.Authorization = `Bearer ${engine.connection.token}`;
    }
    const response = await fetch(url, { method: 'GET', headers });
    if (!response.ok) {
      throw new Error(`GET /actors?name=${actorName} failed with HTTP ${String(response.status)}.`);
    }
    const body = (await response.json()) as {
      readonly actors?: readonly EngineActorListing[];
      readonly pagination?: { readonly cursor?: string | null };
    };
    if (Array.isArray(body.actors)) {
      actors.push(...body.actors);
    }
    const nextCursor = body.pagination?.cursor ?? undefined;
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return actors;
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 20_000,
  intervalMs = 40,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for condition.`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

describe('workflow sharding 100-run soak and full retention purge', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'default' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('completes 100 mixed concurrent workflows across <= 16 permanent shard actors with zero per-run actors', async () => {
    const shardCount = 16;
    const largeBlob = 'x'.repeat(32 * 1024);
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-soak-100',
      catchupSpreadMs: 0,
      durableSlots: 16,
      taskSlots: 32,
      workflowSharding: { shards: shardCount },
      workflows: {
        'soak.multistep': async (ctx) => {
          const input = ctx.input as { readonly idx: number; readonly spill: boolean };
          const a = await ctx.step<{ v: number }>('prepare', async () => ({ v: input.idx + 1 }));
          const b = await ctx.step<{ v: number; blob?: string }>('compute', async () => ({
            v: a.v * 2,
            ...(input.spill ? { blob: largeBlob } : {}),
          }));
          return ctx.step('finalize', async () => ({
            kind: 'multistep',
            idx: input.idx,
            value: b.v,
            spilled: b.blob?.length === largeBlob.length,
          }));
        },
        'soak.sleep': async (ctx) => {
          const input = ctx.input as { readonly idx: number };
          await ctx.step('before-sleep', async () => ({ ok: true }));
          await ctx.sleep('pause', 100);
          return ctx.step('after-sleep', async () => ({ kind: 'sleep', idx: input.idx }));
        },
        'soak.signal': async (ctx) => {
          const input = ctx.input as { readonly idx: number };
          await ctx.step('mark-ready', async () => ({ ok: true }));
          const payload = await ctx.waitFor<{ approved: boolean; idx: number }>('approve', {
            timeoutMs: 20_000,
          });
          return { kind: 'signal', idx: input.idx, approved: payload?.approved ?? false };
        },
        'soak.child': async (ctx) => {
          const input = ctx.input as { readonly idx: number };
          return ctx.step('child-work', async () => ({ doubled: input.idx * 2 }));
        },
        'soak.parent': async (ctx) => {
          const input = ctx.input as { readonly idx: number };
          const child = await ctx.child<{ idx: number }, { doubled: number }>(
            'soak.child',
            { idx: input.idx },
            { key: `c-${String(input.idx)}` },
          );
          return { kind: 'parent', idx: input.idx, doubled: child.doubled };
        },
        'soak.cancel': async (ctx) => {
          await ctx.step('started', async () => ({ ok: true }));
          await ctx.waitFor('never', { timeoutMs: 60_000 });
          return { kind: 'cancel', reachedEnd: true };
        },
      },
    });

    try {
      const startPromises: Promise<{
        readonly kind: 'multistep' | 'sleep' | 'signal' | 'parent' | 'cancel';
        readonly idx: number;
        readonly contract: string;
        readonly runId: string;
        readonly result: (opts?: { timeoutMs?: number }) => Promise<object>;
      }>[] = [];

      // 30 multi-step (every 5th spills into wf_step_blobs)
      for (let i = 0; i < 30; i += 1) {
        startPromises.push(
          worker.runtime
            .start('soak.multistep', { idx: i, spill: i % 5 === 0 }, { idempotencyKey: `ms-${String(i)}` })
            .then((h) => ({ kind: 'multistep' as const, idx: i, contract: 'soak.multistep', runId: h.id, result: h.result })),
        );
      }
      // 20 sleep
      for (let i = 0; i < 20; i += 1) {
        startPromises.push(
          worker.runtime
            .start('soak.sleep', { idx: i }, { idempotencyKey: `sl-${String(i)}` })
            .then((h) => ({ kind: 'sleep' as const, idx: i, contract: 'soak.sleep', runId: h.id, result: h.result })),
        );
      }
      // 20 signal-wait
      for (let i = 0; i < 20; i += 1) {
        startPromises.push(
          worker.runtime
            .start('soak.signal', { idx: i }, { idempotencyKey: `sg-${String(i)}` })
            .then((h) => ({ kind: 'signal' as const, idx: i, contract: 'soak.signal', runId: h.id, result: h.result })),
        );
      }
      // 15 parent/child
      for (let i = 0; i < 15; i += 1) {
        startPromises.push(
          worker.runtime
            .start('soak.parent', { idx: i }, { idempotencyKey: `pc-${String(i)}` })
            .then((h) => ({ kind: 'parent' as const, idx: i, contract: 'soak.parent', runId: h.id, result: h.result })),
        );
      }
      // 15 cancellable
      for (let i = 0; i < 15; i += 1) {
        startPromises.push(
          worker.runtime
            .start('soak.cancel', { idx: i }, { idempotencyKey: `cn-${String(i)}` })
            .then((h) => ({ kind: 'cancel' as const, idx: i, contract: 'soak.cancel', runId: h.id, result: h.result })),
        );
      }

      const handles = await Promise.all(startPromises);
      expect(handles).toHaveLength(100);

      // Every run must use ws<NN>_... shard routing.
      const usedShards = new Set<number>();
      for (const h of handles) {
        const parsed = parseWorkflowShardRunId(h.runId);
        expect(parsed).not.toBeNull();
        expect(parsed?.shardIndex).toBeGreaterThanOrEqual(0);
        expect(parsed?.shardIndex).toBeLessThan(shardCount);
        if (parsed) usedShards.add(parsed.shardIndex);
      }
      expect(usedShards.size).toBeGreaterThan(1);
      expect(usedShards.size).toBeLessThanOrEqual(shardCount);

      // Concurrently deliver signals and register/verify signal waiters.
      const signalHandles = handles.filter((h) => h.kind === 'signal');
      await Promise.all(
        signalHandles.map(async (h) => {
          const signalId = `soak-waiter-${String(h.idx)}`;
          await worker.runtime.registerSignalWaiter(signalId, { contract: h.contract, runId: h.runId });
          expect(await worker.runtime.lookupSignalWaiter(signalId)).toEqual({
            contract: h.contract,
            runId: h.runId,
          });
          await worker.runtime.signal(h.contract, h.runId, 'approve', { approved: true, idx: h.idx });
        }),
      );

      // Concurrently cancel all 15 cancellable runs.
      const cancelHandles = handles.filter((h) => h.kind === 'cancel');
      await Promise.all(cancelHandles.map((h) => worker.runtime.cancelRun(h.contract, h.runId)));

      // Await all 85 non-cancelled runs.
      const succeededHandles = handles.filter((h) => h.kind !== 'cancel');
      const outcomes = await Promise.all(succeededHandles.map((h) => h.result({ timeoutMs: 25_000 })));
      expect(outcomes).toHaveLength(85);
      for (let i = 0; i < succeededHandles.length; i += 1) {
        const h = succeededHandles[i];
        const out = outcomes[i];
        if (!h || !out) throw new Error('Missing soak outcome.');
        if (h.kind === 'multistep') {
          expect(out).toEqual({
            kind: 'multistep',
            idx: h.idx,
            value: (h.idx + 1) * 2,
            spilled: h.idx % 5 === 0,
          });
        } else if (h.kind === 'sleep') {
          expect(out).toEqual({ kind: 'sleep', idx: h.idx });
        } else if (h.kind === 'signal') {
          expect(out).toEqual({ kind: 'signal', idx: h.idx, approved: true });
        } else if (h.kind === 'parent') {
          expect(out).toEqual({ kind: 'parent', idx: h.idx, doubled: h.idx * 2 });
        }
      }

      // Confirm all 15 cancelled runs reach Cancelled terminal phase.
      await Promise.all(
        cancelHandles.map((h) =>
          waitFor(async () => {
            const obs = await worker.runtime.observeRun(h.contract, h.runId, new Date().toISOString());
            return obs.phase === 'Cancelled' ? obs : undefined;
          }, 15_000),
        ),
      );

      // Query Rivet Engine /actors HTTP API: 0 legacy actors, <= 16 live shard actors, 0 destroyed.
      const [legacyRuns, legacyIdem, shardActors] = await Promise.all([
        listActorsByName(engine, 'applicationWorkflowRun'),
        listActorsByName(engine, 'applicationWorkflowIdempotency'),
        listActorsByName(engine, 'applicationWorkflowShard'),
      ]);
      expect(legacyRuns).toHaveLength(0);
      expect(legacyIdem).toHaveLength(0);
      expect(shardActors.length).toBeGreaterThan(0);
      expect(shardActors.length).toBeLessThanOrEqual(shardCount);
      for (const actor of shardActors) {
        expect(actor.destroy_ts ?? null).toBeNull();
      }
    } finally {
      await worker.stop();
    }
  }, 60_000);

  it('recovers from simulated mid-step crash and purges all 8 shard tables in bounded batches while keeping the shard alive', async () => {
    let clockMs = 1_700_000_000_000;
    const crashedOnce = new Set<string>();
    const callbacks: RivetWorkflowActorCallbacks = {
      async execute(contract, ctx) {
        if (contract === 'purge.child') {
          return ctx.step('child-done', async () => ({ ok: true }));
        }
        if (contract === 'purge.full') {
          const input = ctx.input as { readonly idx: number };
          await ctx.step('crash-once-and-spill', async () => {
            const key = `${ctx.runId}:step1`;
            if (input.idx === 0 && !crashedOnce.has(key)) {
              crashedOnce.add(key);
              throw new Error('simulated transient mid-step crash');
            }
            return { payload: 'b'.repeat(256), idx: input.idx };
          });
          if (input.idx % 3 === 0) {
            await ctx.child('purge.child', { idx: input.idx }, { key: `pc-${String(input.idx)}` });
          }
          if (input.idx % 2 === 0) {
            await ctx.waitFor('done', { timeoutMs: 30_000 });
          }
          return { completed: true, idx: input.idx };
        }
        return { ok: true };
      },
      async startChild(request) {
        return { runId: request.runId, admittedAt: new Date(clockMs).toISOString(), alreadyExisted: false };
      },
      async observeChild(contract, runId) {
        return {
          contract,
          runId,
          workflowRevision: 'v1',
          phase: 'Succeeded',
          result: { ok: true },
          admittedAt: new Date(clockMs).toISOString(),
          finishedAt: new Date(clockMs).toISOString(),
        };
      },
      async cancelChild() {},
    };

    const applicationWorkflowShard = createApplicationWorkflowShardActor(callbacks, {
      completedRunRetentionMs: 60_000,
      idempotencyRetentionMs: 60_000,
      retentionPurgeBatchLimit: 4,
      catchupSpreadMs: 0,
      blobSpillThresholdBytes: 64,
      childPollIntervalMs: 50,
      nowMs: () => clockMs,
    });
    const registry = setup({
      use: { applicationWorkflowShard },
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      node: { poolName: 'wf-soak-purge' },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      poolName: 'wf-soak-purge',
    });

    try {
      const shardKey = workflowShardIndexForKey('wf-soak-purge', 16);
      const shard = client.applicationWorkflowShard.getOrCreate(['wf-soak-purge', `ws${String(shardKey).padStart(2, '0')}`]);

      // Start 12 runs exercising steps, blob spills, children, signals, timers, idempotency keys, and signal waiters.
      const runIds: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const runId = formatWorkflowShardRunId(shardKey, `purge-${String(i)}`);
        runIds.push(runId);
        await shard.startRun({
          contract: 'purge.full',
          runId,
          input: { idx: i },
          idempotencyKey: `idem-purge-${String(i)}`,
        });
        await shard.registerSignalWaiter({
          signalId: `waiter-purge-${String(i)}`,
          contract: 'purge.full',
          runId,
          expiresAtMs: clockMs + 60_000,
        });
        if (i % 2 === 0) {
          await shard.signal({ runId, signalName: 'done', payload: { ok: true } });
        }
      }

      // Drive the simulated transient crash retry and wait for all 12 runs to finish.
      for (let i = 0; i < 12; i += 1) {
        const runId = runIds[i];
        if (!runId) continue;
        let retryAdvances = 0;
        await waitFor(async () => {
          const obs = await shard.observe(runId);
          if (obs?.phase === 'Succeeded') return obs;
          if (i === 0 && crashedOnce.size === 1 && retryAdvances < 10) {
            retryAdvances += 1;
            clockMs += 1_000;
          }
          await shard.tick();
          return undefined;
        }, 15_000, 30);
      }
      expect(crashedOnce.size).toBe(1);

      const beforePurge = await shard.getShardStats();
      expect(beforePurge.runsByPhase.Succeeded).toBe(12);
      expect(beforePurge.steps).toBeGreaterThan(0);
      expect(beforePurge.stepBlobs).toBeGreaterThan(0);
      expect(beforePurge.signals).toBeGreaterThan(0);
      expect(beforePurge.children).toBeGreaterThan(0);
      expect(beforePurge.idempotencyKeys).toBe(12);
      expect(beforePurge.signalWaiters).toBe(12);

      // Advance clock past retention and purge in bounded batches (limit = 4).
      clockMs += 120_000;
      const afterPurge = await waitFor(async () => {
        await shard.tick();
        const stats = await shard.getShardStats();
        const totalRuns = Object.values(stats.runsByPhase).reduce((sum, n) => sum + n, 0);
        if (
          totalRuns === 0
          && stats.steps === 0
          && stats.stepBlobs === 0
          && stats.signals === 0
          && stats.children === 0
          && stats.timers === 0
          && stats.idempotencyKeys === 0
          && stats.signalWaiters === 0
        ) {
          return stats;
        }
        return undefined;
      }, 15_000, 20);
      expect(afterPurge.steps).toBe(0);
      expect(afterPurge.stepBlobs).toBe(0);
      expect(afterPurge.signals).toBe(0);
      expect(afterPurge.children).toBe(0);
      expect(afterPurge.timers).toBe(0);
      expect(afterPurge.idempotencyKeys).toBe(0);
      expect(afterPurge.signalWaiters).toBe(0);
      expect(Object.values(afterPurge.runsByPhase).reduce((sum, n) => sum + n, 0)).toBe(0);

      // Shard remains permanently alive and serves brand-new runs after full purge.
      const freshRunId = formatWorkflowShardRunId(shardKey, 'post-purge-1');
      await shard.startRun({
        contract: 'purge.child',
        runId: freshRunId,
        input: {},
      });
      const freshObs = await waitFor(async () => {
        const obs = await shard.observe(freshRunId);
        return obs?.phase === 'Succeeded' ? obs : undefined;
      }, 10_000);
      expect(freshObs.result).toEqual({ ok: true });
    } finally {
      await registry.shutdown();
    }
  }, 60_000);
});
