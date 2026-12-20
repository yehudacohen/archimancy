/**
 * The hub's framework-owned satellite tables (design 3.6.2, 3.6.3), created
 * by the framework migration of a hub database whose graph declares the
 * satellite hub models (`@archimancy/runtime-satellite/hub-server`). The model
 * tables match that package's Drizzle tables; a schema test checks them.
 */
const receiptSql = `outcome text NOT NULL DEFAULT 'rejected',
  operated_at timestamptz NOT NULL DEFAULT now(),
  rejection_code text NOT NULL DEFAULT '',
  operated_by_principal_id text NOT NULL DEFAULT '',
  request_digest text NOT NULL DEFAULT ''`;

/**
 * The framework migration's satellite statements, for a hub database whose
 * graph declares the satellite hub models. Plain framework tables:
 * - `archimancy_satellite_relay_conflicts`: append-only sightings of a known id with another digest;
 * - `archimancy_satellite_relay_arrivals`: the first sighting of each event (advisory);
 * - `archimancy_satellite_install_presence`: last seen, watermark, drain, skew, quarantine count and the batch lease;
 * - `archimancy_satellite_deliveries`: pulled-delivery leases, one row per (subscription, event);
 * - `archimancy_satellite_nonces`: hub-issued request nonces, spent once.
 * Pulled cursors live in `archimancy_stream_processor_checkpoints` and dead
 * letters in `archimancy_stream_processor_dead_letters`.
 */
export const frameworkSatelliteHubStatements: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_installs (
  id text PRIMARY KEY,
  satellite text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'revoked')),
  revoked_at timestamptz,
  release text NOT NULL DEFAULT '',
  labels jsonb NOT NULL DEFAULT '{}'::jsonb,
  time_zone text NOT NULL DEFAULT 'UTC',
  operator jsonb NOT NULL DEFAULT '{}'::jsonb,
  trusted_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  key_thumbprint text NOT NULL DEFAULT '',
  key jsonb NOT NULL DEFAULT '{}'::jsonb,
  approved_by text NOT NULL DEFAULT ''
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_enrollments (
  id text PRIMARY KEY,
  install text NOT NULL,
  satellite text NOT NULL,
  release text NOT NULL,
  labels jsonb NOT NULL DEFAULT '{}'::jsonb,
  time_zone text NOT NULL DEFAULT 'UTC',
  operator jsonb NOT NULL DEFAULT '{}'::jsonb,
  trusted_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  key_thumbprint text NOT NULL DEFAULT '',
  key jsonb NOT NULL DEFAULT '{}'::jsonb,
  approved_by text NOT NULL DEFAULT '',
  ${receiptSql}
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_revocations (
  id text PRIMARY KEY,
  install text NOT NULL,
  ${receiptSql}
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_relay_receipts (
  id text PRIMARY KEY,
  install text NOT NULL,
  envelope_id text NOT NULL,
  contract text NOT NULL,
  contract_version text NOT NULL,
  payload_digest text NOT NULL,
  refusal text,
  payload jsonb,
  ${receiptSql}
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_quarantined_events (
  id text PRIMARY KEY,
  install text NOT NULL,
  envelope_id text NOT NULL,
  contract text NOT NULL,
  contract_version text NOT NULL,
  local_sequence bigint NOT NULL,
  payload jsonb NOT NULL,
  payload_digest text NOT NULL,
  trusted_context jsonb NOT NULL,
  principal_id text,
  quarantined_at timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_quarantine_decisions (
  id text PRIMARY KEY,
  install text NOT NULL,
  envelope_id text NOT NULL,
  decision text NOT NULL,
  payload_digest text NOT NULL DEFAULT '',
  ${receiptSql}
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_relay_conflicts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  install text NOT NULL,
  envelope_id text NOT NULL,
  known_digest text NOT NULL,
  sent_digest text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_satellite_relay_conflicts_event ON archimancy_satellite_relay_conflicts (install, envelope_id)',
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_relay_arrivals (
  id text PRIMARY KEY,
  install text NOT NULL,
  envelope_id text NOT NULL,
  local_sequence bigint NOT NULL,
  satellite_time text NOT NULL,
  batch_digest text NOT NULL,
  arrived_at timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_install_presence (
  install text PRIMARY KEY,
  satellite text NOT NULL,
  last_seen timestamptz,
  watermark bigint NOT NULL DEFAULT 0,
  drained_at timestamptz,
  skew_ms bigint,
  backlog_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
  quarantined integer NOT NULL DEFAULT 0 CHECK (quarantined >= 0),
  batch_owner text,
  batch_expires_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_deliveries (
  subscription text NOT NULL,
  event_id text NOT NULL,
  sequence bigint NOT NULL,
  partition_key text NOT NULL,
  install text NOT NULL,
  epoch bigint NOT NULL CHECK (epoch > 0),
  lease_expires_at timestamptz NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expiries integer NOT NULL DEFAULT 0 CHECK (expiries >= 0),
  state text NOT NULL CHECK (state IN ('leased', 'failed', 'acknowledged', 'dead-lettered')),
  last_error text,
  PRIMARY KEY (subscription, event_id)
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_satellite_deliveries_open ON archimancy_satellite_deliveries (subscription, state, sequence)',
  // Hub-issued request nonces (3.6.1); the same statements as runtime-satellite's `satelliteNoncePostgresSchemaStatements`.
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_nonces (
  nonce text PRIMARY KEY,
  install text NOT NULL,
  expires_at timestamptz NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_satellite_nonces_expiry ON archimancy_satellite_nonces (expires_at)',
  // Hub-persisted OAuth device authorizations (RFC 8628, G10); matches runtime-satellite's `satelliteDeviceAuthorizationPostgresSchemaStatements`.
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
]);

/** The model tables, so the framework migration can tell a hub that declares them. */
export const satelliteHubModelTables: ReadonlySet<string> = new Set([
  'archimancy_satellite_installs', 'archimancy_satellite_enrollments', 'archimancy_satellite_revocations',
  'archimancy_satellite_relay_receipts', 'archimancy_satellite_quarantined_events', 'archimancy_satellite_quarantine_decisions',
]);
