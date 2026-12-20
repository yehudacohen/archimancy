/** @internal Source-owned attempt bookkeeping, never SQL authority.
 * The kernel must pair checkpoint/release/rollback with its ACTUAL SQL actions.
 * Accepted operations can still wait for their provider; this is not a timeout. */
export interface ModelDecisionFrontier {
  lock<T>(identity: string, acquire: () => Promise<T>, current?: () => void): Promise<T>;
  select<T>(acquire: () => Promise<T>, identities: (value: T) => readonly string[], current?: () => void): Promise<T>;
  time(readOwnedClock: () => Promise<string>, current?: () => void): Promise<string>;
  mutation<T>(operation: () => Promise<T>, current?: () => void): Promise<T>;
  beforeMutation(requireCapturedTime?: boolean): void;
  beforeTerminalWrite(): void;
  checkpoint(): object;
  release(checkpoint: object): void;
  rollback(checkpoint: object): void;
  assertBusiness(): void;
  assertSettled(): void;
  prepareCommit(): Promise<void>;
  /** Poisons the attempt; `cause` is the failure that made it unusable. */
  invalidate(cause?: unknown): void;
  close(): Promise<void>;
}

interface SavepointState {
  readonly held: ReadonlySet<string>;
  readonly mutated: boolean;
  readonly clock: Promise<string> | undefined;
  readonly captured: boolean;
}
const checks = new WeakMap<object, string>();
const failure = (check: string, cause?: unknown) => {
  const error = new Error('MODEL_DECISION_FRONTIER_' + check, cause === undefined ? undefined : { cause });
  checks.set(error, check);
  return error;
};
/** @internal Only errors constructed by this module carry a frontier check. */
export function modelDecisionFrontierCheck(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' ? checks.get(error) : undefined;
}

/** One frame per ORIGINAL transaction attempt. Nested commands borrow it;
 * they do not create/retire it. Identities and clock callback are kernel-owned.
 * No row/advisory lock implies predicate/phantom isolation. */
export function createModelDecisionFrontier(): ModelDecisionFrontier {
  let phase: 'open' | 'committing' | 'closing' | 'closed' = 'open';
  let poisoned = false, frozen = false, captured = false, mutated = false;
  // The first failure that poisoned this attempt; every later POISONED refusal carries it as its cause.
  let poisonedBy: unknown;
  const markPoisoned = (cause: unknown) => { if (!poisoned) { poisoned = true; poisonedBy = cause; } };
  let terminalOnly = false;
  let held = new Set<string>();
  const pending = new Set<Promise<void>>();
  const mutations = new Set<Promise<void>>();
  const savepoints: object[] = [];
  const snapshots = new WeakMap<object, SavepointState>();
  let clock: Promise<string> | undefined;
  let committing: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const poison = (check: string): never => { const error = failure(check); markPoisoned(error); throw error; };
  const assertOpen = () => {
    if (phase !== 'open') throw failure('CLOSED');
    if (poisoned) throw failure('POISONED', poisonedBy);
  };
  const assertBusiness = () => {
    assertOpen();
    if (terminalOnly) poison('ROLLBACK_LOST_CLOCK_LOCKS');
  };
  const settled = () => {
    assertOpen();
    if (pending.size || mutations.size || (clock && !captured)) poison('PENDING');
  };
  const checkPoint = (token: object): SavepointState => {
    settled();
    const snapshot = snapshots.get(token);
    if (!snapshot || savepoints.at(-1) !== token) return poison('SAVEPOINT_OWNER');
    return snapshot;
  };
  const pop = (token: object) => { snapshots.delete(token); savepoints.pop(); };
  const track = <T>(acquire: () => Promise<T>, identities: (value: T) => readonly string[], current: () => void) => {
    // Register synchronously before any provider work can dispatch. A complete
    // returned operation includes its final scope check, not just SQL settle.
    const returned = Promise.resolve().then(() => {
      assertBusiness(); current(); return acquire();
    }).then(value => {
      assertBusiness(); current();
      const keys = identities(value);
      if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string' || !key.length)) poison('IDENTITY');
      for (const key of keys) held.add(key);
      return value;
    }).catch(cause => { markPoisoned(cause); throw cause; });
    // Remove registration BEFORE the returned promise settles. A caller that
    // actually awaited its lock must not observe a stale pending microtask.
    const completed = returned.finally(() => { pending.delete(joined); });
    const joined: Promise<void> = completed.then(() => {}, () => {});
    pending.add(joined);
    return completed;
  };
  const lock = <T>(identity: string, acquire: () => Promise<T>, current = () => {}): Promise<T> => {
    try {
      assertBusiness();
      if (typeof identity !== 'string' || !identity.length || typeof acquire !== 'function' || typeof current !== 'function') poison('INPUT');
      current();
      if (frozen && (!captured || !held.has(identity))) poison('LOCK_ADVANCED');
      return track(acquire, () => [identity], current);
    } catch (cause) { markPoisoned(cause); return Promise.reject(cause); }
  };
  const select = <T>(acquire: () => Promise<T>, identities: (value: T) => readonly string[], current = () => {}): Promise<T> => {
    try {
      assertBusiness();
      if (typeof acquire !== 'function' || typeof identities !== 'function' || typeof current !== 'function') poison('INPUT');
      current();
      if (frozen) poison('LOCK_ADVANCED');
      return track(acquire, identities, current);
    } catch (cause) { markPoisoned(cause); return Promise.reject(cause); }
  };
  const mutation = <T>(operation: () => Promise<T>, current = () => {}): Promise<T> => {
    try {
      assertBusiness();
      if (typeof operation !== 'function' || typeof current !== 'function') poison('INPUT');
      current();
      if (clock && !captured) poison('PENDING');
      const returned = Promise.resolve().then(() => {
        assertBusiness(); current(); return operation();
      }).then(value => { assertBusiness(); current(); return value; })
        .catch(cause => { markPoisoned(cause); throw cause; });
      const completed = returned.finally(() => { mutations.delete(joined); });
      const joined: Promise<void> = completed.then(() => {}, () => {});
      mutations.add(joined);
      return completed;
    } catch (cause) { markPoisoned(cause); return Promise.reject(cause); }
  };
  const time = (readOwnedClock: () => Promise<string>, current = () => {}): Promise<string> => {
    try {
      assertBusiness();
      if (typeof readOwnedClock !== 'function' || typeof current !== 'function') poison('INPUT');
      current();
      if (clock) return clock.then(value => { assertBusiness(); current(); return value; });
      if (mutations.size) poison('PENDING');
      if (mutated) poison('MUTATION_BEFORE_TIME');
      frozen = true;
      clock = (async () => {
        await Promise.all([...pending]); assertBusiness(); current();
        if (mutated) poison('MUTATION_BEFORE_TIME');
        const value = await readOwnedClock();
        assertBusiness(); current();
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
          || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) poison('CLOCK');
        captured = true;
        return value;
      })().catch(cause => { markPoisoned(cause); throw cause; });
      return clock;
    } catch (cause) { markPoisoned(cause); return Promise.reject(cause); }
  };
  const beforeMutation = (requireCapturedTime = false) => {
    assertBusiness();
    if (((requireCapturedTime || clock) && pending.size) || (clock && !captured)) poison('PENDING');
    if (requireCapturedTime && !captured) poison('CLOCK_REQUIRED');
    mutated = true;
  };
  // Fixed kernel rejection/history settlement only; never user business work.
  const beforeTerminalWrite = () => { settled(); mutated = true; };
  const checkpoint = (): object => {
    assertBusiness(); settled();
    const token = Object.freeze({});
    snapshots.set(token, { held: new Set(held), mutated, clock, captured });
    savepoints.push(token); return token;
  };
  const release = (token: object) => { checkPoint(token); pop(token); };
  const rollback = (token: object) => {
    const snapshot = checkPoint(token);
    // A post-savepoint capture depended on locks PostgreSQL just released.
    // It can never be refreshed/reused as a business decision. The kernel may
    // persist its fixed durable rejection/terminal fact, but no further model
    // work, time or user effects can enter this attempt.
    if (captured && !snapshot.captured) terminalOnly = true;
    held = new Set(snapshot.held);
    mutated = snapshot.mutated;
    clock = snapshot.clock; captured = snapshot.captured;
    frozen = snapshot.captured;
    pop(token);
  };
  const prepareCommit = () => {
    if (committing) return committing;
    try { settled(); if (savepoints.length) poison('SAVEPOINT_OPEN'); }
    catch (cause) { return Promise.reject(cause); }
    phase = 'committing';
    committing = (async () => {
      await Promise.all([...pending, ...mutations]); await clock?.catch(() => {});
      if (poisoned) throw failure('POISONED', poisonedBy);
      if (phase !== 'committing') throw failure('CLOSED');
    })();
    return committing;
  };
  const close = () => {
    if (closing) return closing;
    phase = 'closing';
    closing = (async () => {
      await Promise.all([...pending, ...mutations]); await clock?.catch(() => {}); await committing?.catch(() => {});
      phase = 'closed';
      // Tokens cannot be used against a later frame/attempt.
      for (const token of savepoints) snapshots.delete(token);
      savepoints.length = 0;
    })();
    return closing;
  };
  return Object.freeze({ lock, select, mutation, time, beforeMutation, beforeTerminalWrite, checkpoint, release, rollback,
    assertBusiness, assertSettled: settled, prepareCommit, invalidate(cause?: unknown) { markPoisoned(cause ?? failure('INVALIDATED')); }, close });
}
