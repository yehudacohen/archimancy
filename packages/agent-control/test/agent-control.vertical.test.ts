import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  applicationGraphFor,
  Database,
  postgres,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AgentWorkbenchProvider,
  agentControlModules,
  createDefaultPiiRedactor,
  defineManagedAgent,
  forbidStaticApiKeys,
} from '../src/index.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const disposers: Array<() => void> = [];
afterEach(() => { while (disposers.length > 0) disposers.pop()?.(); });

function admittedAs(subject: string): ApplicationAdmissionInvocationContextV1 {
  return Object.freeze({
    apiVersion: 'archimancy.admission/v1',
    principal: Object.freeze({
      id: `principal:test:human:${subject}`,
      identity: Object.freeze({ id: `identity:test:human:${subject}`, kind: 'human' as const, issuer: 'archimancy://test', subject }),
      kind: 'human' as const,
      authenticationMethod: 'test',
      audience: Object.freeze(['archimancy://test']),
      trustedContextDigest: 'sha256:test',
      catalogRevision: 'catalog:test:v1',
      authorityRevision: 'authority:test:v1',
      admittedAt: '2026-12-10T00:00:00.000Z',
    }),
    authorityRevision: 'authority:test:v1',
    trustedContext: Object.freeze({ values: Object.freeze({}), digest: 'sha256:test' }),
    operation: Object.freeze({ id: 'archimancy://test/operations/decide', transport: 'http' as const }),
    correlationId: `decide-${subject}`,
  });
}

describe('@archimancy/agent-control — runtime-neutral headless managed agent control plane', () => {
  it('stays 100% free of Rivet and email dependencies and wires generic actor + approval workflow into the application graph', async () => {
    const manifest = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'));
    const allDeps = {
      ...(manifest.dependencies ?? {}),
      ...(manifest.peerDependencies ?? {}),
      ...(manifest.optionalDependencies ?? {}),
    };
    const depNames = Object.keys(allDeps);
    expect(depNames.some((name) => /rivet|smtp|mail|email/iu.test(name))).toBe(false);
    expect(manifest.sideEffects).toBe(false);

    const principalScope = trustedContext('principalScope', { schema: type('string') });
    const application = app('support-triage');
    const dbProvider = application.provide(
      TransactionalDatabase.named('main'),
      Database.postgres.local(),
    );
    application.database.bind('main', {
      provider: dbProvider,
      access: postgres.rls({ context: principalScope, column: 'principalScope', default: 'global' }),
      schema: {},
    });
    const includedAgents = application.include(agentControlModules.agents);
    const includedApprovals = application.include(agentControlModules.approvals);
    const includedUsage = application.include(agentControlModules.usage);
    const includedEvals = application.include(agentControlModules.evaluations);
    expect(includedAgents.AgentProfile).toBeDefined();
    expect(includedApprovals.ApprovalReview).toBeDefined();
    expect(includedUsage.UsageFact).toBeDefined();
    expect(includedEvals.EvaluationRun).toBeDefined();
    const managed = defineManagedAgent(application, 'triage-assistant', {
      mode: 'turn-loop',
      model: 'fast',
      providerBindings: {
        gatewaySecret: { kind: 'archimancy-secret-ref', secretName: 'inference-gateway' },
      },
    });
    const graph = applicationGraphFor(application);
    expect(graph?.nodes.some((n) => n.kind === 'actor' && n.name === managed.actorName)).toBe(true);
    expect(graph?.nodes.some((n) => n.kind === 'workflow' && n.name === managed.approvalWorkflowName)).toBe(true);
  });

  it('enforces forbidStaticApiKeys and respectModelUseForbidden fail-closed guards', async () => {
    const application = app('guard-checks');
    expect(() => defineManagedAgent(application, 'bad-key-agent', {
      mode: 'turn-loop',
      providerBindings: { apiKey: 'sk-proj-1234567890abcdefghijklmnop' },
    })).toThrow(/AGENT_CONTROL_STATIC_API_KEY_FORBIDDEN/u);

    expect(() => forbidStaticApiKeys({ headers: { authorization: 'Bearer super-secret-raw-token-value-9999' } }))
      .toThrow(/AGENT_CONTROL_STATIC_API_KEY_FORBIDDEN/u);

    expect(() => forbidStaticApiKeys({
      apiKey: 'secret://inference/default',
      token: { kind: 'archimancy-secret-ref', secretName: 'runtime-token' },
    })).not.toThrow();

    const managed = defineManagedAgent(application, 'policy-agent', {
      mode: 'turn-loop',
      respectModelUseForbidden: true,
      turnExecutor: async () => ({ text: 'ok' }),
    });
    const controller = managed.createController();

    await expect(controller.runTurn({
      conversationId: 'conv-optout',
      principalScope: 'org:alpha',
      prompt: 'Summarize this record',
      subjects: [{ id: 'rec-1', modelUseForbidden: true }],
    })).rejects.toThrow(/AGENT_CONTROL_MODEL_USE_FORBIDDEN/u);

    await expect(controller.runTurn({
      conversationId: 'conv-optout-2',
      principalScope: 'org:alpha',
      prompt: 'Summarize this record',
      metadata: { nested: { dataClassification: 'model-use-forbidden' } },
    })).rejects.toThrow(/AGENT_CONTROL_MODEL_USE_FORBIDDEN/u);
  });

  it('redacts Luhn-valid cards, JWTs, API tokens, and SSNs deterministically before LLM calls and persistence', async () => {
    const application = app('pii-scrubber');
    const seenPrompts: string[] = [];
    const persistedMessages: string[] = [];

    const redactor = createDefaultPiiRedactor();
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.signature_segment_xyz123';
    const rawPrompt = [
      'Card 4532-0151-1283-0366',
      'Order 12345678901234',
      'SSN 123-45-6789',
      `JWT ${jwt}`,
      'Key sk-live-abcdefghijklmnopqrstuvwxyz1234',
    ].join(' | ');

    const managed = defineManagedAgent(application, 'redacting-agent', {
      mode: 'turn-loop',
      piiRedactor: redactor,
      conversationSink: {
        appendMessage(entry) {
          persistedMessages.push(entry.content);
        },
      },
      turnExecutor: async (req) => {
        seenPrompts.push(req.messages.at(-1)?.content ?? '');
        return { text: 'Processed safely for order 12345678901234.' };
      },
    });

    const result = await managed.createController().runTurn({
      conversationId: 'conv-pii',
      principalScope: 'org:alpha',
      prompt: rawPrompt,
    });

    expect(result.status).toBe('completed');
    expect(seenPrompts[0]).toContain('[REDACTED:CARD]');
    expect(seenPrompts[0]).toContain('[REDACTED:SSN]');
    expect(seenPrompts[0]).toContain('[REDACTED:JWT]');
    expect(seenPrompts[0]).toContain('[REDACTED:TOKEN]');
    // Non-Luhn 14-digit order reference stays intact.
    expect(seenPrompts[0]).toContain('Order 12345678901234');
    expect(persistedMessages[0]).not.toContain('4532-0151-1283-0366');
    expect(persistedMessages[0]).not.toContain('123-45-6789');
    expect(persistedMessages[0]).not.toContain(jwt);
    expect(result.redactionFindings.map((f) => f.category).sort()).toEqual(['card', 'jwt', 'ssn', 'token']);
  });

  it('pauses require-approval tools via workflow signal without holding an actor turn open and resumes cleanly', async () => {
    const application = app('approval-flow');
    let sideEffectExecuted = 0;
    let capturedApprovalDigest = '';
    let turnCount = 0;

    const managed = defineManagedAgent(application, 'refund-agent', {
      mode: 'turn-loop',
      budget: { maxTokensPerRun: 5000, maxCostUsdPerRun: 0.5, maxTurns: 5, maxToolCalls: 3 },
      tools: [
        {
          name: 'issueCredit',
          description: 'Issues an account credit.',
          approval: 'require-approval',
          execute(args, ctx) {
            sideEffectExecuted += 1;
            capturedApprovalDigest = ctx.approvalDigest ?? '';
            return { credited: true, amountCents: args.amountCents };
          },
        },
      ],
      turnExecutor: async () => {
        turnCount += 1;
        if (turnCount === 1) {
          return {
            text: 'Requesting approval to issue credit.',
            tokensUsed: 400,
            costUsd: 0.01,
            toolCall: { tool: 'issueCredit', arguments: { amountCents: 2500 } },
          };
        }
        return { text: 'Credit issued and confirmed.', tokensUsed: 250, costUsd: 0.01 };
      },
    });

    const controller = managed.createController();
    const paused = await controller.runTurn({
      conversationId: 'conv-approve',
      principalScope: 'org:alpha',
      prompt: 'Issue a $25 credit for delayed delivery.',
    });

    expect(paused.status).toBe('awaiting_approval');
    expect(paused.actorTurnReleased).toBe(true);
    expect(paused.pendingApproval?.tool).toBe('issueCredit');
    expect(sideEffectExecuted).toBe(0);

    disposers.push(installApplicationInvocationAdmissionResolver(() => admittedAs('ada')));
    const resumed = await controller.deliverApprovalSignal({
      reviewId: paused.pendingApproval?.reviewId ?? '',
      approved: true,
    });

    expect(resumed.status).toBe('completed');
    expect(resumed.responseText).toBe('Credit issued and confirmed.');
    expect(sideEffectExecuted).toBe(1);
    expect(capturedApprovalDigest.length).toBeGreaterThan(10);
    expect(resumed.usage.tokensUsed).toBe(650);
    expect(resumed.usage.toolCalls).toBe(1);
  });

  it('takes the decider from the admitted principal and never from the decision input', async () => {
    const application = app('approval-identity');
    const approvedBy: string[] = [];
    const managed = defineManagedAgent(application, 'refund-agent', {
      mode: 'turn-loop',
      tools: [{
        name: 'issueCredit',
        description: 'Issues an account credit.',
        approval: 'require-approval',
        execute(_args, ctx) {
          approvedBy.push(ctx.decidedBy ?? '');
          return { credited: true };
        },
      }],
      turnExecutor: async (request) => request.messages.some((message) => message.role === 'tool')
        ? { text: 'Done.' }
        : { text: 'Needs approval.', toolCall: { tool: 'issueCredit', arguments: { amountCents: 100 } } },
    });
    const controller = managed.createController();
    const paused = await controller.runTurn({ conversationId: 'conv-identity', principalScope: 'org:alpha', prompt: 'Credit me.' });
    const reviewId = paused.pendingApproval?.reviewId ?? '';

    // A decision outside an admitted handler has no authenticated decider; a caller-supplied name is not one.
    const forged = { reviewId, approved: true, decidedBy: 'principal:test:human:mallory' };
    await expect(controller.deliverApprovalSignal(forged)).rejects.toThrow(/AGENT_CONTROL_APPROVAL_REQUIRED/u);
    expect(approvedBy).toEqual([]);
    expect(controller.getSession('conv-identity')?.status).toBe('awaiting_approval');

    disposers.push(installApplicationInvocationAdmissionResolver(() => admittedAs('lead-1')));
    const resumed = await controller.deliverApprovalSignal(forged);
    expect(resumed.status).toBe('completed');
    expect(resumed.decision).toEqual({ reviewId, approved: true, decidedBy: 'principal:test:human:lead-1' });
    expect(approvedBy).toEqual(['principal:test:human:lead-1']);
    expect(controller.getSession('conv-identity')?.messages.some((message) => message.content.includes('mallory'))).toBe(false);
  });

  it('enforces @archimancy/usage budget caps and @archimancy/evals qualification gates fail-closed', async () => {
    const application = app('governance-gates');
    const managed = defineManagedAgent(application, 'qualified-agent', {
      mode: 'turn-loop',
      budget: { maxTokensPerRun: 500, maxTurns: 2 },
      qualification: {
        requireQualifiedProfile: true,
        requiredDatasetId: 'ds-triage-v1',
        minimumScore: 0.9,
      },
      turnExecutor: async () => ({ text: 'Done', tokensUsed: 600 }),
    });

    const controller = managed.createController();

    // Missing qualification -> refused.
    await expect(controller.runTurn({
      conversationId: 'conv-gov',
      principalScope: 'org:alpha',
      prompt: 'Help me',
    })).rejects.toThrow(/AGENT_CONTROL_QUALIFICATION_REQUIRED/u);

    // Below minimum score -> refused.
    await expect(controller.runTurn({
      conversationId: 'conv-gov',
      principalScope: 'org:alpha',
      prompt: 'Help me',
      qualification: {
        profileVersion: 2,
        qualifiedVersion: 2,
        qualificationScore: 0.82,
        datasetId: 'ds-triage-v1',
        evaluationRunStatus: 'completed',
      },
    })).rejects.toThrow(/AGENT_CONTROL_QUALIFICATION_REQUIRED/u);

    // Qualified, but exceeds token budget -> refused with AGENT_CONTROL_BUDGET_EXCEEDED.
    await expect(controller.runTurn({
      conversationId: 'conv-gov',
      principalScope: 'org:alpha',
      prompt: 'Help me',
      qualification: {
        profileVersion: 2,
        qualifiedVersion: 2,
        qualificationScore: 0.95,
        datasetId: 'ds-triage-v1',
        evaluationRunStatus: 'completed',
      },
    })).rejects.toThrow(/AGENT_CONTROL_BUDGET_EXCEEDED/u);
  });

  it('supports mode: workbench through a pluggable vendor-neutral AgentWorkbenchProvider', async () => {
    const application = app('workbench-agent-app');
    const sessionsClosed: string[] = [];

    const provider: AgentWorkbenchProvider = {
      id: 'local-sandbox-provider',
      credentials: { secretRef: 'secret://workbench/session-token' },
      async startSession(input) {
        return {
          sessionId: `wb_${input.conversationId}`,
          providerId: 'local-sandbox-provider',
          workspacePath: '/workspace/sandbox',
          createdAt: new Date().toISOString(),
        };
      },
      async runTask(_session, task) {
        return {
          text: `Workbench completed task: ${task.prompt}`,
          tokensUsed: 300,
          costUsd: 0.02,
          artifacts: [{ path: 'src/updated.ts', summary: 'Applied patch' }],
        };
      },
      async stopSession(session) {
        sessionsClosed.push(session.sessionId);
      },
    };

    const managed = defineManagedAgent(application, 'code-helper', {
      mode: 'workbench',
      workbenchProvider: provider,
      budget: { maxTokensPerRun: 2000 },
    });

    const result = await managed.createController().runTurn({
      conversationId: 'conv-wb-1',
      principalScope: 'org:beta',
      prompt: 'Refactor helper module',
    });

    expect(result.status).toBe('completed');
    expect(result.mode).toBe('workbench');
    expect(result.responseText).toBe('Workbench completed task: Refactor helper module');
    expect(sessionsClosed).toEqual(['wb_conv-wb-1']);
  });
});
