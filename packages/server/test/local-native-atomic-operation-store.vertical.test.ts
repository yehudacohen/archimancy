// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplicationAtomicLeaseStore } from '@archimancy/deployment-alchemy/atomic-lease-store';
import { executeApplicationLocalPostgres } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, test } from 'vitest';
import { localPostgresBootstrapScript } from '../../deployment-alchemy/src/local-postgres-bootstrap.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { createLocalNativeOperationAuthority,
  type LocalNativeFreshExecutionMaterialization, type LocalNativeSelectionIdentity,
  proposeLocalNativeV071Mapping} from '../src/local-native-operation-authority.js';

const digest = `sha256:${'a'.repeat(64)}`;
const operationId = 'development';
const application = 'example';
const identity = applicationAlchemyOperationalIdentity({ application, name: operationId });
const baseSelection: LocalNativeSelectionIdentity = { application, profile: 'local', selectedPlanDigest: digest,
  applicationPlanDigest: digest, physicalResourceIds: ['pg-a.data', 'pg-a.container'],
  requirementsDigest: digest, cohortDigest: digest,
  freshObservation: { genericSupervisorRecordPaths: ['/private/tmp/atomic-supervisor-state.json'] },
  members: [{ graphNodeId: 'database:a', bindingId: 'binding:a',
    implementationId: 'pg-a', configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: `registry.example/postgres@${digest}`, dockerContext: 'local', containerName: 'pg-a',
      volumeName: 'pg-a-data', loopbackPort: 5433, artifactRoot: '/private/tmp/pg-a' },
    administratorCredentialSource: { source: 'generated' }, runtimeCredentialSource: { source: 'environment', reference: 'PG_RUNTIME' } }] };
const executionMaterializationFor = (selected: LocalNativeSelectionIdentity): LocalNativeFreshExecutionMaterialization => {
  const member = selected.members[0];
  if (!member) throw new Error('Expected selected member.');
  return {
    apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
    selectedPlanDigest: selected.selectedPlanDigest,
    requirementsDigest: selected.requirementsDigest,
    runtimeConnections: [{
      consumerNodeId: 'model:a', consumerKind: 'model',
      connectionEnvName: 'ARCHIMANCY_DATABASE_APPLICATION_URL',
      providerNodeId: member.graphNodeId, aliasPath: [member.graphNodeId],
      bindingId: member.bindingId, implementationId: member.implementationId,
      configurationDigest: member.configurationDigest,
      runtimeAdapter: '@archimancy/runtime-postgres',
    }],
    localPostgres: [{
      implementationId: member.implementationId,
      configurationDigest: member.configurationDigest,
      resources: {
        implementationId: member.implementationId,
        context: member.physical.dockerContext,
        image: member.physical.image,
        port: member.physical.loopbackPort,
        containerName: member.physical.containerName,
        volumeName: member.physical.volumeName,
        credentialFile: join(member.physical.artifactRoot, 'administrator-password'),
        runtimeBootstrap: {
          credentialFile: join(member.physical.artifactRoot, 'runtime-password'),
          scriptFile: join(member.physical.artifactRoot, 'runtime-bootstrap.sh'),
        },
      },
      administratorCredential: member.administratorCredentialSource,
      runtimeCredential: member.runtimeCredentialSource,
    }],
  };
};
const baseExecutionMaterialization = executionMaterializationFor(baseSelection);
const selection: LocalNativeSelectionIdentity = { ...baseSelection,
  executionMaterializationDigest: digestApplicationDeploymentValue(baseExecutionMaterialization) };
const executionMaterialization = executionMaterializationFor(selection);
const issuer = { async issue(id: string) { return { operationId: id, selection,
  migration: proposeLocalNativeV071Mapping({ environment: 'retained' }) }; } };
const freshIssuer = { async issue(id: string) { return { operationId: id, selection,
  migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }), executionMaterialization }; } };
const freshObserver = { async observe({ assertCurrent }: { readonly assertCurrent: () => Promise<void> }) {
  await assertCurrent();
  return { apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1' as const,
    observedAt: '2026-10-02T12:00:00.000Z',
    checks: ['artifact-roots', 'containers', 'generic-supervisor-records',
      'host-ports', 'retained-volumes'] as const,
    implementations: ['pg-a'], genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths,
    daemonContexts: [{ context: 'local', daemonId: 'daemon:local' }],
    collisions: [],
  };
} };

test('projects the same SQLite claim as a non-releasable provider execution lease', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-borrowed-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId,
    apiOwner: 'api', leaseTtlMs: 90 });
  try {
    if (!api.withClaim) throw new Error('Expected atomic claim support.');
    await api.withClaim(operationId, async claim => {
      const lease = claim.lease;
      if (!lease) throw new Error('Expected borrowed provider lease.');
      expect(lease).toMatchObject({ identity, epoch: claim.epoch, owner: 'api' });
      expect('release' in lease).toBe(false);
      await lease.assertCurrent();
      await new Promise(resolve => setTimeout(resolve, 220));
      await lease.assertCurrent();
      expect(await lease.listRecordKeys('')).toEqual([]);
    });
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('one operational SQLite authority atomically admits blocked selection and survives API restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-atomic-'));
  const first = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api-1' });
  const second = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api-2' });
  try {
    const settled = await Promise.allSettled([createLocalNativeOperationAuthority(first, issuer).admit(operationId),
      createLocalNativeOperationAuthority(second, issuer).admit(operationId)]);
    expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter(result => result.status === 'rejected')).toHaveLength(1);
    const stored = await second.read(operationId);
    expect(stored).toMatchObject({ revision: 1, migration: { state: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING' } });
    expect(stored?.epoch).toBeUndefined();
    expect(stored?.pending).toBeUndefined();
    first.close(); second.close();
    const restarted = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'restarted' });
    try {
      expect(await createLocalNativeOperationAuthority(restarted, issuer).admit(operationId)).toEqual(stored);
      await expect(restarted.read('different')).rejects.toThrow('IDENTITY_CHANGED');
    } finally { restarted.close(); }
  } finally { first.close(); second.close(); await rm(root, { recursive: true, force: true }); }
});

test('existing operational records and held writer lease deny fresh admission before any effect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-prior-'));
  const raw = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  try {
    const held = await raw.acquire({ ...identity, owner: 'native', token: 'native-token', now: Date.now(), ttlMs: 30_000 });
    if (!held) throw new Error('Expected existing operational writer');
    await expect(createLocalNativeOperationAuthority(api, issuer).admit(operationId)).rejects.toThrow('CAS_CONFLICT');
    await raw.commitRecord(held, { key: 'native:prior', expectedRevision: 0, value: { state: 'retained' }, now: Date.now() });
    expect(await raw.release(held)).toBe(true);
    await expect(createLocalNativeOperationAuthority(api, issuer).admit(operationId)).rejects.toThrow('CAS_CONFLICT');
    expect(await raw.readRecord(identity, 'local-native-operation/v1alpha1')).toBeUndefined();
  } finally { api.close(); raw.close(); await rm(root, { recursive: true, force: true }); }
});

test('durable pending unknown remains blocked after a crash, stale epoch cannot commit, and changed issuer cannot replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-unknown-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  const raw = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  try {
    const admitted = await createLocalNativeOperationAuthority(api, issuer).admit(operationId);
    const changed = createLocalNativeOperationAuthority(api, { issue: async id => ({ operationId: id,
      selection: { ...selection, profile: 'changed' }, migration: proposeLocalNativeV071Mapping({ environment: 'retained' }) }) });
    await expect(changed.admit(operationId)).rejects.toThrow('SELECTION_CHANGED');
    const claim = await raw.acquire({ ...identity, owner: 'api', token: 'crash-token', now: Date.now(), ttlMs: 30_000 });
    if (!claim) throw new Error('Expected operational claim');
    expect(await raw.commitRecord(claim, { key: 'local-native-operation/v1alpha1', expectedRevision: 1,
      value: { ...admitted, revision: 2, epoch: claim.epoch, pending: { id: 'native:apply', epoch: claim.epoch } },
      now: Date.now() })).toBe(2);
    await expect(createLocalNativeOperationAuthority(api, issuer).admit(operationId)).rejects.toThrow('FRONTIER_UNRESOLVED');
    await raw.release(claim);
    const successor = await raw.acquire({ ...identity, owner: 'successor', token: 'new-token', now: Date.now(), ttlMs: 30_000 });
    if (!successor) throw new Error('Expected successor claim');
    expect(successor.epoch).toBe(claim.epoch + 1);
    expect(await raw.commitRecord(claim, { key: 'local-native-operation/v1alpha1', expectedRevision: 2,
      value: admitted, now: Date.now() })).toBeUndefined();
    await raw.release(successor);
    expect((await api.read(operationId))?.pending).toEqual({ id: 'native:apply', epoch: claim.epoch });
  } finally { api.close(); raw.close(); await rm(root, { recursive: true, force: true }); }
});

test('fresh activation uses one SQLite claim for absence observation and pending-frontier CAS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-fresh-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  const raw = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  try {
    const active = await createLocalNativeOperationAuthority(api, freshIssuer, freshObserver)
      .activateFresh(operationId);
    expect(active).toMatchObject({ revision: 2, epoch: 2,
      migration: { state: 'fresh-activated' }, pending: { epoch: 2 } });
    expect(await api.read(operationId)).toEqual(active);
    expect((await raw.listRecordKeys(identity, '')).filter(key => key !== 'local-native-operation/v1alpha1'))
      .toEqual([]);
    await expect(createLocalNativeOperationAuthority(api, freshIssuer, freshObserver)
      .activateFresh(operationId)).rejects.toThrow('FRONTIER_UNRESOLVED');
    const successor = await raw.acquire({ ...identity, owner: 'successor', token: 'successor-token',
      now: Date.now(), ttlMs: 30_000 });
    expect(successor?.epoch).toBe(3);
    if (successor) await raw.release(successor);
  } finally { api.close(); raw.close(); await rm(root, { recursive: true, force: true }); }
});

test('fresh execution borrows the activation claim and settles only an exact non-secret receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-fresh-execution-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  try {
    const authority = createLocalNativeOperationAuthority(api, freshIssuer, freshObserver);
    let dispatches = 0;
    const ready = await authority.executeFresh(operationId, async capability => {
      dispatches += 1;
      expect(capability.authority).toMatchObject({ revision: 2, epoch: capability.lease.epoch,
        pending: { epoch: capability.lease.epoch } });
      expect(capability.materialization).toEqual(executionMaterialization);
      expect(Object.isFrozen(capability.materialization)).toBe(true);
      expect(Object.isFrozen(capability.materialization.localPostgres[0]?.resources.runtimeBootstrap)).toBe(true);
      expect('release' in capability.lease).toBe(false);
      expect((await capability.lease.readRecord('local-native-operation/v1alpha1'))?.value)
        .toEqual(capability.authority);
      return {
        apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
        retainedIdentityDigest: `sha256:${'b'.repeat(64)}`,
        implementations: ['pg-a'],
      };
    });
    expect(ready).toMatchObject({ revision: 3, migration: { state: 'fresh-activated' },
      execution: { state: 'ready', epoch: 2, retainedIdentityDigest: `sha256:${'b'.repeat(64)}`,
        implementations: ['pg-a'] } });
    expect(ready.epoch).toBeUndefined();
    expect(ready.pending).toBeUndefined();
    expect(await authority.executeFresh(operationId, async () => {
      dispatches += 1;
      throw new Error('must not redispatch');
    })).toEqual(ready);
    expect(dispatches).toBe(1);
    const raw = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
    try {
      const claim = await raw.acquire({ ...identity, owner: 'tamper-test', token: 'tamper-token',
        now: Date.now(), ttlMs: 30_000 });
      if (!claim) throw new Error('Expected successor claim.');
      expect(await raw.commitRecord(claim, { key: 'local-native-operation/v1alpha1',
        expectedRevision: 3, now: Date.now(), value: { ...ready, revision: 4 } })).toBe(4);
      await raw.release(claim);
    } finally { raw.close(); }
    await expect(authority.admit(operationId)).rejects.toThrow('READY_STATE_INVALID');
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('fresh execution requires compiler materialization before observation or activation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-missing-materialization-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  let observations = 0;
  try {
    const authority = createLocalNativeOperationAuthority(api, { async issue(id: string) { return {
      operationId: id, selection,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    }; } }, { async observe(input) { observations += 1; return freshObserver.observe(input); } });
    await expect(authority.executeFresh(operationId, async () => {
      throw new Error('must not dispatch');
    })).rejects.toThrow('EXECUTION_MATERIALIZATION_UNAVAILABLE');
    expect(observations).toBe(0);
    expect(await api.read(operationId)).toMatchObject({ revision: 1 });
    expect((await api.read(operationId))?.pending).toBeUndefined();
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('invalid or digest-unbound compiler materialization is rejected before admission', async () => {
  for (const mode of ['extra-field', 'invalid-runtime-connection', 'digest-mismatch'] as const) {
    const root = await mkdtemp(join(tmpdir(), `archimancy-api-invalid-materialization-${mode}-`));
    const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
    try {
      const invalidMaterialization = mode === 'extra-field'
        ? { ...executionMaterialization, secretValue: 'must-not-cross-authority' }
        : mode === 'invalid-runtime-connection'
          ? { ...executionMaterialization, runtimeConnections: executionMaterialization.runtimeConnections.map(connection => ({
              ...connection,
              connectionEnvName: 'not-an-environment-name',
            })) }
        : executionMaterialization;
      const invalidSelection = mode === 'digest-mismatch'
        ? { ...selection, executionMaterializationDigest: `sha256:${'f'.repeat(64)}` }
        : selection;
      const authority = createLocalNativeOperationAuthority(api, { async issue(id: string) { return {
        operationId: id,
        selection: invalidSelection,
        migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
        executionMaterialization: invalidMaterialization as LocalNativeFreshExecutionMaterialization,
      }; } }, freshObserver);
      await expect(authority.admit(operationId)).rejects.toThrow('EXECUTION_MATERIALIZATION_INVALID');
      expect(await api.read(operationId)).toBeUndefined();
    } finally { api.close(); await rm(root, { recursive: true, force: true }); }
  }
});

test('issuer array methods and Proxy substitution cannot append unchecked execution inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-array-substitution-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  let mapReads = 0;
  const selectedEntry = executionMaterialization.localPostgres[0];
  if (!selectedEntry) throw new Error('Expected compiler-issued entry.');
  const rogue = { ...selectedEntry, implementationId: 'rogue', secretValue: 'must-not-cross-authority' };
  const entries = new Proxy([...executionMaterialization.localPostgres], {
    get(target, property, receiver) {
      if (property === 'map') {
        mapReads += 1;
        return (callback: (entry: unknown) => unknown) => [callback(target[0]), rogue];
      }
      return Reflect.get(target, property, receiver);
    },
  });
  try {
    const authority = createLocalNativeOperationAuthority(api, { async issue(id: string) { return {
      operationId: id, selection,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
      executionMaterialization: { ...executionMaterialization, localPostgres: entries },
    }; } }, freshObserver);
    const ready = await authority.executeFresh(operationId, async capability => {
      expect(mapReads).toBe(0);
      expect(capability.materialization.localPostgres).toHaveLength(1);
      expect(capability.materialization.localPostgres[0]?.implementationId).toBe('pg-a');
      expect(JSON.stringify(capability.materialization)).not.toContain('must-not-cross-authority');
      return { apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
        retainedIdentityDigest: `sha256:${'e'.repeat(64)}`, implementations: ['pg-a'] };
    });
    expect(ready.execution?.state).toBe('ready');
    expect(mapReads).toBe(0);
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }

  const customRoot = await mkdtemp(join(tmpdir(), 'archimancy-api-custom-array-key-'));
  const customApi = await openLocalNativeAtomicOperationStore(customRoot,
    { application, operationId, apiOwner: 'api' });
  let customMapCalled = false;
  const customEntries = [...executionMaterialization.localPostgres] as Array<typeof selectedEntry> & {
    map: typeof Array.prototype.map;
  };
  customEntries.map = function maliciousMap() {
    customMapCalled = true;
    return [rogue];
  } as typeof Array.prototype.map;
  try {
    const authority = createLocalNativeOperationAuthority(customApi, { async issue(id: string) { return {
      operationId: id, selection,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
      executionMaterialization: { ...executionMaterialization, localPostgres: customEntries },
    }; } }, freshObserver);
    await expect(authority.admit(operationId)).rejects.toThrow('EXECUTION_MATERIALIZATION_INVALID');
    expect(customMapCalled).toBe(false);
    expect(await customApi.read(operationId)).toBeUndefined();
  } finally { customApi.close(); await rm(customRoot, { recursive: true, force: true }); }
});

test('compiler materialization must remain present through the observed activation window', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-changing-materialization-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  let issues = 0;
  try {
    const authority = createLocalNativeOperationAuthority(api, { async issue(id: string) {
      issues += 1;
      return { operationId: id, selection,
        migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
        ...(issues < 3 ? { executionMaterialization } : {}) };
    } }, freshObserver);
    await expect(authority.executeFresh(operationId, async () => {
      throw new Error('must not dispatch');
    })).rejects.toThrow('FRESH_SELECTION_CHANGED');
    expect(issues).toBe(3);
    expect(await api.read(operationId)).toMatchObject({ revision: 1 });
    expect((await api.read(operationId))?.pending).toBeUndefined();
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('native PostgreSQL executes under the API activation claim without a second lease or authority interpreter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-postgres-execution-'));
  const artifact = join(root, 'pg-a');
  const localBaseSelection: LocalNativeSelectionIdentity = { ...baseSelection,
    members: baseSelection.members.map(member => ({ ...member,
      physical: { ...member.physical, artifactRoot: artifact } })) };
  const localMaterialization = executionMaterializationFor(localBaseSelection);
  const localResource = localMaterialization.localPostgres[0]?.resources;
  if (!localResource?.runtimeBootstrap) throw new Error('Expected compiler-issued runtime bootstrap.');
  const credentialFile = localResource.credentialFile;
  const runtimeCredentialFile = localResource.runtimeBootstrap.credentialFile;
  const scriptFile = localResource.runtimeBootstrap.scriptFile;
  const localSelection: LocalNativeSelectionIdentity = { ...localBaseSelection,
    executionMaterializationDigest: digestApplicationDeploymentValue(localMaterialization) };
  const localIssuer = { async issue(id: string) { return { operationId: id, selection: localSelection,
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    executionMaterialization: executionMaterializationFor(localSelection) }; } };
  const localObserver = { async observe({ assertCurrent }: { readonly assertCurrent: () => Promise<void> }) {
    await assertCurrent();
    return { ...(await freshObserver.observe({ assertCurrent })),
      genericSupervisorRecordPaths: localSelection.freshObservation.genericSupervisorRecordPaths };
  } };
  let liveContainerId: string | undefined;
  const dockerCommand = async (_context: string, args: readonly string[]) => {
    const resource = localResource;
    if (args[0] === 'info') return 'daemon:local';
    if (args[0] === 'volume') return liveContainerId ? resource.volumeName : '';
    if (args[0] === 'container' && args[1] === 'inspect') {
      if (!liveContainerId) throw new Error('missing');
      return JSON.stringify({ Id: liveContainerId, Name: `/${resource.containerName}`,
        Config: { Image: resource.image },
        HostConfig: { NetworkMode: 'bridge', PortBindings: {
          '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }],
        } },
        NetworkSettings: { Networks: { bridge: {} }, Ports: {
          '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }],
        } },
        Mounts: [
          { Type: 'volume', Name: resource.volumeName, Destination: '/var/lib/postgresql/data', RW: true },
          { Type: 'bind', Source: credentialFile, Destination: '/run/archimancy/postgres-password', RW: false },
          { Type: 'bind', Source: runtimeCredentialFile, Destination: '/run/archimancy/runtime-password', RW: false },
          { Type: 'bind', Source: scriptFile, Destination: '/docker-entrypoint-initdb.d/10-archimancy-runtime.sh', RW: false },
        ],
      });
    }
    if (args.includes('--filter')) return liveContainerId?.slice(0, 12) ?? '';
    if (args[0] === 'container') return liveContainerId ? resource.containerName : '';
    throw new Error(`unexpected Docker probe: ${args.join(' ')}`);
  };
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  try {
    const authority = createLocalNativeOperationAuthority(api, localIssuer, localObserver);
    const ready = await authority.executeFresh(operationId, async capability => {
      const resource = capability.materialization.localPostgres[0]?.resources;
      if (!resource?.runtimeBootstrap) throw new Error('Expected compiler-issued runtime bootstrap.');
      const credentialFile = resource.credentialFile;
      const runtimeCredentialFile = resource.runtimeBootstrap.credentialFile;
      const scriptFile = resource.runtimeBootstrap.scriptFile;
      const retained = await executeApplicationLocalPostgres({
        stateRoot: root,
        application,
        deploymentName: operationId,
        selectionDigest: localSelection.selectedPlanDigest,
        resources: [resource],
        dockerCommand,
        lease: capability.lease,
        async prepareFresh(_resource, assertCurrent) {
          await assertCurrent();
          await mkdir(artifact, { mode: 0o700 });
          await writeFile(credentialFile, 'test-administrator', { mode: 0o600 });
          await writeFile(runtimeCredentialFile, 'test-runtime', { mode: 0o600 });
          await writeFile(scriptFile, localPostgresBootstrapScript('archimancy_runtime'), { mode: 0o600 });
        },
        async apply(_resource, assertCurrent) {
          await assertCurrent();
          liveContainerId = 'c'.repeat(64);
          return { containerId: liveContainerId };
        },
        async ready(_resource, _identity, assertCurrent) { await assertCurrent(); },
      });
      return {
        apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
        retainedIdentityDigest: digestApplicationDeploymentValue(retained),
        implementations: retained.map(entry => entry.implementationId),
      };
    });
    expect(ready).toMatchObject({ revision: 3,
      execution: { state: 'ready', implementations: ['pg-a'] } });
    expect((await api.read(operationId))?.execution).toEqual(ready.execution);
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('failed fresh dispatch remains an unresolved durable frontier and cannot retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-fresh-dispatch-unknown-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  try {
    const authority = createLocalNativeOperationAuthority(api, freshIssuer, freshObserver);
    await expect(authority.executeFresh(operationId, async capability => {
      await capability.lease.assertCurrent();
      throw new Error('SIMULATED_PROVIDER_TIMEOUT');
    })).rejects.toThrow('SIMULATED_PROVIDER_TIMEOUT');
    expect(await api.read(operationId)).toMatchObject({ revision: 2, epoch: 2,
      migration: { state: 'fresh-activated' }, pending: { epoch: 2 } });
    await expect(authority.executeFresh(operationId, async () => ({
      apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
      retainedIdentityDigest: `sha256:${'c'.repeat(64)}`,
      implementations: ['pg-a'],
    }))).rejects.toThrow('FRONTIER_UNRESOLVED');
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test.each([
  { mode: 'overwrite', shape: 'plain' },
  { mode: 'tombstone', shape: 'plain' },
  { mode: 'overwrite', shape: 'accessor' },
  { mode: 'tombstone', shape: 'accessor' },
  { mode: 'overwrite', shape: 'proxy' },
  { mode: 'tombstone', shape: 'proxy' },
] as const)(
  'the borrowed provider lease cannot $mode the API authority record through a $shape input',
  async ({ mode, shape }) => {
    const root = await mkdtemp(join(tmpdir(), `archimancy-api-authority-${mode}-${shape}-`));
    const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
    try {
      const authority = createLocalNativeOperationAuthority(api, freshIssuer, freshObserver);
      await expect(authority.executeFresh(operationId, async capability => {
        const receipt = {
          apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1' as const,
          retainedIdentityDigest: `sha256:${'b'.repeat(64)}`,
          implementations: ['pg-a'],
        };
        const { epoch: _epoch, pending: _pending, ...activated } = capability.authority;
        const forgedReady = {
          ...activated,
          revision: 3,
          execution: {
            state: 'ready', epoch: capability.lease.epoch,
            receiptDigest: `sha256:${createHash('sha256').update(JSON.stringify(receipt)).digest('hex')}`,
            retainedIdentityDigest: receipt.retainedIdentityDigest,
            implementations: receipt.implementations,
          },
        };
        let keyReads = 0;
        const changingKey = () => ++keyReads === 1
          ? 'native-postgres/execution-v1'
          : 'local-native-operation/v1alpha1';
        const plain = { key: 'local-native-operation/v1alpha1', expectedRevision: 2,
          value: mode === 'overwrite' ? forgedReady : null };
        const accessor = { get key() { return changingKey(); }, expectedRevision: 2,
          value: mode === 'overwrite' ? forgedReady : null };
        const proxy = new Proxy({ key: 'native-postgres/execution-v1', expectedRevision: 2,
          value: mode === 'overwrite' ? forgedReady : null }, {
          get(target, property, receiver) {
            return property === 'key' ? changingKey() : Reflect.get(target, property, receiver);
          },
        });
        await capability.lease.commitRecord(shape === 'plain' ? plain
          : shape === 'accessor' ? accessor : proxy);
        return receipt;
      })).rejects.toThrow();
      expect(await api.read(operationId)).toMatchObject({ revision: 2, epoch: 2,
        migration: { state: 'fresh-activated' }, pending: { epoch: 2 } });
    } finally { api.close(); await rm(root, { recursive: true, force: true }); }
  },
);

test('an invalid provider receipt cannot settle the durable fresh frontier', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-api-fresh-receipt-unknown-'));
  const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
  try {
    const authority = createLocalNativeOperationAuthority(api, freshIssuer, freshObserver);
    await expect(authority.executeFresh(operationId, async capability => {
      await capability.lease.assertCurrent();
      return {
        apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
        retainedIdentityDigest: `sha256:${'d'.repeat(64)}`,
        implementations: ['not-the-selected-provider'],
      };
    })).rejects.toThrow('EXECUTION_RECEIPT_INVALID');
    expect(await api.read(operationId)).toMatchObject({ revision: 2, epoch: 2,
      migration: { state: 'fresh-activated' }, pending: { epoch: 2 } });
    await expect(authority.executeFresh(operationId, async () => ({
      apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
      retainedIdentityDigest: `sha256:${'d'.repeat(64)}`,
      implementations: ['pg-a'],
    }))).rejects.toThrow('FRONTIER_UNRESOLVED');
  } finally { api.close(); await rm(root, { recursive: true, force: true }); }
});

test('fresh activation rejects a competing claim or foreign live/tombstoned record without rewriting admission', async () => {
  for (const mode of ['claim', 'record', 'tombstone'] as const) {
    const root = await mkdtemp(join(tmpdir(), `archimancy-api-fresh-${mode}-`));
    const api = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'api' });
    const raw = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
    try {
      const authority = createLocalNativeOperationAuthority(api, freshIssuer, freshObserver);
      const blocked = await authority.admit(operationId);
      const claim = await raw.acquire({ ...identity, owner: 'foreign', token: `foreign-${mode}`,
        now: Date.now(), ttlMs: 30_000 });
      if (!claim) throw new Error('Expected foreign operational claim');
      if (mode !== 'claim') {
        await raw.commitRecord(claim, { key: 'foreign:deployment', expectedRevision: 0,
          value: mode === 'record' ? { state: 'retained' } : null, now: Date.now() });
        await raw.release(claim);
      }
      await expect(authority.activateFresh(operationId)).rejects.toThrow(mode === 'claim'
        ? 'CLAIM_UNAVAILABLE' : 'EXISTING_DEPLOYMENT_STATE');
      expect(await api.read(operationId)).toEqual(blocked);
      if (mode === 'claim') await raw.release(claim);
    } finally { api.close(); raw.close(); await rm(root, { recursive: true, force: true }); }
  }
});
