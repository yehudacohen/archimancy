import { chat } from '@tanstack/ai';
import { describe, expect, it } from 'vitest';
import {
  applicationAITextAdapter,
  createApplicationAIBackendCredentialSource,
  createWorkloadIdentityFederationCredentialSource,
  staticApplicationAICredentialSource,
  type ApplicationIdentityTokenSource,
  type WorkloadIdentityFederationCredentialConfig,
} from '../src/index.js';

const config: WorkloadIdentityFederationCredentialConfig = {
  tokenEndpoint: 'https://issuer.invalid/oauth/token',
  audience: 'https://issuer.invalid',
  federationRuleId: 'rule-1',
  organizationId: 'org-1',
  serviceAccountId: 'sa-1',
  workspaceId: 'ws-1',
  requestHeaders: { 'x-beta': 'on' },
  shadowingEnvironment: ['SHADOWING_KEY'],
};

function harness(overrides: { status?: number; expiresIn?: number } = {}) {
  let clock = 1_000_000;
  const exchanges: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
  const mints: string[] = [];
  let failMint = false;
  let issued = 0;
  const identityToken: ApplicationIdentityTokenSource = {
    kind: 'fake',
    async mint({ audience }) {
      mints.push(audience);
      await Promise.resolve();
      if (failMint) throw new Error('identity unavailable');
      return { token: `assertion-${mints.length}`, expiresAt: clock + 900_000 };
    },
  };
  const fakeFetch = async (input: string, init?: RequestInit) => {
    const request = new Request(input, init);
    exchanges.push({ headers: request.headers, body: await request.json() });
    await Promise.resolve();
    if (overrides.status && overrides.status !== 200) return new Response('{"error":"nope"}', { status: overrides.status });
    issued += 1;
    return Response.json({ access_token: `bearer-${issued}`, expires_in: overrides.expiresIn ?? 600 });
  };
  const make = (environment: Record<string, string | undefined> = {}) => createWorkloadIdentityFederationCredentialSource(config, {
    identityToken, fetch: fakeFetch, now: () => clock, environment,
  });
  return { make, exchanges, mints, advance: (ms: number) => { clock += ms; }, failMint: (value: boolean) => { failMint = value; } };
}

describe('workload identity federation credential source', () => {
  it('exchanges the minted identity assertion and caches the bearer', async () => {
    const h = harness();
    const source = h.make();
    expect(await source.credential()).toBe('bearer-1');
    expect(await source.credential()).toBe('bearer-1');
    expect(h.mints).toEqual(['https://issuer.invalid']);
    expect(h.exchanges).toHaveLength(1);
    expect(h.exchanges[0]?.body).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 'assertion-1',
      federation_rule_id: 'rule-1',
      organization_id: 'org-1',
      service_account_id: 'sa-1',
      workspace_id: 'ws-1',
    });
    expect(h.exchanges[0]?.headers.get('x-beta')).toBe('on');
    expect(source.requestHeaders).toEqual({ 'x-beta': 'on' });
  });

  it('refreshes before expiry', async () => {
    const h = harness({ expiresIn: 600 });
    const source = h.make();
    expect(await source.credential()).toBe('bearer-1');
    h.advance(530_000);
    expect(await source.credential()).toBe('bearer-1');
    h.advance(20_000); // inside the 60 s skew of a 600 s token
    expect(await source.credential()).toBe('bearer-2');
    expect(h.exchanges).toHaveLength(2);
  });

  it('shares one refresh between concurrent callers', async () => {
    const h = harness();
    const source = h.make();
    const results = await Promise.all(Array.from({ length: 8 }, () => source.credential()));
    expect(new Set(results)).toEqual(new Set(['bearer-1']));
    expect(h.exchanges).toHaveLength(1);
    expect(h.mints).toHaveLength(1);
  });

  it('reports a refused exchange without caching it, then recovers', async () => {
    const refused = harness({ status: 403 });
    const source = refused.make();
    await expect(source.credential()).rejects.toThrow('refused (HTTP 403)');
    await expect(source.credential()).rejects.toThrow('refused (HTTP 403)');
    expect(refused.exchanges).toHaveLength(2);

    const h = harness();
    const recovering = h.make();
    h.failMint(true);
    await expect(recovering.credential()).rejects.toThrow('identity unavailable');
    h.failMint(false);
    expect(await recovering.credential()).toBe('bearer-1');
  });

  it('never puts tokens in errors', async () => {
    const h = harness({ status: 401 });
    const error = await h.make().credential().catch((cause: unknown) => String(cause));
    expect(error).not.toContain('assertion-');
  });

  it('refuses to run while a shadowing static key is set', async () => {
    const h = harness();
    expect(() => h.make({ SHADOWING_KEY: 'static' })).toThrow('SHADOWING_KEY');
    const env: Record<string, string | undefined> = {};
    const source = h.make(env);
    env.SHADOWING_KEY = 'late';
    await expect(source.credential()).rejects.toThrow('shadow federation');
    expect(h.exchanges).toHaveLength(0);
  });

  it('refuses a non-HTTPS endpoint and missing identifiers', () => {
    const h = harness();
    const identityToken: ApplicationIdentityTokenSource = { kind: 'fake', mint: async () => ({ token: 't', expiresAt: 0 }) };
    expect(() => createWorkloadIdentityFederationCredentialSource({ ...config, tokenEndpoint: 'http://issuer.invalid/t' }, { identityToken })).toThrow('HTTPS');
    expect(() => createWorkloadIdentityFederationCredentialSource({ ...config, workspaceId: '' }, { identityToken })).toThrow('workspaceId');
    expect(h.make).toBeTypeOf('function');
  });
});

describe('credential source on the compatible provider', () => {
  it('sends the refreshed bearer and source headers on each request', async () => {
    const h = harness();
    const source = h.make();
    const seen: Array<{ authorization: string | null; beta: string | null }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url.startsWith('https://issuer.invalid/oauth')) return Response.json({ access_token: 'unused', expires_in: 1 });
      seen.push({ authorization: request.headers.get('authorization'), beta: request.headers.get('x-beta') });
      const event = { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] };
      const stop = { ...event, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    }, { preconnect: original.preconnect });
    try {
      const adapter = applicationAITextAdapter({
        kind: 'openai-compatible', name: 'fixture', model: 'm', baseUrl: 'https://provider.invalid/v1',
        credentialSource: source, maximumRetries: 0, timeoutMs: 1000,
      });
      for (let round = 0; round < 2; round += 1) {
        for await (const chunk of chat({ adapter, messages: [{ role: 'user', content: 'hi' }], runId: `r${round}`, threadId: 't' })) void chunk;
      }
    } finally {
      globalThis.fetch = original;
    }
    expect(seen).toEqual([
      { authorization: 'Bearer bearer-1', beta: 'on' },
      { authorization: 'Bearer bearer-1', beta: 'on' },
    ]);
  });

  it('refuses a static key together with a source', () => {
    expect(() => applicationAITextAdapter({
      kind: 'openai-compatible', name: 'f', model: 'm', baseUrl: 'https://provider.invalid/v1',
      apiKey: 'k', credentialSource: staticApplicationAICredentialSource('s'),
    })).toThrow('either a static apiKey or a credentialSource');
  });
});

describe('backend credential descriptor', () => {
  const descriptor = { kind: 'workloadIdentityFederation' as const, ...config, identityToken: { source: 'fake', region: 'r-1' } };
  it('resolves the named identity token source and passes its settings', async () => {
    const regions: Array<string | undefined> = [];
    const source = createApplicationAIBackendCredentialSource(descriptor, {
      fake: (settings) => {
        regions.push(settings.region);
        return { kind: 'fake', mint: async () => ({ token: 'a', expiresAt: 0 }) };
      },
    }, { fetch: async (_input: string) => Response.json({ access_token: 'b', expires_in: 600 }), environment: {} });
    expect(await source.credential()).toBe('b');
    expect(regions).toEqual(['r-1']);
  });

  it('refuses an identity token source the runtime does not have', () => {
    expect(() => createApplicationAIBackendCredentialSource(descriptor, {})).toThrow('No identity token source "fake"');
  });
});
