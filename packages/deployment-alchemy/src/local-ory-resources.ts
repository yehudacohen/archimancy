import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { ApplicationImplementationPlanNode } from '@archimancy/core';
import { type ApplicationLocalOryAllocation, applicationLocalOryAllocationFromContribution, applicationLocalOryEndpoints,
  applicationLocalOrySettings, localOryDataPaths } from '@archimancy/deployment-compiler';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Volume, type VolumeProps } from 'alchemy/Docker/Volume';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import * as Output from 'alchemy/Output';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { dirname, join } from 'node:path';
import { localOryConfigurationMount } from './local-ory-artifacts.js';
import { type ApplicationLocalImageRuntimeIdentity, applicationLocalImageRuntimeIdentity, removeStagedApplicationLocalPrivateDirectory, stageApplicationLocalPrivateDirectory } from './local-private-mounts.js';

const execute = promisify(execFile);
type ApplicationDeploymentContribution = Parameters<typeof applicationLocalOryAllocationFromContribution>[1];

type Service = 'kratos' | 'hydra';
interface ServiceProps {
  readonly service: Service;
  readonly volumeNodeId: string;
  readonly migrationNodeId: string;
  readonly containerNodeId: string;
  readonly volume: VolumeProps;
  readonly migration: Omit<OryMigrationProps, 'volumeName'>;
  readonly container: ContainerProps;
}

/** Native declaration of an owned Local identity stack; the API claim, common Docker fence and readiness own execution. */
export function applicationLocalOryResourceProps(contribution: ApplicationDeploymentContribution, implementation: ApplicationImplementationPlanNode): {
  readonly allocation: ApplicationLocalOryAllocation;
  readonly identitySchema: string;
  readonly deletion: 'retain' | 'delete';
  readonly services: readonly ServiceProps[];
  readonly readinessNodeId: string;
  readonly readinessUrls: readonly string[];
} {
  const allocation = applicationLocalOryAllocationFromContribution(implementation, contribution);
  const settings = applicationLocalOrySettings(implementation.configuration, allocation);
  const services = ([['kratos', allocation.kratos], ['hydra', allocation.hydra]] as const).flatMap<ServiceProps>(([service, physical]) => {
    if (!physical) return [];
    const ports = service === 'kratos' ? { public: 4433, admin: 4434 } : { public: 4444, admin: 4445 };
    const configFile = `${localOryConfigurationMount}/${service}.json`;
    const migration: Omit<OryMigrationProps, 'volumeName'> = { context: allocation.context, image: physical.image,
      containerName: `${physical.containerName}-migrate`, dataPath: localOryDataPaths[service], artifactDirectory: allocation.artifactDirectory,
      args: ['migrate', 'sql', 'up', '-c', configFile, '-e', '--yes'] };
    return [{ service, volumeNodeId: `${allocation.implementationId}.${service}-data`,
      migrationNodeId: `${allocation.implementationId}.${service}-migration`, containerNodeId: `${allocation.implementationId}.${service}`,
      volume: { context: allocation.context, name: physical.volumeName, driver: 'local' }, migration,
      container: { context: allocation.context, name: physical.containerName, image: physical.image,
        // Plain HTTP on loopback needs Ory's development mode.
        command: service === 'kratos' ? ['serve', '-c', configFile, '--dev'] : ['serve', 'all', '-c', configFile, '--dev'],
        ports: [{ external: `127.0.0.1:${physical.publicPort}`, internal: ports.public, protocol: 'tcp' as const },
          { external: `127.0.0.1:${physical.adminPort}`, internal: ports.admin, protocol: 'tcp' as const }],
        networks: [{ name: 'bridge' }], start: true, restart: 'no', removeOnExit: false, stopTimeout: '30 seconds' } }];
  });
  const endpoints = applicationLocalOryEndpoints(allocation);
  return { allocation, identitySchema: settings.identitySchema, deletion: settings.deletion, services,
    readinessNodeId: `${allocation.implementationId}.ready`,
    readinessUrls: [endpoints.kratosAdminUrl, ...(endpoints.hydraAdminUrl ? [endpoints.hydraAdminUrl] : [])].map(url => `${url}/health/ready`) };
}

/** Reuse upstream Docker lifecycle providers inside the already claimed application root: migrate, then serve. */
export function applicationLocalOryResourcesFromPlan(props: ReturnType<typeof applicationLocalOryResourceProps>, host: string = process.platform) {
  return Effect.gen(function* () {
    // A staged copy must follow the files it copies: a changed file changes the migration's props, so it stages again.
    const configurationDigest = host === 'linux' ? yield* Effect.promise(() => directoryDigest(props.allocation.artifactDirectory)) : undefined;
    const containers: Effect.Success<ReturnType<typeof Container>>[] = [];
    const volumes: Effect.Success<ReturnType<typeof Volume>>[] = [];
    for (const service of props.services) {
      const volume = yield* Volume(service.volumeNodeId, service.volume).pipe(props.deletion === 'delete' ? destroy() : retain());
      const migrated = yield* ApplicationLocalOryMigration(service.migrationNodeId, { ...service.migration, volumeName: volume.name,
        ...(configurationDigest ? { configurationDigest } : {}) });
      const container = yield* Container(service.containerNodeId, { ...service.container,
        // Serving waits for its migrations, which write the same volume.
        command: Output.map(migrated.ready, () => [...(service.container.command ?? [])]),
        volumes: [{ hostPath: volume.name, containerPath: service.migration.dataPath },
          // The directory the migration prepared for this container's user (the artifact directory itself off Linux).
          { hostPath: migrated.configuration, containerPath: localOryConfigurationMount, readOnly: true }],
      }).pipe(destroy());
      volumes.push(volume);
      containers.push(container);
    }
    const readiness = yield* ApplicationLocalOryReadiness(props.readinessNodeId, { urls: [...props.readinessUrls],
      containers: containers.map(container => container.id) });
    return { volumes, containers, readiness };
  });
}

interface OryMigrationProps {
  readonly context: string; readonly image: string; readonly containerName: string; readonly volumeName: string;
  readonly dataPath: string; readonly artifactDirectory: string; readonly args: readonly string[];
  /** Linux only: digest of the private files a staged copy was made from. */
  readonly configurationDigest?: string;
}
export interface OryMigration extends Resource<'Archimancy.Local.OryMigration', OryMigrationProps, { readonly ready: string; readonly configuration: string; readonly staged: boolean }> {}
export const ApplicationLocalOryMigration = Resource<OryMigration>('Archimancy.Local.OryMigration');
interface OryReadinessProps { readonly urls: readonly string[]; readonly containers: readonly string[] }
export interface OryReadiness extends Resource<'Archimancy.Local.OryReadiness', OryReadinessProps, { readonly ready: string }> {}
export const ApplicationLocalOryReadiness = Resource<OryReadiness>('Archimancy.Local.OryReadiness');

/** Runs a service's SQL migrations to completion in a one-shot container with no network. */
export type LocalOryDockerRun = (context: string, args: readonly string[]) => Promise<void>;
const dockerRun: LocalOryDockerRun = async (context, args) => {
  await execute('docker', ['--context', context, ...args], { timeout: 180_000, maxBuffer: 1024 * 1024 });
};

/** Linux stages a copy of the private configuration owned by the image's user; elsewhere the directory is bound as is. */
export interface LocalOryPrivateMountOptions {
  readonly host?: string;
  readonly imageIdentity?: (context: string, image: string) => Promise<ApplicationLocalImageRuntimeIdentity>;
}
const dockerIdentity = (context: string, image: string) => applicationLocalImageRuntimeIdentity(image, async args =>
  (await execute('docker', ['--context', context, ...args], { timeout: 180_000, maxBuffer: 64 * 1024 })).stdout);
/** @internal The directory a service's containers bind as its configuration. */
export const localOryConfigurationSource = (host: string, props: { readonly artifactDirectory: string; readonly containerName: string }) =>
  host === 'linux' ? localOryStagedConfiguration(props.artifactDirectory, props.containerName) : props.artifactDirectory;
/** @internal On Linux, copy the private configuration for the image's user; elsewhere nothing is needed. */
export async function prepareLocalOryConfiguration(host: string,
  props: { readonly context: string; readonly image: string; readonly artifactDirectory: string; readonly containerName: string },
  identityOf: (context: string, image: string) => Promise<ApplicationLocalImageRuntimeIdentity>): Promise<void> {
  if (host !== 'linux') return;
  await stageApplicationLocalPrivateDirectory({ source: props.artifactDirectory, target: localOryConfigurationSource(host, props),
    identity: await identityOf(props.context, props.image) });
}
/** @internal Where a service's staged copy of the configuration lives: beside, and as private as, the artifact directory. */
export const localOryStagedConfiguration = (artifactDirectory: string, containerName: string) => join(dirname(artifactDirectory), `${containerName}-private`);

export function applicationLocalOryMigrationProvider(current: () => Promise<void>, run: LocalOryDockerRun = dockerRun, mounts: LocalOryPrivateMountOptions = {}) {
  const host = mounts.host ?? process.platform;
  const identityOf = mounts.imageIdentity ?? dockerIdentity;
  return LocalProvider.make(ApplicationLocalOryMigration, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<OryMigration, LocalProvider.DefaultLocalConfig<OryMigration>>) => Effect.gen(function* () {
      const configuration = localOryConfigurationSource(host, news);
      yield* Effect.promise(async () => {
        await current();
        await prepareLocalOryConfiguration(host, news, identityOf);
        await current();
        // A previous interrupted run may have left its one-shot container.
        try { await run(news.context, ['rm', '-f', news.containerName]); } catch { /* Absent. */ }
        await current();
        try {
          await run(news.context, ['run', '--rm', '--name', news.containerName, '--network', 'none',
            '--volume', `${news.volumeName}:${news.dataPath}`,
            '--volume', `${configuration}:${localOryConfigurationMount}:ro`, news.image, ...news.args]);
        } catch { throw new Error('LOCAL_ORY_MIGRATION_FAILED'); }
        await current();
      });
      return { ready: news.volumeName, configuration, staged: host === 'linux' };
    }),
    delete: ({ output }: { readonly output: { readonly configuration: string; readonly staged: boolean } }) => Effect.promise(async () => {
      if (output.staged) await removeStagedApplicationLocalPrivateDirectory(output.configuration);
    }),
  }));
}

/** `/health/ready` on each admin port, within one bounded wait. */
export async function assertLocalOryReady(urls: readonly string[], current: () => Promise<void>, deadlineMs = 60_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (const url of urls) {
    for (;;) {
      await current();
      try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2000) });
        await response.body?.cancel();
        if (response.status === 200) break;
      } catch { /* Not listening yet. */ }
      if (Date.now() >= deadline) throw new Error('LOCAL_ORY_UNREADY');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

export function applicationLocalOryReadinessProvider(current: () => Promise<void>) {
  return LocalProvider.make(ApplicationLocalOryReadiness, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<OryReadiness, LocalProvider.DefaultLocalConfig<OryReadiness>>) => Effect.gen(function* () {
      yield* Effect.promise(() => assertLocalOryReady(news.urls, current));
      return { ready: news.containers.join(',') };
    }),
  }));
}

async function directoryDigest(directory: string): Promise<string> {
  const hash = createHash('sha256');
  for (const name of (await readdir(directory)).sort()) hash.update(name).update('\0').update(await readFile(join(directory, name))).update('\0');
  return hash.digest('hex');
}
