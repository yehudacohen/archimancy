import type { ApplicationIdentityTokenSource } from '@archimancy/runtime-ai';
import {
  browserInspectToolName,
  createArchimancyPiWorkbenchActor,
  type PiWorkbenchActorState,
  type PiWorkbenchBrowserInspector,
  type PiWorkbenchExtraTool,
  type PiWorkbenchExtraToolContext,
  webSearchToolName,
} from '@archimancy/runtime-rivet/pi';
import type { ApplicationWebSearchProvider } from '@archimancy/web-search';
import { describe, expect, it, vi } from 'vitest';

const testOrigin = 'https://docs.example.test';
const testFederationEndpoint = 'https://federation.example.test/oauth/token';

function createFederationConfig() {
  const identityToken: ApplicationIdentityTokenSource = {
    kind: 'aws-sts-deterministic',
    async mint({ audience }) {
      return { token: `assertion:${audience}`, expiresAt: Date.now() + 900_000 };
    },
  };
  return {
    providerId: 'anthropic',
    environment: {},
    identityToken,
    fetch: async () =>
      new Response(JSON.stringify({ access_token: 'fed-token', expires_in: 600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    federation: {
      tokenEndpoint: testFederationEndpoint,
      audience: 'https://api.anthropic.com',
      federationRuleId: 'rule-1',
      organizationId: 'org-1',
      serviceAccountId: 'sa-1',
      workspaceId: 'ws-1',
    },
  };
}

function createSampleTool(name: string): PiWorkbenchExtraTool {
  return {
    description: `Read-only inspection tool ${name}.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
      },
    },
    replay: 'safe',
    async execute(_c, rawArgs) {
      return {
        output: [{ type: 'text', text: JSON.stringify({ tool: name, args: rawArgs }) }],
      };
    },
  };
}

describe('PiWorkbenchActorOptions extraTools hook', () => {
  it('accepts a static extraTools map alongside built-in webSearch and browser tools', () => {
    const webSearchProvider: ApplicationWebSearchProvider = {
      provider: 'deterministic',
      kind: 'searxng',
      mode: 'deterministic',
      async search(request) {
        return {
          query: request.query,
          provider: 'deterministic',
          observedAt: '2026-12-02T12:00:00.000Z',
          partial: false,
          results: [],
          receipt: { kind: 'deterministic', admissionId: request.admissionId },
        };
      },
    };
    const browserInspector: PiWorkbenchBrowserInspector = {
      kind: 'deterministic',
      async inspect(input) {
        return {
          canonicalUrl: input.url,
          httpStatus: 200,
          text: 'ok',
        };
      },
    };

    const actor = createArchimancyPiWorkbenchActor({
      model: 'anthropic/claude-test-sonnet',
      policy: { modelUse: 'allowed', allowedOrigins: [testOrigin] },
      federation: createFederationConfig(),
      webSearch: { provider: webSearchProvider },
      browser: { inspector: browserInspector },
      extraTools: {
        inspect_schema: createSampleTool('inspect_schema'),
        list_fixtures: createSampleTool('list_fixtures'),
      },
    });

    expect(actor).toBeDefined();
  });

  it('passes run policy and onCommitted context to an extraTools factory', async () => {
    const onToolCommitted = vi.fn();
    let capturedContext: PiWorkbenchExtraToolContext | undefined;

    const actor = createArchimancyPiWorkbenchActor({
      model: 'anthropic/claude-test-sonnet',
      policy: {
        modelUse: 'allowed',
        allowedOrigins: [testOrigin],
        principalScope: 'host-inspection',
      },
      federation: createFederationConfig(),
      onToolCommitted,
      extraTools: (context) => {
        capturedContext = context;
        return {
          inspect_snapshot: {
            description: 'Inspect a read-only fixture snapshot.',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
            replay: 'safe',
            async execute(c) {
              const runState = context.getRunPolicy(c);
              runState.recordEvidenceIds(['evidence:extra-1', 'evidence:extra-1']);
              await context.onCommitted?.({
                runId: runState.runId,
                callId: 'call-1',
                toolName: 'inspect_snapshot',
              });
              return { output: [{ type: 'text', text: runState.runId }] };
            },
          },
        };
      },
    });

    expect(actor).toBeDefined();
    expect(capturedContext).toBeDefined();

    const state: PiWorkbenchActorState = {
      activeRunId: 'run-42',
      runs: {
        'run-42': {
          runId: 'run-42',
          status: 'running',
          startedAtMs: 1_700_000_000_000,
          nextTurnIndex: 1,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costMicrounits: 0,
          evidenceIds: [],
          policy: {
            modelUse: 'allowed',
            allowedOrigins: [testOrigin],
            principalScope: 'host-inspection',
          },
        },
      },
    };
    const policy = capturedContext?.getRunPolicy({ actorId: 'actor-1', state });
    expect(policy?.runId).toBe('run-42');
    expect(policy?.policy.principalScope).toBe('host-inspection');
    policy?.recordEvidenceIds(['evidence:extra-1', 'evidence:extra-1', 'evidence:extra-2']);
    expect(state.runs['run-42']?.evidenceIds).toEqual(['evidence:extra-1', 'evidence:extra-2']);

    await capturedContext?.onCommitted?.({
      runId: 'run-42',
      callId: 'call-1',
      toolName: 'inspect_snapshot',
    });
    expect(onToolCommitted).toHaveBeenCalledWith({
      runId: 'run-42',
      callId: 'call-1',
      toolName: 'inspect_snapshot',
    });
  });

  it('refuses reserved built-in tool names, blank names, and invalid tool definitions fail-closed', () => {
    const base = {
      model: 'anthropic/claude-test-sonnet',
      policy: { modelUse: 'allowed' as const, allowedOrigins: [testOrigin] },
      federation: createFederationConfig(),
    };

    expect(() =>
      createArchimancyPiWorkbenchActor({
        ...base,
        extraTools: {
          [webSearchToolName]: createSampleTool('shadow-search'),
        },
      }),
    ).toThrow(/cannot override built-in workbench tool/);

    expect(() =>
      createArchimancyPiWorkbenchActor({
        ...base,
        extraTools: {
          [browserInspectToolName]: createSampleTool('shadow-browser'),
        },
      }),
    ).toThrow(/cannot override built-in workbench tool/);

    expect(() =>
      createArchimancyPiWorkbenchActor({
        ...base,
        extraTools: {
          '  ': createSampleTool('blank'),
        },
      }),
    ).toThrow(/non-empty trimmed string/);

    expect(() =>
      createArchimancyPiWorkbenchActor({
        ...base,
        extraTools: {
          // typecast: intentionally supply an incomplete tool shape to verify fail-closed startup validation.
          broken: {} as unknown as PiWorkbenchExtraTool,
        },
      }),
    ).toThrow(/must provide description and execute/);
  });
});
