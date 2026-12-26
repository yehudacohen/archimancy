// typecast-file-boundary: Unknown live Kubernetes status is structurally narrowed before typed TypeKro readiness evaluation.
import type { ReadinessEvaluator, ResourceStatus } from "typekro";
import { registerPortableReadinessEvaluator } from "typekro/advanced";

interface Condition {
  readonly type?: unknown;
  readonly status?: unknown;
  readonly reason?: unknown;
  readonly message?: unknown;
  readonly observedGeneration?: unknown;
}

interface ConditionedResource {
  readonly metadata?: {
    readonly generation?: unknown;
    readonly resourceVersion?: unknown;
    readonly uid?: unknown;
  };
  readonly spec?: {
    readonly replicas?: unknown;
  };
  readonly status?: {
    readonly observedGeneration?: unknown;
    readonly syncedResourceVersion?: unknown;
    readonly replicas?: unknown;
    readonly updatedReplicas?: unknown;
    readonly readyReplicas?: unknown;
    readonly availableReplicas?: unknown;
    readonly unavailableReplicas?: unknown;
    readonly conditions?: readonly Condition[];
  };
}

const observedResourceEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.resource-observed",
  "1",
  (resource: ConditionedResource): ResourceStatus => {
    const observed =
      stringValue(resource.metadata?.uid) ??
      stringValue(resource.metadata?.resourceVersion);
    return {
      ready: observed !== undefined,
      reason: observed ? "ResourceObserved" : "ResourceNotObserved",
      message: observed
        ? "The Kubernetes API has observed the resource."
        : "The Kubernetes API has not returned an observed resource identity.",
    };
  },
);

const observedReadyConditionEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.observed-ready-condition",
  "1",
  (resource: ConditionedResource): ResourceStatus => {
    const status = resource.status;
    const conditions = Array.isArray(status?.conditions)
      ? status.conditions
      : [];
    const ready = conditions.find((condition) => condition.type === "Ready");
    const generation = numericValue(resource.metadata?.generation);
    const observedGeneration =
      numericValue(status?.observedGeneration) ??
      numericValue(ready?.observedGeneration);
    const generationCurrent =
      generation === undefined ||
      (observedGeneration !== undefined && observedGeneration >= generation);
    return {
      ready: generationCurrent && ready?.status === "True",
      reason:
        stringValue(ready?.reason) ??
        (generationCurrent ? "ReadyConditionMissing" : "ObservedGenerationStale"),
      message:
        stringValue(ready?.message) ??
        (generationCurrent
          ? "The controller has not reported Ready=True."
          : `Observed generation ${observedGeneration ?? "none"} is behind desired generation ${generation}.`),
    };
  },
);

const jobCompletionEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.job-completion",
  "1",
  (resource: ConditionedResource): ResourceStatus => {
    const conditions = Array.isArray(resource.status?.conditions)
      ? resource.status.conditions
      : [];
    const complete = conditions.find(
      (condition) =>
        condition.type === "Complete" && condition.status === "True",
    );
    if (complete) {
      return {
        ready: true,
        reason: stringValue(complete.reason) ?? "Complete",
        message: stringValue(complete.message) ?? "Job completed successfully.",
      };
    }
    const failed = conditions.find(
      (condition) => condition.type === "Failed" && condition.status === "True",
    );
    return {
      ready: false,
      reason: stringValue(failed?.reason) ?? "JobRunning",
      message:
        stringValue(failed?.message) ??
        "Job has not reported successful completion.",
      ...(failed ? { terminal: true } : {}),
    };
  },
);

/**
 * Evaluates Kubernetes Deployment rollout completion beyond simple replica
 * availability. During a RollingUpdate (maxUnavailable=0, maxSurge=1) where
 * the previous ReplicaSet stays Ready/Available while the new ReplicaSet crash-
 * loops, status.readyReplicas and status.availableReplicas alone falsely report
 * ready. This evaluator enforces observedGeneration, ProgressDeadlineExceeded,
 * updatedReplicas, exact status.replicas, and zero unavailableReplicas.
 */
export function evaluateDeploymentRolloutReadiness(
  input: unknown,
): ResourceStatus {
  if (!input || typeof input !== "object") {
    return {
      ready: false,
      reason: "StatusMissing",
      message: "Deployment has not been observed yet.",
    };
  }
  const resource = input as ConditionedResource;
  const status = resource.status;
  if (!status || typeof status !== "object") {
    return {
      ready: false,
      reason: "StatusMissing",
      message: "Deployment status not available yet.",
    };
  }
  const expected = numericValue(resource.spec?.replicas) ?? 1;
  const generation = numericValue(resource.metadata?.generation);
  const observedGeneration = numericValue(status.observedGeneration);
  if (
    generation !== undefined &&
    (observedGeneration === undefined || observedGeneration < generation)
  ) {
    return {
      ready: false,
      reason: "GenerationPending",
      message: `Deployment observed generation ${observedGeneration ?? "none"} is behind desired generation ${generation}.`,
    };
  }
  const conditions = Array.isArray(status.conditions) ? status.conditions : [];
  const deadlineExceeded = conditions.find(
    (condition) =>
      condition.type === "Progressing" &&
      condition.status === "False" &&
      condition.reason === "ProgressDeadlineExceeded",
  );
  if (deadlineExceeded) {
    return {
      ready: false,
      reason: "ProgressDeadlineExceeded",
      message:
        stringValue(deadlineExceeded.message) ??
        "Deployment exceeded its progress deadline.",
      terminal: true,
    };
  }
  const totalReplicas = numericValue(status.replicas);
  const unavailableReplicas = numericValue(status.unavailableReplicas) ?? 0;
  if (expected === 0) {
    if ((totalReplicas ?? 0) !== 0 || unavailableReplicas > 0) {
      return {
        ready: false,
        reason: "ScaleDownPending",
        message: `Waiting for Deployment to scale to 0 replicas (${totalReplicas ?? 0} remaining, ${unavailableReplicas} unavailable).`,
      };
    }
    return {
      ready: true,
      reason: "ScaledToZero",
      message: "Deployment has scaled to 0 replicas.",
    };
  }
  const updatedReplicas = numericValue(status.updatedReplicas) ?? 0;
  const readyReplicas = numericValue(status.readyReplicas) ?? 0;
  const availableReplicas = numericValue(status.availableReplicas) ?? 0;
  if (updatedReplicas < expected) {
    return {
      ready: false,
      reason: "UpdatePending",
      message: `Waiting for updated replicas: ${updatedReplicas}/${expected} updated.`,
    };
  }
  if (totalReplicas !== undefined && totalReplicas !== expected) {
    return {
      ready: false,
      reason: "RolloutInProgress",
      message: `Waiting for old replicas to terminate: ${totalReplicas}/${expected} total replicas.`,
    };
  }
  if (unavailableReplicas > 0) {
    return {
      ready: false,
      reason: "UnavailableReplicas",
      message: `Deployment has ${unavailableReplicas} unavailable replica(s).`,
    };
  }
  if (readyReplicas < expected || availableReplicas < expected) {
    return {
      ready: false,
      reason: "ReplicasNotReady",
      message: `Waiting for replicas: ${readyReplicas}/${expected} ready, ${availableReplicas}/${expected} available.`,
    };
  }
  return {
    ready: true,
    reason: "RolloutComplete",
    message: `Deployment has ${updatedReplicas}/${expected} updated, ${readyReplicas}/${expected} ready, and ${availableReplicas}/${expected} available replicas.`,
  };
}

const deploymentRolloutEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.deployment-rollout",
  "1",
  evaluateDeploymentRolloutReadiness,
);

/**
 * Readiness strategies for compiler-owned resources that do not originate
 * from a TypeKro factory call. Authored resources retain their factory
 * strategies; this registry only restores explicit, portable contracts for
 * generated GVKs.
 */
export function generatedResourceReadinessEvaluator(
  apiVersion: string,
  kind: string,
): ReadinessEvaluator<unknown> | undefined {
  const gvk = `${apiVersion}/${kind}`;
  if (gvk === "apps/v1/Deployment") {
    return deploymentRolloutEvaluator as ReadinessEvaluator<unknown>;
  }
  if (
    gvk === "jetstream.nats.io/v1beta2/Consumer" ||
    gvk === "jetstream.nats.io/v1beta2/Stream"
  ) {
    return observedReadyConditionEvaluator as ReadinessEvaluator<unknown>;
  }
  if (gvk === "cilium.io/v2/CiliumNetworkPolicy") {
    // TypeKro's authored Cilium factory intentionally uses wall-clock age as
    // a fallback. Compiler-generated policies instead need a portable strategy
    // because their artifact records are executed by Alchemy independently of
    // the authoring process. API observation is sufficient here: dataplane
    // enforcement is qualified separately by the runtime-access live gate.
    return observedResourceEvaluator as ReadinessEvaluator<unknown>;
  }
  if (gvk === "batch/v1/Job") {
    return jobCompletionEvaluator as ReadinessEvaluator<unknown>;
  }
  return undefined;
}

/**
 * Ready when the controller reports `Ready=True` for the current generation,
 * for example an ExternalSecret whose Secret has been written.
 */
export function readyConditionReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return observedReadyConditionEvaluator as ReadinessEvaluator<unknown>;
}

/**
 * KRO treats a child without readyWhen as available after the API server has
 * observed it. Reconstructed raw CRs use the same default in direct mode;
 * application-level status expressions remain responsible for richer domain
 * readiness.
 */
export function observedResourceReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return observedResourceEvaluator as ReadinessEvaluator<unknown>;
}

const syncAttemptedEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.sync-attempted",
  "1",
  (resource: ConditionedResource): ResourceStatus => {
    const conditions = Array.isArray(resource.status?.conditions)
      ? resource.status.conditions
      : [];
    const ready = conditions.find((condition) => condition.type === "Ready");
    const attempted = ready?.status === "True" || ready?.status === "False";
    return {
      ready: attempted,
      reason: stringValue(ready?.reason) ?? "SyncNotAttempted",
      message:
        stringValue(ready?.message) ??
        "The controller has not yet reported the outcome of its first sync.",
    };
  },
);

/**
 * Ready once the controller has reported the outcome of its first sync,
 * success or failure. For an optional restore (an ExternalSecret whose remote
 * value may not exist yet) that must have been tried before what follows it
 * runs, without a missing value stopping the deploy.
 */
export function syncAttemptedReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return syncAttemptedEvaluator as ReadinessEvaluator<unknown>;
}

const externalSecretSyncedEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.external-secret-synced",
  "1",
  (resource: ConditionedResource): ResourceStatus => {
    const conditions = Array.isArray(resource.status?.conditions)
      ? resource.status.conditions
      : [];
    const ready = conditions.find((condition) => condition.type === "Ready");
    const generation = numericValue(resource.metadata?.generation);
    // External Secrets publishes no observedGeneration. It records the spec it
    // last synced as `syncedResourceVersion: "<generation>-<metadata hash>"`.
    const synced = stringValue(resource.status?.syncedResourceVersion);
    const syncedGeneration = synced ? Number(/^(\d+)-/u.exec(synced)?.[1]) : Number.NaN;
    const current =
      generation === undefined ||
      (Number.isSafeInteger(syncedGeneration) && syncedGeneration >= generation);
    return {
      ready: current && ready?.status === "True",
      reason:
        stringValue(ready?.reason) ??
        (current ? "ReadyConditionMissing" : "SyncedGenerationStale"),
      message:
        stringValue(ready?.message) ??
        (current
          ? "The controller has not reported Ready=True."
          : `Synced resource version ${synced ?? "none"} predates generation ${generation}.`),
    };
  },
);

/**
 * Ready once External Secrets has synced the current spec into its target
 * Secret. Its status has no observedGeneration, so the generic Ready-condition
 * evaluator would wait forever on an unchanged, already-synced ExternalSecret.
 */
export function externalSecretSyncedReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return externalSecretSyncedEvaluator as ReadinessEvaluator<unknown>;
}

/**
 * Ready only when the Deployment rollout for the current generation has fully
 * converged (updated, ready, available, exact total replica count, and zero
 * unavailable replicas).
 */
export function deploymentRolloutReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return deploymentRolloutEvaluator as ReadinessEvaluator<unknown>;
}

interface IngressLikeResource {
  readonly status?: {
    readonly loadBalancer?: {
      readonly ingress?: readonly {
        readonly hostname?: unknown;
      }[];
    };
  };
}

const ingressLoadBalancerHostnameEvaluator = registerPortableReadinessEvaluator(
  "archimancy.readiness.ingress-load-balancer-hostname",
  "1",
  (resource: IngressLikeResource): ResourceStatus => {
    const entries = resource.status?.loadBalancer?.ingress;
    const hostname = Array.isArray(entries)
      ? entries
          .map((entry) => stringValue(entry?.hostname))
          .find((value): value is string => value !== undefined)
      : undefined;
    return {
      ready: hostname !== undefined,
      reason: hostname
        ? "LoadBalancerHostnameAssigned"
        : "LoadBalancerHostnamePending",
      message: hostname
        ? `Ingress load balancer hostname ${hostname} is assigned.`
        : "Ingress has not reported status.loadBalancer.ingress[0].hostname.",
    };
  },
);

/**
 * Ready once the Ingress controller publishes a non-empty load balancer
 * hostname in `status.loadBalancer.ingress[].hostname`.
 */
export function ingressLoadBalancerHostnameReadinessEvaluator(): ReadinessEvaluator<unknown> {
  return ingressLoadBalancerHostnameEvaluator as ReadinessEvaluator<unknown>;
}

function numericValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}
