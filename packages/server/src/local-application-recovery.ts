const recoveryClasses = {
  LOCAL_APPLICATION_HTTP_READINESS_INVALID: 'http-probe',
  LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID: 'provider-probe',
  LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED: 'provider-probe',
  LOCAL_POSTGRES_DOCKER_INVENTORY_UNAVAILABLE: 'provider-probe',
  LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY: 'provider-database-probe',
  LOCAL_OBJECT_STORAGE_BUCKET_UNREADY: 'provider-probe',
  LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED: 'provider-probe',
  LOCAL_JETSTREAM_STREAM_UNREADY: 'provider-probe',
  LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED: 'provider-probe',
  LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY: 'provider-probe',
  LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED: 'provider-probe',
  LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED: 'owned-stopped',
  LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED: 'owned-stopped',
  LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED: 'owned-stopped',
  LOCAL_HATCHET_OWNED_CONTAINER_STOPPED: 'owned-stopped',
} as const;
export type LocalApplicationRecoveryCode = keyof typeof recoveryClasses;
export function localApplicationRecoveryClass(code: LocalApplicationRecoveryCode) { return recoveryClasses[code]; }
function recoveryClassesCode(value: string): value is LocalApplicationRecoveryCode {
  return Object.hasOwn(recoveryClasses, value);
}

/** @internal Only source-named probe samples/stops enter the monitor policy;
 * class and confirmation decide repair. A code alone never grants repair. */
function recoveryCode(cause: unknown): LocalApplicationRecoveryCode | undefined {
  if (!(cause instanceof Error)) return undefined;
  // A proven restricted-role/identity violation is not a transient readiness
  // sample. Preserve the original exception rather than repairing privileges.
  const phase = Object.getOwnPropertyDescriptor(cause, 'phase')?.value;
  if (cause.message === 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID' && (phase === 'role-policy' || phase === 'row-count')) return undefined;
  const message = cause.message;
  return recoveryClassesCode(message) ? message : undefined;
}
export function isRecoverableLocalApplicationFailure(cause: unknown): boolean {
  return recoveryCode(cause) !== undefined;
}

export interface LocalApplicationRecoveryTrigger<TRuntime extends Readonly<object> | undefined> {
  readonly origin: 'passive-readiness-monitor';
  readonly code: LocalApplicationRecoveryCode;
  readonly observedAtUnixMs: number;
  readonly runtime?: TRuntime;
}

/** @internal The actual controller readiness check. Capture its source-owned
 * frontier before reconciliation changes the runtime's current phase. No raw
 * error/message/URL is projected, no extra probe or retry is introduced. */
export async function checkLocalApplicationReadiness<TRuntime extends Readonly<object> | undefined>(application: {
  checkReady(): Promise<void>;
  recoveryObservation(): TRuntime;
}): Promise<Readonly<{ healthy: true }> | Readonly<{ healthy: false; trigger: LocalApplicationRecoveryTrigger<TRuntime> }>> {
  try { await application.checkReady(); return Object.freeze({ healthy: true }); }
  catch (cause) {
    const code = recoveryCode(cause);
    if (code === undefined) throw cause;
    let runtime: TRuntime | undefined;
    try { runtime = application.recoveryObservation(); } catch { /* Diagnostic only; retain the approved recovery code. */ }
    return Object.freeze({ healthy: false, trigger: Object.freeze({ origin: 'passive-readiness-monitor', code,
      observedAtUnixMs: Date.now(), ...(runtime === undefined ? {} : { runtime }) }) });
  }
}

function ownValue(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
}
/** @internal The one running process a confirmed trigger names, when the
 * failure is that process's own liveness or HTTP readiness. Recovery then
 * restarts only that host; every other process keeps serving. A provider
 * outage, or a trigger that names no current process, returns undefined and
 * keeps the complete-root reconcile. */
export function localApplicationRecoveryHost(
  trigger: LocalApplicationRecoveryTrigger<Readonly<object> | undefined>,
  processes: readonly { readonly nodeId: string }[],
): string | undefined {
  if (localApplicationRecoveryClass(trigger.code) !== 'http-probe') return undefined;
  const runtime = trigger.runtime, backend = ownValue(runtime, 'backend');
  const exited = ownValue(runtime, 'phase') === 'process-liveness' ? ownValue(runtime, 'nodeId') : undefined;
  const probed = ownValue(backend, 'phase') === 'http-readiness' ? ownValue(backend, 'nodeId') : undefined;
  const nodeId = exited ?? probed;
  if (typeof nodeId !== 'string' || !nodeId) return undefined;
  return processes.filter(process => process.nodeId === nodeId).length === 1 ? nodeId : undefined;
}
