import type { ApplicationActorReference } from '@archimancy/archimancy/actor-runtime';
import type {
  ApplicationProcessActorRuntime,
  ProcessActorIdentity,
  ProcessEgressPolicy,
} from '@archimancy/runtime/process-actor-runtime';

export type BrowserProtocol = 'cdp' | 'webdriver-bidi' | 'webdriver-classic';
export type BrowserRenderMode = 'dom' | 'layout';

export interface BrowserEgressRequest {
  readonly url: string;
  readonly method: string;
}

export interface BrowserEgressDestination {
  readonly hostname: string;
  readonly port: number;
}

export interface BrowserEgressGrant {
  /** Current revision of the service-owned destination policy. */
  readonly policy: string;
  readonly expiresAt: number;
  /** Exact destinations for the external gateway. Wildcards are unsupported. */
  readonly destinations: readonly BrowserEgressDestination[];
  /** Used by gateways that can evaluate an individual HTTP request. */
  authorize(request: BrowserEgressRequest): boolean | Promise<boolean>;
}

export interface BrowserEgressLease {
  /** The engine receives only this address. The gateway owns destination admission. */
  readonly proxy?: string;
  readonly processPolicy: ProcessEgressPolicy;
  close(): Promise<void>;
}

export interface BrowserEgressProvider {
  readonly scope: 'development' | 'isolated';
  /** Calls the current grant on every request, including when a process remains idle between leases. */
  readonly checksEachRequest?: true;
  open(input: { readonly actor: ProcessActorIdentity; readonly grant: BrowserEgressGrant }): Promise<BrowserEgressLease>;
}

export interface BrowserEngineDescriptor {
  readonly kind: string;
  readonly version: string;
  readonly artifactDigest: `sha256:${string}`;
  readonly protocols: readonly BrowserProtocol[];
  readonly modes: readonly BrowserRenderMode[];
  readonly originProfileCheckpoint?: boolean;
}

export interface BrowserEngineProvider {
  readonly descriptor: BrowserEngineDescriptor;
  open(input: {
    readonly runtime: ApplicationProcessActorRuntime;
    readonly actor: ProcessActorIdentity;
    readonly egress: BrowserEgressLease;
    readonly protocol: BrowserProtocol;
    readonly mode: BrowserRenderMode;
    readonly scripts: 'none' | 'automation';
    readonly expiresAt: number;
    readonly profile?: { readonly origin: string; readonly state?: Uint8Array; readonly keepContext?: true };
  }): Promise<BrowserEngineConnection>;
}

export interface BrowserEngineConnection {
  /**
   * The User-Agent the running engine presents as shipped, read from the engine itself. An application that calls
   * an endpoint it found during the visit presents this same identity instead of writing its own string.
   */
  readonly defaultUserAgent?: string;
  /** Materializes only a service-owned protocol gateway lease. */
  useEndpoint<T>(use: (address: string) => T | Promise<T>): Promise<T>;
  /** Internal provider transfer. State must be limited to the selected origin. */
  captureProfile?(): Promise<Uint8Array>;
  /** Closes this protocol lease while preserving the provider's exact in-memory context. */
  park?(): Promise<ParkedBrowserContext>;
  close(): Promise<void>;
}

export interface ParkedBrowserContext {
  /** Reconnects only to the same process and context. */
  reopen(expiresAt: number): Promise<BrowserEngineConnection>;
  close(): Promise<void>;
}

export interface BrowserProtocolLeaseReference {
  readonly actor: ApplicationActorReference;
  readonly epoch: number;
  readonly protocol: BrowserProtocol;
  readonly engine: BrowserEngineDescriptor;
  readonly expiresAt: number;
  /** The engine's shipped User-Agent, when the engine reports one (see `BrowserEngineConnection.defaultUserAgent`). */
  readonly defaultUserAgent?: string;
}

export interface BrowserProtocolLease extends Pick<BrowserEngineConnection, 'useEndpoint' | 'close'> {
  readonly reference: BrowserProtocolLeaseReference;
  checkpoint?(): Promise<void>;
}

export interface BrowserClientAdapter<TClient> {
  using<TResult>(lease: BrowserProtocolLease, run: (client: TClient) => TResult | Promise<TResult>): Promise<TResult>;
}

/** A compatibility refusal during engine startup, before the engine reaches a destination. */
export class BrowserEngineUnavailable extends Error {
  constructor(readonly engine: string) {
    super(`Browser engine ${engine} cannot start the requested profile.`);
    this.name = 'BrowserEngineUnavailable';
  }
}
