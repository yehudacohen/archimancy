// typecast-file-boundary: Rivet schedule instance actors serialize inputs/results across the portable schedule runtime boundary.
import { runApplicationEventLoopWork } from '@archimancy/archimancy/event-loop-health-probe';
import {
  type ApplicationScheduleExecutableHandle,
  executeApplicationScheduleAdmission,
} from '@archimancy/archimancy/schedule-execution-runtime';
import {
  type ApplicationScheduleAdmission,
  type ApplicationScheduleAdmissionRunner,
  type ApplicationScheduleConvergenceResult,
  type ApplicationScheduleDefinitionContract,
  type ApplicationScheduleHandle,
  type ApplicationScheduleHandler,
  type ApplicationScheduleInstance,
  type ApplicationScheduleManagementReceipt,
  type ApplicationScheduleOccurrenceReceipt,
  type ApplicationScheduleRuntime,
  type ApplicationScheduleStateAuthority,
  applicationScheduleImmediateInvocationAdmission,
  applicationScheduleOccurrenceId,
  applicationScheduleProjectedDesiredState,
} from '@archimancy/archimancy/schedule-provider-runtime';
import {
  applicationScheduleDesiredStateDigest,
} from '@archimancy/archimancy/schedule-state-runtime';
import type { ApplicationCapabilityReadiness } from '@archimancy/archimancy/actor-runtime';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { boundRivetActorKey } from './actor-key.js';
import { directActorCacheKey, invokeDirectActor } from './direct-actor-handle.js';
import { attachRivetEngine, rivetCapabilityFailure } from './engine-attachment.js';
import {
  acquireRivetHost,
  type RivetClient,
  type RivetEngineConnection,
  type RivetHostOptions,
} from './host.js';
import type {
  RivetScheduleCadence,
  RivetScheduleInstanceFireDelivery,
  RivetScheduleInstanceReconcileRequest,
  RivetScheduleInstanceReconcileResult,
  RivetScheduleInstanceRemoveRequest,
  RivetScheduleInstanceRemoveResult,
  RivetScheduleInstanceSnapshot,
} from './schedule-instance-actor.js';

export {
  computeNextScheduleFireAtMs,
  nextCronTimestampMsInTimezone,
  parseRivetScheduleDurationMs,
  rivetApplicationScheduleProtocol,
  validateRivetScheduleTimezone,
} from './schedule-instance-actor.js';
export type {
  RivetScheduleCadence,
  RivetScheduleInstanceFireDelivery,
  RivetScheduleInstanceFireDispatch,
  RivetScheduleInstanceReconcileRequest,
  RivetScheduleInstanceReconcileResult,
  RivetScheduleInstanceRemoveRequest,
  RivetScheduleInstanceRemoveResult,
  RivetScheduleInstanceSnapshot,
} from './schedule-instance-actor.js';

export const defaultRivetSchedulerPool = 'schedules';

export interface RivetScheduleActorHandle {
  reconcile(request: RivetScheduleInstanceReconcileRequest): Promise<RivetScheduleInstanceReconcileResult>;
  remove(request: RivetScheduleInstanceRemoveRequest): Promise<RivetScheduleInstanceRemoveResult>;
  snapshot(): Promise<RivetScheduleInstanceSnapshot | undefined>;
}

export interface RivetScheduleActorClient {
  readonly applicationScheduleInstance: {
    getOrCreate(key: readonly [string, string, string, string]): RivetScheduleActorHandle;
  };
}

export type RivetApplicationScheduleOccurrenceExecutor = (options: {
  readonly handle: ApplicationScheduleExecutableHandle<object, unknown>;
  readonly admission: ApplicationScheduleAdmission;
  readonly signal?: AbortSignal;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
}) => Promise<ApplicationScheduleOccurrenceReceipt>;

export interface RivetApplicationScheduleRuntimeBaseOptions {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly schedulerNodeId: string;
  readonly stateAuthority: ApplicationScheduleStateAuthority;
  /** When true, `close()` also closes `stateAuthority`. Defaults to false. */
  readonly ownsStateAuthority?: boolean;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
  /**
   * Complete set of active schedule definition IDs owned by this application
   * across all configured schedulers. Startup recovery retires persisted
   * definitions absent from this set while leaving definitions owned by sibling
   * schedulers untouched.
   */
  readonly knownDefinitionIds?: readonly string[];
  /** Occurrence execution seam; production supplies PostgreSQL occurrence authority. */
  readonly occurrenceExecutor?: RivetApplicationScheduleOccurrenceExecutor;
  /** Clock seam for deterministic testing; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Retry backoff seam for deterministic testing. */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Per-attempt execution deadline in milliseconds before aborting the
   * attempt's `AbortSignal` (defaults to 180_000ms; occurrence dispatch runs
   * detached from the Rivet `fire` action so slow HTTP polls never hit
   * `action_timed_out`). Set `0` to disable.
   */
  readonly attemptTimeoutMs?: number;
  /**
   * Periodic self-healing watchdog interval in milliseconds (defaults to
   * 120_000ms = 2 minutes). Re-reconciles active schedules so any actor whose
   * Rivet alarm was dropped by an engine restart or sleep timeout is woken and
   * re-armed automatically. Set `0` to disable.
   */
  readonly watchdogIntervalMs?: number;
  /**
   * Bounded concurrency used when recovering persisted schedule records and
   * registering fixed schedules on startup, watchdog sweeps, and deferred
   * convergence (defaults to `8`). Must be a positive safe integer.
   */
  readonly recoveryConcurrency?: number;
}

export interface RivetApplicationScheduleRuntimeOptions extends RivetApplicationScheduleRuntimeBaseOptions {
  readonly connection: RivetEngineConnection;
  readonly host?: RivetHostOptions;
  /** Background engine attachment backoff and admission wait; tests shorten them. */
  readonly attachment?: { readonly initialDelayMs?: number; readonly maxDelayMs?: number; readonly admissionWaitMs?: number };
}

export interface RivetApplicationScheduleRuntime extends ApplicationScheduleRuntime {
  /** Whether this workload has joined the engine and recovered its schedules; the provider test seam is always ready. */
  readiness?(): ApplicationCapabilityReadiness;
  registerFixed(
    handle: ApplicationScheduleHandle<object, unknown>,
  ): Promise<ApplicationScheduleConvergenceResult>;
  recover(): Promise<readonly ApplicationScheduleConvergenceResult[]>;
  dispatchDelivery(delivery: RivetScheduleInstanceFireDelivery): Promise<ApplicationScheduleOccurrenceReceipt>;
  close(): Promise<void>;
}

/**
 * Joins a Rivet Engine on the dedicated `'schedules'` pool, recovers canonical
 * schedule desired state into hibernating `applicationScheduleInstance` actors,
 * and routes fired alarms through the application's schedule admission surface.
 *
 * The runtime is returned at once; joining and recovery run in the background
 * and retry with backoff until they succeed. Until then, management calls are
 * refused with a typed retryable `ApplicationCapabilityUnavailableError` and
 * immediate invocations (which need no engine) still run. Canonical schedule
 * state stays in the state authority, so nothing is lost while the engine is away.
 */
export async function createRivetApplicationScheduleRuntime(
  options: RivetApplicationScheduleRuntimeOptions,
  handles: readonly ApplicationScheduleHandle<object, unknown>[],
): Promise<RivetApplicationScheduleRuntime> {
  const connection: RivetEngineConnection = {
    endpoint: options.connection.endpoint,
    ...(options.connection.namespace ? { namespace: options.connection.namespace } : {}),
    ...(options.connection.token ? { token: options.connection.token } : {}),
    pool: options.connection.pool ?? defaultRivetSchedulerPool,
  };
  const now = options.now ?? (() => Date.now());
  // Each attempt builds its runtime on a borrowed state authority; this facade owns and closes it.
  const attemptOptions: RivetApplicationScheduleRuntimeBaseOptions = { ...options, ownsStateAuthority: false };
  const attachment = attachRivetEngine<RivetApplicationScheduleRuntime>({
    capability: 'schedules',
    ...(options.attachment ?? {}),
    attach: async () => {
      const lease = await acquireRivetHost(connection, 'schedules', options.host);
      let unhandle: (() => void) | undefined;
      let released = false;
      const releaseLease = async () => {
        if (released) return;
        released = true;
        try {
          await lease.release();
        } finally {
          unhandle?.();
          unhandle = undefined;
        }
      };
      try {
        return await createRivetApplicationScheduleRuntimeFromClient(
          rivetClientAdapter(lease.client),
          attemptOptions,
          handles,
          {
            attachHandler(handler) {
              unhandle = lease.handleSchedules(handler);
            },
            onClose: releaseLease,
          },
        );
      } catch (error) {
        await releaseLease().catch(() => undefined);
        throw error;
      }
    },
    release: (runtime) => runtime.close(),
  });
  const attached = () => attachment.require();
  const unavailable = (cause: unknown): never => rivetCapabilityFailure('schedules', cause);
  let closed = false;
  return {
    readiness: () => attachment.readiness(),
    invoke: (request) => invokeRivetScheduleImmediately(options, now, request),
    reconcile: async (request) => (await attached()).reconcile(request).catch(unavailable),
    remove: async (...args) => (await attached()).remove(...args).catch(unavailable),
    registerFixed: async (handle) => (await attached()).registerFixed(handle).catch(unavailable),
    recover: async () => (await attached()).recover().catch(unavailable),
    dispatchDelivery: async (delivery) => (await attached()).dispatchDelivery(delivery),
    async close() {
      if (closed) return;
      closed = true;
      try {
        await attachment.close();
      } finally {
        if (options.ownsStateAuthority === true) await options.stateAuthority.close?.();
      }
    },
  };
}

/** Provider test seam; application code selects Rivet through `Scheduler.rivet()`. */
export async function createRivetApplicationScheduleRuntimeFromClient(
  client: RivetScheduleActorClient,
  options: RivetApplicationScheduleRuntimeBaseOptions,
  handles: readonly ApplicationScheduleHandle<object, unknown>[],
  lifecycle?: {
    readonly attachHandler?: (handler: (delivery: RivetScheduleInstanceFireDelivery) => Promise<void>) => void;
    readonly onClose?: () => Promise<void>;
  },
): Promise<RivetApplicationScheduleRuntime> {
  required(options.applicationId, 'Rivet Scheduler applicationId');
  required(options.environmentId, 'Rivet Scheduler environmentId');
  required(options.schedulerNodeId, 'Rivet Scheduler provider identity');
  const byDefinition = new Map(handles.map((handle) => [handle.definition.id, handle]));
  if (byDefinition.size !== handles.length) {
    throw new Error(`Rivet Scheduler ${options.schedulerNodeId} contains duplicate schedule definitions.`);
  }
  const knownDefinitions = new Set(options.knownDefinitionIds ?? [...byDefinition.keys()]);
  for (const id of byDefinition.keys()) knownDefinitions.add(id);

  const stateAuthority = options.stateAuthority;
  const ownsStateAuthority = options.ownsStateAuthority === true;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let closed = false;
  let deferredTimer: ReturnType<typeof setTimeout> | undefined;
  let deferredResolve: (() => void) | undefined;
  let deferredRunning = false;
  let deferredNeedsRecover = false;
  let watchdogTimer: ReturnType<typeof setInterval> | undefined;
  let watchdogRunning = false;
  const deferredFixedHandles = new Map<string, ApplicationScheduleHandle<object, unknown>>();
  const inFlightInstances = new Map<string, { readonly execution: Promise<void>; readonly controller: AbortController }>();

  const waitDeferred = async (ms: number): Promise<void> => {
    if (closed) return;
    if (options.sleep) {
      await options.sleep(ms);
      return;
    }
    await new Promise<void>((resolve) => {
      deferredResolve = resolve;
      deferredTimer = setTimeout(() => {
        deferredTimer = undefined;
        deferredResolve = undefined;
        resolve();
      }, ms);
      deferredTimer.unref?.();
    });
  };

  const retryTransientActorOp = async <T>(op: () => Promise<T>): Promise<T> => {
    const backoffsMs = [50, 150] as const;
    let attempt = 0;
    while (true) {
      try {
        return await op();
      } catch (error) {
        if (closed || attempt >= backoffsMs.length || !isTransientScheduleActorError(error)) {
          throw error;
        }
        const delayMs = backoffsMs[attempt] ?? 150;
        attempt += 1;
        await sleep(delayMs);
      }
    }
  };

  const actorKey = (definitionId: string, instanceId: string): readonly [string, string, string, string] => [
    options.applicationId,
    options.environmentId,
    definitionId,
    instanceId,
  ];

  const executeOccurrence: RivetApplicationScheduleOccurrenceExecutor = options.occurrenceExecutor
    ?? (async ({ handle, admission, signal, admissionRunner }) =>
      executeApplicationScheduleAdmission(handle, admission, signal, admissionRunner));

  const dispatchDelivery = async (
    delivery: RivetScheduleInstanceFireDelivery,
    deliverySignal?: AbortSignal,
  ): Promise<ApplicationScheduleOccurrenceReceipt> => {
    const handle = byDefinition.get(delivery.definitionId);
    if (!handle) {
      throw new Error(
        `Rivet Scheduler ${options.schedulerNodeId} received delivery for unknown definition ${delivery.definitionId}.`,
      );
    }
    const scheduledAtMs = Date.parse(delivery.scheduledAt);
    if (!Number.isFinite(scheduledAtMs)) {
      throw new Error(`Rivet Scheduler received invalid scheduledAt ${JSON.stringify(delivery.scheduledAt)}.`);
    }
    const maxRunAgeMs = handle.definition.maxRunAgeSeconds !== undefined
      ? handle.definition.maxRunAgeSeconds * 1_000
      : undefined;
    const initialNowMs = now();
    if (maxRunAgeMs !== undefined && initialNowMs - scheduledAtMs > maxRunAgeMs) {
      const occurrenceId = applicationScheduleOccurrenceId({
        applicationId: options.applicationId,
        environmentId: options.environmentId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: new Date(scheduledAtMs).toISOString(),
        schedulerExecutionId: delivery.schedulerExecutionId,
      });
      process.stderr.write(`${JSON.stringify({
        event: 'archimancy-schedule-delivery-expired',
        state: 'expired',
        schedulerNodeId: options.schedulerNodeId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        occurrenceId,
        scheduledAt: delivery.scheduledAt,
        observedAt: new Date(initialNowMs).toISOString(),
        maxRunAgeMs,
      })}\n`);
      return {
        occurrenceId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: new Date(scheduledAtMs).toISOString(),
        state: 'skipped',
        attempts: 0,
      };
    }
    const maxAttempts = Math.max(1, handle.definition.retry.maxAttempts);
    const maxAgeMs = maxRunAgeMs !== undefined
      ? Math.min(handle.definition.retry.maximumAgeSeconds * 1_000, maxRunAgeMs)
      : handle.definition.retry.maximumAgeSeconds * 1_000;
    const attemptTimeoutMs = options.attemptTimeoutMs ?? 180_000;
    let lastReceipt: ApplicationScheduleOccurrenceReceipt | undefined;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (deliverySignal?.aborted) {
        break;
      }
      const admittedAtMs = Math.max(now(), scheduledAtMs);
      const admission: ApplicationScheduleAdmission = {
        schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
        applicationId: options.applicationId,
        environmentId: options.environmentId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        input: delivery.input,
        scheduledAt: new Date(scheduledAtMs).toISOString(),
        admittedAt: new Date(admittedAtMs).toISOString(),
        attempt,
        schedulerExecutionId: delivery.schedulerExecutionId,
      };
      const attemptController = new AbortController();
      const onDeliveryAbort = () => {
        attemptController.abort(deliverySignal?.reason ?? new Error(
          `Rivet schedule ${delivery.definitionId}/${delivery.instanceId} superseded by newer occurrence.`,
        ));
      };
      if (deliverySignal) {
        if (deliverySignal.aborted) {
          onDeliveryAbort();
        } else {
          deliverySignal.addEventListener('abort', onDeliveryAbort, { once: true });
        }
      }
      const attemptTimer = attemptTimeoutMs > 0
        ? setTimeout(() => {
            attemptController.abort(new Error(
              `Rivet schedule ${delivery.definitionId}/${delivery.instanceId} attempt ${attempt} exceeded ${attemptTimeoutMs}ms.`,
            ));
          }, attemptTimeoutMs)
        : undefined;
      attemptTimer?.unref?.();
      try {
        const receipt = await executeOccurrence({
          handle,
          admission,
          signal: attemptController.signal,
          ...(options.admissionRunner ? { admissionRunner: options.admissionRunner } : {}),
        });
        lastReceipt = receipt;
        if (receipt.state === 'succeeded' || receipt.state === 'skipped') {
          return receipt;
        }
        lastError = new Error(
          `Rivet schedule ${delivery.definitionId}/${delivery.instanceId} failed: ${receipt.error?.message ?? 'unknown failure'}`,
        );
        if (deliverySignal?.aborted || isNonRetryableScheduleBudgetFailure(receipt.error)) {
          break;
        }
      } catch (error) {
        lastError = error;
        if (deliverySignal?.aborted || isNonRetryableScheduleBudgetFailure(error)) {
          break;
        }
      } finally {
        if (attemptTimer !== undefined) clearTimeout(attemptTimer);
        if (deliverySignal) deliverySignal.removeEventListener('abort', onDeliveryAbort);
      }
      if (closed || deliverySignal?.aborted || attempt >= maxAttempts) break;
      const elapsedMs = now() - scheduledAtMs;
      if (elapsedMs >= maxAgeMs) break;
      const delayMs = Math.min(1_000 * 2 ** (attempt - 1), 30_000, Math.max(1, maxAgeMs - elapsedMs));
      await sleep(delayMs);
    }

    if (lastReceipt) return lastReceipt;
    if (deliverySignal?.aborted) {
      return {
        occurrenceId: applicationScheduleOccurrenceId({
          applicationId: options.applicationId,
          environmentId: options.environmentId,
          definitionId: delivery.definitionId,
          instanceId: delivery.instanceId,
          scheduledAt: new Date(scheduledAtMs).toISOString(),
          schedulerExecutionId: delivery.schedulerExecutionId,
        }),
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: new Date(scheduledAtMs).toISOString(),
        state: 'skipped',
        attempts: 0,
      };
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Rivet schedule ${delivery.definitionId}/${delivery.instanceId} delivery failed.`);
  };

  lifecycle?.attachHandler?.(async (delivery) => {
    const handle = byDefinition.get(delivery.definitionId);
    const overlapKey = `${delivery.definitionId}\0${delivery.instanceId}`;
    const existing = inFlightInstances.get(overlapKey);
    if (handle?.definition.overlap === 'skip' && existing) {
      process.stderr.write(`${JSON.stringify({
        event: 'archimancy-schedule-delivery-overlap-skipped',
        schedulerNodeId: options.schedulerNodeId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: delivery.scheduledAt,
      })}\n`);
      return;
    }
    if (handle?.definition.overlap === 'cancel-previous' && existing) {
      existing.controller.abort(new Error(
        `Rivet schedule ${delivery.definitionId}/${delivery.instanceId} superseded by occurrence at ${delivery.scheduledAt}.`,
      ));
      process.stderr.write(`${JSON.stringify({
        event: 'archimancy-schedule-delivery-overlap-cancelled-previous',
        schedulerNodeId: options.schedulerNodeId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: delivery.scheduledAt,
      })}\n`);
    }
    const deliveryController = new AbortController();
    const execution = (async () => {
      const receipt = await runApplicationEventLoopWork(
        `schedule ${delivery.definitionId}`,
        () => dispatchDelivery(delivery, deliveryController.signal),
      );
      if (receipt.state === 'failed' && !deliveryController.signal.aborted) {
        throw new Error(
          `Rivet schedule ${delivery.definitionId}/${delivery.instanceId} failed: ${receipt.error?.message ?? 'unknown failure'}`,
        );
      }
    })();
    const entry = { execution, controller: deliveryController };
    inFlightInstances.set(overlapKey, entry);
    try {
      await execution;
    } finally {
      if (inFlightInstances.get(overlapKey) === entry) {
        inFlightInstances.delete(overlapKey);
      }
    }
  });

  const project = async (request: {
    readonly definition: ApplicationScheduleDefinitionContract<object>;
    readonly instance: ApplicationScheduleInstance<object>;
    readonly management?: ApplicationScheduleManagementReceipt;
  }): Promise<'created' | 'updated' | 'unchanged' | 'stale'> => {
    const cadence = scheduleCadence(request.definition, request.instance);
    const timezone = request.instance.timezone ?? request.definition.timezone ?? 'UTC';
    const actorHandle = client.applicationScheduleInstance.getOrCreate(
      actorKey(request.definition.id, request.instance.id),
    );
    const result = await actorHandle.reconcile({
      applicationId: options.applicationId,
      environmentId: options.environmentId,
      definitionId: request.definition.id,
      instanceId: request.instance.id,
      cadence,
      timezone,
      misfires: request.definition.misfires,
      maximumLatenessSeconds: request.definition.maximumLatenessSeconds,
      ...(request.definition.maximumCatchUp !== undefined
        ? { maxCatchupCount: request.definition.maximumCatchUp }
        : {}),
      revision: request.instance.revision,
      ...(request.instance.fencingRevision !== undefined
        ? { fencingRevision: request.instance.fencingRevision }
        : {}),
      enabled: request.instance.enabled !== false,
      input: request.instance.input ?? {},
      nowMs: now(),
    });
    return result.state;
  };

  const removeProjected = async (
    definitionId: string,
    instanceId: string,
    revision: string,
    fencingRevision?: number,
  ): Promise<boolean> => {
    const actorHandle = client.applicationScheduleInstance.getOrCreate(
      actorKey(definitionId, instanceId),
    );
    const result = await actorHandle.remove({
      applicationId: options.applicationId,
      environmentId: options.environmentId,
      definitionId,
      instanceId,
      revision,
      ...(fencingRevision !== undefined ? { fencingRevision } : {}),
      nowMs: now(),
    });
    return result.removed;
  };

  const recoverSingleRecord = async (
    record: Awaited<ReturnType<ApplicationScheduleStateAuthority['recoveryCandidates']>>[number],
  ): Promise<ApplicationScheduleConvergenceResult | undefined> => {
    if (record.state === 'active') {
      if (!byDefinition.has(record.definitionId)) {
        if (knownDefinitions.has(record.definitionId)) {
          // Belongs to a sibling scheduler in the same application.
          return undefined;
        }
        const retired = await stateAuthority.remove(record.definitionId, record.instanceId);
        if (retired.state === 'stale') return undefined;
        const removed = await removeProjected(
          record.definitionId,
          record.instanceId,
          retired.revision,
          retired.fencingRevision,
        );
        if (!await stateAuthority.markProjected(
          record.definitionId,
          record.instanceId,
          retired.revision,
          'removed',
        )) {
          throw new Error(`Schedule ${record.definitionId}:${record.instanceId} retirement changed during Rivet recovery.`);
        }
        return {
          definitionId: record.definitionId,
          instanceId: record.instanceId,
          revision: retired.revision,
          state: removed || retired.state === 'removed' ? 'removed' : 'unchanged',
          ...(record.management ? { management: record.management } : {}),
        };
      }
      const desired = applicationScheduleProjectedDesiredState(record);
      const projected = await project(desired);
      if (!await stateAuthority.markProjected(
        record.definitionId,
        record.instanceId,
        record.revision,
        'active',
      )) {
        throw new Error(`Schedule ${record.definitionId}:${record.instanceId} changed during Rivet recovery.`);
      }
      return {
        definitionId: record.definitionId,
        instanceId: record.instanceId,
        revision: record.revision,
        state: projected === 'stale' ? 'unchanged' : projected,
        ...(record.management ? { management: record.management } : {}),
      };
    }
    if (!byDefinition.has(record.definitionId) && knownDefinitions.has(record.definitionId)) {
      return undefined;
    }
    const removed = await removeProjected(
      record.definitionId,
      record.instanceId,
      record.revision,
      record.fencingRevision,
    );
    if (!await stateAuthority.markProjected(
      record.definitionId,
      record.instanceId,
      record.revision,
      'removed',
    )) {
      throw new Error(`Schedule ${record.definitionId}:${record.instanceId} changed during Rivet recovery.`);
    }
    return {
      definitionId: record.definitionId,
      instanceId: record.instanceId,
      revision: record.revision,
      state: removed ? 'removed' : 'unchanged',
      ...(record.management ? { management: record.management } : {}),
    };
  };

  const defaultRecoveryConcurrency = 8;
  const recoveryConcurrency = options.recoveryConcurrency ?? defaultRecoveryConcurrency;
  if (!Number.isSafeInteger(recoveryConcurrency) || recoveryConcurrency < 1) {
    throw new Error(`Rivet Scheduler recoveryConcurrency must be a positive integer; got ${String(options.recoveryConcurrency)}.`);
  }

  const runBoundedScheduleWork = async <T>(
    items: readonly T[],
    fn: (item: T, index: number) => Promise<void>,
  ): Promise<void> => {
    if (items.length === 0) return;
    const workerCount = Math.min(recoveryConcurrency, items.length);
    let cursor = 0;
    async function worker(): Promise<void> {
      while (!closed && cursor < items.length) {
        const index = cursor;
        cursor += 1;
        const item = items[index];
        if (item === undefined) break;
        await fn(item, index);
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  };

  const recoverIsolated = async (): Promise<{
    readonly results: readonly ApplicationScheduleConvergenceResult[];
    readonly attempted: number;
    readonly failedCount: number;
    readonly firstFailure?: unknown;
    readonly anyTransientFailure: boolean;
  }> => {
    const candidates = await stateAuthority.recoveryCandidates();
    const resultSlots: (ApplicationScheduleConvergenceResult | undefined)[] = Array.from({ length: candidates.length });
    const failureSlots: { readonly error: unknown; readonly transient: boolean }[] = [];
    const hasFailure: boolean[] = Array.from({ length: candidates.length }, () => false);
    let attempted = 0;
    await runBoundedScheduleWork(candidates, async (record, index) => {
      attempted += 1;
      try {
        const result = await retryTransientActorOp(() => recoverSingleRecord(record));
        if (result) resultSlots[index] = result;
      } catch (error) {
        hasFailure[index] = true;
        failureSlots[index] = { error, transient: isTransientScheduleActorError(error) };
        process.stderr.write(`${JSON.stringify({
          event: 'archimancy-schedule-recovery-deferred',
          schedulerNodeId: options.schedulerNodeId,
          definitionId: record.definitionId,
          instanceId: record.instanceId,
          error: errorMessage(error),
        })}\n`);
      }
    });
    const results: ApplicationScheduleConvergenceResult[] = [];
    let failedCount = 0;
    let firstFailure: unknown;
    let anyTransientFailure = false;
    for (let index = 0; index < candidates.length; index += 1) {
      const result = resultSlots[index];
      if (result) results.push(result);
      if (hasFailure[index]) {
        const failure = failureSlots[index];
        failedCount += 1;
        if (firstFailure === undefined) firstFailure = failure?.error;
        if (failure?.transient) anyTransientFailure = true;
      }
    }
    return {
      results,
      attempted,
      failedCount,
      ...(firstFailure !== undefined ? { firstFailure } : {}),
      anyTransientFailure,
    };
  };

  const scheduleDeferredConvergence = (): void => {
    if (closed || deferredRunning) return;
    if (!deferredNeedsRecover && deferredFixedHandles.size === 0) return;
    deferredRunning = true;
    void (async () => {
      let delayMs = 1_000;
      try {
        while (!closed && (deferredNeedsRecover || deferredFixedHandles.size > 0)) {
          await waitDeferred(delayMs);
          if (closed) break;
          if (deferredNeedsRecover) {
            try {
              const recovered = await recoverIsolated();
              if (recovered.failedCount === 0) {
                deferredNeedsRecover = false;
              }
            } catch {
              // Keep deferredNeedsRecover true and retry on next backoff tick.
            }
          }
          await runBoundedScheduleWork([...deferredFixedHandles.entries()], async ([id, handle]) => {
            try {
              await retryTransientActorOp(() => runtime.registerFixed(handle));
              deferredFixedHandles.delete(id);
            } catch (error) {
              process.stderr.write(`${JSON.stringify({
                event: 'archimancy-schedule-register-deferred',
                schedulerNodeId: options.schedulerNodeId,
                definitionId: id,
                error: errorMessage(error),
              })}\n`);
            }
          });
          delayMs = Math.min(delayMs * 2, 30_000);
        }
      } finally {
        deferredRunning = false;
        if (!closed && (deferredNeedsRecover || deferredFixedHandles.size > 0)) {
          scheduleDeferredConvergence();
        }
      }
    })();
  };

  const runtime: RivetApplicationScheduleRuntime = {
    invoke: (request) => invokeRivetScheduleImmediately(options, now, request),

    async reconcile(request) {
      if (request.definition.configuration !== 'dynamic') {
        throw new Error(`Rivet Scheduler cannot reconcile a dynamic instance for fixed definition ${request.definition.id}.`);
      }
      const canonical = await stateAuthority.reconcile(request);
      if (canonical.state === 'stale') {
        return canonical;
      }
      const projected = await project({
        definition: request.definition as unknown as ApplicationScheduleDefinitionContract<object>,
        instance: request.instance as ApplicationScheduleInstance<object>,
        ...(request.management ? { management: request.management } : {}),
      });
      if (projected === 'stale') {
        return { ...canonical, state: 'stale' };
      }
      if (!await stateAuthority.markProjected(
        request.definition.id,
        request.instance.id,
        request.instance.revision,
        'active',
      )) {
        await runtime.recover();
        throw new Error(`Schedule ${request.definition.id}:${request.instance.id} changed during Rivet projection.`);
      }
      return {
        ...canonical,
        state: canonical.state === 'updated'
          ? 'updated'
          : projected === 'unchanged' ? canonical.state : projected,
      };
    },

    async remove(definitionId, instanceId, management, removeOptions) {
      const canonical = await stateAuthority.remove(definitionId, instanceId, management, removeOptions);
      if (canonical.state === 'stale') {
        return canonical;
      }
      const removed = await removeProjected(
        definitionId,
        instanceId,
        canonical.revision,
        canonical.fencingRevision ?? removeOptions?.fencingRevision,
      );
      if (!await stateAuthority.markProjected(definitionId, instanceId, canonical.revision, 'removed')) {
        await runtime.recover();
        throw new Error(`Schedule ${definitionId}:${instanceId} removal changed during Rivet projection.`);
      }
      return {
        ...canonical,
        state: removed || canonical.state === 'removed' ? 'removed' : 'unchanged',
      };
    },

    async registerFixed(handle) {
      if (handle.definition.configuration !== 'fixed') {
        throw new Error(`Schedule ${handle.definition.id} is not fixed.`);
      }
      const instance = fixedInstance(handle.definition);
      const canonical = await stateAuthority.reconcile({
        definition: handle.definition,
        instance,
      });
      const projected = await project({ definition: handle.definition, instance });
      if (!await stateAuthority.markProjected(
        handle.definition.id,
        instance.id,
        instance.revision,
        'active',
      )) {
        await runtime.recover();
        throw new Error(`Fixed schedule ${handle.definition.id} changed during Rivet projection.`);
      }
      return {
        ...canonical,
        state: projected === 'unchanged' || projected === 'stale' ? canonical.state : projected,
      };
    },

    async recover() {
      const recovered = await recoverIsolated();
      if (recovered.failedCount > 0) {
        if (recovered.results.length === 0 && !recovered.anyTransientFailure) {
          throw recovered.firstFailure;
        }
        deferredNeedsRecover = true;
        scheduleDeferredConvergence();
      }
      return recovered.results;
    },

    dispatchDelivery,

    async close() {
      if (closed) return;
      closed = true;
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = undefined;
      }
      if (deferredTimer) {
        clearTimeout(deferredTimer);
        deferredTimer = undefined;
      }
      if (deferredResolve) {
        const resolve = deferredResolve;
        deferredResolve = undefined;
        resolve();
      }
      await lifecycle?.onClose?.();
      if (ownsStateAuthority) await stateAuthority.close?.();
    },
  };

  const runWatchdogSweep = async (): Promise<void> => {
    if (closed || watchdogRunning) return;
    watchdogRunning = true;
    try {
      const recovered = await recoverIsolated();
      if (recovered.failedCount > 0 && recovered.anyTransientFailure) {
        deferredNeedsRecover = true;
        scheduleDeferredConvergence();
      }
      let anyFixedTransientFailed = false;
      const fixedHandles = handles.filter((handle) => handle.definition.configuration === 'fixed');
      await runBoundedScheduleWork(fixedHandles, async (handle) => {
        try {
          await retryTransientActorOp(() => runtime.registerFixed(handle));
          deferredFixedHandles.delete(handle.definition.id);
        } catch (error) {
          if (isTransientScheduleActorError(error)) {
            deferredFixedHandles.set(handle.definition.id, handle);
            anyFixedTransientFailed = true;
          } else {
            deferredFixedHandles.delete(handle.definition.id);
          }
          process.stderr.write(`${JSON.stringify({
            event: 'archimancy-schedule-watchdog-register-failed',
            schedulerNodeId: options.schedulerNodeId,
            definitionId: handle.definition.id,
            error: errorMessage(error),
          })}\n`);
        }
      });
      if (!closed && anyFixedTransientFailed) {
        scheduleDeferredConvergence();
      }
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: 'archimancy-schedule-watchdog-sweep-failed',
        schedulerNodeId: options.schedulerNodeId,
        error: errorMessage(error),
      })}\n`);
    } finally {
      watchdogRunning = false;
    }
  };

  const watchdogIntervalMs = options.watchdogIntervalMs ?? 120_000;
  const startWatchdog = (): void => {
    if (closed || watchdogIntervalMs <= 0 || watchdogTimer) return;
    watchdogTimer = setInterval(() => {
      void runWatchdogSweep();
    }, watchdogIntervalMs);
    watchdogTimer.unref?.();
  };

  try {
    let totalSucceeded = 0;
    let firstFailure: unknown;
    let anyTransientFailure = false;

    const recovered = await recoverIsolated();
    totalSucceeded += recovered.results.length;
    if (recovered.failedCount > 0) {
      firstFailure = recovered.firstFailure;
      anyTransientFailure = recovered.anyTransientFailure;
      deferredNeedsRecover = true;
    }

    const fixedStartupHandles = handles.filter((handle) => handle.definition.configuration === 'fixed');
    const startupFailures: { readonly error: unknown; readonly transient: boolean }[] = [];
    const startupHasFailure: boolean[] = Array.from({ length: fixedStartupHandles.length }, () => false);
    await runBoundedScheduleWork(fixedStartupHandles, async (handle, index) => {
      try {
        await retryTransientActorOp(() => runtime.registerFixed(handle));
        totalSucceeded += 1;
      } catch (error) {
        startupHasFailure[index] = true;
        startupFailures[index] = { error, transient: isTransientScheduleActorError(error) };
        deferredFixedHandles.set(handle.definition.id, handle);
        process.stderr.write(`${JSON.stringify({
          event: 'archimancy-schedule-register-deferred',
          schedulerNodeId: options.schedulerNodeId,
          definitionId: handle.definition.id,
          error: errorMessage(error),
        })}\n`);
      }
    });
    for (let index = 0; index < fixedStartupHandles.length; index += 1) {
      if (!startupHasFailure[index]) continue;
      const failure = startupFailures[index];
      if (firstFailure === undefined) firstFailure = failure?.error;
      if (failure?.transient) anyTransientFailure = true;
    }

    if (firstFailure !== undefined) {
      if (totalSucceeded === 0 && !anyTransientFailure) {
        throw firstFailure;
      }
      scheduleDeferredConvergence();
    }
    startWatchdog();
    return runtime;
  } catch (error) {
    try {
      await runtime.close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        `Rivet Scheduler ${options.schedulerNodeId} failed initialization and cleanup.`,
      );
    }
    throw error;
  }
}

/** An immediate invocation runs the handler under the caller's admission; it needs no engine. */
async function invokeRivetScheduleImmediately<TInput extends object, TResult>(
  options: RivetApplicationScheduleRuntimeBaseOptions,
  now: () => number,
  request: {
    readonly definition: ApplicationScheduleDefinitionContract<TInput>;
    readonly input: TInput;
    readonly handler: ApplicationScheduleHandler<TInput, TResult>;
    readonly callerAdmission: ApplicationAdmissionInvocationContextV1;
  },
): Promise<TResult> {
  const invokedAt = new Date(now()).toISOString();
  const occurrenceId = applicationScheduleOccurrenceId({
    applicationId: options.applicationId,
    environmentId: options.environmentId,
    definitionId: request.definition.id,
    instanceId: 'immediate',
    scheduledAt: invokedAt,
  });
  const admission = applicationScheduleImmediateInvocationAdmission({
    caller: request.callerAdmission,
    definitionId: request.definition.id,
    instanceId: 'immediate',
    occurrenceId,
    admittedAt: invokedAt,
    maximumAgeSeconds: request.definition.retry.maximumAgeSeconds,
  });
  const invoke = async () => request.handler(request.input, {
    definitionId: request.definition.id,
    instanceId: 'immediate',
    occurrenceId,
    scheduledAt: invokedAt,
    admittedAt: invokedAt,
    startedAt: invokedAt,
    attempt: 1,
    trigger: 'immediate',
    admission,
    signal: new AbortController().signal,
  });
  return options.admissionRunner
    ? options.admissionRunner.run(admission, invoke)
    : invoke();
}

function rivetClientAdapter(client: RivetClient): RivetScheduleActorClient {
  return {
    applicationScheduleInstance: {
      getOrCreate(key) {
        const boundKey = boundRivetActorKey(key);
        const cacheKey = directActorCacheKey('applicationScheduleInstance', boundKey);
        const call = <TResult>(
          invoke: (handle: ReturnType<RivetClient['applicationScheduleInstance']['getOrCreate']>) => Promise<TResult>,
        ): Promise<TResult> => invokeDirectActor({
          client,
          accessor: client.applicationScheduleInstance,
          key: boundKey,
          cacheKey,
          invoke,
        });
        return {
          reconcile: (request) => call((handle) => handle.reconcile(request)),
          remove: (request) => call((handle) => handle.remove(request)),
          snapshot: () => call((handle) => handle.snapshot()),
        };
      },
    },
  };
}

function scheduleCadence(
  definition: ApplicationScheduleDefinitionContract<object>,
  instance: ApplicationScheduleInstance<object>,
): RivetScheduleCadence {
  const at = instance.at ?? definition.at;
  if (at) return { kind: 'at', value: at instanceof Date ? at.toISOString() : at };
  const every = instance.every ?? definition.every;
  if (every) return { kind: 'every', value: every };
  const cron = instance.cron ?? definition.cron;
  if (cron) return { kind: 'cron', value: cron };
  throw new Error(`Rivet Scheduler ${definition.id}/${instance.id} requires one of at, every, or cron.`);
}

function fixedInstance(
  definition: ApplicationScheduleDefinitionContract<object>,
): ApplicationScheduleInstance<object> {
  const baseInstance: ApplicationScheduleInstance<object> = {
    id: 'fixed',
    revision: 'fixed',
    input: {},
    ...(definition.cron ? { cron: definition.cron } : {}),
    ...(definition.every ? { every: definition.every } : {}),
    ...(definition.at ? { at: definition.at, deleteAfterCompletion: true } : {}),
    timezone: definition.timezone,
    enabled: true,
  };
  return {
    ...baseInstance,
    // Derive the fixed revision from the full canonical desired state (using constant
    // placeholder revision: 'fixed') so changing non-cadence fields (retry, overlap,
    // misfires, limits, requirements) advances the revision instead of colliding on
    // the prior cadence-only hash in the state authority.
    revision: applicationScheduleDesiredStateDigest(definition, baseInstance),
  };
}

function required(value: string, label: string): string {
  if (!value.trim()) throw new Error(`${label} is required.`);
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Query budget exhaustion (`timeoutMs`, `maxRows`, `maxResultBytes`) already
 * consumed the full per-query budget; immediately retrying inside the same
 * scheduled occurrence stacks heavy scans on the schedule-control worker.
 */
function isNonRetryableScheduleBudgetFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = Reflect.get(error, 'name');
  const code = Reflect.get(error, 'code');
  return name === 'ApplicationQueryBudgetExceededError'
    || code === 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED';
}

const TRANSIENT_SCHEDULE_ACTOR_CODES = new Set([
  'actor.not_found',
  'pool.not_found',
  'service_unavailable',
  'connect_unavailable',
  'connect_overloaded',
  'no_responders',
  'overloaded',
  'actor_ready_timeout',
  'request_deadline_exceeded',
]);

const TRANSIENT_SCHEDULE_HTTP_STATUSES = new Set([502, 503, 504]);

function readScheduleErrorProp(value: object, key: string): unknown {
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

export function isTransientScheduleActorError(error: unknown): boolean {
  const seen = new Set<object>();
  let cursor: unknown = error;
  for (let depth = 0; depth <= 6 && cursor !== undefined && cursor !== null; depth += 1) {
    if (typeof cursor === 'object') {
      if (seen.has(cursor)) return false;
      seen.add(cursor);
      const code = readScheduleErrorProp(cursor, 'code');
      if (typeof code === 'string' && TRANSIENT_SCHEDULE_ACTOR_CODES.has(code)) {
        return true;
      }
      const name = readScheduleErrorProp(cursor, 'name');
      if (name === 'TimeoutError') {
        return true;
      }
      for (const statusKey of ['status', 'statusCode'] as const) {
        const status = readScheduleErrorProp(cursor, statusKey);
        if (typeof status === 'number' && TRANSIENT_SCHEDULE_HTTP_STATUSES.has(status)) {
          return true;
        }
      }
    }
    const rawMessage = typeof cursor === 'object'
      ? readScheduleErrorProp(cursor, 'message')
      : typeof cursor === 'string'
        ? cursor
        : undefined;
    const message = typeof rawMessage === 'string' ? rawMessage.toLowerCase() : '';
    if (
      message.includes('transaction_queue_full')
      || message.includes('transaction queue is full')
      || message.includes('sqlite_busy')
      || message.includes('database is locked')
      || message.includes('actor busy')
      || message.includes('actor stopped before accepting the request')
      || message.includes('received request for unknown actor')
      || message.includes('actor.not_found')
      || message.includes('actor not found')
      || message.includes('pool.not_found')
      || message.includes('pool not found')
      || message.includes('no_responders')
      || message.includes('connect_unavailable')
      || message.includes('connect_overloaded')
      || message.includes('actor_ready_timeout')
      || message.includes('overloaded:')
      || message.includes('service unavailable')
      || message.includes('bad gateway')
      || message.includes('gateway timeout')
      || message.includes('http 502')
      || message.includes('http 503')
      || message.includes('http 504')
      || message.includes('status 502')
      || message.includes('status 503')
      || message.includes('status 504')
      || message.includes('timed out')
      || message.includes('timeout')
    ) {
      return true;
    }
    cursor = typeof cursor === 'object' ? readScheduleErrorProp(cursor, 'cause') : undefined;
  }
  return false;
}
