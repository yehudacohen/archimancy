// typecast-file-boundary: PostgreSQL dead-letter rows are validated and normalized before restoring typed administrative records.
import { randomUUID } from 'node:crypto';
import {
  assertApplicationEventPayloadSize,
} from './event-payload-limits.js';
import type {
  ApplicationAuthorityPostgresSql,
} from './postgres.js';

export type ApplicationStreamDeadLetterCode =
  | 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE'
  | 'ARCHIMANCY_STREAM_POISON_EVENT'
  | 'ARCHIMANCY_STREAM_PROCESSOR_FAILED';

export interface ApplicationStreamDeadLetterDiagnostic {
  readonly code: ApplicationStreamDeadLetterCode | string;
  readonly message: string;
  readonly processorName: string;
  readonly contractName: string;
  readonly contractVersion: string;
  readonly eventId: string;
  readonly sequence: number;
  readonly payloadBytes?: number;
  readonly maxPayloadBytes?: number;
}

export interface ApplicationStreamDeadLetterRecord {
  readonly processor: string;
  readonly stream: string;
  readonly eventId: string;
  readonly sequence: number;
  readonly partitionKey: string;
  readonly recordedAt: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly error: string;
  readonly diagnostic?: ApplicationStreamDeadLetterDiagnostic;
  readonly failedAt: string;
}

export interface ListApplicationStreamDeadLettersOptions {
  readonly processor?: string;
  readonly stream?: string;
  readonly limit?: number;
}

export interface CountApplicationStreamDeadLettersOptions {
  readonly processor?: string;
  readonly stream?: string;
}

export interface ReplayApplicationStreamDeadLetterOptions {
  readonly processor: string;
  readonly stream: string;
  readonly eventId: string;
  /**
   * Optional direct replay callback. When supplied, the callback executes
   * against the stored dead-letter record and the dead-letter row is deleted
   * on success (or updated with incremented attempts on failure).
   *
   * When omitted, the dead-lettered event is re-enqueued into
   * `archimancy_public_stream_events` so the live stream processor consumes it,
   * and the dead-letter row is deleted atomically in the same transaction.
   */
  readonly execute?: (record: ApplicationStreamDeadLetterRecord) => void | Promise<void>;
  /**
   * Optional replacement payload used when re-enqueuing an oversized or
   * malformed event after repair.
   */
  readonly payloadOverride?: Readonly<Record<string, unknown>>;
  /** Optional payload byte-size ceiling for re-enqueued replay events. */
  readonly maxPayloadBytes?: number;
}

export interface ReplayApplicationStreamDeadLetterResult {
  readonly replayed: true;
  readonly mode: 'direct' | 'reenqueued';
  readonly record: ApplicationStreamDeadLetterRecord;
  readonly replayEventId?: string;
  readonly replaySequence?: number;
}

const DEAD_LETTER_DIAGNOSTIC_PREFIX = 'archimancy.dead-letter/v1 ';

export function formatApplicationStreamDeadLetterError(
  diagnostic: ApplicationStreamDeadLetterDiagnostic,
): string {
  const serialized = JSON.stringify(diagnostic);
  return `${DEAD_LETTER_DIAGNOSTIC_PREFIX}${serialized}`.slice(0, 4_000);
}

export function parseApplicationStreamDeadLetterDiagnostic(
  error: string,
): ApplicationStreamDeadLetterDiagnostic | undefined {
  if (!error.startsWith(DEAD_LETTER_DIAGNOSTIC_PREFIX)) return undefined;
  try {
    const parsed: unknown = JSON.parse(error.slice(DEAD_LETTER_DIAGNOSTIC_PREFIX.length));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const code = Reflect.get(parsed, 'code');
    const message = Reflect.get(parsed, 'message');
    const processorName = Reflect.get(parsed, 'processorName');
    const contractName = Reflect.get(parsed, 'contractName');
    const contractVersion = Reflect.get(parsed, 'contractVersion');
    const eventId = Reflect.get(parsed, 'eventId');
    const sequence = Reflect.get(parsed, 'sequence');
    if (
      typeof code !== 'string'
      || typeof message !== 'string'
      || typeof processorName !== 'string'
      || typeof contractName !== 'string'
      || typeof contractVersion !== 'string'
      || typeof eventId !== 'string'
      || typeof sequence !== 'number'
    ) {
      return undefined;
    }
    const payloadBytes = Reflect.get(parsed, 'payloadBytes');
    const maxPayloadBytes = Reflect.get(parsed, 'maxPayloadBytes');
    return Object.freeze({
      code,
      message,
      processorName,
      contractName,
      contractVersion,
      eventId,
      sequence,
      ...(typeof payloadBytes === 'number' ? { payloadBytes } : {}),
      ...(typeof maxPayloadBytes === 'number' ? { maxPayloadBytes } : {}),
    });
  } catch {
    return undefined;
  }
}

export function splitStreamContractNameAndVersion(stream: string): {
  readonly contractName: string;
  readonly contractVersion: string;
} {
  const lastDot = stream.lastIndexOf('.');
  if (lastDot > 0 && lastDot < stream.length - 1) {
    return {
      contractName: stream.slice(0, lastDot),
      contractVersion: stream.slice(lastDot + 1),
    };
  }
  return { contractName: stream, contractVersion: 'v1' };
}

/**
 * Administrative repository over the canonical
 * `archimancy_stream_processor_dead_letters` table. Lets Operations list,
 * inspect, dismiss, and replay dead-lettered stream processor events without
 * duplicating storage.
 */
export class PostgresApplicationStreamDeadLetterRepository {
  readonly #sql: ApplicationAuthorityPostgresSql;

  constructor(sql: ApplicationAuthorityPostgresSql) {
    this.#sql = sql;
  }

  async list(
    options: ListApplicationStreamDeadLettersOptions = {},
  ): Promise<readonly ApplicationStreamDeadLetterRecord[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.processor) {
      params.push(options.processor);
      clauses.push(`processor = $${params.length}`);
    }
    if (options.stream) {
      params.push(options.stream);
      clauses.push(`stream = $${params.length}`);
    }
    params.push(limit);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.#sql.unsafe(
      `SELECT processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error, failed_at
FROM archimancy_stream_processor_dead_letters
${where}
ORDER BY failed_at DESC, sequence DESC
LIMIT $${params.length}`,
      params,
    );
    return rows.map(normalizeDeadLetterRow);
  }

  async get(
    processor: string,
    stream: string,
    eventId: string,
  ): Promise<ApplicationStreamDeadLetterRecord | undefined> {
    const rows = await this.#sql.unsafe(
      `SELECT processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error, failed_at
FROM archimancy_stream_processor_dead_letters
WHERE processor = $1 AND stream = $2 AND event_id = $3`,
      [processor, stream, eventId],
    );
    return rows[0] ? normalizeDeadLetterRow(rows[0]) : undefined;
  }

  async count(
    options: CountApplicationStreamDeadLettersOptions = {},
  ): Promise<number> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.processor) {
      params.push(options.processor);
      clauses.push(`processor = $${params.length}`);
    }
    if (options.stream) {
      params.push(options.stream);
      clauses.push(`stream = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.#sql.unsafe(
      `SELECT count(*)::int AS count FROM archimancy_stream_processor_dead_letters ${where}`,
      params,
    );
    return Number(rows[0]?.count ?? 0);
  }

  async dismiss(
    processor: string,
    stream: string,
    eventId: string,
  ): Promise<boolean> {
    const rows = await this.#sql.unsafe(
      `DELETE FROM archimancy_stream_processor_dead_letters
WHERE processor = $1 AND stream = $2 AND event_id = $3
RETURNING event_id`,
      [processor, stream, eventId],
    );
    return rows.length > 0;
  }

  async replay(
    options: ReplayApplicationStreamDeadLetterOptions,
  ): Promise<ReplayApplicationStreamDeadLetterResult> {
    if (options.execute) {
      const record = await this.get(options.processor, options.stream, options.eventId);
      if (!record) {
        throw new Error(
          `ARCHIMANCY_STREAM_DEAD_LETTER_NOT_FOUND: No dead letter for processor ${options.processor}, stream ${options.stream}, event ${options.eventId}.`,
        );
      }
      const effectiveRecord: ApplicationStreamDeadLetterRecord = options.payloadOverride
        ? Object.freeze({ ...record, payload: options.payloadOverride })
        : record;
      try {
        await options.execute(effectiveRecord);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        await this.#sql.unsafe(
          `UPDATE archimancy_stream_processor_dead_letters
SET attempts = attempts + 1, error = $4, failed_at = now()
WHERE processor = $1 AND stream = $2 AND event_id = $3`,
          [options.processor, options.stream, options.eventId, message.slice(0, 4_000)],
        );
        throw cause;
      }
      await this.dismiss(options.processor, options.stream, options.eventId);
      return { replayed: true, mode: 'direct', record: effectiveRecord };
    }

    return this.#sql.begin(async (transaction) => {
      const locked = await transaction.unsafe(
        `SELECT processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error, failed_at
FROM archimancy_stream_processor_dead_letters
WHERE processor = $1 AND stream = $2 AND event_id = $3
FOR UPDATE`,
        [options.processor, options.stream, options.eventId],
      );
      if (!locked[0]) {
        throw new Error(
          `ARCHIMANCY_STREAM_DEAD_LETTER_NOT_FOUND: No dead letter for processor ${options.processor}, stream ${options.stream}, event ${options.eventId}.`,
        );
      }
      const record = normalizeDeadLetterRow(locked[0]);
      const replayPayload = options.payloadOverride ?? record.payload;
      const fallbackContract = splitStreamContractNameAndVersion(record.stream);
      const originalRows = await transaction.unsafe(
        `SELECT contract_name, contract_version, envelope, context_digest
FROM archimancy_public_stream_events
WHERE id = $1
LIMIT 1`,
        [record.eventId],
      );
      const original = originalRows[0];
      const contractName =
        typeof original?.contract_name === 'string' && original.contract_name.length > 0
          ? original.contract_name
          : record.diagnostic?.contractName ?? fallbackContract.contractName;
      const contractVersion =
        typeof original?.contract_version === 'string' && original.contract_version.length > 0
          ? original.contract_version
          : record.diagnostic?.contractVersion ?? fallbackContract.contractVersion;
      assertApplicationEventPayloadSize(replayPayload, {
        contractName,
        contractVersion,
        ...(options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {}),
      });
      const replayEventId = `${record.eventId}:replay:${randomUUID().slice(0, 8)}`;
      const recordedAt = new Date().toISOString();
      const baseEnvelope =
        original?.envelope && typeof original.envelope === 'object' && !Array.isArray(original.envelope)
          ? (original.envelope as Record<string, unknown>)
          : {};
      const replayEnvelope = {
        ...baseEnvelope,
        id: replayEventId,
        contract: { name: contractName, version: contractVersion },
        recordedAt,
        partitionKey: record.partitionKey,
        replayOf: record.eventId,
      };
      const contextDigest =
        typeof original?.context_digest === 'string' && original.context_digest.length > 0
          ? original.context_digest
          : null;
      const inserted = await transaction.unsafe(
        `INSERT INTO archimancy_public_stream_events
  (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::timestamptz)
RETURNING sequence`,
        [
          replayEventId,
          contractName,
          contractVersion,
          record.partitionKey,
          JSON.stringify(replayEnvelope),
          JSON.stringify(replayPayload),
          contextDigest,
          recordedAt,
        ],
      );
      await transaction.unsafe(
        `DELETE FROM archimancy_stream_processor_dead_letters
WHERE processor = $1 AND stream = $2 AND event_id = $3`,
        [options.processor, options.stream, options.eventId],
      );
      const replaySequence = Number(inserted[0]?.sequence ?? 0);
      return {
        replayed: true,
        mode: 'reenqueued',
        record,
        replayEventId,
        replaySequence,
      };
    });
  }
}

function normalizeDeadLetterRow(row: Record<string, unknown>): ApplicationStreamDeadLetterRecord {
  const error = String(row.error ?? '');
  const diagnostic = parseApplicationStreamDeadLetterDiagnostic(error);
  const recordedAt =
    row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at ?? '');
  const failedAt =
    row.failed_at instanceof Date ? row.failed_at.toISOString() : String(row.failed_at ?? '');
  let payload: unknown = row.payload;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      // Keep raw string when stored payload is non-JSON text.
    }
  }
  return Object.freeze({
    processor: String(row.processor ?? ''),
    stream: String(row.stream ?? ''),
    eventId: String(row.event_id ?? ''),
    sequence: Number(row.sequence ?? 0),
    partitionKey: String(row.partition_key ?? ''),
    recordedAt,
    payload,
    attempts: Number(row.attempts ?? 0),
    error,
    ...(diagnostic ? { diagnostic } : {}),
    failedAt,
  });
}
