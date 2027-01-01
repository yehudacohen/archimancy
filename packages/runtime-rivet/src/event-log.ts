import { createHash } from 'node:crypto';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import {
  ApplicationEventLogRefusalError,
  isApplicationEventLogRefusal,
  transientEventLogProviderErrorKeys,
} from '@archimancy/archimancy/event-log-refusal';
import type {
  ApplicationEventLogConsumerLag,
  ApplicationEventLogPublisher,
  ApplicationMessageChannel,
  EventLogPublishAcknowledgement,
} from '@archimancy/archimancy/event-log-runtime';
import { boundRivetActorKey } from './actor-key.js';
import { directActorCacheKey, invokeDirectActor } from './direct-actor-handle.js';
import { isRivetEngineUnavailableError } from './engine-attachment.js';
import {
  type RivetEventAppend,
  type RivetEventPull,
  type RivetEventRegisteredPull,
  type RivetEventSettlement,
  type RivetEventSubjectRegistration,
  rivetEventStreamProtocol,
} from './event-stream-actor.js';
import { acquireRivetClient, acquireRivetHost, type RivetClient, type RivetEngineConnection } from './host.js';
import { RivetEventLogDescribeTimeoutError } from './transient-capacity.js';

export { RivetEventLogDescribeTimeoutError } from './transient-capacity.js';

/**
 * How an event-log publisher connects to the Rivet engine:
 * - `'host'` (default): joins the engine as an `'events'` pool actor host (required for single-process / local dev when no standalone consumer hosts streams).
 * - `'client'`: connects as a lightweight client-only publisher without opening a serverful `'events'` envoy WebSocket (used by multi-pod cluster publishers when dedicated consumer/processor pods host the `'events'` pool).
 */
export type RivetEventLogMode = 'host' | 'client';

export interface RivetEventPublishOptions {
  /** Target lane within a multi-lane stream. Defaults to the stream's first configured lane (`'default'`). */
  readonly lane?: string;
}

export interface RivetEventLogConsumerLag extends ApplicationEventLogConsumerLag {
  /** Per-lane aggregated lag breakdown when a stream uses multiple lanes or non-default lanes. */
  readonly byLane?: Readonly<Record<string, ApplicationEventLogConsumerLag>>;
  /** Lag remaining on the legacy single-actor `[stream]` key while `drainLegacyStream: true`. */
  readonly legacy?: ApplicationEventLogConsumerLag;
}

export interface RivetEventLogPublisher extends ApplicationEventLogPublisher {
  publish(
    envelope: ApplicationMessageEnvelope<object>,
    channel?: ApplicationMessageChannel,
    options?: RivetEventPublishOptions,
  ): Promise<EventLogPublishAcknowledgement>;
  publishBatch(
    envelopes: readonly ApplicationMessageEnvelope<object>[],
    channel?: ApplicationMessageChannel,
    options?: RivetEventPublishOptions,
  ): Promise<readonly EventLogPublishAcknowledgement[]>;
  consumerLag(consumer: string): Promise<RivetEventLogConsumerLag>;
}

export interface RivetEventLogOptions extends RivetEngineConnection {
  /**
   * Engine node pool that hosts the stream actors. It must not be the pool
   * application actors use (`ActorRuntime.rivet`'s pool). Defaults to `events`.
   */
  readonly pool?: string;
  /** Stable stream identity; one Rivet actor owns each `(stream, lane, shard)` partition. */
  readonly stream: string;
  /** Number of deterministic hash shards (`1..64`) per lane. Defaults to `1`. */
  readonly shards?: number;
  /** Priority-ordered lanes (for example `['hot', 'bulk']`). Defaults to `['default']`. */
  readonly lanes?: readonly string[];
  /** When `true`, `consumerLag()` includes the legacy single-actor `[stream]` key while draining it during shard cutover. */
  readonly drainLegacyStream?: boolean;
  /** Limits-style retention, which also bounds message-id deduplication. Defaults to seven days. */
  readonly retentionSeconds?: number;
  /** Connection mode: `'host'` (default) or `'client'` for multi-pod publisher-only workloads. */
  readonly mode?: RivetEventLogMode;
  /**
   * Cache TTL in milliseconds for successful `verify()` readiness checks so
   * frequent `/ready` probes across many pods do not hammer Rivet `depot`
   * storage with repeated `describe()` RPCs. Defaults to `30_000` (`0` disables caching).
   */
  readonly verifyCacheTtlMs?: number;
  /** Optional clock source in ms for deterministic tests. */
  readonly now?: () => number;
  /** Optional random source in `[0, 1)` used to jitter verify cache TTLs across pods. */
  readonly random?: () => number;
  /** Optional fetch implementation used for lightweight `/health` probes in client mode. */
  readonly fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
  /** Maximum duration in milliseconds to await a Rivet stream `describe()` RPC during `verify()`. Defaults to `5_000`. */
  readonly describeTimeoutMs?: number;
}

interface RivetEventLogLease {
  readonly client: RivetClient;
  release(): Promise<void>;
}

interface RivetEventLogRuntimeAdapters {
  readonly acquireHost: (connection: RivetEngineConnection) => Promise<RivetEventLogLease>;
  readonly acquireClient: (connection: RivetEngineConnection) => RivetEventLogLease;
}

/** Default Rivet event-log stream retention (7 days / 604_800 seconds). */
export const defaultRivetEventRetentionSeconds = 7 * 24 * 60 * 60;
/** Minimum allowed Rivet event-log stream retention (60 seconds). */
export const minRivetEventRetentionSeconds = 60;

/**
 * Resolves Rivet event-log retention seconds. When `ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS`
 * is set in `env`, it overrides the compiled `requested` value so platform-level retention
 * settings apply at runtime without recompiling application code. Fails closed on invalid values.
 */
export function resolveRivetEventRetentionSeconds(
  requested?: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: { readonly label?: string } = {},
): number {
  const label = options.label ?? 'event-log';
  let value = requested;
  const rawEnv = env.ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS?.trim();
  if (rawEnv !== undefined && rawEnv.length > 0) {
    if (!/^\d+$/u.test(rawEnv)) {
      throw new Error(
        `RIVET_EVENT_RETENTION_INVALID: ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS=${JSON.stringify(rawEnv)} must be an integer >= ${minRivetEventRetentionSeconds}.`,
      );
    }
    const parsed = Number(rawEnv);
    if (!Number.isSafeInteger(parsed) || parsed < minRivetEventRetentionSeconds) {
      throw new Error(
        `RIVET_EVENT_RETENTION_INVALID: ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS=${JSON.stringify(rawEnv)} must be an integer >= ${minRivetEventRetentionSeconds}.`,
      );
    }
    value = parsed;
  }
  if (value === undefined) {
    value = defaultRivetEventRetentionSeconds;
  }
  if (!Number.isSafeInteger(value) || value < minRivetEventRetentionSeconds) {
    throw new Error(
      `RIVET_EVENT_RETENTION_INVALID: Rivet ${label} retentionSeconds (${String(value)}) must be a safe integer >= ${minRivetEventRetentionSeconds}.`,
    );
  }
  return value;
}

const defaultVerifyCacheTtlMs = 30_000;
const healthCheckTimeoutMs = 3_000;
const defaultDescribeTimeoutMs = 5_000;
const maxAppendBatchSize = 256;
/** Conservative UTF-8 wire byte budget per `appendBatch` RPC (2 MiB, well under the 4 MiB default Rivet actor message limit). */
const maxAppendBatchBytes = 2 * 1024 * 1024;

function sliceAppendBatchByCountAndBytes<T extends {
  readonly messageId: string;
  readonly channel: ApplicationMessageChannel;
  readonly subject: string;
  readonly envelope: string;
  readonly retentionMs: number;
}>(
  requests: readonly T[],
  maxCount = maxAppendBatchSize,
  maxBytes = maxAppendBatchBytes,
): readonly { readonly offset: number; readonly items: readonly T[] }[] {
  const slices: { readonly offset: number; readonly items: readonly T[] }[] = [];
  let sliceStart = 0;
  let sliceBytes = 2; // '[' and ']' JSON array wrapper overhead
  let sliceCount = 0;
  for (let i = 0; i < requests.length; i += 1) {
    const request = requests[i];
    if (!request) continue;
    const itemBytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
    const addedBytes = itemBytes + (sliceCount > 0 ? 1 : 0); // ',' separator between entries
    if (sliceCount > 0 && (sliceCount >= maxCount || sliceBytes + addedBytes > maxBytes)) {
      slices.push({ offset: sliceStart, items: requests.slice(sliceStart, i) });
      sliceStart = i;
      sliceBytes = 2 + itemBytes;
      sliceCount = 1;
    } else {
      sliceBytes += addedBytes;
      sliceCount += 1;
    }
  }
  if (sliceCount > 0) {
    slices.push({ offset: sliceStart, items: requests.slice(sliceStart) });
  }
  return slices;
}

/** The node pool event-log streams join unless one is named. */
export const defaultRivetEventPool = 'events';
const partialPublishAcknowledgementsSymbol = Symbol.for('archimancy.eventLog.partialAcknowledgements');
/** Default lane when no explicit lanes are declared. */
export const defaultRivetEventLane = 'default';
/** Maximum shard count per lane for bounded fan-out. */
export const maxRivetEventShards = 64;

export function rivetEventPool(pool: string | undefined): string {
  return pool ?? defaultRivetEventPool;
}

export function createRivetEventLog(options: RivetEventLogOptions): RivetEventLogPublisher {
  return createRivetEventLogInternal(options, {
    acquireHost: (connection) => acquireRivetHost(connection, 'events'),
    acquireClient: (connection) => acquireRivetClient(connection),
  });
}

/** @internal Exposed for deterministic unit tests without spawning a Rivet engine binary. */
export function createRivetEventLogInternal(
  options: RivetEventLogOptions,
  adapters: RivetEventLogRuntimeAdapters,
): RivetEventLogPublisher {
  const stream = rivetStreamName(options.stream);
  const shards = rivetEventShards(options.shards);
  const lanes = rivetEventLanes(options.lanes);
  const laneSet = new Set(lanes);
  const defaultLane = lanes[0] ?? defaultRivetEventLane;
  const isDefaultSingleShard = shards === 1 && lanes.length === 1 && defaultLane === defaultRivetEventLane;
  const drainLegacyStream = options.drainLegacyStream === true && !isDefaultSingleShard;
  const retentionMs = resolveRivetEventRetentionSeconds(options.retentionSeconds, process.env, { label: 'event-log' }) * 1_000;
  const mode = resolveEventLogMode(options.mode);
  const verifyCacheTtlMs = resolveVerifyCacheTtlMs(options.verifyCacheTtlMs);
  const describeTimeoutMs = resolveDescribeTimeoutMs(options.describeTimeoutMs);
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const fetchFn = options.fetch ?? globalThis.fetch;

  let lease: Promise<RivetEventLogLease> | undefined;
  let verifiedUntilMs = 0;
  let protocolVerified = false;
  let inFlightVerify: Promise<void> | undefined;

  const invalidateVerification = () => {
    verifiedUntilMs = 0;
    protocolVerified = false;
  };

  // A failed append or lag read says the engine is unhealthy right now, not
  // that the stream changed protocol. Expire only the cached readiness so the
  // next verify() in client mode is the cheap /health probe, not another
  // describe() through engine storage that is already struggling.
  const expireVerification = () => {
    verifiedUntilMs = 0;
  };

  const nextVerifiedUntilMs = (): number => {
    if (verifyCacheTtlMs === 0) return 0;
    const sample = random();
    const clamped = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
    // Jitter TTL in [1.0x, 1.25x] so 50+ pods never expire in lockstep.
    return now() + Math.round(verifyCacheTtlMs * (1 + clamped * 0.25));
  };

  const acquire = async (): Promise<RivetEventLogLease> => {
    const connection: RivetEngineConnection = { ...options, pool: rivetEventPool(options.pool) };
    lease ??= mode === 'client'
      ? Promise.resolve().then(() => adapters.acquireClient(connection))
      : adapters.acquireHost(connection);
    try {
      return await lease;
    } catch (cause) {
      lease = undefined;
      throw cause;
    }
  };

  const handleFor = async (lane: string, shard: number) =>
    rivetEventStream((await acquire()).client, stream, { lane, shard, shards });

  const handle = async () => handleFor(defaultLane, 0);

  const checkEngineHealth = async (): Promise<void> => {
    // Ensure connection invariants (such as refusing embedded credentials) are enforced.
    await acquire();
    const healthUrl = new URL('/health', options.endpoint);
    const response = await fetchFn(healthUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(healthCheckTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`archimancy-eventlog-engine-unhealthy: Rivet engine health check returned HTTP ${response.status}.`);
    }
  };

  const describeStreamWithTimeout = async () => {
    const streamHandle = await handle();
    const describePromise = streamHandle.describe();
    // Avoid unhandled rejections if the timeout wins and describe() rejects later.
    describePromise.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        describePromise,
        new Promise<Awaited<typeof describePromise>>((_, reject) => {
          timer = setTimeout(() => {
            reject(new RivetEventLogDescribeTimeoutError(stream, describeTimeoutMs));
          }, describeTimeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const performVerify = async (): Promise<void> => {
    try {
      if (mode === 'client' && protocolVerified) {
        await checkEngineHealth();
      } else {
        const description = await describeStreamWithTimeout();
        if (description.protocol !== rivetEventStreamProtocol) {
          throw new ApplicationEventLogRefusalError('archimancy-eventlog-stream-incompatible', `Rivet stream ${stream} speaks ${String(description.protocol)}, expected ${rivetEventStreamProtocol}.`);
        }
        protocolVerified = true;
      }
      verifiedUntilMs = nextVerifiedUntilMs();
    } catch (cause) {
      invalidateVerification();
      throw rivetEventLogFailure(cause);
    }
  };

  return {
    async verify() {
      if (verifyCacheTtlMs > 0 && now() < verifiedUntilMs) {
        return;
      }
      if (!inFlightVerify) {
        inFlightVerify = performVerify().finally(() => {
          inFlightVerify = undefined;
        });
      }
      return inFlightVerify;
    },
    async publish(envelope, channel = 'events', publishOptions) {
      const lane = publishOptions?.lane ?? defaultLane;
      if (!laneSet.has(lane)) {
        throw new Error(`Rivet event-log lane ${JSON.stringify(lane)} is not declared on stream ${stream} (declared: ${lanes.join(', ')}).`);
      }
      const partitionKey = envelope.partitionKey ?? envelope.id;
      const shard = rivetEventShardIndex(partitionKey, shards);
      const subject = rivetEventSubject(envelope, channel);
      try {
        const acknowledgement = await (await handleFor(lane, shard)).append({
          messageId: envelope.id,
          channel,
          subject,
          envelope: JSON.stringify(envelope),
          retentionMs,
        });
        return { stream, sequence: acknowledgement.sequence, duplicate: acknowledgement.duplicate, subject: acknowledgement.subject, messageId: envelope.id };
      } catch (cause) {
        expireVerification();
        throw rivetEventLogFailure(cause);
      }
    },
    async publishBatch(envelopes, channel = 'events', publishOptions) {
      if (envelopes.length === 0) return [];
      const lane = publishOptions?.lane ?? defaultLane;
      if (!laneSet.has(lane)) {
        throw new Error(`Rivet event-log lane ${JSON.stringify(lane)} is not declared on stream ${stream} (declared: ${lanes.join(', ')}).`);
      }
      const groups = new Map<number, {
        readonly indices: number[];
        readonly requests: {
          readonly messageId: string;
          readonly channel: ApplicationMessageChannel;
          readonly subject: string;
          readonly envelope: string;
          readonly retentionMs: number;
        }[];
        readonly messageIds: string[];
      }>();
      for (let index = 0; index < envelopes.length; index += 1) {
        const envelope = envelopes[index];
        if (!envelope) continue;
        const partitionKey = envelope.partitionKey ?? envelope.id;
        const shard = rivetEventShardIndex(partitionKey, shards);
        const subject = rivetEventSubject(envelope, channel);
        let group = groups.get(shard);
        if (!group) {
          group = { indices: [], requests: [], messageIds: [] };
          groups.set(shard, group);
        }
        group.indices.push(index);
        group.requests.push({
          messageId: envelope.id,
          channel,
          subject,
          envelope: JSON.stringify(envelope),
          retentionMs,
        });
        group.messageIds.push(envelope.id);
      }
      const acknowledgements = new Array<EventLogPublishAcknowledgement | undefined>(envelopes.length);
      const settled = await Promise.allSettled(
        [...groups.entries()].map(async ([shard, group]) => {
          const streamHandle = await handleFor(lane, shard);
          for (const { offset, items: requestSlice } of sliceAppendBatchByCountAndBytes(group.requests)) {
            const results = await streamHandle.appendBatch(requestSlice);
            if (results.length !== requestSlice.length) {
              throw new Error(`Rivet stream ${stream} appendBatch returned ${results.length} results for ${requestSlice.length} messages.`);
            }
            for (let i = 0; i < results.length; i += 1) {
              const result = results[i];
              const outIndex = group.indices[offset + i];
              const messageId = group.messageIds[offset + i];
              if (!result || outIndex === undefined || messageId === undefined) continue;
              acknowledgements[outIndex] = {
                stream,
                sequence: result.sequence,
                duplicate: result.duplicate,
                subject: result.subject,
                messageId,
              };
            }
          }
        }),
      );
      const failures = settled.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length > 0) {
        expireVerification();
        const firstFailure = rivetEventLogFailure(failures[0]);
        if (
          firstFailure
          && typeof firstFailure === 'object'
          && Object.isExtensible(firstFailure)
          && acknowledgements.some((item) => item !== undefined)
        ) {
          const existing = Object.getOwnPropertyDescriptor(firstFailure, partialPublishAcknowledgementsSymbol);
          if (!existing || existing.configurable) {
            Object.defineProperty(firstFailure, partialPublishAcknowledgementsSymbol, {
              value: acknowledgements,
              configurable: true,
            });
          }
        }
        throw firstFailure;
      }
      const completed: EventLogPublishAcknowledgement[] = [];
      for (const acknowledgement of acknowledgements) {
        if (acknowledgement) completed.push(acknowledgement);
      }
      return completed;
    },
    async consumerLag(consumer) {
      try {
        if (isDefaultSingleShard) {
          return await (await handle()).lag(consumer);
        }
        const client = (await acquire()).client;
        let recognizedShards = 0;
        let firstMissingError: unknown;
        let totalPending = 0;
        let totalAckPending = 0;
        let totalRedelivered = 0;
        let legacyLag: ApplicationEventLogConsumerLag | undefined;
        if (drainLegacyStream) {
          try {
            const lag = await rivetEventStream(client, stream).lag(consumer);
            recognizedShards += 1;
            totalPending += lag.pending;
            totalAckPending += lag.ackPending;
            totalRedelivered += lag.redelivered;
            legacyLag = lag;
          } catch (cause) {
            if (Reflect.get(Object(cause), 'code') === 'consumer_missing') {
              firstMissingError ??= cause;
            } else {
              throw cause;
            }
          }
        }
        const byLane: Record<string, ApplicationEventLogConsumerLag> = Object.create(null);
        for (const lane of lanes) {
          let lanePending = 0;
          let laneAckPending = 0;
          let laneRedelivered = 0;
          const results = await Promise.all(
            Array.from({ length: shards }, async (_, shard) => {
              try {
                const lag = await rivetEventStream(client, stream, { lane, shard, shards }).lag(consumer);
                return { found: true as const, lag };
              } catch (cause) {
                if (Reflect.get(Object(cause), 'code') === 'consumer_missing') {
                  return { found: false as const, cause };
                }
                throw cause;
              }
            }),
          );
          for (const result of results) {
            if (!result.found) {
              firstMissingError ??= result.cause;
              continue;
            }
            recognizedShards += 1;
            lanePending += result.lag.pending;
            laneAckPending += result.lag.ackPending;
            laneRedelivered += result.lag.redelivered;
          }
          totalPending += lanePending;
          totalAckPending += laneAckPending;
          totalRedelivered += laneRedelivered;
          byLane[lane] = { pending: lanePending, ackPending: laneAckPending, redelivered: laneRedelivered };
        }
        if (recognizedShards === 0 && firstMissingError !== undefined) {
          throw firstMissingError;
        }
        return {
          pending: totalPending,
          ackPending: totalAckPending,
          redelivered: totalRedelivered,
          byLane,
          ...(legacyLag !== undefined ? { legacy: legacyLag } : {}),
        };
      } catch (cause) {
        expireVerification();
        throw cause;
      }
    },
    async drain() {
      invalidateVerification();
      const current = lease;
      lease = undefined;
      if (!current) return;
      await (await current).release();
    },
  };
}

/**
 * Rivet's own taxonomy decides which failures no wait can overcome: a
 * structured Rivet error whose HTTP status says the same request can never
 * succeed. The status is what crosses the wire; a client rebuilding the error
 * from a response does not carry the actor-side `public` flag.
 */
// Permanent: the request itself is invalid (400, which includes the stream actor's own validation errors),
// unauthorized (401, 403), too large (413, `message.incoming_too_long`) or unprocessable (422). Every other
// status can succeed on retry and stays transient: 404 `actor.not_found` while an actor is created or
// rescheduled, 409 `actor.run_handler_unavailable` and `state_transaction_conflict`, 408, 429, and 5xx engine
// errors. Store boot, recreation, and routing races can also return `namespace.not_found` or `pool.not_found`
// with HTTP 400, so those explicit `(group, code)` keys stay transient regardless of status code. A retried
// publish whose first attempt landed is not a failure at all: the stream acknowledges it as a duplicate.
const rivetPermanentRefusalStatuses: ReadonlySet<number> = new Set([400, 401, 403, 413, 422]);

function rivetEventLogFailure(cause: unknown): unknown {
  if (isApplicationEventLogRefusal(cause) || isRivetEngineUnavailableError(cause)) return cause;
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const group = Reflect.get(current, 'group');
    const code = Reflect.get(current, 'code');
    const status = Reflect.get(current, 'statusCode');
    if (typeof group === 'string' && typeof code === 'string') {
      const key = `${group}.${code}`.toLowerCase();
      if (transientEventLogProviderErrorKeys.has(key)) return cause;
      if (typeof status === 'number' && rivetPermanentRefusalStatuses.has(status)) {
        const message = Reflect.get(current, 'message');
        return new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused',
          `Rivet refused the publication with ${group}.${code}${typeof message === 'string' && message ? `: ${message}` : ''}`, { cause });
      }
    }
    current = Reflect.get(current, 'cause');
  }
  return cause;
}

function resolveEventLogMode(mode: RivetEventLogMode | undefined): RivetEventLogMode {
  const resolved = mode ?? 'host';
  if (resolved !== 'host' && resolved !== 'client') {
    throw new Error(`Rivet event-log mode ${JSON.stringify(String(resolved))} must be 'host' or 'client'.`);
  }
  return resolved;
}

function resolveVerifyCacheTtlMs(value: number | undefined): number {
  const resolved = value ?? defaultVerifyCacheTtlMs;
  if (!Number.isSafeInteger(resolved) || resolved < 0) {
    throw new Error('Rivet event-log verifyCacheTtlMs must be a non-negative safe integer.');
  }
  return resolved;
}

function resolveDescribeTimeoutMs(value: number | undefined): number {
  const resolved = value ?? defaultDescribeTimeoutMs;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new Error('Rivet event-log describeTimeoutMs must be a positive safe integer.');
  }
  return resolved;
}

/** Bounded, deterministic routing label recorded with each message. */
export function rivetEventSubject(
  envelope: Pick<ApplicationMessageEnvelope<object>, 'contract' | 'partitionKey'>,
  channel: ApplicationMessageChannel = 'events',
): string {
  return [channel, envelope.contract.name, envelope.contract.version, envelope.partitionKey ?? 'unpartitioned'].map(subjectToken).join('.');
}

/** Deterministic `sha256(partitionKey) % shards` partition index (`0..shards-1`). */
export function rivetEventShardIndex(partitionKey: string, shards: number): number {
  const count = rivetEventShards(shards);
  if (count === 1) return 0;
  return createHash('sha256').update(partitionKey).digest().readUInt32BE(0) % count;
}

/**
 * Deterministic Rivet actor key segments for a stream partition.
 * Preserves the exact `[stream]` key when `shards === 1 && lane === 'default'`
 * for 100% backward compatibility with existing single-actor streams.
 */
export function rivetEventStreamKey(
  stream: string,
  lane: string = defaultRivetEventLane,
  partitionKey = '',
  shards = 1,
): readonly string[] {
  const validatedStream = rivetStreamName(stream);
  const validatedLane = rivetEventLaneName(lane);
  const count = rivetEventShards(shards);
  if (count === 1 && validatedLane === defaultRivetEventLane) {
    return [validatedStream];
  }
  const shard = rivetEventShardIndex(partitionKey, count);
  return [validatedStream, validatedLane, String(shard)];
}

/** @internal Direct shard-index addressing for consumer loops and lag aggregation. */
export function rivetEventStreamShardKey(
  stream: string,
  lane: string = defaultRivetEventLane,
  shard = 0,
  shards = 1,
): readonly string[] {
  const validatedStream = rivetStreamName(stream);
  const validatedLane = rivetEventLaneName(lane);
  const count = rivetEventShards(shards);
  if (!Number.isSafeInteger(shard) || shard < 0 || shard >= count) {
    throw new Error(`Rivet event stream shard ${String(shard)} must be an integer in [0, ${count - 1}].`);
  }
  if (count === 1 && validatedLane === defaultRivetEventLane) {
    return [validatedStream];
  }
  return [validatedStream, validatedLane, String(shard)];
}

export function rivetEventShards(shards: number | undefined): number {
  const resolved = shards ?? 1;
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > maxRivetEventShards) {
    throw new Error(`Rivet event stream shards must be an integer between 1 and ${maxRivetEventShards}.`);
  }
  return resolved;
}

export function rivetEventLaneName(lane: string): string {
  if (typeof lane !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(lane)) {
    throw new Error('Rivet event lane names must be 1-64 letters, digits, dots, dashes or underscores.');
  }
  return lane;
}

export function rivetEventLanes(lanes: readonly string[] | undefined): readonly string[] {
  if (lanes === undefined) return [defaultRivetEventLane];
  if (!Array.isArray(lanes) || lanes.length === 0) {
    throw new Error('Rivet event stream lanes must be a non-empty array when specified.');
  }
  const seen = new Set<string>();
  const validated: string[] = [];
  for (const lane of lanes) {
    const normalized = rivetEventLaneName(lane);
    if (seen.has(normalized)) {
      throw new Error(`Rivet event stream declares duplicate lane ${JSON.stringify(normalized)}.`);
    }
    seen.add(normalized);
    validated.push(normalized);
  }
  return validated;
}

export function rivetEventStream(
  client: RivetClient,
  stream: string,
  target?: { readonly lane?: string; readonly shard?: number; readonly shards?: number },
) {
  const key = target
    ? rivetEventStreamShardKey(stream, target.lane ?? defaultRivetEventLane, target.shard ?? 0, target.shards ?? 1)
    : [rivetStreamName(stream)];
  const boundKey = boundRivetActorKey(key);
  const cacheKey = directActorCacheKey('applicationEventStream', boundKey);
  const call = <TResult>(
    invoke: (handle: ReturnType<RivetClient['applicationEventStream']['getOrCreate']>) => Promise<TResult>,
  ): Promise<TResult> => invokeDirectActor({
    client,
    accessor: client.applicationEventStream,
    key: boundKey,
    cacheKey,
    invoke,
  });
  return {
    describe: () => call((handle) => handle.describe()),
    append: (request: RivetEventAppend) => call((handle) => handle.append(request)),
    appendBatch: (requests: readonly RivetEventAppend[]) => call((handle) => handle.appendBatch([...requests])),
    pull: (request: RivetEventPull) => call((handle) => handle.pull(request)),
    registerSubjects: (request: RivetEventSubjectRegistration) => call((handle) => handle.registerSubjects(request)),
    pullRegistered: (request: RivetEventRegisteredPull) => call((handle) => handle.pullRegistered(request)),
    ack: (settlement: RivetEventSettlement) => call((handle) => handle.ack(settlement)),
    nak: (settlement: RivetEventSettlement & { readonly delayMs: number }) => call((handle) => handle.nak(settlement)),
    term: (settlement: RivetEventSettlement) => call((handle) => handle.term(settlement)),
    deadLetter: (request: RivetEventSettlement & { readonly deadLetter: RivetEventAppend }) => call((handle) => handle.deadLetter(request)),
    lag: (consumer: string) => call((handle) => handle.lag(consumer)),
  };
}

export function rivetStreamName(stream: string): string {
  if (typeof stream !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(stream)) {
    throw new Error('Rivet event stream names must be 1-128 letters, digits, dots, dashes or underscores.');
  }
  return stream;
}

/** One bounded, lowercase subject token. */
export function subjectToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'value';
}
