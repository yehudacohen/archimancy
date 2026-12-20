import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationEksProductWorkloadDatabases, compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { compileTypeKroComposition, readLocalWorkloadDatabaseAccess } from '../src/pipeline/index.js';

it('emits scoped database roles alongside the operator in the same retained compiler output', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-eks-product-roles-'));
  const prior = process.env.ARCHIMANCY_PLATFORM_BINDINGS;
  const base = neutralPlatformOutputs();
  const platform = { ...base, services: { ...base.services, postgres: {
    ...base.services.postgres, cluster: 'platform', clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
  } } };
  const product = { product: 'guestbook', environment: 'staging', databases: [{ id: 'primary' }] };
  const { bindings } = compileApplicationEksProductPlan(platform, product);
  process.env.ARCHIMANCY_PLATFORM_BINDINGS = JSON.stringify(bindings);
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/eks-product-roles/application.ts', import.meta.url).pathname,
      compositionName: 'composition', outDir, profile: 'aws-platform', executionTarget: 'kubernetes',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      artifactStorage: { retention: 'retained', retainedOutputBudgetBytes: 700 * 1024 * 1024 },
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: false, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.artifacts.manifest.spec.operators).toContainEqual(expect.objectContaining({
      name: 'archimancy-celld-operator',
      manifest: join(outDir, 'operators', 'archimancy-celld-operator', 'operator-manifest.json'),
    }));
    const connections = await readLocalWorkloadDatabaseAccess(result.value.artifacts.manifestJsonPath, outDir, 'kubernetes');
    expect(connections.some(connection => connection.workloadIdentity.includes('archimancy-celld-operator'))).toBe(false);
    const access = connections.find(connection => connection.workloadIdentity.endsWith(':gateway.public-reads'));
    expect(access).toBeDefined();
    expect(access?.tables.map(table => table.table)).toContain('published_entries');
    expect(access?.tables.map(table => table.table)).not.toContain('private_drafts');
    expect(access?.tables.map(table => table.table)).not.toContain('archimancy_command_inbox');
    const selected = compileApplicationEksProductPlan(platform, applicationEksProductWorkloadDatabases(product, connections, () => ({})));
    const secret = selected.bindings.databases[0]?.workloads.find(row => row.workload.endsWith(':gateway.public-reads'))?.connectionSecret.name;
    expect(secret).toBeDefined();
    const resources = result.value.artifacts.resources;
    const gateway = resources.find(resource => resource.kind === 'Deployment' && resource.metadata.name.endsWith('public-reads'));
    expect(JSON.stringify(gateway)).toContain(secret);
    expect(JSON.stringify(gateway)).not.toContain('"name":"guestbook-db-primary"');
    const migration = resources.find(resource => resource.kind === 'Job' && resource.metadata.name.includes('migration'));
    expect(JSON.stringify(migration)).toContain('"name":"guestbook-db-primary"');
  } finally {
    if (prior === undefined) delete process.env.ARCHIMANCY_PLATFORM_BINDINGS;
    else process.env.ARCHIMANCY_PLATFORM_BINDINGS = prior;
    await rm(outDir, { recursive: true, force: true });
  }
}, 240_000);
