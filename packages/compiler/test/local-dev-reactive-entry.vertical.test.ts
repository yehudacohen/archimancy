// CP1 owned-window gate. Real esbuild contexts/helper and generated reactive
// producer, pure neutral module execution. No provider/container/application
// lifecycle. Keep unselected until the warm-owner lifecycle and authority gates.
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { withGeneratedExecutionFileFinalization } from '../src/application-containers/execution-file-finalization.js';
import { assertGeneratedRuntimeExecutionFilesCurrent } from '../src/application-containers/execution-files.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { buildReactive, createLocalDevReactiveBuildOwner, withLocalDevReactiveWriterQuiescence } from '../src/bundling/local-dev-reactive-build-owner.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';
import { createLocalDevQueryPublicationOwner } from '../src/pipeline/local-dev-query-publication.js';
import { createLocalDevQueryStagePlan, localDevQueryStageDirectory, localDevQueryStagedFrame } from '../src/pipeline/local-dev-query-stage.js';
import { composeLocalDevQueryArtifacts, withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';

const gate = it.skipIf(process.env.ARCHIMANCY_LOCAL_DEV_REACTIVE_ENTRY_GATE !== '1');
gate('rebuilds changed bytes and newly preferred resolutions in the same actual context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-real-context-'));
  const graph = reactiveProcessorGraphFixture('event', 2, 8), entrypoint = import.meta.filename;
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: entrypoint });
  const input = join(root, 'input.ts'), helper = join(root, 'value.js'), outfile = join(root, 'runtime.mjs');
  const options = { entryPoints: [input], outfile, metafile: true, bundle: true, format: 'esm', platform: 'node', target: 'node22' } satisfies import('esbuild').BuildOptions;
  try {
    await writeFile(input, 'import { value } from "./value"; export const read = () => value;');
    await writeFile(helper, 'export const value=1;');
    const run = async () => {
      await owner.run(() => buildReactive(options, graph, entrypoint, true));
      const source = await readFile(outfile, 'utf8');
      // Execute only the fixed supplier-owned pure fixture, never an application
      // callback or a generated database-backed workload.
      // static-import-exception: output bytes change between rebuilds and must execute as a fresh pure neutral ESM module.
      const module: unknown = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
      if (!module || typeof module !== 'object' || !('read' in module) || typeof module.read !== 'function') throw new Error('NEUTRAL_EXPORT');
      return module.read();
    };
    expect(await run()).toBe(1);
    await writeFile(helper, 'export const value=2;'); expect(await run()).toBe(2);
    await writeFile(join(root, 'value.ts'), 'export const value=3;'); expect(await run()).toBe(3);
    expect(owner.observation()).toMatchObject({ contexts: 1, builds: 3, rebuilds: 2 });
  } finally { await owner.close(); await rm(root, { recursive: true, force: true }); }
}, 90_000);

gate('rebuilds a real query producer after disabled-map finalization without re-evaluating its graph', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-real-query-'));
  const application = app('dev-real-query', { namespace: 'dev-real-query' });
  const records = pgTable('dev_real_query_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const query = application.query('records.read.v1', { input: type({}), output: type({ ok: 'boolean' }),
    database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
  application.gateway('reads', { queries: [query], deployment: { namespace: 'dev-real-query', cursorSecret: { name: 'read-cursor', key: 'secret' },
    authenticate: async () => { throw new Error('Neutral denies authentication'); } } });
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('NEUTRAL_GRAPH');
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: import.meta.filename });
  const mask = process.umask(0o022);
  try {
    const emit = () => owner.run(() => withGeneratedExecutionFileFinalization(root, { emit: false }, () => emitGeneratedApplicationReactive({
      graph, entrypoint: import.meta.filename, outDir: root, executionTarget: 'local' })));
    const first = await emit(), second = await emit();
    expect(first).toHaveLength(1); expect(second).toHaveLength(1);
    expect(second[0]?.digest).toBe(first[0]?.digest);
    const artifact = second[0]; if (!artifact?.container.executionFiles) throw new Error('NEUTRAL_CONTRACT');
    await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, artifact.container.executionFiles);
    await expect(readFile(artifact.sourceMapPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(owner.observation()).toMatchObject({ contexts: 1, builds: 2, rebuilds: 1 });
  } finally { await owner.close(); process.umask(mask); await rm(root, { recursive: true, force: true }); }
}, 120_000);

gate('emits a changed pure query callback in one real retained context without evaluating its module graph again', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  let publication: Awaited<ReturnType<typeof createLocalDevQueryPublicationOwner>> | undefined;
  let primary: unknown, failed = false;
  const outDir = localDevQueryStageDirectory(f.root), before = JSON.stringify(f.graph);
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'local' });
  const response = async () => {
    const files = await readdir(outDir, { recursive: true });
    const sources = await Promise.all(files.filter(path => path.endsWith('.generated.ts')).map(path => readFile(join(outDir, path), 'utf8')));
    const selected = sources.filter(source => source.includes('input.value + '));
    expect(selected).toHaveLength(1); const source = selected[0]; if (!source) throw new Error('NEUTRAL_CALLBACK');
    // Only the fixed pure supplier fixture callback. Its declaring module starts
    // with a throwing sentinel and is never imported/evaluated by this test.
    const callback: unknown = runInNewContext(source.replace('export const callback =', 'const callback =') + '\ncallback;', Object.create(null), { timeout: 100 });
    if (typeof callback !== 'function') throw new Error('NEUTRAL_CALLBACK_EXPORT');
    return callback({ input: { value: 10 } });
  };
  try {
    await writeFile(f.file, f.source);
    const firstStarted = performance.now(), first = await owner.run(emit), baselineMs = performance.now() - firstStarted;
    expect(first).toHaveLength(2); expect(await response()).toEqual({ value: 11 });
    const sibling = first.find(artifact => !f.prepared.artifactNodeIds.includes(artifact.nodeId));
    const target = first.find(artifact => f.prepared.artifactNodeIds.includes(artifact.nodeId));
    if (!sibling || !target) throw new Error('NEUTRAL_ARTIFACTS');
    const siblingBytes = await readFile(sibling.sourcePath);
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const changedStarted = performance.now(), second = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    const changedMs = performance.now() - changedStarted;
    expect(second).toHaveLength(1); expect(second[0]?.nodeId).toBe(target.nodeId);
    const joined = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, second));
    expect(joined.artifacts).toHaveLength(1); expect(joined.changedArtifactCount).toBe(1);
    expect(joined.artifacts.some(artifact => artifact.nodeId === sibling.nodeId)).toBe(false);
    expect(await response()).toEqual({ value: 12 }); expect(second[0]?.digest).not.toBe(target.digest);
    publication = await createLocalDevQueryPublicationOwner(f.root, { maximumPlacements: 4, maximumOutputs: 32,
      maximumOutputBytes: 128 * 1024 * 1024, maximumStoredBytes: 256 * 1024 * 1024 });
    const storage = publication;
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root);
    const request = { nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}`,
      revision: 1, sourceDigest: `sha256:${'c'.repeat(64)}` };
    const published = await owner.run(() => withLocalDevReactiveWriterQuiescence(() =>
      storage.publishStaged(plan, request, localDevQueryStagedFrame(plan, request, joined))));
    expect(published.placements).toHaveLength(1);
    const placement = published.placements[0]?.placement, changedArtifact = second[0];
    if (!placement || !changedArtifact) throw new Error('NEUTRAL_PUBLICATION');
    expect(await readFile(placement.entrypoint)).toEqual(await readFile(changedArtifact.sourcePath));
    await published.assertCurrent();
    expect(await readFile(sibling.sourcePath)).toEqual(siblingBytes);
    console.info(JSON.stringify({ gate: 'neutral-query-affected-context', baselineMs, changedMs, emittedBaseline: first.length, emittedChanged: second.length }));
    expect(JSON.stringify(f.graph)).toBe(before);
    expect(owner.observation()).toMatchObject({ contexts: 2, builds: 3, rebuilds: 1 });
  } catch (cause) { primary = cause; failed = true; }
  const retired = await Promise.allSettled([owner.close(), ...(publication ? [publication.close()] : [])]);
  const failures = retired.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError([...(failed ? [primary] : []), ...failures], 'NEUTRAL_QUERY_GATE_RETIREMENT_INCOMPLETE');
  await f.close(); if (failed) throw primary;
}, 120_000);
