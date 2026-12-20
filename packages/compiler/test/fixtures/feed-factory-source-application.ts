// Neutral fixture support: the application, its profile and the partitioned source provider the factory feeds read.
import { app, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider, defineApplicationProviderRuntime, TransactionalDatabase } from '@archimancy/archimancy';

export interface Entry { readonly id: string; readonly value: string }
interface PartitionPage { readonly items: readonly Entry[]; readonly cursor?: string; readonly more?: boolean }
interface PartitionSnapshot { readonly items: readonly Entry[]; readonly cursor?: string; readonly done: boolean }
export interface PartitionedSource {
  readonly kind: 'neutral-partitioned-source';
  readonly pages: {
    read(partition: string, request: { readonly cursor: string | undefined }): Promise<PartitionPage>;
    snapshot(partition: string, request: { readonly cursor: string | undefined }): Promise<PartitionSnapshot>;
  };
}
const accepts = (value: unknown): value is PartitionedSource => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'neutral-partitioned-source' && typeof Reflect.get(value, 'pages') === 'object';

export const application = app('neutral-feed-factory', { namespace: 'neutral-feed-system' });
export const Source = defineApplicationProvider<PartitionedSource>({ interface: 'PartitionedSource', version: 'v1', accepts }).named('upstream');
const runtime = defineApplicationProviderRuntime(Source, {
  implementation: 'neutral-partitioned-source', validate: accepts,
  configuration: { tag: config.env.integer('NEUTRAL_SOURCE_TAG', { default: 0 }) },
  construct: input => ({ kind: 'neutral-partitioned-source' as const, pages: {
    async read(partition: string, { cursor }: { readonly cursor: string | undefined }) {
      return cursor === undefined
        ? { items: [{ id: `${partition}-first`, value: `${input.configuration.tag}:${partition}` }], cursor: `${partition}:after-first` }
        : { items: [] };
    },
    async snapshot() { return { items: [], done: true }; },
  } }),
});
export const sourceImplementation = defineApplicationCapabilityImplementation(Source, {
  provider: { package: '@neutral/partitioned-source', export: 'source', version: '1.0.0' },
  configuration: { kind: 'neutral-partitioned-source' }, runtimeAdapter: '@neutral/partitioned-source/runtime',
  readiness: 'neutral.source.ready.v1', lifecycle: 'external', migration: 'neutral.source.migration.v1',
  maturity: 'experimental', value: runtime,
});

const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'c'.repeat(64)}`,
  physical: { port: 25442, containerName: 'neutral-feed-factory-db', volumeName: 'neutral-feed-factory-data' } });
application.provide(TransactionalDatabase, primary);
application.profile('local', profile => { profile.provide(TransactionalDatabase, primary); profile.provide(Source, sourceImplementation); });
