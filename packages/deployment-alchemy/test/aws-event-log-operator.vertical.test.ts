import * as Effect from 'effect/Effect';
import { describe, expect, test } from 'vitest';
import {
  type ApplicationAwsEventLogOperatorProps,
  type ApplicationAwsEventLogSecretsApi,
  getOrCreateApplicationAwsEventLogSeed,
  reconcileApplicationAwsEventLogOperator,
} from '../src/aws-event-log-operator.js';

/** An in-memory Secrets Manager that never overwrites, recording every call. */
function fakeSecrets(initial: Readonly<Record<string, string>> = {}) {
  const store = new Map(Object.entries(initial));
  const calls: string[] = [];
  const api: ApplicationAwsEventLogSecretsApi = {
    read: (name) => Effect.sync(() => {
      calls.push(`read ${name}`);
      return store.get(name);
    }),
    create: (name, value, kmsKeyId) => Effect.sync(() => {
      calls.push(`create ${name} ${kmsKeyId}`);
      if (store.has(name)) return 'exists' as const;
      store.set(name, value);
      return 'created' as const;
    }),
  };
  return { api, store, calls };
}

const limits = { fileStorage: '2Gi', memoryStorage: '256Mi', streams: 32, consumers: 256, connections: 128 };
const props: ApplicationAwsEventLogOperatorProps = {
  encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/example',
  operator: { name: 'example-platform', secretName: '/example-platform/retained/event-log/operator' },
  systemAccount: { secretName: '/example-platform/retained/event-log/system-account' },
  accounts: [{ name: 'orders', subjectPrefix: 'orders', limits, secretName: '/example-platform/retained/event-log/accounts/orders' }],
  issuedAt: 1_795_305_600,
};

describe('AWS event log operator', () => {
  test('retains a scoped JetStream user credential outside public output and reuses it on reconcile', async () => {
    const secrets = fakeSecrets();
    const user = {
      name: 'product-staging', seedSecretName: '/example-platform/retained/event-log/users/orders/staging',
      credentialsPath: '/orders/staging/event-log', subjectPrefix: 'orders.staging',
      stream: 'ORDERS_STAGING', inboxPrefix: '_INBOX.orders.staging',
    };
    const accounts = props.accounts.map(account => ({ ...account, users: [user] }));
    const first = await Effect.runPromise(reconcileApplicationAwsEventLogOperator(secrets.api, { ...props, accounts }));
    const credential = secrets.store.get(user.credentialsPath);
    expect(Boolean(credential?.includes('BEGIN NATS USER JWT'))).toBe(true);
    expect(JSON.stringify(first).includes('BEGIN NATS USER JWT')).toBe(false);
    secrets.calls.length = 0;
    const second = await Effect.runPromise(reconcileApplicationAwsEventLogOperator(secrets.api, { ...props, accounts }));
    expect(second).toEqual(first);
    expect(secrets.calls.some(call => call.startsWith('create'))).toBe(false);
  });

  test('generates each seed once, encrypted with the retained key, and issues only public output', async () => {
    const secrets = fakeSecrets();
    const first = await Effect.runPromise(reconcileApplicationAwsEventLogOperator(secrets.api, props));
    expect([...secrets.store.keys()]).toEqual([props.operator.secretName, props.systemAccount.secretName, props.accounts[0]?.secretName]);
    expect(secrets.store.get(props.operator.secretName)).toMatch(/^SO[A-Z2-7]{56}$/u);
    expect(secrets.store.get(props.systemAccount.secretName)).toMatch(/^SA[A-Z2-7]{56}$/u);
    expect(secrets.calls.filter((call) => call.startsWith('create')).every((call) => call.endsWith(props.encryptionKeyArn))).toBe(true);
    expect(first.serverConfig).toContain('resolver: MEMORY');
    expect(first.serverConfig).toContain(`  ${first.accounts.orders}: "`);
    for (const seed of secrets.store.values()) expect(JSON.stringify(first)).not.toContain(seed);

    // A second apply (or a recreate) reuses every seed and reissues byte-identical output.
    secrets.calls.length = 0;
    const second = await Effect.runPromise(reconcileApplicationAwsEventLogOperator(secrets.api, props));
    expect(second).toEqual(first);
    expect(secrets.calls.some((call) => call.startsWith('create'))).toBe(false);

    // A new project adds only its own seed; existing accounts keep their keys.
    const withBilling = { ...props, accounts: [...props.accounts, { name: 'billing', subjectPrefix: 'billing', limits, secretName: '/example-platform/retained/event-log/accounts/billing' }] };
    const third = await Effect.runPromise(reconcileApplicationAwsEventLogOperator(secrets.api, withBilling));
    expect(third.operatorPublicKey).toBe(first.operatorPublicKey);
    expect(third.accounts.orders).toBe(first.accounts.orders);
    expect(third.accounts.billing).toMatch(/^A[A-Z2-7]{55}$/u);
  });

  test('keeps the seed another apply created first', async () => {
    const winner = 'SAAAHWYQQFWQZZ6D7BX5EJEOZHVRMW5TVNSDUXVPTXDN3QEMWR2P4IKCWQ';
    const store = new Map<string, string>();
    let reads = 0;
    const racing: ApplicationAwsEventLogSecretsApi = {
      // The first read finds nothing; the competing apply creates the secret before ours.
      read: (name) => Effect.sync(() => (reads++ === 0 ? undefined : store.get(name))),
      create: (name) => Effect.sync(() => {
        store.set(name, winner);
        return 'exists' as const;
      }),
    };
    expect(await Effect.runPromise(getOrCreateApplicationAwsEventLogSeed(racing, '/p/retained/event-log/accounts/a', 'account', 'key'))).toBe(winner);
  });

  test('refuses a retained secret that holds no seed, without echoing it', async () => {
    const secrets = fakeSecrets({ [props.operator.secretName]: 'random-64-character-password-from-an-earlier-layout-0000000000000' });
    const error = await Effect.runPromise(Effect.flip(reconcileApplicationAwsEventLogOperator(secrets.api, props)));
    expect(String(error)).toMatch(/does not hold an nkey seed/u);
    expect(String(error)).not.toContain('random-64');
    expect(secrets.calls.some((call) => call.startsWith('create'))).toBe(false);
  });
});
