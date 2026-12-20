// typecast-file-boundary: inert Drizzle transport restores the public database shape; actual collectors, SQL generation and search runtime execute.
import { describe, expect, it } from 'vitest';
import { PgDialect, pgTable, text } from 'drizzle-orm/pg-core';
import {
  app, search, postgres, trustedContext, createApplicationRelationalContext,
  createDeterministicApplicationSearchRuntime, ApplicationSearchHistoryLossError,
  type ApplicationDatabaseClient,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationRelationalSearchSources } from '../src/index.js';

type Document = { id: string; title: string };
type Row = Record<string, unknown>;

function fixture() {
  const readings = pgTable('news_readings', {
    id: text('id').primaryKey(), organizationId: text('organization_id').notNull(),
    visibility: text('visibility').notNull(), title: text('title').notNull(),
  });
  const application = app('journal-search', { namespace: 'journal-search' });
  const database = application.database.postgres('news', {
    schema: { readings },
    access: postgres.rls({ context: trustedContext('organizationId', { schema: type('string') }), column: 'organizationId' }),
  });
  const Reading = application.model(readings, {
    name: 'Reading', database,
    invalidation: { sharedWhen: { field: 'visibility', equals: 'public' } },
  });
  const index = application.index('readings', { root: Reading, identity: Reading.id },
    search.filter(Reading.id).as('id'), search.text(Reading.title).as('title'));
  const journal: Row[] = [];
  const documents = new Map<string, Document>([['old', { id: 'old', title: 'Old news' }]]);
  let position = 0;
  let row = { id: 'old', organizationId: 'newsroom', visibility: 'private', title: 'Old news' };
  const dialect = new PgDialect();
  const tx = {
    async execute(statement: unknown) {
      const compiled = dialect.sqlToQuery(statement as never);
      if (compiled.sql.includes('INSERT INTO archimancy_model_changes')) {
        // Inert journal: each appended change is positioned as soon as it is recorded.
        for (const change of JSON.parse(String(compiled.params[0])) as Row[]) {
          position += 1;
          journal.push({ ...change, sequence: position, commit_position: position });
        }
      }
      return [];
    },
    select() { return { from() { return { where() { return { for() { return { async limit() { return [row]; } }; } }; } }; } }; },
    update() { return { set(patch: Partial<typeof row>) { return { where() { return { async returning() {
      row = { ...row, ...patch }; documents.set(row.id, { id: row.id, title: row.title }); return [row];
    } }; } }; } }; },
  };
  const db = { ...tx, async transaction<T>(run: (transaction: typeof tx) => Promise<T>) { return run(tx); } };
  const context = createApplicationRelationalContext({
    databases: [{ binding: database, db: db as unknown as ApplicationDatabaseClient<typeof database.schema> }],
    admittedContext: { values: { organizationId: 'newsroom' }, digestSecret: 'neutral-test-only' },
    now: () => new Date('2026-10-16T00:00:00Z'),
  });
  const reads: string[] = [];
  const connection = {
    async unsafe(query: string, parameters: readonly unknown[] = []): Promise<readonly Row[]> {
      reads.push(query);
      if (query.includes('AS high_watermark')) {
        // Inert journal transport, not PostgreSQL. Pin the actual generated
        // single-statement O(1) indexed LATERAL barrier SQL as well as exercising its public result.
        expect(query).toContain('unnest(ARRAY[\'Reading\']::text[])');
        expect(query).toContain('ORDER BY "retained"."commit_position" ASC');
        expect(query).toContain('ORDER BY "retained"."commit_position" DESC');
        expect(query).toContain('"retained"."operation" IN (\'invalidate\', \'reset\')');
        expect(query).toContain('"retained"."identity" IS NULL');
        expect(query).toContain("OR \"retained\".\"identity\" = 'null'::jsonb");
        expect(query).toContain('COALESCE("retention_invalidation_probe"."invalidation_position" + 1, 0)');
        expect(query).not.toContain('FILTER (');
        const relevant = journal.filter(item => item.model === 'Reading');
        const barrier = Math.max(0, ...relevant.filter(item => ['invalidate', 'reset'].includes(String(item.operation)) && item.identity === null).map(item => Number(item.commit_position)));
        const floor = Math.max(journal.length ? Number(journal[0]?.commit_position) : position + 1, barrier + 1);
        const page = relevant.filter(item => Number(item.commit_position) > Number(parameters[0])).slice(0, Number(parameters[1]));
        return (page.length ? page : [{ sequence: null }]).map(item => ({ ...item, high_watermark: position, retention_floor: floor }));
      }
      if (query.includes('SELECT position')) return [{ position }];
      if (query.includes('archimancy_position_model_changes()')) return [{ frontier: position }];
      if (query.includes('jsonb_build_object')) {
        let values = [...documents.values()].sort((a, b) => a.id.localeCompare(b.id));
        if (query.includes('ANY(')) values = values.filter(value => Array.isArray(parameters[0]) && parameters[0].includes(value.id));
        else if (parameters[0] !== undefined) values = values.filter(value => value.id > String(parameters[0]));
        const limit = /LIMIT (\d+)/.exec(query);
        if (limit) values = values.slice(0, Number(limit[1]));
        return values.map(document => ({ identity: document.id, document: { ...document } }));
      }
      if (query === 'BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY'
        || query === 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'
        || query === 'SET LOCAL "archimancy.search_projection" = \'v1\'' || query === 'COMMIT' || query === 'ROLLBACK') return [];
      throw new Error('Unexpected neutral SQL statement');
    },
    release() {},
  };
  const sources = createApplicationRelationalSearchSources<Document>({
    sql: { ...connection, async reserve() { return connection; } }, plan: index.plan,
    models: [{ nodeId: index.plan.root.model.nodeId, name: 'Reading', tableName: 'news_readings',
      identity: { property: 'id', column: 'id' },
      columns: [{ property: 'id', column: 'id' }, { property: 'title', column: 'title' }], relationships: [] }],
  });
  const runtime = createDeterministicApplicationSearchRuntime<Document>({
    logicalIndex: 'readings', indexRevision: 'neutral-revision', cursorSecret: 'neutral-search-secret-at-least-thirty-two-bytes',
    fields: { id: { kind: 'filter' }, title: { kind: 'text' } },
    ...sources, fanOutCeiling: 100,
  });
  return { Reading, database, context, journal, documents, reads, sources, runtime,
    async update(visibility: string) { return context.update(Reading, { identity: row.id, value: row }, { visibility, title: 'Current news' }); },
    append(operation: string, identity: unknown, model = 'Reading') {
      position += 1; journal.push({ sequence: position, commit_position: position, model, operation, identity, recorded_at: '2026-10-16T00:00:00Z' });
    },
  };
}
const admission = { principalId: 'reader', contextDigest: 'newsroom', authorizationVersion: 'v1', where: {} };

describe('relational shared journal search replay', () => {
  it('turns a real scalar-PK sharedWhen update into a snapshot barrier, then catches up without dropping documents', async () => {
    const f = fixture();
    await f.runtime.rebuild({ generation: 'before' });
    await f.update('public');
    expect(f.journal).toMatchObject([{ operation: 'update', identity: 'old' }, { operation: 'invalidate', identity: null }]);
    expect(f.journal[0]?.context_digest).not.toBe(f.journal[1]?.context_digest);
    // Barrier lies OUTSIDE a one-row page: it must still prevent partial replay.
    const page = await f.sources.changes.read(0, 1);
    expect(page).toEqual({ items: [], retentionFloor: 3, highWatermark: 2, exhausted: false });
    await expect(f.runtime.synchronize({ batchSize: 1 })).rejects.toMatchObject({ code: 'ARCHIMANCY_SEARCH_REBUILD_REQUIRED' });
    expect(f.runtime.state()).toMatchObject({ state: 'rebuildRequired', checkpoint: 0 });
    await f.runtime.rebuild({ generation: 'after', batchSize: 1 });
    expect((await f.runtime.search({}, admission)).hits.map(hit => hit.document)).toEqual([{ id: 'old', title: 'Current news' }]);
    expect(f.runtime.state()).toMatchObject({ state: 'current', checkpoint: 2 });
    await expect(f.runtime.synchronize()).resolves.toMatchObject({ applied: 0, exhausted: true, checkpoint: 2 });
    expect(f.reads).toContain('SET LOCAL "archimancy.search_projection" = \'v1\'');
    await f.sources.close();
  });

  it.each(['invalidate', 'reset'])('rebuilds on identity-free %s and removes stale documents through the snapshot', async operation => {
    const f = fixture();
    await f.runtime.rebuild({ generation: 'before' });
    f.documents.clear(); f.documents.set('new', { id: 'new', title: 'Replacement' });
    await f.context.transaction(f.database, async ({ changes }) => {
      if (operation === 'reset') changes.reset(f.Reading);
      else changes.invalidate(f.Reading, { before: null, after: null });
    });
    await expect(f.runtime.synchronize()).rejects.toBeInstanceOf(ApplicationSearchHistoryLossError);
    await f.runtime.rebuild({ generation: 'replacement' });
    expect((await f.runtime.search({}, admission)).hits.map(hit => hit.document.id)).toEqual(['new']);
    expect(f.runtime.state().state).toBe('current');
    await f.sources.close();
  });

  it('retains row-scoped scalar replay and rejects malformed row identity instead of inventing one', async () => {
    const f = fixture();
    await f.update('private');
    expect(f.journal).toHaveLength(1);
    const page = await f.sources.changes.read(0, 10);
    expect(page.items).toMatchObject([{ sourceIdentity: 'old', operation: 'update' }]);
    await f.runtime.synchronize();
    expect(f.runtime.state()).toMatchObject({ checkpoint: 1, state: 'current' });
    f.append('update', null);
    await expect(f.sources.changes.read(1, 10)).rejects.toThrow('scalar encoding');
    await f.sources.close();
  });

  it('does not turn an unrelated model reset into an indexed-model barrier', async () => {
    const f = fixture();
    f.append('update', 'old');
    await f.runtime.synchronize();
    f.append('reset', null, 'UnindexedModel');
    expect(await f.sources.changes.read(1, 10)).toEqual({ items: [], retentionFloor: 1, highWatermark: 2, exhausted: true });
    await expect(f.runtime.synchronize()).resolves.toMatchObject({ checkpoint: 2, exhausted: true });
    await f.sources.close();
  });

  it('refuses a rebuild overtaken by a new invalidation and preserves the serving generation', async () => {
    const f = fixture();
    await f.runtime.rebuild({ generation: 'before' });
    const readSnapshot = f.sources.snapshot.read;
    let invalidateDuringRead = true;
    f.sources.snapshot.read = async (...args) => {
      const page = await readSnapshot(...args);
      if (invalidateDuringRead) {
        invalidateDuringRead = false;
        await f.context.transaction(f.database, async ({ changes }) => changes.reset(f.Reading));
      }
      return page;
    };
    await expect(f.runtime.rebuild({ generation: 'overtaken' })).rejects.toBeInstanceOf(ApplicationSearchHistoryLossError);
    expect(f.runtime.state().activeGeneration).toBe('before');
    await f.runtime.rebuild({ generation: 'current' });
    expect(f.runtime.state()).toMatchObject({ activeGeneration: 'current', checkpoint: 2, state: 'current' });
    await f.sources.close();
  });

  it('can replay scalar and single-key identities after the last model-wide barrier', async () => {
    const f = fixture();
    f.append('invalidate', null);
    f.append('insert', 'new');
    f.append('delete', { id: 'old' });
    const page = await f.sources.changes.read(1, 10);
    expect(page).toMatchObject({ retentionFloor: 2, highWatermark: 3, exhausted: true,
      items: [{ sourceIdentity: 'new', operation: 'create' }, { sourceIdentity: 'old', operation: 'delete' }] });
    await f.sources.close();
  });

  it('uses short per-page READ COMMITTED snapshot transactions without holding a long-lived REPEATABLE READ transaction', async () => {
    const f = fixture();
    const opened = await f.sources.snapshot.open();
    const page = await f.sources.snapshot.read(opened.snapshotId, undefined, 10);
    expect(page.exhausted).toBe(true);
    await f.sources.snapshot.close(opened.snapshotId);
    expect(f.reads.some((statement) => statement.includes('REPEATABLE READ'))).toBe(false);
    expect(f.reads.filter((statement) => statement === 'BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY').length).toBeGreaterThanOrEqual(2);
    expect(f.reads.filter((statement) => statement === 'COMMIT').length).toBeGreaterThanOrEqual(2);
    await f.sources.close();
  });
});
