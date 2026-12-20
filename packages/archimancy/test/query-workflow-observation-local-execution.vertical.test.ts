// Real invocation/facade/GET composition with a controlled fetch seam. No
// listener, workflow provider, receiver signature proof or generated child runs.
import type { ApplicationAdmissionContextV1, ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1 } from '@archimancy/core';
import { afterEach, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import type { createApplicationQueryWorkflowObserver } from '../src/application-query-workflow-observer.js';
import { createApplicationLocalQueryWorkflowObservationExecution } from '../src/application-query-workflow-observation-local-execution.js';

const admittedAt = '2026-10-14T12:00:00.000Z';
afterEach(() => vi.unstubAllGlobals());
function fixture() {
  const operationId: ApplicationAuthorizationReceipt['operationId'] = 'archimancy://queries/neutral.status/snapshot';
  const admission = createApplicationRequestAdmissionContextV1({ admission: { principal: testApplicationPrincipal('neutral-reader'), trustedContext: {} },
    operation: { id: 'archimancy://queries/neutral.status.v1/snapshot', transport: 'http' }, correlationId: 'neutral-query' });
  const receipt: ApplicationAuthorizationReceipt = { apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'neutral-receipt', application: 'test',
    operationId, operationVersion: 'v1', catalogRevision: 'catalog-test-v1', authorityRevision: admission.authorityRevision,
    principal: admission.principal, trustedContextDigest: admission.trustedContext.digest, matchedPermissionIds: [], matchedGrantIds: [],
    inputDigest: 'sha256:' + 'a'.repeat(64), target: { kind: 'all' }, scopeEvidence: [], audience: 'gateway.neutral', transport: 'http', admittedAt };
  const binding = { identifier: 'Root', contract: 'neutral.root.v1', version: 'v1', endpoint: 'http://127.0.0.1:24388' };
  const query = { id: 'neutral.status.v1', application: receipt.application, operationId, version: receipt.operationVersion,
    catalogRevision: receipt.catalogRevision, audience: receipt.audience, timeoutMs: 5000,
    bindings: [binding] };
  const sealed: ApplicationAdmissionContextV1[] = [];
  const sealAdmission = vi.fn(async (value: ApplicationAdmissionContextV1) => { sealed.push(value); return 'sealed-current-query'; });
  const fetch = vi.fn(async () => new Response(JSON.stringify({ phase: 'Running', admittedAt }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  const options = { queries: [query], token: 'neutral-own-reader-token', maximumResponseBytes: 4096, sealAdmission };
  const runtime = createApplicationLocalQueryWorkflowObservationExecution(options);
  return { admission, receipt, query, binding, options, runtime, fetch, sealed, sealAdmission,
    current: { queryId: query.id, admission, receipt } };
}
function isObserver(value: unknown): value is ReturnType<typeof createApplicationQueryWorkflowObserver> {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'applicationWorkflow'
    && typeof Reflect.get(value, 'attach') === 'function' && Object.isFrozen(value));
}
function selectedRoot(bindings: Readonly<Record<string, unknown>>) {
  const root = bindings.Root;
  if (!isObserver(root)) throw new Error('MISSING_SELECTED_OBSERVER'); return root;
}

it('injects a GET-only observer under the current query receipt and its own reader credential, then retires it', async () => {
  const f = fixture(); let retained: Readonly<Record<string, unknown>> | undefined;
  const callback = f.runtime.callback(f.query.id, bindings => async () => {
    retained = bindings;
    const run = await selectedRoot(bindings).attach({ provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt);
    return run.observe({ timeoutMs: 1000 });
  });
  expect(await f.runtime.run(f.current, callback)).toMatchObject({ phase: 'Running' });
  expect(f.fetch).toHaveBeenCalledTimes(2); expect(f.sealed).toHaveLength(2);
  for (const admission of f.sealed) {
    expect(admission.operation).toEqual({ id: f.receipt.operationId, transport: 'http' });
    expect(admission.authorizationReceipt).toEqual(f.receipt);
    expect(admission.authorizationReceipt?.inputDigest).toBe(f.receipt.inputDigest);
    expect(admission.trustedContext.digest).toBe(f.admission.trustedContext.digest);
    expect(admission.principal.id).toBe(f.admission.principal.id);
  }
  const call = f.fetch.mock.calls[0];
  expect(call).toEqual(['http://127.0.0.1:24388/v1/workflows/neutral.root.v1/runs/neutral-signed-reference',
    expect.objectContaining({ method: 'GET', redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer neutral-own-reader-token',
      'x-archimancy-workflow-admission': 'sealed-current-query' }) })]);
  if (!retained) throw new Error('MISSING_RETAINED_BINDINGS');
  await expect(selectedRoot(retained).attach({ provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt)).rejects.toThrow('SCOPE_CLOSED');
  expect(() => callback()).toThrow('SCOPE_CLOSED');
});

// typecast: Closed receipt-field mismatch matrix, never an authority constructor.
it.each(['application', 'operationId', 'operationVersion', 'catalogRevision', 'audience'] as const)('refuses mismatched selected %s before callback/sealing/GET', async key => {
  const f = fixture(), run = vi.fn(async () => 'MUST_NOT_RUN');
  await expect(f.runtime.run({ ...f.current, receipt: { ...f.receipt, [key]: 'foreign' } }, run)).rejects.toThrow('ADMISSION_INVALID');
  expect(run).not.toHaveBeenCalled(); expect(f.sealAdmission).not.toHaveBeenCalled(); expect(f.fetch).not.toHaveBeenCalled();
});

it('refuses absent receipt, foreign principal/context and expired inherited deadline before reads', async () => {
  const f = fixture(), run = vi.fn(async () => 'MUST_NOT_RUN');
  for (const current of [{ ...f.current, receipt: undefined },
    { ...f.current, receipt: { ...f.receipt, principal: testApplicationPrincipal('another-reader') } },
    { ...f.current, receipt: { ...f.receipt, trustedContextDigest: 'foreign' } }]) {
    await expect(f.runtime.run(current, run)).rejects.toThrow('ADMISSION_INVALID');
  }
  await expect(f.runtime.run({ ...f.current, admission: { ...f.admission, deadline: new Date(Date.now() - 1).toISOString() } }, run)).rejects.toThrow('DEADLINE');
  expect(run).not.toHaveBeenCalled(); expect(f.fetch).not.toHaveBeenCalled();
});

it('captures options before execution and does not follow later token, endpoint or contract mutations', async () => {
  const f = fixture(); f.options.token = 'MUST_NOT_BORROW_ORIGIN_TOKEN';
  f.query.operationId = 'archimancy://queries/foreign/snapshot'; f.binding.endpoint = 'http://foreign.invalid:8080';
  const callback = f.runtime.callback(f.current.queryId, bindings => async () => selectedRoot(bindings).attach(
    { provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt));
  await f.runtime.run(f.current, callback);
  expect(f.fetch).toHaveBeenCalledWith(expect.stringContaining('http://127.0.0.1:24388/'), expect.objectContaining({
    headers: expect.objectContaining({ authorization: 'Bearer neutral-own-reader-token' }) }));
});

it('leaves unrelated query execution unchanged and refuses an unconfigured observer callback', async () => {
  const f = fixture(), run = vi.fn(async () => 'ordinary-query-result');
  expect(await f.runtime.run({ queryId: 'ordinary.query', admission: undefined, receipt: undefined }, run)).toBe('ordinary-query-result');
  expect(run).toHaveBeenCalledOnce(); expect(f.fetch).not.toHaveBeenCalled();
  expect(() => f.runtime.callback('ordinary.query', () => () => 'MUST_NOT_RUN')).toThrow('OPTIONS_INVALID');
});

it('refuses duplicate query/binding identities and external endpoints before any fetch', () => {
  const f = fixture();
  expect(() => createApplicationLocalQueryWorkflowObservationExecution({ ...f.options, queries: [f.query, f.query] })).toThrow('OPTIONS_INVALID');
  expect(() => createApplicationLocalQueryWorkflowObservationExecution({ ...f.options, queries: [{ ...f.query, bindings: [...f.query.bindings, ...f.query.bindings] }] })).toThrow('OPTIONS_INVALID');
  expect(() => createApplicationLocalQueryWorkflowObservationExecution({ ...f.options, queries: [{ ...f.query, bindings: [{ ...f.binding, endpoint: 'http://foreign.invalid:8080' }] }] })).toThrow('TRANSPORT_INVALID');
  expect(f.fetch).not.toHaveBeenCalled();
});

it('retires the facade after callback failure and aborts before any borrowed invocation can read', async () => {
  const f = fixture(); let retained: Readonly<Record<string, unknown>> | undefined;
  const failure = new Error('neutral-callback-failure');
  const callback = f.runtime.callback(f.query.id, bindings => async () => { retained = bindings; throw failure; });
  await expect(f.runtime.run(f.current, callback)).rejects.toBe(failure);
  if (!retained) throw new Error('MISSING_RETAINED_BINDINGS');
  await expect(selectedRoot(retained).attach({ provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt)).rejects.toThrow('SCOPE_CLOSED');
  const controller = new AbortController(); controller.abort();
  await expect(f.runtime.run({ ...f.current, signal: controller.signal }, callback)).rejects.toThrow('ABORTED');
  expect(f.fetch).not.toHaveBeenCalled();
});

it('settles an aborted invocation even when the admission sealer never settles, without issuing a GET', async () => {
  const f = fixture(), controller = new AbortController(); let entered!: () => void;
  const sealing = new Promise<void>(resolve => { entered = resolve; });
  const runtime = createApplicationLocalQueryWorkflowObservationExecution({ ...f.options,
    sealAdmission: async () => { entered(); return new Promise<string>(() => {}); } });
  let retained: Readonly<Record<string, unknown>> | undefined;
  const callback = runtime.callback(f.query.id, bindings => async () => {
    retained = bindings;
    return selectedRoot(bindings).attach({ provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt);
  });
  const outcome = runtime.run({ ...f.current, signal: controller.signal }, callback).catch(error => error);
  await sealing; controller.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fence = new Promise<string>(resolve => { timer = setTimeout(() => resolve('UNSETTLED_SEAL'), 250); });
  try {
    const result = await Promise.race([outcome, fence]);
    expect(result).toBeInstanceOf(Error); expect(result.message).toContain('ABORTED');
    expect(f.fetch).not.toHaveBeenCalled();
    if (!retained) throw new Error('MISSING_RETAINED_BINDINGS');
    await expect(selectedRoot(retained).attach({ provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt)).rejects.toThrow('SCOPE_CLOSED');
  } finally { clearTimeout(timer); }
});

it('does not lend an outer observer scope to a nested ordinary query and restores the owner afterward', async () => {
  const f = fixture(); const callback = f.runtime.callback(f.query.id, bindings => () => selectedRoot(bindings));
  await f.runtime.run(f.current, async () => {
    expect(callback()).toBeDefined();
    await f.runtime.run({ queryId: 'ordinary.query', admission: undefined, receipt: undefined }, async () => {
      expect(() => callback()).toThrow('SCOPE_CLOSED');
      return 'ordinary-result';
    });
    expect(callback()).toBeDefined();
  });
  expect(f.fetch).not.toHaveBeenCalled();
});

it('never dispatches a GET when a sealer completes after its aborted invocation has retired', async () => {
  const f = fixture(), controller = new AbortController(); let entered!: () => void, finish!: (value: string) => void;
  const sealing = new Promise<void>(resolve => { entered = resolve; });
  const sealed = new Promise<string>(resolve => { finish = resolve; });
  const runtime = createApplicationLocalQueryWorkflowObservationExecution({ ...f.options, sealAdmission: async () => { entered(); return sealed; } });
  const callback = runtime.callback(f.query.id, bindings => async () => selectedRoot(bindings).attach(
    { provider: 'workflow', workflow: 'neutral.root.v1', run: 'neutral-signed-reference' }, admittedAt));
  const outcome = runtime.run({ ...f.current, signal: controller.signal }, callback).catch(error => error);
  await sealing; controller.abort();
  expect((await outcome).message).toContain('ABORTED');
  finish('MUST_NOT_DISPATCH'); await Promise.resolve(); await Promise.resolve();
  expect(f.fetch).not.toHaveBeenCalled(); expect(() => callback()).toThrow('SCOPE_CLOSED');
});
