import { randomBytes } from 'node:crypto';
import type { ApplicationCredentialStoreRuntime, ApplicationCredentialStoreWriter } from '@archimancy/archimancy';
import { satelliteContextDigestSecretReference } from './credentials.js';
import {
  exportSatellitePrivateKey,
  generateSatelliteKeyPair,
  importSatellitePrivateKey,
  readSatelliteInstallCertificate,
  type SatelliteInstallPublicKey,
  satelliteCertificateLifetimeSeconds,
  satellitePublicKeyJwk,
} from './install-certificate.js';
import type { SatelliteEnrollmentIssued, SatelliteEnrollmentPoll } from './install-enrollment.js';
import { headerValue, type SatelliteSignedRequest, satelliteNextNonceHeader, signSatelliteRequest } from './install-signature.js';
import type { SatelliteInstallIdentity } from './operations.js';

/** CredentialStore references the installer writes and the satellite reads. */
export const satelliteInstallKeyReference = 'archimancy.satellite/install-key';
export const satelliteInstallCertificateReference = 'archimancy.satellite/install-certificate';

/** How the installer reaches the hub's enrollment routes; the transport is the hub channel's. */
export interface SatelliteEnrollmentChannel {
  requestDevice(input: { readonly satellite: string; readonly key: SatelliteInstallPublicKey }): Promise<{
    readonly deviceCode: string;
    readonly userCode: string;
    readonly expiresIn: number;
    readonly interval: number;
  }>;
  poll(input: { readonly deviceCode: string }): Promise<SatelliteEnrollmentPoll | SatelliteEnrollmentIssued>;
}

export class SatelliteEnrollmentFailed extends Error {
  readonly code = 'SATELLITE_ENROLLMENT_FAILED';
  constructor(readonly reason: 'access_denied' | 'expired_token' | 'invalid_grant') {
    super(`SATELLITE_ENROLLMENT_FAILED: the hub answered ${reason}.`);
    this.name = 'SatelliteEnrollmentFailed';
  }
}

/**
 * The installer (G10): generates the install key, asks the hub for a device
 * code, shows the user code, polls at the hub's interval (slowing down by 5
 * seconds when told to), and stores the key, the first install certificate
 * and a new context-digest secret in the satellite's CredentialStore. The
 * private key never leaves the satellite.
 */
export async function enrollSatelliteInstall(options: {
  readonly satellite: string;
  readonly channel: SatelliteEnrollmentChannel;
  readonly credentials: ApplicationCredentialStoreWriter;
  /** Shows the user code to the person at the install. */
  readonly onUserCode: (code: { readonly userCode: string; readonly expiresIn: number }) => void | Promise<void>;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}): Promise<SatelliteInstallIdentity> {
  const sleep = options.sleep ?? (milliseconds => new Promise<void>(resolve => setTimeout(resolve, milliseconds)));
  const { privateKey } = generateSatelliteKeyPair();
  const device = await options.channel.requestDevice({ satellite: options.satellite, key: satellitePublicKeyJwk(privateKey) });
  await options.onUserCode({ userCode: device.userCode, expiresIn: device.expiresIn });
  let interval = device.interval;
  for (;;) {
    await sleep(interval * 1_000);
    const polled = await options.channel.poll({ deviceCode: device.deviceCode });
    if (polled.status === 'authorization_pending') continue;
    if (polled.status === 'slow_down') {
      interval += 5;
      continue;
    }
    if (polled.status !== 'approved') throw new SatelliteEnrollmentFailed(polled.status);
    const certificate = readSatelliteInstallCertificate(polled.certificate);
    if (certificate.install !== polled.install || certificate.satellite !== options.satellite || certificate.key.x !== satellitePublicKeyJwk(privateKey).x) {
      throw new Error('The hub issued a certificate for another install or key.');
    }
    await options.credentials.set(satelliteInstallKeyReference, exportSatellitePrivateKey(privateKey));
    await options.credentials.set(satelliteInstallCertificateReference, polled.certificate);
    if (!await options.credentials.has(satelliteContextDigestSecretReference)) {
      await options.credentials.set(satelliteContextDigestSecretReference, randomBytes(32).toString('base64url'));
    }
    return satelliteInstallIdentity(polled.certificate);
  }
}

/** The install identity the satellite runs under, from its stored certificate. */
export function satelliteInstallIdentity(certificateToken: string): SatelliteInstallIdentity {
  const certificate = readSatelliteInstallCertificate(certificateToken);
  const { satellite: _satellite, install: _install, ...scope } = certificate.trustedContext;
  return Object.freeze({ satellite: certificate.satellite, install: certificate.install, scope: Object.freeze(scope) });
}

/**
 * Signs the satellite's requests to the hub (3.6.1) and keeps its nonces: the
 * hub returns the next nonce on every response, and the nonce route refills
 * the pool. `renewalDue` says when to call the renewal route: once a third of
 * the certificate's life is left.
 */
export interface SatelliteRequestSigner {
  readonly install: string;
  /** Headers for a request; `nonce: 'absent'` only for the nonce route. */
  sign(request: SatelliteSignedRequest, options?: { readonly nonce?: 'required' | 'absent' }): Promise<Readonly<Record<string, string>>>;
  /** Takes the next nonce from a hub response's headers. */
  accept(responseHeaders: Readonly<Record<string, string>>): void;
  /** Adds nonces from the nonce route. */
  addNonces(nonces: readonly { readonly nonce: string; readonly expiresAt: string }[]): void;
  readonly nonceCount: number;
  renewalDue(): Promise<boolean>;
  /** The release the stored certificate claims. */
  certificateRelease(): string;
  /** Stores a renewed certificate; it must be for the same install and key. */
  replaceCertificate(certificate: string): Promise<void>;
}

export class SatelliteNoncePoolEmpty extends Error {
  readonly code = 'SATELLITE_NONCE_POOL_EMPTY';
  constructor() {
    super('SATELLITE_NONCE_POOL_EMPTY: refill the pool from the hub\'s nonce route first.');
    this.name = 'SatelliteNoncePoolEmpty';
  }
}

export async function createSatelliteRequestSigner(options: {
  readonly credentials: ApplicationCredentialStoreRuntime & Partial<Pick<ApplicationCredentialStoreWriter, 'set'>>;
  readonly now?: () => Date;
}): Promise<SatelliteRequestSigner> {
  const now = options.now ?? (() => new Date());
  const privateKey = importSatellitePrivateKey(await options.credentials.resolve(satelliteInstallKeyReference));
  const key = satellitePublicKeyJwk(privateKey);
  let token = await options.credentials.resolve(satelliteInstallCertificateReference);
  const install = readSatelliteInstallCertificate(token).install;
  // Hub clock times; a nonce near its end is dropped rather than risked.
  const pool: { nonce: string; expiresAt: number }[] = [];
  const take = () => {
    const at = now().getTime() + 30_000;
    while (pool.length > 0) {
      const next = pool.shift();
      if (next && next.expiresAt > at) return next.nonce;
    }
    throw new SatelliteNoncePoolEmpty();
  };
  return {
    install,
    async sign(request: SatelliteSignedRequest, signOptions: { readonly nonce?: 'required' | 'absent' } = {}) {
      const nonce = signOptions.nonce === 'absent' ? undefined : take();
      return signSatelliteRequest(request, { install, certificate: token, privateKey, now: now(), ...(nonce ? { nonce } : {}) });
    },
    accept(responseHeaders: Readonly<Record<string, string>>) {
      const next = headerValue(responseHeaders, satelliteNextNonceHeader)?.trim();
      // A response nonce is fresh: it carries the hub's full lifetime from now.
      if (next) pool.push({ nonce: next, expiresAt: now().getTime() + 9 * 60_000 });
    },
    addNonces(nonces: readonly { readonly nonce: string; readonly expiresAt: string }[]) {
      for (const entry of nonces) pool.push({ nonce: entry.nonce, expiresAt: Date.parse(entry.expiresAt) });
    },
    get nonceCount() { return pool.length; },
    certificateRelease() { return readSatelliteInstallCertificate(token).claims.release; },
    async renewalDue() {
      const expiresAt = Date.parse(readSatelliteInstallCertificate(token).expiresAt);
      return expiresAt - now().getTime() <= (satelliteCertificateLifetimeSeconds * 1_000) / 3;
    },
    async replaceCertificate(certificate: string) {
      const renewed = readSatelliteInstallCertificate(certificate);
      if (renewed.install !== install || !sameKey(renewed.key, key)) throw new Error('The renewed certificate is for another install or key.');
      if (!options.credentials.set) throw new Error('This credential store is read-only; store the renewed certificate where it is provisioned.');
      await options.credentials.set(satelliteInstallCertificateReference, certificate);
      token = certificate;
    },
  };
}

function sameKey(left: SatelliteInstallPublicKey, right: SatelliteInstallPublicKey): boolean {
  return left.x === right.x;
}
