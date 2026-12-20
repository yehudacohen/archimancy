// typecast-file-boundary: the tests probe framework metadata the public types don't expose.
import { app, applicationGraphFor, applicationSatelliteEventProducer, applicationSatelliteSourceOf, Database, declareApplicationSatelliteEventProducer, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import { describe, expect, test } from 'vitest';

const streamOptions = (database: unknown) => ({
  database: database as never,
  retention: { maxAgeSeconds: 3_600 },
  partitionBy: ({ readingId }: { readingId: string }) => readingId,
  authorize: () => true,
});

describe('a relayed contract has one catalog producer (design 01, 3.6.2)', () => {
  test('after the prelude, a hub selection binds the satellite producer and any other source for the contract is refused', () => {
    const Relayed = event('neutral.guard-relayed.v1', { payload: type({ readingId: 'string' }) });
    declareApplicationSatelliteEventProducer(Relayed, 'field');
    expect(applicationSatelliteEventProducer(Relayed)).toEqual({ kind: 'satellite', id: 'field' });
    // Declaring the same satellite again is a no-op; a second satellite is a conflict.
    expect(declareApplicationSatelliteEventProducer(Relayed, 'field')).toEqual({ kind: 'satellite', id: 'field' });
    expect(() => declareApplicationSatelliteEventProducer(Relayed, 'other')).toThrow(/SATELLITE_EVENT_PRODUCER_CONFLICT/u);

    // Defect #6: a separate EventDefinition with the same id in another app in the same process never collides.
    const SeparateAppRelayed = event('neutral.guard-relayed.v1', { payload: type({ readingId: 'string' }) });
    expect(applicationSatelliteEventProducer(SeparateAppRelayed)).toBeUndefined();
    expect(() => declareApplicationSatelliteEventProducer(SeparateAppRelayed, 'other')).not.toThrow();

    const selecting = app('neutral-guard-hub');
    selecting.database.postgres('hub', { schema: {} });
    expect(() => selecting.events.of(Relayed)).not.toThrow();

    const declaring = app('neutral-guard-stream');
    const database = declaring.database.postgres('hub', { schema: {} });
    expect(() => declaring.stream(Relayed, streamOptions(database))).toThrow(/SATELLITE_EVENT_PRODUCER_CONFLICT: event neutral\.guard-relayed\.v1 is relayed by satellite field, so it has one catalog producer; another source \(event neutral\.guard-relayed\.v1\)/u);
  });
});

describe('forSatellites: the hub declares how a pulled source is scoped (design 01, 3.4)', () => {
  test('records the scope on the selection and refuses scope fields read from a relayed payload', () => {
    const Issued = event('neutral.scope-issued.v1', { payload: type({ visitId: 'string', workspaceId: 'string' }) });
    const Relayed = event('neutral.scope-relayed.v1', { payload: type({ readingId: 'string', workspaceId: 'string' }) });
    declareApplicationSatelliteEventProducer(Relayed, 'field');
    const application = app('neutral-scope-hub');
    application.database.postgres('hub', { schema: {} });

    const issued = application.events.of(Issued).forSatellites({ scope: 'workspace', fields: { workspace: 'workspaceId' } });
    expect(applicationSatelliteSourceOf(issued)).toEqual({ scope: 'workspace', fields: { workspace: 'workspaceId' } });
    const SiteScoped = event('neutral.scope-site.v1', { payload: type({ visitId: 'string', workspaceId: 'string', siteId: 'string' }) });
    const siteScoped = application.events.of(SiteScoped).forSatellites({ scope: 'site', fields: { workspace: 'workspaceId', site: 'siteId' } });
    expect(applicationSatelliteSourceOf(siteScoped)).toEqual({ scope: 'site', fields: { workspace: 'workspaceId', site: 'siteId' } });
    expect(() => application.events.of(Relayed).forSatellites({ scope: 'workspace', fields: { workspace: 'workspaceId' } }))
      .toThrow(/SATELLITE_SOURCE_SCOPE_FORGEABLE: forSatellites fields would read scope from neutral\.scope-relayed\.v1/u);
    const Other = event('neutral.scope-other.v1', { payload: type({ visitId: 'string' }) });
    expect(() => application.events.of(Other).forSatellites({ scope: 'everyone' as never })).toThrow(/SATELLITE_SOURCE_INVALID/u);
  });
});

describe('G5: an embedded PGlite store is a stream database', () => {
  test('a stream on a pglite binding is admitted, and its models connect through the provider', () => {
    const application = app('neutral-embedded-store');
    const provider = application.provide(TransactionalDatabase.named('local'), Database.postgres.pglite());
    const database = application.database.bind('local', { provider, schema: {} });
    const Noted = event('neutral.embedded-noted.v1', { payload: type({ readingId: 'string' }) });
    expect(() => application.stream(Noted, streamOptions(database))).not.toThrow();
    expect(applicationGraphFor(application)?.nodes.some(node => node.kind === 'stream' && node.name === 'neutral.embedded-noted')).toBe(true);
  });
});
