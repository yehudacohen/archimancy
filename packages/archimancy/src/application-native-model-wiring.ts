import { encodeNativeIdentity, nativeIdentityFromRow, nativeTupleKeySource, nativeTupleIdentityExpression, withNativeIdentitySubject } from './native-model-identity.js';
// typecast-file-boundary: Drizzle table identity and schema-normalized graph registries preserve generics that are restored after runtime identity checks.

import { observeApplicationOperationAuthority } from '@archimancy/client';
import { deferredRecord, deferredValue } from '@archimancy/core';
import type { SchemaInput } from '@archimancy/sdk';
import { type as arkType, type Type as ArkTypeOf } from 'arktype';
import type { ApplicationDatabaseBinding, ApplicationNativeDrizzleModelOptions } from './application.js';
import {
  expandApplicationCallbackDependencies,
  type SerializedApplicationCallback,
  serializeApplicationCallback,
} from './application-callback.js';
import type { ApplicationGraphState } from './application-graph-state.js';
import { applicationProviderGraphNodeId, kubernetesNameSegment } from './application-identifiers.js';
import { applicationFrameworkCallbackSource, applicationModelOperationCommandInput } from './application-model-operations.js';
import { runApplicationModelBeforeCommit } from './application-model-policy.js';
import type {
  ApplicationModelBinding,
  ApplicationModelCommandOptions,
  ApplicationModelTransactionParticipant,
  ApplicationRuntimeModelContract,
} from './application-models.js';
import { recordApplicationModelCommandGraph } from './application-models.js';
import type { ApplicationProcessorOptions } from './application-processor-policy.js';
import type { ApplicationProviderState, ApplicationTransactionalDatabaseProvider } from './application-providers.js';
import { isApplicationProviderSelection, isProviderOwnedPostgresProvider, validateApplicationRequiredPostgresRlsAccess } from './application-providers.js';
import type { ApplicationPostgresRlsPolicy } from './trusted-context.js';
import { applicationQueryBindingForOperation } from './application-queries.js';
import {
  type ApplicationStreamBinding,
  type ApplicationStreamProcessHandler,
  type ApplicationStreamProcessOptions,
  type ApplicationStreamProcessorBinding,
  registerApplicationLifecycleStreamProcessor,
  registerApplicationStream,
  registerApplicationStreamProcessor,
} from './application-reactive.js';
import { applicationTypeKroSerializedValue } from './application-typekro-values.js';
import { command, type EventDefinition, event } from './dsl.js';
import {
  type ApplicationModelBeforeCommitHandler,
  type ApplicationModelBeforeCommitOptions,
  type ApplicationModelCreateEvent,
  type ApplicationModelDeleteEvent,
  type ApplicationModelUpdateEvent,
  applicationModelCommandBindingForOperation,
  bindApplicationModelCommandOperation,
  type ConventionalTableIdentity,
  getApplicationModelFacet,
  getRequiredDrizzleApplicationModelFacet,
  type PromotedDrizzleTable,
  applicationModelDeleteManyLimit,
} from './native-models.js';
import { applicationModelDeleteManyKey, applicationModelDeleteManyKeyPrefix } from './command-runtime-contract.js';

const applicationBeforeCommitSourceCache = new WeakMap<
  (...args: never[]) => unknown,
  Map<string, SerializedApplicationCallback>
>();

import { getTableColumns, getTableName } from 'drizzle-orm';
import { type AnyPgTable, getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import {
  applicationRelationalModelOptionsFor,
  isApplicationAuthenticatedPrincipalDefault,
  isApplicationCausalPrincipalDefault,
  isApplicationRandomUuidDefault,
} from './drizzle.js';

export interface ApplicationNativeModelState extends ApplicationGraphState, ApplicationProviderState {
  readonly databases: Map<string, ApplicationDatabaseBinding>;
  readonly modelLifecycleStreams: Map<string, ApplicationStreamBinding<object>>;
}

type ApplicationNativeModelPolicyErrors = Readonly<
  Record<string, { readonly message: string }>
>;

export function resolveApplicationDatabase(
  state: ApplicationNativeModelState,
  explicit: ApplicationDatabaseBinding | undefined,
): ApplicationDatabaseBinding {
  if (explicit) {
    const registered = state.databases.get(explicit.name);
    if (!registered || registered.schema !== explicit.schema) {
      throw new Error(`Application database ${explicit.name} is not registered in this app context.`);
    }
    return registered;
  }
  const databases = [...state.databases.values()];
  if (databases.length === 1 && databases[0]) return databases[0];
  if (databases.length === 0) {
    throw new Error('app.model(table) requires a registered native database. Declare app.database.postgres("name", { schema, migrations, access }) before promoting a Drizzle table.');
  }
  throw new Error(`app.model(table) is ambiguous because ${databases.length} native databases are registered. Pass { database } explicitly.`);
}

export function resolveNativeModelAccess(
  table: AnyPgTable,
  database: ApplicationDatabaseBinding,
  access: ApplicationNativeDrizzleModelOptions<AnyPgTable>['access'],
): { readonly mode: 'required' | 'global'; readonly policy?: ApplicationPostgresRlsPolicy } {
  if (access === 'global') return { mode: 'global' };
  if (access !== undefined && access !== 'required') {
    const validated = validateApplicationRequiredPostgresRlsAccess(
      access,
      `Drizzle table ${getTableName(table)} access`,
    );
    return { mode: 'required', policy: validated };
  }
  const policy = database.access;
  const effective = access ?? policy?.default ?? 'global';
  if (effective === 'global') return { mode: 'global' };
  if (!policy) {
    throw new Error(`Drizzle table ${getTableName(table)} requires trusted-context enforcement, but database ${database.name} has no PostgreSQL RLS access policy.`);
  }
  return { mode: 'required', policy };
}

export function validateNativeModelAccess(
  table: AnyPgTable,
  database: ApplicationDatabaseBinding,
  access: ApplicationNativeDrizzleModelOptions<AnyPgTable>['access'],
): { readonly mode: 'required' | 'global'; readonly policy?: ApplicationPostgresRlsPolicy } {
  const resolved = resolveNativeModelAccess(table, database, access);
  if (resolved.mode === 'global' || !resolved.policy) return resolved;
  const policy = resolved.policy;
  const columns = getTableColumns(table);
  const column = columns[policy.column];
  if (!column) {
    throw new Error(`Drizzle table ${getTableName(table)} must declare column ${policy.column} for database ${database.name}'s required trusted-context/RLS policy, or opt out explicitly with { access: "global" }.`);
  }
  if (!column.notNull) {
    throw new Error(`Drizzle table ${getTableName(table)} access column ${policy.column} must be non-null when trusted context ${policy.context.name} is required.`);
  }
  return resolved;
}

function nativeKubernetesConnection(
  provider: Exclude<ApplicationTransactionalDatabaseProvider, { readonly kind: 'local-postgres' | 'pglite' }>,
  databaseName: string,
): import('@archimancy/core').ApplicationModelRuntimeConnection {
  const clusterName = applicationTypeKroSerializedValue(
    provider.clusterName
      ?? provider.name
      ?? `${kubernetesNameSegment(databaseName)}-db`,
  );
  const secret = provider.connectionSecret ?? {
    apiVersion: 'v1', kind: 'Secret', name: `${clusterName}-app`, ...(provider.namespace ? { namespace: provider.namespace } : {}),
  };
  return {
    clusterName,
    secretName: applicationTypeKroSerializedValue(secret.name ?? `${clusterName}-app`),
    secretKey: applicationTypeKroSerializedValue(provider.connectionSecretKey ?? 'uri'),
    ...(secret.namespace ?? provider.namespace ? { secretNamespace: applicationTypeKroSerializedValue(secret.namespace ?? provider.namespace) } : {}),
  };
}

export function applicationNativeRuntimeModelContract<
  TTable extends AnyPgTable,
  TIdentity = ConventionalTableIdentity<TTable>,
>(
  model: PromotedDrizzleTable<TTable, TIdentity>,
  database: ApplicationDatabaseBinding,
): ApplicationRuntimeModelContract {
  const provider = database.provider;
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const name = facet.name;
  const connection: import('@archimancy/core').ApplicationModelRuntimeConnection = isApplicationProviderSelection(provider) || isProviderOwnedPostgresProvider(provider)
    ? { connectionKind: 'provider', providerNodeId: applicationProviderGraphNodeId('TransactionalDatabase', database.qualification) }
    : { ...nativeKubernetesConnection(provider, database.name), providerNodeId: applicationProviderGraphNodeId('TransactionalDatabase', database.qualification) };
  const columns = getTableColumns(model);
  const dialect = new PgDialect();
  const policies = [
    ...(applicationRelationalModelOptionsFor(model).policies ?? []),
    ...getTableConfig(model).policies,
  ].map((policy) => {
    if (policy.to !== undefined && typeof policy.to !== 'string') {
      throw new Error(`Native model ${name} pgPolicy ${policy.name} must name one PostgreSQL role; role arrays and role objects are not yet serializable.`);
    }
    const expression = (value: NonNullable<typeof policy.using>): string => {
      const rendered = dialect.sqlToQuery(value.inlineParams()).sql;
      if (/[;]|--|\/\*/u.test(rendered)) {
        throw new Error(`Native model ${name} pgPolicy ${policy.name} must contain one SQL expression.`);
      }
      return rendered;
    };
    return {
      name: policy.name,
      ...(policy.as ? { as: policy.as } : {}),
      ...(policy.for ? { for: policy.for } : {}),
      ...(policy.to ? { to: policy.to } : {}),
      ...(policy.using ? { using: expression(policy.using) } : {}),
      ...(policy.withCheck ? { withCheck: expression(policy.withCheck) } : {}),
    };
  });
  const effectivePolicy = facet.relationalAccess === 'global'
    ? undefined
    : facet.relationalAccessPolicy ?? database.access;
  const accessColumn = effectivePolicy
    ? columns[effectivePolicy.column]
    : undefined;
  const identityProperty = facet.identity.fields[0];
  const identityColumn = identityProperty ? columns[identityProperty] : undefined;
  if (!identityProperty || !identityColumn) throw new Error(`Native model ${name} has no serializable identity column.`);
  const revisionProperty = facet.revision?.field;
  const revisionColumn = revisionProperty ? columns[revisionProperty] : undefined;
  const propertyByColumn = new Map(Object.entries(columns).map(([property, column]) => [column.name, property]));
  const foreignKeys = getTableConfig(model).foreignKeys.map((foreignKey) => {
    const reference = foreignKey.reference();
    const properties = reference.columns.map((column) => {
      const property = propertyByColumn.get(column.name);
      if (property === undefined) throw new Error(`Native model ${name} foreign key ${foreignKey.getName()} uses a column outside the model.`);
      return property;
    });
    const schema = getTableConfig(reference.foreignTable).schema;
    return {
      properties,
      references: {
        ...(schema ? { schema } : {}),
        table: getTableName(reference.foreignTable),
        columns: reference.foreignColumns.map((column) => column.name),
      },
    };
  });
  return {
    name,
    tableName: facet.table.name,
    provider: 'postgres',
    authorityName: database.name,
    database: isApplicationProviderSelection(provider)
      ? database.name
      : isProviderOwnedPostgresProvider(provider) ? 'archimancy' : applicationTypeKroSerializedValue(provider.database ?? database.name),
    ...connection,
    connectionEnvName: `ARCHIMANCY_DATABASE_${kubernetesNameSegment(database.name).replace(/[^A-Z0-9_a-z]+/g, '_').toUpperCase()}_URL`,
    constraints: facet.relationships.filter((relationship) => relationship.integrity === 'foreign-key').map((relationship) => ({
      name: `${name}_${relationship.name}_fk`, fields: relationship.fields, kind: 'foreignKey',
    })),
    indexes: [],
    retention: { mode: 'retain' },
    storageShape: 'native-relational',
    nativeRelational: {
      ...(facet.table.schema ? { schema: facet.table.schema } : {}),
      identity: { property: identityProperty, column: identityColumn.name, ...(facet.identity.tuple ? { tuple: facet.identity.tuple } : {}) },
      ...(facet.identity.policy ? { identityPolicy: facet.identity.policy } : {}),
      ...(revisionProperty && revisionColumn ? { revision: { property: revisionProperty, column: revisionColumn.name } } : {}),
      columns: Object.entries(columns).map(([property, column]) => ({
        property,
        column: column.name,
        logicalType: column.dataType,
        nullable: !column.notNull,
      })),
      ...(facet.relationalAccess !== 'global' && effectivePolicy && accessColumn ? {
        access: {
          context: effectivePolicy.context.name,
          contextSchema: effectivePolicy.context.contract.jsonSchema,
          setting: effectivePolicy.setting,
          property: effectivePolicy.column,
          column: accessColumn.name,
          ...(policies.length > 0 ? { policies } : {}),
        },
      } : {}),
      ...(facet.invalidation ? { invalidation: facet.invalidation } : {}),
      ...(foreignKeys.length > 0 ? { foreignKeys } : {}),
    },
  };
}

export function applicationNativeCommandModelBinding<
  TTable extends AnyPgTable,
  TIdentity = ConventionalTableIdentity<TTable>,
>(
  model: PromotedDrizzleTable<TTable, TIdentity>,
  runtime: ApplicationRuntimeModelContract,
): ApplicationModelBinding<import('drizzle-orm').InferSelectModel<TTable>, Record<string, never>> {
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const unsupported = () => {
    throw new Error(`Native model ${facet.name} uses its Drizzle API for direct persistence and the common relational runtime for observable writes.`);
  };
  return {
    kind: 'applicationModel',
    name: facet.name,
    entity: { kind: 'archimancyEntity', name: facet.name, get spec() { return facet.schema.select; } } as never,
    runtime,
    backend: {
      interface: 'TransactionalDatabase',
      runtimeBoundary: { serializedCallbacks: 'generatedRuntimeClient', scriptExecution: 'scriptRuntimeClient' },
      transactions: 'required',
      queryConsistency: 'strong',
      eventSemantics: 'transactionalOutbox',
      limitations: ['Native relational reads and arbitrary SQL remain Drizzle-owned; only declared observable writes are live-query authoritative.'],
    },
    create: unsupported as never,
    get: unsupported as never,
    query: unsupported as never,
    patch: unsupported as never,
    delete: unsupported as never,
    index: unsupported as never,
    transaction: unsupported as never,
    on: {
      created: unsupported as never,
      updated: unsupported as never,
      deleted: unsupported as never,
    },
  };
}

export function applicationNativeCreateContracts<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  includePolicyRejection = false,
  operationInput?: unknown,
) {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TInput = import('drizzle-orm').InferInsertModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  // Contract schemas are built on first read: declaring the operation builds no validator.
  return {
    command: command<TInput, import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>, ApplicationNativeModelPolicyErrors>(`models.${facet.name}.create.v1`, {
      // A declared operation accepts exactly its identity and request, never the record's outcome columns.
      get input() {
        return operationInput === undefined
          ? facet.schema.insert
          : applicationModelOperationCommandInput(facet, operationInput) as unknown as typeof facet.schema.insert;
      },
      get output() {
        return arkType({ identity: facet.ref(), value: facet.schema.select, 'revision?': 'string' }) as unknown as SchemaInput<import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>>;
      },
      errors: applicationNativeModelPolicyErrors(includePolicyRejection),
    }),
    event: event<ApplicationModelCreateEvent<TValue, TIdentity>>(`models.${facet.name}.created.v1`, {
      get payload() {
        return arkType({ operation: "'create'", identity: facet.ref(), value: facet.schema.select, 'revision?': 'string' }) as unknown as SchemaInput<ApplicationModelCreateEvent<TValue, TIdentity>>;
      },
    }),
  };
}

export function applicationNativeUpdateContracts<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  includePolicyRejection = false,
) {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  type TUpdate = Partial<import('drizzle-orm').InferInsertModel<TTable>>;
  type TInput = import('./native-models.js').ApplicationModelUpdateInput<TUpdate, TIdentity>;
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  // Contract schemas are built on first read: declaring the operation builds no validator.
  return {
    command: command<TInput, import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>, ApplicationNativeModelPolicyErrors>(`models.${facet.name}.update.v1`, {
      get input() {
        return arkType({ identity: facet.ref(), patch: facet.schema.update }) as unknown as SchemaInput<TInput>;
      },
      get output() {
        return arkType({ identity: facet.ref(), value: facet.schema.select, 'revision?': 'string' }) as unknown as SchemaInput<import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>>;
      },
      errors: applicationNativeModelPolicyErrors(includePolicyRejection),
    }),
    event: event<ApplicationModelUpdateEvent<TValue, TIdentity>>(`models.${facet.name}.updated.v1`, {
      get payload() {
        return arkType({ operation: "'update'", identity: facet.ref(), previous: facet.schema.select, current: facet.schema.select, changed: 'string[]', 'revision?': 'string' }) as unknown as SchemaInput<ApplicationModelUpdateEvent<TValue, TIdentity>>;
      },
    }),
  };
}

export function applicationNativeDeleteContracts<TTable extends AnyPgTable>(
  model: PromotedDrizzleTable<TTable>,
  includePolicyRejection = false,
) {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  type TInput = import('./native-models.js').ApplicationModelDeleteInput<TIdentity>;
  type TTombstone = ApplicationModelDeleteEvent<TValue, TIdentity>['tombstone'];
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const tombstone = deferredValue(() => arkType({ identity: facet.ref(), deleted: 'true' }));
  // Contract schemas are built on first read: declaring the operation builds no validator.
  return {
    command: command<TInput, TTombstone, ApplicationNativeModelPolicyErrors>(`models.${facet.name}.delete.v1`, {
      // `Model.deleteMany` is this same command with a bounded list of identities.
      get input() {
        const identity = facet.ref();
        return arkType({ identity }).or(arkType({
          // typecast: a model reference schema is an ArkType type of the identity.
          identities: (identity as unknown as ArkTypeOf<unknown>).array().atLeastLength(1).atMostLength(applicationModelDeleteManyLimit),
        })) as unknown as SchemaInput<TInput>;
      },
      get output() {
        return tombstone().or(arkType({ deleted: tombstone().array() })) as unknown as SchemaInput<TTombstone>;
      },
      errors: applicationNativeModelPolicyErrors(includePolicyRejection),
    }),
    event: event<ApplicationModelDeleteEvent<TValue, TIdentity>>(`models.${facet.name}.deleted.v1`, {
      get payload() {
        const identity = facet.ref();
        return arkType({ operation: "'delete'", identity, previous: facet.schema.select, tombstone: { identity, deleted: 'true' }, 'revision?': 'string' }) as unknown as SchemaInput<ApplicationModelDeleteEvent<TValue, TIdentity>>;
      },
    }),
  };
}

// A declared client error thrown by the policy keeps its status, code and notice (see ApplicationModelPolicyRejection).
const applicationNativeModelPolicyRejected = deferredValue(() => arkType({
  message: 'string', 'status?': 'number.integer', 'code?': 'string', 'notice?': 'string',
}));

/** The declared error contracts of a generated model command: a policy rejection when a policy is installed. */
function applicationNativeModelPolicyErrors(includePolicyRejection: boolean) {
  return includePolicyRejection
    ? deferredRecord({ policyRejected: applicationNativeModelPolicyRejected })
    : {};
}

export function bindApplicationNativeCreateOperation<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  commandModel: ApplicationModelBinding<import('drizzle-orm').InferSelectModel<TTable>, Record<string, never>>,
  defaultProcessor?: ApplicationProcessorOptions,
  policy?: {
    readonly options: ApplicationModelBeforeCommitOptions<import('drizzle-orm').InferInsertModel<TTable>, import('drizzle-orm').InferSelectModel<TTable>>;
    readonly handler: ApplicationModelBeforeCommitHandler<import('drizzle-orm').InferSelectModel<TTable>, import('drizzle-orm').InferInsertModel<TTable>>;
  },
): void {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TInput = import('drizzle-orm').InferInsertModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  type TSnapshot = import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>;
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const nativeIdentity = commandModel.runtime.nativeRelational?.identity;
  const tupleIdentity = nativeIdentity?.tuple ? nativeIdentity : undefined;
  const generatedIdentity = tupleIdentity ? nativeTupleIdentityExpression(tupleIdentity, 'model.value') : 'model.identity';
  const policyModelSource = tupleIdentity
    ? "const policyModel = Object.create(model, { identity: { get: () => " + generatedIdentity + " } });" : 'const policyModel = model;';
  // typecast: the proxy preserves every command capability and replaces only the registered logical identity view.
  const policyTarget = <TTarget extends { readonly value: object }>(target: TTarget): TTarget => tupleIdentity
    ? Object.create(target, { identity: { get: () => nativeIdentityFromRow(tupleIdentity, target.value) } }) as TTarget : target;
  const modelOperation = policy?.options.__modelOperation;
  const contracts = applicationNativeCreateContracts(model, Boolean(policy), modelOperation ? policy?.options.__modelOperationInput : undefined);
  const identityProperty = facet.identity.fields[0];
  if (!identityProperty) throw new Error(`Native model ${facet.name} cannot generate create because it has no scalar identity property.`);
  const identityColumn = getTableColumns(model)[identityProperty];
  const scopedIdentity = facet.identity.policy;
  const scopedKeySource = scopedIdentity
    ? `(input, context) => { const scope = context?.trustedContext?.[${JSON.stringify(scopedIdentity.context)}]; const opaque = input?.[${JSON.stringify(scopedIdentity.opaqueProperty)}]; if (typeof scope !== 'string' || !scope || typeof opaque !== 'string' || !opaque || input[${JSON.stringify(identityProperty)}] !== undefined) throw new Error(${JSON.stringify(`Native model ${facet.name}.create scoped scalar identity requires admitted ${scopedIdentity.context}, an original opaque ${scopedIdentity.opaqueProperty}, and no caller-supplied ${identityProperty}.`)}); return 'archimancy.scoped-scalar.v1:' + Buffer.from(JSON.stringify([scope, opaque]), 'utf8').toString('base64url'); }`
    : undefined;
  const principalDerivedIdentity = isApplicationAuthenticatedPrincipalDefault(identityColumn?.default);
  const causalPrincipalDerivedIdentity = isApplicationCausalPrincipalDefault(
    identityColumn?.default,
  );
  const envelopeDerivedIdentity = isApplicationRandomUuidDefault(identityColumn?.default);
  const keySource = (tupleIdentity ? nativeTupleKeySource(tupleIdentity, true, { model: facet.name, operation: 'create' }) : undefined) ?? scopedKeySource ?? (causalPrincipalDerivedIdentity
    ? `(input, context) => { const supplied = input[${JSON.stringify(identityProperty)}]; if (supplied !== undefined) return String(supplied); const principalId = context?.principal?.kind === 'execution' ? context.principal.causalPrincipalId : context?.principal?.id; if (!principalId) throw new Error(${JSON.stringify(`Native model ${facet.name}.create requires an admitted causal principal because ${identityProperty} uses causalPrincipalId.`)}); return principalId; }`
    : principalDerivedIdentity
    ? `(input, context) => { const supplied = input[${JSON.stringify(identityProperty)}]; if (supplied !== undefined) return String(supplied); const principalId = context?.principal?.id; if (!principalId) throw new Error(${JSON.stringify(`Native model ${facet.name}.create requires an admitted principal because ${identityProperty} uses authenticatedPrincipalId.`)}); return principalId; }`
    : envelopeDerivedIdentity
      ? `(input, _context, messageId) => { const supplied = input[${JSON.stringify(identityProperty)}]; if (supplied !== undefined) return String(supplied); if (!messageId) throw new Error(${JSON.stringify(`Native model ${facet.name}.create requires a durable message identity because ${identityProperty} uses defaultRandom().`)}); const compact = String(messageId).replace(/[^0-9a-f]/gi, '').toLowerCase(); if (compact.length < 32) throw new Error(${JSON.stringify(`Native model ${facet.name}.create cannot derive a UUID from its durable message identity.`)}); const hex = compact.slice(-32); return \`\${hex.slice(0, 8)}-\${hex.slice(8, 12)}-4\${hex.slice(13, 16)}-\${((parseInt(hex[16], 16) & 3) | 8).toString(16)}\${hex.slice(17, 20)}-\${hex.slice(20)}\`; }`
      : `(input) => String(input[${JSON.stringify(identityProperty)}])`);
  const initializeSource = scopedIdentity || principalDerivedIdentity || causalPrincipalDerivedIdentity
    ? `(input, targetKey) => ({ ...input, [${JSON.stringify(identityProperty)}]: targetKey })`
    : '(input) => input';
  const mutationOptions = applicationNativeMutationOptions(policy?.options, {
      key: (input: TInput, context, messageId) => {
        if (tupleIdentity) return withNativeIdentitySubject(facet.name, 'create', () => encodeNativeIdentity(tupleIdentity, nativeIdentityFromRow(tupleIdentity, input)));
        if (scopedIdentity) {
          const scope = context?.trustedContext?.[scopedIdentity.context];
          const opaque = Reflect.get(input, scopedIdentity.opaqueProperty);
          if (typeof scope !== 'string' || !scope || typeof opaque !== 'string' || !opaque
            || Reflect.get(input, identityProperty) !== undefined) {
            throw new Error(`Native model ${facet.name}.create scoped scalar identity requires admitted ${scopedIdentity.context}, an original opaque ${scopedIdentity.opaqueProperty}, and no caller-supplied ${identityProperty}.`);
          }
          return `archimancy.scoped-scalar.v1:${Buffer.from(JSON.stringify([scope, opaque]), 'utf8').toString('base64url')}`;
        }
        const supplied = Reflect.get(input, identityProperty);
        if (supplied !== undefined) return String(supplied);
        const principalId = context?.principal?.id;
        const causalPrincipalId = context?.principal
          && 'causalPrincipalId' in context.principal
          && typeof context.principal.causalPrincipalId === 'string'
          ? context.principal.causalPrincipalId
          : principalId;
        if (causalPrincipalDerivedIdentity && causalPrincipalId) {
          return causalPrincipalId;
        }
        if (principalDerivedIdentity && principalId) return principalId;
        if (envelopeDerivedIdentity && messageId) {
          return applicationUuidFromDurableMessageIdentity(messageId);
        }
        throw new Error(`Native model ${facet.name}.create requires ${
          causalPrincipalDerivedIdentity
            ? `an admitted causal principal because ${identityProperty} uses causalPrincipalId`
            : principalDerivedIdentity
            ? `an admitted principal because ${identityProperty} uses authenticatedPrincipalId`
            : envelopeDerivedIdentity
              ? `a durable message identity because ${identityProperty} uses defaultRandom()`
              : `identity field ${identityProperty}`
        }.`);
      },
      ...(modelOperation
        ? {
            idempotencyKey: (input: TInput) => String(Reflect.get(input, identityProperty)),
          }
        : {}),
      missing: {
        initialize: (input: TInput, targetKey: string) => (
          scopedIdentity || principalDerivedIdentity || causalPrincipalDerivedIdentity
          ? { ...input, [identityProperty]: targetKey }
          : input) as TValue,
      },
      events: [...applicationBeforeCommitEvents(policy?.options), contracts.event],
      __generatedEventBindings: { ModelCreated: contracts.event },
      publicName: 'create',
      __operation: 'create',
      __generatedSources: {
        key: keySource,
        ...(modelOperation
          ? { idempotencyKey: `(input) => String(input[${JSON.stringify(identityProperty)}])` }
          : {}),
        initialize: initializeSource,
        handler: `async (model, input, context) => {
  ${policy ? policyModelSource + (modelOperation
    ? `\n  await __archimancyRunBeforeCommit((request, operationContext) => __archimancyBeforeCommit(request, operationContext), { contract: ${JSON.stringify(modelOperation)}, record: policyModel, input, context });`
    : '\n  await __archimancyRunBeforeCommit(() => __archimancyBeforeCommit(policyModel, input, context));') : ''}
  const created = { operation: 'create', identity: ${generatedIdentity}, value: model.value };
  context.emit(ModelCreated, created);
  return { identity: ${generatedIdentity}, value: model.value };
}`,
      },
    }, defaultProcessor);
  const policyCallback = policy
    ? applicationBeforeCommitCallback(facet.name, 'create', policy.handler, mutationOptions)
    : undefined;
  const { __modelOperation: _operation, __modelOperationInput: _operationInput, ...commandOptions } = mutationOptions;
  const binding = recordApplicationModelCommandGraph(
    state,
    commandModel,
    contracts.command,
    {
      ...commandOptions,
      ...(policyCallback ? { __generatedBeforeCommit: policyCallback } : {}),
    },
    async (target, input, context): Promise<TSnapshot> => {
      if (policy && modelOperation) {
        // typecast: an operation callback receives (request, operation context), not the conventional policy target.
        const operationHandler = policy.handler as unknown as (request: object, context: object) => unknown;
        await runApplicationModelBeforeCommit(
          (request: object, operationContext: object) => operationHandler(request, operationContext),
          { contract: modelOperation, record: policyTarget(target), input, context },
        );
      } else if (policy) {
        await runApplicationModelBeforeCommit(() => policy.handler(policyTarget(target), input, context));
      }
      const created: ApplicationModelCreateEvent<TValue, TIdentity> = {
        operation: 'create', identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, value: target.value,
      };
      context.emit(contracts.event, created);
      return { identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, value: target.value };
    },
  );
  bindApplicationModelCommandOperation(facet.api.create, binding);
  observeApplicationOperationAuthority(facet.api.create, (authority) => binding.classify(authority));
}

export function bindApplicationNativeUpdateOperation<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  commandModel: ApplicationModelBinding<import('drizzle-orm').InferSelectModel<TTable>, Record<string, never>>,
  defaultProcessor?: ApplicationProcessorOptions,
  policy?: {
    readonly options: ApplicationModelBeforeCommitOptions<import('./native-models.js').ApplicationModelUpdateInput<Partial<import('drizzle-orm').InferInsertModel<TTable>>, import('./native-models.js').ConventionalTableIdentity<TTable>>, import('drizzle-orm').InferSelectModel<TTable>>;
    readonly handler: ApplicationModelBeforeCommitHandler<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ApplicationModelUpdateInput<Partial<import('drizzle-orm').InferInsertModel<TTable>>, import('./native-models.js').ConventionalTableIdentity<TTable>>>;
  },
): void {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  type TInput = import('./native-models.js').ApplicationModelUpdateInput<Partial<import('drizzle-orm').InferInsertModel<TTable>>, TIdentity>;
  type TSnapshot = import('./native-models.js').ApplicationModelSnapshot<TValue, TIdentity>;
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const nativeIdentity = commandModel.runtime.nativeRelational?.identity;
  const tupleIdentity = nativeIdentity?.tuple ? nativeIdentity : undefined;
  const generatedIdentity = tupleIdentity ? nativeTupleIdentityExpression(tupleIdentity, 'model.value') : 'model.identity';
  const policyModelSource = tupleIdentity
    ? "const policyPatches = [];\n  const policyModel = Object.create(model, { identity: { get: () => " + generatedIdentity + " }, patch: { value: (patch) => { policyPatches.push(patch); } } });"
    : "const policyPatches = [];\n  const policyModel = Object.create(model, { patch: { value: (patch) => { policyPatches.push(patch); } } });";
  // typecast: the proxy preserves every command capability and replaces only the registered logical identity view.
  const policyTarget = <TTarget extends { readonly value: object }>(target: TTarget): TTarget => tupleIdentity
    ? Object.create(target, { identity: { get: () => nativeIdentityFromRow(tupleIdentity, target.value) } }) as TTarget : target;
  const contracts = applicationNativeUpdateContracts(model, Boolean(policy));
  const scopedIdentity = facet.identity.policy;
  const scopedAccessProperty = commandModel.runtime.nativeRelational?.access?.property;
  const scopedUpdateKeySource = scopedIdentity
    ? `(input) => { const key = input.identity; const patch = input.patch; if (typeof key !== 'string' || !key.startsWith('archimancy.scoped-scalar.v1:') || !patch || typeof patch !== 'object' || Object.keys(patch).some(property => [${[facet.identity.fields[0], scopedIdentity.opaqueProperty, scopedAccessProperty].filter(Boolean).map((property) => JSON.stringify(property)).join(', ')}].includes(property))) throw new Error(${JSON.stringify(`Native model ${facet.name}.update requires a canonical scoped key and cannot change identity, original opaque ID or admitted scope.`)}); return key; }`
    : undefined;
  const mutationOptions = applicationNativeMutationOptions(policy?.options, {
      key: (input: TInput) => {
        if (tupleIdentity) return withNativeIdentitySubject(facet.name, 'update', () => encodeNativeIdentity(tupleIdentity, input.identity));
        if (scopedIdentity) {
          const forbidden = [facet.identity.fields[0], scopedIdentity.opaqueProperty, scopedAccessProperty].filter((property): property is string => Boolean(property));
          if (typeof input.identity !== 'string' || !input.identity.startsWith('archimancy.scoped-scalar.v1:')
            || !input.patch || forbidden.some((property) => Object.hasOwn(input.patch, property))) {
            throw new Error(`Native model ${facet.name}.update requires a canonical scoped key and cannot change identity, original opaque ID or admitted scope.`);
          }
        }
        return String(input.identity);
      },
      missing: 'reject',
      events: [...applicationBeforeCommitEvents(policy?.options), contracts.event],
      __generatedEventBindings: { ModelUpdated: contracts.event },
      publicName: 'update',
      __operation: 'update',
      __generatedSources: {
        key: tupleIdentity ? nativeTupleKeySource(tupleIdentity, false, { model: facet.name, operation: 'update' }) : scopedUpdateKeySource ?? '(input) => String(input.identity)',
        handler: `async (model, input, context) => {
  const previous = model.value;
  ${policy ? policyModelSource + '\n  await __archimancyRunBeforeCommit(() => __archimancyBeforeCommit(policyModel, input, context));\n  model.patch({ spec: input.patch });\n  for (const policyPatch of policyPatches) model.patch(policyPatch);' : 'model.patch({ spec: input.patch });'}
  const current = model.value;
  const changed = Object.keys(current).filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(current[key])).sort();
  context.emit(ModelUpdated, { operation: 'update', identity: ${generatedIdentity}, previous, current, changed });
  return { identity: ${generatedIdentity}, value: current };
}`,
      },
    }, defaultProcessor);
  const policyCallback = policy
    ? applicationBeforeCommitCallback(facet.name, 'update', policy.handler, mutationOptions)
    : undefined;
  const binding = recordApplicationModelCommandGraph(
    state,
    commandModel,
    contracts.command,
    {
      ...mutationOptions,
      ...(policyCallback ? { __generatedBeforeCommit: policyCallback } : {}),
    },
    async (target, input, context): Promise<TSnapshot> => {
      const previous = target.value;
      const policyPatches: Parameters<typeof target.patch>[0][] = [];
      if (policy) {
        const baseTarget = policyTarget(target);
        const bufferedTarget: typeof target = Object.create(baseTarget, {
          patch: {
            value: (patch: Parameters<typeof target.patch>[0]) => {
              policyPatches.push(patch);
            },
          },
        });
        await runApplicationModelBeforeCommit(() => policy.handler(bufferedTarget, input, context));
      }
      target.patch({ spec: input.patch as unknown as Partial<TValue> });
      for (const policyPatch of policyPatches) {
        target.patch(policyPatch);
      }
      const current = target.value;
      context.emit(contracts.event, {
        operation: 'update', identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, previous, current,
        changed: applicationChangedModelFields(previous, current),
      });
      return { identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, value: current };
    },
  );
  bindApplicationModelCommandOperation(facet.api.update, binding);
  observeApplicationOperationAuthority(facet.api.update, (authority) => binding.classify(authority));
}

function applicationChangedModelFields<TValue extends object>(
  previous: TValue,
  current: TValue,
): readonly Extract<keyof TValue, string>[] {
  const keys = Object.keys(current) as Extract<keyof TValue, string>[];
  return keys
    .filter((key) => JSON.stringify(Reflect.get(previous, key)) !== JSON.stringify(Reflect.get(current, key)))
    .sort((left, right) => left.localeCompare(right));
}

export function bindApplicationNativeDeleteOperation<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  commandModel: ApplicationModelBinding<import('drizzle-orm').InferSelectModel<TTable>, Record<string, never>>,
  defaultProcessor?: ApplicationProcessorOptions,
  policy?: {
    readonly options: ApplicationModelBeforeCommitOptions<import('./native-models.js').ApplicationModelDeleteInput<import('./native-models.js').ConventionalTableIdentity<TTable>>, import('drizzle-orm').InferSelectModel<TTable>>;
    readonly handler: ApplicationModelBeforeCommitHandler<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ApplicationModelDeleteInput<import('./native-models.js').ConventionalTableIdentity<TTable>>>;
  },
): void {
  type TValue = import('drizzle-orm').InferSelectModel<TTable>;
  type TIdentity = import('./native-models.js').ConventionalTableIdentity<TTable>;
  type TInput = import('./native-models.js').ApplicationModelDeleteInput<TIdentity>;
  type TTombstone = ApplicationModelDeleteEvent<TValue, TIdentity>['tombstone'];
  const facet = getRequiredDrizzleApplicationModelFacet(model);
  const nativeIdentity = commandModel.runtime.nativeRelational?.identity;
  const tupleIdentity = nativeIdentity?.tuple ? nativeIdentity : undefined;
  const generatedIdentity = tupleIdentity ? nativeTupleIdentityExpression(tupleIdentity, 'model.value') : 'model.identity';
  const policyModelSource = tupleIdentity
    ? "const policyModel = Object.create(model, { identity: { get: () => " + generatedIdentity + " } });" : 'const policyModel = model;';
  // typecast: the proxy preserves every command capability and replaces only the registered logical identity view.
  const policyTarget = <TTarget extends { readonly value: object }>(target: TTarget): TTarget => tupleIdentity
    ? Object.create(target, { identity: { get: () => nativeIdentityFromRow(tupleIdentity, target.value) } }) as TTarget : target;
  const contracts = applicationNativeDeleteContracts(model, Boolean(policy));
  const scopedIdentity = facet.identity.policy;
  const rowKey = (input: TInput) => {
    if (tupleIdentity) return withNativeIdentitySubject(facet.name, 'delete', () => encodeNativeIdentity(tupleIdentity, input.identity));
    if (scopedIdentity && (typeof input.identity !== 'string' || !input.identity.startsWith('archimancy.scoped-scalar.v1:'))) {
      throw new Error(`Native model ${facet.name}.delete requires a canonical scoped key.`);
    }
    return String(input.identity);
  };
  const rowKeySource = tupleIdentity ? nativeTupleKeySource(tupleIdentity, false, { model: facet.name, operation: 'delete' }) : scopedIdentity
    ? `(input) => { if (typeof input.identity !== 'string' || !input.identity.startsWith('archimancy.scoped-scalar.v1:')) throw new Error(${JSON.stringify(`Native model ${facet.name}.delete requires a canonical scoped key.`)}); return input.identity; }`
    : '(input) => String(input.identity)';
  const mutationOptions = applicationNativeMutationOptions(policy?.options, {
      // A deleteMany call is keyed by its rows' keys, in order, each checked as a single delete's key.
      key: (input: TInput) => {
        const identities: unknown = Reflect.get(input, 'identities');
        return Array.isArray(identities)
          ? applicationModelDeleteManyKey(identities.map(identity => rowKey({ identity } as TInput)))
          : rowKey(input);
      },
      missing: 'reject',
      events: [...applicationBeforeCommitEvents(policy?.options), contracts.event],
      __generatedEventBindings: { ModelDeleted: contracts.event },
      publicName: 'delete',
      __operation: 'delete',
      __generatedSources: {
        key: `(input) => { const rowKey = ${rowKeySource}; return Array.isArray(input.identities) ? ${JSON.stringify(applicationModelDeleteManyKeyPrefix)} + JSON.stringify(input.identities.map(identity => rowKey({ identity }))) : rowKey(input); }`,
        handler: `async (model, input, context) => {
  ${policy ? policyModelSource + '\n  await __archimancyRunBeforeCommit(() => __archimancyBeforeCommit(policyModel, input, context));' : ''}
  const tombstone = { identity: ${generatedIdentity}, deleted: true };
  context.emit(ModelDeleted, { operation: 'delete', identity: ${generatedIdentity}, previous: model.value, tombstone });
  model.delete();
  return tombstone;
}`,
      },
    }, defaultProcessor);
  const policyCallback = policy
    ? applicationBeforeCommitCallback(facet.name, 'delete', policy.handler, mutationOptions)
    : undefined;
  const binding = recordApplicationModelCommandGraph(
    state,
    commandModel,
    contracts.command,
    {
      ...mutationOptions,
      ...(policyCallback ? { __generatedBeforeCommit: policyCallback } : {}),
    },
    async (target, input, context): Promise<TTombstone> => {
      if (policy) {
        await runApplicationModelBeforeCommit(() => policy.handler(policyTarget(target), input, context));
      }
      const tombstone = { identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, deleted: true as const };
      context.emit(contracts.event, {
        operation: 'delete', identity: (tupleIdentity ? nativeIdentityFromRow(tupleIdentity, target.value) : target.identity) as TIdentity, previous: target.value, tombstone,
      });
      target.delete();
      return tombstone;
    },
  );
  bindApplicationModelCommandOperation(facet.api.delete, binding);
  observeApplicationOperationAuthority(facet.api.delete, (authority) => binding.classify(authority));
}

function applicationNativeMutationOptions<TInput extends object, TValue extends object>(
  policy: ApplicationModelBeforeCommitOptions<TInput, TValue> | undefined,
  generated: Pick<
    ApplicationModelCommandOptions<TInput, TValue>,
    | 'key'
    | 'idempotencyKey'
    | 'missing'
    | 'events'
    | 'publicName'
    | '__operation'
    | '__generatedSources'
    | '__generatedEventBindings'
  >,
  defaultProcessor?: ApplicationProcessorOptions,
): ApplicationModelCommandOptions<TInput, TValue> {
  const inferred = expandApplicationCallbackDependencies({
    calls: policy?.__generatedCalls,
    bindings: policy?.__generatedModelBindings,
    awaited: policy?.__generatedAwaitedCalls,
  });
  const providerEffects = inferred.providerBindings.filter(
    (binding) => binding.operation !== undefined,
  );
  if (providerEffects.length > 0) {
    throw new Error(
      `beforeCommit cannot call external provider operation(s) ${providerEffects
        .map((binding) => `${binding.identifier} (${binding.provider.interface}.${binding.operation?.member ?? '<unknown>'})`)
        .sort()
        .join(', ')}. beforeCommit is transaction-local; stage an event or command in the transaction outbox and perform the external effect from Stream.onEvent(...), Stream.onBatch(...), a task, or a workflow.`,
    );
  }
  for (const [identifier, candidate] of Object.entries(
    inferred.awaited,
  )) {
    const binding = applicationModelCommandBindingForOperation(candidate);
    const commandId =
      binding?.command
      ?? (
        candidate
        && typeof candidate === 'object'
        && Reflect.get(candidate, 'kind') === 'archimancyCommand'
        && typeof Reflect.get(candidate, 'id') === 'string'
          ? String(Reflect.get(candidate, 'id'))
          : undefined
      );
    if (commandId) {
      throw new Error(
        `beforeCommit cannot await staged application command ${commandId} through ${identifier}(...). The command has no result until the owning transaction commits; use void ${identifier}(...) to stage it intentionally.`,
      );
    }
  }
  const processor = policy?.processor ?? defaultProcessor;
  const generatedParticipants = inferred.calls.filter((candidate) =>
    Boolean(candidate && typeof candidate === 'object' && getApplicationModelFacet(candidate)),
  ) as ApplicationModelTransactionParticipant[];
  const generatedBindings = inferred.bindings;
  const generatedModelBindings = Object.fromEntries(
    Object.entries(generatedBindings).filter(([, candidate]) =>
      Boolean(candidate && getApplicationModelFacet(candidate)),
    ),
  ) as Readonly<Record<string, ApplicationModelTransactionParticipant>>;
  const inferredParticipants = [
    ...generatedParticipants,
    ...Object.values(generatedModelBindings),
  ];
  const transaction = policy?.transaction || inferredParticipants.length > 0
    ? (() => {
        const { outbox: _outbox, ...rest } = policy?.transaction ?? {};
        const models = [...(rest.models ?? []), ...inferredParticipants];
        return {
          ...rest,
          ...(models.length > 0 ? { models } : {}),
        };
      })()
    : undefined;
  return {
    ...policy,
    ...generated,
    history: policy?.history ?? true,
    ...(processor ? { processor } : {}),
    ...(transaction ? { transaction } : {}),
    ...(Object.keys(generatedBindings).length > 0
      ? { __generatedModelBindings: generatedBindings }
      : {}),
    ...(Object.keys(inferred.awaited).length > 0
      ? { __generatedAwaitedCalls: inferred.awaited }
      : {}),
  };
}

function applicationBeforeCommitEvents<TInput extends object, TValue extends object>(
  options: ApplicationModelBeforeCommitOptions<TInput, TValue> | undefined,
): readonly EventDefinition<object>[] {
  return [...(options?.events ?? []), ...(options?.transaction?.outbox ?? [])];
}

function applicationBeforeCommitCallback(
  modelName: string,
  operation: 'create' | 'update' | 'delete',
  handler: (...args: never[]) => unknown,
  options: Pick<
    ApplicationModelCommandOptions<object, object>,
    | '__generatedCalls'
    | '__generatedModelBindings'
    | '__generatedAwaitedCalls'
    | '__generatedEventBindings'
    | 'events'
    | 'transaction'
  >,
): SerializedApplicationCallback {
	const framework = applicationFrameworkCallbackSource(handler);
	if (framework) return framework;
	const cacheKey = `${modelName}:${operation}`;
	const cached = applicationBeforeCommitSourceCache.get(handler)?.get(cacheKey);
	if (cached) return cached;
  const inferred = expandApplicationCallbackDependencies({
    calls: options.__generatedCalls,
    bindings: options.__generatedModelBindings,
    awaited: options.__generatedAwaitedCalls,
  });
  const runtimeBindingIdentifiers = Object.entries(inferred.bindings)
    .flatMap(([identifier, candidate]) => {
      const runtimeBinding = Boolean(
        candidate
        && (
          (typeof candidate === 'object' && (
            getApplicationModelFacet(candidate)
            || Reflect.get(candidate, 'kind') === 'archimancyEvent'
            || Reflect.get(candidate, 'kind') === 'archimancyCommand'
          ))
          || applicationModelCommandBindingForOperation(candidate)
          || applicationQueryBindingForOperation(candidate)
        )
      );
      return runtimeBinding ? [identifier.split('.')[0] ?? identifier] : [];
    })
    .filter(
      (identifier, index, identifiers) =>
        /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)
        && identifiers.indexOf(identifier) === index,
    );
	const source = Function.prototype.toString.call(handler);
	const emittedIdentifiers = [...source.matchAll(/\.\s*emit\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g)]
		.map((match) => match[1])
		.filter((identifier): identifier is string => Boolean(identifier));
	const sentIdentifiers = [...source.matchAll(/\.\s*send\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g)]
		.map((match) => match[1])
		.filter((identifier): identifier is string => Boolean(identifier));
	const uniqueEmittedIdentifiers = [...new Set(emittedIdentifiers)];
	const uniqueSentIdentifiers = [...new Set(sentIdentifiers)];
	const explicitEventCount = Math.max(
		0,
		(options.events?.length ?? 0)
		- Object.keys(options.__generatedEventBindings ?? {}).length,
	);
	const explicitCommandCount = options.transaction?.commands?.length ?? 0;
	const declaredIdentifiers = [
		...(uniqueEmittedIdentifiers.length === explicitEventCount
			? uniqueEmittedIdentifiers
			: []),
		...(uniqueSentIdentifiers.length === explicitCommandCount
			? uniqueSentIdentifiers
			: []),
	];
	const injectedIdentifiers = [
		...runtimeBindingIdentifiers,
		...declaredIdentifiers,
	].filter((identifier, index, identifiers) =>
		identifiers.indexOf(identifier) === index);
	const serialized = serializeApplicationCallback({
    registrar: 'beforeCommit',
    argumentIndex: 1,
    property: 'handler',
    label: `Model ${modelName}.${operation}.beforeCommit(...)`,
    callback: handler,
    allowDeferredResolution: false,
    injectedIdentifiers,
  });
	const entries = applicationBeforeCommitSourceCache.get(handler) ?? new Map();
	entries.set(cacheKey, serialized);
	applicationBeforeCommitSourceCache.set(handler, entries);
  return serialized;
}

export function registerApplicationNativeCreateProcessor<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  database: ApplicationDatabaseBinding,
  name: string,
  options: ApplicationStreamProcessOptions,
  handler: import('./native-models.js').ApplicationModelCreateEventHandler<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>,
): ApplicationStreamProcessorBinding<ApplicationModelCreateEvent<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>> {
  const contracts = applicationNativeCreateContracts(model);
  return registerApplicationNativeProcessor(state, model, database, contracts.event, name, options, handler, (value) => String(value.identity));
}

export function registerApplicationNativeUpdateProcessor<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  database: ApplicationDatabaseBinding,
  name: string,
  options: ApplicationStreamProcessOptions,
  handler: import('./native-models.js').ApplicationModelUpdateEventHandler<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>,
): ApplicationStreamProcessorBinding<ApplicationModelUpdateEvent<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>> {
  const contracts = applicationNativeUpdateContracts(model);
  return registerApplicationNativeProcessor(state, model, database, contracts.event, name, options, handler, (value) => String(value.identity));
}

export function registerApplicationNativeDeleteProcessor<TTable extends AnyPgTable>(
  state: ApplicationNativeModelState,
  model: PromotedDrizzleTable<TTable>,
  database: ApplicationDatabaseBinding,
  name: string,
  options: ApplicationStreamProcessOptions,
  handler: import('./native-models.js').ApplicationModelDeleteEventHandler<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>,
): ApplicationStreamProcessorBinding<ApplicationModelDeleteEvent<import('drizzle-orm').InferSelectModel<TTable>, import('./native-models.js').ConventionalTableIdentity<TTable>>> {
  const contracts = applicationNativeDeleteContracts(model);
  return registerApplicationNativeProcessor(state, undefined, database, contracts.event, name, options, handler, (value) => String(value.identity));
}

export function registerApplicationNativeActionProcessor<TPayload extends object>(
  state: ApplicationNativeModelState,
  database: ApplicationDatabaseBinding,
  definition: EventDefinition<TPayload>,
  name: string,
  options: ApplicationStreamProcessOptions,
  handler: ApplicationStreamProcessHandler<TPayload>,
): ApplicationStreamProcessorBinding<TPayload> {
  return registerApplicationNativeProcessor(
    state,
    undefined,
    database,
    definition,
    name,
    options,
    handler,
    (value) => String(Reflect.get(value, 'identity')),
  );
}

function applicationUuidFromDurableMessageIdentity(messageId: string): string {
  const compact = messageId.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (compact.length < 32) {
    throw new Error(
      'Native model create cannot derive a UUID from its durable message identity.',
    );
  }
  const hex = compact.slice(-32);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((Number.parseInt(hex[16] ?? '0', 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20),
  ].join('-');
}

function registerApplicationNativeProcessor<TPayload extends object>(
  state: ApplicationNativeModelState,
  sourceModel: object | undefined,
  database: ApplicationDatabaseBinding,
  definition: EventDefinition<TPayload>,
  name: string,
  options: ApplicationStreamProcessOptions,
  handler: ApplicationStreamProcessHandler<TPayload>,
  partitionBy: (value: TPayload) => string,
): ApplicationStreamProcessorBinding<TPayload> {
  const streamKey = definition.id;
  let stream = state.modelLifecycleStreams.get(streamKey) as ApplicationStreamBinding<TPayload> | undefined;
  if (!stream) {
    stream = registerApplicationStream(state, definition, {
      database,
      retention: { maxAgeSeconds: 48 * 60 * 60, maxMessages: 10_000_000 },
      partitionBy,
      authorize: () => false,
    });
    state.modelLifecycleStreams.set(streamKey, stream as unknown as ApplicationStreamBinding<object>);
  }
  return sourceModel
    ? registerApplicationLifecycleStreamProcessor(
        state,
        name,
        stream,
        options,
        handler,
        sourceModel,
      )
    : registerApplicationStreamProcessor(state, name, stream, options, handler);
}
