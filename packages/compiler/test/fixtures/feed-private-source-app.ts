// Neutral public-authoring fixture: a feed whose source adapter reaches a selected provider-private runtime.
// `poll.fetch` calls the private operation through a module helper; `resync.page` calls one directly.
import { app, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, feed, privateProviderOperation, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

interface SourcePage { readonly items: readonly { readonly id: string; readonly value: string }[]; readonly cursor?: string; readonly more?: boolean }
interface SnapshotPage { readonly items: readonly { readonly id: string; readonly value: string }[]; readonly cursor?: string; readonly done: boolean }
interface PagedSource {
  readonly kind: 'neutral-paged-source';
  readonly pages: {
    read(request: { readonly cursor: string | undefined }): Promise<SourcePage>;
    snapshot(request: { readonly cursor: string | undefined }): Promise<SnapshotPage>;
  };
}
const accepts = (value: unknown): value is PagedSource => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'neutral-paged-source' && typeof Reflect.get(value, 'pages') === 'object';

const application = app('neutral-feed-source', { namespace: 'neutral-feed-system' });
const Source = defineApplicationProvider<PagedSource>({ interface: 'PagedSource', version: 'v1', accepts }).named('upstream');
const runtime = defineApplicationProviderRuntime(Source, {
  implementation: 'neutral-paged-source', validate: accepts,
  configuration: { partition: config.env.integer('NEUTRAL_SOURCE_PARTITION', { default: 0 }) },
  // The page's values come from the selected runtime's private configuration, so a poll proves the binding.
  construct: input => ({ kind: 'neutral-paged-source' as const, pages: {
    async read({ cursor }: { readonly cursor: string | undefined }) {
      return cursor === undefined ? { items: [{ id: 'first', value: `${input.configuration.partition}:first` }], cursor: `${input.configuration.partition}:after-first` } : { items: [] };
    },
    async snapshot() { return { items: [], done: true }; },
  } }),
});
const source = defineApplicationCapabilityImplementation(Source, {
  provider: { package: '@neutral/paged-source', export: 'source', version: '1.0.0' },
  configuration: { kind: 'neutral-paged-source' }, runtimeAdapter: '@neutral/paged-source/runtime',
  readiness: 'neutral.source.ready.v1', lifecycle: 'external', migration: 'neutral.source.migration.v1',
  maturity: 'experimental', value: runtime,
});
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'b'.repeat(64)}`,
  physical: { port: 25441, containerName: 'neutral-feed-db', volumeName: 'neutral-feed-data' } });
application.provide(TransactionalDatabase, primary);
application.profile('local', profile => { profile.provide(TransactionalDatabase, primary); profile.provide(Source, source); });

const Upstream = application.inject(Source);
const readSourcePage = privateProviderOperation<PagedSource, [{ readonly cursor: string | undefined }], Promise<SourcePage>>(Upstream, 'pages.read');
const readSnapshotPage = privateProviderOperation<PagedSource, [{ readonly cursor: string | undefined }], Promise<SnapshotPage>>(Upstream, 'pages.snapshot');

/** A module helper between the feed and the provider operation. */
async function nextPage(cursor: string | undefined) {
  return readSourcePage({ cursor });
}

export const Entries = feed('neutral.entries.v1', {
  item: type({ id: 'string', value: 'string' }),
  key: entry => entry.id,
  poll: { fetch: ({ cursor }) => nextPage(cursor) },
  resync: { page: request => readSnapshotPage({ cursor: request.cursor }) },
  async handle() {},
});
export const composition = application.composition;
