import type { ApplicationOAuthProtocolProviderAdapter, ApplicationOAuthTokenClientAuthentication } from './oauth-contracts.js';

export interface ApplicationOAuthClientCredentialsTokenSourceOptions {
  readonly provider: Pick<ApplicationOAuthProtocolProviderAdapter, 'issueToken'>;
  readonly credentials: () => (ApplicationOAuthTokenClientAuthentication & { readonly clientSecret: string })
    | Promise<ApplicationOAuthTokenClientAuthentication & { readonly clientSecret: string }>;
  readonly scopes: readonly string[];
  readonly audience: readonly string[];
  readonly clock?: () => number;
}

/**
 * A server-side token source for a durable OAuth client. The provider exchanges
 * the currently held credential on demand and renews it ahead of expiry.
 */
export function createApplicationOAuthClientCredentialsTokenSource(options: ApplicationOAuthClientCredentialsTokenSourceOptions): () => Promise<string> {
  const clock = options.clock ?? Date.now;
  const { provider, credentials } = options;
  const scopes = [...options.scopes];
  const audience = [...options.audience];
  let cached: { readonly value: string; readonly refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function renew(): Promise<string> {
    const issuedAfter = clock();
    const token = await provider.issueToken({
      grantType: 'client_credentials',
      client: await credentials(),
      scopes,
      audience,
    });
    const lifetime = token.expiresIn * 1_000;
    if (token.tokenType.toLowerCase() !== 'bearer' || !token.accessToken
      || /[\s,]/u.test(token.accessToken) || !Number.isSafeInteger(lifetime)
      || lifetime <= 0 || issuedAfter + lifetime <= clock()) {
      throw new Error('OAUTH_CLIENT_ACCESS_TOKEN_INVALID: the provider did not issue a usable bearer token.');
    }
    cached = { value: token.accessToken, refreshAt: issuedAfter + lifetime - Math.min(30_000, lifetime / 10) };
    return cached.value;
  }

  return () => {
    if (cached && clock() < cached.refreshAt) return Promise.resolve(cached.value);
    pending ??= renew().finally(() => { pending = undefined; });
    return pending;
  };
}
