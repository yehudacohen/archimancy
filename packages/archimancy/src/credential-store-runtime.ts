/**
 * The runtime handle of the `CredentialStore` token: read a credential by
 * reference. Values never travel through receipts, logs, outbox rows or error
 * messages; an error names only the reference.
 *
 * Implementations: an OS keychain, `systemd-creds` or a mounted file on a
 * satellite, the existing Kubernetes Secret references in a cluster. Each one
 * passes `inspectApplicationCredentialStoreConformance` (`@archimancy/testing`).
 */
export interface ApplicationCredentialStoreRuntime {
  has(reference: string): Promise<boolean>;
  /** Throws `ApplicationCredentialUnavailableError` for an unknown reference. */
  resolve(reference: string): Promise<string>;
}

/**
 * The write side, held only by enrollment and the local operator CLI. Running
 * application code receives the read-only runtime handle.
 */
export interface ApplicationCredentialStoreWriter extends ApplicationCredentialStoreRuntime {
  set(reference: string, value: string): Promise<void>;
  /** Returns whether a value was removed. */
  delete(reference: string): Promise<boolean>;
}

export class ApplicationCredentialUnavailableError extends Error {
  readonly code = 'APPLICATION_CREDENTIAL_UNAVAILABLE';
  constructor(readonly reference: string, options?: { readonly cause?: unknown }) {
    super(`The credential store has no value for ${reference}.`, options);
    this.name = 'ApplicationCredentialUnavailableError';
  }
}

export class ApplicationCredentialReferenceError extends Error {
  readonly code = 'APPLICATION_CREDENTIAL_REFERENCE_INVALID';
  constructor(readonly reference: string) {
    super('A credential reference is 1-200 characters of letters, digits, ".", "_", "-" and "/", starting with a letter or digit.');
    this.name = 'ApplicationCredentialReferenceError';
  }
}

const referencePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u;

/** References are portable names: safe as keychain accounts, file names and Secret keys. */
export function assertApplicationCredentialReference(reference: string): void {
  if (!referencePattern.test(reference) || reference.includes('..')) throw new ApplicationCredentialReferenceError(reference);
}
