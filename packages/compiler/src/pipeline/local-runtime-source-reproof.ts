import { inspect } from 'node:util';
import { isNativeError, isProxy } from 'node:util/types';
import { issuedCompilerDiscoveryResultFailure, localCompilerDiscoveryResultCause, recordCompilerDiscoveryFailureError } from './compiler-discovery-failure.js';
import { type LocalRuntimeGraphMismatch, isLocalRuntimeGraphMismatch } from './local-runtime-graph-reproof.js';
/** @internal Closed, value-free comparison diagnostics. A mismatch says which
 * proof failed; it does not establish that authored files changed. No digest,
 * path, selected value, error text or private configuration is transported. */
// typecast: Fixed source-owned comparison vocabulary; never supplied by an application.
export const LOCAL_RUNTIME_SOURCE_REPROOF_CODES = [
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_SELECTED_PLAN_MISSING',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_BUNDLE_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_RUNTIME_SNAPSHOT_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_WEB_NOT_CONSUMED',
  'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_ENTRYPOINT_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_MISSING',
  'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_RUNTIME_SNAPSHOT_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_MIGRATION_SNAPSHOT_MISMATCH',
  'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_WEB_NOT_CONSUMED',
  'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH',

] as const;
export type LocalRuntimeSourceReproofCode = typeof LOCAL_RUNTIME_SOURCE_REPROOF_CODES[number];
/** Source reproof failures can select a fresh evaluation. Cancellation,
 * process or storage errors do not select another compiler attempt. */
export function isLocalRuntimeSourceReproofFailure(value: unknown): boolean {
  if (!isNativeError(value) || isProxy(value)) return false;
  const code = Object.getOwnPropertyDescriptor(value, 'code');
  return !!code && Object.hasOwn(code, 'value') && LOCAL_RUNTIME_SOURCE_REPROOF_CODES.some(known => code.value === known);
}

export function failLocalRuntimeSourceReproof(code: LocalRuntimeSourceReproofCode, graphMismatch?: LocalRuntimeGraphMismatch, discoveryResult?: unknown): never {
  const detail = code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH' && isLocalRuntimeGraphMismatch(graphMismatch) ? graphMismatch : undefined;
  const message = detail ? `${code}: memberKind=${detail.memberKind} pathClass=${detail.pathClass}` : code;
  const original = code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'
    ? localCompilerDiscoveryResultCause(discoveryResult) : undefined;
  const error = Object.assign(new Error(message, original ? { cause: original } : undefined), { code, ...(detail ? { graphMismatch: detail } : {}) });
  if (original) Object.defineProperty(error, inspect.custom, { value: () => `Error: ${message}` });
  if (code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED') {
    const failure = issuedCompilerDiscoveryResultFailure(discoveryResult);
    if (failure) recordCompilerDiscoveryFailureError(error, failure);
  }
  throw error;
}

/** Value comparisons only, called with the owning child discovery result. */
export function assertLocalRuntimeCompilerDiscoveryReproof(observed: {
  readonly ok: boolean; readonly selectedPlanPresent: boolean;
  readonly sourceBundleDigest?: string; readonly graphDigest?: string; readonly planDigest?: string;
}, expected: { readonly sourceBundleDigest: string; readonly graphDigest: string; readonly sourcePlanDigest: string }, graphClass?: () => LocalRuntimeGraphMismatch | undefined, discoveryResult?: unknown): void {
  if (!observed.ok) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED', undefined, discoveryResult);
  if (!observed.selectedPlanPresent) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_SELECTED_PLAN_MISSING');
  if (observed.sourceBundleDigest !== expected.sourceBundleDigest) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_BUNDLE_MISMATCH');
  if (observed.graphDigest !== expected.graphDigest) {
    let mismatch: LocalRuntimeGraphMismatch | undefined;
    try { mismatch = graphClass?.(); } catch { /* Diagnostic failure never changes the refusal. */ }
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', mismatch);
  }
  if (observed.planDigest !== expected.sourcePlanDigest) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH');
}
