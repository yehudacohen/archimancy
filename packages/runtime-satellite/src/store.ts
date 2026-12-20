// typecast-file-boundary: outbox rows come from the framework-owned archimancy_event_outbox migration and are shape-checked before use.
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { applicationEventOutboxEnvelopeSql, applicationEventOutboxSourceSql } from '@archimancy/archimancy/processor-runtime';
import type { SatelliteOutboxEntry } from './tether.js';

/**
 * The local outbox of events waiting for the hub, in local-sequence order.
 * Delivery is at least once: an entry stays until `mark` records it relayed.
 */
export interface SatelliteOutbox {
  /** The oldest unrelayed entries, in local-sequence order. */
  read(limit: number): Promise<readonly SatelliteOutboxEntry[]>;
  /** Records entries relayed (or kept local). Marking twice is harmless. */
  mark(ids: readonly string[]): Promise<void>;
  /** Highest local sequence committed so far, relayed or not. */
  through(): Promise<number>;
  pending(): Promise<number>;
}

/** What a satellite's store provides. Which one ships is decided by use (design 3.1). */
export type SatelliteStore =
  | { readonly kind: 'none'; close(): Promise<void> }
  | SatelliteRelationalStore;

/**
 * Has models: a PostgreSQL-compatible database behind the framework's own
 * `ApplicationPostgresSql` seam. PGlite on a satellite, Postgres in a cluster.
 */
export interface SatelliteRelationalStore {
  readonly kind: 'pglite' | 'postgres';
  readonly sql: ApplicationPostgresSql;
  readonly outbox: SatelliteOutbox;
  close(): Promise<void>;
}

function envelopeOf(value: unknown, id: string): ApplicationMessageEnvelope<object> {
  const envelope = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!envelope || typeof envelope !== 'object' || Reflect.get(envelope, 'id') !== id
    || typeof Reflect.get(envelope, 'contract') !== 'object' || typeof Reflect.get(envelope, 'payload') !== 'object') {
    throw new Error(`SATELLITE_OUTBOX_ROW_INVALID: outbox row ${id} has no valid envelope.`);
  }
  return envelope as ApplicationMessageEnvelope<object>;
}

/**
 * The relational outbox is the framework's own `archimancy_event_outbox`. The
 * command kernel writes it in the operation's transaction; its `sequence`
 * identity column is the install's local sequence (PGlite commits one writer
 * at a time) and `published_at` marks a row relayed, as the framework relay
 * does. Withheld recovery rows are skipped exactly as that relay skips them.
 */
export function relationalSatelliteOutbox(sql: ApplicationPostgresSql): SatelliteOutbox {
  const unrelayed = `outbox.published_at IS NULL AND (outbox.envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'`;
  return Object.freeze({
    async read(limit: number) {
      // An outbox row of an event on the public stream reads its envelope from the stream row.
      const rows = await sql.unsafe(`SELECT outbox.id, outbox.sequence, ${applicationEventOutboxEnvelopeSql} AS envelope FROM ${applicationEventOutboxSourceSql} WHERE ${unrelayed} ORDER BY outbox.sequence LIMIT $1`, [limit]);
      return rows.map((row) => {
        const id = String(row.id);
        const localSequence = Number(row.sequence);
        if (!Number.isSafeInteger(localSequence)) throw new Error(`SATELLITE_OUTBOX_ROW_INVALID: outbox row ${id} has no local sequence.`);
        return Object.freeze({ localSequence, envelope: envelopeOf(row.envelope, id) });
      });
    },
    async mark(ids: readonly string[]) {
      if (ids.length === 0) return;
      await sql.unsafe('UPDATE archimancy_event_outbox SET published_at = now() WHERE id = ANY($1::text[]) AND published_at IS NULL', [[...ids]]);
    },
    async through() {
      const [row] = await sql.unsafe('SELECT coalesce(max(sequence), 0) AS through FROM archimancy_event_outbox', []);
      return Number(row?.through ?? 0);
    },
    async pending() {
      const [row] = await sql.unsafe(`SELECT count(*) AS pending FROM archimancy_event_outbox outbox WHERE ${unrelayed}`, []);
      return Number(row?.pending ?? 0);
    },
  });
}
