import { applicationOperationReceiptColumns, field, model } from '@archimancy/archimancy/drizzle';

/**
 * The hub's framework-owned satellite tables (design 3.6.2, 3.6.3).
 *
 * The models are ordinary native models of the hub's database, declared by
 * the generated satellite hub module. Their tables, and the plain framework
 * tables beside them, are created by the framework migration, as the feed
 * store's are (`frameworkSatelliteHubStatements` in the compiler). A schema
 * test checks the two agree.
 *
 * They are keyed by install, not by tenant: the satellite server reads an
 * install before it knows the install's trusted context, and each row carries
 * that context itself. So they are `global` on a hub whose database enforces
 * row-level security for the application's own models.
 */
const framework = { access: 'global' } as const;

const receipt = () => applicationOperationReceiptColumns({ payload: false });

/** One row per install: written only by its operations (`enroll`, `revoke`, `relay`, `decide-quarantined`). */
export const satelliteInstalls = model('archimancy_satellite_installs', {
  id: field.text('id').primaryKey(),
  satellite: field.text('satellite').notNull().default(''),
  state: field.text('state').notNull().default('active'),
  revokedAt: field.timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
  release: field.text('release').notNull().default(''),
  labels: field.jsonb('labels').notNull().default({}),
  timeZone: field.text('time_zone').notNull().default('UTC'),
  operator: field.jsonb('operator').notNull().default({}),
  trustedContext: field.jsonb('trusted_context').notNull().default({}),
  /** RFC 7638 thumbprint of the enrolled install key; fixed for the install's life. */
  keyThumbprint: field.text('key_thumbprint').notNull().default(''),
  /** The install's public key (an Ed25519 JWK); the private key never leaves the satellite. */
  key: field.jsonb('key').notNull().default({}),
  /** The principal who approved the enrollment. */
  approvedBy: field.text('approved_by').notNull().default(''),
}, { name: 'SatelliteInstall', ...framework });

/** The record of `enroll`: the install the device flow's approval registered (G10). */
export const satelliteEnrollments = model('archimancy_satellite_enrollments', {
  id: field.text('id').primaryKey(),
  install: field.text('install').notNull(),
  satellite: field.text('satellite').notNull(),
  release: field.text('release').notNull(),
  labels: field.jsonb('labels').notNull().default({}),
  timeZone: field.text('time_zone').notNull().default('UTC'),
  operator: field.jsonb('operator').notNull().default({}),
  trustedContext: field.jsonb('trusted_context').notNull().default({}),
  keyThumbprint: field.text('key_thumbprint').notNull().default(''),
  key: field.jsonb('key').notNull().default({}),
  approvedBy: field.text('approved_by').notNull().default(''),
  ...receipt(),
}, { name: 'SatelliteEnrollment', ...framework });

/** The record of `revoke`. */
export const satelliteRevocations = model('archimancy_satellite_revocations', {
  id: field.text('id').primaryKey(),
  install: field.text('install').notNull(),
  ...receipt(),
}, { name: 'SatelliteRevocation', ...framework });

/** The record of `relay`: one per accepted or refused event, id `<install>:<envelope id>`. */
export const satelliteRelayReceipts = model('archimancy_satellite_relay_receipts', {
  id: field.text('id').primaryKey(),
  install: field.text('install').notNull(),
  envelopeId: field.text('envelope_id').notNull(),
  contract: field.text('contract').notNull(),
  contractVersion: field.text('contract_version').notNull(),
  payloadDigest: field.text('payload_digest').notNull(),
  refusal: field.text('refusal'),
  // The payload is kept only for accepted events; the kernel stamps it null on a refusal.
  ...applicationOperationReceiptColumns(),
}, { name: 'SatelliteRelayReceipt', ...framework });

/** A quarantined event, written by the relay route under the install lock and deleted by its decision. */
export const satelliteQuarantinedEvents = model('archimancy_satellite_quarantined_events', {
  id: field.text('id').primaryKey(),
  install: field.text('install').notNull(),
  envelopeId: field.text('envelope_id').notNull(),
  contract: field.text('contract').notNull(),
  contractVersion: field.text('contract_version').notNull(),
  localSequence: field.bigint('local_sequence', { mode: 'number' }).notNull(),
  payload: field.jsonb('payload').notNull(),
  payloadDigest: field.text('payload_digest').notNull(),
  trustedContext: field.jsonb('trusted_context').notNull(),
  principalId: field.text('principal_id'),
  quarantinedAt: field.timestamp('quarantined_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, { name: 'SatelliteQuarantinedEvent', ...framework });

/** The record of `decide-quarantined`: one decision per event; it keeps the payload digest, not the payload. */
export const satelliteQuarantineDecisions = model('archimancy_satellite_quarantine_decisions', {
  id: field.text('id').primaryKey(),
  install: field.text('install').notNull(),
  envelopeId: field.text('envelope_id').notNull(),
  decision: field.text('decision').notNull(),
  payloadDigest: field.text('payload_digest').notNull().default(''),
  ...receipt(),
}, { name: 'SatelliteQuarantineDecision', ...framework });

export const satelliteHubSchema = Object.freeze({
  satelliteInstalls,
  satelliteEnrollments,
  satelliteRevocations,
  satelliteRelayReceipts,
  satelliteQuarantinedEvents,
  satelliteQuarantineDecisions,
});
