// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationFeedNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const fixture = (name: string) => new URL(`./fixtures/feed-model-record/${name}`, import.meta.url).pathname;

it('binds the models a feed handle reaches through a captured model record passed to helpers', async () => {
  const entrypoint = fixture('app.ts');
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  const modelId = (name: string) => graph.nodes.find(node => node.kind === 'model' && node.name === name)?.id;
  const [entry, tally] = [modelId('Entry'), modelId('Tally')];
  expect(entry && tally).toBeTruthy();
  // Each model is bound at its own path in the record, with write access: the helpers may call any method.
  expect(feed?.functionNativeTransaction).toMatchObject({ mode: 'write', models: [{ nodeId: entry }, { nodeId: tally }] });
  // (resync.complete also hands `models.counters.Tally` itself to a helper, which binds it for writing: the helper may call any method.)
  expect(feed?.functionNativeTransaction?.modelBindings).toEqual(expect.arrayContaining([
    { identifier: 'models.Entry', model: { nodeId: entry }, access: 'write', writeMode: 'create' },
    { identifier: 'models.counters.Tally', model: { nodeId: tally }, access: 'write', writeMode: 'mutate' },
  ]));
  // A route that hands the same record to the same helper binds the same models.
  const server = graph.nodes.find(node => node.kind === 'server');
  const route = server?.kind === 'server' ? server.routes.find(candidate => candidate.id === 'touch') : undefined;
  expect(route?.functionNative?.transaction?.models).toEqual([{ nodeId: entry }, { nodeId: tally }]);

  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-model-record-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const worker = artifacts.find(artifact => artifact.kind === 'feedWorker');
    if (!worker) throw new Error('No feed worker was generated.');
    const generated = await readFile(join(root, worker.name, 'feed-worker.generated.ts'), 'utf8');
    const runtimeName = (id: string | undefined) => {
      const model = graph.nodes.find(node => node.id === id);
      return model?.kind === 'model' ? model.runtime?.name : undefined;
    };
    // The worker loads both models into the page transaction and rebuilds the record from their handles.
    const models = /\n {2}models: (\[.*\]),\n/u.exec(generated)?.[1];
    expect(JSON.parse(models ?? '[]').map((model: { runtime: { name: string } }) => model.runtime.name).sort())
      .toEqual([runtimeName(entry), runtimeName(tally)].sort());
    expect(generated).toContain(`const bindings = { "models": { "counters": { "Tally": createApplicationNativeModelHandle(${JSON.stringify(runtimeName(tally))}) }, "Entry": createApplicationNativeModelHandle(${JSON.stringify(runtimeName(entry))}) } };`);
    expect(generated).toContain("contextSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET')");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);

it('binds a model a feed handle hands bare to a helper with write access', async () => {
  const discovered = await discoverApplicationGraphWithExports(fixture('bare.ts'), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  const entry = graph.nodes.find(node => node.kind === 'model' && node.name === 'Entry')?.id;
  expect(entry).toBeTruthy();
  // The helper inserts and edits the model it receives, so the page transaction and the workload's grant must allow writes.
  expect(feed?.functionNativeTransaction).toMatchObject({ mode: 'write', models: [{ nodeId: entry }] });
  expect(feed?.functionNativeTransaction?.modelBindings).toEqual([{ identifier: 'Entry', model: { nodeId: entry }, access: 'write', writeMode: 'mutate' }]);
}, 240_000);

it.each(['spread.ts', 'spread-inline.ts', 'spread-imported.ts', 'spread-imported-inline.ts', 'spread-page.ts'])('binds every model of groups spread into the record a feed handle passes (%s)', async (file) => {
  const discovered = await discoverApplicationGraphWithExports(fixture(file), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  const modelId = (name: string) => graph.nodes.find(node => node.kind === 'model' && node.name === name)?.id;
  const [entry, tally] = [modelId('Entry'), modelId('Tally')];
  expect(entry && tally).toBeTruthy();
  // Every model of both spread groups reaches the page transaction, whether the record is spread inline in the
  // handle or page.complete or in a module const, and whether the groups are local or imported; none is left out.
  expect(feed?.functionNativeTransaction).toMatchObject({ mode: 'write', models: [{ nodeId: entry }, { nodeId: tally }] });
}, 240_000);

it.each([
  ['refused-array.ts', 'models', 'an array, Map or Set holding models has no bindable path'],
  ['refused-mixed.ts', 'models', 'it also holds models.pageSize'],
])('refuses a feed handle that reaches models it cannot bind (%s)', async (file, binding, reason) => {
  const discovered = await discoverApplicationGraphWithExports(fixture(file), 'composition', { profile: 'local' });
  expect(discovered.ok).toBe(false);
  if (discovered.ok) return;
  expect(discovered.error.message).toContain('APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED');
  expect(discovered.error.message).toContain(`Application feed neutral.model-`);
  expect(discovered.error.message).toContain(`through ${binding}`);
  expect(discovered.error.message).toContain(reason);
}, 240_000);
