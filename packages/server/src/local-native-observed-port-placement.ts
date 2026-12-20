const objectFirstPort = 30_000;
const objectPortCount = 2_768;

/**
 * Keeps the hash-preferred placement unless the host already holds one of its ports. The caller's `compute`
 * is a pure placement that skips the ports it is given; `observe` returns the subset of ports another
 * process holds or another running Local application has claimed (the listener-preference observer, which
 * claims what it keeps and remembers each decision for the issuer's lifetime). A held port is excluded and
 * the placement recomputed, so an unheld hash result is reached in the first round, a held one moves forward
 * to the next free port, and a re-issue in the same run gets the same placement. An observer that fails or
 * a placement that cannot move refuses before any state is created.
 */
export async function placeObservedPorts<T>(input: {
  readonly compute: (excluded: readonly number[]) => T;
  readonly portsOf: (placement: T) => readonly number[];
  readonly observe: ((ports: readonly number[]) => Promise<readonly number[]>) | undefined;
  readonly excluded?: readonly number[];
}): Promise<T> {
  const excluded = new Set(input.excluded ?? []);
  for (let round = 0; round < 64; round++) {
    const placement = input.compute([...excluded]);
    const ports = [...new Set(input.portsOf(placement))];
    const held = input.observe && ports.length ? await input.observe(ports) : [];
    if (!held.length) return placement;
    for (const port of held) {
      if (!ports.includes(port)) throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: held port outside the observed set');
      // A fixed port (a replayed selection's recorded one) cannot move: name it rather than spin.
      if (excluded.has(port)) throw new Error(`LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: port ${port} is held on the host and cannot be moved`);
      excluded.add(port);
    }
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: managed provider ports stayed held on the host');
}

/** Preserve an issued S3 port, or place a new listener in the available range. */
export function localNativeObjectStoragePort(identity: string, unavailable: readonly number[], recordedPort?: number): number {
  if (recordedPort !== undefined) return recordedPort;
  const taken = new Set(unavailable);
  const preferred = Number.parseInt(identity.slice(0, 4), 16) % objectPortCount;
  for (let attempt = 0; attempt < objectPortCount; attempt++) {
    const port = objectFirstPort + (preferred + attempt) % objectPortCount;
    if (!taken.has(port)) return port;
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: object storage listener allocation exhausted');
}

type OryPorts = readonly [number, number, number | undefined, number | undefined];

/** Fresh Kratos and Hydra listeners share four consecutive ports below 12000. */
export function localNativeOryPorts(identity: string, unavailable: readonly number[], recorded?: OryPorts): OryPorts {
  if (recorded) return recorded;
  const blocks = 750, first = 9_000, taken = new Set(unavailable);
  const preferred = Number.parseInt(identity.slice(0, 4), 16) % blocks;
  for (let attempt = 0; attempt < blocks; attempt++) {
    const base = first + ((preferred + attempt) % blocks) * 4;
    const ports = [base, base + 1, base + 2, base + 3] as const;
    if (ports.every(port => !taken.has(port))) return ports;
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: identity listener allocation exhausted');
}

/** Preserve an issued Rivet engine port, or place a new listener in its range. */
export function localNativeRivetEnginePort(identity: string, unavailable: readonly number[], recordedPort?: number): number {
  if (recordedPort !== undefined) return recordedPort;
  const first = 46_000, count = 2_000, taken = new Set(unavailable);
  const preferred = Number.parseInt(identity.slice(0, 4), 16) % count;
  for (let attempt = 0; attempt < count; attempt++) {
    const port = first + (preferred + attempt) % count;
    if (!taken.has(port)) return port;
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: actor runtime listener allocation exhausted');
}
