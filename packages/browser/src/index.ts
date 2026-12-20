import { randomUUID } from 'node:crypto';
import {
  actor,
  type ApplicationQualifiedProviderToken,
  type ApplicationServiceIdentityBinding,
  defineApplicationModule,
  defineApplicationProvider,
  type KubernetesApplicationBuilder,
} from '@archimancy/archimancy';
import type { ApplicationActorKeySchema } from '@archimancy/archimancy/actor-runtime';
import {
  type ApplicationProcessActorRuntime,
  isApplicationProcessActorRuntime,
} from '@archimancy/runtime/process-actor-runtime';
import { type as schema } from 'arktype';
import {
  type BrowserClientAdapter,
  type BrowserEgressDestination,
  type BrowserEgressGrant,
  type BrowserEgressLease,
  type BrowserEgressProvider,
  type BrowserEngineConnection,
  type BrowserEngineProvider,
  BrowserEngineUnavailable,
  type BrowserProtocol,
  type BrowserProtocolLease,
  type BrowserRenderMode,
  type ParkedBrowserContext,
} from './contracts.js';
import {
  type BrowserProfileCheckpoints,
  type BrowserProfileScope,
  browserProfileReferenceSchema,
} from './profile-checkpoints.js';

export * from './contracts.js';
export { browserNetworkSensitiveHeaders, recordBrowserNetwork } from './network-recording.js';
export type { BrowserCdpSession, BrowserNetworkExchange, BrowserNetworkRecording, BrowserNetworkRecordingOptions, BrowserNetworkResourceType } from './network-recording.js';
export { encryptedBrowserProfileCheckpoints } from './profile-checkpoints.js';
export type { BrowserProfileCheckpoints } from './profile-checkpoints.js';

export const ProcessActorRuntime = defineApplicationProvider<ApplicationProcessActorRuntime>({
  interface: 'ProcessActorRuntime',
  version: 'v1alpha1',
  description: 'Physical process capacity for application actors.',
  requirements: ['admitted logical actor key, epoch and fence', 'explicit egress policy'],
  guarantees: ['one process owner per actor epoch', 'stale handles fail closed'],
  accepts: isApplicationProcessActorRuntime,
});

/** The pinned engine artifacts a deployment offers its browser actors. */
export interface BrowserEngineSet {
  readonly engines: readonly BrowserEngineProvider[];
}

/** Engine artifacts differ per deployment, so a profile selects them like the process host. */
export const BrowserEngines = defineApplicationProvider<BrowserEngineSet>({
  interface: 'BrowserEngines',
  version: 'v1alpha1',
  description: 'Pinned browser engine artifacts that browser actors may start.',
  requirements: ['each engine has a pinned artifact digest'],
  guarantees: ['engines start only through the selected process host and egress lease'],
  // An empty set is a deployment without a browser; connect then fails with no qualified engine.
  // Self-contained: generated runtimes serialize this guard without its module.
  accepts: (value: unknown): value is BrowserEngineSet => {
    if (!value || typeof value !== 'object') return false;
    const engines: unknown = Reflect.get(value, 'engines');
    return Array.isArray(engines) && engines.every((engine: unknown) => {
      if (!engine || typeof engine !== 'object' || typeof Reflect.get(engine, 'open') !== 'function') return false;
      const descriptor: unknown = Reflect.get(engine, 'descriptor');
      return !!descriptor && typeof descriptor === 'object' && typeof Reflect.get(descriptor, 'kind') === 'string';
    });
  },
});

/** The egress gateway is deployment policy too: fixtures in tests, public hosts in development, an isolated gateway in a cluster. */
export const BrowserEgress = defineApplicationProvider<BrowserEgressProvider>({
  interface: 'BrowserEgress',
  version: 'v1alpha1',
  description: 'The gateway a browser actor\'s engine reaches the network through.',
  requirements: ['exact host and port grants', 'a loopback or isolated proxy per lease'],
  guarantees: ['the engine receives only the gateway address'],
  accepts: (value: unknown): value is BrowserEgressProvider => !!value && typeof value === 'object'
    && typeof Reflect.get(value, 'open') === 'function'
    && (Reflect.get(value, 'scope') === 'development' || Reflect.get(value, 'scope') === 'isolated'),
});

export interface BrowserActorOptions {
  readonly actor: { readonly key: ApplicationActorKeySchema };
  readonly identity: ApplicationServiceIdentityBinding;
  readonly host: ApplicationQualifiedProviderToken<ApplicationProcessActorRuntime>;
  /** A gateway value, or a `BrowserEgress` binding the profile selects. */
  readonly egress: BrowserEgressProvider | ApplicationQualifiedProviderToken<BrowserEgressProvider>;
  /** Engine values, or a `BrowserEngines` binding the profile selects. */
  readonly engines: readonly BrowserEngineProvider[] | ApplicationQualifiedProviderToken<BrowserEngineSet>;
  readonly scripts?: 'none' | 'automation';
  readonly checkpoints?: BrowserProfileCheckpoints;
}

export interface BrowserConnectOptions {
  readonly protocol: BrowserProtocol;
  readonly mode?: BrowserRenderMode;
  readonly egress: BrowserEgressGrant;
  /** Narrows the application-selected engines to a qualified subset for this session. */
  readonly allowedEngines?: readonly string[];
  /** Persist authorized state for an exact source origin until this deadline. */
  readonly profile?: { readonly origin: string; readonly expiresAt: number };
}

const maximumLeaseMs = 5 * 60_000;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const enginePreference = (engine: BrowserEngineProvider): number => engine.descriptor.kind === 'moli' ? 0 : engine.descriptor.kind === 'chromium' ? 1 : 2;

function recheckEgress(grant: BrowserEgressGrant, expiresAt: number) {
  let current: BrowserEgressGrant | undefined = grant;
  return {
    grant: { ...grant, expiresAt, async authorize(request: Parameters<BrowserEgressGrant['authorize']>[0]) {
      const selected = current;
      return !!selected && Date.now() < selected.expiresAt && await selected.authorize(request)
        && selected === current && Date.now() < selected.expiresAt;
    } },
    select(next: BrowserEgressGrant | undefined) { current = next; },
  };
}

interface BrowserBetweenLeases {
  readonly source: string;
  readonly checkpoint: string;
  readonly engine: BrowserEngineProvider;
  readonly context: ParkedBrowserContext;
  readonly egress: BrowserEgressLease;
  readonly authorization: ReturnType<typeof recheckEgress>;
  readonly expiry: ReturnType<typeof setTimeout>;
}

function checkedProfile(requested: BrowserConnectOptions['profile'], grant: BrowserEgressGrant, checkpoints: BrowserProfileCheckpoints | undefined, scope: BrowserEgressProvider['scope']) {
  if (!requested) return undefined;
  const origin = URL.parse(requested.origin);
  if (!checkpoints || !origin || origin.origin !== requested.origin
    || (origin.protocol !== 'https:' && (scope !== 'development' || origin.protocol !== 'http:' || !origin.hostname.endsWith('.test')))
    || !Number.isSafeInteger(requested.expiresAt) || requested.expiresAt <= Date.now()) {
    throw new Error('A retained profile needs current authority for its exact origin and encrypted storage.');
  }
  // Browsers share a host's cookies across ports. Retained state may reach only the granted source port.
  const ports = new Set(grant.destinations.filter(destination => destination.hostname === origin.hostname).map(destination => destination.port));
  const originPort = Number(origin.port || (origin.protocol === 'https:' ? 443 : 80));
  if (ports.size !== 1 || !ports.has(originPort)) throw new Error('A retained profile needs an exclusive port on its source host.');
  return Object.freeze({ origin: requested.origin, expiresAt: requested.expiresAt });
}

function copyDestinations(destinations: readonly BrowserEgressDestination[]): readonly BrowserEgressDestination[] {
  if (!destinations.length || destinations.length > 64) {
    throw new TypeError('A browser egress grant needs between 1 and 64 destinations.');
  }
  return Object.freeze(destinations.map(({ hostname, port }) => {
    if (hostname.length > 253 || !hostname.split('.').every(label => dnsLabel.test(label))
      || URL.parse(`https://${hostname}`)?.hostname !== hostname
      || !Number.isSafeInteger(port) || port < 1 || port > 65_535) {
      throw new TypeError('A browser egress destination requires a canonical hostname and exact port.');
    }
    return Object.freeze({ hostname, port });
  }));
}

/** A browser session composes an ordinary logical actor and a named physical host. */
function isBrowserEngineList(engines: BrowserActorOptions['engines']): engines is readonly BrowserEngineProvider[] {
  return Array.isArray(engines);
}
function isBrowserEgressProvider(egress: BrowserActorOptions['egress']): egress is BrowserEgressProvider {
  return typeof Reflect.get(egress, 'open') === 'function';
}

export function browserActor(id: string, options: BrowserActorOptions) {
  const engineBinding = options.engines, egressBinding = options.egress;
  const staticEngines = isBrowserEngineList(engineBinding) ? engineBinding : undefined;
  if (staticEngines && !staticEngines.length) throw new TypeError('browserActor needs at least one engine binding.');
  if (!egressBinding) throw new TypeError('browserActor requires a request policy gateway.');
  const sorted = (engines: readonly BrowserEngineProvider[]) => [...engines].sort((left, right) => enginePreference(left) - enginePreference(right));
  const definition = (application: KubernetesApplicationBuilder<object, object>) => {
    const host = application.inject(options.host);
    const injectedEngines = isBrowserEngineList(engineBinding) ? undefined : application.inject(engineBinding);
    const selectedEngines = staticEngines ? (() => { const engines = sorted(staticEngines); return () => engines; })()
      : () => {
        // An empty selection leaves no candidate, so connect refuses with no qualified engine.
        return sorted(injectedEngines?.engines ?? []);
      };
    const egressGateway: BrowserEgressProvider = isBrowserEgressProvider(egressBinding) ? egressBinding : application.inject(egressBinding);
    const lifecycle = application.actor(id, {
      key: options.actor.key,
      state: schema({ epoch: 'number.integer', 'fence?': 'string', expiresAt: 'number.integer', 'profile?': browserProfileReferenceSchema }),
      protocol: {
        reserve: actor.command({
          input: schema({ fence: 'string', issuedAt: 'number.integer', expiresAt: 'number.integer' }),
          output: schema({ epoch: 'number.integer', 'profile?': browserProfileReferenceSchema }),
        }),
        release: actor.command({ input: schema({ fence: 'string' }), output: schema({ released: 'boolean' }) }),
        checkpoint: actor.command({
          input: schema({ fence: 'string', at: 'number.integer', profile: browserProfileReferenceSchema }),
          output: schema({ 'previous?': browserProfileReferenceSchema }),
        }),
        revokeProfile: actor.command({
          input: schema({ at: 'number.integer' }), output: schema({ 'profile?': browserProfileReferenceSchema }),
        }),
      },
    });
    lifecycle.on.initialize(() => ({ epoch: 0, expiresAt: 0 }));
    lifecycle.on.reserve(async (turn, input) => {
      const previous = await turn.state();
      if (previous.fence && previous.fence !== input.fence && previous.expiresAt > input.issuedAt) {
        throw new Error('Browser actor already has an active lease.');
      }
      const epoch = previous.epoch + 1;
      await turn.setState({ ...previous, epoch, fence: input.fence, expiresAt: input.expiresAt });
      return { epoch, ...(previous.profile ? { profile: previous.profile } : {}) };
    });
    lifecycle.on.release(async (turn, { fence }) => {
      const previous = await turn.state();
      if (previous.fence !== fence) return { released: false };
      await turn.setState({ epoch: previous.epoch, expiresAt: 0, ...(previous.profile ? { profile: previous.profile } : {}) });
      return { released: true };
    });
    lifecycle.on.checkpoint(async (turn, input) => {
      const previous = await turn.state();
      if (previous.fence !== input.fence || previous.expiresAt <= input.at || input.profile.expiresAt <= input.at) {
        throw new Error('The browser checkpoint lease is stale.');
      }
      await turn.setState({ ...previous, profile: input.profile });
      return previous.profile ? { previous: previous.profile } : {};
    });
    lifecycle.on.revokeProfile(async (turn, { at }) => {
      const previous = await turn.state();
      if (previous.fence && previous.expiresAt > at) throw new Error('Close the active browser lease before revoking its retained profile.');
      await turn.setState({ epoch: previous.epoch, expiresAt: 0 });
      return previous.profile ? { profile: previous.profile } : {};
    });
    options.identity.can(lifecycle.reserve, lifecycle.release, lifecycle.checkpoint, lifecycle.revokeProfile);
    const idle = new Map<string, BrowserBetweenLeases>();
    function takeIdle(key: string, checkpoint?: string) {
      const entry = idle.get(key);
      if (!entry || checkpoint && entry.checkpoint !== checkpoint) return;
      idle.delete(key);
      clearTimeout(entry.expiry);
      return entry;
    }
    async function destroyIdle(entry: BrowserBetweenLeases | undefined) {
      if (entry) try { await entry.egress.close(); } finally { await entry.context.close(); }
    }
    return (key: string) => {
      const reference = lifecycle.reference(key);
      const calls = lifecycle.hydrate(reference);
      async function connect(request: BrowserConnectOptions): Promise<BrowserProtocolLease> {
        const issuedAt = Date.now();
        const expiresAt = Math.min(request.egress.expiresAt, request.profile?.expiresAt ?? Infinity, issuedAt + maximumLeaseMs);
        if (!request.egress.policy || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt) {
          throw new Error('Browser actor requires a current egress policy.');
        }
        const grant = Object.freeze({
          policy: request.egress.policy,
          expiresAt,
          destinations: copyDestinations(request.egress.destinations),
          authorize: request.egress.authorize.bind(request.egress),
        });
        if (egressGateway.scope === 'isolated' && (!host.capabilities.egressEnforced || host.capabilities.isolation === 'none')) {
          throw new Error('The selected process host cannot enforce isolated browser egress.');
        }
        const checkpoints = options.checkpoints;
        const profile = checkedProfile(request.profile, grant, checkpoints, egressGateway.scope);
        const mode = request.mode ?? 'dom';
        const source = profile && egressGateway.checksEachRequest ? JSON.stringify([
          profile.origin, profile.expiresAt, mode, request.protocol, grant.policy,
          grant.destinations.map(({ hostname, port }) => `${hostname}:${port}`).sort(),
        ]) : undefined;
        const candidates = selectedEngines().filter(({ descriptor }) => descriptor.protocols.includes(request.protocol)
          && descriptor.modes.includes(mode) && (request.allowedEngines?.includes(descriptor.kind) ?? true)
          && (!profile || descriptor.originProfileCheckpoint));
        if (!candidates.length) throw new Error('No qualified browser engine supports the requested profile.');
        const fence = randomUUID();
        let reserved = false;
        let egress: BrowserEgressLease | undefined;
        let connection: BrowserEngineConnection | undefined;
        let authorization: ReturnType<typeof recheckEgress> | undefined;
        let selected: BrowserEngineProvider | undefined;
        let checkpointKey: string | undefined;
        let parkedCheckpoint: string | undefined;
        let closing: Promise<void> | undefined;
        let saving: Promise<void> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const close = () => closing ??= (async () => {
          clearTimeout(timer);
          authorization?.select(undefined);
          await saving?.catch(() => undefined);
          try {
            if (source && profile && checkpointKey && selected && egress && authorization && connection?.park && profile.expiresAt > Date.now()) {
              const context = await connection.park();
              const previous = takeIdle(reference.key);
              await destroyIdle(previous);
              const expiry = setTimeout(() => { void destroyIdle(takeIdle(reference.key, checkpointKey)).catch(() => undefined); },
                Math.min(profile.expiresAt - Date.now(), 2_147_483_647));
              expiry.unref();
              idle.set(reference.key, { source, engine: selected, checkpoint: checkpointKey, context, egress, authorization, expiry });
              parkedCheckpoint = checkpointKey;
              egress = undefined;
              connection = undefined;
            }
          } finally {
            try { await egress?.close(); } finally {
              try { await connection?.close(); } finally {
                const released = reserved && (await calls.release({ fence })).released;
                if (!released && parkedCheckpoint) await destroyIdle(takeIdle(reference.key, parkedCheckpoint));
              }
            }
          }
        })();
        try {
          for (const engine of candidates) {
            if (Date.now() >= expiresAt) throw new Error('The browser lease expired during startup.');
            const { epoch, profile: retained } = await calls.reserve({ fence, issuedAt: Date.now(), expiresAt });
            reserved = true;
            const actor = { id: lifecycle.id, key: reference.key, epoch, fence };
            if (retained && !profile) throw new Error('This browser actor requires its retained-profile scope.');
            const descriptor = engine.descriptor;
            if (retained && (retained.kind !== descriptor.kind || retained.version !== descriptor.version
              || retained.artifactDigest !== descriptor.artifactDigest)) continue;
            const scope: BrowserProfileScope | undefined = profile && { actor: { id: `${application.name}/${actor.id}`, key: actor.key }, origin: profile.origin, engine: descriptor };
            const entry = takeIdle(reference.key);
            if (entry && retained && retained.key === entry.checkpoint && retained.expiresAt > Date.now()
              && entry.source === source && entry.engine === engine) {
              try {
                entry.authorization.select(grant);
                connection = await entry.context.reopen(expiresAt);
                egress = entry.egress;
                authorization = entry.authorization;
              } catch (error) {
                entry.authorization.select(undefined);
                await destroyIdle(entry);
                if (!(error instanceof BrowserEngineUnavailable)) throw error;
              }
            } else {
              await destroyIdle(entry);
            }
            const snapshot = !connection && retained && scope && checkpoints ? await checkpoints.load(scope, retained) : undefined;
            try {
              if (!connection) {
                authorization = source && profile ? recheckEgress(grant, profile.expiresAt) : undefined;
                egress = await egressGateway.open({ actor, grant: authorization?.grant ?? grant });
                connection = await engine.open({ runtime: host, actor, egress, protocol: request.protocol, mode, scripts: options.scripts ?? 'none', expiresAt,
                  ...(profile ? { profile: { origin: profile.origin, ...(snapshot ? { state: snapshot } : {}), ...(source ? { keepContext: true } : {}) } } : {}),
                });
              }
            } catch (cause) {
              if (retained || !(cause instanceof BrowserEngineUnavailable)) throw cause;
              await egress?.close();
              egress = undefined;
              continue;
            } finally {
              snapshot?.fill(0);
            }
            if (Date.now() >= expiresAt) throw new Error('The browser lease expired during startup.');
            selected = engine;
            const lease = Object.freeze({ actor: reference, epoch, protocol: request.protocol, engine: engine.descriptor, expiresAt,
              ...(connection?.defaultUserAgent ? { defaultUserAgent: connection.defaultUserAgent } : {}) });
            const active = connection;
            const checkpoint = profile && scope && checkpoints && active.captureProfile ? async () => {
              if (closing || Date.now() >= expiresAt) throw new Error('The browser checkpoint lease is stale.');
              if (saving) return saving;
              saving = (async () => {
                const state = await active.captureProfile?.();
                if (!state) throw new Error('The engine did not capture the browser profile.');
                let saved: Awaited<ReturnType<BrowserProfileCheckpoints['save']>>;
                try { saved = await checkpoints.save(scope, state, profile.expiresAt); } finally { state.fill(0); }
                let previous: typeof saved | undefined;
                try { ({ previous } = await calls.checkpoint({ fence, at: Date.now(), profile: saved })); } catch (error) {
                  await checkpoints.delete(saved);
                  throw error;
                }
                if (previous) await checkpoints.delete(previous);
                checkpointKey = saved.key;
              })();
              try { await saving; } finally { saving = undefined; }
            } : undefined;
            if (profile && !checkpoint) throw new Error('The selected engine cannot checkpoint its profile.');
            timer = setTimeout(() => { void close().catch(() => undefined); }, expiresAt - Date.now());
            timer.unref();
            return Object.freeze({ reference: lease, useEndpoint: <T>(use: (address: string) => T | Promise<T>) => active.useEndpoint(use),
              ...(checkpoint ? { checkpoint } : {}), close });
          }
          throw new Error('No qualified browser engine could start.');
        } catch (cause) {
          try { await close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], 'Browser start and cleanup failed.'); }
          throw cause;
        }
      }
      return Object.freeze({
        reference,
        connect,
        async revokeProfile() {
          const { profile } = await calls.revokeProfile({ at: Date.now() });
          if (profile) try { await destroyIdle(takeIdle(reference.key, profile.key)); } finally { await options.checkpoints?.delete(profile); }
        },
        async using<TClient, TResult>(request: BrowserConnectOptions, adapter: BrowserClientAdapter<TClient>, run: (client: TClient) => TResult | Promise<TResult>): Promise<TResult> {
          const lease = await connect(request);
          try { return await adapter.using(lease, run); } finally { await lease.close(); }
        },
      });
    };
  };
  return defineApplicationModule(definition, { name: `browser:${id}`, install: definition });
}
