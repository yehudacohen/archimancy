// Neutral fixture: a route callback using standard runtime globals and a module helper.
import { app, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('callback-globals-application');
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const database = Database.postgres.local();
const provider = application.provide(TransactionalDatabase, database);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(EventLog, EventLog.jetStream({ name: 'measured-events' }));
});
const records = pgTable('measured_records', { id: text('id').primaryKey() });
const relational = application.database.bind('records', { provider, schema: { records } });
const Authority = application.model(records, { name: 'Measured', database: relational });
function elapsedLabel(started: number) { return `${Math.max(0, Math.round(performance.now() - started))}ms`; }
async function measure(input: { id: string }) {
  const started = performance.now();
  const copy = structuredClone(input);
  await new Promise<void>(resolve => queueMicrotask(resolve));
  return { id: copy.id, label: elapsedLabel(started) };
}
export const Measure = Authority.view({
  input: type({ id: 'string' }), output: type({ id: 'string', label: 'string' }),
  database: relational, reads: [Authority], authorize: ({ principal }) => principal.id.length > 0,
}, measure);
export const composition = application.composition;
