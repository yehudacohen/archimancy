import { type ApplicationProviderOperationCall, applicationJobRuntime, createApplicationJobBinding, schedule } from '@archimancy/archimancy';
import { applicationAdmissionInvocationView, createApplicationAdmissionContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import { afterEach, describe, expect, test } from 'vitest';
import { testApplicationAdmission, testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { composeSatelliteRuntime, type SatelliteRuntime } from '../src/index.js';
import { createFakeSatelliteHub, createMemorySatelliteCredentialStore } from '../src/testing.js';
import { satelliteStreamProcessor } from '../src/units.js';
import { application, LedgerAudit, NotedEvents, SetCounter } from './fixtures/neutral-ledger/app.js';
import { closeAll, closeRuntime, compose, credentials, dataDirectory, installIdentity, migrations, outboxOf, rows, setCounter, tetherTo } from './support.js';

/** Each test opens embedded PGlite stores, which start slowly on a loaded machine. */
const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

describe('satellite runtime composed from use', pgliteTimeout, () => {
  test('ships no store unless the satellite has models, processors or jobs', async () => {
    const none = await compose({ uses: { models: false, events: false }, migrate: false });
    expect(none.composed).toEqual(['store:none']);
    // Emitting needs an operation and a record model, and pulled cursors live on the hub,
    // so events alone add no store and no outbox.
    expect((await compose({ uses: { models: false, events: true }, migrate: false, tether: tetherTo(createFakeSatelliteHub()) })).composed).toEqual(['store:none']);
    const relational = await compose({ uses: { models: true, events: true } });
    expect(relational.composed).toEqual(['store:pglite', 'operations']);
    expect(relational.store.kind).toBe('pglite');
    await expect(composeSatelliteRuntime({ applicationId: 'x', uses: { models: true, events: false } })).rejects.toThrow('SATELLITE_MIGRATIONS_REQUIRED');
    await expect(composeSatelliteRuntime({ applicationId: 'x', uses: { models: true, events: false }, migrations: await migrations() }))
      .rejects.toThrow('SATELLITE_INSTALL_REQUIRED');
  });
});

describe('model operations on the PGlite store', pgliteTimeout, () => {
  test('commit the record, target, participant and outbox row in one local transaction, and survive a restart', async () => {
    const directory = await dataDirectory();
    const first = await compose({ uses: { models: true, events: true }, dataDirectory: directory });

    const applied = await setCounter(first, 'op-1', { counterId: 'c-1', value: 5 });
    expect(applied).toMatchObject({ replayed: false });
    await setCounter(first, 'op-2', { counterId: 'c-1', value: 7 });
    // The third write collides on the participant note (c-1:5 exists), so the
    // whole transaction rolls back: no receipt, no target change, no event.
    await expect(setCounter(first, 'op-3', { counterId: 'c-1', value: 5 })).rejects.toThrow();

    const expectCommitted = async (runtime: SatelliteRuntime) => {
      expect(await rows(runtime, 'SELECT id, outcome, operated_by_principal_id, previous_value FROM neutral_counter_changes ORDER BY id')).toEqual([
        { id: 'op-1', outcome: 'set', operated_by_principal_id: 'local-operator', previous_value: null },
        { id: 'op-2', outcome: 'set', operated_by_principal_id: 'local-operator', previous_value: 5 },
      ]);
      expect(await rows(runtime, 'SELECT id, value FROM neutral_counters')).toEqual([{ id: 'c-1', value: 7 }]);
      expect(await rows(runtime, 'SELECT id FROM neutral_counter_notes ORDER BY id')).toEqual([{ id: 'c-1:5' }, { id: 'c-1:7' }]);
      const outbox = await rows(runtime, "SELECT outbox.contract_version, stream.payload, outbox.published_at FROM archimancy_event_outbox outbox JOIN archimancy_public_stream_events stream ON stream.id = outbox.id WHERE outbox.contract_name = 'neutral.counter.noted' ORDER BY outbox.sequence");
      expect(outbox).toEqual([
        { contract_version: 'v1', payload: { counterId: 'c-1', value: 5 }, published_at: null },
        { contract_version: 'v1', payload: { counterId: 'c-1', value: 7 }, published_at: null },
      ]);
      // Each operation also commits its record's created event in the same transaction.
      expect(await rows(runtime, "SELECT count(*)::int AS created FROM archimancy_event_outbox WHERE contract_name = 'models.CounterChange.created'")).toEqual([{ created: 2 }]);
    };
    await expectCommitted(first);
    await closeRuntime(first);

    const restarted = await compose({ uses: { models: true, events: true }, dataDirectory: directory });
    await expectCommitted(restarted);
    // The same operation identity and request replays its receipt; nothing new is written.
    await expect(setCounter(restarted, 'op-1', { counterId: 'c-1', value: 5 })).resolves.toMatchObject({ replayed: true });
    expect(await outboxOf(restarted).pending()).toBe(4);
  });

  test('run every operation under the install\'s fixed trusted context, whoever the local principal is', async () => {
    const runtime = await compose({ uses: { models: true, events: true } });
    expect(runtime.operations?.trustedContext).toEqual({ workspaceId: 'ws-1', satellite: 'neutral-satellite', install: 'install-1' });
    await setCounter(runtime, 'op-x', { counterId: 'c-x', value: 1 });
    await setCounter(runtime, 'op-y', { counterId: 'c-x', value: 2 }, testApplicationPrincipal('another-local-operator'));
    const envelopes = await rows(runtime, "SELECT stream.envelope FROM archimancy_event_outbox outbox JOIN archimancy_public_stream_events stream ON stream.id = outbox.id WHERE outbox.contract_name = 'neutral.counter.noted' ORDER BY outbox.sequence");
    // typecast: the outbox column holds the committed event envelope.
    const contexts = envelopes.map(({ envelope }) => (envelope as { trustedContext: { digest: string; values: Record<string, unknown> } }).trustedContext);
    // Local principals ride in the reserved principal key, which the digest skips, so the digest is
    // the install's alone. The release is an install claim, never context, so an update keeps ids.
    expect(contexts.map(context => context.digest)).toEqual([contexts[0]?.digest, contexts[0]?.digest]);
    for (const context of contexts) {
      const { 'archimancy.com/principal': principal, ...values } = context.values;
      expect(values).toEqual(runtime.operations?.trustedContext);
      expect(principal).toBeDefined();
    }
    expect(await rows(runtime, 'SELECT operated_by_principal_id FROM neutral_counter_changes ORDER BY id'))
      .toEqual([{ operated_by_principal_id: 'local-operator' }, { operated_by_principal_id: 'another-local-operator' }]);
    // The digest secret comes from the credential store, and a missing one refuses to start.
    await expect(compose({ uses: { models: true, events: false }, credentials: credentials('too-short') })).rejects.toThrow('SATELLITE_CONTEXT_SECRET_INVALID');
    await expect(composeSatelliteRuntime({ applicationId: 'x', uses: { models: true, events: false }, migrations: await migrations(), install: installIdentity, credentials: createMemorySatelliteCredentialStore() }))
      .rejects.toMatchObject({ code: 'APPLICATION_CREDENTIAL_UNAVAILABLE', reference: 'archimancy.satellite/context-digest-secret' });
    await expect(compose({ uses: { models: true, events: false }, install: { ...installIdentity, scope: { install: 'spoofed' } } })).rejects.toThrow('SATELLITE_INSTALL_IDENTITY_INVALID');
  });

  test('refuses to open a data directory whose applied migration changed', async () => {
    const directory = await dataDirectory();
    await closeRuntime(await compose({ uses: { models: true, events: false }, dataDirectory: directory }));
    const changed = await migrations(sql => `${sql}\n-- edited`);
    await expect(composeSatelliteRuntime({ applicationId: 'x', install: installIdentity, credentials: credentials(), uses: { models: true, events: false }, dataDirectory: directory, migrations: changed }))
      .rejects.toThrow('SATELLITE_MIGRATION_HISTORY_CHANGED');
  });

  // G1 (design 8.1): a rejected operation leaves only its receipt. The fix is
  // the command kernel's savepoint (a0213bc49); this adapter adds no rollback of
  // its own and inherits it.
  test('G1: a rejection rolls back earlier participant writes and emitted events, keeping only the receipt', async () => {
    const hub = createFakeSatelliteHub();
    const runtime = await compose({ uses: { models: true, events: true }, tether: tetherTo(hub) });
    // A domain rejection is not an error: it commits a receipt and callers branch on `outcome`.
    await expect(setCounter(runtime, 'op-g1', { counterId: 'c-g1', value: 3, rejectAfterWrite: true }))
      .resolves.toMatchObject({ model: { spec: { outcome: 'rejected', rejectionCode: 'refused-after-write' } } });
    expect(await rows(runtime, "SELECT outcome, rejection_code FROM neutral_counter_changes WHERE id = 'op-g1'"))
      .toEqual([{ outcome: 'rejected', rejection_code: 'refused-after-write' }]);
    expect(await rows(runtime, "SELECT id FROM neutral_counter_notes WHERE counter_id = 'c-g1'")).toEqual([]);
    // Only the record's created event committed; the emit made before the reject never reaches the hub.
    expect(await rows(runtime, 'SELECT contract_name FROM archimancy_event_outbox')).toEqual([{ contract_name: 'models.CounterChange.created' }]);
    await runtime.executor.runUntilIdle();
    expect(hub.ingested).toEqual([]);
    expect(await outboxOf(runtime).pending()).toBe(0);
  });
});

describe('the in-process executor', pgliteTimeout, () => {
  test('runs a stream processor in the same process, on the store, and resumes from its checkpoint after a restart', async () => {
    const directory = await dataDirectory();
    const seen: unknown[] = [];
    const processor = satelliteStreamProcessor({
      name: 'note-tally',
      stream: NotedEvents,
      async handle(event) { seen.push(event); },
      admit: ({ envelope }) => applicationAdmissionInvocationView(createApplicationAdmissionContextV1({
        admission: testApplicationAdmission('archimancy:processor:note-tally'),
        operation: { id: 'archimancy://processors/note-tally/operations/deliver', transport: 'broker' },
        correlationId: envelope.id,
      })),
    });
    const first = await compose({ uses: { models: true, events: true, processors: [processor] }, dataDirectory: directory });
    expect(first.composed).toEqual(['store:pglite', 'operations', 'processors']);
    await setCounter(first, 'op-p1', { counterId: 'c-3', value: 11 });
    await setCounter(first, 'op-p2', { counterId: 'c-3', value: 12 });
    await first.executor.runUntilIdle();
    expect(seen).toMatchObject([{ detail: { counterId: 'c-3', value: 11 } }, { detail: { counterId: 'c-3', value: 12 } }]);
    await closeRuntime(first);

    const restarted = await compose({ uses: { models: true, events: true, processors: [processor] }, dataDirectory: directory });
    await setCounter(restarted, 'op-p3', { counterId: 'c-3', value: 13 });
    await restarted.executor.start();
    await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(3);
    expect(seen[2]).toMatchObject({ detail: { counterId: 'c-3', value: 13 } });
  });

  test('lets a processor and invoked local code call model operations on the store, as their own principals, replaying by record identity', async () => {
    const processor = satelliteStreamProcessor({
      name: 'note-mirror',
      stream: NotedEvents,
      // A handler calls the declared operation directly; the runtime runs it through the kernel on this store.
      async handle(event) {
        // typecast: the processor's stream carries CounterNoted events.
        const { id, detail } = event as { readonly id: string; readonly detail: { readonly counterId: string; readonly value: number } };
        if (detail.counterId === 'c-src') await SetCounter({ id: `mirror:${id}`, request: { counterId: 'c-dst', value: detail.value * 10 } });
      },
      admit: ({ envelope }) => applicationAdmissionInvocationView(createApplicationAdmissionContextV1({
        admission: testApplicationAdmission('archimancy:processor:note-mirror'),
        operation: { id: 'archimancy://processors/note-mirror/operations/deliver', transport: 'broker' },
        correlationId: envelope.id,
      })),
    });
    const runtime = await compose({ composition: application.composition, uses: { models: true, events: true, processors: [processor] } });
    if (!runtime.invoke) throw new Error('Expected invoke with models and a composition.');
    const clerk = testApplicationPrincipal('clerk-4');
    const first = await runtime.invoke(clerk, () => SetCounter({ id: 'op-i1', request: { counterId: 'c-src', value: 3 } }));
    expect(first).toMatchObject({ value: { id: 'op-i1', outcome: 'set', operatedByPrincipalId: 'clerk-4' } });
    // The same record identity replays its receipt; a declared rejection is an outcome the caller reads.
    await expect(runtime.invoke(clerk, () => SetCounter({ id: 'op-i1', request: { counterId: 'c-src', value: 3 } }))).resolves.toMatchObject({ value: { outcome: 'set' } });
    await expect(runtime.invoke(clerk, () => SetCounter({ id: 'op-i2', request: { counterId: 'c-src', value: 3 } }))).resolves.toMatchObject({ value: { outcome: 'rejected', rejectionCode: 'unchanged' } });
    await runtime.executor.runUntilIdle();
    expect(await rows(runtime, "SELECT id, value FROM neutral_counters ORDER BY id")).toEqual([{ id: 'c-dst', value: 30 }, { id: 'c-src', value: 3 }]);
    const [mirrored] = await rows(runtime, "SELECT operated_by_principal_id FROM neutral_counter_changes WHERE id LIKE 'mirror:%'");
    expect(String(mirrored?.operated_by_principal_id)).toContain('note-mirror');
    // Outside a runtime scope nothing here takes the call.
    expect(() => SetCounter({ id: 'op-i3', request: { counterId: 'c-src', value: 4 } })).toThrow('no active runtime');
  });

  test('keys each call-first provider call by its execution and call site: the command, or the processed event', async () => {
    const calls: ApplicationProviderOperationCall[] = [];
    const events: string[] = [];
    // What the build generates from the graph's provider contracts.
    const providerOperations = { 'neutral-audit/runtime#note': (call: ApplicationProviderOperationCall) => { calls.push(call); return { id: call.id }; } };
    const processor = satelliteStreamProcessor({
      name: 'note-auditor',
      stream: NotedEvents,
      async handle(_event, context) {
        events.push(context.event.id);
        await LedgerAudit.named('ledger').note({ counterId: 'c-a' }, { site: 'mirror' });
      },
      admit: ({ envelope }) => applicationAdmissionInvocationView(createApplicationAdmissionContextV1({
        admission: testApplicationAdmission('archimancy:processor:note-auditor'),
        operation: { id: 'archimancy://processors/note-auditor/operations/deliver', transport: 'broker' },
        correlationId: envelope.id,
      })),
    });
    const runtime = await compose({ composition: application.composition, uses: { models: true, events: true, processors: [processor] }, providerOperations });
    if (!runtime.invoke) throw new Error('Expected invoke with models and a composition.');
    const clerk = testApplicationPrincipal('clerk-5');
    await runtime.invoke(clerk, () => SetCounter({ id: 'op-a1', request: { counterId: 'c-a', value: 1, audit: true } }));
    // A replayed command answers from its receipt: its handler, and so its provider call, doesn't run again.
    await runtime.invoke(clerk, () => SetCounter({ id: 'op-a1', request: { counterId: 'c-a', value: 1, audit: true } }));
    await runtime.executor.runUntilIdle();
    expect(calls.map(call => [call.provider, call.member])).toEqual([[{ interface: 'LedgerAudit', name: 'ledger' }, 'note'], [{ interface: 'LedgerAudit', name: 'ledger' }, 'note']]);
    expect(calls[0]?.id).toMatch(/:op-a1\/[A-Za-z0-9_.:@-]+\.LedgerAudit:ledger\.note$/u);
    expect(events).toHaveLength(1);
    expect(calls[1]?.id).toBe(`processor:${events[0]}/note-auditor.LedgerAudit:ledger.note:mirror`);
  });

  test('runs finite jobs in-process with runs and leases in the store, and attaches to a finished run after a restart', async () => {
    const directory = await dataDirectory();
    let executions = 0;
    const declare = (runtime: SatelliteRuntime) => {
      if (!runtime.jobs) throw new Error('Expected a satellite with jobs to compose them.');
      return createApplicationJobBinding({
        id: 'neutral.double.v1',
        contract: { input: type({ value: 'number.integer' }), output: type({ doubled: 'number.integer' }) },
        options: { idempotencyKey: (input: { value: number }) => `double:${input.value}` },
        handler: (input: { value: number }) => { executions += 1; return { doubled: input.value * 2 }; },
      }, runtime.jobs);
    };
    const first = await compose({ uses: { models: false, events: false, jobs: true }, dataDirectory: directory });
    expect(first.composed).toEqual(['store:pglite', 'jobs']);
    await first.executor.start();
    // While the satellite runs, every JobRuntime its code reaches is this in-process executor.
    expect(applicationJobRuntime()).toBe(first.jobs);
    const run = await declare(first).start({ value: 21 });
    await expect(run.result()).resolves.toEqual({ doubled: 42 });
    expect(await rows(first, "SELECT job_id, phase FROM archimancy_job_runs")).toEqual([{ job_id: 'neutral.double.v1', phase: 'terminal' }]);
    await closeRuntime(first);
    expect(applicationJobRuntime()).not.toBe(first.jobs);

    const restarted = await compose({ uses: { models: false, events: false, jobs: true }, dataDirectory: directory });
    const job = declare(restarted);
    await expect((await job.attach(run.reference)).result()).resolves.toEqual({ doubled: 42 });
    // The same idempotent start finds the stored run instead of running again.
    expect((await job.start({ value: 21 })).reference).toEqual(run.reference);
    expect(executions).toBe(1);
  });

  test('runs fixed schedules in-process with desired state, occurrences and the timer in the store, and never reruns an occurrence after a restart', async () => {
    const directory = await dataDirectory();
    let clock = new Date('2026-01-01T00:00:00.000Z');
    const runs: string[] = [];
    const sweep = schedule({ id: 'neutral.sweep.v1', every: '1m' }, (context) => { runs.push(context.scheduledAt); return { swept: runs.length }; });
    const errors: unknown[] = [];
    const options = {
      uses: { models: false, events: false, schedules: [sweep] }, dataDirectory: directory, now: () => clock,
      idle: { minMs: 5, maxMs: 20 }, onError: (_unit: string, error: unknown) => { errors.push(error); },
    } as const;
    const states = (runtime: SatelliteRuntime) => runtime.schedules?.occurrences().map(receipt => `${receipt.scheduledAt} ${receipt.state}`);

    const first = await compose(options);
    expect(first.composed).toEqual(['store:pglite', 'schedules']);
    await first.executor.start();
    expect(await rows(first, 'SELECT definition_id, state, projection_state FROM archimancy_schedule_instances')).toEqual([
      { definition_id: 'neutral.sweep.v1', state: 'active', projection_state: 'applied' },
    ]);
    const [beforeOccurrence] = await rows(first, 'SELECT snapshot FROM archimancy_satellite_schedule_timer');
    clock = new Date('2026-01-01T00:01:00.000Z');
    await expect.poll(() => states(first), { timeout: 10_000 }).toEqual(['2026-01-01T00:01:00.000Z succeeded']);
    expect(await rows(first, 'SELECT definition_id, state FROM archimancy_schedule_occurrences')).toEqual([
      { definition_id: 'neutral.sweep.v1', state: 'succeeded' },
    ]);
    // A crash after the occurrence committed but before the timer was written.
    await first.executor.stop();
    if (first.store.kind === 'none') throw new Error('Expected the PGlite store.');
    await first.store.sql.unsafe('UPDATE archimancy_satellite_schedule_timer SET snapshot = $1::jsonb', [JSON.stringify(beforeOccurrence?.snapshot)]);
    await closeRuntime(first);

    clock = new Date('2026-01-01T00:01:30.000Z');
    const restarted = await compose(options);
    await restarted.executor.start();
    // The timer delivers 00:01 again; the store answers with its receipt instead of running it.
    await expect.poll(() => states(restarted), { timeout: 10_000 }).toEqual(['2026-01-01T00:01:00.000Z succeeded']);
    // Occurrences missed while down follow the misfire policy ('latest').
    clock = new Date('2026-01-01T00:03:30.000Z');
    await expect.poll(() => runs.length, { timeout: 10_000 }).toBe(2);
    expect(runs).toEqual(['2026-01-01T00:01:00.000Z', '2026-01-01T00:03:00.000Z']);
    expect(errors).toEqual([]);
  });
});
