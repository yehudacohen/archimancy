// typecast-file-boundary: PostgreSQL stream doubles return untyped rows that the production runtime must validate.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, createPostgresApplicationCatalogStream, createPostgresApplicationStream, enforcePostgresApplicationStreamRetention } from '@archimancy/archimancy';
import { event, stream, type } from '@archimancy/archimancy/dsl';
import { createApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import pgDriver from 'postgres';
import { describe, expect, test, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationRequestContextValues } from '../src/command-principal.js';

describe('PostgreSQL replayable application stream', () => {
  test('reads a pinned catalog selection and advances across filtered facts', async () => {
    const application = app('catalog-runtime');
    application.database.postgres('catalog', { schema: {} });
    const Published = event('posts.catalog-published.v1', { payload: type({ postId: 'string', visible: 'boolean' }) });
    const selection = application.events.of(Published).where((fact) => fact.detail.visible);
    const unsafe = vi.fn(async (query: string) => floorOnly(query)
      ? [{ retention_floor: 0 }]
      : query.includes('SELECT events.id')
        ? [
            { id: 'hidden', sequence: 11, contract_name: 'posts.catalog-published', contract_version: 'v1', partition_key: 'post-1', recorded_at: '2026-08-30T00:00:00.000Z', payload: { postId: 'post-1', visible: false } },
            { id: 'visible', sequence: 12, contract_name: 'posts.catalog-published', contract_version: 'v1', partition_key: 'post-2', recorded_at: '2026-08-30T00:00:01.000Z', payload: { postId: 'post-2', visible: true } },
          ]
        : []);
    const source = createPostgresApplicationCatalogStream({
      stream: selection,
      sql: transactionalSql(unsafe),
      principal: { id: 'archimancy:processor:audit' },
      internalConsumer: { kind: 'processor', name: 'audit' },
    });

    await expect(source.read(0, 10)).resolves.toMatchObject({
      items: [{
        id: 'visible',
        sequence: 12,
        payload: {
          id: 'visible',
          contract: { id: 'posts.catalog-published.v1', name: 'posts.catalog-published', version: 'v1' },
          source: { kind: 'event', id: 'posts.catalog-published.v1' },
          detail: { postId: 'post-2', visible: true },
        },
      }],
      nextSequence: 12,
      exhausted: true,
    });
    expect(unsafe).toHaveBeenCalledWith(expect.stringContaining('jsonb_to_recordset($1::text::jsonb)'), expect.any(Array));
  });

  test('intersects public catalog delivery with every selected source policy', async () => {
    const application = app('catalog-runtime-authority');
    const database = application.database.postgres('catalog', { schema: {} });
    const Public = event('posts.public-fact.v1', {
      payload: type({ postId: 'string' }),
    });
    const Private = event('posts.private-fact.v1', {
      payload: type({ postId: 'string' }),
    });
    application.stream(Public, {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: ({ postId }) => postId,
      authorize: ({ principal }) => principal.id === 'reader',
    });
    application.stream(Private, {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: ({ postId }) => postId,
      authorize: () => false,
    });
    const selection = application.events.of(Public, Private);
    const unsafe = vi.fn(async (query: string, _parameters?: readonly unknown[]) => floorOnly(query)
      ? [{ retention_floor: 0 }]
      : query.includes('SELECT events.id')
        ? [{
            id: 'public',
            sequence: 21,
            contract_name: 'posts.public-fact',
            contract_version: 'v1',
            partition_key: 'post-1',
            recorded_at: '2026-08-30T00:00:00.000Z',
            payload: { postId: 'post-1' },
          }]
        : []);
    const source = createPostgresApplicationCatalogStream({
      stream: selection,
      sql: transactionalSql(unsafe),
      principal: testApplicationPrincipal('reader'),
    });

    await expect(source.read(0, 10)).resolves.toMatchObject({
      items: [{
        id: 'public',
        payload: {
          contract: { id: 'posts.public-fact.v1' },
          detail: { postId: 'post-1' },
        },
      }],
      nextSequence: 21,
    });
    const selectedContracts = unsafe.mock.calls
      .flatMap(([_query, parameters]) => Array.isArray(parameters) ? parameters : [])
      .find((parameter) => typeof parameter === 'string' && parameter.includes('posts.public-fact'));
    expect(selectedContracts).toContain('posts.public-fact');
    expect(selectedContracts).not.toContain('posts.private-fact');

    const deniedUnsafe = vi.fn();
    const denied = createPostgresApplicationCatalogStream({
      stream: selection,
      sql: transactionalSql(deniedUnsafe),
      principal: testApplicationPrincipal('other'),
    });
    await expect(denied.read(0, 10)).resolves.toEqual({
      items: [],
      nextSequence: 0,
      exhausted: true,
      retentionFloor: 0,
    });
    expect(deniedUnsafe).not.toHaveBeenCalled();
  });

  test('reads a bounded, context-scoped, schema-validated outbox page', async () => {
    const catalog = app('stream-runtime');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.changed.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: (payload) => payload.cardId, authorize: ({ principal }) => principal.id === 'allowed' });
    const unsafe = vi.fn(async (query: string, ..._args: unknown[]) => floorOnly(query)
      ? [{ retention_floor: 0 }]
      : [{ id: 'event-1', sequence: 7, partition_key: 'card-1', recorded_at: new Date('2026-07-15T00:00:00Z'), context_digest: 'opaque-digest', payload: { cardId: 'card-1' } }]);
    const source = createPostgresApplicationStream({ stream: binding, sql: transactionalSql(unsafe), principal: testApplicationPrincipal('allowed'), contextDigest: 'opaque-digest' });
    await expect(source.read(5, 10)).resolves.toEqual({ items: [{ id: 'event-1', stream: { name: 'cards.changed', version: 'v1' }, sequence: 7, partitionKey: 'card-1', recordedAt: '2026-07-15T00:00:00.000Z', contextDigest: 'opaque-digest', payload: { cardId: 'card-1' } }], nextSequence: 7, exhausted: true, retentionFloor: 0 });
    expect(unsafe).toHaveBeenCalledWith(expect.stringContaining('set_config'), ['lock_timeout', '5000ms']);
    expect(unsafe).toHaveBeenCalledWith(expect.stringContaining('context_digest = $5'), ['cards.changed', 'v1', 5, 11, 'opaque-digest']);
    expect(unsafe).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock_shared'), ['archimancy:public-stream-commit:v1:cards.changed:v1']);
    expect(unsafe.mock.calls.find(([query]) => String(query).includes('SELECT id'))?.[0]).not.toContain(', envelope');
  });

  test('normalizes canonical JSON text returned for framework-authored JSONB rows', async () => {
    const catalog = app('stream-runtime-json-text');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.json-text.v1', {
      payload: type({ cardId: 'string' }),
    });
    const binding = catalog.stream(Changed, {
      database,
      retention: { maxAgeSeconds: 3600 },
      partitionBy: (payload) => payload.cardId,
      authorize: () => true,
    });
    const unsafe = vi.fn(async (query: string) =>
      floorOnly(query)
        ? [{ retention_floor: 0 }]
        : [{
            id: 'event-json-text',
            sequence: 8,
            partition_key: 'card-json-text',
            recorded_at: '2026-07-15T00:00:00.000Z',
            context_digest: 'opaque-digest',
            payload: JSON.stringify({ cardId: 'card-json-text' }),
          }]);
    const source = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(unsafe),
      principal: testApplicationPrincipal('allowed'),
      contextDigest: 'opaque-digest',
    });

    await expect(source.read(0, 10)).resolves.toMatchObject({
      items: [{ payload: { cardId: 'card-json-text' } }],
    });
  });

  test('hydrates admitted identity only for explicitly internal processor reads', async () => {
    const catalog = app('stream-runtime-internal-context');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.internal-changed.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: (payload) => payload.cardId, authorize: () => true });
    const values = applicationRequestContextValues(
      testApplicationPrincipal('author-1', { authorityRevision: 'authz-v3', trustedContext: { tenantId: 'tenant-1' } }),
      'authz-v3',
      { tenantId: 'tenant-1' },
    );
    const changeScopes = {
      global: 'a'.repeat(64),
      'context:tenantId': 'b'.repeat(64),
    };
    const unsafe = vi.fn(async (query: string, ..._args: unknown[]) => floorOnly(query)
      ? [{ retention_floor: 0 }]
      : [{
          id: 'event-internal-1', sequence: 1, partition_key: 'card-1', recorded_at: '2026-07-15T00:00:00.000Z',
          context_digest: 'internal-digest', payload: { cardId: 'card-1' },
          envelope: {
            trustedContext: {
              values,
              digest: 'c'.repeat(64),
              changeScopes,
            },
          },
        }]);
    const source = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(unsafe),
      principal: testApplicationPrincipal('archimancy:processor:cards'),
      includeTrustedContext: true,
    });

    await expect(source.read(0, 10)).resolves.toMatchObject({
      items: [{
        principal: expect.objectContaining({ id: 'author-1', authorityRevision: 'authz-v3' }),
        trustedContext: { tenantId: 'tenant-1' },
        changeScopes,
      }],
    });
    expect(unsafe.mock.calls.find(([query]) => String(query).includes('SELECT id'))?.[0]).toContain(', envelope');
  });

  test('restores a valid producer carrier only for internal consumers and drops invalid telemetry without affecting delivery', async () => {
    const catalog = app('stream-runtime-telemetry');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.telemetry.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, {
      database,
      retention: { maxAgeSeconds: 3600 },
      partitionBy: (payload) => payload.cardId,
      authorize: () => true,
    });
    const producer = createApplicationTelemetryEnvelopeV1({
      traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
      identity: {
        application: 'stream-runtime-telemetry',
        environment: 'test',
        target: 'local',
        operation: 'cards.create',
        execution: 'model:card-1',
        attempt: 1,
      },
    });
    let telemetry: unknown = producer;
    const unsafe = vi.fn(async (query: string) => floorOnly(query)
      ? [{ retention_floor: 0 }]
      : [{
          id: 'event-telemetry',
          sequence: 1,
          partition_key: 'card-1',
          recorded_at: '2026-07-15T00:00:00.000Z',
          context_digest: 'internal-digest',
          payload: { cardId: 'card-1' },
          envelope: { telemetry },
        }]);
    const internal = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(unsafe),
      principal: { id: 'archimancy:processor:cards' },
      includeTrustedContext: true,
      internalConsumer: { kind: 'processor', name: 'cards' },
    });

    await expect(internal.read(0, 10)).resolves.toMatchObject({
      items: [{ telemetry: producer }],
    });
    telemetry = { ...producer, traceparent: 'invalid' };
    await expect(internal.read(0, 10)).resolves.toMatchObject({
      items: [{ id: 'event-telemetry', payload: { cardId: 'card-1' } }],
    });
    expect((await internal.read(0, 10)).items[0]).not.toHaveProperty('telemetry');

    const publicSource = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(unsafe),
      principal: testApplicationPrincipal('allowed'),
    });
    telemetry = producer;
    expect((await publicSource.read(0, 10)).items[0]).not.toHaveProperty('telemetry');
  });

  test('fails authorization before touching PostgreSQL', async () => {
    const catalog = app('stream-denied');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.changed.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: (payload) => payload.cardId, authorize: () => false });
    const unsafe = vi.fn();
    const source = createPostgresApplicationStream({ stream: binding, sql: transactionalSql(unsafe), principal: testApplicationPrincipal('denied') });
    await expect(source.read(0, 10)).rejects.toMatchObject({ code: 'ARCHIMANCY_STREAM_FORBIDDEN' });
    expect(unsafe).not.toHaveBeenCalled();
  });

  test('grants only the compiler-declared internal consumer identity', async () => {
    const catalog = app('stream-internal-authority');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.internal.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: (payload) => payload.cardId, authorize: () => false });
    const unsafe = vi.fn(async (query: string) => floorOnly(query) ? [{ retention_floor: 0 }] : []);
    const allowed = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(unsafe),
      principal: { id: 'archimancy:processor:timeline' },
      internalConsumer: { kind: 'processor', name: 'timeline' },
    });
    await expect(allowed.read(0, 10)).resolves.toMatchObject({ items: [], exhausted: true });

    const deniedUnsafe = vi.fn();
    const denied = createPostgresApplicationStream({
      stream: binding,
      sql: transactionalSql(deniedUnsafe),
      principal: { id: 'archimancy:processor:other' },
      internalConsumer: { kind: 'processor', name: 'timeline' },
    });
    await expect(denied.read(0, 10)).rejects.toMatchObject({ code: 'ARCHIMANCY_STREAM_FORBIDDEN' });
    expect(deniedUnsafe).not.toHaveBeenCalled();
  });

  test('records durable global and context deletion watermarks instead of inferring a floor from global sequence allocation', async () => {
    const catalog = app('stream-retention-watermark');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.retained.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3_600, maxMessages: 500 }, partitionBy: (payload) => payload.cardId, authorize: () => true });
    const unsafe = vi.fn(async (_query: string, _parameters: readonly unknown[]) => [{ id: 'deleted-1' }, { id: 'deleted-2' }]);

    await expect(enforcePostgresApplicationStreamRetention({
      stream: binding,
      sql: transactionalSql(unsafe),
      now: new Date('2026-07-15T12:00:00.000Z'),
      batchSize: 25,
    })).resolves.toEqual({ deleted: 2 });

    expect(unsafe).toHaveBeenCalledTimes(3);
    expect(unsafe.mock.calls[0]?.[0]).toContain('pg_try_advisory_xact_lock');
    expect(unsafe.mock.calls[0]?.[1]).toEqual(['archimancy:public-stream-retention:v1:cards.retained:v1']);
    expect(unsafe.mock.calls[1]?.[0]).toContain('AS span');
    expect(unsafe.mock.calls[2]?.[0]).toContain('archimancy_public_stream_retention_floors');
    expect(unsafe.mock.calls[2]?.[0]).toContain("SELECT $1, $2, '', max(sequence)");
    expect(unsafe.mock.calls[2]?.[0]).toContain('GROUP BY context_digest');
    // The double reports no sequence span, so nothing is over the cap and no excess cutoff is passed.
    expect(unsafe.mock.calls[2]?.[1]).toEqual(['cards.retained', 'v1', '2026-07-15T12:00:00.000Z', 3_600, null, 25]);
  });

  test('skips retention trimming without blocking when another retention runner holds the stream retention key', async () => {
    const catalog = app('stream-retention-contended');
    const database = catalog.database.postgres('catalog', { schema: {} });
    const Changed = stream('cards.contended.v1', { payload: type({ cardId: 'string' }) });
    const binding = catalog.stream(Changed, { database, retention: { maxAgeSeconds: 3_600 }, partitionBy: (payload) => payload.cardId, authorize: () => true });
    const unsafe = vi.fn(async (query: string) => query.includes('pg_try_advisory_xact_lock') ? [{ acquired: false }] : [{ id: 'should-not-run' }]);

    await expect(enforcePostgresApplicationStreamRetention({
      stream: binding,
      sql: transactionalSql(unsafe),
      now: new Date('2026-07-15T12:00:00.000Z'),
    })).resolves.toEqual({ deleted: 0 });
    expect(unsafe).toHaveBeenCalledTimes(1);
    expect(unsafe.mock.calls[0]?.[0]).toContain('pg_try_advisory_xact_lock');
  });

  const hasLocalPostgres =
    spawnSync('which', ['initdb'], { stdio: 'ignore' }).status === 0
    && spawnSync('which', ['pg_ctl'], { stdio: 'ignore' }).status === 0;

  test.runIf(hasLocalPostgres)('reads catalog stream pages over real postgres.js and PostgreSQL 17 without OID 3802 non-array errors', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-stream-jsonb-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let sql: ReturnType<typeof pgDriver> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      sql = pgDriver(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 2, prepare: false, onnotice: () => {} });
      await sql.unsafe(`
        CREATE TABLE archimancy_public_stream_events (
          id text PRIMARY KEY,
          sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
          contract_name text NOT NULL,
          contract_version text NOT NULL,
          partition_key text NOT NULL,
          envelope jsonb NOT NULL,
          payload jsonb NOT NULL,
          context_digest text,
          recorded_at timestamptz NOT NULL
        );
        CREATE TABLE archimancy_public_stream_retention_floors (
          contract_name text NOT NULL,
          contract_version text NOT NULL,
          context_digest text NOT NULL,
          deleted_through bigint NOT NULL CHECK (deleted_through >= 0),
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (contract_name, contract_version, context_digest)
        );
      `);
      await sql.unsafe(
        `INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
         VALUES ($1, $2, $3, $4, ($5::text)::jsonb, ($6::text)::jsonb, $7, $8::timestamptz),
                ($9, $2, $3, $10, ($11::text)::jsonb, ($12::text)::jsonb, $7, $13::timestamptz)`,
        [
          'evt-hidden', 'items.updated', 'v1', 'item-1', '{}', JSON.stringify({ itemId: 'item-1', visible: false }), '', '2026-09-01T00:00:00.000Z',
          'evt-visible', 'item-2', '{}', JSON.stringify({ itemId: 'item-2', visible: true }), '2026-09-01T00:00:01.000Z',
        ],
      );
      await sql.unsafe(
        `INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through)
         VALUES ($1, $2, $3, $4)`,
        ['items.updated', 'v1', '', 0],
      );

      // Verify jsonb_to_recordset($1::text::jsonb) directly under postgres.js with JSON.stringify input.
      const decoded = await sql.unsafe(
        `SELECT name, version FROM jsonb_to_recordset($1::text::jsonb) AS selected(name text, version text)`,
        [JSON.stringify([{ name: 'items.updated', version: 'v1' }])],
      );
      expect(decoded).toEqual([{ name: 'items.updated', version: 'v1' }]);

      const application = app('neutral-catalog-pg17');
      application.database.postgres('catalog', { schema: {} });
      const Updated = event('items.updated.v1', { payload: type({ itemId: 'string', visible: 'boolean' }) });
      const selection = application.events.of(Updated).where((fact) => fact.detail.visible);
      const source = createPostgresApplicationCatalogStream({
        stream: selection,
        sql: sql as never,
        principal: { id: 'archimancy:processor:audit' },
        internalConsumer: { kind: 'processor', name: 'audit' },
      });

      const page = await source.read(0, 10);
      expect(page.exhausted).toBe(true);
      expect(page.retentionFloor).toBe(0);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        id: 'evt-visible',
        payload: {
          id: 'evt-visible',
          detail: { itemId: 'item-2', visible: true },
        },
      });
    } finally {
      await sql?.end({ timeout: 2 }).catch(() => undefined);
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate ephemeral TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** A floor-only statement; a replay page reads its floor and its rows in one statement that names both tables. */
function floorOnly(query: string): boolean {
  return query.includes('retention_floors') && !query.includes('archimancy_public_stream_events');
}

function transactionalSql(unsafe: ReturnType<typeof vi.fn>): never {
  return { unsafe, begin: (handler: (transaction: { unsafe: typeof unsafe }) => unknown) => handler({ unsafe }) } as never;
}
