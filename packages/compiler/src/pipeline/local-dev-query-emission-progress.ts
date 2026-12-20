import { AsyncLocalStorage } from 'node:async_hooks';
import type { LocalDevQueryRequestStep } from './local-dev-query-request-step-data.js';

const steps = ['emission-planning', 'emission-preparation', 'emission-preparation-identity', 'emission-preparation-callbacks', 'emission-preparation-queries', 'emission-preparation-entry', 'emission-preparation-resources', 'emission-bundling', 'emission-build-entered', 'emission-context-retiring', 'emission-context-creating', 'emission-context-recreated-rebuild', 'emission-context-retained-rebuild', 'emission-artifacts'] as const;
type EmissionStep = typeof steps[number];
interface Progress { open: boolean; reached: number; pending: Promise<void>; readonly send: (step: LocalDevQueryRequestStep) => Promise<void>; }
const active = new AsyncLocalStorage<Progress>();

/** Private request-only diagnostic scope. At most fourteen ordered, awaited writes;
 * no timer, source/error data, process, readiness or execution authority. Marks
 * describe the furthest entered boundary, not completion or exclusive work:
 * different selected artifacts may prepare/bundle concurrently. */
export async function withLocalDevQueryEmissionProgress<T>(send: ((step: LocalDevQueryRequestStep) => Promise<void>) | undefined,
  use: () => Promise<T>): Promise<T> {
  if (!send) return use();
  if (active.getStore()) throw new Error('LOCAL_DEV_QUERY_EMISSION_PROGRESS_NESTED');
  const scope: Progress = { open: true, reached: -1, pending: Promise.resolve(), send };
  let outcome: { value: T } | { cause: unknown };
  try { outcome = { value: await active.run(scope, use) }; }
  catch (cause) { outcome = { cause }; }
  scope.open = false;
  // Already accepted writes stay joined even when emission throws. A saved
  // callback cannot append after this boundary; no diagnostic task is detached.
  try { await scope.pending; }
  catch (cause) {
    if ('cause' in outcome && !Object.is(outcome.cause, cause)) {
      throw new AggregateError([outcome.cause, cause], 'Query emission and diagnostic transport failed.', { cause: outcome.cause });
    }
    throw cause;
  }
  if ('cause' in outcome) throw outcome.cause;
  return outcome.value;
}

/** Fixed maintained emitter only. Baseline/cold/nonrequest emission is unchanged.
 * Parallel artifacts cannot emit duplicate or backward checkpoints. */
export async function markLocalDevQueryEmission(step: EmissionStep): Promise<void> {
  const scope = active.getStore();
  if (!scope) return;
  if (!scope.open) throw new Error('LOCAL_DEV_QUERY_EMISSION_PROGRESS_CLOSED');
  const index = steps.indexOf(step);
  if (index < 0) throw new Error('LOCAL_DEV_QUERY_EMISSION_PROGRESS_INVALID');
  if (index <= scope.reached) return;
  scope.reached = index;
  const pending = scope.pending.then(() => scope.send(step));
  scope.pending = pending;
  void pending.catch(() => {});
  await pending;
}
