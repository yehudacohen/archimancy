import { createHash } from 'node:crypto';
import {
  type BrowserNetworkExchange,
  browserNetworkSensitiveHeaders,
  recordBrowserNetwork,
} from '@archimancy/browser';
import {
  createLocalBrowserPublicEgress,
  localMoliBrowserEngine,
} from '@archimancy/browser-process';
import type { Context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable';
import type { PiTool } from '@rivet-dev/pi';
import type {
  PiWorkbenchBrowserBlockReason,
  PiWorkbenchBrowserInspectionInput,
  PiWorkbenchBrowserInspectOptions,
  PiWorkbenchBrowserInspector,
  PiWorkbenchBrowserPageObservation,
  PiWorkbenchMoliEngineConfig,
  PiWorkbenchPolicy,
  PiWorkbenchRobotsPolicy,
} from '../types.js';
import { isOriginAllowed } from './policy-guard.js';

export const browserInspectToolName = 'browser_inspect' as const;

const defaultBrowserUserAgent = 'ArchimancyPiWorkbench/1.0';
const defaultMaxBodyBytes = 65_536;
const maximumMaxBodyBytes = 262_144;
const redactedHeaderValue = '[redacted]';

const sensitiveHeaderSet = new Set(
  browserNetworkSensitiveHeaders.map((name) => name.toLowerCase()),
);

const captchaPatterns: readonly RegExp[] = [
  /g-recaptcha/iu,
  /h-captcha/iu,
  /cf-turnstile/iu,
  /challenges\.cloudflare\.com/iu,
  /altcha-widget/iu,
  /verify you are human/iu,
  /attention required!\s*\|\s*cloudflare/iu,
  /captcha-delivery/iu,
  /px-captcha/iu,
];

export const browserInspectToolParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['url'],
  properties: {
    url: { type: 'string', minLength: 1, maxLength: 2_048 },
    mode: { type: 'string', enum: ['dom', 'layout'] },
    recordNetwork: { type: 'boolean' },
    maxBodyBytes: { type: 'integer', minimum: 1_024, maximum: maximumMaxBodyBytes },
  },
} as const;

export type BrowserInspectToolOutput =
  | {
      readonly status: 'ok';
      readonly url: string;
      readonly canonicalUrl: string;
      readonly httpStatus: number;
      readonly title?: string;
      readonly text: string;
      readonly contentDigest: `sha256:${string}`;
      readonly observedAt: string;
      readonly networkExchanges: readonly BrowserNetworkExchange[];
      readonly evidenceId?: string;
    }
  | {
      readonly status: 'blocked';
      readonly url: string;
      readonly reason: PiWorkbenchBrowserBlockReason;
      readonly httpStatus?: number;
      readonly message: string;
      readonly observedAt: string;
    };

export interface CreateBrowserInspectToolContext<TActorContext> {
  readonly options: PiWorkbenchBrowserInspectOptions;
  readonly getRunPolicy: (c: TActorContext) => {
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

/**
 * Creates a Moli-backed browser inspector composing `@archimancy/browser-process`'s
 * `localMoliBrowserEngine` + `createLocalBrowserPublicEgress({ ports: [443] })`
 * and `@archimancy/browser`'s `recordBrowserNetwork` (which strips `browserNetworkSensitiveHeaders`).
 */
export function createMoliBrowserInspector(
  config: PiWorkbenchMoliEngineConfig,
): PiWorkbenchBrowserInspector {
  const engine = localMoliBrowserEngine(
    {
      executable: config.executable,
      version: config.version,
      artifactDigest: config.artifactDigest,
    },
    { optionalResources: config.optionalResources ?? false },
  );
  const egress = config.egress ?? createLocalBrowserPublicEgress({ ports: [443] });

  return {
    kind: 'moli',
    async inspect(input: PiWorkbenchBrowserInspectionInput): Promise<PiWorkbenchBrowserPageObservation> {
      const handle = await config.createCdpSession({
        engine,
        egress,
        url: input.url,
        mode: input.mode,
        userAgent: input.userAgent,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      try {
        const recorder = input.recordNetwork
          ? await recordBrowserNetwork(handle.session, {
              maximumBodyBytes: input.maxBodyBytes,
            })
          : undefined;
        const observation = await handle.navigate();
        const recording = recorder ? await recorder.stop() : undefined;
        return {
          ...observation,
          ...(recording ? { networkExchanges: recording.exchanges } : {}),
        };
      } finally {
        await handle.close();
      }
    },
  };
}

/**
 * Evaluates a robots.txt document according to RFC 9309 longest-match precedence for
 * the requested user agent (falling back to `*`).
 */
export function evaluateRobotsTxt(
  robotsText: string,
  pathnameWithSearch: string,
  userAgent: string,
): boolean {
  const targetAgent = userAgent.split('/')[0]?.trim().toLowerCase() ?? '*';
  const lines = robotsText.split(/\r?\n/u);
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; pattern: string }> }> = [];
  let current: { agents: string[]; rules: Array<{ allow: boolean; pattern: string }> } | undefined;
  let sawRuleInCurrent = false;

  for (const rawLine of lines) {
    const commentIndex = rawLine.indexOf('#');
    const line = (commentIndex >= 0 ? rawLine.slice(0, commentIndex) : rawLine).trim();
    if (!line) continue;
    const colonIndex = line.indexOf(':');
    if (colonIndex <= 0) continue;
    const directive = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (directive === 'user-agent') {
      if (!current || sawRuleInCurrent) {
        current = { agents: [], rules: [] };
        groups.push(current);
        sawRuleInCurrent = false;
      }
      current.agents.push(value.toLowerCase());
    } else if ((directive === 'disallow' || directive === 'allow') && current) {
      sawRuleInCurrent = true;
      if (value.length > 0) {
        current.rules.push({ allow: directive === 'allow', pattern: value });
      }
    }
  }

  const specificMatches = groups.filter((group) =>
    group.agents.some((agent) => agent !== '*' && targetAgent.startsWith(agent)),
  );
  const applicable = specificMatches.length > 0
    ? specificMatches
    : groups.filter((group) => group.agents.includes('*'));

  let bestLength = -1;
  let bestAllowed = true;
  for (const group of applicable) {
    for (const rule of group.rules) {
      if (matchesRobotsPattern(pathnameWithSearch, rule.pattern)) {
        const specificity = rule.pattern.length;
        if (specificity > bestLength || (specificity === bestLength && rule.allow)) {
          bestLength = specificity;
          bestAllowed = rule.allow;
        }
      }
    }
  }
  return bestAllowed;
}

/**
 * Detects CAPTCHA / anti-bot gates in page text, HTML, or headers so the tool fails closed
 * without ever attempting to solve or bypass challenges.
 */
export function detectCaptchaChallenge(observation: PiWorkbenchBrowserPageObservation): boolean {
  const candidates: string[] = [
    observation.title ?? '',
    observation.text,
    observation.html ?? '',
  ];
  if (observation.headers) {
    for (const [key, value] of Object.entries(observation.headers)) {
      if (key.toLowerCase() === 'cf-mitigated' && value.toLowerCase().includes('challenge')) {
        return true;
      }
    }
  }
  return candidates.some((chunk) => captchaPatterns.some((pattern) => pattern.test(chunk)));
}

/**
 * Builds the `browser_inspect` Pi tool backed by `@archimancy/browser` + `@archimancy/browser-process`.
 *
 * Security & durability invariants:
 * - Origin allowlist enforced before any network or browser launch.
 * - `robots.txt` enforced before page inspection (fail-closed when `requireRobotsTxt !== false`).
 * - Terminal fail-closed observation on `401`, `403`, `429`, or CAPTCHA detection with zero bypass.
 * - Sensitive headers (`browserNetworkSensitiveHeaders`) stripped from all recorded network exchanges.
 * - Digest-only provenance committed to `ResearchEvidence`.
 * - Memoized via `api.memo(...)` so actor sleep/restart never duplicates browser inspection or evidence writes.
 */
export function createBrowserInspectPiTool<TActorContext>(
  context: CreateBrowserInspectToolContext<TActorContext>,
): PiTool<TActorContext, typeof browserInspectToolParameters> {
  const inspector = resolveBrowserInspector(context.options);
  const robotsPolicy = resolveRobotsPolicy(context.options);
  const userAgent = context.options.userAgent ?? defaultBrowserUserAgent;
  const now = context.options.now ?? Date.now;

  return {
    description:
      'Inspect an allowlisted public web page via the Archimancy Moli browser engine with '
      + 'robots.txt checks, redacted network recording, ResearchEvidence provenance, and fail-closed '
      + 'blocking on 401/403/429 or CAPTCHA challenges.',
    parameters: browserInspectToolParameters,
    replay: 'safe',
    async execute(
      c: TActorContext,
      rawArgs: unknown,
      api: ToolExecutionApi<JsonValue>,
      chordContext: Context,
    ): Promise<ToolExecutionResult<JsonValue>> {
      const args = parseBrowserInspectArgs(rawArgs);
      const runState = context.getRunPolicy(c);
      const memoKey = `browser_inspect:${api.callId}`;

      const memoized = await api.memo<JsonValue>(memoKey, chordContext);
      if (memoized !== undefined && isPlainObject(memoized)) {
        const evidenceId = typeof memoized.evidenceId === 'string' ? memoized.evidenceId : undefined;
        if (evidenceId) runState.recordEvidenceIds([evidenceId]);
        return {
          output: [{ type: 'text', text: JSON.stringify(memoized) }],
          details: memoized,
        };
      }

      const output = await executeBrowserInspect({
        inspector,
        robotsPolicy,
        evidence: context.options.evidence,
        principalScope: context.options.principalScope ?? runState.policy.principalScope ?? 'workbench',
        runId: runState.runId,
        callId: api.callId,
        policy: runState.policy,
        userAgent,
        now,
        args,
      });

      const serializable = toJsonObject(output);
      await api.memo<JsonValue>(memoKey, serializable, chordContext);
      if (output.status === 'ok' && output.evidenceId) {
        runState.recordEvidenceIds([output.evidenceId]);
      }
      await context.onCommitted?.({
        runId: runState.runId,
        callId: api.callId,
        toolName: browserInspectToolName,
      });

      return {
        output: [{ type: 'text', text: JSON.stringify(serializable) }],
        details: serializable,
      };
    },
  };
}

export async function executeBrowserInspect(input: {
  readonly inspector: PiWorkbenchBrowserInspector;
  readonly robotsPolicy: PiWorkbenchRobotsPolicy;
  readonly evidence?: PiWorkbenchBrowserInspectOptions['evidence'];
  readonly principalScope: string;
  readonly runId: string;
  readonly callId: string;
  readonly policy: PiWorkbenchPolicy;
  readonly userAgent: string;
  readonly now: () => number;
  readonly args: ParsedBrowserInspectArgs;
}): Promise<BrowserInspectToolOutput> {
  const observedAt = new Date(input.now()).toISOString();
  if (!isOriginAllowed(input.args.url, input.policy.allowedOrigins)) {
    return Object.freeze({
      status: 'blocked' as const,
      url: input.args.url,
      reason: 'origin_not_allowed' as const,
      message: `Origin for ${input.args.url} is not in the workbench allowlist.`,
      observedAt,
    });
  }

  if (input.policy.requireRobotsTxt !== false) {
    const robotsDecision = await input.robotsPolicy.check({
      url: input.args.url,
      userAgent: input.userAgent,
    });
    if (!robotsDecision.allowed) {
      return Object.freeze({
        status: 'blocked' as const,
        url: input.args.url,
        reason: 'robots_disallowed' as const,
        message: robotsDecision.reason ?? `robots.txt disallows inspection of ${input.args.url}.`,
        observedAt,
      });
    }
  }

  const observation = await input.inspector.inspect({
    url: input.args.url,
    mode: input.args.mode,
    recordNetwork: input.args.recordNetwork,
    maxBodyBytes: input.args.maxBodyBytes,
    userAgent: input.userAgent,
  });

  if (observation.httpStatus === 401 || observation.httpStatus === 403 || observation.httpStatus === 429) {
    const reason: PiWorkbenchBrowserBlockReason = observation.httpStatus === 401
      ? 'http_401'
      : observation.httpStatus === 403
        ? 'http_403'
        : 'http_429';
    return Object.freeze({
      status: 'blocked' as const,
      url: input.args.url,
      reason,
      httpStatus: observation.httpStatus,
      message: `Target returned HTTP ${observation.httpStatus}; inspection terminated fail-closed without bypass.`,
      observedAt: observation.observedAt ?? observedAt,
    });
  }

  if (detectCaptchaChallenge(observation)) {
    return Object.freeze({
      status: 'blocked' as const,
      url: input.args.url,
      reason: 'captcha_detected' as const,
      httpStatus: observation.httpStatus,
      message: 'CAPTCHA or anti-bot challenge detected; inspection terminated fail-closed without bypass.',
      observedAt: observation.observedAt ?? observedAt,
    });
  }

  const canonicalUrl = observation.canonicalUrl;
  if (!isOriginAllowed(canonicalUrl, input.policy.allowedOrigins)) {
    return Object.freeze({
      status: 'blocked' as const,
      url: input.args.url,
      reason: 'origin_not_allowed' as const,
      message: `Redirected canonical origin for ${canonicalUrl} is outside the workbench allowlist.`,
      observedAt: observation.observedAt ?? observedAt,
    });
  }

  const sanitizedExchanges = (observation.networkExchanges ?? []).map(redactNetworkExchange);
  const finalObservedAt = observation.observedAt ?? observedAt;
  const contentDigest = sha256Digest(
    JSON.stringify({
      canonicalUrl,
      httpStatus: observation.httpStatus,
      title: observation.title ?? '',
      text: observation.text,
    }),
  );

  let evidenceId: string | undefined;
  if (input.evidence) {
    const retrievalId = `${input.runId}:browser:${input.callId}`;
    const committed = await input.evidence.commit({
      principalScope: input.principalScope,
      runId: input.runId,
      queryId: retrievalId,
      retrievalId,
      canonicalUrl,
      searchReceipt: {
        kind: 'browser_inspect',
        inspector: input.inspector.kind,
        httpStatus: observation.httpStatus,
        networkExchangeCount: sanitizedExchanges.length,
      },
      retrievedAt: finalObservedAt,
      contentDigest,
      snapshotPolicy: 'digest-only',
      citations: observation.text.length > 0
        ? [{ start: 0, end: Math.min(observation.text.length, 500), quote: observation.text.slice(0, 500) }]
        : [],
      visibility: { scope: input.principalScope },
    });
    evidenceId = committed.id;
  }

  return Object.freeze({
    status: 'ok' as const,
    url: input.args.url,
    canonicalUrl,
    httpStatus: observation.httpStatus,
    ...(observation.title ? { title: observation.title } : {}),
    text: observation.text,
    contentDigest,
    observedAt: finalObservedAt,
    networkExchanges: Object.freeze(sanitizedExchanges),
    ...(evidenceId ? { evidenceId } : {}),
  });
}

function resolveBrowserInspector(options: PiWorkbenchBrowserInspectOptions): PiWorkbenchBrowserInspector {
  if (options.inspector) return options.inspector;
  if (options.moli) return createMoliBrowserInspector(options.moli);
  throw new Error('Pi workbench browser_inspect extension requires either `inspector` or `moli` configuration.');
}

function resolveRobotsPolicy(options: PiWorkbenchBrowserInspectOptions): PiWorkbenchRobotsPolicy {
  if (options.robots) return options.robots;
  const send = options.fetchRobots ?? fetch;
  return {
    async check({ url, userAgent, signal }) {
      const parsed = new URL(url);
      const robotsUrl = new URL('/robots.txt', parsed.origin);
      try {
        const response = await send(robotsUrl.toString(), {
          method: 'GET',
          headers: { 'user-agent': userAgent },
          redirect: 'error',
          ...(signal ? { signal } : {}),
        });
        if (response.status === 404) {
          await response.body?.cancel();
          return { allowed: true };
        }
        if (response.status === 401 || response.status === 403 || response.status === 429) {
          await response.body?.cancel();
          return {
            allowed: false,
            reason: `robots.txt returned HTTP ${response.status}; failing closed.`,
          };
        }
        if (!response.ok) {
          await response.body?.cancel();
          return {
            allowed: false,
            reason: `robots.txt check failed with HTTP ${response.status}; failing closed.`,
          };
        }
        const body = await response.text();
        const allowed = evaluateRobotsTxt(body, `${parsed.pathname}${parsed.search}`, userAgent);
        return allowed
          ? { allowed: true }
          : { allowed: false, reason: `robots.txt disallows ${parsed.pathname} for ${userAgent}.` };
      } catch {
        return {
          allowed: false,
          reason: 'robots.txt could not be fetched; failing closed.',
        };
      }
    },
  };
}

function matchesRobotsPattern(path: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/\*/gu, '.*');
  const anchored = pattern.endsWith('$')
    ? `^${escaped.slice(0, -2)}$`
    : `^${escaped}`;
  return new RegExp(anchored, 'u').test(path);
}

function redactNetworkExchange(exchange: BrowserNetworkExchange): BrowserNetworkExchange {
  return {
    ...exchange,
    requestHeaders: redactHeaders(exchange.requestHeaders),
    ...(exchange.responseHeaders ? { responseHeaders: redactHeaders(exchange.responseHeaders) } : {}),
  };
}

function redactHeaders(headers: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const cleaned: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    cleaned[lower] = sensitiveHeaderSet.has(lower) ? redactedHeaderValue : value;
  }
  return cleaned;
}

interface ParsedBrowserInspectArgs {
  readonly url: string;
  readonly mode: 'dom' | 'layout';
  readonly recordNetwork: boolean;
  readonly maxBodyBytes: number;
}

function parseBrowserInspectArgs(raw: unknown): ParsedBrowserInspectArgs {
  if (!isPlainObject(raw)) {
    throw new Error('browser_inspect arguments must be a JSON object.');
  }
  const url = raw.url;
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new Error('browser_inspect requires a non-empty url string.');
  }
  const mode = raw.mode === undefined ? 'dom' : raw.mode;
  if (mode !== 'dom' && mode !== 'layout') {
    throw new Error('browser_inspect mode must be dom or layout.');
  }
  const recordNetwork = raw.recordNetwork === undefined ? true : raw.recordNetwork;
  if (typeof recordNetwork !== 'boolean') {
    throw new Error('browser_inspect recordNetwork must be a boolean.');
  }
  const maxBodyBytes = raw.maxBodyBytes === undefined ? defaultMaxBodyBytes : raw.maxBodyBytes;
  if (
    typeof maxBodyBytes !== 'number'
    || !Number.isSafeInteger(maxBodyBytes)
    || maxBodyBytes < 1_024
    || maxBodyBytes > maximumMaxBodyBytes
  ) {
    throw new Error(`browser_inspect maxBodyBytes must be an integer between 1024 and ${maximumMaxBodyBytes}.`);
  }
  return {
    url: url.trim(),
    mode,
    recordNetwork,
    maxBodyBytes,
  };
}

function sha256Digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

function toJsonObject(output: BrowserInspectToolOutput): { [key: string]: JsonValue } {
  if (output.status === 'blocked') {
    return {
      status: output.status,
      url: output.url,
      reason: output.reason,
      ...(output.httpStatus !== undefined ? { httpStatus: output.httpStatus } : {}),
      message: output.message,
      observedAt: output.observedAt,
    };
  }
  return {
    status: output.status,
    url: output.url,
    canonicalUrl: output.canonicalUrl,
    httpStatus: output.httpStatus,
    ...(output.title ? { title: output.title } : {}),
    text: output.text,
    contentDigest: output.contentDigest,
    observedAt: output.observedAt,
    ...(output.evidenceId ? { evidenceId: output.evidenceId } : {}),
    networkExchanges: output.networkExchanges.map((exchange) => ({
      method: exchange.method,
      url: exchange.url,
      resourceType: exchange.resourceType,
      requestHeaders: { ...exchange.requestHeaders },
      ...(exchange.status !== undefined ? { status: exchange.status } : {}),
      ...(exchange.mediaType ? { mediaType: exchange.mediaType } : {}),
      ...(exchange.responseHeaders ? { responseHeaders: { ...exchange.responseHeaders } } : {}),
      ...(exchange.responseBody
        ? {
            responseBody: {
              text: exchange.responseBody.text,
              truncated: exchange.responseBody.truncated,
              base64: exchange.responseBody.base64,
            },
          }
        : {}),
      ...(exchange.failed ? { failed: exchange.failed } : {}),
    })),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
