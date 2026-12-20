import { createRequire } from 'node:module';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { type } from 'arktype';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { app, applicationGraphFor, module } from '../src/index.js';
import { field, model } from '../src/drizzle.js';

// ArkType JIT-compiles every finalized type through @ark/schema's CompiledFunction.
// Counting those compiles observes "a validator was built" without any framework hook.
// typecast: the test reads only CompiledFunction from ArkType's own schema package.
const arkSchema = createRequire(createRequire(import.meta.url).resolve('arktype'))('@ark/schema') as {
  readonly CompiledFunction: { prototype: { compile(): unknown } };
};
let compiles = 0;
const originalCompile = arkSchema.CompiledFunction.prototype.compile;
beforeEach(() => {
  compiles = 0;
  arkSchema.CompiledFunction.prototype.compile = function countedCompile(this: unknown) {
    compiles += 1;
    return originalCompile.call(this);
  };
});
afterEach(() => {
  arkSchema.CompiledFunction.prototype.compile = originalCompile;
});

setFlagsFromString('--expose-gc');
// typecast: --expose-gc makes the new context's global `gc` the collector function.
const collect = runInNewContext('gc') as () => void;
const liveHeap = () => {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
};

const modelCount = 100;
function wideModels(prefix: string) {
  return Object.fromEntries(Array.from({ length: modelCount }, (_, index) => {
    const name = `${prefix}_record_${index}`;
    return [name, model(name, {
      id: field.text('id').primaryKey(),
      title: field.text('title').notNull(),
      body: field.text('body'),
      count: field.integer('count').notNull().default(0),
      ratio: field.doublePrecision('ratio'),
      active: field.boolean('active').notNull().default(true),
      labels: field.jsonb('labels').$type<readonly string[]>().notNull().default([]),
      details: field.jsonb('details').$type<Record<string, unknown>>(),
      revision: field.text('revision').notNull(),
      createdAt: field.timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    })];
  }));
}

describe('lazy model schemas', () => {
  test('including a hundred models builds no validator until one is used', () => {
    const before = liveHeap();
    const schema = wideModels('lazy');
    const application = app('lazy-schema-fixture');
    const database = application.database.postgres('records', { schema: {} });
    const included = application.include(module('lazy-records', { schema }, () => {
      for (const record of Object.values(schema)) {
        // A view whose schemas are getters, and a create policy: neither builds a validator when declared.
        record.view('titled', {
          get input() { return type({ title: 'string' }); },
          get output() { return record.$model.schema.select.array(); },
          database,
          authorize: () => true,
          run: async () => [],
        });
        record.create.beforeCommit({}, async function requireTitle(target) {
          if (!target.value.title) throw new Error('title required');
        });
      }
      return { ...schema };
    }));
    const installCompiles = compiles;
    const installHeap = liveHeap() - before;

    expect(installCompiles).toBe(0);
    // Previewing the graph (as an included module may, to inspect what is declared) still builds none.
    const preview = applicationGraphFor(application);
    expect(preview?.nodes.filter(node => node.kind === 'model')).toHaveLength(modelCount);
    expect(compiles).toBe(0);
    // About 0.2 MiB per model with its view and policy once no validator is built (eagerly: about 3 MiB per model).
    expect(installHeap).toBeLessThan(40 * 1024 * 1024);

    const first = included.lazy_record_0;
    const second = included.lazy_record_1;
    if (!first || !second) throw new Error('fixture models were not included');
    const row = {
      id: 'r-1', title: 'first', body: null, count: 1, ratio: null, active: true,
      labels: ['a'], details: null, revision: '1', createdAt: '2026-01-01T00:00:00.000Z',
    };
    expect(first.$model.schema.select.assert(row)).toEqual(row);
    const firstUse = compiles;
    expect(firstUse).toBeGreaterThan(0);
    // Memoized: the same validator object, no further compile.
    expect(first.$model.schema.select).toBe(first.$model.schema.select);
    expect(first.$model.schema.select.assert(row)).toEqual(row);
    expect(compiles).toBe(firstUse);
    // Same errors and messages as an eagerly built validator.
    expect(() => first.$model.schema.select.assert({ ...row, count: 'one' })).toThrow('count must be a number (was a string)');
    expect(() => first.$model.schema.insert.assert({ ...row, labels: [() => 1] })).toThrow();
    expect(first.$model.schema.update.assert({ title: 'renamed' })).toEqual({ title: 'renamed' });
    // Building one model's validators builds no other model's.
    const afterOne = compiles;
    expect(second.$model.schema.select.assert(row)).toEqual(row);
    expect(compiles).toBeGreaterThan(afterOne);
    // Serializing the graph emits every declared contract schema, as before.
    const graph = applicationGraphFor(application.composition);
    expect(graph?.nodes.filter(node => node.kind === 'model')).toHaveLength(modelCount);
    const created = graph?.nodes.find(node => node.kind === 'command' && node.name === 'models.LazyRecord99.create.v1');
    expect(JSON.stringify(created)).toContain('"title"');
  }, 60_000);
});
