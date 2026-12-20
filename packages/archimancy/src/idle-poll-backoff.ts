import { parentPort, workerData } from 'node:worker_threads';
import { type ApplicationPostgresSql, applicationPostgresTransactionPooled } from './postgres-runtime-contract.js';

/** PostgreSQL LISTEN/NOTIFY channel fired when new outbox rows are inserted. */
export const ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL = 'archimancy_outbox_ready';
/** PostgreSQL LISTEN/NOTIFY channel fired when new model-change rows are inserted. */
export const ARCHIMANCY_PG_NOTIFY_MODEL_CHANGES_CHANNEL = 'archimancy_model_changes_ready';
/** PostgreSQL LISTEN/NOTIFY channel fired when new public-stream rows are inserted. */
export const ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL = 'archimancy_public_stream_ready';

export interface IdlePollBackoffOptions {
  /** Initial idle sleep delay in ms after the first empty poll. */
  readonly minMs: number;
  /** Maximum idle sleep delay cap in ms. */
  readonly maxMs: number;
  /** Exponential growth factor per consecutive empty poll. Defaults to 2. */
  readonly factor?: number;
  /** Equal-jitter spread ratio in `[0, 1]`. Defaults to 0.5 (`[50%, 100%]` of ceiling). */
  readonly jitterRatio?: number;
  /** Uniform random source in `[0, 1)`. Defaults to `Math.random`. */
  readonly random?: () => number;
}

export interface AdaptiveIdlePoller {
  /** Resets idle backoff immediately after active work is observed. */
  recordActive(): void;
  /** Advances the idle counter and returns the next jittered sleep delay in ms. */
  recordIdle(): number;
  /** Wakes any in-flight idle sleep immediately and resets idle count to 0. */
  wake(): void;
  /** Current consecutive idle poll count. */
  currentIdleCount(): number;
  /** Sleeps for `delayMs` unless interrupted by `wake()` or `signal`. */
  wait(delayMs: number, signal?: AbortSignal): Promise<'elapsed' | 'woken' | 'aborted'>;
}

export interface PostgresNotifyWakeupHandle {
  readonly active: boolean;
  close(): Promise<void>;
}

export interface PostgresNotifyWakeupOptions {
  /**
   * Process-wide deduplication key (typically the database URL) so multiple
   * workers or channels in the same process share at most one `LISTEN` connection.
   */
  readonly key?: string;
  /** Optional environment map inspected for `ARCHIMANCY_PG_NOTIFY_WAKEUP=off|on`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * When true (or when running inside a `stream-processor-group` worker thread),
   * skips opening a per-thread `LISTEN` connection unless `ARCHIMANCY_PG_NOTIFY_WAKEUP=on`.
   */
  readonly groupMember?: boolean;
}

/**
 * Computes capped exponential idle polling delay with equal jitter so idle pods
 * back off smoothly (e.g. `250ms -> 5s` or `1s -> 10s`) without synchronizing
 * into a thundering herd. Returns `0` when `idleCount <= 0`.
 */
export function computeIdlePollDelayMs(
  idleCount: number,
  options: IdlePollBackoffOptions,
): number {
  if (!Number.isFinite(idleCount) || idleCount <= 0) return 0;
  const minMs = Math.max(1, options.minMs);
  const maxMs = Math.max(minMs, options.maxMs);
  const factor = options.factor !== undefined && Number.isFinite(options.factor) && options.factor >= 1
    ? options.factor
    : 2;
  const jitterRatio = options.jitterRatio !== undefined && Number.isFinite(options.jitterRatio)
    ? Math.min(1, Math.max(0, options.jitterRatio))
    : 0.5;
  const exponent = Math.min(Math.max(0, Math.floor(idleCount) - 1), 16);
  const ceiling = Math.min(maxMs, minMs * factor ** exponent);
  const sample = (options.random ?? Math.random)();
  const clamped = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  const delay = ceiling * (1 - jitterRatio + clamped * jitterRatio);
  return Math.max(1, Math.round(Math.min(maxMs, delay)));
}

/**
 * Stateful adaptive idle backoff controller with instant local or PostgreSQL
 * `NOTIFY` wakeups.
 */
export function createAdaptiveIdlePoller(options: IdlePollBackoffOptions): AdaptiveIdlePoller {
  let idleCount = 0;
  let pendingWake: (() => void) | undefined;
  let wokenBeforeWait = false;

  return {
    recordActive() {
      idleCount = 0;
    },
    recordIdle() {
      idleCount += 1;
      return computeIdlePollDelayMs(idleCount, options);
    },
    wake() {
      idleCount = 0;
      if (pendingWake) {
        const trigger = pendingWake;
        pendingWake = undefined;
        trigger();
      } else {
        wokenBeforeWait = true;
      }
    },
    currentIdleCount() {
      return idleCount;
    },
    wait(delayMs: number, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.resolve('aborted');
      if (wokenBeforeWait) {
        wokenBeforeWait = false;
        return Promise.resolve('woken');
      }
      const boundedDelay = Math.max(0, Math.round(delayMs));
      if (boundedDelay === 0) return Promise.resolve('elapsed');
      return new Promise<'elapsed' | 'woken' | 'aborted'>((resolve) => {
        let settled = false;
        const finish = (outcome: 'elapsed' | 'woken' | 'aborted') => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (pendingWake === onWake) pendingWake = undefined;
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const onWake = () => finish('woken');
        const onAbort = () => finish('aborted');
        const timer = setTimeout(() => finish('elapsed'), boundedDelay);
        pendingWake = onWake;
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

interface SharedNotifyChannelEntry {
  readonly listeners: Set<() => void>;
  readonly ready: Promise<{ readonly unlisten?: (() => Promise<void> | void) | undefined }>;
}

interface SharedNotifyHub {
  readonly sql: object;
  readonly listen: (...args: unknown[]) => unknown;
  readonly channels: Map<string, SharedNotifyChannelEntry>;
}

const sharedNotifyHubsByKey = new Map<string, SharedNotifyHub>();
const sharedNotifyHubsBySql = new WeakMap<object, SharedNotifyHub>();
const streamProcessorGroupMemberMarker = 'archimancyStreamProcessorGroupMember';

function isStreamProcessorGroupMemberThread(): boolean {
  return parentPort !== null
    && workerData !== null
    && typeof workerData === 'object'
    && typeof Reflect.get(workerData, streamProcessorGroupMemberMarker) === 'string';
}

function shouldOpenNotifyListener(options: PostgresNotifyWakeupOptions): boolean {
  const env = options.env ?? process.env;
  if (applicationPostgresTransactionPooled(env)) return false;
  const raw = env.ARCHIMANCY_PG_NOTIFY_WAKEUP?.trim().toLowerCase();
  if (raw === 'off' || raw === 'false' || raw === '0') return false;
  if (raw === 'on' || raw === 'true' || raw === '1') return true;
  const inGroupMember = options.groupMember ?? isStreamProcessorGroupMemberThread();
  return !inGroupMember;
}

/**
 * Best-effort PostgreSQL `LISTEN` subscription for immediate worker wakeup.
 *
 * Multiplexes subscribers sharing the same `key` (or `sql` client) onto a
 * single `LISTEN` connection per `(process, key)` so worker pods never open
 * duplicate listener connections against PostgreSQL's `max_connections` cap.
 * Automatically skips per-thread `LISTEN` connections inside worker-thread
 * stream-processor groups (unless explicitly enabled via
 * `ARCHIMANCY_PG_NOTIFY_WAKEUP=on`), and fails open to adaptive idle polling on
 * any driver or connection error (including `53300 too_many_connections`).
 */
export async function subscribePostgresNotifyWakeup(
  sql: ApplicationPostgresSql | unknown,
  channel: string,
  onWake: () => void,
  options: PostgresNotifyWakeupOptions = {},
): Promise<PostgresNotifyWakeupHandle> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(channel)) {
    throw new Error(`Invalid PostgreSQL NOTIFY channel ${JSON.stringify(channel)}.`);
  }
  if (!shouldOpenNotifyListener(options)) {
    return { active: false, async close() {} };
  }
  if (!sql || typeof sql !== 'object') {
    return { active: false, async close() {} };
  }
  const listen = Reflect.get(sql, 'listen');
  if (typeof listen !== 'function') {
    return { active: false, async close() {} };
  }
  const normalizedKey = options.key?.trim() || undefined;
  let hub = normalizedKey ? sharedNotifyHubsByKey.get(normalizedKey) : sharedNotifyHubsBySql.get(sql);
  if (!hub) {
    hub = { sql, listen, channels: new Map() };
    if (normalizedKey) sharedNotifyHubsByKey.set(normalizedKey, hub);
    else sharedNotifyHubsBySql.set(sql, hub);
  }
  const activeHub = hub;
  let entry = activeHub.channels.get(channel);
  if (!entry) {
    const listeners = new Set<() => void>();
    const ready = Promise.resolve()
      .then(async () => {
        const subscription: unknown = await Reflect.apply(activeHub.listen, activeHub.sql, [channel, () => {
          for (const listener of [...listeners]) {
            try {
              listener();
            } catch {
              // Wakeup notifications are best-effort hints.
            }
          }
        }]);
        const unlistenFn = subscription && typeof subscription === 'object' ? Reflect.get(subscription, 'unlisten') : undefined;
        return {
          unlisten: typeof unlistenFn === 'function'
            ? () => Promise.resolve(Reflect.apply(unlistenFn, subscription, [])).then(() => undefined)
            : undefined,
        };
      });
    entry = { listeners, ready };
    activeHub.channels.set(channel, entry);
  }
  entry.listeners.add(onWake);
  const currentEntry = entry;
  try {
    const handle = await currentEntry.ready;
    let closed = false;
    return {
      active: true,
      async close() {
        if (closed) return;
        closed = true;
        currentEntry.listeners.delete(onWake);
        if (currentEntry.listeners.size > 0) return;
        if (activeHub.channels.get(channel) === currentEntry) {
          activeHub.channels.delete(channel);
        }
        if (activeHub.channels.size === 0 && normalizedKey && sharedNotifyHubsByKey.get(normalizedKey) === activeHub) {
          sharedNotifyHubsByKey.delete(normalizedKey);
        }
        await Promise.resolve(handle.unlisten?.()).catch(() => undefined);
      },
    };
  } catch {
    currentEntry.listeners.delete(onWake);
    if (currentEntry.listeners.size === 0 && activeHub.channels.get(channel) === currentEntry) {
      activeHub.channels.delete(channel);
    }
    if (activeHub.channels.size === 0 && normalizedKey && sharedNotifyHubsByKey.get(normalizedKey) === activeHub) {
      sharedNotifyHubsByKey.delete(normalizedKey);
    }
    return { active: false, async close() {} };
  }
}
