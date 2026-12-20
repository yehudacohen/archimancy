// typecast-file-boundary: research orchestration tests use focused provider, actor, AI, and operation doubles to prove boundary validation and recovery.
import { AI } from '@archimancy/ai';
import { asTool } from '@archimancy/ai-tanstack';
import {
  app,
  applicationGraphFor,
  createDeterministicApplicationActorRuntime,
  IdentityProvider,
  installApplicationAgentInvocationRuntimeResolver,
  installApplicationActorRuntimeResolver,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationMutationOperation } from '@archimancy/client';
import { applicationAITextAdapter } from '@archimancy/runtime-ai';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { LocalSourceRetriever, LocalWebSearch, SourceRetriever, WebSearch } from '@archimancy/web-search';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import type {
  ApplicationTanStackToolExecutionContext,
  ApplicationTanStackToolInvocation,
  ApplicationTanStackToolOperation,
} from '@archimancy/ai-tanstack';
import {
  ApplicationResearchAgentError,
  type ApplicationResearchSettleContext,
  LocalResearchEvidence,
  ResearchEvidence,
  researchAgent,
} from '../src/index.js';
import {
  executeApplicationResearchAgent,
  researchPublicationExecution,
} from '../src/agent-runtime.js';

describe('maintained researchAgent composition', () => {
  it('expands search, retrieval, evidence, model, identity, and publication authority into ordinary graph nodes', async () => {
    const application = app('research-agent-proof', {
      spec: type({ profile: "'starter' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.provide(AI, AI.deterministic({ fixture: { response: 'fixture' } }));
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'research-agent-proof',
      subject: 'researcher',
      audience: ['research-agent-proof'],
      catalogRevision: 'catalog-test',
      authorityRevision: 'authority-test',
    }));
    const reports = pgTable('research_reports', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
    });
    const database = application.database.postgres('application', {
      schema: { reports },
      migrations: { path: './drizzle' },
    });
    const Report = application.model(reports, { name: 'ResearchReport', database, access: 'global' });
    const Search = WebSearch.named('research');
    const Retrieve = SourceRetriever.named('research');
    const Evidence = ResearchEvidence.named('research');
    application.profile(application.installation.spec, 'profile')
      .provide(Search)
      .starter(() => LocalWebSearch.deterministic())
      .external(() => LocalWebSearch.deterministic())
      .exhaustive();
    application.profile(application.installation.spec, 'profile')
      .provide(Retrieve)
      .starter(() => LocalSourceRetriever.deterministic({ sources: [] }))
      .external(() => LocalSourceRetriever.deterministic({ sources: [] }))
      .exhaustive();
    application.profile(application.installation.spec, 'profile')
      .provide(Evidence)
      .starter(() => LocalResearchEvidence.deterministic())
      .external(() => LocalResearchEvidence.deterministic())
      .exhaustive();
    const identity = application.serviceIdentity('market-researcher');
    const ResearchRequest = type({ threadId: 'string', question: 'string' });
    const ResearchReport = type({ body: 'string' });
    const Researcher = application.include(researchAgent('market-research.v1', {
      contract: { input: ResearchRequest, output: ResearchReport },
      actor: { key: type('string') },
      identity,
      model: AI.model('research', { capabilities: [AI.chat, AI.tools, AI.streaming] }),
      search: Search,
      retrieve: Retrieve,
      evidence: Evidence,
      publish: Report.create,
    }));
    identity.can(Report.create);

    expect(Researcher).toBeTypeOf('function');
    expect(Researcher.kind).toBe('applicationAgent');
    expect(Researcher.name).toBe('market-research.v1');
    expect(Researcher.specialization).toBe('research');
    expect(Researcher.capabilities).toEqual({
      search: Search.qualification.key,
      retrieve: Retrieve.qualification.key,
      evidence: Evidence.qualification.key,
    });
    const graph = applicationGraphFor(application.composition);
    const agent = graph?.nodes.find((node) => node.kind === 'aiAgent' && node.name === 'market-research.v1');
    expect(agent).toMatchObject({ kind: 'aiAgent' });
    expect(agent?.kind === 'aiAgent' ? agent.providerBindings : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: expect.objectContaining({ member: 'search' }),
          provider: expect.objectContaining({ nodeId: expect.stringContaining('web-search') }),
        }),
        expect.objectContaining({
          operation: expect.objectContaining({ member: 'retrieve' }),
          provider: expect.objectContaining({ nodeId: expect.stringContaining('source-retriever') }),
        }),
        expect.objectContaining({
          operation: expect.objectContaining({ member: 'commit' }),
          provider: expect.objectContaining({ nodeId: expect.stringContaining('research-evidence') }),
        }),
        expect.objectContaining({
          operation: expect.objectContaining({ member: 'linkArtifact' }),
          provider: expect.objectContaining({ nodeId: expect.stringContaining('research-evidence') }),
        }),
      ]),
    );

    const uninstallAgentRuntime = installApplicationAgentInvocationRuntimeResolver(
      () => ({
        async invoke<TInput extends object, TResult>(request: {
          readonly agent: string;
          readonly input: TInput;
          readonly key: string;
          readonly idempotencyKey?: string;
        }): Promise<TResult> {
          expect(request).toMatchObject({
            agent: 'market-research.v1',
            key: 'thread-1',
            input: { threadId: 'thread-1', question: 'What evidence exists?' },
          });
          return {
            status: 'completed',
            value: { body: 'Grounded report' },
            artifact: { id: 'report-1' },
            evidenceIds: ['evidence-1'],
          } as unknown as TResult;
        },
      }),
    );
    try {
      await expect(Researcher({
        threadId: 'thread-1',
        question: 'What evidence exists?',
      })).resolves.toEqual({
        status: 'completed',
        value: { body: 'Grounded report' },
        artifact: { id: 'report-1' },
        evidenceIds: ['evidence-1'],
      });
    } finally {
      uninstallAgentRuntime();
    }

    expect(Researcher.handler).toBeTypeOf('function');
    const previousProfile = process.env.ARCHIMANCY_PROFILE_VARIANT;
    process.env.ARCHIMANCY_PROFILE_VARIANT = 'starter';
    const actorRuntime = createDeterministicApplicationActorRuntime();
    const uninstallActorRuntime = installApplicationActorRuntimeResolver(
      () => actorRuntime,
    );
    try {
      const request = {
        threadId: 'thread-1',
        input: { threadId: 'thread-1', question: 'What evidence exists?' },
        messages: [{ id: 'message-1', role: 'user', parts: [{ type: 'text', content: 'What evidence exists?' }] }],
      } as const;
      const context = {
        runId: 'run-1',
        invocationId: 'invocation-1',
        attemptId: 'attempt-1',
        principal: { id: 'person:one', kind: 'human' } as never,
        admission: {} as never,
        trustedContext: {},
        signal: new AbortController().signal,
        tanstack: {} as never,
      } as const;
      const expected = {
        status: 'failed',
        evidenceIds: [],
        reason: expect.stringContaining('found no sources'),
      };
      await expect(Researcher.handler!(request as never, context as never)).resolves.toEqual(expected);
      // A retry for the same stable run reattaches to actor-owned terminal
      // state and does not need inference or provider execution again.
      await expect(Researcher.handler!(request as never, context as never)).resolves.toEqual(expected);
    } finally {
      uninstallActorRuntime();
      if (previousProfile === undefined) delete process.env.ARCHIMANCY_PROFILE_VARIANT;
      else process.env.ARCHIMANCY_PROFILE_VARIANT = previousProfile;
    }
  });

  it('rejects ambiguous unversioned identities and unbounded policies', () => {
    const options = {
      contract: {
        input: type({ threadId: 'string', question: 'string' }),
        output: type({ body: 'string' }),
      },
      actor: { key: type('string') },
      identity: { kind: 'applicationServiceIdentity' } as never,
      model: AI.model('research', { capabilities: [AI.chat] }),
      search: WebSearch.named('research'),
      retrieve: SourceRetriever.named('research'),
      evidence: ResearchEvidence.named('research'),
      publish: (() => undefined) as never,
    };
    expect(() => researchAgent('research' as never, options)).toThrow(/stable version/u);
    const module = researchAgent('research.v1', { ...options, query: { maximumSources: 100 } });
    const application = app('invalid-research-agent');
    expect(() => module(application as never)).toThrow(/maximumSources/u);
    const invalidSafeSearch = researchAgent('safe-search.v1', {
      ...options,
      query: { safeSearch: 'unsafe' as never },
    });
    expect(() => invalidSafeSearch(application as never)).toThrow(/safeSearch/u);
  });
});

describe('research publication evidence linkage', () => {
  const principal = { id: 'person:one', kind: 'human' } as unknown as ApplicationTanStackToolInvocation['principal'];
  const invocation: ApplicationTanStackToolInvocation = {
    principal,
    invocationId: 'invocation-1',
    attemptId: 'attempt-1',
    providerToolCallId: 'tool-call-1',
  };

  it('links committed evidence before returning a successful publication result', async () => {
    const events: string[] = [];
    const execution: ApplicationTanStackToolExecutionContext = {
      principal,
      invocationId: 'invocation-1',
      attemptId: 'attempt-1',
      async invoke<TInput, TOutput>() {
        events.push('publish');
        return { value: { id: 'artifact-1' } } as TOutput;
      },
    };
    const wrapped = researchPublicationExecution({
      execution,
      publicationOperationId: 'archimancy://models/ResearchReport/operations/create',
      principalScope: 'workspace:one',
      runId: 'run-1',
      evidenceIds: ['evidence-1', 'evidence-2'],
      async linkArtifact(input) {
        events.push('link');
        expect(input).toEqual({
          principalScope: 'workspace:one',
          runId: 'run-1',
          artifactId: 'artifact-1',
          evidenceIds: ['evidence-1', 'evidence-2'],
          claims: [{
            claim: 'Grounded report',
            evidenceIds: ['evidence-1', 'evidence-2'],
          }],
        });
        return {
          apiVersion: 'archimancy.researchArtifactEvidence/v1alpha1',
          id: 'link-1',
          ...input,
          linkedAt: '2026-08-31T00:00:00.000Z',
        };
      },
    });

    const result = await wrapped.invoke(
      toolOperation('archimancy://models/ResearchReport/operations/create'),
      { title: 'Grounded report' },
      invocation,
    );
    expect(result).toEqual({ value: { id: 'artifact-1' } });
    expect(events).toEqual(['publish', 'link']);
  });

  it('does not link supporting tools and fails closed for an unidentifiable publication', async () => {
    let links = 0;
    const execution: ApplicationTanStackToolExecutionContext = {
      principal,
      invocationId: 'invocation-1',
      attemptId: 'attempt-1',
      async invoke<TInput, TOutput>(
        operation: ApplicationTanStackToolOperation<TInput, TOutput>,
      ) {
        return (operation.operation.id.endsWith('/search')
          ? { values: [] }
          : { accepted: true }) as TOutput;
      },
    };
    const wrapped = researchPublicationExecution({
      execution,
      publicationOperationId: 'archimancy://models/ResearchReport/operations/create',
      principalScope: 'workspace:one',
      runId: 'run-1',
      evidenceIds: ['evidence-1'],
      async linkArtifact() {
        links += 1;
        throw new Error('must not be reached');
      },
    });

    await expect(wrapped.invoke(
      toolOperation('archimancy://models/ResearchReport/operations/search'),
      {},
      invocation,
    )).resolves.toEqual({ values: [] });
    await expect(wrapped.invoke(
      toolOperation('archimancy://models/ResearchReport/operations/create'),
      { body: 'report' },
      invocation,
    )).rejects.toMatchObject({ code: 'RESEARCH_EVIDENCE_INCOMPLETE' });
    expect(links).toBe(0);
  });

  it('does not report publication success when durable evidence linkage fails', async () => {
    const execution: ApplicationTanStackToolExecutionContext = {
      principal,
      invocationId: 'invocation-1',
      attemptId: 'attempt-1',
      async invoke<TInput, TOutput>() {
        return { id: 'artifact-1' } as TOutput;
      },
    };
    const wrapped = researchPublicationExecution({
      execution,
      publicationOperationId: 'publish',
      principalScope: 'workspace:one',
      runId: 'run-1',
      evidenceIds: ['evidence-1'],
      async linkArtifact() {
        throw new Error('evidence store unavailable');
      },
    });

    await expect(wrapped.invoke(
      toolOperation('publish'),
      { body: 'report' },
      invocation,
    )).rejects.toThrow('evidence store unavailable');
  });
});

describe('actor-backed research execution', () => {
  it('reattaches after a lost checkpoint response and returns one typed completed terminal', async () => {
    const Publish = createApplicationMutationOperation<
      { readonly body: string },
      { readonly id: string }
    >({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: 'archimancy://models/ResearchReport/operations/create',
      model: 'ResearchReport',
      name: 'create',
      operation: 'create',
      transport: 'command',
    }, undefined, {
      input: type({ body: 'string' }),
      output: type({ id: 'string' }),
    });
    const search = LocalWebSearch.deterministic({ results: [{
      title: 'Primary evidence',
      url: 'https://evidence.example.test/report',
      snippet: 'A bounded rollout reduced failures.',
      source: 'Evidence Lab',
    }] });
    const retrieve = LocalSourceRetriever.deterministic({ sources: [{
      requestedUrl: 'https://evidence.example.test/report',
      canonicalUrl: 'https://evidence.example.test/report',
      mediaType: 'text/plain',
      text: 'A bounded rollout reduced failures in the observed cohort.',
      contentDigest: `sha256:${'a'.repeat(64)}`,
      sizeBytes: 58,
      retrievedAt: '2026-08-31T00:00:00.000Z',
      provider: 'fixture',
      receipt: {
        retrievalId: 'research-run-1:source:1',
        idempotencyKey: 'research-run-1:source:1',
        redirects: [],
        networkPolicy: 'fixture',
        contentPolicy: 'text-only',
      },
    }] });
    const evidence = LocalResearchEvidence.deterministic();
    const settled: object[] = [];
    const checkpoints: { readonly phase: string; readonly progress: object }[] = [];
    let loseFirstSearchCheckpointResponse = true;
    const execute = () => executeApplicationResearchAgent(
      {
        threadId: 'research-thread-1',
        input: { threadId: 'research-thread-1', question: 'What rollout evidence exists?' },
        messages: [],
      },
      {
        runId: 'research-run-1',
        invocationId: 'research-invocation-1',
        attemptId: 'research-attempt-1',
        principal: { id: 'person:one', kind: 'human' } as never,
        admission: {} as never,
        trustedContext: { workspaceId: 'workspace:one' },
        signal: new AbortController().signal,
        tanstack: {
          adapter: applicationAITextAdapter({
            kind: 'deterministic',
            response: 'Grounded synthesis complete.',
            structuredResponse: { body: 'Bounded rollout evidence is favorable.' },
            tool: { input: { body: 'Bounded rollout evidence is favorable.' } },
          }),
          tools: [asTool(Publish)],
          persistence: memoryPersistence(),
          execution: {
            principal: { id: 'person:one', kind: 'human' } as never,
            invocationId: 'research-invocation-1',
            attemptId: 'research-attempt-1',
            async invoke() { return { id: 'artifact-1' } as never; },
          },
        },
      },
      {
        name: 'market-research.v1',
        query: {
          maximumResults: 8,
          maximumSources: 4,
          maximumConcurrency: 2,
          timeoutMs: 5_000,
          safeSearch: 'moderate',
        },
        context: {
          maximumCharacters: 100_000,
          maximumCharactersPerSource: 25_000,
          snapshotPolicy: 'digest-only',
        },
        publicationOperationId: Publish.operation.id,
      },
      {
        searchSources: search.search,
        retrieveSource: retrieve.retrieve,
        commitEvidence: evidence.commit,
        linkArtifact: evidence.linkArtifact,
        async beginResearchRun() { return { state: 'execute' }; },
        async checkpointResearchRun(_key, input) {
          checkpoints.push({ phase: input.phase, progress: input.progress });
          if (input.phase === 'searched' && loseFirstSearchCheckpointResponse) {
            loseFirstSearchCheckpointResponse = false;
            throw new Error('checkpoint response lost after commit');
          }
          return { committed: true };
        },
        async settleResearchRun(_key, input) {
          settled.push(input.terminal);
          return { committed: true };
        },
        outputSchema: {
          type: 'object',
          properties: { body: { type: 'string' } },
          required: ['body'],
          additionalProperties: false,
        },
      },
    );

    await expect(execute()).rejects.toThrow('checkpoint response lost after commit');
    expect(settled).toEqual([]);
    const result = await execute();
    expect(result).toEqual({
      status: 'completed',
      value: { body: 'Bounded rollout evidence is favorable.' },
      artifact: { id: 'artifact-1' },
      evidenceIds: [expect.stringMatching(/^evidence_/)],
    });
    expect(settled).toEqual([result]);
    expect(checkpoints.map(({ phase }) => phase)).toEqual([
      'searched',
      'searched',
      'evidence-committed',
      'synthesizing',
    ]);
    await expect(evidence.list({ principalScope: 'workspaceId:workspace:one', runId: 'research-run-1' }))
      .resolves.toMatchObject({ values: [expect.objectContaining({ id: expect.any(String) })] });
  });

  it('accepts an application.workflow(...) handle directly as researchAgent publish tool and TanStack tool', () => {
    const application = app('research-agent-workflow-publish', {
      spec: type({ profile: "'starter'" }),
      status: type({ ready: 'boolean' }),
    });
    application.provide(AI, AI.deterministic({ fixture: { response: 'fixture' } }));
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'research-agent-workflow-publish',
      subject: 'researcher',
      audience: ['research-agent-workflow-publish'],
      catalogRevision: 'catalog-test',
      authorityRevision: 'authority-test',
    }));
    const reports = pgTable('research_workflow_reports', {
      id: text('id').primaryKey(),
    });
    const database = application.database.postgres('application', {
      schema: { reports },
      migrations: { path: './drizzle' },
    });
    application.model(reports, { name: 'ResearchWorkflowReport', database, access: 'global' });

    const Search = WebSearch.named('research');
    const Retrieve = SourceRetriever.named('research');
    const Evidence = ResearchEvidence.named('research');
    application.profile('starter', (profile) => {
      profile.provide(Search, LocalWebSearch.deterministic());
      profile.provide(Retrieve, LocalSourceRetriever.deterministic({ sources: [] }));
      profile.provide(Evidence, LocalResearchEvidence.deterministic());
    });

    const PublishFindings = application.workflow(
      'research.publish-findings.v1',
      {
        input: type({ summary: 'string', evidenceIds: 'string[]' }),
        output: type({ id: 'string' }),
      },
      async () => ({ id: 'finding-1' }),
    );
    const identity = application.serviceIdentity('workflow-researcher');
    identity.can(PublishFindings);

    const Researcher = application.include(researchAgent('workflow-research.v1', {
      contract: {
        input: type({ threadId: 'string', question: 'string' }),
        output: type({ summary: 'string' }),
      },
      actor: { key: type('string') },
      identity,
      model: AI.model('research', { capabilities: [AI.chat, AI.tools, AI.streaming] }),
      search: Search,
      retrieve: Retrieve,
      evidence: Evidence,
      publish: PublishFindings,
    }));

    expect(Researcher.specialization).toBe('research');
    const graph = applicationGraphFor(application.composition);
    const agent = graph?.nodes.find((node) => node.kind === 'aiAgent' && node.name === 'workflow-research.v1');
    if (agent?.kind !== 'aiAgent') throw new Error('Expected aiAgent node.');
    expect(agent.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({
        operationId: 'archimancy://workflows/research.publish-findings.v1/operations/start',
        graphNode: { nodeId: 'workflow.research.publish-findings.v1' },
      }),
    ]));

    const adapted = asTool(PublishFindings);
    expect(adapted.metadata).toMatchObject({
      archimancy: {
        operationId: 'archimancy://workflows/research.publish-findings.v1/operations/start',
      },
    });
  });

  it('enforces beforeCall policy rejection with zero provider/model calls and settles deterministically', async () => {
    const Publish = createApplicationMutationOperation<{ readonly body: string }, { readonly id: string }>({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: 'archimancy://models/ResearchReport/operations/create',
      model: 'ResearchReport',
      name: 'create',
      operation: 'create',
      transport: 'command',
    }, undefined, {
      input: type({ body: 'string' }),
      output: type({ id: 'string' }),
    });
    let began = 0;
    let searched = 0;
    let retrieved = 0;
    let committed = 0;
    let linked = 0;
    let invokedTool = 0;
    const seenOrigins: string[][] = [];
    const settledEvents: ApplicationResearchSettleContext<Readonly<Record<string, unknown>>, object, unknown>[] = [];

    await expect(
      executeApplicationResearchAgent(
        {
          threadId: 'policy-thread-1',
          input: {
            threadId: 'policy-thread-1',
            question: 'Inspect restricted vendor documentation',
            allowedOrigins: ['https://Forbidden.Example.Test/docs', 'https://allowed.example.test'],
          },
          messages: [],
        },
        {
          runId: 'policy-run-1',
          invocationId: 'policy-inv-1',
          attemptId: 'policy-att-1',
          principal: { id: 'person:one', kind: 'human' } as never,
          admission: {} as never,
          trustedContext: { workspaceId: 'ws-policy' },
          signal: new AbortController().signal,
          tanstack: {
            adapter: applicationAITextAdapter({
              kind: 'deterministic',
              response: 'must not run',
              structuredResponse: { body: 'must not run' },
            }),
            tools: [asTool(Publish)],
            persistence: memoryPersistence(),
            execution: {
              principal: { id: 'person:one', kind: 'human' } as never,
              invocationId: 'policy-inv-1',
              attemptId: 'policy-att-1',
              async invoke() {
                invokedTool += 1;
                return { id: 'artifact-never' } as never;
              },
            },
          },
        },
        {
          name: 'policy-research.v1',
          query: {
            maximumResults: 4,
            maximumSources: 2,
            maximumConcurrency: 2,
            timeoutMs: 5_000,
            safeSearch: 'moderate',
          },
          context: {
            maximumCharacters: 50_000,
            maximumCharactersPerSource: 10_000,
            snapshotPolicy: 'digest-only',
          },
          publicationOperationId: Publish.operation.id,
        },
        {
          async searchSources() {
            searched += 1;
            throw new Error('search must not execute');
          },
          async retrieveSource() {
            retrieved += 1;
            throw new Error('retrieve must not execute');
          },
          async commitEvidence() {
            committed += 1;
            throw new Error('commit must not execute');
          },
          async linkArtifact() {
            linked += 1;
            throw new Error('link must not execute');
          },
          async beginResearchRun() {
            began += 1;
            return { state: 'execute' };
          },
          async checkpointResearchRun() {
            return { committed: true };
          },
          async settleResearchRun() {
            return { committed: true };
          },
          outputSchema: {
            type: 'object',
            properties: { body: { type: 'string' } },
            required: ['body'],
            additionalProperties: false,
          },
          beforeCall(ctx) {
            seenOrigins.push([...ctx.targetOrigins]);
            if (ctx.targetOrigins.includes('https://forbidden.example.test')) {
              return {
                allow: false,
                code: 'origin.forbidden',
                reason: 'Target origin is prohibited by policy.',
              };
            }
            return { allow: true };
          },
          onSettle(ctx) {
            settledEvents.push(ctx);
          },
        },
      ),
    ).rejects.toMatchObject({
      name: 'ApplicationResearchAgentError',
      code: 'RESEARCH_CALL_REJECTED',
      rejectionCode: 'origin.forbidden',
      message: 'Target origin is prohibited by policy.',
    });

    expect(seenOrigins).toEqual([['https://forbidden.example.test', 'https://allowed.example.test']]);
    expect({ began, searched, retrieved, committed, linked, invokedTool }).toEqual({
      began: 0,
      searched: 0,
      retrieved: 0,
      committed: 0,
      linked: 0,
      invokedTool: 0,
    });
    expect(settledEvents).toHaveLength(1);
    expect(settledEvents[0]).toMatchObject({
      outcome: 'rejected',
      admitted: false,
      reattached: false,
      aborted: false,
      usage: {
        searchCalls: 0,
        retrievalCalls: 0,
        evidenceCommitted: 0,
        modelCalls: 0,
        toolCalls: 0,
      },
      toolCalls: [],
      evidenceIds: [],
    });
  });

  it('filters retrieval origins from beforeCall and reports exact usage, tool outcomes, and state to onSettle across success, error, and abort', async () => {
    const Publish = createApplicationMutationOperation<{ readonly body: string }, { readonly id: string }>({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: 'archimancy://models/ResearchReport/operations/create',
      model: 'ResearchReport',
      name: 'create',
      operation: 'create',
      transport: 'command',
    }, undefined, {
      input: type({ body: 'string' }),
      output: type({ id: 'string' }),
    });
    const policy = {
      name: 'settled-research.v1',
      query: {
        maximumResults: 8,
        maximumSources: 4,
        maximumConcurrency: 2,
        timeoutMs: 5_000,
        safeSearch: 'moderate' as const,
      },
      context: {
        maximumCharacters: 100_000,
        maximumCharactersPerSource: 25_000,
        snapshotPolicy: 'digest-only' as const,
      },
      publicationOperationId: Publish.operation.id,
    };
    const outputSchema = {
      type: 'object',
      properties: { body: { type: 'string' } },
      required: ['body'],
      additionalProperties: false,
    };
    const search = LocalWebSearch.deterministic({
      results: [
        {
          title: 'Allowed source',
          url: 'https://docs.example.test/spec',
          snippet: 'Public specification',
          source: 'Example Docs',
        },
        {
          title: 'Disallowed source',
          url: 'https://blocked.example.test/private',
          snippet: 'Disallowed origin',
          source: 'Blocked',
        },
      ],
    });
    const retrievedUrls: string[] = [];
    const baseRetrieve = LocalSourceRetriever.deterministic({
      sources: [{
        requestedUrl: 'https://docs.example.test/spec',
        canonicalUrl: 'https://docs.example.test/spec',
        mediaType: 'text/plain',
        text: 'Public specification text.',
        contentDigest: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 26,
        retrievedAt: '2026-08-31T00:00:00.000Z',
        provider: 'fixture',
        receipt: {
          retrievalId: 'settled-run-1:source:1',
          idempotencyKey: 'settled-run-1:source:1',
          redirects: [],
          networkPolicy: 'fixture',
          contentPolicy: 'text-only',
        },
      }],
    });
    const evidence = LocalResearchEvidence.deterministic();

    // 1. Success path with allowedOrigins filter & reservation state handoff
    const successSettlements: ApplicationResearchSettleContext<Readonly<Record<string, unknown>>, object, unknown>[] = [];
    const completed = await executeApplicationResearchAgent(
      {
        threadId: 'settled-thread-1',
        input: { threadId: 'settled-thread-1', question: 'Find public specification' },
        messages: [],
      },
      {
        runId: 'settled-run-1',
        invocationId: 'settled-inv-1',
        attemptId: 'settled-att-1',
        principal: { id: 'person:one', kind: 'human' } as never,
        admission: {} as never,
        trustedContext: { workspaceId: 'ws-one' },
        signal: new AbortController().signal,
        tanstack: {
          adapter: applicationAITextAdapter({
            kind: 'deterministic',
            response: 'Done.',
            structuredResponse: { body: 'Specification verified.' },
            tool: { input: { body: 'Specification verified.' } },
          }),
          tools: [asTool(Publish)],
          persistence: memoryPersistence(),
          execution: {
            principal: { id: 'person:one', kind: 'human' } as never,
            invocationId: 'settled-inv-1',
            attemptId: 'settled-att-1',
            async invoke() {
              return { id: 'artifact-settled-1' } as never;
            },
          },
        },
      },
      policy,
      {
        searchSources: search.search,
        async retrieveSource(input) {
          retrievedUrls.push(input.url);
          return baseRetrieve.retrieve(input);
        },
        commitEvidence: evidence.commit,
        linkArtifact: evidence.linkArtifact,
        async beginResearchRun() { return { state: 'execute' }; },
        async checkpointResearchRun() { return { committed: true }; },
        async settleResearchRun() { return { committed: true }; },
        outputSchema,
        beforeCall() {
          return {
            allow: true,
            allowedOrigins: ['https://docs.example.test'],
            state: { reservationId: 'res-1' },
          };
        },
        onSettle(ctx) {
          successSettlements.push(ctx);
        },
      },
    );

    expect(completed).toMatchObject({
      status: 'completed',
      artifact: { id: 'artifact-settled-1' },
    });
    expect(retrievedUrls).toEqual(['https://docs.example.test/spec']);
    expect(successSettlements).toHaveLength(1);
    expect(successSettlements[0]).toMatchObject({
      outcome: 'completed',
      admitted: true,
      reattached: false,
      aborted: false,
      beforeCallState: { reservationId: 'res-1' },
      artifactId: 'artifact-settled-1',
      usage: {
        searchCalls: 1,
        searchSucceeded: 1,
        searchFailed: 0,
        retrievalCalls: 1,
        retrievalSucceeded: 1,
        retrievalFailed: 0,
        retrievalSkippedByOriginPolicy: 1,
        evidenceCommitted: 1,
        artifactLinks: 1,
        modelCalls: 1,
        modelSucceeded: 1,
        modelFailed: 0,
        toolCalls: 1,
        toolSucceeded: 1,
        toolFailed: 0,
      },
      toolCalls: [
        expect.objectContaining({
          operationId: Publish.operation.id,
          status: 'succeeded',
        }),
      ],
    });

    // 2. Thrown error path (checkpoint transport failure) still triggers onSettle with partial usage & reservation state
    const errorSettlements: ApplicationResearchSettleContext<Readonly<Record<string, unknown>>, object, unknown>[] = [];
    await expect(
      executeApplicationResearchAgent(
        {
          threadId: 'error-thread-1',
          input: { threadId: 'error-thread-1', question: 'Trigger checkpoint error' },
          messages: [],
        },
        {
          runId: 'error-run-1',
          invocationId: 'error-inv-1',
          attemptId: 'error-att-1',
          principal: { id: 'person:one', kind: 'human' } as never,
          admission: {} as never,
          trustedContext: { workspaceId: 'ws-one' },
          signal: new AbortController().signal,
          tanstack: {} as never,
        },
        policy,
        {
          searchSources: search.search,
          retrieveSource: baseRetrieve.retrieve,
          commitEvidence: evidence.commit,
          linkArtifact: evidence.linkArtifact,
          async beginResearchRun() { return { state: 'execute' }; },
          async checkpointResearchRun() { throw new Error('checkpoint unavailable'); },
          async settleResearchRun() { return { committed: true }; },
          outputSchema,
          beforeCall() {
            return { allow: true, state: { reservationId: 'res-err' } };
          },
          onSettle(ctx) {
            errorSettlements.push(ctx);
          },
        },
      ),
    ).rejects.toThrow('checkpoint unavailable');
    expect(errorSettlements).toHaveLength(1);
    expect(errorSettlements[0]).toMatchObject({
      outcome: 'error',
      admitted: true,
      aborted: false,
      beforeCallState: { reservationId: 'res-err' },
      usage: { searchCalls: 1, searchSucceeded: 1, modelCalls: 0 },
    });

    // 3. Cancellation / abort drain path: abort fires during search -> zero retrieval/model calls, settles as 'aborted'
    const abortController = new AbortController();
    const abortSettlements: ApplicationResearchSettleContext<Readonly<Record<string, unknown>>, object, unknown>[] = [];
    let retrieveAfterAbort = 0;
    await expect(
      executeApplicationResearchAgent(
        {
          threadId: 'abort-thread-1',
          input: { threadId: 'abort-thread-1', question: 'Cancel during search' },
          messages: [],
        },
        {
          runId: 'abort-run-1',
          invocationId: 'abort-inv-1',
          attemptId: 'abort-att-1',
          principal: { id: 'person:one', kind: 'human' } as never,
          admission: {} as never,
          trustedContext: { workspaceId: 'ws-one' },
          signal: abortController.signal,
          tanstack: {} as never,
        },
        policy,
        {
          async searchSources(input) {
            const response = await search.search(input);
            abortController.abort('budget-cancelled');
            return response;
          },
          async retrieveSource(input) {
            retrieveAfterAbort += 1;
            return baseRetrieve.retrieve(input);
          },
          commitEvidence: evidence.commit,
          linkArtifact: evidence.linkArtifact,
          async beginResearchRun() { return { state: 'execute' }; },
          async checkpointResearchRun() { return { committed: true }; },
          async settleResearchRun() { return { committed: true }; },
          outputSchema,
          beforeCall() {
            return { allow: true, state: { reservationId: 'res-abort' } };
          },
          onSettle(ctx) {
            abortSettlements.push(ctx);
          },
        },
      ),
    ).rejects.toMatchObject({
      name: 'ApplicationResearchAgentError',
      code: 'RESEARCH_ABORTED',
    });
    expect(retrieveAfterAbort).toBe(0);
    expect(abortSettlements).toHaveLength(1);
    expect(abortSettlements[0]?.error).toBeInstanceOf(ApplicationResearchAgentError);
    expect(abortSettlements[0]).toMatchObject({
      outcome: 'aborted',
      admitted: true,
      aborted: true,
      abortReason: 'budget-cancelled',
      beforeCallState: { reservationId: 'res-abort' },
      usage: {
        searchCalls: 1,
        searchSucceeded: 1,
        retrievalCalls: 0,
        modelCalls: 0,
      },
    });
  });

  it('wires typed beforeCall and onSettle through researchAgent(...) and fails closed on non-function hooks', async () => {
    const application = app('research-agent-hooks-proof', {
      spec: type({ profile: "'starter'" }),
      status: type({ ready: 'boolean' }),
    });
    application.provide(AI, AI.deterministic({ fixture: { response: 'fixture' } }));
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'research-agent-hooks-proof',
      subject: 'researcher',
      audience: ['research-agent-hooks-proof'],
      catalogRevision: 'catalog-test',
      authorityRevision: 'authority-test',
    }));
    const reports = pgTable('research_hook_reports', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
    });
    const database = application.database.postgres('application', {
      schema: { reports },
      migrations: { path: './drizzle' },
    });
    const Report = application.model(reports, { name: 'ResearchHookReport', database, access: 'global' });
    const Search = WebSearch.named('research-hooks');
    const Retrieve = SourceRetriever.named('research-hooks');
    const Evidence = ResearchEvidence.named('research-hooks');
    application.profile('starter', (profile) => {
      profile.provide(Search, LocalWebSearch.deterministic());
      profile.provide(Retrieve, LocalSourceRetriever.deterministic({ sources: [] }));
      profile.provide(Evidence, LocalResearchEvidence.deterministic());
    });
    const identity = application.serviceIdentity('hook-researcher');
    identity.can(Report.create);

    const RequestSchema = type({ threadId: 'string', question: 'string', family: 'string' });
    const OutputSchema = type({ body: 'string' });

    expect(() => researchAgent('invalid-hook.v1', {
      contract: { input: RequestSchema, output: OutputSchema },
      actor: { key: type('string') },
      identity,
      model: AI.model('research', { capabilities: [AI.chat] }),
      search: Search,
      retrieve: Retrieve,
      evidence: Evidence,
      publish: Report.create,
      beforeCall: 'not-a-function' as never,
    })).toThrow(/beforeCall must be a function/u);

    expect(() => researchAgent('invalid-settle.v1', {
      contract: { input: RequestSchema, output: OutputSchema },
      actor: { key: type('string') },
      identity,
      model: AI.model('research', { capabilities: [AI.chat] }),
      search: Search,
      retrieve: Retrieve,
      evidence: Evidence,
      publish: Report.create,
      onSettle: 123 as never,
    })).toThrow(/onSettle must be a function/u);

    const settled: Array<{ readonly outcome: string; readonly family: string; readonly token?: string }> = [];
    const HookedResearcher = application.include(researchAgent('hooked-research.v1', {
      contract: { input: RequestSchema, output: OutputSchema },
      actor: { key: type('string') },
      identity,
      model: AI.model('research', { capabilities: [AI.chat, AI.tools] }),
      search: Search,
      retrieve: Retrieve,
      evidence: Evidence,
      publish: Report.create,
      beforeCall({ input }) {
        if (input.family === 'restricted') {
          return { allow: false, code: 'family.restricted', reason: 'Restricted family denied.' };
        }
        return { allow: true, state: { token: `tok:${input.family}` } };
      },
      onSettle({ outcome, input, beforeCallState }) {
        settled.push({
          outcome,
          family: input.family,
          ...(beforeCallState ? { token: beforeCallState.token } : {}),
        });
      },
    }));

    const previousProfile = process.env.ARCHIMANCY_PROFILE_VARIANT;
    process.env.ARCHIMANCY_PROFILE_VARIANT = 'starter';
    const actorRuntime = createDeterministicApplicationActorRuntime();
    const uninstallActorRuntime = installApplicationActorRuntimeResolver(() => actorRuntime);
    try {
      const context = {
        runId: 'hook-run-1',
        invocationId: 'hook-inv-1',
        attemptId: 'hook-att-1',
        principal: { id: 'person:one', kind: 'human' } as never,
        admission: {} as never,
        trustedContext: {},
        signal: new AbortController().signal,
        tanstack: {} as never,
      };
      await expect(HookedResearcher.handler!({
        threadId: 'hook-thread-1',
        input: { threadId: 'hook-thread-1', question: 'Blocked query', family: 'restricted' },
        messages: [],
      } as never, context as never)).rejects.toMatchObject({
        code: 'RESEARCH_CALL_REJECTED',
        rejectionCode: 'family.restricted',
      });
      await expect(HookedResearcher.handler!({
        threadId: 'hook-thread-2',
        input: { threadId: 'hook-thread-2', question: 'Allowed query', family: 'public' },
        messages: [],
      } as never, { ...context, runId: 'hook-run-2' } as never)).resolves.toMatchObject({
        status: 'failed',
        evidenceIds: [],
      });
      expect(settled).toEqual([
        { outcome: 'rejected', family: 'restricted' },
        { outcome: 'failed', family: 'public', token: 'tok:public' },
      ]);
    } finally {
      uninstallActorRuntime();
      if (previousProfile === undefined) delete process.env.ARCHIMANCY_PROFILE_VARIANT;
      else process.env.ARCHIMANCY_PROFILE_VARIANT = previousProfile;
    }
  });
});

function toolOperation<TInput = unknown, TOutput = unknown>(
  id: string,
): ApplicationTanStackToolOperation<TInput, TOutput> {
  return Object.assign(
    async () => undefined,
    { operation: { id } },
  ) as ApplicationTanStackToolOperation<TInput, TOutput>;
}
