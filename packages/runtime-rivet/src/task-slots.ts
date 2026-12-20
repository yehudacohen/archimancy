/**
 * The most workflow step attempts one Rivet workflow host runs at once: the
 * worker's declared `taskSlots`. The engine wakes every runnable workflow actor
 * placed on a node, so without this bound a backlog runs all of its steps in
 * one process at the same time. Attempts past the bound wait here, in arrival
 * order, before they start, so the wait is not part of a step's timeout.
 */
export interface RivetWorkflowTaskSlots {
  /** Waits for a free slot and returns its release. Rejects with the signal's reason when it aborts first. */
  acquire(signal: AbortSignal): Promise<() => void>;
}

export function createRivetWorkflowTaskSlots(slots: number): RivetWorkflowTaskSlots {
  if (!Number.isSafeInteger(slots) || slots < 1) {
    throw new Error(`Rivet workflow taskSlots must be a positive integer; got ${String(slots)}.`);
  }
  let inUse = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else inUse -= 1;
  };
  const releaseOnce = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  };
  return {
    acquire(signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      if (inUse < slots) {
        inUse += 1;
        return Promise.resolve(releaseOnce());
      }
      return new Promise((resolve, reject) => {
        // A handed-over slot keeps `inUse` unchanged: the releaser passes it on.
        const grant = () => {
          signal.removeEventListener('abort', onAbort);
          resolve(releaseOnce());
        };
        const onAbort = () => {
          const index = waiting.indexOf(grant);
          if (index >= 0) waiting.splice(index, 1);
          reject(signal.reason);
        };
        waiting.push(grant);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}
