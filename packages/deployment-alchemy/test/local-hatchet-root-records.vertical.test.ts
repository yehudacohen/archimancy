// typecast-file-boundary: Inert postgres.js begin/unsafe seams check the fixed reader. No connection, credentials, engine or provider authority. SQL execution is a separate claimed gate.
import { expect, it, vi } from 'vitest';
import { readLocalHatchetOperationalRootRecords as read } from '../src/local-hatchet-root-records.js';
const tenant = '10000000-0000-4000-8000-000000000001', a = '20000000-0000-4000-8000-000000000001', b = '20000000-0000-4000-8000-000000000002', workflow = '30000000-0000-4000-8000-000000000001';
const row = (runId = a, record = 'task') => ({ runId, tenantId: tenant, record, workflowId: workflow, input: { secret: 'private-data' } });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture(rows: unknown = [row()]) {
  const query = vi.fn(async (_text: string, _parameters?: unknown[]) => rows), settings: string[] = [];
  const unsafe = vi.fn(async (text: string, parameters?: unknown[]) => { if (text.startsWith('SET LOCAL')) { settings.push(text); return []; } return query(text, parameters); });
  const begin = vi.fn(async (_options: string, use: (tx: object) => Promise<unknown>) => use({ unsafe }));
  const sql = { begin } as unknown as Parameters<typeof read>[0];
  return { sql, begin, unsafe, query, settings };
}
it('reads fixed tenant/root parameters in one bounded read-only repeatable snapshot without payloads or idle promotion', async () => {
  const f = fixture([row(b, 'dag'), row(a)]), current = vi.fn(async () => {});
  const result = await read(f.sql, tenant, [b, a], current);
  expect(f.begin.mock.calls[0]?.[0]).toBe('isolation level repeatable read read only');
  expect(f.settings).toEqual(["SET LOCAL statement_timeout = '2000ms'", "SET LOCAL lock_timeout = '500ms'"]);
  const [text, parameters] = f.query.mock.calls[0] ?? []; expect(parameters).toEqual([tenant, JSON.stringify([a, b])]);
  expect(text).toContain('l.tenant_id = $1::uuid'); expect(text).toContain('t.tenant_id = $1::uuid'); expect(text).toContain('d.tenant_id = $1::uuid');
  expect(text).toContain('t.inserted_at = l.inserted_at'); expect(text).toContain('d.inserted_at = l.inserted_at');
  expect(text).toContain('t.external_id = r.run_id'); expect(text).toContain('d.external_id = r.run_id'); expect(text).toContain('LIMIT 129');
  expect(text).not.toMatch(/SELECT\s+\*|input|output|additional_metadata|worker_id|v1_olap|pg_terminate|\b(?:DELETE|UPDATE|INSERT)\b/iu);
  expect(result).toEqual({ kind: 'root-record-observation', sourceConsistency: 'operational-root-records-only', entries: [
    { runId: a, record: 'task', workflowId: workflow }, { runId: b, record: 'dag', workflowId: workflow },
  ] });
  expect(current).toHaveBeenCalledTimes(5); expect(JSON.stringify(result)).not.toContain('private');
  expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.entries)).toBe(true); expect(Object.isFrozen(result.entries[0])).toBe(true);
  for (const name of ['idle', 'complete', 'authority', 'childrenMaterialized', 'terminal', 'ingressCovered']) expect(result).not.toHaveProperty(name);
});
it('leaves absent or retained-away roots unobserved rather than treating them terminal', async () => {
  const f = fixture([{ runId: a, tenantId: null, record: 'unobserved', workflowId: null }]);
  expect((await read(f.sql, tenant, [a], async () => {})).entries).toEqual([{ runId: a, record: 'unobserved' }]);
});
it.each(['empty', 'limit', 'duplicate', 'case-duplicate', 'sparse', 'accessor', 'uuid', 'tenant'] as const)('refuses %s requests before currentness or SQL', async check => {
  const ids: string[] = [a]; let chosenTenant = tenant, getters = 0;
  switch (check) {
    case 'empty': ids.length = 0; break;
    case 'limit': ids.push(...Array(128).fill(b)); break;
    case 'duplicate': ids.push(a); break;
    case 'case-duplicate': ids[0] = 'abcdef00-0000-4000-8000-000000000001'; ids.push(ids[0].toUpperCase()); break;
    case 'sparse': Reflect.deleteProperty(ids, '0'); break;
    case 'accessor': Object.defineProperty(ids, '0', { get() { getters++; throw new Error('NEVER'); } }); break;
    case 'uuid': ids[0] = 'private-not-uuid'; break;
    case 'tenant': chosenTenant = 'private-not-tenant'; break;
  }
  const f = fixture(), current = vi.fn(async () => {}); await expect(read(f.sql, chosenTenant, ids, current)).rejects.toThrow('ROOT_RECORD_REQUEST_INVALID');
  expect(f.begin).not.toHaveBeenCalled(); expect(current).not.toHaveBeenCalled(); expect(getters).toBe(0);
});
it.each(['foreign-root', 'foreign-tenant', 'workflow', 'inconsistent', 'missing', 'extra', 'duplicate', 'accessor', 'sparse', 'unobserved-with-data'] as const)('refuses %s output without exposing its data', async check => {
  const value = row(), rows = [value]; let getters = 0;
  switch (check) {
    case 'foreign-root': value.runId = b; break;
    case 'foreign-tenant': value.tenantId = workflow; break;
    case 'workflow': value.workflowId = 'private-workflow'; break;
    case 'inconsistent': value.record = 'inconsistent'; break;
    case 'missing': rows.length = 0; break;
    case 'extra': rows.push(row(b)); break;
    case 'duplicate': rows.push(row()); break;
    case 'accessor': Object.defineProperty(value, 'workflowId', { get() { getters++; throw new Error('NEVER'); } }); break;
    case 'sparse': Reflect.deleteProperty(rows, '0'); break;
    case 'unobserved-with-data': value.record = 'unobserved'; break;
  }
  const f = fixture(rows); await expect(read(f.sql, tenant, check === 'duplicate' ? [a, b] : [a], async () => {})).rejects.toThrow(/^LOCAL_HATCHET_ROOT_RECORD_RESPONSE_INVALID$/u); expect(getters).toBe(0);
});
it('snapshots IDs before awaits and checks currentness after the transaction commits', async () => {
  const f = fixture(), entered = deferred(), proceed = deferred(), ids = [a]; let calls = 0, committed = false;
  const original = f.begin.getMockImplementation(); if (!original) throw new Error('NEUTRAL_BEGIN');
  f.begin.mockImplementation(async (...args) => { const value = await original(...args); committed = true; return value; });
  const current = async () => { if (++calls === 1) { entered.resolve(); await proceed.promise; } if (calls === 5) expect(committed).toBe(true); };
  const pending = read(f.sql, tenant, ids, current); await entered.promise; ids[0] = b; proceed.resolve(); await pending;
  expect(f.query.mock.calls[0]?.[1]).toEqual([tenant, JSON.stringify([a])]); expect(calls).toBe(5);
});
it.each([1, 2, 3, 4, 5])('preserves exact currentness failure at check %i and never returns an observation', async failureAt => {
  const f = fixture(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); let calls = 0;
  await expect(read(f.sql, tenant, [a], async () => { if (++calls === failureAt) throw cause; })).rejects.toBe(cause);
  if (failureAt <= 3) expect(f.query).not.toHaveBeenCalled();
});
it('withholds all driver error values including query parameters and raw SQL cause', async () => {
  const f = fixture(), cause = new Error('postgres://private:token@host secret-input'); f.query.mockRejectedValueOnce(cause);
  const failed = await read(f.sql, tenant, [a], async () => {}).catch(error => error);
  expect(failed).toMatchObject({ message: 'LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE' }); expect(failed).not.toHaveProperty('cause'); expect(String(failed)).not.toContain('private');
});
it('refuses an already-aborted read before SQL and discards a late read after authority loss', async () => {
  const f = fixture(), loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); loss.abort(cause);
  await expect(read(f.sql, tenant, [a], async () => {}, loss.signal)).rejects.toBe(cause); expect(f.begin).not.toHaveBeenCalled();
  const active = fixture(), entered = deferred(), proceed = deferred(), later = new AbortController();
  active.query.mockImplementationOnce(async () => { entered.resolve(); await proceed.promise; return [row()]; });
  const pending = read(active.sql, tenant, [a], async () => {}, later.signal); await entered.promise; later.abort(cause); proceed.resolve(); await expect(pending).rejects.toBe(cause);
});

it('normalizes request and response descriptor traps and does not read length getters', async () => {
  const f = fixture(), secret = new Error('private-descriptor-cause');
  const request = new Proxy([a], { getOwnPropertyDescriptor() { throw secret; } });
  await expect(read(f.sql, tenant, request, async () => {})).rejects.toThrow(/^LOCAL_HATCHET_ROOT_RECORD_REQUEST_INVALID$/u); expect(f.begin).not.toHaveBeenCalled();
  const response = fixture([new Proxy(row(), { getOwnPropertyDescriptor() { throw secret; } })]);
  const failed = await read(response.sql, tenant, [a], async () => {}).catch(error => error);
  expect(failed).toMatchObject({ message: 'LOCAL_HATCHET_ROOT_RECORD_RESPONSE_INVALID' }); expect(failed).not.toHaveProperty('cause'); expect(String(failed)).not.toContain('private');
  let gets = 0;
  const ids = new Proxy([a], { get() { gets++; throw secret; } });
  // A Promise resolving the inert driver's result must read then. Other
  // property reads (including length) remain trapped; descriptors are allowed.
  const rows = new Proxy([row()], { get(_target, key) { if (key === 'then') return undefined; gets++; throw secret; } });
  expect((await read(fixture(rows).sql, tenant, ids, async () => {})).entries[0]).toEqual({ runId: a, record: 'task', workflowId: workflow }); expect(gets).toBe(0);
});
