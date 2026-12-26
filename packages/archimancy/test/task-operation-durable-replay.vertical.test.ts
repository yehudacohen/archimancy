// typecast-file-boundary: PGlite returns untyped rows from the fixed bookkeeping queries, as PostgreSQL does.
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { applicationCommandBookkeepingPostgresSchemaStatements } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';
import { ApplicationEventLogRefusalError } from '../src/event-log-refusal.js';
import { relayPostgresCommandOutbox } from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { ApplicationCommandAdmissionConflictError, ApplicationIdempotencyKeyReuseError, createApplicationTaskOperationRuntime, isApplicationTaskOperationFailedError } from '../src/task-operation-runtime.js';

const bindingId = 'Note.create';
const commandId = 'Note.create.v1';
const operationId = 'archimancy://models/Note/operations/create';

interface PublishedCommand {
  readonly id: string;
  readonly payload: { readonly id: string; readonly body: string };
  readonly routing: { readonly binding: string; readonly targetKey: string; readonly idempotencyKey: string };
  readonly trustedContext: { readonly digest: string };
}

/**
 * The durable state a restart keeps: the command database (PostgreSQL with
 * the framework's command bookkeeping tables) and an event log that
 * deduplicates message ids, as the event-log conformance suite requires. The
 * processor records one result per command scope, and its outbox relay
 * publishes the command outbox.
 */
async function durableStore() {
  const engine = new PGlite();
  for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) await engine.exec(statement);
  // PGlite has one connection: a transaction holds it until it ends.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
  const query = async (text: string, parameters: readonly unknown[] = []) =>
    (await engine.query<Record<string, unknown>>(text, [...parameters])).rows;
  const sql: ApplicationPostgresSql = {
    unsafe: (text, parameters) => exclusive(() => query(text, parameters)),
    begin: run => exclusive(async () => {
      const transaction: ApplicationPostgresTransactionSql = { json: value => JSON.stringify(value), unsafe: query };
      await engine.exec('BEGIN');
      try {
        const result = await run(transaction);
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    }),
    async end() {},
  };
  const log = new Map<string, PublishedCommand>();
  const publishes: string[] = [];
  const processed = new Set<string>();
  const writes: string[] = [];
  let processing = true;
  const process = async () => {
    if (!processing) return;
    for (const message of log.values()) {
      if (processed.has(message.id)) continue;
      processed.add(message.id);
      const scope = applicationCommandScope(message.routing.binding, 'Note', message.routing.targetKey, message.routing.idempotencyKey, message.trustedContext.digest);
      if ((await sql.unsafe('SELECT 1 FROM archimancy_command_results WHERE scope = $1', [scope])).length > 0) continue;
      writes.push(message.payload.id);
      await sql.unsafe("INSERT INTO archimancy_command_results (scope, output, model_revision) VALUES ($1, $2::jsonb, 'r1')",
        [scope, JSON.stringify({ id: message.payload.id, spec: message.payload })]);
    }
  };
  const publish = async (envelope: PublishedCommand) => {
    publishes.push(envelope.id);
    const duplicate = log.has(envelope.id);
    if (!duplicate) log.set(envelope.id, envelope);
    await process();
    return { stream: 'commands', sequence: log.size, duplicate, subject: 'commands', messageId: envelope.id };
  };
  // typecast: the relay publishes the command envelopes this runtime stored.
  const relay = () => relayPostgresCommandOutbox({ sql, eventLog: { publish: envelope => publish(envelope as unknown as PublishedCommand) } });
  return {
    sql, log, publishes, writes, publish, relay,
    async count(table: string) {
      const rows = await sql.unsafe(`SELECT count(*)::int AS count FROM ${table}`);
      return Number(rows[0]?.count);
    },
    /** The command processor's relay loop, polling as an idle processor does. */
    startRelay(intervalMs = 250) {
      let stopped = false;
      const loop = (async () => {
        while (!stopped) {
          await relay();
          await new Promise(resolve => setTimeout(resolve, intervalMs));
        }
      })();
      return async () => {
        stopped = true;
        await loop;
      };
    },
    pause() { processing = false; },
    async resume() { processing = true; await process(); },
  };
}

type DurableStore = Awaited<ReturnType<typeof durableStore>>;

/** One worker process: a fresh runtime instance over the durable store. */
function workerProcess(store: DurableStore, subject = 'caller', options: {
  readonly resultTimeoutMs?: number;
  /** The worker's own event log connection; the store's log by default. */
  readonly publish?: (envelope: PublishedCommand) => Promise<unknown>;
} = {}) {
  let evaluations = 0;
  const runtime = createApplicationTaskOperationRuntime({
    commands: [{ id: commandId, bindingId, model: 'Note', databaseUrl: 'postgres://unused', sql: store.sql,
      key: input => Reflect.get(input, 'id'),
      inputSchema: { type: 'object', properties: { id: { type: 'string' }, body: { type: 'string' } }, required: ['id', 'body'] } }],
    cursorSecret: 'durable-replay-test-secret-with-32-characters',
    resultTimeoutMs: options.resultTimeoutMs ?? 1_000,
    eventLogPublisher: {
      async publish(envelope) {
        // typecast: the store records exactly the command envelope fields the processor routes on.
        const command = envelope as unknown as PublishedCommand;
        await (options.publish ?? store.publish)(command);
        return { stream: 'commands', sequence: store.log.size, duplicate: false, subject: 'commands', messageId: command.id };
      },
      async drain() {},
    },
    async authorizeOperation(request) {
      evaluations++;
      const receipt: ApplicationAuthorizationReceipt = {
        apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: `evaluation-${evaluations}`,
        application: 'test', operationId, operationVersion: 'v1',
        catalogRevision: 'catalog', authorityRevision: 'authority', principal: request.principal,
        trustedContextDigest: request.trustedContextDigest, matchedPermissionIds: [], matchedGrantIds: [],
        inputDigest: request.inputDigest, target: request.target, scopeEvidence: [], audience: 'test',
        transport: 'http', admittedAt: new Date(evaluations * 1000).toISOString(),
      };
      return { allowed: true, receipt };
    },
  });
  // The request's operation call keeps the request idempotency key, as a generated HTTP route binds it.
  const create = (input: { readonly id: string; readonly body: string }, signal = new AbortController().signal, requestDigest?: string) => {
    const bound = runtime.bind({ create: { commandId, operationId, boundKeys: [], project: () => ({}) } }, testApplicationPrincipal(subject), {
      invocationId: 'http-request-qd-1', idempotencyKey: 'qd-1', signal, ...(requestDigest ? { requestDigest } : {}),
      trustedContext: { values: {}, digest: 'a'.repeat(64) },
    });
    if (!bound.create) throw new Error('Missing test command binding');
    return bound.create(input, { idempotencyKey: `qd-1:${operationId}` });
  };
  return { runtime, create };
}

describe('task operation replay of a recorded command identity', () => {
  it('returns the first result to a restarted worker whose replay regenerates the target id', async () => {
    const store = await durableStore();
    const first = workerProcess(store);
    await expect(first.create({ id: 'note-1', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    await first.runtime.close();

    const restarted = workerProcess(store);
    const started = Date.now();
    await expect(restarted.create({ id: 'note-2', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    expect(Date.now() - started).toBeLessThan(500);
    await restarted.runtime.close();
    expect(store.writes).toEqual(['note-1']);
    expect(store.log.size).toBe(1);
    await expect(store.count('archimancy_command_admissions')).resolves.toBe(1);
  });

  it('resumes an in-flight command whose original worker died before its result', async () => {
    const store = await durableStore();
    store.pause();
    const first = workerProcess(store);
    const died = new AbortController();
    const original = first.create({ id: 'note-1', body: 'hello' }, died.signal);
    await expect.poll(() => store.log.size).toBe(1);
    died.abort();
    await expect(original).rejects.toThrow('aborted');
    await first.runtime.close();

    const restarted = workerProcess(store);
    const replay = restarted.create({ id: 'note-2', body: 'hello' });
    setTimeout(() => void store.resume(), 100);
    await expect(replay).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    await restarted.runtime.close();
    expect(store.writes).toEqual(['note-1']);
  });

  it('admits one command when two replays race before either is recorded', async () => {
    const store = await durableStore();
    const worker = workerProcess(store);
    const results = await Promise.all([worker.create({ id: 'note-1', body: 'hello' }), worker.create({ id: 'note-2', body: 'hello' })]);
    await worker.runtime.close();
    expect(results[1]).toEqual(results[0]);
    expect(store.writes).toHaveLength(1);
    await expect(store.count('archimancy_command_admissions')).resolves.toBe(1);
  });

  it('replays the same request after a restart and refuses another request reusing its key', async () => {
    const store = await durableStore();
    const signal = () => new AbortController().signal;
    const first = workerProcess(store);
    await first.create({ id: 'note-1', body: 'hello' }, signal(), 'sha256:request-hello');
    await first.runtime.close();

    const restarted = workerProcess(store);
    await expect(restarted.create({ id: 'note-2', body: 'hello' }, signal(), 'sha256:request-hello'))
      .resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    const reused = restarted.create({ id: 'note-3', body: 'changed' }, signal(), 'sha256:request-changed');
    await expect(reused).rejects.toBeInstanceOf(ApplicationIdempotencyKeyReuseError);
    await expect(reused).rejects.toMatchObject({ idempotencyKey: 'qd-1' });
    // A changed body that keeps the target is the same reuse, not an older evidence conflict.
    await expect(restarted.create({ id: 'note-1', body: 'changed' }, signal(), 'sha256:request-changed'))
      .rejects.toBeInstanceOf(ApplicationIdempotencyKeyReuseError);
    await restarted.runtime.close();
    expect(store.writes).toEqual(['note-1']);
    expect(store.log.size).toBe(1);
    await expect(store.count('archimancy_command_admissions')).resolves.toBe(1);
  });

  it('delivers a command whose worker stopped between admission and publication', async () => {
    const store = await durableStore();
    // The first worker commits its admission and stops before its publication reaches the event log.
    const stopped = workerProcess(store, 'caller', { publish: () => new Promise(() => {}) });
    void stopped.create({ id: 'note-1', body: 'hello' });
    await expect.poll(() => store.count('archimancy_command_admissions')).toBe(1);
    expect(store.log.size).toBe(0);

    const stopRelay = store.startRelay();
    const restarted = workerProcess(store, 'caller', { resultTimeoutMs: 30_000 });
    const started = Date.now();
    await expect(restarted.create({ id: 'note-2', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    expect(Date.now() - started).toBeLessThan(15_000);
    await stopRelay();
    await restarted.runtime.close();
    expect(store.writes).toEqual(['note-1']);
    expect(store.publishes).toHaveLength(1);
  }, 40_000);

  it('publishes the stored command at once when an identical retry follows a stopped worker', async () => {
    const store = await durableStore();
    const stopped = workerProcess(store, 'caller', { publish: () => new Promise(() => {}) });
    void stopped.create({ id: 'note-1', body: 'hello' });
    await expect.poll(() => store.count('archimancy_command_admissions')).toBe(1);

    const restarted = workerProcess(store);
    const started = Date.now();
    await expect(restarted.create({ id: 'note-1', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    expect(Date.now() - started).toBeLessThan(1_000);
    await restarted.runtime.close();
    await expect(store.relay()).resolves.toMatchObject({ published: 0 });
    expect(store.publishes).toHaveLength(1);
    await expect(store.count('archimancy_command_outbox')).resolves.toBe(1);
  });

  it('answers a call whose own publication failed transiently once the relay delivers it', async () => {
    const store = await durableStore();
    const stopRelay = store.startRelay();
    const refusing = workerProcess(store, 'caller', {
      resultTimeoutMs: 30_000,
      async publish() { throw new Error('event log unavailable'); },
    });
    await expect(refusing.create({ id: 'note-1', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    await stopRelay();
    await refusing.runtime.close();
    expect(store.writes).toEqual(['note-1']);
    expect(store.publishes).toHaveLength(1);
  }, 40_000);

  it('fails at once with the event log\'s cause when the event log refuses the admitted command permanently', async () => {
    const store = await durableStore();
    const refusal = new ApplicationEventLogRefusalError('archimancy-eventlog-stream-incompatible', 'Stream commands speaks v0, expected v1.');
    const refusing = workerProcess(store, 'caller', { resultTimeoutMs: 30_000, async publish() { throw refusal; } });
    const started = Date.now();
    const failure = await refusing.create({ id: 'note-1', body: 'hello' }).then(() => undefined, (error: unknown) => error);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(isApplicationTaskOperationFailedError(failure)).toBe(true);
    expect(failure).toMatchObject({
      failure: 'event_log_refused',
      eventLogRefusal: { code: 'archimancy-eventlog-stream-incompatible' },
      cause: refusal,
    });
    expect(failure instanceof Error ? failure.message : '').toContain('archimancy-eventlog-stream-incompatible: Stream commands speaks v0, expected v1.');
    await refusing.runtime.close();
    // The row records the refusal and is settled, so the relay never delivers a command its caller was refused.
    await expect(store.sql.unsafe("SELECT refusal->>'code' AS code, published_at IS NOT NULL AS settled FROM archimancy_command_outbox"))
      .resolves.toEqual([{ code: 'archimancy-eventlog-stream-incompatible', settled: true }]);
    expect(store.writes).toEqual([]);
  }, 40_000);

  it('ends the wait when the relay finds the event log refuses the command permanently', async () => {
    const store = await durableStore();
    // The call's own publication fails transiently, so it waits for the relay; the relay's event log refuses it.
    const refusingRelay = (async () => {
      for (let attempt = 0; attempt < 120; attempt++) {
        const result = await relayPostgresCommandOutbox({ sql: store.sql, eventLog: { async publish() {
          throw new ApplicationEventLogRefusalError('archimancy-eventlog-permission-refused', 'Publish to subject commands.note denied.');
        } } });
        if (result.refused?.length) return result;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw new Error('The relay never took the admitted command.');
    })();
    const waiting = workerProcess(store, 'caller', { resultTimeoutMs: 30_000, async publish() { throw new Error('connection reset'); } });
    const started = Date.now();
    const failure = await waiting.create({ id: 'note-1', body: 'hello' }).then(() => undefined, (error: unknown) => error);
    // The relay takes the row once its 5-second publication window has passed; the wait ends with it.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(failure).toMatchObject({ failure: 'event_log_refused', eventLogRefusal: { code: 'archimancy-eventlog-permission-refused' } });
    await expect(refusingRelay).resolves.toMatchObject({ published: 0, refused: [{ code: 'archimancy-eventlog-permission-refused' }] });
    await waiting.runtime.close();
    expect(store.writes).toEqual([]);
  }, 40_000);

  it('delivers a refused command when an identical retry finds the event log fixed', async () => {
    const store = await durableStore();
    const refusing = workerProcess(store, 'caller', { async publish() {
      throw new ApplicationEventLogRefusalError('archimancy-eventlog-stream-incompatible', 'Stream commands speaks v0, expected v1.');
    } });
    await expect(refusing.create({ id: 'note-1', body: 'hello' })).rejects.toMatchObject({ failure: 'event_log_refused' });
    await refusing.runtime.close();

    const fixed = workerProcess(store);
    await expect(fixed.create({ id: 'note-1', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    await fixed.runtime.close();
    expect(store.writes).toEqual(['note-1']);
    await expect(store.sql.unsafe('SELECT refusal, published_at IS NOT NULL AS settled FROM archimancy_command_outbox'))
      .resolves.toEqual([{ refusal: null, settled: true }]);
  });

  it('relays the commands behind one the event log refuses permanently', async () => {
    const store = await durableStore();
    for (const [id, body] of [['command-refused', 'refused'], ['command-next', 'next']]) {
      const envelope = { id, contract: { name: 'Note.create', version: 'v1' }, payload: { id, body }, recordedAt: new Date().toISOString(),
        routing: { binding: bindingId, targetKey: id, idempotencyKey: id }, trustedContext: { digest: 'a'.repeat(64) } };
      await store.sql.unsafe(
        "INSERT INTO archimancy_command_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, 'Note.create', 'v1', $1, $3::jsonb, $4::jsonb, now() - interval '1 minute')",
        [id, `scope-${id}`, JSON.stringify(envelope), JSON.stringify(envelope.payload)],
      );
    }
    const published: string[] = [];
    const result = await relayPostgresCommandOutbox({ sql: store.sql, eventLog: { async publish(envelope) {
      if (envelope.id === 'command-refused') throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'Message exceeds the limit.');
      published.push(envelope.id);
      return { stream: 'commands', sequence: 1, duplicate: false, subject: 'commands', messageId: envelope.id };
    } } });
    expect(result).toMatchObject({ selected: 2, published: 1, refused: [{ messageId: 'command-refused', code: 'archimancy-eventlog-message-refused' }] });
    expect(published).toEqual(['command-next']);
    await expect(store.relay()).resolves.toMatchObject({ selected: 0 });
  });

  it('publishes an admitted command once when the relay wakes before the call publishes it', async () => {
    const store = await durableStore();
    const relayed: number[] = [];
    // The admission's commit wakes the processor's relay, which can run before the call publishes.
    const worker = workerProcess(store, 'caller', {
      async publish(envelope) {
        relayed.push((await store.relay()).published);
        return store.publish(envelope);
      },
    });
    await expect(worker.create({ id: 'note-1', body: 'hello' })).resolves.toEqual({ id: 'note-1', spec: { id: 'note-1', body: 'hello' } });
    await worker.runtime.close();
    relayed.push((await store.relay()).published);
    expect(relayed).toEqual([0, 0]);
    expect(store.publishes).toHaveLength(1);
    await expect(store.sql.unsafe('SELECT payload, envelope->\'payload\' AS envelope_payload, published_at IS NOT NULL AS published FROM archimancy_command_outbox'))
      .resolves.toEqual([{ payload: null, envelope_payload: { id: 'note-1', body: 'hello' }, published: true }]);
  });

  it('refuses to adopt a command admitted for another principal', async () => {
    const store = await durableStore();
    const owner = workerProcess(store, 'owner');
    await owner.create({ id: 'note-1', body: 'hello' });
    await owner.runtime.close();
    // Only a forged invocation identity can name another principal's command id; it must not read that result.
    const other = workerProcess(store, 'other');
    await expect(other.create({ id: 'note-2', body: 'hello' })).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
    await other.runtime.close();
    expect(store.writes).toEqual(['note-1']);
  });

  it('reports nextDueInMs for future-dated command outbox rows and wakes promptly once due', async () => {
    const store = await durableStore();
    const envelope = {
      id: 'command-deferred',
      contract: { name: 'Note.create', version: 'v1' },
      payload: { id: 'note-deferred', body: 'later' },
      recordedAt: new Date().toISOString(),
      routing: { binding: bindingId, targetKey: 'command-deferred', idempotencyKey: 'command-deferred' },
      trustedContext: { digest: 'a'.repeat(64) },
    };
    await store.sql.unsafe(
      "INSERT INTO archimancy_command_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, 'Note.create', 'v1', $1, $3::jsonb, $4::jsonb, now() + interval '350 milliseconds')",
      ['command-deferred', 'scope-deferred', JSON.stringify(envelope), JSON.stringify(envelope.payload)],
    );

    const early = await store.relay();
    expect(early.selected).toBe(0);
    expect(early.published).toBe(0);
    expect(early.nextDueInMs).toBeGreaterThan(0);
    expect(early.nextDueInMs).toBeLessThanOrEqual(1_000);

    await new Promise((resolve) => setTimeout(resolve, (early.nextDueInMs ?? 350) + 50));
    const due = await store.relay();
    expect(due.selected).toBe(1);
    expect(due.published).toBe(1);
    expect(due.nextDueInMs).toBeUndefined();
    expect(store.writes).toEqual(['note-deferred']);
  });

  it('emits a structured non-secret warning when immediate publishOnce falls back to the relay', async () => {
    const store = await durableStore();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stopRelay = store.startRelay(100);
    try {
      const secretBody = 'sensitive-command-body-must-not-appear';
      const fallback = workerProcess(store, 'caller', {
        resultTimeoutMs: 15_000,
        async publish() { throw new Error('temporary broker reset'); },
      });
      await expect(fallback.create({ id: 'note-warn', body: secretBody })).resolves.toEqual({
        id: 'note-warn',
        spec: { id: 'note-warn', body: secretBody },
      });
      await fallback.runtime.close();

      const fallbackLogs = warnSpy.mock.calls
        .map(([entry]) => String(entry))
        .filter((entry) => entry.includes('archimancy-command-immediate-publish-fallback'));
      expect(fallbackLogs).toHaveLength(1);
      const parsed = JSON.parse(fallbackLogs[0] ?? '') as Record<string, unknown>;
      expect(parsed).toMatchObject({
        event: 'archimancy-command-immediate-publish-fallback',
        command: commandId,
        reason: 'temporary broker reset',
      });
      expect(typeof parsed.outboxId).toBe('string');
      expect(fallbackLogs[0]).not.toContain(secretBody);
    } finally {
      await stopRelay();
      warnSpy.mockRestore();
    }
  }, 30_000);
});
