import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('issues local-resource-authority and workflow gateways for WorkflowEngine.rivet without Hatchet allocations', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-rivet-wf-gateway-')));
  const sourceRoot = await realpath(await mkdtemp(resolve('packages/e2e/test/fixtures/.rivet-wf-gateway-')));
  try {
    const fixtureSource = await readFile(resolve('packages/server/test/fixtures/local-native-rivet-workflow-gateway-app.ts'), 'utf8');
    await mkdir(join(sourceRoot, 'node_modules', '@archimancy'), { recursive: true });
    await symlink(resolve('packages/runtime-rivet'), join(sourceRoot, 'node_modules', '@archimancy', 'runtime-rivet'));
    await symlink(await realpath(resolve('packages/identity-ory/node_modules/undici')), join(sourceRoot, 'node_modules', 'undici'));
    await writeFile(join(sourceRoot, 'package.json'), JSON.stringify({
      name: 'native-rivet-workflow-app',
      private: true,
      type: 'module',
      dependencies: { '@archimancy/archimancy': '0.1.0', '@archimancy/runtime-rivet': '0.1.0' },
    }));
    const entrypoint = join(sourceRoot, 'application.ts');
    await writeFile(entrypoint, fixtureSource);

    const issuer = createApiLocalNativeCompilerIssuer({
      operationId: 'development',
      application: 'native-rivet-workflow-app',
      entrypoint,
      compositionName: 'composition',
      profile: 'local',
      privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'),
      configurationEnvironment: {},
      environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy.json')],
    });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing genuine API-owned workloads');
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    expect(issued.compilerExecution?.selectedPlan.implementations.some(
      (item) => item.identity.provider.export === 'WorkflowEngine.rivet',
    )).toBe(true);
    expect(workloads.localResourceAuthority?.workloadIdentity).toBe('runtime:framework:local-resource-authority');
    expect(workloads.workflowGateways).toHaveLength(1);
    expect(workloads.processes.some(
      (process) => process.nodeId === 'runtime:framework:local-resource-authority',
    )).toBe(true);
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
