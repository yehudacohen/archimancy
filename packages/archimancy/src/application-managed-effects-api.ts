import type { ApplicationOperationContract } from '@archimancy/client';
import type { ApplicationCommandRoutingContext } from './application-models.js';

export interface ApplicationStagedEffectReference {
  readonly kind: 'applicationStagedEffect';
  readonly effect: 'event' | 'command' | 'workflowStart';
  readonly contract: string;
  readonly sequence: number;
}

export interface ApplicationStagedWorkflowStartInput {
  readonly kind: 'workflow' | 'task';
  readonly contract: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
  };
  readonly input: object;
  readonly idempotencyKey?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ApplicationStagedWorkflowStartReceipt {
  readonly kind: 'applicationStagedEffect';
  readonly effect: 'workflowStart';
  readonly contract: string;
  readonly sequence: number;
  readonly effectId: string;
  readonly idempotencyKey: string;
  readonly recordedAt: string;
}

export interface ApplicationManagedEffects {
  readonly commandId: string;
  /** Explicit implementation contract, not authority: route preconditions reach
   * the existing locked command kernel or durable command outbox unchanged. */
  readonly supportsRevisionPreconditions?: true;
  readonly routingContext: ApplicationCommandRoutingContext;
  emit(
    contract: { readonly id: string },
    payload: object,
  ): ApplicationStagedEffectReference;
  invoke(
    operation: ApplicationOperationContract,
    input: object,
    route: (messageId: string) => {
      readonly targetKey: import('./application-models.js').ApplicationCommandKey;
      readonly idempotencyKey?: string;
      readonly expectedRevision?: string;
    },
  ): ApplicationStagedEffectReference;
  /**
   * Stages a transactional workflow or task start in the surrounding actor
   * turn outbox so it commits atomically with actor state and dispatches after
   * commit with a deterministic idempotency key.
   */
  readonly stageWorkflowStart?: (
    request: ApplicationStagedWorkflowStartInput,
  ) => ApplicationStagedWorkflowStartReceipt;
  /**
   * Executes one compiler-proven operation in the active database transaction.
   * Only function-native transaction envelopes install this capability;
   * ordinary command handlers retain staged `context.send(...)` semantics.
   */
  readonly invokeAtomic?: (
    operation: ApplicationOperationContract,
    input: object,
    route: (messageId: string) => {
      readonly targetKey: import('./application-models.js').ApplicationCommandKey;
      readonly idempotencyKey?: string;
      readonly expectedRevision?: string;
    },
  ) => Promise<unknown>;
}

type ApplicationManagedEffectsResolver =
  () => ApplicationManagedEffects | undefined;

const resolverSymbol = Symbol.for(
  '@archimancy/application-managed-effects-resolver',
);

export function installApplicationManagedEffectsResolver(
  resolver: ApplicationManagedEffectsResolver,
): () => void {
  const previous = Reflect.get(globalThis, resolverSymbol);
  Reflect.set(globalThis, resolverSymbol, resolver);
  return () => {
    if (Reflect.get(globalThis, resolverSymbol) !== resolver) return;
    if (previous === undefined) Reflect.deleteProperty(globalThis, resolverSymbol);
    else Reflect.set(globalThis, resolverSymbol, previous);
  };
}

export function currentApplicationManagedEffects():
  | ApplicationManagedEffects
  | undefined {
  const resolver = Reflect.get(globalThis, resolverSymbol);
  return typeof resolver === 'function'
    // typecast: the private global symbol is written only by the installer above; the function check restores its resolver signature.
    ? (resolver as ApplicationManagedEffectsResolver)()
    : undefined;
}

export function emitApplicationManagedEvent(
  contract: { readonly id: string },
  payload: object,
): ApplicationStagedEffectReference {
  const effects = currentApplicationManagedEffects();
  if (!effects) {
    throw new Error(
      `Event ${contract.id} can be emitted only inside an Archimancy managed transaction.`,
    );
  }
  return effects.emit(contract, payload);
}

/**
 * Stages a transactional workflow or task start when running inside an actor
 * turn that provides a durable outbox boundary. Returns `undefined` outside
 * such a turn so ordinary callers dispatch directly through WorkflowEngine.
 */
export function stageApplicationManagedWorkflowStart(
  request: ApplicationStagedWorkflowStartInput,
): ApplicationStagedWorkflowStartReceipt | undefined {
  const effects = currentApplicationManagedEffects();
  if (!effects?.stageWorkflowStart) return undefined;
  return effects.stageWorkflowStart(request);
}

/**
 * A staged command deliberately looks promise-like to existing operation
 * callers, but cannot be observed before the surrounding transaction commits.
 */
export function stagedApplicationCommandResult<TOutput>(
  reference: ApplicationStagedEffectReference,
): Promise<TOutput> {
  // typecast: application operations are promise-shaped publicly; this thenable trap prevents observing an uncommitted staged result.
  return Object.freeze({
    ...reference,
    // biome-ignore lint/suspicious/noThenProperty: staged operations intentionally fail if application code attempts pre-commit observation through await/then.
    then(): never {
      throw new Error(
        `Staged ${reference.effect} ${reference.contract} cannot be awaited before commit.`,
      );
    },
  }) as unknown as Promise<TOutput>;
}
