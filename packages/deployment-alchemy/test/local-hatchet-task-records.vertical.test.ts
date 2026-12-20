// typecast-file-boundary: Inert postgres.js transaction documents exercise the
// unselected fixed reader. Real SQL correlation is a separate bounded gate.
import { expect, it, vi } from 'vitest';
import { readLocalHatchetOperationalTaskRecords as read } from '../src/local-hatchet-task-records.js';
const tenant = '10000000-0000-4000-8000-000000000001', a = '20000000-0000-4000-8000-000000000001', b = '20000000-0000-4000-8000-000000000002';
const workflow = '30000000-0000-4000-8000-000000000001', version = '40000000-0000-4000-8000-000000000001', worker = '50000000-0000-4000-8000-000000000001';
const rawLinks = { pendingDagMatch: false, signalMatch: false, replayMatch: false, childTriggerMatch: false, taskChild: false, dagChildByExternalParent: false };
const noLinks = { signalMatch: 'unobserved', replayMatch: 'unobserved', childTriggerMatch: 'unobserved', taskChild: 'unobserved', dagChildByExternalParent: 'unobserved' };
const row = () => ({ ...rawLinks, rootRunId: a, tenantId: tenant, record: 'task', workflowId: workflow, workflowVersionId: version, member: 'task',
  taskRunId: a, retryCount: 2, runtime: 'current', runtimeRetryCount: 2, workerId: worker, evicted: false, input: 'private-data' });
const absent = (record = 'unobserved') => ({ ...rawLinks, rootRunId: a, tenantId: record === 'unobserved' ? null : tenant, record,
  workflowId: record === 'unobserved' ? null : workflow, workflowVersionId: record === 'unobserved' ? null : version, member: 'none',
  taskRunId: null, retryCount: null, runtime: 'unobserved', runtimeRetryCount: null, workerId: null, evicted: null });
function fixture(rows: unknown = [row()]) {
  const query = vi.fn(async (_text: string, _parameters?: unknown[]) => rows);
  const settings: string[] = [];
  const unsafe = vi.fn(async (text: string, parameters?: unknown[]) => {
    if (text.startsWith('SET LOCAL')) { settings.push(text); return []; } return query(text, parameters);
  });
  const begin = vi.fn(async (_options: string, use: (tx: object) => Promise<unknown>) => use({ unsafe }));
  return { sql: { begin } as unknown as Parameters<typeof read>[0], query, settings, begin };
}
it('reads fixed operational membership/current retry records in one read-only snapshot; never grants idle', async () => {
  const f = fixture(), current = vi.fn(async () => {}), observation = await read(f.sql, tenant, [a], current);
  expect(f.begin.mock.calls[0]?.[0]).toBe('isolation level repeatable read read only');
  expect(f.settings).toEqual(["SET LOCAL statement_timeout = '2000ms'", "SET LOCAL lock_timeout = '500ms'"]);
  const [sql, parameters] = f.query.mock.calls[0] ?? [];
  expect(parameters).toEqual([tenant, JSON.stringify([a])]);
  for (const predicate of ['tr.retry_count = m.retry_count', 'tr.task_inserted_at = m.task_inserted_at', 'm.dag_inserted_at = r.dag_inserted_at',
    't.inserted_at = m.task_inserted_at', 't.tenant_id = $1::uuid', 't.workflow_id = r.workflow_id', 't.workflow_version_id = r.workflow_version_id']) expect(sql).toContain(predicate);
  expect(sql).not.toMatch(/SELECT\s+\*|input|output|additional_metadata|v1_olap|pg_terminate|\b(?:DELETE|UPDATE|INSERT)\b/iu);
  expect(observation).toEqual({ kind: 'task-record-observation', sourceConsistency: 'operational-task-and-continuation-records-only', memberCoverage: 'observed-members-only', continuationCoverage: 'observed-links-without-parent-attempt',
    entries: [{ rootRunId: a, record: 'task', pendingDagMatch: 'unobserved', workflowId: workflow, workflowVersionId: version,
      tasks: [{ taskRunId: a, retryCount: 2, continuations: noLinks, runtime: { record: 'current', workerId: worker, evicted: false } }] }] });
  expect(current).toHaveBeenCalledTimes(5); expect(JSON.stringify(observation)).not.toContain('private');
  expect(Object.isFrozen(observation.entries[0]?.tasks[0]?.runtime)).toBe(true);
  for (const name of ['idle', 'complete', 'terminal', 'authority', 'childrenMaterialized']) expect(observation).not.toHaveProperty(name);
});
it.each(['unobserved', 'dag'])('keeps %s with no members unknown, never complete', async record => {
  const f = fixture([absent(record)]), result = await read(f.sql, tenant, [a], async () => {});
  expect(result.entries[0]?.record).toBe(record); expect(result.entries[0]?.tasks).toEqual([]);
});
it('reports observed DAG members and evicted/unassigned current runtime without claiming quiescence', async () => {
  const first = { ...row(), record: 'dag', taskRunId: b, workerId: null, evicted: true };
  const second = { ...row(), record: 'dag', runtime: 'unobserved', runtimeRetryCount: null, workerId: null, evicted: null };
  const result = await read(fixture([first, second]).sql, tenant, [a], async () => {});
  expect(result.entries[0]?.tasks).toEqual([
    { taskRunId: a, retryCount: 2, continuations: noLinks, runtime: { record: 'unobserved' } },
    { taskRunId: b, retryCount: 2, continuations: noLinks, runtime: { record: 'current', evicted: true } },
  ]);
});
it.each(['foreign-root', 'tenant', 'workflow', 'version', 'root-inconsistent', 'member-inconsistent', 'task-identity', 'old-retry', 'negative-retry',
  'fraction-retry', 'runtime-inconsistent', 'missing-runtime-data', 'worker', 'evicted', 'accessor', 'duplicate'] as const)('refuses %s result', async kind => {
  const value = row(), rows = [value]; let gets = 0;
  switch (kind) {
    case 'foreign-root': value.rootRunId = b; break;
    case 'tenant': value.tenantId = workflow; break;
    case 'workflow': value.workflowId = 'private'; break;
    case 'version': value.workflowVersionId = 'private'; break;
    case 'root-inconsistent': value.record = 'inconsistent'; break;
    case 'member-inconsistent': value.member = 'inconsistent'; break;
    case 'task-identity': value.taskRunId = b; break;
    case 'old-retry': value.runtimeRetryCount = 1; break;
    case 'negative-retry': value.retryCount = -1; break;
    case 'fraction-retry': value.retryCount = 0.5; break;
    case 'runtime-inconsistent': value.runtime = 'inconsistent'; break;
    case 'missing-runtime-data': value.runtime = 'unobserved'; break;
    case 'worker': value.workerId = 'private'; break;
    case 'evicted': Object.defineProperty(value, 'evicted', { value: 'private' }); break;
    case 'accessor': Object.defineProperty(value, 'retryCount', { get() { gets++; throw new Error('private'); } }); break;
    case 'duplicate': rows.push(row()); break;
  }
  await expect(read(fixture(rows).sql, tenant, [a], async () => {})).rejects.toThrow(/^LOCAL_HATCHET_TASK_RECORD_RESPONSE_INVALID$/u);
  expect(gets).toBe(0);
});
it('refuses mixed empty/member DAG rows, duplicate members and inconsistent root versions', async () => {
  for (const rows of [[absent('dag'), { ...row(), record: 'dag' }], [{ ...row(), record: 'dag' }, { ...row(), record: 'dag' }],
    [{ ...row(), record: 'dag' }, { ...row(), record: 'dag', taskRunId: b, workflowVersionId: workflow }]]) {
    await expect(read(fixture(rows).sql, tenant, [a], async () => {})).rejects.toThrow('RESPONSE_INVALID');
  }
});
it('refuses overflow as a distinct bounded class without a partial observation', async () => {
  await expect(read(fixture(Array(2049).fill(row())).sql, tenant, [a], async () => {})).rejects.toThrow('TASK_RECORD_LIMIT_EXCEEDED');
});
it('refuses malformed requests without currentness or SQL', async () => {
  const current = vi.fn(async () => {});
  for (const ids of [[], [a, a], ['invalid'], Array(129).fill(a)]) {
    const f = fixture(); await expect(read(f.sql, tenant, ids, current)).rejects.toThrow('REQUEST_INVALID'); expect(f.begin).not.toHaveBeenCalled();
  }
  const f = fixture(); await expect(read(f.sql, 'invalid', [a], current)).rejects.toThrow('REQUEST_INVALID'); expect(current).not.toHaveBeenCalled();
});
it.each([1, 2, 3, 4, 5])('preserves currentness failure at boundary %i including after commit', async at => {
  let calls = 0; const failure = new Error('owned-currentness-lost');
  await expect(read(fixture().sql, tenant, [a], async () => { if (++calls === at) throw failure; })).rejects.toBe(failure);
});
it('snapshots request IDs before awaits and normalizes raw driver/descriptor errors', async () => {
  const f = fixture(), ids = [a]; await read(f.sql, tenant, ids, async () => { ids[0] = b; });
  expect(f.query.mock.calls[0]?.[1]).toEqual([tenant, JSON.stringify([a])]);
  const raw = new Error('private SQL value'); f.query.mockRejectedValueOnce(raw);
  const failed = await read(f.sql, tenant, [a], async () => {}).catch(cause => cause);
  expect(failed.message).toBe('LOCAL_HATCHET_TASK_RECORD_READ_UNAVAILABLE'); expect(failed.cause).toBeUndefined();
  const proxy = new Proxy(row(), { getOwnPropertyDescriptor() { throw raw; } });
  await expect(read(fixture([proxy]).sql, tenant, [a], async () => {})).rejects.toThrow('RESPONSE_INVALID');
});
it('withholds late data after abort', async () => {
  const f = fixture(), controller = new AbortController(), failure = new Error('owned-cancelled');
  f.query.mockImplementationOnce(async () => { controller.abort(failure); return [row()]; });
  await expect(read(f.sql, tenant, [a], async () => {}, controller.signal)).rejects.toBe(failure);
});

it.each(['signalMatch', 'replayMatch', 'childTriggerMatch', 'taskChild', 'dagChildByExternalParent'] as const)('reports observed %s without inventing parent-attempt coverage', async key => {
  const value = { ...row(), [key]: true };
  const observation = await read(fixture([value]).sql, tenant, [a], async () => {});
  expect(observation.entries[0]?.tasks[0]?.continuations).toEqual({ ...noLinks, [key]: 'observed' });
  expect(observation.continuationCoverage).toBe('observed-links-without-parent-attempt');
  expect(Object.isFrozen(observation.entries[0]?.tasks[0]?.continuations)).toBe(true);
  expect(observation).not.toHaveProperty('idle'); expect(observation).not.toHaveProperty('childrenMaterialized');
});
it('reports a pending DAG trigger even before any member is observed', async () => {
  const observation = await read(fixture([{ ...absent('dag'), pendingDagMatch: true }]).sql, tenant, [a], async () => {});
  expect(observation.entries[0]).toEqual({ rootRunId: a, record: 'dag', workflowId: workflow, workflowVersionId: version, pendingDagMatch: 'observed', tasks: [] });
});
it.each(['pendingDagMatch', 'signalMatch', 'replayMatch', 'childTriggerMatch', 'taskChild', 'dagChildByExternalParent'] as const)('refuses malformed %s without truthiness coercion or accessors', async key => {
  for (const value of [null, 1, 'true']) {
    const bad = Object.defineProperty(row(), key, { value });
    await expect(read(fixture([bad]).sql, tenant, [a], async () => {})).rejects.toThrow('RESPONSE_INVALID');
  }
  let gets = 0; const bad = Object.defineProperty(row(), key, { get() { gets++; throw new Error('private'); } });
  await expect(read(fixture([bad]).sql, tenant, [a], async () => {})).rejects.toThrow('RESPONSE_INVALID'); expect(gets).toBe(0);
});
it('refuses continuation data without its owning task/DAG or with conflicting root flags', async () => {
  for (const rows of [[{ ...row(), pendingDagMatch: true }], [{ ...absent(), pendingDagMatch: true }],
    [{ ...absent('dag'), signalMatch: true }], [{ ...row(), record: 'dag', pendingDagMatch: true }, { ...row(), record: 'dag', taskRunId: b }]]) {
    await expect(read(fixture(rows).sql, tenant, [a], async () => {})).rejects.toThrow('RESPONSE_INVALID');
  }
});
it('accepts the full 2048 observed-member budget without a completeness grant', async () => {
  const rows = Array.from({ length: 2048 }, (_, index) => ({ ...row(), record: 'dag', taskRunId: `60000000-0000-4000-8000-${String(index).padStart(12, '0')}` }));
  const observation = await read(fixture(rows).sql, tenant, [a], async () => {});
  expect(observation.entries[0]?.tasks).toHaveLength(2048); expect(observation.memberCoverage).toBe('observed-members-only');
});
