import { createHash } from 'node:crypto';
import {
  ApplicationDurableError,
  type ApplicationWorkflowExecutionFailure,
  type ApplicationWorkflowInvocationMetadata,
  type ApplicationWorkflowPhase,
  type ApplicationWorkflowProviderObservation,
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
  applicationWorkflowTelemetryMetadata,
  isApplicationDurableError,
} from '@archimancy/archimancy/workflow-runtime';
import { runApplicationEventLoopWork } from '@archimancy/archimancy/event-loop-health-probe';
import { actor, UserError } from 'rivetkit';
import { db, type RawAccess } from 'rivetkit/db';
import { Loop, workflow } from 'rivetkit/workflow';
import { compactRivetRunId } from './actor-key.js';
import { isRivetActorClosingError } from './rivet-errors.js';
import { createRivetWorkflowTaskSlots, type RivetWorkflowTaskSlots } from './task-slots.js';
import { isTransientRivetCapacityError, rivetRetryAfterHintMs } from './transient-capacity.js';

/**
 * One Rivet workflow actor per Archimancy workflow run (`[contract, runId]`).
 *
 * Uses `rivetkit/workflow` for durable step history, replay-on-restart without
 * duplicate step execution, zero-memory sleeps (`sleep`/`sleepUntil`), and
 * built-in Rivet Workflow Inspector visibility. Application metadata, child
 * lineage (for cancel cascades), and inbound signals live in the actor's
 * embedded SQLite database. Sensitive credentials and bearer tokens are never
 * stored in SQLite or actor state.
 */
export const rivetWorkflowRunProtocol = 'archimancy.rivetWorkflowRun/v1alpha1';

export interface RivetWorkflowStoredMetadata {
  readonly idempotencyKey?: string;
  readonly tenant?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  readonly priority?: 'low' | 'medium' | 'high';
  readonly trustedContext?: ApplicationWorkflowInvocationMetadata['trustedContext'];
  readonly causalPrincipal?: unknown;
  readonly telemetry?: unknown;
  readonly deliveryProof?: string;
  readonly providerAdmission?: string;
}

/**
 * Marks a deterministic contract/validation/schema failure that must fail the
 * step and workflow immediately without consuming retry attempts.
 */
export class RivetWorkflowNonRetryableError extends Error {
  readonly nonRetryable = true;

  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'RivetWorkflowNonRetryableError';
  }
}

export interface RivetWorkflowParentRef {
  readonly contract: string;
  readonly runId: string;
  readonly childKey: string;
}

export interface RivetWorkflowChildDoneEvent {
  readonly childKey: string;
  readonly childContract: string;
  readonly childRunId: string;
}

export interface RivetWorkflowStartRequest {
  readonly contract: string;
  readonly runId: string;
  readonly input: object;
  readonly metadata?: RivetWorkflowStoredMetadata;
  readonly workflowRevision?: string;
  readonly scheduledAt?: number;
  /** Optional wall-clock epoch ms after which this run expires without executing. */
  readonly expiresAt?: number;
  /**
   * Optional earliest wall-clock epoch ms at which this terminal run actor may be
   * destroyed (`0` explicitly declares no replay-window floor). When omitted on
   * legacy rows (`NULL`), a conservative 7-day replay floor applies.
   */
  readonly retainUntilMs?: number;
  readonly parentRef?: RivetWorkflowParentRef;
  /** True when the caller supplied an explicit deterministic `runId` that may be shared across multiple parents or observers. */
  readonly sharedRunId?: boolean;
}

export interface RivetWorkflowStartResult {
  readonly runId: string;
  readonly admittedAt: string;
  readonly alreadyExisted: boolean;
}

export interface RivetWorkflowObservationRecord {
  readonly contract: string;
  readonly runId: string;
  readonly workflowRevision: string;
  readonly phase: ApplicationWorkflowPhase;
  readonly progress?: unknown;
  readonly result?: object;
  readonly error?: ApplicationWorkflowExecutionFailure;
  readonly durableError?: { readonly name: string; readonly payload: object; readonly message: string };
  readonly admittedAt: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly continuedToRunId?: string;
}

export const defaultRivetWorkflowStepTimeoutMs = 300_000;

/**
 * Threshold above which serialized step or child outputs spill into the actor's
 * embedded SQLite `archimancy_wf_step_blobs` table instead of RivetKit's KV store,
 * avoiding per-entry KV value size limits on large workflow payloads.
 */
export const rivetWorkflowSqliteBlobSpillThresholdBytes = 16_384;

const defaultChildAwaitFallbackBackoffMs: readonly number[] = [500, 1_000, 2_000, 5_000, 10_000];

/**
 * A waiting parent wakes when its child pushes completion to the parent's
 * queue. Every wake replays the parent's handler from history, so a polling
 * fallback costs one full replay per tick. With the push available the
 * fallback only covers a push that was never delivered, and runs this rarely.
 */
const childWakeRecheckConcurrency = 8;
const defaultPushedChildAwaitFallbackMs = 300_000;

/** Attempts to deliver a child's completion to its waiting parent. */
const childDoneDeliveryAttempts = 3;

/**
 * Parses an execution timeout specification (milliseconds number or duration
 * string such as `'60s'`, `'5m'`, `'8760h'`, `'500ms'`) into milliseconds for
 * RivetKit `ctx.step({ timeout })`. Returns `0` / `Infinity` as-is (RivetKit
 * treats them as no step timeout) and `undefined` for missing/unparseable input.
 */
export function parseRivetWorkflowTimeoutMs(value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
    if (Number.isFinite(value) && value >= 0) return Math.round(value);
    return undefined;
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/iu.exec(trimmed);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1_000 : unit === 'm' ? 60_000 : 3_600_000;
  return Math.round(amount * multiplier);
}

export interface RivetWorkflowStepOptions {
  /** Retries after the first attempt (default 3): `retries: 2` allows three attempts in all. */
  readonly retries?: number;
  /** The wait before retry `n` is `min(retryBackoffMaxMs, retryBackoffBaseMs * retryBackoffFactor ** n)`. */
  readonly retryBackoffBaseMs?: number;
  /** Growth of the wait from one retry to the next (default 2). */
  readonly retryBackoffFactor?: number;
  readonly retryBackoffMaxMs?: number;
  /**
   * Execution timeout in milliseconds for one attempt (0 or Infinity disables
   * it). An attempt that exceeds it fails and is retried like any other
   * failure while retries remain.
   */
  readonly timeoutMs?: number;
  /**
   * This step is the run's whole body (a single-step workflow). Failures then
   * name the workflow the author declared instead of the step's internal key.
   */
  readonly wholeRun?: boolean;
}

const defaultRivetWorkflowStepRetries = 3;
const defaultRivetWorkflowStepBackoff = { baseMs: 100, factor: 2, maxMs: 30_000 } as const;

/**
 * The wait before retry `retry` (1 for the first retry) of a step:
 * `min(maxMs, baseMs * factor ** retry)`. With a one-second base this is the
 * `factor ** retry` seconds, capped at `maxSeconds`, that the workflow
 * transport's `backoff: { factor, maxSeconds }` means on every engine.
 */
export function rivetWorkflowStepRetryDelayMs(retry: number, options: RivetWorkflowStepOptions = {}): number {
  const baseMs = nonNegativeFinite(options.retryBackoffBaseMs) ?? defaultRivetWorkflowStepBackoff.baseMs;
  const factor = options.retryBackoffFactor !== undefined && Number.isFinite(options.retryBackoffFactor)
    && options.retryBackoffFactor >= 1
    ? options.retryBackoffFactor
    : defaultRivetWorkflowStepBackoff.factor;
  const maxMs = nonNegativeFinite(options.retryBackoffMaxMs) ?? defaultRivetWorkflowStepBackoff.maxMs;
  return Math.round(Math.min(maxMs, baseMs * factor ** retry));
}

/** Retries after the first attempt; an absent or invalid count keeps the default. */
export function rivetWorkflowStepRetries(options: RivetWorkflowStepOptions | undefined): number {
  const retries = options?.retries;
  return retries !== undefined && Number.isSafeInteger(retries) && retries >= 0
    ? retries
    : defaultRivetWorkflowStepRetries;
}

/**
 * Retries a step may spend on Rivet engine capacity refusals (storage
 * overload, no connected node, a stream describe that timed out) before such
 * a failure counts against the author's `retries`. With the default backoff
 * they cover roughly five to eleven minutes: long enough for an engine
 * restart and its reconnect wave to settle.
 */
export const rivetWorkflowStepTransientRetries = 16;
const defaultRivetWorkflowTransientBackoff = { baseMs: 1_000, factor: 2, maxMs: 60_000 } as const;

/**
 * The wait before transient-capacity retry `retry` (1 for the first) of a
 * step: the ceiling `min(60 s, 1 s * 2 ** (retry - 1))` scaled into
 * `[0.5, 1]` by jitter derived from `seed`, never below the engine's own
 * `retry_after_ms` hint. The jitter is a pure function of the seed (the run,
 * step and attempt) so concurrent runs spread out while one run's schedule is
 * reproducible.
 */
export function rivetWorkflowTransientRetryDelayMs(
  retry: number,
  options: { readonly seed: string; readonly retryAfterMs?: number },
): number {
  const { baseMs, factor, maxMs } = defaultRivetWorkflowTransientBackoff;
  const normalizedRetry = Math.max(1, Math.floor(retry));
  const ceiling = Math.min(maxMs, baseMs * factor ** Math.min(normalizedRetry - 1, 16));
  const jittered = ceiling * (0.5 + 0.5 * seededFraction(options.seed));
  const hint = options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0
    ? Math.min(maxMs, options.retryAfterMs)
    : 0;
  return Math.round(Math.max(hint, jittered));
}

/** FNV-1a over the seed's UTF-16 code units, mapped into `[0, 1)`. */
function seededFraction(seed: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
}

function nonNegativeFinite(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * A failed attempt RivetKit has finished with. Archimancy owns the step retry
 * schedule, so each attempt is a RivetKit step with no retries of its own; a
 * thrown or timed-out attempt surfaces as this error and the caller decides
 * whether another attempt follows.
 */
function isRivetWorkflowAttemptFailure(cause: unknown): boolean {
  return cause instanceof Error && cause.name === 'StepExhaustedError';
}

export interface RivetWorkflowWaitForOptions {
  readonly timeoutMs?: number;
}

export interface RivetWorkflowChildOptions {
  readonly key?: string;
  readonly runId?: string;
  readonly metadata?: ApplicationWorkflowInvocationMetadata;
  readonly pollIntervalMs?: number;
  /**
   * A detached child only: start it this many milliseconds after the spawn commits. The child run exists at once
   * and waits on the engine's durable timer (no worker memory, cancellable), so the delay survives restarts.
   */
  readonly startAfterMs?: number;
}

export interface RivetWorkflowContinueAsNewOptions {
  readonly runId?: string;
  readonly metadata?: ApplicationWorkflowInvocationMetadata;
  /** Start the next run this many milliseconds after this one finishes, on the engine's durable timer. */
  readonly afterMs?: number;
}

/** The absolute start of a run delayed by `delayMs` from now, or nothing for an immediate start. */
function delayedRunStart(delayMs: number | undefined): { readonly scheduledAt?: number } {
  if (delayMs === undefined) return {};
  if (!Number.isSafeInteger(delayMs) || delayMs <= 0) {
    throw new Error('Workflow run start delay must be a positive whole number of milliseconds.');
  }
  return { scheduledAt: Date.now() + delayMs };
}

export interface RivetWorkflowExecutionContext<TInput extends object = object> {
  readonly contract: string;
  readonly runId: string;
  readonly input: TInput;
  readonly metadata: RivetWorkflowStoredMetadata;
  readonly signal: AbortSignal;
  readonly attempt: number;
  readonly cancelled: boolean;
  /**
   * History-backed durable timestamp (`archimancy:now#<seq>`). Returns the exact
   * same `Date` on every replay wake so workflows deriving child idempotency
   * keys or branches from time remain deterministic across replays.
   */
  now(): Promise<Date>;
  rethrowIfCancelled(error: unknown): void;
  step<T>(name: string, fn: () => Promise<T> | T, options?: RivetWorkflowStepOptions): Promise<T>;
  sleep(name: string, durationMs: number): Promise<void>;
  sleepUntil(name: string, at: Date): Promise<void>;
  waitFor<TPayload extends object = object>(signalName: string, options?: RivetWorkflowWaitForOptions): Promise<TPayload | undefined>;
  child<TChildInput extends object, TChildOutput extends object>(
    contract: string,
    input: TChildInput,
    options?: RivetWorkflowChildOptions,
  ): Promise<TChildOutput>;
  spawnDetachedChild<TChildInput extends object>(
    contract: string,
    input: TChildInput,
    options?: RivetWorkflowChildOptions,
  ): Promise<{ readonly runId: string }>;
  continueAsNew(nextInput: TInput, options?: RivetWorkflowContinueAsNewOptions): Promise<never>;
  reportProgress(progress: unknown): Promise<void>;
}

export type RivetWorkflowHandler<TInput extends object = object, TOutput extends object = object> = (
  context: RivetWorkflowExecutionContext<TInput>,
) => Promise<TOutput>;

export interface RivetWorkflowActorCallbacks {
  readonly execute: (contract: string, context: RivetWorkflowExecutionContext) => Promise<object>;
  readonly startChild: (request: RivetWorkflowStartRequest) => Promise<RivetWorkflowStartResult>;
  readonly observeChild: (contract: string, runId: string) => Promise<RivetWorkflowObservationRecord | undefined>;
  readonly cancelChild: (contract: string, runId: string) => Promise<void>;
  readonly notifyChildDone?: (
    parentContract: string,
    parentRunId: string,
    event: RivetWorkflowChildDoneEvent,
  ) => Promise<void>;
  readonly ackChildSettled?: (contract: string, runId: string) => Promise<void | boolean>;
}

/**
 * Strips non-serializable symbols and any credential-bearing fields before
 * persisting workflow metadata in actor SQLite (safe for Rivet Inspector).
 */
export function sanitizeWorkflowMetadataForStorage(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
): RivetWorkflowStoredMetadata {
  if (!metadata) return {};
  const causalPrincipal = metadata[applicationWorkflowCausalPrincipalMetadata];
  const telemetry = metadata[applicationWorkflowTelemetryMetadata];
  const deliveryProof = metadata[applicationWorkflowDeliveryProofMetadata];
  const providerAdmission = metadata[applicationWorkflowProviderAdmissionMetadata];
  return {
    ...(metadata.idempotencyKey ? { idempotencyKey: metadata.idempotencyKey } : {}),
    ...(metadata.tenant ? { tenant: metadata.tenant } : {}),
    ...(metadata.correlationId ? { correlationId: metadata.correlationId } : {}),
    ...(metadata.causationId ? { causationId: metadata.causationId } : {}),
    ...(metadata.traceparent ? { traceparent: metadata.traceparent } : {}),
    ...(metadata.priority ? { priority: metadata.priority } : {}),
    ...(metadata.trustedContext ? { trustedContext: metadata.trustedContext } : {}),
    ...(causalPrincipal ? { causalPrincipal } : {}),
    ...(telemetry ? { telemetry } : {}),
    ...(typeof deliveryProof === 'string' && deliveryProof.length > 0 ? { deliveryProof } : {}),
    ...(typeof providerAdmission === 'string' && providerAdmission.length > 0 ? { providerAdmission } : {}),
  };
}

interface DurableErrorEnvelope {
  readonly __archimancyDurableError: true;
  readonly name: string;
  readonly payload: object;
  readonly message: string;
}

interface NonRetryableErrorEnvelope {
  readonly __archimancyNonRetryableError: true;
  readonly message: string;
}

/**
 * An attempt that failed on a Rivet engine capacity refusal. Recorded as the
 * attempt's result so replay reaches the same retry decision.
 */
interface TransientCapacityEnvelope {
  readonly __archimancyTransientCapacityError: true;
  readonly message: string;
  readonly retryAfterMs?: number;
}

interface SqliteBlobEnvelope {
  readonly __archimancySqliteBlobKey: string;
}

/**
 * A detached run a step asked for, started once the step closes. It holds what the start stores, never the caller's
 * live options: a step's outcome is recorded data.
 */
interface DeferredDetachedStart {
  readonly contract: string;
  readonly input: object;
  readonly key?: string;
  readonly runId?: string;
  readonly startAfterMs?: number;
  readonly metadata: RivetWorkflowStoredMetadata;
}

/**
 * A step's value with the detached runs it asked for. Recorded as the step's outcome, so a replay starts the same
 * runs after the step without running it again.
 */
interface DetachedStartsEnvelope {
  readonly __archimancyDetachedStarts: readonly DeferredDetachedStart[];
  readonly value: unknown;
}

function isDetachedStartsEnvelope(value: unknown): value is DetachedStartsEnvelope {
  return value !== null && typeof value === 'object' && Array.isArray(Reflect.get(value, '__archimancyDetachedStarts'));
}

function isDurableErrorEnvelope(value: unknown): value is DurableErrorEnvelope {
  return value !== null && typeof value === 'object' && Reflect.get(value, '__archimancyDurableError') === true;
}

function isNonRetryableErrorEnvelope(value: unknown): value is NonRetryableErrorEnvelope {
  return value !== null && typeof value === 'object' && Reflect.get(value, '__archimancyNonRetryableError') === true;
}

function isTransientCapacityEnvelope(value: unknown): value is TransientCapacityEnvelope {
  return value !== null && typeof value === 'object' && Reflect.get(value, '__archimancyTransientCapacityError') === true;
}

function isSqliteBlobEnvelope(value: unknown): value is SqliteBlobEnvelope {
  return (
    value !== null
    && typeof value === 'object'
    && typeof Reflect.get(value, '__archimancySqliteBlobKey') === 'string'
  );
}

class WorkflowContinueAsNewSentinel extends Error {
  constructor(readonly nextRunId: string) {
    super(`Workflow continued as new run ${nextRunId}`);
    this.name = 'WorkflowContinueAsNewSentinel';
  }
}

class WorkflowCancelledSentinel extends Error {
  constructor() {
    super('Workflow run was cancelled.');
    this.name = 'WorkflowCancelledSentinel';
  }
}

/**
 * Internal control-flow exceptions thrown by `@rivetkit/workflow-engine` to
 * suspend a workflow for sleeps, message waits, actor eviction, or retryable
 * step backoff. These must always propagate uncaught to the workflow runner so
 * Rivet schedules the wake/retry instead of recording a terminal failure.
 *
 * `HistoryDivergedError` is deliberately EXCLUDED: replay divergence is a
 * terminal non-determinism defect that must be logged loudly, recorded in
 * `archimancy_wf_meta` as `Failed` (`WORKFLOW_HISTORY_DIVERGED`), and propagated
 * to terminate the run instead of being swallowed silently.
 */
const rivetWorkflowControlErrorNames: ReadonlySet<string> = new Set([
  'SleepError',
  'MessageWaitError',
  'EvictedError',
  'StepFailedError',
  'EntryInProgressError',
  'RollbackCheckpointError',
  'RollbackStopError',
]);

const childCancelConcurrency = 8;
const childCancelTimeoutMs = 5_000;
const childCancelTotalTimeoutMs = 25_000;
const childCancelDrainMaxRounds = 5;
const childCancelDrainRetryDelayMs = 30_000;
const childCancelDrainMaxRetryDelayMs = 300_000;
const childCancelMaxAlarmRetries = 8;

type ChildCancelAttemptOutcome = 'completed' | 'timed-out';

interface PendingCancelledChild {
  readonly childKey?: string;
  readonly contract: string;
  readonly runId: string;
}

function cancelChildWithTimeout(
  cancelChild: (contract: string, runId: string) => Promise<void>,
  contract: string,
  runId: string,
  timeoutMs: number,
): Promise<ChildCancelAttemptOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    cancelChild(contract, runId).then((): ChildCancelAttemptOutcome => 'completed'),
    new Promise<ChildCancelAttemptOutcome>((resolve) => {
      timer = setTimeout(() => resolve('timed-out'), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function listPendingCancelledChildren(database: Pick<RawAccess, 'execute'>): Promise<readonly PendingCancelledChild[]> {
  const childRows = await database.execute(
    `SELECT c.child_key, c.contract, c.run_id FROM archimancy_wf_children c
      LEFT JOIN archimancy_wf_children_settled s ON s.child_key = c.child_key
     WHERE s.child_key IS NULL AND c.cancel_dispatched = 0`,
  );
  return childRows.map((entry) => ({
    ...(entry.child_key !== undefined && entry.child_key !== null ? { childKey: text(entry.child_key) } : {}),
    contract: text(entry.contract),
    runId: text(entry.run_id),
  }));
}

async function markChildCancelDispatched(database: RawAccess, childKey: string | undefined): Promise<void> {
  if (childKey === undefined) return;
  await database.execute(
    'UPDATE archimancy_wf_children SET cancel_dispatched = 1 WHERE child_key = ?',
    childKey,
  );
}

/** @internal Exposed for deterministic workflow error classification tests. */
export function isRivetWorkflowHistoryDivergedError(cause: unknown): boolean {
  return cause instanceof Error && cause.name === 'HistoryDivergedError';
}

/** @internal Exposed for deterministic replay-divergence diagnostic tests. */
export function logRivetWorkflowHistoryDiverged(options: {
  readonly contract: string;
  readonly runId: string;
  readonly attempt: number;
  readonly persistedWorkflowRevision?: string;
  readonly activeWorkflowRevision?: string;
  readonly cause: unknown;
}): void {
  const rawMessage = options.cause instanceof Error ? options.cause.message : String(options.cause);
  const errorMessage = rawMessage.length > 1_024 ? `${rawMessage.slice(0, 1_021)}...` : rawMessage;
  console.error(JSON.stringify({
    event: 'archimancy-rivet-workflow-history-diverged',
    contract: options.contract,
    runId: options.runId,
    attempt: options.attempt,
    ...(options.persistedWorkflowRevision !== undefined
      ? { persistedWorkflowRevision: options.persistedWorkflowRevision }
      : {}),
    ...(options.activeWorkflowRevision !== undefined
      ? { activeWorkflowRevision: options.activeWorkflowRevision }
      : {}),
    errorName: options.cause instanceof Error ? options.cause.name : 'HistoryDivergedError',
    errorMessage,
  }));
}

/** @internal Exposed for deterministic workflow revision-change diagnostic tests. */
export function logRivetWorkflowRevisionChanged(options: {
  readonly contract: string;
  readonly runId: string;
  readonly persistedWorkflowRevision: string;
  readonly activeWorkflowRevision: string;
}): void {
  console.warn(JSON.stringify({
    event: 'archimancy-rivet-workflow-revision-changed',
    contract: options.contract,
    runId: options.runId,
    persistedWorkflowRevision: options.persistedWorkflowRevision,
    activeWorkflowRevision: options.activeWorkflowRevision,
  }));
}

/** @internal Formats a terminal history-divergence error message with revision context. */
export function formatRivetWorkflowHistoryDivergedMessage(
  cause: unknown,
  persistedWorkflowRevision?: string,
  activeWorkflowRevision?: string,
): string {
  const baseMessage = cause instanceof Error ? cause.message : String(cause);
  const details: string[] = [];
  if (persistedWorkflowRevision !== undefined) {
    details.push(`persistedWorkflowRevision=${persistedWorkflowRevision}`);
  }
  if (activeWorkflowRevision !== undefined) {
    details.push(`activeWorkflowRevision=${activeWorkflowRevision}`);
  }
  return details.length > 0 ? `${baseMessage} [${details.join(', ')}]` : baseMessage;
}

function logRivetWorkflowAttemptFailure(options: {
  readonly contract: string;
  readonly runId: string;
  readonly step?: string;
  readonly attempt: number;
  readonly terminal?: boolean;
  readonly transient?: boolean;
  readonly cause: unknown;
}): void {
  const errorName = options.cause instanceof Error ? options.cause.name : typeof options.cause;
  const rawCode = options.cause && typeof options.cause === 'object' ? Reflect.get(options.cause, 'code') : undefined;
  const errorCode = typeof rawCode === 'string' && rawCode.length > 0 ? rawCode : undefined;
  const rawMessage = options.cause instanceof Error ? options.cause.message : String(options.cause);
  const errorMessage = rawMessage.length > 1_024 ? `${rawMessage.slice(0, 1_021)}...` : rawMessage;
  console.error(JSON.stringify({
    event: 'archimancy-rivet-workflow-attempt-failed',
    contract: options.contract,
    runId: options.runId,
    ...(options.step ? { step: options.step } : {}),
    attempt: options.attempt,
    ...(options.terminal ? { terminal: true } : {}),
    ...(options.transient ? { transient: true } : {}),
    errorName,
    ...(errorCode ? { errorCode } : {}),
    errorMessage,
  }));
}

/** @internal Exposed for deterministic workflow error classification tests. */
export function isRivetWorkflowControlError(cause: unknown): boolean {
  return cause instanceof Error && rivetWorkflowControlErrorNames.has(cause.name);
}

export async function recoverWorkflowWakeups(
  database: RawAccess,
  queue: { send(name: string, body: unknown): Promise<unknown> },
  vars: { readonly cancelController: AbortController },
  row: WorkflowMetaRow,
  nowMs: number = Date.now(),
): Promise<readonly string[]> {
  const sent: string[] = [];
  if (row.cancelled) {
    if (!vars.cancelController.signal.aborted) {
      vars.cancelController.abort();
    }
    if (!isTerminalPhase(row.phase) && !row.cancelQueued) {
      await queue.send('__archimancy_cancel', { cancelled: true });
      await database.execute('UPDATE archimancy_wf_meta SET cancel_queued = 1 WHERE id = 1');
      sent.push('__archimancy_cancel');
    }
    return sent;
  }
  if (isTerminalPhase(row.phase)) {
    return sent;
  }
  if (row.phase === 'Admitted' && row.startedAt === undefined) {
    if (row.initQueued) return sent;
    if (row.expiresAt !== undefined && row.expiresAt <= nowMs) return sent;
    if (row.scheduledAt !== undefined && row.scheduledAt > nowMs) return sent;
    await queue.send('__archimancy_init', { kind: 'start' });
    await database.execute('UPDATE archimancy_wf_meta SET init_queued = 1 WHERE id = 1');
    sent.push('__archimancy_init');
    return sent;
  }
  if (row.phase === 'Running') {
    const pendingSignals = await database.execute(
      'SELECT signal_name, MAX(seq) AS max_seq FROM archimancy_wf_signals WHERE consumed = 0 AND wake_sent = 0 GROUP BY signal_name ORDER BY signal_name ASC',
    );
    for (const signalRow of pendingSignals) {
      const signalName = text(signalRow.signal_name);
      const maxSeq = signalRow.max_seq !== undefined && signalRow.max_seq !== null ? integer(signalRow.max_seq) : 0;
      await queue.send('__archimancy_signal', { signal: signalName });
      await database.execute(
        'UPDATE archimancy_wf_signals SET wake_sent = 1 WHERE signal_name = ? AND seq <= ? AND wake_sent = 0',
        signalName,
        maxSeq,
      );
      sent.push('__archimancy_signal');
    }
  }
  return sent;
}

export type RivetWorkflowReclaimReason = 'missing' | 'not-terminal' | 'pending-child-cancels' | 'already-empty';

export interface RivetWorkflowReclaimResult {
  readonly reclaimed: boolean;
  readonly rowsDeleted: number;
  readonly reason?: RivetWorkflowReclaimReason;
}

export type RivetWorkflowCompactionReason =
  | 'missing'
  | 'not-terminal'
  | 'already-compacted'
  | 'missing-finished-at'
  | 'not-expired'
  | 'pending-child-cancels'
  | 'disabled';

export interface RivetWorkflowCompactionResult {
  readonly compacted: boolean;
  readonly rowsDeleted?: number;
  readonly reason?: RivetWorkflowCompactionReason;
}

/**
 * Synchronously reclaims internal execution tables (`archimancy_wf_step_blobs`,
 * `archimancy_wf_signals`, `archimancy_wf_children`, `archimancy_wf_children_settled`,
 * `archimancy_wf_settled_child_outcomes`, `archimancy_wf_parent`) once a workflow run
 * is terminal and any cancelled child drains have finished. Preserves
 * `archimancy_wf_meta` completely intact so `observe()` and idempotent `startRun()`
 * remain unchanged, and never touches `_rivet_wf_kv`.
 */
export async function reclaimTerminalWorkflowExecutionTables(
  database: Pick<RawAccess, 'execute'>,
): Promise<RivetWorkflowReclaimResult> {
  const row = await readMetaRow(database);
  if (!row) return { reclaimed: false, rowsDeleted: 0, reason: 'missing' };
  if (!isTerminalPhase(row.phase)) return { reclaimed: false, rowsDeleted: 0, reason: 'not-terminal' };
  if (row.phase === 'Cancelled') {
    const pending = await listPendingCancelledChildren(database);
    if (pending.length > 0) {
      return { reclaimed: false, rowsDeleted: 0, reason: 'pending-child-cancels' };
    }
  }
  const countRows = await database.execute(
    `SELECT
      (SELECT count(*) FROM archimancy_wf_step_blobs) +
      (SELECT count(*) FROM archimancy_wf_signals) +
      (SELECT count(*) FROM archimancy_wf_children) +
      (SELECT count(*) FROM archimancy_wf_children_settled) +
      (SELECT count(*) FROM archimancy_wf_settled_child_outcomes) +
      (SELECT count(*) FROM archimancy_wf_parent) AS total`,
  );
  const total = countRows[0] ? integer(countRows[0].total) : 0;
  if (total === 0) return { reclaimed: false, rowsDeleted: 0, reason: 'already-empty' };
  await database.execute('DELETE FROM archimancy_wf_step_blobs');
  await database.execute('DELETE FROM archimancy_wf_signals');
  await database.execute('DELETE FROM archimancy_wf_children');
  await database.execute('DELETE FROM archimancy_wf_children_settled');
  await database.execute('DELETE FROM archimancy_wf_settled_child_outcomes');
  await database.execute('DELETE FROM archimancy_wf_parent');
  return { reclaimed: true, rowsDeleted: total };
}

/**
 * Best-effort SQLite `VACUUM` executed outside any explicit transaction to return
 * deleted pages from the freelist back to disk/cold-store. Never throws.
 */
export async function tryVacuumWorkflowDatabase(
  database: Pick<RawAccess, 'execute'>,
): Promise<boolean> {
  try {
    await database.execute('VACUUM');
    return true;
  } catch {
    return false;
  }
}

/**
 * Opt-in delayed compaction that clears `input_json`, `metadata_json`, and
 * `progress_json` from `archimancy_wf_meta` after `retentionMs` has elapsed
 * since `finishedAt` (and reclaims any remaining execution tables). Preserves
 * terminal `phase`, `result`, `error`, `durableError`, timestamps, and
 * `continuedToRunId` for `observe()` and idempotent `startRun()`.
 */
export async function compactTerminalWorkflowRun(
  database: Pick<RawAccess, 'execute'>,
  options: {
    readonly retentionMs: number;
    readonly workflowRetentionMs?: number;
    readonly nowMs?: number;
  },
): Promise<RivetWorkflowCompactionResult> {
  if (!Number.isSafeInteger(options.retentionMs) || options.retentionMs < 1) {
    throw new Error(`Rivet completedRunRetentionMs must be a positive integer; got ${String(options.retentionMs)}.`);
  }
  const effectiveCompactionMs = options.workflowRetentionMs !== undefined
    ? Math.min(options.retentionMs, options.workflowRetentionMs)
    : options.retentionMs;
  const nowMs = options.nowMs ?? Date.now();
  const row = await readMetaRow(database);
  if (!row) return { compacted: false, reason: 'missing' };
  if (!isTerminalPhase(row.phase)) return { compacted: false, reason: 'not-terminal' };
  if (row.compactedAt !== undefined) return { compacted: false, reason: 'already-compacted' };
  const finishedAtMs = row.finishedAt !== undefined ? Date.parse(row.finishedAt) : Number.NaN;
  if (!Number.isFinite(finishedAtMs)) return { compacted: false, reason: 'missing-finished-at' };
  const settledReady = row.parentSettledAt !== undefined
    && nowMs >= row.parentSettledAt + rivetSettledChildDestroyGraceMs;
  if (!settledReady && nowMs < finishedAtMs + effectiveCompactionMs) {
    return { compacted: false, reason: 'not-expired' };
  }
  const reclaimed = await reclaimTerminalWorkflowExecutionTables(database);
  if (reclaimed.reason === 'pending-child-cancels') {
    return { compacted: false, reason: 'pending-child-cancels' };
  }
  await database.execute(
    `UPDATE archimancy_wf_meta
     SET input_json = '{}', metadata_json = '{}', progress_json = NULL, compacted_at = ?
     WHERE id = 1`,
    nowMs,
  );
  return { compacted: true, rowsDeleted: reclaimed.rowsDeleted };
}

/** Default short sleep timeout (10s) so idle workflow and idempotency actors hibernate promptly instead of staying resident until drain eviction. */
export const rivetDefaultWorkflowActorSleepTimeoutMs = 10_000;
/** Default retention window (1 hour) before terminal workflow run actors compact payload/step metadata (actor destruction still honors `retainUntil` and the 7-day replay floor). */
export const rivetDefaultCompletedRunRetentionMs = 60 * 60 * 1_000;
/** Conservative 7-day replay floor matching `defaultReplayWindowSeconds` for legacy runs (`retain_until IS NULL`) and deterministic child/continuation runs. */
export const rivetDefaultReplayFloorMs = 7 * 24 * 60 * 60 * 1_000;
/** Short grace period before a parent-settled terminal child actor destroys itself via alarm. */
export const rivetSettledChildDestroyGraceMs = 1_000;
/** Retry delay when `c.destroy()` is unavailable or fails during `compactCompletedRun`. */
export const rivetDestroyRetryDelayMs = 60_000;
/** Short defer before calling `c.destroy()` after a scheduled alarm action returns so RivetKit commits alarm metadata cleanly before actor teardown. */
export const rivetDeferredDestroyDelayMs = 25;
/** Minimum configurable opt-in terminal workflow / idempotency retention window (60 seconds). */
export const rivetMinRetentionSeconds = 60;
/** Maximum configurable opt-in terminal workflow / idempotency retention window (365 days). */
export const rivetMaxRetentionSeconds = 365 * 24 * 60 * 60;

function effectiveDestroyAtMs(
  row: Pick<WorkflowMetaRow, 'finishedAt' | 'retainUntil' | 'parentSettledAt'>,
  completedRunRetentionMs: number,
  workflowRetentionMs?: number,
): number | undefined {
  if (row.parentSettledAt !== undefined) {
    return row.parentSettledAt + rivetSettledChildDestroyGraceMs;
  }
  const finishedAtMs = row.finishedAt !== undefined ? Date.parse(row.finishedAt) : Number.NaN;
  if (!Number.isFinite(finishedAtMs)) return undefined;
  const retentionDeadlineMs = finishedAtMs + completedRunRetentionMs;
  if (workflowRetentionMs !== undefined) {
    const ceilingMs = finishedAtMs + workflowRetentionMs;
    const storedFloorMs = row.retainUntil !== undefined
      ? Math.min(row.retainUntil, ceilingMs)
      : ceilingMs;
    return Math.min(Math.max(retentionDeadlineMs, storedFloorMs), ceilingMs);
  }
  if (row.retainUntil !== undefined) {
    return Math.max(retentionDeadlineMs, row.retainUntil);
  }
  return Math.max(retentionDeadlineMs, finishedAtMs + rivetDefaultReplayFloorMs);
}

function tryDestroyActor(context: { readonly destroy?: () => void }): boolean {
  if (typeof context.destroy !== 'function') return false;
  try {
    context.destroy();
    return true;
  } catch {
    return false;
  }
}

interface TerminalActorVars {
  destroying?: boolean;
  pendingDestroyTimer?: ReturnType<typeof setTimeout>;
}

function clearPendingDestroyTimer(vars: TerminalActorVars | undefined): void {
  if (vars?.pendingDestroyTimer !== undefined) {
    clearTimeout(vars.pendingDestroyTimer);
    delete vars.pendingDestroyTimer;
  }
}

function scheduleDeferredDestroy(
  context: { readonly destroy?: () => void },
  vars: TerminalActorVars | undefined,
  onResult: (destroyed: boolean) => void,
): void {
  clearPendingDestroyTimer(vars);
  const timer = setTimeout(() => {
    if (vars) delete vars.pendingDestroyTimer;
    if (vars?.destroying === true) return;
    const destroyed = tryDestroyActor(context);
    if (destroyed && vars) vars.destroying = true;
    onResult(destroyed);
  }, rivetDeferredDestroyDelayMs);
  timer.unref?.();
  if (vars) vars.pendingDestroyTimer = timer;
}

function isActorScheduledFire(context: object): boolean {
  return Reflect.get(context, 'scheduledFire') !== undefined;
}

function isActorStoppingOrDestroying(
  vars: { readonly destroying?: boolean } | undefined,
  abortSignal?: AbortSignal,
): boolean {
  if (abortSignal?.aborted) return true;
  return vars?.destroying === true;
}

interface ActorScheduleLike {
  list(): Promise<readonly { readonly id?: string; readonly action: string; readonly runAt?: number }[]>;
  at(timestamp: number, action: string, ...args: unknown[]): Promise<string>;
  cancel?(id: string): Promise<boolean>;
}

const maxCachedAckedChildRunIds = 512;

/** Default maximum deterministic jitter spread in ms for overdue catch-up alarms. */
export const defaultRivetCatchupSpreadMs = 60_000;
/** Schema version recorded in SQLite `PRAGMA user_version` for workflow run actors. */
export const rivetWorkflowRunSchemaVersion = 1;
/** Schema version recorded in SQLite `PRAGMA user_version` for workflow idempotency actors. */
export const rivetWorkflowIdempotencySchemaVersion = 1;
// @environment user ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS: Maximum deterministic jitter spread in milliseconds added to overdue workflow wake, compaction, expiry, and schedule catch-up alarms (0 disables jitter, default 60000).
export function resolveRivetCatchupSpreadMs(
  requested?: number,
  env?: Readonly<Record<string, string | undefined>>,
): number {
  let value = requested;
  if (value === undefined) {
    const raw = (env ? env.ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS : process.env.ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS)?.trim();
    if (raw !== undefined && raw.length > 0) {
      if (!/^\d+$/u.test(raw)) {
        throw new Error(`Rivet ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS=${JSON.stringify(raw)} must be a non-negative integer.`);
      }
      value = Number(raw);
    }
  }
  const resolved = value ?? defaultRivetCatchupSpreadMs;
  if (!Number.isSafeInteger(resolved) || resolved < 0 || resolved > 600_000) {
    throw new Error(`Rivet catchupSpreadMs must be an integer between 0 and 600000; got ${String(resolved)}.`);
  }
  return resolved;
}

/** Deterministic per-actor catch-up jitter in `[0, spreadMs)` so overdue wakes never thunder-herd. */
export function deterministicCatchupJitterMs(actorId: string, spreadMs: number): number {
  if (!Number.isFinite(spreadMs) || spreadMs <= 0) return 0;
  const bounded = Math.max(1, Math.floor(spreadMs));
  return createHash('sha256').update(actorId, 'utf8').digest().readUInt32BE(0) % bounded;
}

/** Reads SQLite `PRAGMA user_version` safely across number/bigint/string drivers. */
export async function readSqliteUserVersion(database: Pick<RawAccess, 'execute'>): Promise<number> {
  const rows = await database.execute('PRAGMA user_version');
  const raw = rows[0]?.user_version;
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
  if (typeof raw === 'bigint') return Number(raw);
  if (typeof raw === 'string' && /^\d+$/u.test(raw)) return Number(raw);
  return 0;
}

async function runWithMaintenancePermit<T>(
  slots: RivetWorkflowTaskSlots,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T | undefined> {
  if (signal?.aborted) return undefined;
  const effectiveSignal = signal ?? new AbortController().signal;
  let release: (() => void) | undefined;
  try {
    release = await slots.acquire(effectiveSignal);
  } catch {
    return undefined;
  }
  try {
    return await work();
  } finally {
    release();
  }
}

async function scheduleIdempotencyExpiry(
  schedule: ActorScheduleLike | undefined,
  expiresAtMs: number,
  nowMs = Date.now(),
  options: { readonly rescheduling?: boolean; readonly actorId?: string; readonly catchupSpreadMs?: number } = {},
): Promise<boolean> {
  if (!schedule || !Number.isFinite(expiresAtMs)) return false;
  const targetAtMs = expiresAtMs <= nowMs
    ? nowMs + (options.actorId ? deterministicCatchupJitterMs(options.actorId, options.catchupSpreadMs ?? 0) : 0)
    : expiresAtMs;
  const existing = await schedule.list();
  if (
    existing.some((entry) => {
      if (entry.action !== 'expireIdempotency' || typeof entry.runAt !== 'number') return false;
      if (entry.runAt > targetAtMs) return false;
      // Ignore the currently firing (or past-due) alarm when rescheduling forward.
      if (options.rescheduling) return entry.runAt > nowMs + 1_000;
      return entry.runAt >= targetAtMs - 1_000 || entry.runAt > nowMs + 1_000;
    })
  ) {
    return false;
  }
  await schedule.at(targetAtMs, 'expireIdempotency');
  return true;
}

export function applicationWorkflowRunActor(
  callbacks: RivetWorkflowActorCallbacks,
  options: {
    readonly sleepTimeoutMs?: number;
    readonly taskSlots?: number;
    readonly durableSlots?: number;
    readonly catchupSpreadMs?: number;
    readonly maintenanceSlots?: RivetWorkflowTaskSlots;
    readonly childAwaitFallbackMs?: number;
    readonly cancelPerChildTimeoutMs?: number;
    readonly cancelTotalTimeoutMs?: number;
    readonly workflowRevision?: string;
    /**
     * Retention window in milliseconds before terminal runs clear `input_json`,
     * `metadata_json`, and `progress_json` from `archimancy_wf_meta`. Defaults
     * to 1 hour (`rivetDefaultCompletedRunRetentionMs`). Actor destruction
     * still honors `retainUntil` and the 7-day `rivetDefaultReplayFloorMs` floor.
     * Pass `false` to disable compaction/destroy alarms and retain terminal actors
     * indefinitely. Internal execution tables (`archimancy_wf_step_blobs`, signals,
     * children, parent) are always reclaimed synchronously on completion.
     */
    readonly completedRunRetentionMs?: number | false;
    /**
     * Optional ceiling in milliseconds for terminal workflow run retention
     * (bounded between 60 seconds and 365 days). When omitted, preserves the
     * default 7-day `rivetDefaultReplayFloorMs` floor.
     */
    readonly workflowRetentionMs?: number;
  } = {},
) {
  const activeWorkflowRevision = options.workflowRevision?.trim() ? options.workflowRevision.trim() : undefined;
  // One bound per hosted actor definition, which is one per host process role.
  const taskSlots = options.taskSlots === undefined ? undefined : createRivetWorkflowTaskSlots(options.taskSlots);
  const durableSlots = options.durableSlots === undefined ? undefined : createRivetWorkflowTaskSlots(options.durableSlots);
  const wakeMaintenanceSlots = options.maintenanceSlots
    ?? createRivetWorkflowTaskSlots(Math.max(1, Math.min(4, options.taskSlots ?? 4)));
  const catchupSpreadMs = resolveRivetCatchupSpreadMs(options.catchupSpreadMs);
  const pushedChildAwaitFallbackMs = options.childAwaitFallbackMs ?? defaultPushedChildAwaitFallbackMs;
  if (!Number.isSafeInteger(pushedChildAwaitFallbackMs) || pushedChildAwaitFallbackMs < 1) {
    throw new Error(`Rivet childAwaitFallbackMs must be a positive integer; got ${String(options.childAwaitFallbackMs)}.`);
  }
  const perChildCancelTimeoutMs = options.cancelPerChildTimeoutMs ?? childCancelTimeoutMs;
  const totalCancelTimeoutMs = options.cancelTotalTimeoutMs ?? childCancelTotalTimeoutMs;
  if (!Number.isSafeInteger(perChildCancelTimeoutMs) || perChildCancelTimeoutMs < 1) {
    throw new Error(`Rivet cancelPerChildTimeoutMs must be a positive integer; got ${String(options.cancelPerChildTimeoutMs)}.`);
  }
  if (!Number.isSafeInteger(totalCancelTimeoutMs) || totalCancelTimeoutMs < 1) {
    throw new Error(`Rivet cancelTotalTimeoutMs must be a positive integer; got ${String(options.cancelTotalTimeoutMs)}.`);
  }
  const completedRunRetentionMs = options.completedRunRetentionMs ?? rivetDefaultCompletedRunRetentionMs;
  if (completedRunRetentionMs !== false && (!Number.isSafeInteger(completedRunRetentionMs) || completedRunRetentionMs < 1)) {
    throw new Error(`Rivet completedRunRetentionMs must be a positive integer or false; got ${String(options.completedRunRetentionMs)}.`);
  }
  const workflowRetentionMs = options.workflowRetentionMs;
  if (
    workflowRetentionMs !== undefined
    && (
      !Number.isSafeInteger(workflowRetentionMs)
      || workflowRetentionMs < rivetMinRetentionSeconds * 1_000
      || workflowRetentionMs > rivetMaxRetentionSeconds * 1_000
    )
  ) {
    throw new Error(
      `Rivet workflowRetentionMs must be an integer between ${rivetMinRetentionSeconds * 1_000} and ${rivetMaxRetentionSeconds * 1_000}; got ${String(workflowRetentionMs)}.`,
    );
  }
  const replayFloorMs = workflowRetentionMs ?? rivetDefaultReplayFloorMs;
  const effectiveCompactionMs = completedRunRetentionMs === false
    ? false
    : workflowRetentionMs !== undefined
      ? Math.min(completedRunRetentionMs, workflowRetentionMs)
      : completedRunRetentionMs;
  const computeChildRetainUntilMs = (parentRetainUntil: number | undefined, nowMs: number): number => {
    const floor = nowMs + replayFloorMs;
    if (workflowRetentionMs !== undefined) {
      const ceiling = nowMs + workflowRetentionMs;
      return Math.min(Math.max(floor, parentRetainUntil ?? 0), ceiling);
    }
    return Math.max(floor, parentRetainUntil ?? 0);
  };
  const actorRuntimeByActorId = new Map<string, {
    readonly actorId: string;
    readonly db: RawAccess;
    readonly vars: {
      readonly cancelController: AbortController;
      childCounter: number;
      currentAttempt: number;
      pendingChildCancelDrainPromise?: Promise<void>;
      destroying?: boolean;
      pendingDestroyTimer?: ReturnType<typeof setTimeout>;
      terminalMaintenanceChain?: Promise<void>;
      ackedChildRunIds?: Set<string>;
    };
    readonly schedule?: ActorScheduleLike;
    cachedMeta?: WorkflowMetaRow;
  }>();

  const runSerializedTerminalWork = async <T>(
    actorId: string | undefined,
    task: () => Promise<T>,
  ): Promise<T> => {
    const runtime = actorId ? actorRuntimeByActorId.get(actorId) : undefined;
    if (!runtime) {
      return task();
    }
    const previous = runtime.vars.terminalMaintenanceChain ?? Promise.resolve();
    let release: () => void = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    runtime.vars.terminalMaintenanceChain = tail;
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (runtime.vars.terminalMaintenanceChain === tail) {
        delete runtime.vars.terminalMaintenanceChain;
      }
    }
  };

  const cancelCompactCompletedRunAlarms = async (
    schedule: ActorScheduleLike | undefined,
    keep?: (entry: { readonly id?: string; readonly action: string; readonly runAt?: number }) => boolean,
  ): Promise<void> => {
    if (!schedule || typeof schedule.cancel !== 'function') return;
    const existing = await schedule.list().catch(() => []);
    for (const entry of existing) {
      if (entry.action !== 'compactCompletedRun' || typeof entry.id !== 'string' || !entry.id) continue;
      if (keep?.(entry)) continue;
      await schedule.cancel(entry.id).catch(() => undefined);
    }
  };

  const scheduleTerminalCompaction = async (
    schedule: ActorScheduleLike | undefined,
    row: WorkflowMetaRow | undefined,
    nowMs = Date.now(),
    scheduleOptions: { readonly rescheduling?: boolean; readonly actorId?: string } = {},
  ): Promise<boolean> => {
    if (completedRunRetentionMs === false || effectiveCompactionMs === false || !schedule || !row) return false;
    if (!isTerminalPhase(row.phase) || !row.finishedAt) return false;
    const finishedAtMs = Date.parse(row.finishedAt);
    if (!Number.isFinite(finishedAtMs)) return false;
    const destroyAtMs = effectiveDestroyAtMs(row, completedRunRetentionMs, workflowRetentionMs);
    const deadlineMs = row.parentSettledAt !== undefined
      ? row.parentSettledAt + rivetSettledChildDestroyGraceMs
      : row.compactedAt === undefined
        ? finishedAtMs + effectiveCompactionMs
        : (destroyAtMs ?? finishedAtMs + effectiveCompactionMs);
    const targetAtMs = deadlineMs <= nowMs
      ? nowMs + (scheduleOptions.actorId ? deterministicCatchupJitterMs(scheduleOptions.actorId, catchupSpreadMs) : 0)
      : deadlineMs;
    const existing = await schedule.list();
    let keptEntry: { readonly id?: string; readonly action: string; readonly runAt?: number } | undefined;
    for (const entry of existing) {
      if (entry.action !== 'compactCompletedRun' || typeof entry.runAt !== 'number') continue;
      // Ignore the currently firing (or past-due) alarm when rescheduling forward,
      // and replace any later alarm when the ceiling or parent settlement tightens the deadline.
      const matches = scheduleOptions.rescheduling
        ? entry.runAt > nowMs + 1_000 && entry.runAt <= targetAtMs + 1_000
        : entry.runAt >= targetAtMs - 1_000 && entry.runAt <= targetAtMs + 1_000;
      if (matches && !keptEntry) {
        keptEntry = entry;
      }
    }
    if (typeof schedule.cancel === 'function') {
      for (const entry of existing) {
        if (entry.action !== 'compactCompletedRun' || typeof entry.id !== 'string' || !entry.id) continue;
        if (entry === keptEntry) continue;
        // Leave the currently firing alarm alone when rescheduling forward so we don't fight the dispatcher.
        if (scheduleOptions.rescheduling && typeof entry.runAt === 'number' && entry.runAt <= nowMs + 1_000) continue;
        await schedule.cancel(entry.id).catch(() => undefined);
      }
    }
    if (keptEntry) {
      return false;
    }
    await schedule.at(targetAtMs, 'compactCompletedRun');
    return true;
  };

  const reclaimAndScheduleTerminalRun = async (
    context: {
      readonly actorId?: string;
      readonly db: RawAccess;
      readonly vars?: { readonly destroying?: boolean } | undefined;
      readonly schedule?: ActorScheduleLike;
      readonly abortSignal?: AbortSignal;
    },
    row?: WorkflowMetaRow,
  ): Promise<void> => runSerializedTerminalWork(context.actorId, async () => {
    const vars = context.vars ?? (context.actorId ? actorRuntimeByActorId.get(context.actorId)?.vars : undefined);
    if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
    try {
      const preloaded = row ?? await readMetaRow(context.db);
      if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
      const initialNowMs = Date.now();
      const initialDestroyAtMs = preloaded && completedRunRetentionMs !== false
        ? effectiveDestroyAtMs(preloaded, completedRunRetentionMs, workflowRetentionMs)
        : undefined;
      const destroyImminent = completedRunRetentionMs !== false
        && effectiveCompactionMs !== false
        && initialDestroyAtMs !== undefined
        && initialNowMs >= initialDestroyAtMs;

      // Skip all DELETE/UPDATE/VACUUM when the run is already past its destroy deadline;
      // let the single serialized compactCompletedRun alarm destroy the actor cleanly.
      if (destroyImminent && preloaded && isTerminalPhase(preloaded.phase)) {
        await scheduleTerminalCompaction(context.schedule, preloaded, initialNowMs, {
          ...(context.actorId ? { actorId: context.actorId } : {}),
        });
        return;
      }

      const reclaimed = await context.db.transaction(
        async (database) => reclaimTerminalWorkflowExecutionTables(database),
        { name: 'archimancy.workflow.reclaimTerminalTables' },
      );
      if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
      if (reclaimed.reclaimed) {
        await tryVacuumWorkflowDatabase(context.db);
      }
      if (completedRunRetentionMs === false || effectiveCompactionMs === false) return;
      if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
      const current = preloaded ?? await readMetaRow(context.db);
      if (!current || !isTerminalPhase(current.phase)) return;
      const finishedAtMs = current.finishedAt !== undefined ? Date.parse(current.finishedAt) : Number.NaN;
      if (!Number.isFinite(finishedAtMs)) return;
      const nowMs = Date.now();
      const postCheckDestroyAtMs = effectiveDestroyAtMs(current, completedRunRetentionMs, workflowRetentionMs);
      if (postCheckDestroyAtMs !== undefined && nowMs >= postCheckDestroyAtMs) {
        await scheduleTerminalCompaction(context.schedule, current, nowMs, {
          ...(context.actorId ? { actorId: context.actorId } : {}),
        });
        return;
      }
      const settledReady = current.parentSettledAt !== undefined
        && nowMs >= current.parentSettledAt + rivetSettledChildDestroyGraceMs;
      if (current.compactedAt === undefined && (settledReady || nowMs >= finishedAtMs + effectiveCompactionMs)) {
        const compacted = await context.db.transaction(
          async (database) => compactTerminalWorkflowRun(database, {
            retentionMs: completedRunRetentionMs,
            ...(workflowRetentionMs !== undefined ? { workflowRetentionMs } : {}),
            nowMs,
          }),
          { name: 'archimancy.workflow.compactCompletedRun' },
        );
        if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
        if (compacted.compacted) {
          await tryVacuumWorkflowDatabase(context.db);
        }
      }
      if (isActorStoppingOrDestroying(vars, context.abortSignal)) return;
      // Always run destroy from the scheduled action (never synchronously inside onWake,
      // where native RivetKit rejects destroy with actor/starting).
      await scheduleTerminalCompaction(context.schedule, current, nowMs, {
        ...(context.actorId ? { actorId: context.actorId } : {}),
      });
    } catch (cause) {
      if (isRivetActorClosingError(cause)) return;
      throw cause;
    }
  });

  const notifyParentTerminal = async (
    database: RawAccess,
    childContract: string,
    childRunId: string,
  ): Promise<void> => {
    if (!callbacks.notifyChildDone) return;
    const parent = await readParentRow(database);
    if (!parent) return;
    // The parent waits on this push, not on polling, so deliver it with a few
    // attempts. A push that still fails is covered by the parent's rare
    // fallback poll; it never fails the child's own completion.
    for (let attempt = 1; attempt <= childDoneDeliveryAttempts; attempt += 1) {
      try {
        await callbacks.notifyChildDone(parent.contract, parent.runId, {
          childKey: parent.childKey,
          childContract,
          childRunId,
        });
        return;
      } catch {
        if (attempt < childDoneDeliveryAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 250 * (4 ** (attempt - 1))));
        }
      }
    }
  };

  // A waiting parent resumes on its child's push or on its fallback alarm. Both pass through the engine, and an engine
  // replica lost with the parent's placement can drop either. Each wake therefore re-reads the children the parent has
  // not yet settled and queues the completion of any that finished, so a parent missing both resumes on its next wake.
  const recheckUnsettledChildren = async (database: RawAccess, queue: { send(name: string, body: unknown): Promise<unknown> }): Promise<void> => {
    const row = await readMetaRow(database);
    if (!row || isTerminalPhase(row.phase)) return;
    const unsettled = await database.execute(
      `SELECT c.child_key, c.contract, c.run_id FROM archimancy_wf_children c
        LEFT JOIN archimancy_wf_children_settled s ON s.child_key = c.child_key
        WHERE s.child_key IS NULL`,
    );
    for (let offset = 0; offset < unsettled.length; offset += childWakeRecheckConcurrency) {
      await Promise.all(unsettled.slice(offset, offset + childWakeRecheckConcurrency).map(async (entry) => {
        const event: RivetWorkflowChildDoneEvent = {
          childKey: text(entry.child_key),
          childContract: text(entry.contract),
          childRunId: text(entry.run_id),
        };
        const observed = await callbacks.observeChild(event.childContract, event.childRunId).catch(() => undefined);
        if (!observed || !isTerminalPhase(observed.phase)) return;
        await queue.send('__archimancy_child_done', event);
        await markChildSettled(database, event.childKey);
      }));
    }
  };

  const scheduleChildCancelDrain = (
    context: {
      readonly db: RawAccess;
      readonly vars: { pendingChildCancelDrainPromise?: Promise<void>; destroying?: boolean };
      readonly keepAwake?: (promise: Promise<unknown>) => void;
      readonly schedule?: {
        list(): Promise<readonly { readonly id?: string; readonly action: string; readonly runAt?: number }[]>;
        at(timestamp: number, action: string, ...args: unknown[]): Promise<string>;
        cancel?(id: string): Promise<boolean>;
      };
    },
    alarmAttempt = 0,
  ): boolean => {
    if (context.vars.pendingChildCancelDrainPromise) {
      return false;
    }
    const cancelDrainAlarms = async (): Promise<void> => {
      if (typeof context.schedule?.cancel !== 'function') return;
      const entries = [...(await context.schedule.list().catch(() => []))];
      for (const entry of entries) {
        if (entry.action !== 'drainCancelledChildren' || typeof entry.id !== 'string' || !entry.id) continue;
        await context.schedule.cancel(entry.id).catch(() => undefined);
      }
    };
    const drainPromise = (async () => {
      const deadlineMs = Date.now() + totalCancelTimeoutMs;
      let cancelledInDrain = 0;
      let dispatchedInDrain = 0;
      let initialPendingCount: number | undefined;
      let budgetExhausted = false;
      for (let round = 0; round < childCancelDrainMaxRounds && !budgetExhausted; round += 1) {
        const pending = await listPendingCancelledChildren(context.db);
        initialPendingCount ??= pending.length;
        if (pending.length === 0) {
          await cancelDrainAlarms();
          await reclaimAndScheduleTerminalRun(context).catch(() => undefined);
          return;
        }
        let completedInRound = 0;
        let failedInRound = 0;
        for (let offset = 0; offset < pending.length; offset += childCancelConcurrency) {
          const remainingMs = deadlineMs - Date.now();
          if (remainingMs <= 0) {
            budgetExhausted = true;
            break;
          }
          const batch = pending.slice(offset, offset + childCancelConcurrency);
          const batchTimeoutMs = Math.min(perChildCancelTimeoutMs, remainingMs);
          const outcomes = await Promise.allSettled(
            batch.map((child) =>
              cancelChildWithTimeout(callbacks.cancelChild, child.contract, child.runId, batchTimeoutMs),
            ),
          );
          for (let index = 0; index < outcomes.length; index += 1) {
            const outcome = outcomes[index];
            const child = batch[index];
            if (outcome?.status === 'fulfilled' && outcome.value === 'completed') {
              await markChildCancelDispatched(context.db, child?.childKey);
              completedInRound += 1;
              dispatchedInDrain += 1;
            } else {
              failedInRound += 1;
            }
          }
          cancelledInDrain += outcomes.length;
        }
        if (budgetExhausted) {
          break;
        }
        if (failedInRound === 0) {
          continue;
        }
        if (completedInRound === 0) {
          break;
        }
      }
      const remaining = await listPendingCancelledChildren(context.db);
      if (remaining.length === 0) {
        await cancelDrainAlarms();
        await reclaimAndScheduleTerminalRun(context).catch(() => undefined);
        return;
      }
      if (budgetExhausted) {
        console.warn(JSON.stringify({
          event: 'archimancy-rivet-workflow-cancel-budget-exhausted',
          deferredChildren: remaining.length,
          cancelledChildren: cancelledInDrain,
          budgetMs: totalCancelTimeoutMs,
        }));
      }
      const madeProgress = dispatchedInDrain > 0
        || (initialPendingCount !== undefined && remaining.length < initialPendingCount);
      if (!context.schedule || (!madeProgress && alarmAttempt >= childCancelMaxAlarmRetries)) {
        return;
      }
      // Reset backoff and retry budget whenever a turn makes progress so large fan-outs are never abandoned.
      const nextAttempt = madeProgress ? 0 : alarmAttempt + 1;
      const delayMs = madeProgress
        ? childCancelDrainRetryDelayMs
        : Math.min(
          childCancelDrainRetryDelayMs * 2 ** alarmAttempt,
          childCancelDrainMaxRetryDelayMs,
        );
      const nowMs = Date.now();
      const nextRunAtMs = nowMs + delayMs;
      const existing = await context.schedule.list();
      // Ignore already-due/firing alarms and any alarm later than nextRunAtMs
      // so a later safety-net alarm never suppresses a sooner exponential retry.
      if (existing.some(
        (entry) => entry.action === 'drainCancelledChildren'
          && typeof entry.runAt === 'number'
          && entry.runAt > nowMs
          && entry.runAt <= nextRunAtMs,
      )) {
        return;
      }
      await context.schedule.at(nextRunAtMs, 'drainCancelledChildren', nextAttempt);
    })()
      .catch(() => undefined)
      .finally(() => {
        delete context.vars.pendingChildCancelDrainPromise;
      });
    context.vars.pendingChildCancelDrainPromise = drainPromise;
    context.keepAwake?.(drainPromise);
    return true;
  };

  return actor({
    options: { sleepTimeout: options.sleepTimeoutMs ?? rivetDefaultWorkflowActorSleepTimeoutMs },
    createVars: (): {
      readonly cancelController: AbortController;
      childCounter: number;
      currentAttempt: number;
      pendingChildCancelDrainPromise?: Promise<void>;
      destroying?: boolean;
      pendingDestroyTimer?: ReturnType<typeof setTimeout>;
      terminalMaintenanceChain?: Promise<void>;
      ackedChildRunIds?: Set<string>;
    } => ({
      cancelController: new AbortController(),
      childCounter: 0,
      currentAttempt: 1,
    }),
    onWake: async (c) => {
      clearPendingDestroyTimer(c.vars);
      c.vars.destroying = false;
      const row = await readMetaRow(c.db);
      actorRuntimeByActorId.set(c.actorId, {
        actorId: c.actorId,
        db: c.db,
        vars: c.vars,
        schedule: c.schedule,
        ...(row ? { cachedMeta: row } : {}),
      });
      if (row) {
        c.keepAwake(runWithMaintenancePermit(wakeMaintenanceSlots, c.abortSignal, () => recoverWorkflowWakeups(c.db, c.queue, c.vars, row)).catch(() => undefined));
      }
      if (row && !isTerminalPhase(row.phase)) {
        // Not awaited: a child on an unreachable replica must not hold the wake. The next wake retries.
        c.keepAwake(runWithMaintenancePermit(wakeMaintenanceSlots, c.abortSignal, () => recheckUnsettledChildren(c.db, c.queue)).catch(() => undefined));
      } else if (row?.phase === 'Cancelled') {
        scheduleChildCancelDrain(c, 0);
        c.keepAwake(runWithMaintenancePermit(wakeMaintenanceSlots, c.abortSignal, () => reclaimAndScheduleTerminalRun(c, row)).catch(() => undefined));
      } else if (row && isTerminalPhase(row.phase)) {
        const wakeNowMs = Date.now();
        const wakeDestroyAtMs = completedRunRetentionMs !== false
          ? effectiveDestroyAtMs(row, completedRunRetentionMs, workflowRetentionMs)
          : undefined;
        const destroyReady = completedRunRetentionMs !== false
          && effectiveCompactionMs !== false
          && (row.parentSettledAt !== undefined || (wakeDestroyAtMs !== undefined && wakeNowMs >= wakeDestroyAtMs));
        // Skip reclaim/VACUUM/compaction when a settled child or past-due terminal run
        // is waking to be destroyed so onWake never races the scheduled destroy action.
        if (destroyReady) {
          c.keepAwake(
            runWithMaintenancePermit(wakeMaintenanceSlots, c.abortSignal, () =>
              runSerializedTerminalWork(c.actorId, async () => {
                if (isActorStoppingOrDestroying(c.vars, c.abortSignal)) return;
                await scheduleTerminalCompaction(c.schedule, row, wakeNowMs, { actorId: c.actorId });
              }),
            ).catch((cause) => {
              if (!isRivetActorClosingError(cause)) return undefined;
              return undefined;
            }),
          );
        } else {
          c.keepAwake(runWithMaintenancePermit(wakeMaintenanceSlots, c.abortSignal, () => reclaimAndScheduleTerminalRun(c, row)).catch(() => undefined));
        }
      }
    },
    onSleep: (c) => {
      clearPendingDestroyTimer(c.vars);
      c.vars.destroying = true;
      actorRuntimeByActorId.delete(c.actorId);
    },
    onDestroy: (c) => {
      clearPendingDestroyTimer(c.vars);
      c.vars.destroying = true;
      actorRuntimeByActorId.delete(c.actorId);
    },
    db: db({
      async onMigrate(database) {
        if ((await readSqliteUserVersion(database)) === rivetWorkflowRunSchemaVersion) {
          return;
        }
        await database.execute(`CREATE TABLE IF NOT EXISTS _rivet_wf_kv (
          key BLOB PRIMARY KEY,
          value BLOB NOT NULL
        )`);
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          contract TEXT NOT NULL,
          run_id TEXT NOT NULL,
          workflow_revision TEXT NOT NULL,
          phase TEXT NOT NULL,
          input_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          progress_json TEXT,
          result_json TEXT,
          error_json TEXT,
          durable_error_json TEXT,
          cancelled INTEGER NOT NULL DEFAULT 0,
          init_queued INTEGER NOT NULL DEFAULT 0,
          cancel_queued INTEGER NOT NULL DEFAULT 0,
          scheduled_at INTEGER,
          expires_at INTEGER,
          admitted_at TEXT NOT NULL,
          started_at TEXT,
          finished_at TEXT,
          continued_to_run_id TEXT,
          compacted_at INTEGER,
          retain_until INTEGER,
          is_child INTEGER NOT NULL DEFAULT 0,
          parent_settled_at INTEGER
        )`);
        const metaCols = await database.execute('PRAGMA table_info(archimancy_wf_meta)');
        if (!metaCols.some((col) => col.name === 'expires_at')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN expires_at INTEGER');
        }
        if (!metaCols.some((col) => col.name === 'init_queued')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN init_queued INTEGER NOT NULL DEFAULT 0');
        }
        if (!metaCols.some((col) => col.name === 'cancel_queued')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN cancel_queued INTEGER NOT NULL DEFAULT 0');
        }
        if (!metaCols.some((col) => col.name === 'compacted_at')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN compacted_at INTEGER');
        }
        if (!metaCols.some((col) => col.name === 'retain_until')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN retain_until INTEGER');
        }
        if (!metaCols.some((col) => col.name === 'is_child')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN is_child INTEGER NOT NULL DEFAULT 0');
        }
        if (!metaCols.some((col) => col.name === 'parent_settled_at')) {
          await database.execute('ALTER TABLE archimancy_wf_meta ADD COLUMN parent_settled_at INTEGER');
        }
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_children (
          child_key TEXT PRIMARY KEY,
          contract TEXT NOT NULL,
          run_id TEXT NOT NULL,
          cancel_dispatched INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )`);
        const childCols = await database.execute('PRAGMA table_info(archimancy_wf_children)');
        if (!childCols.some((col) => col.name === 'cancel_dispatched')) {
          await database.execute('ALTER TABLE archimancy_wf_children ADD COLUMN cancel_dispatched INTEGER NOT NULL DEFAULT 0');
        }
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_children_settled (
          child_key TEXT PRIMARY KEY
        )`);
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_settled_child_outcomes (
          child_run_id TEXT PRIMARY KEY,
          outcome_json TEXT NOT NULL,
          settled_at INTEGER NOT NULL
        )`);
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_signals (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          signal_name TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          consumed INTEGER NOT NULL DEFAULT 0,
          wake_sent INTEGER NOT NULL DEFAULT 0,
          received_at TEXT NOT NULL
        )`);
        const signalCols = await database.execute('PRAGMA table_info(archimancy_wf_signals)');
        if (!signalCols.some((col) => col.name === 'wake_sent')) {
          await database.execute('ALTER TABLE archimancy_wf_signals ADD COLUMN wake_sent INTEGER NOT NULL DEFAULT 0');
        }
        await database.execute('CREATE INDEX IF NOT EXISTS archimancy_wf_signals_lookup ON archimancy_wf_signals (signal_name, consumed, seq)');
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_step_blobs (
          blob_key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        )`);
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_parent (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          contract TEXT NOT NULL,
          run_id TEXT NOT NULL,
          child_key TEXT NOT NULL
        )`);
        await database.execute(`PRAGMA user_version = ${rivetWorkflowRunSchemaVersion}`);
      },
    }),
    run: workflow(async (ctx) => {
      const loadMetaFromSqlite = async (): Promise<WorkflowMetaRow | undefined> => {
        const runtime = actorRuntimeByActorId.get(ctx.actorId);
        if (!runtime) return undefined;
        if (runtime.cachedMeta) return runtime.cachedMeta;
        const row = await readMetaRow(runtime.db);
        if (row) runtime.cachedMeta = row;
        return row;
      };
      const loadBlobFromSqlite = async <T>(blobKey: string): Promise<T> => {
        const runtime = actorRuntimeByActorId.get(ctx.actorId);
        if (!runtime) {
          throw new Error(`Missing actor SQLite context for workflow step blob ${blobKey}.`);
        }
        const rows = await runtime.db.execute(
          'SELECT value_json FROM archimancy_wf_step_blobs WHERE blob_key = ?',
          blobKey,
        );
        const row = rows[0];
        if (!row) {
          throw new Error(`Missing workflow step blob ${blobKey} in actor SQLite.`);
        }
        return parseTypedJson<T>(text(row.value_json));
      };

      // Wait until startRun() commits archimancy_wf_meta (handles actor boot racing startRun).
      // Keep only a tiny header (<64 B) in RivetKit workflow KV; full input/metadata stay in SQLite.
      const initHeader = await ctx.loop<{ readonly ready: true; readonly scheduledAt?: number; readonly waitScheduledStart?: boolean }>('archimancy:await-init', async (loopCtx) => {
        const loaded = await loopCtx.step<{ readonly ready: true; readonly scheduledAt?: number; readonly waitScheduledStart?: boolean } | null>({
          name: 'load-meta',
          timeout: defaultRivetWorkflowStepTimeoutMs,
          run: async (stepCtx) => {
            const row = await readMetaRow(stepCtx.db);
            if (!row) return null;
            const runtime = actorRuntimeByActorId.get(ctx.actorId);
            if (runtime) {
              runtime.cachedMeta = row;
            } else {
              actorRuntimeByActorId.set(ctx.actorId, { actorId: ctx.actorId, db: stepCtx.db, vars: stepCtx.vars, cachedMeta: row });
            }
            return {
              ready: true,
              ...(row.scheduledAt !== undefined ? { scheduledAt: row.scheduledAt } : {}),
              ...(row.scheduledAt !== undefined && row.scheduledAt > Date.now() ? { waitScheduledStart: true } : {}),
            };
          },
        });
        if (loaded) return Loop.break(loaded);
        await loopCtx.queue.next('wait-init', { names: ['__archimancy_init'] });
        return Loop.continue(undefined);
      });

      const meta = await loadMetaFromSqlite();
      if (!meta || meta.compactedAt !== undefined) return;

      if (initHeader.waitScheduledStart && initHeader.scheduledAt !== undefined) {
        // Sleep at zero worker memory cost until scheduledAt, waking early if cancelled.
        await ctx.race('archimancy:scheduled-wait', [
          {
            name: 'timer',
            run: async (branchCtx) => {
              await branchCtx.sleepUntil('scheduled-start', initHeader.scheduledAt ?? 0);
              return 'ready';
            },
          },
          {
            name: 'cancel',
            run: async (branchCtx) => {
              await branchCtx.queue.next('wait-cancel', { names: ['__archimancy_cancel'] });
              return 'cancelled';
            },
          },
        ]);
      }

      const began = await ctx.step({
        name: 'archimancy:mark-running',
        timeout: defaultRivetWorkflowStepTimeoutMs,
        run: async (stepCtx) => {
          const current = await readMetaRow(stepCtx.db);
          if (!current) return { proceed: false, cancelled: true };
          if (current.cancelled || current.phase === 'Cancelled') {
            const finishedAt = current.finishedAt ?? new Date().toISOString();
            await stepCtx.db.execute(
              'UPDATE archimancy_wf_meta SET phase = ?, finished_at = ? WHERE id = 1',
              'Cancelled',
              finishedAt,
            );
            await notifyParentTerminal(stepCtx.db, current.contract, current.runId);
            return { proceed: false, cancelled: true };
          }
          if (isTerminalPhase(current.phase)) {
            await notifyParentTerminal(stepCtx.db, current.contract, current.runId);
            return { proceed: false, cancelled: false };
          }
          const nowMs = Date.now();
          if (current.expiresAt !== undefined && nowMs >= current.expiresAt) {
            await finalizeExpiredWorkflowRun(stepCtx.db, current, nowMs, 'mark-running');
            await notifyParentTerminal(stepCtx.db, current.contract, current.runId);
            return { proceed: false, cancelled: false };
          }
          const startedAt = current.startedAt ?? new Date(nowMs).toISOString();
          await stepCtx.db.execute(
            'UPDATE archimancy_wf_meta SET phase = ?, started_at = ? WHERE id = 1',
            'Running',
            startedAt,
          );
          return { proceed: true, cancelled: false };
        },
      });
      if (!began.proceed) return;
      if (activeWorkflowRevision !== undefined && meta.workflowRevision !== activeWorkflowRevision) {
        logRivetWorkflowRevisionChanged({
          contract: meta.contract,
          runId: meta.runId,
          persistedWorkflowRevision: meta.workflowRevision,
          activeWorkflowRevision,
        });
      }

      let stepSequence = 0;
      let nowSequence = 0;
      let waitSequence = 0;
      let childSequence = 0;
      let currentAttempt = 1;
      let attemptSignal: AbortSignal | undefined;
      let locallyCancelled = false;
      let durableRunActive = false;
      let heldDurableRelease: (() => void) | undefined;
      let acquiringDurableSlot: Promise<void> | undefined;
      const acquireRunDurableSlot = async (signal: AbortSignal): Promise<void> => {
        if (!durableSlots || heldDurableRelease || !durableRunActive) return;
        if (acquiringDurableSlot) {
          await acquiringDurableSlot;
          return;
        }
        const promise = durableSlots.acquire(signal).then((release) => {
          if (signal.aborted || !durableRunActive) {
            release();
            return;
          }
          heldDurableRelease = release;
        }).finally(() => {
          if (acquiringDurableSlot === promise) acquiringDurableSlot = undefined;
        });
        acquiringDurableSlot = promise;
        await promise;
      };
      const releaseRunDurableSlot = (): void => {
        const release = heldDurableRelease;
        heldDurableRelease = undefined;
        release?.();
      };
      const runWhileParked = async <T>(work: () => Promise<T>): Promise<T> => {
        if (!durableSlots) return work();
        releaseRunDurableSlot();
        try {
          return await work();
        } finally {
          if (durableRunActive && !ctx.abortSignal.aborted && !locallyCancelled) {
            await acquireRunDurableSlot(ctx.abortSignal);
          }
        }
      };
      // The detached runs the step now running asked for. A workflow entry cannot open inside a step, so they start
      // after it closes, from its recorded outcome.
      let openStepDetachedStarts: DeferredDetachedStart[] | undefined;
      const detachedChildRunId = (childContract: string, index: number, childOptions?: Pick<RivetWorkflowChildOptions, 'key' | 'runId'>) => {
        const childKey = childOptions?.key ?? `${childContract}#${index}`;
        return {
          childStepScope: `${childContract}#${index}:${childKey}`,
          childRunId: childOptions?.runId
            ? compactRivetRunId('detach', childOptions.runId, true)
            : compactRivetRunId('detach', `${meta.runId}:detached:${childContract}:${childKey}`),
        };
      };

      // One detached start, as its own top-level entry: never inside a step.
      const startDetachedChild = async (start: DeferredDetachedStart): Promise<{ readonly runId: string }> => {
        const index = ++childSequence;
        const { childStepScope, childRunId } = detachedChildRunId(start.contract, index, start);
        await ctx.step({
          name: `archimancy:child-detached:${childStepScope}`,
          timeout: defaultRivetWorkflowStepTimeoutMs,
          run: async (stepCtx) => {
            const row = await readMetaRow(stepCtx.db);
            if (row?.cancelled || stepCtx.vars.cancelController.signal.aborted) {
              locallyCancelled = true;
              throw new WorkflowCancelledSentinel();
            }
            await callbacks.startChild({
              contract: start.contract,
              runId: childRunId,
              input: start.input,
              metadata: start.metadata,
              retainUntilMs: computeChildRetainUntilMs(meta.retainUntil, Date.now()),
              ...(start.contract === meta.contract ? { workflowRevision: meta.workflowRevision } : {}),
              // Inside the step, so a replay reuses the start it recorded rather than delaying again.
              ...delayedRunStart(start.startAfterMs),
            });
            return { childRunId };
          },
        });
        return { runId: childRunId };
      };

      const executionContext: RivetWorkflowExecutionContext = {
        contract: meta.contract,
        runId: meta.runId,
        input: meta.input,
        metadata: meta.metadata,
        get signal() {
          return attemptSignal ?? ctx.abortSignal;
        },
        get attempt() {
          return currentAttempt;
        },
        get cancelled() {
          return locallyCancelled || ctx.abortSignal.aborted;
        },
        async now(): Promise<Date> {
          // Inside an already-running `ctx.step(...)` task, RivetKit forbids nested
          // workflow entries; the enclosing step already records its own outcome.
          if (openStepDetachedStarts !== undefined) {
            return new Date();
          }
          const seq = ++nowSequence;
          const epochMs = await ctx.step({
            name: `archimancy:now#${seq}`,
            timeout: defaultRivetWorkflowStepTimeoutMs,
            run: async () => Date.now(),
          });
          return new Date(epochMs);
        },
        rethrowIfCancelled(error: unknown) {
          if (isRivetWorkflowControlError(error) || isRivetWorkflowHistoryDivergedError(error)) {
            throw error;
          }
          if (locallyCancelled || ctx.abortSignal.aborted || error instanceof WorkflowCancelledSentinel) {
            throw error instanceof Error ? error : new WorkflowCancelledSentinel();
          }
        },
        async step<T>(name: string, fn: () => Promise<T> | T, stepOptions?: RivetWorkflowStepOptions): Promise<T> {
          const stepKey = name || `step-${++stepSequence}`;
          const subject = stepOptions?.wholeRun ? `Workflow "${meta.contract}"` : `Step "${stepKey}"`;
          const resolvedTimeoutMs = stepOptions?.timeoutMs !== undefined
            && (stepOptions.timeoutMs === Number.POSITIVE_INFINITY
              || (Number.isFinite(stepOptions.timeoutMs) && stepOptions.timeoutMs >= 0))
            ? stepOptions.timeoutMs
            : defaultRivetWorkflowStepTimeoutMs;
          const retries = rivetWorkflowStepRetries(stepOptions);
          // Each attempt is its own recorded RivetKit step with no RivetKit
          // retries, and each wait between attempts is a recorded durable
          // sleep. Replay therefore reaches the same attempt deterministically,
          // the attempt number is durable, and the declared backoff factor is
          // honoured (RivetKit's own step retry only ever doubles).
          let wrapped: T | DurableErrorEnvelope | NonRetryableErrorEnvelope | SqliteBlobEnvelope | DetachedStartsEnvelope;
          // Failures that count against `retries`; a Rivet capacity refusal
          // counts only once the step has spent its transient retries.
          let countedFailures = 0;
          let transientRetries = 0;
          for (let attempt = 1; ; attempt += 1) {
            let attemptStarted = false;
            let attemptLogged = false;
            // Aborted when the run is cancelled or this attempt times out, so a
            // step that passes context.signal to its calls stops with it.
            const attemptAbort = new AbortController();
            const abortAttempt = () => attemptAbort.abort(ctx.abortSignal.reason);
            const runtimeCancelSignal = actorRuntimeByActorId.get(ctx.actorId)?.vars.cancelController.signal;
            const abortAttemptOnCancel = () => attemptAbort.abort(runtimeCancelSignal?.reason);
            if (ctx.abortSignal.aborted) abortAttempt();
            else ctx.abortSignal.addEventListener('abort', abortAttempt, { once: true });
            if (runtimeCancelSignal) {
              if (runtimeCancelSignal.aborted) abortAttemptOnCancel();
              else runtimeCancelSignal.addEventListener('abort', abortAttemptOnCancel, { once: true });
            }
            attemptSignal = attemptAbort.signal;
            // Taken before the recorded step, not inside it, so the attempt's
            // timeout starts when it runs rather than when it began waiting.
            let releaseSlot: (() => void) | undefined;
            try {
              releaseSlot = await taskSlots?.acquire(attemptAbort.signal);
              const result = await ctx.step<T | DurableErrorEnvelope | NonRetryableErrorEnvelope | TransientCapacityEnvelope | SqliteBlobEnvelope>({
                name: attempt === 1 ? stepKey : `${stepKey}~attempt-${attempt}`,
                timeout: resolvedTimeoutMs,
                maxRetries: 0,
                retryOnTimeout: true,
                run: async (stepCtx) => {
                  const stepCancelSignal = stepCtx.vars.cancelController.signal;
                  const abortFromStepCancel = () => attemptAbort.abort(stepCancelSignal.reason);
                  const attachStepCancel = stepCancelSignal !== runtimeCancelSignal;
                  if (attachStepCancel) {
                    if (stepCancelSignal.aborted) abortFromStepCancel();
                    else stepCancelSignal.addEventListener('abort', abortFromStepCancel, { once: true });
                  }
                  try {
                    const row = await readMetaRow(stepCtx.db);
                    if (row?.cancelled || stepCancelSignal.aborted) {
                      locallyCancelled = true;
                      throw new WorkflowCancelledSentinel();
                    }
                    attemptStarted = true;
                    stepCtx.vars.currentAttempt = attempt;
                    currentAttempt = attempt;
                    const detachedStarts: DeferredDetachedStart[] = [];
                    openStepDetachedStarts = detachedStarts;
                    try {
                      const value = await fn();
                      openStepDetachedStarts = undefined;
                      const serialized = JSON.stringify(value);
                      let stored: T | SqliteBlobEnvelope = value;
                      if (
                        serialized !== undefined
                        && Buffer.byteLength(serialized, 'utf8') > rivetWorkflowSqliteBlobSpillThresholdBytes
                      ) {
                        const blobKey = `step:${stepKey}`;
                        await stepCtx.db.execute(
                          'INSERT OR REPLACE INTO archimancy_wf_step_blobs (blob_key, value_json, created_at) VALUES (?, ?, ?)',
                          blobKey,
                          serialized,
                          new Date().toISOString(),
                        );
                        stored = { __archimancySqliteBlobKey: blobKey };
                      }
                      return detachedStarts.length > 0
                        // typecast: the envelope is unwrapped below, before the step's value reaches its caller.
                        ? { __archimancyDetachedStarts: detachedStarts, value: stored } as unknown as T
                        : stored;
                    } catch (cause) {
                      // A failed attempt starts nothing: its requests go with it, and a retry asks again.
                      openStepDetachedStarts = undefined;
                      if (isApplicationDurableError(cause)) {
                        const envelope: DurableErrorEnvelope = {
                          __archimancyDurableError: true,
                          name: cause.durable.name,
                          payload: cause.durable.payload,
                          message: cause.message,
                        };
                        return envelope;
                      }
                      if (cause instanceof RivetWorkflowNonRetryableError) {
                        logRivetWorkflowAttemptFailure({
                          contract: meta.contract,
                          runId: meta.runId,
                          step: stepKey,
                          attempt,
                          cause,
                        });
                        const envelope: NonRetryableErrorEnvelope = {
                          __archimancyNonRetryableError: true,
                          message: cause.message,
                        };
                        return envelope;
                      }
                      if (
                        !isRivetWorkflowControlError(cause)
                        && !(cause instanceof WorkflowCancelledSentinel)
                        && !(cause instanceof WorkflowContinueAsNewSentinel)
                        && !attemptAbort.signal.aborted
                        && isTransientRivetCapacityError(cause)
                      ) {
                        logRivetWorkflowAttemptFailure({
                          contract: meta.contract,
                          runId: meta.runId,
                          step: stepKey,
                          attempt,
                          transient: true,
                          cause,
                        });
                        const retryAfterMs = rivetRetryAfterHintMs(cause);
                        const envelope: TransientCapacityEnvelope = {
                          __archimancyTransientCapacityError: true,
                          message: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
                          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
                        };
                        return envelope;
                      }
                      if (
                        !isRivetWorkflowControlError(cause)
                        && !(cause instanceof WorkflowCancelledSentinel)
                        && !(cause instanceof WorkflowContinueAsNewSentinel)
                      ) {
                        attemptLogged = true;
                        logRivetWorkflowAttemptFailure({
                          contract: meta.contract,
                          runId: meta.runId,
                          step: stepKey,
                          attempt,
                          cause,
                        });
                      }
                      throw cause;
                    }
                  } finally {
                    if (attachStepCancel) {
                      stepCancelSignal.removeEventListener('abort', abortFromStepCancel);
                    }
                  }
                },
              });
              // Free the slot before any retry wait.
              releaseSlot?.();
              if (isTransientCapacityEnvelope(result)) {
                if (transientRetries < rivetWorkflowStepTransientRetries) {
                  transientRetries += 1;
                  await runWhileParked(() => ctx.sleep(`${stepKey}~retry-${attempt}`, rivetWorkflowTransientRetryDelayMs(transientRetries, {
                    seed: JSON.stringify([meta.contract, meta.runId, stepKey, attempt]),
                    ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
                  })));
                  continue;
                }
                countedFailures += 1;
                if (countedFailures > retries) {
                  throw new Error(`${subject} failed after ${attempt} attempt${attempt === 1 ? '' : 's'}: ${result.message}`);
                }
                await runWhileParked(() => ctx.sleep(`${stepKey}~retry-${attempt}`, rivetWorkflowStepRetryDelayMs(countedFailures, stepOptions)));
                continue;
              }
              wrapped = result;
              break;
            } catch (cause) {
              releaseSlot?.();
              if (!isRivetWorkflowAttemptFailure(cause)) throw cause;
              if (locallyCancelled) throw new WorkflowCancelledSentinel();
              // An attempt that ran but never reached its own failure handler
              // exceeded its execution timeout.
              if (attemptStarted && !attemptLogged) {
                attemptAbort.abort(new Error(`${subject} attempt ${attempt} exceeded its execution timeout.`));
                logRivetWorkflowAttemptFailure({ contract: meta.contract, runId: meta.runId, step: stepKey, attempt, cause });
              }
              countedFailures += 1;
              if (countedFailures > retries) {
                const lastError = cause instanceof Error ? Reflect.get(cause, 'lastError') : undefined;
                throw new Error(`${subject} failed after ${attempt} attempt${attempt === 1 ? '' : 's'}: ${typeof lastError === 'string' ? lastError : 'unknown error'}`);
              }
              await runWhileParked(() => ctx.sleep(`${stepKey}~retry-${attempt}`, rivetWorkflowStepRetryDelayMs(countedFailures, stepOptions)));
            } finally {
              releaseSlot?.();
              ctx.abortSignal.removeEventListener('abort', abortAttempt);
              runtimeCancelSignal?.removeEventListener('abort', abortAttemptOnCancel);
              attemptSignal = undefined;
            }
          }
          if (isDetachedStartsEnvelope(wrapped)) {
            for (const start of wrapped.__archimancyDetachedStarts) await startDetachedChild(start);
            // typecast: the step recorded its own value (or its spilled blob) beside the starts it asked for.
            wrapped = wrapped.value as T | SqliteBlobEnvelope;
          }
          if (isDurableErrorEnvelope(wrapped)) {
            throw new ApplicationDurableError(wrapped.name, wrapped.payload, wrapped.message);
          }
          if (isNonRetryableErrorEnvelope(wrapped)) {
            throw new RivetWorkflowNonRetryableError(wrapped.message);
          }
          if (isSqliteBlobEnvelope(wrapped)) {
            return await loadBlobFromSqlite<T>(wrapped.__archimancySqliteBlobKey);
          }
          return wrapped;
        },
        async sleep(name: string, durationMs: number): Promise<void> {
          if (!Number.isFinite(durationMs) || durationMs < 0) {
            throw new Error('Workflow sleep duration must be a non-negative number of milliseconds.');
          }
          await runWhileParked(() => ctx.sleep(name, durationMs));
        },
        async sleepUntil(name: string, at: Date): Promise<void> {
          const timestampMs = at.getTime();
          if (Number.isNaN(timestampMs)) {
            throw new Error('Workflow sleepUntil requires a valid Date.');
          }
          await runWhileParked(() => ctx.sleepUntil(name, timestampMs));
        },
        async waitFor<TPayload extends object = object>(
          signalName: string,
          waitOptions?: RivetWorkflowWaitForOptions,
        ): Promise<TPayload | undefined> {
          const id = ++waitSequence;
          const deadlineMs = waitOptions?.timeoutMs !== undefined
            ? await ctx.step({
                name: `archimancy:wait-deadline:${signalName}:${id}`,
                timeout: defaultRivetWorkflowStepTimeoutMs,
                run: async () => Date.now() + (waitOptions.timeoutMs ?? 0),
              })
            : undefined;
          const payload = await ctx.loop<TPayload | undefined>(`archimancy:wait-for:${signalName}:${id}`, async (loopCtx) => {
            type SignalPollResult =
              | { readonly status: 'cancelled' }
              | { readonly status: 'empty' }
              | { readonly status: 'received'; readonly payloadJson: string };
            const consumed = await loopCtx.step<SignalPollResult>({
              name: 'check-signal',
              timeout: defaultRivetWorkflowStepTimeoutMs,
              run: async (stepCtx) => {
                const row = await readMetaRow(stepCtx.db);
                if (row?.cancelled || stepCtx.vars.cancelController.signal.aborted) {
                  return { status: 'cancelled' };
                }
                return stepCtx.db.transaction<SignalPollResult>(async (database) => {
                  const rows = await database.execute(
                    'SELECT seq, payload_json FROM archimancy_wf_signals WHERE signal_name = ? AND consumed = 0 ORDER BY seq ASC LIMIT 1',
                    signalName,
                  );
                  const found = rows[0];
                  if (!found) return { status: 'empty' };
                  await database.execute('UPDATE archimancy_wf_signals SET consumed = 1 WHERE seq = ?', integer(found.seq));
                  return { status: 'received', payloadJson: text(found.payload_json) };
                }, { name: 'archimancy.workflow.consumeSignal' });
              },
            });
            if (consumed.status === 'cancelled') {
              throw new WorkflowCancelledSentinel();
            }
            if (consumed.status === 'received') {
              return Loop.break(parseTypedJson<TPayload>(consumed.payloadJson));
            }
            if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
              return Loop.break(undefined);
            }
            if (deadlineMs !== undefined) {
              const winner = await runWhileParked(() => loopCtx.race('wait-or-timeout', [
                {
                  name: 'signal',
                  run: async (branchCtx) => {
                    await branchCtx.queue.next('wait-signal', { names: ['__archimancy_signal'] });
                    return 'signal';
                  },
                },
                {
                  name: 'cancel',
                  run: async (branchCtx) => {
                    await branchCtx.queue.next('wait-cancel', { names: ['__archimancy_cancel'] });
                    return 'cancel';
                  },
                },
                {
                  name: 'timeout',
                  run: async (branchCtx) => {
                    await branchCtx.sleepUntil('deadline', deadlineMs);
                    return 'timeout';
                  },
                },
              ]));
              if (winner.winner === 'cancel') throw new WorkflowCancelledSentinel();
              if (winner.winner === 'timeout') return Loop.break(undefined);
              return Loop.continue(undefined);
            }
            const winner = await runWhileParked(() => loopCtx.race('wait-or-cancel', [
              {
                name: 'signal',
                run: async (branchCtx) => {
                  await branchCtx.queue.next('wait-signal', { names: ['__archimancy_signal'] });
                  return 'signal';
                },
              },
              {
                name: 'cancel',
                run: async (branchCtx) => {
                  await branchCtx.queue.next('wait-cancel', { names: ['__archimancy_cancel'] });
                  return 'cancel';
                },
              },
            ]));
            if (winner.winner === 'cancel') throw new WorkflowCancelledSentinel();
            return Loop.continue(undefined);
          });
          return payload;
        },
        async child<TChildInput extends object, TChildOutput extends object>(
          childContract: string,
          childInput: TChildInput,
          childOptions?: RivetWorkflowChildOptions,
        ): Promise<TChildOutput> {
          const index = ++childSequence;
          const childKey = childOptions?.key ?? `${childContract}#${index}`;
          const childStepScope = `${childContract}#${index}:${childKey}`;
          const hasExplicitRunId = childOptions?.runId !== undefined;
          const childRunId = childOptions?.runId
            ? compactRivetRunId('child', childOptions.runId, true)
            : compactRivetRunId('child', `${meta.runId}:child:${childContract}:${childKey}`);
          const explicitPollMs = childOptions?.pollIntervalMs !== undefined
            ? Math.max(25, Math.min(10_000, Math.round(childOptions.pollIntervalMs)))
            : undefined;

          await ctx.step({
            name: `archimancy:child-start:${childStepScope}`,
            timeout: defaultRivetWorkflowStepTimeoutMs,
            run: async (stepCtx) => {
              const row = await readMetaRow(stepCtx.db);
              if (row?.cancelled || stepCtx.vars.cancelController.signal.aborted) {
                throw new WorkflowCancelledSentinel();
              }
              await stepCtx.db.execute(
                'INSERT OR IGNORE INTO archimancy_wf_children (child_key, contract, run_id, created_at) VALUES (?, ?, ?, ?)',
                childStepScope,
                childContract,
                childRunId,
                new Date().toISOString(),
              );
              // If an earlier ctx.child call in this parent already settled this exact childRunId
              // (for example, repeated explicit `key`), never re-create or re-run the child actor.
              if (await readSettledChildOutcome(stepCtx.db, childRunId)) {
                await markChildSettled(stepCtx.db, childStepScope);
                return { childRunId };
              }
              await callbacks.startChild({
                contract: childContract,
                runId: childRunId,
                input: childInput,
                metadata: sanitizeWorkflowMetadataForStorage(childOptions?.metadata),
                retainUntilMs: computeChildRetainUntilMs(meta.retainUntil, Date.now()),
                parentRef: {
                  contract: meta.contract,
                  runId: meta.runId,
                  childKey: childStepScope,
                },
                ...(hasExplicitRunId ? { sharedRunId: true } : {}),
              });
              return { childRunId };
            },
          });

          type ChildPollOutcome =
            | { readonly kind: 'pending' }
            | { readonly kind: 'cancelled' }
            | { readonly kind: 'succeeded'; readonly resultJson?: string; readonly resultBlobKey?: string }
            | {
                readonly kind: 'failed';
                readonly durableError?: { readonly name: string; readonly payload: object; readonly message: string };
                readonly error?: ApplicationWorkflowExecutionFailure;
              };

          const childOutcome = await ctx.loop<number, ChildPollOutcome>({
            name: `archimancy:child-await:${childStepScope}`,
            state: 0,
            run: async (loopCtx, waitAttempt) => {
              const status = await loopCtx.step<ChildPollOutcome>({
                name: 'poll-child',
                timeout: defaultRivetWorkflowStepTimeoutMs,
                run: async (stepCtx) => {
                  const outcome = await (async (): Promise<ChildPollOutcome> => {
                    const cachedOutcome = await readSettledChildOutcome(stepCtx.db, childRunId);
                    if (cachedOutcome) return cachedOutcome;
                    const row = await readMetaRow(stepCtx.db);
                    if (row?.cancelled || stepCtx.vars.cancelController.signal.aborted) {
                      await callbacks.cancelChild(childContract, childRunId).catch(() => undefined);
                      return { kind: 'cancelled' };
                    }
                    const observed = await callbacks.observeChild(childContract, childRunId);
                    if (!observed) return { kind: 'pending' };
                    if (observed.phase === 'Succeeded') {
                      const resultJson = JSON.stringify(observed.result ?? {});
                      if (Buffer.byteLength(resultJson, 'utf8') > rivetWorkflowSqliteBlobSpillThresholdBytes) {
                        const blobKey = `child:${childStepScope}`;
                        await stepCtx.db.execute(
                          'INSERT OR REPLACE INTO archimancy_wf_step_blobs (blob_key, value_json, created_at) VALUES (?, ?, ?)',
                          blobKey,
                          resultJson,
                          new Date().toISOString(),
                        );
                        return { kind: 'succeeded', resultBlobKey: blobKey };
                      }
                      return { kind: 'succeeded', resultJson };
                    }
                    if (observed.phase === 'Cancelled') {
                      return { kind: 'cancelled' };
                    }
                    if (observed.phase === 'Failed' || observed.phase === 'TimedOut') {
                      return {
                        kind: 'failed',
                        ...(observed.durableError ? { durableError: observed.durableError } : {}),
                        ...(observed.error ? { error: observed.error } : {}),
                      };
                    }
                    return { kind: 'pending' };
                  })();
                  // A settled child is no longer re-read when the parent wakes, and its
                  // terminal outcome is retained for any sibling/subsequent call sharing childRunId.
                  if (outcome.kind !== 'pending') {
                    await recordSettledChildOutcome(stepCtx.db, childRunId, outcome);
                    await markChildSettled(stepCtx.db, childStepScope);
                  }
                  return outcome;
                },
              });
              if (status.kind === 'succeeded' || status.kind === 'cancelled' || status.kind === 'failed') {
                return Loop.break(status);
              }
              const fallbackSleepMs = explicitPollMs !== undefined
                ? Math.min(10_000, explicitPollMs * (2 ** Math.min(waitAttempt, 5)))
                : callbacks.notifyChildDone
                  ? pushedChildAwaitFallbackMs
                  : (defaultChildAwaitFallbackBackoffMs[
                    Math.min(waitAttempt, defaultChildAwaitFallbackBackoffMs.length - 1)
                  ] ?? 10_000);
              await runWhileParked(() => loopCtx.race('wait-child', [
                {
                  name: 'child-done',
                  run: async (branchCtx) => {
                    await branchCtx.queue.next('wait-child-done', { names: ['__archimancy_child_done'] });
                    return 'child-done';
                  },
                },
                {
                  name: 'cancel',
                  run: async (branchCtx) => {
                    await branchCtx.queue.next('wait-cancel', { names: ['__archimancy_cancel'] });
                    return 'cancel';
                  },
                },
                {
                  name: 'fallback',
                  run: async (branchCtx) => {
                    await branchCtx.sleep('child-poll-fallback', fallbackSleepMs);
                    return 'fallback';
                  },
                },
              ]));
              return Loop.continue(waitAttempt + 1);
            },
          });

          // Best-effort post-settlement ack strictly after `poll-child` durably persisted the
          // child's outcome and marked it settled, and strictly for unique 1-to-1 owned child
          // runs (explicit deterministic `runId` children may be shared across multiple parents).
          // Intentionally outside any `ctx.step(...)` so N-1 replay histories stay byte-identical;
          // old children without `ackParentSettled` or already-destroyed children on replay are
          // silently ignored.
          if (!hasExplicitRunId && callbacks.ackChildSettled) {
            const parentRuntime = actorRuntimeByActorId.get(ctx.actorId);
            const alreadyAcked = parentRuntime?.vars.ackedChildRunIds?.has(childRunId) === true;
            if (!alreadyAcked) {
              const parentDb = parentRuntime?.db;
              const unsettledSiblings = parentDb
                ? await countUnsettledChildSiblings(parentDb, childRunId).catch(() => 1)
                : 0;
              if (unsettledSiblings === 0) {
                try {
                  const ackedOutcome = await callbacks.ackChildSettled(childContract, childRunId);
                  if (ackedOutcome !== false && parentRuntime) {
                    const acked = parentRuntime.vars.ackedChildRunIds ?? new Set<string>();
                    parentRuntime.vars.ackedChildRunIds = acked;
                    if (acked.size >= maxCachedAckedChildRunIds) {
                      const oldest = acked.values().next().value;
                      if (oldest !== undefined) acked.delete(oldest);
                    }
                    acked.add(childRunId);
                  }
                } catch {
                  // Best-effort post-settlement ack; transient errors retry on the next replay.
                }
              }
            }
          }

          if (childOutcome.kind === 'cancelled') {
            throw new WorkflowCancelledSentinel();
          }
          if (childOutcome.kind === 'failed') {
            if (childOutcome.durableError) {
              throw new ApplicationDurableError(
                childOutcome.durableError.name,
                childOutcome.durableError.payload,
                childOutcome.durableError.message,
              );
            }
            throw new Error(childOutcome.error?.message ?? `Child workflow ${childContract} (${childRunId}) failed.`);
          }
          if (childOutcome.kind !== 'succeeded') {
            throw new Error(`Child workflow ${childContract} (${childRunId}) terminated in unexpected state.`);
          }
          if (childOutcome.resultBlobKey) {
            return await loadBlobFromSqlite<TChildOutput>(childOutcome.resultBlobKey);
          }
          return parseTypedJson<TChildOutput>(childOutcome.resultJson ?? '{}');
        },
        async spawnDetachedChild<TChildInput extends object>(
          childContract: string,
          childInput: TChildInput,
          childOptions?: RivetWorkflowChildOptions,
        ): Promise<{ readonly runId: string }> {
          const start: DeferredDetachedStart = {
            contract: childContract,
            input: childInput,
            ...(childOptions?.key !== undefined ? { key: childOptions.key } : {}),
            ...(childOptions?.runId !== undefined ? { runId: childOptions.runId } : {}),
            ...(childOptions?.startAfterMs !== undefined ? { startAfterMs: childOptions.startAfterMs } : {}),
            metadata: sanitizeWorkflowMetadataForStorage(childOptions?.metadata),
          };
          if (openStepDetachedStarts) {
            // Asked for inside a step: recorded with the step's outcome and started, in order, once it closes, where
            // each takes the next child index. Its run id is that start's.
            const index = childSequence + openStepDetachedStarts.length + 1;
            openStepDetachedStarts.push(start);
            return { runId: detachedChildRunId(childContract, index, start).childRunId };
          }
          return startDetachedChild(start);
        },
        async continueAsNew(nextInput: object, continueOptions?: RivetWorkflowContinueAsNewOptions): Promise<never> {
          const nextRunId = continueOptions?.runId
            ? compactRivetRunId('cont', continueOptions.runId, true)
            : compactRivetRunId('cont', `${meta.runId}:cont`);
          await ctx.step({
            name: 'archimancy:continue-as-new',
            timeout: defaultRivetWorkflowStepTimeoutMs,
            run: async (stepCtx) => {
              await callbacks.startChild({
                contract: meta.contract,
                runId: nextRunId,
                input: nextInput,
                metadata: continueOptions?.metadata
                  ? sanitizeWorkflowMetadataForStorage(continueOptions.metadata)
                  : meta.metadata,
                workflowRevision: meta.workflowRevision,
                retainUntilMs: computeChildRetainUntilMs(meta.retainUntil, Date.now()),
                ...delayedRunStart(continueOptions?.afterMs),
              });
              await stepCtx.db.execute(
                'UPDATE archimancy_wf_meta SET continued_to_run_id = ?, phase = ?, finished_at = ? WHERE id = 1',
                nextRunId,
                'Succeeded',
                new Date().toISOString(),
              );
              return nextRunId;
            },
          });
          throw new WorkflowContinueAsNewSentinel(nextRunId);
        },
        async reportProgress(progress: unknown): Promise<void> {
          const progressId = ++stepSequence;
          await ctx.step({
            name: `archimancy:progress:${progressId}`,
            timeout: defaultRivetWorkflowStepTimeoutMs,
            run: async (stepCtx) => {
              await stepCtx.db.execute(
                'UPDATE archimancy_wf_meta SET progress_json = ? WHERE id = 1',
                JSON.stringify(progress),
              );
            },
          });
        },
      };

      // `archimancy:mark-running` is a recorded step, so on replay it replays
      // `{ proceed: true }` from history without re-reading SQLite. Always
      // re-check live SQLite metadata immediately before entering user workflow
      // code so a cancelled or terminal actor exits cleanly without re-entering
      // `callbacks.execute(...)`.
      const liveRuntime = actorRuntimeByActorId.get(ctx.actorId);
      if (liveRuntime) {
        const liveMeta = await readMetaRow(liveRuntime.db);
        if (liveMeta) {
          liveRuntime.cachedMeta = liveMeta;
          if (liveMeta.cancelled || isTerminalPhase(liveMeta.phase)) {
            locallyCancelled = liveMeta.cancelled || liveMeta.phase === 'Cancelled';
            if (liveMeta.cancelled && !isTerminalPhase(liveMeta.phase)) {
              await liveRuntime.db.execute(
                'UPDATE archimancy_wf_meta SET phase = ?, finished_at = COALESCE(finished_at, ?) WHERE id = 1',
                'Cancelled',
                new Date().toISOString(),
              );
            }
            await notifyParentTerminal(liveRuntime.db, liveMeta.contract, liveMeta.runId);
            return;
          }
          const replayNowMs = Date.now();
          if (liveMeta.expiresAt !== undefined && replayNowMs >= liveMeta.expiresAt) {
            await finalizeExpiredWorkflowRun(liveRuntime.db, liveMeta, replayNowMs, 'replay');
            await notifyParentTerminal(liveRuntime.db, liveMeta.contract, liveMeta.runId);
            return;
          }
        }
      }

      try {
        durableRunActive = true;
        let result: object;
        try {
          await acquireRunDurableSlot(ctx.abortSignal);
          result = await runApplicationEventLoopWork(`workflow ${meta.contract}`, () => callbacks.execute(meta.contract, executionContext));
        } finally {
          durableRunActive = false;
          releaseRunDurableSlot();
        }
        await ctx.step({
          name: 'archimancy:complete',
          timeout: defaultRivetWorkflowStepTimeoutMs,
          run: async (stepCtx) => {
            const row = await readMetaRow(stepCtx.db);
            if (row?.cancelled || row?.phase === 'Cancelled') return;
            await stepCtx.db.execute(
              'UPDATE archimancy_wf_meta SET phase = ?, result_json = ?, finished_at = ? WHERE id = 1',
              'Succeeded',
              JSON.stringify(result),
              new Date().toISOString(),
            );
            await notifyParentTerminal(stepCtx.db, meta.contract, meta.runId);
          },
        });
        const completedRuntime = actorRuntimeByActorId.get(ctx.actorId);
        if (completedRuntime) {
          delete completedRuntime.cachedMeta;
          await reclaimAndScheduleTerminalRun(completedRuntime).catch(() => undefined);
        }
      } catch (cause) {
        if (isRivetWorkflowControlError(cause)) {
          throw cause;
        }
        if (isRivetWorkflowHistoryDivergedError(cause)) {
          logRivetWorkflowHistoryDiverged({
            contract: meta.contract,
            runId: meta.runId,
            attempt: currentAttempt,
            persistedWorkflowRevision: meta.workflowRevision,
            ...(activeWorkflowRevision !== undefined ? { activeWorkflowRevision } : {}),
            cause,
          });
          logRivetWorkflowAttemptFailure({
            contract: meta.contract,
            runId: meta.runId,
            attempt: currentAttempt,
            terminal: true,
            cause,
          });
          const runtime = actorRuntimeByActorId.get(ctx.actorId);
          if (runtime) {
            const failure: ApplicationWorkflowExecutionFailure = {
              code: 'WORKFLOW_HISTORY_DIVERGED',
              message: formatRivetWorkflowHistoryDivergedMessage(
                cause,
                meta.workflowRevision,
                activeWorkflowRevision,
              ),
              retryable: false,
            };
            await runtime.db.execute(
              'UPDATE archimancy_wf_meta SET phase = ?, error_json = ?, finished_at = ? WHERE id = 1',
              'Failed',
              JSON.stringify(failure),
              new Date().toISOString(),
            );
            await notifyParentTerminal(runtime.db, meta.contract, meta.runId);
          }
          throw cause;
        }
        if (cause instanceof WorkflowContinueAsNewSentinel) {
          const contRuntime = actorRuntimeByActorId.get(ctx.actorId);
          if (contRuntime) {
            delete contRuntime.cachedMeta;
            await reclaimAndScheduleTerminalRun(contRuntime).catch(() => undefined);
          }
          return;
        }
        if (!(cause instanceof WorkflowCancelledSentinel) && !isApplicationDurableError(cause)) {
          logRivetWorkflowAttemptFailure({
            contract: meta.contract,
            runId: meta.runId,
            attempt: currentAttempt,
            terminal: true,
            cause,
          });
        }
        await ctx.step({
          name: 'archimancy:finalize-error',
          timeout: defaultRivetWorkflowStepTimeoutMs,
          run: async (stepCtx) => {
            const row = await readMetaRow(stepCtx.db);
            const finishedAt = new Date().toISOString();
            if (cause instanceof WorkflowCancelledSentinel || row?.cancelled || row?.phase === 'Cancelled') {
              await stepCtx.db.execute(
                'UPDATE archimancy_wf_meta SET phase = ?, finished_at = ? WHERE id = 1',
                'Cancelled',
                row?.finishedAt ?? finishedAt,
              );
              await notifyParentTerminal(stepCtx.db, meta.contract, meta.runId);
              return;
            }
            if (isApplicationDurableError(cause)) {
              const durable = {
                name: cause.durable.name,
                payload: cause.durable.payload,
                message: cause.message,
              };
              const failure: ApplicationWorkflowExecutionFailure = {
                code: `DURABLE_${cause.durable.name}`,
                message: cause.message,
                retryable: false,
              };
              await stepCtx.db.execute(
                'UPDATE archimancy_wf_meta SET phase = ?, error_json = ?, durable_error_json = ?, finished_at = ? WHERE id = 1',
                'Failed',
                JSON.stringify(failure),
                JSON.stringify(durable),
                finishedAt,
              );
              await notifyParentTerminal(stepCtx.db, meta.contract, meta.runId);
              return;
            }
            const failure: ApplicationWorkflowExecutionFailure = {
              code: 'WORKFLOW_EXECUTION_FAILED',
              message: cause instanceof Error ? cause.message : String(cause),
              retryable: false,
            };
            await stepCtx.db.execute(
              'UPDATE archimancy_wf_meta SET phase = ?, error_json = ?, finished_at = ? WHERE id = 1',
              'Failed',
              JSON.stringify(failure),
              finishedAt,
            );
            await notifyParentTerminal(stepCtx.db, meta.contract, meta.runId);
          },
        });
        const failedRuntime = actorRuntimeByActorId.get(ctx.actorId);
        if (failedRuntime) {
          delete failedRuntime.cachedMeta;
          await reclaimAndScheduleTerminalRun(failedRuntime).catch(() => undefined);
        }
      }
    }, {
      onError: async (c, event) => {
        // RivetKit emits WorkflowErrorEvent as { step } | { rollback } | { workflow }.
        // Retryable { step } and { rollback } events are non-terminal: never finalize or
        // push-wake the parent on them, or a child retry will prematurely fail its parent.
        if (!event || typeof event !== 'object' || !('workflow' in event)) return;
        // Ensure unexpected terminal workflow-engine / KV failures never strand a run in 'Admitted' or 'Running'.
        try {
          const row = await readMetaRow(c.db);
          if (row && !isTerminalPhase(row.phase)) {
            const workflowEvent = Reflect.get(event, 'workflow');
            const eventError = workflowEvent && typeof workflowEvent === 'object'
              ? Reflect.get(workflowEvent, 'error')
              : undefined;
            const errorMessage = eventError && typeof eventError === 'object' && typeof Reflect.get(eventError, 'message') === 'string'
              ? String(Reflect.get(eventError, 'message'))
              : 'Workflow engine execution failed.';
            const failure: ApplicationWorkflowExecutionFailure = {
              code: 'WORKFLOW_ENGINE_FAILED',
              message: errorMessage,
              retryable: false,
            };
            await c.db.execute(
              'UPDATE archimancy_wf_meta SET phase = ?, error_json = ?, finished_at = COALESCE(finished_at, ?) WHERE id = 1',
              'Failed',
              JSON.stringify(failure),
              new Date().toISOString(),
            );
            logRivetWorkflowAttemptFailure({
              contract: row.contract,
              runId: row.runId,
              attempt: c.vars.currentAttempt,
              terminal: true,
              cause: new Error(errorMessage),
            });
            await notifyParentTerminal(c.db, row.contract, row.runId);
            await reclaimAndScheduleTerminalRun(c).catch(() => undefined);
          }
        } catch {
          // Best-effort fatal finalization.
        }
      },
    }),
    actions: {
      describe: async () => ({ protocol: rivetWorkflowRunProtocol }),

      startRun: async (c, request: RivetWorkflowStartRequest): Promise<RivetWorkflowStartResult> => {
        if (!request.contract || !request.runId) {
          throw new UserError('Workflow start requires contract and runId.');
        }
        if (request.retainUntilMs !== undefined && (!Number.isSafeInteger(request.retainUntilMs) || request.retainUntilMs < 0)) {
          throw new UserError('Workflow start retainUntilMs must be a non-negative safe integer.');
        }
        const outcome = await c.db.transaction(async (database) => {
          const existing = await readMetaRow(database);
          const nowMs = Date.now();
          const boundedRetainUntilMs = request.retainUntilMs !== undefined
            ? (workflowRetentionMs !== undefined
              ? Math.min(request.retainUntilMs, nowMs + workflowRetentionMs)
              : request.retainUntilMs)
            : undefined;
          if (existing) {
            const demoteToShared = existing.isChild === true && (request.sharedRunId === true || !request.parentRef);
            const extendRetain = boundedRetainUntilMs !== undefined
              && (existing.retainUntil === undefined || boundedRetainUntilMs > existing.retainUntil);
            if (demoteToShared && extendRetain) {
              await database.execute(
                'UPDATE archimancy_wf_meta SET is_child = 0, parent_settled_at = NULL, retain_until = ? WHERE id = 1',
                boundedRetainUntilMs,
              );
            } else if (demoteToShared) {
              await database.execute(
                'UPDATE archimancy_wf_meta SET is_child = 0, parent_settled_at = NULL WHERE id = 1',
              );
            } else if (extendRetain) {
              await database.execute(
                'UPDATE archimancy_wf_meta SET retain_until = ? WHERE id = 1',
                boundedRetainUntilMs,
              );
            }
            return { runId: existing.runId, admittedAt: existing.admittedAt, alreadyExisted: true, expiredAtStart: false };
          }
          const admittedAt = new Date(nowMs).toISOString();
          const expiredAt = request.expiresAt !== undefined && nowMs >= request.expiresAt ? request.expiresAt : undefined;
          const expiredAtStart = expiredAt !== undefined;
          const expiredError: ApplicationWorkflowExecutionFailure | undefined = expiredAt !== undefined
            ? {
                code: 'WORKFLOW_RUN_EXPIRED',
                message: `Scheduled workflow run ${request.contract}/${request.runId} expired at ${new Date(expiredAt).toISOString()} before starting.`,
                retryable: false,
              }
            : undefined;
          await database.execute(
            `INSERT INTO archimancy_wf_meta (
              id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
              error_json, cancelled, init_queued, cancel_queued, scheduled_at, expires_at, admitted_at, finished_at, retain_until, is_child
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)`,
            request.contract,
            request.runId,
            request.workflowRevision ?? 'v1',
            expiredAtStart ? 'TimedOut' : 'Admitted',
            JSON.stringify(request.input),
            JSON.stringify(request.metadata ?? {}),
            expiredError ? JSON.stringify(expiredError) : null,
            request.scheduledAt ?? null,
            request.expiresAt ?? null,
            admittedAt,
            expiredAtStart ? admittedAt : null,
            boundedRetainUntilMs ?? null,
            request.parentRef && request.sharedRunId !== true ? 1 : 0,
          );
          if (request.parentRef) {
            await database.execute(
              'INSERT OR IGNORE INTO archimancy_wf_parent (id, contract, run_id, child_key) VALUES (1, ?, ?, ?)',
              request.parentRef.contract,
              request.parentRef.runId,
              request.parentRef.childKey,
            );
          }
          return { runId: request.runId, admittedAt, alreadyExisted: false, expiredAt };
        }, { name: 'archimancy.workflow.startRun' });
        actorRuntimeByActorId.set(c.actorId, {
          actorId: c.actorId,
          db: c.db,
          vars: c.vars,
          schedule: c.schedule,
        });
        if (outcome.expiredAt !== undefined) {
          logRivetWorkflowRunExpired({
            contract: request.contract,
            runId: request.runId,
            expiresAt: outcome.expiredAt,
            nowMs: Date.now(),
            stage: 'start',
          });
          await reclaimAndScheduleTerminalRun(c).catch(() => undefined);
          if (request.parentRef && callbacks.notifyChildDone) {
            await callbacks.notifyChildDone(request.parentRef.contract, request.parentRef.runId, {
              childKey: request.parentRef.childKey,
              childContract: request.contract,
              childRunId: request.runId,
            }).catch(() => undefined);
          }
        } else if (!outcome.alreadyExisted) {
          await c.queue.send('__archimancy_init', { kind: 'start' });
          await c.db.execute('UPDATE archimancy_wf_meta SET init_queued = 1 WHERE id = 1');
        } else if (request.parentRef) {
          // If an idempotent child run was already terminal before this parent attached, wake parent immediately.
          const current = await readMetaRow(c.db);
          if (current && isTerminalPhase(current.phase) && callbacks.notifyChildDone) {
            await callbacks.notifyChildDone(request.parentRef.contract, request.parentRef.runId, {
              childKey: request.parentRef.childKey,
              childContract: current.contract,
              childRunId: current.runId,
            }).catch(() => undefined);
          }
        }
        return { runId: outcome.runId, admittedAt: outcome.admittedAt, alreadyExisted: outcome.alreadyExisted };
      },

      notifyChildDone: async (c, event: RivetWorkflowChildDoneEvent): Promise<void> => {
        await c.queue.send('__archimancy_child_done', event);
      },

      observe: async (c): Promise<RivetWorkflowObservationRecord | undefined> => {
        const row = await readMetaRow(c.db);
        if (!row) return undefined;
        return {
          contract: row.contract,
          runId: row.runId,
          workflowRevision: row.workflowRevision,
          phase: row.phase,
          ...(row.progress !== undefined ? { progress: row.progress } : {}),
          ...(row.result !== undefined ? { result: row.result } : {}),
          ...(row.error !== undefined ? { error: row.error } : {}),
          ...(row.durableError !== undefined ? { durableError: row.durableError } : {}),
          admittedAt: row.admittedAt,
          ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
          ...(row.finishedAt !== undefined ? { finishedAt: row.finishedAt } : {}),
          ...(row.continuedToRunId !== undefined ? { continuedToRunId: row.continuedToRunId } : {}),
        };
      },

      sendSignal: async (
        c,
        request: { readonly signal: string; readonly payload: object; readonly metadata?: RivetWorkflowStoredMetadata },
      ): Promise<void> => {
        if (!request.signal) throw new UserError('Workflow signal requires a non-empty signal name.');
        const insertedSeq = await c.db.transaction(async (database) => {
          await database.execute(
            'INSERT INTO archimancy_wf_signals (signal_name, payload_json, metadata_json, consumed, wake_sent, received_at) VALUES (?, ?, ?, 0, 0, ?)',
            request.signal,
            JSON.stringify(request.payload),
            JSON.stringify(request.metadata ?? {}),
            new Date().toISOString(),
          );
          const seqRows = await database.execute(
            'SELECT MAX(seq) AS max_seq FROM archimancy_wf_signals WHERE signal_name = ?',
            request.signal,
          );
          const seq = seqRows[0]?.max_seq;
          return seq !== undefined && seq !== null ? integer(seq) : undefined;
        }, { name: 'archimancy.workflow.sendSignal' });
        await c.queue.send('__archimancy_signal', { signal: request.signal });
        if (insertedSeq !== undefined) {
          await c.db.execute(
            'UPDATE archimancy_wf_signals SET wake_sent = 1 WHERE signal_name = ? AND seq <= ? AND wake_sent = 0',
            request.signal,
            insertedSeq,
          );
        }
      },

      cancel: async (c): Promise<{ readonly cancelled: boolean }> => {
        const { children, updated } = await c.db.transaction(async (database) => {
          const row = await readMetaRow(database);
          const listed = await listPendingCancelledChildren(database);
          if (!row) return { children: listed, updated: false };
          if (isTerminalPhase(row.phase)) return { children: listed, updated: row.phase === 'Cancelled' };
          await database.execute(
            'UPDATE archimancy_wf_meta SET cancelled = 1, phase = ?, finished_at = COALESCE(finished_at, ?) WHERE id = 1',
            'Cancelled',
            new Date().toISOString(),
          );
          return { children: listed, updated: true };
        }, { name: 'archimancy.workflow.cancel' });

        const activeRuntime = actorRuntimeByActorId.get(c.actorId);
        if (activeRuntime) {
          delete activeRuntime.cachedMeta;
        }
        if (!c.vars.cancelController.signal.aborted) {
          c.vars.cancelController.abort();
        }
        await c.queue.send('__archimancy_cancel', { cancelled: true });
        if (updated) {
          await c.db.execute('UPDATE archimancy_wf_meta SET cancel_queued = 1 WHERE id = 1');
        }
        if (updated && callbacks.notifyChildDone) {
          const parent = await readParentRow(c.db);
          const metaRow = await readMetaRow(c.db);
          if (parent && metaRow) {
            // Keep parent notification non-blocking; the parent's fallback poll covers lost pushes.
            const notifyPromise = callbacks.notifyChildDone(parent.contract, parent.runId, {
              childKey: parent.childKey,
              childContract: metaRow.contract,
              childRunId: metaRow.runId,
            }).catch(() => undefined);
            if (typeof c.keepAwake === 'function') {
              c.keepAwake(notifyPromise);
            }
          }
        }

        // Never block cancel() synchronously on child RPC fan-out. Arm a durable
        // safety-net alarm BEFORE returning so a crash/eviction before the keepAwake
        // drain finishes can never leave pending child cancellations alarm-less.
        if (updated && children.length > 0) {
          if (c.schedule) {
            const safetyNetDelayMs = Math.max(1_000, Math.min(totalCancelTimeoutMs + 1_000, 30_000));
            const safetyNetAtMs = Date.now() + safetyNetDelayMs;
            const existingAlarms = await c.schedule.list().catch(() => []);
            const hasEarlierDrainAlarm = existingAlarms.some(
              (entry) => entry.action === 'drainCancelledChildren'
                && typeof entry.runAt === 'number'
                && entry.runAt <= safetyNetAtMs,
            );
            if (!hasEarlierDrainAlarm) {
              await c.schedule.at(safetyNetAtMs, 'drainCancelledChildren', 0).catch(() => undefined);
            }
          }
          scheduleChildCancelDrain(c, 0);
        } else if (updated) {
          await reclaimAndScheduleTerminalRun(c).catch(() => undefined);
        }
        return { cancelled: updated };
      },

      drainCancelledChildren: async (c, alarmAttempt = 0): Promise<{ readonly scheduled: boolean }> => {
        const row = await readMetaRow(c.db);
        if (row?.phase !== 'Cancelled') {
          return { scheduled: false };
        }
        const normalizedAttempt = Number.isSafeInteger(alarmAttempt) && alarmAttempt >= 0 ? alarmAttempt : 0;
        return { scheduled: scheduleChildCancelDrain(c, normalizedAttempt) };
      },

      ackParentSettled: async (
        c,
      ): Promise<{ readonly acknowledged: boolean; readonly reason?: 'missing' | 'not-child' | 'not-terminal' | 'disabled'; readonly scheduled?: boolean }> => runSerializedTerminalWork(c.actorId, async () => {
        const runtime = actorRuntimeByActorId.get(c.actorId);
        const vars = runtime?.vars ?? c.vars;
        if (isActorStoppingOrDestroying(vars, c.abortSignal)) {
          return { acknowledged: false, scheduled: false };
        }
        let committed = false;
        try {
          const nowMs = Date.now();
          const outcome = await c.db.transaction(async (database) => {
            const row = await readMetaRow(database);
            if (!row) return { acknowledged: false as const, reason: 'missing' as const };
            if (row.isChild !== true) return { acknowledged: false as const, reason: 'not-child' as const };
            if (!isTerminalPhase(row.phase)) return { acknowledged: false as const, reason: 'not-terminal' as const };
            const settledAt = row.parentSettledAt ?? nowMs;
            const loweredRetainUntil = row.retainUntil !== undefined ? Math.min(row.retainUntil, settledAt) : settledAt;
            await database.execute(
              'UPDATE archimancy_wf_meta SET parent_settled_at = COALESCE(parent_settled_at, ?), retain_until = ? WHERE id = 1',
              settledAt,
              loweredRetainUntil,
            );
            return {
              acknowledged: true as const,
              row: { ...row, parentSettledAt: settledAt, retainUntil: loweredRetainUntil },
            };
          }, { name: 'archimancy.workflow.ackParentSettled' });
          if (!outcome.acknowledged) return outcome;
          committed = true;
          if (runtime) delete runtime.cachedMeta;
          if (completedRunRetentionMs === false) {
            return { acknowledged: true, reason: 'disabled', scheduled: false };
          }
          if (isActorStoppingOrDestroying(vars, c.abortSignal)) {
            return { acknowledged: true, scheduled: false };
          }
          const scheduled = await scheduleTerminalCompaction(c.schedule, outcome.row, nowMs).catch(() => false);
          return { acknowledged: true, scheduled };
        } catch (cause) {
          if (isRivetActorClosingError(cause)) {
            return { acknowledged: committed, scheduled: false };
          }
          throw cause;
        }
      }),

      compactCompletedRun: async (c): Promise<RivetWorkflowCompactionResult> => {
        if (completedRunRetentionMs === false) {
          return { compacted: false, reason: 'disabled' };
        }
        const permitted = await runWithMaintenancePermit<RivetWorkflowCompactionResult>(wakeMaintenanceSlots, c.abortSignal, () => runSerializedTerminalWork(c.actorId, async (): Promise<RivetWorkflowCompactionResult> => {
          const runtime = actorRuntimeByActorId.get(c.actorId);
          const vars = runtime?.vars ?? c.vars;
          if (isActorStoppingOrDestroying(vars, c.abortSignal)) {
            return { compacted: false };
          }
          const scheduleDestroyRetry = async (nowMs: number): Promise<void> => {
            if (!c.schedule) return;
            const retryAtMs = nowMs + rivetDestroyRetryDelayMs;
            const existing = await c.schedule.list().catch(() => []);
            const hasRetry = existing.some(
              (entry) => entry.action === 'compactCompletedRun'
                && typeof entry.runAt === 'number'
                && entry.runAt > nowMs + 1_000
                && entry.runAt <= retryAtMs + 1_000,
            );
            if (!hasRetry) {
              await c.schedule.at(retryAtMs, 'compactCompletedRun').catch(() => undefined);
            }
          };
          const attemptDestroyWithoutCompaction = async (
            nowMs: number,
          ): Promise<'aborted' | 'pending-cancels' | 'deferred' | 'destroyed' | 'unavailable'> => {
            if (vars?.pendingChildCancelDrainPromise) return 'pending-cancels';
            const pendingCancels = await listPendingCancelledChildren(c.db);
            if (pendingCancels.length > 0) {
              scheduleChildCancelDrain(c, 0);
              return 'pending-cancels';
            }
            // Check abort/destroying BEFORE cancelling any alarm so a stopping actor
            // never cancels its own cleanup alarm and returns without destroying.
            if (isActorStoppingOrDestroying(vars, c.abortSignal)) return 'aborted';
            if (isActorScheduledFire(c)) {
              // Arm a durable 60s safety-net alarm FIRST so a crash/SIGTERM/onSleep during
              // the 25ms deferred-destroy window can never leave the actor alarm-less.
              const retryAtMs = nowMs + rivetDestroyRetryDelayMs;
              await scheduleDestroyRetry(nowMs);
              let keptSafety = false;
              await cancelCompactCompletedRunAlarms(c.schedule, (entry) => {
                if (typeof entry.runAt !== 'number') return false;
                if (entry.runAt <= nowMs + 1_000) return true;
                if (!keptSafety && entry.runAt > nowMs + 1_000 && entry.runAt <= retryAtMs + 1_000) {
                  keptSafety = true;
                  return true;
                }
                return false;
              });
              if (isActorStoppingOrDestroying(vars, c.abortSignal)) return 'aborted';
              // Defer c.destroy() until after the scheduled action returns so RivetKit commits
              // its post-action alarm metadata before tearing down the actor/database.
              scheduleDeferredDestroy(c, vars, () => {});
              return 'deferred';
            }
            await cancelCompactCompletedRunAlarms(c.schedule);
            if (isActorStoppingOrDestroying(vars, c.abortSignal)) {
              // Abort raced alarm cancellation: re-arm a retry alarm so the run is never alarm-less.
              await scheduleDestroyRetry(nowMs);
              return 'aborted';
            }
            const destroyed = tryDestroyActor(c);
            if (destroyed) {
              if (vars) vars.destroying = true;
              return 'destroyed';
            }
            return 'unavailable';
          };
          try {
            const nowMs = Date.now();
            const precheck = await readMetaRow(c.db);
            if (!precheck) return { compacted: false, reason: 'missing' };
            if (!isTerminalPhase(precheck.phase)) return { compacted: false, reason: 'not-terminal' };
            const preDestroyAtMs = effectiveDestroyAtMs(precheck, completedRunRetentionMs, workflowRetentionMs);
            if (preDestroyAtMs !== undefined && nowMs >= preDestroyAtMs) {
              // Past destroy deadline: skip ALL DELETE/UPDATE/VACUUM and destroy directly.
              const outcome = await attemptDestroyWithoutCompaction(nowMs);
              if (outcome !== 'unavailable') {
                return precheck.compactedAt !== undefined
                  ? { compacted: false, reason: 'already-compacted' }
                  : { compacted: false };
              }
              // Only fall back to compaction + VACUUM if destroy is unavailable/failed.
              const fallback = await c.db.transaction(async (database) =>
                compactTerminalWorkflowRun(database, {
                  retentionMs: completedRunRetentionMs,
                  ...(workflowRetentionMs !== undefined ? { workflowRetentionMs } : {}),
                  nowMs,
                }),
              { name: 'archimancy.workflow.compactCompletedRun' });
              if (fallback.compacted) {
                if (runtime) delete runtime.cachedMeta;
                await tryVacuumWorkflowDatabase(c.db);
              }
              await scheduleDestroyRetry(nowMs);
              return fallback;
            }

            const result = await c.db.transaction(async (database) =>
              compactTerminalWorkflowRun(database, {
                retentionMs: completedRunRetentionMs,
                ...(workflowRetentionMs !== undefined ? { workflowRetentionMs } : {}),
                nowMs,
              }),
            { name: 'archimancy.workflow.compactCompletedRun' });
            if (isActorStoppingOrDestroying(vars, c.abortSignal)) {
              return result;
            }
            if (result.compacted) {
              if (runtime) delete runtime.cachedMeta;
            } else if (result.reason === 'not-expired') {
              await scheduleTerminalCompaction(c.schedule, await readMetaRow(c.db), nowMs, {
                rescheduling: true,
                ...(c.actorId ? { actorId: c.actorId } : {}),
              }).catch(() => undefined);
              return result;
            } else if (result.reason === 'pending-child-cancels') {
              scheduleChildCancelDrain(c, 0);
              return result;
            }
            if (result.compacted || result.reason === 'already-compacted') {
              if (vars?.pendingChildCancelDrainPromise) {
                return result;
              }
              const current = await readMetaRow(c.db);
              const destroyAtMs = current ? effectiveDestroyAtMs(current, completedRunRetentionMs, workflowRetentionMs) : undefined;
              if (!current || !isTerminalPhase(current.phase) || destroyAtMs === undefined) {
                return result;
              }
              if (nowMs < destroyAtMs) {
                if (result.compacted) {
                  await tryVacuumWorkflowDatabase(c.db);
                }
                await scheduleTerminalCompaction(c.schedule, { ...current, compactedAt: current.compactedAt ?? nowMs }, nowMs, {
                  rescheduling: true,
                  ...(c.actorId ? { actorId: c.actorId } : {}),
                }).catch(() => undefined);
                return result;
              }
              const outcome = await attemptDestroyWithoutCompaction(nowMs);
              if (outcome === 'unavailable') {
                if (result.compacted) {
                  await tryVacuumWorkflowDatabase(c.db);
                }
                await scheduleDestroyRetry(nowMs);
              }
            }
            return result;
          } catch (cause) {
            if (isRivetActorClosingError(cause)) {
              return { compacted: false };
            }
            throw cause;
          }
        }));
        return permitted ?? { compacted: false };
      },
    },
  });
}

/**
 * Keyed `[contract, idempotencyKey]` actor providing atomic replay-window
 * deduplication for `ApplicationWorkflowAdmissionPolicy.replayWindowSeconds`.
 */
export function createApplicationWorkflowIdempotencyActor(
  options: {
    readonly sleepTimeoutMs?: number;
    /**
     * Whether expired idempotency actors schedule `expireIdempotency` and call
     * `c.destroy()` once `now >= expires_at`. Defaults to `true`.
     */
    readonly destroyExpired?: boolean;
    /**
     * Optional ceiling in milliseconds for new idempotency key TTLs (bounded
     * between 60 seconds and 365 days). Leaves `__signal_waiter__` keys intact.
     */
    readonly idempotencyRetentionMs?: number;
    readonly maintenanceSlots?: RivetWorkflowTaskSlots;
    readonly catchupSpreadMs?: number;
  } = {},
) {
  const destroyExpired = options.destroyExpired ?? true;
  if (typeof destroyExpired !== 'boolean') {
    throw new Error(`Rivet destroyExpiredIdempotencyActors must be a boolean; got ${String(options.destroyExpired)}.`);
  }
  const maintenanceSlots = options.maintenanceSlots ?? createRivetWorkflowTaskSlots(4);
  const catchupSpreadMs = resolveRivetCatchupSpreadMs(options.catchupSpreadMs);
  const idempotencyRetentionMs = options.idempotencyRetentionMs;
  if (
    idempotencyRetentionMs !== undefined
    && (
      !Number.isSafeInteger(idempotencyRetentionMs)
      || idempotencyRetentionMs < rivetMinRetentionSeconds * 1_000
      || idempotencyRetentionMs > rivetMaxRetentionSeconds * 1_000
    )
  ) {
    throw new Error(
      `Rivet idempotencyRetentionMs must be an integer between ${rivetMinRetentionSeconds * 1_000} and ${rivetMaxRetentionSeconds * 1_000}; got ${String(idempotencyRetentionMs)}.`,
    );
  }
  const actorLocks = new Map<string, Promise<void>>();
  const pendingAdmissions = new Map<string, number>();
  const destroyingActors = new Set<string>();
  const actorKeyOf = (actorId: unknown): string =>
    typeof actorId === 'string' && actorId.length > 0 ? actorId : '__default__';
  const withActorLock = async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
    const previous = actorLocks.get(key) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = previous.then(() => current, () => current);
    actorLocks.set(key, chain);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (actorLocks.get(key) === chain) {
        actorLocks.delete(key);
      }
    }
  };

  return actor({
    options: { sleepTimeout: options.sleepTimeoutMs ?? rivetDefaultWorkflowActorSleepTimeoutMs },
    createVars: (): { destroying?: boolean; pendingDestroyTimer?: ReturnType<typeof setTimeout> } => ({}),
    onWake: async (c) => {
      clearPendingDestroyTimer(c.vars);
      if (c.vars) c.vars.destroying = false;
      destroyingActors.delete(actorKeyOf(c.actorId));
      if (!destroyExpired) return;
      const schedule = c.schedule;
      if (!schedule) return;
      c.keepAwake(runWithMaintenancePermit(maintenanceSlots, c.abortSignal, async () => {
        const rows = await c.db.execute('SELECT expires_at FROM archimancy_wf_idempotency WHERE id = 1');
        const current = rows[0];
        if (!current) return;
        await scheduleIdempotencyExpiry(schedule, integer(current.expires_at), Date.now(), {
          actorId: actorKeyOf(c.actorId),
          catchupSpreadMs,
        });
      }).catch(() => undefined));
    },
    onSleep: (c) => {
      clearPendingDestroyTimer(c.vars);
      if (c.vars) c.vars.destroying = true;
      destroyingActors.delete(actorKeyOf(c.actorId));
    },
    onDestroy: (c) => {
      clearPendingDestroyTimer(c.vars);
      if (c.vars) c.vars.destroying = true;
      destroyingActors.delete(actorKeyOf(c.actorId));
    },
    db: db({
      async onMigrate(database) {
        if ((await readSqliteUserVersion(database)) === rivetWorkflowIdempotencySchemaVersion) {
          return;
        }
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_idempotency (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          run_id TEXT NOT NULL,
          admitted_at TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )`);
        await database.execute(`PRAGMA user_version = ${rivetWorkflowIdempotencySchemaVersion}`);
      },
    }),
    actions: {
      lookup: async (
        c,
      ): Promise<{ readonly runId: string; readonly admittedAt: string; readonly expiresAt: number } | undefined> => {
        const rows = await c.db.execute(
          'SELECT run_id, admitted_at, expires_at FROM archimancy_wf_idempotency WHERE id = 1 AND expires_at > ?',
          Date.now(),
        );
        const current = rows[0];
        if (!current) return undefined;
        return {
          runId: text(current.run_id),
          admittedAt: text(current.admitted_at),
          expiresAt: integer(current.expires_at),
        };
      },

      resolveOrAdmit: async (
        c,
        request: {
          readonly candidateRunId: string;
          readonly replayWindowSeconds: number;
          readonly preserveReplayWindow?: boolean;
        },
      ): Promise<{ readonly runId: string; readonly admittedAt: string; readonly replayed: boolean; readonly expiresAt: number }> => {
        if (!request.candidateRunId) throw new UserError('candidateRunId is required.');
        if (!Number.isFinite(request.replayWindowSeconds)) {
          throw new UserError('replayWindowSeconds must be a finite number.');
        }
        const rawActorKey = Reflect.get(c, 'key');
        const isSignalWaiter = (Array.isArray(rawActorKey) && rawActorKey[0] === '__signal_waiter__')
          || request.preserveReplayWindow === true;
        const requestedWindowMs = Math.round(Math.max(1, request.replayWindowSeconds) * 1_000);
        const windowMs = !isSignalWaiter && idempotencyRetentionMs !== undefined
          ? Math.min(requestedWindowMs, idempotencyRetentionMs)
          : requestedWindowMs;
        const key = actorKeyOf(c.actorId);
        if (destroyingActors.has(key)) {
          throw new UserError('Idempotency actor is being destroyed; retry admission.');
        }
        pendingAdmissions.set(key, (pendingAdmissions.get(key) ?? 0) + 1);
        try {
          return await withActorLock(key, async () => {
            if (destroyingActors.has(key)) {
              throw new UserError('Idempotency actor is being destroyed; retry admission.');
            }
            const now = Date.now();
            const candidateExpiresAt = now + windowMs;
            if (!Number.isSafeInteger(candidateExpiresAt)) {
              throw new UserError('replayWindowSeconds exceeds the supported timestamp range.');
            }
            const outcome = await c.db.transaction(async (database) => {
              const rows = await database.execute('SELECT run_id, admitted_at, expires_at FROM archimancy_wf_idempotency WHERE id = 1');
              const current = rows[0];
              if (current && integer(current.expires_at) > now) {
                return {
                  runId: text(current.run_id),
                  admittedAt: text(current.admitted_at),
                  replayed: true,
                  expiresAt: integer(current.expires_at),
                };
              }
              const admittedAt = new Date(now).toISOString();
              await database.execute(
                'INSERT INTO archimancy_wf_idempotency (id, run_id, admitted_at, expires_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET run_id = excluded.run_id, admitted_at = excluded.admitted_at, expires_at = excluded.expires_at',
                request.candidateRunId,
                admittedAt,
                candidateExpiresAt,
              );
              return {
                runId: request.candidateRunId,
                admittedAt,
                replayed: false,
                expiresAt: candidateExpiresAt,
              };
            }, { name: 'archimancy.workflow.idempotency' });
            if (destroyExpired) {
              await scheduleIdempotencyExpiry(c.schedule, outcome.expiresAt, now).catch(() => undefined);
            }
            return outcome;
          });
        } finally {
          const next = (pendingAdmissions.get(key) ?? 1) - 1;
          if (next <= 0) pendingAdmissions.delete(key);
          else pendingAdmissions.set(key, next);
        }
      },

      expireIdempotency: async (
        c,
      ): Promise<{ readonly destroyed: boolean; readonly reason?: 'disabled' | 'not-expired' | 'admission-queued' | 'destroy-unavailable' }> => {
        if (!destroyExpired) {
          return { destroyed: false, reason: 'disabled' };
        }
        const key = actorKeyOf(c.actorId);
        const permitted = await runWithMaintenancePermit<{ readonly destroyed: boolean; readonly reason?: 'disabled' | 'not-expired' | 'admission-queued' | 'destroy-unavailable' }>(maintenanceSlots, c.abortSignal, () => withActorLock(key, async (): Promise<{ readonly destroyed: boolean; readonly reason?: 'disabled' | 'not-expired' | 'admission-queued' | 'destroy-unavailable' }> => {
          const rows = await c.db.execute('SELECT expires_at FROM archimancy_wf_idempotency WHERE id = 1');
          const current = rows[0];
          if (current) {
            const expiresAt = integer(current.expires_at);
            const now = Date.now();
            if (now < expiresAt) {
              await scheduleIdempotencyExpiry(c.schedule, expiresAt, now, {
                rescheduling: true,
                actorId: key,
                catchupSpreadMs,
              }).catch(() => undefined);
              return { destroyed: false, reason: 'not-expired' };
            }
          }
          // ZERO awaits between checking pendingAdmissions and synchronous tryDestroyActor(c).
          if ((pendingAdmissions.get(key) ?? 0) > 0) {
            return { destroyed: false, reason: 'admission-queued' };
          }
          if (isActorScheduledFire(c)) {
            if (isActorStoppingOrDestroying(c.vars, c.abortSignal)) {
              return { destroyed: false };
            }
            const safetyNow = Date.now();
            await scheduleIdempotencyExpiry(c.schedule, safetyNow + rivetDestroyRetryDelayMs, safetyNow, {
              rescheduling: true,
              actorId: key,
              catchupSpreadMs,
            }).catch(() => undefined);
            if (isActorStoppingOrDestroying(c.vars, c.abortSignal)) {
              return { destroyed: false };
            }
            // ZERO awaits between checking pendingAdmissions, setting destroyingActors, and scheduling deferred destroy.
            if ((pendingAdmissions.get(key) ?? 0) > 0) {
              return { destroyed: false, reason: 'admission-queued' };
            }
            destroyingActors.add(key);
            scheduleDeferredDestroy(c, c.vars, (destroyed) => {
              if (!destroyed) {
                destroyingActors.delete(key);
              }
            });
            return { destroyed: true };
          }
          const destroyed = tryDestroyActor(c);
          if (destroyed) {
            destroyingActors.add(key);
            return { destroyed: true };
          }
          return { destroyed: false, reason: 'destroy-unavailable' };
        }));
        return permitted ?? { destroyed: false };
      },
    },
  });
}

/** Default `applicationWorkflowIdempotency` actor instance (destroys expired actors). */
export const applicationWorkflowIdempotency = createApplicationWorkflowIdempotencyActor();

export function toProviderObservation<TOutput extends object>(
  record: RivetWorkflowObservationRecord,
): ApplicationWorkflowProviderObservation<TOutput> {
  return {
    phase: record.phase,
    ...(record.progress !== undefined ? { progress: record.progress } : {}),
    ...(record.result !== undefined ? { result: parseTypedJson<TOutput>(JSON.stringify(record.result)) } : {}),
    ...(record.error !== undefined
      ? {
          error: record.durableError
            ? { ...record.error, durable: { name: record.durableError.name, payload: record.durableError.payload } }
            : record.error,
        }
      : {}),
    admittedAt: record.admittedAt,
    ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}),
    ...(record.finishedAt !== undefined ? { finishedAt: record.finishedAt } : {}),
    ...(record.workflowRevision.length > 0 ? { workflowRevision: record.workflowRevision } : {}),
    ...(record.continuedToRunId !== undefined ? { continuedToRunId: record.continuedToRunId } : {}),
  };
}

function parseTypedJson<T>(serialized: string): T {
  return JSON.parse(serialized);
}

interface WorkflowMetaRow {
  readonly contract: string;
  readonly runId: string;
  readonly workflowRevision: string;
  readonly phase: ApplicationWorkflowPhase;
  readonly input: object;
  readonly metadata: RivetWorkflowStoredMetadata;
  readonly progress?: unknown;
  readonly result?: object;
  readonly error?: ApplicationWorkflowExecutionFailure;
  readonly durableError?: { readonly name: string; readonly payload: object; readonly message: string };
  readonly cancelled: boolean;
  readonly initQueued: boolean;
  readonly cancelQueued: boolean;
  readonly scheduledAt?: number;
  readonly expiresAt?: number;
  readonly admittedAt: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly continuedToRunId?: string;
  readonly compactedAt?: number;
  readonly retainUntil?: number;
  readonly isChild?: boolean;
  readonly parentSettledAt?: number;
}

async function readMetaRow(database: Pick<RawAccess, 'execute'>): Promise<WorkflowMetaRow | undefined> {
  const rows = await database.execute(
    `SELECT contract, run_id, workflow_revision, phase, input_json, metadata_json,
            progress_json, result_json, error_json, durable_error_json,
            cancelled, init_queued, cancel_queued, scheduled_at, expires_at, admitted_at, started_at, finished_at, continued_to_run_id, compacted_at, retain_until, is_child, parent_settled_at
       FROM archimancy_wf_meta WHERE id = 1`,
  );
  const row = rows[0];
  if (!row) return undefined;
  const durableError = row.durable_error_json !== null && row.durable_error_json !== undefined
    ? parseDurableError(row.durable_error_json)
    : undefined;
  return {
    contract: text(row.contract),
    runId: text(row.run_id),
    workflowRevision: text(row.workflow_revision),
    phase: parsePhase(row.phase),
    input: parseJsonObject(row.input_json),
    metadata: parseStoredMetadata(row.metadata_json),
    ...(row.progress_json !== null && row.progress_json !== undefined ? { progress: JSON.parse(text(row.progress_json)) } : {}),
    ...(row.result_json !== null && row.result_json !== undefined ? { result: parseJsonObject(row.result_json) } : {}),
    ...(row.error_json !== null && row.error_json !== undefined ? { error: parseFailure(row.error_json) } : {}),
    ...(durableError ? { durableError } : {}),
    cancelled: integer(row.cancelled) !== 0,
    initQueued: row.init_queued !== undefined && row.init_queued !== null ? integer(row.init_queued) !== 0 : false,
    cancelQueued: row.cancel_queued !== undefined && row.cancel_queued !== null ? integer(row.cancel_queued) !== 0 : false,
    ...(row.scheduled_at !== null && row.scheduled_at !== undefined ? { scheduledAt: integer(row.scheduled_at) } : {}),
    ...(row.expires_at !== null && row.expires_at !== undefined ? { expiresAt: integer(row.expires_at) } : {}),
    admittedAt: text(row.admitted_at),
    ...(row.started_at !== null && row.started_at !== undefined ? { startedAt: text(row.started_at) } : {}),
    ...(row.finished_at !== null && row.finished_at !== undefined ? { finishedAt: text(row.finished_at) } : {}),
    ...(row.continued_to_run_id !== null && row.continued_to_run_id !== undefined ? { continuedToRunId: text(row.continued_to_run_id) } : {}),
    ...(row.compacted_at !== null && row.compacted_at !== undefined ? { compactedAt: integer(row.compacted_at) } : {}),
    ...(row.retain_until !== null && row.retain_until !== undefined ? { retainUntil: integer(row.retain_until) } : {}),
    isChild: row.is_child !== undefined && row.is_child !== null ? integer(row.is_child) !== 0 : false,
    ...(row.parent_settled_at !== null && row.parent_settled_at !== undefined ? { parentSettledAt: integer(row.parent_settled_at) } : {}),
  };
}

async function finalizeExpiredWorkflowRun(
  database: RawAccess,
  row: WorkflowMetaRow,
  nowMs: number,
  stage: 'mark-running' | 'replay',
): Promise<void> {
  const expiresAt = row.expiresAt ?? nowMs;
  const failure: ApplicationWorkflowExecutionFailure = {
    code: 'WORKFLOW_RUN_EXPIRED',
    message: `Scheduled workflow run ${row.contract}/${row.runId} expired at ${new Date(expiresAt).toISOString()}.`,
    retryable: false,
  };
  await database.execute(
    'UPDATE archimancy_wf_meta SET phase = ?, error_json = ?, finished_at = COALESCE(finished_at, ?) WHERE id = 1',
    'TimedOut',
    JSON.stringify(failure),
    new Date(nowMs).toISOString(),
  );
  logRivetWorkflowRunExpired({
    contract: row.contract,
    runId: row.runId,
    expiresAt,
    nowMs,
    stage,
  });
}

function logRivetWorkflowRunExpired(event: {
  readonly contract: string;
  readonly runId: string;
  readonly expiresAt: number;
  readonly nowMs: number;
  readonly stage: 'start' | 'mark-running' | 'replay';
}): void {
  try {
    process.stderr.write(`${JSON.stringify({
      event: 'archimancy-workflow-run-expired',
      state: 'expired',
      contract: event.contract,
      runId: event.runId,
      expiresAt: new Date(event.expiresAt).toISOString(),
      observedAt: new Date(event.nowMs).toISOString(),
      stage: event.stage,
    })}\n`);
  } catch {
    // Best-effort diagnostics.
  }
}

async function readParentRow(database: RawAccess): Promise<RivetWorkflowParentRef | undefined> {
  const rows = await database.execute(
    'SELECT contract, run_id, child_key FROM archimancy_wf_parent WHERE id = 1',
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    contract: text(row.contract),
    runId: text(row.run_id),
    childKey: text(row.child_key),
  };
}

async function markChildSettled(database: RawAccess, childKey: string): Promise<void> {
  await database.execute('INSERT OR IGNORE INTO archimancy_wf_children_settled (child_key) VALUES (?)', childKey);
}

type StoredSettledChildOutcome =
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'succeeded'; readonly resultJson?: string; readonly resultBlobKey?: string }
  | {
      readonly kind: 'failed';
      readonly durableError?: { readonly name: string; readonly payload: object; readonly message: string };
      readonly error?: ApplicationWorkflowExecutionFailure;
    };

async function recordSettledChildOutcome(
  database: Pick<RawAccess, 'execute'>,
  childRunId: string,
  outcome: StoredSettledChildOutcome,
): Promise<void> {
  await database.execute(
    'INSERT OR IGNORE INTO archimancy_wf_settled_child_outcomes (child_run_id, outcome_json, settled_at) VALUES (?, ?, ?)',
    childRunId,
    JSON.stringify(outcome),
    Date.now(),
  );
}

async function readSettledChildOutcome(
  database: Pick<RawAccess, 'execute'>,
  childRunId: string,
): Promise<StoredSettledChildOutcome | undefined> {
  const rows = await database.execute(
    'SELECT outcome_json FROM archimancy_wf_settled_child_outcomes WHERE child_run_id = ?',
    childRunId,
  );
  const raw = rows[0]?.outcome_json;
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  return parseTypedJson<StoredSettledChildOutcome>(raw);
}

async function countUnsettledChildSiblings(
  database: Pick<RawAccess, 'execute'>,
  childRunId: string,
): Promise<number> {
  const rows = await database.execute(
    `SELECT count(*) AS n
       FROM archimancy_wf_children c
       LEFT JOIN archimancy_wf_children_settled s ON s.child_key = c.child_key
      WHERE c.run_id = ? AND s.child_key IS NULL`,
    childRunId,
  );
  return rows[0] ? integer(rows[0].n) : 0;
}

function isTerminalPhase(phase: ApplicationWorkflowPhase): boolean {
  return phase === 'Succeeded' || phase === 'Failed' || phase === 'Cancelled' || phase === 'TimedOut';
}

function parsePhase(value: unknown): ApplicationWorkflowPhase {
  switch (value) {
    case 'Admitted':
    case 'Running':
    case 'Succeeded':
    case 'Failed':
    case 'Cancelled':
    case 'TimedOut':
      return value;
    default:
      return 'Failed';
  }
}

function parseJsonObject(value: unknown): object {
  const parsed: unknown = JSON.parse(text(value));
  if (!parsed || typeof parsed !== 'object') return {};
  return parsed;
}

function parseStoredMetadata(value: unknown): RivetWorkflowStoredMetadata {
  const parsed: unknown = JSON.parse(text(value));
  if (!parsed || typeof parsed !== 'object') return {};
  return parsed;
}

function parseFailure(value: unknown): ApplicationWorkflowExecutionFailure {
  const parsed: unknown = JSON.parse(text(value));
  if (!parsed || typeof parsed !== 'object') {
    return { code: 'WORKFLOW_EXECUTION_FAILED', message: 'Workflow failed.', retryable: false };
  }
  const code = Reflect.get(parsed, 'code');
  const message = Reflect.get(parsed, 'message');
  const retryable = Reflect.get(parsed, 'retryable');
  return {
    code: typeof code === 'string' ? code : 'WORKFLOW_EXECUTION_FAILED',
    message: typeof message === 'string' ? message : 'Workflow failed.',
    retryable: retryable === true,
  };
}

function parseDurableError(value: unknown): { readonly name: string; readonly payload: object; readonly message: string } | undefined {
  const parsed: unknown = JSON.parse(text(value));
  if (!parsed || typeof parsed !== 'object') return undefined;
  const name = Reflect.get(parsed, 'name');
  const payload = Reflect.get(parsed, 'payload');
  const message = Reflect.get(parsed, 'message');
  if (typeof name !== 'string' || !payload || typeof payload !== 'object') return undefined;
  return {
    name,
    payload,
    message: typeof message === 'string' ? message : `Durable application error ${name}`,
  };
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error(`Expected SQLite TEXT, received ${typeof value}.`);
  return value;
}

function integer(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  throw new Error(`Expected SQLite INTEGER, received ${typeof value}.`);
}
