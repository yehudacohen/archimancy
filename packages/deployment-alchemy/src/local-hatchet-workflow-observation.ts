import {
  type ApplicationLocalHatchetArtifactInput, type ApplicationLocalHatchetCredentialCapability, isApplicationLocalHatchetCredentialCapability, readApplicationLocalHatchetArtifacts} from './local-hatchet-artifacts.js';

/** Callable request seam only; static Bun fetch utilities are unused. */
export type LocalHatchetWorkflowObservationRequest = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

export type LocalHatchetWorkflowState = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed-out' | 'unknown';
export interface LocalHatchetWorkflowNodeObservation {
  readonly id: string;
  readonly name: string;
  readonly state: LocalHatchetWorkflowState;
  readonly code: 'none' | 'task-failed' | 'task-cancelled' | 'task-timed-out' | 'status-unknown';
  readonly attempt?: number;
  readonly elapsedMs?: number;
  readonly parentTaskId?: string;
  readonly workflowRunId?: string;
  readonly spawnedChildren?: number;
  readonly observedChildren?: number;
}
export interface LocalHatchetWorkflowRunObservation {
  readonly workflowRunId: string;
  readonly root: LocalHatchetWorkflowNodeObservation;
  readonly tasks: readonly LocalHatchetWorkflowNodeObservation[];
  /** Nested provider summaries only; absent children are not inferred completed. */
  readonly truncated: boolean;
}
const invalid = () => new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_INVALID');
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);
const own = (value: unknown, key: string): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (field && !('value' in field)) throw invalid();
  return field?.value;
};
const array = (value: unknown): readonly unknown[] => {
  if (!Array.isArray(value)) throw invalid();
  return value;
};
const name = (value: unknown): string => typeof value === 'string' ? value.slice(0, 128).replace(/[^A-Za-z0-9._:/ -]/gu, '?') : 'unknown';
const state = (value: unknown): LocalHatchetWorkflowState => {
  switch (value) {
    case 'QUEUED': case 'PENDING': return 'pending';
    case 'RUNNING': return 'running';
    case 'COMPLETED': return 'succeeded';
    case 'FAILED': return 'failed';
    case 'CANCELLED': return 'cancelled';
    case 'TIMED_OUT': case 'TIMEDOUT': return 'timed-out';
    default: return 'unknown';
  }
};
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000 ? value : undefined;
function summary(value: unknown, id: string, now: number): LocalHatchetWorkflowNodeObservation {
  const phase = state(own(value, 'status'));
  const created = own(value, 'startedAt') ?? own(value, 'createdAt');
  const finished = own(value, 'finishedAt');
  const start = typeof created === 'string' ? Date.parse(created) : NaN;
  const end = typeof finished === 'string' ? Date.parse(finished) : now;
  const elapsedMs = Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(end - start)) : undefined;
  const attempt = count(own(value, 'attempt'));
  return Object.freeze({ id, name: name(own(value, 'displayName')), state: phase,
    code: phase === 'failed' ? 'task-failed' : phase === 'cancelled' ? 'task-cancelled' : phase === 'timed-out' ? 'task-timed-out' : phase === 'unknown' ? 'status-unknown' : 'none',
    ...(attempt === undefined ? {} : { attempt }), ...(elapsedMs === undefined ? {} : { elapsedMs }) });
}

/** @internal Projection of the maintained Hatchet runs.get response. No payloads,
 * provider messages, metadata, task events or workflow configuration escape. */
export function projectLocalHatchetWorkflowRunObservation(response: unknown, workflowRunId: string,
  tenantId: string, now = Date.now()): LocalHatchetWorkflowRunObservation {
  if (!uuid(workflowRunId) || !uuid(tenantId) || !Number.isFinite(now)) throw invalid();
  const run = own(response, 'run');
  if (own(own(run, 'metadata'), 'id') !== workflowRunId || own(run, 'tenantId') !== tenantId) throw invalid();
  // typecast: widens the initial parent to its optional type.
  const pending = array(own(response, 'tasks')).slice(0, 64).map(value => ({ value, depth: 0, parent: undefined as string | undefined }));
  let truncated = array(own(response, 'tasks')).length > 64;
  const tasks: LocalHatchetWorkflowNodeObservation[] = [], seen = new Set<string>();
  while (pending.length && tasks.length < 64) {
    const entry = pending.shift(); if (!entry) break;
    const id = own(entry.value, 'taskExternalId');
    if (!uuid(id) || own(entry.value, 'tenantId') !== tenantId) throw invalid();
    if (seen.has(id)) { truncated = true; continue; } seen.add(id);
    const childrenValue = own(entry.value, 'children');
    const children = childrenValue === undefined ? [] : array(childrenValue);
    const childRunId = own(entry.value, 'workflowRunExternalId');
    if (childRunId !== undefined && !uuid(childRunId)) throw invalid();
    const spawnedChildren = count(own(entry.value, 'numSpawnedChildren'));
    const observedChildren = Math.min(children.length, 64);
    if (spawnedChildren !== undefined && spawnedChildren > observedChildren) truncated = true;
    tasks.push(Object.freeze({ ...summary(entry.value, id, now), ...(entry.parent ? { parentTaskId: entry.parent } : {}),
      ...(childRunId === undefined ? {} : { workflowRunId: childRunId }),
      ...(spawnedChildren === undefined ? {} : { spawnedChildren }), observedChildren }));
    if (entry.depth >= 4) { if (children.length) truncated = true; continue; }
    const remaining = Math.max(0, 64 - tasks.length - pending.length);
    if (children.length > remaining) truncated = true;
    for (const child of children.slice(0, remaining)) pending.push({ value: child, depth: entry.depth + 1, parent: id });
  }
  if (pending.length) truncated = true;
  return Object.freeze({ workflowRunId, root: summary(run, workflowRunId, now), tasks: Object.freeze(tasks), truncated });
}

const timeout = () => new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT');

/** Bound observation even when a request/stream implementation ignores abort.
 * This settles the read, not the actual provider operation or an owner close.
 * The exact GET may still settle later; its body is then cancelled below. */
function withinObservationDeadline<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(timeout()); };
    signal.addEventListener('abort', aborted, { once: true });
    // Always observe the original promise, including after the read timed out.
    pending.then(value => {
      signal.removeEventListener('abort', aborted);
      if (signal.aborted) reject(timeout()); else resolve(value);
    }, cause => { signal.removeEventListener('abort', aborted); reject(cause); });
    if (signal.aborted) aborted();
  });
}
const cancelBody = (body: ReadableStream<Uint8Array> | null) => {
  // Cancellation itself can be uncooperative. Never await it as read/close proof.
  try { void body?.cancel().catch(() => {}); } catch { /* Best-effort read cleanup only. */ }
};

/** @internal One bounded, authenticated, read-only provider request. Coordinates
 * and nominal credential are supplied only by the owning selected root. */
export async function observeLocalHatchetWorkflowRun(input: ApplicationLocalHatchetArtifactInput,
  credential: ApplicationLocalHatchetCredentialCapability, workflowRunId: string,
  current: () => Promise<void>, request: LocalHatchetWorkflowObservationRequest = fetch): Promise<LocalHatchetWorkflowRunObservation> {
  if (!uuid(workflowRunId)) throw invalid();
  const result = await readLocalHatchetWorkflowObservationJson(input, credential, current,
    () => `/api/v1/stable/workflow-runs/${workflowRunId}`, request);
  return projectLocalHatchetWorkflowRunObservation(result.body, workflowRunId, result.tenantId);
}

/** @internal Shared selected-owner read transport only. A path is constructed
 * by maintained exact-run/history readers after validating their own scope.
 * This helper is not a public controller or request/owner-join receipt. */
async function readLocalHatchetWorkflowObservationJson(input: ApplicationLocalHatchetArtifactInput,
  credential: ApplicationLocalHatchetCredentialCapability, current: () => Promise<void>,
  path: (tenantId: string) => string, request: LocalHatchetWorkflowObservationRequest = fetch, resource: 'run' | 'history' = 'run'): Promise<Readonly<{ body: unknown; tenantId: string }>> {
  if (!isApplicationLocalHatchetCredentialCapability(credential)
    || credential.artifacts.directory !== input.directory) throw invalid();
  const url = new URL(input.apiOrigin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalid();
  await current();
  const checked = await readApplicationLocalHatchetArtifacts(input, current, credential);
  const credentials = checked.credentials();
  const signal = AbortSignal.timeout(5000);
  let response: Response;
  try {
    const pending = request(`${url.origin}${path(credentials.tenantId)}`, {
      method: 'GET', redirect: 'error', signal, headers: { authorization: `Bearer ${credentials.token}` },
    });
    void pending.then(value => { if (signal.aborted) cancelBody(value.body); }).catch(() => {});
    response = await withinObservationDeadline(pending, signal);
  } catch { throw new Error(signal.aborted ? 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT' : 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE'); }
  if (response.status !== 200) {
    cancelBody(response.body);
    throw new Error(response.status === 404 ? resource === 'run' ? 'LOCAL_HATCHET_WORKFLOW_RUN_NOT_OBSERVED' : 'LOCAL_HATCHET_WORKFLOW_HISTORY_NOT_OBSERVED' : 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE');
  }
  const reader = response.body?.getReader(); if (!reader) throw invalid();
  const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    for (;;) {
      const part = await withinObservationDeadline(reader.read(), signal); if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 512 * 1024) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_TOO_LARGE');
      chunks.push(part.value);
    }
  } catch (cause) {
    try { void reader.cancel().catch(() => {}); } catch { /* Read cancellation is not a joined provider effect. */ }
    if (cause instanceof Error && cause.message === 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_TOO_LARGE') throw cause;
    throw new Error(signal.aborted ? 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT' : 'LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE');
  } finally { reader.releaseLock(); }
  await current();
  if (signal.aborted) throw timeout();
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalid(); }
  return Object.freeze({ body, tenantId: credentials.tenantId });
}

/** @internal Explicit request coordinates, not an owned history-floor or graph
 * identity receipt. A future owner must prove these independently before use. */
export interface LocalHatchetWorkflowHistoryPageInput {
  readonly workflowIds: readonly string[];
  readonly since: string;
  readonly offset: number;
  readonly limit: number;
}
export interface LocalHatchetWorkflowHistoryPageCandidate {
  readonly kind: 'nonterminal-page-candidate';
  readonly sourceConsistency: 'projection-unconfirmed';
  readonly observedRows: number;
  readonly observedEvictedRows: number;
  readonly offset: number;
  readonly pagination: Readonly<{ currentPage: number; totalPages: number; nextPage?: number }>;
}
const historyInvalid = (check: 'request' | 'response' | 'pagination' | 'row-scope' | 'row-status') =>
  new Error(`LOCAL_HATCHET_WORKFLOW_HISTORY_${check.toUpperCase().replaceAll('-', '_')}_INVALID`);
const historyOwn = (value: unknown, key: string): unknown => {
  if (!value || typeof value !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !('value' in descriptor)) throw historyInvalid('response');
  return descriptor?.value;
};
const historyUuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);
const integer = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
function snapshotHistoryPage(input: LocalHatchetWorkflowHistoryPageInput) {
  try {
    const ids = historyOwn(input, 'workflowIds'), since = historyOwn(input, 'since'), offset = historyOwn(input, 'offset'), limit = historyOwn(input, 'limit');
    const length = historyOwn(ids, 'length');
    if (!Array.isArray(ids) || !integer(length, 128) || length === 0 || !integer(offset, 1_000_000)
      || !integer(limit, 128) || limit === 0 || typeof since !== 'string' || since.length > 32
      || !Number.isFinite(Date.parse(since)) || new Date(since).toISOString() !== since || Date.parse(since) > Date.now()) throw historyInvalid('request');
    const workflowIds: string[] = [];
    for (let index = 0; index < length; index++) {
      const id = historyOwn(ids, String(index)); if (!historyUuid(id) || workflowIds.includes(id.toLowerCase())) throw historyInvalid('request'); workflowIds.push(id.toLowerCase());
    }
    return Object.freeze({ workflowIds: Object.freeze(workflowIds), since, offset, limit });
  } catch { throw historyInvalid('request'); }
}
function projectHistoryPage(body: unknown, tenantId: string, input: ReturnType<typeof snapshotHistoryPage>): LocalHatchetWorkflowHistoryPageCandidate {
  try {
    const rows = historyOwn(body, 'rows'), count = historyOwn(rows, 'length'), page = historyOwn(body, 'pagination');
    if (!Array.isArray(rows) || !integer(count, input.limit)) throw historyInvalid('response');
    const currentPage = historyOwn(page, 'current_page'), totalPages = historyOwn(page, 'num_pages'), nextPage = historyOwn(page, 'next_page');
    // Preserve the provider's numeric fields without assuming zero/one-based
    // pagination or deriving completion from a short/empty page.
    if (!integer(currentPage, 1_000_000) || !integer(totalPages, 1_000_000)
      || nextPage !== undefined && !integer(nextPage, 1_000_000)) throw historyInvalid('pagination');
    let evicted = 0;
    for (let index = 0; index < count; index++) {
      const row = historyOwn(rows, String(index)), workflowId = historyOwn(row, 'workflowId'), runId = historyOwn(row, 'workflowRunExternalId');
      const createdAt = historyOwn(row, 'createdAt'), status = historyOwn(row, 'status'), isEvicted = historyOwn(row, 'isEvicted');
      if (historyOwn(row, 'tenantId') !== tenantId || !historyUuid(workflowId) || !input.workflowIds.includes(workflowId.toLowerCase()) || !historyUuid(runId)
        || typeof createdAt !== 'string' || createdAt.length > 64 || !Number.isFinite(Date.parse(createdAt))
        || Date.parse(createdAt) < Date.parse(input.since)) throw historyInvalid('row-scope');
      if (status !== 'QUEUED' && status !== 'RUNNING' || isEvicted !== undefined && typeof isEvicted !== 'boolean') throw historyInvalid('row-status');
      if (isEvicted === true) evicted++;
    }
    return Object.freeze({ kind: 'nonterminal-page-candidate', sourceConsistency: 'projection-unconfirmed', observedRows: count, observedEvictedRows: evicted, offset: input.offset,
      pagination: Object.freeze({ currentPage, totalPages, ...(nextPage === undefined ? {} : { nextPage }) }) });
  } catch (cause) {
    if (cause instanceof Error && /^LOCAL_HATCHET_WORKFLOW_HISTORY_(RESPONSE|PAGINATION|ROW_SCOPE|ROW_STATUS)_INVALID$/u.test(cause.message)) throw cause;
    throw historyInvalid('response');
  }
}

/** @internal Private CP1 qualification reader. Not wired into any public/native
 * route or eligibility decision. No recent-history default, payloads, worker
 * filter (which could hide evicted work), redirects or mutation request.
 * Selected v0.94.10 lists through OLAP's separately queued ingestion; no applied
 * watermark is proved by this route. Even an empty page is only a candidate:
 * no idle/complete/history ownership
 * assertion, no worker pause, no joined-provider/close receipt. */
export async function readLocalHatchetWorkflowHistoryPage(input: ApplicationLocalHatchetArtifactInput,
  credential: ApplicationLocalHatchetCredentialCapability, supplied: LocalHatchetWorkflowHistoryPageInput,
  current: () => Promise<void>, request: LocalHatchetWorkflowObservationRequest = fetch): Promise<LocalHatchetWorkflowHistoryPageCandidate> {
  const query = snapshotHistoryPage(supplied);
  const result = await readLocalHatchetWorkflowObservationJson(input, credential, current, tenantId => {
    const search = new URLSearchParams({ since: query.since, offset: String(query.offset), limit: String(query.limit),
      only_tasks: 'false', include_payloads: 'false', running_filter: 'ALL' });
    search.append('statuses', 'QUEUED'); search.append('statuses', 'RUNNING');
    for (const id of query.workflowIds) search.append('workflow_ids', id);
    return `/api/v1/stable/tenants/${tenantId}/workflow-runs?${search}`;
  }, request, 'history');
  return projectHistoryPage(result.body, result.tenantId, query);
}
