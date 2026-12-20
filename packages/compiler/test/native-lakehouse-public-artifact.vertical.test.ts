import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { app, Lakehouse, LakehouseDataset } from '@archimancy/archimancy';
import { applicationImplementationWorkloadConnections } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { compileTypeKroComposition, discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { emitApplicationDeploymentGraph } from '../src/application-deployment-graph.js';
import { createNativeLocalRuntimePortPlacement } from '../src/pipeline/local-runtime-port-allocation.js';

const exec = promisify(execFile);
const targets: readonly ('local' | 'kubernetes')[] = ['local','kubernetes'];

it.each(targets)('genuine public %s lakehouse compile preserves explicit membership through local and cloud lowering', async executionTarget => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-public-publisher-local-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname,
      compositionName: 'lakehouseProof', outDir: root, executionTarget, artifactStorage: { retention: 'ephemeral' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    if (!result.ok) throw new Error(result.error.message);
    const manifestPath = join(root, 'typekro', 'typekro-composition.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    expect(manifest.spec.lakehousePublishers).toHaveLength(1);
    const reference = manifest.spec.lakehousePublishers[0];
    expect(reference.databaseConsumerNodeIds).toEqual([]);
    expect(reference.executionNodeIds).toEqual(expect.arrayContaining([reference.nodeId]));
    expect(reference.localReadiness).toMatchObject({ path: '/ready', port: expect.any(Number) });
    expect(reference).not.toHaveProperty('readiness');
    const artifacts = await readLocalRuntimeArtifacts(manifestPath, root, 'local');
    const publisher = artifacts.find(artifact => artifact.role === 'lakehouse');
    if (!publisher) throw new Error('Original publisher was dropped');
    if (executionTarget === 'local') {
      // Static imports/native addon load precede the health-port validation.
      // No database, NATS connection, listener or application effect is entered.
      for (const executable of [process.execPath, ...[process.env.ARCHIMANCY_TEST_BUN, process.env.ARCHIMANCY_TEST_BUN_COMPAT].filter((value): value is string => Boolean(value))]) {
        let failure: unknown;
        try { await exec(executable, [publisher.source], { cwd: root, env: {}, timeout: 15_000, maxBuffer: 16_384 }); }
        catch (error) { failure = error; }
        expect(failure).toBeDefined();
        const stderr = Reflect.get(Object(failure), 'stderr');
        expect(stderr).toContain('Missing required environment variable ARCHIMANCY_HEALTH_PORT');
        expect(stderr).not.toContain("Cannot find module '@duckdb/node-api'");
        expect(stderr).not.toContain('Cannot use import statement with CommonJS-only features');
      }
    }
    if (executionTarget === 'local') await assertLocalRuntimeEntrypoint({ workload: applicationRuntimeArtifactId(publisher), source: publisher.source, digest: publisher.digest });
    expect(publisher.databaseConsumerNodeIds).toEqual([]);
    expect(publisher.executionNodeIds).toEqual(reference.executionNodeIds);
    expect(publisher.readiness).toEqual(reference.localReadiness);
    expect(publisher.digest).toBe(reference.localDigest);
    expect(publisher.eventConsumer).toMatchObject({ name: publisher.name, ackWaitMs: 60000, maxDeliver: 5 });
    const discovery = await discoverApplicationGraphWithExports(new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname, 'lakehouseProof');
    if (!discovery.ok) throw new Error(discovery.error.message);
    // This legacy fixture has no transactional provider. A genuine public DuckDB
    // profile exercises the portable membership validator, not an execution grant.
    const application = app(discovery.value.graph.metadata.name);
    application.profile('local', profile => profile.provide(LakehouseDataset.named('historical-usage'),
      Lakehouse.duckdbDataset({ root: '.archimancy/lakehouse' })));
    const membership = { graph: discovery.value.graph, plan: application.implementationPlan('local'), artifacts: [publisher],
      placements: [{ workloadIdentity: 'neutral.publisher', artifactIds: [applicationRuntimeArtifactId(publisher)],
        executionNodeIds: [...(publisher.executionNodeIds ?? [])],
        environmentScopes: [{ identity: 'neutral.publisher.process', artifactIds: [applicationRuntimeArtifactId(publisher)] }] }] };
    expect(applicationImplementationWorkloadConnections(membership)).toEqual([]);
    const { databaseConsumerNodeIds: omitted, ...missingMembership } = publisher;
    expect(omitted).toEqual([]);
    expect(() => applicationImplementationWorkloadConnections({ ...membership, artifacts: [missingMembership] }))
      .toThrow('WORKLOAD_CONNECTION_MEMBERSHIP_MISSING');
    const placement = createNativeLocalRuntimePortPlacement({ application: 'lakehouse-proof', profile: 'local', artifacts: [publisher], reservedPorts: [] });
    expect(placement.ports).toEqual([{ artifactId: applicationRuntimeArtifactId(publisher), port: reference.localReadiness.port }]);
    if (executionTarget === 'kubernetes') {
      const sourceGraphDigest = discovery.value.sourceBundleDigest;
      if (!sourceGraphDigest) throw new Error('Missing actual discovery source digest');
      const deployed = await emitApplicationDeploymentGraph({ bundlePath: manifestPath, outputDirectory: dirname(manifestPath), projectRoot: resolve('.'),
        graph: discovery.value.graph, sourceGraphDigest, compilerVersion: '0.1.0',
        context: 'neutral-kubernetes', controlPlaneNamespace: 'neutral-control', instance: 'neutral-history',
        profile: 'developer', strategy: 'direct', installationSpec: {} });
      const artifact = deployed.graph.nodes.find(node => node.kind === 'artifact' && node.source.semanticNodeId === publisher.nodeId);
      if (!artifact || artifact.kind !== 'artifact') throw new Error('Missing real cloud publisher deployment artifact');
      expect(artifact.spec.databaseConsumerNodeIds).toEqual([]);
      expect(artifact.spec.executionNodeIds).toEqual([...(publisher.executionNodeIds ?? [])].sort());
    }
    const cloud = (await readLocalRuntimeArtifacts(manifestPath, root, 'kubernetes')).find(artifact => artifact.role === 'lakehouse');
    expect(cloud?.databaseConsumerNodeIds).toEqual([]);
    expect(cloud?.source).not.toBe(publisher.source); expect(cloud).not.toHaveProperty('readiness');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);
