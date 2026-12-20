import { randomBytes } from 'node:crypto';
import type { ApplicationSatelliteEnrollmentApproval } from '@archimancy/archimancy';
import type { JsonValue } from '@archimancy/core';
import type { ApplicationOAuthClient, ApplicationOAuthDeviceAuthorizationService } from '@archimancy/identity';
import type { SatelliteNonce, SatelliteNonceStore } from './install-admission.js';
import {
  issueSatelliteInstallCertificate,
  type SatelliteCertificateAuthority,
  type SatelliteInstallPublicKey,
  satelliteKeyThumbprint,
  satellitePublicKeyObject,
} from './install-certificate.js';
import type { SatelliteInstallAdmission, SatelliteInstallClaims, SatelliteInstallGrant } from './install-request.js';

/** The OAuth scope an installer's device authorization asks for. */
export const satelliteEnrollmentScope = 'archimancy.satellite/enroll';

/** The hub's record of an install: the `SatelliteInstall` row plus its enrolled key. */
export interface SatelliteInstallRecord {
  readonly install: string;
  readonly satellite: string;
  readonly state: 'active' | 'revoked';
  readonly revokedAt?: string;
  /** RFC 7638 thumbprint of the install key; fixed for the install's life. */
  readonly keyThumbprint: string;
  readonly key: SatelliteInstallPublicKey;
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly release: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly timeZone: string;
  readonly operator: SatelliteInstallClaims['operator'];
  /** The principal who approved the enrollment; the enrollment's receipt names it. */
  readonly approvedBy: string;
}

/** Where the hub keeps installs. The hub module binds it to its `SatelliteInstall` model. */
export interface SatelliteInstallRegistry {
  /** Records a new install; refuses an id that exists. */
  register(record: SatelliteInstallRecord): Promise<void>;
  read(install: string): Promise<SatelliteInstallRecord | undefined>;
  revoke(install: string, at: Date): Promise<void>;
  /** Records the release an active install now runs; renewal calls it once the hub declares that release. */
  updateRelease(install: string, release: string): Promise<void>;
}

/**
 * Whether an operator still holds the role the install acts for (B3). The
 * hub answers from its role bindings now, not from what was true at
 * enrollment; renewal and approval both ask.
 */
export interface SatelliteOperatorRoles {
  holds(operator: SatelliteInstallClaims['operator']): Promise<boolean>;
}

export class SatelliteEnrollmentError extends Error {
  readonly code:
    | 'SATELLITE_ENROLLMENT_SCOPE_INVALID'
    | 'SATELLITE_ENROLLMENT_RELEASE_UNKNOWN'
    | 'SATELLITE_ENROLLMENT_OPERATOR_INVALID'
    | 'SATELLITE_ENROLLMENT_TIME_ZONE_INVALID'
    | 'SATELLITE_ENROLLMENT_LABELS_INVALID'
    | 'SATELLITE_ENROLLMENT_KEY_INVALID'
    | 'SATELLITE_ENROLLMENT_INSTALL_MISSING'
    | 'SATELLITE_ENROLLMENT_SATELLITE_MISMATCH';
  constructor(code: SatelliteEnrollmentError['code'], message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteEnrollmentError';
    this.code = code;
  }
}

export type SatelliteRenewalRefusal = 'install_revoked' | 'install_unknown' | 'operator_role_revoked' | 'release_unknown';

export interface SatelliteEnrollmentPoll {
  readonly status: 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token' | 'invalid_grant';
}

export interface SatelliteEnrollmentIssued {
  readonly status: 'approved';
  readonly install: string;
  /** The compact install certificate (see `install-certificate.ts`). */
  readonly certificate: string;
}

export interface SatelliteEnrollmentsOptions {
  /** The framework device authorization grant (RFC 8628) the installer client uses. */
  readonly devices: ApplicationOAuthDeviceAuthorizationService;
  /** The installer's public OAuth client; it must allow the device grant and `satelliteEnrollmentScope`. */
  readonly client: ApplicationOAuthClient;
  readonly authority: SatelliteCertificateAuthority;
  readonly installs: SatelliteInstallRegistry;
  readonly nonces: SatelliteNonceStore;
  readonly roles: SatelliteOperatorRoles;
  /** The hub's scope keys: an install's trusted context has exactly these plus `satellite` and `install`. */
  readonly scopeKeys: readonly string[];
  /** The generated grant of a declared release, or `undefined` for a release the hub doesn't know. */
  readonly grantFor: (satellite: string, release: string) => SatelliteInstallGrant | undefined;
  readonly now?: () => Date;
  readonly lifetimeSeconds?: number;
}

/**
 * The hub side of install enrollment (G10, design 3.6.1): an installer asks
 * for a device code over its own public key, a person with the operator role
 * approves the user code (`<satellite>.enrollments.approve`), which
 * registers the install under the approver, and the installer's next poll
 * returns its first install certificate. Renewal re-reads the install and the operator's role.
 */
export interface SatelliteEnrollments {
  /** Device authorization request (RFC 8628 3.1), bound to the installer's key. */
  requestDevice(input: { readonly satellite: string; readonly key: SatelliteInstallPublicKey }): Promise<{
    readonly deviceCode: string;
    readonly userCode: string;
    readonly expiresIn: number;
    readonly interval: number;
  }>;
  /** What an approver sees for a user code. */
  inspect(userCode: string): Promise<{ readonly satellite: string; readonly keyThumbprint: string; readonly expiresAt: string }>;
  approve(input: SatelliteEnrollmentApproval): Promise<{ readonly install: string }>;
  deny(input: { readonly userCode: string; readonly deniedBy: { readonly id: string }; readonly satellite?: string }): Promise<void>;
  /** Device access token request (RFC 8628 3.4); the token is the install certificate. */
  poll(input: { readonly deviceCode: string }): Promise<SatelliteEnrollmentPoll | SatelliteEnrollmentIssued>;
  /**
   * Renews an admitted install's certificate (24 hours), expired or not.
   * `release` is the release the install runs now: after an update it
   * differs from the install's recorded release, and the hub moves the
   * install to it if it declares it (its grant comes with it).
   */
  renew(admission: SatelliteInstallAdmission, request?: { readonly release?: string }): Promise<{ readonly ok: true; readonly certificate: string } | { readonly ok: false; readonly reason: SatelliteRenewalRefusal }>;
  /** The nonce route: nonces for an install admitted without one. */
  issueNonces(admission: SatelliteInstallAdmission, count?: number): Promise<readonly SatelliteNonce[]>;
  revoke(install: string): Promise<void>;
}

/**
 * An approval, as `<satellite>.enrollments.approve` passes it. `satellite`,
 * when given, must be the satellite the device code was requested for.
 */
export interface SatelliteEnrollmentApproval extends ApplicationSatelliteEnrollmentApproval {
  readonly satellite?: string;
}

export function createSatelliteEnrollments(options: SatelliteEnrollmentsOptions): SatelliteEnrollments {
  const now = options.now ?? (() => new Date());
  const scopeKeys = [...new Set(options.scopeKeys)];
  for (const key of scopeKeys) {
    if (key === 'satellite' || key === 'install') throw new Error(`The scope key ${key} is reserved.`);
  }

  const certificateFor = (record: SatelliteInstallRecord) => {
    const grant = options.grantFor(record.satellite, record.release);
    if (!grant) return undefined;
    return issueSatelliteInstallCertificate({
      authority: options.authority,
      satellite: record.satellite,
      install: record.install,
      key: record.key,
      trustedContext: record.trustedContext,
      claims: Object.freeze({ release: record.release, labels: record.labels, timeZone: record.timeZone, operator: record.operator, grant }),
      now: now(),
      ...(options.lifetimeSeconds ? { lifetimeSeconds: options.lifetimeSeconds } : {}),
    });
  };

  return Object.freeze({
    async requestDevice(input: { readonly satellite: string; readonly key: SatelliteInstallPublicKey }) {
      if (!input.satellite.trim()) throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_KEY_INVALID', 'The satellite name is required.');
      try {
        satellitePublicKeyObject(input.key);
      } catch {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_KEY_INVALID', 'The install key is not an Ed25519 public key.');
      }
      const key = { kty: 'OKP', crv: 'Ed25519', x: input.key.x } as const;
      return options.devices.authorize({
        client: options.client,
        scopes: [satelliteEnrollmentScope],
        binding: { satellite: input.satellite, key: { ...key }, keyThumbprint: satelliteKeyThumbprint(key) },
      });
    },

    async inspect(userCode: string) {
      const record = await options.devices.inspect(userCode);
      return Object.freeze({ satellite: String(record.binding.satellite), keyThumbprint: String(record.binding.keyThumbprint), expiresAt: record.expiresAt });
    },

    async approve(input: SatelliteEnrollmentApproval) {
      const pending = await options.devices.inspect(input.userCode);
      const satellite = String(pending.binding.satellite);
      if (input.satellite !== undefined && input.satellite !== satellite) {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_SATELLITE_MISMATCH', `The user code is for satellite ${satellite}, not ${input.satellite}.`);
      }
      if (!options.grantFor(satellite, input.release)) {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_RELEASE_UNKNOWN', `The hub declares no release ${input.release} of ${satellite}.`);
      }
      const scope = checkedScope(scopeKeys, input.scope, input.approvedBy.trustedContext);
      checkTimeZone(input.timeZone);
      const labels = checkedLabels(input.labels ?? {});
      if (!input.operator.id.trim() || !input.operator.role.trim() || !await options.roles.holds(input.operator)) {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_OPERATOR_INVALID', 'The operator does not hold the role the install would act for.');
      }
      if (!input.approvedBy.id.trim()) throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_OPERATOR_INVALID', 'The approving principal is required.');
      const install = `inst_${randomBytes(12).toString('base64url')}`;
      const key = readKey(pending.binding.key);
      // The approval is the enrollment: the install is registered now, by the
      // hub operation the approver runs, so its receipt names the approver.
      await options.installs.register(Object.freeze({
        install,
        satellite,
        state: 'active',
        keyThumbprint: satelliteKeyThumbprint(key),
        key,
        // `satellite` and `install` last: the scope can't set them (checked above).
        trustedContext: Object.freeze({ ...scope, satellite, install }),
        release: input.release,
        labels: Object.freeze({ ...labels }),
        timeZone: input.timeZone,
        operator: Object.freeze({ id: input.operator.id, kind: input.operator.kind, role: input.operator.role }),
        approvedBy: input.approvedBy.id,
      }));
      try {
        await options.devices.decide({ userCode: input.userCode, decision: 'approve', principal: { id: input.approvedBy.id }, grant: { install } });
      } catch (error) {
        // Another approver decided the code first, or it expired: no installer will ever hold this
        // install's certificate, so it is revoked rather than left active. (Registering after the
        // decision instead would let the installer's one approved poll find no install.)
        await options.installs.revoke(install, now());
        throw error;
      }
      return Object.freeze({ install });
    },

    async deny(input: { readonly userCode: string; readonly deniedBy: { readonly id: string }; readonly satellite?: string }) {
      if (input.satellite !== undefined && String((await options.devices.inspect(input.userCode)).binding.satellite) !== input.satellite) {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_SATELLITE_MISMATCH', `The user code is not for satellite ${input.satellite}.`);
      }
      await options.devices.decide({ userCode: input.userCode, decision: 'deny', principal: { id: input.deniedBy.id } });
    },

    async poll(input: { readonly deviceCode: string }) {
      const polled = await options.devices.poll({ clientId: options.client.id, deviceCode: input.deviceCode });
      if (polled.status !== 'approved') return Object.freeze({ status: polled.status });
      const { binding } = polled.authorization;
      const install = String(polled.authorization.decision?.grant?.install ?? '');
      const record = install ? await options.installs.read(install) : undefined;
      // The approval registered the install over the key the device request bound.
      if (!record || record.satellite !== String(binding.satellite) || record.keyThumbprint !== satelliteKeyThumbprint(readKey(binding.key))) {
        throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_INSTALL_MISSING', 'The approved enrollment has no registered install for this key.');
      }
      if (record.state !== 'active') return Object.freeze({ status: 'access_denied' as const });
      const certificate = certificateFor(record);
      if (!certificate) throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_RELEASE_UNKNOWN', `The hub no longer declares release ${record.release}.`);
      return Object.freeze({ status: 'approved' as const, install, certificate });
    },

    async renew(admission: SatelliteInstallAdmission, request: { readonly release?: string } = {}) {
      const current = await options.installs.read(admission.install);
      if (!current || current.satellite !== admission.satellite) return { ok: false as const, reason: 'install_unknown' as const };
      if (current.state !== 'active') return { ok: false as const, reason: 'install_revoked' as const };
      if (!await options.roles.holds(current.operator)) return { ok: false as const, reason: 'operator_role_revoked' as const };
      let record = current;
      if (request.release !== undefined && request.release !== current.release) {
        // An updated install renews under the release it now runs, if the hub declares it.
        if (!options.grantFor(current.satellite, request.release)) return { ok: false as const, reason: 'release_unknown' as const };
        await options.installs.updateRelease(current.install, request.release);
        record = Object.freeze({ ...current, release: request.release });
      }
      const certificate = certificateFor(record);
      if (!certificate) return { ok: false as const, reason: 'release_unknown' as const };
      return { ok: true as const, certificate };
    },

    async issueNonces(admission: SatelliteInstallAdmission, count = 4) {
      return options.nonces.issue(admission.install, count, now());
    },

    async revoke(install: string) {
      await options.installs.revoke(install, now());
    },
  });
}

/** An in-memory install registry, for tests and the local hub. */
export function createMemorySatelliteInstallRegistry(): SatelliteInstallRegistry & { readonly installs: ReadonlyMap<string, SatelliteInstallRecord> } {
  const installs = new Map<string, SatelliteInstallRecord>();
  return Object.freeze({
    installs,
    async register(record: SatelliteInstallRecord) {
      if (installs.has(record.install)) throw new Error(`Install ${record.install} is already registered.`);
      installs.set(record.install, record);
    },
    async read(install: string) { return installs.get(install); },
    async revoke(install: string, at: Date) {
      const record = installs.get(install);
      if (record) installs.set(install, Object.freeze({ ...record, state: 'revoked' as const, revokedAt: at.toISOString() }));
    },
    async updateRelease(install: string, release: string) {
      const record = installs.get(install);
      if (record?.state === 'active') installs.set(install, Object.freeze({ ...record, release }));
    },
  });
}

function checkedScope(
  keys: readonly string[],
  scope: Readonly<Record<string, JsonValue>>,
  approver: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  const extra = Object.keys(scope).filter(key => !keys.includes(key));
  if (extra.length > 0) throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_SCOPE_INVALID', `The hub has no scope key ${extra.join(', ')}.`);
  const checked: Record<string, JsonValue> = {};
  for (const key of keys) {
    const value = scope[key];
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_SCOPE_INVALID', `The scope needs a value for ${key}.`);
    }
    // The approver can enroll only inside its own scope.
    if (Object.hasOwn(approver, key) && approver[key] !== value) {
      throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_SCOPE_INVALID', `The approver may not enroll an install outside its own ${key}.`);
    }
    checked[key] = value;
  }
  return Object.freeze(checked);
}

function checkTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_TIME_ZONE_INVALID', `${timeZone} is not an IANA time zone.`);
  }
}

function checkedLabels(labels: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const entries = Object.entries(labels);
  if (entries.length > 32 || entries.some(([key, value]) => !/^[a-z0-9][a-z0-9._/-]{0,62}$/u.test(key) || typeof value !== 'string' || value.length > 256)) {
    throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_LABELS_INVALID', 'Labels are up to 32 lowercase keys with string values of up to 256 characters.');
  }
  return Object.freeze(Object.fromEntries(entries));
}

function readKey(value: JsonValue | undefined): SatelliteInstallPublicKey {
  const record = jsonRecord(value);
  if (record.kty !== 'OKP' || record.crv !== 'Ed25519' || typeof record.x !== 'string') {
    throw new SatelliteEnrollmentError('SATELLITE_ENROLLMENT_KEY_INVALID', 'The device authorization holds no install key.');
  }
  return Object.freeze({ kty: 'OKP', crv: 'Ed25519', x: record.x });
}

function jsonRecord(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> {
  return isJsonObject(value) ? value : {};
}

function isJsonObject(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
