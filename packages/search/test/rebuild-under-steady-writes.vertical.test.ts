// typecast-file-boundary: Drizzle PGlite and postgres.js share the executed PostgreSQL query builders; only their driver result types are restored at the test registration seam.
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import { pgTable, text } from 'drizzle-orm/pg-core';
import postgresClient from 'postgres';
import { expect, it } from 'vitest';
import {
  app, search, postgres, trustedContext, createApplicationRelationalContext,
  applicationRelationalFrameworkMigrationSql, createDeterministicApplicationSearchRuntime,
  createPostgresApplicationSearchRuntime, postgresApplicationSearchMigrationSql,
  type ApplicationDatabaseClient, type ApplicationSearchChangeSource,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationRelationalSearchSources, type ApplicationRelationalSearchSql } from '../src/index.js';

// A neutral access-scoped model whose shared rows also record a sanitized
// shared-scope copy of every change. Steady row writes during a rebuild and
// between synchronizations must be replayed incrementally: the index reaches
// `current` with no ARCHIMANCY_SEARCH_REBUILD_REQUIRED.
function neutralModel(name: string) {
  const notes = pgTable(`${name}_notes`, {
    id: text('id').primaryKey(), groupId: text('group_id').notNull(),
    visibility: text('visibility').notNull(), title: text('title').notNull(),
  });
  const application = app(name.replaceAll('_', '-'), { namespace: name.replaceAll('_', '-') });
  const database = application.database.postgres('notes', {
    schema: { notes },
    access: postgres.rls({ context: trustedContext('groupId', { schema: type('string') }), column: 'groupId' }),
  });
  const Note = application.model(notes, { name: 'Note', database,
    invalidation: { sharedWhen: { field: 'visibility', equals: 'shared' } } });
  const index = application.index(`${name.replaceAll('_', '-')}-search`, { root: Note, identity: Note.id },
    search.filter(Note.id).as('id'), search.text(Note.title).as('title'));
  const table = `CREATE TABLE ${name}_notes (id text PRIMARY KEY, group_id text NOT NULL, visibility text NOT NULL, title text NOT NULL)`;
  const models = [{ nodeId: index.plan.root.model.nodeId, name: 'Note', tableName: `${name}_notes`,
    identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }, { property: 'title', column: 'title' }], relationships: [] }];
  return { notes, database, Note, index, table, models };
}

/** Commits one row write after every change-source read the runtime makes. */
function writingAfterEachRead(changes: ApplicationSearchChangeSource, write: () => Promise<void>, writes: { remaining: number }): ApplicationSearchChangeSource {
  return {
    async read(after, limit) {
      const page = await changes.read(after, limit);
      if (writes.remaining > 0) { writes.remaining -= 1; await write(); }
      return page;
    },
  };
}

it('converges a rebuild and later synchronizations under steady shared-row writes without another rebuild', async () => {
  const engine = new PGlite();
  try {
    const model = neutralModel('steady_pglite');
    await engine.exec(model.table);
    await engine.exec(applicationRelationalFrameworkMigrationSql(model.database, [model.Note]));
    const db = drizzlePglite(engine, { schema: { notes: model.notes } });
    for (let index = 0; index < 20; index += 1) {
      await db.insert(model.notes).values({ id: `note-${String(index).padStart(2, '0')}`, groupId: 'group', visibility: 'shared', title: 'v0' });
    }
    const context = createApplicationRelationalContext({ databases: [{ binding: model.database, db: db as unknown as ApplicationDatabaseClient<typeof model.database.schema> }],
      admittedContext: { values: { groupId: 'group' }, digestSecret: 'neutral-test-only' } });
    let version = 0;
    const write = async () => {
      version += 1;
      const id = `note-${String(version % 20).padStart(2, '0')}`;
      const before = await context.get(model.Note, id);
      if (!before) throw new Error('Missing neutral note');
      await context.update(model.Note, before, { title: `v${version}` });
    };
    const connection = {
      async unsafe(query: string, parameters: readonly unknown[] = []) {
        return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      }, release() {},
    };
    const sources = createApplicationRelationalSearchSources<{ id: string; title: string }>({
      sql: { ...connection, async reserve() { return connection; } }, plan: model.index.plan, models: model.models });
    const writes = { remaining: 0 };
    const runtime = createDeterministicApplicationSearchRuntime({ logicalIndex: 'steady-search', indexRevision: 'neutral-v1',
      cursorSecret: 'neutral-search-secret-at-least-thirty-two-bytes', fields: { id: { kind: 'filter' }, title: { kind: 'text' } },
      ...sources, changes: writingAfterEachRead(sources.changes, write, writes), fanOutCeiling: 100 });
    const admission = { principalId: 'reader', contextDigest: 'group', authorizationVersion: 'v1', where: {} };

    writes.remaining = 10;
    await runtime.rebuild({ generation: 'steady', batchSize: 2 });
    writes.remaining = 30;
    for (let round = 0; round < 40 && (writes.remaining > 0 || runtime.state().state !== 'current'); round += 1) {
      await runtime.synchronize({ batchSize: 3, maximumBatches: 2 });
    }
    expect(writes.remaining).toBe(0);
    await expect(runtime.synchronize()).resolves.toMatchObject({ exhausted: true });
    expect(runtime.state()).toMatchObject({ state: 'current', activeGeneration: 'steady' });
    const titles = new Map((await runtime.search({ limit: 50 }, admission)).hits.map(hit => [hit.document.id, hit.document.title]));
    expect(titles.get(`note-${String(version % 20).padStart(2, '0')}`)).toBe(`v${version}`);
    expect(titles.size).toBe(20);
    await sources.close();
  } finally { await engine.close(); }
}, 30000);

const databaseUrl = process.env.ARCHIMANCY_POSTGRES_URL;
it.runIf(databaseUrl)('PostgreSQL search runtime catches up from its snapshot under steady writes and re-snapshots only after a model-wide change, without blocking probes', async () => {
  const name = `steady_live_${process.pid}`;
  const schema = `archimancy_search_${name}`;
  const sql = postgresClient(databaseUrl as string, { max: 6, prepare: false, onnotice: () => {} });
  const writer = postgresClient(databaseUrl as string, { max: 2, prepare: false, onnotice: () => {} });
  try {
    const model = neutralModel(name);
    await sql.unsafe(model.table);
    await sql.unsafe(applicationRelationalFrameworkMigrationSql(model.database, [model.Note]));
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    for (const statement of postgresApplicationSearchMigrationSql(schema)) await sql.unsafe(statement);
    // Drizzle replaces its client's JSON serializers; the search runtime keeps its own client.
    const db = drizzlePostgres(writer, { schema: { notes: model.notes } });
    for (let index = 0; index < 40; index += 1) {
      await db.insert(model.notes).values({ id: `note-${String(index).padStart(2, '0')}`, groupId: 'group', visibility: 'shared', title: 'v0' });
    }
    const context = createApplicationRelationalContext({ databases: [{ binding: model.database, db: db as unknown as ApplicationDatabaseClient<typeof model.database.schema> }],
      admittedContext: { values: { groupId: 'group' }, digestSecret: 'neutral-test-only' } });
    let version = 0;
    const write = async () => {
      version += 1;
      const id = `note-${String(version % 40).padStart(2, '0')}`;
      const before = await context.get(model.Note, id);
      if (!before) throw new Error('Missing neutral note');
      await context.update(model.Note, before, { title: `v${version}` });
    };
    const sources = createApplicationRelationalSearchSources<{ id: string; title: string }>({
      sql: sql as unknown as ApplicationRelationalSearchSql, plan: model.index.plan, models: model.models });
    const writes = { remaining: 0 };
    let modelWide = false;
    let snapshotsOpened = 0;
    const snapshot = {
      ...sources.snapshot,
      open() { snapshotsOpened += 1; return sources.snapshot.open(); },
      async read(snapshotId: string, cursor: string | undefined, limit: number) {
        const page = await sources.snapshot.read(snapshotId, cursor, limit);
        // Writes commit while the snapshot is read; one true model-wide
        // invalidation lands after the first snapshot only.
        await write();
        if (modelWide) {
          modelWide = false;
          await context.transaction(model.database, async ({ changes }) => { changes.invalidate(model.Note, { before: null, after: null }); });
        }
        return page;
      },
    };
    const runtime = await createPostgresApplicationSearchRuntime({ logicalIndex: 'steady-live', indexRevision: 'neutral-v1', sql, schema,
      cursorSecret: 'neutral-search-secret-at-least-thirty-two-bytes', fields: { id: { kind: 'filter' }, title: { kind: 'text' } },
      hydration: sources.hydration, snapshot, changes: writingAfterEachRead(sources.changes, write, writes), fanOutCeiling: 100 });
    let maximumLoopDelay = 0;
    let last = performance.now();
    const monitor = setInterval(() => { const now = performance.now(); maximumLoopDelay = Math.max(maximumLoopDelay, now - last - 20); last = now; }, 20);
    const rebuildErrors: unknown[] = [];
    try {
      modelWide = true;
      writes.remaining = 20;
      const rebuilt = await runtime.rebuild({ generation: 'steady', batchSize: 5 });
      // One re-snapshot after the model-wide change; ordinary writes took none.
      expect(snapshotsOpened).toBe(2);
      expect(rebuilt.sourceFrontier).toBeGreaterThan(0);
      writes.remaining = 40;
      for (let round = 0; round < 60 && (writes.remaining > 0 || runtime.state().state !== 'current'); round += 1) {
        try { await runtime.synchronize({ batchSize: 4, maximumBatches: 2 }); } catch (error) { rebuildErrors.push(error); }
      }
    } finally { clearInterval(monitor); }
    expect(rebuildErrors).toEqual([]);
    await expect(runtime.synchronize()).resolves.toMatchObject({ exhausted: true });
    expect(runtime.state()).toMatchObject({ state: 'current', activeGeneration: 'steady' });
    // The generated worker's probe answers synchronously from its loop state;
    // rebuild work must leave the event loop free well within its 1 s deadline.
    expect(maximumLoopDelay).toBeLessThan(250);
    const titles = new Map((await runtime.search({ limit: 50 }, { principalId: 'reader', contextDigest: 'group', authorizationVersion: 'v1', where: {} }))
      .hits.map(hit => [hit.document.id, hit.document.title]));
    expect(titles.size).toBe(40);
    expect(titles.get(`note-${String(version % 40).padStart(2, '0')}`)).toBe(`v${version}`);
    await runtime.close();
    await sources.close();
  } finally {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
    await sql.unsafe(`DROP TABLE IF EXISTS ${name}_notes`).catch(() => undefined);
    await writer.end({ timeout: 5 });
    await sql.end({ timeout: 5 });
  }
}, 60000);
