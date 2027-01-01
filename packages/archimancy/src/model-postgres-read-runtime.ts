// typecast-file-boundary: PostgreSQL rows and opaque cursor handles are validated against registered model contracts before restoring declaration-time model generics.
import { canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import {
  type ApplicationExecutionContractErrorCode,
  createApplicationExecutionContractError,
} from './application-execution-contract-error.js';
import {
  applicationModelAggregateGroupLimit,
  applicationModelCommandParticipantQueryLimit,
} from './application-model-query-limits.js';
import type {
  ApplicationModelAggregateGroup,
  ApplicationModelAggregateOptions,
  ApplicationModelCommandParticipantClient,
  ApplicationModelCountOptions,
  ApplicationModelFindPage,
  ApplicationModelFindPageOptions,
  ApplicationModelObject,
  ApplicationModelQueryCursor,
  ApplicationModelQueryOptions,
  ApplicationModelQueryPage,
  ApplicationModelRef,
  ApplicationRuntimeModelContract,
} from './application-models.js';
import {
  applicationCommandCausalPrincipalId,
  applicationCommandPrincipal,
} from './command-principal.js';
import {
  activeApplicationNativeModelReadScope,
  bindApplicationNativeModelIdentity,
  bindApplicationNativeModelTransactionReader,
} from './native-model-execution.js';
import {
  assertRelationalQueryWithinBudget,
  currentRelationalQueryBudget,
  relationalTransactionTimeoutMs,
  remainingRelationalQueryBudgetMs,
} from './relational-runtime.js';
import {
  decodeNativeIdentity,
  encodeNativeIdentity,
  nativeIdentityFields,
  nativeIdentityFromRow,
  nativeIdentityPredicate,
  withNativeIdentitySubject,
} from './native-model-identity.js';
import { nativeModelRecordingClockFor } from './native-model-recording-clock.js';
import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  applicationManagedModelIdentityKey,
  installApplicationPostgresTransactionSettings,
} from './postgres-runtime-contract.js';

export interface PostgresModelTrustedContext {
  readonly values: Readonly<Record<string, JsonValue>>;
  readonly digest: string;
  readonly changeScopes?: Readonly<Record<string, string>>;
}

export interface PostgresModelRow {
  readonly id: string;
  readonly spec: unknown;
  readonly status: unknown;
  readonly revision: string;
}

export type PostgresNativeModelRow = Readonly<Record<string, unknown>>;

interface ParticipantPageCursorOrigin {
  readonly participant: object;
  readonly filter: string;
  readonly identity: unknown;
}

const participantPageCursors = new WeakMap<object, ParticipantPageCursorOrigin>();

function participantPageFilterIdentity(
  value: unknown,
  ancestors = new Set<object>(),
): JsonValue {
  if (value === null) return ['null'];
  if (typeof value === 'string' || typeof value === 'boolean') return [typeof value, value];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return ['number', Object.is(value, -0) ? '-0' : String(value)];
  }
  if (typeof value === 'bigint') return ['bigint', String(value)];
  if (!value || typeof value !== 'object' || ancestors.has(value)) {
    throw new TypeError('Invalid equality value.');
  }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new TypeError('Invalid equality date.');
    return ['date', value.toISOString()];
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return ['array', value.map((item) => participantPageFilterIdentity(item, ancestors))];
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Invalid equality object.');
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (
      Reflect.ownKeys(value).some((key) => typeof key !== 'string')
      || Object.values(descriptors).some((field) => !Object.hasOwn(field, 'value') || !field.enumerable)
    ) {
      throw new TypeError('Invalid equality field.');
    }
    return [
      'object',
      Object.keys(descriptors)
        .sort()
        .map((key) => [key, participantPageFilterIdentity(descriptors[key]?.value, ancestors)]),
    ];
  } finally {
    ancestors.delete(value);
  }
}

export function requiredNativeRelationalContract(
  model: ApplicationRuntimeModelContract,
): NonNullable<ApplicationRuntimeModelContract['nativeRelational']> {
  if (!model.nativeRelational) {
    throw new Error(`Native model ${model.name} is missing its relational storage contract.`);
  }
  return model.nativeRelational;
}

export function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function qualifiedModelTable(model: ApplicationRuntimeModelContract): string {
  const schema = model.nativeRelational?.schema;
  return schema
    ? `${quoteIdentifier(schema)}.${quoteIdentifier(model.tableName)}`
    : quoteIdentifier(model.tableName);
}

/** The predicate for `property: null` in a native filter: both NULL forms read back as `null`, so both match. */
export function nativeNullPredicate(
  column: { readonly column: string; readonly logicalType?: string },
): string {
  const name = quoteIdentifier(column.column);
  return column.logicalType === 'json'
    ? `(${name} IS NULL OR jsonb_typeof(${name}::jsonb) = 'null')`
    : `${name} IS NULL`;
}

export function commandTargetScope(tableName: string, targetKey: string): string {
  // PostgreSQL advisory locks already live inside one database authority.
  // The protected identity is the physical target, not a handler or promoted
  // model alias. This also serializes absence across different writers without
  // inserting an initializer row merely to obtain a row lock.
  return `target:v2:${canonicalJsonV1String([tableName, targetKey])}`;
}

export function recordingTargetScope(
  model: ApplicationRuntimeModelContract,
  targetKey: string,
): string {
  const native = model.nativeRelational;
  if (native?.identity.tuple) {
    withNativeIdentitySubject(model.name, 'fence', () => decodeNativeIdentity(native.identity, targetKey));
  }
  const physicalTable = model.nativeRelational?.identity.tuple
    ? canonicalJsonV1String([model.nativeRelational.schema ?? 'public', model.tableName])
    : model.tableName;
  return commandTargetScope(physicalTable, targetKey);
}

/**
 * Restore provider-native PostgreSQL values to the JSON/logical model
 * representation declared by the application schema. postgres.js returns
 * timestamptz/date columns as Date instances, while model events, durable
 * snapshots, and browser reads cross a JSON boundary and therefore use
 * canonical ISO strings.
 *
 * JSON/JSONB values may themselves contain arrays and objects, so normalize
 * recursively without coercing provider-specific non-plain values that should
 * still fail the model schema closed.
 */
export function normalizePostgresNativeModelValue(
  value: unknown,
  logicalType?: string,
): unknown {
  // postgres.js deliberately returns int8 values as strings so applications
  // cannot lose precision accidentally. Drizzle's `{ mode: "number" }`
  // declaration is the application's explicit request to decode that driver
  // representation as a number. The compiled runtime must preserve the same
  // behavior even though it reads rows through provider-neutral SQL.
  if (logicalType === 'number' && typeof value === 'string') {
    return Number(value);
  }
  // `{ mode: "bigint" }` declares a lossless int8. Drivers return a decimal
  // string (postgres.js) or a number when it is safe (PGlite); both are exact.
  if (
    logicalType === 'bigint'
    && (typeof value === 'string' ? /^-?[0-9]+$/u.test(value) : Number.isSafeInteger(value))
  ) {
    return BigInt(value as string | number);
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => normalizePostgresNativeModelValue(item));
  }
  if (
    value
    && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype
      || Object.getPrototypeOf(value) === null)
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        normalizePostgresNativeModelValue(item),
      ]),
    );
  }
  return value;
}

export function nativeRowToProperties(
  model: ApplicationRuntimeModelContract,
  row: PostgresNativeModelRow,
): object {
  const native = requiredNativeRelationalContract(model);
  return Object.fromEntries(
    native.columns.map(({ property, column, logicalType }) => [
      property,
      normalizePostgresNativeModelValue(Reflect.get(row, column), logicalType),
    ]),
  );
}

export async function managedModelDeletionPending(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  identity: string,
): Promise<boolean> {
  if (!model.managed) return false;
  const rows = await transaction.unsafe(
    `SELECT 1 FROM archimancy_managed_model_lifecycle
     WHERE application_id = $1 AND model_name = $2 AND identity_key = $3
       AND deletion_timestamp IS NOT NULL
     LIMIT 1`,
    [model.managed.applicationId, model.name, applicationManagedModelIdentityKey(identity)],
  );
  return Boolean(rows[0]);
}

export async function visibleManagedModelItems<TSpec extends object, TStatus extends object>(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  items: readonly ApplicationModelObject<TSpec, TStatus>[],
): Promise<readonly ApplicationModelObject<TSpec, TStatus>[]> {
  if (!model.managed || items.length === 0) return items;
  const identityKeys = items.map((item) => applicationManagedModelIdentityKey(item.id));
  const rows = await transaction.unsafe(
    `SELECT identity_key FROM archimancy_managed_model_lifecycle
     WHERE application_id = $1 AND model_name = $2
       AND identity_key = ANY($3::text[]) AND deletion_timestamp IS NOT NULL`,
    [model.managed.applicationId, model.name, identityKeys],
  );
  const deleting = new Set(rows.map((row) => String(row.identity_key)));
  return items.filter((item) => !deleting.has(applicationManagedModelIdentityKey(item.id)));
}

/**
 * How a transaction read locks the rows it returns: `true` takes them FOR UPDATE
 * (the transaction may delete them), `'no-key-update'` takes them FOR NO KEY UPDATE
 * (the transaction may change them but not their key, so a child row's foreign-key
 * check, which locks the parent FOR KEY SHARE, need not wait; PostgreSQL itself
 * escalates an UPDATE that does change a referenced key), `'share'` takes them
 * FOR SHARE (a read the decision depends on: concurrent readers proceed, writers
 * wait for the reader to commit), and `false` reads without a row lock.
 */
export type ApplicationModelRowLock = boolean | 'share' | 'no-key-update';

function rowLockClause(lock: ApplicationModelRowLock): string {
  return lock === 'share' ? ' FOR SHARE' : lock === 'no-key-update' ? ' FOR NO KEY UPDATE' : lock ? ' FOR UPDATE' : '';
}

export async function lockedModelObject<TSpec extends object, TStatus extends object>(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  targetKey: string,
  lock: ApplicationModelRowLock,
): Promise<ApplicationModelObject<TSpec, TStatus> | undefined> {
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    const predicate = withNativeIdentitySubject(model.name, 'read', () => nativeIdentityPredicate(native.identity, targetKey));
    const rows = await transaction.unsafe(
      `SELECT * FROM ${qualifiedModelTable(model)} WHERE ${predicate.sql}${rowLockClause(lock)}`,
      predicate.parameters as never[],
    );
    const row = rows[0] as PostgresNativeModelRow | undefined;
    if (!row) return undefined;
    const value = nativeRowToProperties(model, row) as TSpec;
    const identity = nativeIdentityFromRow(native.identity, value);
    if (
      await managedModelDeletionPending(
        transaction,
        model,
        encodeNativeIdentity(native.identity, identity),
      )
    ) {
      return undefined;
    }
    const revision = native.revision ? Reflect.get(value, native.revision.property) : undefined;
    return {
      id: encodeNativeIdentity(native.identity, identity),
      spec: value,
      ...(typeof revision === 'string' ? { revision } : {}),
    };
  }
  const rows = await transaction.unsafe(
    `SELECT id, spec, status, revision FROM ${qualifiedModelTable(model)} WHERE id = $1${rowLockClause(lock)}`,
    [targetKey],
  );
  // typecast: this fixed projection reads an Archimancy-owned model table contract.
  const row = rows[0] as PostgresModelRow | undefined;
  if (!row) {
    return undefined;
  }
  if (await managedModelDeletionPending(transaction, model, row.id)) {
    return undefined;
  }
  return {
    id: row.id,
    // typecast: the generated model table is schema-bound to TSpec/TStatus at the model binding.
    spec: row.spec as TSpec,
    // typecast: the generated table status column is schema-bound to TStatus at the model binding.
    ...(row.status ? { status: row.status as TStatus } : {}),
    revision: row.revision,
  };
}

export function prepareLockedModelObjectRows<TSpec extends object, TStatus extends object>(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'> & Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  query: Pick<ApplicationModelQueryOptions<TSpec>, 'where'> & { readonly limit: number },
  lock: ApplicationModelRowLock,
  after?: unknown,
): () => Promise<readonly ApplicationModelObject<TSpec, TStatus>[]> {
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    const parameters: unknown[] = [];
    const predicates = Object.entries(query.where ?? {}).map(([property, value]) => {
      const column = native.columns.find((candidate) => candidate.property === property);
      if (!column) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
          `archimancy-command-participant-query-field-invalid: Model ${model.name} has no declared property ${property}.`,
        );
      }
      if (value === undefined) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_VALUE_INVALID',
          `archimancy-command-participant-query-value-invalid: Model ${model.name}.${property} cannot compare undefined.`,
        );
      }
      if (value === null) return nativeNullPredicate(column);
      parameters.push(value);
      return `${quoteIdentifier(column.column)} = $${parameters.length}`;
    });
    if (after !== undefined) {
      if (native.identity.tuple) {
        if (typeof after !== 'string') {
          throw createApplicationExecutionContractError(
            'COMMAND_PARTICIPANT_PAGE_IDENTITY_INVALID',
            'archimancy-command-participant-page-identity-invalid: A tuple continuation requires its owning encoded identity.',
          );
        }
        const fields = nativeIdentityFields(native.identity);
        const values = withNativeIdentitySubject(model.name, 'page', () => decodeNativeIdentity(native.identity, after));
        const placeholders = values.map((value) => `$${parameters.push(value)}`);
        predicates.push(
          `(${fields.map((field) => quoteIdentifier(field.column)).join(', ')}) > (${placeholders.join(', ')})`,
        );
      } else {
        parameters.push(after);
        predicates.push(`${quoteIdentifier(native.identity.column)} > $${parameters.length}`);
      }
    }
    const where = predicates.length > 0 ? ` WHERE ${predicates.join(' AND ')}` : '';
    const statement = `SELECT * FROM ${qualifiedModelTable(model)}${where} ORDER BY ${nativeIdentityFields(native.identity)
      .map((field) => `${quoteIdentifier(field.column)} ASC`)
      .join(', ')} LIMIT ${query.limit}${rowLockClause(lock)}`;
    return async () => {
      const rows = await transaction.unsafe(statement, parameters as never[]);
      const items = rows.map((row) => {
        const value = nativeRowToProperties(model, row as PostgresNativeModelRow) as TSpec;
        const identity = nativeIdentityFromRow(native.identity, value);
        const revision = native.revision ? Reflect.get(value, native.revision.property) : undefined;
        return {
          id: encodeNativeIdentity(native.identity, identity),
          spec: value,
          ...(typeof revision === 'string' ? { revision } : {}),
        };
      });
      return items;
    };
  }
  const where = query.where && Object.keys(query.where).length > 0 ? ' WHERE spec @> $1::jsonb' : '';
  // Use the provider's JSONB encoder: a pre-serialized string is itself encoded
  // as a JSON string by postgres-js and cannot match an object containment filter.
  const parameters: unknown[] = where
    ? [transaction.json ? transaction.json(query.where) : JSON.stringify(query.where)]
    : [];
  const continuation = after === undefined ? '' : `${where ? ' AND' : ' WHERE'} id > $${parameters.push(after)}`;
  const statement = `SELECT id, spec, status, revision FROM ${qualifiedModelTable(model)}${where}${continuation} ORDER BY id ASC LIMIT ${query.limit}${rowLockClause(lock)}`;
  return async () => {
    const rows = await transaction.unsafe(statement, parameters);
    const items = rows.map((row) => {
      // postgres.js deliberately exposes a broad Row & Iterable<Row> result
      // shape; this query selects the complete durable model-row contract.
      const modelRow = row as unknown as PostgresModelRow;
      return {
        id: modelRow.id,
        spec: modelRow.spec as TSpec,
        ...(modelRow.status ? { status: modelRow.status as TStatus } : {}),
        revision: modelRow.revision,
      };
    });
    return items;
  };
}

export function prepareLockedModelObjects<TSpec extends object, TStatus extends object>(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'> & Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  query: ApplicationModelQueryOptions<TSpec> & { readonly limit: number },
  lock: ApplicationModelRowLock = true,
): () => Promise<ApplicationModelQueryPage<TSpec, TStatus>> {
  // A bounded 100-item selection needs one additional row to detect overflow.
  // Never silently truncate that sentinel or widen this into an unbounded scan.
  if (
    !Number.isSafeInteger(query.limit)
    || query.limit < 1
    || query.limit > applicationModelCommandParticipantQueryLimit
  ) {
    throw createApplicationExecutionContractError(
      'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID',
      `archimancy-command-participant-query-limit-invalid: Model ${model.name} requires a limit between 1 and 101 (including an optional lookahead row).`,
    );
  }
  if (query.cursor || (query.orderBy?.length ?? 0) > 0) {
    throw createApplicationExecutionContractError(
      'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
      `archimancy-command-participant-query-unsupported: Model ${model.name} transaction queries currently support only bounded equality filters.`,
    );
  }
  const readRows = prepareLockedModelObjectRows<TSpec, TStatus>(transaction, model, query, lock);
  return async () => ({ items: await visibleManagedModelItems(transaction, model, await readRows()) });
}

export async function lockedModelObjects<TSpec extends object, TStatus extends object>(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'> & Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  query: ApplicationModelQueryOptions<TSpec> & { readonly limit: number },
  lock: ApplicationModelRowLock = true,
): Promise<ApplicationModelQueryPage<TSpec, TStatus>> {
  return prepareLockedModelObjects<TSpec, TStatus>(transaction, model, query, lock)();
}

const jsonbAggregatePropertyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function assertPlainOptionsRecord(
  value: unknown,
  code: ApplicationExecutionContractErrorCode,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw createApplicationExecutionContractError(code, `${label} must be a plain object.`);
  }
  return value as Readonly<Record<string, unknown>>;
}

function buildModelEqualityPredicates(
  transaction: Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  where: Readonly<Record<string, unknown>> | undefined,
  parameters: unknown[],
): string[] {
  if (!where) return [];
  const entries = Object.entries(where);
  if (entries.length === 0) return [];
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    return entries.map(([property, value]) => {
      const column = native.columns.find((candidate) => candidate.property === property);
      if (!column) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
          `archimancy-command-participant-query-field-invalid: Model ${model.name} has no declared property ${property}.`,
        );
      }
      if (value === undefined) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_VALUE_INVALID',
          `archimancy-command-participant-query-value-invalid: Model ${model.name}.${property} cannot compare undefined.`,
        );
      }
      if (value === null) return nativeNullPredicate(column);
      parameters.push(value);
      return `${quoteIdentifier(column.column)} = $${parameters.length}`;
    });
  }
  for (const [property, value] of entries) {
    if (value === undefined) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_VALUE_INVALID',
        `archimancy-command-participant-query-value-invalid: Model ${model.name}.${property} cannot compare undefined.`,
      );
    }
  }
  parameters.push(transaction.json ? transaction.json(where) : JSON.stringify(where));
  return [`spec @> $${parameters.length}::jsonb`];
}

async function appendManagedDeletionPredicates(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  model: ApplicationRuntimeModelContract,
  predicates: string[],
  parameters: unknown[],
): Promise<void> {
  if (!model.managed) return;
  const deletingRows = await transaction.unsafe(
    `SELECT identity FROM archimancy_managed_model_lifecycle
     WHERE application_id = $1 AND model_name = $2 AND deletion_timestamp IS NOT NULL`,
    [model.managed.applicationId, model.name],
  );
  if (deletingRows.length === 0) return;
  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    if (native.identity.tuple) {
      const fields = nativeIdentityFields(native.identity);
      const tupleClauses = deletingRows.map((row) => {
        const encoded = typeof row.identity === 'string'
          ? row.identity
          : encodeNativeIdentity(native.identity, row.identity);
        const values = decodeNativeIdentity(native.identity, encoded);
        const placeholders = values.map((value) => `$${parameters.push(value)}`);
        return `(${placeholders.join(', ')})`;
      });
      predicates.push(
        `(${fields.map((field) => quoteIdentifier(field.column)).join(', ')}) NOT IN (${tupleClauses.join(', ')})`,
      );
      return;
    }
    const deletingIds = deletingRows.map((row) => String(row.identity));
    parameters.push(deletingIds);
    predicates.push(`NOT (${quoteIdentifier(native.identity.column)}::text = ANY($${parameters.length}::text[]))`);
    return;
  }
  const deletingIds = deletingRows.map((row) => String(row.identity));
  parameters.push(deletingIds);
  predicates.push(`NOT (id = ANY($${parameters.length}::text[]))`);
}

function validateAggregateFieldList(
  raw: unknown,
  label: string,
): readonly string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw createApplicationExecutionContractError(
      'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
      `archimancy-command-participant-aggregate-invalid: ${label} must be an array of field names.`,
    );
  }
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || item.length === 0) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
        `archimancy-command-participant-query-field-invalid: ${label} entries must be non-empty property names.`,
      );
    }
    if (seen.has(item)) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
        `archimancy-command-participant-aggregate-invalid: ${label} lists ${item} more than once.`,
      );
    }
    seen.add(item);
    fields.push(item);
  }
  return fields;
}

/** Exact equality-filtered row count executed directly in PostgreSQL without paging rows. */
export async function postgresModelCount(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'> & Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  options?: ApplicationModelCountOptions<object>,
): Promise<number> {
  let whereRecord: Readonly<Record<string, unknown>> | undefined;
  if (options !== undefined) {
    const validated = assertPlainOptionsRecord(
      options,
      'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
      `archimancy-command-participant-count-options-invalid: Model ${model.name} count options`,
    );
    if (validated.where !== undefined) {
      whereRecord = assertPlainOptionsRecord(
        validated.where,
        'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
        `archimancy-command-participant-count-where-invalid: Model ${model.name} count where filter`,
      );
    }
  }
  const parameters: unknown[] = [];
  const predicates = buildModelEqualityPredicates(transaction, model, whereRecord, parameters);
  await appendManagedDeletionPredicates(transaction, model, predicates, parameters);
  const whereClause = predicates.length > 0 ? ` WHERE ${predicates.join(' AND ')}` : '';
  const rows = await transaction.unsafe(
    `SELECT COUNT(*)::bigint AS count FROM ${qualifiedModelTable(model)}${whereClause}`,
    parameters as never[],
  );
  return Number(rows[0]?.count ?? 0);
}

/** Bounded grouped aggregate (`count` and numeric `sum`) executed directly in PostgreSQL. */
export async function postgresModelAggregate(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'> & Partial<Pick<ApplicationPostgresTransactionSql, 'json'>>,
  model: ApplicationRuntimeModelContract,
  options?: ApplicationModelAggregateOptions<object, string, string>,
): Promise<readonly ApplicationModelAggregateGroup<object, string, string>[]> {
  let whereRecord: Readonly<Record<string, unknown>> | undefined;
  let groupBy: readonly string[] = [];
  let sumFields: readonly string[] = [];
  let limit = applicationModelAggregateGroupLimit;
  if (options !== undefined) {
    const validated = assertPlainOptionsRecord(
      options,
      'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
      `archimancy-command-participant-aggregate-options-invalid: Model ${model.name} aggregate options`,
    );
    if (validated.where !== undefined) {
      whereRecord = assertPlainOptionsRecord(
        validated.where,
        'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
        `archimancy-command-participant-aggregate-where-invalid: Model ${model.name} aggregate where filter`,
      );
    }
    groupBy = validateAggregateFieldList(validated.groupBy, `Model ${model.name} aggregate groupBy`);
    sumFields = validateAggregateFieldList(validated.sum, `Model ${model.name} aggregate sum`);
    if (validated.limit !== undefined) {
      if (
        typeof validated.limit !== 'number'
        || !Number.isSafeInteger(validated.limit)
        || validated.limit < 1
        || validated.limit > applicationModelAggregateGroupLimit
      ) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID',
          `archimancy-command-participant-aggregate-limit-invalid: Model ${model.name} aggregate limit must be an integer between 1 and ${applicationModelAggregateGroupLimit}.`,
        );
      }
      limit = validated.limit;
    }
  }
  const parameters: unknown[] = [];
  const predicates = buildModelEqualityPredicates(transaction, model, whereRecord, parameters);
  await appendManagedDeletionPredicates(transaction, model, predicates, parameters);
  const whereClause = predicates.length > 0 ? ` WHERE ${predicates.join(' AND ')}` : '';

  if (model.storageShape === 'native-relational') {
    const native = requiredNativeRelationalContract(model);
    const groupColumns = groupBy.map((property) => {
      const column = native.columns.find((candidate) => candidate.property === property);
      if (!column) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
          `archimancy-command-participant-query-field-invalid: Model ${model.name} has no declared property ${property}.`,
        );
      }
      return column;
    });
    const sumColumns = sumFields.map((property) => {
      const column = native.columns.find((candidate) => candidate.property === property);
      if (!column) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
          `archimancy-command-participant-query-field-invalid: Model ${model.name} has no declared property ${property}.`,
        );
      }
      if (column.logicalType !== 'number' && column.logicalType !== 'bigint') {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
          `archimancy-command-participant-aggregate-sum-field-invalid: Model ${model.name}.${property} is not a numeric column.`,
        );
      }
      return column;
    });
    const selectParts: string[] = [
      ...groupColumns.map((col, idx) => `${quoteIdentifier(col.column)} AS "__group_${idx}"`),
      'COUNT(*)::bigint AS "__count"',
      ...sumColumns.map((col, idx) => `COALESCE(SUM(${quoteIdentifier(col.column)}), 0)::double precision AS "__sum_${idx}"`),
    ];
    const groupExprs = groupColumns.map((col) => quoteIdentifier(col.column));
    const groupClause = groupExprs.length > 0 ? ` GROUP BY ${groupExprs.join(', ')}` : '';
    const orderClause = groupExprs.length > 0
      ? ` ORDER BY ${groupExprs.map((expr) => `${expr} ASC NULLS FIRST`).join(', ')}`
      : '';
    const limitClause = groupExprs.length > 0 ? ` LIMIT ${limit + 1}` : '';
    const rows = await transaction.unsafe(
      `SELECT ${selectParts.join(', ')} FROM ${qualifiedModelTable(model)}${whereClause}${groupClause}${orderClause}${limitClause}`,
      parameters as never[],
    );
    if (groupExprs.length > 0 && rows.length > limit) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID',
        `archimancy-command-participant-aggregate-limit-exceeded: Model ${model.name} aggregate exceeded its bounded limit of ${limit} groups.`,
      );
    }
    return Object.freeze(rows.map((row) => {
      const group: Record<string, unknown> = {};
      for (let idx = 0; idx < groupColumns.length; idx++) {
        const col = groupColumns[idx]!;
        group[col.property] = normalizePostgresNativeModelValue(Reflect.get(row, `__group_${idx}`), col.logicalType);
      }
      const sum: Record<string, number> = {};
      for (let idx = 0; idx < sumColumns.length; idx++) {
        const col = sumColumns[idx]!;
        sum[col.property] = Number(Reflect.get(row, `__sum_${idx}`) ?? 0);
      }
      return Object.freeze({
        group: Object.freeze(group),
        count: Number(Reflect.get(row, '__count') ?? 0),
        sum: Object.freeze(sum),
      });
    }));
  }

  for (const property of [...groupBy, ...sumFields]) {
    if (!jsonbAggregatePropertyPattern.test(property)) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_FIELD_INVALID',
        `archimancy-command-participant-query-field-invalid: Model ${model.name} aggregate property ${property} is invalid.`,
      );
    }
  }
  const groupExprs = groupBy.map((property) => {
    const paramIndex = parameters.push(property);
    return `spec -> $${paramIndex}`;
  });
  const sumExprs = sumFields.map((property) => {
    const paramIndex = parameters.push(property);
    return `COALESCE(SUM((spec ->> $${paramIndex})::double precision), 0)`;
  });
  const selectParts: string[] = [
    ...groupExprs.map((expr, idx) => `${expr} AS "__group_${idx}"`),
    'COUNT(*)::bigint AS "__count"',
    ...sumExprs.map((expr, idx) => `${expr} AS "__sum_${idx}"`),
  ];
  const groupClause = groupExprs.length > 0 ? ` GROUP BY ${groupExprs.join(', ')}` : '';
  const orderClause = groupExprs.length > 0
    ? ` ORDER BY ${groupExprs.map((expr) => `${expr} ASC NULLS FIRST`).join(', ')}`
    : '';
  const limitClause = groupExprs.length > 0 ? ` LIMIT ${limit + 1}` : '';
  const rows = await transaction.unsafe(
    `SELECT ${selectParts.join(', ')} FROM ${qualifiedModelTable(model)}${whereClause}${groupClause}${orderClause}${limitClause}`,
    parameters as never[],
  );
  if (groupExprs.length > 0 && rows.length > limit) {
    throw createApplicationExecutionContractError(
      'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID',
      `archimancy-command-participant-aggregate-limit-exceeded: Model ${model.name} aggregate exceeded its bounded limit of ${limit} groups.`,
    );
  }
  return Object.freeze(rows.map((row) => {
    const group: Record<string, unknown> = {};
    for (let idx = 0; idx < groupBy.length; idx++) {
      group[groupBy[idx]!] = normalizePostgresNativeModelValue(Reflect.get(row, `__group_${idx}`));
    }
    const sum: Record<string, number> = {};
    for (let idx = 0; idx < sumFields.length; idx++) {
      sum[sumFields[idx]!] = Number(Reflect.get(row, `__sum_${idx}`) ?? 0);
    }
    return Object.freeze({
      group: Object.freeze(group),
      count: Number(Reflect.get(row, '__count') ?? 0),
      sum: Object.freeze(sum),
    });
  }));
}

/**
 * Keyset paging inside one transaction. A continuation belongs to the pager
 * (`participant`) that issued it and to its equality filter, so it never
 * crosses into another invocation or another filter. `lock` selects how the rows are locked.
 */
export function transactionModelFindPage(
  model: ApplicationRuntimeModelContract,
  assertScope: () => void,
  lock: ApplicationModelRowLock,
): (
  transaction: ApplicationPostgresTransactionSql,
  participant: object,
  options: ApplicationModelFindPageOptions<object>,
) => Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>> {
  return async (transaction, participant, options) => {
    const selectedIdentities: string[] = [];
    assertScope();
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
        'archimancy-command-participant-page-options-invalid: Page options must be a plain object.',
      );
    }
    const optionFields = Object.getOwnPropertyDescriptors(options);
    if (
      (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
      || Reflect.ownKeys(options).some(
        (key) => typeof key !== 'string' || !['where', 'limit', 'cursor'].includes(key),
      )
      || Object.values(optionFields).some((value) => !Object.hasOwn(value, 'value') || !value.enumerable)
    ) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED',
        `archimancy-command-participant-page-options-invalid: Model ${model.name} requires plain equality page options.`,
      );
    }
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_PAGE_LIMIT_INVALID',
        `archimancy-command-participant-page-limit-invalid: Model ${model.name} requires a page size between 1 and 100.`,
      );
    }
    // Snapshot the equality filter before the first await. Cursor identity binds
    // the filter's JSON semantics, never caller-controlled SQL or a row offset.
    const where = options.where === undefined ? {} : options.where;
    if (!where || typeof where !== 'object' || Array.isArray(where)) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID',
        `archimancy-command-participant-page-filter-invalid: Model ${model.name} requires a plain equality filter.`,
      );
    }
    const prototype = Object.getPrototypeOf(where);
    const descriptors = Object.getOwnPropertyDescriptors(where);
    if (
      (prototype !== Object.prototype && prototype !== null)
      || Reflect.ownKeys(where).some((key) => typeof key !== 'string')
      || Object.values(descriptors).some(
        (value) => !Object.hasOwn(value, 'value') || !value.enumerable || value.value === undefined,
      )
    ) {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID',
        `archimancy-command-participant-page-filter-invalid: Model ${model.name} requires a plain equality filter.`,
      );
    }
    let snapshot: Record<string, unknown>;
    let filter: string;
    try {
      snapshot = structuredClone(
        Object.fromEntries(Object.entries(descriptors).map(([key, value]) => [key, value.value])),
      );
      filter = canonicalJsonV1String(participantPageFilterIdentity(snapshot));
      // Envelope storage uses JSONB, unlike native scalar columns. Validate its
      // encoder domain before selecting so bigint cannot escape as an ordinary
      // serialization TypeError after the deterministic page guard.
      if (model.storageShape !== 'native-relational') JSON.stringify(snapshot);
    } catch {
      throw createApplicationExecutionContractError(
        'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID',
        `archimancy-command-participant-page-filter-invalid: Model ${model.name} requires finite scalar, date, bigint or JSON equality values.`,
      );
    }
    let after: unknown;
    if (options.cursor !== undefined) {
      const cursor = options.cursor;
      const origin = cursor && typeof cursor === 'object' ? participantPageCursors.get(cursor) : undefined;
      if (!origin || origin.participant !== participant || origin.filter !== filter) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_PAGE_CURSOR_INVALID',
          `archimancy-command-participant-page-cursor-invalid: Model ${model.name} requires its own active equality-filter continuation.`,
        );
      }
      after = origin.identity;
    }
    const limit = options.limit;
    const readRows = prepareLockedModelObjectRows<object, object>(
      transaction,
      model,
      { where: snapshot, limit: limit + 1 },
      lock,
      after,
    );
    const readPage = async () => {
      assertScope();
      const rows = await readRows();
      for (const row of rows) selectedIdentities.push(recordingTargetScope(model, row.id));
      assertScope();
      const selected = rows.slice(0, limit);
      const items = await visibleManagedModelItems(transaction, model, selected);
      assertScope();
      const last = selected.at(-1);
      if (rows.length <= limit || !last) return { items };
      // The key advances over raw selected rows even when lifecycle visibility
      // suppresses them. Native identities retain their declared logical type.
      const nativeIdentity = model.storageShape === 'native-relational'
        ? requiredNativeRelationalContract(model).identity
        : undefined;
      const identity = nativeIdentity?.tuple
        ? last.id
        : nativeIdentity
          ? Reflect.get(last.spec, nativeIdentity.property)
          : last.id;
      if (identity === undefined || identity === null) {
        throw createApplicationExecutionContractError(
          'COMMAND_PARTICIPANT_PAGE_IDENTITY_INVALID',
          `archimancy-command-participant-page-identity-invalid: Model ${model.name} has no continuation identity.`,
        );
      }
      const nextCursor = Object.freeze({}) as ApplicationModelQueryCursor;
      participantPageCursors.set(nextCursor, { participant, filter, identity: structuredClone(identity) });
      return { items, nextCursor };
    };
    const clock = nativeModelRecordingClockFor(transaction);
    return clock ? clock.query(readPage, assertScope, () => selectedIdentities) : readPage();
  };
}

/** @internal Shared owning-transaction RLS installation, never context admission. */
export async function installCommandTrustedContexts(
  transaction: ApplicationPostgresTransactionSql,
  models: readonly ApplicationRuntimeModelContract[],
  context: PostgresModelTrustedContext | undefined,
): Promise<void> {
  const principal = applicationCommandPrincipal(context);
  // Install the actor setting on every transaction. An explicit empty value
  // prevents a pooled connection from retaining an earlier actor if this
  // command has no admitted principal; model defaults use NULLIF to fail
  // actor-owned NOT NULL columns closed in that case.
  const installed = new Map<string, string>([
    ['archimancy.principal.id', principal?.id ?? ''],
    ['archimancy.principal.causal_id', applicationCommandCausalPrincipalId(principal) ?? ''],
  ]);
  const settings = new Map<string, { readonly value: string; readonly model: string; readonly context: string }>();
  for (const model of models) {
    const access = model.nativeRelational?.access;
    if (!access) continue;
    const value = context?.values[access.context];
    if (value === undefined) {
      throw new Error(
        `archimancy-command-trusted-context-missing: Native model ${model.name} requires trusted context ${access.context}.`,
      );
    }
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    const previous = settings.get(access.setting);
    if (previous && previous.value !== serialized) {
      throw new Error(
        `archimancy-command-trusted-context-conflict: Models ${previous.model} and ${model.name} bind PostgreSQL setting ${access.setting} from incompatible trusted contexts ${previous.context} and ${access.context}.`,
      );
    }
    settings.set(access.setting, { value: serialized, model: model.name, context: access.context });
  }
  for (const [setting, binding] of settings) installed.set(setting, binding.value);
  // A transaction installs its admitted context once: later model calls under the same context issue no statement.
  await installApplicationPostgresTransactionSettings(transaction, installed);
}

export async function installCommandTrustedContext(
  transaction: ApplicationPostgresTransactionSql,
  model: ApplicationRuntimeModelContract,
  context: PostgresModelTrustedContext | undefined,
): Promise<void> {
  await installCommandTrustedContexts(transaction, [model], context);
}

/**
 * A framework reader pages like its get and find: without row locks, under the admitted context, and only inside
 * the invocation that installed it. Its continuations belong to that invocation (and model and filter).
 */
function invocationReaderFindPage(
  model: ApplicationRuntimeModelContract,
  client: ApplicationModelCommandParticipantClient,
  read: <TResult>(
    model: ApplicationRuntimeModelContract,
    operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>,
  ) => Promise<TResult>,
  assertNoStagedQuery?: (modelName: string) => void,
): (options: ApplicationModelFindPageOptions<object>) => Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>> {
  const participants = new WeakMap<object, object>();
  return (options) => {
    const scope = activeApplicationNativeModelReadScope(model.name, client);
    if (!scope) {
      throw new Error(
        `archimancy-command-participant-expired: Model ${model.name} reader is no longer owned by an active managed callback.`,
      );
    }
    let participant = participants.get(scope);
    if (!participant) {
      participant = Object.freeze({});
      participants.set(scope, participant);
    }
    const owner = participant;
    const page = transactionModelFindPage(
      model,
      () => {
        if (activeApplicationNativeModelReadScope(model.name, client) !== scope) {
          throw new Error(
            `archimancy-command-participant-expired: Model ${model.name} reader is no longer owned by an active managed callback.`,
          );
        }
        assertNoStagedQuery?.(model.name);
      },
      false,
    );
    return read(model, (transaction) => page(transaction, owner, options));
  };
}

const hasTransactionTimeoutBySql = new WeakMap<object, boolean>();
const appliedBudgetTimeoutByTx = new WeakMap<object, { readonly statementTimeoutMs: number; readonly transactionTimeoutMs: number }>();

/**
 * Closed-query-safe lock-free model readers over an existing PostgreSQL client or transaction.
 * Unlike `applicationPostgresModelReadClients` with a URL string, this helper never loads
 * a PostgreSQL driver module dynamically, so query gateways remain closed-query compliant.
 */
export function applicationPostgresSqlModelReadClients(
  sql: ApplicationPostgresSql | ApplicationPostgresTransactionSql,
  models: readonly ApplicationRuntimeModelContract[],
  context?: PostgresModelTrustedContext,
  options?: { readonly assertNoStagedQuery?: (modelName: string) => void },
): Readonly<Record<string, ApplicationModelCommandParticipantClient>> {
  if (models.length === 0) return Object.freeze({});
  const read = async <TResult>(
    model: ApplicationRuntimeModelContract,
    operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>,
  ): Promise<TResult> => {
    const budget = currentRelationalQueryBudget();
    assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
    const remainingMs = remainingRelationalQueryBudgetMs(budget?.deadlineMs);
    const applyBudgetTimeout = async (transaction: ApplicationPostgresTransactionSql) => {
      if (remainingMs === undefined) return;
      assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
      const boundedMs = Math.max(1, remainingMs);
      const transactionTimeoutMs = relationalTransactionTimeoutMs(boundedMs);
      const last = appliedBudgetTimeoutByTx.get(transaction);
      if (
        last !== undefined
        && boundedMs <= last.statementTimeoutMs
        && transactionTimeoutMs <= last.transactionTimeoutMs
        && boundedMs > last.statementTimeoutMs - 250
        && boundedMs * 2 > last.statementTimeoutMs
        && transactionTimeoutMs > last.transactionTimeoutMs - 250
      ) {
        return;
      }
      const hasTransactionTimeout = hasTransactionTimeoutBySql.get(sql);
      if (hasTransactionTimeout === false) {
        await transaction.unsafe(
          "SELECT pg_catalog.set_config('statement_timeout', $1, true)",
          [`${boundedMs}ms`],
        );
      } else if (hasTransactionTimeout === true) {
        await transaction.unsafe(
          "SELECT pg_catalog.set_config('statement_timeout', $1, true), pg_catalog.set_config('transaction_timeout', $2, true)",
          [`${boundedMs}ms`, `${transactionTimeoutMs}ms`],
        );
      } else {
        const rows = await transaction.unsafe(
          "SELECT pg_catalog.set_config('statement_timeout', $1, true), CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_settings WHERE name = 'transaction_timeout') THEN pg_catalog.set_config('transaction_timeout', $2, true) END AS transaction_timeout",
          [`${boundedMs}ms`, `${transactionTimeoutMs}ms`],
        );
        const first = rows[0];
        if (first && typeof first === 'object' && 'transaction_timeout' in first) {
          hasTransactionTimeoutBySql.set(sql, first.transaction_timeout !== null && first.transaction_timeout !== undefined);
        }
      }
      appliedBudgetTimeoutByTx.set(transaction, { statementTimeoutMs: boundedMs, transactionTimeoutMs });
    };
    if (!context && remainingMs === undefined) {
      return operation(sql as ApplicationPostgresTransactionSql);
    }
    if ('begin' in sql && typeof sql.begin === 'function') {
      return sql.begin(async (transaction) => {
        await applyBudgetTimeout(transaction);
        if (context) await installCommandTrustedContext(transaction, model, context);
        assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
        return operation(transaction);
      });
    }
    const transaction = sql as ApplicationPostgresTransactionSql;
    await applyBudgetTimeout(transaction);
    if (context) await installCommandTrustedContext(transaction, model, context);
    assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
    return operation(transaction);
  };
  const clients: Record<string, ApplicationModelCommandParticipantClient> = {};
  const mutationError = () => {
    throw new Error(
      'archimancy-function-native-read-client-mutation: Direct model reads cannot mutate outside a durable Model.edit or model operation boundary.',
    );
  };
  for (const model of models) {
    const client: ApplicationModelCommandParticipantClient = Object.freeze({
      get: (reference: ApplicationModelRef) => read(
        model,
        (transaction) => lockedModelObject<object, object>(transaction, model, reference.id, false),
      ),
      query: (
        queryOptions: ApplicationModelQueryOptions<object> & { readonly limit: number },
      ) => read(
        model,
        (transaction) => lockedModelObjects<object, object>(transaction, model, queryOptions, false),
      ),
      findPage: (pageOptions: ApplicationModelFindPageOptions<object>) => readerFindPage(pageOptions),
      count: (countOptions?: ApplicationModelCountOptions<object>) => {
        options?.assertNoStagedQuery?.(model.name);
        return read(model, (transaction) => postgresModelCount(transaction, model, countOptions));
      },
      aggregate: (aggregateOptions?: ApplicationModelAggregateOptions<object, string, string>) => {
        options?.assertNoStagedQuery?.(model.name);
        return read(model, (transaction) => postgresModelAggregate(transaction, model, aggregateOptions));
      },
      create: mutationError,
      patch: mutationError,
      delete: mutationError,
    });
    const readerFindPage = invocationReaderFindPage(model, client, read, options?.assertNoStagedQuery);
    clients[model.name] = bindApplicationNativeModelTransactionReader(client);
  }
  for (const model of models) {
    const client = clients[model.name];
    if (client && model.storageShape === 'native-relational' && model.nativeRelational) {
      bindApplicationNativeModelIdentity(
        client,
        model.nativeRelational.identity,
        model.nativeRelational.columns.find(
          (column) => column.property === model.nativeRelational?.identity.property,
        )?.logicalType,
      );
    }
  }
  return Object.freeze(clients);
}
