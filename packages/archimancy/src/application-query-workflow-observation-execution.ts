import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApplicationAdmissionInvocationContextV1, ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationQueryWorkflowObservationInvocation, type ApplicationQueryWorkflowObservationScope } from './application-query-workflow-observer.js';

function assertLiveScope(scope: ApplicationQueryWorkflowObservationScope): void {
  if (!scope.active()) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_SCOPE_CLOSED');
  if (scope.signal.aborted) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ABORTED');
  if (performance.now() >= scope.deadlineMonotonicMs) throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_DEADLINE');
}

interface QueryWorkflowObservationInvocation {
  readonly queryId: string;
  readonly scope: ApplicationQueryWorkflowObservationScope;
  readonly bindings: Readonly<Record<string, unknown>>;
}

interface QueryWorkflowObservationNode {
  readonly owner: object;
  readonly invocation: QueryWorkflowObservationInvocation | undefined;
  readonly parent: QueryWorkflowObservationNode | undefined;
}

const activeQueryWorkflowObservations = new AsyncLocalStorage<QueryWorkflowObservationNode>();

function currentQueryWorkflowObservation(owner: object): QueryWorkflowObservationInvocation | undefined {
  for (let node = activeQueryWorkflowObservations.getStore(); node !== undefined; node = node.parent) {
    if (node.owner === owner) return node.invocation;
  }
  return undefined;
}

/** @internal Generated Node query execution; no authoring registration or credential issuance. */
export function createApplicationQueryWorkflowObservationExecution() {
  const owner = {};
  return Object.freeze({
    async run<T>(input: {
      readonly queryId: string;
      readonly admission: ApplicationAdmissionInvocationContextV1 | undefined;
      readonly receipt: ApplicationAuthorizationReceipt | undefined;
      readonly timeoutMs: number;
      readonly signal?: AbortSignal;
      readonly bindings: (scope: ApplicationQueryWorkflowObservationScope) => Readonly<Record<string, unknown>>;
    }, run: () => Promise<T>): Promise<T> {
      if (!input.queryId || !input.admission || !input.receipt) {
        throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID');
      }
      const invocation = createApplicationQueryWorkflowObservationInvocation({
        admission: input.admission,
        receipt: input.receipt,
        timeoutMs: input.timeoutMs,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      try {
        assertLiveScope(invocation.scope);
        const bindings = Object.freeze({ ...input.bindings(invocation.scope) });
        const value = await activeQueryWorkflowObservations.run(
          {
            owner,
            invocation: Object.freeze({ queryId: input.queryId, scope: invocation.scope, bindings }),
            parent: activeQueryWorkflowObservations.getStore(),
          },
          run,
        );
        assertLiveScope(invocation.scope);
        return value;
      } finally {
        invocation.close();
      }
    },
    /** Ordinary nested queries must not borrow an outer observer's scope. */
    withoutInvocation<T>(run: () => Promise<T>): Promise<T> {
      return activeQueryWorkflowObservations.run(
        { owner, invocation: undefined, parent: activeQueryWorkflowObservations.getStore() },
        run,
      );
    },
    callback<TArguments extends readonly unknown[], TResult>(
      queryId: string,
      factory: (bindings: Readonly<Record<string, unknown>>) => (...arguments_: TArguments) => TResult,
    ): (...arguments_: TArguments) => TResult {
      return (...arguments_: TArguments): TResult => {
        const current = currentQueryWorkflowObservation(owner);
        if (!current || current.queryId !== queryId || !current.scope.active()) {
          throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_SCOPE_CLOSED');
        }
        assertLiveScope(current.scope);
        return factory(current.bindings)(...arguments_);
      };
    },
  });
}
