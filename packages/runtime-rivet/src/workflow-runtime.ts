// typecast-file-boundary: provider-neutral workflow runtime preserves generic TOutput/TErrors across serialized Rivet actor boundaries.
import { randomUUID } from 'node:crypto';
import type { ApplicationRivetWorkflowEngineProvider } from '@archimancy/archimancy';
import {
  ApplicationDurableError,
  type ApplicationWorkflowInvocationMetadata,
  ApplicationWorkflowObservationError,
  type ApplicationWorkflowProviderObservation,
  type ApplicationWorkflowProviderRun,
  type ApplicationWorkflowResultOptions,
  type ApplicationWorkflowRuntime,
  type ApplicationWorkflowScheduleResult,
  type ApplicationWorkflowScheduleSpec,
  type ApplicationWorkflowScheduleSummary,
} from '@archimancy/archimancy/workflow-runtime';
import {
  boundRivetActorKey,
  formatWorkflowShardActorKey,
  formatWorkflowShardRunId,
  parseWorkflowShardRunId,
  validateRivetWorkflowShardCount,
  workflowShardIndexForKey,
} from './actor-key.js';
import { directActorCacheKey, invokeDirectActor, resolveAndCallExistingActor } from './direct-actor-handle.js';
import { rivetCapabilityFailure } from './engine-attachment.js';
import { isRivetActorNotFoundError } from './rivet-errors.js';
import {
  acquireRivetClient,
  acquireRivetHost,
  resolveRivetWorkflowSharding,
  type RivetClient,
  type RivetEngineConnection,
  type RivetHostOptions,
  type RivetInspectorConfig,
  type RivetWorkflowShardingOptions,
  validateRivetPoolLabel,
} from './host.js';
import {
  type RivetWorkflowHandler,
  type RivetWorkflowObservationRecord,
  sanitizeWorkflowMetadataForStorage,
  toProviderObservation,
} from './workflow-run-actor.js';

export { boundRivetActorKey, compactRivetRunId } from './actor-key.js';
export { resolveRivetWorkflowSharding } from './host.js';
export { nextCronTimestampMs, parseCronExpression } from './workflow-cron.js';
export type {
  RivetWorkflowChildOptions,
  RivetWorkflowContinueAsNewOptions,
  RivetWorkflowExecutionContext,
  RivetWorkflowHandler,
  RivetWorkflowObservationRecord,
  RivetWorkflowStartRequest,
  RivetWorkflowStartResult,
  RivetWorkflowStepOptions,
  RivetWorkflowStoredMetadata,
  RivetWorkflowWaitForOptions,
} from './workflow-run-actor.js';
export {
  defaultRivetWorkflowStepTimeoutMs,
  parseRivetWorkflowTimeoutMs,
  RivetWorkflowNonRetryableError,
} from './workflow-run-actor.js';
export type { RivetWorkflowScheduleSnapshot } from './workflow-schedule-actor.js';

const defaultReplayWindowSeconds = 7 * 24 * 60 * 60;
const defaultPollIntervalMs = 50;
const defaultScheduleListConcurrency = 8;
const maximumContinuationHops = 64;

export interface RivetWorkflowRuntimeOptions extends RivetEngineConnection {
  /** Duration during which repeated `(contract, idempotencyKey)` starts reattach to the original run. */
  readonly replayWindowSeconds?: number;
  /** Optional workflow revision label recorded on admitted runs. */
  readonly workflowRevision?: string;
  /**
   * Optional workflow contract -> Rivet runner pool routing map for split
   * workflow deployments. Contracts absent from this map fall back to `pool`.
   */
  readonly contractPools?: Readonly<Record<string, string>>;
  /**
   * Opt-in fixed-`K` workflow sharding configuration. When omitted, new runs
   * use legacy `applicationWorkflowRun` + `applicationWorkflowIdempotency`
   * actors while reads/signals/cancels still dual-route `ws<NN>_...` IDs O(1).
   *
   * Rollback/disable semantics: turning `workflowSharding` off keeps `observe`,
   * `signal`, and `cancel` working on in-flight `ws<NN>_...` runs (because
   * `applicationWorkflowShard` remains registered and run IDs encode their
   * shard prefix), but legacy starters do not probe shard `wf_idempotency`
   * tables (because shard count `K` is unset). Drain past the idempotency and
   * replay window before disabling sharding after keyed sharded traffic to
   * avoid re-executing shard-only keys.
   */
  readonly workflowSharding?: RivetWorkflowShardingOptions;
}

export interface RivetWorkflowRuntime extends ApplicationWorkflowRuntime {
  /** Observes one workflow run, raising providerUnavailable on engine transport errors. */
  observeRun<TOutput extends object = object>(
    contract: string,
    runId: string,
    admittedAt: string,
  ): Promise<ApplicationWorkflowProviderObservation<TOutput>>;
  /** Cancels one workflow run by contract and runId (cascading to children). */
  cancelRun(contract: string, runId: string): Promise<void>;
  /** Looks up a previously admitted run ID by gateway admission ID, or undefined. */
  findRunByAdmissionId(contract: string, admissionId: string): Promise<string | undefined>;
  /** Records the waiting workflow run for a durable framework signal issuance. */
  registerSignalWaiter(
    signalId: string,
    waiter: { readonly contract: string; readonly runId: string },
  ): Promise<void>;
  /** Resolves the waiting workflow run for a durable framework signal issuance. */
  lookupSignalWaiter(
    signalId: string,
  ): Promise<{ readonly contract: string; readonly runId: string } | undefined>;
  /** Closes the underlying Rivet engine client. */
  close(): Promise<void>;
}

export interface RivetWorkflowWorkerOptions extends RivetWorkflowRuntimeOptions, RivetHostOptions {
  /** Registered workflow handlers keyed by Archimancy workflow contract ID. */
  readonly workflows: Readonly<Record<string, RivetWorkflowHandler>>;
}

export interface RivetWorkflowWorkerHandle {
  readonly runtime: RivetWorkflowRuntime;
  readonly inspector: RivetInspectorConfig;
  stop(): Promise<void>;
}

/**
 * Parses `ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS` JSON into a validated
 * `contract -> pool` routing map. Returns `undefined` when unset or empty.
 */
export function parseRivetWorkflowContractPools(
  raw: string | undefined,
): Readonly<Record<string, string>> | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    throw new Error('ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS must be a valid JSON object mapping contract names to Rivet pool names.', { cause });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS must be a JSON object mapping contract names to Rivet pool names.');
  }
  const normalized: Record<string, string> = Object.create(null);
  let count = 0;
  for (const [contract, pool] of Object.entries(parsed)) {
    const trimmedContract = contract.trim();
    if (!trimmedContract || typeof pool !== 'string' || !pool.trim()) {
      throw new Error(`Invalid ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS entry for ${JSON.stringify(contract)}.`);
    }
    const trimmedPool = pool.trim();
    validateRivetPoolLabel(trimmedPool);
    normalized[trimmedContract] = trimmedPool;
    count += 1;
  }
  return count > 0 ? normalized : undefined;
}

/**
 * Client-only `ApplicationWorkflowRuntime` backed by Rivet workflow actors.
 * Workloads that only dispatch, observe, signal, cancel, or reconcile schedules
 * use this without joining the engine as a worker node.
 */
export function createRivetWorkflowRuntime(options: RivetWorkflowRuntimeOptions): RivetWorkflowRuntime {
  const defaultPool = options.pool ?? 'workflows';
  const contractPools = normalizeWorkflowContractPools(options.contractPools);
  const baseConnection: RivetEngineConnection = {
    endpoint: options.endpoint,
    ...(options.namespace ? { namespace: options.namespace } : {}),
    ...(options.token ? { token: options.token } : {}),
    pool: defaultPool,
  };
  const replayWindowSeconds = options.replayWindowSeconds ?? defaultReplayWindowSeconds;
  const workflowSharding = options.workflowSharding
    ? { shards: validateRivetWorkflowShardCount(options.workflowSharding.shards) }
    : undefined;
  const clientsByPool = new Map<string, { readonly client: RivetClient; release(): Promise<void> }>();
  clientsByPool.set(defaultPool, acquireRivetClient(baseConnection));
  let closed = false;
  const activeTarget = (contract?: string): { readonly client: RivetClient; readonly pool: string } => {
    if (closed) throw new Error('The Rivet workflow runtime is closed.');
    const targetPool = (contract ? contractPools?.[contract] : undefined) ?? defaultPool;
    let entry = clientsByPool.get(targetPool);
    if (!entry) {
      entry = acquireRivetClient({ ...baseConnection, pool: targetPool });
      clientsByPool.set(targetPool, entry);
    }
    return { client: entry.client, pool: targetPool };
  };
  const runtime = runtimeFromClient(activeTarget, replayWindowSeconds, options.workflowRevision, baseConnection, workflowSharding);
  return {
    ...runtime,
    async close() {
      if (closed) return;
      closed = true;
      const entries = [...clientsByPool.values()];
      clientsByPool.clear();
      await Promise.all(entries.map((entry) => entry.release()));
    },
  };
}

/**
 * Joins the Rivet Engine on the `'workflows'` role/pool, hosts `applicationWorkflowRun`,
 * `applicationWorkflowSchedule`, and `applicationWorkflowIdempotency` actors, and
 * dispatches workflow bodies to the registered contract handlers.
 */
export async function startRivetWorkflowWorker(options: RivetWorkflowWorkerOptions): Promise<RivetWorkflowWorkerHandle> {
  const ownPool = options.pool ?? 'workflows';
  const contractPools = normalizeWorkflowContractPools(options.contractPools);
  const connection: RivetEngineConnection = {
    endpoint: options.endpoint,
    ...(options.namespace ? { namespace: options.namespace } : {}),
    ...(options.token ? { token: options.token } : {}),
    pool: ownPool,
  };
  const replayWindowSeconds = options.replayWindowSeconds ?? defaultReplayWindowSeconds;
  const workflowSharding = resolveRivetWorkflowSharding(options.workflowSharding);
  const handlers = new Map(Object.entries(options.workflows));
  const host = await acquireRivetHost(connection, 'workflows', {
    ...(options.hostId ? { hostId: options.hostId } : {}),
    ...(options.sleepTimeoutMs ? { sleepTimeoutMs: options.sleepTimeoutMs } : {}),
    ...(options.taskSlots !== undefined ? { taskSlots: options.taskSlots } : {}),
    ...(options.durableSlots !== undefined ? { durableSlots: options.durableSlots } : {}),
    ...(options.catchupSpreadMs !== undefined ? { catchupSpreadMs: options.catchupSpreadMs } : {}),
    ...(options.childAwaitFallbackMs !== undefined ? { childAwaitFallbackMs: options.childAwaitFallbackMs } : {}),
    ...(options.workflowRevision !== undefined ? { workflowRevision: options.workflowRevision } : {}),
    ...(options.completedRunRetentionMs !== undefined ? { completedRunRetentionMs: options.completedRunRetentionMs } : {}),
    ...(options.workflowRetentionMs !== undefined ? { workflowRetentionMs: options.workflowRetentionMs } : {}),
    ...(options.idempotencyRetentionMs !== undefined ? { idempotencyRetentionMs: options.idempotencyRetentionMs } : {}),
    ...(options.destroyExpiredIdempotencyActors !== undefined
      ? { destroyExpiredIdempotencyActors: options.destroyExpiredIdempotencyActors }
      : {}),
    ...(options.inspector ? { inspector: options.inspector } : {}),
    ...(options.maxIncomingMessageSize !== undefined ? { maxIncomingMessageSize: options.maxIncomingMessageSize } : {}),
    ...(contractPools ? { contractPools } : {}),
    ...(workflowSharding ? { workflowSharding } : {}),
  });
  const detachExecutor = host.handleWorkflows(async (contract, context) => {
    const handler = handlers.get(contract);
    if (!handler) {
      throw new Error(`No Rivet workflow handler registered for contract ${contract}.`);
    }
    return handler(context);
  });
  let stopped = false;
  const activeTarget = (contract?: string): { readonly client: RivetClient; readonly pool: string } => {
    if (stopped) throw new Error('The Rivet workflow worker is stopped.');
    const targetPool = (contract ? contractPools?.[contract] : undefined) ?? ownPool;
    return { client: host.clientForPool(targetPool), pool: targetPool };
  };
  const coreRuntime = runtimeFromClient(activeTarget, replayWindowSeconds, options.workflowRevision, connection, workflowSharding);
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    // Drain first: workflow actors still running (or woken) on this node while
    // the registry shuts down need the executor. Detaching it before the drain
    // turned each of them into a terminal "no registered workflow executor".
    try {
      await host.release();
    } finally {
      detachExecutor();
    }
  };
  return {
    inspector: host.inspector,
    runtime: {
      ...coreRuntime,
      close: stop,
    },
    stop,
  };
}

/**
 * Resolves a client-only Rivet workflow runtime from the standard workload
 * environment projected by the Archimancy compiler (`ARCHIMANCY_RIVET_ENDPOINT`,
 * `ARCHIMANCY_RIVET_NAMESPACE`, `ARCHIMANCY_RIVET_WORKFLOW_POOL`, optional
 * `ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS`, optional
 * `ARCHIMANCY_RIVET_WORKFLOW_SHARDS`, optional `ARCHIMANCY_RIVET_TOKEN`).
 */
export function createRivetWorkflowRuntimeFromEnvironment(
  provider: ApplicationRivetWorkflowEngineProvider,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RivetWorkflowRuntime {
  const endpoint = env.ARCHIMANCY_RIVET_ENDPOINT?.trim();
  if (!endpoint) {
    throw new Error('WorkflowEngine.rivet requires ARCHIMANCY_RIVET_ENDPOINT in the workload environment.');
  }
  const namespace = env.ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE?.trim()
    || env.ARCHIMANCY_RIVET_NAMESPACE?.trim()
    || provider.namespace
    || 'default';
  const pool = env.ARCHIMANCY_RIVET_WORKFLOW_POOL?.trim() || provider.pool || 'workflows';
  const token = env.ARCHIMANCY_RIVET_TOKEN?.trim();
  const contractPools = parseRivetWorkflowContractPools(env.ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS);
  const workflowSharding = resolveRivetWorkflowSharding(undefined, env);
  return createRivetWorkflowRuntime({
    endpoint,
    namespace,
    pool,
    ...(token ? { token } : {}),
    ...(contractPools ? { contractPools } : {}),
    ...(workflowSharding ? { workflowSharding } : {}),
    ...(provider.admission?.replayWindowSeconds !== undefined
      ? { replayWindowSeconds: provider.admission.replayWindowSeconds }
      : {}),
  });
}

function normalizeWorkflowContractPools(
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

const defaultScheduleListTimeoutMs = 10_000;
const maxScheduleListPages = 100;

/**
 * Decodes a Rivet Engine serialized actor key string (matching rivetkit's
 * `/` separator, `\/` and `\\` escapes, and `\0` empty-segment marker).
 */
export function deserializeRivetActorKey(keyString: string | null | undefined): string[] {
  if (keyString === undefined || keyString === null || keyString === '/') {
    return [];
  }
  const parts: string[] = [];
  let current = '';
  let escaping = false;
  let isEmptyMarker = false;
  for (let i = 0; i < keyString.length; i += 1) {
    const ch = keyString[i];
    if (escaping) {
      if (ch === '0') isEmptyMarker = true;
      else current += ch;
      escaping = false;
    } else if (ch === '\\') {
      escaping = true;
    } else if (ch === '/') {
      parts.push(isEmptyMarker ? '' : current);
      isEmptyMarker = false;
      current = '';
    } else {
      current += ch;
    }
  }
  if (escaping) {
    parts.push(`${current}\\`);
  } else if (isEmptyMarker) {
    parts.push('');
  } else if (current !== '' || parts.length > 0) {
    parts.push(current);
  }
  return parts;
}

function isUnhashedScheduleKey(key: readonly string[]): boolean {
  return key.length === 2
    && key[0] !== '~k'
    && !key[0]?.includes('~h:')
    && !key[1]?.includes('~h:');
}

async function listRivetWorkflowScheduleKeys(
  connection: RivetEngineConnection,
): Promise<readonly string[][]> {
  const baseEndpoint = connection.endpoint.replace(/\/+$/u, '');
  const namespace = connection.namespace ?? 'default';
  const keys: string[][] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxScheduleListPages; page += 1) {
    const url = new URL(`${baseEndpoint}/actors`);
    url.searchParams.set('name', 'applicationWorkflowSchedule');
    url.searchParams.set('namespace', namespace);
    if (cursor) url.searchParams.set('cursor', cursor);
    const headers: Record<string, string> = {};
    if (connection.token) {
      headers.Authorization = `Bearer ${connection.token}`;
    }
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(defaultScheduleListTimeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Rivet Engine actor list failed with HTTP ${response.status}.`);
    }
    const payload = await response.json() as {
      readonly actors?: readonly { readonly key?: unknown; readonly destroy_ts?: unknown }[];
      readonly pagination?: { readonly cursor?: unknown };
    };
    for (const actor of payload.actors ?? []) {
      if (actor.destroy_ts !== null && actor.destroy_ts !== undefined) continue;
      if (typeof actor.key !== 'string') continue;
      const decoded = deserializeRivetActorKey(actor.key);
      if (decoded.length > 0) keys.push(decoded);
    }
    const nextCursor = typeof payload.pagination?.cursor === 'string' && payload.pagination.cursor.length > 0
      ? payload.pagination.cursor
      : undefined;
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return keys;
}

type ResolvedWorkflowTarget = { readonly client: RivetClient; readonly pool: string };

function runtimeFromClient(
  resolveTarget: (contract?: string) => ResolvedWorkflowTarget,
  replayWindowSeconds: number,
  workflowRevision?: string,
  connection?: RivetEngineConnection,
  workflowSharding?: RivetWorkflowShardingOptions,
): Omit<RivetWorkflowRuntime, 'close'> {
  const resolveClient = (contract?: string): RivetClient => resolveTarget(contract).client;
  async function resolveRunIdentity(
    contract: string,
    metadata: ApplicationWorkflowInvocationMetadata | undefined,
  ): Promise<{ readonly runId: string; readonly admittedAt: string; readonly retainUntilMs: number }> {
    const candidateRunId = randomUUID();
    if (!metadata?.idempotencyKey) {
      return { runId: candidateRunId, admittedAt: new Date().toISOString(), retainUntilMs: 0 };
    }
    const client = resolveClient(contract);
    const resolved = await client.applicationWorkflowIdempotency
      .getOrCreate(boundRivetActorKey([contract, metadata.idempotencyKey]))
      .resolveOrAdmit({ candidateRunId, replayWindowSeconds });
    return {
      runId: resolved.runId,
      admittedAt: resolved.admittedAt,
      retainUntilMs: resolved.expiresAt ?? (Date.now() + replayWindowSeconds * 1_000),
    };
  }

  async function startInternal<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>>>(
    contract: string,
    input: TInput,
    metadata?: ApplicationWorkflowInvocationMetadata,
    scheduledAt?: number,
  ): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>> {
    // An engine that cannot admit the run is a typed retryable unavailability; the
    // same idempotency key resolves to the same run when the caller retries.
    return admitInternal<TInput, TOutput, TErrors>(contract, input, metadata, scheduledAt)
      .catch((cause: unknown) => rivetCapabilityFailure('workflows', cause));
  }

  async function admitInternal<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>>>(
    contract: string,
    input: TInput,
    metadata?: ApplicationWorkflowInvocationMetadata,
    scheduledAt?: number,
  ): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>> {
    const { client, pool } = resolveTarget(contract);
    const storedMetadata = sanitizeWorkflowMetadataForStorage(metadata);
    if (workflowSharding) {
      const candidateUuid = randomUUID();
      const rawIdempotencyKey = metadata?.idempotencyKey;
      const idempotencyKey = rawIdempotencyKey
        ? `${contract}\0${rawIdempotencyKey}`
        : undefined;
      const shardIndex = workflowShardIndexForKey(
        idempotencyKey ?? candidateUuid,
        workflowSharding.shards,
      );
      const shardKey = formatWorkflowShardActorKey(pool, shardIndex);
      const shardCacheKey = directActorCacheKey('applicationWorkflowShard', shardKey);
      let started: { readonly runId: string; readonly admittedAt: string } | undefined;
      if (rawIdempotencyKey && idempotencyKey) {
        // Check the owning shard first via the coalesced direct-ID cache so
        // concurrent starts never storm getWithKey and hot shard hits skip the
        // legacy idempotency probe.
        started = await invokeDirectActor({
          client,
          accessor: client.applicationWorkflowShard,
          key: shardKey,
          cacheKey: shardCacheKey,
          invoke: (actor) => actor.lookupIdempotencyMapping({ contract, key: idempotencyKey }),
        });
        if (!started) {
          // Only actor-not-found is treated as a miss on the non-creating
          // legacy probe; transient errors fail closed instead of risking
          // double execution during rollout.
          let legacyHit: { readonly runId: string; readonly admittedAt: string; readonly expiresAt?: number } | undefined;
          try {
            legacyHit = await resolveAndCallExistingActor(
              client.applicationWorkflowIdempotency,
              boundRivetActorKey([contract, rawIdempotencyKey]),
              (actor) => actor.lookup(),
            );
          } catch (cause) {
            if (!isRivetActorNotFoundError(cause)) throw cause;
          }
          if (legacyHit) {
            // Legacy idempotency records are written BEFORE legacy startRun.
            // If the first legacy startRun failed, returning early would leave
            // the run unstarted forever. Re-drive legacy startRun idempotently
            // by runId, flooring retainUntilMs to the legacy idempotency key's
            // expiresAt (and providerAdmission window when set) so a healed
            // run is never purged before its idempotency key expires.
            const legacyKeyExpiresAt = typeof legacyHit.expiresAt === 'number'
              && Number.isSafeInteger(legacyHit.expiresAt)
              && legacyHit.expiresAt > 0
              ? legacyHit.expiresAt
              : 0;
            const legacyRetainUntilMs = Math.max(
              storedMetadata.providerAdmission ? Date.now() + replayWindowSeconds * 1_000 : 0,
              legacyKeyExpiresAt,
            );
            started = await client.applicationWorkflowRun
              .getOrCreate(boundRivetActorKey([contract, legacyHit.runId]))
              .startRun({
                contract,
                runId: legacyHit.runId,
                input,
                metadata: storedMetadata,
                retainUntilMs: legacyRetainUntilMs,
                ...(workflowRevision ? { workflowRevision } : {}),
                ...(scheduledAt !== undefined ? { scheduledAt } : {}),
              });
            if (storedMetadata.providerAdmission) {
              // Ensure legacy findRunByAdmissionId also resolves on mixed pods.
              await client.applicationWorkflowIdempotency
                .getOrCreate(boundRivetActorKey([contract, `__admission__:${storedMetadata.providerAdmission}`]))
                .resolveOrAdmit({ candidateRunId: started.runId, replayWindowSeconds });
            }
          }
        }
      }
      if (!started) {
        const runId = formatWorkflowShardRunId(shardIndex, candidateUuid);
        const retainUntilMs = idempotencyKey || storedMetadata.providerAdmission
          ? Date.now() + replayWindowSeconds * 1_000
          : 0;
        started = await invokeDirectActor({
          client,
          accessor: client.applicationWorkflowShard,
          key: shardKey,
          cacheKey: shardCacheKey,
          invoke: (actor) => actor.startRun({
            contract,
            runId,
            input,
            metadata: storedMetadata,
            retainUntilMs,
            ...(idempotencyKey
              ? { idempotencyKey, idempotencyRetentionMs: replayWindowSeconds * 1_000 }
              : {}),
            ...(workflowRevision ? { workflowRevision } : {}),
            ...(scheduledAt !== undefined ? { scheduledAt } : {}),
          }),
        });
      }
      const resolvedStarted = started;
      if (storedMetadata.providerAdmission) {
        // Always record/repair providerAdmission even when started came from a
        // shard or legacy idempotency hit (heals crashes between startRun and
        // recordIdempotencyMapping).
        const admissionKey = `${contract}\0__admission__:${storedMetadata.providerAdmission}`;
        const admissionShard = workflowShardIndexForKey(admissionKey, workflowSharding.shards);
        const admissionShardKey = formatWorkflowShardActorKey(pool, admissionShard);
        await invokeDirectActor({
          client,
          accessor: client.applicationWorkflowShard,
          key: admissionShardKey,
          cacheKey: directActorCacheKey('applicationWorkflowShard', admissionShardKey),
          invoke: (actor) => actor.recordIdempotencyMapping({
            contract,
            key: admissionKey,
            runId: resolvedStarted.runId,
            ttlMs: replayWindowSeconds * 1_000,
          }),
        });
      }
      return createRunHandle<TOutput, TErrors>(
        resolveTarget,
        contract,
        resolvedStarted.runId,
        resolvedStarted.admittedAt,
        rawIdempotencyKey,
      );
    }
    const { runId, retainUntilMs } = await resolveRunIdentity(contract, metadata);
    const effectiveRetainUntilMs = storedMetadata.providerAdmission
      ? Math.max(retainUntilMs, Date.now() + replayWindowSeconds * 1_000)
      : retainUntilMs;
    const started = await client.applicationWorkflowRun
      .getOrCreate(boundRivetActorKey([contract, runId]))
      .startRun({
        contract,
        runId,
        input,
        metadata: storedMetadata,
        retainUntilMs: effectiveRetainUntilMs,
        ...(workflowRevision ? { workflowRevision } : {}),
        ...(scheduledAt !== undefined ? { scheduledAt } : {}),
      });
    if (storedMetadata.providerAdmission) {
      await client.applicationWorkflowIdempotency
        .getOrCreate(boundRivetActorKey([contract, `__admission__:${storedMetadata.providerAdmission}`]))
        .resolveOrAdmit({ candidateRunId: started.runId, replayWindowSeconds });
    }
    return createRunHandle<TOutput, TErrors>(
      resolveTarget,
      contract,
      started.runId,
      started.admittedAt,
      metadata?.idempotencyKey,
    );
  }

  return {
    async run<TInput extends object, TOutput extends object>(
      contract: string,
      input: TInput,
      metadata?: ApplicationWorkflowInvocationMetadata,
      result?: ApplicationWorkflowResultOptions,
    ): Promise<TOutput> {
      const handle = await startInternal<TInput, TOutput, Readonly<Record<never, never>>>(contract, input, metadata);
      return handle.result(result);
    },

    async start<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(
      contract: string,
      input: TInput,
      metadata?: ApplicationWorkflowInvocationMetadata,
    ): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>> {
      return startInternal<TInput, TOutput, TErrors>(contract, input, metadata);
    },

    async attach<TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(
      contract: string,
      runId: string,
      admittedAt: string,
    ): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>> {
      const normalizedRunId = requiredRunId(runId);
      const normalizedAdmittedAt = requiredAdmittedAt(admittedAt);
      return createRunHandle<TOutput, TErrors>(resolveTarget, contract, normalizedRunId, normalizedAdmittedAt);
    },

    async schedule<TInput extends object>(
      contract: string,
      input: TInput,
      at: Date,
      metadata?: ApplicationWorkflowInvocationMetadata,
    ): Promise<{ readonly id: string }> {
      const scheduledAt = at.getTime();
      if (Number.isNaN(scheduledAt)) {
        throw new Error('Workflow schedule requires a valid Date.');
      }
      const handle = await startInternal<TInput, object, Readonly<Record<never, never>>>(contract, input, metadata, scheduledAt);
      return { id: handle.id };
    },

    async reconcileSchedule<TInput extends object>(
      contract: string,
      schedule: ApplicationWorkflowScheduleSpec<TInput>,
      metadata?: ApplicationWorkflowInvocationMetadata,
    ): Promise<ApplicationWorkflowScheduleResult> {
      const client = resolveClient(contract);
      const boundKey = boundRivetActorKey([contract, schedule.id]);
      return invokeDirectActor({
        client,
        accessor: client.applicationWorkflowSchedule,
        key: boundKey,
        cacheKey: directActorCacheKey('applicationWorkflowSchedule', boundKey),
        invoke: (handle) => handle.reconcile({
          contract,
          schedule,
          metadata: sanitizeWorkflowMetadataForStorage(metadata),
        }),
      });
    },

    ...(connection
      ? {
          async listSchedules(contracts: readonly string[]): Promise<readonly ApplicationWorkflowScheduleSummary[]> {
            if (contracts.length === 0) return [];
            const allowedContracts = new Set(contracts);
            const keys = await listRivetWorkflowScheduleKeys(connection);
            // Avoid waking sleeping actors belonging to unrelated contracts when the key is unhashed.
            const candidateKeys = keys.filter((key) => !isUnhashedScheduleKey(key) || allowedContracts.has(key[0] ?? ''));
            if (candidateKeys.length === 0) return [];
            const slots: (ApplicationWorkflowScheduleSummary | undefined)[] = Array.from({ length: candidateKeys.length });
            const workerCount = Math.min(defaultScheduleListConcurrency, candidateKeys.length);
            let cursor = 0;
            let hasError = false;
            let firstError: unknown;
            async function worker(): Promise<void> {
              while (!hasError && cursor < candidateKeys.length) {
                const index = cursor;
                cursor += 1;
                const key = candidateKeys[index];
                if (!key) break;
                const client = resolveClient(isUnhashedScheduleKey(key) ? key[0] : undefined);
                let snapshot: {
                  readonly contract: string;
                  readonly scheduleId: string;
                  readonly revision: string;
                  readonly fencingRevision?: number;
                  readonly enabled: boolean;
                } | undefined;
                try {
                  snapshot = await client.applicationWorkflowSchedule.get(key).snapshot();
                } catch (cause) {
                  if (isRivetActorNotFoundError(cause)) continue;
                  if (!hasError) {
                    hasError = true;
                    firstError = cause;
                  }
                  return;
                }
                if (!snapshot || !allowedContracts.has(snapshot.contract)) continue;
                slots[index] = {
                  contract: snapshot.contract,
                  id: snapshot.scheduleId,
                  revision: snapshot.revision,
                  ...(snapshot.fencingRevision !== undefined ? { fencingRevision: snapshot.fencingRevision } : {}),
                  enabled: snapshot.enabled,
                };
              }
            }
            await Promise.all(Array.from({ length: workerCount }, () => worker()));
            if (hasError) throw firstError;
            return slots.filter((entry): entry is ApplicationWorkflowScheduleSummary => entry !== undefined);
          },
        }
      : {}),

    async signal<TPayload extends object>(
      contract: string,
      runId: string,
      signal: string,
      payload: TPayload,
      metadata?: ApplicationWorkflowInvocationMetadata,
    ): Promise<void> {
      const normalizedRunId = requiredRunId(runId);
      const { client, pool } = resolveTarget(contract);
      const storedMetadata = sanitizeWorkflowMetadataForStorage(metadata);
      const shard = parseWorkflowShardRunId(normalizedRunId);
      if (shard) {
        await client.applicationWorkflowShard
          .get(formatWorkflowShardActorKey(pool, shard.shardIndex))
          .signal({
            runId: normalizedRunId,
            signalName: signal,
            payload,
            metadata: storedMetadata,
          });
        return;
      }
      await client.applicationWorkflowRun
        .get(boundRivetActorKey([contract, normalizedRunId]))
        .sendSignal({
          signal,
          payload,
          metadata: storedMetadata,
        });
    },

    async observeRun<TOutput extends object = object>(
      contract: string,
      runId: string,
      admittedAt: string,
    ): Promise<ApplicationWorkflowProviderObservation<TOutput>> {
      const normalizedRunId = requiredRunId(runId);
      const normalizedAdmittedAt = requiredAdmittedAt(admittedAt);
      const handle = createRunHandle<TOutput>(
        resolveTarget,
        contract,
        normalizedRunId,
        normalizedAdmittedAt,
        undefined,
        { preserveNotFoundError: true },
      );
      try {
        if (!handle.observe) {
          return { phase: 'Admitted', admittedAt: normalizedAdmittedAt };
        }
        return await handle.observe();
      } catch (cause) {
        if (cause instanceof ApplicationWorkflowObservationError) throw cause;
        throw new ApplicationWorkflowObservationError(
          'providerUnavailable',
          normalizedRunId,
          cause instanceof Error ? cause.message : String(cause),
          { cause },
        );
      }
    },

    async cancelRun(contract: string, runId: string): Promise<void> {
      const normalizedRunId = requiredRunId(runId);
      const handle = createRunHandle(resolveTarget, contract, normalizedRunId, new Date().toISOString());
      await handle.cancel();
    },

    async findRunByAdmissionId(contract: string, admissionId: string): Promise<string | undefined> {
      const normalized = admissionId.trim();
      if (!normalized) return undefined;
      const { client, pool } = resolveTarget(contract);
      if (workflowSharding) {
        const admissionKey = `${contract}\0__admission__:${normalized}`;
        const admissionShard = workflowShardIndexForKey(admissionKey, workflowSharding.shards);
        try {
          const sharded = await resolveAndCallExistingActor(
            client.applicationWorkflowShard,
            formatWorkflowShardActorKey(pool, admissionShard),
            (actor) => actor.lookupIdempotencyMapping({ contract, key: admissionKey }),
          );
          if (sharded?.runId) return sharded.runId;
        } catch (cause) {
          if (!isRivetActorNotFoundError(cause)) return undefined;
        }
      }
      try {
        const record = await client.applicationWorkflowIdempotency
          .get(boundRivetActorKey([contract, `__admission__:${normalized}`]))
          .lookup();
        return record?.runId;
      } catch {
        return undefined;
      }
    },

    async registerSignalWaiter(
      signalId: string,
      waiter: { readonly contract: string; readonly runId: string },
    ): Promise<void> {
      const { client, pool } = resolveTarget();
      if (workflowSharding) {
        const shardIndex = workflowShardIndexForKey(`__signal_waiter__\0${signalId}`, workflowSharding.shards);
        await client.applicationWorkflowShard
          .getOrCreate(formatWorkflowShardActorKey(pool, shardIndex))
          .registerSignalWaiter({
            signalId,
            contract: waiter.contract,
            runId: waiter.runId,
            expiresAtMs: Date.now() + 365 * 24 * 60 * 60 * 1_000,
          });
        return;
      }
      await client.applicationWorkflowIdempotency
        .getOrCreate(boundRivetActorKey(['__signal_waiter__', signalId]))
        .resolveOrAdmit({
          candidateRunId: JSON.stringify({ contract: waiter.contract, runId: waiter.runId }),
          replayWindowSeconds: 365 * 24 * 60 * 60,
          preserveReplayWindow: true,
        });
    },

    async lookupSignalWaiter(
      signalId: string,
    ): Promise<{ readonly contract: string; readonly runId: string } | undefined> {
      const { client, pool } = resolveTarget();
      if (workflowSharding) {
        const shardIndex = workflowShardIndexForKey(`__signal_waiter__\0${signalId}`, workflowSharding.shards);
        try {
          const sharded = await resolveAndCallExistingActor(
            client.applicationWorkflowShard,
            formatWorkflowShardActorKey(pool, shardIndex),
            (actor) => actor.lookupSignalWaiter(signalId),
          );
          if (sharded) return sharded;
        } catch (cause) {
          if (!isRivetActorNotFoundError(cause)) return undefined;
        }
      }
      try {
        const record = await client.applicationWorkflowIdempotency
          .get(boundRivetActorKey(['__signal_waiter__', signalId]))
          .lookup();
        if (!record) return undefined;
        const parsed: unknown = JSON.parse(record.runId);
        if (!parsed || typeof parsed !== 'object') return undefined;
        const contract = Reflect.get(parsed, 'contract');
        const runId = Reflect.get(parsed, 'runId');
        if (typeof contract !== 'string' || typeof runId !== 'string') return undefined;
        return { contract, runId };
      } catch {
        return undefined;
      }
    },
  };
}

function createRunHandle<
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
>(
  resolveTarget: (contract?: string) => ResolvedWorkflowTarget,
  contract: string,
  runId: string,
  admittedAt: string,
  idempotencyKey?: string,
  handleOptions?: { readonly preserveNotFoundError?: boolean },
): ApplicationWorkflowProviderRun<TOutput, TErrors> {
  const observeFollowingContinuation = async (targetRunId: string): Promise<RivetWorkflowObservationRecord | undefined> => {
    const { client, pool } = resolveTarget(contract);
    let currentRunId = targetRunId;
    for (let hop = 0; hop < maximumContinuationHops; hop += 1) {
      let observed: RivetWorkflowObservationRecord | undefined;
      const shard = parseWorkflowShardRunId(currentRunId);
      try {
        observed = shard
          ? await resolveAndCallExistingActor(
              client.applicationWorkflowShard,
              formatWorkflowShardActorKey(pool, shard.shardIndex),
              (actor) => actor.observe(currentRunId),
            )
          : await resolveAndCallExistingActor(
              client.applicationWorkflowRun,
              boundRivetActorKey([contract, currentRunId]),
              (actor) => actor.observe(),
            );
      } catch (cause) {
        if (!handleOptions?.preserveNotFoundError && isRivetActorNotFoundError(cause)) {
          return undefined;
        }
        throw cause;
      }
      if (!observed) return undefined;
      if (!observed.continuedToRunId) return observed;
      currentRunId = observed.continuedToRunId;
    }
    throw new ApplicationWorkflowObservationError('failed', targetRunId, `Workflow continuation chain exceeded ${maximumContinuationHops} hops.`);
  };

  return {
    id: runId,
    ...(idempotencyKey ? { __idempotencyKey: idempotencyKey } : {}),

    async observe(options?: ApplicationWorkflowResultOptions): Promise<ApplicationWorkflowProviderObservation<TOutput>> {
      if (options?.signal?.aborted) {
        throw new ApplicationWorkflowObservationError('aborted', runId, `Workflow observation aborted for ${runId}.`);
      }
      const observed = await observeFollowingContinuation(runId);
      if (!observed) {
        return { phase: 'Admitted', admittedAt };
      }
      return toProviderObservation<TOutput>(observed);
    },

    async result(options?: ApplicationWorkflowResultOptions): Promise<TOutput> {
      const pollIntervalMs = Math.max(10, options?.pollIntervalMs ?? defaultPollIntervalMs);
      const deadline = options?.timeoutMs !== undefined ? Date.now() + options.timeoutMs : undefined;
      for (;;) {
        if (options?.signal?.aborted) {
          throw new ApplicationWorkflowObservationError('aborted', runId, `Workflow result wait aborted for ${runId}.`);
        }
        let observed: RivetWorkflowObservationRecord | undefined;
        try {
          observed = await observeFollowingContinuation(runId);
        } catch (cause) {
          const code = cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
          const status = cause && typeof cause === 'object' ? Reflect.get(cause, 'statusCode') : undefined;
          if ((code === 'request_timeout' || code === 'request_outcome_unknown' || status === 504) && (deadline === undefined || Date.now() < deadline)) {
            await sleepAbortable(pollIntervalMs, options?.signal);
            continue;
          }
          throw cause;
        }
        if (observed) {
          if (observed.phase === 'Succeeded') {
            return JSON.parse(JSON.stringify(observed.result ?? {}));
          }
          if (observed.phase === 'Cancelled') {
            throw new ApplicationWorkflowObservationError('cancelled', runId, `Workflow run ${runId} was cancelled.`);
          }
          if (observed.phase === 'Failed' || observed.phase === 'TimedOut') {
            if (observed.durableError) {
              throw new ApplicationDurableError(
                observed.durableError.name,
                observed.durableError.payload,
                observed.durableError.message,
              );
            }
            throw new ApplicationWorkflowObservationError(
              observed.phase === 'TimedOut' ? 'timeout' : 'failed',
              runId,
              observed.error?.message ?? `Workflow run ${runId} failed.`,
            );
          }
        }
        if (deadline !== undefined && Date.now() >= deadline) {
          throw new ApplicationWorkflowObservationError('timeout', runId, `Timed out waiting for workflow run ${runId}.`);
        }
        await sleepAbortable(pollIntervalMs, options?.signal);
      }
    },

    async cancel(options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>): Promise<void> {
      if (options?.signal?.aborted) {
        throw new ApplicationWorkflowObservationError('aborted', runId, `Workflow cancellation aborted for ${runId}.`);
      }
      const { client, pool } = resolveTarget(contract);
      let observed: RivetWorkflowObservationRecord | undefined;
      try {
        observed = await observeFollowingContinuation(runId);
      } catch {
        // Still attempt direct cancellation of the original run even when
        // following continuations fails due to a transient engine error.
      }
      if (
        observed
        && (observed.phase === 'Succeeded'
          || observed.phase === 'Failed'
          || observed.phase === 'Cancelled'
          || observed.phase === 'TimedOut')
      ) {
        return;
      }
      const cancelActor = async (targetRunId: string): Promise<void> => {
        const shard = parseWorkflowShardRunId(targetRunId);
        try {
          if (shard) {
            await resolveAndCallExistingActor(
              client.applicationWorkflowShard,
              formatWorkflowShardActorKey(pool, shard.shardIndex),
              (actor) => actor.cancel(targetRunId),
            );
          } else {
            await resolveAndCallExistingActor(
              client.applicationWorkflowRun,
              boundRivetActorKey([contract, targetRunId]),
              (actor) => actor.cancel(),
            );
          }
        } catch (cause) {
          if (isRivetActorNotFoundError(cause)) return;
          throw cause;
        }
      };
      await cancelActor(runId);
      if (observed && observed.runId !== runId) {
        await cancelActor(observed.runId);
      }
    },

    async __cancelReference(supersededRunId: string, options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>): Promise<void> {
      if (options?.signal?.aborted) {
        throw new ApplicationWorkflowObservationError('aborted', supersededRunId, `Workflow cancellation aborted for ${supersededRunId}.`);
      }
      const normalizedRunId = requiredRunId(supersededRunId);
      const { client, pool } = resolveTarget(contract);
      const shard = parseWorkflowShardRunId(normalizedRunId);
      try {
        if (shard) {
          await resolveAndCallExistingActor(
            client.applicationWorkflowShard,
            formatWorkflowShardActorKey(pool, shard.shardIndex),
            (actor) => actor.cancel(normalizedRunId),
          );
        } else {
          await resolveAndCallExistingActor(
            client.applicationWorkflowRun,
            boundRivetActorKey([contract, normalizedRunId]),
            (actor) => actor.cancel(),
          );
        }
      } catch (cause) {
        if (isRivetActorNotFoundError(cause)) return;
        throw cause;
      }
    },
  };
}

function requiredRunId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized !== value) {
    throw new Error('Workflow attachment requires a retained provider run ID.');
  }
  return normalized;
}

function requiredAdmittedAt(value: string): string {
  const timestamp = new Date(value);
  if (!value || Number.isNaN(timestamp.getTime())) {
    throw new Error('Workflow attachment requires a valid admittedAt timestamp.');
  }
  return timestamp.toISOString();
}

function sleepAbortable(durationMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApplicationWorkflowObservationError('aborted', 'wait', 'Wait aborted.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, durationMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ApplicationWorkflowObservationError('aborted', 'wait', 'Wait aborted.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type RivetWorkflowAdmissionRunState = 'active' | 'terminal' | 'missing';
export type RivetWorkflowAdmissionDeleteResult = 'deleted' | 'absent' | 'conflict';

export interface RivetWorkflowAdmissionLeaseRecord {
  readonly metadata?: {
    readonly name?: string;
    readonly uid?: string;
    readonly resourceVersion?: string;
    readonly annotations?: Readonly<Record<string, string>>;
  };
}

export interface CompactRivetWorkflowAdmissionPageOptions {
  readonly nowMs: number;
  readonly replayWindowSeconds: number;
  readonly cleanupBatchSize: number;
  readonly cursor?: string;
  listPage(input: {
    readonly cursor?: string;
    readonly limit: number;
  }): Promise<{ readonly items: readonly RivetWorkflowAdmissionLeaseRecord[]; readonly nextCursor?: string }>;
  runState(providerRunId: string, contract: string): Promise<RivetWorkflowAdmissionRunState>;
  deleteLease(input: {
    readonly name: string;
    readonly uid: string;
    readonly resourceVersion: string;
  }): Promise<RivetWorkflowAdmissionDeleteResult>;
}

export interface CompactRivetWorkflowAdmissionPageResult {
  readonly inspected: number;
  readonly deleted: number;
  readonly nextCursor?: string;
}

/**
 * Inspect one bounded page and remove only terminal workflow admission Leases
 * older than the declared replay window. UID-fenced deletion makes concurrent
 * replicas safe.
 */
export async function compactRivetWorkflowAdmissionPage(
  options: CompactRivetWorkflowAdmissionPageOptions,
): Promise<CompactRivetWorkflowAdmissionPageResult> {
  if (!Number.isFinite(options.nowMs)) throw new Error('Workflow admission cleanup requires a finite clock value.');
  if (!Number.isSafeInteger(options.replayWindowSeconds) || options.replayWindowSeconds < 60) {
    throw new Error('Workflow admission cleanup replayWindowSeconds must be a safe integer of at least 60 seconds.');
  }
  if (!Number.isSafeInteger(options.cleanupBatchSize) || options.cleanupBatchSize < 1 || options.cleanupBatchSize > 10_000) {
    throw new Error('Workflow admission cleanup batch size must be a safe integer between 1 and 10000.');
  }
  const page = await options.listPage({
    ...(options.cursor ? { cursor: options.cursor } : {}),
    limit: options.cleanupBatchSize,
  });
  let deleted = 0;
  for (const lease of page.items) {
    const annotations = lease.metadata?.annotations ?? {};
    const admittedAt = Date.parse(annotations['archimancy.com/admitted-at'] ?? '');
    const providerRunId = annotations['archimancy.com/provider-run-id'];
    const contract = annotations['archimancy.com/workflow-contract'];
    const name = lease.metadata?.name;
    const uid = lease.metadata?.uid;
    const resourceVersion = lease.metadata?.resourceVersion;
    if (
      annotations['archimancy.com/admission-state'] !== 'admitted'
      || !providerRunId
      || !contract
      || !name
      || !uid
      || !resourceVersion
      || !Number.isFinite(admittedAt)
      || options.nowMs - admittedAt < options.replayWindowSeconds * 1_000
    ) continue;
    const state = await options.runState(providerRunId, contract);
    if (state !== 'terminal' && state !== 'missing') continue;
    const result = await options.deleteLease({ name, uid, resourceVersion });
    if (result === 'deleted' || result === 'absent') deleted += 1;
  }
  return {
    inspected: page.items.length,
    deleted,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
  };
}

/** Default interval (5 minutes) for periodic durable workflow schedule rehydration sweeps. */
export const defaultRivetWorkflowScheduleWatchdogIntervalMs = 5 * 60_000;
/** Default maximum concurrency for durable workflow schedule rehydration sweeps. */
export const defaultRivetWorkflowScheduleWatchdogConcurrency = 4;

export interface RivetWorkflowScheduleWatchdogOptions {
  /** Async sweep invoked periodically to re-poke durable workflow schedule actors. */
  readonly sweep: () => Promise<unknown>;
  /** Delay in ms between completed sweeps (`0` disables the watchdog; default 5 minutes). */
  readonly intervalMs?: number;
  /** Error observer invoked when a sweep throws; defaults to structured JSON stderr logging. */
  readonly onError?: (error: unknown) => void;
}

export interface RivetWorkflowScheduleWatchdogHandle {
  /** Stops the watchdog and clears any pending timer so no further sweeps start. */
  stop(): void;
  /** True while a sweep invocation is currently in flight. */
  readonly running: boolean;
}

/**
 * Periodically re-invokes durable workflow schedule rehydration so any
 * `applicationWorkflowSchedule` actor that hit `LostActorIndexKey` after
 * repeated alarm start failures is woken again without a pod restart.
 *
 * Uses non-overlapping `.unref()`'d `setTimeout` chaining so slow sweeps
 * never stack, and catches sweep failures so transient errors never crash
 * the worker.
 */
export function startRivetWorkflowScheduleWatchdog(
  options: RivetWorkflowScheduleWatchdogOptions,
): RivetWorkflowScheduleWatchdogHandle {
  const intervalMs = options.intervalMs ?? defaultRivetWorkflowScheduleWatchdogIntervalMs;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) {
    throw new Error(`Rivet workflow schedule watchdog intervalMs must be a non-negative integer; got ${String(options.intervalMs)}.`);
  }
  const onError = options.onError ?? ((error: unknown) => {
    try {
      process.stderr.write(`${JSON.stringify({
        event: 'archimancy-workflow-schedule-watchdog-sweep-failed',
        error: error instanceof Error ? error.message : String(error),
      })}\n`);
    } catch {
      // Best-effort diagnostics.
    }
  });
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const scheduleNext = (): void => {
    if (stopped || intervalMs === 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped || running) return;
      running = true;
      void (async () => {
        try {
          await options.sweep();
        } catch (error) {
          onError(error);
        } finally {
          running = false;
          scheduleNext();
        }
      })();
    }, intervalMs);
    timer.unref?.();
  };

  scheduleNext();

  return {
    stop() {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    get running() {
      return running;
    },
  };
}
