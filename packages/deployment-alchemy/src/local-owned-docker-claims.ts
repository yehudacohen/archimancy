import { createHmac } from 'node:crypto';

/**
 * @internal The claim label one Local start puts on a Docker object it creates.
 * Every token is keyed by that start's private random nonce, so a label proves
 * which start created the object; a name or the shared stack label cannot.
 */
export function applicationLocalNativeClaimToken(nonce: string, domain: string, implementationId: string, name: string): string {
  return createHmac('sha256', nonce).update(domain).update('\0').update(implementationId).update('\0').update(name).digest('hex');
}

/**
 * @internal The claim domain of each single-container managed provider. The
 * fenced execution claims with it and a failed-start discard derives the same
 * tokens from it, so an object a start created is always provably its own.
 */
export const applicationLocalNativeClaimDomains = Object.freeze({ eventLog: 'nats', objectStore: 's3', actorRuntime: 'rivet' } as const);

/** @internal Exact Docker objects one admitted Local start may create, with their claim tokens. */
export interface ApplicationLocalOwnedDockerClaims {
  readonly containers: readonly ApplicationLocalOwnedDockerClaim[];
  readonly volumes: readonly ApplicationLocalOwnedDockerClaim[];
  readonly networks: readonly ApplicationLocalOwnedDockerClaim[];
}

export interface ApplicationLocalOwnedDockerClaim {
  readonly context: string;
  readonly name: string;
  readonly token: string;
}

interface NamedPhysical {
  readonly implementationId: string;
  readonly physical: { readonly dockerContext: string; readonly containerName: string; readonly volumeName: string };
}

/**
 * @internal Derive the claims of every container, volume and network a start
 * of this selection creates, from the nonce its native execution record keeps.
 * Uses the same derivation as the fenced Docker providers that applied them.
 */
export function applicationLocalOwnedDockerClaims(input: {
  readonly nonce: string;
  readonly postgres: readonly NamedPhysical[];
  readonly eventLogs?: readonly NamedPhysical[];
  readonly objectStores?: readonly NamedPhysical[];
  /** Owned Local actor runtimes (one engine container and its data volume each). */
  readonly actorRuntimes?: readonly NamedPhysical[];
  readonly workflows?: readonly { readonly implementationId: string; readonly allocation: {
    readonly context: string; readonly databaseVolumeName: string; readonly networkName: string;
    readonly databaseContainerName: string; readonly liteContainerName: string } }[];
  /** Owned Local identity stacks: Kratos, plus Hydra when declared. */
  readonly identities?: readonly { readonly implementationId: string; readonly allocation: {
    readonly context: string;
    readonly kratos: { readonly containerName: string; readonly volumeName: string };
    readonly hydra?: { readonly containerName: string; readonly volumeName: string } } }[];
}): ApplicationLocalOwnedDockerClaims {
  const { nonce } = input;
  if (!/^[a-f0-9]{64}$/u.test(nonce)) throw new Error('LOCAL_NATIVE_CLAIM_NONCE_INVALID');
  const containers: ApplicationLocalOwnedDockerClaim[] = [], volumes: ApplicationLocalOwnedDockerClaim[] = [];
  const networks: ApplicationLocalOwnedDockerClaim[] = [];
  for (const { implementationId, physical } of input.postgres) {
    const context = physical.dockerContext;
    // The PostgreSQL volume claim predates the domain-separated form.
    volumes.push({ context, name: physical.volumeName, token: createHmac('sha256', nonce)
      .update(implementationId).update('\0').update(physical.volumeName).digest('hex') });
    containers.push({ context, name: physical.containerName,
      token: applicationLocalNativeClaimToken(nonce, 'postgres-container', implementationId, physical.containerName) });
  }
  const domains = applicationLocalNativeClaimDomains;
  for (const [domain, entries] of [[domains.eventLog, input.eventLogs ?? []], [domains.objectStore, input.objectStores ?? []],
    [domains.actorRuntime, input.actorRuntimes ?? []]] as const) {
    for (const { implementationId, physical } of entries) {
      const context = physical.dockerContext;
      volumes.push({ context, name: physical.volumeName,
        token: applicationLocalNativeClaimToken(nonce, `${domain}-volume`, implementationId, physical.volumeName) });
      containers.push({ context, name: physical.containerName,
        token: applicationLocalNativeClaimToken(nonce, `${domain}-container`, implementationId, physical.containerName) });
    }
  }
  for (const { implementationId, allocation } of input.workflows ?? []) {
    const { context } = allocation;
    volumes.push({ context, name: allocation.databaseVolumeName,
      token: applicationLocalNativeClaimToken(nonce, 'hatchet-volume', implementationId, allocation.databaseVolumeName) });
    networks.push({ context, name: allocation.networkName,
      token: applicationLocalNativeClaimToken(nonce, 'hatchet-network', implementationId, allocation.networkName) });
    for (const name of [allocation.databaseContainerName, allocation.liteContainerName]) {
      containers.push({ context, name, token: applicationLocalNativeClaimToken(nonce, 'hatchet-container', implementationId, name) });
    }
  }
  for (const { implementationId, allocation } of input.identities ?? []) {
    const { context } = allocation;
    for (const service of [allocation.kratos, ...(allocation.hydra ? [allocation.hydra] : [])]) {
      volumes.push({ context, name: service.volumeName,
        token: applicationLocalNativeClaimToken(nonce, 'ory-volume', implementationId, service.volumeName) });
      containers.push({ context, name: service.containerName,
        token: applicationLocalNativeClaimToken(nonce, 'ory-container', implementationId, service.containerName) });
    }
  }
  return Object.freeze({ containers: Object.freeze(containers), volumes: Object.freeze(volumes), networks: Object.freeze(networks) });
}
