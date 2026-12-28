// typecast-file-boundary: schema-normalized model contracts cross erased runtime registries here; casts restore their declaration-time generics after identity checks.

import { createHash } from 'node:crypto';
import type { ApplicationMutationOperation, ApplicationOperationAuthorizationContract, ApplicationOperationLike } from '@archimancy/client';
import type { ApplicationAuthorizationReceipt, ApplicationCommandRetentionContract, ApplicationExpressionContract, ApplicationGeneratedResourceContract, ApplicationMessageContractSchema, ApplicationMigrationContract, ApplicationModelConstraint, ApplicationModelIndex, ApplicationModelNode, ApplicationModelOperationGraphContract, ApplicationProcessorNode, ApplicationProviderInterfaceContract, ApplicationProviderInterfaceKind, ApplicationProviderRuntimeContract, ApplicationResourceRef, ApplicationRetentionPolicy, ApplicationRetryPolicy, ApplicationTransactionalDatabaseGuaranteesContract, ApplicationTransactionalDatabaseSemanticsContract, JsonObject, JsonValue } from '@archimancy/core';
import { applicationTransactionalDatabaseNodeId, deferredValue } from '@archimancy/core';
import { APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS } from '@archimancy/core/runtime-allowed-globals';
import { applicationAuthorityPostgresSchemaStatements, applicationCommandBookkeepingPostgresSchemaStatements } from '@archimancy/operations';
import { normalizeSchema, type SchemaInput } from '@archimancy/sdk';
import { type as arkType } from 'arktype';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { type ApplicationGraphState, addApplicationGraphEdge, addApplicationGraphNode, addApplicationProviderBinding, addApplicationProviderRequirement } from './application-graph-state.js';
import { expandApplicationCallbackDependencies, instrumentedApplicationCallbackSource, serializeApplicationCallback } from './application-callback.js';
import { applicationCompiledRuntime } from './application-compiled-runtime.js';
import { applicationProviderGraphNodeId } from './application-identifiers.js';
import { applicationGeneratedJobDurableStatus, applicationGeneratedJobObservability, applicationGeneratedJobPhase, applicationGeneratedJobRetry, applicationGeneratedJobRuntime, applicationGeneratedJobStatusLifecycle, applicationGeneratedJobStatusUpdater } from './application-jobs.js';
import type { ApplicationModelUpdatePatch } from './application-model-update-contract.js';
import { type ApplicationProcessorOptions, normalizeApplicationProcessorOptions, sameApplicationProcessorDeployment } from './application-processor-policy.js';
import type { ApplicationAnalyticalDatabaseProvider, ApplicationEventLogProvider, ApplicationProviderBinding, ApplicationProviderQualification, ApplicationProviderSelectionValue, ApplicationProviderState, ApplicationTransactionalDatabaseProvider } from './application-providers.js';
import { applicationEventLogHasDeferredProfileSelection, applicationEventLogImplementation, applicationProviderImplementationName, applicationProviderInterface, applicationProviderQualificationFor, applicationProviderSelectionFor, applicationTransactionalDatabaseImplementation, isApplicationProviderSelection, isProviderOwnedPostgresProvider } from './application-providers.js';
import { applicationQueryBindingForOperation } from './application-queries.js';
import { analyzeApplicationServerRouteSource, applicationCommandSourceViolations, serializedCallbackClosureMessage, unsupportedRouteFreeIdentifiers } from './application-route-source.js';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import { applicationTypeKroExpressionValue, applicationTypeKroGraphValue, applicationTypeKroJsonStringArray, applicationTypeKroSerializedValue, applicationTypeKroString, applicationTypeKroValueIdentity } from './application-typekro-values.js';
import type { ApplicationCommandPrincipal } from './command-principal.js';
import { type CommandDefinition, type EntityDefinition, type EventDefinition, event } from './dsl.js';
import { type ApplicationEventLogPublisher, createApplicationEventLogPublisherFromEnvironment, type EventLogPublishAcknowledgement } from './event-log-runtime.js';
import type { PostgresModelCommandResult } from './model-command-postgres-runtime.js';
import { canonicalApplicationCommandKey, executePostgresModelCommand } from './model-command-postgres-runtime.js';
import { applicationModelCommandBindingForOperation, applicationModelFacet, applicationModelForDeleteOperation, type DrizzleAnalyticalApplicationModelFacet, type DrizzleApplicationModelFacet, getApplicationModelFacet, nativeApplicationModelBindingFor } from './native-models.js';
import { applicationNativeModelMethodDependencyFor } from './native-model-execution.js';
import { applicationManagedModelPostgresMigrationSql } from './postgres-runtime-contract.js';
import { createPostgresModelClient } from './transactional-database-postgres-runtime.js';
import { deferredDeclaredSchema } from './application-schema-runtime.js';

const applicationModelCommandAuthorities = new WeakMap<object, Map<string, ApplicationOperationAuthorizationContract>>();

export interface ApplicationModelOptions<TSpec extends object = object, TStatus extends object = Record<string, never>> {
  readonly name?: string;
  readonly database?: ApplicationTransactionalDatabaseProvider | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly schema?: ApplicationModelSchemaOptions<TSpec, TStatus>;
}

export interface ApplicationModelSchemaOptions<TSpec extends object = object, TStatus extends object = Record<string, never>> {
  readonly identity?: readonly (keyof TSpec | string)[];
  readonly constraints?: readonly ApplicationModelConstraintOptions<TSpec, TStatus>[];
  readonly indexes?: readonly ApplicationModelSchemaIndexOptions<TSpec, TStatus>[];
  readonly transactions?: 'required' | 'supported' | 'unsupported';
  readonly retention?: ApplicationRetentionPolicy;
}

export interface ApplicationModelConstraintOptions<TSpec extends object = object, TStatus extends object = Record<string, never>> {
  readonly name: string;
  readonly fields: readonly (keyof TSpec | keyof TStatus | string)[];
  readonly kind: 'unique' | 'foreignKey' | 'check';
}

export interface ApplicationModelSchemaIndexOptions<TSpec extends object = object, TStatus extends object = Record<string, never>> extends ApplicationModelIndexOptions<TSpec, TStatus> {
  readonly name: string;
}

export interface ApplicationModelBinding<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly kind: 'applicationModel';
  readonly name: string;
  readonly entity: EntityDefinition<TSpec, TStatus>;
  readonly runtime: ApplicationRuntimeModelContract;
  readonly backend: ApplicationModelBackendContract;
  create(input: ApplicationModelCreateInput<TSpec> | TSpec): Promise<ApplicationModelObject<TSpec, TStatus>>;
  get(ref: ApplicationModelRef): Promise<ApplicationModelObject<TSpec, TStatus> | undefined>;
  query(options?: ApplicationModelQueryOptions<TSpec>): Promise<ApplicationModelQueryPage<TSpec, TStatus>>;
  patch(ref: ApplicationModelRef, patch: ApplicationModelPatch<TSpec, TStatus>): Promise<ApplicationModelObject<TSpec, TStatus>>;
  delete(ref: ApplicationModelRef): Promise<void>;
  index(name: string, options?: ApplicationModelIndexOptions<TSpec, TStatus>): ApplicationModelIndexBinding<TSpec, TStatus>;
  transaction<TResult>(handler: (model: ApplicationModelTransactionClient<TSpec, TStatus>) => TResult | Promise<TResult>): Promise<TResult>;
  readonly on: ApplicationModelEventRegistrar<TSpec, TStatus>;
}

export type ApplicationCommandKey = string | number | boolean | Readonly<Record<string, string | number | boolean>>;

export interface ApplicationCommandRoutingContext {
  readonly principal?: import('@archimancy/core').ApplicationPrincipal;
  readonly authorizationVersion?: string;
  readonly trustedContext?: Readonly<Record<string, JsonValue>>;
}

export interface ApplicationModelCommandInitializeContext {
  readonly commandId: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly attempt: number;
  readonly now: string;
  readonly principal?: ApplicationCommandPrincipal;
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  id(scope?: string): string;
}

export interface ApplicationModelCommandOptions<
  TInput extends object,
  TSpec extends object,
> {
  readonly key: (
    input: TInput,
    context?: ApplicationCommandRoutingContext,
    messageId?: string,
  ) => ApplicationCommandKey;
  readonly ordering?: 'serial' | 'concurrent';
  readonly idempotencyKey?: (input: TInput) => string;
  /** Policy when the target key does not exist yet: reject (default), allow (`target.value === undefined`), initialize, or route to an alternate key. */
  readonly missing?:
    | 'reject'
    | 'allow'
    | { readonly initialize: (input: TInput, targetKey: string, context: ApplicationModelCommandInitializeContext) => TSpec }
    | { readonly route: string };
  /** Concise primary-model history declaration. Equivalent to adding this model to transaction.history. */
  readonly history?: boolean;
  /** Concise domain outbox declaration. Equivalent to transaction.outbox. */
  readonly events?: readonly EventDefinition<object>[];
  readonly transaction?: {
    readonly models?: readonly ApplicationModelTransactionParticipant[];
    readonly history?: readonly ApplicationModelTransactionParticipant[];
    readonly outbox?: readonly EventDefinition<object>[];
    readonly commands?: readonly (CommandDefinition<object, object, Readonly<Record<string, object>>> | ApplicationOperationLike)[];
  };
  readonly retry?: ApplicationRetryPolicy;
  readonly retention?: Partial<ApplicationCommandRetentionContract>;
  /**
   * When `false`, writes `model_snapshot = NULL` in `archimancy_command_results` and returns a
   * snapshot-less replay result (omitting `model`). Defaults to `true`.
   * Cannot be enabled on commands bound to migration backfill (`model_snapshot IS NOT NULL`).
   */
  readonly recordSnapshot?: boolean;
  readonly processor?: ApplicationProcessorOptions;
  /** @internal Compiler-owned direct model operation name. */
  readonly publicName?: string;
  /** @internal Compiler-owned conventional mutation classification. */
  readonly __operation?: ApplicationModelOperationGraphContract['operation'];
  /** @internal Compiler-owned sources for generated lifecycle operations. */
  readonly __generatedSources?: {
    readonly key?: string;
    readonly idempotencyKey?: string;
    readonly initialize?: string;
    readonly handler?: string;
  };
  /** @internal Framework-owned identifiers for generated lifecycle events. */
  readonly __generatedEventBindings?: Readonly<
    Record<string, EventDefinition<object>>
  >;
  /** @internal Closed callback contract for a generated native beforeCommit policy. */
  readonly __generatedBeforeCommit?: import('@archimancy/core').ApplicationSerializedCallbackContract;
  /** @internal Declared model operation carried by its record's create policy. */
  readonly __modelOperation?: import('./application-model-operations.js').ApplicationModelOperationContract;
  /** @internal The declared operation's request schema (the create input besides the record identity). */
  readonly __modelOperationInput?: unknown;
  /** @internal Compiler-captured direct model and operation dependencies. */
  readonly __generatedCalls?: readonly unknown[];
  /** @internal Local identifiers for compiler-captured calls. */
  readonly __generatedBindings?: Readonly<Record<string, unknown>>;
  /** @internal Local identifiers for compiler-captured models, events, and operations. */
  readonly __generatedModelBindings?: Readonly<Record<string, unknown>>;
  /** @internal Compiler-captured direct calls whose result was awaited by the authored callback. */
  readonly __generatedAwaitedCalls?: Readonly<Record<string, unknown>>;
  /**
   * @internal Compiler-owned names of the models the handler writes through its context's participant clients
   * (`context.models.<Name>`); `'*'` when it reaches them in a way the analysis cannot name, and `'create:<Name>'`
   * when the handler only creates (`create`/`insert`) that participant.
   */
  readonly __generatedContextModelWrites?: readonly string[];
}

/** Named models and promoted native Drizzle models share the same transaction-participant experience. */
export type ApplicationModelTransactionParticipant =
  | ApplicationModelBinding<object, object>
  | (AnyPgTable & (
      | { readonly [applicationModelFacet]: unknown }
      // Exported maintained-model declarations intentionally omit the private
      // symbol facet. Their collision-safe direct model surface is still a
      // valid transaction participant; runtime resolution recovers the same
      // canonical facet from the table.
      | { readonly $model: unknown }
    ));

export const defaultApplicationCommandRetention: ApplicationCommandRetentionContract = {
  replayWindowSeconds: 24 * 60 * 60,
  auditWindowSeconds: 24 * 60 * 60,
  publishedOutboxWindowSeconds: 12 * 60 * 60,
  cleanupIntervalSeconds: 5 * 60,
  cleanupBatchSize: 1_000,
};

export type ApplicationCommandDomainError<TErrors extends Readonly<Record<string, object>>> = {
  readonly [TName in keyof TErrors & string]: { readonly name: TName; readonly payload: TErrors[TName] };
}[keyof TErrors & string];

export type {
  ApplicationModelClearIntent,
  ApplicationModelUpdatePatch,
} from './application-model-update-contract.js';
export { clear } from './application-model-update-contract.js';

export { applicationModelCommandParticipantQueryLimit } from './application-model-query-limits.js';
type QueryLimitDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type QueryLimitLeadingDigit = Exclude<QueryLimitDigit, '0'>;
/** The literal limits 1 to 101, without a recursive type. */
type ParticipantQueryLimitText = QueryLimitLeadingDigit | `${QueryLimitLeadingDigit}${QueryLimitDigit}` | '100' | '101';
/**
 * Refuses, at type-check, a literal or constant `limit` above the transaction
 * cap that the runtime refuses with the same code. A `number` is checked at runtime.
 */
export type ApplicationModelCommandParticipantQueryLimitCheck<TLimit extends number> = number extends TLimit ? unknown
  : `${TLimit}` extends ParticipantQueryLimitText ? unknown
    : { readonly limit: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID: a transaction query reads at most 101 rows; page larger reads with findPage' };

/** How a transaction participant reads one row. */
export interface ApplicationModelParticipantReadOptions {
  /**
   * Read the row to edit it in this transaction. The read takes the row's fence
   * exclusively, as the edit will, so concurrent transactions that read and then edit
   * the same row take turns. A plain read is shared, and a later edit of the same row
   * in the same transaction is refused, because two such transactions would deadlock.
   */
  readonly forEdit?: boolean;
}

export interface ApplicationModelCommandParticipantClient {
  get(ref: ApplicationModelRef, options?: ApplicationModelParticipantReadOptions): Promise<ApplicationModelObject<object, object> | undefined>;
  /** Bounded transaction-locked equality query over an explicitly declared participant (at most 101 rows). */
  query<const TOptions extends ApplicationModelQueryOptions<object> & { readonly limit: number }>(
    options: TOptions & ApplicationModelCommandParticipantQueryLimitCheck<TOptions['limit']>): Promise<ApplicationModelQueryPage<object, object>>;
  /** Active-command identity-keyset paging; absent on ordinary lock-free readers. */
  findPage?(options: ApplicationModelFindPageOptions<object>): Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>>;
  /** Exact equality-filtered row count without paging rows into application memory. */
  count?(options?: ApplicationModelCountOptions<object>): Promise<number>;
  /** Bounded grouped aggregate (`count` and numeric `sum`) without paging rows into application memory. */
  aggregate?(options?: ApplicationModelAggregateOptions<object, string, string>): Promise<readonly ApplicationModelAggregateGroup<object, string, string>[]>;
  create(input: ApplicationModelCreateInput<object>): Promise<ApplicationModelObject<object, object>>;
  patch(ref: ApplicationModelRef, patch: ApplicationModelPatch<object, object>): Promise<ApplicationModelObject<object, object>>;
  delete(ref: ApplicationModelRef): Promise<void>;
}

export interface ApplicationModelCommandContext<TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>> {
  readonly commandId: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly attempt: number;
  readonly now: string;
  /** Gateway-established caller identity persisted in the signed durable envelope. */
  readonly principal?: ApplicationCommandPrincipal;
  /** Provider-admitted context with framework-reserved identity keys removed. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  /** Declarative CDN capability (transparent local no-op in dev/tests). */
  readonly cdn?: import('./application-cdn.js').ApplicationCdnContext;
  readonly models: Readonly<Record<string, ApplicationModelCommandParticipantClient>>;
  update<TValue extends object>(
    model: ApplicationModelCommandTarget<TValue, object>,
    patch: ApplicationModelUpdatePatch<TValue>,
    options?: { readonly ifRevision?: string },
  ): Promise<{ readonly value: import('./native-models.js').ApplicationModelSnapshot<TValue>; readonly changed: boolean }>;
  id(scope?: string): string;
  /**
   * Stages an event in this command's transaction. Its partition is the
   * contract's own, else the command's target key; `partitionKey` overrides
   * both, for example to keep one source's events in one ordered partition.
   */
  emit<TPayload extends object>(event: EventDefinition<TPayload>, payload: TPayload, options?: { readonly partitionKey?: string }): void;
  /** Available only on the current source-qualified migration transaction. */
  readonly recoverySource?: import('./postgres-migration-execution.js').ApplicationAdmittedMigrationSource;
  recoverFact<TPayload extends object>(event: EventDefinition<TPayload>, mappedPayload: TPayload,
    source: import('./postgres-migration-execution.js').ApplicationAdmittedMigrationSource): void;
  send<TInput extends object, TOutput>(command: ApplicationMutationOperation<TInput, TOutput>, input: TInput, options: { readonly targetKey: ApplicationCommandKey; readonly idempotencyKey?: string; readonly expectedRevision?: string }): void;
  send<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>>>(command: CommandDefinition<TInput, TOutput, TErrors>, input: TInput, options: { readonly targetKey: ApplicationCommandKey; readonly idempotencyKey?: string; readonly expectedRevision?: string }): void;
  reject<TName extends keyof TErrors & string>(name: TName, payload: TErrors[TName]): never;
}

export interface ApplicationModelCommandTarget<TSpec extends object, TStatus extends object> {
  readonly id: string;
  readonly identity: string;
  readonly value: TSpec;
  readonly spec: TSpec;
  readonly status: TStatus | undefined;
  readonly revision?: string;
  patch(patch: ApplicationModelPatch<TSpec, TStatus>): void;
  /** Marks the locked primary model for transactional deletion after the handler succeeds. */
  delete(): void;
}

export interface ApplicationModelCommandAllowMissingTarget<TSpec extends object, TStatus extends object> {
  readonly id: string;
  readonly identity: string;
  readonly value: TSpec | undefined;
  readonly spec: TSpec | undefined;
  readonly status: TStatus | undefined;
  readonly revision?: string;
  patch(patch: ApplicationModelPatch<TSpec, TStatus>): void;
  /** Marks the locked primary model for transactional deletion after the handler succeeds. */
  delete(): void;
}

export type ApplicationModelCommandAllowMissingHandler<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
> = (
  model: ApplicationModelCommandAllowMissingTarget<TSpec, TStatus>,
  input: TInput,
  context: ApplicationModelCommandContext<TErrors>,
) => TOutput | Promise<TOutput>;

export type ApplicationModelCommandHandler<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
> = (
  model: ApplicationModelCommandTarget<TSpec, TStatus>,
  input: TInput,
  context: ApplicationModelCommandContext<TErrors>,
) => TOutput | Promise<TOutput>;

export interface ApplicationModelCommandDeliveryOptions {
  readonly id: string;
  readonly tenant?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  /** Bounded framework telemetry carrier restored from an internal durable envelope. */
  readonly telemetry?: import('@archimancy/core').ApplicationTelemetryEnvelopeV1;
  readonly attempt?: number;
  readonly recordedAt?: string;
  readonly expectedRevision?: string;
  /** Internal trusted-context envelope established by an authenticated server boundary. */
  readonly context?: {
    readonly values: Readonly<Record<string, JsonValue>>;
    readonly digest: string;
    readonly changeScopes?: Readonly<Record<string, string>>;
  };
  readonly authorizationReceipt?: ApplicationAuthorizationReceipt;
  readonly databaseUrl?: string;
  /** @internal A provider-owned PostgreSQL transaction; never accepted from a public request. */
  readonly transaction?: import('./postgres-runtime-contract.js').ApplicationPostgresTransactionSql;
  /** Internal durable-envelope override used by declared command outboxes. */
  readonly targetKey?: string;
  /** Internal durable-envelope override used by declared command outboxes. */
  readonly idempotencyKey?: string;
}

export interface ApplicationCommandSubmissionAcknowledgement extends EventLogPublishAcknowledgement {
  readonly phase: 'transportAcknowledged';
  readonly commandId: string;
  readonly correlationId: string;
}

export interface ApplicationModelCommandBinding<
  TInput extends object = object,
  TOutput extends object = object,
  TSpec extends object = object,
  TStatus extends object = object,
  TRecordSnapshot extends boolean = true,
> {
  readonly kind: 'applicationModelCommand';
  readonly name: string;
  readonly model: string;
  readonly command: string;
  readonly processor: string;
  /** Compiler-authoring bridge from the direct handle to its canonical graph operation. */
  classify(authority: ApplicationOperationAuthorizationContract): void;
  /** Framework-owned deterministic routing used by ambient transaction staging. */
  route(input: TInput, messageId: string, context?: ApplicationCommandRoutingContext): {
    /** Canonical, graph-owned PostgreSQL command target identity. */
    readonly targetKey: string;
    readonly idempotencyKey: string;
  };
  send(input: TInput, delivery: Omit<ApplicationModelCommandDeliveryOptions, 'databaseUrl' | 'transaction' | 'targetKey' | 'idempotencyKey'>): Promise<ApplicationCommandSubmissionAcknowledgement>;
  execute(input: TInput, delivery: ApplicationModelCommandDeliveryOptions): Promise<PostgresModelCommandResult<TSpec, TStatus, TOutput, TRecordSnapshot>>;
  drain(): Promise<void>;
}

export interface ApplicationModelTransactionClient<TSpec extends object, TStatus extends object = Record<string, never>> {
  create(input: ApplicationModelCreateInput<TSpec> | TSpec): Promise<ApplicationModelObject<TSpec, TStatus>>;
  get(ref: ApplicationModelRef): Promise<ApplicationModelObject<TSpec, TStatus> | undefined>;
  query(options?: ApplicationModelQueryOptions<TSpec>): Promise<ApplicationModelQueryPage<TSpec, TStatus>>;
  patch(ref: ApplicationModelRef, patch: ApplicationModelPatch<TSpec, TStatus>): Promise<ApplicationModelObject<TSpec, TStatus>>;
  delete(ref: ApplicationModelRef): Promise<void>;
  index(name: string, options?: ApplicationModelIndexOptions<TSpec, TStatus>): ApplicationModelIndexBinding<TSpec, TStatus>;
}

export type ApplicationRuntimeModelContract = import('@archimancy/core').ApplicationModelRuntimeConnection & {
  readonly name: string;
  readonly tableName: string;
  readonly provider: 'postgres';
  /** Stable application-level authority identity used for generated artifacts. */
  readonly authorityName?: string;
  readonly database: string;
  readonly connectionEnvName: string;
  readonly constraints: readonly ApplicationModelConstraint[];
  readonly indexes: readonly ApplicationModelIndex[];
  readonly retention: ApplicationRetentionPolicy;
  readonly managed?: {
    readonly applicationId: string;
    readonly statusSchemaVersion: string;
    readonly initialStatus: JsonObject;
  };
  readonly storageShape?: 'jsonb-envelope' | 'native-relational';
  readonly nativeRelational?: {
    readonly schema?: string;
    readonly identity: { readonly property: string; readonly column: string; readonly tuple?: { readonly apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1'; readonly fields: readonly { readonly property: string; readonly column: string; readonly valueType: 'text' | 'uuid' | 'int2' | 'int4' | 'int8' }[] } };
    readonly identityPolicy?: import('./native-models.js').ApplicationScopedScalarIdentityPolicy;
    readonly revision?: { readonly property: string; readonly column: string };
    readonly columns: readonly {
      readonly property: string;
      readonly column: string;
      /**
       * Drizzle's logical value type. PostgreSQL drivers may expose a different
       * representation (notably int8 as a string), so generated runtimes must
       * retain this decoder intent rather than guessing from a live value.
       */
      readonly logicalType?: string;
      /** Whether the physical column accepts SQL NULL. */
      readonly nullable?: boolean;
    }[];
    readonly access?: {
      readonly context: string;
      /** Selected trusted-context schema; older captured contracts must be re-emitted before scoped effects. */
      readonly contextSchema?: JsonObject;
      readonly setting: string;
      readonly property: string;
      readonly column: string;
      readonly policies?: readonly {
        readonly name: string;
        readonly as?: 'permissive' | 'restrictive';
        readonly for?: 'all' | 'select' | 'insert' | 'update' | 'delete';
        readonly to?: string;
        readonly using?: string;
        readonly withCheck?: string;
      }[];
    };
    readonly invalidation?: {
      readonly sharedWhen: { readonly property: string; readonly equals: JsonValue };
    };
    /**
     * The table's foreign keys: the properties that hold each reference and the
     * referenced table's columns, in matching order. A command write checks them
     * in PostgreSQL, which locks the referenced row; the kernel fences a declared
     * parent model's row before that write so the lock order holds.
     */
    readonly foreignKeys?: readonly {
      readonly properties: readonly string[];
      readonly references: { readonly schema?: string; readonly table: string; readonly columns: readonly string[] };
    }[];
  };
}

export interface ApplicationModelBackendContract {
  readonly interface: 'TransactionalDatabase';
  readonly provider?: ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly runtimeBoundary: {
    readonly serializedCallbacks: 'generatedRuntimeClient';
    readonly scriptExecution: 'scriptRuntimeClient';
  };
  readonly transactions: 'required' | 'supported' | 'unsupported';
  readonly queryConsistency: 'strong' | 'eventual' | 'providerDefined';
  readonly eventSemantics: 'transactionalOutbox' | 'bestEffort' | 'unsupported';
  readonly limitations: readonly string[];
}

export interface ApplicationModelObject<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly id: string;
  readonly spec: TSpec;
  readonly status?: TStatus;
  readonly revision?: string;
}

export interface ApplicationModelCreateInput<TSpec extends object> {
  readonly id?: string;
  readonly spec: TSpec;
}

export interface ApplicationModelRef {
  readonly id: string;
}

declare const applicationModelQueryCursorBrand: unique symbol;

/** Opaque continuation owned by one active participant transaction; never serialized or reconstructed. */
export interface ApplicationModelQueryCursor {
  readonly [applicationModelQueryCursorBrand]: true;
}

export interface ApplicationModelFindPageOptions<TSpec extends object> {
  readonly where?: Partial<TSpec>;
  /** Returned raw page size, from 1 through 100; one additional row detects continuation. */
  readonly limit: number;
  readonly cursor?: ApplicationModelQueryCursor | undefined;
}

export interface ApplicationModelFindPage<TItem> {
  readonly items: readonly TItem[];
  /** May remain present when managed deletion visibility hides every selected item. */
  readonly nextCursor?: ApplicationModelQueryCursor;
}

export { applicationModelAggregateGroupLimit } from './application-model-query-limits.js';

export interface ApplicationModelCountOptions<TSpec extends object> {
  readonly where?: Partial<TSpec>;
}

/** Property keys of `TSpec` whose non-nullable value is numeric and eligible for `sum`. */
export type ApplicationModelNumericProperty<TSpec extends object> = {
  [TKey in keyof TSpec & string]: NonNullable<TSpec[TKey]> extends number ? TKey : never;
}[keyof TSpec & string];

export interface ApplicationModelAggregateOptions<
  TSpec extends object,
  TGroupBy extends string = never,
  TSum extends string = never,
> {
  readonly where?: Partial<TSpec>;
  /** Optional model properties to group by. Omit or pass `[]` for a single ungrouped total row. */
  readonly groupBy?: readonly TGroupBy[];
  /** Optional numeric model properties to sum per group. */
  readonly sum?: readonly TSum[];
  /** Maximum distinct groups returned (1 through 500, default 500). Exceeding the limit throws rather than truncating. */
  readonly limit?: number;
}

export interface ApplicationModelAggregateGroup<
  TSpec extends object,
  TGroupBy extends string = never,
  TSum extends string = never,
> {
  readonly group: Readonly<{
    [TKey in TGroupBy]: TKey extends keyof TSpec ? TSpec[TKey] : unknown;
  }>;
  readonly count: number;
  readonly sum: Readonly<Record<TSum, number>>;
}

export interface ApplicationModelQueryOptions<TSpec extends object> {
  readonly where?: Partial<TSpec>;
  readonly limit?: number;
  readonly cursor?: string;
  readonly orderBy?: readonly string[];
}

export interface ApplicationModelQueryPage<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly items: readonly ApplicationModelObject<TSpec, TStatus>[];
  readonly nextCursor?: string;
}

export interface ApplicationModelPatch<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly spec?: ApplicationModelUpdatePatch<TSpec>;
  readonly status?: Partial<TStatus>;
}

export interface ApplicationModelIndexOptions<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly partitionBy?: keyof TSpec | string;
  readonly filter?: Partial<TSpec> | Partial<TStatus>;
  readonly orderBy?: readonly string[];
  readonly unique?: boolean;
}

export interface ApplicationModelIndexBinding<TSpec extends object, TStatus extends object = Record<string, never>> {
  readonly name: string;
  query(partition: string, options?: Omit<ApplicationModelQueryOptions<TSpec>, 'where'>): Promise<ApplicationModelQueryPage<TSpec, TStatus>>;
}

export interface ApplicationModelEventRegistrar<TSpec extends object, TStatus extends object = Record<string, never>> {
  created(handler: ApplicationModelEventHandler<TSpec, TStatus>): ApplicationModelEventBinding;
  updated(handler: ApplicationModelEventHandler<TSpec, TStatus>): ApplicationModelEventBinding;
  deleted(handler: ApplicationModelEventHandler<TSpec, TStatus>): ApplicationModelEventBinding;
}

export type ApplicationModelEventHandler<TSpec extends object, TStatus extends object = Record<string, never>> = (model: ApplicationModelObject<TSpec, TStatus>) => unknown | Promise<unknown>;

export interface ApplicationModelEventBinding {
  readonly kind: 'applicationModelEvent';
  readonly event: 'created' | 'updated' | 'deleted';
}

const applicationModelCommandOwners = new WeakMap<object, object>();

/** Private source-identity check; serialized handler names are not ownership. */
export function applicationModelCommandBelongsToScope(binding: object, scope: object): boolean {
  return applicationModelCommandOwners.get(binding) === scope;
}

interface ApplicationModelGraphState extends ApplicationGraphState, ApplicationProviderState {
  readonly appResource?: { readonly kind: string };
  /** Bound application databases, used to find the command processor group a model inherits. */
  readonly databases?: ReadonlyMap<string, { readonly name: string; readonly processor?: ApplicationProcessorOptions }>;
}

/**
 * Resolves the command processor a model command runs in. Command processors
 * are shared by database domain: with no `processor.group` the command joins
 * its database binding's group (or `<database>-commands`). An explicit group
 * still gives the model its own processor. Deployment options without a group
 * are refused because they would silently configure the shared processor.
 */
function resolveApplicationCommandProcessor(
  state: ApplicationModelGraphState,
  model: ApplicationModelBinding<object, object>,
  commandId: string,
  requested: ApplicationProcessorOptions | undefined,
): { readonly group: string; readonly options: ApplicationProcessorOptions | undefined } {
  if (requested?.group !== undefined) return { group: requested.group, options: requested };
  const ownKeys = Object.entries(requested ?? {}).filter(([, value]) => value !== undefined).map(([key]) => key);
  if (ownKeys.length > 0) {
    throw new Error(`Model ${model.name} command ${commandId} sets processor options (${ownKeys.join(', ')}) without processor.group. Command processors are shared by database, so these options would silently configure the processor of every model on the database. Set processor.group to give the model its own processor, or put the options on the database binding.`);
  }
  const binding = state.databases?.get(model.runtime.authorityName ?? '');
  const inherited = binding?.processor;
  if (inherited?.group !== undefined) return { group: inherited.group, options: inherited };
  return { group: `${kubernetesNameSegment(binding?.name ?? model.runtime.database)}-commands`, options: inherited };
}

export function resolveApplicationTransactionalDatabase(state: ApplicationModelGraphState, entityName: string, database: ApplicationModelOptions['database']): ApplicationTransactionalDatabaseProvider {
  const implementation = applicationTransactionalDatabaseImplementation(database) ?? applicationTransactionalDatabaseImplementation(state.providers.database) ?? applicationTransactionalDatabaseImplementation(state.defaults.database);
  if (!implementation) {
    throw new Error(`app.model(${JSON.stringify(entityName)}) requires a typed TransactionalDatabase provider. Bind the golden path with app.database.postgres("name"), use app.provide(TransactionalDatabase, TransactionalDatabase.postgres(...)), app.defaults({ database: provider }), or pass { database: provider }.`);
  }
  return implementation;
}

export function recordApplicationModelGraph<TSpec extends object, TStatus extends object>(state: ApplicationModelGraphState, entity: EntityDefinition<TSpec, TStatus>, provider: ApplicationTransactionalDatabaseProvider, options: ApplicationModelOptions<TSpec, TStatus> | undefined, runtime: ApplicationRuntimeModelContract): void {
  const modelName = options?.name ?? entity.name;
  const nodeId = applicationGraphNodeId('model', modelName);
  const qualification = applicationProviderQualificationFor(
    options?.database,
  );
  const providerNodeId = applicationProviderNodeId(
    'TransactionalDatabase',
    qualification,
  );
  const providerResources = applicationTransactionalDatabaseProviderResources(provider, modelName);
  const migration = (isProviderOwnedPostgresProvider(provider) ? undefined : provider.migrations) ?? { strategy: 'none', compatibility: 'schemaCompatibleOnly' };
  const schema = options?.schema;
  recordApplicationProviderGraph(
    state,
    'TransactionalDatabase',
    'transactionalDatabase',
    provider,
    qualification,
  );
  addApplicationGraphNode(state, {
    id: nodeId,
    kind: 'model',
    name: modelName,
    stability: 'stable',
    entity: { name: entity.name },
    database: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    schema: {
      identity: applicationModelIdentity(schema),
      constraints: applicationTransactionalDatabaseConstraints(schema),
      indexes: applicationTransactionalDatabaseIndexes(schema),
      migrations: { strategy: migration.strategy, compatibility: migration.compatibility },
      transactions: schema?.transactions ?? 'supported',
      retention: schema?.retention ?? { mode: 'retain' },
      guarantees: applicationTransactionalDatabaseGuarantees(schema, migration),
    },
    materialization: {
      mode: 'providerBacked',
      provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
      backingResources: providerResources,
      connection: applicationTransactionalDatabaseRuntime(provider, modelName, providerResources),
      runtimeBoundary: applicationModelRuntimeBoundary(),
      reconciliation: { ...applicationTransactionalDatabaseReconciliation(provider), schemaDrift: migration.strategy === 'generatedJob' ? 'generatedMigrationJob' : 'failClosed' },
    },
    common: {
      identity: { fields: applicationModelIdentity(schema), encoding: 'scalar' },
      snapshot: { shape: 'identity-value-revision', revisionOptional: true },
      changes: { authority: 'transactional-database-outbox', rawWrites: 'explicit-invalidation-required' },
      relationships: [],
      operations: [{
        name: 'create',
        operation: 'create',
        transport: 'command',
        publicId: `${modelName}.create`,
        authorization: 'undeclared',
      }],
    },
    runtime,
    generatedResources: providerResources.map((resource) => ({
      role: 'providerDependency',
      graphNode: { nodeId },
      resource,
      artifact: { kind: 'providerContract', name: `${modelName}-transactional-database` },
      dependsOn: [{ nodeId: providerNodeId }],
    })),
  });
  addApplicationGraphEdge(state, { from: { nodeId: providerNodeId }, to: { nodeId }, relationship: 'provides' });
  const requirementId = applicationTransactionalDatabaseRequirementId(modelName);
  addApplicationProviderRequirement(state, {
    id: requirementId,
    interface: 'TransactionalDatabase',
    consumer: { nodeId },
    provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    required: true,
    purpose: 'transactionalDatabase',
    diagnostics: {
      missing: `Model ${modelName} requires a TransactionalDatabase provider. Bind the golden path with app.database.postgres("name"), use app.provide(TransactionalDatabase, { kind: "postgres", ... }), or pass an explicit database.`,
      ambiguous: `Model ${modelName} has multiple TransactionalDatabase providers. Bind the model to one provider explicitly.`,
    },
  });
  addApplicationProviderBinding(state, {
    requirement: requirementId,
    provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    generatedResources: providerResources,
    runtime: applicationTransactionalDatabaseRuntime(provider, modelName, providerResources),
    metadataLinks: [{ graphNode: { nodeId: providerNodeId }, artifact: { kind: 'providerContract', name: `${modelName}-transactional-database` }, purpose: 'providerDependency' }],
  });
  if (migration.strategy === 'generatedJob') {
    recordApplicationModelMigrationJobGraph(state, modelName, nodeId, provider, providerResources);
  }
}

// typecast-boundary: Drizzle relation metadata is normalized into the closed graph constraint union after integrity filtering.
export function recordApplicationNativeModelGraph<TTable extends AnyPgTable>(
  state: ApplicationModelGraphState,
  model: DrizzleApplicationModelFacet<TTable>,
  provider: ApplicationTransactionalDatabaseProvider | ApplicationProviderSelectionValue<ApplicationTransactionalDatabaseProvider>,
  runtime: ApplicationRuntimeModelContract,
  migrations: { readonly artifact?: string; readonly digest?: string; readonly afterFramework?: { readonly path: string; readonly digest?: string } } = {},
  qualification?: ApplicationProviderQualification,
): void {
  const nodeId = applicationGraphNodeId('model', model.name);
  const providerNodeId = applicationProviderNodeId(
    'TransactionalDatabase',
    qualification,
  );
  const deferred = isApplicationProviderSelection(provider);
  const providerResources = deferred ? [] : applicationTransactionalDatabaseProviderResources(
    provider,
    runtime.authorityName ?? model.name,
  );
  recordApplicationProviderGraph(
    state,
    'TransactionalDatabase',
    'nativeRelationalModel',
    provider,
    qualification,
  );
  addApplicationGraphNode(state, {
    id: nodeId,
    kind: 'model',
    name: model.name,
    stability: 'stable',
    entity: { name: model.name },
    database: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    schema: {
      identity: model.identity.fields,
      constraints: model.relationships.filter((relationship) => relationship.integrity === 'foreign-key').map((relationship) => ({ name: `${model.name}_${relationship.name}_fk`, fields: relationship.fields, kind: 'foreignKey' as const })),
      indexes: [],
      migrations: { strategy: migrations.artifact ? 'external' : 'none', compatibility: 'requiresExplicitMigration' },
      transactions: 'required',
      retention: { mode: 'retain' },
      guarantees: {
        identity: 'stableId',
        uniqueness: 'databaseConstraint',
        indexes: 'declaredSecondaryIndexes',
        transactions: 'required',
        retention: 'retain',
        migrationOwnership: migrations.artifact ? 'external' : 'none',
      },
    },
    materialization: {
      mode: 'providerBacked',
      provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
      backingResources: providerResources,
      connection: deferred ? {} : applicationTransactionalDatabaseRuntime(provider, model.name, providerResources),
      runtimeBoundary: applicationModelRuntimeBoundary(),
      reconciliation: { ...(deferred
        ? { ownership: 'external' as const, deletionPolicy: 'retain' as const }
        : applicationTransactionalDatabaseReconciliation(provider)), schemaDrift: 'failClosed' },
    },
    native: {
      kind: 'drizzle-table',
      authority: 'postgres',
      artifact: { name: model.table.name, ...(model.table.schema ? { schema: model.table.schema } : {}), database: model.database, ...(migrations.artifact ? { migrations: { path: migrations.artifact, ...(migrations.digest ? { digest: migrations.digest } : {}), ...(migrations.afterFramework ? { afterFramework: migrations.afterFramework } : {}) } } : {}) },
      schemaAuthority: 'drizzle',
      runtimeSchema: 'derived-arktype',
      nativeApi: 'preserved',
    },
    common: {
      identity: model.identity,
      ...(model.revision ? { revision: model.revision } : {}),
      snapshot: { shape: 'identity-value-revision', revisionOptional: true },
      changes: { authority: 'postgres-change-log', rawWrites: 'explicit-invalidation-required' },
      relationships: model.relationships,
      ...(model.runtimeRoles ? { runtimeRoles: model.runtimeRoles } : {}),
      operations: [{
        name: 'create',
        operation: 'create',
        transport: 'command',
        publicId: `${model.name}.create`,
        authorization: 'undeclared',
      }],
    },
    runtime: { ...runtime, storageShape: 'native-relational' },
    generatedResources: providerResources.map((resource) => ({
      role: 'providerDependency',
      graphNode: { nodeId },
      resource,
      artifact: { kind: 'providerContract', name: `${model.name}-native-relational-transactional-database` },
      dependsOn: [{ nodeId: providerNodeId }],
    })),
  });
  addApplicationGraphEdge(state, { from: { nodeId: providerNodeId }, to: { nodeId }, relationship: 'provides' });
  const requirementId = applicationTransactionalDatabaseRequirementId(model.name);
  addApplicationProviderRequirement(state, {
    id: requirementId,
    interface: 'TransactionalDatabase',
    consumer: { nodeId },
    provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    required: true,
    purpose: 'transactionalDatabase',
    diagnostics: {
      missing: `Native relational model ${model.name} requires its registered PostgreSQL database provider.`,
      ambiguous: `Native relational model ${model.name} is associated with more than one PostgreSQL database provider.`,
    },
  });
  addApplicationProviderBinding(state, {
    requirement: requirementId,
    provider: { interface: 'TransactionalDatabase', nodeId: providerNodeId },
    generatedResources: providerResources,
    runtime: deferred ? {} : applicationTransactionalDatabaseRuntime(provider, model.name, providerResources),
    metadataLinks: [{ graphNode: { nodeId: providerNodeId }, artifact: { kind: 'providerContract', name: `${model.name}-native-relational-transactional-database` }, purpose: 'providerDependency' }],
  });
}

export function recordApplicationAnalyticalNativeModelGraph<
  TTable extends AnyPgTable,
>(
  state: ApplicationModelGraphState,
  model: DrizzleAnalyticalApplicationModelFacet<TTable>,
  providerInput:
    | ApplicationAnalyticalDatabaseProvider
    | ApplicationProviderBinding<ApplicationAnalyticalDatabaseProvider>,
): void {
  const nodeId = applicationGraphNodeId('model', model.name);
  const qualification = applicationProviderQualificationFor(providerInput);
  const providerNodeId = applicationProviderGraphNodeId(
    'AnalyticalDatabase',
    qualification,
  );
  const implementation =
    providerInput
    && typeof providerInput === 'object'
    && Reflect.get(providerInput, 'kind') === 'applicationProvider'
      ? Reflect.get(providerInput, 'implementation')
      : providerInput;
  if (
    !state.graphNodes.some(
      (node) => node.kind === 'provider' && node.id === providerNodeId,
    )
  ) {
    recordApplicationProviderGraph(
      state,
      'AnalyticalDatabase',
      'nativeAnalyticalModel',
      implementation,
      qualification,
    );
  }
  const providerRef = {
    interface: 'AnalyticalDatabase' as const,
    nodeId: providerNodeId,
  };
  addApplicationGraphNode(state, {
    id: nodeId,
    kind: 'model',
    name: model.name,
    stability: 'stable',
    entity: { name: model.name },
    database: providerRef,
    schema: {
      identity: model.identity.fields,
      constraints: [],
      indexes: [],
      migrations: {
        strategy: 'none',
        compatibility: 'requiresExplicitMigration',
      },
      transactions: 'unsupported',
      retention: { mode: 'retain' },
    },
    materialization: {
      mode: 'providerBacked',
      provider: providerRef,
      backingResources: [],
      connection: {},
      runtimeBoundary: applicationModelRuntimeBoundary(),
      reconciliation: {
        ownership: 'external',
        schemaDrift: 'failClosed',
        deletionPolicy: 'retain',
      },
    },
    native: {
      kind: 'drizzle-table',
      authority: 'analytical-database',
      artifact: {
        name: model.table.name,
        ...(model.table.schema ? { schema: model.table.schema } : {}),
      },
      schemaAuthority: 'drizzle',
      runtimeSchema: 'derived-arktype',
      nativeApi: 'preserved',
    },
    common: {
      identity: model.identity,
      snapshot: {
        shape: 'identity-value-revision',
        revisionOptional: true,
      },
      changes: {
        authority: 'analytical-checkpoint',
        rawWrites: 'explicit-invalidation-required',
      },
      relationships: model.relationships,
      ...(model.runtimeRoles ? { runtimeRoles: model.runtimeRoles } : {}),
      operations: [],
    },
  });
  addApplicationGraphEdge(state, {
    from: { nodeId: providerNodeId },
    to: { nodeId },
    relationship: 'provides',
  });
  const requirementId = `analytical-database.${model.name}`;
  addApplicationProviderRequirement(state, {
    id: requirementId,
    interface: 'AnalyticalDatabase',
    consumer: { nodeId },
    provider: providerRef,
    required: true,
    purpose: 'analyticalDatabase',
    diagnostics: {
      missing: `Analytical model ${model.name} requires its declared AnalyticalDatabase provider.`,
      ambiguous: `Analytical model ${model.name} is associated with more than one AnalyticalDatabase provider.`,
    },
  });
  addApplicationProviderBinding(state, {
    requirement: requirementId,
    provider: providerRef,
    generatedResources: [],
    runtime: {},
    metadataLinks: [],
  });
}

export function recordApplicationModelCommandGraph<
  TSpec extends object,
  TStatus extends object,
  TInput extends object,
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>>,
  TRecordSnapshot extends boolean = true,
>(
  state: ApplicationModelGraphState,
  model: ApplicationModelBinding<TSpec, TStatus>,
  command: CommandDefinition<TInput, TOutput, TErrors>,
  options: ApplicationModelCommandOptions<TInput, TSpec> & { readonly recordSnapshot?: TRecordSnapshot },
  handler: ApplicationModelCommandHandler<TSpec, TStatus, TInput, TOutput, TErrors>,
): ApplicationModelCommandBinding<TInput, TOutput, TSpec, TStatus, TRecordSnapshot> {
  const modelNodeId = applicationGraphNodeId('model', model.name);
  const commandNodeId = applicationGraphNodeId('command', command.id);
  const handlerName = `${model.name}-${command.id}`;
  const handlerNodeId = applicationGraphNodeId('command-handler', handlerName);
  const { group: processorName, options: processorOptions } = resolveApplicationCommandProcessor(state, model as ApplicationModelBinding<object, object>, command.id, options.processor);
  const processorNodeId = applicationGraphNodeId('processor', processorName);
  const publicName = applicationCommandPublicName(options.publicName, command.name);
  const missingPolicy = applicationCommandMissingPolicy(options.missing);
  const nullableCompletionSpec = (spec: unknown): unknown => {
    const orMethod = spec && (typeof spec === 'object' || typeof spec === 'function')
      ? Reflect.get(spec, 'or')
      : undefined;
    return typeof orMethod === 'function' ? Reflect.apply(orMethod, spec, ['null']) : spec;
  };
  const completionEvent =
    (options.__operation ?? 'custom') === 'custom'
      ? event(
          `models.${model.name}.${publicName}.completed.v1`,
          {
            get payload() {
              const completionSpecSchema = missingPolicy === 'allow'
                ? nullableCompletionSpec(model.entity.spec)
                : model.entity.spec;
              // typecast: ArkType cannot prove a heterogeneous generic object
              // definition assembled from the model and command schemas, but
              // both schemas already satisfy this registrar's object bounds.
              return arkType({
                operation: `'${publicName}'`,
                identity: 'string',
                previous: completionSpecSchema,
                current: completionSpecSchema,
                result: command.output,
                revision: 'string',
              } as never) as unknown as SchemaInput<object>;
            },
          },
        )
      : undefined;
  if (state.graphNodes.some((node) => node.id === handlerNodeId)) {
    throw new Error(`Model ${model.name} already has a handler for command ${command.id}. Command handlers must be unambiguous within an application graph.`);
  }
  if (state.graphNodes.some((node) => node.kind === 'commandHandler' && node.command.nodeId === commandNodeId)) {
    throw new Error(`Command ${command.id} already has a handler in this application graph. Durable command routing requires exactly one owning handler per versioned command contract.`);
  }

  const key = options.__generatedSources?.key
    ? applicationGeneratedCommandFunctionExpression('key', model.name, command.id, options.__generatedSources.key)
    : applicationCommandFunctionExpression('key', model.name, command.id, options.key);
  const idempotencyKey = options.idempotencyKey
    ? options.__generatedSources?.idempotencyKey
      ? applicationGeneratedCommandFunctionExpression('idempotencyKey', model.name, command.id, options.__generatedSources.idempotencyKey)
      : applicationCommandFunctionExpression('idempotencyKey', model.name, command.id, options.idempotencyKey)
    : undefined;
  const declaredTransactionModels = uniqueApplicationModelBindings(options.transaction?.models ?? []);
  const generatedBindings = Object.entries(options.__generatedModelBindings ?? {});
  const directModelBindingsMap = new Map<string, ApplicationModelBinding<object, object>>();
  const bind = (identifier: string, participant: ApplicationModelBinding<object, object>) => {
    directModelBindingsMap.set(identifier, participant);
  };
  // The models the handler may write, as a compiled callback infers them: a write method or delete it calls, or a
  // model it hands to a helper the analysis cannot follow. A model reached only through its read methods is read.
  // Distinguish mutating writes (`edit`/`delete`) from create-only (`insert`) so read-before-insert on immutable rows
  // does not take an exclusive edit fence on existing rows.
  const callbackModelWrites = applicationCallbackModelWrites(expandApplicationCallbackDependencies({
    calls: options.__generatedCalls,
    bindings: options.__generatedModelBindings,
    awaited: options.__generatedAwaitedCalls,
  }));
  const writtenModelNames = callbackModelWrites.written;
  for (const [identifier, participant] of generatedBindings) {
    if (
      participant
      && typeof participant === 'object'
      && Reflect.get(participant, 'kind') === 'applicationModel'
    ) {
      bind(identifier, participant as ApplicationModelBinding<object, object>);
      continue;
    }
    if (participant && typeof participant === 'object') {
      const direct = nativeApplicationModelBindingFor(participant);
      if (direct) {
        bind(identifier, direct);
        continue;
      }
    }
    const methodDep = applicationNativeModelMethodDependencyFor(participant);
    if (methodDep) {
      const targetBinding = nativeApplicationModelBindingFor(methodDep.model);
      const modelIdentifier = identifier.endsWith(`.${methodDep.method}`)
        ? identifier.slice(0, -(`.${methodDep.method}`).length)
        : identifier;
      if (targetBinding && modelIdentifier) {
        bind(modelIdentifier, targetBinding);
        continue;
      }
    }
    const deleteTable = applicationModelForDeleteOperation(participant);
    if (deleteTable) {
      const targetBinding = nativeApplicationModelBindingFor(deleteTable);
      const modelIdentifier = identifier.replace(/\.(?:delete|deleteMany)$/u, '');
      if (targetBinding && modelIdentifier) {
        bind(modelIdentifier, targetBinding);
      }
    }
  }
  const directModelBindings = [...directModelBindingsMap.entries()]
    .map(([identifier, participant]) => ({
      identifier,
      participant,
      access: writtenModelNames.has(participant.name) ? 'write' as const : 'read' as const,
    }))
    .sort((left, right) => left.identifier.localeCompare(right.identifier));
  const queryBindings = generatedBindings
    .flatMap(([identifier, candidate]) => {
      const query = applicationQueryBindingForOperation(candidate);
      return query ? [{ identifier, query: { nodeId: `query.${query.id}` } }] : [];
    })
    .filter(
      (binding, index, bindings) =>
        !/^generatedCall\d+$/.test(binding.identifier)
        && bindings.findIndex(
          (candidate) =>
            candidate.identifier === binding.identifier
            && candidate.query.nodeId === binding.query.nodeId,
        ) === index,
    )
    .sort((left, right) =>
      `${left.identifier}:${left.query.nodeId}`.localeCompare(
        `${right.identifier}:${right.query.nodeId}`,
      ));
  const generatedEvents = [
    ...(completionEvent
      ? [{
          identifier: '__archimancyCompletionEvent',
          event: completionEvent as EventDefinition<object>,
        }]
      : []),
    ...Object.entries(options.__generatedEventBindings ?? {}).map(
      ([identifier, generated]) => ({ identifier, event: generated }),
    ),
    ...generatedBindings.flatMap(([identifier, candidate]) =>
      candidate
      && typeof candidate === 'object'
      && Reflect.get(candidate, 'kind') === 'archimancyEvent'
        ? [{ identifier, event: candidate as EventDefinition<object> }]
        : []),
  ];
  const generatedEventIdentifiers = new Set<string>();
  const generatedEventIdsByIdentifier = new Map<string, string>();
  for (const { identifier, event: generated } of generatedEvents) {
    const previous = generatedEventIdsByIdentifier.get(identifier);
    if (previous && previous !== generated.id) {
      throw new Error(
        `Model ${model.name} command ${command.id} binds generated event identifier ${identifier} to both ${previous} and ${generated.id}.`,
      );
    }
    generatedEventIdentifiers.add(identifier);
    generatedEventIdsByIdentifier.set(identifier, generated.id);
  }
  const generatedCommands = generatedBindings.flatMap(([identifier, candidate]) => {
    if (
      candidate
      && typeof candidate === 'object'
      && Reflect.get(candidate, 'kind') === 'archimancyCommand'
    ) {
      return [{
        identifier,
        command: candidate as CommandDefinition<
          object,
          object,
          Readonly<Record<string, object>>
        >,
      }];
    }
    const binding = applicationModelCommandBindingForOperation(candidate);
    return binding
      ? [{
          identifier,
          command: applicationOutboxCommandDefinition(
            state,
            model.name,
            command.id,
            candidate as ApplicationOperationLike,
          ),
        }]
      : [];
  });
  const selfRead = declaredTransactionModels.some((participant) => participant.name === model.name);
  const transactionModels = uniqueApplicationModelBindings([
    model,
    ...declaredTransactionModels,
    ...directModelBindings.map(({ participant }) => participant),
  ]);
  const historyModels = uniqueApplicationModelBindings([...(options.history ? [model] : []), ...(options.transaction?.history ?? [])]);
  // The participants the handler may mutate (`update`/`delete`), read for edit so a read followed by an edit of the
  // same row takes turns. Create-only participants (`insert`/`create` with zero update/delete) stay out of `editModels`
  // so point reads on existing immutable rows do not serialize on an exclusive lock.
  const contextModelWrites = new Set<string>();
  const contextModelCreateOnly = new Set<string>();
  for (const entry of options.__generatedContextModelWrites ?? []) {
    if (entry.startsWith('create:')) {
      contextModelCreateOnly.add(entry.slice('create:'.length));
    } else {
      contextModelWrites.add(entry);
    }
  }
  const editModels = transactionModels
    .filter((participant) => participant.name !== model.name
      && (contextModelWrites.has('*') || contextModelWrites.has(participant.name) || callbackModelWrites.mutated.has(participant.name)))
    .map((participant) => participant.name)
    .sort();
  const editModelSet = new Set(editModels);
  const createOnlyModels = transactionModels
    .filter((participant) => participant.name !== model.name
      && !editModelSet.has(participant.name)
      && (contextModelCreateOnly.has(participant.name) || callbackModelWrites.createOnly.has(participant.name)))
    .map((participant) => participant.name)
    .sort();
  const transactionModelIds = new Set(transactionModels.map((participant) => applicationGraphNodeId('model', participant.name)));
  for (const historyModel of historyModels) {
    if (!transactionModelIds.has(applicationGraphNodeId('model', historyModel.name))) {
      throw new Error(`Model ${model.name} command ${command.id} declares history for ${historyModel.name}, but that model is not a transaction participant.`);
    }
  }
  validateApplicationCommandTransactionDomain(state, model.name, command.id, transactionModels);

  const generatedEventIds = new Set(generatedEvents.map(({ event }) => event.id));
  const explicitOutboxEvents = [
    ...(options.events ?? []),
    ...(options.transaction?.outbox ?? []),
  ].filter((event) => !generatedEventIds.has(event.id));
  const outboxEvents = [
    ...explicitOutboxEvents,
    ...generatedEvents.map(({ event }) => event),
  ];
  if (new Set(outboxEvents.map((event) => event.id)).size !== outboxEvents.length) throw new Error(`Model ${model.name} command ${command.id} declares a duplicate outbox event.`);
  const generatedCommandIds = new Set(generatedCommands.map(({ command: generated }) => generated.id));
  const explicitOutboxCommands = (options.transaction?.commands ?? [])
    .map((outboxCommand) =>
      applicationOutboxCommandDefinition(state, model.name, command.id, outboxCommand))
    .filter((outboxCommand) => !generatedCommandIds.has(outboxCommand.id));
  const outboxCommands = [
    ...explicitOutboxCommands,
    ...generatedCommands.map(({ command: generated }) => generated),
  ];
  const rawHandlerSource = options.__generatedSources?.handler
    ? applicationGeneratedCommandFunctionSource('handler', model.name, command.id, options.__generatedSources.handler)
    : applicationCommandFunctionSource('handler', model.name, command.id, handler);
  const eventBindings = [
    ...(explicitOutboxEvents.length > 0
      ? applicationCommandEventBindings(
          `${rawHandlerSource}\n${options.__generatedBeforeCommit?.source ?? ''}`,
          explicitOutboxEvents,
          model.name,
          command.id,
          generatedEventIdentifiers,
        )
      : []),
    ...generatedEvents.map(({ identifier, event: generated }) => ({
      identifier,
      event: { nodeId: applicationGraphNodeId('event', generated.id) },
    })),
  ];
  const commandBindings = [
    ...(explicitOutboxCommands.length > 0
      ? applicationCommandOutboxBindings(
          `${rawHandlerSource}\n${options.__generatedBeforeCommit?.source ?? ''}`,
          explicitOutboxCommands,
          model.name,
          command.id,
        )
      : []),
    ...generatedCommands.map(({ identifier, command: generated }) => ({
      identifier,
      command: { nodeId: applicationGraphNodeId('command', generated.id) },
    })),
  ];
  for (const binding of directModelBindings) {
    if ([...eventBindings, ...commandBindings].some(({ identifier }) => identifier === binding.identifier)) {
      throw new Error(`Model ${model.name} command ${command.id} uses ${binding.identifier} as both an emitted contract and a direct model binding.`);
    }
  }
  const retention = applicationCommandRetention(options.retention, model.name, command.id);
  if (options.recordSnapshot !== undefined && typeof options.recordSnapshot !== 'boolean') {
    throw new Error(`Model ${model.name} command ${command.id} recordSnapshot must be a boolean.`);
  }
  const handlerInjectedIdentifiers = [
    ...eventBindings.map(({ identifier }) => identifier.split('.')[0] ?? identifier),
    ...commandBindings.map(({ identifier }) => identifier.split('.')[0] ?? identifier),
    ...directModelBindings.map(({ identifier }) => identifier.split('.')[0] ?? identifier),
    ...queryBindings.map(({ identifier }) => identifier.split('.')[0] ?? identifier),
    ...(options.__generatedBeforeCommit ? ['__archimancyBeforeCommit', '__archimancyRunBeforeCommit'] : []),
  ];
  let handlerSource = rawHandlerSource;
  let handlerCallback: import('@archimancy/core').ApplicationSerializedCallbackContract | undefined;
  if (!options.__generatedSources?.handler && !options.__generatedBeforeCommit && instrumentedApplicationCallbackSource(handler)) {
    const serializedHandler = serializeApplicationCallback({
      registrar: 'app.command',
      argumentIndex: 2,
      property: 'handler',
      label: `Model ${model.name} command ${command.id} handler`,
      callback: handler,
      injectedIdentifiers: handlerInjectedIdentifiers,
      allowDeferredResolution: true,
    });
    assertApplicationCommandSourceAllowed('handler', model.name, command.id, serializedHandler.source);
    handlerSource = serializedHandler.source;
    if (serializedHandler.dependencies) {
      handlerCallback = serializedHandler;
    }
  }
  if (!handlerCallback && !applicationCompiledRuntime) {
    validateApplicationCommandHandlerClosure(
      handlerSource,
      [...eventBindings, ...commandBindings],
      [
        ...directModelBindings.map(({ identifier }) => identifier),
        ...(options.__generatedBeforeCommit
          ? [
              '__archimancyBeforeCommit',
              '__archimancyRunBeforeCommit',
              ...queryBindings.map(({ identifier }) => identifier),
            ]
          : []),
      ],
      model.name,
      command.id,
    );
  }
  let initializeSource: string | undefined;
  let initializeCallback: import('@archimancy/core').ApplicationSerializedCallbackContract | undefined;
  if (typeof options.missing === 'object' && options.missing !== null && 'initialize' in options.missing) {
    if (options.__generatedSources?.initialize) {
      initializeSource = applicationGeneratedCommandFunctionSource('initialize', model.name, command.id, options.__generatedSources.initialize);
    } else if (instrumentedApplicationCallbackSource(options.missing.initialize)) {
      const serializedInit = serializeApplicationCallback({
        registrar: 'app.command',
        argumentIndex: 1,
        property: 'missing.initialize',
        label: `Model ${model.name} command ${command.id} initialize`,
        callback: options.missing.initialize,
        injectedIdentifiers: [],
        allowDeferredResolution: true,
      });
      assertApplicationCommandSourceAllowed('initialize', model.name, command.id, serializedInit.source);
      initializeSource = serializedInit.source;
      if (serializedInit.dependencies) {
        initializeCallback = serializedInit;
      }
    } else {
      initializeSource = applicationCommandFunctionSource('initialize', model.name, command.id, options.missing.initialize);
    }
  }
  addApplicationGraphNode(state, {
    id: commandNodeId,
    kind: 'command',
    name: command.id,
    stability: 'stable',
    contract: {
      name: command.name,
      version: command.version,
      input: declaredMessageSchema(() => command.input, `${command.id}.input`),
      output: declaredMessageSchema(() => command.output, `${command.id}.output`),
      // typecast: Object.keys erases the mapped error-schema value type; every value still originates from command.errors.
      errors: Object.keys(command.errors).sort().map((name) => ({ name, schema: declaredMessageSchema(() => command.errors[name] as SchemaInput<object>, `${command.id}.errors.${name}`) })),
    },
  });

  const modelNode = state.graphNodes.find((node): node is ApplicationModelNode => node.id === modelNodeId && node.kind === 'model');
  if (!modelNode?.common) throw new Error(`Model ${model.name} command ${command.id} cannot attach its public operation to a missing model graph node.`);
  const authorityKey = `${model.name}:${publicName}`;
  const registeredAuthority = applicationModelCommandAuthorities.get(command)?.get(authorityKey);
  const operation: ApplicationModelOperationGraphContract = {
    name: publicName,
    operation: options.__operation ?? 'custom',
    transport: 'command',
    publicId: command.id,
    input: declaredMessageSchema(() => command.input, `${command.id}.input`),
    output: declaredMessageSchema(() => command.output, `${command.id}.output`),
    authorization: 'application-defined',
    ...(registeredAuthority ? { authority: registeredAuthority } : {}),
  };
  const operations = [...(modelNode.common.operations ?? []).filter((candidate) => candidate.name !== publicName), operation];
  addApplicationGraphNode(state, { ...modelNode, common: { ...modelNode.common, operations } });

  const eventLog = applicationEventLogImplementation(state.providers.eventLogs) ?? applicationEventLogImplementation(state.defaults.eventLogs);
  if (!eventLog) {
    throw new Error(`Model ${model.name} command ${command.id} requires an EventLog provider. Bind EventLog to an EventLog implementation such as EventLog.jetStream() or EventLog.rivet().`);
  }
  recordApplicationProviderGraph(state, 'EventLog', 'commandTransport', eventLog);
  for (const event of outboxEvents) {
    const eventNodeId = applicationGraphNodeId('event', event.id);
    addApplicationGraphNode(state, {
      id: eventNodeId,
      kind: 'event',
      name: event.id,
      stability: 'stable',
      contract: { name: event.name, version: event.version, payload: declaredMessageSchema(() => event.payload, `${event.id}.payload`) },
    });
  }
  for (const emittedCommand of outboxCommands) {
    addApplicationGraphNode(state, {
      id: applicationGraphNodeId('command', emittedCommand.id),
      kind: 'command',
      name: emittedCommand.id,
      stability: 'stable',
      contract: {
        name: emittedCommand.name,
        version: emittedCommand.version,
        input: declaredMessageSchema(() => emittedCommand.input, `${emittedCommand.id}.input`),
        output: declaredMessageSchema(() => emittedCommand.output, `${emittedCommand.id}.output`),
        // typecast: Object.keys erases the mapped durable-error schema key while every value still originates from this command definition.
        errors: Object.keys(emittedCommand.errors).sort().map((name) => ({ name, schema: declaredMessageSchema(() => emittedCommand.errors[name] as SchemaInput<object>, `${emittedCommand.id}.errors.${name}`) })),
      },
    });
  }

  addApplicationGraphNode(state, {
    id: handlerNodeId,
    kind: 'commandHandler',
    name: handlerName,
    stability: 'stable',
    model: { nodeId: modelNodeId },
    command: { nodeId: commandNodeId },
    key,
    ordering: options.ordering ?? 'serial',
    ...(idempotencyKey ? { idempotencyKey } : {}),
    missing: missingPolicy,
    ...(typeof options.missing === 'object' && options.missing !== null && 'route' in options.missing ? { missingRoute: options.missing.route } : {}),
    transaction: {
      models: transactionModels.map((participant) => ({ nodeId: applicationGraphNodeId('model', participant.name) })),
      modelBindings: directModelBindings.map(({ identifier, participant, access }) => ({
        identifier,
        model: { nodeId: applicationGraphNodeId('model', participant.name) },
        access,
      })),
      ...(selfRead ? { selfRead: true } : {}),
      ...(editModels.length > 0 ? { editModels: editModels.map((name) => ({ nodeId: applicationGraphNodeId('model', name) })) } : {}),
      ...(createOnlyModels.length > 0 ? { createOnlyModels: createOnlyModels.map((name) => ({ nodeId: applicationGraphNodeId('model', name) })) } : {}),
      history: historyModels.map((participant) => ({ nodeId: applicationGraphNodeId('model', participant.name) })),
      outbox: outboxEvents.map((event) => ({ nodeId: applicationGraphNodeId('event', event.id) })),
      commands: outboxCommands.map((item) => ({ nodeId: applicationGraphNodeId('command', item.id) })),
    },
    retry: options.retry ?? { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 100, maxDelayMs: 30_000 },
    retention,
    ...(options.recordSnapshot === false ? { recordSnapshot: false } : {}),
    effectBoundary: 'transactionSafeOnly',
    effectEnforcement: {
      sourceAnalysis: 'closedStructuralAllowlist',
      runtimeMembrane: 'asyncContextAmbientIo',
      externalEffects: 'outboxOrTaskOnly',
    },
    projectionReadiness: {
      submissionAcknowledgement: 'transportOnly',
      durableResultAuthority: 'postgresCommandResults',
      duplicateRecovery: 'idempotentRedelivery',
      correlation: 'commandCorrelationCausation',
      resultRevisionAuthority: 'postgresCommandResults',
      stateRevisionAuthority: 'modelRevision',
      reconciliationLink: 'modelRevisionWhenPresent',
    },
    handlerSource,
    ...(handlerCallback ? { handlerCallback } : {}),
    ...(options.__generatedBeforeCommit
      ? { beforeCommit: options.__generatedBeforeCommit }
      : {}),
    ...(queryBindings.length > 0 ? { queryBindings } : {}),
    ...(completionEvent
      ? {
          completionEvent: {
            nodeId: applicationGraphNodeId('event', completionEvent.id),
          },
        }
      : {}),
    ...(initializeSource ? { initializeSource } : {}),
    ...(initializeCallback ? { initializeCallback } : {}),
    ...(eventBindings.length > 0 ? { eventBindings } : {}),
    ...(commandBindings.length > 0 ? { commandBindings } : {}),
  });

  const currentProcessor = state.graphNodes.find((node): node is ApplicationProcessorNode => node.id === processorNodeId && node.kind === 'processor');
  if (currentProcessor) {
    assertApplicationProcessorRuntimeCompatibility(state, currentProcessor, model.runtime);
  }
  const currentHandlers = currentProcessor?.kind === 'processor' ? currentProcessor.handlers : [];
  const requestedProcessor = normalizeApplicationProcessorOptions(`Model ${model.name} command ${command.id}`, processorOptions, currentProcessor?.deployment);
  const requestedProcessorImage = requestedProcessor.image;
  if (requestedProcessorImage && currentProcessor?.runtimeImage && requestedProcessorImage !== currentProcessor.runtimeImage) {
    throw new Error(`Model ${model.name} command ${command.id} requests processor image ${requestedProcessorImage}, but shared processor ${processorName} already uses ${currentProcessor.runtimeImage}.`);
  }
  const runtimeImage = requestedProcessorImage ?? currentProcessor?.runtimeImage;
  if (currentProcessor && !sameApplicationProcessorDeployment(requestedProcessor.deployment, currentProcessor.deployment)) {
    throw new Error(`Model ${model.name} command ${command.id} requests a processor deployment policy that conflicts with shared processor ${processorName}. Configure every command on the model with the same processor policy.`);
  }
  addApplicationGraphNode(state, {
    id: processorNodeId,
    kind: 'processor',
    name: processorName,
    stability: 'stable',
    handlers: [...currentHandlers, { nodeId: handlerNodeId }],
    runtime: 'node',
    ...(runtimeImage ? { runtimeImage } : {}),
    deployment: currentProcessor?.deployment ?? requestedProcessor.deployment,
    inference: 'generated',
    lifecycle: 'longLived',
    eventLog: { interface: 'EventLog', nodeId: applicationProviderNodeId('EventLog') },
    generatedResources: applicationCommandProcessorGeneratedResources(processorName, model.runtime, eventLog, currentProcessor?.deployment ?? requestedProcessor.deployment),
  });

  addApplicationGraphEdge(state, { from: { nodeId: handlerNodeId }, to: { nodeId: modelNodeId }, relationship: 'dependsOn' });
  addApplicationGraphEdge(state, { from: { nodeId: handlerNodeId }, to: { nodeId: commandNodeId }, relationship: 'dependsOn' });
  for (const event of outboxEvents) {
    addApplicationGraphEdge(state, { from: { nodeId: handlerNodeId }, to: { nodeId: applicationGraphNodeId('event', event.id) }, relationship: 'emits' });
  }
  for (const emittedCommand of outboxCommands) {
    addApplicationGraphEdge(state, { from: { nodeId: handlerNodeId }, to: { nodeId: applicationGraphNodeId('command', emittedCommand.id) }, relationship: 'emits' });
  }
  for (const query of queryBindings) {
    addApplicationGraphEdge(state, {
      from: { nodeId: handlerNodeId },
      to: query.query,
      relationship: 'dependsOn',
    });
  }
  addApplicationGraphEdge(state, { from: { nodeId: processorNodeId }, to: { nodeId: handlerNodeId }, relationship: 'owns' });
  {
    const providerNodeId = applicationProviderNodeId('EventLog');
    const requirementId = `requirement.${handlerNodeId}.event-log`;
    addApplicationGraphEdge(state, { from: { nodeId: providerNodeId }, to: { nodeId: processorNodeId }, relationship: 'provides' });
    addApplicationProviderRequirement(state, {
      id: requirementId,
      interface: 'EventLog',
      consumer: { nodeId: processorNodeId },
      provider: { interface: 'EventLog', nodeId: providerNodeId },
      required: true,
      purpose: 'eventLog',
      diagnostics: {
        missing: `Command processor ${processorName} requires an EventLog provider for committed outbox delivery.`,
        ambiguous: `Command processor ${processorName} has multiple EventLog providers. Bind exactly one provider explicitly.`,
      },
    });
    addApplicationProviderBinding(state, {
      requirement: requirementId,
      provider: { interface: 'EventLog', nodeId: providerNodeId },
      generatedResources: [],
      runtime: applicationEventLogRuntime(eventLog),
    });
  }
  // A direct send outside a generated host may default to the authored JetStream
  // endpoint; every other transport reaches its runtime binding through the environment.
  const natsDefaults = eventLog.kind === 'rivet-event-log' ? undefined : eventLog;
  const subjectPrefix = natsDefaults?.subjectPrefix ?? 'archimancy';
  const servers = natsDefaults ? natsDefaults.servers ?? [applicationTypeKroString('nats://', natsDefaults.name ?? 'archimancy-events', natsDefaults.namespace ? '.' : '', natsDefaults.namespace, '.svc:4222')] : [];
  const directServers = natsDefaults && !applicationEventLogHasDeferredProfileSelection(natsDefaults)
    && servers.every((server): server is string =>
      typeof server === 'string' && applicationTypeKroExpressionValue(server) === undefined)
    ? servers
    : undefined;
  let publisher: Promise<ApplicationEventLogPublisher> | undefined;
  const initialize = typeof options.missing === 'object' && options.missing !== null && 'initialize' in options.missing
    ? options.missing.initialize
    : undefined;
  const targetKey = (
    input: TInput,
    context?: ApplicationCommandRoutingContext,
    messageId?: string,
  ) => canonicalApplicationCommandKey(options.key(input, context, messageId));
  const commandIdempotencyKey = (input: TInput, messageId: string) => options.idempotencyKey?.(input) ?? messageId;
  // The durable executor's JSON Schemas, emitted on the first execution and reused afterwards.
  const executionSchemas = deferredValue(() => ({
    input: declaredMessageSchema(() => command.input, `${command.id}.input`).jsonSchema,
    output: declaredMessageSchema(() => command.output, `${command.id}.output`).jsonSchema,
    // typecast: Object.entries erases the mapped error-schema value type before durable JSON Schema emission.
    errors: Object.fromEntries(Object.entries(command.errors).map(([name, schema]) => [name, declaredMessageSchema(() => schema as SchemaInput<object>, `${command.id}.errors.${name}`).jsonSchema])),
    events: Object.fromEntries(outboxEvents.map((event) => [event.id, declaredMessageSchema(() => event.payload, `${event.id}.payload`).jsonSchema])),
    commands: Object.fromEntries(outboxCommands.map((item) => [item.id, declaredMessageSchema(() => item.input, `${item.id}.input`).jsonSchema])),
  }));
  const binding: ApplicationModelCommandBinding<TInput, TOutput, TSpec, TStatus, TRecordSnapshot> = {
    kind: 'applicationModelCommand',
    name: handlerName,
    model: model.name,
    command: command.id,
    processor: processorName,
    classify(authority) {
      const authorities = applicationModelCommandAuthorities.get(command) ?? new Map();
      authorities.set(authorityKey, authority);
      applicationModelCommandAuthorities.set(command, authorities);
      const current = state.graphNodes.find((node): node is ApplicationModelNode => node.id === modelNodeId && node.kind === 'model');
      if (!current?.common) throw new Error(`Model operation ${model.name}.${publicName} cannot classify a missing model graph node.`);
      const operations = (current.common.operations ?? []).map((candidate) =>
        candidate.name === publicName ? { ...candidate, authority } : candidate);
      addApplicationGraphNode(state, { ...current, common: { ...current.common, operations } });
    },
    route(input, messageId, context) {
      return {
        targetKey: targetKey(input, context, messageId),
        idempotencyKey: commandIdempotencyKey(input, messageId),
      };
    },
    async send(input, delivery) {
      validateApplicationMessage(command.input, input, `${command.id}.input`);
      const key = targetKey(input, undefined, delivery.id);
      publisher ??= Promise.resolve(createApplicationEventLogPublisherFromEnvironment({
        connectionName: `${processorName}-binding`,
        nats: {
          ...(directServers ? { servers: directServers } : {}),
          stream: eventLog.stream ?? 'ARCHIMANCY_EVENTS',
          subjectPrefix,
        },
      }));
      const acknowledgement = await (await publisher).publish({
        id: delivery.id,
        contract: { name: command.name, version: command.version },
        payload: input,
        recordedAt: delivery.recordedAt ?? new Date().toISOString(),
        partitionKey: key,
        routing: { binding: handlerName, targetKey: key, idempotencyKey: commandIdempotencyKey(input, delivery.id) },
        ...(delivery.tenant ? { tenant: delivery.tenant } : {}),
        ...(delivery.correlationId ? { correlationId: delivery.correlationId } : {}),
        ...(delivery.causationId ? { causationId: delivery.causationId } : {}),
        ...(delivery.traceparent ? { traceparent: delivery.traceparent } : {}),
        ...(delivery.attempt ? { attempt: delivery.attempt } : {}),
        ...(delivery.expectedRevision ? { expectedRevision: delivery.expectedRevision } : {}),
        ...(delivery.context ? { trustedContext: delivery.context } : {}),
        ...(delivery.authorizationReceipt ? { authorizationReceipt: delivery.authorizationReceipt } : {}),
      }, 'commands');
      return {
        ...acknowledgement,
        phase: 'transportAcknowledged',
        commandId: delivery.id,
        correlationId: delivery.correlationId ?? delivery.id,
      };
    },
    execute(input, delivery) {
      // typecast: executePostgresModelCommand overloads select WithSnapshot vs WithoutSnapshot from recordSnapshot.
      return executePostgresModelCommand({
        bindingId: handlerName,
        operation:
          options.__operation === 'create' ||
          options.__operation === 'update' ||
          options.__operation === 'delete'
            ? options.__operation
            : 'custom',
        command: { name: command.name, version: command.version },
        errors: Object.keys(command.errors),
        schemas: executionSchemas(),
        model: model.runtime,
        models: transactionModels.map((participant) => participant.runtime),
        ...(selfRead ? { selfRead: true } : {}),
        ...(editModels.length > 0 ? { editModels } : {}),
        ...(createOnlyModels.length > 0 ? { createOnlyModels } : {}),
        historyModels: historyModels.map((participant) => participant.name),
        ...(options.recordSnapshot === false ? { recordSnapshot: false } : {}),
        ...(options.retry ? { retry: options.retry } : {}),
        message: {
          id: delivery.id,
          input,
          targetKey: delivery.targetKey ?? targetKey(input),
          idempotencyKey: delivery.idempotencyKey ?? commandIdempotencyKey(input, delivery.id),
          ...(delivery.tenant ? { tenant: delivery.tenant } : {}),
          ...(delivery.correlationId ? { correlationId: delivery.correlationId } : {}),
          ...(delivery.causationId ? { causationId: delivery.causationId } : {}),
          ...(delivery.traceparent ? { traceparent: delivery.traceparent } : {}),
          ...(delivery.attempt ? { attempt: delivery.attempt } : {}),
          ...(delivery.recordedAt ? { recordedAt: delivery.recordedAt } : {}),
          ...(delivery.expectedRevision ? { expectedRevision: delivery.expectedRevision } : {}),
          ...(delivery.context ? { context: delivery.context } : {}),
          ...(delivery.authorizationReceipt ? { authorizationReceipt: delivery.authorizationReceipt } : {}),
        },
        history: historyModels.some((participant) => participant.name === model.name),
        // typecast: command transaction declarations erase payload specifics after their schemas have been validated and recorded in the graph.
        outbox: outboxEvents as readonly EventDefinition<object>[],
        ...(completionEvent
          ? {
              completionEvent:
                completionEvent as EventDefinition<object>,
            }
          : {}),
        commands: outboxCommands,
        ordering: options.ordering ?? 'serial',
        missing: missingPolicy,
        ...(typeof options.missing === 'object' && options.missing !== null && 'route' in options.missing ? { missingRoute: options.missing.route } : {}),
        ...(initialize ? { initialize } : {}),
        handler,
        ...(delivery.transaction ? { transaction: delivery.transaction } : {}),
        ...(delivery.databaseUrl ? { databaseUrl: delivery.databaseUrl } : {}),
      }) as Promise<PostgresModelCommandResult<TSpec, TStatus, TOutput, TRecordSnapshot>>;
    },
    drain: async () => {
      if (publisher) await (await publisher).drain();
    },
  };
  applicationModelCommandOwners.set(binding, state);
  return binding;
}

/**
 * Removes the replaceable graph slice for one compiler-owned conventional
 * mutation before a transaction policy is attached. Contract, provider, and
 * model nodes are deliberately retained and are overwritten/deduplicated by
 * the subsequent registration.
 */
export function prepareApplicationModelCommandReplacement(
  state: ApplicationModelGraphState,
  modelName: string,
  commandId: string,
): void {
  const handlerName = `${modelName}-${commandId}`;
  const handlerNodeId = applicationGraphNodeId('command-handler', handlerName);
  const handlerIndex = state.graphNodes.findIndex((node) => node.id === handlerNodeId && node.kind === 'commandHandler');
  if (handlerIndex < 0) {
    throw new Error(`Model ${modelName} command ${commandId} cannot attach beforeCommit policy because its generated direct handler is missing.`);
  }
  state.graphNodes.splice(handlerIndex, 1);
  const processors = state.graphNodes.filter((node): node is ApplicationProcessorNode =>
    node.kind === 'processor' && node.handlers.some((handler) => handler.nodeId === handlerNodeId));
  if (processors.length !== 1) {
    throw new Error(`Model ${modelName} command ${commandId} expected exactly one generated processor owner, found ${processors.length}.`);
  }
  for (const processor of processors) {
    addApplicationGraphNode(state, {
      ...processor,
      handlers: processor.handlers.filter((handler) => handler.nodeId !== handlerNodeId),
    });
  }
  for (let index = state.graphEdges.length - 1; index >= 0; index -= 1) {
    const edge = state.graphEdges[index];
    if (edge && (edge.from.nodeId === handlerNodeId || edge.to.nodeId === handlerNodeId)) {
      state.graphEdges.splice(index, 1);
    }
  }
}

export function assertApplicationProcessorRuntimeCompatibility(
  state: Pick<ApplicationGraphState, 'graphNodes'>,
  processor: ApplicationProcessorNode,
  runtime: ApplicationRuntimeModelContract,
): void {
  // Every insertion has already checked this processor's connection domain.
  // Resolve the first usable representative lazily; eagerly mapping all prior
  // handlers repeats graph scans and allocates arrays for every new command.
  let existingRuntime: ApplicationRuntimeModelContract | undefined;
  for (const reference of processor.handlers) {
    const handler = state.graphNodes.find((node) => node.id === reference.nodeId);
    if (handler?.kind !== 'commandHandler') continue;
    const model = state.graphNodes.find((node) => node.id === handler.model.nodeId);
    if (model?.kind !== 'model' || !model.runtime) continue;
    existingRuntime = model.runtime;
    break;
  }
  if (!existingRuntime) {
    throw new Error(`Shared processor ${processor.name} has no resolvable model runtime.`);
  }
  const connection = (candidate: ApplicationRuntimeModelContract) => ({
    provider: candidate.provider,
    connectionKind: candidate.connectionKind ?? 'kubernetes-secret',
    providerNodeId: candidate.providerNodeId,
    database: candidate.database,
    clusterName: candidate.clusterName,
    secretName: candidate.secretName,
    secretKey: candidate.secretKey,
    secretNamespace: candidate.secretNamespace ?? '',
  });
  if (JSON.stringify(connection(existingRuntime)) !== JSON.stringify(connection(runtime))) {
    throw new Error(`Shared processor ${processor.name} cannot combine models from different PostgreSQL connection domains.`);
  }
}

function applicationCommandPublicName(explicit: string | undefined, commandName: string): string {
  const name = explicit ?? commandName.split('.').at(-1) ?? commandName;
  if (!/^[$A-Z_a-z][$\w]*$/.test(name)) {
    throw new Error(`Application command ${commandName} public operation name ${JSON.stringify(name)} must be a JavaScript identifier so it can be called directly on the generated model.`);
  }
  return name;
}

function applicationCommandRetention(input: Partial<ApplicationCommandRetentionContract> | undefined, model: string, command: string): ApplicationCommandRetentionContract {
  const retention = { ...defaultApplicationCommandRetention, ...input };
  if (!Number.isInteger(retention.replayWindowSeconds) || retention.replayWindowSeconds < 60) throw new Error(`Model ${model} command ${command} retention.replayWindowSeconds must be an integer >= 60.`);
  if (!Number.isInteger(retention.auditWindowSeconds) || retention.auditWindowSeconds < retention.replayWindowSeconds) throw new Error(`Model ${model} command ${command} retention.auditWindowSeconds must be an integer >= replayWindowSeconds.`);
  if (!Number.isInteger(retention.publishedOutboxWindowSeconds) || retention.publishedOutboxWindowSeconds < 60) throw new Error(`Model ${model} command ${command} retention.publishedOutboxWindowSeconds must be an integer >= 60.`);
  if (!Number.isInteger(retention.cleanupIntervalSeconds) || retention.cleanupIntervalSeconds < 10) throw new Error(`Model ${model} command ${command} retention.cleanupIntervalSeconds must be an integer >= 10.`);
  if (!Number.isInteger(retention.cleanupBatchSize) || retention.cleanupBatchSize < 1 || retention.cleanupBatchSize > 10_000) throw new Error(`Model ${model} command ${command} retention.cleanupBatchSize must be an integer between 1 and 10000.`);
  return retention;
}

function applicationEventLogRuntime(provider: ApplicationEventLogProvider): ApplicationProviderRuntimeContract {
  if (provider.kind === 'rivet-event-log') {
    // The engine connection itself comes from the selected ActorRuntime.rivet.
    return {
      env: {
        ARCHIMANCY_EVENT_TRANSPORT: 'rivet',
        ARCHIMANCY_RIVET_STREAM: provider.stream,
        ARCHIMANCY_RIVET_EVENT_POOL: provider.pool,
      },
      readiness: {
        dependencies: [],
        condition: 'The Rivet engine of the selected ActorRuntime.rivet answers and hosts the stream pool',
        timeoutSeconds: 120,
      },
    };
  }
  if (provider.kind === 'kinesis') {
    return {
      env: {
        ARCHIMANCY_EVENT_LOG_PROVIDER: 'kinesis',
        ARCHIMANCY_KINESIS_STREAM: provider.streamName ?? 'archimancy-events',
      },
      readiness: {
        dependencies: [],
        condition: 'Kinesis stream is ACTIVE and reachable through the selected AWS runtime authority',
        timeoutSeconds: 120,
      },
    };
  }
  const serviceName = provider.name ?? 'archimancy-events';
  const servers = provider.servers ?? [applicationTypeKroString('nats://', serviceName, provider.namespace ? '.' : '', provider.namespace, '.svc:4222')];
  return {
    env: {
      ARCHIMANCY_EVENT_LOG_PROVIDER: provider.kind,
      ARCHIMANCY_NATS_SERVERS: applicationTypeKroJsonStringArray(servers),
      ARCHIMANCY_NATS_STREAM: provider.stream ?? 'ARCHIMANCY_EVENTS',
      ARCHIMANCY_NATS_SUBJECT_PREFIX: provider.subjectPrefix ?? 'archimancy',
    },
    ...(provider.connectionSecret ? { secretRefs: [provider.connectionSecret] } : {}),
    readiness: {
      dependencies: provider.provision === false ? [] : [{ apiVersion: 'v1', kind: 'Service', name: serviceName, ...(provider.namespace ? { namespace: provider.namespace } : {}) }],
      condition: 'JetStream stream exists with the declared subject prefix',
      timeoutSeconds: 120,
    },
  };
}

function applicationCommandEventBindings(
  handlerSource: string,
  events: readonly EventDefinition<object>[],
  modelName: string,
  commandId: string,
  generatedIdentifiers: ReadonlySet<string> = new Set(),
): readonly { readonly identifier: string; readonly event: { readonly nodeId: string } }[] {
  // Both APIs consume a declared typed event. Recovery changes occurrence
  // authority in the owning kernel, not the event's captured definition.
  const identifiers = [...handlerSource.matchAll(/\.\s*(?:emit|recoverFact)\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g)]
    .map((match) => match[1])
    .filter(
      (identifier): identifier is string =>
        typeof identifier === 'string'
        && !generatedIdentifiers.has(identifier),
    );
  const unique = [...new Set(identifiers)];
  if (unique.length !== events.length) {
    throw new Error(`Model ${modelName} command ${commandId} must emit each declared outbox event through a stable identifier so the generated processor can serialize its closure. Found ${unique.length} event identifiers (${unique.join(', ') || 'none'}) for ${events.length} declared events (${events.map((event) => event.id).join(', ')}).`);
  }
  return unique.map((identifier, index) => ({
    identifier,
    event: { nodeId: applicationGraphNodeId('event', events[index]?.id ?? '') },
  }));
}

function applicationOutboxCommandDefinition(
  state: ApplicationModelGraphState,
  modelName: string,
  ownerCommandId: string,
  commandOrOperation: CommandDefinition<object, object, Readonly<Record<string, object>>> | ApplicationOperationLike,
): CommandDefinition<object, object, Readonly<Record<string, object>>> {
  if (Reflect.get(commandOrOperation, 'kind') === 'archimancyCommand') {
    return commandOrOperation as CommandDefinition<object, object, Readonly<Record<string, object>>>;
  }
  const binding = applicationModelCommandBindingForOperation(commandOrOperation);
  if (!binding) {
    throw new Error(`Model ${modelName} command ${ownerCommandId} declares an outbox operation that is not registered in this application graph.`);
  }
  const node = state.graphNodes.find((candidate) => candidate.id === applicationGraphNodeId('command', binding.command));
  if (node?.kind !== 'command') {
    throw new Error(`Model ${modelName} command ${ownerCommandId} cannot resolve outbox operation ${binding.command} to its generated command contract.`);
  }
  const schema = (exportName: string, jsonSchema: JsonValue): SchemaInput<object> => ({
    kind: 'jsonSchema',
    ref: { kind: 'jsonSchema', exportName },
    schema: jsonSchema as import('@archimancy/core').JsonObject,
  });
  return {
    kind: 'archimancyCommand',
    id: binding.command,
    name: node.contract.name,
    version: node.contract.version,
    input: schema(`${binding.command}.input`, node.contract.input.jsonSchema),
    output: schema(`${binding.command}.output`, node.contract.output.jsonSchema),
    errors: Object.fromEntries(node.contract.errors.map((error) => [error.name, schema(`${binding.command}.errors.${error.name}`, error.schema.jsonSchema)])),
  };
}

function applicationCommandOutboxBindings(
  handlerSource: string,
  commands: readonly CommandDefinition<object, object, Readonly<Record<string, object>>>[],
  modelName: string,
  commandId: string,
): readonly { readonly identifier: string; readonly command: { readonly nodeId: string } }[] {
  const identifiers = [...handlerSource.matchAll(/\.\s*send\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g)]
    .map((match) => match[1])
    .filter((identifier): identifier is string => Boolean(identifier));
  const unique = [...new Set(identifiers)];
  if (unique.length !== commands.length) {
    throw new Error(`Model ${modelName} command ${commandId} must send each declared outbox command through a stable identifier so the generated processor can serialize its closure. Found ${unique.length} command identifiers for ${commands.length} declared commands.`);
  }
  return unique.map((identifier, index) => ({
    identifier,
    command: { nodeId: applicationGraphNodeId('command', commands[index]?.id ?? '') },
  }));
}

function validateApplicationCommandHandlerClosure(
  handlerSource: string,
  eventBindings: readonly { readonly identifier: string }[],
  modelBindings: readonly string[],
  modelName: string,
  commandId: string,
): void {
  const analysis = analyzeApplicationServerRouteSource(handlerSource);
  const unsupported = unsupportedRouteFreeIdentifiers(
    analysis,
    new Set([
      ...APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS,
      ...eventBindings.map((binding) => binding.identifier),
      ...modelBindings,
    ]),
  );
  if (unsupported.length > 0) {
    throw new Error(serializedCallbackClosureMessage({
      label: `Model ${modelName} command ${commandId} handler`,
      identifiers: unsupported,
      guidance: 'Keep deterministic helpers inside the handler, emit only declared event identifiers, or wait for explicit command-handler capture support.',
    }));
  }
}

function applicationCommandProcessorGeneratedResources(
  processorName: string,
  model: ApplicationRuntimeModelContract,
  eventLog: ApplicationEventLogProvider,
  deployment: ApplicationProcessorNode['deployment'],
): readonly ApplicationGeneratedResourceContract[] {
  if (eventLog.kind === 'kinesis' || eventLog.kind === 'rivet-event-log') return [];
  const name = kubernetesNameSegment(processorName);
  const namespace = model.secretNamespace ?? eventLog.namespace;
  const nodeId = applicationGraphNodeId('processor', processorName);
  const configuredStreamName = applicationTypeKroSerializedValue(
    eventLog.name ?? eventLog.stream ?? 'archimancy-events',
  );
  const streamName = configuredStreamName.startsWith('${')
    ? configuredStreamName
    : kubernetesNameSegment(configuredStreamName);
  const resource = (apiVersion: string, kind: string, resourceName: string): ApplicationResourceRef => ({
    apiVersion,
    kind,
    name: resourceName,
    ...(namespace ? { namespace } : {}),
  });
  return [
    { role: 'workload', graphNode: { nodeId }, resource: resource('apps/v1', 'Deployment', name), artifact: { kind: 'kubernetesManifest', name: `${name}.yaml` } },
    { role: 'policy', graphNode: { nodeId }, resource: resource('networking.k8s.io/v1', 'NetworkPolicy', name), artifact: { kind: 'kubernetesManifest', name: `${name}-network-policy.yaml` } },
    // typecast: preserve generated-resource discriminants through the conditional PDB collection.
    ...('disabled' in deployment.disruption ? [] : [{ role: 'policy' as const, graphNode: { nodeId }, resource: resource('policy/v1', 'PodDisruptionBudget', name), artifact: { kind: 'kubernetesManifest' as const, name: `${name}-pod-disruption-budget.yaml` } }]),
    { role: 'runtimeBundle', graphNode: { nodeId }, resource: resource('v1', 'ConfigMap', `${name}-source`), artifact: { kind: 'runtimeBundle', name: `${name}-source` } },
    // typecast: preserve discriminants while conditionally adding the TypeKro-owned Stream.
    ...((eventLog.streamOwnership ?? (eventLog.provision === false ? 'external' : 'application')) === 'external'
      || (eventLog.provision === false && eventLog.streamOwnership === 'application')
      ? []
      : [{ role: 'providerDependency' as const, graphNode: { nodeId }, resource: resource('jetstream.nats.io/v1beta2', 'Stream', streamName), artifact: { kind: 'typeKroResource' as const, name: streamName } }]),
    { role: 'providerDependency', graphNode: { nodeId }, resource: resource('jetstream.nats.io/v1beta2', 'Consumer', name), artifact: { kind: 'typeKroResource', name } },
  ];
}

function declaredMessageSchema<T extends object>(input: () => SchemaInput<T>, name: string): ApplicationMessageContractSchema {
  return deferredDeclaredSchema(() => {
    const emitted = normalizeSchema(input(), name).emitJsonSchema();
    if (!emitted.ok) {
      throw new Error(`archimancy-message-schema-unsupported: ${name}: ${emitted.error.message}`);
    }
    return emitted.value.schema;
  });
}

function validateApplicationMessage<T extends object>(schema: SchemaInput<T>, value: unknown, name: string): T {
  // typecast: command inputs cross a JSON envelope boundary and the runtime schema validates their concrete JSON shape next.
  const result = normalizeSchema(schema, name).validate(value as JsonValue);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(`archimancy-message-schema-invalid: ${name}: ${result.error.message}`, result.error);
  }
  return result.value;
}

function applicationCommandMissingPolicy<TInput extends object, TSpec extends object>(missing: ApplicationModelCommandOptions<TInput, TSpec>['missing']): 'reject' | 'initialize' | 'route' | 'allow' {
  if (!missing || missing === 'reject') {
    return 'reject';
  }
  if (missing === 'allow') {
    return 'allow';
  }
  return 'initialize' in missing ? 'initialize' : 'route';
}

function assertApplicationCommandSourceAllowed(kind: string, modelName: string, commandId: string, source: string): void {
  const sourceKind = kind === 'key' || kind === 'idempotencyKey' || kind === 'initialize' ? kind : 'handler';
  const violations = applicationCommandSourceViolations(source, sourceKind);
  if (violations.length > 0) {
    const names = violations.map((violation) => violation.name).join(', ');
    if (sourceKind === 'key' || sourceKind === 'idempotencyKey') {
      throw new Error(`Model ${modelName} command ${commandId} ${kind} must be deterministic; ${names} is not allowed.`);
    }
    throw new Error(`Model ${modelName} command ${commandId} ${kind} uses ${names}, which is forbidden while model locks are held. Transaction handlers are closed structural closures: use context.now/context.id and move external effects to a declared outbox or durable task.`);
  }
}

function applicationCommandFunctionExpression(kind: string, modelName: string, commandId: string, fn: (...args: never[]) => unknown): ApplicationExpressionContract {
  return { kind: 'function', source: applicationCommandFunctionSource(kind, modelName, commandId, fn) };
}

function applicationGeneratedCommandFunctionExpression(kind: string, modelName: string, commandId: string, source: string): ApplicationExpressionContract {
  return { kind: 'function', source: applicationGeneratedCommandFunctionSource(kind, modelName, commandId, source) };
}

function applicationGeneratedCommandFunctionSource(kind: string, modelName: string, commandId: string, source: string): string {
  const trimmed = source.trim();
  if (!trimmed || trimmed.includes('[native code]')) throw new Error(`Generated model ${modelName} command ${commandId} ${kind} must provide serializable JavaScript source.`);
  const sourceKind = kind === 'key' || kind === 'idempotencyKey' || kind === 'initialize' ? kind : 'handler';
  const violations = applicationCommandSourceViolations(trimmed, sourceKind);
  if (violations.length > 0) {
    throw new Error(`Generated model ${modelName} command ${commandId} ${kind} violates the closed command runtime: ${violations.map((violation) => violation.name).join(', ')}.`);
  }
  return trimmed;
}

function applicationCommandFunctionSource(kind: string, modelName: string, commandId: string, fn: (...args: never[]) => unknown): string {
  const source = Function.prototype.toString.call(fn).trim();
  if (!source || source.includes('[native code]')) {
    throw new Error(`Model ${modelName} command ${commandId} ${kind} must be a serializable JavaScript function.`);
  }
  const sourceKind = kind === 'key' || kind === 'idempotencyKey' || kind === 'initialize' ? kind : 'handler';
  const violations = applicationCommandSourceViolations(source, sourceKind);
  if (violations.length > 0) {
    const names = violations.map((violation) => violation.name).join(', ');
    if (sourceKind === 'key' || sourceKind === 'idempotencyKey') {
      throw new Error(`Model ${modelName} command ${commandId} ${kind} must be deterministic; ${names} is not allowed.`);
    }
    throw new Error(`Model ${modelName} command ${commandId} ${kind} uses ${names}, which is forbidden while model locks are held. Transaction handlers are closed structural closures: use context.now/context.id and move external effects to a declared outbox or durable task.`);
  }
  return source;
}

function uniqueApplicationModelBindings(bindings: readonly ApplicationModelTransactionParticipant[]): readonly ApplicationModelBinding<object, object>[] {
  const byName = new Map<string, ApplicationModelBinding<object, object>>();
  for (const participant of bindings) {
    const binding = participant && typeof participant === 'object' && Reflect.get(participant, 'kind') === 'applicationModel'
      ? participant as ApplicationModelBinding<object, object>
      : nativeApplicationModelBindingFor(participant);
    if (!binding) {
      const name = participant && typeof participant === 'object'
        ? getApplicationModelFacet<object, unknown, object, object>(participant)?.name
        : undefined;
      throw new Error(`Application transaction participant ${typeof name === 'string' ? name : '<unknown>'} must be a named model or a Drizzle model registered through app.model(...).`);
    }
    byName.set(binding.name, binding);
  }
  return [...byName.values()];
}

function validateApplicationCommandTransactionDomain(state: ApplicationModelGraphState, modelName: string, commandId: string, models: readonly ApplicationModelBinding<object, object>[]): void {
  const database = (nodeId: string | undefined) => nodeId && (applicationTransactionalDatabaseNodeId(state.graphNodes, nodeId) ?? nodeId);
  const domains = new Set(models.map((model) => JSON.stringify([model.runtime.provider, model.runtime.connectionKind === 'provider' ? database(model.runtime.providerNodeId) : model.runtime.clusterName, model.runtime.database])));
  if (domains.size > 1) {
    throw new Error(`Model ${modelName} command ${commandId} spans multiple physical transaction domains (${[...domains].join(', ')}). Cross-provider or cross-database atomic transactions fail closed.`);
  }
  for (const model of models) {
    if (model.backend.transactions === 'unsupported') {
      throw new Error(`Model ${modelName} command ${commandId} includes ${model.name}, which declares transactions as unsupported.`);
    }
  }
}

function applicationTransactionalDatabaseGuarantees<TSpec extends object, TStatus extends object>(schema: ApplicationModelSchemaOptions<TSpec, TStatus> | undefined, migration: ApplicationMigrationContract): ApplicationTransactionalDatabaseGuaranteesContract {
  return {
    identity: 'stableId',
    uniqueness: 'databaseConstraint',
    indexes: 'declaredSecondaryIndexes',
    transactions: schema?.transactions ?? 'supported',
    retention: schema?.retention?.mode === 'ttl' ? 'ttl' : schema?.retention?.mode === 'deleteWithOwner' ? 'deleteWithApplication' : 'retain',
    migrationOwnership: migration.strategy === 'generatedJob' ? 'generatedJob' : migration.strategy === 'external' ? 'external' : 'none',
    semantics: applicationTransactionalDatabaseSemantics(schema),
  };
}

function applicationTransactionalDatabaseSemantics<TSpec extends object, TStatus extends object>(schema: ApplicationModelSchemaOptions<TSpec, TStatus> | undefined): ApplicationTransactionalDatabaseSemanticsContract {
  const retentionMode = schema?.retention?.mode === 'ttl' ? 'ttl' : schema?.retention?.mode === 'deleteWithOwner' ? 'deleteWithApplication' : 'retain';
  return {
    generatedRuntimeParity: 'required',
    scriptRuntimeParity: 'required',
    query: { defaultLimit: 50, maxLimit: 500, cursor: 'offset', unsupportedFilters: 'failClosed' },
    indexes: { partitionRequired: true, uniqueEnforcedBy: 'databaseConstraint', orderBy: 'declaredIndexFieldsOnly', unsupportedOrderBy: 'failClosed' },
    constraints: { duplicateKeyDiagnostic: 'archimancy-model-duplicate-key', enforcement: 'databaseConstraint' },
    migrationHistory: { tableName: 'archimancy_model_migrations', revisionColumn: 'revision', appliedAtColumn: 'applied_at' },
    transactions: { declaration: schema?.transactions ?? 'supported', singleOperationAtomicity: 'databaseStatement', multiOperationApi: 'implemented', multiOperationBehavior: schema?.transactions === 'unsupported' ? 'failClosed' : 'runtimeTransaction' },
    retention: {
      mode: retentionMode,
      ...(schema?.retention?.mode === 'ttl' ? { ttlSeconds: schema.retention.ttlSeconds } : {}),
      deletionPolicy: schema?.retention?.mode === 'deleteWithOwner' ? 'ownerDeletion' : 'explicitOnly',
      enforcement: 'runtimeEnforced',
    },
  };
}

export interface ApplicationModelRuntimeBinding {
  readonly kind: 'applicationModel';
  readonly name: string;
  readonly runtime: ApplicationRuntimeModelContract;
}

export type ApplicationModelCommandRegistrar<TSpec extends object, TStatus extends object> = <TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>>>(
  command: CommandDefinition<TInput, TOutput, TErrors>,
  options: ApplicationModelCommandOptions<TInput, TSpec>,
  handler: ApplicationModelCommandHandler<TSpec, TStatus, TInput, TOutput, TErrors>,
) => ApplicationModelCommandBinding<TInput, TOutput, TSpec, TStatus>;

const applicationModelCommandRegistrars =
  new WeakMap<object, ApplicationModelCommandRegistrar<object, object>>();

export function bindApplicationModelCommandRegistrar<
  TSpec extends object,
  TStatus extends object,
>(
  model: ApplicationModelBinding<TSpec, TStatus>,
  registrar: ApplicationModelCommandRegistrar<TSpec, TStatus>,
): void {
  // typecast: the model object is the identity boundary that restores the
  // declaration-time generics when the compiler-owned registrar is retrieved.
  applicationModelCommandRegistrars.set(
    model,
    registrar as unknown as ApplicationModelCommandRegistrar<object, object>,
  );
}

export function applicationModelCommandRegistrar<
  TSpec extends object,
  TStatus extends object,
>(
  model: ApplicationModelBinding<TSpec, TStatus>,
): ApplicationModelCommandRegistrar<TSpec, TStatus> | undefined {
  // typecast: the registrar was stored under this exact model identity.
  return applicationModelCommandRegistrars.get(model) as
    | ApplicationModelCommandRegistrar<TSpec, TStatus>
    | undefined;
}

export function applicationModelBinding<TSpec extends object, TStatus extends object>(entity: EntityDefinition<TSpec, TStatus>, _provider: ApplicationTransactionalDatabaseProvider, options: ApplicationModelOptions<TSpec, TStatus> | undefined, runtime: ApplicationRuntimeModelContract, commandRegistrar?: ApplicationModelCommandRegistrar<TSpec, TStatus>): ApplicationModelBinding<TSpec, TStatus> {
  const name = options?.name ?? entity.name;
  const transactionSemantics = options?.schema?.transactions ?? 'supported';
  const scriptClient = () => createPostgresModelClient<TSpec, TStatus>(runtime);
  const binding: ApplicationModelBinding<TSpec, TStatus> = {
    kind: 'applicationModel',
    name,
    entity,
    runtime,
    backend: {
      interface: 'TransactionalDatabase',
      runtimeBoundary: applicationModelRuntimeBoundary(),
      transactions: transactionSemantics,
      queryConsistency: 'providerDefined',
      eventSemantics: 'unsupported',
      limitations: ['model CRUD/query calls inside serialized generated callbacks lower to generated runtime clients; ordinary script execution uses the same Postgres TransactionalDatabase runtime and requires database credentials plus generated migrations'],
    },
    async create(input) {
      return scriptClient().create(input);
    },
    async get(ref) {
      return scriptClient().get(ref);
    },
    async query(query) {
      return scriptClient().query(query);
    },
    async patch(ref, patch) {
      return scriptClient().patch(ref, patch);
    },
    async delete(ref) {
      return scriptClient().delete(ref);
    },
    index(indexName, indexOptions) {
      return scriptClient().index(indexName, indexOptions) satisfies ApplicationModelIndexBinding<TSpec, TStatus>;
    },
    async transaction(handler) {
      if (transactionSemantics === 'unsupported') {
        throw new Error(`Model ${name}.transaction(...) is unsupported by this model schema and fails closed. Declare transactions as "supported" or "required" before relying on multi-operation atomicity.`);
      }
      return scriptClient().transaction(handler);
    },
    on: {
      created: () => applicationModelUnsupportedEvent(name, 'created'),
      updated: () => applicationModelUnsupportedEvent(name, 'updated'),
      deleted: () => applicationModelUnsupportedEvent(name, 'deleted'),
    },
  };
  if (commandRegistrar) bindApplicationModelCommandRegistrar(binding, commandRegistrar);
  return binding;
}

function applicationModelUnsupportedEvent(modelName: string, event: 'created' | 'updated' | 'deleted'): ApplicationModelEventBinding {
  throw new Error(`Model ${modelName}.on.${event}(...) requires transactional model event delivery, which is not implemented for the Postgres TransactionalDatabase slice yet. Model event semantics fail closed until outbox/watch behavior is implemented.`);
}

export function applicationRuntimeModelContract<TSpec extends object, TStatus extends object>(entity: EntityDefinition<TSpec, TStatus>, provider: ApplicationTransactionalDatabaseProvider, options: ApplicationModelOptions<TSpec, TStatus> | undefined): ApplicationRuntimeModelContract {
  const name = options?.name ?? entity.name;
  const runtimeProvider = applicationTransactionalDatabaseRuntimeProvider(
    provider,
    name,
  );
  const modelSegment = kubernetesNameSegment(name);
  if (isProviderOwnedPostgresProvider(runtimeProvider)) {
    return {
      name, tableName: `archimancy_${modelSegment.replace(/[^a-z0-9]+/g, '_')}`,
      provider: 'postgres', authorityName: modelSegment, database: 'archimancy',
      connectionKind: 'provider',
      providerNodeId: applicationProviderNodeId('TransactionalDatabase', applicationProviderQualificationFor(options?.database)),
      connectionEnvName: `ARCHIMANCY_TRANSACTIONAL_DATABASE_${modelSegment.replace(/[^A-Z0-9_a-z]+/g, '_').toUpperCase()}_DATABASE_URL`,
      constraints: applicationTransactionalDatabaseConstraints(options?.schema),
      indexes: applicationTransactionalDatabaseIndexes(options?.schema),
      retention: options?.schema?.retention ?? { mode: 'retain' },
    };
  }
  const resources = applicationTransactionalDatabaseProviderResources(runtimeProvider, name);
  const cluster = resources[0];
  const clusterName = applicationTypeKroSerializedValue(runtimeProvider.clusterName ?? runtimeProvider.name ?? cluster?.name ?? `${modelSegment}-db`);
  const secret = runtimeProvider.connectionSecret ?? { apiVersion: 'v1', kind: 'Secret', name: `${clusterName}-app`, ...(runtimeProvider.namespace ? { namespace: runtimeProvider.namespace } : {}) };
  return {
    name,
    tableName: `archimancy_${modelSegment.replace(/[^a-z0-9]+/g, '_')}`,
    provider: 'postgres',
    authorityName: modelSegment,
    database: applicationTypeKroSerializedValue(runtimeProvider.database ?? modelSegment),
    clusterName,
    providerNodeId: applicationProviderNodeId('TransactionalDatabase', applicationProviderQualificationFor(options?.database)),
    secretName: applicationTypeKroSerializedValue(secret.name ?? `${clusterName}-app`),
    secretKey: applicationTypeKroSerializedValue(runtimeProvider.connectionSecretKey ?? 'uri'),
    ...(secret.namespace ?? runtimeProvider.namespace ? { secretNamespace: applicationTypeKroSerializedValue(secret.namespace ?? runtimeProvider.namespace) } : {}),
    connectionEnvName: `ARCHIMANCY_TRANSACTIONAL_DATABASE_${modelSegment.replace(/[^A-Z0-9_a-z]+/g, '_').toUpperCase()}_DATABASE_URL`,
    constraints: applicationTransactionalDatabaseConstraints(options?.schema),
    indexes: applicationTransactionalDatabaseIndexes(options?.schema),
    retention: options?.schema?.retention ?? { mode: 'retain' },
  };
}

function guardedModelMigrationRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_model_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = ${quoteSqlLiteral(relationName)}
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_model_ddl$;`;
}

export function applicationModelMigrationSql(model: ApplicationRuntimeModelContract): string {
  const migrationPlan = applicationModelMigrationPlan(model);
  const statements = [
    ...applicationAuthorityPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    ...applicationManagedModelPostgresMigrationSql().map((statement) => `${statement.trimEnd()};`),
    guardedModelMigrationRelationSql('archimancy_model_migrations', `CREATE TABLE IF NOT EXISTS ${quoteSqlIdentifier('archimancy_model_migrations')} (\n  id text PRIMARY KEY,\n  model text NOT NULL,\n  revision text NOT NULL,\n  plan jsonb NOT NULL,\n  applied_at timestamptz NOT NULL DEFAULT now()\n)`),
    ...applicationCommandBookkeepingPostgresSchemaStatements.map((statement) => `${statement.trimEnd()};`),
    `DO $archimancy_notify_fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema() AND p.proname = 'archimancy_notify_channel'
  ) THEN
    CREATE FUNCTION archimancy_notify_channel() RETURNS pg_catalog.trigger LANGUAGE plpgsql SECURITY INVOKER AS 'BEGIN PERFORM pg_catalog.pg_notify(TG_ARGV[0], COALESCE(TG_ARGV[1], '''')); RETURN NULL; END;';
  END IF;
END
$archimancy_notify_fn$;`,
    "DO $archimancy_notify_trg$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_event_outbox'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'archimancy_event_outbox_notify' AND tgrelid = rel AND NOT tgisinternal) THEN CREATE TRIGGER archimancy_event_outbox_notify AFTER INSERT ON archimancy_event_outbox FOR EACH STATEMENT EXECUTE FUNCTION archimancy_notify_channel('archimancy_outbox_ready', 'events'); END IF; END $archimancy_notify_trg$;",
    "DO $archimancy_notify_trg$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_command_outbox'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'archimancy_command_outbox_notify' AND tgrelid = rel AND NOT tgisinternal) THEN CREATE TRIGGER archimancy_command_outbox_notify AFTER INSERT ON archimancy_command_outbox FOR EACH STATEMENT EXECUTE FUNCTION archimancy_notify_channel('archimancy_outbox_ready', 'commands'); END IF; END $archimancy_notify_trg$;",
    "DO $archimancy_notify_trg$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_public_stream_events'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'archimancy_public_stream_events_notify' AND tgrelid = rel AND NOT tgisinternal) THEN CREATE TRIGGER archimancy_public_stream_events_notify AFTER INSERT ON archimancy_public_stream_events FOR EACH STATEMENT EXECUTE FUNCTION archimancy_notify_channel('archimancy_public_stream_ready', ''); END IF; END $archimancy_notify_trg$;",
    guardedModelMigrationRelationSql(model.tableName, `CREATE TABLE IF NOT EXISTS ${quoteSqlIdentifier(model.tableName)} (\n  id text PRIMARY KEY,\n  spec jsonb NOT NULL,\n  status jsonb,\n  revision text NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now(),\n  updated_at timestamptz NOT NULL DEFAULT now()\n)`),
    ...model.constraints.filter((constraint) => constraint.kind === 'unique').map((constraint) => guardedModelMigrationRelationSql(constraint.name, `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteSqlIdentifier(constraint.name)} ON ${quoteSqlIdentifier(model.tableName)} (${constraint.fields.map(modelSqlIndexExpression).join(', ')})`)),
    ...model.indexes.map((index) => guardedModelMigrationRelationSql(index.name, `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${quoteSqlIdentifier(index.name)} ON ${quoteSqlIdentifier(model.tableName)} (${index.fields.map(modelSqlIndexExpression).join(', ')})`)),
    `INSERT INTO ${quoteSqlIdentifier('archimancy_model_migrations')} (id, model, revision, plan) VALUES (${quoteSqlLiteral(migrationPlan.id)}, ${quoteSqlLiteral(model.name)}, ${quoteSqlLiteral(migrationPlan.toRevision)}, ${quoteSqlLiteral(JSON.stringify(migrationPlan))}::jsonb) ON CONFLICT (id) DO UPDATE SET revision = EXCLUDED.revision, plan = EXCLUDED.plan, applied_at = now();`,
  ];
  return `${statements.join('\n\n')}\n`;
}

export function applicationModelMigrationPreflightSql(model: ApplicationRuntimeModelContract): string {
  const migrationPlan = applicationModelMigrationPlan(model);
  const expectedColumns = [
    { name: 'id', type: 'text' },
    { name: 'spec', type: 'jsonb' },
    { name: 'status', type: 'jsonb' },
    { name: 'revision', type: 'text' },
    { name: 'created_at', type: 'timestamp with time zone' },
    { name: 'updated_at', type: 'timestamp with time zone' },
  ];
  const expectedHistoryColumns = [
    { name: 'id', type: 'text' },
    { name: 'model', type: 'text' },
    { name: 'revision', type: 'text' },
    { name: 'plan', type: 'jsonb' },
    { name: 'applied_at', type: 'timestamp with time zone' },
  ];
  const indexChecks = [...model.constraints.filter((constraint) => constraint.kind === 'unique').map((constraint) => ({ name: constraint.name, fields: constraint.fields, unique: true })), ...model.indexes].map((index) => `
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${quoteSqlLiteral(index.name)} AND tablename <> ${quoteSqlLiteral(model.tableName)}) THEN
    RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleIndex index % exists on a different table', ${quoteSqlLiteral(index.name)};
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${quoteSqlLiteral(index.name)} AND tablename = ${quoteSqlLiteral(model.tableName)}) THEN
    SELECT pg_get_indexdef(pg_index.indexrelid), pg_index.indisunique
    INTO actual_index_definition, actual_index_unique
    FROM pg_index
    JOIN pg_class index_class ON index_class.oid = pg_index.indexrelid
    JOIN pg_class table_class ON table_class.oid = pg_index.indrelid
    JOIN pg_namespace table_namespace ON table_namespace.oid = table_class.relnamespace
    WHERE table_namespace.nspname = 'public'
      AND table_class.relname = ${quoteSqlLiteral(model.tableName)}
      AND index_class.relname = ${quoteSqlLiteral(index.name)}
    LIMIT 1;
    normalized_index_definition := replace(replace(regexp_replace(lower(coalesce(actual_index_definition, '')), '\\s+', '', 'g'), '"', ''), '::text', '');
    IF actual_index_unique IS DISTINCT FROM ${index.unique ? 'true' : 'false'} THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleIndex index % has incompatible uniqueness', ${quoteSqlLiteral(index.name)};
    END IF;
${index.fields.map((field) => `    IF position(${quoteSqlLiteral(normalizedSqlIndexExpression(field))} in normalized_index_definition) = 0 THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleIndex index % does not match generated model schema', ${quoteSqlLiteral(index.name)};
    END IF;`).join('\n')}
  END IF;`).join('\n');

  return `-- archimancy-model-migration-preflight
-- providerReadiness: fail closed before schema effects when Postgres is unavailable.
SELECT 1 AS provider_readiness;

BEGIN;
SELECT pg_advisory_xact_lock(hashtext(${quoteSqlLiteral(`archimancy:model-migration:${model.tableName}`)}));

DO $archimancy_migration_preflight$
DECLARE
  model_table_exists boolean;
  history_table_exists boolean;
  latest_revision text;
  missing_column text;
  incompatible_column text;
  missing_history_column text;
  incompatible_history_column text;
  unknown_column text;
  actual_index_definition text;
  actual_index_unique boolean;
  normalized_index_definition text;
BEGIN
  SELECT to_regclass(${quoteSqlLiteral(`public.${model.tableName}`)}) IS NOT NULL INTO model_table_exists;
  SELECT to_regclass(${quoteSqlLiteral('public.archimancy_model_migrations')}) IS NOT NULL INTO history_table_exists;

  IF model_table_exists AND NOT history_table_exists THEN
    RAISE EXCEPTION 'archimancy-model-migration-drift-detected: missingHistoryTable existing model table % has no archimancy_model_migrations history table', ${quoteSqlLiteral(model.tableName)};
  END IF;

  IF history_table_exists THEN
    SELECT expected.column_name INTO missing_history_column
    FROM (VALUES ${expectedHistoryColumns.map((column) => `(${quoteSqlLiteral(column.name)}, ${quoteSqlLiteral(column.type)})`).join(', ')}) AS expected(column_name, data_type)
    LEFT JOIN information_schema.columns actual_history
      ON actual_history.table_schema = 'public'
      AND actual_history.table_name = 'archimancy_model_migrations'
      AND actual_history.column_name = expected.column_name
    WHERE actual_history.column_name IS NULL
    LIMIT 1;
    IF missing_history_column IS NOT NULL THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: missingHistoryColumn migration history table is missing required column %', missing_history_column;
    END IF;

    SELECT expected.column_name INTO incompatible_history_column
    FROM (VALUES ${expectedHistoryColumns.map((column) => `(${quoteSqlLiteral(column.name)}, ${quoteSqlLiteral(column.type)})`).join(', ')}) AS expected(column_name, data_type)
    JOIN information_schema.columns actual_history
      ON actual_history.table_schema = 'public'
      AND actual_history.table_name = 'archimancy_model_migrations'
      AND actual_history.column_name = expected.column_name
    WHERE actual_history.data_type <> expected.data_type
    LIMIT 1;
    IF incompatible_history_column IS NOT NULL THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleHistoryColumn migration history table has incompatible column %', incompatible_history_column;
    END IF;

    SELECT revision INTO latest_revision
    FROM archimancy_model_migrations
    WHERE model = ${quoteSqlLiteral(model.name)}
    ORDER BY applied_at DESC
    LIMIT 1;
    IF latest_revision IS NOT NULL AND latest_revision <> ${quoteSqlLiteral(migrationPlan.toRevision)} THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: destructiveChange model % has recorded revision % but generated revision is %; provide an explicit migration plan', ${quoteSqlLiteral(model.name)}, latest_revision, ${quoteSqlLiteral(migrationPlan.toRevision)};
    END IF;
  END IF;

  IF model_table_exists THEN
    SELECT expected.column_name INTO missing_column
    FROM (VALUES ${expectedColumns.map((column) => `(${quoteSqlLiteral(column.name)}, ${quoteSqlLiteral(column.type)})`).join(', ')}) AS expected(column_name, data_type)
    LEFT JOIN information_schema.columns actual
      ON actual.table_schema = 'public'
      AND actual.table_name = ${quoteSqlLiteral(model.tableName)}
      AND actual.column_name = expected.column_name
    WHERE actual.column_name IS NULL
    LIMIT 1;
    IF missing_column IS NOT NULL THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleColumn model table % is missing required column %', ${quoteSqlLiteral(model.tableName)}, missing_column;
    END IF;

    SELECT expected.column_name INTO incompatible_column
    FROM (VALUES ${expectedColumns.map((column) => `(${quoteSqlLiteral(column.name)}, ${quoteSqlLiteral(column.type)})`).join(', ')}) AS expected(column_name, data_type)
    JOIN information_schema.columns actual
      ON actual.table_schema = 'public'
      AND actual.table_name = ${quoteSqlLiteral(model.tableName)}
      AND actual.column_name = expected.column_name
    WHERE actual.data_type <> expected.data_type
    LIMIT 1;
    IF incompatible_column IS NOT NULL THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: incompatibleColumn model table % has an incompatible column %', ${quoteSqlLiteral(model.tableName)}, incompatible_column;
    END IF;

    SELECT actual.column_name INTO unknown_column
    FROM information_schema.columns actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = ${quoteSqlLiteral(model.tableName)}
      AND actual.column_name NOT IN (${expectedColumns.map((column) => quoteSqlLiteral(column.name)).join(', ')})
    LIMIT 1;
    IF unknown_column IS NOT NULL THEN
      RAISE EXCEPTION 'archimancy-model-migration-drift-detected: unknownExistingObject model table % has unmanaged column %', ${quoteSqlLiteral(model.tableName)}, unknown_column;
    END IF;
${indexChecks}
  END IF;
END
$archimancy_migration_preflight$;

COMMIT;
`;
}

export interface GeneratedApplicationModelMigrationPlan extends Readonly<Record<string, unknown>> {
  readonly id: string;
  readonly toRevision: string;
}

export function applicationModelMigrationPlan(model: ApplicationRuntimeModelContract): GeneratedApplicationModelMigrationPlan {
  const revisionInput = JSON.stringify({ tableName: model.tableName, constraints: model.constraints, indexes: model.indexes });
  const revision = `sha256:${createHash('sha256').update(revisionInput).digest('hex')}`;
  return {
    id: `${model.tableName}-${revision.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    model: model.name,
    tableName: model.tableName,
    toRevision: revision,
    compatibilityPolicy: { mode: 'explicitPlanRequired', destructiveChangePolicy: 'reject', driftPolicy: 'failClosed', dataBackfillPolicy: 'generatedJob' },
    checks: [
      { id: 'provider-readiness', kind: 'providerReadiness', failurePolicy: 'block', diagnostic: 'archimancy-model-migration-failed' },
      { id: 'schema-drift', kind: 'schemaDrift', failurePolicy: 'block', diagnostic: 'archimancy-model-migration-failed' },
      { id: 'destructive-change', kind: 'destructiveChange', failurePolicy: 'block', diagnostic: 'archimancy-model-migration-failed' },
    ],
    steps: [
      { id: 'create-history-table', kind: 'createTable', idempotent: true },
      { id: 'create-model-table', kind: 'createTable', idempotent: true, dependsOn: ['create-history-table'] },
      ...model.constraints.filter((constraint) => constraint.kind === 'unique').map((constraint) => ({ id: constraint.name, kind: 'addConstraint', idempotent: true, dependsOn: ['create-model-table'] })),
      ...model.indexes.map((index) => ({ id: index.name, kind: 'addIndex', idempotent: true, dependsOn: ['create-model-table'] })),
      { id: 'record-migration-history', kind: 'customSql', idempotent: true, dependsOn: ['create-model-table'] },
    ],
  };
}

function modelJsonFieldExpression(field: string): string {
  const normalized = field.startsWith('spec.') || field.startsWith('status.') ? field : `spec.${field}`;
  const [root, ...path] = normalized.split('.');
  if (root !== 'spec' && root !== 'status') {
    return `${quoteSqlIdentifier('spec')}->>${quoteSqlLiteral(field)}`;
  }
  if (path.length === 0) {
    return quoteSqlIdentifier(root);
  }
  const last = path[path.length - 1] ?? '';
  if (path.length === 1) {
    return `${quoteSqlIdentifier(root)}->>${quoteSqlLiteral(last)}`;
  }
  const prefix = path.slice(0, -1).map(quoteSqlLiteral).join(',');
  return `(${quoteSqlIdentifier(root)}#>${`'{${prefix}}'`}) ->> ${quoteSqlLiteral(last)}`;
}

function modelSqlIndexExpression(field: string): string {
  return `(${modelJsonFieldExpression(field)})`;
}

function normalizedSqlIndexExpression(field: string): string {
  return modelJsonFieldExpression(field).replaceAll('"', '').replaceAll(' ', '').toLowerCase();
}

function quoteSqlIdentifier(value: string): string {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function quoteSqlLiteral(value: string): string {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function applicationTransactionalDatabaseRequirementId(modelName: string): string {
  return `requirement.${applicationGraphNodeId('model', modelName)}.database`;
}

function applicationTransactionalDatabaseReconciliation(provider: ApplicationTransactionalDatabaseProvider): {
  readonly ownership: 'application' | 'external';
  readonly deletionPolicy: 'retain' | 'deleteWithApplication';
} {
  const runtimeProvider = applicationTransactionalDatabaseRuntimeProvider(
    provider,
    'application',
  );
  if (isProviderOwnedPostgresProvider(runtimeProvider)) return { ownership: 'application', deletionPolicy: 'retain' };
  const ownership = runtimeProvider.provision === false || runtimeProvider.cluster || runtimeProvider.ownership === 'external'
    ? 'external'
    : 'application';
  const deletionPolicy = ownership === 'external'
    || (runtimeProvider.ownership === 'direct-provisioned' && runtimeProvider.lifecycle?.deletionPolicy === 'retain')
    ? 'retain'
    : 'deleteWithApplication';
  return { ownership, deletionPolicy };
}

function applicationTransactionalDatabaseProviderResources(provider: ApplicationTransactionalDatabaseProvider, modelName: string): readonly ApplicationResourceRef[] {
  const runtimeProvider = applicationTransactionalDatabaseRuntimeProvider(
    provider,
    modelName,
  );
  if (isProviderOwnedPostgresProvider(runtimeProvider)) return [];
  if (runtimeProvider.cluster) {
    return [runtimeProvider.cluster];
  }
  if (runtimeProvider.externalConnection) {
    return [];
  }
  const clusterName = runtimeProvider.clusterName ?? runtimeProvider.name ?? `${kubernetesNameSegment(modelName)}-db`;
  return [{ apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: clusterName, ...(runtimeProvider.namespace ? { namespace: runtimeProvider.namespace } : {}) }];
}

function applicationTransactionalDatabaseRuntime(provider: ApplicationTransactionalDatabaseProvider, modelName: string, resources: readonly ApplicationResourceRef[]): ApplicationProviderRuntimeContract {
  const runtimeProvider = applicationTransactionalDatabaseRuntimeProvider(
    provider,
    modelName,
  );
  if (isProviderOwnedPostgresProvider(runtimeProvider)) return {};
  const cluster = resources[0];
  const secret = runtimeProvider.connectionSecret ?? { apiVersion: 'v1', kind: 'Secret', name: `${cluster?.name ?? kubernetesNameSegment(modelName)}-app`, ...(runtimeProvider.namespace ? { namespace: runtimeProvider.namespace } : {}) };
  return {
    ...(runtimeProvider.runtime ?? {}),
    env: { DATABASE_URL_SECRET: secret.name ?? `${kubernetesNameSegment(modelName)}-db-app`, ...(runtimeProvider.runtime?.env ?? {}) },
    secretRefs: uniqueApplicationResourceRefs([secret, ...(runtimeProvider.runtime?.secretRefs ?? [])]),
    ...(runtimeProvider.runtime?.readiness
      ? { readiness: runtimeProvider.runtime.readiness }
      : resources.length > 0
        ? {
            readiness: {
              dependencies: resources,
              condition: runtimeProvider.readiness?.condition ?? 'Ready',
              timeoutSeconds: runtimeProvider.readiness?.timeoutSeconds ?? 300,
            },
          }
        : {}),
  };
}

/**
 * Profile-selected database fields are already lowered by
 * applicationTransactionalDatabaseImplementation() into schema-driven values.
 * Preserve those values in the generated workload rather than freezing the
 * first branch's connection identity: external profiles legitimately point at
 * a different cluster, database, and Secret.
 */
function applicationTransactionalDatabaseRuntimeProvider(
  provider: ApplicationTransactionalDatabaseProvider,
  _modelName: string,
): ApplicationTransactionalDatabaseProvider {
  return provider;
}

function applicationModelIdentity<TSpec extends object, TStatus extends object>(schema: ApplicationModelSchemaOptions<TSpec, TStatus> | undefined): readonly string[] {
  return schema?.identity?.map(String) ?? ['id'];
}

function applicationTransactionalDatabaseConstraints<TSpec extends object, TStatus extends object>(schema: ApplicationModelSchemaOptions<TSpec, TStatus> | undefined): readonly ApplicationModelConstraint[] {
  return (schema?.constraints ?? []).map((constraint) => ({
    name: constraint.name,
    kind: constraint.kind,
    fields: constraint.fields.map(String),
  }));
}

function applicationTransactionalDatabaseIndexes<TSpec extends object, TStatus extends object>(schema: ApplicationModelSchemaOptions<TSpec, TStatus> | undefined): readonly ApplicationModelIndex[] {
  return (schema?.indexes ?? []).map((index) => ({
    name: index.name,
    fields: applicationModelIndexFields(index),
    ...(index.unique ? { unique: true } : {}),
  }));
}

function applicationModelIndexFields<TSpec extends object, TStatus extends object>(index: ApplicationModelSchemaIndexOptions<TSpec, TStatus>): readonly string[] {
  return [
    ...(index.partitionBy ? [String(index.partitionBy)] : []),
    ...(index.orderBy ?? []),
  ];
}

function recordApplicationModelMigrationJobGraph(state: ApplicationModelGraphState, modelName: string, modelNodeId: string, provider: ApplicationTransactionalDatabaseProvider, resources: readonly ApplicationResourceRef[]): void {
  if (isProviderOwnedPostgresProvider(provider)) throw new Error('Local PostgreSQL migrations require provider-owned execution; Kubernetes migration jobs cannot own them.');
  const jobName = provider.migrations?.jobName ?? `${kubernetesNameSegment(modelName)}-migration`;
  const nodeId = applicationGraphNodeId('job', jobName);
  const jobResource = { apiVersion: 'batch/v1', kind: 'Job', name: jobName, ...(provider.namespace ? { namespace: provider.namespace } : {}) };
  const statusTarget = { resource: resources[0] ?? { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster' }, statusPath: `status.archimancy.jobs.${jobName}` };
  const statusConfigMapName = state.appResource ? `${kubernetesNameSegment(state.appResource.kind)}-status-reconciler-status` : undefined;
  const statusShape = applicationGeneratedJobDurableStatus({ jobName, idempotencyKey: 'metadata.generation', currentStep: 'provider-readiness' });
  const durableStatusUpdater = applicationGeneratedJobStatusUpdater({
    jobName,
    observes: [jobResource],
    writes: statusTarget,
    statusShape,
    ...(statusConfigMapName ? { statusConfigMapName } : {}),
    ...(provider.namespace ? { statusConfigMapNamespace: provider.namespace } : {}),
  });
  addApplicationGraphNode(state, {
    id: nodeId,
    kind: 'workloadJob',
    name: jobName,
    stability: 'stable',
    task: { taskKind: 'migration' },
    phase: applicationGeneratedJobPhase(),
    resources,
    retry: applicationGeneratedJobRetry(),
    observability: applicationGeneratedJobObservability(`${jobName}-diagnostics`),
    runtime: applicationGeneratedJobRuntime({
      materialization: 'kubernetes-job',
      statusResource: statusTarget.resource,
      statusPath: statusTarget.statusPath,
      permissions: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'list', 'watch'] }],
      environment: applicationTransactionalDatabaseRuntime(provider, modelName, resources),
      durableStatusUpdater,
      statusLifecycle: applicationGeneratedJobStatusLifecycle({ jobName, materialization: 'kubernetes-job', ...(statusConfigMapName ? { statusConfigMapName } : {}), ...(provider.namespace ? { statusConfigMapNamespace: provider.namespace } : {}) }),
      metadataLinks: [{ graphNode: { nodeId }, artifact: { kind: 'jobDiagnostics', name: `${jobName}-diagnostics` }, purpose: 'jobDiagnostics' }],
    }),
    generatedResources: [
      { role: 'migration', graphNode: { nodeId }, resource: jobResource, artifact: { kind: 'kubernetesManifest', name: `${jobName}.yaml` }, dependsOn: [{ nodeId: modelNodeId }] },
      { role: 'runtimeBundle', graphNode: { nodeId }, resource: { apiVersion: 'v1', kind: 'ConfigMap', name: `${jobName}-status-runtime`, ...(provider.namespace ? { namespace: provider.namespace } : {}) }, artifact: { kind: 'runtimeModule', name: `${jobName}-status-runtime` } },
      { role: 'jobDiagnostics', graphNode: { nodeId }, artifact: { kind: 'jobDiagnostics', name: `${jobName}-diagnostics` } },
    ],
  });
  addApplicationGraphEdge(state, { from: { nodeId }, to: { nodeId: modelNodeId }, relationship: 'dependsOn' });
}

function recordApplicationProviderGraph(
  state: ApplicationGraphState,
  tokenName: string | undefined,
  bindingKind: string,
  implementation: unknown,
  qualification?: ApplicationProviderQualification,
): void {
  const providerInterface = applicationProviderInterface(tokenName);
  if (!providerInterface) {
    return;
  }
  const selectedImplementation =
    applicationProviderSelectionFor(implementation) ?? implementation;
  const nodeId = applicationProviderNodeId(providerInterface, qualification);
  let existingConfig: Readonly<Record<string, JsonValue>> | undefined;
  for (let index = state.graphNodes.length - 1; index >= 0; index -= 1) {
    const candidate = state.graphNodes[index];
    if (candidate?.kind === 'provider' && candidate.id === nodeId) {
      existingConfig = candidate.config;
      break;
    }
  }
  const selectedEventLog = providerInterface === 'EventLog'
    ? applicationEventLogImplementation(implementation)
    : undefined;
  const eventLog = selectedEventLog?.kind === 'nats-jetstream'
    ? selectedEventLog
    : undefined;
  const rivetEventLog = selectedEventLog?.kind === 'rivet-event-log' ? selectedEventLog : undefined;
  addApplicationGraphNode(state, {
    id: nodeId,
    kind: 'provider',
    name: providerInterface,
    stability: 'stable',
    interface: providerInterface,
    implementation: applicationProviderImplementationName(selectedImplementation),
    contract: applicationProviderInterfaceContract(providerInterface, selectedImplementation),
    config: {
      ...(existingConfig ?? {}),
      bindingKind:
        typeof existingConfig?.bindingKind === 'string'
          ? existingConfig.bindingKind
          : bindingKind,
      provider: applicationProviderImplementationName(selectedImplementation),
      ...(qualification
        ? { qualification: qualification as unknown as JsonValue }
        : {}),
      // Deployment lowering consumes the normalized ApplicationGraph, not the
      // authoring closure. Preserve the complete validated provider
      // contract—including typed installation references and lifecycle data—
      // so ownership, backup, and external-provider decisions remain possible
      // at the deployment boundary.
      ...(providerInterface === 'TransactionalDatabase' && selectedImplementation && typeof selectedImplementation === 'object'
        ? { transactionalDatabase: applicationTypeKroGraphValue(selectedImplementation) as JsonValue }
        : {}),
      ...(providerInterface === 'AnalyticalDatabase' && selectedImplementation && typeof selectedImplementation === 'object'
        ? { analyticalDatabase: applicationTypeKroGraphValue(selectedImplementation) as JsonValue }
        : {}),
      ...(eventLog ? {
        name: eventLog.name ?? 'archimancy-events',
        namespace: eventLog.namespace ?? '',
        servers: applicationTypeKroGraphValue(eventLog.servers ?? []) as JsonValue,
        stream: eventLog.stream ?? 'ARCHIMANCY_EVENTS',
        subjectPrefix: eventLog.subjectPrefix ?? 'archimancy',
        provision: eventLog.provision ?? true,
        streamOwnership: eventLog.streamOwnership ?? (eventLog.provision === false ? 'external' : 'application'),
        streamRetentionPolicy: eventLog.streamRetentionPolicy ?? 'retain',
        replicas: eventLog.replicas ?? 1,
        storageSize: eventLog.storageSize ?? '10Gi',
        ...(eventLog.storageClassName
          ? { storageClassName: eventLog.storageClassName }
          : {}),
        pvcRetentionPolicy: eventLog.pvcRetentionPolicy ?? 'retain',
        authMode: eventLog.authMode ?? 'token',
        ...(eventLog.credentialsKey ? { credentialsKey: eventLog.credentialsKey } : {}),
        ...(eventLog.inboxPrefix ? { inboxPrefix: eventLog.inboxPrefix } : {}),
        ...(eventLog.connectionSecret ? { connectionSecret: { apiVersion: eventLog.connectionSecret.apiVersion, kind: eventLog.connectionSecret.kind, ...(eventLog.connectionSecret.name ? { name: eventLog.connectionSecret.name } : {}), ...(eventLog.connectionSecret.namespace ? { namespace: eventLog.connectionSecret.namespace } : {}) } } : {}),
        tokenKey: eventLog.tokenKey ?? 'token',
        userKey: eventLog.userKey ?? 'user',
        passwordKey: eventLog.passwordKey ?? 'password',
      } : {}),
      ...(rivetEventLog ? { stream: rivetEventLog.stream, pool: rivetEventLog.pool, retentionSeconds: rivetEventLog.retentionSeconds } : {}),
    },
  });
}

function applicationProviderInterfaceContract(providerInterface: ApplicationProviderInterfaceKind, implementation: unknown): ApplicationProviderInterfaceContract {
  const implemented = (providerInterface === 'TransactionalDatabase' && applicationProviderImplementationName(implementation) === 'postgres')
    || (providerInterface === 'AnalyticalDatabase' && applicationProviderImplementationName(implementation) === 'clickhouse')
    || (providerInterface === 'EventLog' && ['nats-jetstream', 'rivet-event-log'].includes(applicationProviderImplementationName(implementation)));
  return {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: providerInterface,
    version: 'v1alpha1',
    requirements: providerInterface === 'EventLog' ? ['durableTransport'] : ['applicationRuntimeBinding'],
    guarantees: providerInterface === 'TransactionalDatabase'
      ? ['sameDomainTransactions', 'durableResults', 'transactionalOutbox']
      : providerInterface === 'AnalyticalDatabase'
        ? ['idempotentInsert', 'checkpoint', 'fullRebuild']
      : providerInterface === 'EventLog'
        ? ['atLeastOnce', 'stableMessageIds', 'replay']
        : [],
    implementation: { name: applicationProviderImplementationName(implementation) },
    surface: 'stablePublicApi',
    support: implemented ? 'implemented' : 'failClosedReserved',
    diagnostics: implemented ? [] : [{ event: 'archimancy-provider-requirement-missing', severity: 'error', subject: { nodeId: applicationProviderNodeId(providerInterface) }, reason: 'ProviderInterfaceReserved', message: `${providerInterface} is reserved as a stable v0.3 provider interface but no generated provider adapter is enabled for this binding.`, retryable: false }],
  };
}

function applicationProviderNodeId(
  providerInterface: ApplicationProviderInterfaceKind,
  qualification?: ApplicationProviderQualification,
): string {
  return applicationProviderGraphNodeId(providerInterface, qualification);
}

function applicationGraphNodeId(kind: string, name: string): string {
  return `${kind}.${kubernetesNameSegment(name)}`;
}

function kubernetesNameSegment(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
}

function uniqueApplicationResourceRefs(refs: readonly ApplicationResourceRef[]): readonly ApplicationResourceRef[] {
  const byKey = new Map<string, ApplicationResourceRef>();
  for (const ref of refs) {
    byKey.set(`${ref.apiVersion}:${ref.kind}:${applicationTypeKroValueIdentity(ref.namespace)}:${applicationTypeKroValueIdentity(ref.name)}`, ref);
  }
  return [...byKey.values()];
}

function applicationModelRuntimeBoundary(): ApplicationModelBackendContract['runtimeBoundary'] {
  return {
    serializedCallbacks: 'generatedRuntimeClient',
    scriptExecution: 'scriptRuntimeClient',
  };
}

/**
 * The names of the models a compiled callback may write: those it reaches through a write method (`edit`,
 * `insert`) or a delete, and those it hands to a helper the analysis cannot follow, which may write them there.
 */
function applicationCallbackModelWrites(
  dependencies: ReturnType<typeof expandApplicationCallbackDependencies>,
): {
  readonly written: ReadonlySet<string>;
  readonly mutated: ReadonlySet<string>;
  readonly createOnly: ReadonlySet<string>;
} {
  const written = new Set<string>();
  const mutated = new Set<string>();
  const created = new Set<string>();
  const argumentBound = new Set(dependencies.argumentBindings);
  for (const [identifier, value] of [
    ...Object.entries(dependencies.bindings),
    ...dependencies.calls.map((value, index) => [`generatedCall${index + 1}`, value] as const),
  ]) {
    const method = applicationNativeModelMethodDependencyFor(value);
    if (method) {
      if (method.access === 'write') {
        written.add(method.modelName);
        if (method.method === 'insert') {
          created.add(method.modelName);
        } else {
          mutated.add(method.modelName);
        }
      }
      continue;
    }
    const deleted = applicationModelForDeleteOperation(value);
    const deletedModel = deleted ? nativeApplicationModelBindingFor(deleted) : undefined;
    if (deletedModel) {
      written.add(deletedModel.name);
      mutated.add(deletedModel.name);
      continue;
    }
    if (!argumentBound.has(identifier) || !value || typeof value !== 'object') continue;
    const model = Reflect.get(value, 'kind') === 'applicationModel'
      // typecast: the discriminant above proves a declared model binding.
      ? value as ApplicationModelBinding<object, object>
      : nativeApplicationModelBindingFor(value);
    if (model) {
      written.add(model.name);
      mutated.add(model.name);
    }
  }
  const createOnly = new Set<string>();
  for (const name of created) {
    if (!mutated.has(name)) createOnly.add(name);
  }
  return { written, mutated, createOnly };
}
