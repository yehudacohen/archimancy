import { createApplicationParentRuntimeObserver, type ApplicationParentRuntimeObservation, type ApplicationParentRuntimePhase } from './application-parent-runtime-observation.js';
import { applicationReaggregateFailure, registerApplicationParentRuntimeFailureDiagnostic, registerApplicationParentRuntimeTerminalObservation } from './application-failure-diagnostics.js';
import * as Apply from 'alchemy/Apply';
import type { Input } from 'alchemy/Input';
import * as Plan from 'alchemy/Plan';
import { make as compileStack, type ProviderServices, Stack, type StackServices } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as Cause from 'effect/Cause';
import type { ConfigError } from 'effect/Config';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import { type ApplicationAlchemyRuntimeOptions, applicationAlchemyRuntimeFailure, withApplicationAlchemyRuntime } from './runtime.js';

interface ApplicationAlchemyApplyOptions {
  readonly force?: boolean;
  /** Native source update: commit the exact candidate after planning and before apply effects. */
  readonly beforeEffects?: (plan: Plan.Plan) => Promise<void>;
  /** Native source update may restore its serving declarations after a joined
   * refusal when the actual plan contains only the identified update. */
  readonly isJoinedRefusal?: (plan: Plan.Plan) => boolean;
  /** A failure the caller proves left the stack consistent (a host restart whose own new instance did not become
   * ready, which its provider already withdrew): it is returned, and later applies may run. Anything else still
   * requires recovery. */
  readonly isContainedFailure?: (failure: unknown) => boolean;
}

/** @internal Complete desired programs; never per-resource patches. */
export interface ApplicationAlchemyStackRuntime<R extends ProviderServices> {
  apply<A>(program: Effect.Effect<A, ConfigError, R | StackServices>, options?: ApplicationAlchemyApplyOptions): Promise<Input.Resolve<A>>;
  /** Delete the existing owned state through Alchemy even after an apply failed. */
  destroy(): Promise<void>;
  /** Passive numeric parent-loop and fixed stack-phase observation. */
  observation(): ApplicationParentRuntimeObservation;
}

/**
 * @internal One API-owned provider lifetime, with a fresh complete stack for
 * each apply. No lease is acquired here. The caller owns admission, pending
 * receipts and the enclosing epoch; concrete providers must fence each effect
 * and finalizer. This is not a public activation or retained-adoption path.
 */
export function withConfiguredApplicationAlchemyStack<A, R extends ProviderServices>(
  options: {
    readonly name: string;
    readonly stage: string;
    readonly providers: Layer.Layer<R, never, StackServices>;
    readonly runtime: ApplicationAlchemyRuntimeOptions;
    readonly assertCurrent: () => Promise<void>;
    /** Additional execution-attempt check; never replaces the lease guard.
     * Destroy keeps the original current lease and existing provider fences. */
    readonly assertExecutionCurrent?: () => Promise<void>;
    readonly force?: boolean;
  },
  use: (stack: ApplicationAlchemyStackRuntime<R>) => Promise<A>,
): Promise<A> {
  const { name, stage, providers, assertCurrent, force, assertExecutionCurrent } = options;
  const assertCanExecute = assertExecutionCurrent ? async () => {
    await assertCurrent(); await assertExecutionCurrent(); await assertCurrent();
  } : assertCurrent;
  const runtime = Object.freeze({ ...options.runtime });
  if (!name.trim() || !stage.trim()) return Promise.reject(new Error('ALCHEMY_APPLICATION_STACK_IDENTITY_REQUIRED'));
  const observation = createApplicationParentRuntimeObserver();
  const timed = <T, E, Requirements>(phase: ApplicationParentRuntimePhase, action: () => Effect.Effect<T, E, Requirements>) =>
    Effect.suspend(() => {
      const end = observation.phase(phase);
      return Effect.suspend(action).pipe(Effect.onExit(exit => Effect.sync(() => {
        end();
        if (exit._tag === 'Failure') {
          try { for (const reason of exit.cause.reasons) {
            const cause = Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : reason;
            registerApplicationParentRuntimeFailureDiagnostic(cause, observation.snapshot());
          } } catch { /* Diagnostics cannot replace the original Effect cause. */ }
        }
      })));
    });
  return observation.run(() => withApplicationAlchemyRuntime(async run => {
    // Build only the selected provider layer, not a compiled stack's services.
    // Its native LocalProvider registry and scoped dependencies belong to the
    // enclosing API lifetime; each later Stack still gets new resource/binding
    // registries. No global cache or copied supervisor state is introduced.
    const providerContext = await run(timed('provider-context', () => Effect.gen(function* () {
      yield* Effect.promise(assertCanExecute);
      const scope = yield* Effect.scope;
      const built = yield* Layer.buildWithMemoMap(providers, Layer.makeMemoMapUnsafe(), scope);
      yield* Effect.promise(assertCanExecute);
      return built;
    })).pipe(
      Effect.provideService(Stage, stage),
      Effect.provideService(Stack, { name, stage, resources: {}, bindings: {}, actions: {} }),
    ));
    const sharedProviders = Layer.succeedContext(providerContext);
    const serialization = Semaphore.makeUnsafe(1);
    let failure: { readonly cause: Cause.Cause<unknown> } | undefined;
    const stack: ApplicationAlchemyStackRuntime<R> = Object.freeze({
      observation: () => observation.snapshot(),
      destroy(): Promise<void> {
        return run(Semaphore.withPermits(serialization, 1)(Effect.gen(function* () {
          yield* timed('destroy-currentness-before', () => Effect.promise(assertCurrent));
          const compiled = yield* timed('destroy-compile', () => Effect.succeed({}).pipe(compileStack({ name, providers: sharedProviders, state: runtime.state })));
          yield* Effect.gen(function* () {
            const plan = yield* timed('destroy-plan', () => Plan.make(compiled));
            yield* timed('destroy-effects', () => Apply.apply(plan));
          }).pipe(Effect.provide(Layer.succeedContext(compiled.services)));
          yield* timed('destroy-currentness-after-effects', () => Effect.promise(assertCurrent));
        }).pipe(Effect.provideService(Stage, stage))));
      },
      apply<T>(program: Effect.Effect<T, ConfigError, R | StackServices>, options?: ApplicationAlchemyApplyOptions): Promise<Input.Resolve<T>> {
        const forceApply = options?.force ?? force;
        const beforeEffects = options?.beforeEffects;
        let failLifetime = beforeEffects === undefined;
        let planEnteringEffects: Plan.Plan | undefined;
        // Register the full queued action before its first await, retaining
        // the existing runtime's unawaited-step/retirement contract.
        return run(Semaphore.withPermits(serialization, 1)(Effect.gen(function* () {
          if (failure) return yield* Effect.die(new Error('ALCHEMY_APPLICATION_STACK_RECOVERY_REQUIRED'));
          yield* timed('apply-currentness-before', () => Effect.promise(assertCanExecute));
          const compiled = yield* timed('apply-compile', () => program.pipe(compileStack({ name, providers: sharedProviders, state: runtime.state })));
          yield* timed('apply-currentness-after-compile', () => Effect.promise(assertCanExecute));
          const output = yield* Effect.gen(function* () {
            const plan = yield* timed('apply-plan', () => Plan.make(compiled, forceApply === undefined ? {} : { force: forceApply }));
            if (beforeEffects) {
              yield* Effect.promise(assertCanExecute);
              yield* Effect.promise(() => beforeEffects(plan));
              failLifetime = true;
            }
            planEnteringEffects = plan;
            return yield* timed('apply-effects', () => Apply.apply(plan));
          }).pipe(Effect.provide(Layer.succeedContext(compiled.services)));
          yield* timed('apply-currentness-after-effects', () => Effect.promise(assertCanExecute));
          return output;
        }).pipe(
          Effect.provideService(Stage, stage),
          Effect.catchCause(cause => {
            if (failLifetime && !(planEnteringEffects && options?.isJoinedRefusal?.(planEnteringEffects))) {
              let contained = false;
              try { contained = options?.isContainedFailure?.(applicationAlchemyRuntimeFailure(cause)) === true; }
              catch { /* An unclassifiable failure is not contained. */ }
              if (!contained) failure ??= { cause };
            }
            return Effect.failCause(cause);
          }),
        )));
      },
    });
    let result: A;
    try { result = await use(stack); }
    catch (cause) {
      if (failure) {
        const original = applicationAlchemyRuntimeFailure(failure.cause);
        if (!Object.is(original, cause)) throw applicationReaggregateFailure([original, cause], [],
          'Application apply and controller failed.');
      }
      throw cause;
    }
    // A caller cannot turn a partial/unknown apply into success by swallowing
    // its exception. Recovery requires the owning observation/admission path.
    if (failure) throw applicationAlchemyRuntimeFailure(failure.cause);
    return result;
  }, runtime)).catch(cause => {
    observation.close();
    try { registerApplicationParentRuntimeTerminalObservation(cause, observation.snapshot()); }
    catch { /* Observation cannot replace the exact terminal cause. */ }
    throw cause;
  }).finally(() => observation.close());
}
