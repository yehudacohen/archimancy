// typecast-file-boundary: PostgreSQL catalog/bookkeeping rows are structurally normalized before archival serialization.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  applicationArchivableCommandBookkeepingTables,
  applicationBookkeepingArchiveReceiptsTable,
  applicationCommandBookkeepingRetention,
  type ApplicationCommandBookkeepingRetention,
  type ApplicationCommandBookkeepingRetentionKind,
} from '@archimancy/operations';
import { createIcebergS3ObjectStorage } from './application-lakehouse-iceberg.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';

export const bookkeepingArchiveFormatJsonlGzip = 'jsonl+gzip' as const;

export interface PostgresBookkeepingArchiveSink {
  putObject(uri: string, bytes: Uint8Array, contentType: string, signal?: AbortSignal): Promise<void>;
}

export interface BookkeepingArchivePartReceipt {
  readonly uri: string;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface BookkeepingArchivePartitionManifest {
  readonly apiVersion: 'archimancy.bookkeepingArchiveManifest/v1alpha1';
  readonly application: string;
  readonly table: string;
  readonly partition: string;
  readonly lowerBound: string | null;
  readonly upperBound: string;
  readonly format: typeof bookkeepingArchiveFormatJsonlGzip;
  readonly duckDbGlob: string;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly partCount: number;
  readonly sha256: string;
  readonly parts: readonly BookkeepingArchivePartReceipt[];
  readonly archivedAt: string;
}

export interface ArchivedBookkeepingPartitionResult {
  readonly table: string;
  readonly partition: string;
  readonly upperBound: string;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly partCount: number;
  readonly sha256: string;
  readonly archiveUri: string;
  readonly format: string;
}

export interface ArchivePostgresBookkeepingOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly application: string;
  readonly sink: PostgresBookkeepingArchiveSink;
  /** Base URI without trailing slash (`s3://bucket/prefix/bookkeeping-archive/app` or `file:///path`). */
  readonly baseUri: string;
  readonly retention?: Partial<ApplicationCommandBookkeepingRetention>;
  /** Override current timestamp (ISO-8601) for deterministic testing. */
  readonly now?: string;
  /** Rows fetched per keyset query batch (default 2,000, max 10,000). */
  readonly batchSize?: number;
  /** Target uncompressed NDJSON bytes per compressed part file (default 8 MiB). */
  readonly maxPartUncompressedBytes?: number;
  /** Maximum closed partitions archived per invocation (default 16). */
  readonly maxPartitionsPerRun?: number;
  /** Optional cancellation signal checked between batches and partitions. */
  readonly signal?: AbortSignal;
  /** Optional progress hook invoked after each uploaded part so heartbeats stay fresh. */
  readonly onProgress?: (progress: { readonly table: string; readonly partition: string; readonly partIndex: number; readonly rowsArchived: number }) => void | Promise<void>;
  /**
   * Optional hook invoked immediately after a partition's archive manifest and
   * durable receipt row commit, before archiving the next partition. Callers
   * can detach and drop the archived partition incrementally to avoid holding
   * an entire batch of expired partitions on disk until the full run finishes.
   */
  readonly onPartitionArchived?: (receipt: ArchivedBookkeepingPartitionResult) => void | Promise<void>;
}

export interface ArchivePostgresBookkeepingResult {
  readonly archived: readonly ArchivedBookkeepingPartitionResult[];
  readonly aborted?: true;
}

interface ArchivableTableSpec {
  readonly name: string;
  readonly timeColumn: string;
  readonly pkColumn: string;
  readonly secondaryPkColumn?: string;
  /** Order keyset scans time-first (`(time, pk, secondaryPk)`) for unpartitioned range windows. */
  readonly timeFirstKeyset?: boolean;
  readonly retentionKind: ApplicationCommandBookkeepingRetentionKind;
  readonly columns: readonly string[];
}

const ARCHIVABLE_TABLE_SPECS: readonly ArchivableTableSpec[] = Object.freeze([
  {
    name: 'archimancy_model_history',
    timeColumn: 'recorded_at',
    pkColumn: 'id',
    retentionKind: 'audit',
    columns: ['id', 'scope', 'model', 'target_key', 'before_state', 'after_state', 'model_revision', 'recorded_at', 'change'],
  },
  {
    name: 'archimancy_public_stream_events',
    timeColumn: 'recorded_at',
    pkColumn: 'id',
    retentionKind: 'stream',
    columns: ['id', 'sequence', 'contract_name', 'contract_version', 'partition_key', 'envelope', 'payload', 'context_digest', 'recorded_at'],
  },
  {
    name: 'archimancy_command_admissions',
    timeColumn: 'admitted_at',
    pkColumn: 'scope',
    retentionKind: 'replay',
    columns: ['scope', 'command', 'binding_id', 'command_id', 'authorization_receipt', 'admitted_at', 'intent_key', 'idempotency_key', 'request_digest'],
  },
  {
    name: 'archimancy_command_inbox',
    timeColumn: 'received_at',
    pkColumn: 'scope',
    retentionKind: 'replay',
    columns: ['scope', 'binding_id', 'model', 'target_key', 'idempotency_key', 'message_id', 'input', 'authorization_receipt', 'received_at'],
  },
  {
    name: 'archimancy_command_results',
    timeColumn: 'completed_at',
    pkColumn: 'scope',
    retentionKind: 'replay',
    columns: ['scope', 'output', 'error', 'model_revision', 'model_snapshot', 'model_deleted', 'completed_at'],
  },
  {
    name: 'archimancy_command_outbox',
    timeColumn: 'created_at',
    pkColumn: 'id',
    retentionKind: 'outbox',
    columns: ['id', 'scope', 'contract_name', 'contract_version', 'partition_key', 'envelope', 'payload', 'published_at', 'created_at', 'refusal'],
  },
]);

const AUTHORITY_AUDIT_ARCHIVE_SPEC: ArchivableTableSpec = Object.freeze({
  name: 'archimancy_authority_audit',
  timeColumn: 'occurred_at',
  pkColumn: 'application',
  secondaryPkColumn: 'id',
  timeFirstKeyset: true,
  retentionKind: 'audit',
  columns: ['application', 'id', 'document', 'occurred_at'],
});

interface PendingPartition {
  readonly spec: ArchivableTableSpec;
  readonly partitionName: string;
  readonly lowerBound: string | null;
  readonly upperBound: string;
  readonly upperBoundMs: number;
}

/** Creates an S3 bookkeeping archive sink using pure SigV4 + EKS Pod Identity / env credentials. */
export function createS3BookkeepingArchiveSink(options: {
  readonly region?: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly requestTimeoutMs?: number;
} = {}): PostgresBookkeepingArchiveSink {
  const storage = createIcebergS3ObjectStorage({
    ...(options.region ? { region: options.region } : {}),
    ...(options.endpoint ? { endpoint: options.endpoint } : {}),
    ...(options.forcePathStyle !== undefined ? { forcePathStyle: options.forcePathStyle } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
  });
  return {
    putObject(uri, bytes, contentType, signal) {
      return storage.putObject(uri, bytes, contentType, undefined, signal);
    },
  };
}

/** Creates a local filesystem bookkeeping archive sink (for Local development and tests). */
export function createLocalDirectoryBookkeepingArchiveSink(rootDirectory: string): PostgresBookkeepingArchiveSink {
  const normalizedRoot = rootDirectory.replace(/\/+$/u, '');
  return {
    async putObject(uri, bytes) {
      const targetPath = uri.startsWith('file://')
        ? fileURLToPath(uri)
        : join(normalizedRoot, uri.replace(/^\/+/u, ''));
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, bytes);
    },
  };
}

export interface ResolvedBookkeepingArchiveTarget {
  readonly baseUri: string;
  readonly sink: PostgresBookkeepingArchiveSink;
}

/**
 * Resolves cold bookkeeping archive configuration from the workload environment.
 * Uses `ARCHIMANCY_BOOKKEEPING_ARCHIVE_URI` when explicitly set, or automatically
 * targets the workload's S3 ObjectStorage bucket under `bookkeeping-archive/<app>`.
 */
export function resolveBookkeepingArchiveFromEnvironment(
  applicationName: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedBookkeepingArchiveTarget | undefined {
  const explicitUri = env.ARCHIMANCY_BOOKKEEPING_ARCHIVE_URI?.trim().replace(/\/+$/u, '');
  const region = env.ARCHIMANCY_OBJECT_STORAGE_REGION?.trim()
    || env.AWS_REGION?.trim()
    || env.AWS_DEFAULT_REGION?.trim()
    || undefined;
  const endpoint = env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT?.trim() || undefined;
  const forcePathStyle = env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE?.trim() === 'true'
    ? true
    : env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE?.trim() === 'false'
      ? false
      : undefined;

  if (explicitUri) {
    if (explicitUri.startsWith('file://')) {
      return {
        baseUri: explicitUri,
        sink: createLocalDirectoryBookkeepingArchiveSink(fileURLToPath(explicitUri)),
      };
    }
    if (explicitUri.startsWith('s3://')) {
      return {
        baseUri: explicitUri,
        sink: createS3BookkeepingArchiveSink({
          ...(region ? { region } : {}),
          ...(endpoint ? { endpoint } : {}),
          ...(forcePathStyle !== undefined ? { forcePathStyle } : {}),
        }),
      };
    }
    throw new Error(`archimancy-bookkeeping-archive-uri-invalid: unsupported archive URI ${JSON.stringify(explicitUri)}; expected s3:// or file://.`);
  }

  if (env.ARCHIMANCY_OBJECT_STORAGE_ENABLED?.trim() === 'false') return undefined;
  const bucket = env.ARCHIMANCY_OBJECT_STORAGE_BUCKET?.trim();
  if (!bucket) return undefined;
  const prefix = env.ARCHIMANCY_OBJECT_STORAGE_PREFIX?.trim().replace(/^\/+|\/+$/gu, '');
  const appSegment = safeArchiveSegment(applicationName);
  const keyPrefix = [prefix, 'bookkeeping-archive', appSegment].filter(Boolean).join('/');
  return {
    baseUri: `s3://${bucket}/${keyPrefix}`,
    sink: createS3BookkeepingArchiveSink({
      ...(region ? { region } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(forcePathStyle !== undefined ? { forcePathStyle } : {}),
    }),
  };
}

/**
 * Streams closed bookkeeping partitions that have left their hot PostgreSQL
 * retention window into compressed, Hive-partitioned NDJSON files (`jsonl+gzip`,
 * directly queryable by DuckDB `read_json_auto`) and records durable receipts in
 * `archimancy_bookkeeping_archive_receipts` so `maintainPostgresCommandBookkeeping`
 * can safely drop those partitions with zero data loss.
 */
export async function archivePostgresCommandBookkeepingPartitions(
  options: ArchivePostgresBookkeepingOptions,
): Promise<ArchivePostgresBookkeepingResult> {
  const retention = applicationCommandBookkeepingRetention(options.retention);
  const batchSize = Math.min(10_000, positiveInt(options.batchSize ?? 2_000, 'batchSize'));
  const maxPartUncompressedBytes = positiveInt(options.maxPartUncompressedBytes ?? 8 * 1024 * 1024, 'maxPartUncompressedBytes');
  const maxPartitionsPerRun = positiveInt(options.maxPartitionsPerRun ?? 64, 'maxPartitionsPerRun');
  const baseUri = options.baseUri.trim().replace(/\/+$/u, '');
  if (!baseUri) throw new Error('archimancy-bookkeeping-archive-base-uri-invalid: baseUri must be non-empty.');
  const nowIso = options.now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new Error('archimancy-bookkeeping-archive-now-invalid: now must be an ISO-8601 timestamp.');

  const ownsClient = !options.sql;
  const sql = options.sql ?? (options.databaseUrl ? await createApplicationPostgresSql(options.databaseUrl) : undefined);
  if (!sql) throw new Error('PostgreSQL bookkeeping archival requires either a sql client or databaseUrl.');

  try {
    const receiptsTableExists = await relationExists(sql, applicationBookkeepingArchiveReceiptsTable);
    if (!receiptsTableExists) return { archived: [] };

    const pending = await listUnarchivedExpiredPartitions(sql, retention, nowMs);
    const archived: ArchivedBookkeepingPartitionResult[] = [];
    for (const candidate of pending.slice(0, maxPartitionsPerRun)) {
      if (options.signal?.aborted) return { archived, aborted: true };
      const receipt = await archiveSinglePartition({
        sql,
        application: options.application,
        sink: options.sink,
        baseUri,
        candidate,
        batchSize,
        maxPartUncompressedBytes,
        archivedAt: nowIso,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
      if (!receipt) return { archived, aborted: true };
      archived.push(receipt);
      await options.onPartitionArchived?.(receipt);
    }
    return { archived };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

const safePartitionIdentifierPattern = /^[a-z_][a-z0-9_]*$/u;

async function readPhysicalPartitionPageCount(
  sql: ApplicationPostgresSql,
  partitionName: string,
): Promise<number | undefined> {
  if (!safePartitionIdentifierPattern.test(partitionName)) return undefined;
  const rows = await sql.unsafe(
    `SELECT GREATEST(
       0,
       (pg_relation_size(c.oid) / current_setting('block_size')::bigint)::bigint
     )::text AS total_pages
     FROM pg_class c
     WHERE c.oid = to_regclass($1)
       AND c.relkind = 'r'`,
    [partitionName],
  );
  const raw = rows[0]?.total_pages;
  if (typeof raw !== 'string') return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

async function readPhysicalPartitionRowCount(
  sql: ApplicationPostgresSql,
  partitionName: string,
): Promise<bigint | undefined> {
  if (!safePartitionIdentifierPattern.test(partitionName)) return undefined;
  const rows = await sql.unsafe(`SELECT count(*)::bigint AS total FROM "${partitionName}"`);
  const raw = rows[0]?.total;
  if (typeof raw === 'bigint') return raw >= 0n ? raw : undefined;
  if (typeof raw === 'string' && /^[0-9]+$/u.test(raw)) return BigInt(raw);
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  return undefined;
}

async function relationExists(sql: ApplicationPostgresSql, relationName: string): Promise<boolean> {
  const rows = await sql.unsafe('SELECT to_regclass($1) IS NOT NULL AS exists', [relationName]);
  return Boolean(rows[0]?.exists);
}

async function listUnarchivedExpiredPartitions(
  sql: ApplicationPostgresSql,
  retention: ApplicationCommandBookkeepingRetention,
  nowMs: number,
): Promise<readonly PendingPartition[]> {
  const allowed = new Set(applicationArchivableCommandBookkeepingTables);
  const pending: PendingPartition[] = [];
  for (const spec of ARCHIVABLE_TABLE_SPECS) {
    if (!allowed.has(spec.name)) continue;
    const windowSeconds = retentionWindowForKind(retention, spec.retentionKind);
    const cutoffMs = nowMs - windowSeconds * 1_000;
    const rows = await sql.unsafe(
      `SELECT c.relname AS partition_name, pg_get_expr(c.relpartbound, c.oid) AS bound
       FROM pg_inherits i
       JOIN pg_class c ON c.oid = i.inhrelid
       LEFT JOIN ${applicationBookkeepingArchiveReceiptsTable} r
         ON r.table_name = $1 AND r.partition_name = c.relname
       WHERE i.inhparent = to_regclass($1)
         AND r.partition_name IS NULL
       ORDER BY c.relname ASC`,
      [spec.name],
    );
    for (const row of rows) {
      const partitionName = typeof row.partition_name === 'string' ? row.partition_name : '';
      const bound = typeof row.bound === 'string' ? row.bound : '';
      if (!partitionName || !bound || bound === 'DEFAULT') continue;
      const parsed = parseRangePartitionBound(bound);
      if (!parsed) continue;
      if (parsed.upperBoundMs > cutoffMs) continue;
      if (spec.retentionKind === 'outbox') {
        const unpublishedParams: unknown[] = [parsed.upperBound, new Date(cutoffMs).toISOString()];
        const lowerPredicate = parsed.lowerBound !== null
          ? (unpublishedParams.push(parsed.lowerBound), `${spec.timeColumn} >= $${unpublishedParams.length}::timestamptz AND `)
          : '';
        const heldRows = await sql.unsafe(
          `SELECT EXISTS (
             SELECT 1 FROM ${spec.name}
             WHERE ${lowerPredicate}${spec.timeColumn} < $1::timestamptz
               AND (published_at IS NULL OR published_at >= $2::timestamptz)
           ) AS held`,
          unpublishedParams,
        );
        if (heldRows[0]?.held) continue;
      }
      pending.push({
        spec,
        partitionName,
        lowerBound: parsed.lowerBound,
        upperBound: parsed.upperBound,
        upperBoundMs: parsed.upperBoundMs,
      });
    }
  }
  if (allowed.has(AUTHORITY_AUDIT_ARCHIVE_SPEC.name) && await relationExists(sql, AUTHORITY_AUDIT_ARCHIVE_SPEC.name)) {
    const auditCutoffMs = nowMs - retentionWindowForKind(retention, AUTHORITY_AUDIT_ARCHIVE_SPEC.retentionKind) * 1_000;
    const auditCutoffDay = utcDayFloorIso(auditCutoffMs);
    const dayRows = await sql.unsafe(
      `WITH expired_days AS (
         SELECT DISTINCT (date_trunc('day', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS day_start
         FROM archimancy_authority_audit
         WHERE occurred_at < $1::timestamptz
       )
       SELECT
         d.day_start::text AS lower_bound,
         (d.day_start + interval '1 day')::text AS upper_bound,
         'archimancy_authority_audit_p' || to_char(d.day_start AT TIME ZONE 'UTC', 'YYYYMMDD') AS partition_name
       FROM expired_days d
       LEFT JOIN ${applicationBookkeepingArchiveReceiptsTable} r
         ON r.table_name = 'archimancy_authority_audit'
        AND r.partition_name = 'archimancy_authority_audit_p' || to_char(d.day_start AT TIME ZONE 'UTC', 'YYYYMMDD')
       WHERE r.partition_name IS NULL
       ORDER BY d.day_start ASC`,
      [auditCutoffDay],
    );
    for (const row of dayRows) {
      const partitionName = typeof row.partition_name === 'string' ? row.partition_name : '';
      const lowerBound = typeof row.lower_bound === 'string' ? row.lower_bound : null;
      const upperBound = typeof row.upper_bound === 'string' ? row.upper_bound : '';
      const upperBoundMs = Date.parse(upperBound);
      if (!partitionName || !upperBound || !Number.isFinite(upperBoundMs)) continue;
      pending.push({
        spec: AUTHORITY_AUDIT_ARCHIVE_SPEC,
        partitionName,
        lowerBound,
        upperBound,
        upperBoundMs,
      });
    }
  }
  return pending.sort((left, right) => left.upperBoundMs - right.upperBoundMs || left.partitionName.localeCompare(right.partitionName));
}

async function archiveSinglePartition(input: {
  readonly sql: ApplicationPostgresSql;
  readonly application: string;
  readonly sink: PostgresBookkeepingArchiveSink;
  readonly baseUri: string;
  readonly candidate: PendingPartition;
  readonly batchSize: number;
  readonly maxPartUncompressedBytes: number;
  readonly archivedAt: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: ArchivePostgresBookkeepingOptions['onProgress'];
}): Promise<ArchivedBookkeepingPartitionResult | undefined> {
  const { sql, candidate, batchSize, maxPartUncompressedBytes, sink, baseUri, signal, onProgress } = input;
  const { spec, partitionName, lowerBound, upperBound } = candidate;
  const partitionPrefix = `${baseUri}/table=${spec.name}/partition=${partitionName}`;
  const isPhysicalPartition = !spec.timeFirstKeyset && safePartitionIdentifierPattern.test(partitionName);
  const partitionPageCount = isPhysicalPartition
    ? await readPhysicalPartitionPageCount(sql, partitionName)
    : undefined;

  let lastPk: string | undefined;
  let lastSecondaryPk: string | undefined;
  let lastTs: string | undefined;
  let totalRows = 0;
  let totalCompressedBytes = 0;
  let partIndex = 0;
  let bufferLines: string[] = [];
  let bufferRows = 0;
  let bufferBytes = 0;
  const parts: BookkeepingArchivePartReceipt[] = [];
  const aggregateHash = createHash('sha256');

  const flushPart = async (): Promise<void> => {
    if (bufferRows === 0) return;
    const uncompressed = Buffer.from(bufferLines.join(''), 'utf8');
    const compressed = gzipSync(uncompressed, { level: 6 });
    const partSha = createHash('sha256').update(compressed).digest('hex');
    const partUri = `${partitionPrefix}/part-${String(partIndex).padStart(6, '0')}.jsonl.gz`;
    await sink.putObject(partUri, compressed, 'application/gzip', signal);
    parts.push({
      uri: partUri,
      rowCount: bufferRows,
      byteLength: compressed.byteLength,
      sha256: partSha,
    });
    aggregateHash.update(`${partUri}:${bufferRows}:${compressed.byteLength}:${partSha}\n`);
    totalCompressedBytes += compressed.byteLength;
    partIndex += 1;
    bufferLines = [];
    bufferRows = 0;
    bufferBytes = 0;
    await onProgress?.({ table: spec.name, partition: partitionName, partIndex, rowsArchived: totalRows });
  };

  const appendRow = async (row: Readonly<Record<string, unknown>>): Promise<void> => {
    const serialized = `${JSON.stringify(normalizeArchiveRow(row, spec.columns))}\n`;
    bufferLines.push(serialized);
    bufferRows += 1;
    bufferBytes += Buffer.byteLength(serialized, 'utf8');
    totalRows += 1;
    if (bufferBytes >= maxPartUncompressedBytes) {
      await flushPart();
    }
  };

  if (partitionPageCount !== undefined) {
    // Physical expired partitions are immutable daily range tables. Scan directly
    // in sequential heap page (`ctid`) order with zero index lookups and zero Sort
    // nodes, avoiding random UUID/hash PK heap thrash.
    const quotedPartition = `"${partitionName}"`;
    const columnList = spec.columns.join(', ');
    let startPage = 0;
    let totalPages = partitionPageCount;
    let pagesPerBatch = 32;
    const maxPagesPerBatch = 256;
    const growThreshold = Math.max(1, Math.floor(batchSize / 4));
    const shrinkThreshold = batchSize * 2;

    while (true) {
      if (signal?.aborted) return undefined;
      if (startPage >= totalPages) {
        const refreshedPages = await readPhysicalPartitionPageCount(sql, partitionName);
        if (refreshedPages !== undefined && refreshedPages > totalPages) {
          totalPages = refreshedPages;
        } else {
          // Final tail check covers any row appended at or after `startPage`
          // between the page-count read and EOF.
          const tailRows = await sql.unsafe(
            `SELECT ${columnList} FROM ${quotedPartition} WHERE ctid >= $1::tid`,
            [`(${startPage},0)`],
          );
          for (const row of tailRows) {
            await appendRow(row);
          }
          break;
        }
      }
      const endPage = Math.min(totalPages, startPage + pagesPerBatch);
      const rows = await sql.unsafe(
        `SELECT ${columnList} FROM ${quotedPartition} WHERE ctid >= $1::tid AND ctid < $2::tid`,
        [`(${startPage},0)`, `(${endPage},0)`],
      );
      for (const row of rows) {
        await appendRow(row);
      }
      startPage = endPage;
      if (rows.length <= growThreshold) {
        pagesPerBatch = Math.min(maxPagesPerBatch, pagesPerBatch * 2);
      } else if (rows.length > shrinkThreshold) {
        pagesPerBatch = Math.max(1, Math.floor(pagesPerBatch / 2));
      }
      if (rows.length > 0 || startPage < totalPages) {
        await yieldEventLoop();
      }
    }
  } else {
    const selectColumns = `${spec.columns.join(', ')}, ${spec.timeColumn}::text AS __archimancy_cursor_ts`;
    while (true) {
      if (signal?.aborted) return undefined;
      const params: unknown[] = [];
      const predicates: string[] = [];
      if (lowerBound !== null) {
        params.push(lowerBound);
        predicates.push(`${spec.timeColumn} >= $${params.length}::timestamptz`);
      }
      params.push(upperBound);
      predicates.push(`${spec.timeColumn} < $${params.length}::timestamptz`);
      if (lastPk !== undefined && lastTs !== undefined) {
        if (spec.timeFirstKeyset) {
          if (spec.secondaryPkColumn !== undefined && lastSecondaryPk !== undefined) {
            params.push(lastTs, lastPk, lastSecondaryPk);
            predicates.push(`(${spec.timeColumn}, ${spec.pkColumn}, ${spec.secondaryPkColumn}) > ($${params.length - 2}::timestamptz, $${params.length - 1}, $${params.length})`);
          } else {
            params.push(lastTs, lastPk);
            predicates.push(`(${spec.timeColumn}, ${spec.pkColumn}) > ($${params.length - 1}::timestamptz, $${params.length})`);
          }
        } else if (spec.secondaryPkColumn !== undefined && lastSecondaryPk !== undefined) {
          params.push(lastPk, lastSecondaryPk, lastTs);
          predicates.push(`(${spec.pkColumn}, ${spec.secondaryPkColumn}, ${spec.timeColumn}) > ($${params.length - 2}, $${params.length - 1}, $${params.length}::timestamptz)`);
        } else {
          params.push(lastPk, lastTs);
          predicates.push(`(${spec.pkColumn}, ${spec.timeColumn}) > ($${params.length - 1}, $${params.length}::timestamptz)`);
        }
      }
      params.push(batchSize);
      const orderColumns = spec.timeFirstKeyset
        ? (spec.secondaryPkColumn !== undefined
          ? `${spec.timeColumn} ASC, ${spec.pkColumn} ASC, ${spec.secondaryPkColumn} ASC`
          : `${spec.timeColumn} ASC, ${spec.pkColumn} ASC`)
        : (spec.secondaryPkColumn !== undefined
          ? `${spec.pkColumn} ASC, ${spec.secondaryPkColumn} ASC, ${spec.timeColumn} ASC`
          : `${spec.pkColumn} ASC, ${spec.timeColumn} ASC`);
      const query = `SELECT ${selectColumns}
FROM ${spec.name}
WHERE ${predicates.join(' AND ')}
ORDER BY ${orderColumns}
LIMIT $${params.length}`;

      const rows = await sql.unsafe(query, params);
      if (rows.length === 0) break;

      for (const row of rows) {
        await appendRow(row);
        lastPk = String(row[spec.pkColumn] ?? '');
        if (spec.secondaryPkColumn !== undefined) {
          lastSecondaryPk = String(row[spec.secondaryPkColumn] ?? '');
        }
        lastTs = typeof row.__archimancy_cursor_ts === 'string'
          ? row.__archimancy_cursor_ts
          : normalizeTimestampValue(row[spec.timeColumn]);
      }

      if (rows.length < batchSize) break;
      await yieldEventLoop();
    }
  }

  if (signal?.aborted) return undefined;
  if (partitionPageCount !== undefined) {
    // Verify the ctid scan observed every row before committing the manifest or
    // receipt row that marks this partition safe to drop (guards against mid-scan
    // tuple movement from VACUUM FULL, pg_repack, or concurrent row updates).
    const actualRows = await readPhysicalPartitionRowCount(sql, partitionName);
    if (actualRows === undefined) {
      throw new Error(
        `archimancy-bookkeeping-archive-count-unavailable: could not verify row count for ${spec.name}.${partitionName}; aborting before writing archive receipt.`,
      );
    }
    if (actualRows !== BigInt(totalRows)) {
      throw new Error(
        `archimancy-bookkeeping-archive-count-mismatch: partition ${spec.name}.${partitionName} scanned ${totalRows} row(s), expected ${actualRows.toString()}; aborting before writing archive receipt.`,
      );
    }
  }
  await flushPart();

  const aggregateSha = aggregateHash.digest('hex');
  const manifestUri = `${partitionPrefix}/manifest.json`;
  const manifest: BookkeepingArchivePartitionManifest = {
    apiVersion: 'archimancy.bookkeepingArchiveManifest/v1alpha1',
    application: input.application,
    table: spec.name,
    partition: partitionName,
    lowerBound,
    upperBound,
    format: bookkeepingArchiveFormatJsonlGzip,
    duckDbGlob: `${partitionPrefix}/part-*.jsonl.gz`,
    rowCount: totalRows,
    byteLength: totalCompressedBytes,
    partCount: parts.length,
    sha256: aggregateSha,
    parts,
    archivedAt: input.archivedAt,
  };
  await sink.putObject(manifestUri, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'), 'application/json', signal);

  await sql.unsafe(
    `INSERT INTO ${applicationBookkeepingArchiveReceiptsTable}
      (table_name, partition_name, upper_bound, row_count, byte_length, part_count, sha256, archive_uri, format, archived_at)
     VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8, $9, $10::timestamptz)
     ON CONFLICT (table_name, partition_name) DO NOTHING`,
    [
      spec.name,
      partitionName,
      upperBound,
      totalRows,
      totalCompressedBytes,
      parts.length,
      aggregateSha,
      manifestUri,
      bookkeepingArchiveFormatJsonlGzip,
      input.archivedAt,
    ],
  );

  return {
    table: spec.name,
    partition: partitionName,
    upperBound,
    rowCount: totalRows,
    byteLength: totalCompressedBytes,
    partCount: parts.length,
    sha256: aggregateSha,
    archiveUri: manifestUri,
    format: bookkeepingArchiveFormatJsonlGzip,
  };
}

function normalizeArchiveRow(
  row: Readonly<Record<string, unknown>>,
  columns: readonly string[],
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const column of columns) {
    const value = row[column];
    if (value instanceof Date) {
      normalized[column] = value.toISOString();
    } else if (typeof value === 'bigint') {
      normalized[column] = Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
    } else {
      normalized[column] = value ?? null;
    }
  }
  return normalized;
}

function normalizeTimestampValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

function parseRangePartitionBound(bound: string): {
  readonly lowerBound: string | null;
  readonly upperBound: string;
  readonly upperBoundMs: number;
} | undefined {
  const upperMatch = /TO \('([^']+)'\)/u.exec(bound);
  const upperBound = upperMatch?.[1];
  if (!upperBound) return undefined;
  const upperBoundMs = Date.parse(upperBound);
  if (!Number.isFinite(upperBoundMs)) return undefined;
  const lowerMatch = /FROM \('([^']+)'\)/u.exec(bound);
  const lowerBound = lowerMatch?.[1] ?? null;
  return { lowerBound, upperBound, upperBoundMs };
}

function retentionWindowForKind(
  retention: ApplicationCommandBookkeepingRetention,
  kind: ApplicationCommandBookkeepingRetentionKind,
): number {
  switch (kind) {
    case 'replay': return retention.replayWindowSeconds;
    case 'audit': return retention.auditWindowSeconds;
    case 'outbox': return retention.publishedOutboxWindowSeconds;
    case 'stream': return retention.publicStreamWindowSeconds;
  }
}

function utcDayFloorIso(epochMs: number): string {
  const date = new Date(epochMs);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

function safeArchiveSegment(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '');
  return normalized || 'application';
}

function positiveInt(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`archimancy-bookkeeping-archive-invalid: ${field} must be a positive safe integer.`);
  }
  return value;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
