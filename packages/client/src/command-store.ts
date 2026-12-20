import { invokeApplicationClientObserver } from './error-normalization.js';
import type { ApplicationCommandDatabaseRefusal, ApplicationCommandFailure, ApplicationCommandProgress, ApplicationCommandTransport } from './protocol.js';

export interface ApplicationCommandState<TOutput = unknown> extends Omit<ApplicationCommandProgress, 'output'> {
  readonly output?: TOutput;
  readonly phase: 'submitting' | 'pending' | 'succeeded' | 'rejected' | 'failed' | 'unknown' | 'error';
  readonly error?: Error;
  readonly revision: number;
}

export const applicationCommandIdentityVersion = 'archimancy.applicationCommandIdentity/v1alpha1';

/** Serializable identity for resolving one already-submitted application command. */
export interface ApplicationCommandIdentity {
  readonly apiVersion: typeof applicationCommandIdentityVersion;
  readonly command: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
}

const applicationCommandHandleBrand: unique symbol = Symbol('archimancy.applicationCommandHandle');
const applicationCommandHandles = new WeakSet<object>();
const applicationCommandClientBrand = Symbol.for('@archimancy/client/ApplicationCommandClient');

export interface ApplicationCommandHandle<TOutput = unknown> {
  readonly [applicationCommandHandleBrand]: true;
  readonly commandId: string;
  readonly idempotencyKey: string;
  getSnapshot(): ApplicationCommandState<TOutput>;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  dispose(): void;
}

export class ApplicationCommandRejectedError extends Error {
  readonly code = 'ARCHIMANCY_COMMAND_REJECTED';
  constructor(
    readonly command: string,
    readonly commandId: string,
    readonly rejection: { readonly name: string; readonly payload: unknown },
  ) {
    super(`Application command ${command} was rejected with ${rejection.name}.`);
    this.name = 'ApplicationCommandRejectedError';
  }
}

export class ApplicationCommandFailedError extends Error {
  readonly code = 'ARCHIMANCY_COMMAND_FAILED';
  constructor(
    readonly command: string,
    readonly commandId: string,
    readonly failure: ApplicationCommandFailure,
  ) {
    super(failure.code === 'authorization_denied'
      ? `Application command ${command} was denied when its durable authorization was revalidated.`
      : failure.code === 'database_refused'
        ? `Application command ${command} ${databaseRefusalDescription(failure.refusal)}.`
        : `Application command ${command} failed after exhausting bounded processing attempts.`);
    this.name = 'ApplicationCommandFailedError';
  }
}

function databaseRefusalDescription(refusal: ApplicationCommandDatabaseRefusal): string {
  const target = [
    refusal.constraint ? `constraint ${refusal.constraint}` : undefined,
    refusal.table ? `table ${refusal.table}` : undefined,
    refusal.column ? `column ${refusal.column}` : undefined,
  ].filter((part): part is string => part !== undefined).join(', ');
  return `was refused by the database: ${refusal.reason}${target ? ` on ${target}` : ''}`;
}

export interface ApplicationCommandClientOptions {
  readonly poll?: { readonly initialMs?: number; readonly maxMs?: number; readonly factor?: number };
  readonly id?: () => string;
}

export interface ApplicationClientRandomSource {
  randomUUID?(): string;
  getRandomValues<T extends ArrayBufferView>(value: T): T;
}

/**
 * Creates a browser-safe UUID without requiring a secure HTTP origin.
 *
 * `crypto.randomUUID()` is secure-context-only in browsers, while
 * `crypto.getRandomValues()` remains available on local cluster HTTP origins.
 * Command identity is therefore generated from the latter when necessary
 * without weakening entropy or burdening application code with environment
 * checks.
 */
export function createApplicationClientId(
  source: ApplicationClientRandomSource = globalThis.crypto,
): string {
  try {
    const value = source.randomUUID?.();
    if (value) return value;
  } catch {
    // A browser may expose randomUUID while rejecting it on an insecure origin.
  }
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] ?? 0) & 0x0f | 0x40;
  bytes[8] = (bytes[8] ?? 0) & 0x3f | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0'));
  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10).join(''),
  ].join('-');
}

interface CommandEntry<TOutput = unknown> {
  readonly command: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly listeners: Set<() => void>;
  state: ApplicationCommandState<TOutput>;
  timer: ReturnType<typeof setTimeout> | undefined;
  controller: AbortController | undefined;
  attempt: number;
  retired: boolean;
}

/** Browser-safe command submission and durable-result observation without conflating later workflow/reconciliation state. */
export class ApplicationCommandClient {
  readonly #entries = new Map<string, CommandEntry>();
  readonly #handles = new Map<string, ApplicationCommandHandle>();
  readonly #poll: { readonly initialMs: number; readonly maxMs: number; readonly factor: number };
  readonly #id: () => string;

  constructor(readonly transport: ApplicationCommandTransport, options: ApplicationCommandClientOptions = {}) {
    Object.defineProperty(this, applicationCommandClientBrand, { value: true });
    this.#poll = { initialMs: options.poll?.initialMs ?? 250, maxMs: options.poll?.maxMs ?? 5_000, factor: options.poll?.factor ?? 1.75 };
    this.#id = options.id ?? createApplicationClientId;
    if (this.#poll.initialMs < 10 || this.#poll.maxMs < this.#poll.initialMs || this.#poll.factor < 1) throw new Error('ApplicationCommandClient polling bounds are invalid.');
  }

  async submit<TInput, TOutput = unknown>(command: string, input: TInput, options: { readonly commandId?: string; readonly idempotencyKey?: string; readonly expectedRevision?: string; readonly signal?: AbortSignal } = {}): Promise<ApplicationCommandHandle<TOutput>> {
    return this.#dispatch<TInput, TOutput>(command, input, options, false);
  }

  async #dispatch<TInput, TOutput>(
    command: string,
    input: TInput,
    options: { readonly commandId?: string; readonly idempotencyKey?: string; readonly expectedRevision?: string; readonly waitMs?: number; readonly signal?: AbortSignal },
    preferExecute: boolean,
  ): Promise<ApplicationCommandHandle<TOutput>> {
    const commandId = options.commandId ?? this.#id();
    const idempotencyKey = options.idempotencyKey ?? commandId;
    if (this.#entries.has(commandId)) throw new Error(`Application command ${commandId} is already tracked by this client.`);
    const entry: CommandEntry<TOutput> = { command, commandId, idempotencyKey, listeners: new Set(), state: pendingState<TOutput>(command, commandId), timer: undefined, controller: undefined, attempt: 0, retired: false };
    this.#entries.set(commandId, entry);
    const handle = this.#handle(entry);
    this.#handles.set(commandId, handle);
    try {
      const execute = preferExecute ? this.transport.execute : undefined;
      const progress = execute
        ? await execute.call(this.transport, command, input, {
            commandId,
            idempotencyKey,
            ...(options.expectedRevision ? { expectedRevision: options.expectedRevision } : {}),
            ...(options.waitMs !== undefined ? { waitMs: options.waitMs } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          })
        : await this.transport.submit(command, input, {
            commandId,
            idempotencyKey,
            ...(options.expectedRevision ? { expectedRevision: options.expectedRevision } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          });
      this.#apply(entry, progress);
      if (requiresProgressPolling(entry.state)) this.#schedule(entry);
    } catch (error) {
      entry.state = { ...entry.state, phase: 'unknown', transport: 'failed', durableResult: 'unknown', error: error instanceof Error ? error : new Error(String(error)), revision: entry.state.revision + 1 };
      this.#notify(entry);
    }
    return handle;
  }

  /** Resolves the client-owned handle for an already-submitted command without submitting it again. */
  rehydrate<TOutput = unknown>(identity: ApplicationCommandIdentity): ApplicationCommandHandle<TOutput> {
    const normalized = normalizeApplicationCommandIdentity(identity);
    const existing = this.#entries.get(normalized.commandId);
    if (existing) {
      if (existing.command !== normalized.command || existing.idempotencyKey !== normalized.idempotencyKey) {
        throw new Error(`Application command ${normalized.commandId} is already tracked with another identity.`);
      }
      const handle = this.#handles.get(normalized.commandId);
      if (!handle) throw new Error(`Application command ${normalized.commandId} has no retained client handle.`);
      // typecast: the cache erases output generics; command/idempotency identity is checked above, then the caller's output type is restored without claiming runtime payload validation.
      return handle as ApplicationCommandHandle<TOutput>;
    }
    const entry: CommandEntry<TOutput> = {
      command: normalized.command,
      commandId: normalized.commandId,
      idempotencyKey: normalized.idempotencyKey,
      listeners: new Set(),
      state: rehydratedState<TOutput>(normalized.command, normalized.commandId),
      timer: undefined,
      controller: undefined,
      attempt: 0,
      retired: false,
    };
    this.#entries.set(normalized.commandId, entry);
    const handle = this.#handle(entry);
    this.#handles.set(normalized.commandId, handle);
    return handle;
  }

  async execute<TInput, TOutput = unknown>(
    command: string,
    input: TInput,
    options: { readonly commandId?: string; readonly idempotencyKey?: string; readonly expectedRevision?: string; readonly waitMs?: number; readonly signal?: AbortSignal } = {},
  ): Promise<TOutput> {
    const handle = await this.#dispatch<TInput, TOutput>(command, input, options, true);
    try {
      return await waitForApplicationCommand(handle, options.signal);
    } finally {
      handle.dispose();
    }
  }

  #handle<TOutput>(entry: CommandEntry<TOutput>): ApplicationCommandHandle<TOutput> {
    let disposed = false;
    const handle: ApplicationCommandHandle<TOutput> = {
      [applicationCommandHandleBrand]: true,
      commandId: entry.commandId,
      idempotencyKey: entry.idempotencyKey,
      getSnapshot: () => entry.state,
      subscribe: (listener) => { entry.listeners.add(listener); return () => entry.listeners.delete(listener); },
      refresh: () => this.#refresh(entry),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.#dispose(entry, handle);
      },
    };
    const immutableHandle = Object.freeze(handle);
    applicationCommandHandles.add(immutableHandle);
    return immutableHandle;
  }

  async #refresh(entry: CommandEntry): Promise<void> {
    if (!this.#owns(entry)) return;
    const cursor = entry.state.progressCursor;
    if (entry.controller) return;
    if (!cursor && !this.transport.reconcile) return;
    const controller = new AbortController();
    entry.controller = controller;
    try {
      if (cursor) {
        const progress = await this.transport.progress(entry.command, cursor, { signal: controller.signal });
        if (!this.#owns(entry)) return;
        this.#apply(entry, progress);
      } else {
        const reconcile = this.transport.reconcile;
        if (!reconcile) return;
        const progress = await reconcile.call(this.transport, entry.command, {
          commandId: entry.commandId,
          idempotencyKey: entry.idempotencyKey,
        }, { signal: controller.signal });
        if (!this.#owns(entry)) return;
        this.#apply(entry, progress);
      }
    } catch (error) {
      if (!controller.signal.aborted && this.#owns(entry)) {
        entry.state = { ...entry.state, phase: 'unknown', durableResult: 'unknown', error: error instanceof Error ? error : new Error(String(error)), revision: entry.state.revision + 1 };
        this.#notify(entry);
      }
    } finally {
      entry.controller = undefined;
    }
    if (this.#owns(entry) && requiresProgressPolling(entry.state)) this.#schedule(entry);
  }

  #apply(entry: CommandEntry, progress: ApplicationCommandProgress): void {
    if (progress.command !== entry.command || progress.commandId !== entry.commandId) throw new Error('Application command progress identity does not match the tracked command.');
    const phase = progress.durableResult === 'succeeded' ? 'succeeded' : progress.durableResult === 'rejected' ? 'rejected' : progress.durableResult === 'failed' ? 'failed' : progress.durableResult === 'pending' ? 'pending' : 'unknown';
    entry.state = { ...progress, phase, revision: entry.state.revision + 1 };
    entry.attempt = phase === 'pending' ? entry.attempt : 0;
    this.#notify(entry);
  }

  #schedule(entry: CommandEntry, delay?: number): void {
    if (entry.timer || !this.#owns(entry)) return;
    const next = delay ?? Math.min(this.#poll.maxMs, this.#poll.initialMs * this.#poll.factor ** entry.attempt++);
    entry.timer = setTimeout(() => { entry.timer = undefined; void this.#refresh(entry); }, next);
  }

  #dispose(entry: CommandEntry, handle: ApplicationCommandHandle): void {
    applicationCommandHandles.delete(handle);
    if (this.#entries.get(entry.commandId) !== entry || this.#handles.get(entry.commandId) !== handle) return;
    entry.retired = true;
    entry.controller?.abort();
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.listeners.clear();
    this.#entries.delete(entry.commandId);
    this.#handles.delete(entry.commandId);
  }

  #owns(entry: CommandEntry): boolean {
    return !entry.retired && this.#entries.get(entry.commandId) === entry;
  }

  #notify(entry: CommandEntry): void { for (const listener of entry.listeners) invokeApplicationClientObserver(listener); }
}

/** Extracts the immutable JSON-safe identity of one public command handle. */
export function applicationCommandIdentity(handle: ApplicationCommandHandle): ApplicationCommandIdentity {
  if (!isApplicationCommandHandle(handle)) {
    throw new TypeError('Application command identity requires a client-owned handle.');
  }
  return normalizeApplicationCommandIdentity({
    apiVersion: applicationCommandIdentityVersion,
    command: handle.getSnapshot().command,
    commandId: handle.commandId,
    idempotencyKey: handle.idempotencyKey,
  });
}

/** Returns whether a command handle was created by this client package instance. */
export function isApplicationCommandHandle(value: unknown): value is ApplicationCommandHandle {
  return typeof value === 'object' && value !== null && applicationCommandHandles.has(value);
}

/**
 * Recognizes a command client across duplicated package installations.
 * The shared brand and public methods identify the supported facade. This is
 * not an authorization check or proof of package provenance.
 */
export function isApplicationCommandClient(value: unknown): value is ApplicationCommandClient {
  if (typeof value !== 'object' || value === null || Reflect.get(value, applicationCommandClientBrand) !== true) return false;
  const transport: unknown = Reflect.get(value, 'transport');
  return typeof Reflect.get(value, 'submit') === 'function'
    && typeof Reflect.get(value, 'rehydrate') === 'function'
    && typeof transport === 'object'
    && transport !== null
    && typeof Reflect.get(transport, 'submit') === 'function'
    && typeof Reflect.get(transport, 'progress') === 'function';
}

export function waitForApplicationCommand<TOutput>(handle: ApplicationCommandHandle<TOutput>, signal?: AbortSignal): Promise<TOutput> {
  return new Promise<TOutput>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const finish = () => {
      const state = handle.getSnapshot();
      if (state.durableResult === 'succeeded') {
        unsubscribe();
        signal?.removeEventListener('abort', aborted);
        // typecast: the command protocol associates a succeeded durable result with this handle's declared output type.
        resolve(state.output as TOutput);
        return true;
      }
      if (state.durableResult === 'rejected') {
        unsubscribe();
        signal?.removeEventListener('abort', aborted);
        reject(new ApplicationCommandRejectedError(state.command, state.commandId, state.rejection ?? { name: 'unknown', payload: null }));
        return true;
      }
      if (state.durableResult === 'failed') {
        unsubscribe();
        signal?.removeEventListener('abort', aborted);
        reject(new ApplicationCommandFailedError(state.command, state.commandId, state.failure ?? { code: 'processing_failed' }));
        return true;
      }
      if (state.transport === 'failed' && state.error) {
        unsubscribe();
        signal?.removeEventListener('abort', aborted);
        reject(state.error);
        return true;
      }
      if (state.phase === 'error' && state.error) {
        unsubscribe();
        signal?.removeEventListener('abort', aborted);
        reject(state.error);
        return true;
      }
      return false;
    };
    const aborted = () => {
      unsubscribe();
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Application command wait was aborted.'));
    };
    if (signal?.aborted) {
      aborted();
      return;
    }
    unsubscribe = handle.subscribe(() => { finish(); });
    signal?.addEventListener('abort', aborted, { once: true });
    finish();
  });
}

function pendingState<TOutput>(command: string, commandId: string): ApplicationCommandState<TOutput> {
  return { protocol: 'archimancy.command/v1alpha1', command, commandId, correlationId: commandId, phase: 'submitting', transport: 'submitting', durableResult: 'unknown', workflow: 'notStarted', reconciliation: 'notObserved', revision: 0 };
}

function rehydratedState<TOutput>(command: string, commandId: string): ApplicationCommandState<TOutput> {
  return { protocol: 'archimancy.command/v1alpha1', command, commandId, correlationId: commandId, phase: 'unknown', transport: 'failed', durableResult: 'unknown', workflow: 'notStarted', reconciliation: 'notObserved', revision: 0 };
}

function normalizeApplicationCommandIdentity(identity: ApplicationCommandIdentity): ApplicationCommandIdentity {
  if (!identity || typeof identity !== 'object' || identity.apiVersion !== applicationCommandIdentityVersion) {
    throw new TypeError('Application command identity has an unsupported version.');
  }
  const command = requireIdentityText(identity.command, 'command');
  const commandId = requireIdentityText(identity.commandId, 'command ID');
  const idempotencyKey = requireIdentityText(identity.idempotencyKey, 'idempotency key');
  return Object.freeze({ apiVersion: applicationCommandIdentityVersion, command, commandId, idempotencyKey });
}

function requireIdentityText(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Application command identity ${label} must be a non-empty string.`);
  return value;
}

function requiresProgressPolling(state: Pick<ApplicationCommandState, 'durableResult' | 'reconciliation'>): boolean {
  return state.durableResult === 'pending'
    || state.durableResult === 'unknown'
    || state.reconciliation === 'progressing';
}
