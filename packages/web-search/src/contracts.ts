import type { JsonObject } from '@archimancy/core';

export type ApplicationWebSearchSafeSearch = 'off' | 'moderate' | 'strict';
export type ApplicationWebSearchTimeRange = 'day' | 'week' | 'month' | 'year';

/** Transport-local observation, never durable accounting or permission to retry. */
export interface ApplicationWebSearchDispatchObservation {
  readonly state: 'not-dispatched' | 'unknown' | 'response-received';
  readonly deduplication: 'unsupported';
  readonly usage: 'unknown';
  readonly cost: 'unknown';
}

/** A bounded failure without provider payloads, endpoints or raw transport causes. */
export class ApplicationWebSearchFailure extends Error {
  readonly code = 'ARCHIMANCY_WEB_SEARCH_FAILURE';
  readonly dispatch: ApplicationWebSearchDispatchObservation;

  constructor(
    readonly reason: 'invalid-request' | 'transport' | 'response' | 'deadline',
  ) {
    super({
      'invalid-request': 'Web search request is invalid; no transport was attempted.',
      transport: 'Web search transport failed; dispatch outcome is unknown.',
      response: 'Web search response is invalid; dispatch outcome is unknown.',
      deadline: 'Web search deadline exceeded; dispatch outcome is unknown.',
    }[reason]);
    this.name = 'ApplicationWebSearchFailure';
    this.dispatch = Object.freeze({
      state: reason === 'invalid-request' ? 'not-dispatched' : 'unknown',
      deduplication: 'unsupported', usage: 'unknown', cost: 'unknown',
    });
  }
}

export interface ApplicationWebSearchRequest {
  /** Stable logical admission identity for this search across process retries. */
  readonly admissionId: string;
  /** Logical request identity. Provider support for deduplication must be qualified separately. */
  readonly idempotencyKey: string;
  readonly query: string;
  readonly limit?: number;
  readonly language?: string;
  readonly safeSearch?: ApplicationWebSearchSafeSearch;
  readonly timeRange?: ApplicationWebSearchTimeRange;
  /** Overall provider deadline. Defaults to 10 seconds and is bounded to 30 seconds. */
  readonly timeoutMs?: number;
}

export interface ApplicationWebSearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source?: string;
  readonly publishedAt?: string;
  /** Provider-relative relevance value. It is not comparable across providers. */
  readonly score?: number;
}

export interface ApplicationWebSearchResponse {
  readonly query: string;
  readonly provider: string;
  readonly results: readonly ApplicationWebSearchResult[];
  readonly observedAt: string;
  readonly partial: boolean;
  /** Opaque normalized provider receipt; raw transport payloads never cross this boundary. */
  readonly receipt: JsonObject;
}

export interface ApplicationWebSearchProvider {
  readonly provider: string;
  readonly kind: string;
  readonly mode: 'deterministic' | 'live';
  search(input: ApplicationWebSearchRequest): Promise<ApplicationWebSearchResponse>;
}


export interface NormalizedApplicationWebSearchRequest {
  readonly admissionId: string;
  readonly idempotencyKey: string;
  readonly query: string;
  readonly limit: number;
  readonly language?: string;
  readonly safeSearch: ApplicationWebSearchSafeSearch;
  readonly timeRange?: ApplicationWebSearchTimeRange;
  readonly timeoutMs: number;
}

export function normalizeApplicationWebSearchRequest(
  input: ApplicationWebSearchRequest,
): NormalizedApplicationWebSearchRequest {
  if (!input || typeof input !== 'object') {
    throw new Error('Web search input must be an object.');
  }
  const query = boundedText(input.query, 'Web search query', 1, 500);
  const admissionId = boundedText(input.admissionId, 'Web search admissionId', 1, 500);
  const idempotencyKey = boundedText(input.idempotencyKey, 'Web search idempotencyKey', 1, 500);
  const limit = input.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new Error('Web search limit must be an integer between 1 and 20.');
  }
  const timeoutMs = input.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    throw new Error('Web search timeoutMs must be an integer between 100 and 30000.');
  }
  const safeSearch = input.safeSearch ?? 'moderate';
  if (!['off', 'moderate', 'strict'].includes(safeSearch)) {
    throw new Error('Web search safeSearch must be off, moderate, or strict.');
  }
  const language = input.language === undefined
    ? undefined
    : boundedText(input.language, 'Web search language', 2, 35);
  const timeRange = input.timeRange;
  if (timeRange !== undefined && !['day', 'week', 'month', 'year'].includes(timeRange)) {
    throw new Error('Web search timeRange must be day, week, month, or year.');
  }
  return Object.freeze({
    admissionId,
    idempotencyKey,
    query,
    limit,
    ...(language ? { language } : {}),
    safeSearch,
    ...(timeRange ? { timeRange } : {}),
    timeoutMs,
  });
}

export function normalizeApplicationWebSearchResults(
  values: readonly ApplicationWebSearchResult[],
  limit: number,
): readonly ApplicationWebSearchResult[] {
  if (!Array.isArray(values)) throw new Error('Web search results must be an array.');
  return Object.freeze(values.slice(0, limit).map((value, index) => {
    if (!value || typeof value !== 'object') {
      throw new Error(`Web search result ${index} must be an object.`);
    }
    const url = absoluteHttpUrl(value.url, `Web search result ${index} URL`);
    const publishedAt = value.publishedAt;
    if (publishedAt !== undefined && Number.isNaN(Date.parse(publishedAt))) {
      throw new Error(`Web search result ${index} publishedAt must be an ISO-compatible timestamp.`);
    }
    if (value.score !== undefined && !Number.isFinite(value.score)) {
      throw new Error(`Web search result ${index} score must be finite.`);
    }
    return Object.freeze({
      title: boundedText(value.title, `Web search result ${index} title`, 1, 500),
      url,
      snippet: boundedText(value.snippet, `Web search result ${index} snippet`, 0, 4_000),
      ...(value.source
        ? { source: boundedText(value.source, `Web search result ${index} source`, 1, 200) }
        : {}),
      ...(publishedAt ? { publishedAt: new Date(publishedAt).toISOString() } : {}),
      ...(value.score !== undefined ? { score: value.score } : {}),
    });
  }));
}

function boundedText(
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  const normalized = value.trim();
  if (normalized.length < minimum || normalized.length > maximum) {
    throw new Error(`${label} must contain between ${minimum} and ${maximum} characters.`);
  }
  return normalized;
}

function absoluteHttpUrl(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute HTTP or HTTPS URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use HTTP or HTTPS.`);
  }
  url.username = '';
  url.password = '';
  return url.toString();
}


export interface ApplicationSourceRetrievalRequest {
  /** Stable logical retrieval identity retained across retries. */
  readonly retrievalId: string;
  readonly idempotencyKey: string;
  readonly url: string;
  readonly timeoutMs?: number;
  readonly maximumBytes?: number;
  readonly acceptedContentTypes?: readonly string[];
}

export interface ApplicationRetrievedSource {
  readonly requestedUrl: string;
  readonly canonicalUrl: string;
  readonly mediaType: string;
  readonly title?: string;
  readonly text: string;
  readonly contentDigest: `sha256:${string}`;
  readonly sizeBytes: number;
  readonly retrievedAt: string;
  readonly provider: string;
  readonly receipt: {
    readonly retrievalId: string;
    readonly idempotencyKey: string;
    readonly redirects: readonly string[];
    readonly networkPolicy: string;
    readonly contentPolicy: string;
  };
}

export interface ApplicationSourceRetrieverProvider {
  readonly provider: string;
  readonly kind: string;
  readonly mode: 'deterministic' | 'live';
  retrieve(input: ApplicationSourceRetrievalRequest): Promise<ApplicationRetrievedSource>;
}


export interface NormalizedApplicationSourceRetrievalRequest {
  readonly retrievalId: string;
  readonly idempotencyKey: string;
  readonly url: string;
  readonly timeoutMs: number;
  readonly maximumBytes: number;
  readonly acceptedContentTypes: readonly string[];
}

export function normalizeApplicationSourceRetrievalRequest(
  input: ApplicationSourceRetrievalRequest,
): NormalizedApplicationSourceRetrievalRequest {
  if (!input || typeof input !== 'object') throw new Error('Source retrieval input must be an object.');
  const retrievalId = boundedText(input.retrievalId, 'Source retrieval retrievalId', 1, 500);
  const idempotencyKey = boundedText(input.idempotencyKey, 'Source retrieval idempotencyKey', 1, 500);
  const url = absoluteHttpUrl(input.url, 'Source retrieval URL');
  const timeoutMs = input.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error('Source retrieval timeoutMs must be an integer between 100 and 60000.');
  }
  const maximumBytes = input.maximumBytes ?? 2_000_000;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1_024 || maximumBytes > 8_000_000) {
    throw new Error('Source retrieval maximumBytes must be an integer between 1024 and 8000000.');
  }
  const acceptedContentTypes = Object.freeze([...(input.acceptedContentTypes ?? ['text/html', 'text/plain', 'application/xhtml+xml'])].map((value) => {
    const normalized = value.trim().toLowerCase();
    if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(normalized)) {
      throw new Error(`Source retrieval content type ${JSON.stringify(value)} is invalid.`);
    }
    return normalized;
  }));
  return Object.freeze({ retrievalId, idempotencyKey, url, timeoutMs, maximumBytes, acceptedContentTypes });
}

export function normalizeApplicationRetrievedSource(
  source: ApplicationRetrievedSource,
  provider = source.provider,
): ApplicationRetrievedSource {
  if (!source || typeof source !== 'object') throw new Error('Retrieved source must be an object.');
  if (!/^sha256:[a-f0-9]{64}$/u.test(source.contentDigest)) throw new Error('Retrieved source must carry a complete sha256 content digest.');
  if (!Number.isSafeInteger(source.sizeBytes) || source.sizeBytes < 0 || source.sizeBytes > 8_000_000) throw new Error('Retrieved source sizeBytes is invalid.');
  if (Number.isNaN(Date.parse(source.retrievedAt))) throw new Error('Retrieved source retrievedAt must be an ISO-compatible timestamp.');
  const text = boundedText(source.text, 'Retrieved source text', 0, 8_000_000);
  return Object.freeze({
    requestedUrl: absoluteHttpUrl(source.requestedUrl, 'Retrieved source requestedUrl'),
    canonicalUrl: absoluteHttpUrl(source.canonicalUrl, 'Retrieved source canonicalUrl'),
    mediaType: boundedText(source.mediaType, 'Retrieved source mediaType', 1, 200).toLowerCase(),
    ...(source.title ? { title: boundedText(source.title, 'Retrieved source title', 1, 1_000) } : {}),
    text,
    contentDigest: source.contentDigest,
    sizeBytes: source.sizeBytes,
    retrievedAt: new Date(source.retrievedAt).toISOString(),
    provider: boundedText(provider, 'Retrieved source provider', 1, 200),
    receipt: Object.freeze({
      retrievalId: boundedText(source.receipt.retrievalId, 'Retrieved source receipt retrievalId', 1, 500),
      idempotencyKey: boundedText(source.receipt.idempotencyKey, 'Retrieved source receipt idempotencyKey', 1, 500),
      redirects: Object.freeze(source.receipt.redirects.map((url) => absoluteHttpUrl(url, 'Retrieved source redirect'))),
      networkPolicy: boundedText(source.receipt.networkPolicy, 'Retrieved source network policy', 1, 200),
      contentPolicy: boundedText(source.receipt.contentPolicy, 'Retrieved source content policy', 1, 200),
    }),
  });
}
