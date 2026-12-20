// A WorkflowEngine selected for one profile must never reach another target's plan. The local profile runs a Rivet
// engine of its own; the aws target provisions none, so an aws plan either receives the engine its own profile binds
// or refuses and names the binding it is missing.
import { fileURLToPath } from 'node:url';
import type { ApplicationGraph } from '@archimancy/core';
import { AWS, ActorRuntime, ApplicationHost, ContainerRegistry, Database, TransactionalDatabase, WorkflowEngine, app, applicationGraphFor, config, secret, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { compileApplicationAwsDeploymentPlan } from '../src/aws-deployment-plan.js';
import { applicationDeploymentGraphForImplementationPlan } from '../src/implementation-plan-graph.js';
import { applicationProviderGuaranteesForGraph } from '../src/provider-guarantees.js';

function workflowProgram(options: { readonly awsProfile: boolean }) {
  const program = app('neutral-target-workflows', { namespace: 'neutral-system' });
  program.profile('local', (profile) => {
    const engine = ActorRuntime.rivet({ namespace: 'neutral-engine', pool: 'actors' });
    profile.provide(ActorRuntime, engine);
    profile.provide(WorkflowEngine, WorkflowEngine.rivet({ pool: 'workflows', namespace: 'neutral-engine', actorRuntime: engine }));
  });
  if (options.awsProfile) {
    program.profile('aws', (profile) => {
      profile.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'neutral-system' }));
    });
  }
  program.workflow(
    'neutral.target.v1',
    { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }),
  );
  const authored = applicationGraphFor(program);
  if (!authored) throw new Error('Expected the application graph.');
  return (profile: string) => applicationDeploymentGraphForImplementationPlan(authored, program.implementationPlan(profile));
}

function awsPlan(graph: ApplicationGraph) {
  return compileApplicationAwsDeploymentPlan({
    graph,
    workspaceRoot: fileURLToPath(new URL('../../..', import.meta.url)),
    environment: 'review',
    region: 'us-east-1',
    accountId: '123456789012',
  });
}

function workflowEngine(graph: ApplicationGraph, target: 'local' | 'aws') {
  return applicationProviderGuaranteesForGraph({ graph, target })
    .find((entry) => entry.capability.interface === 'WorkflowEngine');
}

describe('WorkflowEngine selection per target', () => {
  it('refuses the local profile\'s Rivet engine on aws and names the binding the aws target is missing', () => {
    const local = workflowProgram({ awsProfile: false })('local');

    expect(workflowEngine(local, 'local')).toMatchObject({ capability: { implementation: 'rivet-workflows' } });
    expect(workflowEngine(local, 'local')?.limitations.some((line) => line.includes('has no qualified'))).toBe(false);
    expect(workflowEngine(local, 'aws')?.limitations).toContain('WorkflowEngine/rivet-workflows has no qualified aws lowering.');

    const plan = awsPlan(local);
    const refusal = plan.diagnostics.find(({ subjectId }) => subjectId === 'provider.workflow-engine');
    expect(refusal).toMatchObject({ severity: 'error', code: 'AWS_PROVIDER_INCOMPATIBLE' });
    expect(refusal?.message).toContain('Bind WorkflowEngine for the aws target');
    expect(refusal?.message).toContain('qualified aws implementations: hatchet');
    expect(JSON.stringify(plan.resources)).not.toContain('rivet');
  });

  it('gives the aws profile the engine it binds while the local profile keeps its own', () => {
    const graphFor = workflowProgram({ awsProfile: true });
    const local = graphFor('local');
    const aws = graphFor('aws');

    expect(workflowEngine(local, 'local')?.capability.implementation).toBe('rivet-workflows');
    expect(workflowEngine(aws, 'aws')?.capability.implementation).toBe('hatchet');
    expect(workflowEngine(aws, 'aws')?.limitations.some((line) => line.includes('has no qualified'))).toBe(false);
    expect(JSON.stringify(aws.nodes.filter((node) => node.kind === 'provider'))).not.toContain('rivet');
  });

  it('binds each Saga on aws to the database the connection resolver selects', () => {
    const program = app('neutral-aws-sagas', { namespace: 'neutral-system' });
    const account = AWS.account({ accountId: config.env('AWS_ACCOUNT_ID'), region: config.env('AWS_REGION'), credentials: secret.env('AWS_CREDENTIALS') });
    const database = Database.auroraPostgres({ account, database: 'application', retention: 'retain' });
    const registry = ContainerRegistry.ecr({ account });
    const host = ApplicationHost.aws({ account, registry });
    program.provide(TransactionalDatabase, database);
    program.profile('aws', (profile) => {
      profile.provide(TransactionalDatabase, database);
      profile.provide(ContainerRegistry, registry);
      profile.provide(ApplicationHost, host);
      profile.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'neutral-system' }));
    });
    program.transaction.saga('neutral.settle.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async (_input, saga) => {
        await saga.step('hold', async () => ({ id: 'hold' }), { compensate: async () => undefined });
        return { ok: true };
      });
    const authored = applicationGraphFor(program);
    if (!authored) throw new Error('Expected the application graph.');
    const request = { workspaceRoot: fileURLToPath(new URL('../../..', import.meta.url)), environment: 'review', region: 'us-east-1', accountId: '123456789012' };

    const worker = authored.nodes.find(({ kind }) => kind === 'workflowWorker');
    if (!worker) throw new Error('Expected the workflow worker.');
    const artifact = {
      nodeId: worker.id, name: 'workflow-worker', role: 'workflow' as const,
      source: '/workspace/application/.archimancy/compiled/workflows/worker.mjs', digest: `sha256:${'a'.repeat(64)}` as const,
      container: {
        image: 'archimancy/workflow-worker:generated', imageName: 'workflow-worker', tag: 'generated', baseImage: 'node:22.20.0-bookworm-slim',
        contextPath: '/workspace/application/.archimancy/compiled/workflows/container',
        dockerfilePath: '/workspace/application/.archimancy/compiled/workflows/container/Dockerfile',
        entrypoint: '/app/worker.mjs', command: ['node', '/app/worker.mjs'], sourceDigest: `sha256:${'b'.repeat(64)}` as const,
      },
    };

    // Before: nothing issued the Saga store variable on aws, so the worker failed at start.
    const plan = compileApplicationAwsDeploymentPlan({ ...request, graph: authored, implementationPlan: program.implementationPlan('aws'), runtimeArtifacts: [artifact] });
    const rds = plan.resources.find(({ service }) => service === 'rds');
    expect(plan.runtimeBindings).toContainEqual(expect.objectContaining({
      kind: 'postgresUrl', environmentName: 'ARCHIMANCY_SAGA_DATABASE_URL', resourceId: rds?.id,
    }));
    const service = plan.resources.find(({ semanticNodeId, service: kind }) => kind === 'ecs' && semanticNodeId === worker.id);
    expect(service?.configuration.runtimeBindingEnvironmentNames).toContain('ARCHIMANCY_SAGA_DATABASE_URL');

    // Without the selected plan there is no resolver row, so the aws plan refuses instead of guessing a database.
    const unresolved = awsPlan(applicationDeploymentGraphForImplementationPlan(authored, program.implementationPlan('aws')));
    expect(unresolved.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'AWS_RUNTIME_ACCESS_UNRESOLVED', subjectId: 'saga.neutral.settle.v1',
    }));
  });
});
