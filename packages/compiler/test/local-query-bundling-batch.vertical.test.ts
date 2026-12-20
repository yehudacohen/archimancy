// Real discovery/emitter/esbuild gate. No container, database or serving process
// effects; requires the canonical discovery worker and owned heavy window.
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Metafile } from 'esbuild';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { type BundlingObservation, withBundlingObservation } from '../src/bundling/observed-esbuild.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// Local emits each query gateway in its own bounded build (shared batches are
// for Kubernetes and AWS). Outputs stay unshared and an unchanged sibling keeps
// its bytes across a body edit.
it('builds Local queries standalone without shared outputs and preserves an unchanged sibling across a body edit', async () => {
  const parent = resolve('.archimancy-tmp'); await mkdir(parent, { recursive: true });
  const sourceRoot = await mkdtemp(join(parent, 'neutral-query-build-batch-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-build-')));
  const entrypoint = join(sourceRoot, 'application.ts');
  const authored = await readFile(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), 'utf8');
  await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(sourceRoot, 'query-reader-migrations'), { recursive: true });
  await writeFile(entrypoint, authored, { mode: 0o600 });
  const discover = async () => {
    const found = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
    if (!found.ok) throw new Error(found.error.message);
    return found.value.graph;
  };
  const emit = async (name: string, expectedQueries = 2) => {
    const graph = await discover(); const rows: BundlingObservation[] = [];
    const artifacts = await withBundlingObservation(row => rows.push(row), () => emitGeneratedApplicationReactive({
      graph, outDir: join(root, name), entrypoint, executionTarget: 'local',
    }));
    const queries = artifacts.filter(artifact => artifact.kind === 'queryGateway');
    expect(queries).toHaveLength(expectedQueries);
    expect(rows).toHaveLength(expectedQueries);
    expect(rows.every(row => row.entryCount === 1)).toBe(true);
    for (const artifact of queries) {
      const meta: Metafile = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
      expect(Object.keys(meta.outputs).map(path => resolve(path)).sort()).toEqual([artifact.sourcePath, artifact.sourceMapPath].sort());
      expect(Object.values(meta.outputs).flatMap(output => output.imports).every(imported => imported.external)).toBe(true);
      const sibling = queries.find(candidate => candidate.nodeId !== artifact.nodeId);
      if (!sibling) throw new Error('NEUTRAL_QUERY_SIBLING_MISSING');
      expect(Object.keys(meta.inputs).map(path => resolve(path))).not.toContain(join(root, name, sibling.name, 'gateway.generated.ts'));
      expect(artifact.requiredNativeEnvironment).toBeDefined();
      expect(artifact.databaseConsumerNodeIds?.length).toBeGreaterThan(0);
    }
    return { graph, queries };
  };
  try {
    const before = await emit('before');
    await writeFile(entrypoint, authored.replace('alpha-initial', 'alpha-edited'), { mode: 0o600 });
    const after = await emit('after');
    for (const original of before.queries) {
      const next = after.queries.find(artifact => artifact.nodeId === original.nodeId);
      if (!next) throw new Error('NEUTRAL_QUERY_MEMBER_CHANGED');
      expect(next.databaseConsumerNodeIds).toEqual(original.databaseConsumerNodeIds);
      expect(next.requiredNativeEnvironment).toEqual(original.requiredNativeEnvironment);
      if (original.name.endsWith('-alpha')) expect(next.digest).not.toBe(original.digest);
      else {
        expect(next.digest).toBe(original.digest);
        expect(await readFile(next.sourcePath)).toEqual(await readFile(original.sourcePath));
      }
    }
    const gamma = "application.gateway('gamma', { queries: [Beta], visibility: 'internal', deployment: { namespace: 'native-query-gateway-system', cursorSecret: { name: 'gamma-cursors', key: 'key' } } });\n";
    await writeFile(entrypoint, authored.replace('export const composition', gamma + 'export const composition'), { mode: 0o600 });
    await emit('three-members', 3);
    // The shared-batch output collision guard (Kubernetes/AWS) is covered in
    // reactive-batch-emission; Local builds each gateway standalone.
  } finally { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
}, 180000);
