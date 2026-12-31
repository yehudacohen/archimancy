import type { ApplicationAwsDeploymentPlan } from "@archimancy/deployment-contract";
import type { ApplicationKubernetesApiTransport } from "./aws-platform-final-backup.js";

export interface ApplicationStatefulSetVolumeTarget {
  readonly resourceId: string;
  readonly namespace: string;
  readonly statefulSetName: string;
  readonly storageSize: string;
  readonly storageClass: string;
}

export interface ReconcileApplicationStatefulSetVolumeExpansionsRequest {
  readonly transport: ApplicationKubernetesApiTransport;
  readonly plan: Pick<ApplicationAwsDeploymentPlan, "resources">;
  readonly report?: (line: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  /** Maximum time to wait for in-place PVC resize acknowledgement (defaults to 120s). */
  readonly resizeTimeoutMs?: number;
  /** Maximum time to wait for orphan-deleted StatefulSet removal (defaults to 30s). */
  readonly orphanTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export interface ReconcileApplicationStatefulSetVolumeExpansionsResult {
  readonly expanded: readonly {
    readonly namespace: string;
    readonly statefulSetName: string;
    readonly previousSize: string;
    readonly targetSize: string;
    readonly expandedPvcs: readonly string[];
  }[];
}

const STORAGE_UNIT_BYTES: Readonly<Record<string, number>> = {
  "": 1,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  K: 1000,
  M: 1000 ** 2,
  G: 1000 ** 3,
  T: 1000 ** 4,
  P: 1000 ** 5,
};

/** Parses a Kubernetes storage quantity (e.g. `10Gi`, `50Gi`, `512Mi`) to bytes. */
export function parseKubernetesStorageQuantityBytes(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|Pi|K|M|G|T|P)?$/u.exec(quantity.trim());
  if (!match?.[1]) {
    throw new Error(`STATEFULSET_VOLUME_SIZE_INVALID: unrecognized Kubernetes storage quantity ${JSON.stringify(quantity)}.`);
  }
  const value = Number(match[1]);
  const multiplier = STORAGE_UNIT_BYTES[match[2] ?? ""];
  if (!Number.isFinite(value) || value <= 0 || multiplier === undefined) {
    throw new Error(`STATEFULSET_VOLUME_SIZE_INVALID: invalid Kubernetes storage quantity ${JSON.stringify(quantity)}.`);
  }
  return Math.round(value * multiplier);
}

/**
 * Extracts every platform TypeKro composition in the plan that owns a
 * StatefulSet with a declared `storage: { size, storageClass }` PVC spec
 * (for example `incluster.rivet` or `incluster.event-log`).
 */
export function applicationPlanStatefulSetVolumeTargets(
  plan: Pick<ApplicationAwsDeploymentPlan, "resources">,
): readonly ApplicationStatefulSetVolumeTarget[] {
  const targets: ApplicationStatefulSetVolumeTarget[] = [];
  for (const resource of plan.resources) {
    if (resource.service !== "typekro") continue;
    const composition = resource.configuration.composition;
    if (composition !== "rivet-control-plane" && composition !== "event-log") continue;
    const spec = record(resource.configuration.spec);
    const storage = record(spec?.storage);
    const namespace = typeof spec?.namespace === "string" ? spec.namespace : undefined;
    const statefulSetName = typeof spec?.service === "string"
      ? spec.service
      : typeof spec?.name === "string"
        ? spec.name
        : undefined;
    const storageSize = typeof storage?.size === "string" ? storage.size : undefined;
    const storageClass = typeof storage?.storageClass === "string" ? storage.storageClass : undefined;
    if (!namespace || !statefulSetName || !storageSize || !storageClass) continue;
    targets.push({
      resourceId: resource.id,
      namespace,
      statefulSetName,
      storageSize,
      storageClass,
    });
  }
  return targets;
}

/**
 * Safely reconciles StatefulSet `volumeClaimTemplates` storage increases before
 * TypeKro/Alchemy applies the updated StatefulSet manifest:
 *
 * 1. Verifies the target StorageClass enables `allowVolumeExpansion: true`.
 * 2. Refuses any shrink request fail-closed before mutating anything.
 * 3. Expands every existing bound PVC in place via `PATCH` (`spec.resources.requests.storage`)
 *    — **never** deleting any PVC or dropping data.
 * 4. Waits for the CSI provisioner to accept the expanded capacity (either
 *    `status.capacity.storage >= desired` or `FileSystemResizePending=True`).
 * 5. Orphan-deletes ONLY the StatefulSet object (`propagationPolicy: "Orphan"`),
 *    leaving all pods and PVCs untouched so the subsequent convergent
 *    `KroResource` apply recreates the StatefulSet with the expanded
 *    `volumeClaimTemplates` and rolls pods cleanly onto the enlarged volume.
 */
export async function reconcileApplicationStatefulSetVolumeExpansions(
  request: ReconcileApplicationStatefulSetVolumeExpansionsRequest,
): Promise<ReconcileApplicationStatefulSetVolumeExpansionsResult> {
  const sleep = request.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = request.now ?? Date.now;
  const pollIntervalMs = request.pollIntervalMs ?? 3_000;
  const resizeTimeoutMs = request.resizeTimeoutMs ?? 120_000;
  const orphanTimeoutMs = request.orphanTimeoutMs ?? 30_000;
  const expanded: {
    readonly namespace: string;
    readonly statefulSetName: string;
    readonly previousSize: string;
    readonly targetSize: string;
    readonly expandedPvcs: readonly string[];
  }[] = [];

  for (const target of applicationPlanStatefulSetVolumeTargets(request.plan)) {
    const stsPath = `/apis/apps/v1/namespaces/${encodeURIComponent(target.namespace)}/statefulsets/${encodeURIComponent(target.statefulSetName)}`;
    const liveSts = await request.transport({ method: "GET", path: stsPath });
    if (liveSts.status === 404) continue;
    if (liveSts.status !== 200) {
      throw new Error(
        `STATEFULSET_VOLUME_EXPANSION_CHECK_FAILED: reading StatefulSet ${target.namespace}/${target.statefulSetName} returned HTTP ${liveSts.status}: ${describe(liveSts.body)}.`,
      );
    }
    const templates = record(record(liveSts.body)?.spec)?.volumeClaimTemplates;
    if (!Array.isArray(templates) || templates.length === 0) continue;
    const claimTemplate = templates.find((entry) => record(record(entry)?.metadata)?.name === "data") ?? templates[0];
    const claimTemplateName = typeof record(record(claimTemplate)?.metadata)?.name === "string"
      ? String(record(record(claimTemplate)?.metadata)?.name)
      : "data";
    const liveSize = readStorageQuantity(record(record(record(record(claimTemplate)?.spec)?.resources)?.requests));
    if (!liveSize) continue;

    const liveBytes = parseKubernetesStorageQuantityBytes(liveSize);
    const desiredBytes = parseKubernetesStorageQuantityBytes(target.storageSize);
    if (desiredBytes === liveBytes) continue;
    if (desiredBytes < liveBytes) {
      throw new Error(
        `STATEFULSET_VOLUME_SHRINK_FORBIDDEN: cannot shrink StatefulSet ${target.namespace}/${target.statefulSetName} PVC template ${claimTemplateName} from ${liveSize} to ${target.storageSize}. Nothing was modified.`,
      );
    }

    const scPath = `/apis/storage.k8s.io/v1/storageclasses/${encodeURIComponent(target.storageClass)}`;
    const sc = await request.transport({ method: "GET", path: scPath });
    if (sc.status !== 200 || record(sc.body)?.allowVolumeExpansion !== true) {
      throw new Error(
        `STORAGE_CLASS_EXPANSION_UNSUPPORTED: StorageClass ${target.storageClass} does not report allowVolumeExpansion=true (HTTP ${sc.status}). Cannot expand ${target.namespace}/${target.statefulSetName} in place.`,
      );
    }

    const pvcCollection = `/api/v1/namespaces/${encodeURIComponent(target.namespace)}/persistentvolumeclaims`;
    const pvcList = await request.transport({ method: "GET", path: pvcCollection });
    if (pvcList.status !== 200) {
      throw new Error(
        `STATEFULSET_PVC_LIST_FAILED: listing PVCs in ${target.namespace} returned HTTP ${pvcList.status}: ${describe(pvcList.body)}.`,
      );
    }
    const pvcPrefix = `${claimTemplateName}-${target.statefulSetName}-`;
    const matchingPvcs = listItems(pvcList.body).filter((item) => {
      const name = record(item.metadata)?.name;
      if (typeof name !== "string" || !name.startsWith(pvcPrefix)) return false;
      return /^\d+$/u.test(name.slice(pvcPrefix.length));
    });

    const expandedPvcs: string[] = [];
    for (const pvc of matchingPvcs) {
      const pvcName = String(record(pvc.metadata)?.name ?? "");
      const pvcRequest = readStorageQuantity(record(record(record(pvc.spec)?.resources)?.requests));
      const pvcBytes = pvcRequest ? parseKubernetesStorageQuantityBytes(pvcRequest) : 0;
      if (pvcBytes >= desiredBytes) {
        expandedPvcs.push(pvcName);
        continue;
      }
      const pvcPath = `${pvcCollection}/${encodeURIComponent(pvcName)}`;
      const patched = await request.transport({
        method: "PATCH",
        path: pvcPath,
        contentType: "application/merge-patch+json",
        body: { spec: { resources: { requests: { storage: target.storageSize } } } },
      });
      if (patched.status !== 200) {
        throw new Error(
          `STATEFULSET_PVC_EXPAND_FAILED: patching PVC ${target.namespace}/${pvcName} to ${target.storageSize} returned HTTP ${patched.status}: ${describe(patched.body)}.`,
        );
      }
      expandedPvcs.push(pvcName);
      request.report?.(
        `Expanded PVC ${target.namespace}/${pvcName} storage request ${pvcRequest ?? liveSize} -> ${target.storageSize} in place (PVC preserved).`,
      );
    }

    // Wait for CSI controller volume expansion (capacity updated or FileSystemResizePending).
    const resizeDeadline = now() + resizeTimeoutMs;
    for (const pvcName of expandedPvcs) {
      const pvcPath = `${pvcCollection}/${encodeURIComponent(pvcName)}`;
      let acknowledged = false;
      while (now() <= resizeDeadline) {
        const observed = await request.transport({ method: "GET", path: pvcPath });
        if (observed.status === 200) {
          const status = record(record(observed.body)?.status);
          const capacity = readStorageQuantity(record(status?.capacity));
          const conditions = Array.isArray(status?.conditions) ? status.conditions : [];
          const fsResizePending = conditions.some(
            (condition) => record(condition)?.type === "FileSystemResizePending" && record(condition)?.status === "True",
          );
          if ((capacity && parseKubernetesStorageQuantityBytes(capacity) >= desiredBytes) || fsResizePending) {
            acknowledged = true;
            break;
          }
        }
        if (now() >= resizeDeadline) break;
        await sleep(pollIntervalMs);
      }
      if (!acknowledged) {
        request.report?.(
          `PVC ${target.namespace}/${pvcName} resize request to ${target.storageSize} is still progressing in AWS EBS; proceeding with StatefulSet orphan reconcile so pod restart triggers online filesystem resize.`,
        );
      }
    }

    // Orphan-delete ONLY the StatefulSet metadata object so pods and PVCs stay untouched
    // while TypeKro's convergent KroResource recreates the StatefulSet with the new volumeClaimTemplates.
    const orphanDelete = await request.transport({
      method: "DELETE",
      path: `${stsPath}?propagationPolicy=Orphan`,
      body: { apiVersion: "v1", kind: "DeleteOptions", propagationPolicy: "Orphan" },
    });
    if (orphanDelete.status !== 200 && orphanDelete.status !== 202 && orphanDelete.status !== 404) {
      throw new Error(
        `STATEFULSET_ORPHAN_DELETE_FAILED: orphan-deleting StatefulSet ${target.namespace}/${target.statefulSetName} returned HTTP ${orphanDelete.status}: ${describe(orphanDelete.body)}.`,
      );
    }
    const orphanDeadline = now() + orphanTimeoutMs;
    let gone = orphanDelete.status === 404;
    while (!gone && now() <= orphanDeadline) {
      const check = await request.transport({ method: "GET", path: stsPath });
      if (check.status === 404) {
        gone = true;
        break;
      }
      if (now() >= orphanDeadline) break;
      await sleep(Math.min(pollIntervalMs, 1_000));
    }
    if (!gone) {
      throw new Error(
        `STATEFULSET_ORPHAN_DELETE_TIMEOUT: StatefulSet ${target.namespace}/${target.statefulSetName} did not clear after propagationPolicy=Orphan deletion.`,
      );
    }
    request.report?.(
      `Orphan-deleted StatefulSet ${target.namespace}/${target.statefulSetName} (propagationPolicy=Orphan; pods and PVCs preserved) so volumeClaimTemplates can update ${liveSize} -> ${target.storageSize}.`,
    );
    expanded.push({
      namespace: target.namespace,
      statefulSetName: target.statefulSetName,
      previousSize: liveSize,
      targetSize: target.storageSize,
      expandedPvcs,
    });
  }

  return { expanded };
}

const MANAGED_RIVET_NODE_SELECTOR_KEYS = [
  "archimancy.com/capacity-class",
  "karpenter.sh/nodepool",
  "topology.kubernetes.io/zone",
] as const;

export interface ReconcileApplicationStatefulSetNodeSelectorsResult {
  readonly pruned: readonly {
    readonly namespace: string;
    readonly statefulSetName: string;
    readonly removedKeys: readonly string[];
  }[];
}

/**
 * Removes dropped (or corrupted empty-string) managed placement keys from
 * existing live `rivet-control-plane` StatefulSets using an explicit
 * `strategic-merge-patch+json` `PATCH` with `null` values.
 *
 * Skips absent (`404`) StatefulSets completely — including fresh installs and
 * StatefulSets just orphan-deleted for PVC expansion — so `null` is never sent
 * in a `CREATE` (`POST`) body where Kubernetes deserializes `null` inside
 * `map[string]string` `nodeSelector` as `""` and strands pods `Pending`.
 */
export async function reconcileApplicationStatefulSetNodeSelectors(request: {
  readonly transport: ApplicationKubernetesApiTransport;
  readonly plan: Pick<ApplicationAwsDeploymentPlan, "resources">;
  readonly report?: (line: string) => void;
}): Promise<ReconcileApplicationStatefulSetNodeSelectorsResult> {
  const pruned: {
    readonly namespace: string;
    readonly statefulSetName: string;
    readonly removedKeys: readonly string[];
  }[] = [];

  for (const resource of request.plan.resources) {
    if (resource.service !== "typekro" || resource.configuration.composition !== "rivet-control-plane") continue;
    const spec = record(resource.configuration.spec);
    const namespace = typeof spec?.namespace === "string" ? spec.namespace : undefined;
    const statefulSetName = typeof spec?.service === "string"
      ? spec.service
      : typeof spec?.name === "string"
        ? spec.name
        : undefined;
    if (!namespace || !statefulSetName) continue;
    const desiredSelector = record(spec?.nodeSelector) ?? {};
    const stsPath = `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/statefulsets/${encodeURIComponent(statefulSetName)}`;
    const liveSts = await request.transport({ method: "GET", path: stsPath });
    if (liveSts.status === 404) continue;
    if (liveSts.status !== 200) {
      throw new Error(
        `STATEFULSET_NODE_SELECTOR_CHECK_FAILED: reading StatefulSet ${namespace}/${statefulSetName} returned HTTP ${liveSts.status}: ${describe(liveSts.body)}.`,
      );
    }
    const liveMap = record(record(record(record(liveSts.body)?.spec)?.template)?.spec)?.nodeSelector;
    const selectorRecord = record(liveMap);
    if (!selectorRecord) continue;
    const patchSelector: Record<string, null> = {};
    const removedKeys: string[] = [];
    for (const key of MANAGED_RIVET_NODE_SELECTOR_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(selectorRecord, key)) continue;
      const desired = desiredSelector[key];
      // Keep the key when desired explicitly specifies a non-empty value (the subsequent apply sets it).
      if (typeof desired === "string" && desired.length > 0) continue;
      patchSelector[key] = null;
      removedKeys.push(key);
    }
    if (removedKeys.length === 0) continue;
    const patched = await request.transport({
      method: "PATCH",
      path: stsPath,
      contentType: "application/strategic-merge-patch+json",
      body: { spec: { template: { spec: { nodeSelector: patchSelector } } } },
    });
    if (patched.status !== 200) {
      throw new Error(
        `STATEFULSET_NODE_SELECTOR_PRUNE_FAILED: pruning nodeSelector keys (${removedKeys.join(", ")}) on StatefulSet ${namespace}/${statefulSetName} returned HTTP ${patched.status}: ${describe(patched.body)}.`,
      );
    }
    pruned.push({ namespace, statefulSetName, removedKeys });
    request.report?.(
      `Pruned dropped managed nodeSelector key(s) (${removedKeys.join(", ")}) from live StatefulSet ${namespace}/${statefulSetName}.`,
    );
  }
  return { pruned };
}

function readStorageQuantity(resources: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const storage = resources?.storage;
  return typeof storage === "string" && storage.trim().length > 0 ? storage.trim() : undefined;
}

function listItems(body: unknown): readonly Readonly<Record<string, unknown>>[] {
  const items = record(body)?.items;
  return Array.isArray(items) ? items.flatMap((item) => { const value = record(item); return value ? [value] : []; }) : [];
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  // typecast: a non-array JSON object read field by field with runtime checks.
  return value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

function describe(body: unknown): string {
  const message = record(body)?.message;
  return typeof message === "string" ? message : typeof body === "string" ? body.slice(0, 200) : "no message";
}
