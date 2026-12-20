// typecast-file-boundary: the satellite construct extends the ordinary application builder with two non-enumerable descriptors.
import { getApplicationOperationContract } from '@archimancy/client';
import type { ApplicationPermissionBinding, ApplicationRoleBinding } from './application-authority.js';
import { is, Table } from 'drizzle-orm';
import { app, applicationGraphFor, applicationIncludedModuleNames, type KubernetesApplicationBuilder } from './application-builder.js';
import { type ApplicationProviderImplementation, Database, TransactionalDatabase } from './application-providers.js';
import type { ApplicationModuleReference } from './application-modules.js';
import { applicationSatelliteSourceOf } from './application-satellite-events.js';
import type { ApplicationCatalogEvent, ApplicationCatalogEventFor, ApplicationEventProducer, ApplicationEventProducerEvents, ApplicationEventSelectionBinding } from './application-event-catalog.js';
import type { ApplicationStreamProcessContext, ApplicationStreamProcessOptions, ApplicationStreamProcessorBinding, ApplicationStreamScheduleTargets, ApplicationStreamTaskTargets } from './application-reactive.js';
import type { EventDefinition } from './dsl.js';

/**
 * Satellites (design 01): an application from the hub's own repository that
 * runs on a machine the hub doesn't own, with the hub as context.
 *
 * `satellite(hub, name, { role, scope })` returns an ordinary application
 * builder plus `hub`, the hub's members as tree-shaken remote stubs. The
 * compiler builds a satellite from its generated entry, which replaces the
 * hub members module with those stubs; evaluating a satellite file any other
 * way (for example importing it from the hub) is refused, because it would
 * pull the hub's server code into the satellite or the satellite into the hub.
 */

/** Hub trusted-context keys for the install's workspace and, optionally, site. */
export interface ApplicationSatelliteScope {
  readonly workspace?: string;
  readonly site?: string;
}

export interface ApplicationSatelliteOptions {
  /** The hub role every operator of this satellite holds. It caps the inferred grant. */
  readonly role: ApplicationRoleBinding | ApplicationSatelliteHubRoleReference;
  readonly scope?: ApplicationSatelliteScope;
  /** The satellite's runtime; `applicationSatelliteRuntime()` by default. Tests inject another. */
  readonly runtime?: ApplicationSatelliteRuntime;
}

/**
 * The satellite's runtime as the declaration sees it: one injected
 * dependency whose store holds the satellite's models. The rest of the
 * runtime (executor, outbox, relay, pulls) is `@archimancy/runtime-satellite`,
 * which the generated entry imports and composes from use.
 */
export interface ApplicationSatelliteRuntime {
  readonly store: ApplicationProviderImplementation<typeof TransactionalDatabase>;
}

/** The one supported runtime: `@archimancy/runtime-satellite` on Bun, its store embedded PostgreSQL (PGlite). */
export function applicationSatelliteRuntime(): ApplicationSatelliteRuntime {
  return Object.freeze({ store: Database.postgres.pglite() });
}

/** The role as the satellite build sees it: a name in the hub, never the hub's role module. */
export interface ApplicationSatelliteHubRoleReference {
  readonly kind: 'applicationSatelliteHubRole';
  /** The role's export name in the hub module that declares it. */
  readonly export: string;
}

/** `context.me`: who this install is (design 2.0, 3.6.1). Never from a payload. */
export interface ApplicationSatelliteMe {
  readonly install: {
    readonly id: string;
    readonly release: string;
    readonly labels: Readonly<Record<string, string>>;
    readonly timezone: string;
  };
  readonly operator: { readonly id: string; readonly kind: string; readonly role: string };
  /** The install's workspace value, read from the trusted context through `scope.workspace`. */
  readonly workspace?: string;
  /** The install's site value, read from the trusted context through `scope.site`. */
  readonly site?: string;
}

/**
 * What a satellite's handlers get beside the framework context: the hub as
 * typed remote calls and the install's identity. They are part of the
 * handler types the satellite's own declarations return (`sat.events`,
 * `sat.hub`), so they are required there and never appear on a hub's handlers.
 */
export interface ApplicationSatelliteHandlerContext<THub> {
  readonly hub: ApplicationSatelliteHub<THub>;
  readonly me: ApplicationSatelliteMe;
}

/** A stream handler whose context carries `TContext` in place of the framework's members of the same names. */
export type ApplicationContextualStreamProcessHandler<
  TEvent extends object,
  TContext extends object,
  TSchedules extends ApplicationStreamScheduleTargets = Readonly<Record<never, never>>,
  TTasks extends ApplicationStreamTaskTargets = Readonly<Record<never, never>>,
> = (payload: TEvent, context: Omit<ApplicationStreamProcessContext<TSchedules, TTasks>, keyof TContext> & TContext) => void | Promise<void>;

/** An event selection whose `onEvent` handlers get `TContext`; otherwise the ordinary selection. */
export interface ApplicationContextualEventSelection<TEvent extends ApplicationCatalogEvent, TContext extends object>
  extends Omit<ApplicationEventSelectionBinding<TEvent>, 'where' | 'onEvent'> {
  where<TNarrow extends TEvent>(predicate: (event: TEvent) => event is TNarrow): ApplicationContextualEventSelection<TNarrow, TContext>;
  where(predicate: (event: TEvent) => boolean): ApplicationContextualEventSelection<TEvent, TContext>;
  onEvent<TSchedules extends ApplicationStreamScheduleTargets = Readonly<Record<never, never>>, TTasks extends ApplicationStreamTaskTargets = Readonly<Record<never, never>>>(
    handler: ApplicationContextualStreamProcessHandler<TEvent, TContext, TSchedules, TTasks>,
  ): ApplicationStreamProcessorBinding<TEvent, TSchedules, TTasks>;
  onEvent<TSchedules extends ApplicationStreamScheduleTargets = Readonly<Record<never, never>>, TTasks extends ApplicationStreamTaskTargets = Readonly<Record<never, never>>>(
    options: ApplicationStreamProcessOptions<TSchedules, TTasks>,
    handler: ApplicationContextualStreamProcessHandler<TEvent, TContext, TSchedules, TTasks>,
  ): ApplicationStreamProcessorBinding<TEvent, TSchedules, TTasks>;
}

/** The event catalog of an application whose handlers get `TContext`. */
export interface ApplicationContextualEventCatalog<TContext extends object> {
  of<const TEvents extends readonly EventDefinition<object, string>[]>(...events: TEvents): ApplicationContextualEventSelection<ApplicationCatalogEventFor<TEvents[number]>, TContext>;
  from<const TProducers extends readonly ApplicationEventProducer[]>(...producers: TProducers): ApplicationContextualEventSelection<ApplicationCatalogEventFor<ApplicationEventProducerEvents<TProducers[number]>>, TContext>;
  all(): ApplicationContextualEventSelection<ApplicationCatalogEvent, TContext>;
}

/** A pulled hub source (design 3.4, 3.6.3). The hub applies scope; the predicate only narrows. */
export interface ApplicationSatelliteHubSource<TEvent extends ApplicationCatalogEvent, TContext extends object = Readonly<Record<never, never>>> {
  where(predicate: (event: TEvent, scope: { readonly me: ApplicationSatelliteMe }) => boolean): ApplicationSatelliteHubSource<TEvent, TContext>;
  onEvent(handler: ApplicationContextualStreamProcessHandler<TEvent, TContext>): ApplicationSatellitePulledSubscription;
  onEvent(options: ApplicationStreamProcessOptions, handler: ApplicationContextualStreamProcessHandler<TEvent, TContext>): ApplicationSatellitePulledSubscription;
}

export interface ApplicationSatellitePulledSubscription {
  readonly kind: 'applicationSatellitePulledSubscription';
  /** `<satellite>.<handler name>`: stable across releases, so the hub-side cursor survives predicate changes. */
  readonly id: string;
  readonly member: string;
}

/** Options for `sat.mirror(sat.hub.Source, options)` (design 3.4, G14). */
export interface ApplicationSatelliteMirrorOptions<TEvent extends ApplicationCatalogEvent = ApplicationCatalogEvent> {
  /** Optional explicit scope assertion (`'shared'` refuses mirroring a tenant-scoped hub source). */
  readonly scope?: 'shared' | 'workspace' | 'site';
  /** Optional row key extractor; defaults to the lifecycle row's `id` or the event's `partitionKey`. */
  readonly key?: (event: TEvent) => string;
}

/** A hub-to-satellite replicated read model (design 3.4, 3.6.3, G14). */
export interface ApplicationSatelliteMirror<TValue = Record<string, unknown>> {
  readonly kind: 'applicationSatelliteMirror';
  readonly id: string;
  readonly member: string;
  readonly scope?: 'shared' | 'workspace' | 'site';
  get(key: string): Promise<TValue | undefined>;
  list(): Promise<readonly TValue[]>;
  count(): Promise<number>;
}

/** One hub member as a satellite reaches it: a remote call, or a pulled source whose handlers get `TContext`. */
export type ApplicationSatelliteHubMember<TMember, TContext extends object = Readonly<Record<never, never>>> =
  TMember extends ApplicationEventSelectionBinding<infer TEvent> ? ApplicationSatelliteHubSource<TEvent, TContext>
    : TMember extends (input: infer TInput, ...rest: never[]) => infer TResult ? (input: TInput) => Promise<Awaited<TResult>>
      : never;

/** The hub's members module as remote stubs. Values that aren't operations, queries or sources don't appear. */
export type ApplicationSatelliteHub<THub, TContext extends object = Readonly<Record<never, never>>> = {
  readonly [K in keyof THub as ApplicationSatelliteHubMember<THub[K]> extends never ? never : K]: ApplicationSatelliteHubMember<THub[K], TContext>;
};

/** A hub member reached through `context.hub` where the context isn't a satellite's: untyped, still a remote call. */
export type ApplicationSatelliteUntypedHubCall = (input?: unknown) => Promise<unknown>;

/**
 * `hub` and `me` on framework contexts every runtime constructs (HTTP,
 * schedules, stream processors): present only in a running satellite, so
 * optional and untyped here. A satellite's own declarations type them
 * (`ApplicationSatelliteHandlerContext`).
 */
export interface ApplicationSatelliteHubContext {
  readonly hub?: Readonly<Record<string, ApplicationSatelliteUntypedHubCall>>;
  readonly me?: ApplicationSatelliteMe;
}

/** `me` on every handler context, including operations, which may not call the hub (design 3.2.1). */
export interface ApplicationSatelliteIdentityContext {
  readonly me?: ApplicationSatelliteMe;
}

declare module './application-reactive.js' {
  interface ApplicationStreamProcessContext<TSchedules extends ApplicationStreamScheduleTargets = Readonly<Record<never, never>>, TTasks extends ApplicationStreamTaskTargets = Readonly<Record<never, never>>> extends ApplicationSatelliteHubContextMembers {}
}
declare module './application-http.js' {
  interface ApplicationHttpContext extends ApplicationSatelliteHubContextMembers {}
}
declare module './application-schedule.js' {
  interface ApplicationScheduleContext extends ApplicationSatelliteHubContextMembers {}
}
declare module './application-models.js' {
  interface ApplicationModelCommandContext<TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>> extends ApplicationSatelliteIdentityContextMembers {}
}

/** Interface forms of the two context types, for interface merging. */
export interface ApplicationSatelliteHubContextMembers extends ApplicationSatelliteHubContext {}
export interface ApplicationSatelliteIdentityContextMembers extends ApplicationSatelliteIdentityContext {}

export interface ApplicationSatelliteDescriptor {
  readonly name: string;
  readonly role: ApplicationSatelliteHubRoleReference | { readonly kind: 'applicationRole'; readonly id: string; readonly name: string };
  readonly scope: ApplicationSatelliteScope;
}

export type ApplicationSatellite<THub> = Omit<KubernetesApplicationBuilder, 'events'> & {
  /** Who this install is (design 2.0), from its certificate: for code that runs outside a handler, such as a module's register functions. */
  me(): ApplicationSatelliteMe;
  /** Replicates a `forSatellites` hub source into a local offline-readable mirror table (design 3.4, G14). */
  mirror<TEvent extends ApplicationCatalogEvent>(
    source: ApplicationSatelliteHubSource<TEvent, ApplicationSatelliteHandlerContext<THub>>,
    options?: ApplicationSatelliteMirrorOptions<TEvent>,
  ): ApplicationSatelliteMirror;
  /** The satellite's own events; their handlers get the typed hub and `me`. */
  readonly events: ApplicationContextualEventCatalog<ApplicationSatelliteHandlerContext<THub>>;
  /** Hub members for declarations: `sat.hub.Source.onEvent(...)`, or handles in a plain options record. */
  readonly hub: ApplicationSatelliteHub<THub, ApplicationSatelliteHandlerContext<THub>>;
  readonly satellite: ApplicationSatelliteDescriptor;
};

export class ApplicationSatelliteError extends Error {
  constructor(readonly code: 'SATELLITE_UNTRANSFORMED' | 'SATELLITE_INVALID', message: string) {
    super(`${code}: ${message}`);
    this.name = 'ApplicationSatelliteError';
  }
}

/** Brand carried by the generated hub stubs (`@archimancy/runtime-satellite/hub`). */
export const applicationSatelliteHubStubsBrand: unique symbol = Symbol.for('archimancy.satellite.hub-stubs') as never;

/** On the generated stubs: reads the running install's identity. */
export const applicationSatelliteMeReader: unique symbol = Symbol.for('archimancy.satellite.me') as never;

/** On the generated stubs: declares a replicated hub-to-satellite mirror (G14). */
export const applicationSatelliteMirrorDeclarer: unique symbol = Symbol.for('archimancy.satellite.mirror') as never;

/** True for the builder `satellite(...)` returns. */
export function isApplicationSatellite(value: unknown): value is object {
  return Boolean(value && typeof value === 'object' && Reflect.has(value, 'satellite') && isApplicationSatelliteHubStubs(Reflect.get(value, 'hub')));
}

export function isApplicationSatelliteHubStubs(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, applicationSatelliteHubStubsBrand) === true);
}

const satelliteNamePattern = /^[a-z][a-z0-9-]{0,62}$/u;
const reservedScopeKeys = new Set(['satellite', 'install']);

/**
 * Declares a satellite of `hub`. `hub` is the hub's members module (an ES
 * namespace import); the satellite build replaces it with remote stubs.
 */
export function satellite<THub extends object>(hub: THub, name: string, options: ApplicationSatelliteOptions): ApplicationSatellite<THub> {
  if (!isApplicationSatelliteHubStubs(hub)) {
    throw new ApplicationSatelliteError('SATELLITE_UNTRANSFORMED',
      `satellite ${name} was evaluated with the hub's members module itself. Satellites run only from their generated entry, `
      + 'and the hub refers to a satellite by name, never by import.');
  }
  if (!satelliteNamePattern.test(name)) throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite name ${JSON.stringify(name)} must be lowercase letters, digits and dashes.`);
  const role = options.role;
  if (!role || (role.kind !== 'applicationRole' && role.kind !== 'applicationSatelliteHubRole')) {
    throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite ${name} needs the hub role its operators hold.`);
  }
  const scope = options.scope ?? {};
  for (const [key, value] of Object.entries(scope)) {
    if (key !== 'workspace' && key !== 'site') throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite ${name} scope accepts only workspace and site, not ${key}.`);
    if (typeof value !== 'string' || !value.trim() || reservedScopeKeys.has(value)) {
      throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite ${name} scope.${key} must name a hub trusted-context key other than satellite or install.`);
    }
  }
  if (scope.site && !scope.workspace) throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite ${name} scope.site needs scope.workspace.`);
  const descriptor: ApplicationSatelliteDescriptor = Object.freeze({
    name,
    role: role.kind === 'applicationRole' ? Object.freeze({ kind: role.kind, id: role.id, name: role.name }) : Object.freeze({ ...role }),
    scope: Object.freeze({ ...scope }),
  });
  const application = app(name);
  withRuntimeStore(application, options.runtime ?? applicationSatelliteRuntime());
  Object.defineProperty(application, 'hub', { value: hub, enumerable: false, configurable: false });
  Object.defineProperty(application, 'satellite', { value: descriptor, enumerable: false, configurable: false });
  const readMe = Reflect.get(hub, applicationSatelliteMeReader);
  Object.defineProperty(application, 'me', {
    value: () => {
      if (typeof readMe !== 'function') throw new ApplicationSatelliteError('SATELLITE_UNTRANSFORMED', `satellite ${name}'s hub stubs carry no install identity.`);
      return readMe() as ApplicationSatelliteMe;
    },
    enumerable: false, configurable: false,
  });
  const declareMirror = Reflect.get(hub, applicationSatelliteMirrorDeclarer);
  Object.defineProperty(application, 'mirror', {
    value: (source: unknown, mirrorOptions?: ApplicationSatelliteMirrorOptions) => {
      if (typeof declareMirror !== 'function') throw new ApplicationSatelliteError('SATELLITE_UNTRANSFORMED', `satellite ${name}'s hub stubs carry no mirror declarer.`);
      return declareMirror(source, mirrorOptions) as ApplicationSatelliteMirror;
    },
    enumerable: false, configurable: false,
  });
  return application as ApplicationSatellite<THub>;
}

/** The database a satellite's models get: its runtime's store, with migrations in the satellite's `migrations` directory. */
export const applicationSatelliteLocalDatabase = Object.freeze({ name: 'local', migrations: './migrations' });

/**
 * A satellite's models land in its runtime's store. The first model declared
 * without a database binds `local` on the runtime's store; a database the
 * satellite binds itself replaces it.
 */
function withRuntimeStore(application: KubernetesApplicationBuilder, runtime: ApplicationSatelliteRuntime): void {
  const declareModel = application.model.bind(application);
  const { database } = application;
  let explicit = false;
  let local: ReturnType<typeof database.bind> | undefined;
  const registrar = Object.freeze({
    ...database,
    postgres: ((...args: Parameters<typeof database.postgres>) => { explicit = true; return database.postgres(...args); }) as typeof database.postgres,
    bind: ((...args: Parameters<typeof database.bind>) => { explicit = true; return database.bind(...args); }) as typeof database.bind,
  });
  const model = (target: unknown, options?: { readonly database?: unknown }) => {
    if (explicit || options?.database !== undefined || !is(target, Table)) return Reflect.apply(declareModel, application, [target, options]);
    local ??= database.bind(applicationSatelliteLocalDatabase.name, {
      provider: application.provide(TransactionalDatabase.named(applicationSatelliteLocalDatabase.name), runtime.store),
      schema: {},
      migrations: applicationSatelliteLocalDatabase.migrations,
    });
    return Reflect.apply(declareModel, application, [target, { ...options, database: local }]);
  };
  Object.defineProperty(application, 'database', { value: registrar, enumerable: true, configurable: false, writable: false });
  Object.defineProperty(application, 'model', { value: model, enumerable: true, configurable: false, writable: false });
}

// ---------------------------------------------------------------------------
// Hub side (pass 2): the generated role per satellite release (design 3.2, B3).

/** One satellite release as the generated hub module declares it. */
export interface ApplicationSatelliteReleaseDeclaration {
  readonly satellite: string;
  readonly release: string;
  /** The operator role: the ceiling of the grant. */
  readonly role: ApplicationRoleBinding;
  readonly scope: ApplicationSatelliteScope;
  /** Hub members the satellite calls or passes on as handles, by member name. */
  readonly calls: Readonly<Record<string, unknown>>;
  /** Hub members the satellite pulls, by member name, with their subscription ids. */
  readonly pulls: Readonly<Record<string, { readonly member: unknown; readonly subscriptions: readonly string[] }>>;
  /** Hub members the satellite mirrors into a local read table (design 3.4, G14). */
  readonly mirrors?: Readonly<Record<string, { readonly member: unknown; readonly id: string; readonly scope?: 'shared' | 'workspace' | 'site' }>>;
  /** Relayed contracts: the release's relay manifest. */
  readonly emits: readonly { readonly eventId: string; readonly name: string; readonly version: string }[];
  /** Hub modules the satellite's included satellite modules require, by module name. */
  readonly requires?: readonly string[];
}

export interface ApplicationSatelliteGrantEntry {
  readonly member: string;
  readonly use: 'query' | 'operation' | 'pull' | 'mirror' | 'emit';
  /** Operation id for calls; subscription ids for pulls; mirror id for mirrors; event id for emits. */
  readonly target: string | readonly string[];
  /** For calls: the scope binding the operator role gives this member. For emits: `certificate`. For pulls and mirrors: declared at the hub source. */
  readonly scope: unknown;
}

/** One resolved satellite release on the hub, with its inferred grant and generated role. */
export interface ApplicationSatelliteRelease {
  readonly satellite: string;
  readonly release: string;
  readonly operatorRole: string;
  readonly scope: ApplicationSatelliteScope;
  /** `satellite:<name>@<release>`; its can(...) is exactly the grant's calls. Absent when the satellite calls nothing. */
  readonly generatedRole?: string;
  readonly grant: readonly ApplicationSatelliteGrantEntry[];
  /** Contract names the release may relay. */
  readonly relay: readonly string[];
}

export class ApplicationSatelliteGrantError extends Error {
  constructor(readonly code: 'SATELLITE_HUB_MEMBER_UNKNOWN' | 'SATELLITE_HUB_MEMBER_USE_INVALID' | 'SATELLITE_HUB_MEMBER_NOT_GRANTED' | 'SATELLITE_HUB_NOT_FOUND' | 'SATELLITE_SOURCE_UNDECLARED' | 'SATELLITE_MIRROR_SCOPE_MISMATCH' | 'SATELLITE_MODULE_HUB_REQUIREMENT', message: string) {
    super(`${code}: ${message}`);
    this.name = 'ApplicationSatelliteGrantError';
  }
}

interface HubApplication {
  readonly name: string;
  readonly composition: object;
  role(name: string): ApplicationRoleBinding;
  include<TResult>(module: ApplicationModuleReference<TResult>): TResult;
}

function hubApplicationFor(entry: Readonly<Record<string, unknown>>, role: ApplicationRoleBinding): HubApplication {
  const candidates = Object.values(entry).filter((value): value is HubApplication =>
    Boolean(value && typeof value === 'object' && typeof Reflect.get(value, 'role') === 'function' && typeof Reflect.get(value, 'name') === 'string'
      && Reflect.has(value, 'composition')));
  const owner = candidates.find(candidate => role.id === `role:${candidate.name}:${role.name}`);
  if (!owner) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_NOT_FOUND', `the hub entry exports no application that declares role ${role.name}.`);
  return owner;
}

function isEventSelection(value: unknown): boolean {
  return Boolean(value && (typeof value === 'object' || typeof value === 'function') && typeof Reflect.get(value, 'onEvent') === 'function' && typeof Reflect.get(value, 'where') === 'function');
}

/**
 * Declares each satellite release on the hub: checks every member the
 * satellite reaches against the hub, caps the grant at the operator role, and
 * declares the role `satellite:<name>@<release>` whose `can(...)` is exactly
 * the granted calls, each with the scope binding the operator role gives it.
 * Generated hub builds call this after the hub entry has evaluated.
 */
export function declareApplicationSatelliteReleases(
  entry: Readonly<Record<string, unknown>>,
  releases: readonly ApplicationSatelliteReleaseDeclaration[],
): readonly ApplicationSatelliteRelease[] {
  const resolved: ApplicationSatelliteRelease[] = [];
  for (const release of releases) {
    const application = hubApplicationFor(entry, release.role);
    const included = new Set(applicationIncludedModuleNames(application));
    const missing = (release.requires ?? []).filter(name => !included.has(name));
    if (missing.length > 0) {
      throw new ApplicationSatelliteGrantError('SATELLITE_MODULE_HUB_REQUIREMENT', `satellite ${release.satellite} includes a satellite module that needs hub module(s) ${missing.join(', ')}, which hub ${application.name} doesn't include.`);
    }
    const manifest = authorityManifestOf(application);
    const operatorRole = manifest?.roles.find(role => role.id === release.role.id);
    const operatorPermissions = (manifest?.permissions ?? []).filter(permission => operatorRole?.permissionIds.includes(permission.id));
    const grant: ApplicationSatelliteGrantEntry[] = [];
    const granted = new Map<string, (typeof operatorPermissions)[number]>();
    for (const [member, handle] of Object.entries(release.calls)) {
      if (handle === undefined) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_UNKNOWN', `satellite ${release.satellite} reaches hub member ${member}, which the hub members module doesn't export.`);
      const contract = getApplicationOperationContract(handle);
      if (!contract || contract.transport === 'runtime') {
        throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_USE_INVALID', `satellite ${release.satellite} calls hub member ${member}, which isn't a hub query or operation.`);
      }
      // The contract names the permissions that admit it; operation ids in the manifest are URIs, not contract ids.
      const admitting = new Set<string>(contract.authority?.permissionIds ?? []);
      const permissions = operatorPermissions.filter(permission => admitting.has(permission.id));
      if (permissions.length === 0) {
        throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_NOT_GRANTED', `satellite ${release.satellite} calls hub member ${member}, which role ${release.role.name} can never do. `
          + `Add it to ${release.role.name}.can(...) or stop using it.`);
      }
      for (const permission of permissions) granted.set(permission.id, permission);
      grant.push(Object.freeze({ member, use: contract.transport === 'query' ? 'query' as const : 'operation' as const, target: contract.id, scope: permissions.length === 1 ? permissions[0]?.scope : permissions.map(permission => permission.scope) }));
    }
    for (const [member, pull] of Object.entries(release.pulls)) {
      if (pull.member === undefined) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_UNKNOWN', `satellite ${release.satellite} pulls hub member ${member}, which the hub members module doesn't export.`);
      if (!isEventSelection(pull.member)) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_USE_INVALID', `satellite ${release.satellite} pulls hub member ${member}, which isn't an event selection.`);
      const source = applicationSatelliteSourceOf(pull.member as object);
      if (!source) {
        throw new ApplicationSatelliteGrantError('SATELLITE_SOURCE_UNDECLARED', `satellite ${release.satellite} pulls hub member ${member}, which the hub hasn't declared for satellites. `
          + `Declare it with .forSatellites({ scope }) in the hub members module.`);
      }
      grant.push(Object.freeze({ member, use: 'pull' as const, target: Object.freeze([...pull.subscriptions].sort()), scope: source }));
    }
    for (const [member, mirror] of Object.entries(release.mirrors ?? {})) {
      if (mirror.member === undefined) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_UNKNOWN', `satellite ${release.satellite} mirrors hub member ${member}, which the hub members module doesn't export.`);
      if (!isEventSelection(mirror.member)) throw new ApplicationSatelliteGrantError('SATELLITE_HUB_MEMBER_USE_INVALID', `satellite ${release.satellite} mirrors hub member ${member}, which isn't an event selection.`);
      const source = applicationSatelliteSourceOf(mirror.member as object);
      if (!source) {
        throw new ApplicationSatelliteGrantError('SATELLITE_SOURCE_UNDECLARED', `satellite ${release.satellite} mirrors hub member ${member}, which the hub hasn't declared for satellites. `
          + `Declare it with .forSatellites({ scope }) in the hub members module.`);
      }
      if (mirror.scope === 'shared' && source.scope !== 'shared') {
        throw new ApplicationSatelliteGrantError('SATELLITE_MIRROR_SCOPE_MISMATCH', `satellite ${release.satellite} declared a shared public mirror of ${member}, but the hub source is ${source.scope}-scoped and cannot be mirrored publicly.`);
      }
      grant.push(Object.freeze({ member, use: 'mirror' as const, target: mirror.id, scope: source }));
    }
    for (const emit of release.emits) grant.push(Object.freeze({ member: emit.eventId, use: 'emit' as const, target: emit.eventId, scope: 'certificate' }));
    let generatedRole: string | undefined;
    if (granted.size > 0) {
      generatedRole = `satellite:${release.satellite}@${release.release}`;
      const declarations = [...granted.values()];
      const binding = Object.freeze({ kind: 'applicationPermission', name: generatedRole, declarations }) as unknown as ApplicationPermissionBinding;
      application.role(generatedRole).can(binding);
    }
    const entryRelease: ApplicationSatelliteRelease = Object.freeze({
      satellite: release.satellite, release: release.release, operatorRole: release.role.name, scope: release.scope,
      ...(generatedRole ? { generatedRole } : {}),
      grant: Object.freeze(grant.sort((a, b) => a.use.localeCompare(b.use) || a.member.localeCompare(b.member))),
      relay: Object.freeze(release.emits.map(emit => emit.name).sort()),
    });
    resolved.push(entryRelease);
  }
  return Object.freeze(resolved);
}

/**
 * Includes the satellite hub module (design 3.6) in the hub application that
 * owns the declared releases. Generated hub builds call it once, after
 * `declareApplicationSatelliteReleases`, with the module the satellite
 * runtime provides for every live release's relayable contracts.
 */
export function includeApplicationSatelliteHub<TResult>(
  entry: Readonly<Record<string, unknown>>,
  releases: readonly ApplicationSatelliteReleaseDeclaration[],
  hubModule: ApplicationModuleReference<TResult>,
): TResult {
  const owners = new Set(releases.map(release => hubApplicationFor(entry, release.role)));
  const [application] = owners;
  if (!application || owners.size !== 1) {
    throw new ApplicationSatelliteGrantError('SATELLITE_HUB_NOT_FOUND', 'the satellite releases of one hub build must belong to exactly one hub application.');
  }
  return application.include(hubModule);
}

function authorityManifestOf(application: HubApplication) {
  const graph = applicationGraphFor(application.composition);
  const node = graph?.nodes.find(candidate => candidate.kind === 'authorityManifest');
  return node?.kind === 'authorityManifest' ? node.manifest : undefined;
}
