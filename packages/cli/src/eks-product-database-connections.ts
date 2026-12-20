// The most PostgreSQL connections each compiled workload can hold to one product database, from its compiled
// Kubernetes objects: every process leases one shared pool per database URL (its login role), of at most
// `ARCHIMANCY_POSTGRES_POOL_MAX` connections, plus that pool's LISTEN connection and one dedicated channel listener.
// A rollout runs the most pods the workload scales to, plus its surge.
import { applicationPostgresDefaultPoolMax, applicationPostgresPoolMaxEnvironment } from '@archimancy/archimancy/postgres-runtime-contract';

/** Connections beyond the pool a process may hold to one database: the pool's LISTEN connection and one channel listener. */
export const applicationPostgresProcessDedicatedConnections = 2;

interface CompiledObject {
  readonly kind: string;
  readonly metadata?: { readonly name?: string };
  // biome-ignore lint/suspicious/noExplicitAny: compiled Kubernetes objects are read as untyped JSON after kind checks.
  readonly spec?: any;
}

const integer = (value: unknown, fallback: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;

/** Extra pods a rolling update may start: an absolute count or a percentage of the pods, rounded up. */
function surge(value: unknown, pods: number): number {
  if (typeof value === 'number') return integer(value, 0);
  const percent = typeof value === 'string' ? /^(\d+)%$/u.exec(value)?.[1] : undefined;
  if (percent !== undefined) return Math.ceil((pods * Number(percent)) / 100);
  return Math.ceil(pods / 4);
}

/** The pool size a container's process declares, or the runtime default. */
function poolMax(container: { readonly env?: readonly { readonly name?: unknown; readonly value?: unknown }[] }): number {
  const declared = container.env?.find((variable) => variable.name === applicationPostgresPoolMaxEnvironment)?.value;
  const parsed = typeof declared === 'string' && /^\d+$/u.test(declared) ? Number(declared) : undefined;
  return parsed ?? applicationPostgresDefaultPoolMax;
}

/**
 * Per Deployment, StatefulSet or Job name, the most connections its pods can hold to one database at once. Only
 * containers that read a database connection Secret (`isDatabaseSecret`) count; autoscalers raise the pod count to
 * their maximum.
 */
export function applicationEksProductWorkloadConnectionCeilings(
  objects: readonly CompiledObject[],
  isDatabaseSecret: (name: string) => boolean,
): ReadonlyMap<string, number> {
  const scaledTo = new Map<string, number>();
  for (const object of objects) {
    const target = object.spec?.scaleTargetRef?.name;
    const maximum = object.kind === 'HorizontalPodAutoscaler' ? object.spec?.maxReplicas
      : object.kind === 'ScaledObject' ? object.spec?.maxReplicaCount : undefined;
    if (typeof target === 'string' && typeof maximum === 'number') scaledTo.set(target, Math.max(scaledTo.get(target) ?? 0, integer(maximum, 0)));
  }
  const ceilings = new Map<string, number>();
  for (const object of objects) {
    const name = object.metadata?.name;
    if (typeof name !== 'string' || (object.kind !== 'Deployment' && object.kind !== 'StatefulSet' && object.kind !== 'Job')) continue;
    const containers: readonly { readonly env?: readonly { readonly name?: unknown; readonly value?: unknown; readonly valueFrom?: { readonly secretKeyRef?: { readonly name?: unknown } } }[] }[] =
      object.spec?.template?.spec?.containers ?? [];
    const perPod = containers
      .filter((container) => container.env?.some((variable) => {
        const secret = variable.valueFrom?.secretKeyRef?.name;
        return typeof secret === 'string' && isDatabaseSecret(secret);
      }))
      .reduce((sum, container) => sum + poolMax(container) + applicationPostgresProcessDedicatedConnections, 0);
    if (perPod === 0) continue;
    const pods = object.kind === 'Job'
      ? integer(object.spec?.parallelism, 1)
      : Math.max(integer(object.spec?.replicas, 1), scaledTo.get(name) ?? 0);
    const extra = object.kind !== 'Deployment' || object.spec?.strategy?.type === 'Recreate'
      ? 0 : surge(object.spec?.strategy?.rollingUpdate?.maxSurge, pods);
    // A workload scaled to zero with no autoscaler opens no connections.
    if (pods + extra > 0) ceilings.set(name, (pods + extra) * perPod);
  }
  return ceilings;
}
