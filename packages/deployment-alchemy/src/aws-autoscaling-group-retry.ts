// typecast-file-boundary: Alchemy's provider service is generic over its
// resource; the wrapper forwards it with a retried, refresh-aware reconcile.
import * as autoscaling from "@distilled.cloud/aws/auto-scaling";
import * as AWS from "alchemy/AWS";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

/**
 * EC2 refuses a launch template's instance profile for a few seconds after
 * IAM creates it ("Invalid IAM Instance Profile name"), and the platform
 * creates the profile, the launch template and the group in one apply.
 */
export const isInstanceProfilePropagationError = (error: unknown): boolean =>
  /Invalid IAM Instance Profile/iu.test(
    typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : String(error),
  );

/** Retries `attempt` while it fails with the instance-profile propagation error, every `spacing`, up to `times` more tries. */
export const retryInstanceProfilePropagation = <A, E, R>(
  attempt: Effect.Effect<A, E, R>,
  options: { readonly times: number; readonly spacing: `${number} seconds` | `${number} millis` } = { times: 12, spacing: "5 seconds" },
): Effect.Effect<A, E, R> => attempt.pipe(
  Effect.retry({ while: isInstanceProfilePropagationError, times: options.times, schedule: Schedule.spaced(options.spacing) }),
);

/**
 * The group tag that names its launch template's content. The group launches
 * the template's default version, which Alchemy moves on every reconcile, so
 * a version change says nothing; a change of this tag means the instances run
 * an outdated template and are replaced.
 */
export const applicationAwsLaunchTemplateDigestTag = "archimancy.com/launch-template-digest";

/** The Auto Scaling calls an instance refresh makes; the provider passes AWS's own, tests a fake. */
export interface ApplicationAwsInstanceRefreshApi<R = never> {
  /** Starts a refresh that replaces every instance, and returns its id. */
  readonly start: (groupName: string) => Effect.Effect<string, unknown, R>;
  /** The refresh's status, for example `InProgress` or `Successful`. */
  readonly status: (groupName: string, refreshId: string) => Effect.Effect<string | undefined, unknown, R>;
}

interface GroupReconcile {
  readonly news: { readonly tags?: Readonly<Record<string, string>> };
  readonly olds?: { readonly tags?: Readonly<Record<string, string>> };
  readonly output?: unknown;
}

const terminal = new Set(["Successful", "Failed", "Cancelled", "RollbackSuccessful", "RollbackFailed", "Baking"]);

/**
 * After an update whose launch template digest changed, replaces the group's
 * instances and waits for that to finish. A create or an unchanged template
 * replaces nothing.
 */
export const refreshApplicationAwsAutoScalingGroupInstances = <R>(
  api: ApplicationAwsInstanceRefreshApi<R>,
  input: GroupReconcile,
  groupName: string,
  options: { readonly spacing: `${number} seconds` | `${number} millis`; readonly times: number } = { spacing: "15 seconds", times: 80 },
): Effect.Effect<"refreshed" | "unchanged", unknown, R> => Effect.gen(function* () {
  const before = input.olds?.tags?.[applicationAwsLaunchTemplateDigestTag];
  const after = input.news.tags?.[applicationAwsLaunchTemplateDigestTag];
  if (input.output === undefined || before === undefined || before === after) return "unchanged" as const;
  const refreshId = yield* api.start(groupName);
  const status = yield* api.status(groupName, refreshId).pipe(
    Effect.repeat({ until: (current) => current !== undefined && terminal.has(current), times: options.times, schedule: Schedule.spaced(options.spacing) }),
  );
  if (status !== "Successful" && status !== "Baking") {
    return yield* Effect.fail(new Error(`Instance refresh ${refreshId} of Auto Scaling group ${groupName} ended ${status ?? "without a status"}; its instances still run the previous launch template.`));
  }
  return "refreshed" as const;
});

type AutoScalingRequirements = Effect.Services<ReturnType<typeof autoscaling.startInstanceRefresh>>;

const instanceRefreshApi: ApplicationAwsInstanceRefreshApi<AutoScalingRequirements> = {
  // A group of one: replace it in place (MinHealthyPercentage 0); a NAT instance has no peer to wait for.
  start: (groupName) => autoscaling.startInstanceRefresh({
    AutoScalingGroupName: groupName,
    Strategy: "Rolling",
    Preferences: { MinHealthyPercentage: 0, InstanceWarmup: 60 },
  }).pipe(Effect.flatMap(({ InstanceRefreshId }) => InstanceRefreshId ? Effect.succeed(InstanceRefreshId) : Effect.fail(new Error(`StartInstanceRefresh for ${groupName} returned no id.`)))),
  status: (groupName, refreshId) => autoscaling.describeInstanceRefreshes({ AutoScalingGroupName: groupName, InstanceRefreshIds: [refreshId] }).pipe(
    Effect.map(({ InstanceRefreshes }) => InstanceRefreshes?.[0]?.Status),
  ),
};

const autoScalingGroupProvider = Provider.Provider<AWS.AutoScaling.AutoScalingGroup>(AWS.AutoScaling.AutoScalingGroup.Type);

/**
 * Alchemy's Auto Scaling group provider, with reconcile retried through
 * instance-profile propagation, and an instance refresh after the launch
 * template's content changed.
 */
export function applicationAwsAutoScalingGroupProvider() {
  return Layer.effect(
    // typecast: Alchemy's provider key is the same service key under Alchemy's own Effect typings.
    autoScalingGroupProvider as never,
    Effect.gen(function* () {
      const inner = yield* autoScalingGroupProvider;
      const reconcile = inner.reconcile as (input: never) => Effect.Effect<{ readonly autoScalingGroupName: string }, unknown, never>;
      return {
        ...inner,
        reconcile: (input: GroupReconcile) => Effect.gen(function* () {
          const group = yield* retryInstanceProfilePropagation(reconcile(input as never));
          yield* refreshApplicationAwsAutoScalingGroupInstances(instanceRefreshApi, input, group.autoScalingGroupName).pipe(Effect.orDie);
          return group;
        }),
      } as never;
    }),
  ).pipe(Layer.provide(AWS.AutoScaling.AutoScalingGroupProvider()));
}
