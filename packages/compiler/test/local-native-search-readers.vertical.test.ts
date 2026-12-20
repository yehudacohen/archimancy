import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Metafile } from 'esbuild';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('registers the actual Local search projection cursor and selected DB readers independently of schedules', async () => {
  const entrypoint = new URL('./fixtures/local-native-search-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const query = graph.nodes.find(node => node.kind === 'query' && node.search);
  if (query?.kind !== 'query' || !query.database) throw new Error('Missing genuine selected search query');
  expect(graph.nodes.some(node => node.kind === 'schedule')).toBe(false);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-search-reader-manifest-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const projection = artifacts.find(artifact => artifact.kind === 'searchProjectionWorker');
    if (!projection) throw new Error('Missing real search projection worker');
    expect(projection.databaseConsumerNodeIds).toEqual([query.id]);
    expect(projection.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
      coverage: 'compiler-registered-readers', environmentNames: ['ARCHIMANCY_CURSOR_SECRET', query.database.connectionEnvName].sort() });
    const source = await readFile(join(dirname(projection.sourcePath), 'search-projection.generated.ts'), 'utf8');
    expect(source).toContain('const cursorSecret = requiredEnv("ARCHIMANCY_CURSOR_SECRET")');
    expect(source).toMatch(new RegExp(`const (database_\\w+)Url = requiredEnv\\(${JSON.stringify(query.database.connectionEnvName)}\\);\\nconst \\1Sql = leaseApplicationPostgresClient\\(\\1Url\\);`, 'u'));
    expect(projection.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_PROFILE_VARIANT');
    expect(projection.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT');
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Missing real search query gateway');
    // A gateway that emits no signals is never issued the internal operation secret, so it must not require it.
    expect(gateway.requiredNativeEnvironment?.environmentNames).toEqual(
      ['ARCHIMANCY_CONTEXT_SECRET', 'ARCHIMANCY_CURSOR_SECRET', query.database.connectionEnvName].sort());
    // typecast: The producer writes the esbuild metafile in this test-owned directory.
    const metafile = JSON.parse(await readFile(gateway.metafilePath, 'utf8')) as Metafile;
    const inputs = Object.values(metafile.outputs).flatMap(output => Object.entries(output.inputs)
      .filter(([, input]) => input.bytesInOutput > 0).map(([path]) => path.replaceAll('\\', '/')));
    expect(inputs.some(path => path.includes('/runtime-opensearch/') || path.includes('packages/runtime-opensearch/'))).toBe(true);
    expect(inputs.filter(path => /(?:^|\/)node_modules\/(?:typekro|pino|sonic-boom|thread-stream)\//u.test(path))).toEqual([]);
    expect(source).not.toContain('postgres://'); expect(source).not.toContain('postgresql://');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

it('keeps the actual Kubernetes search projection source and Secret projection without a native reader manifest', async () => {
  const entrypoint = new URL('./fixtures/local-native-search-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'cluster' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const query = discovered.value.graph.nodes.find(node => node.kind === 'query' && node.search);
  if (query?.kind !== 'query' || !query.database) throw new Error('Missing selected cluster search query');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-cloud-search-reader-control-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir: root, entrypoint, executionTarget: 'kubernetes' });
    const projection = artifacts.find(artifact => artifact.kind === 'searchProjectionWorker');
    if (!projection) throw new Error('Missing actual cluster search projection');
    expect(projection).not.toHaveProperty('requiredNativeEnvironment');
    const source = await readFile(join(dirname(projection.sourcePath), 'search-projection.generated.ts'), 'utf8');
    expect(source).toContain("const cursorSecret = requiredEnv('ARCHIMANCY_CURSOR_SECRET')");
    expect(source).toMatch(new RegExp(`const (database_\\w+)Url = requiredEnv\\(${JSON.stringify(query.database.connectionEnvName)}\\);\\nconst \\1Sql = leaseApplicationPostgresClient\\(\\1Url\\);`, 'u'));
    const deployment = projection.resources.find(resource => resource.kind === 'Deployment');
    expect(JSON.stringify(deployment)).toContain('secretKeyRef');
    expect(JSON.stringify(deployment)).toContain(query.database.connectionEnvName);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
