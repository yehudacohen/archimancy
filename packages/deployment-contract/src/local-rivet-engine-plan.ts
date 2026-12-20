/**
 * @experimental Exact API allocation for an application-owned Local Rivet
 * engine. The admin token lives only in private files under
 * `artifactDirectory`; it never enters the plan.
 */
export interface ApplicationLocalRivetEngineAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly context: string;
  readonly image: string;
  readonly containerName: string;
  readonly volumeName: string;
  /** Loopback host port of the engine API (container port 6420). */
  readonly port: number;
  readonly artifactDirectory: string;
  /** Additional node pools (for example `EventLog.rivet`'s stream pool) configured on this same engine. */
  readonly additionalPools?: readonly string[];
}

/**
 * @internal `rivetdev/engine` 3.1.3, the 3.1.x patch release that fixes depot
 * startup-readiness deadlocks on restarted voters while remaining protocol-compatible
 * with rivetkit 3.1.x nodes. Pinned by its multi-platform index digest.
 */
export const localRivetEngineImage = 'docker.io/rivetdev/engine:3.1.3@sha256:b8c5a9baa498978777835076bd22121b9242995ccebc8cdac0cc10d7802a56a0';
