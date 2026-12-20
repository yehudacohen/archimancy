import type { ApplicationAdmissionContextV1, ApplicationAuthorizationReceipt } from '@archimancy/core';
import { withApplicationAdmissionExecutionV1 } from '@archimancy/core';

function isAnonymousPrincipal(principal: object): boolean { return Reflect.get(principal, 'kind') === 'anonymous'; }

/** @internal Generated invocation-scoped read surface, never an engine token or authoring registration. */
export interface ApplicationQueryWorkflowObservationScope {
  readonly admission: ApplicationAdmissionContextV1;
  readonly signal: AbortSignal;
  readonly deadlineMonotonicMs: number;
  readonly active: () => boolean;
}
export function createApplicationQueryWorkflowObserver(input: {
  readonly contract: string;
  readonly version: string;
  readonly scope: ApplicationQueryWorkflowObservationScope;
  readonly request: (reference: string, options: {
    readonly admission: ApplicationAdmissionContextV1;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
  }) => Promise<unknown>;
}) {
  const assertScope = () => {
    if (!input.scope.active()) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_SCOPE_CLOSED');
    if (input.scope.signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
    const remaining = Math.floor(input.scope.deadlineMonotonicMs - performance.now());
    if (remaining < 1) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_DEADLINE');
    return remaining;
  };
  const own = (value: unknown, key: string): unknown => value && typeof value === 'object'
    ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  const read = async (reference: string, options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }) => {
    const remaining = assertScope();
    const timeoutMs = options?.timeoutMs ?? remaining;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_OPTIONS_INVALID');
    const signal = options?.signal ? AbortSignal.any([input.scope.signal, options.signal]) : input.scope.signal;
    if (signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
    const value = await input.request(reference, { admission: input.scope.admission, signal, timeoutMs: Math.min(timeoutMs, remaining) });
    assertScope();
    if (signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
    const phase = own(value, 'phase');
    if (typeof phase !== 'string' || !['Admitted', 'Running', 'Succeeded', 'Failed', 'Cancelled', 'TimedOut'].includes(phase)) {
      throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID');
    const normalized: Record<string, unknown> = {};
    for (const name of ['phase', 'admittedAt', 'startedAt', 'finishedAt', 'progress', 'result', 'error']) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (!descriptor) continue;
      if (!('value' in descriptor)) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID');
      normalized[name] = descriptor.value;
    }
    return Object.freeze(normalized);
  };
  return Object.freeze({
    kind: 'applicationWorkflow',
    definition: Object.freeze({ id: input.contract, version: input.version }),
    async attach(reference: unknown, admittedAt: unknown) {
      assertScope();
      const run = own(reference, 'run');
      if (own(reference, 'provider') !== 'workflow' || own(reference, 'workflow') !== input.contract
        || typeof run !== 'string' || !run || new TextEncoder().encode(run).byteLength > 8192 || typeof admittedAt !== 'string' || !admittedAt
        || !Number.isFinite(Date.parse(admittedAt))) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_REFERENCE_INVALID');
      const initial = await read(run);
      const retained = own(initial, 'admittedAt');
      if (typeof retained !== 'string' || !Number.isFinite(Date.parse(retained))
        || new Date(retained).toISOString() !== new Date(admittedAt).toISOString()) {
        throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_MISMATCH');
      }
      const retainedAdmission = new Date(admittedAt).toISOString();
      const retainedReference = Object.freeze({ provider: 'workflow', workflow: input.contract, run });
      return Object.freeze({ id: run, reference: retainedReference, workflowRevision: input.version,
        async observe(options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }) {
          const value = await read(run, options);
          const admitted = value.admittedAt;
          if (typeof admitted !== 'string' || !Number.isFinite(Date.parse(admitted))
            || new Date(admitted).toISOString() !== retainedAdmission) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_MISMATCH');
          return Object.freeze({ ...value, reference: retainedReference, workflowRevision: input.version });
        },
      });
    },
  });
}

/** @internal One invocation owns the deadline and retires every captured facade. */
export function createApplicationQueryWorkflowObservationInvocation(input: {
  readonly admission: ApplicationAdmissionContextV1;
  readonly receipt: ApplicationAuthorizationReceipt;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}) {
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 120000) {
    throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_OPTIONS_INVALID');
  }
  if (isAnonymousPrincipal(input.admission.principal) || isAnonymousPrincipal(input.receipt.principal) || input.receipt.transport !== 'http') {
    throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID');
  }
  const inherited = input.admission.deadline === undefined ? input.timeoutMs : Date.parse(input.admission.deadline) - Date.now();
  const remaining = Math.min(input.timeoutMs, inherited);
  if (!Number.isFinite(remaining) || remaining < 1) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_DEADLINE');
  const admission = withApplicationAdmissionExecutionV1({ ...input.admission,
    operation: {id:input.receipt.operationId,transport:'http'} }, {authorizationReceipt:input.receipt,
    deadline:new Date(Date.now()+remaining).toISOString()});
  const controller = new AbortController();
  const signal = input.signal ? AbortSignal.any([controller.signal,input.signal]) : controller.signal;
  let active = true;
  const timeout = setTimeout(() => controller.abort(), remaining);
  timeout.unref?.();
  const scope: ApplicationQueryWorkflowObservationScope = Object.freeze({admission,signal,
    deadlineMonotonicMs:performance.now()+remaining,active:()=>active});
  return Object.freeze({scope, close() {active=false;clearTimeout(timeout);controller.abort();}});
}

// A signature/key provider may be asynchronous. A pending seal cannot retain a
// retired invocation or postpone its cancellation indefinitely. The losing seal
// remains observed by Promise.race; no late completion may dispatch a request.
async function sealQueryWorkflowObservationAdmission(signal: AbortSignal,
  seal: (admission: ApplicationAdmissionContextV1) => Promise<string>, admission: ApplicationAdmissionContextV1): Promise<string> {
  const aborted = () => new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
  if (signal.aborted) throw aborted();
  let onAbort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => { onAbort = () => reject(aborted()); signal.addEventListener('abort', onAbort, { once: true }); });
  try {
    return await Promise.race([Promise.resolve().then(() => { if (signal.aborted) throw aborted(); return seal(admission); }), cancelled]);
  } finally { signal.removeEventListener('abort', onAbort); }
}

/** @internal Local endpoint and workload token are supplied only by selected API-owned projection. */
export function createApplicationLocalQueryWorkflowObservationTransport(input: {
  readonly endpoint: string;
  readonly contract: string;
  readonly token: string;
  readonly maximumResponseBytes: number;
  readonly sealAdmission: (admission: ApplicationAdmissionContextV1) => Promise<string>;
}) {
  let endpoint: URL;
  try { endpoint = new URL(input.endpoint); } catch { throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_INVALID'); }
  // Supplier runtime response-memory ceiling, independent of any application.
  const maximumSupportedResponseBytes = 8 * 1024 * 1024;
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password
    || !input.contract.trim() || !input.token.trim()
    || !Number.isSafeInteger(input.maximumResponseBytes) || input.maximumResponseBytes < 1 || input.maximumResponseBytes > maximumSupportedResponseBytes) {
    throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_INVALID');
  }
  return async (reference: string, options: {readonly admission:ApplicationAdmissionContextV1;readonly signal:AbortSignal;readonly timeoutMs:number}):Promise<unknown> => {
    if (isAnonymousPrincipal(options.admission.principal)
      || Reflect.get(options.admission.authorizationReceipt?.principal ?? {},'kind') === 'anonymous'
      || !options.admission.authorizationReceipt || options.admission.operation.transport !== 'http') {
      throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID');
    }
    if (!reference || new TextEncoder().encode(reference).byteLength > 8192
      || !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120000) {
      throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_REFERENCE_INVALID');
    }
    const signal = AbortSignal.any([options.signal,AbortSignal.timeout(options.timeoutMs)]);
    let admission: string;
    try { admission = await sealQueryWorkflowObservationAdmission(signal, input.sealAdmission, options.admission); }
    catch { throw new Error(signal.aborted ? 'APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED' : 'APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID'); }
    if (signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
    if (new TextEncoder().encode(admission).byteLength > 32768) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID');
    let response:Response;
    try {
      response = await fetch(endpoint.origin+'/v1/workflows/'+encodeURIComponent(input.contract)+'/runs/'+encodeURIComponent(reference), {
        method:'GET',redirect:'error',headers:{accept:'application/json',authorization:'Bearer '+input.token,'x-archimancy-workflow-admission':admission},signal,
      });
    } catch {
      throw new Error(signal.aborted?'APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED':'APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_UNAVAILABLE');
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(response.status===401||response.status===403?'APPLICATION_QUERY_WORKFLOW_OBSERVATION_AUTHORIZATION_DENIED':'APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_UNAVAILABLE');
    }
    if (!response.body) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID');
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let bytes = 0; let text = '';
    try {
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > input.maximumResponseBytes) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_BUDGET');
        text += decoder.decode(chunk.value,{stream:true});
      }
      text += decoder.decode();
      if (signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
      try { return JSON.parse(text); } catch { throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID'); }
    } catch (error) {
      if (error instanceof Error && [
        'APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_BUDGET',
        'APPLICATION_QUERY_WORKFLOW_OBSERVATION_RESPONSE_INVALID',
        'APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED',
      ].includes(error.message)) throw error;
      throw new Error(signal.aborted ? 'APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED' : 'APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_UNAVAILABLE');
    } finally { await reader.cancel().catch(()=>undefined); reader.releaseLock(); }
  };
}
