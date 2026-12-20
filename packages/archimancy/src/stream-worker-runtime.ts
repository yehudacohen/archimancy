/** Focused generated durable stream-processor runtime. */

import { type ApplicationMutationInvocationOptions, snapshotApplicationMutationInvocationOptions } from '@archimancy/client';
import type { SchemaInput } from '@archimancy/sdk';
import {
  currentApplicationManagedEffects,
  emitApplicationManagedEvent,
} from './application-managed-effects-api.js';
import { runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import type { EventDefinition } from './dsl.js';

export {
  applicationCommandPrincipalValues,
  applicationRequestContextValues,
} from './command-principal.js';
export type {
  FunctionNativePostgresModelEditExecution,
  FunctionNativePostgresNestedOperation,
  FunctionNativePostgresTransactionExecution,
} from './model-command-postgres-runtime.js';
export {
  applicationPostgresModelReadClients,
  currentFunctionNativePostgresDatabase,
  currentFunctionNativePostgresTransaction,
  functionNativePostgresModelTransactionRuntime,
  executeFunctionNativePostgresTransaction,
  executePostgresModelCommand,
  assertCommandEffectAllowed,
  withApplicationNativeResultLookup,
} from './model-command-postgres-runtime.js';
export type {
  ApplicationNativeModelEditContext,
  ApplicationNativeModelTransactionRequest,
  ApplicationNativeModelTransactionRuntime,
} from './native-model-execution.js';
export {
  editApplicationNativeModelObject,
  createApplicationNativeModelHandle,
  findApplicationNativeModelObjects,
  findPageApplicationNativeModelObjects,
  getApplicationNativeModelObject,
  requireApplicationNativeModelObject,
  withApplicationNativeModelReadClients,
  withApplicationNativeModelReadOnlyPolicy,
  withApplicationNativeModelTransactionRuntime,
} from './native-model-execution.js';
export {
  applicationAdmittedContextDigest,
  applicationRelationalChangeScopes,
} from './relational-runtime.js';
export type {
  ApplicationStreamDeliveryAdmissionRequest,
  ApplicationStreamDeliveryAdmitter,
} from './stream-processor-runtime.js';
export { applicationStreamSubmittedInput, createPostgresApplicationStreamProcessorStore, runApplicationStreamBatchProcessor, runApplicationStreamProcessor } from './stream-processor-runtime.js';
export { ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL, createAdaptiveIdlePoller, subscribePostgresNotifyWakeup } from './idle-poll-backoff.js';
export { createPostgresApplicationCatalogStream, createPostgresApplicationStream, enforcePostgresApplicationStreamRetention } from './stream-runtime-postgres.js';
export type { ApplicationStreamProcessorGroupMember, ApplicationStreamProcessorHealth } from './stream-processor-group.js';
export { runApplicationStreamProcessorGroup, serveApplicationStreamProcessorHealth } from './stream-processor-group.js';

/**
 * Rehydrates an inferred event emitter inside the generated worker's single
 * managed-effect module graph. Generated code must not import the authoring
 * DSL to reconstruct a second effect-scope authority.
 */
export function createApplicationFunctionNativeEventHandle<
  TPayload extends object,
>(
  id: string,
  options: { readonly payload: SchemaInput<TPayload> },
): EventDefinition<TPayload> {
  const separator = id.lastIndexOf('.');
  if (separator < 1 || separator === id.length - 1) {
    throw new Error(
      `Function-native event ${JSON.stringify(id)} must use a versioned name such as event.name.v1.`,
    );
  }
  const name = id.slice(0, separator);
  const version = id.slice(separator + 1);
  let definition: EventDefinition<TPayload>;
  const emit = (payload: TPayload) =>
    emitApplicationManagedEvent(definition, payload);
  definition = Object.freeze({
    kind: 'archimancyEvent',
    id,
    name,
    version,
    payload: options.payload,
    emit,
  });
  return definition;
}

const conditionalFunctionNativeHandles = new WeakSet<object>();

/** Compiler-owned callable for a durable command staged by a lifecycle transaction. */
// typecast-boundary: the compiler binds each generated handle to the exact validated operation output schema represented by TOutput.
export function createApplicationFunctionNativeOperationHandle<
  TInput extends object,
  TOutput,
>(options: {
  readonly operation: {
    readonly apiVersion: 'archimancy.operation/v1alpha1';
    readonly kind: 'applicationOperation';
    readonly id: string;
    readonly model: string;
    readonly name: string;
    readonly operation: 'create' | 'update' | 'delete';
    readonly transport: 'command';
  };
  readonly command: { readonly id: string };
  readonly key: (input: TInput, context: undefined, messageId: string) => string;
  readonly idempotencyKey?: (
    input: TInput,
    context: undefined,
    messageId: string,
  ) => string;
}): (input: TInput, invocation?: ApplicationMutationInvocationOptions) => Promise<TOutput> {
  const derivedCommandId = `models.${options.operation.model}.${options.operation.name}.v1`;
  if (derivedCommandId !== options.command.id) {
    throw new Error(
      `Application operation ${options.operation.id} resolves ${derivedCommandId}, but the compiled lifecycle transaction declared ${options.command.id}.`,
    );
  }
  const invoke = (input: TInput, invocation?: ApplicationMutationInvocationOptions): Promise<TOutput> => {
    const metadata = snapshotApplicationMutationInvocationOptions(invocation);
    const effects = currentApplicationManagedEffects();
    if (!effects) {
      throw new Error(
        `Application operation ${options.operation.id} escaped its compiler-inferred lifecycle transaction.`,
      );
    }
    if (metadata?.expectedRevision !== undefined && effects.supportsRevisionPreconditions !== true) throw new Error('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    const invokeAtomic = effects.invokeAtomic;
    if (!invokeAtomic) {
      throw new Error(
        `Application operation ${options.operation.id} requires a compiler-owned atomic transaction envelope.`,
      );
    }
    return runApplicationTelemetryBoundary({
      kind: 'operation',
      identity: options.operation.id,
      definition: options.operation.id,
      relationship: 'synchronous',
    }, () => invokeAtomic(
      options.operation,
      input,
      (messageId) => ({
        targetKey: options.key(input, undefined, messageId),
        ...(metadata?.expectedRevision === undefined ? {} : { expectedRevision: metadata.expectedRevision }),
        ...(metadata?.idempotencyKey !== undefined
          ? { idempotencyKey: metadata.idempotencyKey }
          : options.idempotencyKey
          ? {
              idempotencyKey: options.idempotencyKey(
                input,
                undefined,
                messageId,
              ),
            }
          : {}),
      }),
    ) as Promise<TOutput>);
  };
  conditionalFunctionNativeHandles.add(invoke);
  return invoke;
}

/**
 * Keeps one function-native operation callable in both places application
 * authors naturally use it: as an ordinary queued durable command and inside
 * a compiler-owned PostgreSQL edit where it can join the active transaction.
 * The managed-effects scope is the authority; callers cannot select atomic
 * execution themselves.
 */
export function bindApplicationFunctionNativeOperationHandle<
  TInput extends object,
  TOutput,
>(
  atomic: (input: TInput, invocation?: ApplicationMutationInvocationOptions) => Promise<TOutput>,
  fallback: (input: TInput) => Promise<TOutput>,
  fallbackWithOptions?: (input: TInput, invocation: Readonly<ApplicationMutationInvocationOptions>) => Promise<TOutput>,
): (input: TInput, invocation?: ApplicationMutationInvocationOptions) => Promise<TOutput> {
  return (input, invocation) => {
    const metadata = snapshotApplicationMutationInvocationOptions(invocation);
    if (currentApplicationManagedEffects()) {
      if (metadata && !conditionalFunctionNativeHandles.has(atomic)) throw new Error('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
      return atomic(input, metadata);
    }
    if (metadata) {
      if (!fallbackWithOptions) throw new Error('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
      return fallbackWithOptions(input, metadata);
    }
    return fallback(input);
  };
}
