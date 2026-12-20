/** @internal One runner's original JavaScript operations, not resource authority.
 * A deadline publishes an observation and requests cooperative cancellation.
 * The operation remains owned until its FULL callback promise settles. */
export type JourneyOperationStage = 'application' | 'cleanup' | 'finalization';
export interface JourneyOperationDeadline {
  readonly timeoutMs: number;
  failure(): Error;
  abort(): void;
}

export class JourneyOperationLifetime {
  readonly #pending = new Map<Promise<unknown>, JourneyOperationStage>();
  #applicationOpen = true;
  #finished = false;

  constructor(readonly deadlineObserved: (stage: JourneyOperationStage, failure: Error) => void) {}

  get pendingOperations(): number { return this.#pending.size; }

  assertApplicationOpen(): void {
    if (!this.#applicationOpen || this.#finished) throw new Error('JOURNEY_EXECUTION_RETIRED');
  }

  /** An eager promise has already started outside the runner. Observe it now;
   * this cannot retroactively prevent its dispatch or cancel its effects. */
  observe<T>(promise: Promise<T>, stage: JourneyOperationStage = 'application'): Promise<T> {
    if (this.#finished || (stage === 'application' && !this.#applicationOpen)) {
      void promise.catch(() => undefined);
      throw new Error('JOURNEY_EXECUTION_RETIRED');
    }
    this.#pending.set(promise, stage);
    // Both branches observe the ORIGINAL promise. Neither creates an abandoned
    // rejected finally/then promise, and callers still receive its rejection.
    void promise.then(
      () => { this.#pending.delete(promise); },
      () => { this.#pending.delete(promise); },
    );
    return promise;
  }

  dispatch<T>(stage: JourneyOperationStage, signal: AbortSignal,
    callback: () => Promise<T> | T, deadline: JourneyOperationDeadline): Promise<T> {
    if (stage === 'application') this.assertApplicationOpen();
    else if (this.#applicationOpen || this.#finished) throw new Error('JOURNEY_EXECUTION_PHASE_INVALID');
    if (signal.aborted) return this.observe(Promise.reject(deadline.failure()), stage);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let noticed = false;
    const notice = () => {
      if (noticed) return;
      noticed = true;
      const failure = deadline.failure();
      this.deadlineObserved(stage, failure);
      deadline.abort();
    };
    const operation = Promise.resolve().then(() => {
      if (stage === 'application') this.assertApplicationOpen();
      if (signal.aborted) throw deadline.failure();
      return callback();
    });
    const observed = operation.then(
      value => { retire(); return value; },
      failure => { retire(); throw failure; },
    );
    const retire = () => {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', notice);
    };
    signal.addEventListener('abort', notice, { once: true });
    timer = setTimeout(notice, deadline.timeoutMs);
    // Cancellation may arrive between the precheck and listener registration.
    if (signal.aborted) notice();
    return this.observe(observed, stage);
  }

  /** Seal in the SAME synchronous turn that observes the application set empty.
   * Supervisory drain promises are never inserted into their own pending set. */
  async drainApplication(): Promise<void> {
    while (true) {
      const pending = [...this.#pending].filter(([, stage]) => stage === 'application').map(([promise]) => promise);
      if (pending.length === 0) { this.#applicationOpen = false; return; }
      await Promise.allSettled(pending);
    }
  }

  async finish(): Promise<void> {
    if (this.#applicationOpen) throw new Error('JOURNEY_APPLICATION_NOT_DRAINED');
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending.keys()]);
    this.#finished = true;
  }
}
