// Neutral regression: workflow tasks memoize their static model/operation wrapper objects and
// `createHandler(...)` closures once per worker process so `WeakMap<Model, ...>` caches hit across
// invocations and module-level helper state (such as process-local concurrency gates or caches) is
// not re-instantiated per invocation, while per-invocation execution/principal/operation authority
// stays strictly isolated via AsyncLocalStorage.
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApplicationNativeModelHandle } from '@archimancy/archimancy/stream-worker-runtime';
import { describe, expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

describe('workflow worker model-wrapper and handler memoization', () => {
  test('createApplicationNativeModelHandle memoizes frozen handles by model name', () => {
    const first = createApplicationNativeModelHandle('MemoizedOrder');
    const second = createApplicationNativeModelHandle('MemoizedOrder');
    const other = createApplicationNativeModelHandle('MemoizedInvoice');
    expect(first).toBe(second);
    expect(first.get).toBe(second.get);
    expect(first).not.toBe(other);
    expect(Object.isFrozen(first)).toBe(true);
  });

  test('generated workflow worker hoists frozen model wrappers and authored handlers once per worker while isolating concurrent invocations', async () => {
    const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-worker-memo-'));
    try {
      await mkdir(join(directory, 'migrations'));
      await writeFile(join(directory, 'migrations/0001.sql'), 'CREATE TABLE memo_items (id text PRIMARY KEY, label text NOT NULL);');
      await writeFile(join(directory, 'application.ts'), `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('memo-worker', { namespace: 'memo-worker' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({
  provision: false,
  namespace: 'memo-worker',
  hostPort: 'hatchet:7070',
  apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'memo-worker' },
}));
const memoItems = pgTable('memo_items', { id: text('id').primaryKey(), label: text('label').notNull() });
const database = application.database.postgres('catalog', { schema: { memoItems }, migrations: { path: './migrations' } });
const MemoItem = application.model(memoItems, { name: 'MemoItem', database });

let invocationCounter = 0;
const modelWrapperHits = new WeakMap<object, number>();
function touchModelWrapper(model: object): number {
  const next = (modelWrapperHits.get(model) ?? 0) + 1;
  modelWrapperHits.set(model, next);
  return next;
}

application.workflow(
  'memo.record.v1',
  { input: type({ id: 'string', label: 'string' }), output: type({ count: 'number', hits: 'number', label: 'string' }) },
  {
    retries: 1,
    authority: [MemoItem.create.all()],
    principal: input => ({ id: 'memo:' + input.id, claims: {}, authorizationVersion: 'v1' }),
  },
  async input => {
    invocationCounter += 1;
    const count = invocationCounter;
    const hits = touchModelWrapper(MemoItem);
    const created = await MemoItem.create({ id: input.id, label: input.label });
    const fetched = await MemoItem.get(input.id);
    return { count, hits, label: fetched?.value.label ?? created.value.label };
  },
);

export const memoApplication = application.composition;
`);
      const outDir = join(directory, 'dist');
      const result = await compileTypeKroComposition({
        entrypoint: join(directory, 'application.ts'),
        compositionName: 'memoApplication',
        outDir,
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
      const workerDir = join(outDir, 'typekro/workflows/archimancy-hatchet');
      const worker = await readFile(join(workerDir, 'workflow-worker.generated.ts'), 'utf8');

      // Static bindings and authored handler are hoisted once at module scope, not re-created inside `fn`.
      expect(worker).toContain('_directBindings = freezeStaticBindings(');
      expect(worker).toContain('_authoredHandler = handler_');
      expect(worker).toContain('scopedTaskOperation("MemoItem.create")');
      expect(worker).toContain('const authoredHandler = declaration_');

      // Execute the generated handler module through a mock scoped runtime to verify runtime invariants:
      // (1) WeakMap<Model> hits accumulate (1 -> 2 -> 3) across invocations;
      // (2) module-level `let invocationCounter` persists (1 -> 2 -> 3);
      // (3) concurrent overlapping invocations stay strictly isolated on `execution.operations` via AsyncLocalStorage.
      const handlerMatch = worker.match(/from "\.\/(handler-[^"]+\.generated\.ts)"/u);
      const handlerFile = handlerMatch?.[1];
      if (!handlerFile) throw new Error('Expected generated handler module import in workflow-worker.generated.ts.');
      const handlerModuleSource = await readFile(join(workerDir, handlerFile), 'utf8');
      // typecast: evaluates the generated handler factory module source in this test harness.
      const createHandler = new Function(
        `${handlerModuleSource.replace(/export function createHandler/u, 'function createHandler')}\nreturn createHandler;`,
      )() as (bindings: Record<string, unknown>) => (input: { id: string; label: string }) => Promise<{ count: number; hits: number; label: string }>;

      const directOperationScope = new AsyncLocalStorage<{
        readonly taskExecution: { readonly operations: Record<string, (input: { id: string; label: string }) => Promise<{ value: { label: string } }>> };
      }>();
      const scopedOperation = (input: { id: string; label: string }) => {
        const invoke = directOperationScope.getStore()?.taskExecution.operations['MemoItem.create'];
        if (!invoke) throw new Error('missing active scope');
        return invoke(input);
      };
      const memoizedBindings = Object.freeze({
        MemoItem: Object.freeze({
          create: scopedOperation,
          get: async () => undefined,
        }),
      });
      const authoredHandler = createHandler(memoizedBindings);

      const seenPrincipals: string[] = [];
      const runWithPrincipal = (principalId: string, delayMs: number, input: { id: string; label: string }) =>
        directOperationScope.run(
          {
            taskExecution: {
              operations: {
                'MemoItem.create': async (payload) => {
                  await new Promise((resolve) => setTimeout(resolve, delayMs));
                  seenPrincipals.push(`${principalId}:${payload.id}`);
                  return { value: { label: `${principalId}:${payload.label}` } };
                },
              },
            },
          },
          () => authoredHandler(input),
        );

      const [first, second] = await Promise.all([
        runWithPrincipal('p-slow', 25, { id: 'a', label: 'alpha' }),
        runWithPrincipal('p-fast', 5, { id: 'b', label: 'beta' }),
      ]);
      const third = await runWithPrincipal('p-third', 0, { id: 'c', label: 'gamma' });

      expect(first.label).toBe('p-slow:alpha');
      expect(second.label).toBe('p-fast:beta');
      expect(third.label).toBe('p-third:gamma');
      expect([first.count, second.count, third.count].sort((a, b) => a - b)).toEqual([1, 2, 3]);
      expect([first.hits, second.hits, third.hits].sort((a, b) => a - b)).toEqual([1, 2, 3]);
      expect(seenPrincipals).toEqual(['p-fast:b', 'p-slow:a', 'p-third:c']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
});
