import type { EventDefinition } from './dsl.js';

/**
 * Catalog producers for events a satellite relays to its hub (design 01,
 * 3.3 and 3.6.2).
 *
 * A hub build runs a generated prelude before any hub module. The prelude
 * imports only contracts modules and declares, for each relayed contract,
 * that its one catalog producer is `{ kind: 'satellite', id: <satellite> }`.
 * The hub's catalog then binds that producer when a hub handler first selects
 * the event (`application.events.of(...)`), and refuses any other path that
 * would bind a different producer for it.
 *
 * Declarations are per process: the application registry that holds catalog
 * sources doesn't exist until a hub module calls `app(...)`, so the prelude
 * can't bind into it directly.
 */
export interface ApplicationSatelliteEventProducer {
  readonly kind: 'satellite';
  readonly id: string;
}

export class ApplicationSatelliteEventProducerConflict extends Error {
  readonly code = 'SATELLITE_EVENT_PRODUCER_CONFLICT';
  constructor(
    readonly eventId: string,
    readonly satellite: string,
    readonly other: { readonly kind: string; readonly id: string },
  ) {
    super(`SATELLITE_EVENT_PRODUCER_CONFLICT: event ${eventId} is relayed by satellite ${satellite}, so it has one catalog producer; `
      + `another source (${other.kind} ${other.id}) tried to produce it too. Select it with application.events.of(...) instead of declaring another source.`);
    this.name = 'ApplicationSatelliteEventProducerConflict';
  }
}

const declared = new WeakMap<EventDefinition<object, string>, ApplicationSatelliteEventProducer>();

/**
 * Declares the satellite that produces a relayed contract. Generated hub
 * preludes call this; authored code never does. Declaring the same satellite
 * again is a no-op; a second satellite for one contract is a conflict.
 *
 * Scoped to the `EventDefinition` object itself (via WeakMap), so two
 * applications evaluated in the same process with distinct contract
 * definitions never collide on event id strings.
 */
export function declareApplicationSatelliteEventProducer(definition: EventDefinition<object, string>, satellite: string): ApplicationSatelliteEventProducer {
  const name = satellite.trim();
  if (!name) throw new Error('A satellite event producer needs the satellite name.');
  const previous = declared.get(definition);
  if (previous && previous.id !== name) throw new ApplicationSatelliteEventProducerConflict(definition.id, previous.id, { kind: 'satellite', id: name });
  const producer = previous ?? Object.freeze({ kind: 'satellite' as const, id: name });
  declared.set(definition, producer);
  return producer;
}

/** The satellite producer declared for an event definition, if any. */
export function applicationSatelliteEventProducer(definition: EventDefinition<object, string>): ApplicationSatelliteEventProducer | undefined {
  return declared.get(definition);
}

/**
 * Refuses a catalog binding whose producer differs from a declared satellite
 * producer, or that replaces an existing satellite-produced source. Called
 * from the one catalog binding point, so every path (promotion, `app.stream`,
 * job events, model lifecycles) is checked, in either order.
 */
export function assertApplicationSatelliteEventProducer(
  definition: EventDefinition<object, string>,
  producer: { readonly kind: string; readonly id: string },
  previous?: { readonly kind: string; readonly id: string },
): void {
  const satellite = declared.get(definition) ?? (previous?.kind === 'satellite' ? previous : undefined);
  if (satellite && (producer.kind !== satellite.kind || producer.id !== satellite.id)) {
    throw new ApplicationSatelliteEventProducerConflict(definition.id, satellite.id, producer);
  }
  if (producer.kind === 'satellite' && previous && (previous.kind !== producer.kind || previous.id !== producer.id)) {
    throw new ApplicationSatelliteEventProducerConflict(definition.id, producer.id, previous);
  }
}

/** @internal Test isolation: forget declared producers on specific definitions (WeakMap entries are scoped per definition). */
export function resetApplicationSatelliteEventProducers(definitions: readonly EventDefinition<object, string>[] = []): void {
  for (const definition of definitions) declared.delete(definition);
}

/** How the hub scopes a satellite source to each install (design 3.4). */
export interface ApplicationSatelliteSourceOptions {
  /**
   * `workspace` or `site`: the event must carry the install's scope values,
   * from its envelope trusted context or, with `fields`, from its detail.
   * `shared`: every install whose grant includes the source may take it.
   */
  readonly scope: 'workspace' | 'site' | 'shared';
  /** Read the scope from detail paths instead of the envelope context. Only for hub-produced contracts. */
  readonly fields?: { readonly workspace?: string; readonly site?: string };
}

export class ApplicationSatelliteSourceError extends Error {
  constructor(readonly code: 'SATELLITE_SOURCE_SCOPE_FORGEABLE' | 'SATELLITE_SOURCE_INVALID', message: string) {
    super(`${code}: ${message}`);
    this.name = 'ApplicationSatelliteSourceError';
  }
}

const sources = new WeakMap<object, ApplicationSatelliteSourceOptions>();
const fieldPathPattern = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

/** Records a selection's satellite scope. Called by `selection.forSatellites(...)`. */
export function declareApplicationSatelliteSource(
  selection: object,
  options: ApplicationSatelliteSourceOptions,
  contracts: readonly { readonly definition: EventDefinition<object, string>; readonly producer: { readonly kind: string; readonly id: string } }[],
): void {
  if (!options || !['workspace', 'site', 'shared'].includes(options.scope)) {
    throw new ApplicationSatelliteSourceError('SATELLITE_SOURCE_INVALID', 'forSatellites({ scope }) takes workspace, site or shared.');
  }
  if (options.fields) {
    if (options.scope === 'shared') throw new ApplicationSatelliteSourceError('SATELLITE_SOURCE_INVALID', 'a shared satellite source has no scope fields.');
    const required = options.scope === 'site' ? ['workspace', 'site'] as const : ['workspace'] as const;
    for (const key of required) {
      const path = options.fields[key];
      if (!path || !fieldPathPattern.test(path)) throw new ApplicationSatelliteSourceError('SATELLITE_SOURCE_INVALID', `forSatellites fields.${key} must be a detail path such as value.${key}Id.`);
    }
    const relayed = contracts.filter((contract) => contract.producer.kind === 'satellite' || applicationSatelliteEventProducer(contract.definition));
    if (relayed.length > 0) {
      throw new ApplicationSatelliteSourceError('SATELLITE_SOURCE_SCOPE_FORGEABLE', `forSatellites fields would read scope from ${relayed.map((contract) => contract.definition.id).join(', ')}, `
        + 'whose payload a satellite writes. Scope relayed contracts by their envelope context instead.');
    }
  }
  if (sources.has(selection)) throw new ApplicationSatelliteSourceError('SATELLITE_SOURCE_INVALID', 'forSatellites(...) is declared once per selection.');
  sources.set(selection, Object.freeze({ scope: options.scope, ...(options.fields ? { fields: Object.freeze({ ...options.fields }) } : {}) }));
}

/** The satellite scope a hub selection declares, if any. */
export function applicationSatelliteSourceOf(selection: object): ApplicationSatelliteSourceOptions | undefined {
  return sources.get(selection);
}
