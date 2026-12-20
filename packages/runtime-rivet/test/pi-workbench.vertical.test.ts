import { createHash } from 'node:crypto';
import { AI } from '@archimancy/ai';
import type { BrowserCdpSession } from '@archimancy/browser';
import { AgentHarness } from '@archimancy/code-agent';
import { codeAgentProviderRuntime } from '@archimancy/code-agent/runtime-contract';
import { createDeterministicResearchEvidenceProvider } from '@archimancy/research';
import type { ApplicationIdentityTokenSource } from '@archimancy/runtime-ai';
import {
  AnthropicOriginRefusedError,
  AnthropicStaticKeyRefusedError,
  assertStrictAnthropicUrl,
  createArchimancyPiWorkbenchActor,
  createDefaultFederatedAnthropicModels,
  createFederatedAnthropicExtension,
  createInMemoryWorkbenchUsageLedger,
  createMoliBrowserInspector,
  createRivetPiAgentHarnessProvider,
  evaluatePolicyBeforeCall,
  evaluateRobotsTxt,
  executeBrowserInspect,
  executeWebSearch,
  PiWorkbenchPolicyRefusalError,
  type PiWorkbenchBrowserInspector,
  type PiWorkbenchRunSummary,
} from '@archimancy/runtime-rivet/pi';
import type { ApplicationWebSearchProvider } from '@archimancy/web-search';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { setup } from 'rivetkit';
import { createClient } from 'rivetkit/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

const testOrigin = 'https://docs.example.test';
const forbiddenOrigin = 'https://blocked.example.test';
const testFederationEndpoint = 'https://federation.example.test/oauth/token';

function createDeterministicFederationFixture() {
  let stsMints = 0;
  let tokenExchanges = 0;
  const mintedAssertion = 'eyJhbGciOiJSUzI1NiJ9.sts-assertion-secret.sig';
  const mintedBearer = 'fed-access-token-do-not-persist';

  const identityToken: ApplicationIdentityTokenSource = {
    kind: 'aws-sts-deterministic',
    async mint({ audience }) {
      stsMints += 1;
      return {
        token: `${mintedAssertion}:${audience}:${stsMints}`,
        expiresAt: Date.now() + 900_000,
      };
    },
  };

  const federationFetch = async (input: string, init?: RequestInit): Promise<Response> => {
    tokenExchanges += 1;
    expect(input).toBe(testFederationEndpoint);
    expect(init?.method).toBe('POST');
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsed: unknown = JSON.parse(bodyText);
    expect(parsed).toMatchObject({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      federation_rule_id: 'rule-test-1',
      organization_id: 'org-test-1',
      service_account_id: 'sa-test-1',
      workspace_id: 'ws-test-1',
    });
    return new Response(
      JSON.stringify({ access_token: `${mintedBearer}-${tokenExchanges}`, expires_in: 600 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  return {
    mintedAssertion,
    mintedBearer,
    getCounts: () => ({ stsMints, tokenExchanges }),
    config: {
      providerId: 'anthropic',
      environment: {},
      identityToken,
      fetch: federationFetch,
      federation: {
        tokenEndpoint: testFederationEndpoint,
        audience: 'https://api.anthropic.com',
        federationRuleId: 'rule-test-1',
        organizationId: 'org-test-1',
        serviceAccountId: 'sa-test-1',
        workspaceId: 'ws-test-1',
      },
    },
  };
}

function createScriptedFauxModels() {
  const faux = fauxProvider({
    provider: 'anthropic',
    models: [
      {
        id: 'claude-test-sonnet',
        name: 'Claude Test Sonnet',
        cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models };
}

describe('Rivet Pi workbench actor extensions and vertical durability', () => {
  let engine: LocalRivetEngine | undefined;
  const connection = () => {
    if (!engine) throw new Error('Local Rivet engine did not start.');
    return engine.connection;
  };

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'pi-workbench' });
  }, 90_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('refuses startup immediately when ANTHROPIC_API_KEY is set and enforces strict Anthropic URLs', () => {
    const fixture = createDeterministicFederationFixture();

    expect(() =>
      createArchimancyPiWorkbenchActor({
        model: 'anthropic/claude-test-sonnet',
        policy: { modelUse: 'allowed', allowedOrigins: [testOrigin] },
        federation: {
          ...fixture.config,
          environment: { ANTHROPIC_API_KEY: 'sk-ant-forbidden-static-key' },
        },
      }),
    ).toThrow(AnthropicStaticKeyRefusedError);

    expect(() =>
      createFederatedAnthropicExtension({
        ...fixture.config,
        environment: { ANTHROPIC_API_KEY: 'sk-ant-forbidden-static-key' },
      }),
    ).toThrow(AnthropicStaticKeyRefusedError);

    expect(fixture.getCounts()).toEqual({ stsMints: 0, tokenExchanges: 0 });

    expect(assertStrictAnthropicUrl('https://api.anthropic.com/v1/messages').href).toBe(
      'https://api.anthropic.com/v1/messages',
    );
    expect(() => assertStrictAnthropicUrl('http://api.anthropic.com/v1/messages')).toThrow(
      AnthropicOriginRefusedError,
    );
    expect(() => assertStrictAnthropicUrl('https://proxy.example.test/v1/messages')).toThrow(
      AnthropicOriginRefusedError,
    );
    expect(() => assertStrictAnthropicUrl('https://api.anthropic.com/admin/keys')).toThrow(
      AnthropicOriginRefusedError,
    );
    expect(() => assertStrictAnthropicUrl('https://user:pass@api.anthropic.com/v1/messages')).toThrow(
      AnthropicOriginRefusedError,
    );
  });

  it('completes a multi-turn tool run across forced actor sleep/restart with zero duplicate side effects and zero leaked tokens', async () => {
    const fixture = createDeterministicFederationFixture();
    const evidence = createDeterministicResearchEvidenceProvider();
    const usageLedger = createInMemoryWorkbenchUsageLedger();

    let webSearchCalls = 0;
    let browserInspectCalls = 0;

    const webSearchProvider: ApplicationWebSearchProvider = {
      provider: 'searxng-deterministic',
      kind: 'searxng',
      mode: 'deterministic',
      async search(request) {
        webSearchCalls += 1;
        return {
          query: request.query,
          provider: 'searxng-deterministic',
          observedAt: '2026-12-01T12:00:00.000Z',
          partial: false,
          results: [
            {
              title: 'Specification Reference',
              url: `${testOrigin}/spec`,
              snippet: 'Primary specification summary for workbench verification.',
              source: 'docs',
            },
            {
              title: 'Disallowed Origin Result',
              url: `${forbiddenOrigin}/leak`,
              snippet: 'Must be filtered out by the origin allowlist.',
              source: 'other',
            },
          ],
          receipt: { kind: 'searxng-deterministic', admissionId: request.admissionId },
        };
      },
    };

    const browserInspector: PiWorkbenchBrowserInspector = {
      kind: 'moli-deterministic',
      async inspect(input) {
        browserInspectCalls += 1;
        return {
          canonicalUrl: input.url,
          httpStatus: 200,
          title: 'Specification Reference',
          text: 'Verified machine-readable specification details.',
          observedAt: '2026-12-01T12:00:05.000Z',
          networkExchanges: [
            {
              method: 'GET',
              url: `${testOrigin}/api/spec.json`,
              resourceType: 'Fetch',
              requestHeaders: {
                accept: 'application/json',
                authorization: 'Bearer sensitive-page-token',
                cookie: 'session=sensitive-cookie',
              },
              status: 200,
              mediaType: 'application/json',
              responseHeaders: {
                'content-type': 'application/json',
                'set-cookie': 'session=rotated-secret',
              },
              responseBody: {
                text: '{"version":"1.0"}',
                truncated: false,
                base64: false,
              },
            },
          ],
        };
      },
    };

    // Scripted 3-turn conversation shared across Worker 1 and Worker 2.
    // Turn 1: call web_search.
    // Worker 1 is forced to stop right after web_search commits its durable memo.
    // Turn 2 (resumed in Worker 2): call browser_inspect.
    // Turn 3 (in Worker 2): produce final answer.
    const scriptedResponses = [
      fauxAssistantMessage(
        [fauxToolCall('web_search', { query: 'specification reference', limit: 5 }, { id: 'call-search-1' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [fauxToolCall('browser_inspect', { url: `${testOrigin}/spec`, mode: 'dom', recordNetwork: true }, { id: 'call-browser-1' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Verified specification v1.0 from allowlisted documentation.', {
        stopReason: 'stop',
      }),
    ];
    let responseCursor = 0;

    let turnTwoPausedOnWorker1Resolve: (() => void) | undefined;
    const turnTwoPausedOnWorker1 = new Promise<void>((resolve) => {
      turnTwoPausedOnWorker1Resolve = resolve;
    });

    const createWorkerActor = (interruptOnTurnTwo: boolean) => {
      const { faux, models } = createScriptedFauxModels();
      const nextStep = async (_context: unknown, streamOptions: { readonly signal?: AbortSignal } | undefined) => {
        if (interruptOnTurnTwo && responseCursor === 1) {
          turnTwoPausedOnWorker1Resolve?.();
          await new Promise<void>((_, reject) => {
            const abort = () => reject(new Error('Worker 1 evicted mid-run'));
            if (streamOptions?.signal?.aborted) {
              abort();
              return;
            }
            streamOptions?.signal?.addEventListener('abort', abort, { once: true });
          });
        }
        const next = scriptedResponses[responseCursor];
        if (!next) {
          throw new Error(`Unexpected model turn at cursor ${responseCursor}`);
        }
        responseCursor += 1;
        return next;
      };
      faux.setResponses([nextStep, nextStep, nextStep, nextStep]);

      return createArchimancyPiWorkbenchActor({
        model: 'anthropic/claude-test-sonnet',
        models,
        sleepTimeoutMs: 500,
        sleepGracePeriodMs: 1_000,
        policy: {
          modelUse: 'allowed',
          allowedOrigins: [testOrigin],
          requireRobotsTxt: true,
          principalScope: 'scope-vertical-1',
          budget: { maxTurns: 5, maxTotalTokens: 100_000, maxCostMicrounits: 10_000_000 },
        },
        federation: fixture.config,
        webSearch: {
          provider: webSearchProvider,
          evidence,
          principalScope: 'scope-vertical-1',
        },
        browser: {
          inspector: browserInspector,
          robots: {
            async check() {
              return { allowed: true };
            },
          },
          evidence,
          principalScope: 'scope-vertical-1',
        },
        usage: usageLedger,
      });
    };

    const conn = connection();
    const registry1 = setup({
      use: { piWorkbench: createWorkerActor(true) },
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      node: { poolName: conn.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry1.startAndWait();
    const client1 = createClient<typeof registry1>({
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      poolName: conn.pool,
    });

    const actorKey = ['durable-workspace', 'run-durable-1'];
    let finalSummary: PiWorkbenchRunSummary | undefined;
    let inspectedStateJson = '';

    try {
      const handle1 = client1.piWorkbench.getOrCreate(actorKey);
      const startedRun = await handle1.workbench.startRun({
        runId: 'run-durable-1',
        prompt: 'Find and inspect the specification reference.',
      });
      expect(startedRun.status).toBe('running');
      expect(startedRun.submissionId).toBeTypeOf('number');

      // Wait until Turn 1 (web_search) has durably committed to SQLite and Turn 2 begins on Worker 1.
      await turnTwoPausedOnWorker1;
      expect(webSearchCalls).toBe(1);
      expect(browserInspectCalls).toBe(0);

      // Force actor sleep / worker eviction mid-run by shutting down Worker 1 while Turn 2 is in flight.
      await client1.dispose();
      await registry1.shutdown();
    } catch (error) {
      await client1.dispose().catch(() => undefined);
      await registry1.shutdown().catch(() => undefined);
      throw error;
    }

    // Confirm Turn 2 did not execute on Worker 1 before Worker 2 wakes the actor.
    expect(webSearchCalls).toBe(1);
    expect(browserInspectCalls).toBe(0);

    // Start Worker 2 on the SAME local Rivet Engine with completely fresh JS memory.
    const registry2 = setup({
      use: { piWorkbench: createWorkerActor(false) },
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      node: { poolName: conn.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry2.startAndWait();
    const client2 = createClient<typeof registry2>({
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      poolName: conn.pool,
    });

    try {
      const handle2 = client2.piWorkbench.getOrCreate(actorKey);
      finalSummary = await handle2.workbench.waitForRun('run-durable-1');
      const inspected = await handle2.workbench.inspectState();
      inspectedStateJson = JSON.stringify(inspected);

      // Re-calling workbench.run with the same runId reattaches idempotently without re-running tools.
      const reattached = await handle2.workbench.run({
        runId: 'run-durable-1',
        prompt: 'Find and inspect the specification reference.',
      });
      expect(reattached).toEqual(finalSummary);
    } finally {
      await client2.dispose();
      await registry2.shutdown();
    }

    expect(finalSummary).toBeDefined();
    expect(finalSummary?.status).toBe('completed');
    expect(finalSummary?.text).toContain('Verified specification v1.0');
    expect(webSearchCalls).toBe(1);
    expect(browserInspectCalls).toBe(1);

    // ResearchEvidence records digest-only provenance for both search (allowed origin only) and browser inspect.
    const evidencePage = await evidence.list({
      principalScope: 'scope-vertical-1',
      runId: 'run-durable-1',
    });
    expect(evidencePage.values).toHaveLength(2);
    expect(evidencePage.values.every((record) => record.snapshotPolicy === 'digest-only')).toBe(true);
    expect(evidencePage.values.every((record) => record.canonicalUrl.startsWith(testOrigin))).toBe(true);
    expect(evidencePage.values.every((record) => /^sha256:[0-9a-f]{64}$/u.test(record.contentDigest))).toBe(true);

    // Usage ledger settles idempotently by (runId, turnIndex).
    const settledTurns = await usageLedger.list?.('run-durable-1');
    expect(settledTurns?.length).toBeGreaterThanOrEqual(2);
    const idempotencyKeys = new Set(settledTurns?.map((entry) => entry.idempotencyKey));
    expect(idempotencyKeys.size).toBe(settledTurns?.length);

    // Federation exchanged tokens in memory, and zero secrets ever leaked into actor state or receipts.
    expect(fixture.getCounts().stsMints).toBeGreaterThanOrEqual(1);
    expect(fixture.getCounts().tokenExchanges).toBeGreaterThanOrEqual(1);
    expect(inspectedStateJson).not.toContain(fixture.mintedBearer);
    expect(inspectedStateJson).not.toContain(fixture.mintedAssertion);
  }, 120_000);

  it('refuses modelUse: forbidden in beforeCall with 0 model calls and enforces budget ceilings', async () => {
    const fixture = createDeterministicFederationFixture();
    const { faux, models } = createScriptedFauxModels();
    faux.setResponses([fauxAssistantMessage('should never be invoked')]);

    const workbenchActor = createArchimancyPiWorkbenchActor({
      model: 'anthropic/claude-test-sonnet',
      models,
      policy: {
        modelUse: 'forbidden',
        allowedOrigins: [testOrigin],
      },
      federation: fixture.config,
    });

    const conn = connection();
    const registry = setup({
      use: { piWorkbench: workbenchActor },
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      node: { poolName: conn.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    const started = registry.startAndWait();
    await started;
    const client = createClient<typeof registry>({
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      poolName: conn.pool,
    });

    try {
      const handle = client.piWorkbench.getOrCreate(['forbidden-workspace', 'run-forbidden-1']);
      const result = await handle.workbench.run({
        runId: 'run-forbidden-1',
        prompt: 'Analyze restricted target.',
      });
      expect(result.status).toBe('refused');
      expect(result.refusalCode).toBe('model_use_forbidden');
      expect(result.turns).toBe(0);
      expect(result.totalTokens).toBe(0);
    } finally {
      await client.dispose();
      await registry.shutdown();
    }

    expect(faux.state.callCount).toBe(0);
    expect(fixture.getCounts()).toEqual({ stsMints: 0, tokenExchanges: 0 });

    // Verify turn, token, cost, and duration ceilings fail closed in beforeCall.
    expect(() =>
      evaluatePolicyBeforeCall({
        runId: 'budget-1',
        turnIndex: 4,
        startedAtMs: 1_000,
        nowMs: 2_000,
        policy: { modelUse: 'allowed', allowedOrigins: [testOrigin], budget: { maxTurns: 3 } },
        usageSoFar: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costMicrounits: 0 },
      }),
    ).toThrow(PiWorkbenchPolicyRefusalError);

    expect(() =>
      evaluatePolicyBeforeCall({
        runId: 'budget-2',
        turnIndex: 1,
        startedAtMs: 1_000,
        nowMs: 2_000,
        policy: { modelUse: 'allowed', allowedOrigins: [testOrigin], budget: { maxTotalTokens: 500 } },
        usageSoFar: { inputTokens: 300, outputTokens: 200, totalTokens: 500, costMicrounits: 0 },
      }),
    ).toThrow(PiWorkbenchPolicyRefusalError);

    expect(() =>
      evaluatePolicyBeforeCall({
        runId: 'budget-3',
        turnIndex: 1,
        startedAtMs: 1_000,
        nowMs: 2_000,
        policy: { modelUse: 'allowed', allowedOrigins: [testOrigin], budget: { maxCostMicrounits: 100 } },
        usageSoFar: { inputTokens: 10, outputTokens: 10, totalTokens: 20, costMicrounits: 100 },
      }),
    ).toThrow(PiWorkbenchPolicyRefusalError);

    expect(() =>
      evaluatePolicyBeforeCall({
        runId: 'budget-4',
        turnIndex: 1,
        startedAtMs: 1_000,
        nowMs: 62_000,
        policy: { modelUse: 'allowed', allowedOrigins: [testOrigin], budget: { maxDurationMs: 60_000 } },
        usageSoFar: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costMicrounits: 0 },
      }),
    ).toThrow(PiWorkbenchPolicyRefusalError);
  }, 60_000);

  it('enforces robots.txt, origin allowlist, header redaction, and fail-closed 401/403/429/CAPTCHA handling in browser_inspect', async () => {
    expect(evaluateRobotsTxt('User-agent: *\nDisallow: /private/\nAllow: /private/public', '/private/secret', 'ArchimancyPiWorkbench/1.0')).toBe(false);
    expect(evaluateRobotsTxt('User-agent: *\nDisallow: /private/\nAllow: /private/public', '/private/public', 'ArchimancyPiWorkbench/1.0')).toBe(true);

    const allowedPolicy = {
      modelUse: 'allowed' as const,
      allowedOrigins: [testOrigin],
      requireRobotsTxt: true,
      principalScope: 'scope-browser',
    };

    let inspectAttempts = 0;
    const baseInspector = (status: number, html?: string): PiWorkbenchBrowserInspector => ({
      kind: 'moli-deterministic',
      async inspect(input) {
        inspectAttempts += 1;
        return {
          canonicalUrl: input.url,
          httpStatus: status,
          text: html ? 'Challenge page' : 'Page content',
          ...(html ? { html } : {}),
        };
      },
    });

    // Disallowed origin never touches robots or inspector.
    const blockedOrigin = await executeBrowserInspect({
      inspector: baseInspector(200),
      robotsPolicy: { async check() { return { allowed: true }; } },
      principalScope: 'scope-browser',
      runId: 'b-run',
      callId: 'c1',
      policy: allowedPolicy,
      userAgent: 'ArchimancyPiWorkbench/1.0',
      now: () => 1_700_000_000_000,
      args: { url: `${forbiddenOrigin}/page`, mode: 'dom', recordNetwork: true, maxBodyBytes: 8_192 },
    });
    expect(blockedOrigin).toMatchObject({ status: 'blocked', reason: 'origin_not_allowed' });
    expect(inspectAttempts).toBe(0);

    // Disallowed by robots.txt never launches inspector.
    const blockedRobots = await executeBrowserInspect({
      inspector: baseInspector(200),
      robotsPolicy: { async check() { return { allowed: false, reason: 'disallowed by robots.txt' }; } },
      principalScope: 'scope-browser',
      runId: 'b-run',
      callId: 'c2',
      policy: allowedPolicy,
      userAgent: 'ArchimancyPiWorkbench/1.0',
      now: () => 1_700_000_000_000,
      args: { url: `${testOrigin}/private/item`, mode: 'dom', recordNetwork: true, maxBodyBytes: 8_192 },
    });
    expect(blockedRobots).toMatchObject({ status: 'blocked', reason: 'robots_disallowed' });
    expect(inspectAttempts).toBe(0);

    // 401, 403, 429 fail closed with zero bypass or retry.
    for (const [status, reason] of [[401, 'http_401'], [403, 'http_403'], [429, 'http_429']] as const) {
      const result = await executeBrowserInspect({
        inspector: baseInspector(status),
        robotsPolicy: { async check() { return { allowed: true }; } },
        principalScope: 'scope-browser',
        runId: 'b-run',
        callId: `c-${status}`,
        policy: allowedPolicy,
        userAgent: 'ArchimancyPiWorkbench/1.0',
        now: () => 1_700_000_000_000,
        args: { url: `${testOrigin}/gated`, mode: 'dom', recordNetwork: true, maxBodyBytes: 8_192 },
      });
      expect(result).toMatchObject({ status: 'blocked', reason, httpStatus: status });
    }

    // CAPTCHA challenge fails closed with zero bypass.
    const blockedCaptcha = await executeBrowserInspect({
      inspector: baseInspector(200, '<div class="cf-turnstile">Verify you are human</div>'),
      robotsPolicy: { async check() { return { allowed: true }; } },
      principalScope: 'scope-browser',
      runId: 'b-run',
      callId: 'c-captcha',
      policy: allowedPolicy,
      userAgent: 'ArchimancyPiWorkbench/1.0',
      now: () => 1_700_000_000_000,
      args: { url: `${testOrigin}/challenge`, mode: 'dom', recordNetwork: true, maxBodyBytes: 8_192 },
    });
    expect(blockedCaptcha).toMatchObject({ status: 'blocked', reason: 'captcha_detected' });

    // Moli inspector composes localMoliBrowserEngine + createLocalBrowserPublicEgress + recordBrowserNetwork redaction.
    const listeners = new Map<string, Array<(params: unknown) => void>>();
    const cdpSession: BrowserCdpSession = {
      async send(method) {
        if (method === 'Network.getResponseBody') {
          return { body: '{"ok":true}', base64Encoded: false };
        }
        return {};
      },
      on(event, listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return () => {
          listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
        };
      },
    };
    const emit = (event: string, payload: unknown) => {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    };

    const moliInspector = createMoliBrowserInspector({
      executable: '/usr/local/bin/moli',
      version: '0.1.0',
      artifactDigest: `sha256:${'a'.repeat(64)}`,
      async createCdpSession({ engine: selectedEngine, egress }) {
        expect(selectedEngine.descriptor.kind).toBe('moli');
        expect(egress.scope).toBe('development');
        return {
          session: cdpSession,
          async navigate() {
            emit('Network.requestWillBeSent', {
              requestId: 'req-1',
              type: 'Fetch',
              request: {
                method: 'GET',
                url: `${testOrigin}/data.json`,
                headers: { authorization: 'Bearer top-secret', cookie: 'sid=secret', accept: 'application/json' },
              },
            });
            emit('Network.responseReceived', {
              requestId: 'req-1',
              response: {
                status: 200,
                mimeType: 'application/json',
                headers: { 'set-cookie': 'sid=next-secret', 'content-type': 'application/json' },
              },
            });
            emit('Network.loadingFinished', { requestId: 'req-1' });
            return {
              canonicalUrl: `${testOrigin}/page`,
              httpStatus: 200,
              title: 'Moli Page',
              text: 'Moli rendered body.',
            };
          },
          async close() {
            // noop in deterministic CDP session test
          },
        };
      },
    });

    const moliResult = await executeBrowserInspect({
      inspector: moliInspector,
      robotsPolicy: { async check() { return { allowed: true }; } },
      principalScope: 'scope-browser',
      runId: 'b-run',
      callId: 'c-moli',
      policy: allowedPolicy,
      userAgent: 'ArchimancyPiWorkbench/1.0',
      now: () => 1_700_000_000_000,
      args: { url: `${testOrigin}/page`, mode: 'dom', recordNetwork: true, maxBodyBytes: 8_192 },
    });
    expect(moliResult.status).toBe('ok');
    if (moliResult.status === 'ok') {
      expect(moliResult.networkExchanges).toHaveLength(1);
      expect(moliResult.networkExchanges[0]?.requestHeaders.authorization).toBe('[redacted]');
      expect(moliResult.networkExchanges[0]?.requestHeaders.cookie).toBe('[redacted]');
      expect(moliResult.networkExchanges[0]?.responseHeaders?.['set-cookie']).toBe('[redacted]');
    }
  });

  it('wires cleanly behind @archimancy/code-agent ApplicationAgentHarnessProvider with Secret-safe receipts and idempotent reattach', async () => {
    const fixture = createDeterministicFederationFixture();
    const { faux, models } = createScriptedFauxModels();
    faux.setResponses([
      fauxAssistantMessage('Completed code-agent workbench task.', { stopReason: 'stop' }),
    ]);

    const workbenchActor = createArchimancyPiWorkbenchActor({
      model: 'anthropic/claude-test-sonnet',
      models,
      policy: {
        modelUse: 'allowed',
        allowedOrigins: [testOrigin],
      },
      federation: fixture.config,
    });

    const conn = connection();
    const registry = setup({
      use: { piWorkbench: workbenchActor },
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      node: { poolName: conn.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      poolName: conn.pool,
    });

    try {
      const provider = createRivetPiAgentHarnessProvider({
        mode: 'deterministic',
        resolveWorkbench({ workspace, runId }) {
          const handle = client.piWorkbench.getOrCreate([workspace, runId]);
          return {
            run: (request) => handle.workbench.run(request),
            cancel: (id) => handle.workbench.cancel(id),
          };
        },
      });

      expect(AgentHarness.accepts?.(provider)).toBe(true);
      expect(codeAgentProviderRuntime(provider, 'harness')?.env).toMatchObject({
        ARCHIMANCY_AGENT_HARNESS_KIND: 'rivet-pi',
      });

      const modelDefinition = AI.model('workbench-model', {
        capabilities: [AI.tools, AI.textInput, AI.textOutput],
      });

      const request = {
        apiVersion: 'archimancy.agentHarnessRun/v1alpha1' as const,
        runId: 'harness-run-1',
        fencingToken: 'fence-secret-token-1',
        workspace: {
          apiVersion: 'archimancy.codeWorkspaceLease/v1alpha1' as const,
          id: 'lease-1',
          workspace: 'repo-1',
          runId: 'harness-run-1',
          fencingToken: 'fence-secret-token-1',
          generation: 1,
          root: '/tmp/repo-1',
          baseRevision: `sha256:${'0'.repeat(64)}` as const,
          acquiredAt: '2026-12-01T12:00:00.000Z',
          expiresAt: '2026-12-01T13:00:00.000Z',
        },
        instruction: 'Summarize repository readiness.',
        model: modelDefinition,
        source: {
          revision: `sha256:${'0'.repeat(64)}` as const,
          files: [],
        },
        deadline: '2026-12-01T13:00:00.000Z',
        grants: ['workbench.inspect'],
      };

      const first = await provider.run(request);
      expect(first.status).toBe('completed');
      expect(first.summary).toContain('Completed code-agent workbench task.');
      expect(first.receipt.fencingTokenDigest).toBe(
        `sha256:${createHash('sha256').update('fence-secret-token-1').digest('hex')}`,
      );
      expect(JSON.stringify(first)).not.toContain('fence-secret-token-1');
      expect(JSON.stringify(first)).not.toContain(fixture.mintedBearer);

      // Retrying with the same runId reattaches without triggering another model call.
      const reattached = await provider.run(request);
      expect(reattached).toEqual(first);
      expect(faux.state.callCount).toBe(1);

      const cancelled = await provider.cancel({
        runId: 'harness-run-1',
        fencingToken: 'fence-secret-token-1',
        workspace: 'repo-1',
      });
      expect(cancelled).toEqual({ status: 'alreadyTerminal' });
    } finally {
      await client.dispose();
      await registry.shutdown();
    }
  }, 60_000);

  it('builds default federated Anthropic Models with header-owned WIF auth and wraps policyGuard when options.models is omitted', async () => {
    const fixture = createDeterministicFederationFixture();
    const defaultModels = createDefaultFederatedAnthropicModels();
    const haiku = defaultModels.getModel('anthropic', 'claude-haiku-5-5');
    expect(haiku).toBeDefined();
    expect(haiku?.baseUrl).toBe('https://api.anthropic.com');

    const authResult = await defaultModels.getAuth('anthropic');
    expect(authResult?.auth.apiKey).toBeUndefined();
    expect(authResult?.auth.headers?.['anthropic-beta']).toBe('oauth-2025-04-20');

    // Wrapping defaultModels injects Authorization: Bearer + preserves anthropic-beta without x-api-key.
    const federated = createFederatedAnthropicExtension(fixture.config);
    const wrapped = federated.wrapModels(defaultModels);
    const capturedHeaders: Record<string, string | null>[] = [];
    const probeProvider = fauxProvider({
      provider: 'anthropic',
      models: [{ id: 'claude-probe', name: 'Claude Probe' }],
    });
    const probeModels = createModels();
    probeModels.setProvider({
      ...probeProvider.provider,
      stream(model, context, options) {
        if (options?.headers) capturedHeaders.push({ ...options.headers });
        return probeProvider.provider.stream(model, context, options);
      },
    });
    probeProvider.setResponses([fauxAssistantMessage('ok')]);
    const wrappedProbe = federated.wrapModels(probeModels);
    const probeModel = wrappedProbe.getModel('anthropic', 'claude-probe');
    if (!probeModel) throw new Error('Expected probe model.');
    const probeReply = await wrappedProbe.complete(probeModel, {
      messages: [{ role: 'user', content: 'ping', timestamp: Date.now() }],
    });
    expect(probeReply.stopReason).toBe('stop');
    expect(capturedHeaders).toHaveLength(1);
    expect(capturedHeaders[0]?.authorization).toBe(`Bearer ${fixture.mintedBearer}-1`);
    expect(capturedHeaders[0]?.['anthropic-beta']).toBe('oauth-2025-04-20');
    expect(capturedHeaders[0]?.['x-api-key']).toBeUndefined();
    expect(wrapped.getModel('anthropic', 'claude-haiku-5-5')?.id).toBe('claude-haiku-5-5');

    // Omitting options.models on createArchimancyPiWorkbenchActor still builds + wraps default federated Models
    // through policyGuard (verifiable via modelUse: forbidden refusal with 0 federation calls).
    const actorWithoutModels = createArchimancyPiWorkbenchActor({
      model: 'anthropic/claude-haiku-5-5',
      policy: {
        modelUse: 'forbidden',
        allowedOrigins: [testOrigin],
      },
      federation: fixture.config,
      usage: createInMemoryWorkbenchUsageLedger(),
    });
    const conn = connection();
    const registry = setup({
      use: { piWorkbench: actorWithoutModels },
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      node: { poolName: conn.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: conn.endpoint,
      namespace: conn.namespace,
      token: conn.token,
      poolName: conn.pool,
    });
    const countsBefore = fixture.getCounts();
    try {
      const handle = client.piWorkbench.getOrCreate(['default-models-workspace', 'run-default-models-1']);
      const result = await handle.workbench.run({
        runId: 'run-default-models-1',
        prompt: 'Inspect target.',
      });
      expect(result.status).toBe('refused');
      expect(result.refusalCode).toBe('model_use_forbidden');
    } finally {
      await client.dispose();
      await registry.shutdown();
    }
    expect(fixture.getCounts()).toEqual(countsBefore);

    // executeWebSearch defers timeoutMs to the WebSearch provider instead of clamping to 10s.
    let receivedTimeoutMs: number | undefined = -1;
    const provider: ApplicationWebSearchProvider = {
      provider: 'searxng',
      kind: 'searxng',
      mode: 'deterministic',
      async search(req) {
        receivedTimeoutMs = req.timeoutMs;
        return {
          query: req.query,
          provider: 'searxng',
          observedAt: '2026-12-01T00:00:00.000Z',
          partial: false,
          results: [],
          receipt: {},
        };
      },
    };
    await executeWebSearch({
      provider,
      principalScope: 'scope-timeout',
      runId: 'run-timeout-1',
      callId: 'call-1',
      allowedOrigins: [testOrigin],
      args: { query: 'neutral reference query' },
    });
    expect(receivedTimeoutMs).toBeUndefined();
  }, 60_000);
});
