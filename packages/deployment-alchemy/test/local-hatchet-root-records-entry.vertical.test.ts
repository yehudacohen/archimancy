// typecast-file-boundary: Opt-in bounded SQL component. PGlite runs a neutral projection of pinned lookup/task/DAG tables, not the selected engine/migrations or postgres.js transport. The canonical host claim/build/child join are supplied by the external owner.
import { expect, it } from 'vitest';
import type { readLocalHatchetOperationalRootRecords } from '../src/local-hatchet-root-records.js';
const enabled = process.env.ARCHIMANCY_LOCAL_HATCHET_ROOT_RECORD_SQL_GATE === '1';
it.skipIf(!enabled)('executes the built fixed root reader against neutral partitioned SQL and rejects wrong tenant/partition/identity', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { PGlite } = await import('@electric-sql/pglite');
  // static-import-exception: exercises the built package output.
  const module: { readLocalHatchetOperationalRootRecords: typeof readLocalHatchetOperationalRootRecords } = await import(new URL('../dist/local-hatchet-root-records.js', import.meta.url).href);
  const read = module.readLocalHatchetOperationalRootRecords, db = new PGlite();
  const tenant = '10000000-0000-4000-8000-000000000001', foreign = '10000000-0000-4000-8000-000000000002', workflow = '30000000-0000-4000-8000-000000000001';
  const id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let remove = ''; const observed: object[] = [];
  const sql = { begin: async (options: string, use: (tx: object) => Promise<unknown>) => {
    expect(options).toBe('isolation level repeatable read read only');
    return db.transaction(async tx => {
      await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return use({ unsafe: async (query: string, parameters?: unknown[]) => {
        if (query.startsWith('WITH requested')) {
          const readOnly = (await tx.query('SHOW transaction_read_only')).rows[0];
          const isolation = (await tx.query('SHOW transaction_isolation')).rows[0];
          expect(readOnly).toEqual({ transaction_read_only: 'on' }); expect(isolation).toEqual({ transaction_isolation: 'repeatable read' });
          observed.push({ readOnly: true, repeatableRead: true });
          if (remove) { expect(query.split(remove)).toHaveLength(2); query = query.replace(remove, 'TRUE'); }
        }
        return (await tx.query(query, parameters)).rows;
      } });
    });
  } } as unknown as Parameters<typeof read>[0];
  try {
    await db.exec(`CREATE TABLE v1_lookup_table (tenant_id uuid NOT NULL, external_id uuid PRIMARY KEY, task_id bigint, dag_id bigint, inserted_at timestamptz NOT NULL);
      CREATE TABLE v1_task (id bigint, inserted_at timestamptz, tenant_id uuid, external_id uuid, workflow_id uuid, PRIMARY KEY(id, inserted_at)) PARTITION BY RANGE(inserted_at);
      CREATE TABLE v1_task_default PARTITION OF v1_task DEFAULT;
      CREATE TABLE v1_dag (id bigint, inserted_at timestamptz, tenant_id uuid, external_id uuid, workflow_id uuid, PRIMARY KEY(id, inserted_at)) PARTITION BY RANGE(inserted_at);
      CREATE TABLE v1_dag_default PARTITION OF v1_dag DEFAULT;`);
    for (let n = 1; n <= 12; n++) {
      if (n === 3) continue; // Genuinely absent root.
      const dag = n === 2 || n >= 10, table = dag ? 'v1_dag' : 'v1_task';
      // Fixed neutral table set only; no application/caller identifier.
      await db.query('INSERT INTO v1_lookup_table VALUES ($1,$2,$3,$4,$5)', [n === 4 ? foreign : tenant, id(n), dag ? null : n, dag ? n : null, '2026-01-01T00:00:00Z']);
      if (n === 5) continue; // Dangling lookup.
      await db.query(`INSERT INTO ${table} VALUES ($1,$2,$3,$4,$5)`, [n,
        n === 6 || n === 10 ? '2026-01-02T00:00:00Z' : '2026-01-01T00:00:00Z',
        n === 4 || n === 7 || n === 11 ? foreign : tenant, n === 8 || n === 12 ? id(99) : id(n), workflow]);
    }
    await db.query('UPDATE v1_lookup_table SET dag_id = task_id WHERE external_id = $1', [id(9)]); // Conflicting root kind.
    expect((await read(sql, tenant, [id(1), id(2), id(3), id(4)], async () => {})).entries).toEqual([
      { runId: id(1), record: 'task', workflowId: workflow }, { runId: id(2), record: 'dag', workflowId: workflow },
      { runId: id(3), record: 'unobserved' }, { runId: id(4), record: 'unobserved' },
    ]);
    for (const n of [5, 6, 7, 8, 9, 10, 11, 12]) await expect(read(sql, tenant, [id(n)], async () => {})).rejects.toThrow('ROOT_RECORD_RESPONSE_INVALID');
    // Equivalent predicate-removal controls execute real SQL. Each would now
    // falsely correlate a wrong partition/tenant/external identity with a root.
    for (const [predicate, n] of [['t.inserted_at = l.inserted_at', 6], ['t.tenant_id = $1::uuid', 7], ['t.external_id = r.run_id', 8],
      ['d.inserted_at = l.inserted_at', 10], ['d.tenant_id = $1::uuid', 11], ['d.external_id = r.run_id', 12]] as const) {
      remove = predicate;
      expect((await read(sql, tenant, [id(n)], async () => {})).entries[0]?.record).toBe(n < 10 ? 'task' : 'dag');
      remove = '';
    }
    await expect(db.transaction(async tx => { await tx.exec('SET TRANSACTION READ ONLY'); await tx.exec('DELETE FROM v1_lookup_table'); })).rejects.toMatchObject({ code: '25006' });
    expect(observed).toHaveLength(15);
    console.info(JSON.stringify({ gate: 'neutral-operational-root-records', positiveAndAbsentRoots: 4, structuralRefusals: 8, executedPredicateControls: 6, readOnlySnapshots: observed.length,
      selectedEngine: false, postgresJsTransport: false, idleProof: false }));
  } finally { await db.close(); }
}, 30_000);
