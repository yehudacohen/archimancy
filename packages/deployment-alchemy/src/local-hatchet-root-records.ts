import type postgres from 'postgres';
import { types } from 'node:util';

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);
const requestInvalid = () => new Error('LOCAL_HATCHET_ROOT_RECORD_REQUEST_INVALID');
const responseInvalid = () => new Error('LOCAL_HATCHET_ROOT_RECORD_RESPONSE_INVALID');
const field = (value: unknown, key: string): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw responseInvalid();
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !('value' in descriptor)) throw responseInvalid();
  return descriptor.value;
};
/** Pinned v0.94.10 operational schema (785bb67c). No payloads, history floor,
 * OLAP, worker filter, task terminal predicate, queue/retry count or idle grant.
 * A lookup alone is insufficient: its exact partitioned task/DAG must exist.
 * Fixed identifiers + bound UUID/JSON data; never caller-supplied SQL. */
const rootRecordsSql = `WITH requested AS (
  SELECT jsonb_array_elements_text($2::jsonb)::uuid AS run_id
)
SELECT r.run_id::text AS "runId", l.tenant_id::text AS "tenantId",
  CASE WHEN l.external_id IS NULL THEN 'unobserved'
    WHEN l.task_id IS NOT NULL AND l.dag_id IS NULL AND t.id IS NOT NULL THEN 'task'
    WHEN l.dag_id IS NOT NULL AND l.task_id IS NULL AND d.id IS NOT NULL THEN 'dag'
    ELSE 'inconsistent' END AS "record",
  COALESCE(t.workflow_id, d.workflow_id)::text AS "workflowId"
FROM requested r
LEFT JOIN public.v1_lookup_table l ON l.external_id = r.run_id AND l.tenant_id = $1::uuid
LEFT JOIN public.v1_task t ON t.id = l.task_id AND t.inserted_at = l.inserted_at
  AND t.tenant_id = $1::uuid AND t.external_id = r.run_id
LEFT JOIN public.v1_dag d ON d.id = l.dag_id AND d.inserted_at = l.inserted_at
  AND d.tenant_id = $1::uuid AND d.external_id = r.run_id
ORDER BY r.run_id LIMIT 129`;
export interface LocalHatchetRootRecordObservation {
  readonly kind: 'root-record-observation';
  readonly sourceConsistency: 'operational-root-records-only';
  readonly entries: readonly Readonly<{ runId: string; record: 'unobserved' | 'task' | 'dag'; workflowId?: string }>[];
}

/** @internal Capture accepted candidates before any owner/physical await. */
function captureRootIds(runIds: readonly string[], minimum: number, maximum: number): readonly string[] {
  const ids: string[] = [];
  try {
    if (!Array.isArray(runIds)) throw requestInvalid();
    const length = Object.getOwnPropertyDescriptor(runIds, 'length')?.value;
    if (!Number.isSafeInteger(length) || length < minimum || length > maximum) throw requestInvalid();
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(runIds, String(index));
      if (!descriptor || !('value' in descriptor) || !uuid(descriptor.value)) throw requestInvalid();
      ids.push(descriptor.value.toLowerCase());
    }
    if (new Set(ids).size !== ids.length) throw requestInvalid();
  } catch { throw requestInvalid(); }
  return Object.freeze(ids.sort());
}

/** Fixed native SQL page bound remains unchanged. */
export function captureLocalHatchetRootRecordIds(runIds: readonly string[]): readonly string[] {
  return captureRootIds(runIds,1,128);
}
/** Child-supplied candidate DATA only; matching IDs confer no drain authority.
 * Match the maintained bounded exchange, including empty/unobserved history. */
export function captureLocalHatchetRootCandidateIds(runIds: readonly string[]): readonly string[] {
  if (types.isProxy(runIds)) throw requestInvalid();
  return captureRootIds(runIds,0,4096);
}

/** @internal The selected diagnostic owner supplies its OWN bounded/retired pool,
 * tenant/accepted IDs and currentness fence. This function creates no pool,
 * reads no credential and grants no selection authority. Ordinary admission/DEV
 * do not invoke this qualification read.
 * Positive root existence is NOT complete task/child materialization, terminal
 * state, whole-unit ingress coverage or engine idle. Missing rows stay unknown.
 * Driver begin/commit/retirement bounds remain the caller's responsibility. */
export async function readLocalHatchetOperationalRootRecords(sql: Pick<ReturnType<typeof postgres>, 'begin'>,
  tenantId: string, runIds: readonly string[], assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<LocalHatchetRootRecordObservation> {
  if (!uuid(tenantId)) throw requestInvalid();
  const ids = captureLocalHatchetRootRecordIds(runIds), tenant = tenantId.toLowerCase(), parameters = [tenant, JSON.stringify(ids)];
  let currentFailed = false, currentFailure: unknown, ownFailure: unknown;
  const current = async () => {
    try { signal?.throwIfAborted(); await assertCurrent(); signal?.throwIfAborted(); }
    catch (cause) { currentFailed = true; currentFailure = cause; throw cause; }
  };
  await current();
  try {
    const observation = await sql.begin('isolation level repeatable read read only', async transaction => {
      await current();
      await transaction.unsafe("SET LOCAL statement_timeout = '2000ms'");
      await transaction.unsafe("SET LOCAL lock_timeout = '500ms'");
      await current();
      const rows: unknown = await transaction.unsafe(rootRecordsSql, parameters);
      await current();
      try {
        if (!Array.isArray(rows) || Object.getOwnPropertyDescriptor(rows, 'length')?.value !== ids.length) throw responseInvalid();
        const entries = new Map<string, LocalHatchetRootRecordObservation['entries'][number]>();
        for (let index = 0; index < ids.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
          if (!descriptor || !('value' in descriptor)) throw responseInvalid();
          const row = descriptor.value, runId = field(row, 'runId'), record = field(row, 'record');
          const rowTenant = field(row, 'tenantId'), workflowId = field(row, 'workflowId');
          if (typeof runId !== 'string' || !ids.includes(runId) || entries.has(runId)) throw responseInvalid();
          if (record === 'unobserved') {
            if (rowTenant !== null || workflowId !== null) throw responseInvalid();
            entries.set(runId, Object.freeze({ runId, record }));
          } else {
            if ((record !== 'task' && record !== 'dag') || rowTenant !== tenant || !uuid(workflowId) || workflowId !== workflowId.toLowerCase()) throw responseInvalid();
            entries.set(runId, Object.freeze({ runId, record, workflowId }));
          }
        }
        return Object.freeze({ kind: 'root-record-observation' as const, sourceConsistency: 'operational-root-records-only' as const,
          entries: Object.freeze(ids.map(id => { const entry = entries.get(id); if (!entry) throw responseInvalid(); return entry; })) });
      } catch { const refusal = responseInvalid(); ownFailure = refusal; throw refusal; }
    });
    await current(); return observation;
  } catch (cause) {
    if (currentFailed && cause === currentFailure || ownFailure && cause === ownFailure) throw cause;
    signal?.throwIfAborted();
    // Driver/SQL errors can contain query, data or credential values. No cause
    // attachment or message classification; shape/selection failures fail closed.
    throw new Error('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE');
  }
}
