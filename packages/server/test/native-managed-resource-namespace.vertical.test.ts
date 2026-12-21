import { chmod, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as compiler from '@archimancy/compiler';
import { app, EventLog, ObjectStorage, WorkflowEngine } from '@archimancy/archimancy';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

it('isolates managed physical tuples by explicit API root while logical source identities and PostgreSQL tuples stay unchanged', async () => {
  const roots = await Promise.all(['alpha', 'beta'].map(name => mkdtemp(join(tmpdir(), 'native-managed-domain-' + name + '-')).then(value => realpath(value))));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.managed-domain-'));
  try {
    const original = await readFile(resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), 'utf8');
    const entrypoint = join(sourceRoot, 'application.ts');
    const source = original.replace('WorkflowGateway }', 'WorkflowGateway, EventLog, ObjectStorage }')
      .replace("  profile.provide(IdentityProvider, identity);", `  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-events' }).identified('stable-events'));
  profile.provide(ObjectStorage, ObjectStorage.s3({ name: 'neutral-objects', bucket: 'neutral-bucket', region: 'us-east-1',
    ownership: 'direct-provisioned', retention: 'retain', forcePathStyle: true,
    credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-credentials', namespace: 'default' },
    provisioning: { kind: 'local-s3' } }).identified('stable-objects'));
  profile.provide(IdentityProvider, identity);`);
    await writeFile(entrypoint, source);
    const issue = async (root: string, operationId = 'development') => {
      const coordinates: Omit<Parameters<typeof createApiLocalNativeCompilerIssuer>[0], 'application' | 'operationId'>
        & { application: string; operationId: string } = { operationId, application: 'native-http-application',
          entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
          releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh',
          genericSupervisorRecordPaths: [join(root, 'legacy.json')] };
      const issuer = createApiLocalNativeCompilerIssuer(coordinates), pending = issuer.issue(operationId);
      coordinates.application = 'foreign-after-opening'; coordinates.operationId = 'foreign-after-opening';
      expect(await issuer.issue('foreign-after-opening')).toBeUndefined();
      return pending;
    };
    const rootA = roots[0], rootB = roots[1]; if (!rootA || !rootB) throw new Error('Missing explicit roots');
    const first = await issue(rootA), second = await issue(rootB);
    if (!first?.compilerExecution || !second?.compilerExecution) throw new Error('Missing real compiler issue');
    expect(first.compilerExecution.selectedPlan).toEqual(second.compilerExecution.selectedPlan);
    expect(first.selection.members.map(member => member.implementationId)).toEqual(second.selection.members.map(member => member.implementationId));
    for (const name of ['containerName', 'volumeName', 'loopbackPort', 'image', 'dockerContext']) {
      expect(Reflect.get(first.selection.members[0]?.physical ?? {}, name)).toEqual(Reflect.get(second.selection.members[0]?.physical ?? {}, name));
    }
    for (const field of ['managedEventLogs', 'managedObjectStores'] as const) {
      const a = first.selection[field]?.[0], b = second.selection[field]?.[0]; if (!a || !b) throw new Error('Missing selected managed tuple');
      expect(a.implementationId).toBe(b.implementationId); expect(a.configurationDigest).toBe(b.configurationDigest);
      expect(a.physical.containerName).not.toBe(b.physical.containerName); expect(a.physical.volumeName).not.toBe(b.physical.volumeName);
      expect(a.physical.loopbackPort).toBeGreaterThan(0); expect(b.physical.loopbackPort).toBeGreaterThan(0);
    }
    const a = first.selection.managedWorkflows?.[0], b = second.selection.managedWorkflows?.[0]; if (!a || !b) throw new Error('Missing workflow tuples');
    expect(a.implementationId).toBe(b.implementationId); expect(a.configurationDigest).toBe(b.configurationDigest);
    expect(a.allocation.networkName).not.toBe(b.allocation.networkName);
    expect(a.allocation.liteContainerName).not.toBe(b.allocation.liteContainerName);
    expect(a.allocation.databaseVolumeName).not.toBe(b.allocation.databaseVolumeName);
    expect([first.selection.managedEventLogs?.[0]?.physical.loopbackPort, first.selection.managedObjectStores?.[0]?.physical.loopbackPort, a.allocation.apiPort])
      .not.toEqual([second.selection.managedEventLogs?.[0]?.physical.loopbackPort, second.selection.managedObjectStores?.[0]?.physical.loopbackPort, b.allocation.apiPort]);
    expect(a.allocation.artifactDirectory).not.toBe(b.allocation.artifactDirectory);
    const repeated = await issue(rootA);
    expect(repeated?.selection.managedWorkflows).toEqual(first.selection.managedWorkflows);
    expect(repeated?.selection.managedObjectStores).toEqual(first.selection.managedObjectStores);
    expect(repeated?.selection.managedEventLogs).toEqual(first.selection.managedEventLogs);
    await writeFile(entrypoint, source.replace('generated application is running', 'updated application callback'));
    const updated = await issue(rootA);
    expect(updated?.selection.managedWorkflows).toEqual(first.selection.managedWorkflows);
    expect(updated?.selection.managedObjectStores).toEqual(first.selection.managedObjectStores);
    expect(updated?.selection.managedEventLogs).toEqual(first.selection.managedEventLogs);
    const operation = await issue(rootA, 'another-operation');
    expect(operation?.selection.managedEventLogs?.[0]?.physical.containerName).not.toBe(first.selection.managedEventLogs?.[0]?.physical.containerName);
  } finally { await rm(sourceRoot, { recursive: true, force: true }); for (const root of roots) await rm(root, { recursive: true, force: true }); }
}, 180000);


it('selects named managed implementations through maintained constructors with unchanged logical configuration', () => {
  function selected(suffix: string) {
    const application = app('neutral-managed-domain');
    application.profile('local', profile => {
      profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-events' }).identified('events-' + suffix));
      profile.provide(ObjectStorage, ObjectStorage.s3({ name: 'neutral-objects', bucket: 'neutral-bucket', region: 'us-east-1',
        ownership: 'direct-provisioned', retention: 'retain', forcePathStyle: true,
        credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-credentials', namespace: 'default' },
        provisioning: { kind: 'local-s3' } }).identified('objects-' + suffix));
      profile.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'neutral-engine', namespace: 'default', provision: true, mode: 'stack' }).identified('engine-' + suffix));
    });
    return application.implementationPlan('local');
  }
  const a = selected('alpha'), b = selected('beta');
  for (const provider of ['EventLog.jetStream', 'ObjectStorage.s3', 'WorkflowEngine.hatchet']) {
    const first = a.implementations.find(member => member.identity.provider.export === provider);
    const second = b.implementations.find(member => member.identity.provider.export === provider);
    expect(first).toBeDefined(); expect(second).toBeDefined();
    expect(first?.configuration).toEqual(second?.configuration);
    expect(first?.id).not.toBe(second?.id);
  }
  expect(selected('alpha')).toEqual(a);
});


it('refuses invalid public implementation identities and keeps valid separator spellings distinct', () => {
  const events = EventLog.jetStream({ name: 'neutral-identity-validation' });
  for (const name of ['', 'Upper', 'bad name', '../parent', 'a..b', 'a.']) {
    expect(() => events.identified(name)).toThrow('stable lowercase identifier');
  }
  const selected = (name: string) => {
    const application = app('neutral-separator-identity');
    application.profile('local', profile => profile.provide(EventLog, events.identified(name)));
    return application.implementationPlan('local').implementations[0]?.id;
  };
  expect(selected('a.b')).toBeDefined();
  expect(selected('a.b')).not.toBe(selected('a-b'));
});

it('refuses noncanonical, symlinked and non-private roots before discovery or managed allocation', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-managed-invalid-root-')));
  const alias = root + '-alias';
  const publicModeRoot = await realpath(await mkdtemp(join(tmpdir(), 'native-managed-public-root-')));
  await symlink(root, alias, 'dir');
  await chmod(publicModeRoot, 0o755);
  const discovery = vi.spyOn(compiler, 'discoverApplicationGraphWithExports').mockImplementation(async () => {
    throw new Error('NEUTRAL_DISCOVERY_MUST_NOT_RUN');
  });
  try {
    for (const privateArtifactRoot of ['/', root + '/..', root + ':foreign', alias, publicModeRoot]) {
      await expect((async () => {
        const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
          entrypoint: resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), compositionName: 'composition', profile: 'local',
          privateArtifactRoot, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh',
          genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
        return issuer.issue('development');
      })()).rejects.toThrow(/PRIVATE_ARTIFACT_ROOT_INVALID|LOCAL_NATIVE_LISTENER_PREFERENCE_ROOT_INVALID/u);
    }
    expect(discovery).not.toHaveBeenCalled();
  } finally {
    discovery.mockRestore();
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
    await rm(publicModeRoot, { recursive: true, force: true });
  }
});
