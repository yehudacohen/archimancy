import type { SatelliteInstallAdmission } from './install-request.js';
import { lanCertificateSigningRequest, lanKeyAlgorithm, pem, readLanCertificateSigningRequest } from './lan-pki.js';

/**
 * The hub side of an install's LAN TLS certificate (design 3.7 T15, 5.1.1).
 * The satellite generates the TLS key and a PKCS #10 CSR for its public name;
 * the hub answers the CA's DNS-01 challenge and returns the chain. The LAN key
 * never leaves the install, and the hub never holds it.
 *
 * Only the contract is settled here. The issuer (an ACME client answering
 * DNS-01 for the hub's neutral domain) comes with the DNS work.
 */
export interface SatelliteLanCertificateIssuer {
  /** The install's public name: `<install-hash>.<domain>`, fixed for the install's life. */
  nameFor(admission: SatelliteInstallAdmission): string;
  /**
   * Requests a certificate for an active install. The CSR must name exactly
   * `nameFor(admission)`; any other name is refused, so an install can't get a
   * certificate for another register.
   */
  request(admission: SatelliteInstallAdmission, input: { readonly csr: string }): Promise<SatelliteLanCertificateAnswer>;
}

export type SatelliteLanCertificateAnswer =
  /** PEM chain, leaf first. */
  | { readonly status: 'issued'; readonly chain: string; readonly expiresAt: string }
  /** The DNS-01 challenge is in flight; ask again after `retryAfterSeconds` with the same CSR. */
  | { readonly status: 'pending'; readonly retryAfterSeconds: number }
  | { readonly status: 'refused'; readonly reason: 'install_not_active' | 'csr_invalid' | 'name_not_allowed' };

/** The satellite's half of the contract: its LAN key (kept on the install) and the CSR it sends. */
export interface SatelliteLanCertificateRequest {
  readonly name: string;
  /** PKCS #8 PEM. It stays on the install. */
  readonly key: string;
  /** PKCS #10 PEM naming exactly `name` (subject CN and the only DNS SAN). */
  readonly csr: string;
}

/** Generates the install's LAN key (ECDSA P-256) and a CSR for its public name. */
export async function createSatelliteLanCertificateRequest(name: string): Promise<SatelliteLanCertificateRequest> {
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(name)) throw new TypeError(`${name} is not a DNS name.`);
  const keys = await crypto.subtle.generateKey(lanKeyAlgorithm, true, ['sign', 'verify']);
  const csr = await lanCertificateSigningRequest(name, keys);
  const key = pem('PRIVATE KEY', await crypto.subtle.exportKey('pkcs8', keys.privateKey));
  return Object.freeze({ name, key, csr });
}

/**
 * The one DNS name a CSR asks for, or `undefined` when it isn't a single
 * self-consistent name (more names, a CN that differs from the SAN) or its
 * signature doesn't verify. Issuers compare it with `nameFor(admission)`.
 */
export async function satelliteLanCsrName(csr: string): Promise<string | undefined> {
  return (await readLanCertificateSigningRequest(csr))?.name;
}

export class SatelliteLanCertificateRefused extends Error {
  constructor(readonly reason: Extract<SatelliteLanCertificateAnswer, { status: 'refused' }>['reason']) {
    super(`The hub refused the LAN certificate: ${reason}.`);
    this.name = 'SatelliteLanCertificateRefused';
  }
}

/**
 * Asks the hub for the certificate until it is issued (the DNS-01 challenge
 * can take a while), with the same CSR each time. A refusal is final.
 * Returns the material `serveSatelliteHttp` takes, or `undefined` once
 * `maxAttempts` answers were all pending (the caller retries later; the LAN
 * listener reports `awaiting-certificate` meanwhile).
 */
export async function obtainSatelliteLanCertificate(input: {
  readonly request: SatelliteLanCertificateRequest;
  readonly ask: (csr: string) => Promise<SatelliteLanCertificateAnswer>;
  readonly maxAttempts?: number;
  readonly sleep?: (seconds: number) => Promise<void>;
}): Promise<{ readonly key: string; readonly chain: string; readonly expiresAt: string } | undefined> {
  const sleep = input.sleep ?? (seconds => new Promise<void>(resolve => setTimeout(resolve, seconds * 1000)));
  const attempts = input.maxAttempts ?? 10;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const answer = await input.ask(input.request.csr);
    if (answer.status === 'issued') return Object.freeze({ key: input.request.key, chain: answer.chain, expiresAt: answer.expiresAt });
    if (answer.status === 'refused') throw new SatelliteLanCertificateRefused(answer.reason);
    if (attempt < attempts) await sleep(answer.retryAfterSeconds);
  }
  return undefined;
}
