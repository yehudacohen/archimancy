import { describe, expect, it } from 'vitest';
import { TransactionalDatabase, applicationPostgresClusterSpec } from '../src/application-providers.js';

describe('owned PostgreSQL connection capacity', () => {
  it('preserves explicit capacity in the provider and both CNPG ownership modes', () => {
    // typecast: Keep ownership and retention literals within the provider contract while exercising both modes.
    for (const ownership of ['application-graph', 'direct-provisioned'] as const) {
      const provider = TransactionalDatabase.postgres({ maxConnections: 256, ownership,
        // typecast: Keep ownership and retention literals within the provider contract while exercising both modes.
        ...(ownership === 'direct-provisioned' ? { lifecycle: { deletionPolicy: 'retain' as const } } : {}),
      });
      expect(provider.maxConnections).toBe(256);
      expect(applicationPostgresClusterSpec(provider, 'records').postgresql).toEqual({ parameters: { max_connections: '256' } });
    }
    expect(applicationPostgresClusterSpec(TransactionalDatabase.postgres(), 'records')).not.toHaveProperty('postgresql');
  });

  it('rejects malformed capacities and attempts to configure externally owned servers', () => {
    for (const value of [0, 3, -1, 4.5, '256', null, NaN, Infinity, 262144]) {
      const options = {};
      Reflect.set(options, 'maxConnections', value);
      expect(() => TransactionalDatabase.postgres(options)).toThrow('PostgreSQL maxConnections');
    }
    expect(() => TransactionalDatabase.postgres({ maxConnections: 256, provision: false })).toThrow('owned provisioned');
    expect(() => TransactionalDatabase.postgres({ maxConnections: 256, ownership: 'external', provision: false })).toThrow('owned provisioned');
  });
});
