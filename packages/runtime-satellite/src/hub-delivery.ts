// typecast-file-boundary: rows come from the framework-owned delivery, checkpoint and public stream tables and are read by column.
import type { ApplicationSatelliteMe } from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { JsonValue } from '@archimancy/core';
import type { SatelliteHubInstall } from './hub-relay.js';

type Sql = Pick<ApplicationPostgresSql, 'unsafe'>;

/** One event of a pulled source as the hub hands it to a satellite. */
export interface SatellitePulledEvent {
  readonly id: string;
  readonly sequence: number;
  readonly contract: { readonly name: string; readonly version: string };
  readonly payload: object;
  readonly partitionKey: string;
  readonly recordedAt: string;
  readonly source: { readonly kind: string; readonly id: string };
}

/** One leased delivery (design 3.6.3). The epoch fences acknowledgements and heartbeats. */
export interface SatelliteDelivery {
  readonly deliveryId: string;
  readonly epoch: number;
  readonly expiresAt: string;
  /** 1 for the first lease; failures add one, lease expiries don't. */
  readonly attempt: number;
  readonly event: SatellitePulledEvent;
}

/** One release's view of a subscription: its contracts and its predicate (G13). */
export interface SatelliteSubscriptionVariant {
  readonly contracts: readonly { readonly name: string; readonly version: string }[];
  readonly predicate?: (event: SatellitePulledEvent & { readonly detail: object }, scope: { readonly me: ApplicationSatelliteMe }) => boolean;
}

/** A satellite subscription on the hub: one per `<satellite>.<handler>` id, whatever the release. */
export interface SatelliteHubSubscription {
  readonly id: string;
  readonly satellite: string;
  /** Per release that declares it. An install on another release can't pull it. */
  readonly variants: Readonly<Record<string, SatelliteSubscriptionVariant>>;
  /** The source's satellite scope, as `forSatellites` declares it on the hub. */
  readonly scope: { readonly kind: 'workspace' | 'site' | 'shared'; readonly fields?: { readonly workspace?: string; readonly site?: string } };
  /** Per release, the hub's scope key for `workspace` and `site` (from `satellite(..., { scope })`). */
  readonly scopeKeys: Readonly<Record<string, { readonly workspace?: string; readonly site?: string }>>;
  /** The stream's own read authorization, evaluated for a derived principal holding the operator's role. */
  readonly authorize?: (
    event: SatellitePulledEvent & { readonly detail: object },
    principal: { readonly id: string; readonly kind: string; readonly roles: readonly string[] },
    scope: { readonly me: ApplicationSatelliteMe },
  ) => boolean | Promise<boolean>;
  readonly leaseMs?: number;
  readonly retry?: { readonly maxAttempts: number; readonly initialDelayMs: number; readonly maxDelayMs: number; readonly factor: number };
  /** Lease expiries before an event is dead-lettered as `lease_expired`. Default 10. */
  readonly maxExpiries?: number;
}

/** A hub-to-satellite mirror on the hub: every eligible install gets every matching event, without leases (design 3.4, 3.6.3, G14). */
export interface SatelliteHubMirror {
  readonly id: string;
  readonly satellite: string;
  readonly variants: Readonly<Record<string, Pick<SatelliteSubscriptionVariant, 'contracts'>>>;
  readonly scope: SatelliteHubSubscription['scope'];
  readonly scopeKeys: SatelliteHubSubscription['scopeKeys'];
  readonly authorize?: SatelliteHubSubscription['authorize'];
}

export class SatelliteDeliveryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteDeliveryError';
  }
}

const defaultRetry = { maxAttempts: 5, initialDelayMs: 1_000, maxDelayMs: 60_000, factor: 2 } as const;
const scanPage = 200;

function rowEvent(row: Record<string, unknown>): SatellitePulledEvent {
  const envelope = (typeof row.envelope === 'string' ? JSON.parse(row.envelope) : row.envelope) as Record<string, unknown>;
  const payload = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as object;
  const recordedAt = row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at);
  return Object.freeze({
    id: String(row.id), sequence: Number(row.sequence),
    contract: { name: String(row.contract_name), version: String(row.contract_version) },
    payload, partitionKey: String(row.partition_key), recordedAt,
    source: { kind: 'hub', id: String((envelope.contract as Record<string, unknown> | undefined)?.name ?? row.contract_name) },
    // The envelope's trusted context decides scope; it isn't handed to the satellite.
    [envelopeContext]: (envelope.trustedContext && typeof envelope.trustedContext === 'object' ? envelope.trustedContext : {}) as Record<string, JsonValue>,
  } as SatellitePulledEvent);
}

const envelopeContext = Symbol('archimancy.satellite.envelopeContext');

function contextOf(event: SatellitePulledEvent): Readonly<Record<string, JsonValue>> {
  const values = Reflect.get(event, envelopeContext) as Record<string, JsonValue> | undefined;
  if (!values) return {};
  // The kernel's principal key rides alongside the trusted values; it never scopes.
  const { values: inner } = values as { values?: Record<string, JsonValue> };
  return inner && typeof inner === 'object' ? inner : values;
}

/**
 * A model's lifecycle events carry the row as `value` (create), `current`
 * (update) or `previous` (delete). A scope path written against the row
 * (`value.siteId`) reads whichever the event carries, so one
 * `forSatellites({ fields })` declaration scopes every change of a model.
 */
export function satelliteModelLifecycleRow(payload: unknown): object | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const operation = Reflect.get(payload, 'operation');
  const row = operation === 'create' ? Reflect.get(payload, 'value') : operation === 'update' ? Reflect.get(payload, 'current') : operation === 'delete' ? Reflect.get(payload, 'previous') : undefined;
  return row && typeof row === 'object' ? row : undefined;
}

function detailPath(payload: object, path: string): unknown {
  const row = path.startsWith('value.') ? satelliteModelLifecycleRow(payload) : undefined;
  if (row) return detailPath(row, path.slice('value.'.length));
  let current: unknown = payload;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = Reflect.get(current, segment);
  }
  return current;
}

/** Builds `me` on the hub from the install row: the certificate's context and its claims (3.6.1). */
export function satelliteHubMe(install: SatelliteHubInstall, keys: { readonly workspace?: string; readonly site?: string } | undefined): ApplicationSatelliteMe {
  const workspace = keys?.workspace ? install.trustedContext[keys.workspace] : undefined;
  const site = keys?.site ? install.trustedContext[keys.site] : undefined;
  return Object.freeze({
    install: Object.freeze({ id: install.id, release: install.release, labels: install.labels, timezone: install.timeZone }),
    operator: install.operator,
    ...(typeof workspace === 'string' ? { workspace } : {}),
    ...(typeof site === 'string' ? { site } : {}),
  });
}

/**
 * Pulled delivery on the hub (design 3.6.3): a competing-consumer lease per
 * `(subscription, event)`, a cursor per `(subscription, install)` in the
 * stream processor checkpoint table, and the processor dead-letter table.
 * Leases follow the job store's model: an owner (the install), an epoch that
 * fences acknowledgements and heartbeats, and an expiry. An expiry is not an
 * attempt; it's counted separately.
 */
export class SatelliteDeliveryStore {
  constructor(private readonly sql: ApplicationPostgresSql, private readonly now: () => Date) {}

  /**
   * Whether the install may take the event. A predicate that throws delivers
   * nothing to this install: the failure is recorded as the install's dead
   * letter, so one bad event can't block the subscription.
   */
  private async eligible(sql: Sql, subscription: SatelliteHubSubscription, install: SatelliteHubInstall, event: SatellitePulledEvent): Promise<boolean> {
    const variant = subscription.variants[install.release];
    if (!variant?.contracts.some(contract => contract.name === event.contract.name && contract.version === event.contract.version)) return false;
    const keys = subscription.scopeKeys[install.release];
    const me = satelliteHubMe(install, keys);
    if (subscription.authorize) {
      const readPrincipal = Object.freeze({
        id: install.operator.id,
        kind: install.operator.kind,
        roles: Object.freeze([install.operator.role]),
      });
      try {
        const allowed = await subscription.authorize({ ...event, detail: event.payload }, readPrincipal, { me });
        if (allowed !== true) return false;
      } catch (error) {
        const message = `satellite_authorize_failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1_024);
        await sql.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
          VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb, 0, $8) ON CONFLICT DO NOTHING`,
        [`${subscription.id}@${install.id}`, subscription.id, event.id, event.sequence, event.partitionKey, event.recordedAt, JSON.stringify(event.payload), message]);
        return false;
      }
    }
    // Scope at the source: a scoped event without the install's value is withheld from every install.
    if (subscription.scope.kind !== 'shared') {
      const kind = subscription.scope.kind;
      const key = keys?.[kind];
      if (!key) return false;
      const field = subscription.scope.fields?.[kind];
      const value = field ? detailPath(event.payload, field) : contextOf(event)[key];
      if (value === undefined || value === null || value !== install.trustedContext[key]) return false;
    }
    if (!variant.predicate) return true;
    try {
      return variant.predicate({ ...event, detail: event.payload }, { me }) === true;
    } catch (error) {
      const message = `satellite_predicate_failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1_024);
      await sql.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
        VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb, 0, $8) ON CONFLICT DO NOTHING`,
      [`${subscription.id}@${install.id}`, subscription.id, event.id, event.sequence, event.partitionKey, event.recordedAt, JSON.stringify(event.payload), message]);
      return false;
    }
  }


  /** Leases up to `max` events: expired or due-again deliveries first, then new events from the install's cursor. */
  async pull(subscription: SatelliteHubSubscription, install: SatelliteHubInstall, max: number): Promise<{ readonly deliveries: readonly SatelliteDelivery[]; readonly gap?: { readonly from: number; readonly to: number } }> {
    const variant = subscription.variants[install.release];
    if (!variant) throw new SatelliteDeliveryError(403, 'satellite_subscription_not_granted', `release ${install.release} doesn't declare subscription ${subscription.id}.`);
    const limit = Math.max(1, Math.min(100, Math.trunc(max)));
    const now = this.now();
    const leaseMs = subscription.leaseMs ?? 40_000;
    const maxExpiries = subscription.maxExpiries ?? 10;
    const processor = `${subscription.id}@${install.id}`;
    return this.sql.begin(async (sql) => {
      const deliveries: SatelliteDelivery[] = [];
      // One cursor row per (subscription, install); its lock serializes this install's pulls.
      await sql.unsafe('INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence) VALUES ($1, $2, 0) ON CONFLICT (processor, stream) DO NOTHING', [processor, subscription.id]);
      const [checkpoint] = await sql.unsafe('SELECT sequence FROM archimancy_stream_processor_checkpoints WHERE processor = $1 AND stream = $2 FOR UPDATE', [processor, subscription.id]);
      let cursor = Number(checkpoint?.sequence ?? 0);
      // Partitions this install holds: an unacknowledged lease, or a failure waiting for its retry.
      const held = new Set((await sql.unsafe(`SELECT partition_key FROM archimancy_satellite_deliveries
        WHERE subscription = $1 AND install = $2 AND (state = 'failed' OR (state = 'leased' AND lease_expires_at > $3::timestamptz))`,
      [subscription.id, install.id, now.toISOString()])).map(row => String(row.partition_key)));

      // Retention: an install behind the floor moves to it, with a recorded gap, instead of stopping.
      let gap: { from: number; to: number } | undefined;
      const contracts = variant.contracts;
      const [floor] = await sql.unsafe(`SELECT coalesce(max(deleted_through), 0) AS floor FROM archimancy_public_stream_retention_floors
        WHERE (contract_name, contract_version) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
      [contracts.map(contract => contract.name), contracts.map(contract => contract.version)]);
      const retained = Number(floor?.floor ?? 0);
      if (cursor < retained) {
        gap = { from: cursor, to: retained };
        await sql.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
          VALUES ($1, $2, $3, $4, '', $5::timestamptz, $6::jsonb, 0, 'satellite_delivery_gap') ON CONFLICT DO NOTHING`,
        [processor, subscription.id, `gap:${cursor}:${retained}`, retained, now.toISOString(), JSON.stringify(gap)]);
        cursor = retained;
      }

      const lease = async (event: SatellitePulledEvent, attempt: number, epoch: number) => {
        held.add(event.partitionKey);
        deliveries.push(Object.freeze({
          deliveryId: event.id, epoch, expiresAt: new Date(now.getTime() + leaseMs).toISOString(), attempt, event,
        }));
      };

      // 1. Deliveries this install may take again: expired leases (anyone's) and failures due for retry.
      // Paged past rows this install can't take, so other installs' rows never starve it.
      let reopened = -1;
      while (deliveries.length < limit) {
        const reopen = await sql.unsafe(`SELECT d.event_id, d.epoch, d.attempts, d.expiries, d.state, d.install AS holder, d.sequence AS delivery_sequence,
            e.id, e.sequence, e.contract_name, e.contract_version, e.partition_key, e.envelope, e.payload, e.recorded_at
          FROM archimancy_satellite_deliveries d JOIN archimancy_public_stream_events e ON e.id = d.event_id
          WHERE d.subscription = $1 AND d.sequence > $4
            AND ((d.state = 'leased' AND d.lease_expires_at <= $2::timestamptz) OR (d.state = 'failed' AND d.available_at <= $2::timestamptz))
          ORDER BY d.sequence LIMIT $3 FOR UPDATE OF d SKIP LOCKED`, [subscription.id, now.toISOString(), scanPage, reopened]);
        for (const row of reopen) {
          if (deliveries.length >= limit) break;
          reopened = Number(row.delivery_sequence);
          const event = rowEvent(row);
          const expired = row.state === 'leased';
          const expiries = Number(row.expiries) + (expired ? 1 : 0);
          if (expired && expiries >= maxExpiries) {
            await this.deadLetter(sql, subscription, event, Number(row.attempts), 'lease_expired');
            continue;
          }
          const mine = String(row.holder) === install.id;
          if (held.has(event.partitionKey) && !mine) continue;
          if (!await this.eligible(sql, subscription, install, event)) continue;
          const epoch = Number(row.epoch) + 1;
          await sql.unsafe(`UPDATE archimancy_satellite_deliveries SET install = $3, epoch = $4, state = 'leased', expiries = $5,
            lease_expires_at = $6::timestamptz + ($7::bigint * interval '1 millisecond') WHERE subscription = $1 AND event_id = $2`,
          [subscription.id, event.id, install.id, epoch, expiries, now.toISOString(), leaseMs]);
          await lease(event, Number(row.attempts) + 1, epoch);
        }
        if (reopen.length < scanPage) break;
      }

      // 2. New events from this install's cursor, over the union of its variant's contracts.
      let contiguous = true;
      let scanned = cursor;
      while (deliveries.length < limit) {
        const rows = await sql.unsafe(`SELECT e.id, e.sequence, e.contract_name, e.contract_version, e.partition_key, e.envelope, e.payload, e.recorded_at,
            d.install AS holder
          FROM archimancy_public_stream_events e
          LEFT JOIN archimancy_satellite_deliveries d ON d.subscription = $1 AND d.event_id = e.id
          WHERE e.sequence > $2 AND (e.contract_name, e.contract_version) IN (SELECT * FROM unnest($3::text[], $4::text[]))
          ORDER BY e.sequence LIMIT $5`,
        [subscription.id, scanned, contracts.map(contract => contract.name), contracts.map(contract => contract.version), scanPage]);
        if (rows.length === 0) break;
        for (const row of rows) {
          if (deliveries.length >= limit) break;
          const event = rowEvent(row);
          scanned = event.sequence;
          // Taken already (by another install, or by this one): the cursor moves past it.
          if (row.holder !== null && row.holder !== undefined) {
            if (contiguous) cursor = event.sequence;
            continue;
          }
          if (!await this.eligible(sql, subscription, install, event)) {
            // Filtered out for this install.
            if (contiguous) cursor = event.sequence;
            continue;
          }
          if (held.has(event.partitionKey)) {
            // A later event of a partition this install holds waits; the cursor can't pass it.
            contiguous = false;
            continue;
          }
          const inserted = await sql.unsafe(`INSERT INTO archimancy_satellite_deliveries
            (subscription, event_id, sequence, partition_key, install, epoch, lease_expires_at, state)
            VALUES ($1, $2, $3, $4, $5, 1, $6::timestamptz + ($7::bigint * interval '1 millisecond'), 'leased')
            ON CONFLICT (subscription, event_id) DO NOTHING RETURNING event_id`,
          [subscription.id, event.id, event.sequence, event.partitionKey, install.id, now.toISOString(), leaseMs]);
          if (contiguous) cursor = event.sequence;
          // Another install took it between the read and the insert: one install per event.
          if (inserted.length === 0) continue;
          await lease(event, 1, 1);
        }
        if (rows.length < scanPage) break;
      }
      await sql.unsafe('UPDATE archimancy_stream_processor_checkpoints SET sequence = GREATEST(sequence, $3), updated_at = now() WHERE processor = $1 AND stream = $2', [processor, subscription.id, cursor]);
      return { deliveries, ...(gap ? { gap } : {}) };
    });
  }

  /**
   * Acknowledges, fails or extends one lease. A stale epoch, an expired lease
   * or another holder answers `SATELLITE_LEASE_LOST`.
   */
  async settle(subscription: SatelliteHubSubscription, install: SatelliteHubInstall, deliveryId: string, epoch: number, outcome: 'acknowledged' | 'failed' | 'heartbeat', error?: string): Promise<'ok' | 'dead-lettered' | 'SATELLITE_LEASE_LOST'> {
    const now = this.now();
    return this.sql.begin(async (sql) => {
      const [row] = await sql.unsafe(`SELECT d.attempts, d.sequence, d.partition_key, e.id, e.sequence AS event_sequence, e.contract_name, e.contract_version, e.envelope, e.payload, e.recorded_at
        FROM archimancy_satellite_deliveries d JOIN archimancy_public_stream_events e ON e.id = d.event_id
        WHERE d.subscription = $1 AND d.event_id = $2 AND d.install = $3 AND d.epoch = $4 AND d.state = 'leased' AND d.lease_expires_at > $5::timestamptz
        FOR UPDATE OF d`, [subscription.id, deliveryId, install.id, epoch, now.toISOString()]);
      if (!row) return 'SATELLITE_LEASE_LOST';
      if (outcome === 'heartbeat') {
        await sql.unsafe(`UPDATE archimancy_satellite_deliveries SET lease_expires_at = $3::timestamptz + ($4::bigint * interval '1 millisecond')
          WHERE subscription = $1 AND event_id = $2`, [subscription.id, deliveryId, now.toISOString(), subscription.leaseMs ?? 40_000]);
        return 'ok';
      }
      if (outcome === 'acknowledged') {
        await sql.unsafe("UPDATE archimancy_satellite_deliveries SET state = 'acknowledged' WHERE subscription = $1 AND event_id = $2", [subscription.id, deliveryId]);
        return 'ok';
      }
      const retry = subscription.retry ?? defaultRetry;
      const attempts = Number(row.attempts) + 1;
      if (attempts >= retry.maxAttempts) {
        await this.deadLetter(sql, subscription, rowEvent({ ...row, sequence: row.event_sequence, partition_key: row.partition_key }), attempts, error ?? 'failed');
        return 'dead-lettered';
      }
      const delay = Math.min(retry.maxDelayMs, retry.initialDelayMs * retry.factor ** (attempts - 1));
      // The failed event still holds its partition for this install until it's settled or taken by another.
      await sql.unsafe(`UPDATE archimancy_satellite_deliveries SET state = 'failed', attempts = $3, last_error = $4,
        available_at = $5::timestamptz + ($6::bigint * interval '1 millisecond') WHERE subscription = $1 AND event_id = $2`,
      [subscription.id, deliveryId, attempts, (error ?? 'failed').slice(0, 1_024), now.toISOString(), delay]);
      return 'ok';
    });
  }

  private async deadLetter(sql: Sql, subscription: SatelliteHubSubscription, event: SatellitePulledEvent, attempts: number, error: string): Promise<void> {
    await sql.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
      VALUES ($1, $1, $2, $3, $4, $5::timestamptz, $6::jsonb, $7, $8) ON CONFLICT DO NOTHING`,
    [subscription.id, event.id, event.sequence, event.partitionKey, event.recordedAt, JSON.stringify(event.payload), attempts, error.slice(0, 1_024)]);
    await sql.unsafe("UPDATE archimancy_satellite_deliveries SET state = 'dead-lettered', last_error = $3 WHERE subscription = $1 AND event_id = $2", [subscription.id, event.id, error.slice(0, 1_024)]);
  }

  /**
   * Reads the next batch of mirrored events for one install (design 3.4, 3.6.3, G14).
   * Unlike `pull`, mirrors take no competing-consumer leases: every eligible install
   * gets every matching event from its own hub-side cursor (`mirror:<id>@<install>`).
   */
  async mirror(mirror: SatelliteHubMirror, install: SatelliteHubInstall, max: number): Promise<{ readonly events: readonly SatellitePulledEvent[]; readonly cursor: number; readonly gap?: { readonly from: number; readonly to: number } }> {
    const variant = mirror.variants[install.release];
    if (!variant) throw new SatelliteDeliveryError(403, 'satellite_mirror_not_granted', `release ${install.release} doesn't declare mirror ${mirror.id}.`);
    const limit = Math.max(1, Math.min(200, Math.trunc(max)));
    const now = this.now();
    const processor = `mirror:${mirror.id}@${install.id}`;
    const stream = `mirror:${mirror.id}`;
    const mirrorSubscription: SatelliteHubSubscription = {
      id: stream,
      satellite: mirror.satellite,
      variants: { [install.release]: { contracts: variant.contracts } },
      scope: mirror.scope,
      scopeKeys: mirror.scopeKeys,
      ...(mirror.authorize ? { authorize: mirror.authorize } : {}),
    };
    return this.sql.begin(async (sql) => {
      await sql.unsafe('INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence) VALUES ($1, $2, 0) ON CONFLICT (processor, stream) DO NOTHING', [processor, stream]);
      const [checkpoint] = await sql.unsafe('SELECT sequence FROM archimancy_stream_processor_checkpoints WHERE processor = $1 AND stream = $2 FOR UPDATE', [processor, stream]);
      let cursor = Number(checkpoint?.sequence ?? 0);

      let gap: { from: number; to: number } | undefined;
      const contracts = variant.contracts;
      const [floor] = await sql.unsafe(`SELECT coalesce(max(deleted_through), 0) AS floor FROM archimancy_public_stream_retention_floors
        WHERE (contract_name, contract_version) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
      [contracts.map(contract => contract.name), contracts.map(contract => contract.version)]);
      const retained = Number(floor?.floor ?? 0);
      if (cursor < retained) {
        gap = { from: cursor, to: retained };
        await sql.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
          VALUES ($1, $2, $3, $4, '', $5::timestamptz, $6::jsonb, 0, 'satellite_delivery_gap') ON CONFLICT DO NOTHING`,
        [processor, stream, `gap:${cursor}:${retained}`, retained, now.toISOString(), JSON.stringify(gap)]);
        cursor = retained;
      }

      const events: SatellitePulledEvent[] = [];
      let scanned = cursor;
      while (events.length < limit) {
        const rows = await sql.unsafe(`SELECT e.id, e.sequence, e.contract_name, e.contract_version, e.partition_key, e.envelope, e.payload, e.recorded_at
          FROM archimancy_public_stream_events e
          WHERE e.sequence > $1 AND (e.contract_name, e.contract_version) IN (SELECT * FROM unnest($2::text[], $3::text[]))
          ORDER BY e.sequence LIMIT $4`,
        [scanned, contracts.map(contract => contract.name), contracts.map(contract => contract.version), scanPage]);
        if (rows.length === 0) break;
        for (const row of rows) {
          if (events.length >= limit) break;
          const event = rowEvent(row);
          scanned = event.sequence;
          cursor = event.sequence;
          if (!await this.eligible(sql, mirrorSubscription, install, event)) continue;
          events.push(event);
        }
        if (rows.length < scanPage) break;
      }
      await sql.unsafe('UPDATE archimancy_stream_processor_checkpoints SET sequence = GREATEST(sequence, $3), updated_at = now() WHERE processor = $1 AND stream = $2', [processor, stream, cursor]);
      return { events, cursor, ...(gap ? { gap } : {}) };
    });
  }

  /**
   * Deletes settled delivery rows every live install's cursor has passed:
   * until then a row is what tells a lagging install another took the event.
   * An active install of the satellite that hasn't pulled yet starts from 0,
   * so it holds the floor at 0 until its first pull.
   */
  async prune(subscription: Pick<SatelliteHubSubscription, 'id' | 'satellite'>): Promise<number> {
    const rows = await this.sql.unsafe(`DELETE FROM archimancy_satellite_deliveries d
      WHERE d.subscription = $1 AND d.state IN ('acknowledged', 'dead-lettered')
        AND d.sequence <= (SELECT coalesce(min(coalesce(c.sequence, 0)), 0) FROM archimancy_satellite_installs i
          LEFT JOIN archimancy_stream_processor_checkpoints c ON c.processor = $1 || '@' || i.id AND c.stream = $1
          WHERE i.satellite = $2 AND i.state = 'active')
      RETURNING d.event_id`, [subscription.id, subscription.satellite]);
    return rows.length;
  }
}
