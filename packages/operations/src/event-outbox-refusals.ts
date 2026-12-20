// typecast-file-boundary: refused outbox rows come from the framework-owned archimancy_event_outbox migration and are checked before use.
import type { ApplicationAuthorityPostgresSql } from './postgres.js';

/** An event the event log refused permanently, as its outbox row records it. */
export interface ApplicationEventOutboxRefusalRecord {
  readonly eventId: string;
  readonly sequence: number;
  readonly contractName: string;
  readonly contractVersion: string;
  readonly partitionKey: string;
  readonly createdAt: string;
  /** Later events of the same partition held behind this one, in their original order. */
  readonly heldEvents: number;
  /** The event log's diagnostic: an `archimancy-eventlog-*` code and its message. */
  readonly refusal: { readonly code: string; readonly message: string };
}

export interface ListApplicationEventOutboxRefusalsOptions {
  readonly limit?: number;
}

/**
 * Administrative repository over the events the event log refused
 * permanently. The relay records a refusal on the event's outbox row and
 * passes over it, so the row stays unpublished until an operator acts. The
 * later events of its partition are held behind it, because their consumers
 * rely on the partition's order. Replaying a refused event returns it to the
 * relay, which delivers it under its original id once the event log or the
 * event is fixed and then the held events in their original order; refused
 * again, it keeps them held. Dismissing it settles it undelivered, keeps its
 * refusal, releases the held events, and lets retention remove it.
 */
export class PostgresApplicationEventOutboxRefusalRepository {
  readonly #sql: ApplicationAuthorityPostgresSql;

  constructor(sql: ApplicationAuthorityPostgresSql) {
    this.#sql = sql;
  }

  async list(options: ListApplicationEventOutboxRefusalsOptions = {}): Promise<readonly ApplicationEventOutboxRefusalRecord[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
    const rows = await this.#sql.unsafe(
      `SELECT outbox.id, outbox.sequence, outbox.contract_name, outbox.contract_version, outbox.partition_key, outbox.created_at, outbox.refusal,
  (SELECT count(*)::int FROM archimancy_event_outbox held
    WHERE held.partition_key = outbox.partition_key AND held.published_at IS NULL AND held.refusal IS NULL
      AND (held.created_at, held.id) > (outbox.created_at, outbox.id)) AS held_events
FROM archimancy_event_outbox outbox
WHERE outbox.published_at IS NULL AND outbox.refusal IS NOT NULL
ORDER BY outbox.created_at, outbox.id
LIMIT $1`,
      [limit],
    );
    return rows.map(refusalRecord);
  }

  async count(): Promise<number> {
    const rows = await this.#sql.unsafe(
      'SELECT count(*)::int AS count FROM archimancy_event_outbox WHERE published_at IS NULL AND refusal IS NOT NULL',
      [],
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * Returns a refused event to the relay, which delivers it and then the events held behind it, in order. False
   * when no refused, undelivered event has this id.
   */
  async replay(eventId: string): Promise<boolean> {
    const rows = await this.#sql.unsafe(
      'UPDATE archimancy_event_outbox SET refusal = NULL WHERE id = $1 AND published_at IS NULL AND refusal IS NOT NULL RETURNING id',
      [eventId],
    );
    return rows.length > 0;
  }

  /** Settles a refused event undelivered and releases the events held behind it. False when no refused, undelivered event has this id. */
  async dismiss(eventId: string): Promise<boolean> {
    const rows = await this.#sql.unsafe(
      'UPDATE archimancy_event_outbox SET published_at = now() WHERE id = $1 AND published_at IS NULL AND refusal IS NOT NULL RETURNING id',
      [eventId],
    );
    return rows.length > 0;
  }
}

function refusalRecord(row: Record<string, unknown>): ApplicationEventOutboxRefusalRecord {
  const refusal = typeof row.refusal === 'string' ? JSON.parse(row.refusal) : row.refusal;
  const code = refusal && typeof refusal === 'object' ? Reflect.get(refusal, 'code') : undefined;
  const message = refusal && typeof refusal === 'object' ? Reflect.get(refusal, 'message') : undefined;
  const sequence = Number(row.sequence);
  if (typeof row.id !== 'string' || !Number.isSafeInteger(sequence) || typeof code !== 'string' || typeof message !== 'string') {
    throw new Error(`archimancy-eventlog-outbox-invalid: Refused event outbox row ${String(row.id)} does not record a valid refusal.`);
  }
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : new Date(String(row.created_at)).toISOString();
  return Object.freeze({
    eventId: row.id,
    sequence,
    contractName: String(row.contract_name),
    contractVersion: String(row.contract_version),
    partitionKey: String(row.partition_key),
    createdAt,
    heldEvents: Number(row.held_events ?? 0),
    refusal: Object.freeze({ code, message }),
  });
}
