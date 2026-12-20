import type { ApplicationRetrievedSource, ApplicationSourceRetrieverProvider, ApplicationWebSearchProvider, ApplicationWebSearchRequest, ApplicationWebSearchResult } from './contracts.js';
import { normalizeApplicationRetrievedSource, normalizeApplicationSourceRetrievalRequest, normalizeApplicationWebSearchRequest, normalizeApplicationWebSearchResults } from './contracts.js';

export * from './contracts.js';

import {
  type ApplicationCapabilityImplementation,
  type ApplicationCapabilityImplementationOptions,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
} from '@archimancy/archimancy';
import {
  disabledSourceRetriever as rawDisabledSourceRetriever,
  disabledWebSearchProvider as rawDisabledWebSearchProvider,
} from './disabled.js';
import {
  applicationSourceRetrieverRuntime,
  applicationWebSearchProviderRuntime,
  bindApplicationSourceRetrieverRuntime,
  bindApplicationWebSearchProviderRuntime,
} from './runtime-contract.js';

export const WebSearch =
  defineApplicationProvider<ApplicationWebSearchProvider>({
    interface: 'WebSearch',
    version: 'v1alpha1',
    description:
      'Provider-neutral, bounded server-side web retrieval with source provenance.',
    requirements: [
      'queries, result counts, response bytes, and deadlines are bounded',
      'every result identifies an absolute HTTP or HTTPS source URL',
      'provider credentials and raw transport responses never enter application output',
    ],
    guarantees: [
      'application policy and durable research evidence remain application-owned',
      'managed providers are replaceable without changing domain handlers',
      'provider cancellation and malformed responses fail closed',
    ],
    runtime: {
      operations: {
        search: {
          module: '@archimancy/web-search/runtime',
          export: 'searchApplicationWeb',
          access: {
            kind: 'provider',
            operations: ['network.connect'],
          },
        },
      },
      bind(implementation) {
        const runtime = applicationWebSearchProviderRuntime(implementation);
        if (!runtime) {
          throw new Error(
            `Web search provider ${implementation.kind} has no portable managed-worker runtime binding.`,
          );
        }
        return runtime;
      },
    },
    accepts(value): value is ApplicationWebSearchProvider {
      return Boolean(
        value
          && typeof value === 'object'
          && typeof Reflect.get(value, 'provider') === 'string'
          && typeof Reflect.get(value, 'kind') === 'string'
          && (Reflect.get(value, 'mode') === 'deterministic'
            || Reflect.get(value, 'mode') === 'live')
          && typeof Reflect.get(value, 'search') === 'function',
      );
    },
  });

export interface DeterministicWebSearchOptions {
  readonly results?: readonly ApplicationWebSearchResult[];
  /**
   * Exact, case-insensitive query fixtures. When supplied, an unlisted query
   * intentionally returns no results instead of leaking a fixture from an
   * unrelated query. This is the preferred shape for acceptance environments
   * that need to prove evidence-unavailable behavior.
   */
  readonly responsesByQuery?: Readonly<Record<string, readonly ApplicationWebSearchResult[]>>;
  readonly provider?: string;
  readonly clock?: () => Date;
}

export const LocalWebSearch = Object.freeze({
  deterministic(
    options: DeterministicWebSearchOptions = {},
  ): ApplicationCapabilityImplementation<ApplicationWebSearchProvider> {
    const provider = options.provider ?? 'local-deterministic';
    const clock = options.clock ?? (() => new Date(0));
    const fixtures = normalizeApplicationWebSearchResults(
      options.results ?? [],
      20,
    );
    const responsesByQuery = normalizeDeterministicWebSearchResponses(
      options.responsesByQuery,
    );
    const implementation: ApplicationWebSearchProvider = {
      provider,
      kind: 'web-search-deterministic',
      mode: 'deterministic',
      async search(input: ApplicationWebSearchRequest) {
        const request = normalizeApplicationWebSearchRequest(input);
        return Object.freeze({
          query: request.query,
          provider,
          results: Object.freeze(
            (responsesByQuery?.[normalizedDeterministicQuery(request.query)] ?? fixtures)
              .slice(0, request.limit),
          ),
          observedAt: clock().toISOString(),
          partial: false,
          receipt: Object.freeze({
            kind: 'deterministic-web-search',
            admissionId: request.admissionId,
            idempotencyKey: request.idempotencyKey,
          }),
        });
      },
    };
    const bound = Object.freeze(bindApplicationWebSearchProviderRuntime(implementation, {
      env: {
        ARCHIMANCY_WEB_SEARCH_KIND: 'deterministic',
        ARCHIMANCY_WEB_SEARCH_PROVIDER: provider,
        ARCHIMANCY_WEB_SEARCH_FIXTURES: JSON.stringify(fixtures),
        ...(responsesByQuery
          ? { ARCHIMANCY_WEB_SEARCH_RESPONSES_BY_QUERY: JSON.stringify(responsesByQuery) }
          : {}),
      },
    }));
    return defineApplicationCapabilityImplementation(WebSearch, {
      provider: { package: '@archimancy/web-search', export: 'LocalWebSearch.deterministic', version: '0.1.0' },
      configuration: {
        provider,
        kind: bound.kind,
        mode: bound.mode,
      },
      runtimeAdapter: '@archimancy/web-search/runtime',
      readiness: 'archimancy.web-search.web-search-deterministic.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.web-search.web-search-deterministic.migration/v1alpha1',
      evidence: ['LocalWebSearch.deterministic.conformance'],
      maturity: 'stable',
      value: bound,
    });
  },
});

function normalizedDeterministicQuery(query: string): string {
  return query.trim().toLocaleLowerCase('en-US');
}

function normalizeDeterministicWebSearchResponses(
  responses: DeterministicWebSearchOptions['responsesByQuery'],
): Readonly<Record<string, readonly ApplicationWebSearchResult[]>> | undefined {
  if (responses === undefined) return undefined;
  const normalized: Record<string, readonly ApplicationWebSearchResult[]> = {};
  for (const [query, results] of Object.entries(responses)) {
    const key = normalizedDeterministicQuery(query);
    if (key.length === 0) {
      throw new Error('Deterministic web search response queries must not be empty.');
    }
    if (Object.hasOwn(normalized, key)) {
      throw new Error(`Deterministic web search query ${JSON.stringify(query)} is duplicated after normalization.`);
    }
    normalized[key] = Object.freeze(normalizeApplicationWebSearchResults(results, 20));
  }
  return Object.freeze(normalized);
}

export { bindApplicationWebSearchProviderRuntime } from './runtime-contract.js';

export const SourceRetriever = defineApplicationProvider<ApplicationSourceRetrieverProvider>({
  interface: 'SourceRetriever',
  version: 'v1alpha1',
  description: 'Bounded retrieval of explicitly selected public web sources with content provenance.',
  requirements: [
    'search authority never implies source retrieval authority',
    'redirects, addresses, response bytes, time, and content types are bounded',
    'private, link-local, loopback, and cloud-metadata destinations fail closed',
  ],
  guarantees: [
    'retrieved source text remains untrusted application data',
    'every result carries a canonical URL and content digest',
    'provider transport payloads and credentials never enter the result',
  ],
  runtime: {
    operations: {
      retrieve: {
        module: '@archimancy/web-search/source-runtime',
        export: 'retrieveApplicationSource',
        access: { kind: 'provider', operations: ['network.connect'] },
      },
    },
    bind(implementation) {
      const runtime = applicationSourceRetrieverRuntime(implementation);
      if (!runtime) throw new Error(`Source retriever ${implementation.kind} has no portable managed-worker runtime binding.`);
      return runtime;
    },
  },
  accepts(value): value is ApplicationSourceRetrieverProvider {
    return Boolean(
      value
      && typeof value === 'object'
      && typeof Reflect.get(value, 'provider') === 'string'
      && (Reflect.get(value, 'mode') === 'deterministic' || Reflect.get(value, 'mode') === 'live')
      && typeof Reflect.get(value, 'retrieve') === 'function',
    );
  },
});

export interface DeterministicSourceRetrieverOptions {
  readonly sources: readonly ApplicationRetrievedSource[];
  readonly provider?: string;
}

export const LocalSourceRetriever = Object.freeze({
  deterministic(
    options: DeterministicSourceRetrieverOptions,
  ): ApplicationCapabilityImplementation<ApplicationSourceRetrieverProvider> {
    const provider = options.provider ?? 'local-deterministic';
    const sources = new Map(options.sources.map((source) => {
      const normalized = normalizeApplicationRetrievedSource(source, provider);
      return [normalized.requestedUrl, normalized];
    }));
    const implementation: ApplicationSourceRetrieverProvider = {
      provider,
      kind: 'source-retriever-deterministic',
      mode: 'deterministic',
      async retrieve(input) {
        const request = normalizeApplicationSourceRetrievalRequest(input);
        const source = sources.get(request.url);
        if (!source) throw new Error(`Deterministic source retriever has no fixture for ${request.url}.`);
        return structuredClone({
          ...source,
          receipt: {
            ...source.receipt,
            retrievalId: request.retrievalId,
            idempotencyKey: request.idempotencyKey,
          },
        });
      },
    };
    const bound = Object.freeze(bindApplicationSourceRetrieverRuntime(implementation, {
      env: {
        ARCHIMANCY_SOURCE_RETRIEVER_KIND: 'deterministic',
        ARCHIMANCY_SOURCE_RETRIEVER_PROVIDER: provider,
        ARCHIMANCY_SOURCE_RETRIEVER_FIXTURES: JSON.stringify([...sources.values()]),
      },
    }));
    return defineApplicationCapabilityImplementation(SourceRetriever, {
      provider: { package: '@archimancy/web-search', export: 'LocalSourceRetriever.deterministic', version: '0.1.0' },
      configuration: {
        provider,
        kind: bound.kind,
        mode: bound.mode,
      },
      runtimeAdapter: '@archimancy/web-search/source-runtime',
      readiness: 'archimancy.source-retriever.source-retriever-deterministic.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.source-retriever.source-retriever-deterministic.migration/v1alpha1',
      evidence: ['LocalSourceRetriever.deterministic.conformance'],
      maturity: 'stable',
      value: bound,
    });
  },
});

export function defineApplicationSourceRetrieverImplementation<
  TImplementation extends ApplicationSourceRetrieverProvider,
>(
  options: ApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementation<TImplementation> {
  return defineApplicationCapabilityImplementation(SourceRetriever, options);
}

export const disabledWebSearchProvider: ApplicationCapabilityImplementation<ApplicationWebSearchProvider> =
  defineApplicationCapabilityImplementation(WebSearch, {
    provider: { package: '@archimancy/web-search', export: 'disabledWebSearchProvider', version: '0.1.0' },
    configuration: {
      provider: rawDisabledWebSearchProvider.provider,
      kind: rawDisabledWebSearchProvider.kind,
      mode: rawDisabledWebSearchProvider.mode,
    },
    runtimeAdapter: '@archimancy/web-search/runtime',
    readiness: 'archimancy.web-search.disabled.readiness/v1alpha1',
    lifecycle: 'application',
    migration: 'archimancy.web-search.disabled.migration/v1alpha1',
    evidence: ['disabledWebSearchProvider.conformance'],
    maturity: 'stable',
    value: rawDisabledWebSearchProvider,
  });

export const disabledSourceRetriever: ApplicationCapabilityImplementation<ApplicationSourceRetrieverProvider> =
  defineApplicationCapabilityImplementation(SourceRetriever, {
    provider: { package: '@archimancy/web-search', export: 'disabledSourceRetriever', version: '0.1.0' },
    configuration: {
      provider: rawDisabledSourceRetriever.provider,
      kind: rawDisabledSourceRetriever.kind,
      mode: rawDisabledSourceRetriever.mode,
    },
    runtimeAdapter: '@archimancy/web-search/source-runtime',
    readiness: 'archimancy.source-retriever.disabled.readiness/v1alpha1',
    lifecycle: 'application',
    migration: 'archimancy.source-retriever.disabled.migration/v1alpha1',
    evidence: ['disabledSourceRetriever.conformance'],
    maturity: 'stable',
    value: rawDisabledSourceRetriever,
  });

export { bindApplicationSourceRetrieverRuntime } from './runtime-contract.js';
