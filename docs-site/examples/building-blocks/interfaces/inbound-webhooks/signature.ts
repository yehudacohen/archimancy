// A provider that checks a shared-secret HMAC-SHA256 signature on the exact request bytes. The secret reaches
// only the workload that runs the webhook route, by reference; it never enters the program or its graph.
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  secret,
} from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError } from '@archimancy/core';

export interface SignedDelivery {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

export interface InboundSignature {
  /** Returns the parsed JSON body when the signature matches; refuses otherwise. */
  verify(delivery: SignedDelivery): Promise<unknown>;
}

const acceptsInboundSignature = (value: unknown): value is InboundSignature =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'verify') === 'function';

export const InboundSignature = defineApplicationProvider<InboundSignature>({
  interface: 'InboundSignature',
  version: 'v1',
  description: 'Verify the signature of an inbound webhook delivery.',
  accepts: acceptsInboundSignature,
});

/** Pure check, exported so a unit test can cover it without a workload. */
export function verifyHmacSha256(signingSecret: string, delivery: SignedDelivery, header: string): unknown {
  const received = Buffer.from(delivery.headers[header] ?? '', 'hex');
  const expected = createHmac('sha256', signingSecret).update(delivery.body).digest();
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new ApplicationWebhookRefusalError('authentication-failed');
  }
  try {
    return JSON.parse(new TextDecoder().decode(delivery.body));
  } catch {
    throw new ApplicationWebhookRefusalError('payload-invalid');
  }
}

export function hmacSignature(options: { readonly header: string; readonly secretName: string; readonly key: string }) {
  const parameters = { header: options.header };
  return defineApplicationCapabilityImplementation(InboundSignature, {
    provider: { package: 'support-inbox', export: 'hmacSignature', version: '1.0.0' },
    configuration: parameters,
    runtimeAdapter: 'support-inbox/signature',
    readiness: 'support-inbox.signature.ready.v1',
    migration: 'support-inbox.signature.migration.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: defineApplicationProviderRuntime(InboundSignature, {
      implementation: 'hmac-sha256',
      parameters,
      credentials: {
        signingSecret: {
          secret: { apiVersion: 'v1', kind: 'Secret', name: options.secretName },
          key: options.key,
          // Local reads the value from this variable; Kubernetes stores it as the Secret key.
          source: secret.env('SUPPORT_MAIL_SIGNING_SECRET'),
        },
      },
      validate: acceptsInboundSignature,
      construct: ({ credentials, parameters: selected }) => ({
        verify: async delivery => verifyHmacSha256(credentials.signingSecret, delivery, selected.header),
      }),
    }),
  });
}
