import { describe, expect, it } from 'vitest';
import type { ApplicationGraphNode } from '../src/index.js';
import { applicationTransactionalDatabaseNodeId, sameApplicationTransactionalDatabase } from '../src/index.js';

const primary = 'provider.transactional-database.v1alpha1.primary';
const secondary = 'provider.transactional-database.v1alpha1.secondary';

function database(id: string, config: Record<string, unknown> = {}): ApplicationGraphNode {
  // typecast: a minimal provider node; identity resolution reads only kind, interface, id and config.
  return { id, kind: 'provider', name: id, stability: 'stable', interface: 'TransactionalDatabase', implementation: 'postgres', config } as unknown as ApplicationGraphNode;
}
function model(id: string, nodeId: string): ApplicationGraphNode {
  // typecast: a minimal model node; identity resolution reads only kind and database.
  return { id, kind: 'model', name: id, database: { interface: 'TransactionalDatabase', nodeId } } as unknown as ApplicationGraphNode;
}

describe('canonical TransactionalDatabase identity', () => {
  // An application whose default (`app.defaults({ database: primary })`) is an alias of a named binding.
  const aliased = [
    database(primary, { qualification: { name: 'primary' } }),
    database(secondary, { qualification: { name: 'secondary' } }),
    database('provider.transactional-database', { aliasOf: primary }),
  ];
  it.each([
    ['an explicit binding', primary, primary],
    ['another explicit binding', secondary, secondary],
    ['the application default node (models, feeds and stores without a database option)', 'provider.transactional-database', primary],
    ['the framework default literal (start, cron and authored schedules)', 'provider.TransactionalDatabase', primary],
  ])('resolves %s', (_kind, requested, expected) => {
    expect(applicationTransactionalDatabaseNodeId(aliased, requested)).toBe(expected);
  });

  it('follows an alias chain and stops at a cycle', () => {
    const chain = [database('provider.a', { aliasOf: 'provider.b' }), database('provider.b', { aliasOf: primary }), database(primary)];
    expect(applicationTransactionalDatabaseNodeId(chain, 'provider.a')).toBe(primary);
    const cycle = [database('provider.a', { aliasOf: 'provider.b' }), database('provider.b', { aliasOf: 'provider.a' })];
    expect(applicationTransactionalDatabaseNodeId(cycle, 'provider.a')).toBe('provider.b');
  });

  it('resolves the provider default without an application default', () => {
    const one = [database(primary, { qualification: { name: 'primary' } })];
    expect(applicationTransactionalDatabaseNodeId(one, 'provider.TransactionalDatabase')).toBe(primary);
    const unqualified = [database(primary, { qualification: { name: 'primary' } }), database('provider.other')];
    expect(applicationTransactionalDatabaseNodeId(unqualified, 'provider.TransactionalDatabase')).toBe('provider.other');
    const byModels = [database(primary, { qualification: { name: 'primary' } }), database(secondary, { qualification: { name: 'secondary' } }), model('model.a', secondary)];
    expect(applicationTransactionalDatabaseNodeId(byModels, 'provider.TransactionalDatabase')).toBe(secondary);
    const ambiguous = byModels.slice(0, 2);
    expect(applicationTransactionalDatabaseNodeId(ambiguous, 'provider.TransactionalDatabase')).toBeUndefined();
    expect(applicationTransactionalDatabaseNodeId([], 'provider.TransactionalDatabase')).toBeUndefined();
  });

  it('leaves a named reference the graph does not bind for its caller to refuse', () => {
    expect(applicationTransactionalDatabaseNodeId(aliased, 'provider.transactional-database.v1alpha1.missing')).toBe('provider.transactional-database.v1alpha1.missing');
  });

  it('compares references by identity, keeping distinct databases distinct', () => {
    expect(sameApplicationTransactionalDatabase(aliased, 'provider.transactional-database', primary)).toBe(true);
    expect(sameApplicationTransactionalDatabase(aliased, 'provider.TransactionalDatabase', 'provider.transactional-database')).toBe(true);
    expect(sameApplicationTransactionalDatabase(aliased, 'provider.transactional-database', secondary)).toBe(false);
    expect(sameApplicationTransactionalDatabase(aliased, undefined, undefined)).toBe(true);
    expect(sameApplicationTransactionalDatabase(aliased, primary, undefined)).toBe(false);
  });
});
