import type {
  BrowserCdpSession,
  BrowserEgressProvider,
  BrowserEngineProvider,
  BrowserNetworkExchange,
} from '@archimancy/browser';
import type { JsonObject } from '@archimancy/core';
import type { ApplicationResearchEvidenceProvider } from '@archimancy/research';
import type {
  ApplicationAICredentialSource,
  ApplicationIdentityTokenSource,
  WorkloadIdentityFederationCredentialConfig,
} from '@archimancy/runtime-ai';
import type { ApplicationAwsIdentityTokenSourceOptions } from '@archimancy/runtime-aws';
import type { ApplicationWebSearchProvider } from '@archimancy/web-search';
import type { Models } from '@earendil-works/pi-ai';
import type { SubmissionId } from '@earendil-works/pi-durable';
import type { PiTool } from '@rivet-dev/pi';

export type PiWorkbenchModelUsePolicy = 'allowed' | 'forbidden';

export interface PiWorkbenchBudget {
  readonly maxTurns?: number;
  readonly maxInputTokens?: number;
  readonly maxOutputTokens?: number;
  readonly maxTotalTokens?: number;
  readonly maxCostMicrounits?: number;
  readonly maxDurationMs?: number;
}

export interface PiWorkbenchPolicy {
  /** When `forbidden`, every model call is refused before any token exchange or provider call. */
  readonly modelUse: PiWorkbenchModelUsePolicy;
  /** Exact canonical origins (`https://host[:port]`) tools are permitted to access. */
  readonly allowedOrigins: readonly string[];
  readonly budget?: PiWorkbenchBudget;
  /** Require robots.txt allow check before browser inspection. Defaults to `true`. */
  readonly requireRobotsTxt?: boolean;
  /** Logical principal scope attached to research evidence and usage settlements. */
  readonly principalScope?: string;
}

export interface PiWorkbenchUsageSettlement {
  readonly idempotencyKey: string;
  readonly runId: string;
  readonly turnIndex: number;
  readonly principalScope: string;
  readonly provider: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costMicrounits: number;
  readonly canonicalRequestHash: string;
  readonly settledAt: string;
}

export interface PiWorkbenchUsageSettlementResult {
  readonly settled: boolean;
  readonly duplicate: boolean;
  readonly record: PiWorkbenchUsageSettlement;
}

export interface PiWorkbenchUsageLedger {
  settle(record: PiWorkbenchUsageSettlement): Promise<PiWorkbenchUsageSettlementResult>;
  list?(runId?: string): Promise<readonly PiWorkbenchUsageSettlement[]>;
}

export interface PiWorkbenchFederationConfig {
  /** Provider ID in Pi's model registry. Defaults to `'anthropic'`. */
  readonly providerId?: string;
  /** Must resolve strictly to `https://api.anthropic.com` (or `/v1/*`). Defaults to `'https://api.anthropic.com'`. */
  readonly anthropicBaseUrl?: string;
  /** Pre-constructed credential source (for tests or non-AWS federation). */
  readonly credentialSource?: ApplicationAICredentialSource;
  /** Workload identity federation configuration exchanged via RFC 7523 jwt-bearer. */
  readonly federation?: WorkloadIdentityFederationCredentialConfig;
  /** Optional custom identity token source; defaults to `awsStsIdentityTokenSource(awsSts)`. */
  readonly identityToken?: ApplicationIdentityTokenSource;
  /** Options forwarded to `awsStsIdentityTokenSource` when `identityToken` is omitted. */
  readonly awsSts?: ApplicationAwsIdentityTokenSourceOptions;
  /** Environment inspected for forbidden static keys such as `ANTHROPIC_API_KEY`. Defaults to `process.env`. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Optional fetch implementation for the federation exchange (used in deterministic tests). */
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Default OAuth validity window in ms when adapting bearer credentials to Pi. Defaults to `600_000`. */
  readonly tokenLifetimeMs?: number;
}

export type PiWorkbenchBrowserBlockReason =
  | 'origin_not_allowed'
  | 'robots_disallowed'
  | 'http_401'
  | 'http_403'
  | 'http_429'
  | 'captcha_detected';

export interface PiWorkbenchBrowserInspectionInput {
  readonly url: string;
  readonly mode: 'dom' | 'layout';
  readonly recordNetwork: boolean;
  readonly maxBodyBytes: number;
  readonly userAgent: string;
  readonly signal?: AbortSignal;
}

export interface PiWorkbenchBrowserPageObservation {
  readonly canonicalUrl: string;
  readonly httpStatus: number;
  readonly title?: string;
  readonly text: string;
  readonly html?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly networkExchanges?: readonly BrowserNetworkExchange[];
  readonly observedAt?: string;
}

export interface PiWorkbenchBrowserInspector {
  readonly kind: string;
  inspect(input: PiWorkbenchBrowserInspectionInput): Promise<PiWorkbenchBrowserPageObservation>;
}

export interface PiWorkbenchMoliEngineConfig {
  readonly executable: string;
  readonly version: string;
  readonly artifactDigest: `sha256:${string}`;
  readonly optionalResources?: boolean;
  readonly egress?: BrowserEgressProvider;
  readonly createCdpSession: (input: {
    readonly engine: BrowserEngineProvider;
    readonly egress: BrowserEgressProvider;
    readonly url: string;
    readonly mode: 'dom' | 'layout';
    readonly userAgent: string;
    readonly signal?: AbortSignal;
  }) => Promise<{
    readonly session: BrowserCdpSession;
    readonly navigate: () => Promise<Omit<PiWorkbenchBrowserPageObservation, 'networkExchanges'>>;
    readonly close: () => Promise<void>;
  }>;
}

export interface PiWorkbenchRobotsPolicy {
  check(input: {
    readonly url: string;
    readonly userAgent: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly allowed: boolean; readonly reason?: string }>;
}

export interface PiWorkbenchBrowserInspectOptions {
  readonly inspector?: PiWorkbenchBrowserInspector;
  readonly moli?: PiWorkbenchMoliEngineConfig;
  readonly robots?: PiWorkbenchRobotsPolicy;
  readonly fetchRobots?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly evidence?: ApplicationResearchEvidenceProvider;
  readonly principalScope?: string;
  readonly userAgent?: string;
  readonly now?: () => number;
}

export interface PiWorkbenchWebSearchOptions {
  readonly provider: ApplicationWebSearchProvider;
  readonly evidence?: ApplicationResearchEvidenceProvider;
  readonly principalScope?: string;
  readonly now?: () => number;
}

export interface PiWorkbenchRunRequest {
  readonly runId: string;
  readonly prompt: string;
  readonly requestId?: string;
  readonly modelUse?: PiWorkbenchModelUsePolicy;
  readonly allowedOrigins?: readonly string[];
  readonly budget?: PiWorkbenchBudget;
  readonly principalScope?: string;
}

export interface PiWorkbenchRunSummary {
  readonly runId: string;
  readonly status: 'running' | 'completed' | 'refused' | 'failed' | 'cancelled';
  readonly submissionId?: number;
  readonly text?: string;
  readonly reason?: string;
  readonly refusalCode?: string;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costMicrounits: number;
  readonly evidenceIds: readonly string[];
  readonly metadata: JsonObject;
}

export interface PiWorkbenchStoredRun {
  runId: string;
  status: 'running' | 'completed' | 'refused' | 'failed' | 'cancelled';
  submissionId?: SubmissionId;
  text?: string;
  reason?: string;
  refusalCode?: string;
  startedAtMs: number;
  nextTurnIndex: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costMicrounits: number;
  evidenceIds: string[];
  policy: {
    modelUse: PiWorkbenchModelUsePolicy;
    allowedOrigins: string[];
    budget?: PiWorkbenchBudget;
    requireRobotsTxt?: boolean;
    principalScope?: string;
  };
}

export interface PiWorkbenchActorState {
  activeRunId?: string;
  runs: Record<string, PiWorkbenchStoredRun>;
}

export interface PiWorkbenchToolActorContext {
  readonly actorId: string;
  readonly state: PiWorkbenchActorState;
}

export interface PiWorkbenchExtraToolContext {
  readonly getRunPolicy: (c: PiWorkbenchToolActorContext) => {
    readonly runId: string;
    readonly policy: PiWorkbenchPolicy;
    readonly recordEvidenceIds: (ids: readonly string[]) => void;
  };
  readonly onCommitted?: (event: {
    readonly runId: string;
    readonly callId: string;
    readonly toolName: string;
  }) => void | Promise<void>;
}

export type PiWorkbenchExtraTool = PiTool<PiWorkbenchToolActorContext>;
export type PiWorkbenchExtraToolsMap = Readonly<Record<string, PiWorkbenchExtraTool>>;
export type PiWorkbenchExtraToolsOption =
  | PiWorkbenchExtraToolsMap
  | ((context: PiWorkbenchExtraToolContext) => PiWorkbenchExtraToolsMap);

export interface PiWorkbenchActorOptions {
  /** Model reference in `provider/modelId` form (e.g., `anthropic/claude-sonnet-4-5`). */
  readonly model: string;
  readonly scopedModels?: readonly string[];
  readonly policy: PiWorkbenchPolicy;
  readonly federation: PiWorkbenchFederationConfig;
  /** Optional explicit Pi `Models` collection (wrapped with federation + policy guard). */
  readonly models?: Models;
  readonly webSearch?: PiWorkbenchWebSearchOptions;
  readonly browser?: PiWorkbenchBrowserInspectOptions;
  /**
   * Optional host-supplied Pi tools registered alongside built-in `web_search` and
   * `browser_inspect` extensions. Reserved built-in names cannot be overridden.
   */
  readonly extraTools?: PiWorkbenchExtraToolsOption;
  readonly usage?: PiWorkbenchUsageLedger;
  readonly now?: () => number;
  readonly sleepTimeoutMs?: number;
  /**
   * Maximum graceful sleep/shutdown drain window in milliseconds. Defaults to
   * 15_000 ms so Pi finishes draining and closing its durable harness well
   * within Rivet Engine's 30_000 ms actor stop threshold.
   */
  readonly sleepGracePeriodMs?: number;
  /** Optional hook invoked after a tool commits its memoized output (useful for deterministic durability tests). */
  readonly onToolCommitted?: (event: {
    readonly runId: string;
    readonly callId: string;
    readonly toolName: string;
  }) => void | Promise<void>;
}
