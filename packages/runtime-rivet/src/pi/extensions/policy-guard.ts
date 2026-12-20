import { applicationProviderCallPlanHashV1 } from '@archimancy/usage';
import type {
  AnyModel,
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  AuthResult,
  Context,
  Model,
  Models,
  ModelsApiStreamOptions,
  ModelsSimpleStreamOptions,
  Usage,
} from '@earendil-works/pi-ai';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type {
  PiWorkbenchBudget,
  PiWorkbenchPolicy,
  PiWorkbenchUsageLedger,
  PiWorkbenchUsageSettlement,
  PiWorkbenchUsageSettlementResult,
} from '../types.js';

export type PiWorkbenchPolicyRefusalCode =
  | 'model_use_forbidden'
  | 'origin_not_allowed'
  | 'turn_limit_exceeded'
  | 'token_limit_exceeded'
  | 'cost_limit_exceeded'
  | 'duration_limit_exceeded';

export class PiWorkbenchPolicyRefusalError extends Error {
  constructor(
    readonly code: PiWorkbenchPolicyRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'PiWorkbenchPolicyRefusalError';
  }
}

export interface PiWorkbenchCallGuardInput {
  readonly runId: string;
  readonly turnIndex: number;
  readonly startedAtMs: number;
  readonly nowMs: number;
  readonly policy: PiWorkbenchPolicy;
  readonly usageSoFar: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly costMicrounits: number;
  };
}

export interface PiWorkbenchSettleInput {
  readonly runId: string;
  readonly turnIndex: number;
  readonly principalScope: string;
  readonly provider: string;
  readonly modelId: string;
  readonly usage: Usage;
  readonly settledAt: string;
}

export interface PiWorkbenchRunPolicyState {
  readonly runId: string;
  readonly policy: PiWorkbenchPolicy;
  readonly startedAtMs: number;
  nextTurnIndex: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costMicrounits: number;
  refusal?: { readonly code: PiWorkbenchPolicyRefusalCode; readonly message: string };
}

/**
 * Normalizes a list of allowed origins (`https://host[:port]` or `http://*.test[:port]`)
 * into canonical origin strings. Rejects invalid URLs or embedded credentials.
 */
export function normalizeAllowedOrigins(origins: readonly string[]): readonly string[] {
  const normalized = new Set<string>();
  for (const raw of origins) {
    const parsed = parseHttpUrl(raw, 'Allowed origin');
    if (parsed.origin !== raw.replace(/\/+$/u, '')) {
      throw new Error(`Allowed origin ${JSON.stringify(raw)} must be an origin without path, query, or hash.`);
    }
    normalized.add(parsed.origin);
  }
  return Object.freeze([...normalized]);
}

/** Checks whether a target URL's canonical origin is in the allowed origin set. */
export function isOriginAllowed(
  urlValue: string,
  allowedOrigins: readonly string[],
): boolean {
  let parsed: URL;
  try {
    parsed = parseHttpUrl(urlValue, 'Target URL');
  } catch {
    return false;
  }
  const allowed = new Set(allowedOrigins.map((entry) => entry.replace(/\/+$/u, '')));
  return allowed.has(parsed.origin);
}

/** Fails closed with `PiWorkbenchPolicyRefusalError('origin_not_allowed')` when a URL is outside the allowlist. */
export function assertOriginAllowed(
  urlValue: string,
  allowedOrigins: readonly string[],
): URL {
  const parsed = parseHttpUrl(urlValue, 'Target URL');
  const allowed = new Set(allowedOrigins.map((entry) => entry.replace(/\/+$/u, '')));
  if (!allowed.has(parsed.origin)) {
    throw new PiWorkbenchPolicyRefusalError(
      'origin_not_allowed',
      `Target origin ${parsed.origin} is not permitted by the workbench origin allowlist.`,
    );
  }
  return parsed;
}

/**
 * Evaluates all pre-call policy and budget gates before any model token exchange or
 * inference request is dispatched.
 */
export function evaluatePolicyBeforeCall(input: PiWorkbenchCallGuardInput): void {
  if (input.policy.modelUse === 'forbidden') {
    throw new PiWorkbenchPolicyRefusalError(
      'model_use_forbidden',
      'Model invocation refused: policy sets modelUse to forbidden.',
    );
  }
  const budget: PiWorkbenchBudget | undefined = input.policy.budget;
  if (!budget) return;

  if (budget.maxTurns !== undefined && input.turnIndex > budget.maxTurns) {
    throw new PiWorkbenchPolicyRefusalError(
      'turn_limit_exceeded',
      `Turn ${input.turnIndex} exceeds workbench maxTurns ceiling (${budget.maxTurns}).`,
    );
  }
  if (budget.maxInputTokens !== undefined && input.usageSoFar.inputTokens >= budget.maxInputTokens) {
    throw new PiWorkbenchPolicyRefusalError(
      'token_limit_exceeded',
      `Input token usage (${input.usageSoFar.inputTokens}) reached maxInputTokens (${budget.maxInputTokens}).`,
    );
  }
  if (budget.maxOutputTokens !== undefined && input.usageSoFar.outputTokens >= budget.maxOutputTokens) {
    throw new PiWorkbenchPolicyRefusalError(
      'token_limit_exceeded',
      `Output token usage (${input.usageSoFar.outputTokens}) reached maxOutputTokens (${budget.maxOutputTokens}).`,
    );
  }
  if (budget.maxTotalTokens !== undefined && input.usageSoFar.totalTokens >= budget.maxTotalTokens) {
    throw new PiWorkbenchPolicyRefusalError(
      'token_limit_exceeded',
      `Total token usage (${input.usageSoFar.totalTokens}) reached maxTotalTokens (${budget.maxTotalTokens}).`,
    );
  }
  if (budget.maxCostMicrounits !== undefined && input.usageSoFar.costMicrounits >= budget.maxCostMicrounits) {
    throw new PiWorkbenchPolicyRefusalError(
      'cost_limit_exceeded',
      `Cost (${input.usageSoFar.costMicrounits} microunits) reached maxCostMicrounits (${budget.maxCostMicrounits}).`,
    );
  }
  if (budget.maxDurationMs !== undefined && input.nowMs - input.startedAtMs >= budget.maxDurationMs) {
    throw new PiWorkbenchPolicyRefusalError(
      'duration_limit_exceeded',
      `Run duration (${input.nowMs - input.startedAtMs}ms) exceeded maxDurationMs (${budget.maxDurationMs}ms).`,
    );
  }
}

/**
 * Creates a deterministic in-memory idempotent usage ledger keyed by `(runId, turnIndex)`.
 * Replayed settlements with identical `(runId, turnIndex)` return `{ duplicate: true }` without double-counting.
 */
export function createInMemoryWorkbenchUsageLedger(): PiWorkbenchUsageLedger {
  const byKey = new Map<string, PiWorkbenchUsageSettlement>();
  return {
    async settle(record): Promise<PiWorkbenchUsageSettlementResult> {
      const existing = byKey.get(record.idempotencyKey);
      if (existing) {
        return Object.freeze({ settled: true, duplicate: true, record: existing });
      }
      const frozen = Object.freeze({ ...record });
      byKey.set(frozen.idempotencyKey, frozen);
      return Object.freeze({ settled: true, duplicate: false, record: frozen });
    },
    async list(runId?: string): Promise<readonly PiWorkbenchUsageSettlement[]> {
      const all = [...byKey.values()];
      return Object.freeze(runId === undefined ? all : all.filter((entry) => entry.runId === runId));
    },
  };
}

export interface PolicyGuardExtension {
  readonly usageLedger: PiWorkbenchUsageLedger;
  beforeCall(state: PiWorkbenchRunPolicyState): void;
  onSettle(
    state: PiWorkbenchRunPolicyState,
    input: Omit<PiWorkbenchSettleInput, 'principalScope' | 'settledAt'>,
  ): Promise<PiWorkbenchUsageSettlementResult>;
  wrapModels(models: Models, getRunState: () => PiWorkbenchRunPolicyState): Models;
}

/**
 * Policy guard extension enforcing:
 * - `beforeCall`: `modelUse: 'forbidden'` refusal (0 tokens / 0 calls), origin allowlist, and turn/token/cost/time ceilings.
 * - `onSettle`: idempotent `@archimancy/usage`-hashed settlement keyed by `(runId, turnIndex)`.
 */
export function createPolicyGuardExtension(options: {
  readonly usage?: PiWorkbenchUsageLedger;
  readonly now?: () => number;
} = {}): PolicyGuardExtension {
  const usageLedger = options.usage ?? createInMemoryWorkbenchUsageLedger();
  const now = options.now ?? Date.now;

  const beforeCall = (state: PiWorkbenchRunPolicyState): void => {
    try {
      evaluatePolicyBeforeCall({
        runId: state.runId,
        turnIndex: state.nextTurnIndex,
        startedAtMs: state.startedAtMs,
        nowMs: now(),
        policy: state.policy,
        usageSoFar: {
          inputTokens: state.inputTokens,
          outputTokens: state.outputTokens,
          totalTokens: state.totalTokens,
          costMicrounits: state.costMicrounits,
        },
      });
    } catch (error) {
      if (error instanceof PiWorkbenchPolicyRefusalError) {
        state.refusal = { code: error.code, message: error.message };
      }
      throw error;
    }
  };

  const onSettle = async (
    state: PiWorkbenchRunPolicyState,
    input: Omit<PiWorkbenchSettleInput, 'principalScope' | 'settledAt'>,
  ): Promise<PiWorkbenchUsageSettlementResult> => {
    const settledAt = new Date(now()).toISOString();
    const principalScope = state.policy.principalScope ?? 'workbench';
    const idempotencyKey = `${input.runId}:turn:${input.turnIndex}`;
    const inputTokens = nonNegativeInteger(input.usage.input);
    const outputTokens = nonNegativeInteger(input.usage.output);
    const totalTokens = nonNegativeInteger(
      input.usage.totalTokens || inputTokens + outputTokens,
    );
    const costMicrounits = nonNegativeInteger(Math.round((input.usage.cost.total ?? 0) * 1_000_000));
    const canonicalRequestHash = applicationProviderCallPlanHashV1({
      operationRef: `pi.workbench:${principalScope}:turn:${input.turnIndex}`,
      provider: input.provider,
      capability: input.modelId,
      reservationRef: idempotencyKey,
    });
    const record: PiWorkbenchUsageSettlement = Object.freeze({
      idempotencyKey,
      runId: input.runId,
      turnIndex: input.turnIndex,
      principalScope,
      provider: input.provider,
      modelId: input.modelId,
      inputTokens,
      outputTokens,
      totalTokens,
      costMicrounits,
      canonicalRequestHash,
      settledAt,
    });
    const result = await usageLedger.settle(record);
    if (!result.duplicate) {
      state.inputTokens += inputTokens;
      state.outputTokens += outputTokens;
      state.totalTokens += totalTokens;
      state.costMicrounits += costMicrounits;
    }
    return result;
  };

  const wrapModels = (
    models: Models,
    getRunState: () => PiWorkbenchRunPolicyState,
  ): Models => {
    const guardedStream = (
      model: Model<Api>,
      invoke: () => AssistantMessageEventStream,
    ): AssistantMessageEventStream => {
      const state = getRunState();
      try {
        beforeCall(state);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const refused = policyRefusalAssistantMessage(model, message, now());
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'error', reason: 'error', error: refused });
        stream.end(refused);
        return stream;
      }
      const turnIndex = state.nextTurnIndex;
      state.nextTurnIndex += 1;

      const wrapped = createAssistantMessageEventStream();
      void (async () => {
        try {
          const inner = invoke();
          for await (const event of inner) {
            wrapped.push(event);
          }
          const finalMessage = await inner.result();
          if (finalMessage.stopReason !== 'error' && finalMessage.stopReason !== 'aborted') {
            await onSettle(state, {
              runId: state.runId,
              turnIndex,
              provider: model.provider,
              modelId: model.id,
              usage: finalMessage.usage,
            });
          }
          wrapped.end(finalMessage);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const failed = policyRefusalAssistantMessage(model, message, now());
          wrapped.push({ type: 'error', reason: 'error', error: failed });
          wrapped.end(failed);
        }
      })();
      return wrapped;
    };

    const guardedComplete = async (
      model: Model<Api>,
      invoke: () => Promise<AssistantMessage>,
    ): Promise<AssistantMessage> => {
      const state = getRunState();
      beforeCall(state);
      const turnIndex = state.nextTurnIndex;
      state.nextTurnIndex += 1;
      const response = await invoke();
      if (response.stopReason !== 'error' && response.stopReason !== 'aborted') {
        await onSettle(state, {
          runId: state.runId,
          turnIndex,
          provider: model.provider,
          modelId: model.id,
          usage: response.usage,
        });
      }
      return response;
    };

    function getAuth(
      providerId: string,
      overrides?: Parameters<Models['getAuth']>[1],
    ): Promise<AuthResult | undefined>;
    function getAuth(
      model: AnyModel,
      overrides?: Parameters<Models['getAuth']>[1],
    ): Promise<AuthResult | undefined>;
    function getAuth(
      target: string | AnyModel,
      overrides?: Parameters<Models['getAuth']>[1],
    ): Promise<AuthResult | undefined> {
      if (typeof target === 'string') return models.getAuth(target, overrides);
      return models.getAuth(target, overrides);
    }

    return {
      getProviders: () => models.getProviders(),
      getProvider: (id) => models.getProvider(id),
      getModels: (provider) => models.getModels(provider),
      getModel: (provider, id) => models.getModel(provider, id),
      getModelsOfType: (type, provider) => models.getModelsOfType(type, provider),
      getModelOfType: (type, provider, id) => models.getModelOfType(type, provider, id),
      getAllModels: (provider) => models.getAllModels(provider),
      refresh: (refreshOptions) => models.refresh(refreshOptions),
      checkAuth: (providerId, authOptions) => models.checkAuth(providerId, authOptions),
      getAvailable: (providerId, authOptions) => models.getAvailable(providerId, authOptions),
      getAvailableOfType: (type, providerId, authOptions) => models.getAvailableOfType(type, providerId, authOptions),
      getAllAvailable: (providerId, authOptions) => models.getAllAvailable(providerId, authOptions),
      getAuth,
      login: (providerId, type, interaction, loginOptions) => models.login(providerId, type, interaction, loginOptions),
      logout: (providerId, authOptions) => models.logout(providerId, authOptions),
      stream<TApi extends Api>(
        model: Model<TApi>,
        context: Context,
        streamOptions?: ModelsApiStreamOptions<TApi>,
      ): AssistantMessageEventStream {
        return guardedStream(model, () => models.stream(model, context, streamOptions));
      },
      complete<TApi extends Api>(
        model: Model<TApi>,
        context: Context,
        streamOptions?: ModelsApiStreamOptions<TApi>,
      ): Promise<AssistantMessage> {
        return guardedComplete(model, () => models.complete(model, context, streamOptions));
      },
      streamSimple(
        model: Model<Api>,
        context: Context,
        streamOptions?: ModelsSimpleStreamOptions,
      ): AssistantMessageEventStream {
        return guardedStream(model, () => models.streamSimple(model, context, streamOptions));
      },
      completeSimple(
        model: Model<Api>,
        context: Context,
        streamOptions?: ModelsSimpleStreamOptions,
      ): Promise<AssistantMessage> {
        return guardedComplete(model, () => models.completeSimple(model, context, streamOptions));
      },
      streamDeferred: (model, handle, deferredOptions) => models.streamDeferred(model, handle, deferredOptions),
      fetchDeferred: (model, handle, deferredOptions) => models.fetchDeferred(model, handle, deferredOptions),
      cancelDeferred: (model, handle, deferredOptions) => models.cancelDeferred(model, handle, deferredOptions),
      generateImages: (model, context, imageOptions) => models.generateImages(model, context, imageOptions),
      classify: (model, context, classifyOptions) => models.classify(model, context, classifyOptions),
    };
  };

  return Object.freeze({
    usageLedger,
    beforeCall,
    onSettle,
    wrapModels,
  });
}

function parseHttpUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} ${JSON.stringify(raw)} must be an absolute HTTP or HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} ${JSON.stringify(raw)} must use HTTP or HTTPS.`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`${label} must not contain embedded credentials.`);
  }
  return parsed;
}

function nonNegativeInteger(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.trunc(value);
}

function policyRefusalAssistantMessage(
  model: Model<Api>,
  errorMessage: string,
  timestamp: number,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage,
    timestamp,
  };
}
