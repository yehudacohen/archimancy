// typecast-file-boundary: test-only fakes read rows and requests they wrote themselves.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ApplicationSatelliteRelease } from '@archimancy/archimancy';
import { type ApplicationCredentialStoreWriter, ApplicationCredentialUnavailableError, assertApplicationCredentialReference } from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { canonicalJsonCompatibleV1Policy, canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import type { SatelliteChannelSigner } from './http-channel.js';
import { satelliteReleaseGrant } from './hub-installs.js';
import { type SatelliteInstallAdmission, type SatelliteInstallGrant, satelliteInstallPrincipal, satelliteInstallRefusal, type VerifyInstallRequest } from './install-request.js';
import { createSatelliteLanCertificateRequest, type SatelliteLanCertificateAnswer, type SatelliteLanCertificateIssuer } from './lan-certificate.js';
import { issueLanServerCertificate, lanCertificateAuthority, readLanCertificateSigningRequest } from './lan-pki.js';
import type { SatelliteHubChannel, SatelliteRelayBatch, SatelliteRelayEvent, SatelliteRelayOutcome, SatelliteRelayResponse } from './tether.js';
import { SatelliteHubUnreachable } from './tether.js';

/** The in-memory `CredentialStore` for tests. */
export function createMemorySatelliteCredentialStore(entries: Readonly<Record<string, string>> = {}): ApplicationCredentialStoreWriter {
  const values = new Map(Object.entries(entries));
  return Object.freeze({
    async has(reference: string) {
      assertApplicationCredentialReference(reference);
      return values.has(reference);
    },
    async resolve(reference: string) {
      assertApplicationCredentialReference(reference);
      const value = values.get(reference);
      if (value === undefined) throw new ApplicationCredentialUnavailableError(reference);
      return value;
    },
    async set(reference: string, value: string) {
      assertApplicationCredentialReference(reference);
      values.set(reference, value);
    },
    async delete(reference: string) {
      assertApplicationCredentialReference(reference);
      return values.delete(reference);
    },
  });
}

type Result = { readonly id: string; readonly outcome: SatelliteRelayOutcome; readonly code?: string };

/** A relay receipt: accepted keeps the payload, a refusal keeps only its code (design 3.6.2). */
export interface FakeHubRelayReceipt {
  readonly envelopeId: string;
  readonly contract: string;
  /** `local:<install>:<local principal>`, or `satellite-install:<install>` without one (3.6.2). */
  readonly causalPrincipalId: string;
  readonly outcome: 'accepted' | 'rejected';
  readonly code?: string;
  readonly payloadDigest: string;
  readonly payload?: object;
}

export interface FakeHubQuarantinedEvent {
  readonly envelopeId: string;
  readonly localSequence: number;
  readonly contract: { readonly name: string; readonly version: string };
  readonly payload: object;
  readonly payloadDigest: string;
  readonly principal?: { readonly id: string };
}

export interface FakeHubConflict {
  readonly install: string;
  readonly envelopeId: string;
  readonly knownDigest: string;
  readonly sentDigest: string;
  readonly at: string;
}

/** An event the hub re-emitted, on partition `<install>`, at the hub's next sequence. */
export interface FakeHubIngestedEvent {
  readonly install: string;
  readonly partitionKey: string;
  readonly hubSequence: number;
  readonly event: SatelliteRelayEvent;
}

export interface FakeHubPresence {
  readonly lastSeen?: string;
  readonly watermark: number;
  readonly drainedAt?: string;
  readonly skewMs?: number;
  readonly quarantined: number;
  readonly batchLease?: { readonly owner: string; readonly expiresAt: number };
}

export interface FakeSatelliteHubOptions {
  readonly now?: () => Date;
  /** Per release, the contracts it may relay (the `emit` entries of its grant). A release not listed may relay anything. */
  readonly relayManifests?: Readonly<Record<string, readonly string[]>>;
  /** Default 64 KB, the processor `maxInputBytes` budget. */
  readonly maxPayloadBytes?: number;
  /** Quarantined events kept per install before the lane answers `retry`. Default 1,000. */
  readonly quarantineCap?: number;
  readonly batchLeaseMs?: number;
}

/**
 * An in-process hub relay route for tests, following design 3.6.2 (rev 14).
 *
 * - State is partitioned by install; each install reaches the hub through its
 *   own `channel(install)`, as the install certificate identifies it.
 * - Batches are serialized per install by a short lease on the presence row;
 *   a second concurrent batch answers `retry` for every event.
 * - Every event checks the receipt, the quarantined row and the decision on
 *   every call: same digest is `duplicate`, a different one is `conflict` and
 *   a conflict-log entry.
 * - The batch-stop rule: the first `retry`, or any error, ends the batch, and
 *   that event and every later one answer `retry`.
 * - Revoked installs go to the quarantine store, inserted under the install
 *   lock after re-checking for a receipt or decision.
 */
export interface FakeSatelliteHub {
  channel(install: string): SatelliteHubChannel;
  enroll(install: string): void;
  revoke(install: string): void;
  /** The revocation lands after the route admits the next event but before its operation runs. */
  revokeBeforeNextOperation(install: string): void;
  setOnline(online: boolean): void;
  /** The next batch commits on the hub but its answer never arrives. */
  loseNextAnswer(): void;
  /** Answer `retry` for this contract, as a hub rolled back below the release would. */
  setContractKnown(name: string, known: boolean): void;
  /** Answer `retry` as load shedding (`429`) would. */
  shedLoad(shed: boolean): void;
  /** The operation for the n-th event (0-based) of the install's next batch throws, as a deadlock would. */
  failOperation(install: string, eventIndex: number): void;
  /** Hold the install's next batch at its first event until the returned release is called. */
  pauseNextBatch(install: string): () => void;
  /** Review a quarantined event. A second decision replays the first. */
  decide(install: string, envelopeId: string, decision: 'accept' | 'void'): Promise<'accepted' | 'voided' | 'duplicate'>;
  readonly ingested: readonly FakeHubIngestedEvent[];
  readonly conflicts: readonly FakeHubConflict[];
  readonly voided: readonly { readonly install: string; readonly envelopeId: string; readonly contract: string }[];
  receipts(install: string): readonly FakeHubRelayReceipt[];
  quarantined(install: string): readonly FakeHubQuarantinedEvent[];
  batches(install: string): readonly SatelliteRelayBatch[];
  presence(install: string): FakeHubPresence;
}

class FakeHubRetry extends Error {
  constructor(readonly code: string) { super(code); }
}

function digestOf(payload: object): string {
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(payload, canonicalJsonCompatibleV1Policy)).digest('hex')}`;
}

interface InstallState {
  state: 'active' | 'revoked';
  revokeBeforeOperation: boolean;
  failAt: number | undefined;
  pause: Promise<void> | undefined;
  lock: Promise<void>;
  readonly receipts: Map<string, FakeHubRelayReceipt>;
  readonly quarantined: Map<string, FakeHubQuarantinedEvent>;
  readonly decisions: Map<string, { readonly decision: 'accept' | 'void'; readonly payloadDigest: string }>;
  readonly batches: SatelliteRelayBatch[];
  presence: FakeHubPresence;
}

export function createFakeSatelliteHub(options: FakeSatelliteHubOptions = {}): FakeSatelliteHub {
  const now = options.now ?? (() => new Date());
  const maxPayloadBytes = options.maxPayloadBytes ?? 65_536;
  const quarantineCap = options.quarantineCap ?? 1_000;
  const batchLeaseMs = options.batchLeaseMs ?? 30_000;
  const installs = new Map<string, InstallState>();
  const ingested: FakeHubIngestedEvent[] = [];
  const conflicts: FakeHubConflict[] = [];
  const voided: { install: string; envelopeId: string; contract: string }[] = [];
  const unknownContracts = new Set<string>();
  let offlineSince: string | undefined;
  let loseAnswer = false;
  let shedding = false;
  let hubSequence = 0;
  let leaseOwners = 0;

  const install = (id: string): InstallState => {
    let state = installs.get(id);
    if (!state) {
      state = {
        state: 'active', revokeBeforeOperation: false, failAt: undefined, pause: undefined, lock: Promise.resolve(),
        receipts: new Map(), quarantined: new Map(), decisions: new Map(), batches: [],
        presence: { watermark: 0, quarantined: 0 },
      };
      installs.set(id, state);
    }
    return state;
  };

  /** The install row's lock: one install's operations and quarantine inserts apply one at a time. */
  const underInstallLock = async <T>(state: InstallState, work: () => Promise<T> | T): Promise<T> => {
    const previous = state.lock;
    let release!: () => void;
    state.lock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  };

  /** Step 1, and the re-check under the lock: answers by digest when the id is already known. */
  const known = (id: string, state: InstallState, event: SatelliteRelayEvent, digest: string): Result | undefined => {
    const knownDigest = state.receipts.get(event.id)?.payloadDigest
      ?? state.quarantined.get(event.id)?.payloadDigest
      ?? state.decisions.get(event.id)?.payloadDigest;
    if (knownDigest === undefined) return undefined;
    if (knownDigest === digest) return { id: event.id, outcome: 'duplicate' };
    conflicts.push({ install: id, envelopeId: event.id, knownDigest, sentDigest: digest, at: now().toISOString() });
    return { id: event.id, outcome: 'conflict', code: 'relay_payload_conflict' };
  };

  const processEvent = async (id: string, state: InstallState, batch: SatelliteRelayBatch, event: SatelliteRelayEvent, index: number): Promise<Result> => {
    const digest = digestOf(event.payload);
    const seen = known(id, state, event, digest);
    if (seen) return seen;
    if (unknownContracts.has(event.contract.name)) throw new FakeHubRetry('relay_contract_unknown');
    if (shedding) throw new FakeHubRetry('relay_load_shed');
    // The route's refusals come before the quarantine lane: a reviewer may accept only what would pass them.
    const manifest = options.relayManifests?.[batch.release];
    const refusal = manifest && !manifest.includes(event.contract.name) ? 'relay_event_not_granted'
      : Buffer.byteLength(JSON.stringify(event.payload), 'utf8') > maxPayloadBytes ? 'relay_payload_too_large'
        : undefined;
    if (state.state === 'revoked' && !refusal) {
      return underInstallLock(state, () => {
        const recheck = known(id, state, event, digest);
        if (recheck) return recheck;
        if (state.presence.quarantined >= quarantineCap) throw new FakeHubRetry('relay_quarantine_full');
        state.quarantined.set(event.id, {
          envelopeId: event.id, localSequence: event.localSequence, contract: event.contract, payload: structuredClone(event.payload), payloadDigest: digest,
          ...(event.principal ? { principal: event.principal } : {}),
        });
        state.presence = { ...state.presence, quarantined: state.presence.quarantined + 1 };
        return { id: event.id, outcome: 'quarantined' as const };
      });
    }
    if (state.revokeBeforeOperation) {
      state.revokeBeforeOperation = false;
      state.state = 'revoked';
    }
    // The `relay` operation: opens the install row (its lock), refuses an id
    // already in the other lane, checks the install, then records and re-emits.
    return underInstallLock(state, () => {
      if (state.failAt === index) {
        state.failAt = undefined;
        throw new Error('injected operation failure (deadlock detected)');
      }
      const recheck = known(id, state, event, digest);
      if (recheck) return recheck;
      if (refusal) {
        state.receipts.set(event.id, { envelopeId: event.id, contract: event.contract.name, causalPrincipalId: causalPrincipalId(id, event), outcome: 'rejected', code: refusal, payloadDigest: digest });
        return { id: event.id, outcome: 'rejected' as const, code: refusal };
      }
      if (state.state !== 'active') throw new FakeHubRetry('relay_install_inactive');
      state.receipts.set(event.id, { envelopeId: event.id, contract: event.contract.name, causalPrincipalId: causalPrincipalId(id, event), outcome: 'accepted', payloadDigest: digest, payload: structuredClone(event.payload) });
      hubSequence += 1;
      ingested.push({ install: id, partitionKey: id, hubSequence, event: structuredClone(event) });
      return { id: event.id, outcome: 'accepted' as const };
    });
  };

  const relay = async (id: string, batch: SatelliteRelayBatch): Promise<SatelliteRelayResponse> => {
    if (offlineSince) throw new SatelliteHubUnreachable('relay', offlineSince);
    const state = install(id);
    state.batches.push(structuredClone(batch));
    const at = now().getTime();
    const lease = state.presence.batchLease;
    if (lease && lease.expiresAt > at) {
      return { results: batch.events.map(event => ({ id: event.id, outcome: 'retry' as const, code: 'relay_batch_leased' })) };
    }
    leaseOwners += 1;
    const owner = `batch-${leaseOwners}`;
    state.presence = { ...state.presence, batchLease: { owner, expiresAt: at + batchLeaseMs } };
    const pause = state.pause;
    state.pause = undefined;
    const results: Result[] = [];
    let stopped: string | undefined;
    try {
      if (pause) await pause;
      for (const [index, event] of batch.events.entries()) {
        if (stopped) { results.push({ id: event.id, outcome: 'retry', code: stopped }); continue; }
        try {
          results.push(await processEvent(id, state, batch, event, index));
        } catch (error) {
          stopped = error instanceof FakeHubRetry ? error.code : 'relay_error';
          results.push({ id: event.id, outcome: 'retry', code: stopped });
        }
      }
    } finally {
      const { batchLease: _released, ...presence } = state.presence;
      state.presence = {
        ...presence,
        lastSeen: now().toISOString(),
        skewMs: now().getTime() - Date.parse(batch.sentAt),
        ...(stopped ? {} : { watermark: Math.max(state.presence.watermark, batch.through) }),
        ...(!stopped && batch.empty ? { drainedAt: now().toISOString() } : {}),
      };
    }
    if (loseAnswer) {
      loseAnswer = false;
      throw new SatelliteHubUnreachable('relay', now().toISOString());
    }
    return { results };
  };

  return {
    channel: (id: string) => Object.freeze({ relay: (batch: SatelliteRelayBatch) => relay(id, batch) }),
    enroll(id) { install(id).state = 'active'; },
    revoke(id) { install(id).state = 'revoked'; },
    revokeBeforeNextOperation(id) { install(id).revokeBeforeOperation = true; },
    setOnline(online) { offlineSince = online ? undefined : (offlineSince ?? now().toISOString()); },
    loseNextAnswer() { loseAnswer = true; },
    setContractKnown(name, isKnown) { if (isKnown) unknownContracts.delete(name); else unknownContracts.add(name); },
    shedLoad(shed) { shedding = shed; },
    failOperation(id, eventIndex) { install(id).failAt = eventIndex; },
    pauseNextBatch(id) {
      let release!: () => void;
      install(id).pause = new Promise<void>((resolve) => { release = resolve; });
      return () => release();
    },
    async decide(id, envelopeId, decision) {
      const state = install(id);
      return underInstallLock(state, () => {
        const prior = state.decisions.get(envelopeId);
        if (prior) return prior.decision === 'accept' ? 'accepted' : 'voided';
        if (state.receipts.has(envelopeId)) return 'duplicate';
        const held = state.quarantined.get(envelopeId);
        if (!held) throw new Error(`No quarantined event ${envelopeId} for ${id}.`);
        state.decisions.set(envelopeId, { decision, payloadDigest: held.payloadDigest });
        state.quarantined.delete(envelopeId);
        state.presence = { ...state.presence, quarantined: state.presence.quarantined - 1 };
        if (decision === 'void') {
          voided.push({ install: id, envelopeId, contract: held.contract.name });
          return 'voided';
        }
        hubSequence += 1;
        ingested.push({
          install: id, partitionKey: id, hubSequence,
          event: {
            id: envelopeId, localSequence: held.localSequence, contract: held.contract, payload: held.payload, occurredAt: now().toISOString(),
            ...(held.principal ? { principal: held.principal } : {}),
          },
        });
        return 'accepted';
      });
    },
    get ingested() { return [...ingested]; },
    get conflicts() { return [...conflicts]; },
    get voided() { return [...voided]; },
    receipts: (id) => [...install(id).receipts.values()],
    quarantined: (id) => [...install(id).quarantined.values()],
    batches: (id) => [...install(id).batches],
    presence: (id) => install(id).presence,
  };
}

/** The prefix keeps a local name from ever matching a hub identity (3.6.2, T9). */
function causalPrincipalId(install: string, event: SatelliteRelayEvent): string {
  return event.principal ? `local:${install}:${event.principal.id}` : `satellite-install:${install}`;
}

const testCredentialScheme = 'Archimancy-Satellite-Test';

function testSignature(key: string, request: { readonly method: string; readonly path: string; readonly body: Uint8Array }): string {
  const bodyDigest = createHash('sha256').update(request.body).digest('hex');
  return createHmac('sha256', key).update(`${request.method.toUpperCase()}\n${request.path}\n${bodyDigest}`).digest('hex');
}

/**
 * TEST ONLY. Signs hub requests with a static per-install key: an HMAC over
 * the method, the path and the body digest. It has no certificate, no hub
 * nonce and no replay protection; production hubs use
 * `createSatelliteInstallVerifier` and satellites `createSatelliteRequestSigner`.
 */
export function testSatelliteInstallSigner(install: string, key: string): SatelliteChannelSigner {
  return Object.freeze({
    sign: async (request: { readonly method: string; readonly path: string; readonly body: Uint8Array }) => ({
      authorization: `${testCredentialScheme} install="${install}", signature="${testSignature(key, request)}"`,
      'x-archimancy-sent-at': new Date().toISOString(),
    }),
    accept: () => {},
    addNonces: () => {},
  });
}

export interface TestSatelliteInstallVerifierOptions {
  /** The hub database: the install row is read on every request, as the real verifier reads it. */
  readonly sql: Pick<ApplicationPostgresSql, 'unsafe'>;
  /** Static keys by install id. */
  readonly keys: Readonly<Record<string, string>>;
  /** Live releases; an install's grant is its release's. */
  readonly releases: readonly ApplicationSatelliteRelease[];
  /** Grants for releases the hub no longer declares (an old release still relays, 3.6.5). */
  readonly grants?: Readonly<Record<string, SatelliteInstallGrant>>;
}

function rowJson(value: unknown): Record<string, unknown> {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

/**
 * TEST ONLY. A `VerifyInstallRequest` over static keys: the install's row
 * supplies the lane, the trusted context and the claims, as the certificate
 * and row do in stage C2. Nonces are not checked.
 */
export function createTestSatelliteInstallVerifier(options: TestSatelliteInstallVerifierOptions): VerifyInstallRequest {
  return async (request) => {
    const header = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1] ?? '';
    const match = new RegExp(`^${testCredentialScheme} install="([^"]+)", signature="([0-9a-f]{64})"$`, 'u').exec(header);
    if (!match?.[1] || !match[2]) return satelliteInstallRefusal('satellite_credential_missing', 'no test install credential.');
    const install = match[1];
    const key = options.keys[install];
    if (!key) return satelliteInstallRefusal('satellite_certificate_invalid', `no test key for install ${install}.`);
    const expected = Buffer.from(testSignature(key, request), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) return satelliteInstallRefusal('satellite_signature_invalid', 'the test signature does not verify.');
    const [row] = await options.sql.unsafe('SELECT satellite, state, release, labels, time_zone, operator, trusted_context FROM archimancy_satellite_installs WHERE id = $1', [install]);
    if (!row) return satelliteInstallRefusal('satellite_install_unknown', `install ${install} is not enrolled.`);
    const satellite = String(row.satellite);
    const release = String(row.release);
    const declared = options.releases.find(candidate => candidate.satellite === satellite && candidate.release === release);
    const grant = declared ? satelliteReleaseGrant(declared) : options.grants?.[release] ?? { emit: [], pull: [], call: [] };
    const sentAt = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'x-archimancy-sent-at')?.[1];
    return Object.freeze({
      ok: true as const, install, satellite, lane: row.state === 'active' ? 'active' as const : 'quarantine' as const,
      trustedContext: rowJson(row.trusted_context) as Record<string, JsonValue>,
      claims: Object.freeze({
        release, labels: rowJson(row.labels) as Record<string, string>, timeZone: String(row.time_zone),
        operator: rowJson(row.operator) as { id: string; kind: string; role: string }, grant,
      }),
      principal: satelliteInstallPrincipal(install, satellite, release),
      ...(sentAt ? { sentAt } : {}),
    });
  };
}

/**
 * A local test CA standing in for the hub's DNS-01 issuer (the C2 contract).
 * The CA is name-constrained to `domain`, so trusting it for a test vouches
 * for nothing outside that domain. `nameFor` gives `<install-hash>.<domain>`.
 */
export interface TestSatelliteLanIssuer extends SatelliteLanCertificateIssuer {
  /** The CA certificate to trust in a test client. */
  readonly caPem: string;
  /** Signs a leaf for any name, skipping the install checks: for testing the CA's own constraint. */
  signUnchecked(name: string): Promise<{ readonly key: string; readonly chain: string }>;
}

export async function createTestSatelliteLanIssuer(options: { readonly domain?: string; readonly now?: () => Date } = {}): Promise<TestSatelliteLanIssuer> {
  const domain = (options.domain ?? 'satellites.test').toLowerCase();
  const now = options.now ?? (() => new Date());
  const notBefore = new Date(now().getTime() - 60_000);
  const authority = await lanCertificateAuthority({ commonName: `Archimancy satellite test CA (${domain})`, permittedDomain: domain, notBefore, notAfter: new Date(notBefore.getTime() + 2 * 86_400_000) });
  const sign = async (csr: string) => {
    const read = await readLanCertificateSigningRequest(csr);
    if (!read) return undefined;
    const leaf = await issueLanServerCertificate(authority, { name: read.name, request: read.request, notBefore, notAfter: new Date(notBefore.getTime() + 86_400_000) });
    return { name: read.name, chain: `${leaf.pem}${authority.pem}`, expiresAt: leaf.notAfter.toISOString() };
  };

  const nameFor = (admission: SatelliteInstallAdmission) => `${createHash('sha256').update(admission.install).digest('hex').slice(0, 16)}.${domain}`;
  return Object.freeze({
    caPem: authority.pem,
    nameFor,
    async request(admission: SatelliteInstallAdmission, input: { readonly csr: string }): Promise<SatelliteLanCertificateAnswer> {
      if (admission.lane !== 'active') return { status: 'refused', reason: 'install_not_active' };
      const read = await readLanCertificateSigningRequest(input.csr);
      if (!read) return { status: 'refused', reason: 'csr_invalid' };
      if (read.name !== nameFor(admission)) return { status: 'refused', reason: 'name_not_allowed' };
      const issued = await sign(input.csr);
      if (!issued) return { status: 'refused', reason: 'csr_invalid' };
      return { status: 'issued', chain: issued.chain, expiresAt: issued.expiresAt };
    },
    async signUnchecked(name: string) {
      const request = await createSatelliteLanCertificateRequest(name);
      const issued = await sign(request.csr);
      if (!issued) throw new Error('The test CSR did not verify.');
      return { key: request.key, chain: issued.chain };
    },
  });
}
