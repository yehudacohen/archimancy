import type { KeyObject } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { satelliteKeyThumbprint, satellitePublicKeyObject, verifySatelliteInstallCertificate } from './install-certificate.js';
import {
  type SatelliteInstallVerification,
  satelliteInstallPrincipal,
  satelliteInstallRefusal,
  type VerifyInstallRequest,
} from './install-request.js';
import { headerValue, satelliteCertificateHeader, verifySatelliteRequestSignature } from './install-signature.js';

/**
 * Hub-issued request nonces (design 3.6.1): single-use, valid for 10 minutes
 * by the hub's clock, bound to one install. A satellite whose clock drifts is
 * never locked out, and a captured request can't be replayed.
 */
export interface SatelliteNonceStore {
  issue(install: string, count: number, now: Date): Promise<readonly SatelliteNonce[]>;
  /** True exactly once for a nonce issued to this install and unexpired at `now`. */
  consume(install: string, nonce: string, now: Date): Promise<boolean>;
}

export interface SatelliteNonce {
  readonly nonce: string;
  readonly expiresAt: string;
}

export const satelliteNonceLifetimeMs = 10 * 60_000;

/** What admission reads from the install's `SatelliteInstall` row on every request. */
export interface SatelliteInstallRowReader {
  read(install: string): Promise<{
    readonly satellite: string;
    readonly state: 'active' | 'revoked';
    /** RFC 7638 thumbprint of the enrolled install key; renewal never changes it. */
    readonly keyThumbprint: string;
  } | undefined>;
}

/**
 * The certificate verifier of the hub's satellite server: the production
 * `VerifyInstallRequest` (3.6.1). It checks the certificate against the
 * satellite CA, the RFC 9421 signature with the certificate's key, the nonce,
 * and the install row; the answer carries only what the certificate says.
 */
export function createSatelliteInstallVerifier(options: {
  /** The satellite CA public keys by key id; more than one during a CA rotation. */
  readonly authorities: ReadonlyMap<string, KeyObject>;
  readonly installs: SatelliteInstallRowReader;
  readonly nonces: SatelliteNonceStore;
  readonly now?: () => Date;
}): VerifyInstallRequest {
  const now = options.now ?? (() => new Date());
  return async (request, verifyOptions = {}): Promise<SatelliteInstallVerification> => {
    const at = now();
    const token = headerValue(request.headers, satelliteCertificateHeader);
    if (!token) return satelliteInstallRefusal('satellite_credential_missing', 'The request carries no install certificate.');
    const checked = verifySatelliteInstallCertificate(token.trim(), { authorities: options.authorities, now: at });
    if (!checked.ok) return satelliteInstallRefusal('satellite_certificate_invalid', `The install certificate is invalid: ${checked.reason}.`);
    const { certificate } = checked;
    const signature = verifySatelliteRequestSignature(request, satellitePublicKeyObject(certificate.key));
    if (!signature.ok) {
      return satelliteInstallRefusal(signature.code === 'missing' ? 'satellite_credential_missing' : 'satellite_signature_invalid', `The request signature is not valid: ${signature.reason}.`);
    }
    if (signature.install !== certificate.install) return satelliteInstallRefusal('satellite_signature_invalid', 'The signature names another install.');
    const nonceMode = verifyOptions.nonce ?? 'required';
    if (nonceMode === 'absent' ? signature.nonce !== undefined : signature.nonce === undefined) {
      return satelliteInstallRefusal('satellite_nonce_invalid', nonceMode === 'absent' ? 'The nonce route takes no nonce.' : 'The request carries no nonce.');
    }
    const row = await options.installs.read(certificate.install);
    if (!row || row.satellite !== certificate.satellite) return satelliteInstallRefusal('satellite_install_unknown', 'The hub has no such install.');
    if (row.keyThumbprint !== satelliteKeyThumbprint(certificate.key)) return satelliteInstallRefusal('satellite_certificate_invalid', 'The certificate key is not the install\'s enrolled key.');
    // The nonce is spent only once everything else held, so a bad request can't burn a good nonce.
    if (signature.nonce !== undefined && !await options.nonces.consume(certificate.install, signature.nonce, at)) {
      return satelliteInstallRefusal('satellite_nonce_invalid', 'The nonce was not issued to this install, was used, or expired.');
    }
    return Object.freeze({
      ok: true as const,
      install: certificate.install,
      satellite: certificate.satellite,
      lane: row.state === 'active' && !checked.expired ? 'active' as const : 'quarantine' as const,
      trustedContext: certificate.trustedContext,
      claims: certificate.claims,
      principal: satelliteInstallPrincipal(certificate.install, certificate.satellite, certificate.claims.release),
      certificate: Object.freeze({ serial: certificate.serial, expiresAt: certificate.expiresAt, expired: checked.expired }),
      sentAt: signature.createdAt,
    });
  };
}

export function createMemorySatelliteNonceStore(): SatelliteNonceStore {
  const nonces = new Map<string, { readonly install: string; readonly expiresAt: number }>();
  return Object.freeze({
    async issue(install: string, count: number, at: Date) {
      return Array.from({ length: boundedCount(count) }, () => {
        const nonce = newNonce();
        const expiresAt = at.getTime() + satelliteNonceLifetimeMs;
        nonces.set(nonce, { install, expiresAt });
        return { nonce, expiresAt: new Date(expiresAt).toISOString() };
      });
    },
    async consume(install: string, nonce: string, at: Date) {
      const entry = nonces.get(nonce);
      if (!entry) return false;
      nonces.delete(nonce);
      return entry.install === install && at.getTime() < entry.expiresAt;
    },
  });
}

/** The hub's nonce table, as the hub's framework migration creates it. */
export const satelliteNoncePostgresSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_nonces (
  nonce text PRIMARY KEY,
  install text NOT NULL,
  expires_at timestamptz NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS archimancy_satellite_nonces_expiry ON archimancy_satellite_nonces (expires_at)',
] as const;

/** Nonces in the hub's database: a consume deletes the row, so a nonce is spent once across every hub worker. */
export function createPostgresSatelliteNonceStore(options: { readonly sql: Pick<ApplicationPostgresSql, 'unsafe'> }): SatelliteNonceStore {
  return Object.freeze({
    async issue(install: string, count: number, at: Date) {
      const expiresAt = new Date(at.getTime() + satelliteNonceLifetimeMs).toISOString();
      const issued = Array.from({ length: boundedCount(count) }, () => ({ nonce: newNonce(), expiresAt }));
      // Expired nonces go as new ones are issued; the table stays small.
      await options.sql.unsafe('DELETE FROM archimancy_satellite_nonces WHERE expires_at < $1', [at.toISOString()]);
      for (const { nonce } of issued) {
        await options.sql.unsafe('INSERT INTO archimancy_satellite_nonces (nonce, install, expires_at) VALUES ($1, $2, $3)', [nonce, install, expiresAt]);
      }
      return issued;
    },
    async consume(install: string, nonce: string, at: Date) {
      const rows = await options.sql.unsafe(
        'DELETE FROM archimancy_satellite_nonces WHERE nonce = $1 RETURNING install, expires_at',
        [nonce],
      );
      const [row] = rows;
      if (!row) return false;
      const expiresAt = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(String(row.expires_at));
      return row.install === install && at.getTime() < expiresAt;
    },
  });
}

function newNonce(): string {
  return randomBytes(18).toString('base64url');
}

function boundedCount(count: number): number {
  if (!Number.isSafeInteger(count) || count < 1 || count > 16) throw new Error('Issue between 1 and 16 nonces at a time.');
  return count;
}
