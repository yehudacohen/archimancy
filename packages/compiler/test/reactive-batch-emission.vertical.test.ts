import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
const calls = vi.hoisted(() => ({ runtimeEntryCounts: [] as number[] })); // typecast: neutral real-build observation array.
vi.mock('../src/bundling/compiler-esbuild-api.js', async original => {
  const actual = await original<typeof import('../src/bundling/compiler-esbuild-api.js')>();
  return { ...actual, build: async (options: import('esbuild').BuildOptions) => {
    if (options.write !== false) calls.runtimeEntryCounts.push(Array.isArray(options.entryPoints) ? options.entryPoints.length : 0);
    return actual.build(options);
  } };
});

it('bundles independent stream processors in a bounded program and retains each source/map/metafile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-reactive-batch-'));
  try {
    const graph = reactiveProcessorGraphFixture('event', 2, 8);
    const processor = graph.nodes.find(node => node.kind === 'streamProcessor');
    if (processor?.kind !== 'streamProcessor') throw new Error('Missing neutral source fixture');
    const other = { ...processor, id: 'streamProcessor.other-process', name: 'other-process',
      deployment: { ...processor.deployment, replicas: 2 },
      handlerSource: 'async function handleOther(value) { void value; }' };
    const selected = { ...graph, nodes: [...graph.nodes, other] };
    const options = { graph: selected, outDir: root, entrypoint: import.meta.filename,
      executionTarget: 'local' as const }; // typecast: closed Local compiler target; no API/native effect is claimed.
    calls.runtimeEntryCounts = [];
    const artifacts = await emitGeneratedApplicationReactive(options);
    expect(calls.runtimeEntryCounts).toEqual([2]);
    expect(artifacts.map(value => value.nodeId).sort()).toEqual([processor.id, other.id].sort());
    const snapshots = await Promise.all(artifacts.map(async artifact => {
      const source = await readFile(artifact.sourcePath);
      expect(artifact.digest).toBe(`sha256:${createHash('sha256').update(source).digest('hex')}`);
      const meta = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
      // The workload's own entry and map, plus the shared chunks it loads.
      const own = artifact.sourcePath.split('/').slice(-2).join('/');
      expect(Object.keys(meta.outputs).filter(path => !path.includes('/shared/')).map(path => path.split('/').slice(-2).join('/')).sort())
        .toEqual([own, `${own}.map`]);
      expect(source.toString()).toContain(artifact.nodeId === processor.id ? 'handleNeutral' : 'handleOther');
      return { source: source.toString(), digest: artifact.digest, map: await readFile(artifact.sourceMapPath, 'utf8') };
    }));
    const repeated = await emitGeneratedApplicationReactive(options);
    expect(await Promise.all(repeated.map(async artifact => ({ source: await readFile(artifact.sourcePath, 'utf8'), digest: artifact.digest, map: await readFile(artifact.sourceMapPath, 'utf8') })))).toEqual(snapshots);
    const collision = { ...selected, nodes: [...graph.nodes, { ...other, name: processor.name }] };
    const collisionDir = join(root, 'collision');
    await expect(emitGeneratedApplicationReactive({ ...options, graph: collision, outDir: collisionDir }))
      .rejects.toThrow('REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION');
    expect(await readdir(collisionDir)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
