import type {
  ApplicationSatelliteBrokerTlsSecretContract,
  ApplicationSatelliteExposureContract,
  ApplicationSatelliteLakehouseContract,
  ApplicationSatelliteResourcesContract,
  JsonValue,
} from '@archimancy/core';

/** Optional managed hub workload configuration passed to `application.satellite(name, options)`. */
export interface ApplicationSatelliteHubOptions {
  /** Optional relative entrypoint module for a custom satellite hub server; defaults to the generated hub worker. */
  readonly entrypoint?: string;
  /** HTTP control-plane port exposed by the satellite hub Deployment and ClusterIP Service (default 8090). */
  readonly httpPort?: number;
  /** Optional broker / PQ-TLS port exposed alongside the HTTP control plane (for example 8443). */
  readonly brokerPort?: number;
  /** Optional replica count for the managed satellite hub Deployment (default 1). */
  readonly replicas?: number;
  /** Optional working-set memory sizing in MiB (16..65536); sizes requests.memory = workingSetMiB and limits.memory = 2 * workingSetMiB when `resources` is omitted. */
  readonly workingSetMiB?: number;
  /** Optional explicit container resource requests/limits override for the managed satellite hub Deployment. */
  readonly resources?: ApplicationSatelliteResourcesContract;
  /** Readiness and liveness probe HTTP path on `httpPort` (default '/healthz'). */
  readonly healthPath?: string;
  /** Optional Gateway HTTPRoute exposure intent for the satellite hub HTTP control plane. */
  readonly exposure?: ApplicationSatelliteExposureContract;
  /** Optional non-secret literal environment variables injected into the satellite hub container. */
  readonly env?: Readonly<Record<string, string>>;
  /** Optional explicit Kubernetes Secret environment variable projections for the satellite hub container. */
  readonly secretEnv?: Readonly<Record<string, { readonly secretName: string; readonly key: string; readonly optional?: boolean }>>;
  /** Optional explicit Kubernetes Secret holding the broker TLS keypair terminated inside the hub pod. */
  readonly brokerTlsSecret?: ApplicationSatelliteBrokerTlsSecretContract;
  /** Optional database binding whose node ID or database name the satellite hub connects to. */
  readonly database?: { readonly nodeId?: string; readonly id?: string; readonly envName?: string };
  /** Optional Iceberg lakehouse binding and least-privilege operations required by the satellite workload. */
  readonly lakehouse?: ApplicationSatelliteLakehouseContract;
}

/**
 * The hub's handle on one of its satellites (design 2.4):
 * `application.satellite(name)`. Hub routes approve or deny an installer's
 * device code through it; the hub's satellite server binds the enrollment
 * runtime when it starts. The hub refers to a satellite by name, never by
 * import, so the handle carries the name only and the runtime checks it
 * against the releases the hub declares.
 */
export interface ApplicationSatelliteHandle {
  readonly name: string;
  readonly enrollments: ApplicationSatelliteEnrollmentsHandle;
}

export interface ApplicationSatelliteEnrollmentsHandle {
  /**
   * Approves a user code: registers the install through the hub's `enroll`
   * operation under `approvedBy`, so its receipt names the approver, and lets
   * the installer's next poll take its first certificate.
   */
  approve(input: ApplicationSatelliteEnrollmentApproval): Promise<{ readonly install: string }>;
  deny(input: { readonly userCode: string; readonly deniedBy: { readonly id: string } }): Promise<void>;
}

export interface ApplicationSatelliteEnrollmentApproval {
  readonly userCode: string;
  readonly release: string;
  /** The install's values for the hub's scope keys, for example its workspace and store. */
  readonly scope: Readonly<Record<string, JsonValue>>;
  /** The operator the install acts for, and the role it holds. */
  readonly operator: { readonly id: string; readonly kind: string; readonly role: string };
  readonly labels?: Readonly<Record<string, string>>;
  /** IANA time zone of the install's site. */
  readonly timeZone: string;
  /** The approving principal; its trusted context bounds the scope. */
  readonly approvedBy: { readonly id: string; readonly trustedContext: Readonly<Record<string, JsonValue>> };
}

/** What the hub's satellite server binds: approvals for the named satellite. */
export interface ApplicationSatelliteEnrollmentsRuntime {
  approve(satellite: string, input: ApplicationSatelliteEnrollmentApproval): Promise<{ readonly install: string }>;
  deny(satellite: string, input: { readonly userCode: string; readonly deniedBy: { readonly id: string } }): Promise<void>;
}

export class ApplicationSatelliteEnrollmentsUnbound extends Error {
  readonly code = 'SATELLITE_ENROLLMENTS_UNBOUND';
  constructor(application: string, satellite: string) {
    super(`SATELLITE_ENROLLMENTS_UNBOUND: application ${application} has no satellite server running, so ${satellite}.enrollments can't decide a user code.`);
    this.name = 'ApplicationSatelliteEnrollmentsUnbound';
  }
}

const runtimes = new Map<string, ApplicationSatelliteEnrollmentsRuntime>();

/** Binds an application's enrollment runtime; returns the unbind. One binding per application. */
export function bindApplicationSatelliteEnrollments(application: string, runtime: ApplicationSatelliteEnrollmentsRuntime): () => void {
  if (runtimes.has(application)) throw new Error(`SATELLITE_ENROLLMENTS_BOUND: application ${application} already has a satellite server bound.`);
  runtimes.set(application, runtime);
  return () => {
    if (runtimes.get(application) === runtime) runtimes.delete(application);
  };
}

export function applicationSatelliteHandle(application: string, name: string): ApplicationSatelliteHandle {
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) throw new Error(`application.satellite(${JSON.stringify(name)}) needs a satellite name: lowercase letters, digits and dashes.`);
  const runtime = () => {
    const bound = runtimes.get(application);
    if (!bound) throw new ApplicationSatelliteEnrollmentsUnbound(application, name);
    return bound;
  };
  return Object.freeze({
    name,
    enrollments: Object.freeze({
      approve: (input: ApplicationSatelliteEnrollmentApproval) => runtime().approve(name, input),
      deny: (input: { readonly userCode: string; readonly deniedBy: { readonly id: string } }) => runtime().deny(name, input),
    }),
  });
}
