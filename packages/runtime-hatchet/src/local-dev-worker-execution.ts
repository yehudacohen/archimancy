/** @internal Callback-lifetime component for Local DEV qualification only.
 * Not exported by the package, selected by a generated worker, or an idle,
 * assignment-fence, provider-currentness or process-retirement receipt. */
export function createLocalDevHatchetCallbackWitness() {
  let started = 0, active = 0, settled = 0, failed = 0, unobserved = 0;
  let countersExhausted = false;
  let drained: Promise<void> = Promise.resolve(), resolveDrained: () => void = () => {};
  const increment = (value: number) => {
    if (value === Number.MAX_SAFE_INTEGER) { countersExhausted = true; return value; }
    return value + 1;
  };
  const observation = () => Object.freeze({ kind: 'callback-snapshot', started, active, settled, failed, unobserved, countersExhausted });
  const finish = (rejected: boolean) => {
    active--; settled = increment(settled); if (rejected) failed = increment(failed);
    if (active === 0) resolveDrained();
  };
  return Object.freeze({
    observation,
    /** Preserve the actual callback's return value, promise, synchronous throw,
     * arguments and receiver. Observe settlement independently of an SDK's
     * cancelable wrapper; do not await that wrapper or replace callback errors.
     * Unwrapped/raw callbacks and work detached by a callback remain unknown. */
    wrap<TInput, TContext, TResult>(callback: (input: TInput, context: TContext) => Promise<TResult>) {
      return function(this: unknown, input: TInput, context: TContext): Promise<TResult> {
        if (active === 0) drained = new Promise<void>(resolve => { resolveDrained = resolve; });
        active++; started = increment(started);
        let result: Promise<TResult>;
        try { result = Reflect.apply(callback, this, [input, context]); }
        catch (cause) { finish(true); throw cause; }
        // Generated async callbacks return actual promises. Borrow the native
        // method rather than reading result.then or assimilating a foreign
        // thenable. An unsupported return stays uncertain, never "settled".
        // This rejection observer does not replace the caller's original promise.
        try { void Promise.prototype.then.call(result, () => finish(false), () => finish(true)); }
        catch {
          unobserved = increment(unobserved); active--;
          if (active === 0) resolveDrained();
        }
        return result;
      };
    },
    /** Wait for observed callbacks only. New assignments may start after this
     * snapshot; unobserved/exhausted counters require a checkpoint. The owner
     * must separately fence/join assignment ingress and
     * re-prove engine state. This neither closes the witness nor blocks a child
     * or signal continuation of an already-running parent. */
    async join() {
      // A queued invocation can start before the zero-count promise resumes.
      // Join that new generation too instead of returning an active snapshot.
      while (active !== 0) await drained;
      return observation();
    },
  });
}
