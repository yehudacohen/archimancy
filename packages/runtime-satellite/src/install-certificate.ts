import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign, verify } from 'node:crypto';
import type { JsonValue } from '@archimancy/core';
import type { SatelliteInstallClaims } from './install-request.js';

/**
 * The install certificate (design 3.6.1, G10): the hub's satellite CA binds
 * an install's own Ed25519 public key to two parts, the trusted context (fixed
 * for the install's life) and the install claims (changed at renewal).
 *
 * It is a compact JWS (RFC 7515, EdDSA) rather than X.509: nothing consumes it
 * as a TLS client certificate (admission is a request signature, 3.6.1), and
 * its claims are JSON. The LAN TLS certificate (T15) is separate X.509 from a
 * public CA. Lifetime: 24 hours, renewed online (decision 12's proposal).
 */
export interface SatelliteInstallCertificate {
  readonly typ: typeof certificateType;
  /** The CA key that signed it. */
  readonly kid: string;
  readonly serial: string;
  readonly satellite: string;
  readonly install: string;
  /** The install's public key (RFC 8037 OKP JWK). */
  readonly key: SatelliteInstallPublicKey;
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly claims: SatelliteInstallClaims;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface SatelliteInstallPublicKey {
  readonly kty: 'OKP';
  readonly crv: 'Ed25519';
  readonly x: string;
}

/** A satellite CA signing key on the hub (kept in the hub's CredentialStore). */
export interface SatelliteCertificateAuthority {
  readonly keyId: string;
  readonly privateKey: KeyObject;
}

export type SatelliteCertificateVerification =
  | { readonly ok: true; readonly certificate: SatelliteInstallCertificate; readonly expired: boolean }
  | { readonly ok: false; readonly reason: string };

const certificateType = 'archimancy.satellite-install-certificate/v1';
const joseType = 'archimancy-install-cert+jws';
export const satelliteCertificateLifetimeSeconds = 24 * 60 * 60;

/** A new Ed25519 key pair: an install key, or a satellite CA key. */
export function generateSatelliteKeyPair(): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } {
  return generateKeyPairSync('ed25519');
}

export function satellitePublicKeyJwk(key: KeyObject): SatelliteInstallPublicKey {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new Error('Satellite keys are Ed25519.');
  return Object.freeze({ kty: 'OKP', crv: 'Ed25519', x: jwk.x });
}

/** RFC 7638 thumbprint: the key's stable identity. */
export function satelliteKeyThumbprint(key: SatelliteInstallPublicKey): string {
  return createHash('sha256').update(`{"crv":"Ed25519","kty":"OKP","x":"${key.x}"}`).digest('base64url');
}

export function satellitePublicKeyObject(key: SatelliteInstallPublicKey): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.x }, format: 'jwk' });
}

/** PKCS #8 PEM, for the CredentialStore. */
export function exportSatellitePrivateKey(key: KeyObject): string {
  return key.export({ format: 'pem', type: 'pkcs8' }).toString();
}

export function importSatellitePrivateKey(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Satellite keys are Ed25519.');
  return key;
}

export function issueSatelliteInstallCertificate(input: {
  readonly authority: SatelliteCertificateAuthority;
  readonly satellite: string;
  readonly install: string;
  readonly key: SatelliteInstallPublicKey;
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly claims: SatelliteInstallClaims;
  readonly now: Date;
  readonly lifetimeSeconds?: number;
}): string {
  if (input.trustedContext.satellite !== input.satellite || input.trustedContext.install !== input.install) {
    throw new Error('The trusted context names the satellite and the install the certificate is for.');
  }
  const certificate: SatelliteInstallCertificate = {
    typ: certificateType,
    kid: input.authority.keyId,
    serial: randomBytes(16).toString('hex'),
    satellite: input.satellite,
    install: input.install,
    key: { kty: 'OKP', crv: 'Ed25519', x: input.key.x },
    trustedContext: input.trustedContext,
    claims: input.claims,
    issuedAt: input.now.toISOString(),
    expiresAt: new Date(input.now.getTime() + (input.lifetimeSeconds ?? satelliteCertificateLifetimeSeconds) * 1_000).toISOString(),
  };
  const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: joseType, kid: input.authority.keyId }));
  const payload = base64url(JSON.stringify(certificate));
  const signature = sign(null, Buffer.from(`${header}.${payload}`), input.authority.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Checks the CA signature and shape. An expired certificate still verifies,
 * marked `expired`: the hub decides what an expired install may do (renew, or
 * reach only the quarantine lane).
 */
export function verifySatelliteInstallCertificate(token: string, options: {
  readonly authorities: ReadonlyMap<string, KeyObject>;
  readonly now: Date;
}): SatelliteCertificateVerification {
  const [header = '', payload = '', signature = '', ...rest] = token.split('.');
  if (rest.length > 0 || [header, payload, signature].some(part => !/^[A-Za-z0-9_-]+$/u.test(part))) return { ok: false, reason: 'not a compact JWS' };
  const decodedHeader = parseJson(header);
  if (decodedHeader?.alg !== 'EdDSA' || decodedHeader.typ !== joseType || typeof decodedHeader.kid !== 'string' || Object.keys(decodedHeader).length !== 3) {
    return { ok: false, reason: 'unexpected header' };
  }
  const authority = options.authorities.get(decodedHeader.kid);
  if (!authority) return { ok: false, reason: 'unknown certificate authority' };
  if (!verify(null, Buffer.from(`${header}.${payload}`), authority, Buffer.from(signature, 'base64url'))) return { ok: false, reason: 'bad CA signature' };
  const body = parseJson(payload);
  const certificate = body && certificateShape(body);
  if (!certificate || certificate.kid !== decodedHeader.kid) return { ok: false, reason: 'malformed certificate' };
  const issuedAt = Date.parse(certificate.issuedAt);
  if (issuedAt > options.now.getTime() + 5 * 60_000) return { ok: false, reason: 'issued in the future' };
  return { ok: true, certificate, expired: options.now.getTime() >= Date.parse(certificate.expiresAt) };
}

/** Reads a certificate's body without checking it: for the satellite, which holds its own certificate. */
export function readSatelliteInstallCertificate(token: string): SatelliteInstallCertificate {
  const body = parseJson(token.split('.')[1] ?? '');
  const certificate = body && certificateShape(body);
  if (!certificate) throw new Error('Malformed install certificate.');
  return certificate;
}

function certificateShape(value: Record<string, unknown>): SatelliteInstallCertificate | undefined {
  const { typ, kid, serial, satellite, install, key, trustedContext, claims, issuedAt, expiresAt } = value;
  if (typ !== certificateType || !nonEmpty(kid) || !nonEmpty(serial) || !nonEmpty(satellite) || !nonEmpty(install)) return undefined;
  if (!isRecord(key) || key.kty !== 'OKP' || key.crv !== 'Ed25519' || !nonEmpty(key.x)) return undefined;
  if (!isRecord(trustedContext) || trustedContext.satellite !== satellite || trustedContext.install !== install) return undefined;
  if (!isRecord(claims) || !nonEmpty(claims.release) || !nonEmpty(claims.timeZone) || !isRecord(claims.labels) || !isRecord(claims.operator) || !isRecord(claims.grant)) return undefined;
  if (!nonEmpty(issuedAt) || !nonEmpty(expiresAt) || Number.isNaN(Date.parse(issuedAt)) || Number.isNaN(Date.parse(expiresAt))) return undefined;
  // typecast: every field the certificate type names was checked above; the CA signed the rest as JSON.
  return Object.freeze(value) as unknown as SatelliteInstallCertificate;
}

function parseJson(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}
