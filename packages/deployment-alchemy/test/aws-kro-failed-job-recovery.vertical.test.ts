// typecast-file-boundary: unit test mocks Effect Provider Layer and KroResource request payloads directly.
import { Provider } from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { KroResource, type KroResourceR } from "typekro/alchemy";
import { describe, expect, it } from "vitest";
import {
  applicationAwsKroProvider,
  extractEksConnectionFromKubeConfigOptions,
  extractKubernetesJobIdentity,
  isFailedKubernetesJob,
  recoverFailedKubernetesJob,
} from "../src/aws-kro-provider.js";
import type { ApplicationKubernetesApiTransport } from "../src/aws-platform-final-backup.js";

describe("AWS KroResource failed batch/v1 Job recovery", () => {
  it("distinguishes terminal Failed Jobs from Complete, active, or statusless Jobs", () => {
    expect(isFailedKubernetesJob({
      apiVersion: "batch/v1",
      kind: "Job",
      status: {
        failed: 5,
        conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded" }],
      },
    })).toBe(true);
    expect(isFailedKubernetesJob({
      apiVersion: "batch/v1",
      kind: "Job",
      spec: { backoffLimit: 4 },
      status: { failed: 5 },
    })).toBe(true);
    expect(isFailedKubernetesJob({
      apiVersion: "batch/v1",
      kind: "Job",
      status: {
        succeeded: 1,
        conditions: [{ type: "Complete", status: "True" }],
      },
    })).toBe(false);
    expect(isFailedKubernetesJob({
      apiVersion: "batch/v1",
      kind: "Job",
      spec: { backoffLimit: 4 },
      status: { active: 1, failed: 1 },
    })).toBe(false);
    expect(isFailedKubernetesJob({ apiVersion: "batch/v1", kind: "Job" })).toBe(false);
    expect(isFailedKubernetesJob(undefined)).toBe(false);
  });

  it("extracts Job identity and EKS connection details from KroResource props", () => {
    expect(extractKubernetesJobIdentity({
      namespace: "platform-postgres",
      resource: { apiVersion: "batch/v1", kind: "Job", metadata: { name: "tenant-setup-example" } },
    })).toEqual({ name: "tenant-setup-example", namespace: "platform-postgres" });
    expect(extractKubernetesJobIdentity({
      namespace: "platform-postgres",
      resource: { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "cfg" } },
    })).toBeUndefined();

    expect(extractEksConnectionFromKubeConfigOptions({
      cluster: {
        name: "example-cluster",
        server: "https://example.eks.amazonaws.com",
        caData: "LS0tLS1DRVJULTI=",
      },
      user: {
        exec: {
          args: ["eks", "get-token", "--cluster-name", "example-cluster", "--region", "us-east-1", "--profile", "ops"],
        },
      },
    }, "us-west-2")).toEqual({
      clusterName: "example-cluster",
      endpoint: "https://example.eks.amazonaws.com",
      certificateAuthorityData: "LS0tLS1DRVJULTI=",
      region: "us-east-1",
      awsProfile: "ops",
    });
    expect(extractEksConnectionFromKubeConfigOptions("unresolved", "us-east-1")).toBeUndefined();
  });

  it("deletes a BackoffLimitExceeded Job with Background propagation and leaves Complete/absent Jobs untouched", async () => {
    const calls: string[] = [];
    let getCount = 0;
    const failedTransport: ApplicationKubernetesApiTransport = async ({ method, path }) => {
      calls.push(`${method} ${path}`);
      if (method === "GET") {
        getCount += 1;
        if (getCount === 1) {
          return {
            status: 200,
            body: {
              apiVersion: "batch/v1",
              kind: "Job",
              status: { failed: 5, conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded" }] },
            },
          };
        }
        return { status: 404, body: undefined };
      }
      return { status: 200, body: { status: "Success" } };
    };
    const result = await recoverFailedKubernetesJob(
      failedTransport,
      { name: "setup-example", namespace: "platform-postgres" },
      { maxWaitAttempts: 3, pollIntervalMs: 0 },
    );
    expect(result).toBe("deleted-failed");
    expect(calls).toEqual([
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
      "DELETE /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example?propagationPolicy=Background",
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
    ]);

    const completeCalls: string[] = [];
    const completeTransport: ApplicationKubernetesApiTransport = async ({ method, path }) => {
      completeCalls.push(`${method} ${path}`);
      return {
        status: 200,
        body: {
          apiVersion: "batch/v1",
          kind: "Job",
          status: { succeeded: 1, conditions: [{ type: "Complete", status: "True" }] },
        },
      };
    };
    expect(await recoverFailedKubernetesJob(completeTransport, { name: "setup-example", namespace: "platform-postgres" }))
      .toBe("unchanged");
    expect(completeCalls).toEqual(["GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example"]);

    const absentTransport: ApplicationKubernetesApiTransport = async () => ({ status: 404, body: undefined });
    expect(await recoverFailedKubernetesJob(absentTransport, { name: "setup-example", namespace: "platform-postgres" }))
      .toBe("unchanged");

    const errorTransport: ApplicationKubernetesApiTransport = async () => ({ status: 500, body: { message: "boom" } });
    await expect(recoverFailedKubernetesJob(errorTransport, { name: "setup-example", namespace: "platform-postgres" }))
      .rejects.toThrow(/KUBERNETES_JOB_READ_FAILED/u);
  });

  it("wraps KroResource diff and reconcile so BackoffLimitExceeded Jobs are replaced even when inner diff is noop/update", async () => {
    const events: string[] = [];
    let jobState: "failed" | "absent" | "complete" = "failed";
    const mockTransport: ApplicationKubernetesApiTransport = async ({ method, path }) => {
      events.push(`${method} ${path}`);
      if (method === "GET") {
        if (jobState === "absent") return { status: 404, body: undefined };
        return {
          status: 200,
          body: jobState === "failed"
            ? { apiVersion: "batch/v1", kind: "Job", status: { failed: 5, conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded" }] } }
            : { apiVersion: "batch/v1", kind: "Job", status: { succeeded: 1, conditions: [{ type: "Complete", status: "True" }] } },
        };
      }
      jobState = "absent";
      return { status: 200, body: { status: "Success" } };
    };
    const tag = Provider<KroResourceR>(KroResource.Type);
    const mockBase = Layer.succeed(tag as never, {
      diff: () => Effect.succeed({ action: "update" as const }),
      reconcile: () => Effect.sync(() => {
        events.push("inner.reconcile");
        jobState = "complete";
        return { ready: true };
      }),
    } as never);
    const layer = applicationAwsKroProvider({
      region: "us-east-1",
      transportForProps: () => mockTransport,
      baseProviderLayer: mockBase as never,
    });
    const news = {
      namespace: "platform-postgres",
      resource: { apiVersion: "batch/v1", kind: "Job", metadata: { name: "setup-example" } },
      kubeConfigOptions: {
        cluster: { name: "example-cluster", server: "https://example.eks.amazonaws.com", caData: "LS0tLS1DRVJULTI=" },
        user: { exec: { args: ["eks", "get-token", "--cluster-name", "example-cluster", "--region", "us-east-1"] } },
      },
    };

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const provider = yield* tag;
        const planDiff = yield* provider.diff!({ id: "job", fqn: "job", news, olds: news } as never);
        yield* provider.reconcile({ id: "job", fqn: "job", news, olds: news } as never);
        const afterDiff = yield* provider.diff!({ id: "job", fqn: "job", news, olds: news } as never);
        return { planDiff, afterDiff };
      }).pipe(Effect.provide(layer)),
    );

    expect(outcome.planDiff).toEqual({ action: "replace", deleteFirst: true });
    expect(outcome.afterDiff).toEqual({ action: "update" });
    expect(events).toEqual([
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
      "DELETE /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example?propagationPolicy=Background",
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
      "inner.reconcile",
      "GET /apis/batch/v1/namespaces/platform-postgres/jobs/setup-example",
    ]);
  });
});
