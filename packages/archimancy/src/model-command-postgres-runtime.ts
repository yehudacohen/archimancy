import { captureNativeAuthorityTransactionScope, copyNativeAuthorityScopeMetadata, withinNativeAuthorityTransaction, type ApplicationNativeAuthorityTransactionScope } from './native-authority-transaction-scope.js';
import { withFunctionNativePostgresParticipants } from './function-native-postgres-participants.js';
import { assertNoPublicCommandContextV2 } from './public-command-context.js';
import { enterNativeModelRecordingClock, nativeModelRecordingClockFirstFailure, nativeModelRecordingClockFor, type PendingModelChangeEntry, type PendingModelHistoryEntry } from './native-model-recording-clock.js';
import { encodeNativeIdentity, decodeNativeIdentity, nativeIdentityFromRow, nativeIdentityFields, nativeIdentityPredicate, nativeIdentityProjection, assertScalarNativeIdentity, assertNativeIdentityUnchanged, withNativeIdentitySubject } from './native-model-identity.js';
// typecast-file-boundary: PostgreSQL rows and schema-normalized command payloads are validated before restoring declaration-time model generics.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { type ApplicationMutationOperation, snapshotApplicationMutationInvocationOptions } from '@archimancy/client';
import { type ApplicationAuthorizationReceipt, type ApplicationRetryPolicy, type ApplicationTelemetryEnvelopeV1, canonicalJsonV1String, validateApplicationAuthorizationReceipt, type JsonObject, type JsonValue } from '@archimancy/core';
import { applicationBookkeepingInsertOnceSql, assertApplicationEventPayloadSize } from '@archimancy/operations';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { createApplicationCdnContext } from './application-cdn.js';
import { createApplicationExecutionContractError } from './application-execution-contract-error.js';
import { withApplicationManagedEffects } from './application-managed-effects.js';
import { registerApplicationModelOperationCheckpoint } from './application-model-operation-runtime.js';
import {
  isApplicationModelPolicyRejectedError,
} from './application-model-policy.js';
import {
  type ApplicationModelUpdatePatch,
  isApplicationModelClearIntent,
} from './application-model-update-contract.js';
// Not './application-models.js': that authoring module pulls TypeKro and the Kubernetes client into every runtime bundle.
import type { ApplicationModelCommandContext, ApplicationModelCommandHandler, ApplicationModelCommandInitializeContext, ApplicationModelCommandParticipantClient, ApplicationModelCommandTarget, ApplicationModelCreateInput, ApplicationModelFindPage, ApplicationModelFindPageOptions, ApplicationModelObject, ApplicationModelParticipantReadOptions, ApplicationModelPatch, ApplicationModelQueryOptions, ApplicationModelRef, ApplicationRuntimeModelContract } from './application-models.js';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import { applicationPublicStreamCommitScope } from './application-stream-commit.js';
import {
  captureApplicationTelemetryContext,
  runApplicationTelemetryBoundary,
} from './application-telemetry-runtime.js';
import { persistCommandAuthorizationAdmission, sameDurableCommandAuthorizationEvidence, ApplicationCommandAdmissionConflictError } from './command-authorization-admission.js';
import {
  applicationCommandPrincipal,
  applicationCommandTrustedContext,
} from './command-principal.js';
import { applicationCommandScope, applicationModelDeleteManyRowKeys, canonicalApplicationCommandKey } from './command-runtime-contract.js';
import type { ApplicationCommandObservation, ApplicationMessageEnvelope, ApplicationStateRevisionRef, CommandDefinition, EventDefinition } from './dsl.js';
import type {
  ApplicationNativeModelEditTarget,
  ApplicationNativeModelEditWriteScope,
  ApplicationNativeModelTransactionRequest,
  ApplicationNativeModelTransactionRuntime,
} from './native-model-execution.js';
import {
  currentApplicationNativeModelEditContext,
  readApplicationNativeModelEditWriteScope,
  withApplicationNativeModelClients,
  withApplicationNativeModelEditContext,
  withApplicationNativeModelLookupPolicy,
  bindApplicationNativeModelIdentity,
  validateNativeModelEditIdempotencyKey,
} from './native-model-execution.js';
import {
  applicationNativeModelMutableColumns,
  applyApplicationModelUpdatePatch,
} from './native-model-update.js';
import { applicationMigrationFactSource } from './postgres-migration-execution.js';
import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  applicationManagedModelDesiredDigest,
  applicationManagedModelIdentityKey,
} from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import type { ApplicationDatabaseClient } from './relational-runtime.js';
import { applicationRelationalChangeScopeDigest } from './relational-runtime.js';
import { appendApplicationModelChanges } from './model-change-log.js';
import { type ApplicationDatabaseRefusal, ApplicationDatabaseRefusedError, applicationDatabaseRefusal, isApplicationDatabaseRefusal, isStateDependentApplicationDatabaseRefusal } from './postgres-error-classification.js';

import {
  type ApplicationModelRowLock,
  applicationPostgresSqlModelReadClients,
  installCommandTrustedContexts,
  lockedModelObject,
  lockedModelObjects,
  managedModelDeletionPending,
  nativeRowToProperties,
  postgresModelAggregate,
  postgresModelCount,
  type PostgresModelRow as ModelRow,
  type PostgresNativeModelRow as NativeModelRow,
  prepareLockedModelObjects,
  qualifiedModelTable,
  quoteIdentifier,
  recordingTargetScope,
  requiredNativeRelationalContract,
  transactionModelFindPage,
} from './model-postgres-read-runtime.js';
export { installCommandTrustedContexts, normalizePostgresNativeModelValue } from './model-postgres-read-runtime.js';
export { canonicalApplicationCommandKey } from './command-runtime-contract.js';

export interface PostgresModelCommandMessage<TInput extends object> {
  readonly id: string;
  readonly input: TInput;
  readonly targetKey: string;
  readonly idempotencyKey: string;
  readonly tenant?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  /** Bounded producer carrier restored from the durable command envelope. */
  readonly telemetry?: ApplicationTelemetryEnvelopeV1;
  readonly attempt?: number;
  readonly recordedAt?: string;
  readonly expectedRevision?: string;
  /** Canonical admission receipt persisted with the durable inbox record. */
  readonly authorizationReceipt?: ApplicationAuthorizationReceipt;
  /** Trusted values admitted by the server boundary; never populated from public input fields. */
  readonly context?: {
    readonly values: Readonly<Record<string, JsonValue>>;
    readonly digest: string;
    readonly changeScopes?: Readonly<Record<string, string>>;
  };
}

export interface PostgresModelCommandExecution<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
> {
  readonly bindingId: string;
  /**
   * Framework-owned conventional mutation semantics. Custom commands and
   * function-native edits remain `custom`; generated model create operations
   * use this discriminator to reject an already-existing identity rather than
   * silently running their create policy against the retained row.
   */
  readonly operation?: 'create' | 'update' | 'delete' | 'custom';
  readonly command: { readonly name: string; readonly version: string };
  readonly errors?: readonly string[];
  readonly schemas?: {
    readonly input: JsonObject;
    readonly output: JsonObject;
    readonly errors: Readonly<Record<string, JsonObject>>;
    readonly events?: Readonly<Record<string, JsonObject>>;
    readonly commands?: Readonly<Record<string, JsonObject>>;
  };
  readonly model: ApplicationRuntimeModelContract;
  readonly models?: readonly ApplicationRuntimeModelContract[];
  /** Expose a read-only participant client for related rows of the owning model. */
  readonly selfRead?: boolean;
  /**
   * Anonymous intake (append-only) command: participants named in `readable`
   * are read-only, every other participant is create-only, the owning model is
   * never readable as a participant, and `update`/`send` are refused.
   */
  readonly appendOnly?: ApplicationAppendOnlyCommandContract;
  readonly historyModels?: readonly string[];
  /**
   * The declared models this transaction may mutate (`update` / `delete`), by name, from the compiled program. Its
   * reads of their rows are reads for edit, and the fences it takes on them are exclusive, so a read or a foreign-key
   * reference followed by an edit of the same row never upgrades a shared fence.
   */
  readonly editModels?: readonly string[];
  /**
   * The declared models this transaction may only create (`insert` / `create`, zero `update` or `delete`), by name.
   * Point reads (`get`) of existing rows issue a plain SELECT without taking an exclusive lock or FOR NO KEY UPDATE,
   * so concurrent readers of shared immutable rows do not serialize on a global mutex.
   */
  readonly createOnlyModels?: readonly string[];
  readonly retry?: ApplicationRetryPolicy;
  readonly message: PostgresModelCommandMessage<TInput>;
  readonly history?: boolean;
  readonly outbox?: readonly PostgresModelCommandEventDefinition[];
  /**
   * @internal Controls `archimancy_model_changes` granularity for native-relational
   * models: `'row'` (default) emits one row per mutated entity (required for
   * search index projections); `'invalidation'` coalesces multiple writes to the
   * same `(model, context_digest)` in one transaction into a single coarse
   * invalidation row sufficient for live-query invalidation; `'none'` skips
   * `archimancy_model_changes` writes completely when no search index or live
   * query gateway consumes the model.
   */
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  /**
   * @internal Compiler-identified auto-generated model lifecycle/completion
   * event IDs with no consumer in the compiled graph. Validated against
   * `outbox` as usual, but skipped before writing to `archimancy_event_outbox`
   * and `archimancy_public_stream_events`.
   */
  readonly suppressedEvents?: readonly string[];
  /**
   * Framework-owned committed event for one custom model mutation. Unlike
   * ordinary outbox events, this is emitted by the transaction kernel only
   * after the handler and pre-commit authorization have succeeded.
   */
  readonly completionEvent?: PostgresModelCommandEventDefinition;
  /** Native edit without a value/status change must not rewrite the target. */
  readonly preserveUnchangedTarget?: boolean;
  /** @internal Existing Model.edit opt-in; never taken from business input. */
  readonly protectedRecordingTime?: boolean;
  readonly commands?: readonly CommandDefinition<object, object, Readonly<Record<string, object>>>[];
  /** Compiler-proven same-authority operations callable by the handler. */
  readonly atomicOperations?: readonly FunctionNativePostgresNestedOperation[];
  /**
   * @internal A nested operation whose idempotency key derives from a delivery its
   * owner records: an enclosing durable model command (its inbox and result), or a
   * framework transaction that records the delivery itself (a feed page). The owner
   * replays or skips the whole delivery before any nested operation runs, and
   * serializes it, so this one takes no scope lock and writes no inbox or result of
   * its own. A declared rejection is still recorded.
   */
  readonly recordedByParent?: boolean;
  /**
   * When `false`, writes `model_snapshot = NULL` into `archimancy_command_results`
   * to avoid storing full row snapshots on high-churn internal commands. Idempotent
   * replay succeeds with `model_snapshot IS NULL` and omits `model`. Defaults to `true`.
   * Cannot be used on commands bound to migration backfill (`model_snapshot IS NOT NULL`).
   */
  readonly recordSnapshot?: boolean;
  readonly ordering?: 'serial' | 'concurrent';
  readonly missing?: 'reject' | 'initialize' | 'route' | 'allow';
  readonly missingRoute?: string;
  readonly initialize?: (input: TInput, targetKey: string, context: ApplicationModelCommandInitializeContext) => TSpec;
  readonly handler: ApplicationModelCommandHandler<TSpec, TStatus, TInput, TOutput>;
  /**
   * Canonical durable-authority checks inside the model transaction. Retained
   * replay crosses result-read before exposing any original payload; new
   * effects cross pre-commit after the handler produces its staged result.
   * This revalidates the admitted receipt; independently admitting a reader
   * without new-write authority is a separate first-record requirement.
   */
  /** Independent lookup authority; never persisted as the original writer receipt. */
  readonly resultReadAuthorizationReceipt?: ApplicationAuthorizationReceipt;
  readonly authorizeNewWrite?: (context: {
    readonly transaction: ApplicationPostgresTransactionSql;
  }) => Promise<ApplicationAuthorizationReceipt>;
  readonly revalidateAuthorization?: (
    receipt: ApplicationAuthorizationReceipt,
    boundary: 'pre-commit' | 'result-read',
    context: {
      readonly transaction: ApplicationPostgresTransactionSql;
      readonly trustedContextDigest: string;
    },
  ) => Promise<
    | { readonly allowed: true }
    | { readonly allowed: false; readonly code: string; readonly message: string }
  >;
  readonly databaseUrl?: string;
  /** Compiler-owned shared transaction for awaited operation composition. */
  readonly transaction?: ApplicationPostgresTransactionSql;
  /** @internal Captured generated binding to the existing canonical authority
   * transaction scope; NOT an authorizer or public-native compatibility proof. */
  readonly withinAuthorityTransaction?: ApplicationNativeAuthorityTransactionScope;
}

/**
 * Compiler-owned event delivery metadata. Domain handlers still receive the
 * ordinary EventDefinition; the generated processor attaches the partition
 * function declared by app.stream(...) before executing the transaction.
 */
export interface PostgresModelCommandEventDefinition
  extends EventDefinition<object> {
  readonly partition?: (payload: object) => string;
}

export interface PostgresModelCommandResultWithSnapshot<TSpec extends object, TStatus extends object, TOutput extends object> {
  readonly replayed: boolean;
  readonly observation: ApplicationCommandObservation;
  readonly output: TOutput;
  readonly model: ApplicationModelObject<TSpec, TStatus>;
  readonly deleted?: boolean;
  readonly events: readonly ApplicationMessageEnvelope<object>[];
}

export interface PostgresModelCommandResultWithoutSnapshot<TSpec extends object, TStatus extends object, TOutput extends object> {
  readonly replayed: boolean;
  readonly observation: ApplicationCommandObservation;
  readonly output: TOutput;
  readonly model?: ApplicationModelObject<TSpec, TStatus>;
  readonly deleted?: boolean;
  readonly events: readonly ApplicationMessageEnvelope<object>[];
}

export type PostgresModelCommandResult<
  TSpec extends object,
  TStatus extends object,
  TOutput extends object,
  TRecordSnapshot extends boolean = true,
> = TRecordSnapshot extends false
  ? PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>
  : PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>;

export interface FunctionNativePostgresModelEditExecution {
  /** Compiler-resolved consumed native CRUD events; separate from author-declared effects. */
  readonly lifecycleEvents?: {
    readonly consumedOnly?: boolean;
    readonly created?: PostgresModelCommandEventDefinition;
    readonly updated?: PostgresModelCommandEventDefinition;
    readonly deleted?: PostgresModelCommandEventDefinition;
  };
  /** @internal Coalesce or omit `archimancy_model_changes` when no consumer reads row identities. */
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  /** @internal Set `false` to skip storing `model_snapshot` on `Model.edit` (and `Model.insert` unless `insertRecordSnapshot` overrides it). */
  readonly recordSnapshot?: boolean;
  /** @internal Set `false` to skip storing `model_snapshot` on `Model.insert`. */
  readonly insertRecordSnapshot?: boolean;
  readonly bindingId: string;
  readonly model: ApplicationRuntimeModelContract;
  readonly models: readonly ApplicationRuntimeModelContract[];
  readonly outbox: readonly PostgresModelCommandEventDefinition[];
  readonly commands?: readonly CommandDefinition<object, object, Readonly<Record<string, object>>>[];
  readonly atomicOperations?: readonly FunctionNativePostgresNestedOperation[];
  readonly databaseUrl: string;
  readonly delivery: {
    readonly id: string;
    readonly idempotencyKey: string;
    /** Actual admitted trigger input; never reconstructed from the edit closure. */
    readonly input: JsonValue;
    readonly correlationId?: string;
    readonly causationId?: string;
    readonly recordedAt?: string;
    readonly attempt?: number;
    readonly context?: PostgresModelCommandMessage<object>['context'];
    readonly authorizationReceipt?: ApplicationAuthorizationReceipt;
  };
  readonly resultReadAuthorizationReceipt?: ApplicationAuthorizationReceipt;
  readonly authorizeNewWrite?: NonNullable<PostgresModelCommandExecution<object, object, object, object>['authorizeNewWrite']>;
  readonly revalidateAuthorization?: NonNullable<
    PostgresModelCommandExecution<object, object, object, object>[
      'revalidateAuthorization'
    ]
  >;
  /** @internal Captured generated binding to the existing canonical authority
   * transaction scope; NOT an authorizer or public-native compatibility proof. */
  readonly withinAuthorityTransaction?: ApplicationNativeAuthorityTransactionScope;
  /** An owning framework transaction the edit joins (a feed page), instead of its own begin. */
  readonly transaction?: ApplicationPostgresTransactionSql;
  /**
   * @internal The owning `transaction` records this delivery itself, in the same transaction, and never runs a
   * recorded one again: a feed records each item's handled identity, and a page, a resync completion or a retire
   * step commits with the cursor that moves past it. A write keyed by the delivery is then recorded by its owner
   * (`recordedByParent`); one with an explicit `idempotencyKey` keeps its own record.
   */
  readonly deliveryRecordedByOwner?: true;
  /**
   * Every model the trigger may write (`Model.edit`, `Model.insert`), by name, with its compiled native lifecycle
   * events. `model` is the primary one; an edit or insert of another listed model runs as that model's command.
   */
  readonly writeModels?: Readonly<Record<string, FunctionNativePostgresWriteModel>>;
  /**
   * The delete command of each model the trigger may delete (`Model.delete`, `Model.deleteMany`), by model name:
   * the model's own compiled delete operation, with its `beforeCommit`, deleted event and key.
   */
  readonly deleteOperations?: Readonly<Record<string, FunctionNativePostgresDeleteOperation>>;
}

export interface FunctionNativePostgresDeleteOperation {
  readonly operation: FunctionNativePostgresNestedOperation;
  /** The delete command's target key of one input: a row's key, or the deleteMany key of its rows. */
  readonly key: (input: object) => string;
}

export interface FunctionNativePostgresWriteModel {
  readonly lifecycleEvents?: FunctionNativePostgresModelEditExecution['lifecycleEvents'];
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  /** Set `false` to skip storing `model_snapshot` on `Model.edit` (and `Model.insert` unless `insertRecordSnapshot` overrides it). */
  readonly recordSnapshot?: boolean;
  /** Set `false` to skip storing `model_snapshot` on `Model.insert`. */
  readonly insertRecordSnapshot?: boolean;
  /** True when the compiled callback only inserts this model (zero `edit` or `delete` calls). */
  readonly createOnly?: boolean;
}

/**
 * The trigger-owned lowering of `Model.edit` and `Model.insert` for one managed callback (a route, a feed page, a
 * stream processor, a workflow task, an agent tool). `execution` is read at each call, so its delivery records the
 * call's time. Each edit or insert is a durable command of the trigger, or a nested one of its owning transaction.
 *
 * One runtime serves one invocation. A write without an explicit key is identified by the delivery, its target and
 * its call ordinal: the n-th default-keyed edit (or insert) of one row in this invocation, in call order. A second
 * edit of the same row is therefore its own command instead of a replay of the first, and a retried delivery, which
 * runs the callback again from the start, replays each write in the same order. A callback whose writes depend on
 * data its own earlier writes change passes an explicit key derived from the work instead.
 */
export function functionNativePostgresModelTransactionRuntime(
  execution: () => FunctionNativePostgresModelEditExecution,
): ApplicationNativeModelTransactionRuntime {
  const calls = new Map<string, number>();
  const nextCall = (scope: string): number => {
    const ordinal = (calls.get(scope) ?? 0) + 1;
    calls.set(scope, ordinal);
    return ordinal;
  };
  const runtime: ApplicationNativeModelTransactionRuntime = {
    edit: (request) => {
      const current = execution();
      if (request.idempotencyKey !== undefined) return executeFunctionNativePostgresModelEdit(current, request);
      const model = functionNativeWriteModel(current, request.model, 'edit').model;
      return executeFunctionNativePostgresModelEdit(current, request,
        nextCall(`edit\0${model.name}\0${functionNativeTargetKey(model, request.identity)}`));
    },
    insert: (request) => {
      const current = execution();
      return executeFunctionNativePostgresModelInsert(current, request,
        nextCall(`insert\0${request.model ?? current.model.name}\0${request.id}`));
    },
    delete: (request) => {
      const current = execution();
      const operation = functionNativeDeleteOperation(current, request.model);
      return executeFunctionNativePostgresModelDelete(current, request,
        nextCall(`delete\0${request.model}\0${operation.key(request.input)}`));
    },
  };
  return Object.freeze(runtime);
}

/** The key of the `ordinal`-th default-keyed write of one target in one delivery; the first keeps the delivery's key. */
function functionNativeCallIdempotencyKey(base: string, ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new Error('archimancy-function-native-call-ordinal-invalid');
  // U+001F cannot occur in an HTTP idempotency-key header, so `${key}\u001f2` never equals another delivery's key.
  return validateNativeModelEditIdempotencyKey(ordinal === 1 ? base : `${base}\u001f${ordinal}`);
}

function functionNativeTargetKey(model: ApplicationRuntimeModelContract, identity: unknown): string {
  const native = model.nativeRelational;
  return native?.identity.tuple
    ? withNativeIdentitySubject(model.name, 'edit', () => encodeNativeIdentity(native.identity, identity))
    : canonicalApplicationCommandKey(identity as import('./application-models.js').ApplicationCommandKey);
}

/** The model and lifecycle config of a write to `name`: the primary model, or another model the compiler inferred as written. */
function functionNativeWriteModel(
  execution: FunctionNativePostgresModelEditExecution,
  name: string,
  method: 'edit' | 'insert',
): {
  readonly model: ApplicationRuntimeModelContract;
  readonly lifecycleEvents?: FunctionNativePostgresModelEditExecution['lifecycleEvents'];
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  readonly recordSnapshot?: boolean;
  readonly insertRecordSnapshot?: boolean;
} {
  if (name === execution.model.name) {
    return {
      model: execution.model,
      lifecycleEvents: execution.lifecycleEvents,
      ...(execution.changeLogGranularity ? { changeLogGranularity: execution.changeLogGranularity } : {}),
      ...(execution.recordSnapshot !== undefined ? { recordSnapshot: execution.recordSnapshot } : {}),
      ...(execution.insertRecordSnapshot !== undefined ? { insertRecordSnapshot: execution.insertRecordSnapshot } : {}),
    };
  }
  const write = execution.writeModels && Object.hasOwn(execution.writeModels, name) ? execution.writeModels[name] : undefined;
  const model = write ? execution.models.find(candidate => candidate.name === name) : undefined;
  if (!write || !model) {
    throw new Error(
      `archimancy-function-native-model-mismatch: Trigger ${execution.bindingId} inferred ${execution.model.name}, but runtime code attempted ${name}.${method}(...).`,
    );
  }
  return {
    model,
    lifecycleEvents: write.lifecycleEvents,
    ...(write.changeLogGranularity ? { changeLogGranularity: write.changeLogGranularity } : {}),
    ...(write.recordSnapshot !== undefined ? { recordSnapshot: write.recordSnapshot } : {}),
    ...(write.insertRecordSnapshot !== undefined ? { insertRecordSnapshot: write.insertRecordSnapshot } : {}),
  };
}

/** The execution of a write to `name`: the primary model, or another model the compiler inferred as written. */
function functionNativeWriteExecution(
  execution: FunctionNativePostgresModelEditExecution,
  name: string,
  method: 'edit' | 'insert',
  authorityScope: ApplicationNativeAuthorityTransactionScope | undefined,
): FunctionNativePostgresModelEditExecution {
  if (name === execution.model.name) return execution;
  const { model, lifecycleEvents, changeLogGranularity, recordSnapshot, insertRecordSnapshot } = functionNativeWriteModel(execution, name, method);
  return Object.assign(
    copyNativeAuthorityScopeMetadata(execution, authorityScope, ['lifecycleEvents', 'changeLogGranularity', 'recordSnapshot', 'insertRecordSnapshot']),
    {
      model,
      ...(lifecycleEvents ? { lifecycleEvents } : {}),
      ...(changeLogGranularity ? { changeLogGranularity } : {}),
      ...(recordSnapshot !== undefined ? { recordSnapshot } : {}),
      ...(insertRecordSnapshot !== undefined ? { insertRecordSnapshot } : {}),
    },
  );
}

/**
 * Partitions a managed callback's written models into:
 * - `editModels`: models the callback may mutate (`edit` / `update` / `delete` / `custom`), whose reads take
 *   exclusive edit locks so read-then-edit never upgrades a shared fence.
 * - `createOnlyModels`: models the callback may only create (`insert` / `create`, zero `update` or `delete`), whose
 *   point reads (`get`) issue a plain SELECT so concurrent readers of shared immutable rows do not serialize.
 */
function functionNativeModelWriteScopes(
  execution: FunctionNativePostgresModelEditExecution,
  primaryMutated: boolean,
  scoped?: ApplicationNativeModelEditWriteScope,
): { readonly editModels: readonly string[]; readonly createOnlyModels: readonly string[] } {
  const mutated = new Set<string>();
  const handlerMutated = new Set<string>();
  const created = new Set<string>();
  if (primaryMutated) {
    mutated.add(execution.model.name);
    handlerMutated.add(execution.model.name);
  } else {
    created.add(execution.model.name);
  }
  for (const [name, writeModel] of Object.entries(execution.writeModels ?? {})) {
    if (writeModel.createOnly === true) {
      created.add(name);
    } else {
      handlerMutated.add(name);
    }
  }
  for (const operation of execution.atomicOperations ?? []) {
    if (operation.operation === 'create') {
      created.add(operation.model.name);
    } else {
      handlerMutated.add(operation.model.name);
    }
  }
  for (const { operation } of Object.values(execution.deleteOperations ?? {})) {
    handlerMutated.add(operation.model.name);
  }
  if (scoped) {
    for (const name of scoped.editModels) {
      mutated.add(name);
    }
    for (const name of scoped.createOnlyModels ?? []) {
      if (handlerMutated.has(name)) {
        // Promote to exclusive edit lock to avoid a share -> exclusive upgrade deadlock when
        // this callback inserts a model that is also mutated elsewhere in the enclosing handler.
        mutated.add(name);
      } else {
        created.add(name);
      }
    }
  } else {
    for (const name of handlerMutated) {
      mutated.add(name);
    }
  }
  // Scoping may only downgrade exclusive locks to share locks for reads inside this callback;
  // never promote a model mutated elsewhere in the enclosing handler into createOnlyModels (no lock).
  const createOnlyModels = [...created].filter((name) => !mutated.has(name) && !handlerMutated.has(name)).sort();
  return {
    editModels: [...mutated].sort(),
    createOnlyModels,
  };
}

export interface FunctionNativePostgresNestedOperation {
  readonly operationId: string;
  readonly bindingId: string;
  readonly operation: 'create' | 'update' | 'delete' | 'custom';
  readonly command: { readonly name: string; readonly version: string };
  readonly errors: readonly string[];
  readonly schemas: NonNullable<PostgresModelCommandExecution<object, object, object, object>['schemas']>;
  readonly model: ApplicationRuntimeModelContract;
  readonly models: readonly ApplicationRuntimeModelContract[];
  readonly selfRead: boolean;
  readonly appendOnly?: ApplicationAppendOnlyCommandContract;
  readonly historyModels: readonly string[];
  readonly retry: ApplicationRetryPolicy;
  readonly history: boolean;
  readonly outbox: readonly PostgresModelCommandEventDefinition[];
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  readonly suppressedEvents?: readonly string[];
  readonly completionEvent?: PostgresModelCommandEventDefinition;
  readonly commands: readonly CommandDefinition<object, object, Readonly<Record<string, object>>>[];
  readonly ordering: 'serial' | 'concurrent';
  readonly missing?: 'reject' | 'initialize' | 'route' | 'allow';
  readonly missingRoute?: string;
  readonly initialize?: (input: object, targetKey: string, context: ApplicationModelCommandInitializeContext) => object;
  readonly handler: ApplicationModelCommandHandler<object, object, object, object>;
  readonly revalidateAuthorization?: PostgresModelCommandExecution<object, object, object, object>['revalidateAuthorization'];
  /** @internal Captured generated binding to the existing canonical authority
   * transaction scope; NOT an authorizer or public-native compatibility proof. */
  readonly withinAuthorityTransaction?: ApplicationNativeAuthorityTransactionScope;
}

export interface FunctionNativePostgresTransactionExecution {
  readonly bindingId: string;
  readonly databaseUrl: string;
  readonly connectionModel: ApplicationRuntimeModelContract;
  readonly operations: readonly FunctionNativePostgresNestedOperation[];
  /** Compiler-proven events that may be staged by the enclosing callback. */
  readonly outbox?: readonly PostgresModelCommandEventDefinition[];
  readonly delivery: FunctionNativePostgresModelEditExecution['delivery'];
  readonly retry?: ApplicationRetryPolicy;
  /** @internal Captured generated binding to the existing canonical authority
   * transaction scope; NOT an authorizer or public-native compatibility proof. */
  readonly withinAuthorityTransaction?: ApplicationNativeAuthorityTransactionScope;
}

interface FunctionNativeModelEditResult {
  readonly returned: boolean;
  readonly value?: JsonValue;
}

export interface PostgresModelCommandTerminalFailureExecution<TInput extends object = object> {
  readonly bindingId: string;
  readonly command: { readonly name: string; readonly version: string };
  readonly model: ApplicationRuntimeModelContract;
  readonly message: PostgresModelCommandMessage<TInput>;
  readonly databaseUrl?: string;
  /** Focused runtime/test injection; generated workers use databaseUrl. */
  readonly sql?: ApplicationPostgresSql;
  /** @internal Captured generated binding to the existing canonical authority
   * transaction scope; NOT an authorizer or public-native compatibility proof. */
  readonly withinAuthorityTransaction?: ApplicationNativeAuthorityTransactionScope;
}

export type ApplicationCommandTerminalFailure =
  | { readonly code: 'processing_failed' | 'authorization_denied'; readonly attempts: number }
  /** The database refused the command deterministically; see postgres-error-classification. */
  | { readonly code: 'database_refused'; readonly attempts: number; readonly refusal: ApplicationDatabaseRefusal };

interface CommandResultRow {
  readonly input: unknown;
  readonly output: unknown;
  readonly error: unknown;
  readonly model_revision: string;
  readonly target_key: string;
  readonly model_snapshot: unknown;
  readonly model_deleted: boolean;
  readonly original_authorization_receipt?: unknown;
}

export class DurableCommandRejectedError extends Error {
  readonly code = 'archimancy-command-rejected';
  constructor(
    readonly rejection: { readonly name: string; readonly payload: object },
    readonly replayed: boolean,
    readonly observation: ApplicationCommandObservation,
  ) {
    const candidate = Reflect.get(rejection.payload, 'message');
    const policyMessage = typeof candidate === 'string' && candidate.length > 0
      ? `: ${candidate.slice(0, 512)}`
      : '';
    super(
      `archimancy-command-rejected: ${observation.target.model}/${observation.target.key}: ${rejection.name}${policyMessage}`,
    );
    this.name = 'DurableCommandRejectedError';
  }
}

class CommandRejectionSignal {
  constructor(readonly rejection: { readonly name: string; readonly payload: object }) {}
}

interface RejectedCommandOutcome {
  readonly rejected: true;
  readonly rejection: { readonly name: string; readonly payload: object };
  readonly replayed: boolean;
  readonly revision: string;
  readonly stateRevision?: ApplicationStateRevisionRef;
  readonly targetKey?: string;
}

interface EmittedEvent {
  readonly definition: PostgresModelCommandEventDefinition;
  readonly payload: object;
  /** An explicit partition from `emit(..., { partitionKey })`; it wins over the contract's own. */
  readonly partitionKey?: string;
  readonly recovered?: NonNullable<ReturnType<typeof applicationMigrationFactSource>>;
}

/** Project the ONE new precondition by descriptor, preserving accessor and
 * explicit-undefined refusal without reading arbitrary route/authority fields. */
function commandInvocationRevision(value: object): string | undefined {
  const field = Object.getOwnPropertyDescriptor(value, 'expectedRevision');
  if (!field) {
    if ('expectedRevision' in value) throw new TypeError('APPLICATION_MUTATION_INVOCATION_OPTIONS_INVALID');
    return undefined;
  }
  return snapshotApplicationMutationInvocationOptions(Object.defineProperty({}, 'expectedRevision', field))?.expectedRevision;
}

interface EmittedCommand {
  readonly definition: CommandDefinition<object, object, Readonly<Record<string, object>>>;
  readonly payload: object;
  readonly targetKey: string;
  readonly idempotencyKey: string;
  readonly expectedRevision?: string;
}

const commandConnections = new Map<string, Promise<ApplicationPostgresSql>>();
const commandEffectBoundary = new AsyncLocalStorage<boolean>();
interface NativeResultLookupScope {
  readonly writerAllowed: () => boolean;
  readonly pending: Set<Promise<void>>;
  readonly results: Set<string>;
  active: boolean;
  writerCompleted: boolean;
  failure: Readonly<{ error: unknown }> | undefined;
}
const commandLookupPolicy = new AsyncLocalStorage<NativeResultLookupScope>();
const issuedNativeLookupErrors = new WeakMap<object, NativeResultLookupScope>();
function resultLookupDenied(): Error {
  return Object.assign(new Error('archimancy-command-result-read-denied: authorization_denied'), { code: 'archimancy-command-result-read-denied' });
}
function assertResultLookupCurrent(scope: NativeResultLookupScope): void {
  if (!scope.active || scope.failure !== undefined) throw resultLookupDenied();
}
function resultLookupSignature(value: unknown): string {
  const wire = durableFunctionNativeModelEditResult(value);
  return wire.returned ? 'json:' + canonicalJsonV1String(wire.value ?? null) : 'undefined';
}
// Only source-issued kernel/lookup errors receive provenance. Freezing their
// own data prevents a caller catching then replacing a retained payload/message.
function issueNativeLookupError<T extends Error>(error: T): T {
  const scope = commandLookupPolicy.getStore();
  if (!scope || !scope.active || scope.failure !== undefined) return error;
  const seen = new Set<object>();
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const field of Object.values(Object.getOwnPropertyDescriptors(value))) if ('value' in field) freeze(field.value);
    Object.freeze(value);
  };
  freeze(error); issuedNativeLookupErrors.set(error, scope); return error;
}
function noteNativeLookupDenial(error: Error): void {
  const scope = commandLookupPolicy.getStore();
  if (scope) { issueNativeLookupError(error); scope.failure ??= { error }; }
}

/** Compiler-owned continuation. A reader can expose only an issued original
 * JSON result (or its unchanged source-issued rejection). Caller booleans,
 * plain returns and caught denials cannot mint completion. */
export async function withApplicationNativeResultLookup<TResult>(writerAllowed: () => boolean, run: () => TResult | Promise<TResult>): Promise<TResult> {
  installCommandEffectGuards();
  const scope: NativeResultLookupScope = { writerAllowed, pending: new Set(), results: new Set(), active: true, writerCompleted: false, failure: undefined };
  return commandLookupPolicy.run(scope, async () => {
    let completion: { readonly returned: true; readonly value: TResult } | { readonly returned: false; readonly error: unknown };
    try {
      completion = { returned: true, value: await withApplicationNativeModelLookupPolicy(
        () => scope.active && scope.failure === undefined && writerAllowed(), run, noteNativeLookupDenial) };
    } catch (error) { completion = { returned: false, error }; }
    // Closing the authored callback also closes entry to its continuation.
    // Accepted, unawaited kernel operations must join, never escape the return.
    const incomplete = scope.pending.size > 0;
    scope.active = false;
    await Promise.all([...scope.pending]);
    if (incomplete) throw resultLookupDenied();
    if (!completion.returned) {
      const failure = completion.error;
      if (scope.failure === undefined && scope.writerCompleted && writerAllowed()) throw failure;
      if (failure && typeof failure === 'object' && issuedNativeLookupErrors.get(failure) === scope
        && (scope.failure === undefined || scope.failure.error === failure)) throw failure;
      throw resultLookupDenied();
    }
    if (scope.failure !== undefined) throw resultLookupDenied();
    if (scope.writerCompleted && writerAllowed()) return completion.value;
    let signature: string;
    try { signature = resultLookupSignature(completion.value); } catch { throw resultLookupDenied(); }
    if (!scope.results.has(signature)) throw resultLookupDenied();
    return completion.value;
  });
}
function trackNativeLookupOperation<TResult>(scope: NativeResultLookupScope, run: () => Promise<TResult>): Promise<TResult> {
  try { assertResultLookupCurrent(scope); }
  catch (error) { return Promise.reject(error); }
  const returned = Promise.resolve().then(() => { assertResultLookupCurrent(scope); return run(); })
    .catch(error => { scope.failure ??= { error }; throw error; });
  const completed = returned.finally(() => { scope.pending.delete(joined); });
  const joined: Promise<void> = completed.then(() => {}, () => {});
  scope.pending.add(joined); return completed;
}

interface FunctionNativePostgresTransactionContext {
  readonly transaction: ApplicationPostgresTransactionSql;
  /** Undefined denotes a composition frame, not an unprotected edit. */
  readonly protectedRecordingTime?: boolean;
  readonly database?: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>;
  readonly transactionAttempt: number;
}

const functionNativePostgresTransaction =
  new AsyncLocalStorage<FunctionNativePostgresTransactionContext>();
interface FunctionNativeStagedModelRead {
  readonly model: string;
  readonly identity: string;
  readonly transaction: ApplicationPostgresTransactionSql;
  active(): boolean;
  read(): ApplicationModelObject<object, object>;
}
const functionNativeStagedModelReads =
  new AsyncLocalStorage<readonly FunctionNativeStagedModelRead[]>();
let commandEffectGuardsInstalled = false;

/**
 * Returns the transaction currently executing a compiler-inferred callback.
 * Generated application views use this to read their own staged model
 * operations instead of opening an inconsistent sibling connection.
 */
export function currentFunctionNativePostgresTransaction():
  | ApplicationPostgresTransactionSql
  | undefined {
  return functionNativePostgresTransaction.getStore()?.transaction;
}

/** Returns the Drizzle transaction paired with the current inferred callback. */
export function currentFunctionNativePostgresDatabase():
  | ApplicationDatabaseClient<Readonly<Record<string, unknown>>>
  | undefined {
  return functionNativePostgresTransaction.getStore()?.database;
}

export async function closePostgresModelCommandRuntime(): Promise<void> {
  const clients = [...commandConnections.values()];
  commandConnections.clear();
  await Promise.all(clients.map(async (client) => (await client).end({ timeout: 1 })));
}

/**
 * Records the redacted terminal result of an exhausted command delivery. The
 * handler transaction has already rolled back, so this deliberately writes
 * only the inbox/result pair required to end durable progress polling.
 */
export async function recordPostgresModelCommandTerminalFailure<TInput extends object>(
  execution: PostgresModelCommandTerminalFailureExecution<TInput>,
  failure: ApplicationCommandTerminalFailure,
): Promise<void> {
  assertNoPublicCommandContextV2(execution.message.context?.values);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  if (!Number.isSafeInteger(failure.attempts) || failure.attempts < 1) {
    throw new Error('archimancy-command-terminal-failure-attempts-invalid: attempts must be a positive safe integer.');
  }
  if (failure.code === 'database_refused' && !isApplicationDatabaseRefusal(failure.refusal)) {
    throw new Error('archimancy-command-terminal-failure-refusal-invalid: a database refusal must carry a known reason and identifier-shaped names.');
  }
  const sql = execution.sql ?? await postgresCommandDatabase(execution.model, execution.databaseUrl);
  const scope = commandScope(execution);
  const revision = commandDeterministicId(scope, 'terminal-failure');
  await sql.begin(transaction => withinNativeAuthorityTransaction(authorityScope, transaction, async () => {
    await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scope]);
    const existing = await transaction.unsafe('SELECT scope FROM archimancy_command_results WHERE scope = $1 LIMIT 1', [scope]);
    if (existing.length > 0) return;
    await persistCommandAuthorizationAdmission(transaction, execution.bindingId, execution.command, execution.message, scope, { model: execution.model.name, targetKey: execution.message.targetKey, idempotencyKey: execution.message.idempotencyKey });
    await transaction.unsafe(
      'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, authorization_receipt) SELECT $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::jsonb, $8::jsonb WHERE NOT EXISTS (SELECT 1 FROM archimancy_command_inbox WHERE scope = $1::text)',
      [scope, execution.bindingId, execution.model.name, execution.message.targetKey, execution.message.idempotencyKey, execution.message.id, postgresJson(transaction, execution.message.input), execution.message.authorizationReceipt ? postgresJson(transaction, execution.message.authorizationReceipt) : null],
    );
    await transaction.unsafe(
      'INSERT INTO archimancy_command_results (scope, output, error, model_revision) VALUES ($1, NULL, $2::jsonb, $3)',
      [scope, postgresJson(transaction, { name: 'internalFailure', payload: failure }), revision],
    );
  }));
}

export function executePostgresModelCommand<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput> & { readonly recordSnapshot: false },
): Promise<PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>>;
export function executePostgresModelCommand<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput> & { readonly recordSnapshot?: true },
): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>>;
export function executePostgresModelCommand<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>,
): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>>;
export async function executePostgresModelCommand<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>> {
  assertNoPublicCommandContextV2(execution.message.context?.values);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  const capturedAtomicScopes = new Map<FunctionNativePostgresNestedOperation, ApplicationNativeAuthorityTransactionScope | undefined>(
    (execution.atomicOperations ?? []).map(nested => [nested, captureNativeAuthorityTransactionScope(nested)]),
  );
  installCommandEffectGuards();
  if (execution.resultReadAuthorizationReceipt
    && (execution.resultReadAuthorizationReceipt.authorizationUse !== 'result-read'
      || validateApplicationAuthorizationReceipt(execution.resultReadAuthorizationReceipt).length)) {
    throw Object.assign(new Error('archimancy-command-result-read-denied'), { code: 'archimancy-command-result-read-denied' });
  }
  validateJsonMessageSchema(execution.schemas?.input, execution.message.input, `${execution.command.name}.${execution.command.version}.input`);
  const deleteManyIdentities: unknown = execution.operation === 'delete' ? Reflect.get(execution.message.input, 'identities') : undefined;
  if (Array.isArray(deleteManyIdentities)) return executePostgresModelDeleteMany(execution, deleteManyIdentities, authorityScope);
  const sql = execution.transaction
    ? undefined
    : await postgresCommandDatabase(execution.model, execution.databaseUrl);
  const scope = commandScope(execution);
  const envelopeRecordedAt = execution.message.recordedAt ?? new Date().toISOString();
  const execute = (retryAttempt = 1) => {
    const transactionAttempt = execution.transaction
      ? functionNativePostgresTransaction.getStore()?.transactionAttempt ?? 1
      : retryAttempt;
    const run = async (
      transaction: ApplicationPostgresTransactionSql,
    ): Promise<
      | PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>
      | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>
      | RejectedCommandOutcome
    > => withinNativeAuthorityTransaction(authorityScope, transaction, async () => {
    const inheritedRecordingTime = functionNativePostgresTransaction.getStore()?.protectedRecordingTime;
    if (execution.protectedRecordingTime === true && inheritedRecordingTime === false) {
      throw new Error('archimancy-recording-clock-protected-boundary-required');
    }
    const protectedRecordingTime = inheritedRecordingTime === true || execution.protectedRecordingTime === true;
    execution = { ...copyNativeAuthorityScopeMetadata(execution, authorityScope), protectedRecordingTime };
    const recording = enterNativeModelRecordingClock(transaction, transactionAttempt);
    let recordedAt = envelopeRecordedAt;
    try {
    const runCommand = async (): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput> | RejectedCommandOutcome> => {
    recording.clock.assertBusiness();
    if (!execution.recordedByParent) await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scope]);
    await installCommandTrustedContexts(
      transaction,
      [execution.model, ...(execution.models ?? [])],
      execution.message.context,
    );
    const readRetainedResult = async (): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput> | RejectedCommandOutcome | undefined> => {
    const completedRows = await transaction.unsafe('SELECT result.output, result.error, result.model_revision, result.model_snapshot, result.model_deleted, inbox.target_key, inbox.input, inbox.authorization_receipt AS original_authorization_receipt FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.scope = $1 LIMIT 1', [scope]);
    // typecast: the fixed projection comes from an Archimancy-owned command-results migration.
    const completed = completedRows[0] as CommandResultRow | undefined;
    if (completed) {
      const receipt = execution.resultReadAuthorizationReceipt ?? execution.message.authorizationReceipt;
      if (receipt) {
        if (!execution.revalidateAuthorization) {
          throw new Error(`archimancy-authorization-revalidator-missing: Binding ${execution.bindingId} cannot expose a protected retained result without a result-read revalidator.`);
        }
        const authorization = await execution.revalidateAuthorization(
          receipt,
          'result-read',
          {
            transaction,
            trustedContextDigest: execution.message.context?.digest
              ?? receipt.trustedContextDigest,
          },
        );
        if (!authorization.allowed) {
          // Do not persist a new rejection over the original result or expose
          // its payload through a thrown durable rejection. The owning SQL
          // transaction rolls back any provisional admission update.
          throw Object.assign(new Error(`archimancy-command-result-read-denied: ${authorization.code}`), {
            code: 'archimancy-command-result-read-denied',
            authorizationCode: authorization.code,
          });
        }
      }
      if (execution.resultReadAuthorizationReceipt
        && !sameOriginalResultReader(completed.original_authorization_receipt, execution.resultReadAuthorizationReceipt)) {
        throw Object.assign(new Error('archimancy-command-result-read-denied'), { code: 'archimancy-command-result-read-denied' });
      }
      if (!execution.resultReadAuthorizationReceipt && execution.message.authorizationReceipt
        && !sameDurableCommandAuthorizationEvidence(completed.original_authorization_receipt, execution.message.authorizationReceipt)) {
        throw new ApplicationCommandAdmissionConflictError('archimancy-command-admission-conflict');
      }
      // The operation UUID identifies an attempt, not its business input.
      // Compare against the original inbox before exposing any retained result,
      // including a rejected result. Never substitute current model state for
      // the snapshot committed by that original operation.
      if (!sameFunctionNativeSubmittedInput(completed.input, execution.message.input)) {
        throw issueNativeLookupError(new Error('archimancy-command-input-conflict: This operation identity was already recorded with different input.'));
      }
      if (completed.error) {
        return { rejected: true, rejection: durableRejection(completed.error), replayed: true, revision: completed.model_revision, targetKey: completed.target_key };
      }
      if (execution.recordSnapshot === false && completed.model_snapshot === null) {
        return {
          replayed: true,
          observation: commandObservation(execution, 'completed', true, completed.model_revision, !completed.model_deleted, undefined, completed.target_key),
          // typecast: durable output was validated against this binding's versioned output schema before it was committed.
          output: completed.output as TOutput,
          ...(completed.model_deleted ? { deleted: true } : {}),
          events: [],
        };
      }
      const original = durableModelSnapshot<TSpec, TStatus>(completed.model_snapshot, completed.target_key, completed.model_revision);
      if (!original) {
        throw new Error('archimancy-command-result-snapshot-missing: The original durable result snapshot is unavailable; current state cannot stand in for it.');
      }
      if (execution.model.nativeRelational?.identity.tuple
        && encodeNativeIdentity(execution.model.nativeRelational.identity, nativeIdentityFromRow(execution.model.nativeRelational.identity, original.spec)) !== completed.target_key) {
        throw new Error('archimancy-command-result-snapshot-identity-mismatch');
      }
      // typecast: durable output is schema-bound to TOutput by the command binding that owns this scope.
      return {
        replayed: true,
        observation: commandObservation(execution, 'completed', true, completed.model_revision, true, undefined, completed.target_key),
        // typecast: durable output was validated against this binding's versioned output schema before it was committed.
        output: completed.output as TOutput,
        model: original,
        ...(completed.model_deleted ? { deleted: true } : {}),
        events: [],
      };
    }

    return undefined;
    };
    const retained = execution.recordedByParent ? undefined : await readRetainedResult();
    if (retained !== undefined) return retained;
    const serial = (execution.ordering ?? 'serial') === 'serial';
    let effectiveTargetKey = execution.message.targetKey;
    if (serial) await lockCommandTarget(transaction, execution.model, effectiveTargetKey, undefined, 'exclusive', `${execution.command.name} (its target)`);
    // The advisory target fence above serializes absence; it is not a product
    // row. This row lock locks the chosen public primary row. A delete takes it
    // FOR UPDATE; any other write keeps the row's key, so it takes FOR NO KEY UPDATE
    // and child rows may still check their foreign keys against it.
    const primaryRowLock: ApplicationModelRowLock = !serial ? false : execution.operation === 'delete' ? true : 'no-key-update';
    let protectedPrimary = await lockedModelObject<TSpec, TStatus>(transaction, execution.model, effectiveTargetKey, primaryRowLock);
    if (!protectedPrimary && execution.missingRoute) {
      effectiveTargetKey = execution.missingRoute;
      if (serial) await lockCommandTarget(transaction, execution.model, effectiveTargetKey, undefined, 'exclusive', `${execution.command.name} (its target)`);
      protectedPrimary = await lockedModelObject<TSpec, TStatus>(transaction, execution.model, effectiveTargetKey, primaryRowLock);
    }
    // These fences may have waited. Recheck the same framework durable result,
    // with the same reader/owner/input proofs, before admitting any new writer.
    const afterBusinessLocks = execution.recordedByParent ? undefined : await readRetainedResult();
    if (afterBusinessLocks !== undefined) return afterBusinessLocks;
    if (execution.resultReadAuthorizationReceipt) {
      if (!execution.revalidateAuthorization) throw new Error('archimancy-authorization-revalidator-missing');
      const reader = await execution.revalidateAuthorization(execution.resultReadAuthorizationReceipt, 'result-read', {
        transaction,
        trustedContextDigest: execution.message.context?.digest ?? execution.resultReadAuthorizationReceipt.trustedContextDigest,
      });
      if (!reader.allowed) throw Object.assign(new Error(`archimancy-command-result-read-denied: ${reader.code}`), {
        code: 'archimancy-command-result-read-denied', authorizationCode: reader.code,
      });
      if (!execution.authorizeNewWrite) throw new Error('archimancy-command-writer-authorization-required');
      const receipt = await execution.authorizeNewWrite({ transaction });
      if (receipt.authorizationUse === 'result-read'
        || !sameOriginalResultReader(receipt, execution.resultReadAuthorizationReceipt)) throw new Error('archimancy-command-writer-authorization-required');
      execution = { ...copyNativeAuthorityScopeMetadata(execution, authorityScope), message: { ...execution.message, authorizationReceipt: receipt } };
    }
    await persistCommandAuthorizationAdmission(transaction, execution.bindingId, execution.command, execution.message, scope, { model: execution.model.name, targetKey: execution.message.targetKey, idempotencyKey: execution.message.idempotencyKey });

    return await runPostgresModelTelemetryBoundary(      execution,
      transactionAttempt,
      async (): Promise<
        | PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>
        | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>
        | RejectedCommandOutcome
      > => {
        const modelTelemetry = captureApplicationTelemetryContext();
    const needsHandlerSavepoint =
      (execution.errors !== undefined && execution.errors.length > 0)
      || execution.message.authorizationReceipt !== undefined;
    const handlerSavepoint = needsHandlerSavepoint ? recording.clock.checkpoint() : undefined;
    if (needsHandlerSavepoint) {
      await transaction.unsafe('SAVEPOINT archimancy_command_handler');
    }
    const releaseHandlerSavepoint = async () => {
      if (!needsHandlerSavepoint || !handlerSavepoint) return;
      await transaction.unsafe('RELEASE SAVEPOINT archimancy_command_handler');
      recording.clock.release(handlerSavepoint);
    };
    // A rejection is durable only while the attempt is usable. When an operation inside the handler already
    // failed and poisoned the attempt, that first failure (not the clock's refusal) is what the caller gets.
    const rollbackHandlerSavepoint = async () => {
      if (!needsHandlerSavepoint || !handlerSavepoint) return;
      await transaction.unsafe('ROLLBACK TO SAVEPOINT archimancy_command_handler');
      try {
        recording.clock.rollback(handlerSavepoint);
      } catch (refusal) {
        const first = nativeModelRecordingClockFirstFailure(refusal);
        throw first === undefined ? refusal : first;
      }
      await transaction.unsafe('RELEASE SAVEPOINT archimancy_command_handler');
    };
    let initializedTarget = false;
    let targetAbsent = false;
    let before = protectedPrimary;
    const effectiveExecution = effectiveTargetKey === execution.message.targetKey
      ? execution
      : { ...copyNativeAuthorityScopeMetadata(execution, authorityScope), message: { ...execution.message, targetKey: effectiveTargetKey } };
    const principal = applicationCommandPrincipal(execution.message.context);
    const initializeContext: ApplicationModelCommandInitializeContext = Object.freeze({
      commandId: execution.message.id,
      ...(execution.message.correlationId ? { correlationId: execution.message.correlationId } : {}),
      ...(execution.message.causationId ? { causationId: execution.message.causationId } : {}),
      attempt: execution.message.attempt ?? 1,
      now: envelopeRecordedAt,
      ...(principal ? { principal } : {}),
      trustedContext: applicationCommandTrustedContext(execution.message.context),
      id: (idScope = 'default') => commandDeterministicId(scope, `init:${idScope}`),
    });
    if (before && execution.operation === 'create') {
      const rejection = {
        name: 'targetExists',
        payload: {
          model: execution.model.name,
          targetKey: effectiveTargetKey,
        },
      };
      const revision =
        before.revision ??
        commandDeterministicId(scope, 'rejected-existing-target');
      await recordCommandRejection(
        transaction,
        effectiveExecution,
        scope,
        rejection,
        revision,
      );
      await releaseHandlerSavepoint();
      return {
        rejected: true,
        rejection,
        replayed: false,
        revision,
        targetKey: effectiveTargetKey,
        ...(before.revision
          ? {
              stateRevision: modelStateRevision(
                execution.model.name,
                effectiveTargetKey,
                before.revision,
              ),
            }
          : {}),
      };
    }
    if (execution.message.expectedRevision && before?.revision !== execution.message.expectedRevision) {
      const revision = before?.revision ?? commandDeterministicId(scope, 'rejected-missing-target-revision');
      const rejection = {
        name: 'revisionConflict',
        payload: { expectedRevision: execution.message.expectedRevision, actualRevision: before?.revision ?? null },
      };
      await recordCommandRejection(transaction, effectiveExecution, scope, rejection, revision);
      await releaseHandlerSavepoint();
      return {
        rejected: true,
        rejection,
        replayed: false,
        revision,
        targetKey: effectiveTargetKey,
        ...(before?.revision ? { stateRevision: modelStateRevision(execution.model.name, effectiveTargetKey, before.revision) } : {}),
      };
    }
    if (!before) {
      if (execution.missing === 'allow') {
        targetAbsent = true;
      } else if (!execution.initialize) {
        const rejection = { name: 'targetMissing', payload: { model: execution.model.name, targetKey: effectiveTargetKey } };
        await recordCommandRejection(transaction, effectiveExecution, scope, rejection, commandDeterministicId(scope, 'rejected-missing-target'));
        await releaseHandlerSavepoint();
        return { rejected: true, rejection, replayed: false, revision: commandDeterministicId(scope, 'rejected-missing-target'), targetKey: effectiveTargetKey };
      } else {
        before = {
          id: effectiveTargetKey,
          // The relational access column is framework-owned. Hydrate it from the
          // server-admitted context before the initial INSERT so PostgreSQL RLS
          // can validate the row that the policy callback is about to refine.
          // Waiting for beforeCommit to patch this field is too late: the
          // initializer itself must cross WITH CHECK first.
          spec: modelSpecAtTrustedAccess(
            execution.model,
            execution.initialize(execution.message.input, effectiveTargetKey, initializeContext),
            execution.message.context,
          ),
          revision: commandDeterministicId(scope, 'initial-revision'),
        };
        initializedTarget = true;
        await assertManagedModelCreationAllowed(
          transaction,
          execution.model,
          effectiveTargetKey,
        );
        // A target hidden by RLS must conflict without reading its private state.
        // Only the declared identity constraint is ignored; other failures propagate.
        recording.clock.beforeMutation(protectedRecordingTime);
        const initialized = await insertModelObject(transaction, execution.model, before, !serial || execution.operation === 'create', execution);
        if (execution.operation === 'create' && initialized.length === 0) {
          const revision = commandDeterministicId(scope, 'rejected-existing-target');
          const rejection = { name: 'targetExists', payload: { model: execution.model.name, targetKey: effectiveTargetKey } };
          await recordCommandRejection(transaction, effectiveExecution, scope, rejection, revision);
          await releaseHandlerSavepoint();
          return { rejected: true, rejection, replayed: false, revision, targetKey: effectiveTargetKey };
        }
        if (!serial && initialized.length === 0) throw concurrentCommandModification();
        if (execution.model.storageShape === 'native-relational' && initialized[0] && typeof initialized[0] === 'object') {
          before = { ...before, spec: nativeRowToProperties(execution.model, initialized[0] as NativeModelRow) as TSpec };
        }
      }
    }
    if (!before && !targetAbsent) throw new Error(`archimancy-command-target-unresolved: Model ${execution.model.name}/${effectiveTargetKey} was not loaded or initialized.`);

    let stagedSpec: TSpec | undefined = before?.spec;
    let stagedStatus: TStatus | undefined = before?.status;
    let patchedAbsentTarget = false;
    const clearedSpecProperties = new Set<string>();
    let deleteTarget = false;
    if (!execution.recordedByParent) await transaction.unsafe(
      'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, authorization_receipt) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)',
      [scope, execution.bindingId, execution.model.name, effectiveTargetKey, execution.message.idempotencyKey, execution.message.id, postgresJson(transaction, execution.message.input), execution.message.authorizationReceipt ? postgresJson(transaction, execution.message.authorizationReceipt) : null],
    );
    const emitted: EmittedEvent[] = [];
    const allowedEvents = new Set((execution.outbox ?? []).map((definition) => definition.id));
    const suppressedEvents = new Set(execution.suppressedEvents ?? []);
    const allowedCommands = new Map((execution.commands ?? []).map((definition) => [definition.id, definition]));
    const atomicOperations = new Map(
      (execution.atomicOperations ?? []).map((operation) => [
        operation.operationId,
        operation,
      ]),
    );
    let atomicOperationSequence = 0;
    const emittedCommands: EmittedCommand[] = [];
    // typecast: when `missing === 'allow'` and the row does not exist yet, `target.value` is intentionally `undefined`.
    const targetSeed: ApplicationModelObject<TSpec, TStatus> = before ?? { id: effectiveTargetKey, spec: undefined as unknown as TSpec };
    const target = commandTarget<TSpec, TStatus>(targetSeed, (patch) => {
      recording.clock.beforeMutation(protectedRecordingTime);
      if (patch.spec) {
        if (targetAbsent && !patchedAbsentTarget) {
          // typecast: patching an absent target under `missing: 'allow'` supplies its initial spec.
          stagedSpec = modelSpecAtTrustedAccess(
            execution.model,
            patch.spec as unknown as TSpec,
            execution.message.context,
          );
          patchedAbsentTarget = true;
        } else {
          stagedSpec = applyApplicationModelUpdatePatch(
            execution.model,
            stagedSpec as TSpec,
            patch.spec,
            clearedSpecProperties,
          );
        }
      }
      if (patch.status) {
        // typecast: model patch keys are constrained to Partial<TStatus>; merging them preserves the status contract.
        stagedStatus = { ...(stagedStatus ?? {}), ...patch.status } as TStatus;
      }
    }, () => stagedSpec as TSpec, () => stagedStatus, () => { recording.clock.beforeMutation(protectedRecordingTime); deleteTarget = true; });
    const updateTarget: ApplicationModelCommandContext<Readonly<Record<string, object>>>['update'] = async <TValue extends object>(model: ApplicationModelCommandTarget<TValue, object>, patch: ApplicationModelUpdatePatch<TValue>, options?: { readonly ifRevision?: string }) => {
      if (model.id !== target.id) throw new Error('archimancy-command-update-target-invalid: context.update() may only mutate the locked command target; declare other models as transaction participants.');
      if (targetAbsent && !patchedAbsentTarget) {
        throw new Error('archimancy-command-update-target-missing: context.update() requires an existing target; call target.patch({ spec }) to initialize an absent target.');
      }
      if (options?.ifRevision && options.ifRevision !== before?.revision) {
        throw new CommandRejectionSignal({ name: 'revisionConflict', payload: { expectedRevision: options.ifRevision, actualRevision: before?.revision ?? null } });
      }
      const currentSpec = stagedSpec as TSpec;
      const changed = Object.entries(patch).some(([field, value]) =>
        isApplicationModelClearIntent(value)
        || !Object.is(Reflect.get(currentSpec, field), value),
      );
      if (changed) {
        recording.clock.beforeMutation(protectedRecordingTime);
        stagedSpec = applyApplicationModelUpdatePatch(
          execution.model,
          currentSpec,
          // typecast: the single locked target identity above proves TValue is
          // this handler's TSpec; the public generic only preserves the model
          // relationship at the call site.
          patch as unknown as ApplicationModelUpdatePatch<TSpec>,
          clearedSpecProperties,
        );
      }
      // typecast: model identity was checked against the single locked target and the patch's TValue shape is the same handler-bound model value.
      return { value: { identity: model.identity, value: stagedSpec as unknown as TValue, ...(model.revision ? { revision: model.revision } : {}) }, changed };
    };
    let participantClientsActive = true;
    const participantClients = appendOnlyParticipantClients(commandParticipantClients(
      transaction,
      { ...effectiveExecution, protectedRecordingTime },
      scope,
      () => participantClientsActive,
    ), execution.appendOnly, execution.model.name);
    if (principal?.kind === 'anonymous' && !execution.appendOnly) {
      throw new Error(`archimancy-anonymous-intake-undeclared: Binding ${execution.bindingId} is not an append-only anonymous intake command.`);
    }
    const recoveryFact = applicationMigrationFactSource(transaction, execution.message.id, execution.bindingId);
    const context: ApplicationModelCommandContext<Readonly<Record<string, object>>> = {
      commandId: execution.message.id,
      ...(execution.message.correlationId ? { correlationId: execution.message.correlationId } : {}),
      ...(execution.message.causationId ? { causationId: execution.message.causationId } : {}),
      attempt: execution.message.attempt ?? 1,
      now: envelopeRecordedAt,
      ...(principal ? { principal } : {}),
      trustedContext: applicationCommandTrustedContext(execution.message.context),
      cdn: createApplicationCdnContext(),
      models: participantClients,
      update: execution.appendOnly ? () => { throw appendOnlyRefusal(execution.model.name, 'update'); } : updateTarget,
      id: (idScope = 'default') => commandDeterministicId(scope, `handler:${idScope}`),
      ...(recoveryFact ? { recoverySource: recoveryFact.capability } : {}),
      recoverFact(event, payload, source) {
        if (!recoveryFact || source !== recoveryFact.capability
          || applicationMigrationFactSource(transaction, execution.message.id, execution.bindingId) !== recoveryFact) {
          throw new Error('archimancy-recovery-source-required: Historical adoption requires the current owning migration source.');
        }
        if (!allowedEvents.has(event.id) || event.id !== recoveryFact.eventId) throw new Error('archimancy-recovery-event-undeclared');
        const definition = execution.outbox?.find(candidate => candidate.id === event.id);
        if (!definition || definition.name !== event.name || definition.version !== event.version) {
          throw new Error('archimancy-recovery-event-contract-mismatch');
        }
        if (!execution.schemas?.events?.[event.id]) throw new Error('archimancy-recovery-event-schema-required');
        if (emitted.some(item => item.recovered)) throw new Error('archimancy-recovery-fact-duplicate');
        validateJsonMessageSchema(execution.schemas?.events?.[definition.id], payload, `${definition.name}.${definition.version}.payload`);
        recording.clock.beforeMutation(protectedRecordingTime);
        emitted.push({ definition, payload: structuredClone(payload), recovered: recoveryFact });
      },
      emit(event, payload, options) {
        if (!allowedEvents.has(event.id)) {
          throw new Error(`archimancy-command-undeclared-outbox: Handler ${execution.bindingId} emitted ${event.id}, but it is not declared in transaction.outbox.`);
        }
        validateJsonMessageSchema(execution.schemas?.events?.[event.id], payload, `${event.name}.${event.version}.payload`);
        if (suppressedEvents.has(event.id)) return;
        // typecast: the event and payload retain their generic relationship at the public emit call and are erased only for durable outbox storage.
        recording.clock.beforeMutation(protectedRecordingTime);
        emitted.push({
          definition: event as PostgresModelCommandEventDefinition,
          payload,
          ...(options?.partitionKey === undefined ? {} : { partitionKey: options.partitionKey }),
        });
      },
      send(command: unknown, payload: object, options: { readonly targetKey: import('./application-models.js').ApplicationCommandKey; readonly idempotencyKey?: string; readonly expectedRevision?: string }) {
        if (execution.appendOnly) throw appendOnlyRefusal(execution.model.name, 'send');
        const expectedRevision = commandInvocationRevision(options);
        const commandId = applicationOutboxCommandId(command);
        const declared = allowedCommands.get(commandId);
        if (!declared) throw new Error(`archimancy-command-undeclared-command-outbox: Handler ${execution.bindingId} sent ${commandId}, but it is not declared in transaction.commands.`);
        validateJsonMessageSchema(execution.schemas?.commands?.[commandId], payload, `${declared.name}.${declared.version}.input`);
        const targetKey = canonicalApplicationCommandKey(options.targetKey);
        recording.clock.beforeMutation(protectedRecordingTime);
        emittedCommands.push({ definition: declared, payload, targetKey, idempotencyKey: options.idempotencyKey ?? commandDeterministicId(scope, `command-idempotency:${emittedCommands.length}:${commandId}`), ...(expectedRevision === undefined ? {} : { expectedRevision }) });
      },
      reject(name, payload) {
        if (!execution.errors?.includes(name)) {
          throw new Error(`archimancy-command-undeclared-error: Handler ${execution.bindingId} rejected with ${name}, but the command does not declare that durable error.`);
        }
        validateJsonMessageSchema(execution.schemas?.errors[name], payload, `${execution.command.name}.${execution.command.version}.errors.${name}`);
        throw new CommandRejectionSignal({ name, payload });
      },
    };
    registerApplicationModelOperationCheckpoint(context, {
      async begin() {
        const emittedStart = emitted.length;
        const emittedCommandsStart = emittedCommands.length;
        const clockCheckpoint = recording.clock.checkpoint();
        await transaction.unsafe('SAVEPOINT archimancy_model_operation');
        return {
          async release() {
            await transaction.unsafe('RELEASE SAVEPOINT archimancy_model_operation');
            recording.clock.release(clockCheckpoint);
          },
          async rollback() {
            emitted.length = emittedStart;
            emittedCommands.length = emittedCommandsStart;
            await transaction.unsafe('ROLLBACK TO SAVEPOINT archimancy_model_operation');
            try {
              recording.clock.rollback(clockCheckpoint);
            } catch (refusal) {
              const first = nativeModelRecordingClockFirstFailure(refusal);
              throw first === undefined ? refusal : first;
            }
            await transaction.unsafe('RELEASE SAVEPOINT archimancy_model_operation');
          },
        };
      },
    });
    const nativeEditContext = Object.freeze({
      commandId: context.commandId,
      attempt: context.attempt,
      now: context.now,
      protectedRecordingTime,
      idempotencyKey: execution.message.idempotencyKey,
      id: context.id,
      recordingTime: async () => {
        assertParticipantClientActive(() => participantClientsActive, execution.model.name);
        if (functionNativePostgresTransaction.getStore()?.transaction !== transaction) throw new Error('archimancy-recording-clock-transaction-mismatch');
        if ([execution.model, ...(execution.models ?? [])].some(model => model.managed !== undefined)) {
          const unqualified = new Error('archimancy-recording-clock-managed-lifecycle-unqualified');
          recording.clock.invalidate(unqualified);
          throw unqualified;
        }
        const value = await recording.clock.capture(() => assertParticipantClientActive(() => participantClientsActive, execution.model.name));
        recordedAt = value; return value;
      },
    });
    let stagedReadActive = true;
    const stagedRead: FunctionNativeStagedModelRead = Object.freeze({
      model: execution.model.name,
      identity: effectiveTargetKey,
      transaction,
      active: () => stagedReadActive && stagedSpec !== undefined,
      read: () => ({
        id: effectiveTargetKey,
        spec: structuredClone(stagedSpec ?? {}),
        ...(stagedStatus === undefined ? {} : { status: structuredClone(stagedStatus) }),
        revision: before?.revision ?? commandDeterministicId(scope, 'staged-parent'),
      }),
    });
    const inheritedStagedReads = functionNativeStagedModelReads.getStore() ?? [];
    const invokeManagedHandler = () => functionNativeStagedModelReads.run(
      Object.freeze([...inheritedStagedReads, stagedRead]),
      async () => {
        try {
          return await withApplicationManagedEffects({
              supportsRevisionPreconditions: true,
              commandId: execution.message.id,
              routingContext: {
                ...(principal ? { principal } : {}),
                trustedContext: applicationCommandTrustedContext(
                  execution.message.context,
                ),
              },
              emit(contract, payload) {
                const event = contract as EventDefinition<object>;
                const sequence = emitted.length;
                context.emit(event, payload);
                return {
                  kind: 'applicationStagedEffect',
                  effect: 'event',
                  contract: event.id,
                  sequence,
                };
              },
              invoke(operation, input, route) {
                const sequence = emittedCommands.length;
                const messageId = commandDeterministicId(
                  scope,
                  `staged-command:${sequence}:${operation.id}`,
                );
                const delivery = route(messageId);
                context.send(
                  // typecast: the ambient runtime carries the already-validated
                  // operation contract; context.send only inspects that contract.
                  { operation } as unknown as ApplicationMutationOperation<
                    object,
                    unknown
                  >,
                  input,
                  {
                    targetKey: delivery.targetKey,
                    ...(delivery.expectedRevision === undefined ? {} : { expectedRevision: delivery.expectedRevision }),
                    ...(delivery.idempotencyKey
                      ? { idempotencyKey: delivery.idempotencyKey }
                      : {}),
                  },
                );
                return {
                  kind: 'applicationStagedEffect',
                  effect: 'command',
                  contract: operation.id,
                  sequence,
                };
              },
              ...(atomicOperations.size > 0
                ? {
                    async invokeAtomic(operation, input, route) {
                      const nested = atomicOperations.get(operation.id)
                        ?? atomicModelOperation(atomicOperations, operation);
                      if (!nested) {
                        throw new Error(
                          `archimancy-function-native-operation-undeclared: Transaction ${execution.bindingId} attempted ${operation.id}, but the compiler did not prove that dependency.`,
                        );
                      }
                      if (
                        nested.model.connectionEnvName
                        !== execution.model.connectionEnvName
                      ) {
                        throw new Error(
                          `archimancy-function-native-cross-authority: Operation ${operation.id} uses ${nested.model.connectionEnvName}, while transaction ${execution.bindingId} uses ${execution.model.connectionEnvName}. Use a workflow or a post-commit event handler across database authorities.`,
                        );
                      }
                      recording.clock.beforeMutation(protectedRecordingTime);
                      const sequence = atomicOperationSequence;
                      atomicOperationSequence += 1;
                      const messageId = commandDeterministicId(
                        scope,
                        `atomic-command:${sequence}:${nested.operationId}`,
                      );
                      const delivery = route(messageId);
                      const expectedRevision = commandInvocationRevision(delivery);
                      const nestedTargetKey = canonicalApplicationCommandKey(
                        delivery.targetKey,
                      );
                      if (
                        nested.model.name === execution.model.name
                        && nestedTargetKey === effectiveTargetKey
                      ) {
                        throw new Error(
                          `archimancy-function-native-reentrant-target: Transaction ${execution.bindingId} cannot invoke ${operation.id} against its own locked target ${execution.model.name}/${effectiveTargetKey}. Mutate the current edit target directly.`,
                        );
                      }
                      if (!capturedAtomicScopes.has(nested)) throw new Error('NATIVE_AUTHORITY_TRANSACTION_SCOPE_INVALID');
                      // Retain the original named Get (including inherited or
                      // nonenumerable accessors) BEFORE the rest-copy. Only the
                      // already-captured scope slot is never read from source.
                      const revalidateAuthorization = nested.revalidateAuthorization;
                      const nestedExecution = copyNativeAuthorityScopeMetadata(nested, capturedAtomicScopes.get(nested), ['revalidateAuthorization']);
                      const nestedResult = await executePostgresModelCommand({
                        ...nestedExecution,
                        ...(revalidateAuthorization
                          ? { revalidateAuthorization }
                          : {}),
                        message: {
                          id: messageId,
                          input,
                          targetKey: nestedTargetKey,
                          ...(expectedRevision === undefined ? {} : { expectedRevision }),
                          idempotencyKey:
                            delivery.idempotencyKey
                            ?? commandDeterministicId(
                              scope,
                              `atomic-idempotency:${sequence}:${nested.operationId}`,
                            ),
                          correlationId:
                            execution.message.correlationId
                            ?? execution.message.id,
                          causationId: execution.message.id,
                          recordedAt,
                          ...(execution.message.context
                            ? { context: execution.message.context }
                            : {}),
                        },
                        // An operation keyed by this command alone is replayed only through it.
                        ...(delivery.idempotencyKey === undefined ? { recordedByParent: true } : {}),
                        transaction,
                      });
                      return nestedResult.output;
                    },
                  }
                : {}),
          }, () => execution.handler(target, execution.message.input, context));
        } finally {
          stagedReadActive = false;
          participantClientsActive = false;
        }
      },
    );
    let output: TOutput;
    try {
      const transactionDatabase = transaction.database as
        | ApplicationDatabaseClient<Readonly<Record<string, unknown>>>
        | undefined;
      output = await functionNativePostgresTransaction.run(
        {
          transaction,
          transactionAttempt,
          protectedRecordingTime,
          ...(transactionDatabase ? { database: transactionDatabase } : {}),
        },
        () => commandEffectBoundary.run(
          true,
          () => withApplicationNativeModelClients(
            participantClients,
            () => withApplicationNativeModelEditContext(
              nativeEditContext,
              invokeManagedHandler,
            ),
          ),
        ),
      );
      recording.clock.assertSettled();
      if (stagedSpec !== undefined) {
        assertScopedNativeIdentityAtCommit(
          execution.model,
          effectiveTargetKey,
          before?.spec ?? stagedSpec,
          stagedSpec,
          execution.message.input,
          execution.message.context,
          execution.operation,
        );
      }
      validateJsonMessageSchema(execution.schemas?.output, output, `${execution.command.name}.${execution.command.version}.output`);
    } catch (error) {
      if (
        isApplicationModelPolicyRejectedError(error)
        && isRetryablePostgresTransactionError(error.policyCause)
      ) {
        throw error.policyCause;
      }
      const rejection = error instanceof CommandRejectionSignal
        ? error.rejection
        : isApplicationModelPolicyRejectedError(error)
          ? error.rejection
          : undefined;
      if (!rejection) throw error;
      if (!execution.errors?.includes(rejection.name)) {
        throw new Error(
          `archimancy-command-undeclared-error: Handler ${execution.bindingId} rejected with ${rejection.name}, but the command does not declare that durable error.`,
        );
      }
      validateJsonMessageSchema(
        execution.schemas?.errors[rejection.name],
        rejection.payload,
        `${execution.command.name}.${execution.command.version}.errors.${rejection.name}`,
      );
      // A declared rejection is a durable result, but it must not commit any model,
      // transition, history, or outbox side effects attempted by the handler.
      await rollbackHandlerSavepoint();
      // The inbox insert happened after this savepoint and was rolled back with the
      // handler's model/participant/outbox effects. Recreate it before recording the
      // FK-backed durable rejection result.
      await recordCommandRejection(transaction, effectiveExecution, scope, rejection, before?.revision ?? commandDeterministicId(scope, 'rejected'));
      return {
        rejected: true,
        rejection,
        replayed: false,
        revision: before?.revision ?? commandDeterministicId(scope, 'rejected'),
        targetKey: effectiveTargetKey,
        ...(before?.revision ? { stateRevision: modelStateRevision(execution.model.name, effectiveTargetKey, before.revision) } : {}),
      };
    }
    if (execution.message.authorizationReceipt) {
      if (!execution.revalidateAuthorization) {
        throw new Error(`archimancy-authorization-revalidator-missing: Binding ${execution.bindingId} received a protected durable command without a pre-commit revalidator.`);
      }
      const authorization = await execution.revalidateAuthorization(
        execution.message.authorizationReceipt,
        'pre-commit',
        {
          transaction,
          trustedContextDigest: execution.message.context?.digest
            ?? execution.message.authorizationReceipt.trustedContextDigest,
        },
      );
      if (!authorization.allowed) {
        await rollbackHandlerSavepoint();
        const revision = before?.revision ?? commandDeterministicId(scope, 'authorization-denied');
        const rejection = {
          name: 'internalFailure',
          payload: {
            code: 'authorization_denied',
            attempts: execution.message.attempt ?? 1,
            authorizationCode: authorization.code,
          },
        };
        await recordCommandRejection(transaction, effectiveExecution, scope, rejection, revision);
        return {
          rejected: true,
          rejection,
          replayed: false,
          revision,
          targetKey: effectiveTargetKey,
          ...(before?.revision ? { stateRevision: modelStateRevision(execution.model.name, effectiveTargetKey, before.revision) } : {}),
        };
      }
    }
    await releaseHandlerSavepoint();
    recording.clock.beforeMutation(protectedRecordingTime);
    recordedAt = recording.clock.value ?? envelopeRecordedAt;
    if (recording.clock.value && !execution.recordedByParent) await transaction.unsafe('UPDATE archimancy_command_inbox SET received_at = $2::timestamptz WHERE scope = $1', [scope, recording.clock.value]);
    const absentTargetUnchanged = targetAbsent && !patchedAbsentTarget;
    const absentTargetCreated = targetAbsent && patchedAbsentTarget && !deleteTarget;
    const unchangedTarget = absentTargetUnchanged || (execution.preserveUnchangedTarget === true
      && !initializedTarget && !deleteTarget
      && JSON.stringify(stagedSpec) === JSON.stringify(before?.spec)
      && JSON.stringify(stagedStatus ?? null) === JSON.stringify(before?.status ?? null));
    const revision = !absentTargetUnchanged && unchangedTarget && before?.revision
      ? before.revision
      : commandDeterministicId(scope, `revision:${JSON.stringify(stagedSpec ?? null)}:${JSON.stringify(stagedStatus ?? null)}`);
    const committedSpec = absentTargetUnchanged
      ? undefined
      : unchangedTarget
        ? before?.spec
        : modelSpecAtRevision(execution.model, stagedSpec as TSpec, revision);
    const completedOutput = modelLifecycleOutput(execution.model, execution.command.name, output, committedSpec as TSpec, revision);
    const after: ApplicationModelObject<TSpec, TStatus> = {
      id: effectiveTargetKey,
      // typecast: `committedSpec` is intentionally undefined only when `missing === 'allow'` and the target remained absent.
      spec: committedSpec as TSpec,
      ...(stagedStatus ? { status: stagedStatus } : {}),
      revision,
    };
    if (execution.completionEvent && !suppressedEvents.has(execution.completionEvent.id)) {
      recording.clock.beforeMutation(protectedRecordingTime);
      emitted.push({
        definition: execution.completionEvent,
        payload: {
          operation: modelCompletionOperation(
            execution.model,
            execution.completionEvent,
          ),
          identity: effectiveTargetKey,
          previous: before ? before.spec : null,
          current: committedSpec ?? null,
          result: output,
          revision,
        },
      });
    }

    if (!unchangedTarget) {
      recording.clock.beforeMutation(protectedRecordingTime);
      if (absentTargetCreated) {
        await assertManagedModelCreationAllowed(
          transaction,
          execution.model,
          effectiveTargetKey,
        );
        const inserted = await insertModelObject(transaction, execution.model, after, !serial, execution);
        if (!serial && inserted.length === 0) throw concurrentCommandModification();
        await recordManagedModelDesired(
          transaction,
          execution.model,
          effectiveTargetKey,
          after.spec,
          recordedAt,
        );
        if (execution.history) {
          await recordModelHistory(transaction, commandDeterministicId(scope, 'history'), scope, execution.model.name, effectiveTargetKey, 'insert', undefined, after, revision);
        }
        await recordGenericModelChange(transaction, execution.model, effectiveTargetKey, revision, execution.message.context, {}, after.spec, 'insert', clearedSpecProperties, execution.changeLogGranularity);
      } else if (before) {
        if (deleteTarget) {
          await recordManagedModelDeletion(
            transaction,
            execution.model,
            effectiveTargetKey,
            before.spec,
            recordedAt,
          );
        }
        const updated = deleteTarget
          ? execution.model.managed
            ? [{ retainedForFinalization: true }]
            : await deleteModelObject(transaction, execution.model, before, serial)
          : await updateModelObject(
              transaction,
              execution.model,
              before,
              after,
              serial,
              execution,
              clearedSpecProperties,
            );
        if (!serial && updated.length === 0) throw concurrentCommandModification();
        if (!deleteTarget) {
          await recordManagedModelDesired(
            transaction,
            execution.model,
            effectiveTargetKey,
            after.spec,
            recordedAt,
          );
        }
        if (execution.history) {
          const change = deleteTarget ? 'delete' : initializedTarget ? 'insert' : 'update';
          await recordModelHistory(transaction, commandDeterministicId(scope, 'history'), scope, execution.model.name, effectiveTargetKey, change, before, after, revision);
        }
        await recordGenericModelChange(transaction, execution.model, effectiveTargetKey, revision, execution.message.context, initializedTarget ? {} : before.spec, deleteTarget ? {} : after.spec, deleteTarget ? 'delete' : initializedTarget ? 'insert' : 'update', clearedSpecProperties, execution.changeLogGranularity);
      }
    }

    const envelopes: ApplicationMessageEnvelope<object>[] = [];
    // Identity values are allocated by INSERT, not commit. Serialize every
    // transaction that can allocate a sequence for the same public contract so
    // a reader can safely use sequence as its durable committed frontier.
    const publicStreamCommitScopes = [...new Set(emitted.map((item) => applicationPublicStreamCommitScope(item.definition.name, item.definition.version)))].sort();
    for (const publicStreamCommitScope of publicStreamCommitScopes) {
      await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [publicStreamCommitScope]);
    }
    for (const [index, item] of emitted.entries()) {
      const payload = item.recovered || committedSpec === undefined
        ? item.payload
        : modelLifecyclePayload(execution.model, item.definition, item.payload, committedSpec, revision);
      if (!item.recovered) {
        assertApplicationEventPayloadSize(payload, {
          contractName: item.definition.name,
          contractVersion: item.definition.version,
        });
      }
      const partitionKey = applicationEventPartitionKey(
        item.definition,
        payload,
        effectiveTargetKey,
        item.partitionKey,
      );
      const envelope: ApplicationMessageEnvelope<object> = {
        id: item.recovered?.id ?? commandDeterministicId(scope, `event:${index}:${item.definition.id}`),
        contract: { name: item.definition.name, version: item.definition.version },
        payload,
        recordedAt: item.recovered?.recordedAt ?? recordedAt,
        ...(execution.message.tenant ? { tenant: execution.message.tenant } : {}),
        correlationId: execution.message.correlationId ?? execution.message.id,
        causationId: execution.message.id,
        ...(execution.message.traceparent ? { traceparent: execution.message.traceparent } : {}),
        ...(modelTelemetry ?? execution.message.telemetry
          ? { telemetry: modelTelemetry ?? execution.message.telemetry }
          : {}),
        ...(execution.message.context ? { trustedContext: execution.message.context } : {}),
        attempt: execution.message.attempt ?? 1,
        partitionKey,
        ...(deleteTarget ? {} : { stateRevision: modelStateRevision(execution.model.name, effectiveTargetKey, revision) }),
      };
      // Held historical archives are private durable correspondence, not a
      // newly published occurrence or a public stream/command response.
      const durableEnvelope = item.recovered ? { ...envelope, recovery: item.recovered.provenance } : envelope;
      if (!item.recovered) envelopes.push(envelope);
      // The event is stored once: on the public stream, with the payload in its own column only. Its outbox row
      // refers to it by id. A held archive has no stream event, so its outbox row keeps the envelope.
      await transaction.unsafe(
        'INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, COALESCE($8::timestamptz, now()))',
        [envelope.id, scope, item.definition.name, item.definition.version, partitionKey, item.recovered ? postgresJson(transaction, durableEnvelope) : null, item.recovered ? postgresJson(transaction, payload) : null, nativeModelRecordingClockFor(transaction)?.value ?? null],
      );
      if (!item.recovered) await transaction.unsafe(
        "INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at) VALUES ($1, $2, $3, $4, $5::jsonb - 'payload', $6::jsonb, $7, $8::timestamptz)",
        [envelope.id, item.definition.name, item.definition.version, partitionKey, postgresJson(transaction, envelope), postgresJson(transaction, payload), execution.message.context?.digest ?? null, recordedAt],
      );
    }
    for (const [index, item] of emittedCommands.entries()) {
      assertApplicationEventPayloadSize(item.payload, {
        contractName: item.definition.name,
        contractVersion: item.definition.version,
      });
      const envelope: ApplicationMessageEnvelope<object> = {
        id: commandDeterministicId(scope, `command:${index}:${item.definition.id}`),
        contract: { name: item.definition.name, version: item.definition.version },
        payload: item.payload,
        recordedAt,
        ...(execution.message.tenant ? { tenant: execution.message.tenant } : {}),
        correlationId: execution.message.correlationId ?? execution.message.id,
        causationId: execution.message.id,
        ...(execution.message.traceparent ? { traceparent: execution.message.traceparent } : {}),
        ...(modelTelemetry ?? execution.message.telemetry
          ? { telemetry: modelTelemetry ?? execution.message.telemetry }
          : {}),
        ...(execution.message.context ? { trustedContext: execution.message.context } : {}),
        partitionKey: item.targetKey,
        routing: { targetKey: item.targetKey, idempotencyKey: item.idempotencyKey },
        ...(item.expectedRevision === undefined ? {} : { expectedRevision: item.expectedRevision }),
      };
      await transaction.unsafe(
        "INSERT INTO archimancy_command_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'null'::jsonb, COALESCE($7::timestamptz, now()))",
        [envelope.id, scope, item.definition.name, item.definition.version, item.targetKey, postgresJson(transaction, envelope), nativeModelRecordingClockFor(transaction)?.value ?? null],
      );
    }
    const persistSnapshot = execution.recordSnapshot !== false;
    if (!execution.recordedByParent) await transaction.unsafe(
      'INSERT INTO archimancy_command_results (scope, output, error, model_revision, model_snapshot, model_deleted, completed_at) VALUES ($1, $2::jsonb, NULL, $3, $4::jsonb, $5, COALESCE($6::timestamptz, now()))',
      [scope, postgresJson(transaction, completedOutput), revision, persistSnapshot ? postgresJson(transaction, after) : null, deleteTarget, nativeModelRecordingClockFor(transaction)?.value ?? null],
    );
    return {
      replayed: false,
      observation: commandObservation(execution, 'completed', false, revision, !deleteTarget, undefined, effectiveTargetKey),
      output: completedOutput as TOutput,
      ...(persistSnapshot ? { model: after } : {}),
      ...(deleteTarget ? { deleted: true } : {}),
      events: envelopes,
    };
      },
    );
    };
    const outcome = await runCommand();
    if (recording.owner) {
      await flushPendingModelBookkeeping(transaction);
      await recording.clock.prepareCommit();
    }
    return outcome;
    } finally { await recording.close(); }
    });
    if (execution.transaction) return run(execution.transaction);
    if (!sql) {
      throw new Error(
        `archimancy-command-database-unavailable: Command ${execution.bindingId} has neither a compiler-owned transaction nor a database connection.`,
      );
    }
    return sql.begin(run);
  };
  const outcome: PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput> | RejectedCommandOutcome = execution.transaction
    ? await execute(1)
    : await retryPostgresCommandTransaction(execute, execution.retry, `Command ${execution.bindingId}`);
  if ('rejected' in outcome) {
    throw issueNativeLookupError(new DurableCommandRejectedError(
      outcome.rejection,
      outcome.replayed,
      commandObservation(execution, 'rejected', outcome.replayed, outcome.revision, false, outcome.stateRevision, outcome.targetKey),
    ));
  }
  return outcome;
}

/**
 * One `Model.deleteMany` call: the delete command of each row, nested in one transaction (the caller's, or its
 * own), in row-key order so concurrent batches lock rows in one order. Each row is the single delete, scoped by
 * the call and its key, so it runs the delete policy, emits its deleted event and is replayed row by row when the
 * call is retried. A refused or missing row throws, which rolls the whole batch back.
 */
async function executePostgresModelDeleteMany<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>,
  identities: readonly unknown[],
  authorityScope: ApplicationNativeAuthorityTransactionScope | undefined,
): Promise<PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>> {
  const rowKeys = applicationModelDeleteManyRowKeys(execution.message.targetKey);
  if (!rowKeys || rowKeys.length !== identities.length) {
    throw new Error(`archimancy-model-delete-many-key-invalid: Model ${execution.model.name}.deleteMany must be keyed by its rows.`);
  }
  if (new Set(rowKeys).size !== rowKeys.length) {
    throw new Error(`archimancy-model-delete-many-duplicate: Model ${execution.model.name}.deleteMany lists a row more than once.`);
  }
  const rows = rowKeys.map((key, index) => ({ key, index, identity: identities[index] }))
    .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  const scope = commandScope(execution);
  const deleteRows = async (transaction: ApplicationPostgresTransactionSql) => {
    const results: (PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>)[] = [];
    for (const row of rows) {
      results[row.index] = await executePostgresModelCommand<TSpec, TStatus, TInput, TOutput>({
        ...copyNativeAuthorityScopeMetadata(execution, authorityScope),
        message: {
          ...execution.message,
          id: commandDeterministicId(scope, `delete-many:${row.key}:message`),
          // typecast: one row of the validated deleteMany input is the single delete's input.
          input: { identity: row.identity } as TInput,
          targetKey: row.key,
          idempotencyKey: commandDeterministicId(scope, `delete-many:${row.key}`),
        },
        transaction,
      });
    }
    return results;
  };
  let results: (PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput> | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>)[];
  if (execution.transaction) {
    results = await deleteRows(execution.transaction);
  } else {
    const sql = await postgresCommandDatabase(execution.model, execution.databaseUrl);
    results = await retryPostgresCommandTransaction(
      (transactionAttempt) => sql.begin((transaction) => functionNativePostgresTransaction.run(
        { transaction, transactionAttempt },
        () => deleteRows(transaction),
      )),
      execution.retry,
      `Command ${execution.bindingId}`,
    );
  }
  const last = results.at(-1);
  if (!last) throw new Error(`archimancy-model-delete-many-empty: Model ${execution.model.name}.deleteMany needs at least one row.`);
  return {
    replayed: results.every((result) => result.replayed),
    observation: last.observation,
    // typecast: the delete command's output schema admits the tombstones of a deleteMany call.
    output: { deleted: results.map((result) => result.output) } as unknown as TOutput,
    ...(last.model ? { model: last.model } : {}),
    deleted: true,
    events: results.flatMap((result) => result.events),
  };
}

/**
 * Runs an ordinary callback in one PostgreSQL transaction and exposes only
 * compiler-proven nested operations. Nested results are observable by the
 * callback, but remain provisional until the outer callback succeeds.
 */
export async function executeFunctionNativePostgresTransaction<TResult>(
  execution: FunctionNativePostgresTransactionExecution,
  handler: () => TResult | Promise<TResult>,
): Promise<TResult> {
  assertNoPublicCommandContextV2(execution.delivery.context?.values);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  const capturedNestedScopes = new Map<FunctionNativePostgresNestedOperation, ApplicationNativeAuthorityTransactionScope | undefined>(
    execution.operations.map(nested => [nested, captureNativeAuthorityTransactionScope(nested)]),
  );
  const submittedInput = functionNativeSubmittedInput(execution.delivery.input);
  const duplicateIds = execution.operations
    .map(({ operationId }) => operationId)
    .filter((id, index, all) => all.indexOf(id) !== index);
  if (duplicateIds.length > 0) {
    throw new Error(
      `archimancy-function-native-operation-ambiguous: Transaction ${execution.bindingId} contains duplicate operation bindings ${[...new Set(duplicateIds)].join(', ')}.`,
    );
  }
  const operations = new Map(
    execution.operations.map((operation) => [operation.operationId, operation]),
  );
  const sql = await postgresCommandDatabase(
    execution.connectionModel,
    execution.databaseUrl,
  );
  const outerScope = `function-native:${execution.bindingId}:${execution.delivery.id}:${execution.delivery.idempotencyKey}:${execution.delivery.context?.digest ?? 'unscoped'}`;
  return retryPostgresCommandTransaction(
    (transactionAttempt) => sql.begin(transaction => withinNativeAuthorityTransaction(authorityScope, transaction,
      () => executeFunctionNativePostgresTransactionBody(
        execution, handler, transaction, transactionAttempt, operations, capturedNestedScopes, submittedInput, outerScope,
      ))),
    execution.retry,
    `Transaction ${execution.bindingId}`,
  );
}

/** Inner managed callback body only. The existing exported entry still owns
 * its public-carrier refusal, selected database, retry and real outer sql.begin.
 * This helper grants no transaction/authority and is not another callable entry.
 * Separating it keeps a future same-authority public join from nesting another
 * begin or confusing provisional nested results with committed HTTP success. */
async function executeFunctionNativePostgresTransactionBody<TResult>(
  execution: FunctionNativePostgresTransactionExecution,
  handler: () => TResult | Promise<TResult>,
  transaction: ApplicationPostgresTransactionSql,
  transactionAttempt: number,
  operations: ReadonlyMap<string, FunctionNativePostgresNestedOperation>,
  capturedNestedScopes: ReadonlyMap<FunctionNativePostgresNestedOperation, ApplicationNativeAuthorityTransactionScope | undefined>,
  submittedInput: ReturnType<typeof functionNativeSubmittedInput>,
  outerScope: string,
): Promise<TResult> {
  const recording = enterNativeModelRecordingClock(transaction, transactionAttempt);
  try {
  let sequence = 0;
  const allowedEvents = new Map(
    (execution.outbox ?? []).map((definition) => [definition.id, definition]),
  );
  const emittedEvents: Array<{
    readonly definition: PostgresModelCommandEventDefinition;
    readonly payload: object;
  }> = [];
  const principal = applicationCommandPrincipal(execution.delivery.context);
  const transactionDatabase = transaction.database as
    | ApplicationDatabaseClient<Readonly<Record<string, unknown>>>
    | undefined;
  const outerBatchScope = commandDeterministicId(outerScope, 'function-native-transaction');
  const outerBatch: {
    state: 'uninitialized' | 'recording' | 'replaying';
    outputs: Array<{
      readonly operationId: string;
      readonly targetKey: string;
      readonly output: object;
    }>;
    replayIndex: number;
    advisoryLocked: boolean;
  } = {
    state: 'uninitialized',
    outputs: [],
    replayIndex: 0,
    advisoryLocked: false,
  };
  const ensureOuterBatchState = async (): Promise<'recording' | 'replaying'> => {
    if (outerBatch.state !== 'uninitialized') return outerBatch.state;
    if (!outerBatch.advisoryLocked) {
      await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [outerBatchScope]);
      outerBatch.advisoryLocked = true;
    }
    const existingRows = await transaction.unsafe(
      'SELECT result.output, inbox.input FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.scope = $1 LIMIT 1',
      [outerBatchScope],
    );
    const existing = existingRows[0] as { readonly output: unknown; readonly input: unknown } | undefined;
    if (existing) {
      if (!sameFunctionNativeSubmittedInput(existing.input, submittedInput)) {
        throw issueNativeLookupError(new Error('archimancy-command-input-conflict: This operation identity was already recorded with different input.'));
      }
      const parsed = typeof existing.output === 'string' ? JSON.parse(existing.output) as unknown : existing.output;
      if (
        !parsed
        || typeof parsed !== 'object'
        || Reflect.get(parsed, 'kind') !== 'functionNativeTransactionBatch'
        || !Array.isArray(Reflect.get(parsed, 'outputs'))
      ) {
        throw new Error('archimancy-command-result-snapshot-missing: The original durable transaction batch result is unavailable.');
      }
      // typecast: shape validated above for framework-owned functionNativeTransactionBatch payload.
      outerBatch.outputs = Reflect.get(parsed, 'outputs') as typeof outerBatch.outputs;
      outerBatch.state = 'replaying';
      return 'replaying';
    }
    await transaction.unsafe(
      'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, authorization_receipt) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)',
      [
        outerBatchScope,
        execution.bindingId,
        execution.connectionModel.name,
        execution.delivery.id,
        execution.delivery.idempotencyKey,
        execution.delivery.id,
        postgresJson(transaction, submittedInput),
        execution.delivery.authorizationReceipt ? postgresJson(transaction, execution.delivery.authorizationReceipt) : null,
      ],
    );
    outerBatch.state = 'recording';
    return 'recording';
  };
  const result = await withFunctionNativePostgresParticipants(transaction, () => functionNativePostgresTransaction.run(
    {
      transaction,
      transactionAttempt,
      // typecast: the runtime-postgres adapter supplies a Drizzle
      // transaction implementing the framework's narrowed client surface.
      ...(transactionDatabase ? { database: transactionDatabase } : {}),
    },
    () => withApplicationManagedEffects({
      supportsRevisionPreconditions: true,
      commandId: execution.delivery.id,
      routingContext: {
        ...(principal ? { principal } : {}),
        trustedContext: applicationCommandTrustedContext(
          execution.delivery.context,
        ),
      },
      emit(contract, payload) {
        const definition = allowedEvents.get(contract.id);
        if (!definition) {
          throw new Error(
            `archimancy-function-native-event-undeclared: Transaction ${execution.bindingId} emitted ${contract.id}, but the compiler did not declare it in the transaction outbox.`,
          );
        }
        validateApplicationEventPayload(definition, payload);
        recording.clock.beforeMutation();
        const eventSequence = emittedEvents.length;
        emittedEvents.push({ definition, payload });
        return {
          kind: 'applicationStagedEffect',
          effect: 'event',
          contract: definition.id,
          sequence: eventSequence,
        };
      },
      invoke(operation) {
        throw new Error(
          `archimancy-function-native-staged-command-invalid: Operation ${operation.id} must be awaited so it can compose into the active transaction.`,
        );
      },
      async invokeAtomic(operation, input, route) {
        const nested = operations.get(operation.id);
        if (!nested) {
          throw new Error(
            `archimancy-function-native-operation-undeclared: Transaction ${execution.bindingId} attempted ${operation.id}, but the compiler did not prove that dependency.`,
          );
        }
        if (
          nested.model.connectionEnvName
          !== execution.connectionModel.connectionEnvName
        ) {
          throw new Error(
            `archimancy-function-native-cross-authority: Operation ${operation.id} uses ${nested.model.connectionEnvName}, while transaction ${execution.bindingId} uses ${execution.connectionModel.connectionEnvName}. Use a workflow or a post-commit event handler across database authorities.`,
          );
        }
        const invocation = sequence;
        sequence += 1;
        const messageId = commandDeterministicId(
          outerScope,
          `atomic-command:${invocation}:${operation.id}`,
        );
        const delivery = route(messageId);
        const expectedRevision = commandInvocationRevision(delivery);
        const nestedTargetKey = canonicalApplicationCommandKey(delivery.targetKey);
        const derivedIdempotency = delivery.idempotencyKey === undefined;
        if (derivedIdempotency) {
          const batchMode = await ensureOuterBatchState();
          if (batchMode === 'replaying') {
            const replayed = outerBatch.outputs[outerBatch.replayIndex];
            outerBatch.replayIndex += 1;
            if (!replayed || replayed.operationId !== operation.id || replayed.targetKey !== nestedTargetKey) {
              throw issueNativeLookupError(new Error('archimancy-command-input-conflict: This operation identity was already recorded with different input.'));
            }
            return replayed.output;
          }
        }
        if (!capturedNestedScopes.has(nested)) throw new Error('NATIVE_AUTHORITY_TRANSACTION_SCOPE_INVALID');
        const revalidateAuthorization = nested.revalidateAuthorization;
        const nestedExecution = copyNativeAuthorityScopeMetadata(nested, capturedNestedScopes.get(nested), ['revalidateAuthorization']);
        const result = await executePostgresModelCommand({
          ...nestedExecution,
          ...(revalidateAuthorization
            ? { revalidateAuthorization }
            : {}),
          message: {
            id: messageId,
            input,
            targetKey: nestedTargetKey,
            ...(expectedRevision === undefined ? {} : { expectedRevision }),
            idempotencyKey:
              delivery.idempotencyKey
              ?? commandDeterministicId(
                outerScope,
                `atomic-idempotency:${invocation}:${operation.id}`,
              ),
            correlationId:
              execution.delivery.correlationId ?? execution.delivery.id,
            causationId: execution.delivery.id,
            ...(execution.delivery.recordedAt
              ? { recordedAt: execution.delivery.recordedAt }
              : {}),
            ...(execution.delivery.attempt
              ? { attempt: execution.delivery.attempt }
              : {}),
            ...(execution.delivery.context
              ? { context: execution.delivery.context }
              : {}),
          },
          ...(derivedIdempotency ? { recordedByParent: true } : {}),
          transaction,
        });
        if (derivedIdempotency) {
          outerBatch.outputs.push({
            operationId: operation.id,
            targetKey: nestedTargetKey,
            output: result.output,
          });
        }
        return result.output;
      },
    }, handler),
  ));
  await commitFunctionNativePostgresEvents(
    transaction,
    execution,
    outerScope,
    emittedEvents,
    submittedInput,
  );
  if (outerBatch.state === 'recording') {
    await transaction.unsafe(
      'INSERT INTO archimancy_command_results (scope, output, error, model_revision, model_snapshot, model_deleted, completed_at) VALUES ($1, $2::jsonb, NULL, $3, NULL, false, COALESCE($4::timestamptz, now()))',
      [
        outerBatchScope,
        postgresJson(transaction, { kind: 'functionNativeTransactionBatch', outputs: outerBatch.outputs }),
        commandDeterministicId(outerBatchScope, 'completed'),
        nativeModelRecordingClockFor(transaction)?.value ?? null,
      ],
    );
  }
  if (recording.owner) {
    await flushPendingModelBookkeeping(transaction);
    await recording.clock.prepareCommit();
  }
  return result;
  } finally { await recording.close(); }
}

async function commitFunctionNativePostgresEvents(
  transaction: ApplicationPostgresTransactionSql,
  execution: FunctionNativePostgresTransactionExecution,
  outerScope: string,
  emitted: readonly {
    readonly definition: PostgresModelCommandEventDefinition;
    readonly payload: object;
  }[],
  submittedInput: ReturnType<typeof functionNativeSubmittedInput>,
): Promise<void> {
  if (emitted.length === 0) return;
  const scope = commandDeterministicId(outerScope, 'ambient-effects');
  const recordedAt = execution.delivery.recordedAt ?? new Date().toISOString();
  await transaction.unsafe(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [scope],
  );
  const inboxRows = await transaction.unsafe(
    applicationBookkeepingInsertOnceSql('archimancy_command_inbox', 'scope', {
      scope: '$1::text', binding_id: '$2::text', model: '$3::text', target_key: '$4::text', idempotency_key: '$5::text',
      message_id: '$6::text', input: '$7::jsonb', authorization_receipt: '$8::jsonb',
    }),
    [
      scope,
      execution.bindingId,
      execution.connectionModel.name,
      execution.delivery.id,
      execution.delivery.idempotencyKey,
      execution.delivery.id,
      postgresJson(transaction, {
        kind: 'functionNativeAmbientEffects',
        ...submittedInput,
      }),
      execution.delivery.authorizationReceipt
        ? postgresJson(transaction, execution.delivery.authorizationReceipt)
        : null,
    ],
  );
  assertFunctionNativeEventIdempotency(inboxRows, scope);
  const commitScopes = [...new Set(
    emitted.map(({ definition }) =>
      applicationPublicStreamCommitScope(definition.name, definition.version)
    ),
  )].sort();
  for (const commitScope of commitScopes) {
    await transaction.unsafe(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [commitScope],
    );
  }
  for (const [index, item] of emitted.entries()) {
    const partitionKey = applicationEventPartitionKey(
      item.definition,
      item.payload,
      execution.delivery.id,
    );
    const envelope: ApplicationMessageEnvelope<object> = {
      id: commandDeterministicId(scope, `event:${index}:${item.definition.id}`),
      contract: {
        name: item.definition.name,
        version: item.definition.version,
      },
      payload: item.payload,
      recordedAt,
      correlationId:
        execution.delivery.correlationId ?? execution.delivery.id,
      causationId: execution.delivery.causationId ?? execution.delivery.id,
      ...(execution.delivery.attempt
        ? { attempt: execution.delivery.attempt }
        : {}),
      partitionKey,
      ...(execution.delivery.context
        ? { trustedContext: execution.delivery.context }
        : {}),
      ...(execution.delivery.authorizationReceipt
        ? { authorizationReceipt: execution.delivery.authorizationReceipt }
        : {}),
    };
    assertApplicationEventPayloadSize(item.payload, {
      contractName: item.definition.name,
      contractVersion: item.definition.version,
    });
    const eventRows = await transaction.unsafe(
      // A reference to the public stream event below; its content is compared there.
      applicationBookkeepingInsertOnceSql('archimancy_event_outbox', 'id', {
        id: '$1::text', scope: '$2::text', contract_name: '$3::text', contract_version: '$4::text', partition_key: '$5::text',
        envelope: 'NULL::jsonb', payload: 'NULL::jsonb',
      }, { ignore: ['envelope', 'payload'] }),
      [
        envelope.id,
        scope,
        item.definition.name,
        item.definition.version,
        partitionKey,
      ],
    );
    assertFunctionNativeEventIdempotency(eventRows, envelope.id);
    const publicRows = await transaction.unsafe(
      applicationBookkeepingInsertOnceSql('archimancy_public_stream_events', 'id', {
        id: '$1::text', contract_name: '$2::text', contract_version: '$3::text', partition_key: '$4::text',
        envelope: '$5::jsonb', payload: '$6::jsonb', context_digest: '$7::text', recorded_at: '$8::timestamptz',
      }, { ignore: ['recorded_at'], envelopeRecordedAt: 'ignore', envelopePayload: 'separate' }),
      [
        envelope.id,
        item.definition.name,
        item.definition.version,
        partitionKey,
        postgresJson(transaction, envelope),
        postgresJson(transaction, item.payload),
        execution.delivery.context?.digest ?? null,
        recordedAt,
      ],
    );
    assertFunctionNativeEventIdempotency(publicRows, envelope.id);
  }
}

function assertFunctionNativeEventIdempotency(
  rows: readonly Record<string, unknown>[],
  identity: string,
): void {
  if (rows.length > 0) return;
  throw new Error(
    `archimancy-function-native-event-idempotency-conflict: Durable effect ${identity} was already recorded with different content.`,
  );
}

function validateApplicationEventPayload(
  definition: PostgresModelCommandEventDefinition,
  payload: object,
): void {
  const result = normalizeSchema<object>(
    definition.payload,
    `${definition.name}.${definition.version}.payload`,
  ).validate(payload as JsonValue);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(
      `archimancy-message-schema-invalid: ${definition.name}.${definition.version}.payload: ${result.error.message}`, result.error,
    );
  }
}

/**
 * Enters the existing durable command kernel for one compiler-inferred
 * Model.edit(...) call. The trigger supplies identity/idempotency/authority;
 * application code supplies only the ordinary transaction closure.
 */
/**
 * A model command called through its promoted model (for example from a
 * helper module) carries the model's own contract id, not the compiled
 * operation id. It is the same proven operation when the model and the
 * model-owned command name match, which is how the compiled handles are named.
 */
function atomicModelOperation(
  operations: ReadonlyMap<string, FunctionNativePostgresNestedOperation>,
  operation: { readonly model?: string; readonly name?: string },
): FunctionNativePostgresNestedOperation | undefined {
  if (!operation.model || !operation.name) return undefined;
  const command = `models.${operation.model}.${operation.name}`;
  const matches = [...operations.values()].filter((candidate) =>
    candidate.model.name === operation.model && candidate.command.name === command);
  return matches.length === 1 ? matches[0] : undefined;
}

export async function executeFunctionNativePostgresModelEdit<
  TValue extends object,
  TIdentity,
  TResult,
>(
  execution: FunctionNativePostgresModelEditExecution,
  request: ApplicationNativeModelTransactionRequest<
    TValue,
    TIdentity,
    TResult
  >,
  callOrdinal = 1,
): Promise<TResult> {
  assertNoPublicCommandContextV2(execution.delivery.context?.values);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  execution = functionNativeWriteExecution(execution, request.model, 'edit', authorityScope);
  const lookup = commandLookupPolicy.getStore();
  const execute = () => executeFunctionNativePostgresModelEditOwned(execution, request, authorityScope, callOrdinal);
  if (!lookup) return execute();
  if (execution.resultReadAuthorizationReceipt?.authorizationUse !== 'result-read'
    || !execution.revalidateAuthorization || !execution.authorizeNewWrite) {
    const error = resultLookupDenied(); lookup.failure ??= { error }; throw error;
  }
  const revalidateAuthorization = execution.revalidateAuthorization;
  const authorizeNewWrite = execution.authorizeNewWrite;
  return trackNativeLookupOperation(lookup, () => executeFunctionNativePostgresModelEditOwned({ ...copyNativeAuthorityScopeMetadata(execution, authorityScope),
    revalidateAuthorization: async (...args) => {
      assertResultLookupCurrent(lookup);
      const result = await revalidateAuthorization(...args);
      assertResultLookupCurrent(lookup);
      return result;
    },
    authorizeNewWrite: async (...args) => {
      assertResultLookupCurrent(lookup);
      const result = await authorizeNewWrite(...args);
      assertResultLookupCurrent(lookup);
      return result;
    },
  }, request, authorityScope, callOrdinal));
}

/**
 * A `Model.insert` outside a Model.edit: one create command of the trigger, nested in its owning transaction
 * when it has one (a feed page) and its own durable command otherwise. It refuses an existing row
 * (`targetExists`). Its scope is the delivery's idempotency key and the inserted target, so a retried delivery
 * replays it.
 */
export async function executeFunctionNativePostgresModelInsert(
  execution: FunctionNativePostgresModelEditExecution,
  input: { readonly model?: string; readonly id: string; readonly spec: object },
  callOrdinal = 1,
): Promise<ApplicationModelObject<object, object>> {
  assertNoPublicCommandContextV2(execution.delivery.context?.values);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  execution = functionNativeWriteExecution(execution, input.model ?? execution.model.name, 'insert', authorityScope);
  if (!input.id) throw new Error(`Application model ${execution.model.name} transaction insert requires a non-empty id.`);
  if (execution.model.storageShape === 'native-relational' && (!execution.lifecycleEvents || (!execution.lifecycleEvents.consumedOnly && !execution.lifecycleEvents.created))) {
    throw new Error('archimancy-function-native-lifecycle-contract-missing: Native insert requires compiled lifecycle event contracts.');
  }
  const lifecycleOutbox = [
    execution.lifecycleEvents?.created,
    execution.lifecycleEvents?.updated,
    execution.lifecycleEvents?.deleted,
  ].filter((candidate): candidate is PostgresModelCommandEventDefinition => candidate !== undefined);
  const resolvedChangeLogGranularity = execution.changeLogGranularity ?? execution.writeModels?.[execution.model.name]?.changeLogGranularity;
  const resolvedRecordSnapshot = execution.insertRecordSnapshot
    ?? execution.writeModels?.[execution.model.name]?.insertRecordSnapshot
    ?? execution.recordSnapshot
    ?? execution.writeModels?.[execution.model.name]?.recordSnapshot;
  // A standalone Model.insert runs in its own transaction with no user callback,
  // so it can never mutate another model; keep foreign-key parent fences shared.
  const writeScopes = execution.transaction
    ? functionNativeModelWriteScopes(execution, false)
    : { editModels: [] as readonly string[], createOnlyModels: [execution.model.name] };
  let insertedSpec: object | undefined;
  const result = await executePostgresModelCommand<object, object, ReturnType<typeof functionNativeSubmittedInput>, { readonly inserted: true }>({
    ...(authorityScope ? { withinAuthorityTransaction: authorityScope } : {}),
    bindingId: execution.bindingId,
    command: { name: `function-native.${execution.bindingId}.insert`, version: 'v1' },
    model: execution.model,
    models: execution.models,
    ...(writeScopes.editModels.length > 0 ? { editModels: writeScopes.editModels } : {}),
    ...(writeScopes.createOnlyModels.length > 0 ? { createOnlyModels: writeScopes.createOnlyModels } : {}),
    selfRead: true,
    message: {
      id: execution.delivery.id,
      input: functionNativeSubmittedInput(execution.delivery.input),
      targetKey: input.id,
      idempotencyKey: functionNativeCallIdempotencyKey(`${execution.delivery.idempotencyKey}:insert`, callOrdinal),
      ...(execution.delivery.correlationId ? { correlationId: execution.delivery.correlationId } : {}),
      ...(execution.delivery.causationId ? { causationId: execution.delivery.causationId } : {}),
      ...(execution.delivery.recordedAt ? { recordedAt: execution.delivery.recordedAt } : {}),
      ...(execution.delivery.attempt ? { attempt: execution.delivery.attempt } : {}),
      ...(execution.delivery.context ? { context: execution.delivery.context } : {}),
      ...(execution.delivery.authorizationReceipt ? { authorizationReceipt: execution.delivery.authorizationReceipt } : {}),
    },
    outbox: [...execution.outbox, ...lifecycleOutbox],
    ...(resolvedChangeLogGranularity ? { changeLogGranularity: resolvedChangeLogGranularity } : {}),
    ...(resolvedRecordSnapshot === false ? { recordSnapshot: false } : {}),
    operation: 'create',
    initialize: () => input.spec,
    ordering: 'serial',
    ...(execution.deliveryRecordedByOwner ? { recordedByParent: true } : {}),
    ...(execution.revalidateAuthorization ? { revalidateAuthorization: execution.revalidateAuthorization } : {}),
    databaseUrl: execution.databaseUrl,
    ...(execution.transaction ? { transaction: execution.transaction } : {}),
    async handler(target, _input, context) {
      insertedSpec = target.value;
      const createdDefinition = execution.lifecycleEvents?.created;
      if (createdDefinition) {
        if (
          createdDefinition.name !== `models.${execution.model.name}.created`
          || createdDefinition.version !== 'v1'
          || createdDefinition.id !== `${createdDefinition.name}.v1`
        ) {
          throw new Error('archimancy-function-native-lifecycle-contract-invalid: Lifecycle event must belong to the inserted model.');
        }
        const identity = execution.model.nativeRelational?.identity.tuple
          ? nativeIdentityFromRow(execution.model.nativeRelational.identity, target.value)
          : target.identity;
        const payload = {
          operation: 'create' as const,
          identity,
          value: target.value,
        };
        validateApplicationEventPayload(createdDefinition, payload);
        context.emit(createdDefinition, payload);
      }
      return { inserted: true };
    },
  });
  if (result.model) return result.model;
  // When recordSnapshot is false, return the inserted row on first execution and reconstruct from
  // the validated caller input on replay without reading current table state.
  const revision = result.observation.resultRevision;
  return {
    id: result.observation.target.key,
    spec: modelSpecAtRevision(
      execution.model,
      modelSpecAtTrustedAccess(execution.model, insertedSpec ?? input.spec, execution.delivery.context),
      revision,
    ),
    revision,
  };
}

function functionNativeDeleteOperation(execution: FunctionNativePostgresModelEditExecution, model: string): FunctionNativePostgresDeleteOperation {
  const operation = execution.deleteOperations && Object.hasOwn(execution.deleteOperations, model) ? execution.deleteOperations[model] : undefined;
  if (!operation) {
    throw new Error(
      `archimancy-function-native-model-mismatch: Trigger ${execution.bindingId} did not infer a delete of ${model}, but runtime code attempted ${model}.delete(...).`,
    );
  }
  return operation;
}

/**
 * A `Model.delete` or `Model.deleteMany` reached through a model handle the compiler bound (a feed page, an agent
 * tool, a record passed to a helper): the model's own delete command, with its `beforeCommit` and deleted event per
 * row, nested in the trigger's owning transaction when it has one (a feed page) and its own durable command
 * otherwise. Its key is the delivery's, scoped to the delete and its call ordinal, so a retried delivery replays it.
 */
export async function executeFunctionNativePostgresModelDelete(
  execution: FunctionNativePostgresModelEditExecution,
  request: { readonly model: string; readonly input: object },
  callOrdinal = 1,
): Promise<object> {
  assertNoPublicCommandContextV2(execution.delivery.context?.values);
  const { operation, key } = functionNativeDeleteOperation(execution, request.model);
  const authorityScope = captureNativeAuthorityTransactionScope(execution);
  const { revalidateAuthorization: _nested, withinAuthorityTransaction: _nestedScope, ...command } = operation;
  const result = await executePostgresModelCommand<object, object, object, object>({
    ...command,
    ...(authorityScope ? { withinAuthorityTransaction: authorityScope } : {}),
    ...(execution.revalidateAuthorization ? { revalidateAuthorization: execution.revalidateAuthorization } : {}),
    message: {
      id: execution.delivery.id,
      input: request.input,
      targetKey: key(request.input),
      idempotencyKey: functionNativeCallIdempotencyKey(`${execution.delivery.idempotencyKey}:delete`, callOrdinal),
      ...(execution.delivery.correlationId ? { correlationId: execution.delivery.correlationId } : {}),
      ...(execution.delivery.causationId ? { causationId: execution.delivery.causationId } : {}),
      ...(execution.delivery.recordedAt ? { recordedAt: execution.delivery.recordedAt } : {}),
      ...(execution.delivery.context ? { context: execution.delivery.context } : {}),
      ...(execution.delivery.authorizationReceipt ? { authorizationReceipt: execution.delivery.authorizationReceipt } : {}),
    },
    ...(execution.deliveryRecordedByOwner ? { recordedByParent: true } : {}),
    databaseUrl: execution.databaseUrl,
    ...(execution.transaction ? { transaction: execution.transaction } : {}),
  });
  return result.output;
}

async function executeFunctionNativePostgresModelEditOwned<
  TValue extends object,
  TIdentity,
  TResult,
>(
  execution: FunctionNativePostgresModelEditExecution,
  request: ApplicationNativeModelTransactionRequest<
    TValue,
    TIdentity,
    TResult
  >,
  authorityScope: ApplicationNativeAuthorityTransactionScope | undefined,
  callOrdinal: number,
): Promise<TResult> {
  if (request.model !== execution.model.name) {
    throw new Error(
      `archimancy-function-native-model-mismatch: Trigger ${execution.bindingId} inferred ${execution.model.name}, but runtime code attempted ${request.model}.edit(...).`,
    );
  }
  if (execution.model.storageShape === 'native-relational' && !execution.lifecycleEvents) {
    throw new Error('archimancy-function-native-lifecycle-contract-missing: Native edit requires compiled lifecycle event contracts.');
  }
  const requestedIdempotencyKey = request.idempotencyKey;
  const idempotencyKey = requestedIdempotencyKey === undefined
    ? functionNativeCallIdempotencyKey(execution.delivery.idempotencyKey, callOrdinal)
    : validateNativeModelEditIdempotencyKey(requestedIdempotencyKey);
  const targetKey = functionNativeTargetKey(execution.model, request.identity);
  const resolvedChangeLogGranularity = execution.changeLogGranularity ?? execution.writeModels?.[execution.model.name]?.changeLogGranularity;
  const resolvedRecordSnapshot = execution.recordSnapshot ?? execution.writeModels?.[execution.model.name]?.recordSnapshot;
  const scopedWriteScope = execution.transaction
    ? undefined
    : (request.editWriteScope ?? readApplicationNativeModelEditWriteScope(request.handler));
  const writeScopes = functionNativeModelWriteScopes(execution, true, scopedWriteScope);
  const result = await executePostgresModelCommand<
    TValue,
    object,
    ReturnType<typeof functionNativeSubmittedInput>,
    FunctionNativeModelEditResult
  >({
    ...(authorityScope ? { withinAuthorityTransaction: authorityScope } : {}),
    bindingId: execution.bindingId,
    command: {
      name: `function-native.${execution.bindingId}`,
      version: 'v1',
    },
    model: execution.model,
    models: execution.models,
    ...(writeScopes.editModels.length > 0 ? { editModels: writeScopes.editModels } : {}),
    ...(writeScopes.createOnlyModels.length > 0 ? { createOnlyModels: writeScopes.createOnlyModels } : {}),
    selfRead: true,
    message: {
      id: execution.delivery.id,
      input: functionNativeSubmittedInput(execution.delivery.input),
      targetKey,
      idempotencyKey,
      ...(execution.delivery.correlationId
        ? { correlationId: execution.delivery.correlationId }
        : {}),
      ...(execution.delivery.causationId
        ? { causationId: execution.delivery.causationId }
        : {}),
      ...(execution.delivery.recordedAt
        ? { recordedAt: execution.delivery.recordedAt }
        : {}),
      ...(execution.delivery.attempt
        ? { attempt: execution.delivery.attempt }
        : {}),
      ...(execution.delivery.context
        ? { context: execution.delivery.context }
        : {}),
      ...(execution.delivery.authorizationReceipt
        ? {
            authorizationReceipt:
              execution.delivery.authorizationReceipt,
          }
        : {}),
    },
    outbox: [
      ...execution.outbox,
      ...[
        execution.lifecycleEvents?.created,
        execution.lifecycleEvents?.updated,
        execution.lifecycleEvents?.deleted,
      ].filter(
        (candidate): candidate is PostgresModelCommandEventDefinition => candidate !== undefined,
      ),
    ],
    preserveUnchangedTarget: true,
    ...(execution.deliveryRecordedByOwner && requestedIdempotencyKey === undefined ? { recordedByParent: true } : {}),
    ...(resolvedChangeLogGranularity ? { changeLogGranularity: resolvedChangeLogGranularity } : {}),
    ...(resolvedRecordSnapshot === false ? { recordSnapshot: false } : {}),
    ...(request.protectedRecordingTime ? { protectedRecordingTime: true } : {}),
    ...(execution.commands ? { commands: execution.commands } : {}),
    ...(execution.atomicOperations
      ? { atomicOperations: execution.atomicOperations }
      : {}),
    ...(execution.resultReadAuthorizationReceipt ? { resultReadAuthorizationReceipt: execution.resultReadAuthorizationReceipt } : {}),
    ...(execution.authorizeNewWrite ? { authorizeNewWrite: execution.authorizeNewWrite } : {}),
    ordering: 'serial',
    ...(execution.revalidateAuthorization
      ? {
          revalidateAuthorization:
            execution.revalidateAuthorization,
        }
      : {}),
    databaseUrl: execution.databaseUrl,
    ...(execution.transaction ? { transaction: execution.transaction } : {}),
    async handler(target, _input, context) {
      let value = target.value;
      const previous = value;
      let deleted = false;
      const editTarget = {
        ...value,
      } as TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>;
      Object.defineProperties(editTarget, {
        identity: { value: request.identity, enumerable: false },
        revision: { get: () => target.revision, enumerable: false },
        value: { get: () => value, enumerable: false },
        update: {
          enumerable: false,
          value: async (patch: ApplicationModelUpdatePatch<TValue>) => {
            const updated = await context.update(target, patch);
            value = updated.value.value;
            for (const [key, next] of Object.entries(value)) {
              Reflect.set(editTarget, key, next);
            }
          },
        },
        delete: {
          enumerable: false,
          value: async () => {
            target.delete();
            deleted = true;
          },
        },
      });
      const output = await request.handler(
        editTarget,
        currentApplicationNativeModelEditContext(),
      );
      const changed = [...new Set([...Object.keys(previous), ...Object.keys(value)])]
        .filter((key) => JSON.stringify(Reflect.get(previous, key)) !== JSON.stringify(Reflect.get(value, key))).sort();
      if (execution.lifecycleEvents && (deleted || changed.length > 0)) {
        const kind = deleted ? 'deleted' : 'updated';
        const definition = execution.lifecycleEvents[kind];
        if (definition) {
          if (definition.name !== `models.${execution.model.name}.${kind}` || definition.version !== 'v1' || definition.id !== `${definition.name}.v1`) {
            throw new Error('archimancy-function-native-lifecycle-contract-invalid: Lifecycle event must belong to the edited model.');
          }
          const payload = deleted
            ? { operation: 'delete', identity: request.identity, previous, tombstone: { identity: request.identity, deleted: true } }
            : { operation: 'update', identity: request.identity, previous, current: value, changed };
          validateApplicationEventPayload(definition, payload);
          context.emit(definition, payload);
        }
      }
      return durableFunctionNativeModelEditResult(output);
    },
  });
  const output = result.output;
  // typecast: the transaction stores only JSON and restores the same generic
  // result contract; undefined is represented by returned:false.
  const value = (output.returned ? output.value : undefined) as TResult;
  const lookup = commandLookupPolicy.getStore();
  if (lookup) {
    assertResultLookupCurrent(lookup);
    // Only this owning kernel has checked original owner/input/snapshot or
    // completed a genuinely admitted new writer. No external proof setter.
    lookup.results.add(resultLookupSignature(value));
    if (!result.replayed && lookup.writerAllowed()) lookup.writerCompleted = true;
  }
  return value;
}

/**
 * Creates the lock-free model readers installed around a managed callback.
 * Mutations remain available only through the durable command/edit kernels
 * (and a trigger's `Model.insert` lowering). Readers page with `findPage`
 * inside the invocation that installs them (`withApplicationNativeModelReadClients`):
 * in an owning transaction (a feed page) every page reads in it; over a pool
 * each page is its own short read transaction under the admitted context, as
 * `get` and `find` are. A continuation is refused once the callback settles.
 */
export async function applicationPostgresModelReadClients(
  database:
    | ApplicationPostgresSql
    | ApplicationPostgresTransactionSql
    | string,
  models: readonly ApplicationRuntimeModelContract[],
  context?: PostgresModelCommandMessage<object>['context'],
): Promise<Readonly<Record<string, ApplicationModelCommandParticipantClient>>> {
  const firstModel = models[0];
  if (!firstModel) return Object.freeze({});
  const sql = typeof database === 'string'
    ? await postgresCommandDatabase(firstModel, database)
    : database;
  return applicationPostgresSqlModelReadClients(sql, models, context, {
    assertNoStagedQuery: assertNoStagedModelQuery,
  });
}

/** Framework-owned point read used by generated PostgreSQL managed-model workers. */
export async function readPostgresApplicationManagedModelValue(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  identity: unknown,
): Promise<object | undefined> {
  const current = await lockedModelObject<object, object>(
    transaction,
    model,
    String(identity),
    false,
  );
  return current?.spec;
}

/**
 * Stable keyset scan used only by the explicit managed-model activation
 * migration. Ordinary reconciliation is driven by lifecycle rows, not by
 * repeatedly walking the application table.
 */
export async function scanPostgresApplicationManagedModelValues(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  request: { readonly cursor?: unknown; readonly limit: number },
): Promise<{
  readonly items: readonly { readonly identity: unknown; readonly value: object }[];
  readonly nextCursor?: unknown;
}> {
  if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 10_000) {
    throw new Error(`Managed-model activation scan for ${model.name} requires a limit between 1 and 10000.`);
  }
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    assertScalarNativeIdentity(native.identity, 'managed activation scan');
    const identity = quoteIdentifier(native.identity.column);
    const parameters = request.cursor === undefined ? [] : [request.cursor];
    const where = request.cursor === undefined ? '' : ` WHERE ${identity} > $1`;
    const rows = await transaction.unsafe(
      `SELECT * FROM ${qualifiedModelTable(model)}${where} ORDER BY ${identity} ASC LIMIT ${request.limit + 1}`,
      parameters,
    );
    const page = rows.slice(0, request.limit).map((row) => {
      const value = nativeRowToProperties(model, row as NativeModelRow);
      return { identity: Reflect.get(value, native.identity.property), value };
    });
    const last = page.at(-1);
    return {
      items: page,
      ...(rows.length > request.limit && last
        ? { nextCursor: last.identity }
        : {}),
    };
  }
  const parameters = request.cursor === undefined ? [] : [request.cursor];
  const where = request.cursor === undefined ? '' : ' WHERE id > $1';
  const rows = await transaction.unsafe(
    `SELECT id, spec FROM ${qualifiedModelTable(model)}${where} ORDER BY id ASC LIMIT ${request.limit + 1}`,
    parameters,
  );
  const page = rows.slice(0, request.limit).map((row) => ({
    identity: Reflect.get(row, 'id'),
    value: Reflect.get(row, 'spec') as object,
  }));
  const last = page.at(-1);
  return {
    items: page,
    ...(rows.length > request.limit && last
      ? { nextCursor: last.identity }
      : {}),
  };
}

function applicationEventPartitionKey(
  definition: PostgresModelCommandEventDefinition,
  payload: object,
  fallback: string,
  explicit?: string,
): string {
  const partitionKey = explicit ?? definition.partition?.(payload) ?? fallback;
  if (
    typeof partitionKey !== 'string'
    || partitionKey.length === 0
    || Buffer.byteLength(partitionKey) > 1_024
  ) {
    throw new Error(
      `archimancy-event-partition-invalid: Event ${definition.name}.${definition.version} produced an empty or oversized partition key.`,
    );
  }
  return partitionKey;
}

function applicationOutboxCommandId(command: unknown): string {
  const id = command && typeof command === 'object' ? Reflect.get(command, 'id') : undefined;
  if (typeof id === 'string') return id;
  const operation = (typeof command === 'object' || typeof command === 'function') && command !== null
    ? Reflect.get(command, 'operation')
    : undefined;
  if (!operation || typeof operation !== 'object') throw new Error('archimancy-command-outbox-operation-invalid: Outbox commands must be declared command contracts or registered model operations.');
  const operationId = Reflect.get(operation, 'id');
  const model = Reflect.get(operation, 'model');
  const name = Reflect.get(operation, 'name');
  const kind = Reflect.get(operation, 'operation');
  if (typeof model === 'string' && typeof name === 'string' && (kind === 'create' || kind === 'update' || kind === 'delete')) {
    return `models.${model}.${name}.v1`;
  }
  if (typeof operationId === 'string') return operationId;
  throw new Error('archimancy-command-outbox-operation-invalid: Registered model operation has no durable command identity.');
}

function installCommandEffectGuards(): void {
  if (commandEffectGuardsInstalled) return;
  commandEffectGuardsInstalled = true;
  const originalFetch = globalThis.fetch.bind(globalThis);
  // typecast: the membrane preserves the complete platform fetch signature while adding only a transaction-context guard.
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    assertCommandEffectAllowed('fetch');
    return originalFetch(...args);
  }) as typeof fetch;
  // typecast: the guard installer intentionally reflects optional Node process escape hatches without widening the public runtime type.
  const processGlobals = process as unknown as Record<string, unknown>;
  // typecast: browser-compatible ambient constructors are optional globals, so reflection preserves runtimes where they are absent.
  const ambientGlobals = globalThis as unknown as Record<string, unknown>;
  installGuardedAmbientFunction(processGlobals, 'getBuiltinModule', 'process.getBuiltinModule');
  installGuardedAmbientFunction(processGlobals, 'binding', 'process.binding');
  installGuardedAmbientFunction(processGlobals, '_linkedBinding', 'process._linkedBinding');
  installGuardedAmbientConstructor(ambientGlobals, 'WebSocket', 'WebSocket');
  installGuardedAmbientConstructor(ambientGlobals, 'EventSource', 'EventSource');
}

function installGuardedAmbientFunction(target: Record<string, unknown>, property: string, effect: string): void {
  const original = target[property];
  if (typeof original !== 'function') return;
  target[property] = function guardedAmbientFunction(this: unknown, ...args: readonly unknown[]) {
    assertCommandEffectAllowed(effect);
    return Reflect.apply(original, this, args);
  };
}

function installGuardedAmbientConstructor(target: Record<string, unknown>, property: string, effect: string): void {
  const original = target[property];
  if (typeof original !== 'function') return;
  target[property] = new Proxy(original, {
    apply(callable, thisArgument, argumentsList) {
      assertCommandEffectAllowed(effect);
      return Reflect.apply(callable, thisArgument, argumentsList);
    },
    construct(callable, argumentsList, newTarget) {
      assertCommandEffectAllowed(effect);
      return Reflect.construct(callable, argumentsList, newTarget);
    },
  });
}

export function assertCommandEffectAllowed(effect: string): void {
  const lookup = commandLookupPolicy.getStore();
  const lookupDenied = lookup && (!lookup.active || lookup.failure !== undefined || !lookup.writerAllowed());
  if (commandEffectBoundary.getStore() || lookupDenied) {
    // typecast: framework errors carry a stable machine-readable code in addition to the native Error contract.
    const error = new Error(`archimancy-command-external-effect-forbidden: ${effect} is unavailable while a model command transaction is active. Emit a durable event/command or schedule a task instead.`) as Error & { code: string };
    error.code = 'ARCHIMANCY_COMMAND_EFFECT_FORBIDDEN';
    if (lookupDenied) lookup.failure ??= { error };
    throw error;
  }
}

function commandObservation<TSpec extends object, TStatus extends object, TInput extends object, TOutput extends object>(
  execution: Pick<PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>, 'message' | 'model'>,
  phase: ApplicationCommandObservation['phase'],
  replayed: boolean,
  revision: string,
  linkCurrentState: boolean,
  stateRevision?: ApplicationStateRevisionRef,
  targetKey = execution.message.targetKey,
): ApplicationCommandObservation {
  return {
    commandId: execution.message.id,
    correlationId: execution.message.correlationId ?? execution.message.id,
    ...(execution.message.causationId ? { causationId: execution.message.causationId } : {}),
    target: { model: execution.model.name, key: targetKey },
    phase,
    replayed,
    resultRevision: revision,
    ...(stateRevision
      ? { stateRevision }
      : linkCurrentState
        ? { stateRevision: modelStateRevision(execution.model.name, targetKey, revision) }
        : {}),
  };
}

function modelStateRevision(model: string, target: string, revision: string): ApplicationStateRevisionRef {
  return { authority: 'model', model, target, revision };
}

function durableFunctionNativeModelEditResult(
  value: unknown,
): FunctionNativeModelEditResult {
  if (value === undefined) return { returned: false };
  assertFunctionNativeJsonValue(value, '$', new Set<object>());
  // typecast: the recursive validator proves the complete JSON value before
  // it crosses the durable result boundary.
  return { returned: true, value: value as JsonValue };
}

function assertFunctionNativeJsonValue(
  value: unknown,
  path: string,
  ancestors: Set<object>,
): void {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return;
    throw new Error(
      `archimancy-function-native-result-invalid: ${path} must be a finite JSON number.`,
    );
  }
  if (typeof value !== 'object') {
    throw new Error(
      `archimancy-function-native-result-invalid: ${path} contains non-JSON ${typeof value}.`,
    );
  }
  if (ancestors.has(value)) {
    throw new Error(
      `archimancy-function-native-result-invalid: ${path} contains a cycle.`,
    );
  }
  ancestors.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      assertFunctionNativeJsonValue(item, `${path}[${index}]`, ancestors);
    });
    ancestors.delete(value);
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(
      `archimancy-function-native-result-invalid: ${path} must be a plain JSON object.`,
    );
  }
  for (const [key, item] of Object.entries(value)) {
    assertFunctionNativeJsonValue(item, `${path}.${key}`, ancestors);
  }
  ancestors.delete(value);
}

function modelLifecyclePayload(model: ApplicationRuntimeModelContract, definition: EventDefinition<object>, payload: object, committedSpec: object, revision: string): object {
  const modelName = model.name;
  const expectedPrefix = `models.${modelName}.`;
  if (!definition.name.startsWith(expectedPrefix)) return payload;
  const operation = Reflect.get(payload, 'operation');
  if (operation !== 'create' && operation !== 'update' && operation !== 'delete') {
    return typeof operation === 'string' && Reflect.has(payload, 'result')
      ? { ...payload, current: committedSpec, revision }
      : payload;
  }
  if (operation === 'create') return { ...payload, value: committedSpec, revision };
  if (operation === 'update') return { ...payload, current: committedSpec, revision };
  return { ...payload, revision };
}

function modelCompletionOperation(
  model: ApplicationRuntimeModelContract,
  definition: EventDefinition<object>,
): string {
  const prefix = `models.${model.name}.`;
  const suffix = '.completed';
  if (
    !definition.name.startsWith(prefix)
    || !definition.name.endsWith(suffix)
  ) {
    throw new Error(
      `archimancy-command-completion-event-invalid: ${definition.id} must use ${prefix}<operation>${suffix}.`,
    );
  }
  const operation = definition.name.slice(
    prefix.length,
    -suffix.length,
  );
  if (!/^[$A-Z_a-z][$\w]*$/.test(operation)) {
    throw new Error(
      `archimancy-command-completion-event-invalid: ${definition.id} has invalid operation ${JSON.stringify(operation)}.`,
    );
  }
  return operation;
}

function modelLifecycleOutput(model: ApplicationRuntimeModelContract, commandName: string, output: object, committedSpec: object, revision: string): object {
  if (commandName !== `models.${model.name}.create` && commandName !== `models.${model.name}.update`) return output;
  return { ...output, value: committedSpec, revision };
}

function modelSpecAtRevision<TSpec extends object>(model: ApplicationRuntimeModelContract, spec: TSpec, revision: string): TSpec {
  const revisionProperty = model.storageShape === 'native-relational' ? model.nativeRelational?.revision?.property : undefined;
  if (!revisionProperty) return spec;
  return { ...spec, [revisionProperty]: revision };
}

export interface ApplicationAppendOnlyCommandContract {
  /** Participant model names the command may read (anonymously readable models). */
  readonly readable: readonly string[];
}

function appendOnlyRefusal(model: string, operation: string): Error {
  return Object.assign(new Error(`archimancy-anonymous-intake-append-only: ${operation} on ${model} is refused; an anonymous intake command reads only anonymously readable models and only creates rows in the others.`),
    { code: 'archimancy-anonymous-intake-append-only' });
}

/**
 * Narrows the participant clients of an append-only command in the kernel, so
 * a helper that receives `context.models` cannot step around it: readable
 * participants keep get/query/findPage, the others keep create, and the
 * owning model is not available as a participant at all.
 */
function appendOnlyParticipantClients(
  clients: Readonly<Record<string, ApplicationModelCommandParticipantClient>>,
  appendOnly: ApplicationAppendOnlyCommandContract | undefined,
  owningModel: string,
): Readonly<Record<string, ApplicationModelCommandParticipantClient>> {
  if (!appendOnly) return clients;
  const narrowed: Record<string, ApplicationModelCommandParticipantClient> = {};
  for (const [name, client] of Object.entries(clients)) {
    if (name === owningModel) continue;
    // Rejected promises, like every participant client operation, so `.catch` and `await` both see the refusal.
    const refuse = (operation: string) => () => Promise.reject(appendOnlyRefusal(name, operation));
    narrowed[name] = appendOnly.readable.includes(name)
      ? Object.freeze({ get: (ref: ApplicationModelRef, options?: ApplicationModelParticipantReadOptions) => options?.forEdit
          ? refuse('get for edit')() : client.get(ref), query: client.query, ...(client.findPage ? { findPage: client.findPage } : {}),
        ...(client.count ? { count: client.count } : {}), ...(client.aggregate ? { aggregate: client.aggregate } : {}),
        create: refuse('create'), patch: refuse('patch'), delete: refuse('delete') })
      : Object.freeze({ get: refuse('get'), query: refuse('query'), findPage: refuse('findPage'),
        count: refuse('count'), aggregate: refuse('aggregate'),
        create: client.create, patch: refuse('patch'), delete: refuse('delete') });
  }
  return Object.freeze(narrowed);
}

function participantRefId(model: ApplicationRuntimeModelContract, id: unknown, operation: string): string {
  if (typeof id === 'string') return id;
  const native = model.nativeRelational;
  if (native?.identity.tuple) {
    return withNativeIdentitySubject(model.name, operation, () => encodeNativeIdentity(native.identity, id));
  }
  return String(id);
}

function participantCreateId(
  model: ApplicationRuntimeModelContract,
  input: ApplicationModelCreateInput<object>,
  fallback: () => string,
): string {
  if (input.id !== undefined) return participantRefId(model, input.id, 'create');
  const native = model.nativeRelational;
  if (native?.identity.tuple) {
    return withNativeIdentitySubject(model.name, 'create', () => encodeNativeIdentity(native.identity, nativeIdentityFromRow(native.identity, input.spec)));
  }
  if (native) {
    const raw = Reflect.get(input.spec, native.identity.property);
    if (typeof raw === 'string' && raw.length > 0) return raw;
    if (typeof raw === 'number' || typeof raw === 'bigint') return String(raw);
  }
  return fallback();
}

function commandParticipantClients(
  transaction: ApplicationPostgresTransactionSql,
  execution: Pick<PostgresModelCommandExecution<object, object, object, object>, 'appendOnly' | 'bindingId' | 'createOnlyModels' | 'editModels' | 'historyModels' | 'message' | 'model' | 'models' | 'selfRead' | 'protectedRecordingTime'>,
  scope: string,
  active: () => boolean,
): Readonly<Record<string, ApplicationModelCommandParticipantClient>> {
  const clients: Record<string, ApplicationModelCommandParticipantClient> = {};
  const participantFence: CommandParentFence = { ...(execution.models ? { models: execution.models } : {}),
    ...(execution.editModels ? { editModels: execution.editModels } : {}) };
  for (const model of execution.models ?? []) {
    if (model.name === execution.model.name) {
      if (!execution.selfRead) continue;
      const ownTarget = {
        model: execution.model.name,
        identity: execution.message.targetKey,
      };
      const mutationError = () => {
        throw new Error(`archimancy-command-self-participant-read-only: Model ${model.name} is available through context.models only for related-row reads; mutate the locked target through the handler model.`);
      };
      clients[model.name] = {
        async get(ref, options) {
          assertParticipantClientTransaction(transaction, model.name);
          if (options?.forEdit) mutationError();
          const refId = participantRefId(model, ref.id, 'get');
          const staged = stagedModelRead(model.name, refId, ownTarget);
          assertParticipantClientActive(active, model.name);
          if (!staged) {
            await lockCommandTarget(transaction, model, refId, () => assertParticipantClientActive(active, model.name), 'share', `${model.name}.get`);
          }
          if (staged) return staged;
          const clock = nativeModelRecordingClockFor(transaction);
          const read = () => lockedModelObject<object, object>(transaction, model, refId, 'share');
          return clock ? clock.lock(recordingTargetScope(model, refId), read, () => assertParticipantClientActive(active, model.name)) : read();
        },
        query: async (options) => {
          assertParticipantClientTransaction(transaction, model.name);
          assertNoStagedModelQuery(model.name, ownTarget);
          assertParticipantClientActive(active, model.name);
          const clock = nativeModelRecordingClockFor(transaction);
        const read = prepareLockedModelObjects<object, object>(transaction, model, options, 'share');
          return clock ? clock.query(read, () => assertParticipantClientActive(active, model.name), result => result.items.map(item => recordingTargetScope(model, item.id))) : read();
        },
        findPage: participantModelFindPage(transaction, model, active, ownTarget, 'share'),
        count: async (options) => {
          assertParticipantClientTransaction(transaction, model.name);
          assertNoStagedModelQuery(model.name, ownTarget);
          assertParticipantClientActive(active, model.name);
          return postgresModelCount(transaction, model, options);
        },
        aggregate: async (options) => {
          assertParticipantClientTransaction(transaction, model.name);
          assertNoStagedModelQuery(model.name, ownTarget);
          assertParticipantClientActive(active, model.name);
          return postgresModelAggregate(transaction, model, options);
        },
        create: mutationError,
        patch: mutationError,
        delete: mutationError,
      };
      continue;
    }
    let operation = 0;
    const nextRevision = (purpose: string) => commandDeterministicId(scope, `participant:${model.name}:${operation++}:${purpose}`);
    const currentParticipant = () => {
      assertParticipantClientTransaction(transaction, model.name);
      assertParticipantClientActive(active, model.name);
    };
    const transition = async (change: ModelHistoryChange, before: ApplicationModelObject<object, object> | undefined, after: ApplicationModelObject<object, object>, revision: string) => {
      // The revision sequence keeps its historical numbering: each mutation once took a transition id here.
      nextRevision('transition');
      currentParticipant();
      if (execution.historyModels?.includes(model.name)) {
        await recordModelHistory(transaction, nextRevision('history'), scope, model.name, after.id, change, before, after, revision);
        currentParticipant();
      }
    };
    const completeMutation = <T>(run: () => Promise<T>) => {
      const current = currentParticipant;
      const clock = nativeModelRecordingClockFor(transaction);
      return clock ? clock.mutation(run, current) : run();
    };
    // An append-only (anonymous intake) command holds SELECT only on what it reads, and a row lock needs UPDATE:
    // it reads without row locks, like the anonymous query that serves the same rows.
    // Every other participant read takes shared locks: concurrent readers of one related row
    // proceed together, while a writer of that row waits for them and they wait for it.
    // A read for edit takes the fence exclusively and the row as an edit would, so the edit that
    // follows it in this transaction holds what it needs already and never upgrades a shared fence.
    const rowLocks: ApplicationModelRowLock = execution.appendOnly ? false : 'share';
    const editable = !execution.appendOnly && execution.editModels?.includes(model.name) === true;
    const createOnly = !editable && execution.createOnlyModels?.includes(model.name) === true;
    clients[model.name] = {
      async get(ref, options) {
        assertParticipantClientTransaction(transaction, model.name);
        const refId = participantRefId(model, ref.id, 'get');
        const forEdit = options?.forEdit === true || editable;
        const staged = stagedModelRead(model.name, refId);
        if (staged && forEdit) throw stagedParticipantMutationConflict(model.name, refId);
        assertParticipantClientActive(active, model.name);
        if (staged) return staged;
        const clock = nativeModelRecordingClockFor(transaction);
        const read = async () => {
          // A create-only model has zero update/delete authority in this transaction:
          // reading an existing immutable row must not take an exclusive lock or FOR NO KEY UPDATE,
          // and leaving the fence unacquired allows a subsequent create() on an absent row to take
          // its own exclusive fence without triggering a shared->exclusive fence upgrade.
          if (createOnly && !forEdit) {
            return lockedModelObject<object, object>(transaction, model, refId, false);
          }
          await lockCommandTarget(transaction, model, refId, () => assertParticipantClientActive(active, model.name),
            forEdit ? 'exclusive' : 'share', forEdit ? `${model.name}.get for edit` : `${model.name}.get`);
          return lockedModelObject<object, object>(transaction, model, refId, forEdit ? 'no-key-update' : rowLocks);
        };
        return clock ? clock.lock(recordingTargetScope(model, refId), read, () => assertParticipantClientActive(active, model.name)) : read();
      },
      query: async (options) => {
        assertParticipantClientTransaction(transaction, model.name);
        assertNoStagedModelQuery(model.name);
        assertParticipantClientActive(active, model.name);
        const clock = nativeModelRecordingClockFor(transaction);
        const read = prepareLockedModelObjects<object, object>(transaction, model, options, rowLocks);
        return clock ? clock.query(read, () => assertParticipantClientActive(active, model.name), result => result.items.map(item => recordingTargetScope(model, item.id))) : read();
      },
      findPage: participantModelFindPage(transaction, model, active, undefined, rowLocks),
      count: async (options) => {
        assertParticipantClientTransaction(transaction, model.name);
        assertNoStagedModelQuery(model.name);
        assertParticipantClientActive(active, model.name);
        return postgresModelCount(transaction, model, options);
      },
      aggregate: async (options) => {
        assertParticipantClientTransaction(transaction, model.name);
        assertNoStagedModelQuery(model.name);
        assertParticipantClientActive(active, model.name);
        return postgresModelAggregate(transaction, model, options);
      },
      async create(input) {
        assertParticipantClientTransaction(transaction, model.name);
        const resolvedId = participantCreateId(model, input, () => nextRevision('id'));
        if (stagedModelRead(model.name, resolvedId)) {
          throw stagedParticipantMutationConflict(model.name, resolvedId);
        }
        assertParticipantClientActive(active, model.name);
        return completeMutation(async () => {
          const revision = nextRevision('create');
          const created = {
            id: resolvedId,
            spec: modelSpecAtTrustedAccess(model, input.spec, execution.message.context),
            revision,
          };
          await lockCommandTarget(transaction, model, created.id, () => assertParticipantClientActive(active, model.name), 'exclusive', `${model.name}.create`);
          currentParticipant();
          nativeModelRecordingClockFor(transaction)?.beforeMutation(execution.protectedRecordingTime === true);
          const inserted = await insertModelObject(transaction, model, created, false, { ...participantFence, afterLock: () => assertParticipantClientActive(active, model.name) });
          currentParticipant();
          if (model.nativeRelational?.identity.tuple) {
            const row = inserted[0];
            if (!row || typeof row !== 'object') throw new Error('archimancy-native-tuple-insert-return-missing');
            // typecast: INSERT RETURNING * returned this registered native table.
            created.spec = nativeRowToProperties(model, row as NativeModelRow);
            if (encodeNativeIdentity(model.nativeRelational.identity, nativeIdentityFromRow(model.nativeRelational.identity, created.spec)) !== created.id) throw new Error('archimancy-native-identity-mutation-forbidden');
            if (!model.nativeRelational.revision) Reflect.deleteProperty(created, 'revision');
          }
          await recordManagedModelDesired(transaction, model, created.id, created.spec, nativeModelRecordingClockFor(transaction)?.value ?? execution.message.recordedAt ?? new Date().toISOString());
          currentParticipant();
          nextRevision('missing-before-create');
          await transition('insert', undefined, created, revision);
          currentParticipant();
          await recordGenericModelChange(transaction, model, created.id, revision, execution.message.context, {}, created.spec, 'insert');
          currentParticipant();
          return created;
        });
      },
      async patch(ref, patch) {
        assertParticipantClientTransaction(transaction, model.name);
        const refId = participantRefId(model, ref.id, 'update');
        if (stagedModelRead(model.name, refId)) {
          throw stagedParticipantMutationConflict(model.name, refId);
        }
        assertParticipantClientActive(active, model.name);
        return completeMutation(async () => {
          await lockCommandTarget(transaction, model, refId, () => assertParticipantClientActive(active, model.name), 'exclusive', `${model.name}.patch`);
          currentParticipant();
          const clock = nativeModelRecordingClockFor(transaction);
          const read = () => lockedModelObject<object, object>(transaction, model, refId, 'no-key-update');
          const before = await (clock ? clock.lock(recordingTargetScope(model, refId), read, () => assertParticipantClientActive(active, model.name)) : read());
          currentParticipant();
          if (!before) throw new Error(`archimancy-command-participant-missing: Model ${model.name}/${refId} does not exist.`);
          nativeModelRecordingClockFor(transaction)?.beforeMutation(execution.protectedRecordingTime === true);
          const revision = nextRevision('patch');
          const clearedProperties = new Set<string>();
          const after = {
            id: before.id,
            spec: applyApplicationModelUpdatePatch(
              model,
              before.spec,
              patch.spec ?? {},
              clearedProperties,
            ),
            ...(before.status || patch.status ? { status: { ...(before.status ?? {}), ...(patch.status ?? {}) } } : {}),
            revision,
          };
          await updateModelObject(transaction, model, before, after, true, { ...participantFence, afterLock: () => assertParticipantClientActive(active, model.name) }, clearedProperties);
          currentParticipant();
          await recordManagedModelDesired(transaction, model, after.id, after.spec, nativeModelRecordingClockFor(transaction)?.value ?? execution.message.recordedAt ?? new Date().toISOString());
          currentParticipant();
          await transition('update', before, after, revision);
          currentParticipant();
          await recordGenericModelChange(transaction, model, after.id, revision, execution.message.context, before.spec, after.spec, 'update', clearedProperties);
          currentParticipant();
          return after;
        });
      },
      async delete(ref) {
        assertParticipantClientTransaction(transaction, model.name);
        const refId = participantRefId(model, ref.id, 'delete');
        if (stagedModelRead(model.name, refId)) {
          throw stagedParticipantMutationConflict(model.name, refId);
        }
        assertParticipantClientActive(active, model.name);
        return completeMutation(async () => {
          await lockCommandTarget(transaction, model, refId, () => assertParticipantClientActive(active, model.name), 'exclusive', `${model.name}.delete`);
          currentParticipant();
          const clock = nativeModelRecordingClockFor(transaction);
          const read = () => lockedModelObject<object, object>(transaction, model, refId, true);
          const before = await (clock ? clock.lock(recordingTargetScope(model, refId), read, () => assertParticipantClientActive(active, model.name)) : read());
          currentParticipant();
          if (!before) return;
          nativeModelRecordingClockFor(transaction)?.beforeMutation(execution.protectedRecordingTime === true);
          const revision = nextRevision('delete');
          await recordManagedModelDeletion(transaction, model, before.id, before.spec, nativeModelRecordingClockFor(transaction)?.value ?? execution.message.recordedAt ?? new Date().toISOString());
          currentParticipant();
          await deleteModelObject(transaction, model, before, true);
          currentParticipant();
          await transition('delete', before, { id: before.id, spec: {}, revision }, revision);
          currentParticipant();
          await recordGenericModelChange(transaction, model, before.id, revision, execution.message.context, before.spec, {}, 'delete');
          currentParticipant();
        });
      },
    };
  }
  for (const model of execution.models ?? []) {
    const client = clients[model.name];
    if (client && model.storageShape === 'native-relational' && model.nativeRelational) bindApplicationNativeModelIdentity(client, model.nativeRelational.identity, model.nativeRelational.columns.find(column => column.property === model.nativeRelational?.identity.property)?.logicalType);
  }
  return clients;
}

function participantModelFindPage(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  active: () => boolean,
  exclude?: Readonly<{ model: string; identity: string }>,
  rowLocks: ApplicationModelRowLock = true,
): (options: ApplicationModelFindPageOptions<object>) => Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>> {
  const participant = Object.freeze({});
  const page = transactionModelFindPage(model, () => {
    assertParticipantClientTransaction(transaction, model.name);
    assertParticipantClientActive(active, model.name);
    assertNoStagedModelQuery(model.name, exclude);
  }, rowLocks);
  return options => page(transaction, participant, options);
}

function assertParticipantClientTransaction(
  transaction: ApplicationPostgresTransactionSql,
  model: string,
): void {
  if (functionNativePostgresTransaction.getStore()?.transaction !== transaction) {
    throw new Error(
      `archimancy-command-participant-transaction-mismatch: Model ${model} participant belongs to another transaction authority.`,
    );
  }
}

function assertParticipantClientActive(active: () => boolean, model: string): void {
  if (!active()) {
    throw new Error(
      `archimancy-command-participant-expired: Model ${model} participant is no longer owned by an active awaited command handler.`,
    );
  }
}

function stagedModelRead(
  model: string,
  identity: string,
  exclude?: Readonly<{ model: string; identity: string }>,
): ApplicationModelObject<object, object> | undefined {
  const reads = functionNativeStagedModelReads.getStore();
  if (!reads) return undefined;
  for (let index = reads.length - 1; index >= 0; index -= 1) {
    const candidate = reads[index];
    if (candidate?.model === model && candidate.identity === identity) {
      if (functionNativePostgresTransaction.getStore()?.transaction !== candidate.transaction) {
        throw new Error(
          `archimancy-command-staged-parent-transaction-mismatch: Staged parent ${model}/${identity} belongs to another transaction authority.`,
        );
      }
      if (!candidate.active()) {
        throw new Error(
          `archimancy-command-staged-parent-expired: Staged parent ${model}/${identity} is no longer owned by an active awaited command handler.`,
        );
      }
      if (exclude?.model === candidate.model && exclude.identity === candidate.identity) {
        continue;
      }
      return candidate.read();
    }
  }
  return undefined;
}

function assertNoStagedModelQuery(
  model: string,
  exclude?: Readonly<{ model: string; identity: string }>,
): void {
  const matching = functionNativeStagedModelReads.getStore()?.filter(candidate => candidate.model === model) ?? [];
  if (matching.some(candidate => (
    functionNativePostgresTransaction.getStore()?.transaction !== candidate.transaction
  ))) {
    throw new Error(
      `archimancy-command-staged-parent-transaction-mismatch: Staged parent model ${model} belongs to another transaction authority.`,
    );
  }
  if (matching.some(candidate => !candidate.active())) {
    throw new Error(
      `archimancy-command-staged-parent-expired: Staged parent model ${model} is no longer owned by an active awaited command handler.`,
    );
  }
  const candidates = matching.filter(candidate => (
    !(exclude?.model === candidate.model && exclude.identity === candidate.identity)
  ));
  if (candidates.length > 0) {
    throw new Error(
      `archimancy-command-staged-participant-query-unsupported: Model ${model} has a staged parent row; use get() with its exact identity inside the nested registered operation.`,
    );
  }
}

function stagedParticipantMutationConflict(model: string, identity: string): Error {
  return new Error(
    `archimancy-command-staged-participant-mutation-conflict: Nested operation cannot mutate staged parent ${model}/${identity}.`,
  );
}

export function isDurableCommandRejectedError(error: unknown): error is DurableCommandRejectedError {
  return error instanceof DurableCommandRejectedError
    || Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'archimancy-command-rejected');
}

async function recordCommandRejection<TInput extends object>(
  transaction: ApplicationPostgresTransactionSql,
  execution: Pick<PostgresModelCommandExecution<object, object, TInput, object>, 'bindingId' | 'message' | 'model' | 'protectedRecordingTime'>,
  scope: string,
  rejection: { readonly name: string; readonly payload: object },
  revision: string,
  inboxRecorded = false,
): Promise<void> {
  nativeModelRecordingClockFor(transaction)?.beforeTerminalWrite();
  if (!inboxRecorded) {
    await transaction.unsafe(
      'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, authorization_receipt, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, COALESCE($9::timestamptz, now()))',
      [scope, execution.bindingId, execution.model.name, execution.message.targetKey, execution.message.idempotencyKey, execution.message.id, postgresJson(transaction, execution.message.input), execution.message.authorizationReceipt ? postgresJson(transaction, execution.message.authorizationReceipt) : null, nativeModelRecordingClockFor(transaction)?.value ?? null],
    );
  }
  await transaction.unsafe(
    'INSERT INTO archimancy_command_results (scope, output, error, model_revision, completed_at) VALUES ($1, NULL, $2::jsonb, $3, COALESCE($4::timestamptz, now()))',
    [scope, postgresJson(transaction, rejection), revision, nativeModelRecordingClockFor(transaction)?.value ?? null],
  );
}

function durableRejection(value: unknown): { readonly name: string; readonly payload: object } {
  if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'name') !== 'string' || !Reflect.get(value, 'payload') || typeof Reflect.get(value, 'payload') !== 'object') {
    throw new Error('archimancy-command-result-error-invalid: Durable command error is malformed.');
  }
  // typecast: the durable error shape was checked field-by-field at the Postgres boundary.
  return value as { readonly name: string; readonly payload: object };
}


function validateJsonMessageSchema(schema: JsonObject | undefined, value: unknown, name: string): void {
  if (!schema) return;
  // typecast: durable payloads cross a JSON boundary and this schema validator rejects incompatible values before commit.
  const result = normalizeSchema<object>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: name }, schema }, name).validate(value as JsonValue);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(`archimancy-message-schema-invalid: ${name}: ${result.error.message}`, result.error);
  }
}

function postgresRetryMaxAttempts(policy: ApplicationRetryPolicy | undefined): number {
  const retry = policy ?? {
    mode: 'boundedExponentialBackoff',
    maxAttempts: 5,
  };
  return retry.mode === 'never' ? 1 : Math.max(1, retry.maxAttempts ?? 5);
}

function postgresModelTelemetryBoundary<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>,
  transactionAttempt: number,
): import('./application-telemetry-runtime.js').ApplicationTelemetryBoundary {
  const deliveryAttempt = Math.max(1, execution.message.attempt ?? 1);
  const attemptsPerDelivery = execution.transaction
    ? 1
    : postgresRetryMaxAttempts(execution.retry);
  const attempt = ((deliveryAttempt - 1) * attemptsPerDelivery)
    + Math.max(1, transactionAttempt);
  return {
    kind: 'model',
    identity: execution.bindingId,
    execution: `model:${execution.message.id}`,
    definition: `${execution.command.name}.${execution.command.version}`,
    instance: execution.message.id,
    attempt,
    invocation: attempt > 1 ? 'retry' : 'live',
    relationship: execution.message.telemetry
      ? 'asynchronous'
      : 'synchronous',
    ...(execution.message.telemetry
      ? { parent: execution.message.telemetry }
      : {}),
    attributes: {
      'archimancy.model.delivery_attempt': deliveryAttempt,
      'archimancy.model.transaction_attempt': Math.max(1, transactionAttempt),
    },
  };
}

class ApplicationModelRejectedTelemetrySignal extends Error {
  override readonly name = 'ApplicationModelRejected';

  constructor(readonly outcome: RejectedCommandOutcome) {
    super('The model transaction produced a durable rejected outcome.');
  }
}

async function runPostgresModelTelemetryBoundary<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
>(
  execution: PostgresModelCommandExecution<TSpec, TStatus, TInput, TOutput>,
  transactionAttempt: number,
  execute: () => Promise<
    | PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>
    | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>
    | RejectedCommandOutcome
  >,
): Promise<
  | PostgresModelCommandResultWithSnapshot<TSpec, TStatus, TOutput>
  | PostgresModelCommandResultWithoutSnapshot<TSpec, TStatus, TOutput>
  | RejectedCommandOutcome
> {
  try {
    return await runApplicationTelemetryBoundary(
      postgresModelTelemetryBoundary(execution, transactionAttempt),
      async () => {
        const outcome = await execute();
        if ('rejected' in outcome) {
          throw new ApplicationModelRejectedTelemetrySignal(outcome);
        }
        return outcome;
      },
    );
  } catch (error) {
    if (error instanceof ApplicationModelRejectedTelemetrySignal) {
      return error.outcome;
    }
    throw error;
  }
}

/** @internal Exported for its focused regression; not a package entry point. */
export async function retryPostgresCommandTransaction<TResult>(operation: (attempt: number) => Promise<TResult>, policy: ApplicationRetryPolicy | undefined, subject: string): Promise<TResult> {
  const retry = policy ?? { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 10, maxDelayMs: 250 };
  const maxAttempts = postgresRetryMaxAttempts(retry);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      const refusal = applicationDatabaseRefusal(error);
      if (refusal) {
        // A concurrent writer can cause a unique, foreign-key or exclusion
        // violation that current state no longer repeats; give exactly one
        // fresh attempt. A repeated or state-independent refusal is permanent.
        if (attempt === 1 && attempt < maxAttempts && isStateDependentApplicationDatabaseRefusal(refusal)) continue;
        throw error instanceof ApplicationDatabaseRefusedError ? error : new ApplicationDatabaseRefusedError(refusal, subject, { cause: error });
      }
      if (attempt >= maxAttempts || !isRetryablePostgresTransactionError(error)) throw error;
      const initial = Math.max(1, retry.initialDelayMs ?? 10);
      const maximum = Math.max(initial, retry.maxDelayMs ?? 250);
      const delay = Math.min(maximum, initial * (2 ** Math.max(0, attempt - 1)));
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export function isRetryablePostgresTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = Reflect.get(error, 'code');
  return code === '40P01' || code === '40001' || code === 'ARCHIMANCY_CONCURRENT_MODIFICATION';
}

function concurrentCommandModification(): Error & { readonly code: string } {
  // typecast: this internal retry signal carries the same code shape inspected by the transaction retry classifier.
  const error = new Error('archimancy-command-concurrent-modification: Model revision changed while a concurrent command was executing; retrying against current state.') as Error & { code: string };
  error.code = 'ARCHIMANCY_CONCURRENT_MODIFICATION';
  return error;
}

function postgresCommandDatabase(model: ApplicationRuntimeModelContract, databaseUrl: string | undefined): Promise<ApplicationPostgresSql> {
  const url = databaseUrl ?? process.env[model.connectionEnvName];
  if (!url) {
    throw new Error(`archimancy-transactional-database-missing-credentials: Command processor for ${model.name} requires ${model.connectionEnvName}.`);
  }
  const key = `${model.connectionEnvName}:${url}`;
  const current = commandConnections.get(key);
  if (current) {
    return current;
  }
  const client = createApplicationPostgresSql(url);
  commandConnections.set(key, client);
  return client;
}

/** @internal Existing managed find semantics, restricted to the notification status lookup. */
export async function readPostgresApplicationNotificationStatusRows(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  id: string,
): Promise<readonly { readonly value: object }[]> {
  if (model.name !== 'NotificationRequest' || model.tableName !== 'archimancy_notification_requests'
    || model.storageShape !== 'native-relational' || !model.nativeRelational?.access) {
    throw new Error('Notification status requires its scoped PostgreSQL request model.');
  }
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) {
    throw new Error('Notification status requires a bounded request ID.');
  }
  const page = await lockedModelObjects<object, object>(transaction, model, { where: { id }, limit: 2 }, false);
  return page.items.map(item => ({ value: item.spec }));
}

async function assertManagedModelCreationAllowed(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  identity: string,
): Promise<void> {
  if (!model.managed) return;
  const rows = await transaction.unsafe(
    `SELECT deletion_timestamp, finalizers
     FROM archimancy_managed_model_lifecycle
     WHERE application_id = $1 AND model_name = $2 AND identity_key = $3`,
    [model.managed.applicationId, model.name, applicationManagedModelIdentityKey(identity)],
  );
  if (!rows[0]) return;
  throw new Error(
    `archimancy-managed-model-deletion-in-progress: ${model.name}/${identity} cannot be recreated until terminal finalization removes its retained domain row.`,
  );
}

function commandTarget<TSpec extends object, TStatus extends object>(
  before: ApplicationModelObject<TSpec, TStatus>,
  patch: (patch: ApplicationModelPatch<TSpec, TStatus>) => void,
  spec: () => TSpec,
  status: () => TStatus | undefined,
  remove: () => void,
): ApplicationModelCommandTarget<TSpec, TStatus> {
  return {
    id: before.id,
    identity: before.id,
    get value() {
      return spec();
    },
    get spec() {
      return spec();
    },
    get status() {
      return status();
    },
    ...(before.revision ? { revision: before.revision } : {}),
    patch,
    delete: remove,
  };
}

async function insertModelObject<TSpec extends object, TStatus extends object>(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  value: ApplicationModelObject<TSpec, TStatus>,
  ignoreConflict: boolean,
  parents: CommandParentFence,
): Promise<readonly unknown[]> {
  await fenceForeignKeyParents(transaction, parents, model, value.spec);
  if (model.storageShape !== 'native-relational') {
    return transaction.unsafe(
      `INSERT INTO ${qualifiedModelTable(model)} (id, spec, status, revision, created_at, updated_at) VALUES ($1, $2::jsonb, NULL, $3, COALESCE($4::timestamptz, now()), COALESCE($4::timestamptz, now()))${ignoreConflict ? ' ON CONFLICT (id) DO NOTHING' : ''} RETURNING id`,
      [value.id, postgresJson(transaction, value.spec), value.revision ?? '', nativeModelRecordingClockFor(transaction)?.value ?? null],
    );
  }
  const native = requiredNativeRelationalContract(model);
  const keyValues = decodeNativeIdentity(native.identity, value.id);
  const identityProperties = native.identity.tuple
    ? Object.fromEntries(nativeIdentityFields(native.identity).map((field, index) => [field.property, keyValues[index]]))
    : { [native.identity.property]: Reflect.get(value.spec, native.identity.property) ?? value.id };
  if (native.identity.tuple && nativeIdentityFields(native.identity).every(field => Object.hasOwn(value.spec, field.property))
    && encodeNativeIdentity(native.identity, nativeIdentityFromRow(native.identity, value.spec)) !== value.id) {
    throw new Error('archimancy-native-identity-mutation-forbidden');
  }
  const properties = { ...value.spec, ...identityProperties, ...(native.revision && value.revision ? { [native.revision.property]: value.revision } : {}) };
  const entries = native.columns.filter(({ property }) => Reflect.get(properties, property) !== undefined);
  if (entries.length === 0) throw new Error(`Native model ${model.name} initialization produced no insertable fields.`);
  const columns = entries.map(({ column }) => quoteIdentifier(column)).join(', ');
  const placeholders = entries.map((_entry, index) => `$${index + 1}`).join(', ');
  const parameters = entries.map(column => nativePostgresModelValue(transaction, Reflect.get(properties, column.property), column));
  return transaction.unsafe(`INSERT INTO ${qualifiedModelTable(model)} (${columns}) VALUES (${placeholders})${ignoreConflict ? ` ON CONFLICT (${nativeIdentityProjection(native.identity)}) DO NOTHING` : ''} RETURNING *`, parameters);
}

async function updateModelObject<TSpec extends object, TStatus extends object>(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  before: ApplicationModelObject<TSpec, TStatus>,
  after: ApplicationModelObject<TSpec, TStatus>,
  locked: boolean,
  parents: CommandParentFence,
  clearedProperties: ReadonlySet<string> = new Set(),
): Promise<readonly unknown[]> {
  await fenceForeignKeyParents(transaction, parents, model, after.spec, before.spec, clearedProperties);
  if (model.storageShape !== 'native-relational') {
    return transaction.unsafe(
      `UPDATE ${qualifiedModelTable(model)} SET spec = $2::jsonb, status = $3::jsonb, revision = $4, updated_at = COALESCE($5::timestamptz, now()) WHERE id = $1${locked ? '' : ' AND revision = $6'} RETURNING id`,
      locked
        ? [after.id, postgresJson(transaction, after.spec), postgresJson(transaction, after.status ?? null), after.revision ?? '', nativeModelRecordingClockFor(transaction)?.value ?? null]
        : [after.id, postgresJson(transaction, after.spec), postgresJson(transaction, after.status ?? null), after.revision ?? '', nativeModelRecordingClockFor(transaction)?.value ?? null, before.revision ?? ''],
    );
  }
  const native = requiredNativeRelationalContract(model);
  assertNativeIdentityUnchanged(native.identity, before.spec, after.spec);
  if (native.identity.tuple && (encodeNativeIdentity(native.identity, nativeIdentityFromRow(native.identity, before.spec)) !== before.id
    || encodeNativeIdentity(native.identity, nativeIdentityFromRow(native.identity, after.spec)) !== after.id)) throw new Error('archimancy-native-identity-mutation-forbidden');
  const revision = native.revision;
  if (!revision && !locked) {
    throw new Error(
      `Native model ${model.name} cannot execute concurrent durable commands without a revision column; use serial ordering or declare a revision column.`,
    );
  }
  // Persist only semantic changes, while always advancing a declared revision
  // column: SQL NULL and a retained JSON null both hydrate to `null`, so
  // rewriting an untouched column could change its stored form.
  const mutable = applicationNativeModelMutableColumns(
    model,
    before.spec,
    after.spec,
    clearedProperties,
  );
  if (mutable.length === 0) {
    // Under a serial lock the row was already locked or inserted in this transaction.
    if (locked) return [before];
    const predicate = nativeIdentityPredicate(native.identity, after.id);
    return transaction.unsafe(`SELECT ${nativeIdentityProjection(native.identity)} FROM ${qualifiedModelTable(model)} WHERE ${predicate.sql}`, predicate.parameters as never[]);
  }
  const parameters = mutable.map(column =>
    column.property === revision?.property
      ? after.revision
      : clearedProperties.has(column.property)
        ? null
        : nativePostgresModelValue(transaction, Reflect.get(after.spec, column.property), column),
  );
  const assignments = mutable.map(({ column }, index) => `${quoteIdentifier(column)} = $${index + 1}`).join(', ');
  const key = nativeIdentityPredicate(native.identity, after.id, parameters.length);
  parameters.push(...key.parameters);
  let predicate = key.sql;
  if (!locked && revision) {
    parameters.push(before.revision ?? '');
    predicate += ` AND ${quoteIdentifier(revision.column)} = $${parameters.length}`;
  }
  // typecast: all values come from a schema-validated native row; postgres-js binds them as parameters rather than interpolating SQL.
  return transaction.unsafe(`UPDATE ${qualifiedModelTable(model)} SET ${assignments} WHERE ${predicate} RETURNING ${nativeIdentityProjection(native.identity)}`, parameters as never[]);
}

async function deleteModelObject<TSpec extends object, TStatus extends object>(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  before: ApplicationModelObject<TSpec, TStatus>,
  locked: boolean,
): Promise<readonly unknown[]> {
  if (model.storageShape !== 'native-relational') {
    const parameters: unknown[] = [before.id];
    let predicate = 'id = $1';
    if (!locked) {
      parameters.push(before.revision ?? '');
      predicate += ` AND revision = $${parameters.length}`;
    }
    return transaction.unsafe(`DELETE FROM ${qualifiedModelTable(model)} WHERE ${predicate} RETURNING id`, parameters as never[]);
  }
  const native = requiredNativeRelationalContract(model);
  if (native.identity.tuple && encodeNativeIdentity(native.identity, nativeIdentityFromRow(native.identity, before.spec)) !== before.id) throw new Error('archimancy-native-identity-mutation-forbidden');
  const key = nativeIdentityPredicate(native.identity, before.id);
  const parameters: unknown[] = [...key.parameters];
  let predicate = key.sql;
  if (!locked) {
    if (!native.revision) throw new Error(`Native model ${model.name} cannot execute concurrent durable deletion without a revision column.`);
    parameters.push(before.revision ?? '');
    predicate += ` AND ${quoteIdentifier(native.revision.column)} = $${parameters.length}`;
  }
  return transaction.unsafe(`DELETE FROM ${qualifiedModelTable(model)} WHERE ${predicate} RETURNING ${nativeIdentityProjection(native.identity)}`, parameters as never[]);
}

/** Framework-owned terminal deletion used by the PostgreSQL managed-model store. */
export async function deletePostgresApplicationManagedModelValue(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  identity: unknown,
): Promise<void> {
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    const key = withNativeIdentitySubject(model.name, 'delete',
      () => nativeIdentityPredicate(native.identity, encodeNativeIdentity(native.identity, identity)));
    await transaction.unsafe(`DELETE FROM ${qualifiedModelTable(model)} WHERE ${key.sql}`, key.parameters as never[]);
    return;
  }
  await transaction.unsafe(
    `DELETE FROM ${qualifiedModelTable(model)} WHERE id = $1`,
    [identity],
  );
}

function durableModelSnapshot<TSpec extends object, TStatus extends object>(value: unknown, id: string, revision: string): ApplicationModelObject<TSpec, TStatus> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const spec = Reflect.get(value, 'spec');
  if (!spec || typeof spec !== 'object') return undefined;
  const status = Reflect.get(value, 'status');
  return {
    id,
    spec: spec as TSpec,
    ...(status && typeof status === 'object' ? { status: status as TStatus } : {}),
    revision,
  };
}

function modelSpecAtTrustedAccess<TSpec extends object>(
  model: ApplicationRuntimeModelContract,
  spec: TSpec,
  context: PostgresModelCommandMessage<object>['context'],
): TSpec {
  const access = model.nativeRelational?.access;
  if (!access) return spec;
  const value = context?.values[access.context];
  if (value === undefined) {
    throw new Error(
      `archimancy-command-trusted-context-missing: Native model ${model.name} requires trusted context ${access.context}.`,
    );
  }
  return { ...spec, [access.property]: value };
}

function assertScopedNativeIdentityAtCommit(
  model: ApplicationRuntimeModelContract,
  targetKey: string,
  before: object,
  staged: object,
  input: object,
  context: PostgresModelCommandMessage<object>['context'],
  operation: PostgresModelCommandExecution<object, object, object, object>['operation'],
): void {
  const identityPolicy = model.nativeRelational?.identityPolicy;
  if (!identityPolicy) return;
  const scope = context?.values[identityPolicy.context];
  const opaque = Reflect.get(staged, identityPolicy.opaqueProperty);
  const access = model.nativeRelational?.access;
  if (!access || access.context !== identityPolicy.context
    || typeof scope !== 'string' || !scope || typeof opaque !== 'string' || !opaque) {
    throw new Error(`archimancy-scoped-identity-admission-invalid: Native model ${model.name} requires admitted scalar context and original opaque ID.`);
  }
  const expected = `archimancy.scoped-scalar.v1:${Buffer.from(JSON.stringify([scope, opaque]), 'utf8').toString('base64url')}`;
  if (targetKey !== expected
    || Reflect.get(staged, model.nativeRelational.identity.property) !== expected
    || Reflect.get(staged, access.property) !== scope
    || (operation === 'create' && Reflect.get(input, identityPolicy.opaqueProperty) !== opaque)
    || (operation !== 'create' && Reflect.get(before, identityPolicy.opaqueProperty) !== opaque)) {
    throw new Error(`archimancy-scoped-identity-invariant: Native model ${model.name} cannot change its canonical key, original opaque ID, or admitted scope.`);
  }
}

interface ManagedModelLifecycleRow {
  readonly uid: unknown;
  readonly generation: unknown;
  readonly resource_version: unknown;
  readonly desired_digest: unknown;
  readonly status_schema_version: unknown;
  readonly deletion_timestamp: unknown;
  readonly finalizers: unknown;
}

async function recordManagedModelDesired(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  identity: string,
  value: object,
  now: string,
): Promise<void> {
  const managed = model.managed;
  if (!managed) return;
  const identityKey = applicationManagedModelIdentityKey(identity);
  const desired = managedModelDesiredValue(model, value);
  const desiredDigest = applicationManagedModelDesiredDigest(desired);
  const rows = await transaction.unsafe(
    `SELECT uid, generation, resource_version, desired_digest, status_schema_version, deletion_timestamp, finalizers
     FROM archimancy_managed_model_lifecycle
     WHERE application_id = $1 AND model_name = $2 AND identity_key = $3
     FOR UPDATE`,
    [managed.applicationId, model.name, identityKey],
  );
  const current = rows[0] as ManagedModelLifecycleRow | undefined;
  if (!current) {
    const inserted = await transaction.unsafe(
      `INSERT INTO archimancy_managed_model_lifecycle (
        application_id, model_name, identity_key, identity, uid, generation,
        desired_digest, resource_version, status_schema_version, status, created_at, invalidated
      ) VALUES ($1, $2, $3, $4::jsonb, $5::uuid, 1, $6, 1, $7, $8::jsonb, $9::timestamptz, true)
      RETURNING generation, resource_version`,
      [managed.applicationId, model.name, identityKey, postgresJson(transaction, identity), randomUUID(), desiredDigest, managed.statusSchemaVersion, postgresJson(transaction, managed.initialStatus), now],
    );
    await recordManagedModelInvalidation(transaction, managed.applicationId, model.name, identityKey, inserted[0], now);
    return;
  }
  if (String(current.status_schema_version) !== managed.statusSchemaVersion) {
    throw new Error(
      `archimancy-managed-model-status-migration-required: ${model.name}/${identityKey} has status schema ${String(current.status_schema_version)}, but ${managed.statusSchemaVersion} is required.`,
    );
  }
  if (current.deletion_timestamp) {
    const finalizers = postgresStringArray(current.finalizers, 'managed-model finalizers');
    if (finalizers.length > 0) {
      throw new Error(
        `archimancy-managed-model-deletion-in-progress: ${model.name}/${identityKey} cannot be recreated while finalizers remain.`,
      );
    }
    const replaced = await transaction.unsafe(
      `UPDATE archimancy_managed_model_lifecycle SET
        identity = $4::jsonb, uid = $5::uuid, generation = 1, desired_digest = $6,
        resource_version = 1, status = $7::jsonb, conditions = '[]'::jsonb,
        finalizers = '[]'::jsonb, created_at = $8::timestamptz,
        deletion_timestamp = NULL, deletion_value = NULL, next_due_at = NULL,
        invalidated = true, lease_fence = 0, lease_expires_at = NULL,
        reconcile_id = NULL, attempt = 0, last_error = NULL
       WHERE application_id = $1 AND model_name = $2 AND identity_key = $3
       RETURNING generation, resource_version`,
      [managed.applicationId, model.name, identityKey, postgresJson(transaction, identity), randomUUID(), desiredDigest, postgresJson(transaction, managed.initialStatus), now],
    );
    await recordManagedModelInvalidation(transaction, managed.applicationId, model.name, identityKey, replaced[0], now);
    return;
  }
  if (String(current.desired_digest) === desiredDigest) return;
  const updated = await transaction.unsafe(
    `UPDATE archimancy_managed_model_lifecycle SET
      identity = $4::jsonb, desired_digest = $5, generation = generation + 1,
      resource_version = resource_version + 1, invalidated = true,
      next_due_at = NULL, lease_expires_at = NULL, reconcile_id = NULL
     WHERE application_id = $1 AND model_name = $2 AND identity_key = $3
     RETURNING generation, resource_version`,
    [managed.applicationId, model.name, identityKey, postgresJson(transaction, identity), desiredDigest],
  );
  await recordManagedModelInvalidation(transaction, managed.applicationId, model.name, identityKey, updated[0], now);
}

async function recordManagedModelDeletion(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  identity: string,
  value: object,
  now: string,
): Promise<void> {
  const managed = model.managed;
  if (!managed) return;
  await recordManagedModelDesired(transaction, model, identity, value, now);
  const identityKey = applicationManagedModelIdentityKey(identity);
  const rows = await transaction.unsafe(
    `UPDATE archimancy_managed_model_lifecycle SET
      deletion_timestamp = COALESCE(deletion_timestamp, $4::timestamptz),
      deletion_value = COALESCE(deletion_value, $5::jsonb), invalidated = true,
      resource_version = CASE WHEN deletion_timestamp IS NULL THEN resource_version + 1 ELSE resource_version END,
      next_due_at = NULL, lease_expires_at = NULL, reconcile_id = NULL
     WHERE application_id = $1 AND model_name = $2 AND identity_key = $3
     RETURNING generation, resource_version`,
    [managed.applicationId, model.name, identityKey, now, postgresJson(transaction, value)],
  );
  await recordManagedModelInvalidation(transaction, managed.applicationId, model.name, identityKey, rows[0], now);
}

async function recordManagedModelInvalidation(
  transaction: ApplicationPostgresTransactionSql,
  applicationId: string,
  model: string,
  identityKey: string,
  row: Readonly<Record<string, unknown>> | undefined,
  now: string,
): Promise<void> {
  if (!row) throw new Error(`archimancy-managed-model-lifecycle-write-missing: ${model}/${identityKey} was not persisted.`);
  await transaction.unsafe(
    `INSERT INTO archimancy_managed_model_invalidations
      (application_id, model_name, identity_key, generation, resource_version, recorded_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
     ON CONFLICT DO NOTHING`,
    [applicationId, model, identityKey, Number(row.generation), Number(row.resource_version), now],
  );
}

function managedModelDesiredValue(model: ApplicationRuntimeModelContract, value: object): object {
  const revisionProperty = model.nativeRelational?.revision?.property;
  if (!revisionProperty || !(revisionProperty in value)) return value;
  const desired = { ...value };
  Reflect.deleteProperty(desired, revisionProperty);
  return desired;
}

function postgresStringArray(value: unknown, label: string): readonly string[] {
  const decoded = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!Array.isArray(decoded) || decoded.some((entry) => typeof entry !== 'string')) {
    throw new Error(`${label} must be a JSON string array.`);
  }
  return decoded;
}

async function recordGenericModelChange(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  identity: string,
  revision: string,
  context: PostgresModelCommandMessage<object>['context'],
  before: object,
  after: object,
  operation: 'insert' | 'update' | 'delete' = 'update',
  forcedChangedFields: ReadonlySet<string> = new Set(),
  granularity: 'row' | 'invalidation' | 'none' = 'row',
): Promise<void> {
  if (model.storageShape !== 'native-relational' || granularity === 'none') return;
  if (!context?.digest) throw new Error(`archimancy-command-context-digest-missing: Native model ${model.name} changes require a server-admitted context digest.`);
  if (!context.changeScopes) throw new Error(`archimancy-command-change-scopes-missing: Native model ${model.name} changes require server-admitted relational change scopes.`);
  const accessContext = model.nativeRelational?.access?.context;
  const scopedChangeScope = applicationRelationalChangeScopeDigest(
    context.changeScopes,
    accessContext,
  );
  const sharedChangeScope = applicationRelationalChangeScopeDigest(
    context.changeScopes,
  );
  const conditionalShared = model.nativeRelational?.invalidation?.sharedWhen;
  const sharedTransition = conditionalShared
    ? (operation !== 'insert'
        && sharedInvalidationRowMatches(model, before, conditionalShared))
      || (operation !== 'delete'
        && sharedInvalidationRowMatches(model, after, conditionalShared))
    : false;
  const changeScopes = accessContext && sharedTransition
    ? [scopedChangeScope, sharedChangeScope]
    : [scopedChangeScope];
  const clock = nativeModelRecordingClockFor(transaction);
  const changedFields = granularity === 'invalidation'
    ? []
    : [...new Set([
        ...forcedChangedFields,
        ...[...Object.keys(before), ...Object.keys(after)].filter((field) =>
          !Object.is(Reflect.get(before, field), Reflect.get(after, field)),
        ),
      ])].sort();
  const recordedAt = clock?.value ?? null;
  for (const changeScope of changeScopes) {
    const sharedSanitized = accessContext !== undefined
      && changeScope === sharedChangeScope;
    const coarseInvalidation = sharedSanitized || granularity === 'invalidation';
    const entry: PendingModelChangeEntry = {
      model: model.name,
      operation: coarseInvalidation ? 'invalidate' : operation,
      identityJson: coarseInvalidation ? null : JSON.stringify(identity),
      revision: coarseInvalidation ? null : revision,
      contextDigest: changeScope,
      changedFieldsJson: coarseInvalidation ? null : JSON.stringify(changedFields),
      recordedAt,
      // The row-level change was recorded above in its access scope.
      sharedCopy: sharedSanitized,
    };
    if (clock) {
      clock.queueModelChange(entry);
    } else {
      await writeModelChangeEntries(transaction, [entry]);
    }
  }
}

async function writeModelChangeEntries(
  transaction: ApplicationPostgresTransactionSql,
  entries: readonly PendingModelChangeEntry[],
): Promise<void> {
  await appendApplicationModelChanges((text, parameters) => transaction.unsafe(text, [...parameters]), entries);
}

function deduplicateSharedModelChanges(
  entries: readonly PendingModelChangeEntry[],
): readonly PendingModelChangeEntry[] {
  if (entries.length <= 1) return entries;
  // Coarse invalidation rows carry no row identity or changed fields; keep only
  // the final one per (model, contextDigest, sharedCopy) in a single commit.
  const lastCoarseIndex = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (entry.operation === 'invalidate' && entry.identityJson === null) {
      lastCoarseIndex.set(`${entry.model}\0${entry.contextDigest}\0${entry.sharedCopy ? '1' : '0'}`, index);
    }
  });
  if (lastCoarseIndex.size === 0) return entries;
  return entries.filter((entry, index) => {
    if (entry.operation !== 'invalidate' || entry.identityJson !== null) return true;
    return lastCoarseIndex.get(`${entry.model}\0${entry.contextDigest}\0${entry.sharedCopy ? '1' : '0'}`) === index;
  });
}

async function writeModelHistoryEntries(
  transaction: ApplicationPostgresTransactionSql,
  entries: readonly PendingModelHistoryEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  if (entries.length === 1) {
    const entry = entries[0];
    if (!entry) return;
    await transaction.unsafe(
      'INSERT INTO archimancy_model_history (id, scope, model, target_key, change, before_state, after_state, model_revision, recorded_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, COALESCE($9::timestamptz, now()))',
      [
        entry.id,
        entry.scope,
        entry.model,
        entry.targetKey,
        entry.change,
        entry.beforeStateJson,
        entry.afterStateJson,
        entry.modelRevision,
        entry.recordedAt,
      ],
    );
    return;
  }
  await transaction.unsafe(
    `INSERT INTO archimancy_model_history
      (id, scope, model, target_key, change, before_state, after_state, model_revision, recorded_at)
    SELECT
      batch.id,
      batch.scope,
      batch.model,
      batch.target_key,
      batch.change,
      batch.before_state,
      batch.after_state,
      batch.model_revision,
      COALESCE(batch.recorded_at, now())
    FROM jsonb_to_recordset($1::text::jsonb) AS batch(
      id text,
      scope text,
      model text,
      target_key text,
      change text,
      before_state jsonb,
      after_state jsonb,
      model_revision text,
      recorded_at timestamptz
    )`,
    [
      JSON.stringify(
        entries.map((entry) => ({
          id: entry.id,
          scope: entry.scope,
          model: entry.model,
          target_key: entry.targetKey,
          change: entry.change,
          before_state: entry.beforeStateJson === null ? null : JSON.parse(entry.beforeStateJson) as unknown,
          after_state: entry.afterStateJson === null ? null : JSON.parse(entry.afterStateJson) as unknown,
          model_revision: entry.modelRevision,
          recorded_at: entry.recordedAt,
        })),
      ),
    ],
  );
}

interface DeferredTransactionBookkeeping {
  readonly changes: PendingModelChangeEntry[];
  readonly history: PendingModelHistoryEntry[];
}

const deferredTransactionBookkeeping = new WeakMap<
  ApplicationPostgresTransactionSql,
  DeferredTransactionBookkeeping
>();

/**
 * @internal Batches `archimancy_model_changes` and `archimancy_model_history`
 * writes across all nested model commands within an owning transaction (such as
 * a feed page), flushing them in a single statement per table right before
 * commit. Individual commands still own their own recording clock and savepoint
 * rollback semantics; if the outer transaction throws, nothing is flushed.
 */
export async function withDeferredModelBookkeeping<T>(
  transaction: ApplicationPostgresTransactionSql,
  work: () => Promise<T>,
): Promise<T> {
  if (deferredTransactionBookkeeping.has(transaction)) return work();
  const batch: DeferredTransactionBookkeeping = { changes: [], history: [] };
  deferredTransactionBookkeeping.set(transaction, batch);
  try {
    const result = await work();
    if (batch.history.length > 0) {
      await writeModelHistoryEntries(transaction, batch.history.splice(0, batch.history.length));
    }
    if (batch.changes.length > 0) {
      const changes = deduplicateSharedModelChanges(batch.changes.splice(0, batch.changes.length));
      if (changes.length > 0) {
        await writeModelChangeEntries(transaction, changes);
      }
    }
    return result;
  } finally {
    deferredTransactionBookkeeping.delete(transaction);
  }
}

async function flushPendingModelBookkeeping(
  transaction: ApplicationPostgresTransactionSql,
): Promise<void> {
  const clock = nativeModelRecordingClockFor(transaction);
  if (!clock) return;
  const history = clock.drainModelHistory();
  const changes = clock.drainModelChanges();
  const deferred = deferredTransactionBookkeeping.get(transaction);
  if (deferred) {
    if (history.length > 0) deferred.history.push(...history);
    if (changes.length > 0) deferred.changes.push(...changes);
    return;
  }
  if (history.length > 0) {
    await writeModelHistoryEntries(transaction, history);
  }
  const deduplicated = deduplicateSharedModelChanges(changes);
  if (deduplicated.length > 0) {
    await writeModelChangeEntries(transaction, deduplicated);
  }
}

function sharedInvalidationRowMatches(
  model: ApplicationRuntimeModelContract,
  row: object,
  sharedWhen: { readonly property: string; readonly equals: JsonValue },
): boolean {
  if (!Object.hasOwn(row, sharedWhen.property)) {
    throw new Error(
      `archimancy-command-shared-invalidation-row-incomplete: Native model ${model.name} locked row is missing ${sharedWhen.property}.`,
    );
  }
  return canonicalJsonV1String(Reflect.get(row, sharedWhen.property))
    === canonicalJsonV1String(sharedWhen.equals);
}

function commandScope(execution: Pick<PostgresModelCommandExecution<object, object, object, object>, 'bindingId' | 'model' | 'message'>): string {
  return applicationCommandScope(
    execution.bindingId,
    execution.model.name,
    execution.message.targetKey,
    execution.message.idempotencyKey,
    execution.message.context?.digest ?? 'unscoped',
  );
}

/**
 * Fences one model target for this transaction. A writer takes the fence exclusively;
 * a read of a related row the decision depends on takes it shared, so readers of the
 * same row proceed together and a writer of that row waits for them (and they for it).
 * The fence also covers absence, which no row lock can.
 *
 * Lock order inside one command transaction: the command's own target first
 * (exclusive), then related rows as the handler reads them (shared), then the
 * public-stream commit scopes, sorted, while the transaction commits. A write whose
 * foreign key references a declared model's row fences that row (shared) before the
 * write, because PostgreSQL's foreign-key check locks the row itself. Readers never
 * conflict with each other, so a related row read by many concurrent commands cannot
 * form a cycle with the commit scopes.
 */
async function lockCommandTarget(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  targetKey: string,
  afterLock: (() => void) | undefined,
  mode: 'exclusive' | 'share',
  by: string,
): Promise<void> {
  const identity = recordingTargetScope(model, targetKey);
  const clock = nativeModelRecordingClockFor(transaction);
  const held = clock?.fence(identity);
  // A shared fence cannot become exclusive safely: two transactions that both hold it
  // shared and both ask for it exclusively each wait for the other. The request is
  // refused every time, not only when a concurrent transaction happens to deadlock.
  if (mode === 'exclusive' && held?.mode === 'share') {
    throw new Error(`archimancy-command-fence-upgrade: ${model.name}/${targetKey} is held shared by ${held.by} earlier in this `
      + `transaction, and ${by} now needs it exclusively. Two transactions doing this at once would each wait for the other, `
      + 'so it is refused. Read a row you will edit for edit: through the Model.edit(...) target, or with '
      + 'get(ref, { forEdit: true }); and edit a parent row before writing rows that reference it.');
  }
  const lock = mode === 'share'
    ? 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))'
    : 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
  const acquire = async () => {
    afterLock?.();
    await transaction.unsafe(lock, [identity]); afterLock?.();
    clock?.recordFence(identity, { mode, by });
  };
  if (clock) await clock.lock(identity, acquire, afterLock); else await acquire();
}

/** The models one command transaction declares, under whose fences its writes' parent rows are locked. */
interface CommandParentFence {
  readonly models?: readonly ApplicationRuntimeModelContract[];
  /** Parents this transaction may also edit are fenced exclusively, as their edit will be. */
  readonly editModels?: readonly string[];
  readonly afterLock?: () => void;
}

/**
 * Fences, shared, each parent row a write's foreign keys reference when the parent's
 * model is one the command declares. PostgreSQL checks a foreign key by locking the
 * referenced row (FOR KEY SHARE), and that row lock would otherwise come before the
 * parent's fence when the command reads the parent afterwards. An edit of the parent
 * (FOR NO KEY UPDATE) does not conflict with it, but a delete of the parent or a change
 * of its referenced key does, so the lock order (fence, then row) must hold. An update
 * fences only the references it changes, as PostgreSQL checks only those.
 */
async function fenceForeignKeyParents(
  transaction: ApplicationPostgresTransactionSql,
  fence: CommandParentFence,
  model: ApplicationRuntimeModelContract,
  values: object,
  previous?: object,
  cleared: ReadonlySet<string> = new Set(),
): Promise<void> {
  const foreignKeys = model.nativeRelational?.foreignKeys;
  if (!foreignKeys || foreignKeys.length === 0 || !fence.models) return;
  const targets = new Map<string, { readonly parent: ApplicationRuntimeModelContract; readonly key: string }>();
  for (const foreignKey of foreignKeys) {
    if (previous && !foreignKey.properties.some((property) => cleared.has(property)
      || canonicalJsonV1String(Reflect.get(values, property) ?? null) !== canonicalJsonV1String(Reflect.get(previous, property) ?? null))) continue;
    const referenced = foreignKey.references;
    const parent = fence.models.find((candidate) => candidate.nativeRelational !== undefined
      && candidate.tableName === referenced.table
      && (candidate.nativeRelational.schema ?? 'public') === (referenced.schema ?? 'public'));
    const identity = parent?.nativeRelational?.identity;
    if (!parent || !identity) continue;
    const fields = nativeIdentityFields(identity);
    // Only a reference to the parent's identity names a fenced target.
    if (fields.length !== referenced.columns.length) continue;
    const parts = fields.map((field) => {
      const index = referenced.columns.indexOf(field.column);
      return index < 0 ? undefined : Reflect.get(values, foreignKey.properties[index] ?? '');
    });
    // A NULL reference is not checked, so it locks nothing.
    if (parts.some((part) => part === undefined || part === null)) continue;
    const key = identity.tuple
      ? encodeNativeIdentity(identity, Object.fromEntries(fields.map((field, index) => [field.property, parts[index]])))
      : String(parts[0]);
    targets.set(recordingTargetScope(parent, key), { parent, key });
  }
  for (const [, { parent, key }] of [...targets].sort(([left], [right]) => left.localeCompare(right))) {
    await lockCommandTarget(transaction, parent, key, fence.afterLock,
      fence.editModels?.includes(parent.name) ? 'exclusive' : 'share', `the foreign key of a ${model.name} write`);
  }
}

function commandDeterministicId(scope: string, purpose: string): string {
  return createHash('sha256').update(`${scope}:${purpose}`).digest('hex');
}

/**
 * Encode one native model property for its relational column. JavaScript
 * `null` is SQL NULL for every column that accepts NULL, as drizzle writes it,
 * so checks, `IS NULL` filters and `num_nonnulls` see what the application
 * wrote. A required json/jsonb column cannot hold SQL NULL, so there `null` is
 * the JSON null value. Both read back as `null`.
 */
function nativePostgresModelValue(
  transaction: ApplicationPostgresTransactionSql,
  value: unknown,
  column: { readonly logicalType?: string; readonly nullable?: boolean },
): unknown {
  if (value === null) {
    // postgres.js binds a raw JavaScript null as SQL NULL before its JSON serializer runs; a value whose JSON
    // form is null keeps the root JSON-null value.
    return column.logicalType === 'json' && column.nullable === false ? transaction.json({ toJSON: () => null }) : null;
  }
  if (column.logicalType !== 'json') return value;
  return postgresJson(transaction, value);
}

function postgresJson(transaction: ApplicationPostgresTransactionSql, value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('archimancy-command-json-invalid: Durable command state, results, and outbox payloads must be JSON serializable.');
  }
  const normalized: unknown = JSON.parse(serialized);
  // typecast: JSON.parse of a defined JSON.stringify result satisfies postgres-js's recursive JSONValue contract.
  return transaction.json(normalized);
}

type ModelHistoryChange = 'insert' | 'update' | 'delete';

/**
 * Records one model change in the audit history once. An insert keeps the
 * created object, a delete the removed one, and an update only the spec and
 * status fields that changed, with their values before and after (a field
 * that was removed or added is null on the side where it is absent).
 */
async function recordModelHistory(
  transaction: ApplicationPostgresTransactionSql,
  id: string,
  scope: string,
  model: string,
  targetKey: string,
  change: ModelHistoryChange,
  before: ApplicationModelObject<object, object> | undefined,
  after: ApplicationModelObject<object, object> | undefined,
  revision: string,
): Promise<void> {
  const [beforeState, afterState] = change === 'insert'
    ? [null, after ?? null]
    : change === 'delete'
      ? [before ?? null, null]
      : modelHistoryUpdate(before, after);
  if (
    change === 'update'
    && beforeState !== null
    && afterState !== null
    && Object.keys(beforeState).length === 0
    && Object.keys(afterState).length === 0
  ) {
    return;
  }
  const serializeHistoryState = (state: object | null): string | null => {
    if (state === null) return null;
    const serialized = JSON.stringify(state);
    if (serialized === undefined) {
      throw new Error('archimancy-command-json-invalid: Durable command state, results, and outbox payloads must be JSON serializable.');
    }
    return serialized;
  };
  const clock = nativeModelRecordingClockFor(transaction);
  const entry: PendingModelHistoryEntry = {
    id,
    scope,
    model,
    targetKey,
    change,
    beforeStateJson: serializeHistoryState(beforeState),
    afterStateJson: serializeHistoryState(afterState),
    modelRevision: revision,
    recordedAt: clock?.value ?? null,
  };
  if (clock) {
    clock.queueModelHistory(entry);
    return;
  }
  await writeModelHistoryEntries(transaction, [entry]);
}

function modelHistoryUpdate(
  before: ApplicationModelObject<object, object> | undefined,
  after: ApplicationModelObject<object, object> | undefined,
): readonly [Record<string, Record<string, unknown>>, Record<string, Record<string, unknown>>] {
  const changedBefore: Record<string, Record<string, unknown>> = {};
  const changedAfter: Record<string, Record<string, unknown>> = {};
  for (const part of ['spec', 'status'] as const) {
    const previous = jsonObjectFields(before?.[part]);
    const next = jsonObjectFields(after?.[part]);
    for (const field of new Set([...Object.keys(previous), ...Object.keys(next)])) {
      const was = previous[field] ?? null;
      const is = next[field] ?? null;
      if (canonicalJsonV1String(was) === canonicalJsonV1String(is)) continue;
      const beforePart = changedBefore[part] ?? {};
      beforePart[field] = was;
      changedBefore[part] = beforePart;
      const afterPart = changedAfter[part] ?? {};
      afterPart[field] = is;
      changedAfter[part] = afterPart;
    }
  }
  return [changedBefore, changedAfter];
}

/** The fields of a model part as they are persisted: JSON values, with undefined ones absent. */
function jsonObjectFields(value: object | undefined): Readonly<Record<string, JsonValue>> {
  const serialized = value === undefined ? undefined : JSON.stringify(value);
  const parsed: unknown = serialized === undefined ? {} : JSON.parse(serialized);
  // typecast: JSON.parse of a JSON.stringify result is a JSON value; only an object contributes fields.
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, JsonValue> : {};
}

/** Match the JSON value actually persisted by postgresJson, not object key order. */
function canonicalDurableCommandInput(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('archimancy-command-input-unavailable: Original durable input is unavailable; replay is refused.');
  }
  return canonicalJsonV1String(JSON.parse(serialized));
}

const FUNCTION_NATIVE_INLINE_SUBMITTED_INPUT_MAX_BYTES = 4_096;

function functionNativeSubmittedInput(input: JsonValue): {
  readonly canonicalInput?: string;
  readonly inputBytes?: number;
  readonly inputDigest: string;
} {
  const canonicalInput = canonicalJsonV1String(input);
  const inputDigest = createHash('sha256').update(canonicalInput).digest('hex');
  const inputBytes = Buffer.byteLength(canonicalInput, 'utf8');
  if (inputBytes > FUNCTION_NATIVE_INLINE_SUBMITTED_INPUT_MAX_BYTES) {
    return { inputDigest, inputBytes };
  }
  return { canonicalInput, inputDigest };
}

const submittedInputDigestPattern = /^[a-f0-9]{64}$/u;

type ParsedFunctionNativeSubmittedInput = {
  readonly digest: string;
  readonly inputBytes: number;
};

function parseFunctionNativeSubmittedInput(value: unknown): ParsedFunctionNativeSubmittedInput | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2) return undefined;
  const digest = Reflect.get(value, 'inputDigest');
  if (typeof digest !== 'string' || !submittedInputDigestPattern.test(digest)) return undefined;
  if (keys[0] === 'canonicalInput' && keys[1] === 'inputDigest') {
    const canonicalInput = Reflect.get(value, 'canonicalInput');
    if (typeof canonicalInput !== 'string') return undefined;
    if (createHash('sha256').update(canonicalInput).digest('hex') !== digest) return undefined;
    return { digest, inputBytes: Buffer.byteLength(canonicalInput, 'utf8') };
  }
  if (keys[0] === 'inputBytes' && keys[1] === 'inputDigest') {
    const inputBytes = Reflect.get(value, 'inputBytes');
    if (typeof inputBytes !== 'number' || !Number.isSafeInteger(inputBytes) || inputBytes < 0) return undefined;
    return { digest, inputBytes };
  }
  return undefined;
}

/**
 * Compares stored and incoming command inputs for idempotent replay.
 * When both values are valid function-native submitted-input envelopes
 * (`{ canonicalInput, inputDigest }` or `{ inputDigest, inputBytes }`),
 * compares both their verified SHA-256 `inputDigest` and exact UTF-8
 * `inputBytes` length so inline and compact envelopes remain replay-compatible
 * across rolling deploys and rollbacks without accepting mismatched sizes.
 * All other values fall back to exact canonical JSON equality.
 */
export function sameFunctionNativeSubmittedInput(stored: unknown, incoming: unknown): boolean {
  const storedEnvelope = parseFunctionNativeSubmittedInput(stored);
  const incomingEnvelope = parseFunctionNativeSubmittedInput(incoming);
  if (storedEnvelope !== undefined && incomingEnvelope !== undefined) {
    return storedEnvelope.digest === incomingEnvelope.digest
      && storedEnvelope.inputBytes === incomingEnvelope.inputBytes;
  }
  return canonicalDurableCommandInput(stored) === canonicalDurableCommandInput(incoming);
}

/** Current reader authority is separate from immutable original writer evidence. */
function sameOriginalResultReader(original: unknown, current: ApplicationAuthorizationReceipt): boolean {
  try {
    const value = typeof original === 'string' ? JSON.parse(original) : original;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const receipt = value as ApplicationAuthorizationReceipt;
    if (receipt.authorizationUse === 'result-read' || validateApplicationAuthorizationReceipt(receipt).length) return false;
    const identity = (candidate: ApplicationAuthorizationReceipt) => ({
      application: candidate.application, operationId: candidate.operationId, operationVersion: candidate.operationVersion,
      catalogRevision: candidate.catalogRevision, audience: candidate.audience, transport: candidate.transport,
      principal: { id: candidate.principal.id, kind: candidate.principal.kind, identity: candidate.principal.identity },
      trustedContextDigest: candidate.trustedContextDigest, target: candidate.target, scopeEvidence: candidate.scopeEvidence,
    });
    return canonicalJsonV1String(identity(receipt)) === canonicalJsonV1String(identity(current));
  } catch { return false; }
}
