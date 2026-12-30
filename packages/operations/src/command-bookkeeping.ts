/**
 * PostgreSQL storage of the command kernel's bookkeeping: inbox, results and
 * admissions (the idempotency and dedupe record), model history (the audit
 * record), the event and command outboxes and the public event stream.
 *
 * Every table is range-partitioned by day on the time it was recorded. Rows are
 * purged by dropping whole partitions once they leave their retention window,
 * never by row DELETEs, so retention costs no write-ahead log and leaves no
 * dead tuples behind. A DEFAULT partition catches rows recorded outside the
 * prepared days (for example an event carrying an old recorded time); rows
 * there are purged in bounded batches.
 *
 * Uniqueness of an idempotency scope or event identity across days is held by
 * the command kernel's advisory locks and lookups, not by a global unique
 * index: PostgreSQL requires every unique index of a partitioned table to
 * include its partition key.
 *
 * Existing unpartitioned tables are adopted in place: the old table becomes one
 * partition covering everything recorded before the next day boundary, and it
 * is dropped as a whole once that boundary leaves the retention window. No row
 * is copied.
 */

/** Which retention window governs a bookkeeping table. */
export type ApplicationCommandBookkeepingRetentionKind = 'replay' | 'audit' | 'outbox' | 'stream';

export interface ApplicationCommandBookkeepingTable {
  readonly name: string;
  /** The timestamptz column the table is partitioned on. */
  readonly column: string;
  readonly retention: ApplicationCommandBookkeepingRetentionKind;
  /** Column and constraint definitions of the partitioned parent. */
  readonly definition: string;
  /** A bigint column filled from a table-owned sequence (a commit-ordered position). */
  readonly sequence?: string;
  readonly indexes: readonly string[];
  /** Columns older deployments added later; ensured before adoption so the old table matches the parent. */
  readonly legacyColumns?: readonly string[];
  /** Columns older deployments declared NOT NULL that are now optional. */
  readonly relaxedColumns?: readonly string[];
}

/**
 * Retention windows in seconds. Each is at least one hour; partitions are one
 * day, so a row is purged between its window and its window plus one day.
 */
export interface ApplicationCommandBookkeepingRetention {
  /** Inbox, results and admissions: how long a delivery can be replayed to its original result. */
  readonly replayWindowSeconds: number;
  /** Model history: how long the audit record of each model change is kept. */
  readonly auditWindowSeconds: number;
  /** Outboxes: how long a published row is kept after publication. Unpublished rows are never purged. */
  readonly publishedOutboxWindowSeconds: number;
  /** Public event stream: how long an event stays readable by stream consumers. */
  readonly publicStreamWindowSeconds: number;
}

export const defaultApplicationCommandBookkeepingRetention: ApplicationCommandBookkeepingRetention = /*#__PURE__*/ Object.freeze({
  replayWindowSeconds: 24 * 60 * 60,
  auditWindowSeconds: 24 * 60 * 60,
  publishedOutboxWindowSeconds: 12 * 60 * 60,
  publicStreamWindowSeconds: 24 * 60 * 60,
});

/** Bookkeeping tables whose closed partitions (or closed day slices) are archived to cold object storage before Postgres drops/prunes them. */
export const applicationArchivableCommandBookkeepingTables: readonly string[] = /*#__PURE__*/ Object.freeze([
  'archimancy_model_history',
  'archimancy_public_stream_events',
  'archimancy_command_admissions',
  'archimancy_command_inbox',
  'archimancy_command_results',
  'archimancy_command_outbox',
  'archimancy_authority_audit',
]);

/** Receipt table recording each bookkeeping partition durably archived before it may be dropped. */
export const applicationBookkeepingArchiveReceiptsTable = 'archimancy_bookkeeping_archive_receipts';

/** Days of partitions prepared ahead of the current day. */
export const applicationCommandBookkeepingPartitionsAhead = 7;

export const applicationCommandBookkeepingTables: readonly ApplicationCommandBookkeepingTable[] = /*#__PURE__*/ Object.freeze([
  {
    name: 'archimancy_command_admissions',
    column: 'admitted_at',
    retention: 'replay',
    definition: 'scope text NOT NULL, command text NOT NULL, binding_id text NOT NULL, command_id text NOT NULL, authorization_receipt jsonb NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now(), intent_key text, idempotency_key text, request_digest text, PRIMARY KEY (scope, admitted_at)',
    legacyColumns: ['intent_key text', 'idempotency_key text', 'request_digest text'],
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_command_id ON archimancy_command_admissions (command_id)',
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_reconciliation_identity ON archimancy_command_admissions (command, binding_id, command_id, idempotency_key) WHERE idempotency_key IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_intent_key ON archimancy_command_admissions (intent_key) WHERE intent_key IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_legacy_intent_null ON archimancy_command_admissions (binding_id, scope) WHERE intent_key IS NULL',
      // A request's idempotency key is checked against every request that used it, whatever command id it got.
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_request_key ON archimancy_command_admissions (binding_id, idempotency_key) WHERE request_digest IS NOT NULL',
    ],
  },
  {
    name: 'archimancy_command_inbox',
    column: 'received_at',
    retention: 'replay',
    definition: 'scope text NOT NULL, binding_id text NOT NULL, model text NOT NULL, target_key text NOT NULL, idempotency_key text NOT NULL, message_id text NOT NULL, input jsonb NOT NULL, authorization_receipt jsonb, received_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (scope, received_at)',
    legacyColumns: ['authorization_receipt jsonb'],
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_command_inbox_intent_lookup ON archimancy_command_inbox (binding_id, model, target_key, idempotency_key)',
    ],
  },
  {
    name: 'archimancy_command_results',
    column: 'completed_at',
    retention: 'replay',
    definition: 'scope text NOT NULL, output jsonb, error jsonb, model_revision text NOT NULL, model_snapshot jsonb, model_deleted boolean NOT NULL DEFAULT false, completed_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT archimancy_command_results_check CHECK ((output IS NULL) <> (error IS NULL)), PRIMARY KEY (scope, completed_at)',
    legacyColumns: ['model_snapshot jsonb', 'model_deleted boolean NOT NULL DEFAULT false'],
    indexes: [],
  },
  {
    name: 'archimancy_model_history',
    column: 'recorded_at',
    retention: 'audit',
    // `change` is insert, update or delete. An insert keeps the created object in after_state, a delete the
    // removed one in before_state, and an update only the changed spec and status fields on both sides. Rows
    // without a change are older full before and after snapshots.
    definition: 'id text NOT NULL, scope text NOT NULL, model text NOT NULL, target_key text NOT NULL, before_state jsonb, after_state jsonb, model_revision text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), change text, PRIMARY KEY (id, recorded_at)',
    legacyColumns: ['change text'],
    relaxedColumns: ['before_state', 'after_state'],
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_model_history_target ON archimancy_model_history (model, target_key, recorded_at)',
    ],
  },
  {
    name: 'archimancy_event_outbox',
    column: 'created_at',
    retention: 'outbox',
    sequence: 'sequence',
    // A row whose event is also on the public stream keeps no envelope or payload of its own: they are read
    // from the stream row with the same id (see applicationEventOutboxEnvelopeSql). `refusal` is set when the
    // event log refused the event permanently: its diagnostic code and message. A refused row is not relayed
    // and stays unpublished, so retention keeps it, until an operator replays or dismisses it; the later events
    // of its partition are held behind it (see applicationEventOutboxHeldSql).
    definition: 'id text NOT NULL, sequence bigint NOT NULL, scope text NOT NULL, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb, payload jsonb, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), refusal jsonb, PRIMARY KEY (id, created_at)',
    legacyColumns: ['refusal jsonb'],
    relaxedColumns: ['envelope', 'payload'],
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_event_outbox_sequence ON archimancy_event_outbox (sequence)',
      'CREATE INDEX IF NOT EXISTS archimancy_event_outbox_deliverable ON archimancy_event_outbox (created_at, id) WHERE published_at IS NULL AND refusal IS NULL',
      'CREATE INDEX IF NOT EXISTS archimancy_event_outbox_deliverable_by_partition ON archimancy_event_outbox (partition_key, created_at, id) WHERE published_at IS NULL AND refusal IS NULL',
      'CREATE INDEX IF NOT EXISTS archimancy_event_outbox_refused ON archimancy_event_outbox (partition_key, created_at, id) WHERE published_at IS NULL AND refusal IS NOT NULL',
    ],
  },
  {
    name: 'archimancy_command_outbox',
    column: 'created_at',
    retention: 'outbox',
    // `published_at` is when the row's delivery settled. `refusal` is set when the event log refused the command
    // permanently instead: its diagnostic code and message. A refused row is not relayed again.
    definition: 'id text NOT NULL, scope text NOT NULL, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), refusal jsonb, PRIMARY KEY (id, created_at)',
    legacyColumns: ['refusal jsonb'],
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_command_outbox_pending ON archimancy_command_outbox (created_at, id) WHERE published_at IS NULL',
    ],
  },
  {
    name: 'archimancy_public_stream_events',
    column: 'recorded_at',
    retention: 'stream',
    sequence: 'sequence',
    // The envelope is stored without its payload, which is kept once in its own column.
    definition: 'id text NOT NULL, sequence bigint NOT NULL, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, context_digest text, recorded_at timestamptz NOT NULL, PRIMARY KEY (id, recorded_at)',
    indexes: [
      'CREATE INDEX IF NOT EXISTS archimancy_public_stream_events_contract_sequence ON archimancy_public_stream_events (contract_name, contract_version, sequence)',
      'CREATE INDEX IF NOT EXISTS archimancy_public_stream_events_contract_recorded_at ON archimancy_public_stream_events (contract_name, contract_version, recorded_at)',
      'CREATE INDEX IF NOT EXISTS archimancy_public_stream_events_context_sequence ON archimancy_public_stream_events (contract_name, contract_version, context_digest, sequence)',
    ],
  },
]);

function sequenceName(table: ApplicationCommandBookkeepingTable): string {
  return `${table.name}_${table.sequence}_seq`;
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function guardedRelationCreateSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = ${sqlLiteral(relationName)}
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_ddl$`;
}

function guardedSequenceOwnedBySql(seqName: string, tableName: string, columnName: string): string {
  return `DO $archimancy_seq_owner$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_depend d
    JOIN pg_catalog.pg_class seq ON seq.oid = d.objid
    JOIN pg_catalog.pg_namespace seq_ns ON seq_ns.oid = seq.relnamespace
    JOIN pg_catalog.pg_class tbl ON tbl.oid = d.refobjid
    JOIN pg_catalog.pg_namespace tbl_ns ON tbl_ns.oid = tbl.relnamespace
    JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = d.refobjsubid
    WHERE d.classid = 'pg_catalog.pg_class'::regclass
      AND d.refclassid = 'pg_catalog.pg_class'::regclass
      AND d.deptype IN ('a', 'i')
      AND seq_ns.nspname = current_schema()
      AND seq.relname = ${sqlLiteral(seqName)}
      AND tbl_ns.nspname = current_schema()
      AND tbl.relname = ${sqlLiteral(tableName)}
      AND att.attname = ${sqlLiteral(columnName)}
  ) THEN
    ALTER SEQUENCE ${seqName} OWNED BY ${tableName}.${columnName};
  END IF;
END
$archimancy_seq_owner$`;
}

function guardedCreateIndexSql(indexSql: string): string {
  const match = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)\b/iu.exec(indexSql.trim());
  if (!match?.[1]) {
    throw new Error(`archimancy-command-bookkeeping-index-name-unrecognized: ${indexSql}`);
  }
  return guardedRelationCreateSql(match[1], indexSql);
}

function guardedDropIndexSql(indexName: string): string {
  return `DO $archimancy_drop_idx$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = ${sqlLiteral(indexName)} AND c.relkind IN ('i', 'I')
  ) THEN
    DROP INDEX IF EXISTS ${indexName};
  END IF;
END
$archimancy_drop_idx$`;
}

/** Raw parent DDL used inside an outer existence guard (such as `applicationPublicStreamPostgresEnsureStatement`). */
function rawCreateParentStatements(table: ApplicationCommandBookkeepingTable): readonly string[] {
  const definition = table.sequence
    ? table.definition.replace(`${table.sequence} bigint NOT NULL`, `${table.sequence} bigint NOT NULL DEFAULT nextval('${sequenceName(table)}')`)
    : table.definition;
  return [
    ...(table.sequence ? [`CREATE SEQUENCE IF NOT EXISTS ${sequenceName(table)}`] : []),
    `CREATE TABLE IF NOT EXISTS ${table.name} (${definition}) PARTITION BY RANGE (${table.column})`,
    ...(table.sequence ? [`ALTER SEQUENCE ${sequenceName(table)} OWNED BY ${table.name}.${table.sequence}`] : []),
    `CREATE TABLE IF NOT EXISTS ${table.name}_default PARTITION OF ${table.name} DEFAULT`,
  ];
}

/** The parent of one table, guarded by catalog checks so steady-state runs acquire no relation locks. */
function createParentStatements(table: ApplicationCommandBookkeepingTable): readonly string[] {
  const definition = table.sequence
    ? table.definition.replace(`${table.sequence} bigint NOT NULL`, `${table.sequence} bigint NOT NULL DEFAULT nextval('${sequenceName(table)}')`)
    : table.definition;
  return [
    ...(table.sequence ? [guardedRelationCreateSql(sequenceName(table), `CREATE SEQUENCE IF NOT EXISTS ${sequenceName(table)}`)] : []),
    guardedRelationCreateSql(table.name, `CREATE TABLE IF NOT EXISTS ${table.name} (${definition}) PARTITION BY RANGE (${table.column})`),
    ...(table.sequence ? [guardedSequenceOwnedBySql(sequenceName(table), table.name, table.sequence)] : []),
    guardedRelationCreateSql(`${table.name}_default`, `CREATE TABLE IF NOT EXISTS ${table.name}_default PARTITION OF ${table.name} DEFAULT`),
  ];
}

/**
 * Adopts an existing unpartitioned table: its foreign keys are dropped, its
 * indexes renamed out of the way, and it is attached as the partition holding
 * everything recorded before the next day boundary. A sequence column that was
 * an identity keeps its values and continues from them.
 */
function adoptLegacyStatement(table: ApplicationCommandBookkeepingTable): string {
  const legacy = `${table.name}_legacy`;
  const definition = table.sequence
    ? table.definition.replace(`${table.sequence} bigint NOT NULL`, `${table.sequence} bigint NOT NULL DEFAULT nextval('${sequenceName(table)}')`)
    : table.definition;
  const sequenceSteps = table.sequence
    ? `
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = '${legacy}'::regclass AND attname = '${table.sequence}' AND attidentity <> '') THEN
      ALTER TABLE ${legacy} ALTER COLUMN ${table.sequence} DROP IDENTITY;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = '${legacy}'::regclass AND attname = '${table.sequence}' AND NOT attisdropped) THEN
      CREATE SEQUENCE IF NOT EXISTS ${sequenceName(table)};
      ALTER TABLE ${legacy} ADD COLUMN ${table.sequence} bigint NOT NULL DEFAULT nextval('${sequenceName(table)}');
      ALTER TABLE ${legacy} ALTER COLUMN ${table.sequence} DROP DEFAULT;
    END IF;
    CREATE SEQUENCE IF NOT EXISTS ${sequenceName(table)};
    EXECUTE format('SELECT setval(%L, greatest((SELECT coalesce(max(${table.sequence}), 0) FROM ${legacy}), (SELECT last_value FROM ${sequenceName(table)})) + 1, false)', '${sequenceName(table)}');`
    : '';
  const relaxedSteps = (table.relaxedColumns ?? []).map(column => `
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = '${legacy}'::regclass AND attname = '${column}' AND attnotnull AND NOT attisdropped) THEN
      ALTER TABLE ${legacy} ALTER COLUMN ${column} DROP NOT NULL;
    END IF;`).join('');
  return `DO $archimancy_adopt$
DECLARE
  cutoff timestamptz;
  held record;
BEGIN
  IF to_regclass('${table.name}') IS NULL OR (SELECT relkind FROM pg_class WHERE oid = to_regclass('${table.name}')) <> 'r' THEN
    RETURN;
  END IF;
  FOR held IN SELECT conrelid::regclass AS relation, conname FROM pg_constraint
      WHERE contype = 'f' AND (conrelid = '${table.name}'::regclass OR confrelid = '${table.name}'::regclass) LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', held.relation, held.conname);
  END LOOP;
  -- A partition cannot keep its own primary key or unique constraints; the
  -- parent's keys are attached to the adopted rows instead.
  FOR held IN SELECT conname FROM pg_constraint WHERE conrelid = '${table.name}'::regclass AND contype IN ('p', 'u') LOOP
    EXECUTE format('ALTER TABLE ${table.name} DROP CONSTRAINT %I', held.conname);
  END LOOP;
  EXECUTE 'SELECT date_trunc(''day'', greatest(now(), coalesce(max(${table.column}), now())) AT TIME ZONE ''UTC'') AT TIME ZONE ''UTC'' + interval ''1 day'' FROM ${table.name}' INTO cutoff;
  ALTER TABLE ${table.name} RENAME TO ${legacy};
  FOR held IN SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = '${legacy}'::regclass LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', held.relname, left(held.relname, 52) || '_legacy');
  END LOOP;${sequenceSteps}${relaxedSteps}
  CREATE TABLE ${table.name} (${definition}) PARTITION BY RANGE (${table.column});
  ${table.sequence ? `ALTER SEQUENCE ${sequenceName(table)} OWNED BY ${table.name}.${table.sequence};` : ''}
  EXECUTE format('ALTER TABLE ${legacy} ADD CONSTRAINT ${legacy}_range CHECK (${table.column} IS NOT NULL AND ${table.column} < %L)', cutoff);
  EXECUTE format('ALTER TABLE ${table.name} ATTACH PARTITION ${legacy} FOR VALUES FROM (MINVALUE) TO (%L)', cutoff);
END
$archimancy_adopt$`;
}

/**
 * Ensures any column relaxed on a partitioned parent is also nullable on every
 * attached child partition (including adopted `*_legacy` and `*_default`
 * partitions). PostgreSQL does not recurse `ALTER TABLE parent ... DROP NOT NULL`
 * to child partitions when the parent column is already nullable.
 */
function relaxPartitionNullabilityStatement(table: ApplicationCommandBookkeepingTable): string {
  const parentSteps = (table.relaxedColumns ?? []).map(column => `
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = '${table.name}'::regclass AND attname = '${column}' AND attnotnull AND NOT attisdropped
  ) THEN
    ALTER TABLE ${table.name} ALTER COLUMN ${column} DROP NOT NULL;
  END IF;`).join('');
  return `DO $archimancy_relax_nulls$
DECLARE
  target record;
BEGIN
  IF pg_catalog.to_regclass('${table.name}') IS NULL THEN
    RETURN;
  END IF;${parentSteps}
  FOR target IN
    SELECT c.oid::regclass AS partition, ca.attname AS column_name
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    JOIN pg_catalog.pg_attribute pa
      ON pa.attrelid = i.inhparent AND pa.attnum > 0 AND NOT pa.attisdropped AND NOT pa.attnotnull
    JOIN pg_catalog.pg_attribute ca
      ON ca.attrelid = i.inhrelid AND ca.attname = pa.attname AND ca.attnum > 0 AND NOT ca.attisdropped AND ca.attnotnull
    WHERE i.inhparent = '${table.name}'::regclass
    ORDER BY c.relname, ca.attname
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I DROP NOT NULL', target.partition, target.column_name);
  END LOOP;
END
$archimancy_relax_nulls$`;
}

// Partition maintenance function installed via CREATE OR REPLACE FUNCTION.
// - Qualifies every created object with target_schema because pg_catalog leads search_path.
// - Serializes partition DDL against shared-schema bootstrap (withPostgresSharedSchema) and concurrent callers.
// - Checks catalog metadata before issuing any partition DDL: skips existing partitions, expired days when
//   purging, and ranges already covered by an attached partition (such as adopted *_legacy) so steady-state
//   ticks execute zero DDL and acquire zero AccessExclusiveLock.
// - Never executes DROP TABLE on attached partitions inline and never acquires catalog advisory locks inside
//   the partition-creation transaction (avoiding both parent AccessExclusiveLock starvation and AB/BA deadlocks
//   between *_default and archimancy.catalog:*). Instead, eligible expired partitions and interrupted detaches
//   (inhdetachpending = true) are returned for non-blocking out-of-transaction DETACH PARTITION CONCURRENTLY /
//   FINALIZE followed by archimancy_finalize_detached_bookkeeping_partition.
// - Bounds partition creation and legacy table drops with a 2000ms transaction-local lock_timeout catching
//   lock_not_available and deadlock_detected so live traffic is never stalled.
const maintenanceFunction = `DO $archimancy_bookkeeping_fn$
BEGIN
  DROP FUNCTION IF EXISTS archimancy_maintain_command_bookkeeping(integer, integer, integer, integer, boolean, timestamptz, integer);
  EXECUTE format($definition$
CREATE OR REPLACE FUNCTION archimancy_maintain_command_bookkeeping(
  replay_window_seconds integer,
  audit_window_seconds integer,
  published_outbox_window_seconds integer,
  public_stream_window_seconds integer,
  purge boolean DEFAULT true,
  at timestamptz DEFAULT now(),
  days_ahead integer DEFAULT %s,
  require_archive boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I AS $body$
DECLARE
  target_schema constant text := %L;
  spec record;
  part record;
  orphan record;
  day_start timestamptz;
  partition_name text;
  upper_bound timestamptz;
  window_seconds integer;
  created integer := 0;
  dropped text[] := ARRAY[]::text[];
  retained text[] := ARRAY[]::text[];
  retained_unarchived text[] := ARRAY[]::text[];
  eligible_for_detach jsonb := '[]'::jsonb;
  detached_pending_drop jsonb := '[]'::jsonb;
  default_purged bigint := 0;
  affected bigint;
  stream_held boolean := false;
  stream_inline_remaining integer := 1000;
  inlined_count bigint;
  archived_exists boolean := false;
  legacy_history_exists boolean := false;
  audit_day timestamptz;
  previous_lock_timeout text;
  range_covered boolean;
  existing_lower timestamptz;
  existing_upper timestamptz;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('[' || to_json('archimancy.postgres-shared-schema/v1'::text)::text || ',' || to_json(target_schema)::text || ']', 0)) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('archimancy-command-bookkeeping-maintenance', 0)) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;
  FOR spec IN SELECT * FROM (VALUES
    ('archimancy_command_admissions', 'admitted_at', 'replay'),
    ('archimancy_command_inbox', 'received_at', 'replay'),
    ('archimancy_command_results', 'completed_at', 'replay'),
    ('archimancy_model_history', 'recorded_at', 'audit'),
    ('archimancy_event_outbox', 'created_at', 'outbox'),
    ('archimancy_command_outbox', 'created_at', 'outbox'),
    ('archimancy_public_stream_events', 'recorded_at', 'stream')
  ) AS tables(name, time_column, kind) LOOP
    CONTINUE WHEN to_regclass(format('%%I.%%I', target_schema, spec.name)) IS NULL OR (SELECT relkind FROM pg_class WHERE oid = to_regclass(format('%%I.%%I', target_schema, spec.name))) <> 'p';
    window_seconds := greatest(3600, CASE spec.kind
      WHEN 'replay' THEN replay_window_seconds
      WHEN 'audit' THEN audit_window_seconds
      WHEN 'outbox' THEN published_outbox_window_seconds
      ELSE public_stream_window_seconds END);
    FOR offset_days IN -1..greatest(0, days_ahead) LOOP
      day_start := date_trunc('day', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(days => offset_days);
      partition_name := spec.name || '_p' || to_char(day_start AT TIME ZONE 'UTC', 'YYYYMMDD');
      CONTINUE WHEN to_regclass(format('%%I.%%I', target_schema, partition_name)) IS NOT NULL;
      CONTINUE WHEN purge AND (day_start + interval '1 day') <= at - make_interval(secs => window_seconds);
      range_covered := false;
      FOR part IN SELECT pg_get_expr(c.relpartbound, c.oid) AS bound
          FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
          WHERE i.inhparent = to_regclass(format('%%I.%%I', target_schema, spec.name))
            AND NOT i.inhdetachpending LOOP
        CONTINUE WHEN part.bound = 'DEFAULT';
        existing_upper := substring(part.bound FROM 'TO \\(''([^'']+)''\\)')::timestamptz;
        CONTINUE WHEN existing_upper IS NULL;
        IF part.bound LIKE 'FOR VALUES FROM (MINVALUE)%%' THEN
          IF existing_upper > day_start THEN range_covered := true; EXIT; END IF;
        ELSE
          existing_lower := substring(part.bound FROM 'FROM \\(''([^'']+)''\\)')::timestamptz;
          IF existing_lower IS NOT NULL AND existing_lower < (day_start + interval '1 day') AND existing_upper > day_start THEN
            range_covered := true; EXIT;
          END IF;
        END IF;
      END LOOP;
      CONTINUE WHEN range_covered;
      previous_lock_timeout := current_setting('lock_timeout');
      BEGIN
        PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
        EXECUTE format('LOCK TABLE %%I.%%I IN SHARE UPDATE EXCLUSIVE MODE', target_schema, spec.name);
        -- Leave the new child partition owned by current_user (the SECURITY DEFINER
        -- owner/migration role, which is a member of the parent's bookkeeping owner
        -- role). PostgreSQL permits ATTACH PARTITION and DETACH PARTITION CONCURRENTLY
        -- via parent ownership without ever granting schema CREATE to the bookkeeping
        -- owner role, and archimancy_finalize_detached_bookkeeping_partition drops it as
        -- the same SECURITY DEFINER owner.
        EXECUTE format('CREATE TABLE %%I.%%I (LIKE %%I.%%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', target_schema, partition_name, target_schema, spec.name);
        IF to_regclass(format('%%I.%%I', target_schema, spec.name || '_default')) IS NOT NULL THEN
          EXECUTE format('LOCK TABLE %%I.%%I IN ACCESS EXCLUSIVE MODE', target_schema, spec.name || '_default');
          EXECUTE format('WITH moved AS (DELETE FROM %%I.%%I WHERE %%I >= $1 AND %%I < $2 RETURNING *) INSERT INTO %%I.%%I SELECT * FROM moved',
            target_schema, spec.name || '_default', spec.time_column, spec.time_column, target_schema, partition_name) USING day_start, day_start + interval '1 day';
        END IF;
        EXECUTE format('ALTER TABLE %%I.%%I ATTACH PARTITION %%I.%%I FOR VALUES FROM (%%L) TO (%%L)', target_schema, spec.name, target_schema, partition_name, day_start, day_start + interval '1 day');
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
        created := created + 1;
      EXCEPTION WHEN invalid_object_definition OR duplicate_table OR lock_not_available OR deadlock_detected THEN
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      END;
    END LOOP;
    CONTINUE WHEN NOT purge;
    -- Surface any standalone already-detached partition left behind by a crash between DETACH and DROP.
    FOR orphan IN
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = target_schema
        AND c.relkind = 'r'
        AND c.relname ~ ('^' || spec.name || '_(p[0-9]{8}|legacy)$')
        AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid)
      ORDER BY c.relname
    LOOP
      detached_pending_drop := detached_pending_drop || jsonb_build_array(jsonb_build_object(
        'schema', target_schema,
        'table', spec.name,
        'partition', orphan.relname,
        'kind', spec.kind
      ));
    END LOOP;
    FOR part IN SELECT c.oid::regclass AS relation, c.relname, pg_get_expr(c.relpartbound, c.oid) AS bound, i.inhdetachpending AS detach_pending
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = to_regclass(format('%%I.%%I', target_schema, spec.name)) ORDER BY c.relname LOOP
      IF part.detach_pending THEN
        eligible_for_detach := eligible_for_detach || jsonb_build_array(jsonb_build_object(
          'schema', target_schema,
          'table', spec.name,
          'partition', part.relname,
          'kind', spec.kind,
          'detachPending', true
        ));
        CONTINUE;
      END IF;
      IF part.bound = 'DEFAULT' THEN
        IF spec.kind = 'stream' THEN
          EXECUTE format($default_stream$
WITH deleted AS (
DELETE FROM %%1$s WHERE ctid = ANY (ARRAY(SELECT ctid FROM %%1$s event WHERE recorded_at < $1
AND NOT EXISTS (SELECT 1 FROM archimancy_event_outbox outbox WHERE outbox.id = event.id AND outbox.envelope IS NULL AND outbox.published_at IS NULL AND outbox.refusal IS NULL) LIMIT 10000))
RETURNING contract_name, contract_version, context_digest, sequence
), floors AS (
INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through, updated_at)
SELECT contract_name, contract_version, '', max(sequence), now() FROM deleted GROUP BY contract_name, contract_version
UNION ALL
SELECT contract_name, contract_version, context_digest, max(sequence), now() FROM deleted WHERE context_digest IS NOT NULL GROUP BY contract_name, contract_version, context_digest
ON CONFLICT (contract_name, contract_version, context_digest) DO UPDATE
SET deleted_through = greatest(archimancy_public_stream_retention_floors.deleted_through, EXCLUDED.deleted_through), updated_at = now()
)
SELECT count(*) FROM deleted$default_stream$, part.relation)
            INTO affected USING at - make_interval(secs => window_seconds);
        ELSE
          EXECUTE format('DELETE FROM %%s WHERE ctid = ANY (ARRAY(SELECT ctid FROM %%s WHERE %%I < $1%%s LIMIT 10000))',
            part.relation, part.relation, spec.time_column,
            CASE WHEN spec.kind = 'outbox' THEN ' AND published_at IS NOT NULL AND published_at < $1' ELSE '' END)
            USING at - make_interval(secs => window_seconds);
          GET DIAGNOSTICS affected = ROW_COUNT;
        END IF;
        default_purged := default_purged + affected;
        CONTINUE;
      END IF;
      upper_bound := substring(part.bound FROM 'TO \\(''([^'']+)''\\)')::timestamptz;
      CONTINUE WHEN upper_bound IS NULL OR upper_bound > at - make_interval(secs => window_seconds);
      IF spec.kind = 'outbox' THEN
        EXECUTE format('SELECT count(*) FROM %%s WHERE published_at IS NULL OR published_at >= $1', part.relation)
          INTO affected USING at - make_interval(secs => window_seconds);
        IF affected > 0 THEN retained := retained || part.relname; CONTINUE; END IF;
      END IF;
      IF require_archive AND spec.name IN (
        'archimancy_model_history', 'archimancy_public_stream_events', 'archimancy_command_admissions',
        'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_command_outbox'
      ) THEN
        IF to_regclass(format('%%I.%%I', target_schema, 'archimancy_bookkeeping_archive_receipts')) IS NULL THEN
          retained_unarchived := retained_unarchived || part.relname; CONTINUE;
        END IF;
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %%I.archimancy_bookkeeping_archive_receipts WHERE table_name = $1 AND partition_name = $2)', target_schema)
          INTO archived_exists USING spec.name, part.relname;
        IF NOT archived_exists THEN retained_unarchived := retained_unarchived || part.relname; CONTINUE; END IF;
      END IF;
      IF spec.kind = 'stream' THEN
        IF NOT stream_held AND to_regclass(format('%%I.%%I', target_schema, 'archimancy_event_outbox')) IS NOT NULL THEN
          IF stream_inline_remaining > 0 THEN
            -- Self-inline unpublished pointer rows (both unrefused and refused) into the outbox
            -- so an expired stream partition never wedges retention across newer partitions or
            -- turns a refused row into a missing-stream-row poison pill on later retry.
            -- Bounded per maintenance tick; any remaining pointer row keeps stream_held true.
            EXECUTE format($inline$
WITH candidates AS (
  SELECT outbox.id, outbox.created_at, event.envelope, event.payload
  FROM %%1$I.archimancy_event_outbox outbox
  JOIN %%2$s event ON event.id = outbox.id
  WHERE outbox.envelope IS NULL
    AND outbox.published_at IS NULL
  ORDER BY outbox.created_at, outbox.id
  LIMIT %%3$s
  FOR UPDATE OF outbox SKIP LOCKED
), inlined AS (
  UPDATE %%1$I.archimancy_event_outbox outbox
  SET envelope = candidates.envelope || jsonb_build_object('payload', candidates.payload),
      payload = candidates.payload
  FROM candidates
  WHERE outbox.id = candidates.id
    AND outbox.created_at = candidates.created_at
    AND outbox.envelope IS NULL
    AND outbox.published_at IS NULL
  RETURNING 1
)
SELECT count(*) FROM inlined$inline$, target_schema, part.relation, stream_inline_remaining)
              INTO inlined_count;
            stream_inline_remaining := greatest(0, stream_inline_remaining - coalesce(inlined_count, 0)::integer);
          END IF;
          EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %%I.archimancy_event_outbox outbox JOIN %%s event ON event.id = outbox.id WHERE outbox.envelope IS NULL AND outbox.published_at IS NULL LIMIT 1) held',
            target_schema, part.relation) INTO affected;
          stream_held := affected > 0;
        END IF;
        IF stream_held THEN retained := retained || part.relname; CONTINUE; END IF;
      END IF;
      eligible_for_detach := eligible_for_detach || jsonb_build_array(jsonb_build_object(
        'schema', target_schema,
        'table', spec.name,
        'partition', part.relname,
        'kind', spec.kind,
        'detachPending', false
      ));
    END LOOP;
  END LOOP;
  IF purge AND to_regclass(format('%%I.%%I', target_schema, 'archimancy_authority_audit')) IS NOT NULL THEN
    FOR audit_day IN EXECUTE format($audit_days$
      SELECT DISTINCT (date_trunc('day', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS day_start
      FROM %%I.archimancy_authority_audit WHERE occurred_at < $1 ORDER BY 1 ASC LIMIT 32$audit_days$, target_schema) USING date_trunc('day', (at - make_interval(secs => greatest(3600, audit_window_seconds))) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' LOOP
      partition_name := 'archimancy_authority_audit_p' || to_char(audit_day AT TIME ZONE 'UTC', 'YYYYMMDD');
      IF require_archive THEN
        IF to_regclass(format('%%I.%%I', target_schema, 'archimancy_bookkeeping_archive_receipts')) IS NULL THEN
          retained_unarchived := retained_unarchived || partition_name; CONTINUE;
        END IF;
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %%I.archimancy_bookkeeping_archive_receipts WHERE table_name = $1 AND partition_name = $2)', target_schema)
          INTO archived_exists USING 'archimancy_authority_audit', partition_name;
        IF NOT archived_exists THEN retained_unarchived := retained_unarchived || partition_name; CONTINUE; END IF;
      END IF;
      EXECUTE format('DELETE FROM %%I.archimancy_authority_audit WHERE ctid = ANY (ARRAY(SELECT ctid FROM %%I.archimancy_authority_audit WHERE occurred_at >= $1 AND occurred_at < $2 LIMIT 10000))', target_schema, target_schema)
        USING audit_day, audit_day + interval '1 day';
      GET DIAGNOSTICS affected = ROW_COUNT;
      default_purged := default_purged + affected;
    END LOOP;
  END IF;
  IF purge AND to_regclass(format('%%I.%%I', target_schema, 'archimancy_model_transitions')) IS NOT NULL THEN
    legacy_history_exists := to_regclass(format('%%I.%%I', target_schema, 'archimancy_model_history_legacy')) IS NOT NULL;
    IF NOT require_archive OR NOT legacy_history_exists THEN
      previous_lock_timeout := current_setting('lock_timeout');
      BEGIN
        PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
        EXECUTE format('DROP TABLE IF EXISTS %%I.%%I', target_schema, 'archimancy_model_transitions');
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
        dropped := array_append(dropped, 'archimancy_model_transitions');
      EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      END;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'created', created,
    'dropped', to_jsonb(dropped),
    'retainedUnpublished', to_jsonb(retained),
    'retainedUnarchived', to_jsonb(retained_unarchived),
    'eligibleForDetach', eligible_for_detach,
    'detachedPendingDrop', detached_pending_drop,
    'defaultPurged', default_purged
  );
END
$body$;
$definition$, ${applicationCommandBookkeepingPartitionsAhead}, current_schema(), current_schema());
END
$archimancy_bookkeeping_fn$`;

// Finalizes and drops one already-detached bookkeeping partition in its own fresh transaction.
// Refuses any table still attached in pg_inherits so it can never take AccessExclusiveLock on a hot parent,
// and holds zero *_default locks when cleaning archimancy_operation_catalog_references under archimancy.catalog:*.
const finalizeDetachedPartitionFunction = `DO $archimancy_bookkeeping_finalize_fn$
BEGIN
  EXECUTE format($definition$
CREATE OR REPLACE FUNCTION archimancy_finalize_detached_bookkeeping_partition(
  target_table text,
  target_partition text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I AS $body$
DECLARE
  target_schema constant text := %L;
  partition_oid oid;
  catalog_app text;
  previous_lock_timeout text;
BEGIN
  IF target_table NOT IN (
    'archimancy_command_admissions',
    'archimancy_command_inbox',
    'archimancy_command_results',
    'archimancy_model_history',
    'archimancy_event_outbox',
    'archimancy_command_outbox',
    'archimancy_public_stream_events'
  ) THEN
    RAISE EXCEPTION 'archimancy-bookkeeping-finalize-invalid-table: %%', target_table;
  END IF;
  IF target_partition IS NULL OR target_partition !~ ('^' || target_table || '_(p[0-9]{8}|legacy)$') THEN
    RAISE EXCEPTION 'archimancy-bookkeeping-finalize-invalid-partition: %%', coalesce(target_partition, '');
  END IF;
  SELECT c.oid INTO partition_oid
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = target_schema
    AND c.relname = target_partition
    AND c.relkind = 'r';
  IF partition_oid IS NULL THEN
    RETURN false;
  END IF;
  -- Never drop an attached partition; caller must DETACH PARTITION CONCURRENTLY/FINALIZE outside a tx first.
  IF EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = partition_oid) THEN
    RETURN false;
  END IF;
  previous_lock_timeout := current_setting('lock_timeout');
  BEGIN
    PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
    IF target_table = 'archimancy_public_stream_events' THEN
      EXECUTE format($floors$
INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through, updated_at)
SELECT contract_name, contract_version, '', max(sequence), now() FROM %%1$I.%%2$I GROUP BY contract_name, contract_version
UNION ALL
SELECT contract_name, contract_version, context_digest, max(sequence), now() FROM %%1$I.%%2$I WHERE context_digest IS NOT NULL GROUP BY contract_name, contract_version, context_digest
ON CONFLICT (contract_name, contract_version, context_digest) DO UPDATE
SET deleted_through = greatest(archimancy_public_stream_retention_floors.deleted_through, EXCLUDED.deleted_through), updated_at = now()$floors$, target_schema, target_partition);
    ELSIF target_table = 'archimancy_command_admissions' AND to_regclass(format('%%I.%%I', target_schema, 'archimancy_operation_catalog_references')) IS NOT NULL THEN
      FOR catalog_app IN EXECUTE format($apps$
SELECT DISTINCT (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'application' AS application
FROM %%I.%%I
WHERE (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'application' IS NOT NULL
ORDER BY 1$apps$, target_schema, target_partition) LOOP
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('archimancy.catalog:' || catalog_app, 0));
      END LOOP;
      EXECUTE format($references$
WITH targets AS (
SELECT reference.application, reference.revision, reference.kind, reference.reference_id
FROM archimancy_operation_catalog_references reference
WHERE reference.kind = 'envelope'
AND EXISTS (
SELECT 1 FROM %%I.%%I admission
WHERE admission.command_id = reference.reference_id
AND (CASE WHEN jsonb_typeof(admission.authorization_receipt) = 'string' THEN (admission.authorization_receipt #>> '{}')::jsonb ELSE admission.authorization_receipt END)->>'application' = reference.application
AND (CASE WHEN jsonb_typeof(admission.authorization_receipt) = 'string' THEN (admission.authorization_receipt #>> '{}')::jsonb ELSE admission.authorization_receipt END)->>'catalogRevision' = reference.revision
)
ORDER BY reference.application, reference.revision, reference.kind, reference.reference_id
FOR UPDATE OF reference
)
DELETE FROM archimancy_operation_catalog_references reference USING targets
WHERE reference.application = targets.application AND reference.revision = targets.revision AND reference.kind = targets.kind AND reference.reference_id = targets.reference_id$references$, target_schema, target_partition);
    END IF;
    EXECUTE format('DROP TABLE IF EXISTS %%I.%%I', target_schema, target_partition);
    PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
    RETURN true;
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
    PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
    RETURN false;
  END;
END
$body$;
$definition$, current_schema(), current_schema());
END
$archimancy_bookkeeping_finalize_fn$`;

function guardedLegacyColumnStatement(table: string, columnDefinition: string): string {
  const columnName = columnDefinition.trim().split(/\s+/u)[0] ?? '';
  return `DO $archimancy_legacy_col$
DECLARE
  rel oid := pg_catalog.to_regclass('${table}');
BEGIN
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = '${columnName}' AND NOT attisdropped
  ) THEN
    ALTER TABLE IF EXISTS ${table} ADD COLUMN IF NOT EXISTS ${columnDefinition};
  END IF;
END
$archimancy_legacy_col$`;
}

/**
 * Idempotent DDL for the bookkeeping tables, adopting any older unpartitioned
 * table, followed by the maintenance function and the partitions of yesterday,
 * today and tomorrow. The first maintenance run prepares the coming week. Run
 * by the framework migration as the owner of the tables.
 */
export const applicationCommandBookkeepingPostgresSchemaStatements: readonly string[] = /*#__PURE__*/ (() => Object.freeze([
  ...applicationCommandBookkeepingTables.flatMap(table => (table.legacyColumns ?? [])
    .map(column => guardedLegacyColumnStatement(table.name, column))),
  ...applicationCommandBookkeepingTables.map(adoptLegacyStatement),
  ...applicationCommandBookkeepingTables.flatMap(createParentStatements),
  ...applicationCommandBookkeepingTables.map(relaxPartitionNullabilityStatement),
  ...applicationCommandBookkeepingTables.flatMap(table => table.indexes.map(guardedCreateIndexSql)),
  // Indexes older deployments kept only for row-by-row cleanup or as a second copy of a key.
  ...[
    'archimancy_command_admissions_cleanup_legacy',
    'archimancy_command_inbox_cleanup_legacy',
    'archimancy_event_outbox_cleanup_legacy',
    'archimancy_command_outbox_cleanup_legacy',
    'archimancy_event_outbox_sequence_legacy',
    'archimancy_public_stream_events_sequence_legacy',
    // History is read by model and target, never by command scope.
    'archimancy_model_history_scope',
    'archimancy_model_history_scope_legacy',
    // Outboxes are read by id or as their pending rows (withheld rows are rare, so the relay filters them on the
    // pending index); a lookup by command scope starts from the inbox.
    'archimancy_event_outbox_scope',
    'archimancy_event_outbox_scope_legacy',
    'archimancy_event_outbox_pending',
    'archimancy_event_outbox_pending_ready',
    'archimancy_event_outbox_pending_ready_legacy',
    'archimancy_command_outbox_scope',
    'archimancy_command_outbox_scope_legacy',
    'archimancy_command_outbox_pending_ready',
    'archimancy_command_outbox_pending_ready_legacy',
  ].map(guardedDropIndexSql),
  guardedRelationCreateSql(
    'archimancy_public_stream_retention_floors',
    'CREATE TABLE IF NOT EXISTS archimancy_public_stream_retention_floors (contract_name text NOT NULL, contract_version text NOT NULL, context_digest text NOT NULL, deleted_through bigint NOT NULL CHECK (deleted_through >= 0), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (contract_name, contract_version, context_digest))',
  ),
  guardedRelationCreateSql(
    applicationBookkeepingArchiveReceiptsTable,
    'CREATE TABLE IF NOT EXISTS archimancy_bookkeeping_archive_receipts (table_name text NOT NULL, partition_name text NOT NULL, upper_bound timestamptz NOT NULL, row_count bigint NOT NULL CHECK (row_count >= 0), byte_length bigint NOT NULL CHECK (byte_length >= 0), part_count integer NOT NULL CHECK (part_count >= 0), sha256 text NOT NULL, archive_uri text NOT NULL, format text NOT NULL, archived_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (table_name, partition_name))',
  ),
  maintenanceFunction,
  finalizeDetachedPartitionFunction,
  'REVOKE ALL ON FUNCTION archimancy_maintain_command_bookkeeping(integer, integer, integer, integer, boolean, timestamptz, integer, boolean) FROM PUBLIC',
  'REVOKE ALL ON FUNCTION archimancy_finalize_detached_bookkeeping_partition(text, text) FROM PUBLIC',
  `SELECT archimancy_maintain_command_bookkeeping(${defaultApplicationCommandBookkeepingRetention.replayWindowSeconds}, ${defaultApplicationCommandBookkeepingRetention.auditWindowSeconds}, ${defaultApplicationCommandBookkeepingRetention.publishedOutboxWindowSeconds}, ${defaultApplicationCommandBookkeepingRetention.publicStreamWindowSeconds}, false, now(), 1, false)`,
]))();

/**
 * Creates the public event stream table when it is missing, for a runtime
 * store that writes events before the framework migration has run (a job or
 * signal store on its own database). It changes nothing once the table exists,
 * so a workload role without DDL rights can run it. Rows land in the DEFAULT
 * partition until the framework migration prepares daily partitions.
 */
export const applicationPublicStreamPostgresEnsureStatement = /*#__PURE__*/ (() => {
  const table = applicationCommandBookkeepingTables.find(candidate => candidate.name === 'archimancy_public_stream_events');
  if (!table) throw new Error('archimancy-public-stream-table-missing');
  return `DO $archimancy_public_stream$
BEGIN
  IF to_regclass('${table.name}') IS NULL THEN
    ${rawCreateParentStatements(table).map(statement => `${statement.replace(' IF NOT EXISTS', '')};`).join('\n    ')}
    ${table.indexes.map(statement => `${statement};`).join('\n    ')}
  END IF;
  IF to_regclass('archimancy_public_stream_retention_floors') IS NULL THEN
    CREATE TABLE archimancy_public_stream_retention_floors (contract_name text NOT NULL, contract_version text NOT NULL, context_digest text NOT NULL, deleted_through bigint NOT NULL CHECK (deleted_through >= 0), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (contract_name, contract_version, context_digest));
  END IF;
END
$archimancy_public_stream$`;
})();

/**
 * Builds a statement that inserts a bookkeeping row once by its key and
 * returns the key when the row is new or matches the stored one. The
 * bookkeeping tables are partitioned by time, so their keys are held unique by
 * the caller's transaction lock on the key rather than by an ON CONFLICT index.
 * `ignore` lists columns that may differ between replays, such as delivery
 * times; `envelopeRecordedAt: 'ignore'` compares an envelope without its
 * `recordedAt`; `envelopePayload: 'separate'` stores the envelope without its
 * payload, which the row keeps once in its `payload` column, and compares it
 * the same way (rows stored before carry it in both). Every value is a cast
 * parameter such as `$2::jsonb`.
 */
export function applicationBookkeepingInsertOnceSql(
  table: string,
  key: string,
  values: Readonly<Record<string, string>>,
  options: {
    readonly ignore?: readonly string[];
    readonly envelopeRecordedAt?: 'ignore' | 'compare';
    readonly envelopePayload?: 'stored' | 'separate';
  } = {},
): string {
  const columns = Object.keys(values);
  const ignored = new Set([key, ...(options.ignore ?? [])]);
  const separate = options.envelopePayload === 'separate';
  const stored = (column: string) => column === 'envelope' && separate ? `(${values.envelope} - 'payload')` : values[column];
  const withoutKeys = [...(separate ? ['payload'] : []), ...(options.envelopeRecordedAt === 'ignore' ? ['recordedAt'] : [])];
  const same = columns
    .filter(column => !ignored.has(column))
    .map(column => column === 'envelope' && withoutKeys.length > 0
      ? `existing.envelope${withoutKeys.map(name => ` - '${name}'`).join('')} = ${values.envelope}${withoutKeys.map(name => ` - '${name}'`).join('')}`
      : `existing.${column} IS NOT DISTINCT FROM ${values[column]}`);
  return `WITH stored AS (SELECT ${key} AS key, (${same.length > 0 ? same.join(' AND ') : 'true'}) AS same FROM ${table} existing WHERE existing.${key} = ${values[key]} LIMIT 1),
inserted AS (INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(stored).join(', ')} WHERE NOT EXISTS (SELECT 1 FROM stored) RETURNING ${key} AS key)
SELECT key AS ${key} FROM inserted UNION ALL SELECT key AS ${key} FROM stored WHERE same`;
}

/** The SECURITY DEFINER maintenance function a workload role is granted. */
export const applicationCommandBookkeepingMaintenanceFunction = 'archimancy_maintain_command_bookkeeping';

/** The SECURITY DEFINER function that finalizes and drops an already-detached bookkeeping partition. */
export const applicationCommandBookkeepingFinalizeFunction = 'archimancy_finalize_detached_bookkeeping_partition';

export const applicationCommandBookkeepingReplayWindowEnv = 'ARCHIMANCY_BOOKKEEPING_REPLAY_WINDOW_SECONDS';
export const applicationCommandBookkeepingPublicStreamWindowEnv = 'ARCHIMANCY_BOOKKEEPING_PUBLIC_STREAM_WINDOW_SECONDS';
export const maxApplicationCommandBookkeepingRetentionSeconds = 365 * 24 * 60 * 60;

/** Validates and returns retention windows, each a whole number of seconds of at least one hour. */
export function applicationCommandBookkeepingRetention(
  retention: Partial<ApplicationCommandBookkeepingRetention> = {},
): ApplicationCommandBookkeepingRetention {
  const resolved = { ...defaultApplicationCommandBookkeepingRetention, ...retention };
  for (const [field, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 3600) {
      throw new Error(`archimancy-command-bookkeeping-retention-invalid: ${field} must be a whole number of seconds of at least 3600.`);
    }
  }
  return Object.freeze(resolved);
}

/**
 * Resolves bookkeeping retention windows by applying validated environment overrides
 * (`ARCHIMANCY_BOOKKEEPING_REPLAY_WINDOW_SECONDS`, `ARCHIMANCY_BOOKKEEPING_PUBLIC_STREAM_WINDOW_SECONDS`)
 * on top of `base` (falling back to `defaultApplicationCommandBookkeepingRetention`).
 * Unset or whitespace-only env values are ignored; invalid values fail closed.
 */
export function resolveApplicationCommandBookkeepingRetentionFromEnv(
  base: Partial<ApplicationCommandBookkeepingRetention> = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
): ApplicationCommandBookkeepingRetention {
  const parseWindow = (name: string, field: 'replayWindowSeconds' | 'publicStreamWindowSeconds'): number | undefined => {
    const raw = env[name];
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (trimmed.length === 0) return undefined;
    if (!/^\d+$/u.test(trimmed)) {
      throw new Error(`archimancy-command-bookkeeping-retention-invalid: ${name} (${field}) must be a whole number of seconds between 3600 and ${maxApplicationCommandBookkeepingRetentionSeconds}.`);
    }
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value < 3600 || value > maxApplicationCommandBookkeepingRetentionSeconds) {
      throw new Error(`archimancy-command-bookkeeping-retention-invalid: ${name} (${field}) must be a whole number of seconds between 3600 and ${maxApplicationCommandBookkeepingRetentionSeconds}.`);
    }
    return value;
  };
  const replayOverride = parseWindow(applicationCommandBookkeepingReplayWindowEnv, 'replayWindowSeconds');
  const streamOverride = parseWindow(applicationCommandBookkeepingPublicStreamWindowEnv, 'publicStreamWindowSeconds');
  return applicationCommandBookkeepingRetention({
    ...base,
    ...(replayOverride !== undefined ? { replayWindowSeconds: replayOverride } : {}),
    ...(streamOverride !== undefined ? { publicStreamWindowSeconds: streamOverride } : {}),
  });
}

/**
 * The event outbox's rows joined with the public stream, for readers of the
 * outbox: `FROM ${applicationEventOutboxSourceSql}` with
 * `${applicationEventOutboxEnvelopeSql} AS envelope` and
 * `${applicationEventOutboxPayloadSql} AS payload`. A row whose event is on the
 * public stream stores no envelope or payload and reads them from the stream
 * row; a row with no stream event (a held historical archive) keeps its own.
 * Outbox columns are qualified with `outbox`.
 */
export const applicationEventOutboxSourceSql = 'archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON outbox.envelope IS NULL AND stream.id = outbox.id';
export const applicationEventOutboxEnvelopeSql = "COALESCE(outbox.envelope, stream.envelope || jsonb_build_object('payload', stream.payload))";
export const applicationEventOutboxPayloadSql = 'COALESCE(outbox.payload, stream.payload)';

/**
 * Whether the event outbox row `outbox` is held: an earlier event of its
 * partition is refused and still undelivered. The partition is the row's
 * `partition_key` (by default the model's target key): Kinesis's partition key
 * and the partition token of the NATS and Rivet subjects. Its consumers rely on that
 * order, so a held event waits until the refused one is replayed and delivered
 * or dismissed. It is derived on every read, so an event written to the
 * partition while the refusal stands is held as well, and replaying or
 * dismissing the refusal releases it with no further write.
 */
export const applicationEventOutboxHeldSql = `EXISTS (SELECT 1 FROM archimancy_event_outbox refused
  WHERE refused.partition_key = outbox.partition_key AND refused.published_at IS NULL AND refused.refusal IS NOT NULL
    AND (refused.created_at, refused.id) < (outbox.created_at, outbox.id))`;
