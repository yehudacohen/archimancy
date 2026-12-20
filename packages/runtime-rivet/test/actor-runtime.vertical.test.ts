import { createRivetApplicationActorRuntime } from '@archimancy/runtime-rivet';
import { createClient } from 'rivetkit/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectApplicationActorRuntimeConformance } from '../../testing/src/actor-runtime-conformance.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet ActorRuntime on a local engine', () => {
  let engine: LocalRivetEngine | undefined;
  const connection = () => {
    if (!engine) throw new Error('Local Rivet engine did not start.');
    return engine.connection;
  };

  beforeAll(async () => {
    // A non-default pool proves the pool input reaches both the node and the client.
    engine = await startLocalRivetEngine({ pool: 'workers' });
  }, 90_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('passes the provider-neutral ActorRuntime conformance suite, including a lost worker', async () => {
    const leaseMs = 1_500;
    let workers = 0;
    const report = await inspectApplicationActorRuntimeConformance({
      name: 'rivet',
      settleTimeoutMs: 30_000,
      async startWorker({ deliverAlarm }) {
        workers += 1;
        const runtime = await createRivetApplicationActorRuntime({
          ...connection(),
          hostId: `worker-${workers}`,
          sleepTimeoutMs: 1_000,
          leaseMs,
          deliverAlarm,
        });
        return {
          runtime,
          idle: () => new Promise((resolve) => setTimeout(resolve, 2_500)),
          stop: () => runtime.close(),
        };
      },
      multiWorker: {
        leaseMs,
        lose: async (worker) => { await worker.stop(); },
      },
    });
    expect(report.checks.map(({ id, skipped }) => [id, skipped ?? false])).toEqual([
      ['serialized-turns', false],
      ['receipts-and-idempotency', false],
      ['alarms-fire-cancel-reschedule', false],
      ['durable-restart-and-sleep', false],
      ['lost-worker-takeover', false],
    ]);
    expect(report.ok, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toBe(true);
  }, 300_000);

  it('lets a client-only workload run turns while alarms stay with the hosting workload', async () => {
    const delivered: string[] = [];
    const host = await createRivetApplicationActorRuntime({ ...connection(), hostId: 'alarm-host',
      deliverAlarm: async (alarm) => { delivered.push(alarm.alarmId); } });
    const client = await createRivetApplicationActorRuntime({ ...connection() });
    try {
      const definition = { id: 'client-only.v1' } as const;
      // typecast: The Rivet store addresses an alarm by actor id, member and key only.
      const alarm = await client.scheduleAlarm({ definition, member: 'tick', key: 'one', input: {}, scheduledAt: new Date(Date.now() + 200).toISOString() } as never);
      const deadline = Date.now() + 20_000;
      while (!delivered.includes(alarm.alarmId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(delivered).toContain(alarm.alarmId);
    } finally {
      await client.close();
      await host.close();
    }
  }, 60_000);

  it('fences a commit whose lease was taken over and keeps state unchanged', async () => {
    const runtime = await createRivetApplicationActorRuntime({ ...connection(), hostId: 'fencing', deliverAlarm: async () => undefined });
    const { endpoint, namespace, token, pool } = connection();
    const client = createClient({ endpoint, namespace, token, poolName: pool });
    try {
      // The Rivet store is addressed exactly as the runtime addresses it.
      // typecast: the untyped Rivet client is narrowed to the store actor's actions so the test drives the same RPCs the runtime uses.
      const store = (client as unknown as { applicationActorStore: { getOrCreate(key: readonly string[]): {
        begin(request: object): Promise<{ status: string; lease?: string }>;
        commit(request: object): Promise<unknown>;
      } } }).applicationActorStore.getOrCreate(['fencing.v1', 'one']);
      const first = await store.begin({ member: 'set', operationId: 'op-1', fingerprint: 'f1', leaseMs: 300 });
      expect(first).toMatchObject({ status: 'acquired' });
      await expect(store.begin({ member: 'set', operationId: 'op-2', fingerprint: 'f2', leaseMs: 300 })).resolves.toEqual({ status: 'busy' });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const second = await store.begin({ member: 'set', operationId: 'op-2', fingerprint: 'f2', leaseMs: 30_000 });
      expect(second).toMatchObject({ status: 'acquired' });
      const commit = (operationId: string, lease: string | undefined) => ({
        actor: 'fencing.v1', key: 'one', member: 'set', operationId, fingerprint: 'f', lease,
        next: { revision: 1, stateVersion: 1, state: { by: operationId } },
        receipt: { operationId, actor: 'fencing.v1', key: 'one', member: 'set', state: 'committed', revision: 1, replayed: false },
        alarms: [], broadcasts: [], effects: [],
      });
      await expect(store.commit(commit('op-1', first.lease))).rejects.toMatchObject({ code: 'actor_lease_lost' });
      await expect(store.commit(commit('op-2', second.lease))).resolves.toMatchObject({ receipt: { operationId: 'op-2' } });
      await expect(store.begin({ member: 'set', operationId: 'op-1', fingerprint: 'f1', leaseMs: 300 })).resolves.toMatchObject({ status: 'acquired', current: { state: { by: 'op-2' } } });
    } finally {
      await client.dispose();
      await runtime.close();
    }
  }, 60_000);
});
