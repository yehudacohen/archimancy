// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1 } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createApplicationQueryWorkflowObservationExecution } from '../src/application-query-workflow-observation-execution.js';
import { createApplicationQueryWorkflowObserver, type ApplicationQueryWorkflowObservationScope } from '../src/application-query-workflow-observer.js';

function fixture(queryId = 'neutral.status', principalId = 'neutral-reader') {
  const operationId: ApplicationAuthorizationReceipt['operationId'] = `archimancy://queries/${queryId}/snapshot`;
  const admission = createApplicationRequestAdmissionContextV1({
    admission: { principal: testApplicationPrincipal(principalId), trustedContext: {} },
    operation: { id: operationId, transport: 'http' }, correlationId: 'neutral-invocation',
  });
  const receipt: ApplicationAuthorizationReceipt = {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'receipt-neutral', application: 'test',
    operationId, operationVersion: 'v1', catalogRevision: 'catalog-test-v1',
    authorityRevision: admission.authorityRevision, principal: admission.principal, trustedContextDigest: admission.trustedContext.digest,
    matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'sha256:' + 'a'.repeat(64), target: {kind:'all'}, scopeEvidence: [{kind:'all'}],
    audience: 'gateway.neutral', transport: 'http', admittedAt: new Date().toISOString(),
  };
  return {queryId,admission,receipt,timeoutMs:5000};
}

it('isolates simultaneous query invocations and never hydrates a factory outside the selected query scope', async () => {
  const execution = createApplicationQueryWorkflowObservationExecution();
  const factory = vi.fn(bindings => () => bindings.identity);
  const read = execution.callback('neutral.status',factory);
  expect(()=>read()).toThrow('SCOPE_CLOSED'); expect(factory).not.toHaveBeenCalled();
  let entered=0;let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
  const run=(id:string)=>execution.run({...fixture('neutral.status',id),bindings:scope=>({identity:scope.admission.principal.id})},async()=>{
    entered++;if(entered===2)release();await barrier;return read();
  });
  expect(await Promise.all([run('reader-a'),run('reader-b')])).toEqual(['reader-a','reader-b']);
  expect(factory).toHaveBeenCalledTimes(2);
  await execution.run({...fixture('another.status'),bindings:()=>({})},async()=>{expect(()=>read()).toThrow('SCOPE_CLOSED');});
  expect(factory).toHaveBeenCalledTimes(2); expect(()=>read()).toThrow('SCOPE_CLOSED');
});

it('retires real observer facades on success, callback failure and binding failure', async () => {
  const execution=createApplicationQueryWorkflowObservationExecution();
  const admittedAt='2026-10-14T12:00:00.000Z';
  const request=vi.fn(async()=>({phase:'Running',admittedAt}));
  let retained:ReturnType<typeof createApplicationQueryWorkflowObserver>|undefined;
  const callback=execution.callback('neutral.status',bindings=>async()=>{
    const observer=bindings.Root;if(!observer||typeof observer!=='object')throw new Error('Missing facade');
    const attach=Reflect.get(observer,'attach');return attach({provider:'workflow',workflow:'neutral.root.v1',run:'neutral-reference'},admittedAt);
  });
  const bindings=(scope:ApplicationQueryWorkflowObservationScope)=>{
    retained=createApplicationQueryWorkflowObserver({contract:'neutral.root.v1',version:'v1',scope,request});return {Root:retained};
  };
  await execution.run({...fixture(),bindings},callback);
  await expect(retained!.attach({provider:'workflow',workflow:'neutral.root.v1',run:'neutral-reference'},admittedAt)).rejects.toThrow('SCOPE_CLOSED');
  expect(request).toHaveBeenCalledTimes(1);
  const failure=new Error('neutral callback failure');
  await expect(execution.run({...fixture(),bindings},async()=>{throw failure;})).rejects.toBe(failure);
  await expect(retained!.attach({provider:'workflow',workflow:'neutral.root.v1',run:'neutral-reference'},admittedAt)).rejects.toThrow('SCOPE_CLOSED');
  let abandoned:ApplicationQueryWorkflowObservationScope|undefined;
  await expect(execution.run({...fixture(),bindings:scope=>{abandoned=scope;throw failure;}},callback)).rejects.toBe(failure);
  expect(abandoned!.active()).toBe(false);expect(abandoned!.signal.aborted).toBe(true);
});

it('restores an outer query scope after a nested query and closes each scope independently', async () => {
  const execution=createApplicationQueryWorkflowObservationExecution();
  const outer=execution.callback('outer',bindings=>()=>bindings.identity);
  const inner=execution.callback('inner',bindings=>()=>bindings.identity);
  await execution.run({...fixture('outer','outer-reader'),bindings:scope=>({identity:scope.admission.principal.id})},async()=>{
    expect(outer()).toBe('outer-reader');
    await execution.run({...fixture('inner','inner-reader'),bindings:scope=>({identity:scope.admission.principal.id})},async()=>{
      expect(inner()).toBe('inner-reader');expect(()=>outer()).toThrow('SCOPE_CLOSED');
    });
    expect(outer()).toBe('outer-reader');expect(()=>inner()).toThrow('SCOPE_CLOSED');
  });
});

it('refuses missing authorization and aborts borrowed callbacks before factory execution', async () => {
  const execution=createApplicationQueryWorkflowObservationExecution();const bindings=vi.fn(()=>({}));const run=vi.fn(async()=>undefined);
  await expect(execution.run({...fixture(),receipt:undefined,bindings},run)).rejects.toThrow('ADMISSION_INVALID');
  expect(bindings).not.toHaveBeenCalled();expect(run).not.toHaveBeenCalled();
  const controller=new AbortController();const factory=vi.fn(()=>()=>undefined);const read=execution.callback('neutral.status',factory);
  await expect(execution.run({...fixture(),signal:controller.signal,bindings},async()=>{controller.abort();expect(()=>read()).toThrow('ABORTED');})).rejects.toThrow('ABORTED');
  expect(factory).not.toHaveBeenCalled();
});

it('refuses already-aborted entry and fences a value returned after the monotonic deadline', async () => {
  const execution=createApplicationQueryWorkflowObservationExecution();const controller=new AbortController();controller.abort();
  const bindings=vi.fn(()=>({}));const run=vi.fn(async()=> 'late');
  await expect(execution.run({...fixture(),signal:controller.signal,bindings},run)).rejects.toThrow('ABORTED');
  expect(bindings).not.toHaveBeenCalled();expect(run).not.toHaveBeenCalled();
  const clock=vi.spyOn(performance,'now');
  try {
    let scope:ApplicationQueryWorkflowObservationScope|undefined;
    await expect(execution.run({...fixture(),bindings:current=>{scope=current;return {};}},async()=>{
      clock.mockReturnValue(scope!.deadlineMonotonicMs+1);return 'late';
    })).rejects.toThrow('DEADLINE');
    expect(scope!.active()).toBe(false);expect(scope!.signal.aborted).toBe(true);
  } finally {clock.mockRestore();}
});
