// Actual selected private-artifact issuance + maintained bounded read transport.
// SDK request comparison uses its real REST factory over an inert Axios adapter.
// No network, Hatchet engine, workers, tenant scan or workflow-idle receipt.
import createRestApi from '@hatchet-dev/typescript-sdk/clients/rest/api.js';
import { V1RunningFilter, V1TaskStatus } from '@hatchet-dev/typescript-sdk/clients/rest/generated/data-contracts.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { type LocalHatchetWorkflowHistoryPageInput, readLocalHatchetWorkflowHistoryPage } from '../src/local-hatchet-workflow-observation.js';
import type { LocalHatchetWorkflowObservationRequest } from '../src/local-hatchet-workflow-observation.js';
import { completeSyntheticLocalHatchetBootstrap, withLocalHatchetArtifactFixture } from './fixtures/local-hatchet-private-artifacts.js';

const workflowId = '10000000-0000-4000-8000-000000000001', otherWorkflowId = '10000000-0000-4000-8000-000000000002';
const runId = '20000000-0000-4000-8000-000000000001', tenantId = '707d0855-80ab-4e1f-a156-f1c4546cbf52';
const query = (): LocalHatchetWorkflowHistoryPageInput => ({ workflowIds: [workflowId, otherWorkflowId], since: '2026-01-01T00:00:00.000Z', offset: 0, limit: 2 });
const row = () => ({ workflowId, workflowRunExternalId: runId, tenantId, status: 'RUNNING', isEvicted: true,
  createdAt: '2026-01-01T00:10:00.000Z', input: { token: 'private-input' }, output: { password: 'private-output' }, errorMessage: 'private-provider-error' });
const body = () => ({ rows: [row()], pagination: { current_page: 0, num_pages: 2, next_page: 1 } });
function deferred<T>() { let resolve: (value: T) => void = () => {}; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(use: (input: Parameters<typeof readLocalHatchetWorkflowHistoryPage>[0], credential: Parameters<typeof readLocalHatchetWorkflowHistoryPage>[1], token: string) => Promise<void>) {
  await withLocalHatchetArtifactFixture(async input => {
    await createApplicationLocalHatchetArtifacts(input, async () => {}); const token = await completeSyntheticLocalHatchetBootstrap(input);
    await use(input, await readApplicationLocalHatchetArtifacts(input, async () => {}), token);
  });
}
afterEach(() => vi.restoreAllMocks());

it('uses exact selected tenant/workflows, an explicit old floor and ALL running work without payloads or worker filtering', async () => fixture(async (input, credential, token) => {
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async (url, options) => {
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe(input.apiOrigin); expect(parsed.pathname).toBe(`/api/v1/stable/tenants/${tenantId}/workflow-runs`);
    expect(parsed.searchParams.getAll('workflow_ids')).toEqual([workflowId, otherWorkflowId]);
    expect(parsed.searchParams.getAll('statuses')).toEqual(['QUEUED', 'RUNNING']);
    expect(Object.fromEntries(parsed.searchParams)).toMatchObject({ since: query().since, offset: '0', limit: '2', only_tasks: 'false', include_payloads: 'false', running_filter: 'ALL' });
    expect(parsed.searchParams.has('worker_id')).toBe(false); expect(parsed.searchParams.has('until')).toBe(false);
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}` } });
    expect(options?.signal).toBeInstanceOf(AbortSignal); return new Response(JSON.stringify(body()));
  });
  const pending = readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, request);
  await expect(pending).resolves.toMatchObject({ kind: 'nonterminal-page-candidate' });
  const result = await pending;
  expect(result).toEqual({ kind: 'nonterminal-page-candidate', sourceConsistency: 'projection-unconfirmed', observedRows: 1, observedEvictedRows: 1, offset: 0, pagination: { currentPage: 0, totalPages: 2, nextPage: 1 } });
  expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.pagination)).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/private-|input|output|tenantId|workflowId|errorMessage/); expect(JSON.stringify(result)).not.toContain(token);
}));

it('matches the stock SDK 1.24.3 REST factory query serialization and transport ceilings without making a request', async () => fixture(async (input, credential) => {
  let sdkUrl = '';
  const api = createRestApi(input.apiOrigin, 'neutral-inert-token', { adapter: async config => {
    sdkUrl = api.instance.getUri(config);
    expect(config).toMatchObject({ method: 'get', timeout: 5000, maxContentLength: 512 * 1024, maxRedirects: 0 });
    expect(config.signal).toBeInstanceOf(AbortSignal);
    return { status: 200, statusText: 'OK', headers: {}, config, data: body() };
  } });
  await api.v1WorkflowRunList(tenantId, { since: query().since, offset: 0, limit: 2,
    workflow_ids: [workflowId, otherWorkflowId], statuses: [V1TaskStatus.QUEUED, V1TaskStatus.RUNNING],
    only_tasks: false, include_payloads: false, running_filter: V1RunningFilter.ALL },
  { signal: AbortSignal.timeout(5000), timeout: 5000, maxContentLength: 512 * 1024, maxRedirects: 0 });
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async url => {
    const actual = new URL(String(url)), expected = new URL(sdkUrl);
    expect(actual.pathname).toBe(expected.pathname);
    expect([...actual.searchParams].sort()).toEqual([...expected.searchParams].sort()); return new Response(JSON.stringify(body()));
  });
  await readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, request);
}));

it.each([{ current_page: 0, num_pages: 0 }, { current_page: 1, num_pages: 1 }])('does not promote an empty page (%j) into idle or complete proof', async pagination => fixture(async (input, credential) => {
  const result = await readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, async () => new Response(JSON.stringify({ rows: [], pagination })));
  expect(result.observedRows).toBe(0); expect(result.kind).toBe('nonterminal-page-candidate');
  expect(result.sourceConsistency).toBe('projection-unconfirmed');
  for (const field of ['idle', 'complete', 'authority', 'historyFloorProven', 'dispatchDrained']) expect(result).not.toHaveProperty(field);
}));

it.each(['missing-floor', 'future-floor', 'unbounded-limit', 'negative-offset', 'empty-workflows', 'duplicate-workflows', 'duplicate-case', 'foreign-id', 'sparse-workflows', 'accessor-floor'] as const)('refuses %s before credentials or provider work', async check => fixture(async (input, credential) => {
  const supplied = { ...query(), workflowIds: [...query().workflowIds] };
  switch (check) {
    case 'missing-floor': Reflect.deleteProperty(supplied, 'since'); break;
    case 'future-floor': supplied.since = '2999-01-01T00:00:00.000Z'; break;
    case 'unbounded-limit': supplied.limit = 129; break;
    case 'negative-offset': supplied.offset = -1; break;
    case 'empty-workflows': supplied.workflowIds = []; break;
    case 'duplicate-workflows': supplied.workflowIds = [workflowId, workflowId]; break;
    case 'duplicate-case': supplied.workflowIds = ['abcdef01-0000-4000-8000-000000000001', 'ABCDEF01-0000-4000-8000-000000000001']; break;
    case 'foreign-id': supplied.workflowIds = ['private-not-an-id']; break;
    case 'sparse-workflows': Reflect.deleteProperty(supplied.workflowIds, '0'); break;
    case 'accessor-floor': Object.defineProperty(supplied, 'since', { get() { throw Error('PRIVATE_GETTER'); } }); break;
  }
  const current = vi.fn(async () => {}), request = vi.fn<LocalHatchetWorkflowObservationRequest>();
  await expect(readLocalHatchetWorkflowHistoryPage(input, credential, supplied, current, request)).rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_HISTORY_REQUEST_INVALID$/u);
  expect(current).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
}));

it.each(['tenant', 'workflow', 'run', 'old-row', 'terminal', 'unknown', 'eviction', 'pagination', 'oversized-page'] as const)('refuses a %s response without emitting its contents', async check => fixture(async (input, credential) => {
  const value = body(); const first = value.rows[0]; if (!first) throw Error('NEUTRAL_ROW');
  switch (check) {
    case 'tenant': first.tenantId = workflowId; break;
    case 'workflow': first.workflowId = runId; break;
    case 'run': first.workflowRunExternalId = 'private'; break;
    case 'old-row': first.createdAt = '2025-01-01T00:00:00.000Z'; break;
    case 'terminal': first.status = 'COMPLETED'; break;
    case 'unknown': first.status = 'private-unknown'; break;
    case 'eviction': Reflect.set(first, 'isEvicted', 'private'); break;
    case 'pagination': Reflect.deleteProperty(value.pagination, 'num_pages'); break;
    case 'oversized-page': value.rows.push(row(), row()); break;
  }
  await expect(readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, async () => new Response(JSON.stringify(value))))
    .rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_HISTORY_(ROW_SCOPE|ROW_STATUS|PAGINATION|RESPONSE)_INVALID$/u);
}));

it('snapshots the explicit request before awaits and rechecks selected currentness after the read', async () => fixture(async (input, credential) => {
  const supplied = { ...query(), workflowIds: [...query().workflowIds] }, entered = deferred<void>(), proceed = deferred<void>(); let fetched = false;
  const current = async () => { if (fetched) throw Error('NEUTRAL_SELECTED_ROOT_RETIRED'); entered.resolve(); await proceed.promise; };
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async url => {
    const parsed = new URL(String(url)); expect(parsed.searchParams.getAll('workflow_ids')).toEqual([workflowId, otherWorkflowId]);
    expect(parsed.searchParams.get('since')).toBe(query().since); expect(parsed.searchParams.get('limit')).toBe('2'); fetched = true; return new Response(JSON.stringify(body()));
  });
  const pending = readLocalHatchetWorkflowHistoryPage(input, credential, supplied, current, request); await entered.promise;
  supplied.workflowIds.splice(0); supplied.since = '2999-01-01T00:00:00.000Z'; supplied.limit = 128; proceed.resolve();
  await expect(pending).rejects.toThrow(/^NEUTRAL_SELECTED_ROOT_RETIRED$/u); expect(request).toHaveBeenCalledOnce();
}));

it('refuses copied credentials before querying and bounds oversized response bodies', async () => fixture(async (input, credential) => {
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>();
  await expect(readLocalHatchetWorkflowHistoryPage(input, { ...credential }, query(), async () => {}, request)).rejects.toThrow('OBSERVATION_INVALID'); expect(request).not.toHaveBeenCalled();
  await expect(readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, async () => new Response('x'.repeat(512 * 1024 + 1))))
    .rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_OBSERVATION_TOO_LARGE$/u);
}));

it('retains the existing deadline when the history provider ignores abort, cancelling its late body without claiming join', async () => fixture(async (input, credential) => {
  const controller = new AbortController(), entered = deferred<void>(), headers = deferred<Response>(); vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const request: LocalHatchetWorkflowObservationRequest = async () => { entered.resolve(); return headers.promise; };
  const pending = readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, request);
  const rejected = expect(pending).rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT$/u); await entered.promise; controller.abort(); await rejected;
  const cancel = vi.fn(async () => {}); headers.resolve(new Response(new ReadableStream({ cancel }))); await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
}));


it.each([404, 503])('keeps history HTTP %i refusal closed and distinct from a missing exact run', async status => fixture(async (input, credential) => {
  await expect(readLocalHatchetWorkflowHistoryPage(input, credential, query(), async () => {}, async () => new Response('private-provider-body', { status })))
    .rejects.toThrow(status === 404 ? /^LOCAL_HATCHET_WORKFLOW_HISTORY_NOT_OBSERVED$/u : /^LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE$/u);
}));

it.each(['https://127.0.0.1:38888', 'http://external.invalid', 'http://user:pass@127.0.0.1:38888'])('refuses a changed origin before any request (%s)', async apiOrigin => fixture(async (input, credential) => {
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>();
  await expect(readLocalHatchetWorkflowHistoryPage({ ...input, apiOrigin }, credential, query(), async () => {}, request)).rejects.toThrow('OBSERVATION_INVALID');
  expect(request).not.toHaveBeenCalled();
}));
