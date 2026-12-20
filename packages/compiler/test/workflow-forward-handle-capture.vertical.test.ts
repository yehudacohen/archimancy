import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

// A workflow callback reaches another workflow's handle through a module helper. The handle is
// bound to the callback only if it is initialized when the callback registers; otherwise the
// generated handler replayed the handle's declaration (and the application setup it reaches), so a
// worker re-registered the module's workflows on every run.
const header = `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('forward-handle', { namespace: 'forward-handle' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({
  provision: false,
  namespace: 'forward-handle',
  hostPort: 'hatchet:7070',
  apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'forward-handle' },
}));

const Phase = type({ phase: 'string' });
const Prior = type({ prior: 'string', admittedAt: 'string' });

async function observeParent(input: typeof Prior.infer): Promise<string> {
  const run = await Parent.attach({ provider: 'workflow', workflow: 'forward.parent.v1', run: input.prior }, input.admittedAt);
  return (await run.observe()).phase;
}

async function withObserver(
  observe: (input: typeof Prior.infer) => Promise<string>,
  input: typeof Prior.infer,
): Promise<string> {
  return observe(input);
}
`;
// The callback calls the helper, or passes it as a value to another helper.
const prepare = (body = 'async (input) => ({ phase: await observeParent(input) })') => `
const Prepare = application.workflow(
  'forward.prepare.v1',
  { input: Prior, output: Phase },
  {},
  ${body},
);
`;

const parent = (body: string) => `
const Parent = application.workflow(
  'forward.parent.v1',
  { input: Prior, output: Phase },
  {},
  ${body},
);
`;
const footer = `
export const forwardHandleApplication = application.composition;
`;

async function compile(source: string) {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-forward-handle-'));
  await writeFile(join(directory, 'application.ts'), source);
  const result = await compileTypeKroComposition({
    entrypoint: join(directory, 'application.ts'),
    compositionName: 'forwardHandleApplication',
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
  return { directory, result };
}

describe('workflow callback reaching another workflow handle through a helper', () => {
  it.each([
    ['calls the helper', undefined],
    ['passes the helper as a value', 'async (input) => ({ phase: await withObserver(observeParent, input) })'],
  ] as const)('refuses a handle that a later registration declares when the callback %s', async (_, body) => {
    // The parent runs the prepare workflow as a child, so no order declares both first.
    const { directory, result } = await compile(`${header}${prepare(body)}${parent('async (input) => Prepare(input)')}${footer}`);
    try {
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toMatch(/would replay the application registrations [^.]*\bParent\b/u);
      expect(result.error.message).toContain('from a callback registered after it');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);

  it('binds a handle declared before the registration and replays no declaration', async () => {
    const { directory, result } = await compile(`${header}${parent("async () => ({ phase: 'parent' })")}${prepare()}${footer}`);
    try {
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const handlers: string[] = [];
      for (const artifact of result.value.artifacts.workflowArtifacts) {
        const workerDir = dirname(artifact.sourcePath);
        for (const file of await readdir(workerDir)) {
          if (file.startsWith('handler-') && file.endsWith('.generated.ts')) {
            handlers.push(await readFile(join(workerDir, file), 'utf8'));
          }
        }
      }
      const reaching = handlers.filter((source) => source.includes('observeParent'));
      expect(reaching.length).toBeGreaterThan(0);
      for (const source of reaching) {
        expect(source).toContain('__archimancyBindings["Parent"]');
        expect(source).not.toMatch(/\.workflow\(/u);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);
});
