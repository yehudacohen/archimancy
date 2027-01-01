import { rivetEventLanes, rivetEventShards, rivetEventStream } from './event-log.js';
import {
  type CanonicalRivetEventSubjects,
  canonicalizeEventSubjects,
  type RivetEventDelivery,
  type RivetEventPull,
} from './event-stream-actor.js';
import { acquireRivetHost, type RivetClient, type RivetEngineConnection } from './host.js';
import { isRivetActionNotFoundError } from './rivet-errors.js';
import { rivetRetryAfterHintMs } from './transient-capacity.js';

export { rivetRetryAfterHintMs } from './transient-capacity.js';

export type RivetEventStreamHandle = ReturnType<typeof rivetEventStream>;

export interface RivetDeliveryLoopOptions {
  readonly connection: RivetEngineConnection;
  readonly stream: string;
  /** Number of deterministic hash shards (`1..64`) per lane. Defaults to `1`. */
  readonly shards?: number;
  /** Priority-ordered lanes (earlier lanes drain before later lanes). Defaults to `['default']`. */
  readonly lanes?: readonly string[];
  /** Optional explicit shard indices (`0..shards-1`) this loop polls; defaults to all shards. */
  readonly shardSubset?: readonly number[];
  /**
   * When `true` on a sharded or non-default-lane stream, poll the legacy
   * single-actor `[stream]` key at highest priority before sharded actors
   * until it is drained.
   */
  readonly drainLegacyStream?: boolean;
  readonly pull: Omit<RivetEventPull, 'max'>;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  /** Optional adaptive idle backoff ceiling per shard target. */
  readonly maxIdlePollIntervalMs?: number;
  /** Optional clock source in ms for deterministic tests. */
  readonly now?: () => number;
  readonly log: (event: string, context: Readonly<Record<string, unknown>>) => void;
}

export interface RivetDeliveryLoopLease {
  readonly client: RivetClient;
  release(): Promise<void>;
}

export interface RivetTransientRetryDelayOptions {
  /** Base delay in ms for attempt 1. Defaults to 250ms. */
  readonly initialDelayMs?: number;
  /** Maximum delay cap in ms. Defaults to 5000ms. */
  readonly maxDelayMs?: number;
  /** Optional error object inspected for `retry_after_ms` metadata hints. */
  readonly cause?: unknown;
  /** Uniform random source in `[0, 1)`; defaults to `Math.random`. */
  readonly random?: () => number;
}

const defaultInitialRetryDelayMs = 250;
const defaultMaxRetryDelayMs = 5_000;
const defaultEnvoyRegistrationInitialDelayMs = 500;
const defaultEnvoyRegistrationMaxDelayMs = 30_000;

/**
 * Computes capped exponential backoff with full jitter (`[0, ceiling]`) for
 * envoy connect/registration refusals, honoring any server `retry_after_ms`
 * hint strictly as a lower floor (capped by `maxDelayMs`) so a small server
 * hint (such as `100ms`) never collapses retries into a flat storm.
 */
export function rivetEnvoyRegistrationDelayMs(
  attempt: number,
  options: RivetTransientRetryDelayOptions = {},
): number {
  const initialDelayMs = Math.max(1, options.initialDelayMs ?? defaultEnvoyRegistrationInitialDelayMs);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? defaultEnvoyRegistrationMaxDelayMs);
  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const ceiling = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.min(normalizedAttempt - 1, 10));
  const sample = (options.random ?? Math.random)();
  const clampedSample = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  const fullJitterMs = clampedSample * ceiling;
  const hintMs = rivetRetryAfterHintMs(options.cause);
  const floorMs = hintMs !== undefined ? Math.min(maxDelayMs, hintMs) : 0;
  return Math.max(1, Math.round(Math.min(maxDelayMs, Math.max(floorMs, fullJitterMs))));
}

const NON_RETRYABLE_ENVOY_REGISTRATION_PATTERN =
  /(?:unauthorized|forbidden|invalid[_ ]token|auth(?:entication)?\s+(?:failed|required)|pool\.not_found|namespace\.not_found|HTTP\s+40[134]\b)/iu;
const RETRYABLE_ENVOY_REGISTRATION_PATTERN =
  /(?:1013|connect_unavailable|command_capacity|service_unavailable|overloaded|request_deadline_exceeded|retry_after_ms|retry\s+after\s+\d+\s*ms|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch\s+failed|failed\s+to\s+fetch\s+metadata|unavailable|timed\s+out|timeout)/iu;

/**
 * Distinguishes transient Rivet envoy connect/registration refusals (such as
 * close code 1013, storage overload, or startup deadlines) from permanent
 * authentication/configuration errors that must fail fast.
 */
export function isRetryableRivetEnvoyRegistrationError(cause: unknown): boolean {
  if (rivetRetryAfterHintMs(cause) !== undefined) return true;
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'string') {
      if (NON_RETRYABLE_ENVOY_REGISTRATION_PATTERN.test(current)) return false;
      if (RETRYABLE_ENVOY_REGISTRATION_PATTERN.test(current)) return true;
      break;
    }
    if (typeof current !== 'object') break;
    const code = Reflect.get(current, 'code');
    if (code === 1013 || code === '1013' || code === 'request_deadline_exceeded' || code === 'overloaded') {
      return true;
    }
    for (const field of ['reason', 'message', 'code'] as const) {
      const value = Reflect.get(current, field);
      if (typeof value !== 'string') continue;
      if (NON_RETRYABLE_ENVOY_REGISTRATION_PATTERN.test(value)) return false;
      if (RETRYABLE_ENVOY_REGISTRATION_PATTERN.test(value)) return true;
    }
    const next = Reflect.get(current, 'cause');
    if (next === current) break;
    current = next;
  }
  return false;
}

/**
 * Computes jittered exponential backoff (`250ms -> 5s` capped by default) for
 * transient Rivet pull / overload / 1013 / `request_deadline_exceeded` errors
 * so restarting pods desynchronize instead of thundering-herding `rivet-0`.
 */
export function rivetTransientRetryDelayMs(
  failures: number,
  options: RivetTransientRetryDelayOptions = {},
): number {
  const initialDelayMs = Math.max(1, options.initialDelayMs ?? defaultInitialRetryDelayMs);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? defaultMaxRetryDelayMs);
  const attempt = Math.max(1, Math.floor(failures));
  const ceiling = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.min(attempt - 1, 10));
  const sample = (options.random ?? Math.random)();
  const clampedSample = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  const jittered = ceiling * (0.5 + clampedSample * 0.5);
  const hintMs = rivetRetryAfterHintMs(options.cause);
  const effective = hintMs !== undefined ? Math.max(jittered, Math.min(maxDelayMs, hintMs)) : jittered;
  return Math.max(1, Math.round(Math.min(maxDelayMs, effective)));
}

interface DeliveryShardTarget {
  readonly lane: string;
  readonly shard: number;
  readonly handle: RivetEventStreamHandle;
  nextPollAtMs: number;
  idleDelayMs: number;
  failures: number;
  registeredPullUnsupported: boolean;
}

function isSubjectsNotRegisteredError(cause: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (Reflect.get(current, 'code') === 'subjects_not_registered') {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}

async function pullTargetBatch(
  target: DeliveryShardTarget,
  pull: Omit<RivetEventPull, 'max'>,
  max: number,
  canonicalSubjects: CanonicalRivetEventSubjects | undefined,
): Promise<readonly RivetEventDelivery[]> {
  if (!canonicalSubjects || target.registeredPullUnsupported) {
    return target.handle.pull({ ...pull, max });
  }
  const pullRegistered = Reflect.get(target.handle, 'pullRegistered');
  const registerSubjects = Reflect.get(target.handle, 'registerSubjects');
  if (typeof pullRegistered !== 'function' || typeof registerSubjects !== 'function') {
    target.registeredPullUnsupported = true;
    return target.handle.pull({ ...pull, max });
  }
  const request = {
    consumer: pull.consumer,
    channel: pull.channel,
    max,
    ackWaitMs: pull.ackWaitMs,
    subjectsDigest: canonicalSubjects.subjectsDigest,
  };
  try {
    return await target.handle.pullRegistered(request);
  } catch (cause) {
    if (isRivetActionNotFoundError(cause)) {
      target.registeredPullUnsupported = true;
      return target.handle.pull({ ...pull, max });
    }
    if (!isSubjectsNotRegisteredError(cause)) {
      throw cause;
    }
    try {
      await target.handle.registerSubjects({
        consumer: pull.consumer,
        channel: pull.channel,
        subjects: canonicalSubjects.subjects,
        subjectsDigest: canonicalSubjects.subjectsDigest,
      });
    } catch (registerCause) {
      if (isRivetActionNotFoundError(registerCause)) {
        target.registeredPullUnsupported = true;
        return target.handle.pull({ ...pull, max });
      }
      throw registerCause;
    }
    return target.handle.pullRegistered(request);
  }
}

function resolveShardSubset(shards: number, subset: readonly number[] | undefined): readonly number[] {
  if (subset === undefined) {
    return Array.from({ length: shards }, (_, index) => index);
  }
  if (!Array.isArray(subset) || subset.length === 0) {
    throw new Error('Rivet delivery loop shardSubset must be a non-empty array when specified.');
  }
  const seen = new Set<number>();
  const resolved: number[] = [];
  for (const index of subset) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= shards) {
      throw new Error(`Rivet delivery loop shardSubset index ${String(index)} must be an integer in [0, ${shards - 1}].`);
    }
    if (seen.has(index)) {
      throw new Error(`Rivet delivery loop shardSubset contains duplicate shard ${index}.`);
    }
    seen.add(index);
    resolved.push(index);
  }
  return resolved;
}

/**
 * The durable pull loop shared by event consumers and command processors:
 * each `(stream, lane, shard)` actor owns its own cursor and outstanding
 * deliveries, so a restarted process resumes where the last settlement left off.
 * Lanes are polled in declared priority order (e.g. `'hot'` before `'bulk'`) with
 * round-robin rotation across shards inside each lane and adaptive per-shard idle
 * backoff so idle shards do not waste RPC budget. Up to `concurrency` deliveries
 * run at once, and each delivery settles against the exact shard actor that
 * yielded it. A handler failure stops pulling; `closed` rejects once in-flight
 * deliveries settle.
 */
export async function startRivetDeliveryLoop(
  options: RivetDeliveryLoopOptions,
  handle: (delivery: RivetEventDelivery, stream: RivetEventStreamHandle) => Promise<unknown>,
): Promise<{ readonly closed: Promise<void>; drain(): Promise<void> }> {
  return startRivetDeliveryLoopInternal(
    options,
    handle,
    (connection) => acquireRivetHost(connection, 'events'),
  );
}

/** @internal Exposed for deterministic multi-shard and multi-lane unit tests without spawning a Rivet engine binary. */
export async function startRivetDeliveryLoopInternal(
  options: RivetDeliveryLoopOptions,
  handle: (delivery: RivetEventDelivery, stream: RivetEventStreamHandle) => Promise<unknown>,
  acquireHost: (connection: RivetEngineConnection) => Promise<RivetDeliveryLoopLease>,
): Promise<{ readonly closed: Promise<void>; drain(): Promise<void> }> {
  const shards = rivetEventShards(options.shards);
  const lanes = rivetEventLanes(options.lanes);
  const shardIndices = resolveShardSubset(shards, options.shardSubset);
  const isShardedOrCustomLane = shards > 1 || lanes.length > 1 || lanes[0] !== 'default';
  const shouldDrainLegacy = isShardedOrCustomLane
    && options.drainLegacyStream === true
    && (options.shardSubset === undefined || shardIndices.includes(0));
  const now = options.now ?? (() => Date.now());
  const lease = await acquireHost(options.connection);

  const legacyGroup: readonly DeliveryShardTarget[] = shouldDrainLegacy
    ? [{
        lane: 'legacy',
        shard: 0,
        handle: rivetEventStream(lease.client, options.stream),
        nextPollAtMs: 0,
        idleDelayMs: options.pollIntervalMs,
        failures: 0,
        registeredPullUnsupported: false,
      }]
    : [];
  const laneGroups: readonly (readonly DeliveryShardTarget[])[] = [
    ...(legacyGroup.length > 0 ? [legacyGroup] : []),
    ...lanes.map((lane) =>
      shardIndices.map((shard): DeliveryShardTarget => ({
        lane,
        shard,
        handle: rivetEventStream(lease.client, options.stream, { lane, shard, shards }),
        nextPollAtMs: 0,
        idleDelayMs: options.pollIntervalMs,
        failures: 0,
        registeredPullUnsupported: false,
      })),
    ),
  ];
  const canonicalSubjects = options.pull.subjects && options.pull.subjects.length > 0
    ? canonicalizeEventSubjects(options.pull.subjects)
    : undefined;
  const allTargets = laneGroups.flat();
  const isMultiTarget = allTargets.length > 1;
  const maxIdlePollIntervalMs = options.maxIdlePollIntervalMs !== undefined
    ? Math.max(options.pollIntervalMs, positiveInteger(options.maxIdlePollIntervalMs, 'delivery loop maxIdlePollIntervalMs'))
    : Math.max(options.pollIntervalMs, Math.min(2_000, options.pollIntervalMs * 8));
  const laneCursors = laneGroups.map(() => 0);

  let stopping = false;
  let wake: (() => void) | undefined;
  const startPause = (milliseconds: number): { readonly promise: Promise<void>; cancel(): void } => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveFn: (() => void) | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (wake === finish) wake = undefined;
      resolveFn?.();
    };
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve;
      timer = setTimeout(finish, milliseconds);
      wake = finish;
    });
    return { promise, cancel: finish };
  };

  const active = new Set<Promise<void>>();
  let handlerFailure: { readonly cause: unknown } | undefined;
  const start = (delivery: RivetEventDelivery, targetStream: RivetEventStreamHandle) => {
    const running: Promise<void> = Promise.resolve()
      .then(() => handle(delivery, targetStream))
      .then(() => undefined, (cause: unknown) => { handlerFailure ??= { cause }; })
      .finally(() => active.delete(running));
    active.add(running);
  };

  const closed = (async () => {
    while (!stopping && !handlerFailure) {
      let free = options.concurrency - active.size;
      if (free <= 0) {
        await Promise.race(active);
        continue;
      }

      let dispatchedAny = false;
      let shouldRecheckFromTopLane = false;

      for (let laneIndex = 0; laneIndex < laneGroups.length && free > 0 && !stopping && !handlerFailure; laneIndex += 1) {
        const group = laneGroups[laneIndex];
        if (!group) continue;
        const groupLength = group.length;
        let laneHadWork = false;
        let laneMayHaveMore = false;

        for (let checked = 0; checked < groupLength && free > 0 && !stopping && !handlerFailure; checked += 1) {
          const cursor = laneCursors[laneIndex] ?? 0;
          const index = (cursor + checked) % groupLength;
          const target = group[index];
          if (!target) continue;
          const currentNow = now();
          if (target.nextPollAtMs > currentNow) continue;

          // Advance cursor past this shard so sibling shards rotate fairly.
          laneCursors[laneIndex] = (index + 1) % groupLength;

          let batch: readonly RivetEventDelivery[];
          try {
            batch = await pullTargetBatch(target, options.pull, free, canonicalSubjects);
            target.failures = 0;
          } catch (cause) {
            if (Reflect.get(Object(cause), 'code') === 'consumer_incompatible') throw cause;
            target.failures += 1;
            const retryDelayMs = rivetTransientRetryDelayMs(target.failures, {
              initialDelayMs: Math.max(defaultInitialRetryDelayMs, options.pollIntervalMs),
              maxDelayMs: defaultMaxRetryDelayMs,
              cause,
            });
            options.log('archimancy-event-pull-failed', {
              consumer: options.pull.consumer,
              ...(isMultiTarget ? { lane: target.lane, shard: target.shard } : {}),
              errorType: safeErrorType(cause),
              failures: target.failures,
              retryDelayMs,
            });
            target.nextPollAtMs = now() + retryDelayMs;
            continue;
          }

          if (batch.length === 0) {
            const idleDelay = target.idleDelayMs;
            target.nextPollAtMs = now() + idleDelay;
            target.idleDelayMs = Math.min(maxIdlePollIntervalMs, idleDelay * 2);
            continue;
          }

          target.idleDelayMs = options.pollIntervalMs;
          target.nextPollAtMs = 0;
          dispatchedAny = true;
          laneHadWork = true;
          if (batch.length >= free) {
            laneMayHaveMore = true;
          }
          for (const delivery of batch) start(delivery, target.handle);
          free = options.concurrency - active.size;
        }

        // Strict lane priority: if a higher-priority lane still has active work or
        // saturated our concurrency slots, re-poll from the top lane on the next
        // iteration before ever pulling from lower-priority lanes.
        if (laneHadWork && (laneMayHaveMore || free <= 0)) {
          shouldRecheckFromTopLane = true;
          break;
        }
      }

      if (shouldRecheckFromTopLane || dispatchedAny || stopping || handlerFailure) {
        continue;
      }

      const currentNow = now();
      let soonestAtMs = Number.POSITIVE_INFINITY;
      for (const target of allTargets) {
        if (target.nextPollAtMs < soonestAtMs) {
          soonestAtMs = target.nextPollAtMs;
        }
      }
      const waitMs = Math.max(1, soonestAtMs === Number.POSITIVE_INFINITY ? options.pollIntervalMs : soonestAtMs - currentNow);
      const waiter = startPause(waitMs);
      try {
        if (active.size > 0) {
          await Promise.race([...active, waiter.promise]);
        } else {
          await waiter.promise;
        }
      } finally {
        waiter.cancel();
      }
    }
  })().finally(() => Promise.allSettled(active)).then(() => {
    if (handlerFailure) throw handlerFailure.cause;
  });
  return {
    closed,
    async drain() {
      stopping = true;
      wake?.();
      try {
        await closed;
      } finally {
        await lease.release();
      }
    },
  };
}

/** Rivet consumer names share the stream-name alphabet. */
export function rivetConsumerName(consumer: string, label: string): string {
  if (typeof consumer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(consumer)) {
    throw new Error(`Rivet ${label} names must be 1-128 letters, digits, dots, dashes or underscores.`);
  }
  return consumer;
}

export function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Rivet ${label} must be a positive integer.`);
  return value;
}

export function safeErrorType(value: unknown): string {
  if (value instanceof Error) return value.name || 'Error';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'Array';
  return typeof value;
}
