// typecast-file-boundary: Vertical tests drive real Rivet workflow workers and clients over LocalRivetEngine.
import { setup } from 'rivetkit';
import { createClient } from 'rivetkit/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boundRivetActorKey,
  formatWorkflowShardActorKey,
  formatWorkflowShardRunId,
  parseWorkflowShardRunId,
  workflowShardIndexForKey,
} from '../src/actor-key.js';
import { acquireRivetClient } from '../src/host.js';
import {
  createRivetWorkflowRuntime,
  createRivetWorkflowRuntimeFromEnvironment,
  resolveRivetWorkflowSharding,
  startRivetWorkflowWorker,
} from '../src/workflow-runtime.js';
import { createApplicationWorkflowShardActor } from '../src/workflow-shard-actor.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 15_000,
  intervalMs = 50,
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

describe('workflow sharding dual-routing on LocalRivetEngine', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'default' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('validates shard counts and isolates shard actor keys per runner pool inside a shared namespace', () => {
    expect(() =>
      createRivetWorkflowRuntime({
        endpoint: engine.connection.endpoint,
        pool: 'wf-validate',
        workflowSharding: { shards: 0 },
      }),
    ).toThrow(/shardCount/u);
    expect(() =>
      createRivetWorkflowRuntime({
        endpoint: engine.connection.endpoint,
        pool: 'wf-validate',
        workflowSharding: { shards: 101 },
      }),
    ).toThrow(/shardCount/u);
    expect(() =>
      createRivetWorkflowRuntime({
        endpoint: engine.connection.endpoint,
        pool: 'wf-validate',
        workflowSharding: { shards: 1.5 },
      }),
    ).toThrow(/shardCount/u);

    expect(formatWorkflowShardActorKey('pool-a', 0)).toEqual(['pool-a', 'ws00']);
    expect(formatWorkflowShardActorKey('pool-b', 0)).toEqual(['pool-b', 'ws00']);
    expect(formatWorkflowShardActorKey('pool-a', 0)).not.toEqual(
      formatWorkflowShardActorKey('pool-b', 0),
    );
  });

  it('preserves 100% legacy behavior when workflowSharding is omitted', async () => {
    let executions = 0;
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-legacy',
      catchupSpreadMs: 0,
      workflows: {
        'demo.legacy': async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, count: executions };
        },
      },
    });
    try {
      const first = await worker.runtime.start('demo.legacy', {}, { idempotencyKey: 'leg-k1' });
      const second = await worker.runtime.start('demo.legacy', {}, { idempotencyKey: 'leg-k1' });
      expect(parseWorkflowShardRunId(first.id)).toBeNull();
      expect(second.id).toBe(first.id);
      const out = await first.result({ timeoutMs: 10_000 });
      expect(out).toEqual({ runId: first.id, count: 1 });
      expect(executions).toBe(1);
    } finally {
      await worker.stop();
    }
  }, 60_000);

  it('mints ws<NN>_ runIds, atomically deduplicates idempotency keys, and dual-routes observe/signal/cancel', async () => {
    let executions = 0;
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-sharded',
      catchupSpreadMs: 0,
      workflowSharding: { shards: 16 },
      workflows: {
        'demo.sharded': async (ctx) => {
          await ctx.step('count-once', async () => {
            executions += 1;
            return { ok: true };
          });
          const sig = await ctx.waitFor<{ value: number }>('go', { timeoutMs: 10_000 });
          return { runId: ctx.runId, value: sig?.value ?? -1 };
        },
        'demo.cancel': async (ctx) => {
          await ctx.waitFor('never', { timeoutMs: 60_000 });
          return { ok: false };
        },
      },
    });
    try {
      const run = await worker.runtime.start('demo.sharded', {}, { idempotencyKey: 'sh-k1' });
      const dup = await worker.runtime.start('demo.sharded', {}, { idempotencyKey: 'sh-k1' });
      const parsed = parseWorkflowShardRunId(run.id);
      expect(parsed).not.toBeNull();
      expect(run.id.length).toBeLessThanOrEqual(64);
      expect(parsed?.shardIndex).toBe(workflowShardIndexForKey('demo.sharded\0sh-k1', 16));
      expect(dup.id).toBe(run.id);

      await worker.runtime.signal('demo.sharded', run.id, 'go', { value: 42 });
      const out = await run.result({ timeoutMs: 10_000 });
      expect(out).toEqual({ runId: run.id, value: 42 });
      expect(executions).toBe(1);

      const observed = await worker.runtime.observeRun('demo.sharded', run.id, new Date().toISOString());
      expect(observed.phase).toBe('Succeeded');

      const cancellable = await worker.runtime.start('demo.cancel', {});
      expect(parseWorkflowShardRunId(cancellable.id)).not.toBeNull();
      await worker.runtime.cancelRun('demo.cancel', cancellable.id);
      const cancelledObs = await waitFor(async () => {
        const o = await worker.runtime.observeRun('demo.cancel', cancellable.id, new Date().toISOString());
        return o.phase === 'Cancelled' ? o : undefined;
      }, 10_000);
      expect(cancelledObs.phase).toBe('Cancelled');
    } finally {
      await worker.stop();
    }
  }, 60_000);

  it('supports zero-downtime N-1 mixed-mode coexistence between legacy and sharded runs', async () => {
    const workerLegacy = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-mixed-n1',
      hostId: 'node-legacy',
      catchupSpreadMs: 0,
      workflows: {
        'demo.wait': async (ctx) => {
          const sig = await ctx.waitFor<{ from: string }>('resume', { timeoutMs: 20_000 });
          return { runId: ctx.runId, from: sig?.from ?? 'none' };
        },
        'demo.cancel-wait': async (ctx) => {
          await ctx.waitFor('never', { timeoutMs: 60_000 });
          return { done: false };
        },
      },
    });
    const shardedClient = createRivetWorkflowRuntime({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-mixed-n1',
      workflowSharding: { shards: 16 },
    });
    try {
      // Start two legacy runs with workflowSharding off.
      const legacyWait = await workerLegacy.runtime.start('demo.wait', {});
      const legacyCancel = await workerLegacy.runtime.start('demo.cancel-wait', {});
      expect(parseWorkflowShardRunId(legacyWait.id)).toBeNull();
      expect(parseWorkflowShardRunId(legacyCancel.id)).toBeNull();

      // Start a new sharded run through the upgraded sharded client against the SAME worker pool
      // (applicationWorkflowShard is always registered on 'workflows' hosts even before opt-in).
      const shardedRun = await shardedClient.start('demo.wait', {});
      expect(parseWorkflowShardRunId(shardedRun.id)).not.toBeNull();

      // Sharded client seamlessly signals, observes, and cancels in-flight legacy runs AND sharded runs.
      await shardedClient.signal('demo.wait', legacyWait.id, 'resume', { from: 'sharded-client' });
      await shardedClient.signal('demo.wait', shardedRun.id, 'resume', { from: 'sharded-client' });
      await shardedClient.cancelRun('demo.cancel-wait', legacyCancel.id);

      const legacyAttached = await shardedClient.attach('demo.wait', legacyWait.id, new Date().toISOString());
      expect(await legacyAttached.result({ timeoutMs: 10_000 })).toEqual({
        runId: legacyWait.id,
        from: 'sharded-client',
      });
      expect(await shardedRun.result({ timeoutMs: 10_000 })).toEqual({
        runId: shardedRun.id,
        from: 'sharded-client',
      });
      const cancelled = await waitFor(async () => {
        const obs = await shardedClient.observeRun('demo.cancel-wait', legacyCancel.id, new Date().toISOString());
        return obs.phase === 'Cancelled' ? obs : undefined;
      }, 10_000);
      expect(cancelled.phase).toBe('Cancelled');
    } finally {
      await shardedClient.close();
      await workerLegacy.stop();
    }
  }, 60_000);

  it('completes cross-shard and same-shard (shards=1, durableSlots=1) parent-child, detached, and continueAsNew without deadlock', async () => {
    const detachedSeen: string[] = [];
    const startWithPool = (pool: string, shards: number, durableSlots?: number) =>
      startRivetWorkflowWorker({
        endpoint: engine.connection.endpoint,
        token: engine.connection.token,
        pool,
        catchupSpreadMs: 0,
        workflowSharding: { shards },
        ...(durableSlots !== undefined ? { durableSlots } : {}),
        workflows: {
          'demo.child': async (ctx) => {
            const input = ctx.input as { readonly v: number };
            return { doubled: input.v * 2, childRunId: ctx.runId };
          },
          'demo.detached': async (ctx) => {
            detachedSeen.push(ctx.runId);
            return { detached: true };
          },
          'demo.parent': async (ctx) => {
            const child = await ctx.child<{ v: number }, { doubled: number; childRunId: string }>(
              'demo.child',
              { v: 21 },
              { key: 'only-child' },
            );
            const detached = await ctx.spawnDetachedChild('demo.detached', {}, { key: 'd1' });
            return { child, detachedRunId: detached.runId };
          },
          'demo.cont': async (ctx) => {
            const input = ctx.input as { readonly step: number };
            if (input.step === 0) {
              return ctx.continueAsNew({ step: 1 });
            }
            return { finalStep: input.step, finalRunId: ctx.runId };
          },
        },
      });

    // Cross-shard (shards: 16).
    const crossWorker = await startWithPool('wf-cross-shard', 16);
    try {
      const parentRun = await crossWorker.runtime.start('demo.parent', {});
      expect(parseWorkflowShardRunId(parentRun.id)).not.toBeNull();
      const parentOut = await parentRun.result({ timeoutMs: 15_000 }) as {
        readonly child: { readonly doubled: number; readonly childRunId: string };
        readonly detachedRunId: string;
      };
      expect(parentOut.child.doubled).toBe(42);
      expect(parseWorkflowShardRunId(parentOut.child.childRunId)).not.toBeNull();
      expect(parseWorkflowShardRunId(parentOut.detachedRunId)).not.toBeNull();
      await waitFor(async () => (detachedSeen.includes(parentOut.detachedRunId) ? true : undefined), 10_000);

      const contRun = await crossWorker.runtime.start('demo.cont', { step: 0 });
      const contOut = await contRun.result({ timeoutMs: 15_000 }) as {
        readonly finalStep: number;
        readonly finalRunId: string;
      };
      expect(contOut.finalStep).toBe(1);
      expect(parseWorkflowShardRunId(contOut.finalRunId)).not.toBeNull();
    } finally {
      await crossWorker.stop();
    }

    // Same-shard (shards: 1, durableSlots: 1) — verifies zero deadlock when parent parks.
    const sameWorker = await startWithPool('wf-same-shard', 1, 1);
    try {
      const parentRun = await sameWorker.runtime.start('demo.parent', {});
      expect(parseWorkflowShardRunId(parentRun.id)?.shardIndex).toBe(0);
      const parentOut = await parentRun.result({ timeoutMs: 15_000 }) as {
        readonly child: { readonly doubled: number; readonly childRunId: string };
      };
      expect(parentOut.child.doubled).toBe(42);
      expect(parseWorkflowShardRunId(parentOut.child.childRunId)?.shardIndex).toBe(0);
    } finally {
      await sameWorker.stop();
    }
  }, 60_000);

  it('supports mixed-mode parent-child (legacy -> sharded and sharded -> legacy)', async () => {
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-mixed-parent-child',
      catchupSpreadMs: 0,
      workflowSharding: { shards: 8 },
      workflows: {
        'demo.leaf': async (ctx) => {
          const input = ctx.input as { readonly n: number };
          return { n: input.n + 1, runId: ctx.runId };
        },
        'demo.parent-sharded-child': async (ctx) => {
          const childRunId = formatWorkflowShardRunId(3, `mix-child-${ctx.runId.slice(-8)}`);
          return ctx.child('demo.leaf', { n: 10 }, { key: 'sh-leaf', runId: childRunId });
        },
        'demo.parent-legacy-child': async (ctx) => {
          const childRunId = `legacy-leaf-${ctx.runId.slice(-8)}`;
          return ctx.child('demo.leaf', { n: 20 }, { key: 'leg-leaf', runId: childRunId });
        },
      },
    });
    const legacyClient = createRivetWorkflowRuntime({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-mixed-parent-child',
    });
    try {
      // Legacy parent -> sharded child.
      const legParent = await legacyClient.start('demo.parent-sharded-child', {});
      expect(parseWorkflowShardRunId(legParent.id)).toBeNull();
      const legOut = await legParent.result({ timeoutMs: 15_000 }) as { readonly n: number; readonly runId: string };
      expect(legOut.n).toBe(11);
      expect(parseWorkflowShardRunId(legOut.runId)?.shardIndex).toBe(3);

      // Sharded parent -> legacy child.
      const shParent = await worker.runtime.start('demo.parent-legacy-child', {});
      expect(parseWorkflowShardRunId(shParent.id)).not.toBeNull();
      const shOut = await shParent.result({ timeoutMs: 15_000 }) as { readonly n: number; readonly runId: string };
      expect(shOut.n).toBe(21);
      expect(parseWorkflowShardRunId(shOut.runId)).toBeNull();
    } finally {
      await legacyClient.close();
      await worker.stop();
    }
  }, 60_000);

  it('supports providerAdmission and registerSignalWaiter in sharded mode with legacy fallback', async () => {
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-adm-waiters',
      catchupSpreadMs: 0,
      workflowSharding: { shards: 8 },
      workflows: {
        'demo.adm': async () => ({ ok: true }),
      },
    });
    const legacyClient = createRivetWorkflowRuntime({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-adm-waiters',
    });
    try {
      // Sharded providerAdmission & signal waiter.
      const providerAdmissionSymbol = Symbol.for('@archimancy/workflow-provider-admission');
      const admMeta = {
        [providerAdmissionSymbol]: 'adm-sharded-1',
      } as Parameters<typeof worker.runtime.start>[2];
      const shardedRun = await worker.runtime.start('demo.adm', {}, admMeta);
      expect(parseWorkflowShardRunId(shardedRun.id)).not.toBeNull();
      expect(await worker.runtime.findRunByAdmissionId('demo.adm', 'adm-sharded-1')).toBe(shardedRun.id);

      await worker.runtime.registerSignalWaiter('sig-sharded-1', {
        contract: 'demo.adm',
        runId: shardedRun.id,
      });
      expect(await worker.runtime.lookupSignalWaiter('sig-sharded-1')).toEqual({
        contract: 'demo.adm',
        runId: shardedRun.id,
      });

      // Legacy fallback: records written with workflowSharding off remain readable from sharded runtime.
      const legAdmMeta = {
        [providerAdmissionSymbol]: 'adm-legacy-1',
      } as Parameters<typeof legacyClient.start>[2];
      const legacyRun = await legacyClient.start('demo.adm', {}, legAdmMeta);
      expect(parseWorkflowShardRunId(legacyRun.id)).toBeNull();
      expect(await worker.runtime.findRunByAdmissionId('demo.adm', 'adm-legacy-1')).toBe(legacyRun.id);

      await legacyClient.registerSignalWaiter('sig-legacy-1', {
        contract: 'demo.adm',
        runId: legacyRun.id,
      });
      expect(await worker.runtime.lookupSignalWaiter('sig-legacy-1')).toEqual({
        contract: 'demo.adm',
        runId: legacyRun.id,
      });
    } finally {
      await legacyClient.close();
      await worker.stop();
    }
  }, 60_000);

  it('retains execution shard summary for cross-shard providerAdmission aliases until retainUntilMs expires', async () => {
    let clockMs = Date.now() + 60 * 60 * 1_000;
    const pool = 'wf-cross-shard-adm-retain';
    const shards = 16;
    const contract = 'demo.adm-cross';
    const executionSeed = 'exec-seed-1';
    const executionShardIndex = workflowShardIndexForKey(executionSeed, shards);
    let admissionId = 'adm-cross-0';
    let admissionShardIndex = workflowShardIndexForKey(`${contract}\0__admission__:${admissionId}`, shards);
    for (let i = 1; admissionShardIndex === executionShardIndex && i < 100; i += 1) {
      admissionId = `adm-cross-${String(i)}`;
      admissionShardIndex = workflowShardIndexForKey(`${contract}\0__admission__:${admissionId}`, shards);
    }
    expect(admissionShardIndex).not.toBe(executionShardIndex);

    const shardActor = createApplicationWorkflowShardActor(
      {
        async execute(_c, ctx) {
          return ctx.step('work', async () => ({ ok: true, blob: 'x'.repeat(256) }));
        },
        async startChild(req) { return { runId: req.runId, admittedAt: new Date(clockMs).toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {
        completedRunRetentionMs: 200,
        idempotencyRetentionMs: 5_000,
        blobSpillThresholdBytes: 64,
        catchupSpreadMs: 0,
        nowMs: () => clockMs,
      },
    );
    const registry = setup({
      use: { applicationWorkflowShard: shardActor },
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      node: { poolName: pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      poolName: pool,
    });
    try {
      const executionShard = client.applicationWorkflowShard.getOrCreate(
        formatWorkflowShardActorKey(pool, executionShardIndex),
      );
      const admissionShard = client.applicationWorkflowShard.getOrCreate(
        formatWorkflowShardActorKey(pool, admissionShardIndex),
      );
      const runId = formatWorkflowShardRunId(executionShardIndex, executionSeed);
      const admissionKey = `${contract}\0__admission__:${admissionId}`;
      const retainUntilMs = clockMs + 5_000;

      // No idempotencyKey — retention floor comes purely from request.retainUntilMs.
      await executionShard.startRun({
        contract,
        runId,
        input: {},
        retainUntilMs,
      });
      await admissionShard.recordIdempotencyMapping({
        contract,
        key: admissionKey,
        runId,
        ttlMs: 5_000,
      });

      await waitFor(async () => {
        const obs = await executionShard.observe(runId);
        return obs?.phase === 'Succeeded' ? obs : undefined;
      }, 10_000, 20);

      // Advance past completedRunRetentionMs (200ms) while still inside retainUntilMs (5_000ms).
      clockMs += 500;
      await executionShard.tick();
      await admissionShard.tick();

      const aliasHit = await admissionShard.lookupIdempotencyMapping({ contract, key: admissionKey });
      expect(aliasHit?.runId).toBe(runId);
      const retainedObs = await executionShard.observe(runId);
      expect(retainedObs?.phase).toBe('Succeeded');
      expect(retainedObs?.result).toEqual({ ok: true, blob: 'x'.repeat(256) });
      const execMidStats = await executionShard.getShardStats();
      expect(execMidStats.steps).toBe(0);
      expect(execMidStats.stepBlobs).toBe(0);

      // Advance past retainUntilMs (5_000ms): both alias and execution summary purge cleanly.
      clockMs += 5_000;
      await executionShard.tick();
      await admissionShard.tick();
      expect(await admissionShard.lookupIdempotencyMapping({ contract, key: admissionKey })).toBeUndefined();
      expect(await executionShard.observe(runId)).toBeUndefined();
    } finally {
      await registry.shutdown();
    }
  }, 60_000);

  it('does not deduplicate same-contract children, detached children, or continueAsNew on inherited metadata.idempotencyKey (shards: 1)', async () => {
    let childExecutions = 0;
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-single-shard-idem',
      catchupSpreadMs: 0,
      workflowSharding: { shards: 1 },
      workflows: {
        'demo.child': async (ctx) => {
          const input = ctx.input as { readonly label: string };
          await ctx.step('record-child', async () => {
            childExecutions += 1;
            return { ok: true };
          });
          return { runId: ctx.runId, label: input.label };
        },
        'demo.parent': async (ctx) => {
          const input = ctx.input as {
            readonly stage: string;
            readonly childA?: { readonly runId: string; readonly label: string };
            readonly childB?: { readonly runId: string; readonly label: string };
            readonly detachedRunId?: string;
          };
          if (input.stage === 'continued') {
            return {
              continuedRunId: ctx.runId,
              childA: input.childA,
              childB: input.childB,
              detachedRunId: input.detachedRunId,
            };
          }
          const childA = await ctx.child<{ readonly label: string }, { readonly runId: string; readonly label: string }>(
            'demo.child',
            { label: 'alpha' },
            { key: 'c-alpha' },
          );
          const childB = await ctx.child<{ readonly label: string }, { readonly runId: string; readonly label: string }>(
            'demo.child',
            { label: 'beta' },
            { key: 'c-beta' },
          );
          const detached = await ctx.spawnDetachedChild(
            'demo.child',
            { label: 'detached' },
            { key: 'c-detached' },
          );
          return ctx.continueAsNew({
            stage: 'continued',
            childA,
            childB,
            detachedRunId: detached.runId,
          });
        },
      },
    });
    try {
      const parent = await worker.runtime.start(
        'demo.parent',
        { stage: 'initial' },
        { idempotencyKey: 'parent-idem-1' },
      );
      expect(parseWorkflowShardRunId(parent.id)?.shardIndex).toBe(0);
      const output = await parent.result({ timeoutMs: 20_000 }) as {
        readonly continuedRunId: string;
        readonly childA: { readonly runId: string; readonly label: string };
        readonly childB: { readonly runId: string; readonly label: string };
        readonly detachedRunId: string;
      };

      expect(output.childA.label).toBe('alpha');
      expect(output.childB.label).toBe('beta');
      expect(output.childA.runId).not.toBe(output.childB.runId);
      expect(output.detachedRunId).not.toBe(output.childA.runId);
      expect(output.detachedRunId).not.toBe(output.childB.runId);
      expect(output.continuedRunId).not.toBe(parent.id);
      expect(parseWorkflowShardRunId(output.continuedRunId)?.shardIndex).toBe(0);

      await waitFor(async () => {
        const obs = await worker.runtime.observeRun('demo.child', output.detachedRunId, new Date().toISOString());
        return obs.phase === 'Succeeded' ? obs : undefined;
      }, 15_000);
      expect(childExecutions).toBe(3);
    } finally {
      await worker.stop();
    }
  }, 60_000);

  it('probes legacy idempotency actors on sharded start without creating new legacy actors and ignores expired records', async () => {
    const listLegacyIdempotencyActors = async (): Promise<readonly string[]> => {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const url = new URL('/actors', engine.connection.endpoint);
        url.searchParams.set('name', 'applicationWorkflowIdempotency');
        url.searchParams.set('namespace', engine.connection.namespace);
        if (cursor) url.searchParams.set('cursor', cursor);
        const response = await fetch(url, {
          headers: { authorization: `Bearer ${engine.connection.token}` },
        });
        expect(response.ok).toBe(true);
        const payload = await response.json() as {
          readonly actors?: readonly { readonly actor_id?: string; readonly destroy_ts?: number | null }[];
          readonly pagination?: { readonly cursor?: string };
        };
        for (const actor of payload.actors ?? []) {
          if (actor.actor_id) {
            ids.push(actor.actor_id);
          }
        }
        cursor = payload.pagination?.cursor;
        if (!cursor) break;
      }
      return ids.sort();
    };

    let executions = 0;
    const pool = 'wf-mixed-idem';
    const legacyWorker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
      catchupSpreadMs: 0,
      replayWindowSeconds: 60,
      destroyExpiredIdempotencyActors: false,
      workflows: {
        'demo.mixed': async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, exec: executions };
        },
      },
    });
    let legacyRunId: string;
    let legacyOutput: unknown;
    let expiredLegacyRunId: string;
    let legacyActorIdsBeforeSharded: readonly string[];
    try {
      const legacyRun = await legacyWorker.runtime.start('demo.mixed', {}, { idempotencyKey: 'mixed-live-key' });
      legacyRunId = legacyRun.id;
      expect(parseWorkflowShardRunId(legacyRunId)).toBeNull();
      legacyOutput = await legacyRun.result({ timeoutMs: 10_000 });
      expect(executions).toBe(1);
    } finally {
      await legacyWorker.stop();
    }

    const shortLegacyWorker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
      catchupSpreadMs: 0,
      replayWindowSeconds: 1,
      destroyExpiredIdempotencyActors: false,
      workflows: {
        'demo.mixed': async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, exec: executions };
        },
      },
    });
    try {
      const expiredRun = await shortLegacyWorker.runtime.start('demo.mixed', {}, { idempotencyKey: 'mixed-expired-key' });
      expiredLegacyRunId = expiredRun.id;
      await expiredRun.result({ timeoutMs: 10_000 });
      expect(executions).toBe(2);
      legacyActorIdsBeforeSharded = await listLegacyIdempotencyActors();
    } finally {
      await shortLegacyWorker.stop();
    }

    // Let the 1s legacy replay window expire while the actor remains undestroyed.
    await new Promise((resolve) => setTimeout(resolve, 1_250));

    const shardedWorker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
      catchupSpreadMs: 0,
      replayWindowSeconds: 60,
      workflowSharding: { shards: 4 },
      workflows: {
        'demo.mixed': async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, exec: executions };
        },
      },
    });
    try {
      // Active legacy key must deduplicate to the legacy run without re-executing.
      const replayed = await shardedWorker.runtime.start('demo.mixed', {}, { idempotencyKey: 'mixed-live-key' });
      expect(replayed.id).toBe(legacyRunId);
      expect(await replayed.result({ timeoutMs: 10_000 })).toEqual(legacyOutput);
      expect(executions).toBe(2);

      // Brand-new keyed run on sharded runtime must not create a legacy idempotency actor.
      const shardedNew = await shardedWorker.runtime.start('demo.mixed', {}, { idempotencyKey: 'sharded-only-key' });
      expect(parseWorkflowShardRunId(shardedNew.id)).not.toBeNull();
      expect(await shardedNew.result({ timeoutMs: 10_000 })).toEqual({ runId: shardedNew.id, exec: 3 });

      // Expired-but-undestroyed legacy idempotency actor must not suppress a new sharded run.
      const afterExpiry = await shardedWorker.runtime.start('demo.mixed', {}, { idempotencyKey: 'mixed-expired-key' });
      expect(parseWorkflowShardRunId(afterExpiry.id)).not.toBeNull();
      expect(afterExpiry.id).not.toBe(expiredLegacyRunId);
      expect(await afterExpiry.result({ timeoutMs: 10_000 })).toEqual({ runId: afterExpiry.id, exec: 4 });

      const beforeSet = new Set(legacyActorIdsBeforeSharded);
      const afterIds = await listLegacyIdempotencyActors();
      const addedIds = afterIds.filter((id) => !beforeSet.has(id));
      expect(addedIds).toEqual([]);
    } finally {
      await shardedWorker.stop();
    }
  }, 60_000);
  it('resolves opt-in ARCHIMANCY_RIVET_WORKFLOW_SHARDS strictly and wires createRivetWorkflowRuntimeFromEnvironment', async () => {
    expect(resolveRivetWorkflowSharding(undefined, {})).toBeUndefined();
    expect(resolveRivetWorkflowSharding(undefined, { ARCHIMANCY_RIVET_WORKFLOW_SHARDS: '   ' })).toBeUndefined();
    expect(resolveRivetWorkflowSharding(undefined, { ARCHIMANCY_RIVET_WORKFLOW_SHARDS: '16' })).toEqual({ shards: 16 });
    expect(resolveRivetWorkflowSharding({ shards: 4 }, { ARCHIMANCY_RIVET_WORKFLOW_SHARDS: '16' })).toEqual({ shards: 4 });
    for (const invalid of ['0', '101', '-1', '1.5', 'abc', '16px']) {
      expect(() => resolveRivetWorkflowSharding(undefined, { ARCHIMANCY_RIVET_WORKFLOW_SHARDS: invalid }))
        .toThrow(/RIVET_WORKFLOW_SHARDS_INVALID/u);
    }

    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool: 'wf-env-sharding',
      catchupSpreadMs: 0,
      workflows: {
        'demo.env': async (ctx) => ({ runId: ctx.runId }),
      },
    });
    const baseEnv = {
      ARCHIMANCY_RIVET_ENDPOINT: engine.connection.endpoint,
      ARCHIMANCY_RIVET_TOKEN: engine.connection.token,
      ARCHIMANCY_RIVET_WORKFLOW_POOL: 'wf-env-sharding',
    };
    const defaultClient = createRivetWorkflowRuntimeFromEnvironment(
      { kind: 'rivet-workflows', pool: 'wf-env-sharding' },
      baseEnv,
    );
    const shardedClient = createRivetWorkflowRuntimeFromEnvironment(
      { kind: 'rivet-workflows', pool: 'wf-env-sharding' },
      { ...baseEnv, ARCHIMANCY_RIVET_WORKFLOW_SHARDS: '8' },
    );
    try {
      const legacyRun = await defaultClient.start('demo.env', {});
      expect(parseWorkflowShardRunId(legacyRun.id)).toBeNull();
      expect(await legacyRun.result({ timeoutMs: 10_000 })).toEqual({ runId: legacyRun.id });

      const shardedRun = await shardedClient.start('demo.env', {});
      const parsed = parseWorkflowShardRunId(shardedRun.id);
      expect(parsed).not.toBeNull();
      expect(parsed?.shardIndex).toBeGreaterThanOrEqual(0);
      expect(parsed?.shardIndex).toBeLessThan(8);
      expect(await shardedRun.result({ timeoutMs: 10_000 })).toEqual({ runId: shardedRun.id });
    } finally {
      await shardedClient.close();
      await defaultClient.close();
      await worker.stop();
    }
  }, 60_000);

  it('heals an orphaned legacy idempotency record on sharded start by re-driving legacy startRun idempotently', async () => {
    let executions = 0;
    const pool = 'wf-heal-legacy-idem';
    const contract = 'demo.heal-legacy';
    const idemKey = 'orphan-legacy-idem-1';
    const seededRunId = 'legacy-seeded-orphan-run-1';
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
      catchupSpreadMs: 0,
      replayWindowSeconds: 60,
      completedRunRetentionMs: 300,
      workflowSharding: { shards: 4 },
      workflows: {
        [contract]: async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, exec: executions };
        },
      },
    });
    const rawHandle = acquireRivetClient({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
    });
    try {
      // Simulate a crash after legacy resolveOrAdmit wrote the idempotency record
      // and BEFORE legacy applicationWorkflowRun.startRun was called.
      await rawHandle.client.applicationWorkflowIdempotency
        .getOrCreate(boundRivetActorKey([contract, idemKey]))
        .resolveOrAdmit({ candidateRunId: seededRunId, replayWindowSeconds: 60 });

      // Sharded start must heal the orphaned legacy run so it actually executes and completes.
      const first = await worker.runtime.start(contract, {}, { idempotencyKey: idemKey });
      expect(first.id).toBe(seededRunId);
      expect(await first.result({ timeoutMs: 10_000 })).toEqual({ runId: seededRunId, exec: 1 });

      // Even past the short completedRunRetentionMs (300ms), the healed run's
      // retainUntilMs must be floored to the legacy idempotency key's expiresAt
      // so compaction keeps the summary alive and never purges it early.
      await new Promise((resolve) => setTimeout(resolve, 600));
      await rawHandle.client.applicationWorkflowRun
        .get(boundRivetActorKey([contract, seededRunId]))
        .compactCompletedRun();
      const retained = await worker.runtime.observeRun(contract, seededRunId, new Date().toISOString());
      expect(retained.phase).toBe('Succeeded');
      expect(retained.result).toEqual({ runId: seededRunId, exec: 1 });

      // Replaying the same key returns the same completed legacy run with zero double execution.
      const second = await worker.runtime.start(contract, {}, { idempotencyKey: idemKey });
      expect(second.id).toBe(seededRunId);
      expect(await second.result({ timeoutMs: 10_000 })).toEqual({ runId: seededRunId, exec: 1 });
      expect(executions).toBe(1);
    } finally {
      await rawHandle.release();
      await worker.stop();
    }
  }, 60_000);

  it('repairs missing providerAdmission alias on retry when a sharded idempotency hit already exists', async () => {
    let executions = 0;
    const pool = 'wf-repair-shard-admission';
    const contract = 'demo.repair-admission';
    const idemKey = 'repair-idem-1';
    const admissionId = 'adm-repair-1';
    const providerAdmissionSymbol = Symbol.for('@archimancy/workflow-provider-admission');
    const worker = await startRivetWorkflowWorker({
      endpoint: engine.connection.endpoint,
      token: engine.connection.token,
      pool,
      catchupSpreadMs: 0,
      replayWindowSeconds: 60,
      workflowSharding: { shards: 4 },
      workflows: {
        [contract]: async (ctx) => {
          executions += 1;
          return { runId: ctx.runId, exec: executions };
        },
      },
    });
    try {
      // Simulate initial start completing startRun without recording providerAdmission.
      const first = await worker.runtime.start(contract, {}, { idempotencyKey: idemKey });
      expect(parseWorkflowShardRunId(first.id)).not.toBeNull();
      expect(await first.result({ timeoutMs: 10_000 })).toEqual({ runId: first.id, exec: 1 });
      expect(await worker.runtime.findRunByAdmissionId(contract, admissionId)).toBeUndefined();

      // Retry with the same idempotencyKey + providerAdmission must return the
      // existing sharded run (no double execution) AND repair the admission alias.
      const retryMetadata = {
        idempotencyKey: idemKey,
        [providerAdmissionSymbol]: admissionId,
      };
      const second = await worker.runtime.start(contract, {}, retryMetadata);
      expect(second.id).toBe(first.id);
      expect(await second.result({ timeoutMs: 10_000 })).toEqual({ runId: first.id, exec: 1 });
      expect(executions).toBe(1);
      expect(await worker.runtime.findRunByAdmissionId(contract, admissionId)).toBe(first.id);
    } finally {
      await worker.stop();
    }
  }, 60_000);
});
