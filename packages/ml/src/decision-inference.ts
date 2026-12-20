// typecast-file-boundary: decision wire values are validated field by field below before their typed views are returned.
// DecisionInference: a typed profile of ML.model() for bounded semantic
// judgments. A decision names a typed state and fixed questions: a choice over
// caller-supplied candidates plus none, a boolean proposition with unknown, or
// a score over versioned bins with unknown. Every answer is a complete
// distribution over exactly the offered options. Calibration (temperature per
// question) and abstain thresholds are declared and versioned; an application
// owns what it does with an answer, an abstention or a failure.
import { createHash } from 'node:crypto';
import type { ApplicationCapabilityImplementation } from '@archimancy/archimancy';
import { type Type, type } from 'arktype';
import { type DecisionInvocation, DecisionInvocationPendingError, type DecisionJournal, type DecisionRecordedResult } from './decision.js';
import { defineMLModelCapabilityImplementation } from './capability-implementation.js';
import {
  type ApplicationMLArtifact,
  type ApplicationMLModel,
  type ApplicationMLPredictionContext,
  type ApplicationMLPredictionReceipt,
  type ApplicationMLProvider,
  type ApplicationMLRequirements,
  ApplicationMLPredictionError,
  ML,
} from './index.js';

export const decisionNoneOption = 'none' as const;
export const decisionUnknownOption = 'unknown' as const;
export const decisionWireProtocol = 'archimancy.decision/v1' as const;

export type DecisionQuestion =
  | { readonly type: 'choice'; readonly instructions: string; readonly none: string }
  | { readonly type: 'boolean'; readonly proposition: string }
  | { readonly type: 'score'; readonly instructions: string; readonly rubric: string; readonly bins: readonly { readonly id: string; readonly description: string }[] };

export interface DecisionCandidate { readonly id: string; readonly description: string }

/** Declared per question; a question without one is uncalibrated (temperature 1) and never abstains. */
export interface DecisionCalibration {
  readonly version: string;
  readonly questions: Readonly<Record<string, { readonly temperature?: number; readonly minimumProbability?: number; readonly minimumMargin?: number }>>;
}

type QuestionMap = Readonly<Record<string, DecisionQuestion>>;
type ChoiceNames<Q extends QuestionMap> = { [K in keyof Q]: Q[K] extends { readonly type: 'choice' } ? K : never }[keyof Q] & string;

export interface DecisionAnswer {
  /** Calibrated distribution over exactly the offered options, summing to one. */
  readonly distribution: Readonly<Record<string, number>>;
  /** The provider's distribution before calibration. */
  readonly rawDistribution: Readonly<Record<string, number>>;
  /** The highest calibrated option, unless the answer abstained. none/unknown are answers, not abstentions. */
  readonly selected?: string;
  readonly abstained: boolean;
  /** Top probability minus the runner-up. */
  readonly margin: number;
}

export interface DecisionIdentity {
  readonly decision: string;
  readonly questionVersion: string;
  readonly candidateSetVersion: string;
  readonly inputDigest: `sha256:${string}`;
  readonly calibrationVersion: string;
  readonly examplesVersion?: string;
  readonly model: string;
  readonly artifactDigest: `sha256:${string}`;
  readonly modelVersion: string;
}

export interface DecisionResult<Q extends QuestionMap> {
  readonly answers: { readonly [K in keyof Q]: DecisionAnswer };
  readonly identity: DecisionIdentity;
  readonly receipt: ApplicationMLPredictionReceipt;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number; readonly latencyMs?: number };
  /** Present when the call ran under a journal: the caller's logical id and the attempt that answered it. */
  readonly invocation?: { readonly logicalInvocationId: string; readonly attemptId: string };
}

export interface DecisionExamples<TState extends object, Q extends QuestionMap> {
  readonly apiVersion: 'archimancy.decisionExamples/v1alpha1';
  readonly decision: string;
  readonly version: string;
  readonly digest: `sha256:${string}`;
  readonly items: readonly DecisionExample<TState, Q>[];
}
export interface DecisionExample<TState extends object, Q extends QuestionMap> {
  readonly state: TState;
  readonly candidates?: Partial<Record<ChoiceNames<Q>, readonly DecisionCandidate[]>>;
  /** The correct option per question: a candidate id or none, true/false/unknown, or a bin id or unknown. */
  readonly labels: Partial<Record<keyof Q & string, string>>;
}

export type DecisionMediaResolution = 'low' | 'medium' | 'high' | 'ultra_high';

export type DecisionInputMedia =
  | { readonly type: 'image'; readonly mimeType: string; readonly data?: string; readonly uri?: string; readonly resolution?: DecisionMediaResolution }
  | { readonly type: 'audio'; readonly mimeType: string; readonly data?: string; readonly uri?: string }
  | { readonly type: 'video'; readonly mimeType: string; readonly data?: string; readonly uri?: string; readonly resolution?: DecisionMediaResolution }
  | { readonly type: 'document'; readonly mimeType: string; readonly data?: string; readonly uri?: string; readonly resolution?: DecisionMediaResolution };

export interface DecisionRequest<TState extends object, Q extends QuestionMap> {
  readonly state: TState;
  readonly candidates: { readonly [K in ChoiceNames<Q>]: readonly DecisionCandidate[] };
  readonly media?: readonly DecisionInputMedia[];
  readonly examples?: DecisionExamples<TState, Q>;
  readonly timeoutMs?: number;
  /**
   * Runs the call as one durable logical invocation. The first call reserves
   * `id` and retains its outcome; a retry with the same id returns the retained
   * result or rethrows the retained failure without calling the model again,
   * and a reservation without an outcome throws DecisionInvocationPendingError.
   */
  readonly invocation?: { readonly id: string; readonly journal: DecisionJournal };
}

/** The wire the provider receives: offered options per question, never the calibration. */
export interface DecisionWireInput {
  readonly protocol: typeof decisionWireProtocol;
  readonly state: object;
  readonly questions: Readonly<Record<string, { readonly type: DecisionQuestion['type']; readonly instructions: string; readonly options: Readonly<Record<string, string>>;
    /** A score's bin ids from lowest to highest; options are keyed and sorted, so the order travels here. */
    readonly levels?: readonly string[] }>>;
  readonly media?: readonly DecisionInputMedia[];
  readonly examples?: readonly { readonly state: object; readonly options: Readonly<Record<string, Readonly<Record<string, string>>>>; readonly labels: Readonly<Record<string, string>> }[];
}
export interface DecisionWireOutput {
  readonly answers: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly model: string;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
  readonly latencyMs?: number;
}

export interface DecisionModel<TState extends object, Q extends QuestionMap> {
  /** The ML.model() token: bind a provider with application.provide(decision.model, provider). */
  readonly model: ApplicationMLModel<DecisionWireInput, DecisionWireOutput>;
  readonly id: string;
  readonly questions: Q;
  readonly questionVersion: string;
  readonly calibration: DecisionCalibration;
  decide(request: DecisionRequest<TState, Q>): Promise<DecisionResult<Q>>;
  /** Typed, versioned labeled examples; usable as few-shot input and for calibration and evaluation. */
  examples(version: string, items: readonly DecisionExample<TState, Q>[]): DecisionExamples<TState, Q>;
  /** The wire input a request sends: the state, the offered options per question and any demonstrations. */
  wire(request: Pick<DecisionRequest<TState, Q>, 'state' | 'candidates' | 'examples' | 'media'>): DecisionWireInput;
  /** Validates a provider wire output against a wire input and applies calibration. */
  interpret(input: DecisionWireInput, output: DecisionWireOutput): { readonly [K in keyof Q]: DecisionAnswer };
}

export class DecisionInferenceError extends Error {
  constructor(readonly code: 'DECISION_INPUT_INVALID' | 'DECISION_DISTRIBUTION_INVALID' | 'DECISION_CALIBRATION_INVALID', message: string) {
    super(`${code}: ${message}`);
    this.name = 'DecisionInferenceError';
  }
}

const optionId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const questionName = /^[a-z][A-Za-z0-9_]{0,63}$/u;
/** Serialization round-off only; distributions are never renormalized. */
export const decisionSumTolerance = 1e-6;

function fail(code: DecisionInferenceError['code'], message: string): never { throw new DecisionInferenceError(code, message); }

function text(value: unknown, label: string, maximum = 4096): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) fail('DECISION_INPUT_INVALID', `${label} must be non-empty text of at most ${maximum} characters.`);
  return value;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('DECISION_INPUT_INVALID', 'Decision values must be finite JSON.'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value).filter(key => Reflect.get(value, key) !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`).join(',')}}`;
  return fail('DECISION_INPUT_INVALID', 'Decision values must be JSON.');
}
const digest = (value: unknown): `sha256:${string}` => `sha256:${createHash('sha256').update(canonical(value)).digest('hex')}`;

/** Question constructors. Applications own the meaning of every question and option. */
export const question = Object.freeze({
  choice(options: { readonly instructions: string; readonly none: string }): DecisionQuestion {
    return Object.freeze({ type: 'choice', instructions: text(options.instructions, 'choice instructions'), none: text(options.none, 'choice none description') });
  },
  boolean(options: { readonly proposition: string }): DecisionQuestion {
    return Object.freeze({ type: 'boolean', proposition: text(options.proposition, 'boolean proposition') });
  },
  score(options: { readonly instructions: string; readonly rubric: string; readonly bins: readonly { readonly id: string; readonly description: string }[] }): DecisionQuestion {
    const bins = options.bins.map(bin => {
      if (!optionId.test(bin.id) || bin.id === decisionUnknownOption) fail('DECISION_INPUT_INVALID', `score bin ${JSON.stringify(bin.id)} is not a valid option id.`);
      return Object.freeze({ id: bin.id, description: text(bin.description, `score bin ${bin.id}`) });
    });
    if (bins.length < 2 || new Set(bins.map(bin => bin.id)).size !== bins.length) fail('DECISION_INPUT_INVALID', 'a score needs two or more distinct bins.');
    return Object.freeze({ type: 'score', instructions: text(options.instructions, 'score instructions'), rubric: text(options.rubric, 'score rubric', 128), bins: Object.freeze(bins) });
  },
});

function offeredOptions(name: string, spec: DecisionQuestion, candidates: readonly DecisionCandidate[] | undefined, maximumCandidates: number): Record<string, string> {
  if (spec.type === 'boolean') return { true: 'The proposition holds.', false: 'The proposition does not hold.', [decisionUnknownOption]: 'The state does not establish either.' };
  if (spec.type === 'score') return { ...Object.fromEntries(spec.bins.map(bin => [bin.id, bin.description])), [decisionUnknownOption]: 'The state does not establish a score.' };
  if (!candidates || candidates.length === 0) fail('DECISION_INPUT_INVALID', `choice ${name} needs one or more candidates.`);
  if (candidates.length > maximumCandidates) fail('DECISION_INPUT_INVALID', `choice ${name} accepts at most ${maximumCandidates} candidates.`);
  const options: Record<string, string> = {};
  for (const candidate of candidates) {
    if (!optionId.test(candidate.id) || candidate.id === decisionNoneOption) fail('DECISION_INPUT_INVALID', `candidate id ${JSON.stringify(candidate.id)} is not a valid option id.`);
    if (Object.hasOwn(options, candidate.id)) fail('DECISION_INPUT_INVALID', `choice ${name} repeats candidate ${candidate.id}.`);
    options[candidate.id] = text(candidate.description, `candidate ${candidate.id}`);
  }
  options[decisionNoneOption] = spec.none;
  return options;
}

function instructionsOf(spec: DecisionQuestion): string {
  return spec.type === 'boolean' ? spec.proposition : spec.instructions;
}

function sortedOptions(options: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.keys(options).sort().map(key => [key, options[key] ?? '']));
}

function answerFor(name: string, options: Readonly<Record<string, string>>, raw: unknown,
  calibration: DecisionCalibration['questions'][string] | undefined): DecisionAnswer {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('DECISION_DISTRIBUTION_INVALID', `question ${name} has no distribution.`);
  const offered = Object.keys(options);
  const returned = Object.keys(raw);
  if (returned.length !== offered.length || returned.some(key => !Object.hasOwn(options, key))) {
    fail('DECISION_DISTRIBUTION_INVALID', `question ${name} must have exactly one probability for each offered option.`);
  }
  let sum = 0;
  const rawDistribution: Record<string, number> = {};
  for (const key of offered.sort()) {
    const probability = Reflect.get(raw, key);
    if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) fail('DECISION_DISTRIBUTION_INVALID', `question ${name} option ${key} has an invalid probability.`);
    rawDistribution[key] = probability; sum += probability;
  }
  if (Math.abs(sum - 1) > decisionSumTolerance) fail('DECISION_DISTRIBUTION_INVALID', `question ${name} probabilities must sum to one.`);
  const temperature = calibration?.temperature ?? 1;
  const distribution = temperature === 1 ? { ...rawDistribution } : temperatureScaled(rawDistribution, temperature);
  const ranked = Object.entries(distribution).sort(([leftId, left], [rightId, right]) => right - left || leftId.localeCompare(rightId));
  const [top, second] = ranked;
  const margin = (top?.[1] ?? 0) - (second?.[1] ?? 0);
  const tied = second !== undefined && top !== undefined && top[1] === second[1];
  const abstained = tied || (calibration?.minimumProbability !== undefined && (top?.[1] ?? 0) < calibration.minimumProbability)
    || (calibration?.minimumMargin !== undefined && margin < calibration.minimumMargin);
  return Object.freeze({ distribution: Object.freeze(distribution), rawDistribution: Object.freeze(rawDistribution),
    ...(abstained || !top ? {} : { selected: top[0] }), abstained, margin });
}

/** Temperature scaling: p_i proportional to p_i^(1/T). T above 1 softens, below 1 sharpens. */
export function temperatureScaled(distribution: Readonly<Record<string, number>>, temperature: number): Record<string, number> {
  if (!Number.isFinite(temperature) || temperature <= 0) fail('DECISION_CALIBRATION_INVALID', 'temperature must be a positive finite number.');
  const powered = Object.entries(distribution).map(([key, probability]) => [key, probability === 0 ? 0 : probability ** (1 / temperature)] as const);
  const total = powered.reduce((sum, [, value]) => sum + value, 0);
  if (!(total > 0)) fail('DECISION_DISTRIBUTION_INVALID', 'a distribution must have positive mass.');
  return Object.fromEntries(powered.map(([key, value]) => [key, value / total]));
}

function assertCalibration(calibration: DecisionCalibration, questions: QuestionMap): DecisionCalibration {
  text(calibration.version, 'calibration version', 128);
  for (const [name, entry] of Object.entries(calibration.questions)) {
    if (!Object.hasOwn(questions, name)) fail('DECISION_CALIBRATION_INVALID', `calibration names unknown question ${name}.`);
    if (entry.temperature !== undefined && (!Number.isFinite(entry.temperature) || entry.temperature <= 0)) fail('DECISION_CALIBRATION_INVALID', `question ${name} temperature must be positive.`);
    for (const value of [entry.minimumProbability, entry.minimumMargin]) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) fail('DECISION_CALIBRATION_INVALID', `question ${name} thresholds must be within [0, 1].`);
    }
  }
  return Object.freeze({ version: calibration.version, questions: Object.freeze(structuredClone(calibration.questions)) });
}

const wireOutput = type({
  answers: 'Record<string, Record<string, number>>',
  model: 'string',
  'usage?': { 'inputTokens?': 'number.integer >= 0', 'outputTokens?': 'number.integer >= 0' },
  'latencyMs?': 'number >= 0',
});

/**
 * Declares a decision. `state` is the ArkType schema of the bounded input
 * state; `questions` are fixed for this version of the decision.
 */
export function defineDecision<TState extends object, const Q extends QuestionMap>(
  id: `${string}.v${number}`,
  contract: { readonly state: Type<TState>; readonly questions: Q; readonly calibration?: DecisionCalibration; readonly maximumCandidates?: number },
  options: { readonly requirements?: ApplicationMLRequirements } = {},
): DecisionModel<TState, Q> {
  const names = Object.keys(contract.questions);
  if (names.length === 0 || names.some(name => !questionName.test(name))) fail('DECISION_INPUT_INVALID', 'a decision needs one or more questions with lowercase identifier names.');
  const maximumCandidates = contract.maximumCandidates ?? 16;
  if (!Number.isSafeInteger(maximumCandidates) || maximumCandidates < 1 || maximumCandidates > 256) fail('DECISION_INPUT_INVALID', 'maximumCandidates must be an integer from 1 to 256.');
  const questions = Object.freeze({ ...contract.questions }) as Q;
  const calibration = assertCalibration(contract.calibration ?? { version: 'uncalibrated', questions: {} }, questions);
  const questionVersion = digest({ id, questions });
  const wireInput = type({
    protocol: `'${decisionWireProtocol}'`,
    state: contract.state as Type<object>,
    questions: 'Record<string, unknown>',
    'media?': 'unknown[]',
    'examples?': 'unknown[]',
  });
  const model = ML.model<DecisionWireInput, DecisionWireOutput>(id, {
    input: wireInput as unknown as Type<DecisionWireInput>,
    output: wireOutput as unknown as Type<DecisionWireOutput>,
  }, { capabilities: [ML.predict], ...(options.requirements ? { requirements: options.requirements } : {}) });

  const examplesView = (examples: DecisionExamples<TState, Q>) => examples.items.map(item => Object.freeze({
    state: item.state,
    options: Object.freeze(Object.fromEntries(names.map(name => [name, sortedOptions(offeredOptions(name, questions[name] as DecisionQuestion,
      Reflect.get(item.candidates ?? {}, name) as readonly DecisionCandidate[] | undefined, maximumCandidates))]))),
    labels: Object.freeze({ ...item.labels }) as Record<string, string>,
  }));

  const interpret = (input: DecisionWireInput, output: DecisionWireOutput) => {
    const answers: Record<string, DecisionAnswer> = {};
    const returned = Object.keys(output.answers);
    if (returned.length !== names.length || returned.some(name => !Object.hasOwn(questions, name))) fail('DECISION_DISTRIBUTION_INVALID', 'the provider must answer exactly the asked questions.');
    for (const name of names) {
      const offered = input.questions[name]?.options;
      if (!offered) fail('DECISION_DISTRIBUTION_INVALID', `question ${name} was not asked.`);
      answers[name] = answerFor(name, offered, output.answers[name], calibration.questions[name]);
    }
    return Object.freeze(answers) as { readonly [K in keyof Q]: DecisionAnswer };
  };

  const wire = (request: Pick<DecisionRequest<TState, Q>, 'state' | 'candidates' | 'examples' | 'media'>): DecisionWireInput => {
    if (request.examples && request.examples.decision !== id) fail('DECISION_INPUT_INVALID', 'examples belong to another decision.');
    const wireQuestions = Object.fromEntries(names.map(name => {
      const spec = questions[name] as DecisionQuestion;
      const candidates = spec.type === 'choice' ? Reflect.get(request.candidates, name) as readonly DecisionCandidate[] | undefined : undefined;
      return [name, Object.freeze({ type: spec.type, instructions: instructionsOf(spec), options: Object.freeze(sortedOptions(offeredOptions(name, spec, candidates, maximumCandidates))),
        ...(spec.type === 'score' ? { levels: Object.freeze(spec.bins.map(bin => bin.id)) } : {}) })];
    }));
    const media = request.media && request.media.length > 0
      ? Object.freeze(request.media.map(item => Object.freeze({ ...item })))
      : undefined;
    return Object.freeze({ protocol: decisionWireProtocol, state: request.state, questions: Object.freeze(wireQuestions),
      ...(media ? { media } : {}),
      ...(request.examples ? { examples: Object.freeze(examplesView(request.examples)) } : {}) });
  };

  const decide = async function decide(request: DecisionRequest<TState, Q>): Promise<DecisionResult<Q>> {
    const input = wire(request);
    const wireQuestions = input.questions;
    const invocation: Omit<DecisionInvocation, 'logicalInvocationId'> = Object.freeze({
      decision: id, questionVersion,
      // Candidate order never changes identity: options are keyed and sorted.
      candidateSetVersion: digest(Object.fromEntries(names.map(name => [name, wireQuestions[name]?.options]))),
      inputDigest: digest(input), calibrationVersion: calibration.version,
      ...(request.examples ? { examplesVersion: `${request.examples.version}@${request.examples.digest}` } : {}),
    });
    const attempt = async (): Promise<DecisionRecordedResult> => {
      const prediction = await model(input, request.timeoutMs === undefined ? undefined : { timeoutMs: request.timeoutMs });
      let answers: { readonly [K in keyof Q]: DecisionAnswer };
      try { answers = interpret(input, prediction.output); }
      catch (error) {
        if (error instanceof DecisionInferenceError) throw new ApplicationMLPredictionError({ code: 'ML_OUTPUT_INVALID', message: error.message, retryable: false }, prediction.receipt);
        throw error;
      }
      const identity: DecisionIdentity = Object.freeze({ ...invocation,
        model: prediction.output.model, artifactDigest: prediction.receipt.artifactDigest, modelVersion: prediction.receipt.modelVersion });
      const usage = prediction.output.usage || prediction.output.latencyMs !== undefined
        ? Object.freeze({ ...prediction.output.usage, ...(prediction.output.latencyMs === undefined ? {} : { latencyMs: prediction.output.latencyMs }) }) : undefined;
      return Object.freeze({ answers, identity, receipt: prediction.receipt, ...(usage ? { usage } : {}) });
    };
    if (!request.invocation) return await attempt() as DecisionResult<Q>;
    const logicalInvocationId = text(request.invocation.id, 'logical invocation id', 512);
    const record = await request.invocation.journal.execute({ ...invocation, logicalInvocationId }, attempt);
    if (record.status === 'reserved') throw new DecisionInvocationPendingError(record);
    if (record.status === 'failed') throw new ApplicationMLPredictionError(record.failure, record.receipt);
    return Object.freeze({ ...record.result, invocation: Object.freeze({ logicalInvocationId, attemptId: record.attemptId }) }) as DecisionResult<Q>;
  };
  const providerDependencies = Object.freeze([model]);
  Object.defineProperty(decide, Symbol.for('archimancy.applicationProviderDependencies'), {
    configurable: false,
    enumerable: false,
    writable: false,
    value: providerDependencies,
  });

  const decision: DecisionModel<TState, Q> = {
    model, id, questions, questionVersion, calibration, interpret,
    examples(version: string, items: readonly DecisionExample<TState, Q>[]): DecisionExamples<TState, Q> {
      text(version, 'examples version', 128);
      if (items.length === 0) fail('DECISION_INPUT_INVALID', 'examples need one or more items.');
      for (const item of items) {
        const validated = contract.state(item.state);
        if (validated instanceof type.errors) fail('DECISION_INPUT_INVALID', `example state does not match: ${validated.summary}`);
        for (const [name, label] of Object.entries(item.labels)) {
          const spec = questions[name] as DecisionQuestion | undefined;
          if (!spec) fail('DECISION_INPUT_INVALID', `example labels unknown question ${name}.`);
          const offered = offeredOptions(name, spec, Reflect.get(item.candidates ?? {}, name) as readonly DecisionCandidate[] | undefined, maximumCandidates);
          if (typeof label !== 'string' || !Object.hasOwn(offered, label)) fail('DECISION_INPUT_INVALID', `example label ${JSON.stringify(label)} is not an option of ${name}.`);
        }
      }
      const frozen = Object.freeze(items.map(item => Object.freeze(structuredClone(item))));
      return Object.freeze({ apiVersion: 'archimancy.decisionExamples/v1alpha1', decision: id, version, digest: digest({ id, version, items: frozen }), items: frozen });
    },
    wire,
    decide,
  };
  Object.defineProperty(decision, Symbol.for('archimancy.applicationProviderDependencies'), {
    configurable: false,
    enumerable: false,
    writable: false,
    value: providerDependencies,
  });
  return Object.freeze(decision);
}

/**
 * Fits a per-question temperature on labeled held-out results (raw
 * provider distributions and their correct options), minimizing negative
 * log-likelihood, and reports Brier score and expected calibration error.
 */
export function fitDecisionTemperature(samples: readonly { readonly rawDistribution: Readonly<Record<string, number>>; readonly label: string }[]): {
  readonly temperature: number; readonly negativeLogLikelihood: number; readonly brier: number; readonly expectedCalibrationError: number;
} {
  if (samples.length === 0) fail('DECISION_CALIBRATION_INVALID', 'calibration needs one or more labeled samples.');
  for (const sample of samples) if (!Object.hasOwn(sample.rawDistribution, sample.label)) fail('DECISION_CALIBRATION_INVALID', `label ${sample.label} is not an option of its sample.`);
  const nll = (temperature: number) => samples.reduce((total, sample) => total - Math.log(Math.max(temperatureScaled(sample.rawDistribution, temperature)[sample.label] ?? 0, 1e-12)), 0) / samples.length;
  // Golden-section search on log T over [1/20, 20].
  let low = Math.log(0.05), high = Math.log(20);
  const ratio = (Math.sqrt(5) - 1) / 2;
  for (let step = 0; step < 80; step += 1) {
    const a = high - ratio * (high - low), b = low + ratio * (high - low);
    if (nll(Math.exp(a)) <= nll(Math.exp(b))) high = b; else low = a;
  }
  const temperature = Math.exp((low + high) / 2);
  return Object.freeze({ temperature, negativeLogLikelihood: nll(temperature), ...decisionCalibrationMetrics(samples.map(sample => ({
    distribution: temperatureScaled(sample.rawDistribution, temperature), label: sample.label }))) });
}

/** Brier score (mean squared error over all options) and 10-bin expected calibration error of the top option. */
export function decisionCalibrationMetrics(samples: readonly { readonly distribution: Readonly<Record<string, number>>; readonly label: string }[]): {
  readonly brier: number; readonly expectedCalibrationError: number;
} {
  if (samples.length === 0) fail('DECISION_CALIBRATION_INVALID', 'metrics need one or more samples.');
  let brier = 0;
  const bins = Array.from({ length: 10 }, () => ({ count: 0, confidence: 0, correct: 0 }));
  for (const sample of samples) {
    for (const [key, probability] of Object.entries(sample.distribution)) brier += (probability - (key === sample.label ? 1 : 0)) ** 2;
    const [top, confidence] = Object.entries(sample.distribution).sort(([, left], [, right]) => right - left)[0] ?? ['', 0];
    const bin = bins[Math.min(9, Math.floor(confidence * 10))];
    if (bin) { bin.count += 1; bin.confidence += confidence; bin.correct += top === sample.label ? 1 : 0; }
  }
  const expectedCalibrationError = bins.reduce((total, bin) => total + (bin.count ? Math.abs(bin.confidence - bin.correct) : 0), 0) / samples.length;
  return Object.freeze({ brier: brier / samples.length, expectedCalibrationError });
}

/** Precision, recall and abstention of selected answers against labels, for one question. */
export function evaluateDecisionAnswers(samples: readonly { readonly answer: DecisionAnswer; readonly label: string }[], negative: string): {
  readonly selected: number; readonly abstained: number; readonly correct: number; readonly falseAdmissions: number; readonly precision: number; readonly recall: number;
} {
  let selected = 0, abstained = 0, correct = 0, falseAdmissions = 0, positives = 0, truePositives = 0;
  for (const { answer, label } of samples) {
    if (label !== negative) positives += 1;
    if (answer.abstained || answer.selected === undefined) { abstained += 1; continue; }
    selected += 1;
    if (answer.selected === label) { correct += 1; if (label !== negative) truePositives += 1; }
    else if (answer.selected !== negative) falseAdmissions += 1;
  }
  const admitted = samples.filter(({ answer }) => !answer.abstained && answer.selected !== undefined && answer.selected !== negative).length;
  return Object.freeze({ selected, abstained, correct, falseAdmissions, precision: admitted ? truePositives / admitted : 1, recall: positives ? truePositives / positives : 1 });
}

/**
 * A local open-model decision server over a protected loopback transport. It
 * speaks the SystemOne wire that Torchcast and H2O decision servers serve at
 * /v1/systemone: one choice question per call, criteria keyed by option id,
 * answers with complete probabilities. Never a remote or credentialed host.
 */
export function localDecisionProvider(options: {
  readonly endpoint: string;
  readonly model: string;
  readonly artifact: ApplicationMLArtifact;
  readonly provider?: string;
  readonly providerVersion?: string;
  readonly maximumOptions?: number;
  readonly maximumRequestBytes?: number;
  readonly fetch?: typeof globalThis.fetch;
}): ApplicationCapabilityImplementation<ApplicationMLProvider<DecisionWireInput, DecisionWireOutput>> {
  const endpoint = new URL(options.endpoint);
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname) || endpoint.username || endpoint.password) {
    throw new Error('ML.localDecision(...) serves only a loopback http endpoint without credentials.');
  }
  const model = text(options.model, 'local decision model', 256);
  const maximumOptions = options.maximumOptions ?? 16;
  const maximumRequestBytes = options.maximumRequestBytes ?? 262_144;
  const transport = options.fetch ?? globalThis.fetch;
  const url = new URL('v1/systemone', endpoint.href.endsWith('/') ? endpoint.href : `${endpoint.href}/`).href;
  const provider: ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> = {
    kind: 'ml-local-decision',
    provider: options.provider ?? 'local-systemone',
    providerVersion: options.providerVersion ?? 'v1',
    servingIdentity: `${model}@${options.artifact.digest}`,
    artifact: structuredClone(options.artifact),
    capabilities: [ML.predict],
    deterministic: false,
    locality: 'local',
    maximumBatchSize: 1,
    async predict(input: DecisionWireInput, context: ApplicationMLPredictionContext): Promise<DecisionWireOutput> {
      const answers: Record<string, Record<string, number>> = {};
      let inputTokens = 0, outputTokens = 0, latencyMs = 0;
      for (const { name, ids, request: wire } of systemOneRequests(input)) {
        if (ids.length > maximumOptions) throw new ApplicationMLPredictionError({ code: 'ML_INPUT_INVALID', message: `Local decision model accepts at most ${maximumOptions} options.`, retryable: false });
        const body = JSON.stringify(wire);
        if (Buffer.byteLength(body) > maximumRequestBytes) throw new ApplicationMLPredictionError({ code: 'ML_INPUT_INVALID', message: 'Local decision request exceeds its byte budget.', retryable: false });
        const response = await transport(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: context.signal });
        if (!response.ok) throw new ApplicationMLPredictionError({ code: 'ML_PROVIDER_FAILED', message: `Local decision server answered HTTP ${response.status}.`, retryable: response.status >= 500 });
        const raw: unknown = await response.json();
        const decoded = decodeSystemOneAnswer(raw, name, ids, model);
        answers[name] = decoded.probabilities;
        inputTokens += decoded.inputTokens; outputTokens += decoded.outputTokens; latencyMs += decoded.latencyMs;
      }
      return { answers, model, usage: { inputTokens, outputTokens }, latencyMs };
    },
  };
  Object.defineProperty(provider, Symbol.for('archimancy.ml.providerRuntime'), {
    enumerable: false,
    value: Object.freeze({ kind: 'local-decision', endpoint: endpoint.href, model, artifact: structuredClone(options.artifact),
      provider: provider.provider, providerVersion: provider.providerVersion, maximumOptions, maximumRequestBytes }),
  });
  const bound = Object.freeze(provider);
  return defineMLModelCapabilityImplementation({
    provider: { package: '@archimancy/ml', export: 'ML.localDecision', version: '0.1.0' },
    configuration: {
      kind: bound.kind,
      provider: bound.provider,
      providerVersion: bound.providerVersion,
      servingIdentity: bound.servingIdentity,
      endpoint: endpoint.href,
      model,
      artifactDigest: bound.artifact.digest,
      modelVersion: bound.artifact.modelVersion,
      locality: bound.locality,
    },
    runtimeAdapter: '@archimancy/ml/runtime',
    readiness: 'archimancy.ml.ml-local-decision.readiness/v1alpha1',
    lifecycle: 'application',
    migration: 'archimancy.ml.ml-local-decision.migration/v1alpha1',
    evidence: ['ML.localDecision.conformance'],
    maturity: 'beta',
    value: bound,
  });
}

/**
 * The SystemOne requests for a wire input: one choice question per call, its
 * criteria keyed by option id. A demonstration shows the options it offered
 * and the correct one, since option ids mean nothing alone. Training rows for
 * an adapter use exactly these requests.
 */
export function systemOneRequests(input: DecisionWireInput): readonly { readonly name: string; readonly ids: readonly string[];
  readonly request: { readonly state: object; readonly questions: Readonly<Record<string, { readonly type: 'choice'; readonly instructions: string; readonly criteria: Readonly<Record<string, string>> }>> } }[] {
  return Object.entries(input.questions).map(([name, asked]) => {
    const demonstrations = input.examples?.flatMap(example => {
      const label = example.labels[name], offered = example.options[name];
      return label !== undefined && offered?.[label] !== undefined ? [{ state: example.state, options: offered, correct: offered[label] }] : [];
    });
    return { name, ids: Object.keys(asked.options), request: { state: { state: input.state, ...(demonstrations?.length ? { examples: demonstrations } : {}) },
      questions: { [name]: { type: 'choice' as const, instructions: asked.instructions, criteria: asked.options } } } };
  });
}

/** Strict SystemOne answer decoding: exact fields, offered ids only, finite probabilities summing to one. */
export function decodeSystemOneAnswer(raw: unknown, name: string, ids: readonly string[], model: string): {
  readonly probabilities: Record<string, number>; readonly inputTokens: number; readonly outputTokens: number; readonly latencyMs: number;
} {
  const invalid = (detail: string): never => { throw new ApplicationMLPredictionError({ code: 'ML_OUTPUT_INVALID', message: `Local decision server output invalid: ${detail}.`, retryable: false }); };
  const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!record(raw)) return invalid('envelope');
  if (raw.model !== model) return invalid('model identity');
  if (!record(raw.answers) || Object.keys(raw.answers).length !== 1 || !record(raw.answers[name])) return invalid('answers');
  const answer = raw.answers[name] as Record<string, unknown>;
  if (answer.type !== 'choice' || !record(answer.probabilities)) return invalid('answer');
  const probabilities = answer.probabilities as Record<string, unknown>;
  if (Object.keys(probabilities).length !== ids.length || ids.some(id => !Object.hasOwn(probabilities, id))) return invalid('probability coverage');
  const result: Record<string, number> = {};
  let sum = 0;
  for (const id of ids) {
    const probability = probabilities[id];
    if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) return invalid('probability range');
    result[id] = probability; sum += probability;
  }
  if (Math.abs(sum - 1) > decisionSumTolerance) return invalid('probabilities not normalized');
  const usage = record(raw.usage) ? raw.usage : {};
  const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);
  const latency = typeof raw.latency_ms === 'number' && Number.isFinite(raw.latency_ms) && raw.latency_ms >= 0 ? raw.latency_ms : 0;
  return { probabilities: result, inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens), latencyMs: latency };
}

/** @internal Reproduces the portable runtime configuration in a managed worker. */
export function hydrateLocalDecisionProvider(configured: Readonly<Record<string, unknown>>): ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> {
  return localDecisionProvider({
    endpoint: String(configured.endpoint), model: String(configured.model), artifact: configured.artifact as ApplicationMLArtifact,
    provider: String(configured.provider), providerVersion: String(configured.providerVersion),
    maximumOptions: Number(configured.maximumOptions), maximumRequestBytes: Number(configured.maximumRequestBytes),
  });
}
