// typecast-file-boundary: adapts in-memory SQLite rows and minimal Rivet actor fakes for registered-subjects pull tests.
import type { RawAccess } from 'rivetkit/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRivetCommandProcessor } from '../src/command-processor.js';
import { startRivetDeliveryLoopInternal } from '../src/delivery-loop.js';
import { createRivetEventLog, rivetEventSubject } from '../src/event-log.js';
import {
  canonicalizeEventSubjects,
  maxStoredEventStreamSubjectDigests,
  migrateEventStreamDatabase,
  pullRegisteredEventStreamMessages,
  registerEventStreamSubjects,
  type RivetEventDelivery,
  type RivetEventPull,
  type RivetEventRegisteredPull,
  type RivetEventSubjectRegistration,
  rivetEventStreamProtocol,
} from '../src/event-stream-actor.js';
import type { RivetClient } from '../src/host.js';
import { isRivetActionNotFoundError } from '../src/rivet-errors.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function asSqliteStatement(value: unknown): SqliteStatementLike {
  if (!isRecord(value)) throw new Error('Expected prepared SQLite statement object.');
  const all = Reflect.get(value, 'all');
  const run = Reflect.get(value, 'run');
  if (typeof all !== 'function' || typeof run !== 'function') {
    throw new Error('Prepared SQLite statement did not expose all() and run().');
  }
  return {
    all: (...params: unknown[]) => {
      const result: unknown = all.apply(value, params);
      if (!Array.isArray(result)) throw new Error('Expected SQLite statement.all() to return an array.');
      return result;
    },
    run: (...params: unknown[]) => run.apply(value, params),
  };
}

function asSqliteDatabase(value: unknown): SqliteDatabaseLike {
  if (!isRecord(value)) throw new Error('Expected SQLite database instance.');
  const prepare = Reflect.get(value, 'prepare');
  const close = Reflect.get(value, 'close');
  if (typeof prepare !== 'function' || typeof close !== 'function') {
    throw new Error('SQLite database instance did not expose prepare() and close().');
  }
  return {
    prepare: (sql: string) => asSqliteStatement(prepare.call(value, sql)),
    close: () => {
      close.call(value);
    },
  };
}

async function openInMemorySqlite(): Promise<SqliteDatabaseLike> {
  const isBun = typeof Reflect.get(process.versions, 'bun') === 'string';
  const specifier = isBun ? 'bun:sqlite' : 'node:sqlite';
  // static-import-exception: selects the runtime's built-in SQLite module (bun:sqlite on Bun, node:sqlite on Node 22).
  const loaded: unknown = await import(specifier);
  if (!isRecord(loaded)) throw new Error(`Unable to load SQLite module ${specifier}.`);
  const ctor = Reflect.get(loaded, isBun ? 'Database' : 'DatabaseSync');
  if (typeof ctor !== 'function') throw new Error(`SQLite module ${specifier} did not export a database constructor.`);
  return asSqliteDatabase(Reflect.construct(ctor, [':memory:']));
}

function wrapRawAccess(sqlite: SqliteDatabaseLike): RawAccess {
  const execute: RawAccess['execute'] = async <TRow extends Record<string, unknown>>(
    query: string,
    ...args: unknown[]
  ): Promise<TRow[]> => {
    const statement = sqlite.prepare(query);
    if (/^\s*(?:SELECT|EXPLAIN|PRAGMA)\b|\bRETURNING\b/iu.test(query)) {
      const rows = statement.all(...args);
      const typedRows: TRow[] = [];
      for (const row of rows) {
        if (!isRecord(row)) throw new Error('SQLite returned a non-object row.');
        typedRows.push(row as TRow);
      }
      return typedRows;
    }
    statement.run(...args);
    return [];
  };
  const access: RawAccess = {
    execute,
    async transaction(callback) {
      return callback(access);
    },
    async close() {
      sqlite.close();
    },
  };
  return access;
}

describe('Rivet event-stream registered subjects (SQLite unit)', () => {
  it('registers canonical deduplicated subjects, verifies digest, and filters identically to pull', async () => {
    const sqlite = await openInMemorySqlite();
    const database = wrapRawAccess(sqlite);
    try {
      await migrateEventStreamDatabase(database);
      await database.execute(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        'm1', 'commands', 'commands.other.v1.k1', '{"id":"m1"}', 1_000,
      );
      await database.execute(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        'm2', 'commands', 'commands.alpha.v1.k1', '{"id":"m2"}', 1_001,
      );
      await database.execute(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        'm3', 'commands', 'commands.beta.v1.k2', '{"id":"m3"}', 1_002,
      );

      const rawSubjects = ['commands.beta.v1.', 'commands.alpha.v1.', 'commands.alpha.v1.'];
      const canonical = canonicalizeEventSubjects(rawSubjects);
      expect(canonical.subjects).toEqual(['commands.alpha.v1.', 'commands.beta.v1.']);

      // Digest mismatch fails closed.
      await expect(
        registerEventStreamSubjects(database, {
          consumer: 'cmd-proc',
          channel: 'commands',
          subjects: rawSubjects,
          subjectsDigest: '0'.repeat(64),
        }, 2_000),
      ).rejects.toMatchObject({ code: 'subjects_digest_mismatch' });

      // Unregistered digest fails closed.
      await expect(
        pullRegisteredEventStreamMessages(database, {
          consumer: 'cmd-proc',
          channel: 'commands',
          max: 10,
          ackWaitMs: 30_000,
          subjectsDigest: canonical.subjectsDigest,
        }, 2_000),
      ).rejects.toMatchObject({ code: 'subjects_not_registered' });

      const registered = await registerEventStreamSubjects(database, {
        consumer: 'cmd-proc',
        channel: 'commands',
        subjects: rawSubjects,
        subjectsDigest: canonical.subjectsDigest,
      }, 2_000);
      expect(registered).toEqual({ subjectsDigest: canonical.subjectsDigest, count: 2 });

      const deliveries = await pullRegisteredEventStreamMessages(database, {
        consumer: 'cmd-proc',
        channel: 'commands',
        max: 10,
        ackWaitMs: 30_000,
        subjectsDigest: canonical.subjectsDigest,
      }, 2_001);
      expect(deliveries.map((entry) => entry.subject)).toEqual([
        'commands.alpha.v1.k1',
        'commands.beta.v1.k2',
      ]);

      // Idle fast-path returns empty array.
      const idle = await pullRegisteredEventStreamMessages(database, {
        consumer: 'cmd-proc',
        channel: 'commands',
        max: 10,
        ackWaitMs: 30_000,
        subjectsDigest: canonical.subjectsDigest,
      }, 2_002);
      expect(idle).toEqual([]);
    } finally {
      await database.close();
    }
  });

  it('treats missing subscription table on an upgraded legacy database as subjects_not_registered', async () => {
    const sqlite = await openInMemorySqlite();
    const database = wrapRawAccess(sqlite);
    try {
      const canonical = canonicalizeEventSubjects(['commands.alpha.v1.']);
      await expect(
        pullRegisteredEventStreamMessages(database, {
          consumer: 'cmd-proc',
          channel: 'commands',
          max: 1,
          ackWaitMs: 30_000,
          subjectsDigest: canonical.subjectsDigest,
        }, 1_000),
      ).rejects.toMatchObject({ code: 'subjects_not_registered' });
    } finally {
      await database.close();
    }
  });

  it('prunes stale subject digests per (consumer, channel) even within the same millisecond', async () => {
    const sqlite = await openInMemorySqlite();
    const database = wrapRawAccess(sqlite);
    try {
      await migrateEventStreamDatabase(database);
      const digests: string[] = [];
      for (let i = 0; i < maxStoredEventStreamSubjectDigests + 3; i += 1) {
        const canonical = canonicalizeEventSubjects([`commands.item-${String(i)}.v1.`]);
        digests.push(canonical.subjectsDigest);
        await registerEventStreamSubjects(database, {
          consumer: 'cmd-proc',
          channel: 'commands',
          subjects: canonical.subjects,
          subjectsDigest: canonical.subjectsDigest,
        }, 1_000_000);
      }

      const rows = await database.execute(
        'SELECT subjects_digest FROM archimancy_consumer_subscriptions WHERE consumer = ? AND channel = ?',
        'cmd-proc', 'commands',
      );
      expect(rows).toHaveLength(maxStoredEventStreamSubjectDigests);
      const kept = new Set(rows.map((row) => String(row.subjects_digest)));
      for (const expectedDigest of digests.slice(-maxStoredEventStreamSubjectDigests)) {
        expect(kept.has(expectedDigest)).toBe(true);
      }
      for (const evictedDigest of digests.slice(0, 3)) {
        expect(kept.has(evictedDigest)).toBe(false);
      }

      // Malformed stored subjects_json fails closed.
      const badDigest = 'a'.repeat(64);
      await database.execute(
        'INSERT INTO archimancy_consumer_subscriptions (consumer, channel, subjects_digest, subjects_json, updated_at) VALUES (?, ?, ?, ?, ?)',
        'cmd-proc', 'commands', badDigest, '[]', 2_000_000,
      );
      await database.execute(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        'm-bad', 'commands', 'commands.item-6.v1.k1', '{"id":"m-bad"}', 2_000_001,
      );
      await expect(
        pullRegisteredEventStreamMessages(database, {
          consumer: 'cmd-proc',
          channel: 'commands',
          max: 1,
          ackWaitMs: 30_000,
          subjectsDigest: badDigest,
        }, 2_000_002),
      ).rejects.toMatchObject({ code: 'subjects_not_registered' });
    } finally {
      await database.close();
    }
  });
});

describe('isRivetActionNotFoundError', () => {
  it('matches action/action_not_found and excludes infrastructure groups', () => {
    expect(isRivetActionNotFoundError({ group: 'action', code: 'action_not_found', message: 'Action pullRegistered not found' })).toBe(true);
    expect(isRivetActionNotFoundError({ code: 'action.action_not_found', message: 'missing' })).toBe(true);
    expect(isRivetActionNotFoundError({ status: 404, message: 'Action pullRegistered not found' })).toBe(true);
    expect(isRivetActionNotFoundError({ group: 'pool', code: 'action_not_found', message: 'Action pullRegistered not found' })).toBe(false);
    expect(isRivetActionNotFoundError({ group: 'namespace', code: 'not_found', message: 'Namespace missing' })).toBe(false);
    expect(isRivetActionNotFoundError({ group: 'runner', code: 'action_not_found', message: 'Runner missing' })).toBe(false);
  });
});

describe('startRivetDeliveryLoopInternal registered-subjects negotiation', () => {
  it('registers once on subjects_not_registered, shrinks repeated polls to digest-only, and re-registers after eviction', async () => {
    const subjects = Array.from({ length: 200 }, (_, i) => `commands.sample-entity-operation-${String(i).padStart(3, '0')}.v1.`);
    const canonical = canonicalizeEventSubjects(subjects);
    const registered = new Set<string>();
    const pullRegisteredCalls: RivetEventRegisteredPull[] = [];
    const registerCalls: RivetEventSubjectRegistration[] = [];
    const legacyPullCalls: RivetEventPull[] = [];
    const delivered: RivetEventDelivery[] = [];
    let sentMessage = false;

    const fakeClient = {
      applicationEventStream: {
        getOrCreate() {
          return {
            async describe() {
              return { protocol: rivetEventStreamProtocol };
            },
            async pull(request: RivetEventPull) {
              legacyPullCalls.push(request);
              return [];
            },
            async registerSubjects(request: RivetEventSubjectRegistration) {
              registerCalls.push(request);
              registered.add(request.subjectsDigest);
              return { subjectsDigest: request.subjectsDigest, count: request.subjects.length };
            },
            async pullRegistered(request: RivetEventRegisteredPull): Promise<readonly RivetEventDelivery[]> {
              pullRegisteredCalls.push(request);
              if (!registered.has(request.subjectsDigest)) {
                throw Object.assign(new Error('not registered'), { code: 'subjects_not_registered' });
              }
              if (!sentMessage) {
                sentMessage = true;
                return [{ sequence: 1, deliveryCount: 1, subject: 'commands.sample-entity-operation-001.v1.a', envelope: '{}' }];
              }
              // Simulate subscription eviction between polls once.
              if (pullRegisteredCalls.length === 4) {
                registered.delete(request.subjectsDigest);
                throw Object.assign(new Error('evicted'), { code: 'subjects_not_registered' });
              }
              return [];
            },
            async ack() { return true; },
            async nak() { return true; },
            async term() { return true; },
            async deadLetter() { return true; },
            async lag() { return { pending: 0, ackPending: 0, redelivered: 0 }; },
          };
        },
      },
    } as unknown as RivetClient;

    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:1', pool: 'events' },
        stream: 'registered-pull-test',
        pull: { consumer: 'cmd-proc', channel: 'commands', ackWaitMs: 30_000, subjects },
        concurrency: 1,
        pollIntervalMs: 10,
        log: () => undefined,
      },
      async (delivery) => {
        delivered.push(delivery);
      },
      async () => ({ client: fakeClient, async release() {} }),
    );

    const deadline = Date.now() + 5_000;
    while (registerCalls.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await loop.drain();

    expect(legacyPullCalls).toHaveLength(0);
    expect(delivered).toHaveLength(1);
    expect(registerCalls.length).toBeGreaterThanOrEqual(2);
    expect(registerCalls[0]?.subjectsDigest).toBe(canonical.subjectsDigest);
    expect(pullRegisteredCalls.length).toBeGreaterThanOrEqual(4);

    const fullPayloadBytes = JSON.stringify({ consumer: 'cmd-proc', channel: 'commands', max: 1, ackWaitMs: 30_000, subjects }).length;
    const digestPayloadBytes = JSON.stringify(pullRegisteredCalls[0]).length;
    expect(digestPayloadBytes).toBeLessThan(fullPayloadBytes * 0.05);
    expect('subjects' in (pullRegisteredCalls[0] ?? {})).toBe(false);
  });

  it('falls back cleanly to legacy pull WITH full subjects on action_not_found during rolling deploy', async () => {
    const subjects = ['commands.alpha.v1.', 'commands.beta.v1.'];
    let pullRegisteredAttempts = 0;
    const legacyPullCalls: RivetEventPull[] = [];

    const fakeClient = {
      applicationEventStream: {
        getOrCreate() {
          return {
            async describe() { return { protocol: rivetEventStreamProtocol }; },
            async pullRegistered() {
              pullRegisteredAttempts += 1;
              throw Object.assign(new Error('Action pullRegistered not found'), {
                group: 'action',
                code: 'action_not_found',
              });
            },
            async registerSubjects() {
              throw new Error('registerSubjects must not be called after action_not_found on pullRegistered');
            },
            async pull(request: RivetEventPull) {
              legacyPullCalls.push(request);
              return [];
            },
            async ack() { return true; },
            async nak() { return true; },
            async term() { return true; },
            async deadLetter() { return true; },
            async lag() { return { pending: 0, ackPending: 0, redelivered: 0 }; },
          };
        },
      },
    } as unknown as RivetClient;

    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:1', pool: 'events' },
        stream: 'rolling-fallback-test',
        pull: { consumer: 'cmd-proc', channel: 'commands', ackWaitMs: 30_000, subjects },
        concurrency: 1,
        pollIntervalMs: 10,
        log: () => undefined,
      },
      async () => undefined,
      async () => ({ client: fakeClient, async release() {} }),
    );

    const deadline = Date.now() + 5_000;
    while (legacyPullCalls.length < 3 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await loop.drain();

    expect(pullRegisteredAttempts).toBe(1);
    expect(legacyPullCalls.length).toBeGreaterThanOrEqual(3);
    for (const call of legacyPullCalls) {
      expect(call.subjects).toEqual(subjects);
    }
  });

  it('uses legacy pull directly when pull.subjects is omitted', async () => {
    let pullRegisteredCalls = 0;
    let legacyPullCalls = 0;

    const fakeClient = {
      applicationEventStream: {
        getOrCreate() {
          return {
            async describe() { return { protocol: rivetEventStreamProtocol }; },
            async pullRegistered() {
              pullRegisteredCalls += 1;
              return [];
            },
            async registerSubjects() {
              throw new Error('registerSubjects must not be called without subjects');
            },
            async pull() {
              legacyPullCalls += 1;
              return [];
            },
            async ack() { return true; },
            async nak() { return true; },
            async term() { return true; },
            async deadLetter() { return true; },
            async lag() { return { pending: 0, ackPending: 0, redelivered: 0 }; },
          };
        },
      },
    } as unknown as RivetClient;

    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:1', pool: 'events' },
        stream: 'unfiltered-pull-test',
        pull: { consumer: 'evt-consumer', channel: 'events', ackWaitMs: 30_000 },
        concurrency: 1,
        pollIntervalMs: 10,
        log: () => undefined,
      },
      async () => undefined,
      async () => ({ client: fakeClient, async release() {} }),
    );

    const deadline = Date.now() + 5_000;
    while (legacyPullCalls < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await loop.drain();

    expect(pullRegisteredCalls).toBe(0);
    expect(legacyPullCalls).toBeGreaterThanOrEqual(2);
  });
});

describe('Rivet registered-subjects pull on a local engine', () => {
  let engine: LocalRivetEngine | undefined;
  const connection = () => {
    if (!engine) throw new Error('Local Rivet engine did not start.');
    return engine.connection;
  };

  beforeAll(async () => {
    engine = await startLocalRivetEngine();
  }, 90_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('delivers only matching command subjects over real Rivet actors via registerSubjects + pullRegistered', async () => {
    const stream = `registered-subjects-${process.pid}`;
    const publisher = createRivetEventLog({ ...connection(), stream });
    const received: string[] = [];

    const foreignEnvelope = {
      id: 'cmd-foreign-1',
      contract: { name: 'item.delete', version: 'v1' },
      payload: { id: 'item-1' },
      partitionKey: 'k1',
      recordedAt: '2026-12-31T00:00:00.000Z',
    };
    const matchingEnvelope = {
      id: 'cmd-match-1',
      contract: { name: 'item.rename', version: 'v1' },
      payload: { id: 'item-1', title: 'Renamed' },
      partitionKey: 'k1',
      recordedAt: '2026-12-31T00:00:01.000Z',
    };

    expect(rivetEventSubject(foreignEnvelope, 'commands')).toContain('commands.item-delete.v1.');
    let processor: Awaited<ReturnType<typeof startRivetCommandProcessor>> | undefined;
    try {
      await publisher.publish(foreignEnvelope, 'commands');
      await publisher.publish(matchingEnvelope, 'commands');

      processor = await startRivetCommandProcessor({
        ...connection(),
        stream,
        consumer: 'rename-only',
        pollIntervalMs: 20,
        bindings: [
          {
            bindingId: 'rename',
            contract: { name: 'item.rename', version: 'v1' },
            execute: async (_input, delivery) => {
              received.push(delivery.id);
              return { status: 'succeeded' };
            },
            recordTerminalFailure: async () => undefined,
          },
        ],
      });

      const deadline = Date.now() + 20_000;
      while (received.length < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(received).toEqual(['cmd-match-1']);
      const lagDeadline = Date.now() + 5_000;
      let lag = await publisher.consumerLag('rename-only');
      while ((lag.pending > 0 || lag.ackPending > 0) && Date.now() < lagDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        lag = await publisher.consumerLag('rename-only');
      }
      expect(lag).toEqual({ pending: 0, ackPending: 0, redelivered: 0 });
    } finally {
      await processor?.drain();
      await publisher.drain();
    }
  }, 60_000);

  it('evicts the 1st subject digest when a 5th is registered and transparently re-registers without losing events', async () => {
    const sqlite = await openInMemorySqlite();
    const database = wrapRawAccess(sqlite);
    try {
      await migrateEventStreamDatabase(database);
      const sets = Array.from({ length: maxStoredEventStreamSubjectDigests + 1 }, (_, i) =>
        canonicalizeEventSubjects([`commands.set-${String(i)}.v1.`]),
      );
      const firstSet = sets[0]!;
      await database.execute(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        'm-set-0', 'commands', 'commands.set-0.v1.k1', '{"id":"m-set-0"}', 1_000_000,
      );

      for (const [index, set] of sets.entries()) {
        await registerEventStreamSubjects(database, {
          consumer: 'evict-consumer',
          channel: 'commands',
          subjects: set.subjects,
          subjectsDigest: set.subjectsDigest,
        }, 1_000_000 + index);
      }

      // 1st digest was evicted after registering the 5th distinct subject set.
      await expect(
        pullRegisteredEventStreamMessages(database, {
          consumer: 'evict-consumer',
          channel: 'commands',
          max: 4,
          ackWaitMs: 30_000,
          subjectsDigest: firstSet.subjectsDigest,
        }, 1_000_100),
      ).rejects.toMatchObject({ code: 'subjects_not_registered' });

      // Drive the real delivery loop against the evicted SQLite subscription table:
      // pullRegistered throws subjects_not_registered, the loop transparently re-registers,
      // and the pending message is delivered with zero loss.
      const registerCalls: RivetEventSubjectRegistration[] = [];
      const legacyPullCalls: RivetEventPull[] = [];
      const delivered: RivetEventDelivery[] = [];
      let nowMs = 1_000_100;

      const fakeClient = {
        applicationEventStream: {
          getOrCreate() {
            return {
              async describe() {
                return { protocol: rivetEventStreamProtocol };
              },
              async pull(request: RivetEventPull) {
                legacyPullCalls.push(request);
                return [];
              },
              async registerSubjects(request: RivetEventSubjectRegistration) {
                registerCalls.push(request);
                nowMs += 1;
                return registerEventStreamSubjects(database, request, nowMs);
              },
              async pullRegistered(request: RivetEventRegisteredPull) {
                nowMs += 1;
                return pullRegisteredEventStreamMessages(database, request, nowMs);
              },
              async ack() { return true; },
              async nak() { return true; },
              async term() { return true; },
              async deadLetter() { return true; },
              async lag() { return { pending: 0, ackPending: 0, redelivered: 0 }; },
            };
          },
        },
      } as unknown as RivetClient;

      const loop = await startRivetDeliveryLoopInternal(
        {
          connection: { endpoint: 'http://127.0.0.1:1', pool: 'events' },
          stream: 'eviction-recovery-test',
          pull: { consumer: 'evict-consumer', channel: 'commands', ackWaitMs: 30_000, subjects: firstSet.subjects },
          concurrency: 1,
          pollIntervalMs: 10,
          log: () => undefined,
        },
        async (delivery) => {
          delivered.push(delivery);
        },
        async () => ({ client: fakeClient, async release() {} }),
      );

      const deadline = Date.now() + 5_000;
      while (delivered.length < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      await loop.drain();

      expect(legacyPullCalls).toHaveLength(0);
      expect(registerCalls).toHaveLength(1);
      expect(registerCalls[0]?.subjectsDigest).toBe(firstSet.subjectsDigest);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.envelope).toBe('{"id":"m-set-0"}');
    } finally {
      await database.close();
    }
  });
});
