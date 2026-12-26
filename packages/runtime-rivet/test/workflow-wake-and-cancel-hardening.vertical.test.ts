import { describe, expect, it, vi } from 'vitest';

const observedError = new Error('transient engine timeout during observe');
let observeImpl: (runId: string) => Promise<unknown> = async () => {
  throw observedError;
};
const cancelledRunIds: string[] = [];

vi.mock('../src/host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host.js')>();
  const mockClient = {
    applicationWorkflowRun: {
      get(key: string[]) {
        const runId = key[1] ?? '';
        return {
          async observe() {
            return await observeImpl(runId);
          },
          async resolve() {},
          async cancel() {
            cancelledRunIds.push(runId);
          },
        };
      },
    },
  };
  return {
    ...actual,
    acquireRivetClient: () => ({
      client: mockClient,
      async release() {},
    }),
  };
});

// static-import-exception: must import after vi.mock('../src/host.js') registers the mock client.
const { cancelRivetWorkflowChildActor } = await import('../src/host.js');
// static-import-exception: keep test imports grouped after vi.mock registration.
const { createRivetWorkflowRuntime } = await import('../src/workflow-runtime.js');
// static-import-exception: keep test imports grouped after vi.mock registration.
const { applicationWorkflowRunActor, recoverWorkflowWakeups } = await import('../src/workflow-run-actor.js');

describe('Rivet workflow wake recovery and cancellation hardening', () => {
  it('re-emits missed init, cancel, and unconsumed signal wakeups in onWake without touching terminal or expired runs', async () => {
    const sent: { name: string; body: unknown }[] = [];
    const queue = {
      async send(name: string, body: unknown) {
        sent.push({ name, body });
      },
    };
    const queries: string[] = [];
    const db = {
      async execute(query: string) {
        queries.push(query);
        if (query.includes('archimancy_wf_signals')) {
          return [{ signal_name: 'approval' }, { signal_name: 'resume' }];
        }
        return [];
      },
    };
    const baseRow = {
      contract: 'sample.workflow.v1',
      runId: 'run-1',
      workflowRevision: 'v1',
      phase: 'Admitted' as const,
      input: {},
      metadata: {},
      cancelled: false,
      admittedAt: '2026-01-01T00:00:00.000Z',
    };

    const vars1 = { cancelController: new AbortController() };
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, expiresAt: 2_000 }, 1_000))
      .toEqual(['__archimancy_init']);
    expect(sent).toEqual([{ name: '__archimancy_init', body: { kind: 'start' } }]);

    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, expiresAt: 1_000 }, 1_000))
      .toEqual([]);
    expect(sent).toEqual([]);

    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, startedAt: '2026-01-01T00:00:01.000Z' }, 1_000))
      .toEqual([]);

    const varsCancel = { cancelController: new AbortController() };
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, varsCancel, { ...baseRow, phase: 'Running', cancelled: true }, 1_000))
      .toEqual(['__archimancy_cancel']);
    expect(varsCancel.cancelController.signal.aborted).toBe(true);
    expect(sent).toEqual([{ name: '__archimancy_cancel', body: { cancelled: true } }]);

    sent.length = 0;
    const varsCancelledDone = { cancelController: new AbortController() };
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, varsCancelledDone, { ...baseRow, phase: 'Cancelled', cancelled: true }, 1_000))
      .toEqual([]);
    expect(varsCancelledDone.cancelController.signal.aborted).toBe(true);
    expect(sent).toEqual([]);

    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, phase: 'Running' }, 1_000))
      .toEqual(['__archimancy_signal', '__archimancy_signal']);
    expect(sent).toEqual([
      { name: '__archimancy_signal', body: { signal: 'approval' } },
      { name: '__archimancy_signal', body: { signal: 'resume' } },
    ]);
    expect(queries.some((q) => q.includes('WHERE consumed = 0'))).toBe(true);

    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, phase: 'Succeeded' }, 1_000))
      .toEqual([]);
    expect(sent).toEqual([]);
  });

  it('cancels only unsettled children in bounded parallel batches and tolerates failing children', async () => {
    const executedQueries: string[] = [];
    const cancelledChildren: string[] = [];
    const sentMessages: string[] = [];
    const cancelController = new AbortController();
    let maxInFlight = 0;
    let inFlight = 0;

    interface FakeDb {
      execute(query: string): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
    }

    const metaRow = {
      contract: 'sample.parent.v1',
      run_id: 'parent-1',
      workflow_revision: 'v1',
      phase: 'Running',
      input_json: '{}',
      metadata_json: '{}',
      progress_json: null,
      result_json: null,
      error_json: null,
      durable_error_json: null,
      cancelled: 0,
      scheduled_at: null,
      expires_at: null,
      admitted_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: null,
      continued_to_run_id: null,
    };

    const childrenTable = [
      { child_key: 'settled-1', contract: 'sample.child.v1', run_id: 'settled-run-1', settled: true },
      { child_key: 'settled-2', contract: 'sample.child.v1', run_id: 'settled-run-2', settled: true },
      { child_key: 'live-1', contract: 'sample.child.v1', run_id: 'live-run-1', settled: false },
      { child_key: 'live-2', contract: 'sample.child.v1', run_id: 'live-run-2', settled: false },
      { child_key: 'live-3', contract: 'sample.child.v1', run_id: 'live-run-3', settled: false },
    ];

    const fakeDb: FakeDb = {
      async execute(query: string) {
        executedQueries.push(query);
        if (query.includes('FROM archimancy_wf_meta')) return [metaRow];
        if (query.includes('FROM archimancy_wf_children')) {
          const rows = query.includes('archimancy_wf_children_settled')
            ? childrenTable.filter((row) => !row.settled)
            : childrenTable;
          return rows.map((row) => ({ contract: row.contract, run_id: row.run_id }));
        }
        return [];
      },
      async transaction<T>(fn: (db: FakeDb) => Promise<T>) {
        return await fn(fakeDb);
      },
    };

    const actorDef = applicationWorkflowRunActor({
      async execute() { return {}; },
      async startChild() {
        return { runId: 'c', admittedAt: '2026-01-01T00:00:00.000Z', alreadyExisted: false };
      },
      async observeChild() { return undefined; },
      async cancelChild(_contract, runId) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 25));
          cancelledChildren.push(runId);
          if (runId === 'live-run-2') {
            throw new Error('child actor evicted');
          }
        } finally {
          inFlight -= 1;
        }
      },
    });

    // typecast: accesses rivetkit actor config.actions.cancel directly for fast offline unit testing.
    const cancelAction = (actorDef as unknown as {
      config: { actions: { cancel: (c: unknown) => Promise<{ cancelled: boolean; childrenCancelled: number }> } };
    }).config.actions.cancel;

    const outcome = await cancelAction({
      actorId: 'parent-actor',
      db: fakeDb,
      vars: { cancelController, childCounter: 0, currentAttempt: 1 },
      queue: {
        async send(name: string) {
          sentMessages.push(name);
        },
      },
    });

    expect(outcome).toEqual({ cancelled: true, childrenCancelled: 3 });
    expect(cancelController.signal.aborted).toBe(true);
    expect(sentMessages).toEqual(['__archimancy_cancel']);
    expect(executedQueries.some((q) => q.includes('LEFT JOIN archimancy_wf_children_settled') && q.includes('IS NULL'))).toBe(true);
    expect(cancelledChildren.sort()).toEqual(['live-run-1', 'live-run-2', 'live-run-3']);
    // Confirms unsettled children were cancelled concurrently rather than sequentially.
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it('fast-paths missing/evicted child actors in cancelRivetWorkflowChildActor', async () => {
    const events: string[] = [];
    const notFoundError = Object.assign(new Error('Actor not found'), { code: 'actor_not_found' });
    const mockClient = {
      applicationWorkflowRun: {
        get() {
          return {
            async resolve() {
              events.push('resolve');
              throw notFoundError;
            },
            async cancel() {
              events.push('cancel');
            },
          };
        },
      },
    };
    // typecast: minimal RivetClient stub for child cancel fast-path test.
    await expect(cancelRivetWorkflowChildActor(mockClient as never, 'sample.child.v1', 'gone-1')).resolves.toBeUndefined();
    expect(events).toEqual(['resolve']);

    const boom = new Error('network unreachable');
    const failingClient = {
      applicationWorkflowRun: {
        get() {
          return {
            async resolve() {},
            async cancel() {
              throw boom;
            },
          };
        },
      },
    };
    // typecast: minimal RivetClient stub for non-not-found error propagation test.
    await expect(cancelRivetWorkflowChildActor(failingClient as never, 'sample.child.v1', 'err-1')).rejects.toThrow('network unreachable');
  });

  it('falls back to cancelling original runId on observe error and short-circuits terminal runs', async () => {
    cancelledRunIds.length = 0;
    observeImpl = async () => {
      throw observedError;
    };
    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://rivet.example.test:6420',
      namespace: 'sample-ns',
      pool: 'workflows',
    });
    const handle = await runtime.attach('sample.workflow.v1', 'run-orig', '2026-01-01T00:00:00.000Z');
    await expect(handle.cancel()).resolves.toBeUndefined();
    expect(cancelledRunIds).toEqual(['run-orig']);

    // Terminal run short-circuits cleanly without calling actor.cancel().
    for (const phase of ['Succeeded', 'Failed', 'Cancelled', 'TimedOut'] as const) {
      cancelledRunIds.length = 0;
      observeImpl = async () => ({
        contract: 'sample.workflow.v1',
        runId: 'run-orig',
        workflowRevision: 'v1',
        phase,
        admittedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:02.000Z',
      });
      await expect(handle.cancel()).resolves.toBeUndefined();
      expect(cancelledRunIds).toEqual([]);
    }

    // Running continuation cancels both original and continuation runIds.
    cancelledRunIds.length = 0;
    observeImpl = async (runId) =>
      runId === 'run-orig'
        ? {
            contract: 'sample.workflow.v1',
            runId: 'run-orig',
            workflowRevision: 'v1',
            phase: 'Succeeded',
            admittedAt: '2026-01-01T00:00:00.000Z',
            continuedToRunId: 'run-next',
          }
        : {
            contract: 'sample.workflow.v1',
            runId: 'run-next',
            workflowRevision: 'v1',
            phase: 'Running',
            admittedAt: '2026-01-01T00:00:01.000Z',
          };
    await expect(handle.cancel()).resolves.toBeUndefined();
    expect(cancelledRunIds).toEqual(['run-orig', 'run-next']);

    await runtime.close();
  });
});
