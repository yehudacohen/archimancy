import { AsyncLocalStorage } from 'node:async_hooks';
import type { PublicInvocationTransaction } from './public-invocation-owner.js';

/** Private nominal participant lifetime, not an admission/native/commit grant. */
export interface PublicInvocationParticipantFrame { readonly kind: 'public-invocation-participant'; }
export interface ProvisionalPublicInvocationResult<T> { readonly state: 'pending-commit'; readonly value: T; }
interface Frame {
  readonly owner: object;
  readonly transaction: PublicInvocationTransaction;
  readonly pending: Set<Promise<unknown>>;
  accepting: boolean;
  active: boolean;
  failure?: { readonly cause: unknown };
}
const frames = new WeakMap<PublicInvocationParticipantFrame, Frame>();
const current = new AsyncLocalStorage<Frame>();
const unavailable = (): Error => new Error('PUBLIC_INVOCATION_PARTICIPANT_UNAVAILABLE');
const maximumPending = 256;

/** Called ONLY by the private canonical repository inside its existing locks.
 * No public export/serialized token/true predicate can create this lifetime.
 * It owns accepted inner work only; its result is never an outer SQL commit. */
export async function withPublicInvocationParticipantFrame<T>(
  owner: object, transaction: PublicInvocationTransaction,
  use: (frame: PublicInvocationParticipantFrame) => Promise<T>,
): Promise<T> {
  const token = Object.freeze({ kind: 'public-invocation-participant' as const });
  const frame: Frame = { owner, transaction, pending: new Set(), accepting: true, active: true };
  frames.set(token, frame);
  return current.run(frame, async () => {
    let result: { readonly value: T } | undefined;
    try { result = { value: await use(token) }; }
    catch (cause) { frame.failure ??= { cause }; }
    finally {
      frame.accepting = false;
      await Promise.allSettled([...frame.pending]);
      frame.active = false; frames.delete(token);
    }
    if (frame.failure) throw frame.failure.cause;
    if (!result) throw unavailable();
    return result.value;
  });
}

/** Register BEFORE dispatch. Ignored/caught accepted failure is sticky and
 * detached accepted bodies are joined before canonical frame completion.
 * Foreign/closed/copy denials cannot poison another owning frame. */
export function runPublicInvocationParticipant<T>(
  token: PublicInvocationParticipantFrame, owner: object,
  use: (transaction: PublicInvocationTransaction) => Promise<T>,
): Promise<T> {
  const frame = frames.get(token);
  if (!frame || frame.owner !== owner || current.getStore() !== frame || !frame.active || !frame.accepting)
    return Promise.reject(unavailable());
  if (frame.failure) return Promise.reject(frame.failure.cause);
  if (frame.pending.size >= maximumPending) {
    const cause = unavailable(); frame.failure = { cause }; return Promise.reject(cause);
  }
  const operation = Promise.resolve().then(() => {
    if (frame.failure) throw frame.failure.cause;
    if (!frame.active) throw unavailable();
    return use(frame.transaction);
  });
  frame.pending.add(operation);
  void operation.then(() => frame.pending.delete(operation), cause => {
    frame.failure ??= { cause }; frame.pending.delete(operation);
  });
  return operation;
}
