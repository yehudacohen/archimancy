import { createAdaptiveIdlePoller } from '@archimancy/archimancy/processor-runtime';

/**
 * One piece of in-process work. `tick` does a bounded amount and reports
 * whether it found any; `start` and `stop` bracket units that own timers
 * (the local schedule runtime) or resources.
 */
export interface SatelliteWorkUnit {
  readonly name: string;
  start?(): Promise<void>;
  tick?(): Promise<{ readonly active: boolean }>;
  stop?(): Promise<void>;
}

export interface SatelliteExecutorOptions {
  readonly units: readonly SatelliteWorkUnit[];
  /** Idle backoff bounds for the background loop. */
  readonly idle?: { readonly minMs?: number; readonly maxMs?: number };
  readonly onError?: (unit: string, error: unknown) => void;
}

export interface SatelliteExecutor {
  /** Runs every unit's tick, serially, until a full pass finds no work. */
  runUntilIdle(options?: { readonly maxPasses?: number }): Promise<{ readonly passes: number }>;
  /** Starts the background loop and every unit's `start`. */
  start(): Promise<void>;
  /** Wakes an idle loop, for example after a local commit. */
  wake(): void;
  /**
   * Stops the loop and then every unit, once, started or not (a unit's
   * `stop` releases what it holds). Every unit is stopped even when one
   * throws; the failures are reported to `onError`, or thrown together.
   */
  stop(): Promise<void>;
}

/**
 * The satellite's in-process executor: one loop, one process, no worker
 * pool. Units run one at a time, which matches PGlite's single writer and
 * keeps delivery order inside a unit. The idle backoff is the framework's
 * own adaptive poller, as used by the generated processor workers.
 */
export function createSatelliteExecutor(options: SatelliteExecutorOptions): SatelliteExecutor {
  const names = new Set<string>();
  for (const unit of options.units) {
    if (!unit.name.trim() || names.has(unit.name)) throw new Error('SATELLITE_EXECUTOR_UNIT_INVALID: unit names must be unique.');
    names.add(unit.name);
  }
  const poller = createAdaptiveIdlePoller({ minMs: options.idle?.minMs ?? 50, maxMs: options.idle?.maxMs ?? 5_000 });
  const ticking = options.units.filter(unit => unit.tick);
  let controller: AbortController | undefined;
  let loop: Promise<void> | undefined;
  let running: Promise<boolean> | undefined;
  let unitsStopped = false;

  // One pass at a time, whether from the loop or a direct runUntilIdle.
  function pass(): Promise<boolean> {
    const next = (running ?? Promise.resolve(false)).catch(() => false).then(async () => {
      let active = false;
      for (const unit of ticking) {
        try {
          active = (await unit.tick?.())?.active === true || active;
        } catch (error) {
          if (!options.onError) throw error;
          options.onError(unit.name, error);
        }
      }
      return active;
    });
    running = next;
    return next;
  }

  return Object.freeze({
    async runUntilIdle(runOptions: { readonly maxPasses?: number } = {}) {
      const maxPasses = runOptions.maxPasses ?? 100;
      for (let passes = 1; passes <= maxPasses; passes += 1) {
        if (!await pass()) return { passes };
      }
      throw new Error(`SATELLITE_EXECUTOR_NOT_IDLE: work remained after ${maxPasses} passes.`);
    },
    async start() {
      if (controller) return;
      unitsStopped = false;
      const started: SatelliteWorkUnit[] = [];
      try {
        for (const unit of options.units) {
          await unit.start?.();
          started.push(unit);
        }
      } catch (error) {
        for (const unit of started.reverse()) await unit.stop?.().catch(() => undefined);
        throw error;
      }
      const current = new AbortController();
      controller = current;
      loop = (async () => {
        while (!current.signal.aborted) {
          let active = false;
          try { active = await pass(); } catch (error) { options.onError?.('executor', error); }
          if (active) poller.recordActive();
          // Yield to the event loop even when busy, so local requests interleave.
          await poller.wait(active ? 1 : poller.recordIdle(), current.signal);
        }
      })();
    },
    wake() { poller.wake(); },
    async stop() {
      const current = controller;
      controller = undefined;
      if (current) {
        current.abort();
        poller.wake();
        await loop;
      }
      await running?.catch(() => undefined);
      if (unitsStopped) return;
      unitsStopped = true;
      const failures: unknown[] = [];
      for (const unit of [...options.units].reverse()) {
        try {
          await unit.stop?.();
        } catch (error) {
          if (options.onError) options.onError(unit.name, error);
          else failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'SATELLITE_EXECUTOR_STOP_FAILED: more than one unit failed to stop.');
    },
  });
}
