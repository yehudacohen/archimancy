// A public query is a customer read and must answer from the read model, so it
// keeps serving while the actor or workflow engine is unavailable. Neutral
// declarations only: no provider, database, engine or HTTP effects run.
import { actor, app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';

function fixture(name: string) {
  const application = app(name);
  const records = pgTable(`${name.replaceAll('-', '_')}_records`, { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Counter = application.actor(`${name}-counter.v1`, {
    key: type('string'),
    state: type({ count: 'number.integer >= 0' }),
    protocol: { read: actor.command({ input: type({}), output: type({ count: 'number.integer >= 0' }) }) },
  });
  Counter.on.initialize(() => ({ count: 0 }));
  Counter.on.read(async (turn) => turn.state());
  const ActorCount = Record.query({
    input: type({}), output: type({ count: 'number.integer >= 0' }), database, authorize: () => true,
    __generatedBindings: { 'Counter.read': Counter.read },
  }, async function actorCount() { return Counter.read('counter', {}); });
  const ListRecords = Record.query({ input: type({}), output: Record.schema.select.array(), database, authorize: () => true },
    function listRecords(_input, context) { return context.select(Record).orderBy((record) => record.id.asc()); });
  const catalog = () => {
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected graph');
    return compileApplicationOperationCatalog(graph, { requireClassified: false });
  };
  return { ActorCount, ListRecords, catalog };
}

describe('public reads and the engine', () => {
  it('refuses a public query whose callback calls an actor', () => {
    const { ActorCount, catalog } = fixture('public-actor-read');
    ActorCount.public({ anonymous: true });
    expect(catalog).toThrow(/^APPLICATION_PUBLIC_READ_ENGINE_DEPENDENCY: public query .* calls actor public-actor-read-counter\.v1\.read\./u);
  });

  it('accepts a public query over the read model and a non-public query that calls an actor', () => {
    const { ListRecords, catalog } = fixture('read-model-read');
    ListRecords.public({ anonymous: true });
    expect(catalog().operations.some((operation) => operation.kind === 'query' && operation.authority.classification === 'public')).toBe(true);
  });
});
