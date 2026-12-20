import type { ApplicationSatelliteMe, ApplicationSatelliteMirror, ApplicationSatelliteMirrorOptions } from '@archimancy/archimancy';
import type { SatelliteMirrorStore } from './mirror.js';
import { SatelliteHubUnreachable } from './tether.js';

/**
 * The satellite side of `context.hub` and `sat.hub` (design 3.2, 3.2.1).
 *
 * The compiler generates one stubs object per satellite build, holding only
 * the hub members the satellite references, so the bundle carries no hub
 * server code. A stub call goes through the installed hub call channel and is
 * authorized on the hub as the install. Offline it fails fast with
 * `SatelliteHubUnreachable`; nothing queues.
 */

const stubsBrand = Symbol.for('archimancy.satellite.hub-stubs');
const meReader = Symbol.for('archimancy.satellite.me');
const mirrorDeclarer = Symbol.for('archimancy.satellite.mirror');
const stubMemberSymbol = Symbol.for('archimancy.satellite.hub-stub-member');

/** One remote call to a hub member. Stage C carries it over the satellite server's `context.hub` route. */
export interface SatelliteHubCall {
  readonly member: string;
  readonly input: unknown;
}

/** Transport for hub calls. Throws `SatelliteHubUnreachable` (or any network error) when the hub can't be reached. */
export interface SatelliteHubCallChannel {
  call(request: SatelliteHubCall): Promise<unknown>;
}

export interface SatellitePulledSubscriptionRegistration {
  readonly kind: 'applicationSatellitePulledSubscription';
  readonly id: string;
  readonly member: string;
  readonly predicate?: (event: never, scope: { readonly me: ApplicationSatelliteMe }) => boolean;
  readonly options: object;
  readonly handler: (event: never, context: never) => unknown;
}

export interface SatelliteMirrorRegistration {
  readonly kind: 'applicationSatelliteMirror';
  readonly id: string;
  readonly member: string;
  readonly scope?: 'shared' | 'workspace' | 'site';
  readonly keyOf?: (event: never) => string;
}

interface InstalledHub {
  readonly channel?: SatelliteHubCallChannel;
  readonly me: ApplicationSatelliteMe;
  readonly mirrorStore?: SatelliteMirrorStore;
  unreachableSince?: string;
}

let installed: InstalledHub | undefined;
const subscriptions = new Map<string, SatellitePulledSubscriptionRegistration>();
const mirrors = new Map<string, SatelliteMirrorRegistration>();

/**
 * Binds the hub channel and the install identity for this process. The
 * generated satellite entry calls it once, before the runtime starts.
 */
export function installSatelliteHub(options: { readonly channel?: SatelliteHubCallChannel; readonly me: ApplicationSatelliteMe; readonly mirrorStore?: SatelliteMirrorStore }): () => void {
  if (installed) throw new Error('SATELLITE_HUB_ALREADY_INSTALLED: one satellite runs per process.');
  const current: InstalledHub = {
    me: Object.freeze({ ...options.me }),
    ...(options.channel ? { channel: options.channel } : {}),
    ...(options.mirrorStore ? { mirrorStore: options.mirrorStore } : {}),
  };
  installed = current;
  return () => {
    if (installed === current) installed = undefined;
  };
}

/** `context.me`: the install's identity, from its certificate. */
export function satelliteMe(): ApplicationSatelliteMe {
  if (!installed) throw new Error('SATELLITE_HUB_NOT_INSTALLED: context.me is available only inside a running satellite.');
  return installed.me;
}

/** Pulled subscriptions this satellite declared, for the pull loop (stage C) and the manifest check. */
export function satellitePulledSubscriptions(): readonly SatellitePulledSubscriptionRegistration[] {
  return [...subscriptions.values()];
}

/** Mirrored hub sources this satellite declared, for the mirror sync loop (G14). */
export function satelliteMirrors(): readonly SatelliteMirrorRegistration[] {
  return [...mirrors.values()];
}

async function callHub(member: string, input: unknown): Promise<unknown> {
  const hub = installed;
  const since = () => {
    if (hub) hub.unreachableSince ??= new Date().toISOString();
    return hub?.unreachableSince ?? new Date(0).toISOString();
  };
  if (!hub?.channel) throw new SatelliteHubUnreachable(member, since());
  try {
    const result = await hub.channel.call({ member, input });
    delete hub.unreachableSince;
    return result;
  } catch (error) {
    if (error instanceof SatelliteHubUnreachable) {
      hub.unreachableSince ??= error.since;
      throw error;
    }
    if (isTransportFailure(error)) throw new SatelliteHubUnreachable(member, since(), { cause: error });
    throw error;
  }
}

function isTransportFailure(error: unknown): boolean {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  return error instanceof TypeError || (typeof code === 'string' && /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UND_ERR_)/u.test(code));
}

function namedHandler(handler: unknown, member: string): string {
  const name = typeof handler === 'function' ? handler.name : '';
  if (!name || name === 'anonymous') throw new Error(`SATELLITE_SUBSCRIPTION_HANDLER_UNNAMED: the handler pulled from hub member ${member} must be a named function, so its subscription id is stable.`);
  return name;
}

function source(satellite: string, member: string, predicate?: SatellitePulledSubscriptionRegistration['predicate']) {
  return Object.freeze({
    where(next: NonNullable<SatellitePulledSubscriptionRegistration['predicate']>) {
      if (typeof next !== 'function' || !next.name) throw new Error(`SATELLITE_PREDICATE_UNNAMED: where(...) on hub member ${member} takes a named function.`);
      if (predicate) throw new Error(`SATELLITE_PREDICATE_DUPLICATE: hub member ${member} already has a predicate; combine them in one named function.`);
      return source(satellite, member, next);
    },
    onEvent(optionsOrHandler: object, maybeHandler?: SatellitePulledSubscriptionRegistration['handler']) {
      // typecast: onEvent takes (handler) or (options, handler); one of them is the handler.
      const handler = (typeof optionsOrHandler === 'function' ? optionsOrHandler : maybeHandler) as SatellitePulledSubscriptionRegistration['handler'];
      const options = typeof optionsOrHandler === 'function' ? {} : optionsOrHandler;
      const id = `${satellite}.${namedHandler(handler, member)}`;
      if (subscriptions.has(id)) throw new Error(`SATELLITE_SUBSCRIPTION_ID_CONFLICT: satellite ${satellite} declares two pulled subscriptions with id ${id}.`);
      const registration: SatellitePulledSubscriptionRegistration = Object.freeze({
        kind: 'applicationSatellitePulledSubscription', id, member, options, handler, ...(predicate ? { predicate } : {}),
      });
      subscriptions.set(id, registration);
      return Object.freeze({ kind: registration.kind, id, member });
    },
  });
}

/**
 * The generated stubs object for one satellite: each referenced member is a
 * remote call that also carries `where` and `onEvent` for pulled sources.
 * Which use is legal for which member is checked by the compiler against the
 * hub (pass 2), not here.
 */
export function satelliteHubStubs(satellite: string, members: readonly string[]): Readonly<Record<string, unknown>> {
  const stubs: Record<string | symbol, unknown> = {};
  for (const member of members) {
    const call = (input: unknown) => callHub(member, input);
    Object.defineProperty(call, 'name', { value: member });
    const stub = Object.assign(call, source(satellite, member));
    Object.defineProperty(stub, stubMemberSymbol, { value: member, enumerable: false });
    stubs[member] = Object.freeze(stub);
  }
  Object.defineProperty(stubs, stubsBrand, { value: true, enumerable: false });
  // `sat.me()` reads the running install's identity through the stubs.
  Object.defineProperty(stubs, meReader, { value: satelliteMe, enumerable: false });
  // `sat.mirror(sat.hub.Source, options)` registers a local replicated mirror (G14).
  Object.defineProperty(stubs, mirrorDeclarer, {
    value: (target: unknown, options?: ApplicationSatelliteMirrorOptions): ApplicationSatelliteMirror => {
      const member = target && (typeof target === 'object' || typeof target === 'function')
        ? Reflect.get(target, stubMemberSymbol)
        : undefined;
      if (typeof member !== 'string' || !member) {
        throw new Error('SATELLITE_MIRROR_SOURCE_INVALID: sat.mirror(...) takes a hub source (sat.hub.<Source>).');
      }
      const id = `${satellite}.mirror.${member}`;
      const registration: SatelliteMirrorRegistration = Object.freeze({
        kind: 'applicationSatelliteMirror',
        id,
        member,
        ...(options?.scope ? { scope: options.scope } : {}),
        // typecast: mirror key extractor is typed by the caller's event contract.
        ...(options?.key ? { keyOf: options.key as (event: never) => string } : {}),
      });
      mirrors.set(id, registration);
      const requireStore = () => {
        if (!installed?.mirrorStore) throw new Error(`SATELLITE_MIRROR_STORE_NOT_INSTALLED: mirror ${id} requires a running satellite mirror store.`);
        return installed.mirrorStore;
      };
      return Object.freeze({
        kind: 'applicationSatelliteMirror' as const,
        id,
        member,
        ...(options?.scope ? { scope: options.scope } : {}),
        get: (key: string) => requireStore().get(id, key),
        list: () => requireStore().list(id),
        count: () => requireStore().count(id),
      });
    },
    enumerable: false,
  });
  // typecast: the stubs object is frozen as the read-only member map.
  return Object.freeze(stubs) as Readonly<Record<string, unknown>>;
}

/** @internal Test isolation between satellites in one process. */
export function resetSatelliteHub(): void {
  installed = undefined;
  subscriptions.clear();
  mirrors.clear();
}
