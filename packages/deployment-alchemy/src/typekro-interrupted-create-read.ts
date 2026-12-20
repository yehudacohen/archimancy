// typecast-file-boundary: persisted Alchemy props and Kubernetes objects are untyped records at this edge.
import { Stack } from 'alchemy/Stack';
import { State } from 'alchemy/State/State';
import { Stage } from 'alchemy/Stage';
import * as Effect from 'effect/Effect';

/** Observe one object by identity: `undefined` only when the cluster proves it absent. */
export type TypeKroLiveRead = (resource: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}) => Promise<unknown | undefined>;

interface ReadInput {
  readonly fqn: string;
  readonly instanceId: string;
  readonly olds: unknown;
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

/**
 * Alchemy deletes a record without attributes (an interrupted create) only when
 * its provider can `read` the physical object, and otherwise reports the record
 * deleted while leaving the object. This read recovers such a record from the
 * declared Kubernetes identity: the attributes of the live object when it
 * exists, so the delete runs, and `undefined` when the cluster proves it absent.
 *
 * Alchemy also calls `read` to adopt a resource that has no record. Only a
 * record in `creating` state with this exact instance id is an interrupted
 * create, so any other call returns `undefined` without touching the cluster.
 * A cluster that cannot be read, or no cluster connection, fails the operation
 * instead of forgetting a possibly live object.
 */
export function typeKroInterruptedCreateRead(readLive: TypeKroLiveRead | undefined) {
  return (input: ReadInput) => Effect.gen(function* () {
    const state = yield* (yield* State);
    const row = yield* state.get({ stack: (yield* Stack).name, stage: yield* Stage, fqn: input.fqn });
    if (!row || (row as { kind?: string }).kind === 'action' || row.status !== 'creating' || row.instanceId !== input.instanceId) {
      return undefined;
    }
    const resource = field(input.olds, 'resource');
    const metadata = field(resource, 'metadata');
    const apiVersion = field(resource, 'apiVersion'), kind = field(resource, 'kind'), name = field(metadata, 'name');
    const declared = field(metadata, 'namespace') ?? field(input.olds, 'namespace');
    if (typeof apiVersion !== 'string' || typeof kind !== 'string' || typeof name !== 'string' || !name) {
      return yield* Effect.fail(new Error(`KRO_INTERRUPTED_CREATE_IDENTITY_UNKNOWN: ${input.fqn} was interrupted while creating and its Kubernetes identity cannot be read from its record. Check whether the object exists, then remove or restore the record.`));
    }
    const namespace = typeof declared === 'string' && declared ? declared : undefined;
    const identity = `${kind} ${namespace ? `${namespace}/` : ''}${name}`;
    if (!readLive) {
      return yield* Effect.fail(new Error(`KRO_INTERRUPTED_CREATE_UNREADABLE: ${input.fqn} (${identity}) was interrupted while creating and no Kubernetes connection is selected to look for it. Nothing was changed.`));
    }
    const live = yield* Effect.tryPromise({
      try: () => readLive({ apiVersion, kind, name, ...(namespace ? { namespace } : {}) }),
      catch: (cause) => new Error(`KRO_INTERRUPTED_CREATE_UNREADABLE: ${input.fqn} (${identity}) was interrupted while creating, and reading it failed: ${cause instanceof Error ? cause.message : String(cause)}. Nothing was changed.`),
    });
    if (live === undefined) return undefined;
    return { resource, ...(namespace ? { namespace } : {}), deployedResource: live } as never;
  });
}
