import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vitest';
import {
  AWS_SSM_STANDARD_MAX_VALUE_BYTES,
  applicationAwsSsmParameterArn,
  type ApplicationAwsSsmSecureStringApi,
  deleteApplicationAwsSsmDatabaseCredentials,
  deleteApplicationAwsSsmSecret,
  generateUrlSafeDatabasePassword,
  reconcileApplicationAwsSsmDatabaseCredentials,
  reconcileApplicationAwsSsmSecret,
} from '../src/aws-ssm-database-credentials.js';

function fakeSsmStore(): {
  readonly api: ApplicationAwsSsmSecureStringApi;
  readonly entries: Map<
    string,
    {
      readonly value: string;
      readonly version: number;
      readonly encryptionKeyArn?: string;
      readonly tags: Readonly<Record<string, string>>;
    }
  >;
  readonly calls: string[];
} {
  const entries = new Map<
    string,
    {
      readonly value: string;
      readonly version: number;
      readonly encryptionKeyArn?: string;
      readonly tags: Readonly<Record<string, string>>;
    }
  >();
  const calls: string[] = [];
  const api: ApplicationAwsSsmSecureStringApi = {
    readVersion: (name) =>
      Effect.sync(() => {
        calls.push(`read:${name}`);
        return entries.get(name)?.version;
      }),
    create: ({ name, value, encryptionKeyArn, tags }) =>
      Effect.sync(() => {
        calls.push(`create:${name}`);
        const version = (entries.get(name)?.version ?? 0) + 1;
        entries.set(name, {
          value,
          version,
          ...(encryptionKeyArn ? { encryptionKeyArn } : {}),
          tags,
        });
        return version;
      }),
    remove: (name) =>
      Effect.sync(() => {
        calls.push(`remove:${name}`);
        entries.delete(name);
      }),
  };
  return { api, entries, calls };
}

describe('SSM Parameter Store SecureString database credentials', () => {
  it('creates a KMS-encrypted Standard-tier JSON payload without leaking the password into state', async () => {
    const store = fakeSsmStore();
    const name = '/demo/staging/postgres/roles/workloads/archimancy_w_worker';
    const encryptionKeyArn =
      'arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555';
    const state = await Effect.runPromise(
      reconcileApplicationAwsSsmDatabaseCredentials(store.api, {
        name,
        accountId: '123456789012',
        region: 'us-east-1',
        username: 'archimancy_w_worker',
        passwordLength: 48,
        encryptionKeyArn,
        tags: { 'archimancy:product': 'demo' },
      }),
    );

    expect(state).toEqual({
      name,
      parameterArn:
        'arn:aws:ssm:us-east-1:123456789012:parameter/demo/staging/postgres/roles/workloads/archimancy_w_worker',
      version: 1,
      username: 'archimancy_w_worker',
    });
    expect(JSON.stringify(state)).not.toContain('password');

    const stored = store.entries.get(name);
    expect(stored?.encryptionKeyArn).toBe(encryptionKeyArn);
    expect(stored?.tags).toEqual({ 'archimancy:product': 'demo' });
    expect(Buffer.byteLength(stored?.value ?? '', 'utf8')).toBeLessThanOrEqual(
      AWS_SSM_STANDARD_MAX_VALUE_BYTES,
    );
    // typecast: test asserts JSON payload shape returned by the fake SSM store.
    const parsed = JSON.parse(stored?.value ?? '{}') as {
      username: string;
      password: string;
    };
    expect(parsed.username).toBe('archimancy_w_worker');
    expect(parsed.password).toMatch(/^[A-Za-z0-9_-]{48}$/u);
  });

  it('preserves the existing parameter version on re-apply without rotating credentials', async () => {
    const store = fakeSsmStore();
    const name = '/demo/staging/postgres/roles/workloads/archimancy_w_api';
    const props = {
      name,
      accountId: '123456789012',
      region: 'us-east-1',
      username: 'archimancy_w_api',
    };
    const first = await Effect.runPromise(
      reconcileApplicationAwsSsmDatabaseCredentials(store.api, props),
    );
    const originalValue = store.entries.get(name)?.value;

    const second = await Effect.runPromise(
      reconcileApplicationAwsSsmDatabaseCredentials(store.api, props),
    );
    expect(second).toEqual(first);
    expect(store.entries.get(name)?.value).toBe(originalValue);
    expect(store.calls).toEqual([`read:${name}`, `create:${name}`, `read:${name}`]);

    await Effect.runPromise(
      deleteApplicationAwsSsmDatabaseCredentials(store.api, second),
    );
    expect(store.entries.size).toBe(0);
    // Deleting an already-absent parameter is a safe no-op.
    await Effect.runPromise(
      deleteApplicationAwsSsmDatabaseCredentials(store.api, second),
    );
  });

  it('refuses oversized Standard-tier payloads and invalid password lengths', async () => {
    const store = fakeSsmStore();
    await expect(
      Effect.runPromise(
        reconcileApplicationAwsSsmDatabaseCredentials(
          store.api,
          {
            name: '/demo/staging/postgres/roles/workloads/oversized',
            accountId: '123456789012',
            region: 'us-east-1',
            username: 'oversized',
          },
          () => 'x'.repeat(AWS_SSM_STANDARD_MAX_VALUE_BYTES),
        ),
      ),
    ).rejects.toThrow(/SSM_DATABASE_CREDENTIAL_TOO_LARGE/u);
    expect(store.entries.size).toBe(0);
    expect(() => generateUrlSafeDatabasePassword(8)).toThrow(
      /SSM_DATABASE_PASSWORD_LENGTH_INVALID/u,
    );
    expect(
      applicationAwsSsmParameterArn('123456789012', 'us-east-1', 'no/leading/slash'),
    ).toBe('arn:aws:ssm:us-east-1:123456789012:parameter/no/leading/slash');
  });

  it('reconciles identity keys, OAuth2 machine clients, retired placeholders, and platform roles in SSM SecureString', async () => {
    const store = fakeSsmStore();
    const kmsArn = 'arn:aws:kms:us-east-1:123456789012:key/test-key';

    const cookie = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: '/demo/staging/identity/kratos-cookie',
      accountId: '123456789012',
      region: 'us-east-1',
      passwordLength: 48,
      encryptionKeyArn: kmsArn,
    }, () => 'cookie-secret-value'));
    expect(JSON.parse(store.entries.get(cookie.name)?.value ?? '')).toEqual({ value: 'cookie-secret-value' });

    const hydraCookie = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: '/demo/staging/identity/hydra-cookie',
      accountId: '123456789012',
      region: 'us-east-1',
      generatedKey: 'secretsCookie',
      passwordLength: 48,
      encryptionKeyArn: kmsArn,
    }, () => 'hydra-cookie-value'));
    expect(JSON.parse(store.entries.get(hydraCookie.name)?.value ?? '')).toEqual({ secretsCookie: 'hydra-cookie-value' });

    const machine = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: '/demo/staging/identity/machine-alpha-r1',
      accountId: '123456789012',
      region: 'us-east-1',
      clientId: 'machine-alpha-r1',
      generatedKey: 'CLIENT_SECRET',
      passwordLength: 48,
      encryptionKeyArn: kmsArn,
    }, () => 'client-secret-value'));
    expect(JSON.parse(store.entries.get(machine.name)?.value ?? '')).toEqual({
      CLIENT_ID: 'machine-alpha-r1',
      CLIENT_SECRET: 'client-secret-value',
    });

    // Re-applying retired preserves existing secret value without overwriting.
    const retiredExisting = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: machine.name,
      accountId: '123456789012',
      region: 'us-east-1',
      retired: true,
      encryptionKeyArn: kmsArn,
    }));
    expect(retiredExisting.version).toBe(1);
    expect(JSON.parse(store.entries.get(machine.name)?.value ?? '')).toEqual({
      CLIENT_ID: 'machine-alpha-r1',
      CLIENT_SECRET: 'client-secret-value',
    });

    // A brand-new retired placeholder creates an empty JSON object without generating a secret.
    const retiredFresh = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: '/demo/staging/identity/machine-old-r0',
      accountId: '123456789012',
      region: 'us-east-1',
      retired: true,
    }));
    expect(JSON.parse(store.entries.get(retiredFresh.name)?.value ?? '')).toEqual({});

    // Platform role credential stores username + password.
    const role = await Effect.runPromise(reconcileApplicationAwsSsmSecret(store.api, {
      name: '/demo/staging/postgres/roles/runtime',
      accountId: '123456789012',
      region: 'us-east-1',
      username: 'demo_staging_runtime',
      passwordLength: 48,
      encryptionKeyArn: kmsArn,
    }, () => 'role-password-value'));
    expect(JSON.parse(store.entries.get(role.name)?.value ?? '')).toEqual({
      username: 'demo_staging_runtime',
      password: 'role-password-value',
    });

    await Effect.runPromise(deleteApplicationAwsSsmSecret(store.api, role));
    expect(store.entries.has(role.name)).toBe(false);
  });
});
