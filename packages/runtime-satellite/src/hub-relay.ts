// typecast-file-boundary: rows come from the framework-owned satellite tables (hub-schema.ts) and are read by column.
import { createHash, randomUUID } from 'node:crypto';
import { DurableCommandRejectedError } from '@archimancy/archimancy';
import type { EventDefinition } from '@archimancy/archimancy/dsl';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { ApplicationAdmittedPrincipal, JsonValue } from '@archimancy/core';
import { canonicalJsonCompatibleV1Policy, canonicalJsonV1String } from '@archimancy/core';
import { normalizeSchema, type } from '@archimancy/archimancy';
import {
  type SatelliteRelayRefusal,
  SatelliteRelayAlreadyQuarantined,
  SatelliteRelayInstallInactive,
  satelliteRelayRecordId,
} from './hub-module.js';
import type { SatelliteInstallAdmission, SatelliteInstallGrant } from './install-request.js';
import { executeModelOperation, isModelOperationInputConflict, modelOperationReceipt } from './kernel.js';
import type { SatelliteRelayBatch, SatelliteRelayEvent, SatelliteRelayOutcome, SatelliteRelayResponse } from './tether.js';
import { satelliteRelayProtocol } from './tether.js';

/** The admitted install a hub route acts for, from `verifyInstallRequest` (design 3.6.1). */
export interface SatelliteHubInstall {
  readonly id: string;
  readonly satellite: string;
  /** `quarantine`: revoked, or expired and unable to renew; only the relay route's quarantine lane. */
  readonly lane: 'active' | 'quarantine';
  readonly release: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly timeZone: string;
  readonly operator: { readonly id: string; readonly kind: string; readonly role: string };
  /** The certificate's trusted context: the hub's scope keys with the install's values, plus `satellite` and `install`. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  /** The release's inferred grant, from the certificate's claims. */
  readonly grant: SatelliteInstallGrant;
}

export function satelliteHubInstall(admission: SatelliteInstallAdmission): SatelliteHubInstall {
  return Object.freeze({
    id: admission.install, satellite: admission.satellite, lane: admission.lane, release: admission.claims.release,
    labels: admission.claims.labels, timeZone: admission.claims.timeZone, operator: admission.claims.operator,
    trustedContext: admission.trustedContext, grant: admission.claims.grant,
  });
}

export function satellitePayloadDigest(payload: object): string {
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(payload, canonicalJsonCompatibleV1Policy)).digest('hex')}`;
}

/** The relay route's options that `createSatelliteHubServer` passes through. */
export interface SatelliteRelayRouteOptions {
  readonly sql: ApplicationPostgresSql;
  readonly composition: object;
  /** The hub module's `relay` operation handle. */
  readonly relayOperation: object;
  /** Every contract the hub can accept, by `name\0version`. */
  readonly relayable: ReadonlyMap<string, EventDefinition<object>>;
  readonly digestSecret: string;
  /** Admits the framework relay actor, as the hub's operation authority admits any principal. */
  readonly admitPrincipal: SatelliteHubPrincipalAdmitter;
  readonly now: () => Date;
  readonly maxPayloadBytes: number;
  readonly quarantineCap: number;
  readonly batchLeaseMs: number;
  /** Load shedding: true answers `retry` (as `429`) before any operation. */
  readonly shedding?: () => boolean;
}

/** The framework principal admission seam: the generated worker passes its operation authority's `admitPrincipal`. */
export type SatelliteHubPrincipalAdmitter = (
  principal: {
    readonly id: string;
    readonly kind: 'service';
    readonly roles: readonly string[];
    readonly authenticationMethod: string;
    readonly attributes: Readonly<Record<string, JsonValue>>;
    readonly causalPrincipalId?: string;
  },
  trustedContext: Readonly<Record<string, JsonValue>>,
) => Promise<ApplicationAdmittedPrincipal>;

export class SatelliteRelayRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteRelayRequestError';
  }
}

class Retry extends Error {
  constructor(readonly code: string) { super(code); }
}

type Result = { readonly id: string; readonly outcome: SatelliteRelayOutcome; readonly code?: string };

const relayEventSchema = type({
  id: 'string > 0', localSequence: 'number.integer >= 0', contract: { name: 'string > 0', version: 'string > 0' },
  payload: 'object', occurredAt: 'string', 'partitionKey?': 'string', 'principal?': { id: 'string > 0' },
});
const relayBatchSchema = type({
  protocol: `'${satelliteRelayProtocol}'`, release: 'string > 0', through: 'number.integer >= 0', empty: 'boolean', sentAt: 'string',
  events: relayEventSchema.array().atMostLength(500),
});

export function parseSatelliteRelayBatch(value: unknown): SatelliteRelayBatch {
  const parsed = relayBatchSchema(value);
  if (parsed instanceof type.errors) throw new SatelliteRelayRequestError(400, 'satellite_relay_batch_invalid', parsed.summary);
  return parsed as SatelliteRelayBatch;
}

function payloadValid(contract: EventDefinition<object>, payload: object): boolean {
  // typecast: the relayed payload is untrusted JSON; the contract's schema decides.
  return normalizeSchema(contract.payload, `${contract.name}.${contract.version}`).validate(payload as never).ok;
}

/** `local:<install>:<local principal>`, or `satellite-install:<install>` without one: a local name never matches a hub identity (3.6.2, T9). */
export function satelliteCausalPrincipalId(install: string, event: Pick<SatelliteRelayEvent, 'principal'>): string {
  return event.principal ? `local:${install}:${event.principal.id}` : `satellite-install:${install}`;
}

async function knownDigest(sql: Pick<ApplicationPostgresSql, 'unsafe'>, id: string): Promise<string | undefined> {
  const [row] = await sql.unsafe(`SELECT payload_digest FROM archimancy_satellite_relay_receipts WHERE id = $1
    UNION ALL SELECT payload_digest FROM archimancy_satellite_quarantined_events WHERE id = $1
    UNION ALL SELECT payload_digest FROM archimancy_satellite_quarantine_decisions WHERE id = $1 AND payload_digest <> ''
    LIMIT 1`, [id]);
  return row ? String(row.payload_digest) : undefined;
}

/** Step 1, and every re-check: the same digest is `duplicate`, another is a recorded `conflict`. */
async function answerByDigest(sql: Pick<ApplicationPostgresSql, 'unsafe'>, install: string, event: SatelliteRelayEvent, digest: string): Promise<Result | undefined> {
  const known = await knownDigest(sql, satelliteRelayRecordId(install, event.id));
  if (known === undefined) return undefined;
  if (known === digest) return { id: event.id, outcome: 'duplicate' };
  await sql.unsafe('INSERT INTO archimancy_satellite_relay_conflicts (install, envelope_id, known_digest, sent_digest) VALUES ($1, $2, $3, $4)', [install, event.id, known, digest]);
  return { id: event.id, outcome: 'conflict', code: 'relay_payload_conflict' };
}

/**
 * The relay route (design 3.6.2): one batch for one admitted install.
 *
 * Batches are serialized per install by a short lease on its presence row.
 * Then each event, in batch order: answer by digest if its id is known;
 * retryable checks (an unknown contract, load shedding); the route's
 * refusals; the quarantine lane for a revoked install; then the `relay` operation,
 * mapping races to `duplicate` or `conflict`; then the advisory arrival row.
 * The first `retry` or error ends the batch: it and every later event answer
 * `retry`. The presence row records the batch afterwards.
 */
export async function relaySatelliteBatch(options: SatelliteRelayRouteOptions, install: SatelliteHubInstall, batch: SatelliteRelayBatch): Promise<SatelliteRelayResponse> {
  const { sql } = options;
  if (batch.release !== install.release) {
    throw new SatelliteRelayRequestError(403, 'satellite_release_mismatch', `the batch names release ${batch.release}, but install ${install.id} holds ${install.release}.`);
  }
  await sql.unsafe('INSERT INTO archimancy_satellite_install_presence (install, satellite) VALUES ($1, $2) ON CONFLICT (install) DO NOTHING', [install.id, install.satellite]);
  const owner = `batch:${randomUUID()}`;
  const leased = await sql.unsafe(`UPDATE archimancy_satellite_install_presence
    SET batch_owner = $2, batch_expires_at = $3::timestamptz + ($4::bigint * interval '1 millisecond')
    WHERE install = $1 AND (batch_owner IS NULL OR batch_expires_at <= $3::timestamptz) RETURNING install`,
  [install.id, owner, options.now().toISOString(), options.batchLeaseMs]);
  if (leased.length === 0) {
    return { results: batch.events.map(event => ({ id: event.id, outcome: 'retry' as const, code: 'relay_batch_leased' })) };
  }
  const batchDigest = satellitePayloadDigest({ ...batch });
  const results: Result[] = [];
  let stopped: string | undefined;
  try {
    for (const event of batch.events) {
      if (stopped) {
        results.push({ id: event.id, outcome: 'retry', code: stopped });
        continue;
      }
      try {
        const result = await relayEvent(options, install, event);
        await sql.unsafe(`INSERT INTO archimancy_satellite_relay_arrivals (id, install, envelope_id, local_sequence, satellite_time, batch_digest)
          VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [satelliteRelayRecordId(install.id, event.id), install.id, event.id, event.localSequence, event.occurredAt, batchDigest]);
        // One answer per event: a failed arrival row answers `retry`, and the resend answers by digest.
        results.push(result);
      } catch (error) {
        stopped = error instanceof Retry ? error.code : 'relay_error';
        results.push({ id: event.id, outcome: 'retry', code: stopped });
      }
    }
  } finally {
    const now = options.now();
    const sentAt = Date.parse(batch.sentAt);
    await sql.unsafe(`UPDATE archimancy_satellite_install_presence SET
      batch_owner = NULL, batch_expires_at = NULL, last_seen = $3::timestamptz,
      skew_ms = $4::bigint,
      watermark = CASE WHEN $5::boolean THEN GREATEST(watermark, $6::bigint) ELSE watermark END,
      drained_at = CASE WHEN $5::boolean AND $7::boolean THEN $3::timestamptz ELSE drained_at END,
      quarantined = (SELECT count(*) FROM archimancy_satellite_quarantined_events WHERE install = $1)
      WHERE install = $1 AND batch_owner = $2`,
    [install.id, owner, now.toISOString(), Number.isFinite(sentAt) ? now.getTime() - sentAt : null, stopped === undefined, batch.through, batch.empty]);
  }
  return { results };
}

async function relayEvent(options: SatelliteRelayRouteOptions, install: SatelliteHubInstall, event: SatelliteRelayEvent): Promise<Result> {
  const { sql } = options;
  const digest = satellitePayloadDigest(event.payload);
  // 1. Already seen, in either lane.
  const seen = await answerByDigest(sql, install.id, event, digest);
  if (seen) return seen;
  // 2. Retryable checks: nothing is recorded, and the satellite keeps the event.
  const contract = options.relayable.get(`${event.contract.name}\0${event.contract.version}`);
  if (!contract) throw new Retry('relay_contract_unknown');
  if (options.shedding?.()) throw new Retry('relay_load_shed');
  // 3. The route's refusals, recorded as rejected receipts without the payload, in either lane:
  // a quarantined event is one a reviewer may accept, so it must already pass them.
  const refusal: SatelliteRelayRefusal | undefined = !install.grant.emit.includes(event.contract.name) ? 'relay_event_not_granted'
    : Buffer.byteLength(JSON.stringify(event.payload), 'utf8') > options.maxPayloadBytes ? 'relay_payload_too_large'
      : !payloadValid(contract, event.payload) ? 'relay_payload_invalid'
        : undefined;
  // 4. The quarantine lane.
  if (install.lane === 'quarantine' && !refusal) return quarantine(options, install, event, digest);
  // 5. The operation.
  const recordId = satelliteRelayRecordId(install.id, event.id);
  const principal = await options.admitPrincipal({
    id: `satellite-relay:${install.satellite}`,
    kind: 'service',
    roles: ['archimancy-satellite-relay'],
    authenticationMethod: 'archimancy-framework-actor/satellite-relay',
    attributes: { install: install.id },
    causalPrincipalId: satelliteCausalPrincipalId(install.id, event),
  }, install.trustedContext);
  try {
    const result = await executeModelOperation<{ readonly replayed?: boolean }>(sql, {
      composition: options.composition,
      operation: options.relayOperation,
      input: {
        id: recordId, install: install.id, envelopeId: event.id, contract: event.contract.name, contractVersion: event.contract.version,
        payloadDigest: digest, ...(refusal ? { refusal } : { payload: event.payload }),
      },
      principal,
      deliveryId: recordId,
      trustedContext: install.trustedContext,
      digestSecret: options.digestSecret,
    });
    if (result?.replayed) return { id: event.id, outcome: 'duplicate' };
    // A refusal completes the operation with a rejected receipt; it isn't thrown.
    const receipt = modelOperationReceipt(result);
    if (receipt?.outcome === 'rejected') return { id: event.id, outcome: 'rejected', code: refusal ?? receipt.rejectionCode ?? 'relay_rejected' };
    return { id: event.id, outcome: 'accepted' };
  } catch (error) {
    if (error instanceof DurableCommandRejectedError) {
      if (error.replayed) return { id: event.id, outcome: 'duplicate' };
      return { id: event.id, outcome: 'rejected', code: refusal ?? rejectionCode(error) };
    }
    if (error instanceof SatelliteRelayInstallInactive) throw new Retry('relay_install_inactive');
    if (error instanceof SatelliteRelayAlreadyQuarantined || isModelOperationInputConflict(error)) {
      const answer = await answerByDigest(sql, install.id, event, digest);
      if (answer) return answer;
    }
    throw error;
  }
}

function rejectionCode(error: DurableCommandRejectedError): string {
  const code = Reflect.get(error.rejection.payload, 'rejectionCode') ?? Reflect.get(error.rejection.payload, 'code');
  return typeof code === 'string' && code ? code : error.rejection.name;
}

/**
 * The quarantine lane: in its own transaction, under the install row's lock
 * (the same row `relay` opens as its target), re-check for a receipt or a
 * decision, then insert the event if absent. The cap answers `retry`.
 */
async function quarantine(options: SatelliteRelayRouteOptions, install: SatelliteHubInstall, event: SatelliteRelayEvent, digest: string): Promise<Result> {
  return options.sql.begin(async (transaction) => {
    await transaction.unsafe('SELECT id FROM archimancy_satellite_installs WHERE id = $1 FOR UPDATE', [install.id]);
    const recheck = await answerByDigest(transaction, install.id, event, digest);
    if (recheck) return recheck;
    // Counted under the install lock, so the cap is exact.
    const [held] = await transaction.unsafe('SELECT count(*) AS held FROM archimancy_satellite_quarantined_events WHERE install = $1', [install.id]);
    if (Number(held?.held ?? 0) >= options.quarantineCap) throw new Retry('relay_quarantine_full');
    await transaction.unsafe(`INSERT INTO archimancy_satellite_quarantined_events
      (id, install, envelope_id, contract, contract_version, local_sequence, payload, payload_digest, trusted_context, principal_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10) ON CONFLICT (id) DO NOTHING`,
    [satelliteRelayRecordId(install.id, event.id), install.id, event.id, event.contract.name, event.contract.version, event.localSequence,
      JSON.stringify(event.payload), digest, JSON.stringify(install.trustedContext), event.principal?.id ?? null]);
    return { id: event.id, outcome: 'quarantined' as const };
  });
}
