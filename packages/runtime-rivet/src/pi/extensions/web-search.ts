import { createHash } from 'node:crypto';
import type { JsonObject } from '@archimancy/core';
import type { ApplicationResearchEvidenceProvider } from '@archimancy/research';
import {
  type ApplicationWebSearchProvider,
  type ApplicationWebSearchSafeSearch,
  type ApplicationWebSearchTimeRange,
  normalizeApplicationWebSearchRequest,
} from '@archimancy/web-search';
import type { Context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable';
import type { PiTool } from '@rivet-dev/pi';
import type { PiWorkbenchPolicy, PiWorkbenchWebSearchOptions } from '../types.js';
import { isOriginAllowed } from './policy-guard.js';

export const webSearchToolName = 'web_search' as const;

export const webSearchToolParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['query'],
  properties: {
    query: { type: 'string', minLength: 1, maxLength: 500 },
    limit: { type: 'integer', minimum: 1, maximum: 20 },
    safeSearch: { type: 'string', enum: ['off', 'moderate', 'strict'] },
    timeRange: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
    language: { type: 'string', minLength: 2, maxLength: 35 },
  },
} as const;

export interface WebSearchToolResultEntry {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source?: string;
  readonly publishedAt?: string;
  readonly contentDigest: `sha256:${string}`;
  readonly evidenceId?: string;
}

export interface WebSearchToolOutput {
  readonly query: string;
  readonly provider: string;
  readonly observedAt: string;
  readonly partial: boolean;
  readonly results: readonly WebSearchToolResultEntry[];
  readonly filteredOutCount: number;
  readonly evidenceIds: readonly string[];
}

export interface CreateWebSearchToolContext<TActorContext> {
  readonly options: PiWorkbenchWebSearchOptions;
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
 * Builds the `web_search` Pi tool backed by `@archimancy/web-search` (`ApplicationWebSearchProvider`,
 * e.g., `@archimancy/web-search-searxng`) with digest-only provenance committed to `@archimancy/research`
 * (`ResearchEvidence`).
 *
 * Uses Pi Durable's `api.memo(...)` so an actor sleep or restart after the search commits never
 * replays a duplicate external search or evidence write.
 */
export function createWebSearchPiTool<TActorContext>(
  context: CreateWebSearchToolContext<TActorContext>,
): PiTool<TActorContext, typeof webSearchToolParameters> {
  return {
    description:
      'Search public web sources through the configured Archimancy WebSearch provider '
      + 'with origin allowlist enforcement and ResearchEvidence digest provenance.',
    parameters: webSearchToolParameters,
    replay: 'safe',
    async execute(
      c: TActorContext,
      rawArgs: unknown,
      api: ToolExecutionApi<JsonValue>,
      chordContext: Context,
    ): Promise<ToolExecutionResult<JsonValue>> {
      const args = parseWebSearchArgs(rawArgs);
      const runState = context.getRunPolicy(c);
      const memoKey = `web_search:${api.callId}`;

      const memoized = await api.memo<JsonValue>(memoKey, chordContext);
      if (memoized !== undefined && isPlainObject(memoized)) {
        const evidenceIds = extractStringArray(memoized.evidenceIds);
        runState.recordEvidenceIds(evidenceIds);
        return {
          output: [{ type: 'text', text: JSON.stringify(memoized) }],
          details: memoized,
        };
      }

      const output = await executeWebSearch({
        provider: context.options.provider,
        ...(context.options.evidence ? { evidence: context.options.evidence } : {}),
        principalScope: context.options.principalScope ?? runState.policy.principalScope ?? 'workbench',
        runId: runState.runId,
        callId: api.callId,
        allowedOrigins: runState.policy.allowedOrigins,
        args,
      });

      const serializable = toJsonObject(output);
      await api.memo<JsonValue>(memoKey, serializable, chordContext);
      runState.recordEvidenceIds(output.evidenceIds);
      await context.onCommitted?.({
        runId: runState.runId,
        callId: api.callId,
        toolName: webSearchToolName,
      });

      return {
        output: [{ type: 'text', text: JSON.stringify(serializable) }],
        details: serializable,
      };
    },
  };
}

export async function executeWebSearch(input: {
  readonly provider: ApplicationWebSearchProvider;
  readonly evidence?: ApplicationResearchEvidenceProvider;
  readonly principalScope: string;
  readonly runId: string;
  readonly callId: string;
  readonly allowedOrigins: readonly string[];
  readonly args: ParsedWebSearchArgs;
}): Promise<WebSearchToolOutput> {
  const admissionId = `${input.runId}:search:${input.callId}`;
  const request = normalizeApplicationWebSearchRequest({
    admissionId,
    idempotencyKey: admissionId,
    query: input.args.query,
    ...(input.args.limit !== undefined ? { limit: input.args.limit } : {}),
    ...(input.args.safeSearch !== undefined ? { safeSearch: input.args.safeSearch } : {}),
    ...(input.args.timeRange !== undefined ? { timeRange: input.args.timeRange } : {}),
    ...(input.args.language !== undefined ? { language: input.args.language } : {}),
  });
  // Let the configured WebSearch provider apply its own default deadline (e.g. 25s for SearXNG)
  // rather than clamping it to normalizeApplicationWebSearchRequest's 10s fallback.
  const { timeoutMs: _defaultTimeoutMs, ...providerRequest } = request;

  const response = await input.provider.search(providerRequest);
  const results: WebSearchToolResultEntry[] = [];
  const evidenceIds: string[] = [];
  let filteredOutCount = 0;

  for (let index = 0; index < response.results.length; index += 1) {
    const item = response.results[index];
    if (!item) continue;
    if (!isOriginAllowed(item.url, input.allowedOrigins)) {
      filteredOutCount += 1;
      continue;
    }
    const contentDigest = sha256Digest(
      JSON.stringify({
        url: item.url,
        title: item.title,
        snippet: item.snippet,
        ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
      }),
    );

    let evidenceId: string | undefined;
    if (input.evidence) {
      const committed = await input.evidence.commit({
        principalScope: input.principalScope,
        runId: input.runId,
        queryId: admissionId,
        retrievalId: `${admissionId}:result:${index}`,
        canonicalUrl: item.url,
        searchReceipt: sanitizeSearchReceipt(response.receipt, response.provider),
        retrievedAt: response.observedAt,
        contentDigest,
        snapshotPolicy: 'digest-only',
        citations: item.snippet.length > 0
          ? [{ start: 0, end: item.snippet.length, quote: item.snippet }]
          : [],
        visibility: { scope: input.principalScope },
      });
      evidenceId = committed.id;
      evidenceIds.push(committed.id);
    }

    results.push({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      ...(item.source ? { source: item.source } : {}),
      ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
      contentDigest,
      ...(evidenceId ? { evidenceId } : {}),
    });
  }

  return Object.freeze({
    query: response.query,
    provider: response.provider,
    observedAt: response.observedAt,
    partial: response.partial,
    results: Object.freeze(results),
    filteredOutCount,
    evidenceIds: Object.freeze(evidenceIds),
  });
}

interface ParsedWebSearchArgs {
  readonly query: string;
  readonly limit?: number;
  readonly safeSearch?: ApplicationWebSearchSafeSearch;
  readonly timeRange?: ApplicationWebSearchTimeRange;
  readonly language?: string;
}

function parseWebSearchArgs(raw: unknown): ParsedWebSearchArgs {
  if (!isPlainObject(raw)) {
    throw new Error('web_search arguments must be a JSON object.');
  }
  const query = raw.query;
  if (typeof query !== 'string' || query.trim().length === 0) {
    throw new Error('web_search requires a non-empty query string.');
  }
  const limit = raw.limit;
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit))) {
    throw new Error('web_search limit must be an integer.');
  }
  const safeSearch = parseSafeSearch(raw.safeSearch);
  const timeRange = parseTimeRange(raw.timeRange);
  const language = raw.language;
  if (language !== undefined && typeof language !== 'string') {
    throw new Error('web_search language must be a string.');
  }
  return {
    query: query.trim(),
    ...(limit !== undefined ? { limit } : {}),
    ...(safeSearch !== undefined ? { safeSearch } : {}),
    ...(timeRange !== undefined ? { timeRange } : {}),
    ...(language !== undefined ? { language } : {}),
  };
}

function parseSafeSearch(value: unknown): ApplicationWebSearchSafeSearch | undefined {
  if (value === undefined) return undefined;
  if (value === 'off' || value === 'moderate' || value === 'strict') return value;
  throw new Error('web_search safeSearch must be off, moderate, or strict.');
}

function parseTimeRange(value: unknown): ApplicationWebSearchTimeRange | undefined {
  if (value === undefined) return undefined;
  if (value === 'day' || value === 'week' || value === 'month' || value === 'year') return value;
  throw new Error('web_search timeRange must be day, week, month, or year.');
}

function sanitizeSearchReceipt(receipt: JsonObject, provider: string): JsonObject {
  const sanitized: Record<string, string | number | boolean | null> = { provider };
  for (const [key, value] of Object.entries(receipt)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sha256Digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

function toJsonObject(output: WebSearchToolOutput): { [key: string]: JsonValue } {
  return {
    query: output.query,
    provider: output.provider,
    observedAt: output.observedAt,
    partial: output.partial,
    filteredOutCount: output.filteredOutCount,
    evidenceIds: [...output.evidenceIds],
    results: output.results.map((entry) => ({
      title: entry.title,
      url: entry.url,
      snippet: entry.snippet,
      ...(entry.source ? { source: entry.source } : {}),
      ...(entry.publishedAt ? { publishedAt: entry.publishedAt } : {}),
      contentDigest: entry.contentDigest,
      ...(entry.evidenceId ? { evidenceId: entry.evidenceId } : {}),
    })),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}
