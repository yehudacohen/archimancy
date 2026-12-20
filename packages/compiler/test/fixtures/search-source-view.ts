// Neutral source-emission fixture verifying search-index-backed Model.view bindings.
import { ApplicationHost, app, ContainerRegistry, Database, EventLog, IdentityProvider, Search, search, TransactionalDatabase, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('search-source-view-fixture', { namespace: 'search-source-view-system' });
const Primary = TransactionalDatabase.named('primary');
application.profile('local', profile => {
  const postgres = Database.postgres.local({ context: 'search-source-view-fixture' });
  profile.provide(Primary, postgres);
  profile.provide(Search, Search.postgres({ database: postgres }));
  const events = EventLog.jetStream({ name: 'search-source-view-events', namespace: 'search-source-view-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'search-source-view-app', namespace: 'search-source-view-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));

const catalogItems = pgTable('catalog_items', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  category: text('category').notNull(),
});
const database = application.database.bind('catalog', {
  provider: application.inject(Primary),
  schema: { catalogItems },
  migrations: { path: './query-reader-migrations' },
});
const CatalogItem = application.model(catalogItems, { name: 'CatalogItem', database });
const CatalogDirectoryIndex = CatalogItem.index(
  'catalog-directory',
  search.text(CatalogItem.title).as('title'),
  search.filter(CatalogItem.category).as('category'),
);

const CatalogItemWithDirectory = CatalogItem.view('directory', {
  input: type({ 'q?': 'string', 'category?': 'string' }),
  output: type({
    titles: 'string[]',
    total: 'number',
  }),
  database,
  source: CatalogDirectoryIndex,
  authorize: async () => true,
  run: async ({ input, source }) => {
    const result = await source.search({
      ...(input.q !== undefined ? { text: input.q } : {}),
      ...(input.category ? { where: { category: input.category } } : {}),
    });
    return {
      titles: result.hits.map(hit => hit.document.title),
      total: result.totalHits,
    };
  },
});

const inheritedDirectory = CatalogItem.view(
  {
    input: type({ 'q?': 'string' }),
    output: type({ total: 'number' }),
    source: CatalogDirectoryIndex,
    authorize: async () => true,
  },
  async function inheritedDirectory(input, context) {
    const result = await context.source.search(
      input.q !== undefined ? { text: input.q } : {},
    );
    return { total: result.totalHits };
  },
);

application.gateway('catalog', {
  queries: [CatalogItemWithDirectory.directory, inheritedDirectory],
  deployment: {
    namespace: 'search-source-view-system',
    cursorSecret: { name: 'catalog-cursors', key: 'key' },
  },
});

export const composition = application.composition;
