// typecast-file-boundary: benchmark rows come from fixed catalog queries on a throwaway database owned by this script.
/**
 * Write-amplification benchmark for the PostgreSQL command kernel.
 *
 * One logical operation is a "document with child facts": one admitted edit of
 * a document row that, inside the same transaction, creates `--facts` child
 * fact rows and `--values` child value rows through nested model operations
 * (the way `Model.edit(...)` composes `Child.create(...)` today), each with a
 * declared lifecycle event and history.
 *
 * It reports PostgreSQL WAL bytes per logical operation from the
 * `pg_current_wal_lsn()` delta, WAL records and full-page images from
 * `pg_stat_wal`, and rows written per table. A throwaway cluster is created
 * with the local PostgreSQL binaries unless ARCHIMANCY_WRITE_BENCH_DATABASE_URL
 * names an existing empty database.
 *
 * Usage:
 *   bun scripts/benchmark-write-amplification.ts [--documents 200] [--facts 20]
 *     [--values 4] [--checkpoint-every 10] [--wal-compression off|pglz|lz4|zstd]
 *     [--child-records recorded|plain]
 *     [--label name] [--json out.json]
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationRuntimeModelContract } from '../packages/archimancy/src/application-models.js';
import {
  executePostgresModelCommand,
  type FunctionNativePostgresNestedOperation,
} from '../packages/archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../packages/archimancy/src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../packages/archimancy/src/postgres-runtime-loader.js';
import { createApplicationFunctionNativeOperationHandle } from '../packages/archimancy/src/stream-worker-runtime.js';
import { frameworkMigrationSql } from '../packages/compiler/src/application-migrations/script.js';

interface Options {
  readonly documents: number;
  readonly facts: number;
  readonly values: number;
  readonly checkpointEvery: number;
  readonly walCompression: 'off' | 'pglz' | 'lz4' | 'zstd';
  /** `recorded`: each child write declares history and a lifecycle event; `plain`: neither. */
  readonly childRecords: 'recorded' | 'plain';
  /** `row`: one archimancy_model_changes row per write; `invalidation`: coalesce per (model, scope) per tx. */
  readonly changeLogGranularity: 'row' | 'invalidation';
  readonly warmup: number;
  readonly label: string;
  readonly json?: string;
}

function option(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value) || value < 0) throw new Error(`--${name} must be a non-negative integer.`);
  return value;
}

function walCompressionOption(value: string): Options['walCompression'] {
  if (value === 'off' || value === 'pglz' || value === 'lz4' || value === 'zstd') return value;
  throw new Error('--wal-compression must be off, pglz, lz4 or zstd.');
}

function stringOption(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? undefined : process.argv[index + 1];
}

const jsonOutput = stringOption('json');
const options: Options = {
  documents: option('documents', 200),
  facts: option('facts', 20),
  values: option('values', 4),
  checkpointEvery: option('checkpoint-every', 10),
  walCompression: walCompressionOption(stringOption('wal-compression') ?? 'off'),
  childRecords: stringOption('child-records') === 'plain' ? 'plain' : 'recorded',
  changeLogGranularity: stringOption('change-log-granularity') === 'invalidation' ? 'invalidation' : 'row',
  warmup: option('warmup', 20),
  label: stringOption('label') ?? 'current',
  ...(jsonOutput ? { json: jsonOutput } : {}),
};

const bookkeepingTables = [
  'archimancy_command_inbox',
  'archimancy_command_admissions',
  'archimancy_command_results',
  'archimancy_model_transitions',
  'archimancy_model_history',
  'archimancy_event_outbox',
  'archimancy_command_outbox',
  'archimancy_public_stream_events',
  'archimancy_model_changes',
] as const;
const domainTables = ['bench_documents', 'bench_facts', 'bench_values'] as const;

function nativeModel(name: string, table: string, columns: readonly { readonly property: string; readonly column: string; readonly valueType: string; readonly nullable?: boolean }[]): ApplicationRuntimeModelContract {
  return {
    name,
    tableName: table,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application',
    secretName: 'application-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_WRITE_BENCH_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
    storageShape: 'native-relational',
    nativeRelational: {
      schema: 'public',
      identity: { property: 'id', column: 'id' },
      revision: { property: 'revision', column: 'revision' },
      columns: columns.map(column => ({
        property: column.property,
        column: column.column,
        logicalType: column.valueType,
        nullable: column.nullable ?? false,
      })),
    },
  };
}

const documentModel = nativeModel('BenchDocument', 'bench_documents', [
  { property: 'id', column: 'id', valueType: 'string' },
  { property: 'title', column: 'title', valueType: 'string' },
  { property: 'status', column: 'status', valueType: 'string' },
  { property: 'factCount', column: 'fact_count', valueType: 'number' },
  { property: 'body', column: 'body', valueType: 'json' },
  { property: 'revision', column: 'revision', valueType: 'string' },
]);
const factModel = nativeModel('BenchFact', 'bench_facts', [
  { property: 'id', column: 'id', valueType: 'string' },
  { property: 'documentId', column: 'document_id', valueType: 'string' },
  { property: 'ordinal', column: 'ordinal', valueType: 'number' },
  { property: 'subject', column: 'subject', valueType: 'string' },
  { property: 'predicate', column: 'predicate', valueType: 'string' },
  { property: 'value', column: 'value', valueType: 'json' },
  { property: 'confidence', column: 'confidence', valueType: 'number' },
  { property: 'revision', column: 'revision', valueType: 'string' },
]);
const valueModel = nativeModel('BenchValue', 'bench_values', [
  { property: 'id', column: 'id', valueType: 'string' },
  { property: 'documentId', column: 'document_id', valueType: 'string' },
  { property: 'kind', column: 'kind', valueType: 'string' },
  { property: 'value', column: 'value', valueType: 'json' },
  { property: 'revision', column: 'revision', valueType: 'string' },
]);

const domainSchema = [
  'CREATE TABLE bench_documents (id text PRIMARY KEY, title text NOT NULL, status text NOT NULL, fact_count integer NOT NULL, body jsonb NOT NULL, revision text NOT NULL)',
  'CREATE TABLE bench_facts (id text PRIMARY KEY, document_id text NOT NULL, ordinal integer NOT NULL, subject text NOT NULL, predicate text NOT NULL, value jsonb NOT NULL, confidence double precision NOT NULL, revision text NOT NULL)',
  'CREATE INDEX bench_facts_document ON bench_facts (document_id, ordinal)',
  'CREATE TABLE bench_values (id text PRIMARY KEY, document_id text NOT NULL, kind text NOT NULL, value jsonb NOT NULL, revision text NOT NULL)',
  'CREATE INDEX bench_values_document ON bench_values (document_id)',
];

const context = Object.freeze({
  values: {},
  digest: 'c'.repeat(64),
  changeScopes: { global: 'd'.repeat(64) },
});

function lifecycleEvent(model: string) {
  return {
    id: `models.${model}.created.v1`,
    name: `models.${model}.created`,
    version: 'v1',
  };
}

function nestedCreate(model: ApplicationRuntimeModelContract): FunctionNativePostgresNestedOperation {
  const created = lifecycleEvent(model.name);
  const recorded = options.childRecords === 'recorded';
  return {
    operationId: `models.${model.name}.create.v1`,
    bindingId: `${model.name}.create`,
    operation: 'create',
    command: { name: `models.${model.name}.create`, version: 'v1' },
    errors: [],
    schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
    model,
    models: [model],
    selfRead: false,
    historyModels: recorded ? [model.name] : [],
    retry: { mode: 'never' },
    history: recorded,
    // typecast: the benchmark event definition carries only the identity fields the kernel reads.
    outbox: recorded ? [created as never] : [],
    changeLogGranularity: options.changeLogGranularity,
    commands: [],
    ordering: 'serial',
    initialize: input => input,
    async handler(target, _input, commandContext) {
      // typecast: same erased event definition as the declared outbox above.
      if (recorded) commandContext.emit(created as never, { operation: 'create', identity: target.id, value: target.value });
      return {};
    },
  };
}

function handle(model: ApplicationRuntimeModelContract) {
  return createApplicationFunctionNativeOperationHandle<{ readonly id: string } & Record<string, unknown>, object>({
    operation: {
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: `models.${model.name}.create.v1`,
      model: model.name,
      name: 'create',
      operation: 'create',
      transport: 'command',
    },
    command: { id: `models.${model.name}.create.v1` },
    key: input => input.id,
  });
}

const createFact = handle(factModel);
const createValue = handle(valueModel);
const nestedOperations = [nestedCreate(factModel), nestedCreate(valueModel)];
const documentUpdated = lifecycleEvent('BenchDocument');

function factValue(document: number, ordinal: number): Record<string, unknown> {
  return {
    text: `Observed fact ${ordinal} of document ${document} with a moderately sized description of what was seen.`,
    unit: ordinal % 3 === 0 ? 'count' : 'label',
    sources: [`source-${document % 17}`, `source-${(document + ordinal) % 23}`],
    attributes: { rank: ordinal, weight: (ordinal * 7) % 11, tags: ['alpha', 'beta', 'gamma'].slice(0, (ordinal % 3) + 1) },
  };
}

async function observeDocument(sql: ApplicationPostgresSql, document: number): Promise<void> {
  const id = `document-${document}`;
  await sql.begin(transaction => executePostgresModelCommand<Record<string, unknown>, object, object, object>({
    bindingId: 'bench.observe',
    command: { name: 'function-native.bench.observe', version: 'v1' },
    model: documentModel,
    models: [documentModel, factModel, valueModel],
    selfRead: true,
    history: true,
    // typecast: the benchmark event definition carries only the identity fields the kernel reads.
    outbox: [documentUpdated as never],
    changeLogGranularity: options.changeLogGranularity,
    commands: [],
    atomicOperations: nestedOperations,
    ordering: 'serial',
    missing: 'allow',
    retry: { mode: 'never' },
    preserveUnchangedTarget: true,
    message: {
      id: `observation-${document}`,
      input: { document: id },
      targetKey: id,
      idempotencyKey: `observation-${document}`,
      recordedAt: new Date(Date.UTC(2026, 11, 7, 12, 0, document)).toISOString(),
      context,
    },
    transaction,
    async handler(target, _input, commandContext) {
      target.patch({ spec: { id, title: `Document ${document}`, status: 'observed', factCount: options.facts, body: { summary: `Summary of document ${document}`, language: 'en', length: 1200 + document }, revision: 'pending' } });
      for (let ordinal = 0; ordinal < options.facts; ordinal += 1) {
        await createFact({ id: `${id}-fact-${ordinal}`, documentId: id, ordinal, subject: `subject-${ordinal % 5}`, predicate: `predicate-${ordinal % 9}`, value: factValue(document, ordinal), confidence: 0.5 + ((ordinal % 5) / 10), revision: 'pending' });
      }
      for (let ordinal = 0; ordinal < options.values; ordinal += 1) {
        await createValue({ id: `${id}-value-${ordinal}`, documentId: id, kind: `kind-${ordinal}`, value: { fields: Array.from({ length: 8 }, (_, index) => ({ name: `field-${index}`, value: `value-${document}-${ordinal}-${index}` })) }, revision: 'pending' });
      }
      // typecast: same erased event definition as the declared outbox above.
      commandContext.emit(documentUpdated as never, { operation: 'create', identity: id, value: target.value });
      return { facts: options.facts, values: options.values };
    },
  }));
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startThrowawayPostgres(): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-write-bench-'));
  const data = join(directory, 'data');
  const init = spawnSync('initdb', ['-D', data, '-U', 'bench', '--auth=trust', '--no-sync', '-E', 'UTF8'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
  const port = await freePort();
  const settings = [
    `-p ${port}`, "-c listen_addresses='127.0.0.1'", "-c unix_socket_directories=''", '-c fsync=off',
    '-c full_page_writes=on', '-c wal_level=replica', '-c checkpoint_timeout=1h', '-c max_wal_size=16GB',
    '-c shared_buffers=256MB', '-c synchronous_commit=off', '-c wal_keep_size=8GB',
    `-c wal_compression=${options.walCompression}`,
  ].join(' ');
  const start = spawnSync('pg_ctl', ['-D', data, '-o', settings, '-l', join(directory, 'postgres.log'), '-w', 'start'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (start.status !== 0) throw new Error(`pg_ctl start failed: ${start.stderr}`);
  return {
    url: `postgres://bench@127.0.0.1:${port}/postgres`,
    stop: async () => {
      await new Promise<void>((resolve) => {
        spawn('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' }).once('exit', () => resolve());
      });
      if (!process.env.ARCHIMANCY_WRITE_BENCH_KEEP) await rm(directory, { recursive: true, force: true });
    },
  };
}

async function scalar(sql: ApplicationPostgresSql, query: string): Promise<string> {
  const rows = await sql.unsafe(query);
  return String(Object.values(rows[0] ?? {})[0]);
}

async function tableCounts(sql: ApplicationPostgresSql): Promise<Record<string, { readonly rows: number; readonly bytes: number }>> {
  const result: Record<string, { readonly rows: number; readonly bytes: number }> = {};
  for (const table of [...bookkeepingTables, ...domainTables]) {
    const exists = await scalar(sql, `SELECT to_regclass('${table}') IS NOT NULL`);
    if (exists !== 'true') continue;
    const rows = Number(await scalar(sql, `SELECT count(*) FROM ${table}`));
    const bytes = Number(await scalar(sql, `SELECT coalesce(sum(pg_total_relation_size(inhrelid)), 0) + pg_total_relation_size('${table}') FROM pg_inherits WHERE inhparent = '${table}'::regclass`));
    result[table] = { rows, bytes };
  }
  return result;
}

async function walCounters(sql: ApplicationPostgresSql): Promise<{ readonly lsn: string; readonly records: number; readonly fpi: number }> {
  const rows = await sql.unsafe('SELECT pg_current_wal_lsn()::text AS lsn, wal_records, wal_fpi FROM pg_stat_wal');
  const row = rows[0] ?? {};
  return { lsn: String(row.lsn), records: Number(row.wal_records), fpi: Number(row.wal_fpi) };
}

/**
 * WAL bytes attributed to each table (its heap, TOAST and indexes) from
 * pg_walinspect block references. Records that touch several relations are
 * split evenly between them; records without a relation are reported as
 * `(no relation)`.
 */
async function walByTable(sql: ApplicationPostgresSql, start: string, end: string): Promise<Record<string, number>> {
  const available = await scalar(sql, "SELECT count(*) FROM pg_available_extensions WHERE name = 'pg_walinspect'");
  if (available !== '1') return {};
  await sql.unsafe('CREATE EXTENSION IF NOT EXISTS pg_walinspect');
  const rows = await sql.unsafe(`WITH blocks AS (
  SELECT start_lsn, relfilenode, count(*) OVER (PARTITION BY start_lsn) AS refs
  FROM pg_get_wal_block_info($1::pg_lsn, $2::pg_lsn)
), records AS (
  SELECT start_lsn, record_length FROM pg_get_wal_records_info($1::pg_lsn, $2::pg_lsn)
), owners AS (
  SELECT c.relfilenode, coalesce(t.relname, i.relname, c.relname) AS owner
  FROM pg_class c
  LEFT JOIN pg_index x ON x.indexrelid = c.oid
  LEFT JOIN pg_class i ON i.oid = x.indrelid
  LEFT JOIN pg_class t ON t.reltoastrelid = c.oid OR t.reltoastrelid = i.oid
  WHERE c.relfilenode <> 0
)
SELECT coalesce(regexp_replace(owners.owner, '_p[0-9]+$', ''), CASE WHEN blocks.relfilenode IS NULL THEN '(no relation)' ELSE '(other)' END) AS owner,
  sum(records.record_length::numeric / coalesce(blocks.refs, 1))::bigint AS bytes
FROM records
LEFT JOIN blocks ON blocks.start_lsn = records.start_lsn
LEFT JOIN owners ON owners.relfilenode = blocks.relfilenode
GROUP BY 1 ORDER BY 2 DESC`, [start, end]);
  return Object.fromEntries(rows.map(row => [String(row.owner), Number(row.bytes)]));
}

async function main(): Promise<void> {
  const external = process.env.ARCHIMANCY_WRITE_BENCH_DATABASE_URL;
  const server = external ? undefined : await startThrowawayPostgres();
  const url = external ?? server?.url ?? '';
  const sql = await createApplicationPostgresSql(url, { max: 1 });
  try {
    const version = await scalar(sql, 'SHOW server_version');
    await sql.unsafe('SET client_min_messages = warning');
    for (const statement of frameworkMigrationSql([]).split(/;\n\n/)) {
      if (statement.trim()) await sql.unsafe(statement);
    }
    for (const statement of domainSchema) await sql.unsafe(statement);
    for (let document = 0; document < options.warmup; document += 1) await observeDocument(sql, 1_000_000 + document);
    const before = await tableCounts(sql);
    await sql.unsafe('CHECKPOINT');
    await sql.unsafe('SELECT pg_stat_force_next_flush()');
    const start = await walCounters(sql);
    const started = performance.now();
    for (let document = 0; document < options.documents; document += 1) {
      if (options.checkpointEvery > 0 && document > 0 && document % options.checkpointEvery === 0) await sql.unsafe('CHECKPOINT');
      await observeDocument(sql, document);
    }
    const elapsedMs = performance.now() - started;
    await sql.unsafe('SELECT pg_stat_force_next_flush()');
    const end = await walCounters(sql);
    const walBytes = Number(await scalar(sql, `SELECT pg_wal_lsn_diff('${end.lsn}', '${start.lsn}')`));
    const after = await tableCounts(sql);
    const attributed = await walByTable(sql, start.lsn, end.lsn);
    const tables = Object.fromEntries(Object.keys(after).map((table) => [table, {
      rowsPerOperation: round(((after[table]?.rows ?? 0) - (before[table]?.rows ?? 0)) / options.documents),
      bytesPerOperation: Math.round(((after[table]?.bytes ?? 0) - (before[table]?.bytes ?? 0)) / options.documents),
    }]));
    const modelWritesPerOperation = 1 + options.facts + options.values;
    const report = {
      label: options.label,
      postgres: version,
      workload: { documents: options.documents, factsPerDocument: options.facts, valuesPerDocument: options.values, modelWritesPerOperation, checkpointEvery: options.checkpointEvery, walCompression: options.walCompression, childRecords: options.childRecords },
      walBytesPerOperation: Math.round(walBytes / options.documents),
      walBytesPerModelWrite: Math.round(walBytes / options.documents / modelWritesPerOperation),
      walRecordsPerOperation: round((end.records - start.records) / options.documents),
      fullPageImagesPerOperation: round((end.fpi - start.fpi) / options.documents),
      operationsPerSecond: round(options.documents / (elapsedMs / 1000)),
      tables,
      walBytesPerOperationByTable: Object.fromEntries(Object.entries(attributed).map(([table, bytes]) => [table, Math.round(bytes / options.documents)])),
    };
    console.log(JSON.stringify(report, null, 2));
    if (options.json) await writeFile(options.json, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await sql.end({ timeout: 1 });
    await server?.stop();
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

await main();
