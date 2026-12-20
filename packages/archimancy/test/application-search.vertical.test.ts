// typecast-file-boundary: search authoring fixtures inspect promoted model facets whose runtime validation supplies the asserted generic shape.
import { relations } from 'drizzle-orm';
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import {
  compileApplicationMcpPlacementRoutes,
  compileApplicationOperationCatalog,
} from '@archimancy/compiler';
import { describe, expect, test } from 'vitest';
import {
  app,
  applicationGraphFor,
  Search,
  search,
  TransactionalDatabase,
} from '../src/application.js';
import { createApplicationRuntimeJsonSchemaValidator } from '../src/application-schema-validation.js';

function catalogSchema() {
  const categories = pgTable('search_categories', {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
  });
  const products = pgTable('search_products', {
    id: uuid('id').primaryKey(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id),
    title: text('title').notNull(),
    description: text('description'),
    marketValue: text('market_value').notNull(),
    createdAt: text('created_at').notNull(),
  });
  const categoriesRelations = relations(categories, ({ many }) => ({
    products: many(products),
  }));
  const productsRelations = relations(products, ({ one }) => ({
    category: one(categories, {
      fields: [products.categoryId],
      references: [categories.id],
    }),
  }));
  return {
    categories,
    products,
    schema: {
      categories,
      products,
      categoriesRelations,
      productsRelations,
    },
  };
}

describe('application search projections', () => {
  test('compiles model-bound and advanced declarations into one stable graph contract', () => {
    const { categories, products, schema } = catalogSchema();
    const providerDatabase = TransactionalDatabase.postgres({
      name: 'catalog-postgres',
    });
    const application = app('search-catalog', {
      namespace: 'search-catalog',
    });
    const database = application.database.postgres('catalog', { schema });
    application.provide(
      Search,
      Search.postgres({
        database: providerDatabase,
        maximumCandidateRows: 2_000,
      }),
    );
    const Category = application.model(categories, {
      name: 'Category',
      database,
    });
    const Product = application.model(products, {
      name: 'Product',
      database,
    });
    const categoryRelation = Product.$model.relations.category;
    if (!categoryRelation) throw new Error('Product.category relationship is missing.');
    const categoryName = search.path(
      Product,
      categoryRelation,
      Category.name,
    );
    const modelBound = Product.index(
      'product-search',
      search.text(Product.title, { boost: 4 }).as('title'),
      search.text(Product.description).as('description'),
      search.facet(categoryName).as('categoryName'),
      search.filter(Product.marketValue).as('marketValue'),
      search.filter(Product.createdAt).as('createdAt'),
    );
    const advanced = application.index(
      'product-search-advanced',
      { root: Product, identity: Product.id },
      search.text(Product.title).as('title'),
      search.facet(categoryName).as('categoryName'),
    );

    expect(modelBound.search.operation.id).toBe('product-search.search');
    expect(modelBound.fields.marketValue.desc()).toEqual({
      field: 'marketValue',
      direction: 'desc',
    });
    expect(modelBound.plan.logicalIdentity).toEqual({
      application: 'search-catalog',
      name: 'product-search',
    });
    expect(modelBound.plan.sourceFrontiers.map(({ model }) => model)).toEqual([
      'Category',
      'Product',
    ]);
    expect(
      modelBound.plan.inverseInvalidation.find(
        ({ sourceModel }) => sourceModel === 'Category',
      ),
    ).toMatchObject({
      affectedRoot: 'Product',
      lookup: 'foreignKey',
      relationships: ['category'],
    });
    expect(advanced.plan.root).toEqual(modelBound.plan.root);
    expect(advanced.plan.synchronization).toEqual(
      modelBound.plan.synchronization,
    );

    const graph = applicationGraphFor(application);
    expect(graph?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'index.product-search',
          kind: 'index',
          purpose: 'searchProjection',
          provider: expect.objectContaining({ interface: 'Search' }),
        }),
        expect.objectContaining({
          id: 'query.product-search.search',
          kind: 'query',
          publicId: 'product-search.search',
        }),
      ]),
    );
    expect(graph?.providerRequirements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          interface: 'Search',
          consumer: { nodeId: 'index.product-search' },
        }),
      ]),
    );
    const searchQuery = graph?.nodes.find(
      node => node.kind === 'query' && node.publicId === 'product-search.search',
    );
    expect(searchQuery?.kind === 'query'
      ? searchQuery.input.jsonSchema
      : undefined).toMatchObject({
      properties: {
        textMatch: { enum: ['websearch', 'substring'] },
        orderBy: {
          oneOf: [
            {
              properties: {
                field: { enum: expect.arrayContaining(['title', 'createdAt']) },
                direction: { enum: ['asc', 'desc'] },
              },
            },
            { type: 'array', minItems: 1, maxItems: 32 },
          ],
        },
      },
    });
    expect(searchQuery?.kind === 'query'
      ? searchQuery.output.jsonSchema
      : undefined).toMatchObject({
      required: expect.arrayContaining(['hits', 'totalHits', 'asOf']),
      properties: {
        totalHits: { type: 'integer', minimum: 0 },
        asOf: { type: 'string' },
      },
    });
  });

  test('compiles sharedWhen authorization rules into the search plan and rejects invalid targets', () => {
    const { products, schema } = catalogSchema();
    const application = app('search-shared-when', {
      namespace: 'search-shared-when',
    });
    const database = application.database.postgres('catalog', { schema });
    const defaultSearch = Search.postgres({
      database: TransactionalDatabase.postgres({ name: 'shared-postgres' }),
    });
    expect(defaultSearch.maximumCandidateRows).toBe(100_000);
    const largeSearch = Search.postgres({
      database: TransactionalDatabase.postgres({ name: 'large-postgres' }),
      maximumCandidateRows: 500_000,
    });
    expect(largeSearch.maximumCandidateRows).toBe(500_000);
    expect(() =>
      Search.postgres({
        database: TransactionalDatabase.postgres({ name: 'too-large-postgres' }),
        maximumCandidateRows: 1_000_001,
      }),
    ).toThrow(/maximumCandidateRows/);

    const Product = application.model(products, {
      name: 'Product',
      database,
    });
    const scopedOnly = application.index(
      'products-scoped',
      {
        root: Product,
        identity: Product.id,
        authorizationFields: ['createdAt'],
      },
      search.text(Product.title).as('title'),
      search.filter(Product.createdAt).as('createdAt'),
      search.filter(Product.marketValue).as('marketValue'),
    );
    const withShared = application.index(
      'products-shared',
      {
        root: Product,
        identity: Product.id,
        authorizationFields: ['createdAt'],
        sharedWhen: { field: 'marketValue', equals: 'public' },
      },
      search.text(Product.title).as('title'),
      search.filter(Product.createdAt).as('createdAt'),
      search.filter(Product.marketValue).as('marketValue'),
    );

    expect(withShared.plan.authorization.sharedWhen).toEqual({
      field: 'marketValue',
      equals: 'public',
    });
    expect(
      withShared.plan.fields.find(({ alias }) => alias === 'marketValue')
        ?.authorizationRelevant,
    ).toBe(true);
    expect(withShared.plan.revision.authorizationPlanRevision).not.toBe(
      scopedOnly.plan.revision.authorizationPlanRevision,
    );

    expect(() =>
      application.index(
        'products-bad-shared-field',
        {
          root: Product,
          identity: Product.id,
          sharedWhen: { field: 'title', equals: 'public' },
        },
        search.text(Product.title).as('title'),
      ),
    ).toThrow(/filter or facet field/);
    expect(() =>
      application.index(
        'products-missing-shared-field',
        {
          root: Product,
          identity: Product.id,
          sharedWhen: { field: 'missing', equals: 'public' },
        },
        search.text(Product.title).as('title'),
      ),
    ).toThrow(/filter or facet field/);
  });

  test('rejects an unaggregated many-valued relationship path', () => {
    const { categories, products, schema } = catalogSchema();
    const application = app('search-cardinality');
    const database = application.database.postgres('catalog', { schema });
    const Category = application.model(categories, {
      name: 'Category',
      database,
    });
    const Product = application.model(products, {
      name: 'Product',
      database,
    });
    const productsRelation = Category.$model.relations.products;
    if (!productsRelation) throw new Error('Category.products relationship is missing.');
    const productTitle = search.path(
      Category,
      productsRelation,
      Product.title,
    );
    expect(() =>
      Category.index(
        'category-search',
        // typecast: deliberately bypass the compile-time scalar guard to prove
        // the graph compiler independently rejects unaggregated fan-out.
        search.text(productTitle as never).as('productTitle'),
      ),
    ).toThrow(/requires search\.values\(\), search\.minimum\(\), search\.maximum\(\), or search\.count\(\)/);
  });

  test('keeps logical identity and revision independent of the export variable', () => {
    const { products, schema } = catalogSchema();
    const application = app('stable-search');
    const database = application.database.postgres('catalog', { schema });
    const Product = application.model(products, {
      name: 'Product',
      database,
    });
    const original = Product.index(
      'products',
      search.text(Product.title).as('title'),
    );
    const renamedExport = original;

    expect(renamedExport.name).toBe('products');
    expect(renamedExport.plan.revision.digest).toBe(
      original.plan.revision.digest,
    );
  });
});

describe('search operation classification', () => {
  test('classifies the search query node and its catalog operation as public', () => {
    const { products, schema } = catalogSchema();
    const application = app('search-classification', { namespace: 'search-classification' });
    const database = application.database.postgres('catalog', { schema });
    application.provide(Search, Search.postgres({
      database: TransactionalDatabase.postgres({ name: 'classification-postgres' }),
    }));
    const Product = application.model(products, { name: 'Product', database });
    const index = Product.index('product-titles', search.text(Product.title).as('title'));
    const queryNode = () => {
      const node = applicationGraphFor(application)?.nodes.find(
        (candidate) => candidate.id === 'query.product-titles.search',
      );
      if (node?.kind !== 'query') throw new Error('Expected the search query node.');
      return node;
    };
    expect(queryNode().authority?.classification).toBe('unclassified');

    expect(index.search.public()).toBe(index.search);

    expect(queryNode().authority).toMatchObject({ classification: 'public' });
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph.');
    // A reachable unclassified operation keeps a gateway unready; the
    // production catalog policy refuses it at compile.
    const catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
    expect(catalog.operations.find((operation) => operation.id.includes('product-titles'))
      ?.authority.classification).toBe('public');
  });

  test('exposes application.index(...).search through application.mcp with preserved authority, placement routing, and rich facet/filter schemas', () => {
    const items = pgTable('mcp_search_items', {
      id: uuid('id').primaryKey(),
      title: text('title').notNull(),
      category: text('category'),
      priceCents: integer('price_cents'),
      publishedOn: text('published_on'),
    });
    const application = app('search-mcp-catalog', { namespace: 'search-mcp-catalog' });
    const database = application.database.postgres('catalog', { schema: { items } });
    application.provide(Search, Search.postgres({
      database: TransactionalDatabase.postgres({ name: 'mcp-search-postgres' }),
    }));
    const Item = application.model(items, { name: 'Item', database });
    const CatalogSearch = application.index(
      'catalog-search',
      { root: Item, identity: Item.id },
      search.text(Item.title).as('title'),
      search.facet(Item.category).as('category'),
      search.filter(Item.priceCents).as('priceCents'),
      search.filter(Item.publishedOn).as('publishedOn'),
    );
    const SecondarySearch = application.index(
      'secondary-search',
      { root: Item, identity: Item.id },
      search.text(Item.title).as('title'),
      search.facet(Item.category).as('category'),
    );

    CatalogSearch.search.public({ anonymous: true });
    SecondarySearch.search.public({ anonymous: true });

    application.gateway('public-api', {
      queries: [CatalogSearch.search, SecondarySearch.search],
      deployment: {
        namespace: 'search-mcp-catalog',
        cursorSecret: { name: 'cursor-secret', key: 'key' },
        authenticate: async () => ({
          principal: {
            id: 'principal:anonymous',
            identity: {
              id: 'identity:anonymous',
              kind: 'human',
              issuer: 'https://identity.example.test',
              subject: 'anonymous',
            },
            kind: 'human',
            authenticationMethod: 'anonymous',
            audience: ['search-mcp-catalog'],
            catalogRevision: 'v1',
            authorityRevision: 'v1',
            trustedContextDigest: 'sha256:empty',
            admittedAt: '2026-12-01T00:00:00.000Z',
          },
          trustedContext: {},
        }),
      },
    });

    const mcp = application.mcp('public-catalog', {
      tools: [
        {
          name: 'search_catalog',
          operation: CatalogSearch.search,
          title: 'Search Catalog',
          description: 'Search public items with self-excluding facets and price ranges.',
        },
        SecondarySearch.search,
      ],
      resource: 'https://catalog.example.test/mcp',
      authorizationServers: ['https://identity.example.test'],
    });

    expect(mcp.tools.map((tool) => ({ name: tool.name, operationId: tool.operationId }))).toEqual([
      {
        name: 'search_catalog',
        operationId: 'archimancy://queries/catalog-search.search/operations/read',
      },
      {
        name: 'secondary-search.search',
        operationId: 'archimancy://queries/secondary-search.search/operations/read',
      },
    ]);

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph.');

    // Authority set on index.search must survive gateway + mcp builder replay.
    const catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
    const searchOperation = catalog.operations.find(
      (operation) => operation.id === 'archimancy://queries/catalog-search.search/operations/read',
    );
    expect(searchOperation?.authority).toMatchObject({
      classification: 'public',
      anonymousAccess: true,
    });
    expect(searchOperation?.transports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transport: 'mcp',
          server: 'public-catalog',
          mcp: expect.objectContaining({
            server: 'public-catalog',
            tool: 'search_catalog',
            title: 'Search Catalog',
          }),
        }),
      ]),
    );

    const routes = compileApplicationMcpPlacementRoutes(graph, catalog);
    expect(routes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serverName: 'public-catalog',
          tool: 'search_catalog',
          operationId: 'archimancy://queries/catalog-search.search/operations/read',
          receiver: expect.objectContaining({ nodeId: 'gateway.public-api' }),
        }),
        expect.objectContaining({
          serverName: 'public-catalog',
          tool: 'secondary-search.search',
          operationId: 'archimancy://queries/secondary-search.search/operations/read',
          receiver: expect.objectContaining({ nodeId: 'gateway.public-api' }),
        }),
      ]),
    );

    // Input JSON schema published to MCP accepts comparisons, facetMode, string facets, and range-band facets.
    if (!searchOperation) throw new Error('Expected catalog-search operation.');
    const validateInput = createApplicationRuntimeJsonSchemaValidator<Record<string, unknown>>(
      searchOperation.input.schema,
      'catalog-search.input',
    );
    expect(() =>
      validateInput({
        text: 'vintage',
        textMatch: 'substring',
        facetMode: 'self-excluding',
        where: {
          category: { in: ['books', null] },
          priceCents: { gte: 1000, lt: 5000 },
        },
        facets: [
          'category',
          { field: 'category', mode: 'self-excluding' },
          {
            field: 'priceCents',
            ranges: [
              { id: 'under-10', max: 1000 },
              { id: '10-to-50', min: 1000, max: 5000 },
              { id: '50-plus', min: 5000 },
            ],
          },
          {
            field: 'publishedOn',
            mode: 'filtered',
            ranges: [
              { id: 'before-2025', max: '2025-01-01' },
              { id: '2025-onward', min: '2025-01-01' },
            ],
          },
        ],
        limit: 20,
      }),
    ).not.toThrow();
    expect(() =>
      validateInput({
        facetMode: 'invalid-mode',
      }),
    ).toThrow();
    expect(() =>
      validateInput({
        facets: ['title'],
      }),
    ).toThrow();
  });
});
