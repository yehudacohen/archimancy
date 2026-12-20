import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import {
  applicationProviderGuaranteesForGraph,
  compileApplicationRuntimeAccessPlan,
} from '@archimancy/deployment-compiler';
import { afterEach, describe, expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const directories: string[] = [];

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

function deploymentContainerEnv(resources: readonly object[]): readonly Record<string, unknown>[] {
  const deployment = resources.find((resource) => Reflect.get(resource, 'kind') === 'Deployment');
  const deploymentSpec: unknown = deployment ? Reflect.get(deployment, 'spec') : undefined;
  const spec = typeof deploymentSpec === 'object' && deploymentSpec !== null ? deploymentSpec : undefined;
  const template = spec && 'template' in spec && typeof spec.template === 'object' && spec.template !== null ? spec.template : undefined;
  const podSpec = template && 'spec' in template && typeof template.spec === 'object' && template.spec !== null ? template.spec : undefined;
  const containers = podSpec && 'containers' in podSpec && Array.isArray(podSpec.containers) ? podSpec.containers : [];
  const first = containers[0];
  return first && typeof first === 'object' && first !== null && 'env' in first && Array.isArray(first.env)
    ? first.env.filter((entry: unknown): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    : [];
}

describe('ML.decision + ML.geminiDecision compiler wiring', () => {
  it('discovers MLModel edges through helper option objects and .decide() calls and mounts secretKeyRef on workflow and reactive Deployments', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-ml-decision-wiring-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'), { recursive: true });
    await writeFile(join(directory, 'migrations', '0000_init.sql'), '-- fixture\n');
    await writeFile(join(directory, 'matcher.ts'), `import { ML, type DecisionModel } from '@archimancy/ml';
import { type } from 'arktype';

const MatchState = type({ text: 'string' });
const matchQuestions = {
  matched: ML.question.boolean({ proposition: 'The input matches an existing record.' }),
} as const;

export const NeutralMatchDecision: DecisionModel<typeof MatchState.infer, typeof matchQuestions> = ML.decision(
  'neutral.match.v1',
  {
    state: MatchState,
    questions: matchQuestions,
  },
);

export function buildMatcherConfig(options: {
  readonly decision?: typeof NeutralMatchDecision;
  readonly model?: (typeof NeutralMatchDecision)['model'];
  readonly timeoutMs?: number;
}) {
  void options.model;
  return {
    decision: options.decision ?? NeutralMatchDecision,
    timeoutMs: options.timeoutMs ?? 5_000,
  };
}

export function recordLocalEvidenceSummary(options: {
  readonly localDerivedItems: readonly string[];
  readonly localItemCount: number;
  readonly decision: typeof NeutralMatchDecision;
}) {
  return {
    count: options.localItemCount + options.localDerivedItems.length,
    decision: options.decision,
  };
}

export async function runFacadeHelper(options: {
  readonly facade: { readonly startAction: () => string; readonly syncCatalog: () => string };
  readonly decision: typeof NeutralMatchDecision;
  readonly text: string;
}) {
  const result = await options.decision.decide({ state: { text: options.text }, candidates: {} });
  return {
    ok: result.answers.matched.selected === 'true',
    label: options.facade.startAction(),
  };
}
`);
    const entrypoint = join(directory, 'application.ts');
    await writeFile(entrypoint, `import { app, Database, event, EventLog, IdentityProvider, profileFragment, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { ML } from '@archimancy/ml';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { buildMatcherConfig, NeutralMatchDecision, recordLocalEvidenceSummary, runFacadeHelper } from './matcher.js';

const application = app('ml-decision-wiring', {
  namespace: 'neutral-staging',
  spec: type({ name: 'string', profile: "'local' | 'staging'" }),
  status: type({ ready: 'boolean' }),
});
const primary = Database.postgres({
  clusterName: 'neutral-db',
  namespace: 'neutral-staging',
  database: 'neutral_staging',
  connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-db', namespace: 'neutral-staging' },
});
const events = EventLog.jetStream({ name: 'neutral-events', namespace: 'neutral-staging', storageSize: '1Gi' });
const engine = WorkflowEngine.hatchet({
  name: 'neutral-engine',
  namespace: 'neutral-staging',
  tenantId: 'neutral-tenant',
  tokenKey: 'HATCHET_CLIENT_TOKEN',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-hatchet', namespace: 'neutral-staging' },
});
const DurableWorkflows = WorkflowEngine.named('durable');
const decisionProfileFragment = profileFragment('neutral.decision.staging.v1', (profile) => {
  profile.provide(
    NeutralMatchDecision.model,
    ML.geminiDecision({
      apiKeySecret: { name: 'neutral-gemini-decision', key: 'apiKey', namespace: 'neutral-staging' },
    }),
  );
});
const dbProvider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.provide(EventLog, events);
application.provide(Scheduler, Scheduler.hatchet());
application.profile(application.installation.spec, 'profile')
  .provide(DurableWorkflows)
  .local(() => engine)
  .staging(() => engine)
  .exhaustive();
application.provide(WorkflowEngine, application.inject(DurableWorkflows));

application.profile('staging', (profile) => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, events);
  profile.provide(Scheduler, Scheduler.hatchet());
  profile.provide(DurableWorkflows, engine);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
  profile.include(decisionProfileFragment);
});

const items = pgTable('neutral_items', { id: text('id').primaryKey(), title: text('title').notNull() });
const database = application.database.bind('application', {
  provider: dbProvider,
  schema: { items },
  migrations: { path: './migrations' },
});
const Item = application.model(items, { name: 'Item', database });
// A helper facade of plain methods. (One that also held models would be refused with
// APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED: the generated worker cannot rebuild it around model handles.)
const ComponentFacade = {
  startAction: () => 'started',
  syncCatalog: () => 'synced',
  checkStatus: () => 'ok',
};
const NeutralMatchModel = NeutralMatchDecision.model;
const ItemCreated = event('item.created.v1', { payload: type({ id: 'string', title: 'string' }) });
const itemStream = application.stream(ItemCreated, {
  database,
  retention: { maxAgeSeconds: 3_600 },
  partitionBy: ({ id }) => id,
  authorize: () => true,
});

function summarizeLocalEvidence(
  localItems: readonly string[],
  localItemCount = localItems.length,
) {
  const localDerivedItems = [...localItems].sort();
  const summary = recordLocalEvidenceSummary({
    localDerivedItems,
    localItemCount,
    decision: NeutralMatchDecision,
  });
  return buildMatcherConfig({
    decision: summary.decision,
    model: NeutralMatchModel,
    timeoutMs: 3_000 + summary.count,
  });
}

export const MatchViaHelperWorkflow = application.workflow(
  'match-via-helper.v1',
  { input: type({ text: 'string' }), output: type({ ok: 'boolean' }) },
  { retries: 1 },
  async ({ input }) => {
    const config = summarizeLocalEvidence([input.text]);
    const result = await config.decision.decide({ state: { text: input.text }, candidates: {} });
    return { ok: result.answers.matched.selected === 'true' };
  },
);

export const MatchDirectlyWorkflow = application.workflow(
  'match-directly.v1',
  { input: type({ text: 'string' }), output: type({ ok: 'boolean' }) },
  { retries: 1 },
  async ({ input }) => {
    const result = await NeutralMatchDecision.decide({ state: { text: input.text }, candidates: {} });
    return { ok: result.answers.matched.selected === 'true' };
  },
);

itemStream.process('match-in-reaction', {}, async (payload) => {
  await NeutralMatchDecision.decide({ state: { text: payload.title }, candidates: {} });
});

const api = application.http('neutral-api');
api.post('evaluate', '/evaluate', {
  internal: true,
  input: type({ text: 'string' }),
  output: type({ ok: 'boolean', label: 'string' }),
}, async ({ input }) => {
  const existing = await Item.find({ limit: 1 });
  void existing;
  return runFacadeHelper({
    facade: ComponentFacade,
    decision: NeutralMatchDecision,
    text: input.text,
  });
}).public();

export const mlDecisionWiringStack = application.composition;
`);

    const result = await compileTypeKroComposition({
      entrypoint,
      compositionName: 'mlDecisionWiringStack',
      profile: 'staging',
      outDir: join(directory, 'dist'),
      runtimeVersionRange: '^0.8.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: false,
        allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;

    const providerNodeId = 'provider.mlmodel.v1alpha1.neutral.match.v1';
    const expectedRuntimeEnvName = 'ARCHIMANCY_ML_PROVIDER_MLMODEL_V1ALPHA1_NEUTRAL_MATCH_V1';
    const expectedSecretEnvName = 'ARCHIMANCY_ML_PROVIDER_MLMODEL_V1ALPHA1_NEUTRAL_MATCH_V1_APIKEY';

    const graphPath = result.value.artifacts.applicationGraphJsonPath;
    if (!graphPath) throw new Error('Expected applicationGraphJsonPath.');
    const parsedGraph: unknown = JSON.parse(await readFile(graphPath, 'utf8'));
    const rawEdges = parsedGraph && typeof parsedGraph === 'object' && 'edges' in parsedGraph && Array.isArray(parsedGraph.edges)
      ? parsedGraph.edges
      : [];
    const providerEdges = rawEdges.filter((edge): edge is {
      readonly relationship: string;
      readonly from: { readonly nodeId: string };
      readonly to: { readonly nodeId: string };
    } => Boolean(
      edge && typeof edge === 'object'
      && 'relationship' in edge && edge.relationship === 'provides'
      && 'from' in edge && edge.from && typeof edge.from === 'object' && 'nodeId' in edge.from && edge.from.nodeId === providerNodeId
      && 'to' in edge && edge.to && typeof edge.to === 'object' && 'nodeId' in edge.to && typeof edge.to.nodeId === 'string',
    ));
    const consumerIds = providerEdges.map((edge) => edge.to.nodeId).sort();
    expect(consumerIds).toEqual(expect.arrayContaining([
      'task-handler.match-via-helper.v1.step',
      'task-handler.match-directly.v1.step',
      'streamProcessor.match-in-reaction',
    ]));

    // Workflow worker Deployment mounts both the ML runtime config JSON and the secretKeyRef.
    const workflowArtifact = result.value.artifacts.workflowArtifacts[0];
    if (!workflowArtifact) throw new Error('Expected a workflow artifact.');
    const workflowEnv = deploymentContainerEnv(workflowArtifact.resources);
    const workflowRuntimeEnv = workflowEnv.find((entry) => entry.name === expectedRuntimeEnvName);
    const workflowSecretEnv = workflowEnv.find((entry) => entry.name === expectedSecretEnvName);
    expect(workflowRuntimeEnv).toBeDefined();
    expect(JSON.parse(String(workflowRuntimeEnv?.value))).toMatchObject({
      definition: { id: 'neutral.match.v1' },
      provider: {
        kind: 'gemini-decision',
        secretEnvNames: { apiKey: expectedSecretEnvName },
      },
    });
    expect(workflowSecretEnv).toEqual({
      name: expectedSecretEnvName,
      valueFrom: {
        secretKeyRef: {
          name: 'neutral-gemini-decision',
          key: 'apiKey',
        },
      },
    });

    // Generated workflow worker source preserves the NeutralMatchDecision object (never overwrites it with a bare token).
    const workflowSource = await readFile(workflowArtifact.sourcePath, 'utf8');
    expect(workflowSource).not.toContain('Object.freeze({"name":"MLModel"');

    // Reactive stream processor Deployment also mounts both env vars + secretKeyRef.
    const reactionArtifact = result.value.artifacts.reactiveArtifacts.find(
      (artifact) => artifact.nodeId === 'streamProcessor.match-in-reaction',
    );
    expect(reactionArtifact).toBeDefined();
    const reactionEnv = deploymentContainerEnv(reactionArtifact?.resources ?? []);
    expect(reactionEnv.find((entry) => entry.name === expectedRuntimeEnvName)).toBeDefined();
    expect(reactionEnv.find((entry) => entry.name === expectedSecretEnvName)).toEqual({
      name: expectedSecretEnvName,
      valueFrom: {
        secretKeyRef: {
          name: 'neutral-gemini-decision',
          key: 'apiKey',
        },
      },
    });

    // HTTP route passing a helper facade alongside NeutralMatchDecision inside an options object mounts both ML
    // runtime env + secretKeyRef on the HTTP Deployment.
    const httpArtifact = result.value.artifacts.httpArtifacts.find(
      (artifact) => artifact.serverId === 'server.neutral-api',
    );
    expect(httpArtifact).toBeDefined();
    const httpEnv = deploymentContainerEnv(httpArtifact?.resources ?? []);
    expect(httpEnv.find((entry) => entry.name === expectedRuntimeEnvName)).toBeDefined();
    expect(httpEnv.find((entry) => entry.name === expectedSecretEnvName)).toEqual({
      name: expectedSecretEnvName,
      valueFrom: {
        secretKeyRef: {
          name: 'neutral-gemini-decision',
          key: 'apiKey',
        },
      },
    });
    // Profile-only MLModel provider retains callableRuntime and satisfies Kubernetes runtime-access guarantees
    // (zero RUNTIME_ACCESS_PROVIDER_GUARANTEE_UNSUPPORTED errors in deployment planning / alchemy-preview).
    // typecast: parsedGraph is the compiler-emitted application-graph.json validated by compileTypeKroComposition.
    const compiledGraph = parsedGraph as ApplicationGraph;
    const providerGuarantees = applicationProviderGuaranteesForGraph({
      graph: compiledGraph,
      target: 'kubernetes',
      profile: 'staging',
    });
    const mlGuaranteeManifest = providerGuarantees.find(
      (manifest) => manifest.capability.interface === 'MLModel'
        && manifest.capability.implementation === 'ml-gemini-decision',
    );
    expect(mlGuaranteeManifest).toBeDefined();
    expect(
      mlGuaranteeManifest?.guarantees.find((guarantee) => guarantee.id === 'runtime-access')?.disposition,
    ).toBe('bounded');

    const runtimeAccess = compileApplicationRuntimeAccessPlan({
      graph: compiledGraph,
      target: 'kubernetes',
      namespace: 'neutral-staging',
      profile: 'staging',
      workspaceRoot: await realpath(directory),
      targetResources: {},
      providerGuarantees,
    });
    const mlRuntimeAccessErrors = runtimeAccess.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'error'
        && (diagnostic.code === 'RUNTIME_ACCESS_PROVIDER_GUARANTEE_UNSUPPORTED'
          || diagnostic.message.includes(providerNodeId)),
    );
    expect(mlRuntimeAccessErrors).toEqual([]);
  }, 120_000);
});
