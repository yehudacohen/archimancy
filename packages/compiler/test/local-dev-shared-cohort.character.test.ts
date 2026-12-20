// Genuine workspace SDK context and immutable file publisher. No generated
// service, provider, network, application or native execution is selected.
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, expect, it } from 'vitest';
import { stop } from 'esbuild';
afterAll(() => stop());
import { buildReactive, createLocalDevReactiveBuildOwner } from '../src/bundling/local-dev-reactive-build-owner.js';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';
import { withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { withGeneratedExecutionFileFinalization } from '../src/application-containers/execution-file-finalization.js';
import { emitGeneratedApplicationFamilyWithSourceMapPolicy } from '../src/generated-application-source-map-policy.js';
import { withCompilerEmissionConcurrency } from '../src/emission-settlement.js';
import { assertGeneratedRuntimeExecutionFilesCurrent } from '../src/application-containers/execution-files.js';
import { observeLocalRuntimeModuleGraphLocation } from '../src/local-runtime-module-location.js';

it('retains the original shared context for a one-entry edit and preserves published sibling bytes', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-shared-cohort-')));
  const outdir = join(home, 'output'); await mkdir(outdir, { mode: 0o700 });
  const graph = reactiveProcessorGraphFixture('event', 2, 8), applicationEntrypoint = import.meta.filename;
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint });
  const publisher = await createPrivateArtifactOutputPublisher(join(home, 'published'));
  const alpha = join(home, 'alpha.ts'), beta = join(home, 'beta.ts'), common = join(home, 'shared.ts'), lazy = join(home, 'lazy.ts');
  const entries = [{ in: alpha, out: 'alpha/runtime' }, { in: beta, out: 'beta/runtime' }];
  const options = { entryPoints: entries, outdir, outExtension: { '.js': '.mjs' }, chunkNames: 'shared/chunk-[hash]',
    splitting: true, bundle: true, format: 'esm' as const, platform: 'node' as const, target: 'node22',
    mainFields: ['main'], conditions: ['node'], tsconfigRaw: { compilerOptions: {} },
    sourcemap: 'external' as const, sourcesContent: false, metafile: true as const, logLevel: 'silent' as const }; // typecast: fixed genuine SDK fixture options.
  let pin: Awaited<ReturnType<typeof publisher.pin>> | undefined;
  try {
    await writeFile(lazy, 'export const value = 99;\n', { mode: 0o600 });
    await writeFile(common, "export const shared = { value: 40 }; export const load = () => import('./lazy.ts');\n", { mode: 0o600 });
    await writeFile(alpha, "import {shared,load} from './shared.ts'; export const answer=shared.value+1; export {load};\n", { mode: 0o600 });
    await writeFile(beta, "import {shared,load} from './shared.ts'; export const answer=shared.value+2; export {load};\n", { mode: 0o600 });
    const first = await owner.run(() => buildReactive(options, graph, applicationEntrypoint, true));
    const sharedOutputs = Object.entries(first.metafile.outputs).filter(([path, row]) => path.endsWith('.mjs') && !row.entryPoint);
    expect(sharedOutputs).toHaveLength(1);
    const chunk = sharedOutputs[0]; if (!chunk) throw Error('NEUTRAL_SHARED_CHUNK_REQUIRED');
    const chunkPath = resolve(chunk[0]), beforeChunk = await readFile(chunkPath);
    const alphaOutput = join(outdir, 'alpha/runtime.mjs'), betaOutput = join(outdir, 'beta/runtime.mjs');
    const imports = [alphaOutput, betaOutput].map(path => Object.entries(first.metafile.outputs)
      .find(([name]) => resolve(name) === path)?.[1].imports.filter(row => !row.external).map(row => resolve(row.path)));
    expect(imports[0]).toContain(chunkPath); expect(imports[1]).toContain(chunkPath);
    const betaBytes = await readFile(betaOutput);
    const lazyOutputs = Object.entries(first.metafile.outputs).filter(([path, row]) => path.endsWith('.mjs')
      && row.entryPoint !== undefined && resolve(row.entryPoint) === lazy);
    expect(lazyOutputs).toHaveLength(1);
    const lazyOutput = lazyOutputs[0]; if (!lazyOutput) throw Error('NEUTRAL_LAZY_OUTPUT_REQUIRED');
    const lazyPath = resolve(lazyOutput[0]), beforeLazy = await readFile(lazyPath);
    const placement = await publisher.publish(outdir, betaOutput, [
      { path: betaOutput, mode: 0o600, contents: betaBytes }, { path: chunkPath, mode: 0o600, contents: beforeChunk },
      { path: lazyPath, mode: 0o600, contents: beforeLazy },
    ]);
    pin = await publisher.pin(placement);
    const digest = createHash('sha256').update(betaBytes).digest('hex');
    await writeFile(alpha, "import {shared,load} from './shared.ts'; export const answer=shared.value+3; export {load};\n");
    const changed = await owner.run(() => buildReactive({ ...options, entryPoints: entries.slice(0, 1) }, graph, applicationEntrypoint, true));
    expect(owner.observation()).toMatchObject({ contexts: 1, builds: 2, rebuilds: 1 });
    expect(Object.keys(changed.metafile.outputs).some(path => resolve(path) === betaOutput)).toBe(false);
    expect(Object.keys(changed.metafile.outputs).map(path => resolve(path))).toContain(alphaOutput);
    expect(await readFile(chunkPath)).toEqual(beforeChunk);
    expect(await readFile(lazyPath)).toEqual(beforeLazy);
    expect(Object.keys(changed.metafile.outputs).map(path => resolve(path))).toContain(lazyPath);
    expect(await readFile(betaOutput)).toEqual(betaBytes);
    await pin.assertCurrent();
    expect(createHash('sha256').update(await readFile(placement.entrypoint)).digest('hex')).toBe(digest);
    await expect(owner.run(() => buildReactive({ ...options, entryPoints: entries.slice(0, 1), minify: true }, graph, applicationEntrypoint, true)))
      .rejects.toThrow('check=options-changed');
    // Force idle eviction, then revisit only alpha. The replacement uses its
    // ORIGINAL two-entry cohort, returning only alpha's selected closure.
    for (let index = 0; index < 4; index++) await owner.run(() => buildReactive({
      ...options, outdir: join(home, 'evict-' + index),
    }, graph, applicationEntrypoint, true));
    expect(owner.observation()).toMatchObject({ contexts: 5, liveContexts: 4, contextEvictions: 1 });
    const recreated = await owner.run(() => buildReactive({ ...options, entryPoints: entries.slice(0, 1) }, graph, applicationEntrypoint, true));
    expect(owner.observation()).toMatchObject({ contexts: 5, liveContexts: 4, contextCreations: 6, contextEvictions: 2 });
    expect(Object.keys(recreated.metafile.outputs).some(path => resolve(path) === betaOutput)).toBe(false);
    expect(await readFile(betaOutput)).toEqual(betaBytes); expect(await readFile(lazyPath)).toEqual(beforeLazy); await pin.assertCurrent();
    const foreign = join(home, 'foreign.ts'); await writeFile(foreign, 'export const foreign=1;');
    await expect(owner.run(() => buildReactive({ ...options, entryPoints: [{ in: foreign, out: 'alpha/runtime' }] }, graph, applicationEntrypoint, true)))
      .rejects.toThrow('check=options-changed');
  } finally { pin?.release(); await owner.close(); await publisher.close(); await rm(home, { recursive: true, force: true }); }
});

it('uses standalone Local outputs and reuses only the edited context without evaluating service code', async ({ task }) => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-local-shared-emitter-')));
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const publisher = await createPrivateArtifactOutputPublisher(join(f.root, 'published-shared'));
  let siblingPin: Awaited<ReturnType<typeof publisher.pin>> | undefined;
  try {
    await writeFile(f.file, f.source);
    const artifacts = await owner.run(() =>
      emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: root, executionTarget: 'local' }));
    expect(artifacts).toHaveLength(2);
    expect(owner.observation()).toMatchObject({ contexts: 2, liveContexts: 2, builds: 2 });
    const moduleCounts: number[] = [];
    for (const artifact of artifacts) {
      const files = artifact.container.executionFiles;
      if (!files) throw Error('NEUTRAL_LOCAL_SHARED_FILES_REQUIRED');
      expect(files.apiVersion).toBe('archimancy.runtimeExecutionFiles/v1alpha1');
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, files);
      const entry = files.files.find(row => row.kind === 'entrypoint');
      if (!entry) throw Error('NEUTRAL_LOCAL_SHARED_ENTRY_REQUIRED');
      const modules = await Promise.all([entry, ...files.files.filter(row => row.kind === 'module')].map(async row => {
        const path = join(artifact.container.contextPath, row.path);
        return { path, source: await readFile(path, 'utf8') };
      }));
      const location = observeLocalRuntimeModuleGraphLocation(artifact.container.contextPath, modules);
      Object.defineProperty(task.meta, 'neutralLocalLocation' + moduleCounts.length, { value: location, enumerable: true });
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, files);
      expect(location).toEqual({ independent: true });
      moduleCounts.push(files.files.filter(row => row.kind === 'module').length);
    }
    expect(moduleCounts).toEqual([0, 0]);
    const sibling = artifacts.find(row => !f.prepared.artifactNodeIds.includes(row.nodeId));
    const original = artifacts.find(row => f.prepared.artifactNodeIds.includes(row.nodeId));
    const files = sibling?.container.executionFiles;
    if (!sibling || !original || !files) throw Error('NEUTRAL_LOCAL_SHARED_SIBLING_REQUIRED');
    const source = files.files.find(row => row.kind === 'entrypoint');
    if (!source) throw Error('NEUTRAL_LOCAL_SHARED_ENTRY_REQUIRED');
    const outputs = await Promise.all(files.files.map(async row => {
      const path = join(sibling.container.contextPath, row.path);
      return { path, mode: row.mode, contents: await readFile(path) };
    }));
    const placement = await publisher.publish(sibling.container.contextPath, join(sibling.container.contextPath, source.path), outputs);
    siblingPin = await publisher.pin(placement);
    const publishedBefore = await readFile(placement.entrypoint), publishedIdentity = await lstat(placement.entrypoint);
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, () =>
      emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: root, executionTarget: 'local' })));
    expect(changed.map(row => row.nodeId)).toEqual(f.prepared.artifactNodeIds);
    expect(changed[0]?.container.sourceDigest).not.toBe(original.container.sourceDigest);
    expect(owner.observation()).toMatchObject({ contexts: 2, liveContexts: 2, builds: 3, rebuilds: 1 });
    await siblingPin.assertCurrent();
    expect(await readFile(placement.entrypoint)).toEqual(publishedBefore);
    expect((await lstat(placement.entrypoint)).ino).toBe(publishedIdentity.ino);
    for (const artifact of changed) {
      const current = artifact.container.executionFiles;
      if (!current) throw Error('NEUTRAL_LOCAL_SHARED_FILES_REQUIRED');
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, current);
    }
  } finally { siblingPin?.release(); await owner.close(); await publisher.close(); await f.close(); await rm(root, { recursive: true, force: true }); }
}, 90000);


it('keeps Local lazy dependencies inside standalone output files', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-local-standalone-shape-')));
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  try {
    const artifacts = await owner.run(() => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: root, executionTarget: 'local' }));
    expect(artifacts).toHaveLength(2);
    for (const artifact of artifacts) {
      const files = artifact.container.executionFiles;
      if (!files) throw Error('NEUTRAL_LOCAL_FILES_REQUIRED');
      expect(files.apiVersion).toBe('archimancy.runtimeExecutionFiles/v1alpha1');
      expect(files.files.some(row => row.kind === 'module')).toBe(false);
      const meta = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
      expect(Object.keys(meta.outputs)).toHaveLength(2);
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, files);
    }
  } finally { await owner.close(); await f.close(); await rm(root, { recursive: true, force: true }); }
}, 90000);


it('reuses each original standalone context for generated query copies', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication: true });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-shared-query-copies-')));
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: root, executionTarget: 'local' });
  try {
    await writeFile(f.file, f.source);
    expect(await owner.run(emit)).toHaveLength(3);
    expect(owner.observation()).toMatchObject({ contexts: 3, builds: 3, rebuilds: 0 });
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect(changed.map(row => row.nodeId).sort()).toEqual(f.prepared.artifactNodeIds);
    expect(owner.observation()).toMatchObject({ contexts: 3, builds: 5, rebuilds: 2 });
    for (const artifact of changed) {
      const files = artifact.container.executionFiles;
      if (!files) throw Error('NEUTRAL_SHARED_COPY_FILES_REQUIRED');
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, files);
    }
  } finally { await owner.close(); await f.close(); await rm(root, { recursive: true, force: true }); }
}, 90000);

// Discriminate the real cold producer's map policy without application
// discovery, a private capture, generated-service evaluation or a provider.
it.each([true, false])('emits and reproves Local standalone outputs with source maps %s', async emit => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication: true });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-local-shared-map-policy-')));
  const policy = { emit };
  try {
    await writeFile(f.file, f.source);
    const artifacts = await emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'reactive', policy, () =>
      withGeneratedExecutionFileFinalization(root, policy, () => withCompilerEmissionConcurrency(4, () =>
        emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: join(root, 'reactive'), executionTarget: 'local' }))));
    expect(artifacts).toHaveLength(3);
    for (const artifact of artifacts) {
      const files = artifact.container.executionFiles;
      if (!files || !artifact.sourceMapPath) throw Error('NEUTRAL_SHARED_MAP_POLICY_FILES_REQUIRED');
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, files);
      if (emit) expect((await lstat(artifact.sourceMapPath)).isFile()).toBe(true);
      else await expect(lstat(artifact.sourceMapPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally { await f.close(); await rm(root, { recursive: true, force: true }); }
}, 90000);

