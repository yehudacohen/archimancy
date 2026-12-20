// typecast-file-boundary: Neutral DuckDB Iceberg engine tests verify real Parquet I/O and dual-engine conformance.
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApplicationIcebergLimitError,
  applicationLakehouseConformanceRows,
  createIcebergApplicationLakehouseRuntime,
  createIcebergRestCatalogClient,
  createLocalDirectoryIcebergCatalog,
  createLocalIcebergRestCatalogServer,
  createPolarsIcebergLakehouseEngine,
  LakehouseDataset,
  runApplicationLakehouseConformance,
  type,
  type ApplicationIcebergPolarsEngineRequest,
  type ApplicationIcebergPolarsEngineResponse,
  type ApplicationLakehouseRowExpression,
} from '@archimancy/archimancy';
import {
  createIcebergS3ObjectStorage,
  createS3TablesIcebergRestCatalogClient,
  decodeIcebergV2ManifestAvro,
  decodeIcebergV2ManifestListAvro,
} from '@archimancy/archimancy/lakehouse-iceberg-runtime';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDuckDbIcebergApplicationLakehouseRuntime,
  createDuckDbIcebergLakehouseEngine,
} from '../src/iceberg-engine.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const ConformanceSchema = type({
  id: 'string',
  group: 'string',
  quantity: 'number',
  active: 'boolean',
  note: 'string | null',
});

describe('DuckDB Apache Iceberg Parquet engine', () => {
  it('writes real Parquet files via DuckDB over HTTP Iceberg REST, recovers on restart, and passes conformance with two injected engines on the same table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-iceberg-rest-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const server = await createLocalIcebergRestCatalogServer({ root, prefix: 'warehouse' });
    cleanups.push(() => server.close());

    const catalog = createIcebergRestCatalogClient({
      uri: server.uri,
      warehouse: 'local-iceberg-warehouse',
    });
    const Dataset = LakehouseDataset.named('columnar-metrics');

    const writer = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'columnar-metrics',
      namespace: ['metrics'],
      table: 'daily_observations',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'duckdb-iceberg-rest-cursor-key-0001',
      catalog,
      target: 'local',
    });
    const snap1 = await writer.append({
      frontier: 'event:1',
      rows: applicationLakehouseConformanceRows.slice(0, 2),
      partitions: [{ group: 'alpha' }, { group: 'alpha' }],
    });
    const snap2 = await writer.append({
      frontier: 'event:2',
      expectedSnapshot: snap1.snapshotId,
      rows: applicationLakehouseConformanceRows.slice(2),
    });
    expect(snap2.rowCount).toBe(4);
    expect(snap2.objects).toHaveLength(2);

    // Verify real Parquet files and real Iceberg v2 Avro manifest/manifest-list exist on disk with compact snapshot summary
    const loadedTable = await catalog.loadTable(['metrics'], 'daily_observations');
    expect(loadedTable?.metadata['format-version']).toBe(2);
    const latestIcebergSnap = loadedTable?.metadata.snapshots.at(-1);
    if (!latestIcebergSnap) throw new Error('Expected latest Iceberg snapshot.');
    expect(latestIcebergSnap.summary['archimancy.dataFiles']).toBeUndefined();
    expect(latestIcebergSnap.summary['archimancy.authority']).toBeUndefined();
    expect(latestIcebergSnap.summary['archimancy.authorityLocation']).toBeDefined();
    const manifestListBytes = new Uint8Array(await readFile(latestIcebergSnap['manifest-list']));
    const manifestListEntries = decodeIcebergV2ManifestListAvro(manifestListBytes);
    expect(manifestListEntries).toHaveLength(1);
    const firstManifest = manifestListEntries[0];
    if (!firstManifest) throw new Error('Expected manifest entry.');
    const manifestBytes = new Uint8Array(await readFile(firstManifest.manifestPath));
    const dataFiles = decodeIcebergV2ManifestAvro(manifestBytes)
      .filter((entry) => entry.status !== 2)
      .map((entry) => entry.dataFile);
    expect(dataFiles).toHaveLength(2);
    for (const file of dataFiles) {
      expect(file.fileFormat).toBe('parquet');
      expect(file.filePath.endsWith('.parquet')).toBe(true);
      const info = await stat(file.filePath);
      expect(info.size).toBeGreaterThan(0);
    }

    // Engine 1: DuckDB passes shared Lakehouse conformance suite
    const duckReport = await runApplicationLakehouseConformance(writer, Dataset);
    expect(duckReport.provider).toBe('iceberg');
    expect(duckReport.cases).toHaveLength(3);

    // Close writer and reopen a fresh DuckDB reader to verify durable restart recovery
    await writer.close();
    const reopened = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'columnar-metrics',
      namespace: ['metrics'],
      table: 'daily_observations',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'duckdb-iceberg-rest-cursor-key-0001',
      catalog,
      target: 'local',
    });
    cleanups.push(() => reopened.close());

    // Snapshot pinning: querying snap1 sees only the first 2 rows even after snap2 committed
    const pinned = await reopened.query({
      dataset: Dataset,
      snapshot: snap1.snapshotId,
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 10 },
      principalScope: 'reader-1',
    });
    expect(pinned.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(pinned.evidence?.engine).toBe('duckdb');

    // Engine 2: Inject a Polars-contract engine reading the EXACT SAME DuckDB-written Parquet files
    const parquetHelperEngine = await createDuckDbIcebergLakehouseEngine({ threads: 1 });
    cleanups.push(() => parquetHelperEngine.close?.() ?? Promise.resolve());
    const polarsEngine = createPolarsIcebergLakehouseEngine({
      runner: async (request: ApplicationIcebergPolarsEngineRequest): Promise<ApplicationIcebergPolarsEngineResponse> => {
        if (request.op !== 'query') throw new Error('unexpected write');
        const delegated = await parquetHelperEngine.executeQuery({
          datasetId: request.datasetId,
          snapshotId: request.snapshotId,
          schema: request.schema,
          dataFiles: request.dataFiles,
          compiled: request.compiled,
          offset: request.offset,
          limit: request.limit,
          ...(request.maximumScannedBytes !== undefined ? { maximumScannedBytes: request.maximumScannedBytes } : {}),
        });
        return {
          ok: true,
          rows: delegated.rows as readonly Readonly<Record<string, unknown>>[],
          hasMore: delegated.hasMore,
          scannedBytes: delegated.scannedBytes,
          durationMs: delegated.durationMs,
        };
      },
    });
    const polarsRuntime = await createIcebergApplicationLakehouseRuntime({
      datasetId: 'columnar-metrics',
      namespace: ['metrics'],
      table: 'daily_observations',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'duckdb-iceberg-rest-cursor-key-0001',
      catalog,
      engine: polarsEngine,
      target: 'kubernetes',
    });
    cleanups.push(() => polarsRuntime.close());

    const polarsReport = await runApplicationLakehouseConformance(polarsRuntime, Dataset);
    expect(polarsReport.provider).toBe('iceberg');
    expect(polarsReport.cases.map((c) => c.rowIds)).toEqual(duckReport.cases.map((c) => c.rowIds));

    const polarsSingle = await polarsRuntime.query({
      dataset: Dataset,
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      page: { size: 2 },
      principalScope: 'polars-reader',
    });
    expect(polarsSingle.evidence?.engine).toBe('polars');
    expect(polarsSingle.rows.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('supports local-directory Iceberg catalog for zero-server local dev and enforces scannedBytes limits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-iceberg-dir-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const catalog = createLocalDirectoryIcebergCatalog({ root });
    const Dataset = LakehouseDataset.named('local-history');

    const runtime = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'local-history',
      namespace: ['dev'],
      table: 'events',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'local-dir-iceberg-cursor-key-00001',
      catalog,
      maximumScannedBytes: 1,
    });
    cleanups.push(() => runtime.close());

    await runtime.append({
      frontier: 'event:dir-1',
      rows: applicationLakehouseConformanceRows,
    });

    await expect(runtime.query({
      dataset: Dataset,
      principalScope: 'local-dev',
    })).rejects.toBeInstanceOf(ApplicationIcebergLimitError);
  });

  it('physically splits multi-column partitions into separate Parquet files and supports exact partition purges', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-iceberg-purge-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const catalog = createLocalDirectoryIcebergCatalog({ root });
    const Dataset = LakehouseDataset.named('partitioned-history');

    const runtime = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'partitioned-history',
      namespace: ['analytics'],
      table: 'partitioned_rows',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'partition-purge-cursor-key-000001',
      catalog,
    });
    cleanups.push(() => runtime.close());

    // Single append batch spanning multiple multi-column partition tuples
    const snap = await runtime.append({
      frontier: 'event:multi-part-1',
      rows: applicationLakehouseConformanceRows,
      partitions: [
        { scope: 'public', day: '2026-11-01' },
        { scope: 'restricted', day: '2026-11-01' },
        { scope: 'public', day: '2026-11-02' },
        { scope: 'restricted', day: '2026-11-02' },
      ],
    });
    expect(snap.objects).toHaveLength(4);

    // Purge all partitions matching scope=restricted with physical Parquet deletion authorized
    const purge = await runtime.purgePartitions({
      frontier: 'purge:restricted-withdrawal',
      match: { scope: 'restricted' },
      forceDeleteUnretainedData: true,
    });
    expect(purge.removedFiles).toBe(2);
    expect(purge.removedRows).toBe(2);
    expect(purge.physicallyDeletedFiles).toBe(2);
    expect(purge.manifest.rowCount).toBe(2);

    const remaining = await runtime.query({
      dataset: Dataset,
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      principalScope: 'audit',
    });
    expect(remaining.rows.map((row) => row.id)).toEqual(['a', 'c']);
  });

  it('pushes in, notIn, array contains/containsAny, and distinctBy ROW_NUMBER deduplication into DuckDB Parquet scans', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-iceberg-query-dsl-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const catalog = createLocalDirectoryIcebergCatalog({ root });
    const Dataset = LakehouseDataset.named('observations-history');
    const ObservationSchema = type({
      eventId: 'string',
      subjectId: 'string',
      category: 'string',
      observedAt: 'string',
      score: 'number',
      tags: 'string[]',
    });
    type ObservationRow = typeof ObservationSchema.infer;

    const runtime = await createDuckDbIcebergApplicationLakehouseRuntime<ObservationRow>({
      datasetId: 'observations-history',
      namespace: ['analytics'],
      table: 'observations',
      schemaRevision: 'v1',
      schema: ObservationSchema,
      cursorKey: 'query-dsl-iceberg-cursor-key-0001',
      catalog,
    });
    cleanups.push(() => runtime.close());

    await runtime.append({
      frontier: 'event:obs-batch-1',
      rows: [
        { eventId: 'e1', subjectId: 's1', category: 'alpha', observedAt: '2026-11-01T00:00:00Z', score: 10, tags: ['featured', 'v1'] },
        { eventId: 'e2', subjectId: 's1', category: 'alpha', observedAt: '2026-11-02T00:00:00Z', score: 25, tags: ['featured', 'v2'] },
        { eventId: 'e3', subjectId: 's2', category: 'beta', observedAt: '2026-11-01T12:00:00Z', score: 30, tags: ['archive'] },
        { eventId: 'e4', subjectId: 's3', category: 'gamma', observedAt: '2026-11-03T00:00:00Z', score: 15, tags: ['featured', 'verified'] },
      ],
    });

    const filtered = await runtime.query({
      dataset: Dataset,
      where: (row) => row.category.in(['alpha', 'gamma']).and(row.category.notIn(['beta'])).and(row.tags.contains('featured')),
      distinctBy: {
        partitionBy: (row) => [row.subjectId],
        orderBy: (row) => [row.observedAt.desc()],
      },
      orderBy: (row) => [row.score.desc()],
      principalScope: 'public',
    });
    expect(filtered.rows.map((row) => ({ eventId: row.eventId, subjectId: row.subjectId, score: row.score }))).toEqual([
      { eventId: 'e2', subjectId: 's1', score: 25 },
      { eventId: 'e4', subjectId: 's3', score: 15 },
    ]);

    const anyTag = await runtime.query({
      dataset: Dataset,
      where: (row) => row.tags.containsAny(['archive', 'verified']),
      orderBy: (row) => [row.eventId.asc()],
      principalScope: 'public',
    });
    expect(anyTag.rows.map((row) => row.eventId)).toEqual(['e3', 'e4']);
  });

  it('supports atomic row-level deleteRows partition-rewrite compaction without collateral deletion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-iceberg-delete-rows-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const catalog = createLocalDirectoryIcebergCatalog({ root });
    const Dataset = LakehouseDataset.named('rights-scoped-history');
    const RowSchema = type({
      eventId: 'string',
      subjectId: 'string',
      amount: 'number',
    });
    type ScopedRow = typeof RowSchema.infer;

    const runtime = await createDuckDbIcebergApplicationLakehouseRuntime<ScopedRow>({
      datasetId: 'rights-scoped-history',
      namespace: ['analytics'],
      table: 'scoped_events',
      schemaRevision: 'v1',
      schema: RowSchema,
      cursorKey: 'delete-rows-iceberg-cursor-key-01',
      catalog,
    });
    cleanups.push(() => runtime.close());

    const first = await runtime.append({
      frontier: 'event:ingest-1',
      rows: [
        { eventId: 'evt-keep-1', subjectId: 's1', amount: 100 },
        { eventId: 'evt-revoke-2', subjectId: 's1', amount: 200 },
        { eventId: 'evt-keep-3', subjectId: 's2', amount: 300 },
      ],
      partitions: [
        { bucket: 'b1' },
        { bucket: 'b1' },
        { bucket: 'b2' },
      ],
    });
    expect(first.objects).toHaveLength(2);

    // Stale CAS expectedSnapshot is refused
    await expect(runtime.deleteRows({
      frontier: 'delete:stale',
      where: (row) => row.eventId.eq('evt-revoke-2'),
      expectedSnapshot: 'snapshot_stale',
    })).rejects.toThrow('Lakehouse row delete conflict');

    // Delete only evt-revoke-2 inside bucket=b1, preserving evt-keep-1 in b1 and leaving b2 untouched
    const deleted = await runtime.deleteRows({
      frontier: 'delete:evt-revoke-2',
      where: (row) => row.eventId.eq('evt-revoke-2'),
      partitionMatch: { bucket: 'b1' },
      expectedSnapshot: first.snapshotId,
      forceDeleteUnretainedData: true,
    });
    expect(deleted.inspectedFiles).toBe(1);
    expect(deleted.rewrittenFiles).toBe(1);
    expect(deleted.removedFiles).toBe(1);
    expect(deleted.removedRows).toBe(1);
    expect(deleted.retainedRows).toBe(2);
    expect(deleted.physicallyDeletedFiles).toBe(1);
    expect(deleted.manifest.rowCount).toBe(2);

    // Replaying the same frontier is idempotent
    const replay = await runtime.deleteRows({
      frontier: 'delete:evt-revoke-2',
      where: (row) => row.eventId.eq('evt-revoke-2'),
      partitionMatch: { bucket: 'b1' },
    });
    expect(replay.manifest.snapshotId).toBe(deleted.manifest.snapshotId);
    expect(replay.removedRows).toBe(0);

    const remaining = await runtime.query({
      dataset: Dataset,
      orderBy: (row) => [row.eventId.asc()],
      principalScope: 'audit',
    });
    expect(remaining.rows.map((row) => row.eventId)).toEqual(['evt-keep-1', 'evt-keep-3']);
  });

  it('writes, queries, and deletes real ZSTD Parquet files on remote s3:// locations using S3 Tables vended credentials', async () => {
    const s3Objects = new Map<string, Uint8Array>();
    const s3Calls: Array<{ readonly method: string; readonly url: string; readonly token?: string }> = [];
    const tableLocation = 's3://managed-s3t-bucket-9999--table-s3/warehouse/metrics';
    let currentMetadata: Record<string, unknown> | undefined;

    const catalogFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/config')) return new Response(JSON.stringify({ overrides: { prefix: 's3t' } }), { status: 200 });
      if (url.endsWith('/namespaces/analytics')) return new Response(JSON.stringify({ namespace: ['analytics'], properties: {} }), { status: 200 });
      if (method === 'GET' && url.endsWith('/namespaces/analytics/tables/remote_metrics')) {
        if (!currentMetadata) return new Response(JSON.stringify({ error: { message: 'missing', code: 404 } }), { status: 404 });
        return new Response(JSON.stringify({
          'metadata-location': `${tableLocation}/metadata/v1.metadata.json`,
          metadata: currentMetadata,
          config: {
            's3.access-key-id': 'ASIAVENDEDDUCKDB0001',
            's3.secret-access-key': 'vended-duckdb-secret-key',
            's3.session-token': 'vended-duckdb-session-token',
            'client.region': 'us-east-1',
          },
        }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/namespaces/analytics/tables')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { schema: unknown; properties?: Record<string, string> };
        currentMetadata = {
          'format-version': 2,
          'table-uuid': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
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
          config: {
            's3.access-key-id': 'ASIAVENDEDDUCKDB0001',
            's3.secret-access-key': 'vended-duckdb-secret-key',
            's3.session-token': 'vended-duckdb-session-token',
            'client.region': 'us-east-1',
          },
        }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/namespaces/analytics/tables/remote_metrics')) {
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
      const token = headers['x-amz-security-token'];
      s3Calls.push({ method, url, ...(token === undefined ? {} : { token }) });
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
        accessKeyId: 'ASIAPODID00000000001',
        secretAccessKey: 'pod-secret',
        sessionToken: 'pod-token',
      }),
      fetch: catalogFetch,
    });
    const remoteStorage = createIcebergS3ObjectStorage({ region: 'us-east-1', fetch: s3Fetch });
    const Dataset = LakehouseDataset.named('remote-metrics');

    const writer = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'remote-metrics',
      namespace: ['analytics'],
      table: 'remote_metrics',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'remote-s3-duckdb-cursor-key-00001',
      catalog,
      remoteStorage,
      engineOptions: { threads: 1, region: 'us-east-1', useHttpfs: true },
    });
    cleanups.push(() => writer.close());

    await writer.append({
      frontier: 'remote-batch-1',
      rows: applicationLakehouseConformanceRows,
    });

    // Verify real Parquet bytes (PAR1 magic header) were uploaded to s3:// using vended credentials
    const uploadedParquet = [...s3Objects.entries()].find(([url]) => url.endsWith('.parquet'));
    if (!uploadedParquet) throw new Error('Expected uploaded Parquet object.');
    expect(Buffer.from(uploadedParquet[1].subarray(0, 4)).toString('ascii')).toBe('PAR1');
    expect(s3Calls.some((call) => call.method === 'PUT' && call.url.endsWith('.parquet') && call.token === 'vended-duckdb-session-token')).toBe(true);

    // Reopen fresh DuckDB reader over remote s3:// Parquet + Avro manifests using vended credentials
    const reader = await createDuckDbIcebergApplicationLakehouseRuntime({
      datasetId: 'remote-metrics',
      namespace: ['analytics'],
      table: 'remote_metrics',
      schemaRevision: 'v1',
      schema: ConformanceSchema,
      cursorKey: 'remote-s3-duckdb-cursor-key-00001',
      catalog,
      remoteStorage,
      engineOptions: { threads: 1, region: 'us-east-1', useHttpfs: true },
    });
    cleanups.push(() => reader.close());

    const queried = await reader.query({
      dataset: Dataset,
      where: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => row.active.eq(true),
      orderBy: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => [row.id.asc()],
      principalScope: 'remote-reader',
    });
    expect(queried.rows.map((row) => row.id)).toEqual(['a', 'c', 'd']);
    expect(s3Calls.some((call) => call.method === 'GET' && call.url.endsWith('.parquet') && call.token === 'vended-duckdb-session-token')).toBe(true);

    // Deleting rows with forceDeleteUnretainedData physically deletes the obsolete s3:// Parquet object via vended creds
    const deleted = await writer.deleteRows({
      frontier: 'remote-delete-1',
      where: (row: ApplicationLakehouseRowExpression<(typeof applicationLakehouseConformanceRows)[number]>) => row.id.eq('b'),
      forceDeleteUnretainedData: true,
    });
    expect(deleted.removedRows).toBe(1);
    expect(deleted.physicallyDeletedFiles).toBe(1);
    expect(s3Calls.some((call) => call.method === 'DELETE' && call.url.endsWith('.parquet') && call.token === 'vended-duckdb-session-token')).toBe(true);
  });

  it('writes unique per-attempt Parquet object keys so retrying an uncommitted batch never triggers S3 412 PreconditionFailed', async () => {
    const writtenObjects = new Map<string, Uint8Array>();
    const engine = await createDuckDbIcebergLakehouseEngine({
      threads: 1,
      writeRemoteParquet: async (uri, bytes) => {
        if (writtenObjects.has(uri)) {
          throw new Error(`Iceberg S3 PUT ${uri} failed with HTTP 412: PreconditionFailed (If-None-Match).`);
        }
        writtenObjects.set(uri, new Uint8Array(bytes));
      },
    });
    cleanups.push(async () => { await engine.close?.(); });

    const row = applicationLakehouseConformanceRows[0]!;
    const schemaJson = ConformanceSchema.toJsonSchema() as Readonly<Record<string, unknown>>;
    const first = await engine.writeDataFile({
      datasetId: 'retry-safe-metrics',
      tableLocation: 's3://managed-table-bucket/warehouse/retry_metrics',
      schema: schemaJson,
      snapshotId: 'pending_batch-1',
      frontier: 'batch-1',
      rows: [row],
      rowIdentities: ['sha256:row-1'],
    });
    const second = await engine.writeDataFile({
      datasetId: 'retry-safe-metrics',
      tableLocation: 's3://managed-table-bucket/warehouse/retry_metrics',
      schema: schemaJson,
      snapshotId: 'pending_batch-1',
      frontier: 'batch-1',
      rows: [row],
      rowIdentities: ['sha256:row-1'],
    });

    expect(first.filePath).not.toBe(second.filePath);
    expect(first.filePath).toMatch(/\/data\/part-[0-9a-f]{64}-[0-9a-f]{12}\.parquet$/u);
    expect(second.filePath).toMatch(/\/data\/part-[0-9a-f]{64}-[0-9a-f]{12}\.parquet$/u);
    expect(writtenObjects.size).toBe(2);
  });
});
