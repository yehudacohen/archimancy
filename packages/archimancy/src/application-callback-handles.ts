import type { ApplicationActorHandle, ApplicationActorProtocolShape } from './application-actors.js';
import type { ApplicationAgentBinding } from './application-ai.js';
import { applicationFeedIdentityOf } from './application-feed-identity.js';
import type { ApplicationFeedHandle } from './application-feed.js';
import type { ApplicationJobBinding } from './application-finite-jobs.js';
import type { ApplicationModelCommandBinding } from './application-models.js';
import type { ApplicationQueryBinding } from './application-queries.js';
import { applicationQueryBindingForOperation } from './application-query-operation-bindings.js';
import type { ApplicationStreamBinding } from './application-reactive.js';
import type { ApplicationSagaBinding } from './application-sagas.js';
import type { ApplicationScheduleHandle } from './application-schedule.js';
import type { ApplicationSignalDefinition } from './application-signals.js';
import type { ApplicationTaskBinding, ApplicationWorkflowBinding } from './application-workflow-types.js';

/**
 * The kind of every registered application handle a callback can capture and call, taken from the handle types
 * themselves. Each is a registration: its declaration registers a callback, so a worker reaches it only through a
 * runtime binding and never by replaying the declaration. A new handle type joins this union, and every callback
 * owner's reach table (`Record<ApplicationCallableHandleKind, ...>`) then has to decide how it reaches it.
 */
export type ApplicationCallableHandleKind =
  | ApplicationWorkflowBinding<object, object>['kind']
  | ApplicationTaskBinding<object, object>['kind']
  | ApplicationQueryBinding<object, unknown>['kind']
  | ApplicationFeedHandle<object>['kind']
  | ApplicationJobBinding<object, object>['kind']
  | ApplicationActorHandle<object, ApplicationActorProtocolShape>['kind']
  | ApplicationScheduleHandle<object, unknown>['kind']
  | ApplicationSignalDefinition<object>['kind']
  | ApplicationAgentBinding['kind']
  | ApplicationSagaBinding<object, object>['kind']
  | ApplicationStreamBinding['kind']
  | ApplicationModelCommandBinding['kind'];

/** How one callback owner reaches a captured handle: bound into its worker, or refused for a named reason. */
export type ApplicationCallableHandleReach =
  | { readonly reach: 'bound' }
  | { readonly reach: 'refused'; readonly reason: string };

/** A callback owner's decision for every callable handle kind. */
export type ApplicationCallableHandleReachTable = Readonly<Record<ApplicationCallableHandleKind, ApplicationCallableHandleReach>>;

/** A registered handle a callback captured, resolved to the handle that owns it. */
export interface ApplicationCapturedCallableHandle {
  readonly kind: ApplicationCallableHandleKind;
  /** The registered handle: the query binding behind a view operation, the feed behind `Feed.deliver`. */
  readonly handle: unknown;
  /** The registered id, for diagnostics. */
  readonly id: string;
}

// Keyed by the union, so the list cannot omit or invent a kind.
const callableHandleKindRecord: Readonly<Record<ApplicationCallableHandleKind, true>> = {
  applicationWorkflow: true, applicationTask: true, applicationQuery: true, applicationFeed: true, applicationJob: true,
  applicationActor: true, applicationSchedule: true, applicationSignalDefinition: true, applicationAgent: true,
  applicationSaga: true, applicationStream: true, applicationModelCommand: true,
};

/** Every callable handle kind, from `ApplicationCallableHandleKind`. */
export const applicationCallableHandleKinds: readonly ApplicationCallableHandleKind[] = Object.freeze(
  // typecast: the record's keys are exactly the union's members.
  Object.keys(callableHandleKindRecord) as ApplicationCallableHandleKind[],
);

const callableHandleKinds: ReadonlySet<string> = new Set(applicationCallableHandleKinds);

function isCallableHandleKind(value: unknown): value is ApplicationCallableHandleKind {
  return typeof value === 'string' && callableHandleKinds.has(value);
}

function ownString(value: unknown, property: string): string | undefined {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  try {
    const candidate = Reflect.get(value, property);
    return typeof candidate === 'string' ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a captured value to the registered handle it calls, by the handle's own registry or `kind` discriminant.
 * A query or view operation resolves to its query binding, and a feed member to its feed. Anything else (data,
 * providers, models, helpers) is not a callable handle and resolves to undefined.
 */
export function applicationCapturedCallableHandle(value: unknown): ApplicationCapturedCallableHandle | undefined {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  const query = applicationQueryBindingForOperation(value);
  if (query) return { kind: 'applicationQuery', handle: query, id: query.id };
  const feed = applicationFeedIdentityOf(value);
  if (feed) return { kind: 'applicationFeed', handle: value, id: feed };
  const kind = ownString(value, 'kind');
  if (!isCallableHandleKind(kind)) return undefined;
  const definition = (() => {
    try { return Reflect.get(value, 'definition'); } catch { return undefined; }
  })();
  const id = ownString(value, 'id') ?? ownString(definition, 'id') ?? ownString(value, 'name') ?? kind;
  return { kind, handle: value, id };
}
