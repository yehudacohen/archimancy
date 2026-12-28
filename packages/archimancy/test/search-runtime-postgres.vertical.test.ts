// typecast-file-boundary: PostgreSQL search test doubles return deliberately erased rows to exercise runtime validation and typed reconstruction.
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApplicationPostgresSql,
  ApplicationPostgresTransactionSql,
} from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import type {
  ApplicationSearchCommittedChange,
  ApplicationSearchHydratedDocument,
} from '../src/search-runtime.js';
import {
  ApplicationPostgresSearchBoundError,
  createPostgresApplicationSearchRuntime,
  type PostgresApplicationSearchRuntime,
  postgresApplicationSearchFilterJsonText,
  postgresApplicationSearchMigrationSql,
} from '../src/search-runtime-postgres.js';

interface SearchDocument {
  readonly title: string;
  readonly tenant: string;
  readonly category: string;
  readonly rank: number;
}

const databaseUrl = process.env.ARCHIMANCY_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;
const schema = `archimancy_search_live_${process.pid}`;
const documents = new Map<string, SearchDocument>();
const changes: ApplicationSearchCommittedChange[] = [];
let snapshotFrontier = 0;

function requiredChange(position: number): ApplicationSearchCommittedChange {
  const candidate = changes[position - 1];
  if (!candidate) {
    throw new Error(`Expected committed change ${position}.`);
  }
  return candidate;
}

function requiredDocument(identity: string): SearchDocument {
  const candidate = documents.get(identity);
  if (!candidate) {
    throw new Error(`Expected search document ${identity}.`);
  }
  return candidate;
}

function change(
  commitPosition: number,
  sourceIdentity: string,
  operation: ApplicationSearchCommittedChange['operation'] = 'update',
): ApplicationSearchCommittedChange {
  return {
    id: `change-${commitPosition}`,
    sourceModel: 'Article',
    sourceIdentity,
    operation,
    commitPosition,
    transactionId: `transaction-${commitPosition}`,
    schemaRevision: 'article-v1',
    recordedAt: new Date(1_800_000_000_000 + commitPosition).toISOString(),
  };
}

/**
 * The production driver encodes a string bound to a bare `$n::jsonb` placeholder as a JSON string again, so only
 * `$n::text::jsonb` carries JSON text through unchanged. This applies that rule to the embedded engine's parameters.
 */
function productionDriverParameters(query: string, parameters: readonly unknown[]): unknown[] {
  return parameters.map((value, index) =>
    typeof value === 'string' && new RegExp(`\\$${index + 1}::jsonb\\b`, 'u').test(query) ? JSON.stringify(value) : value);
}

function runtimeOptions(sql?: ApplicationPostgresSql) {
  return {
    logicalIndex: 'Article.search',
    indexRevision: 'revision-1',
    ...(sql ? { sql } : { databaseUrl: databaseUrl as string }),
    schema,
    cursorSecret: 'live-search-cursor-secret-with-at-least-32-bytes',
    fields: {
      title: { kind: 'text' as const },
      tenant: { kind: 'filter' as const },
      category: { kind: 'facet' as const },
      rank: { kind: 'filter' as const },
    },
    hydration: {
      async affectedRoots(next: ApplicationSearchCommittedChange) {
        return { identities: [next.sourceIdentity], complete: true };
      },
      async hydrate(identities: readonly string[]) {
        return identities.map(
          (identity): ApplicationSearchHydratedDocument<SearchDocument> => ({
            id: identity,
            document: documents.get(identity) ?? null,
            sourceProjectionRevision: `source-${snapshotFrontier}`,
          }),
        );
      },
    },
    changes: {
      async read(afterCommitPosition: number, limit: number) {
        const items = changes
          .filter(({ commitPosition }) => commitPosition > afterCommitPosition)
          .slice(0, limit);
        return {
          items,
          retentionFloor: changes.length === 0 ? 0 : 1,
          highWatermark: changes.length,
          exhausted:
            items.length === 0
            || items.at(-1)?.commitPosition === changes.length,
        };
      },
    },
    snapshot: {
      async open() {
        return {
          frontier: snapshotFrontier,
          snapshotId: `snapshot-${snapshotFrontier}`,
        };
      },
      async read(
        _snapshotId: string,
        cursor: string | undefined,
        limit: number,
      ) {
        const entries = [...documents.entries()].sort(([left], [right]) =>
          left.localeCompare(right),
        );
        const offset = cursor ? Number.parseInt(cursor, 10) : 0;
        const page = entries.slice(offset, offset + limit);
        const nextOffset = offset + page.length;
        return {
          items: page.map(
            ([id, document]): ApplicationSearchHydratedDocument<SearchDocument> => ({
              id,
              document,
              sourceProjectionRevision: `source-${snapshotFrontier}`,
            }),
          ),
          ...(nextOffset < entries.length
            ? { cursor: String(nextOffset) }
            : {}),
          exhausted: nextOffset >= entries.length,
        };
      },
      async close() {},
    },
    fanOutCeiling: 8,
    maximumCandidateRows: 2,
  };
}

describe('PostgreSQL search runtime contract', () => {
  it('serializes scalar authorization filters as JSON text before PostgreSQL casts them', () => {
    expect(postgresApplicationSearchFilterJsonText('workspace-a')).toBe(
      '"workspace-a"',
    );
    expect(postgresApplicationSearchFilterJsonText(3)).toBe('3');
    expect(
      postgresApplicationSearchFilterJsonText({ state: 'ready' }),
    ).toBe('{"state":"ready"}');
    expect(() =>
      postgresApplicationSearchFilterJsonText(undefined),
    ).toThrow(/JSON-serializable/u);
  });

  it('emits durable state, GIN full-text, and JSONB index migrations', () => {
    const migration = postgresApplicationSearchMigrationSql('search_runtime');
    expect(migration.join('\n')).toContain(
      'CREATE TABLE IF NOT EXISTS "search_runtime"."archimancy_search_indexes"',
    );
    expect(migration.join('\n')).toContain(
      "to_tsvector('simple'::regconfig, search_text)",
    );
    expect(migration.join('\n')).toContain(
      'USING GIN (document jsonb_path_ops)',
    );
    expect(() =>
      postgresApplicationSearchMigrationSql('unsafe-name'),
    ).toThrow(/lowercase SQL identifier/);
  });

  it('pushes sharedWhen and substring textMatch to PostgreSQL, returning totalHits and transaction asOf', async () => {
    const engine = new PGlite();
    try {
      const sql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };
      const localSchema = 'archimancy_search_pglite';
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await sql.unsafe(statement);
      }
      interface ScopedArticle {
        readonly title: string;
        readonly tenant: string;
        readonly visibility: string;
        readonly category: string;
        readonly rank: number;
      }
      const docs = new Map<string, ScopedArticle>([
        [
          'doc-1',
          {
            title: 'Tenant private LITERAL 100%_ UNICODE Café',
            tenant: 'tenant-a',
            visibility: 'private',
            category: 'notes',
            rank: 1,
          },
        ],
        [
          'doc-2',
          {
            title: 'Cross-tenant shared LITERAL 100%_ UNICODE Café',
            tenant: 'tenant-b',
            visibility: 'public',
            category: 'catalog',
            rank: 2,
          },
        ],
        [
          'doc-3',
          {
            title: 'Cross-tenant private LITERAL 100%_ UNICODE Café',
            tenant: 'tenant-b',
            visibility: 'private',
            category: 'catalog',
            rank: 3,
          },
        ],
        [
          'doc-4',
          {
            title: 'Other tenant-a plain article',
            tenant: 'tenant-a',
            visibility: 'private',
            category: 'notes',
            rank: 4,
          },
        ],
      ]);
      const localChanges: ApplicationSearchCommittedChange[] = [
        change(1, 'doc-1', 'create'),
        change(2, 'doc-2', 'create'),
        change(3, 'doc-3', 'create'),
        change(4, 'doc-4', 'create'),
      ];
      const pgRuntime = await createPostgresApplicationSearchRuntime<ScopedArticle>({
        logicalIndex: 'Article.scoped-search',
        indexRevision: 'revision-1',
        sql,
        schema: localSchema,
        cursorSecret: 'pglite-search-cursor-secret-with-at-least-32-bytes',
        fields: {
          title: { kind: 'text' },
          tenant: { kind: 'filter' },
          visibility: { kind: 'filter' },
          category: { kind: 'facet' },
          rank: { kind: 'filter' },
        },
        hydration: {
          async affectedRoots(next) {
            return { identities: [next.sourceIdentity], complete: true };
          },
          async hydrate(identities) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: 'source-4',
            }));
          },
        },
        changes: {
          async read(afterCommitPosition, limit) {
            const items = localChanges
              .filter(({ commitPosition }) => commitPosition > afterCommitPosition)
              .slice(0, limit);
            return {
              items,
              retentionFloor: 1,
              highWatermark: localChanges.length,
              exhausted:
                items.length === 0
                || items.at(-1)?.commitPosition === localChanges.length,
            };
          },
        },
        snapshot: {
          async open() {
            return { frontier: 4, snapshotId: 'snap-4' };
          },
          async read() {
            return {
              items: [...docs.entries()].map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: 'source-4',
              })),
              exhausted: true,
            };
          },
          async close() {},
        },
        fanOutCeiling: 8,
      });
      await pgRuntime.synchronize();

      const admission = {
        principalId: 'principal-a',
        contextDigest: 'context-a',
        authorizationVersion: 'v1',
        where: { tenant: 'tenant-a' },
        sharedWhen: { field: 'visibility', equals: 'public' },
      } as const;

      const categoryFacet = {
        name: 'category' as const,
        asc: () => ({ field: 'category' as const, direction: 'asc' as const }),
        desc: () => ({ field: 'category' as const, direction: 'desc' as const }),
      };

      const substringPage = await pgRuntime.search(
        {
          text: 'literal 100%_ unicode café',
          textMatch: 'substring',
          facets: [categoryFacet],
          orderBy: { field: 'rank', direction: 'asc' },
          limit: 1,
        },
        admission,
      );
      expect(substringPage.totalHits).toBe(2);
      expect(substringPage.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
      expect(substringPage.hits.map(({ document }) => document.rank)).toEqual([1]);
      expect(substringPage.facets.category).toEqual([
        { value: 'catalog', count: 1 },
        { value: 'notes', count: 1 },
      ]);
      expect(substringPage.cursor).toEqual(expect.any(String));

      const secondPage = await pgRuntime.search(
        {
          text: 'literal 100%_ unicode café',
          textMatch: 'substring',
          facets: [categoryFacet],
          orderBy: { field: 'rank', direction: 'asc' },
          limit: 1,
          ...(substringPage.cursor ? { cursor: substringPage.cursor } : {}),
        },
        admission,
      );
      expect(secondPage.totalHits).toBe(2);
      expect(secondPage.hits.map(({ document }) => document.rank)).toEqual([2]);
      expect(secondPage.cursor).toBeUndefined();

      // Default websearch mode still matches tokenized terms across the scoped + shared set.
      const websearchResult = await pgRuntime.search(
        {
          text: 'plain article',
          orderBy: { field: 'rank', direction: 'asc' },
        },
        admission,
      );
      expect(websearchResult.totalHits).toBe(1);
      expect(websearchResult.hits.map(({ document }) => document.rank)).toEqual([4]);
    } finally {
      await engine.close();
    }
  }, 30_000);

  it('computes self-excluding disjunctive facets, null missing buckets, and numeric/ordinal range bands inside PostgreSQL REPEATABLE READ transactions', async () => {
    const engine = new PGlite();
    try {
      const sql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };
      const localSchema = 'archimancy_search_facets_pglite';
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await sql.unsafe(statement);
      }
      interface CatalogItem {
        readonly title: string;
        readonly tenant: string;
        readonly visibility: string;
        readonly category: string | null;
        readonly tier: string;
        readonly price: number | null;
        readonly era: string | null;
      }
      const docs = new Map<string, CatalogItem>([
        ['item-1', { title: 'Catalog lamp', tenant: 'tenant-a', visibility: 'private', category: 'lighting', tier: 'core', price: 80, era: '2024-06' }],
        ['item-2', { title: 'Catalog chair', tenant: 'tenant-a', visibility: 'private', category: 'seating', tier: 'core', price: 240, era: '2025-03' }],
        ['item-3', { title: 'Catalog explicit null', tenant: 'tenant-a', visibility: 'private', category: null, tier: 'core', price: null, era: null }],
        ['item-4', { title: 'Catalog omitted key', tenant: 'tenant-a', visibility: 'private', tier: 'core', price: 650, era: '2025-10' } as unknown as CatalogItem],
        ['item-5', { title: 'Catalog literal null string', tenant: 'tenant-a', visibility: 'private', category: 'null', tier: 'core', price: 150, era: '2025-01' }],
        ['item-6', { title: 'Catalog deluxe lamp', tenant: 'tenant-a', visibility: 'private', category: 'lighting', tier: 'deluxe', price: 850, era: '2026-02' }],
        ['item-7', { title: 'Catalog shared table', tenant: 'tenant-b', visibility: 'public', category: 'tables', tier: 'core', price: 320, era: '2025-07' }],
        // Private cross-tenant row must never leak into self-excluding facets.
        ['item-8', { title: 'Catalog secret item', tenant: 'tenant-b', visibility: 'private', category: 'secret', tier: 'core', price: 200, era: '2025-04' }],
      ]);
      const localChanges: ApplicationSearchCommittedChange[] = [...docs.keys()].map(
        (id, index) => change(index + 1, id, 'create'),
      );
      const pgRuntime = await createPostgresApplicationSearchRuntime<CatalogItem>({
        logicalIndex: 'Catalog.faceted-search',
        indexRevision: 'revision-1',
        sql,
        schema: localSchema,
        cursorSecret: 'pglite-facets-cursor-secret-with-at-least-32-bytes',
        fields: {
          title: { kind: 'text' },
          tenant: { kind: 'facet' },
          visibility: { kind: 'filter' },
          category: { kind: 'facet' },
          tier: { kind: 'facet' },
          price: { kind: 'filter' },
          era: { kind: 'filter' },
        },
        hydration: {
          async affectedRoots(next) {
            return { identities: [next.sourceIdentity], complete: true };
          },
          async hydrate(identities) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: 'source-8',
            }));
          },
        },
        changes: {
          async read(afterCommitPosition, limit) {
            const items = localChanges
              .filter(({ commitPosition }) => commitPosition > afterCommitPosition)
              .slice(0, limit);
            return {
              items,
              retentionFloor: 1,
              highWatermark: localChanges.length,
              exhausted:
                items.length === 0
                || items.at(-1)?.commitPosition === localChanges.length,
            };
          },
        },
        snapshot: {
          async open() { return { frontier: 8, snapshotId: 'snap-8' }; },
          async read() {
            return {
              items: [...docs.entries()].map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: 'source-8',
              })),
              exhausted: true,
            };
          },
          async close() {},
        },
        fanOutCeiling: 16,
      });
      await pgRuntime.synchronize();

      const admission = {
        principalId: 'principal-a',
        contextDigest: 'context-a',
        authorizationVersion: 'v1',
        where: { tenant: 'tenant-a' },
        sharedWhen: { field: 'visibility', equals: 'public' },
      } as const;

      const priceRanges = [
        { id: 'under-100', max: 100 },
        { id: '100-to-500', min: 100, max: 500 },
        { id: '500-plus', min: 500 },
      ] as const;
      const eraRanges = [
        { id: 'before-2025', max: '2025-01' },
        { id: '2025', min: '2025-01', max: '2026-01' },
        { id: '2026-plus', min: '2026-01' },
      ] as const;

      const result = await pgRuntime.search(
        {
          text: 'catalog',
          facetMode: 'self-excluding',
          where: {
            category: 'lighting',
            tier: 'core',
          },
          facets: [
            'category',
            'tier',
            'tenant',
            { field: 'price', ranges: priceRanges },
            { field: 'era', mode: 'filtered', ranges: eraRanges },
          ],
        },
        admission,
      );

      // Hits satisfy category='lighting' AND tier='core': only item-1.
      expect(result.totalHits).toBe(1);
      expect(result.hits.map(({ document }) => document.title)).toEqual(['Catalog lamp']);

      // Self-excluding category omits where.category (keeping tier='core' + admission + sharedWhen).
      // item-3 (null) + item-4 (omitted) -> { value: null, count: 2 }; item-5 -> { value: 'null', count: 1 }; item-8 excluded!
      expect(result.facets.category).toEqual([
        { value: null, count: 2 },
        { value: 'lighting', count: 1 },
        { value: 'null', count: 1 },
        { value: 'seating', count: 1 },
        { value: 'tables', count: 1 },
      ]);

      // Self-excluding tier omits where.tier (keeping category='lighting'): item-1(core) and item-6(deluxe).
      expect(result.facets.tier).toEqual([
        { value: 'core', count: 1 },
        { value: 'deluxe', count: 1 },
      ]);

      // Price is not in where, so it uses visible (item-1, price=80).
      expect(result.facets.price).toEqual([
        { value: 'under-100', count: 1 },
        { value: '100-to-500', count: 0 },
        { value: '500-plus', count: 0 },
      ]);

      // Era uses filtered mode on item-1 (2024-06).
      expect(result.facets.era).toEqual([
        { value: 'before-2025', count: 1 },
        { value: '2025', count: 0 },
        { value: '2026-plus', count: 0 },
      ]);

      // Filter by category: null via SQL pushdown matches both explicit JSON null (item-3) and omitted key (item-4), NOT literal 'null' (item-5).
      const nullFiltered = await pgRuntime.search(
        {
          text: 'catalog',
          facetMode: 'self-excluding',
          where: { category: null, tier: 'core' },
          facets: [
            'category',
            { field: 'price', ranges: priceRanges },
            { field: 'era', ranges: eraRanges },
          ],
        },
        admission,
      );
      expect(nullFiltered.totalHits).toBe(2);
      expect(nullFiltered.hits.map(({ document }) => document.title).sort()).toEqual([
        'Catalog explicit null',
        'Catalog omitted key',
      ]);
      // Missing price on item-3 reports { value: null, count: 1 } alongside item-4 (650 -> 500-plus).
      expect(nullFiltered.facets.price).toEqual([
        { value: 'under-100', count: 0 },
        { value: '100-to-500', count: 0 },
        { value: '500-plus', count: 1 },
        { value: null, count: 1 },
      ]);
      expect(nullFiltered.facets.era).toEqual([
        { value: 'before-2025', count: 0 },
        { value: '2025', count: 1 },
        { value: '2026-plus', count: 0 },
        { value: null, count: 1 },
      ]);
    } finally {
      await engine.close();
    }
  }, 30_000);

  it('takes over an expired orphaned rebuilding_generation, protects active rebuilds, and surfaces all unretired generations for retirement on embedded PGlite', async () => {
    const engine = new PGlite();
    const localSchema = 'search_stale_takeover_test';
    try {
      const sql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await sql.unsafe(statement);
      }
      let clockMs = Date.now();
      const docs = new Map<string, SearchDocument>([
        ['doc-1', { title: 'Widget Alpha', tenant: 'tenant-a', category: 'tools', rank: 100 }],
      ]);
      const pgRuntime = await createPostgresApplicationSearchRuntime<SearchDocument>({
        logicalIndex: 'Article.stale-rebuild-and-retire',
        indexRevision: 'revision-1',
        sql,
        schema: localSchema,
        cursorSecret: 'pglite-stale-rebuild-cursor-secret-at-least-32-bytes',
        staleRebuildTimeoutMs: 60_000,
        now: () => clockMs,
        fields: {
          title: { kind: 'text' },
          tenant: { kind: 'facet' },
          category: { kind: 'facet' },
          rank: { kind: 'filter' },
        },
        hydration: {
          async affectedRoots(next) {
            return { identities: [next.sourceIdentity], complete: true };
          },
          async hydrate(identities) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: 'source-1',
            }));
          },
        },
        changes: {
          async read() {
            return { items: [], retentionFloor: 0, highWatermark: 1, exhausted: true };
          },
        },
        snapshot: {
          async open() { return { frontier: 1, snapshotId: 'snap-1' }; },
          async read() {
            return {
              items: [...docs.entries()].map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: 'source-1',
              })),
              exhausted: true,
            };
          },
          async close() {},
        },
        fanOutCeiling: 16,
      });

      // Simulate a pod terminated mid-rebuild leaving an orphaned rebuilding_generation and partial docs.
      await sql.unsafe(
        `INSERT INTO "${localSchema}"."archimancy_search_generations" (
          logical_index, index_revision, generation, checkpoint
        ) VALUES ($1, $2, $3, 0)`,
        ['Article.stale-rebuild-and-retire', 'revision-1', 'orphaned-rebuild-1'],
      );
      await sql.unsafe(
        `INSERT INTO "${localSchema}"."archimancy_search_documents" (
          logical_index, index_revision, generation, document_id, document, source_projection_revision, search_text
        ) VALUES ($1, $2, $3, 'doc-orphan', '{}'::jsonb, 'rev-0', '')`,
        ['Article.stale-rebuild-and-retire', 'revision-1', 'orphaned-rebuild-1'],
      );
      await sql.unsafe(
        `UPDATE "${localSchema}"."archimancy_search_indexes"
        SET rebuilding_generation = $3, updated_at = now()
        WHERE logical_index = $1 AND index_revision = $2`,
        ['Article.stale-rebuild-and-retire', 'revision-1', 'orphaned-rebuild-1'],
      );

      // While the lease is fresh (< staleRebuildTimeoutMs), concurrent rebuilds are still rejected.
      await expect(
        pgRuntime.rebuild({ generation: 'replacement-too-early' }),
      ).rejects.toThrow(/is already rebuilding generation orphaned-rebuild-1/u);

      // Once the lease expires (>= staleRebuildTimeoutMs), a new rebuild takes over and deletes orphaned docs.
      clockMs += 65_000;
      const rebuilt1 = await pgRuntime.rebuild({ generation: 'recovered-gen-1' });
      expect(rebuilt1.generation).toBe('recovered-gen-1');
      expect(rebuilt1.previousGeneration).toBe('initial');

      const orphanDocs = await sql.unsafe(
        `SELECT count(*)::int AS count
        FROM "${localSchema}"."archimancy_search_documents"
        WHERE logical_index = $1 AND index_revision = $2 AND generation = $3`,
        ['Article.stale-rebuild-and-retire', 'revision-1', 'orphaned-rebuild-1'],
      );
      expect(orphanDocs[0]?.count).toBe(0);

      // Perform a second rebuild without retiring yet, then verify refresh() surfaces ALL unretired generations.
      const rebuilt2 = await pgRuntime.rebuild({ generation: 'recovered-gen-2' });
      expect(rebuilt2.generation).toBe('recovered-gen-2');
      const refreshed = await pgRuntime.refresh();
      expect(refreshed.activeGeneration).toBe('recovered-gen-2');
      expect(refreshed.previousGenerations).toEqual(
        expect.arrayContaining(['initial', 'recovered-gen-1']),
      );

      // Retiring every previous generation leaves only active_generation in documents and generations tables.
      for (const oldGeneration of refreshed.previousGenerations) {
        await pgRuntime.retire(oldGeneration);
      }
      const afterRetire = await pgRuntime.refresh();
      expect(afterRetire.previousGenerations).toEqual([]);
      const remainingGenerations = await sql.unsafe(
        `SELECT generation
        FROM "${localSchema}"."archimancy_search_generations"
        WHERE logical_index = $1 AND index_revision = $2`,
        ['Article.stale-rebuild-and-retire', 'revision-1'],
      );
      expect(remainingGenerations.map((row) => String(row.generation))).toEqual(['recovered-gen-2']);
    } finally {
      await engine.close();
    }
  }, 30_000);

  it('batches snapshot document writes, performs zero rebuilds or re-inserts across restart with unchanged revision, and updates only mutated documents incrementally on embedded PGlite', async () => {
    const engine = new PGlite();
    const localSchema = 'search_wal_efficiency_test';
    try {
      let documentInsertStatements = 0;
      let indexUpdateStatements = 0;
      const trackSql = (query: string) => {
        if (/INSERT INTO\s+\S*archimancy_search_documents/iu.test(query)) documentInsertStatements += 1;
        if (/UPDATE\s+\S*archimancy_search_indexes/iu.test(query)) indexUpdateStatements += 1;
      };
      const sql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          trackSql(query);
          return (await engine.query<Record<string, unknown>>(query, productionDriverParameters(query, parameters))).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              trackSql(query);
              return (await tx.query<Record<string, unknown>>(query, productionDriverParameters(query, parameters))).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await sql.unsafe(statement);
      }

      const docs = new Map<string, SearchDocument>();
      for (let i = 1; i <= 12; i += 1) {
        docs.set(`doc-${String(i).padStart(2, '0')}`, {
          title: `Catalog Entry ${i}`,
          tenant: 'tenant-a',
          category: 'books',
          rank: i * 10,
        });
      }
      let highWatermark = 5;
      const changeLog: ApplicationSearchCommittedChange[] = [];

      const createRuntimeInstance = () => createPostgresApplicationSearchRuntime<SearchDocument>({
        logicalIndex: 'Article.wal-efficiency',
        indexRevision: 'stable-semantic-revision-v1',
        sql,
        schema: localSchema,
        cursorSecret: 'pglite-wal-efficiency-cursor-secret-at-least-32-bytes',
        fields: {
          title: { kind: 'text' },
          tenant: { kind: 'facet' },
          category: { kind: 'facet' },
          rank: { kind: 'filter' },
        },
        hydration: {
          async affectedRoots(next) {
            return { identities: [next.sourceIdentity], complete: true };
          },
          async hydrate(identities) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: `rev-${highWatermark}`,
            }));
          },
        },
        changes: {
          async read(afterCommitPosition, limit) {
            const items = changeLog
              .filter(({ commitPosition }) => commitPosition > afterCommitPosition)
              .slice(0, limit);
            return {
              items,
              retentionFloor: 1,
              highWatermark,
              exhausted: items.length < limit,
            };
          },
        },
        snapshot: {
          async open() { return { frontier: highWatermark, snapshotId: `snap-${highWatermark}` }; },
          async read(_snapshotId, cursor, limit) {
            const entries = [...docs.entries()].sort(([a], [b]) => a.localeCompare(b));
            const offset = cursor ? Number.parseInt(cursor, 10) : 0;
            const page = entries.slice(offset, offset + limit);
            const nextOffset = offset + page.length;
            return {
              items: page.map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: `rev-${highWatermark}`,
              })),
              ...(nextOffset < entries.length ? { cursor: String(nextOffset) } : {}),
              exhausted: nextOffset >= entries.length,
            };
          },
          async close() {},
        },
        fanOutCeiling: 100,
      });

      const runtime1 = await createRuntimeInstance();
      documentInsertStatements = 0;
      await runtime1.rebuild({ generation: 'gen-initial', batchSize: 500 });
      // All 12 documents in the snapshot page must be written in ONE batched INSERT statement, not 12 row-by-row inserts.
      expect(documentInsertStatements).toBe(1);
      expect(runtime1.state()).toMatchObject({ activeGeneration: 'gen-initial', checkpoint: 5, state: 'current' });
      await runtime1.close();

      // Simulate pod restart / redeploy with unchanged semantic indexRevision:
      // must resume active generation with ZERO rebuilds, ZERO document inserts, and ZERO idle index updates.
      documentInsertStatements = 0;
      indexUpdateStatements = 0;
      const runtime2 = await createRuntimeInstance();
      expect(runtime2.state()).toMatchObject({ activeGeneration: 'gen-initial', checkpoint: 5, state: 'current' });
      await expect(runtime2.synchronize()).resolves.toMatchObject({ applied: 0, checkpoint: 5, exhausted: true });
      expect(documentInsertStatements).toBe(0);
      expect(indexUpdateStatements).toBe(0);

      // Unrelated model commits advance highWatermark without emitting relevant changes:
      // advances checkpoint in one transaction with ZERO document inserts and ZERO rebuilds.
      highWatermark = 9;
      await expect(runtime2.synchronize()).resolves.toMatchObject({ applied: 0, checkpoint: 9, exhausted: true });
      expect(runtime2.state()).toMatchObject({ activeGeneration: 'gen-initial', checkpoint: 9, state: 'current' });
      expect(documentInsertStatements).toBe(0);
      expect(indexUpdateStatements).toBe(1);

      // Mutate exactly 1 document: incremental sync updates ONLY that 1 document (1 batched statement for 1 doc).
      highWatermark = 10;
      docs.set('doc-03', { title: 'Catalog Entry 3 Revised', tenant: 'tenant-a', category: 'books', rank: 35 });
      changeLog.push(change(10, 'doc-03', 'update'));
      documentInsertStatements = 0;
      await expect(runtime2.synchronize()).resolves.toMatchObject({ applied: 1, checkpoint: 10, exhausted: true });
      expect(documentInsertStatements).toBe(1);
      expect(runtime2.state()).toMatchObject({ activeGeneration: 'gen-initial', checkpoint: 10, state: 'current' });
      const searchResult = await runtime2.search(
        { text: 'Revised' },
        { principalId: 'reader', contextDigest: 'tenant-a', authorizationVersion: 'v1', where: { tenant: 'tenant-a' } },
      );
      expect(searchResult.hits.map((hit) => hit.document.title)).toEqual(['Catalog Entry 3 Revised']);
      const docCountRows = await engine.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${localSchema}.archimancy_search_documents WHERE generation = 'gen-initial'`,
      );
      expect(docCountRows.rows[0]?.count).toBe('12');
      await runtime2.close();
    } finally {
      await engine.close();
    }
  }, 30_000);

  it('commits rebuild chunks separately with inter-chunk yield, prevents concurrent rebuild fighting, enforces bounded failure backoff, and cleans failed rebuilds in bounded chunks', async () => {
    const engine = new PGlite();
    const localSchema = 'search_rebuild_guard_pglite';
    try {
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await engine.exec(statement);
      }
      let beginCount = 0;
      const executedDeletes: string[] = [];
      const pgliteSql: ApplicationPostgresSql = {
        async unsafe(query: string, parameters: readonly unknown[] = []) {
          if (/DELETE FROM .*archimancy_search_documents/iu.test(query)) {
            executedDeletes.push(query);
          }
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin<T>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<T>): Promise<T> {
          beginCount += 1;
          return engine.transaction(async (tx) => {
            const transactionSql: ApplicationPostgresTransactionSql = {
              async unsafe(query: string, parameters: readonly unknown[] = []) {
                if (/DELETE FROM .*archimancy_search_documents/iu.test(query)) {
                  executedDeletes.push(query);
                }
                return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
              },
              json: (value: unknown) => JSON.stringify(value),
            };
            return operation(transactionSql);
          });
        },
        json: (value: unknown) => JSON.stringify(value),
        async end() {},
      };

      const docs = new Map<string, SearchDocument>(
        Array.from({ length: 10 }, (_, idx) => [
          `item-${String(idx).padStart(2, '0')}`,
          { title: `Item ${idx}`, tenant: 'tenant-a', category: 'catalog', rank: idx },
        ]),
      );
      let clock = 1_700_000_000_000;
      let snapshotOpenCalls = 0;
      let failAfterPage: number | undefined;
      let pauseFirstRead: (() => void) | undefined;
      let firstReadStarted: (() => void) | undefined;

      const pgRuntime = await createPostgresApplicationSearchRuntime<SearchDocument>({
        logicalIndex: 'Catalog.rebuild-safety',
        indexRevision: 'revision-1',
        sql: pgliteSql,
        schema: localSchema,
        cursorSecret: 'pglite-rebuild-safety-secret-at-least-32-bytes',
        fields: {
          title: { kind: 'text' },
          tenant: { kind: 'facet' },
          category: { kind: 'facet' },
          rank: { kind: 'filter' },
        },
        now: () => clock,
        rebuildChunkDelayMs: 15,
        hydration: {
          async affectedRoots(input) {
            return { identities: [input.sourceIdentity], complete: true };
          },
          async hydrate(identities) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: 'rev-1',
            }));
          },
        },
        changes: {
          async read() {
            return { items: [], retentionFloor: 0, highWatermark: 1, exhausted: true };
          },
        },
        snapshot: {
          async open() {
            snapshotOpenCalls += 1;
            return { frontier: 1, snapshotId: `snap-${snapshotOpenCalls}` };
          },
          async read(_snapshotId, cursor, limit) {
            const entries = [...docs.entries()].sort(([left], [right]) => left.localeCompare(right));
            const offset = cursor ? Number(cursor) : 0;
            const pageNumber = Math.floor(offset / limit);
            if (pageNumber === 0 && pauseFirstRead) {
              firstReadStarted?.();
              await new Promise<void>((resolve) => {
                pauseFirstRead = resolve;
              });
            }
            if (failAfterPage !== undefined && pageNumber >= failAfterPage) {
              throw new Error('simulated mid-rebuild connection drop');
            }
            const slice = entries.slice(offset, offset + limit);
            const nextOffset = offset + slice.length;
            return {
              items: slice.map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: 'rev-1',
              })),
              ...(nextOffset < entries.length ? { cursor: String(nextOffset) } : {}),
              exhausted: nextOffset >= entries.length,
            };
          },
          async close() {},
        },
        fanOutCeiling: 100,
      });

      // 1. Concurrent duplicate rebuild calls in-process must NOT fight each other.
      let releaseFirstRead!: () => void;
      const firstReadEntered = new Promise<void>((resolve) => {
        firstReadStarted = resolve;
      });
      pauseFirstRead = () => {};
      const startedAt = Date.now();
      beginCount = 0;
      const firstRebuildPromise = pgRuntime.rebuild({ generation: 'gen-chunked', batchSize: 3, chunkDelayMs: 15 });
      await firstReadEntered;
      releaseFirstRead = pauseFirstRead;
      pauseFirstRead = undefined;
      await expect(
        pgRuntime.rebuild({ generation: 'gen-duplicate', batchSize: 3, chunkDelayMs: 15 }),
      ).rejects.toThrow(/is already rebuilding generation gen-chunked/u);
      releaseFirstRead();
      const chunked = await firstRebuildPromise;
      const elapsedMs = Date.now() - startedAt;
      expect(chunked.documents).toBe(10);
      expect(chunked.validation.checksum).toMatch(/^[0-9a-f]{32}$/u);
      // 10 docs / batchSize 3 = 4 snapshot pages, each in its own short transaction + >=3 inter-chunk yields of 15ms.
      expect(beginCount).toBeGreaterThanOrEqual(6);
      expect(elapsedMs).toBeGreaterThanOrEqual(35);

      // 2. Mid-rebuild failure cleans partial docs in bounded chunks, releases lease, and enforces 10s -> 30s -> 2m -> 5m backoff.
      failAfterPage = 2;
      executedDeletes.length = 0;
      await expect(
        pgRuntime.rebuild({ generation: 'gen-fail-1', batchSize: 3, chunkDelayMs: 0 }),
      ).rejects.toThrow(/simulated mid-rebuild connection drop/u);
      expect(pgRuntime.state().rebuildingGeneration).toBeUndefined();
      expect(executedDeletes.some((statement) => /LIMIT \$4/u.test(statement))).toBe(true);
      const remainingFailedDocs = await engine.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${localSchema}.archimancy_search_documents WHERE generation = 'gen-fail-1'`,
      );
      expect(remainingFailedDocs.rows[0]?.count).toBe('0');

      // Immediately retrying during the 10s backoff window fails fast without opening a snapshot.
      const opensBeforeBackoff = snapshotOpenCalls;
      await expect(
        pgRuntime.rebuild({ generation: 'gen-fail-backoff', batchSize: 3, chunkDelayMs: 0 }),
      ).rejects.toThrow(/backing off/u);
      expect(snapshotOpenCalls).toBe(opensBeforeBackoff);

      // Advance through exponential backoff steps: 10s -> 30s -> 120s -> 300s (capped).
      const expectedSteps = [10_000, 30_000, 120_000, 300_000];
      for (let stepIndex = 0; stepIndex < expectedSteps.length; stepIndex += 1) {
        const expectedDelay = expectedSteps[stepIndex]!;
        clock += expectedDelay - 1;
        await expect(
          pgRuntime.rebuild({ generation: `gen-early-${stepIndex}`, batchSize: 3, chunkDelayMs: 0 }),
        ).rejects.toThrow(/backing off/u);
        clock += 1;
        await expect(
          pgRuntime.rebuild({ generation: `gen-fail-step-${stepIndex}`, batchSize: 3, chunkDelayMs: 0 }),
        ).rejects.toThrow(/simulated mid-rebuild connection drop/u);
      }
      // Next step remains capped at 300_000ms.
      clock += 299_999;
      await expect(
        pgRuntime.rebuild({ generation: 'gen-still-capped', batchSize: 3, chunkDelayMs: 0 }),
      ).rejects.toThrow(/backing off/u);

      // Once failure clears and backoff elapses, rebuild succeeds and resets backoff state.
      failAfterPage = undefined;
      clock += 1;
      const recovered = await pgRuntime.rebuild({ generation: 'gen-recovered', batchSize: 5, chunkDelayMs: 0 });
      expect(recovered.documents).toBe(10);
      expect(pgRuntime.state().activeGeneration).toBe('gen-recovered');
      await pgRuntime.close();
    } finally {
      await engine.close();
    }
  }, 30_000);
});

live('PostgreSQL search runtime live provider', () => {
  let administrativeSql: ApplicationPostgresSql;
  let runtime: PostgresApplicationSearchRuntime<SearchDocument>;

  beforeAll(async () => {
    administrativeSql = await createApplicationPostgresSql(
      databaseUrl as string,
      { max: 4, prepare: false },
    );
    await administrativeSql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    // The migration creates the search tables; the runtime only checks them.
    for (const statement of postgresApplicationSearchMigrationSql(schema)) await administrativeSql.unsafe(statement);
    runtime = await createPostgresApplicationSearchRuntime<SearchDocument>(
      runtimeOptions(administrativeSql),
    );
  });

  afterAll(async () => {
    await administrativeSql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await administrativeSql.end({ timeout: 5 });
  });

  it('persists projection state and applies committed changes idempotently', async () => {
    documents.set('article-a', {
      title: 'Alpha launch',
      tenant: 'tenant-a',
      category: 'news',
      rank: 2,
    });
    documents.set('article-b', {
      title: 'Alpha architecture',
      tenant: 'tenant-a',
      category: 'engineering',
      rank: 1,
    });
    documents.set('article-c', {
      title: 'Alpha private',
      tenant: 'tenant-b',
      category: 'news',
      rank: 3,
    });
    changes.push(
      change(1, 'article-a', 'create'),
      change(2, 'article-b', 'create'),
      change(3, 'article-c', 'create'),
    );
    snapshotFrontier = 3;

    const synchronized = await runtime.synchronize();
    expect(synchronized).toMatchObject({
      applied: 3,
      checkpoint: 3,
      exhausted: true,
    });
    await expect(runtime.apply(requiredChange(3))).resolves.toBeUndefined();
    expect(runtime.state()).toMatchObject({
      activeGeneration: 'initial',
      checkpoint: 3,
      state: 'current',
    });

    const secondProcess =
      await createPostgresApplicationSearchRuntime<SearchDocument>(
        runtimeOptions(administrativeSql),
      );
    expect(secondProcess.state()).toMatchObject({
      activeGeneration: 'initial',
      checkpoint: 3,
    });
  });

  it('applies mandatory scope before facets, pagination, and results', async () => {
    const admission = {
      principalId: 'principal-a',
      contextDigest: 'context-a',
      authorizationVersion: 'grant-revision-1',
      where: { tenant: 'tenant-a' },
    } as const;
    const first = await runtime.search(
      {
        text: 'alpha',
        facets: [
          {
            name: 'category',
            asc: () => ({ field: 'category', direction: 'asc' as const }),
            desc: () => ({ field: 'category', direction: 'desc' as const }),
          },
        ],
        orderBy: { field: 'rank', direction: 'asc' },
        limit: 1,
      },
      admission,
    );
    expect(first.hits).toEqual([
      expect.objectContaining({
        document: expect.objectContaining({
          title: 'Alpha architecture',
          tenant: 'tenant-a',
        }),
      }),
    ]);
    expect(first.facets).toEqual({
      category: [
        { value: 'engineering', count: 1 },
        { value: 'news', count: 1 },
      ],
    });
    expect(first.cursor).toEqual(expect.any(String));
    const cursor = first.cursor;
    if (!cursor) throw new Error('Expected a second authorized search page.');

    documents.set('article-a', {
      ...requiredDocument('article-a'),
      rank: 4,
    });
    changes.push(change(4, 'article-a'));
    snapshotFrontier = 4;
    await runtime.apply(requiredChange(4));
    await expect(
      runtime.search(
        {
          text: 'alpha',
          facets: [],
          orderBy: { field: 'rank', direction: 'asc' },
          limit: 1,
          cursor,
        },
        admission,
      ),
    ).rejects.toMatchObject({
      code: 'ARCHIMANCY_SEARCH_CURSOR_INVALID',
    });

    await expect(
      runtime.search(
        { orderBy: { field: 'rank', direction: 'asc' } },
        {
          ...admission,
          where: {},
        },
      ),
    ).rejects.toBeInstanceOf(ApplicationPostgresSearchBoundError);
  });

  it('rebuilds, atomically cuts over, survives restart, and retires explicitly', async () => {
    const result = await runtime.rebuild({
      generation: 'generation-2',
      batchSize: 1,
    });
    expect(result).toMatchObject({
      generation: 'generation-2',
      previousGeneration: 'initial',
      sourceFrontier: 4,
      publishedCheckpoint: 4,
      documents: 3,
      validation: {
        count: 3,
        authorizationCompatible: true,
        schemaCompatible: true,
      },
    });
    expect(runtime.state()).toMatchObject({
      activeGeneration: 'generation-2',
      checkpoint: 4,
      previousGenerations: ['initial'],
    });

    const restarted =
      await createPostgresApplicationSearchRuntime<SearchDocument>(
        runtimeOptions(administrativeSql),
      );
    expect(restarted.state()).toMatchObject({
      activeGeneration: 'generation-2',
      checkpoint: 4,
      previousGenerations: ['initial'],
    });
    await restarted.retire('initial');
    expect(restarted.state().previousGenerations).toEqual([]);
    await expect(
      restarted.retire('generation-2'),
    ).rejects.toThrow(/cannot retire its active generation/);
  });

  it('serializes concurrent duplicate delivery across runtime processes', async () => {
    documents.set('article-b', {
      ...requiredDocument('article-b'),
      title: 'Alpha architecture revised',
    });
    changes.push(change(5, 'article-b'));
    snapshotFrontier = 5;
    const secondProcess =
      await createPostgresApplicationSearchRuntime<SearchDocument>(
        runtimeOptions(administrativeSql),
      );

    await expect(
      Promise.all([
        runtime.apply(requiredChange(5)),
        secondProcess.apply(requiredChange(5)),
      ]),
    ).resolves.toEqual([undefined, undefined]);
    await secondProcess.refresh();
    expect(secondProcess.state()).toMatchObject({
      activeGeneration: 'generation-2',
      checkpoint: 5,
    });
  });

  it('advances an exhausted filtered source across shared-log gaps while direct apply stays strict', async () => {
    documents.set('article-gap', {
      title: 'Filtered source gap',
      tenant: 'tenant-a',
      category: 'engineering',
      rank: 6,
    });
    const filteredChange = change(14, 'article-gap', 'create');
    const filtered = await createPostgresApplicationSearchRuntime<SearchDocument>({
      ...runtimeOptions(administrativeSql),
      logicalIndex: 'Article.filtered-gap',
      initialCheckpoint: 10,
      changes: {
        async read() {
          return {
            items: [filteredChange],
            retentionFloor: 0,
            highWatermark: 20,
            exhausted: true,
          };
        },
      },
    });

    await expect(filtered.synchronize()).resolves.toMatchObject({
      applied: 1,
      checkpoint: 20,
      exhausted: true,
    });
    expect(filtered.state()).toMatchObject({ checkpoint: 20, state: 'current' });
    await expect(filtered.apply(change(22, 'article-gap'))).rejects.toThrow(
      /non-contiguous commit position/u,
    );
  });

  it('cleans durable rebuilding state when snapshot acquisition fails', async () => {
    const failingOptions = runtimeOptions(administrativeSql);
    const failing =
      await createPostgresApplicationSearchRuntime<SearchDocument>({
        ...failingOptions,
        logicalIndex: 'Article.snapshot-failure',
        snapshot: {
          ...failingOptions.snapshot,
          async open() {
            throw new Error('snapshot authority unavailable');
          },
        },
      });

    await expect(
      failing.rebuild({ generation: 'failed-generation' }),
    ).rejects.toThrow(/snapshot authority unavailable/);
    expect(failing.state().rebuildingGeneration).toBeUndefined();
    const rows = await administrativeSql.unsafe(
      `SELECT count(*)::int AS count
      FROM "${schema}"."archimancy_search_generations"
      WHERE logical_index = $1
        AND index_revision = $2
        AND generation = $3`,
      [
        'Article.snapshot-failure',
        'revision-1',
        'failed-generation',
      ],
    );
    expect(rows[0]?.count).toBe(0);
  });
});

describe('readOnly PostgreSQL search runtime (standby and SELECT-only safety)', () => {
  it('opens, refreshes, and searches with zero writes, fails closed on missing initialization, and rejects mutating calls', async () => {
    const engine = new PGlite();
    try {
      const writes: string[] = [];
      const rwSql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };
      const rejectWrite = (query: string) => {
        if (/^\s*(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/iu.test(query)) {
          writes.push(query.trim().slice(0, 80));
          throw Object.assign(new Error('cannot execute write in a read-only transaction'), { code: '25006' });
        }
      };
      const roSql: ApplicationPostgresSql = {
        async unsafe(query, parameters = []) {
          rejectWrite(query);
          return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        async begin(operation) {
          return engine.transaction(async (tx) => operation({
            async unsafe(query, parameters = []) {
              rejectWrite(query);
              return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
            json: (value) => JSON.stringify(value),
          }));
        },
        json: (value) => JSON.stringify(value),
        async end() {},
      };

      const localSchema = 'archimancy_search_readonly';
      for (const statement of postgresApplicationSearchMigrationSql(localSchema)) {
        await rwSql.unsafe(statement);
      }
      const docs = new Map<string, { readonly title: string; readonly tenant: string }>([
        ['doc-1', { title: 'Standby search item', tenant: 'tenant-a' }],
      ]);
      const baseOptions = {
        logicalIndex: 'Article.readonly',
        indexRevision: 'revision-1',
        schema: localSchema,
        cursorSecret: 'neutral-readonly-cursor-secret-0123456789abcdef',
        fields: {
          title: { kind: 'text' as const },
          tenant: { kind: 'filter' as const },
        },
        hydration: {
          async affectedRoots(next: { readonly sourceIdentity: string }) {
            return { identities: [next.sourceIdentity], complete: true };
          },
          async hydrate(identities: readonly string[]) {
            return identities.map((id) => ({
              id,
              document: docs.get(id) ?? null,
              sourceProjectionRevision: 'source-1',
            }));
          },
        },
        changes: {
          async read() {
            return { items: [], retentionFloor: 0, highWatermark: 1, exhausted: true };
          },
        },
        snapshot: {
          async open() {
            return { frontier: 1, snapshotId: 'snap-1' };
          },
          async read() {
            return {
              items: [...docs.entries()].map(([id, document]) => ({
                id,
                document,
                sourceProjectionRevision: 'source-1',
              })),
              exhausted: true,
            };
          },
          async close() {},
        },
        fanOutCeiling: 10,
      };

      // Before the projection worker seeds the index row, readOnly startup succeeds cleanly
      // (zero writes, no crashloop) while refresh()/search() report SEARCH_INDEX_NOT_INITIALIZED.
      const reader = await createPostgresApplicationSearchRuntime({ ...baseOptions, sql: roSql, readOnly: true });
      await expect(reader.refresh()).rejects.toThrow(/SEARCH_INDEX_NOT_INITIALIZED/u);
      await expect(reader.search(
        { text: 'Standby', limit: 10 },
        { principalId: 'reader-1', contextDigest: 'ctx', authorizationVersion: 'v1', where: { tenant: 'tenant-a' } },
      )).rejects.toThrow(/SEARCH_INDEX_NOT_INITIALIZED/u);
      expect(writes).toEqual([]);

      // Projection worker initializes and populates the index; the existing reader picks it up
      // seamlessly without reopening or restarting.
      const writer = await createPostgresApplicationSearchRuntime({ ...baseOptions, sql: rwSql });
      await writer.rebuild({ generation: 'gen-1' });

      await reader.refresh();
      const result = await reader.search(
        { text: 'Standby', limit: 10 },
        { principalId: 'reader-1', contextDigest: 'ctx', authorizationVersion: 'v1', where: { tenant: 'tenant-a' } },
      );
      expect(result.hits.map((hit) => hit.document.title)).toEqual(['Standby search item']);
      expect(writes).toEqual([]);

      await expect(reader.apply({
        id: 'change-2',
        commitPosition: 2,
        transactionId: 'tx-2',
        sourceModel: 'Article',
        sourceIdentity: 'doc-1',
        operation: 'update',
        schemaRevision: 'schema-1',
        recordedAt: new Date().toISOString(),
      }))
        .rejects.toThrow(/SEARCH_RUNTIME_READ_ONLY/u);
      await expect(reader.synchronize()).rejects.toThrow(/SEARCH_RUNTIME_READ_ONLY/u);
      await expect(reader.rebuild({ generation: 'gen-2' })).rejects.toThrow(/SEARCH_RUNTIME_READ_ONLY/u);
      await expect(reader.retire('gen-1')).rejects.toThrow(/SEARCH_RUNTIME_READ_ONLY/u);
      expect(writes).toEqual([]);

      // Defense-in-depth env default: ARCHIMANCY_POSTGRES_READ_ONLY='true' enables readOnly when omitted.
      const previousEnv = process.env.ARCHIMANCY_POSTGRES_READ_ONLY;
      process.env.ARCHIMANCY_POSTGRES_READ_ONLY = 'true';
      try {
        const envReader = await createPostgresApplicationSearchRuntime({ ...baseOptions, sql: roSql });
        await envReader.refresh();
        await expect(envReader.synchronize()).rejects.toThrow(/SEARCH_RUNTIME_READ_ONLY/u);
        expect(writes).toEqual([]);
      } finally {
        if (previousEnv === undefined) delete process.env.ARCHIMANCY_POSTGRES_READ_ONLY;
        else process.env.ARCHIMANCY_POSTGRES_READ_ONLY = previousEnv;
      }
    } finally {
      await engine.close();
    }
  });
});
