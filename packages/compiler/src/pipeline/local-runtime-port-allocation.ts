import { createHash } from 'node:crypto';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';

const firstPort = 20000;
const lastPort = 39999;
const count = lastPort - firstPort + 1;
/**
 * The compiler's logical container port for generated listeners that declare none. Only an HTTP artifact
 * keeps it as its host preference; any other artifact on it (a search or projection worker, schedule
 * control) gets a placement in the scope, so two Local applications never contend for one host port.
 */
const logicalDefaultPort = 8080;

/**
 * One source-owned native placement scope, including process and framework
 * listeners. Logical artifact readiness ports remain untouched. This pure
 * allocation never probes, binds, consults ambient environment or falls back
 * after admission. The existing API claim owns physical absence/startup.
 */
export function createNativeLocalRuntimePortPlacement(input: {
  readonly application: string;
  readonly profile: string;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly reservedPorts: readonly number[];
}) {
  const application = input.application, profile = input.profile;
  if (![application, profile].every(value => value.trim() && !/[\0\r\n]/u.test(value))) invalid();
  const occupied = new Set<number>();
  for (const port of input.reservedPorts) { if (!validPort(port)) invalid(); occupied.add(port); }
  const assigned = new Map<string, number>();
  const allocate = (identity: string): number => {
    if (!identity.trim() || /[\0\r\n]/u.test(identity)) invalid();
    const previous = assigned.get(identity); if (previous !== undefined) return previous;
    const offset = Number.parseInt(createHash('sha256').update(JSON.stringify([
      'archimancy.native-local-listener/v1', application, profile, identity,
    ])).digest('hex').slice(0, 8), 16) % count;
    for (let attempt = 0; attempt < count; attempt++) {
      const port = firstPort + ((offset + attempt) % count);
      if (occupied.has(port)) continue;
      occupied.add(port); assigned.set(identity, port); return port;
    }
    throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: native listener allocation exhausted');
  };
  const artifacts = input.artifacts.map(artifact => ({
    artifactId: applicationRuntimeArtifactId(artifact),
    preferredPort: artifact.readiness?.port,
    placed: artifact.role !== 'http' && artifact.readiness?.port === logicalDefaultPort,
    priority: artifact.role === 'http' ? 0 : 1,
  })).sort((left, right) => left.priority - right.priority || left.artifactId.localeCompare(right.artifactId));
  if (new Set(artifacts.map(value => value.artifactId)).size !== artifacts.length) invalid();
  // Reserve available logical preferences before collision placement so an
  // earlier fallback cannot steal a later artifact's unique preferred port.
  for (const { artifactId, preferredPort, placed } of artifacts) {
    if (preferredPort === undefined || !validPort(preferredPort)) invalid();
    const identity = `process:${artifactId}`;
    if (!placed && !occupied.has(preferredPort)) {
      occupied.add(preferredPort); assigned.set(identity, preferredPort);
    }
  }
  const ports = artifacts.map(({ artifactId }) => {
    const port = allocate(`process:${artifactId}`);
    return Object.freeze({ artifactId, port });
  });
  return Object.freeze({ ports: Object.freeze(ports),
    /** The caller supplies exact compiler-authored authority/gateway identities. */
    allocateAdditional(identity: string): number { return allocate(`framework:${identity}`); },
  });
}
/**
 * The placement with every hash-placed port observed on the host. `observe` returns the subset of the ports
 * another process holds or another application has claimed; those are reserved and the placement is
 * recomputed, so none reaches the Fresh check. The caller's observer remembers its decisions, which keeps a
 * re-issue's placement. `additionalIdentities` are the framework listeners (authority, gateways) the caller
 * will allocate afterwards. Without an observer this is the pure placement.
 */
export async function placeNativeLocalRuntimePortsObserved(
  input: Parameters<typeof createNativeLocalRuntimePortPlacement>[0],
  additionalIdentities: readonly string[],
  observe: ((ports: readonly number[]) => Promise<readonly number[]>) | undefined,
  assertCurrent: () => void = () => {},
): Promise<ReturnType<typeof createNativeLocalRuntimePortPlacement>> {
  const reserved = new Set(input.reservedPorts);
  const create = () => createNativeLocalRuntimePortPlacement({ ...input, reservedPorts: [...reserved] });
  let placement = create();
  if (!observe) return placement;
  for (let round = 0; round < 64; round++) {
    const candidates = [...placement.ports.map(value => value.port),
      ...additionalIdentities.map(identity => placement.allocateAdditional(identity))].filter(port => !reserved.has(port));
    const held = candidates.length ? await observe(candidates) : [];
    assertCurrent();
    if (!held.length) return placement;
    for (const port of held) {
      if (!candidates.includes(port)) throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: held listener placement outside the observed set');
      reserved.add(port);
    }
    placement = create();
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: workload listener placements stayed held on the host');
}
/**
 * The host ports artifacts keep as their own preference (an HTTP artifact's declared port, or any non-default
 * listener port), before collision placement. A caller that observes one of them held by another process
 * passes it in `reservedPorts`, so that artifact gets its deterministic per-application placement instead.
 */
export function nativeLocalRuntimePreferredPorts(artifacts: readonly ApplicationRuntimeArtifact[]): readonly number[] {
  const ports = new Set<number>();
  for (const artifact of artifacts) {
    const port = artifact.readiness?.port;
    if (port !== undefined && validPort(port) && !(artifact.role !== 'http' && port === logicalDefaultPort)) ports.add(port);
  }
  return Object.freeze([...ports].sort((left, right) => left - right));
}
function validPort(port: number): boolean { return Number.isSafeInteger(port) && port >= 1 && port <= 65535; }
function invalid(): never { throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID'); }
