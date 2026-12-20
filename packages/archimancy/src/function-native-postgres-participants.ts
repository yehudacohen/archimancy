import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';

interface Scope {
  readonly transaction: ApplicationPostgresTransactionSql;
  readonly pending: Set<Promise<unknown>>;
  accepting: boolean;
  active: boolean;
  failure?: { readonly cause: unknown };
}
const scopes = new AsyncLocalStorage<Scope>();
const maximumPending = 256;
const unavailable = (): Error => new Error('FUNCTION_NATIVE_POSTGRES_PARTICIPANT_UNAVAILABLE');

/** PRIVATE kernel lifetime. Called from the actual native transaction body;
 * not exported from an application/provider API. It owns accepted framework
 * participants, not SQL begin/commit or admission. No DTO/clock/principal is
 * accepted as proof. Independently owned database entries remain independent,
 * never an inferred cross-store public transaction. */
export function withFunctionNativePostgresParticipants<T>(
  transaction: ApplicationPostgresTransactionSql, work: () => T | Promise<T>,
): Promise<T> {
  const inherited = scopes.getStore();
  if (inherited && inherited.transaction === transaction) {
    // Borrowed bodies share exactly the same finite registration/join protocol
    // as ordinary participants. Return the tracked promise itself (not an
    // unobserved async wrapper) even when the private caller ignores it.
    return dispatchParticipant(inherited, work);
  }
  const scope: Scope = { transaction, pending: new Set(), accepting: true, active: true };
  return scopes.run(scope, async () => {
    let result: { readonly value: T } | undefined;
    try { result = { value: await work() }; }
    catch (cause) { scope.failure ??= { cause }; }
    finally {
      scope.accepting = false;
      await Promise.allSettled([...scope.pending]);
      scope.active = false;
    }
    if (scope.failure) throw scope.failure.cause;
    if (!result) throw unavailable();
    return result.value;
  });
}

/** Framework-only borrowed participant. The SQL object comes from the current
 * real kernel frame, not a caller argument. Accepted work is registered before
 * driver dispatch and sticky failure defeats ignored/caught rejection. The
 * original native owner joins before outbox/recording prepareCommit/SQL commit.
 * This grants NO public carrier, child operation, business clock or result read. */
export function runCurrentFunctionNativePostgresParticipant<T>(
  work: (transaction: ApplicationPostgresTransactionSql) => Promise<T>,
): Promise<T> {
  const scope = scopes.getStore();
  if (!scope) return deniedParticipant(undefined, unavailable());
  return dispatchParticipant(scope, () => work(scope.transaction));
}

/** No work is accepted on denial. Keep rejection observable to an awaiter but
 * handled when ignored; a denial in a still-active closing owner is sticky.
 * A completed/foreign scope cannot poison another owning transaction. */
function deniedParticipant<T>(scope: Scope | undefined, cause: unknown): Promise<T> {
  if (scope?.active) scope.failure ??= { cause };
  const rejected = Promise.reject<T>(cause);
  void rejected.then(() => {}, () => {});
  return rejected;
}

/** ONE queue for both accepted same-SQL borrowed bodies and framework work.
 * Admission/registration always precedes work, including sync/reentrant calls. */
function dispatchParticipant<T>(scope: Scope, work: () => T | Promise<T>): Promise<T> {
  if (!scope.active || !scope.accepting) return deniedParticipant(scope, scope.failure ? scope.failure.cause : unavailable());
  if (scope.failure) return deniedParticipant(scope, scope.failure.cause);
  if (scope.pending.size >= maximumPending) return deniedParticipant(scope, unavailable());
  const operation: Promise<T> = Promise.resolve().then(() => {
    if (scope.failure) throw scope.failure.cause;
    if (!scope.active) throw unavailable();
    return work();
  });
  scope.pending.add(operation);
  void operation.then(() => scope.pending.delete(operation), cause => {
    scope.failure ??= { cause }; scope.pending.delete(operation);
  });
  return operation;
}
