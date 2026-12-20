import { expect, test } from 'vitest';
import { applicationFailureObservation, applicationReaggregateFailure } from '@archimancy/deployment-alchemy/operation-failure';
import { applicationLocalFixedCapacityBacking, localSeaweedFsImage, localNatsJetStreamImage, localHatchetLiteImage, localHatchetPostgresImage } from '@archimancy/deployment-contract';
import { createLocalNativeFreshObserver, type LocalNativeFreshObserverIo } from '../src/local-native-fresh-observer.js';
import type { LocalNativeSelectionIdentity } from '../src/local-native-operation-authority.js';

const digest = `sha256:${'a'.repeat(64)}`;

function selection(): LocalNativeSelectionIdentity {
  const member = (input: { readonly node: string; readonly binding: string; readonly implementation: string;
    readonly context: string; readonly container: string; readonly volume: string; readonly port: number;
    readonly artifact: string }) => ({
    graphNodeId: input.node,
    bindingId: input.binding,
    implementationId: input.implementation,
    configurationDigest: digest,
    physicalDeclarationDigest: digest,
    physical: {
      image: `registry.example/postgres@${digest}`,
      dockerContext: input.context,
      containerName: input.container,
      volumeName: input.volume,
      loopbackPort: input.port,
      artifactRoot: input.artifact,
    },
    administratorCredentialSource: { source: 'generated' as const },
    runtimeCredentialSource: { source: 'generated' as const },
  });
  const primary = member({ node: 'database:primary', binding: 'binding:primary', implementation: 'postgres-primary',
    context: 'desktop', container: 'postgres-primary', volume: 'postgres-primary-data', port: 25431,
    artifact: '/private/tmp/archimancy-native-artifacts/primary' });
  return {
    application: 'observer-test',
    profile: 'local',
    selectedPlanDigest: digest,
    applicationPlanDigest: digest,
    physicalResourceIds: ['postgres-primary.container', 'postgres-primary.data',
      'postgres-secondary.container', 'postgres-secondary.data'],
    requirementsDigest: digest,
    cohortDigest: digest,
    freshObservation: { genericSupervisorRecordPaths: [
      '/private/tmp/archimancy-generic-supervisor/lease.json',
      '/private/tmp/archimancy-generic-supervisor/state.json',
    ] },
    members: [
      primary,
      { ...primary, graphNodeId: 'database:primary-alias', bindingId: 'binding:primary-alias' },
      member({ node: 'database:secondary', binding: 'binding:secondary', implementation: 'postgres-secondary',
        context: 'desktop-alias', container: 'postgres-secondary', volume: 'postgres-secondary-data', port: 25432,
        artifact: '/private/tmp/archimancy-native-artifacts/secondary' }),
    ],
  };
}

function io(input: {
  readonly presentPath?: string;
  readonly presentPort?: number;
  readonly container?: string;
  readonly volume?: string;
  readonly network?: string;
  readonly dockerFailure?: boolean;
} = {}) {
  const paths: string[] = [];
  const ports: number[] = [];
  const docker: Array<{ readonly context: string; readonly args: readonly string[] }> = [];
  const value: LocalNativeFreshObserverIo = {
    async pathState(path) {
      paths.push(path);
      return path === input.presentPath ? 'present' : 'absent';
    },
    async hostPortState(port) {
      ports.push(port);
      return port === input.presentPort ? 'present' : 'absent';
    },
    async dockerCommand(context, args) {
      docker.push({ context, args });
      if (input.dockerFailure) throw new Error('DOCKER_UNAVAILABLE');
      if (args[0] === 'info') return 'daemon:shared';
      if (args[0] === 'container' && args[1] === 'ls' && !args.includes('--filter')) return input.container ?? '';
      if (args[0] === 'volume' && args[1] === 'ls') return input.volume ?? '';
      if (args[0] === 'network' && args[1] === 'ls') return input.network ?? '';
      return '';
    },
    now: () => new Date('2026-10-02T14:00:00.000Z'),
  };
  return { value, paths, ports, docker };
}

const supervisorLeasePath = '/private/tmp/archimancy-generic-supervisor/lease.json';
const options = {
  privateArtifactRoot: '/private/tmp/archimancy-native-artifacts',
};

test('observes every unique implementation and physical absence domain without claiming Alchemy record evidence', async () => {
  const probes = io();
  let assertions = 0;
  const result = await createLocalNativeFreshObserver(options, probes.value).observe({
    operationId: 'development',
    selection: selection(),
    selectionDigest: digest,
    epoch: 7,
    async assertCurrent() { assertions += 1; },
  });
  expect(result).toEqual({
    apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1',
    observedAt: '2026-10-02T14:00:00.000Z',
    checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes'],
    implementations: ['postgres-primary', 'postgres-secondary'],
    genericSupervisorRecordPaths: selection().freshObservation.genericSupervisorRecordPaths,
    daemonContexts: [
      { context: 'desktop', daemonId: 'daemon:shared' },
      { context: 'desktop-alias', daemonId: 'daemon:shared' },
    ],
    collisions: [],
  });
  expect(probes.paths).toEqual([
    '/private/tmp/archimancy-native-artifacts/primary',
    '/private/tmp/archimancy-native-artifacts/secondary',
    ...selection().freshObservation.genericSupervisorRecordPaths,
  ]);
  expect(probes.ports).toEqual([25431, 25432]);
  expect(probes.docker.filter(entry => entry.args[0] === 'info')).toHaveLength(2);
  expect(assertions).toBeGreaterThan(probes.paths.length + probes.ports.length);
});

function selectionWithManagedEvents(): LocalNativeSelectionIdentity {
  return { ...selection(), managedEventLogs: [{ graphNodeId: 'events:owned', bindingId: 'binding:events',
    implementationId: 'nats-events', configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: localNatsJetStreamImage, dockerContext: 'desktop',
      containerName: 'nats-events', volumeName: 'nats-events-data', loopbackPort: 24222 } }] };
}

test('observes managed transport identities under the same claim without inventing PostgreSQL credentials', async () => {
  const probes = io();
  const result = await createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selectionWithManagedEvents(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} });
  expect(result.implementations).toEqual(['nats-events', 'postgres-primary', 'postgres-secondary']);
  expect(probes.ports).toEqual([25431, 25432, 24222]);
  expect(probes.paths).not.toContain('/private/tmp/archimancy-native-artifacts/nats-events');
  expect(probes.docker).toContainEqual({ context: 'desktop', args: [
    'container', 'ls', '--all', '--filter', 'publish=24222', '--format', '{{.ID}}',
  ] });
});

test.each([{ container: 'nats-events' }, { volume: 'nats-events-data' }])('rejects foreign managed transport resource %j', async hostile => {
  await expect(createLocalNativeFreshObserver(options, io(hostile).value).observe({ operationId: 'development',
    selection: selectionWithManagedEvents(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {},
  })).rejects.toThrow('MANAGED_EVENT_LOG_FOREIGN_RESOURCE_PRESENT');
});

test.each([
  ['artifact root', { presentPath: '/private/tmp/archimancy-native-artifacts/primary' }, 'ARTIFACT_ROOT_PRESENT'],
  ['supervisor record', { presentPath: supervisorLeasePath }, 'SUPERVISOR_RECORD_PRESENT'],
  ['host port', { presentPort: 25431 }, 'HOST_PORT_PRESENT'],
] as const)('rejects a present %s before returning a fresh observation', async (_label, hostile, code) => {
  await expect(createLocalNativeFreshObserver(options, io(hostile).value).observe({
    operationId: 'development', selection: selection(), selectionDigest: digest, epoch: 7,
    assertCurrent: async () => undefined,
  })).rejects.toThrow(`LOCAL_NATIVE_OPERATION_FRESH_${code}`);
});

test('fails closed when Docker inventory is unavailable, and names a foreign declared container as a definite refusal', async () => {
  const observe = (hostile: Parameters<typeof io>[0]) => createLocalNativeFreshObserver(options, io(hostile).value).observe({
    operationId: 'development', selection: selection(), selectionDigest: digest, epoch: 7,
    assertCurrent: async () => undefined,
  });
  await expect(observe({ dockerFailure: true })).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_DOCKER_OBSERVATION_UNAVAILABLE');
  await expect(observe({ container: 'postgres-primary' }))
    .rejects.toThrow(/^LOCAL_NATIVE_OPERATION_FRESH_MANAGED_POSTGRES_FOREIGN_RESOURCE_PRESENT: member=[^;]+; container=postgres-primary; recover with archimancy dev --discard-failed-start$/);
});

test('rejects artifact paths outside the compiler-host root and missing supervisor identity configuration', async () => {
  const selected = selection();
  const first = selected.members[0];
  if (!first) throw new Error('Fixture requires a member.');
  await expect(createLocalNativeFreshObserver(options, io().value).observe({
    operationId: 'development', selection: { ...selected, members: [
      { ...first, physical: { ...first.physical, artifactRoot: '/private/tmp/foreign/primary' } },
    ] }, selectionDigest: digest, epoch: 7, assertCurrent: async () => undefined,
  })).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_ARTIFACT_ROOT_INVALID');
  await expect(createLocalNativeFreshObserver(options, io().value).observe({
    operationId: 'development', selection: { ...selected,
      freshObservation: { genericSupervisorRecordPaths: [] } },
    selectionDigest: digest, epoch: 7, assertCurrent: async () => undefined,
  })).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_SUPERVISOR_RECORD_PATH_INVALID');
});

test('propagates claim loss during a physical probe instead of returning an observation', async () => {
  let calls = 0;
  await expect(createLocalNativeFreshObserver(options, io().value).observe({
    operationId: 'development', selection: selection(), selectionDigest: digest, epoch: 7,
    async assertCurrent() {
      calls += 1;
      if (calls === 4) throw new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
    },
  })).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
});

function selectionWithManagedWorkflow(): LocalNativeSelectionIdentity {
  const base = selection();
  return { ...base, managedWorkflows: [{ graphNodeId: 'workflows', bindingId: 'binding:workflows', implementationId: 'hatchet-owned',
    configurationDigest: digest, physicalDeclarationDigest: digest, allocation: { implementationId: 'hatchet-owned', configurationDigest: digest,
      context: 'desktop', postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage,
      networkName: 'hatchet-network', databaseAlias: 'hatchet-db', databaseVolumeName: 'hatchet-data', databaseContainerName: 'hatchet-db',
      liteContainerName: 'hatchet-lite', databasePort: 25441, apiPort: 25442, grpcPort: 25443,
      artifactDirectory: `${options.privateArtifactRoot}/hatchet-owned`, artifactUid: 501, artifactGid: 20, tokenLifetimeSeconds: 7776000,
      operationalDatabase: { maxConnections: 400, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 } } }] };
}

test('workflow fresh inventory covers both containers, DB volume, network, all ports and private artifacts', async () => {
  const probes = io();
  const observation = await createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selectionWithManagedWorkflow(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} });
  expect(observation.implementations).toEqual(['hatchet-owned', 'postgres-primary', 'postgres-secondary']);
  expect(observation.checks).toContain('networks');
  expect(probes.paths).toContain(`${options.privateArtifactRoot}/hatchet-owned`);
  expect(probes.ports).toEqual([25431, 25432, 25441, 25442, 25443]);
  expect(probes.docker).toContainEqual({ context: 'desktop', args: ['network', 'ls', '--format', '{{.Name}}'] });
  for (const port of [25441, 25442, 25443]) expect(probes.docker).toContainEqual({ context: 'desktop',
    args: ['container', 'ls', '--all', '--filter', `publish=${port}`, '--format', '{{.ID}}'] });
});

test.each([{ container: 'hatchet-db' }, { container: 'hatchet-lite' }, { volume: 'hatchet-data' }, { network: 'hatchet-network' }])('workflow inventory refuses a foreign retained physical identity %j', async hostile => {
  await expect(createLocalNativeFreshObserver(options, io(hostile).value).observe({ operationId: 'development',
    selection: selectionWithManagedWorkflow(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} }))
    .rejects.toThrow('MANAGED_WORKFLOW_FOREIGN_RESOURCE_PRESENT');
});

test.each([25441, 25442, 25443])('workflow host port%d is checked before Docker inventory', async port => {
  const probes = io({ presentPort: port });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selectionWithManagedWorkflow(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} }))
    .rejects.toThrow('HOST_PORT_PRESENT');
  expect(probes.docker).toHaveLength(0);
});

test('workflow private artifact presence refuses fresh initialization before Docker effects', async () => {
  const probes = io({ presentPath: `${options.privateArtifactRoot}/hatchet-owned` });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selectionWithManagedWorkflow(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} }))
    .rejects.toThrow('ARTIFACT_ROOT_PRESENT');
  expect(probes.docker).toHaveLength(0);
});

test('fresh workflow authority inventory refuses preexisting state before Docker probes', async () => {
  const base = selectionWithManagedWorkflow();
  const identity = 'runtime:workflow-authority';
  const selected = { ...base, workloads: { digest, physicalResourceIds: [identity], processResourceIds: [identity],
    localResourceAuthority: { workloadIdentity: identity, statePath: `${options.privateArtifactRoot}/workflow-authority/state.json` } } };
  const probes = io({ presentPath: `${options.privateArtifactRoot}/workflow-authority` });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development', selection: selected,
    selectionDigest: digest, epoch: 7, assertCurrent: async () => {} })).rejects.toThrow('WORKFLOW_AUTHORITY_DIRECTORY_PRESENT');
  expect(probes.docker).toHaveLength(0);
});

test.each([8091, 25101, 31101])('occupied assigned process/gateway/authority listener%d refuses before any Docker probe', async port => {
  const base = selectionWithManagedWorkflow(), identity = 'runtime:inert-worker';
  const selected = { ...base, workloads: { digest, physicalResourceIds: [identity], processResourceIds: [identity],
    listenerPorts: [8091, 25101, 31101] } };
  const probes = io({ presentPort: port });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development', selection: selected,
    selectionDigest: digest, epoch: 7, assertCurrent: async () => {} })).rejects.toThrow('HOST_PORT_PRESENT');
  expect(probes.ports).toContain(port);
  expect(probes.docker).toHaveLength(0);
});

test('fresh listener checks consume the exact assigned vector under the existing epoch', async () => {
  const base = selectionWithManagedWorkflow(), identity = 'runtime:inert-worker';
  const selected = { ...base, workloads: { digest, physicalResourceIds: [identity], processResourceIds: [identity], listenerPorts: [8091, 25101, 31101] } };
  const probes = io();
  let live = true;
  const observer = createLocalNativeFreshObserver(options, { ...probes.value, async hostPortState(port, binding) {
    const value = await probes.value.hostPortState(port, binding);
    if (port === 25101) live = false;
    return value;
  } });
  await expect(observer.observe({ operationId: 'development', selection: selected, selectionDigest: digest, epoch: 7,
    assertCurrent: async () => { if (!live) throw new Error('INERT_EXISTING_EPOCH_LOST'); } })).rejects.toThrow('INERT_EXISTING_EPOCH_LOST');
  expect(probes.docker).toHaveLength(0);
});

function capacityObserverSelection(): LocalNativeSelectionIdentity {
  const base = selection();
  const events = { graphNodeId: 'provider:capacity-events', bindingId: 'binding:capacity-events', implementationId: 'capacity-events',
    configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: localNatsJetStreamImage, dockerContext: 'orbstack', containerName: 'capacity-events', volumeName: 'capacity-events-data', loopbackPort: 24442,
      fixedCapacityBacking: applicationLocalFixedCapacityBacking(options.privateArtifactRoot, 'capacity-events', 'darwin-apfs-sparseimage-1gi') } };
  const objects = { graphNodeId: 'provider:capacity-objects', bindingId: 'binding:capacity-objects', implementationId: 'capacity-objects',
    configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: localSeaweedFsImage, dockerContext: 'orbstack', containerName: 'capacity-objects', volumeName: 'capacity-objects-data', loopbackPort: 24443,
      artifactRoot: `${options.privateArtifactRoot}/objects-capacity`, fixedCapacityBacking: applicationLocalFixedCapacityBacking(options.privateArtifactRoot, 'capacity-objects', 'darwin-apfs-sparseimage-1gi') } };
  return { ...base, managedEventLogs: [events], managedObjectStores: [objects],
    physicalResourceIds: [...base.physicalResourceIds,
      ...['backing-image', 'backing-mount', 'data', 'container', 'stream'].map(suffix => `capacity-events.${suffix}`),
      ...['backing-image', 'backing-mount', 'data', 'container', 'bucket-ready'].map(suffix => `capacity-objects.${suffix}`)] };
}

test('observes each issued backing root/image/mount absent before daemon and port probes', async () => {
  const selected = capacityObserverSelection(), probes = io();
  await createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development', selection: selected,
    selectionDigest: digest, epoch: 1, async assertCurrent() {} });
  for (const member of [...(selected.managedEventLogs ?? []), ...(selected.managedObjectStores ?? [])]) {
    const backing = member.physical.fixedCapacityBacking;
    if (!backing) throw new Error('Missing backing');
    expect(probes.paths).toEqual(expect.arrayContaining([backing.rootPath, backing.imagePath, backing.mountPath]));
  }
  expect(probes.ports).toEqual(expect.arrayContaining([24442, 24443]));
  expect(probes.ports).toHaveLength(new Set(probes.ports).size);
});

// typecast: These closed cases index only the validated backing path fields; arbitrary properties cannot become inventory coordinates.
test.each(['rootPath', 'imagePath', 'mountPath'] as const)('refuses a present backing %s before daemon or port probes', async field => {
  const selected = capacityObserverSelection(), backing = selected.managedEventLogs?.[0]?.physical.fixedCapacityBacking;
  if (!backing) throw new Error('Missing backing');
  const probes = io({ presentPath: backing[field] });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development', selection: selected,
    selectionDigest: digest, epoch: 1, async assertCurrent() {} })).rejects.toThrow('FIXED_CAPACITY_BACKING_PRESENT');
  expect(probes.docker).toEqual([]); expect(probes.ports).toEqual([]);
});

test('refuses a structurally valid foreign source root without daemon or port probes', async () => {
  const selected = capacityObserverSelection(), event = selected.managedEventLogs?.[0];
  if (!event) throw new Error('Missing event');
  const probes = io();
  const foreign = { ...selected, managedEventLogs: [{ ...event, physical: { ...event.physical,
    fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/tmp/foreign-api-root', event.implementationId, 'darwin-apfs-sparseimage-1gi'),
  } }] };
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development', selection: foreign,
    selectionDigest: digest, epoch: 1, async assertCurrent() {} })).rejects.toThrow('ALLOCATION_INVALID');
  expect(probes.docker).toEqual([]); expect(probes.ports).toEqual([]);
});

test('refuses an optional backing accessor without invoking it or performing probes', async () => {
  const selected = capacityObserverSelection(), event = selected.managedEventLogs?.[0];
  if (!event) throw new Error('Missing event');
  let getterReads = 0;
  const physical = { ...event.physical };
  Object.defineProperty(physical, 'fixedCapacityBacking', { enumerable: true, get() { getterReads++; return event.physical.fixedCapacityBacking; } });
  const probes = io();
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: { ...selected, managedEventLogs: [{ ...event, physical }] }, selectionDigest: digest, epoch: 1,
    async assertCurrent() {} })).rejects.toThrow('FIXED_CAPACITY_BACKING_INVALID');
  expect(getterReads).toBe(0); expect(probes.paths).toEqual([]); expect(probes.docker).toEqual([]); expect(probes.ports).toEqual([]);
});

test('names the exact selected infrastructure port and member before any Docker observation', async () => {
  const probes = io({ presentPort: 25431 });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selection(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {} }))
    .rejects.toThrow('check=host-ports; port=25431; members=postgres-primary');
  expect(probes.docker).toHaveLength(0);
});

test('names the placed workload listener port without guessing a logical artifact owner', async () => {
  const probes = io({ presentPort: 3000 });
  const selected = selection();
  const value = { ...selected, workloads: { digest, physicalResourceIds: ['workload.one'],
    processResourceIds: ['workload.one'], migrationResourceIds: [], listenerPorts: [3000] } };
  const failure = await createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: value, selectionDigest: digest, epoch: 7, assertCurrent: async () => {} })
    .then(() => { throw new Error('EXPECTED_REFUSAL'); }, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toHaveProperty('message', 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT: check=host-ports; port=3000; members=application-workload-listener');
  const expected = { class: 'Error', code: 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT',
    freshHostPort: { check: 'host-ports', port: 3000, binding: 'host' } };
  expect(applicationFailureObservation(failure)).toEqual(expected);
  expect(applicationReaggregateFailure([failure], [], 'NEUTRAL')).toBe(failure);
  const combined = applicationReaggregateFailure([failure], [new Error('NEUTRAL_CLOSE')], 'NEUTRAL');
  expect(applicationFailureObservation(combined)).toEqual(expected);
  expect(applicationFailureObservation({ ...Object(failure) })).toBeUndefined();
  expect(probes.docker).toHaveLength(0);
});

test('host-port member diagnostics cannot insert controls or oversized IDs', async () => {
  const selected = selection();
  const value = { ...selected, members: selected.members.map(member => ({ ...member,
    implementationId: member.implementationId === 'postgres-primary' ? 'postgres-primary\nforged' : member.implementationId })) };
  const probes = io({ presentPort: 25431 });
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: value, selectionDigest: digest, epoch: 7, assertCurrent: async () => {} }))
    .rejects.toThrow('check=host-ports; port=25431; members=(invalid)');
  expect(probes.docker).toHaveLength(0);
});


test.each(['container', 'volume'])('names the actual managed provider and %s collision before effects', async kind => {
  const base = selectionWithManagedEvents();
  const events = base.managedEventLogs?.[0];
  if (!events) throw new Error('Missing neutral EventLog fixture');
  for (const provider of ['EVENT_LOG', 'OBJECT_STORAGE']) {
    const selected = provider === 'EVENT_LOG' ? base : { ...selection(), managedObjectStores: [{ ...events,
      physical: { ...events.physical, image: localSeaweedFsImage, artifactRoot: '/private/tmp/archimancy-native-artifacts/objects' } }] };
    const hostile = kind === 'container' ? { container: 'nats-events' } : { volume: 'nats-events-data' };
    const probes = io(hostile);
    await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
      selection: selected, selectionDigest: digest, epoch: 7, assertCurrent: async () => {},
    })).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_' + provider + '_FOREIGN_RESOURCE_PRESENT: member=nats-events; check=' + kind + (kind === 'container' ? '; container=nats-events' : '; volume=nats-events-data')
      + '; recover with archimancy dev --discard-failed-start');
    expect(probes.docker.every(command => ['info', 'container', 'volume'].includes(command.args[0] ?? ''))).toBe(true);
  }
});


test.each([
  { hostile: { container: 'hatchet-db' }, detail: 'database-container=hatchet-db' },
  { hostile: { container: 'hatchet-lite' }, detail: 'engine-container=hatchet-lite' },
  { hostile: { volume: 'hatchet-data' }, detail: 'volume=hatchet-data' },
  { hostile: { network: 'hatchet-network' }, detail: 'network=hatchet-network' },
])('names the exact Hatchet collision $detail without mutation', async ({ hostile, detail }) => {
  const probes = io(hostile);
  await expect(createLocalNativeFreshObserver(options, probes.value).observe({ operationId: 'development',
    selection: selectionWithManagedWorkflow(), selectionDigest: digest, epoch: 7, assertCurrent: async () => {},
  })).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_FOREIGN_RESOURCE_PRESENT: provider=WorkflowEngine.hatchet; member=hatchet-owned; ' + detail
    + '; recover with archimancy dev --discard-failed-start');
  expect(probes.docker.every(command => command.args[0] === 'info' || command.args[1] === 'ls')).toBe(true);
});


test('only issued physical loopback bindings select address-aware observation', async () => {
  const base = selectionWithManagedWorkflow(), probes = io();
  const selected = { ...base, workloads: { digest, physicalResourceIds: ['workload.one'],
    processResourceIds: ['workload.one'], listenerPorts: [28080] } };
  const bindings: Array<readonly [number, 'loopback' | 'host']> = [];
  const observer = createLocalNativeFreshObserver(options, { ...probes.value,
    async hostPortState(port, binding) {
      bindings.push([port, binding]);
      return probes.value.hostPortState(port, binding);
    } });
  await observer.observe({ operationId: 'development', selection: selected, selectionDigest: digest,
    epoch: 7, async assertCurrent() {} });
  expect(bindings).toEqual([
    [25431, 'loopback'], [25432, 'loopback'],
    [25441, 'host'], [25442, 'host'], [25443, 'host'], [28080, 'host'],
  ]);
});

test('an assigned workload listener on a physical port retains the conservative host-wide mode', async () => {
  const base = selection(), probes = io();
  const selected = { ...base, workloads: { digest, physicalResourceIds: ['workload.one'],
    processResourceIds: ['workload.one'], listenerPorts: [25431] } };
  const bindings: Array<readonly [number, 'loopback' | 'host']> = [];
  const observer = createLocalNativeFreshObserver(options, { ...probes.value,
    async hostPortState(port, binding) { bindings.push([port, binding]); return 'absent'; } });
  await observer.observe({ operationId: 'development', selection: selected, selectionDigest: digest,
    epoch: 7, async assertCurrent() {} });
  expect(bindings).toEqual([[25431, 'host'], [25432, 'loopback']]);
});

test.each([['database', 25441], ['api', 25442], ['grpc', 25443]] as const)(
  'keeps %s Docker presence fatal with exact role/port through owning failure composition', async (role, port) => {
    const probes = io(), selected = selectionWithManagedWorkflow();
    const dockerCommand: LocalNativeFreshObserverIo['dockerCommand'] = async (context, args) => {
      const result = await probes.value.dockerCommand(context, args);
      return args.includes(`publish=${port}`) ? 'PRIVATE_CONTAINER_ID\n' : result;
    };
    const failure = await createLocalNativeFreshObserver(options, { ...probes.value, dockerCommand }).observe({
      operationId: 'development', selection: selected, selectionDigest: digest, epoch: 7, assertCurrent: async () => {},
    }).then(() => { throw new Error('EXPECTED_REFUSAL'); }, cause => cause);
    expect(failure.code).toBe('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_PORT_IN_USE');
    const expected = { class: 'Error', code: failure.code, freshPort: { check: 'docker-publish-filter', provider: 'hatchet', role, port } };
    expect(applicationFailureObservation(failure)).toEqual(expected);
    expect(applicationFailureObservation(applicationReaggregateFailure([failure], [new Error('PRIVATE_CLOSE')], 'PRIVATE'))).toEqual(expected);
    expect(JSON.stringify(applicationFailureObservation(failure))).not.toContain('PRIVATE');
    expect(applicationFailureObservation({ ...failure })).toBeUndefined();
    expect(probes.docker).toContainEqual({ context: 'desktop', args: ['container', 'ls', '--all', '--filter', `publish=${port}`, '--format', '{{.ID}}'] });
  });
