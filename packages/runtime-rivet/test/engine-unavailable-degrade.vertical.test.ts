// typecast-file-boundary: provider fixtures erase schedule and actor generics at the runtime registry boundary.
import { randomBytes } from 'node:crypto';
import {
  type ApplicationScheduleHandle,
  createDeterministicApplicationScheduleStateAuthority,
  isApplicationCapabilityUnavailableError,
  schedule,
} from '@archimancy/archimancy';
import { createRivetApplicationActorRuntime } from '@archimancy/runtime-rivet';
import { afterEach, describe, expect, it } from 'vitest';
import { createRivetApplicationScheduleRuntime } from '../src/scheduler.js';
import { freePorts, type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

/**
 * The engine is one dependency of a workload, not a precondition for its
 * process: a workload whose engine is down starts at once, refuses only the
 * calls that need the engine with a typed retryable unavailability, and
 * attaches by itself once the engine is back.
 */
describe('Rivet runtimes that start before their engine', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    // Workloads stop before their engine, as in a rollout.
    for (const cleanup of cleanups.splice(0)) await cleanup().catch(() => undefined);
  }, 60_000);

  async function waitForReady(readiness: () => { readonly state: string }, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (readiness().state !== 'ready') {
      if (Date.now() > deadline) throw new Error(`still ${readiness().state} after ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it('an actor-hosting workload starts degraded, refuses admission as retryable, and attaches when the engine comes up', async () => {
    const guardPort = (await freePorts(1))[0] ?? 0;
    const token = randomBytes(24).toString('hex');
    const connection = { endpoint: `http://127.0.0.1:${guardPort}`, namespace: 'default', token, pool: 'actors' };
    const delivered: string[] = [];
    const startedAt = Date.now();
    const runtime = await createRivetApplicationActorRuntime({
      ...connection,
      hostId: 'degraded-host',
      admissionTimeoutMs: 2_000,
      attachment: { initialDelayMs: 50, maxDelayMs: 500 },
      deliverAlarm: async (alarm) => { delivered.push(alarm.alarmId); },
    });
    cleanups.push(() => runtime.close());
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(runtime.readiness()).toMatchObject({ capability: 'actors', state: 'attaching' });

    const definition = { id: 'degrade.counter.v1' } as const;
    const alarmRequest = () => ({ definition, member: 'tick', key: 'one', input: {}, scheduledAt: new Date(Date.now() + 200).toISOString() });
    // typecast: the Rivet store addresses an alarm by actor id, member and key only.
    const refusal = await runtime.scheduleAlarm(alarmRequest() as never).then(() => undefined, (error: unknown) => error);
    expect(isApplicationCapabilityUnavailableError(refusal)).toBe(true);
    expect(refusal).toMatchObject({ code: 'ARCHIMANCY_CAPABILITY_UNAVAILABLE', capability: 'actors', retryable: true, status: 503 });

    const engine: LocalRivetEngine = await startLocalRivetEngine({ pool: 'actors', guardPort, token });
    cleanups.push(() => engine.stop());
    await waitForReady(() => runtime.readiness());

    // typecast: as above.
    const alarm = await runtime.scheduleAlarm(alarmRequest() as never);
    const deadline = Date.now() + 20_000;
    while (!delivered.includes(alarm.alarmId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(delivered).toContain(alarm.alarmId);
  }, 120_000);

  it('a schedule runtime starts degraded, refuses management as retryable, and recovers its fixed schedules once attached', async () => {
    const guardPort = (await freePorts(1))[0] ?? 0;
    const token = randomBytes(24).toString('hex');
    const fired: string[] = [];
    const heartbeat = schedule(
      { id: 'degrade.heartbeat', every: '1s', requirements: { precision: 'second', cardinality: 'high' }, misfires: 'skip', maximumLateness: '30s' },
      async (context) => {
        fired.push(context.instanceId);
        return { ok: true };
      },
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const startedAt = Date.now();
    const runtime = await createRivetApplicationScheduleRuntime({
      applicationId: 'degrade-app',
      environmentId: 'test',
      schedulerNodeId: 'provider.scheduler',
      connection: { endpoint: `http://127.0.0.1:${guardPort}`, namespace: 'default', token, pool: 'schedules' },
      host: { hostId: 'degraded-scheduler', sleepTimeoutMs: 5_000 },
      attachment: { initialDelayMs: 50, maxDelayMs: 500, admissionWaitMs: 200 },
      stateAuthority,
    }, [heartbeat as unknown as ApplicationScheduleHandle<object, unknown>]);
    cleanups.push(() => runtime.close());
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(runtime.readiness?.()).toMatchObject({ capability: 'schedules', state: 'attaching' });

    const refusal = await runtime.recover().then(() => undefined, (error: unknown) => error);
    expect(isApplicationCapabilityUnavailableError(refusal)).toBe(true);
    expect(refusal).toMatchObject({ capability: 'schedules', retryable: true });

    const engine = await startLocalRivetEngine({ pool: 'schedules', guardPort, token });
    cleanups.push(() => engine.stop());
    await waitForReady(() => runtime.readiness?.() ?? { state: 'unknown' });

    const deadline = Date.now() + 20_000;
    while (!fired.includes('fixed') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fired).toContain('fixed');
  }, 120_000);
  it('an attached workload survives an engine restart without exiting and serves again afterwards', async () => {
    const guardPort = (await freePorts(1))[0] ?? 0;
    const token = randomBytes(24).toString('hex');
    // A non-loopback spelling of the loopback address: the engine is remote to RivetKit, as in a cluster.
    const connection = { endpoint: `http://[::ffff:7f00:1]:${guardPort}`, namespace: 'default', token, pool: 'actors' };
    const engine: LocalRivetEngine = await startLocalRivetEngine({ pool: 'actors', guardPort, token });
    const exits: unknown[] = [];
    const realExit = process.exit;
    process.exit = ((code?: number) => { exits.push(code); }) as typeof process.exit;
    const runtime = await createRivetApplicationActorRuntime({
      ...connection,
      hostId: 'blip-host',
      attachment: { initialDelayMs: 50, maxDelayMs: 500 },
      deliverAlarm: async () => undefined,
    });
    cleanups.push(() => runtime.close());
    cleanups.push(async () => { await engine.stop(); });
    cleanups.push(async () => { process.exit = realExit; });
    await waitForReady(() => runtime.readiness());
    const definition = { id: 'blip.counter.v1' } as const;
    const alarmRequest = () => ({ definition, member: 'tick', key: 'one', input: {}, scheduledAt: new Date(Date.now() + 60_000).toISOString() });
    // typecast: the Rivet store addresses an alarm by actor id, member and key only.
    await runtime.scheduleAlarm(alarmRequest() as never);

    // Stop the engine process while keeping its persistent storage and node pool intact
    // (mirroring a real engine outage/replacement rather than wiping storage and racing
    // PUT /pools/actors behind GET /health, which triggers fatal pool.not_found on reconnect).
    await engine.pause();
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.ARCHIMANCY_TEST_RIVET_BLIP_MS ?? 90_000)));
    await engine.resume();
    const deadline = Date.now() + 90_000;
    let served = false;
    while (!served && Date.now() < deadline) {
      // typecast: as above.
      served = await runtime.scheduleAlarm(alarmRequest() as never).then(() => true, () => false);
      if (!served) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(exits).toEqual([]);
    expect(served).toBe(true);
  }, 300_000);
});
