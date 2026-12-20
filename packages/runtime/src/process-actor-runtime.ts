/**
 * ProcessActorRuntime: the physical host beneath a logical actor-backed
 * capability (a coding-agent server, a browser, a sandbox). The logical actor
 * keeps identity, turn admission and receipts. This seam owns only warm
 * mechanics: start a process for one fenced actor epoch, reach it, run bounded
 * commands next to it, suspend it, and clean it up with exactly one owner.
 *
 * Fencing: every handle carries the actor key, epoch and fence it was issued
 * for. A newer epoch for the same key replaces the process and makes every
 * older handle stale. A host never admits turns, grants access or treats a
 * snapshot as proof that an effect happened.
 */

export interface ProcessActorIdentity {
  /** Logical actor definition, for example `product-builder.v1/harness`. */
  readonly id: string;
  /** Logical actor key. One process per id and key. */
  readonly key: string;
  /** Monotonic epoch chosen by the logical owner. A restart takes a new epoch. */
  readonly epoch: number;
  /** Opaque token for this epoch. Same epoch with another fence is a conflict. */
  readonly fence: string;
}

export interface ProcessTemplatePort {
  readonly protocol: 'http';
  /** Polled with the endpoint's sealed headers until it answers 2xx. */
  readonly readiness?: { readonly path: string; readonly timeoutMs?: number };
  /**
   * Endpoint credential the host generates for each epoch. The process reads
   * it from `environment`; callers only ever see it inside a SealedEndpoint.
   */
  readonly authentication?: { readonly kind: 'basic'; readonly username: string; readonly passwordEnvironment: string };
}

/**
 * What to run. `command`, `cwd` and `environment` values may use
 * `{{state}}` (the actor's retained state directory) and `{{port.<name>}}`
 * (the port the host bound for that name).
 */
export interface ProcessTemplate {
  readonly name: string;
  readonly command: readonly [string, ...string[]];
  readonly cwd?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly ports?: Readonly<Record<string, ProcessTemplatePort>>;
}

/** Structurally the runtime secret reader handle (`runtime.runtimeSecrets[name]`). */
export interface ProcessSecretSource {
  use<T>(callback: (value: string) => T | Promise<T>): Promise<T>;
}

export type ProcessSecretInjection =
  /** The gateway adds the header on the way out, so the process never holds the value. */
  | { readonly kind: 'egress-header'; readonly host: string; readonly header: string; readonly secret: ProcessSecretSource }
  /** Only the template's main process receives it; `exec` commands do not. */
  | { readonly kind: 'environment'; readonly name: string; readonly secret: ProcessSecretSource };

export type ProcessEgressPolicy =
  | { readonly kind: 'allow'; readonly hosts: readonly string[] }
  /** Explicitly unenforced. Only hosts without egress enforcement accept it. */
  | { readonly kind: 'unenforced'; readonly reason: 'development' };

export type ProcessSnapshotFidelity = 'memory' | 'rootfs' | 'volumes';

export interface ProcessSnapshotRef {
  readonly apiVersion: 'archimancy.processSnapshot/v1alpha1';
  readonly runtime: string;
  readonly actor: Pick<ProcessActorIdentity, 'id' | 'key' | 'epoch'>;
  readonly fidelity: ProcessSnapshotFidelity;
  readonly id: string;
}

export interface ProcessActorEnsureRequest {
  readonly actor: ProcessActorIdentity;
  readonly template: ProcessTemplate;
  readonly egress: ProcessEgressPolicy;
  readonly secrets?: readonly ProcessSecretInjection[];
  readonly restore?: ProcessSnapshotRef;
}

export interface ProcessHandle {
  readonly apiVersion: 'archimancy.processHandle/v1alpha1';
  readonly runtime: string;
  readonly actor: ProcessActorIdentity;
  readonly template: string;
  readonly startedAt: string;
}

/** A reachable endpoint whose credential never serializes. */
export interface SealedEndpoint {
  readonly origin: string;
  readonly headers: Readonly<Record<string, string>>;
  toJSON(): { readonly origin: string; readonly headers: '[sealed]' };
}

export interface ProcessExecRequest {
  readonly command: readonly [string, ...string[]];
  /** Relative to the actor's working directory unless absolute. */
  readonly cwd?: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ProcessExecResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessPhase = 'starting' | 'running' | 'suspended' | 'lost' | 'absent';

export interface ProcessActorRuntimeCapabilities {
  readonly isolation: 'none' | 'gvisor' | 'microvm';
  readonly snapshots: readonly ProcessSnapshotFidelity[];
  readonly egressEnforced: boolean;
  /** Secret injection kinds this host can honour. */
  readonly secretInjection: readonly ProcessSecretInjection['kind'][];
}

export interface ApplicationProcessActorRuntime {
  readonly provider: string;
  readonly kind: string;
  readonly capabilities: ProcessActorRuntimeCapabilities;
  ensure(request: ProcessActorEnsureRequest): Promise<ProcessHandle>;
  endpoint(handle: ProcessHandle, port: string): Promise<SealedEndpoint>;
  exec(handle: ProcessHandle, request: ProcessExecRequest): Promise<ProcessExecResult>;
  /** `none` stops the process and keeps its retained state for the next epoch. */
  suspend(handle: ProcessHandle, fidelity: ProcessSnapshotFidelity | 'none'): Promise<ProcessSnapshotRef | undefined>;
  /** `retain` keeps state for a later epoch; `destroy` removes it. Repeating is a no-op. */
  release(handle: ProcessHandle, disposition: 'retain' | 'destroy'): Promise<void>;
  /** Reports the key's current phase and epoch. Never throws for a stale handle. */
  observe(handle: ProcessHandle): Promise<{ readonly phase: ProcessPhase; readonly epoch: number }>;
  /** Stops every process this host started. Retained state stays. */
  close(): Promise<void>;
}

export type ProcessActorRuntimeErrorCode =
  | 'PROCESS_ACTOR_EPOCH_STALE'
  | 'PROCESS_ACTOR_FENCE_CONFLICT'
  | 'PROCESS_ACTOR_EPOCH_LOST'
  | 'PROCESS_ACTOR_HANDLE_STALE'
  | 'PROCESS_ACTOR_NOT_RUNNING'
  | 'PROCESS_ACTOR_START_FAILED'
  | 'PROCESS_ACTOR_PORT_UNKNOWN'
  | 'PROCESS_ACTOR_EGRESS_UNENFORCEABLE'
  | 'PROCESS_ACTOR_SECRET_UNSUPPORTED'
  | 'PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED'
  | 'PROCESS_ACTOR_TEMPLATE_INVALID'
  | 'PROCESS_ACTOR_CLOSED';

export class ProcessActorRuntimeError extends Error {
  constructor(readonly code: ProcessActorRuntimeErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ProcessActorRuntimeError';
  }
}

export function isProcessActorRuntimeError(value: unknown, code?: ProcessActorRuntimeErrorCode): value is ProcessActorRuntimeError {
  return value instanceof ProcessActorRuntimeError && (code === undefined || value.code === code);
}

export function isApplicationProcessActorRuntime(value: unknown): value is ApplicationProcessActorRuntime {
  if (!value || typeof value !== 'object') return false;
  return typeof Reflect.get(value, 'provider') === 'string'
    && typeof Reflect.get(value, 'kind') === 'string'
    && Boolean(Reflect.get(value, 'capabilities'))
    && ['ensure', 'endpoint', 'exec', 'suspend', 'release', 'observe', 'close']
      .every((member) => typeof Reflect.get(value, member) === 'function');
}

export function validateProcessActorIdentity(actor: ProcessActorIdentity): void {
  if (!actor.id || !actor.key || !actor.fence) {
    throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'Process actor identity needs an id, key and fence.');
  }
  if (!Number.isSafeInteger(actor.epoch) || actor.epoch < 1) {
    throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'Process actor epoch must be a positive integer.');
  }
}

export function sealProcessEndpoint(origin: string, headers: Readonly<Record<string, string>>): SealedEndpoint {
  const sealed = Object.freeze({ ...headers });
  return Object.freeze({
    origin,
    headers: sealed,
    toJSON: () => Object.freeze({ origin, headers: '[sealed]' as const }),
    [Symbol.for('nodejs.util.inspect.custom')]: () => `SealedEndpoint(${origin})`,
  });
}

/** Expands `{{state}}` and `{{port.<name>}}`; any other placeholder is an error. */
export function expandProcessTemplateValue(
  value: string,
  values: { readonly state: string; readonly ports: Readonly<Record<string, number>> },
): string {
  return value.replace(/\{\{([^}]+)\}\}/gu, (_match, name: string) => {
    if (name === 'state') return values.state;
    const port = /^port\.([a-z][a-z0-9-]*)$/u.exec(name)?.[1];
    const bound = port === undefined ? undefined : values.ports[port];
    if (bound === undefined) throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', `Unknown template placeholder {{${name}}}.`);
    return String(bound);
  });
}
