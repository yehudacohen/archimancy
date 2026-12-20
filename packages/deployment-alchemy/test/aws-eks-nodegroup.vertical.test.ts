// typecast-file-boundary: the plan test declares a neutral Alchemy upstream and seeds raw state rows.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as AWS from "alchemy/AWS";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import {
  type ApplicationAwsEksNodegroupApi,
  type ApplicationAwsEksNodegroupObserved,
  type ApplicationAwsEksNodegroupPropsLike,
  type ApplicationAwsEksNodegroupScalingConfig,
  ApplicationAwsEksNodegroupImmutableChangeError,
  applicationAwsEksNodegroupReplacementName,
  diffApplicationAwsEksNodegroup,
  placeApplicationAwsEksNodegroup,
  reconcileApplicationAwsEksNodegroup,
  reconcileApplicationAwsEksNodegroupScaling,
} from "../src/aws-eks-nodegroup.js";
import { applicationAwsNativeProviders } from "../src/aws-native-resources.js";
import { runApplicationAlchemyEffect } from "../src/runtime.js";
import { applicationAlchemyState, applicationAlchemyStateService } from "../src/state.js";

vi.mock("alchemy/AlchemyContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("alchemy/AlchemyContext")>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load these here to avoid uninitialized namespaces.
  const [layer, os, path] = await Promise.all([import("effect/Layer"), import("node:os"), import("node:path")]);
  const dotAlchemy = path.join(os.tmpdir(), `archimancy-inert-nodegroup-plan-${process.pid}`);
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy, dev: false, adopt: false }) };
});
afterAll(async () => { await rm(join(tmpdir(), `archimancy-inert-nodegroup-plan-${process.pid}`), { recursive: true, force: true }); });
vi.mock("alchemy/Util/ConfigProvider", async () => {
  // static-import-exception: Vitest hoists this factory before ordinary imports.
  const [effect, config] = await Promise.all([import("effect/Effect"), import("effect/ConfigProvider")]);
  return { loadConfigProvider: () => effect.succeed(config.fromUnknown({})) };
});

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

// An upstream that publishes the cluster name only as an ordinary (unstable) attribute,
// as an EKS add-on does: a forced apply cannot resolve it while planning.
type ClusterAnchor = AlchemyResource<"Test.ClusterAnchor", { readonly clusterName: string }, { readonly anchorArn: string; readonly clusterName: string }>;
const ClusterAnchor = Resource<ClusterAnchor>("Test.ClusterAnchor");

const shape = {
  nodegroupName: "neutral-stable",
  nodeRole: "arn:aws:iam::000000000000:role/neutral-node",
  subnets: ["subnet-a", "subnet-b", "subnet-c"],
  amiType: "AL2023_ARM_64_STANDARD",
  capacityType: "ON_DEMAND",
  diskSize: 20,
  scalingConfig: { minSize: 3, maxSize: 4, desiredSize: 3 },
} as const;

async function planNodegroupChange(input: { readonly applied: readonly string[]; readonly declared: readonly string[]; readonly force: boolean }) {
  const root = await mkdtemp(join(tmpdir(), "archimancy-nodegroup-plan-"));
  roots.push(root);
  const stackName = "neutral-nodegroup";
  const stage = "test";
  const state = applicationAlchemyState({ root });
  const service = applicationAlchemyStateService({ root });
  const row = (fqn: string, resourceType: string, props: Record<string, unknown>, attr: Record<string, unknown>) => ({
    resourceType, namespace: undefined, fqn, logicalId: fqn, instanceId: `0000${fqn.length}`.padEnd(32, "0"), providerVersion: 0,
    status: "created", downstream: [], bindings: [], props, attr, removalPolicy: "destroy",
  });
  await Effect.runPromise(service.set({ stack: stackName, stage, fqn: "anchor", value: row("anchor", "Test.ClusterAnchor",
    { clusterName: "neutral-cluster" }, { anchorArn: "arn:neutral-anchor", clusterName: "neutral-cluster" }) as never }));
  const appliedProps = { ...shape, clusterName: "neutral-cluster", instanceTypes: [...input.applied] };
  await Effect.runPromise(service.set({ stack: stackName, stage, fqn: "nodegroup", value: row("nodegroup", "AWS.EKS.Nodegroup", appliedProps, {
    ...appliedProps, nodegroupArn: "arn:neutral-nodegroup", status: "ACTIVE", labels: {}, taints: [], tags: {},
  }) as never }));
  const providers = Layer.mergeAll(
    applicationAwsNativeProviders({
      accountId: "000000000000",
      region: "us-east-1",
      // Offline: nothing listens here, so an accidental AWS call fails locally.
      endpoint: "http://127.0.0.1:9",
      environment: { AWS_ACCESS_KEY_ID: "offline", AWS_SECRET_ACCESS_KEY: "offline" },
    }),
    Provider.succeed(ClusterAnchor, {
      version: 0,
      stables: ["anchorArn"],
      list: () => Effect.succeed([]),
      reconcile: ({ news }) => Effect.succeed({ anchorArn: "arn:neutral-anchor", clusterName: news.clusterName }),
      delete: () => Effect.void,
    }),
  );
  return runApplicationAlchemyEffect<{ readonly resources: Readonly<Record<string, { readonly action: string; readonly deleteFirst?: boolean }>> }>(Effect.gen(function* () {
    const compiled = yield* Stack(stackName, { providers, state } as never, Effect.gen(function* () {
      const anchor = yield* ClusterAnchor("anchor", { clusterName: "neutral-cluster" });
      yield* AWS.EKS.Nodegroup("nodegroup", { ...shape, subnets: [...shape.subnets], clusterName: anchor.clusterName, instanceTypes: [...input.declared] } as never);
    }) as never);
    return yield* (Plan.make(compiled as never, { force: input.force }) as Effect.Effect<never>).pipe(
      Effect.provide(Layer.succeedContext((compiled as unknown as { services: never }).services)),
    );
  }).pipe(Effect.provideService(Stage, stage)) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
}

describe("EKS managed node group immutable fields", () => {
  test("a changed instance type plans a replacement even when an upstream input is unresolved, as on every forced apply", async () => {
    for (const force of [false, true]) {
      const planned = await planNodegroupChange({ applied: ["m7g.medium"], declared: ["m7g.large"], force });
      // Create-first: the replacement comes up before the old group is deleted.
      expect({ force, action: planned.resources.nodegroup?.action, deleteFirst: planned.resources.nodegroup?.deleteFirst })
        .toEqual({ force, action: "replace", deleteFirst: false });
    }
  });

  test("an unchanged node group is not replaced by a forced apply", async () => {
    const planned = await planNodegroupChange({ applied: ["m7g.large"], declared: ["m7g.large"], force: true });
    expect(planned.resources.nodegroup?.action).toBe("update");
    expect((await planNodegroupChange({ applied: ["m7g.large"], declared: ["m7g.large"], force: false })).resources.nodegroup?.action).toBe("noop");
  });
});

describe("EKS nodegroup in-place scaling reconciliation", () => {
  test("updates scalingConfig in place via UpdateNodegroupConfig with distinct clientRequestTokens on repeated transitions", async () => {
    let liveScaling: ApplicationAwsEksNodegroupScalingConfig = { minSize: 3, maxSize: 4, desiredSize: 4 };
    let liveStatus = "ACTIVE";
    const updates: Array<{
      readonly clusterName: string;
      readonly nodegroupName: string;
      readonly scalingConfig: ApplicationAwsEksNodegroupScalingConfig;
      readonly clientRequestToken: string;
    }> = [];
    let pollCount = 0;

    const api: ApplicationAwsEksNodegroupApi = {
      describe: () => Effect.sync(() => ({ status: liveStatus, scalingConfig: { ...liveScaling } })),
      updateConfig: (input) => Effect.sync(() => {
        updates.push(input);
        liveScaling = { ...input.scalingConfig };
        liveStatus = "UPDATING";
        pollCount = 0;
        return `upd-${updates.length}`;
      }),
      describeUpdate: () => Effect.sync(() => {
        pollCount += 1;
        if (pollCount < 2) return "InProgress";
        liveStatus = "ACTIVE";
        return "Successful";
      }),
    };

    let tokenSeq = 0;
    const nextToken = () => `token-${++tokenSeq}`;

    // Scale 4 -> 2: invokes UpdateNodegroupConfig and waits until Successful + ACTIVE.
    const first = await Effect.runPromise(reconcileApplicationAwsEksNodegroupScaling(api, {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      desired: { minSize: 2, maxSize: 4, desiredSize: 2 },
    }, { token: nextToken, spacing: "1 millis", times: 10 }));
    expect(first).toEqual({
      action: "updated",
      scalingConfig: { minSize: 2, maxSize: 4, desiredSize: 2 },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual({
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      scalingConfig: { minSize: 2, maxSize: 4, desiredSize: 2 },
      clientRequestToken: "token-1",
    });

    // Re-running with matching desired scalingConfig is a no-op (0 extra AWS calls).
    const noop = await Effect.runPromise(reconcileApplicationAwsEksNodegroupScaling(api, {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      desired: { minSize: 2, maxSize: 4, desiredSize: 2 },
    }, { token: nextToken, spacing: "1 millis", times: 10 }));
    expect(noop.action).toBe("unchanged");
    expect(updates).toHaveLength(1);

    // Subsequent scaling transition 2 -> 3 uses a fresh clientRequestToken (never replays token-1).
    const second = await Effect.runPromise(reconcileApplicationAwsEksNodegroupScaling(api, {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      desired: { minSize: 2, maxSize: 4, desiredSize: 3 },
    }, { token: nextToken, spacing: "1 millis", times: 10 }));
    expect(second).toEqual({
      action: "updated",
      scalingConfig: { minSize: 2, maxSize: 4, desiredSize: 3 },
    });
    expect(updates).toHaveLength(2);
    expect(updates[1]?.clientRequestToken).toBe("token-2");
    expect(updates[1]?.clientRequestToken).not.toBe(updates[0]?.clientRequestToken);
  });

  test("fails when AWS EKS reports a Failed scaling update", async () => {
    const api: ApplicationAwsEksNodegroupApi = {
      describe: () => Effect.succeed({ status: "ACTIVE", scalingConfig: { minSize: 3, maxSize: 4, desiredSize: 4 } }),
      updateConfig: () => Effect.succeed("upd-failed"),
      describeUpdate: () => Effect.succeed("Failed"),
    };
    await expect(Effect.runPromise(reconcileApplicationAwsEksNodegroupScaling(api, {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      desired: { minSize: 2, maxSize: 4, desiredSize: 2 },
    }, { token: () => "tok-fail", spacing: "1 millis", times: 5 }))).rejects.toThrow(/ended with status 'Failed'/u);
  });

  test("diffs each immutable field on its own: scaling updates in place, any immutable change (subnets included) replaces create-first", () => {
    const base = {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      nodeRole: "arn:aws:iam::123456789012:role/neutral-node",
      subnets: ["subnet-a", "subnet-b", "subnet-c"],
      instanceTypes: ["m7g.medium"],
      amiType: "AL2023_ARM_64_STANDARD",
      diskSize: 20,
      capacityType: "ON_DEMAND",
      scalingConfig: { minSize: 3, maxSize: 4, desiredSize: 4 },
    };
    const replace = { action: "replace", deleteFirst: false };

    expect(diffApplicationAwsEksNodegroup({
      olds: base,
      news: { ...base, scalingConfig: { minSize: 2, maxSize: 4, desiredSize: 2 } },
    })).toEqual({ action: "update", stables: ["nodegroupArn", "nodegroupName", "clusterName"] });
    expect(diffApplicationAwsEksNodegroup({ olds: base, news: { ...base } })).toBeUndefined();
    // Reordered subnets are the same set.
    expect(diffApplicationAwsEksNodegroup({ olds: base, news: { ...base, subnets: ["subnet-c", "subnet-a", "subnet-b"] } })).toBeUndefined();

    for (const change of [
      { subnets: ["subnet-a"] },
      { instanceTypes: ["m7g.large"] },
      { amiType: "AL2023_x86_64_STANDARD" },
      { diskSize: 40 },
      { capacityType: "SPOT" },
      { nodeRole: "arn:aws:iam::123456789012:role/other-node" },
      { remoteAccess: { ec2SshKey: "neutral-key" } },
      { nodegroupName: "neutral-general" },
    ]) {
      expect({ change, diff: diffApplicationAwsEksNodegroup({ olds: base, news: { ...base, ...change } }) }).toEqual({ change, diff: replace });
    }

    // What EKS reported wins over the previous declaration: an earlier update that was
    // recorded but never took effect still plans the replacement.
    expect(diffApplicationAwsEksNodegroup({
      olds: { ...base, instanceTypes: ["m7g.large"] },
      news: { ...base, instanceTypes: ["m7g.large"] },
      output: { instanceTypes: ["m7g.medium"] },
    })).toEqual(replace);
    // An unset declared value takes the EKS default, which is not a change.
    expect(diffApplicationAwsEksNodegroup({
      olds: { ...base, amiType: undefined as never, diskSize: undefined as never },
      news: { ...base, amiType: undefined as never, diskSize: undefined as never },
      output: { amiType: "AL2023_ARM_64_STANDARD", diskSize: 20 },
    })).toBeUndefined();
  });

  test("a replacement takes a name derived from the immutable fields, stable across plans and retries", async () => {
    const news = {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      nodeRole: "arn:aws:iam::123456789012:role/neutral-node",
      subnets: ["subnet-a", "subnet-b"],
      instanceTypes: ["m7g.large"],
      amiType: "AL2023_ARM_64_STANDARD",
      diskSize: 20,
      scalingConfig: { minSize: 2, maxSize: 2, desiredSize: 2 },
    };
    const derived = applicationAwsEksNodegroupReplacementName("neutral-stable", news);
    expect(derived).toMatch(/^neutral-stable-[0-9a-f]{8}$/u);
    expect(applicationAwsEksNodegroupReplacementName("neutral-stable", { ...news, subnets: ["subnet-b", "subnet-a"] })).toBe(derived);
    expect(applicationAwsEksNodegroupReplacementName("neutral-stable", { ...news, scalingConfig: { minSize: 5, maxSize: 5, desiredSize: 5 } })).toBe(derived);
    expect(applicationAwsEksNodegroupReplacementName("neutral-stable", { ...news, instanceTypes: ["m7g.xlarge"] })).not.toBe(derived);
    expect(applicationAwsEksNodegroupReplacementName("x".repeat(80), news)).toHaveLength(63);

    // A fake EKS holding the group being replaced under the declared name.
    const groups = new Map<string, ApplicationAwsEksNodegroupObserved>([
      ["neutral-stable", { status: "ACTIVE", clusterName: "neutral-cluster", nodeRole: news.nodeRole, subnets: news.subnets, instanceTypes: ["m7g.medium"], amiType: news.amiType, diskSize: 20, capacityType: "ON_DEMAND", remoteAccess: undefined, scalingConfig: news.scalingConfig }],
    ]);
    const api: ApplicationAwsEksNodegroupApi = {
      describe: (_cluster, name) => Effect.sync(() => groups.get(name)),
      updateConfig: () => Effect.die("no scaling change expected"),
      describeUpdate: () => Effect.die("no scaling change expected"),
    };
    const created: string[] = [];
    // Stands in for Alchemy's reconcile, which creates the group under the given name and waits for ACTIVE.
    const reconcileGroup = (props: ApplicationAwsEksNodegroupPropsLike) => Effect.sync(() => {
      const name = props.nodegroupName as string;
      if (!groups.has(name)) {
        created.push(name);
        groups.set(name, { status: "ACTIVE", clusterName: "neutral-cluster", nodeRole: news.nodeRole, subnets: news.subnets, instanceTypes: props.instanceTypes ?? [], amiType: news.amiType, diskSize: 20, capacityType: "ON_DEMAND", remoteAccess: undefined, scalingConfig: news.scalingConfig });
      }
      return { clusterName: "neutral-cluster", nodegroupName: name };
    });

    // The new generation of a replacement has no output: the declared name is held by the
    // old shape, so the new group is created beside it under the derived name.
    const first = await Effect.runPromise(reconcileApplicationAwsEksNodegroup(api, reconcileGroup, { news }));
    expect(first.nodegroupName).toBe(derived);
    expect(created).toEqual([derived]);
    // The old group is untouched until Alchemy deletes the old generation after this one is up.
    expect(groups.get("neutral-stable")?.instanceTypes).toEqual(["m7g.medium"]);
    // A retry of the same generation (interrupted apply) resumes the same group.
    const retried = await Effect.runPromise(reconcileApplicationAwsEksNodegroup(api, reconcileGroup, { news }));
    expect(retried.nodegroupName).toBe(derived);
    expect(created).toEqual([derived]);

    // After the old group is deleted, the next change takes the declared name again.
    groups.delete("neutral-stable");
    const next = { ...news, instanceTypes: ["m7g.xlarge"] };
    const third = await Effect.runPromise(reconcileApplicationAwsEksNodegroup(api, reconcileGroup, { news: next }));
    expect(third.nodegroupName).toBe("neutral-stable");
    // A first create with nothing in the way uses the declared name; a group of the same shape there is adopted.
    expect(await Effect.runPromise(placeApplicationAwsEksNodegroup(api, { clusterName: "neutral-cluster", declaredName: "neutral-stable", news: next }))).toBe("neutral-stable");
  });

  test("an existing generation whose live immutable fields differ from the declaration is refused, never reported as updated", async () => {
    const news = {
      clusterName: "neutral-cluster",
      nodegroupName: "neutral-stable",
      nodeRole: "arn:aws:iam::123456789012:role/neutral-node",
      subnets: ["subnet-a"],
      instanceTypes: ["m7g.large"],
    };
    const api: ApplicationAwsEksNodegroupApi = {
      describe: () => Effect.succeed({ status: "ACTIVE", clusterName: "neutral-cluster", nodeRole: news.nodeRole, subnets: ["subnet-a"], instanceTypes: ["m7g.medium"], remoteAccess: undefined }),
      updateConfig: () => Effect.die("unexpected"),
      describeUpdate: () => Effect.die("unexpected"),
    };
    let reconciled = 0;
    const reconcileGroup = () => Effect.sync(() => { reconciled += 1; return { clusterName: "neutral-cluster", nodegroupName: "neutral-stable" }; });
    const failure = await Effect.runPromise(Effect.flip(reconcileApplicationAwsEksNodegroup(api, reconcileGroup, { news, output: { nodegroupName: "neutral-stable" } })));
    expect(failure).toBeInstanceOf(ApplicationAwsEksNodegroupImmutableChangeError);
    expect(failure).toMatchObject({ code: "AWS_EKS_NODEGROUP_IMMUTABLE_CHANGE_UNPLANNED", nodegroupName: "neutral-stable", fields: ["instanceTypes"] });
    expect(reconciled).toBe(0);
  });
});
