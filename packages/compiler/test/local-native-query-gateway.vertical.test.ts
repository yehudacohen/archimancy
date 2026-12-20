import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applicationPostgresFrameworkTables, applicationPostgresModelChangePositionFunction } from '@archimancy/deployment-contract';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { compileTypeKroComposition, discoverApplicationGraphWithExports, readLocalWorkloadDatabaseAccess } from '../src/pipeline/index.js';

it('lowers an actual selected local query gateway through its native runtime slot, never a fabricated database Secret or URL', async () => {
  const entrypoint = new URL('./fixtures/local-native-query-gateway.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('Missing selected implementation plan.');
  const query = graph.nodes.find(node => node.kind === 'query');
  if (query?.kind !== 'query' || query.database?.connectionKind !== 'provider') throw new Error('Missing selected native query.');
  const slot = applicationImplementationRuntimeConnections(graph, plan).find(connection => connection.consumerNodeId === query.id);
  expect(slot).toMatchObject({ providerNodeId: query.database.providerNodeId, connectionEnvName: query.database.connectionEnvName });
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-query-gateway-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Missing generated query gateway.');
    expect(gateway.databaseConsumerNodeIds).toContain(query.id);
    expect(gateway.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers',
      environmentNames: ['ARCHIMANCY_CONTEXT_SECRET', 'ARCHIMANCY_CURSOR_SECRET', query.database.connectionEnvName].sort() });
    expect(gateway.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT');
    expect(gateway.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
    const source = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain(JSON.stringify(query.database.connectionEnvName));
    const deployment = gateway.resources.find(resource => resource.kind === 'Deployment');
    expect(JSON.stringify(deployment)).not.toContain(`"name":${JSON.stringify(query.database.connectionEnvName)}`);
    expect(source).not.toContain('postgres://');
    expect(source).not.toContain('postgresql://');
    await expect(emitGeneratedApplicationReactive({ graph, outDir: join(root, 'kubernetes'), entrypoint, executionTarget: 'kubernetes' }))
      .rejects.toThrow('requires an admitted Kubernetes connection projection');
    await expect(emitGeneratedApplicationReactive({ graph: structuredClone(graph), outDir: join(root, 'clone'), entrypoint, executionTarget: 'local' }))
      .rejects.toThrow('requires trusted selected provider authority');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

it('public Local compilation carries selected query readers into the digest-checked native bundle inventory', async () => {
  const entrypoint = new URL('./fixtures/local-native-query-gateway.ts', import.meta.url).pathname;
  const root = await mkdtemp(join(tmpdir(), 'archimancy-query-reader-manifest-'));
  try {
    const compiled = await compileTypeKroComposition({ entrypoint, compositionName: 'composition', profile: 'local',
      executionTarget: 'local', outDir: root, artifactStorage: { retention: 'ephemeral' }, runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } } });
    if (!compiled.ok) throw new Error(compiled.error.message);
    const manifestPath = join(root, 'typekro/typekro-composition.json');
    const bundle = JSON.parse(await readFile(manifestPath, 'utf8'));
    const entry = bundle.spec.reactive.find((value: { kind: string }) => value.kind === 'queryGateway');
    if (!entry) throw new Error('Missing genuine public query bundle entry');
    expect(entry.requiredNativeEnvironment).toMatchObject({ coverage: 'compiler-registered-readers',
      environmentNames: expect.arrayContaining(['ARCHIMANCY_CONTEXT_SECRET', 'ARCHIMANCY_CURSOR_SECRET']) });
    expect(entry.requiredNativeEnvironment.environmentNames).toHaveLength(3);
    const artifact = (await readLocalRuntimeArtifacts(manifestPath, root)).find(value => value.nodeId === entry.nodeId);
    expect(artifact?.requiredNativeEnvironment).toEqual(entry.requiredNativeEnvironment);
    expect(artifact?.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);

it('reads each Local workload\'s database access from a compile output, for test runtimes to grant as Local does', async () => {
  const entrypoint = new URL('./fixtures/local-native-query-gateway.ts', import.meta.url).pathname;
  const root = await mkdtemp(join(tmpdir(), 'archimancy-workload-access-'));
  try {
    const compiled = await compileTypeKroComposition({ entrypoint, compositionName: 'composition', profile: 'local',
      executionTarget: 'local', outDir: root, artifactStorage: { retention: 'ephemeral' }, runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } } });
    if (!compiled.ok) throw new Error(compiled.error.message);
    const connections = await readLocalWorkloadDatabaseAccess(join(root, 'typekro/typekro-composition.json'), root);
    const gateway = connections.find(connection => connection.workloadIdentity.includes('gateway'));
    if (!gateway) throw new Error(`No gateway connection in ${JSON.stringify(connections.map(connection => connection.workloadIdentity))}`);
    // The query's declared read model, read-only, and the framework's own tables; nothing else.
    expect(gateway.tables.filter(table => !applicationPostgresFrameworkTables.includes(table.table)))
      .toEqual([{ schema: 'public', table: 'native_query_records', access: 'read' }]);
    expect(gateway).toMatchObject({ functions: [applicationPostgresModelChangePositionFunction], deferredStores: [] });
    expect(Object.isFrozen(connections) && Object.isFrozen(gateway)).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
