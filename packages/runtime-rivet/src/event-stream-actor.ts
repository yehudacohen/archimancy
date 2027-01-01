import { createHash } from 'node:crypto';
import { actor, UserError } from 'rivetkit';
import { db, type RawAccess } from 'rivetkit/db';

/**
 * One Rivet actor per event-log stream. The actor's SQLite database is the
 * single durable authority for the ordered log, message-id deduplication and
 * every durable consumer cursor, so appends and delivery settlements are
 * serialized transactions on one key rather than cross-service protocols.
 */
export const rivetEventStreamProtocol = 'archimancy.rivetEventStream/v1alpha1';

export type RivetEventChannel = 'commands' | 'events' | 'dead-letter';

export interface RivetEventAppend {
  readonly messageId: string;
  readonly channel: RivetEventChannel;
  readonly subject: string;
  /** Canonical JSON of the application message envelope. */
  readonly envelope: string;
  /** Messages older than this are pruned; it also bounds the duplicate window. */
  readonly retentionMs: number;
}

export interface RivetEventAppendResult {
  readonly sequence: number;
  readonly duplicate: boolean;
  readonly subject: string;
}

export interface RivetEventPull {
  readonly consumer: string;
  readonly channel: RivetEventChannel;
  readonly max: number;
  readonly ackWaitMs: number;
  /**
   * Subject prefixes this consumer receives; other messages of the channel
   * pass its cursor without a delivery. Absent means every message.
   */
  readonly subjects?: readonly string[];
}

export interface RivetEventSubjectRegistration {
  readonly consumer: string;
  readonly channel: RivetEventChannel;
  /** Non-empty subject prefixes registered for this consumer and channel. */
  readonly subjects: readonly string[];
  /** Lowercase hex SHA-256 of canonical JSON for sorted deduplicated subjects. */
  readonly subjectsDigest: string;
}

export interface RivetEventSubjectRegistrationResult {
  readonly subjectsDigest: string;
  readonly count: number;
}

export interface RivetEventRegisteredPull {
  readonly consumer: string;
  readonly channel: RivetEventChannel;
  readonly max: number;
  readonly ackWaitMs: number;
  /** Lowercase hex SHA-256 of canonical JSON for sorted deduplicated subjects. */
  readonly subjectsDigest: string;
}

export interface CanonicalRivetEventSubjects {
  readonly subjects: readonly string[];
  readonly subjectsJson: string;
  readonly subjectsDigest: string;
}

export interface RivetEventDelivery {
  readonly sequence: number;
  readonly deliveryCount: number;
  readonly subject: string;
  readonly envelope: string;
}

export interface RivetEventSettlement {
  readonly consumer: string;
  readonly sequence: number;
  /** Fences settlements from a delivery that was already superseded by redelivery. */
  readonly deliveryCount: number;
}

export interface RivetEventConsumerLag {
  readonly pending: number;
  readonly ackPending: number;
  readonly redelivered: number;
}

const channels: ReadonlySet<string> = new Set(['commands', 'events', 'dead-letter']);
const maximumPull = 256;
const maximumAppendBatch = 256;
const maximumSubjects = 1024;
// Keep at most 4 subject-set digests per (consumer, channel), ordered by most-recent
// registration (`updated_at DESC`). Registering a 5th distinct set evicts the oldest
// digest; subsequent `pullRegistered` calls for that evicted digest raise
// `subjects_not_registered` so callers transparently re-register without dropping events.
const maxStoredSubjectDigestsPerConsumer = 4;
const subjectsDigestPattern = /^[0-9a-f]{64}$/u;
const scanBatch = 256;
const maxScanPagesPerPull = 4;
const pruneBatch = 256;
const incrementalVacuumPages = 128;

/** @internal Exposed for deterministic subscription-pruning regression tests. */
export const maxStoredEventStreamSubjectDigests = maxStoredSubjectDigestsPerConsumer;

/**
 * Deduplicates and sorts subject prefixes into canonical JSON and computes the
 * SHA-256 digest used by `registerSubjects` and `pullRegistered`.
 */
export function canonicalizeEventSubjects(subjects: readonly string[]): CanonicalRivetEventSubjects {
  const canonical = [...new Set(subjects)].sort();
  const subjectsJson = JSON.stringify(canonical);
  const subjectsDigest = createHash('sha256').update(subjectsJson, 'utf8').digest('hex');
  return { subjects: canonical, subjectsJson, subjectsDigest };
}

async function ensureConsumerSubscriptionsTable(database: Pick<RawAccess, 'execute'>): Promise<void> {
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_consumer_subscriptions (
    consumer TEXT NOT NULL,
    channel TEXT NOT NULL,
    subjects_digest TEXT NOT NULL,
    subjects_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (consumer, channel, subjects_digest)
  )`);
}

/** @internal Exposed for deterministic SQLite schema and query-plan regression tests. */
export const eventStreamScanPageSize = scanBatch;
/** @internal Exposed for deterministic bounded-scan regression tests. */
export const eventStreamMaxScanPagesPerPull = maxScanPagesPerPull;
/** @internal Exposed for deterministic incremental-vacuum regression tests. */
export const eventStreamIncrementalVacuumPages = incrementalVacuumPages;

/**
 * Best-effort incremental vacuum executed outside any write transaction to
 * return freed pages back to disk/cold-store in bounded steps. Never throws.
 * @internal
 */
export async function tryIncrementalVacuum(
  database: Pick<RawAccess, 'execute'>,
  maxPages = incrementalVacuumPages,
): Promise<boolean> {
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) return false;
  try {
    await database.execute(`PRAGMA incremental_vacuum(${String(maxPages)})`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Activates `auto_vacuum = INCREMENTAL` on newly created or empty stream actor
 * databases when RivetKit's migration savepoint prevented changing the SQLite
 * database header inside `onMigrate`. Never runs a blocking `VACUUM` on a
 * populated legacy stream.
 * @internal
 */
export async function ensureEmptyEventStreamIncrementalAutoVacuum(
  database: Pick<RawAccess, 'execute'>,
): Promise<boolean> {
  try {
    const modeRows = await database.execute('PRAGMA auto_vacuum');
    const mode = modeRows[0]?.auto_vacuum;
    if (mode === 2 || mode === 2n) return false;
    const messageRows = await database.execute('SELECT 1 AS present FROM archimancy_messages LIMIT 1');
    if (messageRows.length > 0) return false;
    await database.execute('PRAGMA auto_vacuum = INCREMENTAL');
    await database.execute('VACUUM');
    return true;
  } catch {
    return false;
  }
}

/** @internal Exposed for deterministic SQLite schema and query-plan regression tests. */
export async function migrateEventStreamDatabase(database: RawAccess): Promise<void> {
  try {
    // Takes effect immediately when called outside a transaction on a new database;
    // when RivetKit wraps onMigrate in a savepoint, onWake promotes empty databases.
    await database.execute('PRAGMA auto_vacuum = INCREMENTAL');
  } catch {
    // Best-effort pragma; continue schema creation.
  }
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL UNIQUE,
    channel TEXT NOT NULL,
    subject TEXT NOT NULL,
    envelope TEXT NOT NULL,
    appended_at INTEGER NOT NULL
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_messages_channel ON archimancy_messages (channel, sequence)');
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_messages_channel_subject ON archimancy_messages (channel, sequence, subject)');
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_messages_age ON archimancy_messages (appended_at)');
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_consumers (
    name TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    cursor INTEGER NOT NULL
  )`);
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_deliveries (
    consumer TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    delivery_count INTEGER NOT NULL,
    available_at INTEGER NOT NULL,
    PRIMARY KEY (consumer, sequence)
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_deliveries_due ON archimancy_deliveries (consumer, available_at, sequence)');
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_deliveries_sequence ON archimancy_deliveries (sequence)');
  await ensureConsumerSubscriptionsTable(database);
}

/** Keep active event-stream shard actors warm across idle gaps (1h) without deprecated `noSleep`. */
export const rivetEventStreamSleepTimeoutMs = 3_600_000;

export const applicationEventStream = actor({
  options: {
    sleepTimeout: rivetEventStreamSleepTimeoutMs,
  },
  onWake: async (c) => {
    await ensureEmptyEventStreamIncrementalAutoVacuum(c.db);
    await ensureConsumerSubscriptionsTable(c.db);
  },
  db: db({
    onMigrate: migrateEventStreamDatabase,
  }),
  actions: {
    describe: async () => ({ protocol: rivetEventStreamProtocol }),

    append: async (c, request: RivetEventAppend): Promise<RivetEventAppendResult> => {
      validateAppend(request);
      let prunedCount = 0;
      const result = await c.db.transaction(async (database) => {
        const now = Date.now();
        prunedCount = await prune(database, now - request.retentionMs);
        const existing = await database.execute('SELECT sequence, subject FROM archimancy_messages WHERE message_id = ?', request.messageId);
        if (existing[0]) return { sequence: integer(existing[0].sequence), duplicate: true, subject: text(existing[0].subject) };
        const inserted = await database.execute(
          'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?) RETURNING sequence',
          request.messageId, request.channel, request.subject, request.envelope, now,
        );
        return { sequence: integer(inserted[0]?.sequence), duplicate: false, subject: request.subject };
      }, { name: 'archimancy.event-stream.append' });
      if (prunedCount > 0) {
        await tryIncrementalVacuum(c.db);
      }
      return result;
    },

    appendBatch: async (c, requests: readonly RivetEventAppend[]): Promise<readonly RivetEventAppendResult[]> => {
      if (!Array.isArray(requests)) throw new UserError('Batch append requests must be an array.');
      if (requests.length === 0) return [];
      if (requests.length > maximumAppendBatch) {
        throw new UserError(`Batch append exceeds maximum size ${maximumAppendBatch}.`);
      }
      for (const request of requests) validateAppend(request);
      let prunedCount = 0;
      const results = await c.db.transaction(async (database) => {
        const now = Date.now();
        let pruneBefore = now;
        for (const request of requests) {
          const cutoff = now - request.retentionMs;
          if (cutoff < pruneBefore) pruneBefore = cutoff;
        }
        prunedCount = await prune(database, pruneBefore);
        const entries: RivetEventAppendResult[] = [];
        for (const request of requests) {
          const existing = await database.execute('SELECT sequence, subject FROM archimancy_messages WHERE message_id = ?', request.messageId);
          if (existing[0]) {
            entries.push({ sequence: integer(existing[0].sequence), duplicate: true, subject: text(existing[0].subject) });
            continue;
          }
          const inserted = await database.execute(
            'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?) RETURNING sequence',
            request.messageId, request.channel, request.subject, request.envelope, now,
          );
          entries.push({ sequence: integer(inserted[0]?.sequence), duplicate: false, subject: request.subject });
        }
        return entries;
      }, { name: 'archimancy.event-stream.append-batch' });
      if (prunedCount > 0) {
        await tryIncrementalVacuum(c.db);
      }
      return results;
    },

    pull: async (c, request: RivetEventPull): Promise<readonly RivetEventDelivery[]> => {
      validatePull(request);
      const now = Date.now();
      if (await isEventStreamPullIdle(c.db, request, now)) {
        return [];
      }
      return c.db.transaction(
        async (database) => pullEventStreamMessages(database, request, now),
        { name: 'archimancy.event-stream.pull' },
      );
    },

    registerSubjects: async (
      c,
      request: RivetEventSubjectRegistration,
    ): Promise<RivetEventSubjectRegistrationResult> => {
      const now = Date.now();
      return c.db.transaction(
        async (database) => registerEventStreamSubjects(database, request, now),
        { name: 'archimancy.event-stream.register-subjects' },
      );
    },

    pullRegistered: async (
      c,
      request: RivetEventRegisteredPull,
    ): Promise<readonly RivetEventDelivery[]> => {
      validateRegisteredPull(request);
      const subjectsJson = await lookupRegisteredSubjectsJson(c.db, request);
      const now = Date.now();
      if (await isEventStreamPullIdle(c.db, {
        consumer: request.consumer,
        channel: request.channel,
        max: request.max,
        ackWaitMs: request.ackWaitMs,
      }, now)) {
        return [];
      }
      const subjects = parseStoredSubjects(subjectsJson, request);
      return c.db.transaction(
        async (database) => pullEventStreamMessagesWithSubjects(database, request, subjects, now),
        { name: 'archimancy.event-stream.pull-registered' },
      );
    },

    ack: async (c, settlement: RivetEventSettlement): Promise<boolean> => {
      validateSettlement(settlement);
      return c.db.transaction(async (database) =>
        removeDelivery(database, settlement), { name: 'archimancy.event-stream.ack' });
    },

    nak: async (c, settlement: RivetEventSettlement & { readonly delayMs: number }): Promise<boolean> => {
      validateSettlement(settlement);
      if (!Number.isSafeInteger(settlement.delayMs) || settlement.delayMs < 0) throw new UserError('Retry delay must be a non-negative integer.');
      return c.db.transaction(async (database) => {
        const updated = await database.execute(
          'UPDATE archimancy_deliveries SET available_at = ? WHERE consumer = ? AND sequence = ? AND delivery_count = ? RETURNING sequence',
          Date.now() + settlement.delayMs, settlement.consumer, settlement.sequence, settlement.deliveryCount,
        );
        return updated.length > 0;
      }, { name: 'archimancy.event-stream.nak' });
    },

    term: async (c, settlement: RivetEventSettlement): Promise<boolean> => {
      validateSettlement(settlement);
      return c.db.transaction(async (database) =>
        removeDelivery(database, settlement), { name: 'archimancy.event-stream.term' });
    },

    /** Records the dead letter and retires the source delivery in one transaction. */
    deadLetter: async (c, request: RivetEventSettlement & { readonly deadLetter: RivetEventAppend }): Promise<boolean> => {
      validateSettlement(request);
      validateAppend(request.deadLetter);
      if (request.deadLetter.channel !== 'dead-letter') throw new UserError('Dead letters must use the dead-letter channel.');
      return c.db.transaction(async (database) => {
        const now = Date.now();
        const current = await database.execute(
          'SELECT 1 FROM archimancy_deliveries WHERE consumer = ? AND sequence = ? AND delivery_count = ?',
          request.consumer, request.sequence, request.deliveryCount,
        );
        if (current.length === 0) return false;
        await database.execute(
          'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING',
          request.deadLetter.messageId, request.deadLetter.channel, request.deadLetter.subject, request.deadLetter.envelope, now,
        );
        return removeDelivery(database, request);
      }, { name: 'archimancy.event-stream.dead-letter' });
    },

    lag: async (c, consumer: string): Promise<RivetEventConsumerLag> => {
      if (typeof consumer !== 'string' || consumer.length === 0) throw new UserError('Consumer name is required.');
      return c.db.transaction(async (database) => {
        const rows = await database.execute('SELECT channel, cursor FROM archimancy_consumers WHERE name = ?', consumer);
        const row = rows[0];
        if (!row) throw new UserError(`Event-stream consumer ${consumer} does not exist.`, { code: 'consumer_missing' });
        const pending = await database.execute(
          'SELECT COUNT(*) AS count FROM archimancy_messages WHERE channel = ? AND sequence > ?', text(row.channel), integer(row.cursor),
        );
        const outstanding = await database.execute(
          'SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN delivery_count > 1 THEN 1 ELSE 0 END), 0) AS redelivered FROM archimancy_deliveries WHERE consumer = ?',
          consumer,
        );
        return {
          pending: integer(pending[0]?.count),
          ackPending: integer(outstanding[0]?.count),
          redelivered: integer(outstanding[0]?.redelivered),
        };
      }, { name: 'archimancy.event-stream.lag' });
    },
  },
});

interface ScannedEventRow {
  readonly sequence: number;
  readonly subject: string;
  readonly envelope: string;
}

/**
 * Read-only fast-path check executed before opening a SQLite write transaction on
 * `pull()`. Returns `true` only when the consumer already exists on the expected
 * channel, no redelivery is due, and no message exists past its cursor — avoiding
 * empty write transactions and redundant `INSERT ... ON CONFLICT DO NOTHING`
 * churn on idle streams.
 *
 * @internal Exposed for deterministic idle-pull regression tests.
 */
export async function isEventStreamPullIdle(
  database: RawAccess,
  request: RivetEventPull,
  now: number,
): Promise<boolean> {
  const rows = await database.execute(
    'SELECT channel, cursor FROM archimancy_consumers WHERE name = ?',
    request.consumer,
  );
  const row = rows[0];
  if (!row) return false;
  if (text(row.channel) !== request.channel) {
    throw new UserError(`Event-stream consumer ${request.consumer} is bound to another channel.`, { code: 'consumer_incompatible' });
  }
  const due = await database.execute(
    'SELECT 1 FROM archimancy_deliveries WHERE consumer = ? AND available_at <= ? LIMIT 1',
    request.consumer, now,
  );
  if (due.length > 0) return false;
  const fresh = await database.execute(
    'SELECT 1 FROM archimancy_messages WHERE channel = ? AND sequence > ? LIMIT 1',
    request.channel, integer(row.cursor),
  );
  return fresh.length === 0;
}

/** @internal Exposed for deterministic pull-transaction and bounded-scan regression tests. */
export async function pullEventStreamMessages(
  database: RawAccess,
  request: RivetEventPull,
  now: number,
): Promise<readonly RivetEventDelivery[]> {
  const subjects = request.subjects ? [...new Set(request.subjects)] : [];
  return pullEventStreamMessagesWithSubjects(database, request, subjects, now);
}

/** @internal Exposed for deterministic subscription-registration regression tests. */
export async function registerEventStreamSubjects(
  database: RawAccess,
  request: RivetEventSubjectRegistration,
  now: number,
): Promise<RivetEventSubjectRegistrationResult> {
  validateSubjectRegistration(request);
  const canonical = canonicalizeEventSubjects(request.subjects);
  if (request.subjectsDigest !== canonical.subjectsDigest) {
    throw new UserError('Event stream subject digest mismatch.', { code: 'subjects_digest_mismatch' });
  }
  await ensureConsumerSubscriptionsTable(database);
  const latestRows = await database.execute(
    'SELECT COALESCE(MAX(updated_at), 0) AS latest FROM archimancy_consumer_subscriptions WHERE consumer = ? AND channel = ?',
    request.consumer, request.channel,
  );
  const latest = integer(latestRows[0]?.latest ?? 0);
  const updatedAt = Math.max(now, latest + 1);
  await database.execute(
    `INSERT INTO archimancy_consumer_subscriptions (consumer, channel, subjects_digest, subjects_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (consumer, channel, subjects_digest)
     DO UPDATE SET subjects_json = excluded.subjects_json, updated_at = excluded.updated_at`,
    request.consumer, request.channel, canonical.subjectsDigest, canonical.subjectsJson, updatedAt,
  );
  await database.execute(
    `DELETE FROM archimancy_consumer_subscriptions
     WHERE consumer = ? AND channel = ?
       AND subjects_digest NOT IN (
         SELECT subjects_digest
         FROM archimancy_consumer_subscriptions
         WHERE consumer = ? AND channel = ?
         ORDER BY updated_at DESC, subjects_digest ASC
         LIMIT ?
       )`,
    request.consumer, request.channel, request.consumer, request.channel, maxStoredSubjectDigestsPerConsumer,
  );
  return { subjectsDigest: canonical.subjectsDigest, count: canonical.subjects.length };
}

/** @internal Exposed for deterministic registered-pull regression tests. */
export async function pullRegisteredEventStreamMessages(
  database: RawAccess,
  request: RivetEventRegisteredPull,
  now: number,
): Promise<readonly RivetEventDelivery[]> {
  validateRegisteredPull(request);
  const subjectsJson = await lookupRegisteredSubjectsJson(database, request);
  if (await isEventStreamPullIdle(database, {
    consumer: request.consumer,
    channel: request.channel,
    max: request.max,
    ackWaitMs: request.ackWaitMs,
  }, now)) {
    return [];
  }
  const subjects = parseStoredSubjects(subjectsJson, request);
  return pullEventStreamMessagesWithSubjects(database, request, subjects, now);
}

async function lookupRegisteredSubjectsJson(
  database: Pick<RawAccess, 'execute'>,
  request: Pick<RivetEventRegisteredPull, 'consumer' | 'channel' | 'subjectsDigest'>,
): Promise<string> {
  let rows: Record<string, unknown>[];
  try {
    rows = await database.execute(
      'SELECT subjects_json FROM archimancy_consumer_subscriptions WHERE consumer = ? AND channel = ? AND subjects_digest = ?',
      request.consumer, request.channel, request.subjectsDigest,
    );
  } catch (cause) {
    if (cause instanceof Error && /no such table/iu.test(cause.message)) {
      throw new UserError(
        `Event-stream subjects ${request.subjectsDigest} are not registered for consumer ${request.consumer}.`,
        { code: 'subjects_not_registered' },
      );
    }
    throw cause;
  }
  const row = rows[0];
  if (!row || typeof row.subjects_json !== 'string') {
    throw new UserError(
      `Event-stream subjects ${request.subjectsDigest} are not registered for consumer ${request.consumer}.`,
      { code: 'subjects_not_registered' },
    );
  }
  return row.subjects_json;
}

function parseStoredSubjects(
  subjectsJson: string,
  request: Pick<RivetEventRegisteredPull, 'consumer' | 'subjectsDigest'>,
): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(subjectsJson);
  } catch {
    throw new UserError(
      `Event-stream subjects ${request.subjectsDigest} are not registered for consumer ${request.consumer}.`,
      { code: 'subjects_not_registered' },
    );
  }
  if (
    !Array.isArray(parsed)
    || parsed.length === 0
    || parsed.some((entry) => typeof entry !== 'string' || entry.length === 0)
  ) {
    throw new UserError(
      `Event-stream subjects ${request.subjectsDigest} are not registered for consumer ${request.consumer}.`,
      { code: 'subjects_not_registered' },
    );
  }
  return parsed;
}

async function pullEventStreamMessagesWithSubjects(
  database: RawAccess,
  request: Pick<RivetEventPull, 'consumer' | 'channel' | 'max' | 'ackWaitMs'>,
  subjects: readonly string[],
  now: number,
): Promise<readonly RivetEventDelivery[]> {
  const cursor = await ensureConsumer(database, request.consumer, request.channel);
  const due = await database.execute(
    `SELECT d.sequence, d.delivery_count, m.subject, m.envelope FROM archimancy_deliveries d
     JOIN archimancy_messages m ON m.sequence = d.sequence
     WHERE d.consumer = ? AND d.available_at <= ? ORDER BY d.sequence LIMIT ?`,
    request.consumer, now, request.max,
  );
  const deliveries: RivetEventDelivery[] = [];
  for (const row of due) {
    const sequence = integer(row.sequence);
    const deliveryCount = integer(row.delivery_count) + 1;
    await database.execute(
      'UPDATE archimancy_deliveries SET delivery_count = ?, available_at = ? WHERE consumer = ? AND sequence = ?',
      deliveryCount, now + request.ackWaitMs, request.consumer, sequence,
    );
    deliveries.push({ sequence, deliveryCount, subject: text(row.subject), envelope: text(row.envelope) });
  }
  const remaining = request.max - deliveries.length;
  if (remaining > 0) {
    const { fresh, nextCursor } = await readFreshMessages(database, request.channel, cursor, remaining, subjects);
    for (const row of fresh) {
      await database.execute(
        'INSERT INTO archimancy_deliveries (consumer, sequence, delivery_count, available_at) VALUES (?, ?, 1, ?)',
        request.consumer, row.sequence, now + request.ackWaitMs,
      );
      deliveries.push({ sequence: row.sequence, deliveryCount: 1, subject: row.subject, envelope: row.envelope });
    }
    if (nextCursor > cursor) {
      await database.execute('UPDATE archimancy_consumers SET cursor = ? WHERE name = ?', nextCursor, request.consumer);
    }
  }
  return deliveries;
}

/**
 * Scan fresh channel messages in bounded index-only pages (`(channel, sequence, subject)`)
 * using only three SQL bind parameters regardless of how many subject prefixes the consumer
 * subscribes to. Envelopes are fetched by primary key ONLY for matched sequences so skipping
 * large historical payloads never pulls overflow pages or exceeds a single transaction's
 * memory/page budget; the caller still commits `nextCursor` even when `fresh` is empty.
 */
async function readFreshMessages(
  database: RawAccess,
  channel: RivetEventChannel,
  cursor: number,
  remaining: number,
  subjects: readonly string[],
): Promise<{ readonly fresh: readonly ScannedEventRow[]; readonly nextCursor: number }> {
  if (subjects.length === 0) {
    const rows = await database.execute(
      'SELECT sequence, subject, envelope FROM archimancy_messages WHERE channel = ? AND sequence > ? ORDER BY sequence LIMIT ?',
      channel, cursor, remaining,
    );
    const fresh = rows.map(row => ({
      sequence: integer(row.sequence),
      subject: text(row.subject),
      envelope: text(row.envelope),
    }));
    return { fresh, nextCursor: fresh.at(-1)?.sequence ?? cursor };
  }
  const matchedSequences: number[] = [];
  let scanCursor = cursor;
  const pageLimit = Math.max(remaining, scanBatch);
  for (let scannedPages = 0; scannedPages < maxScanPagesPerPull; scannedPages += 1) {
    const page = await database.execute(
      'SELECT sequence, subject FROM archimancy_messages WHERE channel = ? AND sequence > ? ORDER BY sequence LIMIT ?',
      channel, scanCursor, pageLimit,
    );
    if (page.length === 0) break;
    for (const row of page) {
      const sequence = integer(row.sequence);
      const subject = text(row.subject);
      scanCursor = sequence;
      if (subjects.some(prefix => subject.startsWith(prefix))) {
        matchedSequences.push(sequence);
        if (matchedSequences.length >= remaining) {
          const fresh = await loadEnvelopesBySequence(database, matchedSequences);
          return { fresh, nextCursor: scanCursor };
        }
      }
    }
    if (page.length < pageLimit) break;
  }
  const fresh = await loadEnvelopesBySequence(database, matchedSequences);
  return { fresh, nextCursor: scanCursor };
}

async function loadEnvelopesBySequence(
  database: RawAccess,
  sequences: readonly number[],
): Promise<readonly ScannedEventRow[]> {
  if (sequences.length === 0) return [];
  const placeholders = sequences.map(() => '?').join(', ');
  const rows = await database.execute(
    `SELECT sequence, subject, envelope FROM archimancy_messages WHERE sequence IN (${placeholders}) ORDER BY sequence`,
    ...sequences,
  );
  return rows.map(row => ({
    sequence: integer(row.sequence),
    subject: text(row.subject),
    envelope: text(row.envelope),
  }));
}

async function ensureConsumer(database: RawAccess, consumer: string, channel: RivetEventChannel): Promise<number> {
  const existing = await database.execute('SELECT channel, cursor FROM archimancy_consumers WHERE name = ?', consumer);
  let row = existing[0];
  if (!row) {
    await database.execute(
      'INSERT INTO archimancy_consumers (name, channel, cursor) VALUES (?, ?, 0) ON CONFLICT (name) DO NOTHING',
      consumer, channel,
    );
    const inserted = await database.execute('SELECT channel, cursor FROM archimancy_consumers WHERE name = ?', consumer);
    row = inserted[0];
  }
  if (!row || text(row.channel) !== channel) {
    throw new UserError(`Event-stream consumer ${consumer} is bound to another channel.`, { code: 'consumer_incompatible' });
  }
  return integer(row.cursor);
}

async function removeDelivery(database: RawAccess, settlement: RivetEventSettlement): Promise<boolean> {
  const removed = await database.execute(
    'DELETE FROM archimancy_deliveries WHERE consumer = ? AND sequence = ? AND delivery_count = ? RETURNING sequence',
    settlement.consumer, settlement.sequence, settlement.deliveryCount,
  );
  return removed.length > 0;
}

/** Limits-style retention: expired messages and their outstanding deliveries leave together. */
async function prune(database: RawAccess, before: number): Promise<number> {
  const expired = await database.execute(
    'SELECT sequence FROM archimancy_messages WHERE appended_at < ? ORDER BY appended_at, sequence LIMIT ?', before, pruneBatch,
  );
  if (expired.length === 0) return 0;
  const sequences = expired.map(row => integer(row.sequence));
  const placeholders = sequences.map(() => '?').join(', ');
  await database.execute(`DELETE FROM archimancy_deliveries WHERE sequence IN (${placeholders})`, ...sequences);
  await database.execute(`DELETE FROM archimancy_messages WHERE sequence IN (${placeholders})`, ...sequences);
  return sequences.length;
}

function validateAppend(request: RivetEventAppend): void {
  if (!request || typeof request.messageId !== 'string' || request.messageId.length === 0
    || !channels.has(request.channel) || typeof request.subject !== 'string' || typeof request.envelope !== 'string'
    || !Number.isSafeInteger(request.retentionMs) || request.retentionMs <= 0) {
    throw new UserError('Event append requires a message id, channel, subject, envelope and positive retention.');
  }
}

function validatePull(request: RivetEventPull): void {
  if (!request || typeof request.consumer !== 'string' || request.consumer.length === 0 || !channels.has(request.channel)
    || !Number.isSafeInteger(request.max) || request.max < 1 || request.max > maximumPull
    || !Number.isSafeInteger(request.ackWaitMs) || request.ackWaitMs < 1
    || (request.subjects !== undefined && (!Array.isArray(request.subjects) || request.subjects.length > maximumSubjects
      || request.subjects.some(subject => typeof subject !== 'string' || subject.length === 0 || subject.length > 512)))) {
    throw new UserError(`Event pull requires a consumer, channel, batch size 1-${maximumPull}, positive ack wait and at most ${maximumSubjects} subject prefixes.`);
  }
}

function validateSubjectRegistration(request: RivetEventSubjectRegistration): void {
  if (
    !request
    || typeof request.consumer !== 'string'
    || request.consumer.length === 0
    || !channels.has(request.channel)
    || !Array.isArray(request.subjects)
    || request.subjects.length === 0
    || request.subjects.length > maximumSubjects
    || request.subjects.some((subject) => typeof subject !== 'string' || subject.length === 0 || subject.length > 512)
    || typeof request.subjectsDigest !== 'string'
    || !subjectsDigestPattern.test(request.subjectsDigest)
  ) {
    throw new UserError(`Event subject registration requires a consumer, channel, 1-${maximumSubjects} subject prefixes, and a 64-character hex SHA-256 digest.`);
  }
}

function validateRegisteredPull(request: RivetEventRegisteredPull): void {
  if (
    !request
    || typeof request.consumer !== 'string'
    || request.consumer.length === 0
    || !channels.has(request.channel)
    || !Number.isSafeInteger(request.max)
    || request.max < 1
    || request.max > maximumPull
    || !Number.isSafeInteger(request.ackWaitMs)
    || request.ackWaitMs < 1
    || typeof request.subjectsDigest !== 'string'
    || !subjectsDigestPattern.test(request.subjectsDigest)
  ) {
    throw new UserError(`Event registered pull requires a consumer, channel, batch size 1-${maximumPull}, positive ack wait, and a 64-character hex SHA-256 digest.`);
  }
}

function validateSettlement(settlement: RivetEventSettlement): void {
  if (!settlement || typeof settlement.consumer !== 'string' || settlement.consumer.length === 0
    || !Number.isSafeInteger(settlement.sequence) || !Number.isSafeInteger(settlement.deliveryCount) || settlement.deliveryCount < 1) {
    throw new UserError('Event settlement requires a consumer, sequence and delivery count.');
  }
}

function integer(value: unknown): number {
  const result = typeof value === 'bigint' ? Number(value) : value;
  if (typeof result !== 'number' || !Number.isSafeInteger(result)) throw new Error('Event stream row held a non-integer value.');
  return result;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Event stream row held a non-text value.');
  return value;
}
