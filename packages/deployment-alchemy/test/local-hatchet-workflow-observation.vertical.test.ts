// Neutral provider read shapes over real credential issuance; no engine/services.
import { writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { type LocalHatchetWorkflowObservationRequest, observeLocalHatchetWorkflowRun, projectLocalHatchetWorkflowRunObservation } from '../src/local-hatchet-workflow-observation.js';
import { completeSyntheticLocalHatchetBootstrap, withLocalHatchetArtifactFixture } from './fixtures/local-hatchet-private-artifacts.js';

const runId = '11111111-1111-1111-1111-111111111111';
const childId = '22222222-2222-2222-2222-222222222222';
const taskId = '33333333-3333-3333-3333-333333333333';
const tenantId = '707d0855-80ab-4e1f-a156-f1c4546cbf52';
afterEach(() => vi.restoreAllMocks());
const now = Date.parse('2026-10-14T12:01:00Z');
function response() {
  return { run: { metadata: { id: runId }, tenantId, displayName: 'neutral-root', status: 'RUNNING', startedAt: '2026-10-14T12:00:00Z', input: { secret: 'private-input' }, output: { secret: 'private-output' } },
    tasks: [{ taskExternalId: taskId, workflowRunExternalId: runId, tenantId, displayName: 'neutral-parent', status: 'RUNNING', attempt: 2, numSpawnedChildren: 2, children: [
      { taskExternalId: childId, workflowRunExternalId: childId, tenantId, displayName: 'neutral-child', status: 'PENDING', attempt: 0, input: { token: 'private-child-input' }, errorMessage: 'private-error' },
    ] }] };
}
it('projects pending children and task attempts without payloads, metadata or provider messages', () => {
  const value = response(); Object.defineProperty(value.run, 'errorMessage', { get() { throw new Error('MUST_NOT_READ'); } });
  const projected = projectLocalHatchetWorkflowRunObservation(value, runId, tenantId, now);
  expect(projected.root).toMatchObject({ id: runId, name: 'neutral-root', state: 'running', code: 'none', elapsedMs: 60000 });
  expect(projected.tasks).toHaveLength(2);
  expect(projected.tasks[0]).toMatchObject({ id: taskId, attempt: 2, spawnedChildren: 2, observedChildren: 1 });
  expect(projected.tasks[1]).toMatchObject({ id: childId, workflowRunId: childId, state: 'pending', attempt: 0, parentTaskId: taskId });
  expect(projected.truncated).toBe(true);
  expect(JSON.stringify(projected)).not.toMatch(/private-|tenantId|errorMessage|input|output/);
  expect(Object.isFrozen(projected.tasks)).toBe(true);
});
it('keeps bounded closed states and refuses foreign run/tenant identity and accessor statuses', () => {
  for (const [status, state, code] of [['FAILED','failed','task-failed'],['CANCELLED','cancelled','task-cancelled'],['TIMED_OUT','timed-out','task-timed-out'],['foreign-secret-status','unknown','status-unknown']] as const) {
    const value = response(); value.run.status = status;
    expect(projectLocalHatchetWorkflowRunObservation(value, runId, tenantId, now).root).toMatchObject({ state, code });
  }
  const value = response(); value.run.metadata.id = childId;
  expect(() => projectLocalHatchetWorkflowRunObservation(value, runId, tenantId)).toThrow('INVALID');
  value.run.metadata.id = runId; const task = value.tasks[0]; if (!task) throw new Error('NEUTRAL_TASK_MISSING'); task.tenantId = childId;
  expect(() => projectLocalHatchetWorkflowRunObservation(value, runId, tenantId)).toThrow('INVALID');
  task.tenantId = tenantId; Object.defineProperty(value.run, 'status', { get() { throw new Error('GETTER_READ'); } });
  expect(() => projectLocalHatchetWorkflowRunObservation(value, runId, tenantId)).toThrow('INVALID');
});
it('caps task traversal at 64 and reports unobserved children without pretending completion', () => {
  const value = response();
  const task = value.tasks[0]; if (!task) throw new Error('NEUTRAL_TASK_MISSING');
  value.tasks = Array.from({ length: 70 }, (_, index) => ({ ...task, taskExternalId: `${index.toString(16).padStart(8,'0')}-1111-1111-1111-111111111111`, children: [] }));
  const projected = projectLocalHatchetWorkflowRunObservation(value, runId, tenantId, now);
  expect(projected.tasks).toHaveLength(64); expect(projected.truncated).toBe(true);
});
it('uses one selected authenticated GET, revalidates private artifacts and emits no token', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {});
  const token = await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async (url, options) => {
    expect(url).toBe(`${input.apiOrigin}/api/v1/stable/workflow-runs/${runId}`);
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}` } });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    return new Response(JSON.stringify(response()), { status: 200 });
  });
  const current = vi.fn(async () => {});
  const observation = await observeLocalHatchetWorkflowRun(input, credential, runId, current, request);
  expect(request).toHaveBeenCalledOnce(); expect(current.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(JSON.stringify(observation)).not.toContain(token);
  await expect(observeLocalHatchetWorkflowRun(input, { ...credential }, runId, current, request)).rejects.toThrow('INVALID');
  await writeFile(credential.artifacts.workerTokenFile, 'changed');
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, current, request)).rejects.toThrow('NO_REGENERATION');
  expect(request).toHaveBeenCalledOnce();
}));
it('refuses oversized and missing provider responses with closed value-free errors', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const absent: LocalHatchetWorkflowObservationRequest = async () => new Response('private-error', { status: 404 });
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, absent)).rejects.toThrow('RUN_NOT_OBSERVED');
  const huge: LocalHatchetWorkflowObservationRequest = async () => new Response('x'.repeat(512 * 1024 + 1));
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, huge)).rejects.toThrow('TOO_LARGE');
}));

it('classifies a bounded request abort without exposing its provider message', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  let entered = () => {}; const ready = new Promise<void>(resolve => { entered = resolve; });
  const request: LocalHatchetWorkflowObservationRequest = async (_url, options) => new Promise<Response>((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('private-provider-failure')), { once: true }); entered();
  });
  // Real AbortSignal timeout, no real network/provider request.
  const observation = observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, request);
  const rejected = expect(observation).rejects.toThrow('LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT');
  await ready; await rejected;
}), 10000);


function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it('settles the exact-run read at its deadline when headers ignore abort and cancels a late body without claiming join', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const controller = new AbortController(), entered = deferred<void>(), headers = deferred<Response>();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async (url, options) => {
    expect(url).toBe(`${input.apiOrigin}/api/v1/stable/workflow-runs/${runId}`);
    expect(options?.method).toBe('GET'); entered.resolve(); return headers.promise;
  });
  let outcome = 'pending';
  const pending = observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, request).then(
    () => { outcome = 'success'; }, cause => { outcome = cause instanceof Error ? cause.message : 'unknown'; });
  await entered.promise; controller.abort(new Error('private-provider-message'));
  // Assert before releasing the provider, so a removal control fails by
  // assertion rather than the test's outer timeout. Always settle the fixture.
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  try { await vi.waitFor(() => expect(outcome).toBe('LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT')); }
  finally { headers.resolve(new Response(new ReadableStream<Uint8Array>({ cancel }))); }
  await pending; await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledOnce();
}));

it('bounds an uncooperative body read and does not await a stuck stream cancellation', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const controller = new AbortController(), entered = deferred<void>();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body: ReadableStream<Uint8Array> = new ReadableStream<Uint8Array>({ pull() { if (body.locked) entered.resolve(); }, cancel });
  const pending = observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, async () => new Response(body));
  const rejected = expect(pending).rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_OBSERVATION_TIMEOUT$/u);
  await entered.promise; controller.abort(); await rejected;
  expect(cancel).toHaveBeenCalledOnce(); expect(body.locked).toBe(false);
}));

it.each([404, 503])('does not let a stalled error-body cancellation hide the closed HTTP %i refusal', async status => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream<Uint8Array>({ cancel });
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, async () => new Response(body, { status })))
    .rejects.toThrow(status === 404 ? /^LOCAL_HATCHET_WORKFLOW_RUN_NOT_OBSERVED$/u : /^LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE$/u);
  expect(cancel).toHaveBeenCalledOnce();
}));

it('keeps the byte ceiling even if oversize-stream cancellation never joins', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(new Uint8Array(512 * 1024 + 1)); }, cancel });
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, async () => {}, async () => new Response(body)))
    .rejects.toThrow(/^LOCAL_HATCHET_WORKFLOW_OBSERVATION_TOO_LARGE$/u);
  expect(cancel).toHaveBeenCalledOnce(); expect(body.locked).toBe(false);
}));

it('rechecks selected currentness after the provider response and never substitutes timeout for a failed authority proof', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {}); await completeSyntheticLocalHatchetBootstrap(input);
  const credential = await readApplicationLocalHatchetArtifacts(input, async () => {});
  let fetched = false;
  const current = async () => { if (fetched) throw new Error('NEUTRAL_SELECTED_ROOT_RETIRED'); };
  const request = vi.fn<LocalHatchetWorkflowObservationRequest>(async () => { fetched = true; return new Response(JSON.stringify(response())); });
  await expect(observeLocalHatchetWorkflowRun(input, credential, runId, current, request)).rejects.toThrow('NEUTRAL_SELECTED_ROOT_RETIRED');
  expect(request).toHaveBeenCalledOnce();
}));
