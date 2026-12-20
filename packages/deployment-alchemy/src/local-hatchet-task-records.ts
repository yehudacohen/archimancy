import type postgres from 'postgres';
import { captureLocalHatchetRootRecordIds } from './local-hatchet-root-records.js';

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value);
const invalid = () => new Error('LOCAL_HATCHET_TASK_RECORD_RESPONSE_INVALID');
const field = (row: unknown, key: string): unknown => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
  const property = Object.getOwnPropertyDescriptor(row, key);
  if (!property || !('value' in property)) throw invalid(); return property.value;
};
/** Pinned v0.94.10 / 785bb67c operational tables. No payload, result, event
 * history, terminal predicate, worker filter, queue count or idle conclusion.
 * A DAG member must match both partitions, tenant and workflow/version. Runtime
 * belongs only to the task's CURRENT retry_count, never an old retry's row. */
const taskRecordsSql = `WITH requested AS (
  SELECT jsonb_array_elements_text($2::jsonb)::uuid AS run_id
), roots AS (
  SELECT r.run_id, l.tenant_id,
    CASE WHEN l.external_id IS NULL THEN 'unobserved'
      WHEN l.task_id IS NOT NULL AND l.dag_id IS NULL AND t.id IS NOT NULL THEN 'task'
      WHEN l.dag_id IS NOT NULL AND l.task_id IS NULL AND d.id IS NOT NULL THEN 'dag'
      ELSE 'inconsistent' END AS record,
    t.id AS task_id, t.inserted_at AS task_inserted_at, t.external_id AS task_run_id, t.retry_count,
    d.id AS dag_id, d.inserted_at AS dag_inserted_at,
    COALESCE(t.workflow_id, d.workflow_id) AS workflow_id,
    COALESCE(t.workflow_version_id, d.workflow_version_id) AS workflow_version_id
  FROM requested r
  LEFT JOIN public.v1_lookup_table l ON l.external_id = r.run_id AND l.tenant_id = $1::uuid
  LEFT JOIN public.v1_task t ON t.id = l.task_id AND t.inserted_at = l.inserted_at
    AND t.tenant_id = $1::uuid AND t.external_id = r.run_id
  LEFT JOIN public.v1_dag d ON d.id = l.dag_id AND d.inserted_at = l.inserted_at
    AND d.tenant_id = $1::uuid AND d.external_id = r.run_id
), members AS (
  SELECT r.run_id, r.tenant_id, r.record, r.workflow_id, r.workflow_version_id,
    'task' AS member, r.task_id, r.task_inserted_at, r.task_run_id, r.retry_count, r.dag_id, r.dag_inserted_at
  FROM roots r WHERE r.record = 'task'
  UNION ALL
  SELECT r.run_id, r.tenant_id, r.record, r.workflow_id, r.workflow_version_id,
    CASE WHEN m.task_id IS NULL THEN 'none' WHEN t.id IS NULL THEN 'inconsistent' ELSE 'task' END AS member,
    t.id, t.inserted_at, t.external_id, t.retry_count, r.dag_id, r.dag_inserted_at
  FROM roots r
  LEFT JOIN public.v1_dag_to_task m ON m.dag_id = r.dag_id AND m.dag_inserted_at = r.dag_inserted_at
  LEFT JOIN public.v1_task t ON t.id = m.task_id AND t.inserted_at = m.task_inserted_at
    AND t.tenant_id = $1::uuid AND t.dag_id = r.dag_id AND t.dag_inserted_at = r.dag_inserted_at
    AND t.workflow_id = r.workflow_id AND t.workflow_version_id = r.workflow_version_id
  WHERE r.record = 'dag'
  UNION ALL
  SELECT r.run_id, r.tenant_id, r.record, r.workflow_id, r.workflow_version_id,
    'none', NULL::bigint, NULL::timestamptz, NULL::uuid, NULL::integer, r.dag_id, r.dag_inserted_at
  FROM roots r WHERE r.record IN ('unobserved', 'inconsistent')
)
SELECT m.run_id::text AS "rootRunId", m.tenant_id::text AS "tenantId", m.record,
  m.workflow_id::text AS "workflowId", m.workflow_version_id::text AS "workflowVersionId", m.member,
  m.task_run_id::text AS "taskRunId", m.retry_count AS "retryCount",
  CASE WHEN tr.task_id IS NULL THEN 'unobserved' WHEN tr.tenant_id = $1::uuid THEN 'current' ELSE 'inconsistent' END AS runtime,
  tr.retry_count AS "runtimeRetryCount", tr.worker_id::text AS "workerId",
  CASE WHEN tr.task_id IS NULL THEN NULL ELSE tr.evicted_at IS NOT NULL END AS evicted,
  EXISTS (SELECT 1 FROM public.v1_match dm WHERE m.record = 'dag' AND dm.tenant_id = $1::uuid
    AND dm.kind = 'TRIGGER' AND dm.is_satisfied = FALSE
    AND dm.trigger_dag_id = m.dag_id AND dm.trigger_dag_inserted_at = m.dag_inserted_at) AS "pendingDagMatch",
  EXISTS (SELECT 1 FROM public.v1_match sm WHERE sm.tenant_id = $1::uuid AND sm.kind = 'SIGNAL' AND sm.is_satisfied = FALSE
    AND sm.signal_task_id = m.task_id AND sm.signal_task_inserted_at = m.task_inserted_at
    AND sm.signal_task_external_id = m.task_run_id) AS "signalMatch",
  EXISTS (SELECT 1 FROM public.v1_match rm WHERE rm.tenant_id = $1::uuid AND rm.kind = 'TRIGGER' AND rm.is_satisfied = FALSE
    AND rm.trigger_existing_task_id = m.task_id AND rm.trigger_existing_task_inserted_at = m.task_inserted_at
    AND rm.trigger_external_id = m.task_run_id) AS "replayMatch",
  EXISTS (SELECT 1 FROM public.v1_match cm WHERE cm.tenant_id = $1::uuid AND cm.kind = 'TRIGGER' AND cm.is_satisfied = FALSE
    AND cm.trigger_parent_task_id = m.task_id AND cm.trigger_parent_task_inserted_at = m.task_inserted_at
    AND cm.trigger_parent_task_external_id = m.task_run_id) AS "childTriggerMatch",
  EXISTS (SELECT 1 FROM public.v1_task ct WHERE ct.tenant_id = $1::uuid AND ct.parent_task_id = m.task_id
    AND ct.parent_task_inserted_at = m.task_inserted_at AND ct.parent_task_external_id = m.task_run_id) AS "taskChild",
  EXISTS (SELECT 1 FROM public.v1_dag cd WHERE cd.tenant_id = $1::uuid
    AND cd.parent_task_external_id = m.task_run_id) AS "dagChildByExternalParent"
FROM members m
LEFT JOIN public.v1_task_runtime tr ON tr.task_id = m.task_id AND tr.task_inserted_at = m.task_inserted_at
  AND tr.retry_count = m.retry_count
ORDER BY m.run_id, m.task_run_id LIMIT 2049`;

type LinkObservation = 'observed' | 'unobserved';
const taskLinks = ['signalMatch', 'replayMatch', 'childTriggerMatch', 'taskChild', 'dagChildByExternalParent'] as const;
type TaskLink = typeof taskLinks[number];
export interface LocalHatchetTaskRecordObservation {
  readonly kind: 'task-record-observation';
  readonly sourceConsistency: 'operational-task-and-continuation-records-only';
  readonly memberCoverage: 'observed-members-only';
  readonly continuationCoverage: 'observed-links-without-parent-attempt';
  readonly entries: readonly Readonly<{ rootRunId: string; record: 'unobserved' | 'task' | 'dag'; workflowId?: string; workflowVersionId?: string; pendingDagMatch: LinkObservation;
    tasks: readonly Readonly<{ taskRunId: string; retryCount: number; continuations: Readonly<Record<TaskLink, LinkObservation>>; runtime: Readonly<{ record: 'unobserved' } | { record: 'current'; workerId?: string; evicted: boolean }> }>[] }>[];
}

/** @internal Unselected fixed reader; caller owns the pool/currentness/retirement.
 * Bounded observed membership is NOT complete child/DAG materialization. Missing
 * current runtime is unknown, not terminal/idle; eviction is not quiescence.
 * Continuation links have no recorded parent retry. Child DAG links use only
 * parent external ID; neither absence nor presence proves per-attempt child
 * completeness. No driver/owner deadline or accepted-ledger grant is asserted. */
export async function readLocalHatchetOperationalTaskRecords(sql: Pick<ReturnType<typeof postgres>, 'begin'>, tenantId: string,
  runIds: readonly string[], assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<LocalHatchetTaskRecordObservation> {
  let ids: readonly string[];
  try { if (!uuid(tenantId)) throw new Error(); ids = captureLocalHatchetRootRecordIds(runIds); }
  catch { throw new Error('LOCAL_HATCHET_TASK_RECORD_REQUEST_INVALID'); }
  const parameters = [tenantId, JSON.stringify(ids)];
  const limitFailure = new Error('LOCAL_HATCHET_TASK_RECORD_LIMIT_EXCEEDED');
  let currentFailed = false, currentFailure: unknown, ownFailure: unknown;
  const current = async () => {
    try { signal?.throwIfAborted(); await assertCurrent(); signal?.throwIfAborted(); }
    catch (cause) { currentFailed = true; currentFailure = cause; throw cause; }
  };
  await current();
  try {
    const observation = await sql.begin('isolation level repeatable read read only', async transaction => {
      await current(); await transaction.unsafe("SET LOCAL statement_timeout = '2000ms'");
      await transaction.unsafe("SET LOCAL lock_timeout = '500ms'"); await current();
      const rows: unknown = await transaction.unsafe(taskRecordsSql, parameters); await current();
      try {
        if (!Array.isArray(rows)) throw invalid();
        const length = Object.getOwnPropertyDescriptor(rows, 'length')?.value;
        if (!Number.isSafeInteger(length) || length < ids.length) throw invalid();
        if (length > 2048) throw limitFailure;
        type Entry = LocalHatchetTaskRecordObservation['entries'][number];
        const entries = new Map<string, { record: Entry['record']; workflowId?: string; workflowVersionId?: string; pendingDagMatch: LinkObservation; tasks: Map<string, Entry['tasks'][number]> }>();
        for (let index = 0; index < length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
          if (!descriptor || !('value' in descriptor)) throw invalid(); const row = descriptor.value;
          const rootRunId = field(row, 'rootRunId'), record = field(row, 'record'), tenant = field(row, 'tenantId');
          const workflowId = field(row, 'workflowId'), workflowVersionId = field(row, 'workflowVersionId'), member = field(row, 'member');
          const taskRunId = field(row, 'taskRunId'), retryCount = field(row, 'retryCount'), runtime = field(row, 'runtime');
          const runtimeRetryCount = field(row, 'runtimeRetryCount'), workerId = field(row, 'workerId'), evicted = field(row, 'evicted');
          const pendingDagMatch = field(row, 'pendingDagMatch');
          if (typeof pendingDagMatch !== 'boolean' || pendingDagMatch && record !== 'dag') throw invalid();
          const links = taskLinks.map(key => { const value = field(row, key); if (typeof value !== 'boolean') throw invalid(); return value; });
          if (member !== 'task' && links.some(value => value)) throw invalid();
          const continuations = Object.freeze({ signalMatch: links[0] ? 'observed' as const : 'unobserved' as const,
            replayMatch: links[1] ? 'observed' as const : 'unobserved' as const, childTriggerMatch: links[2] ? 'observed' as const : 'unobserved' as const,
            taskChild: links[3] ? 'observed' as const : 'unobserved' as const, dagChildByExternalParent: links[4] ? 'observed' as const : 'unobserved' as const });
          if (typeof rootRunId !== 'string' || !ids.includes(rootRunId) || record !== 'unobserved' && record !== 'task' && record !== 'dag') throw invalid();
          if (record === 'unobserved' ? tenant !== null || workflowId !== null || workflowVersionId !== null
            : tenant !== tenantId || !uuid(workflowId) || !uuid(workflowVersionId)) throw invalid();
          let entry = entries.get(rootRunId);
          if (entry) {
            if (entry.record !== 'dag' || record !== entry.record || workflowId !== entry.workflowId || workflowVersionId !== entry.workflowVersionId
              || entry.pendingDagMatch !== (pendingDagMatch ? 'observed' : 'unobserved') || !entry.tasks.size || member !== 'task') throw invalid();
          } else {
            entry = { record, pendingDagMatch: pendingDagMatch ? 'observed' : 'unobserved', ...(record === 'unobserved' ? {} : { workflowId: String(workflowId), workflowVersionId: String(workflowVersionId) }), tasks: new Map() };
            entries.set(rootRunId, entry);
          }
          if (member === 'none') {
            if (record === 'task' || taskRunId !== null || retryCount !== null || runtime !== 'unobserved'
              || runtimeRetryCount !== null || workerId !== null || evicted !== null) throw invalid();
          } else {
            if (record === 'unobserved' || member !== 'task' || !uuid(taskRunId) || record === 'task' && taskRunId !== rootRunId
              || !Number.isSafeInteger(retryCount) || typeof retryCount !== 'number' || retryCount < 0 || retryCount > 2147483647 || entry.tasks.has(taskRunId)) throw invalid();
            let projectedRuntime: Entry['tasks'][number]['runtime'];
            if (runtime === 'unobserved') {
              if (runtimeRetryCount !== null || workerId !== null || evicted !== null) throw invalid();
              projectedRuntime = Object.freeze({ record: 'unobserved' });
            } else {
              if (runtime !== 'current' || runtimeRetryCount !== retryCount || workerId !== null && !uuid(workerId) || typeof evicted !== 'boolean') throw invalid();
              projectedRuntime = Object.freeze({ record: 'current', ...(workerId === null ? {} : { workerId: String(workerId) }), evicted });
            }
            entry.tasks.set(taskRunId, Object.freeze({ taskRunId, retryCount, continuations, runtime: projectedRuntime }));
          }
        }
        return Object.freeze({ kind: 'task-record-observation' as const, sourceConsistency: 'operational-task-and-continuation-records-only' as const,
          continuationCoverage: 'observed-links-without-parent-attempt' as const, memberCoverage: 'observed-members-only' as const, entries: Object.freeze(ids.map(rootRunId => {
            const entry = entries.get(rootRunId); if (!entry) throw invalid();
            return Object.freeze({ rootRunId, record: entry.record, pendingDagMatch: entry.pendingDagMatch, ...(entry.workflowId ? { workflowId: entry.workflowId, workflowVersionId: entry.workflowVersionId } : {}),
              tasks: Object.freeze([...entry.tasks.values()].sort((a, b) => a.taskRunId.localeCompare(b.taskRunId))) });
          })) });
      } catch (cause) {
        // Only our fixed row-limit class survives; descriptor/proxy/driver data
        // cannot supply arbitrary messages/causes through this boundary.
        const failure = cause === limitFailure ? limitFailure : invalid();
        ownFailure = failure; throw failure;
      }
    });
    await current(); return observation;
  } catch (cause) {
    if (currentFailed && cause === currentFailure || ownFailure && cause === ownFailure) throw cause;
    signal?.throwIfAborted(); throw new Error('LOCAL_HATCHET_TASK_RECORD_READ_UNAVAILABLE');
  }
}
