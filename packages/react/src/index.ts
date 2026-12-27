import type { ApplicationCommandHandle, ApplicationCommandState, ApplicationMutationHookOptions, ApplicationMutationState, ApplicationOperationArguments, ApplicationOperationContract, ApplicationOperationRuntime, ApplicationQueryExternalStore, ApplicationQueryOperationState, ApplicationQuerySnapshot, ApplicationQueryState, ApplicationQuerySubscriptionOptions, ApplicationQuerySuspenseResult } from '@archimancy/client';
import { ApplicationCommandClient, ApplicationQueryClient, applicationQueryWireIdentifier, createHttpApplicationCommandTransport, createHttpApplicationQueryTransport, createHttpApplicationRuntimeTransport, defaultApplicationBrowserBaseUrl, installApplicationMutationHook, installApplicationOperationRuntime, installApplicationQueryHook, queryInputKey, resolveApplicationQueryClient, waitForApplicationCommand } from '@archimancy/client';
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

const ApplicationQueryClientContext = createContext<ApplicationQueryClient | undefined>(undefined);
const ApplicationRuntimeClientContext = createContext<ApplicationOperationRuntime | undefined>(undefined);
const ApplicationCommandClientContext = createContext<ApplicationCommandClient | undefined>(undefined);

export interface ApplicationQueryClientProviderProps {
  readonly client: ApplicationQueryClient;
  readonly children?: ReactNode;
}

/** Supplies one browser-safe query client without coupling components to a router. */
export function ApplicationQueryClientProvider(props: ApplicationQueryClientProviderProps): ReactNode {
  return createElement(ApplicationQueryClientContext.Provider, { value: props.client }, props.children);
}

export function useApplicationQueryClient(): ApplicationQueryClient {
  const client = useContext(ApplicationQueryClientContext);
  if (!client) throw new Error('useApplicationQueryClient requires an ApplicationQueryClientProvider.');
  return client;
}

export interface ApplicationQueryHydrationBoundaryProps {
  readonly snapshots: readonly ApplicationQuerySnapshot[];
  readonly children?: ReactNode;
}

/** Hydrates loader snapshots once before descendants subscribe to their query stores. */
export function ApplicationQueryHydrationBoundary(props: ApplicationQueryHydrationBoundaryProps): ReactNode {
  const client = useApplicationQueryClient();
  const [initialSnapshots] = useState(() => {
    client.hydrate(props.snapshots);
    return props.snapshots;
  });
  useEffect(() => {
    if (props.snapshots !== initialSnapshots) client.hydrate(props.snapshots);
  }, [client, initialSnapshots, props.snapshots]);
  return props.children;
}

function querySubscriptionOptions(
  live: boolean | undefined,
  staleTimeMs: number | undefined,
): ApplicationQuerySubscriptionOptions | undefined {
  if (live === undefined && staleTimeMs === undefined) return undefined;
  return {
    ...(live !== undefined ? { live } : {}),
    ...(staleTimeMs !== undefined ? { staleTimeMs } : {}),
  };
}

/** Reads a cached immutable query snapshot and starts or resumes delivery when React subscribes. */
export function useApplicationQuery<TInput, TValue>(
  query: string,
  input: TInput,
  options?: ApplicationQuerySubscriptionOptions,
): ApplicationQueryState<TValue> {
  const client = useApplicationQueryClient();
  const canonical = useCanonicalQueryInput(input);
  const live = options?.live;
  const staleTimeMs = options?.staleTimeMs;
  const store = useMemo<ApplicationQueryExternalStore<TValue>>(
    () => client.query<TInput, TValue>(query, canonical.input, querySubscriptionOptions(live, staleTimeMs)),
    [canonical, client, live, query, staleTimeMs],
  );
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useApplicationQueryOperation<TInput, TValue>(
  operation: ApplicationOperationContract,
  input: TInput,
  options?: ApplicationQuerySubscriptionOptions,
): ApplicationQueryOperationState<TValue> {
  const client = useApplicationQueryClient();
  const canonical = useCanonicalQueryInput(input);
  const wireId = applicationQueryWireIdentifier(operation);
  const live = options?.live;
  const staleTimeMs = options?.staleTimeMs;
  const store = useMemo<ApplicationQueryExternalStore<TValue>>(
    () => client.query<TInput, TValue>(wireId, canonical.input, querySubscriptionOptions(live, staleTimeMs)),
    [canonical, client, live, staleTimeMs, wireId],
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return {
    phase: state.phase,
    data: state.value,
    error: state.error,
    updatesError: state.updatesError,
    stale: state.stale,
    revision: state.revision,
    refresh: store.refresh,
  };
}

export function useApplicationSuspenseQueryOperation<TInput, TValue>(
  operation: ApplicationOperationContract,
  input: TInput,
  options?: ApplicationQuerySubscriptionOptions,
): ApplicationQuerySuspenseResult<TValue> {
  const client = useApplicationQueryClient();
  const canonical = useCanonicalQueryInput(input);
  const wireId = applicationQueryWireIdentifier(operation);
  const live = options?.live;
  const staleTimeMs = options?.staleTimeMs;
  const store = useMemo<ApplicationQueryExternalStore<TValue>>(
    () => client.query<TInput, TValue>(wireId, canonical.input, querySubscriptionOptions(live, staleTimeMs)),
    [canonical, client, live, staleTimeMs, wireId],
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (state.error) throw state.error;
  if (state.value === undefined || state.phase === 'idle' || state.phase === 'loading') throw store.refresh();
  return { data: state.value, stale: state.stale, revision: state.revision, refresh: store.refresh };
}

function useCanonicalQueryInput<TInput>(input: TInput): { readonly key: string; readonly input: TInput } {
  const key = queryInputKey(input);
  const canonical = useRef({ key, input });
  if (canonical.current.key !== key) canonical.current = { key, input };
  return canonical.current;
}

function useApplicationQueryOperationAdapter<TInput, TValue>(
  operation: ApplicationOperationContract,
  input: TInput,
  suspense: boolean,
  options?: ApplicationQuerySubscriptionOptions,
): ApplicationQueryOperationState<TValue> | ApplicationQuerySuspenseResult<TValue> {
  const client = useApplicationQueryClient();
  const canonical = useCanonicalQueryInput(input);
  const wireId = applicationQueryWireIdentifier(operation);
  const live = options?.live;
  const staleTimeMs = options?.staleTimeMs;
  const store = useMemo<ApplicationQueryExternalStore<TValue>>(
    () => client.query<TInput, TValue>(wireId, canonical.input, querySubscriptionOptions(live, staleTimeMs)),
    [canonical, client, live, staleTimeMs, wireId],
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (suspense) {
    if (state.error) throw state.error;
    if (state.value === undefined || state.phase === 'idle' || state.phase === 'loading') throw store.refresh();
    return { data: state.value, stale: state.stale, revision: state.revision, refresh: store.refresh };
  }
  return {
    phase: state.phase,
    data: state.value,
    error: state.error,
    updatesError: state.updatesError,
    stale: state.stale,
    revision: state.revision,
    refresh: store.refresh,
  };
}

export interface ApplicationCommandClientProviderProps {
  readonly client: ApplicationCommandClient;
  readonly children?: ReactNode;
}

export interface ArchimancyProviderProps {
  readonly children?: ReactNode;
  readonly baseUrl?: string;
  /** Default stale time in milliseconds for the provider-managed query client (defaults to 5_000 ms to avoid immediate post-SSR double-fetches). */
  readonly staleTimeMs?: number;
  readonly dehydrated?: readonly ApplicationQuerySnapshot[];
  readonly queryClient?: ApplicationQueryClient;
  readonly commandClient?: ApplicationCommandClient;
}

/**
 * Installs same-origin browser query and command clients for generated model facades.
 * The provider is router-independent and can be used by any React application.
 */
export function ArchimancyProvider(props: ArchimancyProviderProps): ReactNode {
  const baseUrl = props.baseUrl ?? defaultApplicationBrowserBaseUrl();
  const staleTimeMs = props.staleTimeMs ?? 5_000;
  const clients = useMemo(() => {
    const queryClient = props.queryClient
      ?? resolveApplicationQueryClient()
      ?? new ApplicationQueryClient(createHttpApplicationQueryTransport({ baseUrl }), { staleTimeMs });
    return {
      queryClient,
      commandClient: props.commandClient ?? new ApplicationCommandClient(createHttpApplicationCommandTransport({ baseUrl })),
      runtimeClient: createHttpApplicationRuntimeTransport({ baseUrl }),
    };
  }, [baseUrl, props.commandClient, props.queryClient, staleTimeMs]);
  const hydration = useRef<{ readonly queryClient: ApplicationQueryClient; readonly snapshots: readonly ApplicationQuerySnapshot[] } | undefined>(undefined);
  if (props.dehydrated && (hydration.current?.queryClient !== clients.queryClient || hydration.current.snapshots !== props.dehydrated)) {
    clients.queryClient.hydrate(props.dehydrated);
    hydration.current = { queryClient: clients.queryClient, snapshots: props.dehydrated };
  }
  useEffect(() => installApplicationOperationRuntime({
    executeWithOptions(operation, input, options) {
      if (operation.transport === 'command') return clients.commandClient.execute(operation.id, input, options);
      if (operation.transport === 'runtime' && options.expectedRevision === undefined) return clients.runtimeClient.execute(operation, input, options);
      throw new Error('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    },
    execute(operation, input, options) {
      if (operation.transport === 'command') return clients.commandClient.execute(operation.id, input);
      if (operation.transport === 'runtime') return clients.runtimeClient.execute(operation, input, options);
      throw new Error(`Direct browser operation ${operation.id} uses unsupported ${operation.transport} mutation transport.`);
    },
    async snapshotQuery<TInput, TValue>(operation: ApplicationOperationContract, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
      if (operation.transport !== 'query') {
        throw new Error(`Direct browser preload ${operation.id} uses unsupported ${operation.transport} transport.`);
      }
      const snapshot = await clients.queryClient.transport.snapshot<TInput, TValue>(applicationQueryWireIdentifier(operation), input);
      clients.queryClient.hydrate([snapshot]);
      return snapshot;
    },
  }), [clients]);
  return createElement(
    ApplicationQueryClientProvider,
    { client: clients.queryClient },
    createElement(ApplicationCommandClientProvider, { client: clients.commandClient },
      createElement(ApplicationRuntimeClientContext.Provider, { value: clients.runtimeClient }, props.children)),
  );
}

export function ApplicationCommandClientProvider(props: ApplicationCommandClientProviderProps): ReactNode {
  return createElement(ApplicationCommandClientContext.Provider, { value: props.client }, props.children);
}

export function useApplicationCommandClient(): ApplicationCommandClient {
  const client = useContext(ApplicationCommandClientContext);
  if (!client) throw new Error('useApplicationCommandClient requires an ApplicationCommandClientProvider.');
  return client;
}

/** Observes one submitted command while preserving each backend progress dimension verbatim. */
export function useApplicationCommand<TOutput>(handle: ApplicationCommandHandle<TOutput>): ApplicationCommandState<TOutput> {
  return useSyncExternalStore(handle.subscribe, handle.getSnapshot, handle.getSnapshot);
}

export type ApplicationMutationObservation<TOutput = unknown> =
  | { readonly state: 'notDeclared' }
  | { readonly state: 'pending'; readonly identity?: unknown }
  | { readonly state: 'matched'; readonly snapshot?: TOutput }
  | { readonly state: 'failed'; readonly error: Error };

export type ApplicationMutation<TInput, TOutput> = ApplicationMutationState<TInput, TOutput>;
export type ApplicationMutationOptions<TInput> = ApplicationMutationHookOptions<TInput>;

/** Returns an awaitable callable while preserving transport and durable-result state independently. */
export function useApplicationMutation<TInput, TOutput>(
  command: string,
  options: ApplicationMutationOptions<TInput> = {},
): ApplicationMutation<TInput, TOutput> {
  return useApplicationMutationAdapter<TInput, TOutput>(command, undefined, options);
}

/** Runtime HTTP acknowledgement does not establish a downstream durable outcome. */
export function useApplicationRuntimeMutation<TInput, TOutput>(
  operation: ApplicationOperationContract,
  options: ApplicationMutationOptions<TInput> = {},
): ApplicationMutation<TInput, TOutput> {
  if (operation.transport !== 'runtime') throw new Error('Runtime mutation requires a runtime operation.');
  return useApplicationMutationAdapter<TInput, TOutput>(operation.id, operation, options);
}

/** One hook sequence for both transports; selection happens only inside event callbacks. */
function useApplicationMutationAdapter<TInput, TOutput>(
  command: string,
  operation: ApplicationOperationContract | undefined,
  options: ApplicationMutationOptions<TInput> = {},
): ApplicationMutation<TInput, TOutput> {
  const commandClient = useContext(ApplicationCommandClientContext);
  const runtimeClient = useContext(ApplicationRuntimeClientContext);
  const runtime = operation !== undefined;
  const client = runtime ? runtimeClient : commandClient;
  const binding = useMemo(() => ({
    client, command, runtime, active: true, generation: 0,
    // typecast: the local binding starts without an observed command handle.
    handle: undefined as ApplicationCommandHandle<TOutput> | undefined,
    // typecast: a controller is allocated only after a command handle is admitted.
    controller: undefined as AbortController | undefined,
  }), [client, command, runtime]);
  const [submitted, setSubmitted] = useState<{
    binding: typeof binding; active: boolean; at?: number; data?: TOutput; error?: Error;
    transport: 'idle' | 'submitting' | 'acknowledged' | 'failed';
  }>({ binding, active: false, transport: 'idle' });
  const [retained, setRetained] = useState<{ binding: typeof binding; handle: ApplicationCommandHandle<TOutput> }>();
  const handle = retained?.binding === binding ? retained.handle : undefined;
  const idle = useMemo(() => idleCommandState<TOutput>(command), [command]);
  const commandState = useSyncExternalStore(
    handle ? handle.subscribe : noSubscription,
    handle ? handle.getSnapshot : () => idle,
    handle ? handle.getSnapshot : () => idle,
  );
  const state: typeof submitted = submitted.binding === binding ? submitted : { binding, active: false, transport: 'idle' };
  useEffect(() => {
    binding.active = true;
    return () => {
      binding.active = false; binding.generation += 1;
      binding.controller?.abort(); binding.handle?.dispose();
    };
  }, [binding]);
  const invoke = useCallback(async (...args: ApplicationOperationArguments<TInput>): Promise<TOutput> => {
    if (!binding.active) throw new Error('Mutation scope is no longer active.');
    // typecast: empty-input operations normalize to the protocol's empty object.
    const input = (args[0] ?? {}) as TInput;
    const generation = ++binding.generation;
    binding.controller?.abort(); binding.handle?.dispose(); binding.handle = undefined;
    setRetained(undefined);
    const at = Date.now();
    setSubmitted({ binding, active: true, at, transport: 'submitting' });
    const current = () => binding.active && binding.generation === generation;
    try {
      if (operation) {
        if (!runtimeClient) throw new Error('Runtime mutation requires an ArchimancyProvider.');
        const key = options.idempotencyKey?.(input);
        const data = await runtimeClient.execute<TInput, TOutput>(operation, input, { ...(key !== undefined ? { idempotencyKey: key } : {}) });
        if (current()) setSubmitted({ binding, active: false, at, data, transport: 'acknowledged' });
        return data;
      }
      if (!commandClient) throw new Error('useApplicationCommandClient requires an ApplicationCommandClientProvider.');
      const expectedRevision = options.expectedRevision?.(input);
      const next = await commandClient.submit<TInput, TOutput>(command, input, {
        ...(options.commandId ? { commandId: options.commandId() } : {}),
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey(input) } : {}),
        ...(expectedRevision ? { expectedRevision } : {}),
      });
      if (!current()) {
        next.dispose();
        throw new DOMException('Local command observation was superseded; its durable outcome requires reconciliation.', 'AbortError');
      }
      binding.handle = next;
      const controller = new AbortController(); binding.controller = controller;
      setRetained({ binding, handle: next });
      return await waitForApplicationCommand(next, controller.signal);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (current()) setSubmitted({ binding, active: false, at, error, transport: 'failed' });
      throw error;
    } finally {
      if (current()) setSubmitted(value => value.binding === binding ? { ...value, active: false } : value);
    }
  }, [binding, command, commandClient, runtimeClient, operation, options]);
  const reset = useCallback(() => {
    if (!binding.active) return;
    binding.generation += 1; binding.controller?.abort(); binding.handle?.dispose(); binding.handle = undefined;
    setRetained(undefined); setSubmitted({ binding, active: false, transport: 'idle' });
  }, [binding]);
  const result = useMemo(() => Object.assign(invoke, {
    pending: state.active || (!runtime && (commandState.phase === 'submitting' || commandState.phase === 'pending')),
    paused: !runtime && commandState.durableResult === 'unknown' && commandState.transport === 'acknowledged',
    data: runtime ? state.data : commandState.output,
    error: state.error ?? (!runtime ? commandState.error : undefined),
    submittedAt: state.at,
    // Once a handle exists, its transport acknowledgement is independent of the pending result.
    transport: !runtime && handle ? commandState.transport : state.transport,
    // typecast: runtime acknowledgement cannot establish durable success.
    durableResult: runtime ? 'unknown' as const : commandState.durableResult,
    // typecast: runtime operations do not declare command reconciliation observations.
    observation: runtime ? { state: 'notDeclared' as const } : commandObservation(commandState),
    reset,
  }), [invoke, reset, state, runtime, commandState, handle]);
  if (!client) throw new Error(runtime ? 'Runtime mutation requires an ArchimancyProvider.' : 'useApplicationCommandClient requires an ApplicationCommandClientProvider.');
  if (runtime && (options.commandId || options.expectedRevision)) throw new Error('Runtime mutations do not accept command-only identity or revision options.');
  return result;
}

const reactHookDisposerKey = Symbol.for('@archimancy/react/operation-hook-disposer');

/** Installs the React operation adapters and returns an HMR-safe disposer. */
export function installArchimancyReactOperationHooks(): () => void {
  // typecast: this global symbol slot is private to this package and stores only its HMR disposer.
  const previous = Reflect.get(globalThis, reactHookDisposerKey) as (() => void) | undefined;
  previous?.();
  const disposeMutation = installApplicationMutationHook(<TInput, TOutput>(
    operation: ApplicationOperationContract,
    options?: ApplicationMutationOptions<TInput>,
  ) => useApplicationMutationAdapter<TInput, TOutput>(operation.id, operation.transport === 'runtime' ? operation : undefined, options));
  const disposeQuery = installApplicationQueryHook(<TInput, TValue>(
    operation: ApplicationOperationContract,
    input: TInput,
    suspense: boolean,
    options?: ApplicationQuerySubscriptionOptions,
  ) => useApplicationQueryOperationAdapter<TInput, TValue>(operation, input, suspense, options));
  const dispose = () => {
    disposeQuery();
    disposeMutation();
    if (Reflect.get(globalThis, reactHookDisposerKey) === dispose) Reflect.deleteProperty(globalThis, reactHookDisposerKey);
  };
  Reflect.set(globalThis, reactHookDisposerKey, dispose);
  return dispose;
}

installArchimancyReactOperationHooks();

function commandObservation<TOutput>(state: ApplicationCommandState<TOutput>): ApplicationMutationObservation<TOutput> {
  if (state.reconciliation === 'progressing') return { state: 'pending' };
  if (state.reconciliation === 'ready') return { state: 'matched', ...(state.output !== undefined ? { snapshot: state.output } : {}) };
  if (state.reconciliation === 'failed') return { state: 'failed', error: state.error ?? new Error(`Application command ${state.command} reported failed reconciliation.`) };
  return { state: 'notDeclared' };
}

function idleCommandState<TOutput>(command: string): ApplicationCommandState<TOutput> {
  return {
    protocol: 'archimancy.command/v1alpha1',
    command,
    commandId: '',
    correlationId: '',
    phase: 'unknown',
    transport: 'idle',
    durableResult: 'unknown',
    workflow: 'notStarted',
    reconciliation: 'notObserved',
    revision: 0,
  };
}

function noSubscription(): () => void {
  return () => undefined;
}
