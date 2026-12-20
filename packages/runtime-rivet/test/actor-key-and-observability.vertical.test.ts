import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
} from '@archimancy/archimancy/workflow-runtime';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { boundRivetActorKey, compactRivetRunId } from '../src/actor-key.js';
import { createRivetApplicationActorRuntime } from '../src/actor-runtime.js';
import {
  createRivetWorkflowRuntime,
  defaultRivetWorkflowStepTimeoutMs,
  parseRivetWorkflowTimeoutMs,
  RivetWorkflowNonRetryableError,
  startRivetWorkflowWorker,
} from '../src/workflow-runtime.js';
import { applicationWorkflowRunActor } from '../src/workflow-run-actor.js';
import { applicationWorkflowScheduleActor } from '../src/workflow-schedule-actor.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet bounded actor keys and workflow attempt failure observability', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('preserves short keys identically and deterministically bounds oversized keys well below 1024 bytes', () => {
    expect(boundRivetActorKey(['neutral.work.v1', 'run-123'])).toEqual(['neutral.work.v1', 'run-123']);

    const sharedPrefix = 'x:'.repeat(950);
    const keyA = boundRivetActorKey(['neutral.work.v1', `${sharedPrefix}A`]);
    const keyB = boundRivetActorKey(['neutral.work.v1', `${sharedPrefix}B`]);
    expect(keyA).toEqual(boundRivetActorKey(['neutral.work.v1', `${sharedPrefix}A`]));
    expect(keyA).not.toEqual(keyB);
    expect(keyA[0]).toBe('neutral.work.v1');
    expect(Buffer.byteLength(keyA.join(':'), 'utf8')).toBeLessThan(512);

    // Multi-byte UTF-8 characters never produce invalid surrogate splits.
    const emojiSegment = '🚀'.repeat(400);
    const emojiKey = boundRivetActorKey(['neutral.work.v1', emojiSegment]);
    expect(Buffer.byteLength(emojiKey.join(':'), 'utf8')).toBeLessThan(512);
    expect(emojiKey[1]).not.toMatch(/[\uD800-\uDFFF]/u);

    // High-segment-count tuples collapse deterministically below 100 bytes.
    const manySegments = Array.from({ length: 30 }, (_, i) => `segment-${i}-${'a'.repeat(50)}`);
    const collapsed = boundRivetActorKey(manySegments);
    expect(collapsed[0]).toBe('~k');
    expect(Buffer.byteLength(collapsed.join(':'), 'utf8')).toBeLessThan(100);

    // Compact runId generation keeps every scheduled/child/detached/continuation runId <= 64 chars.
    const longScheduleId = `neutral-source-schedule-${'s'.repeat(80)}`;
    const schedRunA = compactRivetRunId('sched', `neutral.parent.v1:${longScheduleId}:1796826240000`);
    const schedRunB = compactRivetRunId('sched', `neutral.parent.v1:${longScheduleId}:1796826240000`);
    expect(schedRunA).toBe(schedRunB);
    expect(schedRunA).toMatch(/^sched_[a-f0-9]{32}$/u);
    expect(schedRunA.length).toBeLessThanOrEqual(64);
    expect(compactRivetRunId('child', `${schedRunA}:child:neutral.child.v1#1`).length).toBeLessThanOrEqual(64);
    expect(compactRivetRunId('detach', `${schedRunA}:detached:neutral.child.v1#1`).length).toBeLessThanOrEqual(64);
    expect(compactRivetRunId('cont', `${schedRunA}:cont:1796826240000`).length).toBeLessThanOrEqual(64);
    expect(compactRivetRunId('child', 'short-explicit-run-id', true)).toBe('short-explicit-run-id');
    expect(compactRivetRunId('child', 'x'.repeat(120), true).length).toBeLessThanOrEqual(64);

    // Step timeout parsing preserves declared executionTimeoutSeconds without truncating to 30s.
    expect(defaultRivetWorkflowStepTimeoutMs).toBe(300_000);
    expect(parseRivetWorkflowTimeoutMs('300s')).toBe(300_000);
    expect(parseRivetWorkflowTimeoutMs('900s')).toBe(900_000);
    expect(parseRivetWorkflowTimeoutMs('5m')).toBe(300_000);
    expect(parseRivetWorkflowTimeoutMs('8760h')).toBe(8_760 * 3_600_000);
    expect(parseRivetWorkflowTimeoutMs('250ms')).toBe(250);
    expect(parseRivetWorkflowTimeoutMs(600_000)).toBe(600_000);
    expect(parseRivetWorkflowTimeoutMs(0)).toBe(0);
    expect(parseRivetWorkflowTimeoutMs(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(parseRivetWorkflowTimeoutMs('invalid')).toBeUndefined();
    expect(parseRivetWorkflowTimeoutMs(-1)).toBeUndefined();

    // Every RivetKit ctx.step / loopCtx.step call in runtime-rivet/src must pass an explicit timeout config
    // (never the shorthand `(name, fn)` form that falls back to RivetKit's 30s default).
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
    const stepCallSites: Array<{ readonly file: string; readonly snippet: string }> = [];
    for (const file of readdirSync(srcDir)) {
      if (!file.endsWith('.ts')) continue;
      const content = readFileSync(join(srcDir, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/^\s*\/\/.*$/gmu, '');
      for (const match of content.matchAll(/\b(?:ctx|loopCtx|branchCtx)\.step(?:<[^>]+>)?\(([\s\S]{0,220})/gu)) {
        stepCallSites.push({ file, snippet: match[1] ?? '' });
      }
    }
    expect(stepCallSites.length).toBeGreaterThanOrEqual(12);
    for (const site of stepCallSites) {
      expect(site.snippet.trimStart().startsWith('{'), `${site.file}: shorthand .step(name, fn) omits timeout`).toBe(true);
      expect(site.snippet, `${site.file}: .step({...}) must pass explicit timeout`).toMatch(/\btimeout\s*:/u);
    }
  });

  it('threads custom step timeoutMs to RivetKit and isolates distinct child contracts sharing the same key', async () => {
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows',
      hostId: 'timeout-and-child-isolation-worker',
      workflows: {
        'neutral.step-timeout.v1': async (ctx) => {
          const sleepMs = Number(Reflect.get(ctx.input, 'sleepMs'));
          const timeoutMs = Number(Reflect.get(ctx.input, 'timeoutMs'));
          return ctx.step(
            'execute',
            async () => {
              await new Promise((resolve) => setTimeout(resolve, sleepMs));
              return { completed: true, timeoutMs };
            },
            { retries: 0, timeoutMs },
          );
        },
        'neutral.record.v1': async (ctx) => {
          return ctx.step('execute', () => ({
            artifactBytes: 128,
            digest: 'sha256:abc',
            runId: ctx.runId,
          }));
        },
        'neutral.normalize.v1': async (ctx) => {
          return ctx.step('execute', () => ({
            mappingConfigHash: 'hash-v1',
            normalized: true,
            runId: ctx.runId,
          }));
        },
        'neutral.shared-key-parent.v1': async (ctx) => {
          const sharedKey = String(Reflect.get(ctx.input, 'sharedKey'));
          const recorded = await ctx.child<
            { readonly step: string },
            { readonly artifactBytes: number; readonly digest: string; readonly runId: string }
          >('neutral.record.v1', { step: 'record' }, { key: sharedKey });
          const normalized = await ctx.child<
            { readonly step: string },
            { readonly mappingConfigHash: string; readonly normalized: boolean; readonly runId: string }
          >('neutral.normalize.v1', { step: 'normalize' }, { key: sharedKey });
          return { recorded, normalized };
        },
      },
    });
    const client = createRivetWorkflowRuntime({ ...engine.connection, pool: 'workflows' });

    try {
      // 1. Explicit short timeoutMs (150ms) triggers RivetKit's step timeout at 150ms (proving timeoutMs is threaded).
      const timedOutHandle = await client.start('neutral.step-timeout.v1', { sleepMs: 450, timeoutMs: 150 });
      await expect(timedOutHandle.result({ timeoutMs: 15_000 })).rejects.toThrow('timed out after 150ms');

      // 2. Explicit long timeoutMs (600_000ms = 600s) succeeds cleanly without 30s truncation.
      const okResult = await client.run<{ readonly sleepMs: number; readonly timeoutMs: number }, { readonly completed: boolean; readonly timeoutMs: number }>(
        'neutral.step-timeout.v1',
        { sleepMs: 80, timeoutMs: 600_000 },
        undefined,
        { timeoutMs: 15_000 },
      );
      expect(okResult).toEqual({ completed: true, timeoutMs: 600_000 });

      // 3. Two distinct child workflows sharing the exact same key never collide on RivetKit step cache or runId.
      const parentResult = await client.run<
        { readonly sharedKey: string },
        {
          readonly recorded: { readonly artifactBytes: number; readonly digest: string; readonly runId: string };
          readonly normalized: { readonly mappingConfigHash: string; readonly normalized: boolean; readonly runId: string };
        }
      >('neutral.shared-key-parent.v1', { sharedKey: 'shared-idem-key-1' }, undefined, { timeoutMs: 15_000 });

      expect(parentResult.recorded.artifactBytes).toBe(128);
      expect(parentResult.recorded.digest).toBe('sha256:abc');
      expect(parentResult.normalized.mappingConfigHash).toBe('hash-v1');
      expect(parentResult.normalized.normalized).toBe(true);
      expect(parentResult.recorded.runId).not.toBe(parentResult.normalized.runId);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 45_000);

  it('handles 2000-byte providerAdmission, idempotencyKey, scheduleId, nested child keys, actor keys, and logs attempt failures on LocalRivetEngine', async () => {
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows',
      hostId: 'oversized-key-worker',
      workflows: {
        'neutral.parent.v1': async (ctx) => {
          expect(ctx.runId.length).toBeLessThanOrEqual(64);
          const longChildKey = `child-${'k'.repeat(1_500)}`;
          const child = await ctx.child<{ readonly tag: string }, { readonly grandchildTag: string; readonly grandchildRunId: string }>(
            'neutral.child.v1',
            { tag: String(Reflect.get(ctx.input, 'tag')) },
            { key: longChildKey },
          );
          const detached = await ctx.spawnDetachedChild('neutral.grandchild.v1', { tag: 'detached' }, { key: `detach-${'d'.repeat(1_500)}` });
          expect(detached.runId.length).toBeLessThanOrEqual(64);
          return { ok: true, grandchildTag: child.grandchildTag, grandchildRunId: child.grandchildRunId };
        },
        'neutral.child.v1': async (ctx) => {
          expect(ctx.runId.length).toBeLessThanOrEqual(64);
          const longGrandchildKey = `grandchild-${'g'.repeat(1_500)}`;
          const grandchild = await ctx.child<{ readonly tag: string }, { readonly value: string; readonly runId: string }>(
            'neutral.grandchild.v1',
            { tag: String(Reflect.get(ctx.input, 'tag')) },
            { key: longGrandchildKey },
          );
          return { grandchildTag: grandchild.value, grandchildRunId: grandchild.runId };
        },
        'neutral.grandchild.v1': async (ctx) => {
          expect(ctx.runId.length).toBeLessThanOrEqual(64);
          // Model.edit idempotency keys cap at 256 chars; a compact runId leaves >190 chars of headroom.
          expect(`${ctx.runId}:model-edit:commit`.length).toBeLessThanOrEqual(256);
          return ctx.step('finish', () => ({ value: `done:${String(Reflect.get(ctx.input, 'tag'))}`, runId: ctx.runId }));
        },
        'neutral.signal-wait.v1': async (ctx) => {
          const payload = await ctx.waitFor<{ readonly answer: string }>('resume', { timeoutMs: 10_000 });
          return { answer: payload?.answer ?? 'missing' };
        },
        'neutral.fail.v1': async (ctx) => {
          return ctx.step('boom', () => {
            const error = new RivetWorkflowNonRetryableError('synthetic deterministic failure');
            throw error;
          });
        },
      },
    });

    const client = createRivetWorkflowRuntime({
      ...engine.connection,
      pool: 'workflows',
    });

    const actorRuntime = await createRivetApplicationActorRuntime({
      ...engine.connection,
      pool: 'actors-oversized',
      hostId: 'oversized-actor-host',
      deliverAlarm: async () => undefined,
    });

    const loggedErrors: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      loggedErrors.push(args.map((arg) => String(arg)).join(' '));
    });

    try {
      // 1. 2,000-byte providerAdmission + 2,000-byte idempotencyKey + 3-level nested 1,500-byte child keys.
      const longAdmission = `adm:${'a'.repeat(2_000)}`;
      const longIdempotency = `idem:${'i'.repeat(2_000)}`;
      const handle = await client.start<
        { readonly tag: string },
        { readonly ok: boolean; readonly grandchildTag: string; readonly grandchildRunId: string }
      >(
        'neutral.parent.v1',
        { tag: 'deep-chain' },
        {
          idempotencyKey: longIdempotency,
          [applicationWorkflowProviderAdmissionMetadata]: longAdmission,
        },
      );
      const result = await handle.result({ timeoutMs: 20_000 });
      expect(result.ok).toBe(true);
      expect(result.grandchildTag).toBe('done:deep-chain');
      expect(result.grandchildRunId.length).toBeLessThanOrEqual(64);

      const foundRunId = await client.findRunByAdmissionId('neutral.parent.v1', longAdmission);
      expect(foundRunId).toBe(handle.id);

      const observed = await client.observeRun('neutral.parent.v1', handle.id, new Date().toISOString());
      expect(observed.phase).toBe('Succeeded');

      // 2. 2,000-byte scheduleId through reconcileSchedule (create, unchanged, remove).
      const longScheduleId = `sched:${'s'.repeat(2_000)}`;
      const created = await client.reconcileSchedule('neutral.grandchild.v1', {
        id: longScheduleId,
        expression: '*/5 * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { tag: 'scheduled' },
      });
      expect(created.state).toBe('created');
      const unchanged = await client.reconcileSchedule('neutral.grandchild.v1', {
        id: longScheduleId,
        expression: '*/5 * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { tag: 'scheduled', extra: 'order-check' },
      });
      expect(unchanged.state).toBe('created');
      const jsonbReorderedUnchanged = await client.reconcileSchedule('neutral.grandchild.v1', {
        id: longScheduleId,
        expression: '*/5 * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { extra: 'order-check', tag: 'scheduled' },
      });
      expect(jsonbReorderedUnchanged.state).toBe('unchanged');
      const removed = await client.reconcileSchedule('neutral.grandchild.v1', {
        id: longScheduleId,
        expression: '*/5 * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: false,
        input: { tag: 'scheduled' },
      });
      expect(removed.state).toBe('removed');

      // 3. 2,000-byte signal waiter + signal delivery + cancelRun.
      const longSignalId = `sig:${'w'.repeat(2_000)}`;
      const waiterHandle = await client.start<{ readonly ok: boolean }, { readonly answer: string }>(
        'neutral.signal-wait.v1',
        { ok: true },
        { idempotencyKey: `wait:${'q'.repeat(2_000)}` },
      );
      await client.registerSignalWaiter(longSignalId, {
        contract: 'neutral.signal-wait.v1',
        runId: waiterHandle.id,
      });
      expect(await client.lookupSignalWaiter(longSignalId)).toEqual({
        contract: 'neutral.signal-wait.v1',
        runId: waiterHandle.id,
      });
      await client.signal('neutral.signal-wait.v1', waiterHandle.id, 'resume', { answer: 'resumed' });
      expect(await waiterHandle.result({ timeoutMs: 15_000 })).toEqual({ answer: 'resumed' });

      // 4. 2,000-byte actor key through Rivet actor scheduleAlarm + cancelAlarm.
      const longActorKey = `actor:${'m'.repeat(2_000)}`;
      const scheduledAlarm = await actorRuntime.scheduleAlarm({
        definition: {
          id: 'neutral.counter',
          state: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', moduleSpecifier: 'test:state' }, schema: { type: 'object' } },
          stateVersion: 1,
          migrations: {},
          protocol: {},
          handlers: new Map(),
        },
        key: longActorKey,
        member: 'tick',
        input: {},
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(scheduledAlarm.state).toBe('scheduled');
      const cancelledAlarm = await actorRuntime.cancelAlarm('neutral.counter', 'tick', longActorKey);
      expect(cancelledAlarm.state).toBe('cancelled');

      // 5. Failing workflow logs structured `archimancy-rivet-workflow-attempt-failed` without secrets/inputs.
      const failingHandle = await client.start('neutral.fail.v1', { secretInput: 'must-not-be-logged' });
      await expect(failingHandle.result({ timeoutMs: 15_000 })).rejects.toThrow('synthetic deterministic failure');

      const failureLogs = loggedErrors
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>; // typecast: parsed structured JSON log line.
          } catch {
            return undefined;
          }
        })
        .filter((entry): entry is Record<string, unknown> => entry?.event === 'archimancy-rivet-workflow-attempt-failed');

      expect(failureLogs.length).toBeGreaterThanOrEqual(1);
      expect(failureLogs[0]?.contract).toBe('neutral.fail.v1');
      expect(failureLogs[0]?.runId).toBe(failingHandle.id);
      expect(failureLogs[0]?.errorMessage).toContain('synthetic deterministic failure');
      expect(JSON.stringify(failureLogs)).not.toContain('must-not-be-logged');
    } finally {
      errorSpy.mockRestore();
      await actorRuntime.close();
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('refreshes schedule deliveryProof on sameSpec reconcile, re-arms lost/past alarms, and survives a failing tick', async () => {
    // 1. Deterministic actor-level proof: dead/past alarm recovery on sameSpec reconcile + tick failure survival.
    const dispatched: Array<{ readonly runId: string; readonly proof?: string; readonly idem?: string }> = [];
    let failNextDispatch = true;
    const actorDef = applicationWorkflowScheduleActor(async (request) => {
      dispatched.push({
        runId: request.runId,
        ...(request.metadata?.deliveryProof ? { proof: request.metadata.deliveryProof } : {}),
        ...(request.metadata?.idempotencyKey ? { idem: request.metadata.idempotencyKey } : {}),
      });
      if (failNextDispatch) {
        failNextDispatch = false;
        throw new Error('synthetic-dispatch-failure');
      }
    });
    // typecast: RivetKit ActorDefinition exposes config actions/lifecycle hooks for direct deterministic verification.
    const config = (actorDef as unknown as {
      config: {
        onWake: (c: unknown) => Promise<void>;
        actions: {
          reconcile: (c: unknown, req: unknown) => Promise<{ readonly state: string }>;
          fire: (c: unknown) => Promise<void>;
          snapshot: (c: unknown) => Promise<{ readonly nextFireAt?: number; readonly lastFiredAt?: number } | undefined>;
        };
      };
    }).config;

    let row: Record<string, unknown> | undefined;
    let armedAlarms: Array<{ readonly action: string; readonly runAt: number }> = [];
    interface FakeScheduleDb {
      execute(sql: string, ...params: unknown[]): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (database: FakeScheduleDb) => Promise<T>): Promise<T>;
    }
    const fakeDb: FakeScheduleDb = {
      async execute(sql: string, ...params: unknown[]) {
        const normalized = sql.replace(/\s+/gu, ' ').trim();
        if (normalized.startsWith('SELECT')) {
          return row ? [row] : [];
        }
        if (normalized.startsWith('INSERT INTO archimancy_wf_schedule')) {
          if (normalized.includes(', 0, ?, ?, ?, ?, NULL,')) {
            row = {
              contract: params[0],
              schedule_id: params[1],
              expression: params[2],
              revision: params[3],
              fencing_revision: params[4],
              enabled: 0,
              input_json: params[5],
              metadata_json: params[6],
              overlap_policy: params[7],
              max_run_age_ms: params[8],
              last_run_id: row?.last_run_id ?? null,
              next_fire_at: null,
              last_fired_at: row?.last_fired_at ?? null,
              updated_at: params[9],
            };
          } else {
            row = {
              contract: params[0],
              schedule_id: params[1],
              expression: params[2],
              revision: params[3],
              fencing_revision: params[4],
              enabled: 1,
              input_json: params[5],
              metadata_json: params[6],
              overlap_policy: params[7],
              max_run_age_ms: params[8],
              last_run_id: row?.last_run_id ?? null,
              next_fire_at: params[9],
              last_fired_at: row?.last_fired_at ?? null,
              updated_at: params[10],
            };
          }
          return [];
        }
        if (normalized.startsWith('UPDATE archimancy_wf_schedule SET fencing_revision')) {
          if (row) {
            row = {
              ...row,
              fencing_revision: params[0],
              metadata_json: params[1],
              next_fire_at: params[2],
              updated_at: params[3],
            };
          }
          return [];
        }
        if (normalized.startsWith('UPDATE archimancy_wf_schedule SET next_fire_at')) {
          if (row) {
            row = {
              ...row,
              next_fire_at: params[0],
              last_fired_at: params[1],
              updated_at: params[2],
            };
          }
          return [];
        }
        if (normalized.startsWith('UPDATE archimancy_wf_schedule SET last_run_id')) {
          if (row) {
            row = {
              ...row,
              last_run_id: params[0],
            };
          }
          return [];
        }
        throw new Error(`Unexpected SQL in schedule actor harness: ${normalized}`);
      },
      async transaction<T>(fn: (database: FakeScheduleDb) => Promise<T>): Promise<T> {
        return fn(fakeDb);
      },
    };
    const fakeCtx = {
      db: fakeDb,
      schedule: {
        async list() {
          return armedAlarms;
        },
        async at(runAt: number, action: string) {
          armedAlarms.push({ action, runAt });
        },
      },
    };

    const trustedContext = {
      values: { principalScope: 'scope-a' },
      digest: 'd'.repeat(64),
    };
    const created = await config.actions.reconcile(fakeCtx, {
      contract: 'neutral.scheduled.v1',
      schedule: {
        id: 'sched-recover-1',
        expression: '* * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { slot: 1 },
      },
      metadata: {
        idempotencyKey: 'evt-1:neutral.scheduled.v1',
        trustedContext,
        deliveryProof: 'legacy-proof-v1',
      },
    });
    expect(created.state).toBe('created');
    expect(armedAlarms.length).toBe(1);

    // Simulate a lost/stale alarm AND a past next_fire_at while re-reconciling the same spec with a fresh canonical deliveryProof.
    const pastFireAt = Date.now() - 120_000;
    if (row) row = { ...row, next_fire_at: pastFireAt };
    armedAlarms = [{ action: 'fire', runAt: pastFireAt }];

    const refreshed = await config.actions.reconcile(fakeCtx, {
      contract: 'neutral.scheduled.v1',
      schedule: {
        id: 'sched-recover-1',
        expression: '* * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: { slot: 1 },
      },
      metadata: {
        idempotencyKey: 'evt-2:neutral.scheduled.v1',
        trustedContext,
        deliveryProof: 'canonical-proof-v2',
      },
    });
    expect(refreshed.state).toBe('unchanged');
    // Stale past alarm (< now - 1s) was ignored and a fresh live alarm was armed immediately.
    expect(armedAlarms.some((event) => event.action === 'fire' && event.runAt >= Date.now() - 5_000)).toBe(true);

    // Tick 1 fails inside dispatchFire, yet STILL advances next_fire_at and arms tick 2 before throwing.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      armedAlarms = [];
      await expect(config.actions.fire(fakeCtx)).rejects.toThrow('synthetic-dispatch-failure');
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.proof).toBe('canonical-proof-v2');
      expect(dispatched[0]?.idem).toBe('evt-2:neutral.scheduled.v1');
      const afterFailedTick = await config.actions.snapshot(fakeCtx);
      expect(afterFailedTick?.nextFireAt).toBeGreaterThan(Date.now());
      expect(armedAlarms.some((event) => event.action === 'fire' && event.runAt === afterFailedTick?.nextFireAt)).toBe(true);

      // Tick 2 fires cleanly once due.
      if (row) row = { ...row, next_fire_at: Date.now() - 500 };
      await expect(config.actions.fire(fakeCtx)).resolves.toBeUndefined();
      expect(dispatched).toHaveLength(2);
      expect(dispatched[1]?.proof).toBe('canonical-proof-v2');
    } finally {
      errorSpy.mockRestore();
    }

    // 2. Live LocalRivetEngine verification: sameSpec reconcile refreshes deliveryProof on a live Rivet schedule actor.
    const receivedProofs: Array<string | undefined> = [];
    const liveWorker = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows',
      hostId: 'schedule-refresh-worker',
      workflows: {
        'neutral.schedule-refresh.v1': async (ctx) => {
          receivedProofs.push(ctx.metadata.deliveryProof);
          return { ok: true };
        },
      },
    });
    const liveClient = createRivetWorkflowRuntime({ ...engine.connection, pool: 'workflows' });
    try {
      const liveScheduleId = `live-refresh-${Date.now()}`;
      const r1 = await liveClient.reconcileSchedule(
        'neutral.schedule-refresh.v1',
        {
          id: liveScheduleId,
          expression: '* * * * *',
          revision: 'rev-1',
          fencingRevision: 1,
          enabled: true,
          input: { target: 'live' },
        },
        {
          idempotencyKey: 'idem-1',
          trustedContext,
          [applicationWorkflowDeliveryProofMetadata]: 'live-proof-v1',
        },
      );
      expect(r1.state).toBe('created');

      const r2 = await liveClient.reconcileSchedule(
        'neutral.schedule-refresh.v1',
        {
          id: liveScheduleId,
          expression: '* * * * *',
          revision: 'rev-1',
          fencingRevision: 1,
          enabled: true,
          input: { target: 'live' },
        },
        {
          idempotencyKey: 'idem-2',
          trustedContext,
          [applicationWorkflowDeliveryProofMetadata]: 'live-proof-v2',
        },
      );
      expect(r2.state).toBe('unchanged');

      // Wait for the live Rivet alarm to fire on the next UTC minute boundary and verify it carries live-proof-v2.
      const deadline = Date.now() + 70_000;
      while (receivedProofs.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(receivedProofs.length).toBeGreaterThanOrEqual(1);
      expect(receivedProofs[0]).toBe('live-proof-v2');

      // Cleanly disable the schedule.
      const disabled = await liveClient.reconcileSchedule(
        'neutral.schedule-refresh.v1',
        {
          id: liveScheduleId,
          expression: '* * * * *',
          revision: 'rev-2',
          fencingRevision: 2,
          enabled: false,
          input: { target: 'live' },
        },
      );
      expect(disabled.state).toBe('removed');
    } finally {
      await liveClient.close();
      await liveWorker.stop();
    }
  }, 90_000);

  it('completes 512 KiB inputs and 512 KiB step/child outputs via SQLite blob spill, wakes parent via push notification, and does not fail parents on retryable child step errors', async () => {
    const largeChunk = 'x'.repeat(512 * 1_024);
    let childFinishedAt = 0;
    let flakyChildAttempts = 0;

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows-large-and-push',
      hostId: 'large-push-worker',
      workflows: {
        'neutral.large-parent.v1': async (ctx) => {
          const payload = String(Reflect.get(ctx.input, 'payload') ?? '');
          const childOut = await ctx.child<
            { readonly payload: string },
            { readonly echoed: string; readonly byteLength: number }
          >(
            'neutral.large-child.v1',
            { payload },
            { key: 'large-child-1' },
          );
          return {
            parentInputBytes: payload.length,
            childOutputBytes: childOut.byteLength,
            matched: childOut.echoed === payload,
          };
        },
        'neutral.large-child.v1': async (ctx) => {
          const payload = String(Reflect.get(ctx.input, 'payload') ?? '');
          const stepped = await ctx.step('compute-large', async () => {
            await new Promise((resolve) => setTimeout(resolve, 60));
            return { echoed: payload, byteLength: payload.length };
          });
          childFinishedAt = Date.now();
          return stepped;
        },
        'neutral.fast-parent.v1': async (ctx) => {
          const startedAt = Date.now();
          const child = await ctx.child<{ readonly delayMs: number }, { readonly doneAt: number }>(
            'neutral.fast-child.v1',
            { delayMs: 80 },
            { key: 'fast-child-1' },
          );
          return {
            wakeLatencyMs: Math.max(0, Date.now() - child.doneAt),
            totalMs: Date.now() - startedAt,
          };
        },
        'neutral.fast-child.v1': async (ctx) => {
          const delayMs = Number(Reflect.get(ctx.input, 'delayMs') ?? 80);
          return ctx.step('brief-work', async () => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            return { doneAt: Date.now() };
          });
        },
        'neutral.retry-parent.v1': async (ctx) => {
          try {
            const child = await ctx.child<
              Record<string, never>,
              { readonly recoveredOnAttempt: number }
            >(
              'neutral.retry-child.v1',
              {},
              { key: 'retry-child-1' },
            );
            return { recoveredOnAttempt: child.recoveredOnAttempt };
          } catch (error) {
            // Proves rethrowIfCancelled propagates RivetKit MessageWaitError / SleepError control flow.
            ctx.rethrowIfCancelled(error);
            return { recoveredOnAttempt: -1 };
          }
        },
        'neutral.retry-child.v1': async (ctx) => ctx.step(
          'flaky-step',
          async () => {
            flakyChildAttempts += 1;
            if (flakyChildAttempts === 1) {
              throw new Error('transient-attempt-1');
            }
            return { recoveredOnAttempt: flakyChildAttempts };
          },
          { retries: 3, retryBackoffBaseMs: 50, retryBackoffMaxMs: 100 },
        ),
      },
    });

    const client = createRivetWorkflowRuntime({
      ...engine.connection,
      pool: 'workflows-large-and-push',
    });

    try {
      // 1. 512 KiB input + 512 KiB step output + 512 KiB child return value across parent -> child.
      const largeHandle = await client.start<
        { readonly payload: string },
        { readonly parentInputBytes: number; readonly childOutputBytes: number; readonly matched: boolean }
      >('neutral.large-parent.v1', { payload: largeChunk });
      const largeResult = await largeHandle.result({ timeoutMs: 30_000 });
      expect(largeResult).toEqual({
        parentInputBytes: largeChunk.length,
        childOutputBytes: largeChunk.length,
        matched: true,
      });
      expect(childFinishedAt).toBeGreaterThan(0);

      // 2. Push-wake (__archimancy_child_done) wakes parent well before the 500ms exponential fallback sleep.
      const fastHandle = await client.start<
        Record<string, never>,
        { readonly wakeLatencyMs: number; readonly totalMs: number }
      >('neutral.fast-parent.v1', {});
      const fastResult = await fastHandle.result({ timeoutMs: 15_000 });
      expect(fastResult.wakeLatencyMs).toBeLessThan(400);

      // 3. Observing a nonexistent Rivet run preserves underlying not_found cause for dead-Lease compaction.
      let caught: unknown;
      try {
        await client.observeRun('neutral.fast-child.v1', 'nonexistent-legacy-run-id', new Date(0).toISOString());
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const cause = caught && typeof caught === 'object' ? Reflect.get(caught, 'cause') : undefined;
      const causeCode = cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
      const causeMessage = cause instanceof Error ? cause.message : String(caught);
      expect(causeCode === 'not_found' || /actor does not exist|was destroyed|not_found/iu.test(causeMessage)).toBe(true);

      // 4. Retryable step error on attempt 1 must NOT trigger terminal onError or fail awaiting parent.
      const retryHandle = await client.start<
        Record<string, never>,
        { readonly recoveredOnAttempt: number }
      >('neutral.retry-parent.v1', {});
      const retryResult = await retryHandle.result({ timeoutMs: 15_000 });
      expect(retryResult).toEqual({ recoveredOnAttempt: 2 });
      expect(flakyChildAttempts).toBe(2);
    } finally {
      await client.close();
      await worker.stop();
    }
  }, 60_000);

  it('enforces workflow schedule overlap (skip, cancel-previous) and maxRunAgeMs expiry at dispatch and replay', async () => {
    const createHarness = (opts: {
      readonly clock: () => number;
      readonly runPhases: Map<string, 'Admitted' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled' | 'TimedOut'>;
    }) => {
      const dispatched: Array<{ readonly runId: string; readonly expiresAt?: number }> = [];
      const cancelledRuns: string[] = [];
      const actorDef = applicationWorkflowScheduleActor(
        async (request) => {
          dispatched.push({
            runId: request.runId,
            ...(request.expiresAt !== undefined ? { expiresAt: request.expiresAt } : {}),
          });
          opts.runPhases.set(request.runId, 'Running');
        },
        {
          now: opts.clock,
          observeRun: async (_contract, runId) => {
            const phase = opts.runPhases.get(runId);
            return phase ? { phase } : undefined;
          },
          cancelRun: async (_contract, runId) => {
            cancelledRuns.push(runId);
            opts.runPhases.set(runId, 'Cancelled');
          },
        },
      );
      // typecast: RivetKit ActorDefinition exposes config actions for direct deterministic verification.
      const config = (actorDef as unknown as {
        config: {
          actions: {
            reconcile: (c: unknown, req: unknown) => Promise<{ readonly state: string }>;
            fire: (c: unknown) => Promise<void>;
            snapshot: (c: unknown) => Promise<{ readonly overlap: string; readonly maxRunAgeMs?: number; readonly lastRunId?: string; readonly nextFireAt?: number } | undefined>;
          };
        };
      }).config;
      let row: Record<string, unknown> | undefined;
      const alarms: Array<{ readonly action: string; readonly runAt: number }> = [];
      interface Db {
        execute(sql: string, ...params: unknown[]): Promise<Record<string, unknown>[]>;
        transaction<T>(fn: (database: Db) => Promise<T>): Promise<T>;
      }
      const db: Db = {
        async execute(sql: string, ...params: unknown[]) {
          const normalized = sql.replace(/\s+/gu, ' ').trim();
          if (normalized.startsWith('SELECT')) return row ? [row] : [];
          if (normalized.startsWith('INSERT INTO archimancy_wf_schedule')) {
            row = {
              contract: params[0],
              schedule_id: params[1],
              expression: params[2],
              revision: params[3],
              fencing_revision: params[4],
              enabled: normalized.includes(', 0, ?, ?, ?, ?, NULL,') ? 0 : 1,
              input_json: params[5],
              metadata_json: params[6],
              overlap_policy: params[7],
              max_run_age_ms: params[8],
              last_run_id: row?.last_run_id ?? null,
              next_fire_at: normalized.includes(', 0, ?, ?, ?, ?, NULL,') ? null : params[9],
              last_fired_at: row?.last_fired_at ?? null,
              updated_at: normalized.includes(', 0, ?, ?, ?, ?, NULL,') ? params[9] : params[10],
            };
            return [];
          }
          if (normalized.startsWith('UPDATE archimancy_wf_schedule SET next_fire_at')) {
            if (row) row = { ...row, next_fire_at: params[0], last_fired_at: params[1], updated_at: params[2] };
            return [];
          }
          if (normalized.startsWith('UPDATE archimancy_wf_schedule SET last_run_id')) {
            if (row) row = { ...row, last_run_id: params[0] };
            return [];
          }
          if (normalized.startsWith('UPDATE archimancy_wf_schedule SET fencing_revision')) {
            if (row) row = { ...row, fencing_revision: params[0], metadata_json: params[1], next_fire_at: params[2], updated_at: params[3] };
            return [];
          }
          throw new Error(`Unexpected SQL: ${normalized}`);
        },
        async transaction<T>(fn: (database: Db) => Promise<T>): Promise<T> {
          return fn(db);
        },
      };
      const ctx = {
        db,
        schedule: {
          async list() { return alarms; },
          async at(runAt: number, action: string) { alarms.push({ action, runAt }); },
        },
      };
      return {
        config,
        ctx,
        dispatched,
        cancelledRuns,
        setNextFireAt(ts: number) { if (row) row = { ...row, next_fire_at: ts }; },
      };
    };

    // 1. overlap: 'skip' prevents concurrent pileup while prior run is Running, and resumes once Succeeded.
    let nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const skipPhases = new Map<string, 'Admitted' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled' | 'TimedOut'>();
    const skipHarness = createHarness({ clock: () => nowMs, runPhases: skipPhases });
    await skipHarness.config.actions.reconcile(skipHarness.ctx, {
      contract: 'neutral.periodic.v1',
      schedule: {
        id: 'periodic-skip',
        expression: '* * * * *',
        revision: 'r1',
        enabled: true,
        overlap: 'skip',
        maxRunAgeMs: 120_000,
        input: {},
      },
    });
    const firstTick = Date.UTC(2026, 0, 1, 0, 1, 0);
    nowMs = firstTick;
    await skipHarness.config.actions.fire(skipHarness.ctx);
    expect(skipHarness.dispatched).toHaveLength(1);
    expect(skipHarness.dispatched[0]?.expiresAt).toBe(firstTick + 120_000);

    // Second tick while first run is still Running -> skipped cleanly.
    nowMs = Date.UTC(2026, 0, 1, 0, 2, 0);
    await skipHarness.config.actions.fire(skipHarness.ctx);
    expect(skipHarness.dispatched).toHaveLength(1);

    // Mark first run Succeeded -> third tick dispatches cleanly.
    const firstSkipRun = skipHarness.dispatched[0];
    if (!firstSkipRun) throw new Error('Expected first scheduled skip run.');
    skipPhases.set(firstSkipRun.runId, 'Succeeded');
    nowMs = Date.UTC(2026, 0, 1, 0, 3, 0);
    await skipHarness.config.actions.fire(skipHarness.ctx);
    expect(skipHarness.dispatched).toHaveLength(2);

    // 2. maxRunAgeMs dispatch expiry: occurrence overdue past maxRunAgeMs retires without dispatching.
    const staleScheduledFor = Date.UTC(2026, 0, 1, 0, 4, 0);
    skipHarness.setNextFireAt(staleScheduledFor);
    nowMs = staleScheduledFor + 120_001;
    await skipHarness.config.actions.fire(skipHarness.ctx);
    expect(skipHarness.dispatched).toHaveLength(2);

    // 3. overlap: 'cancel-previous' cancels active prior run and spawns the new occurrence.
    const cancelPhases = new Map<string, 'Admitted' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled' | 'TimedOut'>();
    nowMs = Date.UTC(2026, 0, 1, 1, 0, 0);
    const cancelHarness = createHarness({ clock: () => nowMs, runPhases: cancelPhases });
    await cancelHarness.config.actions.reconcile(cancelHarness.ctx, {
      contract: 'neutral.periodic.v1',
      schedule: {
        id: 'periodic-cancel',
        expression: '* * * * *',
        revision: 'r1',
        enabled: true,
        overlap: 'cancel-previous',
        input: {},
      },
    });
    nowMs = Date.UTC(2026, 0, 1, 1, 1, 0);
    await cancelHarness.config.actions.fire(cancelHarness.ctx);
    expect(cancelHarness.dispatched).toHaveLength(1);
    const firstCancelRun = cancelHarness.dispatched[0];
    if (!firstCancelRun) throw new Error('Expected first scheduled cancel-previous run.');
    const firstCancelRunId = firstCancelRun.runId;

    nowMs = Date.UTC(2026, 0, 1, 1, 2, 0);
    await cancelHarness.config.actions.fire(cancelHarness.ctx);
    expect(cancelHarness.cancelledRuns).toEqual([firstCancelRunId]);
    expect(cancelHarness.dispatched).toHaveLength(2);

    // 4. Workflow run actor enforces expiresAt directly at startRun without executing user workflow code.
    let executeCalls = 0;
    const runActorDef = applicationWorkflowRunActor({
      execute: async () => {
        executeCalls += 1;
        return { ok: true };
      },
      startChild: async () => ({ runId: 'c1', admittedAt: new Date().toISOString(), alreadyExisted: false }),
      observeChild: async () => undefined,
      cancelChild: async () => undefined,
    });
    // typecast: inspect RivetKit actor startRun/observe actions directly for deterministic expiry proof.
    const runActions = (runActorDef as unknown as {
      config: {
        actions: {
          startRun: (c: unknown, req: unknown) => Promise<{ readonly runId: string; readonly alreadyExisted: boolean }>;
          observe: (c: unknown) => Promise<{ readonly phase: string; readonly error?: { readonly code: string } } | undefined>;
        };
      };
    }).config.actions;
    let metaRow: Record<string, unknown> | undefined;
    const queued: unknown[] = [];
    interface RunDb {
      execute(sql: string, ...params: unknown[]): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (database: RunDb) => Promise<T>): Promise<T>;
    }
    const runDb: RunDb = {
      async execute(sql: string, ...params: unknown[]) {
        const normalized = sql.replace(/\s+/gu, ' ').trim();
        if (normalized.startsWith('SELECT')) return metaRow ? [metaRow] : [];
        if (normalized.startsWith('INSERT INTO archimancy_wf_meta')) {
          metaRow = {
            contract: params[0],
            run_id: params[1],
            workflow_revision: params[2],
            phase: params[3],
            input_json: params[4],
            metadata_json: params[5],
            error_json: params[6],
            cancelled: 0,
            scheduled_at: params[7],
            expires_at: params[8],
            admitted_at: params[9],
            finished_at: params[10],
          };
          return [];
        }
        return [];
      },
      async transaction<T>(fn: (database: RunDb) => Promise<T>): Promise<T> {
        return fn(runDb);
      },
    };
    const runCtx = {
      actorId: 'actor-expired-1',
      db: runDb,
      vars: { cancelController: new AbortController(), currentAttempt: 1 },
      queue: { async send(name: string, payload: unknown) { queued.push({ name, payload }); } },
    };
    await runActions.startRun(runCtx, {
      contract: 'neutral.periodic.v1',
      runId: 'sched_expired_1',
      input: {},
      expiresAt: Date.now() - 1_000,
    });
    const observedExpired = await runActions.observe(runCtx);
    expect(observedExpired?.phase).toBe('TimedOut');
    expect(observedExpired?.error?.code).toBe('WORKFLOW_RUN_EXPIRED');
    expect(queued).toHaveLength(0);
    expect(executeCalls).toBe(0);
  });
});
