import { app, applicationGraphFor } from '../src/index.js';
import { type ApplicationQueryPrincipal, applicationQueryBindingForOperation } from '../src/application-queries.js';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

function fixture(authorize = ({ principal }: { readonly principal: ApplicationQueryPrincipal }) => principal.kind !== 'anonymous') {
  const application = app('standalone-read-classification', { namespace: 'standalone-read-classification' });
  const records = pgTable('classification_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const query = application.query('records.released.v1', {
    input: type({}), output: type({ ok: 'boolean' }), database, reads: [Record],
    authorize,
    run: async () => ({ ok: true }),
  });
  const graphQuery = () => {
    const graph = applicationGraphFor(application.composition);
    const node = graph?.nodes.find(candidate => candidate.id === 'query.records.released.v1');
    if (node?.kind !== 'query') throw new Error('Expected the original standalone query node.');
    return node;
  };
  return { query, graphQuery };
}

describe('standalone query explicit public classification', () => {
  it('defaults to authenticated application policy without inferring anonymous access', () => {
    const { query, graphQuery } = fixture(() => true);
    expect(query.operation.authority).toMatchObject({ classification: 'application-policy' });
    expect(query.operation.authority?.anonymousAccess).toBeUndefined();
    expect(graphQuery().authority?.anonymousAccess).toBeUndefined();
  });

  it('preserves the nominal binding, logical identity and authorizer across classification and replay', async () => {
    const { query, graphQuery } = fixture();
    const before = graphQuery();
    expect(query.public({ anonymous: true })).toBe(query);
    expect(applicationQueryBindingForOperation(query)).toBe(query);
    expect(query.id).toBe('records.released.v1');
    expect(query.operation).toMatchObject({ id: query.id, operation: 'query', transport: 'query',
      authority: { classification: 'public', anonymousAccess: true } });
    const after = graphQuery();
    expect(after).toEqual({ ...before, authority: query.operation.authority });
    expect(graphQuery()).toEqual(after);
    // Classification opens only the anonymous transport; this policy still denies the caller.
    await expect(query.authorize({ kind: 'anonymous', id: 'anonymous:records', audience: ['standalone-read-classification'],
      trustedContextDigest: 'context', catalogRevision: 'catalog', authorityRevision: 'revision',
      admittedAt: '2026-10-12T00:00:00.000Z', expiresAt: '2026-10-12T00:01:00.000Z',
      queryOperationId: 'archimancy://queries/records/operations/read', inputDigest: 'input' }, {})).resolves.toBe(false);
  });

  it('removes anonymous access on public() and refuses an invalid erased option without changing authority', () => {
    const { query, graphQuery } = fixture();
    query.public({ anonymous: true });
    graphQuery();
    expect(query.public()).toBe(query);
    expect(graphQuery().authority).toMatchObject({ classification: 'public' });
    expect(graphQuery().authority?.anonymousAccess).toBeUndefined();
    // @ts-expect-error anonymous classification accepts only explicit true, including at runtime.
    expect(() => query.public({ anonymous: false })).toThrow('only by query snapshots');
    expect(graphQuery().authority?.anonymousAccess).toBeUndefined();
  });
});
