import { applicationCombinedFailure, applicationReaggregateFailure } from './application-failure-diagnostics.js';
import { AdoptPolicy } from "alchemy/AdoptPolicy";
import {
  AlchemyContext,
  AlchemyContextLive,
} from "alchemy/AlchemyContext";
import * as Apply from "alchemy/Apply";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import { AuthProviders } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import {
  ProfileLive,
  withProfileOverride,
} from "alchemy/Auth/Profile";
import { Cli } from "alchemy/Cli/Cli";
import { LoggingCli } from "alchemy/Cli/LoggingCli";
import * as Plan from "alchemy/Plan";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type { State } from "alchemy/State/State";
import { loadConfigProvider } from "alchemy/Util/ConfigProvider";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Cause from "effect/Cause";
import type { ConfigError } from "effect/Config";
import { ConfigProvider } from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { applicationApplyTransitions, applicationLoggerLayer, applicationOutputDetail, compactApplySession } from "./application-output.js";
import { applicationResourceDisplayName } from "./resource-display-name.js";

export interface ApplicationAlchemyRuntimeOptions {
  readonly state: Layer.Layer<State, never, never>;
  readonly profile?: string;
  readonly adopt?: boolean;
  readonly dev?: boolean;
  /** Explicit authorized configuration; bypasses ambient file/environment loading. */
  readonly configuration?: ConfigProvider;
  /** @internal Already selected private directory for finite compiler graphs. */
  readonly contextDirectory?: string;
}

const platformLayer = Layer.mergeAll(
  PlatformServices,
  FetchHttpClient.layer,
  Layer.provide(ProfileLive, PlatformServices),
  Layer.provide(CredentialsStoreLive, PlatformServices),
);

/** Shows a plan item under its readable name; every other field is the item's own. */
function displayItem<T extends { readonly resource: { readonly LogicalId: string } }>(item: T): T {
  const LogicalId = applicationResourceDisplayName(item.resource.LogicalId);
  if (LogicalId === item.resource.LogicalId) return item;
  return { ...item, resource: Object.create(item.resource, { LogicalId: { value: LogicalId, enumerable: true } }) };
}

function displayPlan<P extends Plan.Plan>(plan: P): P {
  const resources = Object.fromEntries(Object.entries(plan.resources).map(([id, item]) => [id, displayItem(item)]));
  const deletions = Object.fromEntries(Object.entries(plan.deletions).map(([id, item]) => [id, item && displayItem(item)]));
  // typecast: the copy differs from the plan only in display LogicalIds, which keep their string type.
  return { ...plan, resources, deletions } as P;
}

/**
 * @internal Alchemy apply progress at the process's selected output detail,
 * with provider implementation IDs shown as readable names and each resource
 * transition printed once. Resource identities and state are unchanged.
 */
export const applicationAlchemyCli = Layer.effect(Cli, Effect.gen(function* () {
  const detailed = yield* Cli;
  return Cli.of({
    approvePlan: (plan) => detailed.approvePlan(displayPlan(plan)),
    displayPlan: (plan) => detailed.displayPlan(displayPlan(plan)),
    startApplySession: (plan) => Effect.suspend(() => applicationOutputDetail() === 'compact'
      ? Effect.succeed(compactApplySession())
      : detailed.startApplySession(displayPlan(plan))).pipe(Effect.map((session) => {
      const transitions = applicationApplyTransitions(session);
      return {
        ...transitions,
        emit: (event) => transitions.emit({ ...event, id: applicationResourceDisplayName(event.id) }),
      };
    })),
  });
})).pipe(Layer.provide(LoggingCli));

const alchemyLayer = Layer.mergeAll(applicationAlchemyCli, AlchemyContextLive);

/**
 * @internal API-side finite apply in the already configured runtime. Alchemy's
 * CLI deploy/evalStack wrapper reloads .env/environment and builds another host
 * context; it must not replace the API's selected configuration/authority.
 * Planning, dependency management, apply and orphan teardown still belong to
 * Alchemy. Long-lived process scopes require the separate API-owned session.
 */
export function deployConfiguredApplicationAlchemyStack<A>(options: {
  readonly stack: StackEffect<CompiledStack<A>, ConfigError, Stage | AlchemyContext>;
  readonly stage: string;
  readonly force?: boolean;
}) {
  const { stack, stage, force } = options;
  return Effect.gen(function* () {
    const compiled = yield* stack;
    return yield* Plan.make(compiled, force === undefined ? {} : { force }).pipe(
      Effect.flatMap(Apply.apply),
      Effect.provide(Layer.succeedContext(compiled.services)),
    );
  }).pipe(Effect.provideService(Stage, stage));
}

/**
 * Executes an Alchemy effect in the workspace's coordinated, pinned runtime
 * cohort. This is the single intentionally isolated Alchemy host boundary.
 */
export function applicationAlchemyRuntimeEffect<A>(
  effect: Effect.Effect<A, unknown, unknown>,
  options: ApplicationAlchemyRuntimeOptions,
): Effect.Effect<A, unknown, never> {
  // Effect construction is lazy. Capture the authority coordinates now, not
  // when a later layer/configuration await resumes: callers must not retarget
  // a prepared effect's state, profile, provider mode or configuration source.
  // The selected provider itself remains live (for deliberate value rotation).
  const { state, profile, configuration, contextDirectory } = options;
  const adopt = options.adopt ?? false;
  const dev = options.dev ?? false;
  const contextLayer = contextDirectory === undefined ? alchemyLayer : Layer.mergeAll(applicationAlchemyCli,
    Layer.succeed(AlchemyContext, { dotAlchemy: contextDirectory, dev, adopt }));
  const overrideAlchemyContext = Layer.effect(
    AlchemyContext,
    AlchemyContext.pipe(
      Effect.map((context) => ({
        ...context,
        dev,
        adopt,
      })),
    ),
  );
  // typecast: Alchemy's effect carries its full service union, all of
  // typecast: the pinned runtime below supplies the full service union.
  const executable = effect as Effect.Effect<A, unknown, never>;
  const base = Effect.gen(function* () {
    const config = configuration ?? (yield* loadConfigProvider(Option.none()));
    return yield* executable.pipe(
      provideFreshArtifactStore,
      Effect.provide(
        Layer.succeed(
          ConfigProvider,
          withProfileOverride(config, profile),
        ),
      ),
    );
  }).pipe(
    Effect.provideService(AdoptPolicy, adopt),
    Effect.provide(overrideAlchemyContext),
    Effect.provide(state),
    Effect.provideService(AuthProviders, {}),
    Effect.provide(Layer.provideMerge(contextLayer, platformLayer)),
    Effect.provide(applicationLoggerLayer),
  );
  // typecast: all requirements are closed by the runtime layers.
  return Effect.scoped(base) as Effect.Effect<A, unknown, never>;
}

export function runApplicationAlchemyEffect<A>(
  effect: Effect.Effect<A, unknown, unknown>,
  options: ApplicationAlchemyRuntimeOptions,
): Promise<A> {
  return Effect.runPromise(applicationAlchemyRuntimeEffect(effect, options));
}

/**
 * @internal One host-owned execution scope for an admitted operation's awaited
 * steps. No lease/authority is acquired here: the API/executor owns that epoch,
 * pending frontier, authorization and complete desired graph. Scoped services
 * survive each step and retire before the enclosing operation can release its
 * authority. Long-lived application ownership must keep this callback alive;
 * this helper does not convert a finite method into a persistent controller.
 */
export async function withApplicationAlchemyRuntime<A>(
  use: (run: <T>(effect: Effect.Effect<T, unknown, unknown>) => Promise<T>) => Promise<A>,
  options: ApplicationAlchemyRuntimeOptions,
): Promise<A> {
  const callback: { failure?: { readonly cause: unknown } } = {};
  let bodyFailure: Cause.Cause<unknown> | undefined;
  let bodyExited = false;
  const body = Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const scope = yield* Effect.scope;
    let active = true;
    const pending = new Set<Promise<unknown>>();
    const run = <T>(effect: Effect.Effect<T, unknown, unknown>): Promise<T> => {
      if (!active) return Promise.reject(new Error('ALCHEMY_OPERATION_RUNTIME_RETIRED'));
      // typecast: the same pinned host service union closed by
      // typecast: applicationAlchemyRuntimeEffect is captured in this context;
      // typecast: Scope is explicitly supplied, not reacquired by each step.
      const executable = effect as Effect.Effect<T, unknown, never>;
      const result = Effect.runPromiseWith(context)(Scope.provide(executable, scope));
      pending.add(result);
      void result.then(() => { pending.delete(result); }, () => { pending.delete(result); });
      return result;
    };
    return yield* Effect.tryPromise({
      async try() {
        let outcome: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly cause: unknown };
        try { outcome = { ok: true, value: await use(run) }; }
        catch (cause) { outcome = { ok: false, cause }; }
        active = false;
        const unfinished = [...pending];
        if (unfinished.length) {
          // A forgotten await is a contract failure, not permission to disclose
          // success or release the epoch while an already-started step runs.
          // This joins terminal work; it adds no provider retry/cancellation.
          const settled = await Promise.allSettled(unfinished);
          const causes = outcome.ok ? [] : [outcome.cause];
          causes.push(new Error('ALCHEMY_OPERATION_RUNTIME_UNAWAITED_STEPS'));
          for (const result of settled) if (result.status === 'rejected'
            && !causes.some(cause => Object.is(cause, result.reason))) causes.push(result.reason);
          throw new AggregateError(causes, 'Alchemy operation left unfinished steps.', { cause: causes[0] });
        }
        if (!outcome.ok) throw outcome.cause;
        return outcome.value;
      },
      catch: cause => { callback.failure = { cause }; return cause; },
    });
  });
  const observedBody = body.pipe(Effect.onExit(exit => Effect.sync(() => {
    bodyExited = true;
    if (Exit.isFailure(exit)) bodyFailure = exit.cause;
  })));
  const result = await Effect.runPromiseExit(applicationAlchemyRuntimeEffect(observedBody, options));
  if (Exit.isSuccess(result)) {
    if (callback.failure) throw callback.failure.cause;
    return result.value;
  }
  // Scope retirement may add defects to the operation's original failure.
  // Effect's ordinary promise squash selects one cause; retain all of them at
  // this ownership boundary instead of silently dropping cleanup evidence.
  // The enclosing scoped runtime can replace its body's failure with a failing
  // finalizer. Capture the callback outcome before retirement as well as Exit.
  if (!bodyExited) throw applicationReaggregateFailure([], [], 'Alchemy operation runtime initialization failed.',
    applicationAlchemyFailureCauses(result.cause));
  const operation = callback.failure ? [callback.failure.cause] : [];
  if (bodyFailure) for (const cause of applicationAlchemyFailureCauses(bodyFailure)) {
    if (!operation.some(existing => Object.is(existing, cause))) operation.push(cause);
  }
  const retirement = applicationAlchemyFailureCauses(result.cause)
    .filter(cause => !operation.some(existing => Object.is(existing, cause)));
  throw applicationReaggregateFailure(operation, retirement, 'Alchemy operation runtime and retirement failed.');
}

/** @internal Preserve every observed failure, including falsy values and defects. */
export function applicationAlchemyRuntimeFailure(
  failure: Cause.Cause<unknown>, observed: readonly unknown[] = [], message = 'Alchemy application runtime failed.',
): unknown {
  const causes = [...observed];
  for (const reason of failure.reasons) {
    const cause = Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : reason;
    if (!causes.some(existing => Object.is(existing, cause))) causes.push(cause);
  }
  return applicationCombinedFailure(causes, [], message);
}

function applicationAlchemyFailureCauses(failure: Cause.Cause<unknown>): unknown[] {
  return failure.reasons.map(reason => Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : reason);
}
