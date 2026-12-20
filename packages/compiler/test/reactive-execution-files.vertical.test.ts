// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Real authored graph, reactive preparation/finish and container emitter. Only
// bundling is inert: no discovery, esbuild service, Worker, SQL or native child.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import type { BuildOptions, Metafile } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { withGeneratedExecutionFileFinalization, finalizeGeneratedExecutionArtifact, assertFinalizedGeneratedExecutionArtifact } from '../src/application-containers/execution-file-finalization.js';
import { packRetainedDebugCapsule } from '../src/artifacts/retained-debug-capsule.js';
import { writeArtifactInventory } from '../src/artifacts/storage.js';
import { assertGeneratedRuntimeExecutionFilesCurrent, captureGeneratedRuntimeExecutionFiles } from '../src/application-containers/execution-files.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';

const observedBuilds = vi.hoisted(() => ({ plugins: [] as string[][], legacyMapSelection: false }));
vi.mock('../src/application-containers/index.js', async original => {
  const actual = await original<typeof import('../src/application-containers/index.js')>();
  return { ...actual, emitGeneratedApplicationContainer: async (...args: Parameters<typeof actual.emitGeneratedApplicationContainer>) => {
    const artifact = await actual.emitGeneratedApplicationContainer(...args);
    if (!observedBuilds.legacyMapSelection || !artifact.executionFiles) return artifact;
    // Causal old-producer control: record the image-excluded physical map,
    // exactly the prior defect, without altering the finalizer or its policy.
    const executionFiles = await captureGeneratedRuntimeExecutionFiles(artifact.contextPath,
      [...artifact.executionFiles.files, { kind: 'source-map', path: 'runtime.mjs.map' }]);
    return { ...artifact, executionFiles };
  } };
});
vi.mock('../src/bundling/observed-esbuild.js', () => ({ build: async (options: BuildOptions) => {
  observedBuilds.plugins.push((options.plugins ?? []).map(plugin => plugin.name));
  const meta: Metafile = { inputs: {}, outputs: {} };
  const entries = options.entryPoints;
  if (!Array.isArray(entries)) throw new Error('NEUTRAL_BUILD_ENTRY_SHAPE');
  for (const entry of entries) {
    const source = typeof entry === 'string' ? entry : entry.in;
    const output = options.outfile ?? (typeof entry === 'string' || !options.outdir ? undefined : join(options.outdir, entry.out + '.mjs'));
    if (!output) throw new Error('NEUTRAL_BUILD_OUTPUT_SHAPE');
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, 'export const neutralValue=1;', { mode: 0o600 });
    await writeFile(output + '.map', '{"version":3,"sources":[],"mappings":""}', { mode: 0o600 });
    meta.inputs[source] = { bytes: 1, imports: [] };
    meta.outputs[output] = { bytes: 28, entryPoint: source, inputs: { [source]: { bytesInOutput: 28 } }, imports: [], exports: ['neutralValue'] };
    meta.outputs[output + '.map'] = { bytes: 42, inputs: {}, imports: [], exports: [] };
  }
  return { metafile: meta };
} }));

it.each([0o022, 0o002])('records or safely omits selected files through the actual query producer at umask %s', async mask => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-reactive-execution-files-')));
  const previous = process.umask(mask);
  try {
    const application = app('runtime-files', { namespace: 'runtime-files' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'runtime-files',
      subject: 'reader', audience: ['runtime-files'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1' }));
    const records = pgTable('runtime_file_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    const query = application.query('records.read.v1', { input: type({}), output: type({ ok: 'boolean' }),
      database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
    application.gateway('reads', { queries: [query], deployment: { namespace: 'runtime-files',
      cursorSecret: { name: 'read-cursor', key: 'secret' } } });
    const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('MISSING_NEUTRAL_GRAPH');
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: join(root, 'query'), entrypoint: import.meta.filename });
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('MISSING_NEUTRAL_GATEWAY');
    const contract = gateway.container.executionFiles;
    if (mask === 0o022) {
      expect(contract?.files.map(file => file.kind).sort()).toEqual(['dockerfile', 'dockerignore', 'entrypoint']);
      if (!contract) throw new Error('MISSING_EXECUTION_FILES');
      await assertGeneratedRuntimeExecutionFilesCurrent(gateway.container.contextPath, root, contract);
    } else expect(contract).toBeUndefined();
    const manifest = JSON.parse(await readFile(gateway.manifestPath, 'utf8'));
    expect(manifest.spec.container.executionFiles).toEqual(contract);
    const workers = await emitGeneratedApplicationReactive({ graph: reactiveProcessorGraphFixture('event', 2, 8),
      outDir: join(root, 'worker'), entrypoint: import.meta.filename, executionTarget: 'local' });
    expect(workers).toHaveLength(1);
    expect(observedBuilds.plugins.at(-2)).toContain('archimancy-generated-reactive-framework-resolution');
    expect(observedBuilds.plugins.at(-1)).toContain('archimancy-generated-reactive-framework-resolution');
    expect(workers[0]?.kind).toBe('streamProcessorWorker');
    expect(workers[0]?.container.executionFiles).toBeUndefined();
  } finally { process.umask(previous); await rm(root, { recursive: true, force: true }); }
});


it.each(['local', 'kubernetes', 'aws-local', 'aws'] as const)('uses the closed SQL producer only for the supported Local query family (%s)', async executionTarget => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-sql-producer-')));
  try {
    const application = app('query-port-' + executionTarget, { namespace: 'query-port' });
    const records = pgTable('query_port_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    const query = application.query('records.read.v1', { input: type({}), output: type({ ok: 'boolean' }),
      database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
    application.gateway('reads', { queries: [query], deployment: { namespace: 'query-port', cursorSecret: { name: 'read-cursor', key: 'secret' },
      authenticate: async () => { throw new Error('Neutral source fixture denies authentication'); } } });
    const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('MISSING_NEUTRAL_GRAPH');
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint: import.meta.filename, executionTarget });
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('MISSING_NEUTRAL_GATEWAY');
    const source = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
    if (executionTarget === 'local') {
      expect(source).toContain("from '@archimancy/runtime-postgres/query-runtime'");
      expect(source).not.toContain("import postgres from 'postgres'");
      expect(source).toMatch(/operationAuthoritySql = createApplicationPostgresQueryRuntime\([^;]+\)\.client;/u);
      expect(source).toMatch(/Db = [A-Za-z_0-9]+Runtime\.database;/u);
      expect(observedBuilds.plugins.at(-1)).toContain('archimancy-closed-query-postgres');
    } else {
      expect(source).toContain("import postgres from 'postgres'");
      expect(source).not.toContain("from '@archimancy/runtime-postgres/query-runtime'");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});


it.each([false, true])('finalizes each of ten query contracts before the next family (old selection=%s)', async legacy => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-finalization-')));
  const previous = process.umask(0o022);
  observedBuilds.legacyMapSelection = legacy;
  try {
    const application = app('query-finalization', { namespace: 'query-finalization' });
    const records = pgTable('query_finalization_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    for (let index = 0; index < 10; index++) {
      const query = application.query(`records.read${index}.v1`, { input: type({}), output: type({ ok: 'boolean' }),
        database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
      application.gateway(`reads${index}`, { queries: [query], deployment: { namespace: 'query-finalization',
        cursorSecret: { name: 'read-cursor', key: 'secret' }, authenticate: async () => { throw new Error('Neutral fixture denies authentication'); } } });
    }
    const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('MISSING_NEUTRAL_GRAPH');
    let nextFamily = false;
    const emission = withGeneratedExecutionFileFinalization(root, { emit: false }, async () => {
      const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: join(root, 'reactive'),
        entrypoint: import.meta.filename, executionTarget: 'local', packRetainedRuntime: false });
      nextFamily = true;
      return artifacts;
    });
    if (legacy) {
      const cause: unknown = await emission.then(() => undefined, cause => cause);
      expect(cause).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID',
        context: { family: 'reactive', stage: 'post-policy', check: 'file-absent', memberKind: 'source-map' } });
      expect(cause).not.toHaveProperty('cause');
      expect(String(cause)).not.toContain(root);
      expect(nextFamily).toBe(false);
    } else {
      const artifacts = await emission;
      expect(artifacts).toHaveLength(10);
      await packRetainedDebugCapsule(root);
      for (const [index, artifact] of artifacts.entries()) {
        expect(artifact.container.executionFiles?.files.map(file => file.kind).sort()).toEqual(['dockerfile', 'dockerignore', 'entrypoint']);
        await expect(readFile(artifact.sourceMapPath)).rejects.toMatchObject({ code: 'ENOENT' });
        await assertFinalizedGeneratedExecutionArtifact(artifact, root, index, 'post-packing');
      }
      const storage = await writeArtifactInventory(root, { retention: 'retained', retainedOutputBudgetBytes: 700 * 1024 * 1024 });
      expect(storage.logicalBytes).toBeLessThan(700 * 1024 * 1024);
      const first = artifacts[0]; if (!first) throw new Error('MISSING_NEUTRAL_ARTIFACT');
      await rm(first.sourcePath);
      await expect(assertFinalizedGeneratedExecutionArtifact(first, root, 0, 'post-packing')).rejects.toMatchObject({
        code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context: { stage: 'post-packing', check: 'file-absent', memberKind: 'entrypoint' } });
    }
  } finally { observedBuilds.legacyMapSelection = false; process.umask(previous); await rm(root, { recursive: true, force: true }); }
});


it.each([false, true])('finalizes ordinary worker map policy before the next family without inventing an execution contract (maps=%s)', async emit => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-worker-early-policy-')));
  try {
    let nextFamily = false;
    const artifacts = await withGeneratedExecutionFileFinalization(root, { emit }, async () => {
      const workers = await emitGeneratedApplicationReactive({ graph: reactiveProcessorGraphFixture('event', 2, 8),
        outDir: join(root, 'reactive'), entrypoint: import.meta.filename, executionTarget: 'local' });
      const worker = workers[0]; if (!worker || workers.length !== 1) throw new Error('MISSING_NEUTRAL_WORKER');
      expect(worker.container.executionFiles).toBeUndefined();
      expect(worker.container.retainedPayload).toBeUndefined();
      const runtime = await readFile(worker.sourcePath);
      expect(runtime.toString('utf8')).toBe('export const neutralValue=1;');
      expect(worker.digest).toBe(`sha256:${createHash('sha256').update(runtime).digest('hex')}`);
      if (emit) expect(await readFile(worker.sourceMapPath, 'utf8')).toContain('"version":3');
      else await expect(readFile(worker.sourceMapPath)).rejects.toMatchObject({ code: 'ENOENT' });
      nextFamily = true;
      return workers;
    });
    expect(nextFamily).toBe(true);
    expect(artifacts).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves standalone worker diagnostics when no compilation policy scope is selected', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-worker-unscoped-policy-')));
  try {
    const [worker] = await emitGeneratedApplicationReactive({ graph: reactiveProcessorGraphFixture('event', 2, 8),
      outDir: root, entrypoint: import.meta.filename, executionTarget: 'local' });
    if (!worker) throw new Error('MISSING_NEUTRAL_WORKER');
    expect(worker.container.executionFiles).toBeUndefined();
    expect(await readFile(worker.sourceMapPath, 'utf8')).toContain('"version":3');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses outside or aliased ordinary artifact directories before deleting their maps', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-worker-policy-root-')));
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'neutral-worker-policy-outside-')));
  try {
    const [worker] = await emitGeneratedApplicationReactive({ graph: reactiveProcessorGraphFixture('event', 2, 8),
      outDir: outside, entrypoint: import.meta.filename, executionTarget: 'local' });
    if (!worker) throw new Error('MISSING_NEUTRAL_WORKER');
    expect(worker.container.executionFiles).toBeUndefined();
    await expect(withGeneratedExecutionFileFinalization(root, { emit: false }, () => finalizeGeneratedExecutionArtifact(worker)))
      .rejects.toThrow('GENERATED_ARTIFACT_SOURCE_MAP_ROOT_INVALID');
    expect(await readFile(worker.sourceMapPath, 'utf8')).toContain('"version":3');
    const alias = join(root, 'aliased-worker');
    await symlink(dirname(worker.manifestPath), alias, 'dir');
    await expect(withGeneratedExecutionFileFinalization(root, { emit: false }, () => finalizeGeneratedExecutionArtifact({
      ...worker, manifestPath: join(alias, 'runtime.manifest.json'),
    }))).rejects.toThrow('GENERATED_ARTIFACT_SOURCE_MAP_ROOT_INVALID');
    expect(await readFile(worker.sourceMapPath, 'utf8')).toContain('"version":3');
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});
