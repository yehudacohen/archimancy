import { type Registry, setup } from 'rivetkit';
import { type Client, createClient } from 'rivetkit/client';
import {
  boundRivetActorKey,
  deterministicWorkflowShardRunId,
  formatWorkflowShardActorKey,
  parseWorkflowShardRunId,
  validateRivetWorkflowShardCount,
  workflowShardIndexForKey,
} from './actor-key.js';
import { applicationActorStoreActor, type RivetActorAlarmDispatch } from './actor-store-actor.js';
import { resolveAndCallExistingActor } from './direct-actor-handle.js';
import {
  isRetryableRivetEnvoyRegistrationError,
  rivetEnvoyRegistrationDelayMs,
} from './delivery-loop.js';
import { applicationEventStream } from './event-stream-actor.js';
import { isRivetActionNotFoundError, isRivetActorNotFoundError } from './rivet-errors.js';
import { createRivetWorkflowTaskSlots } from './task-slots.js';
import {
  applicationWorkflowRunActor,
  createApplicationWorkflowIdempotencyActor,
  type RivetWorkflowActorCallbacks,
  type RivetWorkflowExecutionContext,
} from './workflow-run-actor.js';
import {
  applicationScheduleInstanceActor,
  type RivetScheduleInstanceFireDispatch,
} from './schedule-instance-actor.js';
import {
  applicationWorkflowScheduleActor,
  type RivetWorkflowScheduleFireDispatch,
} from './workflow-schedule-actor.js';
import { createApplicationWorkflowShardActor } from './workflow-shard-actor.js';

/**
 * Concrete connection to a Rivet Engine whose lifecycle belongs to another
 * owner (an Alchemy-managed local process or an external installation). The
 * runtime never starts, configures or stops the engine itself.
 */
export interface RivetEngineConnection {
  readonly endpoint: string;
  readonly namespace?: string;
  readonly token?: string;
  /** Engine node pool this process joins. Defaults to `default`. */
  readonly pool?: string;
}

/**
 * What a joined process hosts. The engine places an actor on any node of its
 * pool, so every node of one pool must host the same actors: application
 * actor stores (whose alarms need the workload's actor runtime), event-log
 * streams, durable workflows, and Pi workbenches each get their own pool.
 */
export type RivetHostRole = 'actors' | 'events' | 'workflows' | 'schedules' | 'pi-workbench';

/**
 * Explicit opt-in for Rivet Inspector exposure.
 * - `'disabled'` (default): inspector is not advertised/enabled.
 * - `'local'`: permitted ONLY when `connection.endpoint` is loopback (`127.0.0.1`,
 *   `localhost`, or `[::1]`). Fails closed on any non-loopback endpoint.
 * - `'token'`: permitted on a remote/cluster engine ONLY when an explicit non-empty
 *   `connection.token` is configured (and never echoes or logs secret bytes).
 */
export interface RivetInspectorOptions {
  readonly mode: 'disabled' | 'local' | 'token';
}

export interface RivetInspectorConfig {
  readonly enabled: boolean;
  readonly mode: 'disabled' | 'local' | 'token';
  readonly endpoint: string;
  readonly loopbackOnly: boolean;
}

export interface RivetWorkflowShardingOptions {
  /**
   * Number of fixed `applicationWorkflowShard` actors per runner pool (`1..100`).
   * Shard actor keys are prefixed with the owning runner pool so split workflow
   * pools sharing one Rivet namespace never collide on a shard actor.
   */
  readonly shards: number;
}

export interface RivetHostOptions {
  /**
   * Distinct host ids join the engine as distinct nodes. A workload process
   * normally uses one; tests use two to stand for two workers.
   */
  readonly hostId?: string;
  /** Idle time after which an actor sleeps. Defaults to RivetKit's 30 seconds. */
  readonly sleepTimeoutMs?: number;
  /**
   * Maximum number of committed receipts retained per actor key (default `1000`).
   * Receipts pinned by unacknowledged outbox rows are always kept.
   */
  readonly maxRetainedReceipts?: number;
  /**
   * Maximum age in milliseconds of committed receipts retained per actor key
   * (default 7 days). Receipts pinned by unacknowledged outbox rows are always kept.
   */
  readonly receiptRetentionMs?: number;
  /**
   * The most workflow step attempts a workflows host runs at once: the
   * worker's declared `taskSlots`. Unset means no bound.
   */
  readonly taskSlots?: number;
  /**
   * The most active workflow run replays/executions a workflows host runs at
   * once (released whenever a run parks on timers, signals, or child runs):
   * the worker's declared `durableSlots`. Unset means no bound.
   */
  readonly durableSlots?: number;
  /**
   * Maximum deterministic jitter spread in milliseconds added to overdue
   * wake/compaction/expiry/schedule catch-up alarms (`0` disables jitter).
   * Defaults to `60_000` (`ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS` overrides).
   */
  readonly catchupSpreadMs?: number;
  /**
   * How often a parent waiting on a child re-checks it in case the child's
   * completion push never arrived. The push wakes the parent; every re-check
   * replays the parent's handler. Defaults to 5 minutes.
   */
  readonly childAwaitFallbackMs?: number;
  /** Optional active workflow revision label for replay divergence diagnostics. */
  readonly workflowRevision?: string;
  /**
   * Retention window in milliseconds before terminal workflow run actors compact
   * metadata and destroy themselves. Defaults to 24 hours (`86_400_000`).
   * Pass `false` to retain terminal workflow run actors indefinitely with zero
   * scheduled compaction/destroy alarms.
   */
  readonly completedRunRetentionMs?: number | false;
  /**
   * Whether expired `applicationWorkflowIdempotency` actors schedule expiry
   * cleanup and destroy themselves once `now >= expires_at`. Defaults to `true`.
   * Pass `false` to retain idempotency actors indefinitely with zero expiry alarms.
   */
  readonly destroyExpiredIdempotencyActors?: boolean;
  /**
   * Optional ceiling in milliseconds for terminal workflow run retention (bounded
   * between 60 seconds and 365 days). When omitted, preserves the default 7-day
   * `rivetDefaultReplayFloorMs` floor.
   */
  readonly workflowRetentionMs?: number;
  /**
   * Optional ceiling in milliseconds for new idempotency key TTLs (bounded
   * between 60 seconds and 365 days). Leaves 365-day signal waiter keys intact.
   */
  readonly idempotencyRetentionMs?: number;
  /** Safe opt-in Rivet Inspector exposure policy. Defaults to `ARCHIMANCY_RIVET_INSPECTOR` or `'disabled'`. */
  readonly inspector?: RivetInspectorOptions;
  /**
   * Maximum incoming message size in bytes accepted by RivetKit actors/workflows.
   * Defaults to `ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE` or `4_194_304` (4 MiB),
   * bounded between 64 KiB and 64 MiB.
   */
  readonly maxIncomingMessageSize?: number;
  /**
   * Optional workflow contract -> Rivet runner pool routing map for split workflow
   * worker deployments. When set, cross-pool child workflow invocations and
   * scheduled triggers route to the target contract's owning runner pool.
   */
  readonly contractPools?: Readonly<Record<string, string>>;
  /**
   * Opt-in fixed-`K` workflow sharding configuration. When omitted, new runs
   * use legacy `applicationWorkflowRun` + `applicationWorkflowIdempotency`
   * actors. `applicationWorkflowShard` is still registered on `'workflows'`
   * hosts so rolling upgrades can serve incoming `ws<NN>_...` requests before
   * sharding is enabled everywhere.
   *
   * Rollback/disable semantics: turning `workflowSharding` off keeps `observe`,
   * `signal`, and `cancel` working on in-flight `ws<NN>_...` runs (run IDs
   * encode their shard prefix), but legacy starters do not probe shard
   * `wf_idempotency` tables (because shard count `K` is unset). Drain past the
   * idempotency/replay window before disabling sharding after keyed sharded
   * traffic to avoid re-executing shard-only keys.
   */
  readonly workflowSharding?: RivetWorkflowShardingOptions;
}

export const defaultRivetMaxIncomingMessageSizeBytes = 4 * 1024 * 1024;
export const minRivetMaxIncomingMessageSizeBytes = 65_536;
export const maxRivetMaxIncomingMessageSizeBytes = 64 * 1024 * 1024;

export function resolveRivetMaxIncomingMessageSize(
  requested?: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  let value = requested;
  if (value === undefined) {
    const raw = env.ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE?.trim();
    if (raw !== undefined && raw.length > 0) {
      if (!/^\d+$/u.test(raw)) {
        throw new Error(
          `RIVET_MAX_INCOMING_MESSAGE_SIZE_INVALID: ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE=${JSON.stringify(raw)} must be an integer byte count between ${minRivetMaxIncomingMessageSizeBytes} and ${maxRivetMaxIncomingMessageSizeBytes}.`,
        );
      }
      value = Number(raw);
    } else {
      value = defaultRivetMaxIncomingMessageSizeBytes;
    }
  }
  if (
    !Number.isSafeInteger(value)
    || value < minRivetMaxIncomingMessageSizeBytes
    || value > maxRivetMaxIncomingMessageSizeBytes
  ) {
    throw new Error(
      `RIVET_MAX_INCOMING_MESSAGE_SIZE_INVALID: maxIncomingMessageSize (${String(value)}) must be an integer byte count between ${minRivetMaxIncomingMessageSizeBytes} and ${maxRivetMaxIncomingMessageSizeBytes}.`,
    );
  }
  return value;
}

export function resolveRivetCompletedRunRetentionMs(
  requested?: number | false,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | false | undefined {
  if (requested !== undefined) {
    if (requested !== false && (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1)) {
      throw new Error(
        `RIVET_COMPLETED_RUN_RETENTION_MS_INVALID: completedRunRetentionMs (${String(requested)}) must be "false" or a positive safe integer millisecond count.`,
      );
    }
    return requested;
  }
  const raw = env.ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS?.trim();
  if (raw === undefined || raw.length === 0) return undefined;
  if (raw === 'false') return false;
  if (/^\d+$/u.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
  }
  throw new Error(
    `RIVET_COMPLETED_RUN_RETENTION_MS_INVALID: ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS=${JSON.stringify(raw)} must be "false" or a positive safe integer millisecond count.`,
  );
}

export function resolveRivetDestroyExpiredIdempotencyActors(
  requested?: boolean,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean | undefined {
  if (requested !== undefined) {
    if (typeof requested !== 'boolean') {
      throw new Error(
        `RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS_INVALID: destroyExpiredIdempotencyActors (${String(requested)}) must be a boolean.`,
      );
    }
    return requested;
  }
  const raw = env.ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS?.trim();
  if (raw === undefined || raw.length === 0) return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(
    `RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS_INVALID: ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS=${JSON.stringify(raw)} must be "true" or "false".`,
  );
}

const minRivetRetentionSeconds = 60;
const maxRivetRetentionSeconds = 365 * 24 * 60 * 60;

function resolveRivetRetentionCeilingMs(
  options: {
    readonly optionName: string;
    readonly envName: string;
    readonly errorCode: string;
    readonly requested?: number;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
): number | undefined {
  const minMs = minRivetRetentionSeconds * 1_000;
  const maxMs = maxRivetRetentionSeconds * 1_000;
  if (options.requested !== undefined) {
    if (
      typeof options.requested !== 'number'
      || !Number.isSafeInteger(options.requested)
      || options.requested < minMs
      || options.requested > maxMs
    ) {
      throw new Error(
        `${options.errorCode}: ${options.optionName} (${String(options.requested)}) must be an integer millisecond count between ${minMs} and ${maxMs}.`,
      );
    }
    return options.requested;
  }
  const raw = options.env[options.envName]?.trim();
  if (raw === undefined || raw.length === 0) return undefined;
  if (/^\d+$/u.test(raw)) {
    const parsedSeconds = Number(raw);
    if (
      Number.isSafeInteger(parsedSeconds)
      && parsedSeconds >= minRivetRetentionSeconds
      && parsedSeconds <= maxRivetRetentionSeconds
    ) {
      return parsedSeconds * 1_000;
    }
  }
  throw new Error(
    `${options.errorCode}: ${options.envName}=${JSON.stringify(raw)} must be an integer second count between ${minRivetRetentionSeconds} and ${maxRivetRetentionSeconds}.`,
  );
}

export function resolveRivetWorkflowRetentionMs(
  requested?: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | undefined {
  return resolveRivetRetentionCeilingMs({
    optionName: 'workflowRetentionMs',
    envName: 'ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS',
    errorCode: 'RIVET_WORKFLOW_RETENTION_INVALID',
    ...(requested !== undefined ? { requested } : {}),
    env,
  });
}

export function resolveRivetIdempotencyRetentionMs(
  requested?: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | undefined {
  return resolveRivetRetentionCeilingMs({
    optionName: 'idempotencyRetentionMs',
    envName: 'ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS',
    errorCode: 'RIVET_IDEMPOTENCY_RETENTION_INVALID',
    ...(requested !== undefined ? { requested } : {}),
    env,
  });
}

// @environment user ARCHIMANCY_RIVET_WORKFLOW_SHARDS: Opt-in fixed shard count (1..100, recommended 16) for sharded Rivet workflow execution actors. Defaults to unset (legacy per-run actors). During N-1 rolling upgrades, enable on API and reader pods alongside or before enabling on writers that use providerAdmission or registerSignalWaiter. During an enabling rollout (mixed sharded and legacy fleet), a key admitted by a sharded pod can run again if replayed onto a not-yet-sharded legacy pod because legacy pods do not probe shard wf_idempotency tables. Keep K stable across active retention windows because changing K remaps idempotency keys, admission lookups, and signal waiters across shards; drain first before resizing. Legacy per-run actors and sharded workflow actors maintain separate task/durable slot pools, so effective concurrency can transiently double during a mixed-fleet rollout or drain. Disabling keeps observe, signal, and cancel working on in-flight `ws<NN>_` runs, but legacy starters do not probe shard wf_idempotency tables; drain past the idempotency and replay window before turning this off after keyed sharded traffic.
/**
 * Resolves opt-in fixed-`K` workflow sharding from an explicit option or
 * `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` (integer `1..100`, recommended `16`).
 * Returns `undefined` when unset so legacy per-run actors remain the default.
 *
 * Operational notes:
 * - Enabling rollout caveat: during a mixed sharded + legacy fleet rollout, a
 *   key admitted by a sharded pod can run again if replayed onto a
 *   not-yet-sharded legacy pod (legacy pods do not probe shard `wf_idempotency`
 *   tables).
 * - Shard count stability: changing `K` remaps idempotency keys, admission
 *   lookups, and signal waiters across shards; keep `K` stable across active
 *   retention windows unless draining first.
 * - Mixed-fleet concurrency pools: legacy per-run actors and sharded workflow
 *   actors maintain separate task/durable slot pools, so effective concurrency
 *   limits can transiently double during a mixed-fleet rollout or drain.
 * - Disable/rollback: turning `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` back off
 *   preserves `observe`, `signal`, and `cancel` on in-flight `ws<NN>_` runs,
 *   but legacy starters do not probe shard `wf_idempotency` tables (drain past
 *   the idempotency/replay window before disabling after keyed sharded traffic).
 */
export function resolveRivetWorkflowSharding(
  requested?: RivetWorkflowShardingOptions,
  env?: Readonly<Record<string, string | undefined>>,
): RivetWorkflowShardingOptions | undefined {
  if (requested !== undefined) {
    return { shards: validateRivetWorkflowShardCount(requested.shards) };
  }
  const raw = (env ? env.ARCHIMANCY_RIVET_WORKFLOW_SHARDS : process.env.ARCHIMANCY_RIVET_WORKFLOW_SHARDS)?.trim();
  if (raw === undefined || raw.length === 0) return undefined;
  if (/^\d+$/u.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100) {
      return { shards: parsed };
    }
  }
  throw new Error(
    `RIVET_WORKFLOW_SHARDS_INVALID: ARCHIMANCY_RIVET_WORKFLOW_SHARDS=${JSON.stringify(raw)} must be an integer between 1 and 100.`,
  );
}

export type RivetWorkflowExecutor = (contract: string, context: RivetWorkflowExecutionContext) => Promise<object>;

const loopbackHosts: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isLoopbackRivetEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return loopbackHosts.has(url.hostname.toLowerCase());
}

/**
 * Resolves and validates safe Rivet Inspector exposure for a connection.
 * Refuses `'local'` mode on non-loopback endpoints and refuses `'token'` mode
 * without a configured non-empty token. Never returns or logs token material.
 */
export function resolveRivetInspectorConfig(
  connection: RivetEngineConnection,
  requested?: RivetInspectorOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RivetInspectorConfig {
  validateConnection(connection);
  const rawMode = requested?.mode ?? env.ARCHIMANCY_RIVET_INSPECTOR?.trim() ?? 'disabled';
  if (rawMode !== 'disabled' && rawMode !== 'local' && rawMode !== 'token') {
    throw new Error(`RIVET_INSPECTOR_MODE_INVALID: unsupported inspector mode ${JSON.stringify(rawMode)}. Expected 'disabled', 'local', or 'token'.`);
  }
  const loopback = isLoopbackRivetEndpoint(connection.endpoint);
  if (rawMode === 'local' && !loopback) {
    throw new Error('RIVET_INSPECTOR_LOOPBACK_REQUIRED: inspector mode "local" is permitted only on loopback Rivet endpoints (127.0.0.1, localhost, [::1]).');
  }
  if (rawMode === 'token' && !connection.token?.trim()) {
    throw new Error('RIVET_INSPECTOR_TOKEN_REQUIRED: inspector mode "token" requires an explicit Rivet engine token.');
  }
  return Object.freeze({
    enabled: rawMode !== 'disabled',
    mode: rawMode,
    endpoint: connection.endpoint,
    loopbackOnly: rawMode === 'local',
  });
}

function actorDefinitions(
  dispatch: RivetActorAlarmDispatch,
  workflowCallbacks: RivetWorkflowActorCallbacks,
  scheduleFire: RivetWorkflowScheduleFireDispatch,
  scheduleInstanceFire: RivetScheduleInstanceFireDispatch,
  options: RivetHostOptions,
) {
  const sleep = options.sleepTimeoutMs ? { sleepTimeoutMs: options.sleepTimeoutMs } : {};
  const maintenanceSlots = createRivetWorkflowTaskSlots(Math.max(1, Math.min(4, options.taskSlots ?? 4)));
  const shardCount = options.workflowSharding !== undefined
    ? validateRivetWorkflowShardCount(options.workflowSharding.shards)
    : undefined;
  return {
    applicationEventStream,
    applicationActorStore: applicationActorStoreActor(dispatch, {
      ...sleep,
      ...(options.maxRetainedReceipts !== undefined ? { maxRetainedReceipts: options.maxRetainedReceipts } : {}),
      ...(options.receiptRetentionMs !== undefined ? { receiptRetentionMs: options.receiptRetentionMs } : {}),
    }),
    applicationWorkflowRun: applicationWorkflowRunActor(workflowCallbacks, {
      ...sleep,
      ...(options.taskSlots !== undefined ? { taskSlots: options.taskSlots } : {}),
      ...(options.durableSlots !== undefined ? { durableSlots: options.durableSlots } : {}),
      ...(options.catchupSpreadMs !== undefined ? { catchupSpreadMs: options.catchupSpreadMs } : {}),
      maintenanceSlots,
      ...(options.childAwaitFallbackMs !== undefined ? { childAwaitFallbackMs: options.childAwaitFallbackMs } : {}),
      ...(options.workflowRevision !== undefined ? { workflowRevision: options.workflowRevision } : {}),
      ...(options.completedRunRetentionMs !== undefined ? { completedRunRetentionMs: options.completedRunRetentionMs } : {}),
      ...(options.workflowRetentionMs !== undefined ? { workflowRetentionMs: options.workflowRetentionMs } : {}),
    }),
    applicationWorkflowShard: createApplicationWorkflowShardActor(workflowCallbacks, {
      ...sleep,
      ...(options.taskSlots !== undefined ? { taskSlots: options.taskSlots } : {}),
      ...(options.durableSlots !== undefined ? { durableSlots: options.durableSlots } : {}),
      ...(options.catchupSpreadMs !== undefined ? { catchupSpreadMs: options.catchupSpreadMs } : {}),
      ...(options.workflowRetentionMs !== undefined ? { completedRunRetentionMs: options.workflowRetentionMs } : {}),
      ...(options.idempotencyRetentionMs !== undefined ? { idempotencyRetentionMs: options.idempotencyRetentionMs } : {}),
      ...(shardCount !== undefined
        ? {
            mintRunId: (kind, contract, seed) => {
              const targetShard = workflowShardIndexForKey(`${contract}\0${seed}`, shardCount);
              return deterministicWorkflowShardRunId(targetShard, kind, seed);
            },
          }
        : {}),
    }),
    applicationWorkflowSchedule: applicationWorkflowScheduleActor(scheduleFire, {
      ...sleep,
      ...(options.catchupSpreadMs !== undefined ? { catchupSpreadMs: options.catchupSpreadMs } : {}),
      observeRun: (contract, runId) => withBoundedRivetRpcTimeout(
        workflowCallbacks.observeChild(contract, runId),
        10_000,
        `observe workflow schedule run ${contract}/${runId}`,
      ),
      cancelRun: (contract, runId) => withBoundedRivetRpcTimeout(
        workflowCallbacks.cancelChild(contract, runId),
        10_000,
        `cancel workflow schedule run ${contract}/${runId}`,
      ),
    }),
    applicationWorkflowIdempotency: createApplicationWorkflowIdempotencyActor({
      ...sleep,
      maintenanceSlots,
      ...(options.catchupSpreadMs !== undefined ? { catchupSpreadMs: options.catchupSpreadMs } : {}),
      ...(options.destroyExpiredIdempotencyActors !== undefined
        ? { destroyExpired: options.destroyExpiredIdempotencyActors }
        : {}),
      ...(options.idempotencyRetentionMs !== undefined
        ? { idempotencyRetentionMs: options.idempotencyRetentionMs }
        : {}),
    }),
    applicationScheduleInstance: applicationScheduleInstanceActor(scheduleInstanceFire, sleep),
  };
}
type RivetRegistry = Registry<ReturnType<typeof actorDefinitions>>;
export type RivetClient = Client<RivetRegistry>;

const unboundScheduleInstanceFire: RivetScheduleInstanceFireDispatch = async (delivery) => {
  throw new Error(`Rivet schedule host has no registered schedule handler for ${delivery.definitionId}/${delivery.instanceId}.`);
};

/** @internal Exposed for deterministic host-registry cache-key isolation tests. */
export function rivetHostCacheKey(
  connection: RivetEngineConnection,
  namespace: string,
  role: RivetHostRole,
  options: RivetHostOptions,
  inspectorMode: RivetInspectorConfig['mode'],
  maxIncomingMessageSize: number,
  contractPoolsKey: string,
): string {
  return JSON.stringify([
    connection.endpoint,
    namespace,
    connection.pool ?? '',
    connection.token ?? '',
    role,
    options.hostId ?? '',
    options.sleepTimeoutMs ?? 0,
    options.taskSlots ?? 0,
    options.durableSlots ?? 0,
    options.catchupSpreadMs ?? 'default',
    options.childAwaitFallbackMs ?? 0,
    options.completedRunRetentionMs === undefined ? 'default' : options.completedRunRetentionMs,
    options.destroyExpiredIdempotencyActors ?? true,
    options.workflowRetentionMs ?? 'default',
    options.idempotencyRetentionMs ?? 'default',
    inspectorMode,
    maxIncomingMessageSize,
    contractPoolsKey,
    options.workflowSharding?.shards ?? 0,
  ]);
}

/** @internal Exposed for deterministic registry configuration tests. */
export function createRivetHostRegistry(
  connection: RivetEngineConnection,
  namespace: string,
  role: RivetHostRole,
  dispatch: RivetActorAlarmDispatch,
  workflowCallbacks: RivetWorkflowActorCallbacks,
  scheduleFire: RivetWorkflowScheduleFireDispatch,
  options: RivetHostOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
  scheduleInstanceFire: RivetScheduleInstanceFireDispatch = unboundScheduleInstanceFire,
) {
  const completedRunRetentionMs = resolveRivetCompletedRunRetentionMs(options.completedRunRetentionMs, env);
  const destroyExpiredIdempotencyActors = resolveRivetDestroyExpiredIdempotencyActors(options.destroyExpiredIdempotencyActors, env);
  const workflowRetentionMs = resolveRivetWorkflowRetentionMs(options.workflowRetentionMs, env);
  const idempotencyRetentionMs = resolveRivetIdempotencyRetentionMs(options.idempotencyRetentionMs, env);
  const resolvedOptions: RivetHostOptions = {
    ...options,
    ...(completedRunRetentionMs !== undefined ? { completedRunRetentionMs } : {}),
    ...(destroyExpiredIdempotencyActors !== undefined ? { destroyExpiredIdempotencyActors } : {}),
    ...(workflowRetentionMs !== undefined ? { workflowRetentionMs } : {}),
    ...(idempotencyRetentionMs !== undefined ? { idempotencyRetentionMs } : {}),
  };
  const definitions = actorDefinitions(dispatch, workflowCallbacks, scheduleFire, scheduleInstanceFire, resolvedOptions);
  const use = role === 'events'
    ? { applicationEventStream: definitions.applicationEventStream }
    : role === 'workflows'
      ? {
          applicationWorkflowRun: definitions.applicationWorkflowRun,
          applicationWorkflowShard: definitions.applicationWorkflowShard,
          applicationWorkflowSchedule: definitions.applicationWorkflowSchedule,
          applicationWorkflowIdempotency: definitions.applicationWorkflowIdempotency,
        }
      : role === 'schedules'
        ? { applicationScheduleInstance: definitions.applicationScheduleInstance }
        : { applicationActorStore: definitions.applicationActorStore };
  const maxIncomingMessageSize = resolveRivetMaxIncomingMessageSize(options.maxIncomingMessageSize, env);
  return setup({
    use,
    endpoint: connection.endpoint,
    namespace,
    ...(connection.pool ? { node: { poolName: connection.pool } } : {}),
    ...(connection.token ? { token: connection.token } : {}),
    maxIncomingMessageSize,
    maxOutgoingMessageSize: Math.max(defaultRivetMaxIncomingMessageSizeBytes, maxIncomingMessageSize),
    noWelcome: true,
    // The application process owns signal handling and shutdown ordering.
    shutdown: { disableSignalHandlers: true },
  });
}

/** @internal Fast-paths missing/evicted child actors without triggering RivetKit retry storms. */
export async function cancelRivetWorkflowChildActor(
  client: Pick<RivetClient, 'applicationWorkflowRun'>,
  contract: string,
  runId: string,
): Promise<void> {
  try {
    await resolveAndCallExistingActor(
      client.applicationWorkflowRun,
      boundRivetActorKey([contract, runId]),
      (actor) => actor.cancel(),
    );
  } catch (cause) {
    if (isRivetActorNotFoundError(cause)) return;
    throw cause;
  }
}

export type RivetAlarmHandler = RivetActorAlarmDispatch;

interface Host {
  readonly role: RivetHostRole;
  readonly inspector: RivetInspectorConfig;
  readonly ownPool: string;
  readonly extraClients: Map<string, RivetClient>;
  references: number;
  alarmHandler: RivetAlarmHandler | undefined;
  workflowExecutor: RivetWorkflowExecutor | undefined;
  /** Workflow executions that arrived before this process attached its executor. */
  readonly workflowExecutorWaiters: Set<() => void>;
  scheduleHandler: RivetScheduleInstanceFireDispatch | undefined;
  /** Schedule deliveries that arrived in the brief window before `handleSchedules` attached. */
  readonly scheduleHandlerWaiters: Set<() => void>;
  readonly ready: Promise<{ readonly registry: { shutdown(): Promise<void> }; readonly client: RivetClient }>;
}

const hosts = new Map<string, Host>();
/** The role each joined pool hosts in this process, and how many registries host it. */
const pools = new Map<string, { readonly role: RivetHostRole; hosts: number }>();
/** Serializes concurrent envoy registrations per engine endpoint so one multi-role pod drains cleanly instead of bursting. */
const registrationAdmissionByEndpoint = new Map<string, Promise<void>>();

const defaultRemoteStartupJitterMs = 1_000;
const defaultRegistrationMaxAttempts = 8;
const defaultHealthProbeTimeoutMs = 3_000;

/** @internal Exposed for deterministic envoy registration backoff and admission tests. */
export interface RivetEnvoyRegistrationRetryOptions {
  readonly maxAttempts?: number;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly startupJitterMs?: number;
  readonly random?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Optional preflight guard invoked before each registry creation/start attempt.
   * When it throws (for example because the engine `/health` endpoint is down),
   * registration aborts immediately without spawning a native envoy.
   */
  readonly beforeAttempt?: (attempt: number) => Promise<void>;
  readonly onRetry?: (event: { readonly attempt: number; readonly delayMs: number; readonly cause: unknown }) => void;
}

/**
 * Probes the Rivet Engine `/health` endpoint with a bounded timeout before
 * spawning a native serverful envoy.
 *
 * In `rivetkit@3.1.3`, a failed `serveRegistry()` call during `#startEnvoy()`
 * (such as `"serverful envoy startup timed out"` when the engine is down)
 * terminates the host process with `process.exit(1)`. Preflighting `/health`
 * lets background attachment loops retry cleanly without ever crashing the
 * surrounding HTTP/application process.
 *
 * @internal Exposed for deterministic unit tests.
 */
export async function probeRivetEngineHealth(
  connection: Pick<RivetEngineConnection, 'endpoint'>,
  options: {
    readonly fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
    readonly timeoutMs?: number;
  } = {},
): Promise<void> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = Math.max(1, options.timeoutMs ?? defaultHealthProbeTimeoutMs);
  const healthUrl = new URL(connection.endpoint);
  healthUrl.pathname = `${healthUrl.pathname.replace(/\/+$/u, '')}/health`;
  healthUrl.search = '';
  healthUrl.hash = '';
  const response = await fetchFn(healthUrl, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) {
    const isRetryableStatus = response.status === 429 || response.status >= 500;
    const error = Object.assign(
      new Error(`Rivet engine health check returned HTTP ${response.status}.`),
      isRetryableStatus ? { code: 'service_unavailable', group: 'guard' } : {},
    );
    throw error;
  }
}

/** @internal Runs an envoy registration work item through the per-endpoint admission queue. */
export async function withRivetRegistrationAdmission<T>(
  endpoint: string,
  work: () => Promise<T>,
): Promise<T> {
  const previous = registrationAdmissionByEndpoint.get(endpoint) ?? Promise.resolve();
  let release = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  registrationAdmissionByEndpoint.set(endpoint, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (registrationAdmissionByEndpoint.get(endpoint) === tail) {
      registrationAdmissionByEndpoint.delete(endpoint);
    }
  }
}

/** @internal Starts a Rivet registry with optional startup stagger jitter and capped full-jitter exponential backoff. */
export async function startRivetRegistryWithBackoff<TRegistry extends { startAndWait(): Promise<void>; shutdown(): Promise<void> }>(
  createRegistry: () => TRegistry,
  options: RivetEnvoyRegistrationRetryOptions = {},
): Promise<TRegistry> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? defaultRegistrationMaxAttempts));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const startupJitterMs = Math.max(0, options.startupJitterMs ?? 0);
  if (startupJitterMs > 0) {
    const sample = random();
    const clamped = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
    const initialStaggerMs = Math.round(clamped * startupJitterMs);
    if (initialStaggerMs > 0) await sleep(initialStaggerMs);
  }
  for (let attempt = 1; ; attempt += 1) {
    let registry: TRegistry | undefined;
    try {
      if (options.beforeAttempt) {
        await options.beforeAttempt(attempt);
      }
      registry = createRegistry();
      await registry.startAndWait();
      return registry;
    } catch (cause) {
      if (registry) {
        await registry.shutdown().catch(() => {});
      }
      if (attempt >= maxAttempts || !isRetryableRivetEnvoyRegistrationError(cause)) {
        throw cause;
      }
      const delayMs = rivetEnvoyRegistrationDelayMs(attempt, {
        ...(options.initialDelayMs !== undefined ? { initialDelayMs: options.initialDelayMs } : {}),
        ...(options.maxDelayMs !== undefined ? { maxDelayMs: options.maxDelayMs } : {}),
        cause,
        random,
      });
      options.onRetry?.({ attempt, delayMs, cause });
      await sleep(delayMs);
    }
  }
}

export interface RivetHostLease {
  readonly client: RivetClient;
  readonly inspector: RivetInspectorConfig;
  /** Returns a client targeting the requested runner pool on the same engine/namespace. */
  clientForPool(pool: string): RivetClient;
  /** Routes alarms of actor stores hosted by this node to the application actor runtime. */
  handleAlarms(handler: RivetAlarmHandler): () => void;
  /** Routes workflow executions hosted by this node to the application workflow worker. */
  handleWorkflows(executor: RivetWorkflowExecutor): () => void;
  /** Routes scheduled occurrence deliveries hosted by this node to the application schedule runtime. */
  handleSchedules(handler: RivetScheduleInstanceFireDispatch): () => void;
  release(): Promise<void>;
}

const noRuntimeRetryMs = 1_000;
/** How long a workflow execution waits for this process to attach its workflow executor. */
const defaultWorkflowExecutorWaitMs = 60_000;

/**
 * @internal The executor a workflow execution should run with. The engine can
 * wake a workflow actor on this node as soon as its registry connects, which
 * is before the workflow worker attaches its executor; such an execution
 * waits for the attachment instead of failing the run. The wait ends early
 * with the execution signal's reason when the actor is stopped (RivetKit
 * aborts it with its eviction error, so the run resumes on another node) and
 * fails after `timeoutMs` if this process never attaches an executor.
 */
export function awaitRivetWorkflowExecutor(
  slot: { readonly workflowExecutor: RivetWorkflowExecutor | undefined; readonly workflowExecutorWaiters: Set<() => void> },
  contract: string,
  signal: AbortSignal,
  timeoutMs: number = defaultWorkflowExecutorWaitMs,
): Promise<RivetWorkflowExecutor> {
  const attached = slot.workflowExecutor;
  if (attached) return Promise.resolve(attached);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<RivetWorkflowExecutor>((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      slot.workflowExecutorWaiters.delete(onAttach);
    };
    const onAttach = () => {
      const executor = slot.workflowExecutor;
      if (!executor) return;
      settle();
      resolve(executor);
    };
    const onAbort = () => {
      settle();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      settle();
      reject(new Error(`Rivet workflow host has no registered workflow executor for contract ${contract}.`));
    }, timeoutMs);
    timer.unref?.();
    slot.workflowExecutorWaiters.add(onAttach);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Joins this process to the engine as a host for one role's actors and
 * returns a client. Leases share one registry per connection, role and host
 * id; the registry drains when the last lease is released.
 */
function awaitRivetScheduleHandler(
  slot: { readonly scheduleHandler: RivetScheduleInstanceFireDispatch | undefined; readonly scheduleHandlerWaiters: Set<() => void> },
  delivery: { readonly definitionId: string; readonly instanceId: string },
  timeoutMs: number = 5_000,
): Promise<RivetScheduleInstanceFireDispatch> {
  const attached = slot.scheduleHandler;
  if (attached) return Promise.resolve(attached);
  return new Promise<RivetScheduleInstanceFireDispatch>((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      slot.scheduleHandlerWaiters.delete(onAttach);
    };
    const onAttach = () => {
      const handler = slot.scheduleHandler;
      if (!handler) return;
      settle();
      resolve(handler);
    };
    const timer = setTimeout(() => {
      settle();
      reject(new Error(`Rivet schedule host has no registered schedule handler for ${delivery.definitionId}/${delivery.instanceId}.`));
    }, timeoutMs);
    timer.unref?.();
    slot.scheduleHandlerWaiters.add(onAttach);
  });
}

export async function acquireRivetHost(connection: RivetEngineConnection, role: RivetHostRole, options: RivetHostOptions = {}): Promise<RivetHostLease> {
  validateConnection(connection);
  const inspector = resolveRivetInspectorConfig(connection, options.inspector);
  const maxIncomingMessageSize = resolveRivetMaxIncomingMessageSize(options.maxIncomingMessageSize);
  const completedRunRetentionMs = resolveRivetCompletedRunRetentionMs(options.completedRunRetentionMs);
  const destroyExpiredIdempotencyActors = resolveRivetDestroyExpiredIdempotencyActors(options.destroyExpiredIdempotencyActors);
  const workflowRetentionMs = resolveRivetWorkflowRetentionMs(options.workflowRetentionMs);
  const idempotencyRetentionMs = resolveRivetIdempotencyRetentionMs(options.idempotencyRetentionMs);
  const workflowSharding = resolveRivetWorkflowSharding(options.workflowSharding);
  const resolvedOptions: RivetHostOptions = {
    ...options,
    ...(completedRunRetentionMs !== undefined ? { completedRunRetentionMs } : {}),
    ...(destroyExpiredIdempotencyActors !== undefined ? { destroyExpiredIdempotencyActors } : {}),
    ...(workflowRetentionMs !== undefined ? { workflowRetentionMs } : {}),
    ...(idempotencyRetentionMs !== undefined ? { idempotencyRetentionMs } : {}),
    ...(workflowSharding !== undefined ? { workflowSharding } : {}),
  };
  const namespace = connection.namespace ?? 'default';
  const ownPool = connection.pool ?? 'default';
  const contractPools = normalizeContractPools(options.contractPools);
  const pool = JSON.stringify([connection.endpoint, namespace, ownPool]);
  const assigned = pools.get(pool);
  if (assigned && assigned.role !== role) {
    throw new Error(`Rivet pool ${ownPool} already hosts ${assigned.role} in this process; ${role} need a pool of their own.`);
  }
  const contractPoolsKey = contractPools
    ? JSON.stringify(Object.entries(contractPools).sort(([left], [right]) => left.localeCompare(right)))
    : '';
  const key = rivetHostCacheKey(connection, namespace, role, resolvedOptions, inspector.mode, maxIncomingMessageSize, contractPoolsKey);
  let host = hosts.get(key);
  if (!host) {
    const created: Host = {
      role,
      inspector,
      ownPool,
      extraClients: new Map(),
      references: 0,
      alarmHandler: undefined,
      workflowExecutor: undefined,
      workflowExecutorWaiters: new Set(),
      scheduleHandler: undefined,
      scheduleHandlerWaiters: new Set(),
      ready: (async () => {
        const resolveClientForPool = async (targetPool: string): Promise<RivetClient> => {
          validateRivetPoolLabel(targetPool);
          const { client } = await created.ready;
          if (targetPool === ownPool) return client;
          let cached = created.extraClients.get(targetPool);
          if (!cached) {
            cached = engineClient({ ...connection, pool: targetPool }, namespace);
            created.extraClients.set(targetPool, cached);
          }
          return cached;
        };
        const resolvePoolForContract = (contract: string): string => contractPools?.[contract] ?? ownPool;
        const dispatch: RivetActorAlarmDispatch = async (identity, alarm) => {
          if (created.alarmHandler) return created.alarmHandler(identity, alarm);
          // No actor runtime has joined this process yet; let another attempt find one.
          const { client } = await created.ready;
          await client.applicationActorStore.get(boundRivetActorKey([identity.actor, identity.key])).retryAlarm({ alarmId: alarm.alarmId, scheduledAt: alarm.scheduledAt, retryAt: Date.now() + noRuntimeRetryMs });
        };
        const workflowCallbacks: RivetWorkflowActorCallbacks = {
          execute: async (contract, context) => {
            const executor = await awaitRivetWorkflowExecutor(created, contract, context.signal);
            return executor(contract, context);
          },
          startChild: async (request) => {
            const targetPool = resolvePoolForContract(request.contract);
            const client = await resolveClientForPool(targetPool);
            const shard = parseWorkflowShardRunId(request.runId);
            if (shard) {
              return client.applicationWorkflowShard
                .getOrCreate(formatWorkflowShardActorKey(targetPool, shard.shardIndex))
                .startRun(request);
            }
            return client.applicationWorkflowRun.getOrCreate(boundRivetActorKey([request.contract, request.runId])).startRun(request);
          },
          observeChild: async (contract, runId) => {
            const targetPool = resolvePoolForContract(contract);
            const client = await resolveClientForPool(targetPool);
            const shard = parseWorkflowShardRunId(runId);
            try {
              if (shard) {
                return await resolveAndCallExistingActor(
                  client.applicationWorkflowShard,
                  formatWorkflowShardActorKey(targetPool, shard.shardIndex),
                  (actor) => actor.observe(runId),
                );
              }
              return await resolveAndCallExistingActor(
                client.applicationWorkflowRun,
                boundRivetActorKey([contract, runId]),
                (actor) => actor.observe(),
              );
            } catch (cause) {
              if (isRivetActorNotFoundError(cause)) return undefined;
              throw cause;
            }
          },
          cancelChild: async (contract, runId) => {
            const targetPool = resolvePoolForContract(contract);
            const client = await resolveClientForPool(targetPool);
            const shard = parseWorkflowShardRunId(runId);
            if (shard) {
              try {
                await resolveAndCallExistingActor(
                  client.applicationWorkflowShard,
                  formatWorkflowShardActorKey(targetPool, shard.shardIndex),
                  (actor) => actor.cancel(runId),
                );
              } catch (cause) {
                if (isRivetActorNotFoundError(cause)) return;
                throw cause;
              }
              return;
            }
            await cancelRivetWorkflowChildActor(client, contract, runId);
          },
          notifyChildDone: async (parentContract, parentRunId, event) => {
            const targetPool = resolvePoolForContract(parentContract);
            const client = await resolveClientForPool(targetPool);
            const shard = parseWorkflowShardRunId(parentRunId);
            if (shard) {
              await client.applicationWorkflowShard
                .get(formatWorkflowShardActorKey(targetPool, shard.shardIndex))
                .notifyChildDone({ parentRunId, childKey: event.childKey });
              return;
            }
            await client.applicationWorkflowRun.get(boundRivetActorKey([parentContract, parentRunId])).notifyChildDone(event);
          },
          ackChildSettled: async (contract, runId) => {
            const targetPool = resolvePoolForContract(contract);
            const client = await resolveClientForPool(targetPool);
            const shard = parseWorkflowShardRunId(runId);
            try {
              if (shard) {
                await resolveAndCallExistingActor(
                  client.applicationWorkflowShard,
                  formatWorkflowShardActorKey(targetPool, shard.shardIndex),
                  (actor) => actor.ackSettled(runId),
                );
                return true;
              }
              const outcome = await resolveAndCallExistingActor(
                client.applicationWorkflowRun,
                boundRivetActorKey([contract, runId]),
                (actor) => actor.ackParentSettled(),
              );
              return outcome?.acknowledged === true || outcome?.reason === 'not-child';
            } catch (cause) {
              if (isRivetActorNotFoundError(cause) || isRivetActionNotFoundError(cause)) return true;
              throw cause;
            }
          },
        };
        const scheduleFire: RivetWorkflowScheduleFireDispatch = async (request) => {
          const targetPool = resolvePoolForContract(request.contract);
          const client = await resolveClientForPool(targetPool);
          const shard = parseWorkflowShardRunId(request.runId);
          // Bound workflow start RPC well below actor actionTimeout / sleep grace so
          // a transient Rivet hiccup never blocks `serializeState` and drops the next alarm.
          const startRpcTimeoutMs = 25_000;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              shard
                ? client.applicationWorkflowShard
                    .getOrCreate(formatWorkflowShardActorKey(targetPool, shard.shardIndex))
                    .startRun(request)
                : client.applicationWorkflowRun.getOrCreate(boundRivetActorKey([request.contract, request.runId])).startRun(request),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                  reject(new Error(`Rivet workflow schedule startRun timed out after ${startRpcTimeoutMs}ms for ${request.contract}/${request.runId}.`));
                }, startRpcTimeoutMs);
                timer.unref?.();
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        };
        const scheduleInstanceFire: RivetScheduleInstanceFireDispatch = async (delivery) => {
          const handler = await awaitRivetScheduleHandler(created, delivery);
          await handler(delivery);
        };
        return startHost(connection, namespace, role, dispatch, workflowCallbacks, scheduleFire, scheduleInstanceFire, resolvedOptions);
      })(),
    };
    hosts.set(key, created);
    const entry = assigned ?? { role, hosts: 0 };
    entry.hosts += 1;
    pools.set(pool, entry);
    created.ready.catch(() => { if (hosts.get(key) === created) forget(key, pool); });
    host = created;
  }
  host.references += 1;
  const leased = host;
  let started: Awaited<Host['ready']>;
  try {
    started = await leased.ready;
  } catch (cause) {
    leased.references -= 1;
    throw cause;
  }
  let released = false;
  return {
    client: started.client,
    inspector: leased.inspector,
    clientForPool(targetPool) {
      validateRivetPoolLabel(targetPool);
      if (targetPool === leased.ownPool) return started.client;
      let cached = leased.extraClients.get(targetPool);
      if (!cached) {
        cached = engineClient({ ...connection, pool: targetPool }, namespace);
        leased.extraClients.set(targetPool, cached);
      }
      return cached;
    },
    handleAlarms(handler) {
      if (leased.role !== 'actors') throw new Error('Only a Rivet host of application actors routes alarms.');
      if (leased.alarmHandler) throw new Error('A Rivet host routes alarms to one actor runtime.');
      leased.alarmHandler = handler;
      return () => { if (leased.alarmHandler === handler) leased.alarmHandler = undefined; };
    },
    handleWorkflows(executor) {
      if (leased.role !== 'workflows') throw new Error('Only a Rivet host of workflow actors routes workflow executions.');
      if (leased.workflowExecutor) throw new Error('A Rivet host routes workflow executions to one workflow worker.');
      leased.workflowExecutor = executor;
      for (const wake of [...leased.workflowExecutorWaiters]) wake();
      return () => { if (leased.workflowExecutor === executor) leased.workflowExecutor = undefined; };
    },
    handleSchedules(handler) {
      if (leased.role !== 'schedules') throw new Error('Only a Rivet host of schedule actors routes schedule deliveries.');
      if (leased.scheduleHandler) throw new Error('A Rivet host routes schedule deliveries to one schedule runtime.');
      leased.scheduleHandler = handler;
      for (const wake of [...leased.scheduleHandlerWaiters]) wake();
      return () => { if (leased.scheduleHandler === handler) leased.scheduleHandler = undefined; };
    },
    async release() {
      if (released) return;
      released = true;
      leased.references -= 1;
      if (leased.references > 0) return;
      if (hosts.get(key) === leased) forget(key, pool);
      const extras = [...leased.extraClients.values()];
      leased.extraClients.clear();
      await Promise.all([
        started.client.dispose(),
        ...extras.map((extra) => extra.dispose()),
      ]);
      await started.registry.shutdown();
    },
  };
}

function forget(key: string, pool: string): void {
  hosts.delete(key);
  const entry = pools.get(pool);
  if (entry && --entry.hosts === 0) pools.delete(pool);
}

/**
 * A client of the engine that hosts no actors. Workloads that only call
 * actors use it, so the engine never places an actor (or its alarms) there.
 */
export function acquireRivetClient(connection: RivetEngineConnection): { readonly client: RivetClient; release(): Promise<void> } {
  validateConnection(connection);
  const client = engineClient(connection, connection.namespace ?? 'default');
  let released = false;
  return { client, async release() { if (!released) { released = true; await client.dispose(); } } };
}

/**
 * Ensures the target Rivet runner pool is registered with
 * `drain_on_version_upgrade: true` when an engine token is available.
 * Matches `@rivetkit/engine-api-full@3.1.3` (`GET /pools/:pool` returns
 * `{ pool: { name, drain_on_version_upgrade, actor_eviction_delay, actor_eviction_period, actor_eviction_rate, metadata } }`;
 * `PUT /pools/:pool` accepts only those last 5 fields). Emits a structured
 * warning if an upsert `PUT` returns a non-OK status.
 */
export async function ensureRivetRunnerPool(connection: RivetEngineConnection): Promise<void> {
  if (!connection.token || !connection.pool) return;
  const pool = connection.pool;
  const namespace = connection.namespace ?? 'default';
  const poolUrl = new URL(
    `/pools/${encodeURIComponent(pool)}?namespace=${encodeURIComponent(namespace)}`,
    connection.endpoint,
  );
  const headers = { authorization: `Bearer ${connection.token}` };
  const upsertPool = async (body: Readonly<Record<string, unknown>>): Promise<void> => {
    const response = await fetch(poolUrl, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    if (!response.ok) {
      console.warn(JSON.stringify({
        event: 'archimancy-rivet-runner-pool-upsert-failed',
        pool,
        namespace,
        status: response.status,
      }));
    }
  };
  try {
    const existing = await fetch(poolUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (existing.status === 404) {
      await existing.body?.cancel();
      await upsertPool({ drain_on_version_upgrade: true });
      return;
    }
    if (existing.status !== 200) {
      await existing.body?.cancel();
      return;
    }
    const rawBody: unknown = await existing.json();
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return;
    }
    const rawPool = Reflect.get(rawBody, 'pool');
    if (!rawPool || typeof rawPool !== 'object' || Array.isArray(rawPool)) {
      return;
    }
    if (Reflect.get(rawPool, 'drain_on_version_upgrade') === true) {
      return;
    }
    const actorEvictionDelay = Reflect.get(rawPool, 'actor_eviction_delay');
    const actorEvictionPeriod = Reflect.get(rawPool, 'actor_eviction_period');
    const actorEvictionRate = Reflect.get(rawPool, 'actor_eviction_rate');
    const metadata = Reflect.get(rawPool, 'metadata');
    await upsertPool({
      drain_on_version_upgrade: true,
      ...(typeof actorEvictionDelay === 'number' ? { actor_eviction_delay: actorEvictionDelay } : {}),
      ...(typeof actorEvictionPeriod === 'number' ? { actor_eviction_period: actorEvictionPeriod } : {}),
      ...(typeof actorEvictionRate === 'number' ? { actor_eviction_rate: actorEvictionRate } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    });
  } catch {
    // Non-fatal: startRivetRegistryWithBackoff surfaces any real connectivity error.
  }
}

async function startHost(
  connection: RivetEngineConnection,
  namespace: string,
  role: RivetHostRole,
  dispatch: RivetActorAlarmDispatch,
  workflowCallbacks: RivetWorkflowActorCallbacks,
  scheduleFire: RivetWorkflowScheduleFireDispatch,
  scheduleInstanceFire: RivetScheduleInstanceFireDispatch,
  options: RivetHostOptions,
): Promise<Awaited<Host['ready']>> {
  // Fail fast before acquiring the per-endpoint registration mutex or spawning a
  // native serverful envoy (rivetkit@3.1.3 calls process.exit(1) on startup timeout).
  // Outer loops (`attachRivetEngine`, `retryStartup`) own retry when Rivet is down at boot,
  // while `beforeAttempt` below retries transient health drops inside the registration loop.
  await probeRivetEngineHealth(connection);
  await ensureRivetRunnerPool(connection);
  const registry = await withRivetRegistrationAdmission(connection.endpoint, () =>
    startRivetRegistryWithBackoff(
      () => createRivetHostRegistry(connection, namespace, role, dispatch, workflowCallbacks, scheduleFire, options, process.env, scheduleInstanceFire),
      {
        startupJitterMs: isLoopbackRivetEndpoint(connection.endpoint) ? 0 : defaultRemoteStartupJitterMs,
        beforeAttempt: async (attempt) => {
          if (attempt > 1) await probeRivetEngineHealth(connection);
        },
      },
    ));
  return { registry, client: engineClient(connection, namespace) };
}

function engineClient(connection: RivetEngineConnection, namespace: string): RivetClient {
  return createClient<RivetRegistry>({
    endpoint: connection.endpoint,
    namespace,
    ...(connection.pool ? { poolName: connection.pool } : {}),
    ...(connection.token ? { token: connection.token } : {}),
  });
}

function validateConnection(connection: RivetEngineConnection): void {
  let url: URL;
  try { url = new URL(connection.endpoint); } catch (cause) {
    throw new Error('Rivet engine endpoint must be an absolute http(s) URL.', { cause });
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Rivet engine endpoint must be an absolute http(s) URL without embedded credentials.');
  }
  if (connection.namespace !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(connection.namespace)) {
    throw new Error('Rivet namespace must be a lowercase DNS-style label.');
  }
  if (connection.pool !== undefined) {
    validateRivetPoolLabel(connection.pool);
  }
}

export function validateRivetPoolLabel(pool: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool)) {
    throw new Error(`Rivet pool ${JSON.stringify(pool)} must be a lowercase DNS-style label.`);
  }
}

function normalizeContractPools(
  contractPools: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!contractPools) return undefined;
  const entries = Object.entries(contractPools);
  if (entries.length === 0) return undefined;
  const normalized: Record<string, string> = Object.create(null);
  for (const [contract, pool] of entries) {
    const trimmedContract = contract.trim();
    const trimmedPool = pool.trim();
    if (!trimmedContract) throw new Error('Rivet workflow contract pool routing requires non-empty contract names.');
    validateRivetPoolLabel(trimmedPool);
    normalized[trimmedContract] = trimmedPool;
  }
  return normalized;
}

async function withBoundedRivetRpcTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Rivet RPC timed out after ${timeoutMs}ms (${label}).`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
