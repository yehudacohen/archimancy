export interface NatsRuntimeCredentials {
  readonly token?: string;
  readonly user?: string;
  readonly pass?: string;
  readonly credentials?: string;
  readonly inboxPrefix?: string;
}

/** Both values come from the same issued NATS user. Refuse partial or mixed credentials. */
export function natsRuntimeCredentials<Authenticator>(
  options: NatsRuntimeCredentials,
  authenticator: (creds: Uint8Array) => Authenticator,
) {
  if (options.credentials === undefined && options.inboxPrefix === undefined) {
    return {
      ...(options.token ? { token: options.token } : {}),
      ...(options.user ? { user: options.user } : {}),
      ...(options.pass ? { pass: options.pass } : {}),
    };
  }
  if (!options.credentials || !options.inboxPrefix || !/^_INBOX\.[A-Za-z0-9_.-]+$/u.test(options.inboxPrefix)
    || options.token || options.user || options.pass) {
    throw new Error('NATS user credentials require their issued inbox prefix and cannot be mixed with other credentials.');
  }
  return { authenticator: authenticator(new TextEncoder().encode(options.credentials)), inboxPrefix: options.inboxPrefix };
}
