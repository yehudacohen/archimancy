import { describe, expect, it } from "vitest";
import type { ApplicationAwsDeploymentPlan } from "@archimancy/deployment-contract";
import type { ApplicationKubernetesApiTransport } from "../src/aws-platform-final-backup.js";
import {
  parseKubernetesStorageQuantityBytes,
  reconcileApplicationStatefulSetNodeSelectors,
  reconcileApplicationStatefulSetVolumeExpansions,
} from "../src/aws-platform-statefulset-expansion.js";
import { rivetControlPlaneComposition } from "../../deployment-typekro/src/aws-platform-rivet.js";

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

describe("reconcileApplicationStatefulSetNodeSelectors", () => {
  const planWithSelector = (nodeSelector: Readonly<Record<string, string>>): Pick<ApplicationAwsDeploymentPlan, "resources"> => ({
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
            storage: { size: "50Gi", storageClass: "gp3" },
            nodeSelector,
          },
        },
        provenance: {},
      },
    ],
  });

  it("prunes dropped and empty-string managed placement keys on existing StatefulSets via strategic-merge-patch", async () => {
    const calls: { method: string; path: string; contentType?: string; body?: unknown }[] = [];
    const reports: string[] = [];
    const transport: ApplicationKubernetesApiTransport = async (req) => {
      calls.push({
        method: req.method,
        path: req.path,
        ...(req.contentType ? { contentType: req.contentType } : {}),
        ...(req.body !== undefined ? { body: req.body } : {}),
      });
      if (req.method === "GET") {
        return {
          status: 200,
          body: {
            spec: {
              template: {
                spec: {
                  nodeSelector: {
                    "kubernetes.io/os": "linux",
                    "archimancy.com/capacity-class": "stable",
                    "karpenter.sh/nodepool": "",
                    "topology.kubernetes.io/zone": "us-east-1a",
                  },
                },
              },
            },
          },
        };
      }
      if (req.method === "PATCH") return { status: 200, body: {} };
      throw new Error(`Unexpected API call: ${req.method} ${req.path}`);
    };

    const result = await reconcileApplicationStatefulSetNodeSelectors({
      transport,
      plan: planWithSelector({ "kubernetes.io/os": "linux", "archimancy.com/capacity-class": "stable" }),
      report: (line) => reports.push(line),
    });

    expect(result.pruned).toEqual([
      {
        namespace: "platform-rivet",
        statefulSetName: "rivet",
        removedKeys: ["karpenter.sh/nodepool", "topology.kubernetes.io/zone"],
      },
    ]);
    expect(calls).toContainEqual({
      method: "PATCH",
      path: "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet",
      contentType: "application/strategic-merge-patch+json",
      body: {
        spec: {
          template: {
            spec: {
              nodeSelector: {
                "karpenter.sh/nodepool": null,
                "topology.kubernetes.io/zone": null,
              },
            },
          },
        },
      },
    });
    expect(reports).toHaveLength(1);
  });

  it("skips absent StatefulSets after orphan-delete expansion and renders zero null or empty nodeSelector entries on recreate", async () => {
    const calls: string[] = [];
    let stsExists = true;
    const transport: ApplicationKubernetesApiTransport = async (req) => {
      calls.push(`${req.method} ${req.path}`);
      if (req.method === "GET" && req.path === "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet") {
        if (!stsExists) return { status: 404, body: { reason: "NotFound" } };
        return {
          status: 200,
          body: {
            spec: {
              volumeClaimTemplates: [{ metadata: { name: "data" }, spec: { resources: { requests: { storage: "10Gi" } } } }],
              template: { spec: { nodeSelector: { "kubernetes.io/os": "linux", "archimancy.com/capacity-class": "stable" } } },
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
          body: { items: [{ metadata: { name: "data-rivet-0" }, spec: { resources: { requests: { storage: "50Gi" } } } }] },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/namespaces/platform-rivet/persistentvolumeclaims/data-rivet-0") {
        return {
          status: 200,
          body: { status: { capacity: { storage: "50Gi" } } },
        };
      }
      if (req.method === "DELETE" && req.path === "/apis/apps/v1/namespaces/platform-rivet/statefulsets/rivet?propagationPolicy=Orphan") {
        stsExists = false;
        return { status: 200, body: { status: "Success" } };
      }
      throw new Error(`Unexpected API call: ${req.method} ${req.path}`);
    };

    const plan = planWithSelector({ "kubernetes.io/os": "linux" });
    await reconcileApplicationStatefulSetVolumeExpansions({ transport, plan, sleep: async () => {} });
    const nodeSelectorResult = await reconcileApplicationStatefulSetNodeSelectors({ transport, plan });
    expect(nodeSelectorResult.pruned).toEqual([]);
    expect(calls.some((entry) => entry.startsWith("PATCH /apis/apps/v1/namespaces/platform-rivet/statefulsets/"))).toBe(false);

    // Recreating the StatefulSet manifest after orphan deletion must never emit null or "" nodeSelector values.
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: "incluster.rivet",
      spec: {
        namespace: "platform-rivet",
        service: "rivet",
        image: "rivetdev/engine:2.1.3",
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: "50Gi", storageClass: "gp3" },
        storeName: "retained",
        tokenSecretName: "rivet-token",
        credentialsPath: "/example-platform/retained/rivet/admin",
        namespacePools: [{ namespace: "default", pools: ["actors"] }],
        tolerations: [],
        nodeSelector: { "kubernetes.io/os": "linux" },
        resources: { requests: { cpu: "250m", memory: "512Mi" } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const stsDeclaration = rendered.find((entry) => {
      const resource = entry.props && typeof entry.props === "object" ? Reflect.get(entry.props, "resource") : undefined;
      return resource && typeof resource === "object" && Reflect.get(resource, "kind") === "StatefulSet";
    });
    const sts = stsDeclaration?.props && typeof stsDeclaration.props === "object"
      ? Reflect.get(stsDeclaration.props, "resource")
      : undefined;
    const stsSpec = sts && typeof sts === "object" ? Reflect.get(sts, "spec") : undefined;
    const template = stsSpec && typeof stsSpec === "object" ? Reflect.get(stsSpec, "template") : undefined;
    const podSpec = template && typeof template === "object" ? Reflect.get(template, "spec") : undefined;
    const selector = podSpec && typeof podSpec === "object" ? Reflect.get(podSpec, "nodeSelector") : undefined;
    expect(selector).toEqual({ "kubernetes.io/os": "linux" });
    if (selector && typeof selector === "object") {
      for (const [key, value] of Object.entries(selector)) {
        expect(value, `nodeSelector[${key}] must be a non-empty string`).not.toBeNull();
        expect(value, `nodeSelector[${key}] must not be empty`).not.toBe("");
      }
    }
  });
});
