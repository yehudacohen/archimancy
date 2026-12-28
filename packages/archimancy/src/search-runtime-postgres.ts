// typecast-file-boundary: PostgreSQL search rows and cursor payloads are validated against compiled index contracts before typed document reconstruction.
import { applicationPostgresSearchTables } from '@archimancy/deployment-contract';
import { postgresFrameworkTablesPresent, postgresSearchSchemaStatements } from '@archimancy/runtime/postgres-schema';
import type {
  ApplicationSearchComparison,
  ApplicationSearchRequest,
  ApplicationSearchResult,
  ApplicationSearchTextMatchMode,
} from './application-search.js';
import type {
  ApplicationPostgresSql,
  ApplicationPostgresTransactionSql,
} from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import { createApplicationSearchCursorCodec } from './search-cursor-codec.js';
import {
  computeSearchFacetBuckets,
  hasCustomSearchFacetSpecs,
  omitSearchWhereField,
} from './search-facets.js';
import { applicationSearchDigest } from './search-integrity.js';
import { applicationSearchLegacyOffsetDigestV07 } from './search-integrity-legacy-v07.js';
import {
  validateApplicationSearchAdmission as validateAdmission,
  validateApplicationSearchCommittedChange as validateChange,
  validateApplicationSearchPosition as validatePosition,
  validateApplicationSearchRequest,
  validateApplicationSearchRuntimeFields as validateRuntimeFields,
} from './search-validation.js';
import {
  type ApplicationSearchAdmissionScope,
  type ApplicationSearchChangePage,
  type ApplicationSearchChangeSource,
  type ApplicationSearchCommittedChange,
  ApplicationSearchFanOutError,
  ApplicationSearchHistoryLossError,
  type ApplicationSearchHydratedDocument,
  type ApplicationSearchHydration,
  type ApplicationSearchProjectionState,
  type ApplicationSearchRebuildResult,
  type ApplicationSearchRebuildValidation,
  type ApplicationSearchRuntime,
  type ApplicationSearchRuntimeFields,
  type ApplicationSearchSnapshotSource,
} from './search-runtime.js';

type SearchFieldMap<TDocument extends object> =
  ApplicationSearchRuntimeFields<TDocument>;

export interface PostgresApplicationSearchRuntimeOptions<
  TDocument extends object,
> {
  readonly logicalIndex: string;
  readonly indexRevision: string;
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly schema?: string;
  readonly initialGeneration?: string;
  readonly initialCheckpoint?: number;
  readonly sourceProjectionRevision?: string;
  readonly cursorSecret: string;
  /** Search page cursors expire after this duration; defaults to 15 minutes. */
  readonly cursorLifetimeMs?: number;
  readonly fields: SearchFieldMap<TDocument>;
  readonly hydration: ApplicationSearchHydration<TDocument>;
  readonly changes: ApplicationSearchChangeSource;
  readonly snapshot: ApplicationSearchSnapshotSource<TDocument>;
  readonly fanOutCeiling: number;
  /**
   * Complete candidate universes above this ceiling are rejected before
   * authorization-sensitive facets, sorting, pagination, or results exist.
   */
  readonly maximumCandidateRows?: number;
  /**
   * Lease timeout in milliseconds after which an abandoned `rebuilding_generation`
   * (e.g. from a pod terminated mid-rebuild) may be taken over and cleaned up by a
   * new rebuild. Defaults to 3 minutes (`180_000`).
   */
  readonly staleRebuildTimeoutMs?: number;
  /**
   * Default delay in milliseconds yielded between rebuild write/delete chunks so
   * background rebuilds do not saturate database IO. Defaults to `50`.
   */
  readonly rebuildChunkDelayMs?: number;
  /**
   * Bounded exponential backoff schedule (milliseconds) enforced after failed
   * rebuild attempts before a subsequent rebuild may start. Defaults to
   * `[10_000, 30_000, 120_000, 300_000]`. Pass `[]` to disable backoff.
   */
  readonly rebuildFailureBackoffMs?: readonly number[];
  /**
   * Open the search runtime strictly for reads (`refresh()` and `search()`).
   * Skips startup `INSERT ... ON CONFLICT DO NOTHING` initialization rows and
   * rejects mutating operations so read-only query gateways can run against
   * `SELECT`-only roles and PostgreSQL read standbys (`25006`).
   */
  readonly readOnly?: boolean;
  readonly now?: () => number;
}

export interface PostgresApplicationSearchRuntime<
  TDocument extends object,
> extends ApplicationSearchRuntime<TDocument> {
  /** Refreshes the process-local state view from durable provider authority. */
  refresh(): Promise<ApplicationSearchProjectionState>;
  close(): Promise<void>;
}

interface DurableIndexRow {
  readonly active_generation: unknown;
  readonly rebuilding_generation: unknown;
  readonly state: unknown;
  readonly retention_floor: unknown;
  readonly source_high_watermark: unknown;
  readonly last_applied_recorded_at: unknown;
  readonly previous_generations: unknown;
  readonly checkpoint: unknown;
}

interface DurableDocumentRow {
  readonly document_id: unknown;
  readonly document: unknown;
  readonly source_projection_revision: unknown;
  readonly score: unknown;
}

interface DurableGenerationRow {
  readonly checkpoint: unknown;
}

const SEARCH_INDEXES = 'archimancy_search_indexes';
const SEARCH_GENERATIONS = 'archimancy_search_generations';
const SEARCH_DOCUMENTS = 'archimancy_search_documents';
const SEARCH_APPLIED_CHANGES = 'archimancy_search_applied_changes';
const DEFAULT_STALE_REBUILD_TIMEOUT_MS = 3 * 60_000;
const DEFAULT_REBUILD_BATCH_SIZE = 250;
const DEFAULT_REBUILD_CHUNK_DELAY_MS = 50;
const DEFAULT_DELETE_BATCH_SIZE = 1_000;
const DEFAULT_REBUILD_FAILURE_BACKOFF_MS: readonly number[] = Object.freeze([
  10_000,
  30_000,
  120_000,
  300_000,
]);

/**
 * The idempotent schema of the PostgreSQL search backend in one schema. A
 * generated application's framework migration runs it; a standalone caller
 * runs it before opening the runtime, which only checks the tables.
 */
export function postgresApplicationSearchMigrationSql(schema = 'public'): readonly string[] {
  return postgresSearchSchemaStatements(postgresIdentifier(schema, 'schema'));
}

/**
 * Persistent bounded PostgreSQL implementation of the provider-neutral search
 * runtime. Canonical data remains outside these tables; every stored document
 * is a rebuildable whole-document projection.
 */
export async function createPostgresApplicationSearchRuntime<
  TDocument extends object,
>(
  options: PostgresApplicationSearchRuntimeOptions<TDocument>,
): Promise<PostgresApplicationSearchRuntime<TDocument>> {
  const url = options.sql ? undefined : options.databaseUrl;
  return openPostgresApplicationSearchRuntime(options, url ? () => createApplicationPostgresSql(url) : undefined);
}

/** @internal Generated gateways supply their already selected pool. */
export function createPostgresApplicationSearchRuntimeFromSql<TDocument extends object>(
  options: Omit<PostgresApplicationSearchRuntimeOptions<TDocument>, 'databaseUrl' | 'sql'>
    & { readonly sql: ApplicationPostgresSql },
): Promise<PostgresApplicationSearchRuntime<TDocument>> {
  return openPostgresApplicationSearchRuntime(options);
}

async function openPostgresApplicationSearchRuntime<TDocument extends object>(
  options: PostgresApplicationSearchRuntimeOptions<TDocument>,
  connect?: () => Promise<ApplicationPostgresSql>,
): Promise<PostgresApplicationSearchRuntime<TDocument>> {
  assertStableIdentifier(options.logicalIndex, 'logicalIndex');
  assertStableIdentifier(options.indexRevision, 'indexRevision');
  if (!options.cursorSecret) {
    throw new Error(
      `Search index ${options.logicalIndex} requires a non-empty cursor secret.`,
    );
  }
  const suppliedSql = options.sql;
  const openSql = suppliedSql ? () => suppliedSql : connect;
  if (!openSql) {
    throw new Error(
      `Search index ${options.logicalIndex} requires databaseUrl or an injected PostgreSQL client.`,
    );
  }
  const schema = postgresIdentifier(options.schema ?? 'public', 'schema');
  const initialGeneration = options.initialGeneration ?? 'initial';
  assertStableIdentifier(initialGeneration, 'initialGeneration');
  const initialCheckpoint = boundedInteger(
    options.initialCheckpoint ?? 0,
    0,
    Number.MAX_SAFE_INTEGER,
    'initialCheckpoint',
  );
  const fanOutCeiling = boundedInteger(
    options.fanOutCeiling,
    1,
    1_000_000,
    'fanOutCeiling',
  );
  const maximumCandidateRows = boundedInteger(
    options.maximumCandidateRows ?? 100_000,
    1,
    1_000_000,
    'maximumCandidateRows',
  );
  const staleRebuildTimeoutMs = boundedInteger(
    options.staleRebuildTimeoutMs ?? DEFAULT_STALE_REBUILD_TIMEOUT_MS,
    1,
    24 * 60 * 60 * 1_000,
    'staleRebuildTimeoutMs',
  );
  const defaultRebuildChunkDelayMs = boundedInteger(
    options.rebuildChunkDelayMs ?? DEFAULT_REBUILD_CHUNK_DELAY_MS,
    0,
    60_000,
    'rebuildChunkDelayMs',
  );
  const rebuildFailureBackoffSchedule = (
    options.rebuildFailureBackoffMs ?? DEFAULT_REBUILD_FAILURE_BACKOFF_MS
  ).map((delayMs, index) =>
    boundedInteger(delayMs, 0, 24 * 60 * 60 * 1_000, `rebuildFailureBackoffMs[${index}]`),
  );
  const ownsClient = !suppliedSql;
  const sql = suppliedSql ?? await openSql();
  const tables = {
    indexes: qualified(schema, SEARCH_INDEXES),
    generations: qualified(schema, SEARCH_GENERATIONS),
    documents: qualified(schema, SEARCH_DOCUMENTS),
    applied: qualified(schema, SEARCH_APPLIED_CHANGES),
  };
  const identityParameters = [options.logicalIndex, options.indexRevision] as const;
  const lockIdentity = `archimancy.search/${options.logicalIndex}/${options.indexRevision}`;
  const now = options.now ?? Date.now;
  const cursorCodec = createApplicationSearchCursorCodec({
    secret: options.cursorSecret,
    now,
    ...(options.cursorLifetimeMs === undefined
      ? {}
      : { lifetimeMs: options.cursorLifetimeMs }),
  });
  validateRuntimeFields(options.fields);

  // Every logical index in this backend schema shares these physical tables. The
  // migration creates them, so the workload's own login role needs no CREATE.
  if (!await postgresFrameworkTablesPresent(sql, applicationPostgresSearchTables.map(table => qualified(schema, table)))) {
    if (ownsClient) await sql.end({ timeout: 5 });
    throw new Error(`SEARCH_SCHEMA_MISSING: the search tables of schema ${schema} are not migrated.`);
  }
  // @environment runtime ARCHIMANCY_POSTGRES_READ_ONLY: written into read-only endpoint workloads by the deploy target.
  const readOnly = options.readOnly ?? (process.env?.ARCHIMANCY_POSTGRES_READ_ONLY === 'true');
  const assertWritable = () => {
    if (readOnly) {
      throw new Error(
        `SEARCH_RUNTIME_READ_ONLY: read-only search runtime for ${options.logicalIndex}/${options.indexRevision} cannot mutate search tables.`,
      );
    }
  };
  const notInitializedError = (cause?: unknown) => new Error(
    `SEARCH_INDEX_NOT_INITIALIZED: search index ${options.logicalIndex}/${options.indexRevision} in schema ${schema} has not been initialized by its search projection worker.`,
    cause === undefined ? undefined : { cause },
  );
  const isMissingSearchIndexStateError = (error: unknown): boolean =>
    error instanceof Error && error.message.includes('search index state');
  if (!readOnly) {
    await sql.unsafe(
      `INSERT INTO ${tables.indexes} (
        logical_index,
        index_revision,
        active_generation,
        state,
        retention_floor,
        source_high_watermark
      ) VALUES ($1, $2, $3, 'current', 0, $4)
      ON CONFLICT (logical_index, index_revision) DO NOTHING`,
      [
        options.logicalIndex,
        options.indexRevision,
        initialGeneration,
        initialCheckpoint,
      ],
    );
    await sql.unsafe(
      `INSERT INTO ${tables.generations} (
        logical_index,
        index_revision,
        generation,
        checkpoint
      ) VALUES ($1, $2, $3, $4)
      ON CONFLICT (logical_index, index_revision, generation) DO NOTHING`,
      [
        options.logicalIndex,
        options.indexRevision,
        initialGeneration,
        initialCheckpoint,
      ],
    );
  }

  let cachedState: ApplicationSearchProjectionState = {
    logicalIndex: options.logicalIndex,
    indexRevision: options.indexRevision,
    activeGeneration: initialGeneration,
    checkpoint: initialCheckpoint,
    state: 'rebuildRequired',
    retentionFloor: 0,
    previousGenerations: [],
  };
  let cachedSourceHighWatermark = initialCheckpoint;
  let cachedLastAppliedAt: number | undefined;
  let activeRebuildGeneration: string | undefined;
  let consecutiveRebuildFailures = 0;
  let rebuildBackoffUntilMs = 0;

  const deleteGenerationDataInBatches = async (
    generation: string,
    deleteOptions?: {
      readonly batchSize?: number;
      readonly chunkDelayMs?: number;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<void> => {
    const deleteLimit = boundedInteger(
      deleteOptions?.batchSize ?? DEFAULT_DELETE_BATCH_SIZE,
      1,
      5_000,
      'deleteBatchSize',
    );
    const delayMs = boundedInteger(
      deleteOptions?.chunkDelayMs ?? defaultRebuildChunkDelayMs,
      0,
      60_000,
      'chunkDelayMs',
    );
    while (true) {
      deleteOptions?.signal?.throwIfAborted();
      const deleted = await sql.begin(async (transaction) => {
        const rows = await transaction.unsafe(
          `WITH doomed AS (
            SELECT commit_position
            FROM ${tables.applied}
            WHERE logical_index = $1 AND index_revision = $2 AND generation = $3
            ORDER BY commit_position ASC
            LIMIT $4
          )
          DELETE FROM ${tables.applied} AS target
          USING doomed
          WHERE target.logical_index = $1
            AND target.index_revision = $2
            AND target.generation = $3
            AND target.commit_position = doomed.commit_position
          RETURNING target.commit_position`,
          [...identityParameters, generation, deleteLimit],
        );
        return rows.length;
      });
      if (deleted < deleteLimit) break;
      if (delayMs > 0) await sleepWithSignal(delayMs, deleteOptions?.signal);
    }
    while (true) {
      deleteOptions?.signal?.throwIfAborted();
      const deleted = await sql.begin(async (transaction) => {
        const rows = await transaction.unsafe(
          `WITH doomed AS (
            SELECT document_id
            FROM ${tables.documents}
            WHERE logical_index = $1 AND index_revision = $2 AND generation = $3
            ORDER BY document_id ASC
            LIMIT $4
          )
          DELETE FROM ${tables.documents} AS target
          USING doomed
          WHERE target.logical_index = $1
            AND target.index_revision = $2
            AND target.generation = $3
            AND target.document_id = doomed.document_id
          RETURNING target.document_id`,
          [...identityParameters, generation, deleteLimit],
        );
        return rows.length;
      });
      if (deleted < deleteLimit) break;
      if (delayMs > 0) await sleepWithSignal(delayMs, deleteOptions?.signal);
    }
  };

  const refresh = async (): Promise<ApplicationSearchProjectionState> => {
    let detailed: Awaited<ReturnType<typeof readDetailedState>>;
    try {
      detailed = await readDetailedState(sql, tables, identityParameters);
    } catch (error) {
      if (readOnly && isMissingSearchIndexStateError(error)) {
        throw notInitializedError(error);
      }
      throw error;
    }
    cachedState = detailed.state;
    cachedSourceHighWatermark = detailed.sourceHighWatermark;
    cachedLastAppliedAt = detailed.lastAppliedAt;
    return cachedState;
  };
  try {
    await refresh();
  } catch (error) {
    // Allow read-only gateways to start cleanly before the search projection
    // worker seeds the index row; refresh()/search() re-check lazily without
    // requiring a pod restart.
    if (!(readOnly && error instanceof Error && error.message.startsWith('SEARCH_INDEX_NOT_INITIALIZED:'))) {
      if (ownsClient) await sql.end({ timeout: 5 });
      throw error;
    }
  }

  const setSourcePage = async (
    page: ApplicationSearchChangePage,
    checkpoint: number,
  ): Promise<void> => {
    validatePosition(page.retentionFloor, 'retentionFloor');
    validatePosition(page.highWatermark, 'highWatermark');
    await sql.begin(async (transaction) => {
      await acquireSearchLock(transaction, lockIdentity);
      await transaction.unsafe(
        `UPDATE ${tables.indexes}
        SET retention_floor = $3::bigint,
            source_high_watermark = GREATEST(
              source_high_watermark,
              $4::bigint
            ),
            state = CASE
              WHEN $3::bigint > $5::bigint + 1 THEN 'rebuildRequired'
              WHEN $5::bigint >= GREATEST(
                source_high_watermark,
                $4::bigint
              ) THEN 'current'
              ELSE 'lagging'
            END,
            updated_at = now()
        WHERE logical_index = $1 AND index_revision = $2`,
        [
          options.logicalIndex,
          options.indexRevision,
          page.retentionFloor,
          page.highWatermark,
          checkpoint,
        ],
      );
    });
    await refresh();
    if (page.retentionFloor > checkpoint + 1) {
      throw new ApplicationSearchHistoryLossError(
        options.logicalIndex,
        checkpoint,
        page.retentionFloor,
      );
    }
  };

  const hydrateChange = async (
    change: ApplicationSearchCommittedChange,
  ): Promise<readonly ApplicationSearchHydratedDocument<TDocument>[]> => {
    validateChange(change);
    const affected = await options.hydration.affectedRoots(change, {
      maximum: fanOutCeiling + 1,
    });
    if (!affected.complete || affected.identities.length > fanOutCeiling) {
      await sql.unsafe(
        `UPDATE ${tables.indexes}
        SET state = 'lagging', updated_at = now()
        WHERE logical_index = $1 AND index_revision = $2`,
        identityParameters,
      );
      await refresh();
      throw new ApplicationSearchFanOutError(
        options.logicalIndex,
        change.id,
        fanOutCeiling,
      );
    }
    const identities = [...new Set(affected.identities)].sort();
    const hydrated = await options.hydration.hydrate(identities, {
      frontier: change.commitPosition,
    });
    const candidates = new Map(
      hydrated.map((candidate) => [candidate.id, candidate]),
    );
    return identities.map(
      (identity) =>
        candidates.get(identity) ?? {
          id: identity,
          document: null,
          sourceProjectionRevision: '',
        },
    );
  };

  const applyToGeneration = async (
    generation: string,
    change: ApplicationSearchCommittedChange,
    hydrated: readonly ApplicationSearchHydratedDocument<TDocument>[],
    updateActiveState: boolean,
    allowSourceGaps = false,
  ): Promise<boolean> => {
    const applied = await sql.begin(async (transaction) => {
      await acquireSearchLock(transaction, lockIdentity);
      const indexRows = await transaction.unsafe(
        `SELECT active_generation, state
        FROM ${tables.indexes}
        WHERE logical_index = $1 AND index_revision = $2
        FOR UPDATE`,
        identityParameters,
      );
      const indexRow = requiredRow(indexRows, 'search index state');
      if (
        updateActiveState
        && String(indexRow.state) === 'rebuildRequired'
      ) {
        const state = await readState(
          transaction,
          tables,
          identityParameters,
        );
        throw new ApplicationSearchHistoryLossError(
          options.logicalIndex,
          state.checkpoint,
          state.retentionFloor,
        );
      }
      if (
        updateActiveState
        && String(indexRow.active_generation) !== generation
      ) {
        throw new Error(
          `Search index ${options.logicalIndex} active generation changed from ${generation} to ${String(indexRow.active_generation)} before apply.`,
        );
      }
      const generationRows = await transaction.unsafe(
        `SELECT checkpoint
        FROM ${tables.generations}
        WHERE logical_index = $1
          AND index_revision = $2
          AND generation = $3
        FOR UPDATE`,
        [...identityParameters, generation],
      );
      const generationRow = requiredRow(
        generationRows,
        `search generation ${generation}`,
      ) as unknown as DurableGenerationRow;
      const checkpoint = databaseInteger(
        generationRow.checkpoint,
        'generation checkpoint',
      );
      if (change.commitPosition <= checkpoint) {
        const evidence = await transaction.unsafe(
          `SELECT change_id
          FROM ${tables.applied}
          WHERE logical_index = $1
            AND index_revision = $2
            AND generation = $3
            AND commit_position = $4`,
          [
            ...identityParameters,
            generation,
            change.commitPosition,
          ],
        );
        const appliedId =
          evidence.length === 0
            ? undefined
            : String(
                Reflect.get(
                  requiredRow(evidence, 'applied change evidence'),
                  'change_id',
                ),
              );
        if (appliedId === undefined || appliedId === change.id) return false;
        throw new Error(
          `Search index ${options.logicalIndex} commit position ${change.commitPosition} was already applied as ${appliedId}, not ${change.id}.`,
        );
      }
      if (!allowSourceGaps && change.commitPosition !== checkpoint + 1) {
        throw new Error(
          `Search index ${options.logicalIndex} cannot advance generation ${generation} from checkpoint ${checkpoint} to non-contiguous commit position ${change.commitPosition}.`,
        );
      }
      await replaceDocuments(
        transaction,
        tables.documents,
        options.logicalIndex,
        options.indexRevision,
        generation,
        hydrated,
        options.fields,
      );
      await transaction.unsafe(
        `INSERT INTO ${tables.applied} (
          logical_index,
          index_revision,
          generation,
          commit_position,
          change_id
        ) VALUES ($1, $2, $3, $4, $5)`,
        [
          ...identityParameters,
          generation,
          change.commitPosition,
          change.id,
        ],
      );
      await transaction.unsafe(
        `UPDATE ${tables.generations}
        SET checkpoint = $4
        WHERE logical_index = $1
          AND index_revision = $2
          AND generation = $3`,
        [
          ...identityParameters,
          generation,
          change.commitPosition,
        ],
      );
      if (updateActiveState) {
        await transaction.unsafe(
          `UPDATE ${tables.indexes}
          SET source_high_watermark = GREATEST(source_high_watermark, $3),
              last_applied_recorded_at = $4::timestamptz,
              state = CASE
                WHEN $3 >= source_high_watermark THEN 'current'
                ELSE 'lagging'
              END,
              updated_at = now()
          WHERE logical_index = $1 AND index_revision = $2`,
          [
            ...identityParameters,
            change.commitPosition,
            change.recordedAt,
          ],
        );
      }
      return true;
    });
    await refresh();
    return applied;
  };

  // Generated relational change sources are filtered to the models that feed
  // one index, but their commit positions and high watermark belong to the
  // shared transaction log. An exhausted page therefore proves that no
  // relevant change exists through its high watermark, including positions
  // occupied only by unrelated models.
  const advanceEmptyFrontier = async (
    generation: string,
    page: ApplicationSearchChangePage,
    checkpoint: number,
  ): Promise<void> => {
    validatePosition(page.retentionFloor, 'retentionFloor');
    validatePosition(page.highWatermark, 'highWatermark');
    const nextCheckpoint = Math.max(checkpoint, page.highWatermark);
    if (
      nextCheckpoint === checkpoint
      && page.retentionFloor === cachedState.retentionFloor
      && cachedSourceHighWatermark === Math.max(cachedSourceHighWatermark, page.highWatermark)
      && cachedState.state === 'current'
    ) {
      return;
    }
    await sql.begin(async (transaction) => {
      await acquireSearchLock(transaction, lockIdentity);
      if (nextCheckpoint > checkpoint) {
        await transaction.unsafe(
          `UPDATE ${tables.generations}
          SET checkpoint = GREATEST(checkpoint, $4::bigint)
          WHERE logical_index = $1
            AND index_revision = $2
            AND generation = $3`,
          [...identityParameters, generation, nextCheckpoint],
        );
      }
      await transaction.unsafe(
        `UPDATE ${tables.indexes}
        SET retention_floor = $3::bigint,
            source_high_watermark = GREATEST(
              source_high_watermark,
              $4::bigint
            ),
            state = CASE
              WHEN $5::bigint >= GREATEST(
                source_high_watermark,
                $4::bigint
              ) THEN 'current'
              ELSE 'lagging'
            END,
            updated_at = now()
        WHERE logical_index = $1 AND index_revision = $2`,
        [
          options.logicalIndex,
          options.indexRevision,
          page.retentionFloor,
          page.highWatermark,
          nextCheckpoint,
        ],
      );
    });
    await refresh();
  };

  const advanceGenerationThrough = async (
    generation: string,
    checkpoint: number,
    updateActiveState: boolean,
  ): Promise<void> => {
    await sql.begin(async (transaction) => {
      await acquireSearchLock(transaction, lockIdentity);
      await transaction.unsafe(
        `UPDATE ${tables.generations}
        SET checkpoint = GREATEST(checkpoint, $4::bigint)
        WHERE logical_index = $1
          AND index_revision = $2
          AND generation = $3`,
        [...identityParameters, generation, checkpoint],
      );
      if (updateActiveState) {
        await transaction.unsafe(
          `UPDATE ${tables.indexes}
          SET state = CASE
                WHEN $3::bigint >= source_high_watermark THEN 'current'
                ELSE 'lagging'
              END,
              updated_at = now()
          WHERE logical_index = $1 AND index_revision = $2`,
          [...identityParameters, checkpoint],
        );
      }
    });
    await refresh();
  };

  const runtime: PostgresApplicationSearchRuntime<TDocument> = {
    state() {
      return { ...cachedState, previousGenerations: [...cachedState.previousGenerations] };
    },
    refresh,
    async apply(change) {
      assertWritable();
      await refresh();
      const state = cachedState;
      if (state.state === 'rebuildRequired') {
        throw new ApplicationSearchHistoryLossError(
          options.logicalIndex,
          state.checkpoint,
          state.retentionFloor,
        );
      }
      const hydrated = await hydrateChange(change);
      await applyToGeneration(
        state.activeGeneration,
        change,
        hydrated,
        true,
      );
    },
    async synchronize(synchronizeOptions = {}) {
      assertWritable();
      const batchSize = boundedInteger(
        synchronizeOptions.batchSize ?? 250,
        1,
        1_000,
        'batchSize',
      );
      const maximumBatches = boundedInteger(
        synchronizeOptions.maximumBatches ?? 100,
        1,
        10_000,
        'maximumBatches',
      );
      let applied = 0;
      for (let batch = 0; batch < maximumBatches; batch += 1) {
        await refresh();
        const state = cachedState;
        if (state.state === 'rebuildRequired') {
          throw new ApplicationSearchHistoryLossError(
            options.logicalIndex,
            state.checkpoint,
            state.retentionFloor,
          );
        }
        const page = await options.changes.read(state.checkpoint, batchSize);
        if (
          page.items.length === 0
          && page.exhausted
          && page.retentionFloor <= state.checkpoint + 1
        ) {
          await advanceEmptyFrontier(
            state.activeGeneration,
            page,
            state.checkpoint,
          );
          return {
            applied,
            checkpoint: cachedState.checkpoint,
            exhausted: true,
          };
        }
        await setSourcePage(page, state.checkpoint);
        for (const change of page.items) {
          const hydrated = await hydrateChange(change);
          if (
            await applyToGeneration(
              state.activeGeneration,
              change,
              hydrated,
              true,
              true,
            )
          ) {
            applied += 1;
          }
        }
        if (page.exhausted) {
          await advanceGenerationThrough(
            state.activeGeneration,
            page.highWatermark,
            true,
          );
          return {
            applied,
            checkpoint: cachedState.checkpoint,
            exhausted: true,
          };
        }
      }
      return {
        applied,
        checkpoint: cachedState.checkpoint,
        exhausted: false,
      };
    },
    async rebuild(rebuildOptions): Promise<ApplicationSearchRebuildResult> {
      assertWritable();
      assertStableIdentifier(rebuildOptions.generation, 'generation');
      if (activeRebuildGeneration !== undefined) {
        throw new ApplicationSearchRebuildInProgressError(
          options.logicalIndex,
          activeRebuildGeneration,
        );
      }
      const attemptStartedAt = now();
      if (rebuildBackoffUntilMs > attemptStartedAt) {
        throw new ApplicationSearchRebuildBackoffError(
          options.logicalIndex,
          rebuildBackoffUntilMs - attemptStartedAt,
          rebuildBackoffUntilMs,
        );
      }
      const batchSize = boundedInteger(
        rebuildOptions.batchSize ?? DEFAULT_REBUILD_BATCH_SIZE,
        1,
        2_000,
        'batchSize',
      );
      const chunkDelayMs = boundedInteger(
        rebuildOptions.chunkDelayMs ?? defaultRebuildChunkDelayMs,
        0,
        60_000,
        'chunkDelayMs',
      );
      const maximumSnapshotPages = boundedInteger(
        rebuildOptions.maximumSnapshotPages ?? 10_000,
        1,
        100_000,
        'maximumSnapshotPages',
      );
      const maximumCatchupBatches = boundedInteger(
        rebuildOptions.maximumCatchupBatches ?? 10_000,
        1,
        100_000,
        'maximumCatchupBatches',
      );
      const maximumSnapshotAttempts = boundedInteger(
        rebuildOptions.maximumSnapshotAttempts ?? 4,
        1,
        100,
        'maximumSnapshotAttempts',
      );
      const recordRebuildFailure = () => {
        if (rebuildFailureBackoffSchedule.length === 0) return;
        consecutiveRebuildFailures += 1;
        const scheduleIndex = Math.min(
          consecutiveRebuildFailures - 1,
          rebuildFailureBackoffSchedule.length - 1,
        );
        const backoffMs = rebuildFailureBackoffSchedule[scheduleIndex] ?? 0;
        rebuildBackoffUntilMs = now() + backoffMs;
      };
      const clearGeneration = async (generation: string) => {
        await deleteGenerationDataInBatches(generation, {
          chunkDelayMs,
          signal: rebuildOptions.signal,
        });
        await sql.begin(async (transaction) => {
          await acquireSearchLock(transaction, lockIdentity);
          await transaction.unsafe(
            `UPDATE ${tables.generations}
            SET checkpoint = 0
            WHERE logical_index = $1 AND index_revision = $2 AND generation = $3`,
            [...identityParameters, generation],
          );
        });
      };

      activeRebuildGeneration = rebuildOptions.generation;
      let leaseClaimed = false;
      try {
        await refresh();
        if (rebuildOptions.generation === cachedState.activeGeneration) {
          throw new Error(
            `Search index ${options.logicalIndex} cannot rebuild its active generation in place.`,
          );
        }
        const expiredOrphanGeneration = await sql.begin(async (transaction) => {
          await acquireSearchLock(transaction, lockIdentity);
          const rows = await transaction.unsafe(
            `SELECT active_generation,
                    rebuilding_generation,
                    previous_generations,
                    updated_at,
                    (EXTRACT(EPOCH FROM (now() - updated_at)) * 1000) AS rebuilding_age_ms
            FROM ${tables.indexes}
            WHERE logical_index = $1 AND index_revision = $2
            FOR UPDATE`,
            identityParameters,
          );
          const row = requiredRow(rows, 'search index state');
          const rebuilding =
            row.rebuilding_generation === null
            || row.rebuilding_generation === undefined
              ? undefined
              : String(row.rebuilding_generation);
          if (String(row.active_generation) === rebuildOptions.generation) {
            throw new Error(
              `Search index ${options.logicalIndex} cannot rebuild its active generation in place.`,
            );
          }
          let orphaned: string | undefined;
          if (rebuilding && rebuilding !== rebuildOptions.generation) {
            const dbAgeMs = Number(row.rebuilding_age_ms ?? 0);
            const updatedAtMs = row.updated_at instanceof Date
              ? row.updated_at.getTime()
              : typeof row.updated_at === 'string'
                ? Date.parse(row.updated_at)
                : Number.NaN;
            const clockAgeMs = options.now && Number.isFinite(updatedAtMs)
              ? now() - updatedAtMs
              : dbAgeMs;
            const rebuildingAgeMs = Math.max(
              Number.isFinite(dbAgeMs) ? dbAgeMs : 0,
              Number.isFinite(clockAgeMs) ? clockAgeMs : 0,
            );
            if (rebuildingAgeMs < staleRebuildTimeoutMs) {
              throw new ApplicationSearchRebuildInProgressError(
                options.logicalIndex,
                rebuilding,
              );
            }
            // Orphaned rebuild lease expired: record it for bounded chunk cleanup
            // outside the index lock so large aborted rebuilds never stall OLTP.
            orphaned = rebuilding;
            const prior = parseStringArray(row.previous_generations);
            const nextPrior = [...new Set([...prior, rebuilding])];
            await transaction.unsafe(
              `UPDATE ${tables.indexes}
              SET previous_generations = $3::jsonb
              WHERE logical_index = $1 AND index_revision = $2`,
              [...identityParameters, transaction.json(nextPrior)],
            );
          }
          await transaction.unsafe(
            `UPDATE ${tables.indexes}
            SET rebuilding_generation = $3, updated_at = now()
            WHERE logical_index = $1 AND index_revision = $2`,
            [...identityParameters, rebuildOptions.generation],
          );
          await transaction.unsafe(
            `INSERT INTO ${tables.generations} (
              logical_index,
              index_revision,
              generation,
              checkpoint
            ) VALUES ($1, $2, $3, 0)
            ON CONFLICT (logical_index, index_revision, generation)
            DO UPDATE SET checkpoint = 0, created_at = now()`,
            [...identityParameters, rebuildOptions.generation],
          );
          return orphaned;
        });
        leaseClaimed = true;

        if (expiredOrphanGeneration) {
          await deleteGenerationDataInBatches(expiredOrphanGeneration, {
            chunkDelayMs,
            signal: rebuildOptions.signal,
          });
          await sql.begin(async (transaction) => {
            await acquireSearchLock(transaction, lockIdentity);
            const rows = await transaction.unsafe(
              `SELECT previous_generations
              FROM ${tables.indexes}
              WHERE logical_index = $1 AND index_revision = $2
              FOR UPDATE`,
              identityParameters,
            );
            const row = requiredRow(rows, 'search index state');
            const nextPrior = parseStringArray(row.previous_generations).filter(
              (candidate) => candidate !== expiredOrphanGeneration,
            );
            await transaction.unsafe(
              `DELETE FROM ${tables.generations}
              WHERE logical_index = $1 AND index_revision = $2 AND generation = $3`,
              [...identityParameters, expiredOrphanGeneration],
            );
            await transaction.unsafe(
              `UPDATE ${tables.indexes}
              SET previous_generations = $3::jsonb, updated_at = now()
              WHERE logical_index = $1 AND index_revision = $2`,
              [...identityParameters, transaction.json(nextPrior)],
            );
          });
        }
        await deleteGenerationDataInBatches(rebuildOptions.generation, {
          chunkDelayMs,
          signal: rebuildOptions.signal,
        });
        await refresh();

        const takeSnapshot = async () => {
          rebuildOptions.signal?.throwIfAborted();
          const snapshotted = await options.snapshot.open();
          validatePosition(snapshotted.frontier, 'snapshot frontier');
          if (!snapshotted.snapshotId) {
            throw new Error(
              `Search index ${options.logicalIndex} snapshot returned an empty identity.`,
            );
          }
          let cursor: string | undefined;
          let snapshotExhausted = false;
          try {
            for (
              let pageNumber = 0;
              pageNumber < maximumSnapshotPages;
              pageNumber += 1
            ) {
              rebuildOptions.signal?.throwIfAborted();
              const page = await options.snapshot.read(
                snapshotted.snapshotId,
                cursor,
                batchSize,
              );
              await sql.begin(async (transaction) => {
                await replaceDocuments(
                  transaction,
                  tables.documents,
                  options.logicalIndex,
                  options.indexRevision,
                  rebuildOptions.generation,
                  page.items,
                  options.fields,
                );
                await transaction.unsafe(
                  `UPDATE ${tables.generations}
                  SET checkpoint = $4
                  WHERE logical_index = $1
                    AND index_revision = $2
                    AND generation = $3`,
                  [
                    ...identityParameters,
                    rebuildOptions.generation,
                    snapshotted.frontier,
                  ],
                );
                await transaction.unsafe(
                  `UPDATE ${tables.indexes}
                  SET updated_at = now()
                  WHERE logical_index = $1
                    AND index_revision = $2
                    AND rebuilding_generation = $3`,
                  [...identityParameters, rebuildOptions.generation],
                );
              });
              cursor = page.cursor;
              if (page.exhausted) {
                snapshotExhausted = true;
                break;
              }
              if (!cursor) {
                throw new Error(
                  `Search index ${options.logicalIndex} snapshot page is not exhausted and has no cursor.`,
                );
              }
              if (chunkDelayMs > 0) {
                await sleepWithSignal(chunkDelayMs, rebuildOptions.signal);
              }
            }
            if (!snapshotExhausted) {
              throw new Error(
                `Search index ${options.logicalIndex} rebuild exceeded its ${maximumSnapshotPages}-page snapshot bound.`,
              );
            }
          } finally {
            await options.snapshot.close(snapshotted.snapshotId).catch(() => undefined);
          }
          return snapshotted;
        };
        // Catch up from the snapshot point. Only a model-wide change newer
        // than the snapshot takes another, bounded, snapshot.
        let opened = await takeSnapshot();
        let rebuildingCheckpoint = opened.frontier;
        for (let attempt = 1; ; attempt += 1) {
          let caughtUp = false;
          let barrier: number | undefined;
          rebuildingCheckpoint = opened.frontier;
          for (
            let batch = 0;
            batch < maximumCatchupBatches;
            batch += 1
          ) {
            rebuildOptions.signal?.throwIfAborted();
            const page = await options.changes.read(
              rebuildingCheckpoint,
              batchSize,
            );
            if (page.retentionFloor > rebuildingCheckpoint + 1) {
              // A model-wide change newer than this snapshot: the next
              // snapshot is taken at or after it. Ordinary row changes never
              // land here; they are caught up from the snapshot point.
              barrier = page.retentionFloor;
              break;
            }
            await setSourcePage(page, rebuildingCheckpoint);
            for (const change of page.items) {
              rebuildOptions.signal?.throwIfAborted();
              const hydrated = await hydrateChange(change);
              await applyToGeneration(
                rebuildOptions.generation,
                change,
                hydrated,
                false,
                true,
              );
              rebuildingCheckpoint = change.commitPosition;
            }
            if (page.exhausted) {
              await advanceGenerationThrough(
                rebuildOptions.generation,
                page.highWatermark,
                false,
              );
              rebuildingCheckpoint = Math.max(
                rebuildingCheckpoint,
                page.highWatermark,
              );
            }
            if (
              page.exhausted
              && rebuildingCheckpoint >= page.highWatermark
            ) {
              caughtUp = true;
              break;
            }
            if (chunkDelayMs > 0) {
              await sleepWithSignal(chunkDelayMs, rebuildOptions.signal);
            }
          }
          if (caughtUp) break;
          if (barrier === undefined) {
            throw new Error(
              `Search index ${options.logicalIndex} rebuild did not catch up within ${maximumCatchupBatches} bounded batches.`,
            );
          }
          if (attempt >= maximumSnapshotAttempts) {
            throw new ApplicationSearchHistoryLossError(
              options.logicalIndex,
              rebuildingCheckpoint,
              barrier,
            );
          }
          await clearGeneration(rebuildOptions.generation);
          opened = await takeSnapshot();
        }

        const validation = await readValidation(
          sql,
          tables.documents,
          options.logicalIndex,
          options.indexRevision,
          rebuildOptions.generation,
        );
        if (
          !validation.schemaCompatible
          || !validation.authorizationCompatible
        ) {
          throw new Error(
            `Search index ${options.logicalIndex} generation ${rebuildOptions.generation} failed schema or authorization validation.`,
          );
        }
        await rebuildOptions.validate?.(validation);

        const previousGeneration = await sql.begin(async (transaction) => {
          await acquireSearchLock(transaction, lockIdentity);
          const rows = await transaction.unsafe(
            `SELECT active_generation,
                    rebuilding_generation,
                    source_high_watermark,
                    previous_generations
            FROM ${tables.indexes}
            WHERE logical_index = $1 AND index_revision = $2
            FOR UPDATE`,
            identityParameters,
          );
          const row = requiredRow(rows, 'search index state');
          if (
            String(row.rebuilding_generation)
            !== rebuildOptions.generation
          ) {
            throw new Error(
              `Search index ${options.logicalIndex} rebuilding generation changed before cutover.`,
            );
          }
          const highWatermark = databaseInteger(
            row.source_high_watermark,
            'source high watermark',
          );
          if (rebuildingCheckpoint < highWatermark) {
            throw new Error(
              `Search index ${options.logicalIndex} generation ${rebuildOptions.generation} cannot cut over at checkpoint ${rebuildingCheckpoint} behind source high watermark ${highWatermark}.`,
            );
          }
          const previous = String(row.active_generation);
          const prior = parseStringArray(row.previous_generations);
          const nextPrior = [...new Set([...prior, previous])];
          await transaction.unsafe(
            `UPDATE ${tables.indexes}
            SET active_generation = $3,
                rebuilding_generation = NULL,
                state = 'current',
                previous_generations = $4::jsonb,
                updated_at = now()
            WHERE logical_index = $1 AND index_revision = $2`,
            [
              ...identityParameters,
              rebuildOptions.generation,
              transaction.json(nextPrior),
            ],
          );
          return previous;
        });
        consecutiveRebuildFailures = 0;
        rebuildBackoffUntilMs = 0;
        await refresh();
        return {
          generation: rebuildOptions.generation,
          previousGeneration,
          sourceFrontier: opened.frontier,
          publishedCheckpoint: cachedState.checkpoint,
          documents: validation.count,
          validation,
        };
      } catch (error) {
        recordRebuildFailure();
        if (leaseClaimed) {
          let cleanedFully = false;
          if (!rebuildOptions.signal?.aborted) {
            try {
              await deleteGenerationDataInBatches(rebuildOptions.generation, {
                chunkDelayMs,
              });
              await sql.begin(async (transaction) => {
                await acquireSearchLock(transaction, lockIdentity);
                await transaction.unsafe(
                  `DELETE FROM ${tables.generations}
                  WHERE logical_index = $1 AND index_revision = $2 AND generation = $3`,
                  [...identityParameters, rebuildOptions.generation],
                );
                await transaction.unsafe(
                  `UPDATE ${tables.indexes}
                  SET rebuilding_generation = CASE
                        WHEN rebuilding_generation = $3 THEN NULL
                        ELSE rebuilding_generation
                      END,
                      updated_at = now()
                  WHERE logical_index = $1 AND index_revision = $2`,
                  [...identityParameters, rebuildOptions.generation],
                );
              });
              cleanedFully = true;
            } catch {
              cleanedFully = false;
            }
          }
          if (!cleanedFully) {
            // Release the rebuild lease and move the partial generation into
            // previous_generations so bounded background retirement cleans it up
            // without wedging rebuilding_generation for staleRebuildTimeoutMs.
            await sql.begin(async (transaction) => {
              await acquireSearchLock(transaction, lockIdentity);
              const rows = await transaction.unsafe(
                `SELECT previous_generations
                FROM ${tables.indexes}
                WHERE logical_index = $1 AND index_revision = $2
                FOR UPDATE`,
                identityParameters,
              );
              const row = rows[0];
              const nextPrior = row
                ? [...new Set([...parseStringArray(row.previous_generations), rebuildOptions.generation])]
                : [rebuildOptions.generation];
              await transaction.unsafe(
                `UPDATE ${tables.indexes}
                SET rebuilding_generation = CASE
                      WHEN rebuilding_generation = $3 THEN NULL
                      ELSE rebuilding_generation
                    END,
                    previous_generations = $4::jsonb,
                    updated_at = now()
                WHERE logical_index = $1 AND index_revision = $2`,
                [
                  ...identityParameters,
                  rebuildOptions.generation,
                  transaction.json(nextPrior),
                ],
              );
            }).catch(() => undefined);
          }
          await refresh().catch(() => undefined);
        }
        throw error;
      } finally {
        activeRebuildGeneration = undefined;
      }
    },
    async retire(generation) {
      assertWritable();
      assertStableIdentifier(generation, 'generation');
      await sql.begin(async (transaction) => {
        await acquireSearchLock(transaction, lockIdentity);
        const rows = await transaction.unsafe(
          `SELECT active_generation, rebuilding_generation
          FROM ${tables.indexes}
          WHERE logical_index = $1 AND index_revision = $2
          FOR UPDATE`,
          identityParameters,
        );
        const row = requiredRow(rows, 'search index state');
        if (String(row.active_generation) === generation) {
          throw new Error(
            `Search index ${options.logicalIndex} cannot retire its active generation.`,
          );
        }
        if (String(row.rebuilding_generation) === generation) {
          throw new Error(
            `Search index ${options.logicalIndex} cannot retire its rebuilding generation.`,
          );
        }
      });
      await deleteGenerationDataInBatches(generation, {
        chunkDelayMs: defaultRebuildChunkDelayMs,
      });
      await sql.begin(async (transaction) => {
        await acquireSearchLock(transaction, lockIdentity);
        const rows = await transaction.unsafe(
          `SELECT active_generation, rebuilding_generation, previous_generations
          FROM ${tables.indexes}
          WHERE logical_index = $1 AND index_revision = $2
          FOR UPDATE`,
          identityParameters,
        );
        const row = requiredRow(rows, 'search index state');
        if (String(row.active_generation) === generation) {
          throw new Error(
            `Search index ${options.logicalIndex} cannot retire its active generation.`,
          );
        }
        if (String(row.rebuilding_generation) === generation) {
          throw new Error(
            `Search index ${options.logicalIndex} cannot retire its rebuilding generation.`,
          );
        }
        await transaction.unsafe(
          `DELETE FROM ${tables.generations}
          WHERE logical_index = $1 AND index_revision = $2 AND generation = $3`,
          [...identityParameters, generation],
        );
        const previous = parseStringArray(row.previous_generations).filter(
          (candidate) => candidate !== generation,
        );
        await transaction.unsafe(
          `UPDATE ${tables.indexes}
          SET previous_generations = $3::jsonb, updated_at = now()
          WHERE logical_index = $1 AND index_revision = $2`,
          [...identityParameters, transaction.json(previous)],
        );
      });
      await refresh();
    },
    async search(request, admission) {
      const normalizedFacets = validateSearchRequest(request, options.fields);
      validateAdmission(admission, options.fields);
      const hasCustomFacets = hasCustomSearchFacetSpecs(
        normalizedFacets,
        request.facetMode,
      );
      const queryIdentity = {
        text: request.text ?? '',
        ...(request.textMatch && request.textMatch !== 'websearch'
          ? { textMatch: request.textMatch }
          : {}),
        where: request.where ?? {},
        facets: normalizedFacets.map(({ field }) => field),
        ...(hasCustomFacets ? { facetSpecs: normalizedFacets } : {}),
        orderBy: request.orderBy ?? [],
        limit: request.limit ?? 20,
      };
      const queryDigest = applicationSearchDigest(queryIdentity);
      const legacyQueryDigest = applicationSearchLegacyOffsetDigestV07(queryIdentity);
      return sql.begin(async (transaction) => {
        await transaction.unsafe(
          'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
        );
        const timestampRows = await transaction.unsafe(
          `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS as_of`,
        ) as readonly Record<string, unknown>[];
        const rawAsOf = timestampRows[0]?.as_of;
        const parsedAsOf = typeof rawAsOf === 'string'
          ? new Date(rawAsOf)
          : rawAsOf instanceof Date
            ? rawAsOf
            : undefined;
        const asOf = parsedAsOf && !Number.isNaN(parsedAsOf.getTime())
          ? parsedAsOf.toISOString()
          : new Date(now()).toISOString();
        let detailed: Awaited<ReturnType<typeof readDetailedState>>;
        try {
          detailed = await readDetailedState(
            transaction,
            tables,
            identityParameters,
          );
        } catch (error) {
          if (readOnly && isMissingSearchIndexStateError(error)) {
            throw notInitializedError(error);
          }
          throw error;
        }
        cachedState = detailed.state;
        cachedSourceHighWatermark = detailed.sourceHighWatermark;
        cachedLastAppliedAt = detailed.lastAppliedAt;
        const state = detailed.state;
        const cursor = request.cursor
          ? await cursorCodec.decode(request.cursor, {
              logicalIndex: options.logicalIndex,
              indexRevision: options.indexRevision,
              physicalGeneration: state.activeGeneration,
              checkpoint: state.checkpoint,
              principalId: admission.principalId,
              contextDigest: admission.contextDigest,
              authorizationVersion: admission.authorizationVersion,
              queryDigest,
              ...(legacyQueryDigest === queryDigest
                ? {}
                : { legacyQueryDigests: [legacyQueryDigest] }),
              continuationKind: 'offset',
            })
          : undefined;
        const loadVisibleRows = async (
          whereClause: ApplicationSearchAdmissionScope<TDocument>['where'],
        ) => {
          const parameters: unknown[] = [
            options.logicalIndex,
            options.indexRevision,
            state.activeGeneration,
          ];
          const predicates = [
            'logical_index = $1',
            'index_revision = $2',
            'generation = $3',
          ];
          if (request.text !== undefined) {
            if (request.textMatch === 'substring') {
              appendSubstringTextPredicate(predicates, parameters, request.text, options.fields);
            } else {
              parameters.push(request.text);
              predicates.push(
                `search_vector @@ websearch_to_tsquery('simple'::regconfig, $${parameters.length})`,
              );
            }
          }
          appendIndexedAdmission(
            predicates,
            parameters,
            admission,
            postgresApplicationSearchFilterJsonText,
          );
          appendIndexedWhere(
            predicates,
            parameters,
            whereClause,
            postgresApplicationSearchFilterJsonText,
          );
          parameters.push(maximumCandidateRows + 1);
          const limitParameter = parameters.length;
          const rows = await transaction.unsafe(
            `SELECT document_id,
                    document,
                    source_projection_revision,
                    0::float8 AS score
            FROM ${tables.documents}
            WHERE ${predicates.join(' AND ')}
            ORDER BY document_id ASC
            LIMIT $${limitParameter}`,
            parameters,
          ) as readonly unknown[] as readonly DurableDocumentRow[];
          if (rows.length > maximumCandidateRows) {
            throw new ApplicationPostgresSearchBoundError(
              options.logicalIndex,
              maximumCandidateRows,
            );
          }
          return rows
            .map((row) => {
              const document = parseDocument<TDocument>(row.document);
              return {
                id: String(row.document_id),
                document,
                sourceProjectionRevision: String(
                  row.source_projection_revision,
                ),
                score: scoreDocument(
                  document,
                  request.text,
                  options.fields,
                  request.textMatch,
                ),
              };
            })
            .filter(
              ({ document, score }) =>
                matchesAdmission(document, admission)
                && matchesWhere(document, whereClause)
                && (request.textMatch !== 'substring' || request.text === undefined || score > 0),
            );
        };
        const callerWhere = request.where ?? {};
        const visible = await loadVisibleRows(callerWhere);
        const order = Array.isArray(request.orderBy)
          ? request.orderBy
          : request.orderBy
            ? [request.orderBy]
            : [];
        visible.sort((left, right) =>
          compareSearchRows(left, right, order),
        );
        const offset = cursor?.continuation.kind === 'offset'
          ? cursor.continuation.offset
          : 0;
        const limit = boundedInteger(
          request.limit ?? 20,
          1,
          100,
          'limit',
        );
        const page = visible.slice(offset, offset + limit);
        const nextOffset = offset + page.length;
        const nextCursor =
          nextOffset < visible.length
            ? await cursorCodec.encode(
                {
                  logicalIndex: options.logicalIndex,
                  indexRevision: options.indexRevision,
                  physicalGeneration: state.activeGeneration,
                  checkpoint: state.checkpoint,
                  principalId: admission.principalId,
                  contextDigest: admission.contextDigest,
                  authorizationVersion: admission.authorizationVersion,
                  queryDigest,
                  continuation: { kind: 'offset', offset: nextOffset },
                },
              )
            : undefined;
        const visibleDocuments = visible.map(({ document }) => document);
        const facetEntries: [
          string,
          readonly { readonly value: unknown; readonly count: number }[],
        ][] = [];
        for (const spec of normalizedFacets) {
          const documents = spec.mode === 'self-excluding' && Object.hasOwn(callerWhere, spec.field)
            ? (
                await loadVisibleRows(
                  omitSearchWhereField(
                    callerWhere as Readonly<Record<string, unknown>>,
                    spec.field,
                  ) as ApplicationSearchAdmissionScope<TDocument>['where'],
                )
              ).map(({ document }) => document)
            : visibleDocuments;
          facetEntries.push([spec.field, computeSearchFacetBuckets(documents, spec)]);
        }
        const facets = Object.fromEntries(facetEntries) as ApplicationSearchResult<TDocument>['facets'];
        const sourceProjectionRevision =
          page.length === 0
            ? options.sourceProjectionRevision ?? ''
            : applicationSearchDigest(
                page.map(
                  ({
                    sourceProjectionRevision: revision,
                  }) => revision,
                ),
              );
        return {
          hits: page.map(({ document, score }) => ({
            document: structuredClone(document),
            ...(request.text !== undefined ? { score } : {}),
          })),
          totalHits: visible.length,
          asOf,
          facets,
          ...(nextCursor ? { cursor: nextCursor } : {}),
          logicalIndex: options.logicalIndex,
          indexRevision: options.indexRevision,
          physicalGeneration: state.activeGeneration,
          sourceProjectionRevision,
          lag: {
            changes: Math.max(
              0,
              cachedSourceHighWatermark - state.checkpoint,
            ),
            milliseconds:
              state.state === 'current'
                ? 0
                : cachedLastAppliedAt === undefined
                  ? 0
                  : Math.max(0, now() - cachedLastAppliedAt),
            state: state.state,
          },
        };
      });
    },
    async close() {
      if (ownsClient) {
        await sql.end({ timeout: 5 });
      }
    },
  };
  return runtime;
}

export class ApplicationPostgresSearchBoundError extends Error {
  readonly code = 'ARCHIMANCY_SEARCH_CANDIDATE_BOUND_EXCEEDED';

  constructor(
    readonly logicalIndex: string,
    readonly maximum: number,
  ) {
    super(
      `Search index ${logicalIndex} refuses to construct authorization-sensitive results from a candidate universe above its ${maximum}-row PostgreSQL bound.`,
    );
    this.name = 'ApplicationPostgresSearchBoundError';
  }
}

export class ApplicationSearchRebuildInProgressError extends Error {
  readonly code = 'ARCHIMANCY_SEARCH_REBUILD_IN_PROGRESS';

  constructor(
    readonly logicalIndex: string,
    readonly rebuildingGeneration: string,
  ) {
    super(
      `Search index ${logicalIndex} is already rebuilding generation ${rebuildingGeneration}.`,
    );
    this.name = 'ApplicationSearchRebuildInProgressError';
  }
}

export class ApplicationSearchRebuildBackoffError extends Error {
  readonly code = 'ARCHIMANCY_SEARCH_REBUILD_BACKOFF';

  constructor(
    readonly logicalIndex: string,
    readonly retryAfterMs: number,
    readonly nextRetryAt: number,
  ) {
    super(
      `Search index ${logicalIndex} rebuild is backing off for ${retryAfterMs}ms after prior failure.`,
    );
    this.name = 'ApplicationSearchRebuildBackoffError';
  }
}

async function sleepWithSignal(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    signal?.throwIfAborted();
    return;
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Search rebuild aborted.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function acquireSearchLock(
  transaction: ApplicationPostgresTransactionSql,
  identity: string,
): Promise<void> {
  await transaction.unsafe(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [identity],
  );
}

async function readState(
  sql: Pick<ApplicationPostgresSql, 'unsafe'> | ApplicationPostgresTransactionSql,
  tables: {
    readonly indexes: string;
    readonly generations: string;
  },
  identity: readonly [string, string],
): Promise<ApplicationSearchProjectionState> {
  return (await readDetailedState(sql, tables, identity)).state;
}

async function readDetailedState(
  sql: Pick<ApplicationPostgresSql, 'unsafe'> | ApplicationPostgresTransactionSql,
  tables: {
    readonly indexes: string;
    readonly generations: string;
  },
  identity: readonly [string, string],
): Promise<{
  readonly state: ApplicationSearchProjectionState;
  readonly sourceHighWatermark: number;
  readonly lastAppliedAt?: number;
}> {
  const rows = await sql.unsafe(
    `SELECT i.active_generation,
            i.rebuilding_generation,
            i.state,
            i.retention_floor,
            i.source_high_watermark,
            i.last_applied_recorded_at,
            i.previous_generations,
            g.checkpoint
    FROM ${tables.indexes} i
    JOIN ${tables.generations} g
      ON g.logical_index = i.logical_index
      AND g.index_revision = i.index_revision
      AND g.generation = i.active_generation
    WHERE i.logical_index = $1 AND i.index_revision = $2`,
    identity,
  );
  const row = requiredRow(rows, 'search index state') as unknown as DurableIndexRow;
  const activeGeneration = String(row.active_generation);
  const rebuildingGeneration =
    row.rebuilding_generation === null
    || row.rebuilding_generation === undefined
      ? undefined
      : String(row.rebuilding_generation);
  const state = String(row.state);
  if (
    state !== 'current'
    && state !== 'lagging'
    && state !== 'rebuildRequired'
  ) {
    throw new Error(`Search index returned unknown durable state ${state}.`);
  }
  const lastAppliedAt =
    row.last_applied_recorded_at === null
    || row.last_applied_recorded_at === undefined
      ? undefined
      : Date.parse(String(row.last_applied_recorded_at));
  const generationRows = await sql.unsafe(
    `SELECT generation
    FROM ${tables.generations}
    WHERE logical_index = $1
      AND index_revision = $2
      AND generation <> $3
      AND ($4::text IS NULL OR generation <> $4)
    ORDER BY created_at ASC`,
    [identity[0], identity[1], activeGeneration, rebuildingGeneration ?? null],
  );
  const previousGenerations = [
    ...new Set([
      ...parseStringArray(row.previous_generations),
      ...generationRows.map((entry) => String(entry.generation)),
    ]),
  ].filter(
    (candidate) =>
      candidate.length > 0
      && candidate !== activeGeneration
      && candidate !== rebuildingGeneration,
  );
  return {
    state: {
      logicalIndex: identity[0],
      indexRevision: identity[1],
      activeGeneration,
      checkpoint: databaseInteger(row.checkpoint, 'checkpoint'),
      state,
      retentionFloor: databaseInteger(
        row.retention_floor,
        'retention floor',
      ),
      ...(rebuildingGeneration ? { rebuildingGeneration } : {}),
      previousGenerations,
    },
    sourceHighWatermark: databaseInteger(
      row.source_high_watermark,
      'source high watermark',
    ),
    ...(lastAppliedAt !== undefined && Number.isFinite(lastAppliedAt)
      ? { lastAppliedAt }
      : {}),
  };
}

async function replaceDocuments<TDocument extends object>(
  transaction: ApplicationPostgresTransactionSql,
  table: string,
  logicalIndex: string,
  indexRevision: string,
  generation: string,
  hydrated: readonly ApplicationSearchHydratedDocument<TDocument>[],
  fields: SearchFieldMap<TDocument>,
): Promise<void> {
  if (hydrated.length === 0) return;
  // Deduplicate per document_id (last entry wins) before issuing one batched
  // DELETE and one batched INSERT ... ON CONFLICT statement per page.
  const latest = new Map<string, ApplicationSearchHydratedDocument<TDocument>>();
  for (const candidate of hydrated) {
    if (!candidate.id) {
      throw new Error('Search hydration returned an empty document identity.');
    }
    latest.set(candidate.id, candidate);
  }
  const deleteIds: string[] = [];
  const upsertRows: Array<{
    readonly document_id: string;
    readonly document: TDocument;
    readonly source_projection_revision: string;
    readonly search_text: string;
  }> = [];
  for (const candidate of latest.values()) {
    if (candidate.document === null) {
      deleteIds.push(candidate.id);
      continue;
    }
    upsertRows.push({
      document_id: candidate.id,
      document: candidate.document,
      source_projection_revision: candidate.sourceProjectionRevision,
      search_text: searchDocumentText(candidate.document, fields),
    });
  }
  if (deleteIds.length > 0) {
    await transaction.unsafe(
      `DELETE FROM ${table}
      WHERE logical_index = $1
        AND index_revision = $2
        AND generation = $3
        AND document_id = ANY($4::text[])`,
      [logicalIndex, indexRevision, generation, deleteIds],
    );
  }
  if (upsertRows.length > 0) {
    await transaction.unsafe(
      `INSERT INTO ${table} (
        logical_index,
        index_revision,
        generation,
        document_id,
        document,
        source_projection_revision,
        search_text
      )
      SELECT
        $1,
        $2,
        $3,
        entry.document_id,
        entry.document,
        entry.source_projection_revision,
        entry.search_text
      FROM jsonb_to_recordset($4::text::jsonb) AS entry(
        document_id text,
        document jsonb,
        source_projection_revision text,
        search_text text
      )
      ON CONFLICT (
        logical_index,
        index_revision,
        generation,
        document_id
      ) DO UPDATE SET
        document = EXCLUDED.document,
        source_projection_revision = EXCLUDED.source_projection_revision,
        search_text = EXCLUDED.search_text,
        updated_at = now()
      WHERE ${table}.document IS DISTINCT FROM EXCLUDED.document
        OR ${table}.search_text IS DISTINCT FROM EXCLUDED.search_text
        OR ${table}.source_projection_revision IS DISTINCT FROM EXCLUDED.source_projection_revision`,
      [logicalIndex, indexRevision, generation, JSON.stringify(upsertRows)],
    );
  }
}

function searchDocumentText<TDocument extends object>(
  document: TDocument,
  fields: SearchFieldMap<TDocument>,
): string {
  return (Object.entries(fields) as readonly [
    string,
    { readonly kind: string; readonly boost?: number },
  ][])
    .filter(([, field]) => field.kind === 'text')
    .flatMap(([name]) => {
      const value = Reflect.get(document, name);
      if (Array.isArray(value)) {
        return value.filter(
          (candidate): candidate is string =>
            typeof candidate === 'string',
        );
      }
      return typeof value === 'string' ? [value] : [];
    })
    .join('\n');
}

async function readValidation(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  table: string,
  logicalIndex: string,
  indexRevision: string,
  generation: string,
): Promise<ApplicationSearchRebuildValidation> {
  const parameters = [logicalIndex, indexRevision, generation] as const;
  const aggregateRows = await sql.unsafe(
    `SELECT count(*)::int AS count,
            md5(
              count(*)::text || ':' ||
              coalesce(
                bit_xor(('x' || substr(md5(document_id || ':' || document::text || ':' || source_projection_revision), 1, 16))::bit(64)::bigint),
                0
              )::text || ':' ||
              coalesce(
                bit_xor(('x' || substr(md5(document_id || ':' || document::text || ':' || source_projection_revision), 17, 16))::bit(64)::bigint),
                0
              )::text
            ) AS checksum,
            bool_and(jsonb_typeof(document) = 'object') AS schema_compatible
    FROM ${table}
    WHERE logical_index = $1
      AND index_revision = $2
      AND generation = $3`,
    parameters,
  );
  const aggregate = requiredRow(aggregateRows, 'search rebuild validation');
  const sampleRows = await sql.unsafe(
    `SELECT document_id
    FROM ${table}
    WHERE logical_index = $1
      AND index_revision = $2
      AND generation = $3
    ORDER BY document_id
    LIMIT 10`,
    parameters,
  );
  return {
    count: databaseInteger(aggregate.count, 'validation count'),
    checksum: String(aggregate.checksum),
    sampleIdentities: sampleRows.map((row) =>
      String(Reflect.get(row, 'document_id')),
    ),
    authorizationCompatible: true,
    schemaCompatible:
      aggregate.schema_compatible === null
      || aggregate.schema_compatible === undefined
        ? true
        : Boolean(aggregate.schema_compatible),
  };
}

function appendSubstringTextPredicate<TDocument extends object>(
  predicates: string[],
  parameters: unknown[],
  text: string,
  fields: SearchFieldMap<TDocument>,
): void {
  const needle = text.trim();
  const textFields = Object.entries(fields)
    .filter(([, field]) => (field as { readonly kind: string }).kind === 'text')
    .map(([name]) => name);
  if (textFields.length === 0) {
    predicates.push('FALSE');
    return;
  }
  parameters.push(needle);
  const needleParameter = parameters.length;
  const branches = textFields.map((field) => {
    parameters.push(field);
    const fieldParameter = parameters.length;
    return `position(lower($${needleParameter}::text) in lower(COALESCE(document->>$${fieldParameter}::text, ''))) > 0`;
  });
  predicates.push(`(${branches.join(' OR ')})`);
}

function appendIndexedAdmission<TDocument extends object>(
  predicates: string[],
  parameters: unknown[],
  admission: ApplicationSearchAdmissionScope<TDocument>,
  encodeJson: (value: unknown) => string,
): void {
  const admissionPredicates: string[] = [];
  appendIndexedWhere(admissionPredicates, parameters, admission.where, encodeJson);
  if (admission.sharedWhen === undefined) {
    predicates.push(...admissionPredicates);
    return;
  }
  if (admissionPredicates.length === 0) {
    return;
  }
  parameters.push(admission.sharedWhen.field);
  const fieldParameter = parameters.length;
  let sharedClause: string;
  if (admission.sharedWhen.equals === null) {
    sharedClause = `((document -> $${fieldParameter}::text) IS NULL OR (document -> $${fieldParameter}::text) = 'null'::jsonb)`;
  } else {
    parameters.push(encodeJson(normalizeJsonValue(admission.sharedWhen.equals)));
    const valueParameter = parameters.length;
    sharedClause = `document @> jsonb_build_object(
      $${fieldParameter}::text,
      $${valueParameter}::text::jsonb
    )`;
  }
  const scopedClause = admissionPredicates.length === 1
    ? admissionPredicates[0] as string
    : `(${admissionPredicates.join(' AND ')})`;
  predicates.push(`(${scopedClause} OR ${sharedClause})`);
}

function appendIndexedWhere<TDocument extends object>(
  predicates: string[],
  parameters: unknown[],
  where: {
    readonly [TKey in keyof TDocument]?:
      ApplicationSearchComparison<TDocument[TKey]>;
  },
  encodeJson: (value: unknown) => string,
): void {
  for (const [field, comparison] of Object.entries(where)) {
    const equality = indexedEqualityValues(
      comparison as ApplicationSearchComparison<unknown>,
    );
    if (equality === undefined) continue;
    if (equality.length === 0) {
      predicates.push('FALSE');
      continue;
    }
    const alternatives = equality.map((value) => {
      parameters.push(field);
      const fieldParameter = parameters.length;
      if (value === null) {
        return `((document -> $${fieldParameter}::text) IS NULL OR (document -> $${fieldParameter}::text) = 'null'::jsonb)`;
      }
      parameters.push(encodeJson(normalizeJsonValue(value)));
      const valueParameter = parameters.length;
      return `document @> jsonb_build_object(
        $${fieldParameter}::text,
        $${valueParameter}::text::jsonb
      )`;
    });
    predicates.push(
      alternatives.length === 1
        ? alternatives[0] as string
        : `(${alternatives.join(' OR ')})`,
    );
  }
}

/** @internal Exported for provider-boundary regression coverage. */
export function postgresApplicationSearchFilterJsonText(
  value: unknown,
): string {
  const encoded = JSON.stringify(normalizeJsonValue(value));
  if (encoded === undefined) {
    throw new Error(
      'Search equality filters must contain JSON-serializable values.',
    );
  }
  return encoded;
}

function indexedEqualityValues(
  comparison: ApplicationSearchComparison<unknown>,
): readonly unknown[] | undefined {
  if (
    comparison === null
    || typeof comparison !== 'object'
    || Array.isArray(comparison)
    || comparison instanceof Date
  ) {
    return [comparison];
  }
  const operations = comparison as {
    readonly eq?: unknown;
    readonly in?: readonly unknown[];
  };
  if ('eq' in operations) return [operations.eq];
  if ('in' in operations) return operations.in ?? [];
  return undefined;
}

function normalizeJsonValue(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

function validateSearchRequest<TDocument extends object>(
  request: ApplicationSearchRequest<TDocument>,
  fields: SearchFieldMap<TDocument>,
) {
  return validateApplicationSearchRequest(request, fields, {
    includeRequestSourceLabel: false,
  });
}

function scoreDocument<TDocument extends object>(
  document: TDocument,
  text: string | undefined,
  fields: SearchFieldMap<TDocument>,
  textMatch: ApplicationSearchTextMatchMode = 'websearch',
): number {
  if (text === undefined) return 0;
  const normalizedNeedle = text.trim().toLocaleLowerCase();
  if (!normalizedNeedle) return 0;
  const terms = normalizedNeedle.split(/\s+/u).filter(Boolean);
  return (Object.entries(fields) as readonly [
    string,
    { readonly kind: string; readonly boost?: number },
  ][])
    .filter(([, field]) => field.kind === 'text')
    .reduce((score, [name, field]) => {
      const value = Reflect.get(document, name);
      const values = Array.isArray(value)
        ? value.filter(
            (candidate): candidate is string =>
              typeof candidate === 'string',
          )
        : typeof value === 'string'
          ? [value]
          : [];
      const matches = values.reduce(
        (count, candidate) => {
          const normalized = candidate.toLocaleLowerCase();
          if (textMatch === 'substring') {
            return count + (normalized.includes(normalizedNeedle) ? 1 : 0);
          }
          return count
            + terms.filter((term) => normalized.includes(term)).length;
        },
        0,
      );
      return score + matches * (field.boost ?? 1);
    }, 0);
}

function matchesAdmission<TDocument extends object>(
  document: TDocument,
  admission: ApplicationSearchAdmissionScope<TDocument>,
): boolean {
  if (matchesWhere(document, admission.where)) return true;
  if (!admission.sharedWhen) return false;
  return matchesComparison(
    Reflect.get(document, admission.sharedWhen.field),
    admission.sharedWhen.equals as ApplicationSearchComparison<unknown>,
  );
}

function matchesWhere<TDocument extends object>(
  document: TDocument,
  where: ApplicationSearchAdmissionScope<TDocument>['where'],
): boolean {
  return Object.entries(where).every(([field, comparison]) =>
    matchesComparison(
      Reflect.get(document, field),
      comparison as ApplicationSearchComparison<unknown>,
    ),
  );
}

function matchesComparison(
  actual: unknown,
  comparison: ApplicationSearchComparison<unknown>,
): boolean {
  const normalizedActual = actual === undefined ? null : normalizeJsonValue(actual);
  if (
    comparison === null
    || typeof comparison !== 'object'
    || Array.isArray(comparison)
    || comparison instanceof Date
  ) {
    return Object.is(normalizedActual, normalizeJsonValue(comparison));
  }
  const operations = comparison as {
    readonly eq?: unknown;
    readonly ne?: unknown;
    readonly in?: readonly unknown[];
    readonly lt?: unknown;
    readonly lte?: unknown;
    readonly gt?: unknown;
    readonly gte?: unknown;
  };
  if (
    'eq' in operations
    && !Object.is(
      normalizedActual,
      normalizeJsonValue(operations.eq),
    )
  ) return false;
  if (
    'ne' in operations
    && Object.is(
      normalizedActual,
      normalizeJsonValue(operations.ne),
    )
  ) return false;
  if (
    'in' in operations
    && operations.in
    && !operations.in.some((candidate) =>
      Object.is(
        normalizedActual,
        normalizeJsonValue(candidate),
      ),
    )
  ) return false;
  if ('lt' in operations && (normalizedActual === null || compareValues(normalizedActual, operations.lt) >= 0)) {
    return false;
  }
  if ('lte' in operations && (normalizedActual === null || compareValues(normalizedActual, operations.lte) > 0)) {
    return false;
  }
  if ('gt' in operations && (normalizedActual === null || compareValues(normalizedActual, operations.gt) <= 0)) {
    return false;
  }
  if ('gte' in operations && (normalizedActual === null || compareValues(normalizedActual, operations.gte) < 0)) {
    return false;
  }
  return true;
}

function compareSearchRows<TDocument extends object>(
  left: {
    readonly id: string;
    readonly document: TDocument;
    readonly score: number;
  },
  right: {
    readonly id: string;
    readonly document: TDocument;
    readonly score: number;
  },
  order: readonly {
    readonly field: string;
    readonly direction: 'asc' | 'desc';
  }[],
): number {
  if (order.length === 0 && left.score !== right.score) {
    return right.score - left.score;
  }
  for (const sort of order) {
    const comparison = compareValues(
      Reflect.get(left.document, sort.field),
      Reflect.get(right.document, sort.field),
    );
    if (comparison !== 0) {
      return sort.direction === 'asc' ? comparison : -comparison;
    }
  }
  return left.id.localeCompare(right.id);
}

function compareValues(left: unknown, right: unknown): number {
  const normalizedLeft = normalizeJsonValue(left);
  const normalizedRight = normalizeJsonValue(right);
  if (normalizedLeft === normalizedRight) return 0;
  if (normalizedLeft === null || normalizedLeft === undefined) return -1;
  if (normalizedRight === null || normalizedRight === undefined) return 1;
  return normalizedLeft < normalizedRight ? -1 : 1;
}

function parseDocument<TDocument extends object>(value: unknown): TDocument {
  const document =
    typeof value === 'string'
      ? JSON.parse(value) as unknown
      : value;
  if (
    !document
    || typeof document !== 'object'
    || Array.isArray(document)
  ) {
    throw new Error('PostgreSQL search document is not a JSON object.');
  }
  return document as TDocument;
}

function parseStringArray(value: unknown): string[] {
  const parsed =
    typeof value === 'string'
      ? JSON.parse(value) as unknown
      : value;
  if (
    !Array.isArray(parsed)
    || parsed.some((candidate) => typeof candidate !== 'string')
  ) {
    throw new Error(
      'PostgreSQL search previous generation state is malformed.',
    );
  }
  return [...parsed] as string[];
}

function requiredRow(
  rows: readonly Record<string, unknown>[],
  description: string,
): Record<string, unknown> {
  const row = rows[0];
  if (!row) throw new Error(`PostgreSQL ${description} is missing.`);
  return row;
}

function databaseInteger(value: unknown, name: string): number {
  const parsed =
    typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`PostgreSQL search ${name} is invalid.`);
  }
  return parsed;
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (
    !Number.isSafeInteger(value)
    || value < minimum
    || value > maximum
  ) {
    throw new Error(
      `Search ${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return value;
}

function assertStableIdentifier(value: string, name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) {
    throw new Error(
      `Search ${name} must be a stable non-empty identifier.`,
    );
  }
}

function postgresIdentifier(value: string, name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/u.test(value)) {
    throw new Error(
      `PostgreSQL search ${name} must be a lowercase SQL identifier.`,
    );
  }
  return value;
}

function qualified(schema: string, table: string): string {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export interface DeclaredPostgresSearchIndex {
  readonly logicalIndex: string;
  /** Optional revision digest; when omitted, all revisions of `logicalIndex` are retained. */
  readonly indexRevision?: string;
}

export interface PruneRetiredPostgresSearchIndexesOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly schema?: string;
  /** Search indexes currently declared by the compiled application for this schema. */
  readonly declaredIndexes: readonly DeclaredPostgresSearchIndex[];
  /** Minimum inactivity age in seconds before an undeclared index is pruned (default 3600). */
  readonly graceSeconds?: number;
  /** Rows deleted per transaction batch from search documents and applied changes (default 2000, max 5000). */
  readonly batchSize?: number;
  /** Maximum delete batches executed in one maintenance turn (default 20, max 100). */
  readonly maxBatches?: number;
  readonly now?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: () => void | Promise<void>;
}

export interface PruneRetiredPostgresSearchIndexesResult {
  readonly retiredIndexes: readonly { readonly logicalIndex: string; readonly indexRevision: string }[];
  readonly deletedDocuments: number;
  readonly deletedAppliedChanges: number;
  readonly deletedGenerations: number;
  readonly deletedIndexRows: number;
  readonly exhausted: boolean;
}

function isPostgresPermissionDenied(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (Reflect.get(error, 'code') === '42501') return true;
  const cause = Reflect.get(error, 'cause');
  return typeof cause === 'object' && cause !== null && Reflect.get(cause, 'code') === '42501';
}

/**
 * Bounded, grace-windowed cleanup for undeclared or superseded PostgreSQL search
 * indexes in `schema`. Protects every declared `(logicalIndex, indexRevision)`
 * and any row updated within `graceSeconds`, drains `archimancy_search_applied_changes`
 * and `archimancy_search_documents` in small batches, and removes generation/index
 * metadata only once zero rows remain and the grace window still holds.
 */
export async function pruneRetiredPostgresSearchIndexes(
  options: PruneRetiredPostgresSearchIndexesOptions,
): Promise<PruneRetiredPostgresSearchIndexesResult> {
  const schema = postgresIdentifier(options.schema ?? 'public', 'schema');
  const graceSeconds = boundedInteger(options.graceSeconds ?? 3_600, 1, 365 * 24 * 3_600, 'graceSeconds');
  const batchSize = boundedInteger(options.batchSize ?? DEFAULT_DELETE_BATCH_SIZE, 1, 5_000, 'batchSize');
  const maxBatches = boundedInteger(options.maxBatches ?? 20, 1, 100, 'maxBatches');
  const nowIso = options.now ?? new Date().toISOString();
  const ownsClient = options.sql === undefined;
  const sql = options.sql
    ?? (options.databaseUrl ? await createApplicationPostgresSql(options.databaseUrl) : undefined);
  if (!sql) {
    throw new Error('PostgreSQL search index pruning requires either sql or databaseUrl.');
  }
  const tables = {
    indexes: qualified(schema, SEARCH_INDEXES),
    generations: qualified(schema, SEARCH_GENERATIONS),
    documents: qualified(schema, SEARCH_DOCUMENTS),
    applied: qualified(schema, SEARCH_APPLIED_CHANGES),
  };
  const declaredLogicalAllRevisions = new Set<string>();
  const declaredExactPairs = new Set<string>();
  for (const entry of options.declaredIndexes) {
    assertStableIdentifier(entry.logicalIndex, 'logicalIndex');
    if (entry.indexRevision === undefined) {
      declaredLogicalAllRevisions.add(entry.logicalIndex);
    } else {
      assertStableIdentifier(entry.indexRevision, 'indexRevision');
      declaredExactPairs.add(`${entry.logicalIndex}\0${entry.indexRevision}`);
    }
  }
  const isDeclared = (logicalIndex: string, indexRevision: string): boolean =>
    declaredLogicalAllRevisions.has(logicalIndex)
    || declaredExactPairs.has(`${logicalIndex}\0${indexRevision}`);

  const retiredIndexes: Array<{ readonly logicalIndex: string; readonly indexRevision: string }> = [];
  let deletedDocuments = 0;
  let deletedAppliedChanges = 0;
  let deletedGenerations = 0;
  let deletedIndexRows = 0;
  let batchesUsed = 0;
  let exhausted = true;

  try {
    if (!await postgresFrameworkTablesPresent(sql, applicationPostgresSearchTables.map(table => qualified(schema, table)))) {
      return { retiredIndexes, deletedDocuments, deletedAppliedChanges, deletedGenerations, deletedIndexRows, exhausted: true };
    }
    const candidates = await sql.unsafe(
      `SELECT logical_index, index_revision
       FROM ${tables.indexes}
       WHERE updated_at < $1::timestamptz - make_interval(secs => $2)
       ORDER BY updated_at ASC, logical_index ASC, index_revision ASC`,
      [nowIso, graceSeconds],
    );
    for (const row of candidates) {
      if (options.signal?.aborted) {
        exhausted = false;
        break;
      }
      const logicalIndex = String(row.logical_index ?? '');
      const indexRevision = String(row.index_revision ?? '');
      if (!logicalIndex || !indexRevision || isDeclared(logicalIndex, indexRevision)) continue;
      if (batchesUsed >= maxBatches) {
        exhausted = false;
        break;
      }
      let indexHasRemainingRows = false;
      while (batchesUsed < maxBatches) {
        if (options.signal?.aborted) {
          indexHasRemainingRows = true;
          exhausted = false;
          break;
        }
        const deleted = await sql.begin(async (transaction) => {
          const removed = await transaction.unsafe(
            `WITH doomed AS (
              SELECT generation, commit_position
              FROM ${tables.applied}
              WHERE logical_index = $1 AND index_revision = $2
              ORDER BY generation ASC, commit_position ASC
              LIMIT $3
            )
            DELETE FROM ${tables.applied} AS target
            USING doomed
            WHERE target.logical_index = $1
              AND target.index_revision = $2
              AND target.generation = doomed.generation
              AND target.commit_position = doomed.commit_position
            RETURNING target.commit_position`,
            [logicalIndex, indexRevision, batchSize],
          );
          return removed.length;
        });
        deletedAppliedChanges += deleted;
        if (deleted > 0) {
          batchesUsed += 1;
          await options.onProgress?.();
        }
        if (deleted < batchSize) break;
        if (batchesUsed >= maxBatches) {
          indexHasRemainingRows = true;
          exhausted = false;
          break;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (indexHasRemainingRows) continue;

      while (batchesUsed < maxBatches) {
        if (options.signal?.aborted) {
          indexHasRemainingRows = true;
          exhausted = false;
          break;
        }
        const deleted = await sql.begin(async (transaction) => {
          const removed = await transaction.unsafe(
            `WITH doomed AS (
              SELECT generation, document_id
              FROM ${tables.documents}
              WHERE logical_index = $1 AND index_revision = $2
              ORDER BY generation ASC, document_id ASC
              LIMIT $3
            )
            DELETE FROM ${tables.documents} AS target
            USING doomed
            WHERE target.logical_index = $1
              AND target.index_revision = $2
              AND target.generation = doomed.generation
              AND target.document_id = doomed.document_id
            RETURNING target.document_id`,
            [logicalIndex, indexRevision, batchSize],
          );
          return removed.length;
        });
        deletedDocuments += deleted;
        if (deleted > 0) {
          batchesUsed += 1;
          await options.onProgress?.();
        }
        if (deleted < batchSize) break;
        if (batchesUsed >= maxBatches) {
          indexHasRemainingRows = true;
          exhausted = false;
          break;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (indexHasRemainingRows) continue;

      const lockIdentity = `archimancy.search/${logicalIndex}/${indexRevision}`;
      const metadataRemoved = await sql.begin(async (transaction) => {
        await acquireSearchLock(transaction, lockIdentity);
        const stillStale = await transaction.unsafe(
          `SELECT 1 FROM ${tables.indexes}
           WHERE logical_index = $1 AND index_revision = $2
             AND updated_at < $3::timestamptz - make_interval(secs => $4)
           FOR UPDATE`,
          [logicalIndex, indexRevision, nowIso, graceSeconds],
        );
        if (stillStale.length === 0) return { generations: 0, indexes: 0 };
        const remainingApplied = await transaction.unsafe(
          `SELECT 1 FROM ${tables.applied} WHERE logical_index = $1 AND index_revision = $2 LIMIT 1`,
          [logicalIndex, indexRevision],
        );
        const remainingDocs = await transaction.unsafe(
          `SELECT 1 FROM ${tables.documents} WHERE logical_index = $1 AND index_revision = $2 LIMIT 1`,
          [logicalIndex, indexRevision],
        );
        if (remainingApplied.length > 0 || remainingDocs.length > 0) {
          return { generations: 0, indexes: 0, remaining: true as const };
        }
        const removedGenerations = await transaction.unsafe(
          `DELETE FROM ${tables.generations} WHERE logical_index = $1 AND index_revision = $2 RETURNING generation`,
          [logicalIndex, indexRevision],
        );
        const removedIndexes = await transaction.unsafe(
          `DELETE FROM ${tables.indexes} WHERE logical_index = $1 AND index_revision = $2 RETURNING logical_index`,
          [logicalIndex, indexRevision],
        );
        return { generations: removedGenerations.length, indexes: removedIndexes.length };
      });
      if ('remaining' in metadataRemoved && metadataRemoved.remaining) {
        exhausted = false;
        continue;
      }
      deletedGenerations += metadataRemoved.generations;
      deletedIndexRows += metadataRemoved.indexes;
      if (metadataRemoved.indexes > 0) {
        retiredIndexes.push({ logicalIndex, indexRevision });
        await options.onProgress?.();
      }
    }
    return {
      retiredIndexes,
      deletedDocuments,
      deletedAppliedChanges,
      deletedGenerations,
      deletedIndexRows,
      exhausted,
    };
  } catch (error) {
    if (isPostgresPermissionDenied(error)) {
      return {
        retiredIndexes,
        deletedDocuments,
        deletedAppliedChanges,
        deletedGenerations,
        deletedIndexRows,
        exhausted: true,
      };
    }
    throw error;
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}
