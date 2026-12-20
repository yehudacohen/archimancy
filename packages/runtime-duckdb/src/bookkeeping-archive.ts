// typecast-file-boundary: DuckDB returns dynamically typed rows from archived JSONL/GZIP partitions.
import { createDefaultAwsSigV4CredentialsProvider } from '@archimancy/archimancy/lakehouse-iceberg-runtime';
import { DuckDBInstance } from '@duckdb/node-api';

export interface QueryBookkeepingArchiveWithDuckDbOptions {
  /** Base archive URI (`file:///path/to/archive` or `s3://bucket/prefix/bookkeeping-archive/app`) or local directory path. */
  readonly archiveRoot: string;
  /** Archived bookkeeping table name (for example `archimancy_model_history`, `archimancy_public_stream_events`, `archimancy_command_admissions`). */
  readonly table: string;
  /** Optional single partition name (for example `archimancy_model_history_p20261210`); omits to scan all archived partitions via Hive partitioning. */
  readonly partition?: string;
  /** Optional SQL WHERE predicate evaluated against the archived columns (must not contain semicolons). */
  readonly whereSql?: string;
  /** Optional ORDER BY expression (must not contain semicolons). */
  readonly orderBySql?: string;
  /** Maximum rows returned (default 1,000, max 100,000). */
  readonly limit?: number;
  /** Optional S3 region/endpoint settings when querying `s3://` archives via DuckDB httpfs. */
  readonly region?: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly memoryLimit?: string;
  readonly threads?: number;
}

/**
 * Queries cold bookkeeping partitions archived to local storage or S3 (`jsonl+gzip`)
 * directly with in-process DuckDB (`read_json_auto` + `hive_partitioning = true`).
 */
export async function queryBookkeepingArchiveWithDuckDb(
  options: QueryBookkeepingArchiveWithDuckDbOptions,
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  if (!/^[a-z_][a-z0-9_]*$/u.test(options.table)) {
    throw new Error(`archimancy-bookkeeping-archive-query-invalid: invalid table name ${JSON.stringify(options.table)}.`);
  }
  if (options.partition !== undefined && !/^[a-z_][a-z0-9_]*$/u.test(options.partition)) {
    throw new Error(`archimancy-bookkeeping-archive-query-invalid: invalid partition name ${JSON.stringify(options.partition)}.`);
  }
  if (options.whereSql?.includes(';') || options.orderBySql?.includes(';')) {
    throw new Error('archimancy-bookkeeping-archive-query-invalid: SQL clauses must not contain semicolons.');
  }
  const limit = options.limit ?? 1_000;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100_000) {
    throw new Error('archimancy-bookkeeping-archive-query-invalid: limit must be an integer between 1 and 100000.');
  }

  const normalizedRoot = options.archiveRoot.trim().replace(/^file:\/\//u, '').replace(/\/+$/u, '');
  if (!normalizedRoot) {
    throw new Error('archimancy-bookkeeping-archive-query-invalid: archiveRoot must be non-empty.');
  }
  const isS3 = normalizedRoot.startsWith('s3://');
  const partitionSegment = options.partition ? `partition=${options.partition}` : 'partition=*';
  const globPath = `${normalizedRoot}/table=${options.table}/${partitionSegment}/part-*.jsonl.gz`;

  const instance = await DuckDBInstance.create(':memory:', {
    threads: String(options.threads ?? 2),
    ...(options.memoryLimit ? { memory_limit: options.memoryLimit } : {}),
  });
  const connection = await instance.connect();
  try {
    if (isS3) {
      await connection.run('LOAD httpfs');
      const creds = await createDefaultAwsSigV4CredentialsProvider()();
      // @environment runtime AWS_REGION: AWS region set in the workload by the deploy target or AWS platform.
      // @environment runtime AWS_DEFAULT_REGION: fallback AWS region set in the workload by the deploy target or AWS platform.
      const region = options.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
      const secretParts = [
        'TYPE S3',
        `KEY_ID '${sqlString(creds.accessKeyId)}'`,
        `SECRET '${sqlString(creds.secretAccessKey)}'`,
        `REGION '${sqlString(region)}'`,
        ...(creds.sessionToken ? [`SESSION_TOKEN '${sqlString(creds.sessionToken)}'`] : []),
        ...(options.endpoint ? [`ENDPOINT '${sqlString(options.endpoint.replace(/^https?:\/\//u, ''))}'`, `USE_SSL ${options.endpoint.startsWith('https://') ? 'true' : 'false'}`] : []),
        ...(options.forcePathStyle ? ["URL_STYLE 'path'"] : []),
      ];
      await connection.run(`CREATE TEMPORARY SECRET archimancy_bookkeeping_archive (${secretParts.join(', ')})`);
    }

    const whereClause = options.whereSql?.trim() ? ` WHERE ${options.whereSql.trim()}` : '';
    const orderByClause = options.orderBySql?.trim() ? ` ORDER BY ${options.orderBySql.trim()}` : '';
    const sql = `SELECT * FROM read_json_auto('${sqlString(globPath)}', format = 'newline_delimited', hive_partitioning = true)${whereClause}${orderByClause} LIMIT ${limit}`;
    const reader = await connection.runAndReadAll(sql);
    const columnNames = reader.columnNames();
    return reader.getRows().map((row) => {
      const record: Record<string, unknown> = {};
      for (let index = 0; index < columnNames.length; index += 1) {
        const name = columnNames[index];
        if (!name) continue;
        record[name] = normalizeDuckDbValue(row[index]);
      }
      return Object.freeze(record);
    });
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

function sqlString(value: string): string {
  return value.replaceAll("'", "''");
}

function normalizeDuckDbValue(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (value instanceof Date) return value.toISOString();
  return value ?? null;
}
