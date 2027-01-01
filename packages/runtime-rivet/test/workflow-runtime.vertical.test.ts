import {
  ApplicationDurableError,
  ApplicationWorkflowObservationError,
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
} from '@archimancy/archimancy/workflow-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acquireRivetHost, resolveRivetInspectorConfig } from '../src/host.js';
import {
  compactRivetWorkflowAdmissionPage,
  createRivetWorkflowRuntime,
  nextCronTimestampMs,
  parseCronExpression,
  RivetWorkflowNonRetryableError,
  startRivetWorkflowWorker,
} from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet workflow engine runtime conformance', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('supports run, start, attach, idempotency deduplication, transient retries, and non-retryable durable errors', async () => {
    let addCalls = 0;
    let flakyAttempts = 0;
    let durableAttempts = 0;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-basic-worker',
      workflows: {
        'neutral.add': async (ctx) => {
          const a = Number(Reflect.get(ctx.input, 'a'));
          const b = Number(Reflect.get(ctx.input, 'b'));
          const sum = await ctx.step('compute', async () => {
            addCalls += 1;
            return a + b;
          });
          await ctx.reportProgress({ stage: 'done' });
          return { sum };
        },
        'neutral.flaky': async (ctx) => {
          const value = await ctx.step('transient', async () => {
            flakyAttempts += 1;
            if (flakyAttempts < 2) throw new Error('transient-failure');
            return 'recovered';
          }, { retries: 3, retryBackoffBaseMs: 25, retryBackoffMaxMs: 50 });
          return { value };
        },
        'neutral.durableError': async (ctx) => {
          await ctx.step('domain-rejection', async () => {
            durableAttempts += 1;
            throw new ApplicationDurableError('REJECTED', { reason: 'quota' }, 'Quota rejected');
          }, { retries: 3, retryBackoffBaseMs: 25, retryBackoffMaxMs: 50 });
          return { ok: true };
        },
      },
    });

    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const direct = await client.run<{ readonly a: number; readonly b: number }, { readonly sum: number }>(
        'neutral.add',
        { a: 4, b: 9 },
      );
      expect(direct).toEqual({ sum: 13 });
      expect(addCalls).toBe(1);

      const first = await client.start<{ readonly a: number; readonly b: number }, { readonly sum: number }>(
        'neutral.add',
        { a: 10, b: 20 },
        { idempotencyKey: 'dedup-add-1' },
      );
      const second = await client.start<{ readonly a: number; readonly b: number }, { readonly sum: number }>(
        'neutral.add',
        { a: 10, b: 20 },
        { idempotencyKey: 'dedup-add-1' },
      );
      expect(second.id).toBe(first.id);
      expect(await first.result({ timeoutMs: 15_000 })).toEqual({ sum: 30 });
      expect(addCalls).toBe(2);

      const attached = await client.attach<{ readonly sum: number }>(
        'neutral.add',
        first.id,
        new Date().toISOString(),
      );
      const observed = await attached.observe?.();
      expect(observed?.phase).toBe('Succeeded');
      expect(observed?.result).toEqual({ sum: 30 });
      expect(observed?.progress).toEqual({ stage: 'done' });
      expect(await attached.result({ timeoutMs: 5_000 })).toEqual({ sum: 30 });

      const flaky = await client.run<Record<string, never>, { readonly value: string }>(
        'neutral.flaky',
        {},
        undefined,
        { timeoutMs: 15_000 },
      );
      expect(flaky).toEqual({ value: 'recovered' });
      expect(flakyAttempts).toBe(2);

      await expect(
        client.run('neutral.durableError', {}, undefined, { timeoutMs: 15_000 }),
      ).rejects.toSatisfy((error: unknown) => (
        error instanceof ApplicationDurableError
        && error.durable.name === 'REJECTED'
        && Reflect.get(error.durable.payload, 'reason') === 'quota'
      ));
      // Durable errors must never retry.
      expect(durableAttempts).toBe(1);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('runs a step its declared retries after the first attempt, waits the declared backoff, and retries a timed-out attempt', async () => {
    const exhaustedAttemptTimes: number[] = [];
    let singleAttempts = 0;
    const timedOutAttempts: number[] = [];
    let timedOutAttemptAborted = false;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-retry-policy-worker',
      workflows: {
        'neutral.exhausts': async (ctx) => {
          await ctx.step('always-fails', async () => {
            exhaustedAttemptTimes.push(Date.now());
            throw new Error('persistent-failure');
          }, { retries: 2, retryBackoffBaseMs: 100, retryBackoffFactor: 4, retryBackoffMaxMs: 5_000 });
          return { ok: true };
        },
        'neutral.whole-run.v1': async (ctx) => ctx.step('execute', async () => {
          throw new Error('whole-run-failure');
        }, { retries: 1, retryBackoffBaseMs: 10, wholeRun: true }),
        'neutral.noRetries': async (ctx) => {
          await ctx.step('fails-once', async () => {
            singleAttempts += 1;
            throw new Error('single-failure');
          }, { retries: 0 });
          return { ok: true };
        },
        'neutral.timesOut': async (ctx) => ctx.step('slow-then-fast', async () => {
          timedOutAttempts.push(ctx.attempt);
          if (ctx.attempt === 1) {
            // The timed-out attempt sees its signal abort.
            const signal = ctx.signal;
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, 2_000);
              signal.addEventListener('abort', () => { clearTimeout(timer); timedOutAttemptAborted = true; resolve(undefined); }, { once: true });
            });
          }
          return { attempt: ctx.attempt };
        }, { retries: 1, timeoutMs: 200, retryBackoffBaseMs: 10 }),
      },
    });

    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      await expect(client.run('neutral.exhausts', {}, undefined, { timeoutMs: 15_000 }))
        .rejects.toThrow(/persistent-failure/u);
      // `retries: 2` is two retries after the first attempt.
      expect(exhaustedAttemptTimes).toHaveLength(3);
      const [first = 0, second = 0, third = 0] = exhaustedAttemptTimes;
      // The wait before retry n is base * factor ** n: 400 ms, then 1.6 s.
      expect(second - first).toBeGreaterThanOrEqual(400);
      expect(third - second).toBeGreaterThanOrEqual(1_600);

      // A failure names the step the author wrote, or the workflow they declared
      // for a step that is the run's whole body, never an internal step key.
      await expect(client.run('neutral.exhausts', {}, undefined, { timeoutMs: 15_000 }))
        .rejects.toThrow('Step "always-fails" failed after 3 attempts: Error: persistent-failure');
      await expect(client.run('neutral.whole-run.v1', {}, undefined, { timeoutMs: 15_000 }))
        .rejects.toThrow('Workflow "neutral.whole-run.v1" failed after 2 attempts: Error: whole-run-failure');

      await expect(client.run('neutral.noRetries', {}, undefined, { timeoutMs: 15_000 }))
        .rejects.toThrow(/single-failure/u);
      expect(singleAttempts).toBe(1);

      expect(await client.run('neutral.timesOut', {}, undefined, { timeoutMs: 15_000 })).toEqual({ attempt: 2 });
      expect(timedOutAttempts).toEqual([1, 2]);
      expect(timedOutAttemptAborted).toBe(true);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('retries a Rivet engine capacity refusal with backoff without spending the step retries the author declared', async () => {
    const attempts: number[] = [];
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-transient-capacity-worker',
      workflows: {
        'neutral.capacity': async (ctx) => ctx.step('write', async () => {
          attempts.push(ctx.attempt);
          if (attempts.length < 3) {
            throw new Error('overloaded: The storage host refused the command (command_capacity); retry after 100 ms.');
          }
          return { attempt: ctx.attempt };
        }, { retries: 0 }),
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const startedAt = Date.now();
      expect(await client.run('neutral.capacity', {}, undefined, { timeoutMs: 20_000 })).toEqual({ attempt: 3 });
      expect(attempts).toEqual([1, 2, 3]);
      // Two jittered waits of at least half a second and a second.
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_400);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('runs at most the worker task slots of step attempts at once, and a queued attempt does not spend its timeout waiting', async () => {
    let running = 0;
    let mostAtOnce = 0;
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-task-slots-worker',
      taskSlots: 2,
      workflows: {
        'neutral.slotted.v1': async (ctx) => ctx.step('execute', async () => {
          running += 1;
          mostAtOnce = Math.max(mostAtOnce, running);
          try {
            await new Promise((resolve) => setTimeout(resolve, 600));
          } finally {
            running -= 1;
          }
          return { attempt: ctx.attempt };
        }, { retries: 0, timeoutMs: 1_000, wholeRun: true }),
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      // Six runs of 600 ms on two slots take about 1.8 s: the last ones wait
      // longer than the 1 s step timeout before they start, and still pass.
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => (
        client.run('neutral.slotted.v1', { index }, undefined, { timeoutMs: 20_000 })
      )));
      expect(results).toEqual(Array.from({ length: 6 }, () => ({ attempt: 1 })));
      expect(mostAtOnce).toBe(2);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('runs a workflow the engine woke on this node before the worker attached its executor', async () => {
    const host = await acquireRivetHost(engine.connection, 'workflows', { hostId: 'wf-late-executor-host' });
    const client = createRivetWorkflowRuntime(engine.connection);
    let detach: (() => void) | undefined;
    try {
      const run = await client.start<Record<string, never>, { readonly ok: boolean }>('neutral.late', {});
      // The run's actor is placed on the only node of the pool, which has no executor yet.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      detach = host.handleWorkflows(async () => ({ ok: true }));
      expect(await run.result({ timeoutMs: 15_000 })).toEqual({ ok: true });
    } finally {
      await client.close();
      await host.release();
      detach?.();
    }
  }, 45_000);

  it('replays across worker crash-restart without duplicating completed steps and delivers signals', async () => {
    let step1Calls = 0;
    let step2Calls = 0;

    const handler = async (ctx: Parameters<Parameters<typeof startRivetWorkflowWorker>[0]['workflows'][string]>[0]) => {
      const prepared = await ctx.step('prepare', async () => {
        step1Calls += 1;
        return { token: `prepared-${step1Calls}` };
      });
      const approval = await ctx.waitFor<{ readonly approved: boolean }>('approved', { timeoutMs: 20_000 });
      const finalized = await ctx.step('finalize', async () => {
        step2Calls += 1;
        return { token: prepared.token, approved: approval?.approved === true, step2Calls };
      });
      return finalized;
    };

    const worker1 = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-replay-1',
      sleepTimeoutMs: 5_000,
      workflows: { 'neutral.replay': handler },
    });
    const client = createRivetWorkflowRuntime(engine.connection);

    let worker2: Awaited<ReturnType<typeof startRivetWorkflowWorker>> | undefined;
    try {
      const handle = await client.start<Record<string, never>, { readonly token: string; readonly approved: boolean; readonly step2Calls: number }>(
        'neutral.replay',
        {},
      );

      // Wait for step 1 to execute and commit durably in actor SQLite.
      const deadline = Date.now() + 15_000;
      while (step1Calls < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      expect(step1Calls).toBe(1);
      expect(step2Calls).toBe(0);

      // Simulate worker 1 shutdown/crash before signal arrives.
      await worker1.stop();

      // Start a brand-new worker process on the same engine and pool.
      worker2 = await startRivetWorkflowWorker({
        ...engine.connection,
        hostId: 'wf-replay-2',
        workflows: { 'neutral.replay': handler },
      });

      await client.signal('neutral.replay', handle.id, 'approved', { approved: true });

      const result = await handle.result({ timeoutMs: 20_000 });
      expect(result).toEqual({ token: 'prepared-1', approved: true, step2Calls: 1 });
      // Step 1 MUST NOT re-execute on replay after restart.
      expect(step1Calls).toBe(1);
      expect(step2Calls).toBe(1);
    } finally {
      await client.close();
      await worker1.stop().catch(() => undefined);
      await worker2?.stop().catch(() => undefined);
    }
  }, 45_000);

  it('supports child workflows and cascades cancellation from parent to active child', async () => {
    let capturedChildRunId: string | undefined;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-child-worker',
      workflows: {
        'neutral.childEcho': async (ctx) => {
          const label = String(Reflect.get(ctx.input, 'label'));
          return ctx.step('echo', async () => ({ echoed: label }));
        },
        'neutral.parentEcho': async (ctx) => {
          const out = await ctx.child<{ readonly label: string }, { readonly echoed: string }>(
            'neutral.childEcho',
            { label: 'hello' },
            { key: 'echo-1' },
          );
          return { parent: out.echoed };
        },
        'neutral.childWaiter': async (ctx) => {
          capturedChildRunId = ctx.runId;
          await ctx.waitFor('never-sent', { timeoutMs: 30_000 });
          return { done: true };
        },
        'neutral.parentCancel': async (ctx) => {
          await ctx.child('neutral.childWaiter', {}, { key: 'waiter-1', pollIntervalMs: 30 });
          return { done: true };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);

    try {
      const echoed = await client.run<Record<string, never>, { readonly parent: string }>(
        'neutral.parentEcho',
        {},
        undefined,
        { timeoutMs: 15_000 },
      );
      expect(echoed).toEqual({ parent: 'hello' });

      const cancellable = await client.start('neutral.parentCancel', {});
      const deadline = Date.now() + 15_000;
      while (!capturedChildRunId && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(capturedChildRunId).toBeDefined();

      await cancellable.cancel();

      await expect(cancellable.result({ timeoutMs: 10_000 })).rejects.toSatisfy((error: unknown) => (
        error instanceof ApplicationWorkflowObservationError && error.failure === 'cancelled'
      ));

      const childHandle = await client.attach('neutral.childWaiter', capturedChildRunId ?? '', new Date().toISOString());
      // Child cancellation drains asynchronously via keepAwake after parent.cancel() returns.
      let childObs = await childHandle.observe?.();
      const childCancelDeadline = Date.now() + 10_000;
      while (childObs?.phase !== 'Cancelled' && Date.now() < childCancelDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        childObs = await childHandle.observe?.();
      }
      expect(childObs?.phase).toBe('Cancelled');
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('supports one-shot schedule and atomic recurring reconcileSchedule with monotonic fencingRevision', async () => {
    let firedAt: number | undefined;
    let cancelledBodyRan = false;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-schedule-worker',
      workflows: {
        'neutral.scheduled': async (ctx) => {
          const tag = String(Reflect.get(ctx.input, 'tag'));
          if (tag === 'cancel-me') {
            cancelledBodyRan = true;
            return { tag };
          }
          firedAt = Date.now();
          return { tag, firedAt };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);

    try {
      // 1. One-shot schedule fires after `at` and succeeds.
      const targetAt = new Date(Date.now() + 400);
      const scheduled = await client.schedule('neutral.scheduled', { tag: 'due' }, targetAt);
      const attached = await client.attach<{ readonly tag: string; readonly firedAt: number }>(
        'neutral.scheduled',
        scheduled.id,
        new Date().toISOString(),
      );
      const result = await attached.result({ timeoutMs: 15_000 });
      expect(result.tag).toBe('due');
      expect(firedAt).toBeDefined();
      expect((firedAt ?? 0) + 50).toBeGreaterThanOrEqual(targetAt.getTime());

      // 2. One-shot schedule cancelled before `at` never executes its body.
      const futureAt = new Date(Date.now() + 30_000);
      const cancellable = await client.schedule('neutral.scheduled', { tag: 'cancel-me' }, futureAt);
      const cancellableHandle = await client.attach('neutral.scheduled', cancellable.id, new Date().toISOString());
      await cancellableHandle.cancel();
      const cancelledObs = await cancellableHandle.observe?.();
      expect(cancelledObs?.phase).toBe('Cancelled');
      expect(cancelledBodyRan).toBe(false);

      // 3. Atomic monotonic fencingRevision in reconcileSchedule.
      const created = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '*/5 * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: true,
        input: { tag: 'recurring' },
      });
      expect(created.state).toBe('created');
      expect(created.fencingRevision).toBe(2);

      const unchanged = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '*/5 * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: true,
        input: { tag: 'recurring' },
      });
      expect(unchanged.state).toBe('unchanged');

      // Out-of-order stale reconcile with lower fencingRevision must be ignored.
      const stale = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '0 * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { tag: 'stale' },
      });
      expect(stale.state).toBe('stale');
      expect(stale.revision).toBe('rev-2');
      expect(stale.fencingRevision).toBe(2);

      // Disable with higher fencingRevision creates tombstone.
      const removed = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '*/5 * * * *',
        revision: 'rev-3',
        fencingRevision: 3,
        enabled: false,
        input: { tag: 'recurring' },
      });
      expect(removed.state).toBe('removed');
      expect(removed.fencingRevision).toBe(3);

      // Stale enable attempt cannot resurrect a tombstoned schedule.
      const staleResurrect = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '*/5 * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: true,
        input: { tag: 'resurrect' },
      });
      expect(staleResurrect.state).toBe('stale');
      expect(staleResurrect.fencingRevision).toBe(3);

      // Newer fencingRevision re-enables cleanly.
      const reenabled = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '15 * * * *',
        revision: 'rev-4',
        fencingRevision: 4,
        enabled: true,
        input: { tag: 'recurring-v4' },
      });
      expect(reenabled.state).toBe('created');
      expect(reenabled.fencingRevision).toBe(4);

      // Re-reconciling the same revision with newly attached trustedContext must update stored metadata.
      const scopedMetadata = {
        idempotencyKey: 'evt-1',
        trustedContext: { values: { principalScope: 'scope-alpha' }, digest: 'a'.repeat(64) },
      } as const;
      const upgraded = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '15 * * * *',
        revision: 'rev-4',
        fencingRevision: 4,
        enabled: true,
        input: { tag: 'recurring-v4' },
      }, scopedMetadata);
      expect(upgraded.state).toBe('created');

      // Identical authority metadata with a fresh idempotencyKey stays unchanged.
      const unchangedWithSameScope = await client.reconcileSchedule('neutral.scheduled', {
        id: 'nightly-sync',
        expression: '15 * * * *',
        revision: 'rev-4',
        fencingRevision: 4,
        enabled: true,
        input: { tag: 'recurring-v4' },
      }, { ...scopedMetadata, idempotencyKey: 'evt-2' });
      expect(unchangedWithSameScope.state).toBe('unchanged');
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('enforces safe loopback-only and token-gated Rivet Inspector exposure and parses cron ticks deterministically', () => {
    expect(resolveRivetInspectorConfig({ endpoint: 'http://127.0.0.1:6420' }, undefined, {})).toEqual({
      enabled: false,
      mode: 'disabled',
      endpoint: 'http://127.0.0.1:6420',
      loopbackOnly: false,
    });

    expect(
      resolveRivetInspectorConfig({ endpoint: 'http://127.0.0.1:6420' }, undefined, { ARCHIMANCY_RIVET_INSPECTOR: 'local' }),
    ).toEqual({
      enabled: true,
      mode: 'local',
      endpoint: 'http://127.0.0.1:6420',
      loopbackOnly: true,
    });

    expect(() => resolveRivetInspectorConfig(
      { endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
      { mode: 'local' },
    )).toThrow('RIVET_INSPECTOR_LOOPBACK_REQUIRED');

    expect(() => resolveRivetInspectorConfig(
      { endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
      { mode: 'token' },
    )).toThrow('RIVET_INSPECTOR_TOKEN_REQUIRED');

    const tokenInspector = resolveRivetInspectorConfig(
      { endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420', token: 'secret-never-echoed' },
      { mode: 'token' },
    );
    expect(tokenInspector).toEqual({
      enabled: true,
      mode: 'token',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      loopbackOnly: false,
    });
    expect(JSON.stringify(tokenInspector)).not.toContain('secret-never-echoed');

    // Deterministic cron parser checks.
    expect(parseCronExpression('*/15 * * * *').minute.values).toEqual(new Set([0, 15, 30, 45]));
    const base = Date.UTC(2026, 11, 1, 10, 7, 30);
    expect(nextCronTimestampMs('*/15 * * * *', base)).toBe(Date.UTC(2026, 11, 1, 10, 15, 0));
    expect(() => parseCronExpression('not-a-cron')).toThrow();
  });

  it('preserves delivery proof and admission lookup, skips retries on non-retryable errors, supports detached continuation, signal waiters, and lease compaction', async () => {
    let nonRetryableAttempts = 0;
    let capturedDeliveryProof: string | undefined;
    let capturedAdmissionId: string | undefined;
    let detachedContinuationPayload: object | undefined;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-parity-worker',
      workflows: {
        'neutral.metadataCheck': async (ctx) => {
          capturedDeliveryProof = ctx.metadata.deliveryProof;
          capturedAdmissionId = ctx.metadata.providerAdmission;
          return ctx.step('echo-meta', async () => ({
            attempt: ctx.attempt,
            hasProof: Boolean(ctx.metadata.deliveryProof),
            hasAdmission: Boolean(ctx.metadata.providerAdmission),
          }));
        },
        'neutral.nonRetryable': async (ctx) => {
          await ctx.step('contract-refusal', async () => {
            nonRetryableAttempts += 1;
            throw new RivetWorkflowNonRetryableError('archimancy-workflow-schema-invalid: input rejected');
          }, { retries: 4, retryBackoffBaseMs: 25, retryBackoffMaxMs: 50 });
          return { ok: true };
        },
        'neutral.detachedOrigin': async (ctx) => {
          const step = Number(Reflect.get(ctx.input, 'step') ?? 0);
          if (step === 0) {
            await ctx.spawnDetachedChild('neutral.detachedOrigin', { step: 1 }, { key: 'next-1' });
            return { originDone: true };
          }
          detachedContinuationPayload = ctx.input;
          return { continuedDone: true };
        },
      },
    });

    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const admissionId = 'sha256:neutral-admission-lookup-1';
      const handle = await client.start<
        { readonly value: number },
        { readonly attempt: number; readonly hasProof: boolean; readonly hasAdmission: boolean }
      >('neutral.metadataCheck', { value: 7 }, {
        idempotencyKey: 'meta-check-1',
        [applicationWorkflowDeliveryProofMetadata]: 'hmac-digest-abc123',
        [applicationWorkflowProviderAdmissionMetadata]: admissionId,
      });

      const result = await handle.result({ timeoutMs: 15_000 });
      expect(result).toEqual({ attempt: 1, hasProof: true, hasAdmission: true });
      expect(capturedDeliveryProof).toBe('hmac-digest-abc123');
      expect(capturedAdmissionId).toBe(admissionId);

      // O(1) lookup by gateway admission ID
      const foundRunId = await client.findRunByAdmissionId('neutral.metadataCheck', admissionId);
      expect(foundRunId).toBe(handle.id);
      expect(await client.findRunByAdmissionId('neutral.metadataCheck', 'sha256:missing')).toBeUndefined();

      // observeRun matches handle observation
      const observed = await client.observeRun('neutral.metadataCheck', handle.id, new Date().toISOString());
      expect(observed.phase).toBe('Succeeded');
      expect(observed.result).toEqual({ attempt: 1, hasProof: true, hasAdmission: true });

      // Non-retryable contract failure executes exactly once
      await expect(
        client.run('neutral.nonRetryable', {}, undefined, { timeoutMs: 15_000 }),
      ).rejects.toThrow(/archimancy-workflow-schema-invalid/u);
      expect(nonRetryableAttempts).toBe(1);

      // Detached child spawn (used by continue-as-new) runs without blocking origin output
      const originOut = await client.run<{ readonly step: number }, { readonly originDone: boolean }>(
        'neutral.detachedOrigin',
        { step: 0 },
        undefined,
        { timeoutMs: 15_000 },
      );
      expect(originOut).toEqual({ originDone: true });
      const deadline = Date.now() + 10_000;
      while (!detachedContinuationPayload && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(detachedContinuationPayload).toEqual({ step: 1 });

      // Signal waiter registry round-trip
      await client.registerSignalWaiter('sig-neutral-1', { contract: 'neutral.metadataCheck', runId: handle.id });
      expect(await client.lookupSignalWaiter('sig-neutral-1')).toEqual({ contract: 'neutral.metadataCheck', runId: handle.id });
      expect(await client.lookupSignalWaiter('sig-missing')).toBeUndefined();

      // UID-fenced Lease compaction removes expired terminal records and skips active/fresh ones
      const deletedLeases: string[] = [];
      const compaction = await compactRivetWorkflowAdmissionPage({
        nowMs: Date.UTC(2026, 11, 20, 0, 0, 0),
        replayWindowSeconds: 3_600,
        cleanupBatchSize: 10,
        listPage: async () => ({
          items: [
            {
              metadata: {
                name: 'lease-old-terminal',
                uid: 'uid-1',
                resourceVersion: 'rv-1',
                annotations: {
                  'archimancy.com/admission-state': 'admitted',
                  'archimancy.com/workflow-contract': 'neutral.metadataCheck',
                  'archimancy.com/provider-run-id': handle.id,
                  'archimancy.com/admitted-at': '2026-12-01T00:00:00.000Z',
                },
              },
            },
            {
              metadata: {
                name: 'lease-fresh',
                uid: 'uid-2',
                resourceVersion: 'rv-2',
                annotations: {
                  'archimancy.com/admission-state': 'admitted',
                  'archimancy.com/workflow-contract': 'neutral.metadataCheck',
                  'archimancy.com/provider-run-id': handle.id,
                  'archimancy.com/admitted-at': '2026-12-19T23:55:00.000Z',
                },
              },
            },
          ],
        }),
        runState: async (providerRunId, contract) => {
          const obs = await client.observeRun(contract, providerRunId, new Date(0).toISOString());
          return ['Succeeded', 'Cancelled', 'Failed', 'TimedOut'].includes(obs.phase) ? 'terminal' : 'active';
        },
        deleteLease: async ({ name }) => {
          deletedLeases.push(name);
          return 'deleted';
        },
      });
      expect(compaction).toEqual({ inspected: 2, deleted: 1 });
      expect(deletedLeases).toEqual(['lease-old-terminal']);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);
});
