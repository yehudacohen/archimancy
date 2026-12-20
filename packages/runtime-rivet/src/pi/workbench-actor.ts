import type { JsonObject } from '@archimancy/core';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Conversation, EntryId } from '@earendil-works/pi-durable';
import {
  type PiActions,
  type PiDatabaseProvider,
  type PiEvents,
  pi,
} from '@rivet-dev/pi';
import type { ActionContext, ActorDefinition } from 'rivetkit';
import {
  browserInspectToolName,
  createBrowserInspectPiTool,
} from './extensions/browser-inspect.js';
import {
  createDefaultFederatedAnthropicModels,
  createFederatedAnthropicExtension,
} from './extensions/federated-anthropic.js';
import {
  createPolicyGuardExtension,
  evaluatePolicyBeforeCall,
  isOriginAllowed,
  normalizeAllowedOrigins,
  PiWorkbenchPolicyRefusalError,
  type PiWorkbenchRunPolicyState,
} from './extensions/policy-guard.js';
import {
  createWebSearchPiTool,
  webSearchToolName,
} from './extensions/web-search.js';
import type {
  PiWorkbenchActorOptions,
  PiWorkbenchActorState,
  PiWorkbenchExtraTool,
  PiWorkbenchExtraToolsMap,
  PiWorkbenchModelUsePolicy,
  PiWorkbenchPolicy,
  PiWorkbenchRunRequest,
  PiWorkbenchRunSummary,
  PiWorkbenchStoredRun,
} from './types.js';

export type { PiWorkbenchActorState, PiWorkbenchStoredRun } from './types.js';

type WorkbenchActorContext = ActionContext<
  PiWorkbenchActorState,
  undefined,
  undefined,
  undefined,
  undefined,
  PiDatabaseProvider,
  Record<never, never>,
  Record<never, never>
>;

export type PiWorkbenchActorActions = {
  readonly workbench: {
    readonly startRun: (
      c: WorkbenchActorContext,
      request: PiWorkbenchRunRequest,
    ) => Promise<PiWorkbenchRunSummary>;
    readonly waitForRun: (
      c: WorkbenchActorContext,
      runId: string,
    ) => Promise<PiWorkbenchRunSummary>;
    readonly run: (
      c: WorkbenchActorContext,
      request: PiWorkbenchRunRequest,
    ) => Promise<PiWorkbenchRunSummary>;
    readonly status: (
      c: WorkbenchActorContext,
      runId: string,
    ) => Promise<PiWorkbenchRunSummary | undefined>;
    readonly cancel: (
      c: WorkbenchActorContext,
      runId: string,
    ) => Promise<{ readonly status: 'cancelled' | 'alreadyTerminal' }>;
    readonly inspectState: (c: WorkbenchActorContext) => Promise<{
      readonly activeRunId?: string;
      readonly runs: Readonly<Record<string, PiWorkbenchRunSummary>>;
    }>;
  };
};

export type PiWorkbenchActorDefinition = ActorDefinition<
  PiWorkbenchActorState,
  undefined,
  undefined,
  undefined,
  undefined,
  PiDatabaseProvider,
  Record<never, never> & PiEvents,
  Record<never, never>,
  PiWorkbenchActorActions & PiActions
>;

/**
 * Defines a Rivet Actor backed by `@rivet-dev/pi` + `@earendil-works/pi-durable`,
 * extending Rivet's official Pi runtime with Archimancy's 4 core workbench extensions:
 * 1. `federated-anthropic` (AWS STS -> RFC 7523 federation, hard refusal on `ANTHROPIC_API_KEY`, memory-only tokens),
 * 2. `policy-guard` (`beforeCall` `modelUse: 'forbidden'` + budgets + origin allowlist, `onSettle` idempotent usage ledger),
 * 3. `web_search` (`@archimancy/web-search` + `@archimancy/research` digest provenance + Pi Durable memo idempotency),
 * 4. `browser_inspect` (`@archimancy/browser` + `@archimancy/browser-process` Moli + `robots.txt` + fail-closed 401/403/429/CAPTCHA).
 */
export function createArchimancyPiWorkbenchActor(
  options: PiWorkbenchActorOptions,
): PiWorkbenchActorDefinition {
  validateModelRef(options.model);
  const now = options.now ?? Date.now;
  const baseAllowedOrigins = normalizeAllowedOrigins(options.policy.allowedOrigins);
  const basePolicy: PiWorkbenchPolicy = Object.freeze({
    modelUse: options.policy.modelUse,
    allowedOrigins: baseAllowedOrigins,
    ...(options.policy.budget ? { budget: options.policy.budget } : {}),
    requireRobotsTxt: options.policy.requireRobotsTxt ?? true,
    principalScope: options.policy.principalScope ?? 'workbench',
  });

  // Hard startup check: refuses immediately if ANTHROPIC_API_KEY is set or anthropicBaseUrl is non-strict.
  const federated = createFederatedAnthropicExtension(options.federation);
  const policyGuard = createPolicyGuardExtension({
    ...(options.usage ? { usage: options.usage } : {}),
    now,
  });

  // Tracks live per-actor policy state references in memory only (backed by durable c.state).
  // Never stores bearer tokens, STS assertions, or API keys.
  const livePolicyStates = new Map<string, PiWorkbenchRunPolicyState>();
  let activeActorId: string | undefined;

  const ensurePolicyStateForActor = (
    actorId: string,
    state: PiWorkbenchActorState,
  ): PiWorkbenchRunPolicyState => {
    const runId = state.activeRunId ?? `actor:${actorId}`;
    const stored = state.runs[runId];
    const existing = livePolicyStates.get(actorId);
    if (existing && existing.runId === runId && stored) {
      return existing;
    }
    const created = createLivePolicyState(
      runId,
      stored,
      basePolicy,
      now(),
    );
    livePolicyStates.set(actorId, created);
    return created;
  };

  const syncPolicyStateToDurable = (
    actorId: string,
    state: PiWorkbenchActorState,
  ): void => {
    const live = livePolicyStates.get(actorId);
    if (!live) return;
    const stored = state.runs[live.runId];
    if (!stored) return;
    stored.nextTurnIndex = live.nextTurnIndex;
    stored.inputTokens = live.inputTokens;
    stored.outputTokens = live.outputTokens;
    stored.totalTokens = live.totalTokens;
    stored.costMicrounits = live.costMicrounits;
    if (live.refusal) {
      stored.refusalCode = live.refusal.code;
      stored.reason = live.refusal.message;
    }
  };

  const getCurrentPolicyState = (): PiWorkbenchRunPolicyState => {
    if (activeActorId) {
      const bound = livePolicyStates.get(activeActorId);
      if (bound) return bound;
    }
    return {
      runId: 'unbound',
      policy: basePolicy,
      startedAtMs: now(),
      nextTurnIndex: 1,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costMicrounits: 0,
    };
  };

  const baseModels = options.models ?? createDefaultFederatedAnthropicModels({
    providerId: federated.providerId,
    anthropicBaseUrl: federated.anthropicBaseUrl,
  });
  const wrappedModels = policyGuard.wrapModels(
    federated.wrapModels(baseModels),
    getCurrentPolicyState,
  );

  const getRunPolicyForTool = (c: {
    readonly actorId: string;
    readonly state: PiWorkbenchActorState;
  }) => {
    activeActorId = c.actorId;
    const live = ensurePolicyStateForActor(c.actorId, c.state);
    const stored = c.state.runs[live.runId];
    return {
      runId: live.runId,
      policy: live.policy,
      recordEvidenceIds(ids: readonly string[]) {
        if (!stored || ids.length === 0) return;
        const existingSet = new Set(stored.evidenceIds);
        for (const id of ids) {
          if (!existingSet.has(id)) {
            existingSet.add(id);
            stored.evidenceIds.push(id);
          }
        }
      },
    };
  };

  const tools: Record<string, PiWorkbenchExtraTool> = {};
  if (options.webSearch) {
    tools[webSearchToolName] = createWebSearchPiTool({
      options: options.webSearch,
      getRunPolicy: getRunPolicyForTool,
      ...(options.onToolCommitted ? { onCommitted: options.onToolCommitted } : {}),
    });
  }
  if (options.browser) {
    tools[browserInspectToolName] = createBrowserInspectPiTool({
      options: options.browser,
      getRunPolicy: getRunPolicyForTool,
      ...(options.onToolCommitted ? { onCommitted: options.onToolCommitted } : {}),
    });
  }
  if (options.extraTools) {
    const resolvedExtraTools = typeof options.extraTools === 'function'
      ? options.extraTools({
          getRunPolicy: getRunPolicyForTool,
          ...(options.onToolCommitted ? { onCommitted: options.onToolCommitted } : {}),
        })
      : options.extraTools;
    registerExtraWorkbenchTools(tools, resolvedExtraTools);
  }

  const scopedModels = options.scopedModels
    ? [...options.scopedModels]
    : [options.model];

  const actor = pi({
    createState: (): PiWorkbenchActorState => ({
      runs: {},
    }),
    options: {
      ...(options.sleepTimeoutMs !== undefined ? { sleepTimeout: options.sleepTimeoutMs } : {}),
      sleepGracePeriod: options.sleepGracePeriodMs ?? 15_000,
    },
    model: options.model,
    scopedModels,
    models: wrappedModels,
    credentials: () => federated.piCredentialSource,
    now,
    tools,
    hooks: {
      beforeRequest(c) {
        activeActorId = c.actorId;
        ensurePolicyStateForActor(c.actorId, c.state);
        return undefined;
      },
      afterResponse(c) {
        syncPolicyStateToDurable(c.actorId, c.state);
      },
      beforeTool(c, call) {
        activeActorId = c.actorId;
        const live = ensurePolicyStateForActor(c.actorId, c.state);
        const targetUrl = typeof call.arguments.url === 'string' ? call.arguments.url : undefined;
        if (targetUrl !== undefined && !isOriginAllowed(targetUrl, live.policy.allowedOrigins)) {
          return {
            block: `Target URL ${targetUrl} is outside the workbench origin allowlist.`,
          };
        }
        return undefined;
      },
    },
    onWake(c) {
      federated.assertReady();
      activeActorId = c.actorId;
      if (c.state.activeRunId) {
        ensurePolicyStateForActor(c.actorId, c.state);
      }
    },
    onSleep(c) {
      syncPolicyStateToDurable(c.actorId, c.state);
      livePolicyStates.delete(c.actorId);
    },
    actions: {
      workbench: {
        async startRun(c, request: PiWorkbenchRunRequest): Promise<PiWorkbenchRunSummary> {
          federated.assertReady();
          validateRunRequest(request);
          activeActorId = c.actorId;

          const existing = c.state.runs[request.runId];
          if (existing) {
            return toRunSummary(existing);
          }

          const effectivePolicy = mergeRunPolicy(basePolicy, request);
          const startedAtMs = now();
          const stored: PiWorkbenchStoredRun = {
            runId: request.runId,
            status: 'running',
            startedAtMs,
            nextTurnIndex: 1,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costMicrounits: 0,
            evidenceIds: [],
            policy: {
              modelUse: effectivePolicy.modelUse,
              allowedOrigins: [...effectivePolicy.allowedOrigins],
              ...(effectivePolicy.budget ? { budget: effectivePolicy.budget } : {}),
              requireRobotsTxt: effectivePolicy.requireRobotsTxt ?? true,
              principalScope: effectivePolicy.principalScope ?? 'workbench',
            },
          };

          // Evaluate beforeCall BEFORE creating any Pi submission or calling any provider/federation.
          try {
            evaluatePolicyBeforeCall({
              runId: request.runId,
              turnIndex: 1,
              startedAtMs,
              nowMs: startedAtMs,
              policy: effectivePolicy,
              usageSoFar: {
                inputTokens: 0,
                outputTokens: 0,
                totalTokens: 0,
                costMicrounits: 0,
              },
            });
          } catch (error) {
            if (error instanceof PiWorkbenchPolicyRefusalError) {
              stored.status = 'refused';
              stored.refusalCode = error.code;
              stored.reason = error.message;
              c.state.runs[request.runId] = stored;
              return toRunSummary(stored);
            }
            throw error;
          }

          c.state.runs[request.runId] = stored;
          c.state.activeRunId = request.runId;
          livePolicyStates.set(
            c.actorId,
            createLivePolicyState(request.runId, stored, effectivePolicy, startedAtMs),
          );

          const conversation = await c.pi.root(BACKGROUND_CONTEXT);
          const submission = await conversation.submit(
            {
              type: 'input',
              content: request.prompt,
              requestId: request.requestId ?? request.runId,
            },
            BACKGROUND_CONTEXT,
          );
          stored.submissionId = submission.id;
          return toRunSummary(stored);
        },

        async waitForRun(c, runId: string): Promise<PiWorkbenchRunSummary> {
          federated.assertReady();
          activeActorId = c.actorId;
          const stored = c.state.runs[runId];
          if (!stored) {
            throw new Error(`Workbench run ${JSON.stringify(runId)} does not exist.`);
          }
          if (stored.status !== 'running' || stored.submissionId === undefined) {
            return toRunSummary(stored);
          }
          ensurePolicyStateForActor(c.actorId, c.state);
          const submission = await c.pi.submission(stored.submissionId, BACKGROUND_CONTEXT);
          if (!submission) {
            stored.status = 'failed';
            stored.reason = 'Submission record missing from Pi Durable storage.';
            return toRunSummary(stored);
          }
          const settled = await submission.wait(BACKGROUND_CONTEXT);
          syncPolicyStateToDurable(c.actorId, c.state);

          if (settled.status === 'done' && settled.type === 'input') {
            const conversation = await c.pi.root(BACKGROUND_CONTEXT);
            stored.status = 'completed';
            const answer = await readAnswerText(conversation, settled.answer);
            if (answer !== undefined) {
              stored.text = answer;
            }
          } else if (settled.status === 'unanswered') {
            if (stored.refusalCode) {
              stored.status = 'refused';
            } else if (settled.reason === 'aborted') {
              stored.status = 'cancelled';
              stored.reason = settled.reason;
            } else {
              stored.status = 'failed';
              stored.reason = settled.reason;
            }
          }
          return toRunSummary(stored);
        },

        async run(c, request: PiWorkbenchRunRequest): Promise<PiWorkbenchRunSummary> {
          federated.assertReady();
          validateRunRequest(request);
          activeActorId = c.actorId;

          let stored = c.state.runs[request.runId];
          if (!stored) {
            const effectivePolicy = mergeRunPolicy(basePolicy, request);
            const startedAtMs = now();
            stored = {
              runId: request.runId,
              status: 'running',
              startedAtMs,
              nextTurnIndex: 1,
              inputTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
              costMicrounits: 0,
              evidenceIds: [],
              policy: {
                modelUse: effectivePolicy.modelUse,
                allowedOrigins: [...effectivePolicy.allowedOrigins],
                ...(effectivePolicy.budget ? { budget: effectivePolicy.budget } : {}),
                requireRobotsTxt: effectivePolicy.requireRobotsTxt ?? true,
                principalScope: effectivePolicy.principalScope ?? 'workbench',
              },
            };

            try {
              evaluatePolicyBeforeCall({
                runId: request.runId,
                turnIndex: 1,
                startedAtMs,
                nowMs: startedAtMs,
                policy: effectivePolicy,
                usageSoFar: {
                  inputTokens: 0,
                  outputTokens: 0,
                  totalTokens: 0,
                  costMicrounits: 0,
                },
              });
            } catch (error) {
              if (error instanceof PiWorkbenchPolicyRefusalError) {
                stored.status = 'refused';
                stored.refusalCode = error.code;
                stored.reason = error.message;
                c.state.runs[request.runId] = stored;
                return toRunSummary(stored);
              }
              throw error;
            }

            c.state.runs[request.runId] = stored;
            c.state.activeRunId = request.runId;
            livePolicyStates.set(
              c.actorId,
              createLivePolicyState(request.runId, stored, effectivePolicy, startedAtMs),
            );

            const conversation = await c.pi.root(BACKGROUND_CONTEXT);
            const submission = await conversation.submit(
              {
                type: 'input',
                content: request.prompt,
                requestId: request.requestId ?? request.runId,
              },
              BACKGROUND_CONTEXT,
            );
            stored.submissionId = submission.id;
          }

          if (stored.status !== 'running' || stored.submissionId === undefined) {
            return toRunSummary(stored);
          }

          ensurePolicyStateForActor(c.actorId, c.state);
          const submission = await c.pi.submission(stored.submissionId, BACKGROUND_CONTEXT);
          if (!submission) {
            stored.status = 'failed';
            stored.reason = 'Submission record missing from Pi Durable storage.';
            return toRunSummary(stored);
          }

          const settled = await submission.wait(BACKGROUND_CONTEXT);
          syncPolicyStateToDurable(c.actorId, c.state);

          if (settled.status === 'done' && settled.type === 'input') {
            const conversation = await c.pi.root(BACKGROUND_CONTEXT);
            stored.status = 'completed';
            const answer = await readAnswerText(conversation, settled.answer);
            if (answer !== undefined) {
              stored.text = answer;
            }
          } else if (settled.status === 'unanswered') {
            if (stored.refusalCode) {
              stored.status = 'refused';
            } else if (settled.reason === 'aborted') {
              stored.status = 'cancelled';
              stored.reason = settled.reason;
            } else {
              stored.status = 'failed';
              stored.reason = settled.reason;
            }
          }
          return toRunSummary(stored);
        },

        async status(c, runId: string): Promise<PiWorkbenchRunSummary | undefined> {
          syncPolicyStateToDurable(c.actorId, c.state);
          const stored = c.state.runs[runId];
          return stored ? toRunSummary(stored) : undefined;
        },

        async cancel(c, runId: string): Promise<{ readonly status: 'cancelled' | 'alreadyTerminal' }> {
          const stored = c.state.runs[runId];
          if (!stored) {
            return { status: 'cancelled' };
          }
          if (stored.status !== 'running') {
            return { status: 'alreadyTerminal' };
          }
          if (stored.submissionId !== undefined) {
            await c.pi.abortSubmission(stored.submissionId, BACKGROUND_CONTEXT);
          }
          const conversation = await c.pi.root(BACKGROUND_CONTEXT);
          await conversation.abort(BACKGROUND_CONTEXT);
          syncPolicyStateToDurable(c.actorId, c.state);
          stored.status = 'cancelled';
          stored.reason = 'aborted';
          return { status: 'cancelled' };
        },

        async inspectState(c): Promise<{
          readonly activeRunId?: string;
          readonly runs: Readonly<Record<string, PiWorkbenchRunSummary>>;
        }> {
          syncPolicyStateToDurable(c.actorId, c.state);
          const runs: Record<string, PiWorkbenchRunSummary> = {};
          for (const [id, run] of Object.entries(c.state.runs)) {
            runs[id] = toRunSummary(run);
          }
          return {
            ...(c.state.activeRunId ? { activeRunId: c.state.activeRunId } : {}),
            runs,
          };
        },
      },
    },
  });

  return actor;
}

function createLivePolicyState(
  runId: string,
  stored: PiWorkbenchStoredRun | undefined,
  fallbackPolicy: PiWorkbenchPolicy,
  defaultStartedAtMs: number,
): PiWorkbenchRunPolicyState {
  const policy: PiWorkbenchPolicy = stored
    ? {
        modelUse: stored.policy.modelUse,
        allowedOrigins: stored.policy.allowedOrigins,
        ...(stored.policy.budget ? { budget: stored.policy.budget } : {}),
        ...(stored.policy.requireRobotsTxt !== undefined
          ? { requireRobotsTxt: stored.policy.requireRobotsTxt }
          : {}),
        ...(stored.policy.principalScope ? { principalScope: stored.policy.principalScope } : {}),
      }
    : fallbackPolicy;
  return {
    runId,
    policy,
    startedAtMs: stored?.startedAtMs ?? defaultStartedAtMs,
    nextTurnIndex: stored?.nextTurnIndex ?? 1,
    inputTokens: stored?.inputTokens ?? 0,
    outputTokens: stored?.outputTokens ?? 0,
    totalTokens: stored?.totalTokens ?? 0,
    costMicrounits: stored?.costMicrounits ?? 0,
  };
}

function mergeRunPolicy(
  base: PiWorkbenchPolicy,
  request: PiWorkbenchRunRequest,
): PiWorkbenchPolicy {
  // Per-run overrides can only tighten policy, never relax `forbidden` or widen allowedOrigins.
  const modelUse: PiWorkbenchModelUsePolicy = base.modelUse === 'forbidden'
    ? 'forbidden'
    : (request.modelUse ?? base.modelUse);

  let allowedOrigins = base.allowedOrigins;
  if (request.allowedOrigins !== undefined) {
    const requested = normalizeAllowedOrigins(request.allowedOrigins);
    const baseSet = new Set(base.allowedOrigins);
    allowedOrigins = Object.freeze(requested.filter((origin) => baseSet.has(origin)));
  }

  return Object.freeze({
    modelUse,
    allowedOrigins,
    ...(request.budget || base.budget
      ? { budget: { ...base.budget, ...request.budget } }
      : {}),
    requireRobotsTxt: base.requireRobotsTxt ?? true,
    principalScope: request.principalScope ?? base.principalScope ?? 'workbench',
  });
}

function toRunSummary(stored: PiWorkbenchStoredRun): PiWorkbenchRunSummary {
  const metadata: JsonObject = {
    modelUse: stored.policy.modelUse,
    allowedOriginCount: stored.policy.allowedOrigins.length,
    startedAtMs: stored.startedAtMs,
  };
  return Object.freeze({
    runId: stored.runId,
    status: stored.status,
    ...(stored.submissionId !== undefined ? { submissionId: Number(stored.submissionId) } : {}),
    ...(stored.text !== undefined ? { text: stored.text } : {}),
    ...(stored.reason !== undefined ? { reason: stored.reason } : {}),
    ...(stored.refusalCode !== undefined ? { refusalCode: stored.refusalCode } : {}),
    turns: Math.max(0, stored.nextTurnIndex - 1),
    inputTokens: stored.inputTokens,
    outputTokens: stored.outputTokens,
    totalTokens: stored.totalTokens,
    costMicrounits: stored.costMicrounits,
    evidenceIds: Object.freeze([...stored.evidenceIds]),
    metadata,
  });
}

async function readAnswerText(
  conversation: Conversation,
  answer: EntryId,
): Promise<string | undefined> {
  const page = await conversation.entries(
    { minEntryId: answer, maxEntryId: answer },
    1,
    undefined,
    BACKGROUND_CONTEXT,
  );
  const message = page.items[0]?.model?.[0];
  if (message?.role !== 'assistant') return undefined;
  return message.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
}

function validateModelRef(model: string): void {
  const slash = model.indexOf('/');
  if (slash <= 0 || slash === model.length - 1) {
    throw new Error(`Pi workbench model must be provider/modelId, received ${JSON.stringify(model)}.`);
  }
}

function validateRunRequest(request: PiWorkbenchRunRequest): void {
  if (typeof request.runId !== 'string' || request.runId.trim().length === 0) {
    throw new Error('Pi workbench runId must be a non-empty string.');
  }
  if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
    throw new Error('Pi workbench prompt must be a non-empty string.');
  }
}

const reservedWorkbenchToolNames = new Set<string>([
  webSearchToolName,
  browserInspectToolName,
]);

function registerExtraWorkbenchTools(
  target: Record<string, PiWorkbenchExtraTool>,
  extraTools: PiWorkbenchExtraToolsMap,
): void {
  if (!extraTools || typeof extraTools !== 'object' || Array.isArray(extraTools)) {
    throw new Error('Pi workbench extraTools must be a plain record of named PiTool definitions.');
  }
  for (const [rawName, tool] of Object.entries(extraTools)) {
    const name = rawName.trim();
    if (!name || name !== rawName) {
      throw new Error(`Pi workbench extra tool name ${JSON.stringify(rawName)} must be a non-empty trimmed string.`);
    }
    if (reservedWorkbenchToolNames.has(name)) {
      throw new Error(`Pi workbench extra tool ${JSON.stringify(name)} cannot override built-in workbench tool.`);
    }
    if (!tool || typeof tool !== 'object' || typeof tool.description !== 'string' || typeof tool.execute !== 'function') {
      throw new Error(`Pi workbench extra tool ${JSON.stringify(name)} must provide description and execute.`);
    }
    target[name] = tool;
  }
}
