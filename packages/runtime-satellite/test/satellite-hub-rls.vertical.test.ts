import { app, Database, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { satelliteHubModule } from '@archimancy/runtime-satellite/hub-server';
import { describe, expect, test } from 'vitest';

describe('the hub satellite module on a row-level-secured database', () => {
  test('its install-keyed framework tables are global, so a tenant-scoped hub can include it', () => {
    const workspace = trustedContext('workspaceId', { schema: type('string > 0') });
    const hub = app('neutral-tenant-hub');
    hub.database.bind('main', {
      provider: hub.provide(TransactionalDatabase.named('main'), Database.postgres.local({ access: postgres.rls({ context: workspace, column: 'workspaceId' }) })),
      schema: {},
    });
    expect(() => hub.include(satelliteHubModule(() => ({ relay: Object.freeze({}), decideQuarantined: Object.freeze({}) })))).not.toThrow();
  });
});
