// Neutral fixture: routes reach an imported feed through module helpers. `summary(await Entries.poll())` calls the
// feed in a helper call's argument; `pollNow()` calls it inside the helper; `pollSource(Entries)` passes the feed
// as a value to a helper that polls its parameter, and `forward(Entries)` hands it on to that helper. `Imported`
// passes the feed to a helper imported from another module. `Plain` is the direct control.
import { app, Database, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { Entries } from './feed.js';
import { restartThrough } from './helpers.js';

const application = app('neutral-feed-helper', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'c'.repeat(64)}`,
  physical: { port: 25443, containerName: 'neutral-feed-helper-db', volumeName: 'neutral-feed-helper-data' } });
application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => { profile.provide(TransactionalDatabase, primary); });
const Run = type({ handled: 'number', pages: 'number' });
const api = application.http('api');
const summary = ({ handled, pages }: Awaited<ReturnType<typeof Entries.poll>>) => ({ handled, pages });
async function pollNow() { return Entries.poll(); }
async function pollSource(source: typeof Entries) { return source.poll(); }
async function forward(feed: typeof Entries) { return pollSource(feed); }
export const Argument = api.post('argument', '/argument', { input: type({}), output: Run, authorize: () => true }, async () => summary(await Entries.poll()));
export const Helper = api.post('helper', '/helper', { input: type({}), output: Run, authorize: () => true }, async () => summary(await pollNow()));
export const Named = api.post('named', '/named', { input: type({}), output: Run, authorize: () => true }, async function namedRoute(_request, context) {
  context.signal.throwIfAborted();
  return summary(await Entries.resync());
});
export const Parameter = api.post('parameter', '/parameter', { input: type({}), output: Run, authorize: () => true }, async () => summary(await pollSource(Entries)));
export const Forwarded = api.post('forwarded', '/forwarded', { input: type({}), output: Run, authorize: () => true }, async () => summary(await forward(Entries)));
export const Plain = api.post('plain', '/plain', { input: type({}), output: Run, authorize: () => true }, async () => Entries.poll());
export const Imported = api.post('imported', '/imported', { input: type({}), output: Run, authorize: () => true }, async function importedRoute(_request, context) {
  context.signal.throwIfAborted();
  return restartThrough(Entries);
});
export { Entries };
export const composition = application.composition;
