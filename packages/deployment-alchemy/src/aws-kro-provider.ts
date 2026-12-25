// typecast-file-boundary: Alchemy's KroResource provider service and Kubernetes
// API payloads cross untyped boundaries; runtime checks guard every field.
import { effect as providerLayer, Provider, type ProviderService } from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { KroResource, type KroResourceR, kroProvider } from "typekro/alchemy";
import {
  type ApplicationKubernetesApiTransport,
  applicationEksApiTransport,
} from "./aws-platform-final-backup.js";

export interface KubernetesJobIdentity {
  readonly name: string;
  readonly namespace: string;
}

export interface KubernetesClusterConnection {
  readonly clusterName: string;
  readonly endpoint: string;
  readonly certificateAuthorityData: string;
  readonly region: string;
  readonly awsProfile?: string;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

/**
 * True when a live `batch/v1` `Job` object has reached a terminal failure
 * (`status.conditions` has `Failed=True`, or `status.failed` exceeded
 * `spec.backoffLimit`). Complete, active, or statusless Jobs return `false`.
 */
export function isFailedKubernetesJob(live: unknown): boolean {
  const obj = asRecord(live);
  if (!obj) return false;
  const status = asRecord(obj.status);
  if (!status) return false;
  const conditions = Array.isArray(status.conditions) ? status.conditions : [];
  if (conditions.some((entry) => {
    const condition = asRecord(entry);
    return condition?.type === "Failed" && condition.status === "True";
  })) {
    return true;
  }
  const spec = asRecord(obj.spec);
  const failed = typeof status.failed === "number" ? status.failed : 0;
  const backoffLimit = typeof spec?.backoffLimit === "number" ? spec.backoffLimit : undefined;
  return failed > 0 && backoffLimit !== undefined && failed > backoffLimit;
}

/** Extract `batch/v1` `Job` identity from `KroResource` props, or `undefined` for non-Jobs. */
export function extractKubernetesJobIdentity(props: unknown): KubernetesJobIdentity | undefined {
  const record = asRecord(props);
  const resource = asRecord(record?.resource);
  if (resource?.apiVersion !== "batch/v1" || resource.kind !== "Job") return undefined;
  const metadata = asRecord(resource.metadata);
  const name = metadata?.name;
  if (typeof name !== "string" || !name.trim()) return undefined;
  const ns = metadata?.namespace ?? record?.namespace ?? "default";
  if (typeof ns !== "string" || !ns.trim()) return undefined;
  return { name, namespace: ns };
}

/**
 * Extract an EKS REST connection from resolved `kubeConfigOptions` produced by
 * `applicationAwsEksConnection`. Returns `undefined` when unresolved or incomplete.
 */
export function extractEksConnectionFromKubeConfigOptions(
  kubeConfigOptions: unknown,
  fallbackRegion: string,
): KubernetesClusterConnection | undefined {
  const config = asRecord(kubeConfigOptions);
  const cluster = asRecord(config?.cluster);
  const clusterName = cluster?.name;
  const endpoint = cluster?.server;
  const caData = cluster?.caData;
  if (typeof clusterName !== "string" || typeof endpoint !== "string" || typeof caData !== "string") {
    return undefined;
  }
  const exec = asRecord(asRecord(config?.user)?.exec);
  const args = Array.isArray(exec?.args) ? exec.args.filter((item): item is string => typeof item === "string") : [];
  const flagValue = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const region = flagValue("--region") ?? fallbackRegion;
  const awsProfile = flagValue("--profile");
  return {
    clusterName,
    endpoint,
    certificateAuthorityData: caData,
    region,
    ...(awsProfile ? { awsProfile } : {}),
  };
}

/**
 * Reads a live `batch/v1` `Job`; if it is in a terminal failed state
 * (`Failed=True` / `BackoffLimitExceeded`), deletes it with
 * `propagationPolicy=Background` and waits until the API server returns `404`.
 * Complete or absent Jobs are left untouched (`'unchanged'`).
 */
export async function recoverFailedKubernetesJob(
  transport: ApplicationKubernetesApiTransport,
  identity: KubernetesJobIdentity,
  options?: { readonly maxWaitAttempts?: number; readonly pollIntervalMs?: number },
): Promise<"unchanged" | "deleted-failed"> {
  const basePath = `/apis/batch/v1/namespaces/${encodeURIComponent(identity.namespace)}/jobs/${encodeURIComponent(identity.name)}`;
  const observed = await transport({ method: "GET", path: basePath });
  if (observed.status === 404) return "unchanged";
  if (observed.status !== 200) {
    throw new Error(`KUBERNETES_JOB_READ_FAILED: GET ${identity.namespace}/${identity.name} returned HTTP ${observed.status}.`);
  }
  if (!isFailedKubernetesJob(observed.body)) return "unchanged";
  const deleted = await transport({ method: "DELETE", path: `${basePath}?propagationPolicy=Background` });
  if (deleted.status !== 200 && deleted.status !== 202 && deleted.status !== 404) {
    throw new Error(`KUBERNETES_JOB_DELETE_FAILED: DELETE ${identity.namespace}/${identity.name} returned HTTP ${deleted.status}.`);
  }
  if (deleted.status === 404) return "deleted-failed";
  const maxAttempts = options?.maxWaitAttempts ?? 60;
  const intervalMs = options?.pollIntervalMs ?? 1000;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const check = await transport({ method: "GET", path: basePath });
    if (check.status === 404) return "deleted-failed";
    if (intervalMs > 0) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`KUBERNETES_JOB_DELETE_TIMEOUT: failed Job ${identity.namespace}/${identity.name} was still present after ${maxAttempts} polls.`);
}

/**
 * Wraps TypeKro's `kroProvider` so terminal failed `batch/v1` `Job` objects
 * (for example `BackoffLimitExceeded` left behind by a transient network/IAM
 * outage) are replaced on the next deploy instead of silently staying `Failed`.
 * Already-`Complete` Jobs remain idempotent no-ops.
 */
export function applicationAwsKroProvider(options: {
  readonly region: string;
  readonly transportForProps?: (props: unknown) => ApplicationKubernetesApiTransport | undefined;
  readonly baseProviderLayer?: Layer.Layer<Provider<KroResourceR>, never, never>;
}) {
  const tag = Provider<KroResourceR>(KroResource.Type);
  type TypeKroDiffInput = Parameters<NonNullable<ProviderService<KroResourceR>["diff"]>>[0];
  type TypeKroReconcileInput = Parameters<ProviderService<KroResourceR>["reconcile"]>[0];
  const transportFor = options.transportForProps ?? ((props: unknown): ApplicationKubernetesApiTransport | undefined => {
    const connection = extractEksConnectionFromKubeConfigOptions(
      asRecord(props)?.kubeConfigOptions,
      options.region,
    );
    if (!connection) return undefined;
    return applicationEksApiTransport(connection, connection.awsProfile ? { awsProfile: connection.awsProfile } : {});
  });
  return providerLayer(
    KroResource,
    Effect.map(tag, (inner) => ({
      ...inner,
      diff: (input: TypeKroDiffInput) => Effect.gen(function* () {
        const job = extractKubernetesJobIdentity(input.news);
        if (job) {
          const outputRecord = asRecord(input.output);
          if (isFailedKubernetesJob(outputRecord?.deployedResource)) {
            return { action: "replace" as const, deleteFirst: true };
          }
          const transport = transportFor(input.news) ?? transportFor(input.olds);
          if (transport) {
            const path = `/apis/batch/v1/namespaces/${encodeURIComponent(job.namespace)}/jobs/${encodeURIComponent(job.name)}`;
            const live = yield* Effect.tryPromise({
              try: () => transport({ method: "GET", path }),
              catch: (error) => {
                console.warn(`Warning: failed to read live Job ${job.namespace}/${job.name} during diff: ${error instanceof Error ? error.message : String(error)}`);
                return undefined;
              },
            }).pipe(Effect.catch(() => Effect.succeed(undefined)));
            if (live?.status === 200 && isFailedKubernetesJob(live.body)) {
              return { action: "replace" as const, deleteFirst: true };
            }
          }
        }
        return yield* (inner.diff ? inner.diff(input) : Effect.succeed(undefined));
      }),
      reconcile: (input: TypeKroReconcileInput) => Effect.gen(function* () {
        const job = extractKubernetesJobIdentity(input.news);
        if (job) {
          const transport = transportFor(input.news) ?? transportFor(input.olds);
          if (transport) {
            yield* Effect.tryPromise({
              try: () => recoverFailedKubernetesJob(transport, job),
              catch: (error) => error instanceof Error ? error : new Error(String(error)),
            }).pipe(Effect.orDie);
          }
        }
        return yield* inner.reconcile(input);
      }),
    })) as never,
  ).pipe(Layer.provide(options.baseProviderLayer ?? kroProvider));
}
