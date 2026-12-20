// typecast-file-boundary: rows come from the local archimancy_satellite_mirror_rows table and are read by column.
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { SatelliteWorkUnit } from './executor.js';
import { type SatelliteHubMirrorChannel, SatelliteHubRefused } from './http-channel.js';
import { satelliteModelLifecycleRow, type SatellitePulledEvent } from './hub-delivery.js';
import { SatelliteHubUnreachable } from './tether.js';

/**
 * Local table on a satellite's PGlite store holding the latest value per key
 * for every mirrored hub source (design 3.4, 3.6.3, G14).
 */
export const satelliteMirrorPostgresSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_mirror_rows (
  mirror text NOT NULL,
  row_key text NOT NULL,
  sequence bigint NOT NULL,
  deleted boolean NOT NULL DEFAULT false,
  value jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mirror, row_key)
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_satellite_mirror_rows_active ON archimancy_satellite_mirror_rows (mirror) WHERE deleted = false',
] as const;

export interface SatelliteMirrorDefinition {
  readonly id: string;
  readonly member: string;
  readonly keyOf?: (event: SatellitePulledEvent) => string;
}

export interface SatelliteMirrorStore {
  /** Applies a batch of hub events in sequence order, keeping the latest value per key and tombstoning deletes. */
  apply(mirrorId: string, events: readonly SatellitePulledEvent[], keyOf?: (event: SatellitePulledEvent) => string): Promise<number>;
  get<TValue = Record<string, unknown>>(mirrorId: string, key: string): Promise<TValue | undefined>;
  list<TValue = Record<string, unknown>>(mirrorId: string): Promise<readonly TValue[]>;
  count(mirrorId: string): Promise<number>;
}

type Sql = Pick<ApplicationPostgresSql, 'unsafe'>;

function extractRowKey(event: SatellitePulledEvent, keyOf?: (event: SatellitePulledEvent) => string): string {
  if (keyOf) return keyOf(event);
  const lifecycle = satelliteModelLifecycleRow(event.payload);
  if (lifecycle) {
    const id = Reflect.get(lifecycle, 'id');
    if (typeof id === 'string' && id.length > 0) return id;
    if (typeof id === 'number') return String(id);
  }
  const directId = Reflect.get(event.payload, 'id');
  if (typeof directId === 'string' && directId.length > 0) return directId;
  return event.partitionKey || event.id;
}

function extractMirrorChange(event: SatellitePulledEvent): { readonly deleted: boolean; readonly value: object | null } {
  const operation = Reflect.get(event.payload, 'operation');
  if (operation === 'delete') return { deleted: true, value: null };
  if (operation === 'create') {
    const value = Reflect.get(event.payload, 'value');
    return { deleted: false, value: value && typeof value === 'object' ? value as object : event.payload };
  }
  if (operation === 'update') {
    const current = Reflect.get(event.payload, 'current');
    return { deleted: false, value: current && typeof current === 'object' ? current as object : event.payload };
  }
  return { deleted: false, value: event.payload };
}

/** Local PGlite-backed mirror store for offline reads of mirrored hub sources (G14). */
export function createSatelliteMirrorStore(options: { readonly sql: Sql }): SatelliteMirrorStore {
  return Object.freeze({
    async apply(mirrorId: string, events: readonly SatellitePulledEvent[], keyOf?: (event: SatellitePulledEvent) => string): Promise<number> {
      let applied = 0;
      for (const event of events) {
        const key = extractRowKey(event, keyOf);
        const change = extractMirrorChange(event);
        await options.sql.unsafe(
          `INSERT INTO archimancy_satellite_mirror_rows (mirror, row_key, sequence, deleted, value, updated_at)
            VALUES ($1, $2, $3, $4, $5::jsonb, now())
            ON CONFLICT (mirror, row_key) DO UPDATE
              SET sequence = EXCLUDED.sequence,
                  deleted = EXCLUDED.deleted,
                  value = EXCLUDED.value,
                  updated_at = now()
              WHERE archimancy_satellite_mirror_rows.sequence <= EXCLUDED.sequence`,
          [mirrorId, key, event.sequence, change.deleted, change.value === null ? null : JSON.stringify(change.value)],
        );
        applied += 1;
      }
      return applied;
    },

    async get<TValue = Record<string, unknown>>(mirrorId: string, key: string): Promise<TValue | undefined> {
      const [row] = await options.sql.unsafe(
        'SELECT value FROM archimancy_satellite_mirror_rows WHERE mirror = $1 AND row_key = $2 AND deleted = false',
        [mirrorId, key],
      );
      if (!row || row.value === null || row.value === undefined) return undefined;
      return (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) as TValue;
    },

    async list<TValue = Record<string, unknown>>(mirrorId: string): Promise<readonly TValue[]> {
      const rows = await options.sql.unsafe(
        'SELECT value FROM archimancy_satellite_mirror_rows WHERE mirror = $1 AND deleted = false ORDER BY row_key',
        [mirrorId],
      );
      return rows.map(row => (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) as TValue);
    },

    async count(mirrorId: string): Promise<number> {
      const [row] = await options.sql.unsafe(
        'SELECT count(*)::int AS n FROM archimancy_satellite_mirror_rows WHERE mirror = $1 AND deleted = false',
        [mirrorId],
      );
      return Number(row?.n ?? 0);
    },
  });
}

export interface SatelliteMirrorSyncOptions {
  readonly channel: SatelliteHubMirrorChannel;
  readonly mirrors: readonly SatelliteMirrorDefinition[];
  readonly store: SatelliteMirrorStore;
  readonly max?: number;
}

/**
 * Satellite work unit that replicates every registered mirror from the hub
 * into the local PGlite mirror store without competing-consumer leases (G14).
 */
export function mirrorSyncUnit(options: SatelliteMirrorSyncOptions): SatelliteWorkUnit {
  const refused = new Set<string>();
  return Object.freeze({
    name: 'mirror-sync',
    async tick() {
      let active = false;
      for (const mirror of options.mirrors) {
        if (refused.has(mirror.id)) continue;
        let events: readonly SatellitePulledEvent[];
        try {
          events = (await options.channel.mirror({ mirror: mirror.id, ...(options.max ? { max: options.max } : {}) })).events;
        } catch (error) {
          if (error instanceof SatelliteHubUnreachable) return { active: false };
          if (error instanceof SatelliteHubRefused) refused.add(mirror.id);
          throw error;
        }
        if (events.length === 0) continue;
        active = true;
        await options.store.apply(mirror.id, events, mirror.keyOf);
      }
      return { active };
    },
  });
}
