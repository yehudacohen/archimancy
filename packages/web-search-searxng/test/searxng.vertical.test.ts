import { app, config, profileFragment } from '@archimancy/archimancy';
import { WebSearch } from '@archimancy/web-search';
import { describe, expect, it, vi } from 'vitest';
import { SearxngWebSearch } from '../src/index.js';
import { createSearxngApplicationWebSearch } from '../src/runtime.js';

describe('SearXNG web-search adapter', () => {
  it('keeps symbolic endpoint authoring inert and validates the captured value only on invocation', async () => {
    const fetch = vi.fn(async () => new Response('{"results":[]}'));
    const options = {
      endpoint: '${schema.spec.searchEndpoint}',
      fetch: fetch as unknown as typeof globalThis.fetch, // typecast: controlled standard Fetch implementation.
    };
    const search = createSearxngApplicationWebSearch(options);
    options.endpoint = 'https://replacement.example.test';
    await expect(search({ admissionId: 'symbolic', idempotencyKey: 'symbolic', query: 'bounded' }))
      .rejects.toThrow(/absolute HTTP or HTTPS URL/u);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('normalizes provider output and preserves bounded provenance', async () => {
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe('/search');
      expect(url.searchParams.get('q')).toBe('durable actors');
      expect(url.searchParams.get('format')).toBe('json');
      expect(url.searchParams.get('safesearch')).toBe('2');
      return new Response(JSON.stringify({
        results: [{
          title: 'Durable actors',
          url: 'https://example.test/actors',
          content: 'A bounded result.',
          engines: ['brave', 'duckduckgo'],
          score: 0.9,
        }],
        unresponsive_engines: ['wikipedia'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    // typecast: Vitest's callable mock lacks Bun's non-standard fetch.preconnect property but implements the invoked Fetch subset.
    const search = createSearxngApplicationWebSearch({
      endpoint: 'http://searxng.test',
      fetch: fetch as unknown as typeof globalThis.fetch, // typecast: mock implements the invoked Fetch subset.
      clock: () => new Date('2026-08-29T00:00:00.000Z'),
    });
    await expect(search({ admissionId: 'search-1', idempotencyKey: 'search-1', query: 'durable actors', safeSearch: 'strict' })).resolves.toEqual({
      query: 'durable actors',
      provider: 'searxng',
      results: [{
        title: 'Durable actors',
        url: 'https://example.test/actors',
        snippet: 'A bounded result.',
        source: 'brave, duckduckgo',
        score: 0.9,
      }],
      observedAt: '2026-08-29T00:00:00.000Z',
      partial: true,
      receipt: {
        kind: 'searxng-search',
        admissionId: 'search-1',
        idempotencyKey: 'search-1',
        resultCount: 1,
        dispatch: {
          state: 'response-received', deduplication: 'unsupported', usage: 'unknown', cost: 'unknown',
        },
      },
    });
  });

  it('enforces cancellation deadlines and response-size limits', async () => {
    const hangingFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }));
    // typecast: the deadline fixture implements the invoked Fetch subset and deliberately never produces a response.
    const timed = createSearxngApplicationWebSearch({
      endpoint: 'http://searxng.test',
      timeoutMs: 100,
      fetch: hangingFetch as unknown as typeof globalThis.fetch, // typecast: mock implements the invoked Fetch subset.
    });
    await expect(timed({ admissionId: 'deadline', idempotencyKey: 'deadline', query: 'deadline', timeoutMs: 100 })).rejects.toMatchObject({ reason: 'deadline', dispatch: { state: 'unknown' } });

    // typecast: the response-size fixture implements the invoked Fetch subset; Bun's fetch.preconnect extension is irrelevant.
    const oversized = createSearxngApplicationWebSearch({
      endpoint: 'http://searxng.test',
      maximumResponseBytes: 1_024,
      fetch: (async () => new Response(JSON.stringify({ payload: 'x'.repeat(2_000) }))) as unknown as typeof globalThis.fetch, // typecast: fixture implements the invoked Fetch subset.
    });
    await expect(oversized({ admissionId: 'bounded', idempotencyKey: 'bounded', query: 'bounded' })).rejects.toMatchObject({ reason: 'response', dispatch: { state: 'unknown' } });
  });

  it('snapshots the selected managed engine names and rejects invalid selections', () => {
    const options = { secretKeyRef: { name: 'research-search-secret' } };
    const engineNames = ['duckduckgo', 'brave'];
    const managed = SearxngWebSearch.managed({ ...options, engineNames });
    engineNames.reverse();
    expect(managed.deployment).toMatchObject({ engineNames: ['duckduckgo', 'brave'] });
    for (const invalid of [[], ['brave', 'brave'], ['brave\nserver: {}']]) {
      expect(() => SearxngWebSearch.managed({ ...options, engineNames: invalid }))
        .toThrow(/engineNames/u);
    }
  });

  it('keeps managed topology reference-only and external transport fail-closed', () => {
    expect(SearxngWebSearch.managed({
      name: 'research-search',
      namespace: 'research-search-system',
      secretKeyRef: { name: 'research-search-secret' },
    })).toMatchObject({
      provider: 'searxng',
      kind: 'searxng',
      deployment: {
        management: 'typekro',
        secretKeyRef: { name: 'research-search-secret' },
      },
    });
    expect(() => SearxngWebSearch.external({ endpoint: 'http://search.example.test' })).toThrow(/require HTTPS/u);
    expect(SearxngWebSearch.external({
      endpoint: 'http://search.example.test',
      allowInsecureHttp: true,
    })).toMatchObject({ deployment: { management: 'external' } });
  });

  it('passes managed and external SearxngWebSearch directly into profileFragment without manual wrappers', () => {
    const ResearchSearch = WebSearch.named('research');
    const managedFragment = profileFragment('searxng-managed', (profile) => {
      profile.provide(ResearchSearch, SearxngWebSearch.managed({
        name: 'research-search',
        namespace: 'research-search-system',
        secretKeyRef: { name: 'research-search-secret' },
      }));
    });
    const externalFragment = profileFragment('searxng-external', (profile) => {
      profile.provide(ResearchSearch, SearxngWebSearch.external({
        endpoint: 'https://search.example.test',
      }));
    });
    const application = app('searxng-profile-dx-proof');
    application.profile('managed', (profile) => {
      profile.include(managedFragment);
    });
    application.profile('external', (profile) => {
      profile.include(externalFragment);
    });

    const managedPlan = application.implementationPlan('managed');
    expect(managedPlan.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search-searxng', export: 'SearxngWebSearch.managed' }),
        }),
        deploymentContributor: '@archimancy/deployment-typekro/providers/searxng',
        lifecycle: 'application',
        configuration: expect.objectContaining({
          kind: 'searxng',
          provider: 'searxng',
          deployment: expect.objectContaining({ management: 'typekro' }),
        }),
      }),
    ]));

    const externalPlan = application.implementationPlan('external');
    expect(externalPlan.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/web-search-searxng', export: 'SearxngWebSearch.external' }),
        }),
        lifecycle: 'external',
        maturity: 'external',
        configuration: expect.objectContaining({
          kind: 'searxng',
          provider: 'searxng',
          deployment: expect.objectContaining({ management: 'external' }),
          runtimeEnvironment: {
            ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
            ARCHIMANCY_WEB_SEARCH_ENDPOINT: 'https://search.example.test',
            ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: '25000',
            ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: '2000000',
          },
        }),
      }),
    ]));

    // External SearXNG with typed config.env.url endpoint preserves the config binding in runtimeEnvironment.
    const configBinding = config.env.url('NEUTRAL_SEARXNG_ENDPOINT');
    const configuredApp = app('searxng-external-config-proof');
    configuredApp.profile('external-config', (profile) => {
      profile.provide(ResearchSearch, SearxngWebSearch.external({
        endpoint: configBinding,
        timeoutMs: 5_000,
      }));
    });
    const configuredPlan = configuredApp.implementationPlan('external-config');
    expect(configuredPlan.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        lifecycle: 'external',
        configuration: expect.objectContaining({
          runtimeEnvironment: expect.objectContaining({
            ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
            ARCHIMANCY_WEB_SEARCH_ENDPOINT: expect.objectContaining({
              kind: 'config',
              source: 'environment',
              reference: 'NEUTRAL_SEARXNG_ENDPOINT',
              valueType: 'url',
            }),
            ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: '5000',
            ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: '2000000',
          }),
        }),
      }),
    ]));
  });

  it('defaults runtime deadline to 25 seconds for cold queries while still honoring tighter per-request timeouts', async () => {
    vi.useFakeTimers();
    try {
      const slowFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(new Response(JSON.stringify({ results: [] }), { status: 200 }));
          }, 12_000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        }));

      const search = createSearxngApplicationWebSearch({
        endpoint: 'https://search.example.test',
        fetch: slowFetch as unknown as typeof globalThis.fetch, // typecast: controlled standard Fetch implementation.
      });

      // A 12-second cold query completes cleanly under the 25-second default deadline.
      const coldPromise = search({
        admissionId: 'cold-1',
        idempotencyKey: 'cold-1',
        query: 'cold engine query',
      });
      await vi.advanceTimersByTimeAsync(12_000);
      const coldResult = await coldPromise;
      expect(coldResult.results).toEqual([]);

      // An explicit tighter per-request timeoutMs (1_000ms) still aborts promptly.
      const tightPromise = search({
        admissionId: 'tight-1',
        idempotencyKey: 'tight-1',
        query: 'tight deadline query',
        timeoutMs: 1_000,
      });
      const tightAssertion = expect(tightPromise).rejects.toMatchObject({
        code: 'ARCHIMANCY_WEB_SEARCH_FAILURE',
        reason: 'deadline',
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await tightAssertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
