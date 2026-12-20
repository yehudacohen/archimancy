import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GetWebIdentityTokenCommandOutput, STSClient, STSClientConfig } from '@aws-sdk/client-sts';
import { describe, expect, it, vi } from 'vitest';
import { awsStsIdentityTokenSource } from '../src/index.js';

function fakeStsClient(
  output: Pick<GetWebIdentityTokenCommandOutput, 'WebIdentityToken' | 'Expiration'>,
): Pick<STSClient, 'send'> {
  return {
    // typecast: minimal fake STS send stub for unit-testing STSClientConfig credential resolution.
    send: (async () => ({ $metadata: {}, ...output })) as STSClient['send'],
  };
}

describe('AWS STS identity token source', () => {
  it('mints an RS256 token for the audience and reports its expiry', async () => {
    const calls: unknown[] = [];
    const expiration = new Date(2_000_000);
    const source = awsStsIdentityTokenSource({
      send: async (input) => {
        calls.push(input);
        return { WebIdentityToken: 'jwt', Expiration: expiration };
      },
    });
    expect(await source.mint({ audience: 'https://audience.invalid' })).toEqual({ token: 'jwt', expiresAt: 2_000_000 });
    expect(calls).toEqual([{ audience: 'https://audience.invalid', durationSeconds: 900, signingAlgorithm: 'RS256' }]);
  });

  it('derives the expiry when STS omits it and refuses an empty response', async () => {
    const withoutExpiry = awsStsIdentityTokenSource({ now: () => 10, durationSeconds: 120, send: async () => ({ WebIdentityToken: 'jwt' }) });
    expect((await withoutExpiry.mint({ audience: 'a' })).expiresAt).toBe(120_010);
    const empty = awsStsIdentityTokenSource({ send: async () => ({}) });
    await expect(empty.mint({ audience: 'a' })).rejects.toThrow('no web identity token');
  });

  it('rejects an out-of-range duration', () => {
    expect(() => awsStsIdentityTokenSource({ durationSeconds: 30 })).toThrow('60 to 3600');
  });

  it('resolves explicit ARCHIMANCY_AWS_STS_PROFILE via INI credentials even when AWS_ACCESS_KEY_ID holds local object-storage keys', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-sts-profile-'));
    const credentialsPath = join(directory, 'credentials');
    const configPath = join(directory, 'config');
    await writeFile(credentialsPath, [
      '[neutral-sts-profile]',
      'aws_access_key_id = AKIANEUTRALPROFILEKEY',
      'aws_secret_access_key = neutral-profile-secret-value',
    ].join('\n'));
    await writeFile(configPath, '[profile neutral-sts-profile]\nregion = us-east-1\n');

    vi.stubEnv('AWS_ACCESS_KEY_ID', 'local-s3-dummy-key');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'local-s3-dummy-secret');
    try {
      let capturedConfig: STSClientConfig | undefined;
      const source = awsStsIdentityTokenSource({
        region: 'us-east-1',
        environment: {
          ARCHIMANCY_AWS_STS_PROFILE: 'neutral-sts-profile',
          AWS_CONFIG_FILE: configPath,
          AWS_SHARED_CREDENTIALS_FILE: credentialsPath,
        },
        createClient: (config) => {
          capturedConfig = config;
          return fakeStsClient({ WebIdentityToken: 'jwt-from-profile', Expiration: new Date(3_000_000) });
        },
      });
      const minted = await source.mint({ audience: 'https://audience.invalid' });
      expect(minted).toEqual({ token: 'jwt-from-profile', expiresAt: 3_000_000 });
      expect(capturedConfig?.region).toBe('us-east-1');
      const credentials = capturedConfig?.credentials;
      expect(typeof credentials).toBe('function');
      if (typeof credentials !== 'function') throw new Error('Expected credential provider function');
      const resolved = await credentials();
      expect(resolved.accessKeyId).toBe('AKIANEUTRALPROFILEKEY');
      expect(resolved.secretAccessKey).toBe('neutral-profile-secret-value');
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('leaves the ambient AWS credential chain untouched when ARCHIMANCY_AWS_STS_PROFILE is unset or blank', async () => {
    let capturedConfig: STSClientConfig | undefined;
    const source = awsStsIdentityTokenSource({
      region: 'us-east-1',
      environment: { ARCHIMANCY_AWS_STS_PROFILE: '' },
      createClient: (config) => {
        capturedConfig = config;
        return fakeStsClient({ WebIdentityToken: 'jwt-ambient', Expiration: new Date(4_000_000) });
      },
    });
    expect(await source.mint({ audience: 'https://audience.invalid' })).toEqual({ token: 'jwt-ambient', expiresAt: 4_000_000 });
    expect(capturedConfig?.credentials).toBeUndefined();
  });
});
