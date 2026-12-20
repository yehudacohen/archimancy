import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { expect, it } from 'vitest';
import { installCommandTrustedContexts } from '../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { snapshotFixtureSchema } from './fixtures/retained-snapshot-operations.js';

// PostgreSQL observation diagnostic only, not a recovery issuer or application
// rights fixture. Both policies and the context installer are owning source.
it('refuses a filtered source enumeration instead of treating two visible rows as the complete three-row source', async () => {
  const discovered = await discoverApplicationGraph(new URL('./fixtures/retained-snapshot-operations.ts', import.meta.url).pathname, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const source = graph.nodes.find(node => node.kind === 'model' && node.name === 'SnapshotSource');
  if (source?.kind !== 'model' || !source.runtime) throw new Error('Expected actual authored scoped source.');
  const sourceRuntime = source.runtime;
  const engine = new PGlite();
  try {
    await engine.exec((await generateMigration(generateDrizzleJson({}), generateDrizzleJson(snapshotFixtureSchema()))).join('\n'));
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    await engine.exec('CREATE ROLE snapshot_observer NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO snapshot_observer; GRANT SELECT ON ALL TABLES IN SCHEMA public TO snapshot_observer;');
    expect((await engine.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', ['snapshot_observer'])).rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    for (const [id, kind, scope] of [['alpha-one', 'alpha', 'workspace-one'], ['beta-one', 'beta', 'workspace-one'], ['unlisted-private', 'alpha', 'workspace-other']]) {
      await engine.query('INSERT INTO retained_snapshot_sources (id, kind, label, principal_scope, body, recorded_at) VALUES ($1,$2,$3,$4,$5,$6::timestamptz)',
        [id, kind, `label:${id}`, scope, `original:${id}`, '2026-09-28T12:00:00.123456Z']);
    }
    const query = 'SELECT id, to_jsonb(source_row)::text AS source_json FROM public.retained_snapshot_sources source_row ORDER BY id';
    const baseline = (await engine.query(query)).rows;
    expect(baseline).toHaveLength(3);
    const admitted = { values: { principalScope: 'workspace-one' }, digestSecret: 'source-observation-unit-context' };
    const scopedRead = async (errorOnFilter: boolean) => engine.transaction(async connection => {
      await connection.exec('SET LOCAL ROLE snapshot_observer');
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(sql, parameters = []) { return (await connection.query<Record<string, unknown>>(sql, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      };
      await installCommandTrustedContexts(transaction, [sourceRuntime], {
        values: admitted.values, digest: applicationAdmittedContextDigest(admitted), changeScopes: applicationRelationalChangeScopes(admitted),
      });
      await connection.exec(errorOnFilter ? 'SET LOCAL row_security = off' : 'SET LOCAL row_security = on');
      return (await connection.query<{ id: string; source_json: string }>(query)).rows;
    });
    expect((await scopedRead(false)).map(row => row.id)).toEqual(['alpha-one', 'beta-one']);
    await expect(scopedRead(true)).rejects.toThrow(/row.level security/u);
    expect((await engine.query(query)).rows).toEqual(baseline);
    expect((await scopedRead(false)).map(row => row.id)).toEqual(['alpha-one', 'beta-one']);
  } finally { await engine.close(); }
}, 60_000);
