// typecast-file-boundary: the durable worker registry erases definition payload
// generics only after schema ownership is recorded and validates each boundary
// again before invoking or returning application values.

import { createHash, randomUUID } from 'node:crypto';
import {
  type ApplicationAdmissionInvocationContextV1,
  applicationAdmissionContextVersion,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import {
  type ApplicationJobCancellationResult,
  ApplicationJobCancelledError,
  type ApplicationJobDefinition,
  ApplicationJobIdempotencyConflictError,
  type ApplicationJobInvocationOptions,
  ApplicationJobProgressExpiredError,
  type ApplicationJobProgressSnapshot,
  type ApplicationJobReference,
  ApplicationJobResultExpiredError,
  type ApplicationJobRun,
  ApplicationJobRunError,
  type ApplicationJobRuntime,
  type ApplicationJobTerminalOutcome,
  applicationJobLifecycleEvents,
  applicationJobRuntimeProtocol,
} from './application-finite-jobs.js';
import { applicationJobOwnerIdentity } from './application-job-owner.js';
import {
  ApplicationJobLeaseLostError,
  type ApplicationJobLeaseToken,
  type ApplicationJobStore,
  type ApplicationJobStoredRun,
  ApplicationJobStoreInvariantError,
  createApplicationJobReference,
} from './application-job-store.js';
import { parseApplicationScheduleDuration } from './application-schedule.js';
import { validateMessage } from './application-schema-runtime.js';

type AnyJobDefinition = ApplicationJobDefinition<object, object, object, object>;

export interface DurableApplicationJobRuntimeOptions {
  readonly store: ApplicationJobStore;
  /** Stable provider identity required before any external dispatch is attempted. */
  readonly provider?: string;
  readonly application?: string;
  readonly deployment?: string;
  readonly workerId?: string;
  readonly maximumConcurrency?: number;
  readonly leaseSeconds?: number;
  readonly pollIntervalMs?: number;
  readonly resultRetentionSeconds?: number;
  readonly progressRetentionSeconds?: number;
  readonly now?: () => Date;
  readonly id?: () => string;
  /** Controller mode persists and dispatches runs without executing closures in the caller. */
  readonly executeWorkers?: boolean;
  /** Exact run selected for a finite provider workload. */
  readonly claimRunId?: string;
  /** Idempotent physical-dispatch convergence invoked after every nonterminal admission. */
  readonly dispatch?: (
    run: ApplicationJobStoredRun,
  ) => ApplicationJobProviderDispatch | Promise<ApplicationJobProviderDispatch>;
  /** Provider cancellation delivery invoked after the durable request is recorded. */
  readonly cancelDispatch?: (run: ApplicationJobStoredRun) => void | Promise<void>;
}

export interface ApplicationJobProviderDispatch {
  readonly provider: string;
  readonly identity: string;
}

export interface DurableApplicationJobRuntime extends ApplicationJobRuntime {
  /** Stops claims and heartbeats without fabricating terminal outcomes. */
  close(): Promise<void>;
}

export interface ApplicationJobProviderRecoveryAdapter {
  dispatch(run: ApplicationJobStoredRun): ApplicationJobProviderDispatch | Promise<ApplicationJobProviderDispatch>;
  cancel(run: ApplicationJobStoredRun): void | Promise<void>;
  /** Removes a terminal provider identity that would otherwise block the next logical attempt. */
  retire?(run: ApplicationJobStoredRun): void | Promise<void>;
  observe(run: ApplicationJobStoredRun): Promise<{
    readonly state: 'active' | 'terminating' | 'terminal' | 'absent' | 'unknown';
    /**
     * Allows recovery of legacy rows whose provider receipt was not yet
     * persisted. When an exact persisted identity was supplied, a different
     * observed identity proves that the requested workload has been replaced;
     * recovery must never act on that replacement.
     */
    readonly identity?: string;
  }>;
}

export interface ApplicationJobProviderRecoveryLoop {
  close(): Promise<void>;
}

/**
 * Reconciles durable controller intent after process loss. One failed run is
 * isolated so it cannot starve unrelated admissions in the same provider.
 */
export function createApplicationJobProviderRecoveryLoop(options: {
  readonly provider: string;
  readonly store: ApplicationJobStore;
  readonly adapter: ApplicationJobProviderRecoveryAdapter;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly resultRetentionSeconds?: number;
  readonly now?: () => Date;
  readonly onFailure?: (failure: {
    readonly provider: string;
    readonly runId?: string;
    readonly cause: unknown;
  }) => void;
}): ApplicationJobProviderRecoveryLoop {
  const pollIntervalMs = positiveInteger(options.pollIntervalMs ?? 250, 'Job provider recovery pollIntervalMs');
  const batchSize = positiveInteger(options.batchSize ?? 100, 'Job provider recovery batchSize');
  const resultRetentionSeconds = positiveInteger(
    options.resultRetentionSeconds ?? 86_400,
    'Job provider recovery resultRetentionSeconds',
  );
  const now = options.now ?? (() => new Date());
  const report = options.onFailure ?? ((failure) => {
    console.error(JSON.stringify({
      event: 'archimancy-job-recovery-failed',
      provider: failure.provider,
      ...(failure.runId ? { runId: failure.runId } : {}),
      error: failure.cause instanceof Error ? failure.cause.message : String(failure.cause),
    }));
  });
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let cursor: { admittedAt: string; runId: string } | undefined;

  const recordDispatch = async (
    run: ApplicationJobStoredRun,
    dispatch: ApplicationJobProviderDispatch,
    dispatchedAt: string,
    lease?: ApplicationJobLeaseToken,
  ): Promise<ApplicationJobStoredRun> => options.store.recordProviderExecution({
    runId: run.reference.runId,
    provider: dispatch.provider,
    identity: dispatch.identity,
    attempt: run.phase === 'queued' ? run.attempt + 1 : Math.max(1, run.attempt),
    dispatchedAt,
    ...(lease ? { dispatch: lease } : {}),
  });

  const dispatch = async (run: ApplicationJobStoredRun, dispatchedAt: string): Promise<void> => {
    const attempt = providerAttempt(run);
    const owner = `provider-recovery-${randomUUID()}`;
    const prepared = await options.store.beginProviderDispatch({
      runId: run.reference.runId,
      provider: options.provider,
      attempt,
      owner,
      startedAt: dispatchedAt,
      leaseSeconds: 30,
    });
    if (prepared.phase === 'terminal') return;
    const claim = prepared.providerDispatch;
    if (!claim || claim.owner !== owner) return;
    const receipt = await options.adapter.dispatch(prepared);
    let recorded: ApplicationJobStoredRun;
    try {
      recorded = await recordDispatch(prepared, receipt, dispatchedAt, {
        owner: claim.owner,
        epoch: claim.epoch,
      });
    } catch (cause) {
      const adopted = await cleanupLateProviderReceipt(
        options.store,
        options.adapter.cancel,
        prepared,
        receipt,
        attempt,
        dispatchedAt,
      );
      if (adopted) {
        if (adopted.cancellation && adopted.phase !== 'terminal') await options.adapter.cancel(adopted);
        return;
      }
      throw cause;
    }
    if (recorded.phase === 'terminal') {
      await cleanupLateProviderReceipt(
        options.store,
        options.adapter.cancel,
        prepared,
        receipt,
        attempt,
        dispatchedAt,
      );
      return;
    }
    if (recorded.cancellation) await options.adapter.cancel(recorded);
  };

  const verifyObservationIdentity = (
    run: ApplicationJobStoredRun,
    observation: Awaited<ReturnType<ApplicationJobProviderRecoveryAdapter['observe']>>,
  ): void => {
    const persisted = run.providerExecution;
    if (!persisted || !observation.identity) return;
    if (persisted.provider !== options.provider || persisted.identity !== observation.identity) {
      throw new ApplicationJobStoreInvariantError(
        `Job run ${run.reference.runId} observed provider identity ${observation.identity} instead of persisted ${persisted.provider}/${persisted.identity}.`,
      );
    }
  };

  const recover = async (): Promise<void> => {
    if (closed) return;
    const observedAt = now().toISOString();
    const candidates = await options.store.recoveryCandidates({
      now: observedAt,
      limit: batchSize,
      ...(cursor ? { after: cursor } : {}),
    });
    for (const run of candidates) {
      if (closed) return;
      try {
        for (const cleanup of run.providerCleanups ?? []) {
          try {
            if (run.providerExecution?.provider === cleanup.provider
              && run.providerExecution.identity === cleanup.identity) {
              await options.store.completeProviderCleanup({
                runId: run.reference.runId,
                provider: cleanup.provider,
                identity: cleanup.identity,
              });
              continue;
            }
            const cleanupRun = providerRunWithReceipt(
              run,
              cleanup,
              cleanup.attempt,
              cleanup.dispatchedAt,
            );
            const observation = await options.adapter.observe(cleanupRun);
            if (observation.identity && observation.identity !== cleanup.identity) {
              await options.store.completeProviderCleanup({
                runId: run.reference.runId,
                provider: cleanup.provider,
                identity: cleanup.identity,
              });
              continue;
            }
            if (observation.state === 'active') {
              await options.adapter.cancel(cleanupRun);
              continue;
            }
            if (observation.state === 'terminating' || observation.state === 'unknown') continue;
            if (observation.state === 'terminal') {
              await (options.adapter.retire ?? options.adapter.cancel)(cleanupRun);
            }
            await options.store.completeProviderCleanup({
              runId: run.reference.runId,
              provider: cleanup.provider,
              identity: cleanup.identity,
            });
          } catch (cause) {
            report({ provider: options.provider, runId: run.reference.runId, cause });
          }
        }
        if (run.cancellation) {
          if (run.providerDispatch && !run.providerExecution) {
            await dispatch(run, observedAt);
            continue;
          }
          const observation = await options.adapter.observe(run);
          verifyObservationIdentity(run, observation);
          if (observation.identity && !run.providerExecution) {
            await recordDispatch(run, { provider: options.provider, identity: observation.identity }, observedAt);
          }
          if (observation.state === 'active') {
            await options.adapter.cancel(run);
            continue;
          }
          if (observation.state === 'terminating' || observation.state === 'unknown') {
            continue;
          }
          if (observation.state === 'terminal' && options.adapter.retire) {
            await options.adapter.retire(run);
            continue;
          }
          await options.store.recoverCancellation({
            runId: run.reference.runId,
            recoveredAt: observedAt,
          });
          continue;
        }
        if (run.phase === 'queued') {
          if (run.providerExecution) {
            const observation = await options.adapter.observe(run);
            verifyObservationIdentity(run, observation);
            if (observation.state === 'active'
              || observation.state === 'terminating'
              || observation.state === 'unknown') continue;
            if (observation.state === 'terminal') {
              await (options.adapter.retire ?? options.adapter.cancel)(run);
            }
            const recovered = await options.store.recoverAttempt({
              runId: run.reference.runId,
              recoveredAt: observedAt,
              resultExpiresAt: new Date(Date.parse(observedAt) + resultRetentionSeconds * 1_000).toISOString(),
            });
            if (recovered.phase === 'queued') await dispatch(recovered, observedAt);
            continue;
          }
          await dispatch(run, observedAt);
          continue;
        }
        if (run.phase === 'running') {
          if (run.providerDispatch && !run.providerExecution) {
            await dispatch(run, observedAt);
            continue;
          }
          const observation = await options.adapter.observe(run);
          verifyObservationIdentity(run, observation);
          if (observation.identity && !run.providerExecution) {
            await recordDispatch(run, { provider: options.provider, identity: observation.identity }, observedAt);
          }
          if (observation.state === 'active'
            || observation.state === 'terminating'
            || observation.state === 'unknown') continue;
          if (observation.state === 'terminal') {
            await (options.adapter.retire ?? options.adapter.cancel)(run);
          }
          const recovered = await options.store.recoverAttempt({
            runId: run.reference.runId,
            recoveredAt: observedAt,
            resultExpiresAt: new Date(Date.parse(observedAt) + resultRetentionSeconds * 1_000).toISOString(),
          });
          if (recovered.phase === 'queued') await dispatch(recovered, observedAt);
        }
      } catch (cause) {
        report({ provider: options.provider, runId: run.reference.runId, cause });
      }
    }
    if (candidates.length === batchSize) {
      const last = candidates[candidates.length - 1];
      cursor = last ? { admittedAt: last.admittedAt, runId: last.reference.runId } : undefined;
    } else {
      cursor = undefined;
    }
  };
  const schedule = (): void => {
    if (closed) return;
    timer = setTimeout(() => {
      active = recover()
        .catch((cause: unknown) => { report({ provider: options.provider, cause }); })
        .finally(() => {
          active = undefined;
          schedule();
        });
    }, pollIntervalMs);
    timer.unref?.();
  };

  active = recover()
    .catch((cause: unknown) => { report({ provider: options.provider, cause }); })
    .finally(() => {
      active = undefined;
      schedule();
    });
  return {
    async close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      await active;
    },
  };
}

class DurableApplicationJobAuthoredFailure extends Error {
  constructor(readonly value: object) {
    super('Application Job reported a typed failure.');
  }
}

/**
 * Store-backed finite Job runtime shared by durable providers. Provider
 * adapters supply the transactional store and process lifecycle; this kernel
 * owns admission, leases, retries, fencing, cancellation, and typed handles.
 */
export function createDurableApplicationJobRuntime(
  options: DurableApplicationJobRuntimeOptions,
): DurableApplicationJobRuntime {
  // Every store call the runtime makes is tracked; close() waits for those in
  // flight, so a caller may end the store's client once close() resolves.
  const inFlight = new Set<Promise<unknown>>();
  const store = trackedApplicationJobStore(options.store, (work) => {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work)).catch(() => undefined);
    return work;
  });
  const application = options.application?.trim() || 'application';
  const deployment = options.deployment?.trim() || 'deployment';
  const workerId = options.workerId?.trim() || `worker-${randomUUID()}`;
  const maximumConcurrency = positiveInteger(options.maximumConcurrency ?? 4, 'Job maximumConcurrency');
  const leaseSeconds = positiveInteger(options.leaseSeconds ?? 30, 'Job leaseSeconds');
  const pollIntervalMs = positiveInteger(options.pollIntervalMs ?? 20, 'Job pollIntervalMs');
  const resultRetentionSeconds = positiveInteger(options.resultRetentionSeconds ?? 86_400, 'Job resultRetentionSeconds');
  const progressRetentionSeconds = positiveInteger(options.progressRetentionSeconds ?? 86_400, 'Job progressRetentionSeconds');
  const provider = options.provider?.trim();
  if (options.dispatch && !provider) throw new TypeError('Durable Job provider is required when dispatch is configured.');
  if (options.dispatch && !options.cancelDispatch) {
    throw new TypeError('Durable Job provider dispatch requires exact-identity cancellation for late receipt cleanup.');
  }
  const now = options.now ?? (() => new Date());
  const id = options.id ?? randomUUID;
  const executeWorkers = options.executeWorkers ?? true;
  const definitions = new Map<string, AnyJobDefinition>();
  const controllers = new Map<string, AbortController>();
  let running = 0;
  let closed = false;
  let drainScheduled = false;
  let drainAgain = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const later = (): void => {
    if (closed || pollTimer !== undefined) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      wake();
    }, pollIntervalMs);
    pollTimer.unref?.();
  };

  const wake = (): void => {
    if (closed || !executeWorkers) return;
    if (drainScheduled) { drainAgain = true; return; }
    drainScheduled = true;
    queueMicrotask(() => {
      void drain().finally(() => {
        drainScheduled = false;
        if (drainAgain) { drainAgain = false; wake(); }
      });
    });
  };

  const drain = async (): Promise<void> => {
    while (!closed && running < maximumConcurrency) {
      const claimed = await store.claim({
        owner: workerId,
        now: now().toISOString(),
        leaseSeconds,
        jobs: [...definitions.keys()],
        ...(options.claimRunId ? { runId: options.claimRunId } : {}),
      });
      if (!claimed) {
        later();
        return;
      }
      const definition = definitions.get(claimed.reference.job);
      if (!definition || !claimed.lease) {
        later();
        return;
      }
      running += 1;
      void execute(definition, claimed).finally(() => {
        running -= 1;
        wake();
      });
    }
  };

  const execute = async (definition: AnyJobDefinition, claimed: ApplicationJobStoredRun): Promise<void> => {
    const lease = claimed.lease;
    if (!lease) return;
    const controller = new AbortController();
    controllers.set(claimed.reference.runId, controller);
    let terminalTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let terminalizedByDeadline = false;
    const deadlineMs = claimed.deadline ? Date.parse(claimed.deadline) - now().getTime() : undefined;

    const heartbeat = async (): Promise<void> => {
      if (closed) return;
      try {
        const current = await store.heartbeat(
          claimed.reference.runId,
          lease,
          now().toISOString(),
          leaseSeconds,
        );
        if (current.cancellation && !controller.signal.aborted) {
          controller.abort(new ApplicationJobCancelledError(current.cancellation.reason));
        }
      } catch (cause) {
        if (cause instanceof ApplicationJobLeaseLostError && !controller.signal.aborted) controller.abort(cause);
      }
    };

    if (deadlineMs !== undefined) {
      if (deadlineMs <= 0) {
        terminalizedByDeadline = true;
        await terminalizeDeadline(store, claimed, lease, definition, now, resultRetentionSeconds);
        controllers.delete(claimed.reference.runId);
        return;
      }
      terminalTimer = setTimeout(() => {
        terminalizedByDeadline = true;
        controller.abort(new Error('JOB_EXECUTION_DEADLINE_EXCEEDED'));
        void terminalizeDeadline(store, claimed, lease, definition, now, resultRetentionSeconds);
      }, deadlineMs);
      terminalTimer.unref?.();
    }
    heartbeatTimer = setInterval(() => { void heartbeat(); }, Math.max(10, Math.floor(leaseSeconds * 1_000 / 3)));
    heartbeatTimer.unref?.();

    try {
      if (claimed.cancellation) throw new ApplicationJobCancelledError(claimed.cancellation.reason);
      const rawOutput = await definition.handler(claimed.input, {
        admission: claimed.admission,
        run: claimed.reference,
        invocationId: claimed.reference.runId,
        attempt: claimed.attempt,
        ...(claimed.deadline ? { deadline: claimed.deadline } : {}),
        signal: controller.signal,
        progress: async (rawValue) => {
          const value = definition.contract.progress
            ? validateMessage(definition.contract.progress, rawValue, `${definition.id}.progress`)
            : rawValue;
          const recordedAt = now().toISOString();
          const stored = await store.recordProgress({
            runId: claimed.reference.runId,
            lease,
            value,
            recordedAt,
            expiresAt: retentionExpiry(
              recordedAt,
              definition.options.retention?.progress,
              progressRetentionSeconds,
            ),
          });
          if (!stored.progress) throw new Error(`Job ${definition.id} progress was not retained.`);
          return stored.progress;
        },
        throwIfCancelled: () => {
          if (controller.signal.aborted) {
            throw controller.signal.reason instanceof ApplicationJobCancelledError
              ? controller.signal.reason
              : new ApplicationJobCancelledError(claimed.cancellation?.reason);
          }
        },
        fail: (rawError) => {
          const value = definition.contract.error
            ? validateMessage(definition.contract.error, rawError, `${definition.id}.error`)
            : rawError;
          throw new DurableApplicationJobAuthoredFailure(value);
        },
      });
      if (closed || terminalizedByDeadline) return;
      const output = validateMessage(definition.contract.output, rawOutput, `${definition.id}.output`);
      const terminalAt = now().toISOString();
      await store.terminalize({
        runId: claimed.reference.runId,
        lease,
        outcome: { status: 'succeeded', output },
        terminalAt,
        resultExpiresAt: retentionExpiry(
          terminalAt,
          definition.options.retention?.result,
          resultRetentionSeconds,
        ),
      });
    } catch (cause) {
      if (closed || terminalizedByDeadline || cause instanceof ApplicationJobLeaseLostError) return;
      const current = await store.read(claimed.reference.runId);
      if (current?.phase === 'terminal') return;
      if (current?.cancellation || cause instanceof ApplicationJobCancelledError) {
        const terminalAt = now().toISOString();
        await store.terminalize({
          runId: claimed.reference.runId,
          lease,
          outcome: {
            status: 'cancelled',
            ...(current?.cancellation?.reason ? { reason: current.cancellation.reason } : {}),
          },
          terminalAt,
          resultExpiresAt: retentionExpiry(
            terminalAt,
            definition.options.retention?.result,
            resultRetentionSeconds,
          ),
        });
      } else if (cause instanceof DurableApplicationJobAuthoredFailure) {
        await failTerminal(store, claimed, lease, {
          status: 'failed',
          failure: { kind: 'application', error: cause.value },
        }, definition, now, resultRetentionSeconds);
      } else if (claimed.attempt < claimed.maximumAttempts) {
        await store.retry({ runId: claimed.reference.runId, lease, availableAt: now().toISOString() });
      } else {
        await failTerminal(store, claimed, lease, {
          status: 'failed',
          failure: {
            kind: 'execution',
            code: 'JOB_EXECUTION_FAILED',
            message: 'The Job attempt failed after its retry budget was exhausted.',
            retryable: false,
          },
        }, definition, now, resultRetentionSeconds);
      }
    } finally {
      if (terminalTimer !== undefined) clearTimeout(terminalTimer);
      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
      controllers.delete(claimed.reference.runId);
    }
  };

  const runFor = <TOutput extends object, TProgress extends object, TError extends object>(
    reference: ApplicationJobReference,
  ): ApplicationJobRun<TOutput, TProgress, TError> => {
    const read = async (): Promise<ApplicationJobStoredRun> => {
      const stored = await store.read(reference.runId);
      if (!stored || stored.reference.job !== reference.job || stored.reference.admittedAt !== reference.admittedAt) {
        throw new Error(`Job ${reference.job} run ${reference.runId} was not found.`);
      }
      return stored;
    };
    const outcome = async (): Promise<ApplicationJobTerminalOutcome<TOutput, TError>> => {
      while (true) {
        const stored = await read();
        if (stored.phase === 'terminal') {
          if (stored.outcome) return stored.outcome as ApplicationJobTerminalOutcome<TOutput, TError>;
          throw new ApplicationJobResultExpiredError(reference, stored.resultExpiresAt ?? stored.terminalAt ?? reference.admittedAt);
        }
        wake();
        await delay(pollIntervalMs);
      }
    };
    return {
      reference,
      outcome,
      async result() {
        const terminal = await outcome();
        if (terminal.status === 'succeeded') return terminal.output;
        throw new ApplicationJobRunError(reference, terminal);
      },
      async cancel(reason): Promise<ApplicationJobCancellationResult<TOutput, TError>> {
        const current = await read();
        if (current.phase === 'terminal') {
          if (!current.outcome) {
            throw new ApplicationJobResultExpiredError(reference, current.resultExpiresAt ?? current.terminalAt ?? reference.admittedAt);
          }
          return { status: 'alreadyTerminal', outcome: current.outcome as ApplicationJobTerminalOutcome<TOutput, TError> };
        }
        const requestedAt = now().toISOString();
        const updated = await store.cancel({
          runId: reference.runId,
          requestedAt,
          ...(reason?.trim() ? { reason: reason.trim() } : {}),
          resultExpiresAt: retentionExpiry(
            requestedAt,
            definitions.get(reference.job)?.options.retention?.result,
            resultRetentionSeconds,
          ),
          ...(provider ? { awaitProviderConvergence: true } : {}),
        });
        await options.cancelDispatch?.(updated);
        controllers.get(reference.runId)?.abort(new ApplicationJobCancelledError(updated.cancellation?.reason));
        wake();
        return {
          status: 'requested',
          receipt: updated.cancellation ?? {
            run: reference,
            requestedAt,
            ...(reason?.trim() ? { reason: reason.trim() } : {}),
          },
        };
      },
      async progress() {
        const stored = await read();
        if (!stored.progress && stored.progressDigest) {
          throw new ApplicationJobProgressExpiredError(reference, stored.progressExpiresAt ?? reference.admittedAt);
        }
        return stored.progress as ApplicationJobProgressSnapshot<TProgress> | undefined;
      },
    };
  };

  return {
    protocol: applicationJobRuntimeProtocol,
    register(definition) {
      const erased = definition as unknown as AnyJobDefinition;
      const existing = definitions.get(definition.id);
      if (existing && existing !== erased) {
        throw new Error(`Job ${definition.id} was registered more than once with different definitions.`);
      }
      definitions.set(definition.id, erased);
      wake();
    },
    async start(definition, rawInput, invocation: Omit<ApplicationJobInvocationOptions, 'wait'> = {}) {
      this.register?.(definition);
      const input = validateMessage(definition.contract.input, rawInput, `${definition.id}.input`);
      const admittedAt = now().toISOString();
      const admission = invocation.admission ?? localAdmission(definition.id, admittedAt);
      const authoredKey = invocation.idempotencyKey ?? definition.options.idempotencyKey?.(input);
      const scope = authoredKey === undefined ? undefined : digest({
        application,
        deployment,
        job: definition.id,
        trustedContextDigest: admission.trustedContext.digest,
        authorityRevision: admission.authorityRevision,
        key: authoredKey,
      });
      const timeout = definition.options.timeout
        ? parseApplicationScheduleDuration(definition.options.timeout)
        : undefined;
      const reference = createApplicationJobReference(definition.id, admittedAt, id());
      const lifecycleEvents = definition.events
        ?? applicationJobLifecycleEvents(definition.id, definition.contract);
      const result = await store.admit({
        reference,
        input,
        admission,
        events: Object.fromEntries(Object.entries(lifecycleEvents).map(([kind, fact]) => [kind, {
          id: fact.id,
          name: fact.name,
          version: fact.version,
        }])) as import('./application-job-store.js').ApplicationJobLifecycleFactContracts,
        maximumAttempts: (definition.options.retries ?? 0) + 1,
        availableAt: admittedAt,
        ...(timeout ? { deadline: new Date(Date.parse(admittedAt) + timeout * 1_000).toISOString() } : {}),
        ...(scope && authoredKey !== undefined ? { idempotencyScope: scope, idempotencyIdentity: { application, deployment, key: authoredKey } } : {}),
      });
      // Preserve the existing persisted scope: changing its hash would bypass
      // historical runs and could repeat their effects during an upgrade.
      if (applicationJobOwnerIdentity(result.run.admission) !== applicationJobOwnerIdentity(admission)) {
        throw new ApplicationJobIdempotencyConflictError(definition.id);
      }
      if (result.status === 'conflict') throw new ApplicationJobIdempotencyConflictError(definition.id);
      if (result.run.phase !== 'terminal' && !result.run.cancellation && options.dispatch && provider) {
        const dispatchedAt = now().toISOString();
        const attempt = providerAttempt(result.run);
        const dispatchOwner = `provider-dispatch-${randomUUID()}`;
        const prepared = await store.beginProviderDispatch({
          runId: result.run.reference.runId,
          provider,
          attempt,
          owner: dispatchOwner,
          startedAt: dispatchedAt,
          leaseSeconds,
        });
        const dispatchClaim = prepared.providerDispatch;
        if (prepared.phase !== 'terminal' && dispatchClaim?.owner === dispatchOwner) {
          const receipt = await options.dispatch(prepared);
          let recorded: ApplicationJobStoredRun;
          try {
            recorded = await store.recordProviderExecution({
              runId: prepared.reference.runId,
              provider: receipt.provider,
              identity: receipt.identity,
              attempt,
              dispatchedAt,
              dispatch: {
                owner: dispatchClaim.owner,
                epoch: dispatchClaim.epoch,
              },
            });
          } catch (cause) {
            const adopted = await cleanupLateProviderReceipt(
              store,
              options.cancelDispatch,
              prepared,
              receipt,
              attempt,
              dispatchedAt,
            );
            if (!adopted) throw cause;
            recorded = adopted;
          }
          if (recorded.phase === 'terminal') {
            await cleanupLateProviderReceipt(
              store,
              options.cancelDispatch,
              prepared,
              receipt,
              attempt,
              dispatchedAt,
            );
          }
          if (recorded.cancellation && recorded.phase !== 'terminal') await options.cancelDispatch?.(recorded);
        }
      }
      wake();
      return runFor(result.run.reference);
    },
    async attach(job, reference) {
      if (reference.protocol !== applicationJobRuntimeProtocol || reference.job !== job) {
        throw new Error(`Job reference does not belong to ${job}.`);
      }
      const stored = await store.read(reference.runId);
      if (!stored || stored.reference.job !== job || stored.reference.admittedAt !== reference.admittedAt) {
        throw new Error(`Job ${job} run ${reference.runId} was not found.`);
      }
      wake();
      return runFor(reference);
    },
    async close() {
      closed = true;
      if (pollTimer !== undefined) clearTimeout(pollTimer);
      for (const controller of controllers.values()) controller.abort(new Error('JOB_WORKER_STOPPED'));
      controllers.clear();
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
  };
}

function trackedApplicationJobStore(
  store: ApplicationJobStore,
  track: <T>(work: Promise<T>) => Promise<T>,
): ApplicationJobStore {
  const wrap = <TArguments extends unknown[], TResult>(method: (...values: TArguments) => Promise<TResult>) =>
    (...values: TArguments): Promise<TResult> => track(method.apply(store, values));
  return {
    protocol: store.protocol,
    admit: wrap(store.admit),
    claim: wrap(store.claim),
    heartbeat: wrap(store.heartbeat),
    recordProgress: wrap(store.recordProgress),
    retry: wrap(store.retry),
    terminalize: wrap(store.terminalize),
    cancel: wrap(store.cancel),
    beginProviderDispatch: wrap(store.beginProviderDispatch),
    recordProviderExecution: wrap(store.recordProviderExecution),
    recordProviderCleanup: wrap(store.recordProviderCleanup),
    completeProviderCleanup: wrap(store.completeProviderCleanup),
    recoveryCandidates: wrap(store.recoveryCandidates),
    recoverCancellation: wrap(store.recoverCancellation),
    recoverAttempt: wrap(store.recoverAttempt),
    read: wrap(store.read),
    purge: wrap(store.purge),
  };
}

function providerAttempt(run: ApplicationJobStoredRun): number {
  return run.phase === 'queued' ? run.attempt + 1 : Math.max(1, run.attempt);
}

function providerRunWithReceipt(
  run: ApplicationJobStoredRun,
  receipt: ApplicationJobProviderDispatch,
  attempt: number,
  dispatchedAt: string,
): ApplicationJobStoredRun {
  return {
    ...run,
    providerExecution: {
      provider: receipt.provider,
      identity: receipt.identity,
      attempt,
      dispatchedAt,
    },
  };
}

async function cleanupLateProviderReceipt(
  store: ApplicationJobStore,
  cancel: ((run: ApplicationJobStoredRun) => void | Promise<void>) | undefined,
  run: ApplicationJobStoredRun,
  receipt: ApplicationJobProviderDispatch,
  attempt: number,
  dispatchedAt: string,
): Promise<ApplicationJobStoredRun | undefined> {
  if (!cancel) {
    throw new ApplicationJobStoreInvariantError(
      `Job run ${run.reference.runId} cannot clean a late provider receipt without a cancellation adapter.`,
    );
  }
  const current = await store.read(run.reference.runId);
  if (current?.providerExecution?.provider === receipt.provider
    && current.providerExecution.identity === receipt.identity) return current;
  const retained = await store.recordProviderCleanup({
    runId: run.reference.runId,
    provider: receipt.provider,
    identity: receipt.identity,
    attempt,
    dispatchedAt,
  });
  if (!retained.providerCleanups?.some((candidate) => candidate.provider === receipt.provider
    && candidate.identity === receipt.identity)) return retained;
  await cancel(providerRunWithReceipt(retained, receipt, attempt, dispatchedAt));
  return undefined;
}

async function terminalizeDeadline(
  store: ApplicationJobStore,
  run: ApplicationJobStoredRun,
  lease: ApplicationJobLeaseToken,
  definition: AnyJobDefinition,
  now: () => Date,
  resultRetentionSeconds: number,
): Promise<void> {
  const terminalAt = now().toISOString();
  try {
    await store.terminalize({
      runId: run.reference.runId,
      lease,
      outcome: { status: 'timedOut', deadline: run.deadline ?? terminalAt },
      terminalAt,
      resultExpiresAt: retentionExpiry(
        terminalAt,
        definition.options.retention?.result,
        resultRetentionSeconds,
      ),
    });
  } catch (cause) {
    if (!(cause instanceof ApplicationJobLeaseLostError)) throw cause;
  }
}

async function failTerminal(
  store: ApplicationJobStore,
  run: ApplicationJobStoredRun,
  lease: ApplicationJobLeaseToken,
  outcome: ApplicationJobTerminalOutcome<object, object>,
  definition: AnyJobDefinition,
  now: () => Date,
  fallbackSeconds: number,
): Promise<void> {
  const terminalAt = now().toISOString();
  await store.terminalize({
    runId: run.reference.runId,
    lease,
    outcome,
    terminalAt,
    resultExpiresAt: retentionExpiry(terminalAt, definition.options.retention?.result, fallbackSeconds),
  });
}

function localAdmission(job: string, admittedAt: string): ApplicationAdmissionInvocationContextV1 {
  const trustedContextDigest = digest({});
  const operationId = `archimancy://jobs/${encodeURIComponent(job)}/operations/run`;
  return {
    apiVersion: applicationAdmissionContextVersion,
    principal: {
      id: 'principal:archimancy:durable-job-runtime',
      identity: {
        id: 'identity:archimancy:durable-job-runtime',
        kind: 'service',
        issuer: 'archimancy://job-runtime',
        subject: 'durable',
      },
      kind: 'service',
      authenticationMethod: 'framework',
      audience: [operationId],
      trustedContextDigest,
      catalogRevision: 'durable-job-catalog/v1',
      authorityRevision: 'durable-job-runtime/v1',
      admittedAt,
      expiresAt: new Date(Date.parse(admittedAt) + 86_400_000).toISOString(),
    },
    authorityRevision: 'durable-job-runtime/v1',
    trustedContext: { values: {}, digest: trustedContextDigest },
    operation: { id: operationId, transport: 'framework' },
    correlationId: randomUUID(),
    deadline: new Date(Date.parse(admittedAt) + 86_400_000).toISOString(),
  };
}

function retentionExpiry(from: string, authored: string | undefined, fallbackSeconds: number): string {
  const seconds = authored ? parseApplicationScheduleDuration(authored) : fallbackSeconds;
  return new Date(Date.parse(from) + seconds * 1_000).toISOString();
}

function digest(value: unknown): string {
  return `sha256:${createHash('sha256')
    .update(canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy))
    .digest('hex')}`;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${label} must be a positive integer.`);
  return value;
}
