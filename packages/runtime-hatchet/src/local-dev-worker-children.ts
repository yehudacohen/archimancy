import { createLocalDevHatchetCallbackWitness } from './local-dev-worker-execution.js';

/** @internal Private continuation accounting. No SDK method/context patch,
 * engine/assignment fence or materialization/idle receipt. Only explicitly
 * routed child calls are observed. Not selected by generated workers or DEV. */
export function createLocalDevHatchetParentChildWitness() {
  const parents = createLocalDevHatchetCallbackWitness(), children = createLocalDevHatchetCallbackWitness();
  const scopes = new WeakMap<object, Set<object>>();
  let unobservedContexts = 0, refusedChildren = 0, countersExhausted = false;
  const increment = (value: number) => {
    if (value === Number.MAX_SAFE_INTEGER) { countersExhausted = true; return value; }
    return value + 1;
  };
  const observation = () => Object.freeze({ kind: 'parent-child-callback-candidate' as const,
    parents: parents.observation(), children: children.observation(), unobservedContexts, refusedChildren, countersExhausted });
  return Object.freeze({
    observation,
    parentObservation: parents.observation,
    wrap<TInput, TContext, TResult>(callback: (input: TInput, context: TContext) => Promise<TResult>) {
      const wrapped = parents.wrap(callback);
      return function(this: unknown, input: TInput, context: TContext): Promise<TResult> {
        const key = typeof context === 'object' && context !== null ? context : undefined;
        const scope = {};
        let membership: Set<object> | undefined;
        if (key) {
          membership = scopes.get(key) ?? new Set<object>();
          if (membership.size) unobservedContexts = increment(unobservedContexts);
          membership.add(scope); scopes.set(key, membership);
        } else unobservedContexts = increment(unobservedContexts);
        const finish = () => {
          membership?.delete(scope);
          if (key && membership?.size === 0) scopes.delete(key);
        };
        let result: Promise<TResult>;
        try { result = Reflect.apply(wrapped, this, [input, context]); }
        catch (cause) { finish(); throw cause; }
        // Observe the same native promise independently; do not assimilate a
        // foreign thenable or read a caller-overridden then property.
        try { void Promise.prototype.then.call(result, finish, finish); }
        catch { finish(); }
        return result;
      };
    },
    child<T>(context: unknown, operation: () => Promise<T>): Promise<T> {
      const membership = typeof context === 'object' && context !== null ? scopes.get(context) : undefined;
      if (membership?.size !== 1) {
        refusedChildren = increment(refusedChildren);
        throw new Error('LOCAL_DEV_WORKFLOW_CHILD_CONTEXT_UNCONFIRMED');
      }
      // An already-active parent may continue after root dispatch is fenced.
      // Join child requests even when detached from the parent promise. Their
      // result/failure is NOT authoritative engine-child settlement evidence.
      return children.wrap(operation)(undefined, undefined);
    },
    async join() {
      // A queued new parent/child can enter before either join resumes.
      do { await parents.join(); await children.join(); }
      while (parents.observation().active !== 0 || children.observation().active !== 0);
      return observation();
    },
  });
}
