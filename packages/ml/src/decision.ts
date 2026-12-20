// The durable logical-invocation journal for DecisionInference. A caller names
// one stable logical invocation id; the journal reserves it atomically, runs
// one attempt, and retains its terminal outcome: the validated result, or the
// typed failure with the attempt's receipt when the provider was reached. A
// retry with the same id and identity returns the retained outcome without
// another model call. A reservation without an outcome (a crash or a lost
// acknowledgement) is never re-run implicitly; the caller observes it and
// routes it to review. Reusing an id with changed input, questions,
// candidates, calibration or examples is refused.
import type { DecisionAnswer, DecisionIdentity } from './decision-inference.js';
import type { ApplicationMLPredictionFailure, ApplicationMLPredictionFailureCode, ApplicationMLPredictionReceipt } from './index.js';

export const decisionInvocationApiVersion = 'archimancy.decisionInvocation/v1alpha1' as const;

/** The identity a logical invocation is reserved under. Everything here is known before the model is called. */
export interface DecisionInvocation {
  readonly logicalInvocationId: string;
  readonly decision: string;
  readonly questionVersion: string;
  readonly candidateSetVersion: string;
  readonly inputDigest: `sha256:${string}`;
  readonly calibrationVersion: string;
  readonly examplesVersion?: string;
}

/** The retained form of a decision result. */
export interface DecisionRecordedResult {
  readonly answers: Readonly<Record<string, DecisionAnswer>>;
  readonly identity: DecisionIdentity;
  readonly receipt: ApplicationMLPredictionReceipt;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number; readonly latencyMs?: number };
}

interface RecordBase { readonly apiVersion: typeof decisionInvocationApiVersion; readonly invocation: DecisionInvocation; readonly attemptId: string; readonly reservedAt: string }
export type DecisionInvocationRecord =
  | Readonly<RecordBase & { readonly status: 'reserved' }>
  | Readonly<RecordBase & { readonly status: 'succeeded'; readonly completedAt: string; readonly result: DecisionRecordedResult }>
  | Readonly<RecordBase & { readonly status: 'failed'; readonly completedAt: string; readonly failure: ApplicationMLPredictionFailure; readonly receipt?: ApplicationMLPredictionReceipt }>;

/** Durable custody for decision records. A production store provides atomic retained compare-and-set. */
export interface DecisionInvocationStore {
  read(logicalInvocationId: string): Promise<DecisionInvocationRecord | undefined>;
  compareAndSet(logicalInvocationId: string, expected: DecisionInvocationRecord | undefined, next: DecisionInvocationRecord): Promise<boolean>;
}

export interface DecisionJournal {
  /** The retained record for an invocation, after checking its identity; undefined if never reserved. */
  observe(invocation: DecisionInvocation): Promise<DecisionInvocationRecord | undefined>;
  /** Reserves the invocation and runs one attempt, or returns the retained record without running. */
  execute(invocation: DecisionInvocation, attempt: () => Promise<DecisionRecordedResult>): Promise<DecisionInvocationRecord>;
}

export class DecisionInvocationConflictError extends Error {
  constructor(message: string) { super(message); this.name = 'DecisionInvocationConflictError'; }
}

/** A reservation without a retained outcome. It is not re-run; observe it later or route it to review. */
export class DecisionInvocationPendingError extends Error {
  constructor(readonly record: DecisionInvocationRecord) {
    super(`Decision invocation ${record.invocation.logicalInvocationId} has a reserved attempt without an outcome.`);
    this.name = 'DecisionInvocationPendingError';
  }
}

export function createDecisionJournal(store: DecisionInvocationStore): DecisionJournal {
  return Object.freeze({
    async observe(invocation: DecisionInvocation) {
      assertInvocation(invocation);
      const existing = await store.read(invocation.logicalInvocationId);
      if (existing) assertSameInvocation(existing.invocation, invocation);
      return existing;
    },
    async execute(invocation: DecisionInvocation, attempt: () => Promise<DecisionRecordedResult>) {
      assertInvocation(invocation);
      const existing = await store.read(invocation.logicalInvocationId);
      if (existing) { assertSameInvocation(existing.invocation, invocation); return existing; }
      const reserved: DecisionInvocationRecord = Object.freeze({ apiVersion: decisionInvocationApiVersion, status: 'reserved', invocation: freezeInvocation(invocation),
        attemptId: `decision_${globalThis.crypto.randomUUID()}`, reservedAt: new Date().toISOString() });
      if (!await store.compareAndSet(invocation.logicalInvocationId, undefined, reserved)) return observeAfterLostRace(store, invocation);
      let terminal: DecisionInvocationRecord;
      try {
        const result = await attempt();
        assertResult(invocation, result);
        terminal = Object.freeze({ ...reserved, status: 'succeeded', completedAt: new Date().toISOString(), result: structuredClone(result) });
      } catch (error) {
        const receipt = attemptReceipt(error);
        terminal = Object.freeze({ ...reserved, status: 'failed', completedAt: new Date().toISOString(), failure: failureFor(error), ...(receipt ? { receipt } : {}) });
      }
      return await store.compareAndSet(invocation.logicalInvocationId, reserved, terminal) ? terminal : observeAfterLostRace(store, invocation);
    },
  });
}

/** In-process custody for tests and single-process tools. Durable callers use a retained store such as the PostgreSQL one. */
export function createMemoryDecisionInvocationStore(): DecisionInvocationStore {
  const values = new Map<string, DecisionInvocationRecord>();
  return Object.freeze({
    async read(id: string) { return values.get(id); },
    async compareAndSet(id: string, expected: DecisionInvocationRecord | undefined, next: DecisionInvocationRecord) {
      if (values.get(id) !== expected) return false;
      values.set(id, next); return true;
    },
  });
}

/** Validates a decoded retained record and binds it to the key it was stored under. */
export function assertDecisionInvocationRecord(logicalInvocationId: string, value: unknown): asserts value is DecisionInvocationRecord {
  const record = objectOf(value, 'Retained decision record');
  if (record.apiVersion !== decisionInvocationApiVersion) refuse(`Retained decision record has apiVersion ${JSON.stringify(record.apiVersion)}, not ${decisionInvocationApiVersion}.`);
  if (record.status !== 'reserved' && record.status !== 'succeeded' && record.status !== 'failed') refuse('Retained decision record has an unknown status.');
  nonEmpty(record.attemptId, 'attempt id'); timestamp(record.reservedAt, 'reservedAt');
  // typecast: assertInvocation checks every field of the decoded invocation.
  const invocation = objectOf(record.invocation, 'Retained decision invocation') as unknown as DecisionInvocation;
  assertInvocation(invocation);
  if (invocation.logicalInvocationId !== logicalInvocationId) refuse('Retained decision record does not match its custody key.');
  if (record.status === 'reserved') return;
  timestamp(record.completedAt, 'completedAt');
  if (record.status === 'succeeded') {
    // typecast: assertResult checks the decoded answers, identity and receipt.
    assertResult(invocation, objectOf(record.result, 'Retained decision result') as unknown as DecisionRecordedResult);
    return;
  }
  const failure = objectOf(record.failure, 'Retained decision failure');
  if (typeof failure.code !== 'string' || !failureCodes.has(failure.code) || typeof failure.message !== 'string' || typeof failure.retryable !== 'boolean') refuse('Failed decision record lacks typed failure evidence.');
  if (record.receipt !== undefined) assertReceipt(record.receipt);
}

/** Compares validated records independent of JSON or JSONB object-key order. */
export function sameDecisionInvocationRecord(left: DecisionInvocationRecord, right: DecisionInvocationRecord): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

const failureCodes = new Set<string>(['ML_INPUT_INVALID', 'ML_OUTPUT_INVALID', 'ML_PROVIDER_FAILED', 'ML_TIMEOUT',
  'ML_MODEL_VERSION_UNAVAILABLE', 'ML_DATA_RESIDENCY_UNSATISFIED'] satisfies ApplicationMLPredictionFailureCode[]);
const sha256 = /^sha256:[a-f0-9]{64}$/u;
/** Matches decisionSumTolerance in decision-inference.ts, which imports this module. */
const sumTolerance = 1e-6;

function refuse(message: string): never { throw new DecisionInvocationConflictError(message); }
function objectOf(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(`${label} must be an object.`);
  // typecast: checked to be a non-array object above.
  return value as Record<string, unknown>;
}
function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) refuse(`Decision ${label} must be non-empty text.`);
  return value;
}
function timestamp(value: unknown, label: string) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) refuse(`Decision record ${label} must be a timestamp.`);
}

function assertInvocation(invocation: DecisionInvocation) {
  for (const key of ['logicalInvocationId', 'decision', 'questionVersion', 'candidateSetVersion', 'calibrationVersion'] as const) nonEmpty(invocation[key], key);
  if (!sha256.test(String(invocation.inputDigest))) refuse('Decision inputDigest must be a complete sha256 digest.');
  if (invocation.examplesVersion !== undefined) nonEmpty(invocation.examplesVersion, 'examplesVersion');
}
function assertSameInvocation(retained: DecisionInvocation, requested: DecisionInvocation) {
  if (canonicalJson(retained) !== canonicalJson(requested)) refuse(`Logical decision invocation ${requested.logicalInvocationId} cannot be reused with changed input, questions, candidates, calibration or examples.`);
}

function assertResult(invocation: DecisionInvocation, result: DecisionRecordedResult) {
  const identity = objectOf(result.identity, 'Decision result identity');
  for (const key of ['decision', 'questionVersion', 'candidateSetVersion', 'inputDigest', 'calibrationVersion', 'examplesVersion'] as const) {
    if (identity[key] !== invocation[key]) refuse(`Decision result ${key} does not match its reserved invocation.`);
  }
  nonEmpty(identity.model, 'result model'); nonEmpty(identity.modelVersion, 'result modelVersion');
  if (!sha256.test(String(identity.artifactDigest))) refuse('Decision result artifactDigest must be a complete sha256 digest.');
  assertReceipt(result.receipt);
  if (result.receipt.artifactDigest !== identity.artifactDigest) refuse('Decision result receipt names another artifact.');
  const answers = objectOf(result.answers, 'Decision result answers');
  if (Object.keys(answers).length === 0) refuse('Decision result has no answers.');
  for (const [name, value] of Object.entries(answers)) assertAnswer(name, objectOf(value, `Decision answer ${name}`));
}
function assertAnswer(name: string, answer: Record<string, unknown>) {
  const distribution = objectOf(answer.distribution, `Decision answer ${name} distribution`);
  const raw = objectOf(answer.rawDistribution, `Decision answer ${name} rawDistribution`);
  const keys = Object.keys(distribution).sort();
  if (keys.length === 0 || JSON.stringify(keys) !== JSON.stringify(Object.keys(raw).sort())) refuse(`Decision answer ${name} distributions cover different options.`);
  for (const values of [distribution, raw]) {
    let sum = 0;
    for (const probability of Object.values(values)) {
      if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) refuse(`Decision answer ${name} has an invalid probability.`);
      sum += probability;
    }
    if (Math.abs(sum - 1) > sumTolerance) refuse(`Decision answer ${name} probabilities must sum to one.`);
  }
  if (typeof answer.abstained !== 'boolean' || typeof answer.margin !== 'number' || !Number.isFinite(answer.margin)) refuse(`Decision answer ${name} lacks its abstention or margin.`);
  if (answer.abstained ? answer.selected !== undefined : typeof answer.selected !== 'string' || !Object.hasOwn(distribution, answer.selected)) refuse(`Decision answer ${name} selection is inconsistent.`);
}
function assertReceipt(value: unknown): asserts value is ApplicationMLPredictionReceipt {
  const receipt = objectOf(value, 'Decision model receipt');
  if (receipt.apiVersion !== 'archimancy.mlPredictionReceipt/v1alpha1' || !sha256.test(String(receipt.artifactDigest))) refuse('Decision model receipt is not an ML prediction receipt.');
  for (const key of ['invocationId', 'logicalModel', 'modelVersion', 'provider', 'providerVersion', 'servingIdentity'] as const) nonEmpty(receipt[key], `receipt ${key}`);
  timestamp(receipt.startedAt, 'receipt startedAt'); timestamp(receipt.completedAt, 'receipt completedAt');
}

async function observeAfterLostRace(store: DecisionInvocationStore, invocation: DecisionInvocation): Promise<DecisionInvocationRecord> {
  const observed = await store.read(invocation.logicalInvocationId);
  if (!observed) refuse(`Decision invocation ${invocation.logicalInvocationId} lost its retained record.`);
  assertSameInvocation(observed.invocation, invocation);
  return observed;
}

function failureFor(error: unknown): ApplicationMLPredictionFailure {
  const failure = error && typeof error === 'object' ? Reflect.get(error, 'failure') : undefined;
  if (failure && typeof failure === 'object') {
    const code = Reflect.get(failure, 'code'), message = Reflect.get(failure, 'message'), retryable = Reflect.get(failure, 'retryable');
    if (typeof code === 'string' && failureCodes.has(code) && typeof message === 'string' && typeof retryable === 'boolean') {
      // typecast: the code is one of the declared failure codes, checked above.
      return { code: code as ApplicationMLPredictionFailureCode, message, retryable };
    }
  }
  if (error instanceof DecisionInvocationConflictError) return { code: 'ML_OUTPUT_INVALID', message: error.message, retryable: false };
  return { code: 'ML_PROVIDER_FAILED', message: 'Decision attempt failed before a valid result was retained.', retryable: false };
}
function attemptReceipt(error: unknown): ApplicationMLPredictionReceipt | undefined {
  const receipt = error && typeof error === 'object' ? Reflect.get(error, 'receipt') : undefined;
  if (receipt === undefined) return undefined;
  try { assertReceipt(receipt); return structuredClone(receipt); } catch { return undefined; }
}

function freezeInvocation(value: DecisionInvocation): DecisionInvocation { return Object.freeze({ ...value }); }
function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value).filter(key => Reflect.get(value, key) !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(Reflect.get(value, key))}`).join(',')}}`;
  return refuse('Decision record contains a non-JSON value.');
}
