import {
  type ApplicationProviderPrivateCredentialReference,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
} from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError, type ApplicationWebhookVerificationAnswer, type JsonObject, type JsonValue } from '@archimancy/core';

/** A request on a webhook route, as the route's verification and authentication callbacks receive it. */
export interface WebhookSchemeRequest {
  readonly method: 'GET' | 'POST';
  /** The first value of each query parameter. */
  readonly query: Readonly<Record<string, string>>;
  /** Lowercase header names. */
  readonly headers: Readonly<Record<string, string>>;
  /** The exact request bytes. */
  readonly body: Uint8Array;
}

/** A delivery whose signature the scheme verified over its exact bytes. */
export interface WebhookSchemeDelivery {
  /** The provider's delivery identity, stable across its retries. */
  readonly id: string;
  /** The verified body, parsed as JSON. */
  readonly payload: JsonValue;
}

/**
 * One provider's webhook scheme: its ownership verification and its delivery
 * signature. Constructed only in the workload that serves the webhook, with
 * the secrets the selected profile binds. Refusals are
 * {@link ApplicationWebhookRefusalError}s, whose messages name no secret.
 */
export interface WebhookSchemeRuntimeV1 {
  /** The scheme's implementation identity, for example `hmac-v1`. */
  readonly scheme: string;
  /** The answer to an ownership-verification request, or undefined when the request is not one. */
  verify(request: WebhookSchemeRequest): Promise<ApplicationWebhookVerificationAnswer | undefined>;
  /** Verifies a delivery's signature over its exact bytes. */
  authenticate(request: Pick<WebhookSchemeRequest, 'headers' | 'body'>): Promise<WebhookSchemeDelivery>;
}

export function acceptsWebhookScheme(value: unknown): value is WebhookSchemeRuntimeV1 {
  return Boolean(value && typeof value === 'object'
    && typeof Reflect.get(value, 'scheme') === 'string'
    && typeof Reflect.get(value, 'verify') === 'function'
    && typeof Reflect.get(value, 'authenticate') === 'function');
}

/**
 * The webhook scheme capability. Name one per webhook
 * (`WebhookScheme.named('<webhook>')`), inject it in the route's module and
 * call its `verify` and `authenticate` operations from the route's
 * `verification.respond` and `authenticate` through `privateProviderOperation`.
 */
export const WebhookScheme = defineApplicationProvider<WebhookSchemeRuntimeV1>({
  interface: 'WebhookScheme',
  version: 'v1',
  description: 'Verify a webhook provider\'s ownership challenges and delivery signatures.',
  accepts: acceptsWebhookScheme,
});

/** One key of an existing Kubernetes Secret that the selected profile binds. */
export interface WebhookSecretReference {
  readonly name: string;
  readonly namespace?: string;
  readonly key: string;
}

/** Dynamic rotated signing keyset backed by an `application.runtimeSecret(...)` binding or name. */
export interface WebhookRuntimeSecretReference {
  /** Declared `application.runtimeSecret(...)` binding or its lowercase DNS-label name. */
  readonly runtimeSecret: string | { readonly kind: 'applicationRuntimeSecret'; readonly name: string };
  /** Optional lowercase request header carrying the signing key ID (for example `x-webhook-key-id`). */
  readonly keyIdHeader?: string;
  /** Property name holding the secret value inside the runtime secret record. Defaults to `'secret'`. */
  readonly secretField?: string;
  /** Property name holding the key ID inside the runtime secret record (used when `keyIdHeader` is set). Defaults to `'keyId'`. */
  readonly keyIdField?: string;
  /** Optional prefix stripped from the raw secret string before decoding (for example `'whsec_'` or `'svix_'`). */
  readonly secretPrefix?: string;
  /** Optional encoding of the secret string (`'utf8' | 'base64' | 'base64url' | 'hex'`). Defaults to `'utf8'`. */
  readonly encoding?: 'utf8' | 'base64' | 'base64url' | 'hex';
  /** Maximum number of retained generations (current plus previous) checked during key rotation overlap. Defaults to `2`. */
  readonly retainGenerations?: number;
}

export type WebhookSecretSource = WebhookSecretReference | WebhookRuntimeSecretReference;

/** Structural runtime secret reader injected into private provider runtimes by Archimancy. */
export interface WebhookRuntimeSecretReader<
  TValue extends object = Readonly<Record<string, unknown>>,
> {
  use<TResult>(
    callback: (value: TValue, metadata: { readonly generation: number }) => TResult | Promise<TResult>,
  ): Promise<TResult>;
  useGeneration<TResult>(
    generation: number,
    callback: (value: TValue) => TResult | Promise<TResult>,
  ): Promise<TResult>;
}

export function isWebhookRuntimeSecretReference(
  source: WebhookSecretSource,
): source is WebhookRuntimeSecretReference {
  return Boolean(source && typeof source === 'object' && 'runtimeSecret' in source);
}

export function webhookSecretCredential(reference: WebhookSecretReference, label: string): ApplicationProviderPrivateCredentialReference {
  const name = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u;
  if (!reference || !name.test(reference.name) || (reference.namespace !== undefined && !name.test(reference.namespace))
    || !/^[-._a-zA-Z0-9]{1,253}$/u.test(reference.key)) {
    throw new Error(`Webhook scheme ${label} must reference one key of an existing Secret.`);
  }
  return {
    secret: { apiVersion: 'v1', kind: 'Secret', name: reference.name, ...(reference.namespace ? { namespace: reference.namespace } : {}) },
    key: reference.key,
  };
}

export function webhookSchemeName(name: string): string {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(name) || name.length > 63) {
    throw new Error('A webhook scheme name must be a lowercase identifier of at most 63 characters.');
  }
  return name;
}

export const webhookSchemeImplementationMetadata = {
  runtimeAdapter: '@archimancy/webhook-schemes',
  readiness: 'webhook-scheme.ready.v1',
  migration: 'webhook-scheme.migration.v1',
  lifecycle: 'application',
  maturity: 'experimental',
} as const;

/**
 * For a profile that binds no secret for this webhook: every verification and
 * delivery is refused as not configured (503), so the provider retries later.
 */
export function unconfiguredWebhookScheme(name: string) {
  const token = WebhookScheme.named(webhookSchemeName(name));
  // The configuration kind names the runtime implementation, as every selected private runtime requires.
  const parameters = { kind: 'unconfigured-v1' as const, name };
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/webhook-schemes', export: 'unconfiguredWebhookScheme', version: '0.1.0' },
    configuration: parameters,
    ...webhookSchemeImplementationMetadata,
    value: defineApplicationProviderRuntime(token, {
      implementation: 'unconfigured-v1',
      parameters,
      validate: acceptsWebhookScheme,
      construct: () => createUnconfiguredWebhookScheme(),
    }),
  });
}

export function createUnconfiguredWebhookScheme(): WebhookSchemeRuntimeV1 {
  const refuse = async (): Promise<never> => {
    throw new ApplicationWebhookRefusalError('not-configured');
  };
  return Object.freeze({ scheme: 'unconfigured-v1', verify: refuse, authenticate: refuse });
}

/** Header value by lowercase name, or undefined. */
export function webhookHeader(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** The body parsed as JSON, or a payload-invalid refusal. */
export function webhookJson(body: Uint8Array): JsonValue {
  let value: JsonValue;
  try {
    // typecast: JSON.parse of decoded text yields only JSON values.
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as JsonValue;
  } catch {
    throw new ApplicationWebhookRefusalError('payload-invalid');
  }
  return value;
}

export function isWebhookJsonObject(value: JsonValue | undefined): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function webhookJsonObject(body: Uint8Array): JsonObject {
  const value = webhookJson(body);
  if (!isWebhookJsonObject(value)) throw new ApplicationWebhookRefusalError('payload-invalid');
  return value;
}

/** The outbound requests a scheme makes (key and certificate lookups, confirmations). */
export type WebhookSchemeFetch = (input: URL, init?: RequestInit) => Promise<Response>;

/** A bounded provider delivery identity. */
export function webhookDeliveryId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || !/^[\x21-\x7e]+$/u.test(value)) {
    throw new ApplicationWebhookRefusalError('payload-invalid');
  }
  return value;
}
