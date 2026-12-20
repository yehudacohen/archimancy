import { app, applicationGraphFor, profileFragment } from '@archimancy/archimancy';
import { type } from 'arktype';
// typecast-file-boundary: provider tests inspect deterministic fixture receipts after public request and response validation.
import { describe, expect, it } from 'vitest';
import * as contracts from '../src/contracts.js';
import * as publicApi from '../src/index.js';
import {
  disabledSourceRetriever,
  disabledWebSearchProvider,
  LocalSourceRetriever,
  LocalWebSearch,
  normalizeApplicationWebSearchRequest,
  SourceRetriever,
  WebSearch,
} from '../src/index.js';
import { searchApplicationWeb } from '../src/runtime.js';

it('preserves root normalization exports as the pure contract implementations', () => {
  expect(publicApi.normalizeApplicationWebSearchRequest).toBe(contracts.normalizeApplicationWebSearchRequest);
  expect(publicApi.normalizeApplicationWebSearchResults).toBe(contracts.normalizeApplicationWebSearchResults);
  expect(publicApi.normalizeApplicationSourceRetrievalRequest).toBe(contracts.normalizeApplicationSourceRetrievalRequest);
  expect(publicApi.normalizeApplicationRetrievedSource).toBe(contracts.normalizeApplicationRetrievedSource);
});

describe('provider-neutral web search', () => {
  it('records qualified provider configuration and a static callable runtime', () => {
    const application = app('web-search-proof', {
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    });
    const ResearchSearch = WebSearch.named('research');
    application.provide(
      ResearchSearch,
      LocalWebSearch.deterministic({ provider: 'research-fixture' }),
    );
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph to be recorded.');
    const node = graph.nodes.find(
      (candidate) => candidate.kind === 'provider' && candidate.interface === 'WebSearch',
    );
    expect(node).toMatchObject({
      kind: 'provider',
      implementation: 'web-search-deterministic',
      config: {
        webSearch: {
          provider: 'research-fixture',
          kind: 'web-search-deterministic',
          mode: 'deterministic',
        },
        callableRuntime: expect.any(Object),
      },
    });
  });

  it('provides a bounded deterministic capability with source provenance', async () => {
    const provider = LocalWebSearch.deterministic({
      results: [{
        title: 'Archimancy',
        url: 'https://example.test/archimancy',
        snippet: 'A provider-neutral result.',
        source: 'fixture',
      }],
    });
    expect(WebSearch.accepts?.(provider)).toBe(true);
    await expect(provider.search({ admissionId: 'search-1', idempotencyKey: 'search-1', query: '  archimancy  ', limit: 1 })).resolves.toMatchObject({
      query: 'archimancy',
      provider: 'local-deterministic',
      partial: false,
      results: [{
        title: 'Archimancy',
        url: 'https://example.test/archimancy',
        source: 'fixture',
      }],
    });
  });

  it('supports query-scoped deterministic evidence without leaking unrelated fixtures', async () => {
    const provider = LocalWebSearch.deterministic({
      responsesByQuery: {
        'Archimancy Agentic Start': [{
          title: 'Agentic Start',
          url: 'https://example.test/agentic-start',
          snippet: 'Maintained evidence for the exact fixture query.',
        }],
      },
    });
    await expect(provider.search({
      admissionId: 'search-known',
      idempotencyKey: 'search-known',
      query: '  ARCHIMANCY AGENTIC START ',
    })).resolves.toMatchObject({ results: [{ title: 'Agentic Start' }] });
    await expect(provider.search({
      admissionId: 'search-unknown',
      idempotencyKey: 'search-unknown',
      query: 'facts not present in local fixtures',
    })).resolves.toMatchObject({ results: [] });
  });

  it('fails closed on unbounded requests and unsafe result URLs', async () => {
    expect(() => normalizeApplicationWebSearchRequest({ admissionId: 'search-limit', idempotencyKey: 'search-limit', query: 'x', limit: 21 })).toThrow(/between 1 and 20/u);
    expect(() => normalizeApplicationWebSearchRequest({ admissionId: 'search-timeout', idempotencyKey: 'search-timeout', query: 'x', timeoutMs: 60_000 })).toThrow(/between 100 and 30000/u);
    expect(() => LocalWebSearch.deterministic({
      results: [{ title: 'unsafe', url: 'file:///etc/passwd', snippet: '' }],
    })).toThrow(/HTTP or HTTPS/u);
  });

  it('hydrates the deterministic implementation from its portable runtime binding', async () => {
    await expect(searchApplicationWeb({ admissionId: 'search-runtime', idempotencyKey: 'search-runtime', query: 'runtime' }, {
      ARCHIMANCY_WEB_SEARCH_KIND: 'deterministic',
      ARCHIMANCY_WEB_SEARCH_PROVIDER: 'fixture-runtime',
      ARCHIMANCY_WEB_SEARCH_FIXTURES: JSON.stringify([{
        title: 'Runtime',
        url: 'https://example.test/runtime',
        snippet: 'Hydrated without authoring-time provider code.',
      }]),
    })).resolves.toMatchObject({
      provider: 'fixture-runtime',
      results: [{ title: 'Runtime' }],
    });
  });

  it('hydrates query-scoped deterministic responses through the managed-worker runtime', async () => {
    const environment = {
      ARCHIMANCY_WEB_SEARCH_KIND: 'deterministic',
      ARCHIMANCY_WEB_SEARCH_PROVIDER: 'fixture-runtime',
      ARCHIMANCY_WEB_SEARCH_FIXTURES: '[]',
      ARCHIMANCY_WEB_SEARCH_RESPONSES_BY_QUERY: JSON.stringify({
        runtime: [{
          title: 'Runtime route',
          url: 'https://example.test/runtime-route',
          snippet: 'Query-scoped portable evidence.',
        }],
      }),
    };
    await expect(searchApplicationWeb({
      admissionId: 'search-runtime-route',
      idempotencyKey: 'search-runtime-route',
      query: 'Runtime',
    }, environment)).resolves.toMatchObject({ results: [{ title: 'Runtime route' }] });
    await expect(searchApplicationWeb({
      admissionId: 'search-runtime-miss',
      idempotencyKey: 'search-runtime-miss',
      query: 'missing',
    }, environment)).resolves.toMatchObject({ results: [] });
  });

  it('keeps search and selected-source retrieval as separately injected authorities', async () => {
    const source = {
      requestedUrl: 'https://example.test/source',
      canonicalUrl: 'https://example.test/source',
      mediaType: 'text/plain',
      title: 'Source',
      text: 'Untrusted source text.',
      contentDigest: `sha256:${'b'.repeat(64)}` as const,
      sizeBytes: 22,
      retrievedAt: new Date(0).toISOString(),
      provider: 'fixture',
      receipt: {
        retrievalId: 'fixture-retrieval',
        idempotencyKey: 'fixture-retrieval',
        redirects: [],
        networkPolicy: 'fixture',
        contentPolicy: 'fixture',
      },
    };
    const provider = LocalSourceRetriever.deterministic({ sources: [source] });
    expect(SourceRetriever.accepts?.(provider)).toBe(true);
    await expect(provider.retrieve({ retrievalId: 'retrieval-1', idempotencyKey: 'retrieval-1', url: source.requestedUrl })).resolves.toMatchObject({
      canonicalUrl: source.canonicalUrl,
      contentDigest: source.contentDigest,
      text: source.text,
      receipt: { retrievalId: 'retrieval-1', idempotencyKey: 'retrieval-1' },
    });

    const application = app('source-retriever-proof');
    application.provide(SourceRetriever.named('research'), provider);
    const graph = applicationGraphFor(application.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'provider',
        interface: 'SourceRetriever',
        config: expect.objectContaining({
          sourceRetriever: expect.objectContaining({
            kind: 'source-retriever-deterministic',
            mode: 'deterministic',
          }),
        }),
      }),
    ]));
  });

  it('returns capability implementations accepted directly by profileFragment and application.profile', () => {
    const ResearchSearch = WebSearch.named('research');
    const ResearchRetrieve = SourceRetriever.named('research');
    const localSearchFragment = profileFragment('local-web-search', (profile) => {
      profile.provide(ResearchSearch, LocalWebSearch.deterministic({ provider: 'fixture-search' }));
      profile.provide(ResearchRetrieve, LocalSourceRetriever.deterministic({ sources: [] }));
    });
    const disabledSearchFragment = profileFragment('disabled-web-search', (profile) => {
      profile.provide(ResearchSearch, disabledWebSearchProvider);
      profile.provide(ResearchRetrieve, disabledSourceRetriever);
    });
    const application = app('web-search-profile-dx-proof');
    application.profile('local', (profile) => {
      profile.include(localSearchFragment);
    });
    application.profile('disabled', (profile) => {
      profile.include(disabledSearchFragment);
    });

    const localPlan = application.implementationPlan('local');
    expect(localPlan.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search', export: 'LocalWebSearch.deterministic' }),
        }),
        configuration: expect.objectContaining({ kind: 'web-search-deterministic', provider: 'fixture-search' }),
      }),
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search', export: 'LocalSourceRetriever.deterministic' }),
        }),
        configuration: expect.objectContaining({ kind: 'source-retriever-deterministic' }),
      }),
    ]));

    const disabledPlan = application.implementationPlan('disabled');
    expect(disabledPlan.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search', export: 'disabledWebSearchProvider' }),
        }),
        configuration: expect.objectContaining({ kind: 'disabled' }),
      }),
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search', export: 'disabledSourceRetriever' }),
        }),
        configuration: expect.objectContaining({ kind: 'disabled' }),
      }),
    ]));
  });
});
