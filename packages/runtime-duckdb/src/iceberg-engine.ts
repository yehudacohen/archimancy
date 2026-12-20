// typecast-file-boundary: DuckDB native bindings return dynamically typed rows that are normalized and schema-validated before exposure.
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type ApplicationIcebergDataFileSpec,
  type ApplicationIcebergEngineQueryRequest,
  type ApplicationIcebergEngineQueryResponse,
  type ApplicationIcebergEngineWriteRequest,
  type ApplicationIcebergLakehouseEngine,
  ApplicationIcebergLimitError,
  type ApplicationIcebergRemoteObjectStorage,
  createDefaultAwsSigV4CredentialsProvider,
  createIcebergApplicationLakehouseRuntime,
  createIcebergS3ObjectStorage,
  type IcebergApplicationLakehouseRuntime,
  type IcebergApplicationLakehouseRuntimeOptions,
  type IcebergVendedStorageCredentials,
  parseS3Uri,
} from '@archimancy/archimancy/lakehouse-iceberg-runtime';
import type { ApplicationLakehouseFilterExpression } from '@archimancy/archimancy/lakehouse-runtime';
import { DuckDBInstance, type DuckDBValue } from '@duckdb/node-api';
import { duckDbSchemaType as sharedDuckDbSchemaType } from './schema-type.js';

export interface DuckDbIcebergLakehouseEngineOptions {
  readonly threads?: number;
  readonly memoryLimit?: string;
  readonly extensionDirectory?: string;
  /** Default AWS region for remote S3 warehouses when vended credentials omit a region. */
  readonly region?: string;
  /** Optional custom S3 endpoint for remote warehouses (e.g. local S3-compatible stores). */
  readonly endpoint?: string;
  /** Force path-style S3 addressing when using a custom endpoint. */
  readonly forcePathStyle?: boolean;
  /**
   * When true, attempt to load DuckDB `httpfs` and configure a per-connection
   * temporary `SECRET (TYPE S3, ...)` using vended credentials; falls back to
   * vended S3 `GetObject` staging if `httpfs` is unavailable.
   */
  readonly useHttpfs?: boolean;
  /** Optional remote S3 object storage transport shared with the Iceberg runtime. */
  readonly remoteStorage?: ApplicationIcebergRemoteObjectStorage;
  /** Optional remote Parquet byte sink for non-local warehouses (e.g. S3). */
  readonly writeRemoteParquet?: (
    filePath: string,
    bytes: Uint8Array,
    storageCredentials?: IcebergVendedStorageCredentials,
  ) => Promise<void>;
  /** Optional remote Parquet byte reader for non-local warehouses (e.g. S3). */
  readonly readRemoteParquet?: (
    filePath: string,
    storageCredentials?: IcebergVendedStorageCredentials,
  ) => Promise<Uint8Array>;
  /** Optional remote Parquet object deleter for non-local warehouses (e.g. S3). */
  readonly deleteRemoteParquet?: (
    filePath: string,
    storageCredentials?: IcebergVendedStorageCredentials,
  ) => Promise<void>;
}

/**
 * In-process DuckDB execution engine implementing `ApplicationIcebergLakehouseEngine`.
 * Writes real ZSTD-compressed Apache Parquet data files and queries them with
 * explicit schema typing, parameterized predicates, deterministic tie-break ordering,
 * vended S3 credential support, and abort/timeout interruption.
 */
export async function createDuckDbIcebergLakehouseEngine(
  options: DuckDbIcebergLakehouseEngineOptions = {},
): Promise<ApplicationIcebergLakehouseEngine> {
  const threads = boundedInteger(options.threads ?? 4, 1, 64, 'threads');
  const instance = await DuckDBInstance.create(':memory:', {
    threads: String(threads),
    ...(options.memoryLimit ? { memory_limit: options.memoryLimit } : {}),
    ...(options.extensionDirectory ? { extension_directory: options.extensionDirectory } : {}),
  });
  let closed = false;
  let lazyRemoteStorage: ApplicationIcebergRemoteObjectStorage | undefined = options.remoteStorage;
  const getRemoteStorage = (): ApplicationIcebergRemoteObjectStorage => {
    if (!lazyRemoteStorage) {
      lazyRemoteStorage = createIcebergS3ObjectStorage({
        ...(options.region ? { region: options.region } : {}),
        ...(options.endpoint ? { endpoint: options.endpoint } : {}),
        ...(options.forcePathStyle !== undefined ? { forcePathStyle: options.forcePathStyle } : {}),
      });
    }
    return lazyRemoteStorage;
  };
  const defaultCredsProvider = createDefaultAwsSigV4CredentialsProvider();

  return {
    kind: 'duckdb',

    async writeDataFile<TRow extends object>(
      request: ApplicationIcebergEngineWriteRequest<TRow>,
    ): Promise<ApplicationIcebergDataFileSpec> {
      if (closed) throw new Error('DuckDB Iceberg lakehouse engine is closed.');
      if (request.rows.length === 0) {
        throw new Error('DuckDB Iceberg engine cannot write an empty Parquet data file.');
      }
      if (request.rows.length !== request.rowIdentities.length) {
        throw new Error('DuckDB Iceberg engine requires one stable row identity per row.');
      }
      const ndjsonLines = request.rows.map((row, index) =>
        JSON.stringify({ ...row, __archimancy_row_id: request.rowIdentities[index] }));
      const ndjsonPayload = `${ndjsonLines.join('\n')}\n`;
      const contentHash = createHash('sha256').update(ndjsonPayload, 'utf8').digest('hex');

      const stagingDir = join(tmpdir(), 'archimancy-duckdb-iceberg-staging');
      await mkdir(stagingDir, { recursive: true, mode: 0o700 });
      const stagingId = `${process.pid}-${randomUUID()}`;
      const ndjsonPath = join(stagingDir, `${stagingId}.ndjson`);
      const tempParquetPath = join(stagingDir, `${stagingId}.parquet`);

      const connection = await instance.connect();
      try {
        await writeFile(ndjsonPath, ndjsonPayload, { mode: 0o600 });
        const columns = duckDbSchemaColumns(request.schema);
        const copySql = `COPY (SELECT * FROM read_json('${sqlString(ndjsonPath)}', format = 'newline_delimited', columns = ${columns})) TO '${sqlString(tempParquetPath)}' (FORMAT PARQUET, COMPRESSION ZSTD)`;
        await connection.run(copySql);

        const parquetBytes = await readFile(tempParquetPath);
        const fileDigest = `sha256:${createHash('sha256').update(parquetBytes).digest('hex')}` as const;
        const partition = uniformPartition(request.partitions);
        const partitionPathSegments = partition
          ? Object.entries(partition)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, value]) => `${safeSegment(key)}=${safeSegment(value)}`)
          : [];
        const attemptNonce = randomUUID().replaceAll('-', '').slice(0, 12);
        const fileName = `part-${contentHash}-${attemptNonce}.parquet`;

        let finalPath: string;
        if (isRemoteWarehouseLocation(request.tableLocation)) {
          const base = request.tableLocation.replace(/\/+$/u, '');
          finalPath = [base, 'data', ...partitionPathSegments, fileName].join('/');
          if (options.writeRemoteParquet) {
            await options.writeRemoteParquet(finalPath, parquetBytes, request.storageCredentials);
          } else if (parseS3Uri(finalPath)) {
            await getRemoteStorage().putObject(
              finalPath,
              parquetBytes,
              'application/vnd.apache.parquet',
              request.storageCredentials,
            );
          } else {
            throw new Error(`DuckDB Iceberg engine requires writeRemoteParquet for remote warehouse location ${request.tableLocation}.`);
          }
        } else {
          const targetDir = join(resolve(request.tableLocation), 'data', ...partitionPathSegments);
          await mkdir(targetDir, { recursive: true, mode: 0o700 });
          finalPath = join(targetDir, fileName);
          const tempTarget = `${finalPath}.${process.pid}.${randomUUID()}.tmp`;
          await writeFile(tempTarget, parquetBytes, { mode: 0o600 });
          await chmod(tempTarget, 0o600);
          await rename(tempTarget, finalPath);
        }

        return Object.freeze({
          filePath: finalPath,
          fileFormat: 'parquet' as const,
          recordCount: request.rows.length,
          fileSizeInBytes: parquetBytes.byteLength,
          digest: fileDigest,
          ...(partition ? { partition } : {}),
        });
      } finally {
        connection.closeSync();
        await unlink(ndjsonPath).catch(() => undefined);
        await unlink(tempParquetPath).catch(() => undefined);
      }
    },

    async executeQuery<TRow extends object>(
      request: ApplicationIcebergEngineQueryRequest,
    ): Promise<ApplicationIcebergEngineQueryResponse<TRow>> {
      if (closed) throw new Error('DuckDB Iceberg lakehouse engine is closed.');
      const startedAt = Date.now();
      const scannedBytes = request.dataFiles.reduce((sum, file) => sum + file.fileSizeInBytes, 0);
      if (request.maximumScannedBytes !== undefined && scannedBytes > request.maximumScannedBytes) {
        throw new ApplicationIcebergLimitError('scannedBytes', request.maximumScannedBytes, scannedBytes);
      }
      if (request.dataFiles.length === 0) {
        return {
          rows: [],
          hasMore: false,
          scannedBytes: 0,
          durationMs: Math.max(0, Date.now() - startedAt),
          engine: 'duckdb',
        };
      }
      if (request.signal?.aborted) {
        throw request.signal.reason ?? new DOMException('DuckDB Iceberg query cancelled.', 'AbortError');
      }

      const connection = await instance.connect();
      const timeoutController = request.timeoutMs !== undefined ? new AbortController() : undefined;
      const timeoutHandle = request.timeoutMs !== undefined
        ? setTimeout(() => timeoutController?.abort(new DOMException('DuckDB Iceberg query timed out.', 'TimeoutError')), request.timeoutMs)
        : undefined;
      const onAbort = (): void => connection.interrupt();
      request.signal?.addEventListener('abort', onAbort, { once: true });
      timeoutController?.signal.addEventListener('abort', onAbort, { once: true });

      const stagedRemoteFiles: string[] = [];
      try {
        const hasRemoteFiles = request.dataFiles.some((file) => isRemoteWarehouseLocation(file.filePath));
        let queryFilePaths: readonly string[] = request.dataFiles.map((file) => file.filePath);

        if (hasRemoteFiles) {
          let configuredHttpfs = false;
          if (
            options.useHttpfs === true
            && !options.readRemoteParquet
            && request.dataFiles.every((file) => !isRemoteWarehouseLocation(file.filePath) || Boolean(parseS3Uri(file.filePath)))
          ) {
            try {
              await connection.run('LOAD httpfs;');
              const creds = request.storageCredentials
                ? {
                    accessKeyId: request.storageCredentials.accessKeyId,
                    secretAccessKey: request.storageCredentials.secretAccessKey,
                    ...(request.storageCredentials.sessionToken ? { sessionToken: request.storageCredentials.sessionToken } : {}),
                  }
                : await defaultCredsProvider();
              // @environment runtime ARCHIMANCY_ICEBERG_CATALOG_REGION: written into lakehouse workloads by the deploy
              //   target.
              // @environment runtime AWS_REGION: set in the workload by the deploy target or the AWS platform.
              // @environment runtime AWS_DEFAULT_REGION: set in the workload by the deploy target or the AWS
              //   platform.
              const secretRegion = request.storageCredentials?.region
                || options.region
                || process.env.ARCHIMANCY_ICEBERG_CATALOG_REGION
                || process.env.AWS_REGION
                || process.env.AWS_DEFAULT_REGION
                || 'us-east-1';
              const secretEndpoint = request.storageCredentials?.endpoint ?? options.endpoint;
              const secretParts = [
                'TYPE S3',
                `KEY_ID '${sqlString(creds.accessKeyId)}'`,
                `SECRET '${sqlString(creds.secretAccessKey)}'`,
                `REGION '${sqlString(secretRegion)}'`,
              ];
              if (creds.sessionToken) {
                secretParts.push(`SESSION_TOKEN '${sqlString(creds.sessionToken)}'`);
              }
              if (secretEndpoint) {
                const parsedEndpoint = new URL(secretEndpoint);
                secretParts.push(`ENDPOINT '${sqlString(parsedEndpoint.host)}'`);
                secretParts.push(`USE_SSL ${parsedEndpoint.protocol === 'https:' ? 'true' : 'false'}`);
                const pathStyle = request.storageCredentials?.forcePathStyle ?? options.forcePathStyle ?? true;
                secretParts.push(`URL_STYLE '${pathStyle ? 'path' : 'vhost'}'`);
              } else if (request.storageCredentials?.forcePathStyle ?? options.forcePathStyle) {
                secretParts.push("URL_STYLE 'path'");
              }
              await connection.run(`CREATE OR REPLACE TEMP SECRET __archimancy_iceberg_s3 (${secretParts.join(', ')});`);
              configuredHttpfs = true;
            } catch {
              configuredHttpfs = false;
            }
          }

          if (!configuredHttpfs) {
            const stagingDir = join(tmpdir(), 'archimancy-duckdb-iceberg-staging');
            await mkdir(stagingDir, { recursive: true, mode: 0o700 });
            const resolvedPaths: string[] = [];
            for (const file of request.dataFiles) {
              if (!isRemoteWarehouseLocation(file.filePath)) {
                resolvedPaths.push(file.filePath);
                continue;
              }
              let bytes: Uint8Array;
              if (options.readRemoteParquet) {
                bytes = await options.readRemoteParquet(file.filePath, request.storageCredentials);
              } else if (parseS3Uri(file.filePath)) {
                bytes = await getRemoteStorage().getObject(file.filePath, request.storageCredentials);
              } else {
                throw new Error(`DuckDB Iceberg engine requires readRemoteParquet for remote data file ${file.filePath}.`);
              }
              const localStagePath = join(stagingDir, `read-${process.pid}-${randomUUID()}.parquet`);
              await writeFile(localStagePath, bytes, { mode: 0o600 });
              stagedRemoteFiles.push(localStagePath);
              resolvedPaths.push(localStagePath);
            }
            queryFilePaths = resolvedPaths;
          }
        }

        const values: DuckDBValue[] = [];
        const whereClause = request.compiled.where ? ` WHERE ${duckDbFilter(request.compiled.where, values)}` : '';
        const qualifyClause = request.compiled.distinctBy
          ? ` QUALIFY row_number() OVER (PARTITION BY ${request.compiled.distinctBy.partitionBy.map(duckDbPath).join(', ')} ORDER BY ${request.compiled.distinctBy.orderBy.map((order) => `${duckDbPath(order.path)} ${order.direction.toUpperCase()} NULLS FIRST`).join(', ')}, "__archimancy_row_id" ASC) = 1`
          : '';
        const orderClause = request.compiled.orderBy.length > 0
          ? ` ORDER BY ${request.compiled.orderBy.map((order) => `${duckDbPath(order.path)} ${order.direction.toUpperCase()} NULLS FIRST`).join(', ')}, "__archimancy_row_id" ASC`
          : '';
        const paths = `[${queryFilePaths.map((filePath) => `'${sqlString(filePath)}'`).join(', ')}]`;
        const sql = `SELECT * EXCLUDE ("__archimancy_row_id") FROM read_parquet(${paths}, union_by_name = true)${whereClause}${qualifyClause}${orderClause} LIMIT ${request.limit + 1} OFFSET ${request.offset}`;
        const reader = await connection.runAndReadAll(sql, values);
        if (timeoutController?.signal.aborted) throw timeoutController.signal.reason;
        if (request.signal?.aborted) throw request.signal.reason ?? new DOMException('DuckDB Iceberg query cancelled.', 'AbortError');
        const rawRows = reader.getRowObjectsJson();
        const hasMore = rawRows.length > request.limit;
        const pageRaw = hasMore ? rawRows.slice(0, request.limit) : rawRows;
        const normalizedRows = pageRaw.map((row) => normalizeDuckDbRow(row, request.schema) as TRow);
        return {
          rows: normalizedRows,
          hasMore,
          scannedBytes,
          durationMs: Math.max(0, Date.now() - startedAt),
          engine: 'duckdb',
        };
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        request.signal?.removeEventListener('abort', onAbort);
        timeoutController?.signal.removeEventListener('abort', onAbort);
        connection.closeSync();
        await Promise.all(stagedRemoteFiles.map((filePath) => unlink(filePath).catch(() => undefined)));
      }
    },

    async deleteDataFile(
      filePath: string,
      deleteOptions?: { readonly storageCredentials?: IcebergVendedStorageCredentials },
    ): Promise<void> {
      if (isRemoteWarehouseLocation(filePath)) {
        if (options.deleteRemoteParquet) {
          await options.deleteRemoteParquet(filePath, deleteOptions?.storageCredentials);
          return;
        }
        if (parseS3Uri(filePath)) {
          await getRemoteStorage().deleteObject?.(filePath, deleteOptions?.storageCredentials);
          return;
        }
        throw new Error(`DuckDB Iceberg engine requires deleteRemoteParquet for remote data file ${filePath}.`);
      }
      await unlink(filePath).catch((cause) => {
        if (!(cause instanceof Error && Reflect.get(cause, 'code') === 'ENOENT')) throw cause;
      });
    },

    async close() {
      if (closed) return;
      closed = true;
      instance.closeSync();
    },
  };
}

/**
 * Convenience constructor pairing `createIcebergApplicationLakehouseRuntime` with
 * the in-process DuckDB Parquet engine.
 */
export async function createDuckDbIcebergApplicationLakehouseRuntime<TRow extends object>(
  options: Omit<IcebergApplicationLakehouseRuntimeOptions<TRow>, 'engine'> & {
    readonly engineOptions?: DuckDbIcebergLakehouseEngineOptions;
  },
): Promise<IcebergApplicationLakehouseRuntime<TRow>> {
  const engine = await createDuckDbIcebergLakehouseEngine({
    ...options.engineOptions,
    ...(options.remoteStorage && !options.engineOptions?.remoteStorage
      ? { remoteStorage: options.remoteStorage }
      : {}),
  });
  try {
    return await createIcebergApplicationLakehouseRuntime({
      ...options,
      ...(options.engineOptions?.remoteStorage && !options.remoteStorage
        ? { remoteStorage: options.engineOptions.remoteStorage }
        : {}),
      engine,
    });
  } catch (cause) {
    await engine.close?.();
    throw cause;
  }
}

function normalizeDuckDbRow(
  row: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? schema.properties as Readonly<Record<string, unknown>>
    : {};
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    normalized[key] = normalizeDuckDbValue(value, properties[key]);
  }
  return normalized;
}

function normalizeDuckDbValue(value: unknown, propertySchema: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  const schema = propertySchema && typeof propertySchema === 'object' && !Array.isArray(propertySchema)
    ? propertySchema as Readonly<Record<string, unknown>>
    : undefined;
  const concreteType = resolveConcreteJsonSchemaType(schema);
  if ((concreteType === 'integer' || concreteType === 'number') && typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
    return Number(value);
  }
  if (Array.isArray(value)) {
    const itemsSchema = schema?.items;
    return value.map((item) => normalizeDuckDbValue(item, itemsSchema));
  }
  if (typeof value === 'object') {
    return normalizeDuckDbRow(value as Readonly<Record<string, unknown>>, schema ?? {});
  }
  return value;
}

function resolveConcreteJsonSchemaType(schema: Readonly<Record<string, unknown>> | undefined): string | undefined {
  if (!schema) return undefined;
  if (Array.isArray(schema.anyOf)) {
    const nonNull = schema.anyOf.filter((candidate) =>
      candidate && typeof candidate === 'object' && !Array.isArray(candidate) && Reflect.get(candidate, 'type') !== 'null');
    if (nonNull.length === 1) return resolveConcreteJsonSchemaType(nonNull[0] as Readonly<Record<string, unknown>>);
  }
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((candidate) => candidate !== 'null');
    return nonNull.length === 1 && typeof nonNull[0] === 'string' ? nonNull[0] : undefined;
  }
  return typeof schema.type === 'string' ? schema.type : undefined;
}

function duckDbSchemaColumns(schema: Readonly<Record<string, unknown>>): string {
  if (schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
    throw new Error('DuckDB Iceberg engine requires an object row schema with explicit properties.');
  }
  const properties = schema.properties as Readonly<Record<string, unknown>>;
  return `{${[
    ...Object.entries(properties).map(([name, value]) =>
      `${sqlIdentifier(name)}: '${sqlString(duckDbSchemaType(value, name))}'`),
    `${sqlIdentifier('__archimancy_row_id')}: 'VARCHAR'`,
  ].join(', ')}}`;
}

function duckDbSchemaType(value: unknown, path: string): string {
  return sharedDuckDbSchemaType(value, path, 'DuckDB Iceberg');
}

function duckDbFilter(
  expression: ApplicationLakehouseFilterExpression,
  values: DuckDBValue[],
): string {
  switch (expression.kind) {
    case 'and':
    case 'or': {
      if (expression.operands.length < 2) throw new Error(`Lakehouse ${expression.kind} expression must have at least two operands.`);
      return `(${expression.operands.map((operand) => duckDbFilter(operand, values)).join(` ${expression.kind.toUpperCase()} `)})`;
    }
    case 'comparison': {
      const field = duckDbPath(expression.path);
      if (expression.value === null) {
        if (expression.operator === 'eq') return `${field} IS NULL`;
        if (expression.operator === 'ne') return `${field} IS NOT NULL`;
        throw new Error(`Lakehouse null values support only eq() and ne(), not ${expression.operator}().`);
      }
      values.push(expression.value);
      const operator = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[expression.operator];
      return `${field} ${operator} $${values.length}`;
    }
    case 'in':
    case 'notIn': {
      const field = duckDbPath(expression.path);
      const hasNull = expression.values.some((candidate) => candidate === null);
      const nonNulls = expression.values.filter((candidate): candidate is Exclude<typeof candidate, null> => candidate !== null);
      if (expression.kind === 'in') {
        if (expression.values.length === 0) return 'FALSE';
        const parts: string[] = [];
        if (nonNulls.length > 0) {
          const placeholders = nonNulls.map((candidate) => {
            values.push(candidate);
            return `$${values.length}`;
          });
          parts.push(`${field} IN (${placeholders.join(', ')})`);
        }
        if (hasNull) parts.push(`${field} IS NULL`);
        return parts.length === 1 ? (parts[0] ?? 'FALSE') : `(${parts.join(' OR ')})`;
      }
      if (expression.values.length === 0) return 'TRUE';
      if (nonNulls.length === 0) return `${field} IS NOT NULL`;
      const placeholders = nonNulls.map((candidate) => {
        values.push(candidate);
        return `$${values.length}`;
      });
      if (hasNull) return `(${field} IS NOT NULL AND ${field} NOT IN (${placeholders.join(', ')}))`;
      return `(${field} IS NULL OR ${field} NOT IN (${placeholders.join(', ')}))`;
    }
    case 'arrayContains':
    case 'arrayContainsAny': {
      const field = duckDbPath(expression.path);
      if (expression.values.length === 0) return 'FALSE';
      const clauses = expression.values.map((candidate) => {
        if (candidate === null) return `list_contains(${field}, NULL)`;
        values.push(candidate);
        return `coalesce(list_contains(${field}, $${values.length}), FALSE)`;
      });
      return clauses.length === 1 ? (clauses[0] ?? 'FALSE') : `(${clauses.join(' OR ')})`;
    }
  }
}

function duckDbPath(path: readonly string[]): string {
  if (path.length === 0) throw new Error('Lakehouse expressions cannot target the row root.');
  return path.map(sqlIdentifier).join('.');
}

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function sqlString(value: string): string {
  return value.replaceAll("'", "''");
}

function uniformPartition(
  partitions: readonly Readonly<Record<string, string>>[] | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!partitions || partitions.length === 0) return undefined;
  const first = JSON.stringify(partitions[0]);
  return partitions.every((candidate) => JSON.stringify(candidate) === first) ? partitions[0] : undefined;
}

function isRemoteWarehouseLocation(location: string): boolean {
  return /^(?:s3|s3a|gs|abfs|https?):\/\//u.test(location);
}

function safeSegment(value: string): string {
  const normalized = value.trim().replace(/[^A-Za-z0-9._-]+/gu, '_');
  if (!normalized || normalized === '.' || normalized === '..') return 'part';
  return normalized.slice(0, 128);
}

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value;
}
