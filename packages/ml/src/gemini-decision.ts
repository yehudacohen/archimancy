// typecast-file-boundary: Gemini Decisions API wire responses and hydrated provider configurations are validated field by field before typed views are returned.
// Google Gemini Decisions API (v1beta/decisions) provider for DecisionInference.
// Maps all questions in one DecisionWireInput (choice, boolean -> noul, score,
// plus optional multimodal media blocks) into a single batched POST /v1beta/decisions
// request so shared input tokens are evaluated and billed once.
import { createHash } from 'node:crypto';
import type { ApplicationCapabilityImplementation } from '@archimancy/archimancy';
import type { ApplicationResourceRef } from '@archimancy/core';
import {
  type DecisionInputMedia,
  type DecisionMediaResolution,
  type DecisionWireInput,
  type DecisionWireOutput,
  decisionSumTolerance,
  decisionUnknownOption,
} from './decision-inference.js';
import { defineMLModelCapabilityImplementation } from './capability-implementation.js';
import {
  type ApplicationMLArtifact,
  type ApplicationMLPredictionContext,
  type ApplicationMLProvider,
  ApplicationMLPredictionError,
  ML,
} from './index.js';

export const geminiDecisionDefaultBaseUrl = 'https://generativelanguage.googleapis.com' as const;
export const geminiDecisionDefaultModel = 'gemini-decision-2' as const;
export const geminiDecisionProtocol = 'gemini.decisions/v1beta' as const;
export const geminiDecisionProviderName = 'google-gemini-decisions' as const;

export interface GeminiDecisionSecretReference {
  readonly apiVersion?: 'v1';
  readonly kind?: 'Secret';
  readonly name: string;
  readonly key?: string;
  readonly namespace?: string;
}

export type GeminiDecisionMediaResolution = DecisionMediaResolution;

export type GeminiDecisionInputContent =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly mime_type: string;
      readonly data?: string;
      readonly uri?: string;
      readonly resolution?: GeminiDecisionMediaResolution;
    }
  | {
      readonly type: 'audio';
      readonly mime_type: string;
      readonly data?: string;
      readonly uri?: string;
    }
  | {
      readonly type: 'video';
      readonly mime_type: string;
      readonly data?: string;
      readonly uri?: string;
      readonly resolution?: GeminiDecisionMediaResolution;
    }
  | {
      readonly type: 'document';
      readonly mime_type: string;
      readonly data?: string;
      readonly uri?: string;
      readonly resolution?: GeminiDecisionMediaResolution;
    };

export type GeminiDecisionQuestionWire =
  | {
      readonly type: 'choice';
      readonly instructions: string;
      readonly criteria: Readonly<Record<string, string>>;
    }
  | {
      readonly type: 'noul';
      readonly instructions: string;
      readonly criteria?: {
        readonly true_description?: string;
        readonly false_description?: string;
      };
    }
  | {
      readonly type: 'score';
      readonly instructions: string;
      readonly criteria: readonly string[];
    };

export interface GeminiDecisionRequest {
  readonly model: string;
  readonly input: string | readonly GeminiDecisionInputContent[];
  readonly questions: Readonly<Record<string, GeminiDecisionQuestionWire>>;
}

export interface GeminiDecisionProviderOptions {
  /** Base URL for the Gemini API. Defaults to https://generativelanguage.googleapis.com. */
  readonly baseUrl?: string;
  /** Model identifier. Defaults to 'gemini-decision-2'. */
  readonly model?: string;
  /** Secret reference supplying x-goog-api-key for managed worker bindings. */
  readonly apiKeySecret?: GeminiDecisionSecretReference;
  /** Resolves `apiKeySecret` for direct in-process calls. */
  readonly resolveSecret?: (reference: GeminiDecisionSecretReference) => Promise<string> | string;
  /** Direct API key or lazy resolver for tests and local loopback stubs; never serialized into graphs, receipts, or errors. */
  readonly apiKey?: string | (() => Promise<string> | string);
  /** Optional explicit artifact descriptor; defaults to geminiDecisionArtifact(model, baseUrl). */
  readonly artifact?: ApplicationMLArtifact;
  /** Locality constraint. Defaults to 'local' for loopback http endpoints and 'remote' for https. */
  readonly locality?: 'local' | 'cluster' | 'remote';
  readonly provider?: string;
  readonly providerVersion?: string;
  /** Maximum options per choice question or levels per score question (2..255; default 255). */
  readonly maximumOptions?: number;
  /** Maximum serialized JSON request payload size in bytes (default 16 MiB). */
  readonly maximumRequestBytes?: number;
  readonly fetch?: typeof globalThis.fetch;
}

interface NormalizedSecretReference {
  readonly apiVersion: 'v1';
  readonly kind: 'Secret';
  readonly name: string;
  readonly key: string;
  readonly namespace?: string;
}

const questionKeyPattern = /^[A-Za-z0-9_-]{1,64}$/u;
const safetyErrorCodes = new Set(['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']);
const mediaResolutions = new Set<GeminiDecisionMediaResolution>(['low', 'medium', 'high', 'ultra_high']);
const supportedMimeTypes: Readonly<Record<DecisionInputMedia['type'], ReadonlySet<string>>> = Object.freeze({
  image: new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/gif', 'image/bmp', 'image/tiff']),
  audio: new Set(['audio/wav', 'audio/mp3', 'audio/mpeg', 'audio/aiff', 'audio/aac', 'audio/ogg', 'audio/flac', 'audio/m4a', 'audio/opus', 'audio/webm', 'audio/l16', 'audio/alaw', 'audio/mulaw']),
  video: new Set(['video/mp4', 'video/mpeg', 'video/mov', 'video/avi', 'video/webm', 'video/wmv', 'video/x-flv', 'video/3gpp']),
  document: new Set(['application/pdf']),
});

const defaultMaximumOptions = 255;
const defaultMaximumRequestBytes = 16 * 1024 * 1024;
const maxErrorBodyBytes = 4096;

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function utf8Compare(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function nonEmptyText(value: unknown, label: string, maximum = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label} must be non-empty text of at most ${maximum} characters.`);
  }
  return value.trim();
}

function normalizeEndpoint(baseUrl: string, locality?: 'local' | 'cluster' | 'remote'): {
  readonly endpoint: URL;
  readonly locality: 'local' | 'cluster' | 'remote';
  readonly decisionsUrl: string;
} {
  const endpoint = new URL(baseUrl);
  if (endpoint.username || endpoint.password) {
    throw new Error('Gemini decision endpoint must not embed credentials.');
  }
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') {
    throw new Error('Gemini decision endpoint must use https or loopback http.');
  }
  const loopback = endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
  const resolvedLocality = locality ?? (loopback ? 'local' : 'remote');
  if (resolvedLocality === 'local' && !loopback) {
    throw new Error('A local Gemini decision endpoint must be a loopback http URL.');
  }
  if (resolvedLocality === 'remote' && endpoint.protocol !== 'https:') {
    throw new Error('A remote Gemini decision endpoint must use https.');
  }
  const baseHref = endpoint.href.endsWith('/') ? endpoint.href : `${endpoint.href}/`;
  return {
    endpoint,
    locality: resolvedLocality,
    decisionsUrl: new URL('v1beta/decisions', baseHref).href,
  };
}

function normalizeSecretReference(reference: GeminiDecisionSecretReference): NormalizedSecretReference {
  if (!reference || typeof reference !== 'object') {
    throw new Error('Gemini decision apiKeySecret must be a Secret reference object.');
  }
  if (reference.apiVersion !== undefined && reference.apiVersion !== 'v1') {
    throw new Error('Gemini decision apiKeySecret apiVersion must be v1.');
  }
  if (reference.kind !== undefined && reference.kind !== 'Secret') {
    throw new Error('Gemini decision apiKeySecret kind must be Secret.');
  }
  const name = nonEmptyText(reference.name, 'Gemini decision apiKeySecret name', 253);
  const key = reference.key === undefined ? 'apiKey' : nonEmptyText(reference.key, 'Gemini decision apiKeySecret key', 253);
  const namespace = reference.namespace === undefined ? undefined : nonEmptyText(reference.namespace, 'Gemini decision apiKeySecret namespace', 253);
  return Object.freeze({
    apiVersion: 'v1' as const,
    kind: 'Secret' as const,
    name,
    key,
    ...(namespace ? { namespace } : {}),
  });
}

function redactSecret(message: string, secret: string | undefined): string {
  let sanitized = message.replace(/(x-goog-api-key\s*[:=]\s*)([^\s,;'"`]+)/giu, '$1[REDACTED]');
  if (secret && secret.length > 0) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

function inputInvalid(message: string): never {
  throw new ApplicationMLPredictionError({ code: 'ML_INPUT_INVALID', message, retryable: false });
}

function outputInvalid(detail: string): never {
  throw new ApplicationMLPredictionError({
    code: 'ML_OUTPUT_INVALID',
    message: `Gemini decision output invalid: ${detail}.`,
    retryable: false,
  });
}

function normalizeMediaBlock(item: DecisionInputMedia, index: number): GeminiDecisionInputContent {
  if (!record(item)) inputInvalid(`media[${index}] must be an object.`);
  const kind = item.type;
  if (kind !== 'image' && kind !== 'audio' && kind !== 'video' && kind !== 'document') {
    inputInvalid(`media[${index}] has unsupported type ${JSON.stringify(kind)}.`);
  }
  const rawMime = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
  const allowed = supportedMimeTypes[kind];
  if (!rawMime || !allowed.has(rawMime)) {
    inputInvalid(`media[${index}] has unsupported MIME type ${JSON.stringify(item.mimeType)} for ${kind}.`);
  }
  const data = typeof item.data === 'string' && item.data.trim().length > 0 ? item.data.trim() : undefined;
  const uri = typeof item.uri === 'string' && item.uri.trim().length > 0 ? item.uri.trim() : undefined;
  if ((data !== undefined) === (uri !== undefined)) {
    inputInvalid(`media[${index}] must supply exactly one of data or uri.`);
  }
  if (uri !== undefined) {
    if (uri.toLowerCase().startsWith('gs://')) {
      inputInvalid(`media[${index}] uses an unsupported gs:// URI; use an HTTPS or Files API URI or inline base64 data.`);
    }
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      inputInvalid(`media[${index}] uri must be a valid absolute URL.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      inputInvalid(`media[${index}] uri must use https or http.`);
    }
  }
  const resolution = 'resolution' in item ? item.resolution : undefined;
  if (resolution !== undefined) {
    if (kind === 'audio') inputInvalid(`media[${index}] audio blocks do not accept resolution.`);
    if (!mediaResolutions.has(resolution)) inputInvalid(`media[${index}] has invalid resolution ${JSON.stringify(resolution)}.`);
  }
  if (kind === 'audio') {
    return Object.freeze({
      type: 'audio' as const,
      mime_type: rawMime,
      ...(data !== undefined ? { data } : { uri: uri as string }),
    });
  }
  return Object.freeze({
    type: kind,
    mime_type: rawMime,
    ...(data !== undefined ? { data } : { uri: uri as string }),
    ...(resolution !== undefined ? { resolution } : {}),
  });
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function assertOptionId(id: string, questionName: string): void {
  if (!id || id.trim() !== id || id.length > 128 || Buffer.byteLength(id, 'utf8') > 512 || hasControlCharacter(id)) {
    inputInvalid(`question ${questionName} option id ${JSON.stringify(id)} is not valid for Gemini Decisions API.`);
  }
}

/** Deterministic content-addressed artifact descriptor for a hosted Gemini Decision model. */
export function geminiDecisionArtifact(
  model: string = geminiDecisionDefaultModel,
  baseUrl: string = geminiDecisionDefaultBaseUrl,
): ApplicationMLArtifact {
  const normalizedModel = nonEmptyText(model, 'Gemini decision model', 256);
  const { endpoint } = normalizeEndpoint(baseUrl);
  const descriptor = JSON.stringify({
    protocol: geminiDecisionProtocol,
    model: normalizedModel,
    origin: endpoint.origin,
  });
  const digest = `sha256:${createHash('sha256').update(descriptor).digest('hex')}` as const;
  return ML.artifact({
    digest,
    format: 'hosted-api',
    mediaType: 'application/vnd.archimancy.gemini-decision+json',
    sizeBytes: Buffer.byteLength(descriptor, 'utf8'),
    modelVersion: normalizedModel,
    source: `${geminiDecisionProtocol}:${normalizedModel}`,
  });
}

/**
 * Serializes a DecisionWireInput into one batched Gemini v1beta/decisions request.
 * Choice criteria keys are ordered deterministically in UTF-8 byte order without
 * mutating caller option IDs; boolean maps to noul; score maps ordered bins to
 * 0-based rubric criteria; optional media blocks travel alongside the JSON state.
 */
export function buildGeminiDecisionRequest(
  input: DecisionWireInput,
  model: string = geminiDecisionDefaultModel,
  options: { readonly maximumOptions?: number } = {},
): GeminiDecisionRequest {
  const normalizedModel = nonEmptyText(model, 'Gemini decision model', 256);
  const maximumOptions = options.maximumOptions ?? defaultMaximumOptions;
  const entries = Object.entries(input.questions);
  if (entries.length < 1 || entries.length > 1000) {
    inputInvalid('Gemini Decisions API accepts between 1 and 1000 questions per request.');
  }

  const questions: Record<string, GeminiDecisionQuestionWire> = {};
  for (const [name, asked] of entries) {
    if (!questionKeyPattern.test(name)) {
      inputInvalid(`question key ${JSON.stringify(name)} must match [A-Za-z0-9_-]{1,64}.`);
    }
    if (typeof asked.instructions !== 'string' || !asked.instructions.trim()) {
      inputInvalid(`question ${name} requires non-empty text instructions.`);
    }
    if (asked.type === 'choice') {
      const sortedIds = Object.keys(asked.options).sort(utf8Compare);
      if (sortedIds.length < 2 || sortedIds.length > maximumOptions) {
        inputInvalid(`choice question ${name} requires between 2 and ${maximumOptions} options.`);
      }
      const criteria: Record<string, string> = {};
      for (const id of sortedIds) {
        assertOptionId(id, name);
        const description = asked.options[id];
        criteria[id] = typeof description === 'string' ? description : '';
      }
      questions[name] = { type: 'choice', instructions: asked.instructions, criteria };
    } else if (asked.type === 'boolean') {
      const trueDescription = typeof asked.options.true === 'string' && asked.options.true.trim()
        ? asked.options.true
        : undefined;
      const falseDescription = typeof asked.options.false === 'string' && asked.options.false.trim()
        ? asked.options.false
        : undefined;
      questions[name] = {
        type: 'noul',
        instructions: asked.instructions,
        ...(trueDescription || falseDescription
          ? {
              criteria: {
                ...(trueDescription ? { true_description: trueDescription } : {}),
                ...(falseDescription ? { false_description: falseDescription } : {}),
              },
            }
          : {}),
      };
    } else if (asked.type === 'score') {
      const levels = asked.levels;
      if (!Array.isArray(levels) || levels.length < 2 || levels.length > maximumOptions) {
        inputInvalid(`score question ${name} requires between 2 and ${maximumOptions} ordered levels.`);
      }
      const criteria: string[] = [];
      for (const level of levels) {
        if (!Object.hasOwn(asked.options, level)) {
          inputInvalid(`score question ${name} level ${JSON.stringify(level)} is not in offered options.`);
        }
        const description = asked.options[level];
        if (typeof description !== 'string' || !description.trim()) {
          inputInvalid(`score question ${name} level ${JSON.stringify(level)} requires a non-empty rubric description.`);
        }
        criteria.push(description);
      }
      questions[name] = { type: 'score', instructions: asked.instructions, criteria };
    } else {
      inputInvalid(`question ${name} has unsupported type.`);
    }
  }

  const demonstrations = input.examples?.map(example => ({
    state: example.state,
    options: example.options,
    labels: example.labels,
  }));
  const statePayload = demonstrations && demonstrations.length > 0
    ? { state: input.state, examples: demonstrations }
    : input.state;
  const serializedState = JSON.stringify(statePayload);
  if (!serializedState) {
    inputInvalid('Decision state must serialize to non-empty JSON.');
  }

  if (input.media && input.media.length > 0) {
    const blocks: GeminiDecisionInputContent[] = [
      { type: 'text', text: serializedState },
      ...input.media.map((item, index) => normalizeMediaBlock(item, index)),
    ];
    return { model: normalizedModel, input: blocks, questions };
  }

  return { model: normalizedModel, input: serializedState, questions };
}

function assertProbabilityMap(
  raw: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string,
): Record<string, number> {
  const returnedKeys = Object.keys(raw);
  if (returnedKeys.length !== expectedKeys.length || expectedKeys.some(key => !Object.hasOwn(raw, key))) {
    outputInvalid(`${label} probability keys must match offered options exactly`);
  }
  let sum = 0;
  const probabilities: Record<string, number> = {};
  for (const key of expectedKeys) {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      outputInvalid(`${label} option ${key} has an invalid probability`);
    }
    probabilities[key] = value;
    sum += value;
  }
  if (Math.abs(sum - 1) > decisionSumTolerance) {
    outputInvalid(`${label} probabilities must sum to one`);
  }
  return probabilities;
}

function assertConfidence(value: unknown, label: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    outputInvalid(`${label} confidence must be a finite number in [0, 1]`);
  }
}

function nonNegativeSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Strictly decodes a Gemini v1beta/decisions JSON response field by field into
 * a DecisionWireOutput without mutating caller option IDs or fabricating probabilities.
 */
export function decodeGeminiDecisionResponse(
  raw: unknown,
  input: DecisionWireInput,
  model: string,
  latencyMs?: number,
): DecisionWireOutput {
  if (!record(raw)) outputInvalid('response envelope must be an object');
  if (record(raw.prompt_feedback) && typeof raw.prompt_feedback.block_reason === 'string' && raw.prompt_feedback.block_reason.trim()) {
    throw new ApplicationMLPredictionError({
      code: 'ML_PROVIDER_FAILED',
      message: `Gemini decision request was blocked by input policy (${raw.prompt_feedback.block_reason.trim()}).`,
      retryable: false,
    });
  }
  if (!record(raw.answers)) outputInvalid('response answers must be an object');
  const askedNames = Object.keys(input.questions);
  const returnedNames = Object.keys(raw.answers);
  if (returnedNames.length !== askedNames.length || askedNames.some(name => !Object.hasOwn(raw.answers as Record<string, unknown>, name))) {
    outputInvalid('response answers must cover exactly the asked questions');
  }

  const answers: Record<string, Record<string, number>> = {};
  for (const [name, asked] of Object.entries(input.questions)) {
    const answer = (raw.answers as Record<string, unknown>)[name];
    if (!record(answer)) outputInvalid(`answer ${name} must be an object`);
    assertConfidence(answer.confidence, `answer ${name}`);

    if (asked.type === 'choice') {
      if (answer.type !== 'choice' || !record(answer.probabilities)) {
        outputInvalid(`choice answer ${name} requires type "choice" and probabilities`);
      }
      if (answer.choice !== undefined && (typeof answer.choice !== 'string' || !Object.hasOwn(asked.options, answer.choice))) {
        outputInvalid(`choice answer ${name} selected an unoffered option`);
      }
      const offeredIds = Object.keys(asked.options).sort(utf8Compare);
      answers[name] = assertProbabilityMap(answer.probabilities, offeredIds, `choice ${name}`);
    } else if (asked.type === 'boolean') {
      const probability = answer.noul;
      if (answer.type !== 'noul' || typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) {
        outputInvalid(`boolean answer ${name} requires type "noul" with finite probability in [0, 1]`);
      }
      const offeredKeys = Object.keys(asked.options);
      const hasUnknown = Object.hasOwn(asked.options, decisionUnknownOption);
      const expectedCount = hasUnknown ? 3 : 2;
      if (offeredKeys.length !== expectedCount || !Object.hasOwn(asked.options, 'true') || !Object.hasOwn(asked.options, 'false')) {
        outputInvalid(`boolean question ${name} offered options are incompatible with noul decoding`);
      }
      answers[name] = {
        false: 1 - probability,
        true: probability,
        ...(hasUnknown ? { [decisionUnknownOption]: 0 } : {}),
      };
    } else if (asked.type === 'score') {
      const levels = asked.levels;
      if (!Array.isArray(levels) || levels.length < 2) {
        outputInvalid(`score question ${name} lacks ordered levels`);
      }
      if (answer.type !== 'score' || !record(answer.probabilities)) {
        outputInvalid(`score answer ${name} requires type "score" and probabilities`);
      }
      if (answer.score !== undefined && (typeof answer.score !== 'number' || !Number.isFinite(answer.score))) {
        outputInvalid(`score answer ${name} score must be finite`);
      }
      const indexKeys = levels.map((_, index) => String(index));
      const byIndex = assertProbabilityMap(answer.probabilities, indexKeys, `score ${name}`);
      const hasUnknown = Object.hasOwn(asked.options, decisionUnknownOption);
      const mapped: Record<string, number> = {};
      for (let index = 0; index < levels.length; index += 1) {
        const levelId = levels[index] as string;
        mapped[levelId] = byIndex[String(index)] as number;
      }
      if (hasUnknown) mapped[decisionUnknownOption] = 0;
      const offeredIds = Object.keys(asked.options);
      if (Object.keys(mapped).length !== offeredIds.length || offeredIds.some(id => !Object.hasOwn(mapped, id))) {
        outputInvalid(`score answer ${name} does not match offered option keys`);
      }
      answers[name] = mapped;
    } else {
      outputInvalid(`question ${name} has unsupported type`);
    }
  }

  let usage: { readonly inputTokens?: number; readonly outputTokens?: number } | undefined;
  if (record(raw.usage)) {
    const inputTokens = nonNegativeSafeInt(raw.usage.total_input_tokens);
    const outputTokens = nonNegativeSafeInt(raw.usage.total_output_tokens);
    if (inputTokens !== undefined || outputTokens !== undefined) {
      usage = {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      };
    }
  }

  const normalizedLatency = typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0
    ? latencyMs
    : undefined;

  return {
    answers,
    model,
    ...(usage ? { usage } : {}),
    ...(normalizedLatency !== undefined ? { latencyMs: normalizedLatency } : {}),
  };
}

async function mapHttpError(response: Response, secret: string | undefined): Promise<ApplicationMLPredictionError> {
  const status = response.status;
  if (status === 401 || status === 403) {
    return new ApplicationMLPredictionError({
      code: 'ML_PROVIDER_FAILED',
      message: `Gemini decision API authentication failed (HTTP ${status}).`,
      retryable: false,
    });
  }
  if (status === 408) {
    return new ApplicationMLPredictionError({
      code: 'ML_TIMEOUT',
      message: 'Gemini decision API timed out (HTTP 408).',
      retryable: true,
    });
  }
  if (status === 429) {
    return new ApplicationMLPredictionError({
      code: 'ML_PROVIDER_FAILED',
      message: 'Gemini decision API rate limit exceeded (HTTP 429).',
      retryable: true,
    });
  }

  let errorCode = '';
  let errorDetail = '';
  try {
    const rawText = (await response.text()).slice(0, maxErrorBodyBytes);
    const parsed: unknown = JSON.parse(rawText);
    if (record(parsed) && record(parsed.error)) {
      if (typeof parsed.error.code === 'string') errorCode = parsed.error.code.trim();
      if (typeof parsed.error.message === 'string') errorDetail = parsed.error.message.trim().slice(0, 300);
    }
  } catch {
    // Ignore unparseable error bodies; status-code classification still applies.
  }

  const sanitizedDetail = redactSecret(errorDetail, secret);
  if (status >= 500) {
    return new ApplicationMLPredictionError({
      code: 'ML_PROVIDER_FAILED',
      message: sanitizedDetail
        ? `Gemini decision API answered HTTP ${status}: ${sanitizedDetail}`
        : `Gemini decision API answered HTTP ${status}.`,
      retryable: true,
    });
  }
  if (status === 404) {
    return new ApplicationMLPredictionError({
      code: 'ML_MODEL_VERSION_UNAVAILABLE',
      message: sanitizedDetail
        ? `Gemini decision model unavailable (HTTP 404): ${sanitizedDetail}`
        : 'Gemini decision model unavailable (HTTP 404).',
      retryable: false,
    });
  }
  if (status === 400 && safetyErrorCodes.has(errorCode)) {
    return new ApplicationMLPredictionError({
      code: 'ML_PROVIDER_FAILED',
      message: `Gemini decision request blocked by safety policy (${errorCode}).`,
      retryable: false,
    });
  }
  if (status === 400 || status === 413 || status === 422) {
    return new ApplicationMLPredictionError({
      code: 'ML_INPUT_INVALID',
      message: sanitizedDetail
        ? `Gemini decision API rejected request (HTTP ${status}): ${sanitizedDetail}`
        : `Gemini decision API rejected request (HTTP ${status}).`,
      retryable: false,
    });
  }
  return new ApplicationMLPredictionError({
    code: 'ML_PROVIDER_FAILED',
    message: sanitizedDetail
      ? `Gemini decision API answered HTTP ${status}: ${sanitizedDetail}`
      : `Gemini decision API answered HTTP ${status}.`,
    retryable: false,
  });
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = Reflect.get(error, 'name');
  return name === 'AbortError' || name === 'TimeoutError';
}

function errorSummary(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim().slice(0, 300);
  return 'transport error';
}

/**
 * Hosted Google Gemini Decisions API provider (`gemini-decision-2`, `POST /v1beta/decisions`).
 * Bind via `application.provide(decision.model, geminiDecisionProvider({ apiKeySecret: ... }))`
 * so secret values stay target-owned and never enter application artifacts, receipts, or errors.
 */
export function geminiDecisionProvider(
  options: GeminiDecisionProviderOptions,
): ApplicationCapabilityImplementation<ApplicationMLProvider<DecisionWireInput, DecisionWireOutput>> {
  if (!options || typeof options !== 'object') {
    throw new Error('geminiDecisionProvider(...) requires an options object.');
  }
  if (options.apiKeySecret === undefined && options.apiKey === undefined) {
    throw new Error('geminiDecisionProvider(...) requires apiKeySecret or apiKey.');
  }
  if (typeof options.apiKey === 'string' && !options.apiKey.trim()) {
    throw new Error('geminiDecisionProvider(...) apiKey must not be empty.');
  }
  const normalizedSecret = options.apiKeySecret ? normalizeSecretReference(options.apiKeySecret) : undefined;
  const model = nonEmptyText(options.model ?? geminiDecisionDefaultModel, 'Gemini decision model', 256);
  const { endpoint, locality, decisionsUrl } = normalizeEndpoint(options.baseUrl ?? geminiDecisionDefaultBaseUrl, options.locality);
  const maximumOptions = options.maximumOptions ?? defaultMaximumOptions;
  if (!Number.isSafeInteger(maximumOptions) || maximumOptions < 2 || maximumOptions > 255) {
    throw new Error('Gemini decision maximumOptions must be an integer from 2 through 255.');
  }
  const maximumRequestBytes = options.maximumRequestBytes ?? defaultMaximumRequestBytes;
  if (!Number.isSafeInteger(maximumRequestBytes) || maximumRequestBytes < 1024) {
    throw new Error('Gemini decision maximumRequestBytes must be an integer of at least 1024.');
  }
  const artifact = options.artifact ? structuredClone(options.artifact) : geminiDecisionArtifact(model, endpoint.href);
  const providerName = nonEmptyText(options.provider ?? geminiDecisionProviderName, 'Gemini decision provider', 128);
  const providerVersion = nonEmptyText(options.providerVersion ?? 'v1beta', 'Gemini decision providerVersion', 64);
  const transport = options.fetch ?? globalThis.fetch;

  async function resolveApiKey(): Promise<string> {
    let rawKey: unknown;
    try {
      if (typeof options.apiKey === 'string') {
        rawKey = options.apiKey;
      } else if (typeof options.apiKey === 'function') {
        rawKey = await options.apiKey();
      } else if (normalizedSecret && options.resolveSecret) {
        rawKey = await options.resolveSecret(normalizedSecret);
      } else {
        throw new ApplicationMLPredictionError({
          code: 'ML_PROVIDER_FAILED',
          message: 'Gemini decision provider has no runtime API key resolver. Bind it in a managed worker or supply resolveSecret/apiKey.',
          retryable: false,
        });
      }
    } catch (error) {
      if (error instanceof ApplicationMLPredictionError) throw error;
      throw new ApplicationMLPredictionError({
        code: 'ML_PROVIDER_FAILED',
        message: redactSecret(`Failed to resolve Gemini decision API key: ${errorSummary(error)}`, undefined),
        retryable: false,
      });
    }
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      throw new ApplicationMLPredictionError({
        code: 'ML_PROVIDER_FAILED',
        message: 'Gemini decision API key is missing or empty.',
        retryable: false,
      });
    }
    return rawKey.trim();
  }

  const provider: ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> = {
    kind: 'ml-gemini-decision',
    provider: providerName,
    providerVersion,
    servingIdentity: `${model}@${artifact.digest}`,
    artifact,
    capabilities: [ML.predict],
    deterministic: false,
    locality,
    maximumBatchSize: 1,
    async predict(input: DecisionWireInput, context: ApplicationMLPredictionContext): Promise<DecisionWireOutput> {
      if (context.signal.aborted) {
        throw new ApplicationMLPredictionError({
          code: 'ML_TIMEOUT',
          message: 'Gemini decision request was aborted.',
          retryable: true,
        });
      }
      const wireRequest = buildGeminiDecisionRequest(input, model, { maximumOptions });
      const body = JSON.stringify(wireRequest);
      if (Buffer.byteLength(body, 'utf8') > maximumRequestBytes) {
        inputInvalid('Gemini decision request exceeds its byte budget.');
      }
      const apiKey = await resolveApiKey();
      const startedAt = performance.now();
      let response: Response;
      try {
        response = await transport(decisionsUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body,
          redirect: 'error',
          signal: context.signal,
        });
      } catch (error) {
        if (context.signal.aborted || isAbortError(error)) {
          throw new ApplicationMLPredictionError({
            code: 'ML_TIMEOUT',
            message: 'Gemini decision request was aborted or timed out.',
            retryable: true,
          });
        }
        throw new ApplicationMLPredictionError({
          code: 'ML_PROVIDER_FAILED',
          message: redactSecret(`Gemini decision request failed: ${errorSummary(error)}`, apiKey),
          retryable: true,
        });
      }

      if (!response.ok) {
        throw await mapHttpError(response, apiKey);
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        outputInvalid('response body is not valid JSON');
      }

      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      try {
        return decodeGeminiDecisionResponse(raw, input, model, latencyMs);
      } catch (error) {
        if (error instanceof ApplicationMLPredictionError) {
          throw new ApplicationMLPredictionError({
            ...error.failure,
            message: redactSecret(error.failure.message, apiKey),
          }, error.receipt);
        }
        throw error;
      }
    },
  };

  // Only attach portable runtime metadata when backed by a Secret reference so literal keys never enter compiled artifacts.
  if (normalizedSecret) {
    Object.defineProperty(provider, Symbol.for('archimancy.ml.providerRuntime'), {
      enumerable: false,
      value: Object.freeze({
        kind: 'gemini-decision',
        baseUrl: endpoint.href,
        model,
        artifact: structuredClone(artifact),
        provider: provider.provider,
        providerVersion: provider.providerVersion,
        locality,
        maximumOptions,
        maximumRequestBytes,
        apiKeySecret: normalizedSecret,
      }),
    });
    const secretResource: ApplicationResourceRef = Object.freeze({
      apiVersion: 'v1',
      kind: 'Secret',
      name: normalizedSecret.name,
      ...(normalizedSecret.namespace ? { namespace: normalizedSecret.namespace } : {}),
    });
    Object.defineProperty(provider, Symbol.for('archimancy.ml.providerSecrets'), {
      enumerable: false,
      value: Object.freeze({
        apiKey: Object.freeze({
          secret: secretResource,
          key: normalizedSecret.key,
        }),
      }),
    });
  }

  const bound = Object.freeze(provider);
  return defineMLModelCapabilityImplementation({
    provider: { package: '@archimancy/ml', export: 'geminiDecisionProvider', version: '0.1.0' },
    configuration: {
      kind: bound.kind,
      provider: bound.provider,
      providerVersion: bound.providerVersion,
      servingIdentity: bound.servingIdentity,
      baseUrl: endpoint.href,
      model,
      artifactDigest: bound.artifact.digest,
      modelVersion: bound.artifact.modelVersion,
      locality: bound.locality,
      ...(normalizedSecret
        ? {
            apiKeySecret: {
              apiVersion: normalizedSecret.apiVersion,
              kind: normalizedSecret.kind,
              name: normalizedSecret.name,
              key: normalizedSecret.key,
              ...(normalizedSecret.namespace ? { namespace: normalizedSecret.namespace } : {}),
            },
          }
        : {}),
    },
    runtimeAdapter: '@archimancy/ml/runtime',
    readiness: 'archimancy.ml.ml-gemini-decision.readiness/v1alpha1',
    lifecycle: locality === 'remote' ? 'external' : 'application',
    migration: 'archimancy.ml.ml-gemini-decision.migration/v1alpha1',
    evidence: ['geminiDecisionProvider.conformance'],
    maturity: locality === 'remote' ? 'external' : 'beta',
    value: bound,
  });
}

/** @internal Reproduces the portable Gemini decision provider configuration in a managed worker using its secretEnv binding. */
export function hydrateGeminiDecisionProvider(
  configured: Readonly<Record<string, unknown>>,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> {
  const secretEnvNames = record(configured.secretEnvNames) ? configured.secretEnvNames : undefined;
  const apiKeyEnv = typeof secretEnvNames?.apiKey === 'string' && secretEnvNames.apiKey.trim()
    ? secretEnvNames.apiKey.trim()
    : undefined;
  if (!apiKeyEnv) {
    throw new ApplicationMLPredictionError({
      code: 'ML_MODEL_VERSION_UNAVAILABLE',
      message: 'Managed Gemini decision provider lacks an apiKey secret environment binding.',
      retryable: false,
    });
  }
  const apiKeySecret = record(configured.apiKeySecret)
    ? configured.apiKeySecret as unknown as GeminiDecisionSecretReference
    : undefined;
  if (!apiKeySecret) {
    throw new ApplicationMLPredictionError({
      code: 'ML_MODEL_VERSION_UNAVAILABLE',
      message: 'Managed Gemini decision provider lacks apiKeySecret metadata.',
      retryable: false,
    });
  }
  return geminiDecisionProvider({
    baseUrl: String(configured.baseUrl),
    model: String(configured.model),
    artifact: configured.artifact as ApplicationMLArtifact,
    provider: String(configured.provider),
    providerVersion: String(configured.providerVersion),
    locality: configured.locality as 'local' | 'cluster' | 'remote',
    maximumOptions: Number(configured.maximumOptions),
    maximumRequestBytes: Number(configured.maximumRequestBytes),
    apiKeySecret,
    apiKey: () => {
      const value = environment[apiKeyEnv];
      if (typeof value !== 'string' || !value.trim()) {
        throw new ApplicationMLPredictionError({
          code: 'ML_PROVIDER_FAILED',
          message: 'Gemini decision API key secret is missing from the runtime environment.',
          retryable: false,
        });
      }
      return value;
    },
  });
}
