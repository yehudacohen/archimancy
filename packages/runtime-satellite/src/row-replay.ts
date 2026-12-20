import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { JsonValue } from '@archimancy/core';

/**
 * Export-and-replay for a binary rollback (design 3.3). The supervisor
 * exports every row the new release committed (model rows, operation records,
 * the command inbox and results, outbox rows), restores the snapshot taken
 * before the migration, and imports the rows into the old release's store. It
 * never re-runs a handler, so every event keeps its envelope id and its local
 * order. Each imported table ends up holding exactly the exported rows. Identity and sequence-owned columns, such as the outbox `sequence`, are written as
 * exported (`OVERRIDING SYSTEM VALUE`) and their sequences reset past the
 * highest value, so the hub's watermark and the clone signal stay right.
 *
 * It works only when the old release's tables can hold the exported rows
 * unchanged; otherwise the import refuses and the fix is forward.
 */
export interface SatelliteRowExport {
  readonly format: 'archimancy.satellite-rows/v1';
  /** Parents before children, by foreign key. */
  readonly tables: readonly SatelliteExportedTable[];
}

export interface SatelliteExportedTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: readonly Readonly<Record<string, JsonValue>>[];
}

export class SatelliteRowImportRefused extends Error {
  readonly code = 'SATELLITE_ROW_IMPORT_REFUSED';
  constructor(message: string) {
    super(`SATELLITE_ROW_IMPORT_REFUSED: ${message} Fix forward with a new release instead.`);
    this.name = 'SatelliteRowImportRefused';
  }
}

/** The store's own migration ledger: the restored snapshot keeps its own. */
const ledgerTables = new Set(['archimancy_satellite_migrations']);

/** Exports every row of the store's tables (or the named ones), in foreign-key order. */
export async function exportSatelliteRows(sql: Pick<ApplicationPostgresSql, 'unsafe'>, options: { readonly tables?: readonly string[] } = {}): Promise<SatelliteRowExport> {
  const all = await tablesOf(sql);
  const wanted = options.tables ?? all.filter(name => !ledgerTables.has(name));
  for (const name of wanted) if (!all.includes(name)) throw new Error(`The store has no table ${name}.`);
  const tables: SatelliteExportedTable[] = [];
  for (const name of await foreignKeyOrder(sql, wanted)) {
    const columns = (await columnsOf(sql, name)).map(column => column.name);
    const keys = await primaryKeyOf(sql, name);
    const order = (keys.length > 0 ? keys : columns).map(identifier).join(', ');
    const rows = await sql.unsafe(`SELECT to_jsonb(t) AS row FROM ${identifier(name)} t ORDER BY ${order}`, []);
    tables.push(Object.freeze({ name, columns, rows: Object.freeze(rows.map(row => jsonRow(row.row))) }));
  }
  return Object.freeze({ format: 'archimancy.satellite-rows/v1', tables: Object.freeze(tables) });
}

/**
 * Imports an export into a restored store, in one transaction. Each exported
 * table's rows replace the snapshot's: a row the newer release deleted is
 * gone after the import, and a table without a primary key gets no
 * duplicates. Tables are emptied children first and filled parents first,
 * by the restored store's own foreign keys; identity columns keep their
 * exported values and their sequences move past them.
 */
export async function importSatelliteRows(sql: Pick<ApplicationPostgresSql, 'begin'>, data: SatelliteRowExport): Promise<{ readonly tables: readonly { readonly name: string; readonly rows: number }[] }> {
  if (data.format !== 'archimancy.satellite-rows/v1') throw new SatelliteRowImportRefused(`unknown export format ${String(data.format)}.`);
  return sql.begin(async transaction => {
    const present = await tablesOf(transaction);
    for (const table of data.tables) {
      if (!present.includes(table.name)) throw new SatelliteRowImportRefused(`the restored store has no table ${table.name}.`);
      const target = await columnsOf(transaction, table.name);
      const names = new Set(target.map(column => column.name));
      const missing = table.columns.filter(column => !names.has(column));
      if (missing.length > 0) throw new SatelliteRowImportRefused(`${table.name} can't hold the exported column ${missing.join(', ')}.`);
      const required = target.filter(column => column.required && !table.columns.includes(column.name));
      if (required.length > 0) throw new SatelliteRowImportRefused(`${table.name} requires ${required.map(column => column.name).join(', ')}, which the export lacks.`);
    }
    const byName = new Map(data.tables.map(table => [table.name, table] as const));
    const ordered = await foreignKeyOrder(transaction, [...byName.keys()]);
    for (const name of [...ordered].reverse()) {
      try {
        await transaction.unsafe(`DELETE FROM ${identifier(name)}`, []);
      } catch (error) {
        // A table outside the export still references these rows.
        throw new SatelliteRowImportRefused(`${name} can't be replaced: ${error instanceof Error ? error.message : String(error)}.`);
      }
    }
    const imported: { name: string; rows: number }[] = [];
    for (const name of ordered) {
      const table = byName.get(name);
      if (!table) continue;
      if (table.rows.length > 0) {
        const identity = (await columnsOf(transaction, name)).filter(column => column.identity).map(column => column.name);
        const columns = table.columns.map(identifier).join(', ');
        await transaction.unsafe(
          `INSERT INTO ${identifier(name)} (${columns}) OVERRIDING SYSTEM VALUE
           SELECT ${columns} FROM jsonb_populate_recordset(NULL::${identifier(name)}, $1::jsonb)`,
          [JSON.stringify(table.rows)],
        );
        for (const column of identity) {
          await transaction.unsafe(
            `SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${identifier(column)}), 1), max(${identifier(column)}) IS NOT NULL) FROM ${identifier(name)}`,
            [name, column],
          );
        }
      }
      imported.push({ name, rows: table.rows.length });
    }
    return Object.freeze({ tables: Object.freeze(imported) });
  });
}

type Sql = Pick<ApplicationPostgresSql | ApplicationPostgresTransactionSql, 'unsafe'>;

/** Plain and partitioned tables; a partition's rows are exported and imported through its parent. */
async function tablesOf(sql: Sql): Promise<string[]> {
  const rows = await sql.unsafe(`SELECT c.relname AS table_name FROM pg_class c
    WHERE c.relnamespace = to_regnamespace(current_schema()) AND c.relkind IN ('r', 'p') AND NOT c.relispartition
    ORDER BY c.relname`, []);
  return rows.map(row => String(row.table_name));
}

async function columnsOf(sql: Sql, table: string): Promise<{ readonly name: string; readonly identity: boolean; readonly required: boolean }[]> {
  const rows = await sql.unsafe(`SELECT column_name, is_identity, is_nullable, column_default, is_generated,
      pg_get_serial_sequence(quote_ident(table_name), column_name) IS NOT NULL AS sequenced
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [table]);
  return rows
    .filter(row => row.is_generated !== 'ALWAYS')
    .map(row => ({
      name: String(row.column_name),
      // An identity column, or one filled from a sequence it owns (a partitioned table's position).
      identity: row.is_identity === 'YES' || row.sequenced === true,
      required: row.is_nullable === 'NO' && row.column_default === null && row.is_identity !== 'YES',
    }));
}

async function primaryKeyOf(sql: Sql, table: string): Promise<string[]> {
  const rows = await sql.unsafe(`SELECT a.attname AS name FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = to_regclass($1) AND i.indisprimary
    ORDER BY array_position(i.indkey, a.attnum)`, [identifier(table)]);
  return rows.map(row => String(row.name));
}

/** Parents before children, so foreign keys hold row by row. */
async function foreignKeyOrder(sql: Sql, tables: readonly string[]): Promise<string[]> {
  const edges = await sql.unsafe(`SELECT child.relname AS child, parent.relname AS parent FROM pg_constraint c
    JOIN pg_class child ON child.oid = c.conrelid JOIN pg_class parent ON parent.oid = c.confrelid
    WHERE c.contype = 'f' AND child.relnamespace = to_regnamespace(current_schema())`, []);
  const parents = new Map<string, Set<string>>(tables.map(name => [name, new Set<string>()]));
  for (const edge of edges) {
    const child = String(edge.child);
    const parent = String(edge.parent);
    if (child !== parent && parents.has(parent)) parents.get(child)?.add(parent);
  }
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const visit = (name: string) => {
    if (ordered.includes(name)) return;
    if (visiting.has(name)) throw new Error(`The tables ${[...visiting].join(', ')} reference each other in a cycle.`);
    visiting.add(name);
    for (const parent of [...(parents.get(name) ?? [])].sort()) visit(parent);
    visiting.delete(name);
    ordered.push(name);
  };
  for (const name of [...tables].sort()) visit(name);
  return ordered;
}

function identifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/u.test(name)) throw new Error(`Unexpected identifier ${name}.`);
  return `"${name}"`;
}

function jsonRow(value: unknown): Readonly<Record<string, JsonValue>> {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Expected a row object.');
  // typecast: to_jsonb returns a JSON object; the driver parsed it.
  return Object.freeze(parsed as Record<string, JsonValue>);
}
