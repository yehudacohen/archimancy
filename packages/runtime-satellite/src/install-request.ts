import type { JsonValue } from '@archimancy/core';

/**
 * The install admission contract of the hub's satellite server (design
 * 3.6.1). Every route asks one `verifyInstallRequest` whether a request comes
 * from an enrolled install: the certificate chains to the hub's satellite CA,
 * the RFC 9421 signature with the install key covers the method, the path, the
 * body digest and a hub-issued nonce, the nonce is this install's, unused and
 * unexpired, and the install's `SatelliteInstall` row is read on every call.
 *
 * The routes see only the answer. Stage C1 uses a test verifier; stage C2's
 * certificate verifier replaces it without changing a route.
 */
export type VerifyInstallRequest = (
  request: SatelliteInstallRequest,
  options?: SatelliteInstallVerifyOptions,
) => Promise<SatelliteInstallVerification>;

/** The request as the HTTP worker received it. Header names are matched case-insensitively. */
export interface SatelliteInstallRequest {
  readonly method: string;
  /** Path and query, as signed (`@path`, `@query`). */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The exact body bytes; the signed `content-digest` is checked against them. */
  readonly body: Uint8Array;
}

export interface SatelliteInstallVerifyOptions {
  /**
   * `required` (the default) for every route but the nonce route, which takes
   * a request signed with the install key and no nonce (`absent`).
   */
  readonly nonce?: 'required' | 'absent';
}

export type SatelliteInstallVerification = SatelliteInstallAdmission | SatelliteInstallRefusal;

/** A verified install. Nothing in it comes from the request beyond the install's own signed identity. */
export interface SatelliteInstallAdmission {
  readonly ok: true;
  readonly install: string;
  readonly satellite: string;
  /**
   * `active`: every route. `quarantine`: a revoked install, or one whose
   * certificate expired and can't renew; it reaches only the relay route's
   * quarantine lane (3.6.2) and can't pull or call the hub.
   */
  readonly lane: 'active' | 'quarantine';
  /** The certificate's trusted context: the hub's scope keys with the install's values, plus `satellite` and `install`. Never changes. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  /** The certificate's install claims. They change at renewal. */
  readonly claims: SatelliteInstallClaims;
  /** The principal the route admits: the install, holding only the release's generated grant role. */
  readonly principal: SatelliteInstallPrincipal;
  /** The satellite's send time, for clock-skew measurement only (3.6.4). */
  readonly sentAt?: string;
  /**
   * The install certificate that admitted the request. An expired one still
   * admits, to the quarantine lane and the renewal route, which renews it only
   * while the install is active and its operator still holds the role.
   */
  readonly certificate?: SatelliteInstallCertificateSummary;
}

export interface SatelliteInstallCertificateSummary {
  readonly serial: string;
  readonly expiresAt: string;
  readonly expired: boolean;
}

export interface SatelliteInstallClaims {
  readonly release: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly timeZone: string;
  readonly operator: { readonly id: string; readonly kind: string; readonly role: string };
  /** The release's inferred grant (3.2), by contract or operation name. */
  readonly grant: SatelliteInstallGrant;
}

export interface SatelliteInstallGrant {
  /** Contracts the install may relay: the relay manifest. */
  readonly emit: readonly string[];
  /** Hub streams the install may pull. */
  readonly pull: readonly string[];
  /** Hub sources the install may mirror into a local table (design 3.4, G14). */
  readonly mirror?: readonly string[];
  /** Hub operations and queries the install may call through `context.hub`. */
  readonly call: readonly string[];
}

export interface SatelliteInstallPrincipal {
  readonly id: `satellite-install:${string}`;
  readonly kind: 'service';
  /** One role: `satellite:<name>@<release>`, the generated grant role. Never the operator's role. */
  readonly roles: readonly [`satellite:${string}@${string}`];
  readonly authenticationMethod: 'archimancy-satellite-install/v1';
}

export interface SatelliteInstallRefusal {
  readonly ok: false;
  readonly code: SatelliteInstallRefusalCode;
  /** Every admission refusal is about the credential or its signature. */
  readonly status: 401;
  readonly message: string;
}

export type SatelliteInstallRefusalCode =
  /** No certificate, no signature, or a signature that doesn't cover the required components. */
  | 'satellite_credential_missing'
  /** The certificate doesn't chain to the hub's satellite CA, or is malformed. */
  | 'satellite_certificate_invalid'
  /** The signature doesn't verify with the certificate's install key, or the body doesn't match its digest. */
  | 'satellite_signature_invalid'
  /** The nonce wasn't issued to this install, was used, or expired; or a nonce was sent to the nonce route. */
  | 'satellite_nonce_invalid'
  /** The certificate names an install the hub has no row for. */
  | 'satellite_install_unknown';

export function satelliteInstallPrincipal(install: string, satellite: string, release: string): SatelliteInstallPrincipal {
  const role: `satellite:${string}@${string}` = `satellite:${satellite}@${release}`;
  const roles: readonly [`satellite:${string}@${string}`] = [role];
  return Object.freeze({
    id: `satellite-install:${install}` as const,
    kind: 'service' as const,
    roles: Object.freeze(roles),
    authenticationMethod: 'archimancy-satellite-install/v1' as const,
  });
}

export function satelliteInstallRefusal(code: SatelliteInstallRefusalCode, message: string): SatelliteInstallRefusal {
  return Object.freeze({ ok: false as const, code, status: 401 as const, message });
}
