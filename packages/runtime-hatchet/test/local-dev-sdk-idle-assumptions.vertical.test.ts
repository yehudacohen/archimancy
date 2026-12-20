// Actual pinned SDK request construction over inert transport only. No engine,
// token, network, worker registration, process or workflow-idleness receipt.
// typecast-file-boundary: The partial client supplies only constructor fields and inert SDK API methods exercised by these wire-contract tests.
import { RunsClient } from '@hatchet-dev/typescript-sdk/v1/client/features/runs.js';
import { WorkersClient } from '@hatchet-dev/typescript-sdk/v1/client/features/workers.js';
import { V1TaskStatus } from '@hatchet-dev/typescript-sdk/clients/rest/generated/data-contracts.js';
import { RunStatus } from '@hatchet-dev/typescript-sdk/protoc/v1/workflows.js';
import { afterEach, expect, it, vi } from 'vitest';

const workerId = '10000000-0000-4000-8000-000000000001';
const workflowId = '10000000-0000-4000-8000-000000000002';
const now = new Date('2026-01-03T00:00:00.000Z');
function fixture() {
  const old = { metadata:{ id:'10000000-0000-4000-8000-000000000003' },
    createdAt:'2026-01-02T22:00:00.000Z',status:V1TaskStatus.RUNNING,isEvicted:true };
  // This deliberately tiny modeled server only exposes the SDK's actual since
  // query. It cannot qualify real provider filtering, pagination or a snapshot.
  const list = vi.fn(async (_tenant: string, query: { since: string }) => ({ data:{
    rows:Date.parse(query.since) <= Date.parse(old.createdAt) ? [old] : [],
    pagination:{ current_page:1,num_pages:1 },
  } }));
  const get = vi.fn(async () => ({ metadata:{ id:workflowId } }));
  const update = vi.fn(async (id: string, value: { isPaused: boolean }) => ({ data:{
    metadata:{ id },status:value.isPaused ? 'PAUSED' : 'ACTIVE',isPaused:value.isPaused,
  } }));
  const client = { tenantId:'10000000-0000-4000-8000-000000000004',config:{},
    api:{ v1WorkflowRunList:list,workerUpdate:update },workflows:{ get } };
  return { runs:new RunsClient(client as never),workers:new WorkersClient(client as never),list,get,update,old };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('shows why an empty default SDK history page cannot establish idle after one hour', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now); const f = fixture();
  const result = await f.runs.list({ workflowNames:['neutral.edited.v1'],
    statuses:[V1TaskStatus.QUEUED,V1TaskStatus.RUNNING],includePayloads:false,limit:2,offset:0 });
  expect(result.rows).toEqual([]); // The older modeled RUNNING task still exists.
  expect(f.list).toHaveBeenCalledExactlyOnceWith('10000000-0000-4000-8000-000000000004',
    expect.objectContaining({ since:'2026-01-02T23:00:00.000Z',workflow_ids:[workflowId],
      statuses:[V1TaskStatus.QUEUED,V1TaskStatus.RUNNING],include_payloads:false,only_tasks:false,limit:2,offset:0 }));
  expect(f.old.status).toBe(V1TaskStatus.RUNNING); expect(f.old.isEvicted).toBe(true);
});

it('preserves an explicit history floor and nonterminal filter instead of silently defaulting to recent runs', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now); const f = fixture();
  const result = await f.runs.list({ since:new Date('2026-01-01T00:00:00.000Z'),
    workflowNames:['neutral.edited.v1'],statuses:[V1TaskStatus.QUEUED,V1TaskStatus.RUNNING],
    includePayloads:false,onlyTasks:true,limit:2,offset:0 });
  expect(result.rows).toEqual([f.old]);
  expect(f.list).toHaveBeenCalledExactlyOnceWith('10000000-0000-4000-8000-000000000004',
    expect.objectContaining({ since:'2026-01-01T00:00:00.000Z',workflow_ids:[workflowId],
      statuses:[V1TaskStatus.QUEUED,V1TaskStatus.RUNNING],include_payloads:false,only_tasks:true,limit:2,offset:0 }));
  expect(f.get).toHaveBeenCalledExactlyOnceWith('neutral.edited.v1');
  // An explicit date proves request construction, not ownership/completeness.
  expect(result).not.toHaveProperty('idle'); expect(result).not.toHaveProperty('authority');
});

it('keeps actual SDK worker pause distinct from engine run admission and history', async () => {
  const f = fixture(), paused = await f.workers.pause(workerId);
  expect(f.update).toHaveBeenCalledExactlyOnceWith(workerId,{ isPaused:true });
  expect(paused.status).toBe('PAUSED');
  expect(f.list).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
  expect(paused).not.toHaveProperty('idle'); expect(paused).not.toHaveProperty('dispatchDrained');
  await f.workers.unpause(workerId);
  expect(f.update).toHaveBeenLastCalledWith(workerId,{ isPaused:false });
});


it.each([RunStatus.QUEUED, RunStatus.RUNNING, RunStatus.EVICTED, RunStatus.UNRECOGNIZED])('keeps exact gRPC details separate from REST history and preserves nonterminal status %s', async status => {
  const f = fixture(), runId = '10000000-0000-4000-8000-000000000003';
  const detail = vi.fn(async () => ({ status, done: false, taskRuns: {
    task: { externalId: runId, readableId: 'task', status, isEvicted: status === RunStatus.EVICTED },
  } }));
  // Inject only the real SDK's lazy RPC client, before it can construct any
  // connection. The actual getDetails request and status conversion execute.
  Object.defineProperty(f.runs, '_adminGrpc', { value: { getRunDetails: detail } });
  const observed = await f.runs.getDetails(runId);
  expect(detail).toHaveBeenCalledExactlyOnceWith({ externalId: runId });
  expect(observed.done).toBe(false);
  expect(observed.status).toBe(status === RunStatus.QUEUED ? V1TaskStatus.QUEUED : V1TaskStatus.RUNNING);
  expect(observed.taskRuns.task?.isEvicted).toBe(status === RunStatus.EVICTED);
  expect(f.list).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
  expect(observed).not.toHaveProperty('idle'); expect(observed).not.toHaveProperty('authority');
});

it('does not turn an exact run absent before materialization into an empty successful detail', async () => {
  const f = fixture(), missing = new Error('inert not materialized');
  const detail = vi.fn(async () => { throw missing; });
  Object.defineProperty(f.runs, '_adminGrpc', { value: { getRunDetails: detail } });
  await expect(f.runs.getDetails('10000000-0000-4000-8000-000000000003')).rejects.toBe(missing);
  expect(f.list).not.toHaveBeenCalled();
});
