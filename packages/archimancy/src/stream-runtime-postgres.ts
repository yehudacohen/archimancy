// typecast-file-boundary: PostgreSQL result rows are checked by the runtime contract before restoring stream event shapes.

import { validateApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import type { ApplicationQueryPrincipal } from './application-queries.js';
import type { ApplicationStreamBinding } from './application-reactive.js';
import { applicationPublicStreamCommitScope, applicationPublicStreamRetentionScope } from './application-stream-commit.js';
import { applicationCommandPrincipal, applicationCommandTrustedContext } from './command-principal.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import type { ApplicationReplayableStream, ApplicationReplayPage, ApplicationStreamEnvelope } from './projection-runtime-clickhouse.js';

interface PostgresApplicationStreamSourceOptions<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal> {
  readonly stream: ApplicationStreamBinding<TPayload, TPrincipal>;
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  /** Digest of provider-admitted context. Raw access values never enter replay filters or cursors. */
  readonly contextDigest?: string;
  /** Internal processor mode. Public subscriptions and replay APIs must leave this disabled. */
  readonly includeTrustedContext?: boolean;
  /**
   * Upper bound on waiting for the shared stream-commit advisory lock before
   * failing with PostgreSQL lock timeout (`55P03`) so consumers never hang
   * indefinitely on an orphaned writer or retention transaction. Defaults to 5000ms.
   */
  readonly lockTimeoutMs?: number;
}

/** A graph-declared internal consumer of a stream: a processor or a projection. */
export interface ApplicationStreamInternalConsumer {
  readonly kind: 'processor' | 'projection';
  readonly name: string;
}

/**
 * An internal consumer reads under its compiler-issued identity, checked by id
 * (`archimancy:<kind>:<name>`) instead of stream authorization, so it carries no
 * admitted principal.
 */
export interface ApplicationStreamInternalConsumerPrincipal {
  readonly id: string;
}

export type PostgresApplicationStreamOptions<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal> =
  PostgresApplicationStreamSourceOptions<TPayload, TPrincipal> & (
    | {
      readonly principal: TPrincipal;
      readonly internalConsumer?: undefined;
    }
    | {
      readonly principal: ApplicationStreamInternalConsumerPrincipal;
      /**
       * Compiler-issued read authority for a graph-declared internal consumer.
       * Public replay/subscription paths must omit this and pass stream authorization.
       */
      readonly internalConsumer: ApplicationStreamInternalConsumer;
    }
  );

export interface PostgresApplicationStream<TPayload extends object> extends ApplicationReplayableStream<TPayload> {
  close(): Promise<void>;
}

export interface PostgresApplicationStreamRetentionOptions<TPayload extends object> {
  readonly stream: ApplicationStreamBinding<TPayload>;
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly now?: Date;
  /** Most rows one call deletes; a larger backlog drains over later calls. */
  readonly batchSize?: number;
  /** Longest a call may spend finding the cap cutoff of a stream that could exceed `maxMessages`. Default 10 s. */
  readonly excessBudgetMs?: number;
  /** Receives one record for each call slower than one second. Defaults to `console.debug`. */
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

/** Durable PostgreSQL outbox replay authority for an explicit public stream. */
// typecast-boundary: the PostgreSQL client is selected after the sql-or-URL invariant and payloads are schema-validated.
export function createPostgresApplicationStream<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal>(options: PostgresApplicationStreamOptions<TPayload, TPrincipal>): PostgresApplicationStream<TPayload> {
  if (options.stream.catalog) throw new Error(`Catalog stream ${options.stream.definition.id} requires createPostgresApplicationCatalogStream().`);
  return createPostgresApplicationStreamRuntime(
    options,
    readPostgresApplicationStreamPage,
    async () => {
      if (options.internalConsumer) {
        assertInternalConsumer(options);
      } else if (!await options.stream.authorize(options.principal, 'replay')) {
        throw new ApplicationStreamAuthorizationError(options.stream.definition.id);
      }
    },
  );
}

/** Native PostgreSQL reader for one compiler-pinned event-catalog revision. */
export function createPostgresApplicationCatalogStream<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal>(options: PostgresApplicationStreamOptions<TPayload, TPrincipal>): PostgresApplicationStream<TPayload> {
  if (!options.stream.catalog) throw new Error(`Stream ${options.stream.definition.id} is not an event-catalog selection.`);
  return createPostgresApplicationStreamRuntime(
    options,
    readPostgresApplicationCatalogPage,
    async () => {
      if (options.internalConsumer) assertInternalConsumer(options);
    },
  );
}

function createPostgresApplicationStreamRuntime<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal>(
  options: PostgresApplicationStreamOptions<TPayload, TPrincipal>,
  readPage: (
    options: PostgresApplicationStreamOptions<TPayload, TPrincipal>,
    transaction: ApplicationPostgresTransactionSql,
    afterSequence: number,
    limit: number,
  ) => Promise<ApplicationReplayPage<TPayload>>,
  authorize: () => Promise<void>,
): PostgresApplicationStream<TPayload> {
  if (options.stream.authority !== 'postgres-outbox') throw new Error(`Stream ${options.stream.definition.id} is not backed by the PostgreSQL outbox authority.`);
  if (!options.sql && !options.databaseUrl) throw new Error(`Stream ${options.stream.definition.id} requires sql or databaseUrl.`);
  const ownsClient = !options.sql;
  const client = options.sql ? Promise.resolve(options.sql) : createApplicationPostgresSql(options.databaseUrl as string);
  return {
    async read(afterSequence, limit) {
      if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw new Error('Application stream replay sequence must be a non-negative safe integer.');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) throw new Error('Application stream replay limit must be between 1 and 1000.');
      await authorize();
      return (await client).begin((transaction) => readPage(options, transaction, afterSequence, limit));
    },
    async close() {
      if (ownsClient) await (await client).end({ timeout: 5 });
    },
  };
}

function assertInternalConsumer<
  TPayload extends object,
  TPrincipal extends ApplicationQueryPrincipal,
>(options: PostgresApplicationStreamOptions<TPayload, TPrincipal>): void {
  const consumer = options.internalConsumer;
  if (!consumer) return;
  const expectedPrincipal = `archimancy:${consumer.kind}:${consumer.name}`;
  if (options.principal.id !== expectedPrincipal) {
    throw new ApplicationStreamAuthorizationError(options.stream.definition.id);
  }
}

const defaultStreamLockTimeoutMs = 5_000;

function normalizeStreamLockTimeoutMs(lockTimeoutMs: number | undefined): number {
  const value = lockTimeoutMs ?? defaultStreamLockTimeoutMs;
  if (!Number.isSafeInteger(value) || value < 100 || value > 60_000) {
    throw new Error('Application stream lockTimeoutMs must be an integer between 100 and 60000.');
  }
  return value;
}

async function readPostgresApplicationStreamPage<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal>(
  options: PostgresApplicationStreamOptions<TPayload, TPrincipal>,
  transaction: ApplicationPostgresTransactionSql,
  afterSequence: number,
  limit: number,
): Promise<ApplicationReplayPage<TPayload>> {
  const [name, version] = [options.stream.definition.name, options.stream.definition.version];
  await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${normalizeStreamLockTimeoutMs(options.lockTimeoutMs)}ms`]);
  await transaction.unsafe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [applicationPublicStreamCommitScope(name, version)]);
  const contextClause = options.contextDigest ? ' AND context_digest = $5' : '';
  const parameters = [name, version, afterSequence, limit + 1, options.contextDigest ?? ''];
  // The floor and the rows come from one statement, so one snapshot: retention deletes rows and raises the floor in
  // one transaction, and a page sees both or neither. Retention does not take the commit scope.
  const [floorRows, rows] = splitRetentionFloor(await transaction.unsafe(`WITH floor AS (
  SELECT coalesce(max(deleted_through), 0) AS retention_floor FROM archimancy_public_stream_retention_floors
  WHERE contract_name = $1 AND contract_version = $2 AND context_digest = $5
)
SELECT floor.retention_floor, page.* FROM floor LEFT JOIN LATERAL (
  SELECT id, sequence, partition_key, recorded_at, context_digest, payload${options.includeTrustedContext ? ', envelope' : ''} FROM archimancy_public_stream_events
  WHERE contract_name = $1 AND contract_version = $2 AND sequence > $3${contextClause} ORDER BY sequence ASC LIMIT $4
) page ON true ORDER BY page.sequence ASC`, parameters));
  const pageRows = rows.slice(0, limit);
  const items = pageRows.map((row) =>
    streamEnvelope<TPayload>(
      options.stream,
      row,
      options.includeTrustedContext === true,
      options.internalConsumer?.kind === 'processor',
    ),
  );
  return postgresReplayPage(options.stream, rows, pageRows, items, afterSequence, limit, floorRows);
}

async function readPostgresApplicationCatalogPage<TPayload extends object, TPrincipal extends ApplicationQueryPrincipal>(
  options: PostgresApplicationStreamOptions<TPayload, TPrincipal>,
  transaction: ApplicationPostgresTransactionSql,
  afterSequence: number,
  limit: number,
): Promise<ApplicationReplayPage<TPayload>> {
  const catalog = options.stream.catalog;
  if (!catalog) throw new Error(`Stream ${options.stream.definition.id} is not an event-catalog selection.`);
  const selectedSources = options.internalConsumer
    ? catalog.sources
    : (await Promise.all(catalog.sources.map(async (source) => ({
        source,
        allowed: source.authorize
          ? await source.authorize(options.principal, 'replay')
          : false,
      })))).filter(({ allowed }) => allowed).map(({ source }) => source);
  if (selectedSources.length === 0) {
    return {
      items: [],
      nextSequence: afterSequence,
      exhausted: true,
      retentionFloor: 0,
    };
  }
  await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${normalizeStreamLockTimeoutMs(options.lockTimeoutMs)}ms`]);
  for (const contract of selectedSources) {
    await transaction.unsafe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [applicationPublicStreamCommitScope(contract.name, contract.version)]);
  }
  const selectedJson = JSON.stringify(selectedSources.map(({ name, version }) => ({ name, version })));
  const contextClause = options.contextDigest ? ' AND events.context_digest = $4' : '';
  const parameters = [selectedJson, afterSequence, limit + 1, options.contextDigest ?? ''];
  // One statement, one snapshot: see readPostgresApplicationStreamPage.
  const [floorRows, rows] = splitRetentionFloor(await transaction.unsafe(`WITH floor AS (
  SELECT coalesce(max(floors.deleted_through), 0) AS retention_floor
  FROM archimancy_public_stream_retention_floors floors
  WHERE EXISTS (SELECT 1 FROM jsonb_to_recordset($1::text::jsonb) AS selected(name text, version text) WHERE selected.name = floors.contract_name AND selected.version = floors.contract_version)
    AND floors.context_digest = $4
)
SELECT floor.retention_floor, page.* FROM floor LEFT JOIN LATERAL (
  SELECT events.id, events.sequence, events.contract_name, events.contract_version, events.partition_key, events.recorded_at, events.context_digest, events.payload${options.includeTrustedContext ? ', events.envelope' : ''}
  FROM archimancy_public_stream_events events
  WHERE EXISTS (SELECT 1 FROM jsonb_to_recordset($1::text::jsonb) AS selected(name text, version text) WHERE selected.name = events.contract_name AND selected.version = events.contract_version)
    AND events.sequence > $2${contextClause}
  ORDER BY events.sequence ASC LIMIT $3
) page ON true ORDER BY page.sequence ASC`, parameters));
  const pageRows = rows.slice(0, limit);
  const hydrated = pageRows.map((row) =>
    catalogStreamEnvelope<TPayload>(
      options.stream,
      row,
      options.includeTrustedContext === true,
      options.internalConsumer?.kind === 'processor',
    ),
  );
  const items = catalog.predicate ? hydrated.filter((event) => event.poison !== undefined || catalog.predicate?.(event.payload) === true) : hydrated;
  return postgresReplayPage(options.stream, rows, pageRows, items, afterSequence, limit, floorRows);
}

/** Splits a one-statement replay page into its retention floor and its event rows (none when the page is empty). */
function splitRetentionFloor(
  result: readonly Record<string, unknown>[],
): [readonly Record<string, unknown>[], readonly Record<string, unknown>[]] {
  const floor = result[0]?.retention_floor ?? 0;
  const rows = result.filter((row) => row.id !== null && row.id !== undefined).map(({ retention_floor: _floor, ...row }) => row);
  return [[{ retention_floor: floor }], rows];
}

function postgresReplayPage<TPayload extends object>(
  stream: ApplicationStreamBinding<TPayload>,
  rows: readonly Record<string, unknown>[],
  pageRows: readonly Record<string, unknown>[],
  items: readonly ApplicationStreamEnvelope<TPayload>[],
  afterSequence: number,
  limit: number,
  floorRows: readonly Record<string, unknown>[],
): ApplicationReplayPage<TPayload> {
  const retentionFloor = Number(floorRows[0]?.retention_floor ?? 0);
  if (!Number.isSafeInteger(retentionFloor) || retentionFloor < 0) throw new Error(`PostgreSQL returned an invalid ${stream.definition.id} retention floor.`);
  return { items, nextSequence: pageRows.at(-1) ? Number(pageRows.at(-1)?.sequence) : afterSequence, exhausted: rows.length <= limit, retentionFloor };
}

/**
 * Enforces a public stream's independently declared history bounds.
 *
 * Transport outbox cleanup must never call this path: the public stream is a
 * separate replay authority and is trimmed by its own retention contract. The
 * framework's bookkeeping maintenance also drops whole daily partitions of the
 * stream, but only past the longest `maxAgeSeconds` any stream in the graph
 * declares, and records the retention floors before it does.
 */
// typecast-boundary: the PostgreSQL client is selected after the sql-or-URL invariant for this bounded retention operation.
export async function enforcePostgresApplicationStreamRetention<TPayload extends object>(options: PostgresApplicationStreamRetentionOptions<TPayload>): Promise<{ readonly deleted: number }> {
  if (!options.sql && !options.databaseUrl) throw new Error(`Stream ${options.stream.definition.id} retention requires sql or databaseUrl.`);
  const batchSize = options.batchSize ?? 1_000;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) throw new Error('Application stream retention batchSize must be between 1 and 10000.');
  const excessBudgetMs = options.excessBudgetMs ?? 10_000;
  if (!Number.isSafeInteger(excessBudgetMs) || excessBudgetMs < 100 || excessBudgetMs > 600_000) throw new Error('Application stream retention excessBudgetMs must be an integer between 100 and 600000.');
  const ownsClient = !options.sql;
  const client = options.sql ? Promise.resolve(options.sql) : createApplicationPostgresSql(options.databaseUrl as string);
  const [name, version] = [options.stream.definition.name, options.stream.definition.version];
  const now = (options.now ?? new Date()).toISOString();
  const maxMessages = options.stream.retention.maxMessages ?? null;
  const started = performance.now();
  let span = 0;
  let excessScanned = 0;
  try {
    const resolvedSql = await client;
    const rows = await resolvedSql.begin(async (transaction) => {
      // Its own key, never the commit scope producers append under: see applicationPublicStreamRetentionScope.
      const lockRows = await transaction.unsafe(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
        [applicationPublicStreamRetentionScope(name, version)],
      );
      if (lockRows[0]?.acquired === false) return [];
      let excessCutoff: string | null = null;
      if (maxMessages !== null) {
        // Sequences are unique, so a contract holds at most max - min + 1 rows: two index seeks decide that no row
        // is over the cap. Only a stream whose span exceeds the cap pays for counting back from its newest row.
        const spanRows = await transaction.unsafe(`SELECT coalesce((
  SELECT sequence FROM archimancy_public_stream_events WHERE contract_name = $1 AND contract_version = $2 ORDER BY sequence DESC LIMIT 1
) - (
  SELECT sequence FROM archimancy_public_stream_events WHERE contract_name = $1 AND contract_version = $2 ORDER BY sequence ASC LIMIT 1
) + 1, 0)::bigint AS span`, [name, version]);
        span = Number(spanRows[0]?.span ?? 0);
        if (span > maxMessages) {
          excessScanned = Math.min(span, maxMessages);
          await transaction.unsafe('SELECT set_config($1, $2, true)', ['statement_timeout', `${excessBudgetMs}ms`]);
          const cutoffRows = await transaction.unsafe(`SELECT sequence::text AS sequence FROM archimancy_public_stream_events
WHERE contract_name = $1 AND contract_version = $2
ORDER BY sequence DESC OFFSET $3::bigint LIMIT 1`, [name, version, maxMessages]);
          await transaction.unsafe('SELECT set_config($1, $2, true)', ['statement_timeout', '0']);
          excessCutoff = typeof cutoffRows[0]?.sequence === 'string' ? cutoffRows[0].sequence : null;
        }
      }
      return transaction.unsafe(`WITH age_candidates AS (
  SELECT id, recorded_at FROM archimancy_public_stream_events
  WHERE contract_name = $1 AND contract_version = $2
    AND recorded_at < $3::timestamptz - make_interval(secs => $4)
  ORDER BY recorded_at ASC, id ASC
  LIMIT $6
), excess_candidates AS (
  SELECT events.id, events.recorded_at FROM archimancy_public_stream_events events
  WHERE $5::bigint IS NOT NULL
    AND events.contract_name = $1 AND events.contract_version = $2
    AND events.sequence <= $5::bigint
  ORDER BY events.sequence ASC
  LIMIT $6
), combined AS (
  SELECT id, recorded_at FROM age_candidates
  UNION
  SELECT id, recorded_at FROM excess_candidates
), candidates AS (
  SELECT id FROM combined
  ORDER BY recorded_at ASC, id ASC
  LIMIT $6
), deleted AS (
DELETE FROM archimancy_public_stream_events events
USING candidates
WHERE events.id = candidates.id
RETURNING events.id, events.sequence, events.context_digest
), global_floor AS (
  INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through, updated_at)
  SELECT $1, $2, '', max(sequence), now() FROM deleted HAVING count(*) > 0
  ON CONFLICT (contract_name, contract_version, context_digest) DO UPDATE
  SET deleted_through = greatest(archimancy_public_stream_retention_floors.deleted_through, EXCLUDED.deleted_through), updated_at = now()
), context_floors AS (
  INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through, updated_at)
  SELECT $1, $2, context_digest, max(sequence), now() FROM deleted WHERE context_digest IS NOT NULL GROUP BY context_digest
  ON CONFLICT (contract_name, contract_version, context_digest) DO UPDATE
  SET deleted_through = greatest(archimancy_public_stream_retention_floors.deleted_through, EXCLUDED.deleted_through), updated_at = now()
)
SELECT id FROM deleted`, [name, version, now, options.stream.retention.maxAgeSeconds, excessCutoff, batchSize]);
    });
    const elapsedMs = Math.round(performance.now() - started);
    if (elapsedMs > 1_000) {
      const record = { event: 'archimancy-stream-retention-slow', stream: options.stream.definition.id, elapsedMs, deleted: rows.length, span, excessScanned, batchSize };
      if (options.logger) options.logger(record);
      else console.debug(JSON.stringify(record));
    }
    return { deleted: rows.length };
  } finally {
    if (ownsClient) await (await client).end({ timeout: 5 });
  }
}

export class ApplicationStreamAuthorizationError extends Error {
  readonly code = 'ARCHIMANCY_STREAM_FORBIDDEN';
  constructor(readonly stream: string) {
    super(`Application stream ${stream} replay is not authorized for the established principal.`);
    this.name = 'ApplicationStreamAuthorizationError';
  }
}

// typecast-boundary: normalizeSchema validates the opaque PostgreSQL JSON payload before it enters the stream envelope.
function streamEnvelope<TPayload extends object>(
  stream: ApplicationStreamBinding<TPayload>,
  row: Record<string, unknown>,
  includeTrustedContext: boolean,
  allowPoisonForProcessor = false,
): ApplicationStreamEnvelope<TPayload> {
  const rawPayload = postgresStreamJsonValue(row.payload);
  return validatedStreamEnvelope(stream, row, includeTrustedContext, rawPayload, allowPoisonForProcessor);
}

function catalogStreamEnvelope<TPayload extends object>(
  stream: ApplicationStreamBinding<TPayload>,
  row: Record<string, unknown>,
  includeTrustedContext: boolean,
  allowPoisonForProcessor = false,
): ApplicationStreamEnvelope<TPayload> {
  const rawPayload = postgresStreamJsonValue(row.payload);
  const recordedAt = row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at);
  const contractName = typeof row.contract_name === 'string' ? row.contract_name : stream.definition.name;
  const contractVersion = typeof row.contract_version === 'string' ? row.contract_version : stream.definition.version;
  const selectedContract = stream.catalog?.sources.find((candidate) => candidate.name === contractName && candidate.version === contractVersion);
  if (!selectedContract) throw new Error(`PostgreSQL returned an event outside ${stream.definition.id}'s pinned catalog revision.`);
  return validatedStreamEnvelope(stream, row, includeTrustedContext, {
    id: row.id,
    contract: { id: selectedContract.id, name: contractName, version: contractVersion },
    source: selectedContract.producer,
    occurredAt: recordedAt,
    recordedAt,
    detail: rawPayload,
  }, allowPoisonForProcessor);
}

function validatedStreamEnvelope<TPayload extends object>(
  stream: ApplicationStreamBinding<TPayload>,
  row: Record<string, unknown>,
  includeTrustedContext: boolean,
  candidatePayload: unknown,
  allowPoisonForProcessor = false,
): ApplicationStreamEnvelope<TPayload> {
  const sequence = Number(row.sequence);
  const recordedAt = row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at);
  const validIdentity = typeof row.id === 'string' && Number.isSafeInteger(sequence) && sequence >= 1 && typeof row.partition_key === 'string';
  const validCandidateObject = Boolean(candidatePayload && typeof candidatePayload === 'object' && !Array.isArray(candidatePayload));
  if (!validIdentity || (!validCandidateObject && !allowPoisonForProcessor)) {
    throw new Error(`PostgreSQL returned an invalid ${stream.definition.id} outbox row.`);
  }
  const contextDigest = typeof row.context_digest === 'string' && row.context_digest.length > 0 ? row.context_digest : undefined;
  const durableContext = includeTrustedContext
    ? durableEnvelopeContext(postgresStreamJsonValue(row.envelope))
    : undefined;
  const principal = applicationCommandPrincipal(durableContext);
  const trustedContext = durableContext ? applicationCommandTrustedContext(durableContext) : undefined;
  const changeScopes = durableContext?.changeScopes;
  const telemetry = includeTrustedContext
    ? durableEnvelopeTelemetry(postgresStreamJsonValue(row.envelope))
    : undefined;
  const baseEnvelope = {
    id: row.id as string,
    stream: { name: stream.definition.name, version: stream.definition.version },
    sequence,
    partitionKey: row.partition_key as string,
    recordedAt,
    ...(contextDigest ? { contextDigest } : {}),
    ...(principal ? { principal } : {}),
    ...(trustedContext ? { trustedContext } : {}),
    ...(changeScopes ? { changeScopes } : {}),
    ...(telemetry ? { telemetry } : {}),
  };
  if (!validCandidateObject) {
    return {
      ...baseEnvelope,
      poison: {
        code: 'ARCHIMANCY_STREAM_POISON_EVENT',
        message: `PostgreSQL returned a malformed ${stream.definition.id} event payload.`,
      },
      // typecast: poison-marked envelope never reaches application handlers and is dead-lettered immediately by the processor runtime.
      payload: { _poison: true } as unknown as TPayload,
    };
  }
  const payload = normalizeSchema(stream.definition.payload, `${stream.definition.id}.payload`).validate(candidatePayload as never);
  if (!payload.ok) {
    if (!allowPoisonForProcessor) {
      throw new Error(`PostgreSQL returned an invalid ${stream.definition.id} payload: ${payload.error.message}`);
    }
    return {
      ...baseEnvelope,
      poison: {
        code: 'ARCHIMANCY_STREAM_POISON_EVENT',
        message: `PostgreSQL returned an invalid ${stream.definition.id} payload: ${payload.error.message}`,
      },
      // typecast: poison-marked envelope preserves the raw persisted object for dead-letter inspection and never invokes handlers.
      payload: candidatePayload as unknown as TPayload,
    };
  }
  return {
    ...baseEnvelope,
    payload: payload.value,
  };
}

function durableEnvelopeTelemetry(
  envelope: unknown,
): import('@archimancy/core').ApplicationTelemetryEnvelopeV1 | undefined {
  if (!envelope || typeof envelope !== 'object') return undefined;
  const telemetry = Reflect.get(envelope, 'telemetry');
  try {
    validateApplicationTelemetryEnvelopeV1(telemetry);
    return telemetry;
  } catch {
    // Telemetry evidence never becomes application delivery authority. An
    // invalid carrier is dropped while the durable event remains consumable.
    return undefined;
  }
}

function postgresStreamJsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function durableEnvelopeContext(envelope: unknown): {
  readonly values: Readonly<Record<string, import('@archimancy/core').JsonValue>>;
  readonly digest?: string;
  readonly changeScopes?: Readonly<Record<string, string>>;
} | undefined {
  if (!envelope || typeof envelope !== 'object') return undefined;
  const context = Reflect.get(envelope, 'trustedContext');
  if (!context || typeof context !== 'object') return undefined;
  const values = Reflect.get(context, 'values');
  if (!values || typeof values !== 'object' || Array.isArray(values)) return undefined;
  const digest = Reflect.get(context, 'digest');
  const rawScopes = Reflect.get(context, 'changeScopes');
  const changeScopes = validChangeScopes(rawScopes) ? rawScopes : undefined;
  return {
    values: values as Readonly<Record<string, import('@archimancy/core').JsonValue>>,
    ...(typeof digest === 'string' && /^[a-f0-9]{64}$/i.test(digest) ? { digest } : {}),
    ...(changeScopes ? { changeScopes } : {}),
  };
}

function validChangeScopes(value: unknown): value is Readonly<Record<string, string>> {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.values(value).every((digest) => typeof digest === 'string' && /^[a-f0-9]{64}$/i.test(digest)),
  );
}
