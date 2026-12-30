import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { type ApplicationGraph, type ApplicationModelNode, sameApplicationTransactionalDatabase, validateApplicationNativeMigrationRecoveryContract } from '@archimancy/core';
import { type ApplicationPostgresDrizzleHistory, digestApplicationPostgresDrizzleHistoryDescriptor } from '@archimancy/deployment-contract';
import { applicationAuthorityPostgresSchemaStatements, applicationCommandBookkeepingPostgresSchemaStatements, applicationOperationalObservationPostgresSchemaStatements, applicationRuntimeSecretPostgresSchemaStatements } from '@archimancy/operations';
import { applicationScheduleOccurrencePostgresSchemaStatements } from '@archimancy/runtime-postgres/schedule-occurrence';
import { postgresSearchSchemaStatements } from '@archimancy/runtime/postgres-schema';
import { applicationJobStorePostgresSchemaStatements } from '@archimancy/runtime-postgres/job-store';
import { applicationQueryBatchStorePostgresSchemaStatements } from '@archimancy/runtime-postgres/query-batch';
import { applicationSagaStorePostgresSchemaStatements } from '@archimancy/runtime-postgres/saga-store';
import { applicationScheduleStatePostgresSchemaStatements } from '@archimancy/runtime-postgres/schedule-state';
import { applicationModelChangeLogMigrationStatements } from '@archimancy/archimancy/postgres-runtime-contract';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { frameworkSatelliteHubStatements, satelliteHubModelTables } from '../application-satellites/hub-schema.js';
import { applicationMigrationTransactionPhases } from './transaction-phases.js';

export interface ApplicationMigrationSource {
  readonly key: string;
  readonly sql: string;
  readonly digest: string;
}

export interface ApplicationMigrationSourceSet {
  readonly sources: readonly ApplicationMigrationSource[];
  readonly sourceRoot?: string;
  readonly sourceHistory?: ApplicationPostgresDrizzleHistory;
  /** Existing declared root order, with journal ownership separate from supplemental SQL. */
  readonly orderedSupplemental?: true;
}

/** @internal Exact current table protection from the selected graph, not mapping input. */
export function applicationMigrationNativeTables(graph: ApplicationGraph, providerNodeId: string, authorityName: string) {
  return graph.nodes.flatMap(node => node.kind === 'model' && node.runtime?.nativeRelational
    && sameApplicationTransactionalDatabase(graph, node.database.nodeId, providerNodeId) && (node.runtime.authorityName ?? node.runtime.database) === authorityName
    ? [{ schema: node.runtime.nativeRelational.schema ?? 'public', table: node.runtime.tableName }] : [])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** @internal One fail-closed declaration identity for emission and artifact admission. */
export function applicationMigrationSourceDeclaration(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => key !== 'path' && key !== 'digest' && key !== 'afterFramework' && key !== 'recovery')) {
    throw new Error('Native migration source metadata is invalid.');
  }
  const validateSource = (source: object) => {
    const path = Reflect.get(source, 'path'); const digest = Reflect.get(source, 'digest');
    if (typeof path !== 'string' || !path.trim() || path.includes('\0')) throw new Error('Native migration source path is invalid.');
    if (digest !== undefined && (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest))) {
      throw new Error('Native migration source metadata is invalid.');
    }
  };
  validateSource(value);
  const after = Reflect.get(value, 'afterFramework');
  if (after !== undefined) {
    if (!after || typeof after !== 'object' || Array.isArray(after)
      || Object.keys(after).some(key => key !== 'path' && key !== 'digest')) {
      throw new Error('Native afterFramework migration source metadata is invalid.');
    }
    validateSource(after);
  }
  const recovery = Reflect.get(value, 'recovery');
  if (recovery !== undefined && !validateApplicationNativeMigrationRecoveryContract(recovery)) {
    throw new Error('Native recovery migration source metadata is invalid.');
  }
  const declaration = [Reflect.get(value, 'path'), Reflect.get(value, 'digest') ?? null,
    after === undefined ? null : Reflect.get(after, 'path'), after === undefined ? null : Reflect.get(after, 'digest') ?? null];
  return JSON.stringify(recovery === undefined ? declaration : [...declaration, recovery]);
}

export async function applicationMigrationSources(path: string, entrypoint: string, phase: 'before-framework' | 'after-framework' = 'before-framework'): Promise<readonly ApplicationMigrationSource[]> {
  return (await applicationMigrationSourceSet(path, entrypoint, phase)).sources;
}

export async function applicationMigrationSourceSet(path: string, entrypoint: string, phase: 'before-framework' | 'after-framework' = 'before-framework', journalSources: 'journal-only' | 'declared-root-order' = 'journal-only'): Promise<ApplicationMigrationSourceSet> {
  if (typeof path !== 'string' || !path.trim() || path.includes('\0')) throw new Error('Native migration source path is invalid.');
  const resolved = isAbsolute(path) ? path : resolve(dirname(entrypoint), path);
  let info: Stats;
  try {
    info = await stat(resolved);
  } catch {
    throw new Error(`Native migration artifact ${path} does not exist relative to ${entrypoint}.`);
  }
  if (info.isDirectory()) {
    const journal = await regularFilePresence(join(resolved, 'meta', '_journal.json'));
    if (journal === 'nonregular') {
      throw new Error('Drizzle migration journal is present but is not a regular file.');
    }
    if (journal === 'regular') {
      if (phase !== 'before-framework') throw new Error('Drizzle journal history cannot be used as an afterFramework source.');
      return drizzleMigrationSourceSet(resolved, journalSources);
    }
  }
  const files = info.isDirectory() ? await sqlFiles(resolved) : [resolved];
  if (files.length === 0) throw new Error(`Native migration artifact ${path} contains no .sql files.`);
  const root = info.isDirectory() ? resolved : dirname(resolved);
  const sources = await Promise.all(files.map(async (file) => {
    const key = relative(root, file) || basename(file);
    const sql = await readFile(file, 'utf8');
    if (!key || key.includes('\\') || key.includes('\0') || key.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
      throw new Error('Native migration source history key is invalid.');
    }
    // Preserve ordinary keys/digests byte-for-byte. The same key in a different
    // phase has a different digest, so even an older script rejects applied
    // phase drift through its existing source/preparation conflict guard.
    return { key, sql, digest: sha256(`${phase === 'after-framework' ? 'application-after-framework' : 'application'}\0${key}\0${sql}`) };
  }));
  return Object.freeze({ sources: Object.freeze(sources), ...(info.isDirectory() ? { sourceRoot: resolved } : {}) });
}

async function drizzleMigrationSourceSet(root: string, journalSources: 'journal-only' | 'declared-root-order'): Promise<ApplicationMigrationSourceSet> {
  const journalPath = join(root, 'meta', '_journal.json');
  const journalBytes = await readFile(journalPath, 'utf8');
  let journal: unknown;
  try {
    journal = JSON.parse(journalBytes);
  } catch {
    throw new Error('Drizzle migration journal is not valid JSON.');
  }
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)
    || Reflect.get(journal, 'version') !== '7' || Reflect.get(journal, 'dialect') !== 'postgresql') {
    throw new Error('Drizzle migration journal owner/version is unsupported.');
  }
  const rawEntries: unknown = Reflect.get(journal, 'entries');
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) throw new Error('Drizzle migration journal contains no entries.');
  const sources: ApplicationMigrationSource[] = [];
  const entries: ApplicationPostgresDrizzleHistory['entries'][number][] = [];
  for (const [index, value] of rawEntries.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || !Number.isSafeInteger(Reflect.get(value, 'idx')) || Number(Reflect.get(value, 'idx')) < 0
      || (index > 0 && Number(Reflect.get(value, 'idx')) <= Number(Reflect.get(rawEntries[index - 1], 'idx')))
      || Reflect.get(value, 'version') !== '7'
      || typeof Reflect.get(value, 'breakpoints') !== 'boolean'
      || typeof Reflect.get(value, 'tag') !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(String(Reflect.get(value, 'tag')))
      || !Number.isSafeInteger(Reflect.get(value, 'when')) || Number(Reflect.get(value, 'when')) < 0
      || (index > 0 && Number(Reflect.get(value, 'when')) <= (entries[index - 1]?.createdAt ?? -1))) {
      throw new Error('Drizzle migration journal is ambiguous, duplicated, or reordered.');
    }
    const key = `${String(Reflect.get(value, 'tag'))}.sql`;
    const file = join(root, key);
    if (!(await regularFileOrAbsent(file))) throw new Error(`Drizzle migration source ${key} is missing or not a regular file.`);
    const sql = await readFile(file, 'utf8');
    const digest = sha256(`application\0${key}\0${sql}`);
    const hash = sha256(sql).slice('sha256:'.length);
    sources.push(Object.freeze({ key, sql, digest }));
    entries.push(Object.freeze({ key, digest, hash, createdAt: Number(Reflect.get(value, 'when')),
      breakpoints: Boolean(Reflect.get(value, 'breakpoints')) }));
  }
  const rootSqlEntries = (await readdir(root, { withFileTypes: true }))
    .filter(entry => entry.name.endsWith('.sql'));
  if (rootSqlEntries.some(entry => !entry.isFile())) {
    throw new Error('Drizzle migration directory contains nonregular root SQL; symlinks and directories cannot disappear from source custody.');
  }
  const rootSql = rootSqlEntries.map(entry => entry.name).sort((left, right) => left.localeCompare(right));
  const journalSql = entries.map(entry => entry.key).sort();
  const journalKeys = new Set(journalSql);
  const extra = rootSql.filter(key => !journalKeys.has(key));
  if (extra.length > 0 && journalSources !== 'declared-root-order') {
    throw new Error('Drizzle migration directory contains unjournaled root SQL; ordered pre-framework supplemental sources are not supported by this journal executor. Preserve committed journal and applied source/phase identities. The existing afterFramework lane is appropriate only for deliberately post-framework sources, not an interleaving workaround.');
  }
  if (extra.length > 0) {
    // Reuse the original declaration's lexical root order, but never reorder
    // a genuine Drizzle journal to make an incompatible mixed set appear valid.
    if (JSON.stringify(rootSql.filter(key => journalKeys.has(key))) !== JSON.stringify(entries.map(entry => entry.key))) {
      throw new Error('Mixed migration source order conflicts with the genuine Drizzle journal; source and journal identities must not be reordered.');
    }
    for (const key of extra) {
      if (!key || key.includes('\\') || key.includes('\0')) throw new Error('Native migration source history key is invalid.');
      if (!(await regularFileOrAbsent(join(root, key)))) throw new Error('Supplemental migration source is missing or not a regular file.');
      const sql = await readFile(join(root, key), 'utf8');
      sources.push(Object.freeze({ key, sql, digest: sha256(`application\0${key}\0${sql}`) }));
    }
    sources.sort((left, right) => left.key.localeCompare(right.key));
  }
  const actual = readMigrationFiles({ migrationsFolder: root });
  if (actual.length !== entries.length || actual.some((migration, index) => migration.hash !== entries[index]?.hash
    || migration.folderMillis !== entries[index]?.createdAt)) {
    throw new Error('Drizzle migration reader disagrees with the admitted source journal.');
  }
  const descriptor = {
    // typecast: preserve the journal protocol discriminant in emitted provenance.
    protocol: 'drizzle-orm/postgres-journal-v7' as const,
    // typecast: pin the exact migrator ownership contract, rather than any string.
    owner: 'drizzle-orm/postgres@0.45.2' as const,
    journalDigest: sha256(journalBytes),
    entries: Object.freeze(entries),
  };
  const sourceHistory: ApplicationPostgresDrizzleHistory = Object.freeze({
    ...descriptor,
    descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor(descriptor),
    adoption: Object.freeze({
      // typecast: retain the explicit complete-prefix adoption mode discriminant.
      mode: 'explicit-exact-complete-prefix/v1' as const,
      // typecast: the adoption header identity is fixed by this versioned protocol.
      headerTable: 'archimancy_migration_adoptions' as const,
      // typecast: the adoption source identity is fixed by this versioned protocol.
      sourceTable: 'archimancy_migration_adoption_sources' as const,
    }),
  });
  const result: ApplicationMigrationSourceSet = { sources: Object.freeze(sources), sourceRoot: root, sourceHistory,
    ...(extra.length > 0 ? { orderedSupplemental: true } : {}) };
  return Object.freeze(result);
}

async function regularFileOrAbsent(path: string): Promise<boolean> {
  return await regularFilePresence(path) === 'regular';
}

async function regularFilePresence(path: string): Promise<'absent' | 'regular' | 'nonregular'> {
  try {
    return (await lstat(path)).isFile() ? 'regular' : 'nonregular';
  } catch (error) {
    if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return 'absent';
    throw error;
  }
}

async function sqlFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...await sqlFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.sql')) result.push(path);
  }
  return result;
}

function guardedFrameworkRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = ${quoteLiteral(relationName)}
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_ddl$`;
}

function guardFrameworkDdlStatement(statement: string): string {
  const trimmed = statement.trim().replace(/;+$/u, '');
  const match = /^CREATE\s+(?:TABLE|SEQUENCE|(?:UNIQUE\s+)?INDEX)\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)\b/iu.exec(trimmed);
  if (!match?.[1]) return trimmed;
  return guardedFrameworkRelationSql(match[1], trimmed);
}

/** The `ALTER TABLE` a `guardedAddColumnSql` block runs, so migration relations follow the column it adds. */
const guardedAddColumnStatement = /^DO\s+\$archimancy_add_col\$[\s\S]*?\bTHEN\s+(ALTER\s+TABLE\s+[\s\S]*?);\s*END\s+IF;\s*END\s*\$archimancy_add_col\$;?$/iu;

/**
 * Adds a column to an existing table without `ALTER TABLE` when the column is already there. Its effect is
 * `ALTER TABLE IF EXISTS <table> ADD COLUMN IF NOT EXISTS <definition>`, which `applicationMigrationRelations` follows.
 */
function guardedAddColumnSql(table: string, columnDefinition: string): string {
  const columnName = columnDefinition.trim().split(/\s+/u)[0] ?? '';
  return `DO $archimancy_add_col$
DECLARE
  rel oid := pg_catalog.to_regclass('${table}');
BEGIN
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = '${columnName}' AND NOT attisdropped
  ) THEN
    ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${columnDefinition};
  END IF;
END
$archimancy_add_col$`;
}

function guardedNotifyTriggerSql(triggerName: string, table: string, channel: string, payload: string): string {
  return `DO $archimancy_notify_trg$
DECLARE
  rel oid := pg_catalog.to_regclass('${table}');
BEGIN
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgname = '${triggerName}' AND tgrelid = rel AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER ${triggerName} AFTER INSERT ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION archimancy_notify_channel('${channel}', '${payload}');
  END IF;
END
$archimancy_notify_trg$;`;
}

/** The stream processor store's tables (`@archimancy/archimancy` checks them as `applicationPostgresStreamProcessorTables`). */
const frameworkStreamProcessorStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_stream_processor_checkpoints (
  processor text NOT NULL,
  stream text NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 0),
  lease_owner text,
  lease_fence bigint NOT NULL DEFAULT 0 CHECK (lease_fence >= 0),
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (processor, stream)
)`,
  guardedAddColumnSql('archimancy_stream_processor_checkpoints', 'lease_owner text'),
  guardedAddColumnSql('archimancy_stream_processor_checkpoints', 'lease_fence bigint NOT NULL DEFAULT 0 CHECK (lease_fence >= 0)'),
  guardedAddColumnSql('archimancy_stream_processor_checkpoints', 'lease_expires_at timestamptz'),
  `CREATE TABLE IF NOT EXISTS archimancy_stream_processor_dead_letters (
  processor text NOT NULL,
  stream text NOT NULL,
  event_id text NOT NULL,
  sequence bigint NOT NULL,
  partition_key text NOT NULL,
  recorded_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL,
  error text NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (processor, stream, event_id)
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_stream_processor_batch_groups (
  processor text NOT NULL,
  stream text NOT NULL,
  group_id text NOT NULL,
  first_sequence bigint NOT NULL CHECK (first_sequence >= 0),
  last_sequence bigint NOT NULL CHECK (last_sequence >= first_sequence),
  batches jsonb NOT NULL,
  completed_batch_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (processor, stream),
  UNIQUE (group_id)
)`,
  // v0.7 development builds briefly persisted the otherwise valid batch
  // array as a JSONB string. Restore its exact structured value in place.
  `DO $archimancy_batch_groups_fix$
BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_stream_processor_batch_groups WHERE jsonb_typeof(batches) = 'string') THEN
    UPDATE archimancy_stream_processor_batch_groups
    SET batches = (batches #>> '{}')::jsonb
    WHERE jsonb_typeof(batches) = 'string';
  END IF;
END
$archimancy_batch_groups_fix$`,
];

/** The feed store's tables (`@archimancy/archimancy` checks them as `applicationPostgresFeedTables`). */
export const frameworkFeedStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_feed_controls (
  feed text PRIMARY KEY,
  paused boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  last_failure text,
  last_failure_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_feed_cursors (
  feed text PRIMARY KEY,
  generation bigint NOT NULL CHECK (generation >= 1),
  cursor text,
  phase text NOT NULL CHECK (phase IN ('polling', 'resyncing')),
  resync_cursor text,
  updated_at timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_feed_generations (
  feed text NOT NULL,
  generation bigint NOT NULL CHECK (generation >= 1),
  reason text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (feed, generation)
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_feed_handled (
  feed text NOT NULL,
  generation bigint NOT NULL CHECK (generation >= 1),
  key text NOT NULL,
  digest text NOT NULL,
  handled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (feed, generation, key)
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_feed_handled_retention ON archimancy_feed_handled (feed, generation, handled_at)',
  // A held reset and a pending retirement of older generations (both nullable, so existing rows keep their meaning).
  guardedAddColumnSql('archimancy_feed_cursors', 'reset_reason text'),
  guardedAddColumnSql('archimancy_feed_cursors', 'retire_generation bigint CHECK (retire_generation >= 1)'),
  guardedAddColumnSql('archimancy_feed_cursors', 'retire_cursor text'),
  // A feed's automatic recovery from a source reset (nullable: a feed without `resync.automatic` never writes it).
  guardedAddColumnSql('archimancy_feed_cursors', 'automatic_resync jsonb'),
  // The snapshot position a running resync follows live deltas from (nullable: a snapshot that names no since).
  guardedAddColumnSql('archimancy_feed_cursors', 'resync_since text'),
  // A running resync whose live deltas the source reset finishes from its snapshot alone.
  guardedAddColumnSql('archimancy_feed_cursors', 'resync_deltas_dropped boolean NOT NULL DEFAULT false'),
  // The newest version handled per entity in each generation, for a feed that declares entity and version.
  `CREATE TABLE IF NOT EXISTS archimancy_feed_versions (
  feed text NOT NULL,
  generation bigint NOT NULL CHECK (generation >= 1),
  entity text NOT NULL,
  version bigint NOT NULL,
  PRIMARY KEY (feed, generation, entity)
)`,
];

/** The journalled external HTTP effect table (`@archimancy/archimancy/http-effect-runtime`). */
export const frameworkHttpEffectStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_http_effect_attempts (
  attempt_id text PRIMARY KEY,
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  request_digest text NOT NULL,
  method text NOT NULL,
  url text NOT NULL,
  request_headers jsonb NOT NULL DEFAULT '[]'::jsonb,
  request_body_sha256 text NOT NULL,
  request_body_size_bytes bigint NOT NULL CHECK (request_body_size_bytes >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'indeterminate')),
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  response_status integer,
  response_status_text text,
  response_headers jsonb,
  response_body bytea,
  response_body_sha256 text,
  response_body_size_bytes bigint CHECK (response_body_size_bytes IS NULL OR response_body_size_bytes >= 0),
  tls_peer jsonb,
  remote_address text,
  remote_port integer,
  failure jsonb,
  metadata jsonb,
  UNIQUE (scope, idempotency_key, attempt_number)
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_http_effect_attempts_key_lookup ON archimancy_http_effect_attempts (scope, idempotency_key, attempt_number DESC)',
  'CREATE INDEX IF NOT EXISTS archimancy_http_effect_attempts_started_at ON archimancy_http_effect_attempts (scope, started_at DESC)',
  "CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_pending ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'pending'",
  "CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_completed ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'completed'",
  "CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_indeterminate ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'indeterminate'",
];

/** The provider-neutral durable workflow schedule registry (`@archimancy/archimancy/workflow-runtime`). */
export const frameworkWorkflowScheduleStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_workflow_schedules (
  application_id text NOT NULL,
  contract text NOT NULL,
  schedule_id text NOT NULL,
  expression text NOT NULL,
  revision text NOT NULL,
  fencing_revision bigint,
  enabled boolean NOT NULL,
  input jsonb NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, contract, schedule_id)
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_workflow_schedules_active ON archimancy_workflow_schedules (application_id, contract) WHERE enabled = true',
];

/** The framework schema of one database: its stores, the search tables of each search schema it holds, and its models' policies. */
export function frameworkMigrationSql(models: readonly ApplicationModelNode[], searchSchemas: readonly string[] = []): string {
  // A satellite hub's framework tables, only in the database its graph declares them in.
  const satelliteHub = models.some(model => model.runtime && satelliteHubModelTables.has(model.runtime.tableName));
  const statements = [
    ...applicationAuthorityPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    ...applicationOperationalObservationPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    ...applicationRuntimeSecretPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    // Framework stores that only verify their tables: a workload's own login role needs no CREATE.
    ...[...applicationScheduleStatePostgresSchemaStatements, ...applicationScheduleOccurrencePostgresSchemaStatements,
      ...frameworkStreamProcessorStatements.map(guardFrameworkDdlStatement),
      ...frameworkFeedStatements.map(guardFrameworkDdlStatement),
      ...applicationSagaStorePostgresSchemaStatements.map(guardFrameworkDdlStatement),
      ...applicationJobStorePostgresSchemaStatements.map(guardFrameworkDdlStatement),
      ...applicationQueryBatchStorePostgresSchemaStatements.map(guardFrameworkDdlStatement),
      ...frameworkHttpEffectStatements.map(guardFrameworkDdlStatement),
      ...frameworkWorkflowScheduleStatements.map(guardFrameworkDdlStatement),
      ...searchSchemas.flatMap(schema => postgresSearchSchemaStatements(schema)),
      ...(satelliteHub ? frameworkSatelliteHubStatements.map(guardFrameworkDdlStatement) : [])]
      .map((statement) => `${statement.trimEnd()};`),
    ...applicationCommandBookkeepingPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    `${guardedFrameworkRelationSql('archimancy_model_change_commit_frontier', 'CREATE TABLE IF NOT EXISTS archimancy_model_change_commit_frontier (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), position bigint NOT NULL CHECK (position >= 0))')};`,
    `DO $archimancy_frontier_seed$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM archimancy_model_change_commit_frontier WHERE singleton = true) THEN
    INSERT INTO archimancy_model_change_commit_frontier (singleton, position) VALUES (true, 0) ON CONFLICT (singleton) DO NOTHING;
  END IF;
END
$archimancy_frontier_seed$;`,
    `${guardedFrameworkRelationSql('archimancy_model_changes', "CREATE TABLE IF NOT EXISTS archimancy_model_changes (sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, commit_position bigint, model text NOT NULL, operation text NOT NULL CHECK (operation IN ('insert', 'update', 'delete', 'invalidate', 'reset')), identity jsonb, revision text, context_digest text NOT NULL, changed_fields jsonb, recorded_at timestamptz NOT NULL)")};`,
    `${guardedAddColumnSql('archimancy_model_changes', 'commit_position bigint')};`,
    `${guardedAddColumnSql('archimancy_model_changes', 'shared_copy boolean NOT NULL DEFAULT false')};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_commit_position', 'CREATE UNIQUE INDEX IF NOT EXISTS archimancy_model_changes_commit_position ON archimancy_model_changes (commit_position)')};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_model_commit_position', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_model_commit_position ON archimancy_model_changes (model, commit_position)')};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_model_invalidation', "CREATE INDEX IF NOT EXISTS archimancy_model_changes_model_invalidation ON archimancy_model_changes (model, commit_position DESC) WHERE operation IN ('invalidate', 'reset') AND NOT shared_copy AND (identity IS NULL OR identity = 'null'::jsonb)")};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_commit_position_active', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_commit_position_active ON archimancy_model_changes (commit_position, sequence) WHERE NOT shared_copy')};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_pending_sequence', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_pending_sequence ON archimancy_model_changes (sequence) WHERE commit_position IS NULL')};`,
    `${guardedFrameworkRelationSql('archimancy_model_changes_recorded_at_commit', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_recorded_at_commit ON archimancy_model_changes (recorded_at, commit_position)')};`,
    ...applicationModelChangeLogMigrationStatements(),
    `DO $archimancy_notify_fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema() AND p.proname = 'archimancy_notify_channel'
  ) THEN
    CREATE FUNCTION archimancy_notify_channel() RETURNS pg_catalog.trigger LANGUAGE plpgsql SECURITY INVOKER AS 'BEGIN PERFORM pg_catalog.pg_notify(TG_ARGV[0], COALESCE(TG_ARGV[1], '''')); RETURN NULL; END;';
  END IF;
END
$archimancy_notify_fn$;`,
    guardedNotifyTriggerSql('archimancy_event_outbox_notify', 'archimancy_event_outbox', 'archimancy_outbox_ready', 'events'),
    guardedNotifyTriggerSql('archimancy_command_outbox_notify', 'archimancy_command_outbox', 'archimancy_outbox_ready', 'commands'),
    guardedNotifyTriggerSql('archimancy_public_stream_events_notify', 'archimancy_public_stream_events', 'archimancy_public_stream_ready', ''),
    guardedNotifyTriggerSql('archimancy_model_changes_notify', 'archimancy_model_changes', 'archimancy_model_changes_ready', ''),
  ];
  for (const model of models) {
    const runtime = model.runtime?.nativeRelational;
    const table = model.runtime ? qualifiedIdentifier(model.runtime.tableName, runtime?.schema) : undefined;
    if (!runtime?.access || !table || !model.runtime) continue;
    const accessColumn = runtime.access.column;
    const policy = quoteIdentifier(`archimancy_${model.runtime?.tableName}_${runtime.access.context}`);
    statements.push(`DO $archimancy_rls$
DECLARE
  rel oid := pg_catalog.to_regclass(${quoteLiteral(table)});
BEGIN
  IF rel IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = rel AND (NOT relrowsecurity OR NOT relforcerowsecurity)
  ) THEN
    ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
  END IF;
END
$archimancy_rls$;`);
    statements.push(scopedModelPolicySql(model.runtime.tableName, runtime.schema, accessColumn, runtime.access.setting, policy, table, runtime.access.policies ?? []));
  }
  return statements.join('\n\n');
}

function scopedModelPolicySql(
  tableName: string,
  schema: string | undefined,
  column: string,
  setting: string,
  policy: string,
  table: string,
  policies: readonly {
    readonly name: string;
    readonly as?: 'permissive' | 'restrictive';
    readonly for?: 'all' | 'select' | 'insert' | 'update' | 'delete';
    readonly to?: string;
    readonly using?: string;
    readonly withCheck?: string;
  }[],
): string {
  const predicate = `${quoteIdentifier(column)}::text = current_setting(${quoteLiteral(setting)}, true)`;
  // Preserve PostgreSQL's declared permissive grants and restrictive constraints.
  // Shared SELECT/FOR UPDATE must not weaken writes: separate restrictive write
  // policies and a final-row scope-immutability trigger enforce that boundary.
  const frameworkMode = 'PERMISSIVE';
  // PostgreSQL's policy catalog renders ordinary lowercase identifiers and
  // redundant text casts without quotes. Accept the exact framework predicate
  // and the stricter NULLIF form used by an application-owned migration. Native
  // Drizzle pgPolicy declarations are compared with PostgreSQL's own catalog
  // rendering below; every undeclared table policy still fails closed.
  const columns = /^[a-z_][a-z0-9_]*$/u.test(column)
    ? [column, quoteIdentifier(column)]
    : [quoteIdentifier(column)];
  const predicates = columns.flatMap((name) => [
    `(${name} = current_setting(${quoteLiteral(setting)}::text, true))`,
    `(${name} = NULLIF(current_setting(${quoteLiteral(setting)}::text, true), ''::text))`,
    `(${name}::text = current_setting(${quoteLiteral(setting)}::text, true))`,
    `(${name}::text = NULLIF(current_setting(${quoteLiteral(setting)}::text, true), ''::text))`,
  ]);
  const writeGuards = scopedModelWriteGuardSql(tableName, schema, column, setting, table, predicate, predicates);
  const reservedNames = new Set(writeGuards.policyNames);
  const create = `CREATE POLICY ${policy} ON ${table} AS ${frameworkMode} USING (${predicate}) WITH CHECK (${predicate})`;
  const catalog = `schemaname = ${schema ? quoteLiteral(schema) : 'current_schema()'} AND tablename = ${quoteLiteral(tableName)}`;
  const actualCatalog = `actual.schemaname = ${schema ? quoteLiteral(schema) : 'current_schema()'} AND actual.tablename = ${quoteLiteral(tableName)}`;
  const expectedNames = new Set<string>();
  const supplemental = policies.map((entry) => {
    if (!entry.name || expectedNames.has(entry.name) || reservedNames.has(entry.name)) {
      throw new Error(`Native model ${table} has an empty, duplicate or reserved pgPolicy name.`);
    }
    expectedNames.add(entry.name);
    const temporaryName = `archimancy_expected_${createHash('sha256').update(`${table}\0${entry.name}`).digest('hex').slice(0, 30)}`;
    if (entry.name === temporaryName) throw new Error(`Native model ${table} pgPolicy name is reserved for migration verification.`);
    const probeTable = `pg_temp.${quoteIdentifier(tableName)}`;
    const createExpected = `CREATE POLICY ${quoteIdentifier(temporaryName)} ON ${probeTable}`
      + (entry.as ? ` AS ${entry.as.toUpperCase()}` : '')
      + (entry.for ? ` FOR ${entry.for.toUpperCase()}` : '')
      + (entry.to ? ` TO ${['public', 'current_role', 'current_user', 'session_user'].includes(entry.to) ? entry.to : quoteIdentifier(entry.to)}` : '')
      + (entry.using ? ` USING (${entry.using})` : '')
      + (entry.withCheck ? ` WITH CHECK (${entry.withCheck})` : '');
    return `CREATE TEMP TABLE ${probeTable} (LIKE ${table}) ON COMMIT DROP;
${createExpected};
DO $archimancy_supplemental_policy$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies AS actual
    JOIN pg_policies AS expected
      ON expected.schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = pg_catalog.pg_my_temp_schema())
     AND expected.tablename = ${quoteLiteral(tableName)}
    WHERE ${actualCatalog}
      AND actual.policyname = ${quoteLiteral(entry.name)}
      AND expected.policyname = ${quoteLiteral(temporaryName)}
      AND actual.permissive = expected.permissive
      AND actual.roles = expected.roles
      AND actual.cmd = expected.cmd
      AND actual.qual IS NOT DISTINCT FROM expected.qual
      AND actual.with_check IS NOT DISTINCT FROM expected.with_check
  ) THEN
    RAISE EXCEPTION ${quoteLiteral(`archimancy RLS policy conflict for ${table}: declared pgPolicy ${entry.name} does not match the committed migration`)};
  END IF;
END
$archimancy_supplemental_policy$;
DROP TABLE ${probeTable};`;
  });
  const expectedCount = 1 + policies.length + writeGuards.policyNames.length;
  return `DO $archimancy_scoped_policy$
DECLARE policy_count integer;
DECLARE compatible_count integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE permissive = '${frameworkMode}'
    AND roles = ARRAY['public']::name[] AND cmd = 'ALL'
    AND qual = ANY(ARRAY[${predicates.map(quoteLiteral).join(', ')}]::text[])
    AND with_check = qual)
  INTO policy_count, compatible_count FROM pg_policies WHERE ${catalog};
  IF compatible_count = 0 AND policy_count = ${policies.length} THEN
    EXECUTE ${quoteLiteral(create)};
  ELSIF compatible_count <> 1 THEN
    RAISE EXCEPTION ${quoteLiteral(`archimancy RLS policy conflict for ${table}: expected one exact scoped policy`)};
  END IF;
END
$archimancy_scoped_policy$;
${supplemental.join('\n')}
${writeGuards.sql}
DO $archimancy_scoped_policy_count$
DECLARE policy_count integer;
BEGIN
  SELECT count(*) INTO policy_count FROM pg_policies WHERE ${catalog};
  IF policy_count <> ${expectedCount} THEN
    RAISE EXCEPTION ${quoteLiteral(`archimancy RLS policy conflict for ${table}: undeclared table policy`)};
  END IF;
END
$archimancy_scoped_policy_count$;`;
}

/** Framework-owned write objects never replace an unknown retained object. */
function scopedModelWriteGuardSql(
  tableName: string, schema: string | undefined, column: string, setting: string,
  table: string, predicate: string, predicates: readonly string[],
): { readonly policyNames: readonly string[]; readonly sql: string } {
  const identity = createHash('sha256').update(JSON.stringify([schema ?? null, tableName, column, setting])).digest('hex').slice(0, 32);
  const prefix = `archimancy_scope_${identity}`;
  const namespace = schema ? quoteLiteral(schema) : 'current_schema()';
  const functionName = `${prefix}_immutable`;
  const functionIdentifier = qualifiedIdentifier(functionName, schema);
  const triggerName = `${prefix}_immutable`;
  const body = `BEGIN
  IF NEW.${quoteIdentifier(column)} IS DISTINCT FROM OLD.${quoteIdentifier(column)} THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'archimancy native model scope is immutable';
  END IF;
  RETURN NEW;
END;`;
  const functionCreate = `CREATE FUNCTION ${functionIdentifier}() RETURNS pg_catalog.trigger LANGUAGE plpgsql SECURITY INVOKER AS ${quoteLiteral(body)}`;
  const triggerCreate = `CREATE TRIGGER ${quoteIdentifier(triggerName)} AFTER UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${functionIdentifier}()`;
  const predicateArray = `ARRAY[${predicates.map(quoteLiteral).join(', ')}]::text[]`;
  const entries = [
    { name: `${prefix}_insert`, command: 'INSERT', expression: `WITH CHECK (${predicate})`, catalogMatch: `qual IS NULL AND with_check = ANY(${predicateArray})` },
    // UPDATE visibility is shared for FOR UPDATE; the final owner is constrained.
    { name: `${prefix}_update`, command: 'UPDATE', expression: `USING (true) WITH CHECK (${predicate})`, catalogMatch: `qual = 'true' AND with_check = ANY(${predicateArray})` },
    { name: `${prefix}_delete`, command: 'DELETE', expression: `USING (${predicate})`, catalogMatch: `qual = ANY(${predicateArray}) AND with_check IS NULL` },
  ];
  const probeTable = `pg_temp.${quoteIdentifier(tableName)}`;
  const policySql = entries.map(entry => {
    const expectedName = `archimancy_expected_${createHash('sha256').update(`${table}\0${entry.name}`).digest('hex').slice(0, 30)}`;
    const createOn = (target: string, name: string) => `CREATE POLICY ${quoteIdentifier(name)} ON ${target} AS RESTRICTIVE FOR ${entry.command} ${entry.expression}`;
    return `DO $archimancy_write_policy_create$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = ${namespace}
    AND tablename = ${quoteLiteral(tableName)} AND policyname = ${quoteLiteral(entry.name)}) THEN
    EXECUTE ${quoteLiteral(createOn(table, entry.name))};
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = ${namespace} AND tablename = ${quoteLiteral(tableName)}
      AND policyname = ${quoteLiteral(entry.name)}
      AND permissive = 'RESTRICTIVE' AND roles = ARRAY['public']::name[] AND cmd = ${quoteLiteral(entry.command)}
      AND ${entry.catalogMatch}
  ) THEN
    EXECUTE ${quoteLiteral(`CREATE TEMP TABLE ${probeTable} (LIKE ${table}) ON COMMIT DROP`)};
    EXECUTE ${quoteLiteral(createOn(probeTable, expectedName))};
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies AS actual
      JOIN pg_policies AS expected
        ON expected.schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = pg_catalog.pg_my_temp_schema())
       AND expected.tablename = ${quoteLiteral(tableName)}
      WHERE actual.schemaname = ${namespace} AND actual.tablename = ${quoteLiteral(tableName)}
        AND actual.policyname = ${quoteLiteral(entry.name)} AND expected.policyname = ${quoteLiteral(expectedName)}
        AND actual.permissive = expected.permissive AND actual.roles = expected.roles AND actual.cmd = expected.cmd
        AND actual.qual IS NOT DISTINCT FROM expected.qual AND actual.with_check IS NOT DISTINCT FROM expected.with_check
    ) THEN
      EXECUTE ${quoteLiteral(`DROP TABLE ${probeTable}`)};
      RAISE EXCEPTION ${quoteLiteral(`archimancy RLS write policy conflict for ${table}: ${entry.name}`)};
    END IF;
    EXECUTE ${quoteLiteral(`DROP TABLE ${probeTable}`)};
  END IF;
END
$archimancy_write_policy_create$;`;
  }).join('\n');
  const functionSql = `DO $archimancy_scope_function$
DECLARE existing_count integer;
DECLARE compatible_count integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE p.prorettype = 'pg_catalog.trigger'::regtype
    AND p.proargtypes = ''::oidvector AND p.prokind = 'f' AND NOT p.proretset
    AND NOT p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict
    AND p.provolatile = 'v' AND p.proparallel = 'u' AND p.proconfig IS NULL
    AND l.lanname = 'plpgsql' AND l.lanpltrusted AND p.prosrc = ${quoteLiteral(body)})
  INTO existing_count, compatible_count
  FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_language AS l ON l.oid = p.prolang
  WHERE n.nspname = ${namespace} AND p.proname = ${quoteLiteral(functionName)} AND p.pronargs = 0;
  IF existing_count = 0 THEN
    EXECUTE ${quoteLiteral(functionCreate)};
  ELSIF existing_count <> 1 OR compatible_count <> 1 THEN
    RAISE EXCEPTION ${quoteLiteral(`archimancy RLS scope function conflict for ${table}`)};
  END IF;
END
$archimancy_scope_function$;`;
  const triggerSql = `DO $archimancy_scope_trigger$
DECLARE existing_count integer;
DECLARE compatible_count integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE tgfoid = ${quoteLiteral(`${functionIdentifier}()`)}::regprocedure
    AND tgtype = 17 AND tgenabled = 'O' AND NOT tgisinternal AND tgparentid = 0
    AND tgconstraint = 0 AND tgconstrrelid = 0 AND tgconstrindid = 0
    AND NOT tgdeferrable AND NOT tginitdeferred AND tgnargs = 0 AND octet_length(tgargs) = 0
    AND tgattr = ''::int2vector AND tgqual IS NULL AND tgoldtable IS NULL AND tgnewtable IS NULL)
  INTO existing_count, compatible_count FROM pg_trigger
  WHERE tgrelid = ${quoteLiteral(table)}::regclass AND tgname = ${quoteLiteral(triggerName)};
  IF existing_count = 0 THEN
    EXECUTE ${quoteLiteral(triggerCreate)};
  ELSIF existing_count <> 1 OR compatible_count <> 1 THEN
    RAISE EXCEPTION ${quoteLiteral(`archimancy RLS scope trigger conflict for ${table}`)};
  END IF;
END
$archimancy_scope_trigger$;`;
  return { policyNames: entries.map(entry => entry.name), sql: [policySql, functionSql, triggerSql].join('\n') };
}

/**
 * `retainedAfterFramework` names the afterFramework sources a retained history may
 * already hold when a released framework moves forward; they run in their own phase.
 */
export function psqlMigrationScript(name: string, lockScope: string, application: readonly ApplicationMigrationSource[], framework: string, frameworkDigest: string, afterFramework: readonly ApplicationMigrationSource[] = [], sourceHistory?: ApplicationPostgresDrizzleHistory, orderedSupplemental = false, retainedAfterFramework: readonly ApplicationMigrationSource[] = []): string {
  const sources = [...application, ...afterFramework];
  if (new Set(sources.map(source => source.key)).size !== sources.length) throw new Error('Native migration sources have duplicate or cross-phase history keys.');
  if (sourceHistory) {
    const journalKeys = new Set(sourceHistory.entries.map(source => source.key));
    const journalSources = orderedSupplemental ? application.filter(source => journalKeys.has(source.key)) : application;
    const supplemental = orderedSupplemental ? application.filter(source => !journalKeys.has(source.key)) : [];
    if (afterFramework.length > 0 || journalSources.length !== sourceHistory.entries.length
      || journalSources.some((source, index) => source.key !== sourceHistory.entries[index]?.key
        || source.digest !== sourceHistory.entries[index]?.digest)) {
      throw new Error('Retained Drizzle history differs from the complete application source set.');
    }
    return `\\set ON_ERROR_STOP on
SELECT pg_advisory_lock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
${applicationMigrationHistorySql()}
${applicationMigrationAdoptionHistorySql()}
${applicationMigrationAdoptionVerificationSql(lockScope, sourceHistory, supplemental, frameworkDigest, retainedAfterFramework)}

SELECT EXISTS (SELECT 1 FROM archimancy_migration_history WHERE digest = ${quoteLiteral(frameworkDigest)}) AS archimancy_framework_applied \\gset
\\if :archimancy_framework_applied
\\echo 'archimancy framework migration already applied ${frameworkDigest}'
\\else
BEGIN;
${applicationFrameworkLineageVerificationSql()}
${framework}
${applicationRetainedFrameworkMigrationReceiptSql(name, frameworkDigest)}
COMMIT;
\\endif
SELECT pg_advisory_unlock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
`;
  }
  const steps = applicationMigrationSteps(name, application);
  const afterSteps = applicationMigrationSteps(name, afterFramework);
  return `\\set ON_ERROR_STOP on
SELECT pg_advisory_lock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
${applicationMigrationHistorySql()}

${steps}

SELECT EXISTS (SELECT 1 FROM archimancy_migration_history WHERE digest = ${quoteLiteral(frameworkDigest)}) AS archimancy_framework_applied \\gset
\\if :archimancy_framework_applied
\\echo 'archimancy framework migration already applied ${frameworkDigest}'
\\else
BEGIN;
${framework}
${applicationFrameworkMigrationReceiptSql(name, frameworkDigest)}
COMMIT;
\\endif
${afterFramework.length > 0 ? `\n-- after-framework application migrations\n${afterSteps}\n` : ''}SELECT pg_advisory_unlock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
`;
}

function applicationMigrationSteps(name: string, migrations: readonly ApplicationMigrationSource[]): string {
  return migrations.map((migration) => {
    const phases = applicationMigrationTransactionPhases(migration.sql);
    const preparationSteps = phases.preparations.map((sql, index) => {
      const key = JSON.stringify([migration.key, index]);
      const digest = sha256(`application-preparation\0${migration.digest}\0${index}\0${sql}`);
      return `SELECT EXISTS (
  SELECT 1 FROM archimancy_migration_history
  WHERE migration_kind = 'application-preparation' AND migration_key = ${quoteLiteral(key)} AND digest = ${quoteLiteral(digest)}
) AS archimancy_preparation_applied \\gset
\\if :archimancy_preparation_applied
\\echo 'archimancy migration preparation already applied ${index}'
\\else
BEGIN;
${sql}
INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest)
VALUES (${quoteLiteral(digest)}, ${quoteLiteral(name)}, 'application-preparation', ${quoteLiteral(key)}, ${quoteLiteral(migration.key)}, ${quoteLiteral(migration.digest)});
COMMIT;
\\endif`;
    }).join('\n\n');
    return `-- application-migration: ${migration.key}
SELECT EXISTS (
  SELECT 1 FROM archimancy_migration_history
  WHERE migration_kind = 'application' AND migration_key = ${quoteLiteral(migration.key)} AND digest = ${quoteLiteral(migration.digest)}
) AS archimancy_file_applied,
EXISTS (
  SELECT 1 FROM archimancy_migration_history
  WHERE (migration_kind = 'application' AND migration_key = ${quoteLiteral(migration.key)} AND digest <> ${quoteLiteral(migration.digest)})
     OR (migration_kind = 'application-preparation' AND source_key = ${quoteLiteral(migration.key)} AND source_digest IS DISTINCT FROM ${quoteLiteral(migration.digest)})
) AS archimancy_file_conflict \\gset
\\if :archimancy_file_conflict
DO $archimancy_migration_conflict$
BEGIN
  RAISE EXCEPTION USING MESSAGE = ${quoteLiteral(`archimancy-migration conflict: committed migration ${migration.key} changed after it was applied`)};
END
$archimancy_migration_conflict$;
\\endif
\\if :archimancy_file_applied
\\echo 'archimancy application migration already applied ${migration.key} ${migration.digest}'
\\else
${preparationSteps}
BEGIN;
${phases.remaining}
${applicationMigrationReceiptSql(name, migration)}
COMMIT;
\\endif`;
  }).join('\n\n');
}

/**
 * One ordered migration step for a store that runs SQL in-process (an embedded
 * PGlite) instead of through psql: one transaction, identified by kind and key.
 * Application and preparation steps are fixed once applied; the framework step
 * is re-applied when its digest changes, as the psql script does.
 */
export interface ApplicationMigrationStep {
  readonly kind: 'application-preparation' | 'application' | 'framework';
  readonly key: string;
  readonly digest: string;
  readonly sql: string;
}

/**
 * The steps `psqlMigrationScript` runs, in the same order and with the same
 * history keys and digests, as data: each source's preparations, then its
 * remaining statements, then the framework schema, then after-framework sources.
 */
export function applicationMigrationStepList(application: readonly ApplicationMigrationSource[], framework: string, frameworkDigest: string, afterFramework: readonly ApplicationMigrationSource[] = []): readonly ApplicationMigrationStep[] {
  const sources = [...application, ...afterFramework];
  if (new Set(sources.map(source => source.key)).size !== sources.length) throw new Error('Native migration sources have duplicate or cross-phase history keys.');
  const stepsOf = (migration: ApplicationMigrationSource): ApplicationMigrationStep[] => {
    const phases = applicationMigrationTransactionPhases(migration.sql);
    return [
      ...phases.preparations.map((sql, index) => ({
        kind: 'application-preparation' as const,
        key: JSON.stringify([migration.key, index]),
        digest: sha256(`application-preparation\0${migration.digest}\0${index}\0${sql}`),
        sql,
      })),
      { kind: 'application' as const, key: migration.key, digest: migration.digest, sql: phases.remaining },
    ];
  };
  return Object.freeze([
    ...application.flatMap(stepsOf),
    { kind: 'framework' as const, key: frameworkDigest, digest: frameworkDigest, sql: framework },
    ...afterFramework.flatMap(stepsOf),
  ].map(step => Object.freeze(step)));
}

/** @internal Same preparation identity algebra as the existing emitted SQL. */
export function applicationMigrationSourcePreparationDigests(source: ApplicationMigrationSource): readonly string[] {
  return applicationMigrationTransactionPhases(source.sql).preparations.map((sql, index) =>
    sha256(`application-preparation\0${source.digest}\0${index}\0${sql}`));
}

/**
 * @internal One exact supplemental phase, guarded by its genuine source predecessors.
 * A source appended after an adoption also runs after the framework and any
 * afterFramework sources; their history is admitted only under that adoption.
 */
export function psqlRetainedSupplementalScript(name: string, lockScope: string, source: ApplicationMigrationSource,
  history: ApplicationPostgresDrizzleHistory, prefixLength: number, preceding: readonly ApplicationMigrationSource[],
  frameworkDigest?: string, afterFramework: readonly ApplicationMigrationSource[] = []): string {
  return `\\set ON_ERROR_STOP on
SELECT pg_advisory_lock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
${applicationMigrationHistorySql()}
${applicationMigrationDrizzlePrefixVerificationSql(history, prefixLength)}
${frameworkDigest ? `${applicationMigrationAdoptedCustodySql(lockScope, afterFramework)}\n` : ''}${applicationMigrationNativeHistoryVerificationSql([...preceding, source, ...afterFramework], preceding, frameworkDigest)}
${applicationMigrationSteps(name, [source])}
SELECT pg_advisory_unlock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
`;
}

function applicationMigrationDrizzlePrefixVerificationSql(history: ApplicationPostgresDrizzleHistory, prefixLength: number): string {
  const entries = history.entries.slice(0, prefixLength).map((entry, index) => `(${index}, ${quoteLiteral(entry.hash)}, ${entry.createdAt})`);
  const expected = entries.length > 0 ? `VALUES ${entries.join(',\n      ')}` : 'SELECT NULL::bigint, NULL::text, NULL::bigint WHERE false';
  return `DO $archimancy_drizzle_prefix$ BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    ${prefixLength === 0 ? 'RETURN;' : "RAISE EXCEPTION 'archimancy retained migration: genuine Drizzle prefix is absent';"}
  END IF;
  IF EXISTS (
    WITH expected(position, hash, created_at) AS (${expected}), actual AS (
      SELECT row_number() OVER (ORDER BY id) - 1 AS position, hash, created_at::bigint AS created_at FROM drizzle.__drizzle_migrations
    ) SELECT 1 FROM expected FULL OUTER JOIN actual USING (position)
      WHERE expected.hash IS DISTINCT FROM actual.hash OR expected.created_at IS DISTINCT FROM actual.created_at
  ) THEN RAISE EXCEPTION 'archimancy retained migration: supplemental phase crossed its genuine Drizzle prefix'; END IF;
END $archimancy_drizzle_prefix$;`;
}

/** Framework or afterFramework history may precede a source only once an adoption records custody. */
function applicationMigrationAdoptedCustodySql(lockScope: string, afterFramework: readonly ApplicationMigrationSource[]): string {
  const afterKeys = afterFramework.map(source => quoteLiteral(source.key));
  // Nested statements: PL/pgSQL plans each one when it first runs, so the
  // adoption table is read only once framework history shows it must exist.
  return `DO $archimancy_adopted_custody$ BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_migration_history WHERE migration_kind = 'framework'${afterKeys.length > 0
    ? `\n      OR (migration_kind = 'application' AND migration_key IN (${afterKeys.join(', ')}))
      OR (migration_kind = 'application-preparation' AND source_key IN (${afterKeys.join(', ')}))` : ''}) THEN
    IF to_regclass('public.archimancy_migration_adoptions') IS NULL THEN
      RAISE EXCEPTION 'archimancy retained migration: framework history precedes retained-source adoption';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.archimancy_migration_adoptions WHERE lock_scope = ${quoteLiteral(lockScope)}) THEN
      RAISE EXCEPTION 'archimancy retained migration: framework history precedes retained-source adoption';
    END IF;
  END IF;
END $archimancy_adopted_custody$;`;
}

function applicationMigrationNativeHistoryVerificationSql(allowed: readonly ApplicationMigrationSource[], required: readonly ApplicationMigrationSource[], frameworkDigest?: string): string {
  const sourceValues = allowed.map(source => `(${quoteLiteral(source.key)}, ${quoteLiteral(source.digest)})`);
  const expectedSources = sourceValues.length > 0 ? `VALUES ${sourceValues.join(', ')}` : 'SELECT NULL::text, NULL::text WHERE false';
  const preparations = allowed.flatMap(source => applicationMigrationSourcePreparationDigests(source).map((digest, index) =>
    `(${quoteLiteral(JSON.stringify([source.key, index]))}, ${quoteLiteral(digest)}, ${quoteLiteral(source.key)}, ${quoteLiteral(source.digest)})`));
  const expectedPreparations = preparations.length > 0 ? `VALUES ${preparations.join(', ')}` : 'SELECT NULL::text, NULL::text, NULL::text, NULL::text WHERE false';
  const requiredRows = required.map(source => `NOT EXISTS (SELECT 1 FROM archimancy_migration_history WHERE migration_kind = 'application' AND migration_key = ${quoteLiteral(source.key)} AND digest = ${quoteLiteral(source.digest)})`);
  return `DO $archimancy_source_history$ BEGIN
  IF EXISTS (
    WITH expected(source_key, digest) AS (${expectedSources})
    SELECT 1 FROM archimancy_migration_history actual LEFT JOIN expected ON actual.migration_key = expected.source_key
    WHERE actual.migration_kind = 'application' AND (expected.source_key IS NULL OR actual.digest <> expected.digest)
  ) OR EXISTS (
    WITH expected(migration_key, digest, source_key, source_digest) AS (${expectedPreparations})
    SELECT 1 FROM archimancy_migration_history actual LEFT JOIN expected USING (migration_key)
    WHERE actual.migration_kind = 'application-preparation' AND (expected.migration_key IS NULL
      OR actual.digest <> expected.digest OR actual.source_key IS DISTINCT FROM expected.source_key
      OR actual.source_digest IS DISTINCT FROM expected.source_digest)
  ) OR EXISTS (
    WITH expected(migration_key, digest, source_key, source_digest) AS (${expectedPreparations})
    SELECT 1 FROM expected WHERE EXISTS (SELECT 1 FROM archimancy_migration_history completed
      WHERE completed.migration_kind = 'application' AND completed.migration_key = expected.source_key)
      AND NOT EXISTS (SELECT 1 FROM archimancy_migration_history actual WHERE actual.migration_kind = 'application-preparation'
        AND actual.migration_key = expected.migration_key AND actual.digest = expected.digest)
  ) OR EXISTS (SELECT 1 FROM archimancy_migration_history WHERE migration_kind NOT IN ('application', 'application-preparation'${frameworkDigest ? ", 'framework'" : ''}))
  ${frameworkDigest ? "OR EXISTS (SELECT 1 FROM archimancy_migration_history WHERE migration_kind = 'framework' AND migration_key IS DISTINCT FROM digest)" : ''}
  ${requiredRows.length > 0 ? `OR ${requiredRows.join('\n  OR ')}` : ''}
  THEN RAISE EXCEPTION 'archimancy retained migration: native source history is unknown, changed, or precedes its dependencies'; END IF;
END $archimancy_source_history$;`;
}

export function psqlRetainedAfterFrameworkScript(
  name: string,
  lockScope: string,
  frameworkDigest: string,
  afterFramework: readonly ApplicationMigrationSource[],
): string {
  if (afterFramework.length === 0) throw new Error('Retained afterFramework execution requires at least one source.');
  return `\\set ON_ERROR_STOP on
SELECT pg_advisory_lock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
${applicationMigrationHistorySql()}
DO $archimancy_retained_after_framework$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM archimancy_migration_history
    WHERE migration_kind = 'framework' AND migration_key = ${quoteLiteral(frameworkDigest)} AND digest = ${quoteLiteral(frameworkDigest)}
  ) THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: framework history must precede afterFramework SQL';
  END IF;
END
$archimancy_retained_after_framework$;
${applicationMigrationSteps(name, afterFramework)}
SELECT pg_advisory_unlock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
`;
}

export function psqlRetainedDrizzleAdoptionScript(
  name: string,
  lockScope: string,
  sourceHistory: ApplicationPostgresDrizzleHistory,
  supplemental: readonly ApplicationMigrationSource[] = [],
  frameworkDigest?: string,
  afterFramework: readonly ApplicationMigrationSource[] = [],
): string {
  const expected = sourceHistory.entries.map((entry, index) =>
    `(${index}, ${quoteLiteral(entry.hash)}, ${entry.createdAt})`).join(',\n    ');
  const sourceValues = sourceHistory.entries.map((entry, index) =>
    `(${quoteLiteral(lockScope)}, ${index}, ${quoteLiteral(entry.key)}, ${quoteLiteral(entry.digest)}, ${quoteLiteral(entry.hash)}, ${entry.createdAt})`).join(',\n  ');
  return `\\set ON_ERROR_STOP on
SELECT pg_advisory_lock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
${applicationMigrationHistorySql()}
${applicationMigrationAdoptionHistorySql()}
BEGIN;
DO $archimancy_drizzle_ledger$
BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: Drizzle ledger is absent';
  END IF;
  IF EXISTS (
    WITH expected(position, hash, created_at) AS (VALUES
      ${expected}
    ), actual AS (
      SELECT row_number() OVER (ORDER BY id) - 1 AS position, hash, created_at::bigint AS created_at
      FROM drizzle.__drizzle_migrations
    )
    SELECT 1 FROM expected FULL OUTER JOIN actual USING (position)
    WHERE expected.hash IS DISTINCT FROM actual.hash
       OR expected.created_at IS DISTINCT FROM actual.created_at
  ) THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: Drizzle ledger is not the exact complete admitted history';
  END IF;
  ${supplemental.length === 0 ? `IF NOT EXISTS (SELECT 1 FROM archimancy_migration_adoptions WHERE lock_scope = ${quoteLiteral(lockScope)})
     AND EXISTS (SELECT 1 FROM archimancy_migration_history) THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: unknown native history prevents adoption';
  END IF;` : ''}
END
$archimancy_drizzle_ledger$;
${applicationMigrationAdoptionPrefixSql(lockScope, sourceHistory)}${supplemental.length > 0 ? `
${applicationMigrationAdoptedCustodySql(lockScope, afterFramework)}
${applicationMigrationNativeHistoryVerificationSql([...supplemental, ...afterFramework], supplemental, frameworkDigest)}` : ''}
INSERT INTO archimancy_migration_adoptions
  (lock_scope, descriptor_digest, protocol, owner, journal_digest, source_count, name)
VALUES
  (${quoteLiteral(lockScope)}, ${quoteLiteral(sourceHistory.descriptorDigest)}, ${quoteLiteral(sourceHistory.protocol)},
   ${quoteLiteral(sourceHistory.owner)}, ${quoteLiteral(sourceHistory.journalDigest)}, ${sourceHistory.entries.length}, ${quoteLiteral(name)})
ON CONFLICT (lock_scope) DO NOTHING;
INSERT INTO archimancy_migration_adoption_sources
  (lock_scope, source_index, source_key, source_digest, source_hash, source_created_at)
VALUES
  ${sourceValues}
ON CONFLICT (lock_scope, source_index) DO NOTHING;
-- Advance an exact adopted prefix (verified above) to the complete admitted history.
UPDATE archimancy_migration_adoptions
SET descriptor_digest = ${quoteLiteral(sourceHistory.descriptorDigest)}, journal_digest = ${quoteLiteral(sourceHistory.journalDigest)},
  source_count = ${sourceHistory.entries.length}, name = ${quoteLiteral(name)}
WHERE lock_scope = ${quoteLiteral(lockScope)} AND source_count < ${sourceHistory.entries.length};
${applicationMigrationAdoptionVerificationSql(lockScope, sourceHistory, supplemental, frameworkDigest, afterFramework)}
COMMIT;
SELECT pg_advisory_unlock(hashtextextended(${quoteLiteral(`archimancy:migration:${lockScope}`)}, 0));
`;
}

/** @internal Exact existing history schema, also used by owning transaction diagnostics. */
export function applicationMigrationHistorySql(): string {
  return `CREATE TABLE IF NOT EXISTS archimancy_migration_history (
  digest text PRIMARY KEY,
  name text NOT NULL,
  migration_kind text NOT NULL DEFAULT 'legacy',
  migration_key text,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE archimancy_migration_history ADD COLUMN IF NOT EXISTS migration_kind text NOT NULL DEFAULT 'legacy';
ALTER TABLE archimancy_migration_history ADD COLUMN IF NOT EXISTS migration_key text;
ALTER TABLE archimancy_migration_history ADD COLUMN IF NOT EXISTS source_key text;
ALTER TABLE archimancy_migration_history ADD COLUMN IF NOT EXISTS source_digest text;
CREATE UNIQUE INDEX IF NOT EXISTS archimancy_migration_preparation_key
ON archimancy_migration_history (migration_key) WHERE migration_kind = 'application-preparation';
CREATE UNIQUE INDEX IF NOT EXISTS archimancy_application_migration_key
ON archimancy_migration_history (migration_key) WHERE migration_kind = 'application';
`.trimEnd();
}

/** @internal Durable source-ledger translation, separate from native receipts. */
export function applicationMigrationAdoptionHistorySql(): string {
  return `CREATE TABLE IF NOT EXISTS archimancy_migration_adoptions (
  lock_scope text PRIMARY KEY,
  descriptor_digest text NOT NULL,
  protocol text NOT NULL,
  owner text NOT NULL,
  journal_digest text NOT NULL,
  source_count integer NOT NULL CHECK (source_count > 0),
  name text NOT NULL,
  adopted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS archimancy_migration_adoption_sources (
  lock_scope text NOT NULL REFERENCES archimancy_migration_adoptions(lock_scope) ON DELETE RESTRICT,
  source_index integer NOT NULL CHECK (source_index >= 0),
  source_key text NOT NULL,
  source_digest text NOT NULL,
  source_hash text NOT NULL,
  source_created_at bigint NOT NULL CHECK (source_created_at >= 0),
  PRIMARY KEY (lock_scope, source_index),
  UNIQUE (lock_scope, source_key)
);`.trimEnd();
}

function applicationMigrationAdoptionVerificationSql(
  lockScope: string,
  sourceHistory: ApplicationPostgresDrizzleHistory,
  supplemental: readonly ApplicationMigrationSource[] = [],
  frameworkDigest?: string,
  afterFramework: readonly ApplicationMigrationSource[] = [],
): string {
  const entries = sourceHistory.entries.map((entry, index) =>
    `(${index}, ${quoteLiteral(entry.key)}, ${quoteLiteral(entry.digest)}, ${quoteLiteral(entry.hash)}, ${entry.createdAt})`).join(',\n      ');
  return `DO $archimancy_adoption_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM archimancy_migration_adoptions
    WHERE lock_scope = ${quoteLiteral(lockScope)}
      AND descriptor_digest = ${quoteLiteral(sourceHistory.descriptorDigest)}
      AND protocol = ${quoteLiteral(sourceHistory.protocol)}
      AND owner = ${quoteLiteral(sourceHistory.owner)}
      AND journal_digest = ${quoteLiteral(sourceHistory.journalDigest)}
      AND source_count = ${sourceHistory.entries.length}
  ) OR EXISTS (
    WITH expected(source_index, source_key, source_digest, source_hash, source_created_at) AS (VALUES
      ${entries}
    ), actual AS (
      SELECT source_index, source_key, source_digest, source_hash, source_created_at
      FROM archimancy_migration_adoption_sources
      WHERE lock_scope = ${quoteLiteral(lockScope)}
    )
    SELECT 1 FROM expected FULL OUTER JOIN actual USING (source_index)
    WHERE expected.source_key IS DISTINCT FROM actual.source_key
       OR expected.source_digest IS DISTINCT FROM actual.source_digest
       OR expected.source_hash IS DISTINCT FROM actual.source_hash
       OR expected.source_created_at IS DISTINCT FROM actual.source_created_at
  )${supplemental.length === 0 && afterFramework.length === 0 ? ` OR EXISTS (
    SELECT 1 FROM archimancy_migration_history
    WHERE migration_kind <> 'framework'
  )` : ''} THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: adoption provenance is missing, changed, or mixed with native source history';
  END IF;
END
$archimancy_adoption_guard$;${supplemental.length > 0 || afterFramework.length > 0
    ? `\n${applicationMigrationNativeHistoryVerificationSql([...supplemental, ...afterFramework], supplemental, frameworkDigest)}` : ''}`;
}

/** An existing adoption may only be the exact prefix of the history about to be recorded. */
function applicationMigrationAdoptionPrefixSql(lockScope: string, sourceHistory: ApplicationPostgresDrizzleHistory): string {
  const entries = sourceHistory.entries.map((entry, index) =>
    `(${index}, ${quoteLiteral(entry.key)}, ${quoteLiteral(entry.digest)}, ${quoteLiteral(entry.hash)}, ${entry.createdAt})`).join(',\n      ');
  return `DO $archimancy_adoption_prefix$
BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_migration_adoptions WHERE lock_scope = ${quoteLiteral(lockScope)}) AND (
    NOT EXISTS (
      SELECT 1 FROM archimancy_migration_adoptions header
      WHERE header.lock_scope = ${quoteLiteral(lockScope)}
        AND header.protocol = ${quoteLiteral(sourceHistory.protocol)}
        AND header.owner = ${quoteLiteral(sourceHistory.owner)}
        AND header.source_count <= ${sourceHistory.entries.length}
        AND header.source_count = (SELECT count(*) FROM archimancy_migration_adoption_sources
          WHERE lock_scope = ${quoteLiteral(lockScope)})
    ) OR EXISTS (
      WITH expected(source_index, source_key, source_digest, source_hash, source_created_at) AS (VALUES
        ${entries}
      )
      SELECT 1 FROM archimancy_migration_adoption_sources actual LEFT JOIN expected USING (source_index)
      WHERE actual.lock_scope = ${quoteLiteral(lockScope)}
        AND (expected.source_key IS DISTINCT FROM actual.source_key
          OR expected.source_digest IS DISTINCT FROM actual.source_digest
          OR expected.source_hash IS DISTINCT FROM actual.source_hash
          OR expected.source_created_at IS DISTINCT FROM actual.source_created_at)
    ) OR EXISTS (
      SELECT 1 FROM archimancy_migration_adoption_sources
      WHERE lock_scope = ${quoteLiteral(lockScope)}
        AND source_index >= (SELECT source_count FROM archimancy_migration_adoptions WHERE lock_scope = ${quoteLiteral(lockScope)})
    )
  ) THEN
    RAISE EXCEPTION USING MESSAGE = 'archimancy retained migration: existing adoption is not an exact prefix of the admitted history';
  END IF;
END
$archimancy_adoption_prefix$;`;
}

/** @internal Real current source receipt; never a historical command/admission substitute. */
export function applicationMigrationReceiptSql(name: string, migration: ApplicationMigrationSource): string {
  return `INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key)
VALUES (${quoteLiteral(migration.digest)}, ${quoteLiteral(name)}, 'application', ${quoteLiteral(migration.key)});`;
}

/**
 * Framework receipts in a retained history form one forward lineage: each names
 * the framework digest it moved from. The planner verifies the whole lineage;
 * this guard refuses to extend a forked or edited one.
 */
function applicationFrameworkLineageVerificationSql(): string {
  return `DO $archimancy_framework_lineage$ BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_migration_history WHERE migration_kind = 'framework' AND migration_key IS DISTINCT FROM digest)
    OR (SELECT count(*) FROM archimancy_migration_history head WHERE head.migration_kind = 'framework'
      AND NOT EXISTS (SELECT 1 FROM archimancy_migration_history successor
        WHERE successor.migration_kind = 'framework' AND successor.source_digest = head.digest)) > 1 THEN
    RAISE EXCEPTION 'archimancy retained migration: framework history is not one recorded lineage';
  END IF;
END $archimancy_framework_lineage$;`;
}

/** Retained framework receipt, recording the applied framework digest it moved from. */
function applicationRetainedFrameworkMigrationReceiptSql(name: string, frameworkDigest: string): string {
  return `INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_digest)
SELECT ${quoteLiteral(frameworkDigest)}, ${quoteLiteral(name)}, 'framework', ${quoteLiteral(frameworkDigest)},
  (SELECT head.digest FROM archimancy_migration_history head WHERE head.migration_kind = 'framework'
    AND NOT EXISTS (SELECT 1 FROM archimancy_migration_history successor
      WHERE successor.migration_kind = 'framework' AND successor.source_digest = head.digest));`;
}

/** @internal Exact receipt for framework SQL completed in the same transaction. */
export function applicationFrameworkMigrationReceiptSql(name: string, frameworkDigest: string): string {
  return `INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key)
VALUES (${quoteLiteral(frameworkDigest)}, ${quoteLiteral(name)}, 'framework', ${quoteLiteral(frameworkDigest)});`;
}

/** A relation a migration set leaves, with its columns when a `CREATE TABLE` column list states them. */
export interface ApplicationMigrationRelation {
  /** Column name to whether it ends `NOT NULL`; absent for a view or a table created without a column list. */
  readonly columns?: ReadonlyMap<string, { readonly notNull: boolean }>;
}

/**
 * The relations a migration set leaves, recognized from its SQL text and never
 * executed: `CREATE TABLE` (with its column list), `CREATE [MATERIALIZED] VIEW`,
 * and `ALTER TABLE` renames, `ADD`/`DROP`/`RENAME COLUMN` and `SET`/`DROP NOT NULL`,
 * applied in order; `DROP TABLE` removes one. Each key is `schema.name`; an
 * unqualified name is `*.name`, since its schema depends on the search path.
 * Unquoted identifiers fold to lower case.
 */
export function applicationMigrationRelations(sources: readonly Pick<ApplicationMigrationSource, 'sql'>[]): ReadonlyMap<string, ApplicationMigrationRelation> {
  const name = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
  const qualified = String.raw`(${name})(?:\s*\.\s*(${name}))?`;
  const created = new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMPORARY\s+|TEMP\s+)|UNLOGGED\s+)?(TABLE|(?:MATERIALIZED\s+)?VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?${qualified}\s*([\s\S]*)$`, 'iu');
  const altered = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${qualified}\s+([\s\S]*)$`, 'iu');
  const dropped = /^DROP\s+(?:TABLE|(?:MATERIALIZED\s+)?VIEW)\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?$/iu;
  const qualifiedOnly = new RegExp(`^${qualified}$`, 'u');
  const identifier = (value: string) => value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value.toLowerCase();
  const key = (first: string, second: string | undefined) => second ? `${identifier(first)}.${identifier(second)}` : `*.${identifier(first)}`;
  const relations = new Map<string, { columns?: Map<string, { notNull: boolean }> }>();
  const find = (relation: string) => relations.get(relation)
    ?? (relation.startsWith('*.') ? [...relations.entries()].find(([candidate]) => candidate.endsWith(relation.slice(1)))?.[1] : relations.get(`*.${relation.split('.').slice(1).join('.')}`));
  const leadingName = new RegExp(String.raw`^(${name})\s*`, 'u');
  const column = (definition: string) => {
    const match = leadingName.exec(definition);
    if (!match?.[1]) return undefined;
    const rest = definition.slice(match[0].length);
    return { name: identifier(match[1]), notNull: /\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b/iu.test(rest) };
  };
  for (const { sql } of sources) {
    for (const source of sqlStatements(sql)) {
      const statement = guardedAddColumnStatement.exec(source.trim())?.[1] ?? source;
      const create = created.exec(statement);
      if (create?.[1] && create[2]) {
        const relation = key(create[2], create[3]);
        if (/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/iu.test(statement) && find(relation)) continue;
        const body = create[1].toUpperCase() === 'TABLE' && create[4]?.startsWith('(') ? parenthesized(create[4]) : undefined;
        if (body === undefined) { relations.set(relation, {}); continue; }
        const columns = new Map<string, { notNull: boolean }>();
        let copied = false;
        for (const item of topLevelItems(body)) {
          // `LIKE other` copies columns this recognizer does not follow.
          if (/^LIKE\b/iu.test(item)) { copied = true; break; }
          if (/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE)\b/iu.test(item)) {
            // A table-level primary key makes its columns NOT NULL.
            const primary = /^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]*)\)/iu.exec(item);
            for (const part of primary?.[1]?.split(',') ?? []) {
              const entry = columns.get(identifier(part.trim()));
              if (entry) entry.notNull = true;
            }
            continue;
          }
          const parsed = column(item);
          if (parsed) columns.set(parsed.name, { notNull: parsed.notNull });
        }
        relations.set(relation, copied ? {} : { columns });
        continue;
      }
      const drop = dropped.exec(statement);
      if (drop?.[1]) {
        for (const target of topLevelItems(drop[1])) {
          const parts = qualifiedOnly.exec(target);
          if (!parts?.[1]) continue;
          const relation = key(parts[1], parts[2]);
          for (const candidate of [...relations.keys()]) if (candidate === relation || (relation.startsWith('*.') && candidate.endsWith(relation.slice(1)))) relations.delete(candidate);
        }
        continue;
      }
      const alter = altered.exec(statement);
      if (!alter?.[1]) continue;
      const relation = key(alter[1], alter[2]);
      const actions = alter[3] ?? '';
      const renamed = new RegExp(String.raw`^RENAME\s+TO\s+(${name})$`, 'iu').exec(actions.trim());
      if (renamed?.[1]) {
        const existing = find(relation) ?? {};
        for (const candidate of [...relations.keys()]) if (relations.get(candidate) === existing) relations.delete(candidate);
        relations.set(`${alter[2] ? identifier(alter[1]) : '*'}.${identifier(renamed[1])}`, existing);
        continue;
      }
      const columns = find(relation)?.columns;
      if (!columns) continue;
      for (const action of topLevelItems(actions)) {
        const add = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]*)$/iu.exec(action);
        if (add?.[1] && !/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE)\b/iu.test(add[1])) {
          const parsed = column(add[1]);
          if (parsed) columns.set(parsed.name, { notNull: parsed.notNull });
          continue;
        }
        const drop = new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${name})`, 'iu').exec(action);
        if (drop?.[1] && !/^DROP\s+CONSTRAINT\b/iu.test(action)) { columns.delete(identifier(drop[1])); continue; }
        const rename = new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?(${name})\s+TO\s+(${name})$`, 'iu').exec(action);
        if (rename?.[1] && rename[2] && !/^RENAME\s+CONSTRAINT\b/iu.test(action)) {
          const entry = columns.get(identifier(rename[1]));
          columns.delete(identifier(rename[1]));
          if (entry) columns.set(identifier(rename[2]), entry);
          continue;
        }
        const nullability = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${name})\s+(SET|DROP)\s+NOT\s+NULL$`, 'iu').exec(action);
        const entry = nullability?.[1] ? columns.get(identifier(nullability[1])) : undefined;
        if (entry && nullability?.[2]) entry.notNull = nullability[2].toUpperCase() === 'SET';
      }
    }
  }
  return relations;
}

/** The statements of a SQL text without comments, split at semicolons outside quotes, dollar quotes and parentheses. */
function sqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let depth = 0;
  for (let index = 0; index < sql.length;) {
    const rest = sql.slice(index);
    if (rest.startsWith('--')) { const end = sql.indexOf('\n', index); index = end < 0 ? sql.length : end; current += ' '; continue; }
    if (rest.startsWith('/*')) { const end = sql.indexOf('*/', index + 2); index = end < 0 ? sql.length : end + 2; current += ' '; continue; }
    // A dollar-quote tag follows identifier rules: a letter or underscore, then letters, digits or underscores.
    const dollar = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(rest)?.[0];
    const quote = rest[0] === "'" || rest[0] === '"' ? rest[0] : dollar;
    if (quote) {
      let end = index + quote.length;
      for (;;) {
        const next = sql.indexOf(quote, end);
        if (next < 0) { end = sql.length; break; }
        // A doubled quote character is an escaped one inside single- or double-quoted text.
        if (quote.length === 1 && sql[next + 1] === quote) { end = next + 2; continue; }
        end = next + quote.length;
        break;
      }
      current += sql.slice(index, end);
      index = end;
      continue;
    }
    const character = sql[index] ?? '';
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === ';' && depth <= 0) { if (current.trim()) statements.push(current.trim()); current = ''; depth = 0; index += 1; continue; }
    current += character;
    index += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

/** The text inside a leading balanced parenthesis, or undefined. */
function parenthesized(text: string): string | undefined {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "'" || character === '"') {
      const close = text.indexOf(character, index + 1);
      if (close < 0) return undefined;
      index = close;
      continue;
    }
    if (character === '(') depth += 1;
    if (character === ')') { depth -= 1; if (depth === 0) return text.slice(1, index); }
  }
  return undefined;
}

/** Comma-separated items outside parentheses and quotes, trimmed. */
function topLevelItems(text: string): string[] {
  const items: string[] = [];
  let depth = 0, start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "'" || character === '"') {
      const close = text.indexOf(character, index + 1);
      if (close >= 0) index = close;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ',' && depth === 0) { items.push(text.slice(start, index).trim()); start = index + 1; }
  }
  items.push(text.slice(start).trim());
  return items.filter(Boolean);
}

export function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function qualifiedIdentifier(table: string, schema?: string): string {
  return schema ? `${quoteIdentifier(schema)}.${quoteIdentifier(table)}` : quoteIdentifier(table);
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
