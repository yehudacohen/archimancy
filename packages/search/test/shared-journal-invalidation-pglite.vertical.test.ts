// typecast-file-boundary: Drizzle PGlite shares the executed PostgreSQL query builders; only its driver result type is restored at the test registration seam.
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import {
  app, search, postgres, trustedContext, createApplicationRelationalContext,
  applicationRelationalFrameworkMigrationSql, createDeterministicApplicationSearchRuntime,
  type ApplicationDatabaseClient,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationRelationalSearchSources } from '../src/index.js';

// Entirely in-process, in-memory PostgreSQL WASM: no child, container, socket,
// persistent database or native host. This does not qualify postgres.js/RLS roles.
it('replays a scalar sharedWhen update incrementally; a true reset or model-wide invalidation still rebuilds', async () => {
  const engine = new PGlite();
  try {
    const readings = pgTable('search_news_readings', {
      id: text('id').primaryKey(), organizationId: text('organization_id').notNull(),
      visibility: text('visibility').notNull(), title: text('title').notNull(),
    });
    const application = app('search-journal-postgres', { namespace: 'search-journal' });
    const database = application.database.postgres('news', {
      schema: { readings },
      access: postgres.rls({ context: trustedContext('organizationId', { schema: type('string') }), column: 'organizationId' }),
    });
    const Reading = application.model(readings, { name: 'Reading', database,
      invalidation: { sharedWhen: { field: 'visibility', equals: 'public' } } });
    const index = application.index('news-search', { root: Reading, identity: Reading.id },
      search.filter(Reading.id).as('id'), search.text(Reading.title).as('title'));
    await engine.exec(`CREATE TABLE search_news_readings (id text PRIMARY KEY, organization_id text NOT NULL, visibility text NOT NULL, title text NOT NULL)`);
    await engine.exec(applicationRelationalFrameworkMigrationSql(database, [Reading]));
    const db = drizzle(engine, { schema: { readings } });
    await db.insert(readings).values({ id: 'news-1', organizationId: 'newsroom', visibility: 'private', title: 'Before' });
    const context = createApplicationRelationalContext({ databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'newsroom' }, digestSecret: 'neutral-test-only' } });
    const connection = {
      async unsafe(query: string, parameters: readonly unknown[] = []) {
        return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      }, release() {},
    };
    const sources = createApplicationRelationalSearchSources<{ id: string; title: string }>({
      sql: { ...connection, async reserve() { return connection; } }, plan: index.plan,
      models: [{ nodeId: index.plan.root.model.nodeId, name: 'Reading', tableName: 'search_news_readings',
        identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }, { property: 'title', column: 'title' }], relationships: [] }],
    });
    const runtime = createDeterministicApplicationSearchRuntime({ logicalIndex: 'news-search', indexRevision: 'neutral-v1',
      cursorSecret: 'neutral-search-secret-at-least-thirty-two-bytes', fields: { id: { kind: 'filter' }, title: { kind: 'text' } },
      ...sources, fanOutCeiling: 100 });
    const admission = { principalId: 'reader', contextDigest: 'newsroom', authorizationVersion: 'v1', where: {} };
    await runtime.rebuild({ generation: 'before' });
    const before = await context.get(Reading, 'news-1');
    if (!before) throw new Error('Missing neutral reading');
    await context.update(Reading, before, { visibility: 'public', title: 'After' });
    const journal = await engine.query<{ operation: string; identity: unknown; context_digest: string; shared_copy: boolean }>('SELECT operation, identity, context_digest, shared_copy FROM archimancy_model_changes ORDER BY commit_position');
    expect(journal.rows).toMatchObject([{ operation: 'update', identity: 'news-1', shared_copy: false }, { operation: 'invalidate', identity: null, shared_copy: true }]);
    expect(journal.rows[0]?.context_digest).not.toBe(journal.rows[1]?.context_digest);
    // The shared-scope copy names no row, but its row-level change is in the
    // access scope this projection reads: it is replayed, not a rebuild barrier.
    expect(await sources.changes.read(0, 1)).toMatchObject({ items: [{ sourceIdentity: 'news-1', commitPosition: 1 }], retentionFloor: 1, highWatermark: 2 });
    await expect(runtime.synchronize({ batchSize: 1 })).resolves.toMatchObject({ checkpoint: 2, applied: 1, exhausted: true });
    expect((await runtime.search({}, admission)).hits.map(hit => hit.document)).toEqual([{ id: 'news-1', title: 'After' }]);
    expect(runtime.state()).toMatchObject({ state: 'current', checkpoint: 2 });
    await expect(runtime.synchronize()).resolves.toMatchObject({ checkpoint: 2, applied: 0, exhausted: true });

    // Reset is not an invented row update: rebuilding must remove stale documents.
    await context.transaction(database, async ({ db: scoped, changes }) => {
      await scoped.delete(readings);
      changes.reset(Reading);
    });
    await expect(runtime.synchronize()).rejects.toMatchObject({ code: 'ARCHIMANCY_SEARCH_REBUILD_REQUIRED' });
    await runtime.rebuild({ generation: 'reset' });
    expect((await runtime.search({}, admission)).hits).toEqual([]);
    // Explicit null in the public collector is JSON null, whereas omitted
    // identity is SQL NULL. Neither is a scalar row identity.
    await context.transaction(database, async ({ changes }) => {
      changes.invalidate(Reading, { identity: null, before: null, after: null });
    });
    await expect(runtime.synchronize()).rejects.toMatchObject({ code: 'ARCHIMANCY_SEARCH_REBUILD_REQUIRED' });
    await runtime.rebuild({ generation: 'json-null' });
    expect(runtime.state().state).toBe('current');
    await sources.close();
  } finally { await engine.close(); }
}, 30000);

it('does not trigger false history-loss rebuilds when an indexed model has zero change-log rows while unrelated models advance the commit frontier', async () => {
  const engine = new PGlite();
  try {
    const readings = pgTable('search_quiet_readings', {
      id: text('id').primaryKey(),
      organizationId: text('organization_id').notNull(),
      title: text('title').notNull(),
    });
    const notes = pgTable('search_unrelated_notes', {
      id: text('id').primaryKey(),
      organizationId: text('organization_id').notNull(),
      body: text('body').notNull(),
    });
    const application = app('search-quiet-model-postgres', { namespace: 'search-quiet-model' });
    const database = application.database.postgres('news', {
      schema: { readings, notes },
      access: postgres.rls({ context: trustedContext('organizationId', { schema: type('string') }), column: 'organizationId' }),
    });
    const Reading = application.model(readings, { name: 'Reading', database });
    const Note = application.model(notes, { name: 'Note', database });
    const index = application.index('quiet-search', { root: Reading, identity: Reading.id },
      search.filter(Reading.id).as('id'), search.text(Reading.title).as('title'));
    await engine.exec(`CREATE TABLE search_quiet_readings (id text PRIMARY KEY, organization_id text NOT NULL, title text NOT NULL)`);
    await engine.exec(`CREATE TABLE search_unrelated_notes (id text PRIMARY KEY, organization_id text NOT NULL, body text NOT NULL)`);
    await engine.exec(applicationRelationalFrameworkMigrationSql(database, [Reading, Note]));
    const db = drizzle(engine, { schema: { readings, notes } });
    // Seed Reading directly (0 rows for Reading in archimancy_model_changes).
    await db.insert(readings).values([
      { id: 'r-1', organizationId: 'org-1', title: 'Alpha Guide' },
      { id: 'r-2', organizationId: 'org-1', title: 'Beta Guide' },
    ]);
    const context = createApplicationRelationalContext({
      databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
      admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'neutral-test-only' },
    });
    // Advance commit frontier via unrelated model invalidations before initial rebuild.
    for (let step = 0; step < 3; step += 1) {
      await context.transaction(database, async ({ changes }) => {
        changes.invalidate(Note, { before: null, after: null });
      });
    }
    const connection = {
      async unsafe(query: string, parameters: readonly unknown[] = []) {
        return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      },
      release() {},
    };
    const sources = createApplicationRelationalSearchSources<{ id: string; title: string }>({
      sql: { ...connection, async reserve() { return connection; } },
      plan: index.plan,
      models: [{
        nodeId: index.plan.root.model.nodeId,
        name: 'Reading',
        tableName: 'search_quiet_readings',
        identity: { property: 'id', column: 'id' },
        columns: [{ property: 'id', column: 'id' }, { property: 'title', column: 'title' }],
        relationships: [],
      }],
    });
    const runtime = createDeterministicApplicationSearchRuntime({
      logicalIndex: 'quiet-search',
      indexRevision: 'neutral-v1',
      cursorSecret: 'neutral-search-secret-at-least-thirty-two-bytes',
      fields: { id: { kind: 'filter' }, title: { kind: 'text' } },
      ...sources,
      fanOutCeiling: 100,
    });
    const admission = { principalId: 'reader', contextDigest: 'org-1', authorizationVersion: 'v1', where: {} };

    await runtime.rebuild({ generation: 'gen-1' });
    expect(runtime.state()).toMatchObject({ activeGeneration: 'gen-1', checkpoint: 3, state: 'current' });

    // Unrelated model writes + model-wide invalidations/resets advance the global commit frontier
    // while Reading still has ZERO rows in archimancy_model_changes.
    await context.transaction(database, async ({ changes }) => {
      changes.invalidate(Note, { before: null, after: null });
    });
    await context.transaction(database, async ({ changes }) => {
      changes.reset(Note);
    });
    const quietPage = await sources.changes.read(3, 100);
    expect(quietPage).toEqual({ items: [], retentionFloor: 1, highWatermark: 5, exhausted: true });
    await expect(runtime.synchronize()).resolves.toMatchObject({ applied: 0, checkpoint: 5, exhausted: true });
    expect(runtime.state()).toMatchObject({ activeGeneration: 'gen-1', checkpoint: 5, state: 'current' });

    // First-ever Reading row change arrives at commit_position = 6 (while global_min = 1):
    // must replay that single document incrementally without triggering a rebuild.
    const existing = await context.get(Reading, 'r-1');
    if (!existing) throw new Error('Missing neutral reading');
    await context.update(Reading, existing, { title: 'Alpha Guide Updated' });
    const incrementalPage = await sources.changes.read(5, 100);
    expect(incrementalPage).toMatchObject({
      retentionFloor: 1,
      highWatermark: 6,
      exhausted: true,
      items: [{ sourceIdentity: 'r-1', commitPosition: 6, operation: 'update' }],
    });
    await expect(runtime.synchronize()).resolves.toMatchObject({ applied: 1, checkpoint: 6, exhausted: true });
    expect(runtime.state()).toMatchObject({ activeGeneration: 'gen-1', checkpoint: 6, state: 'current' });
    expect((await runtime.search({ text: 'Updated' }, admission)).hits.map(hit => hit.document)).toEqual([
      { id: 'r-1', title: 'Alpha Guide Updated' },
    ]);

    // Genuine compaction of archimancy_model_changes advances the global retention floor and requires rebuild for stale checkpoints.
    await engine.query('DELETE FROM archimancy_model_changes WHERE commit_position < 5');
    expect(await sources.changes.read(2, 100)).toMatchObject({ retentionFloor: 5, highWatermark: 6 });

    await sources.close();
  } finally {
    await engine.close();
  }
}, 30000);
