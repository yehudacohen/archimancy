// typecast-file-boundary: rows come from the framework-owned archimancy_oauth_device_authorizations table and are mapped by column.
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { JsonValue } from '@archimancy/core';
import {
  type ApplicationOAuthDeviceAuthorizationRecord,
  type ApplicationOAuthDeviceAuthorizationStore,
  applicationOAuthProtocolVersion,
} from '@archimancy/identity';

/**
 * The hub's OAuth device-authorization table (RFC 8628, design 3.6.1, G10).
 * Created by the hub's framework migration when the hub declares satellite
 * models, so pending enrollments survive hub restarts and multiple hub
 * replicas share one compare-and-set authority.
 */
export const satelliteDeviceAuthorizationPostgresSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_oauth_device_authorizations (
  id text PRIMARY KEY,
  user_code_digest text NOT NULL,
  client_id text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  binding jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'consumed')),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  interval_seconds integer NOT NULL CHECK (interval_seconds > 0),
  last_polled_at timestamptz,
  decision jsonb,
  version integer NOT NULL CHECK (version > 0)
)`,
  "CREATE INDEX IF NOT EXISTS archimancy_oauth_device_authorizations_user_code ON archimancy_oauth_device_authorizations (user_code_digest) WHERE state <> 'consumed'",
  'CREATE INDEX IF NOT EXISTS archimancy_oauth_device_authorizations_expiry ON archimancy_oauth_device_authorizations (expires_at)',
] as const;

type Sql = Pick<ApplicationPostgresSql, 'unsafe'>;

function toIsoString(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseJson<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

function rowToRecord(row: Record<string, unknown>): ApplicationOAuthDeviceAuthorizationRecord {
  const decision = row.decision === null || row.decision === undefined
    ? undefined
    : parseJson<NonNullable<ApplicationOAuthDeviceAuthorizationRecord['decision']>>(row.decision);
  return {
    apiVersion: applicationOAuthProtocolVersion,
    id: String(row.id),
    userCodeDigest: String(row.user_code_digest),
    clientId: String(row.client_id),
    scopes: parseJson<readonly string[]>(row.scopes),
    binding: parseJson<Readonly<Record<string, JsonValue>>>(row.binding),
    state: String(row.state) as ApplicationOAuthDeviceAuthorizationRecord['state'],
    issuedAt: toIsoString(row.issued_at),
    expiresAt: toIsoString(row.expires_at),
    intervalSeconds: Number(row.interval_seconds),
    ...(row.last_polled_at !== null && row.last_polled_at !== undefined ? { lastPolledAt: toIsoString(row.last_polled_at) } : {}),
    ...(decision ? { decision } : {}),
    version: Number(row.version),
  };
}

/**
 * Postgres-backed OAuth device-authorization store (RFC 8628): pending,
 * approved, denied and consumed grants persist across hub restarts, and
 * compare-and-set on `version` fences concurrent approvals and polls across
 * replicas.
 */
export function createPostgresOAuthDeviceAuthorizationStore(options: {
  readonly sql: Sql;
  readonly now?: () => Date;
}): ApplicationOAuthDeviceAuthorizationStore {
  const now = options.now ?? (() => new Date());
  return Object.freeze({
    async create(record: ApplicationOAuthDeviceAuthorizationRecord): Promise<ApplicationOAuthDeviceAuthorizationRecord> {
      // Prune long-expired rows (older than 1 hour past expiry) so the table stays bounded.
      const cutoff = new Date(now().getTime() - 3_600_000).toISOString();
      await options.sql.unsafe('DELETE FROM archimancy_oauth_device_authorizations WHERE expires_at < $1::timestamptz', [cutoff]);
      const rows = await options.sql.unsafe(
        `INSERT INTO archimancy_oauth_device_authorizations (
          id, user_code_digest, client_id, scopes, binding, state,
          issued_at, expires_at, interval_seconds, last_polled_at, decision, version
        ) VALUES (
          $1, $2, $3, $4::jsonb, $5::jsonb, $6,
          $7::timestamptz, $8::timestamptz, $9, $10::timestamptz, $11::jsonb, $12
        ) RETURNING *`,
        [
          record.id,
          record.userCodeDigest,
          record.clientId,
          JSON.stringify(record.scopes),
          JSON.stringify(record.binding),
          record.state,
          record.issuedAt,
          record.expiresAt,
          record.intervalSeconds,
          record.lastPolledAt ?? null,
          record.decision ? JSON.stringify(record.decision) : null,
          record.version,
        ],
      );
      const [row] = rows;
      if (!row) throw new Error('Device authorization insert returned no row.');
      return rowToRecord(row);
    },

    async get(id: string): Promise<ApplicationOAuthDeviceAuthorizationRecord | undefined> {
      const [row] = await options.sql.unsafe('SELECT * FROM archimancy_oauth_device_authorizations WHERE id = $1', [id]);
      return row ? rowToRecord(row) : undefined;
    },

    async findByUserCode(userCodeDigest: string): Promise<ApplicationOAuthDeviceAuthorizationRecord | undefined> {
      const [row] = await options.sql.unsafe(
        "SELECT * FROM archimancy_oauth_device_authorizations WHERE user_code_digest = $1 AND state <> 'consumed' ORDER BY issued_at DESC LIMIT 1",
        [userCodeDigest],
      );
      return row ? rowToRecord(row) : undefined;
    },

    async replace(record: ApplicationOAuthDeviceAuthorizationRecord, expectedVersion: number): Promise<ApplicationOAuthDeviceAuthorizationRecord> {
      if (record.version !== expectedVersion + 1) {
        throw new Error(`Device authorization expected next version ${expectedVersion + 1}, received ${record.version}.`);
      }
      const rows = await options.sql.unsafe(
        `UPDATE archimancy_oauth_device_authorizations
          SET state = $3, interval_seconds = $4, last_polled_at = $5::timestamptz, decision = $6::jsonb, version = $7
          WHERE id = $1 AND version = $2
          RETURNING *`,
        [
          record.id,
          expectedVersion,
          record.state,
          record.intervalSeconds,
          record.lastPolledAt ?? null,
          record.decision ? JSON.stringify(record.decision) : null,
          record.version,
        ],
      );
      const [row] = rows;
      if (!row) {
        throw new Error(`Device authorization expected version ${expectedVersion} for ${record.id}, but the row was missing or modified.`);
      }
      return rowToRecord(row);
    },
  });
}
