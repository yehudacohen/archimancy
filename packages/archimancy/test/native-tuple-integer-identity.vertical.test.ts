// typecast-file-boundary: compiler-owned model/event descriptors are narrowed once into the neutral test's owning SQL runtime.
import { PGlite } from '@electric-sql/pglite';
import { pgTable, primaryKey, text, integer, smallint, bigint, timestamp } from 'drizzle-orm/pg-core';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { ApplicationModelNode } from '@archimancy/core';
import { app, applicationGraphFor } from '../src/index.js';
import { applicationCommandSourceViolations } from '../src/application-route-source.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';
import { getRequiredDrizzleApplicationModelFacet, type ApplicationTableIdentity } from '../src/native-models.js';
import { nativeTupleIdentityForTable } from '../src/native-model-tuple-schema.js';
import { encodeNativeIdentity, decodeNativeIdentity, nativeIdentityPredicate, nativeIdentityProjection, nativeTupleKeySource, type NativeIdentityContract } from '../src/native-model-identity.js';
import { withApplicationNativeModelTransactionRuntime } from '../src/native-model-execution.js';
import { applicationModelMigrationSql, type ApplicationRuntimeModelContract } from '../src/application-models.js';
import { closePostgresModelCommandRuntime, executeFunctionNativePostgresModelEdit,
  type FunctionNativePostgresModelEditExecution, type PostgresModelCommandEventDefinition } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';

const adapter = vi.hoisted((): { client?: ApplicationPostgresSql } => ({}));
vi.mock('../src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => {
    if (!adapter.client) throw new Error('Missing owned PGlite fixture');
    return adapter.client;
  },
}));

const above = 2n ** 53n + 1n; // not representable as a JS number
const items = () => pgTable('items', {
  scope: text('scope').notNull(), generation: integer('generation').notNull(), key: text('key').notNull(), body: text('body').notNull(),
}, c => [primaryKey({ columns: [c.scope, c.generation, c.key] })]);
const ledger = () => pgTable('ledger', {
  scope: text('scope').notNull(), sequence: bigint('sequence', { mode: 'bigint' }).notNull(), key: text('key').notNull(), body: text('body').notNull(),
}, c => [primaryKey({ columns: [c.scope, c.sequence, c.key] })]);
const contract = (table: ReturnType<typeof items> | ReturnType<typeof ledger>, keys: readonly string[]): NativeIdentityContract =>
  ({ property: 'scope', column: 'scope', tuple: nativeTupleIdentityForTable(table, keys) });

describe('integer tuple identity columns', () => {
  it('discovers int2, int4 and lossless int8 key columns and refuses a lossy int8 number', () => {
    expect(nativeTupleIdentityForTable(items(), ['scope', 'generation', 'key']).fields.map(field => field.valueType)).toEqual(['text', 'int4', 'text']);
    expect(nativeTupleIdentityForTable(ledger(), ['scope', 'sequence', 'key']).fields.map(field => field.valueType)).toEqual(['text', 'int8', 'text']);
    const small = pgTable('small_items', { scope: text('scope').notNull(), slot: smallint('slot').notNull() }, c => [primaryKey({ columns: [c.scope, c.slot] })]);
    expect(nativeTupleIdentityForTable(small, ['scope', 'slot']).fields.map(field => field.valueType)).toEqual(['text', 'int2']);
    const lossy = pgTable('lossy_items', { scope: text('scope').notNull(), sequence: bigint('sequence', { mode: 'number' }).notNull() }, c => [primaryKey({ columns: [c.scope, c.sequence] })]);
    expect(() => nativeTupleIdentityForTable(lossy, ['scope', 'sequence'])).toThrow(/column-unqualified: lossy_items\.sequence .*mode: 'bigint'/u);
    expectTypeOf<ApplicationTableIdentity<ReturnType<typeof items>, readonly ['scope', 'generation', 'key']>>()
      .toEqualTypeOf<Readonly<{ scope: string; generation: number; key: string }>>();
    expectTypeOf<ApplicationTableIdentity<ReturnType<typeof ledger>, readonly ['scope', 'sequence', 'key']>>()
      .toEqualTypeOf<Readonly<{ scope: string; sequence: bigint; key: string }>>();
  });

  it('encodes canonically and losslessly, refuses wrong or out-of-range values, and matches the generated key callback', () => {
    const int4 = contract(items(), ['scope', 'generation', 'key']);
    const int8 = contract(ledger(), ['scope', 'sequence', 'key']);
    const row = { scope: 's', sequence: above, key: 'k' };
    const key = encodeNativeIdentity(int8, row);
    expect(decodeNativeIdentity(int8, key)).toEqual(['k', 's', above]);
    expect(encodeNativeIdentity(int8, { ...row, sequence: above + 1n })).not.toBe(key);
    expect(encodeNativeIdentity(int4, { scope: 's', generation: -0, key: 'k' })).toBe(encodeNativeIdentity(int4, { scope: 's', generation: 0, key: 'k' }));
    for (const generation of [1.5, 2 ** 31, -(2 ** 31) - 1, '7', 7n, Number.NaN]) {
      expect(() => encodeNativeIdentity(int4, { scope: 's', generation, key: 'k' })).toThrow('native-identity-invalid');
    }
    for (const sequence of [7, 2n ** 63n, -(2n ** 63n) - 1n, '7']) {
      expect(() => encodeNativeIdentity(int8, { ...row, sequence })).toThrow('native-identity-invalid');
    }
    const seven = encodeNativeIdentity(int4, { scope: 's', generation: 7, key: 'k' });
    for (const spelling of ['"07"', '"+7"', '"7.0"', '7']) {
      expect(() => decodeNativeIdentity(int4, seven.replace('"7"', spelling))).toThrow('native-identity-invalid');
    }
    expect(() => decodeNativeIdentity(int4, encodeNativeIdentity(int4, { scope: 's', generation: 0, key: 'k' }).replace('"0"', '"-0"'))).toThrow('native-identity-invalid');
    for (const [identity, logical, wrong] of [[int4, { scope: 's', generation: 7, key: 'k' }, { scope: 's', generation: '7', key: 'k' }],
      [int8, row, { ...row, sequence: Number(above) }]] as const) {
      expect(applicationCommandSourceViolations(nativeTupleKeySource(identity, false, { model: 'NeutralTuple', operation: 'update' }), 'key')).toEqual([]);
      // The source is a fixed compiler-owned callback over exact literal field descriptors.
      const create = Function(`return (${nativeTupleKeySource(identity, true, { model: 'NeutralTuple', operation: 'create' })});`)();
      const byIdentity = Function(`return (${nativeTupleKeySource(identity, false, { model: 'NeutralTuple', operation: 'update' })});`)();
      expect(create({ ...logical, body: 'b' })).toBe(encodeNativeIdentity(identity, logical));
      expect(byIdentity({ identity: logical })).toBe(encodeNativeIdentity(identity, logical));
      expect(() => byIdentity({ identity: wrong })).toThrow('native-identity-invalid');
    }
  });

  it('reads, pages in numeric order, edits and deletes int4 tuple rows through the public model surface', async () => {
    const application = app('neutral-integer-tuple');
    const fence = pgTable('fence', { id: text('id').primaryKey(), body: text('body').notNull() });
    const itemTable = items();
    const database = application.database.postgres('neutral', { schema: { fence, items: itemTable } });
    const Fence = application.model(fence, { name: 'NeutralFence', database, access: 'global', revision: false });
    const Items = application.model(itemTable, { name: 'NeutralItem', database, access: 'global', revision: false, identity: ['scope', 'generation', 'key'] as const });
    expect(getRequiredDrizzleApplicationModelFacet(Items).identity.encoding).toBe('canonical-tuple-v1');
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing registered fixture graph');
    const nodes = graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model');
    const runtime = (name: string) => {
      const node = nodes.find(candidate => candidate.name === name);
      if (!node?.runtime) throw new Error(`Missing registered runtime ${name}`);
      return node.runtime as ApplicationRuntimeModelContract;
    };
    const models = ['NeutralFence', 'NeutralItem'].map(runtime);
    const engine = new PGlite();
    const narrow = (raw: Pick<PGlite, 'query'>): ApplicationPostgresTransactionSql => ({
      json: value => JSON.stringify(value),
      async unsafe(query, parameters = []) { return (await raw.query<Record<string, unknown>>(query, [...parameters])).rows; },
    });
    try {
      await engine.exec(`CREATE TABLE fence (id text PRIMARY KEY, body text NOT NULL);
        INSERT INTO fence VALUES ('anchor', 'open');
        CREATE TABLE items (scope text NOT NULL, generation int4 NOT NULL, key text NOT NULL, body text NOT NULL, PRIMARY KEY (scope, generation, key));`);
      for (const model of models) await engine.exec(applicationModelMigrationSql(model));
      await engine.exec(frameworkMigrationSql(nodes));
      adapter.client = {
        unsafe: async (query, parameters = []) => narrow(engine).unsafe(query, parameters),
        async begin<TResult>(run: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>): Promise<TResult> {
          return engine.transaction(async tx => run(narrow(tx)));
        },
        json: value => JSON.stringify(value),
        async end() {},
      };
      const context = { values: {}, digest: 'a'.repeat(64), changeScopes: applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-fixture-only' }) };
      const edit = <T>(id: string, work: () => Promise<T>): Promise<T> => {
        const execution: FunctionNativePostgresModelEditExecution = {
          bindingId: 'neutral.fence.edit', model: models[0]!, models, outbox: [], databaseUrl: 'postgres://controlled-neutral-only',
          lifecycleEvents: { updated: Fence.events.updated as unknown as PostgresModelCommandEventDefinition, deleted: Fence.events.deleted as unknown as PostgresModelCommandEventDefinition },
          delivery: { id, idempotencyKey: id, input: { id }, recordedAt: '2000-01-01T00:00:00.000Z', context },
        };
        return withApplicationNativeModelTransactionRuntime({ edit: request => executeFunctionNativePostgresModelEdit(execution, request) }, () => Fence.edit('anchor', work));
      };
      // Lexical order would be 10, 2, 9.
      await edit('seed', async () => {
        for (const generation of [10, 2, 9]) await Items.insert({ scope: 's', generation, key: 'k', body: `g${generation}` });
        return {};
      });
      const read = await edit('read', async () => {
        const pages = async <T>(find: (cursor: unknown) => Promise<{ items: readonly { identity: T }[]; nextCursor?: unknown }>) => {
          const seen: T[] = [];
          let cursor: unknown;
          do { const page = await find(cursor); seen.push(...page.items.map(item => item.identity)); cursor = page.nextCursor; } while (cursor);
          return seen;
        };
        const itemPages = await pages(cursor => Items.findPage({ where: { scope: 's' }, limit: 1, ...(cursor ? { cursor: cursor as never } : {}) }));
        const found = await Items.find({ where: { scope: 's' }, limit: 10 });
        const item = await Items.get({ scope: 's', generation: 9, key: 'k' });
        return { itemPages: itemPages.map(identity => identity.generation), found: found.map(row => row.identity.generation),
          item: item && [item.identity, item.value.body] };
      });
      expect(read).toEqual({ itemPages: [2, 9, 10], found: [2, 9, 10], item: [{ scope: 's', generation: 9, key: 'k' }, 'g9'] });
      await edit('write', async () => {
        await Items.edit({ scope: 's', generation: 9, key: 'k' }, async target => { await target.update({ body: 'changed' }); });
        await Items.edit({ scope: 's', generation: 10, key: 'k' }, async target => { await target.delete(); });
        return {};
      });
      expect((await engine.query('SELECT generation, body FROM items ORDER BY generation')).rows)
        .toEqual([{ generation: 2, body: 'g2' }, { generation: 9, body: 'changed' }]);
    } finally {
      await closePostgresModelCommandRuntime(); delete adapter.client;
      await engine.close();
    }
  }, 60_000);

  it('selects int8 rows above 2^53 exactly and in numeric order through the owning SQL predicate', async () => {
    const identity = contract(ledger(), ['scope', 'sequence', 'key']);
    const engine = new PGlite();
    try {
      await engine.exec(`CREATE TABLE ledger (scope text NOT NULL, sequence int8 NOT NULL, key text NOT NULL, body text NOT NULL, PRIMARY KEY (scope, sequence, key));
        INSERT INTO ledger VALUES ('s', 9007199254741002, 'k', 'b'), ('s', 3, 'k', 'c'), ('s', 9007199254740993, 'k', 'a'), ('s', 9007199254740992, 'k', 'z');`);
      const key = encodeNativeIdentity(identity, { scope: 's', sequence: above, key: 'k' });
      const point = nativeIdentityPredicate(identity, key);
      expect((await engine.query(`SELECT body FROM ledger WHERE ${point.sql}`, [...point.parameters])).rows).toEqual([{ body: 'a' }]);
      // Paging continues from the decoded tuple compared in SQL, so order is numeric, not lexical over the key text.
      const columns = nativeIdentityProjection(identity);
      const placeholders = point.parameters.map((_, index) => `$${index + 1}`).join(', ');
      const rows = await engine.query(`SELECT sequence::text AS sequence FROM ledger WHERE (${columns}) > (${placeholders}) ORDER BY ${columns}`, [...point.parameters]);
      expect(rows.rows).toEqual([{ sequence: String(above + 9n) }]);
    } finally { await engine.close(); }
  });

  it('refuses Date-mode and bigint-mode model columns by table and column name', () => {
    const application = app('neutral-json-columns');
    const dated = pgTable('dated_items', { id: text('id').primaryKey(), seenAt: timestamp('seen_at', { withTimezone: true }).notNull() });
    const counted = pgTable('counted_items', { id: text('id').primaryKey(), total: bigint('total', { mode: 'bigint' }).notNull() });
    const stringDated = pgTable('string_dated_items', { id: text('id').primaryKey(), seenAt: timestamp('seen_at', { withTimezone: true, mode: 'string' }).notNull() });
    const database = application.database.postgres('neutral', { schema: { dated, counted, stringDated } });
    expect(() => application.model(dated, { name: 'NeutralDated', database, access: 'global' }))
      .toThrow(/native-column-json-unsupported: Native model table dated_items column seen_at .*mode: 'string'/u);
    expect(() => application.model(counted, { name: 'NeutralCounted', database, access: 'global' }))
      .toThrow(/native-column-json-unsupported: Native model table counted_items column total/u);
    expect(() => application.model(stringDated, { name: 'NeutralStringDated', database, access: 'global' })).not.toThrow();
  });
});
