/**
 * A Local recovery restart of a running host whose replacement did not become ready: it exited before Ready, its
 * readiness deadline passed, or the post-restart readiness check refused it. Every other process keeps serving, so
 * the owning controller degrades that member and retries it instead of ending the application.
 *
 * The thrown failure is unchanged; this module only names the members it is about, under a weak registry (no
 * enumerable field, nothing serialized), so a caller can tell this outcome from a failure of the application itself.
 */
const notReadyRestarts = new WeakMap<object, readonly string[]>();

/** @internal Name the members (graph node ids) whose recovery restart did not become ready. */
export function markApplicationLocalHostRestartNotReady(cause: unknown, nodeIds: readonly string[]): void {
  const members = [...new Set(nodeIds)].filter(id => typeof id === 'string' && id.length > 0).sort();
  if (cause && typeof cause === 'object' && members.length) notReadyRestarts.set(cause, Object.freeze(members));
}

/** The members named by `markApplicationLocalHostRestartNotReady` on exactly this failure, if any. */
export function applicationLocalHostRestartNotReady(cause: unknown): readonly string[] | undefined {
  return cause && typeof cause === 'object' ? notReadyRestarts.get(cause) : undefined;
}

const startupReadinessCodes: ReadonlySet<unknown> = new Set(['APPLICATION_PROCESS_READINESS_TIMEOUT', 'APPLICATION_PROCESS_EXITED_BEFORE_READY']);

/**
 * @internal The workloads whose own startup readiness failed somewhere in `cause` (its cause chain and aggregate
 * members, bounded). A process resource reports its startup failure with an own `code`, `phase: 'readiness'` and the
 * `workloadId` it was started as. Anything else in the graph is reported separately as `other`.
 */
export function applicationLocalStartupReadinessFailures(cause: unknown): { readonly workloads: ReadonlySet<string>; readonly other: boolean } {
  const workloads = new Set<string>();
  let other = false;
  const pending: unknown[] = [cause];
  const seen = new Set<unknown>();
  const own = (value: object, key: string): unknown => {
    try { const field = Object.getOwnPropertyDescriptor(value, key); return field && 'value' in field ? field.value : undefined; }
    catch { return undefined; }
  };
  while (pending.length && seen.size < 64) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const code = own(current, 'code'), workload = own(current, 'workloadId');
    if (startupReadinessCodes.has(code) && own(current, 'phase') === 'readiness' && typeof workload === 'string' && workload) workloads.add(workload);
    else if (typeof code === 'string' && code.startsWith('APPLICATION_PROCESS_')) other = true;
    for (const key of ['cause', 'error', 'defect']) pending.push(own(current, key));
    const errors = own(current, 'errors');
    if (Array.isArray(errors)) pending.push(...errors.slice(0, 16));
  }
  return { workloads, other };
}

/** @internal The workload id a process resource reports for `nodeId` (the same bounded, sanitized form). */
export function applicationLocalProcessWorkloadId(nodeId: string): string {
  return nodeId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
}
