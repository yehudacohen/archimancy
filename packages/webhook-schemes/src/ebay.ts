import { createHash, createPublicKey, type KeyObject, verify } from 'node:crypto';
import { defineApplicationCapabilityImplementation, defineApplicationProviderRuntime } from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError, type ApplicationWebhookVerificationAnswer } from '@archimancy/core';
import {
  acceptsWebhookScheme,
  WebhookScheme,
  type WebhookSchemeDelivery,
  type WebhookSchemeRequest,
  type WebhookSchemeRuntimeV1,
  type WebhookSecretReference,
  isWebhookJsonObject,
  type WebhookSchemeFetch,
  webhookDeliveryId,
  webhookHeader,
  webhookJsonObject,
  webhookSchemeImplementationMetadata,
  webhookSchemeName,
  webhookSecretCredential,
} from './contract.js';

/**
 * eBay Notification API deliveries (developer.ebay.com, "Notification API"
 * and "Marketplace account deletion"):
 *
 * - Endpoint ownership: `GET <endpoint>?challenge_code=…` is answered with
 *   `{"challengeResponse": hex(sha256(challengeCode + verificationToken + endpointUrl))}`,
 *   where endpointUrl is exactly the registered URL.
 * - Deliveries: header `x-ebay-signature` is base64 JSON `{alg, kid, signature, digest}`;
 *   the signature is ECDSA over the exact body with the public key the
 *   Notification API returns for `kid` (`getPublicKey`, application token
 *   from the keyset). The delivery id is `notification.notificationId`.
 *
 * Topic semantics stay with the application, which reads the verified payload.
 */
export interface EbayNotificationWebhookSchemeOptions {
  readonly name: string;
  /** The verification token registered with the endpoint. */
  readonly verificationToken: WebhookSecretReference;
  /** The exact registered endpoint URL. */
  readonly endpointUrl: WebhookSecretReference;
  /**
   * The keyset's application id and certificate id, for the public-key
   * lookup. Without them the endpoint still answers its challenge and
   * refuses deliveries as not configured.
   */
  readonly keyset?: { readonly appId: WebhookSecretReference; readonly certId: WebhookSecretReference };
  /** Defaults to production. */
  readonly environment?: 'production' | 'sandbox';
}

type EbayNotificationParameters = {
  readonly kind: 'ebay-notification-v1';
  readonly name: string;
  readonly environment: 'production' | 'sandbox';
};

export function ebayNotificationWebhookScheme(options: EbayNotificationWebhookSchemeOptions) {
  const environment = options.environment ?? 'production';
  if (environment !== 'production' && environment !== 'sandbox') throw new Error('An eBay webhook scheme environment is production or sandbox.');
  const parameters: EbayNotificationParameters = { kind: 'ebay-notification-v1', name: webhookSchemeName(options.name), environment };
  const token = WebhookScheme.named(parameters.name);
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/webhook-schemes', export: 'ebayNotificationWebhookScheme', version: '0.1.0' },
    configuration: parameters,
    ...webhookSchemeImplementationMetadata,
    value: defineApplicationProviderRuntime(token, {
      implementation: 'ebay-notification-v1',
      parameters,
      credentials: {
        verificationToken: webhookSecretCredential(options.verificationToken, `${parameters.name} verification token`),
        endpointUrl: webhookSecretCredential(options.endpointUrl, `${parameters.name} endpoint URL`),
        ...(options.keyset ? {
          appId: webhookSecretCredential(options.keyset.appId, `${parameters.name} app id`),
          certId: webhookSecretCredential(options.keyset.certId, `${parameters.name} cert id`),
        } : {}),
      },
      validate: acceptsWebhookScheme,
      construct: ({ parameters: selected, credentials }) => createEbayNotificationWebhookScheme(selected, credentials),
    }),
  });
}

const hour = 3_600_000;
const keyIdPattern = /^[a-zA-Z0-9_-]{1,128}$/u;
const refused = () => new ApplicationWebhookRefusalError('authentication-failed');
const unavailable = () => new ApplicationWebhookRefusalError('upstream-unavailable');

export interface EbayVerificationKey {
  readonly key: KeyObject;
  readonly digest: 'sha1' | 'sha256';
}

export type EbayPublicKeyLookup = (keyId: string) => Promise<EbayVerificationKey | undefined>;

function parseObject(json: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value };
  } catch {
    // No input data belongs in logs or responses.
  }
  return undefined;
}

function decodeBase64(value: unknown, maximum: number): Buffer | undefined {
  if (typeof value !== 'string' || !value.length || value.length > maximum || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return undefined;
  const decoded = Buffer.from(value, 'base64');
  return decoded.toString('base64').replace(/=+$/u, '') === value.replace(/=+$/u, '') ? decoded : undefined;
}

function verificationDigest(value: unknown): 'sha1' | 'sha256' | undefined {
  if (typeof value !== 'string') return undefined;
  switch (value.toUpperCase()) {
    case 'SHA1': return 'sha1';
    case 'SHA256': return 'sha256';
    default: return undefined;
  }
}

/** The challenge answer; refuses when the secrets are malformed (not configured) or the code is invalid. */
export function ebayChallengeResponse(challengeCode: string, verificationToken: string, endpointUrl: string): ApplicationWebhookVerificationAnswer {
  if (!/^[A-Za-z0-9_-]{32,80}$/u.test(verificationToken) || !/^https:\/\/[^\s?#]+$/u.test(endpointUrl)) {
    throw new ApplicationWebhookRefusalError('not-configured');
  }
  if (challengeCode.length === 0 || challengeCode.length > 512) throw new ApplicationWebhookRefusalError('verification-invalid');
  const challengeResponse = createHash('sha256').update(challengeCode).update(verificationToken).update(endpointUrl).digest('hex');
  return { json: { challengeResponse } };
}

/** Verifies the ECDSA signature over the exact bytes with the key the header names. */
export async function verifyEbayNotification(
  body: Uint8Array, signatureHeader: string | undefined, getKey: EbayPublicKeyLookup,
): Promise<WebhookSchemeDelivery> {
  const encoded = decodeBase64(signatureHeader, 2048);
  const header = encoded && parseObject(encoded.toString('utf8'));
  const signature = decodeBase64(header?.signature, 512);
  const digest = verificationDigest(header?.digest);
  if (typeof header?.alg !== 'string' || header.alg.toUpperCase() !== 'ECDSA'
      || typeof header.kid !== 'string' || !keyIdPattern.test(header.kid) || !digest || !signature) throw refused();
  const key = await getKey(header.kid);
  if (!key || key.digest !== digest || key.key.asymmetricKeyType !== 'ec' || !verify(digest, body, key.key, signature)) throw refused();
  const payload = webhookJsonObject(body);
  const notification = payload.notification;
  const id = isWebhookJsonObject(notification) ? notification.notificationId : undefined;
  return Object.freeze({ id: webhookDeliveryId(id), payload });
}

/**
 * The Notification API public key by id, with an application token. A
 * bounded positive and negative cache and a paced miss path (one lookup at a
 * time, 2 s apart, a minute or Retry-After after 403/429) protect the
 * keyset's quota. No redirects; 3 s per request.
 */
export function ebayPublicKeys(options: {
  readonly appId: string;
  readonly certId: string;
  readonly environment: 'production' | 'sandbox';
  readonly fetch?: WebhookSchemeFetch;
  readonly now?: () => number;
}): EbayPublicKeyLookup {
  const origin = options.environment === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com';
  const send: WebhookSchemeFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const cache = new Map<string, { key?: EbayVerificationKey; until: number }>();
  let token: { value: string; until: number } | undefined;
  let pending: { id: string; result: Promise<EbayVerificationKey | undefined> } | undefined;
  let nextLookup = 0;

  async function request(path: string, init: RequestInit) {
    try {
      const response = await send(new URL(path, origin), { ...init, redirect: 'error', signal: AbortSignal.timeout(3000) });
      if (response.status === 403 || response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const until = retryAfter === null ? 0 : /^\d+$/u.test(retryAfter) ? now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
        nextLookup = Math.max(now() + 60_000, Number.isFinite(until) ? until : 0);
      }
      return response;
    } catch {
      throw unavailable();
    }
  }

  async function load(id: string): Promise<EbayVerificationKey | undefined> {
    if (!token || token.until <= now()) {
      const response = await request('/identity/v1/oauth2/token', {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${options.appId}:${options.certId}`).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' }),
      });
      if (!response.ok) throw unavailable();
      const payload: unknown = await response.json().catch(() => undefined);
      const accessToken = payload && typeof payload === 'object' ? Reflect.get(payload, 'access_token') : undefined;
      const expiresIn = payload && typeof payload === 'object' ? Reflect.get(payload, 'expires_in') : undefined;
      if (typeof accessToken !== 'string' || !accessToken.length || typeof expiresIn !== 'number'
          || !Number.isFinite(expiresIn) || expiresIn <= 30) throw unavailable();
      token = { value: accessToken, until: now() + (expiresIn - 30) * 1000 };
    }
    const response = await request(`/commerce/notification/v1/public_key/${id}`, {
      headers: { authorization: `Bearer ${token.value}` },
    });
    if (response.status === 404) return undefined;
    if (response.status === 401) token = undefined;
    if (!response.ok) throw unavailable();
    const payload: unknown = await response.json().catch(() => undefined);
    const field = (name: string) => payload && typeof payload === 'object' ? Reflect.get(payload, name) : undefined;
    const algorithm = field('algorithm');
    const digest = verificationDigest(field('digest'));
    const pem = field('key');
    if (typeof algorithm !== 'string' || algorithm.toUpperCase() !== 'ECDSA' || !digest
        || typeof pem !== 'string' || pem.length > 4096) throw unavailable();
    try {
      // The API can return the PEM delimiters adjacent to the key.
      const normalized = pem.replace(/^-----BEGIN PUBLIC KEY-----\s*/u, '-----BEGIN PUBLIC KEY-----\n')
        .replace(/\s*-----END PUBLIC KEY-----\s*$/u, '\n-----END PUBLIC KEY-----');
      const key = createPublicKey(normalized);
      if (key.asymmetricKeyType !== 'ec') throw unavailable();
      return { digest, key };
    } catch {
      throw unavailable();
    }
  }

  return async id => {
    if (!keyIdPattern.test(id)) throw refused();
    const existing = cache.get(id);
    if (existing && existing.until > now()) return existing.key;
    if (pending?.id === id) return pending.result;
    if (pending || now() < nextLookup) throw unavailable();
    nextLookup = now() + 2000;
    const result = load(id).then(key => {
      cache.delete(id);
      if (cache.size >= 64) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(id, { ...(key ? { key } : {}), until: now() + (key ? hour : 60_000) });
      return key;
    }).finally(() => { pending = undefined; });
    pending = { id, result };
    return result;
  };
}

/** The constructed scheme; the key lookup is injectable for tests. */
export function createEbayNotificationWebhookScheme(
  parameters: EbayNotificationParameters,
  secrets: Readonly<Record<string, string>>,
  getKey?: EbayPublicKeyLookup,
): WebhookSchemeRuntimeV1 {
  const { verificationToken = '', endpointUrl = '', appId = '', certId = '' } = secrets;
  const lookup = getKey ?? (appId && certId ? ebayPublicKeys({ appId, certId, environment: parameters.environment }) : undefined);
  return Object.freeze({
    scheme: 'ebay-notification-v1',
    async verify(request: WebhookSchemeRequest) {
      if (request.method !== 'GET') return undefined;
      const code = request.query.challenge_code;
      return code === undefined ? undefined : ebayChallengeResponse(code, verificationToken, endpointUrl);
    },
    async authenticate(request: Pick<WebhookSchemeRequest, 'headers' | 'body'>) {
      if (!lookup) throw new ApplicationWebhookRefusalError('not-configured');
      return verifyEbayNotification(request.body, webhookHeader(request.headers, 'x-ebay-signature'), lookup);
    },
  });
}
