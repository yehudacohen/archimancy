import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { expect, test } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

const closureEntrypoint = new URL(
  './fixtures/native-before-commit-closure.ts',
  import.meta.url,
).pathname;
let closureGraph: ReturnType<typeof discoverApplicationGraph> | undefined;
const discoverClosureGraph = () => {
  closureGraph ??= discoverApplicationGraph(
    closureEntrypoint,
    'nativeBeforeCommitClosureApplication',
  );
  return closureGraph;
};

test('captures a native beforeCommit closure before emission', async () => {
  const entrypoint = closureEntrypoint;
  const discovered = await discoverClosureGraph();
  expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
  if (!discovered.ok) return;
  const handler = discovered.value.nodes.find(
    (node) => node.kind === 'commandHandler' && node.beforeCommit,
  );
  expect(handler).toBeDefined();
  if (handler?.kind !== 'commandHandler') return;
  expect(handler.queryBindings).toEqual([
    { identifier: 'CurrentAuthority', query: { nodeId: 'query.Record.currentAuthority' } },
  ]);
  expect(handler.beforeCommit?.dependencies?.source).toContain('serverOwnedFields');
  expect(handler.beforeCommit?.dependencies?.source).toContain('admittedOwner');
  expect(handler.beforeCommit?.dependencies?.source).not.toContain('RecordModel.view');
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-c814-native-'));
  try {
    const artifacts = await emitGeneratedApplicationProcessors({
      graph: discovered.value,
      outDir,
      entrypoint,
      executionTarget: 'local',
    });
    const directory = dirname(artifacts[0]?.sourcePath ?? '');
    const moduleName = (await readdir(directory)).find((name) => name.startsWith('before-commit-'));
    expect(moduleName).toBeDefined();
    const callbackModule = join(directory, moduleName ?? '');
    const callbackSource = await readFile(callbackModule, 'utf8');
    expect(callbackSource).toContain('serverOwnedFields');
    expect(callbackSource).toContain('normalizeOwnedReference');
    expect(callbackSource).not.toContain("app('native-before-commit-closure')");
    expect(callbackSource).not.toContain('RecordModel.view');
    expect(await readFile(artifacts[0]?.sourcePath ?? '', 'utf8')).toContain(
      'archimancy-command-query-transaction-required',
    );

    const executable = join(outDir, 'callback.mjs');
    await build({
      entryPoints: [callbackModule],
      outfile: executable,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
    });
    // static-import-exception: the test executes the just-emitted temporary module; typecast: its generated export has the compiler-owned callback factory contract.
    const { createCallback } = await import(`${pathToFileURL(executable).href}?c814=${Date.now()}`) as {
      readonly createCallback: (bindings: Readonly<Record<string, unknown>>) => (
        record: Readonly<Record<string, unknown>>,
        input: Readonly<Record<string, unknown>>,
        context: Readonly<Record<string, unknown>>,
      ) => Promise<void>;
    };
    let reads = 0;
    const patches: unknown[] = [];
    const callback = createCallback({
      CurrentAuthority: async ({ principalId }: { readonly principalId: string }) => {
        reads += 1;
        return { allowed: true, principalId };
      },
      Related: {
        async get(id: string) {
          reads += 1;
          return { identity: id, value: { id } };
        },
      },
    });
    const record = {
      value: { id: ' record-1 ', relatedId: 'related-1' },
      patch(value: unknown) { patches.push(value); },
    };
    await callback(record, record.value, {
      principal: { id: 'principal-1', kind: 'user' },
    });
    expect({ reads, patches }).toEqual({
      reads: 2,
      patches: [{ spec: { ownerId: 'principal-1', id: 'record-1' } }],
    });
    reads = 0;
    patches.length = 0;
    await expect(callback(record, { ...record.value, ownerId: 'caller-owned' }, {
      principal: { id: 'principal-1', kind: 'user' },
    })).rejects.toThrow('Record ownership is server-owned.');
    expect({ reads, patches }).toEqual({ reads: 0, patches: [] });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);

test('rejects an unresolved native beforeCommit closure during discovery', async () => {
  const entrypoint = new URL('./fixtures/native-before-commit-unresolved.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(
    entrypoint,
    'nativeBeforeCommitUnresolvedApplication',
  );
  expect(discovered).toMatchObject({ ok: false });
  if (discovered.ok) return;
  expect(discovered.error.message).toMatch(
    /POST \/beforeCommit\/handler.*generated runtime: unresolvedPolicyValue/s,
  );
}, 120_000);

test('rejects a captured relational view from a different transaction authority', async () => {
  const discovered = await discoverClosureGraph();
  expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
  if (!discovered.ok) return;
  const graph = {
    ...discovered.value,
    nodes: discovered.value.nodes.map((node) => node.kind === 'query' && node.database
      ? {
          ...node,
          database: {
            ...node.database,
            name: `${node.database.name}-other`,
          },
        }
      : node),
  };
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-c814-cross-authority-'));
  try {
    await expect(emitGeneratedApplicationProcessors({
      graph,
      outDir,
      entrypoint: closureEntrypoint,
      executionTarget: 'local',
    })).rejects.toThrow(/cannot call.*command uses.*view uses.*across database authorities/s);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);
