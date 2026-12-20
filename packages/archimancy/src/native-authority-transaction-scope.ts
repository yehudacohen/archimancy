import { types } from 'node:util';
import type { ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';

/** Internal generated binding to the EXISTING authority facade's scoped
 * transaction. It acquires no permission and replaces no receipt/revalidation.
 * The original SQL owner still owns begin, retry and actual commit/rollback.
 * Unknown/legacy bindings are not evidence of public-native compatibility. */
export type ApplicationNativeAuthorityTransactionScope = (
  transaction: ApplicationPostgresTransactionSql, work: () => Promise<void>,
) => Promise<void>;
const invalid = (): never => { throw new Error('NATIVE_AUTHORITY_TRANSACTION_SCOPE_INVALID'); };
const unavailable = (): Error => new Error('NATIVE_AUTHORITY_TRANSACTION_SCOPE_UNAVAILABLE');
function scope(value: unknown): value is ApplicationNativeAuthorityTransactionScope { return typeof value === 'function'; }

/** Capture only an own DATA method before database/driver awaits. This is
 * function-shape validation, NOT a proof of selected facade/profile/SQL origin. */
export function captureNativeAuthorityTransactionScope(execution: object): ApplicationNativeAuthorityTransactionScope | undefined {
  if (types.isProxy(execution)) return invalid();
  const descriptor = Object.getOwnPropertyDescriptor(execution, 'withinAuthorityTransaction');
  if (!descriptor) {
    let prototype: object | null = Object.getPrototypeOf(execution), depth = 0;
    while (prototype !== null) {
      if (++depth > 64 || types.isProxy(prototype) || Object.getOwnPropertyDescriptor(prototype, 'withinAuthorityTransaction')) return invalid();
      prototype = Object.getPrototypeOf(prototype);
    }
    return undefined;
  }
  if (!Object.hasOwn(descriptor, 'value')) return invalid();
  const value: unknown = descriptor.value;
  if (value === undefined) return undefined;
  if (!scope(value)) return invalid();
  return value;
}

/** Scope-safe equivalent of the existing metadata spread. The scope field is
 * NEVER read again, even when replaced with an accessor after capture. Other
 * own enumerable fields retain ordinary spread Get/receiver semantics; named
 * destructuring fields already read by the caller are excluded from rest. This
 * is a structural metadata copy, not a capability or origin/currentness proof.
 * Caller supplies captureNativeAuthorityTransactionScope(execution)'s result. */
export function copyNativeAuthorityScopeMetadata<T extends object, K extends Exclude<keyof T, 'withinAuthorityTransaction'> & (string | symbol) = never>(
  execution: T, captured: ApplicationNativeAuthorityTransactionScope | undefined, excluded: readonly K[] = [],
): Omit<T, K> {
  if (types.isProxy(execution)) return invalid();
  // Object.create is the internal reflection boundary for the same metadata
  // shape. No caller field is interpreted as an authorization proof.
  const copy = Object.create(Object.prototype);
  for (const key of Reflect.ownKeys(execution)) {
    if (key === 'withinAuthorityTransaction' || excluded.some(excludedKey => excludedKey === key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(execution, key);
    if (!descriptor?.enumerable) continue;
    Object.defineProperty(copy, key, { value: Reflect.get(execution, key), enumerable: true, configurable: true, writable: true });
  }
  if (captured !== undefined) Object.defineProperty(copy, 'withinAuthorityTransaction',
    { value: captured, enumerable: true, configurable: true, writable: true });
  return copy;
}

/** Join exactly one accepted kernel body inside the captured scoped owner.
 * A wrapper cannot skip/duplicate the body, swallow its failure, substitute a
 * result or return early over outstanding work. This does NOT verify its locks
 * or grant authority; actual generated callers bind the genuine facade.
 * No timeout/cancellation guarantee for a hung wrapper/body is introduced. */
export async function withinNativeAuthorityTransaction<T>(
  captured: ApplicationNativeAuthorityTransactionScope | undefined,
  transaction: ApplicationPostgresTransactionSql, work: () => Promise<T>,
): Promise<T> {
  if (!captured) return work();
  let accepting = true, active = true;
  let failure: { readonly cause: unknown } | undefined;
  let body: Promise<void> | undefined;
  let completed: { readonly value: T } | undefined;
  const fail = (cause: unknown) => { failure ??= { cause }; };
  const denied = () => {
    const cause = unavailable(); if (active) fail(cause);
    const rejected = Promise.reject(cause); void rejected.then(() => {}, () => {}); return rejected;
  };
  const dispatch = (): Promise<void> => {
    if (!accepting || body) return denied();
    // Registration precedes external/body dispatch, including sync throws.
    body = Promise.resolve().then(async () => { if (failure) throw failure.cause; completed = { value: await work() }; });
    void body.then(() => {}, cause => fail(cause));
    return body;
  };
  try { await captured(transaction, dispatch); }
  catch (cause) { fail(cause); }
  finally {
    accepting = false;
    if (body) await Promise.allSettled([body]);
    active = false;
  }
  if (failure) throw failure.cause;
  if (!body || !completed) throw unavailable();
  return completed.value;
}
