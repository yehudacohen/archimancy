import {
  type ApplicationPostgresTransactionSql,
  applicationPostgresTransactionSettingsCheckpoint,
  restoreApplicationPostgresTransactionSettings,
} from './postgres-runtime-contract.js';
import { createModelDecisionFrontier, modelDecisionFrontierCheck } from './model-decision-frontier.js';

/** @internal One buffered row for `archimancy_model_changes`, flushed in a single batch per transaction. */
export interface PendingModelChangeEntry {
  readonly model: string;
  readonly operation: 'insert' | 'update' | 'delete' | 'invalidate' | 'reset';
  readonly identityJson: string | null;
  readonly revision: string | null;
  readonly contextDigest: string;
  readonly changedFieldsJson: string | null;
  readonly recordedAt: string | null;
  readonly sharedCopy: boolean;
}

/** @internal One buffered row for `archimancy_model_history`, flushed in a single batch per transaction. */
export interface PendingModelHistoryEntry {
  readonly id: string;
  readonly scope: string;
  readonly model: string;
  readonly targetKey: string;
  readonly change: 'insert' | 'update' | 'delete';
  readonly beforeStateJson: string | null;
  readonly afterStateJson: string | null;
  readonly modelRevision: string;
  readonly recordedAt: string | null;
}

/**
 * @internal A target fence this attempt holds: its mode, and what took it, so a later
 * request can be judged against it and a refusal can name it.
 */
export interface NativeModelHeldFence {
  readonly mode: 'share' | 'exclusive';
  readonly by: string;
}

/** @internal One source-owned SQL transaction attempt, including nested edits. */
export interface NativeModelRecordingClock {
  readonly transaction: ApplicationPostgresTransactionSql;
  readonly attempt: number;
  readonly value: string | undefined;
  /** The fence this attempt holds on `identity`, if any. Savepoint rollback forgets the fences PostgreSQL released. */
  fence(identity: string): NativeModelHeldFence | undefined;
  /** Records a fence this attempt now holds; an exclusive fence is never weakened by a later shared one. */
  recordFence(identity: string, fence: NativeModelHeldFence): void;
  lock<T>(identity: string, operation: () => Promise<T>, current?: () => void): Promise<T>;
  query<T>(operation: () => Promise<T>, current?: () => void, identities?: (value: T) => readonly string[]): Promise<T>;
  mutation<T>(operation: () => Promise<T>, current?: () => void): Promise<T>;
  beforeMutation(requireRecordedTime?: boolean): void;
  beforeTerminalWrite(): void;
  capture(current: () => void): Promise<string>;
  queueModelChange(entry: PendingModelChangeEntry): void;
  queueModelHistory(entry: PendingModelHistoryEntry): void;
  drainModelChanges(): readonly PendingModelChangeEntry[];
  drainModelHistory(): readonly PendingModelHistoryEntry[];
  checkpoint(): object;
  release(checkpoint: object): void;
  rollback(checkpoint: object): void;
  assertBusiness(): void;
  assertSettled(): void;
  prepareCommit(): Promise<void>;
  invalidate(cause?: unknown): void;
  retire(): Promise<void>;
}
const clocks = new WeakMap<ApplicationPostgresTransactionSql, NativeModelRecordingClock>();

/** Nested commands borrow; the ORIGINAL SQL callback alone prepares/closes. */
export function enterNativeModelRecordingClock(transaction: ApplicationPostgresTransactionSql, attempt: number) {
  const existing = clocks.get(transaction);
  if (existing) {
    if (existing.attempt !== attempt) throw new Error('archimancy-recording-clock-attempt-mismatch');
    existing.assertBusiness();
    return { clock: existing, owner: false, async close() {} };
  }
  const clock = createNativeModelRecordingClock(transaction, attempt);
  clocks.set(transaction, clock);
  return { clock, owner: true, async close() {
    await clock.retire();
    if (clocks.get(transaction) === clock) clocks.delete(transaction);
  } };
}
/** Lookup never creates a frame, token or transaction authority. */
export function nativeModelRecordingClockFor(transaction: ApplicationPostgresTransactionSql) {
  return clocks.get(transaction);
}

const clockCodes: Readonly<Record<string, string>> = {
  CLOSED: 'expired', POISONED: 'poisoned', PENDING: 'observation-pending',
  LOCK_ADVANCED: 'lock-phase-sealed', CLOCK: 'value-invalid',
  CLOCK_REQUIRED: 'required-before-mutation', MUTATION_BEFORE_TIME: 'mutation-already-started',
  INPUT: 'lock-identity-invalid', IDENTITY: 'lock-identity-invalid',
  SAVEPOINT_OWNER: 'savepoint-invalid', SAVEPOINT_OPEN: 'savepoint-open',
  ROLLBACK_LOST_CLOCK_LOCKS: 'lock-phase-rolled-back',
};
const poisonedFailures = new WeakMap<Error, unknown>();
/** A frontier check becomes its clock error; a poisoned one keeps the failure that poisoned the attempt as its cause. */
function clockError(cause: unknown): unknown {
  const check = modelDecisionFrontierCheck(cause);
  if (check === undefined) return cause;
  const message = 'archimancy-recording-clock-' + (clockCodes[check] ?? 'invalid');
  const first = check === 'POISONED' && cause instanceof Error && cause.cause !== undefined ? clockError(cause.cause) : undefined;
  if (first === undefined) return new Error(message);
  const error = new Error(message, { cause: first });
  poisonedFailures.set(error, first);
  return error;
}
function clockFailure(cause: unknown): never {
  throw clockError(cause);
}
/** @internal The failure that poisoned the attempt, when `error` is a poisoned-clock refusal that knows it. */
export function nativeModelRecordingClockFirstFailure(error: unknown): unknown {
  return error instanceof Error ? poisonedFailures.get(error) : undefined;
}
const sync = <T>(operation: () => T): T => { try { return operation(); } catch (cause) { return clockFailure(cause); } };
const asyncCheck = async <T>(operation: () => Promise<T>): Promise<T> => { try { return await operation(); } catch (cause) { return clockFailure(cause); } };

/** Fixed SQL clock: no public SQL/time callback, path, key or caller capability. */
export function createNativeModelRecordingClock(transaction: ApplicationPostgresTransactionSql, attempt: number): NativeModelRecordingClock {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('archimancy-recording-clock-attempt-invalid');
  const frontier = createModelDecisionFrontier();
  const checkpoints = new WeakMap<object, {
    readonly value: string | undefined;
    readonly pendingChanges: number;
    readonly pendingHistory: number;
    readonly fences: ReadonlyMap<string, NativeModelHeldFence>;
    readonly settings: ReadonlyMap<string, string>;
  }>();
  let fences = new Map<string, NativeModelHeldFence>();
  const pendingChanges: PendingModelChangeEntry[] = [];
  const pendingHistory: PendingModelHistoryEntry[] = [];
  let value: string | undefined;
  return Object.freeze({
    transaction, attempt,
    get value() { return value; },
    fence: (identity: string) => fences.get(identity),
    recordFence: (identity: string, fence: NativeModelHeldFence) => {
      if (fences.get(identity)?.mode !== 'exclusive') fences.set(identity, fence);
    },
    lock: <T>(identity: string, operation: () => Promise<T>, current?: () => void) =>
      asyncCheck(() => frontier.lock(identity, operation, current)),
    query: <T>(operation: () => Promise<T>, current?: () => void, identities: (value: T) => readonly string[] = () => []) =>
      asyncCheck(() => frontier.select(operation, identities, current)),
    mutation: <T>(operation: () => Promise<T>, current?: () => void) =>
      asyncCheck(() => frontier.mutation(operation, current)),
    beforeMutation: (requireRecordedTime = false) => sync(() => frontier.beforeMutation(requireRecordedTime)),
    beforeTerminalWrite: () => sync(() => frontier.beforeTerminalWrite()),
    capture: (current: () => void) => asyncCheck(() => frontier.time(async () => {
        current();
        const rows = await transaction.unsafe("SELECT floor(extract(epoch FROM date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint AS recording_time_ms");
        current();
        if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object') throw new Error('archimancy-recording-clock-value-invalid');
        const field = Object.getOwnPropertyDescriptor(rows[0], 'recording_time_ms');
        const raw = field && 'value' in field ? field.value : undefined;
        if ((typeof raw !== 'string' && typeof raw !== 'number') || !/^-?\d+$/u.test(String(raw))) throw new Error('archimancy-recording-clock-value-invalid');
        const milliseconds = Number(raw);
        if (!Number.isSafeInteger(milliseconds) || Math.abs(milliseconds) > 8_640_000_000_000_000) throw new Error('archimancy-recording-clock-value-invalid');
        // All authority checks/value publication belong to the operation the
        // frontier joins, never to a later untracked adapter continuation.
        value = new Date(milliseconds).toISOString();
        return value;
      }, current)),
    queueModelChange: (entry: PendingModelChangeEntry) => { pendingChanges.push(entry); },
    queueModelHistory: (entry: PendingModelHistoryEntry) => { pendingHistory.push(entry); },
    drainModelChanges: () => (pendingChanges.length > 0 ? pendingChanges.splice(0, pendingChanges.length) : []),
    drainModelHistory: () => (pendingHistory.length > 0 ? pendingHistory.splice(0, pendingHistory.length) : []),
    checkpoint: () => sync(() => {
      const token = frontier.checkpoint();
      checkpoints.set(token, { value, pendingChanges: pendingChanges.length, pendingHistory: pendingHistory.length, fences: new Map(fences),
        settings: applicationPostgresTransactionSettingsCheckpoint(transaction) });
      return token;
    }),
    release: (token: object) => sync(() => { frontier.release(token); checkpoints.delete(token); }),
    rollback: (token: object) => sync(() => {
      const saved = checkpoints.get(token);
      frontier.rollback(token);
      if (!saved) { const error = new Error('archimancy-recording-clock-savepoint-invalid'); frontier.invalidate(error); throw error; }
      value = saved.value;
      // PostgreSQL releases the locks taken after a savepoint when it rolls back to it.
      fences = new Map(saved.fences);
      // And reverts the settings made after it.
      restoreApplicationPostgresTransactionSettings(transaction, saved.settings);
      pendingChanges.length = saved.pendingChanges;
      pendingHistory.length = saved.pendingHistory;
      checkpoints.delete(token);
    }),
    assertBusiness: () => sync(() => frontier.assertBusiness()),
    assertSettled: () => sync(() => frontier.assertSettled()),
    prepareCommit: () => asyncCheck(() => frontier.prepareCommit()),
    invalidate: (cause?: unknown) => frontier.invalidate(cause),
    retire: async () => {
      await frontier.close();
      value = undefined;
      pendingChanges.length = 0;
      pendingHistory.length = 0;
      fences = new Map();
    },
  });
}
