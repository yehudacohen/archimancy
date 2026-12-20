// typecast-file-boundary: versioned Job-store records are schema-checked and normalized before their persisted JSON is restored to typed run contracts.
import { createHash, randomUUID } from 'node:crypto';
import {
  type ApplicationAdmissionInvocationContextV1,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import type {
  ApplicationJobCancellationReceipt,
  ApplicationJobProgressSnapshot,
  ApplicationJobReference,
  ApplicationJobTerminalOutcome,
} from './application-finite-jobs.js';
import { applicationJobOwnerIdentity } from './application-job-owner.js';

/** The public event stream a job store records lifecycle facts in: its storage and its insert-once statement. */
export { applicationBookkeepingInsertOnceSql, applicationPublicStreamPostgresEnsureStatement } from '@archimancy/operations';

export const applicationJobStoreProtocol: 'archimancy.jobStore/v1alpha1' = 'archimancy.jobStore/v1alpha1';

export type ApplicationJobStorePhase = 'queued' | 'running' | 'terminal';
export type ApplicationJobLifecycleFactKind = 'started' | 'progressed' | 'succeeded' | 'failed' | 'cancelled' | 'timedOut';

export interface ApplicationJobLifecycleFactContract {
  readonly id: string;
  readonly name: string;
  readonly version: string;
}

export type ApplicationJobLifecycleFactContracts = Readonly<Record<
  ApplicationJobLifecycleFactKind,
  ApplicationJobLifecycleFactContract
>>;

export interface ApplicationJobStoredFact {
  readonly id: string;
  readonly kind: ApplicationJobLifecycleFactKind;
  readonly contract: ApplicationJobLifecycleFactContract;
  readonly run: ApplicationJobReference;
  readonly partitionKey: string;
  readonly payload: object;
  readonly envelope: object;
  readonly contextDigest: string;
  readonly recordedAt: string;
}

export interface ApplicationJobLeaseToken {
  readonly owner: string;
  readonly epoch: number;
}

export interface ApplicationJobLease extends ApplicationJobLeaseToken {
  readonly expiresAt: string;
}

/** Stable provider-side execution identity retained across controller restarts. */
export interface ApplicationJobProviderExecution {
  readonly provider: string;
  readonly identity: string;
  /** Logical attempt this provider workload is expected to claim. */
  readonly attempt: number;
  readonly dispatchedAt: string;
}

/** Durable intent written before a provider create/adopt call crosses the process boundary. */
export interface ApplicationJobProviderDispatchIntent {
  readonly provider: string;
  readonly attempt: number;
  readonly owner: string;
  readonly epoch: number;
  readonly startedAt: string;
  readonly expiresAt: string;
}

export interface ApplicationJobStoredRun {
  readonly reference: ApplicationJobReference;
  readonly input: object;
  readonly inputDigest: string;
  readonly admission: ApplicationAdmissionInvocationContextV1;
  readonly events: ApplicationJobLifecycleFactContracts;
  readonly phase: ApplicationJobStorePhase;
  readonly attempt: number;
  readonly maximumAttempts: number;
  readonly admittedAt: string;
  readonly availableAt: string;
  readonly deadline?: string | undefined;
  readonly idempotencyScope?: string | undefined;
  readonly intentKey?: string | undefined;
  readonly lease?: ApplicationJobLease | undefined;
  readonly providerDispatch?: ApplicationJobProviderDispatchIntent | undefined;
  readonly providerExecution?: ApplicationJobProviderExecution | undefined;
  /** Provider workloads returned after their dispatch lease was fenced. */
  readonly providerCleanups?: readonly ApplicationJobProviderExecution[] | undefined;
  readonly progress?: ApplicationJobProgressSnapshot<object> | undefined;
  readonly progressDigest?: string | undefined;
  readonly progressExpiresAt?: string | undefined;
  readonly cancellation?: ApplicationJobCancellationReceipt | undefined;
  readonly outcome?: ApplicationJobTerminalOutcome<object, object> | undefined;
  readonly outcomeDigest?: string | undefined;
  readonly terminalAt?: string | undefined;
  readonly resultExpiresAt?: string | undefined;
}

export interface ApplicationJobStoreAdmission {
  readonly reference: ApplicationJobReference;
  readonly input: object;
  readonly admission: ApplicationAdmissionInvocationContextV1;
  readonly events?: ApplicationJobLifecycleFactContracts;
  readonly maximumAttempts: number;
  readonly availableAt: string;
  readonly deadline?: string;
  readonly idempotencyScope?: string;
  /** Runtime-owned reconstruction basis; persisted stores retain its digest, not the raw key. */
  readonly idempotencyIdentity?: { readonly application: string; readonly deployment: string; readonly key: string };
}

/** Reconstructs historical execution scope from its retained admitted context. */
export function applicationJobHistoricalScope(value: ApplicationJobStoreAdmission, admission: ApplicationAdmissionInvocationContextV1): string | undefined {
  const identity = value.idempotencyIdentity;
  if (!identity) return undefined;
  return digest({ application: identity.application, deployment: identity.deployment, job: value.reference.job,
    trustedContextDigest: admission.trustedContext.digest, authorityRevision: admission.authorityRevision, key: identity.key });
}

/** Stable logical intent is separate from the retained execution-authority scope. */
export function applicationJobAdmissionIntent(value: ApplicationJobStoreAdmission): string | undefined {
  if (!value.idempotencyIdentity) return undefined;
  const basis = value.idempotencyIdentity;
  if (typeof basis.application !== 'string' || typeof basis.deployment !== 'string' || typeof basis.key !== 'string'
    || !value.idempotencyScope || value.idempotencyScope !== applicationJobHistoricalScope(value, value.admission)) {
    throw new ApplicationJobStoreInvariantError('Job intent reconstruction basis does not match its execution scope.');
  }
  return digest({ ...basis, job: value.reference.job, owner: applicationJobOwnerIdentity(value.admission) });
}

export function applicationJobLegacyIntentMatches(value: ApplicationJobStoreAdmission, run: ApplicationJobStoredRun): boolean {
  return run.reference.job === value.reference.job && Boolean(run.idempotencyScope)
    && applicationJobOwnerIdentity(run.admission) === applicationJobOwnerIdentity(value.admission)
    && run.idempotencyScope === applicationJobHistoricalScope(value, run.admission);
}

export type ApplicationJobStoreAdmissionResult =
  | { readonly status: 'admitted'; readonly run: ApplicationJobStoredRun }
  | { readonly status: 'existing'; readonly run: ApplicationJobStoredRun }
  | { readonly status: 'conflict'; readonly run: ApplicationJobStoredRun };

export interface ApplicationJobClaimRequest {
  readonly owner: string;
  readonly now: string;
  readonly leaseSeconds: number;
  readonly jobs?: readonly string[];
  /** Exact logical run selected by a provider-owned finite workload. */
  readonly runId?: string;
}

export interface ApplicationJobTerminalWrite {
  readonly runId: string;
  readonly lease: ApplicationJobLeaseToken;
  readonly outcome: ApplicationJobTerminalOutcome<object, object>;
  readonly terminalAt: string;
  readonly resultExpiresAt: string;
}

export interface ApplicationJobRetryWrite {
  readonly runId: string;
  readonly lease: ApplicationJobLeaseToken;
  readonly availableAt: string;
}

export interface ApplicationJobProgressWrite {
  readonly runId: string;
  readonly lease: ApplicationJobLeaseToken;
  readonly value: object;
  readonly recordedAt: string;
  readonly expiresAt: string;
}

export interface ApplicationJobCancellationWrite {
  readonly runId: string;
  readonly requestedAt: string;
  readonly reason?: string;
  readonly resultExpiresAt: string;
  /** Keeps queued runs nonterminal until an external provider is proven converged. */
  readonly awaitProviderConvergence?: boolean;
}

export interface ApplicationJobRecoveryQuery {
  readonly now: string;
  readonly limit: number;
  readonly after?: {
    readonly admittedAt: string;
    readonly runId: string;
  };
}

export interface ApplicationJobProviderExecutionWrite extends ApplicationJobProviderExecution {
  readonly runId: string;
  readonly dispatch?: ApplicationJobLeaseToken;
}

export interface ApplicationJobProviderCleanupWrite extends ApplicationJobProviderExecution {
  readonly runId: string;
}

export interface ApplicationJobProviderCleanupCompletion {
  readonly runId: string;
  readonly provider: string;
  readonly identity: string;
}

export interface ApplicationJobProviderDispatchWrite {
  readonly runId: string;
  readonly provider: string;
  readonly attempt: number;
  readonly owner: string;
  readonly startedAt: string;
  readonly leaseSeconds: number;
}

export interface ApplicationJobCancellationRecoveryWrite {
  readonly runId: string;
  readonly recoveredAt: string;
}

export interface ApplicationJobAttemptRecoveryWrite {
  readonly runId: string;
  readonly recoveredAt: string;
  readonly resultExpiresAt: string;
}

export interface ApplicationJobPayloadPurgeRequest {
  readonly now: string;
}

export interface ApplicationJobPayloadPurgeResult {
  readonly outcomes: number;
  readonly progress: number;
}

export interface ApplicationJobStore {
  readonly protocol: typeof applicationJobStoreProtocol;
  admit(admission: ApplicationJobStoreAdmission): Promise<ApplicationJobStoreAdmissionResult>;
  claim(request: ApplicationJobClaimRequest): Promise<ApplicationJobStoredRun | undefined>;
  heartbeat(runId: string, lease: ApplicationJobLeaseToken, now: string, leaseSeconds: number): Promise<ApplicationJobStoredRun>;
  recordProgress(write: ApplicationJobProgressWrite): Promise<ApplicationJobStoredRun>;
  retry(write: ApplicationJobRetryWrite): Promise<ApplicationJobStoredRun>;
  terminalize(write: ApplicationJobTerminalWrite): Promise<ApplicationJobStoredRun>;
  cancel(write: ApplicationJobCancellationWrite): Promise<ApplicationJobStoredRun>;
  beginProviderDispatch(write: ApplicationJobProviderDispatchWrite): Promise<ApplicationJobStoredRun>;
  recordProviderExecution(write: ApplicationJobProviderExecutionWrite): Promise<ApplicationJobStoredRun>;
  /** Durably adopts a fenced provider receipt until its exact workload is retired. */
  recordProviderCleanup(write: ApplicationJobProviderCleanupWrite): Promise<ApplicationJobStoredRun>;
  /** Clears one exact cleanup obligation only after absence or terminality is observed. */
  completeProviderCleanup(write: ApplicationJobProviderCleanupCompletion): Promise<ApplicationJobStoredRun>;
  /** Runs whose provider dispatch, cancellation, or late cleanup may need restart recovery. */
  recoveryCandidates(query: ApplicationJobRecoveryQuery): Promise<readonly ApplicationJobStoredRun[]>;
  /**
   * Terminalizes a durably requested cancellation only after the active attempt
   * lease has expired and no provider-creation lease remains. Current worker and
   * provider leases always win this recovery race.
   */
  recoverCancellation(write: ApplicationJobCancellationRecoveryWrite): Promise<ApplicationJobStoredRun>;
  /** Requeues an expired, lost attempt or fails it after its attempt budget is exhausted. */
  recoverAttempt(write: ApplicationJobAttemptRecoveryWrite): Promise<ApplicationJobStoredRun>;
  read(runId: string): Promise<ApplicationJobStoredRun | undefined>;
  purge(request: ApplicationJobPayloadPurgeRequest): Promise<ApplicationJobPayloadPurgeResult>;
}

/** Restarts the declared cancellation retention window at terminal recovery. */
export function applicationJobRecoveredResultExpiry(
  run: Pick<ApplicationJobStoredRun, 'cancellation' | 'resultExpiresAt'>,
  recoveredAt: string,
): string {
  if (!run.cancellation || !run.resultExpiresAt) {
    throw new ApplicationJobStoreInvariantError('Cancellation recovery requires its request and provisional result-retention boundary.');
  }
  const requestedAt = timestamp(run.cancellation.requestedAt, 'Job cancellation request time');
  const expiresAt = timestamp(run.resultExpiresAt, 'Job cancellation result expiry');
  const recovered = timestamp(recoveredAt, 'Job cancellation recovery time');
  return new Date(recovered + (expiresAt - requestedAt)).toISOString();
}

export class ApplicationJobLeaseLostError extends Error {
  readonly code: 'JOB_LEASE_LOST' = 'JOB_LEASE_LOST';

  constructor(readonly runId: string, readonly owner: string, readonly epoch: number) {
    super(`Job run ${runId} is no longer leased to ${owner} at epoch ${epoch}.`);
    this.name = new.target.name;
  }
}

export class ApplicationJobStoreInvariantError extends Error {
  readonly code: 'JOB_STORE_INVARIANT' = 'JOB_STORE_INVARIANT';

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

interface MutableJobRun {
  reference: ApplicationJobReference;
  input: object;
  inputDigest: string;
  admission: ApplicationAdmissionInvocationContextV1;
  events: ApplicationJobLifecycleFactContracts;
  phase: ApplicationJobStorePhase;
  attempt: number;
  maximumAttempts: number;
  admittedAt: string;
  availableAt: string;
  deadline?: string;
  idempotencyScope?: string;
  intentKey?: string;
  lease?: ApplicationJobLease;
  providerDispatch?: ApplicationJobProviderDispatchIntent;
  providerExecution?: ApplicationJobProviderExecution;
  providerCleanups?: ApplicationJobProviderExecution[];
  progress?: ApplicationJobProgressSnapshot<object>;
  progressDigest?: string;
  progressExpiresAt?: string;
  cancellation?: ApplicationJobCancellationReceipt;
  outcome?: ApplicationJobTerminalOutcome<object, object>;
  outcomeDigest?: string;
  terminalAt?: string;
  resultExpiresAt?: string;
}

export interface DeterministicApplicationJobStore extends ApplicationJobStore {
  snapshot(): readonly ApplicationJobStoredRun[];
  facts(): readonly ApplicationJobStoredFact[];
}

/**
 * Deterministic reference implementation of the durable Job state machine.
 * It deliberately serializes mutations so providers can differential-test
 * transactional admission, fencing, terminalization, and retention semantics.
 */
export function createDeterministicApplicationJobStore(): DeterministicApplicationJobStore {
  const runs = new Map<string, MutableJobRun>();
  const facts = new Map<string, ApplicationJobStoredFact>();
  const idempotency = new Map<string, string>();
  const leaseEpochs = new Map<string, number>();
  let mutation = Promise.resolve();

  const mutate = async <T>(operation: () => T | Promise<T>): Promise<T> => {
    const previous = mutation;
    let release!: () => void;
    mutation = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const required = (runId: string): MutableJobRun => {
    const run = runs.get(runId);
    if (!run) throw new ApplicationJobStoreInvariantError(`Job run ${runId} does not exist.`);
    return run;
  };

  const assertLease = (run: MutableJobRun, token: ApplicationJobLeaseToken): ApplicationJobLease => {
    const lease = run.lease;
    if (!lease || lease.owner !== token.owner || lease.epoch !== token.epoch) {
      throw new ApplicationJobLeaseLostError(run.reference.runId, token.owner, token.epoch);
    }
    return lease;
  };

  const freeze = (run: MutableJobRun): ApplicationJobStoredRun => structuredClone(run);

  const terminalize = (
    run: MutableJobRun,
    outcome: ApplicationJobTerminalOutcome<object, object>,
    terminalAt: string,
    resultExpiresAt: string,
  ): void => {
    if (run.phase === 'terminal') return;
    assertChronology(terminalAt, resultExpiresAt, 'Job result expiry');
    run.phase = 'terminal';
    run.outcome = structuredClone(outcome);
    run.outcomeDigest = digest(outcome);
    run.terminalAt = terminalAt;
    run.resultExpiresAt = resultExpiresAt;
    delete run.lease;
  };

  return {
    protocol: applicationJobStoreProtocol,
    async admit(value) {
      return mutate(() => {
        const inputDigest = digest(value.input);
        const intentKey = applicationJobAdmissionIntent(value);
        if (intentKey) {
          const matches = [...runs.values()].filter(run => run.intentKey === intentKey
            || (!run.intentKey && applicationJobLegacyIntentMatches(value, run)));
          const existing = matches[0];
          if (existing) {
            if (matches.length > 1 || existing.inputDigest !== inputDigest || existing.idempotencyScope !== value.idempotencyScope) {
              return { status: 'conflict', run: freeze(existing) };
            }
            existing.intentKey = intentKey;
            return { status: 'existing', run: freeze(existing) };
          }
        }
        if (value.idempotencyScope) {
          const existingId = idempotency.get(value.idempotencyScope);
          if (existingId) {
            const existing = required(existingId);
            return {
              status: existing.inputDigest === inputDigest ? 'existing' : 'conflict',
              run: freeze(existing),
            };
          }
        }
        if (runs.has(value.reference.runId)) {
          throw new ApplicationJobStoreInvariantError(`Job run ${value.reference.runId} already exists.`);
        }
        positiveInteger(value.maximumAttempts, 'Job maximumAttempts');
        const run: MutableJobRun = {
          reference: structuredClone(value.reference),
          input: structuredClone(value.input),
          inputDigest,
          admission: structuredClone(value.admission),
          events: structuredClone(value.events ?? defaultApplicationJobLifecycleFactContracts(value.reference.job)),
          phase: 'queued',
          attempt: 0,
          maximumAttempts: value.maximumAttempts,
          admittedAt: value.reference.admittedAt,
          availableAt: value.availableAt,
          ...(value.deadline ? { deadline: value.deadline } : {}),
          ...(value.idempotencyScope ? { idempotencyScope: value.idempotencyScope } : {}),
          ...(intentKey ? { intentKey } : {}),
        };
        runs.set(run.reference.runId, run);
        leaseEpochs.set(run.reference.runId, 0);
        if (value.idempotencyScope) idempotency.set(value.idempotencyScope, run.reference.runId);
        return { status: 'admitted', run: freeze(run) };
      });
    },
    async claim(request) {
      return mutate(() => {
        positiveInteger(request.leaseSeconds, 'Job leaseSeconds');
        if (!request.owner.trim()) throw new ApplicationJobStoreInvariantError('Job lease owner must be non-empty.');
        if (request.runId !== undefined && !request.runId.trim()) {
          throw new ApplicationJobStoreInvariantError('Job run ID must be non-empty when supplied.');
        }
        const now = timestamp(request.now, 'Job claim time');
        const eligible = [...runs.values()]
          .filter((run) => run.phase !== 'terminal')
          .filter((run) => !request.runId || run.reference.runId === request.runId)
          .filter((run) => !request.jobs || request.jobs.includes(run.reference.job))
          .filter((run) => Date.parse(run.availableAt) <= now)
          .filter((run) => run.phase === 'queued' || !run.lease || Date.parse(run.lease.expiresAt) <= now)
          .sort((left, right) => left.admittedAt.localeCompare(right.admittedAt) || left.reference.runId.localeCompare(right.reference.runId))[0];
        if (!eligible) return undefined;
        const epoch = (leaseEpochs.get(eligible.reference.runId) ?? 0) + 1;
        leaseEpochs.set(eligible.reference.runId, epoch);
        eligible.phase = 'running';
        eligible.attempt += 1;
        eligible.lease = {
          owner: request.owner,
          epoch,
          expiresAt: new Date(now + request.leaseSeconds * 1_000).toISOString(),
        };
        if (!facts.has(`${eligible.reference.runId}:started:1`)) {
          recordFact(facts, lifecycleFact(eligible, 'started', {
            run: eligible.reference,
            attempt: eligible.attempt,
            startedAt: request.now,
          }, request.now));
        }
        return freeze(eligible);
      });
    },
    async heartbeat(runId, token, nowValue, leaseSeconds) {
      return mutate(() => {
        positiveInteger(leaseSeconds, 'Job leaseSeconds');
        const run = required(runId);
        assertLease(run, token);
        if (run.phase === 'terminal') throw new ApplicationJobLeaseLostError(runId, token.owner, token.epoch);
        run.lease = {
          ...token,
          expiresAt: new Date(timestamp(nowValue, 'Job heartbeat time') + leaseSeconds * 1_000).toISOString(),
        };
        return freeze(run);
      });
    },
    async recordProgress(write) {
      return mutate(() => {
        const run = required(write.runId);
        assertLease(run, write.lease);
        if (run.phase === 'terminal') throw new ApplicationJobLeaseLostError(write.runId, write.lease.owner, write.lease.epoch);
        assertChronology(write.recordedAt, write.expiresAt, 'Job progress expiry');
        const snapshot: ApplicationJobProgressSnapshot<object> = {
          run: run.reference,
          sequence: (run.progress?.sequence ?? 0) + 1,
          recordedAt: write.recordedAt,
          value: structuredClone(write.value),
        };
        run.progress = snapshot;
        run.progressDigest = digest(write.value);
        run.progressExpiresAt = write.expiresAt;
        recordFact(facts, lifecycleFact(run, 'progressed', snapshot, write.recordedAt));
        return freeze(run);
      });
    },
    async retry(write) {
      return mutate(() => {
        const run = required(write.runId);
        assertLease(run, write.lease);
        if (run.phase === 'terminal') return freeze(run);
        if (run.attempt >= run.maximumAttempts) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} exhausted its ${run.maximumAttempts} attempts.`);
        }
        run.phase = 'queued';
        run.availableAt = write.availableAt;
        delete run.lease;
        delete run.providerDispatch;
        delete run.providerExecution;
        return freeze(run);
      });
    },
    async terminalize(write) {
      return mutate(() => {
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        assertLease(run, write.lease);
        terminalize(run, write.outcome, write.terminalAt, write.resultExpiresAt);
        recordTerminalFact(facts, run, write.outcome, write.terminalAt);
        return freeze(run);
      });
    },
    async cancel(write) {
      return mutate(() => {
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        assertChronology(write.requestedAt, write.resultExpiresAt, 'Cancelled Job result expiry');
        run.cancellation ??= {
          run: run.reference,
          requestedAt: write.requestedAt,
          ...(write.reason?.trim() ? { reason: write.reason.trim() } : {}),
        };
        run.resultExpiresAt ??= write.resultExpiresAt;
        if (run.phase === 'queued' && !write.awaitProviderConvergence && !run.providerDispatch && !run.providerExecution) {
          const outcome = {
            status: 'cancelled',
            ...(run.cancellation.reason ? { reason: run.cancellation.reason } : {}),
          } as const;
          terminalize(run, outcome, write.requestedAt, write.resultExpiresAt);
          recordTerminalFact(facts, run, outcome, write.requestedAt);
        }
        return freeze(run);
      });
    },
    async beginProviderDispatch(write) {
      return mutate(() => {
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        const dispatch = providerDispatch(write, run.providerDispatch);
        const expectedAttempt = run.phase === 'queued' ? run.attempt + 1 : Math.max(1, run.attempt);
        if (dispatch.attempt !== expectedAttempt) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} expected provider dispatch attempt ${expectedAttempt}, received ${dispatch.attempt}.`,
          );
        }
        if (run.providerExecution) {
          if (run.providerExecution.provider !== dispatch.provider || run.providerExecution.attempt !== dispatch.attempt) {
            throw new ApplicationJobStoreInvariantError(
              `Job run ${write.runId} already belongs to provider execution ${run.providerExecution.provider}/${run.providerExecution.attempt}.`,
            );
          }
          return freeze(run);
        }
        if (run.providerCleanups?.length) return freeze(run);
        if (run.cancellation && !run.providerDispatch) return freeze(run);
        const current = run.providerDispatch;
        if (current && Date.parse(current.expiresAt) > Date.parse(dispatch.startedAt)) {
          if (current.provider !== dispatch.provider || current.attempt !== dispatch.attempt) {
            throw new ApplicationJobStoreInvariantError(
              `Job run ${write.runId} has conflicting provider dispatch intent for attempt ${dispatch.attempt}.`,
            );
          }
          return freeze(run);
        }
        if (current && (current.provider !== dispatch.provider || current.attempt !== dispatch.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} has conflicting provider dispatch intent for attempt ${dispatch.attempt}.`,
          );
        }
        run.providerDispatch = dispatch;
        return freeze(run);
      });
    },
    async recordProviderExecution(write) {
      return mutate(() => {
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        const execution = providerExecution(write);
        const expectedAttempt = run.phase === 'queued' ? run.attempt + 1 : Math.max(1, run.attempt);
        if (execution.attempt !== expectedAttempt) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} expected provider execution attempt ${expectedAttempt}, received ${execution.attempt}.`,
          );
        }
        const current = run.providerExecution;
        if (current && (current.provider !== execution.provider
          || current.identity !== execution.identity
          || current.attempt !== execution.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} has conflicting provider execution identity for attempt ${execution.attempt}.`,
          );
        }
        const dispatch = run.providerDispatch;
        if (dispatch && (dispatch.provider !== execution.provider || dispatch.attempt !== execution.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} provider execution does not match its durable dispatch intent.`,
          );
        }
        if (dispatch && (!write.dispatch
          || dispatch.owner !== write.dispatch.owner
          || dispatch.epoch !== write.dispatch.epoch)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} rejected a stale provider dispatch completion.`,
          );
        }
        if (run.providerCleanups?.some((cleanup) => cleanup.provider === execution.provider
          && cleanup.identity === execution.identity)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} cannot adopt provider execution ${execution.provider}/${execution.identity} while that physical identity remains under cleanup custody.`,
          );
        }
        run.providerExecution = execution;
        delete run.providerDispatch;
        return freeze(run);
      });
    },
    async recordProviderCleanup(write) {
      return mutate(() => {
        const run = required(write.runId);
        const cleanup = providerExecution(write);
        if (run.providerExecution?.provider === cleanup.provider
          && run.providerExecution.identity === cleanup.identity) return freeze(run);
        const cleanups = run.providerCleanups ?? [];
        const existing = cleanups.find((candidate) => candidate.provider === cleanup.provider
          && candidate.identity === cleanup.identity);
        if (!existing) {
          cleanups.push(cleanup);
          run.providerCleanups = cleanups;
        }
        return freeze(run);
      });
    },
    async completeProviderCleanup(write) {
      return mutate(() => {
        const run = required(write.runId);
        const provider = write.provider.trim();
        const identity = write.identity.trim();
        if (!provider) throw new ApplicationJobStoreInvariantError('Job provider cleanup provider must be non-empty.');
        if (!identity) throw new ApplicationJobStoreInvariantError('Job provider cleanup identity must be non-empty.');
        const remaining = (run.providerCleanups ?? []).filter((candidate) =>
          candidate.provider !== provider || candidate.identity !== identity);
        if (remaining.length > 0) run.providerCleanups = remaining;
        else delete run.providerCleanups;
        return freeze(run);
      });
    },
    async recoveryCandidates(query) {
      await mutation;
      const now = timestamp(query.now, 'Job recovery query time');
      positiveInteger(query.limit, 'Job recovery query limit');
      if (query.after) timestamp(query.after.admittedAt, 'Job recovery cursor admission time');
      return [...runs.values()]
        .filter((run) => Boolean(run.providerCleanups?.length)
          || (run.phase !== 'terminal' && (run.cancellation
            || (run.phase === 'queued' && Date.parse(run.availableAt) <= now)
            || (run.phase === 'running' && Boolean(run.lease) && Date.parse(run.lease?.expiresAt ?? '') <= now))))
        .filter((run) => !query.after
          || run.admittedAt > query.after.admittedAt
          || (run.admittedAt === query.after.admittedAt && run.reference.runId > query.after.runId))
        .sort((left, right) => left.admittedAt.localeCompare(right.admittedAt)
          || left.reference.runId.localeCompare(right.reference.runId))
        .slice(0, query.limit)
        .map(freeze);
    },
    async recoverCancellation(write) {
      return mutate(() => {
        const recoveredAt = timestamp(write.recoveredAt, 'Job cancellation recovery time');
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        if (!run.cancellation) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} has no durable cancellation request to recover.`);
        }
        if (run.lease && Date.parse(run.lease.expiresAt) > recoveredAt) return freeze(run);
        if (run.providerDispatch) return freeze(run);
        const outcome = {
          status: 'cancelled',
          ...(run.cancellation.reason ? { reason: run.cancellation.reason } : {}),
        } as const;
        terminalize(run, outcome, write.recoveredAt, applicationJobRecoveredResultExpiry(run, write.recoveredAt));
        recordTerminalFact(facts, run, outcome, write.recoveredAt);
        return freeze(run);
      });
    },
    async recoverAttempt(write) {
      return mutate(() => {
        const recoveredAt = timestamp(write.recoveredAt, 'Job attempt recovery time');
        assertChronology(write.recoveredAt, write.resultExpiresAt, 'Job recovery result expiry');
        const run = required(write.runId);
        if (run.phase === 'terminal') return freeze(run);
        if (run.cancellation) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} must recover its cancellation before its attempt.`);
        }
        const queuedProviderAttempt = run.phase === 'queued' && run.providerExecution
          && run.providerExecution.attempt === run.attempt + 1
          ? run.providerExecution.attempt
          : undefined;
        if (run.phase === 'queued' && queuedProviderAttempt === undefined) return freeze(run);
        if (run.phase === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) > recoveredAt)) return freeze(run);
        const consumedAttempt = queuedProviderAttempt ?? run.attempt;
        if (consumedAttempt < run.maximumAttempts) {
          run.phase = 'queued';
          run.attempt = consumedAttempt;
          run.availableAt = write.recoveredAt;
          delete run.lease;
          delete run.providerDispatch;
          delete run.providerExecution;
          return freeze(run);
        }
        const outcome = {
          status: 'failed',
          failure: {
            kind: 'execution',
            code: 'JOB_EXECUTION_LOST',
            message: 'The provider workload terminated before the Job attempt committed a durable result.',
            retryable: false,
          },
        } as const;
        run.attempt = consumedAttempt;
        terminalize(run, outcome, write.recoveredAt, write.resultExpiresAt);
        recordTerminalFact(facts, run, outcome, write.recoveredAt);
        return freeze(run);
      });
    },
    async read(runId) {
      await mutation;
      const run = runs.get(runId);
      return run ? freeze(run) : undefined;
    },
    async purge(request) {
      return mutate(() => {
        const now = timestamp(request.now, 'Job purge time');
        let outcomes = 0;
        let progress = 0;
        for (const run of runs.values()) {
          if (run.outcome && run.resultExpiresAt && Date.parse(run.resultExpiresAt) <= now) {
            delete run.outcome;
            outcomes += 1;
          }
          if (run.progress && run.progressExpiresAt && Date.parse(run.progressExpiresAt) <= now) {
            delete run.progress;
            progress += 1;
          }
        }
        return { outcomes, progress };
      });
    },
    snapshot() {
      return [...runs.values()]
        .sort((left, right) => left.admittedAt.localeCompare(right.admittedAt) || left.reference.runId.localeCompare(right.reference.runId))
        .map(freeze);
    },
    facts() {
      return [...facts.values()]
        .sort((left, right) => left.recordedAt.localeCompare(right.recordedAt) || left.id.localeCompare(right.id))
        .map((fact) => structuredClone(fact));
    },
  };
}

export function applicationJobLifecycleFact(
  run: ApplicationJobStoredRun,
  kind: ApplicationJobLifecycleFactKind,
  payload: object,
  recordedAt: string,
): ApplicationJobStoredFact {
  return lifecycleFact(run, kind, payload, recordedAt);
}

export function defaultApplicationJobLifecycleFactContracts(jobId: string): ApplicationJobLifecycleFactContracts {
  const match = /^(.*)\.(v[1-9][0-9]*)$/u.exec(jobId);
  if (!match?.[1] || !match[2]) {
    throw new ApplicationJobStoreInvariantError(`Job ${jobId} does not have a versioned identity.`);
  }
  const name = match[1];
  const version = match[2];
  const contract = (kind: ApplicationJobLifecycleFactKind): ApplicationJobLifecycleFactContract => ({
    id: `jobs.${name}.${kind}.${version}`,
    name: `jobs.${name}.${kind}`,
    version,
  });
  return Object.freeze({
    started: contract('started'),
    progressed: contract('progressed'),
    succeeded: contract('succeeded'),
    failed: contract('failed'),
    cancelled: contract('cancelled'),
    timedOut: contract('timedOut'),
  });
}

function lifecycleFact(
  run: Pick<MutableJobRun, 'reference' | 'admission' | 'events'>,
  kind: ApplicationJobLifecycleFactKind,
  payload: object,
  recordedAt: string,
): ApplicationJobStoredFact {
  const contract = run.events[kind];
  const id = `${run.reference.runId}:${kind}:${kind === 'progressed' ? 'latest' : '1'}`;
  const envelope = {
    id,
    contract: { name: contract.name, version: contract.version },
    payload,
    recordedAt,
    correlationId: run.admission.correlationId,
    causationId: run.admission.causationId ?? run.admission.correlationId,
    partitionKey: run.reference.runId,
    source: { kind: 'job', id: run.reference.job },
    trustedContext: run.admission.trustedContext,
    ...(run.admission.authorizationReceipt
      ? { authorizationReceipt: run.admission.authorizationReceipt }
      : {}),
    ...(run.admission.trace?.traceparent
      ? { traceparent: run.admission.trace.traceparent }
      : {}),
  };
  return {
    id,
    kind,
    contract: structuredClone(contract),
    run: structuredClone(run.reference),
    partitionKey: run.reference.runId,
    payload: structuredClone(payload),
    envelope,
    contextDigest: run.admission.trustedContext.digest,
    recordedAt,
  };
}

function recordFact(
  facts: Map<string, ApplicationJobStoredFact>,
  fact: ApplicationJobStoredFact,
): void {
  if (fact.kind === 'progressed') {
    for (const [id, existing] of facts) {
      if (existing.kind === 'progressed' && existing.run.runId === fact.run.runId) facts.delete(id);
    }
  }
  const existing = facts.get(fact.id);
  if (existing && digest(existing) !== digest(fact)) {
    throw new ApplicationJobStoreInvariantError(`Job lifecycle fact ${fact.id} conflicts with its previously committed payload.`);
  }
  facts.set(fact.id, structuredClone(fact));
}

function recordTerminalFact(
  facts: Map<string, ApplicationJobStoredFact>,
  run: MutableJobRun,
  outcome: ApplicationJobTerminalOutcome<object, object>,
  completedAt: string,
): void {
  const payload = outcome.status === 'succeeded'
    ? { run: run.reference, completedAt, output: outcome.output }
    : outcome.status === 'failed'
      ? { run: run.reference, completedAt, failure: outcome.failure }
      : outcome.status === 'cancelled'
        ? { run: run.reference, completedAt, ...(outcome.reason ? { reason: outcome.reason } : {}) }
        : { run: run.reference, completedAt, deadline: outcome.deadline };
  recordFact(facts, lifecycleFact(run, outcome.status, payload, completedAt));
}

export function createApplicationJobReference(job: string, admittedAt: string, runId: string = randomUUID()): ApplicationJobReference {
  return {
    protocol: 'archimancy.jobRuntime/v1alpha1',
    job,
    runId,
    admittedAt,
  };
}

function digest(value: unknown): string {
  return `sha256:${createHash('sha256')
    .update(canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy))
    .digest('hex')}`;
}

function providerExecution(
  write: ApplicationJobProviderExecutionWrite,
): ApplicationJobProviderExecution {
  if (!write.provider.trim()) throw new ApplicationJobStoreInvariantError('Job provider execution provider must be non-empty.');
  if (!write.identity.trim()) throw new ApplicationJobStoreInvariantError('Job provider execution identity must be non-empty.');
  positiveInteger(write.attempt, 'Job provider execution attempt');
  timestamp(write.dispatchedAt, 'Job provider execution dispatch time');
  if (write.dispatch) {
    if (!write.dispatch.owner.trim()) {
      throw new ApplicationJobStoreInvariantError('Job provider dispatch completion owner must be non-empty.');
    }
    positiveInteger(write.dispatch.epoch, 'Job provider dispatch completion epoch');
  }
  return {
    provider: write.provider.trim(),
    identity: write.identity.trim(),
    attempt: write.attempt,
    dispatchedAt: write.dispatchedAt,
  };
}

function providerDispatch(
  write: ApplicationJobProviderDispatchWrite,
  current: ApplicationJobProviderDispatchIntent | undefined,
): ApplicationJobProviderDispatchIntent {
  if (!write.provider.trim()) throw new ApplicationJobStoreInvariantError('Job provider dispatch provider must be non-empty.');
  if (!write.owner.trim()) throw new ApplicationJobStoreInvariantError('Job provider dispatch owner must be non-empty.');
  positiveInteger(write.attempt, 'Job provider dispatch attempt');
  positiveInteger(write.leaseSeconds, 'Job provider dispatch leaseSeconds');
  const startedAt = timestamp(write.startedAt, 'Job provider dispatch start time');
  const epoch = (current?.epoch ?? 0) + 1;
  return {
    provider: write.provider.trim(),
    attempt: write.attempt,
    owner: write.owner.trim(),
    epoch,
    startedAt: write.startedAt,
    expiresAt: new Date(startedAt + write.leaseSeconds * 1_000).toISOString(),
  };
}

function timestamp(value: string, label: string): number {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new ApplicationJobStoreInvariantError(`${label} must be an ISO timestamp.`);
  return milliseconds;
}

function assertChronology(start: string, end: string, label: string): void {
  if (timestamp(end, label) <= timestamp(start, label)) {
    throw new ApplicationJobStoreInvariantError(`${label} must be later than its source transition.`);
  }
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) throw new ApplicationJobStoreInvariantError(`${label} must be a positive integer.`);
  return value;
}
