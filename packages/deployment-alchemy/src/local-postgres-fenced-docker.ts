import { ExitCode } from 'effect/unstable/process/ChildProcessSpawner';
import { Network, NetworkProvider } from 'alchemy/Docker/Network';
import { Container, ContainerProvider } from 'alchemy/Docker/Container';
import { Docker, DockerLive } from 'alchemy/Docker/Docker';
import { Providers } from 'alchemy/Docker/Providers';
import { Volume, VolumeProvider } from 'alchemy/Docker/Volume';
import * as Provider from 'alchemy/Provider';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import { sameLocalVolumeOptions } from './local-volume-options.js';

const claimLabel = 'alchemy::archimancy-volume-claim';
const containerClaimLabel = 'alchemy::archimancy-container-claim';
const networkClaimLabel = 'alchemy::archimancy-network-claim';
export interface ApplicationLocalNetworkClaim { readonly name: string; readonly context: string; readonly token: string }
export interface ApplicationLocalContainerClaim {
  readonly name: string; readonly context: string; readonly token: string;
  /** Set only by the owning executor after validating exact bridge-selected resource props. */
  readonly defaultBridge?: true;
}
/** @internal Exact physical name and persisted, unpredictable sibling claim. */
export interface ApplicationLocalPostgresVolumeClaim {
  readonly name: string;
  readonly token: string;
  readonly context?: string;
  /** Only an explicitly destroying owned resource may authorize its exact removal. */
  readonly deletion?: 'retain' | 'delete';
}

type ApplicationLocalRetainedVolumeReader = (claim: ApplicationLocalPostgresVolumeClaim, options: Parameters<Docker['Service']['volume']['create']>[0]) => Promise<Record<string, unknown>>;

type ApplicationLocalContainerCreated = (claim: ApplicationLocalContainerClaim, actual: Docker.Container) => Promise<void>;

type ApplicationLocalContainerIdentityCheck = (claim: ApplicationLocalContainerClaim, actual: Docker.Container) => Promise<void>;

type ApplicationLocalDataMountCheck = (claim: ApplicationLocalContainerClaim | ApplicationLocalPostgresVolumeClaim) => Promise<void>;

type VolumeClaims = ApplicationLocalPostgresVolumeClaim | readonly ApplicationLocalPostgresVolumeClaim[];

function isVolumeClaimCollection(value: VolumeClaims | undefined): value is readonly ApplicationLocalPostgresVolumeClaim[] {
  return Array.isArray(value);
}

/**
 * @internal Fence at the Docker service, below Alchemy's resource provider.
 * One deploy may reconcile a volume, replace/delete a container and reconnect
 * a network through separate external calls. An aggregate runtime.run check
 * cannot protect those calls. Every Docker service method, including readback,
 * is guarded immediately before and after execution under the borrowed epoch.
 * A lost post-effect lease is an unknown outcome, never a success receipt.
 */
export function fencedApplicationLocalPostgresDockerService(
  service: Docker['Service'],
  assertCurrent: () => Promise<void>,
  volumeClaim?: VolumeClaims,
  containerClaims: readonly ApplicationLocalContainerClaim[] = [],
  networkClaims: readonly ApplicationLocalNetworkClaim[] = [],
  assertDataMounted?: ApplicationLocalDataMountCheck,
  assertContainerIdentity?: ApplicationLocalContainerIdentityCheck,
  containerCreated?: ApplicationLocalContainerCreated,
  retainedVolumeRead?: ApplicationLocalRetainedVolumeReader,
  assertExecutionCurrent?: () => Promise<void>,
  hostPortRetryDelaysMs: readonly number[] = localContainerHostPortRetryDelaysMs,
): Docker['Service'] {
  const guard = <A, E, R>(operation: () => Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      yield* Effect.promise(assertCurrent);
      const result = yield* Effect.suspend(operation);
      yield* Effect.promise(assertCurrent);
      return result;
    });
  // Capture the restrictive callback; a deadline never replaces the original
  // epoch or the exact resource pin required by retirement below.
  const executionCurrent = assertExecutionCurrent;
  const assertCanExecute = async () => {
    await assertCurrent(); await executionCurrent?.(); await assertCurrent();
  };
  const executionGuard: typeof guard = executionCurrent ? operation => guard(() => Effect.gen(function* () {
    yield* Effect.promise(assertCanExecute);
    const result = yield* Effect.suspend(operation);
    yield* Effect.promise(assertCanExecute);
    return result;
  })) : guard;
  // typecast-file-boundary: Docker's typed service is a tree of Effect-returning
  // methods. Proxy preserves each method's call signature while interposing
  // the same epoch check on every leaf, including new methods in pinned Alchemy.
  const collection = isVolumeClaimCollection(volumeClaim);
  const claims: readonly ApplicationLocalPostgresVolumeClaim[] = volumeClaim === undefined ? []
    : isVolumeClaimCollection(volumeClaim) ? volumeClaim : [volumeClaim];
  if (collection && claims.length === 0) throw new Error('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  const captured = claims.map(claim => Object.freeze({ ...claim }));
  const ownedContainers = containerClaims.map(claim => Object.freeze({ ...claim }));
  const ownedNetworks = networkClaims.map(claim => Object.freeze({ ...claim }));
  const networkKeys = new Set<string>();
  for (const claim of ownedNetworks) {
    const key = JSON.stringify([claim.context, claim.name]);
    if (claim.name === 'bridge' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(claim.name) || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(claim.context)
      || !/^[a-f0-9]{64}$/u.test(claim.token) || networkKeys.has(key)) throw new Error('LOCAL_NATIVE_NETWORK_CLAIM_INVALID');
    networkKeys.add(key);
  }
  const containerKeys = new Set<string>();
  for (const claim of ownedContainers) {
    const key = JSON.stringify([claim.context, claim.name]);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(claim.name)
      || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(claim.context)
      || !/^[a-f0-9]{64}$/u.test(claim.token)
      || (claim.defaultBridge !== undefined && claim.defaultBridge !== true) || containerKeys.has(key)) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
    containerKeys.add(key);
  }
  const inspectOwned = (name: string, context: string | undefined) => guard(() => Effect.gen(function* () {
    const result = yield* service.container.inspect(name, context);
    const claim = ownedContainers.find(value => result.Name === `/${value.name}` && value.context === context);
    if (!claim || result.Config.Labels?.[containerClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_CONTAINER_CLAIM');
    if (assertContainerIdentity) yield* Effect.promise(() => assertContainerIdentity(claim, result));
    return result;
  }));
  const keys = new Set<string>();
  for (const claim of captured) {
    const key = JSON.stringify([claim.context, claim.name]);
    if (typeof claim.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(claim.name)
      || typeof claim.token !== 'string' || !/^[a-f0-9]{64}$/u.test(claim.token)
      || (claim.context !== undefined && (typeof claim.context !== 'string'
        || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(claim.context)))
      || (collection && claim.context === undefined)
      || (claim.deletion !== undefined && claim.deletion !== 'retain' && claim.deletion !== 'delete')
      || (claim.deletion === 'delete' && claim.context === undefined) || keys.has(key)) {
      throw new Error('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
    }
    keys.add(key);
  }
  const wrap = <T extends object>(target: T, path = ''): T => new Proxy(target, {
    get(object, key, receiver) {
      const member: unknown = Reflect.get(object, key, receiver);
      if ((ownedNetworks.length || ownedContainers.length) && path === 'network' && key === 'create' && typeof member === 'function') {
        return (options: Parameters<Docker['Service']['network']['create']>[0]) => guard(() => Effect.gen(function* () {
          const claim = ownedNetworks.find(value => value.name === options.name && value.context === options.context);
          if (options.name === 'bridge' || !claim || options.label?.[networkClaimLabel]) throw new Error('LOCAL_NATIVE_NETWORK_CLAIM_INVALID');
          const result = yield* service.network.create({ ...options, label: { ...options.label, [networkClaimLabel]: claim.token } });
          const actual = yield* guard(() => service.network.inspect(claim.name, options.context));
          if (actual.Name !== claim.name || actual.Labels?.[networkClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
          return result;
        }));
      }
      if (ownedNetworks.length && path === 'network' && key === 'inspect' && typeof member === 'function') {
        return (name: string, context?: string) => guard(() => Effect.gen(function* () {
          const actual = yield* service.network.inspect(name, context);
          const claim = ownedNetworks.find(value => value.name === actual.Name && value.context === context);
          if (claim && actual.Labels?.[networkClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
          return actual;
        }));
      }
      if ((ownedNetworks.length || ownedContainers.length) && path === 'network' && ['connect', 'disconnect', 'remove'].includes(String(key)) && typeof member === 'function') {
        return (...args: unknown[]) => (key === 'connect' ? executionGuard : guard)(() => Effect.gen(function* () {
          const options = args[0];
          // typecast: Erased Docker method arguments are narrowed after object checks; each selected field is validated below.
          const object = options && typeof options === 'object' ? options as Record<string, unknown> : undefined;
          const name = key === 'remove' ? options : object?.network;
          const context = key === 'remove' ? args[1] : object?.context;
          if (typeof name !== 'string' || typeof context !== 'string') throw new Error('LOCAL_NATIVE_NETWORK_CLAIM_INVALID');
          const actual = yield* guard(() => service.network.inspect(name, context));
          const claim = ownedNetworks.find(value => value.name === actual.Name && value.context === context);
          if (key === 'remove' && actual.Name === 'bridge') throw new Error('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
          // Alchemy may detach its initial implicit bridge from any exact owned
          // container. Connection is a distinct permission: only resource props
          // explicitly selecting the built-in bridge receive defaultBridge.
          const implicitBridgeDetach = key === 'disconnect' && name === 'bridge'
            && actual.Name === 'bridge' && actual.Driver === 'bridge' && actual.Scope === 'local';
          let selectedBridgeConnect = false, containerChecked = false;
          if (key === 'connect' && name === 'bridge' && actual.Name === 'bridge'
            && actual.Driver === 'bridge' && actual.Scope === 'local') {
            const options = Reflect.get(actual, 'Options');
            const builtin = options !== null && typeof options === 'object' && !Array.isArray(options)
              && Reflect.get(options, 'com.docker.network.bridge.default_bridge') === 'true';
            if (!builtin || typeof object?.container !== 'string') throw new Error('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
            const owned = yield* inspectOwned(object.container, context);
            containerChecked = true;
            const selected = ownedContainers.find(value => owned.Name === `/${value.name}` && value.context === context);
            selectedBridgeConnect = selected?.defaultBridge === true
              && (object.alias === undefined || (Array.isArray(object.alias) && object.alias.length === 0));
          }
          if (!implicitBridgeDetach && !selectedBridgeConnect && (!claim || actual.Labels?.[networkClaimLabel] !== claim.token)) {
            throw new Error('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
          }
          if (key !== 'remove' && !containerChecked) {
            if (typeof object?.container !== 'string') throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
            yield* inspectOwned(object.container, context);
          }
          if (key === 'connect' && executionCurrent) yield* Effect.promise(assertCanExecute);
          return yield* guard(() => Reflect.apply(member, receiver, args));
        }));
      }
      if (ownedContainers.length && path === 'container' && key === 'create' && typeof member === 'function') {
        return (options: Parameters<Docker['Service']['container']['create']>[0]) => executionGuard(() => Effect.gen(function* () {
          const claim = ownedContainers.find(value => value.name === options.name && value.context === options.context);
          // Other selected providers keep their existing owner-specific fence.
          if (!claim) return yield* service.container.create(options);
          if (options.label?.[containerClaimLabel]) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
          if (assertDataMounted) {
            yield* Effect.promise(() => assertDataMounted(claim));
            yield* Effect.promise(assertCurrent);
          }
          if (executionCurrent) yield* Effect.promise(assertCanExecute);
          const result = yield* service.container.create({ ...options, label: { ...options.label, [containerClaimLabel]: claim.token } });
          const actual = yield* guard(() => service.container.inspect(result.stdout.trim(), options.context));
          if (actual.Name !== '/' + claim.name || actual.Config.Labels?.[containerClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_CONTAINER_CLAIM');
          if (containerCreated) yield* Effect.promise(() => containerCreated(claim, actual));
          if (assertDataMounted) yield* Effect.promise(() => assertDataMounted(claim));
          return result;
        }));
      }
      if (ownedContainers.length && path === 'container' && key === 'inspect' && typeof member === 'function') {
        return (name: string, context?: string) => guard(() => Effect.gen(function* () {
          const result = yield* service.container.inspect(name, context);
          const claim = ownedContainers.find(value => result.Name === `/${value.name}` && value.context === context);
          if (claim && result.Config.Labels?.[containerClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_CONTAINER_CLAIM');
          if (assertContainerIdentity && claim) yield* Effect.promise(() => assertContainerIdentity(claim, result));
          return result;
        }));
      }
      if (ownedContainers.length && path === 'container' && ['start', 'stop', 'remove'].includes(String(key)) && typeof member === 'function') {
        return (...args: unknown[]) => (key === 'start' ? executionGuard : guard)(() => Effect.gen(function* () {
          const name = args[0], context = key === 'remove' ? args[2] : args[1];
          if (typeof name !== 'string' || (context !== undefined && typeof context !== 'string')) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
          const live = yield* service.container.inspect(name, context);
          const claim = ownedContainers.find(value => live.Name === `/${value.name}` && value.context === context);
          if (claim && live.Config.Labels?.[containerClaimLabel] !== claim.token) throw new Error('LOCAL_NATIVE_FOREIGN_CONTAINER_CLAIM');
          if (assertContainerIdentity && claim) yield* Effect.promise(() => assertContainerIdentity(claim, live));
          if (key === 'start' && claim && assertDataMounted) {
            yield* Effect.promise(() => assertDataMounted(claim));
            yield* Effect.promise(assertCurrent);
          }
          // A name can be replaced after inspect; mutation targets the proven
          // full ID when the source owner supplies an identity check.
          const pinnedArgs = assertContainerIdentity && claim ? [live.Id, ...args.slice(1)] : args;
          if (key === 'start' && executionCurrent) yield* Effect.promise(assertCanExecute);
          let result: unknown;
          if (key === 'start' && claim && live.State?.Status === 'created') {
            // A claimed container that never ran: a host port still held by a
            // just-retired listener, or for a moment by another process's
            // outgoing connection (a busy host hands out ephemeral ports), is
            // retried with backoff for about half a minute. If start still
            // fails, remove this never-started container under the same pinned
            // claim, so a failed start leaves no leftover with the selected name.
            // typecast: the proxied container.start member returns the Docker service's Effect.
            const start = () => Effect.exit(Reflect.apply(member, object, pinnedArgs) as Effect.Effect<unknown, unknown>);
            let exit = yield* start();
            for (const delay of hostPortRetryDelaysMs) {
              if (!Exit.isFailure(exit) || !localContainerHostPortBusy(Cause.squash(exit.cause))) break;
              yield* Effect.sleep(delay);
              if (executionCurrent) yield* Effect.promise(assertCanExecute);
              exit = yield* start();
            }
            if (Exit.isFailure(exit)) {
              yield* Effect.exit(service.container.remove(live.Id, true, context));
              return yield* Effect.failCause(exit.cause);
            }
            result = exit.value;
          } else result = yield* Reflect.apply(member, object, pinnedArgs);
          if (key === 'start' && claim && assertDataMounted) yield* Effect.promise(() => assertDataMounted(claim));
          return result;
        }));
      }
      if (captured.length && path === 'volume' && key === 'create' && typeof member === 'function') {
        return (options: Parameters<Docker['Service']['volume']['create']>[0]) => {
          const supplied = { ...options, label: { ...options.label } };
          return executionGuard(() => Effect.gen(function* () {
            const claim = captured.find(candidate => candidate.name === supplied.name
              && (candidate.context === undefined || candidate.context === supplied.context));
            if (!claim || supplied.label[claimLabel]) {
              throw new Error('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
            }
            if (assertDataMounted) {
              yield* Effect.promise(() => assertDataMounted(claim));
              yield* Effect.promise(assertCurrent);
            }
            // A delete-policy volume was destroyed at stop; reopen creates it again.
            if (retainedVolumeRead && claim.deletion !== 'delete') {
              const actual = yield* Effect.promise(() => retainedVolumeRead(claim, supplied));
              const labels = actual.Labels && typeof actual.Labels === 'object' ? actual.Labels : {};
              if (actual.Name !== claim.name || Reflect.get(labels, claimLabel) !== claim.token
                || actual.Driver !== (supplied.driver ?? 'local')
                || !sameLocalVolumeOptions(actual.Options, supplied.opt)
                || Object.entries(supplied.label).some(([key,value]) => Reflect.get(labels,key) !== value)) throw new Error('LOCAL_POSTGRES_RETAINED_VOLUME_CHANGED');
              // Alchemy cold reconciliation expects a name result. Resolve only
              // the already-proven retained identity; never invoke daemon create.
              return { exitCode: ExitCode(0), stdout: claim.name, stderr: '' };
            }
            if (executionCurrent) yield* Effect.promise(assertCanExecute);
            const result = yield* service.volume.create({ ...supplied,
              label: { ...supplied.label, [claimLabel]: claim.token } });
            // Docker volume create is idempotent on an occupied name. Inspect
            // *after* create, before Alchemy can use it for a container. A
            // competing writer's preexisting volume keeps its foreign label.
            yield* Effect.promise(assertCurrent);
            const inspected = yield* service.volume.inspect(claim.name, supplied.context);
            yield* Effect.promise(assertCurrent);
            if (inspected.Name !== claim.name || inspected.Labels?.[claimLabel] !== claim.token) {
              throw new Error('LOCAL_POSTGRES_FOREIGN_VOLUME_CLAIM');
            }
            if (assertDataMounted) yield* Effect.promise(() => assertDataMounted(claim));
            return result;
          }));
        };
      }
      if (captured.length && path === 'volume' && key === 'remove' && typeof member === 'function') {
        return (name: string, context?: string) => {
          const claim = captured.find(candidate => candidate.name === name && candidate.context === context);
          if (!claim || claim.deletion !== 'delete' || typeof context !== 'string') {
            return Effect.fail(new Error('LOCAL_POSTGRES_RETAINED_VOLUME_REMOVAL_FORBIDDEN'));
          }
          return guard(() => Effect.gen(function* () {
            const actual = yield* guard(() => service.volume.inspect(name, context));
            if (actual.Name !== claim.name || actual.Labels?.[claimLabel] !== claim.token) {
              throw new Error('LOCAL_POSTGRES_FOREIGN_VOLUME_CLAIM');
            }
            // The exact claim and explicit deletion policy authorize one name
            // in one context. Read and mutation each keep their own epoch fence.
            return yield* guard(() => service.volume.remove(name, context));
          }));
        };
      }
      if (typeof member === 'function') {
        const retirement = path === 'container' && ['stop', 'remove'].includes(String(key))
          || path === 'network' && ['disconnect', 'remove'].includes(String(key)) || path === 'volume' && key === 'remove';
        const readOnly = ['inspect', 'list', 'info', 'version'].includes(String(key));
        return (...args: unknown[]) => (retirement || readOnly ? guard : executionGuard)(() => Reflect.apply(member, object, args));
      }
      if (member && typeof member === 'object') return wrap(member, String(key));
      return member;
    },
  });
  return wrap(service);
}

/**
 * Focused Alchemy provider collection for the exact native PostgreSQL volume
 * and containers. It reuses Alchemy's maintained resource implementations, not
 * a duplicate Docker lifecycle. The fenced Docker service is installed *under*
 * both providers; supplying a wrapper outside providers() would be shadowed by
 * its internal DockerLive layer and leave individual mutations unguarded.
 */
export function applicationLocalPostgresFencedProviders(assertCurrent: () => Promise<void>, volumeClaim?: VolumeClaims,
  containerClaims: readonly ApplicationLocalContainerClaim[] = [], networkClaims: readonly ApplicationLocalNetworkClaim[] = [], assertDataMounted?: ApplicationLocalDataMountCheck,
  assertContainerIdentity?: ApplicationLocalContainerIdentityCheck, containerCreated?: ApplicationLocalContainerCreated, retainedVolumeRead?: ApplicationLocalRetainedVolumeReader, assertExecutionCurrent?: () => Promise<void>) {
  return applicationLocalPostgresFencedProvidersFromDocker(assertCurrent, DockerLive, volumeClaim, containerClaims, networkClaims, assertDataMounted, assertContainerIdentity, containerCreated, retainedVolumeRead, assertExecutionCurrent);
}

/** @internal Injectable service layer only for zero-daemon fence verification. */
export function applicationLocalPostgresFencedProvidersFromDocker<E, R>(
  assertCurrent: () => Promise<void>, dockerLive: Layer.Layer<Docker, E, R>, volumeClaim?: VolumeClaims,
  containerClaims: readonly ApplicationLocalContainerClaim[] = [],
  networkClaims: readonly ApplicationLocalNetworkClaim[] = [],
  assertDataMounted?: ApplicationLocalDataMountCheck,
  assertContainerIdentity?: ApplicationLocalContainerIdentityCheck,
  containerCreated?: ApplicationLocalContainerCreated,
  retainedVolumeRead?: ApplicationLocalRetainedVolumeReader,
  assertExecutionCurrent?: () => Promise<void>,
) {
  const docker = Layer.effect(Docker, Docker.pipe(
    Effect.map(service => fencedApplicationLocalPostgresDockerService(service, assertCurrent, volumeClaim, containerClaims, networkClaims, assertDataMounted, assertContainerIdentity, containerCreated, retainedVolumeRead, assertExecutionCurrent)),
  )).pipe(Layer.provide(dockerLive));
  return Layer.effect(Providers, Provider.collection([Container, Volume, Network])).pipe(
    Layer.provide(Layer.mergeAll(ContainerProvider(), VolumeProvider(), NetworkProvider())),
    Layer.provideMerge(docker),
  );
}

/** Backoff between start attempts on a busy host port: about 31 s in all, longer than a loopback TIME_WAIT. */
const localContainerHostPortRetryDelaysMs: readonly number[] = Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000]);

/** Docker reports a host port bind conflict only in its message text. */
function localContainerHostPortBusy(error: unknown): boolean {
  let message = '';
  try { message = error instanceof Error ? String(error.message) : ''; } catch { return false; }
  return /address already in use|port is already allocated/iu.test(message);
}
