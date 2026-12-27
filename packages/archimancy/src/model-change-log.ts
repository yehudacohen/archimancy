/**
 * The model change log: `archimancy_model_changes`, read by live queries, search
 * projections and other change consumers through `commit_position`.
 *
 * Writers never serialize on the log. A writer appends its change rows with no
 * position, in its own transaction, and takes no lock beyond the row locks of
 * the entities it changes. A row becomes readable once it is committed and a
 * positioner has given it a commit position.
 *
 * The positioner (`archimancy_position_model_changes()`) assigns positions only to
 * rows it can see, so only to committed rows. It takes the frontier row lock for
 * one short statement batch, numbers the oldest unpositioned rows after the
 * frontier in insertion order, and advances the frontier in the same
 * transaction. Positions are therefore gapless and every positioning commits in
 * order: a reader that sees position P (or a frontier of P) also sees every
 * position below P. The frontier row is the positioner's durable high-water
 * mark; it survives compaction deleting every row.
 *
 * Cursor contract (`commit_position`, a positive bigint):
 * - Read `commit_position > cursor AND commit_position <= frontier`, after
 *   calling the positioner; nothing at or below the frontier can appear later.
 * - Changes from one transaction may be positioned across two batches, but a
 *   later write to the same entity, which waited for the earlier one's row
 *   lock, always gets a higher position.
 * - Delivery is at least once: a snapshot can already reflect a committed
 *   change that is positioned after its cursor.
 * - `min(commit_position)` is the retention floor; a cursor below `floor - 1`
 *   has lost history and must rebuild.
 * Positions held before this log stopped serializing writers stay valid: they
 * are the same numbers, and new positions continue above the frontier.
 */
import type { PendingModelChangeEntry } from './native-model-recording-clock.js';

/** The positioner function every change reader and the command processor call. */
export const applicationModelChangePositionFunction = 'archimancy_position_model_changes';

/** Unpositioned rows numbered per positioner call; a larger backlog continues on the next call. */
export const applicationModelChangePositionBatch = 10_000;

/** Executes one parameterized statement and returns its rows. */
export type ApplicationModelChangeLogExecute = (
  text: string,
  parameters: readonly unknown[],
) => Promise<readonly Readonly<Record<string, unknown>>[]>;

/**
 * Appends change rows without a position. It takes no lock beyond the inserted
 * rows, so concurrent writers never wait on each other here.
 */
export async function appendApplicationModelChanges(
  execute: ApplicationModelChangeLogExecute,
  entries: readonly PendingModelChangeEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await execute(
    `INSERT INTO archimancy_model_changes
      (model, operation, identity, revision, context_digest, changed_fields, recorded_at, shared_copy)
    SELECT batch.model, batch.operation, batch.identity, batch.revision, batch.context_digest,
      batch.changed_fields, COALESCE(batch.recorded_at, now()), batch.shared_copy
    FROM ROWS FROM (jsonb_to_recordset($1::text::jsonb) AS (
      model text, operation text, identity jsonb, revision text, context_digest text,
      changed_fields jsonb, recorded_at timestamptz, shared_copy boolean
    )) WITH ORDINALITY AS batch(model, operation, identity, revision, context_digest, changed_fields, recorded_at, shared_copy, ordinal)
    ORDER BY batch.ordinal`,
    [JSON.stringify(entries.map((entry) => ({
      model: entry.model,
      operation: entry.operation,
      identity: entry.identityJson === null ? null : parsedJson(entry.identityJson),
      revision: entry.revision,
      context_digest: entry.contextDigest,
      changed_fields: entry.changedFieldsJson === null ? null : parsedJson(entry.changedFieldsJson),
      recorded_at: entry.recordedAt,
      shared_copy: entry.sharedCopy,
    })))],
  );
}

function parsedJson(text: string): unknown {
  return JSON.parse(text);
}

function parseFrontier(rows: readonly Readonly<Record<string, unknown>>[]): number {
  const raw = rows[0]?.frontier;
  const frontier = Number(raw ?? Number.NaN);
  if (!Number.isSafeInteger(frontier) || frontier < 0) {
    throw new Error(
      `archimancy-model-change-frontier-invalid: PostgreSQL returned an invalid model change frontier (rows=${rows.length}, rawType=${typeof raw}, isNull=${raw === null}).`,
    );
  }
  return frontier;
}

function processReadOnlyEnabled(): boolean {
  // @environment runtime ARCHIMANCY_POSTGRES_READ_ONLY: written into read-only endpoint workloads by the deploy target.
  const declared = typeof process !== 'undefined' ? process.env?.ARCHIMANCY_POSTGRES_READ_ONLY : undefined;
  return declared === 'true';
}

function isReadOnlySqlTransactionError(error: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = error;
  while (current !== null && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = Reflect.get(current, 'code');
    if (code === '25006') return true;
    const message = Reflect.get(current, 'message');
    if (typeof message === 'string' && /cannot execute .* in a read-only transaction|read-only transaction/iu.test(message)) {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}

/**
 * Positions committed changes and returns the frontier: every change at or
 * below it is committed and visible to a statement that starts afterwards.
 * Call it outside a REPEATABLE READ transaction; inside one it only reports the
 * snapshot's frontier.
 *
 * When `readOnly` is true (or `ARCHIMANCY_POSTGRES_READ_ONLY === 'true'`), or if
 * PostgreSQL refuses positioning with SQLSTATE `25006` (`read_only_sql_transaction`),
 * reads the committed frontier directly without taking locks or writing.
 */
export async function positionApplicationModelChanges(
  execute: ApplicationModelChangeLogExecute,
  options: { readonly readOnly?: boolean } = {},
): Promise<number> {
  const readCommittedFrontier = async (): Promise<number> => {
    const rows = await execute(
      'SELECT COALESCE((SELECT position FROM archimancy_model_change_commit_frontier WHERE singleton = true), 0) AS frontier',
      [],
    );
    return parseFrontier(rows);
  };
  if (options.readOnly ?? processReadOnlyEnabled()) {
    return readCommittedFrontier();
  }
  try {
    const rows = await execute(`SELECT ${applicationModelChangePositionFunction}() AS frontier`, []);
    return parseFrontier(rows);
  } catch (cause) {
    if (isReadOnlySqlTransactionError(cause)) {
      return readCommittedFrontier();
    }
    throw cause;
  }
}

const positionerBody = `
DECLARE
  frontier bigint;
  assigned bigint := 0;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed'
    OR NOT EXISTS (SELECT 1 FROM archimancy_model_changes WHERE commit_position IS NULL) THEN
    SELECT position INTO frontier FROM archimancy_model_change_commit_frontier WHERE singleton;
    RETURN COALESCE(frontier, 0);
  END IF;
  -- Waits only for another positioner. Under READ COMMITTED each statement
  -- below sees every row committed before it, including earlier positions.
  SELECT position INTO frontier FROM archimancy_model_change_commit_frontier WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO archimancy_model_change_commit_frontier (singleton, position)
    VALUES (true, COALESCE((SELECT max(commit_position) FROM archimancy_model_changes), 0))
    ON CONFLICT (singleton) DO NOTHING;
    SELECT position INTO frontier FROM archimancy_model_change_commit_frontier WHERE singleton FOR UPDATE;
  END IF;
  frontier := COALESCE(frontier, 0);
  WITH pending AS (
    SELECT sequence FROM archimancy_model_changes
    WHERE commit_position IS NULL
    ORDER BY sequence
    LIMIT ${applicationModelChangePositionBatch}
  ), numbered AS (
    SELECT sequence, row_number() OVER (ORDER BY sequence) AS ordinal FROM pending
  ), positioned AS (
    UPDATE archimancy_model_changes AS changes
    SET commit_position = frontier + numbered.ordinal
    FROM numbered
    WHERE changes.sequence = numbered.sequence
    RETURNING 1
  )
  SELECT count(*) INTO assigned FROM positioned;
  IF assigned > 0 THEN
    UPDATE archimancy_model_change_commit_frontier SET position = frontier + assigned WHERE singleton;
  END IF;
  RETURN frontier + assigned;
END
`;

/**
 * Framework migration statements for the change log, after the change and
 * frontier tables exist. Each one acquires no lock above AccessShareLock once
 * the schema is current.
 */
export function applicationModelChangeLogMigrationStatements(): readonly string[] {
  return [
    // Ensure the singleton row exists and raise a frontier left behind by restored or copied rows.
    `DO $archimancy_frontier_sync$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM archimancy_model_change_commit_frontier WHERE singleton = true) THEN
    INSERT INTO archimancy_model_change_commit_frontier (singleton, position)
    VALUES (true, COALESCE((SELECT max(commit_position) FROM archimancy_model_changes), 0))
    ON CONFLICT (singleton) DO NOTHING;
  END IF;
  IF EXISTS (
    SELECT 1 FROM archimancy_model_change_commit_frontier
    WHERE singleton = true
      AND position < COALESCE((SELECT max(commit_position) FROM archimancy_model_changes), 0)
  ) THEN
    UPDATE archimancy_model_change_commit_frontier
    SET position = GREATEST(position, COALESCE((SELECT max(commit_position) FROM archimancy_model_changes), 0))
    WHERE singleton = true;
  END IF;
END
$archimancy_frontier_sync$;`,
    // Writers append without a position; the positioner assigns it after commit.
    `DO $archimancy_drop_nn$
DECLARE
  rel oid := pg_catalog.to_regclass('archimancy_model_changes');
BEGIN
  IF rel IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = 'commit_position' AND attnotnull AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_model_changes ALTER COLUMN commit_position DROP NOT NULL;
  END IF;
END
$archimancy_drop_nn$;`,
    `DO $archimancy_position_fn$
DECLARE
  body constant text := $archimancy_body$${positionerBody}$archimancy_body$;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema()
      AND p.proname = '${applicationModelChangePositionFunction}'
      AND p.pronargs = 0
      AND p.prosecdef
      AND p.prosrc = body
  ) THEN
    EXECUTE pg_catalog.format(
      'CREATE OR REPLACE FUNCTION %I.${applicationModelChangePositionFunction}() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I AS %L',
      current_schema(), current_schema(), body);
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %I.${applicationModelChangePositionFunction}() FROM PUBLIC', current_schema());
  END IF;
END
$archimancy_position_fn$;`,
    // Partial index matching the positioner's pending check and oldest-first batch query
    // (`WHERE commit_position IS NULL ORDER BY sequence LIMIT N`). Keeps idle checks O(1)
    // and prevents PK filter scans or full sorts of unpositioned backlogs.
    `DO $archimancy_pending_idx$
BEGIN
  IF pg_catalog.to_regclass('archimancy_model_changes') IS NOT NULL
    AND pg_catalog.to_regclass('archimancy_model_changes_pending_sequence') IS NULL THEN
    CREATE INDEX IF NOT EXISTS archimancy_model_changes_pending_sequence
      ON archimancy_model_changes (sequence)
      WHERE commit_position IS NULL;
  END IF;
END
$archimancy_pending_idx$;`,
    // Every positioned row starts NULL and updates to a bigint, leaving dead NULL index
    // entries until VACUUM. Tighten autovacuum only when unset so explicit operator
    // overrides are preserved.
    `DO $archimancy_model_changes_autovacuum$
DECLARE
  rel oid := pg_catalog.to_regclass('archimancy_model_changes');
  opts text[];
BEGIN
  IF rel IS NOT NULL THEN
    SELECT reloptions INTO opts FROM pg_catalog.pg_class WHERE oid = rel;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.unnest(COALESCE(opts, ARRAY[]::text[])) AS opt
      WHERE opt LIKE 'autovacuum_vacuum_scale_factor=%'
        OR opt LIKE 'autovacuum_vacuum_threshold=%'
        OR opt LIKE 'autovacuum_analyze_scale_factor=%'
    ) THEN
      ALTER TABLE archimancy_model_changes SET (
        autovacuum_vacuum_scale_factor = 0.01,
        autovacuum_vacuum_threshold = 50,
        autovacuum_analyze_scale_factor = 0.01
      );
    END IF;
  END IF;
END
$archimancy_model_changes_autovacuum$;`,
    // Live queries read by commit_position now; nothing reads these orders.
    `DO $archimancy_drop_idx$
BEGIN
  IF pg_catalog.to_regclass('archimancy_model_changes_context_sequence') IS NOT NULL THEN
    DROP INDEX archimancy_model_changes_context_sequence;
  END IF;
  IF pg_catalog.to_regclass('archimancy_model_changes_model_sequence') IS NOT NULL THEN
    DROP INDEX archimancy_model_changes_model_sequence;
  END IF;
END
$archimancy_drop_idx$;`,
  ];
}
