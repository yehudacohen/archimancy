// typecast-file-boundary: Live database fixtures intentionally narrow driver
// rows and failure causes to verify durable saga recovery contracts.
import {
  ApplicationSagaExecutionError,
  app,
  createDurableApplicationSagaRuntime,
  installApplicationSagaRuntimeResolver,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  applicationSagaStorePostgresSchemaStatements,
  createPostgresApplicationSagaStore,
  PostgresApplicationSagaLeaseBusyError,
  PostgresApplicationSagaLeaseLostError,
} from '../src/saga-store.js';

const databaseUrl = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;

live('PostgreSQL Saga receipt store', () => {
  const applicationId = `saga-live-${crypto.randomUUID()}`;
  const stores: Array<{ close(): Promise<void> }> = [];

  // The framework migration owns the table; the store only verifies it.
  beforeAll(async () => {
    if (!databaseUrl) return;
    const sql = postgres(databaseUrl, { max: 1 });
    try {
      for (const statement of applicationSagaStorePostgresSchemaStatements) await sql.unsafe(statement);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  afterAll(async () => {
    await Promise.all(stores.splice(0).map((store) => store.close()));
    if (!databaseUrl) return;
    const sql = postgres(databaseUrl, { max: 1 });
    try {
      await sql`DELETE FROM archimancy_saga_runs WHERE application_id = ${applicationId}`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  test('persists one compensating run and replays its terminal receipt across runtime instances', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const deploymentId = 'runtime-restart';
    const firstStore = createPostgresApplicationSagaStore({ databaseUrl, applicationId, deploymentId });
    stores.push(firstStore);
    const first = createDurableApplicationSagaRuntime({ store: firstStore, owner: 'worker-one' });
    const disposeFirst = installApplicationSagaRuntimeResolver(() => first);
    let effects = 0;
    let compensations = 0;
    const application = app('postgres-saga-runtime');
    const checkout = application.transaction.saga(
      'checkout.postgres.v1',
      { input: type({ orderId: 'string' }), output: type({ accepted: 'boolean' }) },
      async (_input, tx) => {
        await tx.step('reserve', async () => {
          effects += 1;
          return { reservationId: 'reservation-one' };
        }, {
          compensate: async () => { compensations += 1; },
        });
        throw new Error('checkout rejected');
      },
    );

    const firstFailure = await checkout({ orderId: 'one' }, { idempotencyKey: 'order-one' }).catch(error => error);
    expect(firstFailure).toBeInstanceOf(ApplicationSagaExecutionError);
    expect(firstFailure).toMatchObject({ code: 'SAGA_COMPENSATED' });
    disposeFirst();
    await firstStore.close();
    stores.splice(stores.indexOf(firstStore), 1);

    const replacementStore = createPostgresApplicationSagaStore({ databaseUrl, applicationId, deploymentId });
    stores.push(replacementStore);
    const replacement = createDurableApplicationSagaRuntime({ store: replacementStore, owner: 'worker-two' });
    const disposeReplacement = installApplicationSagaRuntimeResolver(() => replacement);
    try {
      await expect(checkout({ orderId: 'one' }, { idempotencyKey: 'order-one' }))
        .rejects.toMatchObject({ code: 'SAGA_COMPENSATED' });
      expect(effects).toBe(1);
      expect(compensations).toBe(1);
      await expect(replacementStore.inspect('checkout.postgres.v1:order-one')).resolves.toMatchObject({
        outcome: 'compensated',
        steps: [expect.objectContaining({ id: 'reserve', phase: 'compensated', compensationAttempts: 1 })],
      });
    } finally {
      disposeReplacement();
    }
  }, 20_000);

  test('fences concurrent and stale owners without rewriting the durable record', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const deploymentId = 'lease-fencing';
    const left = createPostgresApplicationSagaStore({ databaseUrl, applicationId, deploymentId });
    const right = createPostgresApplicationSagaStore({ databaseUrl, applicationId, deploymentId });
    stores.push(left, right);
    const initial = {
      schemaVersion: 'archimancy.sagaRecord/v1alpha1' as const,
      invocationId: 'lease.v1:one',
      saga: 'lease.v1',
      inputDigest: `sha256:${'1'.repeat(64)}` as const,
      definitionDigest: `sha256:${'2'.repeat(64)}` as const,
      outcome: 'running' as const,
      steps: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const claimed = await left.claim(initial, {
      owner: 'left',
      now: '2026-01-01T00:00:00.000Z',
      leaseSeconds: 30,
      retentionSeconds: 3600,
    });
    await expect(right.claim(initial, {
      owner: 'right',
      now: '2026-01-01T00:00:01.000Z',
      leaseSeconds: 30,
      retentionSeconds: 3600,
    })).rejects.toBeInstanceOf(PostgresApplicationSagaLeaseBusyError);
    const replacement = await right.claim(initial, {
      owner: 'right',
      now: '2026-01-01T00:00:31.000Z',
      leaseSeconds: 30,
      retentionSeconds: 3600,
    });
    expect(replacement.lease.epoch).toBeGreaterThan(claimed.lease.epoch);
    await expect(left.write({ ...initial, updatedAt: '2026-01-01T00:00:32.000Z' }, claimed.lease))
      .rejects.toBeInstanceOf(PostgresApplicationSagaLeaseLostError);
    await right.release(initial.invocationId, replacement.lease);
  }, 20_000);

  test('prunes committed and compensated runs past the retention window and keeps unfinished ones', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const deploymentId = 'retention';
    const store = createPostgresApplicationSagaStore({ databaseUrl, applicationId, deploymentId });
    stores.push(store);
    const record = (key: string, updatedAt: string) => ({
      schemaVersion: 'archimancy.sagaRecord/v1alpha1' as const,
      invocationId: `retained.v1:${key}`,
      saga: 'retained.v1',
      inputDigest: `sha256:${'1'.repeat(64)}` as const,
      definitionDigest: `sha256:${'2'.repeat(64)}` as const,
      outcome: 'running' as const,
      steps: [],
      updatedAt,
    });
    const claim = { owner: 'retention', leaseSeconds: 30, retentionSeconds: 3600 };
    // A lease is checked against the database clock, so the runs are claimed now and their records dated back.
    const now = new Date();
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
    const finish = async (key: string, outcome: 'committed' | 'compensated' | 'running', at: string) => {
      const initial = record(key, at);
      const { lease } = await store.claim(initial, { ...claim, now: now.toISOString() });
      if (outcome !== 'running') {
        await store.write({ ...initial, outcome, ...(outcome === 'committed' ? { output: { ok: true } } : {}) }, lease);
      }
      await store.release(initial.invocationId, lease);
    };
    await finish('old-committed', 'committed', ago(120));
    await finish('old-compensated', 'compensated', ago(120));
    await finish('old-running', 'running', ago(120));
    await finish('recent-committed', 'committed', ago(30));

    // A new run of the same Saga prunes what finished more than the one-hour window ago.
    const next = record('next', now.toISOString());
    const { lease } = await store.claim(next, { ...claim, now: now.toISOString() });
    await store.release(next.invocationId, lease);

    await expect(store.inspect('retained.v1:old-committed')).resolves.toBeUndefined();
    await expect(store.inspect('retained.v1:old-compensated')).resolves.toBeUndefined();
    await expect(store.inspect('retained.v1:old-running')).resolves.toMatchObject({ outcome: 'running' });
    await expect(store.inspect('retained.v1:recent-committed')).resolves.toMatchObject({ outcome: 'committed' });
  }, 20_000);

  test('refuses Saga calls with SAGA_SCHEMA_MISSING until the framework migration has run', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const admin = postgres(databaseUrl, { max: 1 });
    const name = `saga_unmigrated_${crypto.randomUUID().replaceAll('-', '')}`;
    await admin.unsafe(`CREATE DATABASE ${name}`);
    const url = new URL(databaseUrl);
    url.pathname = `/${name}`;
    const store = createPostgresApplicationSagaStore({ databaseUrl: url.toString(), applicationId, deploymentId: 'unmigrated' });
    try {
      // Before: the store created its own table at first use, outside the migration and its grants.
      await expect(store.inspect('missing.v1:one')).rejects.toThrow(/^SAGA_SCHEMA_MISSING: archimancy_saga_runs is not migrated/u);
      // A failed check is not remembered: the next call checks again.
      await expect(store.inspect('missing.v1:one')).rejects.toThrow(/^SAGA_SCHEMA_MISSING:/u);
    } finally {
      await store.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end({ timeout: 5 });
    }
  }, 20_000);
});
