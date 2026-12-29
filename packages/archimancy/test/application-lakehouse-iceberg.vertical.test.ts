// typecast-file-boundary: Neutral Iceberg REST, SigV4, and conformance tests inspect validated wire payloads and row fixtures.
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  applicationGraphFor,
  ApplicationIcebergCatalogConflictError,
  ApplicationIcebergLimitError,
  applicationLakehouseConformanceRows,
  ApplicationLakehouseQueryTerminalError,
  archimancyPolarsIcebergWorkerScript,
  awsS3TablesIcebergEndpoint,
  compareApplicationLakehouseRows,
  compileApplicationLakehouseQuery,
  config,
  createDefaultAwsSigV4CredentialsProvider,
  createIcebergApplicationLakehouseRuntime,
  createIcebergRestCatalogClient,
  createLocalDirectoryIcebergCatalog,
  createLocalIcebergRestCatalogServer,
  createPolarsIcebergLakehouseEngine,
  createS3TablesIcebergRestCatalogClient,
  deduplicateApplicationLakehouseRows,
  evaluateApplicationLakehouseFilter,
  installApplicationLakehousePublicationRuntimeResolver,
  installApplicationLakehouseQueryRuntimeResolver,
  jsonSchemaToIcebergSchema,
  Lakehouse,
  LakehouseDataset,
  LakehouseQuery,
  runApplicationLakehouseConformance,
  signAwsSigV4Request,
  type,
  type ApplicationIcebergDataFileSpec,
  type ApplicationIcebergFetch,
  type ApplicationIcebergPolarsEngineRequest,
  type ApplicationIcebergPolarsEngineResponse,
  type ApplicationLakehouseRowExpression,
} from '@archimancy/archimancy';
import {
  createIcebergS3ObjectStorage,
  decodeAvroContainerFile,
  decodeIcebergV2ManifestAvro,
  decodeIcebergV2ManifestListAvro,
} from '@archimancy/archimancy/lakehouse-iceberg-runtime';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import { afterEach, describe, expect, it } from 'vitest';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function createInMemoryParquetPolarsRunner(): (request: ApplicationIcebergPolarsEngineRequest) => Promise<ApplicationIcebergPolarsEngineResponse> {
  const files = new Map<string, readonly Readonly<Record<string, unknown>>[]>();
  return async (request) => {
    if (request.op === 'write') {
      const encoded = JSON.stringify(request.rows);
      const digest = `sha256:${createHash('sha256').update(encoded, 'utf8').digest('hex')}` as const;
      const filePath = `${request.tableLocation}/data/part-${digest.slice(7)}.parquet`;
      const materialized = request.rows.map((row, index) => ({ ...row, __archimancy_row_id: request.rowIdentities[index] }));
      files.set(filePath, materialized);
      const dataFile: ApplicationIcebergDataFileSpec = {
        filePath,
        fileFormat: 'parquet',
        recordCount: materialized.length,
        fileSizeInBytes: Buffer.byteLength(encoded, 'utf8'),
        digest,
        ...(request.partition ? { partition: request.partition } : {}),
      };
      return { ok: true, dataFile };
    }
    const scannedBytes = request.dataFiles.reduce((sum, file) => sum + file.fileSizeInBytes, 0);
    if (request.maximumScannedBytes !== undefined && scannedBytes > request.maximumScannedBytes) {
      return { ok: false, code: 'ARCHIMANCY_ICEBERG_LAKEHOUSE_LIMIT', error: 'scannedBytes exceeded' };
    }
    const allRows = request.dataFiles.flatMap((file) => files.get(file.filePath) ?? []);
    let matched = allRows.filter((row) => evaluateApplicationLakehouseFilter(row, request.compiled.where));
    if (request.compiled.orderBy.length > 0) {
      matched = [...matched].sort((left, right) =>
        compareApplicationLakehouseRows(left, right, request.compiled.orderBy)
        || String(left.__archimancy_row_id).localeCompare(String(right.__archimancy_row_id)));
    }
    const slice = matched.slice(request.offset, request.offset + request.limit + 1);
    const hasMore = slice.length > request.limit;
    const rows = (hasMore ? slice.slice(0, request.limit) : slice).map((row) => {
      const { __archimancy_row_id: _id, ...rest } = row;
      return rest;
    });
    return { ok: true, rows, hasMore, scannedBytes, durationMs: 1 };
  };
}

describe('Apache Iceberg / S3 Tables REST lakehouse provider', () => {
  it('constructs typed Iceberg dataset and query bindings across local and AWS S3 Tables targets', () => {
    const application = app('iceberg-neutral-app');
    const History = LakehouseDataset.named('observation-history');
    const HistoryQuery = LakehouseQuery.named('observation-history');

    application.provide(History)
      .local(() => Lakehouse.icebergDataset({
        catalog: { kind: 'local-directory', root: '.archimancy/iceberg', namespace: 'local' },
        engine: { kind: 'duckdb', threads: 2 },
      }))
      .kubernetes(() => Lakehouse.icebergDataset({
        catalog: {
          kind: 's3-tables',
          tableBucketArn: config.env('HISTORY_TABLE_BUCKET_ARN'),
          region: config.env('AWS_REGION'),
          namespace: 'analytics',
        },
        engine: { kind: 'duckdb' },
      }));

    application.provide(HistoryQuery)
      .local(() => Lakehouse.icebergQueries({ engine: { kind: 'duckdb' }, maximumRows: 500 }))
      .kubernetes(() => Lakehouse.icebergQueries({ engine: { kind: 'polars', pythonBin: 'python3' }, maximumRows: 1_000 }));

    const graph = applicationGraphFor(application.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'provider',
        interface: 'LakehouseDataset',
        config: expect.objectContaining({
          targetSelection: {
            targets: {
              local: expect.objectContaining({ implementation: 'iceberg-dataset' }),
              kubernetes: expect.objectContaining({ implementation: 'iceberg-dataset' }),
            },
          },
        }),
      }),
      expect.objectContaining({
        kind: 'provider',
        interface: 'LakehouseQuery',
        config: expect.objectContaining({
          targetSelection: {
            targets: {
              local: expect.objectContaining({ implementation: 'iceberg-queries' }),
              kubernetes: expect.objectContaining({ implementation: 'iceberg-queries' }),
            },
          },
        }),
      }),
    ]));

    expect(() => Lakehouse.icebergDataset({
      catalog: { kind: 'rest', uri: 'https://catalog.example.test', warehouse: 'wh', namespace: 'ns', auth: { kind: 'bearer', tokenSecretEnvironment: 'not-an-env!' } },
    })).toThrow('tokenSecretEnvironment must be an environment variable name');

    expect(() => Lakehouse.icebergDataset({
      catalog: { kind: 'local-directory' },
      engine: { kind: 'duckdb', threads: 0 },
    })).toThrow('duckdb engine threads');
  });

  it('translates closed object JSON schemas deterministically into Apache Iceberg v2 schemas', () => {
    const schema = jsonSchemaToIcebergSchema({
      type: 'object',
      required: ['id', 'quantity', 'active'],
      properties: {
        id: { type: 'string' },
        quantity: { type: 'integer' },
        price: { type: 'number' },
        active: { type: 'boolean' },
        note: { type: ['string', 'null'] },
        tags: { type: 'array', items: { type: 'string' } },
      },
    });
    expect(schema.type).toBe('struct');
    expect(schema['schema-id']).toBe(0);
    expect(schema.fields.map((field) => [field.name, field.type, field.required])).toEqual([
      ['active', 'boolean', true],
      ['id', 'string', true],
      ['note', 'string', false],
      ['price', 'double', false],
      ['quantity', 'long', true],
      ['tags', { type: 'list', 'element-id': expect.any(Number), element: 'string', 'element-required': true }, false],
      ['__archimancy_row_id', 'string', true],
    ]);
  });

  it('signs AWS SigV4 requests and resolves EKS Pod Identity container credentials without static keys', async () => {
    expect(awsS3TablesIcebergEndpoint('us-east-1')).toBe('https://s3tables.us-east-1.amazonaws.com/iceberg');
    const signed = signAwsSigV4Request({
      method: 'GET',
      url: 'https://s3tables.us-east-1.amazonaws.com/iceberg/v1/config?warehouse=arn%3Aaws%3As3tables%3Aus-east-1%3A123456789012%3Abucket%2Fdemo',
      region: 'us-east-1',
      service: 's3tables',
      credentials: {
        accessKeyId: 'ASIAEXAMPLEKEYID0001',
        secretAccessKey: 'example-secret-access-key-not-real-0001',
        sessionToken: 'example-session-token',
      },
      now: new Date('2026-11-30T12:00:00.000Z'),
    });
    expect(signed.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=ASIAEXAMPLEKEYID0001\/20261130\/us-east-1\/s3tables\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[a-f0-9]{64}$/u);
    expect(signed['x-amz-date']).toBe('20261130T120000Z');
    expect(signed['x-amz-security-token']).toBe('example-session-token');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-pod-id-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const tokenFile = join(root, 'eks-pod-identity-token');
    await writeFile(tokenFile, 'ephemeral-eks-pod-token\n', 'utf8');
    let observedAuth: string | undefined;
    const credServer = createServer((req, res) => {
      observedAuth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        AccessKeyId: 'ASIAPODIDKEY00000001',
        SecretAccessKey: 'ephemeral-pod-identity-secret',
        Token: 'ephemeral-sts-token',
        Expiration: '2026-11-30T13:00:00.000Z',
      }));
    });
    await new Promise<void>((resolveListen) => credServer.listen(0, '127.0.0.1', resolveListen));
    cleanups.push(() => new Promise<void>((resolveClose) => credServer.close(() => resolveClose())));
    const address = credServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const provider = createDefaultAwsSigV4CredentialsProvider({
      env: {
        AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${port}/v1/credentials`,
        AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: tokenFile,
      },
      now: () => new Date('2026-11-30T12:00:00.000Z'),
    });
    const creds = await provider();
    expect(observedAuth).toBe('ephemeral-eks-pod-token');
    expect(creds).toMatchObject({
      accessKeyId: 'ASIAPODIDKEY00000001',
      sessionToken: 'ephemeral-sts-token',
    });

    // S3 Tables client sends SigV4-signed Iceberg REST requests
    let receivedSignature = '';
    const s3Tables = createS3TablesIcebergRestCatalogClient({
      tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
      region: 'us-east-1',
      endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
      credentialsProvider: provider,
      fetch: async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        receivedSignature = headers.authorization ?? '';
        return new Response(JSON.stringify({ overrides: { prefix: 's3t' } }), { status: 200 });
      },
    });
    await s3Tables.ensureNamespace(['analytics']);
    expect(receivedSignature).toContain('AWS4-HMAC-SHA256');
    expect(receivedSignature).toContain('/us-east-1/s3tables/aws4_request');
  });

  it('double-encodes percent-encoded path segments for s3tables SigV4 while single-encoding for s3', () => {
    const expectedSigV4Signature = (input: {
      readonly method: string;
      readonly canonicalUri: string;
      readonly host: string;
      readonly region: string;
      readonly service: string;
      readonly timestamp: string;
      readonly secretAccessKey: string;
    }): string => {
      const dateStamp = input.timestamp.slice(0, 8);
      const emptyPayloadHash = createHash('sha256').update('', 'utf8').digest('hex');
      const canonicalHeaders = `host:${input.host}\nx-amz-content-sha256:${emptyPayloadHash}\nx-amz-date:${input.timestamp}\n`;
      const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
      const canonicalRequest = [
        input.method,
        input.canonicalUri,
        '',
        canonicalHeaders,
        signedHeaders,
        emptyPayloadHash,
      ].join('\n');
      const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
      const stringToSign = [
        'AWS4-HMAC-SHA256',
        input.timestamp,
        scope,
        createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
      ].join('\n');
      const kDate = createHmac('sha256', `AWS4${input.secretAccessKey}`).update(dateStamp, 'utf8').digest();
      const kRegion = createHmac('sha256', kDate).update(input.region, 'utf8').digest();
      const kService = createHmac('sha256', kRegion).update(input.service, 'utf8').digest();
      const kSigning = createHmac('sha256', kService).update('aws4_request', 'utf8').digest();
      return createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
    };

    const credentials = {
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    };
    const now = new Date('2026-12-13T16:45:00.000Z');
    const timestamp = '20261213T164500Z';

    const s3TablesSigned = signAwsSigV4Request({
      method: 'GET',
      url: 'https://s3tables.us-east-1.amazonaws.com/iceberg/v1/arn%3Aaws%3As3tables%3Aus-east-1%3A123456789012%3Abucket%2Fdemo/namespaces/analytics',
      region: 'us-east-1',
      service: 's3tables',
      credentials,
      now,
    });
    const doubleEncodedExpected = expectedSigV4Signature({
      method: 'GET',
      canonicalUri: '/iceberg/v1/arn%253Aaws%253As3tables%253Aus-east-1%253A123456789012%253Abucket%252Fdemo/namespaces/analytics',
      host: 's3tables.us-east-1.amazonaws.com',
      region: 'us-east-1',
      service: 's3tables',
      timestamp,
      secretAccessKey: credentials.secretAccessKey,
    });
    const singleEncodedWrong = expectedSigV4Signature({
      method: 'GET',
      canonicalUri: '/iceberg/v1/arn%3Aaws%3As3tables%3Aus-east-1%3A123456789012%3Abucket%2Fdemo/namespaces/analytics',
      host: 's3tables.us-east-1.amazonaws.com',
      region: 'us-east-1',
      service: 's3tables',
      timestamp,
      secretAccessKey: credentials.secretAccessKey,
    });
    expect(s3TablesSigned.authorization).toContain(`Signature=${doubleEncodedExpected}`);
    expect(s3TablesSigned.authorization).not.toContain(`Signature=${singleEncodedWrong}`);

    const s3Signed = signAwsSigV4Request({
      method: 'GET',
      url: 'https://s3.us-east-1.amazonaws.com/demo-bucket/prefix%3A2026/file%201.parquet',
      region: 'us-east-1',
      service: 's3',
      credentials,
      now,
    });
    const s3SingleEncodedExpected = expectedSigV4Signature({
      method: 'GET',
      canonicalUri: '/demo-bucket/prefix%3A2026/file%201.parquet',
      host: 's3.us-east-1.amazonaws.com',
      region: 'us-east-1',
      service: 's3',
      timestamp,
      secretAccessKey: credentials.secretAccessKey,
    });
    expect(s3Signed.authorization).toContain(`Signature=${s3SingleEncodedExpected}`);
  });

  it('passes Lakehouse conformance, pagination, frontier idempotency, and CAS conflicts over HTTP Iceberg REST with an injected Polars engine', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-iceberg-rest-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const server = await createLocalIcebergRestCatalogServer({
      root,
      prefix: 'neutral',
      expectedBearerToken: 'test-catalog-token',
    });
    cleanups.push(() => server.close());

    const catalog = createIcebergRestCatalogClient({
      uri: server.uri,
      warehouse: 'neutral-warehouse',
      auth: { kind: 'bearer', tokenProvider: () => 'test-catalog-token' },
    });
    const engine = createPolarsIcebergLakehouseEngine({ runner: createInMemoryParquetPolarsRunner() });
    const Dataset = LakehouseDataset.named('conformance-dataset');
    const rowSchema = type({
      id: 'string',
      group: 'string',
      quantity: 'number',
      active: 'boolean',
      note: 'string | null',
    });

    let currentMs = Date.parse('2026-11-30T12:00:00.000Z');
    const runtime = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'conformance-dataset',
      namespace: ['analytics'],
      table: 'conformance_items',
      schemaRevision: 'v1',
      schema: rowSchema,
      cursorKey: 'iceberg-conformance-cursor-secret-01',
      catalog,
      engine,
      now: () => new Date(currentMs),
    });
    cleanups.push(() => runtime.close());

    const firstSnap = await runtime.append({
      frontier: 'event:batch-1',
      rows: applicationLakehouseConformanceRows.slice(0, 2),
    });
    // Frontier deduplication: re-appending the same frontier returns the existing snapshot without duplicating rows.
    const duplicate = await runtime.append({
      frontier: 'event:batch-1',
      rows: applicationLakehouseConformanceRows.slice(0, 2),
    });
    expect(duplicate.snapshotId).toBe(firstSnap.snapshotId);

    const secondSnap = await runtime.append({
      frontier: 'event:batch-2',
      expectedSnapshot: firstSnap.snapshotId,
      rows: applicationLakehouseConformanceRows.slice(2),
    });
    expect(secondSnap.parentSnapshotId).toBe(firstSnap.snapshotId);
    expect(secondSnap.rowCount).toBe(4);

    // Full shared Lakehouse conformance suite
    const report = await runApplicationLakehouseConformance(runtime, Dataset);
    expect(report.provider).toBe('iceberg');
    expect(report.cases).toHaveLength(3);

    // Cursor pagination & principal scope enforcement
    const page1 = await runtime.query({
      dataset: Dataset,
      principalScope: 'principal:a',
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 2 },
    });
    expect(page1.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(page1.cursor).toBeTruthy();
    if (!page1.cursor) throw new Error('Expected pagination cursor from page 1.');
    const cursor = page1.cursor;
    expect(page1.evidence?.engine).toBe('polars');

    const page2 = await runtime.query({
      dataset: Dataset,
      principalScope: 'principal:a',
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 2, cursor },
    });
    expect(page2.rows.map((r) => r.id)).toEqual(['c', 'd']);
    expect(page2.cursor).toBeUndefined();

    // Wrong principal scope refused
    await expect(runtime.query({
      dataset: Dataset,
      principalScope: 'principal:b',
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 2, cursor },
    })).rejects.toThrow('does not match this snapshot, query, or principal');

    // Expired cursor yields typed terminal error
    currentMs += 20 * 60_000;
    await expect(runtime.query({
      dataset: Dataset,
      principalScope: 'principal:a',
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 2, cursor },
    })).rejects.toMatchObject({
      code: 'ARCHIMANCY_LAKEHOUSE_QUERY_TERMINAL',
      receipt: { provider: 'iceberg', state: 'expired' },
    });

    // Cancelled query yields typed terminal error
    const controller = new AbortController();
    controller.abort(new Error('caller cancelled'));
    await expect(runtime.query({
      dataset: Dataset,
      principalScope: 'principal:a',
      signal: controller.signal,
    })).rejects.toBeInstanceOf(ApplicationLakehouseQueryTerminalError);

    // Row limit check
    await expect(runtime.query({
      dataset: Dataset,
      page: { size: 999_999 },
    })).rejects.toBeInstanceOf(ApplicationIcebergLimitError);

    // Direct Iceberg REST catalog CAS conflict check (HTTP 409)
    const loaded = await catalog.loadTable(['analytics'], 'conformance_items');
    expect(loaded).toBeDefined();
    await expect(catalog.commitTable(['analytics'], 'conformance_items', {
      requirements: [{ type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': 123456789 }],
      updates: [],
    })).rejects.toBeInstanceOf(ApplicationIcebergCatalogConflictError);

    // Breaking schema evolution refused on reopen
    await expect(createIcebergApplicationLakehouseRuntime({
      datasetId: 'conformance-dataset',
      namespace: ['analytics'],
      table: 'conformance_items',
      schemaRevision: 'v2',
      schema: type({ id: 'string', group: 'string' }),
      cursorKey: 'iceberg-conformance-cursor-secret-01',
      catalog,
      engine,
    })).rejects.toThrow('requires an explicit rebuild or new dataset identity');
  });

  it('exposes append, purgePartitions, deleteRows on LakehouseDataset tokens and supports public cursorScope isolation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-iceberg-token-surface-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const catalog = createLocalDirectoryIcebergCatalog({ root });
    const Dataset = LakehouseDataset.named('token-surface-history');
    const Queries = LakehouseQuery.named('token-surface-history');
    const RowSchema = type({
      eventId: 'string',
      subjectId: 'string',
      tags: 'string[]',
      observedAt: 'string',
    });
    type Row = typeof RowSchema.infer;

    const storedFiles = new Map<string, readonly { readonly row: Row; readonly identity: string }[]>();
    const engine = createPolarsIcebergLakehouseEngine({
      runner: async (request: ApplicationIcebergPolarsEngineRequest): Promise<ApplicationIcebergPolarsEngineResponse> => {
        if (request.op === 'write') {
          const rows = request.rows as readonly Row[];
          const payload = JSON.stringify(rows);
          const digest = `sha256:${createHash('sha256').update(payload).digest('hex')}` as const;
          const filePath = join(root, `part-${digest.slice(7, 23)}.parquet`);
          await writeFile(filePath, payload, 'utf8');
          storedFiles.set(filePath, rows.map((row, index) => ({ row, identity: request.rowIdentities[index] ?? `${index}` })));
          return {
            ok: true,
            dataFile: {
              filePath,
              fileFormat: 'parquet',
              recordCount: rows.length,
              fileSizeInBytes: Buffer.byteLength(payload, 'utf8'),
              digest,
              ...(request.partition ? { partition: request.partition } : {}),
            },
          };
        }
        let entries = request.dataFiles.flatMap((file) => storedFiles.get(file.filePath) ?? [])
          .filter(({ row }) => evaluateApplicationLakehouseFilter(row, request.compiled.where));
        entries = [...deduplicateApplicationLakehouseRows(entries, request.compiled.distinctBy)];
        if (request.compiled.orderBy.length > 0) {
          entries = [...entries].sort((left, right) =>
            compareApplicationLakehouseRows(left.row, right.row, request.compiled.orderBy)
            || left.identity.localeCompare(right.identity));
        }
        const slice = entries.slice(request.offset, request.offset + request.limit + 1);
        return {
          ok: true,
          rows: slice.slice(0, request.limit).map(({ row }) => row),
          hasMore: slice.length > request.limit,
          scannedBytes: request.dataFiles.reduce((sum, file) => sum + file.fileSizeInBytes, 0),
          durationMs: 1,
        };
      },
    });

    const runtime = await createIcebergApplicationLakehouseRuntime<Row>({
      datasetId: 'token-surface-history',
      namespace: ['analytics'],
      table: 'token_surface',
      schemaRevision: 'v1',
      schema: RowSchema,
      cursorKey: 'token-surface-cursor-secret-00001',
      catalog,
      engine,
    });
    cleanups.push(() => runtime.close());

    const disposePub = installApplicationLakehousePublicationRuntimeResolver((q) => (q === 'token-surface-history' ? runtime : undefined));
    const disposeQuery = installApplicationLakehouseQueryRuntimeResolver((q) => (q === 'token-surface-history' ? runtime : undefined));
    cleanups.push(async () => { disposePub(); disposeQuery(); });

    // Mutation tokens fail closed without an active invocation admission
    await expect(Dataset.append<Row>({
      frontier: 'unadmitted-1',
      rows: [{ eventId: 'e0', subjectId: 's0', tags: ['t'], observedAt: '2026-11-01T00:00:00Z' }],
    })).rejects.toThrow('requires an active managed-execution admission');

    let activeAdmission: ReturnType<Parameters<typeof installApplicationInvocationAdmissionResolver>[0]> = undefined;
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => activeAdmission);
    cleanups.push(async () => { disposeAdmission(); });

    const makeAdmittedPrincipal = (roles: readonly string[]) => ({
      kind: 'human' as const,
      id: 'principal-1',
      identity: { id: 'identity-1', kind: 'human' as const, issuer: 'https://issuer.example.test', subject: 'sub-1' },
      authenticationMethod: 'session',
      audience: ['neutral-app'],
      roles,
      trustedContextDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000001',
      catalogRevision: 'cat-1',
      authorityRevision: 'rev-1',
      admittedAt: '2026-11-01T00:00:00Z',
    });

    activeAdmission = {
      apiVersion: 'archimancy.admission/v1',
      authorityRevision: 'rev-1',
      principal: makeAdmittedPrincipal(['writer']),
      trustedContext: { digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000001', values: {} },
      operation: { id: 'neutral.lakehouse.write.v1', transport: 'direct' },
      correlationId: 'corr-1',
    };

    const snap1 = await Dataset.append<Row>({
      frontier: 'append-1',
      rows: [
        { eventId: 'e1', subjectId: 's1', tags: ['public', 'v1'], observedAt: '2026-11-01T00:00:00Z' },
        { eventId: 'e2', subjectId: 's1', tags: ['public', 'v2'], observedAt: '2026-11-02T00:00:00Z' },
        { eventId: 'e3', subjectId: 's2', tags: ['public'], observedAt: '2026-11-03T00:00:00Z' },
        { eventId: 'e4', subjectId: 's3', tags: ['internal'], observedAt: '2026-11-04T00:00:00Z' },
      ],
      partitions: [{ scope: 'pub' }, { scope: 'pub' }, { scope: 'pub' }, { scope: 'priv' }],
    });
    expect(snap1.rowCount).toBe(4);

    // Public cursorScope works WITHOUT an active invocation admission (e.g. .public({ anonymous: true }) views)
    activeAdmission = undefined;
    const publicPage1 = await Queries.query<Row>({
      dataset: Dataset,
      where: (row) => row.tags.contains('public'),
      distinctBy: {
        partitionBy: (row) => [row.subjectId],
        orderBy: (row) => [row.observedAt.desc()],
      },
      orderBy: (row) => [row.subjectId.asc()],
      cursorScope: 'public',
      page: { size: 1 },
    });
    expect(publicPage1.rows.map((row) => row.eventId)).toEqual(['e2']);
    expect(publicPage1.cursor).toBeTruthy();
    if (!publicPage1.cursor) throw new Error('Expected public cursor');

    const publicPage2 = await Queries.query<Row>({
      dataset: Dataset,
      where: (row) => row.tags.contains('public'),
      distinctBy: {
        partitionBy: (row) => [row.subjectId],
        orderBy: (row) => [row.observedAt.desc()],
      },
      orderBy: (row) => [row.subjectId.asc()],
      cursorScope: 'public',
      page: { size: 1, cursor: publicPage1.cursor },
    });
    expect(publicPage2.rows.map((row) => row.eventId)).toEqual(['e3']);
    expect(publicPage2.cursor).toBeUndefined();

    // A public cursor cannot be replayed against a principal-scoped query
    activeAdmission = {
      apiVersion: 'archimancy.admission/v1',
      authorityRevision: 'rev-1',
      principal: makeAdmittedPrincipal(['reader']),
      trustedContext: { digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000001', values: {} },
      operation: { id: 'neutral.lakehouse.read.v1', transport: 'direct' },
      correlationId: 'corr-2',
    };
    await expect(Queries.query<Row>({
      dataset: Dataset,
      where: (row) => row.tags.contains('public'),
      distinctBy: {
        partitionBy: (row) => [row.subjectId],
        orderBy: (row) => [row.observedAt.desc()],
      },
      orderBy: (row) => [row.subjectId.asc()],
      page: { size: 1, cursor: publicPage1.cursor },
    })).rejects.toThrow('does not match this snapshot, query, or principal');

    // Row-level delete via LakehouseDataset token preserves sibling rows
    const rowDelete = await Dataset.deleteRows<Row>({
      frontier: 'delete-e2',
      where: (row) => row.eventId.eq('e2'),
      partitionMatch: { scope: 'pub' },
      expectedSnapshot: snap1.snapshotId,
    });
    expect(rowDelete.removedRows).toBe(1);
    expect(rowDelete.rewrittenFiles).toBe(1);

    // Partition purge via LakehouseDataset token drops only matching partition
    const purge = await Dataset.purgePartitions<Row>({
      frontier: 'purge-priv',
      match: { scope: 'priv' },
      expectedSnapshot: rowDelete.manifest.snapshotId,
    });
    expect(purge.removedFiles).toBe(1);
    expect(purge.manifest.rowCount).toBe(2);

    // Verify Polars worker script includes pushdown handlers for in/notIn/arrayContains/distinctBy
    const compiled = compileApplicationLakehouseQuery<Row>({
      where: (row) => row.subjectId.in(['s1', 's2']).and(row.tags.containsAny(['v1', 'public'])),
      distinctBy: {
        partitionBy: (row) => [row.subjectId],
        orderBy: (row) => [row.observedAt.desc()],
      },
    });
    expect(compiled.distinctBy?.partitionBy).toEqual([['subjectId']]);
    expect(archimancyPolarsIcebergWorkerScript).toContain('kind == "in" or kind == "notIn"');
    expect(archimancyPolarsIcebergWorkerScript).toContain('kind == "arrayContains" or kind == "arrayContainsAny"');
    expect(archimancyPolarsIcebergWorkerScript).toContain('distinct_by = compiled.get("distinctBy")');
  });

  it('requests vended credentials on AWS S3 Tables load/create, writes real Iceberg v2 Avro manifests with compact summaries, and signs S3 object requests', async () => {
    const delegationHeaders: Array<{ readonly method: string; readonly url: string; readonly header: string | undefined }> = [];
    const s3Objects = new Map<string, Uint8Array>();
    const s3AuthHeaders: Array<{ readonly method: string; readonly url: string; readonly auth: string; readonly token: string | undefined }> = [];

    const tableLocation = 's3://managed-table-bucket-1234--table-s3/warehouse/metrics';
    let currentMetadata: Record<string, unknown> | undefined;

    const catalogFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.includes('/v1/config')) {
        return new Response(JSON.stringify({ overrides: { prefix: 's3t' } }), { status: 200 });
      }
      if (url.endsWith('/namespaces/analytics')) {
        return new Response(JSON.stringify({ namespace: ['analytics'], properties: {} }), { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/namespaces/analytics/tables/events')) {
        delegationHeaders.push({ method, url, header: headers['x-iceberg-access-delegation'] });
        if (!currentMetadata) {
          return new Response(JSON.stringify({ error: { message: 'missing', code: 404 } }), { status: 404 });
        }
        return new Response(JSON.stringify({
          'metadata-location': `${tableLocation}/metadata/v1.metadata.json`,
          metadata: currentMetadata,
          config: {
            's3.access-key-id': 'ASIAVENDEDLOAD000001',
            's3.secret-access-key': 'vended-load-secret-key',
            's3.session-token': 'vended-load-session-token',
            'client.region': 'us-east-1',
          },
        }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/namespaces/analytics/tables')) {
        delegationHeaders.push({ method, url, header: headers['x-iceberg-access-delegation'] });
        const body = JSON.parse(String(init?.body ?? '{}')) as { schema: unknown; properties?: Record<string, string> };
        currentMetadata = {
          'format-version': 2,
          'table-uuid': '11111111-2222-3333-4444-555555555555',
          location: tableLocation,
          'last-sequence-number': 0,
          'last-updated-ms': Date.now(),
          'last-column-id': 10,
          'current-schema-id': 0,
          schemas: [body.schema],
          'default-spec-id': 0,
          'partition-specs': [{ 'spec-id': 0, fields: [] }],
          'last-partition-id': 999,
          'current-snapshot-id': -1,
          snapshots: [],
          'snapshot-log': [],
          refs: {},
          properties: body.properties ?? {},
        };
        return new Response(JSON.stringify({
          'metadata-location': `${tableLocation}/metadata/v0.metadata.json`,
          metadata: currentMetadata,
          'storage-credentials': [{
            prefix: tableLocation,
            config: {
              's3.access-key-id': 'ASIAVENDEDCREATE0001',
              's3.secret-access-key': 'vended-create-secret-key',
              's3.session-token': 'vended-create-session-token',
              'client.region': 'us-east-1',
            },
          }],
        }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/namespaces/analytics/tables/events')) {
        const commit = JSON.parse(String(init?.body ?? '{}')) as {
          updates: Array<{ action: string; snapshot?: Record<string, unknown>; 'ref-name'?: string; 'snapshot-id'?: number; type?: string }>;
        };
        const snapshots = [...((currentMetadata?.snapshots as Record<string, unknown>[]) ?? [])];
        const refs = { ...((currentMetadata?.refs as Record<string, unknown>) ?? {}) };
        let seq = Number(currentMetadata?.['last-sequence-number'] ?? 0);
        let curSnap = Number(currentMetadata?.['current-snapshot-id'] ?? -1);
        for (const update of commit.updates) {
          if (update.action === 'add-snapshot' && update.snapshot) {
            snapshots.push(update.snapshot);
            seq = Math.max(seq, Number(update.snapshot['sequence-number'] ?? 0));
          } else if (update.action === 'set-snapshot-ref' && update['ref-name']) {
            refs[update['ref-name']] = { 'snapshot-id': update['snapshot-id'], type: update.type };
            if (update['ref-name'] === 'main') curSnap = Number(update['snapshot-id']);
          }
        }
        currentMetadata = { ...currentMetadata, 'last-sequence-number': seq, 'current-snapshot-id': curSnap, snapshots, refs };
        return new Response(JSON.stringify({
          'metadata-location': `${tableLocation}/metadata/v${seq}.metadata.json`,
          metadata: currentMetadata,
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const s3Fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      s3AuthHeaders.push({ method, url, auth: headers.authorization ?? '', token: headers['x-amz-security-token'] });
      if (method === 'PUT') {
        const body = init?.body instanceof Uint8Array
          ? new Uint8Array(init.body)
          : new Uint8Array(Buffer.from(String(init?.body ?? '')));
        s3Objects.set(url, body);
        return new Response(null, { status: 200 });
      }
      if (method === 'GET') {
        const found = s3Objects.get(url);
        return found ? new Response(Buffer.from(found), { status: 200 }) : new Response('missing', { status: 404 });
      }
      if (method === 'DELETE') {
        s3Objects.delete(url);
        return new Response(null, { status: 204 });
      }
      return new Response('unsupported', { status: 405 });
    };

    const catalog = createS3TablesIcebergRestCatalogClient({
      tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
      region: 'us-east-1',
      credentialsProvider: async () => ({
        accessKeyId: 'ASIAPODIDENTITY00001',
        secretAccessKey: 'pod-identity-secret',
        sessionToken: 'pod-identity-token',
      }),
      fetch: catalogFetch,
    });
    const remoteStorage = createIcebergS3ObjectStorage({ region: 'us-east-1', fetch: s3Fetch });

    const observedEngineCreds: string[] = [];
    const engineFiles = new Map<string, readonly Readonly<Record<string, unknown>>[]>();
    const engine = {
      kind: 'duckdb' as const,
      async writeDataFile<TRow extends object>(req: {
        readonly tableLocation: string;
        readonly rows: readonly TRow[];
        readonly storageCredentials?: { readonly accessKeyId: string };
      }) {
        if (req.storageCredentials) observedEngineCreds.push(req.storageCredentials.accessKeyId);
        const encoded = Buffer.from(JSON.stringify(req.rows), 'utf8');
        const digest = `sha256:${createHash('sha256').update(encoded).digest('hex')}` as const;
        const filePath = `${req.tableLocation}/data/part-${digest.slice(7)}.parquet`;
        engineFiles.set(filePath, req.rows as readonly Readonly<Record<string, unknown>>[]);
        await remoteStorage.putObject(filePath, encoded, 'application/vnd.apache.parquet', req.storageCredentials as never);
        return {
          filePath,
          fileFormat: 'parquet' as const,
          recordCount: req.rows.length,
          fileSizeInBytes: encoded.byteLength,
          digest,
        };
      },
      async executeQuery<TRow extends object>(req: {
        readonly dataFiles: readonly ApplicationIcebergDataFileSpec[];
        readonly storageCredentials?: { readonly accessKeyId: string };
      }) {
        if (req.storageCredentials) observedEngineCreds.push(req.storageCredentials.accessKeyId);
        const rows = req.dataFiles.flatMap((file) => engineFiles.get(file.filePath) ?? []) as TRow[];
        return { rows, hasMore: false, scannedBytes: 16, durationMs: 1, engine: 'duckdb' as const };
      },
    };

    const RowSchema = type({ id: 'string', count: 'number' });
    const Dataset = LakehouseDataset.named('vended-events');
    const runtime = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'vended-events',
      namespace: ['analytics'],
      table: 'events',
      schemaRevision: 'v1',
      schema: RowSchema,
      cursorKey: 's3-tables-vended-cursor-key-00001',
      catalog,
      engine,
      remoteStorage,
    });

    await runtime.append({
      frontier: 'batch-1',
      rows: [{ id: 'r1', count: 10 }, { id: 'r2', count: 20 }],
    });

    // Both loadTable and createTable requested vended-credentials delegation
    expect(delegationHeaders.some((entry) => entry.method === 'GET' && entry.header === 'vended-credentials')).toBe(true);
    expect(delegationHeaders.some((entry) => entry.method === 'POST' && entry.header === 'vended-credentials')).toBe(true);

    // Vended credentials flowed to engine AND to S3 PUT requests for Avro manifests & authority sidecar
    expect(observedEngineCreds).toContain('ASIAVENDEDLOAD000001');
    expect(s3AuthHeaders.some((entry) =>
      entry.method === 'PUT'
      && entry.url.includes('/metadata/snap-')
      && entry.auth.includes('/us-east-1/s3/aws4_request')
      && entry.token === 'vended-load-session-token')).toBe(true);

    // Inspect committed Iceberg snapshot: compact summary (NO inline dataFiles/authority JSON) + real Avro manifest-list & manifest
    const loaded = await catalog.loadTable(['analytics'], 'events');
    expect(loaded?.tableLocation).toBe(tableLocation);
    expect(loaded?.storageCredentials?.accessKeyId).toBe('ASIAVENDEDLOAD000001');
    const snap = loaded?.metadata.snapshots.at(-1);
    expect(snap).toBeDefined();
    if (!snap) throw new Error('Expected committed Iceberg snapshot.');
    expect(snap.summary['archimancy.dataFiles']).toBeUndefined();
    expect(snap.summary['archimancy.authority']).toBeUndefined();
    expect(snap.summary['archimancy.authorityLocation']).toContain(`${tableLocation}/metadata/archimancy-authority-`);
    expect(JSON.stringify(snap.summary).length).toBeLessThan(512);

    const manifestListBytes = await remoteStorage.getObject(snap['manifest-list'], loaded?.storageCredentials);
    const decodedOcf = decodeAvroContainerFile(manifestListBytes);
    expect(Buffer.from(decodedOcf.metadata['format-version'] ?? []).toString('utf8')).toBe('2');
    const manifestListEntries = decodeIcebergV2ManifestListAvro(manifestListBytes);
    expect(manifestListEntries).toHaveLength(1);
    const firstManifest = manifestListEntries[0];
    if (!firstManifest) throw new Error('Expected manifest list entry.');
    expect(firstManifest.addedFilesCount).toBe(1);
    expect(firstManifest.addedRowsCount).toBe(2);

    const manifestBytes = await remoteStorage.getObject(firstManifest.manifestPath, loaded?.storageCredentials);
    const manifestEntries = decodeIcebergV2ManifestAvro(manifestBytes);
    expect(manifestEntries).toHaveLength(1);
    expect(manifestEntries[0]?.status).toBe(1);
    expect(manifestEntries[0]?.dataFile.recordCount).toBe(2);
    expect(manifestEntries[0]?.dataFile.filePath.startsWith(`${tableLocation}/data/`)).toBe(true);

    // Fresh runtime instance recovers snapshot from remote S3 Avro manifests + authority sidecar using vended creds
    const reopened = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'vended-events',
      namespace: ['analytics'],
      table: 'events',
      schemaRevision: 'v1',
      schema: RowSchema,
      cursorKey: 's3-tables-vended-cursor-key-00001',
      catalog,
      engine,
      remoteStorage,
    });
    const result = await reopened.query({ dataset: Dataset, principalScope: 'reader-1' });
    expect(result.rows).toEqual([{ id: 'r1', count: 10 }, { id: 'r2', count: 20 }]);

    // Also verify local-directory writes real Avro manifest-list files on disk
    const localRoot = await mkdtemp(join(tmpdir(), 'archimancy-avro-local-'));
    cleanups.push(() => rm(localRoot, { recursive: true, force: true }));
    const localCatalog = createLocalDirectoryIcebergCatalog({ root: localRoot });
    const localRuntime = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'local-avro',
      namespace: ['dev'],
      table: 'items',
      schemaRevision: 'v1',
      schema: RowSchema,
      cursorKey: 'local-avro-manifest-cursor-key-01',
      catalog: localCatalog,
      engine: createPolarsIcebergLakehouseEngine({ runner: createInMemoryParquetPolarsRunner() }),
    });
    await localRuntime.append({ frontier: 'f1', rows: [{ id: 'a', count: 1 }] });
    const localTable = await localCatalog.loadTable(['dev'], 'items');
    const localSnap = localTable?.metadata.snapshots.at(-1);
    if (!localSnap) throw new Error('Expected local Iceberg snapshot.');
    const diskManifestList = new Uint8Array(await readFile(localSnap['manifest-list']));
    expect(Array.from(diskManifestList.subarray(0, 4))).toEqual([0x4f, 0x62, 0x6a, 0x01]); // Obj\x01
  });

  it('sends stage-create=false on S3 Tables createTable, normalizes empty metadata, reloads missing vended credentials, and includes REST error bodies', async () => {
    const requests: Array<{ readonly method: string; readonly url: string; readonly body?: unknown; readonly delegation: string | undefined }> = [];
    let configCalls = 0;
    const prefix = 'arn%3Aaws%3As3tables%3Aus-east-1%3A123456789012%3Abucket%2Fneutral-lakehouse';
    const minimalEmptyMetadata = {
      'format-version': 2,
      'table-uuid': '11111111-2222-3333-4444-555555555555',
      location: 's3://managed-s3tables-bucket/warehouse/events',
      'last-updated-ms': 1_765_647_000_000,
      'last-column-id': 2,
      'current-schema-id': 0,
      schemas: [{ type: 'struct', 'schema-id': 0, fields: [{ id: 1, name: 'id', required: true, type: 'string' }] }],
      'default-spec-id': 0,
      'last-partition-id': 999,
      // Deliberately omit optional snapshots, snapshot-log, refs, properties, last-sequence-number, current-snapshot-id.
    };

    const catalog = createS3TablesIcebergRestCatalogClient({
      tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse',
      region: 'us-east-1',
      credentialsProvider: async () => ({
        accessKeyId: 'ASIAEXAMPLEKEYID0001',
        secretAccessKey: 'example-secret-access-key-not-real-0001',
        sessionToken: 'example-session-token',
      }),
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? 'GET';
        const headers = init?.headers as Record<string, string> | undefined;
        const parsedBody = typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : undefined;
        requests.push({ method, url, body: parsedBody, delegation: headers?.['x-iceberg-access-delegation'] });

        if (url.includes('/v1/config?')) {
          configCalls += 1;
          return new Response(JSON.stringify({ defaults: { prefix }, overrides: {} }), { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/namespaces/analytics/tables')) {
          // Simulate S3 Tables createTable returning minimal metadata without inline storage-credentials.
          return new Response(JSON.stringify({
            'metadata-location': 's3://managed-s3tables-bucket/warehouse/events/metadata/00000-init.metadata.json',
            metadata: minimalEmptyMetadata,
          }), { status: 200 });
        }
        if (method === 'GET' && url.endsWith('/namespaces/analytics/tables/events')) {
          return new Response(JSON.stringify({
            'metadata-location': 's3://managed-s3tables-bucket/warehouse/events/metadata/00000-init.metadata.json',
            metadata: minimalEmptyMetadata,
            'storage-credentials': [{
              prefix: 's3://managed-s3tables-bucket/warehouse/events',
              config: {
                's3.access-key-id': 'ASIAVENDEDKEY0000001',
                's3.secret-access-key': 'vended-secret-not-real',
                's3.session-token': 'vended-token',
                'client.region': 'us-east-1',
              },
            }],
          }), { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/namespaces/analytics/tables/events')) {
          return new Response(JSON.stringify({
            'metadata-location': 's3://managed-s3tables-bucket/warehouse/events/metadata/00001-commit.metadata.json',
            metadata: { ...minimalEmptyMetadata, 'last-sequence-number': 1, 'current-snapshot-id': 42 },
          }), { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/namespaces/analytics/tables/bad_table')) {
          return new Response(JSON.stringify({
            error: {
              code: 400,
              type: 'required_field_is_null',
              message: 'stage-create is a required field and cannot be null',
            },
          }), { status: 400 });
        }
        return new Response(JSON.stringify({ error: { code: 404, type: 'NoSuchTableException', message: 'not found' } }), { status: 404 });
      },
    });

    // Deduplicates concurrent /v1/config lookups on a shared client.
    await Promise.all([
      catalog.loadTable(['analytics'], 'missing_a'),
      catalog.loadTable(['analytics'], 'missing_b'),
    ]);
    expect(configCalls).toBe(1);

    // createTable sends stage-create=false, omits location, normalizes empty metadata, and reloads vended credentials.
    const created = await catalog.createTable({
      namespace: ['analytics'],
      name: 'events',
      schema: { type: 'struct', 'schema-id': 0, fields: [{ id: 1, name: 'id', required: true, type: 'string' }] },
      properties: { 'format-version': '2' },
    });
    const createCall = requests.find((req) => req.method === 'POST' && req.url.endsWith('/namespaces/analytics/tables'));
    expect(createCall?.delegation).toBe('vended-credentials');
    expect(createCall?.body).toEqual({
      name: 'events',
      schema: { type: 'struct', 'schema-id': 0, fields: [{ id: 1, name: 'id', required: true, type: 'string' }] },
      'stage-create': false,
      properties: { 'format-version': '2' },
    });
    expect(created.metadata.snapshots).toEqual([]);
    expect(created.metadata['snapshot-log']).toEqual([]);
    expect(created.metadata.refs).toEqual({});
    expect(created.metadata['last-sequence-number']).toBe(0);
    expect(created.metadata['current-snapshot-id']).toBe(-1);
    expect(created.storageCredentials?.accessKeyId).toBe('ASIAVENDEDKEY0000001');

    // commitTable succeeds and normalizes minimal CommitTableResponse cleanly.
    const committed = await catalog.commitTable(['analytics'], 'events', {
      requirements: [
        { type: 'assert-table-uuid', uuid: '11111111-2222-3333-4444-555555555555' },
        { type: 'assert-ref-snapshot-id', ref: 'main', 'snapshot-id': null },
      ],
      updates: [
        {
          action: 'add-snapshot',
          snapshot: {
            'snapshot-id': 42,
            'sequence-number': 1,
            'timestamp-ms': 1_765_647_001_000,
            'schema-id': 0,
            'manifest-list': 's3://managed-s3tables-bucket/warehouse/events/metadata/snap-42.avro',
            summary: { operation: 'append' },
          },
        },
        { action: 'set-snapshot-ref', 'ref-name': 'main', type: 'branch', 'snapshot-id': 42 },
      ],
    });
    expect(committed.metadata['current-snapshot-id']).toBe(42);
    expect(committed.metadata.snapshots).toEqual([]);

    // Non-2xx REST errors include sanitized Iceberg error type + message.
    await expect(catalog.commitTable(['analytics'], 'bad_table', { requirements: [], updates: [] }))
      .rejects.toThrow(/HTTP 400: required_field_is_null - stage-create is a required field and cannot be null/u);
  });

  it('preserves 64-bit Iceberg snapshot IDs beyond Number.MAX_SAFE_INTEGER and retries commit conflicts without re-uploading Parquet data files', async () => {
    const compactedSnapshotIdText = '4098420184287791681';
    const secondCompactedSnapshotIdText = '4098420184287791999';
    const tableUuid = '22222222-3333-4444-5555-666666666666';
    const tableLocation = 's3://managed-s3tables-bucket/warehouse/events';
    const remoteObjects = new Map<string, Uint8Array>();
    const commitRequestBodies: string[] = [];
    let currentSnapshotIdText = compactedSnapshotIdText;
    let lastSequenceNumber = 65;
    let commitAttempts = 0;

    const schemaJson = jsonSchemaToIcebergSchema(
      type({ id: 'string', score: 'number' }).toJsonSchema() as Readonly<Record<string, unknown>>,
      0,
    );

    const buildTableResponseText = () => `{
      "metadata-location": "${tableLocation}/metadata/000${lastSequenceNumber}.metadata.json",
      "metadata": {
        "format-version": 2,
        "table-uuid": "${tableUuid}",
        "location": "${tableLocation}",
        "last-sequence-number": ${lastSequenceNumber},
        "last-updated-ms": 1765674004107,
        "last-column-id": 2,
        "current-schema-id": 0,
        "schemas": [${JSON.stringify(schemaJson)}],
        "default-spec-id": 0,
        "partition-specs": [{ "spec-id": 0, "fields": [] }],
        "last-partition-id": 0,
        "current-snapshot-id": ${currentSnapshotIdText},
        "snapshots": [],
        "snapshot-log": [{ "timestamp-ms": 1765674004107, "snapshot-id": ${currentSnapshotIdText} }],
        "refs": { "main": { "snapshot-id": ${currentSnapshotIdText}, "type": "branch" } },
        "properties": {}
      }
    }`;

    const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/config')) {
        return new Response(JSON.stringify({ defaults: {}, overrides: { prefix: 'p' } }), { status: 200 });
      }
      if (url.endsWith('/namespaces/analytics')) {
        return new Response(JSON.stringify({ namespace: ['analytics'], properties: {} }), { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/namespaces/analytics/tables/events')) {
        return new Response(buildTableResponseText(), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (method === 'POST' && url.endsWith('/namespaces/analytics/tables/events')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '';
        commitRequestBodies.push(rawBody);
        commitAttempts += 1;
        // Verify exact 64-bit snapshot-id is transmitted verbatim (never float64-rounded to ...1600!).
        const expectedNeedle = `"snapshot-id":${currentSnapshotIdText}`;
        if (!rawBody.includes(expectedNeedle)) {
          return new Response(
            JSON.stringify({
              error: {
                code: 409,
                type: 'CommitFailedException',
                message: `Requirement failed: branch main has changed: expected id mismatch (wanted ${currentSnapshotIdText})`,
              },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          );
        }
        // Simulate concurrent AWS S3 Tables compaction winning on the first commit attempt.
        if (commitAttempts === 1) {
          currentSnapshotIdText = secondCompactedSnapshotIdText;
          lastSequenceNumber += 1;
          return new Response(
            JSON.stringify({
              error: {
                code: 409,
                type: 'CommitFailedException',
                message: `Requirement failed: branch main has changed: expected id ${compactedSnapshotIdText} != ${secondCompactedSnapshotIdText}`,
              },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          );
        }
        lastSequenceNumber += 1;
        return new Response(buildTableResponseText(), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ error: { code: 404, message: `unhandled ${method} ${url}` } }), { status: 404 });
    };

    const catalog = createIcebergRestCatalogClient({
      uri: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
      warehouse: 'arn:aws:s3tables:us-east-1:111122223333:bucket/neutral-lakehouse',
      fetch: mockFetch,
    });

    const remoteStorage = {
      async putObject(uri: string, bytes: Uint8Array) {
        if (remoteObjects.has(uri)) {
          throw new Error(`Iceberg S3 PUT ${uri} failed with HTTP 412: PreconditionFailed (If-None-Match).`);
        }
        remoteObjects.set(uri, new Uint8Array(bytes));
      },
      async getObject(uri: string) {
        const found = remoteObjects.get(uri);
        if (!found) throw new Error(`Iceberg S3 GET ${uri} failed with HTTP 404.`);
        return found;
      },
    };

    let writeDataFileCalls = 0;
    const engine = {
      kind: 'mock-remote',
      async writeDataFile(req: { readonly tableLocation: string; readonly rows: readonly object[] }): Promise<ApplicationIcebergDataFileSpec> {
        writeDataFileCalls += 1;
        const encoded = Buffer.from(JSON.stringify(req.rows), 'utf8');
        const digest = `sha256:${createHash('sha256').update(encoded).digest('hex')}` as const;
        const filePath = `${req.tableLocation}/data/part-${digest.slice(7)}-attempt${writeDataFileCalls}.parquet`;
        await remoteStorage.putObject(filePath, encoded);
        return {
          filePath,
          fileFormat: 'parquet',
          recordCount: req.rows.length,
          fileSizeInBytes: encoded.byteLength,
          digest,
        };
      },
      async executeQuery() {
        return { rows: [], hasMore: false, scannedBytes: 0, durationMs: 0, engine: 'mock-remote' };
      },
      async close() {},
    };

    const runtime = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'compaction-resilient-events',
      namespace: ['analytics'],
      table: 'events',
      schemaRevision: 'v1',
      schema: type({ id: 'string', score: 'number' }),
      cursorKey: 'compaction-test-cursor-key-00001',
      catalog,
      engine,
      remoteStorage,
    });

    const published = await runtime.append({
      frontier: 'batch-compaction-1',
      rows: [{ id: 'evt-1', score: 99 }],
    });
    expect(published.rowCount).toBe(1);
    // Parquet data file was written and uploaded ONCE, then reused across the 409 commit retry.
    expect(writeDataFileCalls).toBe(1);
    expect(commitAttempts).toBe(2);
    // Both commit attempts transmitted exact 64-bit snapshot IDs with zero float64 precision loss.
    expect(commitRequestBodies[0]).toContain(`"snapshot-id":${compactedSnapshotIdText}`);
    expect(commitRequestBodies[0]).toContain(`"parent-snapshot-id":${compactedSnapshotIdText}`);
    expect(commitRequestBodies[1]).toContain(`"snapshot-id":${secondCompactedSnapshotIdText}`);
    expect(commitRequestBodies[1]).toContain(`"parent-snapshot-id":${secondCompactedSnapshotIdText}`);
    await runtime.close();
  });

  it('deduplicates authority partitions, loads only the current snapshot at boot, bounds snapshotCache to 4 LRU entries, and self-heals legacy bloated partitions', async () => {
    interface MetricRow {
      readonly id: string;
      readonly bucket: string;
      readonly value: number;
    }

    const dir = await mkdtemp(join(tmpdir(), 'archimancy-iceberg-bounded-boot-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const tableLocation = 's3://test-bucket/tables/bounded-metrics';
    const objects = new Map<string, Uint8Array>();
    const getObjectCalls: string[] = [];
    const remoteStorage = {
      async putObject(location: string, bytes: Uint8Array) {
        objects.set(location, new Uint8Array(bytes));
      },
      async getObject(location: string) {
        getObjectCalls.push(location);
        const found = objects.get(location);
        if (!found) throw new Error(`Missing remote object ${location}`);
        return new Uint8Array(found);
      },
      async deleteObject(location: string) {
        objects.delete(location);
      },
    };

    const dataFilesByPath = new Map<string, readonly MetricRow[]>();
    const engine: Parameters<typeof createIcebergApplicationLakehouseRuntime<MetricRow>>[0]['engine'] = {
      kind: 'duckdb',
      async writeDataFile(request) {
        const serialized = JSON.stringify(request.rows);
        const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(`${request.frontier}:${serialized}`).digest('hex')}`;
        const filePath = `${request.tableLocation}/data/part-${digest.slice(7, 23)}.parquet`;
        dataFilesByPath.set(filePath, request.rows as readonly MetricRow[]);
        return {
          filePath,
          fileFormat: 'parquet',
          recordCount: request.rows.length,
          fileSizeInBytes: Buffer.byteLength(serialized, 'utf8'),
          digest,
          ...(request.partitions?.[0] ? { partition: request.partitions[0] } : {}),
        };
      },
      async executeQuery<T extends object>(request: {
        readonly dataFiles: readonly { readonly filePath: string }[];
        readonly offset: number;
        readonly limit: number;
      }) {
        const rows: T[] = [];
        for (const file of request.dataFiles) {
          const batch = dataFilesByPath.get(file.filePath) ?? [];
          for (const row of batch) rows.push(row as unknown as T);
        }
        const sliced = rows.slice(request.offset, request.offset + request.limit);
        return {
          engine: 'duckdb' as const,
          rows: sliced,
          hasMore: rows.length > request.offset + request.limit,
          scannedBytes: sliced.length * 32,
          durationMs: 1,
        };
      },
      async close() {},
    };

    const catalog = createLocalDirectoryIcebergCatalog({ root: dir });
    const rowSchema = type({ id: 'string', bucket: 'string', value: 'number' });
    const dataset = LakehouseDataset.named('bounded-metrics');

    const writer = await createIcebergApplicationLakehouseRuntime<MetricRow>({
      datasetId: 'bounded-metrics',
      namespace: ['analytics'],
      table: 'bounded_metrics',
      tableLocation,
      schemaRevision: 'v1',
      schema: rowSchema,
      cursorKey: 'bounded-metrics-cursor-key-000000001',
      catalog,
      engine,
      remoteStorage,
    });
    cleanups.push(() => writer.close());

    const publishedSnapshotIds: string[] = [];
    const partitionPool = [{ bucket: 'alpha' }, { bucket: 'beta' }, { bucket: 'gamma' }] as const;
    for (let batch = 0; batch < 105; batch += 1) {
      const rows: MetricRow[] = [];
      const partitions: Readonly<Record<string, string>>[] = [];
      for (let index = 0; index < 10; index += 1) {
        const partition = partitionPool[(batch + index) % partitionPool.length]!;
        rows.push({ id: `row-${batch}-${index}`, bucket: partition.bucket, value: batch * 10 + index });
        partitions.push(partition);
      }
      const manifest = await writer.append({
        frontier: `batch-${String(batch).padStart(4, '0')}`,
        rows,
        partitions,
      });
      publishedSnapshotIds.push(manifest.snapshotId);
    }

    // 1. 105 appends × 10 rows = 1,050 rows, yet authority.partitions stays O(unique partitions) = 3.
    const latestAuthority = await writer.current();
    expect(latestAuthority?.rowCount).toBe(1050);
    expect(latestAuthority?.partitions).toEqual([
      { bucket: 'alpha' },
      { bucket: 'beta' },
      { bucket: 'gamma' },
    ]);

    // 2. Fresh runtime boot against the 105-snapshot table loads strictly 1 snapshot (manifest-list + manifest + authority = 3 reads),
    // NOT all 105 historical snapshots (315 reads).
    getObjectCalls.length = 0;
    const reader = await createIcebergApplicationLakehouseRuntime<MetricRow>({
      datasetId: 'bounded-metrics',
      namespace: ['analytics'],
      table: 'bounded_metrics',
      tableLocation,
      schemaRevision: 'v1',
      schema: rowSchema,
      cursorKey: 'bounded-metrics-cursor-key-000000001',
      catalog,
      engine,
      remoteStorage,
    });
    cleanups.push(() => reader.close());
    expect(getObjectCalls).toHaveLength(3);

    // 3. current() and default latest-published query() hit the cached current snapshot with 0 additional metadata reads.
    getObjectCalls.length = 0;
    const currentFromReader = await reader.current();
    expect(currentFromReader?.snapshotId).toBe(publishedSnapshotIds.at(-1));
    const latestQuery = await reader.query({
      dataset,
      orderBy: (row) => [row.id.asc()],
      page: { size: 5 },
    });
    expect(latestQuery.rows).toHaveLength(5);
    expect(getObjectCalls).toHaveLength(0);

    // 4. Explicit historical time-travel queries exercise the bounded 4-entry LRU cache:
    // querying 5 distinct historical snapshots loads each once (5 * 3 = 15 reads);
    // the 4 most recent (s2..s5) stay cached (0 reads), while the oldest (s1) was evicted (+3 reads).
    const [s1, s2, s3, s4, s5] = publishedSnapshotIds.slice(0, 5) as [string, string, string, string, string];
    getObjectCalls.length = 0;
    for (const snap of [s1, s2, s3, s4, s5]) {
      const result = await reader.query({ dataset, snapshot: snap, orderBy: (row) => [row.id.asc()], page: { size: 2 } });
      expect(result.snapshot).toBe(snap);
    }
    expect(getObjectCalls).toHaveLength(15);

    getObjectCalls.length = 0;
    for (const snap of [s2, s3, s4, s5]) {
      const result = await reader.query({ dataset, snapshot: snap, orderBy: (row) => [row.id.asc()], page: { size: 2 } });
      expect(result.snapshot).toBe(snap);
    }
    expect(getObjectCalls).toHaveLength(0);

    getObjectCalls.length = 0;
    const evictedReload = await reader.query({ dataset, snapshot: s1, orderBy: (row) => [row.id.asc()], page: { size: 2 } });
    expect(evictedReload.snapshot).toBe(s1);
    expect(getObjectCalls).toHaveLength(3);

    // 5. Legacy bloated authority.partitions (500 duplicate entries persisted in S3) self-heals to unique tuples on the very next append.
    const stableJsonValue = (value: unknown): string => {
      if (value === null || typeof value !== 'object') return JSON.stringify(value);
      if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(',')}]`;
      return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableJsonValue(item)}`).join(',')}}`;
    };
    const tableBeforeHeal = await catalog.loadTable(['analytics'], 'bounded_metrics');
    const latestIcebergSnap = tableBeforeHeal?.metadata.snapshots.at(-1);
    const latestAuthorityLoc = latestIcebergSnap?.summary['archimancy.authorityLocation'];
    expect(latestAuthorityLoc).toBeTruthy();
    const rawLatestAuthority = JSON.parse(Buffer.from(objects.get(latestAuthorityLoc!)!).toString('utf8')) as Record<string, unknown>;
    const bloatedPartitions = Array.from({ length: 500 }, () => ({ bucket: 'alpha' }));
    const bloatedContent: Record<string, unknown> = { ...rawLatestAuthority, partitions: bloatedPartitions };
    delete bloatedContent.schemaVersion;
    delete bloatedContent.snapshotId;
    delete bloatedContent.digest;
    const bloatedDigest = `sha256:${createHash('sha256').update(stableJsonValue(bloatedContent)).digest('hex')}`;
    const bloatedManifest = {
      schemaVersion: 'archimancy.lakehouseManifest/v1alpha1',
      ...bloatedContent,
      snapshotId: `snapshot_${bloatedDigest.slice(7)}`,
      digest: bloatedDigest,
    };
    objects.set(latestAuthorityLoc!, Buffer.from(`${JSON.stringify(bloatedManifest)}\n`, 'utf8'));

    const healer = await createIcebergApplicationLakehouseRuntime<MetricRow>({
      datasetId: 'bounded-metrics',
      namespace: ['analytics'],
      table: 'bounded_metrics',
      tableLocation,
      schemaRevision: 'v1',
      schema: rowSchema,
      cursorKey: 'bounded-metrics-cursor-key-000000001',
      catalog,
      engine,
      remoteStorage,
    });
    cleanups.push(() => healer.close());
    expect((await healer.current())?.partitions).toHaveLength(500);

    const duplicateInputRows: MetricRow[] = Array.from({ length: 50 }, (_, index) => ({
      id: `dup-${index}`,
      bucket: index % 2 === 0 ? 'alpha' : 'delta',
      value: index,
    }));
    const duplicateInputPartitions = duplicateInputRows.map((row) => ({ bucket: row.bucket }));
    const healed = await healer.append({
      frontier: 'batch-self-heal',
      rows: duplicateInputRows,
      partitions: duplicateInputPartitions,
    });
    expect(healed.partitions).toEqual([
      { bucket: 'alpha' },
      { bucket: 'delta' },
    ]);
  }, 60_000);

  it('aborts stalled Iceberg S3 requests on requestTimeoutMs and caller AbortSignal', async () => {
    const hangingFetch: ApplicationIcebergFetch = (_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
    });

    const storage = createIcebergS3ObjectStorage({
      region: 'us-east-1',
      requestTimeoutMs: 40,
      credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
      fetch: hangingFetch,
    });

    await expect(storage.putObject('s3://demo-bucket/path/file.gz', new Uint8Array([1, 2, 3]), 'application/gzip'))
      .rejects.toThrow(/Iceberg S3 PUT .* timed out after 40ms/u);
    await expect(storage.getObject('s3://demo-bucket/path/file.gz'))
      .rejects.toThrow(/Iceberg S3 GET .* timed out after 40ms/u);
    await expect(storage.deleteObject?.('s3://demo-bucket/path/file.gz'))
      .rejects.toThrow(/Iceberg S3 DELETE .* timed out after 40ms/u);

    // Caller AbortSignal cancels promptly before the requestTimeoutMs expires.
    const slowTimeoutStorage = createIcebergS3ObjectStorage({
      region: 'us-east-1',
      requestTimeoutMs: 10_000,
      credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
      fetch: hangingFetch,
    });
    const caller = new AbortController();
    const cancelTimer = setTimeout(() => caller.abort(new Error('caller-cancelled')), 25);
    try {
      await expect(slowTimeoutStorage.putObject('s3://demo-bucket/path/file.gz', new Uint8Array([1]), 'application/gzip', undefined, caller.signal))
        .rejects.toThrow(/caller-cancelled/u);
    } finally {
      clearTimeout(cancelTimer);
    }

    // Response body stall after HTTP 200 headers also times out cleanly.
    const stallingBodyFetch: ApplicationIcebergFetch = async () => ({
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => {}),
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    }) as Response;
    const bodyStorage = createIcebergS3ObjectStorage({
      region: 'us-east-1',
      requestTimeoutMs: 40,
      credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
      fetch: stallingBodyFetch,
    });
    await expect(bodyStorage.getObject('s3://demo-bucket/path/stalled.bin'))
      .rejects.toThrow(/Iceberg S3 GET .* timed out after 40ms/u);

    // Already-aborted callerSignal fails fast with zero fetch invocations.
    let alreadyAbortedCalls = 0;
    const countingFetch: ApplicationIcebergFetch = async () => {
      alreadyAbortedCalls += 1;
      return new Response(new Uint8Array([1]), { status: 200 });
    };
    const alreadyAbortedStorage = createIcebergS3ObjectStorage({
      region: 'us-east-1',
      requestTimeoutMs: 10_000,
      credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
      fetch: countingFetch,
    });
    const preAborted = new AbortController();
    preAborted.abort(new Error('pre-aborted-caller'));
    await expect(alreadyAbortedStorage.getObject('s3://demo-bucket/path/file.gz', undefined, preAborted.signal))
      .rejects.toThrow(/pre-aborted-caller/u);
    expect(alreadyAbortedCalls).toBe(0);

    // Late rejections from fetchImpl or response body after timeout must NOT emit unhandledRejection.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const lateRejectFetch: ApplicationIcebergFetch = () => new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('late-fetch-rejection')), 60);
      });
      const lateFetchStorage = createIcebergS3ObjectStorage({
        region: 'us-east-1',
        requestTimeoutMs: 20,
        credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
        fetch: lateRejectFetch,
      });
      await expect(lateFetchStorage.putObject('s3://demo-bucket/path/late-fetch.gz', new Uint8Array([1]), 'application/gzip'))
        .rejects.toThrow(/Iceberg S3 PUT .* timed out after 20ms/u);

      let bodyCancelled = false;
      const lateBodyFetch: ApplicationIcebergFetch = async () => ({
        ok: true,
        status: 200,
        body: { cancel: async () => { bodyCancelled = true; } },
        text: () => new Promise<string>((_resolve, reject) => {
          setTimeout(() => reject(new Error('late-text-rejection')), 60);
        }),
        arrayBuffer: () => new Promise<ArrayBuffer>((_resolve, reject) => {
          setTimeout(() => reject(new Error('late-body-rejection')), 60);
        }),
      }) as unknown as Response;
      const lateBodyStorage = createIcebergS3ObjectStorage({
        region: 'us-east-1',
        requestTimeoutMs: 20,
        credentialsProvider: async () => ({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-example' }),
        fetch: lateBodyFetch,
      });
      await expect(lateBodyStorage.getObject('s3://demo-bucket/path/late-body.bin'))
        .rejects.toThrow(/Iceberg S3 GET .* timed out after 20ms/u);
      expect(bodyCancelled).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    // Invalid requestTimeoutMs values fail closed; values above Node timer max clamp safely.
    for (const invalid of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createIcebergS3ObjectStorage({ region: 'us-east-1', requestTimeoutMs: invalid }))
        .toThrow(/requestTimeoutMs must be a positive finite number/u);
    }
    expect(() => createIcebergS3ObjectStorage({ region: 'us-east-1', requestTimeoutMs: 9_999_999_999 }))
      .not.toThrow();
  });

  it('bounds stalled credential lookup inside requestTimeoutMs and caller AbortSignal without calling fetch', async () => {
    let fetchCalls = 0;
    const countingFetch: ApplicationIcebergFetch = async () => {
      fetchCalls += 1;
      return new Response(new Uint8Array([1]), { status: 200 });
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const stalledCredsStorage = createIcebergS3ObjectStorage({
        region: 'us-east-1',
        requestTimeoutMs: 30,
        credentialsProvider: () => new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('late-credential-rejection')), 70);
        }),
        fetch: countingFetch,
      });

      await expect(stalledCredsStorage.putObject('s3://demo-bucket/path/file.gz', new Uint8Array([1]), 'application/gzip'))
        .rejects.toThrow(/Iceberg S3 PUT .* timed out after .*credential resolution/u);
      await expect(stalledCredsStorage.getObject('s3://demo-bucket/path/file.gz'))
        .rejects.toThrow(/Iceberg S3 GET .* timed out after .*credential resolution/u);
      await expect(stalledCredsStorage.deleteObject?.('s3://demo-bucket/path/file.gz'))
        .rejects.toThrow(/Iceberg S3 DELETE .* timed out after .*credential resolution/u);
      expect(fetchCalls).toBe(0);

      // Caller AbortSignal cancels stalled credential lookup promptly.
      const caller = new AbortController();
      const slowCredsStorage = createIcebergS3ObjectStorage({
        region: 'us-east-1',
        requestTimeoutMs: 10_000,
        credentialsProvider: () => new Promise(() => {}),
        fetch: countingFetch,
      });
      const timer = setTimeout(() => caller.abort(new Error('creds-caller-cancelled')), 20);
      try {
        await expect(slowCredsStorage.getObject('s3://demo-bucket/path/file.gz', undefined, caller.signal))
          .rejects.toThrow(/creds-caller-cancelled/u);
      } finally {
        clearTimeout(timer);
      }
      expect(fetchCalls).toBe(0);

      // Allow late credential rejections to settle and verify zero unhandledRejection events.
      await new Promise((resolve) => setTimeout(resolve, 90));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('reports the configured requestTimeoutMs while enforcing the shared deadline across credentials and fetch', async () => {
    const delayedCredsStorage = createIcebergS3ObjectStorage({
      region: 'us-east-1',
      requestTimeoutMs: 40,
      credentialsProvider: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { accessKeyId: 'test-key', secretAccessKey: 'test-secret' };
      },
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true });
      }),
    });
    const started = Date.now();
    await expect(delayedCredsStorage.putObject('s3://demo-bucket/path/file.gz', new Uint8Array([1, 2, 3]), 'application/gzip'))
      .rejects.toThrow(/Iceberg S3 PUT .* timed out after 40ms\./u);
    expect(Date.now() - started).toBeLessThan(120);
  });
});
