// typecast-file-boundary: Distilled AWS and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import * as ses from "@distilled.cloud/aws/ses";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";

export interface ApplicationAwsSesReceiptRuleSetProps {
  /** The rule set to create and make active, used only when the account has no active rule set. */
  readonly ruleSetName: string;
  /** Product plans use an existing set and never create or activate one. */
  readonly requireActive?: boolean;
}

export interface ApplicationAwsSesReceiptRuleSetState {
  /** The rule set the platform's receipt rules go into. */
  readonly ruleSetName: string;
  /** True when this resource created the set and made it active; false when it uses a set that was already active. */
  readonly created: boolean;
}

type ApplicationAwsSesReceiptRuleSetResource = AlchemyResource<
  "Archimancy.AWS.SES.ReceiptRuleSet",
  ApplicationAwsSesReceiptRuleSetProps,
  ApplicationAwsSesReceiptRuleSetState
>;

/**
 * The receipt rule set a platform adds its rules to. SES evaluates only one
 * active rule set per account and region, so activating a new one would
 * displace whatever receives mail today. This resource never does that: if a
 * rule set is active it is used as is, and only when none is active does it
 * create its own set and make it active.
 */
export const ApplicationAwsSesReceiptRuleSet = Resource<ApplicationAwsSesReceiptRuleSetResource>(
  "Archimancy.AWS.SES.ReceiptRuleSet",
);

/** The SES calls the rule-set choice makes; the provider passes SES's own, tests a fake. */
export interface ApplicationAwsSesReceiptApi<R = never> {
  readonly activeRuleSet: () => Effect.Effect<string | undefined, unknown, R>;
  /** Creates an empty rule set; succeeds if it already exists. */
  readonly createRuleSet: (name: string) => Effect.Effect<void, unknown, R>;
  /** Makes `name` the active rule set, or deactivates receiving when undefined. */
  readonly setActiveRuleSet: (name: string | undefined) => Effect.Effect<void, unknown, R>;
  readonly deleteRuleSet: (name: string) => Effect.Effect<void, unknown, R>;
}

/**
 * Chooses and, if needed, creates the rule set. Reads the active set at
 * apply time; never calls `setActiveRuleSet` while another set is active.
 */
export const reconcileApplicationAwsSesReceiptRuleSet = <R>(
  api: ApplicationAwsSesReceiptApi<R>,
  props: ApplicationAwsSesReceiptRuleSetProps,
): Effect.Effect<ApplicationAwsSesReceiptRuleSetState, unknown, R> => Effect.gen(function* () {
  const active = yield* api.activeRuleSet();
  if (active !== undefined) return { ruleSetName: active, created: !props.requireActive && active === props.ruleSetName };
  if (props.requireActive) return yield* Effect.fail(new Error("SES has no active shared receipt rule set."));
  yield* api.createRuleSet(props.ruleSetName);
  yield* api.setActiveRuleSet(props.ruleSetName);
  return { ruleSetName: props.ruleSetName, created: true };
});

/**
 * Removes only what this resource created: its own set (deactivated first if
 * it is still the active one). A set that was already active is left alone;
 * the platform's rules in it are deleted by their own resources.
 */
export const deleteApplicationAwsSesReceiptRuleSet = <R>(
  api: ApplicationAwsSesReceiptApi<R>,
  state: ApplicationAwsSesReceiptRuleSetState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!state.created) return;
  if ((yield* api.activeRuleSet()) === state.ruleSetName) yield* api.setActiveRuleSet(undefined);
  yield* api.deleteRuleSet(state.ruleSetName);
});

type SesRequirements = Effect.Services<ReturnType<typeof ses.describeActiveReceiptRuleSet>>;

const sesReceiptApi: ApplicationAwsSesReceiptApi<SesRequirements> = {
  activeRuleSet: () => ses.describeActiveReceiptRuleSet({}).pipe(Effect.map((response) => response.Metadata?.Name || undefined)),
  createRuleSet: (name) => ses.createReceiptRuleSet({ RuleSetName: name }).pipe(
    Effect.asVoid,
    Effect.catchTag("AlreadyExistsException", () => Effect.void),
  ),
  setActiveRuleSet: (name) => ses.setActiveReceiptRuleSet(name === undefined ? {} : { RuleSetName: name }).pipe(Effect.asVoid),
  deleteRuleSet: (name) => ses.deleteReceiptRuleSet({ RuleSetName: name }).pipe(Effect.asVoid),
};

export function applicationAwsSesReceiptRuleSetProvider() {
  return Provider.succeed(ApplicationAwsSesReceiptRuleSet, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    // typecast: SES errors surface to Alchemy as defects of the apply.
    reconcile: ({ news }) => reconcileApplicationAwsSesReceiptRuleSet(sesReceiptApi, news).pipe(Effect.orDie) as never,
    delete: ({ output }) => deleteApplicationAwsSesReceiptRuleSet(sesReceiptApi, output).pipe(Effect.orDie) as never,
  });
}
