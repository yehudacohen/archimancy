// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1 } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createApplicationQueryWorkflowObserver, createApplicationQueryWorkflowObservationInvocation } from '../src/application-query-workflow-observer.js';

const queryOperationId = 'archimancy://queries/neutral.query/snapshot';
const admittedAt = '2026-10-14T12:00:00.000Z';
const reference = { provider: 'workflow', workflow: 'neutral.inspect.v1', run: 'neutral-retained-reference' };
function fixture() {
  let active = true;
  const controller = new AbortController();
  const scope = { admission: createApplicationRequestAdmissionContextV1({ admission: { principal: testApplicationPrincipal('neutral-reader'), trustedContext: {} },
    operation: { id: queryOperationId, transport: 'http' }, correlationId: 'neutral-observation' }), signal: controller.signal,
    deadlineMonotonicMs: performance.now() + 5000, active: () => active };
  const request = vi.fn(async (_reference: string, _options: object): Promise<unknown> => ({ phase: 'Running', admittedAt }));
  const observer = createApplicationQueryWorkflowObserver({ contract: reference.workflow, version: 'v1', scope, request });
  return { observer, request, scope, controller, close: () => { active = false; } };
}
it('hydrates a read-only handle and clips every observation to the invocation deadline', async () => {
  const f = fixture(); const run = await f.observer.attach(reference, admittedAt);
  const result = await run.observe({ timeoutMs: 120000 });
  expect(result).toMatchObject({ phase: 'Running', reference, workflowRevision: 'v1' });
  expect(f.request).toHaveBeenCalledTimes(2);
  expect(f.request.mock.calls[1]?.[1]).toMatchObject({ admission: f.scope.admission, signal: f.scope.signal });
  expect(Reflect.get(f.request.mock.calls[1]![1], 'timeoutMs')).toBeLessThanOrEqual(5000);
  for (const operation of ['run', 'start', 'schedule', 'signal', 'cancel']) {
    expect(Object.hasOwn(f.observer, operation)).toBe(false); expect(Object.hasOwn(run, operation)).toBe(false);
  }
  expect(Object.isFrozen(f.observer)).toBe(true); expect(Object.isFrozen(run)).toBe(true);
});
it('refuses foreign workflow references and accessor fields without invoking transport or getters', async () => {
  const f = fixture(); await expect(f.observer.attach({ ...reference, workflow: 'foreign.workflow' }, admittedAt)).rejects.toThrow('REFERENCE_INVALID');
  const getter = vi.fn(() => reference.run); const hostile = { ...reference };
  Object.defineProperty(hostile, 'run', { get: getter });
  await expect(f.observer.attach(hostile, admittedAt)).rejects.toThrow('REFERENCE_INVALID');
  expect(getter).not.toHaveBeenCalled(); expect(f.request).not.toHaveBeenCalled();
});
it('checks authoritative retained admission time before handing out a handle', async () => {
  const f = fixture(); await expect(f.observer.attach(reference, '2026-10-14T12:00:01.000Z')).rejects.toThrow('ADMISSION_MISMATCH');
  expect(f.request).toHaveBeenCalledTimes(1);
});
it('cannot use a retained facade after its invocation ends', async () => {
  const f = fixture(); const run = await f.observer.attach(reference, admittedAt); f.close();
  await expect(run.observe()).rejects.toThrow('SCOPE_CLOSED'); expect(f.request).toHaveBeenCalledTimes(1);
});
it('refuses aborted and expired scopes before transport', async () => {
  const aborted = fixture(); aborted.controller.abort(); await expect(aborted.observer.attach(reference, admittedAt)).rejects.toThrow('ABORTED');
  const expired = fixture(); expired.scope.deadlineMonotonicMs = performance.now() - 1;
  await expect(expired.observer.attach(reference, admittedAt)).rejects.toThrow('DEADLINE');
  expect(aborted.request).not.toHaveBeenCalled(); expect(expired.request).not.toHaveBeenCalled();
});
it('rejects a response arriving after the scope is closed', async () => {
  const f = fixture(); f.request.mockImplementation(async () => { f.close(); return { phase: 'Running', admittedAt }; });
  await expect(f.observer.attach(reference, admittedAt)).rejects.toThrow('SCOPE_CLOSED');
});
it('refuses invalid phases and invalid observation bounds', async () => {
  const f = fixture(); const run = await f.observer.attach(reference, admittedAt);
  await expect(run.observe({ timeoutMs: 0 })).rejects.toThrow('OPTIONS_INVALID');
  f.request.mockResolvedValue({ phase: 'arbitrary', admittedAt }); await expect(run.observe()).rejects.toThrow('RESPONSE_INVALID');
});

it('re-proves retained admission on later observations and rejects late caller abort', async () => {
  const f = fixture(); const run = await f.observer.attach(reference, admittedAt);
  f.request.mockResolvedValue({ phase: 'Running', admittedAt: '2026-10-14T12:00:01.000Z' });
  await expect(run.observe()).rejects.toThrow('ADMISSION_MISMATCH');
  const cancel = new AbortController();
  f.request.mockImplementation(async () => { cancel.abort(); return {phase:'Running',admittedAt}; });
  await expect(run.observe({signal:cancel.signal})).rejects.toThrow('ABORTED');
});
it('never invokes response getters and enforces the signed-reference UTF-8 bound', async () => {
  const f = fixture(); const getter = vi.fn(() => ({private:'value'}));
  f.request.mockImplementation(async () => Object.defineProperty({phase:'Running',admittedAt}, 'result', {get:getter}));
  await expect(f.observer.attach(reference,admittedAt)).rejects.toThrow('RESPONSE_INVALID'); expect(getter).not.toHaveBeenCalled();
  await expect(f.observer.attach({...reference,run:'é'.repeat(4097)},admittedAt)).rejects.toThrow('REFERENCE_INVALID');
});

it('owns a bounded deadline abort and retires all handles on close without changing ordinary query timers', async () => {
  const f = fixture();
  const receipt: ApplicationAuthorizationReceipt = {apiVersion:'archimancy.authorizationReceipt/v1alpha1',id:'receipt-neutral',application:'test',
    operationId:queryOperationId,operationVersion:'v1',catalogRevision:'catalog-test-v1',authorityRevision:f.scope.admission.authorityRevision,
    principal:f.scope.admission.principal,trustedContextDigest:f.scope.admission.trustedContext.digest,matchedPermissionIds:[],matchedGrantIds:[],
    inputDigest:'sha256:'+'a'.repeat(64),target:{kind:'all'},scopeEvidence:[],audience:'gateway.neutral',transport:'http',admittedAt:new Date().toISOString()};
  const invocation = createApplicationQueryWorkflowObservationInvocation({admission:f.scope.admission,receipt,timeoutMs:20});
  try {
    expect(invocation.scope.admission.authorizationReceipt).toMatchObject({operationId:receipt.operationId,inputDigest:receipt.inputDigest});
    await new Promise(resolve=>setTimeout(resolve,40));
    expect(invocation.scope.signal.aborted).toBe(true);
  } finally { invocation.close(); }
  expect(invocation.scope.active()).toBe(false);
  const closed = createApplicationQueryWorkflowObservationInvocation({admission:f.scope.admission,receipt,timeoutMs:5000});
  const observer = createApplicationQueryWorkflowObserver({contract:reference.workflow,version:'v1',scope:closed.scope,request:f.request});
  const run = await observer.attach(reference,admittedAt); closed.close();
  await expect(run.observe()).rejects.toThrow('SCOPE_CLOSED'); expect(closed.scope.signal.aborted).toBe(true);
});
