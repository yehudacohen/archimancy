/**
 * A generated workload that has a liveness probe also gets a startup probe
 * against the same handler. Liveness only starts after startup succeeds, so a
 * slow-starting worker is not restarted before it listens.
 *
 * The budget is 5 s x 60 failures (5 minutes). Liveness keeps its own period
 * and threshold after startup.
 */
export const generatedStartupProbeBudget = Object.freeze({ periodSeconds: 5, failureThreshold: 60 });

const probeHandlerKeys = ['httpGet', 'exec', 'tcpSocket', 'grpc'] as const;

export function generatedStartupProbe(
  livenessProbe: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const handlerKey = probeHandlerKeys.find((key) => livenessProbe[key] !== undefined);
  if (handlerKey === undefined) {
    throw new Error('A startup probe needs a liveness probe with an httpGet, exec, tcpSocket or grpc handler.');
  }
  return {
    [handlerKey]: livenessProbe[handlerKey],
    periodSeconds: generatedStartupProbeBudget.periodSeconds,
    failureThreshold: generatedStartupProbeBudget.failureThreshold,
    ...(livenessProbe.timeoutSeconds === undefined ? {} : { timeoutSeconds: livenessProbe.timeoutSeconds }),
  };
}

/** Spread into a container: the liveness probe unchanged, plus its startup probe. */
export function generatedLivenessWithStartupProbe<Liveness extends Readonly<Record<string, unknown>>>(
  livenessProbe: Liveness,
): { readonly startupProbe: Readonly<Record<string, unknown>>; readonly livenessProbe: Liveness } {
  return { startupProbe: generatedStartupProbe(livenessProbe), livenessProbe };
}
