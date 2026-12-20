import { execFileSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationProviderPrivateRuntimeFor } from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError, applicationWebhookRefusal } from '@archimancy/core';
import {
  awsSnsStringToSign,
  awsSnsWebhookScheme,
  createAwsSnsWebhookScheme,
  createEbayNotificationWebhookScheme,
  createHmacWebhookScheme,
  createRuntimeSecretWebhookKeyset,
  createUnconfiguredWebhookScheme,
  ebayNotificationWebhookScheme,
  ebayPublicKeys,
  hmacWebhookScheme,
  unconfiguredWebhookScheme,
  webhookHeader,
  webhookJson,
  type WebhookRuntimeSecretReader,
} from '@archimancy/webhook-schemes';
import { webhookSchemeConformance } from '@archimancy/webhook-schemes/conformance';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Synthetic fixtures only: every key, secret and account field exists only in this file.
const encode = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const now = new Date('2026-11-28T12:00:00.000Z');
const seconds = Math.floor(now.getTime() / 1000);
const sharedSecret = 'synthetic-shared-secret-7f3a';

const privateRuntime = (implementation: object) =>
  applicationProviderPrivateRuntimeFor(implementation) ?? applicationProviderPrivateRuntimeFor(Reflect.get(implementation, 'value'));

// --- HMAC family --------------------------------------------------------------

const prefixedHex = createHmacWebhookScheme({
  kind: 'hmac-v1', name: 'prefixed-hex',
  signature: { header: 'x-signature-256', algorithm: 'sha256', encoding: 'hex', prefix: 'sha256=' },
  deliveryId: { header: 'x-delivery' },
  verification: { kind: 'query-echo', challenge: 'hub.challenge', mode: { parameter: 'hub.mode', value: 'subscribe' }, verifyTokenParameter: 'hub.verify_token' },
}, { secret: sharedSecret, verifyToken: 'synthetic-verify-token' }, () => now);
const hexBody = encode({ action: 'opened', number: 1 });
const hexSignature = `sha256=${createHmac('sha256', sharedSecret).update(hexBody).digest('hex')}`;

webhookSchemeConformance({ describe, it }, {
  name: 'hmac prefixed hex with a query challenge',
  create: () => prefixedHex,
  delivery: { request: { headers: { 'x-signature-256': hexSignature, 'x-delivery': 'delivery-1' }, body: hexBody }, id: 'delivery-1' },
  tampered: { headers: { 'x-signature-256': hexSignature, 'x-delivery': 'delivery-1' }, body: encode({ action: 'closed', number: 1 }) },
  secrets: [sharedSecret, 'synthetic-verify-token'],
  verification: {
    request: { method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.challenge': 'echo-123', 'hub.verify_token': 'synthetic-verify-token' }, headers: {}, body: new Uint8Array() },
    answer: { text: 'echo-123' },
  },
});

const keyValueTimestamped = (at: () => Date) => createHmacWebhookScheme({
  kind: 'hmac-v1', name: 'key-value',
  signature: { header: 'x-provider-signature', algorithm: 'sha256', encoding: 'hex', key: 'v1',
    timestamp: { key: 't', toleranceSeconds: 300, signedPrefix: '{timestamp}.' } },
  deliveryId: { field: 'id' },
}, { secret: sharedSecret }, at);
const eventBody = encode({ id: 'evt_1', type: 'thing.updated' });
const keyValueHeader = (body: Uint8Array, at = seconds) =>
  `t=${at},v1=${createHmac('sha256', sharedSecret).update(`${at}.`).update(body).digest('hex')},v1=${'0'.repeat(64)}`;

webhookSchemeConformance({ describe, it }, {
  name: 'hmac key-value header with a signed timestamp',
  create: () => keyValueTimestamped(() => now),
  delivery: { request: { headers: { 'x-provider-signature': keyValueHeader(eventBody) }, body: eventBody }, id: 'evt_1' },
  tampered: { headers: { 'x-provider-signature': keyValueHeader(eventBody) }, body: encode({ id: 'evt_1', type: 'thing.deleted' }) },
  secrets: [sharedSecret],
});

const slackLike = createHmacWebhookScheme({
  kind: 'hmac-v1', name: 'prefixed-timestamp',
  signature: { header: 'x-request-signature', algorithm: 'sha256', encoding: 'hex', prefix: 'v0=',
    timestamp: { header: 'x-request-timestamp', toleranceSeconds: 300, signedPrefix: 'v0:{timestamp}:' } },
  deliveryId: { field: 'event_id' },
  verification: { kind: 'signed-body-echo', when: { field: 'type', value: 'url_verification' }, challenge: 'challenge' },
}, { secret: sharedSecret }, () => now);
const slackSigned = (body: Uint8Array) => ({
  'x-request-timestamp': String(seconds),
  'x-request-signature': `v0=${createHmac('sha256', sharedSecret).update(`v0:${seconds}:`).update(body).digest('hex')}`,
});
const slackEvent = encode({ type: 'event_callback', event_id: 'Ev1' });
const slackChallenge = encode({ type: 'url_verification', challenge: 'challenge-abc' });

webhookSchemeConformance({ describe, it }, {
  name: 'hmac with a signed body challenge',
  create: () => slackLike,
  delivery: { request: { headers: slackSigned(slackEvent), body: slackEvent }, id: 'Ev1' },
  tampered: { headers: slackSigned(slackEvent), body: encode({ type: 'event_callback', event_id: 'Ev2' }) },
  secrets: [sharedSecret],
  verification: { request: { method: 'POST', query: {}, headers: slackSigned(slackChallenge), body: slackChallenge }, answer: { text: 'challenge-abc' } },
});

const base64Body = encode({ id: 42 });
webhookSchemeConformance({ describe, it }, {
  name: 'hmac base64 sha256',
  create: () => createHmacWebhookScheme({
    kind: 'hmac-v1', name: 'base64',
    signature: { header: 'x-hmac-sha256', algorithm: 'sha256', encoding: 'base64' },
    deliveryId: { header: 'x-webhook-id' },
  }, { secret: sharedSecret }),
  delivery: { request: { headers: { 'x-hmac-sha256': createHmac('sha256', sharedSecret).update(base64Body).digest('base64'), 'x-webhook-id': 'w-1' }, body: base64Body }, id: 'w-1' },
  tampered: { headers: { 'x-hmac-sha256': createHmac('sha256', sharedSecret).update(base64Body).digest('base64'), 'x-webhook-id': 'w-1' }, body: encode({ id: 43 }) },
  secrets: [sharedSecret],
});

describe('HMAC webhook scheme', () => {
  it('refuses a stale timestamp and a challenge without the configured token', async () => {
    const late = keyValueTimestamped(() => new Date(now.getTime() + 301_000));
    await expect(late.authenticate({ headers: { 'x-provider-signature': keyValueHeader(eventBody) }, body: eventBody }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });
    await expect(prefixedHex.verify({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.challenge': 'x', 'hub.verify_token': 'wrong' }, headers: {}, body: new Uint8Array() }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });
    await expect(prefixedHex.verify({ method: 'GET', query: { 'hub.mode': 'unsubscribe', 'hub.challenge': 'x' }, headers: {}, body: new Uint8Array() }))
      .rejects.toMatchObject({ reason: 'verification-invalid' });
    // A signed-body challenge must itself be signed.
    await expect(slackLike.verify({ method: 'POST', query: {}, headers: {}, body: slackChallenge }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });
  });

  it('declares the signing secret as a provider credential and no secret value in the graph', () => {
    const implementation = hmacWebhookScheme({
      name: 'neutral-events',
      secret: { name: 'neutral-signing', key: 'secret' },
      signature: { header: 'x-signature', algorithm: 'sha256', encoding: 'hex' },
      deliveryId: { header: 'x-delivery' },
    });
    const runtime = privateRuntime(implementation);
    expect(runtime?.contract.implementation).toBe('hmac-v1');
    expect(runtime?.contract.credentials.map(credential => [credential.alias, credential.secret.name, credential.key]))
      .toEqual([['secret', 'neutral-signing', 'secret']]);
    expect(() => hmacWebhookScheme({
      name: 'neutral-events', secret: { name: 'neutral-signing', key: 'secret' },
      signature: { header: 'X-Signature', algorithm: 'sha256', encoding: 'hex' }, deliveryId: { header: 'x-delivery' },
    })).toThrow('lowercase header');
  });

  it('verifies rotated application.runtimeSecret keysets by key-id header and overlap generations without leaking plaintext', async () => {
    const gen1Secret = Buffer.from('synthetic-rotated-secret-gen-1').toString('base64url');
    const gen2Secret = Buffer.from('synthetic-rotated-secret-gen-2').toString('base64url');
    const gen3Secret = Buffer.from('synthetic-rotated-secret-gen-3').toString('base64url');
    const generations = new Map<number, Readonly<Record<string, unknown>>>([
      [1, { keyId: 'sub-1:g1', secret: gen1Secret }],
      [2, { keyId: 'sub-1:g2', secret: gen2Secret }],
      [3, { keyId: 'sub-1:g3', secret: gen3Secret }],
    ]);
    const reader: WebhookRuntimeSecretReader = {
      async use(callback) {
        const latest = Math.max(...generations.keys());
        const value = generations.get(latest);
        if (!value) throw Object.assign(new Error('absent'), { code: 'RUNTIME_SECRET_ABSENT' });
        return callback(value, { generation: latest });
      },
      async useGeneration(generation, callback) {
        const value = generations.get(generation);
        if (!value) throw Object.assign(new Error('missing generation'), { code: 'RUNTIME_SECRET_GENERATION_ABSENT' });
        return callback(value);
      },
    };

    const implementation = hmacWebhookScheme({
      name: 'rotated-events',
      secret: {
        runtimeSecret: 'rotated-webhook-signing-key',
        keyIdHeader: 'x-webhook-key-id',
        encoding: 'base64url',
        retainGenerations: 2,
      },
      signature: {
        header: 'x-webhook-signature',
        algorithm: 'sha256',
        encoding: 'hex',
        prefix: 'v1=',
        timestamp: { header: 'x-webhook-timestamp', toleranceSeconds: 300, signedPrefix: '{timestamp}.' },
      },
      deliveryId: { header: 'x-webhook-id' },
    });
    const runtime = privateRuntime(implementation);
    expect(runtime?.contract.credentials).toEqual([]);
    expect(JSON.stringify(runtime?.contract.parameters)).toContain('rotated-webhook-signing-key');
    expect(JSON.stringify(runtime?.contract.parameters)).not.toContain(gen1Secret);

    const scheme = createHmacWebhookScheme(
      {
        kind: 'hmac-v1',
        name: 'rotated-events',
        signature: {
          header: 'x-webhook-signature',
          algorithm: 'sha256',
          encoding: 'hex',
          prefix: 'v1=',
          timestamp: { header: 'x-webhook-timestamp', toleranceSeconds: 300, signedPrefix: '{timestamp}.' },
        },
        deliveryId: { header: 'x-webhook-id' },
        runtimeSecret: {
          name: 'rotated-webhook-signing-key',
          keyIdHeader: 'x-webhook-key-id',
          secretField: 'secret',
          keyIdField: 'keyId',
          encoding: 'base64url',
          retainGenerations: 2,
        },
      },
      {},
      () => now,
      { 'rotated-webhook-signing-key': reader },
    );

    const payload = encode({ event: 'catalog.updated', version: 7 });
    const signWith = (encodedSecret: string, keyId: string, deliveryId: string) => ({
      'x-webhook-id': deliveryId,
      'x-webhook-timestamp': String(seconds),
      'x-webhook-key-id': keyId,
      'x-webhook-signature': `v1=${createHmac('sha256', Buffer.from(encodedSecret, 'base64url')).update(`${seconds}.`).update(payload).digest('hex')}`,
    });

    // Current generation (gen 3) and retained overlap generation (gen 2) both authenticate.
    await expect(scheme.authenticate({ headers: signWith(gen3Secret, 'sub-1:g3', 'del-3'), body: payload }))
      .resolves.toEqual({ id: 'del-3', payload: { event: 'catalog.updated', version: 7 } });
    await expect(scheme.authenticate({ headers: signWith(gen2Secret, 'sub-1:g2', 'del-2'), body: payload }))
      .resolves.toEqual({ id: 'del-2', payload: { event: 'catalog.updated', version: 7 } });

    // Expired generation outside retainGenerations (gen 1) is refused.
    await expect(scheme.authenticate({ headers: signWith(gen1Secret, 'sub-1:g1', 'del-1'), body: payload }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });

    // Absent runtime secret refuses with not-configured (503) so senders retry.
    const emptyReader: WebhookRuntimeSecretReader = {
      async use() { throw Object.assign(new Error('absent'), { code: 'RUNTIME_SECRET_ABSENT' }); },
      async useGeneration() { throw Object.assign(new Error('absent'), { code: 'RUNTIME_SECRET_GENERATION_ABSENT' }); },
    };
    const absentScheme = createHmacWebhookScheme(
      {
        kind: 'hmac-v1',
        name: 'rotated-events',
        signature: { header: 'x-webhook-signature', algorithm: 'sha256', encoding: 'hex' },
        deliveryId: { header: 'x-webhook-id' },
        runtimeSecret: {
          name: 'rotated-webhook-signing-key',
          secretField: 'secret',
          keyIdField: 'keyId',
          encoding: 'utf8',
          retainGenerations: 2,
        },
      },
      {},
      () => now,
      { 'rotated-webhook-signing-key': emptyReader },
    );
    await expect(absentScheme.authenticate({ headers: { 'x-webhook-signature': '00'.repeat(32), 'x-webhook-id': 'del-absent' }, body: payload }))
      .rejects.toMatchObject({ reason: 'not-configured' });

    // Keyset helper opens only inside callback and falls back across overlap generations without keyIdHeader.
    const keyset = createRuntimeSecretWebhookKeyset(reader, { encoding: 'base64url', retainGenerations: 2 });
    const lookedUp = await keyset.withSecret({ keyId: 'sub-1:g2' }, (secretBytes, metadata) => ({
      length: secretBytes.byteLength,
      generation: metadata.generation,
      keyId: metadata.keyId,
    }));
    expect(lookedUp).toEqual({
      matched: true,
      result: { length: Buffer.from(gen2Secret, 'base64url').byteLength, generation: 2, keyId: 'sub-1:g2' },
    });
  });
});

// --- eBay Notification API -------------------------------------------------------

const ecKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const verificationToken = 'synthetic-verification-token-000000000';
const endpointUrl = 'https://synthetic.invalid/webhooks/neutral/account-deletion';
const notificationId = 'synthetic-delivery-1';
const account = { username: 'synthetic-account-name', userId: 'synthetic-user-1' };
const ebayBody = Buffer.from(JSON.stringify({
  metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0' },
  notification: { notificationId, publishDate: '2026-11-24T00:00:00.000Z', data: account },
}, null, 2));
const ebaySignature = (body: Uint8Array, digest: 'sha1' | 'sha256' = 'sha1', kid = 'synthetic-key') =>
  Buffer.from(JSON.stringify({ alg: 'ecdsa', kid, digest: digest.toUpperCase(),
    signature: sign(digest, body, ecKeys.privateKey).toString('base64') })).toString('base64');
const ebaySecrets = { verificationToken, endpointUrl, appId: 'synthetic-app', certId: 'synthetic-cert' };
const ebayScheme = (digest: 'sha1' | 'sha256' = 'sha1') => createEbayNotificationWebhookScheme(
  { kind: 'ebay-notification-v1', name: 'neutral-deletion', environment: 'production' },
  ebaySecrets, async () => ({ key: ecKeys.publicKey, digest }),
);

webhookSchemeConformance({ describe, it }, {
  name: 'eBay notification',
  create: () => ebayScheme(),
  delivery: { request: { headers: { 'x-ebay-signature': ebaySignature(ebayBody) }, body: ebayBody }, id: notificationId },
  tampered: { headers: { 'x-ebay-signature': ebaySignature(ebayBody) }, body: Buffer.from(JSON.stringify(JSON.parse(ebayBody.toString()))) },
  secrets: [verificationToken, 'synthetic-cert'],
  verification: {
    request: { method: 'GET', query: { challenge_code: 'a+b' }, headers: {}, body: new Uint8Array() },
    answer: { json: { challengeResponse: createHash('sha256').update(`a+b${verificationToken}${endpointUrl}`).digest('hex') } },
  },
});

describe('eBay notification scheme', () => {
  it('refuses an unconfigured challenge without echoing the token, and a missing challenge is not one', async () => {
    const malformed = createEbayNotificationWebhookScheme({ kind: 'ebay-notification-v1', name: 'neutral-deletion', environment: 'production' },
      { ...ebaySecrets, verificationToken: 'short' }, async () => undefined);
    const refusal = await malformed.verify({ method: 'GET', query: { challenge_code: 'a' }, headers: {}, body: new Uint8Array() }).catch((error: unknown) => error);
    expect(applicationWebhookRefusal(refusal)).toEqual({ status: 503, error: 'webhook_not_configured' });
    expect(String(refusal)).not.toContain('short');
    expect(await ebayScheme().verify({ method: 'GET', query: {}, headers: {}, body: new Uint8Array() })).toBeUndefined();
  });

  it.each(['sha1', 'sha256'] as const)('verifies %s and refuses a malformed key id before any lookup', async digest => {
    const getKey = vi.fn(async () => ({ key: ecKeys.publicKey, digest }));
    const scheme = createEbayNotificationWebhookScheme({ kind: 'ebay-notification-v1', name: 'neutral-deletion', environment: 'production' }, ebaySecrets, getKey);
    await expect(scheme.authenticate({ headers: { 'x-ebay-signature': ebaySignature(ebayBody, digest) }, body: ebayBody }))
      .resolves.toMatchObject({ id: notificationId });
    getKey.mockClear();
    await expect(scheme.authenticate({ headers: { 'x-ebay-signature': ebaySignature(ebayBody, digest, '../synthetic') }, body: ebayBody }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });
    expect(getKey).not.toHaveBeenCalled();
  });

  it('caches the public key and backs off on a rate-limited lookup', async () => {
    let clock = 0;
    const fetchKeys = vi.fn(async (input: URL) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.ebay.com');
      if (url.pathname.endsWith('/token')) return Response.json({ access_token: 'synthetic-test-response', expires_in: 7200 });
      if (url.pathname.endsWith('/limited-key')) return new Response(null, { status: 429, headers: { 'retry-after': '90' } });
      return Response.json({ algorithm: 'ECDSA', key: ecKeys.publicKey.export({ type: 'spki', format: 'pem' }), digest: 'SHA1' });
    });
    const getKey = ebayPublicKeys({ appId: 'synthetic-app', certId: 'synthetic-cert', environment: 'production', fetch: fetchKeys, now: () => clock });
    await expect(getKey('synthetic-key')).resolves.toMatchObject({ digest: 'sha1' });
    await getKey('synthetic-key');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
    clock = 3000;
    await expect(getKey('limited-key')).rejects.toMatchObject({ reason: 'upstream-unavailable' });
    clock = 91_000;
    await expect(getKey('new-key')).rejects.toMatchObject({ reason: 'upstream-unavailable' });
    expect(fetchKeys).toHaveBeenCalledTimes(3);
    expect(await getKey('synthetic-key')).toBeDefined();
    clock = 93_000;
    expect(await getKey('new-key')).toBeDefined();
    expect(fetchKeys).toHaveBeenCalledTimes(4);
  });

  it('declares its four secrets as provider credentials', () => {
    const secret = (key: string) => ({ name: 'neutral-deletion', namespace: 'neutral', key });
    const implementation = ebayNotificationWebhookScheme({ name: 'neutral-deletion',
      verificationToken: secret('verificationToken'), endpointUrl: secret('endpointUrl'), keyset: { appId: secret('app-id'), certId: secret('cert-id') } });
    expect(privateRuntime(implementation)?.contract.credentials.map(credential => credential.key))
      .toEqual(['verificationToken', 'endpointUrl', 'app-id', 'cert-id']);
    const challengeOnly = ebayNotificationWebhookScheme({ name: 'neutral-deletion', verificationToken: secret('verificationToken'), endpointUrl: secret('endpointUrl') });
    expect(privateRuntime(challengeOnly)?.contract.credentials.map(credential => credential.key)).toEqual(['verificationToken', 'endpointUrl']);
  });

  it('answers the challenge without a keyset and refuses deliveries as not configured', async () => {
    const scheme = createEbayNotificationWebhookScheme({ kind: 'ebay-notification-v1', name: 'neutral-deletion', environment: 'production' },
      { verificationToken, endpointUrl });
    await expect(scheme.verify({ method: 'GET', query: { challenge_code: 'a' }, headers: {}, body: new Uint8Array() })).resolves.toHaveProperty('json');
    await expect(scheme.authenticate({ headers: { 'x-ebay-signature': ebaySignature(ebayBody) }, body: ebayBody }))
      .rejects.toMatchObject({ reason: 'not-configured' });
  });
});

// --- Amazon SNS -------------------------------------------------------------------

const certificateDirectory = mkdtempSync(join(tmpdir(), 'archimancy-webhook-sns-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certificateDirectory, 'signer.key'),
  '-out', join(certificateDirectory, 'signer.crt'), '-days', '2', '-subj', '/CN=sns.amazonaws.com',
  '-addext', 'subjectAltName=DNS:sns.amazonaws.com'], { stdio: 'ignore' });
const snsCertificate = readFileSync(join(certificateDirectory, 'signer.crt'), 'utf8');
const snsKey = readFileSync(join(certificateDirectory, 'signer.key'), 'utf8');
afterAll(() => rmSync(certificateDirectory, { recursive: true, force: true }));

const topic = 'arn:aws:sns:us-east-1:123456789012:neutral-topic';
const certificateUrl = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-synthetic.pem';
const snsMessage = (fields: Record<string, string>, version: '1' | '2' = '2') => {
  const message = { ...fields, TopicArn: fields.TopicArn ?? topic, SignatureVersion: version, SigningCertURL: certificateUrl };
  const text = awsSnsStringToSign(message);
  if (!text) throw new Error('unsignable synthetic message');
  return { ...message, Signature: sign(version === '1' ? 'sha1' : 'sha256', Buffer.from(text), snsKey).toString('base64') };
};
// The certificate is valid from the moment it was generated, so SNS checks use the real clock.
const snsNow = new Date();
const notification = snsMessage({ Type: 'Notification', MessageId: 'msg-1', Message: '{"neutral":true}', Timestamp: snsNow.toISOString() });
const subscribeUrl = `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic)}&Token=synthetic`;
const confirmation = snsMessage({ Type: 'SubscriptionConfirmation', MessageId: 'msg-0', Message: 'confirm', Token: 'synthetic',
  SubscribeURL: subscribeUrl, Timestamp: snsNow.toISOString() }, '1');
const snsFetch = vi.fn(async (input: URL) => {
  const url = new URL(String(input));
  if (url.href === certificateUrl) return new Response(snsCertificate);
  if (url.href === subscribeUrl) return new Response('<ConfirmSubscriptionResponse/>');
  return new Response(null, { status: 404 });
});
const snsScheme = () => createAwsSnsWebhookScheme({ kind: 'aws-sns-v1', name: 'neutral-topic', topicArns: [topic] }, { fetch: snsFetch });

webhookSchemeConformance({ describe, it }, {
  name: 'Amazon SNS',
  create: snsScheme,
  delivery: { request: { headers: { 'x-amz-sns-message-type': 'Notification' }, body: encode(notification) }, id: 'msg-1' },
  tampered: { headers: { 'x-amz-sns-message-type': 'Notification' }, body: encode({ ...notification, Message: '{"neutral":false}' }) },
  unsigned: { headers: { 'x-amz-sns-message-type': 'Notification' }, body: encode({ ...notification, Signature: undefined }) },
  secrets: [],
  verification: { request: { method: 'POST', query: {}, headers: { 'x-amz-sns-message-type': 'SubscriptionConfirmation' }, body: encode(confirmation) }, answer: { acknowledged: true } },
});

describe('Amazon SNS scheme', () => {
  it('confirms a subscription by visiting its SubscribeURL and refuses other topics and hosts', async () => {
    snsFetch.mockClear();
    await snsScheme().verify({ method: 'POST', query: {}, headers: { 'x-amz-sns-message-type': 'SubscriptionConfirmation' }, body: encode(confirmation) });
    expect(snsFetch.mock.calls.map(([input]) => String(input))).toEqual([certificateUrl, subscribeUrl]);
    const otherTopic = snsMessage({ Type: 'Notification', MessageId: 'msg-2', Message: 'x', Timestamp: snsNow.toISOString(),
      TopicArn: 'arn:aws:sns:us-east-1:123456789012:other' });
    await expect(snsScheme().authenticate({ headers: {}, body: encode(otherTopic) })).rejects.toMatchObject({ reason: 'authentication-failed' });
    await expect(snsScheme().authenticate({ headers: {}, body: encode({ ...notification, SigningCertURL: 'https://example.invalid/cert.pem' }) }))
      .rejects.toMatchObject({ reason: 'authentication-failed' });
    expect(() => awsSnsWebhookScheme({ name: 'neutral-topic', topicArns: [] })).toThrow('topic ARNs');
  });
});

// --- Unconfigured -----------------------------------------------------------------

describe('unconfigured webhook scheme', () => {
  it('refuses every request as not configured', async () => {
    const scheme = createUnconfiguredWebhookScheme();
    const refusal = await scheme.verify({ method: 'GET', query: {}, headers: {}, body: new Uint8Array() }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ApplicationWebhookRefusalError);
    expect(applicationWebhookRefusal(refusal)).toEqual({ status: 503, error: 'webhook_not_configured' });
    await expect(scheme.authenticate({ headers: {}, body: new Uint8Array() })).rejects.toMatchObject({ reason: 'not-configured' });
    expect(privateRuntime(unconfiguredWebhookScheme('neutral-events'))?.contract.credentials).toEqual([]);
  });

});

// --- Runtime-secret keyset prefix/decoder/match, canonicalParts, and pre-redemption challenges ---

describe('extended HMAC webhook scheme seams', () => {
  it('re-exports webhookHeader and webhookJson from the package root', () => {
    expect(webhookHeader({ 'x-delivery-id': 'dlv-1' }, 'x-delivery-id')).toBe('dlv-1');
    expect(webhookHeader({}, 'x-missing')).toBeUndefined();
    expect(webhookJson(encode({ ok: true, count: 2 }))).toEqual({ ok: true, count: 2 });
    expect(() => webhookJson(encode('not-json{'))).toThrow(ApplicationWebhookRefusalError);
  });

  it('supports secretPrefix, custom decodeSecret, and match filtering on createRuntimeSecretWebhookKeyset', async () => {
    const rawKeyBytes = Buffer.from('synthetic-base64-key-bytes-32-xx');
    const prefixedSecret = `whsec_${rawKeyBytes.toString('base64')}`;
    const otherAccountSecret = `whsec_${Buffer.from('different-account-key-bytes-32-x').toString('base64')}`;
    const generations = new Map<number, Readonly<Record<string, unknown>>>([
      [1, { secret: prefixedSecret, keyId: 'k-primary', account: 'acct-primary' }],
      [2, { secret: otherAccountSecret, keyId: 'k-other', account: 'acct-other' }],
    ]);
    const reader: WebhookRuntimeSecretReader = {
      async use(callback) {
        const value = generations.get(2);
        if (!value) throw Object.assign(new Error('absent'), { code: 'RUNTIME_SECRET_ABSENT' });
        return callback(value, { generation: 2 });
      },
      async useGeneration(generation, callback) {
        const value = generations.get(generation);
        if (!value) throw Object.assign(new Error('generation absent'), { code: 'RUNTIME_SECRET_GENERATION_ABSENT' });
        return callback(value);
      },
    };

    const keyset = createRuntimeSecretWebhookKeyset(reader, {
      secretPrefix: 'whsec_',
      encoding: 'base64',
      retainGenerations: 2,
      match: (record) => record.account === 'acct-primary',
    });
    const matched = await keyset.withSecret({}, (secret, metadata) => ({
      matches: Buffer.from(secret).equals(rawKeyBytes),
      generation: metadata.generation,
      keyId: metadata.keyId,
    }));
    expect(matched).toEqual({
      matched: true,
      result: { matches: true, generation: 1, keyId: 'k-primary' },
    });

    const hexReader: WebhookRuntimeSecretReader = {
      async use(callback) {
        return callback({ secret: 'hex:68656c6c6f', keyId: 'hex-1' }, { generation: 1 });
      },
      async useGeneration(_generation, callback) {
        return callback({ secret: 'hex:68656c6c6f', keyId: 'hex-1' });
      },
    };
    const customKeyset = createRuntimeSecretWebhookKeyset(hexReader, {
      decodeSecret: (raw) => new Uint8Array(Buffer.from(raw.replace(/^hex:/u, ''), 'hex')),
    });
    const decoded = await customKeyset.withSecret({ keyId: 'hex-1' }, (secret) =>
      Buffer.from(secret).toString('utf8'));
    expect(decoded).toEqual({ matched: true, result: 'hello' });
  });

  it('verifies multi-header canonicalParts with literal, header, timestamp, body, and bodySha256Hex segments', async () => {
    const rawKeyString = 'synthetic-multi-header-key-01234';
    const scheme = createHmacWebhookScheme(
      {
        kind: 'hmac-v1',
        name: 'multi-header-canonical',
        signature: {
          header: 'webhook-signature',
          algorithm: 'sha256',
          encoding: 'base64',
          prefix: 'v1,',
          timestamp: { header: 'webhook-timestamp', toleranceSeconds: 300 },
          canonicalParts: [
            { kind: 'header', name: 'webhook-id' },
            { kind: 'literal', value: '.' },
            { kind: 'timestamp' },
            { kind: 'literal', value: '.' },
            { kind: 'body' },
          ],
        },
        deliveryId: { header: 'webhook-id' },
      },
      { secret: rawKeyString },
      () => now,
    );

    const payload = encode({ event: 'item.created', id: 'item-1' });
    const messageId = 'msg_01J00001';
    const canonical = Buffer.concat([
      Buffer.from(`${messageId}.${seconds}.`, 'utf8'),
      Buffer.from(payload),
    ]);
    const signature = `v1,${createHmac('sha256', rawKeyString).update(canonical).digest('base64')}`;

    const admitted = await scheme.authenticate({
      headers: {
        'webhook-id': messageId,
        'webhook-timestamp': String(seconds),
        'webhook-signature': signature,
      },
      body: payload,
    });
    expect(admitted.id).toBe(messageId);

    // Missing canonical header fails authentication.
    await expect(
      scheme.authenticate({
        headers: {
          'webhook-timestamp': String(seconds),
          'webhook-signature': signature,
        },
        body: payload,
      }),
    ).rejects.toMatchObject({ reason: 'authentication-failed' });

    // Tampered header fails authentication.
    await expect(
      scheme.authenticate({
        headers: {
          'webhook-id': 'msg_tampered',
          'webhook-timestamp': String(seconds),
          'webhook-signature': signature,
        },
        body: payload,
      }),
    ).rejects.toMatchObject({ reason: 'authentication-failed' });

    // Stale timestamp fails authentication.
    const staleTs = seconds - 600;
    const staleSig = `v1,${createHmac('sha256', rawKeyString).update(`${messageId}.${staleTs}.`).update(payload).digest('base64')}`;
    await expect(
      scheme.authenticate({
        headers: {
          'webhook-id': messageId,
          'webhook-timestamp': String(staleTs),
          'webhook-signature': staleSig,
        },
        body: payload,
      }),
    ).rejects.toMatchObject({ reason: 'authentication-failed' });

    // Verify bodySha256Hex canonical part as well.
    const shaScheme = createHmacWebhookScheme(
      {
        kind: 'hmac-v1',
        name: 'body-sha-canonical',
        signature: {
          header: 'x-sig',
          algorithm: 'sha256',
          encoding: 'hex',
          canonicalParts: [
            { kind: 'header', name: 'x-nonce' },
            { kind: 'literal', value: ':' },
            { kind: 'bodySha256Hex' },
          ],
        },
        deliveryId: { header: 'x-nonce' },
      },
      { secret: sharedSecret },
      () => now,
    );
    const bodyHash = createHash('sha256').update(payload).digest('hex');
    const shaSig = createHmac('sha256', sharedSecret).update(`nonce-9:${bodyHash}`).digest('hex');
    const shaAdmitted = await shaScheme.authenticate({
      headers: { 'x-nonce': 'nonce-9', 'x-sig': shaSig },
      body: payload,
    });
    expect(shaAdmitted.id).toBe('nonce-9');
  });

  it('supports opt-in pre-redemption signed-body-echo verification before generation 1 and enforces HMAC once configured', async () => {
    let storedSecret: string | undefined;
    const reader: WebhookRuntimeSecretReader = {
      async use(callback) {
        if (!storedSecret) {
          throw Object.assign(new Error('not yet redeemed'), { code: 'RUNTIME_SECRET_ABSENT' });
        }
        return callback({ secret: storedSecret }, { generation: 1 });
      },
      async useGeneration(generation, callback) {
        if (generation !== 1 || !storedSecret) {
          throw Object.assign(new Error('generation absent'), { code: 'RUNTIME_SECRET_GENERATION_ABSENT' });
        }
        return callback({ secret: storedSecret });
      },
    };
    const scheme = createHmacWebhookScheme(
      {
        kind: 'hmac-v1',
        name: 'pre-redemption-echo',
        signature: { header: 'x-sig', algorithm: 'sha256', encoding: 'hex' },
        deliveryId: { field: 'id' },
        runtimeSecret: {
          name: 'endpoint-signing',
          secretField: 'secret',
          keyIdField: 'keyId',
          encoding: 'utf8',
          retainGenerations: 2,
        },
        verification: {
          kind: 'signed-body-echo',
          when: { field: 'type', value: 'endpoint_challenge' },
          challenge: 'challenge',
          responseField: 'challenge',
          allowBeforeFirstSecret: true,
        },
      },
      {},
      () => now,
      { 'endpoint-signing': reader },
    );

    const challengeBody = encode({ type: 'endpoint_challenge', challenge: 'tok-init-1' });

    // Before generation 1 is stored, verification echoes the challenge as JSON while regular deliveries refuse as not-configured.
    await expect(
      scheme.verify({ method: 'POST', query: {}, headers: {}, body: challengeBody }),
    ).resolves.toEqual({ json: { challenge: 'tok-init-1' } });
    await expect(
      scheme.authenticate({ headers: {}, body: encode({ id: 'evt-1' }) }),
    ).rejects.toMatchObject({ reason: 'not-configured' });

    // Once generation 1 exists, verification MUST enforce HMAC strictly.
    storedSecret = sharedSecret;
    await expect(
      scheme.verify({ method: 'POST', query: {}, headers: {}, body: challengeBody }),
    ).rejects.toMatchObject({ reason: 'authentication-failed' });

    const validChallengeSig = createHmac('sha256', sharedSecret).update(challengeBody).digest('hex');
    await expect(
      scheme.verify({
        method: 'POST',
        query: {},
        headers: { 'x-sig': validChallengeSig },
        body: challengeBody,
      }),
    ).resolves.toEqual({ json: { challenge: 'tok-init-1' } });
  });
});
