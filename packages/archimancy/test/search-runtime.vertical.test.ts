// typecast-file-boundary: provider-neutral search fixtures intentionally cross erased projection and cursor payload boundaries under validation.
import { describe, expect, test } from 'vitest';
import type { ApplicationSearchFieldHandle } from '../src/application-search.js';
import type {
  ApplicationSearchChangeSource,
  ApplicationSearchCommittedChange,
  ApplicationSearchHydratedDocument,
  ApplicationSearchHydration,
  ApplicationSearchSnapshotSource,
} from '../src/search-runtime.js';
import {
  ApplicationSearchCursorError,
  ApplicationSearchFanOutError,
  ApplicationSearchHistoryLossError,
  createDeterministicApplicationSearchRuntime,
} from '../src/search-runtime.js';

interface ProductDocument {
  readonly id: string;
  readonly organizationId: string;
  readonly title: string;
  readonly categoryName: string;
  readonly marketValue: number;
}

function requiredDocument(
  documents: ReadonlyMap<string, ProductDocument>,
  identity: string,
): ProductDocument {
  const candidate = documents.get(identity);
  if (!candidate) {
    throw new Error(`Expected search document ${identity}.`);
  }
  return candidate;
}

function change(
  commitPosition: number,
  sourceModel = 'Product',
  operation: ApplicationSearchCommittedChange['operation'] = 'update',
): ApplicationSearchCommittedChange {
  return {
    id: `change-${commitPosition}`,
    sourceModel,
    sourceIdentity: `${sourceModel.toLowerCase()}-${commitPosition}`,
    operation,
    commitPosition,
    transactionId: `transaction-${commitPosition}`,
    schemaRevision: 'schema-v1',
    recordedAt: `2026-07-29T00:00:${String(commitPosition).padStart(2, '0')}.000Z`,
  };
}

function fixture(options: {
  readonly changes?: ApplicationSearchCommittedChange[];
  readonly retentionFloor?: number;
  readonly fanOutCeiling?: number;
  readonly initialCheckpoint?: number;
  readonly sourceHighWatermark?: number;
  readonly filteredSource?: boolean;
} = {}) {
  const documents = new Map<string, ProductDocument>([
    [
      'product-1',
      {
        id: 'product-1',
        organizationId: 'org-a',
        title: 'First edition Star Atlas',
        categoryName: 'Tabletop',
        marketValue: 500,
      },
    ],
    [
      'product-2',
      {
        id: 'product-2',
        organizationId: 'org-b',
        title: 'Star Atlas reprint',
        categoryName: 'Tabletop',
        marketValue: 50,
      },
    ],
  ]);
  const affected = new Map<string, readonly string[]>();
  const sourceChanges = [...(options.changes ?? [])];
  let retentionFloor = options.retentionFloor ?? 1;
  let snapshotFrontier = 0;
  const hydration: ApplicationSearchHydration<ProductDocument> = {
    async affectedRoots(committed, { maximum }) {
      const identities =
        affected.get(committed.id)
        ?? (committed.sourceModel === 'Product'
          ? [committed.sourceIdentity]
          : []);
      return {
        identities: identities.slice(0, maximum),
        complete: identities.length <= maximum,
      };
    },
    async hydrate(identities) {
      return identities.map((id) => ({
        id,
        document: documents.get(id) ?? null,
        sourceProjectionRevision: `source-${id}`,
      }));
    },
  };
  const changes: ApplicationSearchChangeSource = {
    async read(after, limit) {
      const items = sourceChanges
        .filter(({ commitPosition }) => commitPosition > after)
        .sort((left, right) => left.commitPosition - right.commitPosition)
        .slice(0, limit);
      const highWatermark = options.sourceHighWatermark
        ?? sourceChanges.at(-1)?.commitPosition
        ?? after;
      return {
        items,
        retentionFloor,
        highWatermark,
        exhausted: options.filteredSource
          ? items.length < limit
          : items.length === 0
            || (items.at(-1)?.commitPosition ?? after) >= highWatermark,
      };
    },
  };
  const snapshots = new Map<
    string,
    readonly ApplicationSearchHydratedDocument<ProductDocument>[]
  >();
  const snapshot: ApplicationSearchSnapshotSource<ProductDocument> = {
    async open() {
      const snapshotId = `snapshot-${snapshotFrontier}`;
      snapshots.set(
        snapshotId,
        [...documents.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([id, document]) => ({
            id,
            document: structuredClone(document),
            sourceProjectionRevision: `snapshot-${snapshotFrontier}`,
          })),
      );
      return { frontier: snapshotFrontier, snapshotId };
    },
    async read(snapshotId, cursor, limit) {
      const items = snapshots.get(snapshotId);
      if (!items) throw new Error(`Unknown snapshot ${snapshotId}.`);
      const offset = cursor ? Number(cursor) : 0;
      const page = items.slice(offset, offset + limit);
      const next = offset + page.length;
      return {
        items: page,
        ...(next < items.length ? { cursor: String(next) } : {}),
        exhausted: next >= items.length,
      };
    },
    async close(snapshotId) {
      snapshots.delete(snapshotId);
    },
  };
  const runtime = createDeterministicApplicationSearchRuntime<ProductDocument>({
    logicalIndex: 'products',
    indexRevision: 'revision-v1',
    cursorSecret: 'test-search-cursor-secret-with-at-least-32-bytes',
    fields: {
      id: { kind: 'filter' },
      organizationId: { kind: 'filter' },
      title: { kind: 'text', boost: 4 },
      categoryName: { kind: 'facet' },
      marketValue: { kind: 'sort' },
    },
    hydration,
    changes,
    snapshot,
    fanOutCeiling: options.fanOutCeiling ?? 100,
    ...(options.initialCheckpoint === undefined
      ? {}
      : { initialCheckpoint: options.initialCheckpoint }),
  });
  return {
    runtime,
    documents,
    affected,
    sourceChanges,
    setRetentionFloor(value: number) {
      retentionFloor = value;
    },
    setSnapshotFrontier(value: number) {
      snapshotFrontier = value;
    },
  };
}

const orgA = {
  principalId: 'principal-a',
  contextDigest: 'context-a',
  authorizationVersion: 'authority-1',
  where: { organizationId: 'org-a' },
} as const;

describe('search projection runtime', () => {
  test('applies whole-document changes idempotently and rehydrates related roots', async () => {
    const state = fixture();
    state.affected.set('change-1', ['product-1']);
    await state.runtime.apply(change(1));
    await state.runtime.apply(change(1));

    state.documents.set('product-1', {
      ...requiredDocument(state.documents, 'product-1'),
      categoryName: 'Collectibles',
    });
    state.affected.set('change-2', ['product-1']);
    await state.runtime.apply(change(2, 'Category'));
    expect(
      await state.runtime.search(
        { where: { categoryName: 'Collectibles' } },
        orgA,
      ),
    ).toMatchObject({
      hits: [{ document: { id: 'product-1', categoryName: 'Collectibles' } }],
      physicalGeneration: 'initial',
    });

    state.documents.delete('product-1');
    state.affected.set('change-3', ['product-1']);
    await state.runtime.apply(change(3, 'Product', 'delete'));
    expect((await state.runtime.search({}, orgA)).hits).toEqual([]);
    expect(state.runtime.state().checkpoint).toBe(3);
  });

  test('fails closed for non-contiguous work, fan-out, and retained-history loss', async () => {
    const state = fixture({ fanOutCeiling: 1 });
    await expect(state.runtime.apply(change(2))).rejects.toThrow(
      /non-contiguous commit position/,
    );

    state.affected.set('change-1', ['product-1', 'product-2']);
    await expect(state.runtime.apply(change(1, 'Category'))).rejects.toBeInstanceOf(
      ApplicationSearchFanOutError,
    );

    const retained = fixture({
      changes: [change(5)],
      retentionFloor: 5,
    });
    await expect(retained.runtime.synchronize()).rejects.toBeInstanceOf(
      ApplicationSearchHistoryLossError,
    );
    expect(retained.runtime.state().state).toBe('rebuildRequired');
  });

  test('advances an exhausted filtered change source across shared-log gaps', async () => {
    const state = fixture({
      changes: [change(14)],
      retentionFloor: 0,
      initialCheckpoint: 10,
      sourceHighWatermark: 20,
      filteredSource: true,
    });

    await expect(state.runtime.synchronize()).resolves.toEqual({
      applied: 1,
      checkpoint: 20,
      exhausted: true,
    });
    expect(state.runtime.state()).toMatchObject({
      checkpoint: 20,
      state: 'current',
    });
    await expect(state.runtime.apply(change(22))).rejects.toThrow(
      /non-contiguous commit position/u,
    );
  });

  test('rebuilds an inactive generation, catches up, validates, and cuts over atomically', async () => {
    const state = fixture();
    state.setSnapshotFrontier(0);
    state.sourceChanges.push(change(1), change(2));
    state.affected.set('change-1', ['product-1']);
    state.affected.set('change-2', ['product-2']);

    const result = await state.runtime.rebuild({
      generation: 'generation-2',
      batchSize: 1,
      validate(evidence) {
        expect(evidence).toMatchObject({
          count: 2,
          authorizationCompatible: true,
          schemaCompatible: true,
        });
      },
    });

    expect(result).toMatchObject({
      generation: 'generation-2',
      previousGeneration: 'initial',
      publishedCheckpoint: 2,
      documents: 2,
    });
    expect(state.runtime.state()).toMatchObject({
      activeGeneration: 'generation-2',
      checkpoint: 2,
      previousGenerations: ['initial'],
    });
    await state.runtime.retire('initial');
    expect(state.runtime.state().previousGenerations).toEqual([]);
  });

  test('discards an unvalidated generation and permits a clean retry', async () => {
    const state = fixture();
    await expect(
      state.runtime.rebuild({
        generation: 'candidate',
        validate() {
          throw new Error('independent validation failed');
        },
      }),
    ).rejects.toThrow(/independent validation failed/);

    expect(state.runtime.state()).toMatchObject({
      activeGeneration: 'initial',
      previousGenerations: [],
    });
    expect(state.runtime.state().rebuildingGeneration).toBeUndefined();

    await expect(
      state.runtime.rebuild({ generation: 'candidate' }),
    ).resolves.toMatchObject({
      generation: 'candidate',
      previousGeneration: 'initial',
    });
  });

  test('reports bounded committed-change lag until synchronization catches up', async () => {
    const state = fixture({
      changes: [change(1), change(2), change(3)],
    });
    for (const position of [1, 2, 3]) {
      state.affected.set(`change-${position}`, [`product-${position}`]);
    }

    await expect(
      state.runtime.synchronize({ batchSize: 1, maximumBatches: 1 }),
    ).resolves.toMatchObject({
      checkpoint: 1,
      exhausted: false,
    });
    expect((await state.runtime.search({}, orgA)).lag).toMatchObject({
      changes: 2,
      state: 'lagging',
    });

    await expect(state.runtime.synchronize()).resolves.toMatchObject({
      checkpoint: 3,
      exhausted: true,
    });
    expect((await state.runtime.search({}, orgA)).lag).toEqual({
      changes: 0,
      milliseconds: 0,
      state: 'current',
    });
  });

  test('intersects mandatory authorization before facets and binds cursors to context and generation', async () => {
    const state = fixture();
    state.setSnapshotFrontier(0);
    await state.runtime.rebuild({ generation: 'generation-2' });
    const categoryFacet = {
      name: 'categoryName',
      asc: () => ({ field: 'categoryName', direction: 'asc' as const }),
      desc: () => ({ field: 'categoryName', direction: 'desc' as const }),
    } satisfies ApplicationSearchFieldHandle<
      string,
      keyof ProductDocument & string
    >;
    const first = await state.runtime.search(
      {
        text: 'atlas',
        facets: [categoryFacet],
        orderBy: { field: 'marketValue', direction: 'desc' },
        limit: 1,
      },
      orgA,
    );
    expect(first.hits).toHaveLength(1);
    expect(first.hits[0]?.document.organizationId).toBe('org-a');
    expect(first.hits[0]?.score).toBe(4);
    expect(first.facets.categoryName).toEqual([
      { value: 'Tabletop', count: 1 },
    ]);
    expect(first.cursor).toBeUndefined();

    const bothOrganizations = {
      ...orgA,
      where: {},
    };
    const paged = await state.runtime.search(
      { orderBy: { field: 'marketValue', direction: 'desc' }, limit: 1 },
      bothOrganizations,
    );
    const pagedCursor = paged.cursor;
    if (!pagedCursor) throw new Error('Expected a second search page.');
    await expect(
      state.runtime.search(
        {
          orderBy: { field: 'marketValue', direction: 'desc' },
          limit: 1,
          cursor: pagedCursor,
        },
        { ...bothOrganizations, contextDigest: 'different-context' },
      ),
    ).rejects.toBeInstanceOf(ApplicationSearchCursorError);

    state.setSnapshotFrontier(0);
    await state.runtime.rebuild({ generation: 'generation-3' });
    await expect(
      state.runtime.search(
        {
          orderBy: { field: 'marketValue', direction: 'desc' },
          limit: 1,
          cursor: pagedCursor,
        },
        bothOrganizations,
      ),
    ).rejects.toThrow(/physicalGeneration/);
  });

  test('fails closed when mandatory admission references undeclared or non-filterable fields', async () => {
    const state = fixture();
    await state.runtime.rebuild({ generation: 'generation-2' });

    await expect(
      state.runtime.search(
        {},
        {
          ...orgA,
          where: { undeclared: 'value' },
        } as never,
      ),
    ).rejects.toThrow(/admission filter field undeclared is not indexed/);
    await expect(
      state.runtime.search(
        {},
        {
          ...orgA,
          where: { title: 'Star Atlas' },
        },
      ),
    ).rejects.toThrow(/title is not filterable for admission scope/);
  });

  test('rejects a cursor after its active generation advances to a new committed checkpoint', async () => {
    const state = fixture();
    state.setSnapshotFrontier(0);
    await state.runtime.rebuild({ generation: 'generation-2' });
    const admission = { ...orgA, where: {} };
    const first = await state.runtime.search(
      { orderBy: { field: 'marketValue', direction: 'desc' }, limit: 1 },
      admission,
    );
    const firstCursor = first.cursor;
    if (!firstCursor) throw new Error('Expected a second search page.');

    state.affected.set('change-1', ['product-1']);
    await state.runtime.apply(change(1));

    await expect(
      state.runtime.search(
        {
          orderBy: { field: 'marketValue', direction: 'desc' },
          limit: 1,
          cursor: firstCursor,
        },
        admission,
      ),
    ).rejects.toThrow(/checkpoint/);
  });

  test('reports totalHits before slicing, returns ISO asOf, enforces sharedWhen admission, and supports substring textMatch', async () => {
    interface ScopedDocument {
      readonly id: string;
      readonly organizationId: string;
      readonly visibility: string;
      readonly title: string;
      readonly categoryName: string;
      readonly rank: number;
    }
    const docs = new Map<string, ScopedDocument>([
      [
        'doc-1',
        {
          id: 'doc-1',
          organizationId: 'org-a',
          visibility: 'private',
          title: 'Private LITERAL 100%_ UNICODE Café draft',
          categoryName: 'Notes',
          rank: 1,
        },
      ],
      [
        'doc-2',
        {
          id: 'doc-2',
          organizationId: 'org-b',
          visibility: 'public',
          title: 'Shared LITERAL 100%_ UNICODE Café catalog',
          categoryName: 'Catalog',
          rank: 2,
        },
      ],
      [
        'doc-3',
        {
          id: 'doc-3',
          organizationId: 'org-b',
          visibility: 'private',
          title: 'Secret LITERAL 100%_ UNICODE Café entry',
          categoryName: 'Catalog',
          rank: 3,
        },
      ],
    ]);
    const runtime = createDeterministicApplicationSearchRuntime<ScopedDocument>({
      logicalIndex: 'Scoped.search',
      indexRevision: 'revision-1',
      cursorSecret: 'deterministic-search-cursor-secret-32-bytes',
      fields: {
        id: { kind: 'filter' },
        organizationId: { kind: 'filter' },
        visibility: { kind: 'filter' },
        title: { kind: 'text', boost: 2 },
        categoryName: { kind: 'facet' },
        rank: { kind: 'filter' },
      },
      hydration: {
        async affectedRoots() {
          return { identities: [], complete: true };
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
          return { items: [], retentionFloor: 0, highWatermark: 0, exhausted: true };
        },
      },
      snapshot: {
        async open() {
          return { frontier: 0, snapshotId: 'snap-0' };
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
      fanOutCeiling: 8,
      now: () => Date.parse('2026-11-30T12:34:56.789Z'),
    });
    await runtime.rebuild({ generation: 'gen-2' });

    const admission = {
      principalId: 'principal-a',
      contextDigest: 'context-a',
      authorizationVersion: 'v1',
      where: { organizationId: 'org-a' },
      sharedWhen: { field: 'visibility', equals: 'public' },
    } as const;

    const categoryFacet = {
      name: 'categoryName',
      asc: () => ({ field: 'categoryName', direction: 'asc' as const }),
      desc: () => ({ field: 'categoryName', direction: 'desc' as const }),
    } satisfies ApplicationSearchFieldHandle<
      string,
      keyof ScopedDocument & string
    >;

    const page1 = await runtime.search(
      {
        text: 'literal 100%_ unicode café',
        textMatch: 'substring',
        facets: [categoryFacet],
        orderBy: { field: 'rank', direction: 'asc' },
        limit: 1,
      },
      admission,
    );

    expect(page1.totalHits).toBe(2);
    expect(page1.asOf).toBe('2026-11-30T12:34:56.789Z');
    expect(page1.hits.map(({ document }) => document.id)).toEqual(['doc-1']);
    expect(page1.facets.categoryName).toEqual([
      { value: 'Catalog', count: 1 },
      { value: 'Notes', count: 1 },
    ]);
    expect(page1.cursor).toEqual(expect.any(String));

    const page2 = await runtime.search(
      {
        text: 'literal 100%_ unicode café',
        textMatch: 'substring',
        facets: [categoryFacet],
        orderBy: { field: 'rank', direction: 'asc' },
        limit: 1,
        ...(page1.cursor ? { cursor: page1.cursor } : {}),
      },
      admission,
    );
    expect(page2.totalHits).toBe(2);
    expect(page2.hits.map(({ document }) => document.id)).toEqual(['doc-2']);
    expect(page2.cursor).toBeUndefined();

    // Caller where still intersects the authorized union (scoped OR shared).
    const filtered = await runtime.search(
      {
        where: { categoryName: 'Catalog' },
        orderBy: { field: 'rank', direction: 'asc' },
      },
      admission,
    );
    expect(filtered.totalHits).toBe(1);
    expect(filtered.hits.map(({ document }) => document.id)).toEqual(['doc-2']);
  });

  test('supports self-excluding disjunctive facets, explicit null vs string "null" buckets, and numeric/ordinal range bands while preserving mandatory admission', async () => {
    interface CatalogDoc {
      readonly id: string;
      readonly tenant: string;
      readonly visibility: string;
      readonly title: string;
      readonly category: string | null;
      readonly tier: string | null;
      readonly price: number | null;
      readonly era: string | null;
    }
    const docs = new Map<string, CatalogDoc>([
      ['d1', { id: 'd1', tenant: 'org-a', visibility: 'private', title: 'Alpha lamp', category: 'lighting', tier: 'core', price: 80, era: '2024-05' }],
      ['d2', { id: 'd2', tenant: 'org-a', visibility: 'private', title: 'Alpha chair', category: 'seating', tier: 'core', price: 250, era: '2025-02' }],
      ['d3', { id: 'd3', tenant: 'org-a', visibility: 'private', title: 'Alpha uncategorized', category: null, tier: 'core', price: null, era: null }],
      // Omitted category property (undefined at runtime) coalesces into the canonical null bucket.
      ['d4', { id: 'd4', tenant: 'org-a', visibility: 'private', title: 'Alpha omitted', tier: 'core', price: 600, era: '2025-11' } as unknown as CatalogDoc],
      // Literal string 'null' stays strictly distinct from missing/null.
      ['d5', { id: 'd5', tenant: 'org-a', visibility: 'private', title: 'Alpha literal null', category: 'null', tier: 'core', price: 100, era: '2025-01' }],
      ['d6', { id: 'd6', tenant: 'org-a', visibility: 'private', title: 'Alpha deluxe', category: 'lighting', tier: 'deluxe', price: 900, era: '2026-01' }],
      // Shared public row from another tenant is admitted via sharedWhen.
      ['d7', { id: 'd7', tenant: 'org-b', visibility: 'public', title: 'Alpha public table', category: 'tables', tier: 'core', price: 320, era: '2025-06' }],
      // Private row from another tenant must NEVER leak into self-excluding facets.
      ['d8', { id: 'd8', tenant: 'org-b', visibility: 'private', title: 'Alpha secret', category: 'secret', tier: 'core', price: 150, era: '2025-03' }],
    ]);
    const runtime = createDeterministicApplicationSearchRuntime<CatalogDoc>({
      logicalIndex: 'catalog-facets',
      indexRevision: 'rev-1',
      cursorSecret: 'facet-runtime-cursor-secret-with-at-least-32-bytes',
      fields: {
        id: { kind: 'filter' },
        tenant: { kind: 'facet' },
        visibility: { kind: 'filter' },
        title: { kind: 'text' },
        category: { kind: 'facet' },
        tier: { kind: 'facet' },
        price: { kind: 'filter' },
        era: { kind: 'filter' },
      },
      hydration: {
        async affectedRoots() { return { identities: [], complete: true }; },
        async hydrate() { return []; },
      },
      changes: {
        async read() { return { items: [], retentionFloor: 0, highWatermark: 0, exhausted: true }; },
      },
      snapshot: {
        async open() { return { frontier: 1, snapshotId: 'snap-1' }; },
        async read() {
          return {
            items: [...docs.entries()].map(([id, document]) => ({
              id,
              document,
              sourceProjectionRevision: 'src-1',
            })),
            exhausted: true,
          };
        },
        async close() {},
      },
      fanOutCeiling: 16,
    });
    await runtime.rebuild({ generation: 'gen-2' });

    const admission = {
      principalId: 'principal-a',
      contextDigest: 'ctx-a',
      authorizationVersion: 'v1',
      where: { tenant: 'org-a' },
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

    // Default filtered mode: category facet sees only filtered category.
    const filtered = await runtime.search(
      {
        text: 'alpha',
        where: { category: 'lighting', tier: 'core' },
        facets: ['category', 'tier'],
      },
      admission,
    );
    expect(filtered.totalHits).toBe(1);
    expect(filtered.facets.category).toEqual([{ value: 'lighting', count: 1 }]);
    expect(filtered.facets.tier).toEqual([{ value: 'core', count: 1 }]);

    // Self-excluding mode: category ignores where.category (keeping where.tier='core' + admission + sharedWhen),
    // tier ignores where.tier (keeping where.category='lighting'),
    // and tenant facet still respects mandatory admission (d8 never appears!).
    const disjunctive = await runtime.search(
      {
        text: 'alpha',
        facetMode: 'self-excluding',
        where: {
          category: 'lighting',
          tier: 'core',
          price: { gte: 100, lt: 500 },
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
    // Hits satisfy all filters: lighting + core + price in [100, 500) -> 0 hits (d1 is price=80).
    expect(disjunctive.totalHits).toBe(0);
    // Category excludes where.category, keeping tier='core' & price in [100, 500): d2(seating,250), d5('null',100), d7(tables,320).
    expect(disjunctive.facets.category).toEqual([
      { value: 'null', count: 1 },
      { value: 'seating', count: 1 },
      { value: 'tables', count: 1 },
    ]);
    // Price range excludes where.price, keeping category='lighting' & tier='core': d1(price=80).
    expect(disjunctive.facets.price).toEqual([
      { value: 'under-100', count: 1 },
      { value: '100-to-500', count: 0 },
      { value: '500-plus', count: 0 },
    ]);
    // Era explicitly overrides mode='filtered', so it sees only the 0 hits.
    expect(disjunctive.facets.era).toEqual([
      { value: 'before-2025', count: 0 },
      { value: '2025', count: 0 },
      { value: '2026-plus', count: 0 },
    ]);

    // Check explicit null bucket vs literal 'null' string across all core items + range missing bucket.
    const withMissing = await runtime.search(
      {
        text: 'alpha',
        facetMode: 'self-excluding',
        where: { tier: 'core' },
        facets: [
          'category',
          'tenant',
          { field: 'price', ranges: priceRanges },
          { field: 'era', ranges: eraRanges },
        ],
      },
      admission,
    );
    expect(withMissing.totalHits).toBe(6);
    // d3 (null) + d4 (undefined) coalesce into { value: null, count: 2 }; d5 stays { value: 'null', count: 1 }.
    expect(withMissing.facets.category).toEqual([
      { value: null, count: 2 },
      { value: 'lighting', count: 1 },
      { value: 'null', count: 1 },
      { value: 'seating', count: 1 },
      { value: 'tables', count: 1 },
    ]);
    // Mandatory admission still excludes d8 (org-b private), leaving only d7 (org-b public) + org-a rows.
    expect(withMissing.facets.tenant).toEqual([
      { value: 'org-a', count: 5 },
      { value: 'org-b', count: 1 },
    ]);
    expect(withMissing.facets.price).toEqual([
      { value: 'under-100', count: 1 },
      { value: '100-to-500', count: 3 },
      { value: '500-plus', count: 1 },
      { value: null, count: 1 },
    ]);
    expect(withMissing.facets.era).toEqual([
      { value: 'before-2025', count: 1 },
      { value: '2025', count: 4 },
      { value: '2026-plus', count: 0 },
      { value: null, count: 1 },
    ]);

    // Filtering by category: null matches d3 (null) and d4 (omitted), NOT d5 (literal 'null').
    const onlyNull = await runtime.search(
      { where: { category: null }, facets: ['category'], facetMode: 'self-excluding' },
      admission,
    );
    expect(onlyNull.hits.map(({ document }) => document.id).sort()).toEqual(['d3', 'd4']);

    // Fail-closed validation checks.
    await expect(
      runtime.search({ facetMode: 'bogus' as never }, admission),
    ).rejects.toThrow(/facetMode/);
    await expect(
      runtime.search({ facets: ['category', 'category'] }, admission),
    ).rejects.toThrow(/requested more than once/);
    await expect(
      runtime.search({ facets: [{ field: 'title', ranges: [{ id: 'a', min: 'a' }] }] }, admission),
    ).rejects.toThrow(/does not support range faceting/);
    await expect(
      runtime.search({ facets: [{ field: 'price', ranges: [{ id: 'bad', min: 500, max: 100 }] }] }, admission),
    ).rejects.toThrow(/min < max/);
  });
});
