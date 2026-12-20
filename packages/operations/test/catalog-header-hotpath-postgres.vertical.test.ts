// typecast-file-boundary: Neutral G41 regression suite verifying non-TOAST catalog header columns, targeted revision lookups, and in-process caching on real PostgreSQL (PGlite).
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  ApplicationOperationCatalogManager,
  PostgresApplicationOperationCatalogRepository,
  createApplicationOperationAuthorityRuntime,
  prepareApplicationAuthorityPostgres,
  prepareApplicationOperationalObservationPostgres,
} from '../src/index.js';

const application = 'neutral-catalog-hotpath';
let database: PGlite;

function makeCatalog(
  revision: string,
  state: ApplicationOperationCatalog['state'],
  predecessor?: string,
): ApplicationOperationCatalog {
  return {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application,
    revision,
    digest: `sha256:digest-${revision}`,
    state,
    ...(predecessor ? { predecessor } : {}),
    operations: [{
      apiVersion: 'archimancy.operation/v1alpha1',
      id: 'archimancy://models/Item/operations/read',
      version: '1',
      name: 'read',
      kind: 'query',
      input: {
        digest: 'sha256:in',
        schema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
      },
      output: {
        digest: 'sha256:out',
        schema: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, additionalProperties: false },
      },
      errors: {},
      authority: {
        classification: 'public',
        anonymousAccess: true,
        grantable: false,
        delegable: false,
        checks: ['execution'],
        defaultScope: { kind: 'all' },
      },
      transports: [],
      placement: { nodeId: 'query.item-read', runtime: 'server' },
    }],
  };
}

function spiedSql(recorded: string[]): ApplicationAuthorityPostgresSql {
  const adapter = (client: Pick<PGlite, 'query'>): ApplicationAuthorityPostgresTransaction => ({
    async unsafe(query, parameters = []) {
      recorded.push(query.replace(/\s+/gu, ' ').trim());
      return (await client.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
  });
  return {
    ...adapter(database),
    begin: (work) => database.transaction((transaction) => work(adapter(transaction))),
  };
}

beforeEach(() => {
  database = new PGlite();
});

afterEach(async () => {
  await database.close();
});

describe('operation catalog non-TOAST header columns and in-process cache (G41)', () => {
  it('backfills legacy rows with NULL state/digest cleanly and serves hot header lookups without touching document', async () => {
    // 1. Simulate a pre-G41 database table without state/digest columns and 25 historical catalog documents.
    await database.exec(`
      CREATE TABLE archimancy_operation_catalogs (
        application text NOT NULL,
        revision text NOT NULL,
        document jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (application, revision)
      );
    `);
    for (let index = 1; index <= 24; index += 1) {
      const rev = `rev-${String(index).padStart(2, '0')}`;
      const state = index === 24 ? 'draining' : 'retired';
      await database.query(
        'INSERT INTO archimancy_operation_catalogs (application, revision, document) VALUES ($1, $2, $3::jsonb)',
        [application, rev, JSON.stringify(makeCatalog(rev, state))],
      );
    }
    await database.query(
      'INSERT INTO archimancy_operation_catalogs (application, revision, document) VALUES ($1, $2, $3::jsonb)',
      [application, 'rev-25', JSON.stringify(makeCatalog('rev-25', 'active', 'rev-24'))],
    );

    const recorded: string[] = [];
    const sql = spiedSql(recorded);

    // 2. Startup migration adds state/digest columns, backfills all 25 rows, and creates covering index.
    await prepareApplicationAuthorityPostgres(sql);
    const backfilled = await database.query<{ revision: string; state: string; digest: string }>(
      'SELECT revision, state, digest FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision',
      [application],
    );
    expect(backfilled.rows).toHaveLength(25);
    expect(backfilled.rows.find((row) => row.revision === 'rev-25')).toEqual({
      revision: 'rev-25',
      state: 'active',
      digest: 'sha256:digest-rev-25',
    });
    expect(backfilled.rows.find((row) => row.revision === 'rev-24')?.state).toBe('draining');
    expect(backfilled.rows.find((row) => row.revision === 'rev-01')?.state).toBe('retired');

    const indexCheck = await database.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'archimancy_operation_catalogs' AND indexname = 'archimancy_operation_catalogs_application_state_idx'",
    );
    expect(indexCheck.rows).toHaveLength(1);

    // 3. Hot-path activeHeaders, servedHeaders, and get() cache validation NEVER reference document or document->>.
    let nowMs = 10_000;
    const repo = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, {
      headerCacheTtlMs: 2_000,
      now: () => nowMs,
    });
    recorded.length = 0;

    const active = await repo.activeHeaders(application);
    expect(active).toEqual([{ revision: 'rev-25', digest: 'sha256:digest-rev-25' }]);
    const served = await repo.servedHeaders(application);
    expect(served).toEqual([
      { revision: 'rev-24', state: 'draining', digest: 'sha256:digest-rev-24' },
      { revision: 'rev-25', state: 'active', digest: 'sha256:digest-rev-25' },
    ]);
    // Neither activeHeaders nor servedHeaders touched document or document->>!
    expect(recorded).toHaveLength(2);
    for (const query of recorded) {
      expect(query).not.toContain('document');
      expect(query).not.toContain('->>');
    }

    // 4. Steady-state repeated lookups hit the in-process cache with ZERO repeated DB queries.
    recorded.length = 0;
    for (let iteration = 0; iteration < 10; iteration += 1) {
      expect(await repo.activeHeaders(application)).toEqual(active);
      expect(await repo.servedHeaders(application)).toEqual(served);
    }
    expect(recorded).toHaveLength(0);

    // Cold get() fetches ONLY the single requested revision document once, then steady-state get() hits cache with 0 DB queries.
    const loaded = await repo.get(application, 'rev-25');
    expect(loaded?.revision).toBe('rev-25');
    expect(recorded).toEqual([
      'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2 LIMIT 1',
    ]);
    recorded.length = 0;
    for (let iteration = 0; iteration < 10; iteration += 1) {
      expect((await repo.get(application, 'rev-25'))?.revision).toBe('rev-25');
    }
    expect(recorded).toHaveLength(0);

    // After TTL expires, get() revalidates ONLY scalar columns (state, digest, revision) with ZERO document reads!
    nowMs += 3_000;
    expect((await repo.get(application, 'rev-25'))?.revision).toBe('rev-25');
    expect(recorded).toEqual([
      'SELECT state, digest, revision FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2 LIMIT 1',
    ]);
    expect(recorded[0]).not.toContain('document');

    // 5. Targeted relevantCatalogs() loads ONLY active + requested revision (never all 25 historical rows!).
    recorded.length = 0;
    const manager = new ApplicationOperationCatalogManager(repo);
    const rev26 = makeCatalog('rev-26', 'proposed', 'rev-25');
    await manager.stage(rev26);
    await manager.activate(application, 'rev-26');
    // Verify no full-table "SELECT document FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision" ran!
    expect(recorded.some((query) =>
      query === 'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision')).toBe(false);
    // And put() immediately invalidated in-process header caches (no waiting for TTL!).
    expect(await repo.activeHeaders(application)).toEqual([
      { revision: 'rev-26', digest: 'sha256:digest-rev-26' },
    ]);

    // 6. Full runtime prepare() on a 26-row table stays targeted and steady-state anonymous reads do 0 document reads.
    await sql.begin((transaction) => prepareApplicationOperationalObservationPostgres(transaction));
    recorded.length = 0;
    const runtime = createApplicationOperationAuthorityRuntime({
      sql,
      application,
      catalog: makeCatalog('rev-26', 'proposed', 'rev-25'),
      schemaMode: 'verify',
    });
    const prepared = await runtime.prepare();
    expect(prepared.revision).toBe('rev-26');
    expect(prepared.state).toBe('active');
    expect(recorded.some((query) =>
      query === 'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision')).toBe(false);
    expect(recorded.some((query) => query.includes('->>'))).toBe(false);
  });
});
