import {
  type ApplicationFeedStoreTransaction,
  type ApplicationModelAggregateGroup,
  type ApplicationModelAggregateOptions,
  type ApplicationModelCommandParticipantClient,
  type ApplicationModelCountOptions,
  type ApplicationModelFindPage,
  type ApplicationModelFindPageOptions,
  type ApplicationModelObject,
  type ApplicationModelQueryCursor,
  type ApplicationModelQueryOptions,
  type ApplicationModelQueryPage,
  applicationModelAggregateGroupLimit,
  createDeterministicApplicationFeedStore,
  type DeterministicApplicationFeedStore,
} from '@archimancy/archimancy';
import {
  type ApplicationModelOperationCheckpoint,
  applicationModelOperationDeclaration,
  registerApplicationModelOperationCheckpoint,
  runApplicationModelOperation,
  withApplicationNativeModelTestingRuntime,
} from '@archimancy/archimancy/native-model-testing-runtime';
import { type ApplicationPrincipal, canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';

export interface DeterministicNativeModelRow<TValue extends object = object> {
  readonly id: string;
  readonly value: TValue;
  readonly revision?: string;
}

export interface DeterministicNativeModelEvent {
  readonly commandId: string;
  readonly contractId: string;
  readonly payload: Readonly<Record<string, JsonValue>>;
  readonly recordedAt: string;
  readonly sequence: number;
}

export interface DeterministicNativeModelInvocation<TResult> {
  readonly commandId: string;
  readonly now: string;
  readonly attempt?: number;
  readonly trustedContext?: Readonly<Record<string, JsonValue>>;
  readonly operation: () => TResult | Promise<TResult>;
}

export interface DeterministicNativeModelInvocationResult<TResult> {
  readonly output: TResult;
  readonly events: readonly DeterministicNativeModelEvent[];
}

export interface DeterministicNativeModelOperationOptions {
  readonly now: string;
  readonly principal?: ApplicationPrincipal;
  readonly trustedContext?: Readonly<Record<string, JsonValue>>;
}

export interface DeterministicNativeModelOperationResult<TRecord extends object = object> {
  /** The retained record (receipt) of the operation. */
  readonly record: TRecord;
  /** True when the same identity and request replayed the original record. */
  readonly replayed: boolean;
}

export interface DeterministicNativeModelOperationRuntime {
  execute<TResult>(
    invocation: DeterministicNativeModelInvocation<TResult>,
  ): Promise<DeterministicNativeModelInvocationResult<TResult>>;
  /**
   * Submits one declared `Model.operation(...)` (its returned operation) with
   * `{ <record identity>, ...request }`. The record identity is the idempotency
   * key: the same request replays the retained record, a different one is refused.
   */
  operate<TRecord extends object = object>(
    operation: unknown,
    input: Readonly<Record<string, unknown>>,
    options: DeterministicNativeModelOperationOptions,
  ): Promise<DeterministicNativeModelOperationResult<TRecord>>;
  row<TValue extends object = object>(
    model: string,
    id: string,
  ): DeterministicNativeModelRow<TValue> | undefined;
  rows<TValue extends object = object>(
    model: string,
  ): readonly DeterministicNativeModelRow<TValue>[];
  events(): readonly DeterministicNativeModelEvent[];
}

type StoredRow = {
  readonly id: string;
  readonly value: object;
  readonly revision: string;
};

type StoredModels = Map<string, Map<string, StoredRow>>;

type StoredCommandEnvelope = {
  readonly now: string;
  attempt: number;
};

/**
 * Runs actual application-authored native-model functions against a bounded,
 * deterministic transaction fixture.
 *
 * The fixture installs the same model/edit-context/effect authorities as a
 * managed runtime, serializes invocations, and atomically commits staged rows
 * and typed events. It is source-test evidence only: it does not claim
 * PostgreSQL, provider, restart, or distributed-runtime qualification.
 */
export function createDeterministicNativeModelOperationRuntime(
  initial: Readonly<
    Record<string, readonly DeterministicNativeModelRow[]>
  >,
): DeterministicNativeModelOperationRuntime {
  let committed = initialModels(initial);
  const committedEvents: DeterministicNativeModelEvent[] = [];
  const commandEnvelopes = new Map<string, StoredCommandEnvelope>();
  let tail: Promise<void> = Promise.resolve();

  const execute = <TResult>(
    invocation: DeterministicNativeModelInvocation<TResult>,
  ): Promise<DeterministicNativeModelInvocationResult<TResult>> => executeWith(invocation, () => invocation.operation());

  const executeWith = async <TResult>(
    invocation: DeterministicNativeModelInvocation<TResult>,
    body: (
      clients: Readonly<Record<string, ApplicationModelCommandParticipantClient>>,
      now: string,
      helpers: {
        readonly emit: (contract: { readonly id: string }, payload: object) => void;
        readonly checkpoint: ApplicationModelOperationCheckpoint;
      },
    ) => TResult | Promise<TResult>,
  ): Promise<DeterministicNativeModelInvocationResult<TResult>> => {
    validateInvocation(invocation);
    const prior = tail;
    let release = (): void => undefined;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      const envelope = retainCommandEnvelope(commandEnvelopes, invocation);
      const staged = cloneModels(committed);
      const stagedEvents: DeterministicNativeModelEvent[] = [];
      let mutationSequence = 0;
      const clients = modelClients(staged, () =>
        `${invocation.commandId}:${mutationSequence++}`,
      );
      const context = Object.freeze({
        commandId: invocation.commandId,
        attempt: envelope.attempt,
        now: envelope.now,
        recordingTime: async () => { throw new Error('Deterministic native-model fixture has no owning PostgreSQL recording clock.'); },
        id: (scope = 'default') => `${invocation.commandId}:${scope}`,
      });
      const emitStagedEvent = (contract: { readonly id: string }, payload: object) => {
        const schema = Reflect.get(contract, 'payload');
        if (!schema) {
          throw new Error(
            `Deterministic native-model event ${contract.id} has no declared payload schema.`,
          );
        }
        // typecast: managed effects accept only object payloads; the schema decoder below proves their JSON representation.
        const payloadJson = payload as JsonValue;
        const validated = normalizeSchema<object>(
          schema,
          `${contract.id}.payload`,
        ).validate(payloadJson);
        if (!validated.ok) {
          throw new Error(
            `Deterministic native-model event ${contract.id} payload is invalid: ${validated.error.message}`,
          );
        }
        const event: DeterministicNativeModelEvent = Object.freeze({
          commandId: invocation.commandId,
          contractId: contract.id,
          payload: frozenJsonObject(validated.value),
          recordedAt: envelope.now,
          sequence: stagedEvents.length,
        });
        stagedEvents.push(event);
        return Object.freeze({
          kind: 'applicationStagedEffect' as const,
          effect: 'event' as const,
          contract: contract.id,
          sequence: event.sequence,
        });
      };
      const checkpoint: ApplicationModelOperationCheckpoint = {
        async begin() {
          const modelsSnapshot = cloneModels(staged);
          const eventsStart = stagedEvents.length;
          return {
            async release() {},
            async rollback() {
              for (const [modelName, rows] of staged) {
                rows.clear();
                const snapshotRows = modelsSnapshot.get(modelName);
                if (snapshotRows) {
                  for (const [rowId, row] of snapshotRows) {
                    rows.set(rowId, row);
                  }
                }
              }
              stagedEvents.length = eventsStart;
            },
          };
        },
      };
      const output = await withApplicationNativeModelTestingRuntime(
        {
          clients,
          context,
          effects: {
            commandId: invocation.commandId,
            routingContext: {
              trustedContext: invocation.trustedContext ?? {},
            },
            emit: emitStagedEvent,
            invoke(operation) {
              throw new Error(
                `Deterministic native-model operation ${invocation.commandId} cannot invoke undeclared command ${operation.id}.`,
              );
            },
          },
        },
        () => body(clients, envelope.now, { emit: emitStagedEvent, checkpoint }),
      );
      committed = staged;
      committedEvents.push(...stagedEvents);
      return Object.freeze({
        output,
        events: Object.freeze([...stagedEvents]),
      });
    } finally {
      release();
    }
  };

  let submissions = 0;
  const operate = async <TRecord extends object>(
    operation: unknown,
    input: Readonly<Record<string, unknown>>,
    options: DeterministicNativeModelOperationOptions,
  ): Promise<DeterministicNativeModelOperationResult<TRecord>> => {
    const declaration = applicationModelOperationDeclaration(operation);
    if (!declaration) throw new Error('Deterministic operate(...) requires the operation returned by Model.operation(...).');
    const { contract, handler } = declaration;
    // The command kernel refuses input outside the closed operation input before any handler runs.
    declaration.input.assert(input);
    const id = input[contract.recordIdentity];
    if (typeof id !== 'string' || !id) throw new Error(`Deterministic operation ${contract.model}.${contract.name} requires ${contract.recordIdentity}.`);
    const request = canonicalJsonV1String(Object.fromEntries(contract.input.map(property => [property, input[property]])));
    let replayed = false;
    // Each submission is its own delivery; the record identity, not the delivery, is the idempotency key.
    const { output } = await executeWith({ commandId: `${contract.record}:${id}:${++submissions}`, now: options.now, ...(options.trustedContext ? { trustedContext: options.trustedContext } : {}), operation: () => undefined }, async (clients, now, helpers) => {
      const records = clients[contract.record];
      if (!records) throw new Error(`Deterministic operation ${contract.model}.${contract.name} needs model ${contract.record} in the fixture.`);
      const existing = await records.get({ id });
      if (existing) {
        // typecast: a retained record row is a plain property record.
        const retained = existing.spec as Readonly<Record<string, unknown>>;
        if (canonicalJsonV1String(Object.fromEntries(contract.input.map(property => [property, retained[property]]))) !== request) {
          throw new Error('archimancy-command-input-conflict: This operation identity was already recorded with different input.');
        }
        replayed = true;
        return retained;
      }
      let value: Record<string, unknown> = { ...input };
      const record = { id, identity: id, get value() { return value; }, get spec() { return value; }, status: undefined,
        patch(patch: { readonly spec?: Readonly<Record<string, unknown>> }) { value = { ...value, ...patch.spec }; }, delete() { throw new Error('An operation record is retained.'); } };
      const context = { commandId: id, operationId: id, attempt: 1, now, trustedContext: options.trustedContext ?? {}, models: clients,
        emit: helpers.emit,
        ...(options.principal ? { principal: options.principal } : {}) };
      registerApplicationModelOperationCheckpoint(context, helpers.checkpoint);
      // typecast: the deterministic record and context carry the members the operation runner uses.
      await runApplicationModelOperation(contract, record as never, input, context as never, handler);
      await records.create({ id, spec: value });
      return value;
    });
    // typecast: the record row has the declared record model's shape.
    return Object.freeze({ record: output as TRecord, replayed });
  };

  return Object.freeze({
    execute,
    operate,
    row<TValue extends object>(model: string, id: string) {
      const value = committed.get(model)?.get(id);
      return value ? publicRow<TValue>(value) : undefined;
    },
    rows<TValue extends object>(model: string) {
      return Object.freeze(
        [...(committed.get(model)?.values() ?? [])]
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((value) => publicRow<TValue>(value)),
      );
    },
    events() {
      return Object.freeze([...committedEvents]);
    },
  });
}

/**
 * A deterministic feed store whose every transaction is one invocation of the
 * native-model runtime, so a feed's `handle` and `resync.complete` read and
 * write models (`get`, `find`, `findPage`, `insert`, `edit`) in the page's
 * transaction: the model rows, handled identities and cursor commit together,
 * or none of them do.
 */
export function createDeterministicNativeModelFeedStore(
  models: DeterministicNativeModelOperationRuntime,
  options: { readonly now?: () => Date } = {},
): DeterministicApplicationFeedStore {
  const store = createDeterministicApplicationFeedStore(options);
  const now = options.now ?? (() => new Date());
  let sequence = 0;
  const transaction = <T>(feed: string, work: (transaction: ApplicationFeedStoreTransaction) => Promise<T>): Promise<T> =>
    store.transaction(feed, async owned => (await models.execute({
      commandId: `feed:${feed}:${sequence++}`,
      now: now().toISOString(),
      operation: () => work(owned),
    })).output);
  return Object.freeze({ ...store, transaction });
}

function initialModels(
  initial: Readonly<Record<string, readonly DeterministicNativeModelRow[]>>,
): StoredModels {
  const result: StoredModels = new Map();
  for (const [model, rows] of Object.entries(initial)) {
    if (!model.trim()) throw new Error('Deterministic model names must be non-empty.');
    const stored = new Map<string, StoredRow>();
    for (const row of rows) {
      if (!row.id.trim() || stored.has(row.id)) {
        throw new Error(
          `Deterministic model ${model} contains an empty or duplicate identity.`,
        );
      }
      stored.set(row.id, {
        id: row.id,
        value: cloneObject(row.value),
        revision: row.revision ?? '1',
      });
    }
    result.set(model, stored);
  }
  return result;
}

function modelClients(
  models: StoredModels,
  nextRevision: () => string,
): Readonly<Record<string, ApplicationModelCommandParticipantClient>> {
  // A continuation belongs to the model and equality filter of the invocation that issued it, as in PostgreSQL.
  const cursors = new WeakMap<object, { readonly model: string; readonly filter: string; readonly after: string }>();
  return Object.freeze(
    Object.fromEntries(
      [...models.entries()].map(([model, rows]) => [
        model,
        {
          async get(input: { readonly id: string }) {
            const row = rows.get(input.id);
            return row ? modelObject(row) : undefined;
          },
          async query(
            options: ApplicationModelQueryOptions<object> & {
              readonly limit: number;
            },
          ): Promise<ApplicationModelQueryPage<object, object>> {
            const values = [...rows.values()]
              .filter((row) => matchesWhere(row.value, options.where))
              .sort((left, right) => left.id.localeCompare(right.id))
              .slice(0, options.limit)
              .map(modelObject);
            return { items: values };
          },
          async findPage(
            options: ApplicationModelFindPageOptions<object>,
          ): Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>> {
            if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100) {
              throw new Error(`Deterministic model ${model} requires a page size between 1 and 100.`);
            }
            const filter = JSON.stringify(options.where ?? {});
            const origin = options.cursor === undefined ? undefined : cursors.get(options.cursor);
            if (options.cursor !== undefined && (origin?.model !== model || origin.filter !== filter)) {
              throw new Error(`Deterministic model ${model} requires its own equality-filter continuation.`);
            }
            const selected = [...rows.values()]
              .filter((row) => matchesWhere(row.value, options.where) && (!origin || row.id > origin.after))
              .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
              .slice(0, options.limit + 1);
            const items = selected.slice(0, options.limit);
            const last = items.at(-1);
            if (selected.length <= options.limit || !last) return { items: items.map(modelObject) };
            // typecast: the opaque continuation is a frozen identity registered in this invocation's cursor table.
            const nextCursor = Object.freeze({}) as ApplicationModelQueryCursor;
            cursors.set(nextCursor, { model, filter, after: last.id });
            return { items: items.map(modelObject), nextCursor };
          },
          async count(options?: ApplicationModelCountOptions<object>): Promise<number> {
            let total = 0;
            for (const row of rows.values()) {
              if (matchesWhere(row.value, options?.where)) total += 1;
            }
            return total;
          },
          async aggregate(
            options?: ApplicationModelAggregateOptions<object, string, string>,
          ): Promise<readonly ApplicationModelAggregateGroup<object, string, string>[]> {
            const groupBy = options?.groupBy ?? [];
            const sumFields = options?.sum ?? [];
            const limit = options?.limit ?? applicationModelAggregateGroupLimit;
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > applicationModelAggregateGroupLimit) {
              throw new Error(`archimancy-command-participant-aggregate-limit-invalid: Deterministic model ${model} aggregate limit must be between 1 and ${applicationModelAggregateGroupLimit}.`);
            }
            const matching = [...rows.values()].filter((row) => matchesWhere(row.value, options?.where));
            if (groupBy.length === 0) {
              const sums: Record<string, number> = {};
              for (const field of sumFields) {
                let acc = 0;
                for (const row of matching) {
                  const val = Reflect.get(row.value, field);
                  if (val !== null && val !== undefined) acc += Number(val);
                }
                sums[field] = acc;
              }
              return Object.freeze([Object.freeze({
                group: Object.freeze({}),
                count: matching.length,
                sum: Object.freeze(sums),
              })]);
            }
            const buckets = new Map<string, { readonly group: Record<string, unknown>; count: number; readonly sum: Record<string, number> }>();
            for (const row of matching) {
              const group: Record<string, unknown> = {};
              for (const field of groupBy) {
                group[field] = Reflect.get(row.value, field) ?? null;
              }
              const key = canonicalJsonV1String(group);
              let bucket = buckets.get(key);
              if (!bucket) {
                if (buckets.size >= limit) {
                  throw new Error(`archimancy-command-participant-aggregate-limit-exceeded: Deterministic model ${model} aggregate exceeded its bounded limit of ${limit} groups.`);
                }
                const sum: Record<string, number> = {};
                for (const field of sumFields) sum[field] = 0;
                bucket = { group, count: 0, sum };
                buckets.set(key, bucket);
              }
              bucket.count += 1;
              for (const field of sumFields) {
                const val = Reflect.get(row.value, field);
                if (val !== null && val !== undefined) bucket.sum[field] = (bucket.sum[field] ?? 0) + Number(val);
              }
            }
            const sorted = [...buckets.values()].sort((left, right) => {
              for (const field of groupBy) {
                const a = left.group[field];
                const b = right.group[field];
                if (a === b) continue;
                if (a === null || a === undefined) return -1;
                if (b === null || b === undefined) return 1;
                if (typeof a === 'number' && typeof b === 'number') return a - b;
                return String(a) < String(b) ? -1 : 1;
              }
              return 0;
            });
            return Object.freeze(sorted.map((bucket) => Object.freeze({
              group: Object.freeze({ ...bucket.group }),
              count: bucket.count,
              sum: Object.freeze({ ...bucket.sum }),
            })));
          },
          async create(input: {
            readonly id?: string;
            readonly spec: object;
          }) {
            const id = input.id ?? String(Reflect.get(input.spec, 'id'));
            if (!id || id === 'undefined' || rows.has(id)) {
              throw new Error(
                `Deterministic model ${model}/${id} already exists or has no identity.`,
              );
            }
            const row = {
              id,
              value: cloneObject(input.spec),
              revision: nextRevision(),
            };
            rows.set(id, row);
            return modelObject(row);
          },
          async patch(
            input: { readonly id: string },
            patch: { readonly spec?: Readonly<Record<string, unknown>> },
          ) {
            const row = rows.get(input.id);
            if (!row) {
              throw new Error(`Deterministic model ${model}/${input.id} is missing.`);
            }
            const updated = {
              id: row.id,
              value: { ...row.value, ...(patch.spec ?? {}) },
              revision: nextRevision(),
            };
            rows.set(input.id, updated);
            return modelObject(updated);
          },
          async delete(input: { readonly id: string }) {
            rows.delete(input.id);
          },
        } satisfies ApplicationModelCommandParticipantClient,
      ]),
    ),
  );
}

function modelObject(row: StoredRow): ApplicationModelObject<object, object> {
  return {
    id: row.id,
    spec: cloneObject(row.value),
    revision: row.revision,
  };
}

function matchesWhere(
  value: object,
  where: object | undefined,
): boolean {
  return !where || Object.entries(where).every(([key, expected]) =>
    Object.is(Reflect.get(value, key), expected),
  );
}

function cloneModels(models: StoredModels): StoredModels {
  const result: StoredModels = new Map();
  for (const [model, rows] of models) {
    result.set(
      model,
      new Map(
        [...rows].map(([id, row]) => [
          id,
          { ...row, value: cloneObject(row.value) },
        ]),
      ),
    );
  }
  return result;
}

function publicRow<TValue extends object>(
  row: StoredRow,
): DeterministicNativeModelRow<TValue> {
  return Object.freeze({
    id: row.id,
    // typecast: the caller supplies the model-specific value type only after selecting one named model; retained storage preserves the same object bytes.
    value: frozenObject(row.value) as TValue,
    revision: row.revision,
  });
}

function cloneObject<TValue extends object>(value: TValue): TValue {
  return structuredClone(value);
}

function frozenObject<TValue extends object>(value: TValue): TValue {
  const cloned = structuredClone(value);
  const freeze = (item: object): void => {
    for (const child of Object.values(item)) {
      if (child && typeof child === 'object') freeze(child);
    }
    Object.freeze(item);
  };
  freeze(cloned);
  return cloned;
}

function frozenJsonObject(
  value: object,
): Readonly<Record<string, JsonValue>> {
  // typecast: the event schema was validated immediately before this copy, restoring the JSON object boundary erased by ApplicationManagedEffects.
  return frozenObject(value) as Readonly<Record<string, JsonValue>>;
}

function validateInvocation(
  invocation: DeterministicNativeModelInvocation<unknown>,
): void {
  if (!invocation.commandId.trim()) {
    throw new Error('Deterministic native-model command identity must be non-empty.');
  }
  const timestamp = Date.parse(invocation.now);
  if (
    !Number.isFinite(timestamp)
    || new Date(timestamp).toISOString() !== invocation.now
  ) {
    throw new Error(
      'Deterministic native-model evaluation time must be a canonical ISO timestamp.',
    );
  }
  if (
    invocation.attempt !== undefined
    && (!Number.isSafeInteger(invocation.attempt) || invocation.attempt < 1)
  ) {
    throw new Error('Deterministic native-model attempt must be a positive integer.');
  }
}

function retainCommandEnvelope(
  envelopes: Map<string, StoredCommandEnvelope>,
  invocation: DeterministicNativeModelInvocation<unknown>,
): StoredCommandEnvelope {
  const attempt = invocation.attempt ?? 1;
  const retained = envelopes.get(invocation.commandId);
  if (!retained) {
    const envelope = { now: invocation.now, attempt };
    envelopes.set(invocation.commandId, envelope);
    return envelope;
  }
  if (retained.now !== invocation.now) {
    throw new Error(
      `Deterministic native-model command ${invocation.commandId} cannot change its replay-stable evaluation time.`,
    );
  }
  if (attempt <= retained.attempt) {
    throw new Error(
      `Deterministic native-model command ${invocation.commandId} attempt must advance beyond ${retained.attempt}.`,
    );
  }
  retained.attempt = attempt;
  return retained;
}
