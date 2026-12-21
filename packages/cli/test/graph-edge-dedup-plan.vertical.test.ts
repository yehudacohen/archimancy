import { AI } from '@archimancy/ai';
import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import { validateApplicationPlan } from '@archimancy/core';
import {
  applicationImplementationGraphSelection,
  applicationProviderGuaranteesForGraph,
  compileApplicationDeploymentGraph,
  compileApplicationPlan,
} from '@archimancy/deployment-compiler';
import { describe, expect, it } from 'vitest';
import { assertDeployableApplicationPlan } from '../src/application-deployment-command.js';

const sourceGraphDigest = `sha256:${'a'.repeat(64)}`;
const connectionDigest = `sha256:${'b'.repeat(64)}`;

describe('ApplicationPlan edge deduplication under assertDeployableApplicationPlan', () => {
  it('emits one canonical provides semantic-edge and data-flow with zero PLAN_IDENTITY_COLLISION for a workflow step consuming an AI provider', () => {
    const application = app('neutral-ai-workflow-plan', {
      namespace: 'neutral-ai-workflow-plan',
    });
    const Inference = AI.named('inference');
    application.profile('local', (profile) => {
      profile.provide(Inference, AI.deterministic({ fixture: { response: 'ok' } }));
    });
    const inference = application.inject(Inference);

    application.workflow(
      'neutral-ai-step.v1',
      {
        input: type({ threadId: 'string' }),
        output: type({ ready: 'boolean' }),
      },
      {
        requires: [Inference],
        __generatedBindings: { Inference },
      },
      async () => {
        void Inference;
        return { ready: true };
      },
    );

    const rawGraph = applicationGraphFor(application.composition);
    if (!rawGraph) throw new Error('Expected neutral ApplicationGraph.');
    const selectedGraph = applicationImplementationGraphSelection(
      rawGraph,
      application.implementationPlan('local'),
    ).graph;
    const graph = {
      ...selectedGraph,
      metadata: { ...selectedGraph.metadata, namespace: 'neutral-ai-workflow-plan' },
    };

    const compiled = compileApplicationDeploymentGraph({
      graph,
      sourceGraphDigest,
      compilerVersion: '0.1.0',
      strategy: 'direct',
      target: 'local',
      identity: {
        application: 'neutral-ai-workflow-plan',
        instance: 'neutral-ai-workflow-plan',
        controlPlaneNamespace: 'archimancy-system',
        profile: 'local',
        connection: {
          provider: 'local',
          cluster: 'local-supervisor',
          digest: connectionDigest,
        },
      },
      installationSpec: {},
      workspaceRoot: process.cwd(),
      artifacts: [],
      materializedComposition: {
        resources: [],
        status: {},
      },
    });

    const plan = compileApplicationPlan({
      graph,
      deployment: compiled.graph,
      target: 'local',
      lifecycleAuthority: 'local-supervisor',
      generatedAt: '2026-12-01T00:00:00.000Z',
      workspaceRoot: process.cwd(),
      providerGuarantees: applicationProviderGuaranteesForGraph({ graph, target: 'local' }),
    });

    const aiSemanticEdges = plan.semantic.edges.filter(
      (edge) => edge.from.includes('provider.ai.v1alpha1.inference') && edge.relationship === 'provides',
    );
    const aiDataFlows = plan.semantic.dataFlows.filter(
      (flow) => flow.from.includes('provider.ai.v1alpha1.inference') && flow.relationship === 'provides',
    );
    expect(aiSemanticEdges).toHaveLength(1);
    expect(aiDataFlows).toHaveLength(1);

    const validation = validateApplicationPlan(plan);
    expect(
      validation.diagnostics.filter((diagnostic) => diagnostic.code === 'PLAN_IDENTITY_COLLISION'),
    ).toEqual([]);

    const stderr: string[] = [];
    expect(() =>
      assertDeployableApplicationPlan(plan, {
        stderr: (line) => stderr.push(line),
      }),
    ).not.toThrow();
    expect(stderr).toEqual([]);
  });
});
