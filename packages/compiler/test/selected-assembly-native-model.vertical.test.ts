import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

async function compile(profile: 'starter' | 'external', fixture = 'selected-assembly-native-model-app.ts') {
  const outDir = await mkdtemp(join(tmpdir(), `archimancy-selected-assembly-${profile}-`));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL(`./fixtures/${fixture}`, import.meta.url).pathname,
      compositionName: 'composition', outDir, profile,
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    if (fixture === 'selected-assembly-native-model-app.ts') {
      const database = profile === 'starter' ? 'application' : 'external_application';
      const cluster = profile === 'starter' ? 'selected-assembly-db' : 'external-assembly-db';
      const secret = profile === 'starter' ? 'selected-assembly-db-app' : 'external-assembly-runtime';
      const graphPath = result.value.artifacts.applicationGraphJsonPath;
      if (!graphPath) throw new Error('Expected selected public application graph.');
      const graph = JSON.parse(await readFile(graphPath, 'utf8'));
      const authored = JSON.parse(await readFile(join(dirname(graphPath), 'application-authored-graph.json'), 'utf8'));
      const model = graph.nodes.find((node: { kind?: string; name?: string }) => node.kind === 'model' && node.name === 'Record');
      const query = graph.nodes.find((node: { publicId?: string }) => node.publicId === 'Record.recordById');
      const authoredQuery = authored.nodes.find((node: { publicId?: string }) => node.publicId === 'Record.recordById');
      expect(model).toMatchObject({ runtime: { database, clusterName: cluster, secretName: secret } });
      expect(query).toMatchObject({
        database: { name: 'application', providerNodeId: model.runtime.providerNodeId },
        selection: { source: { database, table: 'records' }, sourceAuthority: `postgres:${database}:public.records` },
      });
      expect(authoredQuery.selection.source.database).toBe('application');
      if (profile === 'external') expect(query.selection.digest).not.toBe(authoredQuery.selection.digest);
      const gateway = result.value.artifacts.reactiveArtifacts.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected generated public query gateway.');
      const source = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
      expect(source).toContain('materializePostgresApplicationQuerySelection');
      expect(source).toMatch(/getRoutes:.*"path":"\/records"/u);
      const getRoutes = source.match(/getRoutes: (\[[^\n]+\]),/u)?.[1];
      if (!getRoutes) throw new Error('Expected generated GET route configuration.');
      expect(JSON.parse(getRoutes)).toEqual([expect.objectContaining({ path: '/records' })]);
      const authentication = await readFile(join(dirname(gateway.sourcePath), 'authentication.generated.ts'), 'utf8');
      expect(authentication).toContain('selected-assembly-authentication-boundary');
      expect(source).toContain('Record.recordById');
      expect(graph.nodes.filter((node: { kind?: string; name?: string }) => node.kind === 'model' && node.name === 'Record')).toHaveLength(1);
    }
    // typecast: test-only inspection narrows compiler-produced Kubernetes JSON to its owning RGD projection fields.
    const resources = JSON.parse(await readFile(join(outDir, 'typekro', 'resources.json'), 'utf8')) as Array<{
      kind: string; spec?: { resources?: Array<{ id: string; readyWhen?: string[]; template?: {
        kind?: string; metadata?: { name?: string; namespace?: string; labels?: Record<string, string>; annotations?: Record<string, string> };
        spec?: { template?: { metadata?: { annotations?: Record<string, string> }; spec?: { containers?: unknown[] } } };
      } }> };
    }>;
    return resources.find(resource => resource.kind === 'ResourceGraphDefinition')?.spec?.resources ?? [];
  } finally { await rm(outDir, { recursive: true, force: true }); }
}

test('qualified Drizzle model compiles its managed Cluster and selected public GET through TypeKro', async () => {
  const resources = await compile('starter');
  expect(resources.filter(resource => resource.template?.kind === 'Cluster')).toEqual([
    expect.objectContaining({ template: expect.objectContaining({
      kind: 'Cluster', metadata: expect.objectContaining({
        name: 'selected-assembly-db', namespace: 'selected-assembly-system',
      }),
      spec: expect.objectContaining({ bootstrap: { initdb: { database: 'application', owner: 'app' } } }),
    }) }),
  ]);
}, 120_000);

test('external selected database compiles its public GET without a managed Cluster', async () => {
  const resources = await compile('external');
  expect(resources.filter(resource => resource.template?.kind === 'Cluster')).toEqual([]);
}, 120_000);

test('public injected database gateways retain both migration prerequisites after co-location', async () => {
  const resources = await compile('starter', 'multi-authority-migration-app.ts');
  const migrations = resources.filter(resource => resource.template?.kind === 'Job'
    && resource.template.metadata?.labels?.['app.kubernetes.io/component'] === 'migration');
  expect(migrations).toHaveLength(2);
  for (const migration of migrations) {
    expect(migration.readyWhen).toContain(`\${${migration.id}.status.succeeded == 1}`);
    expect(Object.values(migration.template?.metadata?.annotations ?? {})
      .filter(value => value.includes('.status.succeeded'))).toEqual([]);
  }
  const colocated = resources.filter(resource => resource.template?.kind === 'Deployment'
    && resource.template.spec?.template?.metadata?.annotations?.['archimancy.com/workload-members']);
  expect(colocated).toHaveLength(1);
  expect(colocated[0]?.template?.spec?.template?.metadata?.annotations?.['archimancy.com/workload-members']?.split(',')).toHaveLength(2);
  expect(colocated[0]?.template?.spec?.template?.spec?.containers).toHaveLength(2);
  expect(Object.values(colocated[0]?.template?.metadata?.annotations ?? {})
    .filter(value => value.includes('.status.succeeded')).sort())
    .toEqual(migrations.map(migration => `\${string(${migration.id}.status.succeeded)}`).sort());
}, 120_000);

test('public GET refuses an external database Secret outside its workload namespace', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-selected-cross-namespace-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/selected-assembly-native-model-app.ts', import.meta.url).pathname,
      compositionName: 'composition', outDir, profile: 'cross-namespace',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Cross-namespace database Secret unexpectedly compiled.');
    expect(result.error.message).toMatch(/Secret external-assembly-runtime is in namespace data-system.*generated workload is in selected-assembly-system/u);
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
