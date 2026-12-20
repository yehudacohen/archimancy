// typecast-file-boundary: Alchemy's AWS.EKS.Nodegroup provider uses an
// independently generic Effect service; assertions are isolated to this edge.
import { createHash, randomUUID } from "node:crypto";
import * as eks from "@distilled.cloud/aws/eks";
import * as AWS from "alchemy/AWS";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

export interface ApplicationAwsEksNodegroupScalingConfig {
  readonly minSize?: number | undefined;
  readonly maxSize?: number | undefined;
  readonly desiredSize?: number | undefined;
}

export interface ApplicationAwsEksNodegroupPropsLike {
  readonly clusterName?: unknown;
  readonly nodegroupName?: string;
  readonly nodeRole?: unknown;
  readonly subnets?: readonly unknown[];
  readonly instanceTypes?: readonly string[];
  readonly amiType?: string;
  readonly diskSize?: number;
  readonly capacityType?: string;
  readonly remoteAccess?: unknown;
  readonly scalingConfig?: ApplicationAwsEksNodegroupScalingConfig;
}

/** What EKS reports for a node group: its status, scaling and the fields fixed at creation. */
export interface ApplicationAwsEksNodegroupObserved {
  readonly status?: string;
  readonly scalingConfig?: ApplicationAwsEksNodegroupScalingConfig;
  readonly clusterName?: string;
  readonly nodeRole?: string;
  readonly subnets?: readonly string[];
  readonly instanceTypes?: readonly string[];
  readonly amiType?: string;
  readonly capacityType?: string;
  readonly diskSize?: number;
  /** Present (possibly `undefined`) only when the observation includes remote access. */
  readonly remoteAccess?: unknown;
}

export interface ApplicationAwsEksNodegroupAttributesLike extends ApplicationAwsEksNodegroupObserved {
  readonly clusterName: string;
  readonly nodegroupName: string;
}

export interface ApplicationAwsEksNodegroupApi<R = never> {
  readonly describe: (
    clusterName: string,
    nodegroupName: string,
  ) => Effect.Effect<ApplicationAwsEksNodegroupObserved | undefined, unknown, R>;
  readonly updateConfig: (input: {
    readonly clusterName: string;
    readonly nodegroupName: string;
    readonly scalingConfig: ApplicationAwsEksNodegroupScalingConfig;
    readonly clientRequestToken: string;
  }) => Effect.Effect<string | undefined, unknown, R>;
  readonly describeUpdate: (
    clusterName: string,
    nodegroupName: string,
    updateId: string,
  ) => Effect.Effect<string | undefined, unknown, R>;
}

/**
 * A node group's live fields that EKS cannot change in place differ from its declaration,
 * yet the deploy planned an update. Nothing is changed: an update would report success
 * while the group kept its old shape.
 */
export class ApplicationAwsEksNodegroupImmutableChangeError extends Error {
  readonly code: "AWS_EKS_NODEGROUP_IMMUTABLE_CHANGE_UNPLANNED" = "AWS_EKS_NODEGROUP_IMMUTABLE_CHANGE_UNPLANNED";
  constructor(readonly clusterName: string, readonly nodegroupName: string, readonly fields: readonly string[]) {
    super(`EKS managed node group ${nodegroupName} in cluster ${clusterName} differs from its declaration in ${fields.join(", ")}, `
      + "which EKS cannot change in place, but this deploy planned an update rather than a replacement. Nothing was changed. "
      + "Deploy again: the plan compares these fields with the live group and replaces it, creating the new group before it deletes the old one.");
  }
}

class EksNodegroupUpdatePending extends Data.TaggedError("Archimancy.EKS.NodegroupUpdatePending")<{
  readonly status: string | undefined;
}> {}

class EksNodegroupNotActive extends Data.TaggedError("Archimancy.EKS.NodegroupNotActive")<{
  readonly status: string | undefined;
}> {}

const nodegroupStables = ["nodegroupArn", "nodegroupName", "clusterName"] as const;

/** The fields EKS fixes when it creates a managed node group; changing one needs a new group. */
const immutableFields = ["clusterName", "nodeRole", "subnets", "instanceTypes", "amiType", "capacityType", "diskSize", "remoteAccess"] as const;
type ImmutableField = typeof immutableFields[number];

function canonicalRemoteAccess(value: unknown): string {
  if (value === undefined || value === null || typeof value !== "object") return "none";
  const record = value as { readonly ec2SshKey?: unknown; readonly sourceSecurityGroups?: unknown };
  const groups = Array.isArray(record.sourceSecurityGroups) ? [...record.sourceSecurityGroups].map(String).sort() : [];
  return JSON.stringify({ ec2SshKey: record.ec2SshKey ?? null, sourceSecurityGroups: groups });
}

function canonicalField(field: ImmutableField, value: unknown): string {
  if (field === "remoteAccess") return canonicalRemoteAccess(value);
  if (field === "capacityType") return JSON.stringify(value ?? "ON_DEMAND");
  if (value === undefined || value === null) return "unset";
  // EKS keeps the subnets as a set; instance types keep their declared priority order.
  if (field === "subnets" && Array.isArray(value)) return JSON.stringify([...value].map(String).sort());
  return JSON.stringify(value);
}

/**
 * The immutable fields whose declared value is known to differ from the node group:
 * from what EKS reported where that is known, otherwise from the previously declared value.
 * A field whose declared value is still an unresolved plan-time reference is skipped
 * here and checked against the live group when it is reconciled.
 */
export function applicationAwsEksNodegroupImmutableChanges(input: {
  readonly olds?: ApplicationAwsEksNodegroupPropsLike | undefined;
  readonly news?: ApplicationAwsEksNodegroupPropsLike | undefined;
  readonly observed?: ApplicationAwsEksNodegroupObserved | undefined;
}): readonly ImmutableField[] {
  const news = input.news;
  if (!news) return [];
  return immutableFields.filter((field) => {
    const declared = news[field];
    if (!isResolved(declared)) return false;
    const observed = input.observed as Readonly<Record<string, unknown>> | undefined;
    const reported = observed !== undefined && (field === "remoteAccess" ? field in observed : observed[field] !== undefined && observed[field] !== null);
    if (reported) {
      // An unset declared value takes the EKS default, which the reported value already is.
      if (declared === undefined && field !== "remoteAccess" && field !== "capacityType") return false;
      return canonicalField(field, observed[field]) !== canonicalField(field, declared);
    }
    const olds = input.olds;
    if (!olds || !isResolved(olds[field])) return false;
    return canonicalField(field, olds[field]) !== canonicalField(field, declared);
  });
}

/**
 * The name a replacement node group is created under when the declared name is still
 * taken by the group it replaces: the declared name plus a digest of the immutable
 * fields, so every plan and every retry of the same change derives the same name.
 */
export function applicationAwsEksNodegroupReplacementName(declaredName: string, news: ApplicationAwsEksNodegroupPropsLike): string {
  const shape = immutableFields
    .filter((field) => field !== "clusterName")
    .map((field) => [field, canonicalField(field, news[field])]);
  const digest = createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 8);
  // EKS node group names are at most 63 characters.
  return `${declaredName.slice(0, 63 - 1 - digest.length).replace(/[-_]+$/u, "")}-${digest}`;
}

export function scalingConfigDiffers(
  observed: ApplicationAwsEksNodegroupScalingConfig | undefined,
  desired: ApplicationAwsEksNodegroupScalingConfig | undefined,
): boolean {
  if (!desired) return false;
  return (
    observed?.minSize !== desired.minSize ||
    observed?.maxSize !== desired.maxSize ||
    observed?.desiredSize !== desired.desiredSize
  );
}

/**
 * Diffs an EKS managed node group. A change to a field EKS fixes at creation (see
 * `immutableFields`), or to the declared name, replaces the group create-first: the
 * replacement takes a derived name (`applicationAwsEksNodegroupReplacementName`), becomes
 * ACTIVE with its nodes joined, and only then is the old group deleted, which EKS drains.
 * Each field is compared on its own, so an unrelated unresolved input (such as an upstream
 * output a forced apply cannot resolve while planning) never hides the change.
 * Scaling changes update in place.
 */
export function diffApplicationAwsEksNodegroup(input: {
  readonly olds?: ApplicationAwsEksNodegroupPropsLike;
  readonly news?: ApplicationAwsEksNodegroupPropsLike;
  readonly output?: ApplicationAwsEksNodegroupObserved;
}): { readonly action: "update"; readonly stables: readonly string[] } | { readonly action: "replace"; readonly deleteFirst: false } | undefined {
  const olds = input.olds;
  const news = input.news;
  const renamed = typeof olds?.nodegroupName === "string" && typeof news?.nodegroupName === "string"
    && olds.nodegroupName !== news.nodegroupName;
  if (renamed || applicationAwsEksNodegroupImmutableChanges({ olds, news, observed: input.output }).length > 0) {
    return { action: "replace", deleteFirst: false };
  }
  if (scalingConfigDiffers(olds?.scalingConfig, news?.scalingConfig)) {
    return { action: "update", stables: [...nodegroupStables] };
  }
  return undefined;
}

/**
 * Chooses the physical name for a node group generation that has no output yet (a
 * create, or the new generation of a replacement): the derived replacement name when a
 * group already exists there (a resumed apply), else the declared name unless a group of
 * another shape still holds it.
 */
export const placeApplicationAwsEksNodegroup = <R>(
  api: ApplicationAwsEksNodegroupApi<R>,
  input: { readonly clusterName: string; readonly declaredName: string; readonly news: ApplicationAwsEksNodegroupPropsLike },
): Effect.Effect<string, unknown, R> => Effect.gen(function* () {
  const replacementName = applicationAwsEksNodegroupReplacementName(input.declaredName, input.news);
  if (yield* api.describe(input.clusterName, replacementName)) return replacementName;
  const holder = yield* api.describe(input.clusterName, input.declaredName);
  if (!holder) return input.declaredName;
  return applicationAwsEksNodegroupImmutableChanges({ news: input.news, observed: holder }).length === 0
    ? input.declaredName
    : replacementName;
});

/**
 * Reconciles one node group generation. An existing generation keeps its physical name
 * and must already have the declared immutable fields; otherwise the update is refused
 * (`AWS_EKS_NODEGROUP_IMMUTABLE_CHANGE_UNPLANNED`) instead of reporting success. A new
 * generation is placed by `placeApplicationAwsEksNodegroup`. Scaling then converges in place.
 */
export const reconcileApplicationAwsEksNodegroup = <R, A extends ApplicationAwsEksNodegroupAttributesLike, E, R2>(
  api: ApplicationAwsEksNodegroupApi<R>,
  reconcileGroup: (news: ApplicationAwsEksNodegroupPropsLike) => Effect.Effect<A, E, R2>,
  input: {
    readonly news: ApplicationAwsEksNodegroupPropsLike;
    readonly output?: { readonly nodegroupName?: string } | undefined;
  },
  options: { readonly spacing?: `${number} seconds` | `${number} millis`; readonly times?: number } = {},
): Effect.Effect<A, unknown, R | R2> => Effect.gen(function* () {
  const clusterName = input.news.clusterName as string;
  const declaredName = input.news.nodegroupName;
  let nodegroupName = input.output?.nodegroupName;
  if (nodegroupName) {
    const live = yield* api.describe(clusterName, nodegroupName);
    const changed = live ? applicationAwsEksNodegroupImmutableChanges({ news: input.news, observed: live }) : [];
    if (changed.length > 0) return yield* Effect.fail(new ApplicationAwsEksNodegroupImmutableChangeError(clusterName, nodegroupName, changed));
  } else if (declaredName) {
    nodegroupName = yield* placeApplicationAwsEksNodegroup(api, { clusterName, declaredName, news: input.news });
  }
  const state = yield* reconcileGroup(nodegroupName ? { ...input.news, nodegroupName } : input.news);
  const reconciled = yield* reconcileApplicationAwsEksNodegroupScaling(api, {
    clusterName: state.clusterName,
    nodegroupName: state.nodegroupName,
    ...(input.news.scalingConfig !== undefined ? { desired: input.news.scalingConfig } : {}),
  }, options).pipe(Effect.orDie);
  return reconciled.action === "updated" && reconciled.scalingConfig
    ? { ...state, scalingConfig: reconciled.scalingConfig }
    : state;
});

/**
 * Ensures live EKS `scalingConfig` converges to `desired` via `UpdateNodegroupConfig`
 * using a fresh `clientRequestToken`. Alchemy's upstream `NodegroupProvider` derives
 * `clientRequestToken` solely from the resource's stable `InstanceId`, so repeat
 * scaling updates (`3 -> 4 -> 2`) replay an earlier completed AWS EKS update and silently
 * leave `scalingConfig` unchanged.
 */
export const reconcileApplicationAwsEksNodegroupScaling = <R>(
  api: ApplicationAwsEksNodegroupApi<R>,
  input: {
    readonly clusterName: string;
    readonly nodegroupName: string;
    readonly desired?: ApplicationAwsEksNodegroupScalingConfig;
  },
  options: {
    readonly token?: () => string;
    readonly spacing?: `${number} seconds` | `${number} millis`;
    readonly times?: number;
  } = {},
): Effect.Effect<
  { readonly action: "updated" | "unchanged"; readonly scalingConfig?: ApplicationAwsEksNodegroupScalingConfig },
  unknown,
  R
> => Effect.gen(function* () {
  const desired = input.desired;
  if (!desired) return { action: "unchanged" as const };
  const live = yield* api.describe(input.clusterName, input.nodegroupName);
  if (!live || !scalingConfigDiffers(live.scalingConfig, desired)) {
    return { action: "unchanged" as const, ...(live?.scalingConfig ? { scalingConfig: live.scalingConfig } : {}) };
  }
  const waitSchedule = Schedule.max([
    Schedule.spaced(options.spacing ?? "5 seconds"),
    Schedule.recurs(options.times ?? 120),
  ]);
  const clientRequestToken = (options.token ?? randomUUID)();
  const updateId = yield* api.updateConfig({
    clusterName: input.clusterName,
    nodegroupName: input.nodegroupName,
    scalingConfig: desired,
    clientRequestToken,
  });
  if (updateId) {
    yield* api.describeUpdate(input.clusterName, input.nodegroupName, updateId).pipe(
      Effect.flatMap((status) => {
        if (status === "Successful") return Effect.succeed(status);
        if (status === "Failed" || status === "Cancelled") {
          return Effect.fail(new Error(`EKS node group scaling update '${updateId}' on '${input.nodegroupName}' ended with status '${status}'.`));
        }
        return Effect.fail(new EksNodegroupUpdatePending({ status }));
      }),
      Effect.retry({ while: (error) => error instanceof EksNodegroupUpdatePending, schedule: waitSchedule }),
    );
  }
  const finalState = yield* api.describe(input.clusterName, input.nodegroupName).pipe(
    Effect.flatMap((state) => {
      if (!state) return Effect.fail(new Error(`EKS node group '${input.nodegroupName}' disappeared during scaling reconciliation.`));
      if (state.status === "ACTIVE") return Effect.succeed(state);
      if (state.status === "CREATE_FAILED" || state.status === "DELETE_FAILED") {
        return Effect.fail(new Error(`EKS node group '${input.nodegroupName}' entered ${state.status} during scaling reconciliation.`));
      }
      return Effect.fail(new EksNodegroupNotActive({ status: state.status }));
    }),
    Effect.retry({ while: (error) => error instanceof EksNodegroupNotActive, schedule: waitSchedule }),
  );
  return {
    action: "updated" as const,
    ...(finalState.scalingConfig ? { scalingConfig: finalState.scalingConfig } : {}),
  };
});

type EksNodegroupRequirements = Effect.Services<
  ReturnType<typeof eks.describeNodegroup>
  | ReturnType<typeof eks.updateNodegroupConfig>
  | ReturnType<typeof eks.describeUpdate>
>;

const eksNodegroupApi: ApplicationAwsEksNodegroupApi<EksNodegroupRequirements> = {
  describe: (clusterName, nodegroupName) => eks.describeNodegroup({ clusterName, nodegroupName }).pipe(
    Effect.map((response) => {
      const nodegroup = response.nodegroup;
      if (!nodegroup) return undefined;
      return {
        ...(nodegroup.status !== undefined ? { status: nodegroup.status } : {}),
        ...(nodegroup.scalingConfig !== undefined ? { scalingConfig: nodegroup.scalingConfig } : {}),
        ...(nodegroup.clusterName !== undefined ? { clusterName: nodegroup.clusterName } : {}),
        ...(nodegroup.nodeRole !== undefined ? { nodeRole: nodegroup.nodeRole } : {}),
        ...(nodegroup.subnets !== undefined ? { subnets: nodegroup.subnets } : {}),
        ...(nodegroup.instanceTypes !== undefined ? { instanceTypes: nodegroup.instanceTypes } : {}),
        ...(nodegroup.amiType !== undefined ? { amiType: nodegroup.amiType } : {}),
        ...(nodegroup.capacityType !== undefined ? { capacityType: nodegroup.capacityType } : {}),
        ...(nodegroup.diskSize !== undefined ? { diskSize: nodegroup.diskSize } : {}),
        remoteAccess: nodegroup.remoteAccess,
      };
    }),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
  ),
  updateConfig: (input) => eks.updateNodegroupConfig({
    clusterName: input.clusterName,
    nodegroupName: input.nodegroupName,
    scalingConfig: {
      ...(input.scalingConfig.minSize !== undefined ? { minSize: input.scalingConfig.minSize } : {}),
      ...(input.scalingConfig.maxSize !== undefined ? { maxSize: input.scalingConfig.maxSize } : {}),
      ...(input.scalingConfig.desiredSize !== undefined ? { desiredSize: input.scalingConfig.desiredSize } : {}),
    },
    clientRequestToken: input.clientRequestToken,
  }).pipe(Effect.map((response) => response.update?.id)),
  describeUpdate: (clusterName, nodegroupName, updateId) => eks.describeUpdate({
    name: clusterName,
    nodegroupName,
    updateId,
  }).pipe(Effect.map((response) => response.update?.status)),
};

const nodegroupProvider = Provider.Provider<AWS.EKS.Nodegroup>(AWS.EKS.Nodegroup.Type);

interface NodegroupLifecycleInput {
  readonly olds?: ApplicationAwsEksNodegroupPropsLike;
  readonly news: ApplicationAwsEksNodegroupPropsLike;
  readonly output?: ApplicationAwsEksNodegroupAttributesLike;
}

/**
 * Alchemy's `AWS.EKS.Nodegroup` provider wrapped so that a change to a field EKS fixes at
 * creation replaces the group create-first under a derived name (never an update that
 * leaves the old shape in place), and `scalingConfig` converges in place with a fresh
 * `clientRequestToken`. Delete is Alchemy's: it deletes the generation's own physical
 * name, which EKS drains before it terminates the nodes.
 */
export function applicationAwsEksNodegroupProvider() {
  return Layer.effect(
    // typecast: Alchemy's provider key is the same service key under Alchemy's own Effect typings.
    nodegroupProvider as never,
    Effect.gen(function* () {
      const inner = yield* nodegroupProvider;
      const innerReconcile = inner.reconcile as (input: never) => Effect.Effect<ApplicationAwsEksNodegroupAttributesLike, unknown, never>;
      const innerRead = inner.read as ((input: never) => Effect.Effect<unknown, unknown, never>) | undefined;
      const innerDelete = inner.delete as ((input: never) => Effect.Effect<void, unknown, never>) | undefined;
      return {
        ...inner,
        diff: (input: { readonly olds?: ApplicationAwsEksNodegroupPropsLike; readonly news?: ApplicationAwsEksNodegroupPropsLike; readonly output?: ApplicationAwsEksNodegroupObserved }) =>
          Effect.succeed(diffApplicationAwsEksNodegroup({
            ...(input.olds !== undefined ? { olds: input.olds } : {}),
            ...(input.news !== undefined ? { news: input.news } : {}),
            ...(input.output !== undefined ? { output: input.output } : {}),
          })),
        // Without an output (adoption), a group that was replaced lives under its derived name.
        ...(innerRead ? {
          read: (input: { readonly olds?: ApplicationAwsEksNodegroupPropsLike; readonly output?: unknown }) => Effect.gen(function* () {
            const found = yield* innerRead(input as never);
            const olds = input.olds;
            if (found !== undefined || input.output !== undefined || typeof olds?.nodegroupName !== "string" || !isResolved(olds)) return found;
            return yield* innerRead({ ...input, olds: { ...olds, nodegroupName: applicationAwsEksNodegroupReplacementName(olds.nodegroupName, olds) } } as never);
          }),
        } : {}),
        reconcile: (input: NodegroupLifecycleInput) => reconcileApplicationAwsEksNodegroup(
          eksNodegroupApi,
          (news) => innerReconcile({ ...input, news } as never),
          { news: input.news, output: input.output },
        ),
        // Earlier state records may omit `output.clusterName` or `output.nodegroupName` while
        // still holding them in `olds`; backfill them so create-before-delete cleanup never fails.
        ...(innerDelete ? {
          delete: (input: { readonly olds?: ApplicationAwsEksNodegroupPropsLike; readonly output?: { readonly clusterName?: string; readonly nodegroupName?: string } }) =>
            innerDelete({
              ...input,
              output: {
                ...input.output,
                ...(input.output?.clusterName === undefined && typeof input.olds?.clusterName === "string"
                  ? { clusterName: input.olds.clusterName }
                  : {}),
                ...(input.output?.nodegroupName === undefined && typeof input.olds?.nodegroupName === "string"
                  ? { nodegroupName: input.olds.nodegroupName }
                  : {}),
              },
            } as never),
        } : {}),
      } as never;
    }),
  ).pipe(Layer.provide(AWS.EKS.NodegroupProvider()));
}
