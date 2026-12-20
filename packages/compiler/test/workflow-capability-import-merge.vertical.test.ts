import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { AI } from '@archimancy/ai';
import type { ApplicationTaskHandlerNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { generatedHandlerModule, generatedHandlerModuleOptions } from '../src/application-workflows/source.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

function taskHandlerFixture(
  overrides: {
    readonly handlerSource?: string;
    readonly handlerDependencies?: ApplicationTaskHandlerNode['handlerDependencies'];
    readonly capabilities?: ApplicationTaskHandlerNode['capabilities'];
    readonly providerBindings?: ApplicationTaskHandlerNode['providerBindings'];
  } = {},
): ApplicationTaskHandlerNode {
  return {
    id: 'taskHandler.analyze.v1',
    kind: 'taskHandler',
    name: 'analyze.v1',
    stability: 'stable',
    task: { nodeId: 'task.analyze.v1' },
    workflowEngine: { nodeId: 'provider.workflowEngine', interface: 'WorkflowEngine' },
    capabilities: overrides.capabilities ?? [{ nodeId: 'provider.ai', interface: 'AI' }],
    ...(overrides.providerBindings ? { providerBindings: overrides.providerBindings } : {}),
    retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 1000, maxDelayMs: 30_000, factor: 2 },
    executionTimeoutSeconds: 60,
    scheduleTimeoutSeconds: 60,
    idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
    effectBoundary: 'externalEffectsAllowed',
    handlerSource: overrides.handlerSource ?? 'async (input, context) => ({ ok: true })',
    ...(overrides.handlerDependencies ? { handlerDependencies: overrides.handlerDependencies } : {}),
  };
}

describe('workflow task capability import merging', () => {
  it('preserves and merges imported AI token methods and capabilities alongside runtime capability binding', async () => {
    const handler = taskHandlerFixture({
      handlerSource: `async (input, context) => {
        const ai = context.use(AI);
        const qualified = context.use(WorkerInference);
        return {
          model: WorkerModel,
          directCap: ai.id,
          qualifiedCap: qualified.id,
          prompt: input.prompt,
        };
      }`,
      handlerDependencies: {
        source: `
          import { AI } from '@archimancy/ai';
          const WorkerInference = AI.named('worker-inference');
          const WorkerModel = AI.model('worker-default-v1', {
            inference: WorkerInference,
            capabilities: [AI.chat, AI.structuredOutput],
          });
        `,
        resolveDir: '/workspace/application',
      },
    });

    const options = generatedHandlerModuleOptions(handler, ['AI']);
    expect(options.injectedIdentifiers).toContain('AI');
    expect(options.injectedBindingPaths).toContain('AI.name');
    expect(options.injectedBindingPaths).not.toContain('AI');

    const source = generatedHandlerModule(handler, ['AI']);
    expect(source).toContain("import { AI as __archimancyCapturedAI } from '@archimancy/ai'");
    expect(source).toContain(
      'const AI = __archimancyMergeCapturedBinding(__archimancyCapturedAI, __archimancyBindings["AI"])',
    );

    const executable = source
      .replace(
        "import { AI as __archimancyCapturedAI } from '@archimancy/ai';",
        '',
      )
      .replace('export function createHandler', 'function createHandler');
    const createHandler = runInNewContext(`${executable}\ncreateHandler`, {
      __archimancyCapturedAI: AI,
    });
    const run = createHandler({
      AI: Object.freeze({ name: 'AI' }),
    });
    const usedTokens: unknown[] = [];
    const result = await run(
      { prompt: 'hello' },
      {
        use(token: { readonly name?: unknown }) {
          usedTokens.push(token?.name);
          if (token?.name !== 'AI') {
            throw new Error(`Unexpected capability token ${String(token?.name)}`);
          }
          return { id: 'admitted-ai-runtime' };
        },
      },
    );

    expect(usedTokens).toEqual(['AI', 'AI']);
    expect(result).toMatchObject({
      directCap: 'admitted-ai-runtime',
      qualifiedCap: 'admitted-ai-runtime',
      prompt: 'hello',
      model: {
        apiVersion: 'archimancy.aiModel/v1alpha1',
        name: 'worker-default-v1',
        capabilities: [AI.chat, AI.structuredOutput],
        inference: {
          qualification: {
            capability: 'AI',
            name: 'worker-inference',
            key: 'AI@v1alpha1:worker-inference',
          },
        },
      },
    });
  });

  it('keeps pure context.use(AI) tasks free of unused @archimancy/ai imports', () => {
    const handler = taskHandlerFixture({
      handlerSource: 'async (_input, context) => context.use(AI)',
      handlerDependencies: {
        source: "import { AI } from '@archimancy/ai';",
        resolveDir: '/workspace/application',
      },
    });

    const source = generatedHandlerModule(handler, ['AI']);
    expect(source).not.toContain('from "@archimancy/ai"');
    expect(source).toContain('const AI = __archimancyBindings["AI"]');
  });

  it('passes exact dotted provider binding paths without bare roots into injectedBindingPaths', () => {
    const handler = taskHandlerFixture({
      capabilities: [],
      providerBindings: [
        {
          identifier: 'Search.web',
          provider: { nodeId: 'provider.search', interface: 'WebSearch' },
          operation: { member: 'web' },
        },
      ],
      handlerSource: `async (input) => {
        const normalized = Search.formatQuery(input.query);
        return Search.web({ query: normalized });
      }`,
      handlerDependencies: {
        source: "import { Search } from './search-tools.js';",
        resolveDir: '/workspace/application',
      },
    });

    const options = generatedHandlerModuleOptions(handler, []);
    expect(options.injectedIdentifiers).toContain('Search');
    expect(options.injectedBindingPaths).toContain('Search.web');
    expect(options.injectedBindingPaths).not.toContain('Search');

    const source = generatedHandlerModule(handler, []);
    expect(source).toContain("import { Search as __archimancyCapturedSearch } from '/workspace/application/search-tools.js'");
    expect(source).toContain(
      'const Search = __archimancyMergeCapturedBinding(__archimancyCapturedSearch, __archimancyBindings["Search"])',
    );
  });

  it('injects token-projected qualified provider bindings when omitted from handlerDependencies', async () => {
    const qualification = {
      apiVersion: 'archimancy.providerQualification/v1alpha1' as const,
      capability: 'AI',
      name: 'worker-inference',
      compatibilityRevision: 'v1alpha1',
      key: 'AI@v1alpha1:worker-inference',
    };
    const handler = taskHandlerFixture({
      providerBindings: [
        {
          identifier: 'WorkerInference',
          placement: 'providerDependency',
          projection: 'token',
          provider: Object.assign(
            {
              nodeId: 'provider.ai.v1alpha1.worker-inference',
              interface: 'AI' as const,
            },
            { qualification },
          ),
        },
      ],
      handlerSource: `async (input, context) => {
        const ai = context.use(WorkerInference);
        return {
          model: WorkerModel,
          runtimeId: ai.id,
          prompt: input.prompt,
        };
      }`,
      handlerDependencies: {
        source: `
          import { AI } from '@archimancy/ai';
          const WorkerModel = AI.model('worker-default-v1', {
            inference: WorkerInference,
            capabilities: [AI.chat, AI.structuredOutput],
          });
        `,
        resolveDir: '/workspace/application',
      },
    });

    const options = generatedHandlerModuleOptions(handler, ['AI']);
    expect(options.injectedIdentifiers).toContain('WorkerInference');
    expect(options.injectedBindingPaths).toContain('WorkerInference.name');
    expect(options.injectedBindingPaths).toContain('WorkerInference.qualification');
    expect(options.injectedBindingPaths).not.toContain('WorkerInference');

    const source = generatedHandlerModule(handler, ['AI']);
    expect(source).toContain('const WorkerInference = __archimancyBindings["WorkerInference"]');
    const executable = source
      .replace("import { AI as __archimancyCapturedAI } from '@archimancy/ai';", '')
      .replace('export function createHandler', 'function createHandler');
    const createHandler = runInNewContext(`${executable}\ncreateHandler`, {
      __archimancyCapturedAI: AI,
    });
    const run = createHandler({
      AI: Object.freeze({ name: 'AI' }),
      WorkerInference: Object.freeze({ name: 'AI', qualification }),
    });
    const result = await run(
      { prompt: 'hello' },
      {
        use(token: { readonly name?: unknown }) {
          if (token?.name !== 'AI') {
            throw new Error(`Unexpected capability token ${String(token?.name)}`);
          }
          return { id: 'qualified-ai-runtime' };
        },
      },
    );
    expect(result).toMatchObject({
      runtimeId: 'qualified-ai-runtime',
      prompt: 'hello',
      model: {
        name: 'worker-default-v1',
        inference: { qualification },
      },
    });
  });

  it('compiles a workflow task using AI.model and context.use(AI.named(...)) end-to-end without ReferenceError or shadowing', async () => {
    const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-ai-merge-'));
    try {
      await mkdir(join(directory, 'migrations'));
      await writeFile(join(directory, 'migrations', '0000_init.sql'), '-- fixture\n');
      await writeFile(
        join(directory, 'application.ts'),
        `
import { AI } from '@archimancy/ai';
import { app, postgres, trustedContext, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationConversations } from '@archimancy/conversations';

const application = app('workflow-ai-merge', { namespace: 'workflow-ai-merge' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({
  provision: false,
  namespace: 'workflow-ai-merge',
  hostPort: 'hatchet:7070',
  apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'workflow-ai-merge' },
}));
const database = application.database.postgres('application', {
  schema: { applicationConversations },
  migrations: { path: './migrations' },
  access: postgres.rls({
    context: trustedContext('principalScope', { schema: type('string') }),
    column: 'principalScope',
    setting: 'archimancy.context.agentConversationScope',
  }),
});
application.model(applicationConversations, { name: 'Conversation', database });
const WorkerInference = AI.named('worker-inference');
application.provide(WorkerInference, AI.deterministic({
  fixture: { response: '{"summary":"ok"}' },
}));
const WorkerModel = AI.model('worker-default-v1', {
  inference: WorkerInference,
  capabilities: [AI.chat, AI.structuredOutput],
});

application.workflow(
  'analysis.run.v1',
  {
    input: type({ prompt: 'string' }),
    output: type({ modelName: 'string', text: 'string' }),
  },
  {
    requires: [WorkerInference],
  },
  async (input, context) => {
    const ai = context.use(WorkerInference);
    const reply = await ai.generate({
      model: WorkerModel,
      messages: [{ role: 'user', content: input.prompt }],
    });
    return {
      modelName: WorkerModel.name,
      text: reply.text,
    };
  },
);

export const workflowAiMergeApplication = application.composition;
`,
      );
      const result = await compileTypeKroComposition({
        entrypoint: join(directory, 'application.ts'),
        compositionName: 'workflowAiMergeApplication',
        outDir: join(directory, 'dist'),
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
        },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const artifact = result.value.artifacts.workflowArtifacts[0];
      if (!artifact) throw new Error('Missing workflow artifact');
      const workerDir = dirname(artifact.sourcePath);
      const files = await readdir(workerDir);
      const handlerFiles = files.filter((file) => file.startsWith('handler-') && file.endsWith('.generated.ts'));
      expect(handlerFiles.length).toBeGreaterThan(0);
      const handlerSources = await Promise.all(
        handlerFiles.map((file) => readFile(join(workerDir, file), 'utf8')),
      );
      const aiTaskHandler = handlerSources.find((content) => content.includes('WorkerModel'));
      expect(aiTaskHandler).toBeDefined();
      expect(aiTaskHandler).toContain("import { AI as __archimancyCapturedAI } from '@archimancy/ai'");
      expect(aiTaskHandler).toContain(
        'const AI = __archimancyMergeCapturedBinding(__archimancyCapturedAI, __archimancyBindings["AI"])',
      );
      expect(aiTaskHandler).toContain('const WorkerInference = __archimancyBindings["WorkerInference"]');

      const workerSource = await readFile(join(workerDir, 'workflow-worker.generated.ts'), 'utf8');
      expect(workerSource).toContain('"WorkerInference": Object.freeze({"name":"AI","qualification":');
      expect(workerSource).toContain('"AI@v1alpha1:worker-inference"');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
