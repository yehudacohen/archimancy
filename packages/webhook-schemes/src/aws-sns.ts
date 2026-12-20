import { verify, X509Certificate } from 'node:crypto';
import { defineApplicationCapabilityImplementation, defineApplicationProviderRuntime } from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError, type JsonObject } from '@archimancy/core';
import {
  acceptsWebhookScheme,
  WebhookScheme,
  type WebhookSchemeDelivery,
  type WebhookSchemeRequest,
  type WebhookSchemeRuntimeV1,
  type WebhookSchemeFetch,
  webhookDeliveryId,
  webhookHeader,
  webhookJsonObject,
  webhookSchemeImplementationMetadata,
  webhookSchemeName,
} from './contract.js';

/**
 * Amazon SNS HTTPS subscriptions (docs.aws.amazon.com/sns, "Verifying the
 * signatures of Amazon SNS messages" and "Parsing message formats"):
 *
 * - Ownership: a signed `SubscriptionConfirmation` POST is confirmed by
 *   visiting its `SubscribeURL`; a signed `UnsubscribeConfirmation` is
 *   acknowledged. Use the webhook's `body` verification style.
 * - Deliveries: a signed `Notification`; the delivery id is `MessageId`.
 *
 * Signatures (version 1, SHA1withRSA; version 2, SHA256withRSA) are checked
 * with the certificate at `SigningCertURL`, which must be an SNS host. Only
 * the listed topics are accepted. No secret is needed.
 */
export interface AwsSnsWebhookSchemeOptions {
  readonly name: string;
  /** The topics this endpoint accepts. */
  readonly topicArns: readonly string[];
}

type AwsSnsParameters = {
  readonly kind: 'aws-sns-v1';
  readonly name: string;
  readonly topicArns: readonly string[];
};

const topicArn = /^arn:aws(?:-cn|-us-gov)?:sns:[a-z]{2}(?:-[a-z]+)+-\d:\d{12}:[A-Za-z0-9_-]{1,256}(?:\.fifo)?$/u;
const snsHost = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com(?:\.cn)?$/u;

export function awsSnsWebhookScheme(options: AwsSnsWebhookSchemeOptions) {
  const topics = [...new Set(options.topicArns ?? [])].sort();
  if (topics.length === 0 || topics.length > 32 || topics.some(topic => !topicArn.test(topic))) {
    throw new Error('An SNS webhook scheme needs from 1 to 32 exact topic ARNs.');
  }
  const parameters: AwsSnsParameters = { kind: 'aws-sns-v1', name: webhookSchemeName(options.name), topicArns: topics };
  const token = WebhookScheme.named(parameters.name);
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/webhook-schemes', export: 'awsSnsWebhookScheme', version: '0.1.0' },
    configuration: parameters,
    ...webhookSchemeImplementationMetadata,
    value: defineApplicationProviderRuntime(token, {
      implementation: 'aws-sns-v1',
      parameters,
      validate: acceptsWebhookScheme,
      construct: ({ parameters: selected }) => createAwsSnsWebhookScheme(selected),
    }),
  });
}

type SnsMessageType = 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';

const signedFields: Readonly<Record<SnsMessageType, readonly string[]>> = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
};

/** The exact string SNS signs for a message. Optional fields that are absent are skipped. */
export function awsSnsStringToSign(message: Readonly<Record<string, unknown>>): string | undefined {
  const type = message.Type;
  if (type !== 'Notification' && type !== 'SubscriptionConfirmation' && type !== 'UnsubscribeConfirmation') return undefined;
  let text = '';
  for (const field of signedFields[type]) {
    const value = message[field];
    if (value === undefined && field === 'Subject') continue;
    if (typeof value !== 'string') return undefined;
    text += `${field}\n${value}\n`;
  }
  return text;
}

function snsUrl(value: unknown, path: RegExp): URL | undefined {
  if (typeof value !== 'string' || value.length > 2_048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && snsHost.test(url.hostname)
      && path.test(url.pathname) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The constructed scheme; `fetch` and `now` are injectable for tests. */
export function createAwsSnsWebhookScheme(
  parameters: AwsSnsParameters,
  dependencies: { readonly fetch?: WebhookSchemeFetch; readonly now?: () => Date } = {},
): WebhookSchemeRuntimeV1 {
  const send: WebhookSchemeFetch = dependencies.fetch ?? ((input, init) => fetch(input, init));
  const now = dependencies.now ?? (() => new Date());
  const topics = new Set(parameters.topicArns);
  const certificates = new Map<string, Promise<X509Certificate>>();

  const certificate = (url: URL): Promise<X509Certificate> => {
    const cached = certificates.get(url.href);
    if (cached) return cached;
    const loaded = (async () => {
      let pem: string;
      try {
        const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(3_000) });
        if (!response.ok) throw new Error('certificate unavailable');
        pem = await response.text();
      } catch {
        throw new ApplicationWebhookRefusalError('upstream-unavailable');
      }
      try {
        if (pem.length > 16_384) throw new Error('certificate too large');
        return new X509Certificate(pem);
      } catch {
        throw new ApplicationWebhookRefusalError('authentication-failed');
      }
    })();
    certificates.set(url.href, loaded);
    // A failed load is not cached; a bounded cache of successful certificates.
    loaded.catch(() => certificates.delete(url.href));
    if (certificates.size > 16) certificates.delete(certificates.keys().next().value ?? '');
    return loaded;
  };

  const verified = async (body: Uint8Array): Promise<JsonObject> => {
    const message = webhookJsonObject(body);
    const text = awsSnsStringToSign(message);
    const version = message.SignatureVersion;
    const algorithm = version === '1' ? 'sha1' : version === '2' ? 'sha256' : undefined;
    const signature = typeof message.Signature === 'string' && message.Signature.length <= 1_024
      ? Buffer.from(message.Signature, 'base64') : undefined;
    const certificateUrl = snsUrl(message.SigningCertURL, /^\/[A-Za-z0-9_./-]{1,512}\.pem$/u);
    if (!text || !algorithm || !signature?.byteLength || !certificateUrl
      || typeof message.TopicArn !== 'string' || !topics.has(message.TopicArn)) {
      throw new ApplicationWebhookRefusalError('authentication-failed');
    }
    const signer = await certificate(certificateUrl);
    const at = now().getTime();
    if (!(signer.checkHost('sns.amazonaws.com') || signer.checkHost(certificateUrl.hostname))
      || Date.parse(signer.validFrom) > at || Date.parse(signer.validTo) < at
      || !verify(algorithm, Buffer.from(text, 'utf8'), signer.publicKey, signature)) {
      throw new ApplicationWebhookRefusalError('authentication-failed');
    }
    return message;
  };

  return Object.freeze({
    scheme: 'aws-sns-v1',
    async verify(request: WebhookSchemeRequest) {
      if (request.method !== 'POST') return undefined;
      const type = webhookHeader(request.headers, 'x-amz-sns-message-type');
      if (type !== 'SubscriptionConfirmation' && type !== 'UnsubscribeConfirmation') return undefined;
      const message = await verified(request.body);
      if (message.Type !== type) throw new ApplicationWebhookRefusalError('verification-invalid');
      if (type === 'SubscriptionConfirmation') {
        const subscribe = snsUrl(message.SubscribeURL, /^\/$/u);
        if (subscribe?.searchParams.get('Action') !== 'ConfirmSubscription'
          || subscribe.searchParams.get('TopicArn') !== message.TopicArn) {
          throw new ApplicationWebhookRefusalError('verification-invalid');
        }
        try {
          const response = await send(subscribe, { redirect: 'error', signal: AbortSignal.timeout(5_000) });
          if (!response.ok) throw new Error('confirmation refused');
          await response.body?.cancel();
        } catch {
          throw new ApplicationWebhookRefusalError('upstream-unavailable');
        }
      }
      return { acknowledged: true as const };
    },
    async authenticate(request: Pick<WebhookSchemeRequest, 'headers' | 'body'>): Promise<WebhookSchemeDelivery> {
      const message = await verified(request.body);
      if (message.Type !== 'Notification') throw new ApplicationWebhookRefusalError('event-unsupported');
      return Object.freeze({ id: webhookDeliveryId(message.MessageId), payload: message });
    },
  });
}
