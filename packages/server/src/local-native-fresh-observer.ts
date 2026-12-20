import { applicationFreshHostPortFailure, applicationFreshManagedPortFailure } from '@archimancy/deployment-alchemy/operation-failure';
import { localNativeDiagnosticMember } from './local-native-diagnostic.js';
import {
  observeLocalNativeHostPort,
  runLocalNativeHostPortProbe,
} from './local-native-host-port-observation.js';
import { snapshotLocalNativeHatchetAllocation, snapshotLocalNativeRivetEngineAllocation } from './local-native-operation-authority.js';
import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { snapshotApplicationLocalFixedCapacityBacking, assertApplicationLocalFixedCapacityBackingRoot, applicationLocalFixedCapacityDockerContextSupported, localNatsJetStreamImage, localRivetEngineImage, localSeaweedFsImage } from '@archimancy/deployment-contract';
import {
  type ApplicationLocalPostgresDockerCommand,
  applicationLocalFailedStartDiscardCommand,
  observeApplicationLocalPostgresDockerAuthorities,
} from '@archimancy/deployment-alchemy/local-postgres';
import type {
  LocalNativeFreshObservation,
  LocalNativeFreshObservationCheck,
  LocalNativeFreshObserver,
  LocalNativeSelectionIdentity,
} from './local-native-operation-authority.js';

const execute = promisify(execFile);
/** Every fresh refusal of a present resource names its supported recovery. */
const freshForeignRecovery = `; recover with ${applicationLocalFailedStartDiscardCommand}`;

export interface LocalNativeFreshObserverOptions {
  /** Compiler-host-owned private artifact root used to derive every member root. */
  readonly privateArtifactRoot: string;
}

/** @internal Injectable read-only probes; production callers omit this argument. */
export interface LocalNativeFreshObserverIo {
  readonly dockerCommand: ApplicationLocalPostgresDockerCommand;
  readonly pathState: (path: string) => Promise<'absent' | 'present'>;
  readonly hostPortState: (port: number, binding: 'loopback' | 'host') => Promise<'absent' | 'present'>;
  readonly now: () => Date;
}

/**
 * Provider-owned read-only proof for a genuinely fresh local-native operation.
 * It never creates a directory, binds a port, adopts Docker resources, or reads
 * credential bytes. Alchemy record absence remains authority-owned and is added
 * only after the atomic claim store proves it separately.
 */
export function createLocalNativeFreshObserver(
  options: LocalNativeFreshObserverOptions,
  io: LocalNativeFreshObserverIo = defaultIo,
): LocalNativeFreshObserver {
  const artifactRoot = absolutePath(options.privateArtifactRoot, 'ARTIFACT_ROOT_INVALID');
  return Object.freeze({
    async observe(input: Parameters<LocalNativeFreshObserver['observe']>[0]) {
      await input.assertCurrent();
      const implementations = uniqueImplementations(input.selection);
      const snapshotPhysical = <T extends { readonly fixedCapacityBacking?: import('@archimancy/deployment-contract').ApplicationLocalFixedCapacityBacking }>(physical: T, implementationId: string) => {
        const descriptor = Object.getOwnPropertyDescriptor(physical, 'fixedCapacityBacking');
        if (descriptor && (!Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true || descriptor.value === undefined)) invalid('FIXED_CAPACITY_BACKING_INVALID');
        const backing = descriptor ? snapshotApplicationLocalFixedCapacityBacking(descriptor.value, implementationId) : undefined;
        return { ...physical, ...(backing !== undefined ? { fixedCapacityBacking: backing } : {}) };
      };
      const eventLogs = (input.selection.managedEventLogs ?? []).map(({ physical, ...identity }) => ({
        ...identity, physical: snapshotPhysical(physical, identity.implementationId),
      }));
      const objectStores = (input.selection.managedObjectStores ?? []).map(({ physical, ...identity }) => ({
        ...identity, physical: snapshotPhysical(physical, identity.implementationId),
      }));
      const workflows = (input.selection.managedWorkflows ?? []).map(entry => {
        const allocation = snapshotLocalNativeHatchetAllocation(entry.allocation);
        if (allocation.implementationId !== entry.implementationId || allocation.configurationDigest !== entry.configurationDigest) invalid('MANAGED_WORKFLOW_IDENTITY_INVALID');
        return { ...entry, allocation };
      });
      if (new Set(workflows.map(entry => entry.implementationId)).size !== workflows.length) invalid('MANAGED_WORKFLOW_IDENTITY_INVALID');
      // An owned Rivet engine is one container, volume, loopback port and private directory, observed like the other managed members.
      const rivetEngines = (input.selection.managedActorRuntimes ?? []).map(entry => {
        const allocation = snapshotLocalNativeRivetEngineAllocation(entry.allocation);
        if (allocation.implementationId !== entry.implementationId || allocation.image !== localRivetEngineImage) invalid('MANAGED_ACTOR_RUNTIME_IDENTITY_INVALID');
        return { implementationId: entry.implementationId, physical: { image: allocation.image, dockerContext: allocation.context,
          containerName: allocation.containerName, volumeName: allocation.volumeName, loopbackPort: allocation.port,
          artifactRoot: allocation.artifactDirectory, fixedCapacityBacking: undefined } };
      });
      if (new Set(rivetEngines.map(entry => entry.implementationId)).size !== rivetEngines.length) invalid('MANAGED_ACTOR_RUNTIME_IDENTITY_INVALID');
      const objectIds = new Set<string>();
      for (const store of objectStores) {
        if (objectIds.has(store.implementationId) || store.physical.image !== localSeaweedFsImage
          || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(store.physical.dockerContext)
          || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(store.physical.containerName)
          || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(store.physical.volumeName)
          || !Number.isSafeInteger(store.physical.loopbackPort) || store.physical.loopbackPort < 1 || store.physical.loopbackPort > 65535) {
          invalid('MANAGED_OBJECT_STORAGE_IDENTITY_INVALID');
        }
        objectIds.add(store.implementationId);
      }

      const eventIds = new Set<string>();
      for (const eventLog of eventLogs) {
        const physical = eventLog.physical;
        if (eventIds.has(eventLog.implementationId)
          || physical.image !== localNatsJetStreamImage
          || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(physical.dockerContext)
          || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.containerName)
          || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.volumeName)
          || !Number.isSafeInteger(physical.loopbackPort) || physical.loopbackPort < 1 || physical.loopbackPort > 65535) {
          invalid('MANAGED_EVENT_LOG_IDENTITY_INVALID');
        }
        eventIds.add(eventLog.implementationId);
      }
      const supervisorRecords = input.selection.freshObservation.genericSupervisorRecordPaths
        .map(path => absolutePath(path, 'SUPERVISOR_RECORD_PATH_INVALID'));
      if (!supervisorRecords.length || new Set(supervisorRecords).size !== supervisorRecords.length) {
        invalid('SUPERVISOR_RECORD_PATH_INVALID');
      }
      for (const member of [...implementations, ...objectStores, ...rivetEngines]) {
        if (resolve(member.physical.artifactRoot) !== member.physical.artifactRoot
          || member.physical.artifactRoot === artifactRoot
          || !member.physical.artifactRoot.startsWith(`${artifactRoot}${sep}`)) {
          invalid('ARTIFACT_ROOT_INVALID');
        }
        if (await io.pathState(member.physical.artifactRoot) !== 'absent') {
          invalid('ARTIFACT_ROOT_PRESENT');
        }
        await input.assertCurrent();
      }
      for (const workflow of workflows) {
        const path = workflow.allocation.artifactDirectory;
        if (resolve(path) !== path || path === artifactRoot || !path.startsWith(`${artifactRoot}${sep}`)) invalid('ARTIFACT_ROOT_INVALID');
        if (await io.pathState(path) !== 'absent') invalid('ARTIFACT_ROOT_PRESENT');
        await input.assertCurrent();
      }
      for (const member of [...eventLogs, ...objectStores]) {
        const backing = member.physical.fixedCapacityBacking;
        if (!backing) continue;
        const captured = assertApplicationLocalFixedCapacityBackingRoot(backing, member.implementationId, artifactRoot);
        if (!applicationLocalFixedCapacityDockerContextSupported(captured.kind, member.physical.dockerContext)) invalid('FIXED_CAPACITY_BACKING_CONTEXT_INVALID');
        for (const path of [captured.rootPath, captured.imagePath, captured.mountPath]) {
          await input.assertCurrent();
          if (await io.pathState(path) !== 'absent') invalid('FIXED_CAPACITY_BACKING_PRESENT');
          await input.assertCurrent();
        }
      }
      const authority = input.selection.workloads?.localResourceAuthority;
      if (authority) {
        const path = dirname(authority.statePath);
        if (authority.statePath !== join(artifactRoot, 'workflow-authority', 'state.json')) invalid('WORKFLOW_AUTHORITY_PATH_INVALID');
        if (await io.pathState(path) !== 'absent') invalid('WORKFLOW_AUTHORITY_DIRECTORY_PRESENT');
        await input.assertCurrent();
      }
      for (const path of supervisorRecords) {
        if (await io.pathState(path) !== 'absent') invalid('SUPERVISOR_RECORD_PRESENT');
        await input.assertCurrent();
      }
      const listenerPorts = input.selection.workloads?.listenerPorts ?? [];
      if (!Array.isArray(listenerPorts) || listenerPorts.some(port => !Number.isSafeInteger(port) || port < 1 || port > 65535)
        || new Set(listenerPorts).size !== listenerPorts.length) invalid('WORKLOAD_LISTENER_INVENTORY_INVALID');
      // Only compiler-issued physical loopback bindings admit address-aware
      // exclusion. Workload listeners and workflow allocations have no bind
      // address in this observation contract, so retain host-wide occupancy.
      const loopbackPorts = new Set([...implementations, ...eventLogs, ...objectStores, ...rivetEngines]
        .map(member => member.physical.loopbackPort));
      // Owned identity stacks publish loopback ports too; a fresh start needs them free.
      const identityPorts = (input.selection.managedIdentities ?? []).flatMap(entry => [entry.allocation.kratos,
        ...(entry.allocation.hydra ? [entry.allocation.hydra] : [])].flatMap(service => [service.publicPort, service.adminPort])
        .map(port => ({ port, implementationId: entry.implementationId })));
      const hostWidePorts = new Set(workflows.flatMap(entry => [entry.allocation.databasePort,
        entry.allocation.apiPort, entry.allocation.grpcPort]).concat(listenerPorts, identityPorts.map(value => value.port)));
      for (const port of new Set([...implementations, ...eventLogs, ...objectStores, ...rivetEngines].map(member => member.physical.loopbackPort)
        .concat(workflows.flatMap(entry => [entry.allocation.databasePort, entry.allocation.apiPort, entry.allocation.grpcPort]), listenerPorts,
          identityPorts.map(value => value.port)))) {
        await input.assertCurrent();
        const binding = loopbackPorts.has(port) && !hostWidePorts.has(port) ? 'loopback' : 'host';
        if (await io.hostPortState(port, binding) !== 'absent') {
          const members = [...implementations, ...eventLogs, ...objectStores, ...rivetEngines]
            .filter(member => member.physical.loopbackPort === port).map(member => member.implementationId);
          for (const workflow of workflows) if ([workflow.allocation.databasePort, workflow.allocation.apiPort,
            workflow.allocation.grpcPort].includes(port)) members.push(workflow.implementationId);
          if (listenerPorts.includes(port)) members.push('application-workload-listener');
          for (const identity of identityPorts) if (identity.port === port) members.push(identity.implementationId);
          throw applicationFreshHostPortFailure(port, binding, [...new Set(members.map(localNativeDiagnosticMember))].sort().join(','));
        }
        await input.assertCurrent();
      }
      let observed: Awaited<ReturnType<typeof observeApplicationLocalPostgresDockerAuthorities>>;
      try {
        observed = await observeApplicationLocalPostgresDockerAuthorities(
          implementations.map(member => ({
            implementationId: member.implementationId,
            context: member.physical.dockerContext,
            containerName: member.physical.containerName,
            volumeName: member.physical.volumeName,
            image: member.physical.image,
            port: member.physical.loopbackPort,
            credentialFile: join(member.physical.artifactRoot, 'administrator-password'),
            runtimeBootstrap: {
              credentialFile: join(member.physical.artifactRoot, 'runtime-password'),
              scriptFile: join(member.physical.artifactRoot, 'runtime-bootstrap.sh'),
            },
          })),
          [],
          async (context, args) => {
            await input.assertCurrent();
            const result = await io.dockerCommand(context, args);
            await input.assertCurrent();
            return result;
          },
        );
      } catch (cause) {
        // A present foreign resource or an occupied port is a definite refusal,
        // not an unavailable observation; keep its member and names.
        const message = cause instanceof Error ? cause.message : '';
        if (message.startsWith('LOCAL_POSTGRES_FOREIGN_RESOURCE_PRESENT')) {
          throw new Error('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_POSTGRES_' + message.slice('LOCAL_POSTGRES_'.length) + freshForeignRecovery, { cause });
        }
        if (message === 'LOCAL_POSTGRES_PORT_IN_USE') throw new Error('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_POSTGRES_PORT_IN_USE', { cause });
        throw new Error('LOCAL_NATIVE_OPERATION_FRESH_DOCKER_OBSERVATION_UNAVAILABLE', { cause });
      }
      await input.assertCurrent();
      const daemonContexts = new Map<string, string>();
      for (const entry of observed) {
        const previous = daemonContexts.get(entry.context);
        if (previous && previous !== entry.daemonId) invalid('DAEMON_OBSERVATION_CHANGED');
        daemonContexts.set(entry.context, entry.daemonId);
      }
      for (const eventLog of [...eventLogs, ...objectStores, ...rivetEngines]) {
        const { dockerContext: context, containerName, volumeName, loopbackPort } = eventLog.physical;
        const command = async (args: readonly string[]) => {
          await input.assertCurrent();
          const value = await io.dockerCommand(context, args);
          await input.assertCurrent();
          return value;
        };
        const daemonId = (await command(['info', '--format', '{{.ID}}'])).trim();
        if (!daemonId || /[\r\n\0]/u.test(daemonId)
          || (daemonContexts.has(context) && daemonContexts.get(context) !== daemonId)) invalid('DAEMON_OBSERVATION_CHANGED');
        const names = (value: string) => value.split(/\r?\n/u).filter(Boolean);
        const presentContainer = names(await command(['container', 'ls', '--all', '--format', '{{.Names}}'])).includes(containerName);
        const presentVolume = names(await command(['volume', 'ls', '--format', '{{.Name}}'])).includes(volumeName);
        const provider = eventLog.physical.image === localSeaweedFsImage ? 'OBJECT_STORAGE' : eventLog.physical.image === localRivetEngineImage ? 'ACTOR_RUNTIME' : 'EVENT_LOG';
        if (presentContainer || presentVolume) {
          throw new Error('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_' + provider + '_FOREIGN_RESOURCE_PRESENT: member='
            + localNativeDiagnosticMember(eventLog.implementationId) + '; check='
            + [presentContainer ? 'container' : undefined, presentVolume ? 'volume' : undefined].filter(Boolean).join(',')
            + (presentContainer ? '; container=' + localNativeDiagnosticMember(containerName) : '')
            + (presentVolume ? '; volume=' + localNativeDiagnosticMember(volumeName) : '') + freshForeignRecovery);
        }
        if (names(await command(['container', 'ls', '--all', '--filter', `publish=${loopbackPort}`, '--format', '{{.ID}}'])).length) {
          throw applicationFreshManagedPortFailure(provider === 'OBJECT_STORAGE'
            ? { check: 'docker-publish-filter', provider: 's3', role: 's3', port: loopbackPort }
            : { check: 'docker-publish-filter', provider: 'jetstream', role: 'client', port: loopbackPort });
        }
        daemonContexts.set(context, daemonId);
      }
      for (const workflow of workflows) {
        const a = workflow.allocation, context = a.context;
        const command = async (args: readonly string[]) => {
          await input.assertCurrent();
          const output = await io.dockerCommand(context, args);
          await input.assertCurrent();
          return output;
        };
        const daemonId = (await command(['info', '--format', '{{.ID}}'])).trim();
        if (!daemonId || /[\r\n\0]/u.test(daemonId)
          || (daemonContexts.has(context) && daemonContexts.get(context) !== daemonId)) invalid('DAEMON_OBSERVATION_CHANGED');
        const names = (value: string) => value.split(/\r?\n/u).filter(Boolean);
        const containers = names(await command(['container', 'ls', '--all', '--format', '{{.Names}}']));
        const volumes = names(await command(['volume', 'ls', '--format', '{{.Name}}']));
        const networks = names(await command(['network', 'ls', '--format', '{{.Name}}']));
        const found = [
          ...(containers.includes(a.databaseContainerName) ? ['database-container=' + localNativeDiagnosticMember(a.databaseContainerName)] : []),
          ...(containers.includes(a.liteContainerName) ? ['engine-container=' + localNativeDiagnosticMember(a.liteContainerName)] : []),
          ...(volumes.includes(a.databaseVolumeName) ? ['volume=' + localNativeDiagnosticMember(a.databaseVolumeName)] : []),
          ...(networks.includes(a.networkName) ? ['network=' + localNativeDiagnosticMember(a.networkName)] : []),
        ];
        if (found.length) throw new Error('LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_FOREIGN_RESOURCE_PRESENT: provider=WorkflowEngine.hatchet; member='
          + localNativeDiagnosticMember(workflow.implementationId) + '; ' + found.join('; ') + freshForeignRecovery);
        for (const role of ['database', 'api', 'grpc'] as const) {
          const port = role === 'database' ? a.databasePort : role === 'api' ? a.apiPort : a.grpcPort;
          if (names(await command(['container', 'ls', '--all', '--filter', `publish=${port}`, '--format', '{{.ID}}'])).length) {
            throw applicationFreshManagedPortFailure({ check: 'docker-publish-filter', provider: 'hatchet', role, port });
          }
        }
        daemonContexts.set(context, daemonId);
      }
      const observedAt = io.now();
      if (Number.isNaN(observedAt.getTime())) invalid('CLOCK_INVALID');
      const observation: LocalNativeFreshObservation = Object.freeze({
        apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1',
        observedAt: observedAt.toISOString(),
        checks: Object.freeze([
          'artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes',
          // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
          ...(workflows.length ? ['networks' as const] : []),
        ] satisfies LocalNativeFreshObservationCheck[]),
        implementations: Object.freeze([...implementations, ...eventLogs, ...objectStores, ...rivetEngines, ...workflows].map(member => member.implementationId).sort()),
        genericSupervisorRecordPaths: Object.freeze([...supervisorRecords].sort()),
        daemonContexts: Object.freeze([...daemonContexts]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([context, daemonId]) => Object.freeze({ context, daemonId }))),
        collisions: Object.freeze([]),
      });
      await input.assertCurrent();
      return observation;
    },
  });
}

const defaultIo: LocalNativeFreshObserverIo = Object.freeze({
  dockerCommand: async (context: string, args: readonly string[]) => (await execute('docker', ['--context', context, ...args], {
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  })).stdout.trim(),
  async pathState(path: string) {
    try {
      await lstat(path);
      return 'present';
    } catch (cause) {
      if (errorCode(cause) === 'ENOENT') return 'absent';
      throw new Error('LOCAL_NATIVE_OPERATION_FRESH_PATH_OBSERVATION_UNAVAILABLE', { cause });
    }
  },
  hostPortState: (port: number, binding: 'loopback' | 'host') => observeLocalNativeHostPort(port, args =>
    runLocalNativeHostPortProbe(args, selectedArgs => execute('lsof', [...selectedArgs], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    })), binding),
  now: () => new Date(),
});

function uniqueImplementations(selection: LocalNativeSelectionIdentity) {
  const seen = new Set<string>();
  return selection.members.filter(member => {
    if (seen.has(member.implementationId)) return false;
    seen.add(member.implementationId);
    return true;
  });
}

function absolutePath(path: string, code: string): string {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path === sep
    || /[\r\n\0]/u.test(path)) invalid(code);
  return path;
}

function errorCode(cause: unknown): string | number | undefined {
  return cause && typeof cause === 'object' && 'code' in cause
    // typecast: an error code is a string or number when present.
    ? Reflect.get(cause, 'code') as string | number | undefined
    : undefined;
}

function invalid(code: string): never {
  throw new Error(`LOCAL_NATIVE_OPERATION_FRESH_${code}`);
}
