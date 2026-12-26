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
const { createRivetWorkflowTaskSlots } = await import('../src/task-slots.js');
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
          return [
            { signal_name: 'approval', max_seq: 1 },
            { signal_name: 'resume', max_seq: 2 },
          ];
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
      initQueued: false,
      cancelQueued: false,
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
    expect(queries.some((q) => q.includes('WHERE consumed = 0 AND wake_sent = 0') && q.includes('MAX(seq)'))).toBe(true);
    expect(queries.some((q) => q.includes('UPDATE archimancy_wf_meta SET init_queued = 1 WHERE id = 1'))).toBe(true);
    expect(queries.some((q) => q.includes('UPDATE archimancy_wf_meta SET cancel_queued = 1 WHERE id = 1'))).toBe(true);
    expect(queries.some((q) => q.includes('UPDATE archimancy_wf_signals SET wake_sent = 1 WHERE signal_name = ? AND seq <= ? AND wake_sent = 0'))).toBe(true);

    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, vars1, { ...baseRow, phase: 'Succeeded' }, 1_000))
      .toEqual([]);
    expect(sent).toEqual([]);
  });

  it('persists SQLite confirmation flags so wake recovery never duplicates across sleep/wake cycles', async () => {
    const sent: { name: string; body: unknown }[] = [];
    const queue = {
      async send(name: string, body: unknown) {
        sent.push({ name, body });
      },
    };
    const metaState = {
      initQueued: false,
      cancelQueued: false,
    };
    const signals: { seq: number; signal_name: string; consumed: number; wake_sent: number }[] = [
      { seq: 1, signal_name: 'approval', consumed: 0, wake_sent: 0 },
      { seq: 2, signal_name: 'resume', consumed: 0, wake_sent: 0 },
    ];
    const db = {
      async execute(query: string, ...args: unknown[]) {
        if (query.startsWith('UPDATE archimancy_wf_meta SET init_queued = 1')) {
          metaState.initQueued = true;
          return [];
        }
        if (query.startsWith('UPDATE archimancy_wf_meta SET cancel_queued = 1')) {
          metaState.cancelQueued = true;
          return [];
        }
        if (query.includes('FROM archimancy_wf_signals WHERE consumed = 0 AND wake_sent = 0')) {
          const grouped = new Map<string, number>();
          for (const row of signals) {
            if (row.consumed === 0 && row.wake_sent === 0) {
              grouped.set(row.signal_name, Math.max(grouped.get(row.signal_name) ?? 0, row.seq));
            }
          }
          return [...grouped.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([signal_name, max_seq]) => ({ signal_name, max_seq }));
        }
        if (query.startsWith('UPDATE archimancy_wf_signals SET wake_sent = 1')) {
          const [signalName, maxSeq] = args;
          for (const row of signals) {
            if (row.signal_name === signalName && row.seq <= Number(maxSeq) && row.wake_sent === 0) {
              row.wake_sent = 1;
            }
          }
          return [];
        }
        return [];
      },
    };
    const baseRow = () => ({
      contract: 'sample.workflow.v1',
      runId: 'run-durable-dedup',
      workflowRevision: 'v1',
      phase: 'Admitted' as const,
      input: {},
      metadata: {},
      cancelled: false,
      initQueued: metaState.initQueued,
      cancelQueued: metaState.cancelQueued,
      admittedAt: '2026-01-01T00:00:00.000Z',
    });

    // Normal path with flags already persisted emits zero wakeups across fresh incarnations.
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), initQueued: true }, 2_500))
      .toEqual([]);
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running', cancelled: true, cancelQueued: true }, 2_500))
      .toEqual([]);

    // Future scheduledAt must not emit __archimancy_init or set init_queued before due time.
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), scheduledAt: 2_000 }, 1_000))
      .toEqual([]);
    expect(metaState.initQueued).toBe(false);

    // Once due, init is emitted once, persisted in SQLite, and suppressed across simulated sleep/wake cycles.
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), scheduledAt: 2_000 }, 2_000))
      .toEqual(['__archimancy_init']);
    expect(metaState.initQueued).toBe(true);
    for (let wake = 0; wake < 5; wake += 1) {
      // typecast: minimal RawAccess stub for unit verification.
      expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), scheduledAt: 2_000 }, 2_500 + wake))
        .toEqual([]);
    }

    // Cancel wakeup is emitted once, persisted in SQLite, and suppressed across fresh incarnations while aborting cancelController.
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running', cancelled: true }, 2_500))
      .toEqual(['__archimancy_cancel']);
    expect(metaState.cancelQueued).toBe(true);
    const wokenAfterCancel = { cancelController: new AbortController() };
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, wokenAfterCancel, { ...baseRow(), phase: 'Running', cancelled: true }, 3_000))
      .toEqual([]);
    expect(wokenAfterCancel.cancelController.signal.aborted).toBe(true);

    // Unsent signals emit once, persist wake_sent = 1, and emit zero across repeated sleep/wake cycles.
    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running' }, 3_000))
      .toEqual(['__archimancy_signal', '__archimancy_signal']);
    expect(signals.every((row) => row.wake_sent === 1)).toBe(true);
    for (let wake = 0; wake < 5; wake += 1) {
      // typecast: minimal RawAccess stub for unit verification.
      expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running' }, 3_100 + wake))
        .toEqual([]);
    }

    // A new unsent signal recovers once while already-sent unconsumed rows stay quiet.
    signals.push({ seq: 3, signal_name: 'approval', consumed: 0, wake_sent: 0 });
    sent.length = 0;
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running' }, 3_200))
      .toEqual(['__archimancy_signal']);
    expect(sent).toEqual([{ name: '__archimancy_signal', body: { signal: 'approval' } }]);
    expect(signals.every((row) => row.wake_sent === 1)).toBe(true);
    // typecast: minimal RawAccess stub for unit verification.
    expect(await recoverWorkflowWakeups(db as never, queue, { cancelController: new AbortController() }, { ...baseRow(), phase: 'Running' }, 3_300))
      .toEqual([]);
  });

  it('marks init_queued, wake_sent, and cancel_queued strictly after queue.send resolves', async () => {
    const events: string[] = [];
    let shouldFailSend = true;
    const metaRow = {
      contract: 'sample.parent.v1',
      run_id: 'parent-flags',
      workflow_revision: 'v1',
      phase: 'Running',
      input_json: '{}',
      metadata_json: '{}',
      progress_json: null,
      result_json: null,
      error_json: null,
      durable_error_json: null,
      cancelled: 0,
      init_queued: 0,
      cancel_queued: 0,
      scheduled_at: null,
      expires_at: null,
      admitted_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: null,
      continued_to_run_id: null,
    };
    interface FakeDb {
      execute(query: string, ...args: unknown[]): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
    }
    const fakeDb: FakeDb = {
      async execute(query: string, ...args: unknown[]) {
        if (query.includes('INSERT INTO archimancy_wf_meta')) {
          events.push('insert-meta');
          return [];
        }
        if (query.includes('INSERT INTO archimancy_wf_signals')) {
          events.push('insert-signal');
          return [];
        }
        if (query.includes('SELECT MAX(seq) AS max_seq FROM archimancy_wf_signals')) {
          return [{ max_seq: 7 }];
        }
        if (query.startsWith('UPDATE archimancy_wf_meta SET init_queued = 1')) {
          events.push('mark-init-queued');
          return [];
        }
        if (query.startsWith('UPDATE archimancy_wf_meta SET cancel_queued = 1')) {
          events.push('mark-cancel-queued');
          return [];
        }
        if (query.startsWith('UPDATE archimancy_wf_signals SET wake_sent = 1')) {
          events.push(`mark-wake-sent:${String(args[0])}:${String(args[1])}`);
          return [];
        }
        if (query.includes('FROM archimancy_wf_meta')) {
          return query.includes('INSERT') ? [] : [metaRow];
        }
        if (query.includes('FROM archimancy_wf_children')) return [];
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
      async cancelChild() {},
    });
    // typecast: accesses rivetkit actor config.actions directly for fast offline unit testing.
    const actions = (actorDef as unknown as {
      config: {
        actions: {
          startRun: (c: unknown, req: unknown) => Promise<unknown>;
          sendSignal: (c: unknown, req: unknown) => Promise<unknown>;
          cancel: (c: unknown) => Promise<unknown>;
        };
      };
    }).config.actions;
    const ctx = {
      actorId: 'flags-actor',
      db: fakeDb,
      vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
      queue: {
        async send(name: string) {
          events.push(`send:${name}`);
          if (shouldFailSend) throw new Error('queue unavailable');
        },
      },
    };

    // When queue.send fails, wake_sent must stay unset so onWake recovers.
    await expect(actions.sendSignal(ctx, { signal: 'approval', payload: {} })).rejects.toThrow('queue unavailable');
    expect(events).toEqual(['insert-signal', 'send:__archimancy_signal']);

    // When queue.send succeeds, wake_sent is set strictly after send for seq <= insertedSeq.
    shouldFailSend = false;
    events.length = 0;
    await actions.sendSignal(ctx, { signal: 'approval', payload: {} });
    expect(events).toEqual(['insert-signal', 'send:__archimancy_signal', 'mark-wake-sent:approval:7']);

    // startRun marks init_queued strictly after __archimancy_init is sent.
    events.length = 0;
    const emptyMetaDb: FakeDb = {
      async execute(query: string, ...args: unknown[]) {
        if (query.includes('FROM archimancy_wf_meta')) return [];
        return await fakeDb.execute(query, ...args);
      },
      async transaction<T>(fn: (db: FakeDb) => Promise<T>) {
        return await fn(emptyMetaDb);
      },
    };
    await actions.startRun({ ...ctx, db: emptyMetaDb }, { contract: 'sample.parent.v1', runId: 'run-new', input: {} });
    expect(events).toEqual(['insert-meta', 'send:__archimancy_init', 'mark-init-queued']);

    // cancel marks cancel_queued strictly after __archimancy_cancel is sent.
    events.length = 0;
    await actions.cancel(ctx);
    expect(events).toEqual(['send:__archimancy_cancel', 'mark-cancel-queued']);
  });

  it('bounds total child cancellation wall-clock time and logs deferred children', async () => {
    const metaRow = {
      contract: 'sample.parent.v1',
      run_id: 'parent-budget',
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
    const childrenTable = Array.from({ length: 24 }, (_, idx) => ({
      contract: 'sample.child.v1',
      run_id: `slow-child-${idx + 1}`,
    }));
    interface FakeDb {
      execute(query: string): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
    }
    const fakeDb: FakeDb = {
      async execute(query: string) {
        if (query.includes('FROM archimancy_wf_meta')) return [metaRow];
        if (query.includes('FROM archimancy_wf_children')) return childrenTable;
        return [];
      },
      async transaction<T>(fn: (db: FakeDb) => Promise<T>) {
        return await fn(fakeDb);
      },
    };
    const callbacks = {
      async execute() { return {}; },
      async startChild() {
        return { runId: 'c', admittedAt: '2026-01-01T00:00:00.000Z', alreadyExisted: false };
      },
      async observeChild() { return undefined; },
      async cancelChild() {},
    };

    expect(() => applicationWorkflowRunActor(callbacks, { cancelPerChildTimeoutMs: 0 })).toThrow(/positive integer/u);
    expect(() => applicationWorkflowRunActor(callbacks, { cancelTotalTimeoutMs: 0 })).toThrow(/positive integer/u);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let virtualNowMs = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => virtualNowMs);
    let cancelCalls = 0;
    try {
      const deterministicCallbacks = {
        ...callbacks,
        async cancelChild() {
          cancelCalls += 1;
          // Advance the clock once per batch of 8 so batch 2 exhausts the 100ms budget deterministically.
          if (cancelCalls === 1) virtualNowMs += 60;
          if (cancelCalls === 9) virtualNowMs += 45;
        },
      };
      const actorDef = applicationWorkflowRunActor(deterministicCallbacks, {
        cancelPerChildTimeoutMs: 60,
        cancelTotalTimeoutMs: 100,
      });
      // typecast: accesses rivetkit actor config.actions.cancel directly for fast offline unit testing.
      const cancelAction = (actorDef as unknown as {
        config: { actions: { cancel: (c: unknown) => Promise<{ cancelled: boolean; childrenCancelled: number }> } };
      }).config.actions.cancel;

      const outcome = await cancelAction({
        actorId: 'parent-budget-actor',
        db: fakeDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        queue: { async send() {} },
      });

      expect(outcome.cancelled).toBe(true);
      expect(outcome.childrenCancelled).toBe(16);
      expect(outcome.childrenCancelled).toBeLessThan(24);
      expect(cancelCalls).toBe(16);

      const warningPayloads: unknown[] = warnSpy.mock.calls.map(([msg]) => JSON.parse(String(msg)));
      const budgetWarn = warningPayloads.find(
        (entry) => typeof entry === 'object' && entry !== null && 'event' in entry && entry.event === 'archimancy-rivet-workflow-cancel-budget-exhausted',
      );
      expect(budgetWarn).toEqual({
        event: 'archimancy-rivet-workflow-cancel-budget-exhausted',
        deferredChildren: 8,
        cancelledChildren: 16,
        budgetMs: 100,
      });
    } finally {
      nowSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('rejects already-aborted and waiting task-slot acquires cleanly', async () => {
    const slots = createRivetWorkflowTaskSlots(1);
    const alreadyAborted = new AbortController();
    alreadyAborted.abort(new Error('already cancelled'));
    await expect(slots.acquire(alreadyAborted.signal)).rejects.toThrow('already cancelled');

    const held = await slots.acquire(new AbortController().signal);
    const waiterController = new AbortController();
    const cancelledWait = slots.acquire(waiterController.signal);
    const followUp = slots.acquire(new AbortController().signal);
    waiterController.abort(new Error('wait cancelled'));
    await expect(cancelledWait).rejects.toThrow('wait cancelled');
    held();
    const releaseFollowUp = await followUp;
    releaseFollowUp();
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

  it('drains remaining deferred children via keepAwake after the action budget expires until 100% are cancelled', async () => {
    const metaRow = {
      contract: 'sample.parent.v1',
      run_id: 'parent-drain',
      workflow_revision: 'v1',
      phase: 'Running',
      input_json: '{}',
      metadata_json: '{}',
      progress_json: null,
      result_json: null,
      error_json: null,
      durable_error_json: null,
      cancelled: 0,
      init_queued: 1,
      cancel_queued: 0,
      scheduled_at: null,
      expires_at: null,
      admitted_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: null,
      continued_to_run_id: null,
    };
    const childrenTable = Array.from({ length: 24 }, (_, idx) => ({
      child_key: `key-${idx + 1}`,
      contract: 'sample.child.v1',
      run_id: `drain-child-${idx + 1}`,
      settled: false,
      cancel_dispatched: 0,
    }));
    const cancelledCounts = new Map<string, number>();
    const keptAwake: Promise<unknown>[] = [];
    const scheduledAlarms: { timestamp: number; action: string; args: unknown[] }[] = [];

    interface FakeDb {
      execute(query: string, ...args: unknown[]): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
    }
    const fakeDb: FakeDb = {
      async execute(query: string, ...args: unknown[]) {
        if (query.includes('UPDATE archimancy_wf_meta SET cancelled = 1')) {
          metaRow.cancelled = 1;
          metaRow.phase = 'Cancelled';
          return [];
        }
        if (query.includes('UPDATE archimancy_wf_meta SET cancel_queued = 1')) {
          metaRow.cancel_queued = 1;
          return [];
        }
        if (query.includes('FROM archimancy_wf_meta')) return [metaRow];
        if (query.includes('UPDATE archimancy_wf_children SET cancel_dispatched = 1')) {
          const target = childrenTable.find((row) => row.child_key === args[0]);
          if (target) target.cancel_dispatched = 1;
          return [];
        }
        if (query.includes('FROM archimancy_wf_children')) {
          return childrenTable
            .filter((row) => !row.settled && row.cancel_dispatched === 0)
            .map((row) => ({ child_key: row.child_key, contract: row.contract, run_id: row.run_id }));
        }
        return [];
      },
      async transaction<T>(fn: (db: FakeDb) => Promise<T>) {
        return await fn(fakeDb);
      },
    };

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      let virtualNowMs = 1_000;
      nowSpy.mockImplementation(() => virtualNowMs);
      let cancelCalls = 0;

      const actorDef = applicationWorkflowRunActor(
        {
          async execute() { return {}; },
          async startChild() {
            return { runId: 'c', admittedAt: '2026-01-01T00:00:00.000Z', alreadyExisted: false };
          },
          async observeChild() { return undefined; },
          async cancelChild(_contract, runId) {
            cancelCalls += 1;
            // Exhaust the 60ms action budget deterministically during batch 2 so batch 3 is always deferred.
            if (cancelCalls === 9) virtualNowMs += 65;
            cancelledCounts.set(runId, (cancelledCounts.get(runId) ?? 0) + 1);
          },
        },
        { cancelPerChildTimeoutMs: 250, cancelTotalTimeoutMs: 60 },
      );

      // typecast: accesses rivetkit actor config.actions.cancel directly for offline unit testing.
      const cancelAction = (actorDef as unknown as {
        config: { actions: { cancel: (c: unknown) => Promise<{ cancelled: boolean; childrenCancelled: number }> } };
      }).config.actions.cancel;

      const outcome = await cancelAction({
        actorId: 'parent-drain-actor',
        db: fakeDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        queue: { async send() {} },
        keepAwake(promise: Promise<unknown>) { keptAwake.push(promise); },
        schedule: {
          async list() { return scheduledAlarms; },
          async at(timestamp: number, action: string, ...args: unknown[]) {
            scheduledAlarms.push({ timestamp, action, args });
            return `alarm-${scheduledAlarms.length}`;
          },
        },
      });

      expect(outcome.cancelled).toBe(true);
      expect(outcome.childrenCancelled).toBe(16);
      expect(outcome.childrenCancelled).toBeLessThan(24);
      expect(keptAwake.length).toBe(1);

      await Promise.all(keptAwake);
      expect(childrenTable.every((row) => row.cancel_dispatched === 1)).toBe(true);
      expect(cancelledCounts.size).toBe(24);
      expect([...cancelledCounts.values()].every((count) => count === 1)).toBe(true);
      expect(scheduledAlarms).toEqual([]);
    } finally {
      nowSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('times out a hung child cancellation via cancelPerChildTimeoutMs without blocking parent cancel', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const metaRow = {
        contract: 'sample.parent.v1',
        run_id: 'parent-hung-child',
        workflow_revision: 'v1',
        phase: 'Running',
        input_json: '{}',
        metadata_json: '{}',
        progress_json: null,
        result_json: null,
        error_json: null,
        durable_error_json: null,
        cancelled: 0,
        init_queued: 1,
        cancel_queued: 0,
        scheduled_at: null,
        expires_at: null,
        admitted_at: '2026-01-01T00:00:00.000Z',
        started_at: '2026-01-01T00:00:00.000Z',
        finished_at: null,
        continued_to_run_id: null,
      };
      const childrenTable = [
        {
          child_key: 'k-healthy',
          contract: 'sample.child.v1',
          run_id: 'healthy-1',
          settled: false,
          cancel_dispatched: 0,
        },
        {
          child_key: 'k-hung',
          contract: 'sample.child.v1',
          run_id: 'hung-1',
          settled: false,
          cancel_dispatched: 0,
        },
      ];
      const cancelCalls: string[] = [];
      const keptAwake: Promise<unknown>[] = [];
      const scheduledAlarms: { timestamp: number; action: string; args: unknown[] }[] = [];

      interface FakeDb {
        execute(query: string, ...args: unknown[]): Promise<Record<string, unknown>[]>;
        transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
      }
      const fakeDb: FakeDb = {
        async execute(query: string, ...args: unknown[]) {
          if (query.includes('UPDATE archimancy_wf_meta SET cancelled = 1')) {
            metaRow.cancelled = 1;
            metaRow.phase = 'Cancelled';
            return [];
          }
          if (query.includes('UPDATE archimancy_wf_meta SET cancel_queued = 1')) {
            metaRow.cancel_queued = 1;
            return [];
          }
          if (query.includes('FROM archimancy_wf_meta')) return [metaRow];
          if (query.includes('UPDATE archimancy_wf_children SET cancel_dispatched = 1')) {
            const target = childrenTable.find((row) => row.child_key === args[0]);
            if (target) target.cancel_dispatched = 1;
            return [];
          }
          if (query.includes('FROM archimancy_wf_children')) {
            return childrenTable
              .filter((row) => !row.settled && row.cancel_dispatched === 0)
              .map((row) => ({ child_key: row.child_key, contract: row.contract, run_id: row.run_id }));
          }
          return [];
        },
        async transaction<T>(fn: (db: FakeDb) => Promise<T>) {
          return await fn(fakeDb);
        },
      };

      const actorDef = applicationWorkflowRunActor(
        {
          async execute() { return {}; },
          async startChild() {
            return { runId: 'c', admittedAt: '2026-01-01T00:00:00.000Z', alreadyExisted: false };
          },
          async observeChild() { return undefined; },
          async cancelChild(_contract, runId) {
            cancelCalls.push(runId);
            if (runId === 'hung-1') {
              return await new Promise<void>(() => {});
            }
          },
        },
        { cancelPerChildTimeoutMs: 500, cancelTotalTimeoutMs: 2_000 },
      );

      // typecast: accesses rivetkit actor config.actions.cancel directly for offline unit testing.
      const cancelAction = (actorDef as unknown as {
        config: { actions: { cancel: (c: unknown) => Promise<{ cancelled: boolean; childrenCancelled: number }> } };
      }).config.actions.cancel;

      const cancelPromise = cancelAction({
        actorId: 'parent-hung-child-actor',
        db: fakeDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        queue: { async send() {} },
        keepAwake(promise: Promise<unknown>) { keptAwake.push(promise); },
        schedule: {
          async list() { return scheduledAlarms; },
          async at(timestamp: number, action: string, ...args: unknown[]) {
            scheduledAlarms.push({ timestamp, action, args });
            return `alarm-${scheduledAlarms.length}`;
          },
        },
      });

      await vi.advanceTimersByTimeAsync(500);
      const outcome = await cancelPromise;

      expect(outcome).toEqual({ cancelled: true, childrenCancelled: 2 });
      expect(childrenTable.find((row) => row.child_key === 'k-healthy')?.cancel_dispatched).toBe(1);
      expect(childrenTable.find((row) => row.child_key === 'k-hung')?.cancel_dispatched).toBe(0);
      expect(keptAwake.length).toBe(1);

      await vi.advanceTimersByTimeAsync(500);
      await Promise.all(keptAwake);

      expect(cancelCalls).toEqual(['healthy-1', 'hung-1', 'hung-1']);
      expect(childrenTable.find((row) => row.child_key === 'k-hung')?.cancel_dispatched).toBe(0);
      expect(scheduledAlarms).toHaveLength(1);
      expect(scheduledAlarms[0]).toMatchObject({ action: 'drainCancelledChildren', args: [1] });
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('resumes cancelling remaining children on wake after transient failure or eviction and stops once all are dispatched', async () => {
    const metaRow = {
      contract: 'sample.parent.v1',
      run_id: 'parent-resume',
      workflow_revision: 'v1',
      phase: 'Running',
      input_json: '{}',
      metadata_json: '{}',
      progress_json: null,
      result_json: null,
      error_json: null,
      durable_error_json: null,
      cancelled: 0,
      init_queued: 1,
      cancel_queued: 0,
      scheduled_at: null,
      expires_at: null,
      admitted_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: null,
      continued_to_run_id: null,
    };
    const childrenTable = [
      { child_key: 'k-settled', contract: 'sample.child.v1', run_id: 'settled-run', settled: true, cancel_dispatched: 0 },
      { child_key: 'k-1', contract: 'sample.child.v1', run_id: 'run-1', settled: false, cancel_dispatched: 0 },
      { child_key: 'k-2', contract: 'sample.child.v1', run_id: 'run-2', settled: false, cancel_dispatched: 0 },
    ];
    let failRun2 = true;
    const cancelCalls: string[] = [];
    const scheduledAlarms: { timestamp: number; action: string; args: unknown[] }[] = [];

    interface FakeDb {
      execute(query: string, ...args: unknown[]): Promise<Record<string, unknown>[]>;
      transaction<T>(fn: (db: FakeDb) => Promise<T>): Promise<T>;
    }
    const fakeDb: FakeDb = {
      async execute(query: string, ...args: unknown[]) {
        if (query.includes('UPDATE archimancy_wf_meta SET cancelled = 1')) {
          metaRow.cancelled = 1;
          metaRow.phase = 'Cancelled';
          return [];
        }
        if (query.includes('UPDATE archimancy_wf_meta SET cancel_queued = 1')) {
          metaRow.cancel_queued = 1;
          return [];
        }
        if (query.includes('FROM archimancy_wf_meta')) return [metaRow];
        if (query.includes('UPDATE archimancy_wf_children SET cancel_dispatched = 1')) {
          const target = childrenTable.find((row) => row.child_key === args[0]);
          if (target) target.cancel_dispatched = 1;
          return [];
        }
        if (query.includes('FROM archimancy_wf_children')) {
          return childrenTable
            .filter((row) => !row.settled && row.cancel_dispatched === 0)
            .map((row) => ({ child_key: row.child_key, contract: row.contract, run_id: row.run_id }));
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
        cancelCalls.push(runId);
        if (runId === 'run-2' && failRun2) {
          throw new Error('transient replica outage');
        }
      },
    });

    // typecast: accesses rivetkit actor config lifecycle and actions directly for offline unit testing.
    const config = (actorDef as unknown as {
      config: {
        onWake: (c: unknown) => Promise<void>;
        actions: {
          cancel: (c: unknown) => Promise<{ cancelled: boolean; childrenCancelled: number }>;
          drainCancelledChildren: (c: unknown, alarmAttempt?: number) => Promise<{ scheduled: boolean }>;
        };
      };
    }).config;

    const firstKeptAwake: Promise<unknown>[] = [];
    await config.actions.cancel({
      actorId: 'resume-actor-1',
      db: fakeDb,
      vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
      queue: { async send() {} },
      keepAwake(promise: Promise<unknown>) { firstKeptAwake.push(promise); },
      schedule: {
        async list() { return scheduledAlarms; },
        async at(timestamp: number, action: string, ...args: unknown[]) {
          scheduledAlarms.push({ timestamp, action, args });
          return `alarm-${scheduledAlarms.length}`;
        },
      },
    });
    await Promise.all(firstKeptAwake);

    expect(childrenTable.find((row) => row.child_key === 'k-1')?.cancel_dispatched).toBe(1);
    expect(childrenTable.find((row) => row.child_key === 'k-2')?.cancel_dispatched).toBe(0);
    expect(scheduledAlarms).toHaveLength(1);
    expect(scheduledAlarms[0]?.action).toBe('drainCancelledChildren');
    expect(scheduledAlarms[0]?.args).toEqual([1]);

    // Simulate eviction/restart with fresh vars once the transient failure resolves.
    failRun2 = false;
    cancelCalls.length = 0;
    const secondKeptAwake: Promise<unknown>[] = [];
    const wokenCtx = {
      actorId: 'resume-actor-2',
      db: fakeDb,
      vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
      queue: { async send() {} },
      keepAwake(promise: Promise<unknown>) { secondKeptAwake.push(promise); },
      schedule: {
        async list() { return scheduledAlarms; },
        async at(timestamp: number, action: string, ...args: unknown[]) {
          scheduledAlarms.push({ timestamp, action, args });
          return `alarm-${scheduledAlarms.length}`;
        },
      },
    };
    // Calling onWake twice concurrently triggers only one in-flight drain (single-flight guard).
    await Promise.all([config.onWake(wokenCtx), config.onWake(wokenCtx)]);
    await Promise.all(secondKeptAwake);

    expect(cancelCalls).toEqual(['run-2']);
    expect(childrenTable.find((row) => row.child_key === 'k-2')?.cancel_dispatched).toBe(1);

    // Subsequent wakes perform zero cancelChild calls once every unsettled child is dispatched.
    cancelCalls.length = 0;
    const thirdKeptAwake: Promise<unknown>[] = [];
    await config.onWake({
      ...wokenCtx,
      vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
      keepAwake(promise: Promise<unknown>) { thirdKeptAwake.push(promise); },
    });
    await Promise.all(thirdKeptAwake);
    expect(cancelCalls).toEqual([]);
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
