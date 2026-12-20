import type { ApplicationAdmittedPrincipal, JsonValue } from '@archimancy/core';
import { executeModelOperation, SatelliteOperationError } from './kernel.js';

export { SatelliteOperationError };
import { type SatelliteCredentialStore, satelliteContextDigestSecretReference } from './credentials.js';
import type { SatelliteRelationalStore } from './store.js';

/**
 * Who the install is, as its certificate's trusted context says (design
 * 3.6.1). It never changes for the life of the install. The release is an
 * install claim, not part of this, so an update doesn't change envelope ids.
 */
export interface SatelliteInstallIdentity {
  /** The satellite's name in the hub application. */
  readonly satellite: string;
  /** The install id the hub issued at enrollment. */
  readonly install: string;
  /** The hub's scope keys with this install's values, for example a workspace and a store. */
  readonly scope?: Readonly<Record<string, JsonValue>>;
}

export class SatelliteInstallIdentityError extends Error {
  readonly code = 'SATELLITE_INSTALL_IDENTITY_INVALID';
  constructor(message: string) {
    super(`SATELLITE_INSTALL_IDENTITY_INVALID: ${message}`);
    this.name = 'SatelliteInstallIdentityError';
  }
}

/** The install's fixed trusted context: its scope values plus `satellite` and `install`. */
export function satelliteInstallTrustedContext(identity: SatelliteInstallIdentity): Readonly<Record<string, JsonValue>> {
  if (!identity.satellite.trim() || !identity.install.trim()) throw new SatelliteInstallIdentityError('the satellite name and install id are required.');
  const scope = identity.scope ?? {};
  for (const key of ['satellite', 'install']) {
    if (Object.hasOwn(scope, key)) throw new SatelliteInstallIdentityError(`the scope may not set the reserved key ${key}.`);
  }
  return Object.freeze({ ...scope, satellite: identity.satellite, install: identity.install });
}

export interface SatelliteOperationRequest {
  /** The attached application composition (`application.composition`). */
  readonly composition: object;
  /** The declared operation handle, for example the value `Model.operation(...)` returned. */
  readonly operation: object;
  readonly input: object;
  /** The locally admitted principal. Receipts stamp it; it grants nothing on the hub. */
  readonly principal: ApplicationAdmittedPrincipal;
  /** Delivery identity; retries reuse it. */
  readonly deliveryId: string;
}

export interface SatelliteOperationRunner {
  /** The install's fixed trusted context every operation runs under. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  execute<TResult = unknown>(request: SatelliteOperationRequest): Promise<TResult>;
}

export interface SatelliteOperationRunnerOptions {
  readonly install: SatelliteInstallIdentity;
  /** Holds the context-digest secret under `satelliteContextDigestSecretReference`. */
  readonly credentials: SatelliteCredentialStore;
}

/**
 * Runs declared model operations through the framework's own command kernel
 * in one local transaction on the satellite store: the record (receipt),
 * target and participant writes, and the outbox row commit together.
 *
 * Every operation runs under one admitted context for the life of the
 * install: the certificate's trusted context, digested with the install's
 * secret. Local principals ride in the reserved principal key, which the
 * digest skips, so an envelope id depends only on the binding, model, target,
 * idempotency key and that fixed digest (design 3.6.1).
 *
 * This is the provider-side bridge every runtime supplies (G21). It holds no
 * command semantics: idempotency, rejection, fences and outbox writes stay in
 * the kernel, so a kernel fix (for example G1) reaches satellites unchanged.
 */
export async function createSatelliteOperationRunner(store: SatelliteRelationalStore, options: SatelliteOperationRunnerOptions): Promise<SatelliteOperationRunner> {
  const trustedContext = satelliteInstallTrustedContext(options.install);
  const digestSecret = await options.credentials.resolve(satelliteContextDigestSecretReference);
  if (digestSecret.length < 32) throw new Error('SATELLITE_CONTEXT_SECRET_INVALID: the context digest secret needs at least 32 characters.');
  return Object.freeze({
    trustedContext,
    async execute<TResult>(request: SatelliteOperationRequest): Promise<TResult> {
      return executeModelOperation<TResult>(store.sql, { ...request, trustedContext, digestSecret });
    },
  });
}
