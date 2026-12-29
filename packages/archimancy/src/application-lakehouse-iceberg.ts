// typecast-file-boundary: Iceberg REST payloads, Parquet engine IPC responses, and restored snapshot summaries are validated at this boundary before materialization.
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { SchemaInput } from '@archimancy/sdk';
import {
  type ApplicationLakehouseAuthorityManifest,
  type ApplicationLakehouseDeleteRowsRequest,
  type ApplicationLakehouseDeleteRowsResult,
  type ApplicationLakehouseManifest,
  type ApplicationLakehousePublicationCausalReceipt,
  type ApplicationLakehousePublicationRuntime,
  type ApplicationLakehousePurgePartitionsRequest,
  type ApplicationLakehousePurgePartitionsResult,
  type ApplicationLakehouseQueryRequest,
  type ApplicationLakehouseQueryResult,
  type ApplicationLakehouseQueryRuntime,
  ApplicationLakehouseQueryTerminalError,
  applicationLakehouseQueryIdentity,
  applicationLakehouseQueryTerminalError,
  classifyApplicationLakehouseSchemaEvolution,
  type CompiledApplicationLakehouseQuery,
  compileApplicationLakehouseQuery,
  createApplicationLakehouseCursorCodec,
  evaluateApplicationLakehouseFilter,
  validateLakehousePartition,
  verifyApplicationLakehouseAuthorityManifest,
} from './application-lakehouse.js';
import {
  decodeIcebergV2ManifestAvro,
  decodeIcebergV2ManifestListAvro,
  encodeIcebergV2ManifestAvro,
  encodeIcebergV2ManifestListAvro,
  type IcebergManifestEntryRecord,
} from './application-lakehouse-iceberg-avro.js';
import { declaredSchema, validateMessage } from './application-schema-runtime.js';

export type ApplicationIcebergEngineKind = 'duckdb' | 'polars' | (string & {});

export interface ApplicationIcebergDataFileSpec {
  readonly filePath: string;
  readonly fileFormat: 'parquet';
  readonly recordCount: number;
  readonly fileSizeInBytes: number;
  readonly digest: `sha256:${string}`;
  readonly partition?: Readonly<Record<string, string>>;
}

export interface IcebergVendedStorageCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly region?: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly prefix?: string;
  readonly expiresAtMs?: number;
}

export interface ApplicationIcebergRemoteObjectStorage {
  putObject(
    uri: string,
    bytes: Uint8Array,
    contentType: string,
    storageCredentials?: IcebergVendedStorageCredentials,
    signal?: AbortSignal,
  ): Promise<void>;
  getObject(
    uri: string,
    storageCredentials?: IcebergVendedStorageCredentials,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  deleteObject?(
    uri: string,
    storageCredentials?: IcebergVendedStorageCredentials,
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface ApplicationIcebergEngineWriteRequest<TRow extends object = object> {
  readonly datasetId: string;
  readonly tableLocation: string;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly snapshotId: string;
  readonly frontier: string;
  readonly rows: readonly TRow[];
  readonly rowIdentities: readonly string[];
  readonly partitions?: readonly Readonly<Record<string, string>>[];
  readonly storageCredentials?: IcebergVendedStorageCredentials;
}

export interface ApplicationIcebergEngineQueryRequest {
  readonly datasetId: string;
  readonly snapshotId: string;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly dataFiles: readonly ApplicationIcebergDataFileSpec[];
  readonly compiled: CompiledApplicationLakehouseQuery;
  readonly offset: number;
  readonly limit: number;
  readonly maximumScannedBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly storageCredentials?: IcebergVendedStorageCredentials;
}

export interface ApplicationIcebergEngineQueryResponse<TRow extends object = object> {
  readonly rows: readonly TRow[];
  readonly hasMore: boolean;
  readonly scannedBytes: number;
  readonly durationMs: number;
  readonly engine: ApplicationIcebergEngineKind;
}

/**
 * Injectable execution seam for Iceberg lakehouse tables.
 * DuckDB (in-process TS workers) and Polars 2 (Python job workers) both
 * implement this contract and pass the same Lakehouse conformance suite.
 */
export interface ApplicationIcebergLakehouseEngine {
  readonly kind: ApplicationIcebergEngineKind;
  writeDataFile<TRow extends object>(
    request: ApplicationIcebergEngineWriteRequest<TRow>,
  ): Promise<ApplicationIcebergDataFileSpec>;
  executeQuery<TRow extends object>(
    request: ApplicationIcebergEngineQueryRequest,
  ): Promise<ApplicationIcebergEngineQueryResponse<TRow>>;
  deleteDataFile?(
    filePath: string,
    options?: { readonly storageCredentials?: IcebergVendedStorageCredentials },
  ): Promise<void>;
  close?(): Promise<void>;
}

export interface IcebergSchemaField {
  readonly id: number;
  readonly name: string;
  readonly required: boolean;
  readonly type: IcebergType;
}

export type IcebergType =
  | 'string'
  | 'long'
  | 'double'
  | 'boolean'
  | { readonly type: 'struct'; readonly fields: readonly IcebergSchemaField[] }
  | { readonly type: 'list'; readonly 'element-id': number; readonly element: IcebergType; readonly 'element-required': boolean };

export interface IcebergTableSchema {
  readonly type: 'struct';
  readonly 'schema-id': number;
  readonly fields: readonly IcebergSchemaField[];
}

export interface IcebergSnapshotRecord {
  readonly 'snapshot-id': number | bigint;
  readonly 'parent-snapshot-id'?: number | bigint;
  readonly 'sequence-number': number;
  readonly 'timestamp-ms': number;
  readonly 'schema-id': number;
  readonly 'manifest-list': string;
  readonly summary: Readonly<Record<string, string>>;
}

export interface IcebergTableMetadata {
  readonly 'format-version': 2;
  readonly 'table-uuid': string;
  readonly location: string;
  readonly 'last-sequence-number': number;
  readonly 'last-updated-ms': number;
  readonly 'last-column-id': number;
  readonly 'current-schema-id': number;
  readonly schemas: readonly IcebergTableSchema[];
  readonly 'default-spec-id': number;
  readonly 'partition-specs': readonly { readonly 'spec-id': number; readonly fields: readonly unknown[] }[];
  readonly 'last-partition-id': number;
  readonly 'current-snapshot-id': number | bigint;
  readonly snapshots: readonly IcebergSnapshotRecord[];
  readonly 'snapshot-log': readonly { readonly 'timestamp-ms': number; readonly 'snapshot-id': number | bigint }[];
  readonly refs: Readonly<Record<string, { readonly 'snapshot-id': number | bigint; readonly type: 'branch' | 'tag' }>>;
  readonly properties: Readonly<Record<string, string>>;
}

export interface IcebergCatalogTableLoadResult {
  readonly 'metadata-location': string;
  readonly metadata: IcebergTableMetadata;
  readonly config?: Readonly<Record<string, string>>;
  readonly 'storage-credentials'?: readonly {
    readonly prefix: string;
    readonly config: Readonly<Record<string, string>>;
  }[];
  /** Normalized table data/metadata root location (`metadata.location`). */
  readonly tableLocation?: string;
  /** Normalized vended storage credentials when returned by the Iceberg REST catalog. */
  readonly storageCredentials?: IcebergVendedStorageCredentials;
}

export interface IcebergCatalogCommitRequest {
  readonly requirements: readonly (
    | { readonly type: 'assert-ref-snapshot-id'; readonly ref: string; readonly 'snapshot-id': number | bigint | null }
    | { readonly type: 'assert-table-uuid'; readonly uuid: string }
  )[];
  readonly updates: readonly (
    | { readonly action: 'add-schema'; readonly schema: IcebergTableSchema; readonly 'last-column-id': number }
    | { readonly action: 'set-current-schema'; readonly 'schema-id': number }
    | { readonly action: 'add-snapshot'; readonly snapshot: IcebergSnapshotRecord }
    | { readonly action: 'set-snapshot-ref'; readonly 'ref-name': string; readonly type: 'branch'; readonly 'snapshot-id': number | bigint }
    | { readonly action: 'set-properties'; readonly updates: Readonly<Record<string, string>> }
  )[];
}

export interface IcebergCatalogClient {
  readonly kind: 'rest' | 'local-directory';
  ensureNamespace(namespace: readonly string[]): Promise<void>;
  loadTable(namespace: readonly string[], table: string): Promise<IcebergCatalogTableLoadResult | undefined>;
  createTable(request: {
    readonly namespace: readonly string[];
    readonly name: string;
    readonly schema: IcebergTableSchema;
    readonly location?: string;
    readonly properties?: Readonly<Record<string, string>>;
  }): Promise<IcebergCatalogTableLoadResult>;
  commitTable(
    namespace: readonly string[],
    table: string,
    request: IcebergCatalogCommitRequest,
  ): Promise<IcebergCatalogTableLoadResult>;
}

export class ApplicationIcebergCatalogConflictError extends Error {
  readonly code = 'ARCHIMANCY_ICEBERG_CATALOG_CONFLICT';

  constructor(readonly namespace: readonly string[], readonly table: string, detail?: string) {
    super(`Iceberg catalog commit conflict for ${namespace.join('.')}.${table}${detail ? `: ${detail}` : '.'}`);
    this.name = 'ApplicationIcebergCatalogConflictError';
  }
}

export class ApplicationIcebergLimitError extends Error {
  readonly code = 'ARCHIMANCY_ICEBERG_LAKEHOUSE_LIMIT';

  constructor(readonly limit: 'rows' | 'scannedBytes', readonly maximum: number, readonly requested: number) {
    super(`Iceberg lakehouse query exceeds ${limit} limit ${maximum}; requested or observed ${requested}.`);
    this.name = 'ApplicationIcebergLimitError';
  }
}

export interface AwsSigV4Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: string;
}

export type AwsSigV4CredentialsProvider = () => Promise<AwsSigV4Credentials>;

export type IcebergRestClientAuth =
  | { readonly kind: 'none' }
  | { readonly kind: 'bearer'; readonly tokenSecretEnvironment?: string; readonly tokenProvider?: () => Promise<string> | string }
  | {
    readonly kind: 'oauth2';
    readonly credentialSecretEnvironment?: string;
    readonly credentialProvider?: () => Promise<string> | string;
    readonly scope?: string;
    readonly tokenEndpoint?: string;
  }
  | {
    readonly kind: 'sigv4';
    readonly region: string;
    readonly signingName?: string;
    readonly credentialsProvider?: AwsSigV4CredentialsProvider;
  };

export type ApplicationIcebergFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface IcebergRestCatalogClientOptions {
  readonly uri: string;
  readonly warehouse: string;
  readonly auth?: IcebergRestClientAuth;
  readonly prefix?: string;
  /** Iceberg REST access delegation header (`vended-credentials` by default for SigV4 / S3 Tables). */
  readonly accessDelegation?: 'vended-credentials' | 'none';
  readonly fetch?: ApplicationIcebergFetch;
  readonly now?: () => Date;
}

export interface S3TablesIcebergCatalogClientOptions {
  readonly tableBucketArn: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly credentialsProvider?: AwsSigV4CredentialsProvider;
  readonly fetch?: ApplicationIcebergFetch;
  readonly now?: () => Date;
}

/** Deterministic AWS S3 Tables Iceberg REST catalog endpoint for a region. */
export function awsS3TablesIcebergEndpoint(region: string): string {
  const normalized = region.trim();
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/u.test(normalized)) {
    throw new Error(`Invalid AWS region ${JSON.stringify(region)} for S3 Tables Iceberg endpoint.`);
  }
  return `https://s3tables.${normalized}.amazonaws.com/iceberg`;
}

export {
  decodeAvroContainerFile,
  decodeIcebergV2ManifestAvro,
  decodeIcebergV2ManifestListAvro,
  encodeAvroContainerFile,
  encodeIcebergV2ManifestAvro,
  encodeIcebergV2ManifestListAvro,
  type DecodedAvroContainerFile,
  type IcebergManifestEntryRecord,
  type IcebergManifestEntryStatus,
  type IcebergManifestListEntryRecord,
} from './application-lakehouse-iceberg-avro.js';

/** Convenience constructor for AWS S3 Tables over the Iceberg REST catalog protocol with SigV4. */
export function createS3TablesIcebergRestCatalogClient(
  options: S3TablesIcebergCatalogClientOptions,
): IcebergCatalogClient {
  if (!/^arn:aws(?:-[a-z]+)?:s3tables:[a-z0-9-]+:\d{12}:bucket\/[a-z0-9-]+$/u.test(options.tableBucketArn)) {
    throw new Error(`Invalid S3 Tables bucket ARN ${JSON.stringify(options.tableBucketArn)}.`);
  }
  return createIcebergRestCatalogClient({
    uri: options.endpoint?.trim() || awsS3TablesIcebergEndpoint(options.region),
    warehouse: options.tableBucketArn,
    accessDelegation: 'vended-credentials',
    auth: {
      kind: 'sigv4',
      region: options.region,
      signingName: 's3tables',
      ...(options.credentialsProvider ? { credentialsProvider: options.credentialsProvider } : {}),
    },
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}

/**
 * Resolves AWS credentials from EKS Pod Identity (`AWS_CONTAINER_CREDENTIALS_FULL_URI` +
 * `AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE` / `AWS_CONTAINER_AUTHORIZATION_TOKEN`) or
 * standard process environment variables without ever embedding static keys.
 */
export function createDefaultAwsSigV4CredentialsProvider(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: ApplicationIcebergFetch;
  readonly now?: () => Date;
} = {}): AwsSigV4CredentialsProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  let cached: { readonly credentials: AwsSigV4Credentials; readonly expiresAtMs: number } | undefined;

  return async () => {
    if (cached && cached.expiresAtMs - 60_000 > now().getTime()) {
      return cached.credentials;
    }
    const containerUri = env.AWS_CONTAINER_CREDENTIALS_FULL_URI?.trim();
    if (containerUri) {
      const parsed = new URL(containerUri);
      const allowedHost = parsed.hostname === '169.254.170.23'
        || parsed.hostname === '169.254.170.2'
        || parsed.hostname === '127.0.0.1'
        || parsed.hostname === 'localhost'
        || parsed.hostname === '[::1]';
      if (!allowedHost && parsed.protocol !== 'https:') {
        throw new Error('AWS_CONTAINER_CREDENTIALS_FULL_URI must use loopback/link-local or HTTPS.');
      }
      let authorization = env.AWS_CONTAINER_AUTHORIZATION_TOKEN?.trim();
      const tokenFile = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE?.trim();
      if (!authorization && tokenFile) {
        authorization = (await readFile(tokenFile, 'utf8')).trim();
      }
      const response = await fetchImpl(containerUri, {
        method: 'GET',
        headers: authorization ? { authorization } : {},
      });
      if (!response.ok) {
        throw new Error(`AWS Pod Identity credential endpoint returned HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as Readonly<Record<string, unknown>>;
      const accessKeyId = typeof payload.AccessKeyId === 'string' ? payload.AccessKeyId : '';
      const secretAccessKey = typeof payload.SecretAccessKey === 'string' ? payload.SecretAccessKey : '';
      const sessionToken = typeof payload.Token === 'string' ? payload.Token : undefined;
      const expiration = typeof payload.Expiration === 'string' ? payload.Expiration : undefined;
      if (!accessKeyId || !secretAccessKey) {
        throw new Error('AWS Pod Identity credential response is missing AccessKeyId or SecretAccessKey.');
      }
      const credentials: AwsSigV4Credentials = {
        accessKeyId,
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
        ...(expiration ? { expiration } : {}),
      };
      const parsedExpiry = expiration ? Date.parse(expiration) : Number.NaN;
      cached = {
        credentials,
        expiresAtMs: Number.isFinite(parsedExpiry) ? parsedExpiry : now().getTime() + 5 * 60_000,
      };
      return credentials;
    }
    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    const sessionToken = env.AWS_SESSION_TOKEN?.trim();
    if (accessKeyId && secretAccessKey) {
      return {
        accessKeyId,
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
      };
    }
    throw new Error('No AWS SigV4 credentials available (configure EKS Pod Identity or AWS environment credentials).');
  };
}

/** Signs an HTTP request using AWS Signature Version 4 (`AWS4-HMAC-SHA256`). */
export function signAwsSigV4Request(input: {
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly region: string;
  readonly service: string;
  readonly credentials: AwsSigV4Credentials;
  readonly now?: Date;
}): Readonly<Record<string, string>> {
  const parsed = new URL(input.url);
  const timestamp = (input.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/gu, '');
  const dateStamp = timestamp.slice(0, 8);
  const payloadHash = input.body instanceof Uint8Array
    ? createHash('sha256').update(input.body).digest('hex')
    : createHash('sha256').update(input.body ?? '', 'utf8').digest('hex');

  const normalizedHeaders = new Map<string, string>();
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    const lower = key.toLowerCase();
    if (lower === 'authorization') continue;
    normalizedHeaders.set(lower, value.trim().replace(/\s+/gu, ' '));
  }
  normalizedHeaders.set('host', parsed.host);
  normalizedHeaders.set('x-amz-content-sha256', payloadHash);
  normalizedHeaders.set('x-amz-date', timestamp);
  if (input.credentials.sessionToken) {
    normalizedHeaders.set('x-amz-security-token', input.credentials.sessionToken);
  }

  const sortedHeaderNames = [...normalizedHeaders.keys()].sort();
  const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${normalizedHeaders.get(name)}\n`).join('');
  const signedHeaders = sortedHeaderNames.join(';');

  // Per AWS SigV4, only `s3` single-encodes the canonical URI; every other service
  // (including `s3tables`) double-encodes already percent-encoded path segments.
  const canonicalUri = parsed.pathname
    .split('/')
    .map((segment) => (input.service === 's3'
      ? awsUriEncode(decodeURIComponent(segment))
      : awsUriEncode(segment)))
    .join('/') || '/';

  const queryPairs = [...parsed.searchParams.entries()]
    .map(([key, value]) => [awsUriEncode(key), awsUriEncode(value)] as const)
    .sort(([leftKey, leftVal], [rightKey, rightVal]) => leftKey.localeCompare(rightKey) || leftVal.localeCompare(rightVal));
  const canonicalQuery = queryPairs.map(([key, value]) => `${key}=${value}`).join('&');

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    timestamp,
    credentialScope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${input.credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  const result: Record<string, string> = {};
  for (const [key, value] of normalizedHeaders) {
    result[key] = value;
  }
  result.authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return result;
}

/** Parses an `s3://bucket/key` or `s3a://bucket/key` URI into bucket and object key. */
export function parseS3Uri(uri: string): { readonly bucket: string; readonly key: string } | undefined {
  const match = /^s3a?:\/\/([^/]+)\/(.+)$/u.exec(uri.trim());
  if (!match?.[1] || !match[2]) return undefined;
  return { bucket: match[1], key: match[2].replace(/^\/+/u, '') };
}

/**
 * Extracts AWS S3 vended storage credentials from an Iceberg REST `loadTable` /
 * `createTable` payload (`storage-credentials` array or `config` map).
 */
export function extractIcebergVendedStorageCredentials(
  result: Pick<IcebergCatalogTableLoadResult, 'config' | 'storage-credentials' | 'metadata'>,
  fallbackRegion?: string,
): IcebergVendedStorageCredentials | undefined {
  const tableLocation = result.metadata?.location ?? '';
  const candidates: Array<{ readonly prefix?: string; readonly config: Readonly<Record<string, string>> }> = [];
  if (Array.isArray(result['storage-credentials'])) {
    const sorted = [...result['storage-credentials']].sort(
      (left, right) => right.prefix.length - left.prefix.length,
    );
    for (const entry of sorted) {
      if (!entry?.config || typeof entry.config !== 'object') continue;
      if (!entry.prefix || !tableLocation || tableLocation.startsWith(entry.prefix)) {
        candidates.push({ prefix: entry.prefix, config: entry.config });
      }
    }
    for (const entry of sorted) {
      if (entry?.config && typeof entry.config === 'object' && !candidates.some((c) => c.config === entry.config)) {
        candidates.push({ prefix: entry.prefix, config: entry.config });
      }
    }
  }
  if (result.config && typeof result.config === 'object') {
    candidates.push({ config: result.config });
  }
  for (const candidate of candidates) {
    const cfg = candidate.config;
    const accessKeyId = cfg['s3.access-key-id']?.trim();
    const secretAccessKey = cfg['s3.secret-access-key']?.trim();
    if (!accessKeyId || !secretAccessKey) continue;
    const sessionToken = cfg['s3.session-token']?.trim() || undefined;
    const region = cfg['client.region']?.trim() || cfg['s3.region']?.trim() || fallbackRegion?.trim() || undefined;
    const endpoint = cfg['s3.endpoint']?.trim() || undefined;
    const forcePathStyle = cfg['s3.path-style-access'] !== undefined
      ? cfg['s3.path-style-access'].trim().toLowerCase() === 'true'
      : undefined;
    const rawExpires = cfg['s3.session-token-expires-at-ms']?.trim();
    const expiresAtMs = rawExpires && /^\d+$/u.test(rawExpires) ? Number(rawExpires) : undefined;
    return Object.freeze({
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      ...(region ? { region } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(forcePathStyle !== undefined ? { forcePathStyle } : {}),
      ...(candidate.prefix ? { prefix: candidate.prefix } : {}),
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
    });
  }
  return undefined;
}

const defaultIcebergS3RequestTimeoutMs = 60_000;
const maxNodeTimerDelayMs = 2_147_483_647;

function resolveIcebergS3RequestTimeoutMs(timeoutMs?: number): number {
  if (timeoutMs === undefined) return defaultIcebergS3RequestTimeoutMs;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Iceberg S3 requestTimeoutMs must be a positive finite number, received ${JSON.stringify(timeoutMs)}.`);
  }
  return Math.max(1, Math.min(Math.floor(timeoutMs), maxNodeTimerDelayMs));
}

async function fetchIcebergS3WithTimeout<T>(
  fetchImpl: ApplicationIcebergFetch,
  method: 'PUT' | 'GET' | 'DELETE',
  uri: string,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  reportedTimeoutMs: number,
  callerSignal: AbortSignal | undefined,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`);
  }
  const timeoutController = new AbortController();
  let timedOut = false;
  let response: Response | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new DOMException(`Iceberg S3 ${method} ${uri} exceeded timeout of ${reportedTimeoutMs}ms.`, 'TimeoutError'));
  }, timeoutMs);
  timer.unref?.();
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutController.signal]) : timeoutController.signal;
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`));
      return;
    }
    onAbort = () => reject(signal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const fetchPromise = fetchImpl(url, { ...init, signal });
    fetchPromise.catch(() => undefined);
    response = await Promise.race([fetchPromise, abortPromise]);
    const consumePromise = consume(response);
    consumePromise.catch(() => undefined);
    return await Promise.race([consumePromise, abortPromise]);
  } catch (error) {
    if (response) {
      void response.body?.cancel?.().catch(() => undefined);
    }
    if (timedOut) {
      throw new Error(`Iceberg S3 ${method} ${uri} timed out after ${reportedTimeoutMs}ms.`, { cause: error });
    }
    throw error;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    clearTimeout(timer);
  }
}

async function runIcebergS3CredentialsWithTimeout(
  provider: AwsSigV4CredentialsProvider,
  method: 'PUT' | 'GET' | 'DELETE',
  uri: string,
  timeoutMs: number,
  reportedTimeoutMs: number,
  callerSignal: AbortSignal | undefined,
): Promise<AwsSigV4Credentials> {
  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`);
  }
  const budgetMs = Math.max(1, timeoutMs);
  const timeoutController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new DOMException(`Iceberg S3 ${method} ${uri} credential lookup exceeded timeout of ${reportedTimeoutMs}ms.`, 'TimeoutError'));
  }, budgetMs);
  timer.unref?.();
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutController.signal]) : timeoutController.signal;
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`));
      return;
    }
    onAbort = () => reject(signal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const credsPromise = Promise.resolve().then(() => provider());
    credsPromise.catch(() => undefined);
    return await Promise.race([credsPromise, abortPromise]);
  } catch (error) {
    if (timedOut) {
      throw new Error(`Iceberg S3 ${method} ${uri} timed out after ${reportedTimeoutMs}ms during credential resolution.`, { cause: error });
    }
    throw error;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    clearTimeout(timer);
  }
}

/**
 * Pure SigV4 S3 object storage client used for remote Iceberg Parquet files and
 * Avro manifest/manifest-list files. Automatically prefers per-table vended
 * credentials returned by AWS S3 Tables and falls back to EKS Pod Identity /
 * AWS environment credentials.
 */
export function createIcebergS3ObjectStorage(options: {
  readonly region?: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly credentialsProvider?: AwsSigV4CredentialsProvider;
  readonly fetch?: ApplicationIcebergFetch;
  readonly now?: () => Date;
  /** Per-request timeout in milliseconds (clamped to `<= 2_147_483_647`). Defaults to `60_000`. */
  readonly requestTimeoutMs?: number;
} = {}): ApplicationIcebergRemoteObjectStorage {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const requestTimeoutMs = resolveIcebergS3RequestTimeoutMs(options.requestTimeoutMs);
  const defaultCreds = options.credentialsProvider ?? createDefaultAwsSigV4CredentialsProvider({ fetch: fetchImpl, now });

  const resolveRequest = async (
    method: 'PUT' | 'GET' | 'DELETE',
    uri: string,
    deadlineMs: number,
    storageCredentials?: IcebergVendedStorageCredentials,
    signal?: AbortSignal,
  ): Promise<{ readonly url: string; readonly region: string; readonly credentials: AwsSigV4Credentials }> => {
    if (signal?.aborted) {
      throw signal.reason ?? new Error(`Iceberg S3 ${method} ${uri} aborted.`);
    }
    const parsed = parseS3Uri(uri);
    if (!parsed) {
      throw new Error(`Iceberg S3 object storage requires an s3:// URI, received ${JSON.stringify(uri)}.`);
    }
    // @environment runtime ARCHIMANCY_ICEBERG_CATALOG_REGION: written into lakehouse workloads by the deploy target.
    // @environment runtime AWS_REGION: set in the workload by the deploy target or the AWS platform.
    // @environment runtime AWS_DEFAULT_REGION: set in the workload by the deploy target or the AWS platform.
    const region = storageCredentials?.region
      || options.region
      || process.env.ARCHIMANCY_ICEBERG_CATALOG_REGION
      || process.env.AWS_REGION
      || process.env.AWS_DEFAULT_REGION
      || 'us-east-1';
    const endpoint = storageCredentials?.endpoint ?? options.endpoint;
    const forcePathStyle = storageCredentials?.forcePathStyle ?? options.forcePathStyle ?? Boolean(endpoint);
    const encodedKey = parsed.key.split('/').map(awsUriEncode).join('/');
    let url: string;
    if (endpoint) {
      const base = endpoint.replace(/\/+$/u, '');
      if (forcePathStyle) {
        url = `${base}/${awsUriEncode(parsed.bucket)}/${encodedKey}`;
      } else {
        const parsedEndpoint = new URL(base);
        parsedEndpoint.hostname = `${parsed.bucket}.${parsedEndpoint.hostname}`;
        url = `${parsedEndpoint.origin}/${encodedKey}`;
      }
    } else if (forcePathStyle) {
      url = `https://s3.${region}.amazonaws.com/${awsUriEncode(parsed.bucket)}/${encodedKey}`;
    } else {
      url = `https://${parsed.bucket}.s3.${region}.amazonaws.com/${encodedKey}`;
    }
    const credentials: AwsSigV4Credentials = storageCredentials
      ? {
          accessKeyId: storageCredentials.accessKeyId,
          secretAccessKey: storageCredentials.secretAccessKey,
          ...(storageCredentials.sessionToken ? { sessionToken: storageCredentials.sessionToken } : {}),
        }
      : await runIcebergS3CredentialsWithTimeout(
          defaultCreds,
          method,
          uri,
          deadlineMs - Date.now(),
          requestTimeoutMs,
          signal,
        );
    return { url, region, credentials };
  };

  const remainingTimeoutMs = (method: 'PUT' | 'GET' | 'DELETE', uri: string, deadlineMs: number): number => {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      throw new Error(`Iceberg S3 ${method} ${uri} timed out after ${requestTimeoutMs}ms.`);
    }
    return remaining;
  };

  return {
    async putObject(uri, bytes, contentType, storageCredentials, signal) {
      const deadlineMs = Date.now() + requestTimeoutMs;
      const { url, region, credentials } = await resolveRequest('PUT', uri, deadlineMs, storageCredentials, signal);
      const headers = signAwsSigV4Request({
        method: 'PUT',
        url,
        headers: { 'content-type': contentType },
        body: bytes,
        region,
        service: 's3',
        credentials,
        now: now(),
      });
      await fetchIcebergS3WithTimeout(
        fetchImpl,
        'PUT',
        uri,
        url,
        { method: 'PUT', headers, body: Buffer.from(bytes) },
        remainingTimeoutMs('PUT', uri, deadlineMs),
        requestTimeoutMs,
        signal,
        async (response) => {
          if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`Iceberg S3 PUT ${uri} failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.`);
          }
        },
      );
    },

    async getObject(uri, storageCredentials, signal) {
      const deadlineMs = Date.now() + requestTimeoutMs;
      const { url, region, credentials } = await resolveRequest('GET', uri, deadlineMs, storageCredentials, signal);
      const headers = signAwsSigV4Request({
        method: 'GET',
        url,
        region,
        service: 's3',
        credentials,
        now: now(),
      });
      return fetchIcebergS3WithTimeout(
        fetchImpl,
        'GET',
        uri,
        url,
        { method: 'GET', headers },
        remainingTimeoutMs('GET', uri, deadlineMs),
        requestTimeoutMs,
        signal,
        async (response) => {
          if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`Iceberg S3 GET ${uri} failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.`);
          }
          return new Uint8Array(await response.arrayBuffer());
        },
      );
    },

    async deleteObject(uri, storageCredentials, signal) {
      const deadlineMs = Date.now() + requestTimeoutMs;
      const { url, region, credentials } = await resolveRequest('DELETE', uri, deadlineMs, storageCredentials, signal);
      const headers = signAwsSigV4Request({
        method: 'DELETE',
        url,
        region,
        service: 's3',
        credentials,
        now: now(),
      });
      await fetchIcebergS3WithTimeout(
        fetchImpl,
        'DELETE',
        uri,
        url,
        { method: 'DELETE', headers },
        remainingTimeoutMs('DELETE', uri, deadlineMs),
        requestTimeoutMs,
        signal,
        async (response) => {
          if (!response.ok && response.status !== 404) {
            const detail = await response.text().catch(() => '');
            throw new Error(`Iceberg S3 DELETE ${uri} failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.`);
          }
        },
      );
    },
  };
}

/** Apache Iceberg REST Catalog v1 client supporting none, bearer, OAuth2, and AWS SigV4 auth. */
export function createIcebergRestCatalogClient(
  options: IcebergRestCatalogClientOptions,
): IcebergCatalogClient {
  const baseUri = options.uri.trim().replace(/\/+$/u, '');
  if (!/^https?:\/\//u.test(baseUri)) {
    throw new Error(`Iceberg REST catalog URI ${JSON.stringify(options.uri)} must use http:// or https://.`);
  }
  if (!options.warehouse.trim()) {
    throw new Error('Iceberg REST catalog warehouse must be non-empty.');
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const auth: IcebergRestClientAuth = options.auth ?? { kind: 'none' };
  const accessDelegation = options.accessDelegation ?? (auth.kind === 'sigv4' ? 'vended-credentials' : 'none');
  const sigv4Region = auth.kind === 'sigv4' ? auth.region : undefined;
  const sigv4Provider = auth.kind === 'sigv4'
    ? (auth.credentialsProvider ?? createDefaultAwsSigV4CredentialsProvider({ fetch: fetchImpl, now }))
    : undefined;

  let resolvedPrefix: string | undefined = options.prefix;
  let configLoaded = options.prefix !== undefined;
  let configPromise: Promise<void> | undefined;
  let oauthToken: { readonly token: string; readonly expiresAtMs: number } | undefined;

  const authHeaders = async (method: string, url: string, body: string | undefined, extra: Record<string, string>): Promise<Record<string, string>> => {
    const baseHeaders: Record<string, string> = {
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...extra,
    };
    if (auth.kind === 'none') return baseHeaders;
    if (auth.kind === 'bearer') {
      const token = auth.tokenProvider
        ? await auth.tokenProvider()
        : auth.tokenSecretEnvironment
          ? process.env[auth.tokenSecretEnvironment]
          : undefined;
      if (!token?.trim()) {
        throw new Error(`Iceberg REST catalog bearer token is missing${auth.tokenSecretEnvironment ? ` (${auth.tokenSecretEnvironment})` : ''}.`);
      }
      return { ...baseHeaders, authorization: `Bearer ${token.trim()}` };
    }
    if (auth.kind === 'oauth2') {
      if (!oauthToken || oauthToken.expiresAtMs - 30_000 <= now().getTime()) {
        const rawCredential = auth.credentialProvider
          ? await auth.credentialProvider()
          : auth.credentialSecretEnvironment
            ? process.env[auth.credentialSecretEnvironment]
            : undefined;
        if (!rawCredential?.trim()) {
          throw new Error(`Iceberg REST catalog OAuth2 credential is missing${auth.credentialSecretEnvironment ? ` (${auth.credentialSecretEnvironment})` : ''}.`);
        }
        const colon = rawCredential.indexOf(':');
        const tokenUrl = auth.tokenEndpoint?.trim() || `${baseUri}/v1/oauth/tokens`;
        const form = new URLSearchParams({ grant_type: 'client_credentials' });
        if (colon > 0) {
          form.set('client_id', rawCredential.slice(0, colon));
          form.set('client_secret', rawCredential.slice(colon + 1));
        } else {
          form.set('client_secret', rawCredential);
        }
        if (auth.scope) form.set('scope', auth.scope);
        const tokenResponse = await fetchImpl(tokenUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: form.toString(),
        });
        if (!tokenResponse.ok) {
          throw new Error(`Iceberg REST catalog OAuth2 token endpoint returned HTTP ${tokenResponse.status}.`);
        }
        const tokenBody = (await tokenResponse.json()) as Readonly<Record<string, unknown>>;
        const accessToken = typeof tokenBody.access_token === 'string' ? tokenBody.access_token : '';
        const expiresIn = typeof tokenBody.expires_in === 'number' && Number.isFinite(tokenBody.expires_in) ? tokenBody.expires_in : 300;
        if (!accessToken) throw new Error('Iceberg REST catalog OAuth2 response omitted access_token.');
        oauthToken = { token: accessToken, expiresAtMs: now().getTime() + expiresIn * 1_000 };
      }
      return { ...baseHeaders, authorization: `Bearer ${oauthToken.token}` };
    }
    const credentials = await sigv4Provider!();
    return {
      ...signAwsSigV4Request({
        method,
        url,
        headers: baseHeaders,
        ...(body !== undefined ? { body } : {}),
        region: auth.region,
        service: auth.signingName ?? 's3tables',
        credentials,
        now: now(),
      }),
    };
  };

  const requestJson = async (
    method: string,
    url: string,
    payload?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ readonly status: number; readonly body: unknown }> => {
    const body = payload === undefined ? undefined : stringifyIcebergRestJson(payload);
    const headers = await authHeaders(method, url, body, extraHeaders);
    const response = await fetchImpl(url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    const text = await response.text();
    let parsed: unknown;
    if (text.trim()) {
      try {
        parsed = parseIcebergRestJson(text);
      } catch {
        parsed = text;
      }
    }
    return { status: response.status, body: parsed };
  };

  const ensureConfig = async (): Promise<string> => {
    if (!configLoaded) {
      if (!configPromise) {
        configPromise = (async () => {
          const configUrl = `${baseUri}/v1/config?warehouse=${encodeURIComponent(options.warehouse)}`;
          const response = await requestJson('GET', configUrl);
          if (response.status >= 200 && response.status < 300 && response.body && typeof response.body === 'object') {
            const overrides = Reflect.get(response.body, 'overrides');
            const defaults = Reflect.get(response.body, 'defaults');
            const candidatePrefix = (overrides && typeof overrides === 'object' ? Reflect.get(overrides, 'prefix') : undefined)
              ?? (defaults && typeof defaults === 'object' ? Reflect.get(defaults, 'prefix') : undefined);
            if (typeof candidatePrefix === 'string' && candidatePrefix.trim()) {
              resolvedPrefix = candidatePrefix.trim().replace(/^\/+|\/+$/gu, '');
            }
          } else if (response.status !== 404) {
            throw new Error(`Iceberg REST catalog /v1/config failed with HTTP ${response.status}${formatIcebergRestErrorDetail(response.body)}.`);
          }
          configLoaded = true;
        })().finally(() => {
          configPromise = undefined;
        });
      }
      await configPromise;
    }
    return resolvedPrefix ? `${baseUri}/v1/${resolvedPrefix}` : `${baseUri}/v1`;
  };

  const encodeNamespace = (namespace: readonly string[]): string =>
    encodeURIComponent(namespace.join('\x1f'));

  return {
    kind: 'rest',
    async ensureNamespace(namespace) {
      const root = await ensureConfig();
      const nsPath = `${root}/namespaces/${encodeNamespace(namespace)}`;
      const existing = await requestJson('GET', nsPath);
      if (existing.status >= 200 && existing.status < 300) return;
      if (existing.status !== 404) {
        throw new Error(`Iceberg REST catalog GET namespace ${namespace.join('.')} failed with HTTP ${existing.status}${formatIcebergRestErrorDetail(existing.body)}.`);
      }
      const created = await requestJson('POST', `${root}/namespaces`, { namespace: [...namespace], properties: {} });
      if ((created.status >= 200 && created.status < 300) || created.status === 409) return;
      throw new Error(`Iceberg REST catalog POST namespace ${namespace.join('.')} failed with HTTP ${created.status}${formatIcebergRestErrorDetail(created.body)}.`);
    },
    async loadTable(namespace, table) {
      const root = await ensureConfig();
      const delegationHeaders: Record<string, string> = accessDelegation === 'vended-credentials'
        ? { 'X-Iceberg-Access-Delegation': 'vended-credentials' }
        : {};
      const response = await requestJson(
        'GET',
        `${root}/namespaces/${encodeNamespace(namespace)}/tables/${encodeURIComponent(table)}`,
        undefined,
        delegationHeaders,
      );
      if (response.status === 404) return undefined;
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Iceberg REST catalog loadTable ${namespace.join('.')}.${table} failed with HTTP ${response.status}${formatIcebergRestErrorDetail(response.body)}.`);
      }
      return validateIcebergTableLoadResult(response.body, namespace, table, sigv4Region);
    },
    async createTable(request) {
      const root = await ensureConfig();
      const delegationHeaders: Record<string, string> = accessDelegation === 'vended-credentials'
        ? { 'X-Iceberg-Access-Delegation': 'vended-credentials' }
        : {};
      const response = await requestJson(
        'POST',
        `${root}/namespaces/${encodeNamespace(request.namespace)}/tables`,
        {
          name: request.name,
          schema: request.schema,
          // Explicit boolean required by strict Iceberg REST catalogs such as AWS S3 Tables.
          'stage-create': false,
          ...(request.location ? { location: request.location } : {}),
          ...(request.properties ? { properties: request.properties } : {}),
        },
        delegationHeaders,
      );
      if (response.status === 409) {
        const reloaded = await this.loadTable(request.namespace, request.name);
        if (reloaded) return reloaded;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Iceberg REST catalog createTable ${request.namespace.join('.')}.${request.name} failed with HTTP ${response.status}${formatIcebergRestErrorDetail(response.body)}.`);
      }
      const created = validateIcebergTableLoadResult(response.body, request.namespace, request.name, sigv4Region);
      if (accessDelegation === 'vended-credentials' && !created.storageCredentials) {
        const reloaded = await this.loadTable(request.namespace, request.name);
        if (reloaded) return reloaded;
      }
      return created;
    },
    async commitTable(namespace, table, request) {
      const root = await ensureConfig();
      const response = await requestJson('POST', `${root}/namespaces/${encodeNamespace(namespace)}/tables/${encodeURIComponent(table)}`, request);
      if (response.status === 409) {
        const detail = response.body && typeof response.body === 'object'
          ? String(Reflect.get(Reflect.get(response.body, 'error') ?? {}, 'message') ?? '')
          : undefined;
        throw new ApplicationIcebergCatalogConflictError(namespace, table, detail || undefined);
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Iceberg REST catalog commitTable ${namespace.join('.')}.${table} failed with HTTP ${response.status}${formatIcebergRestErrorDetail(response.body)}.`);
      }
      return validateIcebergTableLoadResult(response.body, namespace, table, sigv4Region);
    },
  };
}

/**
 * Durable local-filesystem Iceberg catalog storing real Iceberg v2 metadata JSON
 * with atomic version hints and strict `assert-ref-snapshot-id` CAS enforcement.
 */
export function createLocalDirectoryIcebergCatalog(options: {
  readonly root: string;
  readonly now?: () => Date;
}): IcebergCatalogClient {
  const warehouseRoot = resolve(options.root);
  const now = options.now ?? (() => new Date());
  const namespaceDir = (namespace: readonly string[]): string =>
    join(warehouseRoot, ...namespace.map(safeCatalogSegment));
  const tableDir = (namespace: readonly string[], table: string): string =>
    join(namespaceDir(namespace), safeCatalogSegment(table));
  const hintPath = (dir: string): string => join(dir, 'metadata', 'version-hint.json');
  const metadataPath = (dir: string, version: number): string => join(dir, 'metadata', `v${version}.metadata.json`);

  let writeTail: Promise<void> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const result = writeTail.then(work, work);
    writeTail = result.then(() => undefined, () => undefined);
    return result;
  };

  return {
    kind: 'local-directory',
    async ensureNamespace(namespace) {
      await mkdir(namespaceDir(namespace), { recursive: true, mode: 0o700 });
    },
    async loadTable(namespace, table) {
      const dir = tableDir(namespace, table);
      const hint = await readOptionalJson<{ readonly version: number }>(hintPath(dir));
      if (!hint) return undefined;
      const location = metadataPath(dir, hint.version);
      const metadata = await readOptionalJson<IcebergTableMetadata>(location);
      if (!metadata) return undefined;
      return { 'metadata-location': location, metadata };
    },
    createTable(request) {
      return serialize(async () => {
        await this.ensureNamespace(request.namespace);
        const dir = tableDir(request.namespace, request.name);
        const existing = await this.loadTable(request.namespace, request.name);
        if (existing) return existing;
        await mkdir(join(dir, 'metadata'), { recursive: true, mode: 0o700 });
        await mkdir(join(dir, 'data'), { recursive: true, mode: 0o700 });
        const metadata: IcebergTableMetadata = {
          'format-version': 2,
          'table-uuid': randomUUID(),
          location: request.location ?? dir,
          'last-sequence-number': 0,
          'last-updated-ms': now().getTime(),
          'last-column-id': maxIcebergFieldId(request.schema.fields),
          'current-schema-id': request.schema['schema-id'],
          schemas: [request.schema],
          'default-spec-id': 0,
          'partition-specs': [{ 'spec-id': 0, fields: [] }],
          'last-partition-id': 999,
          'current-snapshot-id': -1,
          snapshots: [],
          'snapshot-log': [],
          refs: {},
          properties: { ...(request.properties ?? {}) },
        };
        const location = metadataPath(dir, 1);
        await writeJsonAtomic(location, metadata);
        await writeJsonAtomic(hintPath(dir), { version: 1 });
        return { 'metadata-location': location, metadata };
      });
    },
    commitTable(namespace, table, request) {
      return serialize(async () => {
        const dir = tableDir(namespace, table);
        const hint = await readOptionalJson<{ readonly version: number }>(hintPath(dir));
        if (!hint) {
          throw new Error(`Iceberg table ${namespace.join('.')}.${table} does not exist.`);
        }
        const currentLocation = metadataPath(dir, hint.version);
        const current = await readOptionalJson<IcebergTableMetadata>(currentLocation);
        if (!current) {
          throw new Error(`Iceberg table metadata ${currentLocation} is missing.`);
        }
        const updated = applyIcebergCommit(namespace, table, current, request, now().getTime());
        const nextVersion = hint.version + 1;
        const nextLocation = metadataPath(dir, nextVersion);
        await writeJsonAtomic(nextLocation, updated);
        await writeJsonAtomic(hintPath(dir), { version: nextVersion });
        return { 'metadata-location': nextLocation, metadata: updated };
      });
    },
  };
}

export interface LocalIcebergRestCatalogServer {
  readonly uri: string;
  readonly root: string;
  readonly requests: readonly { readonly method: string; readonly path: string; readonly status: number }[];
  close(): Promise<void>;
}

/**
 * Lightweight loopback Apache Iceberg REST Catalog v1 server backed by
 * `createLocalDirectoryIcebergCatalog`. Used for local development and neutral
 * vertical tests exercising the full HTTP Iceberg REST protocol.
 */
export async function createLocalIcebergRestCatalogServer(options: {
  readonly root: string;
  readonly prefix?: string;
  readonly expectedBearerToken?: string;
  readonly port?: number;
  readonly now?: () => Date;
}): Promise<LocalIcebergRestCatalogServer> {
  const catalog = createLocalDirectoryIcebergCatalog({ root: options.root, ...(options.now ? { now: options.now } : {}) });
  const prefix = (options.prefix ?? 'local').replace(/^\/+|\/+$/gu, '');
  const requests: Array<{ readonly method: string; readonly path: string; readonly status: number }> = [];

  const sendJson = (res: ServerResponse, status: number, payload: unknown): void => {
    const encoded = stringifyIcebergRestJson(payload);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(encoded) });
    res.end(encoded);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const recordAndSend = (status: number, payload: unknown): void => {
      requests.push({ method, path: url.pathname, status });
      sendJson(res, status, payload);
    };
    try {
      if (options.expectedBearerToken) {
        const expected = `Bearer ${options.expectedBearerToken}`;
        if (req.headers.authorization !== expected) {
          recordAndSend(401, { error: { message: 'Unauthorized', type: 'NotAuthorizedException', code: 401 } });
          return;
        }
      }
      if (method === 'GET' && url.pathname === '/v1/config') {
        recordAndSend(200, { defaults: {}, overrides: { prefix } });
        return;
      }
      const routeBase = `/v1/${prefix}`;
      if (!url.pathname.startsWith(routeBase)) {
        recordAndSend(404, { error: { message: 'Unknown Iceberg REST route', type: 'NoSuchRouteException', code: 404 } });
        return;
      }
      const sub = url.pathname.slice(routeBase.length);
      const bodyText = method === 'POST' ? await readHttpBody(req) : '';
      const body = bodyText ? (parseIcebergRestJson(bodyText) as Record<string, unknown>) : {};

      if (method === 'POST' && sub === '/namespaces') {
        const ns = Array.isArray(body.namespace) ? body.namespace.map(String) : [];
        await catalog.ensureNamespace(ns);
        recordAndSend(200, { namespace: ns, properties: {} });
        return;
      }
      const nsMatch = /^\/namespaces\/([^/]+)$/u.exec(sub);
      if (method === 'GET' && nsMatch) {
        const ns = decodeURIComponent(nsMatch[1]!).split('\x1f');
        await catalog.ensureNamespace(ns);
        recordAndSend(200, { namespace: ns, properties: {} });
        return;
      }
      const createTableMatch = /^\/namespaces\/([^/]+)\/tables$/u.exec(sub);
      if (method === 'POST' && createTableMatch) {
        const ns = decodeURIComponent(createTableMatch[1]!).split('\x1f');
        const created = await catalog.createTable({
          namespace: ns,
          name: String(body.name ?? ''),
          schema: body.schema as IcebergTableSchema,
          ...(typeof body.location === 'string' ? { location: body.location } : {}),
          ...(body.properties && typeof body.properties === 'object' ? { properties: body.properties as Record<string, string> } : {}),
        });
        recordAndSend(200, created);
        return;
      }
      const tableMatch = /^\/namespaces\/([^/]+)\/tables\/([^/]+)$/u.exec(sub);
      if (tableMatch) {
        const ns = decodeURIComponent(tableMatch[1]!).split('\x1f');
        const table = decodeURIComponent(tableMatch[2]!);
        if (method === 'GET') {
          const loaded = await catalog.loadTable(ns, table);
          if (!loaded) {
            recordAndSend(404, { error: { message: 'Table does not exist', type: 'NoSuchTableException', code: 404 } });
            return;
          }
          recordAndSend(200, loaded);
          return;
        }
        if (method === 'POST') {
          const committed = await catalog.commitTable(ns, table, body as unknown as IcebergCatalogCommitRequest);
          recordAndSend(200, committed);
          return;
        }
      }
      recordAndSend(404, { error: { message: `Route ${sub} not found`, type: 'NoSuchRouteException', code: 404 } });
    } catch (cause) {
      if (cause instanceof ApplicationIcebergCatalogConflictError) {
        recordAndSend(409, { error: { message: cause.message, type: 'CommitFailedException', code: 409 } });
        return;
      }
      const message = cause instanceof Error ? cause.message : String(cause);
      recordAndSend(500, { error: { message, type: 'InternalServerError', code: 500 } });
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Local Iceberg REST catalog server failed to bind a TCP port.');
  }
  return {
    uri: `http://127.0.0.1:${address.port}`,
    root: resolve(options.root),
    requests,
    close: () => new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
      server.closeAllConnections();
    }),
  };
}

/** Deterministic translation from a closed object JSON Schema to an Apache Iceberg v2 schema. */
export function jsonSchemaToIcebergSchema(
  schema: Readonly<Record<string, unknown>>,
  schemaId = 0,
): IcebergTableSchema {
  if (schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
    throw new Error('Iceberg lakehouse tables require an object row schema with explicit properties.');
  }
  let nextFieldId = 1;
  const allocateId = (): number => {
    const id = nextFieldId;
    nextFieldId += 1;
    return id;
  };
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.filter((entry): entry is string => typeof entry === 'string') : []);

  const convertType = (value: unknown, path: string): { readonly type: IcebergType; readonly nullable: boolean } => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Iceberg schema field ${path} is invalid.`);
    }
    const candidate = value as Readonly<Record<string, unknown>>;
    if (Array.isArray(candidate.anyOf)) {
      const hasNull = candidate.anyOf.some((entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'type') === 'null');
      const nonNull = candidate.anyOf.filter((entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'type') !== 'null');
      if (nonNull.length === 1) {
        const inner = convertType(nonNull[0], path);
        return { type: inner.type, nullable: hasNull || inner.nullable };
      }
      return { type: 'string', nullable: true };
    }
    const rawType = candidate.type;
    if (Array.isArray(rawType)) {
      const hasNull = rawType.includes('null');
      const concrete = rawType.filter((entry) => entry !== 'null');
      if (concrete.length === 1) {
        const inner = convertType({ ...candidate, type: concrete[0] }, path);
        return { type: inner.type, nullable: hasNull || inner.nullable };
      }
      return { type: 'string', nullable: true };
    }
    if (rawType === 'string') return { type: 'string', nullable: false };
    if (rawType === 'integer') return { type: 'long', nullable: false };
    if (rawType === 'number') return { type: 'double', nullable: false };
    if (rawType === 'boolean') return { type: 'boolean', nullable: false };
    if (rawType === 'array') {
      const elementId = allocateId();
      const element = candidate.items ? convertType(candidate.items, `${path}[]`) : { type: 'string' as const, nullable: true };
      return {
        type: { type: 'list', 'element-id': elementId, element: element.type, 'element-required': !element.nullable },
        nullable: false,
      };
    }
    if (rawType === 'object') {
      const props = candidate.properties && typeof candidate.properties === 'object' && !Array.isArray(candidate.properties)
        ? Object.entries(candidate.properties as Readonly<Record<string, unknown>>).sort(([left], [right]) => left.localeCompare(right))
        : [];
      const childRequired = new Set(Array.isArray(candidate.required) ? candidate.required.filter((entry): entry is string => typeof entry === 'string') : []);
      const fields: IcebergSchemaField[] = props.map(([name, child]) => {
        const fieldId = allocateId();
        const converted = convertType(child, `${path}.${name}`);
        return {
          id: fieldId,
          name,
          required: childRequired.has(name) && !converted.nullable,
          type: converted.type,
        };
      });
      return { type: { type: 'struct', fields }, nullable: false };
    }
    return { type: 'string', nullable: true };
  };

  const properties = Object.entries(schema.properties as Readonly<Record<string, unknown>>)
    .sort(([left], [right]) => left.localeCompare(right));
  const fields: IcebergSchemaField[] = properties.map(([name, property]) => {
    const id = allocateId();
    const converted = convertType(property, name);
    return {
      id,
      name,
      required: requiredSet.has(name) && !converted.nullable,
      type: converted.type,
    };
  });
  fields.push({
    id: allocateId(),
    name: '__archimancy_row_id',
    required: true,
    type: 'string',
  });
  return Object.freeze({ type: 'struct', 'schema-id': schemaId, fields: Object.freeze(fields) });
}

export type ApplicationIcebergPolarsEngineRequest =
  | {
    readonly schemaVersion: 'archimancy.icebergPolarsEngine/v1alpha1';
    readonly op: 'write';
    readonly datasetId: string;
    readonly tableLocation: string;
    readonly snapshotId: string;
    readonly frontier: string;
    readonly schema: Readonly<Record<string, unknown>>;
    readonly rows: readonly Readonly<Record<string, unknown>>[];
    readonly rowIdentities: readonly string[];
    readonly partition?: Readonly<Record<string, string>>;
  }
  | {
    readonly schemaVersion: 'archimancy.icebergPolarsEngine/v1alpha1';
    readonly op: 'query';
    readonly datasetId: string;
    readonly snapshotId: string;
    readonly schema: Readonly<Record<string, unknown>>;
    readonly dataFiles: readonly ApplicationIcebergDataFileSpec[];
    readonly compiled: CompiledApplicationLakehouseQuery;
    readonly offset: number;
    readonly limit: number;
    readonly maximumScannedBytes?: number;
  };

export type ApplicationIcebergPolarsEngineResponse =
  | { readonly ok: true; readonly dataFile: ApplicationIcebergDataFileSpec }
  | { readonly ok: true; readonly rows: readonly Readonly<Record<string, unknown>>[]; readonly hasMore: boolean; readonly scannedBytes: number; readonly durationMs: number }
  | { readonly ok: false; readonly error: string; readonly code?: string };

export type ApplicationIcebergPolarsRunner = (
  request: ApplicationIcebergPolarsEngineRequest,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
) => Promise<ApplicationIcebergPolarsEngineResponse>;

export interface PolarsIcebergLakehouseEngineOptions {
  readonly pythonBin?: string;
  readonly runner?: ApplicationIcebergPolarsRunner;
}

/**
 * Neutral Python 3 + Polars 2 worker script implementing the exact
 * `archimancy.icebergPolarsEngine/v1alpha1` Parquet write & query contract.
 */
export const archimancyPolarsIcebergWorkerScript = `
import hashlib, json, os, sys, time, uuid
import polars as pl

req = json.load(sys.stdin)
op = req.get("op")
started = time.monotonic()

def build_expr(node):
    kind = node["kind"]
    if kind == "and":
        acc = build_expr(node["operands"][0])
        for child in node["operands"][1:]:
            acc = acc & build_expr(child)
        return acc
    if kind == "or":
        acc = build_expr(node["operands"][0])
        for child in node["operands"][1:]:
            acc = acc | build_expr(child)
        return acc
    col = pl.col(node["path"][0])
    for seg in node["path"][1:]:
        col = col.struct.field(seg)
    if kind == "in" or kind == "notIn":
        vals = node.get("values", [])
        has_null = any(v is None for v in vals)
        non_nulls = [v for v in vals if v is not None]
        if kind == "in":
            if not vals:
                return pl.lit(False)
            parts = []
            if non_nulls:
                parts.append(col.is_in(non_nulls))
            if has_null:
                parts.append(col.is_null())
            acc = parts[0]
            for part in parts[1:]:
                acc = acc | part
            return acc.fill_null(False)
        if not vals:
            return pl.lit(True)
        if not non_nulls:
            return col.is_not_null()
        if has_null:
            return col.is_not_null() & (~col.is_in(non_nulls).fill_null(False))
        return col.is_null() | (~col.is_in(non_nulls).fill_null(False))
    if kind == "arrayContains" or kind == "arrayContainsAny":
        vals = node.get("values", [])
        if not vals:
            return pl.lit(False)
        acc = col.list.contains(vals[0]).fill_null(False)
        for v in vals[1:]:
            acc = acc | col.list.contains(v).fill_null(False)
        return acc
    op_name = node["operator"]
    val = node["value"]
    if val is None:
        return col.is_null() if op_name == "eq" else col.is_not_null()
    if op_name == "eq": return col == val
    if op_name == "ne": return col != val
    if op_name == "lt": return col < val
    if op_name == "lte": return col <= val
    if op_name == "gt": return col > val
    if op_name == "gte": return col >= val
    raise ValueError(f"Unsupported operator: {op_name}")

try:
    if op == "write":
        rows = [dict(r, __archimancy_row_id=req["rowIdentities"][i]) for i, r in enumerate(req["rows"])]
        data_dir = os.path.join(req["tableLocation"], "data")
        os.makedirs(data_dir, exist_ok=True)
        digest_input = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode("utf-8")
        file_hash = hashlib.sha256(digest_input).hexdigest()
        file_path = os.path.join(data_dir, f"part-{file_hash}-{uuid.uuid4().hex[:12]}.parquet")
        tmp_path = f"{file_path}.{os.getpid()}.tmp"
        pl.DataFrame(rows).write_parquet(tmp_path, compression="zstd")
        os.replace(tmp_path, file_path)
        with open(file_path, "rb") as fh:
            raw = fh.read()
        out = {
            "ok": True,
            "dataFile": {
                "filePath": file_path,
                "fileFormat": "parquet",
                "recordCount": len(rows),
                "fileSizeInBytes": len(raw),
                "digest": "sha256:" + hashlib.sha256(raw).hexdigest(),
                **({"partition": req["partition"]} if req.get("partition") else {}),
            },
        }
        json.dump(out, sys.stdout)
    elif op == "query":
        paths = [f["filePath"] for f in req["dataFiles"]]
        scanned = sum(int(f["fileSizeInBytes"]) for f in req["dataFiles"])
        max_bytes = req.get("maximumScannedBytes")
        if max_bytes is not None and scanned > max_bytes:
            json.dump({"ok": False, "code": "ARCHIMANCY_ICEBERG_LAKEHOUSE_LIMIT", "error": f"scannedBytes {scanned} exceeds {max_bytes}"}, sys.stdout)
            sys.exit(0)
        if not paths:
            json.dump({"ok": True, "rows": [], "hasMore": False, "scannedBytes": 0, "durationMs": 0}, sys.stdout)
            sys.exit(0)
        lf = pl.scan_parquet(paths)
        compiled = req["compiled"]
        if compiled.get("where"):
            lf = lf.filter(build_expr(compiled["where"]))
        distinct_by = compiled.get("distinctBy")
        if distinct_by:
            d_exprs = []
            d_desc = []
            for item in distinct_by.get("orderBy", []):
                c = pl.col(item["path"][0])
                for seg in item["path"][1:]:
                    c = c.struct.field(seg)
                d_exprs.append(c)
                d_desc.append(item["direction"] == "desc")
            d_exprs.append(pl.col("__archimancy_row_id"))
            d_desc.append(False)
            lf = lf.sort(d_exprs, descending=d_desc, nulls_last=False)
            p_cols = []
            temp_cols = []
            for idx, path in enumerate(distinct_by.get("partitionBy", [])):
                if len(path) == 1:
                    p_cols.append(path[0])
                else:
                    c = pl.col(path[0])
                    for seg in path[1:]:
                        c = c.struct.field(seg)
                    alias = f"__archimancy_part_{idx}"
                    lf = lf.with_columns(c.alias(alias))
                    p_cols.append(alias)
                    temp_cols.append(alias)
            lf = lf.unique(subset=p_cols, keep="first", maintain_order=True)
            if temp_cols:
                lf = lf.drop(temp_cols)
        order_by = compiled.get("orderBy", [])
        if order_by:
            exprs = []
            desc = []
            for item in order_by:
                c = pl.col(item["path"][0])
                for seg in item["path"][1:]:
                    c = c.struct.field(seg)
                exprs.append(c)
                desc.append(item["direction"] == "desc")
            exprs.append(pl.col("__archimancy_row_id"))
            desc.append(False)
            lf = lf.sort(exprs, descending=desc, nulls_last=False)
        offset = int(req["offset"])
        limit = int(req["limit"])
        df = lf.slice(offset, limit + 1).collect()
        has_more = df.height > limit
        if has_more:
            df = df.head(limit)
        if "__archimancy_row_id" in df.columns:
            df = df.drop("__archimancy_row_id")
        json.dump({
            "ok": True,
            "rows": df.to_dicts(),
            "hasMore": has_more,
            "scannedBytes": scanned,
            "durationMs": int((time.monotonic() - started) * 1000),
        }, sys.stdout)
    else:
        json.dump({"ok": False, "error": f"Unknown op: {op}"}, sys.stdout)
except Exception as exc:
    json.dump({"ok": False, "error": str(exc)}, sys.stdout)
`.trim();

/**
 * Injectable Polars 2 Python job engine adapter behind `ApplicationIcebergLakehouseEngine`.
 * Executes Parquet writes and scans via a Python 3 + Polars 2 process (or a custom job runner).
 */
export function createPolarsIcebergLakehouseEngine(
  options: PolarsIcebergLakehouseEngineOptions = {},
): ApplicationIcebergLakehouseEngine {
  const pythonBin = options.pythonBin ?? 'python3';
  const runner: ApplicationIcebergPolarsRunner = options.runner ?? ((request, runOptions) =>
    runPolarsPythonSubprocess(pythonBin, request, runOptions));

  return {
    kind: 'polars',
    async writeDataFile<TRow extends object>(
      request: ApplicationIcebergEngineWriteRequest<TRow>,
    ): Promise<ApplicationIcebergDataFileSpec> {
      const response = await runner({
        schemaVersion: 'archimancy.icebergPolarsEngine/v1alpha1',
        op: 'write',
        datasetId: request.datasetId,
        tableLocation: request.tableLocation,
        snapshotId: request.snapshotId,
        frontier: request.frontier,
        schema: request.schema,
        rows: request.rows as readonly Readonly<Record<string, unknown>>[],
        rowIdentities: request.rowIdentities,
        ...(request.partitions?.[0] ? { partition: request.partitions[0] } : {}),
      }, {});
      if (!response.ok || !('dataFile' in response)) {
        throw new Error(`Polars Iceberg engine write failed: ${response.ok ? 'missing dataFile' : response.error}`);
      }
      return response.dataFile;
    },
    async executeQuery<TRow extends object>(
      request: ApplicationIcebergEngineQueryRequest,
    ): Promise<ApplicationIcebergEngineQueryResponse<TRow>> {
      const response = await runner({
        schemaVersion: 'archimancy.icebergPolarsEngine/v1alpha1',
        op: 'query',
        datasetId: request.datasetId,
        snapshotId: request.snapshotId,
        schema: request.schema,
        dataFiles: request.dataFiles,
        compiled: request.compiled,
        offset: request.offset,
        limit: request.limit,
        ...(request.maximumScannedBytes !== undefined ? { maximumScannedBytes: request.maximumScannedBytes } : {}),
      }, {
        ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      if (!response.ok || !('rows' in response)) {
        if (!response.ok && response.code === 'ARCHIMANCY_ICEBERG_LAKEHOUSE_LIMIT') {
          throw new ApplicationIcebergLimitError('scannedBytes', request.maximumScannedBytes ?? 0, request.dataFiles.reduce((sum, file) => sum + file.fileSizeInBytes, 0));
        }
        throw new Error(`Polars Iceberg engine query failed: ${response.ok ? 'missing rows' : response.error}`);
      }
      return {
        rows: response.rows as readonly TRow[],
        hasMore: response.hasMore,
        scannedBytes: response.scannedBytes,
        durationMs: response.durationMs,
        engine: 'polars',
      };
    },
  };
}

export interface IcebergApplicationLakehouseRuntimeOptions<TRow extends object> {
  readonly datasetId: string;
  readonly namespace: readonly string[];
  readonly table: string;
  readonly schemaRevision: string;
  readonly schema: SchemaInput<TRow>;
  readonly cursorKey: string;
  readonly catalog: IcebergCatalogClient;
  readonly engine: ApplicationIcebergLakehouseEngine;
  readonly tableLocation?: string;
  /** Optional remote object storage transport for s3:// Avro manifests & authority sidecars. */
  readonly remoteStorage?: ApplicationIcebergRemoteObjectStorage;
  readonly target?: 'local' | 'aws-local' | 'aws' | 'kubernetes';
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  readonly maximumConcurrentQueries?: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
  readonly now?: () => Date;
}

export type ApplicationIcebergPurgePartitionsRequest = ApplicationLakehousePurgePartitionsRequest;

export type ApplicationIcebergPurgePartitionsResult<TRow extends object> = ApplicationLakehousePurgePartitionsResult<TRow>;

export type ApplicationIcebergDeleteRowsRequest<TRow extends object> = ApplicationLakehouseDeleteRowsRequest<TRow>;

export type ApplicationIcebergDeleteRowsResult<TRow extends object> = ApplicationLakehouseDeleteRowsResult<TRow>;

export interface IcebergApplicationLakehouseRuntime<TRow extends object>
  extends ApplicationLakehousePublicationRuntime<TRow>,
    ApplicationLakehouseQueryRuntime<TRow> {
  readonly provider: 'iceberg';
  readonly engine: ApplicationIcebergEngineKind;
  readonly namespace: readonly string[];
  readonly table: string;
  purgePartitions(request: ApplicationIcebergPurgePartitionsRequest): Promise<ApplicationIcebergPurgePartitionsResult<TRow>>;
  deleteRows(request: ApplicationIcebergDeleteRowsRequest<TRow>): Promise<ApplicationIcebergDeleteRowsResult<TRow>>;
  current(): Promise<ApplicationLakehouseAuthorityManifest<TRow> | undefined>;
  snapshots(): Promise<readonly ApplicationLakehouseAuthorityManifest<TRow>[]>;
  close(): Promise<void>;
}

interface StoredIcebergSnapshotRecord<TRow extends object> {
  readonly icebergSnapshotId: number | bigint;
  readonly authority: ApplicationLakehouseAuthorityManifest<TRow>;
  readonly dataFiles: readonly ApplicationIcebergDataFileSpec[];
}

/**
 * Provider-neutral Apache Iceberg Lakehouse runtime backed by any Iceberg REST
 * catalog (AWS S3 Tables, generic Iceberg REST, or local directory catalog) and
 * any injected execution engine (DuckDB in-process or Polars 2 Python jobs).
 */
export async function createIcebergApplicationLakehouseRuntime<TRow extends object>(
  options: IcebergApplicationLakehouseRuntimeOptions<TRow>,
): Promise<IcebergApplicationLakehouseRuntime<TRow>> {
  if (!options.datasetId.trim() || !options.schemaRevision.trim()) {
    throw new Error('Iceberg lakehouse datasetId and schemaRevision must be non-empty.');
  }
  if (options.namespace.length === 0 || options.namespace.some((part) => !part.trim())) {
    throw new Error('Iceberg lakehouse namespace must contain at least one non-empty segment.');
  }
  if (!options.table.trim()) {
    throw new Error('Iceberg lakehouse table name must be non-empty.');
  }
  if (options.cursorKey.length < 32) {
    throw new Error('Iceberg lakehouse cursorKey must contain at least 32 characters.');
  }

  const schemaJson = deepFreezeJson(
    JSON.parse(JSON.stringify(declaredSchema(() => options.schema, `${options.datasetId}.row`).jsonSchema)),
  ) as Readonly<Record<string, unknown>>;
  const schemaFingerprint = stableDigest(schemaJson);
  const maximumObjectsPerSnapshot = boundedInteger(options.maximumObjectsPerSnapshot ?? 64, 1, 10_000, 'maximumObjectsPerSnapshot');
  const retainedSnapshots = boundedInteger(options.retainedSnapshots ?? 256, 1, 100_000, 'retainedSnapshots');
  const maximumConcurrentQueries = boundedInteger(options.maximumConcurrentQueries ?? 4, 1, 64, 'maximumConcurrentQueries');
  const maximumRows = boundedInteger(options.maximumRows ?? 1_000, 1, 100_000, 'maximumRows');
  const maximumScannedBytes = boundedInteger(options.maximumScannedBytes ?? 64 * 1024 * 1024, 1, Number.MAX_SAFE_INTEGER, 'maximumScannedBytes');
  const now = options.now ?? (() => new Date());
  const cursorCodec = createApplicationLakehouseCursorCodec(options.cursorKey, () => now().getTime());
  const semaphore = createSemaphore(maximumConcurrentQueries);
  let lazyRemoteStorage: ApplicationIcebergRemoteObjectStorage | undefined = options.remoteStorage;
  const getRemoteStorage = (): ApplicationIcebergRemoteObjectStorage => {
    if (!lazyRemoteStorage) lazyRemoteStorage = createIcebergS3ObjectStorage({ now });
    return lazyRemoteStorage;
  };
  const snapshotCache = new Map<string, StoredIcebergSnapshotRecord<TRow>>();

  const isRemoteUri = (location: string): boolean => /^(?:s3|s3a|gs|abfs|https?):\/\//u.test(location);

  const joinLocation = (base: string, ...segments: readonly string[]): string => {
    if (isRemoteUri(base)) {
      return [base.replace(/\/+$/u, ''), ...segments.map((segment) => segment.replace(/^\/+|\/+$/gu, ''))].join('/');
    }
    return join(resolve(base), ...segments);
  };

  const writeArtifactBytes = async (
    location: string,
    bytes: Uint8Array,
    contentType: string,
    storageCredentials?: IcebergVendedStorageCredentials,
  ): Promise<void> => {
    if (isRemoteUri(location)) {
      await getRemoteStorage().putObject(location, bytes, contentType, storageCredentials);
      return;
    }
    const resolvedPath = resolve(location);
    await mkdir(join(resolvedPath, '..'), { recursive: true, mode: 0o700 });
    const temp = `${resolvedPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temp, bytes, { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, resolvedPath);
  };

  const readArtifactBytes = async (
    location: string,
    storageCredentials?: IcebergVendedStorageCredentials,
  ): Promise<Uint8Array> => {
    if (isRemoteUri(location)) {
      return getRemoteStorage().getObject(location, storageCredentials);
    }
    return new Uint8Array(await readFile(resolve(location)));
  };

  const writeSnapshotArtifacts = async (input: {
    readonly tableLocation: string;
    readonly tableSchema: IcebergTableSchema;
    readonly icebergSnapshotId: number | bigint;
    readonly parentIcebergSnapshotId?: number | bigint;
    readonly sequenceNumber: number;
    readonly addedFiles: readonly ApplicationIcebergDataFileSpec[];
    readonly existingFiles: readonly ApplicationIcebergDataFileSpec[];
    readonly deletedFiles: readonly ApplicationIcebergDataFileSpec[];
    readonly authority: ApplicationLakehouseAuthorityManifest<TRow>;
    readonly storageCredentials?: IcebergVendedStorageCredentials;
  }): Promise<{ readonly manifestListPath: string; readonly authorityLocation: string }> => {
    const attemptNonce = randomUUID().replaceAll('-', '').slice(0, 12);
    const entries: IcebergManifestEntryRecord[] = [
      ...input.addedFiles.map((dataFile) => ({
        status: 1 as const,
        snapshotId: input.icebergSnapshotId,
        sequenceNumber: input.sequenceNumber,
        fileSequenceNumber: input.sequenceNumber,
        dataFile,
      })),
      ...input.existingFiles.map((dataFile) => ({
        status: 0 as const,
        snapshotId: input.parentIcebergSnapshotId ?? input.icebergSnapshotId,
        sequenceNumber: Math.max(1, input.sequenceNumber - 1),
        fileSequenceNumber: Math.max(1, input.sequenceNumber - 1),
        dataFile,
      })),
      ...input.deletedFiles.map((dataFile) => ({
        status: 2 as const,
        snapshotId: input.icebergSnapshotId,
        sequenceNumber: input.sequenceNumber,
        fileSequenceNumber: Math.max(1, input.sequenceNumber - 1),
        dataFile,
      })),
    ];

    const manifestPath = joinLocation(
      input.tableLocation,
      'metadata',
      `snap-${String(input.icebergSnapshotId)}-${attemptNonce}-m0.avro`,
    );
    const manifestBytes = encodeIcebergV2ManifestAvro({
      schema: input.tableSchema,
      entries,
    });
    await writeArtifactBytes(manifestPath, manifestBytes, 'application/avro', input.storageCredentials);

    const manifestListPath = joinLocation(
      input.tableLocation,
      'metadata',
      `snap-${String(input.icebergSnapshotId)}-${attemptNonce}.avro`,
    );
    const manifestListBytes = encodeIcebergV2ManifestListAvro({
      snapshotId: input.icebergSnapshotId,
      ...(input.parentIcebergSnapshotId !== undefined ? { parentSnapshotId: input.parentIcebergSnapshotId } : {}),
      sequenceNumber: input.sequenceNumber,
      manifests: [
        {
          manifestPath,
          manifestLength: manifestBytes.byteLength,
          partitionSpecId: 0,
          content: 0,
          sequenceNumber: input.sequenceNumber,
          minSequenceNumber: input.existingFiles.length > 0 ? 1 : input.sequenceNumber,
          addedSnapshotId: input.icebergSnapshotId,
          addedFilesCount: input.addedFiles.length,
          existingFilesCount: input.existingFiles.length,
          deletedFilesCount: input.deletedFiles.length,
          addedRowsCount: input.addedFiles.reduce((sum, file) => sum + file.recordCount, 0),
          existingRowsCount: input.existingFiles.reduce((sum, file) => sum + file.recordCount, 0),
          deletedRowsCount: input.deletedFiles.reduce((sum, file) => sum + file.recordCount, 0),
        },
      ],
    });
    await writeArtifactBytes(manifestListPath, manifestListBytes, 'application/avro', input.storageCredentials);

    const authorityLocation = joinLocation(
      input.tableLocation,
      'metadata',
      `archimancy-authority-${input.authority.snapshotId}-${attemptNonce}.json`,
    );
    const authorityBytes = Buffer.from(`${JSON.stringify(input.authority)}\n`, 'utf8');
    await writeArtifactBytes(authorityLocation, authorityBytes, 'application/json', input.storageCredentials);

    return { manifestListPath, authorityLocation };
  };

  let closed = false;
  let publicationTail: Promise<void> = Promise.resolve();
  const serializePublication = <T>(work: () => Promise<T>): Promise<T> => {
    const result = publicationTail.then(work, work);
    publicationTail = result.then(() => undefined, () => undefined);
    return result;
  };

  const ensureTable = async (): Promise<IcebergCatalogTableLoadResult> => {
    await options.catalog.ensureNamespace(options.namespace);
    const existing = await options.catalog.loadTable(options.namespace, options.table);
    if (existing) return existing;
    const icebergSchema = jsonSchemaToIcebergSchema(schemaJson, 0);
    return options.catalog.createTable({
      namespace: options.namespace,
      name: options.table,
      schema: icebergSchema,
      ...(options.tableLocation ? { location: options.tableLocation } : {}),
      properties: {
        'archimancy.dataset': options.datasetId,
        'archimancy.schemaRevision': options.schemaRevision,
        'archimancy.schemaFingerprint': schemaFingerprint,
        'format-version': '2',
      },
    });
  };

  const validateSchemaEvolution = (latest: StoredIcebergSnapshotRecord<TRow> | undefined): void => {
    if (!latest) return;
    if (latest.authority.schema.family !== options.datasetId) {
      throw new Error(`Iceberg lakehouse dataset ${options.datasetId} changed schema family.`);
    }
    if (latest.authority.schemaRevision === options.schemaRevision && latest.authority.schema.fingerprint !== schemaFingerprint) {
      throw new Error(`Iceberg lakehouse schema revision ${options.schemaRevision} changed without a new revision identity.`);
    }
    if (latest.authority.schemaRevision !== options.schemaRevision) {
      const evolution = classifyApplicationLakehouseSchemaEvolution(latest.authority.schema.jsonSchema, schemaJson);
      if (!evolution.compatible) {
        throw new Error(`Iceberg lakehouse schema ${latest.authority.schemaRevision} -> ${options.schemaRevision} requires an explicit rebuild or new dataset identity: ${evolution.reasons.join('; ')}.`);
      }
    }
  };

  const loadCurrentSnapshotRecord = async (): Promise<{
    readonly table: IcebergCatalogTableLoadResult;
    readonly latest: StoredIcebergSnapshotRecord<TRow> | undefined;
  }> => {
    const table = await ensureTable();
    const latest = await findCurrentArchimancySnapshotRecord<TRow>({
      metadata: table.metadata,
      datasetId: options.datasetId,
      readBytes: (location) => readArtifactBytes(location, table.storageCredentials),
      cache: snapshotCache,
    });
    validateSchemaEvolution(latest);
    return { table, latest };
  };

  const loadSnapshotRecordById = async (snapshotId: string): Promise<{
    readonly table: IcebergCatalogTableLoadResult;
    readonly selected: StoredIcebergSnapshotRecord<TRow> | undefined;
  }> => {
    const table = await ensureTable();
    const readBytes = (location: string) => readArtifactBytes(location, table.storageCredentials);
    const tagged = table.metadata.snapshots.find((snapshot) => snapshot.summary['archimancy.snapshotId'] === snapshotId);
    if (tagged) {
      const selected = await extractSingleStoredSnapshot<TRow>({
        snapshot: tagged,
        datasetId: options.datasetId,
        readBytes,
        cache: snapshotCache,
      });
      if (selected && selected.authority.snapshotId === snapshotId) {
        return { table, selected };
      }
    }
    // Backward-compatible fallback for legacy snapshots whose summary omitted `archimancy.snapshotId`.
    for (let index = table.metadata.snapshots.length - 1; index >= 0; index -= 1) {
      const snapshot = table.metadata.snapshots[index]!;
      if (snapshot.summary['archimancy.snapshotId'] && snapshot.summary['archimancy.snapshotId'] !== snapshotId) {
        continue;
      }
      const candidate = await extractSingleStoredSnapshot<TRow>({
        snapshot,
        datasetId: options.datasetId,
        readBytes,
        cache: snapshotCache,
      });
      if (candidate && candidate.authority.snapshotId === snapshotId) {
        return { table, selected: candidate };
      }
    }
    return { table, selected: undefined };
  };

  const loadSnapshotRecords = async (): Promise<{ readonly table: IcebergCatalogTableLoadResult; readonly records: readonly StoredIcebergSnapshotRecord<TRow>[] }> => {
    const table = await ensureTable();
    const records = await extractStoredSnapshots<TRow>({
      metadata: table.metadata,
      datasetId: options.datasetId,
      readBytes: (location) => readArtifactBytes(location, table.storageCredentials),
      cache: snapshotCache,
    });
    validateSchemaEvolution(records.at(-1));
    return { table, records };
  };

  // Validate schema compatibility against the current catalog snapshot eagerly on open (O(1) snapshot load).
  await loadCurrentSnapshotRecord();

  return {
    provider: 'iceberg',
    engine: options.engine.kind,
    namespace: Object.freeze([...options.namespace]),
    table: options.table,

    append(request) {
      return serializePublication(async () => {
        if (closed) throw new Error('Iceberg lakehouse runtime is closed.');
        if (!request.frontier.trim()) {
          throw new Error('Lakehouse publication frontier must be non-empty.');
        }
        const causalReceipt = request.causalReceipt
          ? normalizeCausalReceipt(request.causalReceipt, request.frontier)
          : undefined;
        const validatedRows = request.rows.map((row) => validateMessage(options.schema, row, `${options.datasetId}.row`));
        if (request.partitions && request.partitions.length !== validatedRows.length) {
          throw new Error('Lakehouse publication must provide exactly one partition record per row.');
        }
        const validatedPartitions = request.partitions?.map(validateLakehousePartition);

        const rowIdentities = validatedRows.map((row, index) =>
          stableDigest({ frontier: request.frontier, index, row }));
        // Group rows by exact partition so every Iceberg Parquet file belongs to
        // at most one partition tuple, enabling exact partition pruning and purges.
        const partitionGroups = groupRowsByPartition(validatedRows, rowIdentities, validatedPartitions);
        let uploadedBatch: {
          readonly tableLocation: string;
          readonly dataFiles: readonly ApplicationIcebergDataFileSpec[];
          readonly rowCounts: readonly number[];
        } | undefined;

        for (let attempt = 0; attempt < 8; attempt += 1) {
          const { table, latest } = await loadCurrentSnapshotRecord();
          if (latest?.authority.frontier.includes(request.frontier)) {
            return {
              ...latest.authority,
              rows: Object.freeze([]),
              rowIdentities: Object.freeze([]),
            };
          }
          if (request.expectedSnapshot !== undefined && request.expectedSnapshot !== latest?.authority.snapshotId) {
            throw new Error(`Lakehouse publication conflict: expected ${request.expectedSnapshot}, current ${latest?.authority.snapshotId ?? 'none'}.`);
          }

          const previousRowCount = latest?.authority.rowCount ?? 0;
          const previousObjects = latest?.authority.objects ?? [];
          const previousDataFiles = latest?.dataFiles ?? [];
          const effectiveTableLocation = options.tableLocation ?? table.tableLocation ?? table.metadata.location;
          if (!uploadedBatch || uploadedBatch.tableLocation !== effectiveTableLocation) {
            const writtenFiles: ApplicationIcebergDataFileSpec[] = [];
            const writtenRowCounts: number[] = [];
            for (const group of partitionGroups) {
              const dataFile = await options.engine.writeDataFile({
                datasetId: options.datasetId,
                tableLocation: effectiveTableLocation,
                schema: schemaJson,
                snapshotId: `pending_${request.frontier}`,
                frontier: request.frontier,
                rows: group.rows,
                rowIdentities: group.rowIdentities,
                ...(group.partition ? { partitions: group.rows.map(() => group.partition!) } : {}),
                ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
              });
              writtenFiles.push(dataFile);
              writtenRowCounts.push(group.rows.length);
            }
            uploadedBatch = {
              tableLocation: effectiveTableLocation,
              dataFiles: writtenFiles,
              rowCounts: writtenRowCounts,
            };
          }
          const newDataFiles = uploadedBatch.dataFiles;
          const newObjects: Array<{ readonly objectId: string; readonly digest: string; readonly rowOffset: number; readonly rowCount: number; readonly bytes: number }> = [];
          let runningOffset = previousRowCount;
          for (let index = 0; index < newDataFiles.length; index += 1) {
            const dataFile = newDataFiles[index]!;
            const rowCount = uploadedBatch.rowCounts[index] ?? dataFile.recordCount;
            newObjects.push(Object.freeze({
              objectId: `object_${dataFile.digest.slice(7)}`,
              digest: dataFile.digest,
              rowOffset: runningOffset,
              rowCount,
              bytes: dataFile.fileSizeInBytes,
            }));
            runningOffset += rowCount;
          }
          const objects = [...previousObjects, ...newObjects];
          const dataFiles = [...previousDataFiles, ...newDataFiles];
          const totalRowCount = previousRowCount + validatedRows.length;
          const publishedAt = now().toISOString();
          const mergedPartitions = deduplicateLakehousePartitions(latest?.authority.partitions, validatedPartitions);
          const authorityContent = {
            datasetId: options.datasetId,
            schemaRevision: options.schemaRevision,
            schema: {
              family: options.datasetId,
              revision: options.schemaRevision,
              fingerprint: schemaFingerprint,
              jsonSchema: schemaJson,
            },
            ...(latest?.authority.snapshotId ? { parentSnapshotId: latest.authority.snapshotId } : {}),
            frontier: [...(latest?.authority.frontier ?? []), request.frontier].sort(),
            ...(causalReceipt || latest?.authority.causalReceipts
              ? { causalReceipts: [...(latest?.authority.causalReceipts ?? []), causalReceipt ?? { sourceId: request.frontier }] }
              : {}),
            rowCount: totalRowCount,
            objects,
            ...(mergedPartitions ? { partitions: mergedPartitions } : {}),
            publishedAt,
            lifecycle: {
              disposition: 'incremental' as const,
              maximumObjectsPerSnapshot,
              retainedSnapshots,
            },
          };
          const digest = stableDigest(authorityContent);
          const snapshotId = `snapshot_${digest.slice(7)}`;
          const authority: ApplicationLakehouseAuthorityManifest<TRow> = verifyApplicationLakehouseAuthorityManifest(
            deepFreezeJson({
              schemaVersion: 'archimancy.lakehouseManifest/v1alpha1' as const,
              ...authorityContent,
              snapshotId,
              digest,
            }),
            options.datasetId,
          );

          const currentIcebergSnapshotId = table.metadata.refs.main?.['snapshot-id']
            ?? (isPositiveIcebergSnapshotId(table.metadata['current-snapshot-id']) ? table.metadata['current-snapshot-id'] : null);
          const nextSequence = table.metadata['last-sequence-number'] + 1;
          const nextIcebergSnapshotId = deriveNumericIcebergSnapshotId(digest, nextSequence);
          const nextSchemaId = table.metadata.schemas.some((candidate) => candidate['schema-id'] === table.metadata['current-schema-id'])
            && latest?.authority.schemaRevision === options.schemaRevision
            ? table.metadata['current-schema-id']
            : table.metadata['current-schema-id'] + (latest ? 1 : 0);

          const updates: IcebergCatalogCommitRequest['updates'][number][] = [];
          let activeIcebergSchema = table.metadata.schemas.find((candidate) => candidate['schema-id'] === nextSchemaId)
            ?? jsonSchemaToIcebergSchema(schemaJson, nextSchemaId);
          if (latest && latest.authority.schemaRevision !== options.schemaRevision) {
            const nextSchema = jsonSchemaToIcebergSchema(schemaJson, nextSchemaId);
            activeIcebergSchema = nextSchema;
            updates.push(
              { action: 'add-schema', schema: nextSchema, 'last-column-id': maxIcebergFieldId(nextSchema.fields) },
              { action: 'set-current-schema', 'schema-id': nextSchemaId },
            );
          }

          const artifacts = await writeSnapshotArtifacts({
            tableLocation: effectiveTableLocation,
            tableSchema: activeIcebergSchema,
            icebergSnapshotId: nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { parentIcebergSnapshotId: currentIcebergSnapshotId } : {}),
            sequenceNumber: nextSequence,
            addedFiles: newDataFiles,
            existingFiles: previousDataFiles,
            deletedFiles: [],
            authority,
            ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
          });

          const icebergSnapshot: IcebergSnapshotRecord = {
            'snapshot-id': nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { 'parent-snapshot-id': currentIcebergSnapshotId } : {}),
            'sequence-number': nextSequence,
            'timestamp-ms': Date.parse(publishedAt),
            'schema-id': nextSchemaId,
            'manifest-list': artifacts.manifestListPath,
            summary: {
              operation: 'append',
              'archimancy.dataset': options.datasetId,
              'archimancy.snapshotId': snapshotId,
              'archimancy.authorityLocation': artifacts.authorityLocation,
              'added-records': String(validatedRows.length),
              'total-records': String(totalRowCount),
              'added-data-files': String(newDataFiles.length),
              'total-data-files': String(dataFiles.length),
            },
          };
          updates.push(
            { action: 'add-snapshot', snapshot: icebergSnapshot },
            { action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': nextIcebergSnapshotId },
            { action: 'set-properties', updates: { 'archimancy.schemaRevision': options.schemaRevision, 'archimancy.schemaFingerprint': schemaFingerprint } },
          );

          try {
            await options.catalog.commitTable(options.namespace, options.table, {
              requirements: [
                { type: 'assert-table-uuid', uuid: table.metadata['table-uuid'] },
                { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': currentIcebergSnapshotId },
              ],
              updates,
            });
            setCachedSnapshot(snapshotCache, String(nextIcebergSnapshotId), {
              icebergSnapshotId: nextIcebergSnapshotId,
              authority,
              dataFiles: Object.freeze(dataFiles),
            });
            return Object.freeze({
              ...authority,
              rows: Object.freeze(validatedRows),
              rowIdentities: Object.freeze(rowIdentities),
            });
          } catch (cause) {
            if (cause instanceof ApplicationIcebergCatalogConflictError && attempt < 7) {
              await delayCatalogConflictRetry(attempt);
              continue;
            }
            throw cause;
          }
        }
        throw new Error(`Iceberg lakehouse dataset ${options.datasetId} could not commit after concurrent catalog retries.`);
      });
    },

    async query(request: ApplicationLakehouseQueryRequest<TRow>): Promise<ApplicationLakehouseQueryResult<TRow>> {
      if (closed) throw new Error('Iceberg lakehouse runtime is closed.');
      const qualification = request.dataset.qualification?.name;
      if (!qualification || qualification !== options.datasetId) {
        throw new Error(`Lakehouse query targets ${qualification ?? '<unqualified>'}, not ${options.datasetId}.`);
      }
      const pageSize = request.page?.size ?? 200;
      if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > maximumRows) {
        throw new ApplicationIcebergLimitError('rows', maximumRows, pageSize);
      }
      const loaded = request.snapshot && request.snapshot !== 'latest-published'
        ? await loadSnapshotRecordById(request.snapshot)
        : await loadCurrentSnapshotRecord().then(({ table, latest }) => ({ table, selected: latest }));
      const { table, selected } = loaded;
      if (!selected) {
        throw new Error(`Published lakehouse snapshot ${request.snapshot ?? 'latest-published'} does not exist.`);
      }
      const compiled = compileApplicationLakehouseQuery(request);
      const principalScope = request.principalScope ?? 'anonymous';
      const queryShape = stableDigest({ dataset: options.datasetId, snapshot: selected.authority.snapshotId, compiled, pageSize, principalScope });
      const cursorQueryId = applicationLakehouseQueryIdentity({ dataset: options.datasetId, snapshot: selected.authority.snapshotId, queryShape });
      const offset = request.page?.cursor
        ? await decodeIcebergCursor(cursorCodec, request.page.cursor, {
            dataset: options.datasetId,
            snapshot: selected.authority.snapshotId,
            schemaRevision: selected.authority.schemaRevision,
            queryShape,
            principalScope,
            queryId: cursorQueryId,
          }, now().getTime())
        : 0;
      if (offset > 0 && compiled.orderBy.length === 0) {
        throw new Error('Lakehouse pagination requires deterministic orderBy fields.');
      }
      const stableQueryId = applicationLakehouseQueryIdentity({ dataset: options.datasetId, snapshot: selected.authority.snapshotId, queryShape, offset });
      const terminalError = (
        state: 'failed' | 'cancelled' | 'timed-out' | 'expired',
        diagnostic: string,
        cause?: unknown,
      ): ApplicationLakehouseQueryTerminalError => applicationLakehouseQueryTerminalError({
        queryId: stableQueryId,
        dataset: options.datasetId,
        snapshot: selected.authority.snapshotId,
        schemaRevision: selected.authority.schemaRevision,
        provider: 'iceberg',
        state,
        diagnostic,
      }, cause);

      if (request.signal?.aborted) {
        throw terminalError('cancelled', 'Iceberg lakehouse query was cancelled before execution.', request.signal.reason);
      }
      const timeoutMs = timeoutMilliseconds(request.timeout);
      let release: () => void;
      try {
        release = await semaphore.acquire(request.signal);
      } catch (cause) {
        throw terminalError('cancelled', 'Iceberg lakehouse query was cancelled while waiting for concurrency capacity.', cause);
      }
      try {
        const engineResult = await options.engine.executeQuery<TRow>({
          datasetId: options.datasetId,
          snapshotId: selected.authority.snapshotId,
          schema: selected.authority.schema.jsonSchema,
          dataFiles: selected.dataFiles,
          compiled,
          offset,
          limit: pageSize,
          maximumScannedBytes,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
          ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
        });
        if (engineResult.scannedBytes > maximumScannedBytes) {
          throw new ApplicationIcebergLimitError('scannedBytes', maximumScannedBytes, engineResult.scannedBytes);
        }
        const validatedRows = engineResult.rows.map((row) =>
          validateMessage(options.schema, row, `${options.datasetId}.query-row`));
        if (engineResult.hasMore && compiled.orderBy.length === 0) {
          throw new Error('Lakehouse pagination requires deterministic orderBy fields.');
        }
        const nextOffset = offset + validatedRows.length;
        const cursor = engineResult.hasMore
          ? await cursorCodec.sign({
              snapshot: selected.authority.snapshotId,
              queryShape,
              principalScope,
              offset: nextOffset,
              expiresAt: now().getTime() + 900_000,
            }, { expiresAt: now().getTime() + 900_000 })
          : undefined;
        return {
          state: 'succeeded',
          queryId: stableQueryId,
          snapshot: selected.authority.snapshotId,
          schemaRevision: selected.authority.schemaRevision,
          rows: validatedRows,
          ...(cursor ? { cursor } : {}),
          scannedBytes: engineResult.scannedBytes,
          receipt: {
            schemaVersion: 'archimancy.lakehouseQueryReceipt/v1alpha1',
            queryId: stableQueryId,
            dataset: options.datasetId,
            state: 'succeeded',
            snapshot: selected.authority.snapshotId,
            schemaRevision: selected.authority.schemaRevision,
            provider: 'iceberg',
          },
          evidence: {
            provider: 'iceberg',
            engine: engineResult.engine,
            ...(options.target ? { target: options.target } : {}),
            durationMs: engineResult.durationMs,
            cost: { kind: 'scanned-bytes', scannedBytes: engineResult.scannedBytes },
          },
        };
      } catch (cause) {
        if (cause instanceof ApplicationLakehouseQueryTerminalError || cause instanceof ApplicationIcebergLimitError) throw cause;
        if (request.signal?.aborted) {
          throw terminalError('cancelled', 'Iceberg lakehouse query was cancelled.', cause);
        }
        if (cause instanceof DOMException && cause.name === 'TimeoutError') {
          throw terminalError('timed-out', 'Iceberg lakehouse query timed out.', cause);
        }
        throw terminalError('failed', cause instanceof Error ? cause.message : 'Iceberg lakehouse query failed.', cause);
      } finally {
        release();
      }
    },

    purgePartitions(request) {
      return serializePublication(async () => {
        if (closed) throw new Error('Iceberg lakehouse runtime is closed.');
        if (!request.frontier.trim()) {
          throw new Error('Lakehouse partition purge frontier must be non-empty.');
        }
        const match = validateLakehousePartition(request.match);
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const { table, latest } = await loadCurrentSnapshotRecord();
          if (latest?.authority.frontier.includes(request.frontier)) {
            return {
              manifest: latest.authority,
              removedFiles: 0,
              removedRows: 0,
              physicallyDeletedFiles: 0,
            };
          }
          if (!latest) {
            throw new Error(`Iceberg lakehouse dataset ${options.datasetId} has no published snapshot to purge.`);
          }
          if (request.expectedSnapshot !== undefined && request.expectedSnapshot !== latest.authority.snapshotId) {
            throw new Error(`Lakehouse purge conflict: expected ${request.expectedSnapshot}, current ${latest.authority.snapshotId}.`);
          }
          const keptFiles: ApplicationIcebergDataFileSpec[] = [];
          const removedFiles: ApplicationIcebergDataFileSpec[] = [];
          for (const file of latest.dataFiles) {
            if (file.partition && partitionMatches(file.partition, match)) removedFiles.push(file);
            else keptFiles.push(file);
          }
          let offset = 0;
          const nextObjects = keptFiles.map((file) => {
            const entry = Object.freeze({
              objectId: `object_${file.digest.slice(7)}`,
              digest: file.digest,
              rowOffset: offset,
              rowCount: file.recordCount,
              bytes: file.fileSizeInBytes,
            });
            offset += file.recordCount;
            return entry;
          });
          const removedRows = removedFiles.reduce((sum, file) => sum + file.recordCount, 0);
          const publishedAt = now().toISOString();
          const authorityContent = {
            datasetId: options.datasetId,
            schemaRevision: options.schemaRevision,
            schema: {
              family: options.datasetId,
              revision: options.schemaRevision,
              fingerprint: schemaFingerprint,
              jsonSchema: schemaJson,
            },
            parentSnapshotId: latest.authority.snapshotId,
            frontier: [...latest.authority.frontier, request.frontier].sort(),
            ...(latest.authority.causalReceipts ? { causalReceipts: latest.authority.causalReceipts } : {}),
            rowCount: offset,
            objects: nextObjects,
            publishedAt,
            lifecycle: {
              disposition: 'incremental' as const,
              maximumObjectsPerSnapshot,
              retainedSnapshots,
            },
          };
          const digest = stableDigest(authorityContent);
          const snapshotId = `snapshot_${digest.slice(7)}`;
          const authority: ApplicationLakehouseAuthorityManifest<TRow> = verifyApplicationLakehouseAuthorityManifest(
            deepFreezeJson({
              schemaVersion: 'archimancy.lakehouseManifest/v1alpha1' as const,
              ...authorityContent,
              snapshotId,
              digest,
            }),
            options.datasetId,
          );
          const currentIcebergSnapshotId = table.metadata.refs.main?.['snapshot-id']
            ?? (isPositiveIcebergSnapshotId(table.metadata['current-snapshot-id']) ? table.metadata['current-snapshot-id'] : null);
          const nextSequence = table.metadata['last-sequence-number'] + 1;
          const nextIcebergSnapshotId = deriveNumericIcebergSnapshotId(digest, nextSequence);
          const effectiveTableLocation = options.tableLocation ?? table.tableLocation ?? table.metadata.location;
          const activeIcebergSchema = table.metadata.schemas.find((candidate) => candidate['schema-id'] === table.metadata['current-schema-id'])
            ?? jsonSchemaToIcebergSchema(schemaJson, table.metadata['current-schema-id']);
          const artifacts = await writeSnapshotArtifacts({
            tableLocation: effectiveTableLocation,
            tableSchema: activeIcebergSchema,
            icebergSnapshotId: nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { parentIcebergSnapshotId: currentIcebergSnapshotId } : {}),
            sequenceNumber: nextSequence,
            addedFiles: [],
            existingFiles: keptFiles,
            deletedFiles: removedFiles,
            authority,
            ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
          });
          const icebergSnapshot: IcebergSnapshotRecord = {
            'snapshot-id': nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { 'parent-snapshot-id': currentIcebergSnapshotId } : {}),
            'sequence-number': nextSequence,
            'timestamp-ms': Date.parse(publishedAt),
            'schema-id': table.metadata['current-schema-id'],
            'manifest-list': artifacts.manifestListPath,
            summary: {
              operation: 'delete',
              'archimancy.dataset': options.datasetId,
              'archimancy.snapshotId': snapshotId,
              'archimancy.authorityLocation': artifacts.authorityLocation,
              'deleted-data-files': String(removedFiles.length),
              'deleted-records': String(removedRows),
              'total-records': String(offset),
              'total-data-files': String(keptFiles.length),
            },
          };
          try {
            await options.catalog.commitTable(options.namespace, options.table, {
              requirements: [
                { type: 'assert-table-uuid', uuid: table.metadata['table-uuid'] },
                { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': currentIcebergSnapshotId },
              ],
              updates: [
                { action: 'add-snapshot', snapshot: icebergSnapshot },
                { action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': nextIcebergSnapshotId },
              ],
            });
            setCachedSnapshot(snapshotCache, String(nextIcebergSnapshotId), {
              icebergSnapshotId: nextIcebergSnapshotId,
              authority,
              dataFiles: Object.freeze(keptFiles),
            });
            let physicallyDeletedFiles = 0;
            if (request.forceDeleteUnretainedData === true && removedFiles.length > 0) {
              const stillKept = new Set(keptFiles.map((file) => file.filePath));
              for (const file of removedFiles) {
                if (stillKept.has(file.filePath)) continue;
                if (options.engine.deleteDataFile) {
                  await options.engine.deleteDataFile(
                    file.filePath,
                    table.storageCredentials ? { storageCredentials: table.storageCredentials } : undefined,
                  );
                  physicallyDeletedFiles += 1;
                } else if (isRemoteUri(file.filePath)) {
                  await getRemoteStorage().deleteObject?.(file.filePath, table.storageCredentials);
                  physicallyDeletedFiles += 1;
                } else {
                  await unlink(file.filePath).catch((cause) => {
                    if (!(cause instanceof Error && Reflect.get(cause, 'code') === 'ENOENT')) throw cause;
                  });
                  physicallyDeletedFiles += 1;
                }
              }
            }
            return {
              manifest: authority,
              removedFiles: removedFiles.length,
              removedRows,
              physicallyDeletedFiles,
            };
          } catch (cause) {
            if (cause instanceof ApplicationIcebergCatalogConflictError && attempt < 7) {
              await delayCatalogConflictRetry(attempt);
              continue;
            }
            throw cause;
          }
        }
        throw new Error(`Iceberg lakehouse dataset ${options.datasetId} could not commit partition purge after retries.`);
      });
    },

    deleteRows(request) {
      return serializePublication(async () => {
        if (closed) throw new Error('Iceberg lakehouse runtime is closed.');
        if (!request.frontier.trim()) {
          throw new Error('Lakehouse row delete frontier must be non-empty.');
        }
        const compiled = compileApplicationLakehouseQuery({ where: request.where });
        if (!compiled.where) {
          throw new Error('Lakehouse row delete requires a where(...) predicate.');
        }
        const partitionMatch = request.partitionMatch
          ? validateLakehousePartition(request.partitionMatch)
          : undefined;
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const { table, latest } = await loadCurrentSnapshotRecord();
          if (latest?.authority.frontier.includes(request.frontier)) {
            return {
              manifest: latest.authority,
              inspectedFiles: 0,
              rewrittenFiles: 0,
              removedFiles: 0,
              removedRows: 0,
              retainedRows: 0,
              physicallyDeletedFiles: 0,
            };
          }
          if (!latest) {
            throw new Error(`Iceberg lakehouse dataset ${options.datasetId} has no published snapshot for row delete.`);
          }
          if (request.expectedSnapshot !== undefined && request.expectedSnapshot !== latest.authority.snapshotId) {
            throw new Error(`Lakehouse row delete conflict: expected ${request.expectedSnapshot}, current ${latest.authority.snapshotId}.`);
          }
          const effectiveTableLocation = options.tableLocation ?? table.tableLocation ?? table.metadata.location;
          const keptFiles: ApplicationIcebergDataFileSpec[] = [];
          const unchangedFiles: ApplicationIcebergDataFileSpec[] = [];
          const addedRewrittenFiles: ApplicationIcebergDataFileSpec[] = [];
          const removedFiles: ApplicationIcebergDataFileSpec[] = [];
          let inspectedFiles = 0;
          let rewrittenFiles = 0;
          let removedRows = 0;
          let retainedRows = 0;
          for (const file of latest.dataFiles) {
            if (partitionMatch && (!file.partition || !partitionMatches(file.partition, partitionMatch))) {
              keptFiles.push(file);
              unchangedFiles.push(file);
              retainedRows += file.recordCount;
              continue;
            }
            inspectedFiles += 1;
            const scan = await options.engine.executeQuery<TRow>({
              datasetId: options.datasetId,
              snapshotId: latest.authority.snapshotId,
              schema: latest.authority.schema.jsonSchema,
              dataFiles: [file],
              compiled: { orderBy: [] },
              offset: 0,
              limit: Math.max(1, file.recordCount),
              maximumScannedBytes: Math.max(maximumScannedBytes, file.fileSizeInBytes),
              ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
            });
            const survivingRows: TRow[] = [];
            let deletedInFile = 0;
            for (const row of scan.rows) {
              const validated = validateMessage(options.schema, row, `${options.datasetId}.delete-row`);
              if (evaluateApplicationLakehouseFilter(validated, compiled.where)) {
                deletedInFile += 1;
              } else {
                survivingRows.push(validated);
              }
            }
            if (deletedInFile === 0) {
              keptFiles.push(file);
              unchangedFiles.push(file);
              retainedRows += file.recordCount;
              continue;
            }
            removedFiles.push(file);
            removedRows += deletedInFile;
            if (survivingRows.length > 0) {
              const rowIdentities = survivingRows.map((row, index) =>
                stableDigest({ frontier: request.frontier, sourceFile: file.digest, index, row }));
              const filePartition = file.partition;
              const rewritten = await options.engine.writeDataFile({
                datasetId: options.datasetId,
                tableLocation: effectiveTableLocation,
                schema: schemaJson,
                snapshotId: `pending:${request.frontier}:${rewrittenFiles}`,
                frontier: request.frontier,
                rows: survivingRows,
                rowIdentities,
                ...(filePartition ? { partitions: survivingRows.map(() => filePartition) } : {}),
                ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
              });
              keptFiles.push(rewritten);
              addedRewrittenFiles.push(rewritten);
              rewrittenFiles += 1;
              retainedRows += survivingRows.length;
            }
          }
          let offset = 0;
          const nextObjects = keptFiles.map((file) => {
            const entry = Object.freeze({
              objectId: `object_${file.digest.slice(7)}`,
              digest: file.digest,
              rowOffset: offset,
              rowCount: file.recordCount,
              bytes: file.fileSizeInBytes,
            });
            offset += file.recordCount;
            return entry;
          });
          const publishedAt = now().toISOString();
          const authorityContent = {
            datasetId: options.datasetId,
            schemaRevision: options.schemaRevision,
            schema: {
              family: options.datasetId,
              revision: options.schemaRevision,
              fingerprint: schemaFingerprint,
              jsonSchema: schemaJson,
            },
            parentSnapshotId: latest.authority.snapshotId,
            frontier: [...latest.authority.frontier, request.frontier].sort(),
            ...(latest.authority.causalReceipts ? { causalReceipts: latest.authority.causalReceipts } : {}),
            rowCount: offset,
            objects: nextObjects,
            publishedAt,
            lifecycle: {
              disposition: rewrittenFiles > 0 ? 'compacted' as const : 'incremental' as const,
              maximumObjectsPerSnapshot,
              retainedSnapshots,
            },
          };
          const digest = stableDigest(authorityContent);
          const snapshotId = `snapshot_${digest.slice(7)}`;
          const authority: ApplicationLakehouseAuthorityManifest<TRow> = verifyApplicationLakehouseAuthorityManifest(
            deepFreezeJson({
              schemaVersion: 'archimancy.lakehouseManifest/v1alpha1' as const,
              ...authorityContent,
              snapshotId,
              digest,
            }),
            options.datasetId,
          );
          const currentIcebergSnapshotId = table.metadata.refs.main?.['snapshot-id']
            ?? (isPositiveIcebergSnapshotId(table.metadata['current-snapshot-id']) ? table.metadata['current-snapshot-id'] : null);
          const nextSequence = table.metadata['last-sequence-number'] + 1;
          const nextIcebergSnapshotId = deriveNumericIcebergSnapshotId(digest, nextSequence);
          const activeIcebergSchema = table.metadata.schemas.find((candidate) => candidate['schema-id'] === table.metadata['current-schema-id'])
            ?? jsonSchemaToIcebergSchema(schemaJson, table.metadata['current-schema-id']);
          const artifacts = await writeSnapshotArtifacts({
            tableLocation: effectiveTableLocation,
            tableSchema: activeIcebergSchema,
            icebergSnapshotId: nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { parentIcebergSnapshotId: currentIcebergSnapshotId } : {}),
            sequenceNumber: nextSequence,
            addedFiles: addedRewrittenFiles,
            existingFiles: unchangedFiles,
            deletedFiles: removedFiles,
            authority,
            ...(table.storageCredentials ? { storageCredentials: table.storageCredentials } : {}),
          });
          const icebergSnapshot: IcebergSnapshotRecord = {
            'snapshot-id': nextIcebergSnapshotId,
            ...(currentIcebergSnapshotId !== null ? { 'parent-snapshot-id': currentIcebergSnapshotId } : {}),
            'sequence-number': nextSequence,
            'timestamp-ms': Date.parse(publishedAt),
            'schema-id': table.metadata['current-schema-id'],
            'manifest-list': artifacts.manifestListPath,
            summary: {
              operation: rewrittenFiles > 0 ? 'overwrite' : 'delete',
              'archimancy.dataset': options.datasetId,
              'archimancy.snapshotId': snapshotId,
              'archimancy.authorityLocation': artifacts.authorityLocation,
              'added-data-files': String(rewrittenFiles),
              'deleted-data-files': String(removedFiles.length),
              'deleted-records': String(removedRows),
              'total-records': String(offset),
              'total-data-files': String(keptFiles.length),
            },
          };
          try {
            await options.catalog.commitTable(options.namespace, options.table, {
              requirements: [
                { type: 'assert-table-uuid', uuid: table.metadata['table-uuid'] },
                { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': currentIcebergSnapshotId },
              ],
              updates: [
                { action: 'add-snapshot', snapshot: icebergSnapshot },
                { action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': nextIcebergSnapshotId },
              ],
            });
            setCachedSnapshot(snapshotCache, String(nextIcebergSnapshotId), {
              icebergSnapshotId: nextIcebergSnapshotId,
              authority,
              dataFiles: Object.freeze(keptFiles),
            });
            let physicallyDeletedFiles = 0;
            if (request.forceDeleteUnretainedData === true && removedFiles.length > 0) {
              const stillKept = new Set(keptFiles.map((file) => file.filePath));
              for (const file of removedFiles) {
                if (stillKept.has(file.filePath)) continue;
                if (options.engine.deleteDataFile) {
                  await options.engine.deleteDataFile(
                    file.filePath,
                    table.storageCredentials ? { storageCredentials: table.storageCredentials } : undefined,
                  );
                  physicallyDeletedFiles += 1;
                } else if (isRemoteUri(file.filePath)) {
                  await getRemoteStorage().deleteObject?.(file.filePath, table.storageCredentials);
                  physicallyDeletedFiles += 1;
                } else {
                  await unlink(file.filePath).catch((cause) => {
                    if (!(cause instanceof Error && Reflect.get(cause, 'code') === 'ENOENT')) throw cause;
                  });
                  physicallyDeletedFiles += 1;
                }
              }
            }
            return {
              manifest: authority,
              inspectedFiles,
              rewrittenFiles,
              removedFiles: removedFiles.length,
              removedRows,
              retainedRows,
              physicallyDeletedFiles,
            };
          } catch (cause) {
            if (cause instanceof ApplicationIcebergCatalogConflictError && attempt < 7) {
              await delayCatalogConflictRetry(attempt);
              continue;
            }
            throw cause;
          }
        }
        throw new Error(`Iceberg lakehouse dataset ${options.datasetId} could not commit row delete after retries.`);
      });
    },

    async current() {
      const { latest } = await loadCurrentSnapshotRecord();
      return latest?.authority;
    },

    async snapshots() {
      const { records } = await loadSnapshotRecords();
      return records.map(({ authority }) => authority);
    },

    async close() {
      if (closed) return;
      closed = true;
      await semaphore.drain();
      await options.engine.close?.();
    },
  };
}

function groupRowsByPartition<TRow extends object>(
  rows: readonly TRow[],
  rowIdentities: readonly string[],
  partitions: readonly Readonly<Record<string, string>>[] | undefined,
): readonly { readonly rows: readonly TRow[]; readonly rowIdentities: readonly string[]; readonly partition?: Readonly<Record<string, string>> }[] {
  if (rows.length === 0) return [];
  if (!partitions) return [{ rows, rowIdentities }];
  const groups = new Map<string, { rows: TRow[]; rowIdentities: string[]; partition: Readonly<Record<string, string>> }>();
  for (let index = 0; index < rows.length; index += 1) {
    const partition = partitions[index]!;
    const key = stableJson(partition);
    let group = groups.get(key);
    if (!group) {
      group = { rows: [], rowIdentities: [], partition };
      groups.set(key, group);
    }
    group.rows.push(rows[index]!);
    group.rowIdentities.push(rowIdentities[index]!);
  }
  return [...groups.values()];
}

function partitionMatches(
  partition: Readonly<Record<string, string>>,
  match: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(match).every(([key, value]) => partition[key] === value);
}

function applyIcebergCommit(
  namespace: readonly string[],
  table: string,
  current: IcebergTableMetadata,
  request: IcebergCatalogCommitRequest,
  nowMs: number,
): IcebergTableMetadata {
  for (const requirement of request.requirements) {
    if (requirement.type === 'assert-table-uuid' && current['table-uuid'] !== requirement.uuid) {
      throw new ApplicationIcebergCatalogConflictError(namespace, table, 'table UUID mismatch');
    }
    if (requirement.type === 'assert-ref-snapshot-id') {
      const actual = current.refs[requirement.ref]?.['snapshot-id'] ?? null;
      if (!icebergSnapshotIdsEqual(actual, requirement['snapshot-id'])) {
        throw new ApplicationIcebergCatalogConflictError(
          namespace,
          table,
          `ref ${requirement.ref} expected snapshot ${String(requirement['snapshot-id'])}, observed ${String(actual)}`,
        );
      }
    }
  }

  let schemas = [...current.schemas];
  let currentSchemaId = current['current-schema-id'];
  let lastColumnId = current['last-column-id'];
  let snapshots = [...current.snapshots];
  let currentSnapshotId = current['current-snapshot-id'];
  let lastSequenceNumber = current['last-sequence-number'];
  const snapshotLog = [...current['snapshot-log']];
  const refs: Record<string, { readonly 'snapshot-id': number | bigint; readonly type: 'branch' | 'tag' }> = { ...current.refs };
  const properties: Record<string, string> = { ...current.properties };

  for (const update of request.updates) {
    if (update.action === 'add-schema') {
      schemas = [...schemas.filter((item) => item['schema-id'] !== update.schema['schema-id']), update.schema];
      lastColumnId = Math.max(lastColumnId, update['last-column-id']);
    } else if (update.action === 'set-current-schema') {
      currentSchemaId = update['schema-id'];
    } else if (update.action === 'add-snapshot') {
      snapshots = [...snapshots, update.snapshot];
      lastSequenceNumber = Math.max(lastSequenceNumber, update.snapshot['sequence-number']);
    } else if (update.action === 'set-snapshot-ref') {
      refs[update['ref-name']] = { 'snapshot-id': update['snapshot-id'], type: update.type };
      if (update['ref-name'] === 'main') {
        currentSnapshotId = update['snapshot-id'];
        snapshotLog.push({ 'timestamp-ms': nowMs, 'snapshot-id': update['snapshot-id'] });
      }
    } else if (update.action === 'set-properties') {
      Object.assign(properties, update.updates);
    }
  }

  return {
    ...current,
    'last-sequence-number': lastSequenceNumber,
    'last-updated-ms': nowMs,
    'last-column-id': lastColumnId,
    'current-schema-id': currentSchemaId,
    schemas,
    'current-snapshot-id': currentSnapshotId,
    snapshots,
    'snapshot-log': snapshotLog,
    refs,
    properties,
  };
}

const MAX_CACHED_SNAPSHOTS = 4;

function getCachedSnapshot<TRow extends object>(
  cache: Map<string, StoredIcebergSnapshotRecord<TRow>>,
  cacheKey: string,
): StoredIcebergSnapshotRecord<TRow> | undefined {
  const existing = cache.get(cacheKey);
  if (!existing) return undefined;
  cache.delete(cacheKey);
  cache.set(cacheKey, existing);
  return existing;
}

function setCachedSnapshot<TRow extends object>(
  cache: Map<string, StoredIcebergSnapshotRecord<TRow>>,
  cacheKey: string,
  record: StoredIcebergSnapshotRecord<TRow>,
  maxEntries: number = MAX_CACHED_SNAPSHOTS,
): void {
  if (cache.has(cacheKey)) {
    cache.delete(cacheKey);
  }
  cache.set(cacheKey, record);
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

function deduplicateLakehousePartitions(
  existing: readonly Readonly<Record<string, string>>[] | undefined,
  added: readonly Readonly<Record<string, string>>[] | undefined,
): readonly Readonly<Record<string, string>>[] | undefined {
  if (!existing?.length && !added?.length) return undefined;
  const seen = new Map<string, Readonly<Record<string, string>>>();
  for (const partition of existing ?? []) {
    const key = stableJson(partition);
    if (!seen.has(key)) seen.set(key, partition);
  }
  for (const partition of added ?? []) {
    const key = stableJson(partition);
    if (!seen.has(key)) seen.set(key, partition);
  }
  return [...seen.keys()]
    .sort((left, right) => left.localeCompare(right))
    .map((key) => seen.get(key)!);
}

function hasArchimancyAuthoritySummary(snapshot: IcebergSnapshotRecord): boolean {
  return Boolean(
    snapshot.summary['archimancy.authorityLocation']
    || (snapshot.summary['archimancy.authority'] && snapshot.summary['archimancy.dataFiles']),
  );
}

async function extractSingleStoredSnapshot<TRow extends object>(options: {
  readonly snapshot: IcebergSnapshotRecord;
  readonly datasetId: string;
  readonly readBytes: (location: string) => Promise<Uint8Array>;
  readonly cache: Map<string, StoredIcebergSnapshotRecord<TRow>>;
}): Promise<StoredIcebergSnapshotRecord<TRow> | undefined> {
  const { snapshot } = options;
  const cacheKey = String(snapshot['snapshot-id']);
  const cached = getCachedSnapshot(options.cache, cacheKey);
  if (cached) return cached;

  const authorityLocation = snapshot.summary['archimancy.authorityLocation'];
  if (authorityLocation) {
    const manifestListBytes = await options.readBytes(snapshot['manifest-list']);
    const manifestFiles = decodeIcebergV2ManifestListAvro(manifestListBytes);
    const dataFiles: ApplicationIcebergDataFileSpec[] = [];
    for (const manifest of manifestFiles) {
      if (manifest.content !== 0) continue;
      const manifestBytes = await options.readBytes(manifest.manifestPath);
      const manifestEntries = decodeIcebergV2ManifestAvro(manifestBytes);
      for (const entry of manifestEntries) {
        if (entry.status !== 2) dataFiles.push(entry.dataFile);
      }
    }
    const authorityBytes = await options.readBytes(authorityLocation);
    const authority = verifyApplicationLakehouseAuthorityManifest<TRow>(
      JSON.parse(Buffer.from(authorityBytes).toString('utf8')) as ApplicationLakehouseAuthorityManifest<TRow>,
      options.datasetId,
    );
    const record: StoredIcebergSnapshotRecord<TRow> = {
      icebergSnapshotId: snapshot['snapshot-id'],
      authority,
      dataFiles: Object.freeze(dataFiles),
    };
    setCachedSnapshot(options.cache, cacheKey, record);
    return record;
  }

  // Backward-compatible read fallback for legacy local snapshots carrying inline summary JSON.
  const rawAuthority = snapshot.summary['archimancy.authority'];
  const rawFiles = snapshot.summary['archimancy.dataFiles'];
  if (!rawAuthority || !rawFiles) return undefined;
  const authority = verifyApplicationLakehouseAuthorityManifest<TRow>(
    JSON.parse(rawAuthority) as ApplicationLakehouseAuthorityManifest<TRow>,
    options.datasetId,
  );
  const dataFiles = JSON.parse(rawFiles) as readonly ApplicationIcebergDataFileSpec[];
  const record: StoredIcebergSnapshotRecord<TRow> = {
    icebergSnapshotId: snapshot['snapshot-id'],
    authority,
    dataFiles,
  };
  setCachedSnapshot(options.cache, cacheKey, record);
  return record;
}

async function findCurrentArchimancySnapshotRecord<TRow extends object>(options: {
  readonly metadata: IcebergTableMetadata;
  readonly datasetId: string;
  readonly readBytes: (location: string) => Promise<Uint8Array>;
  readonly cache: Map<string, StoredIcebergSnapshotRecord<TRow>>;
}): Promise<StoredIcebergSnapshotRecord<TRow> | undefined> {
  const { snapshots } = options.metadata;
  if (snapshots.length === 0) return undefined;
  const currentId = options.metadata.refs.main?.['snapshot-id']
    ?? (isPositiveIcebergSnapshotId(options.metadata['current-snapshot-id']) ? options.metadata['current-snapshot-id'] : null);
  if (currentId !== null) {
    const byId = new Map<string, IcebergSnapshotRecord>();
    for (const snapshot of snapshots) {
      byId.set(String(snapshot['snapshot-id']), snapshot);
    }
    let cursor: IcebergSnapshotRecord | undefined = byId.get(String(currentId));
    const visited = new Set<string>();
    while (cursor) {
      const idKey = String(cursor['snapshot-id']);
      if (visited.has(idKey)) break;
      visited.add(idKey);
      if (hasArchimancyAuthoritySummary(cursor)) {
        return extractSingleStoredSnapshot<TRow>({
          snapshot: cursor,
          datasetId: options.datasetId,
          readBytes: options.readBytes,
          cache: options.cache,
        });
      }
      const parentId = cursor['parent-snapshot-id'];
      cursor = parentId !== undefined ? byId.get(String(parentId)) : undefined;
    }
  }
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    const candidate = snapshots[index]!;
    if (!hasArchimancyAuthoritySummary(candidate)) continue;
    return extractSingleStoredSnapshot<TRow>({
      snapshot: candidate,
      datasetId: options.datasetId,
      readBytes: options.readBytes,
      cache: options.cache,
    });
  }
  return undefined;
}

async function extractStoredSnapshots<TRow extends object>(options: {
  readonly metadata: IcebergTableMetadata;
  readonly datasetId: string;
  readonly readBytes: (location: string) => Promise<Uint8Array>;
  readonly cache: Map<string, StoredIcebergSnapshotRecord<TRow>>;
}): Promise<readonly StoredIcebergSnapshotRecord<TRow>[]> {
  const records: StoredIcebergSnapshotRecord<TRow>[] = [];
  for (const snapshot of options.metadata.snapshots) {
    const record = await extractSingleStoredSnapshot<TRow>({
      snapshot,
      datasetId: options.datasetId,
      readBytes: options.readBytes,
      cache: options.cache,
    });
    if (record) records.push(record);
  }
  return records;
}

function formatIcebergRestErrorDetail(body: unknown): string {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') {
    const trimmed = body.trim().replace(/\s+/gu, ' ');
    return trimmed ? `: ${trimmed.slice(0, 512)}` : '';
  }
  if (typeof body === 'object') {
    const nestedError = Reflect.get(body, 'error');
    if (nestedError && typeof nestedError === 'object') {
      const type = Reflect.get(nestedError, 'type');
      const message = Reflect.get(nestedError, 'message');
      const parts = [
        typeof type === 'string' && type.trim() ? type.trim() : undefined,
        typeof message === 'string' && message.trim() ? message.trim().replace(/\s+/gu, ' ') : undefined,
      ].filter((entry): entry is string => entry !== undefined);
      if (parts.length > 0) return `: ${parts.join(' - ').slice(0, 512)}`;
    }
    try {
      const serialized = JSON.stringify(body);
      if (serialized && serialized !== '{}') return `: ${serialized.slice(0, 512)}`;
    } catch {
      // ignore non-serializable payloads
    }
  }
  return '';
}

function validateIcebergTableLoadResult(
  body: unknown,
  namespace: readonly string[],
  table: string,
  fallbackRegion?: string,
): IcebergCatalogTableLoadResult {
  if (!body || typeof body !== 'object') {
    throw new Error(`Iceberg REST catalog returned invalid payload for ${namespace.join('.')}.${table}.`);
  }
  const metadata = Reflect.get(body, 'metadata');
  const metadataLocation = Reflect.get(body, 'metadata-location');
  if (!metadata || typeof metadata !== 'object' || typeof metadataLocation !== 'string') {
    throw new Error(`Iceberg REST catalog response for ${namespace.join('.')}.${table} is missing metadata.`);
  }
  const rawResult = body as IcebergCatalogTableLoadResult;
  const rawMetadata = rawResult.metadata;
  const normalizedMetadata: IcebergTableMetadata = {
    ...rawMetadata,
    'last-sequence-number': typeof rawMetadata['last-sequence-number'] === 'number' ? rawMetadata['last-sequence-number'] : 0,
    'current-snapshot-id': typeof rawMetadata['current-snapshot-id'] === 'number' || typeof rawMetadata['current-snapshot-id'] === 'bigint'
      ? rawMetadata['current-snapshot-id']
      : -1,
    schemas: Array.isArray(rawMetadata.schemas) ? rawMetadata.schemas : [],
    'partition-specs': Array.isArray(rawMetadata['partition-specs']) ? rawMetadata['partition-specs'] : [],
    snapshots: Array.isArray(rawMetadata.snapshots) ? rawMetadata.snapshots : [],
    'snapshot-log': Array.isArray(rawMetadata['snapshot-log']) ? rawMetadata['snapshot-log'] : [],
    refs: rawMetadata.refs && typeof rawMetadata.refs === 'object' ? rawMetadata.refs : {},
    properties: rawMetadata.properties && typeof rawMetadata.properties === 'object' ? rawMetadata.properties : {},
  };
  const tableLocation = typeof normalizedMetadata.location === 'string' && normalizedMetadata.location.trim()
    ? normalizedMetadata.location
    : undefined;
  const normalizedResult: IcebergCatalogTableLoadResult = {
    ...rawResult,
    metadata: normalizedMetadata,
  };
  const storageCredentials = extractIcebergVendedStorageCredentials(normalizedResult, fallbackRegion);
  return {
    ...normalizedResult,
    ...(tableLocation ? { tableLocation } : {}),
    ...(storageCredentials ? { storageCredentials } : {}),
  };
}

function deriveNumericIcebergSnapshotId(digest: string, sequence: number): number {
  const high = Number.parseInt(digest.slice(7, 17), 16);
  return Math.max(1, (high * 64 + sequence) % Number.MAX_SAFE_INTEGER);
}

function maxIcebergFieldId(fields: readonly IcebergSchemaField[]): number {
  let max = 0;
  const walkType = (type: IcebergType): void => {
    if (typeof type === 'string') return;
    if (type.type === 'struct') {
      for (const child of type.fields) {
        max = Math.max(max, child.id);
        walkType(child.type);
      }
    } else if (type.type === 'list') {
      max = Math.max(max, type['element-id']);
      walkType(type.element);
    }
  };
  for (const field of fields) {
    max = Math.max(max, field.id);
    walkType(field.type);
  }
  return max;
}

async function runPolarsPythonSubprocess(
  pythonBin: string,
  request: ApplicationIcebergPolarsEngineRequest,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
): Promise<ApplicationIcebergPolarsEngineResponse> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException('Polars Iceberg job cancelled.', 'AbortError');
  }
  return new Promise<ApplicationIcebergPolarsEngineResponse>((resolveResult, rejectResult) => {
    const child = spawn(pythonBin, ['-c', archimancyPolarsIcebergWorkerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = (): void => {
      child.kill('SIGTERM');
      finish(() => rejectResult(options.signal?.reason ?? new DOMException('Polars Iceberg job cancelled.', 'AbortError')));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timeoutHandle = options.timeoutMs !== undefined
      ? setTimeout(() => {
          child.kill('SIGTERM');
          finish(() => rejectResult(new DOMException('Polars Iceberg job timed out.', 'TimeoutError')));
        }, options.timeoutMs)
      : undefined;

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.once('error', (error) => finish(() => rejectResult(error)));
    child.once('close', (code) => {
      const output = Buffer.concat(stdout).toString('utf8').trim();
      const errText = Buffer.concat(stderr).toString('utf8').trim();
      if (code !== 0 || !output) {
        finish(() => rejectResult(new Error(`Polars Iceberg worker exited with code ${String(code)}${errText ? `: ${errText}` : ''}.`)));
        return;
      }
      try {
        const parsed = JSON.parse(output) as ApplicationIcebergPolarsEngineResponse;
        finish(() => resolveResult(parsed));
      } catch (cause) {
        finish(() => rejectResult(new Error(`Polars Iceberg worker emitted invalid JSON: ${output.slice(0, 200)}`, { cause })));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

async function decodeIcebergCursor(
  codec: ReturnType<typeof createApplicationLakehouseCursorCodec>,
  value: string,
  expected: {
    readonly dataset: string;
    readonly snapshot: string;
    readonly schemaRevision: string;
    readonly queryShape: string;
    readonly principalScope: string;
    readonly queryId: string;
  },
  currentTime: number,
): Promise<number> {
  let cursor: {
    readonly snapshot: string;
    readonly queryShape: string;
    readonly principalScope: string;
    readonly offset: number;
    readonly expiresAt: number;
  };
  try {
    cursor = await codec.verify(value);
  } catch (cause) {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'SIGNED_ENVELOPE_EXPIRED') {
      throw applicationLakehouseQueryTerminalError({
        queryId: expected.queryId,
        dataset: expected.dataset,
        snapshot: expected.snapshot,
        schemaRevision: expected.schemaRevision,
        provider: 'iceberg',
        state: 'expired',
        diagnostic: 'Iceberg lakehouse query result cursor expired.',
      });
    }
    throw new Error('Lakehouse cursor is malformed or has an invalid signature.', { cause });
  }
  if (cursor.snapshot !== expected.snapshot || cursor.queryShape !== expected.queryShape || cursor.principalScope !== expected.principalScope) {
    throw new Error('Lakehouse cursor does not match this snapshot, query, or principal.');
  }
  if (cursor.expiresAt < currentTime) {
    throw applicationLakehouseQueryTerminalError({
      queryId: expected.queryId,
      dataset: expected.dataset,
      snapshot: expected.snapshot,
      schemaRevision: expected.schemaRevision,
      provider: 'iceberg',
      state: 'expired',
      diagnostic: 'Iceberg lakehouse query result cursor expired.',
    });
  }
  return cursor.offset;
}

function normalizeCausalReceipt(
  receipt: ApplicationLakehousePublicationCausalReceipt,
  frontier: string,
): ApplicationLakehousePublicationCausalReceipt {
  if (receipt.sourceId !== frontier) throw new Error('Lakehouse causal receipt sourceId must match its publication frontier.');
  return Object.freeze({
    sourceId: frontier,
    ...(receipt.recordedAt ? { recordedAt: receipt.recordedAt } : {}),
    ...(receipt.correlationId ? { correlationId: receipt.correlationId } : {}),
    ...(receipt.causationId ? { causationId: receipt.causationId } : {}),
    ...(receipt.authorizationReceiptId ? { authorizationReceiptId: receipt.authorizationReceiptId } : {}),
  });
}

function createSemaphore(maximum: number): {
  acquire(signal?: AbortSignal): Promise<() => void>;
  drain(): Promise<void>;
} {
  let active = 0;
  const pending: Array<{ readonly resolve: (release: () => void) => void; readonly reject: (cause: unknown) => void; readonly signal?: AbortSignal; readonly abort?: () => void }> = [];
  const drainWaiters: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    dispatch();
    if (active === 0 && pending.length === 0) while (drainWaiters.length > 0) drainWaiters.shift()?.();
  };
  const dispatch = (): void => {
    while (active < maximum && pending.length > 0) {
      const waiter = pending.shift()!;
      if (waiter.abort) waiter.signal?.removeEventListener('abort', waiter.abort);
      if (waiter.signal?.aborted) {
        waiter.reject(waiter.signal.reason ?? new DOMException('Lakehouse query cancelled.', 'AbortError'));
        continue;
      }
      active += 1;
      waiter.resolve(release);
    }
  };
  return {
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Lakehouse query cancelled.', 'AbortError'));
      return new Promise((resolveAcquire, reject) => {
        const waiter: (typeof pending)[number] = { resolve: resolveAcquire, reject, ...(signal ? { signal } : {}) };
        if (signal) {
          const abort = (): void => {
            const index = pending.indexOf(waiter);
            if (index >= 0) pending.splice(index, 1);
            reject(signal.reason ?? new DOMException('Lakehouse query cancelled.', 'AbortError'));
          };
          Object.assign(waiter, { abort });
          signal.addEventListener('abort', abort, { once: true });
        }
        pending.push(waiter);
        dispatch();
      });
    },
    drain() {
      if (active === 0 && pending.length === 0) return Promise.resolve();
      return new Promise((resolveDrain) => drainWaiters.push(resolveDrain));
    },
  };
}

function timeoutMilliseconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+)(ms|s|m)$/u.exec(value.trim());
  if (!match) throw new Error(`Lakehouse timeout ${JSON.stringify(value)} must use ms, s, or m.`);
  const quantity = Number(match[1]);
  const multiplier = match[2] === 'ms' ? 1 : match[2] === 's' ? 1_000 : 60_000;
  const result = quantity * multiplier;
  if (!Number.isSafeInteger(result) || result < 1 || result > 3_600_000) throw new Error('Lakehouse timeout must be between 1ms and 1h.');
  return result;
}

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Iceberg lakehouse ${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value;
}

function safeCatalogSegment(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (!normalized || normalized === '.' || normalized === '..') {
    throw new Error(`Unsafe Iceberg catalog identifier ${JSON.stringify(value)}.`);
  }
  return normalized;
}

function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

async function readHttpBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readOptionalJson<T>(path: string): Promise<T | undefined> {
  try {
    const text = await readFile(path, 'utf8');
    return parseIcebergRestJson(text) as T;
  } catch (cause) {
    if (cause instanceof Error && Reflect.get(cause, 'code') === 'ENOENT') return undefined;
    throw cause;
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, `${stringifyIcebergRestJson(value)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

const ICEBERG_SNAPSHOT_ID_JSON_KEYS = new Set([
  'snapshot-id',
  'current-snapshot-id',
  'parent-snapshot-id',
]);
const ICEBERG_I64_REVIVER_MARKER = '__archimancy_iceberg_i64__';

function isPositiveIcebergSnapshotId(value: number | bigint | null | undefined): boolean {
  if (typeof value === 'bigint') return value > 0n;
  return typeof value === 'number' && value > 0;
}

function icebergSnapshotIdsEqual(
  left: number | bigint | null | undefined,
  right: number | bigint | null | undefined,
): boolean {
  if (left === right) return true;
  if (left === null || left === undefined || right === null || right === undefined) return false;
  return BigInt(left) === BigInt(right);
}

async function delayCatalogConflictRetry(attempt: number): Promise<void> {
  const delayMs = Math.min(250, 20 * (attempt + 1) + Math.floor(Math.random() * 25));
  await new Promise<void>((resolveDelay) => {
    const timer = setTimeout(resolveDelay, delayMs);
    timer.unref?.();
  });
}

function parseIcebergRestJson(text: string): unknown {
  let out = '';
  let i = 0;
  const len = text.length;
  let lastKey: string | undefined;
  let expectingSnapshotValue = false;
  while (i < len) {
    const ch = text[i]!;
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < len) {
        const c = text[i]!;
        if (c === '\\') {
          i += 2;
        } else if (c === '"') {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      const token = text.slice(start, i);
      out += token;
      let j = i;
      while (j < len && (text[j] === ' ' || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) j += 1;
      if (j < len && text[j] === ':') {
        try {
          const decoded = JSON.parse(token);
          lastKey = typeof decoded === 'string' ? decoded : undefined;
        } catch {
          lastKey = undefined;
        }
      } else {
        lastKey = undefined;
      }
      expectingSnapshotValue = false;
      continue;
    }
    if (ch === ':') {
      out += ch;
      i += 1;
      expectingSnapshotValue = lastKey !== undefined && ICEBERG_SNAPSHOT_ID_JSON_KEYS.has(lastKey);
      lastKey = undefined;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      out += ch;
      i += 1;
      continue;
    }
    if (expectingSnapshotValue && (ch === '-' || (ch >= '0' && ch <= '9'))) {
      const start = i;
      if (ch === '-') i += 1;
      while (i < len && text[i]! >= '0' && text[i]! <= '9') i += 1;
      const next = i < len ? text[i] : '';
      const raw = text.slice(start, i);
      if (next !== '.' && next !== 'e' && next !== 'E' && /^-?\d+$/u.test(raw)) {
        const asNumber = Number(raw);
        if (!Number.isSafeInteger(asNumber)) {
          out += `{"${ICEBERG_I64_REVIVER_MARKER}":${JSON.stringify(raw)}}`;
        } else {
          out += raw;
        }
      } else {
        out += raw;
      }
      expectingSnapshotValue = false;
      continue;
    }
    expectingSnapshotValue = false;
    lastKey = undefined;
    out += ch;
    i += 1;
  }
  return JSON.parse(out, (_key, value) => {
    if (
      value
      && typeof value === 'object'
      && !Array.isArray(value)
      && Object.keys(value).length === 1
      && typeof Reflect.get(value, ICEBERG_I64_REVIVER_MARKER) === 'string'
    ) {
      return BigInt(Reflect.get(value, ICEBERG_I64_REVIVER_MARKER) as string);
    }
    return value;
  });
}

function stringifyIcebergRestJson(value: unknown): string {
  const sentinelPrefix = `__ARCHIMANCY_ICEBERG_I64_${randomUUID().replaceAll('-', '')}_`;
  const sentinelSuffix = '__';
  const json = JSON.stringify(value, (_key, item) =>
    typeof item === 'bigint' ? `${sentinelPrefix}${item.toString()}${sentinelSuffix}` : item);
  if (json === undefined) return 'null';
  const pattern = new RegExp(`"${sentinelPrefix}(-?\\d+)${sentinelSuffix}"`, 'gu');
  return json.replace(pattern, '$1');
}

function stableDigest(value: unknown): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(stableJson(value)).digest('hex')}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
}

function deepFreezeJson<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreezeJson(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}
