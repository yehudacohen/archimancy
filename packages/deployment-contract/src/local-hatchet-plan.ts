/** Optional declared native host ports on the selected Hatchet binding.
 * These coordinates do not reserve, adopt or authorize a resource. */
export interface ApplicationLocalHatchetPorts {
  readonly databasePort: number;
  readonly apiPort: number;
  readonly grpcPort: number;
}

/** Copy only a complete literal port tuple. No defaults, coercion or getters. */
export function snapshotApplicationLocalHatchetPorts(value: unknown): Readonly<ApplicationLocalHatchetPorts> {
  const invalid = () => { throw new Error('LOCAL_HATCHET_PHYSICAL_PORTS_INVALID'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  const keys = ['databasePort', 'apiPort', 'grpcPort'] as const;
  if (Reflect.ownKeys(value).length !== keys.length) return invalid();
  const read = (key: typeof keys[number]): number => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const port: unknown = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    if (!descriptor?.enumerable || typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) return invalid();
    return port;
  };
  const ports = { databasePort: read('databasePort'), apiPort: read('apiPort'), grpcPort: read('grpcPort') };
  if (new Set(Object.values(ports)).size !== keys.length) return invalid();
  return Object.freeze(ports);
}

/** API/compiler-owned native coordinates; these values confer no resource authority. */
export interface ApplicationLocalHatchetAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly context: string;
  readonly postgresImage: string;
  readonly liteImage: string;
  readonly networkName: string;
  readonly databaseAlias: string;
  readonly databaseVolumeName: string;
  readonly databaseContainerName: string;
  readonly liteContainerName: string;
  readonly databasePort: number;
  readonly apiPort: number;
  readonly grpcPort: number;
  readonly artifactDirectory: string;
  readonly artifactUid: number;
  readonly artifactGid: number;
  /** Source-owned physical connection limits; executor must qualify the loader count/headroom. */
  readonly operationalDatabase: {
    readonly maxConnections: number;
    readonly poolMaxConnections: number;
    readonly queueMaxConnections: number;
    readonly ddlMaxConnections: number;
  };
  /** Finite explicit custody policy, checked against the retained credential on readiness. */
  readonly tokenLifetimeSeconds: number;
}

/** Exact image content references fixed by the source owner after binary/version qualification. */
export interface ApplicationLocalHatchetImages {
  readonly postgresImage: string;
  readonly liteImage: string;
}

/** Existing maintained stack/server contract; no alternative provider is selected. */
export const localHatchetServerVersion = 'v0.94.10';
export const localHatchetChartVersion = '0.13.3';
/** Official v0.94.10 registry index identity; native startup/auth qualification remains required. */
export const localHatchetLiteImage = 'ghcr.io/hatchet-dev/hatchet/hatchet-lite@sha256:5405c7f3991e85b7490b4e9fd7187bf5699f7cdd5b6e0c9a751751164b801aa9';

/** Existing locally exercised PostgreSQL17 content, independent Hatchet operational authority. */
export const localHatchetPostgresImage = 'docker.io/library/postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73';
