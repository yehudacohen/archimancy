import { describe, expect, it, vi } from 'vitest';
import { createApplicationOAuthClientCredentialsTokenSource } from '../src/server.js';

const audience = ['https://entries.example.test'];
const scopes = ['events:read'];
const fixtureToken = { accessToken: 'opaque-fixture', tokenType: 'Bearer', expiresIn: 60, scope: scopes };

describe('OAuth client credentials token source', () => {
  it('shares one exchange, reuses the token while fresh and reopens the credential for early renewal', async () => {
    let time = 0;
    const issueToken = vi.fn(async () => fixtureToken)
      .mockResolvedValueOnce(fixtureToken)
      .mockResolvedValueOnce({ ...fixtureToken, accessToken: 'renewed-fixture' });
    const credentials = vi.fn(() => ({ clientId: 'consumer', clientSecret: 'neutral-fixture' }));
    const get = createApplicationOAuthClientCredentialsTokenSource({
      provider: { issueToken }, credentials, scopes, audience, clock: () => time,
    });
    expect(await Promise.all([get(), get(), get()])).toEqual(['opaque-fixture', 'opaque-fixture', 'opaque-fixture']);
    expect(issueToken).toHaveBeenCalledTimes(1);
    expect(issueToken.mock.calls).toEqual([[{
      grantType: 'client_credentials', client: { clientId: 'consumer', clientSecret: 'neutral-fixture' }, scopes, audience,
    }]]);
    time = 53_999;
    await expect(get()).resolves.toBe('opaque-fixture');
    time = 54_000;
    await expect(get()).resolves.toBe('renewed-fixture');
    expect(credentials).toHaveBeenCalledTimes(2);
  });

  it('clears a failed renewal and refuses malformed access tokens', async () => {
    const issueToken = vi.fn(async () => fixtureToken)
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce({ ...fixtureToken, accessToken: 'two tokens' });
    const get = createApplicationOAuthClientCredentialsTokenSource({
      provider: { issueToken }, scopes, audience,
      credentials: () => ({ clientId: 'consumer', clientSecret: 'neutral-fixture' }),
    });
    await expect(get()).rejects.toThrow('provider unavailable');
    await expect(get()).rejects.toThrow('OAUTH_CLIENT_ACCESS_TOKEN_INVALID');
    await expect(get()).resolves.toBe('opaque-fixture');
  });
});
