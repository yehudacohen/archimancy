import { describe, expect, it } from "vitest";
import type { ApplicationAwsDeploymentPlan } from "@archimancy/deployment-contract";
import type { ApplicationKubernetesApiTransport } from "../src/aws-platform-final-backup.js";
import {
  parseKubernetesStorageQuantityBytes,
  reconcileApplicationStatefulSetVolumeExpansions,
} from "../src/aws-platform-statefulset-expansion.js";

function planWithRivetStorage(size: string, storageClass = "gp3"): Pick<ApplicationAwsDeploymentPlan, "resources"> {
  return {
    resources: [
      {
        id: "incluster.rivet",
        service: "typekro",
        resourceType: "composition",
        physicalName: "rivet",
        lifecycle: { ownership: "application", deletion: "delete", adoption: "createOnly", tier: "disposable" },
        network: "none",
        outputs: [{ name: "ready", sensitivity: "public", persistence: "state" }],
        configuration: {
          composition: "rivet-control-plane",
          spec: {
            namespace: "platform-rivet",
            service: "rivet",
            replicas: 1,
            storage: { size, storageClass },
          },
        },
        provenance: {},
      },
    ],
  };
}

describe("reconcileApplicationStatefulSetVolumeExpansions", () => {
  it("expands existing PVCs in place without deleting any PVC and orphan-deletes only the StatefulSet", async () => {
    const calls: { method: string; path: string; contentType?: string; body?: unknown }[] = [];
    let pvcSize = "10Gi";
    let stsExists = true;
    const reports: string[] = [];

    const transport: ApplicationKubernetesApiTransport = async (req) => {
      calls.push({ method: req.method, path: req.path, ...(req.contentType ? { contentType: req.contentType } : {}), ...(req.body !== undefined ? { body: req.body } : {}) });
      if (req.method === "GET" && req.path === "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet") {
        if (!stsExists) return { status: 404, body: { reason: "NotFound" } };
        return {
          status: 200,
          body: {
            metadata: { name: "rivet", namespace: "platform-rivet" },
            spec: {
              volumeClaimTemplates: [
                { metadata: { name: "data" }, spec: { resources: { requests: { storage: "10Gi" } } } },
              ],
            },
          },
        };
      }
      if (req.method === "GET" && req.path === "/apis/storage.k8s.io/v1/storageclasses/gp3") {
        return { status: 200, body: { metadata: { name: "gp3" }, allowVolumeExpansion: true } };
      }
      if (req.method === "GET" && req.path === "/api/v1/namespaces/platform-rivet/persistentvolumeclaims") {
        return {
          status: 200,
          body: {
            items: [
              { metadata: { name: "data-rivet-0" }, spec: { resources: { requests: { storage: pvcSize } } } },
              { metadata: { name: "unrelated-pvc" }, spec: { resources: { requests: { storage: "5Gi" } } } },
            ],
          },
        };
      }
      if (req.method === "PATCH" && req.path === "/api/v1/namespaces/platform-rivet/persistentvolumeclaims/data-rivet-0") {
        pvcSize = "50Gi";
        return { status: 200, body: { metadata: { name: "data-rivet-0" }, spec: { resources: { requests: { storage: pvcSize } } } } };
      }
      if (req.method === "GET" && req.path === "/api/v1/namespaces/platform-rivet/persistentvolumeclaims/data-rivet-0") {
        return {
          status: 200,
          body: {
            metadata: { name: "data-rivet-0" },
            status: {
              capacity: { storage: "10Gi" },
              conditions: [{ type: "FileSystemResizePending", status: "True" }],
            },
          },
        };
      }
      if (req.method === "DELETE" && req.path === "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet?propagationPolicy=Orphan") {
        stsExists = false;
        return { status: 200, body: { status: "Success" } };
      }
      throw new Error(`Unexpected API call: ${req.method} ${req.path}`);
    };

    const result = await reconcileApplicationStatefulSetVolumeExpansions({
      transport,
      plan: planWithRivetStorage("50Gi"),
      report: (line) => reports.push(line),
      sleep: async () => {},
    });

    expect(result.expanded).toEqual([
      {
        namespace: "platform-rivet",
        statefulSetName: "rivet",
        previousSize: "10Gi",
        targetSize: "50Gi",
        expandedPvcs: ["data-rivet-0"],
      },
    ]);
    // Never delete any PVC; only PATCH data-rivet-0 and orphan-delete the StatefulSet.
    expect(calls.some((call) => call.method === "DELETE" && call.path.includes("persistentvolumeclaims"))).toBe(false);
    expect(calls.find((call) => call.method === "PATCH")).toEqual({
      method: "PATCH",
      path: "/api/v1/namespaces/platform-rivet/persistentvolumeclaims/data-rivet-0",
      contentType: "application/merge-patch+json",
      body: { spec: { resources: { requests: { storage: "50Gi" } } } },
    });
    expect(calls.find((call) => call.method === "DELETE")).toEqual({
      method: "DELETE",
      path: "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet?propagationPolicy=Orphan",
      body: { apiVersion: "v1", kind: "DeleteOptions", propagationPolicy: "Orphan" },
    });
    expect(reports.some((line) => line.includes("data-rivet-0") && line.includes("50Gi"))).toBe(true);
  });

  it("is a no-op when live volumeClaimTemplates already match the desired storage size", async () => {
    const calls: string[] = [];
    const transport: ApplicationKubernetesApiTransport = async (req) => {
      calls.push(`${req.method} ${req.path}`);
      return {
        status: 200,
        body: {
          spec: { volumeClaimTemplates: [{ metadata: { name: "data" }, spec: { resources: { requests: { storage: "50Gi" } } } }] },
        },
      };
    };
    const result = await reconcileApplicationStatefulSetVolumeExpansions({
      transport,
      plan: planWithRivetStorage("50Gi"),
    });
    expect(result.expanded).toEqual([]);
    expect(calls).toEqual(["GET /apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet"]);
  });

  it("refuses shrinking a StatefulSet volume and refuses StorageClasses without allowVolumeExpansion", async () => {
    const shrinkTransport: ApplicationKubernetesApiTransport = async () => ({
      status: 200,
      body: {
        spec: { volumeClaimTemplates: [{ metadata: { name: "data" }, spec: { resources: { requests: { storage: "50Gi" } } } }] },
      },
    });
    await expect(
      reconcileApplicationStatefulSetVolumeExpansions({ transport: shrinkTransport, plan: planWithRivetStorage("10Gi") }),
    ).rejects.toThrow(/STATEFULSET_VOLUME_SHRINK_FORBIDDEN/u);

    const noExpandTransport: ApplicationKubernetesApiTransport = async (req) => {
      if (req.path.includes("statefulsets")) {
        return {
          status: 200,
          body: {
            spec: { volumeClaimTemplates: [{ metadata: { name: "data" }, spec: { resources: { requests: { storage: "10Gi" } } } }] },
          },
        };
      }
      return { status: 200, body: { metadata: { name: "gp3" }, allowVolumeExpansion: false } };
    };
    await expect(
      reconcileApplicationStatefulSetVolumeExpansions({ transport: noExpandTransport, plan: planWithRivetStorage("50Gi") }),
    ).rejects.toThrow(/STORAGE_CLASS_EXPANSION_UNSUPPORTED/u);

    expect(parseKubernetesStorageQuantityBytes("50Gi")).toBe(50 * 1024 ** 3);
  });
});
