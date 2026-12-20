// Fixed negative-only owner diagnostics; no paths, inputs or execution proof.
export const localDevReactiveBuildFailureChecks = Object.freeze([
  'policy', 'generation', 'environment', 'lifetime', 'body-baseline', 'body-member',
  'body-target', 'option-shape', 'option-size', 'options-changed', 'capacity',
  'context-retirement', 'owner-closed', 'owner', 'writer-quiescent', 'writer-active', 'scope-closed', 'writer-failed',
] as const);
export type LocalDevReactiveBuildFailureCheck = typeof localDevReactiveBuildFailureChecks[number];
const issued = new WeakMap<object, LocalDevReactiveBuildFailureCheck>();
/** @internal Only the actual reactive owner uses this constructor. */
export function localDevReactiveBuildFailure(check: LocalDevReactiveBuildFailureCheck): Error {
  const cause = new Error(`LOCAL_DEV_REACTIVE_BUILD_CHECKPOINT_REQUIRED check=${check}`);
  issued.set(cause, check); return cause;
}
/** Exact original identity only. No Error fields/getters, message or cause reads. */
export function issuedLocalDevReactiveBuildFailure(value: unknown): LocalDevReactiveBuildFailureCheck | undefined {
  return value !== null && (typeof value === 'object' || typeof value === 'function') ? issued.get(value) : undefined;
}
