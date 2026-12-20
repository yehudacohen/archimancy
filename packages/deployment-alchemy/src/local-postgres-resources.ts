import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import {
  type ApplicationDeploymentEdge,
  type ApplicationDeploymentNode,
  type ApplicationDeploymentPhysicalResourceClaim,
  type ApplicationExternalProviderDeploymentNode,
  type DeploymentJsonObject,
  digestApplicationDeploymentValue,
  postgresConnectionCapacity,
} from '@archimancy/deployment-contract';
import { Container, type ContainerProps } from 'alchemy/Docker/Container';
import { Volume, type VolumeProps } from 'alchemy/Docker/Volume';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import { localPostgresBootstrapScriptRole } from './local-postgres-bootstrap.js';
import { applicationLocalPrivateMountPlacement } from './local-private-mounts.js';

/** Supported preview physical inputs; profile names and ambient Docker context are deliberately absent. @experimental */
export interface ApplicationLocalPostgresResourceInput {
  readonly implementationId: string;
  readonly context: string;
  readonly containerName: string;
  readonly volumeName: string;
  /** Qualified PostgreSQL 17 image content identity. */
  readonly image: string;
  readonly port: number;
  /** Owned database startup capacity; separate from each client's pool limit. */
  readonly maxConnections?: number;
  /** Private single-credential file materialized by the authorized execution boundary. */
  readonly credentialFile: string;
  /** Fresh-volume initialization only; never silently reapplies to retained data. */
  readonly runtimeBootstrap?: { readonly credentialFile: string; readonly scriptFile: string };
}

/**
 * Default server connection ceiling for local PostgreSQL containers when callers
 * omit `maxConnections`. PostgreSQL's upstream default (100) is easily exhausted
 * by multi-endpoint local applications during parallel startup.
 */
export const DEFAULT_LOCAL_POSTGRES_MAX_CONNECTIONS = 500;

/** @internal Translate concrete physical inputs into native Alchemy Docker props. */
export function applicationLocalPostgresResourceProps(
  input: ApplicationLocalPostgresResourceInput,
  options: { readonly reopen?: boolean; readonly host?: string } = {},
): {
  readonly volume: VolumeProps;
  readonly container: ContainerProps;
} {
  const maxConnections = postgresConnectionCapacity(input.maxConnections) ?? DEFAULT_LOCAL_POSTGRES_MAX_CONNECTIONS;
  for (const [label, value] of Object.entries({
    context: input.context,
    containerName: input.containerName, volumeName: input.volumeName,
  })) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(value)) {
      throw new TypeError(`Local PostgreSQL ${label} must be an explicit stable identifier.`);
    }
  }
  // Logical provider IDs are canonical application URIs, not Docker resource names.
  // Keep legacy explicit fixture IDs valid without rewriting resolved identities.
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(input.implementationId)
    && !/^archimancy:\/\/applications\/[^/?#\s]+\/providers\/[^/?#\s]+$/u.test(input.implementationId)) {
    throw new TypeError('Local PostgreSQL implementationId must be an explicit stable provider identity.');
  }
  for (const value of [input.containerName, input.volumeName]) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(value)) {
      throw new TypeError('Local PostgreSQL physical names must be Docker resource names.');
    }
  }
  if (!/^\S+@sha256:[a-f0-9]{64}$/u.test(input.image)) {
    throw new TypeError('Local PostgreSQL requires a qualified image content digest.');
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    throw new TypeError('Local PostgreSQL requires an explicit reserved TCP port.');
  }
  for (const path of [input.credentialFile, ...(input.runtimeBootstrap ? [input.runtimeBootstrap.credentialFile, input.runtimeBootstrap.scriptFile] : [])]) {
    if (typeof path !== 'string' || !isAbsolute(path) || /[\r\n\0:]/u.test(path)) {
      throw new TypeError('Local PostgreSQL requires an explicit private credential-file reference.');
    }
  }
  if (input.runtimeBootstrap && new Set([input.credentialFile, input.runtimeBootstrap.credentialFile, input.runtimeBootstrap.scriptFile]).size !== 3) {
    throw new TypeError('PostgreSQL administrator, runtime credential and bootstrap script require separate files.');
  }
  const placement = applicationLocalPrivateMountPlacement(localPostgresPrivateMounts(input), localPostgresReader, options.host);
  const command = localPostgresCommand(
    ['postgres', '-c', `max_connections=${maxConnections}`],
    options.reopen === true, placement.stage);
  return {
    volume: { context: input.context, name: input.volumeName, driver: 'local' },
    container: {
      context: input.context, name: input.containerName, image: input.image,
      ...(command ? { command } : {}),
      environment: {
        POSTGRES_USER: 'archimancy', POSTGRES_DB: 'archimancy', POSTGRES_PASSWORD_FILE: '/run/archimancy/postgres-password',
        // initdb otherwise trusts loopback TCP even when the image appends a
        // password rule for other hosts. Applies only to new data directories.
        POSTGRES_INITDB_ARGS: '--auth-host=scram-sha-256',
      },
      ports: [{ external: `127.0.0.1:${input.port}`, internal: 5432, protocol: 'tcp' }],
      networks: [{ name: 'bridge' }],
      volumes: [{ hostPath: input.volumeName, containerPath: '/var/lib/postgresql/data' }, ...placement.volumes],
      start: true, restart: 'no', removeOnExit: false, stopTimeout: '30 seconds',
    },
  };
}

/**
 * Supported preview physical contribution for one resolved implementation. Uses the
 * existing deployment-node algebra without selecting a global target or profile.
 * Paths are private artifact references; credential bytes never enter the plan.
 * @experimental
 */
export function applicationLocalPostgresResourcePlan(input: ApplicationLocalPostgresResourceInput): {
  readonly nodes: readonly [ApplicationExternalProviderDeploymentNode, ApplicationExternalProviderDeploymentNode];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims: readonly ApplicationDeploymentPhysicalResourceClaim[];
} {
  applicationLocalPostgresResourceProps(input);
  const scope = { connectionDigest: digestApplicationDeploymentValue({
    provider: 'alchemy/Docker', context: input.context,
  }) };
  const node = (
    suffix: string,
    resourceType: string,
    configuration: DeploymentJsonObject,
    deletion: 'retain' | 'delete',
  ): ApplicationExternalProviderDeploymentNode => ({
    id: `${input.implementationId}.${suffix}`,
    kind: 'externalProvider',
    contractVersion: 1,
    source: {},
    provider: { interface: 'TransactionalDatabase', implementation: 'alchemy-docker-postgres', version: '1' },
    scope,
    capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration),
    inputs: {},
    outputs: [{ name: 'name', type: 'string', sensitivity: 'public', persistence: 'state' }],
    lifecycle: { ownership: 'application', deletion, adoption: 'createOnly' },
    spec: { resourceType, controller: 'alchemy/Docker', configuration },
  });
  const volume = node('data', 'alchemy/Docker/Volume', {
    context: input.context, name: input.volumeName, driver: 'local',
  }, 'retain');
  const container = node('container', 'alchemy/Docker/Container', {
    context: input.context, name: input.containerName, image: input.image,
    port: input.port, credentialFile: input.credentialFile,
    ...(input.maxConnections === undefined ? {} : { maxConnections: input.maxConnections }),
    ...(input.runtimeBootstrap ? { runtimeBootstrap: { ...input.runtimeBootstrap } } : {}),
  }, 'delete');
  return {
    nodes: [volume, {
      ...container,
      inputs: { dataVolume: {
        kind: 'output', nodeId: volume.id, output: 'name',
        sensitivity: 'public', persistence: 'state',
      } },
    }],
    edges: [{ from: volume.id, to: container.id, relationship: 'requiresOutput', output: 'name' }],
    physicalClaims: [
      { nodeId: volume.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Volume', identity: input.volumeName },
      { nodeId: container.id, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Docker/Container', identity: input.containerName },
    ],
  };
}

/**
 * @internal Native resource composition, not a readiness/adoption claim. The caller
 * must fence deployment, preserve physical identity, and qualify DB bootstrap and
 * readiness before admitting dependent workloads. No implicit legacy adoption.
 * Alchemy's default deploy compares saved declarations, not observed runtime
 * drift. An apply boundary that promises drift repair must request native forced
 * reconciliation (as the AWS backend does), or use Alchemy sync for repair of
 * the last deployed state. Repeating an ordinary deploy is not a restart probe.
 */
export function applicationLocalPostgresResources(input: ApplicationLocalPostgresResourceInput) {
  return applicationLocalPostgresResourcesFromPlan(applicationLocalPostgresResourcePlan(input));
}

interface NativePostgresContribution {
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims?: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly compositionFragments?: readonly DeploymentJsonObject[];
}

/**
 * @internal Declare the complete admitted cohort prefix in one Alchemy root.
 * Replacing the desired program with only its newest sibling would make
 * Alchemy schedule earlier siblings for orphan deletion. This is a resource
 * declaration, not an execution/readiness/adoption grant.
 */
export function applicationLocalPostgresCohortResourcesFromPlan(
  contributions: readonly NativePostgresContribution[],
  reopen = false,
) {
  if (!contributions.length) throw new Error('LOCAL_POSTGRES_COHORT_EMPTY');
  const captured = contributions.map(contribution => structuredClone(contribution));
  const ids = new Set<string>();
  const claims = new Set<string>();
  const declarations = captured.map(contribution => {
    const input = applicationLocalPostgresResourceInputFromPlan(contribution);
    if (ids.has(input.implementationId)) throw new Error('LOCAL_POSTGRES_COHORT_IDENTITY_DUPLICATE');
    ids.add(input.implementationId);
    const declaration = applicationLocalPostgresResourcesFromPlan(contribution, reopen);
    for (const claim of contribution.physicalClaims ?? []) {
      const key = JSON.stringify([claim.connectionDigest, claim.resourceType, claim.identity]);
      if (claims.has(key)) throw new Error('LOCAL_POSTGRES_COHORT_PHYSICAL_CLAIM_DUPLICATE');
      claims.add(key);
    }
    return { id: input.implementationId, declaration };
  });
  return Effect.gen(function* () {
    const outputs: Record<string, Effect.Success<ReturnType<typeof applicationLocalPostgresResourcesFromPlan>>> = {};
    for (const entry of declarations) outputs[entry.id] = yield* entry.declaration;
    return outputs;
  });
}

/**
 * @internal Execute only the exact native contribution schema. Canonical
 * operational lease, migration and readiness authority remain caller-owned.
 * No target selection, TypeKro root or ambient connection is required here.
 */
export function applicationLocalPostgresResourcesFromPlan(
  candidate: NativePostgresContribution,
  reopen = false,
) {
  const input = applicationLocalPostgresResourceInputFromPlan(candidate);
  // Regenerate from the admitted values, rather than executing caller-owned
  // node objects. Includes every output edge, claim and lifecycle policy.
  const plan = applicationLocalPostgresResourcePlan(input);
  if (!candidate.physicalClaims || candidate.compositionFragments?.length
    || digestApplicationDeploymentValue({
      nodes: candidate.nodes, edges: candidate.edges, physicalClaims: candidate.physicalClaims,
    }) !== digestApplicationDeploymentValue(plan)) {
    throw new Error('Local PostgreSQL contribution does not match its native resource contract.');
  }
  const props = applicationLocalPostgresResourceProps(input, { reopen });
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: async () => {
        await assertPrivateCredentialFile(input.credentialFile);
        if (input.runtimeBootstrap) {
          await assertPrivateCredentialFile(input.runtimeBootstrap.credentialFile);
          await assertPrivateCredentialFile(input.runtimeBootstrap.scriptFile);
          if (!localPostgresBootstrapScriptRole(await readFile(input.runtimeBootstrap.scriptFile, 'utf8'))) throw new Error('Unrecognized bootstrap script.');
        }
      },
      catch: () => new Error('Local PostgreSQL credential requires an owned private file and directory.'),
    });
    const volume = yield* Volume(plan.nodes[0].id, props.volume).pipe(retain());
    const container = yield* Container(plan.nodes[1].id, {
      ...props.container,
      volumes: [{ hostPath: volume.name, containerPath: '/var/lib/postgresql/data' }, ...(props.container.volumes ?? []).slice(1)],
    }).pipe(destroy());
    return { volume, container };
  });
}

/** @internal Keep the image's ordinary startup while refusing initdb on reopen. */
export function retainedLocalPostgresCommand(command: readonly string[] = []): string[] {
  return ['sh', '-ec', 'test -s "$PGDATA/PG_VERSION"; exec docker-entrypoint.sh postgres "$@"',
    'archimancy-retained-postgres', ...command.slice(1)];
}

export function applicationLocalPostgresResourceInputFromPlan(
  plan: NativePostgresContribution,
): ApplicationLocalPostgresResourceInput {
  const [volume, container] = plan.nodes;
  if (plan.nodes.length !== 2 || volume?.kind !== 'externalProvider' || container?.kind !== 'externalProvider') {
    throw new Error('Local PostgreSQL contribution requires exactly its native volume and container.');
  }
  const volumeConfiguration = volume?.spec.configuration;
  const configuration = container?.spec.configuration;
  if (!volumeConfiguration || !configuration || !volume.id.endsWith('.data')) {
    throw new Error('Local PostgreSQL contribution requires its native volume and container configuration.');
  }
  const text = (value: unknown): string => {
    if (typeof value !== 'string' || !value) throw new Error('Local PostgreSQL contribution requires explicit string references.');
    return value;
  };
  const number = (value: unknown): number => {
    if (typeof value !== 'number') throw new Error('Local PostgreSQL contribution requires explicit numeric configuration.');
    return value;
  };
  const runtime = configuration.runtimeBootstrap;
  if (runtime !== undefined && (!runtime || typeof runtime !== 'object' || Array.isArray(runtime))) {
    throw new Error('Local PostgreSQL contribution has invalid runtime artifact references.');
  }
  return Object.freeze({
    implementationId: volume.id.slice(0, -'.data'.length),
    context: text(configuration.context),
    containerName: text(configuration.name),
    volumeName: text(volumeConfiguration.name),
    image: text(configuration.image), port: number(configuration.port),
    credentialFile: text(configuration.credentialFile),
    ...(configuration.maxConnections === undefined ? {} : { maxConnections: number(configuration.maxConnections) }),
    ...(runtime ? { runtimeBootstrap: Object.freeze({
      credentialFile: text(Reflect.get(runtime, 'credentialFile')),
      scriptFile: text(Reflect.get(runtime, 'scriptFile')),
    }) } : {}),
  });
}

/** The PostgreSQL image starts as root and runs the server and its init scripts as `postgres`. */
const localPostgresReader = { user: 'postgres' } as const;

/** @internal Private host files the container reads, with the paths it reads them at. */
export function localPostgresPrivateMounts(input: ApplicationLocalPostgresResourceInput) {
  return [
    { hostPath: input.credentialFile, containerPath: '/run/archimancy/postgres-password' },
    ...(input.runtimeBootstrap ? [
      { hostPath: input.runtimeBootstrap.credentialFile, containerPath: '/run/archimancy/runtime-password' },
      { hostPath: input.runtimeBootstrap.scriptFile, containerPath: '/docker-entrypoint-initdb.d/10-archimancy-runtime.sh' },
    ] : []),
  ];
}

/**
 * The image's ordinary start, unchanged unless the host needs private files staged or the
 * data directory is being reopened. A staging step runs as the image's root start, then hands
 * over to the image entrypoint, which still drops to `postgres` itself.
 */
function localPostgresCommand(command: readonly string[] | undefined, reopen: boolean, stage: string | undefined): string[] | undefined {
  if (!stage) return reopen ? retainedLocalPostgresCommand(command) : command ? [...command] : undefined;
  return ['sh', '-ec', `${stage}; ${reopen ? 'test -s "$PGDATA/PG_VERSION"; exec docker-entrypoint.sh postgres "$@"' : 'exec docker-entrypoint.sh "$@"'}`,
    'archimancy-private-postgres', ...(reopen ? (command ?? []).slice(1) : (command ?? ['postgres']))];
}

/** @internal Shared private artifact admission; does not read credential bytes. */
export async function assertPrivateCredentialFile(path: string): Promise<void> {
  const [file, parent] = await Promise.all([lstat(path), lstat(dirname(path))]);
  const uid = process.getuid?.();
  if (!file.isFile() || !parent.isDirectory() || file.size < 1 || file.size > 4096
    || (file.mode & 0o777) !== 0o600 || (parent.mode & 0o777) !== 0o700
    || (uid !== undefined && (file.uid !== uid || parent.uid !== uid))) {
    throw new Error('Local PostgreSQL credential requires an owned private file and directory.');
  }
}
