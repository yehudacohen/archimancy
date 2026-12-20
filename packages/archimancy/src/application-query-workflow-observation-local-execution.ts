import type { ApplicationAdmissionContextV1, ApplicationAdmissionInvocationContextV1, ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationQueryWorkflowObservationExecution } from './application-query-workflow-observation-execution.js';
import { createApplicationLocalQueryWorkflowObservationTransport, createApplicationQueryWorkflowObserver } from './application-query-workflow-observer.js';

/** @internal Exact compiler-selected query and workflow bindings. These values
 * are not a read grant; the receiver revalidates the signed reference and both
 * current authorities before reading any workflow provider state. */
export interface ApplicationLocalQueryWorkflowObservationContract {
  readonly id: string;
  readonly application: string;
  readonly operationId: string;
  readonly version: string;
  readonly catalogRevision: string;
  readonly audience: string;
  readonly timeoutMs: number;
  readonly bindings: readonly { readonly identifier: string; readonly contract: string; readonly version: string; readonly endpoint: string }[];
}

/** @internal Node Local composition for generated query gateways. No ambient
 * credentials, origin-caller tokens, workflow authoring replay or new authority. */
export function createApplicationLocalQueryWorkflowObservationExecution(input: {
  readonly queries: readonly ApplicationLocalQueryWorkflowObservationContract[];
  readonly token: string;
  readonly maximumResponseBytes: number;
  readonly sealAdmission: (admission: ApplicationAdmissionContextV1) => Promise<string>;
}) {
  const execution = createApplicationQueryWorkflowObservationExecution();
  const queries = new Map<string, {
    readonly contract: Readonly<Omit<ApplicationLocalQueryWorkflowObservationContract, 'bindings'>>;
    readonly bindings: readonly { readonly identifier: string; readonly contract: string; readonly version: string;
      readonly request: ReturnType<typeof createApplicationLocalQueryWorkflowObservationTransport> }[];
  }>();
  const token = input.token, maximumResponseBytes = input.maximumResponseBytes, sealAdmission = input.sealAdmission;
  const invalid = () => new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_OPTIONS_INVALID');
  if (!Array.isArray(input.queries) || !input.queries.length || typeof sealAdmission !== 'function') throw invalid();
  for (const query of input.queries) {
    if (!query || [query.id, query.application, query.operationId, query.version, query.catalogRevision, query.audience]
      .some(value => typeof value !== 'string' || !value.trim()) || queries.has(query.id)
      || !Number.isSafeInteger(query.timeoutMs) || query.timeoutMs < 1 || query.timeoutMs > 120000
      || !Array.isArray(query.bindings) || !query.bindings.length) throw invalid();
    const names = new Set<string>();
    const bindings = query.bindings.map((binding: ApplicationLocalQueryWorkflowObservationContract['bindings'][number]) => {
      if (!binding || typeof binding.identifier !== 'string' || !/^[A-Za-z_$][\w$]*$/u.test(binding.identifier)
        || names.has(binding.identifier) || typeof binding.version !== 'string' || !binding.version.trim()
        || typeof binding.contract !== 'string' || !binding.contract.trim() || typeof binding.endpoint !== 'string') throw invalid();
      names.add(binding.identifier);
      const request = createApplicationLocalQueryWorkflowObservationTransport({ endpoint: binding.endpoint,
        contract: binding.contract, token, maximumResponseBytes, sealAdmission });
      return Object.freeze({ identifier: binding.identifier, contract: binding.contract, version: binding.version, request });
    });
    const contract = Object.freeze({ id: query.id, application: query.application, operationId: query.operationId,
      version: query.version, catalogRevision: query.catalogRevision, audience: query.audience, timeoutMs: query.timeoutMs });
    queries.set(contract.id, Object.freeze({ contract, bindings: Object.freeze(bindings) }));
  }
  return Object.freeze({
    callback<TArguments extends readonly unknown[], TResult>(queryId: string,
      factory: (bindings: Readonly<Record<string, unknown>>) => (...arguments_: TArguments) => TResult) {
      if (!queries.has(queryId)) throw invalid();
      return execution.callback(queryId, factory);
    },
    async run<T>(current: { readonly queryId: string; readonly admission: ApplicationAdmissionInvocationContextV1 | undefined;
      readonly receipt: ApplicationAuthorizationReceipt | undefined; readonly signal?: AbortSignal }, run: () => Promise<T>): Promise<T> {
      const selected = queries.get(current.queryId);
      // Ordinary query work keeps its own execution semantics, without borrowing
      // an outer query observer scope when gateways invoke queries recursively.
      if (!selected) return execution.withoutInvocation(run);
      const { contract, bindings } = selected, receipt = current.receipt, admission = current.admission;
      if (!receipt || !admission || admission.operation.transport !== 'http' || receipt.transport !== 'http'
        || receipt.application !== contract.application || receipt.operationId !== contract.operationId
        || receipt.operationVersion !== contract.version || receipt.catalogRevision !== contract.catalogRevision
        || receipt.audience !== contract.audience || receipt.principal.id !== admission.principal.id
        || receipt.authorityRevision !== admission.authorityRevision || receipt.trustedContextDigest !== admission.trustedContext.digest) {
        throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID');
      }
      return execution.run({ queryId: contract.id, admission, receipt, timeoutMs: contract.timeoutMs,
        ...(current.signal ? { signal: current.signal } : {}),
        bindings: scope => Object.fromEntries(bindings.map(binding => [binding.identifier,
          createApplicationQueryWorkflowObserver({ contract: binding.contract, version: binding.version, scope, request: binding.request })])),
      }, run);
    },
  });
}
