import { nativeTupleIdentityForTable } from './native-model-tuple-schema.js';
import { encodeNativeIdentity, nativeIdentityFromRow, type NativeIdentityContract, withNativeIdentitySubject } from './native-model-identity.js';
// typecast-file-boundary: Drizzle table identity and schema-normalized registries preserve generics that must be restored after runtime identity checks.

import {
  type ApplicationDecoratedMutationOperation,
  type ApplicationMutationInvocationOptions,
  type ApplicationMutationOperation,
  type ApplicationOperationContract,
  type ApplicationQueryOperation,
  createApplicationMutationOperation,
  decorateApplicationMutationOperation,
  getApplicationOperationContract,
  installApplicationTransactionOperationRuntimeResolver,
  snapshotApplicationMutationInvocationOptions,
} from '@archimancy/client';
import {
  canonicalJsonV1String,
  deferredRecord,
  deferredValue,
  type JsonValue,
  type ResourceDefinition,
  type ResourceInstanceInput,
  type ResourceObject,
  type RuntimeSchema,
} from '@archimancy/core';
import { emitArkTypeStructuralJsonSchema } from '@archimancy/sdk';
import { scope as arkScope, type as arkType, type Type } from 'arktype';
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-arktype';
import {
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
  getTableColumns,
  getTableName,
  type InferInsertModel,
  type InferSelectModel,
  isTable,
  Many,
  normalizeRelation,
  One,
  type Relation,
  type Relations,
  type Table,
} from 'drizzle-orm';
import { type AnyPgTable, getTableConfig } from 'drizzle-orm/pg-core';
import type { ApplicationPostgresRlsPolicy } from './trusted-context.js';
import { requireApplicationCallbackFlatAlias } from './application-callback-alias.js';
import { instrumentedApplicationCallbackSource, serializeApplicationCallback } from './application-callback.js';
import type {
  ApplicationResourceControllerBinding,
  ApplicationResourceControllerOptions,
  ApplicationResourceEventHandler,
} from './application-events.js';
import {
  currentApplicationManagedEffects,
  stagedApplicationCommandResult,
} from './application-managed-effects-api.js';
import {
  type ApplicationManagedModelFacet,
  type ApplicationManagedModelLifecycleRegistrar,
  type ApplicationManagedModelOptions,
  type ApplicationManagedModelRegistrar,
  managedModelStoreRequirement,
} from './application-managed-models.js';
import type {
  ApplicationModelAggregateGroup,
  ApplicationModelAggregateOptions,
  ApplicationModelBinding,
  ApplicationModelCommandBinding,
  ApplicationModelCommandHandler,
  ApplicationModelCommandOptions,
  ApplicationModelCommandParticipantQueryLimitCheck,
  ApplicationModelCountOptions,
  ApplicationModelNumericProperty,
  ApplicationModelObject,
  ApplicationModelFindPage,
  ApplicationModelFindPageOptions,
  ApplicationModelTransactionParticipant,
} from './application-models.js';
import type {
  ApplicationKubernetesModelViewContract,
  ApplicationKubernetesModelViewImplementation,
  ApplicationKubernetesModelViewOptions,
  ApplicationKubernetesModelViewSchemaContract,
  ApplicationModelQueryContract,
  ApplicationModelQueryImplementation,
  ApplicationModelQuerySchemaContract,
  ApplicationModelViewContract,
  ApplicationModelViewImplementation,
  ApplicationModelViewOptions,
  ApplicationModelViewSchemaContract,
  ApplicationQueryPrincipal,
  ApplicationQuerySchemaSource,
  ApplicationQuerySchemaValue,
  ApplicationQuerySourceBinding,
} from './application-queries.js';
import type { ApplicationBatchableQueryOperation } from './application-query-batching.js';
import { type ApplicationQuerySelection, captureApplicationQuerySelection } from './application-query-selection.js';
import type {
  ApplicationStreamProcessContext,
  ApplicationStreamProcessOptions,
  ApplicationStreamProcessorBinding,
} from './application-reactive.js';
import type {
  ApplicationSearchDocument,
  ApplicationSearchField,
  ApplicationSearchIndexBinding,
} from './application-search.js';
import { runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import { type CommandDefinition, type EventDefinition, event } from './dsl.js';
import {
  type ApplicationNativeModelEditContext,
  type ApplicationNativeModelEditTarget,
  aggregateApplicationNativeModelObjects,
  bindApplicationNativeModelMethod,
  countApplicationNativeModelObjects,
  editApplicationNativeModelObject,
  findApplicationNativeModelObjects,
  findPageApplicationNativeModelObjects,
  getApplicationNativeModelObject,
  insertApplicationNativeModelObject,
  requireApplicationNativeModelObject,
} from './native-model-execution.js';
import { applicationModelFacet } from './native-model-runtime.js';
import {
  type ApplicationModelOperationContract,
  type ApplicationModelOperationHandler,
  applicationModelOperationCommandInput,
  applicationModelOperationFenceRejections,
  applicationModelOperationInputProperties,
  applicationModelOperationStampProperties,
  applicationModelOperationWriteRefusal,
  prepareApplicationModelOperationCallback,
} from './application-model-operations.js';

export { applicationModelFacet, getRequiredDrizzleApplicationModelFacet } from './native-model-runtime.js';

/** Stable runtime metadata key carried by ArkType identity-reference schemas. */
export const applicationModelReference = Symbol.for('@archimancy/model-reference');

export interface ApplicationModelSnapshot<TValue, TIdentity = string> {
  readonly identity: TIdentity;
  readonly value: TValue;
  readonly revision?: string;
}

/** A committed relational insert delivered from the model's transactional outbox. */
export interface ApplicationModelCreateEvent<TValue, TIdentity = string> {
  readonly operation: 'create';
  readonly identity: TIdentity;
  readonly value: TValue;
  /** Present when the authoritative store exposes the committed revision in the event payload. */
  readonly revision?: string;
}

export interface ApplicationModelUpdateInput<TUpdate, TIdentity = string> {
  readonly identity: TIdentity;
  readonly patch: TUpdate;
}

export interface ApplicationModelDeleteInput<TIdentity = string> {
  readonly identity: TIdentity;
}

/** The most rows one `Model.deleteMany` call deletes. */
export const applicationModelDeleteManyLimit = 100;

/** Distinct identities of at most `applicationModelDeleteManyLimit` rows, deleted as one command. */
export interface ApplicationModelDeleteManyInput<TIdentity = string> {
  readonly identities: readonly TIdentity[];
}

export interface ApplicationModelDeleteManyOutput<TIdentity = string> {
  readonly deleted: readonly { readonly identity: TIdentity; readonly deleted: true }[];
}

/** A committed relational update delivered from the model's transactional outbox. */
export interface ApplicationModelUpdateEvent<TValue, TIdentity = string> {
  readonly operation: 'update';
  readonly identity: TIdentity;
  readonly previous: TValue;
  readonly current: TValue;
  /** Stable, lexically sorted top-level fields whose committed values changed. */
  readonly changed: readonly (Extract<keyof TValue, string>)[];
  readonly revision?: string;
}

export interface ApplicationModelDeleteEvent<TValue, TIdentity = string> {
  readonly operation: 'delete';
  readonly identity: TIdentity;
  readonly previous: TValue;
  readonly tombstone: { readonly identity: TIdentity; readonly deleted: true };
  readonly revision?: string;
}

export interface ApplicationModelLifecycleEvents<TValue, TIdentity = string> {
  readonly created: EventDefinition<ApplicationModelCreateEvent<TValue, TIdentity>>;
  readonly updated: EventDefinition<ApplicationModelUpdateEvent<TValue, TIdentity>>;
  readonly deleted: EventDefinition<ApplicationModelDeleteEvent<TValue, TIdentity>>;
}

export type ApplicationModelCreateEventHandler<TValue, TIdentity = string> = (
  created: ApplicationModelCreateEvent<TValue, TIdentity>,
  context: ApplicationStreamProcessContext,
) => void | Promise<void>;

export type ApplicationModelUpdateEventHandler<TValue, TIdentity = string> = (
  updated: ApplicationModelUpdateEvent<TValue, TIdentity>,
  context: ApplicationStreamProcessContext,
) => void | Promise<void>;

export type ApplicationModelDeleteEventHandler<TValue, TIdentity = string> = (
  deleted: ApplicationModelDeleteEvent<TValue, TIdentity>,
  context: ApplicationStreamProcessContext,
) => void | Promise<void>;

/**
 * Transaction-time customization for a conventional model mutation.
 *
 * The framework still owns the mutation contract, durable result, lifecycle
 * event, and return value. This hook exists only for invariants that must be
 * checked or derived while the authoritative row is locked. External effects
 * remain forbidden and must be emitted through the declared outbox.
 */
export type ApplicationModelBeforeCommitHandler<TValue extends object, TInput extends object, TIdentity = string> = (
  model: ApplicationModelCommandHandler<TValue, Record<string, never>, TInput, object> extends (
    model: infer TModel,
    input: TInput,
    context: infer _TContext,
  ) => unknown
    ? Omit<TModel, 'identity'> & { readonly identity: TIdentity }
    : never,
  input: TInput,
  context: ApplicationModelCommandHandler<TValue, Record<string, never>, TInput, object> extends (
    model: infer _TModel,
    input: TInput,
    context: infer TContext,
  ) => unknown
    ? TContext
    : never,
) => void | Promise<void>;

export type ApplicationModelBeforeCommitOptions<TInput extends object, TValue extends object> = Omit<
  ApplicationModelCommandOptions<TInput, TValue>,
  | 'key'
  | 'missing'
  | 'publicName'
  | '__operation'
  | '__generatedSources'
  | '__generatedEventBindings'
>;

export interface ApplicationModelMutationOperation<TInput extends object, TOutput, TValue extends object>
  extends ApplicationMutationOperation<TInput, TOutput, TValue> {
  /**
   * Adds one transaction-authoritative policy hook without changing the
   * conventional create/update/delete public operation or its event stream.
   */
  beforeCommit(
    options: ApplicationModelBeforeCommitOptions<TInput, TValue>,
    handler: ApplicationModelBeforeCommitHandler<TValue, TInput, TOutput extends { readonly identity: infer TIdentity } ? TIdentity : string>,
  ): ApplicationModelMutationOperation<TInput, TOutput, TValue>;
}

export interface ApplicationModelLifecycleRegistrar<TValue, TIdentity = string> {
  create(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelCreateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelCreateEvent<TValue, TIdentity>>;
  update(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelUpdateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelUpdateEvent<TValue, TIdentity>>;
  delete(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelDeleteEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelDeleteEvent<TValue, TIdentity>>;
}

export interface FunctionNativeApplicationModelLifecycleRegistrar<TValue, TIdentity = string>
  extends ApplicationModelLifecycleRegistrar<TValue, TIdentity> {
  create(
    handler: ApplicationModelCreateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelCreateEvent<TValue, TIdentity>>;
  create(
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelCreateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelCreateEvent<TValue, TIdentity>>;
  create(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelCreateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelCreateEvent<TValue, TIdentity>>;
  update(
    handler: ApplicationModelUpdateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelUpdateEvent<TValue, TIdentity>>;
  update(
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelUpdateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelUpdateEvent<TValue, TIdentity>>;
  update(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelUpdateEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelUpdateEvent<TValue, TIdentity>>;
  delete(
    handler: ApplicationModelDeleteEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelDeleteEvent<TValue, TIdentity>>;
  delete(
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelDeleteEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelDeleteEvent<TValue, TIdentity>>;
  delete(
    name: string,
    options: ApplicationStreamProcessOptions,
    handler: ApplicationModelDeleteEventHandler<TValue, TIdentity>,
  ): ApplicationStreamProcessorBinding<ApplicationModelDeleteEvent<TValue, TIdentity>>;
}

/** Declaration of one model-scoped domain operation; see `Model.operation(...)`. */
export interface ApplicationModelOperationOptions<
  TRecordTable extends AnyPgTable,
  TInputSchema extends Type<object>,
  TRejection extends string,
> extends Pick<ApplicationModelBeforeCommitOptions<object, object>, 'events' | 'processor' | 'retry' | 'retention' | 'history' | 'recordSnapshot'> {
  /** The request: an ArkType object schema whose properties are columns of the record. */
  readonly input: TInputSchema;
  /** The retained record (receipt) model; its create is the operation command. */
  readonly record: TRecordTable;
  /** Typed domain rejection codes the handler may end with through `context.reject(...)`. */
  readonly rejections?: readonly TRejection[];
  /**
   * Dotted request path of the expected target generation. A fenced operation
   * is rejected with `stale-generation` or `generation-exhausted` when it opens
   * its target, and a successful one advances the target's `generation`.
   */
  readonly fence?: string;
  /**
   * Controls automatic `requestDigest` stamping on the operation record:
   * - omitted / `'prefixed'` (default): `sha256:<hex>` of `{ operation, request }`.
   * - `'hex'`: bare 64-char SHA-256 hex of `{ operation, request }`.
   * - `false`: disables automatic stamping so the handler can compute and return its own `requestDigest`.
   * - `{ format?: 'prefixed' | 'hex'; payload?: 'operation-and-request' | 'request' | { tagField, tagValue } }`.
   */
  readonly requestDigest?: import('./application-model-operations.js').ApplicationModelOperationRequestDigestOption;
  /** Additional transaction participants; the target and models the handler reads are included. */
  readonly transaction?: Omit<NonNullable<ApplicationModelBeforeCommitOptions<object, object>['transaction']>, 'commands'>;
  /** @internal Compiler-owned direct model and operation dependencies. */
  readonly __generatedCalls?: readonly unknown[];
  /** @internal Compiler-owned local identifiers for captured models. */
  readonly __generatedModelBindings?: Readonly<Record<string, unknown>>;
  /** @internal Compiler-owned awaited direct calls. */
  readonly __generatedAwaitedCalls?: Readonly<Record<string, unknown>>;
  /**
   * @internal Compiler-owned names of the models the handler writes through its context's participant clients
   * (`context.models.<Name>`); `'*'` when it reaches them in a way the analysis cannot name, and `'create:<Name>'`
   * when the handler only creates (`create`/`insert`) that participant.
   */
  readonly __generatedContextModelWrites?: readonly string[];
  /** @internal Compiler-owned local identifiers for captured calls. */
  readonly __generatedBindings?: Readonly<Record<string, unknown>>;
}

/** The submitted operation input: the record identity plus the request. */
export type ApplicationModelOperationInput<TRecordTable extends AnyPgTable, TInputSchema extends Type<object>> =
  Readonly<Record<ApplicationModelOperationRecordIdentity<TRecordTable>, string>> & TInputSchema['infer'];
type ApplicationModelOperationRecordIdentity<TRecordTable extends AnyPgTable> =
  'id' extends keyof InferSelectModel<TRecordTable> ? 'id' : keyof InferSelectModel<TRecordTable> & string;

export interface ApplicationModelIdentityContract {
  readonly fields: readonly string[];
  readonly encoding: 'scalar' | 'canonical-tuple-v1';
  readonly tuple?: NativeIdentityContract['tuple'];
  readonly policy?: ApplicationScopedScalarIdentityPolicy;
}

/** Opt-in canonical scalar key; the opaque ID remains a separate persisted column. */
export interface ApplicationScopedScalarIdentityPolicy {
  readonly apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1';
  readonly kind: 'trusted-context-opaque';
  readonly context: string;
  readonly opaqueProperty: string;
}

export interface ApplicationModelRevisionContract {
  readonly field: string;
  readonly authority: 'postgres-row' | 'kubernetes-resource-version' | 'transactional-database';
}

export interface ApplicationModelRelationshipContract {
  readonly source: string;
  readonly name: string;
  readonly target: string;
  readonly cardinality: 'one' | 'many';
  readonly integrity: 'foreign-key' | 'relation-only' | 'soft' | 'reconcile-checked';
  readonly fields: readonly string[];
  readonly references: readonly string[];
}

export interface ApplicationModelReferenceContract {
  readonly target: string;
  readonly identity: ApplicationModelIdentityContract;
  readonly integrity: 'foreign-key' | 'relation-only' | 'soft' | 'reconcile-checked';
}

export type ApplicationModelReferenceSchema<TIdentity> = Type<TIdentity> & {
  readonly [applicationModelReference]: ApplicationModelReferenceContract;
};

export interface ApplicationModelSchemaSet<TSelect, TInsert = never, TUpdate = never> {
  readonly select: Type<TSelect> | (TSelect extends object ? RuntimeSchema<TSelect> : never);
  readonly insert?: Type<TInsert>;
  readonly update?: Type<TUpdate>;
}

export interface CommonApplicationModelFacet<TValue, TIdentity = string, TInsert = never, TUpdate = never> {
  readonly apiVersion: 'archimancy.model/v1alpha1';
  readonly kind: 'applicationModelFacet';
  readonly name: string;
  readonly provider: 'postgres' | 'kubernetes' | 'transactional-database' | 'analytical-database';
  readonly native: 'drizzle-table' | 'kubernetes-resource' | 'jsonb-model';
  readonly identity: ApplicationModelIdentityContract;
  readonly revision?: ApplicationModelRevisionContract;
  readonly schema: ApplicationModelSchemaSet<TValue, TInsert, TUpdate>;
  readonly relationships: readonly ApplicationModelRelationshipContract[];
  readonly runtimeRoles?: readonly string[];
  readonly relationalAccess?: 'global' | 'required';
  readonly relationalAccessPolicy?: ApplicationPostgresRlsPolicy;
  readonly invalidation?: {
    readonly sharedWhen: { readonly property: string; readonly equals: JsonValue };
  };
  readonly relations: Readonly<Record<string, ApplicationModelRelationshipContract>>;
  readonly access?: {
    readonly context: string;
    readonly namespaceLabel: string;
  };
  ref(): ApplicationModelReferenceSchema<TIdentity>;
}

export type ApplicationTableIdentity<TTable extends Table, TKeys extends readonly (keyof InferSelectModel<TTable> & string)[]> =
  TKeys extends readonly [infer TKey extends keyof InferSelectModel<TTable>]
    ? InferSelectModel<TTable>[TKey]
    : Readonly<Pick<InferSelectModel<TTable>, TKeys[number]>>;

export type ConventionalTableIdentity<TTable extends Table> = 'id' extends keyof InferSelectModel<TTable>
  ? InferSelectModel<TTable>['id']
  : unknown;

export interface DrizzleApplicationModelFacet<TTable extends AnyPgTable, TIdentity = ConventionalTableIdentity<TTable>>
  extends Omit<
    CommonApplicationModelFacet<
      InferSelectModel<TTable>,
      TIdentity,
      InferInsertModel<TTable>,
      Partial<InferInsertModel<TTable>>
    >,
    'provider' | 'native' | 'schema'
  > {
  readonly provider: 'postgres';
  readonly native: 'drizzle-table';
  readonly schema: {
    readonly select: Type<InferSelectModel<TTable>>;
    readonly insert: Type<InferInsertModel<TTable>>;
    readonly update: Type<Partial<InferInsertModel<TTable>>>;
  };
  readonly database: string;
  readonly table: {
    readonly name: string;
    readonly schema?: string;
    readonly columns: readonly {
      readonly property: string;
      readonly column: string;
      readonly logicalType?: string;
      readonly nullable: boolean;
    }[];
  };
  /**
   * Native table members that prevented installation of the corresponding
   * direct convenience member. The Drizzle member always wins; `api` is the
   * collision-safe symbol-backed escape hatch.
   */
  readonly directMemberCollisions: readonly string[];
  readonly api: DrizzleApplicationModelApi<TTable, TIdentity>;
  readonly on: FunctionNativeApplicationModelLifecycleRegistrar<
    InferSelectModel<TTable>,
    TIdentity
  >;
  readonly events: ApplicationModelLifecycleEvents<InferSelectModel<TTable>, TIdentity>;
}

export type ApplicationModelEditTarget<TValue extends object, TIdentity> =
  TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>;

export type ApplicationTableInsert<TTable extends AnyPgTable, TIdentity> = TIdentity extends Readonly<Record<string, unknown>>
  ? InferInsertModel<TTable> & TIdentity : InferInsertModel<TTable>;

export interface DrizzleApplicationModelApi<TTable extends AnyPgTable, TIdentity = ConventionalTableIdentity<TTable>> {
  /** Transaction-locked point read whose participant dependency is inferred from the managed closure. */
  get(identity: TIdentity): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity> | undefined>;
  /** Bounded transaction-locked equality query (at most 101 rows) inferred as a managed participant dependency. */
  find<const TOptions extends { readonly where?: Partial<InferSelectModel<TTable>>; readonly limit: number }>(
    options: TOptions & ApplicationModelCommandParticipantQueryLimitCheck<TOptions['limit']>,
  ): Promise<readonly ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>[]>;
  /** Bounded equality page whose opaque continuation stays inside this exact managed participant transaction. */
  findPage(options: ApplicationModelFindPageOptions<InferSelectModel<TTable>>): Promise<
    ApplicationModelFindPage<ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>>
  >;
  /** Exact equality-filtered row count executed in the database without paging rows into application memory. */
  count(options?: ApplicationModelCountOptions<InferSelectModel<TTable>>): Promise<number>;
  /** Bounded grouped aggregate (`count` and numeric `sum`, up to 500 groups) executed in the database without paging rows. */
  aggregate<
    const TGroupBy extends keyof InferSelectModel<TTable> & string = never,
    const TSum extends ApplicationModelNumericProperty<InferSelectModel<TTable>> = never,
  >(
    options?: ApplicationModelAggregateOptions<InferSelectModel<TTable>, TGroupBy, TSum>,
  ): Promise<readonly ApplicationModelAggregateGroup<InferSelectModel<TTable>, TGroupBy, TSum>[]>;
  /** Required transaction-scoped point read inferred from the managed closure. */
  require(identity: TIdentity): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>>;
  /**
   * Opens the model-authoritative transaction boundary used by an ordinary
   * managed function. It does not register or expose an operation by itself.
   */
  edit<TResult>(
    identity: TIdentity,
    handler: (
      target: ApplicationModelEditTarget<InferSelectModel<TTable>, TIdentity>,
      context: ApplicationNativeModelEditContext,
    ) => TResult | Promise<TResult>,
    options?: { readonly recordingTime?: 'database'; readonly idempotencyKey?: string },
  ): Promise<TResult>;
  /** Inserts a participant row inside the active model transaction. */
  insert(value: ApplicationTableInsert<TTable, TIdentity>): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>>;
  readonly create: ApplicationModelMutationOperation<
    ApplicationTableInsert<TTable, TIdentity>,
    ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>,
    InferSelectModel<TTable>
  >;
  readonly update: ApplicationModelMutationOperation<
    ApplicationModelUpdateInput<Partial<InferInsertModel<TTable>>, TIdentity>,
    ApplicationModelSnapshot<InferSelectModel<TTable>, TIdentity>,
    InferSelectModel<TTable>
  >;
  readonly delete: ApplicationModelMutationOperation<
    ApplicationModelDeleteInput<TIdentity>,
    ApplicationModelDeleteEvent<InferSelectModel<TTable>, TIdentity>['tombstone'],
    InferSelectModel<TTable>
  >;
  /**
   * Deletes up to 100 distinct rows as one delete command in one transaction. It is the delete operation, so
   * the delete grant covers it, and each row runs the delete `beforeCommit` and emits its deleted event. A
   * refused or missing row refuses the whole batch.
   */
  readonly deleteMany: (
    input: ApplicationModelDeleteManyInput<TIdentity>,
  ) => Promise<ApplicationModelDeleteManyOutput<TIdentity>>;
  readonly on: FunctionNativeApplicationModelLifecycleRegistrar<InferSelectModel<TTable>, TIdentity>;
  readonly events: ApplicationModelLifecycleEvents<InferSelectModel<TTable>, TIdentity>;
  managed<TStatus extends object>(
    options: ApplicationManagedModelOptions<TStatus>,
  ): ManagedApplicationRelationalModel<TTable, TIdentity, TStatus>;
  /**
   * Declares one idempotent domain operation that mutates this model. The
   * operation is the create of `options.record`, whose identity is the
   * operation identity; see `runApplicationModelOperation` for what the
   * framework owns around the handler.
   */
  operation<
    TRecordTable extends AnyPgTable,
    const TInputSchema extends Type<object>,
    const TRejection extends string = never,
  >(
    name: string,
    options: ApplicationModelOperationOptions<TRecordTable, TInputSchema, TRejection>,
    handler: ApplicationModelOperationHandler<
      TInputSchema['infer'],
      InferSelectModel<TTable>,
      InferInsertModel<TRecordTable>,
      TRejection
    >,
  ): ApplicationModelMutationOperation<
    ApplicationModelOperationInput<TRecordTable, TInputSchema>,
    ApplicationModelSnapshot<InferSelectModel<TRecordTable>, ConventionalTableIdentity<TRecordTable>>,
    InferSelectModel<TRecordTable>
  >;
  query<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    TItem extends object = ApplicationQuerySchemaValue<TOutputSchema> extends readonly (infer TValue extends object)[] ? TValue : never,
  >(
    contract: ApplicationModelQuerySchemaContract<TInputSchema, TOutputSchema, TPrincipal, TSource>,
    implementation: (
      input: ApplicationQuerySchemaValue<TInputSchema>,
      context: import('./application-queries.js').ApplicationModelViewContext<TPrincipal, TSource>,
    ) => ApplicationQuerySelection<TItem, TIdentity>,
  ): ApplicationBatchableQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, TItem>;
  query<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelQuerySchemaContract<TInputSchema, TOutputSchema, TPrincipal, TSource>,
    implementation: ApplicationModelQueryImplementation<
      ApplicationQuerySchemaValue<TInputSchema>,
      ApplicationQuerySchemaValue<TOutputSchema>,
      TPrincipal,
      TSource
    >,
  ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
  query<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelQueryContract<TInput, TOutput, TPrincipal, TSource>,
    implementation: ApplicationModelQueryImplementation<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelViewSchemaContract<TInputSchema, TOutputSchema, TPrincipal, TSource>,
    implementation: (
      input: ApplicationQuerySchemaValue<TInputSchema>,
      context: import('./application-queries.js').ApplicationModelViewContext<TPrincipal, TSource>,
    ) => unknown | Promise<unknown>,
  ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
  view<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelViewContract<TInput, TOutput, TPrincipal, TSource>,
    implementation: ApplicationModelViewImplementation<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    const TName extends string,
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    name: TName,
    options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  ): PromotedDrizzleTable<TTable, TIdentity> & Readonly<Record<TName, ApplicationQueryOperation<TInput, TOutput>>>;
}

type DrizzleApplicationModelDirectMembers<TTable extends AnyPgTable, TIdentity> = {
  readonly $model: DrizzleApplicationModelFacet<TTable, TIdentity>;
  readonly schema: DrizzleApplicationModelFacet<TTable, TIdentity>['schema'];
  readonly relations: DrizzleApplicationModelFacet<TTable, TIdentity>['relations'];
  ref(): ApplicationModelReferenceSchema<TIdentity>;
  index<const TFields extends readonly ApplicationSearchField[]>(
    name: string,
    ...fields: TFields
  ): ApplicationSearchIndexBinding<ApplicationSearchDocument<TFields>>;
} & DrizzleApplicationModelApi<TTable, TIdentity>;

export type ManagedApplicationRelationalModel<
  TTable extends AnyPgTable,
  TIdentity,
  TStatus extends object,
> = ApplicationRelationalModel<TTable, TIdentity> & {
  readonly store: ApplicationManagedModelFacet<TIdentity, InferSelectModel<TTable>, TStatus>['store'];
  readonly on: FunctionNativeApplicationModelLifecycleRegistrar<
    InferSelectModel<TTable>,
    TIdentity
  > & ApplicationManagedModelLifecycleRegistrar<TIdentity, InferSelectModel<TTable>, TStatus>;
};

/**
 * Public model surface returned from `model()`.
 *
 * Runtime promotion also installs a collision-safe symbol facet, but that
 * implementation key must not leak into declarations emitted by applications
 * or maintained integration packages.
 */
export type ApplicationRelationalModel<
  TTable extends AnyPgTable,
  TIdentity = ConventionalTableIdentity<TTable>,
> = [TTable] extends [{ readonly $model: { readonly native: 'drizzle-table'; ref(): ApplicationModelReferenceSchema<infer TExistingIdentity> } }]
  ? [unknown] extends [TIdentity]
    ? TTable
    : [TExistingIdentity] extends [TIdentity]
      ? [TIdentity] extends [TExistingIdentity]
        ? TTable
        : TTable & Omit<
            DrizzleApplicationModelDirectMembers<TTable, TIdentity>,
            keyof TTable['_']['columns']
          >
      : TTable & Omit<
          DrizzleApplicationModelDirectMembers<TTable, TIdentity>,
          keyof TTable['_']['columns']
        >
  : TTable & Omit<
      DrizzleApplicationModelDirectMembers<TTable, TIdentity>,
      keyof TTable['_']['columns']
    >;

export type PromotedDrizzleTable<TTable extends AnyPgTable, TIdentity = ConventionalTableIdentity<TTable>> =
  ApplicationRelationalModel<TTable, TIdentity> & {
    readonly [applicationModelFacet]: DrizzleApplicationModelFacet<TTable, TIdentity>;
  };

export interface DrizzleAnalyticalApplicationModelFacet<
  TTable extends AnyPgTable,
  TIdentity = ConventionalTableIdentity<TTable>,
> extends Omit<
    CommonApplicationModelFacet<InferSelectModel<TTable>, TIdentity>,
    'provider' | 'native' | 'schema' | 'revision'
  > {
  readonly provider: 'analytical-database';
  readonly native: 'drizzle-table';
  readonly schema: {
    readonly select: Type<InferSelectModel<TTable>>;
  };
  readonly table: {
    readonly name: string;
    readonly schema?: string;
  };
  readonly directMemberCollisions: readonly string[];
  readonly capabilities: {
    readonly reads: 'declaredQueries';
    readonly aggregates: 'providerRefinement';
    readonly ingestion: 'projectionOwned';
    readonly checkpoint: 'idempotent';
    readonly rebuild: 'fullReplay';
  };
  readonly api: {
    query<
      TInputSchema extends ApplicationQuerySchemaSource,
      TOutputSchema extends ApplicationQuerySchemaSource,
      TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
      TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    >(
      contract: ApplicationModelQuerySchemaContract<TInputSchema, TOutputSchema, TPrincipal, TSource>,
      implementation: ApplicationModelQueryImplementation<
        ApplicationQuerySchemaValue<TInputSchema>,
        ApplicationQuerySchemaValue<TOutputSchema>,
        TPrincipal,
        TSource
      >,
    ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
    query<
      TInput,
      TOutput,
      TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
      TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    >(
      contract: ApplicationModelQueryContract<TInput, TOutput, TPrincipal, TSource>,
      implementation: ApplicationModelQueryImplementation<TInput, TOutput, TPrincipal, TSource>,
    ): ApplicationQueryOperation<TInput, TOutput>;
    view<
      TInput,
      TOutput,
      TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
      TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    >(
      options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
    ): ApplicationQueryOperation<TInput, TOutput>;
    view<
      TInput,
      TOutput,
      TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
      TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    >(
      contract: ApplicationModelViewContract<TInput, TOutput, TPrincipal, TSource>,
      implementation: ApplicationModelViewImplementation<TInput, TOutput, TPrincipal, TSource>,
    ): ApplicationQueryOperation<TInput, TOutput>;
    view<
      const TName extends string,
      TInput,
      TOutput,
      TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
      TSource extends ApplicationQuerySourceBinding | undefined = undefined,
    >(
      name: TName,
      options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
    ): PromotedAnalyticalDrizzleTable<TTable, TIdentity> &
      Readonly<Record<TName, ApplicationQueryOperation<TInput, TOutput>>>;
  };
}

type DrizzleAnalyticalModelDirectMembers<TTable extends AnyPgTable, TIdentity> = {
  readonly $model: DrizzleAnalyticalApplicationModelFacet<TTable, TIdentity>;
  readonly schema: DrizzleAnalyticalApplicationModelFacet<TTable, TIdentity>['schema'];
  readonly relations: DrizzleAnalyticalApplicationModelFacet<TTable, TIdentity>['relations'];
  ref(): ApplicationModelReferenceSchema<TIdentity>;
  index<const TFields extends readonly ApplicationSearchField[]>(
    name: string,
    ...fields: TFields
  ): ApplicationSearchIndexBinding<ApplicationSearchDocument<TFields>>;
  query<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelQuerySchemaContract<TInputSchema, TOutputSchema, TPrincipal, TSource>,
    implementation: ApplicationModelQueryImplementation<
      ApplicationQuerySchemaValue<TInputSchema>,
      ApplicationQuerySchemaValue<TOutputSchema>,
      TPrincipal,
      TSource
    >,
  ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
  query<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelQueryContract<TInput, TOutput, TPrincipal, TSource>,
    implementation: ApplicationModelQueryImplementation<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    contract: ApplicationModelViewContract<TInput, TOutput, TPrincipal, TSource>,
    implementation: ApplicationModelViewImplementation<TInput, TOutput, TPrincipal, TSource>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    const TName extends string,
    TInput,
    TOutput,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
    TSource extends ApplicationQuerySourceBinding | undefined = undefined,
  >(
    name: TName,
    options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  ): PromotedAnalyticalDrizzleTable<TTable, TIdentity> &
    Readonly<Record<TName, ApplicationQueryOperation<TInput, TOutput>>>;
};

export type PromotedAnalyticalDrizzleTable<
  TTable extends AnyPgTable,
  TIdentity = ConventionalTableIdentity<TTable>,
> = TTable & {
  readonly [applicationModelFacet]: DrizzleAnalyticalApplicationModelFacet<TTable, TIdentity>;
} & Omit<
  DrizzleAnalyticalModelDirectMembers<TTable, TIdentity>,
  keyof TTable['_']['columns']
>;

export interface PromoteDrizzleTableOptions<TTable extends AnyPgTable> {
  readonly name?: string;
  readonly database?: string;
  readonly schema?: Readonly<Record<string, unknown>>;
  readonly identity?: readonly (keyof InferSelectModel<TTable> & string)[];
  readonly identityPolicy?: ApplicationScopedScalarIdentityPolicy;
  readonly revision?: (keyof InferSelectModel<TTable> & string) | false;
  readonly runtimeRoles?: readonly string[];
  readonly relationalAccess?: 'global' | 'required';
  readonly relationalAccessPolicy?: ApplicationPostgresRlsPolicy;
  readonly invalidation?: {
    readonly sharedWhen: {
      readonly field: keyof InferSelectModel<TTable> & string;
      readonly equals: JsonValue;
    };
  };
}

export type PromoteAnalyticalDrizzleTableOptions<TTable extends AnyPgTable> = Omit<
  PromoteDrizzleTableOptions<TTable>,
  'database' | 'revision' | 'relationalAccess' | 'relationalAccessPolicy' | 'invalidation'
>;

type NativeModelCommandRegistrar = (
  command: CommandDefinition<object, object, Readonly<Record<string, object>>>,
  options: ApplicationModelCommandOptions<object, object>,
  handler: ApplicationModelCommandHandler<
    object,
    Record<string, never>,
    object,
    object,
    Readonly<Record<string, object>>
  >,
) => ApplicationModelCommandBinding<object, object, object, Record<string, never>>;
export type NativeApplicationModelCommandRegistrar<TTable extends AnyPgTable> = <
  TInput extends object,
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>>,
>(
  command: CommandDefinition<TInput, TOutput, TErrors>,
  options: ApplicationModelCommandOptions<TInput, InferSelectModel<TTable>>,
  handler: ApplicationModelCommandHandler<
    InferSelectModel<TTable>,
    Record<string, never>,
    TInput,
    TOutput,
    TErrors
  >,
) => ApplicationModelCommandBinding<
  TInput,
  TOutput,
  InferSelectModel<TTable>,
  Record<string, never>
>;
type NativeModelBeforeCommitRegistrar = (
  options: ApplicationModelBeforeCommitOptions<object, object>,
  handler: ApplicationModelBeforeCommitHandler<object, object>,
) => void;
type ApplicationModelViewRegistrar = <
  TInput,
  TOutput,
  TPrincipal extends ApplicationQueryPrincipal,
  TSource extends ApplicationQuerySourceBinding | undefined,
>(
  name: string,
  options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  operationKind?: 'query' | 'view',
) => ApplicationQueryOperation<TInput, TOutput>;

const nativeModelCommandRegistrars = new WeakMap<object, NativeModelCommandRegistrar>();
const nativeModelBeforeCommitRegistrars = new WeakMap<object, NativeModelBeforeCommitRegistrar>();
/** Targets whose conventional writes already refuse direct calls because an operation owns them. */
const nativeOperationTargets = new WeakSet<object>();
/** Declared operations by their command (the record's create), for in-process testing runtimes. */
const nativeModelOperationDeclarations = new WeakMap<object, {
  readonly contract: ApplicationModelOperationContract;
  readonly handler: (request: object, context: object) => unknown;
  /** The closed command input: the record identity plus the request. */
  readonly input: Type<object>;
}>();

/** @internal The contract and authored handler of a declared `Model.operation(...)`, by its returned operation. */
export function applicationModelOperationDeclaration(operation: unknown) {
  return operation && (typeof operation === 'object' || typeof operation === 'function') ? nativeModelOperationDeclarations.get(operation) : undefined;
}
type NativeModelLifecycleRegistrar = ApplicationModelLifecycleRegistrar<object, unknown>;
const nativeModelLifecycleRegistrars = new WeakMap<object, NativeModelLifecycleRegistrar>();
type NativeManagedModelRegistrar = ApplicationManagedModelRegistrar<unknown, object>;
const nativeManagedModelRegistrars = new WeakMap<object, NativeManagedModelRegistrar>();
const nativeManagedModelFacets = new WeakMap<object, ApplicationManagedModelFacet<unknown, object, object>>();
const nativeApplicationModelBindings = new WeakMap<object, ApplicationModelBinding<object, object>>();
const nativeApplicationModelDeleteOperations = new WeakMap<object, object>();

/** The promoted model whose `delete` (or `deleteMany`) this value is, or undefined. */
export function applicationModelForDeleteOperation(value: unknown): object | undefined {
  return typeof value === 'function' ? nativeApplicationModelDeleteOperations.get(value) : undefined;
}
const applicationModelViewRegistrars = new WeakMap<object, ApplicationModelViewRegistrar>();
const applicationModelInstalledViews = new WeakMap<object, Map<string, ApplicationModelViewRegistrar>>();
const applicationModelCommandOperationBindings = new WeakMap<object, ApplicationModelCommandBinding>();
/** The contract each model mutation callable was created with: what it passes to the runtime that executes it. */
const applicationModelInvocationContracts = new WeakMap<object, object>();
const applicationModelCommandContractBindings = new WeakMap<
  object,
  ApplicationModelCommandBinding
>();
const applicationModelCommandBindingsById = new Map<
  string,
  ApplicationModelCommandBinding | 'ambiguous'
>();
// An open write transaction owns every model command issued inside it, from
// the authored callback or from any helper it calls. Without this precedence a
// host resolver (workflow task, HTTP request) would send the helper's command
// as a separate durable command that cannot see the open transaction's writes
// and waits on its locks.
installApplicationTransactionOperationRuntimeResolver((ambient) => {
  const effects = currentApplicationManagedEffects();
  if (!effects) return undefined;
  const execute = <TInput, TOutput>(
    operation: ApplicationOperationContract,
    input: TInput,
    invocation?: ApplicationMutationInvocationOptions,
  ): Promise<TOutput> => {
    const options = snapshotApplicationMutationInvocationOptions(invocation);
    if (options?.expectedRevision !== undefined && effects.supportsRevisionPreconditions !== true) throw new Error('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    const binding =
      applicationModelCommandContractBindings.get(operation)
      ?? applicationModelCommandBindingById(operation.id);
    if (!binding) {
      const outer = ambient();
      if (outer) {
        return options === undefined || !outer.executeWithOptions
          ? outer.execute<TInput, TOutput>(operation, input)
          : outer.executeWithOptions<TInput, TOutput>(operation, input, options);
      }
      throw new Error(
        `Application operation ${operation.id} is not a transaction-staged model command.`,
      );
    }
    const route = (messageId: string) => ({
      ...binding.route(input as object, messageId, effects.routingContext),
      ...(options?.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      ...(options?.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }),
    });
    return runApplicationTelemetryBoundary({
      kind: 'operation',
      identity: operation.id,
      definition: operation.id,
      relationship: 'synchronous',
    }, async () => {
      if (effects.invokeAtomic) {
        return effects.invokeAtomic(
          operation,
          input as object,
          route,
        ) as Promise<TOutput>;
      }
      const reference = effects.invoke(operation, input as object, route);
      return stagedApplicationCommandResult<TOutput>(reference);
    });
  };
  return {
    execute,
    executeWithOptions: execute,
    snapshotQuery: <TQueryInput, TValue>(operation: ApplicationOperationContract, input: TQueryInput) => {
      const outer = ambient();
      if (!outer?.snapshotQuery) throw new Error(`Application query ${operation.id} has no runtime inside this transaction.`);
      return outer.snapshotQuery<TQueryInput, TValue>(operation, input);
    },
  };
});
type NativeKubernetesLifecycleRegistrar = ApplicationKubernetesLifecycleRegistrar<object, object>;
const nativeKubernetesLifecycleRegistrars = new WeakMap<object, NativeKubernetesLifecycleRegistrar>();

export function applicationModelCommandBindingForOperation(value: unknown): ApplicationModelCommandBinding | undefined {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? applicationModelCommandOperationBindings.get(value)
    : undefined;
}

/** The command binding behind an operation contract: what a runtime receives when a declared model operation is invoked. */
export function applicationModelCommandBindingForContract(contract: unknown): ApplicationModelCommandBinding | undefined {
  if (typeof contract !== 'object' || contract === null) return undefined;
  const id = Reflect.get(contract, 'id');
  // The callable invokes with the contract it was created with; the decorated copy is what was bound.
  return applicationModelCommandContractBindings.get(contract) ?? (typeof id === 'string' ? applicationModelCommandBindingById(id) : undefined);
}

function bindApplicationModelCommandContract(
  contract: ApplicationOperationContract,
  binding: ApplicationModelCommandBinding,
): void {
  applicationModelCommandContractBindings.set(contract, binding);
  const id = String(contract.id);
  const existing = applicationModelCommandBindingsById.get(id);
  applicationModelCommandBindingsById.set(
    id,
    !existing || existing === binding ? binding : 'ambiguous',
  );
}

function applicationModelCommandBindingById(
  id: ApplicationOperationContract['id'],
): ApplicationModelCommandBinding | undefined {
  const binding = applicationModelCommandBindingsById.get(String(id));
  return binding === 'ambiguous' ? undefined : binding;
}

export function bindNativeApplicationModelBeforeCommit<TInput extends object, TOutput, TValue extends object>(
  operation: ApplicationModelMutationOperation<TInput, TOutput, TValue>,
  registrar: (
    options: ApplicationModelBeforeCommitOptions<TInput, TValue>,
    handler: ApplicationModelBeforeCommitHandler<TValue, TInput>,
  ) => void,
): void {
  nativeModelBeforeCommitRegistrars.set(operation, registrar as unknown as NativeModelBeforeCommitRegistrar);
}

export function nativeApplicationModelBeforeCommitRegistrar<TInput extends object, TOutput, TValue extends object>(
  operation: ApplicationModelMutationOperation<TInput, TOutput, TValue>,
):
  | ((
      options: ApplicationModelBeforeCommitOptions<TInput, TValue>,
      handler: ApplicationModelBeforeCommitHandler<TValue, TInput>,
    ) => void)
  | undefined {
  return nativeModelBeforeCommitRegistrars.get(operation) as unknown as
    | ((
        options: ApplicationModelBeforeCommitOptions<TInput, TValue>,
        handler: ApplicationModelBeforeCommitHandler<TValue, TInput>,
      ) => void)
    | undefined;
}

/** Binds a compiler-created direct operation such as Model.create to its durable command transport. */
export function bindApplicationModelCommandOperation(value: object, binding: ApplicationModelCommandBinding, invocationContract?: ApplicationOperationContract): void {
  requireApplicationCallbackFlatAlias(value);
  applicationModelCommandOperationBindings.set(value, binding);
  const contract = getApplicationOperationContract(value);
  if (contract) bindApplicationModelCommandContract(contract, binding);
  // The callable hands runtimes the contract it was created with, not the decorated copy.
  const invoked = invocationContract ?? applicationModelInvocationContracts.get(value);
  if (invoked && invoked !== contract) applicationModelCommandContractBindings.set(invoked, binding);
}

export function bindNativeKubernetesLifecycle<TSpec extends object, TStatus extends object>(
  resource: PromotedKubernetesResource<TSpec, TStatus>,
  registrar: ApplicationKubernetesLifecycleRegistrar<TSpec, TStatus>,
): void {
  nativeKubernetesLifecycleRegistrars.set(resource, registrar as unknown as NativeKubernetesLifecycleRegistrar);
}

export function nativeKubernetesLifecycleRegistrar<TSpec extends object, TStatus extends object>(
  resource: PromotedKubernetesResource<TSpec, TStatus>,
): ApplicationKubernetesLifecycleRegistrar<TSpec, TStatus> | undefined {
  return nativeKubernetesLifecycleRegistrars.get(resource) as unknown as
    | ApplicationKubernetesLifecycleRegistrar<TSpec, TStatus>
    | undefined;
}

export interface KubernetesApplicationModelFacet<TSpec extends object, TStatus extends object = Record<string, never>>
  extends Omit<CommonApplicationModelFacet<TSpec, string>, 'provider' | 'native' | 'schema' | 'revision'> {
  readonly provider: 'kubernetes';
  readonly native: 'kubernetes-resource';
  readonly schema: { readonly select: RuntimeSchema<TSpec> };
  readonly revision: { readonly field: 'metadata.resourceVersion'; readonly authority: 'kubernetes-resource-version' };
  readonly resource: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly plural: string;
    readonly scope: 'Namespaced' | 'Cluster';
  };
  readonly access?: {
    readonly context: string;
    readonly namespaceLabel: string;
  };
  readonly create?: ApplicationKubernetesCreatePolicy<TSpec>;
  readonly store: ApplicationManagedModelFacet<string, TSpec, TStatus>['store'];
  readonly __status?: TStatus;
}

export interface ApplicationKubernetesCreateRequest<
  TSpec extends object,
  TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
> {
  readonly principal: TPrincipal;
  readonly context: Readonly<Record<string, JsonValue>>;
  readonly input: TSpec;
}

export interface ApplicationKubernetesCreatePlacement {
  readonly namespace?: string;
  readonly name?: string;
  readonly generateName?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
}

export interface ApplicationKubernetesCreatePolicy<
  TSpec extends object,
  TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
> {
  readonly authorize: (request: ApplicationKubernetesCreateRequest<TSpec, TPrincipal>) => boolean | Promise<boolean>;
  readonly place: (request: {
    readonly context: Readonly<Record<string, JsonValue>>;
    readonly input: TSpec;
  }) => ApplicationKubernetesCreatePlacement;
}

export interface ApplicationKubernetesLifecycleRegistrar<TSpec extends object, TStatus extends object> {
  create(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  update(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  delete(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
}

export interface FunctionNativeApplicationKubernetesLifecycleRegistrar<TSpec extends object, TStatus extends object>
  extends ApplicationKubernetesLifecycleRegistrar<TSpec, TStatus> {
  create(
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  create(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  update(
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  update(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  delete(
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
  delete(
    name: string,
    options: ApplicationResourceControllerOptions,
    handler: ApplicationResourceEventHandler<TSpec, TStatus>,
  ): ApplicationResourceControllerBinding;
}

export type PromotedKubernetesResource<
  TSpec extends object,
  TStatus extends object = Record<string, never>,
> = ResourceDefinition<TSpec, TStatus> & {
  readonly $model: KubernetesApplicationModelFacet<TSpec, TStatus>;
  readonly [applicationModelFacet]: KubernetesApplicationModelFacet<TSpec, TStatus>;
  readonly relations: KubernetesApplicationModelFacet<TSpec, TStatus>['relations'];
  readonly store: KubernetesApplicationModelFacet<TSpec, TStatus>['store'];
  ref(): ApplicationModelReferenceSchema<string>;
  index<const TFields extends readonly ApplicationSearchField[]>(
    name: string,
    ...fields: TFields
  ): ApplicationSearchIndexBinding<ApplicationSearchDocument<TFields>>;
  readonly create: ApplicationDecoratedMutationOperation<
    TSpec | ResourceInstanceInput<TSpec> | ResourceObject<TSpec, TStatus>,
    ResourceObject<TSpec, TStatus>
  >;
  readonly on: ResourceDefinition<TSpec, TStatus>['on'] &
    FunctionNativeApplicationKubernetesLifecycleRegistrar<TSpec, TStatus>;
  query<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
  >(
    contract: ApplicationKubernetesModelViewSchemaContract<
      TInputSchema,
      ResourceObject<TSpec, TStatus>,
      TOutputSchema,
      TPrincipal
    >,
    implementation: ApplicationKubernetesModelViewImplementation<
      ApplicationQuerySchemaValue<TInputSchema>,
      ResourceObject<TSpec, TStatus>,
      ApplicationQuerySchemaValue<TOutputSchema>
    >,
  ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
  query<TInput, TOutput, TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal>(
    contract: ApplicationKubernetesModelViewContract<
      TInput,
      ResourceObject<TSpec, TStatus>,
      TOutput,
      TPrincipal
    >,
    implementation: ApplicationKubernetesModelViewImplementation<
      TInput,
      ResourceObject<TSpec, TStatus>,
      TOutput
    >,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<TInput, TOutput, TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal>(
    options: ApplicationKubernetesModelViewOptions<TInput, ResourceObject<TSpec, TStatus>, TOutput, TPrincipal>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    TInputSchema extends ApplicationQuerySchemaSource,
    TOutputSchema extends ApplicationQuerySchemaSource,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
  >(
    contract: ApplicationKubernetesModelViewSchemaContract<
      TInputSchema,
      ResourceObject<TSpec, TStatus>,
      TOutputSchema,
      TPrincipal
    >,
    implementation: ApplicationKubernetesModelViewImplementation<
      ApplicationQuerySchemaValue<TInputSchema>,
      ResourceObject<TSpec, TStatus>,
      ApplicationQuerySchemaValue<TOutputSchema>
    >,
  ): ApplicationQueryOperation<ApplicationQuerySchemaValue<TInputSchema>, ApplicationQuerySchemaValue<TOutputSchema>>;
  view<TInput, TOutput, TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal>(
    contract: ApplicationKubernetesModelViewContract<
      TInput,
      ResourceObject<TSpec, TStatus>,
      TOutput,
      TPrincipal
    >,
    implementation: ApplicationKubernetesModelViewImplementation<
      TInput,
      ResourceObject<TSpec, TStatus>,
      TOutput
    >,
  ): ApplicationQueryOperation<TInput, TOutput>;
  view<
    const TName extends string,
    TInput,
    TOutput,
    TSelf extends PromotedKubernetesResource<TSpec, TStatus> = PromotedKubernetesResource<TSpec, TStatus>,
    TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal,
  >(
    this: TSelf,
    name: TName,
    options: ApplicationKubernetesModelViewOptions<TInput, ResourceObject<TSpec, TStatus>, TOutput, TPrincipal>,
  ): TSelf & Readonly<Record<TName, ApplicationQueryOperation<TInput, TOutput>>>;
};

export type ApplicationModelEventKind = 'create' | 'update' | 'delete';

/**
 * Derives the lifecycle value observed by a model without making callers
 * unpack its underlying Drizzle or Kubernetes generic parameters.
 */
export type ApplicationModelEvent<
  TModel,
  TKind extends ApplicationModelEventKind,
> = TModel extends PromotedKubernetesResource<infer TSpec, infer TStatus>
  ? Parameters<ApplicationResourceEventHandler<TSpec, TStatus>>[0]
  : TModel extends PromotedDrizzleTable<infer TTable, infer TIdentity>
    ? TKind extends 'create'
      ? ApplicationModelCreateEvent<InferSelectModel<TTable>, TIdentity>
      : TKind extends 'update'
        ? ApplicationModelUpdateEvent<InferSelectModel<TTable>, TIdentity>
        : ApplicationModelDeleteEvent<InferSelectModel<TTable>, TIdentity>
    : never;

/** Concise public spelling for reusable model lifecycle handlers. */
export type ModelEvent<
  TModel,
  TKind extends ApplicationModelEventKind,
> = ApplicationModelEvent<TModel, TKind>;

/**
 * Promotes a native Drizzle table without wrapping or proxying it.
 *
 * The returned value is the original table by identity. Convenience members are
 * non-enumerable and installed only when the table does not already own that
 * name. The private symbol facet always exposes the complete API, so valid
 * Drizzle column names such as `create`, `on`, or `$model` remain usable.
 */
export function promoteAnalyticalDrizzleTable<TTable extends AnyPgTable>(
  table: TTable,
  options: PromoteAnalyticalDrizzleTableOptions<TTable> = {},
): PromotedAnalyticalDrizzleTable<TTable> {
  if (!isTable(table)) {
    throw new Error('Archimancy analytical model promotion requires a Drizzle table.');
  }
  const existing = Reflect.get(table, applicationModelFacet) as
    | CommonApplicationModelFacet<unknown, unknown, unknown, unknown>
    | undefined;
  if (existing) {
    if (existing.provider !== 'analytical-database') {
      throw new Error(
        `Drizzle table ${getTableName(table)} is already promoted as ${existing.provider} and cannot change authority kind.`,
      );
    }
    if (
      options.name !== undefined &&
      existing.name !== publicApplicationModelName(options.name, `Drizzle table ${getTableName(table)}`)
    ) {
      throw new Error(`Drizzle table ${getTableName(table)} is already promoted as ${existing.name}.`);
    }
    return table as PromotedAnalyticalDrizzleTable<TTable>;
  }

  const directMemberNames = ['$model', 'schema', 'relations', 'ref', 'query', 'view'] as const;
  const directMemberCollisions = Object.freeze(directMemberNames.filter((member) => member in table));
  const tableConfig = getTableConfig(table);
  if (options.identity !== undefined && (options.identity.length === 0 || new Set(options.identity).size !== options.identity.length)) throw new Error('archimancy-native-identity-fields-invalid');
  const identityFields = resolveIdentityFields(table, options.identity);
  // Validate the complete physical key before the still-retained activation gate.
  const qualifiedTuple = identityFields.length > 1
    ? nativeTupleIdentityForTable(table, options.identity ?? identityFields) : undefined;
  if (qualifiedTuple && (!options.identity || options.identityPolicy)) throw new Error('archimancy-native-tuple-explicit-identity-required');
  if (identityFields.length !== 1) {
    throw new Error(
      `Drizzle table ${getTableName(table)} has composite identity [${identityFields.join(', ')}]. Analytical model promotion requires one canonical identity field.`,
    );
  }
  // Built on first read and memoized: promoting a model builds no validator.
  const selectSchema = deferredValue(() => strictDrizzleJsonRuntimeSchema(
    createSelectSchema(table, drizzleJsonColumnRefinements(table) as never),
    table,
  ) as Type<InferSelectModel<TTable>>);
  const name = publicApplicationModelName(options.name ?? getTableName(table), `Drizzle table ${getTableName(table)}`);
  const identity: ApplicationModelIdentityContract = {
    fields: identityFields,
    encoding: 'scalar',
  };
  const relationships = Object.freeze(normalizeDrizzleModelRelationships(table, options.schema, name));
  const runtimeRoles = normalizedApplicationModelRuntimeRoles(name, options.runtimeRoles);
  const view = ((
    nameOrOptions: string | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
    maybeOptions?:
      | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>
      | ApplicationModelViewImplementation<unknown, unknown, ApplicationQueryPrincipal>,
  ) =>
    typeof nameOrOptions === 'string'
      ? installApplicationModelView(
          table,
          nameOrOptions,
          maybeOptions as ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
        )
      : installFunctionNativeApplicationModelView(
          table,
          nameOrOptions,
          typeof maybeOptions === 'function' ? maybeOptions : undefined,
        )) as DrizzleAnalyticalApplicationModelFacet<TTable>['api']['view'];
  const query = ((
    contract: ApplicationModelQueryContract<unknown, unknown, ApplicationQueryPrincipal>,
    implementation: ApplicationModelQueryImplementation<unknown, unknown, ApplicationQueryPrincipal>,
  ) => installFunctionNativeApplicationModelView(
    table,
    contract,
    implementation,
    'query',
  )) as DrizzleAnalyticalApplicationModelFacet<TTable>['api']['query'];
  const facet: DrizzleAnalyticalApplicationModelFacet<TTable> = Object.freeze({
    apiVersion: 'archimancy.model/v1alpha1',
    kind: 'applicationModelFacet',
    name,
    provider: 'analytical-database',
    native: 'drizzle-table',
    table: {
      name: tableConfig.name,
      ...(tableConfig.schema ? { schema: tableConfig.schema } : {}),
    },
    directMemberCollisions,
    identity,
    schema: deferredRecord({ select: selectSchema }),
    relationships,
    ...(runtimeRoles.length > 0 ? { runtimeRoles } : {}),
    relations: Object.freeze(
      Object.fromEntries(relationships.map((relationship) => [relationship.name, relationship])),
    ),
    capabilities: Object.freeze({
      reads: 'declaredQueries',
      aggregates: 'providerRefinement',
      ingestion: 'projectionOwned',
      checkpoint: 'idempotent',
      rebuild: 'fullReplay',
    }),
    api: Object.freeze({ query, view }),
    ref: deferredValue(() => decorateModelReference(arktypePropertySchema(selectSchema(), identityFields[0] as string), {
      target: name,
      identity,
      integrity: 'soft',
    }) as ApplicationModelReferenceSchema<ConventionalTableIdentity<TTable>>),
  });

  Object.defineProperty(table, applicationModelFacet, {
    value: facet,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  const directMembers: Readonly<Record<string, unknown>> = {
    $model: facet,
    schema: facet.schema,
    relations: facet.relations,
    ref: () => facet.ref(),
    query,
    view,
  };
  for (const [member, value] of Object.entries(directMembers)) {
    if (directMemberCollisions.some((collision) => collision === member)) {
      continue;
    }
    Object.defineProperty(table, member, {
      value,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }
  return table as PromotedAnalyticalDrizzleTable<TTable>;
}

// typecast-boundary: Drizzle symbol metadata and drizzle-arktype output are validated before installing the promoted model facet.
/**
 * Application model values cross JSON boundaries (operation inputs, events,
 * results, generated clients). A Drizzle column whose JS value is a `Date` or a
 * `bigint` has no JSON wire codec yet, so refuse it by name at registration
 * instead of letting schema emission fail with an anonymous ArkType code.
 */
export function assertNativeModelColumnsJsonRepresentable(table: AnyPgTable): void {
  const tableName = getTableName(table);
  for (const column of Object.values(getTableColumns(table))) {
    const sqlType = column.getSQLType();
    if (column.dataType === 'date') {
      throw new Error(`archimancy-native-column-json-unsupported: Native model table ${tableName} column ${column.name} (${sqlType}) uses Drizzle's Date mode, which has no JSON wire representation; declare it with { mode: 'string' }.`);
    }
    if (column.dataType === 'bigint') {
      throw new Error(`archimancy-native-column-json-unsupported: Native model table ${tableName} column ${column.name} (${sqlType}) uses Drizzle's bigint mode, which has no JSON wire representation yet; use { mode: 'number' } only when every value stays within 2^53.`);
    }
  }
}

export function promoteDrizzleTable<TTable extends AnyPgTable, const TKeys extends readonly (keyof InferSelectModel<TTable> & string)[]>(
  table: TTable, options: PromoteDrizzleTableOptions<TTable> & { readonly identity: TKeys },
): PromotedDrizzleTable<TTable, ApplicationTableIdentity<TTable, TKeys>>;
export function promoteDrizzleTable<TTable extends AnyPgTable>(table: TTable, options?: PromoteDrizzleTableOptions<TTable>): PromotedDrizzleTable<TTable>;
export function promoteDrizzleTable<TTable extends AnyPgTable>(
  table: TTable,
  options: PromoteDrizzleTableOptions<TTable> = {},
): PromotedDrizzleTable<TTable> {
  if (!isTable(table)) {
    throw new Error(
      'Archimancy native model promotion requires a Drizzle table. Views, relations, queries, and wrapper objects are not promotable models.',
    );
  }
  const existing = Reflect.get(table, applicationModelFacet) as DrizzleApplicationModelFacet<TTable> | undefined;
  if (existing) {
    assertCompatiblePromotion(existing, table, options);
    return table as PromotedDrizzleTable<TTable>;
  }
  const directMemberNames = [
    '$model',
    'schema',
    'relations',
    'ref',
    'get',
    'find',
    'findPage',
    'count',
    'aggregate',
    'require',
    'edit',
    'insert',
    'create',
    'update',
    'delete',
    'deleteMany',
    'on',
    'events',
    'query',
    'view',
    'managed',
    'operation',
    'store',
  ] as const;
  const directMemberCollisions = Object.freeze(directMemberNames.filter((member) => member in table));

  const tableConfig = getTableConfig(table);
  const identityFields = resolveIdentityFields(table, options.identity);
  // Validate the complete physical key before the still-retained activation gate.
  const qualifiedTuple = identityFields.length > 1
    ? nativeTupleIdentityForTable(table, options.identity ?? identityFields) : undefined;
  if (qualifiedTuple && (!options.identity || options.identityPolicy)) throw new Error('archimancy-native-tuple-explicit-identity-required');
  // Exact complete physical PK and explicit typed tuple selection were validated above.
  const scopedIdentity = options.identityPolicy;
  if (scopedIdentity) {
    const columns = getTableColumns(table);
    const identityColumn = columns[identityFields[0] ?? ''];
    const opaqueColumn = columns[scopedIdentity.opaqueProperty];
    if (scopedIdentity.apiVersion !== 'archimancy.scopedScalarIdentity/v1alpha1'
      || scopedIdentity.kind !== 'trusted-context-opaque'
      || !scopedIdentity.context || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(scopedIdentity.opaqueProperty)
      || scopedIdentity.opaqueProperty === identityFields[0]
      || !identityColumn || identityColumn.dataType !== 'string' || !identityColumn.notNull || !identityColumn.primary
      || !opaqueColumn || opaqueColumn.dataType !== 'string' || !opaqueColumn.notNull) {
      throw new Error(`Drizzle table ${getTableName(table)} scoped scalar identity requires a text scalar primary key, a distinct non-null text opaque property, and a versioned trusted context.`);
    }
  }
  const revisionField = resolveRevisionField(table, options.revision);
  // Every validator below is built on its first read and memoized: promoting a model builds none.
  const jsonColumnRefinements = deferredValue(() => drizzleJsonColumnRefinements(table));
  const selectSchema = deferredValue(() => strictDrizzleJsonRuntimeSchema(
    createSelectSchema(table, jsonColumnRefinements() as never),
    table,
  ) as Type<InferSelectModel<TTable>>);
  const insertSchema = deferredValue(() => {
    const baseInsertSchema = strictDrizzleJsonRuntimeSchema(
      createInsertSchema(table, jsonColumnRefinements() as never),
      table,
    ) as Type<InferInsertModel<TTable>>;
    // A composite operation supplies every key component; non-key SQL defaults remain optional.
    return (qualifiedTuple ? baseInsertSchema.and(arkType(Object.fromEntries(identityFields.map(property =>
      [property, arktypePropertySchema(selectSchema(), property)])))) : baseInsertSchema) as Type<InferInsertModel<TTable>>;
  });
  const updateSchema = deferredValue(() => strictDrizzleJsonRuntimeSchema(
    createUpdateSchema(table, jsonColumnRefinements() as never),
    table,
  ) as Type<Partial<InferInsertModel<TTable>>>);
  const name = publicApplicationModelName(options.name ?? getTableName(table), `Drizzle table ${getTableName(table)}`);
  const columns = getTableColumns(table);
  const tuple = qualifiedTuple;
  const identity: ApplicationModelIdentityContract = { fields: identityFields, encoding: tuple ? 'canonical-tuple-v1' : 'scalar',
    ...(tuple ? { tuple } : {}), ...(scopedIdentity ? { policy: Object.freeze({ ...scopedIdentity }) } : {}) };
  const identityRuntime: NativeIdentityContract = { property: identityFields[0]!, column: columns[identityFields[0]!]!.name, ...(tuple ? { tuple } : {}) };
  const identitySchema = deferredValue(() => tuple
    ? arkType({ '+': 'reject', ...Object.fromEntries(identityFields.map(property => [property, arktypePropertySchema(selectSchema(), property)])) })
    : arktypePropertySchema(selectSchema(), identityFields[0]!));
  const relationships = Object.freeze(normalizeDrizzleModelRelationships(table, options.schema, name));
  const runtimeRoles = normalizedApplicationModelRuntimeRoles(name, options.runtimeRoles);
  const invalidation = normalizedRelationalInvalidation(table, options.invalidation);
  let collisionSafeApi: DrizzleApplicationModelApi<TTable> | undefined;
  const facet: DrizzleApplicationModelFacet<TTable> = Object.freeze({
    apiVersion: 'archimancy.model/v1alpha1',
    kind: 'applicationModelFacet',
    name,
    provider: 'postgres',
    native: 'drizzle-table',
    database: options.database ?? 'default',
    table: {
      name: tableConfig.name,
      ...(tableConfig.schema ? { schema: tableConfig.schema } : {}),
      columns: Object.entries(getTableColumns(table)).map(([property, column]) => ({
        property,
        column: column.name,
        logicalType: column.dataType,
        nullable: !column.notNull,
      })),
    },
    directMemberCollisions,
    get api() {
      if (!collisionSafeApi) {
        throw new Error(`Drizzle model ${name} is not fully promoted yet.`);
      }
      return collisionSafeApi;
    },
    identity,
    ...(revisionField ? { revision: { field: revisionField, authority: 'postgres-row' as const } } : {}),
    schema: deferredRecord({ select: selectSchema, insert: insertSchema, update: updateSchema }),
    relationships,
    ...(runtimeRoles.length > 0 ? { runtimeRoles } : {}),
    ...(options.relationalAccess ? { relationalAccess: options.relationalAccess } : {}),
    ...(options.relationalAccessPolicy ? { relationalAccessPolicy: options.relationalAccessPolicy } : {}),
    ...(invalidation ? { invalidation } : {}),
    relations: Object.freeze(
      Object.fromEntries(relationships.map((relationship) => [relationship.name, relationship])),
    ),
    get on() {
      if (!collisionSafeApi) {
        throw new Error(`Drizzle model ${name} is not fully promoted yet.`);
      }
      return collisionSafeApi.on;
    },
    get events() {
      if (!collisionSafeApi) {
        throw new Error(`Drizzle model ${name} is not fully promoted yet.`);
      }
      return collisionSafeApi.events;
    },
    ref: deferredValue(() => {
      const reference: ApplicationModelReferenceContract = {
        target: name,
        identity,
        integrity: 'soft',
      };
      return decorateModelReference(identitySchema(), reference) as ApplicationModelReferenceSchema<
        ConventionalTableIdentity<TTable>
      >;
    }),
  });

  const identityProperty = identityFields[0];
  if (identityProperty === undefined) throw new Error(`Native model ${name} requires one declared identity property.`);
  const snapshotSchema = deferredValue(() => arkType({
    identity: identitySchema(),
    value: selectSchema(),
    'revision?': 'string',
  }));
  const tombstoneSchema = deferredValue(() => arkType({ identity: identitySchema(), deleted: 'true' }));
  const lifecycleEvents: ApplicationModelLifecycleEvents<
    InferSelectModel<TTable>,
    ConventionalTableIdentity<TTable>
  > = Object.freeze({
    created: event<ApplicationModelCreateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>(`models.${name}.created.v1`, {
      get payload() {
        return arkType({ operation: "'create'", identity: identitySchema(), value: selectSchema(), 'revision?': 'string' }) as unknown as import('@archimancy/sdk').SchemaInput<ApplicationModelCreateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>;
      },
    }),
    updated: event<ApplicationModelUpdateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>(`models.${name}.updated.v1`, {
      get payload() {
        return arkType({ operation: "'update'", identity: identitySchema(), previous: selectSchema(), current: selectSchema(), changed: 'string[]', 'revision?': 'string' }) as unknown as import('@archimancy/sdk').SchemaInput<ApplicationModelUpdateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>;
      },
    }),
    deleted: event<ApplicationModelDeleteEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>(`models.${name}.deleted.v1`, {
      get payload() {
        return arkType({ operation: "'delete'", identity: identitySchema(), previous: selectSchema(), tombstone: { identity: identitySchema(), deleted: 'true' }, 'revision?': 'string' }) as unknown as import('@archimancy/sdk').SchemaInput<ApplicationModelDeleteEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>;
      },
    }),
  });

  const createOperation = applicationModelMutationOperation<
    InferInsertModel<TTable>,
    ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
    InferSelectModel<TTable>
  >(
    {
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: `${name}.create`,
      model: name,
      name: 'create',
      operation: 'create',
      transport: 'command',
    },
    deferredRecord({ input: insertSchema, output: snapshotSchema }),
  );
  const updateOperation = applicationModelMutationOperation<
    ApplicationModelUpdateInput<Partial<InferInsertModel<TTable>>, ConventionalTableIdentity<TTable>>,
    ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
    InferSelectModel<TTable>
  >(
    {
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: `${name}.update`,
      model: name,
      name: 'update',
      operation: 'update',
      transport: 'command',
    },
    deferredRecord({
      input: () => arkType({ identity: identitySchema(), patch: updateSchema() }),
      output: snapshotSchema,
    }),
  );
  const deleteOperation = applicationModelMutationOperation<
    ApplicationModelDeleteInput<ConventionalTableIdentity<TTable>>,
    ApplicationModelDeleteEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>['tombstone'],
    InferSelectModel<TTable>
  >(
    {
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: `${name}.delete`,
      model: name,
      name: 'delete',
      operation: 'delete',
      transport: 'command',
    },
    deferredRecord({
      // `Model.deleteMany` is this same operation with a bounded list of identities.
      input: () => arkType({ identity: identitySchema() }).or(arkType({
        identities: arkType(identitySchema()).array().atLeastLength(1).atMostLength(applicationModelDeleteManyLimit),
      })),
      output: () => tombstoneSchema().or(arkType({ deleted: tombstoneSchema().array() })),
    }),
  );

  const lifecycleRegistrars = {
    create(
      nameOrOptions:
        | string
        | ApplicationStreamProcessOptions
        | ApplicationModelCreateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      optionsOrHandler?:
        | ApplicationStreamProcessOptions
        | ApplicationModelCreateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      maybeHandler?: ApplicationModelCreateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
    ) {
      const {
        name: lifecycleName,
        options: lifecycleOptions,
        handler: lifecycleHandler,
      } = normalizeLifecycleRegistration<
        ApplicationStreamProcessOptions,
        ApplicationModelCreateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >('create', nameOrOptions, optionsOrHandler, maybeHandler);
      const registrar = nativeModelLifecycleRegistrars.get(table);
      if (!registrar)
        throw new Error(
          `Native model ${name} must be registered through app.model(table) before declaring create-event handlers.`,
        );
      // typecast: the registrar is installed for this exact promoted table and its derived select/identity types.
      return registrar.create(
        lifecycleName,
        lifecycleOptions,
        lifecycleHandler as ApplicationModelCreateEventHandler<object, unknown>,
      ) as ApplicationStreamProcessorBinding<
        ApplicationModelCreateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >;
    },
    update(
      nameOrOptions:
        | string
        | ApplicationStreamProcessOptions
        | ApplicationModelUpdateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      optionsOrHandler?:
        | ApplicationStreamProcessOptions
        | ApplicationModelUpdateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      maybeHandler?: ApplicationModelUpdateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
    ) {
      const {
        name: lifecycleName,
        options: lifecycleOptions,
        handler: lifecycleHandler,
      } = normalizeLifecycleRegistration<
        ApplicationStreamProcessOptions,
        ApplicationModelUpdateEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >('update', nameOrOptions, optionsOrHandler, maybeHandler);
      const registrar = nativeModelLifecycleRegistrars.get(table);
      if (!registrar)
        throw new Error(
          `Native model ${name} must be registered through app.model(table) before declaring update-event handlers.`,
        );
      return registrar.update(
        lifecycleName,
        lifecycleOptions,
        lifecycleHandler as ApplicationModelUpdateEventHandler<object, unknown>,
      ) as ApplicationStreamProcessorBinding<
        ApplicationModelUpdateEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >;
    },
    delete(
      nameOrOptions:
        | string
        | ApplicationStreamProcessOptions
        | ApplicationModelDeleteEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      optionsOrHandler?:
        | ApplicationStreamProcessOptions
        | ApplicationModelDeleteEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
      maybeHandler?: ApplicationModelDeleteEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
    ) {
      const {
        name: lifecycleName,
        options: lifecycleOptions,
        handler: lifecycleHandler,
      } = normalizeLifecycleRegistration<
        ApplicationStreamProcessOptions,
        ApplicationModelDeleteEventHandler<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >('delete', nameOrOptions, optionsOrHandler, maybeHandler);
      const registrar = nativeModelLifecycleRegistrars.get(table);
      if (!registrar)
        throw new Error(
          `Native model ${name} must be registered through app.model(table) before declaring delete-event handlers.`,
        );
      return registrar.delete(
        lifecycleName,
        lifecycleOptions,
        lifecycleHandler as ApplicationModelDeleteEventHandler<object, unknown>,
      ) as ApplicationStreamProcessorBinding<
        ApplicationModelDeleteEvent<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
      >;
    },
  };

  const managedModel = <TStatus extends object>(
    managedOptions: ApplicationManagedModelOptions<TStatus>,
  ): ManagedApplicationRelationalModel<
    TTable,
    ConventionalTableIdentity<TTable>,
    TStatus
  > => {
    if (identity.tuple) throw new Error('archimancy-native-tuple-surface-unqualified: managed model');
    const existingManaged = nativeManagedModelFacets.get(table);
    if (existingManaged) {
      if (existingManaged.status !== managedOptions.status) {
        throw new Error(`Managed model ${name} is already configured with a different status schema.`);
      }
      return table as ManagedApplicationRelationalModel<
        TTable,
        ConventionalTableIdentity<TTable>,
        TStatus
      >;
    }
    const registrar = nativeManagedModelRegistrars.get(table);
    if (!registrar) {
      throw new Error(`Native model ${name} must be registered through app.model(table) before calling .managed(...).`);
    }
    const managedFacet = registrar.register(managedOptions) as ApplicationManagedModelFacet<
      ConventionalTableIdentity<TTable>,
      InferSelectModel<TTable>,
      TStatus
    >;
    nativeManagedModelFacets.set(
      table,
      managedFacet as ApplicationManagedModelFacet<unknown, object, object>,
    );
    Object.defineProperties(lifecycleRegistrars, {
      reconcile: {
        value: managedFacet.on.reconcile,
        enumerable: true,
        configurable: true,
        writable: false,
      },
      finalize: {
        value: managedFacet.on.finalize,
        enumerable: true,
        configurable: true,
        writable: false,
      },
    });
    if (!directMemberCollisions.includes('store') && !Object.hasOwn(table, 'store')) {
      Object.defineProperty(table, 'store', {
        value: managedFacet.store,
        enumerable: false,
        configurable: false,
        writable: false,
      });
    }
    return table as ManagedApplicationRelationalModel<
      TTable,
      ConventionalTableIdentity<TTable>,
      TStatus
    >;
  };

  const viewModel = (
    nameOrOptions: string | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
    maybeOptions?:
      | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>
      | ApplicationModelViewImplementation<unknown, unknown, ApplicationQueryPrincipal>,
  ) =>
    typeof nameOrOptions === 'string'
      ? installApplicationModelView(
          table,
          nameOrOptions,
          maybeOptions as ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
        )
      : installFunctionNativeApplicationModelView(
          table,
          nameOrOptions,
          typeof maybeOptions === 'function' ? maybeOptions : undefined,
        );
  const queryModel = (
    contract: ApplicationModelQueryContract<unknown, unknown, ApplicationQueryPrincipal>,
    implementation: ApplicationModelQueryImplementation<unknown, unknown, ApplicationQueryPrincipal>,
  ) => installFunctionNativeApplicationModelView(
    table,
    contract,
    implementation,
    'query',
  );
  const snapshotModel = (
    value: ApplicationModelObject<object, object>,
  ): ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>> => {
    const spec = value.spec;
    // The identity schema is derived from this exact table. Participant references
    // are string-encoded transport keys, not the logical column's runtime value.
    return {
      identity: identitySchema().assert(nativeIdentityFromRow(identityRuntime, spec)) as ConventionalTableIdentity<TTable>,
      value: spec as InferSelectModel<TTable>,
      ...(value.revision ? { revision: value.revision } : {}),
    };
  };
  const getModel = async (
    identityValue: ConventionalTableIdentity<TTable>,
  ): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>> | undefined> => {
    const value = await getApplicationNativeModelObject(name, withNativeIdentitySubject(name, 'get', () => encodeNativeIdentity(identityRuntime, identityValue)));
    return value ? snapshotModel(value) : undefined;
  };
  const findModel = async (findOptions: {
    readonly where?: Partial<InferSelectModel<TTable>>;
    readonly limit: number;
  }): Promise<readonly ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>[]> => {
    const page = await findApplicationNativeModelObjects(name, {
      ...(findOptions.where ? { where: findOptions.where } : {}),
      limit: findOptions.limit,
    });
    return page.items.map(snapshotModel);
  };
  const findPageModel = async (
    findOptions: ApplicationModelFindPageOptions<InferSelectModel<TTable>>,
  ): Promise<ApplicationModelFindPage<ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>>> => {
    const page = await findPageApplicationNativeModelObjects(name, findOptions);
    return { items: page.items.map(snapshotModel),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
  };
  const countModel = async (
    countOptions?: ApplicationModelCountOptions<InferSelectModel<TTable>>,
  ): Promise<number> => countApplicationNativeModelObjects(name, countOptions);
  const aggregateModel = async <
    const TGroupBy extends keyof InferSelectModel<TTable> & string = never,
    const TSum extends ApplicationModelNumericProperty<InferSelectModel<TTable>> = never,
  >(
    aggregateOptions?: ApplicationModelAggregateOptions<InferSelectModel<TTable>, TGroupBy, TSum>,
  ): Promise<readonly ApplicationModelAggregateGroup<InferSelectModel<TTable>, TGroupBy, TSum>[]> =>
    // typecast: database aggregate groups are validated against this table's declared columns.
    aggregateApplicationNativeModelObjects(
      name,
      aggregateOptions as ApplicationModelAggregateOptions<object, string, string> | undefined,
    ) as Promise<readonly ApplicationModelAggregateGroup<InferSelectModel<TTable>, TGroupBy, TSum>[]>;
  const requireModel = async (
    identityValue: ConventionalTableIdentity<TTable>,
  ): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>> => {
    const value = await requireApplicationNativeModelObject<
      InferSelectModel<TTable>,
      ConventionalTableIdentity<TTable>
    >(name, withNativeIdentitySubject(name, 'require', () => encodeNativeIdentity(identityRuntime, identityValue)));
    return snapshotModel(value);
  };
  const editModel = <TResult>(
    identityValue: ConventionalTableIdentity<TTable>,
    handler: (
      target: ApplicationModelEditTarget<
          InferSelectModel<TTable>,
          ConventionalTableIdentity<TTable>
        >,
      context: ApplicationNativeModelEditContext,
    ) => TResult | Promise<TResult>,
    options?: { readonly recordingTime?: 'database'; readonly idempotencyKey?: string },
  ): Promise<TResult> => {
    if (scopedIdentity) throw new Error(`Native model ${name} scoped scalar identity requires generated update rather than direct participant edit.`);
    return editApplicationNativeModelObject(name, identityValue, handler, withNativeIdentitySubject(name, 'edit', () => encodeNativeIdentity(identityRuntime, identityValue)), false, options);
  };
  const insertModel = (
    value: InferInsertModel<TTable>,
  ): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>> => {
    if (scopedIdentity) throw new Error(`Native model ${name} scoped scalar identity requires generated create rather than direct participant insert.`);
    const logical = tuple
      ? withNativeIdentitySubject(name, 'create', () => nativeIdentityFromRow(identityRuntime, value)) as ConventionalTableIdentity<TTable>
      : undefined;
    return insertApplicationNativeModelObject<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>(
      name,
      value as InferSelectModel<TTable>,
      logical,
      logical === undefined ? undefined : withNativeIdentitySubject(name, 'create', () => encodeNativeIdentity(identityRuntime, logical)),
    ).then(snapshot => tuple ? ({ ...snapshot, identity: identitySchema().assert(nativeIdentityFromRow(identityRuntime, snapshot.value)) as ConventionalTableIdentity<TTable> }) : snapshot);
  };
  bindApplicationNativeModelMethod(
    getModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'get',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    findModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'find',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    findPageModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'findPage',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    countModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'count',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    aggregateModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'aggregate',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    requireModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'require',
      access: 'read',
    },
  );
  bindApplicationNativeModelMethod(
    editModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'edit',
      access: 'write',
    },
  );
  bindApplicationNativeModelMethod(
    insertModel as (...args: never[]) => unknown,
    {
      kind: 'applicationNativeModelMethod',
      model: table,
      modelName: name,
      method: 'insert',
      access: 'write',
    },
  );
  const operationModel = (
    operationName: string,
    operationOptions: ApplicationModelOperationOptions<AnyPgTable, Type<object>, string>,
    handler: (...args: never[]) => unknown,
  ) => {
    const label = `${name}.${typeof operationName === 'string' ? operationName : '<invalid>'}`;
    if (typeof operationName !== 'string' || !/^[a-z][A-Za-z0-9-]{0,62}$/u.test(operationName)) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_NAME_INVALID: ${label} needs a lower camel or kebab operation name.`);
    }
    if (typeof handler !== 'function') throw new Error(`ARCHIMANCY_MODEL_OPERATION_HANDLER_REQUIRED: ${label} needs a handler.`);
    if (tuple || scopedIdentity || identityFields.length !== 1) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_TARGET_IDENTITY_INVALID: ${label} targets a model with one scalar identity.`);
    }
    const recordTable = operationOptions?.record;
    if (!recordTable || recordTable === (table as unknown)) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECORD_REQUIRED: ${label} needs a separate record model; its create is the operation.`);
    }
    const recordFacet = Reflect.get(recordTable, applicationModelFacet) as DrizzleApplicationModelFacet<AnyPgTable> | undefined;
    if (!recordFacet || recordFacet.provider !== 'postgres') {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECORD_REQUIRED: ${label} record must be a promoted relational model of the same application.`);
    }
    const recordIdentity = recordFacet.identity.fields[0];
    if (!recordIdentity || recordFacet.identity.fields.length !== 1 || recordFacet.identity.policy) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECORD_IDENTITY_INVALID: ${label} record ${recordFacet.name} needs one scalar identity.`);
    }
    const recordProperties = new Set(recordFacet.table.columns.map(column => column.property));
    const input = applicationModelOperationInputProperties(label, operationOptions.input);
    for (const property of input) {
      if (property === recordIdentity || !recordProperties.has(property)) {
        throw new Error(`ARCHIMANCY_MODEL_OPERATION_INPUT_UNRECORDED: ${label} request property ${property} must be a non-identity column of ${recordFacet.name}.`);
      }
    }
    const requestDigestOption = operationOptions.requestDigest;
    let requestDigestConfig: import('./application-model-operations.js').ApplicationModelOperationRequestDigestConfig | undefined;
    if (requestDigestOption !== undefined && requestDigestOption !== false && requestDigestOption !== 'prefixed') {
      if (requestDigestOption === 'hex') {
        requestDigestConfig = Object.freeze({ format: 'hex' });
      } else if (typeof requestDigestOption === 'object' && requestDigestOption !== null && !Array.isArray(requestDigestOption)) {
        const format = requestDigestOption.format ?? 'prefixed';
        if (format !== 'prefixed' && format !== 'hex') {
          throw new Error(`ARCHIMANCY_MODEL_OPERATION_DIGEST_INVALID: ${label} requestDigest.format must be 'prefixed' or 'hex'.`);
        }
        const payload = requestDigestOption.payload;
        if (payload !== undefined && payload !== 'operation-and-request' && payload !== 'request') {
          if (typeof payload !== 'object' || payload === null || Array.isArray(payload)
            || typeof payload.tagField !== 'string' || !payload.tagField.trim()
            || typeof payload.tagValue !== 'string' || !payload.tagValue.trim()
            || (payload.mode !== undefined && payload.mode !== 'envelope' && payload.mode !== 'spread')) {
            throw new Error(`ARCHIMANCY_MODEL_OPERATION_DIGEST_INVALID: ${label} requestDigest.payload must be 'operation-and-request', 'request', or { tagField, tagValue, mode?: 'envelope' | 'spread' }.`);
          }
          requestDigestConfig = Object.freeze({
            format,
            payload: Object.freeze({
              tagField: payload.tagField,
              tagValue: payload.tagValue,
              ...(payload.mode !== undefined ? { mode: payload.mode } : {}),
            }),
          });
        } else {
          requestDigestConfig = Object.freeze({
            format,
            ...(payload !== undefined ? { payload } : {}),
          });
        }
      } else {
        throw new Error(`ARCHIMANCY_MODEL_OPERATION_DIGEST_INVALID: ${label} requestDigest must be false, 'prefixed', 'hex', or a configuration object.`);
      }
    }
    const recordDeclarationOptions = Reflect.get(
      recordTable,
      Symbol.for('archimancy.relationalModelDeclarationOptions'),
    ) as Readonly<{ readonly operationReceiptPayloadField?: string }> | undefined;
    const optInPayloadProperty = recordDeclarationOptions?.operationReceiptPayloadField;
    const stamps: Record<string, string> = Object.fromEntries(Object.entries(applicationModelOperationStampProperties)
      .filter(([key, property]) =>
        !(key === 'requestDigest' && requestDigestOption === false)
        && recordProperties.has(property)
        && !input.includes(property)));
    if (
      typeof optInPayloadProperty === 'string'
      && recordProperties.has(optInPayloadProperty)
      && !input.includes(optInPayloadProperty)
    ) {
      stamps.payload = optInPayloadProperty;
    }
    const fence = operationOptions.fence === undefined ? undefined : operationOptions.fence.split('.');
    if (fence && (fence.some(segment => !segment) || !input.includes(fence[0] ?? ''))) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_FENCE_INVALID: ${label} fence ${JSON.stringify(operationOptions.fence)} must name a request path.`);
    }
    if (fence && !facet.table.columns.some(column => column.property === 'generation' && column.logicalType === 'number')) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_FENCE_INVALID: ${label} is fenced, so ${name} needs an integer generation column.`);
    }
    const declared = [...(operationOptions.rejections ?? [])];
    for (const code of declared) {
      if (typeof code !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/u.test(code) || code === 'rejected'
        || (applicationModelOperationFenceRejections as readonly string[]).includes(code)) {
        throw new Error(`ARCHIMANCY_MODEL_OPERATION_REJECTION_INVALID: ${label} rejection ${JSON.stringify(code)} must be a kebab-case code that is not reserved.`);
      }
    }
    if (new Set(declared).size !== declared.length) throw new Error(`ARCHIMANCY_MODEL_OPERATION_REJECTION_INVALID: ${label} declares a rejection twice.`);
    const contract: ApplicationModelOperationContract = Object.freeze({
      apiVersion: 'archimancy.modelOperation/v1',
      name: operationName,
      model: name,
      modelIdentity: identityFields[0] as string,
      record: recordFacet.name,
      recordIdentity,
      input,
      rejections: Object.freeze([...declared, ...(fence ? applicationModelOperationFenceRejections : [])]),
      ...(fence ? { fence: Object.freeze(fence) } : {}),
      stamps: Object.freeze(stamps),
      ...(requestDigestConfig ? { requestDigest: requestDigestConfig } : {}),
    });
    if (!instrumentedApplicationCallbackSource(handler)) {
      // Uncompiled callers (tests, scripts): take the source from this call site now,
      // while the authored `.operation(...)` call is still on the stack.
      prepareApplicationModelOperationCallback(handler, serializeApplicationCallback({
        registrar: 'operation', argumentIndex: 2, property: 'handler',
        label: `Model ${label} operation handler`, callback: handler, allowDeferredResolution: false,
      }));
    }
    // The request schema is composed on first read, like every other contract schema.
    const operationCommandInput = deferredValue(() => applicationModelOperationCommandInput(recordFacet, operationOptions.input));
    const { input: _input, record: _record, rejections: _rejections, fence: _fence, requestDigest: _requestDigest, transaction, ...commandOptions } = operationOptions;
    const recordApi = recordFacet.api;
    recordApi.create.beforeCommit({
      history: true,
      ...commandOptions,
      transaction: {
        ...transaction,
        models: [table as unknown as ApplicationModelTransactionParticipant, ...(transaction?.models ?? [])],
        history: transaction?.history ?? [table as unknown as ApplicationModelTransactionParticipant],
      },
      __modelOperation: contract,
      __modelOperationInput: operationOptions.input,
    } as never, handler as never);
    recordApi.update.beforeCommit({}, applicationModelOperationWriteRefusal(recordFacet.name, 'update', label));
    recordApi.delete.beforeCommit({}, applicationModelOperationWriteRefusal(recordFacet.name, 'delete', label));
    if (!nativeOperationTargets.has(createOperation)) {
      nativeOperationTargets.add(createOperation);
      createOperation.beforeCommit({}, applicationModelOperationWriteRefusal(name, 'create', label));
      updateOperation.beforeCommit({}, applicationModelOperationWriteRefusal(name, 'update', label));
      deleteOperation.beforeCommit({}, applicationModelOperationWriteRefusal(name, 'delete', label));
    }
    nativeModelOperationDeclarations.set(recordApi.create, Object.freeze({
      contract,
      get input() { return operationCommandInput(); },
      // typecast: the authored handler takes (request, operation context), as the runner invokes it.
      handler: handler as unknown as (request: object, context: object) => unknown,
    }));
    return recordApi.create;
  };
  // Model.delete and Model.deleteMany (one operation) name their model, so a feed page or agent tool that calls
  // them binds the model's delete command.
  nativeApplicationModelDeleteOperations.set(deleteOperation, table);
  // typecast-boundary: every member is derived from this exact table; the
  // private object-returning installers regain their generic public surface at
  // this single collision-safe API boundary.
  collisionSafeApi = Object.freeze({
    get: getModel,
    find: findModel,
    findPage: findPageModel,
    count: countModel,
    aggregate: aggregateModel,
    require: requireModel,
    edit: editModel,
    insert: insertModel,
    create: createOperation,
    update: updateOperation,
    delete: deleteOperation,
    // typecast: the same delete operation, typed for its bounded-list input.
    deleteMany: deleteOperation as unknown as DrizzleApplicationModelApi<TTable>['deleteMany'],
    on: lifecycleRegistrars,
    events: lifecycleEvents,
    query: queryModel,
    view: viewModel,
    managed: managedModel,
    operation: operationModel,
  }) as unknown as DrizzleApplicationModelApi<TTable>;

  Object.defineProperty(table, applicationModelFacet, {
    value: facet,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  const directMembers: Readonly<Record<string, unknown>> = {
    $model: facet,
    schema: facet.schema,
    relations: facet.relations,
    ref: () => facet.ref(),
    get: collisionSafeApi.get,
    find: collisionSafeApi.find,
    findPage: collisionSafeApi.findPage,
    count: collisionSafeApi.count,
    aggregate: collisionSafeApi.aggregate,
    require: collisionSafeApi.require,
    edit: collisionSafeApi.edit,
    insert: collisionSafeApi.insert,
    create: collisionSafeApi.create,
    update: collisionSafeApi.update,
    delete: collisionSafeApi.delete,
    deleteMany: collisionSafeApi.deleteMany,
    on: collisionSafeApi.on,
    events: collisionSafeApi.events,
    query: collisionSafeApi.query,
    view: collisionSafeApi.view,
    managed: collisionSafeApi.managed,
    operation: collisionSafeApi.operation,
  };
  for (const [member, value] of Object.entries(directMembers)) {
    if (directMemberCollisions.some((collision) => collision === member)) continue;
    Object.defineProperty(table, member, {
      value,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }
  return table as PromotedDrizzleTable<TTable>;
}

function applicationModelMutationOperation<TInput extends object, TOutput, TValue extends object>(
  contract: Parameters<typeof createApplicationMutationOperation>[0],
  schemas?: {
    readonly input: unknown;
    readonly output: unknown;
  },
): ApplicationModelMutationOperation<TInput, TOutput, TValue> {
  const operation = createApplicationMutationOperation<TInput, TOutput, TValue>(
    contract,
    undefined,
    schemas,
  ) as unknown as ApplicationModelMutationOperation<TInput, TOutput, TValue>;
  applicationModelInvocationContracts.set(operation, contract);
  Object.defineProperty(operation, 'beforeCommit', {
    value: (
      options: ApplicationModelBeforeCommitOptions<TInput, TValue>,
      handler: ApplicationModelBeforeCommitHandler<TValue, TInput>,
    ) => {
      const registrar = nativeApplicationModelBeforeCommitRegistrar(operation);
      if (!registrar) {
        throw new Error(
          `Application model ${contract.model}.${contract.name}.beforeCommit(...) requires a model registered through app.model(...).`,
        );
      }
      registrar(options, handler);
      return operation;
    },
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return operation;
}

export function bindNativeApplicationModelCommands<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  registrar: NativeApplicationModelCommandRegistrar<TTable>,
): void {
  // typecast: the compiler-owned generic registrar is erased only in this
  // private model-identity registry; it is never exposed on the model object.
  nativeModelCommandRegistrars.set(model, registrar as unknown as NativeModelCommandRegistrar);
}

export function nativeApplicationModelCommandRegistrar<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
): NativeApplicationModelCommandRegistrar<TTable> | undefined {
  // typecast: table identity guarantees the erased registrar was installed for this promoted row schema.
  return nativeModelCommandRegistrars.get(model) as
    | NativeApplicationModelCommandRegistrar<TTable>
    | undefined;
}

export function bindNativeApplicationModelLifecycle<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  registrar: ApplicationModelLifecycleRegistrar<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>,
): void {
  nativeModelLifecycleRegistrars.set(model, registrar as NativeModelLifecycleRegistrar);
}

export function bindNativeApplicationManagedModel<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  registrar: ApplicationManagedModelRegistrar<
    ConventionalTableIdentity<TTable>,
    InferSelectModel<TTable>
  >,
): void {
  // One Drizzle table object is replayed through preview and materialization
  // scopes. The scope-owned registrar is authoritative; managed declaration
  // state must therefore be rebuilt rather than leaking between graph passes.
  nativeManagedModelFacets.delete(model);
  nativeManagedModelRegistrars.set(model, registrar as NativeManagedModelRegistrar);
}

export function nativeApplicationManagedModelRegistrar<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
): ApplicationManagedModelRegistrar<
  ConventionalTableIdentity<TTable>,
  InferSelectModel<TTable>
> | undefined {
  return nativeManagedModelRegistrars.get(model) as ApplicationManagedModelRegistrar<
    ConventionalTableIdentity<TTable>,
    InferSelectModel<TTable>
  > | undefined;
}

export function nativeApplicationModelLifecycleRegistrar<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
): ApplicationModelLifecycleRegistrar<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>> | undefined {
  return nativeModelLifecycleRegistrars.get(model) as
    | ApplicationModelLifecycleRegistrar<InferSelectModel<TTable>, ConventionalTableIdentity<TTable>>
    | undefined;
}

/** Internal bridge used when a promoted Drizzle model participates in another model action's transaction. */
export function bindNativeApplicationModelBinding(
  model: object,
  binding: ApplicationModelBinding<object, object>,
): void {
  nativeApplicationModelBindings.set(model, binding);
}

function normalizeLifecycleRegistration<TOptions extends object, THandler extends (...args: never[]) => unknown>(
  lifecycle: 'create' | 'update' | 'delete',
  nameOrOptions: string | TOptions | THandler,
  optionsOrHandler?: TOptions | THandler,
  maybeHandler?: THandler,
): { readonly name: string; readonly options: TOptions; readonly handler: THandler } {
  if (typeof nameOrOptions === 'function') {
    return normalizedInferredLifecycleRegistration(
      lifecycle,
      {} as TOptions,
      nameOrOptions,
    );
  }
  if (typeof nameOrOptions === 'string') {
    if (
      typeof maybeHandler !== 'function'
      || !optionsOrHandler
      || typeof optionsOrHandler !== 'object'
    ) {
      throw new Error(`Model.on.${lifecycle}(name, options, handler) requires deployment options and a handler.`);
    }
    return { name: nameOrOptions, options: optionsOrHandler, handler: maybeHandler };
  }
  if (typeof optionsOrHandler !== 'function') {
    throw new Error(`Model.on.${lifecycle}(options, handler) requires a named handler function.`);
  }
  return normalizedInferredLifecycleRegistration(
    lifecycle,
    nameOrOptions,
    optionsOrHandler,
  );
}

function normalizedInferredLifecycleRegistration<
  TOptions extends object,
  THandler extends (...args: never[]) => unknown,
>(
  lifecycle: 'create' | 'update' | 'delete',
  options: TOptions,
  handler: THandler,
): { readonly name: string; readonly options: TOptions; readonly handler: THandler } {
  const authoredName = handler.name.trim();
  if (!authoredName) {
    // The handler's name is the processor's identity, so it must not depend on
    // where in the module the handler happens to be registered.
    const example = { create: 'processCreated', update: 'processUpdated', delete: 'processDeleted' }[lifecycle];
    throw new Error(
      `Model.on.${lifecycle}(...) needs a named handler: the handler's name is the processor's stable identity ` +
        `(\`<name>-${lifecycle}\`). Declare it with a name and pass it, for example ` +
        `\`async function ${example}(event) { ... }\` then \`Model.on.${lifecycle}(${example})\`, ` +
        `or name the processor explicitly with \`Model.on.${lifecycle}('<name>', {}, handler)\`.`,
    );
  }
  const normalizedName = authoredName
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!normalizedName) {
    throw new Error(
      `Model.on.${lifecycle}(options, handler) could not derive a valid identity from handler ${JSON.stringify(authoredName)}.`,
    );
  }
  return {
    name: `${normalizedName}-${lifecycle}`,
    options,
    handler,
  };
}

export function nativeApplicationModelBindingFor(model: object): ApplicationModelBinding<object, object> | undefined {
  return nativeApplicationModelBindings.get(model);
}

export function bindApplicationModelViews(model: object, registrar: ApplicationModelViewRegistrar): void {
  applicationModelViewRegistrars.set(model, registrar);
}

export function applicationModelViewRegistrar(model: object): ApplicationModelViewRegistrar | undefined {
  return applicationModelViewRegistrars.get(model);
}

export interface PromoteKubernetesResourceOptions<TSpec extends object = object> {
  readonly name?: string;
  /**
   * Declares a provider-enforced namespace boundary. The model context reads the
   * Namespace and compares this label with the admitted trusted-context value.
   */
  readonly access?: { readonly context: string; readonly namespaceLabel: string };
  readonly create?: ApplicationKubernetesCreatePolicy<TSpec>;
}

// typecast-boundary: the resource definition owns the spec/status generics installed in its immutable common model facet.
export function promoteKubernetesResource<TSpec extends object, TStatus extends object>(
  resource: ResourceDefinition<TSpec, TStatus>,
  nameOrOptions: string | PromoteKubernetesResourceOptions<TSpec> = resource.kind,
): PromotedKubernetesResource<TSpec, TStatus> {
  const options = typeof nameOrOptions === 'string' ? { name: nameOrOptions } : nameOrOptions;
  const name = publicApplicationModelName(
    options.name ?? resource.kind,
    `Kubernetes resource ${resource.apiVersion}/${resource.kind}`,
  );
  const existing = Reflect.get(resource, applicationModelFacet) as
    | KubernetesApplicationModelFacet<TSpec, TStatus>
    | undefined;
  if (existing) {
    if (existing.name !== name || JSON.stringify(existing.access) !== JSON.stringify(options.access)) {
      throw new Error(
        `Kubernetes resource ${resource.apiVersion}/${resource.kind} is already promoted as model ${existing.name}.`,
      );
    }
    return resource as PromotedKubernetesResource<TSpec, TStatus>;
  }
  if ('$model' in resource) {
    throw new Error(`Kubernetes resource ${resource.apiVersion}/${resource.kind} already exposes a $model property.`);
  }
  for (const directFacet of ['relations', 'ref'] as const) {
    if (directFacet in resource) {
      throw new Error(
        `Kubernetes resource ${resource.apiVersion}/${resource.kind} cannot expose direct model ${directFacet} because it already has that property. Use getApplicationModelFacet(...) as the collision-safe advanced path.`,
      );
    }
  }
  const identity: ApplicationModelIdentityContract = { fields: ['metadata.name'], encoding: 'scalar' };
  const relationships = Object.freeze(modelRelationshipsFromRuntimeSchema(resource.spec, name));
  const facet: KubernetesApplicationModelFacet<TSpec, TStatus> = Object.freeze({
    apiVersion: 'archimancy.model/v1alpha1',
    kind: 'applicationModelFacet',
    name,
    provider: 'kubernetes',
    native: 'kubernetes-resource',
    identity,
    revision: { field: 'metadata.resourceVersion' as const, authority: 'kubernetes-resource-version' as const },
    schema: Object.freeze({ select: resource.spec }),
    relationships,
    relations: Object.freeze(
      Object.fromEntries(relationships.map((relationship) => [relationship.name, relationship])),
    ),
    resource: { apiVersion: resource.apiVersion, kind: resource.kind, plural: resource.plural, scope: resource.scope },
    store: managedModelStoreRequirement(name),
    ...(options.access ? { access: Object.freeze({ ...options.access }) } : {}),
    ...(options.create ? { create: options.create } : {}),
    ref() {
      return decorateModelReference(arkType('string'), { target: name, identity, integrity: 'reconcile-checked' });
    },
  });
  Object.defineProperties(resource, {
    [applicationModelFacet]: { value: facet, enumerable: false, configurable: false, writable: false },
    $model: { value: facet, enumerable: false, configurable: false, writable: false },
    relations: { value: facet.relations, enumerable: false, configurable: false, writable: false },
    store: { value: facet.store, enumerable: false, configurable: false, writable: false },
    ref: { value: () => facet.ref(), enumerable: false, configurable: false, writable: false },
    query: {
      value: (
        contract: ApplicationKubernetesModelViewContract<unknown, object, unknown, ApplicationQueryPrincipal>,
        implementation: ApplicationKubernetesModelViewImplementation<unknown, object, unknown>,
      ) => installFunctionNativeApplicationModelView(
        resource,
        contract,
        implementation,
        'query',
      ),
      enumerable: false,
      configurable: false,
      writable: false,
    },
    view: {
      value: (
        nameOrOptions: string | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
        maybeOptions?:
          | ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>
          | ApplicationModelViewImplementation<unknown, unknown, ApplicationQueryPrincipal>,
      ) =>
        typeof nameOrOptions === 'string'
          ? installApplicationModelView(
              resource,
              nameOrOptions,
              maybeOptions as ApplicationModelViewOptions<unknown, unknown, ApplicationQueryPrincipal>,
            )
          : installFunctionNativeApplicationModelView(
              resource,
              nameOrOptions,
              typeof maybeOptions === 'function' ? maybeOptions : undefined,
            ),
      enumerable: false,
      configurable: false,
      writable: false,
    },
  });
  installPromotedKubernetesLifecycleMethods(resource, name);
  decorateApplicationMutationOperation(resource.create, {
    apiVersion: 'archimancy.operation/v1alpha1',
    kind: 'applicationOperation',
    id: `${name}.create`,
    model: name,
    name: 'create',
    operation: 'create',
    transport: 'command',
  });
  return resource as PromotedKubernetesResource<TSpec, TStatus>;
}

function installPromotedKubernetesLifecycleMethods<TSpec extends object, TStatus extends object>(
  resource: ResourceDefinition<TSpec, TStatus>,
  modelName: string,
): void {
  const eventSources = resource.on as ResourceDefinition<TSpec, TStatus>['on'] & Record<string, unknown>;
  for (const lifecycle of ['create', 'update', 'delete'] as const) {
    const sdkRegister = Reflect.get(eventSources, lifecycle);
    if (typeof sdkRegister !== 'function')
      throw new Error(`Kubernetes model ${modelName} has no SDK ${lifecycle} lifecycle registrar.`);
    Object.defineProperty(eventSources, lifecycle, {
      value: (
        handlerNameOrOptions: ApplicationResourceEventHandler<TSpec, TStatus> | ApplicationResourceControllerOptions | string,
        optionsOrHandler?: ApplicationResourceControllerOptions | ApplicationResourceEventHandler<TSpec, TStatus>,
        maybeHandler?: ApplicationResourceEventHandler<TSpec, TStatus>,
      ) => {
        if (typeof handlerNameOrOptions === 'object') {
          const normalized = normalizeLifecycleRegistration(
            lifecycle,
            handlerNameOrOptions,
            optionsOrHandler as ApplicationResourceEventHandler<TSpec, TStatus>,
          );
          const registrar = nativeKubernetesLifecycleRegistrars.get(resource);
          if (!registrar)
            throw new Error(
              `Kubernetes model ${modelName} must be registered through app.crd(...) before declaring direct lifecycle handlers.`,
            );
          return registrar[lifecycle](
            normalized.name,
            normalized.options,
            normalized.handler as unknown as ApplicationResourceEventHandler<object, object>,
          );
        }
        const handlerOrName = handlerNameOrOptions;
        if (typeof handlerOrName !== 'string') return sdkRegister(handlerOrName);
        if (typeof optionsOrHandler !== 'object' || typeof maybeHandler !== 'function') {
          throw new Error(
            `Kubernetes model ${modelName}.on.${lifecycle}(name, options, handler) requires a lifecycle name, deployment options, and handler.`,
          );
        }
        const registrar = nativeKubernetesLifecycleRegistrars.get(resource);
        if (!registrar)
          throw new Error(
            `Kubernetes model ${modelName} must be registered through app.crd(...) before declaring direct lifecycle handlers.`,
          );
        return registrar[lifecycle](
          handlerOrName,
          optionsOrHandler,
          maybeHandler as unknown as ApplicationResourceEventHandler<object, object>,
        );
      },
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
}

function installApplicationModelView<
  TInput,
  TOutput,
  TPrincipal extends ApplicationQueryPrincipal,
  TSource extends ApplicationQuerySourceBinding | undefined,
>(
  model: object,
  name: string,
  options: ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
  operationKind: 'query' | 'view' = 'view',
): object {
  const registrar = applicationModelViewRegistrars.get(model);
  const installed = applicationModelInstalledViews.get(model);
  if (name in model) {
    const previousRegistrar = installed?.get(name);
    if (!previousRegistrar || previousRegistrar === registrar) {
      throw new Error(`Application model view ${name} cannot replace an existing model member.`);
    }
  }
  if (!registrar)
    throw new Error(
      'Application model views must be declared on a model registered through app.model(...) or app.crd(...).',
    );
  const operation = registrar(name, options, operationKind);
  Object.defineProperty(model, name, { value: operation, enumerable: false, configurable: true, writable: false });
  if (installed) {
    installed.set(name, registrar);
  } else {
    applicationModelInstalledViews.set(model, new Map([[name, registrar]]));
  }
  return model;
}

function installFunctionNativeApplicationModelView<
  TInput,
  TOutput,
  TPrincipal extends ApplicationQueryPrincipal,
  TSource extends ApplicationQuerySourceBinding | undefined,
>(
  model: object,
  contract:
    | ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>
    | ApplicationModelViewContract<TInput, TOutput, TPrincipal, TSource>
    | ApplicationKubernetesModelViewContract<TInput, object, TOutput, TPrincipal>,
  implementation?:
    | ApplicationModelViewImplementation<TInput, TOutput, TPrincipal, TSource>
    | ApplicationKubernetesModelViewImplementation<TInput, object, TOutput>,
  operationKind: 'query' | 'view' = 'view',
): ApplicationQueryOperation<TInput, TOutput> {
  const kubernetesContract = 'select' in contract
    ? contract as ApplicationKubernetesModelViewContract<TInput, object, TOutput, TPrincipal>
    : undefined;
  const callback = implementation
    ?? ('run' in contract ? contract.run : undefined)
    ?? ('kubernetes' in contract ? contract.kubernetes?.project : undefined);
  const instrumentedSource = typeof callback === 'function'
    ? instrumentedApplicationCallbackSource(callback as (...args: never[]) => unknown)
    : undefined;
  const selection = typeof implementation === 'function'
    ? captureApplicationQuerySelection(
        implementation as (input: unknown, context: unknown) => unknown,
        instrumentedSource?.source ?? implementation.toString(),
      )
    : undefined;
  const options = kubernetesContract && implementation
    ? functionNativeKubernetesViewOptions(
        kubernetesContract,
        implementation as ApplicationKubernetesModelViewImplementation<TInput, object, TOutput>,
      )
    : implementation
    ? ({
        ...contract,
        // The graph records the calling convention explicitly. Keeping the
        // authored function itself here preserves its real source provenance
        // and module closure for generated runtimes.
        run: implementation as ApplicationModelViewImplementation<TInput, TOutput, TPrincipal, TSource>,
        __handlerInvocation: 'input-context',
        ...(selection ? { __selection: selection, __queryBatches: [] } : {}),
      } as ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>)
    : (contract as ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>);
  const name = instrumentedSource?.name ?? callback?.name;
  if (
    typeof callback !== 'function' ||
    !name?.trim() ||
    name === 'run' ||
    name === 'project'
  ) {
    throw new Error(
      `Model.${operationKind}(contract, implementation) requires a named implementation so the query has stable identity. ` +
        (operationKind === 'view'
          ? 'The compatibility one-object form requires a named run or kubernetes.project function. Use a named function or the compatibility view(name, options) form.'
          : 'Use a named function so the one-shot query has deterministic identity.'),
    );
  }
  if (!/^[a-z][A-Za-z0-9]*$/.test(name)) {
    throw new Error(
      `Model.${operationKind}(...) implementation ${JSON.stringify(name)} must use a stable lowerCamelCase function name.`,
    );
  }
  installApplicationModelView(
    model,
    name,
    options as ApplicationModelViewOptions<TInput, TOutput, TPrincipal, TSource>,
    operationKind,
  );
  return Reflect.get(model, name) as ApplicationQueryOperation<TInput, TOutput>;
}

function functionNativeKubernetesViewOptions<
  TInput,
  TObject,
  TOutput,
  TPrincipal extends ApplicationQueryPrincipal,
>(
  contract: ApplicationKubernetesModelViewContract<TInput, TObject, TOutput, TPrincipal>,
  implementation: ApplicationKubernetesModelViewImplementation<TInput, TObject, TOutput>,
): ApplicationModelViewOptions<TInput, TOutput, TPrincipal> {
  const { select, ...common } = contract;
  const kubernetes = {
    ...(select.namespace !== undefined ? {
      namespace: select.namespace as ApplicationKubernetesModelViewOptions<TInput, TObject, TOutput, TPrincipal>['kubernetes']['namespace'],
    } : {}),
    ...(select.labelSelector ? {
      labelSelector: select.labelSelector,
    } : {}),
    ...(select.fieldSelector ? {
      fieldSelector: select.fieldSelector,
    } : {}),
    ...(select.where ? {
      filter: select.where,
    } : {}),
    ...(select.orderBy ? {
      compare: select.orderBy,
    } : {}),
    project: implementation,
    ...(select.limit ? {
      limit: select.limit,
    } : {}),
    ...(select.bounds?.pageSize !== undefined ? { pageSize: select.bounds.pageSize } : {}),
    ...(select.bounds?.maxPages !== undefined ? { maxPages: select.bounds.maxPages } : {}),
    ...(select.bounds?.maxItems !== undefined ? { maxItems: select.bounds.maxItems } : {}),
  } as unknown as NonNullable<ApplicationModelViewOptions<TInput, TOutput, TPrincipal>['kubernetes']>;
  return {
    ...common,
    kubernetes,
    __kubernetesInvocation: 'model-native',
  };
}

// typecast-boundary: the private symbol is installed only by the validated promotion functions above.
export function getApplicationModelFacet<TValue, TIdentity, TInsert, TUpdate>(
  value: unknown,
): CommonApplicationModelFacet<TValue, TIdentity, TInsert, TUpdate> | undefined {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    return undefined;
  }
  return Reflect.get(value, applicationModelFacet) as
    | CommonApplicationModelFacet<TValue, TIdentity, TInsert, TUpdate>
    | undefined;
}

export function isPromotedApplicationModel(value: unknown): boolean {
  return getApplicationModelFacet(value) !== undefined;
}

// typecast-boundary: reference metadata is installed under a private symbol only by ref() after contract construction.
export function modelReferenceContract(value: unknown): ApplicationModelReferenceContract | undefined {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    return undefined;
  }
  return Reflect.get(value, applicationModelReference) as ApplicationModelReferenceContract | undefined;
}

function resolveIdentityFields<TTable extends AnyPgTable>(
  table: TTable,
  explicit: PromoteDrizzleTableOptions<TTable>['identity'],
): string[] {
  const columns = getTableColumns(table);
  if (explicit) {
    if (explicit.length === 0) {
      throw new Error(`Drizzle table ${getTableName(table)} declares an empty application-model identity.`);
    }
    for (const field of explicit) {
      if (!(field in columns)) {
        throw new Error(`Drizzle table ${getTableName(table)} declares unknown identity field ${field}.`);
      }
    }
    return uniqueStrings(explicit);
  }
  const config = getTableConfig(table);
  const primaryColumns = [
    ...config.columns.filter((column) => column.primary),
    ...config.primaryKeys.flatMap((key) => key.columns),
  ];
  const inferred = primaryColumns
    .map((column) => {
      const matches = Object.entries(columns).filter(([, candidate]) => candidate.name === column.name);
      const match = matches[0];
      if (matches.length !== 1 || !match) {
        throw new Error(`Drizzle table ${getTableName(table)} cannot uniquely resolve physical primary-key column ${column.name}.`);
      }
      return match[0];
    })
    .filter((field): field is string => field !== undefined);
  if (inferred.length === 0) {
    throw new Error(
      `Drizzle table ${getTableName(table)} has no inferable primary-key identity. Declare a primary key or pass an explicit identity field.`,
    );
  }
  return uniqueStrings(inferred);
}

function resolveRevisionField<TTable extends AnyPgTable>(
  table: TTable,
  revision: PromoteDrizzleTableOptions<TTable>['revision'],
): string | undefined {
  if (revision === false) {
    return undefined;
  }
  const columns = getTableColumns(table);
  const field = revision ?? ('revision' in columns ? 'revision' : undefined);
  if (!field) {
    return undefined;
  }
  const column = columns[field];
  if (!column) {
    throw new Error(`Drizzle table ${getTableName(table)} declares unknown revision field ${field}.`);
  }
  if (column.dataType !== 'string' || !column.notNull) {
    throw new Error(`Drizzle table ${getTableName(table)} revision field ${field} must be a non-null string column.`);
  }
  return field;
}

function normalizeDrizzleModelRelationships(
  table: AnyPgTable,
  schema: Readonly<Record<string, unknown>> | undefined,
  source: string,
): ApplicationModelRelationshipContract[] {
  if (!schema) {
    return [];
  }
  const extracted = extractTablesRelationalConfig({ ...schema }, createTableRelationsHelpers);
  const tableConfig = getTableConfig(table);
  const tableEntry = Object.values(extracted.tables).find(
    (candidate) => candidate.dbName === getTableName(table) && candidate.schema === tableConfig.schema,
  );
  if (!tableEntry) {
    throw new Error(`Drizzle table ${getTableName(table)} is not present in the registered relational schema.`);
  }
  return Object.entries(tableEntry.relations)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, relation]) =>
      drizzleRelationshipContract(
        source,
        name,
        relation,
        extracted.tables,
        extracted.tableNamesMap,
        () => logicalModelNameForTable(schema, relation.referencedTableName) ?? relation.referencedTableName,
      ),
    );
}

function drizzleRelationshipContract(
  source: string,
  name: string,
  relation: Relation,
  tables: ReturnType<typeof extractTablesRelationalConfig>['tables'],
  tableNamesMap: Readonly<Record<string, string>>,
  target: () => string,
): ApplicationModelRelationshipContract {
  const normalized = normalizeRelation(tables, tableNamesMap, relation);
  const sourceColumns = getTableColumns(relation.sourceTable);
  const targetColumns = getTableColumns(relation.referencedTable);
  const fields = normalized.fields.map((column) => columnPropertyName(sourceColumns, column));
  const references = normalized.references.map((column) => columnPropertyName(targetColumns, column));
  return {
    source,
    name,
    get target() {
      return target();
    },
    cardinality: relation instanceof Many ? 'many' : 'one',
    integrity: relation instanceof One && relation.config ? 'foreign-key' : 'relation-only',
    fields,
    references,
  };
}

function logicalModelNameForTable(schema: Readonly<Record<string, unknown>>, tableName: string): string | undefined {
  for (const candidate of Object.values(schema)) {
    if (!isTable(candidate) || getTableName(candidate) !== tableName) continue;
    const facet = getApplicationModelFacet(candidate);
    if (facet) return facet.name;
  }
  return undefined;
}

function columnPropertyName(columns: Readonly<Record<string, unknown>>, column: unknown): string {
  return Object.entries(columns).find(([, candidate]) => candidate === column)?.[0] ?? 'unknown';
}

// typecast: ArkType carries private recursive-scope names in its generic
// metadata; the exported root validates exactly the public JsonValue algebra
// and intentionally erases those internal aliases at this adapter boundary.
const drizzleJsonValueSchema = arkScope({
  json: 'null | boolean | number | string | jsonArray | jsonObject',
  jsonArray: 'json[]',
  jsonObject: { '[string]': 'json' },
}).export().json as unknown as Type<JsonValue>;

function strictDrizzleJsonRuntimeSchema<TSchema extends Type<unknown>>(
  schema: TSchema,
  table: AnyPgTable,
): TSchema {
  const jsonFields = Object.entries(getTableColumns(table))
    .filter(([, column]) => Reflect.get(column, 'dataType') === 'json')
    .map(([field]) => field);
  if (jsonFields.length === 0) return schema;
  const strict = schema.narrow((value) =>
    typeof value === 'object'
    && value !== null
    && jsonFields.every((field) => (
      !(field in value) || isDrizzleJsonValue(Reflect.get(value, field))
    ))) as TSchema;
  // ArkType's structural recursive scope emits the correct schema, while the
  // root predicate closes a recursive-array runtime gap. Preserve that exact
  // structural emitter rather than serializing the implementation predicate.
  const emit = schema.toJsonSchema.bind(schema);
  // The delegated emitter can reference the original root's allocation ID.
  // Keep its real node registry alongside the narrowed predicate registry so
  // SDK structural emission can identify every generated local reference.
  // Do not replace the predicate's references or change either validation or
  // the original emitter/options; this is the same original schema authority.
  // Compatibility seam for the exact ArkType 2.2.1 dependency pin. Upgrades
  // must requalify this mutable internal registry and delegated emitter; the
  // native JSON compatibility test fails explicitly on a version change.
  Object.assign(strict.internal.referencesById, schema.internal.referencesById);
  Object.defineProperty(strict, 'toJsonSchema', {
    value: (...args: Parameters<TSchema['toJsonSchema']>) => emit(...args),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return strict;
}

function isDrizzleJsonValue(
  value: unknown,
  ancestors: Set<object> = new Set<object>(),
): value is JsonValue {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
  ) return true;
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? Array.from({ length: value.length }, (_, index) => index)
      .every((index) => index in value && isDrizzleJsonValue(value[index], ancestors))
    : Object.values(value).every((entry) => isDrizzleJsonValue(entry, ancestors));
  ancestors.delete(value);
  return valid;
}

/**
 * drizzle-arktype's PostgreSQL json/jsonb mapping is not recursively complete.
 * Override only JSON-valued columns while retaining Drizzle's native
 * nullability and insert/update optionality for every column.
 */
function drizzleJsonColumnRefinements(
  table: AnyPgTable,
): Readonly<Record<string, (_schema: Type<unknown>) => Type<JsonValue>>> {
  return Object.freeze(Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([, column]) => Reflect.get(column, 'dataType') === 'json')
      // drizzle-arktype applies nullability and operation-specific optionality
      // after function refinements. A Type value here would replace those
      // wrappers and make nullable JSON columns incorrectly required.
      .map(([property]) => [property, (_schema: Type<unknown>) => drizzleJsonValueSchema]),
  ));
}

function arktypePropertySchema<TValue>(schema: Type<TValue>, field: string): Type<unknown> {
  const get = Reflect.get(schema, 'get');
  if (typeof get !== 'function') {
    throw new Error(
      `Derived ArkType schema does not expose field ${field}; the installed drizzle-arktype adapter is incompatible.`,
    );
  }
  // typecast: ArkType get() returns a Type when invoked on a Type and the compatibility guard proves the method exists.
  return Reflect.apply(get, schema, [field]) as Type<unknown>;
}

// typecast-boundary: ArkType descriptions preserve the identity generic while attaching immutable reference metadata.
function decorateModelReference<TIdentity>(
  schema: Type<TIdentity>,
  reference: ApplicationModelReferenceContract,
): ApplicationModelReferenceSchema<TIdentity> {
  const marker = `archimancy:model-reference:${encodeURIComponent(JSON.stringify(reference))}`;
  const described = (schema as Type<unknown>).describe(marker);
  const existing = Reflect.get(described, applicationModelReference) as ApplicationModelReferenceContract | undefined;
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(reference))
      throw new Error(
        `ArkType schema is already bound to model reference ${existing.target} and cannot be rebound to ${reference.target}.`,
      );
    return described as ApplicationModelReferenceSchema<TIdentity>;
  }
  Object.defineProperty(described, applicationModelReference, {
    value: Object.freeze(reference),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return described as ApplicationModelReferenceSchema<TIdentity>;
}

function modelRelationshipsFromRuntimeSchema(
  schema: RuntimeSchema<object>,
  source: string,
): ApplicationModelRelationshipContract[] {
  // typecast: ArkType is an optional runtime facet on normalized schema sources and is checked before use.
  const schemaSource = schema.source as typeof schema.source & { readonly arktype?: Type<object> };
  if (!schemaSource.arktype) {
    return [];
  }
  const jsonSchema = emitArkTypeStructuralJsonSchema(schemaSource.arktype);
  const relationships: ApplicationModelRelationshipContract[] = [];
  visitReferenceDescriptions(jsonSchema, [], relationships, source);
  return relationships.sort((left, right) => left.name.localeCompare(right.name));
}

function visitReferenceDescriptions(
  value: unknown,
  path: readonly string[],
  relationships: ApplicationModelRelationshipContract[],
  source = 'kubernetes-resource',
): void {
  if (!value || typeof value !== 'object') {
    return;
  }
  const description = Reflect.get(value, 'description');
  if (typeof description === 'string' && description.startsWith('archimancy:model-reference:')) {
    const encoded = description.slice('archimancy:model-reference:'.length);
    try {
      // typecast: the marker is emitted solely by decorateModelReference and consumed through the closed reference contract.
      const reference = JSON.parse(decodeURIComponent(encoded)) as ApplicationModelReferenceContract;
      const field = path.join('.');
      relationships.push({
        source,
        name: path[path.length - 1] ?? reference.target,
        target: reference.target,
        cardinality: 'one',
        integrity: 'reconcile-checked',
        fields: [field],
        references: reference.identity.fields,
      });
    } catch {
      throw new Error(`ArkType model reference at ${path.join('.')} contains invalid Archimancy reference metadata.`);
    }
  }
  const properties = Reflect.get(value, 'properties');
  if (properties && typeof properties === 'object') {
    for (const [key, property] of Object.entries(properties)) {
      visitReferenceDescriptions(property, [...path, key], relationships, source);
    }
  }
  const items = Reflect.get(value, 'items');
  if (items) {
    visitReferenceDescriptions(items, [...path, '*'], relationships, source);
  }
}

function assertCompatiblePromotion<TTable extends AnyPgTable>(
  existing: DrizzleApplicationModelFacet<TTable>,
  table: TTable,
  options: PromoteDrizzleTableOptions<TTable>,
): void {
  const expectedName = options.name ?? getTableName(table);
  const expectedDatabase = options.database ?? 'default';
  if (existing.name !== expectedName || existing.database !== expectedDatabase) {
    throw new Error(
      `Drizzle table ${getTableName(table)} is already promoted as model ${existing.name} in database ${existing.database}; native model promotion is order-independent and cannot be rebound.`,
    );
  }
  const expectedInvalidation = normalizedRelationalInvalidation(table, options.invalidation);
  const accessPolicyKey = (policy: ApplicationPostgresRlsPolicy | undefined) => policy
    ? {
        context: policy.context.name,
        contextSchema: policy.context.contract.jsonSchema,
        column: policy.column,
        setting: policy.setting,
        default: policy.default,
      }
    : null;
  if (
    existing.relationalAccess !== options.relationalAccess
    || canonicalJsonV1String(accessPolicyKey(existing.relationalAccessPolicy))
      !== canonicalJsonV1String(accessPolicyKey(options.relationalAccessPolicy))
    || canonicalJsonV1String(existing.identity.policy ?? null)
      !== canonicalJsonV1String(options.identityPolicy ?? null)
    || canonicalJsonV1String(existing.invalidation ?? null)
      !== canonicalJsonV1String(expectedInvalidation ?? null)
  ) {
    throw new Error(
      `Drizzle table ${getTableName(table)} is already promoted with incompatible access, identity policy, or invalidation metadata.`,
    );
  }
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function publicApplicationModelName(value: string, owner: string): string {
  if (!/^[$A-Z_a-z][$\w]*$/.test(value)) {
    throw new Error(
      `${owner} application model name ${JSON.stringify(value)} must be a valid JavaScript identifier because it is exported by generated browser and server facades. Pass an explicit name such as "GuestBookEntry".`,
    );
  }
  return value;
}

function normalizedApplicationModelRuntimeRoles(
  model: string,
  roles: readonly string[] | undefined,
): readonly string[] {
  const normalized = Object.freeze([...new Set(roles ?? [])].sort());
  for (const role of normalized) {
    if (!/^[a-z][a-z0-9.-]*(?:\/[A-Za-z0-9._-]+)+$/u.test(role)) {
      throw new Error(
        `Drizzle model ${model} runtime role ${JSON.stringify(role)} must be a stable namespaced identifier.`,
      );
    }
  }
  return normalized;
}

function normalizedRelationalInvalidation<TTable extends AnyPgTable>(
  table: TTable,
  invalidation: PromoteDrizzleTableOptions<TTable>['invalidation'],
): CommonApplicationModelFacet<unknown>['invalidation'] | undefined {
  if (!invalidation) return undefined;
  const property = invalidation.sharedWhen.field;
  if (!getTableColumns(table)[property]) {
    throw new Error(
      `Drizzle table ${getTableName(table)} shared invalidation field ${JSON.stringify(property)} is not a declared column.`,
    );
  }
  canonicalJsonV1String(invalidation.sharedWhen.equals);
  return Object.freeze({
    sharedWhen: Object.freeze({
      property,
      equals: invalidation.sharedWhen.equals,
    }),
  });
}

// Compile-time guard: relation schema inputs are native Drizzle objects, never serialized graph values.
export type DrizzleApplicationSchema = Readonly<Record<string, AnyPgTable | Relations | unknown>>;
