import { createHash } from 'node:crypto';
import type { ApplicationOperationCatalog, JsonObject } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationPostgresMigrationCoverage, ApplicationPostgresMigrationPhase } from '@archimancy/deployment-contract';
export type { ApplicationPostgresMigrationCoverage, ApplicationPostgresMigrationPhase } from '@archimancy/deployment-contract';
import {
  ApplicationOperationAuthorityRuntime,
  applicationInternalOperationInputDigest,
  decodeApplicationInternalOperationInvocation,
} from '@archimancy/operations';
import {
  executePostgresModelCommand,
  type FunctionNativePostgresNestedOperation,
  installCommandTrustedContexts,
} from './model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from './relational-runtime.js';

declare const admittedSourceBrand: unique symbol;
/** Opaque owning-phase capability; JSON and ordinary commands cannot construct it. */
export interface ApplicationAdmittedMigrationSource {
  readonly [admittedSourceBrand]: true;
}

interface AdmittedFact {
  readonly capability: ApplicationAdmittedMigrationSource;
  readonly commandId: string;
  readonly bindingId: string;
  readonly eventId: string;
  readonly id: string;
  readonly recordedAt: string;
  readonly provenance: {
    readonly schemaVersion: 'archimancy.recoveredFact/v1alpha1';
    readonly publicationDisposition: 'withheld/v1';
    readonly phaseKey: string;
    readonly mappingDigest: string;
    readonly source: ApplicationPostgresMigrationPhase['source'];
    readonly originalBody: string;
    readonly originalBodyFormat: 'text/v1' | 'postgres-jsonb-text/v1';
    readonly originalBodyDigest: string;
    /** Lossless private archive required before even row-bound retirement. */
    readonly originalSourceRow: string;
  };
}
const admittedFacts = new WeakMap<ApplicationPostgresTransactionSql, AdmittedFact>();

/** @internal Read-only kernel connection; there is deliberately no issuer export. */
export function applicationMigrationFactSource(transaction: ApplicationPostgresTransactionSql, commandId: string, bindingId: string) {
  const fact = admittedFacts.get(transaction);
  return fact?.commandId === commandId && fact.bindingId === bindingId ? fact : undefined;
}

/**
 * @internal Execute only a signed, canonically granted administrative phase.
 * No caller callback can supply a receipt or replace its currentness checker.
 * The ordinary psql session must exit before this participant takes the SAME
 * transaction lock and rechecks committed preparation history. No lock or
 * transaction transfers between those clients. This is
 * not a deployment lease, writer-drain proof or historical occurrence importer.
 */
interface PostgresMigrationParticipantOptions {
  readonly phase: ApplicationPostgresMigrationPhase;
  readonly catalog: ApplicationOperationCatalog;
  readonly operation: FunctionNativePostgresNestedOperation;
  readonly sql: ApplicationPostgresSql;
  readonly authority: ApplicationOperationAuthorityRuntime;
  readonly admissionToken: string;
  readonly admissionSecret: string;
  /** Existing selected application's context key, distinct from invocation signing. */
  readonly contextSecret: string;
  readonly input: JsonObject;
  readonly targetKey: string;
  readonly idempotencyKey: string;
  readonly attempt: number;
}

interface PostgresMigrationCoverageOptions {
  readonly coverage: ApplicationPostgresMigrationCoverage;
  readonly catalog: ApplicationOperationCatalog;
  readonly operations: readonly FunctionNativePostgresNestedOperation[];
  readonly sql: ApplicationPostgresSql;
  readonly authority: ApplicationOperationAuthorityRuntime;
  readonly admissionSecret: string;
  readonly contextSecret: string;
  readonly requests: readonly {
    readonly phaseKey: string;
    readonly admissionToken: string;
    readonly input: JsonObject;
    readonly targetKey: string;
    readonly idempotencyKey: string;
    readonly attempt: number;
  }[];
}

export async function executeApplicationPostgresMigrationPhase(options: PostgresMigrationParticipantOptions | PostgresMigrationCoverageOptions) {
  if ('coverage' in options) return executeMigrationCoverage(options);
  return executeMigrationParticipant(options);
}

/** One source lock, transaction and completion barrier for the compiled universe. */
async function executeMigrationCoverage(options: PostgresMigrationCoverageOptions) {
  const coverage = structuredClone(options.coverage);
  const requests = structuredClone(options.requests);
  if (coverage.schemaVersion !== 'archimancy.postgresMigrationCoverage/v1alpha1'
    || Object.keys(coverage).some(key => !['schemaVersion', 'key', 'tables', 'participants', 'nativeTables'].includes(key))
    || !coverage.key?.trim() || !Array.isArray(coverage.tables) || coverage.tables.length < 1 || coverage.tables.length > 128
    || !Array.isArray(coverage.participants) || coverage.participants.length < 1 || coverage.participants.length > 128
    || !Array.isArray(requests) || requests.length !== coverage.participants.length
    || Buffer.byteLength(canonicalJsonV1String(requests), 'utf8') > 2_097_152
    || new Set(coverage.participants.map(value => value.key)).size !== coverage.participants.length
    || new Set(requests.map(value => value.phaseKey)).size !== requests.length
    || options.operations.length < 1 || options.operations.length > 128
    || new Set(options.operations.map(value => value.operationId)).size !== options.operations.length
    || requests.some(value => !record(value) || Object.keys(value).some(key => !['phaseKey', 'admissionToken', 'input', 'targetKey', 'idempotencyKey', 'attempt'].includes(key))
      || typeof value.phaseKey !== 'string' || !value.phaseKey.trim()
      || typeof value.admissionToken !== 'string' || !value.admissionToken.trim()
      || !record(value.input) || typeof value.targetKey !== 'string' || !value.targetKey.trim()
      || typeof value.idempotencyKey !== 'string' || !value.idempotencyKey.trim()
      || typeof value.attempt !== 'number' || !Number.isSafeInteger(value.attempt) || value.attempt < 1)) {
    throw new Error('POSTGRES_MIGRATION_COVERAGE_INVALID');
  }
  const first = coverage.participants[0];
  if (!first) throw new Error('POSTGRES_MIGRATION_COVERAGE_INVALID');
  const tableKeys = new Set<string>();
  const nativeTables = coverage.nativeTables ?? [];
  if (!Array.isArray(nativeTables) || nativeTables.length > 1024
    || nativeTables.some(table => !record(table) || Object.keys(table).some(key => !['schema', 'table'].includes(key))
      || typeof table.schema !== 'string' || typeof table.table !== 'string')
    || new Set(nativeTables.map(table => tableKey(table))).size !== nativeTables.length) throw new Error('POSTGRES_MIGRATION_COVERAGE_INVALID');
  for (const table of nativeTables) { identifier(table.schema); identifier(table.table); }
  for (const table of coverage.tables) {
    if (!record(table) || Object.keys(table).some(key => !['schema', 'table', 'identityColumn', 'retirement'].includes(key))
      || typeof table.schema !== 'string' || typeof table.table !== 'string' || typeof table.identityColumn !== 'string') throw new Error('POSTGRES_MIGRATION_COVERAGE_INVALID');
    for (const name of [table.schema, table.table, table.identityColumn]) {
      if (typeof name !== 'string') throw new Error('POSTGRES_MIGRATION_COVERAGE_INVALID');
      identifier(name);
    }
    const key = canonicalJsonV1String([table.schema, table.table]);
    if (tableKeys.has(key)) throw new Error('POSTGRES_MIGRATION_COVERAGE_DUPLICATE_TABLE');
    tableKeys.add(key);
    if (table.retirement !== undefined) {
      const retirement = table.retirement;
      if (!record(retirement) || Object.keys(retirement).some(key => !['policy', 'ownerRole', 'schemaDigest'].includes(key))
        || retirement.policy !== 'source-table-after-snapshot-correspondence/v1'
        || typeof retirement.ownerRole !== 'string' || !retirement.ownerRole.trim() || retirement.ownerRole.includes('\0')
        || typeof retirement.schemaDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(retirement.schemaDigest)
        || coverage.nativeTables === undefined) throw new Error('POSTGRES_MIGRATION_TABLE_RETIREMENT_INVALID');
      if (table.schema.startsWith('pg_') || table.schema === 'information_schema'
        || table.table.startsWith('pg_') || nativeTables.some(native => tableKey(native) === key)
        || options.operations.some(operation => [operation.model, ...(operation.models ?? [])]
          .some(model => model.tableName === table.table && (model.nativeRelational?.schema ?? 'public') === table.schema))) {
        throw new Error('POSTGRES_MIGRATION_TABLE_RETIREMENT_PROTECTED');
      }
    }
  }
  const coverageDigest = digest(coverage);
  const sourceKeys = new Set<string>();
  const usedOperations = new Set<string>();
  for (const phase of coverage.participants) {
    if (['application', 'lockScope', 'providerNodeId', 'authorityName', 'artifactDigest', 'moduleDigest', 'mappingDigest', 'frameworkDigest']
      .some(key => Reflect.get(phase, key) !== Reflect.get(first, key))
      || canonicalJsonV1String(phase.preparationSources) !== canonicalJsonV1String(first.preparationSources)
      || phase.coverageDigest !== undefined
      || !coverage.tables.some(table => table.schema === phase.source.schema && table.table === phase.source.table && table.identityColumn === phase.source.identityColumn)) {
      throw new Error('POSTGRES_MIGRATION_COVERAGE_BINDING_MISMATCH');
    }
    if (coverage.tables.some(table => table.retirement && tableKey(table) === tableKey(phase.source))
      && phase.retirement?.policy !== 'source-row-after-correspondence/v1') throw new Error('POSTGRES_MIGRATION_TABLE_ROW_RETIREMENT_REQUIRED');
    const sourceKey = canonicalJsonV1String([phase.source.schema, phase.source.table, phase.source.identity]);
    if (sourceKeys.has(sourceKey)) throw new Error('POSTGRES_MIGRATION_COVERAGE_DUPLICATE_SOURCE');
    sourceKeys.add(sourceKey);
    usedOperations.add(phase.runtimeOperationId ?? phase.operationId);
  }
  if (usedOperations.size !== options.operations.length || options.operations.some(value => !usedOperations.has(value.operationId))) {
    throw new Error('POSTGRES_MIGRATION_COVERAGE_OPERATION_SET_MISMATCH');
  }
  const sql = options.sql;
  const authority = options.authority;
  if (!(authority instanceof ApplicationOperationAuthorityRuntime)
    || Object.getPrototypeOf(authority) !== ApplicationOperationAuthorityRuntime.prototype
    || ['prepare', 'authorize', 'revalidate', 'withinTransaction'].some(method => Object.hasOwn(authority, method))) {
    throw new Error('POSTGRES_MIGRATION_AUTHORITY_OVERRIDE_FORBIDDEN');
  }
  // Prepare the canonical runtime BEFORE opening the owning transaction. Its
  // existing catalog/schema preparation may need its own connection; starting
  // it inside sql.begin deadlocks single-connection runtimes. No recovery
  // effects happen here. Every participant is freshly checked on the owning
  // transaction again before any lock, archive or mutation.
  const participants: Awaited<ReturnType<typeof prepareMigrationParticipant>>[] = [];
  // Owning-only capability: populated only after exact table/final proof or
  // this transaction's actual DROP. It is never accepted from a caller.
  const retiredTables = new Set<string>();
  for (const phase of coverage.participants) {
      const request = requests.find(value => value.phaseKey === phase.key);
      const operation = options.operations.find(value => value.operationId === (phase.runtimeOperationId ?? phase.operationId));
      if (!request || !operation) throw new Error('POSTGRES_MIGRATION_COVERAGE_PARTICIPANT_MISSING');
      participants.push(await prepareMigrationParticipant({ phase: { ...phase, coverageDigest }, catalog: options.catalog,
        operation, sql, authority, admissionSecret: options.admissionSecret, contextSecret: options.contextSecret,
        admissionToken: request.admissionToken, input: request.input, targetKey: request.targetKey,
        idempotencyKey: request.idempotencyKey, attempt: request.attempt }, true, retiredTables));
  }
  return sql.begin(transaction => authority.withinTransaction(transaction, async () => {
    await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`archimancy:migration:${first.lockScope}`]);
    for (const participant of participants) await participant.checkCurrent(transaction);
    await ensureRecoveryDataColumn(transaction);
    const completed = await transaction.unsafe("SELECT digest, name FROM public.archimancy_migration_history WHERE migration_kind = 'native-snapshot' AND migration_key = $1 FOR UPDATE", [coverage.key]);
    const markers = await transaction.unsafe("SELECT migration_key, migration_kind FROM public.archimancy_migration_history WHERE migration_kind IN ('native-recovery', 'native-fact', 'native-retirement') AND migration_key IN (SELECT jsonb_array_elements_text($1::jsonb)) FOR UPDATE", [JSON.stringify(coverage.participants.map(value => value.key))]);
    const retiring = coverage.tables.filter(table => table.retirement);
    const tableMarkerKey = (table: { schema: string; table: string }) => digest({ kind: 'native-table-key/v1', coverageKey: coverage.key, table: tableKey(table) });
    const tableMarkers = await transaction.unsafe("SELECT * FROM public.archimancy_migration_history WHERE migration_kind = 'native-table' AND migration_key IN (SELECT jsonb_array_elements_text($1::jsonb)) FOR UPDATE", [JSON.stringify(coverage.tables.map(tableMarkerKey))]);
    if (completed.length > 1 || (completed.length === 1 && completed[0]?.name !== coverageDigest)) throw new Error('POSTGRES_MIGRATION_COVERAGE_COMPLETION_CONFLICT');
    if (completed.length === 0 && (markers.length !== 0 || tableMarkers.length !== 0)) throw new Error('POSTGRES_MIGRATION_COVERAGE_COMPLETION_MISSING');
    if (completed.length === 1) for (const phase of coverage.participants) {
      const required = ['native-recovery', ...(phase.fact ? ['native-fact'] : []), ...(phase.retirement ? ['native-retirement'] : [])];
      if (required.some(kind => markers.filter(row => row.migration_key === phase.key && row.migration_kind === kind).length !== 1)) throw new Error('POSTGRES_MIGRATION_COVERAGE_PARTICIPANT_MARKER_MISSING');
    }
    if (completed.length === 1 && tableMarkers.length !== retiring.length) throw new Error('POSTGRES_MIGRATION_TABLE_MARKER_MISSING');
    const tableArchives = new Map<string, Record<string, unknown>>();
    const structures = new Map<string, NonNullable<Awaited<ReturnType<typeof readApplicationPostgresMigrationTableStructure>>>>();
    await transaction.unsafe("SET LOCAL lock_timeout = '5s'");
    for (const table of retiring) {
      const actual = await readApplicationPostgresMigrationTableStructure(transaction, table);
      if (completed.length === 1) {
        const marker = tableMarkers.find(row => row.migration_key === tableMarkerKey(table));
        const archive = marker?.recovery_data;
        const role = await transaction.unsafe('SELECT current_user AS role');
        if (actual) throw new Error('POSTGRES_MIGRATION_RETIRED_TABLE_RESURRECTED');
        if (!record(archive) || Object.keys(archive).some(key => !['schemaVersion', 'coverageKey', 'coverageDigest', 'table', 'structuralJson', 'snapshotCorrespondenceDigest'].includes(key))
          || archive.schemaVersion !== 'archimancy.retiredTable/v1alpha1' || archive.coverageKey !== coverage.key
          || archive.coverageDigest !== coverageDigest || canonicalJsonV1String(archive.table) !== canonicalJsonV1String(table)
          || typeof archive.structuralJson !== 'string' || Buffer.byteLength(archive.structuralJson, 'utf8') > 262_144
          || `sha256:${createHash('sha256').update(archive.structuralJson, 'utf8').digest('hex')}` !== table.retirement?.schemaDigest
          || typeof archive.snapshotCorrespondenceDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(archive.snapshotCorrespondenceDigest)
          || marker?.digest !== digest(archive) || marker.name !== coverageDigest || marker.source_key !== tableKey(table)
          || marker.source_digest !== table.retirement?.schemaDigest || role.length !== 1 || role[0]?.role !== table.retirement?.ownerRole) {
          throw new Error('POSTGRES_MIGRATION_TABLE_ARCHIVE_MISMATCH');
        }
        tableArchives.set(tableKey(table), archive);
        retiredTables.add(tableKey(table));
      } else if (!actual) throw new Error('POSTGRES_MIGRATION_TABLE_ABSENT_WITHOUT_PROOF');
    }
    // Locks are deterministic. They cover inserts as well as exact row changes
    // for this one transaction, not an external writer-quiescence receipt.
    for (const table of [...coverage.tables].sort((a, b) => canonicalJsonV1String(a).localeCompare(canonicalJsonV1String(b)))) {
      if (retiredTables.has(tableKey(table))) continue;
      await transaction.unsafe(`LOCK TABLE ${identifier(table.schema)}.${identifier(table.table)} IN ${table.retirement ? 'ACCESS EXCLUSIVE' : 'SHARE ROW EXCLUSIVE'} MODE`);
      if (table.retirement) {
        const actual = await readApplicationPostgresMigrationTableStructure(transaction, table);
        if (!actual?.supported || actual.ownerRole !== table.retirement.ownerRole || actual.currentRole !== actual.ownerRole
          || actual.schemaDigest !== table.retirement.schemaDigest) throw new Error('POSTGRES_MIGRATION_TABLE_STRUCTURE_MISMATCH');
        structures.set(tableKey(table), actual);
      }
    }
    const observeCoverage = async () => {
      await transaction.unsafe('SET LOCAL row_security = off');
      await transaction.unsafe("SET LOCAL TIME ZONE 'UTC'");
      await transaction.unsafe("SET LOCAL bytea_output = 'hex'");
      await transaction.unsafe("SET LOCAL DateStyle = 'ISO, YMD'");
      await transaction.unsafe("SET LOCAL intervalstyle = 'iso_8601'");
      await transaction.unsafe('SET LOCAL extra_float_digits = 3');
      let bytes = 0;
      const observed = new Map<string, string>();
      for (const table of coverage.tables) {
        if (retiredTables.has(tableKey(table))) {
          if (await readApplicationPostgresMigrationTableStructure(transaction, table)) throw new Error('POSTGRES_MIGRATION_RETIRED_TABLE_RESURRECTED');
          continue;
        }
        const rows = await transaction.unsafe(`SELECT ${identifier(table.identityColumn)}::text AS identity, to_jsonb(source_row)::text AS source_json FROM ${identifier(table.schema)}.${identifier(table.table)} source_row ORDER BY ${identifier(table.identityColumn)} LIMIT 129`);
        if (rows.length > 128) throw new Error('POSTGRES_MIGRATION_COVERAGE_BUDGET_EXCEEDED');
        for (const row of rows) {
          if (typeof row.identity !== 'string' || typeof row.source_json !== 'string') throw new Error('POSTGRES_MIGRATION_COVERAGE_SOURCE_INVALID');
          bytes += Buffer.byteLength(row.source_json, 'utf8');
          const key = canonicalJsonV1String([table.schema, table.table, row.identity]);
          if (observed.has(key)) throw new Error('POSTGRES_MIGRATION_COVERAGE_DUPLICATE_SOURCE');
          observed.set(key, sourceRowDigest(row));
        }
      }
      if (observed.size > 128 || bytes > 8_388_608) throw new Error('POSTGRES_MIGRATION_COVERAGE_BUDGET_EXCEEDED');
      await transaction.unsafe('SET LOCAL row_security = on');
      for (const [key, rowDigest] of observed) {
        const phase = coverage.participants.find(value => canonicalJsonV1String([value.source.schema, value.source.table, value.source.identity]) === key);
        if (!phase || phase.source.rowDigest !== rowDigest) throw new Error('POSTGRES_MIGRATION_COVERAGE_UNLISTED_OR_CHANGED_SOURCE');
      }
      return observed;
    };
    await observeCoverage();
    for (const participant of participants) await participant.checkCurrent(transaction);
    await ensureRecoveryDataColumn(transaction);
    for (const participant of participants) await participant.checkCurrent(transaction);
    const results = [];
    for (const participant of participants) results.push(await participant.run(transaction));
    const remaining = await observeCoverage();
    for (const phase of coverage.participants) {
      const key = canonicalJsonV1String([phase.source.schema, phase.source.table, phase.source.identity]);
      if (phase.retirement ? remaining.has(key) : remaining.get(key) !== phase.source.rowDigest) {
        throw new Error('POSTGRES_MIGRATION_COVERAGE_FINAL_SOURCE_MISMATCH');
      }
    }
    // Reuse the owning replay verifier after every participant has run. A later
    // participant must not corrupt an earlier archive/result/fact/marker and
    // then obtain snapshot completion. Any redispatch is an atomic refusal.
    const verified = [];
    for (const participant of participants) {
      const result = await participant.run(transaction);
      if (!result.replayed) throw new Error('POSTGRES_MIGRATION_COVERAGE_VERIFY_REDISPATCH_FORBIDDEN');
      verified.push(result);
    }
    for (const participant of participants) await participant.checkCurrent(transaction);
    const snapshotCorrespondenceDigest = digest({ kind: 'native-snapshot/v1', coverageDigest,
      correspondence: verified.map(value => value.retainedCorrespondenceDigest) });
    for (const table of [...retiring].sort((a, b) => tableKey(a).localeCompare(tableKey(b)))) {
      for (const participant of participants) await participant.checkCurrent(transaction);
      if (completed.length === 1) {
        if (tableArchives.get(tableKey(table))?.snapshotCorrespondenceDigest !== snapshotCorrespondenceDigest) throw new Error('POSTGRES_MIGRATION_TABLE_ARCHIVE_CORRESPONDENCE_CONFLICT');
        continue;
      }
      const actual = await readApplicationPostgresMigrationTableStructure(transaction, table);
      if (!actual?.supported || actual.ownerRole !== table.retirement?.ownerRole || actual.currentRole !== actual.ownerRole
        || actual.schemaDigest !== table.retirement?.schemaDigest || actual.structuralJson !== structures.get(tableKey(table))?.structuralJson) throw new Error('POSTGRES_MIGRATION_TABLE_STRUCTURE_MISMATCH');
      if ((await transaction.unsafe(`SELECT 1 FROM ${identifier(table.schema)}.${identifier(table.table)} LIMIT 1`)).length !== 0) throw new Error('POSTGRES_MIGRATION_TABLE_NOT_EMPTY');
      const archive = { schemaVersion: 'archimancy.retiredTable/v1alpha1', coverageKey: coverage.key, coverageDigest, table,
        structuralJson: actual.structuralJson, snapshotCorrespondenceDigest };
      if (Buffer.byteLength(canonicalJsonV1String(archive), 'utf8') > 524_288) throw new Error('POSTGRES_MIGRATION_TABLE_ARCHIVE_BUDGET_EXCEEDED');
      await transaction.unsafe("INSERT INTO public.archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest, recovery_data) VALUES ($1,$2,'native-table',$3,$4,$5,$6::jsonb)",
        [digest(archive), coverageDigest, tableMarkerKey(table), tableKey(table), actual.schemaDigest, JSON.stringify(archive)]);
      for (const participant of participants) await participant.checkCurrent(transaction);
      const finalStructure = await readApplicationPostgresMigrationTableStructure(transaction, table);
      if (!finalStructure?.supported || finalStructure.structuralJson !== actual.structuralJson || finalStructure.currentRole !== actual.ownerRole) throw new Error('POSTGRES_MIGRATION_TABLE_STRUCTURE_MISMATCH');
      await transaction.unsafe(`DROP TABLE ${identifier(table.schema)}.${identifier(table.table)} RESTRICT`);
      tableArchives.set(tableKey(table), archive); retiredTables.add(tableKey(table));
    }
    // Revalidate the actual owning results AFTER the last DROP too. A late
    // failure/revocation or corrupted archive rolls back every earlier effect.
    if (retiring.length) {
      await observeCoverage();
      for (const [index, participant] of participants.entries()) {
        const result = await participant.run(transaction);
        if (!result.replayed || result.retainedCorrespondenceDigest !== verified[index]?.retainedCorrespondenceDigest) throw new Error('POSTGRES_MIGRATION_COVERAGE_FINAL_CORRESPONDENCE_CONFLICT');
      }
      for (const participant of participants) await participant.checkCurrent(transaction);
      for (const table of retiring) {
        const proof = await transaction.unsafe("SELECT * FROM public.archimancy_migration_history WHERE migration_kind = 'native-table' AND migration_key = $1 FOR UPDATE", [tableMarkerKey(table)]);
        const archive = tableArchives.get(tableKey(table));
        if (proof.length !== 1 || canonicalJsonV1String(proof[0]?.recovery_data) !== canonicalJsonV1String(archive)
          || proof[0]?.digest !== digest(archive) || proof[0]?.name !== coverageDigest || proof[0]?.source_key !== tableKey(table)
          || proof[0]?.source_digest !== table.retirement?.schemaDigest) throw new Error('POSTGRES_MIGRATION_TABLE_ARCHIVE_MISMATCH');
      }
    }
    const completionDigest = retiring.length ? digest({ kind: 'native-snapshot-table-barrier/v1', snapshotCorrespondenceDigest,
      tables: retiring.map(table => ({ key: tableMarkerKey(table), archiveDigest: digest(tableArchives.get(tableKey(table))) })) }) : snapshotCorrespondenceDigest;
    if (completed.length === 1 && completed[0]?.digest !== completionDigest) {
      throw new Error('POSTGRES_MIGRATION_COVERAGE_COMPLETION_CONFLICT');
    }
    if (completed.length === 0) await transaction.unsafe("INSERT INTO public.archimancy_migration_history (digest, name, migration_kind, migration_key) VALUES ($1, $2, 'native-snapshot', $3)", [completionDigest, coverageDigest, coverage.key]);
    for (const participant of participants) await participant.checkCurrent(transaction);
    return { results, coverageDigest, completionDigest, replayed: completed.length === 1 };
  }));
}

/** The existing private history owns plain-data archives; old SQL bytes do not change. */
async function ensureRecoveryDataColumn(transaction: ApplicationPostgresTransactionSql) {
  await transaction.unsafe(`DO $archimancy_recovery_col$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.archimancy_migration_history'::regclass
      AND attname = 'recovery_data'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE public.archimancy_migration_history ADD COLUMN IF NOT EXISTS recovery_data jsonb;
  END IF;
END
$archimancy_recovery_col$`);
  const columns = await transaction.unsafe("SELECT attribute.atttypid::regtype::text AS type, attribute.attnotnull AS required, attribute.attgenerated AS generated, attribute.attidentity AS identity, EXISTS (SELECT 1 FROM pg_catalog.pg_attrdef value WHERE value.adrelid = attribute.attrelid AND value.adnum = attribute.attnum) AS has_default FROM pg_catalog.pg_attribute attribute WHERE attribute.attrelid = 'public.archimancy_migration_history'::regclass AND attribute.attname = 'recovery_data' AND NOT attribute.attisdropped");
  if (columns.length !== 1 || columns[0]?.type !== 'jsonb' || columns[0]?.required !== false
    || columns[0]?.generated !== '' || columns[0]?.identity !== '' || columns[0]?.has_default !== false) {
    throw new Error('POSTGRES_MIGRATION_RECOVERY_DATA_SCHEMA_CONFLICT');
  }
}

/** Standalone internal prerequisite shares the same private participant body. */
async function executeMigrationParticipant(options: PostgresMigrationParticipantOptions) {
  const participant = await prepareMigrationParticipant(options);
  return options.sql.begin(participant.run);
}

/** Preparation and effect closure share the same canonical checks; neither is an issuer export. */
async function prepareMigrationParticipant(options: PostgresMigrationParticipantOptions, owningSnapshot = false, retiredTables?: ReadonlySet<string>) {
  // Capture data before any async boundary; never retain caller-owned objects.
  const phase: ApplicationPostgresMigrationPhase = structuredClone(options.phase);
  const input = structuredClone(options.input);
  const operation = options.operation;
  const authority = options.authority;
  const targetKey = options.targetKey;
  const idempotencyKey = options.idempotencyKey;
  const attempt = options.attempt;
  const token = options.admissionToken;
  const secret = options.admissionSecret;
  const contextSecret = options.contextSecret;
  if (phase.schemaVersion !== 'archimancy.postgresMigrationPhase/v1alpha1'
    || !phase.application || !phase.key || !phase.lockScope || !phase.audience
    || !phase.providerNodeId || !phase.authorityName
    || phase.lockScope !== `${phase.application}:${phase.authorityName}`
    || !targetKey || !idempotencyKey || !Number.isSafeInteger(attempt) || attempt < 1
    || phase.source?.rowDigestFormat !== 'postgres-jsonb-text/v1'
    || typeof contextSecret !== 'string' || !contextSecret.trim()
    || ![phase.artifactDigest, phase.moduleDigest, phase.mappingDigest, phase.frameworkDigest, phase.source?.digest, phase.source?.rowDigest]
      .every(value => /^sha256:[a-f0-9]{64}$/u.test(value))
    || (phase.coverageDigest !== undefined && (!owningSnapshot || !/^sha256:[a-f0-9]{64}$/u.test(phase.coverageDigest)))
    || !Array.isArray(phase.preparationSources) || phase.preparationSources.length < 1 || phase.preparationSources.length > 128
    || new Set(phase.preparationSources.map(source => source.key)).size !== phase.preparationSources.length
    || phase.preparationSources.some(source => !source.key || !/^sha256:[a-f0-9]{64}$/u.test(source.digest))
    || !phase.preparationSources.some(source => source.key === phase.source.key && source.digest === phase.source.digest)) {
    throw new Error('POSTGRES_MIGRATION_PHASE_INVALID');
  }
  const table = identifier(phase.source.table);
  const sourceSchema = identifier(phase.source.schema);
  const identityColumn = identifier(phase.source.identityColumn);
  if (phase.fact !== undefined && (phase.fact?.publicationDisposition !== 'withheld/v1'
    || typeof phase.fact.eventId !== 'string' || !phase.fact.eventId.trim()
    || !['text/v1', 'postgres-jsonb-text/v1'].includes(phase.fact.bodyFormat)
    || !operation.outbox.some(event => event.id === phase.fact?.eventId)
    || Object.keys(phase.fact).some(key => !['eventId', 'idColumn', 'recordedAtColumn', 'bodyColumn', 'bodyFormat', 'publicationDisposition'].includes(key)))) {
    throw new Error('POSTGRES_MIGRATION_FACT_MAPPING_INVALID');
  }
  if (phase.fact) for (const column of [phase.fact.idColumn, phase.fact.recordedAtColumn, phase.fact.bodyColumn]) identifier(column);
  if (phase.retirement !== undefined && (phase.retirement?.policy !== 'source-row-after-correspondence/v1'
    || Object.keys(phase.retirement).some(key => key !== 'policy')
    || (!phase.fact && !owningSnapshot) || operation.commands.length !== 0)) {
    throw new Error('POSTGRES_MIGRATION_RETIREMENT_MAPPING_INVALID');
  }
  if (!(authority instanceof ApplicationOperationAuthorityRuntime)) {
    throw new Error('POSTGRES_MIGRATION_AUTHORITY_REQUIRED');
  }
  if (Object.getPrototypeOf(authority) !== ApplicationOperationAuthorityRuntime.prototype
    || ['prepare', 'authorize', 'revalidate', 'withinTransaction'].some(method => Object.hasOwn(authority, method))) {
    throw new Error('POSTGRES_MIGRATION_AUTHORITY_OVERRIDE_FORBIDDEN');
  }
  const contract = options.catalog.operations.find(value => value.id === phase.operationId);
  if (options.catalog.application !== phase.application || !contract
    || contract.authority.classification !== 'assigned'
    || !contract.authority.checks.includes('execution')
    || operation.operationId !== (phase.runtimeOperationId ?? phase.operationId)
    || operation.model.provider !== 'postgres'
    || (operation.model.providerNodeId ?? operation.model.clusterName) !== phase.providerNodeId
    || (operation.model.authorityName ?? operation.model.database) !== phase.authorityName) {
    throw new Error('POSTGRES_MIGRATION_OPERATION_MISMATCH');
  }
  const request = { phase: { ...phase, source: { ...phase.source } }, input, targetKey, idempotencyKey, attempt };
  // Reuse the full existing internal-operation envelope, not the agent token
  // (which has no authorization receipt) or an unsigned manifest.
  const invocation = decodeApplicationInternalOperationInvocation(secret, token, {
    operationId: phase.operationId, operationVersion: contract.version,
    inputDigest: applicationInternalOperationInputDigest(request), audience: phase.audience,
  });
  if (invocation.source.transport !== 'control-plane'
    || invocation.authorizationReceipt.application !== phase.application
    || invocation.authorizationReceipt.matchedGrantIds.length === 0) {
    throw new Error('POSTGRES_MIGRATION_ADMINISTRATIVE_GRANT_REQUIRED');
  }
  const admittedContext = { values: invocation.admission.trustedContext, digestSecret: contextSecret };
  if (applicationAdmittedContextDigest(admittedContext) !== invocation.authorizationReceipt.trustedContextDigest) {
    throw new Error('POSTGRES_MIGRATION_TRUSTED_CONTEXT_MISMATCH');
  }
  // Retired private data must never reopen in another admitted scope, even
  // when both principals independently possess the same administrative role.
  const correspondenceDigest = digest({ phase: request.phase, input, targetKey, idempotencyKey,
    trustedContextDigest: invocation.authorizationReceipt.trustedContextDigest });
  const changeScopes = applicationRelationalChangeScopes(admittedContext);
  // Use the owning class implementation, not an instance/subclass override.
  // The administrative phase always rechecks execution authority, including
  // immediately before commit. A latent assigned operation need not declare
  // an ordinary pre-commit boundary; invoking that optional boundary could
  // otherwise return allowed without checking current revocation at all.
  const revalidate = (transaction?: Parameters<ApplicationOperationAuthorityRuntime['revalidate']>[3]) =>
    ApplicationOperationAuthorityRuntime.prototype.revalidate.call(
      authority, invocation.authorizationReceipt, 'execution',
      invocation.authorizationReceipt.trustedContextDigest, transaction,
    );
  const authorize = (value: JsonObject, transaction?: Parameters<ApplicationOperationAuthorityRuntime['revalidate']>[3]) => {
    const work = () => ApplicationOperationAuthorityRuntime.prototype.authorize.call(authority, {
      principal: invocation.authorizationReceipt.principal,
      operationId: phase.operationId, target: invocation.authorizationReceipt.target,
      scopeEvidence: invocation.authorizationReceipt.scopeEvidence,
      audience: phase.audience, transport: 'control-plane',
      inputDigest: applicationInternalOperationInputDigest(value),
      trustedContextDigest: invocation.authorizationReceipt.trustedContextDigest,
      idempotencyKey, commandId: invocation.id, targetDigest: correspondenceDigest,
    });
    return transaction ? authority.withinTransaction(transaction, work) : work();
  };
  const checkCurrent = async (transaction?: Parameters<ApplicationOperationAuthorityRuntime['revalidate']>[3]) => {
    const current = await revalidate(transaction);
    if (!current.allowed) throw new Error(`POSTGRES_MIGRATION_AUTHORITY_DENIED:${current.code}`);
    // Receipt currentness alone checks revocation/expiry, not every changed
    // grant restriction. Fresh canonical authorization must also still admit
    // the complete source/binding/attempt and actual native input.
    for (const value of [request, input]) {
      const admitted = await authorize(value, transaction);
      if (!admitted.allowed || admitted.receipt.matchedGrantIds.length === 0) {
        throw new Error(`POSTGRES_MIGRATION_CURRENT_GRANT_DENIED:${admitted.allowed ? 'MISSING_GRANT' : admitted.code}`);
      }
    }
  };
  const currentCatalog = await authority.prepare();
  if (currentCatalog.application !== phase.application
    || currentCatalog.digest !== options.catalog.digest
    || currentCatalog.revision !== options.catalog.revision
    || currentCatalog.operations.find(value => value.id === phase.operationId)?.authority.classification !== 'assigned') {
    throw new Error('POSTGRES_MIGRATION_CATALOG_MISMATCH');
  }
  const initial = await options.sql.begin(transaction => revalidate(transaction));
  if (!initial.allowed) throw new Error(`POSTGRES_MIGRATION_AUTHORITY_DENIED:${initial.code}`);
  const runParticipant = async (transaction: ApplicationPostgresTransactionSql) => {
    await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`archimancy:migration:${phase.lockScope}`]);
    await checkCurrent(transaction);
    // PostgreSQL owns lossless row rendering. Driver Date/numeric/bytea
    // coercions must never participate in the source pin. Timestamp precision
    // and arbitrary precision numerics survive as exact server text bytes.
    const checkPreparation = async () => {
      const framework = await transaction.unsafe(
        "SELECT digest FROM archimancy_migration_history WHERE migration_kind = 'framework' AND migration_key = $1 AND digest = $1 FOR UPDATE",
        [phase.frameworkDigest],
      );
      if (framework.length !== 1) throw new Error('POSTGRES_MIGRATION_FRAMEWORK_HISTORY_MISMATCH');
      for (const prepared of phase.preparationSources) {
        const sources = await transaction.unsafe(
      "SELECT digest FROM archimancy_migration_history WHERE migration_kind = 'application' AND migration_key = $1 FOR UPDATE",
          [prepared.key],
    );
      if (sources.length !== 1 || sources[0]?.digest !== prepared.digest) {
        throw new Error('POSTGRES_MIGRATION_SOURCE_HISTORY_MISMATCH');
      }
      }
    };
    await checkPreparation();
    const factProjection = phase.fact ? `, to_jsonb(source_row)->>$2 AS original_id, to_jsonb(source_row)->>$3 AS original_time, ${phase.fact.bodyFormat === 'text/v1' ? 'to_jsonb(source_row)->>$4' : '(to_jsonb(source_row)->$4)::text'} AS original_body, pg_typeof(source_row.${identifier(phase.fact.bodyColumn)})::text AS original_body_type` : '';
    const sourceQuery = `SELECT to_jsonb(source_row)::text AS source_json${factProjection} FROM ${sourceSchema}.${table} AS source_row WHERE ${identityColumn} = $1 FOR UPDATE`;
    const readSource = async () => {
      // The source is a private participant too. Reuse the owning command's
      // installer at EVERY source read, including after authored code. Neither
      // a privileged test role nor a changed setting may mask source authority.
      await installCommandTrustedContexts(transaction, [operation.model, ...(operation.models ?? [])], {
        values: invocation.admission.trustedContext,
        digest: invocation.authorizationReceipt.trustedContextDigest, changeScopes,
      });
      if (owningSnapshot && retiredTables?.has(tableKey(phase.source))) return [];
      // Re-establish at every read, including after authored code: a handler's
      // changed session settings must not mask a changed source value.
      await transaction.unsafe("SET LOCAL TIME ZONE 'UTC'");
      await transaction.unsafe("SET LOCAL bytea_output = 'hex'");
      await transaction.unsafe("SET LOCAL DateStyle = 'ISO, YMD'");
      await transaction.unsafe("SET LOCAL intervalstyle = 'iso_8601'");
      await transaction.unsafe('SET LOCAL extra_float_digits = 3');
      return transaction.unsafe(sourceQuery, phase.fact ? [phase.source.identity, phase.fact.idColumn, phase.fact.recordedAtColumn, phase.fact.bodyColumn] : [phase.source.identity]);
    };
    // Attempt admission changes on retry; the retained conversion intent does
    // not. Bind the attempt in the signed request, not in its replay identity.
    const previous = await transaction.unsafe(
      `SELECT digest, name, source_key, source_digest${owningSnapshot ? ', recovery_data' : ''} FROM public.archimancy_migration_history WHERE migration_kind = 'native-recovery' AND migration_key = $1 FOR UPDATE`,
      [phase.key],
    );
    if (previous.length > 1 || (previous.length === 1
      && (previous[0]?.digest !== correspondenceDigest || previous[0]?.name !== invocation.id
        || previous[0]?.source_key !== phase.source.key || previous[0]?.source_digest !== phase.source.digest))) {
      throw new Error('POSTGRES_MIGRATION_CORRESPONDENCE_CONFLICT');
    }
    const retirementRows = await transaction.unsafe("SELECT digest, name, source_key, source_digest FROM archimancy_migration_history WHERE migration_kind = 'native-retirement' AND migration_key = $1 FOR UPDATE", [phase.key]);
    let rows = await readSource();
    let sourceRetired = false;
    const previousData = previous[0]?.recovery_data;
    if (rows.length === 0 && phase.retirement && !phase.fact && owningSnapshot && previous.length === 1 && retirementRows.length === 1) {
      if (!record(previousData) || previousData.schemaVersion !== 'archimancy.recoveredData/v1alpha1'
        || previousData.correspondenceDigest !== correspondenceDigest
        || previousData.mappingDigest !== phase.mappingDigest
        || canonicalJsonV1String(previousData.source) !== canonicalJsonV1String(phase.source)
        || typeof previousData.originalSourceRow !== 'string') {
        throw new Error('POSTGRES_MIGRATION_RETIRED_DATA_ARCHIVE_MISMATCH');
      }
      rows = [{ source_json: previousData.originalSourceRow }];
      sourceRetired = true;
    }
    if (rows.length === 0 && phase.retirement && phase.fact && previous.length === 1 && retirementRows.length === 1) {
      // Missing source is not authority. Only the real private archive joined
      // to its successful original owning result can reopen a retired phase.
      const archived = await transaction.unsafe(
        "SELECT outbox.envelope FROM archimancy_event_outbox outbox JOIN archimancy_command_inbox inbox ON inbox.scope = outbox.scope JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE outbox.envelope->'recovery'->>'phaseKey' = $1 AND inbox.message_id = $2 AND inbox.idempotency_key = $3 AND inbox.binding_id = $4 AND inbox.model = $5 AND inbox.target_key = $6 AND result.error IS NULL AND result.model_deleted = false AND result.model_snapshot IS NOT NULL FOR UPDATE OF outbox, inbox, result",
        [phase.key, invocation.id, idempotencyKey, operation.bindingId, operation.model.name, targetKey],
      );
      const envelope = archived[0]?.envelope;
      const provenance = record(envelope) ? envelope.recovery : undefined;
      if (archived.length !== 1 || !record(envelope) || !record(provenance)
        || provenance.phaseKey !== phase.key || provenance.mappingDigest !== phase.mappingDigest
        || canonicalJsonV1String(provenance.source) !== canonicalJsonV1String(phase.source)
        || provenance.publicationDisposition !== 'withheld/v1'
        || typeof provenance.originalSourceRow !== 'string') throw new Error('POSTGRES_MIGRATION_RETIRED_ARCHIVE_MISMATCH');
      rows = [{ source_json: provenance.originalSourceRow, original_id: envelope.id, original_time: envelope.recordedAt,
        original_body: provenance.originalBody, original_body_type: phase.fact.bodyFormat === 'text/v1' ? 'text' : 'jsonb' }];
      sourceRetired = true;
    }
    if (rows.length !== 1 || sourceRowDigest(rows[0]) !== phase.source.rowDigest) {
      throw new Error('POSTGRES_MIGRATION_SOURCE_ROW_MISMATCH');
    }
    if (!sourceRetired && retirementRows.length !== 0) throw new Error('POSTGRES_MIGRATION_RETIRED_SOURCE_RESURRECTED');
    const readTargetResult = () => transaction.unsafe(
      'SELECT result.model_snapshot FROM public.archimancy_command_inbox inbox JOIN public.archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = $1 AND inbox.idempotency_key = $2 AND inbox.binding_id = $3 AND inbox.model = $4 AND inbox.target_key = $5 AND result.error IS NULL AND result.model_deleted = false AND result.model_snapshot IS NOT NULL FOR UPDATE OF inbox, result',
      [invocation.id, idempotencyKey, operation.bindingId, operation.model.name, targetKey],
    );
    // Never enter the mutation kernel on a retired source without its actual
    // successful result. Checking `replayed` only AFTER execution is too late:
    // a missing result could dispatch authored code before eventual rollback.
    if (sourceRetired && (await readTargetResult()).length !== 1) throw new Error('POSTGRES_MIGRATION_RETIRED_TARGET_CORRESPONDENCE_REQUIRED');
    // A current canonical receipt for the actual native input is required too;
    // the phase receipt authorizes the complete source/binding/attempt request.
    const admitted = await authorize(input, transaction);
    if (!admitted.allowed || admitted.receipt.matchedGrantIds.length === 0) {
      throw new Error('POSTGRES_MIGRATION_CURRENT_GRANT_DENIED');
    }
    let fact: AdmittedFact | undefined;
    if (phase.fact) {
      const row = rows[0];
      if (typeof row?.original_id !== 'string' || !row.original_id.trim()
        || typeof row.original_time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u.test(row.original_time)
        || !Number.isFinite(Date.parse(row.original_time))
        || row.original_body_type !== (phase.fact.bodyFormat === 'text/v1' ? 'text' : 'jsonb')
        || typeof row.original_body !== 'string' || Buffer.byteLength(row.original_body, 'utf8') > 262_144
        || typeof row.source_json !== 'string') {
        throw new Error('POSTGRES_MIGRATION_ORIGINAL_FACT_INVALID');
      }
      fact = Object.freeze({
        // typecast: only this locked, canonically admitted phase creates the opaque identity.
        capability: Object.freeze({}) as ApplicationAdmittedMigrationSource,
        commandId: invocation.id, bindingId: operation.bindingId, eventId: phase.fact.eventId, id: row.original_id, recordedAt: row.original_time,
        provenance: Object.freeze({ schemaVersion: 'archimancy.recoveredFact/v1alpha1', publicationDisposition: 'withheld/v1',
          phaseKey: phase.key, mappingDigest: phase.mappingDigest, source: Object.freeze({ ...phase.source }),
          originalBody: row.original_body, originalBodyFormat: phase.fact.bodyFormat,
          originalBodyDigest: `sha256:${createHash('sha256').update(row.original_body, 'utf8').digest('hex')}`,
          originalSourceRow: row.source_json }),
      });
      if (admittedFacts.has(transaction)) throw new Error('POSTGRES_MIGRATION_NESTED_ISSUER_FORBIDDEN');
      if (!sourceRetired) admittedFacts.set(transaction, fact);
    }
    if (Reflect.get(operation, 'recordSnapshot') === false) {
      throw new Error('COMMAND_RESULT_SNAPSHOT_REQUIRED_FOR_MIGRATION_RECOVERY: Migration backfill requires model_snapshot IS NOT NULL.');
    }
    let result: Awaited<ReturnType<typeof executePostgresModelCommand>>;
    try {
    result = await executePostgresModelCommand({
      ...operation, recordSnapshot: true, transaction,
      message: { id: invocation.id, input, targetKey, idempotencyKey, attempt,
        authorizationReceipt: admitted.receipt,
        context: { values: invocation.admission.trustedContext,
          digest: invocation.authorizationReceipt.trustedContextDigest, changeScopes },
      },
      revalidateAuthorization: async (_receipt, _boundary, context) => {
        await checkCurrent(context.transaction);
        return { allowed: true };
      },
    });
    } finally { admittedFacts.delete(transaction); }
    if (sourceRetired && !result.replayed) throw new Error('POSTGRES_MIGRATION_RETIRED_REDISPATCH_FORBIDDEN');
    let factCorrespondenceDigest: string | undefined;
    let targetCorrespondenceDigest: string | undefined;
    let dataArchive: Record<string, unknown> | undefined;
    let dataCorrespondenceDigest: string | undefined;
    if (!fact && owningSnapshot) {
      const targets = await readTargetResult();
      if (targets.length !== 1) throw new Error('POSTGRES_MIGRATION_DATA_TARGET_CORRESPONDENCE_REQUIRED');
      targetCorrespondenceDigest = digest({ kind: 'native-target/v1', bindingId: operation.bindingId, model: operation.model.name, targetKey, snapshot: targets[0]?.model_snapshot });
      dataArchive = { schemaVersion: 'archimancy.recoveredData/v1alpha1', mappingDigest: phase.mappingDigest,
        correspondenceDigest, targetCorrespondenceDigest, source: phase.source, originalSourceRow: rows[0]?.source_json };
      if (Buffer.byteLength(canonicalJsonV1String(dataArchive), 'utf8') > 524_288) throw new Error('POSTGRES_MIGRATION_DATA_ARCHIVE_BUDGET_EXCEEDED');
      dataCorrespondenceDigest = digest(dataArchive);
      if (previous.length === 1 && canonicalJsonV1String(previousData) !== canonicalJsonV1String(dataArchive)) {
        throw new Error('POSTGRES_MIGRATION_DATA_ARCHIVE_CORRESPONDENCE_CONFLICT');
      }
    }
    if (fact) {
      const correspondence = await transaction.unsafe(
        'SELECT outbox.envelope, outbox.payload, outbox.published_at, result.model_snapshot FROM archimancy_event_outbox outbox JOIN archimancy_command_inbox inbox ON inbox.scope = outbox.scope JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE outbox.id = $1 AND inbox.message_id = $2 AND inbox.idempotency_key = $3 AND inbox.binding_id = $4 AND inbox.model = $5 AND inbox.target_key = $6 AND result.error IS NULL AND result.model_deleted = false AND result.model_snapshot IS NOT NULL FOR UPDATE OF outbox, inbox, result',
        [fact.id, invocation.id, idempotencyKey, operation.bindingId, operation.model.name, targetKey],
      );
      const row = correspondence[0];
      const envelope = row?.envelope;
      if (correspondence.length !== 1 || row?.published_at !== null
        || !envelope || typeof envelope !== 'object' || Array.isArray(envelope)
        || Reflect.get(envelope, 'id') !== fact.id || Reflect.get(envelope, 'recordedAt') !== fact.recordedAt
        || Reflect.get(envelope, 'causationId') !== invocation.id
        || canonicalJsonV1String(Reflect.get(envelope, 'payload')) !== canonicalJsonV1String(row.payload)
        || canonicalJsonV1String(Reflect.get(envelope, 'recovery')) !== canonicalJsonV1String(fact.provenance)) {
        throw new Error('POSTGRES_MIGRATION_FACT_CORRESPONDENCE_MISMATCH');
      }
      factCorrespondenceDigest = digest({ kind: 'native-fact/v1', envelope, payload: row.payload });
      targetCorrespondenceDigest = digest({ kind: 'native-target/v1', bindingId: operation.bindingId, model: operation.model.name, targetKey, snapshot: row.model_snapshot });
      const retained = await transaction.unsafe("SELECT digest, name, source_key, source_digest FROM archimancy_migration_history WHERE migration_kind = 'native-fact' AND migration_key = $1 FOR UPDATE", [phase.key]);
      if (retained.length > 1 || (previous.length !== 0 && retained.length !== 1)
        || (retained.length === 1 && (retained[0]?.digest !== factCorrespondenceDigest || retained[0]?.name !== invocation.id
          || retained[0]?.source_key !== phase.source.key || retained[0]?.source_digest !== phase.source.digest))) {
        throw new Error('POSTGRES_MIGRATION_FACT_CORRESPONDENCE_CONFLICT');
      }
    }
    const finalRows = await readSource();
    if (sourceRetired ? finalRows.length !== 0 : finalRows.length !== 1 || sourceRowDigest(finalRows[0]) !== phase.source.rowDigest) {
      throw new Error('POSTGRES_MIGRATION_SOURCE_CHANGED');
    }
    // The owning kernel throws its real rejection; no correspondence is
    // recorded for a rejected native operation.
    await checkPreparation();
    await checkCurrent(transaction);
    if (previous.length === 0) {
      if (factCorrespondenceDigest) await transaction.unsafe(
        "INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest) VALUES ($1, $2, 'native-fact', $3, $4, $5)",
        [factCorrespondenceDigest, invocation.id, phase.key, phase.source.key, phase.source.digest],
      );
      if (owningSnapshot) await transaction.unsafe(
        "INSERT INTO public.archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest, recovery_data) VALUES ($1, $2, 'native-recovery', $3, $4, $5, $6::jsonb)",
        [correspondenceDigest, invocation.id, phase.key, phase.source.key, phase.source.digest, dataArchive ? JSON.stringify(dataArchive) : null],
      );
      else await transaction.unsafe(
          "INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest) VALUES ($1, $2, 'native-recovery', $3, $4, $5)",
          [correspondenceDigest, invocation.id, phase.key, phase.source.key, phase.source.digest],
        );
    }
    if (phase.retirement) {
      if ((!factCorrespondenceDigest && !dataCorrespondenceDigest) || !targetCorrespondenceDigest) throw new Error('POSTGRES_MIGRATION_RETIREMENT_CORRESPONDENCE_REQUIRED');
      const retirementDigest = digest({ kind: 'native-retirement/v1', correspondenceDigest,
        ...(factCorrespondenceDigest ? { factCorrespondenceDigest } : { dataCorrespondenceDigest }), targetCorrespondenceDigest });
      if (sourceRetired) {
        const retired = retirementRows[0];
        if (retired?.digest !== retirementDigest || retired.name !== invocation.id
          || retired.source_key !== phase.source.key || retired.source_digest !== phase.source.digest) {
          throw new Error('POSTGRES_MIGRATION_RETIREMENT_CORRESPONDENCE_CONFLICT');
        }
      } else {
        await checkCurrent(transaction);
        const removed = await transaction.unsafe(`DELETE FROM ${sourceSchema}.${table} AS source_row WHERE ${identityColumn} = $1 RETURNING to_jsonb(source_row)::text AS source_json`, [phase.source.identity]);
        if (removed.length !== 1 || sourceRowDigest(removed[0]) !== phase.source.rowDigest) throw new Error('POSTGRES_MIGRATION_RETIREMENT_SOURCE_CHANGED');
        await checkCurrent(transaction);
        await transaction.unsafe("INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest) VALUES ($1, $2, 'native-retirement', $3, $4, $5)",
          [retirementDigest, invocation.id, phase.key, phase.source.key, phase.source.digest]);
      }
    }
    await checkCurrent(transaction);
    const retainedCorrespondenceDigest = digest({ correspondenceDigest,
      ...(targetCorrespondenceDigest ? { targetCorrespondenceDigest } : {}),
      ...(factCorrespondenceDigest ? { factCorrespondenceDigest } : {}),
      ...(dataCorrespondenceDigest ? { dataCorrespondenceDigest } : {}) });
    return { ...result, correspondenceDigest, retainedCorrespondenceDigest, retired: phase.retirement !== undefined };
  };
  return { run: runParticipant, checkCurrent };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tableKey(table: { readonly schema: string; readonly table: string }): string {
  return canonicalJsonV1String([table.schema, table.table]);
}

/**
 * @internal One catalog fingerprint, not an ownership or retirement receipt.
 * v1 hashes exact server JSONB text. Object OIDs deliberately bind this retained
 * database incarnation; statistics, row counts and physical rewrite counters
 * are excluded. Both the owning effect checker and its source tests reuse it.
 */
export async function readApplicationPostgresMigrationTableStructure(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  table: { readonly schema: string; readonly table: string },
) {
  identifier(table.schema); identifier(table.table);
  await transaction.unsafe('SET LOCAL search_path = pg_catalog, public');
  const rows = await transaction.unsafe(`
WITH relation AS (
  SELECT c.*, n.nspname, n.oid AS namespace_oid, n.nspowner, n.nspacl FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2
), constraints AS (
  SELECT c.* FROM pg_catalog.pg_constraint c, relation r WHERE c.conrelid = r.oid
), indexes AS (
  SELECT i.*, c.relname, c.relkind, c.relowner, c.relacl, c.reloptions FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid, relation r WHERE i.indrelid = r.oid
), intrinsic AS (
  SELECT 'pg_class' AS catalog, oid AS id FROM relation
  UNION SELECT 'pg_type', reltype FROM relation WHERE reltype <> 0
  UNION SELECT 'pg_type', t.typarray FROM pg_catalog.pg_type t, relation r WHERE t.oid = r.reltype AND t.typarray <> 0
  UNION SELECT 'pg_constraint', oid FROM constraints WHERE contype IN ('p', 'u', 'c')
  UNION SELECT 'pg_attrdef', d.oid FROM pg_catalog.pg_attrdef d, relation r WHERE d.adrelid = r.oid
  UNION SELECT 'pg_class', indexrelid FROM indexes
  UNION SELECT 'pg_class', reltoastrelid FROM relation WHERE reltoastrelid <> 0
  UNION SELECT 'pg_class', i.indexrelid FROM pg_catalog.pg_index i, relation r WHERE i.indrelid = r.reltoastrelid AND r.reltoastrelid <> 0
), objects AS (
  SELECT catalog, id, ('pg_catalog.' || catalog)::regclass::oid AS classid FROM intrinsic
), dependencies AS (
  SELECT d.*, dc.relname AS catalog, rc.relname AS refcatalog,
    EXISTS (SELECT 1 FROM objects o WHERE o.classid = d.classid AND o.id = d.objid) AS covered_object,
    EXISTS (SELECT 1 FROM objects o WHERE o.classid = d.refclassid AND o.id = d.refobjid) AS covered_reference,
    (d.deptype = 'n' AND (
      (d.refclassid = 'pg_catalog.pg_namespace'::regclass AND d.refobjid = r.namespace_oid)
      OR (d.refobjid < 16384 AND d.refclassid IN ('pg_catalog.pg_type'::regclass, 'pg_catalog.pg_proc'::regclass, 'pg_catalog.pg_collation'::regclass, 'pg_catalog.pg_am'::regclass))
    )) AS allowed_external_reference
  FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_class dc ON dc.oid = d.classid JOIN pg_catalog.pg_class rc ON rc.oid = d.refclassid, relation r
  WHERE EXISTS (SELECT 1 FROM objects o WHERE (o.classid = d.classid AND o.id = d.objid) OR (o.classid = d.refclassid AND o.id = d.refobjid))
)
SELECT r.oid::text AS relation_id, pg_catalog.pg_get_userbyid(r.relowner) AS owner_role, current_user AS current_role,
  (r.relkind = 'r' AND r.relpersistence = 'p' AND r.reloftype = 0 AND NOT r.relispartition AND NOT r.relisshared
    AND r.relreplident = 'd' AND r.reltablespace = 0
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = r.oid OR i.inhparent = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite w WHERE w.ev_class = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE (c.conrelid = r.oid AND c.contype NOT IN ('p', 'u', 'c')) OR c.confrelid = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = r.oid AND a.attnum > 0 AND (a.attisdropped OR a.attidentity <> '' OR a.attgenerated <> ''))
    AND NOT EXISTS (SELECT 1 FROM indexes i WHERE i.relkind <> 'i' OR NOT i.indisvalid OR NOT i.indisready OR NOT i.indislive OR i.indexprs IS NOT NULL OR i.indpred IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM dependencies d WHERE NOT d.covered_object OR d.deptype NOT IN ('n', 'a', 'i') OR NOT (d.covered_reference OR d.allowed_external_reference))
  ) AS supported,
  jsonb_build_object(
    'schemaVersion', 'archimancy.sourceTableStructure/v1alpha1', 'database', current_database(), 'schema', r.nspname, 'table', r.relname,
    'namespace', jsonb_build_object('oid', r.namespace_oid::text, 'owner', r.nspowner::text, 'acl', r.nspacl::text),
    'relation', jsonb_build_object('oid', r.oid::text, 'namespace', r.namespace_oid::text, 'rowType', r.reltype::text, 'owner', r.relowner::text,
      'kind', r.relkind, 'persistence', r.relpersistence, 'rowSecurity', r.relrowsecurity, 'forceRowSecurity', r.relforcerowsecurity,
      'acl', r.relacl::text, 'options', r.reloptions, 'accessMethod', r.relam::text, 'replicaIdentity', r.relreplident, 'toast', r.reltoastrelid::text),
    'columns', (SELECT coalesce(jsonb_agg(jsonb_build_object('number', a.attnum, 'name', a.attname, 'type', a.atttypid::text,
      'typmod', a.atttypmod, 'collation', a.attcollation::text, 'required', a.attnotnull, 'identity', a.attidentity, 'generated', a.attgenerated,
      'storage', a.attstorage, 'compression', a.attcompression, 'options', a.attoptions, 'foreignOptions', a.attfdwoptions,
      'acl', a.attacl::text, 'default', pg_catalog.pg_get_expr(d.adbin, d.adrelid, false)) ORDER BY a.attnum), '[]'::jsonb)
      FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = r.oid AND a.attnum > 0),
    'constraints', (SELECT coalesce(jsonb_agg(jsonb_build_object('oid', c.oid::text, 'name', c.conname, 'type', c.contype,
      'valid', c.convalidated, 'definition', pg_catalog.pg_get_constraintdef(c.oid, false)) ORDER BY c.oid), '[]'::jsonb) FROM constraints c),
    'indexes', (SELECT coalesce(jsonb_agg(jsonb_build_object('oid', i.indexrelid::text, 'name', i.relname, 'owner', i.relowner::text,
      'acl', i.relacl::text, 'options', i.reloptions, 'unique', i.indisunique, 'primary', i.indisprimary,
      'valid', i.indisvalid, 'ready', i.indisready, 'live', i.indislive, 'definition', pg_catalog.pg_get_indexdef(i.indexrelid)) ORDER BY i.indexrelid), '[]'::jsonb) FROM indexes i),
    'objects', (SELECT jsonb_agg(jsonb_build_object('catalog', o.catalog, 'oid', o.id::text) ORDER BY o.catalog, o.id) FROM objects o),
    'dependencies', (SELECT coalesce(jsonb_agg(jsonb_build_object('catalog', d.catalog, 'oid', d.objid::text, 'column', d.objsubid,
      'refcatalog', d.refcatalog, 'refoid', d.refobjid::text, 'refcolumn', d.refobjsubid, 'type', d.deptype) ORDER BY d.classid,d.objid,d.objsubid,d.refclassid,d.refobjid,d.refobjsubid,d.deptype), '[]'::jsonb) FROM dependencies d),
    'rowTypes', (SELECT coalesce(jsonb_agg(jsonb_build_object('oid', t.oid::text, 'owner', t.typowner::text, 'acl', t.typacl::text,
      'name', t.typname, 'kind', t.typtype, 'relation', t.typrelid::text, 'array', t.typarray::text, 'element', t.typelem::text) ORDER BY t.oid), '[]'::jsonb)
      FROM pg_catalog.pg_type t JOIN objects o ON o.catalog = 'pg_type' AND o.id = t.oid),
    'toastObjects', (SELECT coalesce(jsonb_agg(jsonb_build_object('oid', c.oid::text, 'name', c.relname, 'owner', c.relowner::text,
      'kind', c.relkind, 'acl', c.relacl::text, 'options', c.reloptions,
      'index', CASE WHEN c.relkind = 'i' THEN pg_catalog.pg_get_indexdef(c.oid) ELSE NULL END) ORDER BY c.oid), '[]'::jsonb)
      FROM pg_catalog.pg_class c JOIN objects o ON o.catalog = 'pg_class' AND o.id = c.oid WHERE c.relnamespace = 'pg_toast'::regnamespace)
  )::text AS structural_json FROM relation r`, [table.schema, table.table]);
  if (rows.length === 0) return undefined;
  const row = rows[0];
  if (rows.length !== 1 || typeof row?.structural_json !== 'string' || Buffer.byteLength(row.structural_json) > 262_144
    || typeof row.owner_role !== 'string' || typeof row.current_role !== 'string' || typeof row.relation_id !== 'string'
    || typeof row.supported !== 'boolean') throw new Error('POSTGRES_MIGRATION_TABLE_STRUCTURE_INVALID');
  return { structuralJson: row.structural_json, schemaDigest: `sha256:${createHash('sha256').update(row.structural_json, 'utf8').digest('hex')}`,
    ownerRole: row.owner_role, currentRole: row.current_role, relationId: row.relation_id, supported: row.supported };
}

function identifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) || value.startsWith('archimancy_')) {
    throw new Error('POSTGRES_MIGRATION_SOURCE_IDENTIFIER_INVALID');
  }
  return `"${value}"`;
}

function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;
}

function sourceRowDigest(row: Record<string, unknown> | undefined): string {
  const value = row?.source_json;
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 262_144) {
    throw new Error('POSTGRES_MIGRATION_SOURCE_ENCODING_INVALID');
  }
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}
