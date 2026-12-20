import type { ApplicationImplementationPlanNode } from '@archimancy/core';
import type { ApplicationLocalHatchetAllocation, ApplicationLocalHatchetImages } from '@archimancy/deployment-contract';
import { assertApplicationLocalHatchetContribution } from '@archimancy/deployment-compiler/implementation-contributions';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Network } from 'alchemy/Docker/Network';
import { Volume } from 'alchemy/Docker/Volume';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Output from 'alchemy/Output';
import { ApplicationLocalHatchetDatabaseReadiness, ApplicationLocalHatchetReadiness } from './local-hatchet-readiness.js';
import { retainedLocalPostgresCommand } from './local-postgres-resources.js';

type ApplicationDeploymentContribution = Parameters<typeof assertApplicationLocalHatchetContribution>[0];

export const localHatchetDefaultTenantId = '707d0855-80ab-4e1f-a156-f1c4546cbf52';

/** Full regeneration proves every sibling edge, claim, selected field and pin. */
export function applicationLocalHatchetResourceProps(contribution: ApplicationDeploymentContribution,
  implementation: ApplicationImplementationPlanNode, allocation: ApplicationLocalHatchetAllocation,
  images: ApplicationLocalHatchetImages, reopen = false) {
  assertApplicationLocalHatchetContribution(contribution, implementation, allocation, images);
  if ((process.getuid && allocation.artifactUid !== process.getuid())
    || (process.getgid && allocation.artifactGid !== process.getgid())) throw new Error('LOCAL_HATCHET_ARTIFACT_OWNER_INVALID');
  const [network, data, database, databaseReady, engine, ready] = contribution.nodes;
  if (!network || !data || !database || !databaseReady || !engine || !ready
    || [network, data, database, databaseReady, engine, ready].some(node => node.kind !== 'externalProvider')
    || database.kind !== 'externalProvider') throw new Error('LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  const databaseSettings = database.spec.configuration;
  if (!databaseSettings || typeof databaseSettings !== 'object' || Array.isArray(databaseSettings)
    || typeof databaseSettings.database !== 'string' || databaseSettings.username !== 'hatchet') throw new Error('LOCAL_HATCHET_NATIVE_CONTRIBUTION_INVALID');
  const databaseName = databaseSettings.database;
  const capacity = allocation.operationalDatabase;
  const poolTotal = capacity.poolMaxConnections + capacity.queueMaxConnections + capacity.ddlMaxConnections;
  // Pinned Lite loads initial/API/engine configurations. Preserve finite
  // physical input; do not substitute worker slot count for connection capacity.
  if (capacity.maxConnections < 3 * poolTotal + 16) throw new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_CAPACITY_UNQUALIFIED');
  // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
  const common = { context: allocation.context, start: true, restart: 'no' as const,
    // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
    removeOnExit: false, stopTimeout: '30 seconds' as const };
  const databaseCommand = ['postgres', '-c', `max_connections=${capacity.maxConnections}`, '-c', 'timezone=UTC'];
  const db: ContainerProps = { ...common, name: allocation.databaseContainerName, image: allocation.postgresImage,
    command: reopen ? retainedLocalPostgresCommand(databaseCommand) : databaseCommand,
    environment: { POSTGRES_USER: 'hatchet', POSTGRES_DB: databaseName,
      POSTGRES_PASSWORD_FILE: '/run/archimancy/postgres-password' },
    ports: [{ external: `127.0.0.1:${allocation.databasePort}`, internal: 5432, protocol: 'tcp' }] };
  const lite: ContainerProps = { ...common, name: allocation.liteContainerName, image: allocation.liteImage,
    command: ['/bin/sh', '/run/archimancy/start-hatchet.sh', ...(reopen ? ['--reopen'] : [])],
    ports: [{ external: `127.0.0.1:${allocation.apiPort}`, internal: 8888, protocol: 'tcp' },
      { external: `127.0.0.1:${allocation.grpcPort}`, internal: 7070, protocol: 'tcp' }] };
  const artifacts = { directory: allocation.artifactDirectory, databaseHost: allocation.databaseAlias,
    databaseName, databaseUser: 'hatchet', tenantId: localHatchetDefaultTenantId,
    apiOrigin: `http://127.0.0.1:${allocation.apiPort}`, grpcHostPort: `127.0.0.1:${allocation.grpcPort}`,
    tokenLifetimeSeconds: allocation.tokenLifetimeSeconds, databasePool: { max: capacity.poolMaxConnections, queueMax: capacity.queueMaxConnections, ddlMax: capacity.ddlMaxConnections } };
  const capturedAllocation = Object.freeze({ ...allocation, operationalDatabase: Object.freeze({ ...allocation.operationalDatabase }) });
  return { allocation: capturedAllocation, implementationId: implementation.id,
    networkNodeId: network.id, dataNodeId: data.id, databaseNodeId: database.id,
    databaseReadinessNodeId: databaseReady.id, engineNodeId: engine.id, readinessNodeId: ready.id,
    databaseName, db, lite, artifacts: Object.freeze({ ...artifacts, databasePool: Object.freeze({ ...artifacts.databasePool }) }) };
}

/** Same Alchemy program, real Output links, independent operational database. */
export function applicationLocalHatchetResourcesFromPlan(contribution: ApplicationDeploymentContribution,
  implementation: ApplicationImplementationPlanNode, allocation: ApplicationLocalHatchetAllocation,
  images: ApplicationLocalHatchetImages, reopen = false) {
  const props = applicationLocalHatchetResourceProps(contribution, implementation, allocation, images, reopen);
  const selected = props.allocation;
  return Effect.gen(function* () {
    const network = yield* Network(props.networkNodeId, { context: selected.context,
      name: selected.networkName, driver: 'bridge', enableIPv6: false }).pipe(destroy());
    const data = yield* Volume(props.dataNodeId, { context: selected.context,
      name: selected.databaseVolumeName, driver: 'local' }).pipe(retain());
    const database = yield* Container(props.databaseNodeId, { ...props.db,
      networks: [{ name: network.name, aliases: [selected.databaseAlias] }],
      volumes: [{ hostPath: data.name, containerPath: '/var/lib/postgresql/data' },
        { hostPath: `${selected.artifactDirectory}/postgres-password`, containerPath: '/run/archimancy/postgres-password', readOnly: true }],
    }).pipe(destroy());
    const databaseReadiness = yield* ApplicationLocalHatchetDatabaseReadiness(props.databaseReadinessNodeId, {
      hostname: '127.0.0.1', port: selected.databasePort, database: props.databaseName, username: 'hatchet',
      artifactDirectory: selected.artifactDirectory, containerId: database.id,
      maxConnections: selected.operationalDatabase.maxConnections,
    });
    const engine = yield* Container(props.engineNodeId, { ...props.lite,
      // Binding command to actual readiness enforces database-before-bootstrap
      // in Alchemy rather than relying on portable descriptive edges alone.
      command: Output.map(databaseReadiness.ready, () => props.lite.command ?? []),
      networks: [{ name: network.name }],
      volumes: [{ hostPath: selected.artifactDirectory, containerPath: '/config' },
        { hostPath: `${selected.artifactDirectory}/start-hatchet.sh`, containerPath: '/run/archimancy/start-hatchet.sh', readOnly: true },
        { hostPath: `${selected.artifactDirectory}/postgres-password`, containerPath: '/run/archimancy/postgres-password', readOnly: true }],
    }).pipe(destroy());
    const readiness = yield* ApplicationLocalHatchetReadiness(props.readinessNodeId, {
      ...props.artifacts, configurationDigest: selected.configurationDigest,
      containerId: engine.id, databaseReady: databaseReadiness.ready,
    });
    return { network, data, database, databaseReadiness, engine, readiness };
  });
}
