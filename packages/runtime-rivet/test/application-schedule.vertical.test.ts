// typecast-file-boundary: provider fixtures erase schedule input/result generics at the runtime registry boundary.
import {
  type ApplicationScheduleHandle,
  createDeterministicApplicationScheduleStateAuthority,
  schedule,
  type,
} from '@archimancy/archimancy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  computeNextScheduleFireAtMs,
  createRivetApplicationScheduleRuntime,
  createRivetApplicationScheduleRuntimeFromClient,
  nextCronTimestampMsInTimezone,
  parseRivetScheduleDurationMs,
  type RivetScheduleActorClient,
  type RivetScheduleInstanceReconcileRequest,
  type RivetScheduleInstanceReconcileResult,
  type RivetScheduleInstanceRemoveRequest,
  type RivetScheduleInstanceRemoveResult,
  type RivetScheduleInstanceSnapshot,
} from '../src/scheduler.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

function createFakeRivetScheduleClient(): {
  readonly client: RivetScheduleActorClient;
  readonly records: Map<string, RivetScheduleInstanceSnapshot>;
  readonly reconciles: RivetScheduleInstanceReconcileRequest[];
  readonly removals: RivetScheduleInstanceRemoveRequest[];
} {
  const records = new Map<string, RivetScheduleInstanceSnapshot>();
  const reconciles: RivetScheduleInstanceReconcileRequest[] = [];
  const removals: RivetScheduleInstanceRemoveRequest[] = [];

  const client: RivetScheduleActorClient = {
    applicationScheduleInstance: {
      getOrCreate(key) {
        const mapKey = JSON.stringify(key);
        return {
          async reconcile(request): Promise<RivetScheduleInstanceReconcileResult> {
            reconciles.push(request);
            const current = records.get(mapKey);
            if (
              current?.fencingRevision !== undefined
              && request.fencingRevision !== undefined
              && request.fencingRevision < current.fencingRevision
            ) {
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: current.revision,
                fencingRevision: current.fencingRevision,
                state: 'stale',
              };
            }
            const effectiveFencing = request.fencingRevision !== undefined
              ? Math.max(current?.fencingRevision ?? request.fencingRevision, request.fencingRevision)
              : current?.fencingRevision;
            const wasActive = current !== undefined && !current.removed;
            const sameSpec = wasActive
              && current.cadence.kind === request.cadence.kind
              && current.cadence.value === request.cadence.value
              && current.timezone === request.timezone
              && current.revision === request.revision
              && current.enabled === request.enabled;
            const nextFireAt = request.enabled
              ? computeNextScheduleFireAtMs({
                  cadence: request.cadence,
                  timezone: request.timezone,
                  anchorAtMs: request.nowMs ?? Date.now(),
                  afterMs: request.nowMs ?? Date.now(),
                  includeExactAt: request.cadence.kind === 'at',
                })
              : undefined;
            records.set(mapKey, {
              applicationId: request.applicationId,
              environmentId: request.environmentId,
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              cadence: request.cadence,
              timezone: request.timezone,
              misfires: request.misfires,
              maximumLatenessSeconds: request.maximumLatenessSeconds,
              revision: request.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              enabled: request.enabled,
              removed: false,
              ...(nextFireAt !== undefined ? { nextFireAt } : {}),
            });
            return {
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              revision: request.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              state: sameSpec ? 'unchanged' : wasActive ? 'updated' : 'created',
              ...(nextFireAt !== undefined ? { nextFireAt } : {}),
            };
          },
          async remove(request): Promise<RivetScheduleInstanceRemoveResult> {
            removals.push(request);
            const current = records.get(mapKey);
            if (
              current?.fencingRevision !== undefined
              && request.fencingRevision !== undefined
              && request.fencingRevision < current.fencingRevision
            ) {
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: current.revision,
                fencingRevision: current.fencingRevision,
                state: 'stale',
                removed: false,
              };
            }
            const effectiveFencing = request.fencingRevision !== undefined
              ? Math.max(current?.fencingRevision ?? request.fencingRevision, request.fencingRevision)
              : current?.fencingRevision;
            const wasActive = current !== undefined && !current.removed;
            records.set(mapKey, {
              applicationId: request.applicationId,
              environmentId: request.environmentId,
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              cadence: current?.cadence ?? { kind: 'at', value: new Date(0).toISOString() },
              timezone: current?.timezone ?? 'UTC',
              misfires: current?.misfires ?? 'skip',
              maximumLatenessSeconds: current?.maximumLatenessSeconds ?? 60,
              revision: request.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              enabled: false,
              removed: true,
            });
            return {
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              revision: request.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              state: wasActive ? 'removed' : 'unchanged',
              removed: wasActive,
            };
          },
          async snapshot() {
            return records.get(mapKey);
          },
        };
      },
    },
  };

  return { client, records, reconciles, removals };
}

describe('Rivet scheduler cadence and timezone calculations', () => {
  it('parses second-precision durations and rejects invalid strings', () => {
    expect(parseRivetScheduleDurationMs('5s')).toBe(5_000);
    expect(parseRivetScheduleDurationMs('30s')).toBe(30_000);
    expect(parseRivetScheduleDurationMs('15m')).toBe(900_000);
    expect(parseRivetScheduleDurationMs('2h')).toBe(7_200_000);
    expect(parseRivetScheduleDurationMs('1d')).toBe(86_400_000);
    expect(() => parseRivetScheduleDurationMs('0s')).toThrow();
    expect(() => parseRivetScheduleDurationMs('5ms')).toThrow();
  });

  it('computes five-field cron ticks across UTC, DST, and half-hour IANA timezones', () => {
    // Winter in America/New_York (EST = UTC-5): 09:00 local == 14:00 UTC.
    const winter = nextCronTimestampMsInTimezone(
      '0 9 * * *',
      'America/New_York',
      Date.parse('2027-01-15T13:30:00.000Z'),
    );
    expect(new Date(winter).toISOString()).toBe('2027-01-15T14:00:00.000Z');

    // Summer in America/New_York (EDT = UTC-4): 09:00 local == 13:00 UTC.
    const summer = nextCronTimestampMsInTimezone(
      '0 9 * * *',
      'America/New_York',
      Date.parse('2027-07-15T12:30:00.000Z'),
    );
    expect(new Date(summer).toISOString()).toBe('2027-07-15T13:00:00.000Z');

    // Half-hour offset Asia/Kolkata (IST = UTC+5:30): 09:00 local == 03:30 UTC.
    const ist = nextCronTimestampMsInTimezone(
      '0 9 * * *',
      'Asia/Kolkata',
      Date.parse('2027-03-10T03:00:00.000Z'),
    );
    expect(new Date(ist).toISOString()).toBe('2027-03-10T03:30:00.000Z');
  });

  it('computes second-precision one-shot at and drift-free recurring every timestamps', () => {
    const atMs = computeNextScheduleFireAtMs({
      cadence: { kind: 'at', value: '2027-04-01T10:00:07.000Z' },
      timezone: 'UTC',
      anchorAtMs: Date.parse('2027-04-01T10:00:00.000Z'),
      afterMs: Date.parse('2027-04-01T10:00:00.000Z'),
      includeExactAt: true,
    });
    expect(new Date(atMs ?? 0).toISOString()).toBe('2027-04-01T10:00:07.000Z');

    const anchor = Date.parse('2027-04-01T10:00:00.000Z');
    const tick1 = computeNextScheduleFireAtMs({
      cadence: { kind: 'every', value: '5s' },
      timezone: 'UTC',
      anchorAtMs: anchor,
      afterMs: anchor,
    });
    const tick2 = computeNextScheduleFireAtMs({
      cadence: { kind: 'every', value: '5s' },
      timezone: 'UTC',
      anchorAtMs: anchor,
      afterMs: anchor + 7_200,
    });
    expect(new Date(tick1 ?? 0).toISOString()).toBe('2027-04-01T10:00:05.000Z');
    expect(new Date(tick2 ?? 0).toISOString()).toBe('2027-04-01T10:00:10.000Z');
  });
});

describe('Rivet application schedule runtime with state authority', () => {
  it('reconciles high-cardinality dynamic instances, enforces monotonic fencing, recovers persisted state, and retries failed deliveries', async () => {
    const fixedClockMs = Date.parse('2027-05-01T12:00:00.000Z');
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const fake = createFakeRivetScheduleClient();

    let deliveryAttempts = 0;
    const dynamicEvery = schedule(
      {
        id: 'entity.poll',
        input: type({ entityId: 'string' }),
        requirements: { precision: 'second', cardinality: 'high' },
        misfires: 'latest',
        retry: { maxAttempts: 3, maximumAge: '2m' },
      },
      async (input) => {
        deliveryAttempts += 1;
        if (deliveryAttempts === 1) {
          throw new Error('transient-downstream-error');
        }
        return { polled: input.entityId, attempt: deliveryAttempts };
      },
    );
    const dynamicOneShot = schedule(
      {
        id: 'entity.deadline',
        input: type({ entityId: 'string' }),
        requirements: { precision: 'second', cardinality: 'high' },
        misfires: 'all-bounded',
        maximumCatchUp: 8,
      },
      async (input) => ({ expired: input.entityId }),
    );
    const fixedCron = schedule(
      {
        id: 'daily.rollup',
        cron: '0 9 * * 1-5',
        timezone: 'America/New_York',
      },
      async () => ({ rolledUp: true }),
    );
    const siblingSchedule = schedule(
      {
        id: 'sibling.task',
        input: type({}),
      },
      async () => ({ sibling: true }),
    );
    const retiredSchedule = schedule(
      {
        id: 'obsolete.task',
        input: type({}),
      },
      async () => ({ obsolete: true }),
    );

    // Pre-populate persisted state authority to verify startup recovery:
    // 1. An active instance for a known sibling definition (must NOT be retired).
    // 2. An active instance for an obsolete definition (MUST be retired).
    // 3. A pending active instance owned by this scheduler (MUST be projected).
    await stateAuthority.reconcile({
      definition: siblingSchedule.definition,
      instance: { id: 'sib-1', revision: '1', every: '1m', input: {}, enabled: true },
    });
    await stateAuthority.reconcile({
      definition: retiredSchedule.definition,
      instance: { id: 'old-1', revision: '1', every: '1m', input: {}, enabled: true },
    });
    await stateAuthority.reconcile({
      definition: dynamicEvery.definition,
      instance: { id: 'recovered-1', revision: '1', every: '10s', input: { entityId: 'recovered-1' }, enabled: true },
    });

    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      fake.client,
      {
        applicationId: 'scheduler-test-app',
        environmentId: 'staging',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        knownDefinitionIds: [
          dynamicEvery.definition.id,
          dynamicOneShot.definition.id,
          fixedCron.definition.id,
          siblingSchedule.definition.id,
        ],
        now: () => fixedClockMs,
        sleep: async () => {},
      },
      [
        dynamicEvery as unknown as ApplicationScheduleHandle<object, unknown>,
        dynamicOneShot as unknown as ApplicationScheduleHandle<object, unknown>,
        fixedCron as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );

    try {
      // Recovery retired obsolete.task, projected recovered-1, and registered fixed daily.rollup.
      expect(fake.removals.some((r) => r.definitionId === 'obsolete.task' && r.instanceId === 'old-1')).toBe(true);
      expect(fake.removals.some((r) => r.definitionId === 'sibling.task')).toBe(false);
      expect(fake.records.get(JSON.stringify(['scheduler-test-app', 'staging', 'entity.poll', 'recovered-1']))).toMatchObject({
        cadence: { kind: 'every', value: '10s' },
        enabled: true,
        removed: false,
      });
      expect(fake.records.get(JSON.stringify(['scheduler-test-app', 'staging', 'daily.rollup', 'fixed']))).toMatchObject({
        cadence: { kind: 'cron', value: '0 9 * * 1-5' },
        timezone: 'America/New_York',
        enabled: true,
      });

      // High-cardinality dynamic fan-out: 40 distinct instances reconciled in parallel.
      const batch = await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          runtime.reconcile({
            definition: dynamicEvery.definition,
            instance: {
              id: `binding-${index}`,
              revision: '1',
              fencingRevision: 1,
              every: '5s',
              input: { entityId: `binding-${index}` },
              enabled: true,
            },
            handler: async () => undefined,
          }),
        ),
      );
      expect(batch.every((r) => r.state === 'created')).toBe(true);

      // Second-precision one-shot `at` with monotonic fencing + tombstone guard.
      const created = await runtime.reconcile({
        definition: dynamicOneShot.definition,
        instance: {
          id: 'order-99',
          revision: '1',
          fencingRevision: 5,
          at: '2027-05-01T12:00:15.000Z',
          input: { entityId: 'order-99' },
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(created.state).toBe('created');

      const staleReconcile = await runtime.reconcile({
        definition: dynamicOneShot.definition,
        instance: {
          id: 'order-99',
          revision: '0',
          fencingRevision: 4,
          at: '2027-05-01T12:00:05.000Z',
          input: { entityId: 'order-99' },
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(staleReconcile.state).toBe('stale');

      const removed = await runtime.remove(dynamicOneShot.definition.id, 'order-99', undefined, { fencingRevision: 6 });
      expect(removed.state).toBe('removed');

      const resurrected = await runtime.reconcile({
        definition: dynamicOneShot.definition,
        instance: {
          id: 'order-99',
          revision: '2',
          fencingRevision: 5,
          at: '2027-05-01T12:00:20.000Z',
          input: { entityId: 'order-99' },
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(resurrected.state).toBe('stale');

      // Delivery retries transient errors up to maxAttempts and succeeds on attempt 2.
      const receipt = await runtime.dispatchDelivery({
        applicationId: 'scheduler-test-app',
        environmentId: 'staging',
        definitionId: dynamicEvery.definition.id,
        instanceId: 'binding-0',
        scheduledAt: new Date(fixedClockMs).toISOString(),
        input: { entityId: 'binding-0' },
        schedulerExecutionId: 'rivet:entity.poll:binding-0:test',
      });
      expect(receipt.state).toBe('succeeded');
      expect(receipt.result).toEqual({ polled: 'binding-0', attempt: 2 });
    } finally {
      await runtime.close();
    }
  });
});

describe('Rivet application schedule runtime on a live Rivet Engine', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'schedules' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('fires real second-precision one-shot at and recurring every alarms via hibernating Rivet actors', async () => {
    const oneShotDeliveries: Array<{ readonly instanceId: string; readonly scheduledAt: string; readonly label: string }> = [];
    const recurringDeliveries: Array<{ readonly instanceId: string; readonly scheduledAt: string }> = [];

    const oneShot = schedule(
      {
        id: 'live.oneshot',
        input: type({ label: 'string' }),
        requirements: { precision: 'second', cardinality: 'high' },
        misfires: 'latest',
      },
      async (input, ctx) => {
        oneShotDeliveries.push({
          instanceId: ctx.instanceId,
          scheduledAt: ctx.scheduledAt,
          label: input.label,
        });
        return { ok: true };
      },
    );
    const recurring = schedule(
      {
        id: 'live.recurring',
        input: type({}),
        requirements: { precision: 'second', cardinality: 'high' },
        misfires: 'skip',
        maximumLateness: '30s',
      },
      async (_input, ctx) => {
        recurringDeliveries.push({
          instanceId: ctx.instanceId,
          scheduledAt: ctx.scheduledAt,
        });
        return { ok: true };
      },
    );

    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();

    const runtime = await createRivetApplicationScheduleRuntime(
      {
        applicationId: 'live-rivet-sched-app',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler',
        connection: engine.connection,
        host: { hostId: 'sched-live-host-1', sleepTimeoutMs: 5_000 },
        stateAuthority,
      },
      [
        oneShot as unknown as ApplicationScheduleHandle<object, unknown>,
        recurring as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );

    try {
      const targetAt = new Date(Date.now() + 1_200).toISOString();
      const oneShotResult = await runtime.reconcile({
        definition: oneShot.definition,
        instance: {
          id: 'ticket-1',
          revision: '1',
          fencingRevision: 1,
          at: targetAt,
          input: { label: 'second-precision-fire' },
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(oneShotResult.state).toBe('created');

      const recurringResult = await runtime.reconcile({
        definition: recurring.definition,
        instance: {
          id: 'heartbeat-1',
          revision: '1',
          fencingRevision: 1,
          every: '1s',
          input: {},
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(recurringResult.state).toBe('created');

      const deadline = Date.now() + 15_000;
      while ((oneShotDeliveries.length < 1 || recurringDeliveries.length < 2) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(oneShotDeliveries).toHaveLength(1);
      expect(oneShotDeliveries[0]).toEqual({
        instanceId: 'ticket-1',
        scheduledAt: targetAt,
        label: 'second-precision-fire',
      });
      expect(recurringDeliveries.length).toBeGreaterThanOrEqual(2);

      // Removing stops subsequent recurring deliveries and tombstones against stale lower revisions.
      const removed = await runtime.remove(recurring.definition.id, 'heartbeat-1', undefined, { fencingRevision: 2 });
      expect(removed.state).toBe('removed');
      const stale = await runtime.reconcile({
        definition: recurring.definition,
        instance: {
          id: 'heartbeat-1',
          revision: 'stale-rev',
          fencingRevision: 1,
          every: '1s',
          input: {},
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(stale.state).toBe('stale');
    } finally {
      await runtime.close();
    }
  }, 45_000);

  it('aborts a stalled schedule occurrence attempt via AbortSignal when attemptTimeoutMs elapses', async () => {
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const slow = schedule({ id: 'bounded.attempt.v1', input: type({}), retry: { maxAttempts: 1 } }, async () => ({ ok: true }));
    const stubClient = {
      applicationScheduleInstance: {
        getOrCreate: () => ({
          reconcile: async () => ({
            definitionId: slow.definition.id,
            instanceId: 'fixed',
            revision: 'rev-1',
            state: 'created' as const,
          }),
          remove: async () => ({
            definitionId: slow.definition.id,
            instanceId: 'fixed',
            revision: 'rev-1',
            state: 'removed' as const,
            removed: true,
          }),
          fire: async () => ({ fired: [] }),
          snapshot: async () => undefined,
        }),
      },
    };
    let observedAbort = false;
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      stubClient,
      {
        applicationId: 'bounded-app',
        environmentId: 'test',
        schedulerNodeId: 'scheduler.rivet',
        stateAuthority,
        attemptTimeoutMs: 40,
        occurrenceExecutor: ({ signal }) => new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            observedAbort = true;
            reject(signal.reason);
          }, { once: true });
        }),
      },
      [slow],
    );
    try {
      await expect(runtime.dispatchDelivery({
        applicationId: 'bounded-app',
        environmentId: 'test',
        definitionId: slow.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date().toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:bounded:1',
      })).rejects.toThrow(/exceeded 40ms/u);
      expect(observedAbort).toBe(true);
    } finally {
      await runtime.close();
    }
  });
});
