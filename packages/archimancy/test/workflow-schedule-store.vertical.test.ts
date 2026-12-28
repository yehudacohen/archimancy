import { describe, expect, it } from 'vitest';
import {
  type ApplicationWorkflowInvocationMetadata,
  type ApplicationWorkflowRuntime,
  type ApplicationWorkflowScheduleSql,
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
  applicationWorkflowTelemetryMetadata,
  authenticateApplicationWorkflowInvocation,
  createMemoryWorkflowScheduleStore,
  createPostgresWorkflowScheduleStore,
  deserializeWorkflowScheduleMetadata,
  rehydrateDurableWorkflowSchedules,
  serializeWorkflowScheduleMetadata,
  withDurableWorkflowScheduleRegistry,
} from '../src/workflow-runtime.js';

const testSecret = 'neutral-workflow-schedule-test-secret-with-at-least-32-chars';

describe('provider-neutral durable workflow schedule registry', () => {
  it('round-trips symbol-keyed authority metadata alongside plain fields', () => {
    const causalPrincipal = {
      id: 'principal:operator-1',
      identity: {
        id: 'identity:operator-1',
        kind: 'human' as const,
        issuer: 'archimancy://neutral-app',
        subject: 'operator-1',
      },
      grantIds: ['grant-1'],
    };
    const input = { targetId: 'item-42' };
    const signed = authenticateApplicationWorkflowInvocation({
      application: 'neutral-app',
      contract: 'neutral.sync.v1',
      input,
      secret: testSecret,
      metadata: {
        idempotencyKey: 'evt-1:neutral.sync.v1',
        tenant: 'tenant-a',
        correlationId: 'corr-1',
        causationId: 'evt-1',
        traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
        priority: 'high',
        trustedContext: {
          values: { principalScope: 'scope-a' },
          digest: 'a'.repeat(64),
          changeScopes: { item: 'scope-a' },
        },
        [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal,
        [applicationWorkflowProviderAdmissionMetadata]: 'adm-1',
      },
    });

    const serialized = serializeWorkflowScheduleMetadata(signed);
    expect(serialized.idempotencyKey).toBe('evt-1:neutral.sync.v1');
    expect(serialized.causalPrincipal).toEqual(causalPrincipal);
    expect(serialized.deliveryProof).toBe(signed[applicationWorkflowDeliveryProofMetadata]);
    expect(serialized.providerAdmission).toBe('adm-1');

    const roundTripped = deserializeWorkflowScheduleMetadata(JSON.parse(JSON.stringify(serialized)));
    expect(roundTripped).toBeDefined();
    expect(roundTripped?.idempotencyKey).toBe('evt-1:neutral.sync.v1');
    expect(roundTripped?.tenant).toBe('tenant-a');
    expect(roundTripped?.correlationId).toBe('corr-1');
    expect(roundTripped?.causationId).toBe('evt-1');
    expect(roundTripped?.priority).toBe('high');
    expect(roundTripped?.trustedContext).toEqual({
      values: { principalScope: 'scope-a' },
      digest: 'a'.repeat(64),
      changeScopes: { item: 'scope-a' },
    });
    expect(roundTripped?.[applicationWorkflowCausalPrincipalMetadata]).toEqual(causalPrincipal);
    expect(roundTripped?.[applicationWorkflowDeliveryProofMetadata]).toBe(
      signed[applicationWorkflowDeliveryProofMetadata],
    );
    expect(roundTripped?.[applicationWorkflowProviderAdmissionMetadata]).toBe('adm-1');
    expect(roundTripped?.[applicationWorkflowTelemetryMetadata]).toBeUndefined();
    expect(deserializeWorkflowScheduleMetadata({})).toBeUndefined();
    expect(deserializeWorkflowScheduleMetadata(null)).toBeUndefined();
  });

  it('persists reconciled schedules with monotonic fencing and rehydrates active schedules into a fresh runtime', async () => {
    const store = createMemoryWorkflowScheduleStore('neutral-app');
    const engine1Calls: string[] = [];
    const engine1: ApplicationWorkflowRuntime = {
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach() { throw new Error('unused'); },
      async schedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
      async reconcileSchedule(contract, schedule) {
        engine1Calls.push(`${contract}:${schedule.id}:${schedule.revision}:${schedule.enabled}`);
        if (schedule.fencingRevision === 1 && schedule.id === 'sched-alpha') {
          return { id: schedule.id, revision: 'rev-2', fencingRevision: 2, state: 'stale' };
        }
        return {
          id: schedule.id,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
          state: schedule.enabled ? 'created' : 'removed',
          providerId: `${contract}:${schedule.id}`,
        };
      },
    };

    const wrapped = withDurableWorkflowScheduleRegistry(engine1, {
      applicationId: 'neutral-app',
      store,
    });

    const signedAlpha = authenticateApplicationWorkflowInvocation({
      application: 'neutral-app',
      contract: 'neutral.alpha.v1',
      input: { slot: 1 },
      secret: testSecret,
      metadata: {
        idempotencyKey: 'evt-alpha',
        trustedContext: { values: { scope: 'alpha' }, digest: 'b'.repeat(64) },
      },
    });

    await wrapped.reconcileSchedule('neutral.alpha.v1', {
      id: 'sched-alpha',
      expression: '*/5 * * * *',
      revision: 'rev-2',
      fencingRevision: 2,
      enabled: true,
      input: { slot: 1 },
    }, signedAlpha);

    // Stale lower fencingRevision must not overwrite the newer schedule in the durable store.
    const staleResult = await wrapped.reconcileSchedule('neutral.alpha.v1', {
      id: 'sched-alpha',
      expression: '0 * * * *',
      revision: 'rev-1',
      fencingRevision: 1,
      enabled: false,
      input: { slot: 0 },
    });
    expect(staleResult.state).toBe('stale');

    // A second schedule disabled cleanly is tombstoned and must not rehydrate.
    await wrapped.reconcileSchedule('neutral.alpha.v1', {
      id: 'sched-retired',
      expression: '*/10 * * * *',
      revision: 'rev-1',
      fencingRevision: 1,
      enabled: true,
      input: { slot: 2 },
    });
    await wrapped.reconcileSchedule('neutral.alpha.v1', {
      id: 'sched-retired',
      expression: '*/10 * * * *',
      revision: 'rev-2',
      fencingRevision: 2,
      enabled: false,
      input: { slot: 2 },
    });

    // A schedule for a different contract must stay isolated to its owning worker pool.
    await wrapped.reconcileSchedule('neutral.beta.v1', {
      id: 'sched-beta',
      expression: '*/15 * * * *',
      revision: 'rev-1',
      fencingRevision: 1,
      enabled: true,
      input: { slot: 9 },
    });

    // Rehydrate only `neutral.alpha.v1` into a brand-new target engine.
    const rehydratedCalls: Array<{
      readonly contract: string;
      readonly id: string;
      readonly revision: string;
      readonly metadata: ApplicationWorkflowInvocationMetadata | undefined;
    }> = [];
    const seen = new Set<string>();
    const engine2: Pick<ApplicationWorkflowRuntime, 'reconcileSchedule'> = {
      async reconcileSchedule(contract, schedule, metadata) {
        rehydratedCalls.push({ contract, id: schedule.id, revision: schedule.revision, metadata });
        const key = `${contract}:${schedule.id}:${schedule.revision}`;
        const already = seen.has(key);
        seen.add(key);
        return {
          id: schedule.id,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
          state: already ? 'unchanged' : 'created',
        };
      },
    };

    const firstPass = await rehydrateDurableWorkflowSchedules({
      runtime: engine2,
      store,
      contracts: ['neutral.alpha.v1'],
    });
    expect(firstPass).toEqual({ total: 1, rehydrated: 1, unchanged: 0, stale: 0 });
    expect(rehydratedCalls).toHaveLength(1);
    expect(rehydratedCalls[0]?.id).toBe('sched-alpha');
    expect(rehydratedCalls[0]?.revision).toBe('rev-2');
    expect(rehydratedCalls[0]?.metadata?.[applicationWorkflowDeliveryProofMetadata]).toBe(
      signedAlpha[applicationWorkflowDeliveryProofMetadata],
    );
    expect(rehydratedCalls[0]?.metadata?.trustedContext).toEqual(signedAlpha.trustedContext);

    const secondPass = await rehydrateDurableWorkflowSchedules({
      runtime: engine2,
      store,
      contracts: ['neutral.alpha.v1'],
    });
    expect(secondPass).toEqual({ total: 1, rehydrated: 0, unchanged: 1, stale: 0 });
  });

  it('degrades safely when archimancy_workflow_schedules is not yet migrated and activates once present', async () => {
    let tableExists = false;
    const executed: Array<{ readonly sql: string; readonly params: readonly unknown[] | undefined }> = [];
    const missingTables: string[] = [];

    const fakeSql: ApplicationWorkflowScheduleSql = {
      async unsafe(query, params) {
        executed.push({ sql: query, params });
        if (query.includes('to_regclass') || query.includes('pg_catalog.pg_class')) {
          return tableExists ? [{ name: 'archimancy_workflow_schedules', present: true }] : [];
        }
        if (query.startsWith('SELECT contract, schedule_id')) {
          return [{
            contract: 'neutral.alpha.v1',
            schedule_id: 'sched-1',
            expression: '*/5 * * * *',
            revision: 'rev-1',
            fencing_revision: '3',
            enabled: true,
            input: { item: 'x' },
            metadata: { idempotencyKey: 'k-1', deliveryProof: 'proof-1' },
          }];
        }
        return [];
      },
    };

    const store = createPostgresWorkflowScheduleStore({
      sql: fakeSql,
      applicationId: 'neutral-app',
      onSchemaMissing: (table) => missingTables.push(table),
    });

    // Before migration: no crash, warns once, skips writes & returns empty list.
    await store.record({
      applicationId: 'neutral-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'sched-1',
      expression: '*/5 * * * *',
      revision: 'rev-1',
      fencingRevision: 3,
      enabled: true,
      input: { item: 'x' },
      metadata: { idempotencyKey: 'k-1', deliveryProof: 'proof-1' },
    });
    expect(await store.listActiveForContracts(['neutral.alpha.v1'])).toEqual([]);
    expect(missingTables).toEqual(['archimancy_workflow_schedules']);
    expect(executed.some((entry) => entry.sql.startsWith('INSERT INTO'))).toBe(false);

    // After migration completes: writes and reads activate cleanly.
    tableExists = true;
    await store.record({
      applicationId: 'neutral-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'sched-1',
      expression: '*/5 * * * *',
      revision: 'rev-1',
      fencingRevision: 3,
      enabled: true,
      input: { item: 'x' },
      metadata: { idempotencyKey: 'k-1', deliveryProof: 'proof-1' },
    });
    expect(executed.some((entry) => entry.sql.includes('INSERT INTO archimancy_workflow_schedules'))).toBe(true);
    expect(executed.some((entry) => entry.sql.includes('fencing_revision >= archimancy_workflow_schedules.fencing_revision'))).toBe(true);

    const active = await store.listActiveForContracts(['neutral.alpha.v1']);
    expect(active).toEqual([{
      applicationId: 'neutral-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'sched-1',
      expression: '*/5 * * * *',
      revision: 'rev-1',
      fencingRevision: 3,
      enabled: true,
      input: { item: 'x' },
      metadata: { idempotencyKey: 'k-1', deliveryProof: 'proof-1' },
    }]);

    // listForContracts queries both enabled and disabled rows without `enabled = true`.
    executed.length = 0;
    const allRows = await store.listForContracts?.(['neutral.alpha.v1']);
    expect(allRows).toHaveLength(1);
    const allQuery = executed.find((entry) => entry.sql.startsWith('SELECT contract, schedule_id'))?.sql ?? '';
    expect(allQuery).not.toContain('enabled = true');
  });

  it('prunes orphaned active schedules while preserving active rows, unrelated contracts, and fencing', async () => {
    const store = createMemoryWorkflowScheduleStore('neutral-app');
    await store.record({
      applicationId: 'neutral-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'keep-active',
      expression: '*/5 * * * *',
      revision: 'rev-keep',
      fencingRevision: 2,
      enabled: true,
      input: { item: 'keep' },
      metadata: {},
    });
    await store.record({
      applicationId: 'neutral-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'persisted-disabled',
      expression: '*/10 * * * *',
      revision: 'rev-off',
      fencingRevision: 4,
      enabled: false,
      input: { item: 'off' },
      metadata: {},
    });

    const reconciled: { contract: string; id: string; enabled: boolean; revision: string; fencingRevision?: number }[] = [];
    const listCalls: string[][] = [];
    const runtime: ApplicationWorkflowRuntime = {
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach() { throw new Error('unused'); },
      async schedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
      async listSchedules(contracts) {
        listCalls.push([...contracts]);
        return [
          { contract: 'neutral.alpha.v1', id: 'keep-active', revision: 'rev-keep', fencingRevision: 2, enabled: true },
          { contract: 'neutral.alpha.v1', id: 'orphan-deleted', revision: 'rev-old', fencingRevision: 5, enabled: true },
          { contract: 'neutral.alpha.v1', id: 'orphan-already-off', revision: 'rev-off2', fencingRevision: 1, enabled: false },
          { contract: 'neutral.alpha.v1', id: 'orphan-raced', revision: 'rev-race', fencingRevision: 7, enabled: true },
          { contract: 'neutral.alpha.v1', id: 'persisted-disabled', revision: 'rev-off', fencingRevision: 4, enabled: true },
          { contract: 'neutral.other.v1', id: 'unrelated-active', revision: 'rev-other', fencingRevision: 1, enabled: true },
        ];
      },
      async reconcileSchedule(contract, schedule) {
        reconciled.push({
          contract,
          id: schedule.id,
          enabled: schedule.enabled,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
        });
        if (schedule.id === 'orphan-raced') {
          return { id: schedule.id, revision: 'rev-newer', fencingRevision: 8, state: 'stale' };
        }
        return {
          id: schedule.id,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
          state: schedule.enabled ? 'unchanged' : 'removed',
        };
      },
    };

    // Default behavior (flags omitted) never calls listSchedules and returns legacy summary shape.
    const defaultSummary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store,
      contracts: ['neutral.alpha.v1'],
    });
    expect(defaultSummary).toEqual({ total: 1, rehydrated: 0, unchanged: 1, stale: 0 });
    expect(listCalls).toEqual([]);
    expect(reconciled).toEqual([{ contract: 'neutral.alpha.v1', id: 'keep-active', enabled: true, revision: 'rev-keep', fencingRevision: 2 }]);

    // With syncDisabled + pruneOrphans: replays disabled row once, prunes orphan-deleted, surfaces orphan-raced as stale, ignores unrelated contract.
    reconciled.length = 0;
    const prunedSummary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store,
      contracts: ['neutral.alpha.v1'],
      syncDisabled: true,
      pruneOrphans: true,
    });
    expect(prunedSummary).toEqual({
      total: 1,
      rehydrated: 0,
      unchanged: 1,
      stale: 1,
      disabled: 1,
      pruned: 1,
    });
    expect(listCalls).toEqual([['neutral.alpha.v1']]);
    expect(reconciled).toEqual([
      { contract: 'neutral.alpha.v1', id: 'keep-active', enabled: true, revision: 'rev-keep', fencingRevision: 2 },
      { contract: 'neutral.alpha.v1', id: 'persisted-disabled', enabled: false, revision: 'rev-off', fencingRevision: 4 },
      { contract: 'neutral.alpha.v1', id: 'orphan-deleted', enabled: false, revision: 'rev-old:orphan-pruned', fencingRevision: 5 },
      { contract: 'neutral.alpha.v1', id: 'orphan-raced', enabled: false, revision: 'rev-race:orphan-pruned', fencingRevision: 7 },
    ]);

    // When store has 0 active rows (e.g. post-restore/cleanup), pruneOrphans still executes instead of returning early!
    const emptyStore = createMemoryWorkflowScheduleStore('neutral-app');
    reconciled.length = 0;
    const emptySummary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store: emptyStore,
      contracts: ['neutral.alpha.v1'],
      pruneOrphans: true,
      listSchedules: async () => [
        { contract: 'neutral.alpha.v1', id: 'ghost-after-restore', revision: 'rev-g', fencingRevision: 2, enabled: true },
        { contract: 'neutral.other.v1', id: 'other-contract', revision: 'rev-o', enabled: true },
      ],
    });
    expect(emptySummary).toEqual({ total: 0, rehydrated: 0, unchanged: 0, stale: 0, pruned: 1 });
    expect(reconciled).toEqual([
      { contract: 'neutral.alpha.v1', id: 'ghost-after-restore', enabled: false, revision: 'rev-g:orphan-pruned', fencingRevision: 2 },
    ]);

    // Without a listSchedules hook, pruneOrphans degrades safely with pruned: 0.
    const runtimeWithoutList: Pick<ApplicationWorkflowRuntime, 'reconcileSchedule'> = {
      reconcileSchedule: runtime.reconcileSchedule.bind(runtime),
    };
    const noListSummary = await rehydrateDurableWorkflowSchedules({
      runtime: runtimeWithoutList,
      store: emptyStore,
      contracts: ['neutral.alpha.v1'],
      pruneOrphans: true,
    });
    expect(noListSummary).toEqual({ total: 0, rehydrated: 0, unchanged: 0, stale: 0, pruned: 0 });
  });

  it('skips orphan pruning completely when the Postgres schedule table is absent', async () => {
    const missingWarnings: string[] = [];
    const fakeSql: ApplicationWorkflowScheduleSql = {
      async unsafe() {
        return [];
      },
    };
    const store = createPostgresWorkflowScheduleStore({
      sql: fakeSql,
      applicationId: 'neutral-app',
      onSchemaMissing: (table) => missingWarnings.push(table),
    });

    let listCalled = false;
    const disabledCalls: string[] = [];
    const runtime: ApplicationWorkflowRuntime = {
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach() { throw new Error('unused'); },
      async schedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
      async listSchedules() {
        listCalled = true;
        return [
          { contract: 'neutral.alpha.v1', id: 'existing-live-schedule', revision: 'rev-1', enabled: true },
        ];
      },
      async reconcileSchedule(contract, schedule) {
        disabledCalls.push(`${contract}:${schedule.id}:${schedule.enabled}`);
        return { id: schedule.id, revision: schedule.revision, state: 'removed' };
      },
    };

    const summary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store,
      contracts: ['neutral.alpha.v1'],
      pruneOrphans: true,
    });
    expect(summary).toEqual({
      total: 0,
      rehydrated: 0,
      unchanged: 0,
      stale: 0,
      pruned: 0,
      pruneSkippedReason: 'store-unavailable',
    });
    expect(missingWarnings).toEqual(['archimancy_workflow_schedules']);
    expect(listCalled).toBe(false);
    expect(disabledCalls).toEqual([]);
  });

  it('does not prune schedules created concurrently during listSchedules or prune', async () => {
    const store = createMemoryWorkflowScheduleStore('neutral-app');
    const reconciled: { id: string; enabled: boolean }[] = [];
    const runtime: ApplicationWorkflowRuntime = {
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach() { throw new Error('unused'); },
      async schedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
      async listSchedules() {
        // Simulate a concurrent schedule creation finishing between initial read and listSchedules().
        await store.record({
          applicationId: 'neutral-app',
          contract: 'neutral.alpha.v1',
          scheduleId: 'created-during-list',
          expression: '*/5 * * * *',
          revision: 'rev-new',
          fencingRevision: 1,
          enabled: true,
          input: {},
          metadata: {},
        });
        return [
          { contract: 'neutral.alpha.v1', id: 'created-during-list', revision: 'rev-new', fencingRevision: 1, enabled: true },
          { contract: 'neutral.alpha.v1', id: 'real-orphan', revision: 'rev-old', fencingRevision: 2, enabled: true },
          { contract: 'neutral.alpha.v1', id: 'created-during-prune', revision: 'rev-race', fencingRevision: 1, enabled: true },
        ];
      },
      async reconcileSchedule(_contract, schedule) {
        reconciled.push({ id: schedule.id, enabled: schedule.enabled });
        if (schedule.id === 'real-orphan') {
          // Simulate another schedule being persisted while pruning an earlier orphan.
          await store.record({
            applicationId: 'neutral-app',
            contract: 'neutral.alpha.v1',
            scheduleId: 'created-during-prune',
            expression: '*/5 * * * *',
            revision: 'rev-race',
            fencingRevision: 1,
            enabled: true,
            input: {},
            metadata: {},
          });
        }
        return {
          id: schedule.id,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
          state: schedule.enabled ? 'unchanged' : 'removed',
        };
      },
    };

    const summary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store,
      contracts: ['neutral.alpha.v1'],
      concurrency: 1,
      pruneOrphans: true,
    });
    expect(summary).toEqual({ total: 0, rehydrated: 0, unchanged: 0, stale: 0, pruned: 1 });
    expect(reconciled).toEqual([{ id: 'real-orphan', enabled: false }]);
  });

  it('rehydrates schedules with bounded concurrency, rejects invalid concurrency, and stops launching after an error', async () => {
    const store = createMemoryWorkflowScheduleStore('neutral-app');
    for (let i = 0; i < 24; i += 1) {
      await store.record({
        applicationId: 'neutral-app',
        contract: 'neutral.alpha.v1',
        scheduleId: `sched-${String(i).padStart(2, '0')}`,
        expression: '*/5 * * * *',
        revision: `rev-${i}`,
        fencingRevision: 1,
        enabled: true,
        input: { i },
        metadata: {},
      });
    }

    for (const badConcurrency of [0, -1, 1.5, Number.NaN]) {
      await expect(
        rehydrateDurableWorkflowSchedules({
          runtime: {
            reconcileSchedule: async (_contract, spec) => ({ id: spec.id, revision: spec.revision, state: 'created' }),
          },
          store,
          contracts: ['neutral.alpha.v1'],
          concurrency: badConcurrency,
        }),
      ).rejects.toThrow(/concurrency/u);
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const seen: string[] = [];
    const summary = await rehydrateDurableWorkflowSchedules({
      runtime: {
        reconcileSchedule: async (_contract, spec) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 15));
          seen.push(spec.id);
          inFlight -= 1;
          return { id: spec.id, revision: spec.revision, state: 'created' };
        },
      },
      store,
      contracts: ['neutral.alpha.v1'],
      concurrency: 4,
    });
    expect(summary).toEqual({ total: 24, rehydrated: 24, unchanged: 0, stale: 0 });
    expect(seen).toHaveLength(24);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);

    // Fail-closed: error stops launching remaining schedules and waits for in-flight work to settle.
    let started = 0;
    let activeOnThrow = 0;
    await expect(
      rehydrateDurableWorkflowSchedules({
        runtime: {
          reconcileSchedule: async (_contract, spec) => {
            started += 1;
            activeOnThrow += 1;
            await new Promise((resolve) => setTimeout(resolve, 10));
            activeOnThrow -= 1;
            if (spec.id === 'sched-01') {
              throw new Error('boom-schedule-rehydration');
            }
            return { id: spec.id, revision: spec.revision, state: 'created' };
          },
        },
        store,
        contracts: ['neutral.alpha.v1'],
        concurrency: 3,
      }),
    ).rejects.toThrow('boom-schedule-rehydration');
    expect(started).toBeLessThan(24);
    expect(activeOnThrow).toBe(0);
  });
});
