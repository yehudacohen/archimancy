// typecast-file-boundary: Opt-in neutral partitioned SQL component, not a
// selected engine/migration or postgres.js transport. Requires a fresh canonical
// build, canonical host claim, bounded child and exact PID/group join outside.
import { expect, it } from 'vitest';
import type { readLocalHatchetOperationalTaskRecords } from '../src/local-hatchet-task-records.js';
it.skipIf(process.env.ARCHIMANCY_LOCAL_HATCHET_TASK_RECORD_SQL_GATE !== '1')('executes built task/DAG/current-attempt SQL and refuses inconsistent membership', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { PGlite } = await import('@electric-sql/pglite');
  // static-import-exception: exercises the built package output.
  const module: { readLocalHatchetOperationalTaskRecords: typeof readLocalHatchetOperationalTaskRecords } = await import(new URL('../dist/local-hatchet-task-records.js', import.meta.url).href);
  const read = module.readLocalHatchetOperationalTaskRecords, db = new PGlite();
  const tenant = '10000000-0000-4000-8000-000000000001', foreign = '10000000-0000-4000-8000-000000000002';
  const workflow = '30000000-0000-4000-8000-000000000001', version = '40000000-0000-4000-8000-000000000001';
  const worker = '50000000-0000-4000-8000-000000000001', id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const date = '2026-01-01T00:00:00Z', otherDate = '2026-01-02T00:00:00Z'; let remove = ''; let snapshots = 0;
  const sql = { begin: async (options: string, use: (tx: object) => Promise<unknown>) => {
    expect(options).toBe('isolation level repeatable read read only');
    return db.transaction(async tx => {
      await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return use({ unsafe: async (query: string, parameters?: unknown[]) => {
        if (query.startsWith('WITH requested')) {
          expect((await tx.query('SHOW transaction_read_only')).rows[0]).toEqual({ transaction_read_only: 'on' });
          expect((await tx.query('SHOW transaction_isolation')).rows[0]).toEqual({ transaction_isolation: 'repeatable read' }); snapshots++;
          if (remove) { expect(query.split(remove)).toHaveLength(2); query = query.replace(remove, remove === 't.tenant_id = $1::uuid AND t.dag_id = r.dag_id' ? 'TRUE AND t.dag_id = r.dag_id' : 'TRUE'); }
        }
        return (await tx.query(query, parameters)).rows;
      } });
    });
  } } as unknown as Parameters<typeof read>[0];
  const readRoot = async (n: number) => (await read(sql, tenant, [id(n)], async () => {})).entries[0];
  const task = async (n: number, options: { inserted?: string; tenant?: string; external?: number; workflow?: string; version?: string; dag?: number; dagInserted?: string } = {}) => {
    await db.query('INSERT INTO v1_task (id,inserted_at,tenant_id,external_id,workflow_id,workflow_version_id,retry_count,dag_id,dag_inserted_at) VALUES ($1,$2,$3,$4,$5,$6,2,$7,$8)', [n, options.inserted ?? date, options.tenant ?? tenant,
      id(options.external ?? n), options.workflow ?? workflow, options.version ?? version, options.dag ?? null, options.dag === undefined ? null : options.dagInserted ?? date]);
  };
  const runtime = async (n: number, retry: number, options: { inserted?: string; tenant?: string; worker?: string | null; evicted?: string | null } = {}) => {
    await db.query('INSERT INTO v1_task_runtime VALUES ($1,$2,$3,$4,$5,$6)', [n, options.inserted ?? date, retry, options.tenant ?? tenant,
      options.worker === undefined ? worker : options.worker, options.evicted ?? null]);
  };
  const lookup = async (n: number, kind: 'task' | 'dag', chosenTenant = tenant) => {
    await db.query('INSERT INTO v1_lookup_table VALUES ($1,$2,$3,$4,$5)', [chosenTenant, id(n), kind === 'task' ? n : null, kind === 'dag' ? n : null, date]);
    if (kind === 'dag') await db.query('INSERT INTO v1_dag (id,inserted_at,tenant_id,external_id,workflow_id,workflow_version_id) VALUES ($1,$2,$3,$4,$5,$6)', [n, date, tenant, id(n), workflow, version]);
  };
  try {
    await db.exec(`CREATE TABLE v1_lookup_table (tenant_id uuid NOT NULL, external_id uuid PRIMARY KEY, task_id bigint, dag_id bigint, inserted_at timestamptz NOT NULL);
      CREATE TABLE v1_task (id bigint, inserted_at timestamptz, tenant_id uuid, external_id uuid, workflow_id uuid, workflow_version_id uuid, retry_count integer, dag_id bigint, dag_inserted_at timestamptz, parent_task_id bigint, parent_task_inserted_at timestamptz, parent_task_external_id uuid, PRIMARY KEY(id,inserted_at)) PARTITION BY RANGE(inserted_at);
      CREATE TABLE v1_task_default PARTITION OF v1_task DEFAULT;
      CREATE TABLE v1_dag (id bigint, inserted_at timestamptz, tenant_id uuid, external_id uuid, workflow_id uuid, workflow_version_id uuid, parent_task_external_id uuid, PRIMARY KEY(id,inserted_at)) PARTITION BY RANGE(inserted_at);
      CREATE TABLE v1_dag_default PARTITION OF v1_dag DEFAULT;
      CREATE TABLE v1_dag_to_task (dag_id bigint, dag_inserted_at timestamptz, task_id bigint, task_inserted_at timestamptz, PRIMARY KEY(dag_id,dag_inserted_at,task_id,task_inserted_at));
      CREATE TABLE v1_task_runtime (task_id bigint, task_inserted_at timestamptz, retry_count integer, tenant_id uuid, worker_id uuid, evicted_at timestamptz, PRIMARY KEY(task_id,task_inserted_at,retry_count));
      CREATE TABLE v1_match (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, kind text NOT NULL, is_satisfied boolean NOT NULL DEFAULT false,
        trigger_dag_id bigint, trigger_dag_inserted_at timestamptz,
        signal_task_id bigint, signal_task_inserted_at timestamptz, signal_task_external_id uuid,
        trigger_existing_task_id bigint, trigger_existing_task_inserted_at timestamptz, trigger_external_id uuid,
        trigger_parent_task_id bigint, trigger_parent_task_inserted_at timestamptz, trigger_parent_task_external_id uuid);`);
    for (const n of [1, 2, 6, 15, 16]) { await task(n); await lookup(n, 'task', n === 6 ? foreign : tenant); }
    await runtime(1, 2); await runtime(2, 1); await runtime(15, 2, { tenant: foreign }); await runtime(16, 2, { inserted: otherDate });
    for (const n of [3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 17]) await lookup(n, 'dag');
    for (const n of [103, 104]) { await task(n, { dag: 3 }); await db.query('INSERT INTO v1_dag_to_task VALUES ($1,$2,$3,$4)', [3, date, n, date]); }
    await runtime(103, 2, { worker: null, evicted: date }); await runtime(104, 1);
    for (const n of [7, 8, 9, 10, 11, 12, 13, 14]) {
      if (n !== 8) await task(100 + n, { dag: n === 13 ? 999 : n, dagInserted: n === 14 ? otherDate : date,
        inserted: n === 9 ? otherDate : date, tenant: n === 10 ? foreign : tenant,
        workflow: n === 11 ? foreign : workflow, version: n === 12 ? foreign : version });
      await db.query('INSERT INTO v1_dag_to_task VALUES ($1,$2,$3,$4)', [n, n === 7 ? otherDate : date, 100 + n, date]);
    }
    expect((await readRoot(1))?.tasks[0]?.runtime).toEqual({ record: 'current', workerId: worker, evicted: false });
    expect((await readRoot(2))?.tasks[0]?.runtime).toEqual({ record: 'unobserved' }); // Old retry runtime is not current.
    expect((await readRoot(3))?.tasks.map(t => t.runtime)).toEqual([{ record: 'current', evicted: true }, { record: 'unobserved' }]);
    for (const n of [4, 7]) expect((await readRoot(n))?.tasks).toEqual([]); // No completeness/idle inference.
    for (const n of [5, 6]) expect((await readRoot(n))?.record).toBe('unobserved');
    expect((await readRoot(16))?.tasks[0]?.runtime).toEqual({ record: 'unobserved' }); // Wrong task partition is not current.
    for (const n of [8, 9, 10, 11, 12, 13, 14, 15]) await expect(readRoot(n)).rejects.toThrow('TASK_RECORD_RESPONSE_INVALID');
    // Execute equivalent SQL predicate removals. Retry mismatch is independently
    // refused by projection; other removed joins admit a wrong member/runtime.
    remove = 'tr.retry_count = m.retry_count'; await expect(readRoot(2)).rejects.toThrow('RESPONSE_INVALID'); remove = '';
    remove = 'tr.task_inserted_at = m.task_inserted_at'; expect((await readRoot(16))?.tasks[0]?.runtime.record).toBe('current'); remove = '';
    for (const [predicate, n] of [['m.dag_inserted_at = r.dag_inserted_at', 7], ['t.inserted_at = m.task_inserted_at', 9],
      ['t.tenant_id = $1::uuid', 10], ['t.workflow_id = r.workflow_id', 11], ['t.workflow_version_id = r.workflow_version_id', 12],
      ['t.dag_id = r.dag_id', 13], ['t.dag_inserted_at = r.dag_inserted_at', 14]] as const) {
      // The tenant predicate occurs once in roots and once in members; select
      // the member occurrence explicitly for this control.
      if (n === 10) remove = 't.tenant_id = $1::uuid AND t.dag_id = r.dag_id'; else remove = predicate;
      const result = await readRoot(n); expect(result?.tasks).toHaveLength(1); remove = '';
    }
    // Read pending continuation links in the SAME snapshot as membership/runtime.
    await db.query(`INSERT INTO v1_match (tenant_id,kind,signal_task_id,signal_task_inserted_at,signal_task_external_id) VALUES ($1,'SIGNAL',1,$2,$3)`, [tenant,date,id(1)]);
    await db.query(`INSERT INTO v1_match (tenant_id,kind,trigger_existing_task_id,trigger_existing_task_inserted_at,trigger_external_id) VALUES ($1,'TRIGGER',1,$2,$3)`, [tenant,date,id(1)]);
    await db.query(`INSERT INTO v1_match (tenant_id,kind,trigger_parent_task_id,trigger_parent_task_inserted_at,trigger_parent_task_external_id) VALUES ($1,'TRIGGER',1,$2,$3)`, [tenant,date,id(1)]);
    await task(900); await db.query('UPDATE v1_task SET parent_task_id=1,parent_task_inserted_at=$1,parent_task_external_id=$2 WHERE id=900', [date,id(1)]);
    await db.query('INSERT INTO v1_dag (id,inserted_at,tenant_id,external_id,workflow_id,workflow_version_id,parent_task_external_id) VALUES (900,$1,$2,$3,$4,$5,$6)', [date,tenant,id(900),workflow,version,id(1)]);
    expect((await readRoot(1))?.tasks[0]?.continuations).toEqual({ signalMatch:'observed',replayMatch:'observed',childTriggerMatch:'observed',taskChild:'observed',dagChildByExternalParent:'observed' });
    const noLinks = { signalMatch:'unobserved',replayMatch:'unobserved',childTriggerMatch:'unobserved',taskChild:'unobserved',dagChildByExternalParent:'unobserved' };
    let continuationControls = 0;
    // Each false link becomes observed only when its exact predicate is removed.
    for (const [columns,values,predicate,key] of [
      ['kind,tenant_id,signal_task_id,signal_task_inserted_at,signal_task_external_id', ['SIGNAL',tenant,2,otherDate,id(2)], 'sm.signal_task_inserted_at = m.task_inserted_at', 'signalMatch'],
      ['kind,tenant_id,signal_task_id,signal_task_inserted_at,signal_task_external_id', ['SIGNAL',foreign,2,date,id(2)], 'sm.tenant_id = $1::uuid', 'signalMatch'],
      ['kind,tenant_id,signal_task_id,signal_task_inserted_at,signal_task_external_id', ['SIGNAL',tenant,2,date,id(99)], 'sm.signal_task_external_id = m.task_run_id', 'signalMatch'],
      ['kind,tenant_id,is_satisfied,signal_task_id,signal_task_inserted_at,signal_task_external_id', ['SIGNAL',tenant,true,2,date,id(2)], 'sm.is_satisfied = FALSE', 'signalMatch'],
      ['kind,tenant_id,signal_task_id,signal_task_inserted_at,signal_task_external_id', ['TRIGGER',tenant,2,date,id(2)], "sm.kind = 'SIGNAL'", 'signalMatch'],
      ['kind,tenant_id,trigger_existing_task_id,trigger_existing_task_inserted_at,trigger_external_id', ['TRIGGER',tenant,2,otherDate,id(2)], 'rm.trigger_existing_task_inserted_at = m.task_inserted_at', 'replayMatch'],
      ['kind,tenant_id,trigger_existing_task_id,trigger_existing_task_inserted_at,trigger_external_id', ['TRIGGER',foreign,2,date,id(2)], 'rm.tenant_id = $1::uuid', 'replayMatch'],
      ['kind,tenant_id,trigger_parent_task_id,trigger_parent_task_inserted_at,trigger_parent_task_external_id', ['TRIGGER',tenant,2,otherDate,id(2)], 'cm.trigger_parent_task_inserted_at = m.task_inserted_at', 'childTriggerMatch'],
      ['kind,tenant_id,trigger_parent_task_id,trigger_parent_task_inserted_at,trigger_parent_task_external_id', ['TRIGGER',tenant,2,date,id(99)], 'cm.trigger_parent_task_external_id = m.task_run_id', 'childTriggerMatch'],
    ] as const) {
      // Fixed test-owned column sets only, never application/caller identifiers.
      const slots = values.map((_value,index) => `$${String(index+1)}`).join(',');
      const inserted = await db.query<{id:number}>(`INSERT INTO v1_match (${columns}) VALUES (${slots}) RETURNING id`, [...values]);
      expect((await readRoot(2))?.tasks[0]?.continuations).toEqual(noLinks);
      remove = predicate; expect((await readRoot(2))?.tasks[0]?.continuations[key]).toBe('observed'); remove = ''; continuationControls++;
      await db.query('DELETE FROM v1_match WHERE id=$1', [inserted.rows[0]?.id]);
    }
    await task(901); await db.query('UPDATE v1_task SET parent_task_id=2,parent_task_inserted_at=$1,parent_task_external_id=$2 WHERE id=901', [otherDate,id(2)]);
    expect((await readRoot(2))?.tasks[0]?.continuations.taskChild).toBe('unobserved');
    remove = 'ct.parent_task_inserted_at = m.task_inserted_at'; expect((await readRoot(2))?.tasks[0]?.continuations.taskChild).toBe('observed'); remove = ''; continuationControls++;
    await db.query('INSERT INTO v1_dag (id,inserted_at,tenant_id,external_id,workflow_id,workflow_version_id,parent_task_external_id) VALUES (901,$1,$2,$3,$4,$5,$6)', [date,foreign,id(901),workflow,version,id(2)]);
    expect((await readRoot(2))?.tasks[0]?.continuations.dagChildByExternalParent).toBe('unobserved');
    remove = 'cd.tenant_id = $1::uuid'; expect((await readRoot(2))?.tasks[0]?.continuations.dagChildByExternalParent).toBe('observed'); remove = ''; continuationControls++;
    await db.query(`INSERT INTO v1_match (tenant_id,kind,trigger_dag_id,trigger_dag_inserted_at) VALUES ($1,'TRIGGER',4,$2)`, [tenant,otherDate]);
    expect((await readRoot(4))?.pendingDagMatch).toBe('unobserved');
    remove = 'dm.trigger_dag_inserted_at = m.dag_inserted_at'; expect((await readRoot(4))?.pendingDagMatch).toBe('observed'); remove = ''; continuationControls++;
    await db.query('UPDATE v1_match SET trigger_dag_inserted_at=$1 WHERE trigger_dag_id=4', [date]);
    expect(await readRoot(4)).toMatchObject({ pendingDagMatch:'observed', tasks:[] });
    // Neutral before/after COMMITTED transition, not a concurrent-engine proof.
    await task(904, {dag:4});
    await db.transaction(async tx => {
      await tx.query('UPDATE v1_match SET is_satisfied=true WHERE trigger_dag_id=4');
      await tx.query('INSERT INTO v1_dag_to_task VALUES (4,$1,904,$1)', [date]);
    });
    const transitioned = await readRoot(4); expect(transitioned?.pendingDagMatch).toBe('unobserved'); expect(transitioned?.tasks).toHaveLength(1);
    // 2049 observed rows must refuse instead of silently returning a partial DAG.
    await db.query(`INSERT INTO v1_task (id,inserted_at,tenant_id,external_id,workflow_id,workflow_version_id,retry_count,dag_id,dag_inserted_at) SELECT g, $1::timestamptz, $2::uuid,
      ('20000000-0000-4000-8000-' || lpad(g::text,12,'0'))::uuid, $3::uuid, $4::uuid, 2, 17, $1::timestamptz FROM generate_series(1000,3048) g`, [date, tenant, workflow, version]);
    await db.query('INSERT INTO v1_dag_to_task SELECT 17, $1::timestamptz, g, $1::timestamptz FROM generate_series(1000,3048) g', [date]);
    await expect(readRoot(17)).rejects.toThrow('TASK_RECORD_LIMIT_EXCEEDED');
    await db.query('DELETE FROM v1_dag_to_task WHERE dag_id=17 AND task_id=3048');
    expect((await readRoot(17))?.tasks).toHaveLength(2048);
    await expect(db.transaction(async tx => { await tx.exec('SET TRANSACTION READ ONLY'); await tx.exec('DELETE FROM v1_task_runtime'); })).rejects.toMatchObject({ code: '25006' });
    console.info(JSON.stringify({ gate: 'neutral-operational-current-attempt-records', readOnlySnapshots: snapshots,
      positiveAndUnknownRoots: 8, structuralRefusals: 8, predicateControls: 9, continuationControls, overflowRefusals: 1, fullBudgetMembers: 2048,
      selectedEngine: false, postgresJsTransport: false, idleProof: false, completeDagProof: false, parentAttemptProof: false }));
  } finally { await db.close(); }
}, 30_000);
