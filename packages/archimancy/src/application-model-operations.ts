// typecast-file-boundary: operation records, targets and request schemas are product tables and ArkType values recovered from the closed, registration-checked operation contract.
import { deferredRecord } from '@archimancy/core';
import { type as arkType, type Type } from 'arktype';
import { createSelectSchema } from 'drizzle-arktype';
import { eq, getTableColumns, getTableName, type InferSelectModel } from 'drizzle-orm';
import type { AnyPgTable, PgColumn } from 'drizzle-orm/pg-core';
import type { SerializedApplicationCallback } from './application-callback.js';

/**
 * Model-scoped domain operations.
 *
 * `Model.operation(name, options, handler)` declares one idempotent domain
 * operation on the model it mutates (its target). The operation is the create
 * of its record model: the record's identity is the operation identity and the
 * idempotency key, so the existing command kernel replays the original result
 * and refuses the same identity with different input. Around the handler the
 * framework owns the request digest, the principal and time stamps, the
 * generation fence, the typed rejection outcome and the single staged write of
 * the target, and it keeps both the record and the target writable only by the
 * operation.
 *
 * The record is the retained receipt. Exposing it is opt-in: declare a view on
 * the record model whose callback returns `readApplicationModelOperationReceipt(...)`
 * with the output `applicationModelOperationReceipt(Record).output`.
 */

export {
  type ApplicationModelOperationContext,
  type ApplicationModelOperationContract,
  type ApplicationModelOperationFenceRejection,
  type ApplicationModelOperationHandler,
  type ApplicationModelOperationRequestDigestConfig,
  type ApplicationModelOperationRequestDigestOption,
  type ApplicationModelOperationTarget,
  applicationModelOperationFenceRejections,
  applicationModelOperationGenerationLimit,
  applicationModelOperationRequestDigest,
  applicationModelOperationStampProperties,
  runApplicationModelOperation,
} from './application-model-operation-runtime.js';

/** Top-level request properties of an operation input schema (an object type). */
export function applicationModelOperationInputProperties(label: string, input: unknown): readonly string[] {
  const schema = input && (typeof input === 'object' || typeof input === 'function')
    && typeof Reflect.get(input, 'toJsonSchema') === 'function'
    ? (input as Type<object>).toJsonSchema() as { readonly type?: unknown; readonly properties?: Readonly<Record<string, unknown>> }
    : undefined;
  if (!schema || schema.type !== 'object' || !schema.properties) {
    throw new Error(`ARCHIMANCY_MODEL_OPERATION_INPUT_INVALID: ${label} input must be an ArkType object schema of the request properties.`);
  }
  return Object.freeze(Object.keys(schema.properties));
}

/**
 * The operation command input: exactly the record identity plus the request,
 * closed. Outcome, stamp and other record columns cannot be submitted.
 */
export function applicationModelOperationCommandInput(
  facet: { readonly name: string; readonly identity: { readonly fields: readonly string[] }; readonly schema: { readonly insert: unknown } },
  input: unknown,
): Type<object> {
  const identity = facet.identity.fields[0];
  if (!identity || facet.identity.fields.length !== 1) {
    throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECORD_IDENTITY_INVALID: operation record ${facet.name} needs one scalar identity.`);
  }
  // typecast: a native model insert schema and the authored request are ArkType object types.
  const identitySchema = (facet.schema.insert as Type<object>).pick(identity as never);
  return identitySchema.merge(input as never).onUndeclaredKey('reject') as unknown as Type<object>;
}

const frameworkCallbackSources = new WeakMap<object, SerializedApplicationCallback>();

/** The serialized form of a framework-generated or already-prepared callback, when it is one. */
export function applicationFrameworkCallbackSource(callback: unknown): SerializedApplicationCallback | undefined {
  return callback && typeof callback === 'function' ? frameworkCallbackSources.get(callback) : undefined;
}

/**
 * Keeps the source of an authored operation handler serialized at its own
 * `Model.operation(...)` call site. Without compiler instrumentation the source
 * is found from the call stack, which must still contain that call.
 */
export function prepareApplicationModelOperationCallback(callback: object, serialized: SerializedApplicationCallback): void {
  frameworkCallbackSources.set(callback, serialized);
}

/**
 * A conventional mutation policy that refuses every direct call: the record and
 * target of a declared operation change only through the operation.
 */
export function applicationModelOperationWriteRefusal(model: string, operation: 'create' | 'update' | 'delete', owner: string) {
  const message = `ARCHIMANCY_MODEL_OPERATION_OWNED: ${model}.${operation} is written only by the declared operation ${owner}.`;
  const refuse = () => { throw new Error(message); };
  frameworkCallbackSources.set(refuse, Object.freeze({ source: `() => { throw new Error(${JSON.stringify(message)}); }` }));
  return refuse;
}

function operationRecordIdentity(record: AnyPgTable): readonly [string, PgColumn] {
  const primary = Object.entries(getTableColumns(record)).filter(([, column]) => column.primary);
  const [only] = primary;
  if (!only || primary.length !== 1) {
    throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECORD_IDENTITY_INVALID: operation record ${getTableName(record)} needs one primary-key column.`);
  }
  return only;
}

/**
 * The retained receipt read contract of an operation record: input `{ <identity> }`
 * and output `{ status: 'retained-operation', operation: <record row> } | null`.
 * Declare it on a view of the record to opt into the receipt read.
 */
export function applicationModelOperationReceipt<TRecordTable extends AnyPgTable>(record: TRecordTable) {
  const [identity, column] = operationRecordIdentity(record);
  // Both schemas are built on first read and memoized.
  return deferredRecord({
    // typecast: the identity property name is only known from the record table.
    input: () => arkType({ [identity]: column.columnType === 'PgUUID' ? 'string.uuid' : 'string >= 1 & string <= 256', '+': 'reject' } as never) as unknown as Type<ApplicationModelOperationReceiptInput<TRecordTable>>,
    output: () => arkType({ status: "'retained-operation'", operation: createSelectSchema(record), '+': 'reject' }).or('null') as unknown as Type<ApplicationModelOperationReceipt<InferSelectModel<TRecordTable>> | null>,
  });
}

/** The receipt read input: the record identity (`id` for a conventional record). */
export type ApplicationModelOperationReceiptInput<TRecordTable extends AnyPgTable> =
  Readonly<Record<'id' extends keyof InferSelectModel<TRecordTable> ? 'id' : string, string>>;

export interface ApplicationModelOperationReceipt<TRecord> {
  readonly status: 'retained-operation';
  readonly operation: TRecord;
}

/**
 * Reads one retained receipt by its operation identity from the caller's
 * selected database client. The caller's view owns read authority; the record
 * is written only by its operation, so the row is returned as retained, with
 * timestamps in ISO form.
 */
export async function readApplicationModelOperationReceipt<TRecordTable extends AnyPgTable>(
  record: TRecordTable,
  input: Readonly<Record<string, unknown>>,
  database: unknown,
): Promise<ApplicationModelOperationReceipt<InferSelectModel<TRecordTable>> | null> {
  const [identity, column] = operationRecordIdentity(record);
  const id = input[identity];
  if (typeof id !== 'string' || !id) throw new Error(`ARCHIMANCY_MODEL_OPERATION_RECEIPT_INPUT_INVALID: ${getTableName(record)} receipts are read by ${identity}.`);
  // typecast: the caller passes its view's Drizzle client for the record's database.
  const client = database as { select(): { from(table: AnyPgTable): { where(condition: unknown): { limit(count: number): Promise<readonly Record<string, unknown>[]> } } } };
  const [row] = await client.select().from(record).where(eq(column, id)).limit(1);
  if (!row) return null;
  const columns = getTableColumns(record);
  const operation = Object.fromEntries(Object.entries(row).map(([property, value]) => {
    const type = columns[property]?.columnType;
    const timestamp = (type === 'PgTimestampString' || type === 'PgTimestamp') && value !== null && value !== undefined;
    return [property, timestamp ? new Date(value as string | Date).toISOString() : value];
  }));
  return Object.freeze({ status: 'retained-operation' as const, operation: Object.freeze(operation) as InferSelectModel<TRecordTable> });
}
