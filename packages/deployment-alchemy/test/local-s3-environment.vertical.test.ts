import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Redacted from 'effect/Redacted';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { createApplicationLocalS3Artifacts } from '../src/local-s3-artifacts.js';
import { localRuntimeStateScopeFixture } from './fixtures/local-runtime-state-scope.js';

it('hydrates AWS bytes only from the exact issued private artifact capability', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-environment-')));
  try {
    const directory = join(root, 'selected');
    const fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedObjects: true, objectArtifactDirectory: directory });
    const workloads = compileLocalRuntimeWorkloadContributions(fixture);
    const process = workloads.processes[0], connection = workloads.connections[0], store = workloads.objectStores?.[0];
    if (!process || !connection || !store) throw new Error('Missing exact workload dependencies');
    const native = new Map([[connection.implementationId, applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
      hostname: '127.0.0.1', port: 24339, connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy') })]]);
    const capability = await createApplicationLocalS3Artifacts(directory, async () => {});
    const environment = createLocalApplicationEnvironment(native, new Map([[store.implementationId, capability]]), undefined, undefined, localRuntimeStateScopeFixture(fixture.plan));
    environment.select(workloads);
    const values = await environment.resolve(process.props);
    expect(values.AWS_ACCESS_KEY_ID === capability.credentials().accessKeyId).toBe(true);
    expect(values.AWS_SECRET_ACCESS_KEY === capability.credentials().secretAccessKey).toBe(true);
    expect(JSON.stringify(workloads).includes(values.AWS_ACCESS_KEY_ID ?? 'missing')).toBe(false);
    expect(JSON.stringify(workloads).includes(values.AWS_SECRET_ACCESS_KEY ?? 'missing')).toBe(false);
    expect(values.ARCHIMANCY_TASK_OBJECT_BUCKET).toBe('inert-objects');
    const unready = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(fixture.plan));
    unready.select(workloads);
    await expect(unready.resolve(process.props)).rejects.toThrow('OBJECT_STORAGE_UNREADY');
    const foreign = await createApplicationLocalS3Artifacts(join(root, 'foreign'), async () => {});
    const substituted = createLocalApplicationEnvironment(native, new Map([[store.implementationId, foreign]]), undefined, undefined, localRuntimeStateScopeFixture(fixture.plan));
    substituted.select(workloads);
    await expect(substituted.resolve(process.props)).rejects.toThrow('OBJECT_STORAGE_UNREADY');
  } finally { await rm(root, { recursive: true, force: true }); }
});
